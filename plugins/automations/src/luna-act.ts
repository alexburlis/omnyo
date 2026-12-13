import { lunaDiscovery } from "./luna-discovery.js";
import type { Db } from "./data.js";
import type { productionLuna } from "./luna-production.js";
import type { LunaScope } from "./luna.js";
import type { LunaFact } from "./luna-contract.js";
import type {
  LunaRoutingPlatform,
  Observation,
  RoutingTrigger,
} from "./luna-routing.js";
import type { RoutingFrame, RoutingPeer } from "./luna-routing-policy.js";
import { recipient } from "./luna-routing-policy.js";
import {
  digest,
  routeStore,
  type RouteRow,
  type RouteBinding,
} from "./luna-routing-store.js";
import type { RoutingAuthority } from "./luna-routing-contract.js";
import type { createBotEvents, EventSponsor, Effect } from "./bot-events.js";

export type EventOwner = ReturnType<typeof createBotEvents>["luna"];

type Rule = ReturnType<EventOwner["approved"]>[number];

type Subscriber = Parameters<LunaRoutingPlatform["subscribe"]>[0];

type Approved = NonNullable<ReturnType<EventOwner["read"]>>;

type Preferences = (
  assignment: string,
  generation: number,
) => { revision: number; authority: RoutingAuthority } | undefined;

function fact(rule: Rule): LunaFact[] {
  const { policy: p } = rule;
  const f = p.filter;

  if (
    f.kind !== "github" ||
    !p.allowance ||
    p.level !== "investigate" ||
    p.audience !== "private" ||
    p.edit
  )
    return [];
  const id = "rule:" + rule.key;

  const path = [f.watch.profileId, p.projectId, p.assignmentId]
    .map(encodeURIComponent)
    .join("/");

  return [
    {
      id,
      revision: digest([rule.revision, p]),
      observedAt: rule.enabled_at,
      title: (f.repo + " #" + f.prNumber + " · " + f.name).slice(0, 512),
      link: "Investigate privately · revision " + rule.revision,
      kind: "opportunity",
      status: "Approved rule",
      actor: "Automations",
      path: "/plugins/automations/automations/profile/" + path,
      obligation: { kind: "run", issuer: "automations", runId: id },
    },
  ];
}

function describe(
  f: LunaFact,
  scope: LunaScope,
  ref: string,
  project: string,
  prefs: Preferences,
  rule: Rule,
  approved?: Approved,
): RoutingFrame | null {
  const { policy: p } = rule;
  const { allowance, filter } = p;

  if (
    !allowance ||
    filter.kind !== "github" ||
    p.assignmentId === scope.assignment.assignmentId
  )
    return null;
  const { ownerId, workspaceId, profileId, grant, assignment } = scope;

  const { assignmentId, generation, projectId, audienceId, audienceEpoch } =
    assignment;

  const saved = prefs(assignmentId, generation);
  const attempt = approved?.attempt;
  const request = attempt?.reference.requestId;
  const e = attempt?.event;
  const revision = rule.revision;
  const expiresAt = Math.min(p.expiresAt, attempt?.expiresAt ?? Infinity);
  const startedAt = e?.occurredAt ?? rule.enabled_at;
  const operation = "Investigate a failed check privately";

  const peer: RoutingPeer = {
    id: p.assignmentId,
    name: filter.watch.profileId,
    hostId: allowance.hostId,
    model: allowance.model,
    generation: p.generation,
    projectId,
    audienceId,
    audienceEpoch,
    assignmentRevision: p.assignmentRevision,
    grantRevision: allowance.grant.revision,
    expiresAt,
    operation,
    actions: ["read"],
    available: true,
    verified: true,
    remaining: 1,
    maxCharacters: 4000,
    deadline: expiresAt,
  };

  const named = {
    id: p.triggerId,
    revision,
    actionId: p.actionId,
    actionRevision: p.actionRevision,
    ceiling: "investigate" as const,
  };

  const authority: RoutingAuthority = saved?.authority ?? {
    level: "advise",
    preferred: null,
    rule: null,
    recipients: [recipient(peer)],
    maxMinutes: 10,
    slot: "Only when this approved rule is due",
    destination: p.privateThreadId,
    responsibility: operation,
    sources: [f.title],
  };

  const obligation = e
    ? digest([
        e.repositoryId,
        e.prNumber,
        e.head,
        e.provider,
        e.checkId,
        e.runId,
        e.attempt,
        e.revision,
        p.actionId,
      ])
    : f.id;

  const base = {
    projectId,
    assignmentId,
    generation,
    audienceId,
    audienceEpoch,
    obligation,
  };

  return {
    ...base,
    workspaceId,
    ownerId,
    profileId,
    project,
    reference: ref,
    coverageRevision: assignment.assignmentRevision,
    mandateRevision: String(saved?.revision ?? 0),
    grantId: grant.grantId,
    grantRevision: grant.grantRevision,
    expiresAt,
    authority,
    evidence: [
      {
        ...base,
        ref,
        revision: f.revision,
        grantRevision: String(grant.grantRevision),
        expiresAt,
        label: f.title,
        path: f.path,
        link: "exact",
        source: { kind: e ? "github" : "jobs" },
      },
    ],
    requiredRefs: [ref],
    selection: {
      ...base,
      ref,
      revision: f.revision,
      id: request ?? f.id,
      text: f.title,
    },
    ownership: request ? { kind: "free" } : { kind: "unknown" },
    root: {
      kind: "root",
      correlation: request ?? f.id,
      budgetId: request ?? f.id,
      startedAt,
      deadline: expiresAt,
      remaining: 1,
      privateDestination: p.privateThreadId,
    },
    peers: [peer],
    rule: {
      ...named,
      target: p.assignmentId,
      generation: p.generation,
      principal: ownerId,
      audience: audienceId,
      privateThreadId: p.privateThreadId,
      projectId,
      operation,
      approvalId: digest([rule.key, rule.enabled_at, f.revision]),
      checks: request ? "passed" : "held",
      expiresAt,
    },
  };
}

