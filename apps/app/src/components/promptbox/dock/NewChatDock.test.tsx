// @vitest-environment jsdom

import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import {
  DEFAULT_APP_KEYBINDINGS,
  applyAppKeybindingOverrides,
} from "@omnyo/domain";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExperimentalComposerSelection } from "@omnyo/plugin-sdk";
import type { ReuseThreadOption } from "@/components/pickers/ReuseEnvironmentPicker";
import { sdk } from "@/lib/sdk";
import {
  NEW_CHAT_ENVIRONMENT_PROVIDERS,
  NEW_CHAT_HOST_IDS,
  NEW_CHAT_INPUTS_CONTROL_PROVIDER_IDS,
  NEW_CHAT_NOW,
  newChatProjectNamed,
  newChatProvidersByHostId,
  makeNewChatHosts,
} from "@/test/fixtures/new-chat";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  NewChatDock,
  NewChatDockPanel,
  type NewChatDockProps,
} from "./NewChatDock";
import type { NewChatWhere } from "./new-chat-where";

const bindings = vi.hoisted(() => ({ custom: false }));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: {
      keybindings: applyAppKeybindingOverrides(
        DEFAULT_APP_KEYBINDINGS,
        bindings.custom
          ? [
              {
                command: "newChat.nextProject",
                shortcut: {
                  key: "p",
                  mod: true,
                  meta: false,
                  alt: false,
                  control: false,
                  shift: true,
                },
              },
            ]
          : [],
      ),
    },
  }),
}));

vi.mock("@/lib/sdk", () => ({
  sdk: { plugins: { callRpc: vi.fn() } },
}));

vi.mock("@/components/sidebar/ProjectFace", () => ({
  ProjectIcon: ({ projectId }: { projectId: string }) => (
    <span data-project-icon={projectId} />
  ),
}));

vi.mock("@/hooks/queries/project-queries", () => ({
  useProjectSourceBranches: () => ({
    data: {
      checkout: { kind: "branch", branchName: "main", headSha: "abc1234" },
      defaultBranch: "main",
      defaultWorktreeBaseBranch: "main",
    },
  }),
}));

const MAC = NEW_CHAT_HOST_IDS.macPro;

const RTX3090 = NEW_CHAT_HOST_IDS.rtx3090;

const DAY_MS = 86_400_000;

const omnyoProject = newChatProjectNamed("omnyo");

const stratoclash = newChatProjectNamed("Stratoclash");

const hosts = makeNewChatHosts({
  macPro: { platform: "darwin" },
  macAir: { platform: "darwin" },
  rtx3090: { platform: "linux" },
  rtx5080: {
    platform: "win32",
    status: "disconnected",
    lastSeenAt: NEW_CHAT_NOW - 3 * DAY_MS,
  },
});

const launcherEnvironment: ReuseThreadOption = {
  environmentId: "env_launcher",
  branchName: "launcher/dock",
  name: "Launcher dock",
  path: "/Users/developer/wt/launcher-dock",
  environmentProviderId: "git-worktree",
  hostId: MAC,
  hostName: "Mac Pro",
  threads: [],
};

