import { lunaEvents, type EventOwner } from "./luna-act.js";
import { AsyncLocalStorage } from "node:async_hooks";
import type {
  TeamBotOwner,
  TeamBotGrant,
  ExperimentalPluginRpcHandlerContext as Caller,
} from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import type { LunaRoutingPlatform, Observation } from "./luna-routing.js";
import type { productionLuna } from "./luna-production.js";
import type { LunaScope } from "./luna.js";
import type { LunaFact } from "./luna-contract.js";
import type { RouteScope, RoutingAuthority } from "./luna-routing-contract.js";
import {
  recipient,
  type RoutingFrame,
  type RoutingPeer,
} from "./luna-routing-policy.js";
import { routeStore, digest, type RouteRow } from "./luna-routing-store.js";
import { sourceKey } from "./luna-cards.js";
import { projectLunaFacts } from "./luna-sources.js";

type Worker = Parameters<NonNullable<TeamBotOwner["bindLuna"]>>[0];

type Sources = ReturnType<typeof productionLuna>;

type Subscriber = Parameters<LunaRoutingPlatform["subscribe"]>[0];

const lifetime = 600000;

const purpose = "Read the selected excerpt and report findings privately";

const destination = "Luna’s private brief";

export const lunaAuthorityMigration = `
CREATE TABLE luna_route_authority(
  assignment TEXT PRIMARY KEY, generation INTEGER NOT NULL, revision INTEGER NOT NULL, authority TEXT NOT NULL
);`;

function grantKey(grant: TeamBotGrant) {
  return digest([
    grant.id,
    grant.revision,
    grant.assignment,
    grant.membershipGeneration,
    grant.expiresAt,
  ]);
}

function reference(scope: LunaScope, fact: LunaFact, at: number) {
  return [
    digest(scope.grant.grantId),
    at,
    digest([
      scope.workspaceId,
      scope.ownerId,
      scope.assignment,
      scope.grant,
      sourceKey(scope.source),
      fact.id,
      fact.revision,
      fact.title,
      at,
    ]),
  ].join(".");
}

