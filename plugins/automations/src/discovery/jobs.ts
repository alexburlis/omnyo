import type { ExperimentalPluginRpcHandlerContext as Caller } from "@omnyo/plugin-sdk";
import type { Db } from "../data.js";
import type { LunaScope } from "../luna.js";
import { lunaFact, type LunaFact } from "../luna-contract.js";
import { openDigest, type DiscoveryRuntime } from "./runtime.js";
import { digest } from "./policy.js";
import { getRule } from "./store.js";

export function jobEnrollment(scope: LunaScope) {
  return digest([
    scope.profileId,
    scope.assignment.assignmentRevision,
    scope.grant.grantId,
    scope.grant.grantRevision,
    scope.grant.connectionRevision,
  ]);
}

export function discoveryJobs(
  db: Db,
  runtime: DiscoveryRuntime,
  scope: LunaScope,
  ctx: Caller,
): LunaFact[] {
  if (
    scope.source.kind !== "jobs" ||
    scope.sessionId !== ctx.experimental_humanActionContext?.sessionId
  )
    return [];
  const binding = jobEnrollment(scope);

  const rows = db
    .prepare<
      [string, string, string],
      { id: string; batch: string; started: number }
    >(`
 SELECT m.id, d.batch, r.started
 FROM bot_mandates m
 JOIN bot_mandate_revisions v ON v.mandate=m.id AND v.revision=m.revision
 JOIN bot_discovery_digest d ON d.mandate=m.id AND d.version=m.version
 JOIN bot_discovery_runs r ON r.mandate=m.id AND r.version=m.version
 WHERE m.state='active' AND json_extract(v.settings,'$.mode')='luna'
 AND json_extract(v.settings,'$.ownerId')=? AND json_extract(v.settings,'$.workspaceId')=?
 AND json_extract(v.settings,'$.lunaBinding')=?
 AND d.rowid=(SELECT MAX(rowid) FROM bot_discovery_digest WHERE mandate=m.id AND version=m.version AND state='confirmed')
 AND r.rowid=(SELECT MAX(rowid) FROM bot_discovery_runs WHERE mandate=m.id AND version=m.version)
 ORDER BY r.started DESC,m.id LIMIT 50`)
    .all(scope.ownerId, scope.workspaceId, binding);

  const facts: LunaFact[] = [];

  for (const { id, batch, started } of rows) {
    const rule = getRule(db, id);

    if (
      !rule ||
      !rule.mandate.sources.every(
        (s) => s.projectId === scope.assignment.projectId,
      )
    )
      continue;

    for (const item of openDigest(db, runtime, id, batch, ctx)) {
      const now = runtime.resolve(rule, item.ref);

      if (!now || now.status !== "open") continue;
      const key = digest([id, item.ref.obligation]);
      facts.push(
        lunaFact.parse({
          id: key,
          revision: digest([batch, item.ref]),
          observedAt: Math.min(now.checkedAt, started),
          title: item.title.slice(0, 512),
          actor: "Discovery",
          status: item.nextCheck.slice(0, 200),
          kind: now.signal === "failure" ? "blocked" : "opportunity",
          path: "/plugins/automations/automations/suggestions",
          link: "Review suggestions",
          obligation: { kind: "run", issuer: "discovery", runId: key },
        }),
      );

      if (facts.length === 50) return facts;
    }
  }

  return facts;
}
