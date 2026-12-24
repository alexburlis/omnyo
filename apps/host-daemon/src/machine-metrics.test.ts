import { expect, it } from "vitest";
import { createMachineSampler } from "./machine-metrics.js";

const signal = new AbortController().signal;

const mib = 1024 ** 2;

function fixture(platform: NodeJS.Platform) {
  const files = new Map<string, string>();
  let ticks = 0;

  return {
    files,
    tick: () => ++ticks,
    probes: {
      platform,
      cpuTimes: () => [
        {
          idle: 20 + 75 * ticks,
          user: 30 + 15 * ticks,
          sys: 10 * ticks,
          nice: 0,
          irq: 0,
        },
        { idle: 25 * ticks, user: 75 * ticks, sys: 0, nice: 0, irq: 0 },
      ],
      now: () => ticks * 5000,
      volume: async () => ({ blocks: 12, bavail: 5, bsize: 4096 }),
      memory: () => ({ total: 1024, free: 128 }),
      read: async (path: string) => files.get(path) ?? "",
      drmCards: async (): Promise<string[]> => [],
      run: async (executable: string, args: string[]) =>
        files.get(
          args.includes("IOBlockStorageDriver")
            ? "disk"
            : executable.split(/[\\/]/u).at(-1)!,
        ) ?? "",
    },
  };
}

it("reports interval CPU, busiest whole disk, its transfer latency and available Linux memory", async () => {
  const { files, tick, probes } = fixture("linux");
  const sample = createMachineSampler(probes);

  files.set(
    "/proc/meminfo",
    "MemTotal: 100 kB\nMemFree: 1 kB\nMemAvailable: 45 kB\nSwapTotal: 10 kB\nSwapFree: 4 kB",
  );
  files.set(
    "/proc/pressure/memory",
    "some avg10=2.54 avg60=2.23 avg300=0.73 total=12\nfull avg10=0.00",
  );
  files.set("nvidia-smi", "5, 550, 1024\n79, 10, 2048\n");
  files.set(
    "/proc/diskstats",
    "259 0 nvme0n1 10 0 0 15 0 0 0 5 0 960 0\n8 0 sda 0 0 0 0 0 0 0 0 0 10 0",
  );

  expect(await sample(signal)).toEqual({
    cpuPercent: null,
    memoryUsedBytes: 55 * 1024,
    memoryTotalBytes: 100 * 1024,
    memoryPressurePercent: 2.54,
    swapUsedBytes: 6 * 1024,
    swapTotalBytes: 10 * 1024,
    gpuPercent: 79,
    vramUsedBytes: 10 * mib,
    vramTotalBytes: 2048 * mib,
    diskFreeBytes: 5 * 4096,
    diskTotalBytes: 12 * 4096,
    diskBusyPercent: null,
    diskLatencyMs: null,
  });

  tick();
  files.set(
    "/proc/diskstats",
    [
      "259 0 nvme0n1 12 0 0 21 1 0 0 7 0 2960 0",
      "259 1 nvme0n1p1 800 0 0 850 4000 0 0 45 0 4900 0",
      "8 0 sda 1 0 0 12 0 0 0 0 0 1010 0",
    ].join("\n"),
  );

  expect(await sample(signal)).toMatchObject({
    cpuPercent: 50,
    diskBusyPercent: 40,
    diskLatencyMs: 8 / 3,
  });

  tick();
  expect(await sample(signal)).toMatchObject({
    diskBusyPercent: 0,
    diskLatencyMs: null,
  });
  tick();
  files.set("/proc/diskstats", "259 0 nvme0n1 1 0 0 1 0 0 0 0 0 1 0");
  expect(await sample(signal)).toMatchObject({
    diskBusyPercent: null,
    diskLatencyMs: null,
  });
});

it("reads Linux DRM counters in bytes when a driver exposes them", async () => {
  const { files, probes } = fixture("linux");

  const sample = createMachineSampler({
    ...probes,
    drmCards: async () => ["card1", "card1-DP-1"],
  });

  files.set("/sys/class/drm/card1/device/gpu_busy_percent", "67\n");
  files.set("/sys/class/drm/card1/device/mem_info_vram_used", "780\n");
  files.set("/sys/class/drm/card1/device/mem_info_vram_total", "1024\n");
  expect(await sample(signal)).toMatchObject({
    gpuPercent: 67,
    vramUsedBytes: 780,
    vramTotalBytes: 1024,
  });
});

