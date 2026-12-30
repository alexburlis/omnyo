import {
  makePermissions,
  makeServiceRestart,
} from "@/test/fixtures/macos-permissions";
import { pendingServiceRestarts } from "./useUpdateInventory";
import { makeHost } from "@omnyo/test-helpers/domain-fixtures";
import { describe, expect, it } from "vitest";
import {
  machineAttentionIssue,
  macosPermissionsAttentionIssue,
} from "./useMachineAttention";

describe("macosPermissionsAttentionIssue", () => {
  const macHost = makeHost({ id: "host_mac", name: "Mac Pro" });

  it("ignores non-darwin, ready, offline, ephemeral, and unloaded hosts", () => {
    expect(macosPermissionsAttentionIssue(macHost, null)).toBeNull();
    expect(
      macosPermissionsAttentionIssue(macHost, makePermissions()),
    ).toBeNull();
    expect(
      macosPermissionsAttentionIssue(
        macHost,
        makePermissions({ platform: "linux", overall: "needsAttention" }),
      ),
    ).toBeNull();
    expect(
      macosPermissionsAttentionIssue(
        makeHost({ id: "host_mac", name: "Mac Pro", status: "disconnected" }),
        makePermissions({ overall: "needsAttention" }),
      ),
    ).toBeNull();
    expect(
      macosPermissionsAttentionIssue(
        makeHost({ id: "host_eph", name: "Temp", type: "ephemeral" }),
        makePermissions({ overall: "needsAttention" }),
      ),
    ).toBeNull();
  });

  it("routes an app restart to Updates alone and clears it when current", () => {
    const { permissions } = makeServiceRestart();
    const machine = { host: macHost, macosPermissions: permissions };
    expect(pendingServiceRestarts([machine])).toEqual([
      { host: macHost, permissions },
    ]);
    expect(macosPermissionsAttentionIssue(macHost, permissions)).toBeNull();
    expect(
      pendingServiceRestarts([
        { ...machine, macosPermissions: makePermissions() },
      ]),
    ).toEqual([]);
    expect(
      pendingServiceRestarts([
        { ...machine, host: makeHost({ status: "disconnected" }) },
        { ...machine, host: makeHost({ type: "ephemeral" }) },
        { ...machine, macosPermissions: { ...permissions, platform: "linux" } },
        {
          ...machine,
          macosPermissions: {
            ...permissions,
            launchAgentAttribution: {
              ...permissions.launchAgentAttribution,
              status: "standaloneNode",
            },
          },
        },
      ]),
    ).toEqual([]);
  });

  it("routes denied Full Disk Access issues to the machine settings page", () => {
    const issue = macosPermissionsAttentionIssue(
      macHost,
      makePermissions({
        overall: "needsAttention",
        fullDiskAccess: { status: "denied" },
      }),
    );

    expect(issue).toEqual({
      key: JSON.stringify([
        "host_mac",
        "macos-permissions",
        "denied",
        "appBundle",
        true,
        false,
        [],
      ]),
      label: "Check Full Disk Access on Mac Pro",
      offline: false,
      targetPath: "/settings/machines/host_mac#macos-permissions",
    });
  });

  it("re-alerts when a new dynamic runtime permission denial is caught", () => {
    const baseline = macosPermissionsAttentionIssue(
      macHost,
      makePermissions({
        overall: "needsAttention",
        fullDiskAccess: { status: "denied" },
      }),
    );

    const dynamicCaught = macosPermissionsAttentionIssue(
      macHost,
      makePermissions({
        overall: "needsAttention",
        fullDiskAccess: { status: "denied" },
        caughtIssues: [
          {
            permission: "automation",
            source: "command",
            summary: "Automation permission blocked",
            detail: "macOS denied Apple Events control.",
            targetPath: null,
            threadId: "thr_1",
            detectedAt: "2026-12-09T19:00:00.000Z",
            occurrenceCount: 1,
          },
        ],
      }),
    );

    expect(dynamicCaught?.label).toBe("Mac Pro blocked Automation");
    expect(dynamicCaught?.key).not.toBe(baseline?.key);
  });

  it("removes a dismissed warning while preserving independent permission problems", () => {
    const permissions = makePermissions({
      overall: "needsAttention",
      caughtIssues: [
        {
          permission: "automation",
          source: "command",
          summary: "Blocked",
          detail: "Permission denied.",
          targetPath: null,
          threadId: "thr_1",
          detectedAt: "2026-12-09T19:00:00.000Z",
          occurrenceCount: 1,
        },
      ],
    });

    const withRestart = {
      ...makeServiceRestart().permissions,
      caughtIssues: permissions.caughtIssues,
    };

    expect(macosPermissionsAttentionIssue(macHost, withRestart)?.label).toBe(
      "Mac Pro blocked Automation",
    );
    expect(
      macosPermissionsAttentionIssue(macHost, withRestart, () => true),
    ).toBeNull();
    expect(
      pendingServiceRestarts([
        { host: macHost, macosPermissions: withRestart },
      ]),
    ).toHaveLength(1);
    expect(
      macosPermissionsAttentionIssue(macHost, permissions, () => true),
    ).toBeNull();
    expect(
      macosPermissionsAttentionIssue(
        macHost,
        {
          ...permissions,
          fullDiskAccess: { status: "denied" },
        },
        () => true,
      )?.label,
    ).toBe("Check Full Disk Access on Mac Pro");
  });

  it("identifies the next service action and distinguishes grants in the attention key", () => {
    const both = macosPermissionsAttentionIssue(
      macHost,
      makePermissions({
        overall: "needsAttention",
        fullDiskAccess: { status: "denied" },
        launchAgentAttribution: {
          status: "standaloneNode",
          plistPath:
            "/Users/alex/Library/LaunchAgents/app.omnyo.coordinator.plist",
          label: "app.omnyo.coordinator",
          currentProgram: "/opt/homebrew/bin/node",
          appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
          appBundleInstalled: true,
          plistUpdatedPendingRestart: false,
          canRepairInApp: true,
        },
      }),
    );

    const switchOnly = macosPermissionsAttentionIssue(
      macHost,
      makePermissions({
        overall: "needsAttention",
        fullDiskAccess: { status: "granted" },
        launchAgentAttribution: {
          status: "standaloneNode",
          plistPath:
            "/Users/alex/Library/LaunchAgents/app.omnyo.coordinator.plist",
          label: "app.omnyo.coordinator",
          currentProgram: "/opt/homebrew/bin/node",
          appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
          appBundleInstalled: true,
          plistUpdatedPendingRestart: false,
          canRepairInApp: true,
        },
      }),
    );

    const pendingRestart = macosPermissionsAttentionIssue(
      macHost,
      makePermissions({
        overall: "needsAttention",
        fullDiskAccess: { status: "granted" },
        launchAgentAttribution: {
          status: "standaloneNode",
          plistPath:
            "/Users/alex/Library/LaunchAgents/app.omnyo.coordinator.plist",
          label: "app.omnyo.coordinator",
          currentProgram: "/opt/homebrew/bin/node",
          appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
          appBundleInstalled: true,
          plistUpdatedPendingRestart: true,
          canRepairInApp: true,
        },
      }),
    );

    expect(both?.label).toBe(
      "Switch the background service on Mac Pro to Omnyo.app",
    );
    expect(switchOnly?.label).toBe(
      "Switch the background service on Mac Pro to Omnyo.app",
    );
    expect(pendingRestart?.label).toBe(
      "Restart the background service on Mac Pro to apply macOS permissions",
    );
    expect(
      new Set([both?.key, switchOnly?.key, pendingRestart?.key]).size,
    ).toBe(3);
  });
});

it("routes a machine with an outdated daemon to Updates", () => {
  const host = makeHost({
    name: "Mac",
    status: "disconnected",
    lastRejectedProtocolVersion: 1,
  });

  expect(machineAttentionIssue(host)).toMatchObject({
    label: "Mac needs an update",
    targetPath: "/settings/updates",
  });
});
