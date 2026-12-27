import { execFile } from "node:child_process";
import { parseDarwinMemoryPressure } from "./memory-pressure.js";
import { readFile, readdir, statfs } from "node:fs/promises";
import { cpus, freemem, homedir, totalmem } from "node:os";
import { win32 } from "node:path";
import { promisify } from "node:util";
import type { MachineMetrics } from "@omnyo/domain";
import { z } from "zod";

const mib = 1024 ** 2;

const execute = promisify(execFile);

const native = {
  platform: process.platform,
  cpuTimes: () => cpus().map((cpu) => cpu.times),
  now: () => performance.now(),
  memory: () => ({ total: totalmem(), free: freemem() }),
  volume: async () => {
    const { blocks, bavail, bsize } = await statfs(homedir());

    return { blocks, bavail, bsize };
  },
  read: (path: string, signal: AbortSignal) =>
    readFile(path, { encoding: "utf8", signal }),
  drmCards: () => readdir("/sys/class/drm"),
  run: async (executable: string, args: string[], signal: AbortSignal) =>
    (
      await execute(executable, args, {
        signal,
        timeout: 2500,
        killSignal: "SIGKILL",
        maxBuffer: 512 * 1024,
        windowsHide: true,
        encoding: "utf8",
      })
    ).stdout,
};

type CpuTimes = ReturnType<typeof native.cpuTimes>;

type Disk = {
  operations: number;
  transferMs: number;
  activity?: { busy: number; elapsed: number };
};

type Snapshot = {
  cpus: CpuTimes;
  disks: Map<string, Disk>;
};

function cpuUsage(
  before: CpuTimes,
  after: CpuTimes,
  platform: NodeJS.Platform,
) {
  if (before.length !== after.length) return null;

  let total = 0;
  let idle = 0;

  for (const [index, core] of after.entries()) {
    for (const key of ["idle", "user", "sys", "nice", "irq"] as const) {
      if (key === "irq" && platform === "win32") continue;

      const delta = core[key] - before[index][key];

      if (delta < 0) return null;

      if (key === "idle") idle += delta;
      total += delta;
    }
  }

  return total > 0 ? percent(((total - idle) / total) * 100) : null;
}

function diskUsage(before: Map<string, Disk>, after: Map<string, Disk>) {
  let operations = 0;
  let transferMs = 0;

  let peak:
    | { diskBusyPercent: number; diskLatencyMs: number | null }
    | undefined;

  for (const [id, current] of after) {
    const previous = before.get(id);

    if (!previous) continue;

    const count = current.operations - previous.operations;
    const duration = current.transferMs - previous.transferMs;

    if (count < 0 || duration < 0) continue;

    if (count > 0) {
      operations += count;
      transferMs += duration;
    }

    if (!previous.activity || !current.activity) continue;

    const busy = current.activity.busy - previous.activity.busy;
    const elapsed = current.activity.elapsed - previous.activity.elapsed;

    if (elapsed <= 0 || busy < 0) continue;

    const diskBusyPercent = Math.min(100, (busy / elapsed) * 100);
    const diskLatencyMs = count > 0 ? duration / count : null;

    if (
      !peak ||
      diskBusyPercent > peak.diskBusyPercent ||
      (diskBusyPercent === peak.diskBusyPercent &&
        (diskLatencyMs ?? -1) > (peak.diskLatencyMs ?? -1))
    ) {
      peak = { diskBusyPercent, diskLatencyMs };
    }
  }

  return (
    peak ?? {
      diskBusyPercent: null,
      diskLatencyMs: operations > 0 ? transferMs / operations : null,
    }
  );
}

function numeric(value?: string) {
  return value && /^\d+(?:\.\d+)?$/u.test(value) ? Number(value) : NaN;
}

function bytes(value: number) {
  const rounded = Math.round(value);

  return value >= 0 && Number.isSafeInteger(rounded) ? rounded : null;
}

function percent(value: number) {
  return value >= 0 && value <= 100 ? value : null;
}

function gpu(utilization: number, used: number, total: number) {
  return {
    gpuPercent: percent(utilization),
    vramUsedBytes: used > total ? null : bytes(used),
    vramTotalBytes: total > 0 ? bytes(total) : null,
  };
}

function busiestGpu(devices: ReturnType<typeof gpu>[]) {
  return devices.sort(
    (left, right) =>
      (right.gpuPercent ?? -1) - (left.gpuPercent ?? -1) ||
      (right.vramUsedBytes ?? -1) - (left.vramUsedBytes ?? -1),
  )[0];
}

