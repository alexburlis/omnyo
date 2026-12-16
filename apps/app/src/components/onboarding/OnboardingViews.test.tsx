// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AgentStep,
  AnalyticsStep,
  ArchiveStorageCleanupOffer,
  DevicesStep,
  OnboardingLayout,
  TeamChatStep,
  type OnboardingAgent,
  type OnboardingConnectState,
} from "./OnboardingViews";
import { onboardingSteps, type AgentSetupState } from "./onboarding-model";

function agent(id: string, state: AgentSetupState): OnboardingAgent {
  return { id, name: id, provider: { id, logoUrl: null }, state };
}

function renderAgents(agents: OnboardingAgent[]) {
  const handlers = {
    onSignIn: vi.fn(),
    onInstall: vi.fn(),
    onViewInstallLog: vi.fn(),
    onCancelSignIn: vi.fn(),
    onRecheck: vi.fn(),
  };

  render(<AgentStep machineName="bee" agents={agents} {...handlers} />);

  return handlers;
}

afterEach(cleanup);

describe("AgentStep", () => {
  it("shows one toggle per provider and leaves the choice to its owner", () => {
    const onToggleProvider = vi.fn();

    const handlers = {
      onSignIn: vi.fn(),
      onInstall: vi.fn(),
      onViewInstallLog: vi.fn(),
      onCancelSignIn: vi.fn(),
      onRecheck: vi.fn(),
    };

    render(
      <AgentStep
        machineName="bee"
        agents={[]}
        choices={[
          {
            id: "acp",
            name: "ACP",
            selected: true,
            disabled: false,
            detail: "Detected: OpenCode",
            provider: { id: "acp", logoUrl: null },
            agents: [],
          },
          {
            id: "claude-code",
            name: "Claude Code",
            selected: false,
            disabled: false,
            detail: "Not detected on this computer",
            provider: { id: "claude-code", logoUrl: null },
            agents: [],
          },
          {
            id: "codex",
            name: "Codex",
            selected: true,
            disabled: false,
            detail: "Detected on this computer",
            provider: { id: "codex", logoUrl: null },
            agents: [],
          },
        ]}
        onToggleProvider={onToggleProvider}
        {...handlers}
      />,
    );

    expect(screen.getAllByRole("switch")).toHaveLength(3);
    expect(
      screen
        .getByRole("switch", { name: "Enable ACP" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("switch", { name: "Enable ACP" }));
    expect(onToggleProvider).toHaveBeenCalledExactlyOnceWith("acp", false);
    expect(handlers.onInstall).not.toHaveBeenCalled();
    expect(handlers.onSignIn).not.toHaveBeenCalled();
  });

  it("offers the install log only on the agent whose install failed", () => {
    const handlers = renderAgents([
      agent("claude-code", { status: "install", canInstall: true }),
      agent("codex", {
        status: "installFailed",
        message: "Install failed",
        canInstall: true,
      }),
      agent("pi", { status: "installing" }),
    ]);

    fireEvent.click(screen.getByRole("button", { name: "View log" }));

    expect(handlers.onViewInstallLog).toHaveBeenCalledExactlyOnceWith("codex");
    expect(handlers.onInstall).not.toHaveBeenCalled();
  });

  it("keeps the install log reachable when the machine offers no retry", () => {
    const handlers = renderAgents([
      agent("codex", {
        status: "installFailed",
        message: "Install failed",
        canInstall: false,
      }),
    ]);

    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View log" }));

    expect(handlers.onViewInstallLog).toHaveBeenCalledExactlyOnceWith("codex");
  });
});

function renderDevices(connect: OnboardingConnectState) {
  render(
    <DevicesStep
      connect={connect}
      connectSetup={null}
      connectSetupOpen={false}
      otherMachineCount={0}
      onToggleConnectSetup={vi.fn()}
      onCopyConnectUrl={vi.fn()}
      onAddMachine={vi.fn()}
    />,
  );
}

describe("DevicesStep", () => {
  it("leaves out browser access when the connect plugin is off", () => {
    renderDevices({ status: "unavailable" });

    expect(screen.queryByText("Open Omnyo from any browser")).toBeNull();
    expect(screen.getByRole("button", { name: "Add machine" })).toBeTruthy();
  });

  it("offers browser access setup when the connect plugin is on but not set up", () => {
    renderDevices({ status: "off" });

    expect(screen.getByText("Open Omnyo from any browser")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Set up" })).toBeTruthy();
  });

  it("keeps DevicesStep focused on remote access and additional machines", () => {
    renderDevices({ status: "on", url: "https://team.omnyo.link" });

    expect(
      screen.getByText(
        "Omnyo connect gives this Omnyo a private address that only you can open.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Invite your team (optional)")).toBeNull();
    expect(screen.getByRole("button", { name: "Add machine" })).toBeTruthy();
  });
});

describe("TeamChatStep", () => {
  it("toggles Team Chat, creates and copies GitHub invite links, and triggers Slack import", () => {
    const onToggleTeamChat = vi.fn();
    const onEnableTeamChatAndInvite = vi.fn();
    const onCopyInviteUrl = vi.fn();
    const onToggleSlackImport = vi.fn();
    const onOpenSlackImportNow = vi.fn();

    render(
      <TeamChatStep
        connect={{ status: "on", url: "https://team.omnyo.link" }}
        connectSetup={null}
        connectSetupOpen={false}
        workspaceName="Acme"
        hasTeam={false}
        teamChatEnabled={true}
        inviteUrl="https://omnyo.link/join/abc123"
        slackImportQueued={false}
        busy={false}
        error={null}
        onToggleConnectSetup={vi.fn()}
        onToggleTeamChat={onToggleTeamChat}
        onWorkspaceNameChange={vi.fn()}
        onEnableTeamChatAndInvite={onEnableTeamChatAndInvite}
        onCopyInviteUrl={onCopyInviteUrl}
        onToggleSlackImport={onToggleSlackImport}
        onOpenSlackImportNow={onOpenSlackImportNow}
      />,
    );

    fireEvent.click(screen.getByRole("switch", { name: "Enable Team Chat" }));
    expect(onToggleTeamChat).toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByRole("button", { name: "Create invite link" }));
    expect(onEnableTeamChatAndInvite).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(onCopyInviteUrl).toHaveBeenCalledWith(
      "https://omnyo.link/join/abc123",
    );

    fireEvent.click(screen.getByRole("switch", { name: "Import from Slack" }));
    expect(onToggleSlackImport).toHaveBeenCalledWith(true);

    fireEvent.click(
      screen.getByRole("button", { name: "Open Slack Importer" }),
    );
    expect(onOpenSlackImportNow).toHaveBeenCalledTimes(1);
  });

  it("prompts to set up Omnyo connect when Connect is off and hides direct Slack launch until Team Chat is enabled", () => {
    const onToggleConnectSetup = vi.fn();

    render(
      <TeamChatStep
        connect={{ status: "off" }}
        connectSetup={<p>Connect instructions</p>}
        connectSetupOpen={false}
        workspaceName="Team"
        hasTeam={false}
        teamChatEnabled={false}
        inviteUrl={null}
        slackImportQueued={false}
        busy={false}
        error={null}
        onToggleConnectSetup={onToggleConnectSetup}
        onToggleTeamChat={vi.fn()}
        onWorkspaceNameChange={vi.fn()}
        onEnableTeamChatAndInvite={vi.fn()}
        onCopyInviteUrl={vi.fn()}
        onToggleSlackImport={vi.fn()}
        onOpenSlackImportNow={vi.fn()}
      />,
    );

    expect(
      screen.getByText(
        "Turn on Omnyo connect so teammates can sign in with GitHub.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Open Slack Importer" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Set up Connect" }));
    expect(onToggleConnectSetup).toHaveBeenCalledTimes(1);
  });
});

function renderLayout(chatImporterEnabled: boolean) {
  const onSelectStep = vi.fn();

  render(
    <OnboardingLayout
      step="chats"
      steps={onboardingSteps({
        browserLogins: false,
        chatImporterEnabled,
        automationsEnabled: false,
      })}
      title="Pick up where you left off"
      description="Bring your chats."
      primaryLabel="Continue"
      onPrimary={vi.fn()}
      onSelectStep={onSelectStep}
      onSkipAll={vi.fn()}
    >
      <p>Import panel</p>
    </OnboardingLayout>,
  );

  return onSelectStep;
}

function stepButtons() {
  return within(screen.getByRole("navigation", { name: "Setup steps" }))
    .getAllByRole("button")
    .map((button) => ({
      label: button.textContent?.replace(/^\d+/, "") ?? "",
      current: button.getAttribute("aria-current") === "step",
      done: !(button as HTMLButtonElement).disabled,
      button,
    }));
}

describe("OnboardingLayout stepper", () => {
  it("lists the chats step between projects and plugins and marks it current", () => {
    renderLayout(true);

    const steps = stepButtons();

    expect(steps.map((step) => step.label)).toEqual([
      "Agent",
      "Projects",
      "Chats",
      "Plugins",
      "Skills",
      "Devices",
      "Team Chat",
      "Analytics",
    ]);

    expect(
      steps.filter((step) => step.current).map((step) => step.label),
    ).toEqual(["Chats"]);
  });

  it("leaves the chats step out when the chat importer is off", () => {
    renderLayout(false);

    expect(stepButtons().map((step) => step.label)).toEqual([
      "Agent",
      "Projects",
      "Plugins",
      "Skills",
      "Devices",
      "Team Chat",
      "Analytics",
    ]);
  });

  it("lets a finished step be revisited from the stepper", () => {
    const onSelectStep = renderLayout(true);

    const projects = stepButtons().find((step) => step.label === "Projects");

    expect(projects?.done).toBe(true);
    fireEvent.click(projects!.button);

    expect(onSelectStep).toHaveBeenCalledExactlyOnceWith("projects");
  });
});

describe("AnalyticsStep", () => {
  it("explains non-proprietary scope concisely without an inline switch", () => {
    render(<AnalyticsStep />);

    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getByText("Extended analytics")).toBeTruthy();
    expect(
      screen.getByText(
        /App usage, setups, settings, and prompts you enter in Customize Omnyo/u,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(/Doesn’t collect your agent chats or project files/u),
    ).toBeTruthy();
    expect(
      screen.getByText(
        /Anonymous usage counts and crash reports are on by default/u,
      ),
    ).toBeTruthy();
  });

  it("renders buildDisabled note and inline errors when present", () => {
    render(<AnalyticsStep buildDisabled error="Could not save preference" />);

    expect(
      screen.getByText("Analytics collection is off in this build."),
    ).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(
      "Could not save preference",
    );
  });
});

describe("ArchiveStorageCleanupOffer", () => {
  it("offers enabling archive storage deletion and forwards Turn on and Not now", () => {
    const onEnable = vi.fn();
    const onDecline = vi.fn();

    render(
      <ArchiveStorageCleanupOffer
        state="ready"
        onEnable={onEnable}
        onDecline={onDecline}
      />,
    );

    expect(
      screen.getByText("Delete thread files when archiving?"),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));

    expect(onEnable).toHaveBeenCalledOnce();
    expect(onDecline).toHaveBeenCalledOnce();
  });

  it("disables buttons while saving and supports retry when unavailable", () => {
    const onRetry = vi.fn();

    const { rerender } = render(
      <ArchiveStorageCleanupOffer
        state="saving"
        onEnable={vi.fn()}
        onDecline={vi.fn()}
      />,
    );

    const turningOn = screen.getByRole("button", { name: "Turning on…" });
    expect((turningOn as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Not now" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    rerender(
      <ArchiveStorageCleanupOffer state="unavailable" onRetry={onRetry} />,
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "Couldn't check automatic archive cleanup.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});
