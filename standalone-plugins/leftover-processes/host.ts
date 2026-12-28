import { nativeDevices } from "./device-runtime";
import { deviceGroups, inventory, protectedPids } from "./device-inventory";
import { summarizeUsage } from "./usage";
import { cpus, hostname } from "node:os";
import { readGpuPercent, systemCpuPercent, systemMemory, type CpuSample } from "./system-usage";
import { identityKey } from "./policy";
import { performance } from "node:perf_hooks";
import { inspectCuaRuntime, stopCuaRuntime, reconcileCuaRuntime } from "./cua-runtime";
import { spawn } from "node:child_process";
import { basename } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { experimental_defineHostEntry, type ExperimentalHostRpcContext } from "@omnyo/plugin-sdk";
import {
  DEFAULT_GRACE_MS,
  hostContract,
  type ProcessIdentity,
  type ProcessStopResult,
  type ScanResult,
  type HostUsage,
} from "./contract";
import {
  classifyProcesses,
  combinedToProcessRow,
  daemonDataDir,
  detectOrphanDaemons,
  joinProcessRows,
  parseCombinedUsageRow,
  parseCommandRow,
  parseExecutableRow,
  parseLineageRow,
  parseTagRow,
  parseTagFailureRow,
  parseTopRow,
  READ_TAGS_PERL,
  toUsageRow,
  withMemory,
  withAcpUsageOwners,
  type CombinedProcessRow,
  type CommandRow,
  type ExecutableRow,
  type LineageRow,
  type UsageRow,
  type ProcessTags,
  type ProcessRow,
} from "./process-table";

const PS = "/bin/ps";

const TOP = "/usr/bin/top";

const PERL = "/usr/bin/perl";

const COMMAND_DEADLINE_MS = 20_000;

const MAX_OUTPUT_BYTES = 128 * 1024 * 1024;

const TOP_BATCH_SIZE = 64;

const POLL_INTERVAL_MS = 100;

export const USAGE_CACHE_TTL_MS = 3_000;

export const COLD_SAMPLE_DELAY_MS = 100;

const KILL_WAIT_MS = 2000;

export type CachedProcessTags = {
  tags: ProcessTags | null;
  acpThreadId: string | null;
  unverified: boolean;
};

export type TagReadResult = {
  tags: Map<number, ProcessTags>;
  proxyThreads: Map<number, string>;
  unverifiedPids: Set<number>;
  perlSpawned: boolean;
};

export async function readTagsWithCache(
  lineage: readonly LineageRow[],
  cache: Map<string, CachedProcessTags>,
  signal: AbortSignal,
  runPerl: (
    pids: readonly number[],
    signal: AbortSignal,
    onLine: (line: string) => void,
  ) => Promise<void>,
): Promise<TagReadResult> {
  const liveKeys = new Set<string>();
  const unseen: LineageRow[] = [];
  const unseenKeyByPid = new Map<number, string>();

  for (const row of lineage) {
    const key = identityKey(row);
    liveKeys.add(key);

    if (!cache.has(key) && !unseenKeyByPid.has(row.pid)) {
      unseen.push(row);
      unseenKeyByPid.set(row.pid, key);
    }
  }

  for (const key of cache.keys()) {
    if (!liveKeys.has(key)) cache.delete(key);
  }

  if (unseen.length > 0) {
    const fetched = new Map<string, CachedProcessTags>();

    for (const row of unseen) {
      const key = unseenKeyByPid.get(row.pid)!;
      fetched.set(key, { tags: null, acpThreadId: null, unverified: false });
    }

    await runPerl(
      unseen.map((row) => row.pid),
      signal,
      (line) => {
        const proxy = /^!acp\t(\d+)\t([A-Za-z0-9_-]{1,128})$/.exec(line);

        if (proxy?.[2]) {
          const key = unseenKeyByPid.get(Number(proxy[1]));
          const entry = key === undefined ? undefined : fetched.get(key);

          if (entry !== undefined) entry.acpThreadId = proxy[2];

          return;
        }

        const failedPid = parseTagFailureRow(line);

        if (failedPid !== null) {
          const key = unseenKeyByPid.get(failedPid);
          const entry = key === undefined ? undefined : fetched.get(key);

          if (entry !== undefined) entry.unverified = true;
        }

        const row = parseTagRow(line);

        if (row !== null) {
          const key = unseenKeyByPid.get(row.pid);
          const entry = key === undefined ? undefined : fetched.get(key);

          if (entry !== undefined) {
            entry.tags = {
              threadId: row.threadId,
              storage: row.storage,
              keepRequested: row.keepRequested,
            };
          }
        }
      },
    );

    // INVARIANT: commit only after Perl exits cleanly so aborted scans never poison the cache.
    for (const [key, entry] of fetched) {
      cache.set(key, entry);
    }
  }

  const tags = new Map<number, ProcessTags>();
  const proxyThreads = new Map<number, string>();
  const unverifiedPids = new Set<number>();

  for (const row of lineage) {
    const entry = cache.get(identityKey(row));

    if (entry === undefined) continue;

    if (entry.tags !== null) tags.set(row.pid, entry.tags);

    if (entry.acpThreadId !== null) proxyThreads.set(row.pid, entry.acpThreadId);

    if (entry.unverified) unverifiedPids.add(row.pid);
  }

  return { tags, proxyThreads, unverifiedPids, perlSpawned: unseen.length > 0 };
}

