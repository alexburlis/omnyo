import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  HousekeepingBudget,
  HousekeepingStage,
} from "../housekeeping-contract.js";

export const NATIVE_HOUSEKEEPING_STAGES = [
  "dev-caches",
  "docker",
  "apple-simulators-and-devtools",
  "closed-logs",
  "disk-watch",
] as const;

export type NativeHousekeepingStageName =
  (typeof NATIVE_HOUSEKEEPING_STAGES)[number];

/**
 * Explicit discriminated union for native housekeeping stage outcomes.
 * `skipped_not_due` maps to `state: "complete"` (never `"held"` / `"policy-holds"`).
 */
export type NativeStageOutcome =
  | {
      status: "complete";
      items: number | null;
      bytes: number | null;
      reason: string | null;
    }
  | { status: "skipped_not_due"; reason: string }
  | {
      status: "held";
      reason: string;
      items: number | null;
      bytes: number | null;
    }
  | {
      status: "failed";
      reason: string;
      items: number | null;
      bytes: number | null;
    }
  | { status: "deferred"; reason: string };

export function toHousekeepingStage(
  name: NativeHousekeepingStageName,
  outcome: NativeStageOutcome,
): HousekeepingStage {
  switch (outcome.status) {
    case "complete":
      return {
        name,
        state: "complete",
        reason: outcome.reason,
        items: outcome.items,
        bytes: outcome.bytes,
      };
    case "skipped_not_due":
      return {
        name,
        state: "complete",
        reason: `skipped_not_due: ${outcome.reason}`,
        items: 0,
        bytes: 0,
      };
    case "held":
      return {
        name,
        state: "held",
        reason: outcome.reason,
        items: outcome.items,
        bytes: outcome.bytes,
      };
    case "failed":
      return {
        name,
        state: "failed",
        reason: outcome.reason,
        items: outcome.items,
        bytes: outcome.bytes,
      };
    case "deferred":
      return {
        name,
        state: "deferred",
        reason: outcome.reason,
        items: 0,
        bytes: 0,
      };
  }
}

export interface CommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  notFound: boolean;
}

export interface NativeStageContext {
  mode: "preview" | "apply";
  budget: HousekeepingBudget;
  deadlineMs: number;
  now: () => number;
  homeDir: string;
  tempDir: string;
  platform: NodeJS.Platform;
  uid: number | null;
  execCommand: (
    command: string,
    args: readonly string[],
    options?: {
      timeoutMs?: number;
      signal?: AbortSignal;
      env?: NodeJS.ProcessEnv;
      maxOutputBytes?: number;
    },
  ) => Promise<CommandResult>;
  hasOpenFiles: (targetPath: string, timeoutMs?: number) => Promise<boolean>;
}

