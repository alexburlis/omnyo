import { spawn } from "node:child_process";
import {
  experimental_defineHostEntry,
  type ExperimentalHostWorkerLease,
} from "@omnyo/plugin-sdk/host";
import { keepAwakeHostContract } from "./contract.js";

const CAFFEINATE_COMMAND = "/usr/bin/caffeinate";

const RESTART_DELAY_MS = 1_000;

const MAX_RESTART_DELAY_MS = 60_000;

const SETTLED_CHILD_MS = 10_000;

const WINDOWS_AWAKE_STATE = 0x80000001;

interface KeepAwakeCommand {
  command: string;
  args: string[];
}

export function keepAwakeCommand(
  platform: NodeJS.Platform,
  pid: number,
): KeepAwakeCommand | null {
  if (platform === "darwin") {
    return { command: CAFFEINATE_COMMAND, args: ["-i", "-w", String(pid)] };
  }

  if (platform === "win32") {
    return {
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        [
          "$ErrorActionPreference = 'Stop'",
          "$power = Add-Type -Name KeepAwake -Namespace Omnyo -PassThru -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint flags);'",
          `if ($power::SetThreadExecutionState(${WINDOWS_AWAKE_STATE}) -eq 0) { exit 1 }`,
          `Wait-Process -Id ${pid}`,
        ].join("; "),
      ],
    };
  }

  return null;
}

interface KeepAwakeChild {
  kill(signal: NodeJS.Signals): boolean;
  once(event: "error" | "exit", listener: () => void): this;
}

interface KeepAwakeHostDependencies {
  readonly pid: number;
  readonly platform: NodeJS.Platform;
  now?(): number;
  spawn(
    command: string,
    args: readonly string[],
    options: { readonly stdio: "ignore" },
  ): KeepAwakeChild;
}

type KeepAwakeHostState =
  | {
      kind: "disabled";
      lifecycleSignal: AbortSignal | null;
      restartDelayMs: number;
    }
  | {
      kind: "running";
      child: KeepAwakeChild;
      startedAt: number;
      restartDelayMs: number;
      workerLease: ExperimentalHostWorkerLease;
      lifecycleSignal: AbortSignal;
    }
  | {
      kind: "backoff";
      timer: ReturnType<typeof setTimeout>;
      nextDelayMs: number;
      workerLease: ExperimentalHostWorkerLease;
      lifecycleSignal: AbortSignal;
    }
  | { kind: "disposed" };

export function createKeepAwakeHostEntry(deps: KeepAwakeHostDependencies) {
  let state: KeepAwakeHostState = {
    kind: "disabled",
    lifecycleSignal: null,
    restartDelayMs: RESTART_DELAY_MS,
  };

  const command = keepAwakeCommand(deps.platform, deps.pid);
  const now = deps.now ?? Date.now;

  function releaseWorkerLease(lease: ExperimentalHostWorkerLease | null): void {
    void lease?.dispose();
  }

  function clearActiveResources(
    current: KeepAwakeHostState,
    preserveLease: boolean,
  ): ExperimentalHostWorkerLease | null {
    switch (current.kind) {
      case "running": {
        current.child.kill("SIGTERM");

        if (preserveLease) {
          return current.workerLease;
        }

        releaseWorkerLease(current.workerLease);

        return null;
      }

      case "backoff": {
        clearTimeout(current.timer);

        if (preserveLease) {
          return current.workerLease;
        }

        releaseWorkerLease(current.workerLease);

        return null;
      }

      case "disabled":
      case "disposed":
        return null;
    }
  }

  function scheduleRestart(
    lifecycleSignal: AbortSignal,
    workerLease: ExperimentalHostWorkerLease,
    delayMs: number,
  ): void {
    if (lifecycleSignal.aborted || state.kind === "disposed") {
      releaseWorkerLease(workerLease);
      state = { kind: "disposed" };

      return;
    }

    const nextDelayMs = Math.min(delayMs * 2, MAX_RESTART_DELAY_MS);

    const timer = setTimeout(() => {
      if (state.kind !== "backoff" || state.timer !== timer) {
        return;
      }

      startChild(state.lifecycleSignal, state.workerLease, state.nextDelayMs);
    }, delayMs);

    state = {
      kind: "backoff",
      timer,
      nextDelayMs,
      workerLease,
      lifecycleSignal,
    };
  }

  function startChild(
    lifecycleSignal: AbortSignal,
    workerLease: ExperimentalHostWorkerLease,
    restartDelayMs: number,
  ): void {
    if (
      command === null ||
      lifecycleSignal.aborted ||
      state.kind === "disposed"
    ) {
      releaseWorkerLease(workerLease);
      state = { kind: "disposed" };

      return;
    }

    let next: KeepAwakeChild;

    try {
      next = deps.spawn(command.command, command.args, { stdio: "ignore" });
    } catch {
      scheduleRestart(lifecycleSignal, workerLease, restartDelayMs);

      return;
    }

    const startedAt = now();
    state = {
      kind: "running",
      child: next,
      startedAt,
      restartDelayMs,
      workerLease,
      lifecycleSignal,
    };

    const onChildExit = (): void => {
      if (state.kind !== "running" || state.child !== next) {
        return;
      }

      const settledDelayMs =
        now() - state.startedAt >= SETTLED_CHILD_MS
          ? RESTART_DELAY_MS
          : state.restartDelayMs;

      scheduleRestart(state.lifecycleSignal, state.workerLease, settledDelayMs);
    };

    next.once("error", onChildExit);
    next.once("exit", onChildExit);
  }

  function disposeState(): void {
    if (state.kind === "disposed") {
      return;
    }

    const previous = state;
    state = { kind: "disposed" };
    clearActiveResources(previous, false);
  }

  function bindLifecycle(signal: AbortSignal): void {
    if (state.kind === "disposed") {
      return;
    }

    if (state.lifecycleSignal !== signal) {
      signal.addEventListener("abort", disposeState, { once: true });

      if (state.kind === "disabled") {
        state = { ...state, lifecycleSignal: signal };
      }
    }
  }

  function status(): { enabled: boolean; supported: boolean } {
    return {
      enabled: state.kind === "running",
      supported: command !== null,
    };
  }

  return experimental_defineHostEntry({
    contract: keepAwakeHostContract,
    handlers: {
      setEnabled(input, context) {
        const signal = context.lifecycle.signal;

        if (signal.aborted || state.kind === "disposed") {
          disposeState();

          return status();
        }

        bindLifecycle(signal);
        const shouldEnable = command !== null && input.enabled;

        if (!shouldEnable) {
          const previous = state;
          state = {
            kind: "disabled",
            lifecycleSignal: signal,
            restartDelayMs: RESTART_DELAY_MS,
          };
          clearActiveResources(previous, false);

          return status();
        }

        if (state.kind === "running" || state.kind === "backoff") {
          return status();
        }

        const workerLease = context.experimental_retainWorker();
        startChild(signal, workerLease, state.restartDelayMs);

        return status();
      },
    },
    dispose() {
      disposeState();
    },
  });
}

export default createKeepAwakeHostEntry({
  pid: process.pid,
  platform: process.platform,
  spawn(command, args, options) {
    return spawn(command, [...args], options);
  },
});
