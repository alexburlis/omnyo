// @vitest-environment jsdom

import { createDeferredPromise } from "@omnyo/test-helpers";
import { appToast } from "@/components/ui/app-toast";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { OmnyoDesktopInfo } from "@omnyo/desktop-contract";
import type { HostMacosSpotlightResponse } from "@omnyo/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MacosSpotlightActionClient } from "@/hooks/queries/macos-spotlight-queries";
import {
  createNoopDesktopBrowserApi,
  createOmnyoDesktopApi,
} from "@/test/omnyo-desktop-test-utils";
import {
  MacosSpotlightControl,
  MacosSpotlightSection,
} from "./MacosSpotlightSection";

function makeSpotlight(
  overrides: Partial<HostMacosSpotlightResponse> = {},
): HostMacosSpotlightResponse {
  return {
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
        reason: "Code repositories, node_modules, and build outputs",
        excluded: false,
      },
      {
        path: "/Users/alex/.omnyo",
        label: "~/.omnyo",
        category: "omnyo",
        reason: "Omnyo SQLite databases, logs, and thread storage",
        excluded: false,
      },
    ],
    pendingCount: 2,
    latestBackup: null,
    canApplyInApp: true,
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete window.omnyoDesktop;
});

describe("MacosSpotlightControl", () => {
  it("runs one-click Fix & exclude when Spotlight indexing is disabled", async () => {
    const applyMacosSpotlight = vi.fn().mockResolvedValue({
      status: "applied",
      indexingEnabled: true,
      addedPaths: ["/Users/alex/projects", "/Users/alex/.omnyo"],
      alreadyExcludedPaths: [],
      totalExclusions: 2,
      backupPath:
        "/Users/alex/.omnyo/backups/spotlight/VolumeConfiguration.plist",
      restartedMds: true,
    });

    const onRefresh = vi.fn();
    const hostsApi: MacosSpotlightActionClient = { applyMacosSpotlight };

    render(
      <MacosSpotlightControl
        hostId="host_mac"
        spotlight={makeSpotlight({ indexingState: "disabled" })}
        onRefresh={onRefresh}
        hostsApi={hostsApi}
      />,
    );

    expect(screen.getByText("Indexing off")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Fix & exclude" }));

    await waitFor(() => {
      expect(applyMacosSpotlight).toHaveBeenCalledWith({
        hostId: "host_mac",
        enableIndexing: true,
        rebuildIndex: false,
      });
    });

    await waitFor(() => {
      expect(
        screen.getByText("Excluded 2 folders and saved a backup."),
      ).toBeTruthy();
    });

    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("expands folder list preview and supports restoring a backup", async () => {
    const restoreMacosSpotlight = vi.fn().mockResolvedValue({
      status: "restored",
      restoredFromBackupPath:
        "/Users/alex/.omnyo/backups/spotlight/VolumeConfiguration.2026.plist",
      restartedMds: true,
    });

    const onRefresh = vi.fn();

    render(
      <MacosSpotlightSection
        hostId="host_mac"
        hostName="Alex's Mac"
        spotlight={makeSpotlight({
          pendingCount: 0,
          recommendedFolders: [
            {
              path: "/Users/alex/projects",
              label: "~/projects",
              category: "code",
              reason: "Code repositories",
              excluded: true,
            },
          ],
          latestBackup: {
            backupPath:
              "/Users/alex/.omnyo/backups/spotlight/VolumeConfiguration.2026.plist",
            createdAt: "2026-12-09T12:00:00.000Z",
            excludedCount: 1,
          },
        })}
        onRecheck={onRefresh}
        hostsApi={{ restoreMacosSpotlight }}
      />,
    );

    expect(screen.getByText("Optimized")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "1 folders" }));
    expect(screen.getByText("~/projects")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Restore backup" }));

    await waitFor(() => {
      expect(restoreMacosSpotlight).toHaveBeenCalledWith({
        hostId: "host_mac",
        backupPath:
          "/Users/alex/.omnyo/backups/spotlight/VolumeConfiguration.2026.plist",
      });
    });

    await waitFor(() => {
      expect(
        screen.getByText("Restored previous Spotlight exclusions from backup."),
      ).toBeTruthy();
    });
  });

  it("handles cancelled macOS authorization prompts cleanly", async () => {
    const applyMacosSpotlight = vi.fn().mockResolvedValue({
      status: "cancelled",
      indexingEnabled: false,
      addedPaths: [],
      alreadyExcludedPaths: [],
      totalExclusions: 0,
      backupPath: null,
      restartedMds: false,
    });

    render(
      <MacosSpotlightControl
        hostId="host_mac"
        spotlight={makeSpotlight()}
        hostsApi={{ applyMacosSpotlight }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Exclude folders" }));

    await waitFor(() => {
      expect(screen.getByText("Cancelled before making changes.")).toBeTruthy();
    });
  });

  it("shows Open Spotlight Privacy and expands folders when macOS Data Vault blocks direct plist writes", async () => {
    const applyMacosSpotlight = vi.fn().mockResolvedValue({
      status: "requires_system_settings",
      indexingEnabled: true,
      addedPaths: ["/Users/alex/projects", "/Users/alex/.omnyo"],
      alreadyExcludedPaths: [],
      totalExclusions: 0,
      backupPath:
        "/Users/alex/.omnyo/backups/spotlight/VolumeConfiguration.plist",
      restartedMds: false,
    });

    const request = createDeferredPromise<{ opened: boolean }>();

    const loading = vi
      .spyOn(appToast, "loading")
      .mockReturnValue("open-spotlight");

    const dismiss = vi.spyOn(appToast, "dismiss").mockImplementation(() => {});

    const openMacosSpotlightSettings = vi
      .fn()
      .mockReturnValueOnce(request.promise)
      .mockResolvedValue({ opened: true });

    render(
      <MacosSpotlightControl
        hostId="host_mac"
        spotlight={makeSpotlight()}
        hostsApi={{ applyMacosSpotlight, openMacosSpotlightSettings }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Exclude folders" }));

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Open Spotlight Privacy" }),
      ).toBeTruthy();
    });

    expect(screen.getByText("~/projects")).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Open Spotlight Privacy" }),
    );
    expect(loading).toHaveBeenCalledOnce();
    expect(dismiss).not.toHaveBeenCalled();
    await act(async () => request.resolve({ opened: false }));
    expect(dismiss).toHaveBeenCalledWith("open-spotlight");
    expect(screen.getByText("Could not open Spotlight Privacy.")).toBeTruthy();
    expect(screen.getByText("~/projects")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Open Spotlight Privacy" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByText("Could not open Spotlight Privacy."),
      ).toBeNull(),
    );
    expect(openMacosSpotlightSettings).toHaveBeenCalledTimes(2);

    await waitFor(() => {
      expect(openMacosSpotlightSettings).toHaveBeenCalledWith({
        hostId: "host_mac",
      });
    });
  });

  it("renders a single multi-folder drag tile on desktop when Spotlight Privacy requires System Settings", async () => {
    const startMacosSpotlightFoldersDrag = vi.fn();
    const openMacosSpotlightSettings = vi.fn();

    const desktopInfo: OmnyoDesktopInfo = {
      lastCheckedAt: null,
      latestVersion: null,
      pendingVersion: null,
      platform: "macos",
      updateAvailable: false,
      updateDownloaded: false,
      version: "1.0.0",
    };

    window.omnyoDesktop = createOmnyoDesktopApi(desktopInfo, {
      ...createNoopDesktopBrowserApi(),
      openMacosSpotlightSettings,
      startMacosSpotlightFoldersDrag,
    });

    const applyMacosSpotlight = vi.fn().mockResolvedValue({
      status: "requires_system_settings",
      indexingEnabled: true,
      addedPaths: ["/Users/alex/projects", "/Users/alex/.omnyo"],
      alreadyExcludedPaths: [],
      totalExclusions: 0,
      backupPath:
        "/Users/alex/.omnyo/backups/spotlight/VolumeConfiguration.plist",
      restartedMds: false,
    });

    render(
      <MacosSpotlightControl
        hostId="host_mac"
        spotlight={makeSpotlight()}
        hostsApi={{ applyMacosSpotlight }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Exclude folders" }));

    const dragTile = await waitFor(() =>
      screen.getByTestId("macos-spotlight-drag-tile"),
    );

    const dragEvent = createEvent.dragStart(dragTile);
    fireEvent(dragTile, dragEvent);
    expect(dragEvent.defaultPrevented).toBe(true);
    expect(startMacosSpotlightFoldersDrag).toHaveBeenCalledWith([
      "/Users/alex/projects",
      "/Users/alex/.omnyo",
    ]);

    fireEvent.click(
      screen.getByRole("button", { name: "Open Spotlight Privacy" }),
    );
    expect(openMacosSpotlightSettings).toHaveBeenCalledOnce();
  });
});
