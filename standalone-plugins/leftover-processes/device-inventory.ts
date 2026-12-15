import { appleTarget, androidTarget } from "./device-identity";
import type { Backend, Device, DeviceInventory } from "./device-contract";
import type { ProcessRow } from "./process-table";

export function deviceKind(comm: string): Backend | null {
  if (/(?:^|\/)launchd_sim$/.test(comm)) return "apple";

  if (/\/(?:emulator|emulator\/qemu\/[^/]+)\/(?:qemu-system-[^/]+|emulator)$/.test(comm))
    return "android";

  return null;
}

type Row = { pid: number; ppid: number; details: { comm: string } | null };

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
  return deviceGroups(rows).protectedIds;
}

export function inventory(
  rows: readonly ProcessRow[],
  footprints: ReadonlyMap<number, number>,
): DeviceInventory {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const devices: Device[] = [];
  const failures: string[] = [];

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

  return { devices, failures: [...new Set(failures)] };
}