export function productionRouting(
  db: Db,
  sources: Sources,
  {
    team,
    events,
    stopInvalid,
    subscribed,
  }: {
    subscribed: import("./discovery/runtime.js").DiscoveryRuntime["subscription"];
    team?: TeamBotOwner;
    events?: EventOwner;
    stopInvalid?: (requestId: string) => void;
  },
): LunaRoutingPlatform & {
  onDiscoveryObservation?: import("./discovery/runtime.js").OnDiscoveryObservation;
} {
  const context = new AsyncLocalStorage<Caller>();
  const store = routeStore(db, Date.now);
  const selections = new WeakMap<RoutingFrame, LunaScope>();
  const workspaceId = sources.platform.workspaceId;
  let worker: Worker | undefined;
  let subscriber: Subscriber | undefined;
  const pending = new Set<string>();

  const act =
    events && stopInvalid
      ? lunaEvents(db, sources, events, prefs, stopInvalid, subscribed)
      : null;

  if (team)
    team.bindLuna = (value) => {
      worker = value;
    };

  sources.platform.changed = async (ownerId) => {
    await subscriber?.changed(ownerId);
  };

  sources.platform.routingReference = (scope, fact) => {
    if (
      !["excerpt", "work", "github"].includes(scope.source.kind) &&
      !(scope.source.kind === "jobs" && act && fact.id.startsWith("rule:"))
    )
      return null;

    return reference(scope, fact, Math.floor(Date.now() / 60000) * 60000);
  };

  function grants(projectId: string, ownerId: string) {
    if (!team) return [];

    return team.grants
      .list(ownerId)
      .filter(
        (g) =>
          g.assignment.projectId === projectId &&
          g.assignment.workspaceId === workspaceId &&
          worker?.current(g),
      );
  }

  function selected({ binding: b }: RouteRow) {
    return grants(b.projectId, b.ownerId).find((g) => grantKey(g) === b.target);
  }

  function prefs(id: string, generation: number) {
    const row = db
      .prepare<[string, number], { authority: string; revision: number }>(
        "SELECT authority,revision FROM luna_route_authority WHERE assignment=? AND generation=?",
      )
      .get(id, generation);

    return (
      row && {
        revision: row.revision,
        authority: JSON.parse(row.authority) as RoutingAuthority,
      }
    );
  }

  function project(
    { projectId, reference: ref }: RouteScope,
    ownerId: string,
    delivered = false,
  ): RoutingFrame | null {
    const caller = context.getStore();
    const sessionId = caller?.experimental_humanActionContext?.sessionId;

    if (
      !caller ||
      !sessionId ||
      caller.experimental_callerUser?.userId !== ownerId
    )
      return null;
    const coverage = sources.coverage(ownerId);

    if (
      !coverage ||
      coverage.policy.state !== "active" ||
      coverage.policy.level !== "advise"
    )
      return null;

    const entry = coverage.assignments.find(
      (item) => item.projectId === projectId,
    );

    if (!entry) return null;
    const [key, time] = ref.split(".");
    const startedAt = Number(time);
    const expiresAt = startedAt + lifetime;

    if (
      !Number.isSafeInteger(startedAt) ||
      startedAt > Date.now() ||
      (!delivered && Date.now() >= expiresAt)
    )
      return null;
    const { grants: bindings, ...assignment } = entry;
    const grant = bindings.find((g) => digest(g.grantId) === key);

    const source = coverage.policy.projects
      .find((p) => p.projectId === projectId)
      ?.sources.find((s) => sourceKey(s) === grant?.key);

    if (
      !grant ||
      !source ||
      (source.kind !== "jobs" &&
        source.kind !== "excerpt" &&
        source.kind !== "work" &&
        source.kind !== "github")
    )
      return null;

    const scope = {
      ownerId,
      workspaceId,
      sessionId,
      profileId: coverage.profileId,
      assignment,
      grant,
      source,
    };

    const reader = sources.inspect(scope, caller);

    if (!reader) return null;
    const slice = sources.project(scope, reader, caller);

    const fact =
      slice &&
      projectLunaFacts(db, scope, slice)?.find(
        (item) => reference(scope, item, startedAt) === ref,
      );

    if (!fact || !sources.platform.current(scope)) return null;

    if (source.kind === "jobs")
      return act?.job(scope, fact, ref, reader.projectName) ?? null;
    const { assignmentId, generation, audienceId, audienceEpoch } = assignment;
    const obligation = digest([ownerId, projectId, fact.obligation]);

    const base = {
      assignmentId,
      generation,
      projectId,
      audienceId,
      audienceEpoch,
      obligation,
    };

    const options = team?.candidates(workspaceId) ?? [];

    const peers = grants(projectId, ownerId).flatMap((g): RoutingPeer[] => {
      const a = g.assignment;

      const candidate = options.find(
        (c) =>
          c.assignment.assignmentId === a.assignmentId &&
          c.assignment.generation === a.generation,
      );

      if (!candidate) return [];

      return [
        {
          id: grantKey(g),
          name: "@" + a.handle,
          hostId: candidate.hostId,
          model: candidate.model,
          projectId,
          audienceId,
          audienceEpoch,
          generation: a.generation,
          assignmentRevision: a.assignmentRevision,
          grantRevision: g.revision,
          expiresAt: g.expiresAt,
          operation: purpose,
          actions: ["read"],
          available: true,
          verified: true,
          remaining: 1,
          maxCharacters: 4000,
          deadline: expiresAt,
        },
      ];
    });

    const saved = prefs(assignmentId, generation);

    const authority: RoutingAuthority = saved?.authority ?? {
      level: "advise",
      preferred: null,
      sources: ["Explicitly selected chat excerpt"],
      recipients: peers.map(recipient),
      responsibility: purpose,
      destination,
      maxMinutes: 10,
      slot: "Manual approval",
      rule: null,
    };

    const chat = source.kind === "excerpt" ? reader.link(source.id) : null;

    const ownership: RoutingFrame["ownership"] = chat
      ? chat.status === "idle" && !chat.pending
        ? { kind: "free" }
        : { kind: "active", path: chat.path, actor: "Chat" }
      : { kind: "unknown" };

    const frame: RoutingFrame = {
      ...base,
      workspaceId,
      ownerId,
      profileId: coverage.profileId,
      project: reader.projectName,
      reference: ref,
      coverageRevision: coverage.revision,
      mandateRevision: String(saved?.revision ?? 0),
      grantId: grant.grantId,
      grantRevision: grant.grantRevision,
      expiresAt,
      authority,
      ownership,
      evidence: [
        {
          ...base,
          ref,
          revision: fact.revision,
          grantRevision: String(grant.grantRevision),
          expiresAt,
          label: fact.link,
          path: fact.path,
          link: "exact",
          source: { kind: source.kind },
        },
      ],
      requiredRefs: [ref],
      selection: {
        ...base,
        ref,
        revision: fact.revision,
        id: digest([fact.id, fact.revision, sourceKey(source)]),
        text: fact.title,
      },
      root: {
        kind: "root",
        correlation: obligation,
        budgetId: digest([assignmentId, obligation]),
        startedAt,
        deadline: expiresAt,
        remaining: 1,
        privateDestination: destination,
      },
      peers,
      rule: null,
    };

    selections.set(frame, scope);

    return frame;
  }

  function forDispatch({ binding: b, phase }: RouteRow) {
    if (b.rule) return act?.forDispatch(b) ?? null;

    return project(b, b.ownerId, phase === "delivered");
  }

  function current(row: RouteRow) {
    const b = row.binding;
    const live = sources.coverage(b.ownerId);

    if (
      !live ||
      live.policy.state !== "active" ||
      live.policy.level !== "advise" ||
      live.revision !== b.coverageRevision ||
      live.profileId !== b.profileId ||
      b.workspaceId !== workspaceId ||
      String(prefs(b.assignmentId, b.generation)?.revision ?? 0) !==
        b.mandateRevision
    )
      return "revoked";

    if (b.rule) return act?.forDispatch(b) ? "current" : "revoked";

    if (!context.getStore() || !worker) return "unknown";
    const frame = forDispatch(row);

    if (
      !frame ||
      !frame.peers.some((p) => p.id === b.target) ||
      !frame.authority.recipients.some((p) => p.id === b.target) ||
      frame.authority.level !== "coordinate" ||
      frame.ownership.kind !== "free" ||
      digest(frame.selection.text) !== b.excerptDigest
    )
      return "revoked";

    return "current";
  }

  function observation(
    row: RouteRow,
    state: Extract<Observation, { receipt: unknown }>["state"],
  ): Observation {
    const { operation } = row;

    return {
      state,
      receipt: {
        operation,
        id: operation,
        invocationId: "luna:" + operation,
        charged: worker?.started(operation) ? 1 : 0,
      },
      pendingOperations: [],
    };
  }

  function result(row: RouteRow) {
    const grant = selected(row);

    return grant && worker?.result(row.operation, grant);
  }

  async function lookup(row: RouteRow): Promise<Observation> {
    if (row.binding.rule) return act?.lookup(row) ?? { state: "unknown" };
    const output = result(row);

    if (output?.state === "answered") return observation(row, "completed");

    if (output?.state === "failed") return observation(row, "failed");

    if (output?.state === "running" && pending.has(row.operation))
      return observation(row, "running");

    if (!row.issued && !team?.runs?.load("luna:" + row.operation))
      return { state: "unclaimed" };

    return { state: "unknown" };
  }

  function request(row: RouteRow) {
    const grant = selected(row);
    const frame = forDispatch(row);

    if (
      !grant ||
      !frame ||
      frame.ownership.kind !== "free" ||
      digest(frame.selection.text) !== row.binding.excerptDigest
    )
      return null;
    const scope = selections.get(frame);

    if (!scope || scope.source.kind !== "excerpt") return null;
    const { id: threadId, sequence } = scope.source;

    return {
      threadId,
      sequence,
      scope,
      operation: row.operation,
      binding: digest(row.binding),
      purpose: row.binding.purpose,
      excerpt: frame.selection.text,
      deadline: row.binding.deadline,
      grant,
    };
  }

  return {
    ...(act && { onDiscoveryObservation: act.observe }),
    interactive(caller, run) {
      return context.run(caller, run);
    },
    project(scope, p) {
      if (p.origin === "interactive") return project(scope, p.ownerId);

      return act?.may(scope.reference, p) ? act.project(p.occurrenceId) : null;
    },
    previewCoverage(frame, change) {
      if (change.level === "act") {
        if (!frame.rule || !act)
          throw new Error("Open an approved investigation rule first.");
        const { id, revision, actionId, actionRevision, ceiling } = frame.rule;

        return {
          ...change,
          rule: { id, revision, actionId, actionRevision, ceiling },
          sources: frame.evidence.map((e) => e.label),
          recipients: frame.peers.map(recipient),
          responsibility: frame.rule.operation,
          destination: frame.rule.privateThreadId,
          maxMinutes: 10,
          slot: "Only for an approved failure event, including a matching Discovery check",
        };
      }

      if (frame.rule && change.level === "coordinate")
        throw new Error("Select a single chat excerpt for a reviewed handoff.");

      return {
        ...frame.authority,
        ...change,
        rule: null,
        recipients: frame.peers.map(recipient),
      };
    },
    async applyCoverage(frame, authority) {
      const saved = db
        .prepare(`INSERT INTO luna_route_authority(assignment,generation,revision,authority) VALUES (?,?,?,?)
ON CONFLICT(assignment) DO UPDATE SET generation=excluded.generation, revision=excluded.revision, authority=excluded.authority
WHERE luna_route_authority.generation<excluded.generation OR
(luna_route_authority.generation=excluded.generation AND luna_route_authority.revision=excluded.revision-1)`)
        .run(
          frame.assignmentId,
          frame.generation,
          Number(frame.mandateRevision) + 1,
          JSON.stringify(authority),
        );

      if (!saved.changes) throw new Error("Review Luna’s current authority.");
      await subscriber?.changed(frame.ownerId);
    },
    mayProjectOccurrence: (scope, trigger) =>
      !!act?.may(scope.reference, trigger),
    authorizedOccurrence: (trigger, binding) =>
      trigger.origin === binding.origin &&
      trigger.occurrenceId === binding.occurrenceId &&
      !!act?.forDispatch(binding),
    authorizedReservation: () => false,
    closeSuggestion() {
      throw new Error("Open the original suggestion to resolve it.");
    },
    current,
    forDispatch,
    async reserveOnce(row, guard, approval) {
      if (row.binding.rule)
        return !approval && act && guard()
          ? act.reserve(row)
          : { state: "unclaimed" };
      const input = request(row);

      if (!worker || !input || !approval || !guard())
        return { state: "unclaimed" };
      const { scope: _scope, ...details } = input;

      if (!worker.reserve({ ...details, ...approval }))
        return { state: "unclaimed" };

      return observation(row, "reserved");
    },
    lookup,
    async handoffOnce(row, _request, _limits, guard) {
      const input = request(row);

      if (!worker || !input || !guard()) return { state: "unclaimed" };
      const { operation, binding } = row;

      const {
        scope,
        threadId: _threadId,
        sequence: _sequence,
        ...details
      } = input;

      const host = worker;
      pending.add(operation);

      const finish = () => {
        pending.delete(operation);
        subscriber?.updated?.(binding.ownerId);
      };

      const live = () => {
        const phase = store.read(operation).phase;

        return (
          (phase === "submitting" || phase === "running") &&
          pending.has(operation) &&
          String(
            prefs(binding.assignmentId, binding.generation)?.revision ?? 0,
          ) === binding.mandateRevision &&
          sources.platform.current(scope)
        );
      };

      context.exit(() => {
        void host
          .submit({ ...details, current: live })
          .then(finish, finish)
          .catch(() => {
            console.warn("Refresh Luna to check the Team receipt.");
          });
      });

      return observation(row, "running");
    },
    async invokeRuleOnce(row, _rule, guard) {
      if (row.binding.rule && act) return act.invoke(row, guard);
      throw new Error("A separately reviewed rule is required.");
    },
    async stopOnce(row) {
      if (row.binding.rule) return act?.stop(row) ?? { state: "unknown" };
      worker?.stop(row.operation);
      const key = "luna:" + row.operation;
      const record = team?.runs?.load(key);

      if (!record) return { state: "unclaimed" };

      if (
        record.result.state === "answered" ||
        record.result.state === "failed"
      )
        return observation(row, "stopped");

      return { state: "unknown" };
    },
    async withdrawOnce(row) {
      if (!row.binding.rule) worker?.stop(row.operation);
    },
    async returnOnce(row, guard) {
      if (!guard()) return "revoked";

      if (row.binding.rule)
        return act?.lookup(row).state === "completed" ? "delivered" : "unknown";

      return result(row)?.state === "answered" ? "delivered" : "unknown";
    },

    deferredRecovery: (row) => !!row.binding.rule,
    refresh(row) {
      return (
        !pending.has(row.operation) ||
        (row.phase === "running" &&
          row.receipt?.charged === 0 &&
          !!worker?.started(row.operation))
      );
    },
    privateAnswer(row) {
      if (current(row) !== "current") return;
      const answer = result(row);

      if (answer?.state === "answered") return answer.text;
    },
    subscribe(events) {
      const release = act?.subscribe(events);
      subscriber = events;

      return () => {
        release?.();
        subscriber = undefined;

        for (const op of pending) worker?.stop(op);
      };
    },
  };
}
