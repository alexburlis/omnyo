// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildBridgeEventScript } from "@omnyo/client-core/mobile-bridge";
import { appSettingsSchema, type Host } from "@omnyo/domain";
import { Profiler } from "react";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { makeHost as makeHostFixture } from "@omnyo/test-helpers/domain-fixtures";
import { NativePresentationProvider } from "@omnyo/shared-ui/native-presentation-context";
import type {
  OmnyoDesktopApi,
  OmnyoDesktopInfo,
} from "@omnyo/desktop-contract";
import { OmnyoHttpError } from "@omnyo/sdk/browser";
import type { SystemAppUpdateStatus } from "@omnyo/server-contract";
import {
  HOST_DAEMON_PROTOCOL_VERSION,
  type ProviderCliKey,
} from "@omnyo/host-daemon-contract";
import type {
  ProviderCliIssue,
  ProviderCliActionableIssue,
} from "@/components/provider-cli/provider-cli-install";
import { useProviderCliInstallRunner } from "@/components/provider-cli/provider-cli-install";
import {
  getAppUpdateCheckSnapshot,
  resetAppUpdateCheckStoreForTests,
  startAppUpdateCheck,
} from "@/components/settings/app-update-check-store";
import {
  getProviderCliInstallSnapshot,
  resetProviderCliInstallStoreForTests,
} from "@/components/provider-cli/provider-cli-install-store";
import { appToast } from "@/components/ui/app-toast";
import { sdk } from "@/lib/sdk";
import {
  installNativeShellForTest,
  removeNativeShellForTest,
} from "@/test/native-shell-test-utils";
import { makeServiceRestart } from "@/test/fixtures/macos-permissions";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import { renderWithProviders } from "@/test/renderWithProviders";
import { useDesktopUpdateInfo } from "@/hooks/useDesktopUpdateInfo";
import {
  type UpdateInventory,
  type UpdateInventoryMachine,
} from "@/hooks/useUpdateInventory";
import {
  UpdateActionButton,
  UpdatesSettingsSection,
} from "./UpdatesSettingsSection";

vi.mock("@/components/ui/app-toast", async () =>
  (await import("@/test/mocks/toast")).createAppToastMock(),
);

vi.mock("@/lib/sdk", async () => {
  const { makeProviderInfo } =
    await import("@omnyo/test-helpers/domain-fixtures");

  const { makeSystemConfig } = await import("@/test/fixtures/system-config");

  return {
    sdk: {
      hosts: { repairMacosLaunchAgent: vi.fn() },
      system: {
        mobileUpdateLogin: vi.fn(),
        startMobileUpdateLogin: vi.fn(),
        confirmMobileUpdateLogin: vi.fn(),
        acknowledgeAppUpdate: vi.fn(),
        appUpdate: vi.fn(),
        applyAppUpdate: vi.fn(),
        cancelAppUpdate: vi.fn(),
        version: vi.fn(),
        updateGeneralSettings: vi.fn(),
        config: vi.fn(async () =>
          makeSystemConfig({ primaryHostId: "host_primary" }),
        ),
      },
      providers: {
        list: vi.fn(async () => [
          makeProviderInfo({ id: "codex", displayName: "Codex" }),
          makeProviderInfo({ id: "claude-code", displayName: "Claude Code" }),
          makeProviderInfo({ id: "acp-cursor", displayName: "Cursor" }),
        ]),
      },
    },
  };
});

vi.mock("@/lib/ws", () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

const useUpdateInventoryMock = vi.hoisted(() => vi.fn<() => UpdateInventory>());

vi.mock("@/hooks/useUpdateInventory", async () => {
  const { useAppUpdateStatus } =
    await import("@/hooks/queries/app-update-queries");

  const { useDesktopUpdateInfo } = await import("@/hooks/useDesktopUpdateInfo");

  return {
    useUpdateInventory: () => ({
      ...useUpdateInventoryMock(),
      ...useDesktopUpdateInfo(),
      appUpdate: useAppUpdateStatus().data,
    }),
  };
});

vi.mock("@/hooks/useDesktopUpdateInfo", () => ({
  useDesktopUpdateInfo: vi.fn(),
}));

const hostDaemon = vi.hoisted(() => ({
  localDaemonHostId: null as string | null,
}));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({ localDaemonHostId: hostDaemon.localDaemonHostId }),
}));

const openUrlInExternalBrowserMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/url-open-routing", () => ({
  openUrlInExternalBrowser: openUrlInExternalBrowserMock,
}));

const retryHostUpdateMutateMock = vi.hoisted(() => vi.fn());

vi.mock("@/hooks/mutations/host-mutations", () => ({
  useRetryHostUpdate: () => ({
    isPending: false,
    mutate: retryHostUpdateMutateMock,
    variables: undefined,
  }),
}));

const startInstallMock = vi.fn();

const createInstallRunner = (
  runningJobKey: string | null = null,
  queuedJobKeys: string[] = [],
  extra: Partial<ReturnType<typeof useProviderCliInstallRunner>> = {},
) => ({
  failuresByJobKey: new Map(),
  queuedJobKeys: new Set<string>(queuedJobKeys),
  runningJobKey,
  runningPhase: null,
  pendingForceConfirmation: null,
  dismissForceConfirmation: vi.fn(),
  startInstall: startInstallMock,
  ...extra,
});

vi.mock("@/components/provider-cli/provider-cli-install", async (original) => {
  const actual =
    await original<
      typeof import("@/components/provider-cli/provider-cli-install")
    >();

  return {
    ...actual,
    useProviderCliInstallRunner: vi.fn(() => createInstallRunner()),
  };
});

const useDesktopUpdateInfoMock = vi.mocked(useDesktopUpdateInfo);

const useProviderCliInstallRunnerMock = vi.mocked(useProviderCliInstallRunner);

const btn = (name: string | RegExp) => screen.getByRole("button", { name });

const qBtn = (name: string | RegExp) => screen.queryByRole("button", { name });

const q = <E extends Element = HTMLElement>(selector: string) =>
  document.querySelector<E>(selector);

const makeHost = (overrides: Partial<Host> & Pick<Host, "id" | "name">): Host =>
  makeHostFixture({
    lastSeenAt: Date.now(),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    ...overrides,
  });

function makeUpdateIssue(args: {
  provider: ProviderCliKey;
}): ProviderCliActionableIssue {
  const identity =
    args.provider === "codex"
      ? { displayName: "Codex", executableName: "codex" }
      : args.provider === "claude-code"
        ? { displayName: "Claude Code", executableName: "claude" }
        : { displayName: "Cursor", executableName: "agent" };

  const { displayName, executableName } = identity;

  const action = {
    kind: "update" as const,
    label: "Update" as const,
    command: `${executableName} update`,
  };

  return {
    provider: args.provider,
    status: {
      displayName,
      executableName,
      executablePath: `/usr/local/bin/${executableName}`,
      installed: true,
      installSource: "npmGlobal",
      currentVersion: "1.0.0",
      latestVersion: "1.0.1",
      minimumSupportedVersion: null,
      npmPackageName: null,
      npmGlobalPackageVersion: null,
      installAction: action,
      needsUpdate: true,
      versionUnsupported: false,
    },
    action,
    title: `${displayName} update available`,
    description: "1.0.0 -> 1.0.1",
    fingerprint: `${args.provider}:outdated`,
  };
}

function makeManualUpdateIssue(args: {
  provider: "codex" | "claude-code";
}): ProviderCliIssue {
  const issue = makeUpdateIssue(args);

  return {
    ...issue,
    action: null,
    status: { ...issue.status, installSource: "external", installAction: null },
  };
}

function makeMachine(args: {
  host: Host;
  issues?: ProviderCliIssue[];
  statusPending?: boolean;
  statusError?: boolean;
  canRetryDaemonUpdate?: boolean;
}): UpdateInventoryMachine {
  const issues = args.issues ?? [];

  const upToDate = (provider: ProviderCliKey) => {
    const issue = issues.find((entry) => entry.provider === provider);

    if (issue !== undefined) return issue.status;
    const base = makeUpdateIssue({ provider }).status;

    return { ...base, latestVersion: base.currentVersion, needsUpdate: false };
  };

  const cursorStatus =
    issues.find((entry) => entry.provider === "acp-cursor")?.status ??
    ({
      ...makeUpdateIssue({ provider: "acp-cursor" }).status,
      installed: false,
      currentVersion: null,
      latestVersion: null,
      needsUpdate: false,
      installAction: null,
    } as const);

  return {
    host: args.host,
    providerStatus:
      args.host.status === "connected"
        ? {
            codex: upToDate("codex"),
            "claude-code": upToDate("claude-code"),
            "acp-cursor": cursorStatus,
          }
        : null,
    statusPending: args.statusPending ?? false,
    statusFetching: args.statusPending ?? false,
    statusError: args.statusError ?? false,
    issues,
    canRetryDaemonUpdate: args.canRetryDaemonUpdate ?? false,
  };
}

const DEFAULT_SYSTEM_VERSION: NonNullable<UpdateInventory["systemVersion"]> = {
  currentVersion: "0.0.5",
  latestVersion: "0.0.5",
  currentCommit: null,
  installKind: "npm",
  source: "npm",
  updateAvailable: false,
  isDevelopment: false,
  upgradeCommand: "npx omnyo-app@latest",
};

const makeSystemVersion = (
  overrides: Partial<NonNullable<UpdateInventory["systemVersion"]>> = {},
) => ({ ...DEFAULT_SYSTEM_VERSION, ...overrides });

const makeInventory = (
  overrides: Partial<UpdateInventory> = {},
): UpdateInventory => ({
  appUpdate: undefined,
  serviceRestarts: [],
  isLoading: false,
  systemVersion: DEFAULT_SYSTEM_VERSION,
  desktopInfo: null,
  desktopApi: null,
  isDesktop: false,
  appUpdateAvailable: false,
  desktopUpdateReady: false,
  machines: [
    makeMachine({
      host: makeHost({ id: "host_primary", name: "workstation" }),
    }),
  ],
  ...overrides,
});

const setInventory = (overrides: Partial<UpdateInventory> = {}) =>
  useUpdateInventoryMock.mockReturnValue(makeInventory(overrides));

const setMachines = (
  machines: UpdateInventoryMachine[],
  overrides: Omit<Partial<UpdateInventory>, "machines"> = {},
) => setInventory({ machines, ...overrides });

const machineRow = (
  id = "host_1",
  name = "workstation",
  extra: Omit<Parameters<typeof makeMachine>[0], "host"> & {
    hostOverrides?: Partial<Host>;
  } = {},
) => {
  const { hostOverrides, ...rest } = extra;

  return makeMachine({
    host: makeHost({ id, name, ...hostOverrides }),
    ...rest,
  });
};

const makeDesktopInfo = (
  overrides: Partial<OmnyoDesktopInfo> = {},
): OmnyoDesktopInfo => ({
  downloadState: "idle",
  lastCheckedAt: null,
  latestVersion: "0.0.6",
  pendingVersion: null,
  platform: "macos",
  updateAvailable: false,
  updateDownloaded: false,
  version: "0.0.5",
  ...overrides,
});