export function lunaEvents(
  db: Db,
  sources: ReturnType<typeof productionLuna>,
  events: EventOwner,
  prefs: Preferences,
  stopInvalid: (requestId: string) => void,
  subscribed: import("./discovery/runtime.js").DiscoveryRuntime["subscription"],
) {
  let listener: Subscriber | undefined;

  type Start = Parameters<EventSponsor["submit"]>[1];

  const inflight = new Map<
    string,
    { start: Start; effect?: Effect; issued: boolean }
  >();

  const store = routeStore(db, Date.now);

  const find = db.prepare<[string], { operation: string }>(
    "SELECT operation FROM luna_routes WHERE json_extract(binding,'$.occurrenceId')=? AND phase!='denied'",
  );

  function rowFor(id: string) {
    const entry = find.get(id);

    return entry && store.read(entry.operation);
  }

  function list(scope: LunaScope) {
    return events.approved(
      scope.ownerId,
      scope.workspaceId,
      scope.assignment.projectId,
    );
  }

  sources.registerJobs((scope) => list(scope).flatMap(fact));

  function job(
    scope: LunaScope,
    selected: LunaFact,
    ref: string,
    project: string,
  ) {
    const r = list(scope).find(
      (x) =>
        "rule:" + x.key === selected.id &&
        fact(x)[0]?.revision === selected.revision,
    );

    return r ? describe(selected, scope, ref, project, prefs, r) : null;
  }

  const discovery = lunaDiscovery(
    db,
    events,
    (ownerId, workspaceId, projectId) =>
      sources.jobScope(ownerId, projectId)?.workspaceId === workspaceId,
    (rule) => {
      const p = rule.policy;
      const scope = sources.jobScope(p.principal, p.projectId);

      if (!scope || scope.workspaceId !== p.workspaceId) return false;

      const saved = prefs(
        scope.assignment.assignmentId,
        scope.assignment.generation,
      )?.authority;

      return (
        saved?.level === "act" &&
        saved.rule?.id === p.triggerId &&
        saved.rule.revision === rule.revision &&
        saved.rule.actionId === p.actionId &&
        saved.rule.actionRevision === p.actionRevision &&
        saved.rule.ceiling === "investigate"
      );
    },
    subscribed,
  );

  function project(id: string) {
    const approved = events.read(id);

    if (!approved) return null;
    const { attempt: a } = approved;
    const p = a.policy;
    const scope = sources.jobScope(p.principal, p.projectId);

    if (
      !scope ||
      p.workspaceId !== scope.workspaceId ||
      a.mode !== "diagnose" ||
      a.reference.requestId !== id ||
      p.level !== "investigate" ||
      p.edit
    )
      return null;

    const r = list(scope).find(
      (x) => x.revision === a.revision && digest(x.policy) === digest(p),
    );

    const f = r && fact(r)[0];

    if (!r || !f) return null;
    const schedule = discovery.schedule(id) ?? rowFor(id)?.binding.schedule;

    if (schedule && !discovery.valid(a, schedule)) return null;

    const ref = digest([
      scope.grant,
      f.revision,
      id,
      a.event.revision,
      ...(schedule ? [schedule] : []),
    ]);

    const frame = describe(f, scope, ref, p.projectId, prefs, r, approved);

    if (
      !frame ||
      frame.authority.level !== "act" ||
      !frame.rule ||
      !frame.authority.rule ||
      frame.authority.rule.id !== p.triggerId ||
      frame.authority.rule.revision !== a.revision ||
      frame.authority.rule.actionId !== p.actionId ||
      frame.authority.rule.actionRevision !== p.actionRevision ||
      frame.authority.rule.ceiling !== "investigate" ||
      frame.authority.destination !== p.privateThreadId
    )
      return null;

    if (schedule) {
      frame.schedule = schedule;
      frame.root.deadline = Math.min(frame.root.deadline, schedule.expiresAt);
    }

    return frame;
  }

  function forDispatch(b: RouteBinding) {
    if (b.origin !== (b.schedule ? "scheduled" : "event") || !b.occurrenceId)
      return null;
    const f = project(b.occurrenceId);

    return f?.rule &&
      b.reference === f.reference &&
      b.mandateRevision === f.mandateRevision &&
      b.rule?.approvalId === f.rule.approvalId &&
      b.grantId === f.grantId &&
      b.grantRevision === f.grantRevision &&
      b.ownerId === f.ownerId &&
      b.workspaceId === f.workspaceId &&
      b.projectId === f.projectId &&
      b.target === f.rule.target &&
      b.targetGeneration === f.rule.generation
      ? f
      : null;
  }

  function outcome(row: RouteRow, effect?: Effect): Observation {
    const { operation, binding: b } = row;

    if (!b.occurrenceId || effect?.kind === "unknown")
      return { state: "unknown" };

    const state =
      effect?.kind === "report"
        ? "completed"
        : effect?.kind === "active"
          ? "running"
          : effect?.kind === "follow"
            ? "takeover"
            : effect?.kind === "held"
              ? "declined"
              : effect?.kind === "failed"
                ? "failed"
                : !effect
                  ? "reserved"
                  : "failed";

    return {
      state,
      receipt: {
        operation,
        id: b.occurrenceId,
        invocationId: b.occurrenceId,
        charged: state === "completed" || state === "running" ? 1 : 0,
      },
      pendingOperations: [],
    };
  }

  function lookup(row: RouteRow): Observation {
    const id = row.binding.occurrenceId;
    const effect = id && events.read(id)?.effect;

    return effect ? outcome(row, effect) : { state: "unknown" };
  }

  const sponsor: EventSponsor = {
    async submit(attempt, start) {
      const id = attempt.reference.requestId;

      const frame =
        listener &&
        attempt.mode === "diagnose" &&
        sources.jobScope(attempt.policy.principal, attempt.policy.projectId)
          ? project(id)
          : null;

      if (!listener || !frame)
        return discovery.schedule(id)
          ? {
              kind: "held",
              reason: "Check the Discovery subscription and review this rule.",
            }
          : start(() => true);

      if (inflight.has(id) || rowFor(id)) return { kind: "unknown" };

      const call: { start: Start; effect?: Effect; issued: boolean } = {
        start,
        issued: false,
      };

      inflight.set(id, call);

      try {
        await listener.occurrence(
          { projectId: frame.projectId, reference: frame.reference },
          { origin: frame.schedule ? "scheduled" : "event", occurrenceId: id },
        );

        if (call.effect) return call.effect;

        return call.issued
          ? { kind: "unknown" }
          : {
              kind: "held",
              reason: "Review the current Luna rule and coverage.",
            };
      } finally {
        inflight.delete(id);
      }
    },
    current(id) {
      const row = rowFor(id);

      return (
        !row ||
        ([
          "submitting",
          "running",
          "unknown",
          "returning",
          "delivered",
        ].includes(row.phase) &&
          !!forDispatch(row.binding))
      );
    },
    async recover() {
      for (const row of store.pending()) {
        if (row.binding.rule && !inflight.has(row.binding.occurrenceId ?? ""))
          await listener?.reconcile(row.operation);
      }
    },
    async settled(id) {
      const row = rowFor(id);

      if (row) await listener?.reconcile(row.operation);
    },
  };

  return {
    observe: discovery.observe,
    job,
    project,
    forDispatch,
    lookup,
    subscribe(eventsListener: Subscriber) {
      listener = eventsListener;
      const release = events.bind(sponsor);

      return () => {
        listener = undefined;
        release();
      };
    },
    may(ref: string, t: RoutingTrigger) {
      const f = project(t.occurrenceId);

      return (
        t.origin === (f?.schedule ? "scheduled" : "event") &&
        f?.reference === ref
      );
    },
    reserve(row: RouteRow) {
      return outcome(row);
    },
    async invoke(row: RouteRow, guard: () => boolean): Promise<Observation> {
      const id = row.binding.occurrenceId;
      const call = id && inflight.get(id);

      if (!call || call.issued || !guard()) return { state: "unclaimed" };
      call.issued = true;
      call.effect = await call.start(guard);

      return outcome(row, call.effect);
    },
    stop(row: RouteRow): Observation {
      if (row.binding.occurrenceId) stopInvalid(row.binding.occurrenceId);
      const status = lookup(row);

      return status.state === "running" ? { state: "unknown" } : status;
    },
  };
}
