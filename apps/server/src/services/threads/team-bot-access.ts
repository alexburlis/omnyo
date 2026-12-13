import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  TeamBotAssignment,
  TeamBotGrant,
  TeamBotOwner,
  TeamBotRequest,
  TeamBotResult,
  TeamBotRooms,
  TeamBotRuntime,
  TeamBotScope,
  TeamBotWithdrawal,
} from "@omnyo/plugin-sdk";

type Check = TeamBotScope["operations"][number];

export interface TeamBotBoundary {
  audience: string;
  destination: string;
  memory: {
    scope: {
      workspaceId: string;
      projectId: string;
      assignmentId: string;
      generation: number;
      botId: string;
      audienceKind: "member" | "room";
      audience: string;
      epoch: number;
    };
    learning: false;
    reflection: false;
    reviewedOnly: true;
  };
  access: "selected-inputs-only";
  tools: readonly string[];
  routeRevision: string;
}

export interface TeamBotDependencies {
  grants: TeamBotOwner["grants"];
  reconciliationFailed(error: unknown): void;
  member(userId: string): { membershipGeneration: number } | undefined;
  assignments(): TeamBotAssignment[];
  route(assignment: TeamBotAssignment): {
    revision: string;
    isolation: "selected-inputs-only";
    tools: readonly string[];
  } | null;
  slots?: TeamBotOwner["slots"];
  runs?: TeamBotOwner["runs"];
  facts?(): import("@omnyo/plugin-sdk").TeamFacts | undefined;
  submit(
    request: TeamBotRequest,
    boundary: TeamBotBoundary,
    occurrence?: string,
  ): Promise<void>;
  read(boundary: TeamBotBoundary, operationKey: string): TeamBotResult;
  release(
    boundary: TeamBotBoundary,
    operationKey: string,
    revision: string,
    excerpt: string,
  ): boolean;
  reviewedSlot(grant: TeamBotGrant, occurrence: string): boolean;
  suspend(
    grant: TeamBotGrant,
    operationId: string,
  ): "stopped" | "unknown" | Promise<"stopped" | "unknown">;
}

function affected(g: TeamBotGrant, scope: TeamBotWithdrawal) {
  switch (scope.kind) {
    case "archive":
      return (
        g.room?.channelId === scope.channelId &&
        g.room.generation === scope.generation
      );
    case "leave":
      return (
        g.memberId === scope.memberId && isDeepStrictEqual(g.room, scope.room)
      );
    case "workspace":
      return (
        g.memberId === scope.memberId &&
        g.membershipGeneration === scope.membershipGeneration
      );
  }
}

function audience(g: TeamBotGrant) {
  const a = g.assignment;

  return (
    "team:" +
    createHash("sha256")
      .update(
        JSON.stringify([
          a.workspaceId,
          a.projectId,
          a.profileId,
          a.assignmentId,
          a.generation,
          a.assignmentRevision,
          a.roleRevision,
          g.memberId,
          g.membershipGeneration,
          g.room?.channelId,
          g.room?.generation,
          g.room?.epoch,
          g.id,
          g.revision,
        ]),
      )
      .digest("hex")
  );
}

