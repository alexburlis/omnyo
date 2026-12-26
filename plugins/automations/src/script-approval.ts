import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  ExperimentalPluginRpcHandlerContext as Caller,
  PluginApi,
} from "@omnyo/plugin-sdk";
import { formatAutomationTrigger } from "../lib/format-schedule.js";
import { verifiedBotOwner } from "./bot-profile.js";
import {
  getAutomationForProject,
  getRunningAutomationRun,
  parseAutomationExecution,
  requireStandalone,
  setAutomationEnabled,
  type AutomationEnvValues,
  type Db,
} from "./data.js";
import { publishAutomationChange } from "./realtime.js";
import { computeNextScheduledTime } from "./schedule-helpers.js";
import {
  scriptApprovalContract,
  type Approval,
} from "./script-approval-contract.js";
import { resolveDefaultInterpreter } from "./script-files.js";
import type { ScriptMachines } from "./script-machine.js";
import type { AutomationService } from "./service.js";

export const scriptApprovalMigration = `
CREATE TABLE script_approval_requests (
  id TEXT PRIMARY KEY,
  automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  name TEXT NOT NULL,
  host_id TEXT NOT NULL,
  host_name TEXT NOT NULL,
  cron TEXT NOT NULL,
  timezone TEXT NOT NULL,
  digest TEXT NOT NULL,
  revision INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','approved','declined','revoked','changed')),
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  owner_id TEXT,
  run_id TEXT
);
CREATE INDEX script_approval_history ON script_approval_requests(automation_id, created_at);
CREATE UNIQUE INDEX script_approval_active ON script_approval_requests(automation_id)
  WHERE state IN ('pending','approved');

CREATE TRIGGER invalidate_script_request AFTER UPDATE OF
  execution,trigger_config,project_id,bot_action,run_mode,name,created_by_thread_id,enabled ON automations
WHEN NEW.execution IS NOT OLD.execution OR NEW.trigger_config IS NOT OLD.trigger_config
  OR NEW.project_id IS NOT OLD.project_id OR NEW.bot_action IS NOT OLD.bot_action
  OR NEW.run_mode IS NOT OLD.run_mode OR NEW.name IS NOT OLD.name
  OR NEW.created_by_thread_id IS NOT OLD.created_by_thread_id OR (OLD.enabled AND NOT NEW.enabled)
BEGIN
  UPDATE script_approval_requests SET state='changed'
    WHERE automation_id=OLD.id AND state IN ('pending','approved');
END;

CREATE TRIGGER stop_approved_script AFTER UPDATE OF state ON script_approval_requests
WHEN OLD.state='approved' AND NEW.state!='approved'
BEGIN
  UPDATE automations SET enabled=0,next_run_at=NULL WHERE id=NEW.automation_id;
  INSERT INTO script_machine_events(automation_id,project_id,host_id,owner_id,digest,state,at)
    SELECT automation_id,project_id,host_id,owner_id,digest,'changed',CAST(unixepoch('subsec')*1000 AS INTEGER)
    FROM script_machine_events WHERE revision=OLD.revision AND state='approved'
      AND revision=(SELECT MAX(revision) FROM script_machine_events WHERE automation_id=OLD.automation_id);
END;`;

export function hasScriptRequest(db: Db, id: string) {
  return !!db
    .prepare(
      "SELECT 1 FROM script_approval_requests WHERE automation_id=? LIMIT 1",
    )
    .get(id);
}

export function requireUnmanaged(db: Db, id: string) {
  if (hasScriptRequest(db, id))
    throw new Error(
      "Manage this script through its owner approval in the Inbox.",
    );
}

export function expirePendingScriptRequests(
  api: PluginApi,
  db: Db,
  threadId: string,
) {
  const expired = db
    .prepare<[string], { projectId: string }>(
      "UPDATE script_approval_requests SET state='changed' WHERE thread_id=? AND state='pending' RETURNING project_id projectId",
    )
    .all(threadId);

  for (const project of new Set(expired.map((r) => r.projectId)))
    publishAutomationChange(api, project, "automations-changed");
}

export function invalidateRequest(db: Db, id: string) {
  db.prepare(
    "UPDATE script_approval_requests SET state='changed' WHERE automation_id=? AND state IN ('approved','pending')",
  ).run(id);
}

type Request = Omit<
  Approval,
  "scheduleLabel" | "review" | "unavailable" | "runStatus" | "nextRunAt"
> & {
  digest: string;
  revision: number;
};

type Scope = Pick<
  Request,
  "automationId" | "projectId" | "threadId" | "hostId"
>;

const columns = `r.id,r.automation_id automationId,r.project_id projectId,r.thread_id threadId,r.name,
  r.host_id hostId,r.host_name hostName,r.cron,r.timezone,r.state,r.digest,r.revision`;

