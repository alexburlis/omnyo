import { appleTarget, androidTarget } from "./device-identity";
import type {
  Backend,
  Device,
  DeviceInventory,
  StandaloneSimulatorAdvisory,
} from "./device-contract";
import type { ProcessRow } from "./process-table";

export const HIGH_MEMORY_SIMULATOR_BYTES = 512 * 1024 * 1024;

export const TOTAL_HIGH_MEMORY_SIMULATOR_BYTES = 1024 * 1024 * 1024;

const SIMULATOR_SHUTDOWN_REASON =
  "High-memory idle iOS Simulator tree (explicit user shutdown only; never auto-killed). Shut down in Xcode or run xcrun simctl shutdown all when idle.";

const ACTIVE_XCODE_PATTERN = /\b(?:xcodebuild|xctest|testmanagerd|simctl)\b/;

export function deviceKind(comm: string): Backend | null {
  if (/(?:^|\/)launchd_sim$/.test(comm)) return "apple";

  if (/\/(?:emulator|emulator\/qemu\/[^/]+)\/(?:qemu-system-[^/]+|emulator)$/.test(comm))
    return "android";

  return null;
}

type Row = {
  pid: number;
  ppid: number;
  details: { comm: string; command?: string } | null;
};

function isCoreSimulatorRow(row: Row): boolean {
  const comm = row.details?.comm ?? "";
  const command = row.details?.command ?? "";

  return (
    /(?:^|\/)CoreSimulator/.test(comm) ||
    /\/CoreSimulator\//.test(command) ||
    /CoreSimulator\.CoreSimulatorService/.test(command)
  );
}

function isActiveXcodeRow(row: Row): boolean {
  const comm = row.details?.comm ?? "";
  const command = row.details?.command ?? "";

  return ACTIVE_XCODE_PATTERN.test(comm) || ACTIVE_XCODE_PATTERN.test(command);
}

function hasActiveXcodeOwner(members: readonly number[], byPid: ReadonlyMap<number, Row>): boolean {
  for (const pid of members) {
    let current = byPid.get(pid);
    const visited = new Set<number>();

    while (current && current.pid > 1 && !visited.has(current.pid)) {
      visited.add(current.pid);

      if (isActiveXcodeRow(current)) return true;
      current = byPid.get(current.ppid);
    }
  }

  return false;
}

export function deviceGroups(rows: readonly Row[]) {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const groups = new Map<number, number[]>();
  const protectedIds = new Set<number>();

  for (const r of rows) {
    if (!deviceKind(r.details?.comm ?? "")) continue;
    groups.set(r.pid, []);
    let parent: Row | undefined = r;

    while (parent && parent.pid > 1 && !protectedIds.has(parent.pid)) {
      protectedIds.add(parent.pid);
      parent = byPid.get(parent.ppid);
    }
  }

  for (const r of rows) {
    let p: Row | undefined = r;
    const visited = new Set<number>();

    while (p && p.pid > 1 && !visited.has(p.pid)) {
      visited.add(p.pid);
      const group = groups.get(p.pid);

      if (group) {
        group.push(r.pid);
        protectedIds.add(r.pid);
        break;
      }

      p = byPid.get(p.ppid);
    }
  }

  return { groups, protectedIds };
}

export function protectedPids(rows: readonly Row[]) {
  const { protectedIds } = deviceGroups(rows);

  for (const r of rows) {
    if (isCoreSimulatorRow(r)) protectedIds.add(r.pid);
  }

  return protectedIds;
}

export type InventoryOptions = {
  highMemorySimulatorBytes?: number;
  totalHighMemorySimulatorBytes?: number;
};

export function inventory(
  rows: readonly ProcessRow[],
  footprints: ReadonlyMap<number, number>,
  options: InventoryOptions = {},
): DeviceInventory {
  const highMemorySimulatorBytes = options.highMemorySimulatorBytes ?? HIGH_MEMORY_SIMULATOR_BYTES;

  const totalHighMemorySimulatorBytes =
    options.totalHighMemorySimulatorBytes ?? TOTAL_HIGH_MEMORY_SIMULATOR_BYTES;

  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const devices: Device[] = [];
  const failures: string[] = [];
  const groupedPids = new Set<number>();

  for (const [pid, members] of deviceGroups(rows).groups) {
    const root = byPid.get(pid);

    if (!root?.details) continue;
    const backend = deviceKind(root.details.comm);

    if (!backend) continue;

    let memory = 0,
      measured = 0,
      unknown = false,
      keep = false;

    for (const member of members) {
      groupedPids.add(member);
      const p = byPid.get(member);

      if (p?.keepRequested) keep = true;
      const footprint = footprints.get(member);

      if (footprint !== undefined) measured++;
      const bytes = footprint ?? p?.details?.rssBytes;

      if (bytes === undefined) unknown = true;
      else memory += bytes;
    }

    if (unknown) failures.push(backend);
    const deviceId = (backend === "apple" ? appleTarget : androidTarget)(root.details.command);

    if (!deviceId) failures.push(backend);

    const device: Device = {
      pid,
      startedAt: root.startedAt,
      backend,
      members,
      keep,
      memoryBytes: unknown ? null : memory,
      source: unknown
        ? "unknown"
        : measured === 0
          ? "rss"
          : measured === members.length
            ? "footprint"
            : "mixed",
    };

    if (deviceId) device.deviceId = deviceId;
    devices.push(device);
  }

  const standaloneSimRows = rows.filter(
    (r) => r.details !== null && !groupedPids.has(r.pid) && isCoreSimulatorRow(r),
  );

  let standaloneSimBytes = 0;

  for (const row of standaloneSimRows) {
    standaloneSimBytes += footprints.get(row.pid) ?? row.details?.rssBytes ?? 0;
  }

  const appleDevices = devices.filter((d) => d.backend === "apple");

  const totalAppleBytes =
    appleDevices.reduce((sum, d) => sum + (d.memoryBytes ?? 0), 0) + standaloneSimBytes;

  const totalExceeded = totalAppleBytes >= totalHighMemorySimulatorBytes;

  for (const device of appleDevices) {
    if (device.keep || device.memoryBytes === null) continue;

    if (hasActiveXcodeOwner(device.members, byPid)) continue;

    if (device.memoryBytes >= highMemorySimulatorBytes || totalExceeded) {
      device.advisory = {
        kind: "explicit-user-shutdown",
        reason: SIMULATOR_SHUTDOWN_REASON,
        processCount: device.members.length,
        memoryBytes: device.memoryBytes,
      };
    }
  }

  const simulatorAdvisories: StandaloneSimulatorAdvisory[] = [];

  if (
    standaloneSimRows.length > 0 &&
    !standaloneSimRows.some((row) => row.keepRequested) &&
    !hasActiveXcodeOwner(
      standaloneSimRows.map((row) => row.pid),
      byPid,
    ) &&
    (standaloneSimBytes >= highMemorySimulatorBytes || totalExceeded)
  ) {
    simulatorAdvisories.push({
      kind: "explicit-user-shutdown",
      reason: SIMULATOR_SHUTDOWN_REASON,
      processCount: standaloneSimRows.length,
      memoryBytes: standaloneSimBytes,
      pids: standaloneSimRows.map((row) => row.pid),
    });
  }

  const result: DeviceInventory = {
    devices,
    failures: [...new Set(failures)],
  };

  if (simulatorAdvisories.length > 0) {
    result.simulatorAdvisories = simulatorAdvisories;
  }

  return result;
}
