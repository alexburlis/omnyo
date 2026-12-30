// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { HOST_DAEMON_PROTOCOL_VERSION } from "@omnyo/host-daemon-contract/protocol";
import type { Host } from "@omnyo/domain";
import { makeHost } from "@omnyo/test-helpers/domain-fixtures";
import type { ProviderCliKey } from "@omnyo/host-daemon-contract";
import type { SystemAppUpdateStatus } from "@omnyo/server-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderCliIssue } from "@/components/provider-cli/provider-cli-install";
import type {
  UpdateInventory,
  UpdateInventoryMachine,
} from "@/hooks/useUpdateInventory";
import { createOmnyoDesktopApi } from "@/test/omnyo-desktop-test-utils";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { makeServiceRestart } from "@/test/fixtures/macos-permissions";
import { SidebarUpdatesBadge } from "./SidebarUpdatesBadge";

const { inventoryStore, runningJobKeyStore } = vi.hoisted(() => {
  function createStore<T>(initial: T) {
    let value = initial;
    const listeners = new Set<() => void>();

    return {
      get: () => value,
      set: (next: T) => {
        value = next;

        for (const listener of listeners) listener();
      },
      subscribe: (listener: () => void) => {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    };
  }

  return {
    inventoryStore: createStore<Partial<UpdateInventory>>({}),
    runningJobKeyStore: createStore<string | null>(null),
  };
});

vi.mock("@/hooks/useUpdateInventory", async () => {
  const { useSyncExternalStore } = await import("react");

  return {
    useUpdateInventory: () =>
      useSyncExternalStore(inventoryStore.subscribe, inventoryStore.get),
  };
});

vi.mock("@/components/provider-cli/provider-cli-install", async () => {
  const { useSyncExternalStore } = await import("react");

  return {
    useProviderCliInstallRunner: () => ({
      runningJobKey: useSyncExternalStore(
        runningJobKeyStore.subscribe,
        runningJobKeyStore.get,
      ),
    }),
  };
});

function setInventory(inventory: Partial<UpdateInventory>) {
  act(() => inventoryStore.set({ serviceRestarts: [], ...inventory }));
}

vi.mock("@/lib/sdk", async () => {
  const { makeProviderInfo: provider } =
    await import("@omnyo/test-helpers/domain-fixtures");

  return {
    sdk: {
      providers: {
        list: vi.fn(async () => [
          provider({ id: "claude-code", displayName: "Claude Code" }),
          provider({ id: "codex", displayName: "Codex" }),
        ]),
      },
    },
  };
});

vi.mock("@/lib/ws", () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

afterEach(() => {
  cleanup();
  delete window.omnyoDesktop;
  window.localStorage.clear();
  runningJobKeyStore.set(null);
  inventoryStore.set({});
});

function privateAppUpdate(
  overrides: Partial<SystemAppUpdateStatus> = {},
): SystemAppUpdateStatus {
  return {
    activity: { phase: "idle" },
    available: {
      channel: "private",
      commit: "b".repeat(40),
      commitCount: null,
      subjects: [],
      version: "0.46.170+private.1",
    },
    blocked: null,
    current: { commit: null, version: "0.46.169+private.1" },
    installsWhenIdle: false,
    lastResult: null,
    newTurnsPausedForUpdate: false,
    runningThreadCount: 0,
    support: { kind: "supported", mode: "private" },
    ...overrides,
  };
}

function providerIssue(
  provider: ProviderCliKey,
  displayName: string,
): ProviderCliIssue {
  return {
    provider,
    status: {
      displayName,
      executableName: provider,
      executablePath: `/usr/local/bin/${provider}`,
      installed: true,
      installSource: "npmGlobal",
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      minimumSupportedVersion: "1.0.0",
      npmPackageName: `@example/${provider}`,
      npmGlobalPackageVersion: "1.0.0",
      installAction: null,
      needsUpdate: true,
      versionUnsupported: false,
    },
    action: null,
    title: `${displayName} update available`,
    description: "1.0.0 -> 1.1.0",
    fingerprint: `${provider}:outdated`,
  };
}

function missingInstallIssue(
  provider: ProviderCliKey,
  displayName: string,
): ProviderCliIssue {
  return {
    provider,
    status: {
      displayName,
      executableName: provider,
      executablePath: null,
      installed: false,
      installSource: "notInstalled",
      currentVersion: null,
      latestVersion: "1.1.0",
      minimumSupportedVersion: null,
      npmPackageName: `@example/${provider}`,
      npmGlobalPackageVersion: null,
      installAction: null,
      needsUpdate: false,
      versionUnsupported: false,
    },
    action: null,
    title: `${displayName} CLI not installed`,
    description: `Install ${displayName} so Omnyo can start ${displayName} sessions.`,
    fingerprint: `${provider}:missing:1.1.0`,
  };
}

function host(id: string): Host {
  return makeHost({
    id,
    name: id,
  });
}

function machine(
  overrides: Partial<UpdateInventoryMachine>,
): UpdateInventoryMachine {
  return {
    host: host("host-1"),
    providerStatus: null,
    statusPending: false,
    statusFetching: false,
    statusError: false,
    issues: [],
    canRetryDaemonUpdate: false,
    ...overrides,
  };
}

function renderBadge(inventory: Partial<UpdateInventory>) {
  setInventory({
    isLoading: false,
    systemVersion: undefined,
    desktopInfo: null,
    desktopApi: null,
    appUpdate: undefined,
    isDesktop: false,
    appUpdateAvailable: false,
    desktopUpdateReady: false,
    machines: [],
    ...inventory,
  });
  const { wrapper } = createQueryClientTestHarness();

  return render(<BadgeHarness />, { wrapper });
}

function BadgeHarness() {
  return (
    <MemoryRouter>
      <TooltipProvider>
        <SidebarUpdatesBadge />
      </TooltipProvider>
    </MemoryRouter>
  );
}

function borderClasses(className: string): string[] {
  return className.split(/\s+/).filter((token) => /^border(-|$)/.test(token));
}

describe("SidebarUpdatesBadge", () => {
  it("renders nothing when no update needs attention", () => {
    const result = renderBadge({});
    expect(result.container.innerHTML).toBe("");
  });

  it("includes service restarts in the unified Updates badge without a duplicate machine warning", () => {
    const restart = makeServiceRestart();

    const machines = [
      machine({ host: restart.host, macosPermissions: restart.permissions }),
    ];

    renderBadge({ machines, serviceRestarts: [restart] });
    const badge = screen.getByTestId("sidebar-updates-badge");
    expect(badge.getAttribute("aria-label")).toBe(
      "Update requires restart on Mac Pro",
    );
    expect(badge.getAttribute("href")).toBe("/settings/updates");
    expect(screen.queryByTestId("sidebar-machines-attention-badge")).toBeNull();

    setInventory({
      machines,
      serviceRestarts: [restart],
      appUpdateAvailable: true,
    });
    expect(badge.getAttribute("aria-label")).toContain(
      "Server update available",
    );
    expect(badge.getAttribute("aria-label")).toContain(
      "Update requires restart on Mac Pro",
    );
    setInventory({ machines: [] });
    expect(screen.queryByTestId("sidebar-updates-badge")).toBeNull();
  });

  it("shows one compact update button with itemized tooltip linking to Settings", async () => {
    renderBadge({ appUpdateAvailable: true, appUpdate: privateAppUpdate() });

    const chip = screen.getByTestId("sidebar-updates-badge");

    expect(chip.getAttribute("aria-label")).toBe(
      "Server 0.46.170+private.1 available",
    );
    expect(chip.getAttribute("href")).toBe("/settings/updates");
    expect(borderClasses(chip.className)).toEqual([]);
    expect(within(chip).getByTestId("update-chip-dot")).toBeTruthy();
    fireEvent.pointerMove(chip, { pointerType: "mouse" });
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      "Server 0.46.170+private.1 available",
    );
    expect(chip.textContent).toBe("");
  });

  it("shows a loading spinner during update progress steps", () => {
    renderBadge({
      appUpdateAvailable: true,
      appUpdate: privateAppUpdate({
        activity: {
          output: [],
          phase: "preparing",
          startedAt: "2026-10-27T18:00:00.000Z",
          step: "Stopping running chats",
          targetVersion: "0.46.170+private.1",
        },
      }),
    });

    const badge = screen.getByTestId("sidebar-updates-badge");
    expect(badge.getAttribute("aria-label")).toBe("Pausing chats");
    expect(
      badge
        .querySelector('[data-icon="Loading"]')
        ?.classList.contains("animate-spin"),
    ).toBe(true);
  });

  it("shows Restarting Omnyo in the summary while the launcher restarts", () => {
    renderBadge({
      appUpdateAvailable: true,
      appUpdate: privateAppUpdate({
        activity: {
          phase: "restarting",
          startedAt: "2026-11-01T06:20:00.000Z",
          targetCommit: null,
          targetVersion: "0.46.170+private.1",
        },
      }),
    });

    expect(
      screen.getByTestId("sidebar-updates-badge").getAttribute("aria-label"),
    ).toBe("Restarting Omnyo");
  });

  it("shows a warning icon instead of a spinner when an update is blocked", () => {
    renderBadge({
      appUpdate: privateAppUpdate({
        activity: {
          output: [],
          phase: "preparing",
          startedAt: "2026-11-01T06:20:00.000Z",
          step: "Waiting for worker",
          targetVersion: "0.46.170+private.1",
        },
        blocked: {
          code: "app_update_handoff_uncertain",
          reason: "update-unreadable",
          message: "The update handoff needs recovery.",
        },
      }),
    });

    const badge = screen.getByTestId("sidebar-updates-badge");
    expect(badge.getAttribute("aria-label")).toBe("Server update blocked");
    expect(badge.querySelector(".animate-spin")).toBeNull();
    expect(badge.querySelector('[data-icon="AlertTriangle"]')).not.toBeNull();
  });

  it("exposes Relaunch Desktop in the badge context menu when downloaded", async () => {
    const installUpdate = vi.fn(async () => {});

    const desktopInfo = {
      downloadState: "downloaded" as const,
      lastCheckedAt: "2026-10-18T10:00:00.000Z",
      latestVersion: "0.46.20",
      pendingVersion: "0.46.20",
      platform: "macos" as const,
      updateAvailable: true,
      updateDownloaded: true,
      version: "0.46.19",
    };

    window.omnyoDesktop = {
      ...createOmnyoDesktopApi(desktopInfo),
      installUpdate,
    };
    renderBadge({ desktopUpdateReady: true, desktopInfo });

    const badge = screen.getByTestId("sidebar-updates-badge");
    expect(badge.getAttribute("aria-label")).toBe(
      "Desktop 0.46.20 ready to relaunch",
    );
    fireEvent.contextMenu(badge);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Relaunch Desktop" }),
    );
    expect(installUpdate).toHaveBeenCalledTimes(1);
  });

  it("acknowledges offline machines across reloads without suppressing real updates", () => {
    const offline = machine({
      host: makeHost({
        id: "offline",
        name: "Work laptop",
        status: "disconnected",
        lastSeenAt: 100,
      }),
    });

    renderBadge({ machines: [offline] });
    expect(screen.queryByTestId("sidebar-updates-badge")).toBeNull();

    const warning = screen.getByRole("link", {
      name: "Work laptop is offline",
    });

    expect(warning.getAttribute("href")).toBe("/settings/machines");
    fireEvent.click(warning);
    expect(screen.queryByTestId("sidebar-machines-attention-badge")).toBeNull();
    cleanup();

    renderBadge({ isLoading: true });
    setInventory({
      isLoading: false,
      machines: [{ ...offline, host: { ...offline.host, updatedAt: 200 } }],
      appUpdateAvailable: true,
    });
    expect(screen.queryByTestId("sidebar-machines-attention-badge")).toBeNull();
    expect(screen.getByTestId("sidebar-updates-badge")).toBeTruthy();
    cleanup();

    renderBadge({
      machines: [{ ...offline, host: { ...offline.host, lastSeenAt: 200 } }],
    });
    expect(screen.getByTestId("sidebar-machines-attention-badge")).toBeTruthy();
  });

  it("names the update destination in the machine warning menu", async () => {
    renderBadge({
      machines: [
        machine({
          host: makeHost({
            name: "Work laptop",
            status: "disconnected",
            lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
          }),
          canRetryDaemonUpdate: true,
        }),
      ],
    });

    const warning = screen.getByRole("link", {
      name: "Work laptop needs an update",
    });

    expect(warning.getAttribute("href")).toBe("/settings/updates");
    fireEvent.contextMenu(warning, { button: 2 });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Updates settings" }),
    );
    expect(screen.queryByTestId("sidebar-machines-attention-badge")).toBeNull();
  });

  it("shows the footer machine warning as a borderless icon button only while a machine needs attention", () => {
    renderBadge({ machines: [] });
    expect(screen.queryByTestId("sidebar-machines-attention-badge")).toBeNull();
    cleanup();

    renderBadge({
      machines: [
        machine({
          host: makeHost({
            id: "offline",
            name: "Work laptop",
            status: "disconnected",
          }),
        }),
      ],
    });

    const warning = screen.getByRole("link", {
      name: "Work laptop is offline",
    });

    expect(warning.className).toContain("text-warning-text");
    expect(warning.className).toContain("size-6");
    expect(warning.className).toContain("max-md:pointer-coarse:h-9");
    expect(warning.className).toContain("max-md:pointer-coarse:w-8");
    expect(warning.querySelector('[data-icon="Laptop"]')).not.toBeNull();
    expect(within(warning).getByTestId("machine-attention-dot")).toBeDefined();
    expect(borderClasses(warning.className)).toEqual([]);
  });

  it("uses a distinct machine icon alongside the compact update warning triangle", () => {
    renderBadge({
      appUpdateAvailable: true,
      appUpdate: privateAppUpdate({
        blocked: {
          code: "app_update_handoff_uncertain",
          reason: "update-unreadable",
          message: "The active web interface changed.",
        },
      }),
      machines: [
        machine({
          host: makeHost({
            id: "offline",
            name: "3090",
            status: "disconnected",
          }),
        }),
      ],
    });

    const machineWarning = screen.getByTestId(
      "sidebar-machines-attention-badge",
    );

    const updateWarning = screen.getByTestId("sidebar-updates-badge");

    expect(machineWarning.querySelector('[data-icon="Laptop"]')).not.toBeNull();
    expect(
      machineWarning.querySelector('[data-icon="AlertTriangle"]'),
    ).toBeNull();
    expect(
      within(machineWarning).getByTestId("machine-attention-dot"),
    ).toBeDefined();
    expect(
      updateWarning.querySelector('[data-icon="AlertTriangle"]'),
    ).not.toBeNull();
  });

  it("keeps the footer update failure a labelled borderless warning", () => {
    renderBadge({
      appUpdateAvailable: true,
      appUpdate: privateAppUpdate({
        lastResult: {
          acknowledged: false,
          errorCode: "runtime_update_busy",
          finishedAt: "2026-11-01T06:24:56.542Z",
          from: { commit: null, version: "0.46.169+private.1" },
          id: "failed-update",
          logTail: [],
          message: "The worker is still busy. Chats resumed.",
          outcome: "failed" as const,
          phase: "prepare" as const,
          to: { commit: null, version: "0.46.170+private.1" },
        },
      }),
    });

    const failure = screen.getByTestId("sidebar-updates-badge");

    expect(failure.getAttribute("aria-label")).toBe("Server update failed");
    expect(failure.className).toContain("text-warning-text");
    expect(borderClasses(failure.className)).toEqual([]);
  });

  it("keeps acknowledged hosts quiet when peers recover and reports new issues", () => {
    const first = machine({
      host: makeHost({ id: "first", status: "disconnected" }),
    });

    const second = machine({
      host: makeHost({ id: "second", status: "disconnected" }),
    });

    renderBadge({ machines: [first, second] });
    fireEvent.click(screen.getByRole("link", { name: "Machines offline" }));
    setInventory({ isLoading: false, machines: [first] });
    expect(screen.queryByTestId("sidebar-machines-attention-badge")).toBeNull();

    setInventory({
      isLoading: false,
      machines: [
        first,
        { ...second, host: { ...second.host, status: "connected" } },
      ],
    });
    setInventory({ isLoading: false, machines: [first, second] });
    expect(screen.getByRole("link", { name: "Machines offline" })).toBeTruthy();
  });

  it("does not warn about intentionally paused machines or ephemeral hosts", () => {
    const paused = makeHost({ status: "disconnected" });
    paused.lifecycle.phase = "suspended";
    renderBadge({
      machines: [
        machine({ host: paused }),
        machine({
          host: makeHost({ status: "disconnected", type: "ephemeral" }),
        }),
      ],
    });
    expect(screen.queryByTestId("sidebar-machines-attention-badge")).toBeNull();
  });

  it("shows provider update summary and loading spinner when a CLI update runs", () => {
    runningJobKeyStore.set("host-1:claude-code");

    renderBadge({
      machines: [
        machine({ issues: [providerIssue("claude-code", "Claude Code")] }),
      ],
    });

    const badge = screen.getByTestId("sidebar-updates-badge");
    expect(badge.getAttribute("aria-label")).toBe("Updating Claude Code");
    expect(
      badge
        .querySelector('[data-icon="Loading"]')
        ?.classList.contains("animate-spin"),
    ).toBe(true);

    act(() => runningJobKeyStore.set(null));

    expect(badge.getAttribute("aria-label")).toBe(
      "Claude Code update available",
    );
    expect(badge.querySelector('[data-icon="Loading"]')).toBeNull();
    expect(badge.querySelector('[data-icon="Download"]')).toBeTruthy();
  });

  it("renders no update badge when a CLI is not installed", () => {
    renderBadge({
      machines: [
        machine({
          issues: [missingInstallIssue("claude-code", "Claude Code")],
        }),
      ],
    });

    expect(screen.queryByTestId("sidebar-updates-badge")).toBeNull();
  });

  it("shows only Server update when the only provider issue is a missing CLI", () => {
    renderBadge({
      appUpdateAvailable: true,
      appUpdate: privateAppUpdate(),
      machines: [
        machine({
          issues: [missingInstallIssue("codex", "Codex")],
        }),
      ],
    });

    expect(
      screen.getByTestId("sidebar-updates-badge").getAttribute("aria-label"),
    ).toBe("Server 0.46.170+private.1 available");
  });

  it("collapses Desktop, Server, and Provider CLIs into one compact summary", () => {
    const desktopInfo = {
      downloadState: "downloaded" as const,
      lastCheckedAt: "2026-10-18T10:00:00.000Z",
      latestVersion: "1.0.241",
      pendingVersion: "1.0.241",
      platform: "macos" as const,
      updateAvailable: true,
      updateDownloaded: true,
      version: "1.0.240",
    };

    window.omnyoDesktop = createOmnyoDesktopApi(desktopInfo);

    renderBadge({
      desktopInfo,
      desktopUpdateReady: true,
      appUpdateAvailable: true,
      appUpdate: privateAppUpdate(),
      machines: [
        machine({
          host: host("host-1"),
          issues: [providerIssue("codex", "Codex")],
        }),
      ],
    });

    expect(screen.getAllByTestId("sidebar-updates-badge")).toHaveLength(1);
    expect(
      screen.getByTestId("sidebar-updates-badge").getAttribute("aria-label"),
    ).toBe(
      "3 updates: Desktop 1.0.241 ready to relaunch · Server 0.46.170+private.1 available · Codex update available",
    );
  });
});
