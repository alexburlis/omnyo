// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { defaultAppSettings } from "@omnyo/domain";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { OnboardingFlow } from "./OnboardingFlow";
import { OnboardingGate } from "./OnboardingGate";

type MockPlugin = {
  id: string;
  name: string;
  description: string;
  icon: string | null;
  enabled: boolean;
  logoUrl?: string | null;
  compactIconUrl?: string | null;
};

const state = vi.hoisted(() => ({
  navigate: vi.fn(),
  setPluginEnabled: vi.fn(),
  enableArchiveCleanup: vi.fn(),
  updateGeneralSettingsMutate: vi.fn(),
  updateTeamMeMutate: vi.fn(),
  updateWorkspaceMutateAsync: vi.fn(),
  createInviteMutateAsync: vi.fn(),
  createProjectMutateAsync: vi.fn(),
  chooseUsagePrivacy: vi.fn(),
  detectProviderClis: vi.fn(),
  callRpc: vi.fn(),
  refetchConfig: vi.fn(),
  refetchPlugins: vi.fn(),
  refetchStates: vi.fn(),
  refetchProviders: vi.fn(async () => ({ data: [] as unknown[] })),
  refetchCliStatus: vi.fn(async () => ({
    data: {} as Record<string, unknown>,
  })),
  refetchRepos: vi.fn(async () => ({
    data: { repos: [] as unknown[], truncated: false },
  })),
  refetchMacosPermissions: vi.fn(),
  toastError: vi.fn(),
  closeTerminalMutate: vi.fn(),
  createTerminalMutateAsync: vi.fn(async () => ({ id: "term_1" })),
  startInstall: vi.fn(),
  eraseUsagePrivacy: vi.fn(),
  openCreateDialog: vi.fn(),
  submitProjectPath: vi.fn(),
  onPathDialogOpenChange: vi.fn(),
  openPrivacySettings: vi.fn(),
  repairLaunchAgent: vi.fn(),
  startMacosDrag: vi.fn(),
  revealMacosBundle: vi.fn(),
  emptyQueuedJobKeys: new Set<string>(),
  emptyFailuresByJobKey: new Map(),
  emptyProviders: [] as unknown[],
  emptyHosts: [] as unknown[],
  emittedEvents: [] as Array<{
    name: string;
    properties?: Record<string, unknown>;
  }>,
  desktopInfo: null as Record<string, unknown> | null,
  pluginsData: undefined as { plugins: MockPlugin[] } | undefined,
  pluginsIsError: false,
  systemConfigData: undefined as Record<string, unknown> | undefined,
  systemConfigIsError: false,
  systemConfigFailureCount: 0,
  hostId: "host_1" as string | null,
  hostName: "Mac",
  hostStatus: "connected",
  providerStates: [] as Array<Record<string, unknown>>,
  providerStatesIsError: false,
  cliStatusData: {} as Record<string, unknown>,
  reposData: undefined as { repos: unknown[]; truncated: boolean } | undefined,
  reposIsPending: false,
  reposIsError: false,
  macosPermissionsData: undefined as Record<string, unknown> | undefined,
  macosPermissionsIsFetching: false,
  navProjects: [] as unknown[],
  teamMeData: undefined as Record<string, unknown> | undefined,
  teamMeFetching: false,
  usageData: {
    count: {
      choice: "unset",
      effective: true,
      reason: "default",
      noticeRequired: false,
      attemptedWeek: null,
    },
    product: {
      choice: "unset",
      effective: false,
      reason: "consent-required",
      erasure: "none",
      rawRetentionDays: 30,
    },
  } as Record<string, unknown>,
  usageError: null as string | null,
}));

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();

  return {
    ...actual,
    useNavigate: () => state.navigate,
    useLocation: () => ({ pathname: "/", search: "", hash: "" }),
  };
});

vi.mock("@omnyo/shared-ui/hooks/use-media-query", () => ({
  useMediaQuery: () => false,
}));

vi.mock("@/components/dialogs/AddMachineDialog", () => ({
  AddMachineDialog: () => null,
}));

vi.mock("@/components/dialogs/ProjectPathDialog", () => ({
  ProjectPathDialog: () => null,
}));

vi.mock("@/components/permissions/MacosAppDragTile", () => ({
  MacosAppDragTile: () => <div data-testid="macos-drag-tile" />,
}));

vi.mock("@/components/plugin/PluginSettingsSections", () => ({
  PluginSettingsSections: ({ pluginId }: { pluginId: string }) => (
    <div data-testid={`plugin-settings-${pluginId}`} />
  ),
  PluginOnboardingSettingsSections: ({
    pluginId,
    sectionId,
  }: {
    pluginId: string;
    sectionId?: string;
  }) => <div data-testid={`embedded-${pluginId}-${sectionId ?? "default"}`} />,
}));

