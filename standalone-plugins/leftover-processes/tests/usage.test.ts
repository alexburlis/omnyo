import { describe, expect, it, vi } from "vitest";
import type { ObservedProcess } from "../contract";
import {
  COLD_SAMPLE_DELAY_MS,
  USAGE_CACHE_TTL_MS,
  createHostUsageController,
  readTagsWithCache,
  type CachedProcessTags,
} from "../host";
import { emptySystemUsage, type CpuSample } from "../system-usage";
import { createUsageReader, summarizeUsage } from "../usage";

function processRow(
  pid: number,
  role: ObservedProcess["role"],
  threadId = "chat",
): ObservedProcess {
  return {
    pid,
    role,
    threadId,
    ppid: 1,
    startedAt: "start",
    executable: "node",
    command: "node",
    memoryBytes: 1024,
    memorySource: "rss",
    cpuSeconds: 900,
    keepRequested: false,
  };
}

function sample(pid: number, cpuSeconds: number, startedAt = "start") {
  return { pid, ppid: 1, startedAt, cpuSeconds, name: "node" };
}

const scan = (processes: ObservedProcess[], scanFailures: string[] = []) => ({
  supported: true as const,
  processes,
  memoryFailure: null,
  scanFailures,
});

describe("chat usage", () => {
  it("sums all attributed roles using fresh CPU deltas instead of lifetime averages", () => {
    const result = summarizeUsage(
      scan([
        processRow(1, "agent"),
        processRow(2, "helper"),
        processRow(3, "workload"),
        processRow(4, "workload", "other"),
      ]),
      [sample(1, 10), sample(2, 20), sample(3, 30), sample(4, 0)],
      [sample(1, 10.5), sample(2, 20.25), sample(3, 30.5), sample(4, 0)],
      500,
    );

    expect(result).toEqual({
      coverage: "complete",
      threads: [
        {
          threadId: "chat",
          cpuPercent: 250,
          memoryBytes: 3072,
          tasks: [
            { pid: 1, name: "node", cpuPercent: 100, memoryBytes: 1024 },
            { pid: 2, name: "node", cpuPercent: 50, memoryBytes: 1024 },
            { pid: 3, name: "node", cpuPercent: 100, memoryBytes: 1024 },
          ],
        },
        {
          threadId: "other",
          cpuPercent: 0,
          memoryBytes: 1024,
          tasks: [{ pid: 4, name: "node", cpuPercent: 0, memoryBytes: 1024 }],
        },
      ],
    });
  });

  it("reports unknown CPU for exited, reused, or reset identities", () => {
    for (const after of [[], [sample(1, 12, "reused")], [sample(1, 1)]]) {
      expect(summarizeUsage(scan([processRow(1, "agent")]), [sample(1, 10)], after, 250)).toEqual({
        coverage: "partial",
        threads: [
          {
            threadId: "chat",
            cpuPercent: null,
            memoryBytes: 1024,
            tasks: [
              {
                pid: 1,
                name: after.length === 0 || after[0]?.startedAt !== "start" ? "process" : "node",
                cpuPercent: null,
                memoryBytes: 1024,
              },
            ],
          },
        ],
      });
    }
  });

  it("keeps measured CPU when a sibling exits during sampling", () => {
    const result = summarizeUsage(
      scan([processRow(1, "agent"), processRow(2, "workload")]),
      [sample(1, 1), sample(2, 3)],
      [sample(1, 1.25)],
      500,
    );

    expect(result.coverage).toBe("partial");
    expect(result.threads[0]?.cpuPercent).toBe(50);
    expect(result.threads[0]?.tasks[1]?.cpuPercent).toBeNull();
  });

  it("keeps partial ownership coverage even when observed CPU is zero", () => {
    expect(summarizeUsage(scan([], ["ownership conflict"]), [], [], 250)).toEqual({
      coverage: "partial",
      threads: [],
    });
  });

  it("uses sampled kernel executable names instead of rewritten titles or commands", () => {
    const process = processRow(1, "agent");
    process.executable = "fake --token sensitive";
    process.command = "node --token sensitive";
    const result = summarizeUsage(scan([process]), [sample(1, 0)], [sample(1, 1)], 1000);
    expect(result.threads[0]?.tasks).toEqual([
      { pid: 1, name: "node", cpuPercent: 100, memoryBytes: 1024 },
    ]);
    expect(JSON.stringify(result)).not.toContain("sensitive");
  });

  it("coalesces concurrent callers and preserves unavailable known hosts", async () => {
    let calls = 0;
    let release: () => void = () => {};

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const read = createUsageReader({
      hosts: async () => [
        { id: "mac", name: "mac", status: "connected" },
        { id: "windows", name: "windows", status: "connected" },
        { id: "offline", name: "offline", status: "disconnected" },
        { id: "broken", name: "broken", status: "connected" },
      ],
      read: async (hostId) => {
        calls += 1;
        await gate;

        if (hostId === "broken") throw new Error("unreachable");

        return {
          hostName: hostId,
          system: emptySystemUsage(),
          coverage: hostId === "windows" ? "unsupported" : "complete",
          threads: [],
        };
      },
    });

    const first = read();
    const second = read();
    expect(first).toBe(second);
    release();
    expect(await first).toEqual({
      hosts: [
        {
          hostId: "mac",
          hostName: "mac",
          system: emptySystemUsage(),
          coverage: "complete",
          threads: [],
        },
        {
          hostId: "windows",
          hostName: "windows",
          system: emptySystemUsage(),
          coverage: "unsupported",
          threads: [],
        },
        {
          hostId: "offline",
          hostName: "offline",
          system: emptySystemUsage(),
          coverage: "failed",
          threads: [],
        },
        {
          hostId: "broken",
          hostName: "broken",
          system: emptySystemUsage(),
          coverage: "failed",
          threads: [],
        },
      ],
    });
    expect(calls).toBe(3);
    await read();
    expect(calls).toBe(6);
  });
});

