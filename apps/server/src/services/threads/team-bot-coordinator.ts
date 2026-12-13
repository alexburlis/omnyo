import { isDeepStrictEqual } from "node:util";
import { getProject, LOCAL_OWNER_USER_ID } from "@omnyo/db";
import type {
  BotSourceDirectory,
  TeamBotAssignment,
  TeamBotOwner,
  TeamBotRuntime,
  TeamBotRooms,
} from "@omnyo/plugin-sdk";
import { createTeamExecution } from "./team-bot-execution.js";
import { createTeamBotRuntime } from "./team-bot-runtime.js";
import type {
  TeamBotDependencies,
  TeamBotBoundary,
} from "./team-bot-access.js";

type Candidate = ReturnType<TeamBotOwner["candidates"]>[number];

type Runtime = ReturnType<typeof createTeamBotRuntime>;

type Live = () => string | null;

export interface TeamBotExecution extends Pick<
  TeamBotDependencies,
  "read" | "release" | "reviewedSlot"
> {
  poolRoute?(id: string): import("@omnyo/plugin-sdk").ProtectedPoolRoute | null;
  jobs: NonNullable<Parameters<typeof createTeamBotRuntime>[2]>;
  route(candidate: Candidate):
    | (NonNullable<ReturnType<TeamBotDependencies["route"]>> & {
        label: string;
        usage: string;
      })
    | null;

  submit(input: {
    operationKey: string;
    admission: {
      memberId: string;
      membershipGeneration: number;
      grantId: string;
      grantRevision: number;
      assignmentRevision: number;
      roleRevision: number;
    };
    scheduled?: { id: string; revision: number };
    selectedFact?: import("@omnyo/plugin-sdk").TeamFact;
    question: string;
    excerpt: string | null;
    boundary: TeamBotBoundary;
    current(): boolean;
  }): Promise<void>;
}

function unavailable(): never {
  throw new Error("Team bot access is unavailable.");
}