function owner(ctx: Caller) {
  const identity = verifiedBotOwner(ctx);

  if (
    ctx.callerSurface !== "app" ||
    (!identity.ownerAdminInteractive && !identity.scriptApprovalInteractive)
  )
    throw new Error("Open this approval in the owner app.");

  return identity;
}

function reviewToken(
  request: Request,
  { ownerKey, sessionId }: ReturnType<typeof owner>,
) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        ownerKey,
        sessionId,
        request.id,
        request.state,
        request.revision,
        request.digest,
        request.threadId,
        request.hostName,
        request.name,
      ]),
    )
    .digest("hex");
}

const changed = () =>
  new Error("This approval changed. Review the current request.");

export function registerScriptApprovals(
  api: PluginApi,
  db: Db,
  env: AutomationEnvValues,
  service: AutomationService,
  machines: ScriptMachines,
): NonNullable<AutomationService["requestApproval"]> {
  const byId = db.prepare<[string], Request>(
    `SELECT ${columns} FROM script_approval_requests r WHERE r.id=?`,
  );

  function read(id: string) {
    const row = byId.get(id);

    if (!row) throw changed();

    return row;
  }

  function publish(scope: Scope) {
    publishAutomationChange(api, scope.projectId, "automations-changed");
  }

  async function snapshot(scope: Scope, enabled: boolean) {
    const { automationId, threadId, projectId, hostId } = scope;
    requireStandalone(db, automationId);
    const row = getAutomationForProject(db, scope);

    if (
      !row ||
      row.runMode !== "script" ||
      row.enabled !== enabled ||
      row.origin !== "agent" ||
      row.createdByThreadId !== threadId ||
      row.triggerType !== "schedule"
    )
      throw new Error(
        "Request approval from the chat that created this paused recurring script.",
      );

    const [detail, thread] = await Promise.all([
      service.get(scope),
      api.sdk.threads.get({ threadId }),
    ]);

    const script = machines.storedScript(detail);

    if (
      !script ||
      script.trigger.triggerType !== "schedule" ||
      thread.id !== threadId ||
      thread.projectId !== projectId ||
      thread.deletedAt !== null ||
      thread.originPluginId === "automations"
    )
      throw new Error("The script or originating chat is unavailable.");

    const target = (await machines.targets(script)).choices.find(
      (host) => host.id === hostId,
    );

    if (!target) throw new Error("The selected machine is no longer enrolled.");

    const verify = () => {
      requireStandalone(db, automationId);
      const current = getAutomationForProject(db, scope);

      if (
        !current ||
        current.createdAt !== row.createdAt ||
        current.execution !== row.execution ||
        current.triggerConfig !== row.triggerConfig ||
        current.name !== row.name ||
        current.enabled !== enabled ||
        current.createdByThreadId !== threadId
      )
        throw changed();
      const execution = parseAutomationExecution(current, env);

      if (
        execution.mode !== "script" ||
        !isDeepStrictEqual(execution.env, script.env)
      )
        throw changed();
    };

    verify();

    return {
      verify,
      script,
      target,
      name: row.name,
      cron: script.trigger.cron,
      timezone: script.trigger.timezone,
      revision: machines.latest(automationId)?.revision ?? 0,
    };
  }

  async function reviewed(request: Request, ctx: Caller) {
    const session = owner(ctx);
    const current = await snapshot(request, request.state === "approved");

    if (owner(ctx).sessionId !== session.sessionId) throw changed();

    if (read(request.id).state !== request.state) throw changed();

    if (
      current.target.digest !== request.digest ||
      current.revision !== request.revision ||
      current.target.name !== request.hostName ||
      current.name !== request.name
    ) {
      invalidateRequest(db, request.automationId);
      publish(request);
      throw changed();
    }

    return current;
  }

  api.rpc.register(
    scriptApprovalContract,
    {
      async automation_approvals(_, ctx) {
        const session = owner(ctx);

        const rows = db
          .prepare<[], Request & Pick<Approval, "runStatus" | "nextRunAt">>(
            `SELECT ${columns},
          CASE WHEN r.state='approved' THEN a.next_run_at END nextRunAt,
          first_run.status runStatus
         FROM script_approval_requests r JOIN automations a ON a.id=r.automation_id
         LEFT JOIN automation_runs first_run ON first_run.id=r.run_id AND first_run.automation_id=r.automation_id
         WHERE r.state IN ('pending','approved') OR r.id IN (
           SELECT id FROM script_approval_requests WHERE state NOT IN ('pending','approved')
           ORDER BY created_at DESC,rowid DESC LIMIT 30
         ) ORDER BY r.created_at DESC,r.rowid DESC`,
          )
          .all();

        const hosts = rows.some(
          (r) => r.state === "pending" || r.state === "approved",
        )
          ? await api.sdk.hosts.list().catch(() => null)
          : null;

        if (owner(ctx).sessionId !== session.sessionId) throw changed();

        return {
          requests: rows.map((row): Approval => {
            const { digest: _digest, revision: _revision, ...summary } = row;
            const active = row.state === "pending" || row.state === "approved";
            const host = hosts?.find((h) => h.id === row.hostId);

            return {
              ...summary,
              scheduleLabel: formatAutomationTrigger({
                triggerType: "schedule",
                cron: row.cron,
                timezone: row.timezone,
              }),
              review: active ? reviewToken(row, session) : null,
              ...(active && session.scriptApprovalInteractive === "desktop"
                ? { confirmOnDesktop: true as const }
                : {}),
              unavailable: !active
                ? null
                : !hosts
                  ? "Could not load machines."
                  : !host
                    ? "Machine no longer enrolled."
                    : host.name !== row.hostName
                      ? "Machine changed."
                      : machines.hostUnavailable(host),
            };
          }),
        };
      },

      async automation_approval_detail({ id }, ctx) {
        owner(ctx);
        const request = read(id);

        if (request.state !== "pending" && request.state !== "approved")
          throw changed();
        const { script, target } = await reviewed(request, ctx);

        return {
          script: script.content,
          interpreter:
            script.interpreter ?? resolveDefaultInterpreter(script.scriptFile),
          workingDirectory: target.directory ?? "automation-storage",
          envKeys: Object.keys(script.env ?? {}).sort(),
          timeoutMs: script.timeoutMs,
        };
      },

      async automation_approval_decide({ id, action, review }, ctx) {
        owner(ctx);
        const request = read(id);
        const { automationId, projectId } = request;
        const ownerId = ctx.experimental_callerUser!.userId;
        const expected = action === "revoke" ? "approved" : "pending";

        function verify() {
          const current = read(id);

          if (
            current.state !== expected ||
            reviewToken(current, owner(ctx)) !== review
          )
            throw changed();
        }

        verify();

        if (action === "approve") {
          const current = await reviewed(request, ctx);

          if (current.target.unavailable || !current.target.serverUrl)
            throw new Error(
              "The selected machine cannot run this script right now.",
            );

          await service.run(
            { projectId, automationId, idempotencyKey: id },
            (run) => {
              current.verify();
              verify();

              const revision = machines.record(request, {
                ...request,
                ownerId,
                state: "approved",
              });

              db.prepare(`UPDATE script_approval_requests SET state='approved',owner_id=?,
            decided_at=?,revision=?,run_id=? WHERE id=?`).run(
                ownerId,
                Date.now(),
                revision,
                run.id,
                id,
              );

              if (
                !setAutomationEnabled(db, {
                  projectId,
                  automationId,
                  enabled: true,
                  lastError: null,
                  resetConsecutiveFailures: true,
                  nextRunAt: computeNextScheduledTime({
                    cron: request.cron,
                    timezone: request.timezone,
                    now: Date.now(),
                  }),
                })
              )
                throw changed();
            },
          );
        } else {
          db.transaction(() => {
            verify();

            if (action === "revoke")
              machines.record(request, {
                ...request,
                ownerId,
                state: "revoked",
              });
            db.prepare(
              `UPDATE script_approval_requests SET state=?,owner_id=?,decided_at=? WHERE id=?`,
            ).run(
              action === "revoke" ? "revoked" : "declined",
              ownerId,
              Date.now(),
              id,
            );
          }).immediate();
        }

        publish(request);

        return { ok: true as const };
      },
    },
    { experimental_discoverable: false },
  );

  return async (scope) => {
    const { automationId, projectId, threadId, hostId } = scope;
    const current = await snapshot(scope, false);
    const { target, revision, name, cron, timezone } = current;

    if (
      (target.unavailable && target.unavailable !== "Offline") ||
      !target.serverUrl ||
      (current.script.workingDirectory.type === "project" && !target.directory)
    )
      throw new Error("The selected machine cannot run this script right now.");

    const result = db
      .transaction(() => {
        current.verify();

        if (getRunningAutomationRun(db, automationId))
          throw new Error("Wait for the current run to finish.");

        const previous = db
          .prepare<[string], Request>(
            `SELECT ${columns} FROM script_approval_requests r WHERE automation_id=? AND state IN ('pending','approved')`,
          )
          .get(automationId);

        if (previous?.state === "approved") throw changed();

        if (
          previous?.digest === target.digest &&
          previous.revision === revision &&
          previous.name === name &&
          previous.hostName === target.name
        )
          return { id: previous.id, state: previous.state };

        invalidateRequest(db, automationId);
        const id = randomUUID();
        db.prepare(`INSERT INTO script_approval_requests
          (id,automation_id,project_id,thread_id,name,host_id,host_name,cron,timezone,digest,revision,state,created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,'pending',?)`).run(
          id,
          automationId,
          projectId,
          threadId,
          name,
          hostId,
          target.name,
          cron,
          timezone,
          target.digest,
          revision,
          Date.now(),
        );

        return { id, state: "pending" };
      })
      .immediate();

    publish(scope);

    return result;
  };
}
