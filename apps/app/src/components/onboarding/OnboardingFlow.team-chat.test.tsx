// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appToast } from "@/components/ui/app-toast";
import { sdk } from "@/lib/sdk";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { OnboardingFlow } from "./OnboardingFlow";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  useHostDiscoveredRepos: vi.fn(() => ({ data: undefined })),
  role: "owner",
  setPluginEnabled: vi.fn(),
  createInviteMutateAsync: vi.fn(),
  updateWorkspaceMutateAsync: vi.fn(),
  refetchPlugins: vi.fn(),
  chooseUsagePrivacy: vi.fn(),
  flushOnboardingHistory: vi.fn(),
  usageConsentActive: false,
  plugins: [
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
  ] as Array<{
    id: string;
    name: string;
    description: string;
    icon: string;
    enabled: boolean;
  }>,
}));

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();

  return {
    ...actual,
    useNavigate: () => mocks.navigate,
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

vi.mock("@/components/plugin/PluginSettingsSections", () => ({
  PluginSettingsSections: () => <div data-testid="connect-settings" />,
}));

vi.mock("@/components/plugin/useSetPluginEnabled", () => ({
  useSetPluginEnabled: () => mocks.setPluginEnabled,
}));

vi.mock("@/hooks/queries/plugin-settings-queries", () => ({
  usePluginList: () => ({
    data: { plugins: mocks.plugins },
    isError: false,
    refetch: mocks.refetchPlugins,
  }),
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: {
      serverAccess: {
        providers: [
          {
            pluginId: "connect",
            availability: "on",
            serverUrl: "https://team.omnyo.link",
          },
        ],
      },
    },
    isError: false,
  }),
  useSystemExecutionOptions: () => ({ data: undefined }),
  useSystemProviderStates: () => ({ data: { providers: [] }, isError: false }),
  useSystemProviders: () => ({ data: [] }),
  useHostProviderCliStatus: () => ({ data: undefined, isPending: false }),
}));

vi.mock("@/hooks/queries/host-queries", () => ({
  useHosts: () => ({
    data: [{ id: "host_1", name: "Mac", status: "connected" }],
  }),
  usePrimaryHost: () => ({ id: "host_1", name: "Mac", status: "connected" }),
  useHostDiscoveredRepos: mocks.useHostDiscoveredRepos,
}));

vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigation: () => ({ data: { projects: [] } }),
}));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({
    localHostId: "host_1",
    isLocalDaemonHost: () => true,
  }),
}));

vi.mock("@/hooks/useDesktopIsFullScreen", () => ({
  useDesktopIsFullScreen: () => false,
}));

vi.mock("@/lib/omnyo-desktop", () => ({
  MACOS_APP_REGION_NO_DRAG_CLASS: "",
  MACOS_WINDOW_DRAG_CLASS: "",
  getOmnyoDesktopInfo: () => null,
  getDesktopBrowserApi: () => undefined,
  shouldReserveMacosTrafficLights: () => false,
}));

vi.mock("@/lib/team", () => ({
  TEAM_CHAT_PLUGIN_ID: "team-chat",
  TEAM_CHAT_PANEL_PATH: "chat",
  useTeamMe: () => ({
    data: {
      role: mocks.role,
      userId: "user-1",
      hasTeam: false,
      workspaceName: "Team",
    },
  }),
  useUpdateWorkspaceName: () => ({
    mutateAsync: mocks.updateWorkspaceMutateAsync,
  }),
  useCreateTeamInvite: () => ({
    mutateAsync: mocks.createInviteMutateAsync,
  }),
}));

vi.mock("@/components/settings/UsagePrivacyControls", () => ({
  useUsagePrivacy: () => ({
    data: {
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
    },
    isError: false,
    error: null,
    busy: false,
    choose: mocks.chooseUsagePrivacy,
    erase: vi.fn(),
  }),
}));

vi.mock("@/lib/usage-consent", () => ({
  readClientUsageConsent: () => ({
    active: mocks.usageConsentActive ? "a".repeat(64) : null,
    proofs: [],
  }),
}));

vi.mock("./onboarding-telemetry", () => ({
  recordTelemetryEvent: vi.fn(),
}));