function makeCpu(user: number, idle: number): CpuSample[number] {
  return { model: "test", speed: 1000, times: { user, idle, sys: 0, nice: 0, irq: 0 } };
}

function makeHostContext(dataDir = "/Users/test/.omnyo/plugins/leftover-processes/host-data") {
  // SAFETY: unit tests stub only the signal/lifecycle/path fields that collectUsage reads.
  return {
    signal: new AbortController().signal,
    lifecycle: { signal: new AbortController().signal },
    experimental_paths: { dataDir, tempDir: "/tmp/lp" },
  } as Parameters<ReturnType<typeof createHostUsageController>["usage"]>[0];
}

describe("host usage controller fast delta and caches", () => {
  it("computes warm poll CPU deltas in 1 snapshot with zero sleep after cold 100ms sample", async () => {
    let clock = 1_000;
    let snapshotCalls = 0;
    let tagCalls = 0;
    const sleeps: number[] = [];

    const cpuSequence: CpuSample[] = [
      [makeCpu(100, 100)],
      [makeCpu(110, 190)],
      [makeCpu(160, 240)],
    ];

    let cpuIdx = 0;

    const snapshots = [
      {
        at: 1_000,
        rows: [
          {
            pid: 500,
            ppid: 1,
            pgid: 500,
            startedAt: "Sun Nov 1 10:00:00 2026",
            cpuSeconds: 1.0,
            rssBytes: 4096,
            zombie: false,
            ucomm: "node",
            comm: "/usr/bin/node",
            command: "/usr/bin/node server.js",
          },
        ],
        usageRows: [
          {
            pid: 500,
            ppid: 1,
            startedAt: "Sun Nov 1 10:00:00 2026",
            cpuSeconds: 1.0,
            name: "node",
          },
        ],
      },
      {
        at: 1_100,
        rows: [
          {
            pid: 500,
            ppid: 1,
            pgid: 500,
            startedAt: "Sun Nov 1 10:00:00 2026",
            cpuSeconds: 1.05,
            rssBytes: 4096,
            zombie: false,
            ucomm: "node",
            comm: "/usr/bin/node",
            command: "/usr/bin/node server.js",
          },
        ],
        usageRows: [
          {
            pid: 500,
            ppid: 1,
            startedAt: "Sun Nov 1 10:00:00 2026",
            cpuSeconds: 1.05,
            name: "node",
          },
        ],
      },
      {
        at: 5_100,
        rows: [
          {
            pid: 500,
            ppid: 1,
            pgid: 500,
            startedAt: "Sun Nov 1 10:00:00 2026",
            cpuSeconds: 3.05,
            rssBytes: 8192,
            zombie: false,
            ucomm: "node",
            comm: "/usr/bin/node",
            command: "/usr/bin/node server.js",
          },
        ],
        usageRows: [
          {
            pid: 500,
            ppid: 1,
            startedAt: "Sun Nov 1 10:00:00 2026",
            cpuSeconds: 3.05,
            name: "node",
          },
        ],
      },
    ];

    const controller = createHostUsageController({
      platform: () => "darwin",
      hostName: () => "mac",
      now: () => clock,
      readCpus: () => cpuSequence[cpuIdx++] ?? [makeCpu(160, 240)],
      readMemory: () => ({ memoryUsedBytes: 1000, memoryTotalBytes: 2000 }),
      readGpu: async () => 12,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
      snapshot: async () => snapshots[snapshotCalls++]!,
      readTags: async (lineage, cache) => {
        tagCalls += 1;

        return readTagsWithCache(
          lineage,
          cache,
          new AbortController().signal,
          async (pids, _s, onLine) => {
            for (const pid of pids) {
              onLine(`${pid}\tthr_one\t/Users/test/.omnyo/thread-storage/thr_one\t`);
            }
          },
        );
      },
    });

    const context = makeHostContext();
    const cold = await controller.usage(context);
    expect(sleeps).toEqual([COLD_SAMPLE_DELAY_MS]);
    expect(snapshotCalls).toBe(2);
    expect(tagCalls).toBe(1);
    expect(cold.system.cpuPercent).toBe(10);
    expect(cold.system.gpuPercent).toBe(12);
    expect(cold.threads[0]?.cpuPercent).toBeCloseTo(50);

    clock = 5_100;
    const warm = await controller.usage(context);
    expect(sleeps).toEqual([COLD_SAMPLE_DELAY_MS]);
    expect(snapshotCalls).toBe(3);
    expect(warm.system.cpuPercent).toBe(50);
    expect(warm.threads[0]?.cpuPercent).toBeCloseTo(50);
    expect(warm.threads[0]?.memoryBytes).toBe(8192);
  });

  it("caches KERN_PROCARGS2 tags keyed by pid:lstart, skips Perl when unchanged, and prunes exited PIDs", async () => {
    const cache = new Map<string, CachedProcessTags>();
    const perlCalls: number[][] = [];
    const signal = new AbortController().signal;

    const runPerl = async (
      pids: readonly number[],
      _sig: AbortSignal,
      onLine: (line: string) => void,
    ) => {
      perlCalls.push([...pids]);

      for (const pid of pids) {
        if (pid === 10) onLine(`10\tthr_a\t/Users/test/.omnyo/thread-storage/thr_a\t`);

        if (pid === 20) onLine(`20\tthr_b\t/Users/test/.omnyo/thread-storage/thr_b\t1`);
      }
    };

    const row10 = { pid: 10, ppid: 1, startedAt: "Sun Nov 1 10:00:00 2026", cpuSeconds: 1 };
    const row20 = { pid: 20, ppid: 1, startedAt: "Sun Nov 1 10:00:01 2026", cpuSeconds: 2 };
    const row30 = { pid: 30, ppid: 1, startedAt: "Sun Nov 1 10:00:02 2026", cpuSeconds: 0 };

    const first = await readTagsWithCache([row10, row20], cache, signal, runPerl);
    expect(first.perlSpawned).toBe(true);
    expect(perlCalls).toEqual([[10, 20]]);
    expect(first.tags.get(10)?.threadId).toBe("thr_a");
    expect(first.tags.get(20)?.keepRequested).toBe(true);

    const second = await readTagsWithCache([row10, row20], cache, signal, runPerl);
    expect(second.perlSpawned).toBe(false);
    expect(perlCalls).toEqual([[10, 20]]);
    expect(second.tags.get(10)?.threadId).toBe("thr_a");

    const third = await readTagsWithCache([row10, row30], cache, signal, runPerl);
    expect(third.perlSpawned).toBe(true);
    expect(perlCalls).toEqual([[10, 20], [30]]);
    expect(cache.size).toBe(2);
    expect(cache.has("20:Sun Nov 1 10:00:01 2026")).toBe(false);
  });

  it("coalesces concurrent host usage calls and serves cached result within 3s TTL", async () => {
    let clock = 0;
    let snapshotCalls = 0;
    let release!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const snapshot = vi.fn(async () => {
      snapshotCalls += 1;
      await gate;

      return { at: clock, rows: [], usageRows: [] };
    });

    const controller = createHostUsageController({
      platform: () => "darwin",
      hostName: () => "mac",
      now: () => clock,
      readCpus: () => [makeCpu(10, 10)],
      readMemory: () => ({ memoryUsedBytes: 100, memoryTotalBytes: 200 }),
      readGpu: async () => 5,
      sleep: async (ms) => {
        clock += ms;
      },
      snapshot,
      readTags: async () => ({
        tags: new Map(),
        proxyThreads: new Map(),
        unverifiedPids: new Set(),
        perlSpawned: false,
      }),
    });

    const context = makeHostContext();
    const first = controller.usage(context);
    const second = controller.usage(context);
    expect(first).toBe(second);
    release();
    const result = await first;
    expect(snapshotCalls).toBe(2);

    clock += USAGE_CACHE_TTL_MS - 1;
    expect(await controller.usage(context)).toBe(result);
    expect(snapshotCalls).toBe(2);

    clock += 2;
    await controller.usage(context);
    expect(snapshotCalls).toBe(3);
  });
});
