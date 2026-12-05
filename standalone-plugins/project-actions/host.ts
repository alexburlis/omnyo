import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { experimental_defineHostEntry } from "@omnyo/plugin-sdk";
import { clipText, hostContract, hostSignals, type Activity } from "./contract";

const STOP_GRACE_MS = 3000;

const ACTIVITY_POLL_MS = 1000;

const ACTIVITY_TAIL_BYTES = 4096;

const STEP = /^(\d{1,4})\/(\d{1,4})\s+(\S.*)$/;

function printable(text: string) {
  let result = "";

  for (const character of text) if (character >= " " && character !== "\u007f") result += character;

  return result.trim();
}

/** Reads the last non-empty line; a leading `current/total` marks a step. */
export function parseActivity(content: string): Activity | null {
  const lines = content.split(/\r\n|\r|\n/);

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = printable(lines[index] ?? "");

    if (!line) continue;
    const step = STEP.exec(line);
    const current = Number(step?.[1]);
    const total = Number(step?.[2]);

    if (step?.[3] && current >= 1 && current <= total)
      return { text: clipText(step[3]), progress: { current, total } };

    return { text: clipText(line), progress: null };
  }

  return null;
}

async function readActivity(path: string) {
  const file = await open(path, "r");

  try {
    const { size } = await file.stat();
    const length = Math.min(size, ACTIVITY_TAIL_BYTES);
    const buffer = Buffer.alloc(length);
    await file.read(buffer, 0, length, size - length);

    return parseActivity(buffer.toString("utf8"));
  } finally {
    await file.close();
  }
}

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export type TerminateReason = "stop" | "abort";

export type ExecState =
  | {
      kind: "running";
      reading: boolean;
      reported: string;
    }
  | {
      kind: "terminating";
      reason: TerminateReason;
      graceTimer: ReturnType<typeof setTimeout>;
      reading: boolean;
      reported: string;
    }
  | {
      kind: "timed_out";
      reading: boolean;
      reported: string;
    }
  | {
      kind: "settled";
    };

export type ExecEvent =
  | { type: "STOP" }
  | { type: "ABORT" }
  | { type: "TIMEOUT" }
  | { type: "GRACE_ELAPSED" }
  | { type: "CHILD_ERROR"; code: string }
  | { type: "CHILD_CLOSE"; exitCode: number | null; exitSignal: NodeJS.Signals | null }
  | { type: "POLL_START" }
  | { type: "POLL_DONE"; activity: Activity | null; serialized: string }
  | { type: "POLL_EMIT_FAILED"; serialized: string };

export type ExecEffect =
  | { type: "SIGNAL_TREE"; signal: NodeJS.Signals }
  | { type: "CLEAR_GRACE_TIMER"; timer: ReturnType<typeof setTimeout> }
  | { type: "CLEANUP_ALL" }
  | { type: "RESOLVE"; exitCode: number | null; signal: NodeJS.Signals | null; stopped: boolean }
  | { type: "REJECT"; message: string }
  | { type: "EMIT_ACTIVITY"; activity: Activity; serialized: string };

type ActiveExecState = Exclude<ExecState, { kind: "settled" }>;

type PollEvent = Extract<
  ExecEvent,
  { type: "POLL_START" } | { type: "POLL_DONE" } | { type: "POLL_EMIT_FAILED" }
>;

export type ExecTransition = { state: ExecState; effects: ExecEffect[] };

function applyExecPoll(state: ActiveExecState, event: PollEvent): ExecTransition {
  switch (event.type) {
    case "POLL_START":
      return state.reading
        ? { state, effects: [] }
        : { state: { ...state, reading: true }, effects: [] };
    case "POLL_DONE":
      if (event.activity && event.serialized !== state.reported) {
        return {
          state: { ...state, reading: false, reported: event.serialized },
          effects: [
            { type: "EMIT_ACTIVITY", activity: event.activity, serialized: event.serialized },
          ],
        };
      }

      return { state: { ...state, reading: false }, effects: [] };
    case "POLL_EMIT_FAILED":
      return state.reported === event.serialized
        ? { state: { ...state, reported: "" }, effects: [] }
        : { state, effects: [] };
    default:
      return assertNever(event);
  }
}

