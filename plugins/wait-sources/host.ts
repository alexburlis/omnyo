import { execFile, spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { volumeSpace } from "omnyo-environment-provider-host/storage-guard";
import { devNull, homedir } from "node:os";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import {
  experimental_defineHostEntry,
  experimental_sanitizeInheritedChildProcessEnv,
} from "@omnyo/plugin-sdk/host";
import {
  COMMAND_OUTPUT_MAX,
  COMMAND_TIMEOUT_MS,
  waitSourcesHostContract,
  type CommandRun,
  type GitContainsResult,
  type PathFacts,
} from "./contract.js";

const execFileAsync = promisify(execFile);

const GIT_SHA40 = /^[0-9a-f]{40}$/u;

function isMissing(error: unknown): boolean {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  );
}

export async function statPath(path: string): Promise<PathFacts> {
  try {
    const facts = await stat(path);

    return {
      exists: true,
      kind: facts.isFile()
        ? "file"
        : facts.isDirectory()
          ? "directory"
          : "other",
      size: facts.size,
      modifiedAt: Math.round(facts.mtimeMs),
    };
  } catch (error) {
    if (isMissing(error))
      return { exists: false, kind: null, size: null, modifiedAt: null };

    throw error;
  }
}

function isGone(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ESRCH";
}

function stopTree(pid: number | undefined): void {
  if (pid === undefined) return;

  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });

    return;
  }

  try {
    process.kill(-pid, "SIGKILL");
  } catch (error) {
    if (!isGone(error)) throw error;
  }
}

export function runCommand(
  command: string,
  signal: AbortSignal,
  timeoutMs: number = COMMAND_TIMEOUT_MS,
): Promise<CommandRun> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();

    const child = spawn(command, {
      shell: true,
      cwd: homedir(),
      env: experimental_sanitizeInheritedChildProcessEnv({ env: process.env }),
      stdio: ["ignore", "pipe", "ignore"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });

    const chunks: Buffer[] = [];
    let captured = 0;
    let timedOut = false;

    const stop = () => stopTree(child.pid);

    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);

    signal.addEventListener("abort", stop, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      if (captured >= COMMAND_OUTPUT_MAX) return;

      const kept = chunk.subarray(0, COMMAND_OUTPUT_MAX - captured);

      chunks.push(kept);
      captured += kept.length;
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      resolve({
        exitCode: timedOut ? null : code,
        stdout: Buffer.concat(chunks).toString("utf8"),
        timedOut,
      });
    });
  });
}

export async function checkGitContains(
  args: { repoPath: string; ref: string; commit: string },
  signal: AbortSignal,
  timeoutMs: number = COMMAND_TIMEOUT_MS,
): Promise<GitContainsResult> {
  signal.throwIfAborted();

  const { repoPath, ref, commit } = args;

  if (!isAbsolute(repoPath)) {
    return {
      status: "problem",
      headCommit: null,
      detail: `Repository path must be absolute: ${repoPath}`,
    };
  }

  if (ref.startsWith("-") || /\s/.test(ref) || !GIT_SHA40.test(commit)) {
    return {
      status: "problem",
      headCommit: null,
      detail: `Invalid ref or commit: ${commit}@${ref}`,
    };
  }

  const env = experimental_sanitizeInheritedChildProcessEnv({
    env: process.env,
  });

  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith("GIT_")) delete env[key];
  }

  Object.assign(env, {
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_GRAFT_FILE: devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: devNull,
    GIT_NO_LAZY_FETCH: "1",
  });

  let headCommit: string;

  try {
    const { stdout } = await execFileAsync(
      "git",
      [
        "--no-replace-objects",
        "-C",
        repoPath,
        "rev-parse",
        "--verify",
        `${ref}^{commit}`,
      ],
      { env, signal, timeout: timeoutMs },
    );

    headCommit = stdout.trim().toLowerCase();
  } catch (error) {
    if (signal.aborted) throw error;

    return {
      status: "problem",
      headCommit: null,
      detail: error instanceof Error ? error.message : String(error),
    };
  }

  if (!GIT_SHA40.test(headCommit)) {
    return {
      status: "problem",
      headCommit: null,
      detail: `Could not resolve ${ref} to a commit SHA`,
    };
  }

  if (headCommit === commit) {
    return {
      status: "contained",
      headCommit,
      detail: `${ref} is at ${commit.slice(0, 12)}.`,
    };
  }

  try {
    await execFileAsync(
      "git",
      [
        "--no-replace-objects",
        "-C",
        repoPath,
        "merge-base",
        "--is-ancestor",
        commit,
        headCommit,
      ],
      { env, signal, timeout: timeoutMs },
    );

    return {
      status: "contained",
      headCommit,
      detail: `${commit.slice(0, 12)} is in ${ref} (${headCommit.slice(0, 12)}).`,
    };
  } catch (error) {
    if (signal.aborted) throw error;

    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === 1 &&
      !("killed" in error && error.killed === true)
    ) {
      return {
        status: "pending",
        headCommit,
        detail: `${commit.slice(0, 12)} is not yet in ${ref} (${headCommit.slice(0, 12)}).`,
      };
    }

    return {
      status: "problem",
      headCommit,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

export function capacitySample(
  level: string,
  space: { available: bigint; total: bigint },
) {
  const value = level.trim();

  if (value !== "1" && value !== "2" && value !== "4")
    throw new Error("Unknown macOS memory pressure.");

  const pressure = (
    { "1": "normal", "2": "warning", "4": "critical" } as const
  )[value];

  return {
    pressure,
    availableBytes: Number(space.available),
    totalBytes: Number(space.total),
  };
}

async function macCapacity(path: string, signal: AbortSignal) {
  if (process.platform !== "darwin")
    throw new Error("This capacity check requires macOS.");

  const [{ stdout }, space] = await Promise.all([
    execFileAsync(
      "/usr/sbin/sysctl",
      ["-n", "kern.memorystatus_vm_pressure_level"],
      { signal, timeout: 2000 },
    ),
    volumeSpace(path, signal),
  ]);

  return capacitySample(stdout, space);
}

export default experimental_defineHostEntry({
  contract: waitSourcesHostContract,
  handlers: {
    macCapacity: ({ path }, context) => macCapacity(path, context.signal),
    stat: ({ path }) => statPath(path),
    runCheck: ({ command }, context) => runCommand(command, context.signal),
    gitContains: (input, context) => checkGitContains(input, context.signal),
  },
});
