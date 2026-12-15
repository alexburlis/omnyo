import { expect, it } from "vitest";
import { inventory, protectedPids } from "../device-inventory";
import type { ProcessRow } from "../process-table";
import { inspectionSummary } from "../lib/inspection";

export function row(pid: number, ppid: number, comm: string, command = comm): ProcessRow {
  return {
    pid,
    ppid,
    startedAt: "start",
    cpuSeconds: 0,
    threadId: null,
    storage: null,
    keepRequested: false,
    details: { comm, command, rssBytes: 12 },
  };
}

const sdk = "/Users/test/Library/Android/sdk/emulator/qemu/darwin-aarch64/qemu-system-aarch64";

const rows = [
  row(9, 1, "node"),
  row(10, 9, sdk, sdk + " -avd medium_phone -port 5554 -secret PRIVATE"),
  row(11, 10, "helper"),
  row(
    12,
    1,
    "launchd_sim",
    "launchd_sim /a/CoreSimulator/Devices/11111111-2222-3333-4444-555555555555/data/var/run/launchd_bootstrap.plist",
  ),
  row(13, 12, "SpringBoard"),
  row(
    14,
    1,
    "launchd_sim",
    "launchd_sim /a/CoreSimulator/Devices/11111111-2222-3333-4444-555555555556/data/var/run/launchd_bootstrap.plist",
  ),
  row(20, 1, "/tmp/qemu-system-aarch64"),
];

it("reports three orphaned devices with disjoint memory and no generic stops", () => {
  const found = inventory(rows, new Map([[10, 30]]));
  expect(found.devices).toHaveLength(3);
  expect(found.devices.map((d) => d.memoryBytes)).toEqual([42, 24, 12]);
  expect([...protectedPids(rows)].sort((a, b) => a - b)).toEqual([9, 10, 11, 12, 13, 14]);
  expect(JSON.stringify(found)).not.toContain("PRIVATE");
  expect(
    inspectionSummary({
      hosts: [{ status: "ok", failures: [], inventory: found }],
      processCount: 0,
      memoryBytes: 0,
    }),
  ).toContain("3 devices");
});

it("never hides an incomplete device inspection", () => {
  expect(
    inspectionSummary({
      hosts: [{ status: "ok", failures: [], inventory: { devices: [], failures: ["apple"] } }],
      processCount: 0,
      memoryBytes: 0,
    }),
  ).toContain("incomplete");
});
