import type { PluginApi, PluginAgentToolResult } from "@omnyo/plugin-sdk";
import { z } from "zod";
import type { WorkerCore } from "./bot-contract.js";
import { registerWorkflowCli } from "./cli.js";
import { migrations } from "./data.js";
import { toJsonValue } from "./json-value.js";
import { createWorkflowService } from "./service.js";
import {
  DEFAULT_WORKFLOW_SETTINGS,
  registerWorkflowSettings,
} from "./settings.js";
import type { JsonValue } from "./types.js";
import { prepareWorkflowSource } from "./workflow-input.js";
import { workflowUiRpcContract } from "./ui-contract.js";
import { buildWorkflowRunView, workerSummary } from "./ui-view.js";

const sourceInputFields = {
  script: z
    .string()
    .min(1)
    .describe(
      "Self-contained workflow script. Must begin with `export const meta = { name, description, phases }` (pure literal, no computed values) followed by the script body using agent()/parallel()/pipeline()/phase().",
    )
    .optional(),
  source: z
    .string()
    .min(1)
    .describe("Alias for `script`. Do not provide both `source` and `script`.")
    .optional(),
  scriptPath: z
    .string()
    .min(1)
    .describe(
      "Path to a workflow script file on the origin environment's host. Relative paths start at the workspace root and all paths must remain inside that workspace.",
    )
    .optional(),
  name: z
    .string()
    .min(1)
    .describe(
      "Name of a saved workflow from the current workspace's .omnyo/workflows/ directory. Resolves to a self-contained script.",
    )
    .optional(),
} as const;

const freeformJson = z.unknown();

const reportProblemInputSchema = z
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
      .describe("Observed symptom without secret values or raw file contents."),
  })
  .strict();

const runInputSchema = z
  .object({
    ...sourceInputFields,
    args: freeformJson
      .describe(
        "Optional input value exposed to the script as the global `args`, verbatim. Pass arrays/objects as actual JSON values, NOT as a JSON-encoded string — a stringified list breaks `args.filter`/`args.map` in the script. Use for parameterized named workflows (e.g. a research question).",
      )
      .default(null),
    resumeRunId: z
      .string()
      .min(1)
      .nullable()
      .describe(
        "Run ID of a prior Omnyo workflow to resume from. Calls in the causally safe, longest unchanged prefix return cached results; the first edited, new, or concurrent call and everything after it run live. The prior run must be terminal and from the same project and environment.",
      )
      .default(null),
  })
  .strict();

const resultInputSchema = z
  .object({
    value: freeformJson.describe(
      "The final value matching the requested JSON Schema.",
    ),
  })
  .strict();

function jsonResult(value: unknown): PluginAgentToolResult {
  return JSON.stringify(value, null, 2);
}

function errorResult(error: string): PluginAgentToolResult {
  return { content: [{ type: "text", text: error }], isError: true };
}

