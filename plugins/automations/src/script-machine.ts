import { createHash } from "node:crypto";
import { basename } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  defineRpcContract,
  type ExperimentalPluginRpcHandlerContext as Caller,
  type PluginApi,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import { verifiedBotOwner } from "./bot-profile.js";
import {
  getAutomationForProject,
  parseAutomationExecution,
  parseAutomationTrigger,
  requireStandalone,
  reviewedAction,
  type AutomationEnvValues,
  type AutomationRow,
  type Db,
} from "./data.js";
import { publishAutomationChange } from "./realtime.js";
import {
  projectAutomationInputSchema,
  type AutomationDetailReadResult,
  type AutomationScriptWorkingDirectory,
  type AutomationTrigger,
  type ScriptMachineReview,
} from "./rpc-types.js";
import {
  readAutomationScript,
  resolveDefaultInterpreter,
} from "./script-files.js";
import {
  hasScriptRequest,
  requireUnmanaged,
  invalidateRequest,
} from "./script-approval.js";
import type { StoredScriptRunArgs } from "./script-runner.js";
import type { AutomationService } from "./service.js";
import { projectPathForHost } from "./working-directory.js";

export const scriptMachineMigration = `
CREATE TABLE script_machine_events (
  revision INTEGER PRIMARY KEY,
  automation_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  host_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('approved','revoked','changed')),
  at INTEGER NOT NULL
);
CREATE INDEX script_machine_history ON script_machine_events(automation_id, revision);
CREATE TRIGGER invalidate_script_machine AFTER UPDATE OF execution, trigger_config, project_id, bot_action ON automations
WHEN NEW.execution IS NOT OLD.execution OR NEW.trigger_config IS NOT OLD.trigger_config
  OR NEW.project_id IS NOT OLD.project_id OR NEW.bot_action IS NOT OLD.bot_action
BEGIN
  INSERT INTO script_machine_events(automation_id,project_id,host_id,owner_id,digest,state,at)
  SELECT automation_id,project_id,host_id,owner_id,digest,'changed',CAST(unixepoch('subsec')*1000 AS INTEGER)
  FROM script_machine_events WHERE revision=(
    SELECT MAX(revision) FROM script_machine_events WHERE automation_id=OLD.id
  ) AND state='approved';
END;`;

const decision = projectAutomationInputSchema.extend({
  revision: z.int().nonnegative(),
  hostId: z.string().min(1),
  action: z.discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("approve"),
      review: z.string().length(64),
    }),
    z.strictObject({ type: z.literal("revoke") }),
  ]),
});

export const scriptMachineContract = defineRpcContract({
  automation_script_machine: { input: decision, output: z.null() },
});

type Binding = {
  revision: number;
  hostId: string;
  ownerId: string;
  digest: string;
  state: "approved" | "changed" | "revoked";
  at: number;
};

type Script = Pick<
  StoredScriptRunArgs,
  | "automationId"
  | "projectId"
  | "scriptFile"
  | "interpreter"
  | "timeoutMs"
  | "env"
> & {
  workingDirectory: AutomationScriptWorkingDirectory;
  trigger: AutomationTrigger;
  createdAt: number;
  content: string;
};

const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

function storedScript(detail: AutomationDetailReadResult): Script | null {
  if ("problem" in detail || detail.execution.mode !== "script") return null;

  const {
    script,
    storedScriptPath,
    interpreter,
    timeoutMs,
    workingDirectory,
    env,
  } = detail.execution;

  if (!script || !storedScriptPath) return null;

  return {
    automationId: detail.id,
    projectId: detail.projectId,
    trigger: detail.trigger,
    createdAt: detail.createdAt,
    scriptFile: basename(storedScriptPath),
    content: script,
    interpreter,
    timeoutMs,
    workingDirectory,
    env,
  };
}

function definition(script: Script) {
  return hash([
    script.automationId,
    script.createdAt,
    script.projectId,
    script.trigger,
    script.scriptFile,
    script.content,
    script.interpreter ?? resolveDefaultInterpreter(script.scriptFile),
    script.timeoutMs,
    script.workingDirectory,
    Object.entries(script.env ?? {}).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    ),
  ]);
}

export class ScriptMachineUnavailable extends Error {}

function hostUnavailable(
  host: Awaited<ReturnType<PluginApi["sdk"]["hosts"]["list"]>>[number],
) {
  if (host.status !== "connected") return "Offline";

  return host.lifecycle.phase !== "active" ||
    host.availability !== "available" ||
    host.executionEnabled === false ||
    host.maxPermissionMode !== "full" ||
    host.sharing?.sandboxed === true
    ? "Execution unavailable"
    : null;
}

