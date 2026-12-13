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

  const issue = {
    permission: "automation" as const,
    source: "command" as const,
    summary: "Automation permission blocked",
    detail: "macOS denied Apple Events control.",
    targetPath: null,
    threadId: "thr_here",
    detectedAt: "2026-12-09T19:05:00.000Z",
    occurrenceCount: 1,
  };

  it("keeps static checks, unassigned denials and other chats out of the current chat", () => {
    for (const caughtIssues of [
      [],
      [{ ...issue, threadId: null }],
      [{ ...issue, threadId: "thr_other" }],
    ]) {
      expect(
        selectActiveMacosPermissionsAlert(
          macHost,
          makePermissions({ caughtIssues }),
          "thr_here",
        ),
      ).toBeNull();
    }
  });

  it("finds the matching denial even when a newer one is first", () => {
    const permissions = makePermissions({
      caughtIssues: [
        { ...issue, permission: "microphone", threadId: "thr_other" },
        issue,
      ],
    });

    expect(
      selectActiveMacosPermissionsAlert(macHost, permissions, "thr_here")
        ?.issue,
    ).toEqual(issue);
    expect(
      selectActiveMacosPermissionsAlert(
        { ...macHost, status: "disconnected" },
        permissions,
        "thr_here",
      ),
    ).toBeNull();
  });
});

describe("MacosPermissionsCatcherBannerView", () => {
  const macHost = makeHost({ id: "host_mac", name: "Mac Pro" });

  it("opens the affected machine’s privacy pane without the desktop drag sheet and triggers 1-click LaunchAgent repair", async () => {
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

    const openOnHost = vi.fn().mockResolvedValue({ opened: true });

    const hostsApi: MacosPermissionsActionClient = {
      openMacosPrivacySettings: openOnHost,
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
            host: macHost,
            permissions,
            issue: permissions.caughtIssues[0]!,
          }}
          isThisMachine
          onRecheck={vi.fn()}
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
    expect(openOnHost).toHaveBeenCalledWith({
      hostId: macHost.id,
      permission: "filesAndFolders",
    });
    expect(openMacosPrivacySettings).not.toHaveBeenCalled();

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

  it("offers an idle restart before asking for access again after an app update", async () => {
    const repairMacosLaunchAgent = vi
      .fn()
      .mockResolvedValue({ status: "scheduled_when_idle" });

    const permissions = makePermissions({
      launchAgentAttribution: {
        ...makePermissions().launchAgentAttribution,
        plistUpdatedPendingRestart: true,
        canRepairInApp: true,
      },
    });

    render(
      <MemoryRouter>
        <MacosPermissionsCatcherBannerView
          alert={{
            host: macHost,
            permissions,
            issue: {
              permission: "fullDiskAccess",
              source: "tool",
              summary: "Access denied",
              detail: "Protected folder unavailable.",
              threadId: "thr_here",
              targetPath: null,
              detectedAt: permissions.checkedAt,
              occurrenceCount: 1,
            },
          }}
          isThisMachine
          hostsApi={{
            openMacosPrivacySettings: vi.fn(),
            repairMacosLaunchAgent,
          }}
          onRecheck={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(
      screen.queryByRole("button", { name: "Open System Settings" }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Restart background service" }),
    );
    expect(repairMacosLaunchAgent).toHaveBeenCalledWith({
      hostId: macHost.id,
      mode: "auto",
    });
    expect(
      await screen.findByText(/will restart when chats finish/),
    ).toBeTruthy();
    expect(repairMacosLaunchAgent).toHaveBeenCalledTimes(1);
  });

  const protectedFolderIssue = {
    permission: "fullDiskAccess" as const,
    source: "tool" as const,
    summary: "Access denied",
    detail: "Protected folder unavailable.",
    threadId: "thr_here",
    targetPath: null,
    detectedAt: makePermissions().checkedAt,
    occurrenceCount: 1,
  };

  it("routes a guided worker to its own setup instead of requesting a direct restart", () => {
    const permissions = makePermissions({
      workerSetup: "waitingForIdle",
      launchAgentAttribution: {
        ...makePermissions().launchAgentAttribution,
        status: "standaloneNode",
        canRepairInApp: true,
      },
    });

    render(
      <MemoryRouter>
        <MacosPermissionsCatcherBannerView
          alert={{ host: macHost, permissions, issue: protectedFolderIssue }}
          isThisMachine={false}
          hostsApi={{
            openMacosPrivacySettings: vi.fn(),
            repairMacosLaunchAgent: vi.fn(),
          }}
          onRecheck={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(
      screen
        .getByRole("link", { name: "Review permissions" })
        .getAttribute("href"),
    ).toBe("/settings/machines/host_mac#macos-permissions");
    expect(
      screen.queryByRole("button", { name: "Fix background service" }),
    ).toBeNull();
  });

  it("links a worker missing Omnyo.app to its own permission section without opening this Mac", () => {
    const openMacosPrivacySettings = vi.fn();

    const permissions = makePermissions({
      launchAgentAttribution: {
        ...makePermissions().launchAgentAttribution,
        status: "standaloneNode",
        appBundleInstalled: false,
        appBundlePath: null,
        currentProgram: "/usr/bin/node",
      },
    });

    render(
      <MemoryRouter>
        <MacosPermissionsCatcherBannerView
          alert={{ host: macHost, permissions, issue: protectedFolderIssue }}
          isThisMachine={false}
          hostsApi={{ openMacosPrivacySettings }}
          onRecheck={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(
      screen
        .getByRole("link", { name: "Review permissions" })
        .getAttribute("href"),
    ).toBe("/settings/machines/host_mac#macos-permissions");
    expect(screen.getByText(/Install Omnyo/)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Fix background service" }),
    ).toBeNull();
    expect(openMacosPrivacySettings).not.toHaveBeenCalled();
  });

  it("stops recovery polling without touching desktop guidance when Screen Recording becomes granted", () => {
    vi.useFakeTimers();

    try {
      const openMacosPrivacySettings = vi
        .fn()
        .mockResolvedValue({ opened: true });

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
              host: macHost,
              permissions: deniedPermissions,
              issue: screenRecordingIssue,
            }}
            isThisMachine
            hostsApi={{ openMacosPrivacySettings }}
            onRecheck={onRecheck}
          />
        </MemoryRouter>,
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Open System Settings" }),
      );
      expect(openMacosPrivacySettings).toHaveBeenCalledWith({
        hostId: macHost.id,
        permission: "screenRecording",
      });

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
              host: macHost,
              permissions: grantedPermissions,
              issue: screenRecordingIssue,
            }}
            isThisMachine
            hostsApi={{ openMacosPrivacySettings }}
            onRecheck={onRecheck}
          />
        </MemoryRouter>,
      );

      expect(dismissMacosPermissionHelper).not.toHaveBeenCalled();

      onRecheck.mockClear();
      vi.advanceTimersByTime(6_000);
      expect(onRecheck).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