vi.mock("@/components/plugin/useSetPluginEnabled", () => ({
  useSetPluginEnabled: () => state.setPluginEnabled,
}));

vi.mock("@/components/provider-cli/provider-cli-install", () => ({
  buildProviderCliIssue: () => null,
  hasProviderCliAction: () => false,
  useProviderCliInstallRunner: () => ({
    runningJobKey: null,
    queuedJobKeys: state.emptyQueuedJobKeys,
    failuresByJobKey: state.emptyFailuresByJobKey,
    startInstall: state.startInstall,
  }),
}));

vi.mock("@/components/provider-cli/provider-cli-install-store", () => ({
  openProviderCliInstallLog: vi.fn(),
  providerCliJobKey: (hostId: string, providerId: string) =>
    `${hostId}:${providerId}`,
}));

vi.mock("@/components/pickers/AntigravitySignIn", () => ({
  AntigravitySignIn: ({
    hostId,
    autoStart,
    onSuccess,
  }: {
    hostId: string;
    autoStart: boolean;
    onSuccess: () => void;
  }) =>
    autoStart ? (
      <button type="button" onClick={onSuccess}>
        Verify {hostId}
      </button>
    ) : null,
}));

vi.mock("@/components/thread/terminal/ThreadTerminalView", () => ({
  ThreadTerminalView: () => <div data-testid="terminal" />,
}));

vi.mock("@/components/ui/app-toast", () => ({
  appToast: {
    error: (...args: unknown[]) => state.toastError(...args),
    success: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("@/components/storage/ArchiveStorageCleanupBannerHost", async () => {
  const { z } = await import("zod");

  return {
    storageRetentionStateSchema: z.object({
      policy: z.object({
        deleteStorageOnArchive: z.boolean(),
      }),
    }),
    enableArchiveStorageCleanupPolicy: (...args: unknown[]) =>
      state.enableArchiveCleanup(...args),
  };
});

vi.mock("@/hooks/mutations/project-mutations", () => ({
  useCreateProject: () => ({ mutateAsync: state.createProjectMutateAsync }),
}));

vi.mock("@/hooks/mutations/settings-mutations", () => ({
  useUpdateGeneralSettings: () => ({
    mutate: state.updateGeneralSettingsMutate,
  }),
}));

vi.mock("@/hooks/queries/host-queries", () => ({
  useHosts: () => ({
    data:
      state.hostId === null
        ? state.emptyHosts
        : [
            {
              id: state.hostId,
              name: state.hostName,
              status: state.hostStatus,
            },
          ],
  }),
  usePrimaryHost: () =>
    state.hostId === null
      ? null
      : { id: state.hostId, name: state.hostName, status: state.hostStatus },
  useHostDiscoveredRepos: () => ({
    data: state.reposData,
    isPending: state.reposIsPending,
    isError: state.reposIsError,
    refetch: state.refetchRepos,
  }),
}));

vi.mock("@/hooks/queries/macos-permissions-queries", () => ({
  useHostMacosPermissions: () => ({
    data: state.macosPermissionsData,
    isFetching: state.macosPermissionsIsFetching,
    refetch: state.refetchMacosPermissions,
  }),
  useMacosPermissionsActions: () => ({
    openPrivacySettings: state.openPrivacySettings,
    canOpenSettingsForPermission: () => true,
    canDragMacosAppBundle: false,
    canRevealMacosAppBundle: false,
    startMacosAppBundleDrag: state.startMacosDrag,
    revealMacosAppBundle: state.revealMacosBundle,
    attribution: null,
    serviceCurrent: true,
    canRepairLaunchAgent: false,
    repairPhase: "idle",
    repairLaunchAgent: state.repairLaunchAgent,
    actionError: null,
  }),
}));

vi.mock("@/hooks/queries/plugin-settings-queries", () => ({
  usePluginList: () => ({
    data: state.pluginsData,
    isError: state.pluginsIsError,
    isPending: state.pluginsData === undefined && !state.pluginsIsError,
    refetch: state.refetchPlugins,
  }),
}));

vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigation: () => ({
    data: { projects: state.navProjects },
  }),
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: state.systemConfigData,
    isError: state.systemConfigIsError,
    failureCount: state.systemConfigFailureCount,
    refetch: state.refetchConfig,
  }),
  useSystemExecutionOptions: () => ({ data: undefined }),
  useSystemProviderStates: () => ({
    data:
      state.hostId === null ? undefined : { providers: state.providerStates },
    isError: state.providerStatesIsError,
    refetch: state.refetchStates,
  }),
  useSystemProviders: () => ({
    data: state.emptyProviders,
    refetch: state.refetchProviders,
  }),
  useHostProviderCliStatus: () => ({
    data: state.cliStatusData,
    isPending: false,
    refetch: state.refetchCliStatus,
  }),
}));

