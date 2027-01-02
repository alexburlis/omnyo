#!/usr/bin/env node

import { execFile } from "node:child_process";
import {
  groupAlive,
  inheritedGroup,
  runQueueCommand,
} from "./lib/queue-command.mjs";
import {
  describeWaiters,
  formatWait,
  knownTaskClass,
  recordOccupancy,
} from "./lib/queue-estimate.mjs";
import {
  recordQueueSample,
  readQueueMetrics,
  formatQueueMetrics,
} from "./lib/queue-metrics.mjs";
import { recordTypecheck, recordWait } from "./lib/typecheck-metrics.mjs";
import { sourceSnapshot } from "./lib/verification-inputs.mjs";
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  watch,
} from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { homedir, hostname } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { assertBuildStorageAdmission } from "../packages/process-utils/src/storage-admission.mjs";
import {
  mapLimit,
  resolveGitCommonCacheDir,
  resolveGitDirsSync,
} from "./lib/build-cache.mjs";

import {
  withBuildReservation,
  reserveBuild,
  checkWorkloadStorage,
} from "../packages/environment-provider-host/src/storage-pressure.mjs";

const execFileAsync = promisify(execFile);

async function checkBuildSpace(cwd) {
  await checkWorkloadStorage(
    { directory: await realpath(cwd) },
    ({ directory }) => assertBuildStorageAdmission(directory),
  );
}

const releaseEntries = new Set(
  [
    "public-mac-release",
    "prepared-release",
    "release-lane",
    "preprepare-release",
    "auto-release",
  ].map((name) =>
    fileURLToPath(new URL("./" + name + ".mjs", import.meta.url)),
  ),
);

function checkPriority(
  priority,
  official = releaseEntries.has(process.argv[1]),
) {
  if (priority === "normal") return;

  if (priority !== "release")
    throw new Error("Invalid build queue priority: " + priority);

  if (!official) {
    throw new Error(
      "Release priority is reserved for official release scripts. Omit --priority for a normal check.",
    );
  }
}

const STALE_OWNER_GRACE_MS = 5000;

const STALE_CANCEL_MS = 60_000;

export function resolveWaitTimeoutMs({ timeoutMs, waitPolicy } = {}) {
  const ms = timeoutMs ?? (waitPolicy === "development" ? 120 : 30) * 60_000;

  if (!Number.isSafeInteger(ms) || ms <= 0)
    throw new Error("Invalid queue wait limit.");

  return ms;
}

const usage = `Usage: node scripts/build-queue.mjs [--build] [--label NAME] [--pr N] [--supersede SCOPE|auto] [--no-supersede] [--no-preempt] [--dev-wait] [--task-class NAME] [--timeout-ms N] [--execution-timeout-ms N] [--deadline-ms EPOCH_MS] [--poll-ms N] [--status] [--json] [--] <command> [args...]

Serializes heavy Omnyo work across linked worktrees or managed copies of one project, rotating between chats.
--dev-wait allows 120 minutes in line for development. Other callers wait 30 minutes.
--pr N links the ticket to pull request N and fails fast (pr_already_closed) if the PR is CLOSED or MERGED before acquiring or while waiting.
--timeout-ms overrides either wait. --execution-timeout-ms starts after admission.
--deadline-ms sets an absolute overall deadline, including the wait.
--task-class records successful occupancy for test, test-full, typecheck, typecheck-full, verification, merge, build, overlays or overlays-native.
Use --build for shell wrappers and custom builds. Use --execution-timeout-ms for direct checks. See docs/build-queue.md.`;

const PR_CHECK_TTL_MS = 60_000;

const PR_CHECK_TIMEOUT_MS = 10_000;

const PR_CACHE_MAX_ENTRIES = 128;

const prStateCache = new Map();

/**
 * Error thrown when a queued or requested job targets a pull request that is already CLOSED or MERGED.
 */
export class BuildQueuePrClosedError extends Error {
  /**
   * Create a closed-PR fast-fail error with the PR number and observed GitHub state.
   */
  constructor(pr, state) {
    super(
      `pr_already_closed: PR #${pr} is ${state}; refusing to wait for or acquire build queue.`,
    );
    this.name = "BuildQueuePrClosedError";
    this.code = "pr_already_closed";
    this.pr = pr;
    this.state = state;
  }
}

/**
 * Parse and validate a pull request number as a positive safe integer.
 */
export function parsePrNumber(value) {
  const text = String(value ?? "").trim();

  if (!/^[1-9]\d*$/u.test(text)) {
    throw new Error(`Invalid --pr value: ${value}`);
  }

  const parsed = Number(text);

  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid --pr value: ${value}`);
  }

  return parsed;
}

function readCachedPrState(key, nowMs, ttlMs) {
  const entry = prStateCache.get(key);

  if (!entry) return null;

  if (nowMs - entry.checkedAt >= ttlMs) {
    prStateCache.delete(key);

    return null;
  }

  prStateCache.delete(key);
  prStateCache.set(key, entry);

  return entry.result;
}

function writeCachedPrState(key, nowMs, result) {
  if (prStateCache.has(key)) prStateCache.delete(key);

  while (prStateCache.size >= PR_CACHE_MAX_ENTRIES) {
    const oldestKey = prStateCache.keys().next().value;

    if (oldestKey === undefined) break;
    prStateCache.delete(oldestKey);
  }

  prStateCache.set(key, { checkedAt: nowMs, result });
}

/**
 * Probe a pull request's GitHub state via `gh pr view <N> --json state` with bounded TTL caching.
 * Degrades gracefully when `gh` is unavailable, offline, or unauthenticated.
 */
export async function defaultPrStateProbe(
  pr,
  { cwd, repo, ttlMs = PR_CHECK_TTL_MS, now = Date.now } = {},
) {
  const cacheKey = `${cwd ?? ""}\0${repo ?? ""}\0${pr}`;
  const cached = readCachedPrState(cacheKey, now(), ttlMs);

  if (cached) return cached;

  const args = ["pr", "view", String(pr), "--json", "state"];

  if (repo) args.splice(3, 0, "--repo", repo);

  let result;

  try {
    const { stdout } = await execFileAsync("gh", args, {
      cwd,
      env: { ...process.env, LC_ALL: "C" },
      encoding: "utf8",
      timeout: PR_CHECK_TIMEOUT_MS,
    });

    const parsed = JSON.parse(stdout.trim());

    const state =
      typeof parsed?.state === "string" ? parsed.state.toUpperCase() : null;

    if (state === "OPEN" || state === "CLOSED" || state === "MERGED") {
      result = { ok: true, state };
    } else {
      result = { ok: false, reason: "unexpected_state" };
    }
  } catch {
    result = { ok: false, reason: "gh_unavailable" };
  }

  writeCachedPrState(cacheKey, now(), result);

  return result;
}

/**
 * Create a per-ticket PR liveness guard modeled as an explicit state machine with TTL caching.
 */
export function createPrGuard({
  pr = null,
  cwd,
  repo,
  probe,
  ttlMs = PR_CHECK_TTL_MS,
  now = Date.now,
} = {}) {
  if (pr === null || pr === undefined) {
    return {
      pr: null,
      async check() {},
      nextDelayMs: () => Infinity,
    };
  }

  const resolvedPr = parsePrNumber(pr);

  const resolvedTtlMs =
    Number.isSafeInteger(ttlMs) && ttlMs > 0 ? ttlMs : PR_CHECK_TTL_MS;

  const useDefault = typeof probe !== "function";

  const runProbe = useDefault
    ? (prNum, context) =>
        defaultPrStateProbe(prNum, {
          ...context,
          repo,
          ttlMs: resolvedTtlMs,
          now,
        })
    : probe;

  let state = { kind: "unchecked" };
  let inFlight = null;

  async function refresh() {
    let result;

    try {
      result = await runProbe(resolvedPr, { cwd, repo });
    } catch {
      result = { ok: false, reason: "probe_error" };
    }

    const checkedAt = now();

    if (
      result?.ok === true &&
      (result.state === "CLOSED" || result.state === "MERGED")
    ) {
      state = { kind: "closed", state: result.state, checkedAt };

      return;
    }

    if (result?.ok === true && result.state === "OPEN") {
      state = { kind: "open", checkedAt };

      return;
    }

    if (state.kind !== "unavailable") {
      process.stderr.write(
        `[omnyo-build-queue] PR #${resolvedPr} state check unavailable (${result?.reason ?? "unknown"}); continuing.\n`,
      );
    }

    state = { kind: "unavailable", checkedAt };
  }

  return {
    pr: resolvedPr,
    nextDelayMs() {
      if (state.kind === "closed") return 0;

      if (state.kind === "unchecked") return 0;

      return Math.max(10, resolvedTtlMs - (now() - state.checkedAt));
    },
    async check() {
      if (state.kind === "closed") {
        throw new BuildQueuePrClosedError(resolvedPr, state.state);
      }

      if (
        (state.kind === "open" || state.kind === "unavailable") &&
        now() - state.checkedAt < resolvedTtlMs
      ) {
        return;
      }

      if (!inFlight) {
        inFlight = refresh().finally(() => {
          inFlight = null;
        });
      }

      await inFlight;

      if (state.kind === "closed") {
        throw new BuildQueuePrClosedError(resolvedPr, state.state);
      }
    },
  };
}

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