const sharedTagCache = new Map<string, CachedProcessTags>();

async function runTagsPerl(
  pids: readonly number[],
  signal: AbortSignal,
  onLine: (line: string) => void,
): Promise<void> {
  await readLines(
    PERL,
    ["-e", READ_TAGS_PERL, "--", "--usage", ...pids.map((pid) => String(pid))],
    signal,
    onLine,
  );
}

const IDENTITY_ROW =
  /^\s*(\d+)\s+(\S+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s*$/;

type LiveIdentity = { startedAt: string; exited: boolean };

function requestSignal(context: ExperimentalHostRpcContext): AbortSignal {
  return AbortSignal.any([context.signal, context.lifecycle.signal]);
}

function columns(...names: string[]): string[] {
  return names.flatMap((name) => ["-o", `${name}=`]);
}

async function readLines(
  file: string,
  args: readonly string[],
  signal: AbortSignal,
  onLine: (line: string) => void,
): Promise<void> {
  signal.throwIfAborted();

  const name = basename(file);
  const deadline = AbortSignal.timeout(COMMAND_DEADLINE_MS);
  const abandon = new AbortController();
  let failure: string | null = null;

  const child = spawn(file, args, {
    env: { ...process.env, LC_ALL: "C" },
    signal: AbortSignal.any([signal, deadline, abandon.signal]),
    stdio: ["ignore", "pipe", "ignore"],
  });

  let bytes = 0;

  child.stdout.on("data", (chunk: Buffer) => {
    bytes += chunk.length;

    if (bytes <= MAX_OUTPUT_BYTES) return;

    failure = "output was too large";
    abandon.abort();
  });

  const lines = createInterface({ input: child.stdout, crlfDelay: Number.POSITIVE_INFINITY });

  lines.on("line", onLine);
  lines.on("error", () => {
    failure = "output could not be read";
    abandon.abort();
  });

  const exit = await new Promise<number | null | "unavailable">((resolve) => {
    child.once("error", () => resolve("unavailable"));
    child.once("close", (code) => resolve(code));
  });

  lines.close();
  signal.throwIfAborted();

  if (deadline.aborted) throw new Error(`${name} timed out after ${COMMAND_DEADLINE_MS} ms`);

  if (failure !== null) throw new Error(`${name} ${failure}`);

  if (exit === "unavailable") throw new Error(`${name} could not run`);

  if (exit !== 0 && !(name === "ps" && exit === 1)) throw new Error(`${name} exited ${exit}`);
}

async function readFootprints(
  pids: readonly number[],
  signal: AbortSignal,
): Promise<{ footprints: Map<number, number>; memoryFailure: string | null }> {
  const footprints = new Map<number, number>();
  let memoryFailure: string | null = null;

  for (let start = 0; start < pids.length; start += TOP_BATCH_SIZE) {
    const pidArguments = pids
      .slice(start, start + TOP_BATCH_SIZE)
      .flatMap((pid) => ["-pid", String(pid)]);

    try {
      await readLines(TOP, ["-l", "1", "-stats", "pid,mem", ...pidArguments], signal, (line) => {
        const row = parseTopRow(line);

        if (row !== null) footprints.set(row.pid, row.bytes);
      });
    } catch (error) {
      signal.throwIfAborted();
      memoryFailure = error instanceof Error ? error.message : "top failed";
    }
  }

  return { footprints, memoryFailure };
}

async function scan(
  context: ExperimentalHostRpcContext,
  mode: "cleanup" | "usage" = "cleanup",
  signal = requestSignal(context),
): Promise<ScanResult> {
  if (process.platform !== "darwin")
    return { supported: false, reason: "Process tracking is only available on macOS." };

  const dataDir = daemonDataDir(context.experimental_paths.dataDir);

  if (dataDir === null)
    return { supported: false, reason: "Omnyo's data folder could not be found on this machine." };

  const lineage: LineageRow[] = [];
  const executables = new Map<number, ExecutableRow>();
  const commands = new Map<number, CommandRow>();

  await Promise.all([
    readLines(PS, ["-axww", ...columns("pid", "ppid", "lstart", "time")], signal, (line) => {
      const row = parseLineageRow(line);

      if (row !== null) lineage.push(row);
    }),
    readLines(PS, ["-axww", ...columns("pid", "lstart", "rss", "stat", "comm")], signal, (line) => {
      const row = parseExecutableRow(line);

      if (row !== null) executables.set(row.pid, row);
    }),
    readLines(PS, ["-axww", ...columns("pid", "lstart", "command")], signal, (line) => {
      const row = parseCommandRow(line);

      if (row !== null) commands.set(row.pid, row);
    }),
  ]);

  const { tags, proxyThreads, unverifiedPids } = await readTagsWithCache(
    lineage,
    sharedTagCache,
    signal,
    runTagsPerl,
  );

  const rows = joinProcessRows(lineage, tags, executables, commands);

  return buildScanResult(rows, proxyThreads, unverifiedPids, dataDir, mode, signal);
}

async function buildScanResult(
  rows: ProcessRow[],
  proxyThreads: ReadonlyMap<number, string>,
  unverifiedPids: ReadonlySet<number>,
  dataDir: string,
  mode: "cleanup" | "usage",
  signal: AbortSignal,
): Promise<ScanResult> {
  const guards = deviceGroups(rows);

  const classified = classifyProcesses(
    mode === "usage" ? withAcpUsageOwners(rows, proxyThreads, dataDir, unverifiedPids) : rows,
    {
      dataDir,
      selfPid: process.pid,
      unverifiedPids,
    },
  ).filter((p) => mode === "usage" || !guards.protectedIds.has(p.pid));

  const workloadPids = classified.flatMap((row) => (row.role === "workload" ? [row.pid] : []));

  const orphanCandidates =
    mode === "cleanup"
      ? detectOrphanDaemons(rows, {
          dataDir,
          selfPid: process.pid,
          unverifiedPids,
          protectedPids: guards.protectedIds,
          now: Date.now(),
        })
      : [];

  const footprintPids = [
    ...new Set([
      ...workloadPids,
      ...[...guards.groups.values()].flat(),
      ...orphanCandidates.flatMap((orphan) => orphan.members),
    ]),
  ];

  const { footprints, memoryFailure } =
    mode === "cleanup"
      ? await readFootprints(footprintPids, signal)
      : { footprints: new Map<number, number>(), memoryFailure: null };

  const result: ScanResult = {
    supported: true,
    processes: withMemory(classified, footprints),
    memoryFailure,
    scanFailures: [...unverifiedPids].map(
      (pid) => `Process ${pid} and its descendants are held because ownership tags conflict.`,
    ),
  };

  if (mode === "cleanup") {
    result.inventory = inventory(rows, footprints);
    result.orphanDaemons = detectOrphanDaemons(
      rows,
      {
        dataDir,
        selfPid: process.pid,
        unverifiedPids,
        protectedPids: guards.protectedIds,
        now: Date.now(),
      },
      footprints,
    );
  }

  return result;
}

export type UsageSnapshot = {
  rows: CombinedProcessRow[];
  usageRows: UsageRow[];
  at: number;
};

async function readUsageSnapshot(signal: AbortSignal): Promise<UsageSnapshot> {
  const rows: CombinedProcessRow[] = [];
  const usageRows: UsageRow[] = [];

  await readLines(
    PS,
    [
      "-axww",
      ...columns("pid", "ppid", "pgid", "lstart", "time", "rss", "stat", "ucomm", "command"),
    ],
    signal,
    (line) => {
      const row = parseCombinedUsageRow(line);

      if (row === null) return;

      rows.push(row);
      usageRows.push(toUsageRow(row));
    },
  );

  return { rows, usageRows, at: performance.now() };
}

type PreviousUsageSample = {
  atMs: number;
  cpus: CpuSample;
  rows: UsageRow[];
};

export type UsageControllerDeps = {
  platform?: () => NodeJS.Platform;
  hostName?: () => string;
  now?: () => number;
  readCpus?: () => CpuSample;
  readMemory?: () => ReturnType<typeof systemMemory>;
  readGpu?: (signal: AbortSignal) => Promise<number | null>;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  snapshot?: (signal: AbortSignal) => Promise<UsageSnapshot>;
  readTags?: (
    lineage: readonly LineageRow[],
    cache: Map<string, CachedProcessTags>,
    signal: AbortSignal,
  ) => Promise<TagReadResult>;
  cacheTtlMs?: number;
  coldDelayMs?: number;
};

export function createHostUsageController(deps: UsageControllerDeps = {}) {
  const platform = deps.platform ?? (() => process.platform);
  const readHostName = deps.hostName ?? hostname;
  const now = deps.now ?? (() => performance.now());
  const readCpus = deps.readCpus ?? cpus;
  const readMemory = deps.readMemory ?? systemMemory;
  const readGpu = deps.readGpu ?? readGpuPercent;

  const sleep =
    deps.sleep ?? ((ms: number, signal: AbortSignal) => delay(ms, undefined, { signal }));

  const snapshot = deps.snapshot ?? readUsageSnapshot;

  const tagCache = deps.readTags ? new Map<string, CachedProcessTags>() : sharedTagCache;

  const readTags =
    deps.readTags ??
    ((lineage: readonly LineageRow[], cache: Map<string, CachedProcessTags>, signal: AbortSignal) =>
      readTagsWithCache(lineage, cache, signal, runTagsPerl));

  const cacheTtlMs = deps.cacheTtlMs ?? USAGE_CACHE_TTL_MS;
  const coldDelayMs = deps.coldDelayMs ?? COLD_SAMPLE_DELAY_MS;

  let prevSample: PreviousUsageSample | null = null;
  let prevScope = "";
  let cachedUsage: { scope: string; atMs: number; value: HostUsage } | null = null;
  let pendingUsage: { scope: string; promise: Promise<HostUsage> } | null = null;

  function scopeOf(context: ExperimentalHostRpcContext): string {
    return `${platform()}:${context.experimental_paths.dataDir}`;
  }

  async function collectUsage(
    context: ExperimentalHostRpcContext,
    scope: string,
  ): Promise<HostUsage> {
    const signal = AbortSignal.any([context.lifecycle.signal, AbortSignal.timeout(8000)]);
    const hostName = readHostName();
    const isDarwin = platform() === "darwin";
    const dataDir = isDarwin ? daemonDataDir(context.experimental_paths.dataDir) : null;
    const gpuPromise = readGpu(signal);

    if (prevScope !== scope) {
      prevSample = null;
      prevScope = scope;
    }

    if (!isDarwin || dataDir === null) {
      let beforeCpus: CpuSample;

      if (prevSample !== null && now() - prevSample.atMs > 0) {
        beforeCpus = prevSample.cpus;
      } else {
        beforeCpus = readCpus();
        await sleep(coldDelayMs, signal);
      }

      const afterCpus = readCpus();
      const afterAt = now();
      prevSample = { atMs: afterAt, cpus: afterCpus, rows: [] };
      const gpuPercent = await gpuPromise;

      return {
        hostName,
        system: {
          ...readMemory(),
          cpuPercent: systemCpuPercent(beforeCpus, afterCpus),
          gpuPercent,
        },
        coverage: "unsupported",
        threads: [],
      };
    }

    try {
      let beforeCpus: CpuSample;
      let beforeRows: UsageRow[];
      let beforeAt: number;
      let currentSnapshot: UsageSnapshot;
      let afterCpus: CpuSample;
      let afterAt: number;

      if (prevSample !== null && now() - prevSample.atMs > 0) {
        beforeCpus = prevSample.cpus;
        beforeRows = prevSample.rows;
        beforeAt = prevSample.atMs;
        currentSnapshot = await snapshot(signal);
        afterCpus = readCpus();
        afterAt = currentSnapshot.at;
      } else {
        beforeCpus = readCpus();
        const firstSnapshot = await snapshot(signal);
        beforeRows = firstSnapshot.usageRows;
        beforeAt = firstSnapshot.at;
        await sleep(coldDelayMs, signal);
        currentSnapshot = await snapshot(signal);
        afterCpus = readCpus();
        afterAt = currentSnapshot.at;
      }

      const { tags, proxyThreads, unverifiedPids } = await readTags(
        currentSnapshot.rows,
        tagCache,
        signal,
      );

      const processRows = currentSnapshot.rows.map((row) =>
        combinedToProcessRow(row, tags.get(row.pid)),
      );

      const scanResult = await buildScanResult(
        processRows,
        proxyThreads,
        unverifiedPids,
        dataDir,
        "usage",
        signal,
      );

      prevSample = { atMs: afterAt, cpus: afterCpus, rows: currentSnapshot.usageRows };
      const gpuPercent = await gpuPromise;

      const summary = scanResult.supported
        ? summarizeUsage(scanResult, beforeRows, currentSnapshot.usageRows, afterAt - beforeAt)
        : { coverage: "unsupported" as const, threads: [] };

      return {
        hostName,
        system: {
          ...readMemory(),
          cpuPercent: systemCpuPercent(beforeCpus, afterCpus),
          gpuPercent,
        },
        ...summary,
      };
    } catch {
      const gpuPercent = await gpuPromise.catch(() => null);

      return {
        hostName,
        system: { ...readMemory(), cpuPercent: null, gpuPercent },
        coverage: "failed",
        threads: [],
      };
    }
  }

  return {
    usage(context: ExperimentalHostRpcContext): Promise<HostUsage> {
      const scope = scopeOf(context);
      const current = now();

      if (
        cachedUsage !== null &&
        cachedUsage.scope === scope &&
        current - cachedUsage.atMs < cacheTtlMs
      ) {
        return Promise.resolve(cachedUsage.value);
      }

      if (pendingUsage !== null && pendingUsage.scope === scope) {
        return pendingUsage.promise;
      }

      const promise = collectUsage(context, scope)
        .then((value) => {
          cachedUsage = { scope, atMs: now(), value };

          return value;
        })
        .finally(() => {
          if (pendingUsage?.promise === promise) pendingUsage = null;
        });

      pendingUsage = { scope, promise };

      return promise;
    },
    resetCache() {
      prevSample = null;
      prevScope = "";
      cachedUsage = null;
      pendingUsage = null;
      tagCache.clear();
    },
  };
}

const defaultUsageController = createHostUsageController();

function usage(context: ExperimentalHostRpcContext): Promise<HostUsage> {
  return defaultUsageController.usage(context);
}

async function readIdentities(
  pids: readonly number[],
  signal: AbortSignal,
): Promise<Map<number, LiveIdentity>> {
  const identities = new Map<number, LiveIdentity>();

  if (pids.length === 0) return identities;

  await readLines(
    PS,
    ["-ww", "-p", pids.join(","), ...columns("pid", "stat", "lstart")],
    signal,
    (line) => {
      const match = IDENTITY_ROW.exec(line);

      if (match === null) return;

      identities.set(Number(match[1]), {
        startedAt: (match[3] ?? "").replace(/\s+/g, " "),
        exited: (match[2] ?? "").includes("Z"),
      });
    },
  );

  return identities;
}

type Verdict = { kind: "verified" } | { kind: "gone" } | { kind: "refused"; detail: string };

async function verifyIdentity(identity: ProcessIdentity, signal: AbortSignal): Promise<Verdict> {
  if (identity.pid <= 1 || identity.pid === process.pid || identity.pid === process.ppid)
    return { kind: "refused", detail: "protected process" };

  const rows: { pid: number; ppid: number; details: { comm: string } }[] = [];
  await readLines(PS, ["-axww", ...columns("pid", "ppid", "comm")], signal, (line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);

    if (match?.[3])
      rows.push({ pid: Number(match[1]), ppid: Number(match[2]), details: { comm: match[3] } });
  });

  if (!rows.length || protectedPids(rows).has(identity.pid))
    return { kind: "refused", detail: "device protection" };
  const current = (await readIdentities([identity.pid], signal)).get(identity.pid);

  if (current === undefined || current.exited) return { kind: "gone" };

  return current.startedAt === identity.startedAt
    ? { kind: "verified" }
    : { kind: "refused", detail: "process identity changed" };
}

