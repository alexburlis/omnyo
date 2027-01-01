// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Provider } from "jotai";
import type { OmnyoDesktopInfo } from "@omnyo/desktop-contract";
import type { HostMacosPermissionsResponse } from "@omnyo/server-contract";
import { makeHost } from "@omnyo/test-helpers/domain-fixtures";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SETTINGS_RECOVERY_POLL_INTERVAL_MS,
  type MacosPermissionsActionClient,
} from "@/hooks/queries/macos-permissions-queries";
import { MacosPermissionsSection } from "@/components/settings/MacosPermissionsSection";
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

  it("advances immediately to the next alert in this chat and returns on failure", async () => {
    const dismiss = createDeferredPromise<{ dismissed: number }>();

    const issue = {
      permission: "microphone" as const,
      source: "command" as const,
      summary: "Microphone blocked",
      detail: "Microphone access denied",
      targetPath: null,
      threadId: "thr_here",
      detectedAt: "2026-12-09T19:05:00.000Z",
      occurrenceCount: 1,
    };

    const permissions = makePermissions({
      caughtIssues: [
        issue,
        {
          ...issue,
          permission: "accessibility",
          threadId: "thr_elsewhere",
          detail: "Other chat",
        },
        {
          ...issue,
          permission: "automation",
          detail: "Automation access denied",
        },
      ],
    });

    render(
      <Provider>
        <MemoryRouter>
          <MacosPermissionsCatcherBannerView
            alert={{ host: macHost, issue, permissions }}
            isThisMachine
            onRecheck={vi.fn()}
            hostsApi={{ dismissMacosPermissionIssue: () => dismiss.promise }}
          />
        </MemoryRouter>
      </Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.getByText("Automation access denied")).toBeTruthy();
    expect(screen.queryByText("Other chat")).toBeNull();
    await act(async () => dismiss.reject(new Error("Still blocked")));
    expect(screen.getByText("Microphone access denied")).toBeTruthy();
  });

  it("shares dismissal and rollback with Settings and keeps newer occurrences visible", async () => {
    const first = createDeferredPromise<{ dismissed: number }>();
    const retry = createDeferredPromise<{ dismissed: number }>();

    const dismissMacosPermissionIssue = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(retry.promise);

    const onRecheck = vi.fn();

    const banner = (occurrenceCount: number) => {
      const issue = {
        permission: "automation" as const,
        source: "command" as const,
        summary: "Automation blocked",
        detail: "Denied",
        targetPath: null,
        threadId: "thr_here",
        detectedAt: "2026-12-09T19:05:00.000Z",
        occurrenceCount,
      };

      const permissions = makePermissions({ caughtIssues: [issue] });

      return (
        <Provider>
          <MemoryRouter>
            <MacosPermissionsCatcherBannerView
              alert={{ host: macHost, issue, permissions }}
              isThisMachine
              onRecheck={onRecheck}
              hostsApi={{ dismissMacosPermissionIssue }}
            />
            <MacosPermissionsSection
              hostId={macHost.id}
              hostName={macHost.name}
              isThisMachine
              permissions={permissions}
              onRecheck={onRecheck}
              hostsApi={{ dismissMacosPermissionIssue }}
            />
          </MemoryRouter>
        </Provider>
      );
    };

    const { rerender } = render(banner(1));

    const dismiss = () =>
      fireEvent.click(
        within(
          screen.getByTestId("macos-permissions-catcher-banner"),
        ).getByRole("button", { name: "Dismiss" }),
      );

    expect(screen.getAllByRole("button", { name: "Dismiss" })).toHaveLength(2);
    dismiss();
    expect(screen.queryByTestId("macos-permissions-catcher-banner")).toBeNull();
    expect(screen.queryByText("Recent blocked permissions")).toBeNull();
    await act(async () => first.reject(new Error("Host offline")));
    expect(screen.getByRole("alert").textContent).toContain("Host offline");
    expect(screen.getByText("Recent blocked permissions")).toBeTruthy();
    dismiss();
    expect(screen.queryByTestId("macos-permissions-catcher-banner")).toBeNull();
    rerender(banner(2));
    expect(screen.getAllByRole("button", { name: "Dismiss" })).toHaveLength(2);
    await act(async () => retry.resolve({ dismissed: 1 }));
    expect(screen.getAllByRole("button", { name: "Dismiss" })).toHaveLength(2);
    expect(onRecheck).toHaveBeenCalledOnce();
  });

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
    expect(screen.queryByTestId("macos-permissions-catcher-banner")).toBeNull();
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
    fireEvent.click(screen.getByRole("button", { name: "Force restart" }));
    expect(repairMacosLaunchAgent).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Restart now" }));
    expect(repairMacosLaunchAgent).toHaveBeenLastCalledWith({
      hostId: macHost.id,
      mode: "now",
    });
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

      vi.advanceTimersByTime(SETTINGS_RECOVERY_POLL_INTERVAL_MS);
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
      vi.advanceTimersByTime(SETTINGS_RECOVERY_POLL_INTERVAL_MS * 3);
      expect(onRecheck).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