beforeEach(() => {
  mocks.usageConsentActive = false;
  mocks.chooseUsagePrivacy.mockResolvedValue(undefined);
  mocks.plugins = mocks.plugins.map((plugin) =>
    plugin.id === "team-chat" ? { ...plugin, enabled: false } : plugin,
  );
  mocks.setPluginEnabled.mockImplementation(
    async (pluginId: string, enabled: boolean) => {
      mocks.plugins = mocks.plugins.map((plugin) =>
        plugin.id === pluginId ? { ...plugin, enabled } : plugin,
      );
    },
  );
  mocks.createInviteMutateAsync.mockResolvedValue({
    joinUrl: "https://omnyo.link/join/xyz",
  });
  mocks.updateWorkspaceMutateAsync.mockResolvedValue({});
  mocks.refetchPlugins.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("keeps repository discovery out of Spotlight review", () => {
  const { wrapper } = createQueryClientTestHarness();

  render(
    <OnboardingFlow initialStep="spotlight" entry="replay" onClose={vi.fn()} />,
    { wrapper },
  );

  expect(screen.getByText("Reduce Spotlight indexing")).toBeTruthy();
  expect(mocks.useHostDiscoveredRepos).not.toHaveBeenCalled();
});

describe("OnboardingFlow Git cleanup", () => {
  const pluginId = "omnyo--storage-retention";
  const off = { revision: 3, defaults: { branches: false, folders: false } };
  const optIn = { name: "Enable cleanup" };

  function show({ role = "owner", enabled = true, policy = off } = {}) {
    mocks.role = role;
    mocks.plugins.push({
      id: pluginId,
      name: "Storage & retention",
      description: "Storage settings",
      icon: "Folder",
      enabled,
    });
    const request = vi.spyOn(sdk.plugins, "callRpc").mockResolvedValue(policy);
    const { wrapper } = createQueryClientTestHarness();
    const onClose = vi.fn();

    render(
      <OnboardingFlow initialStep="plugins" entry="replay" onClose={onClose} />,
      { wrapper },
    );

    return { request, onClose };
  }

  afterEach(() => {
    mocks.role = "owner";
    mocks.plugins = mocks.plugins.filter((plugin) => plugin.id !== pluginId);
    vi.restoreAllMocks();
  });

  it("only sends the explicit opt-in and reviewed revision, leaving overrides on the server", async () => {
    const success = vi.spyOn(appToast, "success").mockReturnValue("saved");
    const { request } = show();
    const button = await screen.findByRole("button", optIn);

    expect(
      screen.getByText(/merged local branches and their clean/),
    ).toBeTruthy();
    expect(request).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        pluginId,
        method: "getGitRetention",
        input: null,
      }),
    );
    request.mockResolvedValueOnce({
      revision: 4,
      defaults: { branches: true, folders: true },
    });
    fireEvent.click(button);
    await waitFor(() => expect(success).toHaveBeenCalledOnce());
    expect(request).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        pluginId,
        method: "setGitRetention",
        input: { revision: 3, change: { kind: "onboarding" } },
      }),
    );
    expect(screen.queryByRole("button", optIn)).toBeNull();
    expect(mocks.setPluginEnabled).not.toHaveBeenCalled();
  });

  it("leaves cleanup off when declined or skipped", async () => {
    const { request, onClose } = show();
    fireEvent.click(await screen.findByRole("button", { name: "Not now" }));
    expect(screen.queryByRole("button", optIn)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Skip setup" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
  });

  it.each([{ role: "member" }, { role: "admin" }, { enabled: false }])(
    "does not read or offer cleanup when unavailable %o",
    (options) => {
      const { request } = show(options);
      expect(screen.queryByRole("button", optIn)).toBeNull();
      expect(request).not.toHaveBeenCalled();
    },
  );

  it("reports a rejected opt-in and respects a concurrent partial choice", async () => {
    const error = vi.spyOn(appToast, "error").mockReturnValue("failed");
    const { request } = show();
    const button = await screen.findByRole("button", optIn);
    request
      .mockRejectedValueOnce(new Error("Policy changed"))
      .mockResolvedValue({
        revision: 4,
        defaults: { branches: false, folders: true },
      });
    fireEvent.click(button);
    await waitFor(() => expect(error).toHaveBeenCalledOnce());
    await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
    expect(request).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: "getGitRetention" }),
    );
    expect(screen.queryByRole("button", optIn)).toBeNull();
  });
});