export function createScriptMachines(
  api: PluginApi,
  db: Db,
  env: AutomationEnvValues,
  defaultHost: string,
) {
  const latest = (id: string) =>
    db
      .prepare<[string], Binding>(
        `SELECT revision, host_id hostId, owner_id ownerId, digest, state, at
     FROM script_machine_events WHERE automation_id=? ORDER BY revision DESC LIMIT 1`,
      )
      .get(id);

  function record(
    script: { automationId: string; projectId: string },
    binding: Omit<Binding, "at">,
  ) {
    const { automationId, projectId } = script;
    const { revision, hostId, ownerId, digest, state } = binding;

    const written = db
      .prepare(`INSERT INTO script_machine_events(automation_id,project_id,host_id,owner_id,digest,state,at)
      SELECT @automationId,@projectId,@hostId,@ownerId,@digest,@state,@at
      WHERE COALESCE((SELECT MAX(revision) FROM script_machine_events WHERE automation_id=@automationId),0)=@revision`)
      .run({
        automationId,
        projectId,
        hostId,
        ownerId,
        digest,
        state,
        revision,
        at: Date.now(),
      });

    if (!written.changes)
      throw new Error("Machine approval changed. Review it again.");

    return Number(written.lastInsertRowid);
  }

  function invalidate(script: { automationId: string; projectId: string }) {
    invalidateRequest(db, script.automationId);
    const current = latest(script.automationId);

    if (current?.state === "approved")
      record(script, { ...current, state: "changed" });
  }

  async function targets(script: Script) {
    const [hosts, project, config] = await Promise.all([
      api.sdk.hosts.list(),
      script.workingDirectory.type === "project"
        ? api.sdk.projects.get({ projectId: script.projectId })
        : null,
      api.sdk.system.config(),
    ]);

    const source = definition(script);

    const choices = hosts.map((host) => {
      const directory =
        script.workingDirectory.type === "path"
          ? script.workingDirectory.path
          : script.workingDirectory.type === "project"
            ? projectPathForHost(project, host.id)
            : null;

      const serverUrl =
        host.id === config.primaryHostId
          ? api.server.loopbackBaseUrl
          : api.server.experimental_appUrl;

      const unavailable =
        hostUnavailable(host) ??
        (serverUrl === null
          ? "Omnyo app URL required"
          : script.workingDirectory.type === "project" && !directory
            ? "No project source"
            : null);

      return {
        id: host.id,
        name: host.name,
        directory,
        serverUrl,
        unavailable,
        digest: hash([source, host.id, host.createdAt, directory, serverUrl]),
      };
    });

    return { choices, defaultId: defaultHost || config.primaryHostId };
  }

  async function review(
    detail: AutomationDetailReadResult,
    ctx: Caller,
  ): Promise<AutomationDetailReadResult> {
    const script = storedScript(detail);

    if (
      !script ||
      "problem" in detail ||
      detail.execution.mode !== "script" ||
      hasScriptRequest(db, detail.id) ||
      reviewedAction(db, detail.id) !== null
    )
      return detail;
    const execution = detail.execution;

    if (!ctx.experimental_humanActionContext?.ownerAdminInteractive)
      return {
        ...detail,
        execution: { ...execution, machineReview: "verify-owner" },
      };
    const owner = verifiedBotOwner(ctx, true);
    const available = await targets(script).catch(() => null);

    if (verifiedBotOwner(ctx, true).sessionId !== owner.sessionId)
      throw new Error("Owner session changed. Review again.");
    const binding = latest(detail.id);
    const revision = binding?.revision ?? 0;

    const selected = available?.choices.find(
      (choice) => choice.id === binding?.hostId,
    );

    const history = db
      .prepare<[string], ScriptMachineReview["history"][number]>(
        `SELECT revision,host_id hostId,state,owner_id ownerId,at
       FROM script_machine_events WHERE automation_id=? ORDER BY revision DESC LIMIT 10`,
      )
      .all(detail.id);

    const machineReview: ScriptMachineReview = {
      revision,
      history,
      state:
        binding?.state === "approved" &&
        selected &&
        selected.digest !== binding.digest
          ? "changed"
          : (binding?.state ?? "default"),
      hostId: binding?.hostId ?? available?.defaultId ?? null,
      at: binding?.at ?? null,
      error: !available
        ? "Could not load machines. Refresh to try again."
        : binding && !selected
          ? "The selected machine is no longer enrolled."
          : null,
      choices:
        available?.choices.map(
          ({ id, name, directory, unavailable, digest }) => ({
            id,
            name,
            directory,
            unavailable,
            review: unavailable
              ? null
              : hash([owner.ownerKey, owner.sessionId, revision, digest]),
          }),
        ) ?? [],
    };

    return {
      ...detail,
      execution: {
        ...execution,
        interpreter:
          execution.interpreter ?? resolveDefaultInterpreter(script.scriptFile),
        machineReview,
      },
    };
  }

  function register(service: AutomationService) {
    api.rpc.register(
      scriptMachineContract,
      {
        async automation_script_machine(input, ctx) {
          const owner = verifiedBotOwner(ctx, true);
          const { projectId, automationId, hostId, revision, action } = input;
          const key = { projectId, automationId };
          const row = getAutomationForProject(db, key);

          if (!row || row.runMode !== "script")
            throw new Error("Stored script unavailable.");
          requireStandalone(db, automationId);
          requireUnmanaged(db, automationId);
          const ownerId = ctx.experimental_callerUser!.userId;

          if (action.type === "revoke") {
            const previous = latest(automationId);

            if (
              !previous ||
              previous.revision !== revision ||
              previous.hostId !== hostId ||
              previous.state === "revoked"
            )
              throw new Error("Machine approval changed. Refresh first.");
            record(key, { ...previous, ownerId, state: "revoked" });
          } else {
            const script = storedScript(await service.get(key));

            if (!script) throw new Error("Stored script unavailable.");

            const target = (await targets(script)).choices.find(
              (choice) => choice.id === hostId,
            );

            const current = getAutomationForProject(db, key);

            if (
              verifiedBotOwner(ctx, true).sessionId !== owner.sessionId ||
              !target ||
              target.unavailable ||
              hash([
                owner.ownerKey,
                owner.sessionId,
                revision,
                target.digest,
              ]) !== action.review ||
              !current ||
              current.createdAt !== row.createdAt ||
              current.execution !== row.execution ||
              current.triggerConfig !== row.triggerConfig
            )
              throw new Error("Script or machine changed. Review it again.");
            requireStandalone(db, automationId);
            requireUnmanaged(db, automationId);
            record(key, {
              revision,
              hostId,
              ownerId,
              state: "approved",
              digest: target.digest,
            });
          }

          publishAutomationChange(api, projectId, "automations-changed");

          return null;
        },
      },
      { experimental_discoverable: false },
    );
  }

  async function approved(
    current: Binding,
    args: Omit<StoredScriptRunArgs, "workingDir">,
    workingDirectory: AutomationScriptWorkingDirectory,
    automation: AutomationRow,
  ) {
    if (current.state !== "approved")
      throw new ScriptMachineUnavailable(
        "Script machine approval " +
          current.state +
          ". Review this automation.",
      );

    const content = await readAutomationScript({
      dataDir: args.pluginDataDir,
      automationId: args.automationId,
      scriptFile: args.scriptFile,
    }).catch(() => {
      throw new ScriptMachineUnavailable(
        "Stored script unavailable. Review this automation.",
      );
    });

    const available = await targets({
      ...args,
      content,
      createdAt: automation.createdAt,
      trigger: parseAutomationTrigger(automation.triggerConfig),
      workingDirectory,
    }).catch(() => {
      throw new ScriptMachineUnavailable(
        "Could not verify the selected machine or project.",
      );
    });

    const target = available.choices.find(
      (choice) => choice.id === current.hostId,
    );

    if (!target || target.unavailable || !target.serverUrl)
      throw new ScriptMachineUnavailable(
        "Script machine unavailable: " +
          (target?.unavailable ?? "not enrolled"),
      );
    const row = getAutomationForProject(db, args);

    if (
      !row ||
      reviewedAction(db, row.id) !== null ||
      latest(row.id)?.revision !== current.revision
    )
      throw new ScriptMachineUnavailable(
        "Script machine approval changed before dispatch.",
      );

    if (hasScriptRequest(db, row.id)) {
      const approval = db
        .prepare<[string, number, string], { name: string }>(
          `SELECT r.host_name name FROM script_approval_requests r JOIN automation_runs run ON run.automation_id=r.automation_id
       WHERE r.automation_id=? AND r.state='approved' AND r.revision=? AND run.id=? AND run.status='running'
       AND (run.id=r.run_id OR run.trigger='schedule')`,
        )
        .get(row.id, current.revision, args.runId);

      if (!approval)
        throw new ScriptMachineUnavailable(
          "Run outside the approved script schedule.",
        );

      if (approval.name !== target.name) {
        invalidate(args);
        throw new ScriptMachineUnavailable(
          "Machine changed. Review the machine again.",
        );
      }
    }

    const execution = parseAutomationExecution(row, env);

    if (
      target.digest !== current.digest ||
      row.triggerConfig !== automation.triggerConfig ||
      row.execution !== automation.execution ||
      execution.mode !== "script" ||
      !isDeepStrictEqual(execution.env, args.env)
    ) {
      invalidate(args);
      throw new ScriptMachineUnavailable(
        "Script changed. Review the machine again.",
      );
    }

    return {
      hostId: current.hostId,
      serverUrl: target.serverUrl,
      content,
      directory: target.directory,
    };
  }

  return {
    latest,
    invalidate,
    register,
    review,
    approved,
    targets,
    record,
    storedScript,
    hostUnavailable,
    requireUnmanaged: (id: string) => requireUnmanaged(db, id),
  };
}

export type ScriptMachines = ReturnType<typeof createScriptMachines>;
