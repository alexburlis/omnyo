import {
  investigationMigration,
  investigationCallbackMigration,
} from "@omnyo/plugin-sdk";
import { registerProfiles } from "./bot-profile.js";
import { profileMigration } from "./bot-profile-store.js";
import {
  createWorkflowImports,
  workflowImportMigration,
  workflowRevisionMigration,
  workflowCliBindingMigration,
  openSeoCopyRevision,
} from "./workflow-import.js";
import {
  createWorkflowDispatch,
  workflowDispatchMigration,
} from "./workflow-dispatch.js";
import {
  workflowRpcContract,
  type WorkflowHandlers,
} from "./workflow-contract.js";
import { publishAutomationChange } from "./realtime.js";
import type { PluginApi, PluginAgentToolResult } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { openSeoRpcContract } from "./openseo-contract.js";
import {
  createOpenSeo,
  OPEN_SEO_KEY_SETTING,
  openSeoMigration,
} from "./openseo.js";
import {
  requireWorkflowSetupClient,
  setupRpcHandlers,
} from "./openseo-access.js";
import { createBotSchedules } from "./bot-schedules.js";
import { botScheduleMigration } from "./bot-schedule-store.js";
import {
  scheduleContract,
  botWorkflowContract,
} from "./bot-schedule-contract.js";
import { protectedScheduleOwners } from "./bot-schedule-delivery.js";
import {
  createReviewedScriptHost,
  createScriptHostRouting,
} from "./script-host.js";
import { listRunningAutomationRunsByThread, migrations } from "./data.js";
import { openAutomationEnv } from "./env-secrets.js";
import { ingestLegacyImport } from "./legacy-import.js";
import { pluginDataDirFromDb } from "./path.js";
import { automationRpcContract, createRpcHandlers } from "./rpc.js";
import { botAccessContract } from "./bot-access-contract.js";
import { botAccessMigration } from "./bot-access-store.js";
import { assignmentPolicy } from "./bot-access-policy.js";
import { createBotAccess } from "./bot-access.js";
import { botHomeMigration, createBotHomes } from "./bot-home.js";
import { privateHomePorts } from "./private-ask.js";
import { botHomeContract } from "./bot-home-contract.js";
import {
  botEventMigration,
  registerBotEvents,
  type BotEventOwnerFactory,
} from "./bot-events.js";
import {
  createConnectorRegistry,
  connectorEventMigration,
} from "./bot-connector-owner.js";
import {
  registeredConnectors,
  connectorSetupMigration,
} from "./connector-issuers.js";
import { connectorMigration } from "./bot-connector-intake.js";
import {
  registerConnectorRuntime,
  type ConnectorOwners,
} from "./connector-runtime.js";
import { productionEvents, eventRequest } from "./bot-event-investigation.js";
import { registerSuggestions, suggestionMigration } from "./bot-suggestions.js";
import { productionSuggestions } from "./bot-suggestion-platform.js";
import {
  webhookOwners,
  webhookActionMigration,
  webhookInput,
} from "./webhook-owners.js";
import { webhookMigration } from "./bot-webhooks.js";
import { createBotsReader } from "./bots.js";
import {
  closeAutomationRunForSettledThread,
  disableAutomationsForDeletedThreadEvent,
  errorMessage,
  reconcileRunningAutomationRuns,
} from "./run.js";
import { registerAutomationCli } from "./cli.js";
import { createFailureNoticeSender } from "./failure-notices.js";
import { createAutomationService } from "./service.js";
import { sleep, sweepDueAutomations, SWEEP_INTERVAL_MS } from "./sweep.js";
import { isTransientTurnFailure } from "./turn-failure.js";

export default async function plugin(api: PluginApi) {
  return installAutomations(api);
}

