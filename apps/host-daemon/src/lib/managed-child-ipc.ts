import { fork, type ChildProcess, type Serializable } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  killPortableProcess,
  killProcessGroup,
  resolveWorkloadQosForkOptions,
  sanitizeInheritedChildProcessEnv,
  supportsProcessGroups,
  type WorkloadQosClamp,
} from "@omnyo/process-utils";

export function resolveSiblingEntryPath(
  baseUrl: string,
  candidates: readonly string[],
  missingMessage?: string,
): string {
  for (const candidate of candidates) {
    const resolved = fileURLToPath(new URL(candidate, baseUrl));

    if (existsSync(resolved)) {
      return resolved;
    }
  }

  throw new Error(
    missingMessage ??
      `Worker entry not found beside ${fileURLToPath(baseUrl)} (looked for ${candidates.join(", ")})`,
  );
}

export function abandonManagedChild(
  child: ChildProcess,
  onDisconnectError?: (error: unknown) => void,
): void {
  if (supportsProcessGroups()) {
    killProcessGroup({ child, signal: "SIGKILL" });
  } else {
    killPortableProcess(child, "SIGKILL");
  }

  if (child.connected) {
    try {
      child.disconnect();
    } catch (error) {
      onDisconnectError?.(error);
    }
  }

  child.stderr?.destroy();
  child.unref();
}

export function forkManagedIpcChild(args: {
  baseUrl: string;
  candidates: readonly string[];
  args?: string[];
  execArgv?: readonly string[];
  missingMessage: string;
  qosClamp?: WorkloadQosClamp | null;
  serialization?: "advanced";
  stderr?: "pipe" | "ignore";
  stdout?: "pipe" | "ignore";
}): { child: ChildProcess; entry: string } {
  const entry = resolveSiblingEntryPath(
    args.baseUrl,
    args.candidates,
    args.missingMessage,
  );

  const baseExecArgv = entry.endsWith(".ts")
    ? ["--conditions=source", "--import", import.meta.resolve("tsx")]
    : [];

  const child = fork(
    entry,
    args.args ?? [],
    resolveWorkloadQosForkOptions(
      {
        detached: supportsProcessGroups(),
        env: sanitizeInheritedChildProcessEnv({ env: process.env }),
        execArgv:
          args.execArgv === undefined
            ? baseExecArgv
            : [...baseExecArgv, ...args.execArgv],
        ...(args.serialization !== undefined
          ? { serialization: args.serialization }
          : {}),
        stdio: [
          "ignore",
          args.stdout ?? "ignore",
          args.stderr ?? "ignore",
          "ipc",
        ],
        windowsHide: true,
      },
      args.qosClamp,
    ),
  );

  return { child, entry };
}

export async function shutdownManagedIpcChild(
  child: ChildProcess,
  timeoutMs: number,
  shutdownMessage: Serializable,
): Promise<void> {
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      abandonManagedChild(child);
      resolve();
    }, timeoutMs);

    child.once("exit", () => {
      clearTimeout(timer);

      if (supportsProcessGroups()) {
        killProcessGroup({ child, signal: "SIGKILL" });
      }

      resolve();
    });

    try {
      if (child.connected) {
        child.send(shutdownMessage);
      } else {
        abandonManagedChild(child);
      }
    } catch {
      abandonManagedChild(child);
    }
  });
}
