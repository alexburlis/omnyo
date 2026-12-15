import { checkConnectorRule } from "./bot-connector-policy.js";
import { connectorOperation } from "./bot-connector-catalog.js";
import { mentionTarget } from "./github-mention-target.js";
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

      const connector = connectorOperation(scope.operation);

      if (scope.connector && !connector) return "rule-changed";

      if (
        (scope.unattended &&
          !connector &&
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

      if (connector) {
        if (!scope.unattended || !rule) return "rule-changed";

        if (scope.operation === "github.events.receive" && !scope.connector) {
          return checkConnectorRule(db, scope, Date.now())
            ? "allowed"
            : "rule-changed";
        }

        if (
          !scope.connector ||
          (scope.operation === "github.events.receive" &&
            !mentionTarget(scope)) ||
          rule.id !== "installation-" + scope.connector.installationId
        )
          return "rule-changed";

        return local.ceiling === "schedule" && local.backgroundLimit > 0
          ? "allowed"
          : "action-ceiling";
      }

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
