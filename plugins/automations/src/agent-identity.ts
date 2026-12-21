import { createHash } from "node:crypto";
import type { PluginApi } from "@omnyo/plugin-sdk";
import {
  getAutomation,
  listAllAutomations,
  listRunningAutomationRunsByThread,
  reviewedAction,
  type AutomationRow,
  type Db,
} from "./data.js";
import { automationExecutionSchema } from "./rpc-types.js";

type Directory = NonNullable<PluginApi["experimental_agentAutomations"]>;

type Reader = Parameters<Directory["register"]>[0];

export const agentIdentityMigration = `
  ALTER TABLE automation_runs ADD COLUMN agent_fingerprint TEXT;
  ALTER TABLE automation_runs ADD COLUMN agent_request_id TEXT;
  ALTER TABLE automations ADD COLUMN agent_revision INTEGER NOT NULL DEFAULT 0;
  CREATE TRIGGER invalidate_agent_grants
  AFTER UPDATE OF project_id, target_thread_id, execution, trigger_config ON automations
  WHEN OLD.project_id IS NOT NEW.project_id OR OLD.target_thread_id IS NOT NEW.target_thread_id
    OR OLD.execution IS NOT NEW.execution OR OLD.trigger_config IS NOT NEW.trigger_config
  BEGIN
    UPDATE automations SET agent_revision = agent_revision + 1 WHERE id = NEW.id;
  END;
`;

function fingerprint(db: Db, row: AutomationRow): string {
  const revision = db
    .prepare<[string], { agent_revision: number }>(
      "SELECT agent_revision FROM automations WHERE id = ?",
    )
    .get(row.id)?.agent_revision;

  return createHash("sha256")
    .update(
      JSON.stringify([
        row.id,
        row.createdAt,
        revision,
        row.projectId,
        row.targetThreadId,
        row.triggerConfig,
        row.execution,
      ]),
    )
    .digest("hex");
}

export function bindAgentRequest(
  db: Db,
  automation: AutomationRow,
  runId: string,
  requestId: string,
): void {
  db.prepare(
    `UPDATE automation_runs SET agent_request_id = ?, agent_fingerprint = ?
     WHERE id = ? AND automation_id = ? AND status = 'running'`,
  ).run(requestId, fingerprint(db, automation), runId, automation.id);
}

export function copyAgentRequest(
  db: Db,
  runId: string,
  previous: string,
): void {
  db.prepare(
    `UPDATE automation_runs SET (agent_request_id, agent_fingerprint) = (
       SELECT agent_request_id, agent_fingerprint FROM automation_runs WHERE id = ?
     ) WHERE id = ? AND status = 'running'`,
  ).run(previous, runId);
}

function source(
  row: AutomationRow,
): ReturnType<Reader["list"]>[number]["source"] | null {
  let raw: unknown;

  try {
    raw = JSON.parse(row.execution);
  } catch {
    return null;
  }

  const parsed = automationExecutionSchema.safeParse(raw);

  if (!parsed.success || parsed.data.mode !== "agent") return null;

  if (row.targetThreadId !== null)
    return { type: "thread", threadId: row.targetThreadId };
  const { environment } = parsed.data;

  if (environment.type !== "host") return environment;

  return environment.hostId
    ? { type: "host", hostId: environment.hostId }
    : { type: "primary" };
}

export function agentIdentityReader(db: Db): Reader {
  return {
    list() {
      return listAllAutomations(db).flatMap((row) => {
        if (row.runMode !== "agent" || reviewedAction(db, row.id) !== null)
          return [];
        const placement = source(row);

        return placement === null
          ? []
          : [
              {
                automationId: row.id,
                projectId: row.projectId,
                name: row.name,
                fingerprint: fingerprint(db, row),
                source: placement,
              },
            ];
      });
    },
    active(threadId) {
      const runs = listRunningAutomationRunsByThread(db, threadId);

      if (runs.length === 0) return null;
      const [run] = runs;

      if (!run || runs.length !== 1 || run.runMode !== "agent")
        return "unavailable";
      const row = getAutomation(db, run.automationId);

      if (
        row?.runMode !== "agent" ||
        reviewedAction(db, row.id) !== null ||
        (row.targetThreadId !== null && row.targetThreadId !== threadId)
      )
        return "unavailable";

      const binding = db
        .prepare<
          [string],
          { requestId: string | null; fingerprint: string | null }
        >(
          `SELECT agent_request_id AS requestId, agent_fingerprint AS fingerprint
         FROM automation_runs WHERE id = ?`,
        )
        .get(run.id);

      if (!binding?.requestId || binding.fingerprint !== fingerprint(db, row))
        return "unavailable";

      return {
        automationId: row.id,
        projectId: row.projectId,
        name: row.name,
        fingerprint: binding.fingerprint,
        runId: run.id,
        requestId: binding.requestId,
      };
    },
  };
}
