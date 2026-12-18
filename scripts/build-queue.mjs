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
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { assertBuildStorageAdmission } from "../packages/process-utils/src/storage-admission.mjs";
import {
  resolveGitCommonCacheDir,
  resolveGitDirsSync,
} from "./lib/build-cache.mjs";

import {
  withBuildReservation,
  reserveBuild,
} from "../plugins/storage-retention/src/storage-pressure.mjs";

const execFileAsync = promisify(execFile);

const PRIORITY_RANK = {
  release: 0,
  normal: 1,
};

const STALE_OWNER_GRACE_MS = 5000;

const STALE_CANCEL_MS = 60_000;

const SIGNAL_KILL_ESCALATION_MS = 1500;

const usage = `Usage: node scripts/build-queue.mjs [--build] [--label NAME] [--priority release|normal] [--supersede SCOPE|auto] [--no-supersede] [--no-preempt] [--timeout-ms N] [--poll-ms N] [--status] [--json] [--] <command> [args...]

Serializes heavy Omnyo builds, installs, typechecks, and test runs into a single FIFO queue per repository.
Use --build to apply the local disk reserve to a custom build command.`;

/**
 * Error thrown when a queued or active build job is aborted because a superseding job entered the queue.
 */
export class BuildQueueSupersededError extends Error {
  /**
   * Create a supersession error with optional metadata about the incoming replacement job.
   */
  constructor(message, supersededBy = null) {
    super(message);
    this.name = "BuildQueueSupersededError";
    this.supersededBy = supersededBy;
  }
}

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

/**
 * Resolve an automatic worktree-and-label supersession scope string.
 */
