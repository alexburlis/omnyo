import type { ChildProcess } from "node:child_process";
import { MACHINE_PING_MS } from "@omnyo/domain";
import {
  abandonManagedChild,
  forkManagedIpcChild,
  shutdownManagedIpcChild,
} from "./lib/managed-child-ipc.js";
import type { HostDaemonLogger } from "./logger.js";

export interface MachineMonitorConfig {
  serverUrl: string;
  instanceId: string;
  hostKey: string;
  serverHeaders?: Record<string, string>;
}

/** Credentials travel over the owned IPC channel, never argv or the environment. */
export function startMachineMonitor(
  options: MachineMonitorConfig,
  logger: Pick<HostDaemonLogger, "warn">,
) {
  let phase:
    | { kind: "starting" }
    | { kind: "running"; child: ChildProcess }
    | { kind: "waiting"; timer: NodeJS.Timeout }
    | { kind: "stopped" } = { kind: "starting" };

  function retry() {
    if (phase.kind === "stopped") return;
    logger.warn({}, "Machine monitor stopped. Retrying in five seconds.");
    phase = {
      kind: "waiting",
      timer: setTimeout(start, MACHINE_PING_MS).unref(),
    };
  }

  function start() {
    phase = { kind: "starting" };

    try {
      const { child } = forkManagedIpcChild({
        baseUrl: import.meta.url,
        candidates: [
          "./omnyo-machine-monitor-child.mjs",
          "./machine-monitor-child.js",
          "./machine-monitor-child.ts",
        ],
        execArgv: ["--max-old-space-size=96"],
        missingMessage: "Missing machine monitor",
        qosClamp: null,
      });

      phase = { kind: "running", child };

      const closed = () => {
        if (phase.kind === "running" && phase.child === child) retry();
      };

      child.once("close", closed);
      child.on("error", () => {
        if (phase.kind === "running" && phase.child === child)
          abandonManagedChild(child);
      });
      child.on("message", (message: unknown) => {
        if (message === "unreachable")
          logger.warn({}, "Machine health report failed");

        if (message === "sampling-error")
          logger.warn({}, "Machine metrics unavailable");
      });
      const { serverUrl, hostKey, serverHeaders, instanceId } = options;
      child.send({ serverUrl, hostKey, serverHeaders, instanceId });
    } catch {
      if (phase.kind === "running") abandonManagedChild(phase.child);
      retry();
    }
  }

  start();

  return async () => {
    const previous = phase;
    phase = { kind: "stopped" };

    if (previous.kind === "waiting") clearTimeout(previous.timer);

    if (previous.kind === "running")
      await shutdownManagedIpcChild(previous.child, 2000, "stop");
  };
}
