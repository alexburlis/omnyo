import { expect, it } from "vitest";
import { HIGH_MEMORY_SIMULATOR_BYTES, inventory, protectedPids } from "../device-inventory";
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

it("flags high-memory idle iOS Simulator trees and standalone CoreSimulator daemons as advisory only", () => {
  const simRows = [
    row(
      100,
      1,
      "launchd_sim",
      "launchd_sim /a/CoreSimulator/Devices/AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE/data/var/run/launchd_bootstrap.plist",
    ),
    row(101, 100, "SpringBoard"),
    row(
      102,
      1,
      "com.apple.CoreSimulator.CoreSimulatorService",
      "/Library/Developer/PrivateFrameworks/CoreSimulator.framework/Versions/A/XPCServices/com.apple.CoreSimulator.CoreSimulatorService.xpc/Contents/MacOS/com.apple.CoreSimulator.CoreSimulatorService",
    ),
    row(110, 1, "xcodebuild", "xcodebuild test -scheme App"),
    row(
      111,
      110,
      "launchd_sim",
      "launchd_sim /a/CoreSimulator/Devices/11111111-BBBB-CCCC-DDDD-EEEEEEEEEEEE/data/var/run/launchd_bootstrap.plist",
    ),
  ];

  const found = inventory(
    simRows,
    new Map([
      [100, 300 * 1024 * 1024],
      [101, 300 * 1024 * 1024],
      [102, HIGH_MEMORY_SIMULATOR_BYTES],
      [111, HIGH_MEMORY_SIMULATOR_BYTES],
    ]),
  );

  const idleSim = found.devices.find((d) => d.pid === 100);
  const activeSim = found.devices.find((d) => d.pid === 111);

  expect(idleSim?.advisory).toMatchObject({
    kind: "explicit-user-shutdown",
    processCount: 2,
    memoryBytes: 600 * 1024 * 1024,
  });
  expect(activeSim?.advisory).toBeUndefined();

  expect(found.simulatorAdvisories).toHaveLength(1);
  expect(found.simulatorAdvisories?.[0]).toMatchObject({
    kind: "explicit-user-shutdown",
    processCount: 1,
    pids: [102],
  });

  // CoreSimulator service and launchd_sim trees stay protected from generic auto-kill.
  expect(protectedPids(simRows).has(100)).toBe(true);
  expect(protectedPids(simRows).has(101)).toBe(true);
  expect(protectedPids(simRows).has(102)).toBe(true);

  const summary = inspectionSummary({
    hosts: [{ status: "ok", failures: [], inventory: found }],
    processCount: 0,
    memoryBytes: 0,
  });

  expect(summary).toContain("2 simulator advisories (manual shutdown only)");
});
