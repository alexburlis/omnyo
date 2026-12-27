import {
  PluginCliError,
  cliCommand,
  defineCli,
  experimental_cliJsonOption,
  type PluginCliContext,
  type PluginCliRegistration,
  type PluginCliResult,
} from "@omnyo/plugin-sdk";
import {
  browserBackendSchema,
  type BrowserBackend,
  type FinishOutput,
  type ListOutput,
  type ReconcileOutput,
  type SessionOutput,
} from "./contracts.ts";

export type RunShelfCliOutput = SessionOutput | ListOutput | FinishOutput | ReconcileOutput;

type MaybePromise<T> = T | Promise<T>;

export interface RunShelfCliHandlers {
  up(input: {
    taskId: string;
    backend: BrowserBackend;
    name: string;
    machine?: string;
    url?: string;
    browserProfile?: string;
    keep?: boolean;
    actor?: string;
  }): MaybePromise<SessionOutput>;
  list(input: { taskId?: string; machineId?: string }): MaybePromise<ListOutput>;
  navigate(input: {
    taskId: string;
    session: string;
    url: string;
    diff?: boolean;
    full?: boolean;
  }): MaybePromise<SessionOutput>;
  snapshot(input: {
    taskId: string;
    session: string;
    diff?: boolean;
    full?: boolean;
  }): MaybePromise<SessionOutput>;
  click(input: {
    taskId: string;
    session: string;
    ref?: string;
    selector?: string;
    diff?: boolean;
    full?: boolean;
  }): MaybePromise<SessionOutput>;
  type(input: {
    taskId: string;
    session: string;
    ref?: string;
    selector?: string;
    text: string;
    submit?: boolean;
    diff?: boolean;
    full?: boolean;
  }): MaybePromise<SessionOutput>;
  eval(input: { taskId: string; session: string; expr: string }): MaybePromise<SessionOutput>;
  inspect(input: { taskId: string; session: string }): MaybePromise<SessionOutput>;
  promote(input: {
    taskId: string;
    session: string;
    browserProfile?: string;
    keep?: boolean;
  }): MaybePromise<SessionOutput>;
  stop(input: { taskId: string; session: string }): MaybePromise<SessionOutput>;
  release(input: { taskId: string; session: string }): MaybePromise<SessionOutput>;
  finish(input: { taskId: string; session?: string }): MaybePromise<FinishOutput>;
  reconcile(input: { machineId?: string; taskId?: string }): MaybePromise<ReconcileOutput>;
}

const TASK_OPTION = {
  type: "string",
  placeholder: "id",
  description: "Owning task/thread ID (defaults to OMNYO_THREAD_ID).",
} as const;

const SESSION_POSITIONAL = {
  name: "session",
  description: "RunShelf session name or UUID.",
  required: true,
} as const;

function resolveTaskId(explicit: string | undefined, ctx: PluginCliContext): string {
  const id = explicit ?? ctx.threadId;

  if (!id || id.trim().length === 0) {
    throw new PluginCliError("Run inside an Omnyo thread or pass --task <id>.", {
      code: "task_required",
    });
  }

  return id;
}

function asJson(data: RunShelfCliOutput): PluginCliResult {
  return { exitCode: 0, stdout: JSON.stringify(data) };
}

function parseBackend(raw: string): BrowserBackend {
  const parsed = browserBackendSchema.safeParse(raw);

  if (!parsed.success) {
    throw new PluginCliError(
      `Unsupported browser backend '${raw}'. Expected chromium|firefox|safari|edge.`,
      { code: "invalid_backend" },
    );
  }

  return parsed.data;
}

