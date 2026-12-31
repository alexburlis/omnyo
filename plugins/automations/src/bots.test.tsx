// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  createFakePluginHost,
  createCleanupStack,
} from "@omnyo/plugin-sdk/testing";
import {
  installTestPluginRuntime,
  loadPluginApp,
  renderSlot,
} from "@omnyo/plugin-sdk/testing/app";
import { afterEach, describe, expect, it, vi } from "vitest";
import plugin from "./server.js";
import { botsListResponseSchema, type BotsListResponse } from "./rpc-types.js";

const cleanups = createCleanupStack();

installTestPluginRuntime();

const loadedApp = await loadPluginApp(() => import("../app.js"));

afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  await cleanups.run();
});

async function setupBotsHost(options?: {
  pluginsList?: Array<{ id: string; enabled: boolean }>;
  onCallRpc?: (args: {
    pluginId: string;
    method: string;
    input: unknown;
  }) => unknown;
}) {
  const host = createFakePluginHost({ pluginId: "automations" });
  cleanups.add(() => host.harness.dispose());

  host.harness.sdk.stub("system.config", async () => ({
    primaryHostId: "host_local",
  }));

  const omegaProject = {
    id: "proj_1",
    kind: "standard" as const,
    name: "Omega",
    gitRemoteUrl: null,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    sources: [{ hostId: "host_local", path: "/tmp/omega", deletedAt: null }],
  };

  host.harness.sdk.stub("projects.get", async () => omegaProject);
  host.harness.sdk.stub("projects.list", async () => [omegaProject]);
  host.harness.sdk.stub("providers.list", async () => [
    {
      id: "codex",
      capabilities: { permissionModes: ["accept-edits", "auto", "full"] },
    },
  ]);
  host.harness.sdk.stub("plugins.list", async () => ({
    plugins: (options?.pluginsList ?? []).map((p) => ({
      id: p.id,
      enabled: p.enabled,
      name: p.id,
      version: "0.1.0",
    })),
  }));
  host.harness.sdk.stub(
    "plugins.callRpc",
    async (args: { pluginId: string; method: string; input?: unknown }) => {
      if (options?.onCallRpc) {
        return options.onCallRpc({
          pluginId: args.pluginId,
          method: args.method,
          input: args.input,
        });
      }

      throw new Error(`unexpected callRpc to ${args.pluginId}.${args.method}`);
    },
  );

  await plugin(host.api);

  return host;
}

