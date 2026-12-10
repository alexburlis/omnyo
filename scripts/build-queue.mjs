#!/usr/bin/env node

import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { resolveGitCommonCacheDir } from "./lib/build-cache.mjs";

const execFileAsync = promisify(execFile);

const PRIORITY_RANK = {
  release: 0,
  normal: 1,
};

const STALE_OWNER_GRACE_MS = 5000;

const usage = `Usage: node scripts/build-queue.mjs [--label NAME] [--priority release|normal] [--timeout-ms N] [--poll-ms N] [--status] [--json] [--] <command> [args...]

Serializes heavy Omnyo builds, installs, typechecks, and test runs into a single FIFO queue per repository.`;

/**
 * Resolve the shared build queue directory for an Omnyo repository checkout or worktree.
 */
export function resolveBuildQueueDir(startDir = process.cwd()) {
  const override = process.env.OMNYO_BUILD_QUEUE_DIR?.trim();

  if (override) {
    return resolve(override);
  }

  const resolvedStart = resolve(startDir);

  return resolveGitCommonCacheDir(
    resolvedStart,
    "build-queue",
    join(resolvedStart, ".omnyo-build-queue"),
  );
}

async function readProcessStart(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return null;
  }

  try {
    const { stdout } = await execFileAsync(
      "/bin/ps",
      ["-p", String(pid), "-o", "lstart="],
      {
        env: { ...process.env, LC_ALL: "C" },
        encoding: "utf8",
        timeout: 5000,
      },
    );

    const trimmed = stdout.trim();

    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

function isPidRunning(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }

  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

async function isRecordAlive(record) {
  if (
    record === null ||
    typeof record !== "object" ||
    !Number.isInteger(record.pid) ||
    record.pid <= 0
  ) {
    return false;
  }

  if (!isPidRunning(record.pid)) {
    return false;
  }

  if (
    typeof record.processStart === "string" &&
    record.processStart.length > 0
  ) {
    const observedStart = await readProcessStart(record.pid);

    if (observedStart === null) {
      return isPidRunning(record.pid);
    }

    if (observedStart !== record.processStart) {
      return false;
    }
  }

  return true;
}

async function readJsonOrNull(filePath) {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch {
    return null;
  }
}

async function atomicWriteJson(targetPath, data) {
  await mkdir(dirname(targetPath), { recursive: true });
  const tempPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;

  try {
    await writeFile(tempPath, `${JSON.stringify(data, null, 2)}\n`, {
      mode: 0o600,
    });
    await rename(tempPath, targetPath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function inspectLockOwner(queueDir) {
  const lockDir = join(queueDir, "lock");
  const ownerPath = join(queueDir, "owner.json");

  let lockStat;

  try {
    lockStat = await stat(lockDir);
  } catch (error) {
    if (error?.code === "ENOENT") {
      await rm(ownerPath, { force: true }).catch(() => undefined);

      return { locked: false, owner: null };
    }

    throw error;
  }

  const owner = await readJsonOrNull(ownerPath);

  if (!owner) {
    if (Date.now() - lockStat.mtimeMs >= STALE_OWNER_GRACE_MS) {
      await rm(ownerPath, { force: true }).catch(() => undefined);
      await rm(lockDir, { recursive: true, force: true }).catch(
        () => undefined,
      );

      return { locked: false, owner: null };
    }

    return { locked: true, owner: null };
  }

  if (!(await isRecordAlive(owner))) {
    await rm(ownerPath, { force: true }).catch(() => undefined);
    await rm(lockDir, { recursive: true, force: true }).catch(() => undefined);

    return { locked: false, owner: null };
  }

  return { locked: true, owner };
}

async function reapStaleTickets(ticketsDir) {
  let names;

  try {
    names = (await readdir(ticketsDir))
      .filter((name) => name.endsWith(".json"))
      .sort();
  } catch (error) {
    if (error?.code === "ENOENT") {
      return [];
    }

    throw error;
  }

  const liveTickets = [];

  for (const name of names) {
    const filePath = join(ticketsDir, name);
    const record = await readJsonOrNull(filePath);

    if (!record) {
      const info = await stat(filePath).catch(() => null);

      if (info && Date.now() - info.mtimeMs >= STALE_OWNER_GRACE_MS) {
        await rm(filePath, { force: true }).catch(() => undefined);
      }

      continue;
    }

    if (!(await isRecordAlive(record))) {
      await rm(filePath, { force: true }).catch(() => undefined);
      continue;
    }

    liveTickets.push({ name, path: filePath, record });
  }

  return liveTickets;
}

/**
 * Return the live active owner and waiting FIFO queue entries for the Omnyo build queue.
 */
export async function readBuildQueueStatus(options = {}) {
  const cwd = resolve(options.cwd ?? process.cwd());

  const queueDir = options.queueDir
    ? resolve(options.queueDir)
    : resolveBuildQueueDir(cwd);

  if (!existsSync(queueDir)) {
    return { queueDir, owner: null, waiting: [] };
  }

  const lockState = await inspectLockOwner(queueDir);
  const tickets = await reapStaleTickets(join(queueDir, "tickets"));

  const waiting = tickets
    .filter((entry) => entry.record.ticketId !== lockState.owner?.ticketId)
    .map((entry) => entry.record);

  return {
    queueDir,
    owner: lockState.owner,
    waiting,
  };
}

function sleep(ms, signal) {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(new Error("Build queue wait aborted."));

      return;
    }

    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolvePromise();
    }, ms);

    function onAbort() {
      clearTimeout(timer);
      rejectPromise(new Error("Build queue wait aborted."));
    }

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Execute an asynchronous callback strictly serialized behind the Omnyo singular FIFO build queue.
 */
export async function withBuildQueue(options, fn) {
  const opts = typeof options === "function" ? {} : (options ?? {});
  const callback = typeof options === "function" ? options : fn;

  if (typeof callback !== "function") {
    throw new Error("withBuildQueue requires a callback function.");
  }

  if (process.env.OMNYO_BUILD_QUEUE_BYPASS === "1") {
    return callback({
      ticketId: null,
      queueDir: null,
      reentrant: true,
      waitedMs: 0,
    });
  }

  const cwd = resolve(opts.cwd ?? process.cwd());

  const queueDir = opts.queueDir
    ? resolve(opts.queueDir)
    : resolveBuildQueueDir(cwd);

  const label = opts.label || "build-task";
  const priority = opts.priority ?? "normal";

  if (!(priority in PRIORITY_RANK)) {
    throw new Error(`Invalid build queue priority: ${priority}`);
  }

  const timeoutMs = opts.timeoutMs ?? 30 * 60_000;
  const pollMs = opts.pollMs ?? 200;

  const heldTicketId = process.env.OMNYO_BUILD_QUEUE_HELD?.trim();

  if (heldTicketId) {
    const lockState = await inspectLockOwner(queueDir);

    if (
      lockState.locked &&
      lockState.owner?.ticketId === heldTicketId &&
      (await isRecordAlive(lockState.owner))
    ) {
      return callback({
        ticketId: heldTicketId,
        queueDir,
        reentrant: true,
        waitedMs: 0,
      });
    }
  }

  const ticketsDir = join(queueDir, "tickets");
  const lockDir = join(queueDir, "lock");
  const ownerPath = join(queueDir, "owner.json");

  await mkdir(ticketsDir, { recursive: true });

  const rank = PRIORITY_RANK[priority];
  const createdMs = Date.now();
  const ticketId = `${rank}-${String(createdMs).padStart(15, "0")}-${String(process.pid).padStart(7, "0")}-${randomUUID()}`;
  const ticketPath = join(ticketsDir, `${ticketId}.json`);
  const processStart = await readProcessStart(process.pid);

  const record = {
    ticketId,
    pid: process.pid,
    processStart,
    label,
    priority,
    cwd,
    threadId: opts.threadId ?? process.env.OMNYO_THREAD_ID ?? null,
    command: opts.command ?? null,
    createdAt: new Date(createdMs).toISOString(),
  };

  const ticketHandle = await open(ticketPath, "wx", 0o600);

  try {
    await ticketHandle.writeFile(`${JSON.stringify(record, null, 2)}\n`);
  } finally {
    await ticketHandle.close();
  }

  const waitStart = Date.now();
  let announced = false;
  let acquired = false;
  const previousHeld = process.env.OMNYO_BUILD_QUEUE_HELD;

  try {
    while (true) {
      if (opts.signal?.aborted) {
        throw new Error("Build queue wait aborted.");
      }

      const lockState = await inspectLockOwner(queueDir);
      const liveTickets = await reapStaleTickets(ticketsDir);
      const firstTicket = liveTickets[0];

      if (!lockState.locked && firstTicket?.record?.ticketId === ticketId) {
        let createdLock = false;

        try {
          await mkdir(lockDir);
          createdLock = true;
        } catch (error) {
          if (error?.code !== "EEXIST") {
            throw error;
          }
        }

        if (createdLock) {
          try {
            await atomicWriteJson(ownerPath, record);
            acquired = true;
            await rm(ticketPath, { force: true }).catch(() => undefined);
            break;
          } catch (error) {
            await rm(ownerPath, { force: true }).catch(() => undefined);
            await rm(lockDir, { recursive: true, force: true }).catch(
              () => undefined,
            );
            throw error;
          }
        }
      }

      if (Date.now() - waitStart >= timeoutMs) {
        throw new Error(
          `Timed out after ${timeoutMs}ms waiting in Omnyo build queue for "${label}"`,
        );
      }

      if (!announced) {
        announced = true;

        const pos =
          liveTickets.findIndex((entry) => entry.record.ticketId === ticketId) +
          1;

        const ownerDesc = lockState.owner
          ? `"${lockState.owner.label}" pid=${lockState.owner.pid} thread=${lockState.owner.threadId ?? "none"}`
          : "starting job";

        process.stderr.write(
          `[omnyo-build-queue] queued "${label}" (#${pos > 0 ? pos : 1} behind ${ownerDesc})\n`,
        );
      }

      await sleep(pollMs, opts.signal);
    }

    const waitedMs = Date.now() - waitStart;

    if (announced) {
      process.stderr.write(
        `[omnyo-build-queue] acquired "${label}" after ${waitedMs}ms\n`,
      );
    }

    process.env.OMNYO_BUILD_QUEUE_HELD = ticketId;

    return await callback({
      ticketId,
      queueDir,
      reentrant: false,
      waitedMs,
    });
  } finally {
    if (previousHeld === undefined) {
      delete process.env.OMNYO_BUILD_QUEUE_HELD;
    } else {
      process.env.OMNYO_BUILD_QUEUE_HELD = previousHeld;
    }

    await rm(ticketPath, { force: true }).catch(() => undefined);

    if (acquired) {
      const currentOwner = await readJsonOrNull(ownerPath);

      if (!currentOwner || currentOwner.ticketId === ticketId) {
        await rm(ownerPath, { force: true }).catch(() => undefined);
        await rm(lockDir, { recursive: true, force: true }).catch(
          () => undefined,
        );
      }
    }
  }
}

function parseCliArgs(argv) {
  let label = "";
  let priority = "normal";
  let timeoutMs = 30 * 60_000;
  let pollMs = 200;
  let status = false;
  let json = false;
  let help = false;
  let commandArgs = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === "--") {
      commandArgs = argv.slice(i + 1);
      break;
    }

    if (!arg.startsWith("-")) {
      commandArgs = argv.slice(i);
      break;
    }

    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "--status") {
      status = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--label" || arg.startsWith("--label=")) {
      label = arg.includes("=") ? arg.slice("--label=".length) : argv[++i];

      if (!label) {
        throw new Error("--label requires a non-empty value.");
      }
    } else if (arg === "--priority" || arg.startsWith("--priority=")) {
      priority = arg.includes("=")
        ? arg.slice("--priority=".length)
        : argv[++i];

      if (!(priority in PRIORITY_RANK)) {
        throw new Error(
          `--priority must be "release" or "normal", got ${priority}`,
        );
      }
    } else if (arg === "--timeout-ms" || arg.startsWith("--timeout-ms=")) {
      const raw = arg.includes("=")
        ? arg.slice("--timeout-ms=".length)
        : argv[++i];

      timeoutMs = Number(raw);

      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new Error(`Invalid --timeout-ms value: ${raw}`);
      }
    } else if (arg === "--poll-ms" || arg.startsWith("--poll-ms=")) {
      const raw = arg.includes("=")
        ? arg.slice("--poll-ms=".length)
        : argv[++i];

      pollMs = Number(raw);

      if (!Number.isFinite(pollMs) || pollMs < 10) {
        throw new Error(`Invalid --poll-ms value: ${raw}`);
      }
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return {
    label,
    priority,
    timeoutMs,
    pollMs,
    status,
    json,
    help,
    commandArgs,
  };
}

