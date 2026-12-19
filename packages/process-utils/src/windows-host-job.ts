import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { WINDOWS_HOST_JOB_SCRIPT } from "./windows-host-job-script.js";

export interface WindowsHostJobStatus {
  active: number;
  adoptedDescendants: number;
  jobMemoryLimitBytes: number;
  peakJobMemoryBytes: number;
  pids: number[];
  unadoptable: number;
}

export interface WindowsHostJob {
  adopt(pid: number, observedAtMs?: number): Promise<void>;
  close(): void;
  readonly closed: Promise<void>;
  status(): Promise<WindowsHostJobStatus>;
  terminate(): Promise<number>;
}

interface StartWindowsHostJobOptions {
  memoryLimitBytes: number;
  readyTimeoutMs?: number;
  requestTimeoutMs?: number;
}

type HelperCommand =
  | "status"
  | "terminate"
  | { pid: number; observedAtMs: number };

type HelperMessage =
  | { type: "ready" }
  | { type: "adopted"; pid: number }
  | { type: "error"; pid?: number; code: number }
  | { type: "terminated"; count: number }
  | ({ type: "status" } & WindowsHostJobStatus);

type ResponseState =
  | { kind: "idle" }
  | {
      kind: "waiting";
      timer: NodeJS.Timeout;
      resolve: (message: HelperMessage) => void;
      reject: (error: Error) => void;
    }
  | { kind: "draining" | "failed"; error: Error };

class WindowsHostJobTimeoutError extends Error {
  readonly code = "windows_job_timeout";
}

function parseHelperMessage(line: string): HelperMessage {
  const value: unknown = JSON.parse(line);

  if (
    typeof value !== "object" ||
    value === null ||
    !("type" in value) ||
    typeof value.type !== "string"
  ) {
    throw new Error("Windows host job helper sent an invalid message");
  }

  return value as HelperMessage;
}

export async function startWindowsHostJob(
  options: StartWindowsHostJobOptions,
): Promise<WindowsHostJob> {
  const directory = await mkdtemp(path.join(tmpdir(), "omnyo-host-job-"));
  const scriptPath = path.join(directory, "host-job.ps1");

  await writeFile(scriptPath, WINDOWS_HOST_JOB_SCRIPT, "utf8");

  const helper: ChildProcessWithoutNullStreams = spawn(
    path.join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    ),
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      scriptPath,
      "-MemoryLimitBytes",
      String(Math.max(0, Math.floor(options.memoryLimitBytes))),
    ],
    { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
  );

  let stderrTail = "";

  let response: ResponseState = { kind: "idle" };
  let queue = Promise.resolve();

  const fail = (error: Error): void => {
    if (response.kind === "failed") return;

    if (response.kind === "waiting") {
      clearTimeout(response.timer);
      response.reject(error);
    }

    response = { kind: "failed", error };
  };

  const closed = new Promise<void>((resolve) => {
    helper.once("close", (code, signal) => {
      fail(
        new Error(
          `Windows host job helper exited (${code ?? signal ?? "unknown"})` +
            (stderrTail.trim() ? `: ${stderrTail.trim().slice(-500)}` : ""),
        ),
      );
      void rm(directory, { recursive: true, force: true });
      resolve();
    });
  });

  helper.once("error", (error) => fail(error));
  helper.stdin.on("error", fail);
  helper.stderr.on("data", (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString("utf8")).slice(-4_000);
  });
  createInterface({ input: helper.stdout }).on("line", (line) => {
    let message: HelperMessage;

    try {
      message = parseHelperMessage(line);
    } catch (error) {
      fail(error instanceof Error ? error : new Error(String(error)));
      helper.kill();

      return;
    }

    const pending = response;

    if (pending.kind === "failed") return;
    response = { kind: "idle" };

    if (pending.kind === "waiting") {
      clearTimeout(pending.timer);
      pending.resolve(message);
    }
  });

  const nextMessage = (
    deadline: number,
    command?: HelperCommand,
  ): Promise<HelperMessage> => {
    if (response.kind === "draining" || response.kind === "failed") {
      return Promise.reject(response.error);
    }

    const remaining = deadline - Date.now();

    const operation =
      typeof command === "object" ? "adopt" : (command ?? "startup");

    const timeout = () =>
      new WindowsHostJobTimeoutError(
        `Windows host job helper did not respond in time for ${operation}`,
      );

    if (remaining <= 0) return Promise.reject(timeout());

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = timeout();
        response = { kind: "draining", error };
        reject(error);
      }, remaining);

      response = {
        kind: "waiting",
        timer,
        reject,
        resolve: (message) => {
          if (Date.now() >= deadline) reject(timeout());
          else resolve(message);
        },
      };

      if (command !== undefined) {
        const line =
          typeof command === "string"
            ? command
            : `adopt ${command.pid} ${command.observedAtMs} ${deadline}`;

        helper.stdin.write(`${line}\n`);
      }
    });
  };

  const requestTimeoutMs = options.requestTimeoutMs ?? 10_000;

  const request = (command: HelperCommand): Promise<HelperMessage> => {
    const deadline = Date.now() + requestTimeoutMs;
    const result = queue.then(() => nextMessage(deadline, command));

    queue = result.then(
      () => undefined,
      () => undefined,
    );

    return result;
  };

  const ready = await nextMessage(
    Date.now() + (options.readyTimeoutMs ?? 60_000),
  ).catch((error: unknown) => {
    helper.kill();
    throw error;
  });

  if (ready.type !== "ready") {
    helper.kill();
    throw new Error("Windows host job helper did not start");
  }

  return {
    async adopt(pid, observedAtMs = Date.now()) {
      const message = await request({ pid, observedAtMs });

      if (message.type !== "adopted" || message.pid !== pid) {
        const code = message.type === "error" ? message.code : "unexpected";

        if (code === -3) {
          throw new Error(
            `Windows process ${pid} is newer than the observed process. Refusing to adopt a reused PID`,
          );
        }

        if (code === -4) {
          throw new WindowsHostJobTimeoutError(
            `Windows process ${pid} adoption deadline expired`,
          );
        }

        throw new Error(
          `Could not place process ${pid} in the Omnyo host job (${code})`,
        );
      }
    },
    close() {
      if (helper.stdin.writableEnded) return;
      fail(new Error("Windows host job helper is closed"));
      helper.stdin.end();
      const timer = setTimeout(() => helper.kill(), requestTimeoutMs);
      void closed.then(() => clearTimeout(timer));
    },
    closed,
    async status() {
      const message = await request("status");

      if (message.type !== "status") {
        throw new Error("Windows host job helper status failed");
      }

      const { type: _type, ...status } = message;

      return status;
    },
    async terminate() {
      const message = await request("terminate");

      if (message.type !== "terminated") {
        throw new Error("Could not end the Omnyo host job's processes");
      }

      return message.count;
    },
  };
}