export function resolveAutoSupersedeScope(
  startDir = process.cwd(),
  label = "",
) {
  const resolvedStart = resolve(startDir);
  const dirs = resolveGitDirsSync(resolvedStart);
  const worktreeIdentity = dirs?.gitDir ?? resolvedStart;

  return `${worktreeIdentity}:${label || "build-task"}`;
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

async function reapStaleCancelFiles(cancelDir) {
  let names;

  try {
    names = (await readdir(cancelDir)).filter((name) => name.endsWith(".json"));
  } catch (error) {
    if (error?.code === "ENOENT") {
      return;
    }

    throw error;
  }

  for (const name of names) {
    const filePath = join(cancelDir, name);
    const info = await stat(filePath).catch(() => null);

    if (info && Date.now() - info.mtimeMs >= STALE_CANCEL_MS) {
      await rm(filePath, { force: true }).catch(() => undefined);
    }
  }
}

async function readCancelRequest(queueDir, ticketId) {
  return readJsonOrNull(join(queueDir, "cancel", `${ticketId}.json`));
}

async function requestCancel(
  queueDir,
  targetRecord,
  requestedBy,
  { signalOwner = false } = {},
) {
  if (!(await isRecordAlive(targetRecord))) {
    return false;
  }

  const cancelPath = join(queueDir, "cancel", `${targetRecord.ticketId}.json`);

  await atomicWriteJson(cancelPath, {
    targetTicketId: targetRecord.ticketId,
    targetPid: targetRecord.pid,
    requestedBy: {
      ticketId: requestedBy.ticketId,
      label: requestedBy.label,
      priority: requestedBy.priority,
      scope: requestedBy.scope ?? null,
      pid: requestedBy.pid,
      threadId: requestedBy.threadId ?? null,
    },
    requestedAt: new Date().toISOString(),
  });

  if (signalOwner && (await isRecordAlive(targetRecord))) {
    try {
      process.kill(targetRecord.pid, "SIGTERM");
    } catch (error) {
      if (error?.code !== "ESRCH") {
        throw error;
      }
    }
  }

  return true;
}

function shouldPreemptOwner(incoming, owner) {
  if (!owner || owner.ticketId === incoming.ticketId) {
    return false;
  }

  if (owner.preemptible === false) {
    return false;
  }

  if (incoming.priority === "release" && owner.priority === "normal") {
    return true;
  }

  if (incoming.scope !== null && owner.scope === incoming.scope) {
    return true;
  }

  return false;
}

function isOlderSameScopeTicket(entryRecord, incomingRecord) {
  if (
    !incomingRecord.scope ||
    entryRecord.ticketId === incomingRecord.ticketId ||
    entryRecord.preemptible === false ||
    entryRecord.scope !== incomingRecord.scope
  ) {
    return false;
  }

  const entryCreated = entryRecord.createdAtMs ?? 0;
  const incomingCreated = incomingRecord.createdAtMs ?? 0;

  if (entryCreated !== incomingCreated) {
    return entryCreated < incomingCreated;
  }

  return entryRecord.ticketId < incomingRecord.ticketId;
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

function resolveScopeOption(opts, priority, cwd, label) {
  if (opts.supersedeScope === null) {
    return null;
  }

  if (opts.supersedeScope === "auto") {
    return resolveAutoSupersedeScope(cwd, label);
  }

  if (typeof opts.supersedeScope === "string" && opts.supersedeScope.trim()) {
    return opts.supersedeScope.trim();
  }

  return priority === "release" ? "release" : null;
}

/**
 * Execute an asynchronous callback serialized behind the Omnyo build queue with scoped supersession and release preemption.
 */
export async function withBuildQueue(options, fn) {
  const opts = typeof options === "function" ? {} : (options ?? {});
  const task = typeof options === "function" ? options : fn;

  const claimId = randomUUID();

  const build = Boolean(opts.build);

  const callback = (ticket) =>
    withBuildReservation(
      resolve(opts.cwd ?? process.cwd()),
      opts.vmInstall,
      (trackChild) => {
        opts.signal?.throwIfAborted();

        return task(ticket, trackChild);
      },
      claimId,
      { build },
    );

  if (typeof task !== "function") {
    throw new Error("withBuildQueue requires a callback function.");
  }

  const cwd = resolve(opts.cwd ?? process.cwd());

  if (opts.build) await assertBuildStorageAdmission(cwd);

  if (process.env.OMNYO_BUILD_QUEUE_BYPASS === "1") {
    return callback({
      ticketId: null,
      queueDir: null,
      reentrant: true,
      waitedMs: 0,
    });
  }

  const queueDir = opts.queueDir
    ? resolve(opts.queueDir)
    : resolveBuildQueueDir(cwd);

  const label = opts.label || "build-task";
  const priority = opts.priority ?? "normal";

  if (!(priority in PRIORITY_RANK)) {
    throw new Error(`Invalid build queue priority: ${priority}`);
  }

  const scope = resolveScopeOption(opts, priority, cwd, label);
  const preemptible = opts.preemptible !== false;
  const timeoutMs = opts.timeoutMs ?? 30 * 60_000;
  const pollMs = opts.pollMs ?? 150;

  const heldTicketId = process.env.OMNYO_BUILD_QUEUE_HELD?.trim();

  if (heldTicketId) {
    const lockState = await inspectLockOwner(queueDir);

    if (
      lockState.locked &&
      lockState.owner?.ticketId === heldTicketId &&
      (await isRecordAlive(lockState.owner))
    ) {
      const nested = opts.vmInstall ? callback : task;

      return nested({
        ticketId: heldTicketId,
        queueDir,
        reentrant: true,
        waitedMs: 0,
      });
    }
  }

  const ticketsDir = join(queueDir, "tickets");
  const cancelDir = join(queueDir, "cancel");
  const lockDir = join(queueDir, "lock");
  const ownerPath = join(queueDir, "owner.json");

  await mkdir(ticketsDir, { recursive: true });
  await mkdir(cancelDir, { recursive: true });
  await reapStaleCancelFiles(cancelDir);

  const rank = PRIORITY_RANK[priority];
  const createdMs = Date.now();
  const ticketId = `${rank}-${String(createdMs).padStart(15, "0")}-${String(process.pid).padStart(7, "0")}-${randomUUID()}`;
  const ticketPath = join(ticketsDir, `${ticketId}.json`);
  const cancelPath = join(cancelDir, `${ticketId}.json`);
  const processStart = await readProcessStart(process.pid);

  const record = {
    ticketId,
    pid: process.pid,
    processStart,
    label,
    priority,
    scope,
    preemptible,
    cwd,
    threadId: opts.threadId ?? process.env.OMNYO_THREAD_ID ?? null,
    command: opts.command ?? null,
    createdAtMs: createdMs,
    createdAt: new Date(createdMs).toISOString(),
  };

  if (typeof opts.onTicketCreated === "function") {
    opts.onTicketCreated({ ticketId, queueDir, record });
  }

  const ticketHandle = await open(ticketPath, "wx", 0o600);

  try {
    await ticketHandle.writeFile(`${JSON.stringify(record, null, 2)}\n`);
  } finally {
    await ticketHandle.close();
  }

  const waitStart = Date.now();
  const signaledTickets = new Set();
  let releasePreemption;

  async function reserveBeforeCancel() {
    opts.signal?.throwIfAborted();

    if (!releasePreemption)
      releasePreemption = await reserveBuild(cwd, opts.vmInstall, claimId, {
        build,
      });
    opts.signal?.throwIfAborted();
  }

  let announced = false;
  let acquired = false;
  const previousHeld = process.env.OMNYO_BUILD_QUEUE_HELD;

  try {
    if (scope !== null) {
      const existingTickets = await reapStaleTickets(ticketsDir);

      for (const entry of existingTickets) {
        if (
          !signaledTickets.has(entry.record.ticketId) &&
          isOlderSameScopeTicket(entry.record, record)
        ) {
          await reserveBeforeCancel();
          signaledTickets.add(entry.record.ticketId);
          await requestCancel(queueDir, entry.record, record, {
            signalOwner: false,
          });
        }
      }
    }

    while (true) {
      if (opts.signal?.aborted) {
        throw new Error("Build queue wait aborted.");
      }

      const selfCancel = await readCancelRequest(queueDir, ticketId);

      if (selfCancel) {
        const byLabel = selfCancel.requestedBy?.label ?? "newer job";
        process.stderr.write(
          `[omnyo-build-queue] cancelled queued "${label}": superseded by "${byLabel}"\n`,
        );
        throw new BuildQueueSupersededError(
          `Cancelled queued "${label}": superseded by "${byLabel}"`,
          selfCancel.requestedBy,
        );
      }

      const lockState = await inspectLockOwner(queueDir);

      if (
        lockState.locked &&
        lockState.owner &&
        !signaledTickets.has(lockState.owner.ticketId) &&
        shouldPreemptOwner(record, lockState.owner)
      ) {
        await reserveBeforeCancel();
        signaledTickets.add(lockState.owner.ticketId);
        await requestCancel(queueDir, lockState.owner, record, {
          signalOwner: true,
        });
      }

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

    if (opts.build) await assertBuildStorageAdmission(cwd);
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
    await rm(cancelPath, { force: true }).catch(() => undefined);

    if (acquired) {
      const currentOwner = await readJsonOrNull(ownerPath);

      if (!currentOwner || currentOwner.ticketId === ticketId) {
        await rm(ownerPath, { force: true }).catch(() => undefined);
        await rm(lockDir, { recursive: true, force: true }).catch(
          () => undefined,
        );
      }
    }

    await releasePreemption?.();
  }
}

function isBuildCommand([command, ...args]) {
  const tool = basename(command).replace(/\.(?:cmd|exe)$/iu, "");

  if (tool === "electron-builder") return true;

  if (tool === "xcodebuild")
    return args.includes("archive") || args.includes("build");

  if (!["pnpm", "npm", "yarn", "turbo"].includes(tool)) return false;

  while (["--filter", "-F", "--dir", "-C"].includes(args[0])) args.splice(0, 2);

  if (args[0] === "exec")
    return args.length > 1 && isBuildCommand(args.slice(1));

  if (args[0] === "run") args.shift();

  return /^(?:install|i|(?:desktop:)?build(?::.*)?|package(?::.*)?)$/u.test(
    args[0],
  );
}

function parseCliArgs(argv) {
  let build = false;
  let label = "";
  let priority = "normal";
  let supersedeScope;
  let preemptible = true;
  let timeoutMs = 30 * 60_000;
  let pollMs = 150;
  let status = false;
  let json = false;
  let vmInstall = false;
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
    } else if (arg === "--build") {
      build = true;
    } else if (arg === "--status") {
      status = true;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--no-supersede") {
      supersedeScope = null;
    } else if (arg === "--vm-install") {
      vmInstall = true;
    } else if (arg === "--no-preempt") {
      preemptible = false;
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
    } else if (arg === "--supersede" || arg.startsWith("--supersede=")) {
      const raw = arg.includes("=")
        ? arg.slice("--supersede=".length)
        : argv[++i];

      if (!raw) {
        throw new Error("--supersede requires a non-empty value.");
      }

      supersedeScope = raw;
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
    build,
    label,
    priority,
    supersedeScope,
    preemptible,
    timeoutMs,
    pollMs,
    status,
    json,
    help,
    vmInstall,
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
    process.stdout.write(
      `${usage}\nUse --vm-install to reserve temporary VM installation space under the local pressure policy.\n`,
    );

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
          `Active: ${state.owner.label} (priority=${state.owner.priority}, scope=${state.owner.scope ?? "none"}, preemptible=${state.owner.preemptible !== false}, pid=${state.owner.pid}, thread=${state.owner.threadId ?? "none"}, since=${state.owner.createdAt})\n`,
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
            `  ${index + 1}. ${entry.label} (priority=${entry.priority}, scope=${entry.scope ?? "none"}, pid=${entry.pid}, thread=${entry.threadId ?? "none"})\n`,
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
  const ticketMeta = { ticketId: null, queueDir: null };
  let activeChild = null;
  let receivedSignal = null;
  let escalationTimer = null;

  const onSignal = (signal) => {
    receivedSignal = signal;
    controller.abort();

    if (ticketMeta.ticketId && ticketMeta.queueDir) {
      void readCancelRequest(ticketMeta.queueDir, ticketMeta.ticketId).then(
        (cancel) => {
          if (cancel) {
            process.stderr.write(
              `[omnyo-build-queue] aborted "${label}": superseded by "${cancel.requestedBy?.label ?? "newer job"}"\n`,
            );
          }
        },
      );
    }

    if (activeChild) {
      signalChildTree(activeChild, signal);

      if (!escalationTimer) {
        escalationTimer = setTimeout(() => {
          signalChildTree(activeChild, "SIGKILL");
        }, SIGNAL_KILL_ESCALATION_MS);
        escalationTimer.unref();
      }
    }
  };

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.once(signal, () => onSignal(signal));
  }

  let exitResult;

  try {
    exitResult = await withBuildQueue(
      {
        label,
        build: parsed.build || isBuildCommand(parsed.commandArgs),
        priority: parsed.priority,
        vmInstall: parsed.vmInstall,
        supersedeScope: parsed.supersedeScope,
        preemptible: parsed.preemptible,
        timeoutMs: parsed.timeoutMs,
        pollMs: parsed.pollMs,
        command: parsed.commandArgs.join(" "),
        cwd: process.cwd(),
        signal: controller.signal,
        onTicketCreated: ({ ticketId, queueDir }) => {
          ticketMeta.ticketId = ticketId;
          ticketMeta.queueDir = queueDir;
        },
      },
      async (_, trackChild) => {
        await trackChild?.(0);
        controller.signal.throwIfAborted();

        return new Promise((resolvePromise, rejectPromise) => {
          const [executable, ...commandArgs] = parsed.commandArgs;

          const child = spawn(executable, commandArgs, {
            cwd: process.cwd(),
            detached: process.platform !== "win32",
            stdio: "inherit",
          });

          activeChild = child;

          const tracked = child.pid
            ? trackChild?.(child.pid).then(
                () => null,
                (error) => error,
              )
            : null;

          child.once("error", rejectPromise);
          child.once("close", (code, signal) => {
            if (escalationTimer) {
              clearTimeout(escalationTimer);
              escalationTimer = null;
            }

            activeChild = null;

            if (tracked)
              void tracked.then((error) =>
                error ? rejectPromise(error) : resolvePromise({ code, signal }),
              );
            else resolvePromise({ code, signal });
          });
        });
      },
    );
  } catch (error) {
    if (error instanceof BuildQueueSupersededError) {
      process.exitCode = 143;

      return;
    }

    if (receivedSignal) {
      process.exitCode =
        receivedSignal === "SIGINT"
          ? 130
          : receivedSignal === "SIGTERM"
            ? 143
            : 129;

      return;
    }

    throw error;
  }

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
    process.exitCode =
      exitResult.signal === "SIGINT"
        ? 130
        : exitResult.signal === "SIGTERM"
          ? 143
          : 1;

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