describe("bots_list RPC", () => {
  it("merges automations, state machines, and sentry routes and maps D29 statuses", async () => {
    const host = await setupBotsHost({
      pluginsList: [
        { id: "state-machines", enabled: true },
        { id: "sentry", enabled: true },
      ],
      onCallRpc: ({ pluginId, method, input }) => {
        if (pluginId === "state-machines" && method === "sm_machine_list") {
          expect(input).toEqual({ projectId: "proj_1" });

          return {
            ok: true,
            value: [
              {
                machineId: "sm_needs",
                projectId: "proj_1",
                name: "Gatekeeper",
                latestVersionId: "v_1",
                openAttentionCount: 2,
                instances: [{ lifecycle: "paused" }],
              },
              {
                machineId: "sm_run",
                projectId: "proj_1",
                name: "Shipper",
                latestVersionId: "v_1",
                openAttentionCount: 0,
                instances: [{ lifecycle: "running" }],
              },
              {
                machineId: "sm_stop",
                projectId: "proj_1",
                name: "Drainer",
                latestVersionId: "v_1",
                openAttentionCount: 0,
                instances: [{ lifecycle: "stopping" }],
              },
              {
                machineId: "sm_watch",
                projectId: "proj_1",
                name: "Sentinel",
                latestVersionId: "v_2",
                openAttentionCount: 0,
                instances: [],
              },
              {
                machineId: "sm_paused",
                projectId: "proj_1",
                name: "Sleeper",
                latestVersionId: "v_1",
                openAttentionCount: 0,
                instances: [{ lifecycle: "paused" }],
              },
            ],
          };
        }

        if (pluginId === "sentry" && method === "status") {
          return {
            routes: [
              {
                id: "rt_err",
                name: "Prod API",
                enabled: true,
                projectId: "proj_1",
              },
              {
                id: "rt_watch",
                name: "Web UI",
                enabled: true,
                projectId: "proj_1",
              },
              {
                id: "rt_paused",
                name: "Worker",
                enabled: false,
                projectId: "proj_1",
              },
              {
                id: "rt_other",
                name: "Other project route",
                enabled: true,
                projectId: "proj_2",
              },
            ],
            syncs: [{ routeId: "rt_err", state: { error: "Token expired" } }],
          };
        }

        throw new Error(`unexpected ${pluginId}.${method}`);
      },
    });

    const db = host.api.storage.database();

    const createAndSetState = async (row: {
      name: string;
      enabled: number;
      nextRunAt: number | null;
      lastRunStatus: string | null;
      lastError: string | null;
    }) => {
      const created = (await host.harness.callRpc("automations_create", {
        projectId: "proj_1",
        name: row.name,
        enabled: row.enabled === 1,
        trigger: {
          triggerType: "schedule",
          cron: "0 9 * * *",
          timezone: "UTC",
        },
        origin: "human",
        execution: {
          mode: "agent",
          providerId: "codex",
          model: "gpt-5",
          permissionMode: "accept-edits",
          prompt: "Check health",
          environment: { type: "project-default" },
        },
      })) as { id: string };

      db.prepare(
        `UPDATE automations
         SET enabled = ?, next_run_at = ?, last_run_status = ?, last_error = ?
         WHERE id = ?`,
      ).run(
        row.enabled,
        row.nextRunAt,
        row.lastRunStatus,
        row.lastError,
        created.id,
      );

      return created.id;
    };

    const autoFailId = await createAndSetState({
      name: "Nightly check",
      enabled: 1,
      nextRunAt: null,
      lastRunStatus: "failed",
      lastError: "Exit 1",
    });

    const autoRunId = await createAndSetState({
      name: "Active sweep",
      enabled: 1,
      nextRunAt: null,
      lastRunStatus: "running",
      lastError: null,
    });

    const autoWatchId = await createAndSetState({
      name: "Hourly sync",
      enabled: 1,
      nextRunAt: Date.UTC(2026, 5, 10, 14, 30),
      lastRunStatus: "succeeded",
      lastError: null,
    });

    const autoPauseId = await createAndSetState({
      name: "Disabled job",
      enabled: 0,
      nextRunAt: null,
      lastRunStatus: "succeeded",
      lastError: null,
    });

    const response = botsListResponseSchema.parse(
      await host.harness.callRpc("bots_list", { projectId: "proj_1" }),
    );

    expect(response.sources).toEqual([
      { source: "automation", state: "ok", message: null },
      { source: "state-machine", state: "ok", message: null },
      { source: "sentry", state: "ok", message: null },
    ]);

    const byId = new Map(response.bots.map((bot) => [bot.id, bot]));
    expect(byId.get(`automation:${autoFailId}`)).toMatchObject({
      source: "automation",
      status: "needs-you",
      detail: "Exit 1",
      openPath: `/plugins/automations/automations/proj_1/${autoFailId}`,
    });
    expect(byId.get(`automation:${autoRunId}`)?.status).toBe("running");
    expect(byId.get(`automation:${autoWatchId}`)?.status).toBe("watching");
    expect(byId.get(`automation:${autoWatchId}`)?.detail).toBeTruthy();
    expect(byId.get(`automation:${autoPauseId}`)?.status).toBe("paused");

    expect(byId.get("state-machine:sm_needs")?.status).toBe("needs-you");
    expect(byId.get("state-machine:sm_run")?.status).toBe("running");
    expect(byId.get("state-machine:sm_stop")?.status).toBe("running");
    expect(byId.get("state-machine:sm_watch")?.status).toBe("watching");
    expect(byId.get("state-machine:sm_paused")?.status).toBe("paused");
    expect(byId.get("state-machine:sm_watch")?.openPath).toBe(
      "/plugins/state-machines/machines/m/sm_watch",
    );

    expect(byId.get("sentry:rt_err")).toMatchObject({
      status: "needs-you",
      detail: "Token expired",
      openPath: "/plugins/sentry/sentry",
    });
    expect(byId.get("sentry:rt_watch")?.status).toBe("watching");
    expect(byId.get("sentry:rt_paused")?.status).toBe("paused");
    expect(byId.has("sentry:rt_other")).toBe(false);
  });

  it("reports absent for uninstalled plugins and error with message for failing calls", async () => {
    const host = await setupBotsHost({
      pluginsList: [{ id: "sentry", enabled: true }],
      onCallRpc: ({ pluginId }) => {
        if (pluginId === "sentry") throw new Error("Sentry offline");

        return null;
      },
    });

    const response = botsListResponseSchema.parse(
      await host.harness.callRpc("bots_list", { projectId: null }),
    );

    expect(response.bots).toEqual([]);
    expect(response.sources).toEqual([
      { source: "automation", state: "ok", message: null },
      { source: "state-machine", state: "absent", message: null },
      { source: "sentry", state: "error", message: "Sentry offline" },
    ]);
  });

  it("reports error when state-machines returns ok: false envelope", async () => {
    const host = await setupBotsHost({
      pluginsList: [{ id: "state-machines", enabled: true }],
      onCallRpc: () => ({
        ok: false,
        error: { code: "db_locked", message: "State store busy" },
      }),
    });

    const response = botsListResponseSchema.parse(
      await host.harness.callRpc("bots_list", { projectId: null }),
    );

    expect(response.sources).toContainEqual({
      source: "state-machine",
      state: "error",
      message: "State store busy",
    });
  });
});