function temporaryCopyQueue(gitCommonDir) {
  const project = process.env.OMNYO_PROJECT_ID;
  const thread = process.env.OMNYO_THREAD_ID;
  const storage = process.env.OMNYO_THREAD_STORAGE;
  const copy = dirname(gitCommonDir);
  const key = basename(copy);

  if (
    !project ||
    !thread ||
    !/^[\w-]+$/u.test(project) ||
    !/^[\w-]+$/u.test(thread) ||
    !key.startsWith(thread + "-") ||
    !/^[1-9]\d*$/u.test(key.slice(thread.length + 1))
  )
    return null;

  const data =
    process.env.OMNYO_DATA_DIR?.trim() ||
    (storage &&
    basename(storage) === thread &&
    basename(dirname(storage)) === "thread-storage"
      ? dirname(dirname(storage))
      : null);

  if (!data || !isAbsolute(data) || !existsSync(data)) return null;
  const daemon = realpathSync(data);

  const managed = join(
    daemon,
    "plugins",
    "environment-temporary-copy",
    "host-data",
    "copies",
    key,
    ".git",
  );

  if (
    relative(managed, realpathSync(gitCommonDir)) !== "" ||
    !existsSync(join(gitCommonDir, "shallow")) ||
    !existsSync(join(copy, "package.json"))
  )
    return null;
  const manifest = JSON.parse(readFileSync(join(copy, "package.json"), "utf8"));

  if (manifest.name !== "omnyo" || manifest.private !== true) return null;

  const scope = createHash("sha256")
    .update(JSON.stringify([hostname(), daemon, project]))
    .digest("hex")
    .slice(0, 32);

  return join(homedir(), ".omnyo", "build-queues", scope);
}

function queueLocation(startDir, queueDir) {
  const override = queueDir || process.env.OMNYO_BUILD_QUEUE_DIR?.trim();

  if (override) return { queueDir: resolve(override), queueScope: "override" };
  const dirs = resolveGitDirsSync(startDir);

  if (!dirs)
    return {
      queueDir: resolve(startDir, ".omnyo-build-queue"),
      queueScope: "checkout",
    };
  const shared = temporaryCopyQueue(dirs.gitCommonDir);

  return shared
    ? { queueDir: shared, queueScope: "temporary-copy-project" }
    : {
        queueDir: join(dirs.gitCommonDir, "omnyo-cache", "build-queue"),
        queueScope: "git-common",
      };
}

export function resolveBuildQueueDir(startDir = process.cwd()) {
  return queueLocation(startDir).queueDir;
}

/**
 * Resolve and ensure the shared Electron binary cache directory for this repository.
 */
export function resolveElectronCacheDir(startDir = process.cwd()) {
  const override = process.env.ELECTRON_CACHE?.trim();

  if (override) {
    return resolve(override);
  }

  const resolvedStart = resolve(startDir);

  return resolveGitCommonCacheDir(
    resolvedStart,
    "electron",
    join(resolvedStart, ".omnyo-electron-cache"),
  );
}

