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
import { ONBOARDING_STEPS } from "./onboarding-model";
import { OnboardingPermissionsStep } from "./OnboardingPermissionsStep";

const chrome = {
  compact: false,
  reserveMacosTrafficLights: false,
  steps: ONBOARDING_STEPS,
  previousStep: "agent" as const,
  onSelectStep: () => undefined,
  onSkipAll: () => undefined,
};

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

describe("OnboardingPermissionsStep", () => {
  it("shows Continue without Skip when macOS permissions are ready", () => {
    const onContinue = vi.fn();

    render(
      <OnboardingPermissionsStep
        chrome={chrome}
        hostId="host_mac"
        permissions={makePermissions()}
        checking={false}
        onRecheck={vi.fn()}
        onBack={vi.fn()}
        onContinue={onContinue}
        onSkip={vi.fn()}
      />,
    );

    expect(screen.getByText("Granted")).toBeTruthy();
    expect(screen.getByText("Signed app")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Skip for now" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onContinue).toHaveBeenCalledOnce();
  });

  it("opens System Settings directly on desktop when denied and rechecks on focus", () => {
    const openMacosPrivacySettings = vi.fn();
    const onRecheck = vi.fn();
    const onSkip = vi.fn();

    window.omnyoDesktop = createOmnyoDesktopApi(desktopInfo, {
      ...createNoopDesktopBrowserApi(),
      openMacosPrivacySettings,
    });

    render(
      <OnboardingPermissionsStep
        chrome={chrome}
        hostId="host_mac"
        permissions={makePermissions({
          overall: "needsAttention",
          fullDiskAccess: { status: "denied" },
        })}
        checking={false}
        onRecheck={onRecheck}
        onBack={vi.fn()}
        onContinue={vi.fn()}
        onSkip={onSkip}
      />,
    );

    expect(screen.getByText("Required")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Open System Settings" }),
    );
    expect(openMacosPrivacySettings).toHaveBeenCalledWith("fullDiskAccess");

    window.dispatchEvent(new Event("focus"));
    expect(onRecheck).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(onSkip).toHaveBeenCalledOnce();
  });

  it("repairs standalone LaunchAgent in app with zero Terminal commands", async () => {
    const repairMacosLaunchAgent = vi.fn().mockResolvedValue({
      status: "restarting",
      activeThreadCount: 0,
      plistPath: "/Users/alex/Library/LaunchAgents/app.omnyo.coordinator.plist",
      label: "app.omnyo.coordinator",
      appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
    });

    const hostsApi: MacosPermissionsActionClient = {
      repairMacosLaunchAgent,
    };

    render(
      <OnboardingPermissionsStep
        chrome={chrome}
        hostId="host_mac"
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
        })}
        checking={false}
        onRecheck={vi.fn()}
        onBack={vi.fn()}
        onContinue={vi.fn()}
        onSkip={vi.fn()}
        hostsApi={hostsApi}
      />,
    );

    expect(screen.getByText("Needs switch")).toBeTruthy();
    expect(
      screen.getByText("Background service switch recommended."),
    ).toBeTruthy();
    expect(screen.queryByText(/migrate-macos-coordinator-tcc/u)).toBeNull();
    expect(screen.queryByText(/Copy command/u)).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Fix background service" }),
    );

    await waitFor(() =>
      expect(repairMacosLaunchAgent).toHaveBeenCalledWith({
        hostId: "host_mac",
        mode: "auto",
      }),
    );
  });

  it("shows the inline Omnyo drag tile when desktop drag is available and auto-dismisses when granted", () => {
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
      <OnboardingPermissionsStep
        chrome={chrome}
        hostId="host_mac"
        permissions={makePermissions({
          overall: "needsAttention",
          fullDiskAccess: { status: "denied" },
        })}
        checking={false}
        onRecheck={vi.fn()}
        onBack={vi.fn()}
        onContinue={vi.fn()}
        onSkip={vi.fn()}
      />,
    );

    const tile = screen.getByTestId("macos-app-drag-tile");
    const dragEvent = createEvent.dragStart(tile);
    fireEvent(tile, dragEvent);
    expect(dragEvent.defaultPrevented).toBe(true);
    expect(startMacosAppBundleDrag).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Show in Finder" }));
    expect(revealMacosAppBundle).toHaveBeenCalledTimes(1);
    expect(dismissMacosPermissionHelper).not.toHaveBeenCalled();

    rerender(
      <OnboardingPermissionsStep
        chrome={chrome}
        hostId="host_mac"
        permissions={makePermissions({
          overall: "ready",
          fullDiskAccess: { status: "granted" },
        })}
        checking={false}
        onRecheck={vi.fn()}
        onBack={vi.fn()}
        onContinue={vi.fn()}
        onSkip={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("macos-app-drag-tile")).toBeNull();
    expect(dismissMacosPermissionHelper).toHaveBeenCalledTimes(1);
  });

  it("hides the inline Omnyo drag tile in browser-only sessions without desktop drag API", () => {
    delete window.omnyoDesktop;

    render(
      <OnboardingPermissionsStep
        chrome={chrome}
        hostId="host_mac"
        permissions={makePermissions({
          overall: "needsAttention",
          fullDiskAccess: { status: "denied" },
        })}
        checking={false}
        onRecheck={vi.fn()}
        onBack={vi.fn()}
        onContinue={vi.fn()}
        onSkip={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("macos-app-drag-tile")).toBeNull();
  });

  it("polls onRecheck after clicking Open System Settings and stops + dismisses helper when granted", () => {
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
        <OnboardingPermissionsStep
          chrome={chrome}
          hostId="host_mac"
          permissions={makePermissions({
            overall: "needsAttention",
            fullDiskAccess: { status: "denied" },
          })}
          checking={false}
          onRecheck={onRecheck}
          onBack={vi.fn()}
          onContinue={vi.fn()}
          onSkip={vi.fn()}
        />,
      );

      fireEvent.click(
        screen.getByRole("button", { name: "Open System Settings" }),
      );
      expect(openMacosPrivacySettings).toHaveBeenCalledWith("fullDiskAccess");

      vi.advanceTimersByTime(2_000);
      expect(onRecheck).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(2_000);
      expect(onRecheck).toHaveBeenCalledTimes(2);

      rerender(
        <OnboardingPermissionsStep
          chrome={chrome}
          hostId="host_mac"
          permissions={makePermissions({
            overall: "ready",
            fullDiskAccess: { status: "granted" },
          })}
          checking={false}
          onRecheck={onRecheck}
          onBack={vi.fn()}
          onContinue={vi.fn()}
          onSkip={vi.fn()}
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

  it("renders one-click Spotlight exclusions on macOS onboarding when spotlight status is provided", async () => {
    const applyMacosSpotlight = vi.fn().mockResolvedValue({
      status: "applied",
      indexingEnabled: true,
      addedPaths: ["/Users/alex/projects"],
      alreadyExcludedPaths: [],
      totalExclusions: 1,
      backupPath:
        "/Users/alex/.omnyo/backups/spotlight/VolumeConfiguration.plist",
      restartedMds: true,
    });

    const onRecheckSpotlight = vi.fn();

    render(
      <OnboardingPermissionsStep
        chrome={chrome}
        hostId="host_mac"
        permissions={makePermissions()}
        checking={false}
        onRecheck={vi.fn()}
        spotlight={{
          platform: "darwin",
          checkedAt: "2026-12-09T12:00:00.000Z",
          indexingState: "enabled",
          exclusionsReadable: false,
          existingExclusions: [],
          recommendedFolders: [
            {
              path: "/Users/alex/projects",
              label: "~/projects",
              category: "code",
              reason: "Code repositories",
              excluded: false,
            },
          ],
          pendingCount: 1,
          latestBackup: null,
          canApplyInApp: true,
        }}
        spotlightChecking={false}
        onRecheckSpotlight={onRecheckSpotlight}
        spotlightApi={{ applyMacosSpotlight }}
        onBack={vi.fn()}
        onContinue={vi.fn()}
        onSkip={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Exclude folders" }));

    await waitFor(() => {
      expect(applyMacosSpotlight).toHaveBeenCalledWith({
        hostId: "host_mac",
        enableIndexing: true,
        rebuildIndex: false,
      });
    });

    expect(onRecheckSpotlight).toHaveBeenCalledOnce();
  });
});