function sendSignal(pid: number, name: NodeJS.Signals): "sent" | "gone" | "failed" {
  try {
    process.kill(pid, name);

    return "sent";
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ESRCH" ? "gone" : "failed";
  }
}

async function waitForExit(
  results: readonly ProcessStopResult[],
  timeoutMs: number,
  signal: AbortSignal,
): Promise<ProcessStopResult[]> {
  const deadline = Date.now() + timeoutMs;

  while (true) {
    const live = await readIdentities(
      results.map((result) => result.pid),
      signal,
    );

    const survivors = results.filter((result) => {
      const current = live.get(result.pid);

      return current !== undefined && !current.exited && current.startedAt === result.startedAt;
    });

    if (survivors.length === 0 || Date.now() >= deadline) return survivors;

    await delay(POLL_INTERVAL_MS, undefined, { signal });
  }
}

async function stopProcesses(
  { identities, graceMs }: { identities: readonly ProcessIdentity[]; graceMs: number },
  context: ExperimentalHostRpcContext,
): Promise<{ results: ProcessStopResult[] }> {
  const signal = requestSignal(context);

  const results: ProcessStopResult[] = identities.map((identity) => ({
    ...identity,
    outcome: "refused",
    detail: "process was not verified",
  }));

  const signalled: ProcessStopResult[] = [];

  for (const result of results) {
    const verdict = await verifyIdentity(result, signal);

    if (verdict.kind === "refused") {
      result.detail = verdict.detail;
      continue;
    }

    const sent = verdict.kind === "gone" ? "gone" : sendSignal(result.pid, "SIGTERM");

    if (sent === "sent") signalled.push(result);
    else {
      result.outcome = sent;
      result.detail = sent === "failed" ? "SIGTERM was not permitted" : null;
    }
  }

  const survivors = new Set(await waitForExit(signalled, graceMs, signal));
  const killed: ProcessStopResult[] = [];

  for (const result of signalled) {
    if (!survivors.has(result)) {
      result.outcome = "terminated";
      result.detail = null;
      continue;
    }

    const verdict = await verifyIdentity(result, signal);

    if (verdict.kind === "refused") {
      result.detail = verdict.detail;
      continue;
    }

    const sent = verdict.kind === "gone" ? "gone" : sendSignal(result.pid, "SIGKILL");

    if (sent === "sent") {
      killed.push(result);
      continue;
    }

    result.outcome = sent === "gone" ? "terminated" : "failed";
    result.detail = sent === "gone" ? null : "SIGKILL was not permitted";
  }

  const unkillable = new Set(await waitForExit(killed, KILL_WAIT_MS, signal));

  for (const result of killed) {
    result.outcome = unkillable.has(result) ? "failed" : "killed";
    result.detail = unkillable.has(result) ? "still running after SIGKILL" : null;
  }

  return { results };
}

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    deviceOff: (input, c) =>
      nativeDevices(c.experimental_paths.dataDir, requestSignal(c)).off(input),
    deviceStart: (input, c) =>
      nativeDevices(c.experimental_paths.dataDir, requestSignal(c)).start(input),
    deviceCheck: (input, c) =>
      nativeDevices(c.experimental_paths.dataDir, requestSignal(c)).check(input),
    deviceStop: (input, c) =>
      nativeDevices(c.experimental_paths.dataDir, requestSignal(c)).stop(input),
    cuaInspect: ({ config }, context) => inspectCuaRuntime(config, requestSignal(context)),
    cuaStop: (input, context) => stopCuaRuntime(input, requestSignal(context)),
    cuaReconcile: ({ vm }, context) => reconcileCuaRuntime(vm, requestSignal(context)),
    usage: (_input, context) => usage(context),
    scan: (_input, context) => scan(context),
    stop: (input, context) =>
      stopProcesses(
        { identities: input.identities, graceMs: input.graceMs ?? DEFAULT_GRACE_MS },
        context,
      ),
  },
});
