// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { makeHost } from "@omnyo/test-helpers/domain-fixtures";
import { RETRY_ACTION_ICON } from "@omnyo/domain/update-state";
import { HOST_DAEMON_PROTOCOL_VERSION } from "@omnyo/host-daemon-contract";
import type {
  ServerMoveStatus,
  SystemConfigResponse,
  SystemMachineProvider,
} from "@omnyo/server-contract";
import { MemoryRouter, useLocation } from "react-router-dom";
import { defaultExperiments, type Host } from "@omnyo/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { serverMoveStatusQueryKey } from "@/hooks/queries/query-keys";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { makeSystemConfig } from "@/test/fixtures/system-config";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { MachinesSettingsSection } from "./MachinesSettingsSection";
import { focusWithKeyboard } from "@/test/keyboard-focus";

vi.mock("@/lib/sdk", () => ({
  sdk: {
    experimental_server: {
      checkMove: vi.fn(),
      moveStatus: vi.fn(),
      startMove: vi.fn(),
    },
    hosts: {
      delete: vi.fn(),
      list: vi.fn(),
      experimental_listProviders: vi.fn(),
      experimental_reconnect: vi.fn(),
      experimental_resume: vi.fn(),
      experimental_retryCleanup: vi.fn(),
      retryUpdate: vi.fn(),
      experimental_suspend: vi.fn(),
      update: vi.fn(),
    },
    system: { config: vi.fn() },
    threads: {
      count: vi.fn(async () => ({ total: 0 })),
      list: vi.fn(async () => []),
    },
  },
}));

vi.mock("@/lib/ws", () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

const hostDaemon = vi.hoisted(() => ({
  localDaemonHostId: "host_primary" as string | null,
  platform: "darwin" as "darwin" | "linux" | "wsl" | "unknown" | null,
}));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({
    localDaemonHostId: hostDaemon.localDaemonHostId,
    platform: hostDaemon.platform,
  }),
}));

const NOW = Date.now();

function host(overrides: Partial<Host> & Pick<Host, "id" | "name">): Host {
  return makeHost({
    lastSeenAt: NOW,
    ...overrides,
  });
}

const primaryHost = host({ id: "host_primary", name: "MacBook Pro" });

const offlineHost = host({
  id: "host_remote",
  name: "dev-vm",
  status: "disconnected",
  lastSeenAt: NOW - 2 * 60 * 60 * 1000,
});

const sandboxHost = host({
  id: "host_sandbox",
  name: "Modal sandbox 3f9a",
  type: "ephemeral",
  machineProviderId: "modal-sandbox",
});

const modalMachineProvider: SystemMachineProvider = {
  id: "modal-sandbox",
  displayName: "Modal Sandbox",
  description: "Create a sandbox in your Modal account.",
  icon: "Box",
  logoUrl: null,
  pluginId: "environment-modal-sandbox",
  inputs: null,
  acceptsEmptyInputs: true,
  supportsSuspend: true,
};

function systemConfig(): SystemConfigResponse {
  return makeSystemConfig({
    primaryHostId: "host_primary",
    primaryHostPlatform: "darwin",
    experiments: { ...defaultExperiments, serverMove: true },
  });
}

function stubSidebarBootstrapFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify(
          makeSidebarBootstrapResponse({
            projects: [
              makeProjectWithThreadsResponse({
                id: "proj_1",
                sources: [
                  {
                    id: "src_1",
                    projectId: "proj_1",
                    hostId: "host_primary",
                    type: "local_path",
                    path: "/project-one",
                    isDefault: true,
                    createdAt: NOW,
                    updatedAt: NOW,
                  },
                  {
                    id: "src_2",
                    projectId: "proj_1",
                    hostId: "host_remote",
                    type: "local_path",
                    path: "/project-one",
                    isDefault: false,
                    createdAt: NOW,
                    updatedAt: NOW,
                  },
                ],
              }),
              makeProjectWithThreadsResponse({
                id: "proj_2",
                sources: [
                  {
                    id: "src_3",
                    projectId: "proj_2",
                    hostId: "host_primary",
                    type: "local_path",
                    path: "/project-two",
                    isDefault: true,
                    createdAt: NOW,
                    updatedAt: NOW,
                  },
                ],
              }),
            ],
          }),
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ),
  );
}