function signalChildTree(child, signal) {
  if (!child?.pid) {
    return;
  }

  try {
    if (process.platform === "win32") {
      spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
      }).on("error", () => undefined);
    } else {
      process.kill(-child.pid, signal);
    }
  } catch (error) {
    if (error?.code !== "ESRCH") {
      throw error;
    }
  }
}

async function runCli() {
  const parsed = parseCliArgs(process.argv.slice(2));

  if (parsed.help) {
    process.stdout.write(`${usage}\n`);

    return;
  }

  if (parsed.status) {
    const state = await readBuildQueueStatus({ cwd: process.cwd() });

    if (parsed.json) {
      process.stdout.write(`${JSON.stringify(state, null, 2)}\n`);
    } else {
      process.stdout.write(`Queue directory: ${state.queueDir}\n`);

      if (state.owner) {
        process.stdout.write(
          `Active: ${state.owner.label} (priority=${state.owner.priority}, pid=${state.owner.pid}, thread=${state.owner.threadId ?? "none"}, since=${state.owner.createdAt})\n`,
        );
      } else {
        process.stdout.write("Active: idle\n");
      }

      if (state.waiting.length === 0) {
        process.stdout.write("Waiting: none\n");
      } else {
        process.stdout.write(`Waiting (${state.waiting.length}):\n`);

        for (const [index, entry] of state.waiting.entries()) {
          process.stdout.write(
            `  ${index + 1}. ${entry.label} (priority=${entry.priority}, pid=${entry.pid}, thread=${entry.threadId ?? "none"})\n`,
          );
        }
      }
    }

    return;
  }

  if (parsed.commandArgs.length === 0) {
    throw new Error(usage);
  }

  const label = parsed.label || parsed.commandArgs.join(" ").slice(0, 80);
  const controller = new AbortController();
  let activeChild = null;
  let receivedSignal = null;

  const onSignal = (signal) => {
    receivedSignal = signal;
    controller.abort();
    signalChildTree(activeChild, signal);
  };

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.once(signal, () => onSignal(signal));
  }

  const exitResult = await withBuildQueue(
    {
      label,
      priority: parsed.priority,
      timeoutMs: parsed.timeoutMs,
      pollMs: parsed.pollMs,
      command: parsed.commandArgs.join(" "),
      cwd: process.cwd(),
      signal: controller.signal,
    },
    () =>
      new Promise((resolvePromise, rejectPromise) => {
        const [executable, ...commandArgs] = parsed.commandArgs;

        const child = spawn(executable, commandArgs, {
          cwd: process.cwd(),
          detached: process.platform !== "win32",
          stdio: "inherit",
        });

        activeChild = child;

        child.once("error", rejectPromise);
        child.once("close", (code, signal) => {
          activeChild = null;
          resolvePromise({ code, signal });
        });
      }),
  );

  if (receivedSignal) {
    process.exitCode =
      receivedSignal === "SIGINT"
        ? 130
        : receivedSignal === "SIGTERM"
          ? 143
          : 129;

    return;
  }

  if (exitResult.signal) {
    process.exitCode = 1;

    return;
  }

  process.exitCode = exitResult.code ?? 0;
}

const isEntrypoint =
  process.argv[1] &&
  (await realpath(resolve(process.argv[1])).catch(() =>
    resolve(process.argv[1]),
  )) ===
    (await realpath(fileURLToPath(import.meta.url)).catch(() =>
      fileURLToPath(import.meta.url),
    ));

if (isEntrypoint) {
  runCli().catch((error) => {
    process.stderr.write(`omnyo-build-queue: ${error.message}\n`);
    process.exitCode = 1;
  });
}
