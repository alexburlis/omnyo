// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  makeHost,
  makeProviderInfo,
  makeThreadListEntry,
} from "@omnyo/test-helpers/domain-fixtures";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { RETRY_ACTION_ICON } from "@omnyo/domain/update-state";
import { HOST_DAEMON_PROTOCOL_VERSION } from "@omnyo/host-daemon-contract";
import type {
  ProviderCliKey,
  ProviderCliStatus,
  ProviderCliStatusResponse,
} from "@omnyo/host-daemon-contract";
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
    plugins: { callRpc: vi.fn() },
    hosts: {
      antigravityLogin: vi.fn(),
      health: vi.fn(),
      delete: vi.fn(),
      list: vi.fn(),
      experimental_listProviders: vi.fn(),
      experimental_reconnect: vi.fn(),
      experimental_resume: vi.fn(),
      experimental_retryCleanup: vi.fn(),
      experimental_setAvailability: vi.fn(),
      providerCliStatus: vi.fn(),
      retryUpdate: vi.fn(),
      experimental_suspend: vi.fn(),
      update: vi.fn(),
    },
    providers: { list: vi.fn() },
    system: {
      config: vi.fn(),
      updateGeneralSettings: vi.fn(),
      usageLimits: vi.fn(),
    },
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

function stubSidebarBootstrapFetch(role = "owner"): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);

      if (url.includes("/api/v1/machine-access")) {
        return Response.json({
          requests: [],
          globalAutomatic: { grantId: null, audit: [] },
          automatic: [],
          grants: [],
          audit: [],
          automations: [],
        });
      }

      if (url.includes("/api/v1/team/me")) {
        return new Response(JSON.stringify({ role, userId: "local-owner" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      return new Response(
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
      );
    }),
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
      <TooltipProvider>
        <MachinesSettingsSection />
      </TooltipProvider>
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

function providerCliStatus(
  provider: ProviderCliKey,
  currentVersion: string,
  overrides: Partial<ProviderCliStatus> = {},
): ProviderCliStatus {
  const identity =
    provider === "codex"
      ? { displayName: "Codex", executableName: "codex" }
      : provider === "claude-code"
        ? { displayName: "Claude Code", executableName: "claude" }
        : { displayName: "Cursor", executableName: "agent" };

  return {
    ...identity,
    executablePath: `/usr/local/bin/${identity.executableName}`,
    installed: true,
    installSource: "npmGlobal",
    currentVersion,
    latestVersion: currentVersion,
    minimumSupportedVersion: null,
    npmPackageName: null,
    npmGlobalPackageVersion: null,
    installAction: null,
    needsUpdate: false,
    versionUnsupported: false,
    ...overrides,
  };
}

function providerCliStatusResponse(): ProviderCliStatusResponse {
  return {
    codex: providerCliStatus("codex", "0.95.0", {
      latestVersion: "0.98.0",
      needsUpdate: true,
    }),
    "claude-code": providerCliStatus("claude-code", "2.1.0"),
    "acp-antigravity": providerCliStatus("acp-antigravity", "1.0.0", {
      displayName: "Antigravity",
      executableName: "agy",
    }),
    "acp-cursor": providerCliStatus("acp-cursor", "1.4.6", {
      installed: false,
      executablePath: null,
      currentVersion: null,
      latestVersion: null,
    }),
  };
}

beforeEach(() => {
  hostDaemon.localDaemonHostId = "host_primary";
  hostDaemon.platform = "darwin";
  vi.mocked(sdk.hosts.health).mockResolvedValue({ hosts: [] });
  vi.mocked(sdk.hosts.experimental_listProviders).mockResolvedValue([]);
  vi.mocked(sdk.hosts.providerCliStatus).mockResolvedValue({});
  vi.mocked(sdk.providers.list).mockResolvedValue([]);
  vi.mocked(sdk.experimental_server.moveStatus).mockResolvedValue({
    move: null,
    lastMove: null,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.mocked(sdk.plugins.callRpc).mockReset();
  vi.mocked(sdk.hosts.antigravityLogin).mockReset();
  vi.clearAllMocks();
});

describe("MachinesSettingsSection", () => {
  function setupOverflow(role = "owner") {
    vi.mocked(sdk.system.usageLimits).mockResolvedValue({
      "acp-antigravity": { status: "unauthenticated" },
    });

    const worker = (id: string, extra: Partial<Host> = {}) =>
      host({
        id,
        name: id,
        executionEnabled: true,
        sharing: { audience: "personal", sandboxed: false, allowedUserIds: [] },
        ...extra,
      });

    const hosts = [
      primaryHost,
      worker("busy"),
      worker("ready"),
      worker("needs-login"),
      worker("blocked"),
      worker("away", { availability: "away" }),
      worker("disabled", { executionEnabled: false }),
      worker("shared", {
        sharing: { audience: "workspace", sandboxed: true, allowedUserIds: [] },
      }),
      worker("unselected"),
      worker("host_remote", { name: "dev-vm", status: "disconnected" }),
      sandboxHost,
    ];

    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue(hosts);
    vi.mocked(sdk.hosts.providerCliStatus).mockResolvedValue(
      providerCliStatusResponse(),
    );
    vi.mocked(sdk.providers.list).mockResolvedValue([
      makeProviderInfo({ id: "acp-antigravity", displayName: "Antigravity" }),
    ]);
    vi.mocked(sdk.plugins.callRpc).mockResolvedValue({
      overflow: {
        enabled: true,
        origins: [
          {
            hostId: primaryHost.id,
            enabled: true,
            destinationHostIds: hosts
              .slice(1)
              .map((h) => h.id)
              .filter((id) => id !== "unselected"),
          },
          { hostId: "other", enabled: true, destinationHostIds: ["ready"] },
          { hostId: "off", enabled: false, destinationHostIds: ["unselected"] },
        ],
      },
      hosts: hosts.map(({ id }) => ({ id, takesOverflow: id !== "blocked" })),
    });
    stubSidebarBootstrapFetch(role);
    renderSection();

    return vi.mocked(sdk.hosts.antigravityLogin);
  }

  it("keeps overflow login discovery owner-only", async () => {
    const login = setupOverflow("member");
    await screen.findByRole("link", { name: "Open ready" });
    expect(sdk.plugins.callRpc).not.toHaveBeenCalled();
    expect(sdk.system.usageLimits).not.toHaveBeenCalled();
    expect(login).not.toHaveBeenCalled();
  });

  it("shows overflow readiness and skips known sign-ins", async () => {
    const login = setupOverflow();
    vi.mocked(sdk.system.usageLimits).mockImplementation(async (args) =>
      args?.hostId === "needs-login"
        ? { "acp-antigravity": { status: "unauthenticated" } }
        : {
            "acp-antigravity": {
              status: "ok",
              accountEmail: null,
              planLabel: null,
              windows: [],
            },
          },
    );
    login.mockResolvedValue({ status: "ready" });
    expect(
      (
        await screen.findByRole("link", { name: "Manage accounts" })
      ).getAttribute("href"),
    ).toBe("/settings/plugins/account-pool");
    expect(await screen.findByText("2 of 5 signed in")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Sign in to Antigravity" }),
    );
    expect(await screen.findByText("1 signed in")).toBeTruthy();
    expect(login.mock.calls.map(([input]) => input.hostId)).toEqual([
      "needs-login",
    ]);
  });

  it("does not start overflow sign-in when the session or its status is unavailable", async () => {
    const login = setupOverflow();
    vi.mocked(sdk.system.usageLimits).mockImplementation(async (args) => {
      if (args?.hostId === "busy") throw new Error("Status unavailable");

      return {
        "acp-antigravity": {
          status: "error",
          reason: "interactive_session_required",
          message: "Requires an interactive Windows session",
          accountEmail: null,
          planLabel: null,
        },
      };
    });
    expect(await screen.findByText("0 of 5 signed in")).toBeTruthy();
    expect(
      screen.getByText(/Unavailable.*busy.*ready.*needs-login/),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Sign in to Antigravity" }),
    ).toBeNull();
    expect(login).not.toHaveBeenCalled();
  });

  it("cancels the entire batch without starting another worker", async () => {
    const login = setupOverflow();
    login
      .mockResolvedValueOnce({
        status: "challenge",
        url: "https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture",
      })
      .mockResolvedValueOnce({ status: "cancelled" });
    expect(await screen.findByText("0 of 5 signed in")).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Sign in to Antigravity" }),
    );
    await screen.findByLabelText("Antigravity sign-in code");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      await screen.findByRole("button", { name: "Sign in to Antigravity" }),
    ).toBeTruthy();
    expect(
      login.mock.calls.map(([input]) => [input.hostId, input.request.action]),
    ).toEqual([
      ["busy", "start"],
      ["busy", "cancel"],
    ]);
  });

  it("checks only trusted personal overflow destinations and advances to the next Google sign-in", async () => {
    const login = setupOverflow();
    login
      .mockResolvedValueOnce({ status: "busy" })
      .mockResolvedValueOnce({ status: "ready" })
      .mockResolvedValueOnce({
        status: "challenge",
        url: "https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture",
      })
      .mockResolvedValueOnce({ status: "ready" });

    expect(await screen.findByText("0 of 5 signed in")).toBeTruthy();

    const setup = screen.getByRole("button", {
      name: "Sign in to Antigravity",
    });

    expect(login).not.toHaveBeenCalled();
    fireEvent.click(setup);
    const field = await screen.findByLabelText("Antigravity sign-in code");
    expect(login.mock.calls.map(([input]) => input.hostId)).toEqual([
      "busy",
      "ready",
      "needs-login",
    ]);
    fireEvent.change(field, { target: { value: "sample-code" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("2 signed in")).toBeTruthy();
    expect(screen.getByText(/Unavailable.*dev-vm/)).toBeTruthy();
    expect(screen.getByText(/Skipped.*busy/)).toBeTruthy();
    expect(login).toHaveBeenCalledTimes(4);
    expect(login.mock.calls[3]![0]).toMatchObject({
      hostId: "needs-login",
      request: { action: "submit" },
    });
  });

  it("shows one row per machine with shared health data and owner-only access controls", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([
      primaryHost,
      sandboxHost,
      offlineHost,
    ]);
    stubSidebarBootstrapFetch();

    renderSection();

    const monitor = await screen.findByRole("region", {
      name: "Machine health",
    });

    expect(await screen.findByText("No saved permissions.")).toBeDefined();
    expect(
      screen
        .getByRole("switch", { name: "Auto access for all machines" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(
      within(monitor).getAllByRole("button", { name: /Resource usage on/ }),
    ).toHaveLength(2);

    const primary = within(monitor)
      .getByRole("link", { name: "Open MacBook Pro" })
      .closest("[data-machine-row]") as HTMLElement;

    expect(
      within(primary).getByRole("button", {
        name: /Resource usage on MacBook Pro/,
      }),
    ).toBeDefined();
    expect(
      within(primary).getByRole("switch", {
        name: "Automatic access to MacBook Pro",
      }),
    ).toBeDefined();

    for (const [label, name] of [
      ["Available", "Available for work on MacBook Pro"],
      ["Auto access", "Automatic access to MacBook Pro"],
    ] as const) {
      const control = within(primary).getByRole("switch", { name });
      expect(control.closest("label")?.textContent).toBe(label);
      expect(control.getAttribute("aria-description")).toBeTruthy();
    }

    expect(within(monitor).getAllByText(primaryHost.name)).toHaveLength(1);
    fireEvent.click(
      within(primary).getByRole("button", {
        name: /Resource usage on MacBook Pro/,
      }),
    );
    expect(screen.getByTestId("location").textContent).toBe("/");
    fireEvent.click(
      screen.getByRole("button", { name: "Show cloud sandboxes (1)" }),
    );
    expect(
      within(monitor).getByRole("button", {
        name: /Resource usage on Modal sandbox/,
      }),
    ).toBeDefined();
    expect(
      within(monitor).queryByRole("switch", {
        name: /Automatic access to Modal sandbox/,
      }),
    ).toBeNull();
    expect(sdk.hosts.health).toHaveBeenCalledTimes(1);
  });

  it("keeps the owner's readings out of shared machine settings", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, deskHost]);
    stubSidebarBootstrapFetch("member");

    renderSection();

    await screen.findByRole("link", { name: "Open desk" });
    expect(screen.queryByRole("region", { name: "Machine health" })).toBeNull();
    expect(screen.queryByText(/Saved rules/u)).toBeNull();
    expect(sdk.hosts.health).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("switch", {
        name: /Automatic access|Auto access for all machines/,
      }),
    ).toBeNull();
  });

  it("shows Reconnect inline on offline rows without an attention banner and removes it after reconnection", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();
    const { queryClient } = renderSectionWithClient();

    const offlineRow = (
      await screen.findByRole("link", { name: "Open dev-vm" })
    ).closest("[data-machine-row]");

    expect(offlineRow).not.toBeNull();
    expect(
      screen.queryByRole("region", { name: "dev-vm is offline" }),
    ).toBeNull();
    expect(
      within(offlineRow as HTMLElement).getByRole("button", {
        name: "Reconnect",
      }),
    ).toBeDefined();

    vi.mocked(sdk.hosts.list).mockResolvedValue([
      primaryHost,
      { ...offlineHost, status: "connected" },
    ]);
    await queryClient.invalidateQueries();
    await waitFor(() =>
      expect(
        within(offlineRow as HTMLElement).queryByRole("button", {
          name: "Reconnect",
        }),
      ).toBeNull(),
    );
  });

  it("shows cleanup error inline under the row title and exposes Retry cleanup on the row and menu", async () => {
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

    expect(
      screen.queryByRole("region", { name: "Machines need attention" }),
    ).toBeNull();

    const failedRow = (
      await screen.findByRole("link", { name: "Open dev-vm" })
    ).closest("[data-machine-row]") as HTMLElement;

    expect(within(failedRow).getByText("Cleanup failed")).toBeTruthy();
    fireEvent.click(
      within(failedRow).getByRole("button", { name: "Error details" }),
    );
    expect(
      within(failedRow).getByText("Provider credentials expired."),
    ).toBeTruthy();

    fireEvent.click(
      within(failedRow).getByRole("button", { name: "Retry cleanup" }),
    );
    await waitFor(() =>
      expect(sdk.hosts.experimental_retryCleanup).toHaveBeenCalledWith({
        hostId: "host_remote",
      }),
    );

    await openHostMenu(failedHost.name);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Retry cleanup" }),
    );
    await waitFor(() =>
      expect(sdk.hosts.experimental_retryCleanup).toHaveBeenCalledTimes(2),
    );
  });

  it("reveals sandboxes behind Show cloud sandboxes without a permission picker", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, sandboxHost]);
    vi.mocked(sdk.hosts.experimental_listProviders).mockResolvedValue([
      modalMachineProvider,
    ]);
    stubSidebarBootstrapFetch();

    renderSection();

    const persistentLink = await screen.findByRole("link", {
      name: `Open ${primaryHost.name}`,
    });

    expect(persistentLink.querySelector('[data-icon="Laptop"]')).toBeNull();
    expect(
      persistentLink
        .closest("[data-server-card]")
        ?.querySelector('[data-platform="darwin"]'),
    ).not.toBeNull();
    expect(
      screen.queryByRole("link", { name: `Open ${sandboxHost.name}` }),
    ).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Show cloud sandboxes (1)" }),
    );

    const sandboxRow = screen
      .getByRole("link", { name: `Open ${sandboxHost.name}` })
      .closest("[data-machine-row]") as HTMLElement;

    expect(sandboxRow.querySelector("svg")).not.toBeNull();
    expect(sandboxRow.querySelector('[data-icon="Laptop"]')).toBeNull();
    expect(
      within(sandboxRow).queryByRole("button", {
        name: /Permission limit for/,
      }),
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
      screen.getByRole("button", { name: "Hide cloud sandboxes" }),
    );
    expect(
      screen.queryByRole("link", { name: `Open ${sandboxHost.name}` }),
    ).toBeNull();
  });

  it("offers no reveal when every machine is already listed", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByRole("link", { name: `Open ${primaryHost.name}` });
    expect(
      screen.queryByRole("button", { name: /Show cloud sandboxes/u }),
    ).toBeNull();
  });

  it("puts status on the OS icon and keeps the permission menu icon-only", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    expect(
      await screen.findByRole("link", { name: "Open MacBook Pro" }),
    ).toBeDefined();
    expect(screen.getByRole("link", { name: "Open dev-vm" })).toBeDefined();
    expect(screen.getByText("this machine")).toBeDefined();
    const serverCard = document.querySelector("[data-server-card='true']");
    expect(serverCard).not.toBeNull();
    expect(within(serverCard as HTMLElement).getByText("Server")).toBeDefined();
    expect(screen.getByRole("img", { name: "macOS · Online" })).toBeDefined();
    expect(
      screen.getByRole("img", { name: /^Offline · last seen/u }),
    ).toBeDefined();
    expect(
      screen.queryByText(/^(Online|Offline|Healthy|macOS|Full Access)$/u),
    ).toBeNull();
    expect(await screen.findByText("2 projects")).toBeDefined();
    expect(screen.getByText("1 project")).toBeDefined();
    expect(
      screen.getAllByRole("button", {
        name: /^Permission limit for .*: Full Access$/u,
      }),
    ).toHaveLength(2);

    const permission = screen.getByRole("button", {
      name: "Permission limit for MacBook Pro: Full Access",
    });

    expect(permission.textContent).toBe("");
    expect(permission.querySelector('[data-icon="ShieldOff"]')).not.toBeNull();
    expect(permission.querySelector('[data-icon="ChevronDown"]')).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Open MacBook Pro" })
        .querySelector('[data-icon="Laptop"]'),
    ).toBeNull();
  });

  it("distinguishes the client-local daemon from the server machine", async () => {
    hostDaemon.localDaemonHostId = "host_remote";
    hostDaemon.platform = "linux";
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    const serverCard = (
      await screen.findByRole("link", { name: "Open MacBook Pro" })
    ).closest("[data-server-card='true']") as HTMLElement;

    const localRow = screen
      .getByRole("link", { name: "Open dev-vm" })
      .closest("[data-machine-row]") as HTMLElement;

    expect(within(serverCard).getByText("Server")).toBeDefined();
    expect(within(serverCard).queryByText("this machine")).toBeNull();
    expect(within(localRow).getByText("this machine")).toBeDefined();
    expect(within(localRow).queryByText("Server")).toBeNull();
    expect(
      within(localRow).getByRole("img", { name: /^Linux · Offline/ }),
    ).toBeDefined();
    expect(screen.queryByText("Linux")).toBeNull();
  });

  it("does not infer client-local identity when no daemon is reachable", async () => {
    hostDaemon.localDaemonHostId = null;
    hostDaemon.platform = null;
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByRole("link", { name: "Open MacBook Pro" });
    expect(screen.queryByText("this machine")).toBeNull();
    expect(document.querySelector("[data-server-card='true']")).not.toBeNull();
  });

  it("does not promote a fallback host to the server card", async () => {
    hostDaemon.localDaemonHostId = null;
    vi.mocked(sdk.system.config).mockResolvedValue({
      ...systemConfig(),
      primaryHostId: null,
      primaryHostPlatform: null,
    });
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByRole("link", { name: "Open MacBook Pro" });
    expect(document.querySelector("[data-server-card='true']")).toBeNull();
    await openHostMenu("MacBook Pro");
    expect(
      screen
        .getByRole("menuitem", { name: "Remove machine" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
  });

  it("renders a lone server machine in the server card without marking it as this machine", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, sandboxHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByRole("link", { name: "Open MacBook Pro" });
    expect(document.querySelector("[data-server-card='true']")).not.toBeNull();
    expect(screen.queryByText("this machine")).toBeNull();
  });

  it("keeps the server card off a lone machine when the server machine is unknown", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue({
      ...systemConfig(),
      primaryHostId: null,
      primaryHostPlatform: null,
    });
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByRole("link", { name: "Open MacBook Pro" });
    expect(document.querySelector("[data-server-card='true']")).toBeNull();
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

    await screen.findByRole("link", { name: "Open dev-vm" });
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

  it("shows permission picker buttons and reserves a hover caret", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([
      primaryHost,
      { ...offlineHost, maxPermissionMode: "accept-edits" },
    ]);
    stubSidebarBootstrapFetch();

    renderSection();

    expect(
      await screen.findByRole("button", {
        name: "Permission limit for dev-vm: Accept Edits",
      }),
    ).toBeDefined();
    expect(
      screen.getByRole("button", {
        name: "Permission limit for MacBook Pro: Full Access",
      }),
    ).toBeDefined();
    const machineLink = screen.getByRole("link", { name: "Open dev-vm" });
    expect(machineLink.getAttribute("href")).toBe(
      "/settings/machines/host_remote",
    );
    const row = machineLink.closest("[data-machine-row]");
    expect(row?.className).toContain("px-3");
    expect(row?.className).toContain("py-2.5");
    expect(row?.className).toContain("hover:bg-state-hover");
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

    await screen.findByRole("link", { name: "Open dev-vm" });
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

    await screen.findByRole("link", { name: "Open dev-vm" });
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

  it("closes rename and remove dialogs immediately, updates optimistically, and rolls back on failure", async () => {
    let rejectRename: (error: Error) => void = () => {};

    let rejectRemove: (error: Error) => void = () => {};

    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    vi.mocked(sdk.hosts.update).mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectRename = reject;
        }),
    );
    vi.mocked(sdk.hosts.delete).mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectRemove = reject;
        }),
    );
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByRole("link", { name: "Open dev-vm" });
    await openHostMenu("dev-vm");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));

    fireEvent.change(await screen.findByLabelText("Machine name"), {
      target: { value: "build box" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Rename machine" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      await screen.findByRole("link", { name: "Open build box" }),
    ).toBeDefined();

    rejectRename(new Error("rename failed"));
    expect(
      await screen.findByRole("link", { name: "Open dev-vm" }),
    ).toBeDefined();

    await openHostMenu("dev-vm");
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /Remove machine/ }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Remove machine" }),
    );

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => {
      expect(screen.queryByRole("link", { name: "Open dev-vm" })).toBeNull();
    });

    rejectRemove(new Error("remove failed"));
    expect(
      await screen.findByRole("link", { name: "Open dev-vm" }),
    ).toBeDefined();
  });

  it("disables removal of the server machine", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByRole("link", { name: "Open MacBook Pro" });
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

  it("keeps Move server here hidden on both row buttons and menu while the serverMove experiment is off", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue({
      ...systemConfig(),
      experiments: defaultExperiments,
    });
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, deskHost]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByRole("link", { name: "Open desk" });
    expect(
      screen.queryByRole("button", { name: "Move server here" }),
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

    await screen.findByRole("link", { name: "Open desk" });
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

    fireEvent.click(
      screen.getByRole("button", { name: "Show cloud sandboxes (1)" }),
    );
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

    await screen.findByRole("link", { name: "Open dev-vm" });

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

    await screen.findByRole("link", { name: "Open dev-vm" });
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

    await screen.findByRole("link", { name: "Open desk" });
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

  it("opens the move dialog only from the row menu, not a row button", async () => {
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

    await openHostMenu("desk");
    expect(
      screen.queryByRole("button", { name: "Move server here" }),
    ).toBeNull();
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

  it("renders the server card, inline access footer, reported operating systems, and connector branches", async () => {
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
      host({ id: "host_mini", name: "Mac mini", platform: "darwin" }),
      host({
        id: "host_gpu",
        name: "3090",
        platform: "win32",
        status: "disconnected",
      }),
      host({ id: "host_linux", name: "linux-box", platform: "linux" }),
    ]);
    stubSidebarBootstrapFetch();

    renderSection();

    await screen.findByRole("link", { name: "Open Mac mini" });

    const serverCard = document.querySelector("[data-server-card='true']");
    expect(serverCard).not.toBeNull();
    expect(
      within(serverCard as HTMLElement).getByText("Devices connect through"),
    ).toBeDefined();
    expect(within(serverCard as HTMLElement).getByText("Ready")).toBeDefined();
    expect(
      within(serverCard as HTMLElement).getByText("https://alexb.omnyo.link"),
    ).toBeDefined();
    expect(
      within(serverCard as HTMLElement)
        .getByRole("link", { name: "Manage" })
        .getAttribute("href"),
    ).toBe("/settings/plugins/connect");

    expect(
      document.querySelectorAll('[data-connector-branch="solid"]').length,
    ).toBe(2);
    expect(
      document.querySelectorAll('[data-connector-branch="dashed"]').length,
    ).toBe(1);

    expect(document.querySelectorAll('[data-platform="darwin"]')).toHaveLength(
      2,
    );
    expect(document.querySelectorAll('[data-platform="win32"]')).toHaveLength(
      1,
    );
    expect(document.querySelectorAll('[data-platform="linux"]')).toHaveLength(
      1,
    );

    for (const row of document.querySelectorAll("[data-machine-row]")) {
      expect(row.querySelectorAll("[data-platform]")).toHaveLength(1);
    }
  });

  it("shows installed provider CLIs, running and waiting counts, and waiting-for-host chats", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, offlineHost]);
    vi.mocked(sdk.hosts.providerCliStatus).mockResolvedValue(
      providerCliStatusResponse(),
    );
    vi.mocked(sdk.providers.list).mockResolvedValue([
      makeProviderInfo({ id: "codex", displayName: "Codex" }),
      makeProviderInfo({ id: "claude-code", displayName: "Claude Code" }),
      makeProviderInfo({ id: "acp-antigravity", displayName: "Antigravity" }),
    ]);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);

        if (url.includes("/api/v1/team/me")) {
          return new Response(JSON.stringify({ role: "owner" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }

        return new Response(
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
                  ],
                  threads: [
                    makeThreadListEntry({
                      id: "thr_run_1",
                      environmentHostId: "host_primary",
                      status: "active",
                    }),
                    makeThreadListEntry({
                      id: "thr_run_2",
                      environmentHostId: "host_primary",
                      status: "active",
                    }),
                    makeThreadListEntry({
                      id: "thr_wait_1",
                      environmentHostId: "host_primary",
                      hasPendingInteraction: true,
                    }),
                    makeThreadListEntry({
                      id: "thr_host_wait_1",
                      environmentHostId: "host_remote",
                      runtime: {
                        displayStatus: "waiting-for-host",
                      },
                    }),
                    makeThreadListEntry({
                      id: "thr_host_wait_2",
                      environmentHostId: "host_remote",
                      runtime: {
                        displayStatus: "waiting-for-host",
                      },
                    }),
                  ],
                }),
              ],
            }),
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );

    renderSection();

    expect(
      await screen.findByRole("img", { name: "Claude Code 2.1.0" }),
    ).toBeDefined();

    const updateLink = screen.getByRole("link", {
      name: /Codex needs update/u,
    });

    expect(updateLink.getAttribute("href")).toBe("/settings/updates");
    expect(updateLink.textContent).toBe("");
    expect(
      screen.getByRole("img", { name: "Antigravity 1.0.0" }),
    ).toBeDefined();
    expect(screen.queryByText(/^(Claude Code|Antigravity|Codex)$/)).toBeNull();
    await waitFor(() => {
      for (const id of ["codex", "claude-code", "acp-antigravity"]) {
        const logo = document.querySelector(
          `[data-provider-icon="${id}"] [data-provider-logo]`,
        );

        expect(logo?.getAttribute("data-provider-logo")).toBe(
          `/api/v1/system/providers/${id}/logo`,
        );
      }
    });
    expect(
      document.querySelector('[data-provider-icon="acp-cursor"]'),
    ).toBeNull();
    expect(screen.getByText("2 running")).toBeDefined();
    expect(screen.getByText("1 waiting")).toBeDefined();
    expect(screen.getByText("2 chats waiting for this machine")).toBeDefined();
  });

  it("toggles availability on the server card and changes permission ceiling inline", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost, deskHost]);
    vi.mocked(sdk.hosts.experimental_setAvailability).mockResolvedValue({
      ...primaryHost,
      availability: "away",
    });

    const permissionRequests: { url: string; body: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);

        if (url.includes("/api/v1/team/me"))
          return Response.json({ role: "owner", userId: "local-owner" });

        if (url.includes("/api/v1/machine-access"))
          return Response.json({
            requests: [],
            grants: [],
            automatic: [],
            audit: [],
            automations: [],
          });

        if (url.includes("/permission-ceiling")) {
          permissionRequests.push({ url, body: String(init?.body ?? "") });

          return new Response(
            JSON.stringify({ ...deskHost, maxPermissionMode: "accept-edits" }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }

        return new Response(JSON.stringify(makeSidebarBootstrapResponse()), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );

    renderSection();

    const availableSwitch = await screen.findByRole("switch", {
      name: "Available for work on MacBook Pro",
    });

    expect(availableSwitch.getAttribute("aria-checked")).toBe("true");
    expect(
      screen
        .getByRole("switch", { name: "Available for work on desk" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(availableSwitch);

    await waitFor(() => {
      expect(
        vi.mocked(sdk.hosts.experimental_setAvailability),
      ).toHaveBeenCalledWith({
        hostId: "host_primary",
        availability: "away",
      });
    });

    const deskPermission = screen.getByRole("button", {
      name: "Permission limit for desk: Full Access",
    });

    fireEvent.pointerDown(deskPermission, { button: 0 });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: /Accept Edits/u }),
    );

    await waitFor(() => {
      expect(permissionRequests).toHaveLength(1);
    });
    expect(permissionRequests[0]?.url).toContain(
      "/api/v1/hosts/host_desk/permission-ceiling",
    );
    expect(JSON.parse(permissionRequests[0]?.body ?? "{}")).toEqual({
      maxPermissionMode: "accept-edits",
    });
  });

  it("shows a quiet hint with a single server machine and collapses extra offline machines", async () => {
    vi.mocked(sdk.system.config).mockResolvedValue(systemConfig());
    vi.mocked(sdk.hosts.list).mockResolvedValue([primaryHost]);
    stubSidebarBootstrapFetch();

    const { queryClient } = renderSectionWithClient();

    expect(
      await screen.findByText(/Only this machine is connected\./u),
    ).toBeDefined();
    expect(screen.queryByText("Connected machines")).toBeNull();
    expect(screen.queryByText("New chats start on")).toBeNull();

    vi.mocked(sdk.hosts.list).mockResolvedValue([
      primaryHost,
      deskHost,
      host({ id: "host_on_2", name: "studio" }),
      host({ id: "host_on_3", name: "mini" }),
      host({ id: "host_off_1", name: "off-one", status: "disconnected" }),
      host({ id: "host_off_2", name: "off-two", status: "disconnected" }),
      host({ id: "host_off_3", name: "off-three", status: "disconnected" }),
    ]);
    await queryClient.invalidateQueries();

    expect(
      await screen.findByRole("link", { name: "Open studio" }),
    ).toBeDefined();
    expect(screen.queryByRole("link", { name: "Open off-one" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Show 3 offline machines" }),
    );
    expect(screen.getByRole("link", { name: "Open off-one" })).toBeDefined();
  });
});
