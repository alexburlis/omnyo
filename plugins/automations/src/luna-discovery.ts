import type { Db } from "./data.js";
import type {
  OnDiscoveryObservation,
  DiscoveryRuntime,
} from "./discovery/runtime.js";
import { checkpoint, getRule } from "./discovery/store.js";
import {
  eligible,
  inQuietHours,
  observationSchema,
  sourceKey,
  type Source,
} from "./discovery/policy.js";
import type { Attempt } from "./bot-events.js";
import type { EventOwner } from "./luna-act.js";
import { digest, type RouteBinding } from "./luna-routing-store.js";

type Schedule = NonNullable<RouteBinding["schedule"]>;

type Match = ReturnType<EventOwner["approved"]>[number];

type Launch = { proof: Schedule; current(): boolean };

function matches(source: Source, p: Attempt["policy"], watch: string) {
  const f = p.filter;

  return (
    f.kind === "github" &&
    source.operation === "github.watch" &&
    source.id === p.sourceGrant.id &&
    source.grantRevision === String(p.sourceGrant.revision) &&
    source.connectionRevision === p.accountRevision &&
    source.filter ===
      "github:" + f.repositoryId + ":" + f.repo + "#" + f.prNumber &&
    source.projectId === p.projectId &&
    source.generation === p.generation &&
    source.assignmentId === p.assignmentId &&
    source.audience === p.audience &&
    watch === f.watch.watchId
  );
}

export function lunaDiscovery(
  db: Db,
  events: EventOwner,
  covered: (ownerId: string, workspaceId: string, projectId: string) => boolean,
  authorized: (r: Match) => boolean,
  subscribed: DiscoveryRuntime["subscription"],
) {
  const scheduled = new Map<string, Launch>();

  function run(proof: Schedule) {
    return db
      .prepare<[string, number, string], { started: number; status: string }>(
        "SELECT started,status FROM bot_discovery_runs WHERE mandate=? AND version=? AND receipt=?",
      )
      .get(proof.id, proof.version, proof.receipt);
  }

  function current(
    proof: Schedule,
    p: Attempt["policy"],
    watch: string,
    revision: string,
    now: number,
  ) {
    const rule = getRule(db, proof.id);

    if (
      !rule ||
      rule.state !== "active" ||
      rule.version !== proof.version ||
      rule.mandate.mode !== "luna" ||
      rule.mandate.ownerId !== p.principal ||
      rule.mandate.workspaceId !== p.workspaceId ||
      inQuietHours(rule.mandate, now)
    )
      return false;
    const source = rule.mandate.sources.find((s) => s.id === p.sourceGrant.id);
    const receipt = run(proof);

    return (
      !!source &&
      source.expiresAt > now &&
      subscribed(rule, source) &&
      matches(source, p, watch) &&
      !!receipt &&
      ["running", "complete", "partial"].includes(receipt.status) &&
      proof.expiresAt > now &&
      proof.expiresAt === receipt.started + rule.mandate.caps.minutes * 60000 &&
      proof.evidence === digest([rule.revision, source, watch, revision])
    );
  }

  const observe: OnDiscoveryObservation = async (
    rule,
    occurrence,
    observation,
    runtime,
  ) => {
    const mandate = rule.mandate;
    const { ref } = observation;

    if (
      mandate.mode !== "luna" ||
      occurrence.trigger !== "timer" ||
      occurrence.id !== rule.id ||
      occurrence.version !== rule.version ||
      observation.signal !== "failure" ||
      observation.missingRead ||
      !eligible(mandate, [observation], runtime.now()).length ||
      inQuietHours(mandate, runtime.now())
    )
      return;
    const source = mandate.sources.find((s) => s.id === ref.sourceId);

    if (
      !source ||
      source.operation !== "github.watch" ||
      !covered(mandate.ownerId, mandate.workspaceId, source.projectId) ||
      !runtime.current(rule) ||
      !runtime.subscription(rule, source)
    )
      return;

    const proof = {
      id: rule.id,
      version: rule.version,
      receipt: occurrence.receipt,
      evidence: digest([rule.revision, source, ref.objectId, ref.revision]),
      expiresAt: 0,
    };

    const receipt = run(proof);

    if (
      !receipt ||
      receipt.status !== "running" ||
      occurrence.at > receipt.started ||
      occurrence.at < rule.changedAt
    )
      return;
    const cp = checkpoint(db, rule, sourceKey(mandate, source), source.cursor);

    if (cp.pending || cp.coveredAt === null || cp.coveredAt < receipt.started)
      return;
    proof.expiresAt = receipt.started + mandate.caps.minutes * 60000;

    const options = events
      .approved(mandate.ownerId, mandate.workspaceId, source.projectId)
      .filter((r) => matches(source, r.policy, ref.objectId) && authorized(r));

    const selected = options.length === 1 ? options[0] : undefined;

    if (!selected) return;

    const valid = () => {
      if (
        !current(
          proof,
          selected.policy,
          ref.objectId,
          ref.revision,
          runtime.now(),
        ) ||
        !runtime.current(rule) ||
        !runtime.subscription(rule, source) ||
        !authorized(selected)
      )
        return false;
      const live = observationSchema.safeParse(runtime.resolve(rule, ref));

      return (
        live.success &&
        !!eligible(mandate, [live.data], runtime.now()).length &&
        digest({ ...observation, checkedAt: 0 }) ===
          digest({ ...live.data, checkedAt: 0 })
      );
    };

    if (!valid()) return;
    await events.wake(
      selected.key,
      selected.revision,
      ref.revision,
      valid,
      async (id, start) => {
        if (!valid() || scheduled.has(id)) return;
        scheduled.set(id, { proof, current: valid });

        try {
          await start();
        } finally {
          scheduled.delete(id);
        }
      },
    );
  };

  return {
    observe,
    schedule: (id: string) => scheduled.get(id)?.proof,
    valid(attempt: Attempt, proof: Schedule) {
      const { policy: p, event: e } = attempt;
      const launch = scheduled.get(attempt.reference.requestId);

      return (
        p.filter.kind === "github" &&
        current(proof, p, p.filter.watch.watchId, e.revision, Date.now()) &&
        (!launch || launch.current())
      );
    },
  };
}
