import { randomUUID } from "node:crypto";
import { isAbsolute, relative, resolve } from "node:path";
import { type ExperimentalPluginRpcHandlerContext, type PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  actionsSchema,
  CHECK_TIMEOUT_MS,
  clipText,
  configSchema,
  hostContract,
  hostSignals,
  replaceSchema,
  rpcContract,
  type Action,
  type Activity,
  type Config,
  type Run,
  type State,
} from "./contract";

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

type RunState =
  | {
      id: string;
      status: "running";
      projectId: string;
      runId: string;
      hostId: string;
      detail: "Running";
      startedAt: number;
      activity: Activity | null;
    }
  | {
      id: string;
      status: "stopping";
      projectId: string;
      runId: string;
      hostId: string;
      detail: "Force quitting";
      startedAt: number;
      activity: Activity | null;
    }
  | {
      id: string;
      status: "succeeded";
      detail: string;
      url: string | null;
    }
  | {
      id: string;
      status: "failed";
      detail: string;
    }
  | {
      id: string;
      status: "stopped";
      detail: "Force quit";
    };

type TerminalRunState = Extract<RunState, { status: "succeeded" | "failed" | "stopped" }>;

type RunEvent =
  | { type: "OPEN_URL"; projectId: string; id: string; url: string }
  | {
      type: "START_COMMAND";
      projectId: string;
      id: string;
      runId: string;
      hostId: string;
      startedAt: number;
    }
  | { type: "ACTIVITY"; runId: string; hostId: string; activity: Activity }
  | { type: "REQUEST_STOP"; runId: string }
  | { type: "STOP_REJECTED"; runId: string }
  | { type: "EXECUTE_SETTLED"; runId: string; result: TerminalRunState };

type RunIndexAction =
  | { type: "none" }
  | { type: "bind"; runId: string }
  | { type: "unbind"; runId: string };

function isRunBusy(state: RunState | undefined): boolean {
  if (!state) return false;

  switch (state.status) {
    case "running":
    case "stopping":
      return true;
    case "succeeded":
    case "failed":
    case "stopped":
      return false;
    default:
      return assertNever(state);
  }
}

function toPublicRun(state: RunState): Run {
  switch (state.status) {
    case "running":
    case "stopping":
      return {
        id: state.id,
        status: state.status,
        detail: state.detail,
        url: null,
        startedAt: state.startedAt,
        activity: state.activity,
      };
    case "succeeded":
      return {
        id: state.id,
        status: "succeeded",
        detail: state.detail,
        url: state.url,
        startedAt: null,
        activity: null,
      };
    case "failed":
      return {
        id: state.id,
        status: "failed",
        detail: state.detail,
        url: null,
        startedAt: null,
        activity: null,
      };
    case "stopped":
      return {
        id: state.id,
        status: "stopped",
        detail: state.detail,
        url: null,
        startedAt: null,
        activity: null,
      };
    default:
      return assertNever(state);
  }
}

type RunTransition = {
  state: RunState | undefined;
  changedProjectId: string | null;
  indexAction: RunIndexAction;
};

