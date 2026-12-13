import { watchTarget } from "./bot-operation-catalog.js";
import type { BotAccessPolicy } from "./bot-access.js";
import { localSchema } from "./bot-profile-contract.js";
import type { Db } from "./data.js";

export function assignmentPolicy(db: Db): BotAccessPolicy {
  const assignment = db.prepare<
    [string, string, string, string, number, number],
    { profileState: string; state: string; local: string }
  >(
    `SELECT p.state profileState, a.state, a.local
     FROM bot_assignments a JOIN bot_profiles p ON a.profile_id=p.id
     WHERE p.owner=? AND p.id=? AND a.project_id=? AND a.id=? AND a.generation=? AND a.revision=?
     AND p.state <> 'archived' AND a.state <> 'removed'`,
  );

  return {
    check(scope, phase) {
      const current = assignment.get(
        scope.workspaceId,
        scope.profileId,
        scope.projectId,
        scope.assignmentId,
        scope.generation,
        scope.assignmentRevision,
      );

      if (!current) return "assignment-changed";

      if (scope.audience !== "private") return "workspace-policy";
      const local = localSchema.parse(JSON.parse(current.local));

      if (local.hostId && local.hostId !== scope.hostId) return "host-policy";

      if (
        (scope.unattended &&
          !watchTarget(scope) &&
          !(
            local.ceiling === "schedule" &&
            !scope.rule &&
            (scope.operation === "private.ask" ||
              [
                "schedule.input",
                "github.logs.read",
                "github.diff.read",
                "sentry.issues.summary",
              ].includes(scope.operation))
          )) ||
        current.profileState === "paused" ||
        current.state !== "active" ||
        (phase === "execute" && current.profileState !== "active")
      )
        return "action-ceiling";
      const rule = scope.rule;

      if (
        rule &&
        !assignmentRules(db, scope.assignmentId).some(
          (r) => r.id === rule.id && r.revision === rule.revision,
        )
      )
        return "rule-changed";

      return "allowed";
    },
  };
}

export function assignmentRules(db: Db, assignmentId: string) {
  return db
    .prepare<[string], { id: string; name: string; revision: number }>(
      `SELECT a.id, a.name, a.updated_at revision FROM bot_profile_bindings b
       JOIN automations a ON a.id=b.source_id AND a.project_id=b.project_id
       WHERE b.assignment_id=? AND b.source='automation' AND b.released_at IS NULL
       ORDER BY a.name, a.id`,
    )
    .all(assignmentId);
}