export function transitionExec(
  state: ExecState,
  event: ExecEvent,
  startGraceTimer: () => ReturnType<typeof setTimeout>,
): ExecTransition {
  switch (state.kind) {
    case "settled":
      return { state, effects: [] };
    case "running":
      switch (event.type) {
        case "STOP":
          return {
            state: {
              kind: "terminating",
              reason: "stop",
              graceTimer: startGraceTimer(),
              reading: state.reading,
              reported: state.reported,
            },
            effects: [{ type: "SIGNAL_TREE", signal: "SIGTERM" }],
          };
        case "ABORT":
          return {
            state: {
              kind: "terminating",
              reason: "abort",
              graceTimer: startGraceTimer(),
              reading: state.reading,
              reported: state.reported,
            },
            effects: [{ type: "SIGNAL_TREE", signal: "SIGTERM" }],
          };
        case "TIMEOUT":
          return {
            state: { kind: "timed_out", reading: state.reading, reported: state.reported },
            effects: [{ type: "SIGNAL_TREE", signal: "SIGKILL" }],
          };
        case "GRACE_ELAPSED":
          return { state, effects: [] };
        case "CHILD_ERROR":
          return {
            state: { kind: "settled" },
            effects: [
              { type: "CLEANUP_ALL" },
              {
                type: "REJECT",
                message: `Command could not start on the selected machine (${event.code}).`,
              },
            ],
          };
        case "CHILD_CLOSE":
          return {
            state: { kind: "settled" },
            effects: [
              { type: "CLEANUP_ALL" },
              {
                type: "RESOLVE",
                exitCode: event.exitCode,
                signal: event.exitSignal,
                stopped: false,
              },
            ],
          };
        case "POLL_START":
        case "POLL_DONE":
        case "POLL_EMIT_FAILED":
          return applyExecPoll(state, event);
        default:
          return assertNever(event);
      }

    case "terminating":
      switch (event.type) {
        case "STOP":
          return state.reason === "stop"
            ? { state, effects: [] }
            : { state: { ...state, reason: "stop" }, effects: [] };
        case "ABORT":
          return { state, effects: [] };
        case "TIMEOUT":
          return {
            state: { kind: "timed_out", reading: state.reading, reported: state.reported },
            effects: [
              { type: "CLEAR_GRACE_TIMER", timer: state.graceTimer },
              { type: "SIGNAL_TREE", signal: "SIGKILL" },
            ],
          };
        case "GRACE_ELAPSED":
          return { state, effects: [{ type: "SIGNAL_TREE", signal: "SIGKILL" }] };
        case "CHILD_ERROR":
          return {
            state: { kind: "settled" },
            effects: [
              { type: "CLEAR_GRACE_TIMER", timer: state.graceTimer },
              { type: "CLEANUP_ALL" },
              {
                type: "REJECT",
                message: `Command could not start on the selected machine (${event.code}).`,
              },
            ],
          };
        case "CHILD_CLOSE":
          return {
            state: { kind: "settled" },
            effects: [
              { type: "CLEAR_GRACE_TIMER", timer: state.graceTimer },
              { type: "CLEANUP_ALL" },
              {
                type: "RESOLVE",
                exitCode: event.exitCode,
                signal: event.exitSignal,
                stopped: state.reason === "stop",
              },
            ],
          };
        case "POLL_START":
        case "POLL_DONE":
        case "POLL_EMIT_FAILED":
          return applyExecPoll(state, event);
        default:
          return assertNever(event);
      }

    case "timed_out":
      switch (event.type) {
        case "STOP":
        case "ABORT":
        case "TIMEOUT":
        case "GRACE_ELAPSED":
          return { state, effects: [] };
        case "CHILD_ERROR":
          return {
            state: { kind: "settled" },
            effects: [
              { type: "CLEANUP_ALL" },
              {
                type: "REJECT",
                message: `Command could not start on the selected machine (${event.code}).`,
              },
            ],
          };
        case "CHILD_CLOSE":
          return {
            state: { kind: "settled" },
            effects: [
              { type: "CLEANUP_ALL" },
              { type: "RESOLVE", exitCode: event.exitCode, signal: "SIGKILL", stopped: false },
            ],
          };
        case "POLL_START":
        case "POLL_DONE":
        case "POLL_EMIT_FAILED":
          return applyExecPoll(state, event);
        default:
          return assertNever(event);
      }

    default:
      return assertNever(state);
  }
}

export type CheckState = { kind: "running" } | { kind: "timed_out" } | { kind: "settled" };

export type CheckEvent =
  | { type: "TIMEOUT" }
  | { type: "ABORT" }
  | { type: "CHILD_ERROR"; code: string }
  | { type: "CHILD_CLOSE"; exitCode: number | null; exitSignal: NodeJS.Signals | null };

export type CheckEffect =
  | { type: "KILL" }
  | { type: "CLEANUP" }
  | { type: "RESOLVE_ERROR"; code: string }
  | { type: "RESOLVE_CLOSE"; exitCode: number | null; signal: NodeJS.Signals | null };

