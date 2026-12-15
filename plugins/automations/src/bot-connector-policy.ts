import type { BotSourceScope } from "@omnyo/plugin-sdk";
import { githubIntakeRequest } from "./bot-connector-request.js";
import type { Db } from "./data.js";
import { policy, hold, type Policy } from "./bot-event-contract.js";

export function sameConnectorRule(p: Policy, s: BotSourceScope, rev: number) {
  return (
    s.principalId === p.principal &&
    s.workspaceId === p.workspaceId &&
    s.projectId === p.projectId &&
    s.assignmentId === p.assignmentId &&
    s.assignmentRevision === p.assignmentRevision &&
    s.generation === p.generation &&
    s.audience === "private" &&
    p.audience === "private" &&
    s.unattended &&
    s.rule?.id === p.triggerId &&
    s.rule.revision === rev
  );
}

export function checkConnectorRule(db: Db, s: BotSourceScope, now: number) {
  const rule = s.rule;

  if (!rule || !s.unattended || s.audience !== "private") return false;

  if (
    !db
      .prepare(
        "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='bot_event_rules'",
      )
      .get()
  )
    return false;

  const row = db
    .prepare<
      [number, string, string, string, number],
      { policy: string }
    >(`SELECT policy FROM bot_event_rules
 WHERE enabled=1 AND revision=? AND json_extract(policy,'$.triggerId')=?
 AND json_extract(policy,'$.assignmentId')=? AND json_extract(policy,'$.projectId')=?
 AND json_extract(policy,'$.generation')=?`)
    .get(rule.revision, rule.id, s.assignmentId, s.projectId, s.generation);

  if (!row) return false;
  const p = policy.parse(JSON.parse(row.policy));
  const expected = githubIntakeRequest(p, rule.revision)?.scope;

  return (
    !!expected &&
    sameConnectorRule(p, s, rule.revision) &&
    p.expiresAt > now &&
    !hold(p) &&
    s.operation === expected.operation &&
    s.profileId === expected.profileId &&
    s.hostId === expected.hostId &&
    s.accountId === expected.accountId &&
    s.organizationId === expected.organizationId &&
    s.resourceId === expected.resourceId
  );
}