function setDesktopState(options: {
  api?: Partial<OmnyoDesktopApi>;
  info?: OmnyoDesktopInfo;
  inventory?: Partial<UpdateInventory>;
}): void {
  const desktopApi = { ...options.api } as OmnyoDesktopApi;
  useDesktopUpdateInfoMock.mockReturnValue({
    desktopApi,
    desktopInfo: options.info ?? null,
    isDesktop: true,
  });
  setInventory({ desktopInfo: options.info ?? null, ...options.inventory });
}

function machineDetailIsClosed(row: Element): boolean {
  const detail = row.querySelector("[data-updates-machine-detail]");

  return (
    detail === null ||
    (detail.hasAttribute("hidden") && detail.childElementCount === 0)
  );
}

const renderSection = () =>
  renderWithProviders(<UpdatesSettingsSection />, {
    router: true,
    tooltip: true,
  });

const makeAppUpdateStatus = (
  overrides: Partial<SystemAppUpdateStatus> = {},
): SystemAppUpdateStatus => ({
  activity: { phase: "idle" },
  available: {
    channel: "latest",
    commit: null,
    commitCount: null,
    subjects: [],
    version: "0.0.6",
  },
  blocked: null,
  current: { commit: null, version: "0.0.5" },
  installsWhenIdle: false,
  lastResult: null,
  newTurnsPausedForUpdate: false,
  runningThreadCount: 0,
  support: { kind: "supported", mode: "source" },
  ...overrides,
});

const mockAppUpdate = (overrides: Partial<SystemAppUpdateStatus> = {}) =>
  vi
    .mocked(sdk.system.appUpdate)
    .mockResolvedValue(makeAppUpdateStatus(overrides));

const makePrivateUpdateStatus = (
  overrides: Partial<SystemAppUpdateStatus> = {},
): SystemAppUpdateStatus =>
  makeAppUpdateStatus({
    available: {
      channel: "private",
      commit: "b".repeat(40),
      commitCount: null,
      subjects: [],
      version: "0.46.20+private.1",
    },
    current: { commit: null, version: "0.46.19+private.1" },
    support: { kind: "supported", mode: "private" },
    ...overrides,
  });

const waitingForThreads = {
  phase: "draining" as const,
  startedAt: "2026-10-18T10:00:00.000Z",
  stopsRunningChatsAt: "2026-10-18T10:10:00.000Z",
  targetVersion: "0.46.20+private.1",
};

