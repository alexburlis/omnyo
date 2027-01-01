// @vitest-environment jsdom

import { createDeferredPromise } from "@omnyo/test-helpers";
import { appToast } from "@/components/ui/app-toast";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { OmnyoDesktopInfo } from "@omnyo/desktop-contract";
import type { HostMacosPermissionsResponse } from "@omnyo/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SETTINGS_RECOVERY_POLL_INTERVAL_MS,
  type MacosPermissionsActionClient,
} from "@/hooks/queries/macos-permissions-queries";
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
  vi.restoreAllMocks();
  delete window.omnyoDesktop;
});

describe("MacosPermissionsSection", () => {
  it("acknowledges a remote launch once and discards a late refusal after switching Macs", async () => {
    const pending = createDeferredPromise<{ opened: boolean }>();
    const open = vi.fn(() => pending.promise);

    const loading = vi
      .spyOn(appToast, "loading")
      .mockReturnValue("open-settings");

    const dismiss = vi.spyOn(appToast, "dismiss").mockImplementation(() => {});

    const control = (hostId: string) => (
      <MacosPermissionsSection
        hostId={hostId}
        hostName="Mac"
        isThisMachine={false}
        permissions={makePermissions({
          overall: "needsAttention",
          fullDiskAccess: { status: "denied" },
        })}
        hostsApi={{ openMacosPrivacySettings: open }}
      />
    );

    const { rerender } = render(control("mac_one"));
    const button = screen.getByRole("button", { name: "Open settings on Mac" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(loading).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
    expect(dismiss).not.toHaveBeenCalled();
    rerender(control("mac_two"));
    expect(dismiss).toHaveBeenCalledWith("open-settings");
    await act(async () => pending.reject(new Error("Cannot open on mac_one")));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("finishes setup on the selected remote Mac without opening local settings or forcing a restart", async () => {
    const openMacosPrivacySettings = vi.fn(async () => ({ opened: true }));
    const repairMacosLaunchAgent = vi.fn();
    const onRecheck = vi.fn();

    const worker = makePermissions({
      workerSetup: "available",
      fullDiskAccess: { status: "denied" },
      launchAgentAttribution: {
        ...makePermissions().launchAgentAttribution,
        status: "standaloneNode",
        appBundleInstalled: false,
      },
    });

    const props = {
      hostId: "host_air",
      hostName: "MacBook Air",
      isThisMachine: false,
      hostsApi: { openMacosPrivacySettings, repairMacosLaunchAgent },
      onRecheck,
    };

    const view = render(
      <MacosPermissionsSection {...props} permissions={worker} />,
    );

    expect(screen.getByText("Optional")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Finish setup" }));
    await waitFor(() => expect(onRecheck).toHaveBeenCalled());
    expect(openMacosPrivacySettings).toHaveBeenCalledWith({
      hostId: "host_air",
      permission: "workerSetup",
    });
    view.rerender(
      <MacosPermissionsSection
        {...props}
        permissions={{ ...worker, workerSetup: "waitingForIdle" }}
      />,
    );
    expect(screen.getByText("Waiting for idle")).toBeTruthy();
    view.rerender(
      <MacosPermissionsSection
        {...props}
        permissions={{ ...worker, workerSetup: "limited" }}
      />,
    );
    expect(screen.getByText("Setup paused")).toBeTruthy();
    expect(screen.queryByText("Command line only")).toBeNull();
    expect(screen.queryByText("Force restart")).toBeNull();
    expect(repairMacosLaunchAgent).not.toHaveBeenCalled();
  });

  it("names the standalone Worker instead of directing a paired Mac to the desktop app", () => {
    const path = "/Applications/OmnyoWorker.app/Contents/MacOS/Omnyo";

    const permissions = makePermissions({
      workerSetup: "complete",
      fullDiskAccess: { status: "denied" },
      launchAgentAttribution: {
        ...makePermissions().launchAgentAttribution,
        currentProgram: path,
        appBundlePath: path,
      },
    });

    render(
      <MacosPermissionsSection
        hostId="host_air"
        hostName="MacBook Air"
        isThisMachine={false}
        permissions={permissions}
      />,
    );
    expect(screen.getByText(/runs through Omnyo Worker/u)).toBeTruthy();
    expect(screen.queryByText(/Omnyo\.app/u)).toBeNull();
  });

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

  it("opens the selected Mac through the host even when the desktop has a drag helper", () => {
    const desktopOpen = vi.fn();

    const openMacosPrivacySettings = vi
      .fn()
      .mockResolvedValue({ opened: true });

    window.omnyoDesktop = createOmnyoDesktopApi(desktopInfo, {
      ...createNoopDesktopBrowserApi(),
      openMacosPrivacySettings: desktopOpen,
      startMacosAppBundleDrag: vi.fn(),
    });

    const denied = makePermissions({
      overall: "needsAttention",
      fullDiskAccess: { status: "denied" },
    });

    const view = (local: boolean) => (
      <MacosPermissionsSection
        hostId={local ? "host_mac" : "host_remote"}
        hostName={local ? "Mac Pro" : "Remote Mac"}
        isThisMachine={local}
        permissions={denied}
        hostsApi={{ openMacosPrivacySettings }}
      />
    );

    const { rerender } = render(view(true));
    expect(screen.queryByTestId("macos-app-drag-tile")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Open System Settings" }),
    );
    expect(openMacosPrivacySettings).toHaveBeenCalledWith({
      hostId: "host_mac",
      permission: "fullDiskAccess",
    });
    rerender(view(false));
    fireEvent.click(
      screen.getByRole("button", { name: "Open settings on Remote Mac" }),
    );
    expect(openMacosPrivacySettings).toHaveBeenLastCalledWith({
      hostId: "host_remote",
      permission: "fullDiskAccess",
    });
    expect(desktopOpen).not.toHaveBeenCalled();
  });

  it("explains the missing app without offering an impossible switch or grant", () => {
    render(
      <MacosPermissionsSection
        hostId="host_remote"
        hostName="Remote Mac"
        isThisMachine={false}
        hostsApi={{
          openMacosPrivacySettings: vi.fn(),
          repairMacosLaunchAgent: vi.fn(),
        }}
        permissions={makePermissions({
          overall: "needsAttention",
          fullDiskAccess: { status: "denied" },
          launchAgentAttribution: {
            ...makePermissions().launchAgentAttribution,
            status: "standaloneNode",
            appBundlePath: null,
            appBundleInstalled: false,
            currentProgram: "/usr/bin/node",
          },
        })}
      />,
    );
    expect(screen.getByText(/Install Omnyo.*Remote Mac/)).toBeTruthy();
    expect(
      screen.queryByRole("button", {
        name: /Open settings|Fix background service/i,
      }),
    ).toBeNull();
  });

  it("offers a safe restart for a replaced app even when signed attribution still matches", async () => {
    const repairMacosLaunchAgent = vi
      .fn()
      .mockResolvedValue({ status: "scheduled_when_idle" });

    render(
      <MacosPermissionsSection
        hostId="host_mac"
        hostName="Mac Pro"
        isThisMachine
        hostsApi={{ repairMacosLaunchAgent, openMacosPrivacySettings: vi.fn() }}
        permissions={makePermissions({
          overall: "needsAttention",
          fullDiskAccess: { status: "denied" },
          launchAgentAttribution: {
            ...makePermissions().launchAgentAttribution,
            plistUpdatedPendingRestart: true,
            canRepairInApp: true,
          },
          launchAgentRepair: { pendingWhenIdle: false, activeThreadCount: 2 },
        })}
      />,
    );
    expect(screen.getByText(/older copy of Omnyo/)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Open System Settings" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Restart when idle" }));
    expect(repairMacosLaunchAgent).toHaveBeenCalledWith({
      hostId: "host_mac",
      mode: "auto",
    });
    expect(await screen.findByText("Queued for idle")).toBeTruthy();
  });

  it("keeps checking through a slow restart and explains an unconfirmed restart", async () => {
    vi.useFakeTimers();

    try {
      const onRecheck = vi.fn();

      const repairMacosLaunchAgent = vi
        .fn()
        .mockResolvedValue({ status: "restarting" });

      render(
        <MacosPermissionsSection
          hostId="host_mac"
          hostName="Test Mac"
          isThisMachine
          hostsApi={{ repairMacosLaunchAgent }}
          onRecheck={onRecheck}
          permissions={makePermissions({
            launchAgentAttribution: {
              ...makePermissions().launchAgentAttribution,
              plistUpdatedPendingRestart: true,
              canRepairInApp: true,
            },
            launchAgentRepair: { pendingWhenIdle: true, activeThreadCount: 1 },
          })}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Force restart" }));
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Restart now" })),
      );
      act(() => vi.advanceTimersByTime(36_000));
      expect(screen.queryByRole("button", { name: "Restart now" })).toBeNull();
      act(() => vi.advanceTimersByTime(40_000));
      expect(screen.getByRole("alert").textContent).toMatch(
        /couldn’t confirm the restart/i,
      );
      onRecheck.mockClear();
      act(() => vi.advanceTimersByTime(5_000));
      expect(onRecheck).not.toHaveBeenCalled();
      expect(repairMacosLaunchAgent).toHaveBeenCalledTimes(1);
      expect(
        screen
          .getByRole("button", { name: "Force restart" })
          .hasAttribute("disabled"),
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a refused settings request instead of implying it opened", async () => {
    render(
      <MacosPermissionsSection
        hostId="host_mac"
        hostName="Mac Pro"
        isThisMachine
        hostsApi={{
          openMacosPrivacySettings: vi
            .fn()
            .mockResolvedValue({ opened: false }),
        }}
        permissions={makePermissions({
          overall: "needsAttention",
          fullDiskAccess: { status: "denied" },
        })}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Open System Settings" }),
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /could not open/i,
    );
  });

  it("confirms immediate LaunchAgent repair and renders caught issues with dismiss", async () => {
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
    expect(
      screen.getAllByRole("button", { name: "Fix background service" }),
    ).toHaveLength(1);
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

    fireEvent.click(screen.getByRole("button", { name: "Force restart" }));
    fireEvent.click(screen.getByRole("button", { name: "Restart now" }));
    await waitFor(() =>
      expect(repairMacosLaunchAgent).toHaveBeenLastCalledWith({
        hostId: "host_mac",
        mode: "now",
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText("Recent blocked permissions")).toBeNull();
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

  it("polls onRecheck after Open System Settings and stops once granted", () => {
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

      const { rerender } = render(
        <MacosPermissionsSection
          hostId="host_mac"
          hostName="Mac Pro"
          isThisMachine
          permissions={makePermissions({
            overall: "needsAttention",
            fullDiskAccess: { status: "denied" },
          })}
          hostsApi={{ openMacosPrivacySettings }}
          onRecheck={onRecheck}
        />,
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Open System Settings" }),
      );
      expect(openMacosPrivacySettings).toHaveBeenCalledWith({
        hostId: "host_mac",
        permission: "fullDiskAccess",
      });

      vi.advanceTimersByTime(SETTINGS_RECOVERY_POLL_INTERVAL_MS);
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
          hostsApi={{ openMacosPrivacySettings }}
          onRecheck={onRecheck}
        />,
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
