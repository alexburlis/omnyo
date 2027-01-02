import type { ChildProcess } from "node:child_process";
import {
  createProcessStop,
  startWindowsHostJob,
  type WindowsHostJob,
  type ProcessStopResult,
} from "@omnyo/process-utils";
import { forkManagedIpcChild } from "../lib/managed-child-ipc.js";
import type { HostDaemonLogger } from "../logger.js";
import { supportsManagedCommands } from "../host-platform.js";
import type { ManagedCommandRequest } from "./managed-command-supervisor.js";
import type { TerminalPtyProcess } from "./terminal-manager.js";

export interface ManagedCommandExit extends ProcessStopResult {
  exitCode: number | null;
  timedOut: boolean;
}

interface StartCommandOptions {
  request: ManagedCommandRequest;
  timeoutMs: number;
  gracePeriodMs: number;
  logger: HostDaemonLogger;
  cancelled: () => boolean;
}

export async function spawnManagedCommand(
  options: StartCommandOptions,
): Promise<TerminalPtyProcess> {
  if (!supportsManagedCommands())
    throw new Error("Command containment unavailable");

  const job =
    process.platform === "win32"
      ? await startWindowsHostJob({
          memoryLimitBytes: 0,
          readyTimeoutMs: 8_000,
          requestTimeoutMs: 4_000,
        })
      : undefined;

  let supervisor: ChildProcess | undefined;

  try {
    const { child } = forkManagedIpcChild({
      baseUrl: import.meta.url,
      candidates: ["./daemon-bundle.mjs", "./index.js", "../index.ts"],
      args: ["--managed-command-supervisor"],
      missingMessage: "Missing managed command supervisor",
      stdout: "pipe",
      stderr: "pipe",
    });

    supervisor = child;
    child.on("error", () =>
      options.logger.warn({}, "Managed command supervisor failed"),
    );

    if (!child.pid || !child.stdout || !child.stderr)
      throw new Error("Supervisor failed to start");

    if (job) await job.adopt(child.pid);

    if (options.cancelled() || !child.connected)
      throw new Error("Managed command cancelled before startup");

    return runManagedCommand(child, job, options);
  } catch (error) {
    supervisor?.kill("SIGKILL");
    job?.close();
    throw error;
  }
}

function runManagedCommand(
  child: ChildProcess,
  job: WindowsHostJob | undefined,
  options: StartCommandOptions,
): TerminalPtyProcess {
  const streams = [child.stdout!, child.stderr!];

  for (const stream of streams) stream.setEncoding("utf8");

  const stopGroup = createProcessStop(child);
  let finishing: Promise<ManagedCommandExit> | undefined;

  const closed = new Promise<void>((resolve) =>
    child.once("close", () => resolve()),
  );

  const deadline = setTimeout(() => void finish(true), options.timeoutMs);
  let commandCode: number | null = null;
  child.once("message", (value: unknown) => {
    if (typeof value === "number" && Number.isInteger(value))
      commandCode = value;
  });

  let onExit: ((exit: ManagedCommandExit) => void) | undefined;

  const cleanup = async (timedOut: boolean): Promise<ManagedCommandExit> => {
    clearTimeout(deadline);

    for (const stream of streams) stream.resume();
    let treeTermination: ProcessStopResult["treeTermination"] = "unverified";

    try {
      if (job) {
        await job.terminate();
        treeTermination = "confirmed";
      } else {
        ({ treeTermination } = await stopGroup({
          gracePeriodMs: options.gracePeriodMs,
        }));
      }
    } catch {
      options.logger.warn(
        {},
        "Could not confirm termination of the managed command",
      );
    } finally {
      job?.close();
    }

    const drained = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 1_000);
      void closed.then(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });

    if (!drained) {
      treeTermination = "unverified";

      for (const stream of streams) stream.destroy();
    }

    const result: ManagedCommandExit = {
      exitCode:
        !timedOut &&
        treeTermination === "confirmed" &&
        commandCode === child.exitCode
          ? commandCode
          : null,
      treeTermination,
      timedOut,
    };

    onExit?.(result);

    return result;
  };

  function finish(timedOut = false): Promise<ManagedCommandExit> {
    return (finishing ??= cleanup(timedOut));
  }

  child.once("exit", () => void finish());
  child.once("error", () => void finish());

  for (const stream of streams) stream.on("error", () => void finish());

  try {
    child.send(options.request, (error) => {
      if (error) void finish();
    });
  } catch {
    void finish();
  }

  return {
    stopManaged: () => finish(),
    hasExited: () => finishing !== undefined,
    kill: () => void finish(),
    dispose: () => {
      for (const stream of streams) stream.destroy();
    },
    foreground: async () => ({ state: "busy", command: null }),
    onData(listener) {
      for (const stream of streams) stream.on("data", listener);

      return {
        dispose() {
          for (const stream of streams) stream.off("data", listener);
        },
      };
    },
    onExit(listener) {
      onExit = listener;

      return {
        dispose() {
          onExit = undefined;
        },
      };
    },
    pause() {
      for (const stream of streams) stream.pause();
    },
    resume() {
      for (const stream of streams) stream.resume();
    },
    resize() {},
    write() {},
  };
}