vi.mock("@/hooks/queries/thread-terminal-queries", () => ({
  useCreateTerminal: () => ({
    mutateAsync: state.createTerminalMutateAsync,
  }),
  useCloseTerminal: () => ({ mutate: state.closeTerminalMutate }),
}));

vi.mock("@/hooks/useDesktopIsFullScreen", () => ({
  useDesktopIsFullScreen: () => false,
}));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({
    localHostId: state.hostId,
    isLocalDaemonHost: () => true,
  }),
}));

vi.mock("@/hooks/useQuickCreateProject", () => ({
  useQuickCreateProjectController: () => ({
    projectPathDialog: {
      target: null,
      onOpenChange: state.onPathDialogOpenChange,
    },
    isCreating: false,
    platform: "darwin",
    hostId: state.hostId,
    hostName: state.hostName,
    hosts: state.emptyHosts,
    openCreateDialog: state.openCreateDialog,
    submitProjectPath: state.submitProjectPath,
  }),
}));

vi.mock("@/lib/omnyo-desktop", () => ({
  MACOS_APP_REGION_NO_DRAG_CLASS: "",
  MACOS_WINDOW_DRAG_CLASS: "",
  getOmnyoDesktopInfo: () => state.desktopInfo,
  getDesktopBrowserApi: () =>
    (state.desktopInfo as { browser?: unknown } | null)?.browser,
  shouldReserveMacosTrafficLights: () => false,
}));

vi.mock("@/lib/sdk", () => ({
  sdk: {
    hosts: {
      detectProviderClis: (...args: unknown[]) =>
        state.detectProviderClis(...args),
      rtkStatus: vi.fn(async () => ({ installed: false, version: null })),
      installRtk: vi.fn(async () => ({ installed: true, version: "1.0.0" })),
    },
    skills: { list: vi.fn(async () => ({ skills: [] })) },
    files: { read: vi.fn(async () => ({ content: "" })) },
    terminals: {
      list: vi.fn(async () => ({ terminals: [] })),
      close: vi.fn(async () => ({})),
    },
    plugins: {
      callRpc: (...args: unknown[]) => state.callRpc(...args),
    },
  },
}));

vi.mock("@/lib/team", () => ({
  TEAM_CHAT_PLUGIN_ID: "team-chat",
  TEAM_CHAT_ROUTE_PATH: "/plugins/team-chat/chat",
  useTeamMe: () => ({
    data: state.teamMeData,
    isFetching: state.teamMeFetching,
  }),
  useUpdateTeamMe: () => ({ mutate: state.updateTeamMeMutate }),
  useUpdateWorkspaceName: () => ({
    mutateAsync: state.updateWorkspaceMutateAsync,
  }),
  useCreateTeamInvite: () => ({
    mutateAsync: state.createInviteMutateAsync,
  }),
}));

vi.mock("@/components/settings/UsagePrivacyControls", () => ({
  useUsagePrivacy: () => ({
    data: state.usageData,
    isError: state.usageError !== null,
    error: state.usageError,
    busy: false,
    choose: state.chooseUsagePrivacy,
    erase: state.eraseUsagePrivacy,
  }),
}));

vi.mock("@/lib/clipboard", () => ({
  copyToClipboardWithToast: vi.fn(async () => undefined),
}));

vi.mock("@/lib/url-open-routing", () => ({
  openUrlInExternalBrowser: vi.fn(),
}));

vi.mock("@/lib/web-error-reporting", () => ({
  captureOnboardingError: vi.fn(),
}));

vi.mock("./onboarding-telemetry", () => ({
  createOnboardingTelemetryBuffer: () => ({ events: [] }),
  discardOnboardingTelemetryBuffer: vi.fn(),
  emitBufferedOnboardingEvent: (
    _buf: unknown,
    event: { name: string; properties?: Record<string, unknown> },
  ) => {
    state.emittedEvents.push(event);
  },
  flushOnboardingTelemetryBuffer: vi.fn(),
}));

