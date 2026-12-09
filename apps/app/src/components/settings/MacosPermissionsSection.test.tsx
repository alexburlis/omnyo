// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { OmnyoDesktopInfo } from "@omnyo/desktop-contract";
import type { HostMacosPermissionsResponse } from "@omnyo/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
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
      migrationCommand: null,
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
        hostName="Mac Pro"
        isThisMachine
        permissions={makePermissions()}
      />,
    );

    expect(screen.getByText("Granted")).toBeTruthy();
    expect(screen.getByText("Signed app")).toBeTruthy();
    expect(screen.queryByText("LaunchAgent switch needed")).toBeNull();
    expect(screen.queryByText("Coordinator restart needed")).toBeNull();
  });

  it("shows Open System Settings only on this desktop machine and triggers rechecks", () => {
    const openFullDiskAccessSettings = vi.fn();
    const onRecheck = vi.fn();

    window.omnyoDesktop = createOmnyoDesktopApi(desktopInfo, {
      ...createNoopDesktopBrowserApi(),
      openFullDiskAccessSettings,
    });

    const denied = makePermissions({
      overall: "needsAttention",
      fullDiskAccess: { status: "denied" },
    });

    const { rerender } = render(
      <MacosPermissionsSection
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
    expect(openFullDiskAccessSettings).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(onRecheck).toHaveBeenCalledOnce();

    rerender(
      <MacosPermissionsSection
        hostName="Remote Mac"
        isThisMachine={false}
        permissions={denied}
        onRecheck={onRecheck}
      />,
    );

    expect(
      screen.queryByRole("button", { name: "Open System Settings" }),
    ).toBeNull();
  });

  it("distinguishes pending LaunchAgent switch from pending coordinator restart", () => {
    const migrationCommand =
      "node ~/.omnyo/bin/migrate-macos-coordinator-tcc.mjs --apply";

    const { rerender } = render(
      <MacosPermissionsSection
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
            migrationCommand,
          },
        })}
      />,
    );

    expect(screen.getByText("Needs switch")).toBeTruthy();
    expect(screen.getByText("LaunchAgent switch needed")).toBeTruthy();
    expect(screen.getByText(migrationCommand)).toBeTruthy();

    rerender(
      <MacosPermissionsSection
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
            plistUpdatedPendingRestart: true,
            migrationCommand,
          },
        })}
      />,
    );

    expect(screen.getByText("Restart required")).toBeTruthy();
    expect(screen.getByText("Coordinator restart needed")).toBeTruthy();
  });
});