it("keeps macOS unified memory separate from VRAM and overlapping I/O time separate from disk activity", async () => {
  const { files, tick, probes } = fixture("darwin");

  const sample = createMachineSampler({
    ...probes,
    memory: () => ({ total: mib, free: 128 }),
  });

  const driver = (ns: number, reads: number) =>
    "+-o IOBlockStorageDriver  <class IOBlockStorageDriver, id 0x100000743, registered>\n" +
    '    "Statistics" = {"Operations (Write)"=31,"Total Time (Read)"=' +
    ns +
    ',"Total Time (Write)"=600000,"Operations (Read)"=' +
    reads +
    "}";

  files.set(
    "ioreg",
    '   "PerformanceStatistics" = {"Device Utilization %"=12,"In use system memory"=350000}',
  );
  files.set(
    "vm_stat",
    "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nAnonymous pages: 18.\nPages purgeable: 2.\nPages wired down: 4.\nPages occupied by compressor: 3.",
  );
  files.set("memory_pressure", "System-wide memory free percentage: 71%");
  files.set(
    "sysctl",
    "total = 9216.00M  used = 7855.25M  free = 1360.75M  (encrypted)",
  );
  files.set("disk", driver(125000, 10));

  expect(await sample(signal)).toMatchObject({
    gpuPercent: 12,
    vramUsedBytes: null,
    vramTotalBytes: null,
    memoryUsedBytes: 23 * 16384,
    memoryPressurePercent: 29,
    swapUsedBytes: 7855.25 * mib,
    swapTotalBytes: 9216 * mib,
  });

  tick();
  files.set("disk", driver(10125000, 14));
  expect(await sample(signal)).toMatchObject({
    diskBusyPercent: null,
    diskLatencyMs: 2.5,
  });
});

it("reports macOS kernel memorystatus_vm_pressure_level when observable", async () => {
  for (const [raw, expected] of [
    ["1\n", "normal"],
    ["2\n", "warning"],
    ["4\n", "critical"],
  ] as const) {
    const { probes } = fixture("darwin");

    const sample = createMachineSampler({
      ...probes,
      run: async (_executable, args) =>
        args.includes("kern.memorystatus_vm_pressure_level") ? raw : "",
    });

    expect((await sample(signal)).memoryPressureLevel).toBe(expected);
  }
});

it("uses native Windows idle time and 100 ns disk counters, even for sub-millisecond transfers", async () => {
  const { files, tick, probes } = fixture("win32");
  const sample = createMachineSampler(probes);

  function counters(
    time: number,
    idle: number,
    wait: number,
    transfers: number,
  ) {
    return JSON.stringify({
      committed: 5,
      limit: 8,
      swapUsed: 20,
      swapTotal: 4096,
      disks: [
        {
          Name: "0 C:",
          PercentIdleTime: idle,
          PercentIdleTime_Base: time,
          AvgDiskSecPerTransfer: wait,
          AvgDiskSecPerTransfer_Base: transfers,
          Frequency_PerfTime: 10000000,
        },
      ],
    });
  }

  files.set("powershell.exe", counters(50000000, 40000000, 5000, 34));
  files.set("nvidia-smi.exe", "100, 14580, 24152\r\n");
  expect(await sample(signal)).toMatchObject({
    memoryPressurePercent: 62.5,
    swapUsedBytes: 20 * mib,
    swapTotalBytes: 4096 * mib,
    gpuPercent: 100,
    vramUsedBytes: 14580 * mib,
    vramTotalBytes: 24152 * mib,
  });
  tick();
  files.set("powershell.exe", counters(100000000, 52500000, 15000, 38));
  expect(await sample(signal)).toMatchObject({
    diskBusyPercent: 75,
    diskLatencyMs: 0.25,
  });
});

it("keeps WDDM and pagefile measurements when a Windows disk counter is unavailable", async () => {
  const { files, probes } = fixture("win32");
  const sample = createMachineSampler(probes);

  files.set(
    "powershell.exe",
    JSON.stringify({
      gpu: 33,
      vram: 10,
      swapUsed: 0,
      swapTotal: 0,
      disks: [{ Name: "D:" }],
    }),
  );
  expect(await sample(signal)).toMatchObject({
    gpuPercent: 33,
    vramUsedBytes: 10,
    vramTotalBytes: null,
    swapUsedBytes: 0,
    swapTotalBytes: 0,
    diskBusyPercent: null,
    diskLatencyMs: null,
  });
});

it("leaves missing, invalid and failed readings unknown and never reuses stale fields", async () => {
  const { files, probes } = fixture("win32");

  const sample = createMachineSampler({
    ...probes,
    volume: async () => {
      throw new Error("offline");
    },
  });

  files.set("powershell.exe", "invalid");
  files.set("nvidia-smi.exe", "[N/A], 42, 100");
  expect(await sample(signal)).toMatchObject({
    gpuPercent: null,
    vramUsedBytes: 42 * mib,
  });
  files.set("nvidia-smi.exe", "101, N/A, ");
  expect(await sample(signal)).toMatchObject({
    gpuPercent: null,
    vramUsedBytes: null,
    vramTotalBytes: null,
    swapUsedBytes: null,
    swapTotalBytes: null,
    memoryPressurePercent: null,
    diskFreeBytes: null,
    diskTotalBytes: null,
    memoryUsedBytes: 896,
    cpuPercent: null,
  });
});

it("rejects cancellation before sampling or recording partial baselines", async () => {
  const { probes, tick } = fixture("linux");
  const stop = new AbortController();

  const sample = createMachineSampler({
    ...probes,
    read: async () => {
      stop.abort();

      return "";
    },
  });

  await expect(sample(stop.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  tick();
  await expect(sample(stop.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect((await sample(signal)).cpuPercent).toBeNull();
});