it.each([
  ["create-bot", "Bot"],
  ["private-ask", "SquareLock02"],
  ["starter-bug", "Bug"],
])("uses the %s action icon consistently across chat surfaces", (id, icon) => {
  const action = loadedApp.messageActions.find((item) => item.id === id);
  expect(action?.icon).toBe(icon);

  if (id !== "create-bot") {
    const panel = loadedApp.threadPanelActions.find((item) => item.id === id);
    expect(panel?.icon).toBe(icon);
  }
});

describe("Bots navPanel and BotsSidebar", () => {
  it("registers the navPanel as Bots with Bot icon and experimental_sidebar", () => {
    const panel = loadedApp.navPanels.find(
      (entry) => entry.id === "automations",
    );

    expect(panel?.title).toBe("Bots");
    expect(panel?.icon).toBe("Bot");
    expect(panel?.path).toBe("automations");
    expect(typeof panel?.experimental_sidebar).toBe("function");
  });

  it("refreshes the held run in place while the host confirms a stop", async () => {
    const Sidebar = loadedApp.navPanels.find(
      (entry) => entry.id === "automations",
    )!.experimental_sidebar!;

    const run: NonNullable<BotsListResponse["protectedRuns"]>[number] = {
      requestId: "operation",
      assignmentId: "Review",
      projectId: "proj_1",
      mode: "unattended",
      lastContact: 1000,
      state: { phase: "running" },
      route: {
        hostId: "Mac",
        environment: "/work",
        providerId: "codex",
        model: "review",
        reasoningLevel: "high",
        tools: ["read"],
        permissionMode: "accept-edits",
      },
      usage: {
        assignment: { used: 1, limit: 2 },
        workspace: { used: 2, limit: 6 },
        zone: "Europe/Berlin",
        resetAt: 10000,
        elapsedMs: 500,
        paused: false,
        reads: 1,
        children: 0,
        turns: 1,
        upkeep: 0,
      },
    };

    const pause = vi.fn(async () => {
      run.state = { phase: "stopping" };
      run.usage.paused = true;

      return null;
    });

    renderSlot(
      { component: Sidebar },
      { subPath: "", onNavigate: vi.fn() },
      {
        projectScope: { projectId: "proj_1" },
        sidebarThreads: { projects: [], threads: [], sections: [] },
        rpc: {
          bots_list: async () =>
            botsListResponseSchema.parse({
              sources: [],
              bots: [],
              protectedRuns: [run],
            }),
          bots_pause: pause,
        },
      },
    );

    const button = await screen.findByRole("button", {
      name: /Pause and request stop for Review/,
    });

    expect(screen.queryByText(/No bots in/)).toBeNull();
    fireEvent.click(button);
    await screen.findByText(/Waiting for stop confirmation/);
    expect(pause).toHaveBeenCalledOnce();
    expect(screen.getAllByRole("meter")).toHaveLength(2);
    run.state = { phase: "terminal", outcome: "stopped" };
    window.dispatchEvent(new Event("focus"));
    await screen.findByText(/Stop confirmed/);
    expect(screen.getAllByRole("meter")).toHaveLength(2);
    expect(screen.queryByText(/Waiting for stop confirmation/)).toBeNull();
  });

  it("renders sections, red source errors, empty state, and click modifiers", async () => {
    const panel = loadedApp.navPanels.find(
      (entry) => entry.id === "automations",
    )!;

    const Sidebar = panel.experimental_sidebar!;

    const sample: BotsListResponse = {
      bots: [
        {
          id: "automation:a1",
          source: "automation",
          name: "Daily report",
          status: "watching",
          detail: "Next 9:00 AM",
          openPath: "/plugins/automations/automations/proj_1/a1",
        },
        {
          id: "state-machine:sm1",
          source: "state-machine",
          name: "Release train",
          status: "running",
          detail: null,
          openPath: "/plugins/state-machines/machines/m/sm1",
        },
        {
          id: "sentry:rt1",
          source: "sentry",
          name: "Checkout API",
          status: "needs-you",
          detail: "401 Unauthorized",
          openPath: "/plugins/sentry/sentry",
        },
      ],
      sources: [
        { source: "automation", state: "ok", message: null },
        { source: "state-machine", state: "ok", message: null },
        { source: "sentry", state: "error", message: "Sentry sync failed" },
      ],
    };

    const botsRpc = vi.fn(async () => sample);
    const onNavigate = vi.fn();

    const harness = renderSlot(
      { component: Sidebar },
      { subPath: "", onNavigate },
      {
        projectScope: { projectId: "proj_1" },
        sidebarThreads: {
          projects: [
            {
              id: "proj_1",
              name: "Alpha",
              isPersonal: false,
              href: "/projects/proj_1",
              settingsHref: "/settings/projects/proj_1",
            },
          ],
          threads: [],
          sections: [],
        },
        rpc: { bots_list: botsRpc },
      },
    );

    expect(await screen.findByText("Needs you")).toBeTruthy();
    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.getByText("Watching")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe("Sentry sync failed");
    expect(screen.getByLabelText("Scheduled automation")).toBeTruthy();
    expect(screen.getByLabelText("State machine")).toBeTruthy();
    expect(screen.getByLabelText("Sentry route")).toBeTruthy();

    fireEvent.click(screen.getByText("Daily report"));
    fireEvent.click(screen.getByText("Release train"), { altKey: true });
    fireEvent.click(screen.getByText("Checkout API"), { metaKey: true });

    expect(harness.navigateCalls).toEqual([
      {
        method: "experimental_navigateToPath",
        path: "/plugins/automations/automations/proj_1/a1",
        options: { open: "here" },
      },
      {
        method: "experimental_navigateToPath",
        path: "/plugins/state-machines/machines/m/sm1",
        options: { open: "here" },
      },
      {
        method: "experimental_navigateToPath",
        path: "/plugins/sentry/sentry",
        options: { open: "beside" },
      },
    ]);
    expect(onNavigate).toHaveBeenCalledTimes(3);

    cleanup();

    const emptyRpc = vi.fn(async (): Promise<BotsListResponse> => ({
      bots: [],
      sources: [
        { source: "automation", state: "ok", message: null },
        { source: "state-machine", state: "absent", message: null },
        { source: "sentry", state: "absent", message: null },
      ],
    }));

    renderSlot(
      { component: Sidebar },
      { subPath: "", onNavigate: vi.fn() },
      {
        projectScope: { projectId: "proj_1" },
        sidebarThreads: {
          projects: [
            {
              id: "proj_1",
              name: "Alpha",
              isPersonal: false,
              href: "/projects/proj_1",
              settingsHref: "/settings/projects/proj_1",
            },
          ],
          threads: [],
          sections: [],
        },
        rpc: { bots_list: emptyRpc },
      },
    );

    await waitFor(() =>
      expect(screen.getByText("No bots in Alpha yet.")).toBeTruthy(),
    );

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(emptyRpc).toHaveBeenCalledTimes(2);
  });
});