export function createRunShelfCli(handlers: RunShelfCliHandlers): PluginCliRegistration {
  return defineCli({
    name: "runshelf",
    summary: "Cross-machine RunShelf browser routing and task cleanup",
    description:
      "Routes RunShelf browser commands back to the machine hosting each session while renewing leases during active work and cleaning up temporary sessions on task completion.",
    commands: {
      up: cliCommand({
        summary: "Start or resume a task-owned RunShelf browser on a machine",
        positionals: [
          {
            name: "backend",
            description: "chromium|firefox|safari|edge",
            required: true,
          },
        ],
        options: {
          name: {
            type: "string",
            placeholder: "name",
            description: "Session name.",
            required: true,
          },
          machine: {
            type: "string",
            placeholder: "host-id-or-name",
            description: "Target Omnyo machine.",
          },
          url: {
            type: "string",
            placeholder: "url",
            description: "Initial URL to open.",
          },
          "browser-profile": {
            type: "string",
            placeholder: "name",
            description: "Named reusable browser profile.",
          },
          keep: {
            type: "boolean",
            description: "Keep session persistently instead of auto-cleanup.",
          },
          actor: {
            type: "string",
            placeholder: "actor",
            description: "RunShelf actor name (default build-agent).",
          },
          task: TASK_OPTION,
          json: experimental_cliJsonOption,
        },
        run: async ({ positionals, options }, ctx) => {
          const input: Parameters<RunShelfCliHandlers["up"]>[0] = {
            taskId: resolveTaskId(options.task, ctx),
            backend: parseBackend(positionals.backend ?? ""),
            name: options.name,
          };

          if (options.machine) input.machine = options.machine;

          if (options.url) input.url = options.url;

          if (options["browser-profile"]) {
            input.browserProfile = options["browser-profile"];
          }

          if (options.keep) input.keep = true;

          if (options.actor) input.actor = options.actor;

          return asJson(await handlers.up(input));
        },
      }),
      list: cliCommand({
        summary: "List tracked RunShelf browser session references",
        options: {
          task: TASK_OPTION,
          machine: {
            type: "string",
            placeholder: "host-id",
            description: "Filter by machine ID.",
          },
          json: experimental_cliJsonOption,
        },
        run: async ({ options }) => {
          const input: Parameters<RunShelfCliHandlers["list"]>[0] = {};

          if (options.task) input.taskId = options.task;

          if (options.machine) input.machineId = options.machine;

          return asJson(await handlers.list(input));
        },
      }),
      inspect: cliCommand({
        summary: "Inspect a tracked RunShelf browser session on its host",
        positionals: [SESSION_POSITIONAL],
        options: { task: TASK_OPTION, json: experimental_cliJsonOption },
        run: async ({ positionals, options }, ctx) =>
          asJson(
            await handlers.inspect({
              taskId: resolveTaskId(options.task, ctx),
              session: positionals.session ?? "",
            }),
          ),
      }),
      navigate: cliCommand({
        summary: "Navigate a tracked RunShelf browser session",
        positionals: [SESSION_POSITIONAL],
        options: {
          url: {
            type: "string",
            placeholder: "url",
            description: "Target URL.",
            required: true,
          },
          diff: { type: "boolean", description: "Return diff snapshot." },
          full: { type: "boolean", description: "Return full snapshot." },
          task: TASK_OPTION,
          json: experimental_cliJsonOption,
        },
        run: async ({ positionals, options }, ctx) => {
          const input: Parameters<RunShelfCliHandlers["navigate"]>[0] = {
            taskId: resolveTaskId(options.task, ctx),
            session: positionals.session ?? "",
            url: options.url,
          };

          if (options.diff) input.diff = true;

          if (options.full) input.full = true;

          return asJson(await handlers.navigate(input));
        },
      }),
      snapshot: cliCommand({
        summary: "Snapshot a tracked RunShelf browser session",
        positionals: [SESSION_POSITIONAL],
        options: {
          diff: { type: "boolean", description: "Return diff snapshot." },
          full: { type: "boolean", description: "Return full snapshot." },
          task: TASK_OPTION,
          json: experimental_cliJsonOption,
        },
        run: async ({ positionals, options }, ctx) => {
          const input: Parameters<RunShelfCliHandlers["snapshot"]>[0] = {
            taskId: resolveTaskId(options.task, ctx),
            session: positionals.session ?? "",
          };

          if (options.diff) input.diff = true;

          if (options.full) input.full = true;

          return asJson(await handlers.snapshot(input));
        },
      }),
      click: cliCommand({
        summary: "Click an element in a tracked RunShelf browser session",
        positionals: [SESSION_POSITIONAL],
        options: {
          ref: { type: "string", placeholder: "eN", description: "Node ref." },
          selector: {
            type: "string",
            placeholder: "css",
            description: "CSS selector.",
          },
          diff: { type: "boolean", description: "Return diff snapshot." },
          full: { type: "boolean", description: "Return full snapshot." },
          task: TASK_OPTION,
          json: experimental_cliJsonOption,
        },
        run: async ({ positionals, options }, ctx) => {
          const input: Parameters<RunShelfCliHandlers["click"]>[0] = {
            taskId: resolveTaskId(options.task, ctx),
            session: positionals.session ?? "",
          };

          if (options.ref) input.ref = options.ref;

          if (options.selector) input.selector = options.selector;

          if (options.diff) input.diff = true;

          if (options.full) input.full = true;

          return asJson(await handlers.click(input));
        },
      }),
      type: cliCommand({
        summary: "Type text into a tracked RunShelf browser session",
        positionals: [SESSION_POSITIONAL],
        options: {
          ref: { type: "string", placeholder: "eN", description: "Node ref." },
          selector: {
            type: "string",
            placeholder: "css",
            description: "CSS selector.",
          },
          text: {
            type: "string",
            placeholder: "text",
            description: "Text to type.",
            required: true,
          },
          submit: { type: "boolean", description: "Submit after typing." },
          diff: { type: "boolean", description: "Return diff snapshot." },
          full: { type: "boolean", description: "Return full snapshot." },
          task: TASK_OPTION,
          json: experimental_cliJsonOption,
        },
        run: async ({ positionals, options }, ctx) => {
          const input: Parameters<RunShelfCliHandlers["type"]>[0] = {
            taskId: resolveTaskId(options.task, ctx),
            session: positionals.session ?? "",
            text: options.text,
          };

          if (options.ref) input.ref = options.ref;

          if (options.selector) input.selector = options.selector;

          if (options.submit) input.submit = true;

          if (options.diff) input.diff = true;

          if (options.full) input.full = true;

          return asJson(await handlers.type(input));
        },
      }),
      eval: cliCommand({
        summary: "Evaluate JavaScript in a tracked RunShelf browser session",
        positionals: [SESSION_POSITIONAL],
        options: {
          expr: {
            type: "string",
            placeholder: "js",
            description: "Expression to evaluate.",
            required: true,
          },
          task: TASK_OPTION,
          json: experimental_cliJsonOption,
        },
        run: async ({ positionals, options }, ctx) =>
          asJson(
            await handlers.eval({
              taskId: resolveTaskId(options.task, ctx),
              session: positionals.session ?? "",
              expr: options.expr,
            }),
          ),
      }),
      promote: cliCommand({
        summary: "Promote a temporary browser to a saved profile or persistent session",
        positionals: [SESSION_POSITIONAL],
        options: {
          "browser-profile": {
            type: "string",
            placeholder: "name",
            description: "Named saved browser profile.",
          },
          keep: { type: "boolean", description: "Keep session persistently." },
          task: TASK_OPTION,
          json: experimental_cliJsonOption,
        },
        run: async ({ positionals, options }, ctx) => {
          const input: Parameters<RunShelfCliHandlers["promote"]>[0] = {
            taskId: resolveTaskId(options.task, ctx),
            session: positionals.session ?? "",
          };

          if (options["browser-profile"]) {
            input.browserProfile = options["browser-profile"];
          }

          if (options.keep) input.keep = true;

          return asJson(await handlers.promote(input));
        },
      }),
      stop: cliCommand({
        summary: "Stop a tracked RunShelf browser session on its host",
        positionals: [SESSION_POSITIONAL],
        options: { task: TASK_OPTION, json: experimental_cliJsonOption },
        run: async ({ positionals, options }, ctx) =>
          asJson(
            await handlers.stop({
              taskId: resolveTaskId(options.task, ctx),
              session: positionals.session ?? "",
            }),
          ),
      }),
      release: cliCommand({
        summary: "Release a tracked RunShelf browser session on its host",
        positionals: [SESSION_POSITIONAL],
        options: { task: TASK_OPTION, json: experimental_cliJsonOption },
        run: async ({ positionals, options }, ctx) =>
          asJson(
            await handlers.release({
              taskId: resolveTaskId(options.task, ctx),
              session: positionals.session ?? "",
            }),
          ),
      }),
      finish: cliCommand({
        summary: "Clean up temporary/saved-profile browser sessions for a finished task",
        options: {
          session: {
            type: "string",
            placeholder: "session",
            description: "Optional specific session ID or name.",
          },
          task: TASK_OPTION,
          json: experimental_cliJsonOption,
        },
        run: async ({ options }, ctx) => {
          const input: Parameters<RunShelfCliHandlers["finish"]>[0] = {
            taskId: resolveTaskId(options.task, ctx),
          };

          if (options.session) input.session = options.session;

          return asJson(await handlers.finish(input));
        },
      }),
      reconcile: cliCommand({
        summary: "Reconcile offline references and queued cleanup requests",
        options: {
          machine: {
            type: "string",
            placeholder: "host-id",
            description: "Filter to one machine ID.",
          },
          task: TASK_OPTION,
          json: experimental_cliJsonOption,
        },
        run: async ({ options }) => {
          const input: Parameters<RunShelfCliHandlers["reconcile"]>[0] = {};

          if (options.machine) input.machineId = options.machine;

          if (options.task) input.taskId = options.task;

          return asJson(await handlers.reconcile(input));
        },
      }),
    },
  });
}