function defaultPlugins(): MockPlugin[] {
  return [
    {
      id: "provider-claude-code",
      name: "Claude Code",
      description: "Claude",
      icon: null,
      enabled: true,
    },
    {
      id: "provider-codex",
      name: "Codex",
      description: "Codex",
      icon: null,
      enabled: false,
    },
    {
      id: "account-pool",
      name: "Account Pooler",
      description: "Pool",
      icon: null,
      enabled: false,
    },
    {
      id: "omnyo--storage-retention",
      name: "Storage Retention",
      description: "Cleanup",
      icon: null,
      enabled: true,
    },
    {
      id: "automations",
      name: "Automations",
      description: "Automations",
      icon: null,
      enabled: true,
    },
    {
      id: "omnyo--chat-importer",
      name: "Chat Importer",
      description: "Import chats",
      icon: null,
      enabled: true,
    },
    {
      id: "team-chat",
      name: "Team Chat",
      description: "Team chat",
      icon: "MessageSquare",
      enabled: false,
    },
    {
      id: "connect",
      name: "Omnyo Connect",
      description: "Connect",
      icon: "ComputerCloud",
      enabled: true,
    },
  ];
}

function resetMocks() {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.sessionStorage.setItem("omnyo.onboarding.intro-played", "1");
  delete (window as unknown as { omnyoDesktop?: unknown }).omnyoDesktop;

  state.emittedEvents = [];
  state.desktopInfo = null;
  state.pluginsData = { plugins: defaultPlugins() };
  state.pluginsIsError = false;
  state.systemConfigData = {
    generalSettings: { ...defaultAppSettings, onboardingCompletedAt: null },
    serverAccess: {
      providers: [
        {
          pluginId: "connect",
          availability: {
            status: "available",
            serverUrl: "https://team.omnyo.link",
          },
        },
      ],
    },
  };
  state.systemConfigIsError = false;
  state.systemConfigFailureCount = 0;
  state.hostId = "host_1";
  state.hostName = "Mac";
  state.hostStatus = "connected";
  state.providerStates = [
    {
      providerId: "claude-code",
      displayName: "Claude Code",
      status: "ready",
      statusMessage: null,
      accountEmail: "alex@example.com",
      planLabel: "Max",
      loginCommand: "claude login",
      localLoginCommand: null,
      minimumSupportedVersion: null,
    },
  ];
  state.providerStatesIsError = false;
  state.cliStatusData = {};
  state.reposData = { repos: [], truncated: false };
  state.reposIsPending = false;
  state.reposIsError = false;
  state.macosPermissionsData = {
    platform: "darwin",
    fullDiskAccess: { status: "not_granted" },
    launchAgentRepair: { pendingWhenIdle: false },
  };
  state.macosPermissionsIsFetching = false;
  state.navProjects = [];
  state.teamMeData = {
    role: "owner",
    userId: "user-1",
    hasTeam: false,
    workspaceName: "Team",
    onboardingCompletedAt: null,
  };
  state.teamMeFetching = false;
  state.usageData = {
    count: {
      choice: "unset",
      effective: true,
      reason: "default",
      noticeRequired: false,
      attemptedWeek: null,
    },
    product: {
      choice: "unset",
      effective: false,
      reason: "consent-required",
      erasure: "none",
      rawRetentionDays: 30,
    },
  };
  state.usageError = null;

  state.detectProviderClis.mockResolvedValue({
    providers: [
      { id: "claude-code", displayName: "Claude Code", installed: true },
    ],
    acpPluginId: null,
  });
  state.refetchPlugins.mockResolvedValue({ data: state.pluginsData });
  state.refetchStates.mockImplementation(async () => ({
    isSuccess: !state.providerStatesIsError,
    data: { providers: state.providerStates },
  }));
  state.refetchMacosPermissions.mockResolvedValue({
    data: state.macosPermissionsData,
  });
  state.setPluginEnabled.mockImplementation(
    async (pluginId: string, enabled: boolean) => {
      if (state.pluginsData) {
        state.pluginsData = {
          plugins: state.pluginsData.plugins.map((plugin) =>
            plugin.id === pluginId ? { ...plugin, enabled } : plugin,
          ),
        };
      }
    },
  );
  state.updateWorkspaceMutateAsync.mockResolvedValue({});
  state.createInviteMutateAsync.mockResolvedValue({
    joinUrl: "https://omnyo.link/join/xyz",
  });
  state.chooseUsagePrivacy.mockResolvedValue(undefined);
  state.enableArchiveCleanup.mockResolvedValue({});
  state.callRpc.mockImplementation(
    async ({ pluginId, method }: { pluginId: string; method: string }) => {
      if (
        pluginId === "omnyo--storage-retention" &&
        method === "getGitRetention"
      ) {
        return {
          revision: 1,
          defaults: { branches: false, folders: false },
        };
      }

      if (
        pluginId === "omnyo--storage-retention" &&
        method === "setGitRetention"
      ) {
        return {
          revision: 2,
          defaults: { branches: true, folders: true },
        };
      }

      if (pluginId === "omnyo--storage-retention" && method === "state") {
        return { policy: { deleteStorageOnArchive: false } };
      }

      if (pluginId === "account-pool" && method === "status.get") {
        return {
          enabledAccountCount: 0,
          routing: { claude: false, codex: false },
        };
      }

      if (pluginId === "skill-discovery" && method === "marketplaceGet") {
        return { catalog: { items: [] }, reviewedSkills: {} };
      }

      return {};
    },
  );
}

