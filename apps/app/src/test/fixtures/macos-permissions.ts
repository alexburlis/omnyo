import type { HostMacosPermissionsResponse } from "@omnyo/server-contract";
import { makeHost } from "@omnyo/test-helpers/domain-fixtures";

export function makePermissions(
  overrides: Partial<HostMacosPermissionsResponse> = {},
): HostMacosPermissionsResponse {
  return {
    platform: "darwin",
    checkedAt: "2026-12-09T12:00:00.000Z",
    overall: "ready",
    fullDiskAccess: { status: "granted" },
    launchAgentAttribution: {
      status: "appBundle",
      plistPath: "/Users/alex/Library/LaunchAgents/app.omnyo.coordinator.plist",
      label: "app.omnyo.coordinator",
      currentProgram: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      appBundleInstalled: true,
      plistUpdatedPendingRestart: false,
      canRepairInApp: false,
    },
    caughtIssues: [],
    launchAgentRepair: {
      pendingWhenIdle: false,
      activeThreadCount: 0,
    },
    ...overrides,
  };
}

export function makeServiceRestart(name = "Mac Pro", queued = false) {
  return {
    host: makeHost({ id: "host_" + name.replaceAll(" ", "_"), name }),
    permissions: makePermissions({
      overall: "needsAttention",
      launchAgentAttribution: {
        ...makePermissions().launchAgentAttribution,
        plistUpdatedPendingRestart: true,
        canRepairInApp: true,
      },
      launchAgentRepair: {
        pendingWhenIdle: queued,
        activeThreadCount: queued ? 1 : 0,
      },
    }),
  };
}