beforeEach(() => {
  useDesktopUpdateInfoMock.mockReturnValue({
    desktopApi: null,
    desktopInfo: null,
    isDesktop: false,
  });
  setInventory();
  vi.mocked(sdk.system.version).mockResolvedValue(
    makeSystemVersion({ latestVersion: "0.0.6", updateAvailable: true }),
  );
  vi.mocked(sdk.system.config).mockResolvedValue(
    makeSystemConfig({ primaryHostId: "host_primary" }),
  );
  hostDaemon.localDaemonHostId = null;
  mockAppUpdate({
    available: null,
    support: { kind: "unsupported", reason: "unmanaged" },
  });
  useProviderCliInstallRunnerMock.mockReturnValue(createInstallRunner());
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  window.localStorage.clear();
  resetAppUpdateCheckStoreForTests();
  resetProviderCliInstallStoreForTests();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("UpdatesSettingsSection", () => {
  it("confirms force restart per machine and preserves the queue on failure", async () => {
    const restart = makeServiceRestart();
    setInventory({
      serviceRestarts: [restart, makeServiceRestart("MacBook", true)],
    });
    vi.mocked(sdk.hosts.repairMacosLaunchAgent).mockResolvedValue({
      status: "scheduled_when_idle",
      activeThreadCount: 1,
      plistPath: "/Library/LaunchAgents/omnyo.plist",
      appBundlePath: "/Applications/Omnyo.app",
      label: "app.omnyo.coordinator",
    });
    renderSection();
    const card = within(q<HTMLElement>('[data-updates-domain="omnyo"]')!);
    expect(card.getByText("MacBook")).toBeDefined();

    expect(
      card.getByText("Restart queued. Waiting for 1 active chat to finish."),
    ).toBeTruthy();

    const force = (name: string) =>
      card.getByRole("button", { name: "Force restart on " + name });

    fireEvent.click(force("MacBook"));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("Force restart on MacBook?");
    expect(dialog.textContent).toContain("1 active chat");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(sdk.hosts.repairMacosLaunchAgent).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(force("MacBook")).toBeTruthy();
    expect(
      card.getByText("Restart queued. Waiting for 1 active chat to finish."),
    ).toBeTruthy();
    fireEvent.click(
      card.getByRole("button", {
        name: "Restart background service on Mac Pro",
      }),
    );
    expect(sdk.hosts.repairMacosLaunchAgent).toHaveBeenCalledWith({
      hostId: restart.host.id,
      mode: "auto",
    });
    await waitFor(() => expect(force("Mac Pro")).toBeTruthy());
    vi.mocked(sdk.hosts.repairMacosLaunchAgent).mockRejectedValueOnce(
      new Error("Update in progress"),
    );
    fireEvent.click(force("Mac Pro"));
    expect(sdk.hosts.repairMacosLaunchAgent).toHaveBeenCalledTimes(1);
    fireEvent.click(await screen.findByRole("button", { name: "Restart now" }));
    expect(await card.findByText("Update in progress")).toBeTruthy();
    expect(sdk.hosts.repairMacosLaunchAgent).toHaveBeenLastCalledWith({
      hostId: restart.host.id,
      mode: "now",
    });
    expect(force("Mac Pro")).toBeTruthy();
    expect(force("MacBook")).toBeTruthy();
  });

  it("keeps the queued row while pausing new turns and supports cancellation", async () => {
    const restart = makeServiceRestart("Mac Pro", true);
    const repair = restart.permissions.launchAgentRepair;
    repair.queue = { scope: "coordinator", paused: false };
    setInventory({ serviceRestarts: [restart] });

    const pause =
      createDeferredPromise<
        Awaited<ReturnType<typeof sdk.hosts.repairMacosLaunchAgent>>
      >();

    const request = vi.mocked(sdk.hosts.repairMacosLaunchAgent);
    request.mockReturnValueOnce(pause.promise).mockResolvedValueOnce({
      status: "cancelled",
      launchAgentRepair: { activeThreadCount: 1, pendingWhenIdle: false },
    });
    renderSection();
    const row = screen.getByText(/1 active chat across all machines/);
    const button = screen.getByRole("button", { name: "Pause all new turns" });
    fireEvent.click(button);
    expect(request).toHaveBeenLastCalledWith({
      hostId: restart.host.id,
      mode: "drain",
    });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(row.isConnected).toBe(true);
    repair.queue.paused = true;
    await act(async () =>
      pause.resolve({ status: "draining", launchAgentRepair: repair }),
    );
    expect(screen.getByText("New turns paused on all machines")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Force restart on Mac Pro" }),
    ).toBeTruthy();
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Cancel restart on Mac Pro" }),
      ),
    );
    expect(request).toHaveBeenLastCalledWith({
      hostId: restart.host.id,
      mode: "cancel",
    });
  });

  it("offers an immediate restart before queueing and disables repeat clicks while pending", async () => {
    const restart = makeServiceRestart();
    restart.permissions.launchAgentRepair.activeThreadCount = 2;
    setInventory({ serviceRestarts: [restart] });

    const pending =
      createDeferredPromise<
        Awaited<ReturnType<typeof sdk.hosts.repairMacosLaunchAgent>>
      >();

    vi.mocked(sdk.hosts.repairMacosLaunchAgent).mockReturnValueOnce(
      pending.promise,
    );
    renderSection();
    expect(
      screen.getByRole("button", { name: "Restart when idle on Mac Pro" }),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Force restart on Mac Pro" }),
    );
    expect((await screen.findByRole("dialog")).textContent).toContain(
      "2 active chats",
    );
    fireEvent.click(screen.getByRole("button", { name: "Restart now" }));
    expect(
      screen
        .getByRole("button", { name: "Restarting…" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(sdk.hosts.repairMacosLaunchAgent).toHaveBeenCalledWith({
      hostId: restart.host.id,
      mode: "now",
    });
    await act(async () =>
      pending.resolve({
        status: "restarting",
        activeThreadCount: 2,
        plistPath: "/agent.plist",
        appBundlePath: "/Applications/Omnyo.app",
        label: "omnyo",
      }),
    );
    expect(
      screen
        .getByRole("button", { name: "Restarting…" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("keeps the existing setup route when the service cannot restart in app", () => {
    const restart = makeServiceRestart();
    restart.permissions.launchAgentAttribution.canRepairInApp = false;
    setInventory({ serviceRestarts: [restart] });
    renderSection();
    expect(
      screen.getByRole("link", { name: "Review setup" }).getAttribute("href"),
    ).toBe(`/settings/machines/${restart.host.id}#macos-permissions`);
    expect(
      screen.queryByRole("button", { name: /restart background service/i }),
    ).toBeNull();
  });

  it("saves the default-on startup CLI setting and reloads the saved choice", async () => {
    let config = makeSystemConfig({ primaryHostId: "host_primary" });
    vi.mocked(sdk.system.config).mockImplementation(async () => config);
    vi.mocked(sdk.system.updateGeneralSettings).mockImplementation(
      async (settings) => {
        config = {
          ...config,
          generalSettings: appSettingsSchema.parse({
            ...config.generalSettings,
            ...settings,
          }),
        };

        return config.generalSettings;
      },
    );
    renderSection();

    const toggle = await screen.findByRole("switch", {
      name: "Update provider CLIs on startup",
    });

    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("true"),
    );
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(sdk.system.updateGeneralSettings).toHaveBeenCalledWith(
        expect.objectContaining({ autoUpdateProviderClisOnStartup: false }),
      ),
    );
    await waitFor(() =>
      expect(toggle.getAttribute("aria-checked")).toBe("false"),
    );
    cleanup();
    renderSection();
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: "Update provider CLIs on startup" })
          .getAttribute("aria-checked"),
      ).toBe("false"),
    );
  });

  it("shows a startup failure on the collapsed machine even when its CLIs are current", () => {
    const machine = machineRow("host_primary");
    const statuses = machine.providerStatus;

    if (statuses === null || statuses.codex === undefined)
      throw new Error("Missing fixture provider");
    statuses.codex = {
      ...statuses.codex,
      startupUpdateError:
        "Automatic CLI update failed. The installed version did not change.",
    };
    setMachines([machine]);
    renderSection();
    expect(screen.getByRole("alert").textContent).toBe(
      statuses.codex.startupUpdateError,
    );
    expect(screen.queryByText(/Nothing to update/)).toBeNull();
  });

  it("credits upstream bb and opens its repository externally", () => {
    renderSection();
    expect(q("[data-upstream-credit]")?.textContent).toBe(
      "Omnyo is built on bb, the MIT-licensed open-source project by its original authors.",
    );

    const link = screen.getByRole("link", { name: "bb" });
    expect(link.getAttribute("href")).toBe("https://github.com/get-bb/bb");
    fireEvent.click(link);
    expect(openUrlInExternalBrowserMock).toHaveBeenCalledWith(
      "https://github.com/get-bb/bb",
    );
  });

  it("checks for updates once when the view mounts", async () => {
    setMachines([machineRow()]);
    vi.mocked(sdk.system.version).mockResolvedValue(
      makeInventory().systemVersion!,
    );
    renderSection();

    expect(btn("Check for updates")).toBeDefined();
    await waitFor(() =>
      expect(sdk.system.version).toHaveBeenCalledWith({ force: true }),
    );
    expect(sdk.system.version).toHaveBeenCalledTimes(1);
  });

  it("places fleet-wide Update all beside the Provider CLIs heading", () => {
    setMachines([
      machineRow("host_1", "workstation", {
        issues: [makeUpdateIssue({ provider: "codex" })],
      }),
      machineRow("host_2", "homelab", {
        issues: [makeUpdateIssue({ provider: "claude-code" })],
      }),
    ]);
    renderSection();

    const bulkActions = screen.getByRole("toolbar", {
      name: "Bulk update actions",
    });

    const updateAll = bulkActions.querySelector(
      '[aria-label="Update all 2 CLI tools"]',
    );

    expect(updateAll).not.toBeNull();
    expect(updateAll?.className).toContain("bg-control-primary");
    expect(updateAll?.className).toContain("text-control-primary-foreground");
    expect(updateAll?.textContent).toBe("Update all");
    expect(updateAll?.firstElementChild?.getAttribute("data-icon")).toBe(
      "Download",
    );

    const fleetSection = screen
      .getByRole("heading", { name: "Provider CLIs" })
      .closest("section");

    const fleetHeader = fleetSection?.firstElementChild;
    const fleetBody = fleetSection?.children.item(1);
    const machineRows = document.querySelectorAll("[data-updates-machine]");
    expect(machineRows).toHaveLength(2);
    expect(fleetHeader?.contains(bulkActions)).toBe(true);

    for (const row of machineRows) {
      expect(fleetBody?.contains(row)).toBe(true);
      expect(row.contains(bulkActions)).toBe(false);
    }

    expect(screen.queryByRole("heading", { name: "workstation" })).toBeNull();
    expect(
      screen.queryByRole("heading", { name: "Machine updates" }),
    ).toBeNull();
  });

  it("keeps a recently checked healthy fleet quiet and accessible", async () => {
    setMachines([
      machineRow("host_1", "workstation"),
      machineRow("host_2", "studio-mac"),
    ]);
    renderSection();

    await waitFor(() =>
      expect(
        screen
          .getAllByText("Up to date")
          .every((label) => label.className.includes("sr-only")),
      ).toBe(true),
    );
    expect(screen.queryByText("2 up to date")).toBeNull();
    expect(
      screen.getByText("Nothing to update on all 2 machines."),
    ).toBeDefined();
    expect(q("[data-updates-machine]")).toBeNull();
    expect(screen.queryByText("workstation")).toBeNull();
    expect(screen.queryByText("This machine")).toBeNull();
    expect(screen.queryByText("Codex")).toBeNull();
    expect(screen.queryByText(/Checked/)).toBeNull();
    expect(screen.queryByText(/ago$/)).toBeNull();
    expect(screen.queryByText(/^In sync$/)).toBeNull();
    expect(screen.queryByText("workstation, studio-mac")).toBeNull();
    expect(btn("Check for updates")).toBeDefined();
    expect(screen.queryByRole("heading", { name: "Updates" })).toBeNull();

    expect(
      screen
        .getAllByText(/^Up to date/)
        .every(
          (settled) =>
            settled.parentElement?.querySelector(".bg-success") === null,
        ),
    ).toBe(true);
    expect(q(".bg-success")).toBeNull();

    const checkIconClass = q(
      '[data-update-state="up-to-date"] [data-icon="CircleCheck"]',
    )?.getAttribute("class");

    expect(checkIconClass).toContain("text-input");
    expect(checkIconClass).not.toContain("opacity-");
  });

  it("does not claim up to date when the latest version is unknown", async () => {
    const machine = machineRow();
    machine.providerStatus!.codex = {
      ...machine.providerStatus!.codex,
      latestVersion: null,
    };
    setMachines([machine]);
    renderSection();

    expect(screen.getByText("Nothing to update on workstation.")).toBeDefined();
    fireEvent.click(btn("Show machines"));
    fireEvent.click(btn("workstation"));
    const codexRow = q('[data-provider-row="codex"]');
    expect(codexRow?.textContent).toContain("Latest unknown");
    expect(
      codexRow?.querySelector('[data-update-state="up-to-date"]'),
    ).toBeNull();
  });

  it("does not call an offline fleet all in sync", async () => {
    setMachines([
      machineRow("host_1", "homelab", {
        hostOverrides: { status: "disconnected" },
      }),
    ]);
    renderSection();

    expect(screen.getByText("homelab is offline.")).toBeDefined();
    expect(screen.queryByText(/Nothing to update/)).toBeNull();
    expect(screen.queryByText(/all in sync/)).toBeNull();
    expect(q("[data-updates-machine]")).toBeNull();
    expect(q('[data-omnyo-update-role="app"]')).not.toBeNull();
    expect(screen.getByText("Server")).toBeDefined();

    fireEvent.click(btn("Show machines"));
    const row = q('[data-updates-machine="host_1"]');
    expect(row).not.toBeNull();
    expect(within(row!).getByText("Offline")).toBeDefined();
    expect(within(row!).queryByRole("button", { name: "homelab" })).toBeNull();
    await waitFor(() => expect(screen.getByText(/^Up to date/)).toBeDefined());
  });

  it("lists only machines that need attention and folds the rest into the footer", () => {
    setMachines([
      machineRow("host_1", "workstation"),
      machineRow("host_2", "studio-mac", {
        hostOverrides: { status: "disconnected" },
      }),
      machineRow("host_3", "homelab", {
        canRetryDaemonUpdate: true,
        hostOverrides: {
          status: "disconnected",
          lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
          updatedAt: Date.now() - 3 * 60 * 1000,
        },
      }),
    ]);
    renderSection();

    expect(document.querySelectorAll("[data-updates-machine]")).toHaveLength(1);
    expect(screen.getByText("homelab")).toBeDefined();
    expect(screen.queryByText("workstation")).toBeNull();
    expect(screen.queryByText("studio-mac")).toBeNull();
    expect(
      screen.getByText("2 other machines have nothing to update"),
    ).toBeDefined();
    expect(btn(/^Failed · Retry on/)).toBeDefined();

    const showAll = btn("Show all");
    expect(showAll.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(showAll);
    expect(
      [...document.querySelectorAll("[data-updates-machine]")].map((row) =>
        row.getAttribute("data-updates-machine"),
      ),
    ).toEqual(["host_3", "host_1", "host_2"]);
    expect(screen.getByText("Offline")).toBeDefined();
    fireEvent.click(btn("Hide"));
    expect(document.querySelectorAll("[data-updates-machine]")).toHaveLength(1);
  });

  it("treats a recent daemon protocol mismatch as an automatic update", () => {
    setMachines([
      machineRow("host_1", "homelab", {
        canRetryDaemonUpdate: true,
        hostOverrides: {
          status: "disconnected",
          lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
        },
      }),
    ]);
    renderSection();

    const row = q('[data-updates-machine="host_1"]');
    expect(row).not.toBeNull();
    expect(within(row!).getByText("homelab")).toBeDefined();
    expect(within(row!).getByText("Updating Omnyo")).toBeDefined();
    expect(
      row?.querySelector('[data-update-state="in-progress"]'),
    ).not.toBeNull();
    expect(qBtn(/Retry/)).toBeNull();
    expect(screen.queryByText(/can't connect/i)).toBeNull();
    expect(screen.queryByText("Offline")).toBeNull();
  });

  it("explains and retries a daemon update that has stalled", () => {
    const stalled = machineRow("host_1", "homelab", {
      canRetryDaemonUpdate: true,
      hostOverrides: {
        status: "disconnected",
        lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
        updatedAt: Date.now() - 3 * 60 * 1000,
      },
    });

    setMachines([stalled]);
    renderSection();

    expect(screen.getByText("homelab")).toBeDefined();
    expect(screen.queryByText("1 needs attention")).toBeNull();
    expect(btn("Failed · Retry on homelab now")).toBeDefined();
    expect(screen.queryByText("1 machine needs attention")).toBeNull();
    expect(screen.queryByText(/daemon protocol/)).toBeNull();
    expect(q('[data-updates-machine="host_1"]')?.innerHTML).not.toContain(
      "bg-surface-destructive",
    );
    expect(screen.queryByText(/^Up to date/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Update didn't finish").className).toContain(
      "text-destructive",
    );
    expect(
      screen.getAllByRole("button", { name: /^Failed · Retry on/ }),
    ).toHaveLength(1);
    expect(qBtn(/Update all .* machines now/)).toBeNull();

    fireEvent.click(btn("Failed · Retry on homelab now"));
    expect(retryHostUpdateMutateMock).toHaveBeenCalledWith(
      stalled.host.id,
      expect.objectContaining({ onSuccess: expect.any(Function) }),
    );
  });

  it("names a machine running a newer Omnyo than the server", () => {
    setMachines([
      machineRow("host_1", "homelab", {
        canRetryDaemonUpdate: false,
        hostOverrides: {
          status: "disconnected",
          lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION + 1,
        },
      }),
    ]);
    renderSection();
    expect(screen.getByText("Update this app to reconnect")).toBeDefined();
    expect(qBtn(/Update homelab now/)).toBeNull();
  });

  it("sweeps every machine stalled on the same Omnyo update", () => {
    const stalled = ["workstation", "studio-mac", "homelab"].map(
      (name, index) =>
        machineRow(`host_${index}`, name, {
          canRetryDaemonUpdate: true,
          hostOverrides: {
            status: "disconnected",
            lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
            updatedAt: Date.now() - 3 * 60 * 1000,
          },
        }),
    );

    setMachines(stalled);
    renderSection();

    expect(screen.queryByText(/^Up to date/)).toBeNull();
    fireEvent.click(btn("Update all 3 machines now"));
    expect(retryHostUpdateMutateMock).toHaveBeenCalledTimes(3);

    for (const entry of stalled) {
      expect(retryHostUpdateMutateMock).toHaveBeenCalledWith(entry.host.id);
    }

    expect(btn("Failed · Retry on studio-mac now")).toBeDefined();
  });

  it("shows one line per machine and its installed CLIs when expanded", async () => {
    const codexIssue = makeUpdateIssue({ provider: "codex" });
    setMachines([
      machineRow("host_1", "workstation", { issues: [codexIssue] }),
    ]);
    renderSection();

    const row = q('[data-updates-machine="host_1"]');

    if (row === null) throw new Error("expected the machine row");
    expect(screen.getAllByText("workstation")).toHaveLength(1);
    expect(row.querySelector('[data-icon="Laptop"]')).not.toBeNull();
    expect(
      [...row.querySelectorAll("[data-provider-avatar]")].map((a) =>
        a.getAttribute("data-provider-avatar"),
      ),
    ).toEqual(["codex"]);
    expect(machineDetailIsClosed(row)).toBe(true);
    expect(screen.queryByText("Codex")).toBeNull();
    expect(screen.queryByText(/^Update available/)).toBeNull();
    expect(qBtn(/Update Codex on workstation/)).toBeNull();

    const toggle = btn("workstation");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    const detail = row.querySelector<HTMLElement>(
      "[data-updates-machine-detail]",
    );

    if (detail === null) throw new Error("expected the expanded detail");
    expect(toggle.getAttribute("aria-controls")).toBe(detail.id);
    expect(
      [...detail.querySelectorAll("[data-provider-row]")].map((entry) =>
        entry.getAttribute("data-provider-row"),
      ),
    ).toEqual(["codex", "claude-code"]);
    expect(within(detail).queryByText("Cursor")).toBeNull();

    const claudeRow = detail.querySelector('[data-provider-row="claude-code"]');
    expect(
      claudeRow?.querySelector('[data-update-state="up-to-date"]'),
    ).not.toBeNull();
    expect(claudeRow?.querySelector("[data-provider-updater]")).toBeNull();

    const codexRow = detail.querySelector('[data-provider-row="codex"]');
    expect(
      codexRow?.querySelector("[data-provider-updater]")?.textContent,
    ).toBe("Built-in updater");
    await waitFor(() =>
      expect(
        codexRow?.querySelector(
          '[data-provider-icon="codex"] [data-provider-logo]',
        ),
      ).not.toBeNull(),
    );

    const versionMetadata = codexRow?.querySelector("[data-version-metadata]");
    expect(versionMetadata?.className).toContain("text-2xs");
    expect(versionMetadata?.className).not.toContain("font-mono");
    const upgrade = versionMetadata?.querySelector(".text-version-upgrade");
    expect(upgrade?.textContent).toBe("1.0.1");
    expect(upgrade?.className).toContain("font-semibold");
    expect(
      claudeRow?.querySelector("[data-version-metadata]")?.textContent,
    ).toBe("1.0.0");

    fireEvent.click(btn("Update workstation"));
    expect(startInstallMock).toHaveBeenCalledTimes(1);
    expect(startInstallMock).toHaveBeenCalledWith({
      hostId: "host_1",
      hostName: "workstation",
      issue: codexIssue,
      confirmInterruptingThreads: false,
    });

    fireEvent.click(toggle);
    expect(machineDetailIsClosed(row)).toBe(true);
  });

  it("names the updater from the command the machine reports", () => {
    const withCommand = (
      provider: "codex" | "claude-code",
      command: string,
    ): ProviderCliActionableIssue => {
      const issue = makeUpdateIssue({ provider });
      const action = { ...issue.action, command };

      return {
        ...issue,
        action,
        status: { ...issue.status, installAction: action },
      };
    };

    setMachines([
      machineRow("host_1", "workstation", {
        issues: [
          withCommand("codex", "mise upgrade npm:@openai/codex"),
          withCommand(
            "claude-code",
            "/opt/homebrew/bin/brew upgrade claude-code",
          ),
        ],
      }),
    ]);
    renderSection();
    fireEvent.click(btn("workstation"));
    expect(
      [...document.querySelectorAll("[data-provider-updater]")].map(
        (label) => label.textContent,
      ),
    ).toEqual(["mise", "Homebrew"]);
  });

  it("badges the client-local daemon independently from the server machine", async () => {
    hostDaemon.localDaemonHostId = "host_local";
    setMachines([
      machineRow("host_primary", "workstation", {
        issues: [makeUpdateIssue({ provider: "codex" })],
      }),
      machineRow("host_local", "studio-mac", {
        issues: [makeUpdateIssue({ provider: "claudeCode" })],
      }),
    ]);
    renderSection();

    const primaryHeading = q('[data-updates-machine="host_primary"]')!;
    const localHeading = q('[data-updates-machine="host_local"]')!;
    await waitFor(() =>
      expect(
        within(primaryHeading)
          .getByText("Server")
          .hasAttribute("data-machine-tag"),
      ).toBe(true),
    );
    expect(primaryHeading.textContent).not.toContain("This machine");
    expect(localHeading.textContent).toContain("This machine");
    expect(within(localHeading).queryByText("Server")).toBeNull();
  });

  it("badges a lone server machine without marking it as this machine", async () => {
    hostDaemon.localDaemonHostId = "host_primary";
    setMachines([
      machineRow("host_primary", "workstation", {
        issues: [makeUpdateIssue({ provider: "codex" })],
      }),
    ]);
    renderSection();

    const primaryHeading = q('[data-updates-machine="host_primary"]')!;
    await waitFor(() =>
      expect(
        within(primaryHeading)
          .getByText("Server")
          .hasAttribute("data-machine-tag"),
      ).toBe(true),
    );
    expect(primaryHeading.textContent).not.toContain("This machine");
  });

  it("lists Cursor updates with the other provider CLIs", async () => {
    const cursorIssue = makeUpdateIssue({ provider: "acp-cursor" });
    setMachines([
      machineRow("host_1", "workstation", { issues: [cursorIssue] }),
    ]);
    renderSection();

    expect(q('[data-provider-avatar="acp-cursor"]')).not.toBeNull();
    fireEvent.click(btn("workstation"));
    expect(q('[data-provider-row="acp-cursor"]')?.textContent).toContain(
      "Cursor",
    );
    fireEvent.click(btn("Update workstation"));
    expect(startInstallMock).toHaveBeenCalledWith({
      hostId: "host_1",
      hostName: "workstation",
      issue: cursorIssue,
      confirmInterruptingThreads: false,
    });
  });

  it("piles every outdated CLI onto its machine's single line", () => {
    setMachines([
      machineRow("host_1", "workstation", {
        issues: [
          makeUpdateIssue({ provider: "codex" }),
          makeUpdateIssue({ provider: "claude-code" }),
        ],
      }),
    ]);
    renderSection();

    expect(screen.getAllByText("workstation")).toHaveLength(1);
    const row = q('[data-updates-machine="host_1"]');
    expect(
      [...(row?.querySelectorAll("[data-provider-avatar]") ?? [])].map((a) =>
        a.getAttribute("data-provider-avatar"),
      ),
    ).toEqual(["codex", "claude-code"]);
    expect(row?.querySelector("[data-provider-manual]")).toBeNull();
    expect(row?.querySelector("[data-provider-activity]")).toBeNull();
    fireEvent.click(
      row?.querySelector('[data-provider-avatar="codex"]') as HTMLElement,
    );
    expect(
      row?.querySelectorAll("[data-provider-row] [data-version-metadata]")
        .length,
    ).toBe(2);
  });

  it("shows one quiet line while provider checks are still running", async () => {
    setMachines([machineRow("host_1", "workstation", { statusPending: true })]);
    renderSection();

    const summary = q("[data-updates-summary]");
    expect(summary?.textContent).toBe("Checking for updates…");
    expect(summary?.querySelector('[data-icon="Loading"]')).not.toBeNull();
    expect(screen.queryByText(/Nothing to update/)).toBeNull();
    expect(q("[data-updates-machine]")).toBeNull();
  });

  it("ignores repeat Retry clicks while the retry is running", () => {
    const onClick = vi.fn();
    renderWithProviders(
      <UpdateActionButton
        label="Retry on homelab now"
        icon="RotateCcw"
        loading
        onClick={onClick}
      />,
      { tooltip: true },
    );

    fireEvent.click(btn("Retry on homelab now"));
    expect(onClick).not.toHaveBeenCalled();
  });

  it("keeps error red on the reason and off the recovery", () => {
    const machine = machineRow("host_1", "workstation", { statusError: true });
    machine.startupCheckError =
      "Automatic CLI update failed. The version query failed.";
    setMachines([machine]);
    renderSection();

    expect(screen.getByText("Couldn't check for updates").className).toContain(
      "text-destructive",
    );
    expect(screen.getByRole("alert").textContent).toBe(
      machine.startupCheckError,
    );
    const retry = btn(/Check workstation's CLIs again/);
    expect(retry.className).not.toContain("text-destructive");
    expect(retry.hasAttribute("disabled")).toBe(false);
  });

  it("leaves never-installed CLIs off an update page", () => {
    const missingCodex = makeUpdateIssue({ provider: "codex" });
    setMachines([
      machineRow("host_1", "workstation", {
        issues: [
          {
            ...missingCodex,
            status: {
              ...missingCodex.status,
              installed: false,
              currentVersion: null,
            },
          },
          makeUpdateIssue({ provider: "claude-code" }),
        ],
      }),
    ]);
    renderSection();

    expect(
      [...document.querySelectorAll("[data-provider-avatar]")].map((a) =>
        a.getAttribute("data-provider-avatar"),
      ),
    ).toEqual(["claude-code"]);
    fireEvent.click(btn("workstation"));
    expect(screen.getByText("Claude Code")).toBeDefined();
    expect(screen.queryByText("Codex")).toBeNull();
  });

  it("swaps Update all for progress while every job is running or queued", () => {
    setMachines([
      machineRow("host_1", "workstation", {
        issues: [
          makeUpdateIssue({ provider: "codex" }),
          makeUpdateIssue({ provider: "claude-code" }),
        ],
      }),
    ]);
    useProviderCliInstallRunnerMock.mockReturnValue(
      createInstallRunner("host_1:codex", ["host_1:claude-code"], {
        runningPhase: "pausing",
      }),
    );
    renderSection();

    expect(qBtn(/Update all/)).toBeNull();
    expect(q("[data-updates-progress]")?.textContent).toBe(
      "Pausing chats 1 of 2",
    );
    expect(
      q('[data-provider-avatar="codex"]')?.getAttribute(
        "data-provider-activity",
      ),
    ).toBe("running");
    expect(
      q('[data-provider-avatar="claude-code"]')?.getAttribute(
        "data-provider-activity",
      ),
    ).toBe("queued");

    fireEvent.click(btn("workstation"));
    expect(
      document.querySelectorAll(
        '[data-updates-machine="host_1"] [data-provider-row] [data-update-state="in-progress"]',
      ).length,
    ).toBe(2);
    expect(qBtn("Update workstation")).toBeNull();
  });

  it("counts progress through an Update all batch", () => {
    setMachines([
      machineRow("host_1", "workstation", {
        issues: [
          makeUpdateIssue({ provider: "codex" }),
          makeUpdateIssue({ provider: "claude-code" }),
          makeUpdateIssue({ provider: "acp-cursor" }),
        ],
      }),
    ]);

    const progress = () => q("[data-updates-progress]")?.textContent ?? null;
    useProviderCliInstallRunnerMock.mockReturnValue(
      createInstallRunner("host_1:codex", [
        "host_1:claude-code",
        "host_1:acp-cursor",
      ]),
    );

    const view = renderSection();
    expect(progress()).toBe("Updating 1 of 3");

    useProviderCliInstallRunnerMock.mockReturnValue(
      createInstallRunner("host_1:claude-code", ["host_1:acp-cursor"]),
    );
    view.rerender(<UpdatesSettingsSection />);
    expect(progress()).toBe("Updating 2 of 3");

    useProviderCliInstallRunnerMock.mockReturnValue(
      createInstallRunner("host_1:acp-cursor", []),
    );
    view.rerender(<UpdatesSettingsSection />);
    expect(progress()).toBe("Updating 3 of 3");

    useProviderCliInstallRunnerMock.mockReturnValue(createInstallRunner());
    view.rerender(<UpdatesSettingsSection />);
    expect(progress()).toBeNull();
    expect(btn("Update all 3 CLI tools")).toBeDefined();
  });

  it("keeps a provider update failure and its command log on the machine", () => {
    const issue = makeUpdateIssue({ provider: "claude-code" });

    const logDialogState = {
      displayName: "Claude Code",
      log: "$ claude update\npermission denied\n",
      message: "Command exited with code 1",
      title: "Claude Code update log",
    };

    setMachines([machineRow("host_1", "workstation", { issues: [issue] })]);
    useProviderCliInstallRunnerMock.mockReturnValue(
      createInstallRunner(null, [], {
        failuresByJobKey: new Map([
          [
            "host_1:claude-code",
            {
              issueFingerprint: issue.fingerprint,
              kind: "interrupted",
              logDialogState,
            },
          ],
        ]),
      }),
    );
    renderSection();

    expect(screen.getByText("Claude Code failed").className).toContain(
      "text-destructive",
    );
    expect(
      q('[data-provider-avatar="claude-code"]')?.getAttribute(
        "data-provider-activity",
      ),
    ).toBe("failed");
    fireEvent.click(btn("Failed · Retry failed updates on workstation"));
    expect(startInstallMock).toHaveBeenCalledWith({
      hostId: "host_1",
      hostName: "workstation",
      issue,
      confirmInterruptingThreads: false,
    });

    fireEvent.click(btn("workstation"));
    expect(
      screen.getByText("Connection lost during update").className,
    ).toContain("sr-only");
    expect(screen.queryByText("Command exited with code 1")).toBeNull();
    expect(btn("Failed · Retry Claude Code on workstation")).toBeDefined();
    fireEvent.click(btn("View Claude Code update log"));
    expect(getProviderCliInstallSnapshot().logDialogState).toEqual(
      logDialogState,
    );
  });

  it("forces the web update check and shows the upgrade command inline", async () => {
    const availableVersion = makeSystemVersion({
      latestVersion: "0.0.6",
      updateAvailable: true,
    });

    setInventory({ systemVersion: availableVersion, appUpdateAvailable: true });
    vi.mocked(sdk.system.version).mockResolvedValue(availableVersion);
    renderSection();

    expect(screen.getByText("npx omnyo-app@latest")).toBeDefined();
    expect(screen.getByText("0.0.6")).toBeDefined();
    const copyButton = btn("Update available · Copy the upgrade command");
    expect(copyButton.textContent).toBe("");
    expect(copyButton.className).not.toContain("bg-secondary");

    const updateSurface = q('[data-updates-domain="omnyo"]')!;
    expect(updateSurface.querySelector(".bg-card")).not.toBeNull();
    expect(updateSurface.querySelector(".divide-y")).not.toBeNull();
    expect(within(updateSurface).getByText("Server")).toBeDefined();
    expect(screen.queryByText(/^Update available/)).toBeNull();
    await waitFor(() =>
      expect(sdk.system.version).toHaveBeenCalledWith({ force: true }),
    );
  });

  it("shows private server release ownership without reporting an npm failure", async () => {
    setInventory({
      systemVersion: makeSystemVersion({
        currentVersion: "0.46.3+private.1",
        source: "private",
        latestVersion: null,
        upgradeCommand: "Use the verified private release installer",
      }),
    });
    renderSection();

    expect(await screen.findByText("Private release")).toBeDefined();
    expect(
      screen.getByText("Use the verified private release installer"),
    ).toBeDefined();
    const updateSurface = q('[data-updates-domain="omnyo"]');

    if (!(updateSurface instanceof HTMLElement))
      throw new Error("Omnyo update section is missing");
    const server = within(updateSurface);
    expect(
      server.queryByText("Couldn't check npm for a newer release."),
    ).toBeNull();
    expect(server.queryByText("Up to date")).toBeNull();
    expect(
      server.queryByRole("button", { name: /Retry the release check/ }),
    ).toBeNull();
  });

  it("shows public server release ownership without private wording", async () => {
    setInventory({
      systemVersion: makeSystemVersion({
        currentVersion: "1.0.349",
        source: "public",
        latestVersion: null,
        upgradeCommand:
          "Update from Settings -> Updates or run omnyo updates app apply",
      }),
    });
    renderSection();

    expect(await screen.findByText("Public release")).toBeDefined();
    expect(
      screen.getByText(
        "Update from Settings -> Updates or run omnyo updates app apply",
      ),
    ).toBeDefined();
    expect(screen.queryByText("Private release")).toBeNull();
  });

  it("checks for desktop updates through the desktop bridge", async () => {
    const desktopInfo = makeDesktopInfo({
      downloadState: "downloaded",
      pendingVersion: "0.0.6",
      updateAvailable: true,
      updateDownloaded: true,
    });

    const checkForUpdates = vi.fn().mockResolvedValue(desktopInfo);
    const installUpdate = vi.fn().mockResolvedValue(undefined);
    setDesktopState({
      api: { checkForUpdates, installUpdate },
      info: desktopInfo,
      inventory: { desktopUpdateReady: true },
    });
    renderSection();

    const relaunch = btn(/Relaunch Omnyo Desktop to finish updating/);
    expect(relaunch.querySelector("img")?.parentElement?.className).toContain(
      "size-3",
    );
    expect(relaunch.className).toContain("border");
    fireEvent.click(relaunch);
    expect(installUpdate).toHaveBeenCalledOnce();
    await waitFor(() => expect(checkForUpdates).toHaveBeenCalledTimes(1));
    expect(sdk.system.version).not.toHaveBeenCalled();
  });

  it("explains an unknown desktop release and retries through the desktop bridge", async () => {
    const desktopInfo = makeDesktopInfo({
      lastCheckedAt: "2026-07-19T00:00:00.000Z",
      latestVersion: null,
    });

    const checkForUpdates = vi.fn().mockResolvedValue(desktopInfo);
    setDesktopState({ api: { checkForUpdates }, info: desktopInfo });
    renderSection();

    const retryBtn = () =>
      btn(/Retry the desktop release check/) as HTMLButtonElement;

    await waitFor(() => {
      expect(checkForUpdates).toHaveBeenCalledTimes(1);
      expect(retryBtn().disabled).toBe(false);
    });
    expect(
      screen.getByText("Couldn't determine the latest desktop release."),
    ).toBeTruthy();

    let finishCheck: (() => void) | undefined;
    checkForUpdates.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishCheck = resolve;
        }),
    );
    fireEvent.click(retryBtn());
    await waitFor(() => {
      expect(checkForUpdates).toHaveBeenCalledTimes(2);
      expect(retryBtn().disabled).toBe(true);
    });
    expect(
      screen.getByText("Checking for a newer desktop release…"),
    ).toBeTruthy();
    await act(async () => finishCheck?.());
    await waitFor(() => expect(retryBtn().disabled).toBe(false));
  });

  it("does not claim a legacy desktop shell is downloading an available update", () => {
    setDesktopState({ info: makeDesktopInfo({ updateAvailable: true }) });
    renderSection();
    expect(screen.getByText("Update available")).toBeDefined();
    expect(screen.queryByText("Downloading in the background…")).toBeNull();
  });

  it("retries a failed desktop download through the desktop bridge", async () => {
    const desktopInfo = makeDesktopInfo({
      downloadState: "failed",
      updateAvailable: true,
    });

    const checkForUpdates = vi.fn().mockResolvedValue(desktopInfo);
    setDesktopState({ api: { checkForUpdates }, info: desktopInfo });
    renderSection();

    await waitFor(() => expect(checkForUpdates).toHaveBeenCalledTimes(1));
    fireEvent.click(btn("Failed · Retry the download"));
    await waitFor(() => expect(checkForUpdates).toHaveBeenCalledTimes(2));
  });

  it("runs every actionable provider update across machines from Update all", async () => {
    const laptopIssue = makeUpdateIssue({ provider: "codex" });
    const homelabIssue = makeUpdateIssue({ provider: "claude-code" });
    setMachines([
      machineRow("host_1", "laptop", { issues: [laptopIssue] }),
      machineRow("host_2", "homelab", { issues: [homelabIssue] }),
    ]);
    renderSection();

    expect(useProviderCliInstallRunnerMock).toHaveBeenCalled();
    expect(btn("laptop")).toBeDefined();
    expect(btn("homelab")).toBeDefined();

    const updateAll = btn("Update all 2 CLI tools");
    expect(updateAll.textContent).toBe("Update all");
    expect(updateAll.firstElementChild?.getAttribute("data-icon")).toBe(
      "Download",
    );

    fireEvent.click(updateAll);
    expect(startInstallMock).toHaveBeenCalledTimes(2);
    expect(startInstallMock).toHaveBeenNthCalledWith(1, {
      hostId: "host_1",
      hostName: "laptop",
      issue: laptopIssue,
      confirmInterruptingThreads: false,
    });
    expect(startInstallMock).toHaveBeenNthCalledWith(2, {
      hostId: "host_2",
      hostName: "homelab",
      issue: homelabIssue,
      confirmInterruptingThreads: false,
    });
  });

  it("shows an external Claude installation as a manual update without an update button", () => {
    setMachines([
      machineRow("host_1", "workstation", {
        issues: [makeManualUpdateIssue({ provider: "claude-code" })],
      }),
    ]);
    renderSection();

    expect(screen.getByText("1 CLI to update in terminal")).toBeDefined();
    expect(
      q('[data-provider-avatar="claude-code"]')?.hasAttribute(
        "data-provider-manual",
      ),
    ).toBe(true);
    expect(qBtn(/Update all/)).toBeNull();

    fireEvent.click(btn("workstation"));
    expect(q('[data-provider-row="claude-code"]')?.textContent).toContain(
      "Update in terminal",
    );
    expect(qBtn("Update workstation")).toBeNull();
    expect(qBtn("Update")).toBeNull();
  });

  it("omits an empty machine container", async () => {
    setMachines([]);
    renderSection();
    expect(q("[data-updates-machine]")).toBeNull();
    expect(screen.queryByText("No machines yet.")).toBeNull();
    expect(screen.getByText("No machines available.")).toBeDefined();
  });

  it("updates Omnyo from the app when the launcher supports it", async () => {
    mockAppUpdate();
    vi.mocked(sdk.system.applyAppUpdate).mockResolvedValue(
      makeAppUpdateStatus({
        activity: {
          output: [],
          phase: "preparing",
          startedAt: "2026-09-23T00:00:00.000Z",
          step: "Downloading omnyo-app 0.0.6",
          targetVersion: "0.0.6",
        },
      }),
    );
    renderSection();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Update available · Download the update and restart Omnyo",
      }),
    );

    await waitFor(() =>
      expect(sdk.system.applyAppUpdate).toHaveBeenCalledWith({
        confirmInterruptingThreads: false,
      }),
    );
    expect(
      await screen.findByText("Downloading omnyo-app 0.0.6"),
    ).toBeDefined();
    expect(sdk.system.appUpdate).toHaveBeenCalledWith({ force: true });
  });

  it("asks before an update interrupts running threads", async () => {
    mockAppUpdate({ runningThreadCount: 2 });
    vi.mocked(sdk.system.applyAppUpdate).mockResolvedValue(
      makeAppUpdateStatus(),
    );
    renderSection();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Update available · Download the update and restart Omnyo",
      }),
    );

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/2 threads are running/)).toBeDefined();
    expect(sdk.system.applyAppUpdate).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Force update" }),
    );
    await waitFor(() =>
      expect(sdk.system.applyAppUpdate).toHaveBeenCalledWith({
        confirmInterruptingThreads: true,
      }),
    );
  });

  it("asks for confirmation when threads started after the status was fetched", async () => {
    mockAppUpdate();
    vi.mocked(sdk.system.applyAppUpdate)
      .mockRejectedValueOnce(
        new OmnyoHttpError({
          body: {
            code: "threads_running",
            details: { runningThreadCount: 1 },
            message: "1 thread is running.",
          },
          code: "threads_running",
          message: "1 thread is running.",
          status: 409,
        }),
      )
      .mockResolvedValueOnce(makeAppUpdateStatus());

    renderSection();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Update available · Download the update and restart Omnyo",
      }),
    );

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/1 thread is running/)).toBeDefined();
    expect(appToast.error).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Force update" }),
    );
    await waitFor(() =>
      expect(sdk.system.applyAppUpdate).toHaveBeenLastCalledWith({
        confirmInterruptingThreads: true,
      }),
    );
  });

  it("installs a private server update once running chats finish without interrupting them", async () => {
    vi.mocked(sdk.system.appUpdate).mockResolvedValue(
      makePrivateUpdateStatus({ runningThreadCount: 2 }),
    );
    vi.mocked(sdk.system.applyAppUpdate).mockResolvedValue(
      makePrivateUpdateStatus({
        activity: waitingForThreads,
        runningThreadCount: 2,
      }),
    );
    renderSection();
    expect(await screen.findByText("0.46.20+private.1")).toBeDefined();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Update available · Schedule the update for idle chats",
      }),
    );

    await waitFor(() =>
      expect(sdk.system.applyAppUpdate).toHaveBeenCalledWith({
        confirmInterruptingThreads: false,
      }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      await screen.findByText("Waiting for 2 running chats"),
    ).toBeDefined();
  });

  it("opens the same server's sign-in page from an existing paired phone and accepts the phone code in the owner browser", async () => {
    const shell = installNativeShellForTest();
    const code = "FACED0123456";
    const path = "/settings/updates?phoneSignIn=1";

    try {
      vi.mocked(sdk.system.mobileUpdateLogin).mockResolvedValue({
        signedIn: false,
      });
      vi.mocked(sdk.system.startMobileUpdateLogin).mockResolvedValue({ code });
      mockAppUpdate();
      renderSection();
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Sign in to server updates",
        }),
      );
      expect(await screen.findByText(code)).toBeDefined();
      expect(screen.getByRole("button", { name: "Copy code" })).toBeDefined();
      fireEvent.click(screen.getByRole("button", { name: "Open sign-in" }));
      expect(shell.messages()).toContainEqual({
        type: "open-external",
        url: new URL(path, window.location.origin).href,
      });
    } finally {
      cleanup();
      removeNativeShellForTest();
    }

    vi.mocked(sdk.system.confirmMobileUpdateLogin).mockResolvedValue({
      ok: true,
    });
    renderWithProviders(<UpdatesSettingsSection />, {
      router: { initialEntries: [path] },
      tooltip: true,
    });
    fireEvent.change(
      await screen.findByLabelText(
        "Enter the sign-in code shown in your Omnyo app.",
      ),
      { target: { value: code.toLowerCase() } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign in this phone" }));
    expect(
      await screen.findByRole("link", { name: "Return to Omnyo" }),
    ).toHaveProperty("href", "omnyo://settings/updates");
    expect(sdk.system.confirmMobileUpdateLogin).toHaveBeenCalledWith({ code });
  });

  it("forces a draining update from a signed-in iOS shell without opening a browser or starting a chat", async () => {
    const shell = installNativeShellForTest();

    try {
      vi.mocked(sdk.system.mobileUpdateLogin).mockResolvedValue({
        signedIn: true,
      });

      const status = makePrivateUpdateStatus({
        activity: waitingForThreads,
        installsWhenIdle: true,
        newTurnsPausedForUpdate: true,
        runningThreadCount: 3,
      });

      vi.mocked(sdk.system.appUpdate).mockResolvedValue(status);
      vi.mocked(sdk.system.applyAppUpdate).mockResolvedValue(status);
      renderSection();
      fireEvent.click(
        await screen.findByRole("button", {
          name: /Pause chats, update Server now/,
        }),
      );
      fireEvent.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "Force update",
        }),
      );
      await waitFor(() =>
        expect(sdk.system.applyAppUpdate).toHaveBeenCalledExactlyOnceWith({
          confirmInterruptingThreads: true,
        }),
      );
      expect(
        shell.messages().some((message) => message.type === "open-external"),
      ).toBe(false);
    } finally {
      removeNativeShellForTest();
    }
  });

  it("confirms Server Force update via native confirm inside iOS NativePresentationProvider", async () => {
    installNativeShellForTest();
    const confirm = vi.fn().mockResolvedValue({ actionId: "confirm" });

    try {
      vi.mocked(sdk.system.mobileUpdateLogin).mockResolvedValue({
        signedIn: true,
      });

      const status = makePrivateUpdateStatus({
        activity: waitingForThreads,
        installsWhenIdle: true,
        newTurnsPausedForUpdate: true,
        runningThreadCount: 3,
      });

      vi.mocked(sdk.system.appUpdate).mockResolvedValue(status);
      vi.mocked(sdk.system.applyAppUpdate).mockResolvedValue(status);
      renderWithProviders(
        <NativePresentationProvider value={{ haptic: vi.fn(), confirm }}>
          <UpdatesSettingsSection />
        </NativePresentationProvider>,
        { router: true, tooltip: true },
      );
      fireEvent.click(
        await screen.findByRole("button", {
          name: /Pause chats, update Server now/,
        }),
      );
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
      expect(confirm).toHaveBeenCalledWith({
        title: "Force update Server?",
        message: "3 chats pause now and resume automatically after restart.",
        actions: [
          { id: "cancel", label: "Cancel", style: "cancel" },
          { id: "confirm", label: "Force update", style: "destructive" },
        ],
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      await waitFor(() =>
        expect(sdk.system.applyAppUpdate).toHaveBeenCalledExactlyOnceWith({
          confirmInterruptingThreads: true,
        }),
      );
    } finally {
      removeNativeShellForTest();
    }
  });

  it("offers native Omnyo account sign-in with browser-code fallback when connect-sign-in is supported", async () => {
    const shell = installNativeShellForTest({
      capabilities: ["connect-sign-in"],
    });

    try {
      vi.mocked(sdk.system.mobileUpdateLogin)
        .mockResolvedValueOnce({ signedIn: false })
        .mockResolvedValue({ signedIn: true });
      mockAppUpdate();
      renderSection();

      const accountButton = await screen.findByRole("button", {
        name: "Sign in with Omnyo account",
      });

      expect(
        screen.getByRole("button", { name: "Sign in with browser code" }),
      ).toBeDefined();

      fireEvent.click(accountButton);

      const request = await waitFor(() => {
        const msg = shell.messages().find((entry) => entry.type === "request");

        if (msg?.type !== "request") throw new Error("waiting for request");

        return msg;
      });

      expect(request.request).toEqual({ kind: "connect-sign-in", payload: {} });

      act(() => {
        new Function(
          "window",
          buildBridgeEventScript({
            type: "response",
            id: request.id,
            response: { ok: true, result: { signedIn: true } },
          }),
        )(window);
      });

      expect(
        await screen.findByRole("button", {
          name: "Update available · Download the update and restart Omnyo",
        }),
      ).toBeDefined();
    } finally {
      removeNativeShellForTest();
    }
  });

  it("updates a waiting private update now, resuming chats, or cancels it", async () => {
    const waiting = makePrivateUpdateStatus({
      activity: waitingForThreads,
      runningThreadCount: 1,
    });

    vi.mocked(sdk.system.appUpdate).mockResolvedValue(waiting);
    vi.mocked(sdk.system.applyAppUpdate).mockResolvedValue(waiting);
    vi.mocked(sdk.system.cancelAppUpdate).mockResolvedValue(
      makePrivateUpdateStatus(),
    );
    renderSection();

    expect(await screen.findByText("Waiting for 1 running chat")).toBeDefined();
    fireEvent.click(btn(/Pause chats, update Server now and resume them/));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText(
        "1 chat pauses now and resumes automatically after restart.",
      ),
    ).toBeDefined();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Force update" }),
    );
    await waitFor(() =>
      expect(sdk.system.applyAppUpdate).toHaveBeenCalledWith({
        confirmInterruptingThreads: true,
      }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Cancel the update/ }),
    );
    await waitFor(() => expect(sdk.system.cancelAppUpdate).toHaveBeenCalled());
  });

  it("offers Drain after current turns while waiting on private updates and renders draining caption", async () => {
    const waiting = makePrivateUpdateStatus({
      activity: {
        phase: "preparing",
        code: null,
        output: [],
        startedAt: waitingForThreads.startedAt,
        step: "Waiting for idle",
        targetVersion: waitingForThreads.targetVersion,
      },
      installsWhenIdle: true,
      runningThreadCount: 2,
      newTurnsPausedForUpdate: false,
    });

    const draining = makePrivateUpdateStatus({
      activity: {
        phase: "preparing",
        code: null,
        output: [],
        startedAt: waitingForThreads.startedAt,
        step: "Draining for restart",
        targetVersion: waitingForThreads.targetVersion,
      },
      installsWhenIdle: true,
      runningThreadCount: 2,
      newTurnsPausedForUpdate: true,
    });

    vi.mocked(sdk.system.appUpdate).mockResolvedValue(waiting);
    vi.mocked(sdk.system.applyAppUpdate).mockResolvedValue(draining);
    renderSection();

    const drainBtn = await screen.findByRole("button", {
      name: /Pause new turns and restart once running chats finish/,
    });

    expect(drainBtn.textContent).toContain("Drain after current turns");

    fireEvent.click(drainBtn);
    await waitFor(() =>
      expect(sdk.system.applyAppUpdate).toHaveBeenCalledWith({
        confirmInterruptingThreads: false,
        drainNewTurns: true,
      }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      await screen.findByText("Draining 2 running chats; new turns paused"),
    ).toBeDefined();
    expect(
      screen.queryByRole("button", { name: /Drain after current turns/ }),
    ).toBeNull();
  });

  it.each(["idle", "preparing"] as const)(
    "can force an idle-only private offer in Settings when %s",
    async (phase) => {
      const status = makePrivateUpdateStatus({
        available: {
          activation: "idle-only",
          channel: "private",
          commit: "b".repeat(40),
          commitCount: null,
          subjects: [],
          version: waitingForThreads.targetVersion,
        },
        activity:
          phase === "idle"
            ? { phase }
            : {
                phase,
                code: null,
                output: [],
                step: "Waiting for idle",
                startedAt: waitingForThreads.startedAt,
                targetVersion: waitingForThreads.targetVersion,
              },
        installsWhenIdle: phase === "preparing",
        runningThreadCount: 1,
      });

      vi.mocked(sdk.system.appUpdate).mockResolvedValue(status);
      vi.mocked(sdk.system.applyAppUpdate).mockResolvedValue(status);
      renderSection();
      fireEvent.click(
        await screen.findByRole("button", {
          name: /Pause chats, update Server now and resume them/,
        }),
      );

      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText(/resumes automatically/)).toBeDefined();
      expect(sdk.system.applyAppUpdate).not.toHaveBeenCalled();
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Force update" }),
      );
      await waitFor(() =>
        expect(sdk.system.applyAppUpdate).toHaveBeenCalledExactlyOnceWith({
          confirmInterruptingThreads: true,
        }),
      );
    },
  );

  it("shows why a source checkout could not check for updates", async () => {
    mockAppUpdate({
      available: null,
      blocked: {
        message: "Could not fetch origin/main: Permission denied (publickey).",
        reason: "fetch-failed",
      },
      current: { commit: "a".repeat(40), version: "0.0.5" },
      support: { kind: "supported", mode: "source" },
    });
    renderSection();
    expect(
      await screen.findByText(
        "Could not fetch origin/main: Permission denied (publickey).",
      ),
    ).toBeDefined();
  });

  it.each(["failed", "cancelled"] as const)(
    "renders the appropriate update controls for a %s result",
    async (outcome) => {
      mockAppUpdate({
        lastResult: {
          acknowledged: false,
          finishedAt: "2026-09-23T00:00:00.000Z",
          from: { commit: null, version: "0.0.5" },
          id: "update-1",
          logTail: ["npm error code E404"],
          message:
            outcome === "cancelled"
              ? "The update was cancelled."
              : "npm install failed",
          outcome,
          phase: outcome === "cancelled" ? null : "install",
          to: { commit: null, version: "0.0.6" },
        },
      });
      renderSection();

      if (outcome === "cancelled") {
        expect(
          await screen.findByRole("button", {
            name: "Update available · Download the update and restart Omnyo",
          }),
        ).toBeDefined();
        expect(screen.queryByText("Last update failed")).toBeNull();

        return;
      }

      expect(await screen.findByText("Last update failed")).toBeDefined();
      expect(btn("View the failed Omnyo update")).toBeDefined();
      expect(
        btn("Failed · Download the update and restart Omnyo"),
      ).toBeDefined();
    },
  );

  it("shows worker blockers and their code while waiting to restart", async () => {
    mockAppUpdate({
      activity: {
        code: "runtime_update_busy",
        output: ["The worker is finishing interrupted chat work."],
        phase: "preparing",
        startedAt: "2026-11-01T06:20:00.000Z",
        step: "Waiting for worker",
        targetVersion: "0.0.6",
      },
      newTurnsPausedForUpdate: true,
    });
    renderSection();

    expect(await screen.findByText("Waiting for worker")).toBeDefined();
    expect(screen.getByText("runtime_update_busy")).toBeDefined();
    expect(
      screen.getByText(/The worker is finishing interrupted chat work/),
    ).toBeDefined();
    expect(screen.queryByText("Restarting")).toBeNull();
  });

  it.each(["idle", "preparing", "draining"] as const)(
    "lets the owner recover a blocked private update while chats are paused (%s)",
    async (phase) => {
      const status = makePrivateUpdateStatus({
        available: null,
        activity:
          phase === "idle"
            ? { phase }
            : phase === "draining"
              ? waitingForThreads
              : {
                  phase,
                  code: null,
                  output: [],
                  step: "Waiting for worker",
                  targetVersion: waitingForThreads.targetVersion,
                  startedAt: waitingForThreads.startedAt,
                },
        blocked: {
          code: "app_update_recovery_required",
          reason: "update-unreadable",
          message: "Worker admission remains held.",
        },
        newTurnsPausedForUpdate: true,
      });

      vi.mocked(sdk.system.appUpdate).mockResolvedValue(status);
      vi.mocked(sdk.system.cancelAppUpdate).mockResolvedValue(
        makePrivateUpdateStatus(),
      );
      renderSection();
      fireEvent.click(
        await screen.findByRole("button", { name: /Cancel the update/ }),
      );
      await waitFor(() =>
        expect(sdk.system.cancelAppUpdate).toHaveBeenCalledOnce(),
      );
      expect(sdk.system.applyAppUpdate).not.toHaveBeenCalled();
    },
  );

  it("shows uncertain handoff recovery details instead of ongoing worker progress", async () => {
    mockAppUpdate({
      activity: {
        code: "runtime_update_busy",
        output: ["The worker is finishing interrupted chat work."],
        phase: "preparing",
        startedAt: "2026-11-01T06:20:00.000Z",
        step: "Waiting for worker",
        targetVersion: "0.0.6",
      },
      blocked: {
        code: "app_update_handoff_uncertain",
        reason: "update-unreadable",
        message:
          "The update handoff is uncertain. Recover this update before starting new work.",
      },
      newTurnsPausedForUpdate: true,
    });
    renderSection();

    expect(await screen.findByText("Update blocked")).toBeDefined();
    expect(screen.getByText("app_update_handoff_uncertain")).toBeDefined();
    expect(screen.getByText(/The update handoff is uncertain/)).toBeDefined();
    expect(screen.queryByText("runtime_update_busy")).toBeNull();
    expect(q('[data-update-state="in-progress"]')).toBeNull();
  });

  it("keeps acknowledged update failures available for inspection and retry", async () => {
    mockAppUpdate({
      lastResult: {
        acknowledged: true,
        errorCode: "runtime_update_busy",
        finishedAt: "2026-11-01T06:24:56.542Z",
        from: { commit: null, version: "0.0.5" },
        id: "update-1",
        logTail: [],
        message: "The worker did not finish stopping. Chats resumed.",
        outcome: "failed",
        phase: "prepare",
        to: { commit: null, version: "0.0.6" },
      },
    });
    renderSection();

    expect(await screen.findByText("Last update failed")).toBeDefined();
    expect(btn("View the failed Omnyo update")).toBeDefined();
    expect(btn("Failed · Download the update and restart Omnyo")).toBeDefined();
  });

  it("marks a failed update once when no retry is available", async () => {
    mockAppUpdate({
      available: null,
      lastResult: {
        acknowledged: false,
        finishedAt: "2026-09-23T00:00:00.000Z",
        from: { commit: null, version: "0.0.5" },
        id: "update-1",
        logTail: ["npm error code E404"],
        message: "npm install failed",
        outcome: "failed",
        phase: "install",
        to: { commit: null, version: "0.0.6" },
      },
    });
    renderSection();

    expect(
      await screen.findByRole("button", {
        name: "View the failed Omnyo update",
      }),
    ).toBeDefined();
    expect(q('[data-update-state="failed"]')).toBeNull();
  });

  it.each([
    {
      installKind: "source" as const,
      currentCommit: "a".repeat(40),
      latestVersion: "9.9.9",
      updateAvailable: true,
    },
    {
      installKind: "source" as const,
      currentCommit: null,
      latestVersion: null,
      updateAvailable: false,
    },
    {
      installKind: "npm" as const,
      currentCommit: null,
      latestVersion: null,
      updateAvailable: false,
    },
  ])(
    "does not claim freshness without a relevant check: %j",
    async (version) => {
      setInventory({
        machines: [{ ...machineRow("host_primary"), providerStatus: null }],
        systemVersion: makeSystemVersion(version),
      });
      renderSection();

      await screen.findByText("Server");
      expect(screen.queryByText("Latest unknown")).toBeNull();
      expect(q('[data-icon="CircleQuestion"]')).toBeNull();
      expect(screen.queryByText("Up to date")).toBeNull();
      expect(qBtn("Update available · Copy the upgrade command")).toBeNull();

      if (version.installKind === "npm") {
        expect(
          await screen.findByText("Couldn't check npm for a newer release."),
        ).toBeDefined();
      }

      if (version.installKind === "source") {
        expect(
          screen.queryByText(
            "Update this checkout with Git. Automatic update checks are off.",
          ),
        ).toBeNull();
        expect(screen.getByText("Source checkout")).toBeDefined();
        expect(
          screen.getByText(
            version.currentCommit === null ? "Build 0.0.5" : "aaaaaaa",
          ),
        ).toBeDefined();
        expect(screen.queryByText(/9.9.9/)).toBeNull();
      }
    },
  );

  it.each([true, false])(
    "explains why a source checkout cannot update without an action (incoming: %s)",
    async (incoming) => {
      setInventory({
        systemVersion: makeSystemVersion({
          latestVersion: null,
          installKind: "source",
        }),
      });
      mockAppUpdate({
        available: incoming
          ? {
              channel: "main",
              commit: "b".repeat(40),
              commitCount: 3,
              subjects: ["Fix bug"],
              version: "0.0.5",
            }
          : null,
        blocked: {
          message:
            "The checkout is on feature. Only main can be updated from the app.",
          reason: "not-on-main",
        },
        current: { commit: "a".repeat(40), version: "0.0.5" },
        support: { kind: "supported", mode: "source" },
      });
      renderSection();

      expect(
        await screen.findByText(
          "The checkout is on feature. Only main can be updated from the app.",
        ),
      ).toBeDefined();

      if (incoming)
        expect(screen.getByText("bbbbbbb (+3 commits)")).toBeDefined();
      else expect(screen.queryByText("bbbbbbb (+3 commits)")).toBeNull();
      expect(q('[data-icon="Terminal"]')).toBeNull();
      expect(q('[data-update-state="update-available"]')).toBeNull();
      expect(screen.getByText("Source checkout")).toBeDefined();
      expect(
        qBtn("Update available · Download the update and restart Omnyo"),
      ).toBeNull();
    },
  );

  function useDesktopApp() {
    const desktopInfo = makeDesktopInfo({ latestVersion: "0.0.5" });
    const checkForUpdates = vi.fn().mockResolvedValue(desktopInfo);
    setDesktopState({
      api: { checkForUpdates, installUpdate: vi.fn() },
      info: desktopInfo,
    });

    return { checkForUpdates };
  }

  const desktopFleet = () =>
    makeInventory({
      machines: [
        machineRow("host_primary", "bee"),
        machineRow("host_laptop", "laptop"),
      ],
    });

  it("updates a server the desktop does not own from its own Server row", async () => {
    const { checkForUpdates } = useDesktopApp();
    hostDaemon.localDaemonHostId = "host_laptop";
    useUpdateInventoryMock.mockReturnValue(desktopFleet());
    mockAppUpdate();
    vi.mocked(sdk.system.applyAppUpdate).mockResolvedValue(
      makeAppUpdateStatus(),
    );
    renderSection();

    const omnyoCard = q('[data-updates-domain="omnyo"]');

    if (omnyoCard === null) throw new Error("expected the Omnyo card");
    fireEvent.click(
      await within(omnyoCard).findByRole("button", {
        name: "Update available · Download the update and restart Omnyo",
      }),
    );
    expect(within(omnyoCard).getByText("Server")).toBeDefined();
    expect(within(omnyoCard).getByText("Desktop")).toBeDefined();
    expect(
      omnyoCard.querySelectorAll('[data-omnyo-update-role="app"]'),
    ).toHaveLength(2);
    await waitFor(() =>
      expect(sdk.system.applyAppUpdate).toHaveBeenCalledWith({
        confirmInterruptingThreads: false,
      }),
    );
    await waitFor(() => {
      expect(checkForUpdates).toHaveBeenCalledOnce();
      expect(sdk.system.appUpdate).toHaveBeenCalledWith({ force: true });
    });
  });

  it("shows a Desktop row under Server and relaunches downloaded desktop updates", async () => {
    const desktopInfo = makeDesktopInfo({
      downloadState: "downloaded",
      pendingVersion: "0.0.6",
      updateAvailable: true,
      updateDownloaded: true,
    });

    const installUpdate = vi.fn().mockResolvedValue(undefined);
    setDesktopState({
      api: {
        checkForUpdates: vi.fn().mockResolvedValue(desktopInfo),
        installUpdate,
      },
      info: desktopInfo,
    });
    useUpdateInventoryMock.mockReturnValue(desktopFleet());
    mockAppUpdate();
    renderSection();

    const omnyoCard = q('[data-updates-domain="omnyo"]');

    if (omnyoCard === null) throw new Error("expected the Omnyo card");
    const desktopName = await within(omnyoCard).findByText("Desktop");
    const serverName = within(omnyoCard).getByText("Server");
    expect(
      serverName.compareDocumentPosition(desktopName) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(serverName.className).toBe(desktopName.className);
    expect(serverName.className).toContain("w-16");
    expect(q("[data-updates-device]")).toBeNull();
    fireEvent.click(
      within(omnyoCard).getByRole("button", {
        name: /Relaunch Omnyo Desktop to finish updating/,
      }),
    );
    expect(installUpdate).toHaveBeenCalledOnce();
  });

  it("offers Force relaunch before a failed attempt and waits for confirmation", async () => {
    const info = makeDesktopInfo({
      downloadState: "downloaded",
      pendingVersion: "0.0.6",
      updateAvailable: true,
      updateDownloaded: true,
      updateImpact: "desktop-only",
    });

    const installUpdate = vi.fn().mockResolvedValue(undefined);
    setDesktopState({
      api: { checkForUpdates: vi.fn().mockResolvedValue(info), installUpdate },
      info,
    });
    useUpdateInventoryMock.mockReturnValue(desktopFleet());
    const status = createDeferredPromise<SystemAppUpdateStatus>();
    vi.mocked(sdk.system.appUpdate).mockReturnValue(status.promise);
    const buttons: (Element | null)[] = [];
    renderWithProviders(
      <Profiler
        id="desktop"
        onRender={() => {
          buttons.push(
            document.querySelector(
              'button[aria-label*="Force relaunch Omnyo Desktop"]',
            ),
          );
        }}
      >
        <UpdatesSettingsSection />
      </Profiler>,
      { router: true, tooltip: true },
    );

    const force = screen.getByRole("button", {
      name: /Force relaunch Omnyo Desktop/,
    });

    force.focus();
    expect(screen.queryByText("Server")).toBeNull();
    status.resolve(makeAppUpdateStatus());
    await screen.findByText("Server");
    expect(
      screen.getByRole("button", { name: /Force relaunch Omnyo Desktop/ }),
    ).toBe(force);
    expect(buttons.length).toBeGreaterThan(1);
    expect(buttons.every((button) => button === force)).toBe(true);
    expect(document.activeElement).toBe(force);
    fireEvent.click(force);
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("remote server will keep running");
    expect(installUpdate).not.toHaveBeenCalled();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Force relaunch" }),
    );
    expect(installUpdate).toHaveBeenCalledExactlyOnceWith({ force: true });
  });

  it("asks before forcing a busy Desktop relaunch and calls installUpdate({ force: true })", async () => {
    const desktopInfo = makeDesktopInfo({
      downloadState: "downloaded",
      pendingVersion: "1.0.242",
      updateAvailable: true,
      updateDownloaded: true,
    });

    const installUpdate = vi
      .fn()
      .mockRejectedValueOnce(
        new Error("[desktop_update_busy:2] 2 chats are still running."),
      )
      .mockResolvedValueOnce(undefined);

    setDesktopState({
      api: {
        checkForUpdates: vi.fn().mockResolvedValue(desktopInfo),
        installUpdate,
      },
      info: desktopInfo,
    });
    useUpdateInventoryMock.mockReturnValue(desktopFleet());
    mockAppUpdate();
    renderSection();

    const omnyoCard = q('[data-updates-domain="omnyo"]');

    if (omnyoCard === null) throw new Error("expected the Omnyo card");
    await within(omnyoCard).findByText("Desktop");
    await within(omnyoCard).findByText("Server");
    fireEvent.click(
      within(omnyoCard).getByRole("button", {
        name: /Relaunch Omnyo Desktop to finish updating/,
      }),
    );

    expect(installUpdate).toHaveBeenCalledOnce();
    expect(appToast.error).not.toHaveBeenCalled();

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Force relaunch Desktop?")).toBeDefined();
    expect(
      within(dialog).getByText(/2 running chats are active/),
    ).toBeDefined();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Force relaunch" }),
    );
    expect(installUpdate).toHaveBeenLastCalledWith({ force: true });
  });

  it("passes hostName to startInstall and delegates provider CLI force confirmation globally", async () => {
    const codexIssue = makeUpdateIssue({ provider: "codex" });
    setMachines([
      machineRow("host_1", "workstation", { issues: [codexIssue] }),
    ]);
    useProviderCliInstallRunnerMock.mockReturnValue({
      ...createInstallRunner(),
      pendingForceConfirmation: {
        hostId: "host_1",
        hostName: "workstation",
        issue: codexIssue,
        runningThreadCount: 2,
      },
    });
    renderSection();

    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(btn("workstation"));
    fireEvent.click(btn("Update workstation"));
    expect(startInstallMock).toHaveBeenCalledWith({
      hostId: "host_1",
      hostName: "workstation",
      issue: codexIssue,
      confirmInterruptingThreads: false,
    });
  });

  it("keeps one desktop row when the desktop runs the server itself", async () => {
    useDesktopApp();
    hostDaemon.localDaemonHostId = "host_primary";
    useUpdateInventoryMock.mockReturnValue(desktopFleet());
    mockAppUpdate({ support: { kind: "unsupported", reason: "desktop" } });
    renderSection();

    await waitFor(() => expect(sdk.system.appUpdate).toHaveBeenCalled());
    expect(screen.getByText("Desktop")).toBeDefined();
    expect(screen.queryByText("Server")).toBeNull();
    expect(
      document.querySelectorAll('[data-omnyo-update-role="app"]'),
    ).toHaveLength(1);
    expect(
      qBtn("Update available · Download the update and restart Omnyo"),
    ).toBeNull();
  });

  it("shows the worker blocker reason when an idle-only update is waiting for idle", async () => {
    mockAppUpdate({
      support: { kind: "supported", mode: "private" },
      available: {
        channel: "private",
        commit: "abc1234",
        commitCount: null,
        subjects: [],
        version: "1.0.198",
        activation: "idle-only",
      },
      activity: {
        code: null,
        output: [],
        phase: "preparing",
        startedAt: "2026-11-28T03:13:50.140Z",
        step: "Waiting for idle",
        targetVersion: "1.0.198",
      },
      installsWhenIdle: true,
      idleWaitReason: "Worker activity prevents a runtime update: previews 1",
      runningThreadCount: 0,
    });
    renderSection();
    await waitFor(() =>
      expect(
        screen.getByText(
          "Worker activity prevents a runtime update: previews 1. Use Force update to restart immediately.",
        ),
      ).toBeDefined(),
    );
  });

  it("wraps waiting update actions on a separate layout element inside the row container", async () => {
    mockAppUpdate({
      support: { kind: "supported", mode: "public" },
      available: {
        channel: "public",
        commit: null,
        commitCount: null,
        subjects: [],
        version: "0.46.20",
      },
      activity: {
        code: null,
        output: [],
        phase: "preparing",
        startedAt: "2026-11-28T03:13:50.140Z",
        step: "Waiting for idle",
        targetVersion: "0.46.20",
      },
      installsWhenIdle: true,
      runningThreadCount: 1,
      newTurnsPausedForUpdate: false,
    });
    renderSection();

    await screen.findByText("Waiting for 1 running chat");

    const omnyoCard = q('[data-updates-domain="omnyo"]');

    if (omnyoCard === null) throw new Error("expected the Omnyo card");

    const rowContainer = omnyoCard.querySelector(
      '[class*="@container/update-row"]',
    );

    expect(rowContainer).not.toBeNull();
    expect(rowContainer?.className).not.toContain("grid");

    const layoutRow = rowContainer?.firstElementChild;

    expect(layoutRow?.className).toContain("flex-wrap");
    expect(layoutRow?.className).toContain(
      "@min-[34rem]/update-row:grid-cols-[minmax(0,1fr)_auto]",
    );

    const forceButton = within(omnyoCard).getByRole("button", {
      name: /Pause chats, update Server now and resume them/,
    });

    const actionsWrapper = forceButton.parentElement?.parentElement;

    expect(actionsWrapper?.className).toContain("flex-wrap");
    expect(actionsWrapper?.className).toContain("min-h-5");
    expect(actionsWrapper?.className).toContain("@min-[34rem]/update-row:h-5");
    expect(actionsWrapper?.className).toContain(
      "@min-[34rem]/update-row:flex-nowrap",
    );
  });

  it("shows a Retry button when a public feed check is blocked with fetch-failed", async () => {
    const blockedStatus: SystemAppUpdateStatus = {
      activity: { phase: "idle" },
      available: null,
      blocked: {
        message: "Could not fetch public release feed: fetch failed",
        reason: "fetch-failed",
      },
      current: { commit: "a".repeat(40), version: "1.0.409" },
      idleWaitReason: null,
      installsWhenIdle: false,
      lastResult: null,
      newTurnsPausedForUpdate: false,
      runningThreadCount: 0,
      support: { kind: "supported", mode: "public" },
    };

    mockAppUpdate(blockedStatus);
    renderSection();

    const retry = await screen.findByRole("button", {
      name: /Retry the release check/,
    });

    const callsBefore = vi.mocked(sdk.system.appUpdate).mock.calls.length;
    mockAppUpdate({
      ...blockedStatus,
      blocked: null,
    });
    fireEvent.click(retry);

    await waitFor(() =>
      expect(vi.mocked(sdk.system.appUpdate).mock.calls.length).toBeGreaterThan(
        callsBefore,
      ),
    );
  });

  it("resets the global update check lock if a check times out", async () => {
    startAppUpdateCheck(() => new Promise<void>(() => undefined), {
      timeoutMs: 20,
    });

    expect(getAppUpdateCheckSnapshot()).toBe(true);

    await waitFor(() => expect(getAppUpdateCheckSnapshot()).toBe(false));
    expect(appToast.error).toHaveBeenCalledWith(
      "Update check failed",
      expect.objectContaining({
        description: "Timed out checking for updates.",
      }),
    );
  });

  it("does not keep Check for updates spinning while host provider-CLI status is pending", async () => {
    const host = makeHostFixture({
      id: "host_slow",
      name: "slow-box",
      status: "connected",
    });

    setMachines([machineRow(host.id, host.name, { statusPending: true })]);
    vi.mocked(sdk.system.version).mockResolvedValue(
      makeInventory().systemVersion!,
    );
    vi.mocked(sdk.system.appUpdate).mockResolvedValue({
      activity: { phase: "idle" },
      available: null,
      blocked: null,
      current: { commit: "a".repeat(40), version: "1.0.409" },
      idleWaitReason: null,
      installsWhenIdle: false,
      lastResult: null,
      newTurnsPausedForUpdate: false,
      runningThreadCount: 0,
      support: { kind: "supported", mode: "public" },
    });

    renderSection();

    await waitFor(() => expect(sdk.system.appUpdate).toHaveBeenCalled());
    await waitFor(() => expect(getAppUpdateCheckSnapshot()).toBe(false));
    expect(
      screen.getByRole("button", { name: "Check for updates" }),
    ).toBeDefined();
  });
});