export default async function plugin(
  api: PluginApi,
  services: { workers?: WorkerCore } = {},
) {
  const settings = registerWorkflowSettings(api);
  const db = api.storage.database();
  api.storage.migrate(db, migrations);
  let initialSettings = DEFAULT_WORKFLOW_SETTINGS;

  try {
    initialSettings = await settings.get();
  } catch (error) {
    api.status.needsConfiguration(
      `Workflow settings are invalid; defaults are active until the settings are corrected: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const directory = api.experimental_botSources?.workers;

  const service = createWorkflowService(api, db, initialSettings, {
    core:
      services.workers ??
      (directory?.issuer === "workflows" ? directory.core : undefined),
  });

  if (directory?.issuer === "workflows")
    directory.register(async (reference, reader) => {
      const id = service.workers.open(reference, reader);
      await service.workers.reconcile(id, reader);
    });

  settings.onChange(
    (next) => service.updateSettings(next),
    (error) =>
      api.status.needsConfiguration(
        `Workflow settings are invalid; the last valid values remain active: ${error.message}`,
      ),
  );
  registerWorkflowCli(api, service);

  function workflowForThread(threadId: string, runId: string | null) {
    const run =
      runId === null
        ? service.inspectLatestForThread(threadId)
        : service.inspect(runId);

    if (run === null) return null;

    if (run.originThreadId !== threadId) {
      throw new Error("This workflow run is not available in this thread");
    }

    return run;
  }

  api.rpc.register(workflowUiRpcContract, {
    workflowWorkers(input, ctx) {
      return service.workers.views(ctx, input);
    },
    workflowWorkerAction(input, ctx) {
      return service.workers.control(ctx, input);
    },
    workflowReviewedRun(input, ctx) {
      return service.workers.open(input.reference, ctx, input.resumedFromRunId);
    },
    workflowActiveThreadCounts(_input, ctx) {
      const counts = service.activeThreadCounts();

      for (const run of service.workers.views(ctx, { active: true })) {
        const current = counts.find((x) => x.threadId === run.originThreadId);

        if (current) current.count++;
        else counts.push({ threadId: run.originThreadId, count: 1 });
      }

      return { counts };
    },
    workflowActiveRuns({ threadId }, ctx) {
      return {
        runs: [
          ...service.inspectActiveForThread(threadId).map(buildWorkflowRunView),
          ...service.workers
            .views(ctx, { threadId, active: true })
            .map(workerSummary),
        ],
      };
    },
    workflowRunView({ threadId, runId }, ctx) {
      const worker = service.workers.views(ctx, { threadId, runId })[0];

      if (worker) return { run: workerSummary(worker) };
      const run = workflowForThread(threadId, runId);

      return { run: run === null ? null : buildWorkflowRunView(run) };
    },
    async workflowStopRun({ threadId, runId }, ctx) {
      const lookup = { threadId, runId };
      const worker = service.workers.views(ctx, lookup)[0];

      if (worker) {
        const stopped = await service.workers.control(ctx, {
          id: runId,
          revision: worker.revision,
          action: "stop",
        });

        const latest = service.workers.views(ctx, lookup)[0];

        if (!latest) throw new Error("Worker is unavailable.");

        return { stopped, run: workerSummary(latest) };
      }

      const run = workflowForThread(threadId, runId);

      if (run === null) throw new Error(`Unknown workflow run ${runId}`);
      const stopped = await service.stop(run.id);
      const latest = workflowForThread(threadId, run.id);

      if (latest === null) throw new Error(`Unknown workflow run ${runId}`);

      return { stopped, run: buildWorkflowRunView(latest) };
    },
  });

  api.agents.registerTool({
    name: "omnyo_workflow_run",
    presentation: {
      label: { pending: "Starting workflow", completed: "Started workflow" },
      icon: { glyph: "Workflow" },
    },
    description:
      "Execute a workflow script that orchestrates multiple subagents deterministically. Workflows run in the background — this tool returns immediately with a run ID and a `previewDirective`. After a successful call, emit that directive exactly once on its own line (not in a code fence) so Omnyo renders live progress in chat. A completion notification is sent to the origin thread. Use `omnyo workflows status <run-id>` for a compact summary. For detailed history, redirect a bounded JSONL page from `omnyo workflows history <run-id> --cursor <call-index> --limit <1-100>` into `$OMNYO_THREAD_STORAGE`, then inspect the file with normal filesystem tools.",
    parameters: runInputSchema,
    async execute(input, ctx) {
      try {
        if (
          !service.ordinary(ctx.threadId) ||
          service.agentConfiguration(ctx.threadId)
        )
          return errorResult("Open this action in Bots.");
        const prepared = await prepareWorkflowSource(api, ctx, input);

        const run = await service.start({
          projectId: ctx.projectId,
          originThreadId: ctx.threadId,
          source: prepared.source,
          args: toJsonValue(input.args, "args"),
          resumedFromRunId: input.resumeRunId,
        });

        const previewDirective = `::workflow-preview{run="${run.id}"}`;

        return jsonResult({
          runId: run.id,
          status: run.status,
          name: run.name,
          previewDirective,
        });
      } catch (error) {
        return errorResult(
          error instanceof Error ? error.message : String(error),
        );
      }
    },
  });

  api.agents.registerTool({
    name: "omnyo_workflow_result",
    presentation: {
      label: {
        pending: "Returning structured result",
        completed: "Returned structured result",
      },
      icon: { glyph: "Workflow" },
      suppress: true,
    },
    description:
      'Return your final response in the requested structured format by calling this tool once at the end of your response with {"value": ...}.',
    parameters: resultInputSchema,
    async execute({ value }, ctx) {
      let parsed: JsonValue;

      try {
        parsed = toJsonValue(value, "value");
      } catch (error) {
        return errorResult(
          error instanceof Error ? error.message : String(error),
        );
      }

      const result = await service.submitStructuredResult(ctx.threadId, parsed);

      if (result.ok) return jsonResult({ accepted: true });

      return errorResult(result.error);
    },
  });

  api.agents.registerTool({
    name: "omnyo_workflow_report_problem",
    presentation: {
      label: {
        pending: "Reporting workflow problem",
        completed: "Reported workflow problem",
      },
      icon: { glyph: "Workflow" },
      suppress: true,
    },
    description:
      "Report a broken task requirement, missing file, failing credential, or silent tool failure during an unattended workflow run. Name what is broken and never include secret values or raw file contents.",
    parameters: reportProblemInputSchema,
    execute(input, ctx) {
      return jsonResult(service.reportProblem(ctx.threadId, input));
    },
  });

  api.agents.configure((context) => {
    if (!service.ordinary(context.thread.id)) {
      const schema = service.workers.parameters(context.thread.id);

      return {
        tools:
          schema === undefined
            ? []
            : [
                {
                  name: "omnyo_workflow_result",
                  parameters: {
                    type: "object",
                    properties: { value: schema },
                    required: ["value"],
                    additionalProperties: false,
                  },
                },
              ],
        skills: [],
      };
    }

    const worker = service.agentConfiguration(context.thread.id);

    if (worker !== null) {
      return {
        tools: worker.terminal
          ? []
          : [
              ...(worker.resultParameters === null
                ? []
                : [
                    {
                      name: "omnyo_workflow_result",
                      parameters: worker.resultParameters,
                    },
                  ]),
              "omnyo_workflow_report_problem",
            ],
        skills: [],
        ...(worker.instructions === null
          ? {}
          : { instructions: worker.instructions }),
      };
    }

    if (context.origin.pluginId === api.pluginId) {
      return {
        tools: ["omnyo_workflow_result", "omnyo_workflow_report_problem"],
        skills: [],
        instructions:
          "You are starting as an Omnyo workflow worker. Follow the workflow prompt. Your final text IS the return value, not a human-facing message. If the prompt requests structured output, call omnyo_workflow_result once at the end of your response.",
      };
    }

    return {
      tools: ["omnyo_workflow_run"],
      skills: ["workflows"],
      instructions:
        "When omnyo_workflow_run succeeds, copy its previewDirective into your response exactly once as a standalone line. Do not wrap it in backticks or a code fence, and do not invent or edit the run ID. The directive renders live workflow progress in Omnyo chat. `omnyo workflows status <run-id>` returns a compact summary. For detailed history, redirect `omnyo workflows history <run-id> --cursor <call-index> --limit <1-100>` into a file under `$OMNYO_THREAD_STORAGE`, then inspect that JSONL file with normal filesystem tools. Use each page record's `nextCursor` to continue.",
    };
  });

  api.events.on("thread.idle", ({ thread, lastAssistantText }) => {
    service.onThreadIdle(thread.id, lastAssistantText);
  });
  api.events.on("thread.failed", ({ thread, error }) => {
    service.onThreadFailed(thread.id, error);
  });
  api.events.on("thread.archived", ({ thread }) => {
    service.onThreadArchived(thread.id);

    return service.onOriginUnavailable(thread.id);
  });
  api.events.on("thread.deleted", async ({ thread }) => {
    service.onThreadDeleted(thread.id);
    await service.onOriginUnavailable(thread.id);
  });

  api.background.service("workflow-worker", {
    start(signal) {
      return service.runWorker(signal);
    },
  });
}
