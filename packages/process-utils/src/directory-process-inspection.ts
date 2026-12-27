import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { windowsDirectoryProcessScript } from "./windows-directory-process-script.js";
import { resolveWorkloadQosLaunch } from "./workload-qos.js";

export type DirectoryProcessInspection =
  | { kind: "idle" }
  | { kind: "busy"; message: string }
  | { kind: "unknown"; message: string };

export interface DirectoryProcessInspectionSession {
  readonly ttlMs: number;
  entries: Array<{ pid: string; normalizedPath: string }> | null;
  capturedAt: number | null;
}

export function createDirectoryProcessInspectionSession(
  ttlMs = 2_000,
): DirectoryProcessInspectionSession {
  return { ttlMs, entries: null, capturedAt: null };
}

export type DirectoryProcessInspector = (
  directory: string,
  signal?: AbortSignal,
  options?: {
    timeoutMs?: number;
    session?: DirectoryProcessInspectionSession;
    allowFile?: boolean;
  },
) => Promise<DirectoryProcessInspection>;

const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

const INSPECTION_TIMEOUT_MS = 5000;

function normalizeLsofPath(candidate: string): string {
  return candidate.endsWith(" (deleted)") ? candidate.slice(0, -10) : candidate;
}

function isInside(directory: string, candidate: string) {
  const normalized = normalizeLsofPath(candidate);

  return (
    normalized === directory || normalized.startsWith(`${directory}${path.sep}`)
  );
}

type ParsedMacLsof =
  | { ok: false; message: string }
  | { ok: true; entries: Array<{ pid: string; normalizedPath: string }> };

function parseMacLsofEntries(output: Buffer): ParsedMacLsof {
  if (
    output.length === 0 ||
    output.length > MAX_OUTPUT_BYTES ||
    !output.subarray(-2).equals(Buffer.from([0, 10]))
  )
    return {
      ok: false,
      message: "The native process table was empty, incomplete or oversized.",
    };
  let pid: string | null = null;
  let descriptor = false;
  let sawName = false;
  const entries: Array<{ pid: string; normalizedPath: string }> = [];

  for (const raw of output.toString("utf8").split("\0")) {
    const field = raw.replace(/^\n/, "");

    if (field === "") continue;

    if (/^p[0-9]+$/.test(field)) {
      pid = field.slice(1);
      descriptor = false;
    } else if (field.startsWith("f") && field.length > 1 && pid !== null) {
      descriptor = true;
    } else if (field.startsWith("n") && pid !== null && descriptor) {
      sawName = true;
      entries.push({ pid, normalizedPath: normalizeLsofPath(field.slice(1)) });
    } else
      return {
        ok: false,
        message: "The native process table contained a malformed field.",
      };
  }

  if (!sawName)
    return {
      ok: false,
      message: "The native process table contained no file names.",
    };

  return { ok: true, entries };
}

function matchProcessEntries(
  entries: ReadonlyArray<{ pid: string; normalizedPath: string }>,
  directory: string,
): DirectoryProcessInspection {
  const names: string[] = [];

  for (const entry of entries) {
    if (isInside(directory, entry.normalizedPath)) names.push(entry.pid);
  }

  return names.length
    ? {
        kind: "busy",
        message: `A current-user process is using this allocation (${[...new Set(names)].join(", ")}).`,
      }
    : { kind: "idle" };
}

export function parseDirectoryLsof(
  output: Buffer,
  directory: string,
): DirectoryProcessInspection {
  const parsed = parseMacLsofEntries(output);

  if (!parsed.ok) return { kind: "unknown", message: parsed.message };

  return matchProcessEntries(parsed.entries, directory);
}

async function inspectMac(
  directory: string,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  session?: DirectoryProcessInspectionSession,
): Promise<DirectoryProcessInspection> {
  if (
    session !== undefined &&
    session.entries !== null &&
    session.capturedAt !== null
  ) {
    const age = Date.now() - session.capturedAt;

    if (age >= 0 && age < session.ttlMs)
      return matchProcessEntries(session.entries, directory);
  }

  const uid = process.getuid?.();

  if (uid === undefined)
    return {
      kind: "unknown",
      message: "The current user identity is unavailable.",
    };

  return new Promise((resolve) => {
    const launch = resolveWorkloadQosLaunch({
      command: "/usr/sbin/lsof",
      args: ["-nP", "-u", String(uid), "-F0pfn"],
    });

    const child = spawn(launch.command, launch.args, {
      stdio: ["ignore", "pipe", "pipe"],
    });

    const output: Buffer[] = [];
    let size = 0;
    let failure: string | null = null;

    const stop = (message: string) => {
      failure = message;
      child.kill();
    };

    const timeout = setTimeout(
      () => stop("Native process inspection timed out."),
      timeoutMs,
    );

    const abort = () => stop("Native process inspection was cancelled.");
    signal?.addEventListener("abort", abort, { once: true });

    if (signal?.aborted) abort();
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;

      if (size > MAX_OUTPUT_BYTES)
        stop("The native process table exceeded its bounded output size.");
      else output.push(chunk);
    });
    // SAFETY: Drain stderr to avoid backpressure; exit status and strict stdout parsing still fail closed.
    child.stderr.resume();
    child.on("error", () => {
      failure = "Native process inspection could not start.";
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);

      if (failure || (code !== 0 && code !== 1))
        resolve({
          kind: "unknown",
          message: failure ?? "Native process inspection failed.",
        });
      else {
        const parsed = parseMacLsofEntries(Buffer.concat(output));

        if (!parsed.ok) {
          resolve({ kind: "unknown", message: parsed.message });
        } else {
          if (session !== undefined) {
            session.entries = parsed.entries;
            session.capturedAt = Date.now();
          }

          resolve(matchProcessEntries(parsed.entries, directory));
        }
      }
    });
  });
}