type Run = (executable: string, args: string[]) => Promise<string>;

type Read = (path: string) => Promise<string>;

async function nvidia(run: Run, path: string) {
  const output = await run(path, [
    "--query-gpu=utilization.gpu,memory.used,memory.total",
    "--format=csv,noheader,nounits",
  ]);

  return output
    .trim()
    .split(/\r?\n/u)
    .flatMap((line) => {
      const fields = line.split(",").map((field) => numeric(field.trim()));

      return fields.length === 3
        ? [gpu(fields[0], fields[1] * mib, fields[2] * mib)]
        : [];
    });
}

async function drm(read: Read, cards: string[]) {
  return Promise.all(
    cards
      .filter((card) => /^card\d+$/u.test(card))
      .slice(0, 8)
      .map(async (card) => {
        const device = "/sys/class/drm/" + card + "/device/";

        const [busy, used, total] = await Promise.all(
          ["gpu_busy_percent", "mem_info_vram_used", "mem_info_vram_total"].map(
            async (name) => numeric((await read(device + name)).trim()),
          ),
        );

        return gpu(busy, used, total);
      }),
  );
}

async function linux(
  sources: typeof native,
  run: Run,
  read: Read,
  disks: Map<string, Disk>,
) {
  const [memory, pressure, stats, gpus, drmGpus] = await Promise.all([
    read("/proc/meminfo"),
    read("/proc/pressure/memory"),
    read("/proc/diskstats").then((raw) => ({ raw, time: sources.now() })),
    nvidia(run, "/usr/bin/nvidia-smi"),
    sources
      .drmCards()
      .then((cards) => drm(read, cards))
      .catch(() => []),
  ]);

  for (const line of stats.raw.trim().split("\n")) {
    const [, , id, ...fields] = line.trim().split(/\s+/u);

    if (!/^(?:nvme\d+n\d+|(?:sd|hd|vd|xvd)[a-z]+|mmcblk\d+)$/u.test(id))
      continue;

    const [reads, , , readMs, writes, , , writeMs, , busy] =
      fields.map(numeric);

    if (![reads, writes, readMs, writeMs, busy].every(Number.isSafeInteger))
      continue;

    disks.set(id, {
      operations: reads + writes,
      transferMs: readMs + writeMs,
      activity: { busy, elapsed: stats.time },
    });
  }

  const total = numeric(/^MemTotal:\s+(\d+) kB/mu.exec(memory)?.[1]) * 1024;

  const available =
    numeric(/^MemAvailable:\s+(\d+) kB/mu.exec(memory)?.[1]) * 1024;

  const swap = numeric(/^SwapTotal:\s+(\d+) kB/mu.exec(memory)?.[1]) * 1024;
  const free = numeric(/^SwapFree:\s+(\d+) kB/mu.exec(memory)?.[1]) * 1024;

  return {
    ...busiestGpu([...gpus, ...drmGpus]),
    memoryUsedBytes: bytes(total - available),
    memoryTotalBytes: bytes(total),
    memoryPressurePercent: percent(
      numeric(/^some avg10=([\d.]+)\s/mu.exec(pressure)?.[1]),
    ),
    swapUsedBytes: bytes(swap - free),
    swapTotalBytes: bytes(swap),
  };
}