export function createTeamBotAccess(deps: TeamBotDependencies) {
  const store = deps.grants;
  let rooms: TeamBotRooms | null = null;

  function active(scope: TeamBotScope) {
    return (
      deps.member(scope.memberId)?.membershipGeneration ===
        scope.membershipGeneration &&
      (!scope.room ||
        isDeepStrictEqual(
          rooms?.current(scope.room.channelId, scope.memberId),
          scope.room,
        )) &&
      scope.expiresAt > Date.now() &&
      deps.assignments().some((a) => isDeepStrictEqual(a, scope.assignment))
    );
  }

  function boundary(g: TeamBotGrant, action: Check): TeamBotBoundary | null {
    if (
      g.state !== "active" ||
      !g.operations.includes(action) ||
      !active(g) ||
      !store.current(g)
    )
      return null;
    const route = deps.route(g.assignment);

    if (
      !route ||
      route.isolation !== "selected-inputs-only" ||
      route.revision !== g.assignment.routeRevision ||
      route.tools.length !== 0
    )
      return null;
    const id = audience(g);

    const { workspaceId, projectId, assignmentId, generation, profileId } =
      g.assignment;

    return {
      audience: id,
      destination: id,
      memory: {
        scope: {
          workspaceId,
          projectId,
          assignmentId,
          generation,
          botId: profileId,
          audienceKind: g.room ? "room" : "member",
          audience: id,
          epoch: g.room?.generation ?? g.membershipGeneration,
        },
        learning: false,
        reflection: false,
        reviewedOnly: true,
      },
      access: "selected-inputs-only",
      tools: route.tools,
      routeRevision: route.revision,
    };
  }

  /** Compare membership without exposing either grant's conversation or memory audience. */
  function handoffPeer(memberId: string, grantId: string, revision: number) {
    const grant = store
      .list(memberId)
      .find((g) => g.id === grantId && g.revision === revision);

    if (
      !grant ||
      grant.memberId !== memberId ||
      !grant.room ||
      grant.context !== "selected" ||
      !grant.operations.includes("ask") ||
      !grant.operations.includes("handoff") ||
      !boundary(grant, "read")
    )
      return null;

    const {
      workspaceId,
      projectId,
      assignmentId,
      generation,
      assignmentRevision,
      roleRevision,
      profileId,
    } = grant.assignment;

    const { membershipGeneration, room } = grant;

    const audienceId =
      "team-handoff:" +
      createHash("sha256")
        .update(
          JSON.stringify([
            workspaceId,
            projectId,
            memberId,
            membershipGeneration,
            room.channelId,
            room.generation,
            room.epoch,
          ]),
        )
        .digest("hex");

    return {
      assignmentId,
      generation,
      assignmentRevision,
      roleRevision,
      botId: profileId,
      grantId,
      grantRevision: revision,
      scope: {
        workspaceId,
        projectId,
        principalId: memberId,
        membershipGeneration,
        audienceId,
        room: {
          channelId: room.channelId,
          generation: room.generation,
          membershipEpoch: room.epoch,
        },
      },
    };
  }

  function authorize(
    request: TeamBotRequest,
    action: Check,
    occurrence?: string,
  ) {
    const g = request.grant;

    const grant = store
      .list(g.memberId)
      .find((row) => row.id === g.id && row.revision === g.revision);

    if (
      !grant ||
      !isDeepStrictEqual({ ...grant, lastUsedAt: g.lastUsedAt }, g) ||
      (grant.room
        ? !request.messageId || !rooms?.readable({ ...request, grant })
        : request.messageId !== null || request.excerpt !== null) ||
      (request.excerpt && grant.context !== "selected") ||
      (action === "schedule" &&
        (!grant.room || !occurrence || !deps.reviewedSlot(grant, occurrence)))
    )
      return null;

    if (request.fact) {
      if (action !== "ask") return null;
      const current = facts(grant);

      if (!current.some((f) => isDeepStrictEqual(f, request.fact))) return null;
    }

    return boundary(grant, action);
  }

  function facts(
    g: TeamBotGrant,
    change?: import("@omnyo/plugin-sdk").TeamFactChange,
  ) {
    const scope = boundary(g, "memory");
    const memory = deps.facts?.();

    if (!scope || !memory || !boundary(g, "read"))
      throw new Error("Member knowledge is unavailable.");

    const versions = memory(
      scope.memory.scope,
      g.memberId,
      () =>
        deps.facts?.() === memory &&
        !!boundary(g, "read") &&
        !!boundary(g, "memory"),
      () => rooms?.invalidate([g.memberId]),
      change,
    );

    return versions;
  }

  function factStillVisible(g: TeamBotGrant, key: string) {
    const head = deps.runs?.load(key)?.selectedFact;

    return (
      !head ||
      facts(g).some(
        (f) =>
          f.id === head.id &&
          f.version === head.version &&
          f.deletionGeneration === head.deletionGeneration,
      )
    );
  }

  function slots(g: TeamBotGrant) {
    if (
      !deps.slots ||
      !boundary(g, "schedule") ||
      !g.room ||
      !boundary(g, "ask")
    )
      return [];

    return deps.slots.list(g).filter((s) =>
      rooms?.readable({
        operationKey: s.requestId,
        grant: g,
        messageId: s.messageId,
        text: s.question,
        excerpt: null,
      }),
    );
  }

  async function wake(request: TeamBotRequest) {
    const { operationKey, grant } = request;
    const scope = authorize(request, "schedule", operationKey);

    if (!scope || !boundary(grant, "ask") || request.excerpt || request.fact)
      throw new Error("Room approval is unavailable.");
    store.used(grant);
    await deps.submit(request, scope, operationKey);
    rooms?.invalidate([grant.memberId]);
  }

  const stopping = new Set<string>();

  function reconcile() {
    for (const { grant, operationId } of store.pending()) {
      if (stopping.has(operationId)) continue;

      function settle(state: "stopped" | "unknown") {
        stopping.delete(operationId);
        store.reconcile(operationId, state);
        rooms?.invalidate([grant.memberId, grant.issuedBy]);
      }

      try {
        const result = deps.suspend(grant, operationId);

        if (typeof result === "string") settle(result);
        else {
          stopping.add(operationId);
          void result
            .then(settle, () => settle("unknown"))
            .catch(deps.reconciliationFailed);
        }
      } catch (error) {
        settle("unknown");
        throw error;
      }
    }
  }

  function withdraw(g: TeamBotGrant, reason: string, key: string) {
    store.withdraw(g, key + ":" + g.id, reason);
    rooms?.invalidate([g.memberId, g.issuedBy]);
  }

  let deadline = Infinity;
  let expiry: NodeJS.Timeout | undefined;

  function scheduleExpiry(at: number) {
    if (at >= deadline) return;
    clearTimeout(expiry);
    deadline = at;
    expiry = setTimeout(
      () => {
        try {
          sweep();
        } catch (error) {
          deps.reconciliationFailed(error);
        }
      },
      Math.min(2147483647, Math.max(0, at - Date.now())),
    );
    expiry.unref();
  }

  function sweep() {
    clearTimeout(expiry);
    deadline = Infinity;
    let next = Infinity;

    for (const g of store.list(null)) {
      if (g.state !== "active") continue;

      if (
        g.expiresAt <= Date.now() ||
        deps.member(g.memberId)?.membershipGeneration !==
          g.membershipGeneration ||
        !store.current(g)
      )
        withdraw(g, "expired or withdrawn", "withdraw");
      else next = Math.min(next, g.expiresAt);
    }

    scheduleExpiry(next);
    reconcile();
  }

  const runtime: TeamBotRuntime = {
    bind(source) {
      rooms = source;

      return () => {
        if (rooms === source) rooms = null;
      };
    },
    assignments: () => deps.assignments(),
    grants: (member) => store.list(member),
    issue(scope, id, ctx) {
      if (!active(scope))
        throw new Error("Access changed. Review the current assignment.");
      store.issue(scope, id, ctx);
      scheduleExpiry(scope.expiresAt);
      rooms?.invalidate([scope.memberId, ctx.experimental_callerUser!.userId]);
    },
    withdraw(g, reason) {
      withdraw(g, reason, "withdraw");
      reconcile();
    },
    fence(id, scope) {
      for (const grant of store.list(null)) {
        if (grant.state === "active" && affected(grant, scope))
          withdraw(grant, scope.kind, id);
      }

      reconcile();
    },
    allows: (g, action) => !!boundary(g, action),
    facts,
    slots,
    proposeSlot(request, runAt) {
      const g = request.grant;

      if (
        !deps.slots ||
        !authorize(request, "ask") ||
        !boundary(g, "schedule") ||
        !g.room
      )
        throw new Error("Room schedule is unavailable.");
      deps.slots.propose(request, runAt);
      rooms?.invalidate([g.memberId, g.issuedBy]);
    },
    decideSlot(g, review, approve, ctx) {
      if (!deps.slots || !slots(g).some((s) => isDeepStrictEqual(s, review)))
        throw new Error("Review the current room question.");
      deps.slots.decide(g, review, approve, ctx);
      rooms?.invalidate([g.memberId, g.issuedBy]);
    },
    async submit(request) {
      const scope = authorize(request, "ask");

      if (!scope) throw new Error("Bot access is unavailable.");
      store.used(request.grant);
      await deps.submit(request, scope);
    },
    result(g, key) {
      const scope = boundary(g, "read");

      if (!scope) throw new Error("Bot access is unavailable.");

      if (!factStillVisible(g, key)) return { state: "failed" };
      const status = deps.slots?.status(g, key);

      if (status === "pending" || status === "approved")
        return { state: "queued" };

      if (status === "declined" || status === "skipped")
        return { state: "failed" };

      return deps.read(scope, key);
    },
    releasable(g, key, revision, text) {
      const scope = boundary(g, "share");

      return (
        !!g.room &&
        !!scope &&
        factStillVisible(g, key) &&
        deps.release(scope, key, revision, text)
      );
    },
  };

  sweep();

  return {
    runtime,
    wake,
    boundary,
    authorize,
    handoffPeer,
    sweep,
    dispose: () => clearTimeout(expiry),
  };
}