function vanished(error: unknown) {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ESRCH")
  );
}

function inaccessible(error: unknown) {
  return (
    error instanceof Error &&
    "code" in error &&
    (error.code === "EACCES" || error.code === "EPERM")
  );
}

async function inspectLinux(
  directory: string,
  signal?: AbortSignal,
  session?: DirectoryProcessInspectionSession,
): Promise<DirectoryProcessInspection> {
  if (
    session !== undefined &&
    session.entries !== null &&
    session.capturedAt !== null
  ) {
    const age = Date.now() - session.capturedAt;

    if (age >= 0 && age < session.ttlMs)
      return matchProcessEntries(session.entries, directory);
  }

  const uid = process.getuid?.();

  if (uid === undefined)
    return {
      kind: "unknown",
      message: "The current user identity is unavailable.",
    };
  const started = Date.now();
  let inspected = 0;
  const collected: Array<{ pid: string; normalizedPath: string }> = [];

  try {
    for (const name of await fs.readdir("/proc")) {
      signal?.throwIfAborted();

      if (!/^\d+$/.test(name)) continue;

      if (Date.now() - started > INSPECTION_TIMEOUT_MS || ++inspected > 100000)
        return {
          kind: "unknown",
          message: "Native process inspection exceeded its bound.",
        };
      const processPath = path.join("/proc", name);

      try {
        if ((await fs.stat(processPath)).uid !== uid) continue;
        const targets = [path.join(processPath, "cwd")];

        // SAFETY: Non-dumpable same-uid processes deny /proc/<pid>/fd; skip instead of aborting the scan.
        try {
          for (const fd of await fs.readdir(path.join(processPath, "fd")))
            targets.push(path.join(processPath, "fd", fd));
        } catch (error) {
          if (!vanished(error) && !inaccessible(error)) throw error;
        }

        for (const target of targets) {
          signal?.throwIfAborted();

          if (
            Date.now() - started > INSPECTION_TIMEOUT_MS ||
            ++inspected > 100000
          )
            return {
              kind: "unknown",
              message: "Native process inspection exceeded its bound.",
            };

          try {
            const normalizedPath = normalizeLsofPath(await fs.readlink(target));

            if (session !== undefined) {
              collected.push({ pid: name, normalizedPath });
            } else if (isInside(directory, normalizedPath)) {
              return {
                kind: "busy",
                message: `A current-user process is using this allocation (${name}).`,
              };
            }
          } catch (error) {
            if (!vanished(error) && !inaccessible(error)) throw error;
          }
        }
      } catch (error) {
        if (!vanished(error) && !inaccessible(error)) throw error;
      }
    }

    if (session !== undefined) {
      session.entries = collected;
      session.capturedAt = Date.now();

      return matchProcessEntries(collected, directory);
    }

    return { kind: "idle" };
  } catch {
    return {
      kind: "unknown",
      message:
        "The current-user process table could not be inspected completely.",
    };
  }
}

async function inspectWindows(
  directory: string,
  signal: AbortSignal | undefined,
  allowFile: boolean,
): Promise<DirectoryProcessInspection> {
  return new Promise((resolve) => {
    const launch = resolveWorkloadQosLaunch({
      command: path.join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      ),
      args: [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(
          windowsDirectoryProcessScript(allowFile),
          "utf16le",
        ).toString("base64"),
      ],
    });

    const child = spawn(launch.command, launch.args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    let output = "";
    let failed = false;

    const stop = () => {
      failed = true;
      child.kill();
    };

    const timeout = setTimeout(stop, INSPECTION_TIMEOUT_MS);
    signal?.addEventListener("abort", stop, { once: true });

    if (signal?.aborted) stop();
    child.stdin.on("error", stop);
    child.stdin.end(directory);
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");

      if (output.length > 1024) stop();
    });
    child.stderr.on("data", stop);
    child.on("error", stop);
    child.on("close", (code) => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", stop);
      const result = output.trim();

      if (!failed && code === 0 && result === "idle") resolve({ kind: "idle" });
      else if (!failed && code === 0 && result === "busy")
        resolve({
          kind: "busy",
          message: "A process is using this allocation.",
        });
      else
        resolve({
          kind: "unknown",
          message:
            "Native allocation inspection was incomplete or unavailable.",
        });
    });
  });
}

export const inspectDirectoryProcesses: DirectoryProcessInspector = (
  directory,
  signal,
  options,
) => {
  if (process.platform === "darwin") {
    const timeoutMs =
      options &&
      options.timeoutMs !== undefined &&
      Number.isFinite(options.timeoutMs)
        ? Math.min(Math.max(options.timeoutMs, INSPECTION_TIMEOUT_MS), 30_000)
        : INSPECTION_TIMEOUT_MS;

    return inspectMac(directory, signal, timeoutMs, options?.session);
  }

  if (process.platform === "linux")
    return inspectLinux(directory, signal, options?.session);

  if (process.platform === "win32")
    return inspectWindows(directory, signal, options?.allowFile === true);

  return Promise.resolve({
    kind: "unknown",
    message:
      "Complete native process inspection is unsupported on this platform; physical cleanup is held.",
  });
};
