// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  PluginOnboardingSettingsSections: ({
    pluginId,
    sectionId,
  }: {
    pluginId: string;
    sectionId?: string;
  }) => <div data-testid={`embedded-${pluginId}-${sectionId ?? "default"}`} />,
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

vi.mock("@/hooks/mutations/settings-mutations", () => ({
  useUpdateGeneralSettings: () => ({ mutate: vi.fn() }),
}));

vi.mock("@/hooks/queries/macos-permissions-queries", () => ({
  useHostMacosPermissions: () => ({ data: undefined, refetch: vi.fn() }),
}));

vi.mock("./onboarding-telemetry", () => ({
  createOnboardingTelemetryBuffer: () => ({ events: [] }),
  discardOnboardingTelemetryBuffer: vi.fn(),
  emitBufferedOnboardingEvent: vi.fn(),
  flushOnboardingTelemetryBuffer: vi.fn(),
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

describe("OnboardingFlow Team Chat & Analytics steps", () => {
  it("does not enable Team Chat or open Slack dialog when skipped", () => {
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

  it("opens the inline Slack importer dialog after enabling Team Chat and reverts on Skip", async () => {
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
        screen.getByRole("button", { name: "Import from Slack" }),
      );
    });

    expect(mocks.setPluginEnabled).toHaveBeenNthCalledWith(
      1,
      "team-chat",
      true,
    );
    expect(
      await screen.findByTestId("embedded-team-chat-slack-import-embedded"),
    ).toBeTruthy();

    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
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

  it("also reverts provisionally enabled Team Chat when clicking Close on replay", async () => {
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

    fireEvent.click(screen.getByRole("button", { name: "Close" }));

    expect(mocks.setPluginEnabled).toHaveBeenNthCalledWith(
      2,
      "team-chat",
      false,
    );
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("hides header Close/Skip setup on first run and marks Slack completed via window event", async () => {
    const onClose = vi.fn();
    const { wrapper } = createQueryClientTestHarness();

    render(
      <OnboardingFlow
        initialStep="team-chat"
        entry="first_run"
        onClose={onClose}
      />,
      { wrapper },
    );

    expect(screen.queryByRole("button", { name: "Skip setup" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();

    await act(async () => {
      window.dispatchEvent(new CustomEvent("omnyo:onboarding-slack-imported"));
    });

    expect(screen.getByText("Slack imported")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText("Help improve Omnyo")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Share & finish" }));
    });

    expect(mocks.chooseUsagePrivacy).toHaveBeenCalledExactlyOnceWith(
      "product",
      true,
      "onboarding",
    );
    expect(mocks.navigate).not.toHaveBeenCalled();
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
      fireEvent.click(screen.getByRole("button", { name: "Share & finish" }));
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
