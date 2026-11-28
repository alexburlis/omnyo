import type {
  CommandDispatchOptions,
  CommandOf,
} from "../command-dispatch-support.js";
import {
  LifecycleScriptTerminationUnverifiedError,
  runSetupScript,
  runTeardownScript,
} from "../environment-lifecycle-script.js";

interface HookOutcome {
  terminationUnverified: boolean;
}

interface HookOperation {
  kind: "operation";
  controller: AbortController;
  done: Promise<Record<string, never>>;
  outcome: HookOutcome;
  path: string;
  hookKind: "setup" | "teardown";
  settledAtMs: number | null;
}

interface CancelledHookOperation {
  kind: "cancelled";
  createdAtMs: number;
}

type TrackedHookOperation = HookOperation | CancelledHookOperation;

const SETTLED_OPERATION_TTL_MS = 10 * 60 * 1_000;

const MAX_TRACKED_OPERATIONS = 1_000;

const operations = new WeakMap<object, Map<string, TrackedHookOperation>>();

function pruneOperations(
  active: Map<string, TrackedHookOperation>,
  nowMs = Date.now(),
): void {
  for (const [operationId, entry] of active) {
    const timestamp =
      entry.kind === "cancelled" ? entry.createdAtMs : entry.settledAtMs;

    if (timestamp !== null && nowMs - timestamp > SETTLED_OPERATION_TTL_MS) {
      active.delete(operationId);
    }
  }

  if (active.size <= MAX_TRACKED_OPERATIONS) {
    return;
  }

  for (const [operationId, entry] of active) {
    if (active.size <= MAX_TRACKED_OPERATIONS) {
      break;
    }

    if (entry.kind === "cancelled" || entry.settledAtMs !== null) {
      active.delete(operationId);
    }
  }
}

function controllers(
  options: CommandDispatchOptions,
): Map<string, TrackedHookOperation> {
  let active = operations.get(options.runtimeManager);

  if (active === undefined) {
    active = new Map();
    operations.set(options.runtimeManager, active);
  }

  pruneOperations(active);

  return active;
}

export async function runEnvironmentHook(
  command: CommandOf<"environment.hook.run">,
  options: CommandDispatchOptions,
): Promise<Record<string, never>> {
  const active = controllers(options);
  const existing = active.get(command.operationId);

  if (existing?.kind === "cancelled")
    throw new Error("Environment hook cancelled before dispatch");

  if (existing !== undefined) {
    if (existing.path !== command.path || existing.hookKind !== command.kind)
      throw new Error("Environment hook identity mismatch");

    return existing.done;
  }

  if (command.resumeOnly)
    throw new Error("Environment hook outcome is unknown after daemon restart");
  const controller = new AbortController();
  const outcome: HookOutcome = { terminationUnverified: false };

  const done = Promise.resolve().then(
    async (): Promise<Record<string, never>> => {
      const run = command.kind === "setup" ? runSetupScript : runTeardownScript;

      try {
        await run({
          workspacePath: command.path,
          contributedEnv: command.contributedEnv,
          env: { ...process.env, ...options.runtimeManager.getShellEnv() },
          timeoutMs: command.timeoutMs,
          shellPath: options.runtimeManager.getShellEnv().PATH,
          signal: controller.signal,
          onProgress: (entry) =>
            options.emitEnvironmentHookProgress?.({
              type: "environment.hook.progress",
              operationId: command.operationId,
              entry: {
                type: entry.type,
                text: entry.text,
                status: entry.status ?? null,
              },
            }),
        });
      } catch (error) {
        if (error instanceof LifecycleScriptTerminationUnverifiedError) {
          outcome.terminationUnverified = true;
        }

        throw new Error(error instanceof Error ? error.message : String(error));
      }

      return {};
    },
  );

  const entry: HookOperation = {
    kind: "operation",
    controller,
    done,
    outcome,
    path: command.path,
    hookKind: command.kind,
    settledAtMs: null,
  };

  active.set(command.operationId, entry);

  void done.then(
    () => {
      entry.settledAtMs = Date.now();
      pruneOperations(active);
    },
    () => {
      entry.settledAtMs = Date.now();
      pruneOperations(active);
    },
  );

  return done;
}

export async function cancelEnvironmentHook(
  command: CommandOf<"environment.hook.cancel">,
  options: CommandDispatchOptions,
): Promise<{ status: "unknown" | "terminated" }> {
  const active = controllers(options);
  const operation = active.get(command.operationId);

  if (operation === undefined || operation.kind === "cancelled") {
    active.set(command.operationId, {
      kind: "cancelled",
      createdAtMs: Date.now(),
    });
    pruneOperations(active);

    return { status: "unknown" };
  }

  operation.controller.abort();
  await operation.done.catch(() => undefined);

  return {
    status: operation.outcome.terminationUnverified ? "unknown" : "terminated",
  };
}