export function createTeamBotCoordinator(
  deps: Parameters<typeof createTeamBotRuntime>[0],
  workspace: () => string,
  check: BotSourceDirectory["checkScope"],
  injected?: TeamBotExecution,
  registry?: ReturnType<
    typeof import("../plugins/bot-source-registry.js").createBotSourceRegistry
  >,
) {
  type Source<T> = { live: Live; value: T };

  type Owner = Source<TeamBotOwner> & { instance?: Runtime };

  const owners = new Set<Owner>();
  const rooms = new Set<Source<TeamBotRooms>>();
  const memories = new Set<Source<import("@omnyo/plugin-sdk").TeamFacts>>();

  function current<T>(sources: Set<T>, live: (value: T) => boolean) {
    for (const entry of sources) if (live(entry)) return entry;
  }

  const execution: TeamBotExecution | undefined =
    injected ??
    (registry
      ? createTeamExecution(
          deps,
          registry,
          () => current(owners, (entry) => !!entry.live())?.value,
        )
      : undefined);

  function room() {
    return current(rooms, (r) => !!r.live())?.value;
  }

  function create(owner: Owner) {
    function candidates() {
      if (!owner.live() || !execution) return [];

      return owner.value.candidates(workspace()).flatMap((candidate) => {
        const { assignment, hostId } = candidate;

        if (
          assignment.workspaceId !== workspace() ||
          check({
            principalId: LOCAL_OWNER_USER_ID,
            projectId: assignment.projectId,
            hostId,
            operation: "team.ask",
          }) !== "allowed"
        )
          return [];
        const project = getProject(deps.db, assignment.projectId);

        if (!project) return [];
        const route = execution.route(candidate);

        if (
          !route ||
          route.isolation !== "selected-inputs-only" ||
          route.tools.length ||
          !route.revision
        )
          return [];

        return [
          {
            assignment: {
              ...assignment,
              project: project.name,
              routeRevision: route.revision,
              routeLabel: route.label,
              usage: route.usage,
            },
            route,
          },
        ];
      });
    }

    const access: Runtime = createTeamBotRuntime(
      deps,
      {
        grants: owner.value.grants,
        assignments: () => candidates().map((c) => c.assignment),
        route: (assignment: TeamBotAssignment) =>
          candidates().find((c) => isDeepStrictEqual(c.assignment, assignment))
            ?.route ?? null,
        slots: owner.value.slots,
        runs: owner.value.runs,
        facts: () => current(memories, (entry) => !!entry.live())?.value,
        async submit(request, boundary, occurrence) {
          const source = room();

          const permission = occurrence
            ? owner.value.slots?.permission(request.grant, occurrence)
            : undefined;

          if (!source || !execution || (occurrence && !permission))
            unavailable();
          await execution.submit({
            operationKey: request.operationKey,
            ...(permission && { scheduled: permission }),
            ...(request.fact && { selectedFact: request.fact }),
            admission: {
              memberId: request.grant.memberId,
              membershipGeneration: request.grant.membershipGeneration,
              grantId: request.grant.id,
              grantRevision: request.grant.revision,
              assignmentRevision: request.grant.assignment.assignmentRevision,
              roleRevision: request.grant.assignment.roleRevision,
            },
            question: request.text,
            excerpt: request.excerpt?.text ?? null,
            boundary,
            current: () =>
              owners.has(owner) &&
              !!owner.live() &&
              room() === source &&
              isDeepStrictEqual(
                access.authorize(
                  request,
                  occurrence ? "schedule" : "ask",
                  occurrence,
                ),
                boundary,
              ),
          });
        },
        read: (...args) => execution?.read(...args) ?? unavailable(),
        release: (...args) => execution?.release(...args) ?? false,
        reviewedSlot: (...args) => execution?.reviewedSlot(...args) ?? false,
      },
      execution?.jobs,
    );

    access.runtime.bind({
      current: (...args) => room()?.current(...args) ?? null,
      readable: (request) => room()?.readable(request) ?? false,
      invalidate: (userIds) => room()?.invalidate(userIds),
    });

    return access;
  }

  function active() {
    const source = current(owners, (entry) => !!entry.live());

    if (source) return (source.instance ??= create(source));
  }

  function register(live: Live, value: TeamBotOwner) {
    const source: Owner = { live, value };

    const unbind = value.slots?.bind((request) => {
      const a = active();

      if (!a || a !== source.instance || !source.live()) unavailable();

      return a.wake(request);
    });

    owners.add(source);

    return () => {
      unbind?.();
      owners.delete(source);
      source.instance?.dispose();
    };
  }

  function forChat(live: Live): TeamBotRuntime {
    let source: Source<TeamBotRooms> | undefined;

    function runtime() {
      return source && live() && room() === source.value
        ? active()?.runtime
        : undefined;
    }

    function required() {
      return runtime() ?? unavailable();
    }

    return {
      bind(value) {
        if (source) unavailable();
        source = { value, live };
        rooms.add(source);

        return () => {
          if (source) rooms.delete(source);
          source = undefined;
        };
      },
      available: () => !!runtime(),
      assignments: () => required().assignments(),
      grants: (member) =>
        required()
          .grants(member)
          .filter((g) => g.assignment.workspaceId === workspace()),
      issue: (...args) => required().issue(...args),
      withdraw: (...args) => required().withdraw(...args),
      fence: (...args) => {
        const r = runtime();

        if (!r) return false;
        r.fence(...args);
      },
      allows: (...args) => runtime()?.allows(...args) ?? false,
      facts: (...args) => required().facts!(...args),
      slots: (...args) => required().slots!(...args),
      proposeSlot: (...args) => required().proposeSlot!(...args),
      decideSlot: (...args) => required().decideSlot!(...args),
      submit: (...args) => required().submit(...args),
      result: (...args) => required().result(...args),
      releasable: (...args) => runtime()?.releasable(...args) ?? false,
    };
  }

  function fenceWorkspace(memberId: string, membershipGeneration: number) {
    active()?.runtime.fence(`workspace:${memberId}:${membershipGeneration}`, {
      kind: "workspace",
      memberId,
      membershipGeneration,
    });
  }

  return {
    execution,
    register,
    registerMemory(live: Live, value: import("@omnyo/plugin-sdk").TeamFacts) {
      const entry = { live, value };
      memories.add(entry);

      return () => {
        memories.delete(entry);
      };
    },
    forChat,
    fenceWorkspace,
    handoffPeer: (...args: Parameters<Runtime["handoffPeer"]>) =>
      active()?.handoffPeer(...args) ?? null,
  };
}