async function mac(run: Run, disks: Map<string, Disk>) {
  const ioreg = (name: string) =>
    run("/usr/sbin/ioreg", ["-r", "-d", "1", "-c", name, "-w", "0"]);

  const [registry, storage, pressure, sysctlOutput, vm] = await Promise.all([
    ioreg("IOAccelerator"),
    ioreg("IOBlockStorageDriver"),
    run("/usr/bin/memory_pressure", ["-Q"]),
    run("/usr/sbin/sysctl", [
      "-n",
      "vm.swapusage",
      "kern.memorystatus_vm_pressure_level",
    ]),
    run("/usr/bin/vm_stat", []),
  ]);

  const sysctlLines = sysctlOutput
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const swap = sysctlLines.find((line) => line.includes("used")) ?? "";

  const kernelPressure = sysctlLines.find((line) => /^\d+$/u.test(line)) ?? "";

  const parsedKernelPressure = parseDarwinMemoryPressure(kernelPressure);

  const memoryPressureLevel =
    parsedKernelPressure.status === "observed"
      ? parsedKernelPressure.level
      : null;

  const devices = registry
    .split("\n")
    .filter((line) => line.includes('"PerformanceStatistics"'))
    .map((line) => {
      const used = numeric(/"vramUsedBytes"\s*=\s*(\d+)/u.exec(line)?.[1]);
      const free = numeric(/"vramFreeBytes"\s*=\s*(\d+)/u.exec(line)?.[1]);

      return gpu(
        numeric(/"Device Utilization %"\s*=\s*([\d.]+)/u.exec(line)?.[1]),
        used,
        used + free,
      );
    });

  for (const driver of storage.split("+-o ")) {
    const id = /\bid (0x[\da-f]+),/iu.exec(driver)?.[1];

    const operations =
      numeric(/"Operations \(Read\)"\s*=\s*(\d+)/u.exec(driver)?.[1]) +
      numeric(/"Operations \(Write\)"\s*=\s*(\d+)/u.exec(driver)?.[1]);

    const ns =
      numeric(/"Total Time \(Read\)"\s*=\s*(\d+)/u.exec(driver)?.[1]) +
      numeric(/"Total Time \(Write\)"\s*=\s*(\d+)/u.exec(driver)?.[1]);

    if (id && Number.isSafeInteger(operations) && Number.isFinite(ns)) {
      disks.set(id, { operations, transferMs: ns / 1e6 });
    }
  }

  const pageSize = numeric(/page size of (\d+) bytes/u.exec(vm)?.[1]);

  const app =
    numeric(/^Anonymous pages:\s+(\d+)\./mu.exec(vm)?.[1]) -
    numeric(/^Pages purgeable:\s+(\d+)\./mu.exec(vm)?.[1]);

  const wired = numeric(/^Pages wired down:\s+(\d+)\./mu.exec(vm)?.[1]);

  const compressed = numeric(
    /^Pages occupied by compressor:\s+(\d+)\./mu.exec(vm)?.[1],
  );

  return {
    ...busiestGpu(devices),
    memoryUsedBytes: bytes((app + wired + compressed) * pageSize),
    memoryPressurePercent: percent(
      100 -
        numeric(
          /System-wide memory free percentage:\s*(\d+)%/u.exec(pressure)?.[1],
        ),
    ),
    ...(memoryPressureLevel === null ? {} : { memoryPressureLevel }),
    swapUsedBytes: bytes(
      numeric(/\bused\s*=\s*([\d.]+)M/u.exec(swap)?.[1]) * mib,
    ),
    swapTotalBytes: bytes(
      numeric(/\btotal\s*=\s*([\d.]+)M/u.exec(swap)?.[1]) * mib,
    ),
  };
}

const windowsCounters = String.raw`
$ErrorActionPreference = 'Stop'
$metrics = @{}
try {
  $m = Get-CimInstance Win32_PerfRawData_PerfOS_Memory -Property CommittedBytes,CommitLimit
  $metrics.committed = $m.CommittedBytes
  $metrics.limit = $m.CommitLimit
} catch { $metrics.committed = $null }
try {
  $paging = @(Get-CimInstance Win32_PageFileUsage -Property CurrentUsage,AllocatedBaseSize)
  $metrics.swapUsed = 0
  $metrics.swapTotal = 0
  foreach ($page in $paging) {
    $metrics.swapUsed += $page.CurrentUsage
    $metrics.swapTotal += $page.AllocatedBaseSize
  }
} catch { $metrics.swapUsed = $metrics.swapTotal = $null }
try {
  $fields = 'Name','PercentIdleTime','PercentIdleTime_Base','AvgDiskSecPerTransfer','AvgDiskSecPerTransfer_Base','Frequency_PerfTime'
  $metrics.disks = @(Get-CimInstance Win32_PerfRawData_PerfDisk_PhysicalDisk -Property $fields -Filter "Name != '_Total'" | Select-Object -Property $fields)
} catch { $metrics.disks = $null }
if (!(Test-Path "$env:SystemRoot\System32\nvidia-smi.exe")) {
  try {
    $engines = @{}
    foreach ($engine in (Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Property Name,UtilizationPercentage)) {
      if ($null -ne $engine.UtilizationPercentage -and $engine.Name -match '^pid_\d+_(luid_.+_phys_\d+_eng_\d+)_engtype_') {
        $engines[$Matches[1]] += $engine.UtilizationPercentage
      }
    }
    $metrics.gpu = ($engines.Values | Measure-Object -Maximum).Maximum
  } catch { $metrics.gpu = $null }
  try {
    $memory = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory -Property DedicatedUsage)
    if ($memory.Count -eq 1) { $metrics.vram = $memory[0].DedicatedUsage }
  } catch { $metrics.vram = $null }
}
$metrics | ConvertTo-Json -Compress -Depth 3
`;