function renderDock({
  project = omnyoProject,
  projects = [omnyoProject, stratoclash],
  projectless = false,
  locked = false,
  compact = false,
  machineRouting,
  machines = hosts,
  where = {
    machine: { kind: "host", hostId: MAC },
    workspace: { kind: "checkout" },
  },
  select = vi.fn(async (selection: ExperimentalComposerSelection) => selection),
  worktreeOptions = [],
}: {
  project?: typeof omnyoProject;
  projects?: { id: string; name: string }[];
  projectless?: boolean;
  locked?: boolean;
  compact?: boolean;
  machineRouting?: NewChatDockProps["environment"]["machineRouting"];
  machines?: typeof hosts;
  where?: NewChatWhere;
  select?: (
    selection: ExperimentalComposerSelection,
  ) => Promise<ExperimentalComposerSelection>;
  worktreeOptions?: readonly ReuseThreadOption[];
} = {}) {
  const { wrapper } = createQueryClientTestHarness();
  const onProjectChange = vi.fn();

  const props: NewChatDockProps = {
    dock: compact
      ? undefined
      : {
          where,
          defaultThreadMachineId: MAC,
          rankedProjectIds: projects.map(({ id }) => id),
          select,
        },
    project: {
      projects,
      value: projectless ? null : project.id,
      onChange: onProjectChange,
      allowNoProject: true,
      disabled: locked,
    },
    environment: {
      value: "",
      machineRouting,
      sources: project.sources,
      host: null,
      isLocal: false,
      machines: { hosts: machines, localDaemonHostId: MAC, primaryHostId: MAC },
      providers: NEW_CHAT_ENVIRONMENT_PROVIDERS,
      providersByHostId: newChatProvidersByHostId({
        hosts: machines,
        sources: project.sources,
      }),
      inputsControlProviderIds: NEW_CHAT_INPUTS_CONTROL_PROVIDER_IDS,
      onRequestMachineSetup: vi.fn(),
    },
    worktree: { options: worktreeOptions, value: null, onChange: vi.fn() },
    children: <textarea aria-label="New prompt" defaultValue="Keep my draft" />,
    environmentProviderInputsSlot: null,
    machineProviderInputsSlot: null,
  };

  render(<NewChatDock {...props} />, {
    wrapper: ({ children }: { children: ReactNode }) =>
      wrapper({
        children: (
          <MemoryRouter>
            <AppCommandProvider>
              <TooltipProvider>{children}</TooltipProvider>
            </AppCommandProvider>
          </MemoryRouter>
        ),
      }),
  });

  return { onProjectChange, select, props };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NEW_CHAT_NOW });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  bindings.custom = false;
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("NewChatDock", () => {
  it("allows picking the last of 24 projects directly in the dock", () => {
    const projects = Array.from({ length: 24 }, (_, i) => ({
      id: `project_${i}`,
      name: `Project ${i + 1}`,
    }));

    const { onProjectChange } = renderDock({ projects, projectless: true });
    fireEvent.click(screen.getByTitle("Project 24"));
    expect(onProjectChange).toHaveBeenCalledExactlyOnceWith("project_23");
  });

  it.each([
    ["ArrowLeft", stratoclash.id],
    ["ArrowRight", omnyoProject.id],
  ])(
    "handles Cmd+Shift+%s inside the new prompt without moving focus",
    (key, expected) => {
      vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
      const { onProjectChange } = renderDock({ projectless: true });
      const editor = screen.getByRole("textbox", { name: "New prompt" });
      editor.focus();
      expect(
        fireEvent.keyDown(editor, { key, metaKey: true, shiftKey: true }),
      ).toBe(false);
      expect(onProjectChange).toHaveBeenCalledExactlyOnceWith(expected);
      expect(document.activeElement).toBe(editor);
      expect((editor as HTMLTextAreaElement).value).toBe("Keep my draft");
    },
  );

  it("ignores unrelated editing, composition, repeats and targets outside the new chat", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const { onProjectChange } = renderDock();
    const editor = screen.getByRole("textbox", { name: "New prompt" });
    const chord = { key: "ArrowRight", metaKey: true, shiftKey: true };
    fireEvent.keyDown(editor, { ...chord, shiftKey: false });
    fireEvent.keyDown(editor, { ...chord, isComposing: true });
    fireEvent.keyDown(editor, { ...chord, repeat: true });
    fireEvent.keyDown(document.body, chord);
    expect(onProjectChange).not.toHaveBeenCalled();
  });

  it("honors a remapped shortcut without claiming the old one", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    bindings.custom = true;
    const { onProjectChange } = renderDock();
    const editor = screen.getByRole("textbox");
    expect(
      fireEvent.keyDown(editor, {
        key: "ArrowRight",
        metaKey: true,
        shiftKey: true,
      }),
    ).toBe(true);
    fireEvent.keyDown(editor, { key: "p", metaKey: true, shiftKey: true });
    expect(onProjectChange).toHaveBeenCalledExactlyOnceWith(stratoclash.id);
  });

  it("cycles compact new chats without adding a tile row", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const { onProjectChange } = renderDock({ compact: true });
    fireEvent.keyDown(screen.getByRole("textbox"), {
      key: "ArrowRight",
      metaKey: true,
      shiftKey: true,
    });
    expect(onProjectChange).toHaveBeenCalledExactlyOnceWith(stratoclash.id);
    expect(screen.queryByRole("group", { name: "Projects" })).toBeNull();
  });

  it("respects locked projects on the keyboard", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const { onProjectChange } = renderDock({ locked: true });
    fireEvent.keyDown(screen.getByRole("textbox"), {
      key: "ArrowLeft",
      metaKey: true,
      shiftKey: true,
    });
    expect(onProjectChange).not.toHaveBeenCalled();
  });

  it("changes the project from a dock cell", () => {
    const { onProjectChange } = renderDock();

    fireEvent.click(screen.getByRole("button", { name: "Stratoclash" }));

    expect(onProjectChange).toHaveBeenCalledExactlyOnceWith(stratoclash.id);
  });

  it("keeps the machine list between the project list and branch controls", () => {
    renderDock();
    const projects = screen.getByRole("group", { name: "Projects" });
    const machines = screen.getByRole("group", { name: "Machines" });
    const workspace = screen.getByRole("button", { name: "Start in: main" });
    expect(projects.compareDocumentPosition(machines)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(machines.compareDocumentPosition(workspace)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(
      within(machines).getByRole("button", {
        name: "Machine: Mac Pro",
        pressed: true,
      }),
    ).toBeTruthy();
  });

  it("shows both destination names on narrow layouts and switches lanes without losing the draft", () => {
    renderDock();
    const editor = screen.getByRole("textbox", { name: "New prompt" });

    const project = screen.getByRole("button", {
      name: "Choose project: omnyo",
    });

    const machine = screen.getByRole("button", {
      name: "Choose machine: Mac Pro",
    });

    const columns = document.querySelector(".new-chat-columns");
    expect(project.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(machine);
    expect(columns?.getAttribute("data-lane")).toBe("machine");
    expect(machine.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(project);
    expect(columns?.getAttribute("data-lane")).toBe("project");
    expect(screen.getByRole("textbox", { name: "New prompt" })).toBe(editor);
    expect((editor as HTMLTextAreaElement).value).toBe("Keep my draft");
  });

  it("returns from destination search to the original draft and ignores IME Escape", () => {
    renderDock();
    const editor = screen.getByRole("textbox", { name: "New prompt" });
    fireEvent.click(
      screen.getByRole("button", { name: "Search destinations" }),
    );
    const search = screen.getByLabelText("Search projects or machines");
    expect(document.activeElement).toBe(search);
    fireEvent.keyDown(search, { key: "Escape", isComposing: true });
    expect(document.activeElement).toBe(search);
    fireEvent.keyDown(search, { key: "Escape" });
    expect(document.activeElement).toBe(editor);
    expect((editor as HTMLTextAreaElement).value).toBe("Keep my draft");
  });

  it("pins the preferred machine without resetting the workspace when its row is clicked", () => {
    const onChange = vi.fn();

    const { select } = renderDock({
      machineRouting: { choice: "default", hostName: "Mac Pro", onChange },
    });

    expect(
      screen.getByRole("radio", { name: "Automatic", checked: true }),
    ).toBeTruthy();
    expect(
      screen.getByRole("radio", { name: "Mac Pro only", checked: false }),
    ).toBeTruthy();
    expect(
      screen.getByText("Prefers Mac Pro but may use another machine."),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Machine: Mac Pro", pressed: false }),
    );
    expect(onChange).toHaveBeenCalledExactlyOnceWith("explicit");
    expect(select).not.toHaveBeenCalled();
  });

  it("explains the queue and allows returning to automatic placement", () => {
    const onChange = vi.fn();
    renderDock({
      machineRouting: { choice: "explicit", hostName: "Mac Pro", onChange },
    });
    expect(
      screen.getByRole("radio", { name: "Mac Pro only", checked: true }),
    ).toBeTruthy();
    expect(screen.getByText("Queues on Mac Pro if it’s busy.")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Automatic" }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith("default");
  });

  it("keeps automatic placement when toggling a new worktree", () => {
    const { select } = renderDock({
      machineRouting: {
        choice: "default",
        hostName: "Mac Pro",
        onChange: vi.fn(),
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "New worktree" }));
    expect(select).toHaveBeenCalledExactlyOnceWith({
      environment: expect.objectContaining({
        hostId: MAC,
        machineChoice: "default",
        workspace: expect.objectContaining({ type: "managed-worktree" }),
      }),
    });
  });

  it("starts the chat in a new worktree on its machine with one toggle", async () => {
    const { select } = renderDock();

    fireEvent.click(screen.getByRole("button", { name: "New worktree" }));

    await waitFor(() =>
      expect(select).toHaveBeenCalledExactlyOnceWith({
        environment: {
          type: "host",
          hostId: MAC,
          workspace: {
            type: "managed-worktree",
            baseBranch: { kind: "default" },
          },
        },
      }),
    );
  });

  it("starts the chat in an existing worktree picked from the list", async () => {
    vi.mocked(sdk.plugins.callRpc).mockResolvedValue({
      worktrees: [
        {
          path: "/Users/developer/wt/escape-fix",
          branch: "fix/escape",
          prunable: false,
        },
      ],
    });

    const { select } = renderDock();

    fireEvent.click(screen.getByRole("button", { name: "Start in: main" }));
    fireEvent.click(await screen.findByRole("button", { name: "fix/escape" }));

    await waitFor(() =>
      expect(select).toHaveBeenCalledExactlyOnceWith({
        environment: {
          type: "host",
          hostId: MAC,
          workspace: {
            type: "unmanaged",
            path: "/Users/developer/wt/escape-fix",
          },
        },
      }),
    );
  });

  it("keeps environments listed and names the machine when the worktree list fails", async () => {
    vi.mocked(sdk.plugins.callRpc).mockRejectedValue(new Error("offline"));

    renderDock({ worktreeOptions: [launcherEnvironment] });

    fireEvent.click(screen.getByRole("button", { name: "Start in: main" }));

    expect(
      await screen.findByText("Couldn't list worktrees on the Mac Pro."),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: /^Launcher dock/ }),
    ).not.toBeNull();
  });

  it("shows each reported OS independently of location and keeps unknown hosts generic", () => {
    renderDock({ projectless: true });

    const tile = (name: string) =>
      screen.getByRole("button", { name: `Machine: ${name}` });

    for (const [name, platform] of [
      ["Mac Pro", "darwin"],
      ["Mac Air", "darwin"],
      ["3090", "linux"],
      ["5080", "win32"],
    ] as const) {
      expect(
        tile(name).querySelector(`svg[data-platform="${platform}"] path`),
      ).not.toBeNull();
      expect(
        tile(name).querySelector(
          '[data-icon="Laptop"],[data-icon="ComputerCloud"]',
        ),
      ).toBeNull();
    }

    expect(
      tile("omnyo-vps").querySelector('[data-icon="ComputerCloud"]'),
    ).not.toBeNull();
  });

  it("disables an offline tile and explains how long it has been offline", () => {
    const { select } = renderDock();
    const offline = screen.getByRole("button", { name: "Machine: 5080" });
    expect(offline.hasAttribute("disabled")).toBe(true);
    expect(offline.querySelector('[data-platform="win32"]')).not.toBeNull();
    expect(offline.querySelector('[data-icon="CloudOff"]')).not.toBeNull();
    expect(offline.getAttribute("aria-description")).toContain(
      "Offline · last seen 3d ago",
    );
    fireEvent.click(offline);
    expect(select).not.toHaveBeenCalled();
  });

  it("routes an unconfigured machine to setup instead of starting there", () => {
    const { select, props } = renderDock();
    const machine = screen.getByRole("button", { name: "Machine: Mac Air" });
    expect(machine.querySelector('[data-platform="darwin"]')).not.toBeNull();
    expect(machine.querySelector('[data-icon="Plus"]')).not.toBeNull();
    fireEvent.click(machine);
    expect(
      props.environment.onRequestMachineSetup,
    ).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: NEW_CHAT_HOST_IDS.macAir }),
    );
    expect(select).not.toHaveBeenCalled();
  });

  it("explains why Stratoclash runs on the 3090", () => {
    renderDock({
      project: stratoclash,
      where: {
        machine: { kind: "host", hostId: RTX3090 },
        workspace: { kind: "checkout" },
      },
    });

    expect(
      screen.getByText(
        "Stratoclash isn't on the Mac Pro, so it runs on the 3090. The 5080 has it too but has been offline for 3 days.",
      ),
    ).not.toBeNull();
  });

  it("ignores another machine-scoped pick until the first one has applied", async () => {
    let release = () => {};

    const select = vi.fn(
      () =>
        new Promise<ExperimentalComposerSelection>((resolve) => {
          release = () => resolve({});
        }),
    );

    const { onProjectChange } = renderDock({ select });

    fireEvent.click(screen.getByRole("button", { name: "New worktree" }));
    fireEvent.click(screen.getByRole("button", { name: "Stratoclash" }));

    expect(select).toHaveBeenCalledOnce();
    expect(onProjectChange).not.toHaveBeenCalled();

    await act(async () => release());

    fireEvent.click(screen.getByRole("button", { name: "Stratoclash" }));

    expect(onProjectChange).toHaveBeenCalledExactlyOnceWith(stratoclash.id);
  });

  it("keeps the active machine visible and switchable in overflow", async () => {
    const [host] = hosts;

    if (!host) throw new Error("Missing host fixture");

    const machines = Array.from({ length: 10 }, (_, index) => ({
      ...host,
      id: `machine-${index}`,
      name: `Host ${index}`,
      platform: index === 8 ? ("win32" as const) : ("wsl" as const),
      status: "connected" as const,
    }));

    const { select } = renderDock({
      machines,
      projectless: true,
      where: {
        machine: { kind: "host", hostId: "machine-8" },
        workspace: { kind: "personal" },
      },
    });

    const more = screen.getByRole("button", {
      name: "More machines: Host 8",
      pressed: true,
    });

    expect(more.querySelector('[data-platform="win32"]')).not.toBeNull();
    fireEvent.pointerDown(more, { button: 0 });
    const next = await screen.findByRole("menuitem", { name: "Host 9" });
    expect(next.querySelector('[data-platform="wsl"]')).not.toBeNull();
    fireEvent.click(next);
    expect(select).toHaveBeenCalledExactlyOnceWith({
      environment: expect.objectContaining({ hostId: "machine-9" }),
    });
  });

  it("changes machines directly from the projectless picker", () => {
    const { select } = renderDock({ projectless: true });
    expect(screen.queryByText("Personal workspace")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Machine: 3090", pressed: false }),
    );
    expect(select).toHaveBeenCalledExactlyOnceWith({
      environment: expect.objectContaining({ type: "host", hostId: RTX3090 }),
    });
  });

  it("keeps Cmd+Shift project cycling when the dock is rendered externally", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const { wrapper } = createQueryClientTestHarness();
    const onProjectChange = vi.fn();

    render(
      <NewChatDock
        placement="external"
        dock={{
          where: {
            machine: { kind: "host", hostId: MAC },
            workspace: { kind: "checkout" },
          },
          defaultThreadMachineId: MAC,
          rankedProjectIds: [omnyoProject.id, stratoclash.id],
          select: vi.fn(async (selection) => selection),
        }}
        project={{
          projects: [omnyoProject, stratoclash].map(({ id, name }) => ({
            id,
            name,
          })),
          value: omnyoProject.id,
          onChange: onProjectChange,
          allowNoProject: true,
        }}
        environment={{
          value: "",
          sources: omnyoProject.sources,
          host: null,
          isLocal: false,
          machines: { hosts, localDaemonHostId: MAC, primaryHostId: MAC },
          providers: NEW_CHAT_ENVIRONMENT_PROVIDERS,
          providersByHostId: newChatProvidersByHostId({
            hosts,
            sources: omnyoProject.sources,
          }),
          inputsControlProviderIds: NEW_CHAT_INPUTS_CONTROL_PROVIDER_IDS,
          onRequestMachineSetup: vi.fn(),
        }}
        worktree={{ options: [], value: null, onChange: vi.fn() }}
        environmentProviderInputsSlot={null}
        machineProviderInputsSlot={null}
      >
        <textarea aria-label="New prompt" defaultValue="Keep my draft" />
      </NewChatDock>,
      {
        wrapper: ({ children }: { children: ReactNode }) =>
          wrapper({
            children: (
              <MemoryRouter>
                <AppCommandProvider>
                  <TooltipProvider>{children}</TooltipProvider>
                </AppCommandProvider>
              </MemoryRouter>
            ),
          }),
      },
    );

    expect(document.querySelector("[data-new-chat-dock]")).toBeNull();
    expect(screen.queryByRole("group", { name: "Projects" })).toBeNull();

    fireEvent.keyDown(screen.getByRole("textbox", { name: "New prompt" }), {
      key: "ArrowRight",
      metaKey: true,
      shiftKey: true,
    });
    expect(onProjectChange).toHaveBeenCalledExactlyOnceWith(stratoclash.id);
  });

  it("renders a prominent compact-above dock panel with project icons, machine chips, and workspace actions", async () => {
    const { wrapper } = createQueryClientTestHarness();
    const onProjectChange = vi.fn();

    const select = vi.fn(
      async (selection: ExperimentalComposerSelection) => selection,
    );

    const compactSources = [
      ...omnyoProject.sources,
      {
        ...omnyoProject.sources[0]!,
        id: "src_proj_omnyo_rtx3090",
        hostId: RTX3090,
        isDefault: false,
      },
    ];

    render(
      <NewChatDockPanel
        variant="compact-above"
        dock={{
          where: {
            machine: { kind: "host", hostId: MAC },
            workspace: { kind: "checkout" },
          },
          defaultThreadMachineId: MAC,
          rankedProjectIds: [omnyoProject.id, stratoclash.id],
          select,
        }}
        project={{
          projects: [omnyoProject, stratoclash].map(({ id, name }) => ({
            id,
            name,
          })),
          value: omnyoProject.id,
          onChange: onProjectChange,
          allowNoProject: true,
        }}
        environment={{
          value: "",
          sources: compactSources,
          host: null,
          machineRouting: {
            choice: "default",
            hostName: "Mac Pro",
            onChange: vi.fn(),
          },
          isLocal: false,
          machines: { hosts, localDaemonHostId: MAC, primaryHostId: MAC },
          providers: NEW_CHAT_ENVIRONMENT_PROVIDERS,
          providersByHostId: newChatProvidersByHostId({
            hosts,
            sources: compactSources,
          }),
          inputsControlProviderIds: NEW_CHAT_INPUTS_CONTROL_PROVIDER_IDS,
          onRequestMachineSetup: vi.fn(),
        }}
        worktree={{ options: [], value: null, onChange: vi.fn() }}
        environmentProviderInputsSlot={null}
        machineProviderInputsSlot={null}
      />,
      {
        wrapper: ({ children }: { children: ReactNode }) =>
          wrapper({
            children: (
              <MemoryRouter>
                <AppCommandProvider>
                  <TooltipProvider>{children}</TooltipProvider>
                </AppCommandProvider>
              </MemoryRouter>
            ),
          }),
      },
    );

    const panel = document.querySelector("[data-new-chat-dock]");
    expect(panel?.getAttribute("data-new-chat-dock-variant")).toBe(
      "compact-above",
    );
    expect(panel?.className).toContain("omnyo-compact-new-chat-dock");
    expect(panel?.className).toContain("new-chat-glass");
    expect(
      screen.getByRole("radio", { name: "Automatic", checked: true }),
    ).toBeTruthy();

    const projectBtn = screen.getByRole("button", { name: "Stratoclash" });
    expect(projectBtn.className).toContain("new-chat-choice");
    fireEvent.click(projectBtn);
    expect(onProjectChange).toHaveBeenCalledExactlyOnceWith(stratoclash.id);

    await act(async () => {});

    const machineBtn = screen.getByRole("button", { name: "Machine: 3090" });
    expect(machineBtn.className).toContain("new-chat-choice");
    expect(
      machineBtn.querySelector('svg[data-platform="linux"] path'),
    ).not.toBeNull();
    fireEvent.click(machineBtn);
    await waitFor(() =>
      expect(select).toHaveBeenCalledExactlyOnceWith({
        environment: expect.objectContaining({ type: "host", hostId: RTX3090 }),
      }),
    );

    expect(
      screen.getByRole("button", { name: "Start in: main" }).className,
    ).toContain("h-8.5");
    expect(
      screen.getByRole("button", { name: "New worktree" }).className,
    ).toContain("h-8.5");
  });
});