function renderFlow(
  initialStep: Parameters<typeof OnboardingFlow>[0]["initialStep"],
  entry: "first_run" | "replay" = "first_run",
) {
  const onClose = vi.fn();
  const { wrapper } = createQueryClientTestHarness();

  const view = render(
    <Provider>
      <TooltipProvider>
        <MemoryRouter>
          <OnboardingFlow
            initialStep={initialStep}
            entry={entry}
            onClose={onClose}
          />
        </MemoryRouter>
      </TooltipProvider>
    </Provider>,
    { wrapper },
  );

  return { onClose, view };
}

function flush() {
  return act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 15));
  });
}

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;

  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);

    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

beforeEach(resetMocks);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("OnboardingFlow P0 & P1 regression checks", () => {
  it("D1: StorageStep skips already-saved Git RPC on retry and exposes Skip on error", async () => {
    const gitRevisions: number[] = [];
    state.callRpc.mockImplementation(
      async ({
        pluginId,
        method,
        input,
      }: {
        pluginId: string;
        method: string;
        input?: { revision?: number };
      }) => {
        if (
          pluginId === "omnyo--storage-retention" &&
          method === "getGitRetention"
        ) {
          return { revision: 1, defaults: { branches: false, folders: false } };
        }

        if (
          pluginId === "omnyo--storage-retention" &&
          method === "setGitRetention"
        ) {
          gitRevisions.push(input?.revision ?? -1);

          return { revision: 2, defaults: { branches: true, folders: true } };
        }

        if (pluginId === "omnyo--storage-retention" && method === "state") {
          return { policy: { deleteStorageOnArchive: false } };
        }

        return {};
      },
    );
    state.enableArchiveCleanup.mockRejectedValue(
      new Error("archive rpc failed"),
    );

    renderFlow("storage", "first_run");
    await flush();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText("archive rpc failed")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await flush();
    expect(gitRevisions).toEqual([1]);

    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(await screen.findByText("Recommended plugins")).toBeTruthy();
  });

  it("D2: OnboardingBrowserStep allows Skip while loading hangs and after configureCookieSync(null) rejects", async () => {
    const hangingApi = {
      listImportSources: vi.fn(() => new Promise(() => undefined)),
      cookieSyncStatus: vi.fn(() => new Promise(() => undefined)),
      configureCookieSync: vi.fn(async () => ({})),
    };

    state.desktopInfo = { platform: "macos", browser: hangingApi };
    renderFlow("browser", "first_run");
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(await screen.findByText("Storage & cleanup")).toBeTruthy();

    cleanup();
    resetMocks();

    const failingApi = {
      listImportSources: vi.fn(async () => ({
        sources: [
          {
            id: "chrome",
            name: "Google Chrome",
            profiles: [
              { directory: "Default", name: "Person 1", cookieCount: 20 },
            ],
          },
        ],
        recommended: { sourceId: "chrome", sourceProfileDirectory: "Default" },
      })),
      cookieSyncStatus: vi.fn(async () => ({
        source: null,
        running: false,
        lastRun: null,
        nextRunAt: null,
      })),
      configureCookieSync: vi.fn(async () => {
        throw new Error("keychain denied");
      }),
    };

    state.desktopInfo = { platform: "macos", browser: failingApi };
    renderFlow("browser", "first_run");
    fireEvent.click(
      await screen.findByRole("button", { name: /Connect Google Chrome/i }),
    );
    expect(
      await screen.findByText(/Could not connect Google Chrome/i),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(await screen.findByText("Storage & cleanup")).toBeTruthy();
    expect(state.toastError).toHaveBeenCalled();
  });

  it("D3: AgentStepContainer exposes Skip for now while plugins load on first_run", async () => {
    state.pluginsData = undefined;
    state.pluginsIsError = false;

    renderFlow("agent", "first_run");
    await flush();

    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(await screen.findByText("Choose your interface")).toBeTruthy();
  });

  it("D4: AnalyticsStepContainer offers Finish anyway after opt-out save error", async () => {
    state.usageData = {
      ...state.usageData,
      product: {
        choice: "granted",
        effective: true,
        reason: "granted",
        erasure: "none",
        rawRetentionDays: 30,
      },
    };
    state.chooseUsagePrivacy.mockRejectedValue(new Error("settings offline"));

    const { onClose } = renderFlow("analytics", "first_run");
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(await screen.findByText("settings offline")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Finish anyway" }));
    await flush();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("D5: OnboardingGate lets users open Omnyo on startup config error with saved progress", () => {
    window.localStorage.setItem(
      "omnyo.onboarding.progress.v1",
      JSON.stringify({
        step: "agent",
        completedSteps: ["account"],
        startedAt: "2026-12-20T00:00:00.000Z",
      }),
    );
    state.systemConfigData = undefined;
    state.systemConfigIsError = true;
    state.systemConfigFailureCount = 1;

    render(
      <TooltipProvider>
        <OnboardingGate>
          <div>App shell</div>
        </OnboardingGate>
      </TooltipProvider>,
    );

    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open Omnyo anyway" }));
    expect(screen.getByText("App shell")).toBeTruthy();
  });

  it("opens Antigravity sign-in on the selected worker without creating a replayable terminal", async () => {
    state.providerStates = [
      {
        providerId: "acp-antigravity",
        displayName: "Antigravity",
        status: "unauthenticated",
        statusMessage: null,
        accountEmail: null,
        planLabel: null,
        loginCommand: "agy acp --login",
        localLoginCommand: null,
        minimumSupportedVersion: null,
      },
    ];
    renderFlow("agent", "first_run");
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    const verify = await screen.findByRole("button", { name: "Verify host_1" });
    expect(state.createTerminalMutateAsync).not.toHaveBeenCalled();
    state.refetchStates.mockClear();
    fireEvent.click(verify);
    expect(state.refetchStates).toHaveBeenCalled();
    expect(screen.queryByText("Verify host_1")).toBeNull();
  });

  it("U1: Account Pooler marks unauthenticated CLI Ready via Account Pooler and advances", async () => {
    state.pluginsData = {
      plugins: defaultPlugins().map((plugin) =>
        plugin.id === "account-pool" ? { ...plugin, enabled: true } : plugin,
      ),
    };
    state.providerStates = [
      {
        providerId: "claude-code",
        displayName: "Claude Code",
        status: "unauthenticated",
        statusMessage: null,
        accountEmail: null,
        planLabel: null,
        loginCommand: "claude login",
        localLoginCommand: null,
        minimumSupportedVersion: null,
      },
    ];
    state.callRpc.mockImplementation(
      async ({ pluginId, method }: { pluginId: string; method: string }) => {
        if (pluginId === "account-pool" && method === "status.get") {
          return {
            enabledAccountCount: 1,
            routing: { claude: true, codex: false },
          };
        }

        return {};
      },
    );

    renderFlow("agent", "first_run");
    expect(await screen.findByText("Ready via Account Pooler")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText("Choose your interface")).toBeTruthy();
  });

  it("U2: Team Chat keeps enabled state on Continue and preserves invite across Back/Forward", async () => {
    renderFlow("team-chat", "first_run");
    await act(async () => {
      fireEvent.click(screen.getByRole("switch", { name: "Enable Team Chat" }));
    });
    await flush();
    expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await flush();
    expect(state.setPluginEnabled).not.toHaveBeenCalledWith("team-chat", false);

    cleanup();
    resetMocks();

    renderFlow("team-chat", "first_run");
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", {
          name: "Enable Team Chat & create invite",
        }),
      );
    });
    await flush();
    expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await flush();
    expect(screen.getByRole("button", { name: "Continue" })).toBeTruthy();
    expect(screen.getByText("https://omnyo.link/join/xyz")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await flush();
    expect(state.setPluginEnabled).not.toHaveBeenCalledWith("team-chat", false);
  });

  it("U3: Weekly Content Feed navigation still runs when declining analytics", async () => {
    const { onClose } = renderFlow("automations", "first_run");
    fireEvent.click(
      screen.getByRole("switch", {
        name: "Set up Weekly Content Feed when setup finishes",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await flush();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(state.navigate).toHaveBeenCalledTimes(1);
  });

  it("U4: Browser connect -> Storage -> Back lands cleanly on Browser showing Connected", async () => {
    let synced: { sourceId: string; sourceProfileDirectory: string } | null =
      null;

    const browserApi = {
      listImportSources: vi.fn(async () => ({
        sources: [
          {
            id: "chrome",
            name: "Google Chrome",
            profiles: [
              { directory: "Default", name: "Person 1", cookieCount: 20 },
            ],
          },
        ],
        recommended: { sourceId: "chrome", sourceProfileDirectory: "Default" },
      })),
      cookieSyncStatus: vi.fn(async () => ({
        source: synced,
        running: false,
        lastRun: null,
        nextRunAt: null,
      })),
      configureCookieSync: vi.fn(async (src) => {
        synced = src;

        return {
          source: src,
          running: false,
          lastRun: {
            ok: true,
            at: Date.now(),
            imported: 5,
            removed: 0,
            skipped: 0,
          },
          nextRunAt: null,
        };
      }),
    };

    state.desktopInfo = { platform: "macos", browser: browserApi };
    renderFlow("browser", "first_run");
    fireEvent.click(
      await screen.findByRole("button", { name: /Connect Google Chrome/i }),
    );
    expect(await screen.findByText("Storage & cleanup")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByText("Use your browser's logins")).toBeTruthy();
    expect(await screen.findByText("Connected")).toBeTruthy();
    expect(
      state.emittedEvents.some(
        (event) =>
          event.name === "onboarding_step_auto_skipped" &&
          event.properties?.step === "browser",
      ),
    ).toBe(false);
  });

  it("U5: Granting FDA mid-step keeps user on Permissions and marks completed on Continue", async () => {
    const { view } = renderFlow("permissions", "first_run");
    expect(screen.getByText("Allow Full Disk Access")).toBeTruthy();

    state.macosPermissionsData = {
      platform: "darwin",
      fullDiskAccess: { status: "granted" },
      launchAgentRepair: { pendingWhenIdle: false },
    };
    view.rerender(
      <Provider>
        <TooltipProvider>
          <MemoryRouter>
            <OnboardingFlow
              initialStep="permissions"
              entry="first_run"
              onClose={vi.fn()}
            />
          </MemoryRouter>
        </TooltipProvider>
      </Provider>,
    );
    await flush();

    expect(screen.getByText("Allow Full Disk Access")).toBeTruthy();
    expect(screen.getByText("Granted")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText("Add your projects")).toBeTruthy();
    expect(
      state.emittedEvents.some(
        (event) =>
          event.name === "onboarding_step_completed" &&
          event.properties?.step === "permissions",
      ),
    ).toBe(true);
  });

  it("U6: AccountStep shows dedicated linking state and disables standalone link while busy", async () => {
    let resolveLink!: (value: { ok: boolean }) => void;

    let resolveSignIn!: (value: {
      signedIn: boolean;
      servers: Array<{
        handle: string;
        name: string;
        url: string;
        live: boolean;
      }>;
    }) => void;

    (window as unknown as { omnyoDesktop: unknown }).omnyoDesktop = {
      onboardingAccount: {
        getServerMode: vi.fn(async () => ({
          kind: "builtin",
          localRuntimeRunning: true,
        })),
        signInAndDiscoverServers: vi.fn(
          () =>
            new Promise((resolve) => {
              resolveSignIn = resolve;
            }),
        ),
        connectControllerOnly: vi.fn(
          () =>
            new Promise<{ ok: boolean }>((resolve) => {
              resolveLink = resolve;
            }),
        ),
        connectAndLinkWorker: vi.fn(async () => ({ ok: true })),
      },
    };

    renderFlow("account", "first_run");
    fireEvent.click(
      screen.getByRole("button", { name: "Continue with GitHub" }),
    );
    expect(
      (
        screen.getByRole("button", {
          name: "Set up this Mac standalone",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    await act(async () => {
      resolveSignIn({
        signedIn: true,
        servers: [
          {
            handle: "home",
            name: "Home Mac",
            url: "https://home.omnyo.link",
            live: true,
          },
        ],
      });
    });

    fireEvent.click(
      await screen.findByRole("button", { name: /Controller only/i }),
    );
    expect(screen.getByText("Connecting as controller…")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Set up this Mac standalone" }),
    ).toBeNull();

    await act(async () => {
      resolveLink({ ok: true });
    });
    await waitFor(() =>
      expect(screen.getByText("Choose your interface")).toBeTruthy(),
    );
  });

  it("U7: hides Back on controller-only step 1 and shows working Back on agent", async () => {
    (window as unknown as { omnyoDesktop: unknown }).omnyoDesktop = {
      onboardingAccount: {
        getServerMode: vi.fn(async () => ({
          kind: "builtin",
          localRuntimeRunning: true,
        })),
        signInAndDiscoverServers: vi.fn(async () => ({
          signedIn: true,
          servers: [
            {
              handle: "home",
              name: "Home Mac",
              url: "https://home.omnyo.link",
              live: true,
            },
          ],
        })),
        connectControllerOnly: vi.fn(async () => ({ ok: true })),
        connectAndLinkWorker: vi.fn(async () => ({ ok: true })),
      },
    };

    renderFlow("account", "first_run");
    fireEvent.click(
      screen.getByRole("button", { name: "Continue with GitHub" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /Controller only/i }),
    );
    expect(await screen.findByText("Choose your interface")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();

    cleanup();
    resetMocks();

    renderFlow("account", "first_run");
    fireEvent.click(
      screen.getByRole("button", { name: "Set up this Mac standalone" }),
    );
    expect(await screen.findByText("Choose your coding agents")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByText("Welcome to Omnyo")).toBeTruthy();
  });

  it("U8: StorageStep disables Continue while loading and exposes Skip instead of saving nothing", async () => {
    state.callRpc.mockImplementation(({ pluginId }: { pluginId: string }) =>
      pluginId === "omnyo--storage-retention"
        ? new Promise(() => undefined)
        : Promise.resolve({}),
    );

    renderFlow("storage", "first_run");

    const loadingBtn = screen.getByRole("button", {
      name: "Loading…",
    }) as HTMLButtonElement;

    expect(loadingBtn.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(await screen.findByText("Recommended plugins")).toBeTruthy();
  });

  it("runs 30 seeded randomized real-DOM sessions with zero exceptions, zero stuck states, zero Pooler contradictions, and zero no-op Back clicks", async () => {
    let jsExceptions = 0;
    let stuckNoButtons = 0;
    let poolerContradictions = 0;
    let backNoOps = 0;

    for (let seed = 1; seed <= 30; seed += 1) {
      cleanup();
      resetMocks();
      const rng = mulberry32(seed * 7919);

      const pick = <T,>(items: readonly T[]): T =>
        items[Math.floor(rng() * items.length)] as T;

      const entry = pick(["first_run", "first_run", "replay"] as const);
      const poolActive = rng() < 0.3;

      if (poolActive) {
        state.pluginsData = {
          plugins: defaultPlugins().map((plugin) =>
            plugin.id === "account-pool"
              ? { ...plugin, enabled: true }
              : plugin,
          ),
        };
        state.providerStates = [
          {
            providerId: "claude-code",
            displayName: "Claude Code",
            status: "unauthenticated",
            statusMessage: null,
            accountEmail: null,
            planLabel: null,
            loginCommand: "claude login",
            localLoginCommand: null,
            minimumSupportedVersion: null,
          },
        ];
        state.callRpc.mockImplementation(
          async ({
            pluginId,
            method,
          }: {
            pluginId: string;
            method: string;
          }) => {
            if (pluginId === "account-pool" && method === "status.get") {
              return {
                enabledAccountCount: 1,
                routing: { claude: true, codex: false },
              };
            }

            if (
              pluginId === "omnyo--storage-retention" &&
              method === "getGitRetention"
            ) {
              return {
                revision: 1,
                defaults: { branches: false, folders: false },
              };
            }

            if (pluginId === "omnyo--storage-retention" && method === "state") {
              return { policy: { deleteStorageOnArchive: false } };
            }

            return {};
          },
        );
      }

      const { onClose } = renderFlow("account", entry);

      try {
        for (let step = 0; step < 24; step += 1) {
          if (onClose.mock.calls.length > 0) break;
          await act(async () => {
            await Promise.resolve();
          });

          const headingBefore =
            document.querySelector("h1")?.textContent?.trim() ?? "";

          if (
            document.body.textContent?.includes(
              "Account Pooler connected for",
            ) &&
            document.body.textContent?.includes(
              "Install and sign in to an agent to start a chat.",
            )
          ) {
            poolerContradictions += 1;
          }

          const clickable = [
            ...document.querySelectorAll<HTMLButtonElement>(
              "button:not([disabled])",
            ),
          ].filter((btn) => {
            const label = btn.textContent?.trim() ?? "";
            const aria = btn.getAttribute("aria-label") ?? "";

            return !/Copy|Docs|Import from Slack|Add a folder|Choose a folder|Add machine|Open System Settings|Set up Connect|Set up$/i.test(
              label || aria,
            );
          });

          if (clickable.length === 0) {
            stuckNoButtons += 1;
            break;
          }

          const chosen = pick(clickable);

          const chosenLabel =
            chosen.getAttribute("aria-label") ||
            chosen.textContent?.trim() ||
            "";

          await act(async () => {
            fireEvent.click(chosen);
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 6));
          });

          const headingAfter =
            document.querySelector("h1")?.textContent?.trim() ?? "";

          if (
            chosenLabel === "Back" &&
            headingBefore === headingAfter &&
            headingBefore !== ""
          ) {
            backNoOps += 1;
          }
        }
      } catch {
        jsExceptions += 1;
      }
    }

    expect({
      jsExceptions,
      stuckNoButtons,
      poolerContradictions,
      backNoOps,
    }).toEqual({
      jsExceptions: 0,
      stuckNoButtons: 0,
      poolerContradictions: 0,
      backNoOps: 0,
    });
  });
});
