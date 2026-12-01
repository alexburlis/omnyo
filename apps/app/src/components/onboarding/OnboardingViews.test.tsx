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
  DevicesStep,
  OnboardingLayout,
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

  it("shows inline optional team invite setup when Connect is enabled and updates copy once shared", () => {
    const onEnableTeamChatAndInvite = vi.fn();
    const onCopyInviteUrl = vi.fn();

    render(
      <DevicesStep
        connect={{ status: "on", url: "https://team.omnyo.link" }}
        connectSetup={null}
        connectSetupOpen={false}
        otherMachineCount={0}
        team={{
          workspaceName: "Acme",
          hasTeam: true,
          teamChatEnabled: false,
          inviteUrl: "https://omnyo.link/join/abc123",
          busy: false,
          error: null,
          onWorkspaceNameChange: vi.fn(),
          onEnableTeamChatAndInvite,
          onCopyInviteUrl,
        }}
        onToggleConnectSetup={vi.fn()}
        onCopyConnectUrl={vi.fn()}
        onAddMachine={vi.fn()}
      />,
    );

    expect(
      screen.getByText(
        "Omnyo connect gives your team a shared address for this server.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Invite your team (optional)")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Enable Team Chat & create invite" }),
    );
    expect(onEnableTeamChatAndInvite).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Copy invite link" }));
    expect(onCopyInviteUrl).toHaveBeenCalledWith(
      "https://omnyo.link/join/abc123",
    );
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