function transitionRun(state: RunState | undefined, event: RunEvent): RunTransition {
  switch (event.type) {
    case "OPEN_URL":
      if (isRunBusy(state)) return { state, changedProjectId: null, indexAction: { type: "none" } };

      return {
        state: { id: event.id, status: "succeeded", detail: "Ready to open", url: event.url },
        changedProjectId: event.projectId,
        indexAction: { type: "none" },
      };
    case "START_COMMAND":
      if (isRunBusy(state)) return { state, changedProjectId: null, indexAction: { type: "none" } };

      return {
        state: {
          id: event.id,
          status: "running",
          projectId: event.projectId,
          runId: event.runId,
          hostId: event.hostId,
          detail: "Running",
          startedAt: event.startedAt,
          activity: null,
        },
        changedProjectId: event.projectId,
        indexAction: { type: "bind", runId: event.runId },
      };
    case "ACTIVITY":
      if (
        !state ||
        (state.status !== "running" && state.status !== "stopping") ||
        state.runId !== event.runId ||
        state.hostId !== event.hostId
      )
        return { state, changedProjectId: null, indexAction: { type: "none" } };

      return {
        state: { ...state, activity: event.activity },
        changedProjectId: state.projectId,
        indexAction: { type: "none" },
      };
    case "REQUEST_STOP":
      if (!state || state.status !== "running" || state.runId !== event.runId)
        return { state, changedProjectId: null, indexAction: { type: "none" } };

      return {
        state: { ...state, status: "stopping", detail: "Force quitting" },
        changedProjectId: state.projectId,
        indexAction: { type: "none" },
      };
    case "STOP_REJECTED":
      if (!state || state.status !== "stopping" || state.runId !== event.runId)
        return { state, changedProjectId: null, indexAction: { type: "none" } };

      return {
        state: { ...state, status: "running", detail: "Running" },
        changedProjectId: state.projectId,
        indexAction: { type: "none" },
      };
    case "EXECUTE_SETTLED":
      if (
        !state ||
        (state.status !== "running" && state.status !== "stopping") ||
        state.runId !== event.runId
      )
        return { state, changedProjectId: null, indexAction: { type: "none" } };

      return {
        state: event.result,
        changedProjectId: state.projectId,
        indexAction: { type: "unbind", runId: event.runId },
      };
    default:
      return assertNever(event);
  }
}

type CheckPhase =
  | { kind: "idle" }
  | { kind: "checking"; token: symbol; pending: Promise<void>; rerun: boolean };

type CheckEntry = {
  signature: string;
  state: State | null;
  startedAt: number | null;
  phase: CheckPhase;
};

type CommandAction = Extract<Action, { kind: "command" }>;

type CheckOutput = z.infer<typeof hostContract.check.output>;

/** A poll that arrives this much before a check's interval ends still runs it. */
const CHECK_SLACK_MS = 500;

const CHECK_TEXT = { on: "Running", off: "Not running", attention: "Needs attention" } as const;

/** Maps a status check's exit to its tone, or formats a host-call failure when `output` is `null`. */
export function checkState(
  id: string,
  output: CheckOutput | null,
  cause?: unknown,
): Omit<State, "checkedAt"> {
  if (!output) {
    const reason = cause instanceof Error ? cause.message.replace(/\s+/g, " ").trim() : "";

    return {
      id,
      tone: "unknown",
      text: clipText(reason ? `Status check failed: ${reason}` : "Status check failed."),
    };
  }

  if (output.startError)
    return { id, tone: "unknown", text: `Status check could not start (${output.startError})` };
  const written = output.activity?.text ?? "";

  const tone =
    output.exitCode === 0
      ? "on"
      : output.exitCode === 1
        ? "off"
        : output.exitCode === 2
          ? "attention"
          : null;

  if (tone) return { id, tone, text: written || CHECK_TEXT[tone] };

  const reason =
    output.signal === "SIGKILL"
      ? "timed out"
      : `failed (${output.signal ?? output.exitCode ?? "unknown exit"})`;

  return {
    id,
    tone: "unknown",
    text: clipText(written ? `Status check ${reason}: ${written}` : `Status check ${reason}`),
  };
}

