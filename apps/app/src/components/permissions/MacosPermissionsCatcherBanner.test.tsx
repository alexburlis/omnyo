// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { OmnyoDesktopInfo } from "@omnyo/desktop-contract";
import type { HostMacosPermissionsResponse } from "@omnyo/server-contract";
import { makeHost } from "@omnyo/test-helpers/domain-fixtures";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MacosPermissionsActionClient } from "@/hooks/queries/macos-permissions-queries";
import {
  createNoopDesktopBrowserApi,
  createOmnyoDesktopApi,
} from "@/test/omnyo-desktop-test-utils";
import {
  MacosPermissionsCatcherBannerView,
  selectActiveMacosPermissionsAlert,
  staticMacosPermissionBannerKey,
} from "./MacosPermissionsCatcherBanner";

const desktopInfo: OmnyoDesktopInfo = {
  lastCheckedAt: null,
  latestVersion: null,
  pendingVersion: null,
  platform: "macos",
  updateAvailable: false,
  updateDownloaded: false,
  version: "1.0.0",
};

function makePermissions(
  overrides: Partial<HostMacosPermissionsResponse> = {},
): HostMacosPermissionsResponse {
  return {
    platform: "darwin",
    checkedAt: "2026-12-09T19:00:00.000Z",
    overall: "needsAttention",
    fullDiskAccess: { status: "denied" },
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

afterEach(() => {
  cleanup();
  delete window.omnyoDesktop;
});

describe("selectActiveMacosPermissionsAlert", () => {
  const macHost = makeHost({ id: "host_mac", name: "Mac Pro" });

  it("prioritizes dynamically caught issues even when static banner was dismissed", () => {
    const staticPermissions = makePermissions();

    const staticKey = staticMacosPermissionBannerKey(
      macHost.id,
      staticPermissions,
    );

    const permissionsWithCatch = makePermissions({
      caughtIssues: [
        {
          permission: "automation",
          source: "command",
          summary: "Automation permission blocked",
          detail: "macOS denied Apple Events / Automation control.",
          targetPath: null,
          threadId: "thr_1",
          detectedAt: "2026-12-09T19:05:00.000Z",
          occurrenceCount: 1,
        },
      ],
    });

    const selected = selectActiveMacosPermissionsAlert({
      hosts: [macHost],
      permissionsByHost: new Map([[macHost.id, permissionsWithCatch]]),
      dismissedStaticKeys: [staticKey],
      currentPathname: "/",
    });

    expect(selected?.kind).toBe("caught");
  });

  it("suppresses the banner when already viewing that machine's settings page", () => {
    const permissions = makePermissions();

    expect(
      selectActiveMacosPermissionsAlert({
        hosts: [macHost],
        permissionsByHost: new Map([[macHost.id, permissions]]),
        dismissedStaticKeys: [],
        currentPathname: "/settings/machines/host_mac",
      }),
    ).toBeNull();
  });
});

describe("MacosPermissionsCatcherBannerView", () => {
  const macHost = makeHost({ id: "host_mac", name: "Mac Pro" });

  it("opens the exact Desktop privacy pane and triggers 1-click LaunchAgent repair", async () => {
    const openMacosPrivacySettings = vi.fn();

    window.omnyoDesktop = createOmnyoDesktopApi(desktopInfo, {
      ...createNoopDesktopBrowserApi(),
      openMacosPrivacySettings,
    });

    const repairMacosLaunchAgent = vi.fn().mockResolvedValue({
      status: "restarting",
      activeThreadCount: 0,
      plistPath: "/Users/alex/Library/LaunchAgents/app.omnyo.coordinator.plist",
      label: "app.omnyo.coordinator",
      appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
    });

    const dismissMacosPermissionIssue = vi
      .fn()
      .mockResolvedValue({ dismissed: 1 });

    const hostsApi: MacosPermissionsActionClient = {
      repairMacosLaunchAgent,
      dismissMacosPermissionIssue,
    };

    const permissions = makePermissions({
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
      caughtIssues: [
        {
          permission: "filesAndFolders",
          source: "host_rpc",
          summary: "Files and Folders access blocked",
          detail: "Blocked accessing protected folder ~/Desktop/Invoices.",
          targetPath: "~/Desktop/Invoices",
          threadId: null,
          detectedAt: "2026-12-09T19:05:00.000Z",
          occurrenceCount: 2,
        },
      ],
    });

    render(
      <MemoryRouter>
        <MacosPermissionsCatcherBannerView
          alert={{
            kind: "caught",
            host: macHost,
            permissions,
            issue: permissions.caughtIssues[0]!,
          }}
          isThisMachine
          onRecheck={vi.fn()}
          onDismissStatic={vi.fn()}
          hostsApi={hostsApi}
        />
      </MemoryRouter>,
    );

    expect(
      screen.getByText(/Files and Folders blocked on Mac Pro/u),
    ).toBeTruthy();
    expect(
      screen.getByText(
        /Blocked accessing protected folder ~\/Desktop\/Invoices/u,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/migrate-macos-coordinator-tcc/u)).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Open System Settings" }),
    );
    expect(openMacosPrivacySettings).toHaveBeenCalledWith("filesAndFolders");

    fireEvent.click(
      screen.getByRole("button", { name: "Fix background service" }),
    );
    await waitFor(() =>
      expect(repairMacosLaunchAgent).toHaveBeenCalledWith({
        hostId: "host_mac",
        mode: "auto",
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() =>
      expect(dismissMacosPermissionIssue).toHaveBeenCalledWith({
        hostId: "host_mac",
        permission: "filesAndFolders",
      }),
    );
  });

  it("shows idle-queue state when both FDA is denied and LaunchAgent repair is queued", async () => {
    const repairMacosLaunchAgent = vi.fn().mockResolvedValue({
      status: "scheduled_when_idle",
      activeThreadCount: 2,
      plistPath: "/Users/alex/Library/LaunchAgents/app.omnyo.coordinator.plist",
      label: "app.omnyo.coordinator",
      appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
    });

    const basePermissions = makePermissions({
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
      launchAgentRepair: {
        pendingWhenIdle: false,
        activeThreadCount: 2,
      },
    });

    const { rerender } = render(
      <MemoryRouter>
        <MacosPermissionsCatcherBannerView
          alert={{
            kind: "static",
            host: macHost,
            permissions: basePermissions,
            staticKey: "k1",
          }}
          isThisMachine
          onRecheck={vi.fn()}
          onDismissStatic={vi.fn()}
          hostsApi={{ repairMacosLaunchAgent }}
        />
      </MemoryRouter>,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Fix background service" }),
    );

    await waitFor(() =>
      expect(
        screen.getByText(
          /Background service switch is queued for idle \(2 active chats\)/u,
        ),
      ).toBeTruthy(),
    );

    const restartingClient: MacosPermissionsActionClient = {
      repairMacosLaunchAgent: vi.fn().mockResolvedValue({
        status: "restarting",
        activeThreadCount: 0,
        plistPath:
          "/Users/alex/Library/LaunchAgents/app.omnyo.coordinator.plist",
        label: "app.omnyo.coordinator",
        appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      }),
    };

    rerender(
      <MemoryRouter>
        <MacosPermissionsCatcherBannerView
          alert={{
            kind: "static",
            host: macHost,
            permissions: {
              ...basePermissions,
              launchAgentRepair: {
                pendingWhenIdle: false,
                activeThreadCount: 0,
              },
            },
            staticKey: "k2",
          }}
          isThisMachine
          onRecheck={vi.fn()}
          onDismissStatic={vi.fn()}
          hostsApi={restartingClient}
        />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Restart now" }));

    await waitFor(() =>
      expect(
        screen.getByText(/Reloading background service under Omnyo\.app/u),
      ).toBeTruthy(),
    );
  });

  it("stops recovery polling and dismisses the helper when Screen Recording becomes granted", () => {
    vi.useFakeTimers();

    try {
      const openMacosPrivacySettings = vi.fn();
      const dismissMacosPermissionHelper = vi.fn();
      const onRecheck = vi.fn();

      window.omnyoDesktop = createOmnyoDesktopApi(desktopInfo, {
        ...createNoopDesktopBrowserApi(),
        openMacosPrivacySettings,
        dismissMacosPermissionHelper,
      });

      const screenRecordingIssue = {
        permission: "screenRecording" as const,
        source: "tool" as const,
        summary: "Screen Recording permission blocked",
        detail:
          "macOS denied Screen Recording access while capturing display content.",
        targetPath: null,
        threadId: "thr_1",
        detectedAt: "2026-12-10T09:25:00.000Z",
        occurrenceCount: 1,
      };

      const deniedPermissions = makePermissions({
        fullDiskAccess: { status: "granted" },
        screenRecording: { status: "denied" },
        caughtIssues: [screenRecordingIssue],
      });

      const { rerender } = render(
        <MemoryRouter>
          <MacosPermissionsCatcherBannerView
            alert={{
              kind: "caught",
              host: macHost,
              permissions: deniedPermissions,
              issue: screenRecordingIssue,
            }}
            isThisMachine
            onRecheck={onRecheck}
            onDismissStatic={vi.fn()}
          />
        </MemoryRouter>,
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Open System Settings" }),
      );
      expect(openMacosPrivacySettings).toHaveBeenCalledWith("screenRecording");

      vi.advanceTimersByTime(2_000);
      expect(onRecheck).toHaveBeenCalledTimes(1);

      const grantedPermissions = makePermissions({
        fullDiskAccess: { status: "granted" },
        screenRecording: { status: "granted" },
        caughtIssues: [screenRecordingIssue],
      });

      rerender(
        <MemoryRouter>
          <MacosPermissionsCatcherBannerView
            alert={{
              kind: "caught",
              host: macHost,
              permissions: grantedPermissions,
              issue: screenRecordingIssue,
            }}
            isThisMachine
            onRecheck={onRecheck}
            onDismissStatic={vi.fn()}
          />
        </MemoryRouter>,
      );

      expect(dismissMacosPermissionHelper).toHaveBeenCalledTimes(1);

      onRecheck.mockClear();
      vi.advanceTimersByTime(6_000);
      expect(onRecheck).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