function buildQueuedChildEnv(startDir = process.cwd()) {
  const env = { ...process.env };

  if (!env.ELECTRON_CACHE?.trim()) {
    try {
      const electronCacheDir = resolveElectronCacheDir(startDir);
      mkdirSync(electronCacheDir, { recursive: true });
      env.ELECTRON_CACHE = electronCacheDir;
    } catch {}
  }

  return env;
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

async function processListing(args) {
  try {
    const { stdout } = await execFileAsync("/bin/ps", args, {
      env: { ...process.env, LC_ALL: "C" },
      encoding: "utf8",
      timeout: 5000,
    });

    return stdout.trim();
  } catch {
    return "";
  }
}

async function readProcessStart(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;

  return (await processListing(["-p", String(pid), "-o", "lstart="])) || null;
}

async function ticketStarts(tickets) {
  const starts = new Map();
  const pids = new Set();

  for (const { record } of tickets) {
    if (Number.isInteger(record.pid) && record.pid > 0 && record.processStart)
      pids.add(record.pid);
  }

  if (pids.size < 2) return starts;

  const listing = await processListing([
    "-p",
    [...pids].join(","),
    "-o",
    "pid=",
    "-o",
    "lstart=",
  ]);

  for (const row of listing.split("\n")) {
    const match = /^(\d+)\s+(.+)$/u.exec(row.trim());

    if (match) starts.set(Number(match[1]), match[2]);
  }

  return starts;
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

async function isRecordAlive(record, starts) {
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
    if (starts?.get(record.pid) === record.processStart) return true;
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
  } catch (error) {
    if (error?.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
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

async function claimLock(queueDir, lockDir, processStart) {
  const claim = join(lockDir, "claim");
  const nonce = randomUUID();
  const staged = join(queueDir, "claim-" + nonce);
  await mkdir(staged);

  try {
    await writeFile(
      join(staged, nonce),
      JSON.stringify({
        pid: process.pid,
        processStart: processStart ?? (await readProcessStart(process.pid)),
      }),
      { mode: 0o600 },
    );

    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await rename(staged, claim);
        const marker = join(claim, nonce);

        return {
          marker,
          async release() {
            await rm(marker, { force: true });
            await rmdir(claim).catch(() => undefined);
          },
        };
      } catch (error) {
        if (error?.code === "ENOENT") return null;

        if (!["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"].includes(error?.code))
          throw error;

        if (attempt > 0) return null;

        const entries = await readdir(claim).catch((err) => {
          if (err?.code === "ENOENT") return [];
          throw err;
        });

        if (entries.length > 1) return null;

        if (entries.length === 1) {
          const path = join(claim, entries[0]);
          const actor = await readJsonOrNull(path);

          if (!actor || (await isRecordAlive(actor)) || groupAlive(actor.group))
            return null;

          await rm(path, { force: true });
        }

        await rmdir(claim).catch(() => undefined);
      }
    }

    return null;
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}

// INVARIANT: Older queue clients can replace a lock without honoring claims.
async function retireLock(queueDir, lockDir, claim, ticketId) {
  const ownerPath = join(queueDir, "owner.json");
  const retired = join(queueDir, "retired-" + randomUUID());

  try {
    const [marker, owner] = await Promise.all([
      readJsonOrNull(claim.marker),
      readJsonOrNull(ownerPath),
    ]);

    if (marker === null || (owner && owner.ticketId !== ticketId)) {
      if (marker !== null) await claim.release();

      return;
    }

    await rm(ownerPath, { force: true });
    await rename(lockDir, retired);
  } catch (error) {
    await claim.release();
    throw error;
  }

  await rm(retired, { recursive: true, force: true });
}

async function inspectLockOwner(queueDir) {
  const lockDir = join(queueDir, "lock");
  const ownerPath = join(queueDir, "owner.json");

  let lockStat;

  try {
    lockStat = await stat(lockDir);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { locked: false, owner: null };
    }

    throw error;
  }

  const owner = await readJsonOrNull(ownerPath);

  if (
    owner
      ? await isRecordAlive(owner)
      : Date.now() - lockStat.mtimeMs < STALE_OWNER_GRACE_MS
  ) {
    return { locked: true, owner };
  }

  const busy = { locked: true, owner: null };
  const claim = await claimLock(queueDir, lockDir);

  if (!claim) return busy;

  try {
    const [current, observed] = await Promise.all([
      stat(lockDir).catch(() => null),
      readJsonOrNull(ownerPath),
    ]);

    if (
      !current ||
      current.dev !== lockStat.dev ||
      current.ino !== lockStat.ino ||
      observed?.ticketId !== owner?.ticketId ||
      (observed && (await isRecordAlive(observed)))
    ) {
      await claim.release();

      return busy;
    }

    await retireLock(queueDir, lockDir, claim, owner?.ticketId);
  } catch (error) {
    await claim.release();

    if (error?.code === "ENOENT") return busy;
    throw error;
  }

  return { locked: false, owner: null };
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

  async function readTicket(name) {
    const filePath = join(ticketsDir, name);
    const record = await readJsonOrNull(filePath);

    if (record) return { name, path: filePath, record };

    const info = await stat(filePath).catch(() => null);

    if (info && Date.now() - info.mtimeMs >= STALE_OWNER_GRACE_MS) {
      await rm(filePath, { force: true }).catch(() => undefined);
    }

    return null;
  }

  const liveTickets = [];
  const batchSize = 64;

  for (let i = 0; i < names.length; i += batchSize) {
    const tickets = (
      await mapLimit(names.slice(i, i + batchSize), 8, readTicket)
    ).filter(Boolean);

    const starts = await ticketStarts(tickets);

    for (const ticket of tickets) {
      if (!(await isRecordAlive(ticket.record, starts))) {
        await rm(ticket.path, { force: true }).catch(() => undefined);
        continue;
      }

      liveTickets.push(ticket);
    }
  }

  return liveTickets;
}

function turnKey(record) {
  return createHash("sha256")
    .update(record.threadId || record.cwd)
    .digest("hex");
}

export function scheduleTickets(tickets, cursor) {
  const ready = tickets.filter((t) => !t.diskWait);

  if (ready.some((t) => t.replaceable === undefined))
    return { ordered: tickets, next: null };

  const queues = new Map();

  for (const ticket of ready) {
    const key = turnKey(ticket);

    if (!queues.has(key)) queues.set(key, []);
    queues.get(key).push(ticket);
  }

  const pending = Array.isArray(cursor?.pending) ? cursor.pending : [];

  const ring = [...new Set([...pending, ...queues.keys()])].filter(
    (key) => queues.has(key) && key !== cursor?.last,
  );

  if (queues.has(cursor?.last)) ring.push(cursor.last);

  const ordered = [];
  let previousRelease = cursor?.release;
  let next = null;

  while (ring.length) {
    const preferred = previousRelease ? "normal" : "release";

    const index = ring.findIndex(
      (key) => queues.get(key)[0].priority === preferred,
    );

    const [key] = ring.splice(Math.max(0, index), 1);
    const jobs = queues.get(key);
    const head = jobs.shift();
    ordered.push(head);
    previousRelease = head.priority === "release";
    next ??= { pending: [...ring], last: key, release: previousRelease };

    if (jobs.length) ring.push(key);
  }

  return { ordered: ordered.concat(tickets.filter((t) => t.diskWait)), next };
}

async function schedule(queueDir, owner) {
  const [entries, cursor] = await Promise.all([
    reapStaleTickets(join(queueDir, "tickets")),
    readJsonOrNull(join(queueDir, "rotation.json")),
  ]);

  const waiting = entries
    .map((e) => e.record)
    .filter((t) => t.ticketId !== owner?.ticketId);

  const { ordered, next } = scheduleTickets(waiting, cursor);

  const memoryWaiter = ordered[0]?.memoryPressure
    ? entries.find(({ record }) => record === ordered[0])
    : undefined;

  return { ordered, next, memoryWaiter };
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

function isOlderSameScopeTicket(entryRecord, incomingRecord) {
  if (
    !incomingRecord.scope ||
    entryRecord.cwd !== incomingRecord.cwd ||
    entryRecord.ticketId === incomingRecord.ticketId ||
    entryRecord.replaceable !== true ||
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

  const location = queueLocation(cwd, options.queueDir);
  const { queueDir } = location;

  if (!existsSync(queueDir)) {
    return { ...location, owner: null, waiting: [] };
  }

  const lockState = await inspectLockOwner(queueDir);
  const { ordered: waiting } = await schedule(queueDir, lockState.owner);

  return {
    ...location,
    owner: lockState.owner,
    waiting: await describeWaiters(queueDir, lockState, waiting),
  };
}

function watchQueue(queueDir, cancelDir, ticketId) {
  const handles = [];
  let pending = false;
  let wake;

  function changed() {
    pending = true;
    wake?.();
  }

  function close() {
    for (const handle of handles.splice(0)) handle.close();
  }

  try {
    for (const [dir, target] of [
      [queueDir, "lock"],
      [join(queueDir, "tickets"), null],
      [cancelDir, ticketId + ".json"],
    ]) {
      const handle = watch(dir, { persistent: false }, (_, name) => {
        if (!target || !name || name === target) changed();
      });

      handles.push(handle);
      handle.on("error", () => {
        close();
        changed();
      });
    }
  } catch {
    close();
  }

  return {
    close,
    wait(ms, signal) {
      return new Promise((resolveWait, rejectWait) => {
        const timer = setTimeout(
          finish,
          handles.length ? ms : Math.min(ms, 150),
        );

        function finish() {
          clearTimeout(timer);
          signal?.removeEventListener("abort", finish);
          wake = undefined;
          const notified = pending || !handles.length;
          pending = false;

          if (signal?.aborted)
            rejectWait(new Error("Build queue wait aborted."));
          else resolveWait(notified);
        }

        wake = finish;
        signal?.addEventListener("abort", finish, { once: true });

        if (pending || signal?.aborted) finish();
      });
    },
  };
}

function resolveScopeOption(opts, cwd, label) {
  if (opts.supersedeScope === null) {
    return null;
  }

  if (opts.supersedeScope === "auto") {
    return resolveAutoSupersedeScope(cwd, label);
  }

  if (typeof opts.supersedeScope === "string" && opts.supersedeScope.trim()) {
    return opts.supersedeScope.trim();
  }

  return null;
}

/**
 * Execute an asynchronous callback serialized behind the Omnyo build queue with opt-in replacement of obsolete work.
 */
export async function withBuildQueue(options, fn) {
  const opts = typeof options === "function" ? {} : (options ?? {});
  const task = typeof options === "function" ? options : fn;

  if (opts.signal || !opts.taskClass) return runTicket(opts, task);
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];

  for (const signal of signals) process.on(signal, cancel);

  try {
    return await runTicket({ ...opts, signal: controller.signal }, task);
  } finally {
    for (const signal of signals) process.off(signal, cancel);
  }
}

function pressureStatus(ticket) {
  if (ticket.diskWait) {
    const { retryAt } = ticket.diskWait;

    return retryAt === null
      ? ", waiting for disk space"
      : ", waiting for disk space, next check at " +
          new Date(retryAt).toISOString();
  }

  return ticket.memoryPressure
    ? ", waiting for normal macOS memory pressure (" +
        ticket.memoryPressure +
        ")"
    : "";
}

async function runTicket(opts, task) {
  const priority = opts.priority ?? "normal";
  checkPriority(priority);
  const claimId = randomUUID();

  const build = Boolean(opts.build);

  const releasePromotion =
    opts.releasePromotion === true &&
    opts.priority === "release" &&
    opts.label === "public:mac-release" &&
    opts.preemptible === false &&
    !build &&
    !opts.vmInstall;

  const cwd = resolve(opts.cwd ?? process.cwd());

  const pr =
    opts.pr === undefined || opts.pr === null ? null : parsePrNumber(opts.pr);

  const prGuard = createPrGuard({
    pr,
    cwd,
    repo: opts.prRepo,
    probe: opts.prProbe,
    ttlMs: opts.prProbeTtlMs,
  });

  const timeoutMs = resolveWaitTimeoutMs(opts);

  const snapshot =
    opts.waitPolicy === "development"
      ? opts.inputSnapshot || sourceSnapshot(cwd)
      : null;

  if (opts.deadlineMs !== undefined && !Number.isSafeInteger(opts.deadlineMs))
    throw new Error("Invalid overall deadline.");

  function budget(requested) {
    if (opts.deadlineMs === undefined) return requested;
    const remaining = opts.deadlineMs - Date.now();

    if (remaining <= 0 || requested > remaining)
      throw new Error("Overall deadline leaves insufficient execution time.");

    return requested;
  }

  function validateSnapshot() {
    if (snapshot && sourceSnapshot(cwd) !== snapshot)
      throw new Error(
        "Source changed while queued. Resubmit with current inputs.",
      );
  }

  async function callback(ticket, claim, group) {
    async function run(trackChild) {
      if (!ticket.reentrant) {
        await checkWaiting();
        state = { ...state, phase: "running" };
        changes.close();
        await rm(ticketPath, { force: true });
        process.env.OMNYO_BUILD_QUEUE_HELD = ticketId;

        if (announced || memoryRetries || diskRetries)
          process.stderr.write(
            `[omnyo-build-queue] acquired "${label}" after ${ticket.waitedMs}ms\n`,
          );
      }

      opts.signal?.throwIfAborted();
      budget(opts.executionTimeoutMs);

      validateSnapshot();

      if (!ticket.reentrant && state.next)
        await atomicWriteJson(join(queueDir, "rotation.json"), state.next);

      async function register(pid) {
        if (claim && process.platform !== "win32") {
          const marker = await readJsonOrNull(claim.marker);

          if (marker?.pid !== process.pid)
            throw new Error("Lost queue claim before start.");
          await atomicWriteJson(claim.marker, { ...marker, group: pid });
        }

        await trackChild?.(pid);
      }

      async function execute(command, args, options = {}) {
        opts.signal?.throwIfAborted();

        if (
          ticket.ticketId &&
          (await readCancelRequest(ticket.queueDir, ticket.ticketId))
        )
          throw new BuildQueueSupersededError("Cancelled before execution.");
        const timeout = options.timeoutMs ?? opts.executionTimeoutMs;
        await trackChild?.(0);

        return runQueueCommand(command, args, {
          cwd,
          ...options,
          timeoutMs: budget(timeout),
          deadlineMs: opts.deadlineMs,
          signal: opts.signal,
          group,
          register,
        });
      }

      let worker = { phase: "ready" };

      function runCommand(...args) {
        if (worker.phase !== "ready")
          throw new Error(
            "Queue ticket is " +
              worker.phase +
              ". Await each command before starting another.",
          );

        const done = execute(...args).finally(() => {
          if (worker.phase === "busy") worker = { phase: "ready" };
        });

        worker = { phase: "busy", done };

        return done;
      }

      try {
        const result = await task(
          { ...ticket, runCommand, verifiedSnapshot: snapshot },
          trackChild,
        );

        if (worker.phase === "busy")
          throw new Error(
            "Queue callback returned before its command completed.",
          );

        return result;
      } finally {
        const pending = worker.done;
        worker = { phase: "closed" };

        if (pending) await pending;
      }
    }

    if (ticket.reentrant && build) await checkBuildSpace(cwd);

    if (ticket.reentrant && ticket.ticketId && !opts.vmInstall) return run();

    return withBuildReservation(cwd, opts.vmInstall, run, claimId, {
      build,
      releasePromotion,
    });
  }

  if (typeof task !== "function") {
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

  const { queueDir, queueScope } = queueLocation(cwd, opts.queueDir);

  const label = opts.label || "build-task";

  const scope =
    priority === "normal" ? resolveScopeOption(opts, cwd, label) : null;

  const taskClass = knownTaskClass(opts.taskClass);
  const pollMs = opts.pollMs ?? 1500;

  const heldTicketId = process.env.OMNYO_BUILD_QUEUE_HELD?.trim();

  if (heldTicketId) {
    const lockState = await inspectLockOwner(queueDir);

    if (
      lockState.locked &&
      lockState.owner?.ticketId === heldTicketId &&
      (await isRecordAlive(lockState.owner))
    ) {
      const marker = lockState.owner.claimId
        ? await readJsonOrNull(
            join(queueDir, "lock", "claim", basename(lockState.owner.claimId)),
          )
        : null;

      if (lockState.owner.claimId && marker?.pid !== lockState.owner.pid)
        throw new Error("Cannot verify nested build queue claim.");
      const group = await inheritedGroup(marker);

      return callback(
        {
          ticketId: heldTicketId,
          queueDir,
          reentrant: true,
          waitedMs: 0,
        },
        null,
        group,
      );
    }
  }

  const ticketsDir = join(queueDir, "tickets");
  const cancelDir = join(queueDir, "cancel");
  const lockDir = join(queueDir, "lock");
  const ownerPath = join(queueDir, "owner.json");

  if (pr !== null) {
    await prGuard.check();
  }

  await Promise.all([
    mkdir(ticketsDir, { recursive: true }),
    mkdir(cancelDir, { recursive: true }),
  ]);
  await reapStaleCancelFiles(cancelDir);

  const createdMs = Date.now();
  const ticketId = `1-${String(createdMs).padStart(15, "0")}-${String(process.pid).padStart(7, "0")}-${randomUUID()}`;
  const ticketPath = join(ticketsDir, `${ticketId}.json`);

  const diskPath = join(ticketsDir, `disk-${ticketId}.json`);
  const cancelPath = join(cancelDir, `${ticketId}.json`);
  const processStart = await readProcessStart(process.pid);

  const waitStart = createdMs;

  const waitLimit = Math.min(
    timeoutMs,
    (opts.deadlineMs ?? Infinity) - waitStart - (opts.executionTimeoutMs ?? 0),
  );

  budget(opts.executionTimeoutMs);

  const record = {
    ticketId,
    taskClass,
    timeoutMs: waitLimit,
    pid: process.pid,
    processStart,
    label,
    ...(pr !== null ? { pr } : {}),
    priority,
    scope,

    preemptible: false,
    replaceable: Boolean(scope) && opts.preemptible !== false,
    cwd,
    threadId: opts.threadId ?? process.env.OMNYO_THREAD_ID ?? null,
    command:
      queueScope === "temporary-copy-project" ? null : (opts.command ?? null),
    createdAtMs: createdMs,
    createdAt: new Date(createdMs).toISOString(),
  };

  if (typeof opts.onTicketCreated === "function") {
    opts.onTicketCreated({ ticketId, queueDir, record });
  }

  await atomicWriteJson(ticketPath, record);

  const signaledTickets = new Set();
  let replacementReservation;

  async function checkWaiting() {
    const cancel = await readCancelRequest(queueDir, ticketId);

    if (cancel) {
      const by = cancel.requestedBy?.label ?? "newer job";

      const message =
        'cancelled queued "' + label + '": superseded by "' + by + '"';

      process.stderr.write("[omnyo-build-queue] " + message + "\n");
      throw new BuildQueueSupersededError(message, cancel.requestedBy);
    }

    if (opts.signal?.aborted) throw new Error("Build queue wait aborted.");

    await prGuard.check();

    if (Date.now() - waitStart >= waitLimit) {
      const error = new Error(
        "Timed out after " +
          waitLimit +
          'ms waiting in Omnyo build queue for "' +
          label +
          '"' +
          pressureStatus(record),
      );

      if (record.diskWait) error.code = "STORAGE_PRESSURE";
      throw error;
    }
  }

  const memoryDelays = [2000, 5000, 10000, 20000, 30000, 45000];
  let memoryRetries = 0;
  let diskRetries = 0;

  async function waitUntil(until) {
    for (;;) {
      await checkWaiting();
      const remaining = Math.min(waitStart + waitLimit, until) - Date.now();

      if (remaining <= 0) return checkWaiting();
      await changes.wait(remaining, opts.signal);
    }
  }

  async function waitForPressure(error) {
    if (priority !== "normal") throw error;

    if (error?.code === "STORAGE_PRESSURE") {
      delete record.memoryPressure;
      const next = Date.now() + 60_000;
      const retryAt = next < waitStart + waitLimit ? next : null;
      record.diskWait = { retryAt };
      await atomicWriteJson(ticketPath, record);
      await rename(ticketPath, diskPath);

      const notice =
        retryAt === null
          ? "deadline before next disk retry"
          : "disk retry " + (diskRetries + 1);

      process.stderr.write(
        "[omnyo-build-queue] " +
          notice +
          pressureStatus(record) +
          ". " +
          error.message +
          "\n",
      );
      await waitUntil(next);
      diskRetries++;
      delete record.diskWait;
      await atomicWriteJson(diskPath, record);
      await rename(diskPath, ticketPath);

      return;
    }

    const delay = memoryDelays[memoryRetries];

    if (error?.code !== "MEMORY_PRESSURE" || !delay) throw error;
    memoryRetries++;

    if (record.memoryPressure !== error.severity) {
      record.memoryPressure = error.severity;
      await atomicWriteJson(ticketPath, record);
    }

    process.stderr.write(
      `[omnyo-build-queue] memory retry ${memoryRetries}/${memoryDelays.length} before launch, retaining ticket${pressureStatus(record)}\n`,
    );
    await waitUntil(Date.now() + delay);
  }

  async function checkAdmission({ reserve = false } = {}) {
    if (replacementReservation) return checkWaiting();

    for (;;) {
      await checkWaiting();

      try {
        if (build) await checkBuildSpace(cwd);

        if (reserve)
          replacementReservation = await reserveBuild(
            cwd,
            opts.vmInstall,
            claimId,
            {
              build,
              releasePromotion,
            },
          );
        await checkWaiting();

        if (record.memoryPressure) {
          delete record.memoryPressure;
          await atomicWriteJson(ticketPath, record);
        }

        return;
      } catch (error) {
        await waitForPressure(error);
      }
    }
  }

  let nextSnapshotCheck = waitStart + 15_000;
  let announced = false;
  let noticeKey;

  const readQueueRevision = async (owner) =>
    owner?.ticketId + ":" + (await stat(ticketsDir)).mtimeMs;

  let queueRevision;
  let state = { phase: "waiting" };
  let outcome = "failed";
  let finishedAt;
  const previousHeld = process.env.OMNYO_BUILD_QUEUE_HELD;
  const changes = watchQueue(queueDir, cancelDir, ticketId);

  try {
    if (build) await checkAdmission();

    if (scope !== null) {
      const existingTickets = await reapStaleTickets(ticketsDir);

      for (const entry of existingTickets) {
        if (
          !signaledTickets.has(entry.record.ticketId) &&
          isOlderSameScopeTicket(entry.record, record)
        ) {
          await checkAdmission({ reserve: true });

          await requestCancel(queueDir, entry.record, record, {
            signalOwner: false,
          });
        }
      }
    }

    while (state.phase === "waiting") {
      await checkWaiting();
      const lockState = await inspectLockOwner(queueDir);

      if (
        lockState.locked &&
        priority === "normal" &&
        snapshot &&
        Date.now() >= nextSnapshotCheck
      ) {
        validateSnapshot();
        nextSnapshotCheck = Date.now() + 30_000;
      }

      if (
        lockState.locked &&
        lockState.owner &&
        !signaledTickets.has(lockState.owner.ticketId) &&
        isOlderSameScopeTicket(lockState.owner, record)
      ) {
        await checkAdmission({ reserve: true });

        if (
          await requestCancel(queueDir, lockState.owner, record, {
            signalOwner: true,
          })
        )
          signaledTickets.add(lockState.owner.ticketId);
      }

      const turn =
        lockState.locked && announced
          ? null
          : await schedule(queueDir, lockState.owner);

      if (!lockState.locked && turn.ordered[0]?.ticketId === ticketId) {
        await checkWaiting();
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
          const claim = await claimLock(queueDir, lockDir, processStart);

          if (claim) {
            try {
              const owner = await readJsonOrNull(ownerPath);

              if (owner && (await isRecordAlive(owner))) continue;

              state = { phase: "claiming", claim };
              delete record.memoryPressure;
              await checkWaiting();
              const acquiredAtMs = Date.now();
              const admittedAt = performance.now();
              await atomicWriteJson(ownerPath, {
                ...record,
                claimId: basename(claim.marker),
                acquiredAt: new Date(acquiredAtMs).toISOString(),
                waitedMs: acquiredAtMs - waitStart,
              });
              await checkWaiting();
              state = {
                phase: "admitted",
                claim,
                acquiredAtMs,
                admittedAt,
                next: turn.next,
              };
            } finally {
              if (state.phase === "waiting") await claim.release();
            }
          }
        }
      }

      if (state.phase === "admitted") {
        if ((await readJsonOrNull(ownerPath))?.ticketId !== ticketId)
          throw new Error("Queue ownership changed at admission.");

        try {
          if (build) await checkBuildSpace(cwd);

          const result = await callback(
            {
              ticketId,
              queueDir,
              reentrant: false,
              waitedMs: state.acquiredAtMs - waitStart,
              admittedAt: state.admittedAt,
            },
            state.claim,
          );

          opts.signal?.throwIfAborted();

          if (!result?.signal && (result?.code ?? 0) === 0 && result !== false)
            outcome = "completed";

          return result;
        } catch (error) {
          if (state.phase !== "admitted") throw error;
          await retireLock(queueDir, lockDir, state.claim, ticketId);
          state = { phase: "waiting" };
          await replacementReservation?.();
          replacementReservation = undefined;
          await waitForPressure(error);
          continue;
        }
      }

      await checkWaiting();

      const revision = await readQueueRevision(lockState.owner);

      if (revision !== queueRevision) {
        queueRevision = revision;

        const { ordered: waiting } =
          turn ?? (await schedule(queueDir, lockState.owner));

        announced = true;

        const index = waiting.findIndex((entry) => entry.ticketId === ticketId);

        const key = [
          lockState.owner?.ticketId,
          ...waiting.slice(0, index).map((e) => e.ticketId),
        ].join("/");

        if (index >= 0 && key !== noticeKey) {
          noticeKey = key;

          const row = (await describeWaiters(queueDir, lockState, waiting))[
            index
          ];

          const owner = lockState.owner;

          const behind = owner
            ? '"' +
              owner.label +
              '" pid=' +
              owner.pid +
              " thread=" +
              (owner.threadId ?? "none")
            : "starting job";

          process.stderr.write(
            '[omnyo-build-queue] queued "' +
              label +
              '" (#' +
              row.position +
              " behind " +
              behind +
              ", " +
              formatWait(row) +
              ")\n",
          );
        }
      }

      const blocker = lockState.locked
        ? lockState.owner
        : turn.memoryWaiter?.record;

      const delay = lockState.locked || blocker ? pollMs : 150;

      // INVARIANT: Reuse an observation only to keep waiting, never for admission.

      const refreshAt = performance.now() + 15_000;

      for (;;) {
        const remaining = waitLimit - (Date.now() - waitStart);

        const notified = await changes.wait(
          Math.min(delay, remaining, prGuard.nextDelayMs()),
          opts.signal,
        );

        if (notified || !blocker || performance.now() >= refreshAt) break;
        await checkWaiting();

        if (!isPidRunning(blocker.pid)) break;
        const path = lockState.locked ? ownerPath : turn.memoryWaiter.path;
        const current = await readJsonOrNull(path);

        if (
          current?.ticketId !== blocker.ticketId ||
          current?.pid !== blocker.pid ||
          current?.processStart !== blocker.processStart ||
          current?.memoryPressure !== blocker.memoryPressure ||
          existsSync(lockDir) !== lockState.locked ||
          (await readQueueRevision(lockState.owner)) !== queueRevision
        )
          break;
      }
    }
  } catch (error) {
    if (
      opts.signal?.aborted ||
      error instanceof BuildQueueSupersededError ||
      error instanceof BuildQueuePrClosedError
    )
      outcome = "cancelled";
    else if (error.timedOut) outcome = "execution-timeout";
    else if (state.phase !== "running" && Date.now() - waitStart >= waitLimit)
      outcome = "wait-timeout";
    throw error;
  } finally {
    finishedAt = Date.now();
    state = { ...state, phase: "cleaning" };
    changes.close();

    if (previousHeld === undefined) {
      delete process.env.OMNYO_BUILD_QUEUE_HELD;
    } else {
      process.env.OMNYO_BUILD_QUEUE_HELD = previousHeld;
    }

    await Promise.all(
      [ticketPath, diskPath, cancelPath].map((path) =>
        rm(path, { force: true }).catch(() => undefined),
      ),
    );

    try {
      await replacementReservation?.();

      if (outcome === "completed" && state.acquiredAtMs)
        await recordOccupancy(queueDir, taskClass, state.acquiredAtMs);
    } finally {
      if (state.claim)
        await retireLock(queueDir, lockDir, state.claim, ticketId);
    }

    state = {
      phase: "terminal",
      outcome,
      waitMs: (state.acquiredAtMs ?? finishedAt) - waitStart,
      executionMs: finishedAt - (state.acquiredAtMs ?? finishedAt),
      cleanupMs: Date.now() - finishedAt,
      memoryRetries,
      diskRetries,
    };

    recordWait(
      queueDir,
      finishedAt - state.executionMs,
      state.waitMs,
      state.executionMs > 0,
    );

    if (taskClass === "typecheck-full" && state.executionMs > 0) {
      const workers = opts.command?.match(
        /(?:^| )--concurrency=(\d+)(?: |$)/u,
      )?.[1];

      recordTypecheck(queueDir, cwd, {
        end: finishedAt,
        elapsedMs: state.executionMs,
        mode: "typecheck-full",
        workers: workers ? Number(workers) : null,
        packages: null,
        overlays: false,
        cache: null,
        outcome: outcome === "completed" ? "passed" : outcome,
      });
    }

    await recordQueueSample(queueDir, state, finishedAt);

    if (
      taskClass ||
      opts.waitPolicy === "development" ||
      memoryRetries ||
      diskRetries ||
      record.diskWait
    )
      process.stderr.write(
        "[omnyo-build-queue] " + JSON.stringify(state) + "\n",
      );
  }
}

function ambiguousCommand() {
  throw new Error(
    "Cannot determine storage needs. Run the command directly or use --build for the entire wrapper.",
  );
}

function wrappedArgs(tool, args) {
  const env = tool === "env";
  let i = 0;

  while (args[i]?.startsWith("-")) {
    const flag = args[i++];

    if (flag === "--") break;

    if (env) {
      if (
        ["-i", "--ignore-environment", "-"].includes(flag) ||
        /^--unset=.+/u.test(flag)
      )
        continue;

      if (["-u", "--unset"].includes(flag) && args[i++]) continue;
    } else {
      if (
        ["--foreground", "--preserve-status", "--verbose", "-v"].includes(
          flag,
        ) ||
        /^(?:--(?:signal|kill-after)=|-[ks]).+/u.test(flag)
      )
        continue;

      if (["-k", "--kill-after", "-s", "--signal"].includes(flag) && args[i++])
        continue;
    }

    ambiguousCommand();
  }

  if (env) {
    while (/^[A-Za-z_][A-Za-z_0-9]*=/u.test(args[i])) i++;
  } else if (!/^(?:\d+(?:\.\d*)?|\.\d+)[smhd]?$/u.test(args[i++]))
    ambiguousCommand();

  if (!args[i] || args[i].startsWith("-")) ambiguousCommand();

  return args.slice(i);
}

function buildTool(command, args) {
  const tool = basename(command)
    .replace(/\.(?:cmd|exe)$/iu, "")
    .toLowerCase();

  if (tool !== "node" || !/^pnpm\.c?js$/iu.test(basename(args[0] ?? "")))
    return tool;
  args.shift();

  return "pnpm";
}

function isBuildCommand([command, ...args]) {
  const tool = buildTool(command, args);

  if (["timeout", "gtimeout", "env"].includes(tool))
    return isBuildCommand(wrappedArgs(tool, args));

  if (
    [
      "sh",
      "bash",
      "zsh",
      "dash",
      "ksh",
      "fish",
      "cmd",
      "powershell",
      "pwsh",
    ].includes(tool)
  )
    ambiguousCommand();

  if (tool === "electron-builder") return true;

  if (tool === "xcodebuild")
    return args.includes("archive") || args.includes("build");

  if (!["pnpm", "npm", "yarn", "turbo"].includes(tool)) return false;

  while (args[0]?.startsWith("-")) {
    const flag = args.shift();

    if (flag === "--") break;

    if (
      ["--filter", "-F", "--dir", "-C", "--prefix", "--workspace"].includes(
        flag,
      ) ||
      (flag === "-w" && tool === "npm")
    )
      args.shift();
    else if (
      !flag.includes("=") &&
      !/^(?:-[wsr]|--(?:workspace-root|offline|frozen-lockfile|silent|recursive|prod|ignore-scripts))$/u.test(
        flag,
      )
    )
      ambiguousCommand();
  }

  if (args[0] === "exec") {
    args.shift();

    if (args[0] === "--") args.shift();

    if (args[0]?.startsWith("-")) ambiguousCommand();

    return args.length > 0 && isBuildCommand(args);
  }

  if (args[0] === "run") args.shift();

  return /^(?:install|i|ci|(?:desktop:)?build(?::.*)?|package(?::.*)?)$/u.test(
    args[0],
  );
}

export async function preflightWindowsInstall(
  [command, ...args],
  cwd,
  env,
  probe = execFileAsync,
  signal,
) {
  if (
    buildTool(command, args) !== "pnpm" ||
    !["install", "i"].includes(args.shift()) ||
    !args.includes("--frozen-lockfile") ||
    !args.every((arg) =>
      ["--frozen-lockfile", "--prefer-offline", "--offline"].includes(arg),
    ) ||
    env.npm_config_ignore_scripts === "true" ||
    !existsSync(join(cwd, "package.json"))
  )
    return null;

  const manifest = JSON.parse(
    await readFile(join(cwd, "package.json"), "utf8"),
  );

  if (
    manifest.name !== "omnyo" ||
    !/^pnpm@10\.34\.5(?:\+|$)/u.test(manifest.packageManager)
  )
    return null;

  const source = env.npm_config_build_from_source === "true";
  const configured = env.npm_config_node_gyp;

  if (configured) {
    if (
      isAbsolute(configured) &&
      statSync(configured, { throwIfNoEntry: false })?.isFile()
    )
      return null;

    const message =
      "For native builds, npm_config_node_gyp must point to an existing absolute node-gyp.js path.";

    if (source) throw new Error(message);

    return message;
  }

  const base = env["ProgramFiles(x86)"] || env.ProgramFiles;

  const unknown =
    "Could not verify Visual Studio C++ tools with vswhere. Native builds may require a compatible npm_config_node_gyp.";

  if (!base || !isAbsolute(base)) return unknown;
  let versions;

  try {
    const { stdout } = await probe(
      join(base, "Microsoft Visual Studio", "Installer", "vswhere.exe"),
      [
        "-products",
        "*",
        "-requires",
        "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
        "-property",
        "installationVersion",
      ],
      { timeout: 2500, windowsHide: true, signal },
    );

    versions = stdout.trim().split(/\s+/u);
  } catch {
    signal?.throwIfAborted();

    return unknown;
  }

  if (!versions.every((version) => /^\d+\.\d+(?:\.\d+)*$/u.test(version)))
    return unknown;

  if (!versions.every((version) => Number.parseInt(version, 10) >= 18))
    return null;

  const message =
    "Building better-sqlite3 from source may fail. Only Visual Studio 18 or newer was detected. pnpm 10.34.5 bundles node-gyp 11.5.0. Set npm_config_node_gyp to an absolute, compatible node-gyp.js path.";

  if (source) throw new Error(message);

  return message;
}

function parseCliArgs(argv) {
  let build = false;
  let label = "";
  let pr = null;
  let priority = "normal";
  let supersedeScope;
  let preemptible = true;
  let timeoutMs;
  let waitPolicy;
  let executionTimeoutMs;
  let deadlineMs;
  let taskClass;
  let pollMs = 1500;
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
    } else if (arg === "--dev-wait") {
      waitPolicy = "development";
    } else if (arg === "--task-class" || arg.startsWith("--task-class=")) {
      taskClass = knownTaskClass(
        arg.includes("=") ? arg.split("=")[1] : argv[++i],
      );

      if (!taskClass) throw new Error("Unknown --task-class.");
    } else if (/^--(?:execution-timeout|deadline)-ms(?:=|$)/u.test(arg)) {
      const ms = Number(arg.includes("=") ? arg.split("=")[1] : argv[++i]);

      if (
        !Number.isSafeInteger(ms) ||
        ms <= 0 ||
        (arg.startsWith("--execution-") && ms > 2147483647)
      )
        throw new Error("Invalid execution time limit.");

      if (arg.startsWith("--deadline")) deadlineMs = ms;
      else executionTimeoutMs = ms;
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
    } else if (arg === "--pr" || arg.startsWith("--pr=")) {
      const raw = arg.includes("=") ? arg.slice("--pr=".length) : argv[++i];
      pr = parsePrNumber(raw);
    } else if (arg === "--priority" || arg.startsWith("--priority=")) {
      priority = arg.includes("=")
        ? arg.slice("--priority=".length)
        : argv[++i];

      checkPriority(priority, false);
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
    pr,
    priority,
    supersedeScope,
    preemptible,
    timeoutMs,
    waitPolicy,
    executionTimeoutMs,
    deadlineMs,
    taskClass,
    pollMs,
    status,
    json,
    help,
    vmInstall,
    commandArgs,
  };
}

export async function runBuildQueueCli(argv) {
  const parsed = parseCliArgs(argv);

  if (parsed.help) {
    process.stdout.write(
      `${usage}\nUse --vm-install to reserve temporary VM installation space under the local pressure policy.\n`,
    );

    return;
  }

  if (parsed.status) {
    const state = await readBuildQueueStatus({ cwd: process.cwd() });

    const metrics = await readQueueMetrics(state.queueDir);

    if (parsed.json) {
      process.stdout.write(
        `${JSON.stringify({ ...state, metrics }, null, 2)}\n`,
      );
    } else {
      process.stdout.write(`Queue directory: ${state.queueDir}\n`);
      process.stdout.write(`Queue scope: ${state.queueScope}\n`);

      if (state.owner) {
        const prTag = state.owner.pr ? `, pr=#${state.owner.pr}` : "";
        process.stdout.write(
          `Active: ${state.owner.label} (priority=${state.owner.priority}${prTag}, scope=${state.owner.scope ?? "none"}, preemptible=${state.owner.preemptible !== false}, pid=${state.owner.pid}, thread=${state.owner.threadId ?? "none"}, since=${state.owner.acquiredAt ?? "unknown"}, queuedAt=${state.owner.createdAt}, waitedMs=${state.owner.waitedMs ?? "unknown"})\n`,
        );
      } else {
        process.stdout.write("Active: idle\n");
      }

      if (state.waiting.length === 0) {
        process.stdout.write("Waiting: none\n");
      } else {
        process.stdout.write(`Waiting (${state.waiting.length}):\n`);

        for (const [index, entry] of state.waiting.entries()) {
          const prTag = entry.pr ? `, pr=#${entry.pr}` : "";
          process.stdout.write(
            `  ${index + 1}. ${entry.label} (priority=${entry.priority}${prTag}, scope=${entry.scope ?? "none"}, pid=${entry.pid}, thread=${entry.threadId ?? "none"}, ${formatWait(entry)}${pressureStatus(entry)})\n`,
          );
        }
      }

      process.stdout.write(formatQueueMetrics(metrics) + "\n");
    }

    return;
  }

  if (parsed.commandArgs.length === 0) {
    throw new Error(usage);
  }

  const command = parsed.commandArgs.join(" ");

  const label =
    parsed.label ||
    (queueLocation(process.cwd()).queueScope === "temporary-copy-project"
      ? basename(parsed.commandArgs[0]) +
        "-" +
        createHash("sha256").update(command).digest("hex").slice(0, 12)
      : command.slice(0, 80));

  const controller = new AbortController();
  const ticketMeta = { ticketId: null, queueDir: null };
  let receivedSignal = null;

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
  };

  const handlers = ["SIGINT", "SIGTERM", "SIGHUP"].map((signal) => [
    signal,
    () => onSignal(signal),
  ]);

  for (const [signal, handler] of handlers) process.on(signal, handler);

  let exitResult;

  try {
    exitResult = await withBuildQueue(
      {
        label,
        pr: parsed.pr,
        build: parsed.build || isBuildCommand(parsed.commandArgs),
        priority: parsed.priority,
        vmInstall: parsed.vmInstall,
        supersedeScope: parsed.supersedeScope,
        preemptible: parsed.preemptible,
        timeoutMs: parsed.timeoutMs,
        waitPolicy: parsed.waitPolicy,
        taskClass: parsed.taskClass,
        executionTimeoutMs: parsed.executionTimeoutMs,
        deadlineMs: parsed.deadlineMs,
        pollMs: parsed.pollMs,
        command,
        cwd: process.cwd(),
        signal: controller.signal,
        onTicketCreated: ({ ticketId, queueDir }) => {
          ticketMeta.ticketId = ticketId;
          ticketMeta.queueDir = queueDir;
        },
      },
      async ({ runCommand }) => {
        const env = buildQueuedChildEnv(process.cwd());

        if (process.platform === "win32") {
          const warning = await preflightWindowsInstall(
            parsed.commandArgs,
            process.cwd(),
            process.env,
            execFileAsync,
            controller.signal,
          );

          if (warning) process.stderr.write(`[omnyo-build-queue] ${warning}\n`);
        }

        return runCommand(parsed.commandArgs[0], parsed.commandArgs.slice(1), {
          env,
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
  } finally {
    for (const [signal, handler] of handlers) process.off(signal, handler);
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
  if (process.argv[2] === "--status")
    process.stdout.on("error", (error) => {
      if (error.code !== "EPIPE") throw error;
    });

  runBuildQueueCli(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`omnyo-build-queue: ${error.message}\n`);
    process.exitCode = 1;
  });
}