function isPathInsideRoot(rootPath: string, targetPath: string): boolean {
  const canonicalRoot = resolve(rootPath);
  const canonicalTarget = resolve(targetPath);
  const rel = relative(canonicalRoot, canonicalTarget);

  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function sameArgv(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function assertAgentCheckPolicy(
  previousActions: readonly Action[],
  nextActions: readonly Action[],
) {
  const previousById = new Map(previousActions.map((action) => [action.id, action]));

  for (const next of nextActions) {
    if (next.kind !== "command" || !next.check) continue;
    const previous = previousById.get(next.id);

    if (
      !previous ||
      previous.kind !== "command" ||
      !previous.check ||
      previous.hostId !== next.hostId ||
      resolve(previous.cwd) !== resolve(next.cwd) ||
      !sameArgv(previous.check.argv, next.check.argv)
    ) {
      throw new Error(
        "Agents cannot create or modify executable status checks; configure check commands in the Omnyo UI or CLI.",
      );
    }
  }
}

function assertClientCaller(context: ExperimentalPluginRpcHandlerContext): void {
  if (context.experimental_caller.kind !== "client") {
    throw new Error("Only the Omnyo client may modify or execute project actions.");
  }
}

export function replaceConfig(current: Config, revision: number, actions: Action[]): Config {
  if (current.revision !== revision)
    throw new Error("Project actions changed. List them again before editing.");

  return { revision: current.revision + 1, actions: actionsSchema.parse(actions) };
}

export default function plugin(api: PluginApi) {
  const db = api.storage.database();
  api.storage.migrate(db, [
    "CREATE TABLE project_actions (project_id TEXT PRIMARY KEY, config TEXT NOT NULL)",
  ]);

  const host = api.hosts.experimental_client({
    contract: hostContract,
    experimental_signals: hostSignals,
  });

  const lifetime = new AbortController();
  const runs = new Map<string, RunState>();
  const runKeyByRunId = new Map<string, string>();
  const key = (projectId: string, id: string) => JSON.stringify([projectId, id]);
  const changed = (projectId: string) => api.realtime.publish("changed", { projectId });

  function dispatchRun(runKey: string, event: RunEvent): RunState | undefined {
    const current = runs.get(runKey);
    const transition = transitionRun(current, event);

    if (transition.state) runs.set(runKey, transition.state);

    switch (transition.indexAction.type) {
      case "none":
        break;
      case "bind":
        runKeyByRunId.set(transition.indexAction.runId, runKey);
        break;
      case "unbind":
        runKeyByRunId.delete(transition.indexAction.runId);
        break;
      default:
        assertNever(transition.indexAction);
    }

    if (transition.changedProjectId !== null) changed(transition.changedProjectId);

    return transition.state;
  }

  const checks = new Map<string, CheckEntry>();

  const signatureOf = (action: CommandAction) =>
    JSON.stringify([action.hostId, action.cwd, action.check]);

  function invalidateCheck(projectId: string, action: Action) {
    if (action.kind !== "command" || !action.check) return;
    const entry = checks.get(key(projectId, action.id));

    if (!entry) return;
    entry.startedAt = null;

    if (entry.phase.kind === "checking" && !entry.phase.rerun) {
      entry.phase = { ...entry.phase, rerun: true };
    }
  }

  function check(projectId: string, action: Action): Promise<void> | null {
    if (lifetime.signal.aborted || action.kind !== "command" || !action.check) return null;
    const settings = action.check;
    const checkKey = key(projectId, action.id);
    const signature = signatureOf(action);
    let entry = checks.get(checkKey);

    if (!entry || entry.signature !== signature) {
      entry = { signature, state: null, startedAt: null, phase: { kind: "idle" } };
      checks.set(checkKey, entry);
    }

    switch (entry.phase.kind) {
      case "checking":
        return entry.phase.pending;
      case "idle": {
        if (
          entry.startedAt !== null &&
          Date.now() - entry.startedAt < settings.intervalMs - CHECK_SLACK_MS
        )
          return null;
        const current = entry;
        const startedAt = Date.now();
        const token = Symbol("check");
        current.startedAt = startedAt;

        const pending = host
          .call(
            "check",
            { cwd: action.cwd, argv: settings.argv, timeoutMs: CHECK_TIMEOUT_MS },
            { hostId: action.hostId, timeoutMs: CHECK_TIMEOUT_MS + 5000, signal: lifetime.signal },
          )
          .then(
            (output) => checkState(action.id, output),
            (cause: unknown) => checkState(action.id, null, cause),
          )
          .then((next) => {
            if (
              lifetime.signal.aborted ||
              checks.get(checkKey) !== current ||
              current.phase.kind !== "checking" ||
              current.phase.token !== token ||
              current.phase.rerun
            )
              return;
            const same = current.state?.tone === next.tone && current.state.text === next.text;
            current.state = { ...next, checkedAt: startedAt };

            if (!same) changed(projectId);
          })
          .finally(() => {
            if (
              checks.get(checkKey) !== current ||
              current.phase.kind !== "checking" ||
              current.phase.token !== token
            )
              return;
            const shouldRerun = current.phase.rerun;
            current.phase = { kind: "idle" };

            if (shouldRerun) {
              current.startedAt = null;

              if (!lifetime.signal.aborted) changed(projectId);
            }
          });

        current.phase = { kind: "checking", token, pending, rerun: false };

        return pending;
      }

      default:
        return assertNever(entry.phase);
    }
  }

  const fresh = (state: State, intervalMs: number) =>
    Date.now() - state.checkedAt <= 2 * intervalMs + CHECK_TIMEOUT_MS;

  const stopActivity = host.experimental_onSignal("activity", ({ hostId, payload }) => {
    const { runId, ...activity } = payload;
    const runKey = runKeyByRunId.get(runId);

    if (!runKey) return;
    dispatchRun(runKey, { type: "ACTIVITY", runId, hostId, activity });
  });

  api.onDispose(() => {
    lifetime.abort();
    stopActivity();
  });

  function read(projectId: string): Config {
    const row = db
      .prepare("SELECT config FROM project_actions WHERE project_id = ?")
      .get(projectId);

    if (!row) return { revision: 0, actions: [] };

    return configSchema.parse(JSON.parse(z.object({ config: z.string() }).parse(row).config));
  }

  async function validateTargets(projectId: string, actions: readonly Action[]) {
    const commandActions = actions.filter(
      (action): action is CommandAction => action.kind === "command",
    );

    if (commandActions.length === 0) return;
    const environments = await api.sdk.environments.list({ projectId });

    for (const action of commandActions) {
      const allowed = environments.some(
        (env) =>
          env.hostId === action.hostId &&
          env.path !== null &&
          isPathInsideRoot(env.path, action.cwd),
      );

      if (!allowed) {
        throw new Error(
          `Action "${action.id}" must target a registered environment host and workspace folder for this project.`,
        );
      }
    }
  }

  async function replace(
    input: z.infer<typeof replaceSchema>,
    options: { fromAgent?: boolean } = {},
  ) {
    const parsedActions = actionsSchema.parse(input.actions);

    if (options.fromAgent) {
      assertAgentCheckPolicy(read(input.projectId).actions, parsedActions);
    }

    await validateTargets(input.projectId, parsedActions);

    const next = db.transaction(() => {
      const current = read(input.projectId);

      if (options.fromAgent) {
        assertAgentCheckPolicy(current.actions, parsedActions);
      }

      const config = replaceConfig(current, input.revision, parsedActions);

      if (current.actions.some((action) => isRunBusy(runs.get(key(input.projectId, action.id)))))
        throw new Error("Wait for the running action before editing.");
      db.prepare(
        "INSERT INTO project_actions VALUES (?, ?) ON CONFLICT(project_id) DO UPDATE SET config = excluded.config",
      ).run(input.projectId, JSON.stringify(config));

      return config;
    })();

    const nextById = new Map(next.actions.map((action) => [action.id, action]));

    for (const [checkKey, entry] of checks) {
      const [projectId, id] = z.tuple([z.string(), z.string()]).parse(JSON.parse(checkKey));

      if (projectId !== input.projectId) continue;
      const matched = nextById.get(id);

      if (
        !matched ||
        matched.kind !== "command" ||
        !matched.check ||
        signatureOf(matched) !== entry.signature
      )
        checks.delete(checkKey);
    }

    changed(input.projectId);

    return next;
  }

  function list(projectId: string) {
    const config = read(projectId);

    return {
      ...config,
      runs: config.actions.flatMap((action) => {
        const runState = runs.get(key(projectId, action.id));

        return runState ? [toPublicRun(runState)] : [];
      }),
      states: config.actions.flatMap((action) => {
        if (action.kind !== "command" || !action.check) return [];
        void check(projectId, action);
        const entry = checks.get(key(projectId, action.id));

        return entry?.state &&
          entry.signature === signatureOf(action) &&
          fresh(entry.state, action.check.intervalMs)
          ? [entry.state]
          : [];
      }),
    };
  }

  /** For agents and the CLI, which list once: waits for any due check before listing. */
  async function listChecked(projectId: string) {
    await Promise.all(
      read(projectId).actions.map(async (action) => {
        const first = check(projectId, action);

        if (!first) return;
        await first;
        const entry = checks.get(key(projectId, action.id));

        if (entry?.startedAt === null) await check(projectId, action);
      }),
    );

    return list(projectId);
  }

  function beginRun(projectId: string, id: string) {
    const action = read(projectId).actions.find((item) => item.id === id);

    if (!action) throw new Error("Project action not found.");
    const runKey = key(projectId, id);

    if (isRunBusy(runs.get(runKey))) throw new Error("This action is already running.");

    if (action.kind === "url") {
      const fallback: TerminalRunState = {
        id,
        status: "succeeded",
        detail: "Ready to open",
        url: action.url,
      };

      const next = dispatchRun(runKey, { type: "OPEN_URL", projectId, id, url: action.url });
      const initial = toPublicRun(next ?? fallback);

      return { initial, done: Promise.resolve(initial) };
    }

    const runId = randomUUID();
    const startedAt = Date.now();

    const startedRun = dispatchRun(runKey, {
      type: "START_COMMAND",
      projectId,
      id,
      runId,
      hostId: action.hostId,
      startedAt,
    });

    const initial = toPublicRun(
      startedRun ?? {
        id,
        status: "running",
        projectId,
        runId,
        hostId: action.hostId,
        detail: "Running",
        startedAt,
        activity: null,
      },
    );

    const done = (async () => {
      let outcome: TerminalRunState;

      try {
        const output = await host.call(
          "execute",
          { runId, action },
          {
            hostId: action.hostId,
            timeoutMs: action.timeoutMs + 10000,
            signal: lifetime.signal,
          },
        );

        const reason = output.activity?.text.trim() ?? "";

        outcome = output.stopped
          ? { id, status: "stopped", detail: "Force quit" }
          : output.exitCode === 0
            ? { id, status: "succeeded", detail: "Command completed", url: null }
            : {
                id,
                status: "failed",
                detail: reason
                  ? clipText(reason)
                  : `Command failed (${output.signal ?? output.exitCode ?? "unknown exit"})`,
              };
      } catch (error) {
        const message = error instanceof Error ? error.message.trim() : "";

        outcome = {
          id,
          status: "failed",
          detail: message
            ? clipText(message)
            : "Action failed. Check the machine, saved action and timeout.",
        };
      }

      invalidateCheck(projectId, action);
      const next = dispatchRun(runKey, { type: "EXECUTE_SETTLED", runId, result: outcome });

      return toPublicRun(next ?? outcome);
    })();

    return { initial, done };
  }

  function start(projectId: string, id: string): Run {
    const { initial, done } = beginRun(projectId, id);
    void done;

    return initial;
  }

  function run(projectId: string, id: string): Promise<Run> {
    return beginRun(projectId, id).done;
  }

  async function stop(projectId: string, id: string): Promise<Run> {
    const runKey = key(projectId, id);
    const current = runs.get(runKey);

    if (!current || (current.status !== "running" && current.status !== "stopping"))
      throw new Error("This action is not running.");
    const { runId, hostId } = current;
    dispatchRun(runKey, { type: "REQUEST_STOP", runId });

    try {
      const { stopped } = await host.call(
        "stop",
        { runId },
        { hostId, timeoutMs: 15000, signal: lifetime.signal },
      );

      if (!stopped) dispatchRun(runKey, { type: "STOP_REJECTED", runId });
    } catch (error) {
      dispatchRun(runKey, { type: "STOP_REJECTED", runId });
      throw error;
    }

    return toPublicRun(runs.get(runKey) ?? current);
  }

  api.rpc.register(rpcContract, {
    list: ({ projectId }) => list(projectId),
    replace: (input, context) => {
      assertClientCaller(context);

      return replace(input);
    },
    start: ({ projectId, id }, context) => {
      assertClientCaller(context);

      return start(projectId, id);
    },
    run: ({ projectId, id }, context) => {
      assertClientCaller(context);

      return run(projectId, id);
    },
    stop: ({ projectId, id }, context) => {
      assertClientCaller(context);

      return stop(projectId, id);
    },
  });
  api.agents.registerTool({
    name: "project_actions",
    description:
      "List or replace persistent shortcuts for the caller's project. List first, preserve existing actions, then replace using its revision. Array order sets button order; omission removes an action. Never include credentials; a command that needs a secret must read it at run time. Command targets must match a registered environment host and workspace folder for this project. Command clicks run exact argv on the explicit machine; the header shows a running state, elapsed time and a confirmed force quit, so launch apps in the foreground rather than detached. Output stays private; a command shows live status by writing lines to the file named in $OMNYO_ACTION_STATUS, and a leading n/m (for example `2/4 Building`) draws a step bar. Agents may preserve existing human-configured `check` blocks unchanged, but cannot create or modify executable status checks. list waits for any due check and returns each as `states` (tone, text, checkedAt). A saved action grants no extra deployment, sending or spending authority.",
    parameters: z.object({
      operation: z.enum(["list", "replace"]),
      revision: z.number().int().nonnegative().optional(),
      actions: actionsSchema.optional(),
    }),
    async execute(input, context) {
      if (!context.projectId) throw new Error("A project is required.");

      return JSON.stringify(
        input.operation === "list"
          ? await listChecked(context.projectId)
          : await replace(replaceSchema.parse({ ...input, projectId: context.projectId }), {
              fromAgent: true,
            }),
      );
    },
  });
  api.cli.register({
    name: "project-actions",
    summary: "Manage persistent project header actions",
    commands: [
      {
        name: "list",
        summary: "List actions and revision",
        usage: "omnyo project-actions list [--project ID]",
      },
      {
        name: "replace",
        summary: "Replace using revision",
        usage:
          'omnyo project-actions replace --value \'{"revision":0,"actions":[]}\' [--project ID]',
      },
      {
        name: "run",
        summary: "Run a saved action",
        usage: "omnyo project-actions run ID [--project ID]",
      },
      {
        name: "stop",
        summary: "Force quit a running action and its child processes",
        usage: "omnyo project-actions stop ID [--project ID]",
      },
    ],
    async run(argv, context) {
      try {
        const flag = (name: string) => {
          const at = argv.indexOf(name);

          return at < 0 ? undefined : argv[at + 1];
        };

        const projectId = flag("--project") ?? context.projectId;

        if (!projectId) throw new Error("Specify --project ID outside a project chat.");
        let output;

        if (argv[0] === "list") output = await listChecked(projectId);
        else if (argv[0] === "replace")
          output = await replace(
            replaceSchema.parse({ ...JSON.parse(flag("--value") ?? "null"), projectId }),
          );
        else if (argv[0] === "run") output = await run(projectId, z.string().min(1).parse(argv[1]));
        else if (argv[0] === "stop")
          output = await stop(projectId, z.string().min(1).parse(argv[1]));
        else throw new Error("Use list, replace --value JSON, run ID, or stop ID.");

        return {
          exitCode: "status" in output && output.status === "failed" ? 1 : 0,
          stdout: JSON.stringify(output),
        };
      } catch (error) {
        return {
          exitCode: 1,
          stderr: error instanceof Error ? error.message : "Project action failed",
        };
      }
    },
  });
}