const counter = z.number().nonnegative();

const windowsSchema = z.object({
  committed: counter.nullish(),
  limit: counter.nullish(),
  swapUsed: counter.nullish(),
  swapTotal: counter.nullish(),
  gpu: counter.nullish(),
  vram: counter.nullish(),
  disks: z
    .array(
      z.object({
        Name: z.string(),
        PercentIdleTime: counter,
        PercentIdleTime_Base: counter,
        AvgDiskSecPerTransfer: counter,
        AvgDiskSecPerTransfer_Base: counter,
        Frequency_PerfTime: z.number().positive(),
      }),
    )
    .nullish()
    .catch(null),
});

async function windows(run: Run, disks: Map<string, Disk>) {
  const system = win32.join(
    process.env.SystemRoot ?? "C:\\Windows",
    "System32",
  );

  const [output, gpus] = await Promise.all([
    run(win32.join(system, "WindowsPowerShell", "v1.0", "powershell.exe"), [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      windowsCounters,
    ]),
    nvidia(run, win32.join(system, "nvidia-smi.exe")),
  ]);

  let data: z.infer<typeof windowsSchema>;

  try {
    data = windowsSchema.parse(JSON.parse(output));
  } catch {
    return busiestGpu(gpus) ?? {};
  }

  for (const drive of data.disks ?? []) {
    const elapsed = drive.PercentIdleTime_Base;

    disks.set(drive.Name, {
      operations: drive.AvgDiskSecPerTransfer_Base,
      transferMs:
        (drive.AvgDiskSecPerTransfer * 1000) / drive.Frequency_PerfTime,
      activity: { elapsed, busy: elapsed - drive.PercentIdleTime },
    });
  }

  return {
    ...(busiestGpu(gpus) ??
      gpu(Math.min(data.gpu ?? NaN, 100), data.vram ?? NaN, NaN)),
    memoryPressurePercent: percent(
      ((data.committed ?? NaN) / (data.limit ?? NaN)) * 100,
    ),
    swapUsedBytes: bytes((data.swapUsed ?? NaN) * mib),
    swapTotalBytes: bytes((data.swapTotal ?? NaN) * mib),
  };
}

export function createMachineSampler(overrides: Partial<typeof native> = {}) {
  const sources = { ...native, ...overrides };
  let before: Snapshot | undefined;

  return async (signal: AbortSignal): Promise<MachineMetrics> => {
    signal.throwIfAborted();

    const run: Run = (path, args) =>
      sources.run(path, args, signal).catch(() => "");

    const read: Read = (path) => sources.read(path, signal).catch(() => "");
    const current: Snapshot = { cpus: sources.cpuTimes(), disks: new Map() };
    const { total, free } = sources.memory();

    const [volume, platform] = await Promise.all([
      sources.volume().catch(() => null),
      collect(sources, run, read, current.disks),
    ]);

    signal.throwIfAborted();

    const metrics: MachineMetrics = {
      cpuPercent: before
        ? cpuUsage(before.cpus, current.cpus, sources.platform)
        : null,
      gpuPercent: null,
      vramUsedBytes: null,
      vramTotalBytes: null,
      memoryUsedBytes: total > 0 && free >= 0 ? bytes(total - free) : null,
      memoryTotalBytes: total > 0 ? bytes(total) : null,
      memoryPressurePercent: null,
      swapUsedBytes: null,
      swapTotalBytes: null,
      diskFreeBytes: volume ? bytes(volume.bavail * volume.bsize) : null,
      diskTotalBytes: volume ? bytes(volume.blocks * volume.bsize) : null,
      ...diskUsage(before?.disks ?? new Map(), current.disks),
      ...platform,
    };

    before = current;

    return metrics;
  };
}

async function collect(
  sources: typeof native,
  run: Run,
  read: Read,
  disks: Map<string, Disk>,
): Promise<Partial<MachineMetrics>> {
  switch (sources.platform) {
    case "linux":
      return linux(sources, run, read, disks);
    case "darwin":
      return mac(run, disks);
    case "win32":
      return windows(run, disks);
    default:
      return {};
  }
}