export type CheckTransition = { state: CheckState; effects: CheckEffect[] };

export function transitionCheck(state: CheckState, event: CheckEvent): CheckTransition {
  switch (state.kind) {
    case "settled":
      return { state, effects: [] };
    case "running":
      switch (event.type) {
        case "TIMEOUT":
          return { state: { kind: "timed_out" }, effects: [{ type: "KILL" }] };
        case "ABORT":
          return { state, effects: [{ type: "KILL" }] };
        case "CHILD_ERROR":
          return {
            state: { kind: "settled" },
            effects: [{ type: "CLEANUP" }, { type: "RESOLVE_ERROR", code: event.code }],
          };
        case "CHILD_CLOSE":
          return {
            state: { kind: "settled" },
            effects: [
              { type: "CLEANUP" },
              { type: "RESOLVE_CLOSE", exitCode: event.exitCode, signal: event.exitSignal },
            ],
          };
        default:
          return assertNever(event);
      }

    case "timed_out":
      switch (event.type) {
        case "TIMEOUT":
        case "ABORT":
          return { state, effects: [] };
        case "CHILD_ERROR":
          return {
            state: { kind: "settled" },
            effects: [{ type: "CLEANUP" }, { type: "RESOLVE_ERROR", code: event.code }],
          };
        case "CHILD_CLOSE":
          return {
            state: { kind: "settled" },
            effects: [
              { type: "CLEANUP" },
              { type: "RESOLVE_CLOSE", exitCode: event.exitCode, signal: "SIGKILL" },
            ],
          };
        default:
          return assertNever(event);
      }

    default:
      return assertNever(state);
  }
}

const children = new Map<string, { requestStop: () => boolean }>();

