// @vitest-environment jsdom

import {
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { OmnyoDesktopInfo } from "@omnyo/desktop-contract";
import type { HostMacosPermissionsResponse } from "@omnyo/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MacosPermissionsActionClient } from "@/hooks/queries/macos-permissions-queries";
import {
  createNoopDesktopBrowserApi,
  createOmnyoDesktopApi,
} from "@/test/omnyo-desktop-test-utils";
import { MacosPermissionsSection } from "./MacosPermissionsSection";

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

afterEach(() => {
  cleanup();
  delete window.omnyoDesktop;
});

describe("MacosPermissionsSection", () => {
  it("renders granted status and signed app attribution without warnings", () => {
    render(
      <MacosPermissionsSection
        hostId="host_mac"
        hostName="Mac Pro"
        isThisMachine
        permissions={makePermissions()}
      />,
    );

    expect(screen.getByText("Granted")).toBeTruthy();
    expect(screen.getByText("Signed app")).toBeTruthy();
    expect(screen.queryByText("Background service switch needed.")).toBeNull();
    expect(screen.queryByText("Server restart needed.")).toBeNull();
  });

  it("opens System Settings via desktop IPC or server RPC on this machine and hides it remotely", async () => {
    const openMacosPrivacySettings = vi.fn();
    const onRecheck = vi.fn();

    window.omnyoDesktop = createOmnyoDesktopApi(desktopInfo, {
      ...createNoopDesktopBrowserApi(),
      openMacosPrivacySettings,
    });

    const denied = makePermissions({
      overall: "needsAttention",
      fullDiskAccess: { status: "denied" },
    });

    const { rerender } = render(
      <MacosPermissionsSection
        hostId="host_mac"
        hostName="Mac Pro"
        isThisMachine
        permissions={denied}
        onRecheck={onRecheck}
      />,
    );

    expect(screen.getByText("Required")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Open System Settings" }),
    );
    expect(openMacosPrivacySettings).toHaveBeenCalledWith("fullDiskAccess");

    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(onRecheck).toHaveBeenCalledOnce();

    rerender(
      <MacosPermissionsSection
        hostId="host_remote"
        hostName="Remote Mac"
        isThisMachine={false}
        permissions={denied}
        onRecheck={onRecheck}
        hostsApi={{}}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Open System Settings" }),
    ).toBeNull();

    delete window.omnyoDesktop;
    const serverOpenSettings = vi.fn().mockResolvedValue({ opened: true });

    rerender(
      <MacosPermissionsSection
        hostId="host_mac"
        hostName="Mac Pro"
        isThisMachine
        permissions={denied}
        onRecheck={onRecheck}
        hostsApi={{ openMacosPrivacySettings: serverOpenSettings }}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Open System Settings" }),
    );
    await waitFor(() =>
      expect(serverOpenSettings).toHaveBeenCalledWith({
        hostId: "host_mac",
        permission: "fullDiskAccess",
      }),
    );
  });

  it("triggers 1-click LaunchAgent repair and renders caught issues with dismiss", async () => {
    const repairMacosLaunchAgent = vi
      .fn()
      .mockResolvedValueOnce({
        status: "scheduled_when_idle",
        activeThreadCount: 2,
        plistPath:
          "/Users/alex/Library/LaunchAgents/app.omnyo.coordinator.plist",
        label: "app.omnyo.coordinator",
        appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      })
      .mockResolvedValueOnce({
        status: "restarting",
        activeThreadCount: 2,
        plistPath:
          "/Users/alex/Library/LaunchAgents/app.omnyo.coordinator.plist",
        label: "app.omnyo.coordinator",
        appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
      });

    const dismissMacosPermissionIssue = vi
      .fn()
      .mockResolvedValue({ dismissed: 1 });

    const hostsApi: MacosPermissionsActionClient = {
      repairMacosLaunchAgent,
      dismissMacosPermissionIssue,
      openMacosPrivacySettings: vi.fn().mockResolvedValue({ opened: true }),
    };

    const { rerender } = render(
      <MacosPermissionsSection
        hostId="host_mac"
        hostName="Mac Pro"
        isThisMachine
        permissions={makePermissions({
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
          caughtIssues: [
            {
              permission: "accessibility",
              source: "command",
              summary: "Accessibility permission blocked",
              detail:
                "macOS denied Accessibility access required to inspect UI elements.",
              targetPath: null,
              threadId: "thr_1",
              detectedAt: "2026-12-09T19:00:00.000Z",
              occurrenceCount: 3,
            },
          ],
        })}
        hostsApi={hostsApi}
      />,
    );

    expect(screen.getByText("Needs switch")).toBeTruthy();
    expect(screen.getByText("Background service switch needed.")).toBeTruthy();
    expect(screen.getByText("Recent blocked permissions")).toBeTruthy();
    expect(screen.getByText("Accessibility")).toBeTruthy();
    expect(screen.getByText("3×")).toBeTruthy();
    expect(screen.queryByText(/migrate-macos-coordinator-tcc/u)).toBeNull();

    fireEvent.click(
      screen.getAllByRole("button", { name: "Fix background service" })[0]!,
    );

    await waitFor(() =>
      expect(repairMacosLaunchAgent).toHaveBeenCalledWith({
        hostId: "host_mac",
        mode: "auto",
      }),
    );

    expect(await screen.findByText("Queued for idle")).toBeTruthy();

    fireEvent.click(screen.getAllByRole("button", { name: "Restart now" })[0]!);
    await waitFor(() =>
      expect(repairMacosLaunchAgent).toHaveBeenLastCalledWith({
        hostId: "host_mac",
        mode: "now",
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() =>
      expect(dismissMacosPermissionIssue).toHaveBeenCalledWith({
        hostId: "host_mac",
        permission: "accessibility",
      }),
    );

    rerender(
      <MacosPermissionsSection
        hostId="host_mac"
        hostName="Mac Pro"
        isThisMachine
        permissions={makePermissions({
          overall: "needsAttention",
          fullDiskAccess: { status: "granted" },
          launchAgentAttribution: {
            status: "appBundle",
            plistPath:
              "/Users/alex/Library/LaunchAgents/app.omnyo.coordinator.plist",
            label: "app.omnyo.coordinator",
            currentProgram: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
            appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
            appBundleInstalled: true,
            plistUpdatedPendingRestart: false,
            canRepairInApp: false,
          },
        })}
        hostsApi={hostsApi}
      />,
    );

    expect(screen.getByText("Signed app")).toBeTruthy();
  });

  it("renders inline drag tile only for this local desktop machine and dismisses helper once ready", () => {
    const startMacosAppBundleDrag = vi.fn();
    const revealMacosAppBundle = vi.fn();
    const dismissMacosPermissionHelper = vi.fn();

    window.omnyoDesktop = createOmnyoDesktopApi(desktopInfo, {
      ...createNoopDesktopBrowserApi(),
      startMacosAppBundleDrag,
      revealMacosAppBundle,
      dismissMacosPermissionHelper,
    });

    const { rerender } = render(
      <MacosPermissionsSection
        hostId="host_mac"
        hostName="Mac Pro"
        isThisMachine
        permissions={makePermissions({
          overall: "needsAttention",
          fullDiskAccess: { status: "denied" },
        })}
      />,
    );

    const tile = screen.getByTestId("macos-app-drag-tile");
    fireEvent(tile, createEvent.dragStart(tile));
    expect(startMacosAppBundleDrag).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Show in Finder" }));
    expect(revealMacosAppBundle).toHaveBeenCalledTimes(1);

    rerender(
      <MacosPermissionsSection
        hostId="host_mac"
        hostName="Remote Mac"
        isThisMachine={false}
        permissions={makePermissions({
          overall: "needsAttention",
          fullDiskAccess: { status: "denied" },
        })}
      />,
    );

    expect(screen.queryByTestId("macos-app-drag-tile")).toBeNull();

    rerender(
      <MacosPermissionsSection
        hostId="host_mac"
        hostName="Mac Pro"
        isThisMachine
        permissions={makePermissions({
          overall: "ready",
          fullDiskAccess: { status: "granted" },
        })}
      />,
    );

    expect(dismissMacosPermissionHelper).toHaveBeenCalledTimes(1);
  });

  it("polls onRecheck after Open System Settings and stops once granted", () => {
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

      const { rerender } = render(
        <MacosPermissionsSection
          hostId="host_mac"
          hostName="Mac Pro"
          isThisMachine
          permissions={makePermissions({
            overall: "needsAttention",
            fullDiskAccess: { status: "denied" },
          })}
          onRecheck={onRecheck}
        />,
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Open System Settings" }),
      );
      expect(openMacosPrivacySettings).toHaveBeenCalledWith("fullDiskAccess");

      vi.advanceTimersByTime(2_000);
      expect(onRecheck).toHaveBeenCalledTimes(1);

      rerender(
        <MacosPermissionsSection
          hostId="host_mac"
          hostName="Mac Pro"
          isThisMachine
          permissions={makePermissions({
            overall: "ready",
            fullDiskAccess: { status: "granted" },
          })}
          onRecheck={onRecheck}
        />,
      );

      expect(dismissMacosPermissionHelper).toHaveBeenCalled();

      onRecheck.mockClear();
      vi.advanceTimersByTime(6_000);
      expect(onRecheck).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