describe("OnboardingFlow Team Chat & Analytics steps", () => {
  it("does not enable Team Chat or open Slack import when skipped", () => {
    const onClose = vi.fn();
    const { wrapper } = createQueryClientTestHarness();

    render(
      <OnboardingFlow
        initialStep="team-chat"
        entry="replay"
        onClose={onClose}
      />,
      { wrapper },
    );

    fireEvent.click(screen.getByRole("button", { name: "Skip" }));

    expect(mocks.setPluginEnabled).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(screen.getByText("Help improve Omnyo")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("reverts provisionally enabled Team Chat and skips Slack import if user enables Slack import then clicks Skip", async () => {
    const onClose = vi.fn();
    const { wrapper } = createQueryClientTestHarness();

    render(
      <OnboardingFlow
        initialStep="team-chat"
        entry="replay"
        onClose={onClose}
      />,
      { wrapper },
    );

    await act(async () => {
      fireEvent.click(
        screen.getByRole("switch", { name: "Import from Slack" }),
      );
    });

    expect(mocks.setPluginEnabled).toHaveBeenNthCalledWith(
      1,
      "team-chat",
      true,
    );

    fireEvent.click(screen.getByRole("button", { name: "Skip" }));

    expect(mocks.setPluginEnabled).toHaveBeenNthCalledWith(
      2,
      "team-chat",
      false,
    );
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(screen.getByText("Help improve Omnyo")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("also reverts provisionally enabled Team Chat if user clicks top-right Skip setup", async () => {
    const onClose = vi.fn();
    const { wrapper } = createQueryClientTestHarness();

    render(
      <OnboardingFlow
        initialStep="team-chat"
        entry="replay"
        onClose={onClose}
      />,
      { wrapper },
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("switch", { name: "Enable Team Chat" }));
    });

    expect(mocks.setPluginEnabled).toHaveBeenNthCalledWith(
      1,
      "team-chat",
      true,
    );

    fireEvent.click(screen.getByRole("button", { name: "Skip setup" }));

    expect(mocks.setPluginEnabled).toHaveBeenNthCalledWith(
      2,
      "team-chat",
      false,
    );
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("opens the Slack importer after finishing on analytics when Team Chat + Slack import are enabled", async () => {
    const onClose = vi.fn();
    const { wrapper } = createQueryClientTestHarness();

    const view = render(
      <OnboardingFlow
        initialStep="team-chat"
        entry="replay"
        onClose={onClose}
      />,
      { wrapper },
    );

    await act(async () => {
      fireEvent.click(
        screen.getByRole("switch", { name: "Import from Slack" }),
      );
    });

    view.rerender(
      <OnboardingFlow
        initialStep="team-chat"
        entry="replay"
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText("Help improve Omnyo")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Help us Improve" }));
    });

    expect(mocks.chooseUsagePrivacy).toHaveBeenCalledExactlyOnceWith(
      "product",
      true,
      "onboarding",
    );
    expect(mocks.setPluginEnabled).toHaveBeenCalledExactlyOnceWith(
      "team-chat",
      true,
    );
    expect(mocks.navigate).toHaveBeenCalledWith(
      "/plugins/team-chat/chat/import",
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("grants extended analytics and finishes when clicking Help us Improve", async () => {
    const onClose = vi.fn();
    const { wrapper } = createQueryClientTestHarness();

    render(
      <OnboardingFlow
        initialStep="analytics"
        entry="first_run"
        onClose={onClose}
      />,
      { wrapper },
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Help us Improve" }));
    });

    expect(mocks.chooseUsagePrivacy).toHaveBeenCalledExactlyOnceWith(
      "product",
      true,
      "onboarding",
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("finishes onboarding without granting extended analytics when clicking Not now", async () => {
    const onClose = vi.fn();
    const { wrapper } = createQueryClientTestHarness();

    render(
      <OnboardingFlow
        initialStep="analytics"
        entry="first_run"
        onClose={onClose}
      />,
      { wrapper },
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    });

    expect(mocks.chooseUsagePrivacy).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