function signalTree(child: ChildProcess, signal: NodeJS.Signals) {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;

  if (process.platform === "win32") {
    spawn("taskkill", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore" });

    return;
  }

  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

const SAFE_ENV_KEYS = ["PATH", "HOME", "LANG", "LC_ALL", "TERM", "TMPDIR"] as const;

const WINDOWS_SAFE_ENV_KEYS = [
  "SystemRoot",
  "COMSPEC",
  "USERPROFILE",
  "PATHEXT",
  "TEMP",
  "TMP",
] as const;

/** Builds a minimal allowlisted environment for spawned actions so host secrets never leak. */
export function buildSafeChildEnv(
  statusPath: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { OMNYO_ACTION_STATUS: statusPath };

  const keys =
    process.platform === "win32"
      ? [...SAFE_ENV_KEYS, ...WINDOWS_SAFE_ENV_KEYS]
      : [...SAFE_ENV_KEYS];

  for (const key of keys) {
    const value = baseEnv[key];

    if (value !== undefined) env[key] = value;
  }

  return env;
}

/** Starts argv in its own process group, with an empty file at OMNYO_ACTION_STATUS. */
function start(argv: string[], cwd: string, tempDir: string) {
  const [file, ...args] = argv;
  const statusPath = join(tempDir, `activity-${randomUUID()}`);
  mkdirSync(tempDir, { recursive: true });
  writeFileSync(statusPath, "");

  // Command output may contain credentials, so stdout and stderr are discarded.
  // Only exit metadata and lines the command writes to OMNYO_ACTION_STATUS cross RPC.
  const child = spawn(file, args, {
    cwd,
    env: buildSafeChildEnv(statusPath),
    stdio: "ignore",
    detached: process.platform !== "win32",
    windowsHide: true,
  });

  return { child, statusPath };
}

export default experimental_defineHostEntry({
  contract: hostContract,
  experimental_signals: hostSignals,
  handlers: {
    execute({ runId, action }, context) {
      return new Promise((resolve, reject) => {
        const { child, statusPath } = start(
          action.argv,
          action.cwd,
          context.experimental_paths.tempDir,
        );

        let state: ExecState = { kind: "running", reading: false, reported: "" };

        const startGraceTimer = () => {
          const graceTimer = setTimeout(() => dispatch({ type: "GRACE_ELAPSED" }), STOP_GRACE_MS);
          graceTimer.unref();

          return graceTimer;
        };

        const timer = setTimeout(() => dispatch({ type: "TIMEOUT" }), action.timeoutMs);

        const poll = setInterval(() => {
          if (state.kind === "settled" || state.reading) return;
          dispatch({ type: "POLL_START" });
          readActivity(statusPath)
            .then((activity) => {
              const serialized = JSON.stringify(activity);
              dispatch({ type: "POLL_DONE", activity, serialized });
            })
            .catch(() => {
              dispatch({ type: "POLL_DONE", activity: null, serialized: "" });
            });
        }, ACTIVITY_POLL_MS);

        const abort = () => dispatch({ type: "ABORT" });
        const signal = AbortSignal.any([context.signal, context.lifecycle.signal]);

        const onError = (error: NodeJS.ErrnoException) =>
          dispatch({ type: "CHILD_ERROR", code: error.code ?? "unknown error" });

        const onClose = (exitCode: number | null, exitSignal: NodeJS.Signals | null) =>
          dispatch({ type: "CHILD_CLOSE", exitCode, exitSignal });

        const cleanupAll = () => {
          clearTimeout(timer);
          clearInterval(poll);
          signal.removeEventListener("abort", abort);
          child.off("error", onError);
          child.off("close", onClose);
          children.delete(runId);
        };

        function dispatch(event: ExecEvent) {
          const transition = transitionExec(state, event, startGraceTimer);
          state = transition.state;

          for (const effect of transition.effects) {
            switch (effect.type) {
              case "SIGNAL_TREE":
                signalTree(child, effect.signal);
                break;
              case "CLEAR_GRACE_TIMER":
                clearTimeout(effect.timer);
                break;
              case "CLEANUP_ALL":
                cleanupAll();
                break;
              case "RESOLVE":
                void readActivity(statusPath)
                  .catch(() => null)
                  .then((activity) => {
                    rmSync(statusPath, { force: true });
                    resolve({
                      exitCode: effect.exitCode,
                      signal: effect.signal,
                      stopped: effect.stopped,
                      activity,
                    });
                  });
                break;
              case "REJECT":
                rmSync(statusPath, { force: true });
                reject(new Error(effect.message));
                break;
              case "EMIT_ACTIVITY":
                void context
                  .experimental_emitSignal("activity", { runId, ...effect.activity })
                  .catch(() => {
                    dispatch({ type: "POLL_EMIT_FAILED", serialized: effect.serialized });
                  });
                break;
              default:
                assertNever(effect);
            }
          }
        }

        children.set(runId, {
          requestStop() {
            if (state.kind !== "running" && state.kind !== "terminating") return false;
            dispatch({ type: "STOP" });

            return true;
          },
        });

        signal.addEventListener("abort", abort, { once: true });
        child.on("error", onError);
        child.on("close", onClose);

        if (signal.aborted) dispatch({ type: "ABORT" });
      });
    },
    check({ cwd, argv, timeoutMs }, context) {
      return new Promise((resolve) => {
        const { child, statusPath } = start(argv, cwd, context.experimental_paths.tempDir);
        let state: CheckState = { kind: "running" };

        const timer = setTimeout(() => dispatch({ type: "TIMEOUT" }), timeoutMs);
        const abort = () => dispatch({ type: "ABORT" });
        const signal = AbortSignal.any([context.signal, context.lifecycle.signal]);

        const onError = (error: NodeJS.ErrnoException) =>
          dispatch({ type: "CHILD_ERROR", code: error.code ?? "unknown error" });

        const onClose = (exitCode: number | null, exitSignal: NodeJS.Signals | null) =>
          dispatch({ type: "CHILD_CLOSE", exitCode, exitSignal });

        const cleanup = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", abort);
          child.off("error", onError);
          child.off("close", onClose);
        };

        function dispatch(event: CheckEvent) {
          const transition = transitionCheck(state, event);
          state = transition.state;

          for (const effect of transition.effects) {
            switch (effect.type) {
              case "KILL":
                signalTree(child, "SIGKILL");
                break;
              case "CLEANUP":
                cleanup();
                break;
              case "RESOLVE_ERROR":
                rmSync(statusPath, { force: true });
                resolve({
                  exitCode: null,
                  signal: null,
                  activity: null,
                  startError: effect.code,
                });
                break;
              case "RESOLVE_CLOSE":
                void readActivity(statusPath)
                  .catch(() => null)
                  .then((activity) => {
                    rmSync(statusPath, { force: true });
                    resolve({
                      exitCode: effect.exitCode,
                      signal: effect.signal,
                      activity,
                      startError: null,
                    });
                  });
                break;
              default:
                assertNever(effect);
            }
          }
        }

        signal.addEventListener("abort", abort, { once: true });
        child.on("error", onError);
        child.on("close", onClose);

        if (signal.aborted) dispatch({ type: "ABORT" });
      });
    },
    stop({ runId }) {
      const entry = children.get(runId);

      if (!entry) return { stopped: false };

      return { stopped: entry.requestStop() };
    },
  },
});