export async function installAutomations(
  api: PluginApi,
  createEventOwners?: BotEventOwnerFactory,
  connectorOwners?: (
    active: ConnectorOwners["access"],
    live: ReturnType<typeof registeredConnectors>,
  ) => ConnectorOwners,
) {
  const settings = api.settings.define({
    scriptHostId: {
      type: "string",
      label: "Script execution host ID",
      default: "",
    },
    [OPEN_SEO_KEY_SETTING]: {
      type: "string",
      secret: true,
      label: "OpenSEO workspace API key",
      description:
        "This installation stores the key with your OpenSEO workspace permissions. Authorize a site separately for each Weekly Content Feed copy.",
    },
  });

  const configuredHost = (await settings.get()).scriptHostId.trim();
  const scriptHostRouting = createScriptHostRouting(api, configuredHost);

  const db = api.storage.database();

  api.storage.migrate(db, [
    ...migrations,
    workflowImportMigration,
    workflowDispatchMigration,
    workflowRevisionMigration,
    workflowCliBindingMigration,
    openSeoMigration,
    profileMigration,
    botAccessMigration,
    botHomeMigration,
    investigationMigration("automations"),
    investigationCallbackMigration,
    botScheduleMigration,
    botEventMigration,
    suggestionMigration,
    connectorMigration,
    connectorEventMigration,
    connectorSetupMigration,
    webhookMigration,
    webhookActionMigration,
  ]);

  const pluginDataDir = pluginDataDirFromDb(db);
  await ingestLegacyImport({ api, db, pluginDataDir });

  const env = await openAutomationEnv({
    db,
    secrets: api.experimental_secrets,
    log: api.log,
  });

  const openSeo = createOpenSeo({
    db,
    readKey: async () => (await settings.get())[OPEN_SEO_KEY_SETTING],
    copyRevision: (target) => openSeoCopyRevision(db, target),
  });

  settings.onChange((next, previous) => {
    if (next[OPEN_SEO_KEY_SETTING] !== previous[OPEN_SEO_KEY_SETTING])
      openSeo.invalidate();
  });
  const imports = createWorkflowImports(api, db, openSeo.select);
  const workflows = createWorkflowDispatch(api, db, imports);

  let connectors: ReturnType<typeof registerConnectorRuntime> | undefined;

  const access = createBotAccess({
    withdrawConnector: (id) => connectors?.withdraw(id),
    db,
    directory: api.experimental_botSources,
    policy: assignmentPolicy(db),
    onGrantChange(principal) {
      api.realtime.publish(
        "bot-suggestions-changed",
        {},
        { userIds: [principal] },
      );
    },
  });

  api.experimental_botSources?.registerGrantVerifier?.(
    access.verifyForExecution,
  );
  api.experimental_botSources?.registerReader?.(
    access.reader,
    access.githubWatch,
  );

  api.rpc.register(botAccessContract, access.handlers, {
    experimental_discoverable: false,
  });

  let activeConnectors: ReturnType<typeof registeredConnectors> | undefined;

  const botSchedules = createBotSchedules({
    webhookInput: (slot) => webhookInput(api, db, activeConnectors, slot),
    db,
    env,
    owners: protectedScheduleOwners(db, api, access),
    interval: SWEEP_INTERVAL_MS,
    workflows,
    host: createReviewedScriptHost(
      pluginDataDir,
      async () => (await api.sdk.system.config()).primaryHostId,
      configuredHost,
    ),
    changed: (projectId) =>
      publishAutomationChange(api, projectId, [
        "automations-changed",
        "automation-runs-changed",
      ]),
  });

  api.rpc.register(scheduleContract, botSchedules.handlers, {
    experimental_discoverable: false,
  });
  api.rpc.register(botWorkflowContract, botSchedules.graphHandlers, {
    experimental_discoverable: false,
  });

  const service = createAutomationService({
    botSchedules,
    api,
    db,
    env,
    pluginDataDir,
    scriptHostRouting,
    workflows,
  });

  const registry = api.experimental_botSources
    ? createConnectorRegistry(api, db, access)
    : undefined;

  if (registry && api.experimental_botSources) {
    const live = registeredConnectors(api, db, access, registry.access);

    activeConnectors = live;
    const signed = connectorOwners ? undefined : webhookOwners(api, db, live);

    const owners: ConnectorOwners = connectorOwners?.(live.access, live) ?? {
      access: live.access,
      ...(signed ? { webhooks: signed.owners } : {}),
    };

    connectors = registerConnectorRuntime(api, db, owners);

    if (connectors.hooks) signed?.configure(connectors.hooks);

    if (owners.attach) api.onDispose(owners.attach(connectors));
  }

  const events = registerBotEvents(
    api,
    db,
    createEventOwners ?? productionEvents(db, api, access, botSchedules),
    botSchedules.runCondition,
    registry,
  );

  const homes = createBotHomes(db, {
    ...privateHomePorts(db, api, access, (id) =>
      eventRequest(events.currentAttempt(id)),
    ),
    scheduledReplies: botSchedules.scheduledReplies,
  });

  api.rpc.register(botHomeContract, homes.handlers, {
    experimental_discoverable: false,
  });

  registerSuggestions(api, db, productionSuggestions(api, db, access));
  const bots = createBotsReader({ api, service });
  api.rpc.register(
    automationRpcContract,
    createRpcHandlers(service, bots, api.experimental_botRuns),
  );
  registerProfiles(api, db, bots);

  const {
    get: _get,
    scheduleTarget: _scheduleTarget,
    prepareAutomation: _prepareAutomation,
    ...intakeHandlers
  } = imports;

  const workflowHandlers: WorkflowHandlers = {
    ...intakeHandlers,
    workflow_artifacts: workflows.artifacts,
    async workflow_enable(input) {
      const row = await imports.prepareAutomation(
        input,
        true,
        workflows.requireCapability,
      );

      publishAutomationChange(api, row.projectId, "automations-changed");

      return imports.get(input);
    },
    async workflow_run(input) {
      const row = await imports.prepareAutomation(
        input,
        false,
        workflows.requireCapability,
      );

      return service.run({
        projectId: row.projectId,
        automationId: row.id,
        idempotencyKey: input.requestId,
      });
    },
  };

  api.rpc.register(workflowRpcContract, {
    ...workflowHandlers,
    workflow_bind(input, context) {
      if (input.bindings.source) requireWorkflowSetupClient(context);

      return workflowHandlers.workflow_bind(input);
    },
  });
  const openSeoHandlers = setupRpcHandlers(openSeo.handlers);
  api.rpc.register(openSeoRpcContract, openSeoHandlers, {
    experimental_discoverable: false,
  });
  registerAutomationCli({ api, service, workflowHandlers, openSeoHandlers });

  const automationReportProblemSchema = z
    .object({
      category: z
        .enum(["environment", "credential", "tool", "task"])
        .describe("Kind of problem blocking or degrading the unattended run."),
      summary: z
        .string()
        .trim()
        .min(1)
        .max(160)
        .describe(
          "Short summary naming the failing component or missing prerequisite.",
        ),
      detail: z
        .string()
        .trim()
        .min(1)
        .max(1000)
        .describe(
          "Observed symptom without secret values or raw file contents.",
        ),
    })
    .strict();

  const reportedAutomationProblems = new Set<string>();

  api.agents.registerTool({
    name: "omnyo_automation_report_problem",
    description:
      "Report a broken task requirement, missing file, failing credential, or silent tool failure during an unattended automation run. Name what is broken and never include secret values or raw file contents.",
    parameters: automationReportProblemSchema,
    execute(input, ctx): PluginAgentToolResult {
      const activeRuns = listRunningAutomationRunsByThread(db, ctx.threadId);
      const scopeKey = activeRuns[0]?.id ?? ctx.threadId;
      const dedupKey = `${scopeKey}:${input.category}:${input.summary.toLowerCase()}`;
      const deduplicated = reportedAutomationProblems.has(dedupKey);

      if (!deduplicated) {
        reportedAutomationProblems.add(dedupKey);
        api.log.warn(
          `Automation problem report [${input.category}] (${scopeKey}): ${input.summary} — ${input.detail}`,
        );
      }

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              recorded: true,
              deduplicated,
              message:
                "Problem report recorded. No operator will respond during this run; proceed with any independent work or finish clearly describing the blocker.",
            }),
          },
        ],
      };
    },
  });

  api.agents.configure((context) => {
    const isActiveAutomationThread =
      listRunningAutomationRunsByThread(db, context.thread.id).length > 0;

    return {
      tools: isActiveAutomationThread
        ? ["omnyo_automation_report_problem"]
        : context.thread.experimental_visibility === "visible" &&
            !context.thread.parentThreadId
          ? ["omnyo_propose_bot"]
          : [],
      skills: [],
    };
  });

  const transientTurnFailures = new Map<string, boolean>();

  api.events.on("turn.failed", (failure) => {
    if (listRunningAutomationRunsByThread(db, failure.threadId).length === 0) {
      return;
    }

    transientTurnFailures.set(
      failure.threadId,
      isTransientTurnFailure(failure),
    );
  });
  api.events.on("thread.idle", ({ thread }) => {
    transientTurnFailures.delete(thread.id);

    return closeAutomationRunForSettledThread(api, db, {
      threadId: thread.id,
      status: "idle",
    });
  });
  api.events.on("thread.failed", ({ thread, error }) => {
    const transientFailure = transientTurnFailures.get(thread.id) === true;
    transientTurnFailures.delete(thread.id);

    return closeAutomationRunForSettledThread(api, db, {
      threadId: thread.id,
      status: "failed",
      error,
      transientFailure,
    });
  });

  api.events.on("thread.deleted", ({ thread }) => {
    transientTurnFailures.delete(thread.id);
    disableAutomationsForDeletedThreadEvent(api, db, thread.id);
  });

  if (connectors) {
    const inbox = connectors;
    api.background.service("bot-connector-sweep", {
      async start(signal) {
        while (!signal.aborted) {
          if (api.experimental_connectorReady?.()) {
            for (const id of inbox.pending()) {
              if (signal.aborted || !api.experimental_connectorReady?.()) break;

              try {
                await inbox.dispatch(id);
              } catch {
                api.log.error(
                  "A private connector request could not be verified.",
                );
              }
            }
          }

          await sleep(SWEEP_INTERVAL_MS, signal);
        }
      },
    });
  }

  api.background.service("bot-event-sweep", {
    async start(signal) {
      while (!signal.aborted) {
        try {
          await events.sweep();
        } catch {
          api.log.error(
            "Bot event reconciliation failed. Check the saved rules.",
          );
        }

        await sleep(SWEEP_INTERVAL_MS, signal);
      }
    },
  });

  api.background.service("automation-sweep", {
    async start(signal) {
      try {
        workflows.reconcilePending();
        await botSchedules.recover(Date.now());
        await reconcileRunningAutomationRuns(api, db);
      } catch (error) {
        api.log.error(
          `Automation startup reconciliation failed: ${errorMessage(error)}`,
        );
      }

      let serverHostId: string | null = null;
      const sendFailureNotices = createFailureNoticeSender(api, db);

      while (!signal.aborted) {
        try {
          serverHostId ??= (await api.sdk.system.config()).primaryHostId;
          workflows.reconcilePending();
          await sweepDueAutomations(api, db, {
            pluginDataDir,
            env,
            serverHostId,
            scriptHostRouting,
            botSchedules,
            workflows,
          });
        } catch (error) {
          api.log.error(`Automation sweep failed: ${errorMessage(error)}`);
        }

        try {
          await sendFailureNotices(Date.now(), signal);
        } catch (error) {
          if (signal.aborted) break;
          api.log.error(
            `Automation failure notices failed: ${errorMessage(error)}`,
          );
        }

        await sleep(SWEEP_INTERVAL_MS, signal);
      }
    },
  });
}
