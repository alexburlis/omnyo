import { spawn } from "node:child_process";
import type { CheckReceipt } from "./repair-result-contract";
import { assertNever } from "./state-machine";

export type Execution = {
  exitCode: number | null;
  output: string;
  durationMs: number;
  outputBytes: number;
  signal?: NodeJS.Signals;
  termination?: NonNullable<CheckReceipt["termination"]>;
};

type TerminationReason = NonNullable<Execution["termination"]>;

type ActiveTermination = Exclude<TerminationReason, "spawn-error">;

type ExecPhase =
  | { kind: "running"; timer: ReturnType<typeof setTimeout> }
  | { kind: "terminating"; reason: ActiveTermination; grace: ReturnType<typeof setTimeout> }
  | { kind: "spawn-failed" }
  | { kind: "closed" };

function childEnvironment() {
  const result: NodeJS.ProcessEnv = {
    GIT_TERMINAL_PROMPT: "0",
    GH_PROMPT_DISABLED: "1",
    GCM_INTERACTIVE: "never",
  };

  for (const key of [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "TMPDIR",
    "LANG",
    "LC_ALL",
    "SSH_AUTH_SOCK",
    "SystemRoot",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "PATHEXT",
  ]) {
    if (process.env[key]) result[key] = process.env[key];
  }

  return result;
}

export async function execute(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  capture: boolean,
  signal?: AbortSignal,
): Promise<Execution> {
  signal?.throwIfAborted();
  const started = Date.now();

  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: childEnvironment(),
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });

    let output = "";
    let bytes = 0;

    const killChild = (sig: NodeJS.Signals) => {
      try {
        if (child.pid && process.platform !== "win32") process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch {}
    };

    const stop = (reason: ActiveTermination) => {
      if (phase.kind !== "running") return;
      clearTimeout(phase.timer);
      killChild("SIGTERM");

      const grace = setTimeout(() => {
        killChild("SIGKILL");
      }, 1500);

      grace.unref();
      phase = { kind: "terminating", reason, grace };
    };

    let phase: ExecPhase = {
      kind: "running",
      timer: setTimeout(() => stop("timeout"), timeoutMs),
    };

    const abort = () => stop("cancelled");

    const collect = (data: Buffer) => {
      bytes += data.byteLength;

      if (phase.kind !== "running") return;

      if (capture && bytes > 4 * 1024 * 1024) {
        stop("output-limit");

        return;
      }

      if (capture) output += data.toString("utf8");
    };

    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    signal?.addEventListener("abort", abort, { once: true });

    if (signal?.aborted) abort();

    child.on("error", () => {
      if (phase.kind === "running") {
        clearTimeout(phase.timer);
        phase = { kind: "spawn-failed" };
      }
    });

    child.on("close", (code, childSignal) => {
      let termination: Execution["termination"];

      switch (phase.kind) {
        case "running":
          clearTimeout(phase.timer);
          break;
        case "terminating":
          clearTimeout(phase.grace);
          termination = phase.reason;
          break;
        case "spawn-failed":
          termination = "spawn-error";
          break;
        case "closed":
          return;
        default:
          assertNever(phase);
      }

      phase = { kind: "closed" };
      signal?.removeEventListener("abort", abort);

      if (capture && termination) {
        reject(
          new Error(
            termination === "spawn-error"
              ? "Required local executable is unavailable: " + command
              : "Local operation was cancelled, timed out, or exceeded its output bound",
          ),
        );

        return;
      }

      const result: Execution = {
        exitCode: termination === "spawn-error" ? null : code,
        output,
        durationMs: Date.now() - started,
        outputBytes: bytes,
      };

      if (childSignal) result.signal = childSignal;

      if (termination) result.termination = termination;
      resolvePromise(result);
    });
  });
}