export function isFsMissing(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

export function isWithinRoot(rootPath: string, targetPath: string): boolean {
  const relative = path.relative(rootPath, targetPath);

  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

export function defaultExecCommand(
  command: string,
  args: readonly string[],
  options: {
    timeoutMs?: number;
    signal?: AbortSignal;
    env?: NodeJS.ProcessEnv;
    maxOutputBytes?: number;
  } = {},
): Promise<CommandResult> {
  const maxBytes = options.maxOutputBytes ?? 512 * 1024;

  return new Promise<CommandResult>((resolve) => {
    let settled = false;
    let timedOut = false;
    let stdout = "";
    let stderr = "";

    const child = spawn(command, [...args], {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: options.env ?? process.env,
    });

    const finish = (result: CommandResult) => {
      if (settled) return;
      settled = true;

      if (timer !== undefined) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };

    const killChild = () => {
      timedOut = true;

      try {
        child.kill("SIGKILL");
      } catch {
        // SAFETY: Process already exited before kill delivery.
      }
    };

    const onAbort = () => killChild();

    const timer =
      options.timeoutMs !== undefined && options.timeoutMs > 0
        ? setTimeout(killChild, options.timeoutMs)
        : undefined;

    if (options.signal?.aborted) {
      killChild();
    } else {
      options.signal?.addEventListener("abort", onAbort, { once: true });
    }

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    child.stdout.on("data", (chunk: string) => {
      if (stdout.length < maxBytes) {
        stdout += chunk.slice(0, maxBytes - stdout.length);
      }
    });

    child.stderr.on("data", (chunk: string) => {
      if (stderr.length < maxBytes) {
        stderr += chunk.slice(0, maxBytes - stderr.length);
      }
    });

    child.once("error", (error: NodeJS.ErrnoException) => {
      finish({
        exitCode: null,
        stdout,
        stderr: error.message,
        timedOut,
        notFound: error.code === "ENOENT",
      });
    });

    child.once("close", (code) => {
      finish({
        exitCode: code,
        stdout,
        stderr,
        timedOut,
        notFound: false,
      });
    });
  });
}

/**
 * Per-path open-file check (no global `ps` builder resets or Omnyo-wide vetoes).
 * Returns `true` if any process holds a handle under `targetPath` or if the
 * check itself fails conservatively on a non-ENOENT error.
 */
export function createDefaultHasOpenFiles(
  execCommand: NativeStageContext["execCommand"],
  platform: NodeJS.Platform = process.platform,
): NativeStageContext["hasOpenFiles"] {
  return async (targetPath: string, timeoutMs = 5_000): Promise<boolean> => {
    if (platform === "win32") return false;
    const args = ["-t", "+D", "--", targetPath];

    const stat = await fs.lstat(targetPath).catch((error: unknown) => {
      if (isFsMissing(error)) return null;
      throw error;
    });

    if (stat === null) return false;
    const probeArgs = stat.isDirectory() ? args : ["-t", "--", targetPath];
    const result = await execCommand("lsof", probeArgs, { timeoutMs });

    // SAFETY: Fail closed when lsof is unavailable, timed out, errors, or emits stderr/stdout.
    if (result.notFound || result.timedOut) return true;

    if (
      (result.exitCode === 1 || result.exitCode === 0) &&
      result.stdout.trim() === "" &&
      result.stderr.trim() === ""
    ) {
      return false;
    }

    return true;
  };
}

export function createDefaultStageContext(
  overrides: Partial<NativeStageContext> & {
    mode: "preview" | "apply";
    budget: HousekeepingBudget;
  },
): NativeStageContext {
  const now = overrides.now ?? Date.now;
  const execCommand = overrides.execCommand ?? defaultExecCommand;
  const platform = overrides.platform ?? process.platform;

  return {
    mode: overrides.mode,
    budget: overrides.budget,
    deadlineMs:
      overrides.deadlineMs ?? now() + overrides.budget.budgetSeconds * 1000,
    now,
    homeDir: overrides.homeDir ?? os.homedir(),
    tempDir: overrides.tempDir ?? os.tmpdir(),
    platform,
    uid:
      overrides.uid !== undefined
        ? overrides.uid
        : typeof process.getuid === "function"
          ? process.getuid()
          : null,
    execCommand,
    hasOpenFiles:
      overrides.hasOpenFiles ??
      createDefaultHasOpenFiles(execCommand, platform),
  };
}

/**
 * Recursively verify that an entry and all non-symlink descendants have mtime <= `cutoffMs`.
 * Stops early on the first newer entry and fails closed (`false`) on read errors.
 */
export async function isEntryOlderThan(
  entryPath: string,
  cutoffMs: number,
  deadlineMs?: number,
  now: () => number = Date.now,
): Promise<boolean> {
  let rootStat;

  try {
    rootStat = await fs.lstat(entryPath);
  } catch {
    return false;
  }

  if (rootStat.isSymbolicLink() || rootStat.mtimeMs > cutoffMs) return false;

  if (!rootStat.isDirectory()) return true;

  const stack = [entryPath];

  while (stack.length > 0) {
    if (deadlineMs !== undefined && now() >= deadlineMs) return false;

    const current = stack.pop()!;
    let entries;

    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      return false;
    }

    for (const entry of entries) {
      if (deadlineMs !== undefined && now() >= deadlineMs) return false;

      const child = path.join(current, entry.name);
      let info;

      try {
        info = await fs.lstat(child);
      } catch {
        return false;
      }

      if (info.isSymbolicLink()) continue;

      if (info.mtimeMs > cutoffMs) return false;

      if (info.isDirectory()) stack.push(child);
    }
  }

  return true;
}

export function parseSummaryBytesFromHuman(text: string): number | null {
  const lines = text.split(/\r?\n/u);
  let matched: number | null = null;

  for (const line of lines) {
    if (/\b(?:total|freed|reclaimed|removed|approximately)\b/iu.test(line)) {
      const parsed = parseBytesFromHuman(line);

      if (parsed !== null) matched = parsed;
    }
  }

  return matched;
}

export async function measureEntryBytes(entryPath: string): Promise<number> {
  const stat = await fs.lstat(entryPath);

  if (stat.isFile()) return stat.size;

  if (!stat.isDirectory()) return 0;

  let total = 0;
  const stack = [entryPath];

  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries;

    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch (error) {
      if (isFsMissing(error)) continue;
      continue;
    }

    for (const entry of entries) {
      const child = path.join(current, entry.name);

      try {
        const info = await fs.lstat(child);

        if (info.isSymbolicLink()) continue;

        if (info.isDirectory()) stack.push(child);
        else if (info.isFile()) total += info.size;
      } catch {
        continue;
      }
    }
  }

  return total;
}

export function remainingMs(ctx: NativeStageContext): number {
  return Math.max(0, ctx.deadlineMs - ctx.now());
}

export function parseBytesFromHuman(text: string): number | null {
  const match = /(\d+(?:\.\d+)?)\s*(B|KB|KiB|MB|MiB|GB|GiB|TB|TiB)\b/iu.exec(
    text,
  );

  if (!match) return null;
  const value = Number(match[1]);
  const unit = match[2]!.toLowerCase();

  if (!Number.isFinite(value)) return null;

  switch (unit) {
    case "b":
      return Math.round(value);
    case "kb":
      return Math.round(value * 1_000);
    case "kib":
      return Math.round(value * 1024);
    case "mb":
      return Math.round(value * 1_000 ** 2);
    case "mib":
      return Math.round(value * 1024 ** 2);
    case "gb":
      return Math.round(value * 1_000 ** 3);
    case "gib":
      return Math.round(value * 1024 ** 3);
    case "tb":
      return Math.round(value * 1_000 ** 4);
    case "tib":
      return Math.round(value * 1024 ** 4);
    default:
      return null;
  }
}
