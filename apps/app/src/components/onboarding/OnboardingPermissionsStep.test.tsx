// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { OmnyoDesktopInfo } from "@omnyo/desktop-contract";
import type { HostMacosPermissionsResponse } from "@omnyo/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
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
      migrationCommand: null,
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
    const openFullDiskAccessSettings = vi.fn();
    const onRecheck = vi.fn();
    const onSkip = vi.fn();

    window.omnyoDesktop = createOmnyoDesktopApi(desktopInfo, {
      ...createNoopDesktopBrowserApi(),
      openFullDiskAccessSettings,
    });

    render(
      <OnboardingPermissionsStep
        chrome={chrome}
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
    expect(openFullDiskAccessSettings).toHaveBeenCalledOnce();

    window.dispatchEvent(new Event("focus"));
    expect(onRecheck).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(onSkip).toHaveBeenCalledOnce();
  });

  it("displays the standalone LaunchAgent switch notice and exact command", () => {
    const migrationCommand =
      "node ~/.omnyo/bin/migrate-macos-coordinator-tcc.mjs --apply";

    render(
      <OnboardingPermissionsStep
        chrome={chrome}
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
            migrationCommand,
          },
        })}
        checking={false}
        onRecheck={vi.fn()}
        onBack={vi.fn()}
        onContinue={vi.fn()}
        onSkip={vi.fn()}
      />,
    );

    expect(screen.getByText("Needs switch")).toBeTruthy();
    expect(screen.getByText("LaunchAgent switch recommended")).toBeTruthy();
    expect(screen.getByText(migrationCommand)).toBeTruthy();
  });
});