function LocationProbe() {
  const location = useLocation();

  return <div data-testid="location">{location.pathname}</div>;
}

function renderSectionWithClient() {
  const { queryClient, wrapper } = createQueryClientTestHarness();
  render(
    <MemoryRouter>
      <MachinesSettingsSection />
      <LocationProbe />
    </MemoryRouter>,
    { wrapper },
  );

  return { queryClient };
}

function renderSection() {
  renderSectionWithClient();
}

async function openHostMenu(hostName: string): Promise<void> {
  fireEvent.pointerDown(
    await screen.findByRole("button", { name: `${hostName} actions` }),
    { button: 0 },
  );
}

function preparingMove(): ServerMoveStatus {
  return {
    moveId: "move_1",
    state: "preparing",
    mode: "connect",
    targetHostId: "host_desk",
    targetHostName: "desk",
    serverUrl: "https://sawyer.example.test",
    destinationStatusUrl: null,
    startedAt: NOW,
    finishedAt: null,
    error: null,
    steps: [{ id: "stop-work", status: "running", message: null }],
    cancellable: true,
  };
}

const deskHost = host({ id: "host_desk", name: "desk" });

beforeEach(() => {
  hostDaemon.localDaemonHostId = "host_primary";
  hostDaemon.platform = "darwin";
  vi.mocked(sdk.hosts.experimental_listProviders).mockResolvedValue([]);
  vi.mocked(sdk.experimental_server.moveStatus).mockResolvedValue({
    move: null,
    lastMove: null,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("MachinesSettingsSection", () => {
  it("explains offline machines and removes the warning after reconnection", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();
    const { queryClient } = renderSectionWithClient();

    const banner = await screen.findByRole("region", {
      name: "dev-vm is offline",
    });

    expect(within(banner).getByText("dev-vm is offline")).toBeTruthy();
    expect(within(banner).queryByRole("button")).toBeNull();
    vi.mocked(sdk.hosts.list).mockResolvedValue([
      primaryHost,
      { ...offlineHost, status: "connected" },
    ]);
    await queryClient.invalidateQueries();
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "dev-vm is offline" }),
      ).toBeNull(),
    );
  });

  it("shows the cleanup error in the warning and keeps recovery in the machine menu", async () => {
    const failedHost = {
      ...offlineHost,
      lifecycle: {
        ...offlineHost.lifecycle,
        phase: "removing" as const,
        message: "Provider credentials expired.",
        teardown: { status: "failed" as const, attempt: 3 },
      },
    };

    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, failedHost]);
    vi.mocked(sdk.hosts.experimental_retryCleanup).mockResolvedValue({
      ok: true,
    });
    stubSidebarBootstrapFetch();
    renderSection();

    const banner = await screen.findByRole("region", {
      name: "Machines need attention",
    });

    fireEvent.click(
      within(banner).getByRole("button", { name: "Error details" }),
    );
    expect(
      within(banner).getByText("Provider credentials expired."),
    ).toBeTruthy();
    expect(
      within(banner)
        .queryAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Error details"]);
    await openHostMenu(failedHost.name);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Retry cleanup" }),
    );
    await waitFor(() =>
      expect(sdk.hosts.experimental_retryCleanup).toHaveBeenCalledWith({
        hostId: "host_remote",
      }),
    );
  });

  it("reveals sandboxes in the machine list behind Show all machines", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, sandboxHost]);
    vi.mocked(sdk.hosts.experimental_listProviders).mockResolvedValue([
      modalMachineProvider,
    ]);
    stubSidebarBootstrapFetch();

    renderSection();

    const persistentName = await screen.findByText(primaryHost.name);
    expect(
      persistentName.parentElement?.querySelector('[data-icon="Laptop"]'),
    ).not.toBeNull();
    expect(screen.queryByText(sandboxHost.name)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show all machines" }));

    const sandboxName = screen.getByText(sandboxHost.name);
    expect(sandboxName.parentElement?.querySelector("svg")).not.toBeNull();
    expect(
      sandboxName.parentElement?.querySelector('[data-icon="Laptop"]'),
    ).toBeNull();
    expect(screen.queryByText(modalMachineProvider.displayName)).toBeNull();
    await openHostMenu(sandboxHost.name);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Suspend" }));
    await waitFor(() => {
      expect(vi.mocked(sdk.hosts.experimental_suspend)).toHaveBeenCalledWith({
        hostId: sandboxHost.id,
      });
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Show fewer machines" }),
    );
    expect(screen.queryByText(sandboxHost.name)).toBeNull();
  });

  it("offers no reveal when every machine is already listed", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText(primaryHost.name);
    expect(
      screen.queryByRole("button", { name: "Show all machines" }),
    ).toBeNull();
  });

  it("renders machine status, project, and permission metadata as visible text", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    expect(await screen.findByText("MacBook Pro")).toBeDefined();
    expect(screen.getByText("dev-vm")).toBeDefined();
    expect(screen.getByText("this machine")).toBeDefined();
    expect(screen.getByText("server")).toBeDefined();
    expect(screen.getByText("Online")).toBeDefined();
    expect(screen.getByText(/^Offline · last seen/u)).toBeDefined();
    expect(await screen.findByText("2 projects")).toBeDefined();
    expect(screen.getByText("1 project")).toBeDefined();
    expect(screen.getAllByText("Full Access")).toHaveLength(2);
    expect(screen.getByText("macOS")).toBeDefined();
    expect(
      screen
        .getByRole("link", { name: "Open MacBook Pro" })
        .querySelector('[data-icon="Laptop"]'),
    ).not.toBeNull();
  });

  it("distinguishes the client-local daemon from the server machine", async () => {
    hostDaemon.localDaemonHostId = "host_remote";
    hostDaemon.platform = "linux";
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    const primaryName = await screen.findByText("MacBook Pro");
    const localName = screen.getByText("dev-vm");
    expect(primaryName.parentElement?.parentElement?.textContent).toContain(
      "server",
    );
    expect(primaryName.parentElement?.parentElement?.textContent).not.toContain(
      "this machine",
    );
    expect(localName.parentElement?.parentElement?.textContent).toContain(
      "this machine",
    );
    expect(localName.parentElement?.parentElement?.textContent).not.toContain(
      "server",
    );
    expect(screen.getByText("Linux")).toBeDefined();
  });

  it("does not infer client-local identity when no daemon is reachable", async () => {
    hostDaemon.localDaemonHostId = null;
    hostDaemon.platform = null;
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("MacBook Pro");
    expect(screen.queryByText("this machine")).toBeNull();
    expect(screen.getByText("server")).toBeDefined();
  });

  it("does not promote a fallback host to the server badge", async () => {
    hostDaemon.localDaemonHostId = null;
    vi.mocked(sdk.system.config).mockResolvedValue({
      ...systemConfig(),
      primaryHostId: null,
      primaryHostPlatform: null,
    });
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("MacBook Pro");
    expect(screen.queryByText("server")).toBeNull();
    await openHostMenu("MacBook Pro");
    expect(
      screen
        .getByRole("menuitem", { name: "Remove machine" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
  });

  it("badges a lone server machine without marking it as this machine", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, sandboxHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("MacBook Pro");
    expect(screen.getByText("server")).toBeDefined();
    expect(screen.queryByText("this machine")).toBeNull();
  });

  it("keeps the server badge off a lone machine when the server machine is unknown", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue({
      ...systemConfig(),
      primaryHostId: null,
      primaryHostPlatform: null,
    });
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("MacBook Pro");
    expect(screen.queryByText("server")).toBeNull();
    await openHostMenu("MacBook Pro");
    expect(
      screen
        .getByRole("menuitem", { name: "Remove machine" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
  });

  it("shows protocol rejection while keeping the retry update action available", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([
      primaryHost,
      {
        ...offlineHost,
        lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
      },
    ]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText(/^Needs update · last seen/);
    expect(screen.queryByText(/daemon protocol/)).toBeNull();
    await openHostMenu("dev-vm");
    const renameItem = await screen.findByRole("menuitem", { name: "Rename" });

    const retryItem = await screen.findByRole("menuitem", {
      name: "Retry update",
    });

    const removeItem = await screen.findByRole("menuitem", {
      name: "Remove machine",
    });

    expect(renameItem.querySelector('[data-icon="Edit"]')).not.toBeNull();
    expect(
      retryItem.querySelector(`[data-icon="${RETRY_ACTION_ICON}"]`),
    ).not.toBeNull();
    expect(removeItem.querySelector('[data-icon="Trash2"]')).not.toBeNull();
  });

  it("opens the row menu from the keyboard and focuses its first action", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    const trigger = await screen.findByRole("button", {
      name: "dev-vm actions",
    });

    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });

    const renameItem = await screen.findByRole("menuitem", { name: "Rename" });
    await waitFor(() => {
      expect(document.activeElement).toBe(renameItem);
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(renameItem, { key: "Escape" });
    await waitFor(() => {
      expect(trigger.getAttribute("aria-expanded")).toBe("false");
    });
  });

  it("uses a labeled Add a machine action", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    const addMachine = await screen.findByRole("button", {
      name: "Add a machine",
    });

    expect(addMachine.textContent).toBe("Add a machine");
    expect(addMachine.querySelector('[data-icon="Plus"]')).not.toBeNull();
    fireEvent.click(addMachine);
    expect(
      await screen.findByRole("heading", { name: "Set up machine access" }),
    ).toBeDefined();
    expect(
      screen.getByText(
        "A new machine has to reach this server over the network. Choose the address it should use.",
      ),
    ).toBeDefined();
  });

  it("requests an immediate daemon update retry", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([
      primaryHost,
      {
        ...offlineHost,
        lastRejectedProtocolVersion: HOST_DAEMON_PROTOCOL_VERSION - 1,
      },
    ]);
    vi.mocked(sdk.hosts.retryUpdate).mockResolvedValue({ ok: true });
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("dev-vm");
    await openHostMenu("dev-vm");
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Retry update" }),
    );

    await waitFor(() => {
      expect(vi.mocked(sdk.hosts.retryUpdate)).toHaveBeenCalledWith({
        hostId: "host_remote",
      });
    });
  });

  it("shows permission metadata as text and reserves a hover caret", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([
      primaryHost,
      { ...offlineHost, maxPermissionMode: "accept-edits" },
    ]);
    stubSidebarBootstrapFetch();

    renderSection();

    expect(await screen.findByText("Accept Edits")).toBeDefined();
    expect(screen.getByText("Full Access")).toBeDefined();
    expect(
      screen.queryByRole("button", { name: /Permission limit for/ }),
    ).toBeNull();
    const machineLink = screen.getByRole("link", { name: "Open dev-vm" });
    expect(machineLink.getAttribute("href")).toBe(
      "/settings/machines/host_remote",
    );
    const row = machineLink.closest("[data-machine-row]");
    expect(row?.className).toContain("rounded-xl");
    expect(row?.className).toContain("hover:border-input");
    expect(row?.className).toContain("focus-within:border-input");
    expect(row?.className).toContain("p-3.5");
    const caret = row?.querySelector('[data-icon="ChevronRight"]');
    expect(caret?.classList.contains("opacity-0")).toBe(true);
    expect(caret?.classList.contains("size-3.5")).toBe(true);
    expect(caret?.classList.contains("text-subtle-foreground")).toBe(true);
    expect(caret?.classList.contains("group-hover:opacity-100")).toBe(true);
    expect(caret?.classList.contains("group-focus-within:opacity-100")).toBe(
      true,
    );
    const overflow = row?.querySelector('[data-icon="MoreHorizontal"]');
    expect(overflow).not.toBeNull();
    expect(caret).not.toBeNull();
    expect(
      overflow && caret
        ? Boolean(
            overflow.compareDocumentPosition(caret) &
            Node.DOCUMENT_POSITION_FOLLOWING,
          )
        : false,
    ).toBe(true);
  });

  it("navigates to the machine detail route when the row caret is clicked", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    const machineLink = await screen.findByRole("link", {
      name: "Open dev-vm",
    });

    const row = machineLink.closest("[data-machine-row]");
    const caret = row?.querySelector('[data-icon="ChevronRight"]');
    expect(caret).not.toBeNull();

    if (caret === null || caret === undefined) return;

    fireEvent.click(caret);

    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe(
        "/settings/machines/host_remote",
      );
    });
  });

  it("stays on the machines list when a row menu item is selected", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    const trigger = await screen.findByRole("button", {
      name: "dev-vm actions",
    });

    fireEvent.pointerDown(trigger, { button: 0 });
    fireEvent.click(trigger);
    expect(screen.getByTestId("location").textContent).toBe("/");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));

    expect(await screen.findByLabelText("Machine name")).toBeDefined();
    expect(screen.getByTestId("location").textContent).toBe("/");
  });

  it("renames a machine through the row menu", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    vi.mocked(sdk.hosts.update).mockResolvedValue({
      ...offlineHost,
      name: "build box",
    });
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("dev-vm");
    await openHostMenu("dev-vm");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));

    const input = await screen.findByLabelText("Machine name");
    fireEvent.change(input, { target: { value: "build box" } });
    fireEvent.click(screen.getByRole("button", { name: "Rename machine" }));

    await waitFor(() => {
      expect(vi.mocked(sdk.hosts.update)).toHaveBeenCalledWith({
        hostId: "host_remote",
        name: "build box",
      });
    });
  });

  it("removes a machine after confirmation", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    vi.mocked(sdk.hosts.delete).mockResolvedValue({ ok: true });
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("dev-vm");
    await openHostMenu("dev-vm");
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /Remove machine/ }),
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Remove machine" }),
    );

    await waitFor(() => {
      expect(vi.mocked(sdk.hosts.delete)).toHaveBeenCalledWith({
        hostId: "host_remote",
      });
    });
  });

  it("disables removal of the server machine", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("MacBook Pro");
    await openHostMenu("MacBook Pro");

    const removeItem = await screen.findByRole("menuitem", {
      name: "Remove machine",
    });

    expect(removeItem.getAttribute("aria-disabled")).toBe("true");
    expect(removeItem.textContent).toBe("Remove machine");
    focusWithKeyboard(removeItem);
    expect(
      await screen.findByRole("tooltip", {
        name: "The server machine can't be removed. Move the server to another machine first.",
      }),
    ).toBeDefined();
    fireEvent.click(removeItem);
    expect(
      screen.queryByRole("heading", { name: "Remove MacBook Pro?" }),
    ).toBeNull();
    expect(vi.mocked(sdk.hosts.delete)).not.toHaveBeenCalled();
  });

  it("points the explainer at Move server here", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    expect(
      await screen.findByText(/To change which machine runs the server/u),
    ).toBeDefined();
  });

  it("keeps Move server here and its explainer hidden while the serverMove experiment is off", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue({
      ...systemConfig(),
      experiments: defaultExperiments,
    });
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, deskHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("desk");
    expect(
      screen.getByText(/awake and online to run the server\.$/u),
    ).toBeDefined();
    expect(
      screen.queryByText(/To change which machine runs the server/u),
    ).toBeNull();
    await openHostMenu("desk");
    await screen.findByRole("menuitem", { name: "Rename" });
    expect(
      screen.queryByRole("menuitem", { name: "Move server here" }),
    ).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    await openHostMenu("MacBook Pro");
    focusWithKeyboard(
      await screen.findByRole("menuitem", { name: "Remove machine" }),
    );
    expect(
      await screen.findByRole("tooltip", {
        name: "The server machine can't be removed.",
      }),
    ).toBeDefined();
  });

  it("offers Move server here only on connected, active persistent machines other than the server", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([
      primaryHost,
      deskHost,
      offlineHost,
      host({
        id: "host_paused",
        name: "paused-vm",
        machineProviderId: "modal-sandbox",
        lifecycle: {
          phase: "suspending",
          suspendedAt: null,
          message: null,
          pendingLog: "",
          teardown: null,
        },
      }),
      sandboxHost,
    ]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("desk");
    await waitFor(() => {
      expect(vi.mocked(sdk.experimental_server.moveStatus)).toHaveBeenCalled();
    });

    await openHostMenu("desk");
    expect(
      await screen.findByRole("menuitem", { name: "Move server here" }),
    ).toBeDefined();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    for (const name of ["MacBook Pro", "dev-vm", "paused-vm"]) {
      await openHostMenu(name);
      await screen.findByRole("menuitem", { name: "Rename" });
      expect(
        screen.queryByRole("menuitem", { name: "Move server here" }),
      ).toBeNull();
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
    }

    fireEvent.click(screen.getByRole("button", { name: "Show all machines" }));
    await openHostMenu(sandboxHost.name);
    await screen.findByRole("menuitem", { name: "Rename" });
    expect(
      screen.queryByRole("menuitem", { name: "Move server here" }),
    ).toBeNull();
  });

  it("offers Reconnect only on offline, active machines", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([
      primaryHost,
      offlineHost,
      host({
        id: "host_paused",
        name: "paused-vm",
        status: "disconnected",
        machineProviderId: "modal-sandbox",
        lifecycle: {
          phase: "suspended",
          suspendedAt: NOW - 60_000,
          message: null,
          pendingLog: "",
          teardown: null,
        },
      }),
    ]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("dev-vm");

    await openHostMenu("dev-vm");
    expect(
      await screen.findByRole("menuitem", { name: "Reconnect" }),
    ).toBeDefined();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });

    for (const name of ["MacBook Pro", "paused-vm"]) {
      await openHostMenu(name);
      await screen.findByRole("menuitem", { name: "Rename" });
      expect(screen.queryByRole("menuitem", { name: "Reconnect" })).toBeNull();
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
    }
  });

  it("keeps a dialog chosen from the row menu with the keyboard open", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    vi.mocked(sdk.hosts.experimental_reconnect).mockReturnValue(
      new Promise(() => {}),
    );
    stubSidebarBootstrapFetch();

    renderSection();

    for (const [itemName, dialogName] of [
      ["Remove machine", "Remove dev-vm?"],
      ["Reconnect", "Reconnect machine"],
    ]) {
      const trigger = await screen.findByRole("button", {
        name: "dev-vm actions",
      });

      trigger.focus();
      fireEvent.keyDown(trigger, { key: "ArrowDown" });
      const item = await screen.findByRole("menuitem", { name: itemName });
      item.focus();
      fireEvent.keyDown(item, { key: "Enter" });

      const dialog = await screen.findByRole("dialog", { name: dialogName });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(dialog.isConnected).toBe(true);
      fireEvent.keyDown(dialog, { key: "Escape" });
      await waitFor(() => {
        expect(screen.queryByRole("dialog")).toBeNull();
      });
    }
  });

  it("requests a reconnect command and shows it for the chosen machine", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    vi.mocked(sdk.hosts.experimental_reconnect).mockResolvedValue({
      command:
        "curl -sS --fail-with-body -L --max-redirs 0 -H 'X-Omnyo-Enrollment: omnyode_test' 'https://omnyo.example.com/install.sh' | sh",
      windowsCommand:
        "irm -MaximumRedirection 0 -Headers @{ 'X-Omnyo-Enrollment' = 'omnyode_test' } 'https://omnyo.example.com/install.ps1' | iex",
      expiresAt: NOW + 15 * 60 * 1000,
      hostId: offlineHost.id,
    });
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("dev-vm");
    await openHostMenu("dev-vm");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Reconnect" }));

    await waitFor(() => {
      expect(vi.mocked(sdk.hosts.experimental_reconnect)).toHaveBeenCalledWith({
        hostId: offlineHost.id,
      });
    });
    expect(
      await screen.findByText(/X-Omnyo-Enrollment: omnyode_test/),
    ).toBeDefined();
    expect(
      await screen.findByText("Waiting for the machine to reconnect…"),
    ).toBeDefined();
  });

  it("hides Move server here while a move is underway", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, deskHost]);
    vi.mocked(sdk.experimental_server.moveStatus).mockResolvedValue({
      move: preparingMove(),
      lastMove: null,
    });
    stubSidebarBootstrapFetch();

    const { queryClient } = renderSectionWithClient();

    await screen.findByText("desk");
    await waitFor(() => {
      expect(queryClient.getQueryData(serverMoveStatusQueryKey())).toEqual({
        move: preparingMove(),
        lastMove: null,
      });
    });
    await openHostMenu("desk");
    await screen.findByRole("menuitem", { name: "Rename" });
    expect(
      screen.queryByRole("menuitem", { name: "Move server here" }),
    ).toBeNull();
  });

  it("opens the move dialog and checks the machine without an address", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, deskHost]);
    vi.mocked(sdk.experimental_server.checkMove).mockResolvedValue({
      targetHostId: "host_desk",
      targetHostName: "desk",
      mode: "connect",
      serverUrl: null,
      requiresServerUrl: false,
      targetDataDir: "/home/sawyer/.omnyo-machines/macbook-pro",
      existingTargetServerData: null,
      items: [],
      canMove: true,
    });
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("desk");
    await openHostMenu("desk");
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Move server here" }),
    );

    expect(
      await screen.findByRole("heading", { name: "Move the server to desk" }),
    ).toBeDefined();
    expect(screen.getByTestId("location").textContent).toBe("/");
    await waitFor(() => {
      expect(vi.mocked(sdk.experimental_server.checkMove)).toHaveBeenCalledWith(
        { targetHostId: "host_desk", serverUrl: null },
      );
    });
  });

  it("renders graphical hardware cards, topology route, and primary server highlight", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue({
      ...systemConfig(),
      serverAccess: {
        providers: [
          {
            id: "connect",
            displayName: "omnyo connect",
            description: "Use a private omnyo.link address.",
            pluginId: "connect",
            availability: {
              status: "available",
              serverUrl: "https://alexb.omnyo.link",
            },
          },
        ],
        defaultProviderId: "connect",
        effectiveUrl: "https://alexb.omnyo.link",
        urlSource: "setting",
      },
    });
    vi.mocked(sdk.hosts.list).mockResolvedValue([
      primaryHost,
      host({ id: "host_mini", name: "Mac mini" }),
      host({ id: "host_gpu", name: "3090" }),
      host({ id: "host_linux", name: "linux-box" }),
    ]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByText("Mac mini");

    const topology = document.querySelector("[data-machine-topology]");
    expect(topology?.textContent).toContain("omnyo connect · alexb.omnyo.link");
    expect(topology?.textContent).toContain("MacBook Pro");

    expect(
      document.querySelectorAll('[data-hardware-kind="laptop"]').length,
    ).toBe(1);
    expect(
      document.querySelectorAll('[data-hardware-kind="mini"]').length,
    ).toBe(1);
    expect(
      document.querySelectorAll('[data-hardware-kind="tower"]').length,
    ).toBe(1);
    expect(
      document.querySelectorAll('[data-hardware-kind="server-box"]').length,
    ).toBe(1);
    expect(document.querySelectorAll('[data-server-card="true"]').length).toBe(
      1,
    );
  });

  it("opens Add a machine dialog when clicking the graphical Add another card", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    fireEvent.click(
      await screen.findByRole("button", { name: "Add another machine" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Set up machine access" }),
    ).toBeDefined();
  });
});
