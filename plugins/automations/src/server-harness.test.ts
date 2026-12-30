import { z } from "zod";
import {
  mkdir,
  readFile,
  readdir,
  realpath,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import { experimental_createHostEntryHarness } from "@omnyo/plugin-sdk/testing/host";
import {
  scriptApprovalContract,
  type Approval,
} from "./script-approval-contract.js";
import { automationScriptHostContract } from "./script-host-contract.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createCleanupStack,
  createFakePluginHost,
  createTempDirTracker,
  makeHostResponse,
  makeThreadResponse,
  makeTurnFailedEvent,
  PluginContextStaleError,
  type FakePluginHost,
} from "@omnyo/plugin-sdk/testing";
import plugin from "./server.js";
import { conditionRpc, eventRpc, sourceRpc } from "./bot-event-contract.js";
import { suggestionContract } from "./bot-suggestion-contract.js";
import { botAccessContract } from "./bot-access-contract.js";
import { profileContract } from "./bot-profile-contract.js";
import { botHomeContract } from "./bot-home-contract.js";
import { openSeoRpcContract } from "./openseo-contract.js";
import { profileRpcContract } from "./profile-contract.js";
import { recipeContract } from "./recipe-rpc.js";
import { workflowRpcContract } from "./workflow-contract.js";
import { AutomationEnvStore } from "./env-secrets.js";
import { createAutomationService } from "./service.js";
import {
  automationListResponseSchema,
  automationsOverviewResponseSchema,
  automationDetailResponseSchema,
  automationResponseSchema,
  automationRunListResponseSchema,
  automationRunRpcResponseSchema,
  type AutomationRunResponse,
} from "./rpc-types.js";

const cleanups = createCleanupStack();

const tempDirs = createTempDirTracker("omnyo-auto-harness-");

afterEach(async () => {
  await cleanups.run();
  tempDirs.cleanup();
});

function storedExecution(host: FakePluginHost, automationId: string): unknown {
  const row = host.api.storage
    .database()
    .prepare("SELECT execution FROM automations WHERE id = ?")
    .get(automationId) as { execution: string };

  return JSON.parse(row.execution);
}

function observeCompletedRun(host: FakePluginHost, automationId: string) {
  const { harness } = host;
  const publish = host.api.realtime.publish.bind(host.api.realtime);
  const publishSpy = vi.spyOn(host.api.realtime, "publish");

  const completedRun = new Promise<AutomationRunResponse>((resolve, reject) => {
    publishSpy.mockImplementation((...args) => {
      publish(...args);
      void harness
        .callRpc("automations_runs", {
          projectId: PROJECT_ID,
          automationId,
        })
        .then((result) => {
          const { runs } = automationRunListResponseSchema.parse(result);

          if (runs[0] !== undefined && runs[0].status !== "running") {
            resolve(runs[0]);
          }
        })
        .catch(reject);
    });
  });

  return { completedRun, stop: () => publishSpy.mockRestore() };
}

function storedScriptPathPattern(automationId: string): RegExp {
  const suffix = join(sep, "scripts", automationId, "script.sh");

  return new RegExp(`${suffix.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")}$`);
}

const PROJECT_ID = "proj_test";

const MISSING_PROJECT_ID = "proj_missing";

const DELETED_PROJECT_ID = "proj_deleted";

const THREAD_ID = "thr_target";

const SECTION_ID = "sec_reviews";

const rpcMethods = [
  "bot_maintenance_check",
  "botDiscovery",
  "botUpkeep",
  ...Object.keys(suggestionContract),
  "bot_schedule_list",
  "bot_schedule_preview",
  "bot_schedule_confirm",
  "bot_schedule_control",
  "bot_workflow_verify",
  "bot_workflow_text",
  "automations_overview",
  "automations_list",
  "automations_threadSchedules",
  "automations_get",
  "automation_script_machine",
  ...Object.keys(scriptApprovalContract),
  "automations_create",
  "automations_update",
  "automations_delete",
  "automations_pause",
  "automations_resume",
  "automations_run",
  "automations_runs",
  "bots_list",
  "bots_pause",
  ...Object.keys(botAccessContract),
  ...Object.keys(conditionRpc),
  ...Object.keys(eventRpc),
  ...Object.keys(sourceRpc),
  ...Object.keys(profileContract),
  ...Object.keys(botHomeContract),
  ...Object.keys({ ...workflowRpcContract, ...profileRpcContract }),
  ...Object.keys(recipeContract),
  ...Object.keys(openSeoRpcContract),
].sort();

function project(projectId = PROJECT_ID) {
  return {
    id: projectId,
    kind: "standard" as const,
    name: "Test Project",
    gitRemoteUrl: null,
    createdAt: 1,
    updatedAt: 1,
    deletedAt: null,
    sources: [
      {
        id: `psrc_${projectId}`,
        projectId,
        type: "local_path" as const,
        hostId: "host_fake",
        path: "/test/project",
        isDefault: true,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
}

async function bootAutomationsPlugin(
  declaredPermissionModes: Array<"accept-edits" | "auto" | "full"> = [
    "accept-edits",
    "auto",
    "full",
  ],
  routedPermissionModes?: Array<"accept-edits" | "auto" | "full">,
  loopbackBaseUrl?: string,
): Promise<FakePluginHost> {
  const host = createFakePluginHost({
    pluginId: "automations",
    loopbackBaseUrl,
    sdk: {
      system: { config: async () => ({ primaryHostId: "host_fake" }) },
      experimental_inbox: {
        waits: async () => ({ waits: [] }),
        registerWait: async () => ({ wait: { id: "wait_target" } }),
      },
      projects: {
        async get({ projectId }) {
          if (projectId === PROJECT_ID) return project(projectId);
          throw new Error("Project not found");
        },
        async list() {
          return [project()];
        },
      },
      threadSections: {
        async list() {
          return [
            {
              id: SECTION_ID,
              name: "Reviews",
              createdAt: 1,
              updatedAt: 1,
            },
          ];
        },
      },
      hosts: {
        async list() {
          return [{ id: "host_test", status: "connected" }];
        },
      },
      providers: {
        async list(routing) {
          const permissionModes =
            routing?.environmentId === "env_routed" &&
            routedPermissionModes !== undefined
              ? routedPermissionModes
              : declaredPermissionModes;

          return [
            { id: "codex", capabilities: { permissionModes } },
            {
              id: "claude",
              capabilities: { permissionModes: ["auto", "full"] },
            },
          ] as never;
        },
      },
      threads: {
        async get({ threadId }) {
          return {
            ...makeThreadResponse({
              id: threadId,
              projectId: PROJECT_ID,
              environmentId: "env_here",
              providerId: "codex",
            }),
            id: threadId,
            archivedAt: null,
            deletedAt: null,
            sectionId: threadId === THREAD_ID ? SECTION_ID : null,
            status: "idle",
          };
        },
        async send() {
          return { ok: true };
        },
        async spawn() {
          return {
            id: "thr_spawned",
            archivedAt: null,
            deletedAt: null,
            status: "idle",
          };
        },
        events: {
          async list() {
            return [];
          },
        },
      },
    },
  });

  cleanups.add(() => host.harness.dispose());
  await plugin(host.api);

  return host;
}

function agentExecution(targetThreadId?: string) {
  return {
    mode: "agent",
    prompt: "summarize the inbox",
    providerId: "codex",
    model: "gpt-5",
    permissionMode: "accept-edits",
    environment: { type: "project-default" },
    ...(targetThreadId ? { targetThreadId } : {}),
  };
}

function oneShotTrigger() {
  return { triggerType: "once", runAt: Date.now() + 60_000 };
}

async function createAgentAutomation(
  harness: FakePluginHost["harness"],
  options: {
    name?: string;
    trigger?:
      | ReturnType<typeof oneShotTrigger>
      | { triggerType: "schedule"; cron: string; timezone: string };
    targetThreadId?: string;
  } = {},
) {
  return await harness.callRpcParsed(
    "automations_create",
    {
      projectId: PROJECT_ID,
      name: options.name ?? "Agent automation",
      enabled: true,
      trigger: options.trigger ?? oneShotTrigger(),
      execution: agentExecution(options.targetThreadId),
      origin: "human",
    },
    { schema: automationDetailResponseSchema },
  );
}

function signalKinds(host: FakePluginHost) {
  return host.harness.realtimeSignals
    .filter((signal) => signal.channel === "automations")
    .map((signal) => signal.payload)
    .filter(
      (payload): payload is { projectId: string; kind: string } =>
        typeof payload === "object" &&
        payload !== null &&
        "projectId" in payload &&
        "kind" in payload,
    )
    .map((payload) => payload.kind);
}

describe("automations server plugin harness", () => {
  it("keeps ordinary CLI workflow installs independent of owner-only profiles", async () => {
    const host = await bootAutomationsPlugin();

    try {
      const payload = {
        schemaVersion: 1,
        revision: 1,
        title: "CLI test",
        description: "Plain workflow",
        skills: [],
        inputs: [],
        trigger: { kind: "manual" },
        flow: { kind: "script-requirement", description: "Supply locally" },
      };

      const review = await host.harness.runCli([
        "workflow",
        "inspect",
        "--text",
        JSON.stringify(payload),
        "--json",
      ]);

      expect(review.exitCode).toBe(0);
      const { reviewId, packageDigest } = JSON.parse(review.stdout ?? "");

      const saved = await host.harness.runCli([
        "workflow",
        "import",
        "--project",
        PROJECT_ID,
        "--review",
        reviewId,
        "--digest",
        packageDigest,
        "--request",
        "plain",
        "--json",
      ]);

      expect(saved.exitCode).toBe(0);
      expect(JSON.parse(saved.stdout ?? "")).toMatchObject({
        projectId: PROJECT_ID,
        automationId: null,
        package: payload,
      });
      expect(
        host.api.storage
          .database()
          .prepare("SELECT * FROM profile_import_revisions")
          .all(),
      ).toEqual([]);
    } finally {
      await host.harness.dispose();
    }
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("boots through server.ts and registers rpc, cli, thread events, and sweep service", async () => {
    const { harness } = await bootAutomationsPlugin();

    expect([...harness.registrations.rpcMethods].sort()).toEqual(rpcMethods);
    expect(harness.registrations.cli?.name).toBe("automation");
    expect(
      harness.registrations.services.map((service) => service.name),
    ).toEqual(["bot-event-sweep", "automation-sweep"]);
    expect(harness.registrations.threadEventHandlers).toMatchObject({
      "thread.idle": 1,
      "thread.failed": 1,
      "thread.deleted": 1,
      "turn.failed": 1,
    });

    await harness.dispose();
  });

  it("restricts saved OpenSEO evidence to an authorized copy and freezes only approved rows", async () => {
    const host = await bootAutomationsPlugin();
    const { harness } = host;
    const key = "oseo_fixture_only_workspace";
    const requests: Array<{ name: string; arguments: unknown }> = [];
    let rejectKey = false;
    let oversized = false;
    let providerError = false;

    const fetchOpenSeo = vi.fn(async (url: string, request: RequestInit) => {
      expect(url).toBe("https://app.openseo.so/mcp");
      expect(request.redirect).toBe("error");
      expect(new Headers(request.headers).get("authorization")).toBe(
        `Bearer ${key}`,
      );

      if (rejectKey) return new Response(null, { status: 401 });

      if (providerError)
        return new Response(`Provider echoed ${key}`, { status: 500 });
      const message = JSON.parse(String(request.body));

      if (message.method === "notifications/initialized")
        return new Response(null, { status: 202 });

      if (message.method === "initialize") {
        return Response.json({
          jsonrpc: "2.0",
          id: message.id,
          result: { protocolVersion: "2025-06-18" },
        });
      }

      expect(message.method).toBe("tools/call");
      const { name, arguments: args } = message.params;
      requests.push({ name, arguments: args });

      if (oversized)
        return new Response("x".repeat(600_000), {
          headers: { "content-type": "application/json" },
        });

      const structuredContent =
        name === "list_projects"
          ? {
              projects: [
                {
                  id: "provider-project",
                  name: "Mosslight",
                  domain: "example.org",
                },
                {
                  id: "other-project",
                  name: "Another site",
                  domain: "example.net",
                },
              ],
            }
          : {
              rows: [
                {
                  id: "row-1",
                  keyword: "neighborhood seed swap",
                  intent: "informational",
                  searchVolume: null,
                },
                {
                  id: "row-2",
                  keyword: "seed packets",
                  intent: null,
                  searchVolume: 17,
                },
              ],
            };

      return Response.json({
        jsonrpc: "2.0",
        id: message.id,
        result: { structuredContent },
      });
    });

    vi.stubGlobal("fetch", fetchOpenSeo);
    let admitted: unknown;
    harness.sdk.stub("plugins.callRpc", async ({ method, input }) => {
      if (method === "sm_workflow_import")
        return { graphId: "graph_weekly", graphVersion: 1 };

      if (method === "sm_workflow_preflight") return { available: true };

      if (method === "sm_workflow_lookup") return { run: null };

      if (method === "sm_workflow_admit") {
        admitted = input;

        return {
          runId: "graph_run",
          graphId: "graph_weekly",
          graphVersion: 1,
          bindingRevision: 1,
          executionDigest: z
            .object({ executionDigest: z.string() })
            .parse(input).executionDigest,
          status: "ready",
          error: null,
        };
      }

      if (method === "sm_workflow_execute")
        return {
          runId: "graph_run",
          graphId: "graph_weekly",
          graphVersion: 1,
          bindingRevision: 1,
          executionDigest: z
            .object({ executionDigest: z.string() })
            .parse(input).executionDigest,
          status: "complete",
          error: null,
        };
      throw new Error("Unexpected RPC: " + method);
    });

    try {
      const packageReview = await harness.callRpc("workflow_inspect", {
        kind: "template",
        template: "weekly-content-feed",
      });

      const review = z
        .object({
          reviewId: z.string(),
          packageDigest: z.string(),
          executionDigest: z.string(),
        })
        .parse(packageReview);

      async function install(requestId: string) {
        const copy = await harness.callRpc("workflow_install", {
          projectId: PROJECT_ID,
          reviewId: review.reviewId,
          packageDigest: review.packageDigest,
          requestId,
        });

        return {
          projectId: PROJECT_ID,
          importId: z.object({ importId: z.string() }).parse(copy).importId,
        };
      }

      const target = await install("recipient");
      const other = await install("other");
      const site = { ...target, site: "example.org" };
      const selected = { ...site, openSeoProjectId: "provider-project" };
      await expect(
        harness.callRpc("workflow_openseo_status", target),
      ).resolves.toMatchObject({ kind: "disconnected", keyConfigured: false });
      await harness.setSettings({ openSeoWorkspaceApiKey: key });

      await expect(
        harness.callRpc("workflow_openseo_projects", site, {
          experimental_caller: { kind: "plugin", pluginId: "state-machines" },
        }),
      ).rejects.toThrow("workflow setup client");

      const fromChat = await harness.runCli(
        [
          "workflow",
          "openseo-projects",
          target.importId,
          "--project",
          PROJECT_ID,
          "--site",
          "example.org",
        ],
        { threadId: "thr_test" },
      );

      expect(fromChat.exitCode).toBe(1);
      expect(fetchOpenSeo).not.toHaveBeenCalled();

      await expect(
        harness.callRpc("workflow_openseo_projects", site),
      ).resolves.toEqual({
        kind: "ready",
        projects: [
          { id: "provider-project", name: "Mosslight", site: "example.org" },
        ],
      });
      await expect(
        harness.callRpc("workflow_openseo_connect", {
          ...selected,
          openSeoProjectId: "other-project",
        }),
      ).resolves.toEqual({ kind: "failed" });
      await expect(
        harness.callRpc("workflow_openseo_keywords", selected),
      ).resolves.toEqual({ kind: "disconnected" });
      await expect(
        harness.callRpc("workflow_openseo_connect", selected),
      ).resolves.toEqual({ kind: "connected" });
      providerError = true;

      const failedRead = await harness.callRpc(
        "workflow_openseo_keywords",
        selected,
      );

      expect(failedRead).toEqual({ kind: "failed" });

      const statusResult = await harness.runCli([
        "workflow",
        "openseo-status",
        target.importId,
        "--project",
        PROJECT_ID,
      ]);

      expect(statusResult.exitCode).toBe(0);
      expect(statusResult.stdout).toContain('"keyConfigured": true');
      expect(
        JSON.stringify([failedRead, statusResult, harness.logEntries]),
      ).not.toContain(key);
      providerError = false;
      oversized = true;
      await expect(
        harness.callRpc("workflow_openseo_keywords", selected),
      ).resolves.toEqual({ kind: "failed" });
      oversized = false;

      const importResult = z
        .object({ readId: z.string(), retrievedAt: z.string() })
        .parse(await harness.callRpc("workflow_openseo_keywords", selected));

      expect(
        requests.filter(({ name }) => name === "list_saved_keywords"),
      ).toEqual([
        {
          name: "list_saved_keywords",
          arguments: { projectId: "provider-project", limit: 50 },
        },
      ]);

      const input = {
        expectedRevision: 0,
        bindings: {
          hostId: "host_test",
          providerId: "codex",
          model: "test",
          inputs: {
            startup: "Juniper Studio",
            audience: "Gardeners",
            "product-facts": "A recipient-approved product fact.",
          },
          source: {
            kind: "openseo",
            readId: importResult.readId,
            keywordIds: ["row-1"],
          },
        },
      };

      await expect(
        harness.callRpc("workflow_bind", { ...other, ...input }),
      ).rejects.toThrow("Read saved OpenSEO keywords again");
      await expect(
        harness.callRpc("workflow_bind", {
          ...target,
          ...input,
          bindings: {
            ...input.bindings,
            source: { ...input.bindings.source, keywordIds: ["other-row"] },
          },
        }),
      ).rejects.toThrow("only keywords from this OpenSEO read");

      const bound = await harness.callRpc("workflow_bind", {
        ...target,
        ...input,
      });

      const snapshot = {
        kind: "openseo",
        site: "example.org",
        retrievedAt: importResult.retrievedAt,
        keywords: [
          {
            id: "row-1",
            keyword: "neighborhood seed swap",
            intent: "informational",
            volume: null,
          },
        ],
      };

      expect(bound).toMatchObject({ source: snapshot, scheduleEnabled: false });
      expect(JSON.stringify(bound)).not.toContain(importResult.readId);
      await expect(
        harness.callRpc("workflow_bind", { ...target, ...input }),
      ).rejects.toThrow("changed");
      rejectKey = true;
      await expect(
        harness.callRpc("workflow_openseo_keywords", selected),
      ).resolves.toEqual({ kind: "expired" });
      await harness.setSettings({ openSeoWorkspaceApiKey: null });
      await harness.setSettings({ openSeoWorkspaceApiKey: key });
      await expect(
        harness.callRpc("workflow_openseo_status", target),
      ).resolves.toMatchObject({ kind: "expired" });
      await harness.callRpc("workflow_openseo_disconnect", target);
      const calls = fetchOpenSeo.mock.calls.length;

      await expect(
        harness.callRpc("workflow_preview", target),
      ).resolves.toMatchObject({ copy: { source: snapshot } });
      await harness.callRpc("workflow_confirm", {
        ...target,
        expectedRevision: 1,
        executionDigest: review.executionDigest,
      });
      await harness.callRpc("workflow_run", {
        ...target,
        requestId: "first-run",
      });

      const graphCall = z
        .object({
          assets: z.object({ inputs: z.record(z.string(), z.unknown()) }),
        })
        .parse(admitted);

      expect(graphCall.assets.inputs["product-facts"]).toBe(
        "A recipient-approved product fact.",
      );
      expect(
        JSON.parse(String(graphCall.assets.inputs.openSeoEvidence)),
      ).toMatchObject({
        site: "example.org",
        retrievedAt: importResult.retrievedAt,
        keywords: [
          {
            keyword: "neighborhood seed swap",
            intent: "informational",
            volume: null,
          },
        ],
      });
      expect(JSON.stringify(admitted)).not.toMatch(
        /row-1|provider-project|oseo_fixture/,
      );
      expect(fetchOpenSeo).toHaveBeenCalledTimes(calls);
      const exported = await harness.callRpc("workflow_export", target);
      expect(exported).toMatchObject({ packageDigest: review.packageDigest });
      expect(JSON.stringify(exported)).not.toMatch(
        /row-1|provider-project|oseo_fixture|example[.]org/,
      );
    } finally {
      vi.unstubAllGlobals();
      await harness.dispose();
    }
  });

  function trackChatWaits(harness: FakePluginHost["harness"]) {
    const waits = new Map<
      string,
      {
        id: string;
        key: string;
        threadId: string;
        deadline: number;
        forText: string;
      }
    >();

    let serial = 0;
    const beforeRegister = vi.fn(() => Promise.resolve());
    const send = vi.fn(async () => ({ ok: true }));
    harness.sdk.stub("threads.send", send);
    harness.sdk.stub(
      "experimental_inbox.waits",
      async ({ threadId }: { threadId: string }) => ({
        waits: [...waits.values()]
          .filter((item) => item.threadId === threadId)
          .map((item) => ({
            ...item,
            kind: "event",
            status: "live",
            createdBy: "agent",
            ownerAccepted: false,
            conditions: [
              { key: `event:${item.key}`, kind: "event", met: false },
            ],
          })),
      }),
    );
    harness.sdk.stub(
      "experimental_inbox.cancelWait",
      async ({ waitId }: { waitId: string }) => {
        waits.delete(waitId);

        return { proposed: false };
      },
    );
    harness.sdk.stub(
      "experimental_inbox.registerWait",
      async ({
        threadId,
        wait,
      }: {
        threadId: string;
        wait: { key: string; events: string[]; for: string; by: number };
      }) => {
        await beforeRegister();

        const row = {
          id: `wait_${++serial}`,
          key: wait.key,
          threadId,
          deadline: wait.by,
          forText: wait.for,
        };

        if (wait.events.length === 1 && wait.events[0] === wait.key)
          waits.set(row.id, row);

        return { wait: row };
      },
    );

    return { waits, send, beforeRegister };
  }

  const daily = {
    triggerType: "schedule",
    cron: "0 9 * * *",
    timezone: "UTC",
  } as const;

  const scheduleCheck = (
    harness: FakePluginHost["harness"],
    flags: string[] = [],
    hours = 2,
  ) =>
    harness.runCli(
      [
        "create",
        "--project",
        PROJECT_ID,
        "--name",
        "Check " + hours,
        "--in",
        hours + "h",
        "--prompt",
        "Check progress",
        "--provider",
        "codex",
        "--model",
        "gpt-5",
        ...flags,
        "--json",
      ],
      { threadId: THREAD_ID },
    );

  it("delivers twelve scheduled checks to the creator without spawning any chats", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const { harness } = await bootAutomationsPlugin();
    const { send, waits } = trackChatWaits(harness);
    const checks = [];

    for (let hour = 2; hour <= 24; hour += 2) {
      const result = await scheduleCheck(
        harness,
        hour === 2 ? [] : ["--environment", "env_here"],
        hour,
      );

      expect(result.exitCode, result.stderr).toBe(0);

      const check = automationDetailResponseSchema.parse(
        JSON.parse(result.stdout ?? ""),
      );

      expect(check.execution).toMatchObject({ targetThreadId: THREAD_ID });
      checks.push(check);
    }

    expect(waits.size).toBe(12);

    for (const [index, check] of checks.entries()) {
      vi.setSystemTime(check.nextRunAt!);
      const sweep = harness.runService("automation-sweep");

      try {
        await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(index + 1));
        expect(send).toHaveBeenLastCalledWith(
          expect.objectContaining({ threadId: THREAD_ID }),
        );
        await harness.emitThreadEvent("thread.idle", {
          thread: makeThreadResponse({ id: THREAD_ID }),
          lastAssistantText: "Checked",
        });
        await vi.waitFor(() => expect(waits.size).toBe(11 - index));
      } finally {
        sweep.controller.abort();
        await sweep.done;
      }
    }

    expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(0);
  });

  it("applies the chat default at RPC creation and fails closed on missing context", async () => {
    const { harness } = await bootAutomationsPlugin();

    const request = {
      projectId: PROJECT_ID,
      name: "Monitor",
      origin: "agent",
      trigger: daily,
      execution: agentExecution(),
    };

    await expect(
      harness.callRpc("automations_create", request),
    ).rejects.toThrow("--target-thread");
    const fromChat = { ...request, createdByThreadId: THREAD_ID };

    const created = await harness.callRpcParsed(
      "automations_create",
      fromChat,
      { schema: automationDetailResponseSchema },
    );

    expect(created.execution).toMatchObject({ targetThreadId: THREAD_ID });
    await expect(
      harness.callRpc("automations_create", {
        ...fromChat,
        execution: agentExecution(THREAD_ID),
        newChatPerRun: true,
      }),
    ).rejects.toThrow("--new-chat-per-run");

    const fresh = await harness.callRpcParsed(
      "automations_create",
      { ...fromChat, newChatPerRun: true },
      { schema: automationDetailResponseSchema },
    );

    expect(fresh.execution).not.toHaveProperty("targetThreadId");
    await harness.callRpc("automations_run", {
      projectId: PROJECT_ID,
      automationId: fresh.id,
    });
    await vi.waitFor(() =>
      expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(1),
    );
    expect(harness.sdk.callsTo("threads.send")).toHaveLength(0);
  });

  it("requires explicit spawning and retains the target through full replacements", async () => {
    const { harness } = await bootAutomationsPlugin();

    for (const flags of [
      ["--environment", "env_other"],
      ["--new-environment", "worktree"],
      ["--new-chat-per-run", "--target-thread", THREAD_ID],
    ]) {
      const result = await scheduleCheck(harness, flags);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("--new-chat-per-run");
    }

    const result = await scheduleCheck(harness, [
      "--target-thread",
      "thr_monitor",
    ]);

    const created = automationDetailResponseSchema.parse(
      JSON.parse(result.stdout ?? ""),
    );

    const update = (...args: string[]) =>
      harness.runCli(
        ["update", created.id, "--project", PROJECT_ID, ...args, "--json"],
        { threadId: THREAD_ID },
      );

    expect((await update("--environment", "env_other")).exitCode).toBe(1);

    const replaced = await update(
      "--prompt",
      "Updated",
      "--provider",
      "codex",
      "--model",
      "gpt-5",
    );

    expect(JSON.parse(replaced.stdout ?? "").execution.targetThreadId).toBe(
      "thr_monitor",
    );
    const fresh = await update("--new-chat-per-run");
    expect(fresh.exitCode, fresh.stderr).toBe(0);
    expect(JSON.parse(fresh.stdout ?? "").execution).not.toHaveProperty(
      "targetThreadId",
    );
  });

  it("owns a recurring target before its first run and follows its schedule through edits, retarget, pause, resume and deletion", async () => {
    const { harness } = await bootAutomationsPlugin();
    const { waits, send } = trackChatWaits(harness);

    const unrelated = {
      id: "deploy",
      key: "deploy",
      threadId: THREAD_ID,
      deadline: 0,
      forText: "Deploy",
    };

    waits.set(unrelated.id, unrelated);

    const automation = await createAgentAutomation(harness, {
      name: "Morning triage",
      trigger: daily,
      targetThreadId: THREAD_ID,
    });

    const target = { projectId: PROJECT_ID, automationId: automation.id };
    const key = `automation-run:${automation.id}`;
    expect([...waits.values()]).toEqual([
      unrelated,
      expect.objectContaining({
        key,
        threadId: THREAD_ID,
        deadline: (automation.nextRunAt ?? 0) + 3_600_000,
        forText: expect.stringContaining("Morning triage"),
      }),
    ]);
    expect(
      await harness.callRpc("automations_threadSchedules", {
        threadId: THREAD_ID,
      }),
    ).toMatchObject([
      { id: automation.id, runCount: 0, nextRunAt: automation.nextRunAt },
    ]);

    const revised = await harness.callRpcParsed(
      "automations_update",
      {
        ...target,
        name: "Lunch triage",
        trigger: { ...daily, cron: "0 12 * * *" },
      },
      { schema: automationDetailResponseSchema },
    );

    const expected = {
      key,
      deadline: (revised.nextRunAt ?? 0) + 3_600_000,
      forText: expect.stringContaining("Lunch triage"),
    };

    expect([...waits.values()]).toEqual([
      unrelated,
      expect.objectContaining({ ...expected, threadId: THREAD_ID }),
    ]);
    const threadId = "thr_other";
    await harness.callRpc("automations_update", {
      ...target,
      agent: { target: { type: "target-thread", threadId } },
    });
    expect([...waits.values()]).toEqual([
      unrelated,
      expect.objectContaining({ ...expected, threadId }),
    ]);
    await harness.callRpc("automations_pause", target);
    expect([...waits.values()]).toEqual([unrelated]);
    await harness.callRpc("automations_resume", target);
    expect([...waits.values()]).toEqual([
      unrelated,
      expect.objectContaining({ ...expected, threadId }),
    ]);
    await harness.callRpc("automations_delete", target);
    expect([...waits.values()]).toEqual([unrelated]);
    expect(send).not.toHaveBeenCalled();
  });

  it("recovers a missing first wait at startup, preserves it on a manual run and advances it once on scheduled dispatch", async () => {
    const { harness } = await bootAutomationsPlugin();
    const { waits, send } = trackChatWaits(harness);

    const automation = await createAgentAutomation(harness, {
      name: "Morning triage",
      trigger: daily,
      targetThreadId: THREAD_ID,
    });

    const target = { projectId: PROJECT_ID, automationId: automation.id };
    waits.clear();
    const service = harness.runService("automation-sweep");

    try {
      await vi.waitFor(() => expect(waits.size).toBe(1));
      expect(send).not.toHaveBeenCalled();
    } finally {
      service.controller.abort();
      await service.done;
    }

    const original = [...waits.values()];
    await harness.callRpc("automations_run", target);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await harness.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: THREAD_ID, projectId: PROJECT_ID }),
      lastAssistantText: null,
    });
    expect([...waits.values()]).toEqual(original);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(automation.nextRunAt!);
    const scheduled = harness.runService("automation-sweep");

    try {
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
      await vi.waitFor(() =>
        expect([...waits.values()]).toEqual([
          expect.objectContaining({
            threadId: THREAD_ID,
            key: `automation-run:${automation.id}`,
            deadline: automation.nextRunAt! + 25 * 3_600_000,
          }),
        ]),
      );
    } finally {
      scheduled.controller.abort();
      await scheduled.done;
    }

    await harness.callRpc("automations_update", {
      ...target,
      agent: { target: { type: "target-thread", threadId: "thr_next" } },
    });
    expect(
      await harness.callRpc("automations_threadSchedules", {
        threadId: THREAD_ID,
      }),
    ).toEqual([]);
    expect([...waits.values()]).toMatchObject([{ threadId: "thr_next" }]);
  });

  it("ends a directed one-shot wait on dispatch without touching the recurring wait in that chat", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const { harness } = await bootAutomationsPlugin();
    const { waits, send } = trackChatWaits(harness);
    await createAgentAutomation(harness, {
      targetThreadId: THREAD_ID,
      trigger: daily,
    });
    const recurring = [...waits.values()];

    const once = await createAgentAutomation(harness, {
      targetThreadId: THREAD_ID,
    });

    expect([...waits.values()]).toEqual([
      ...recurring,
      expect.objectContaining({
        key: `automation-run:${once.id}`,
        forText: "Agent automation runs once",
      }),
    ]);

    vi.setSystemTime(once.nextRunAt!);
    const service = harness.runService("automation-sweep");

    try {
      await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect([...waits.values()]).toEqual(recurring));
    } finally {
      service.controller.abort();
      await service.done;
    }
  });

  it("does not revive a stale wait when the schedule is paused during registration", async () => {
    const { harness } = await bootAutomationsPlugin();
    const { waits, beforeRegister } = trackChatWaits(harness);

    const automation = await createAgentAutomation(harness, {
      targetThreadId: THREAD_ID,
      trigger: daily,
    });

    const target = { projectId: PROJECT_ID, automationId: automation.id };
    let release!: () => void;

    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });

    beforeRegister.mockImplementationOnce(() => blocked);

    const edit = harness.callRpc("automations_update", {
      ...target,
      name: "New name",
    });

    await vi.waitFor(() => expect(beforeRegister).toHaveBeenCalledTimes(2));
    const pause = harness.callRpc("automations_pause", target);
    release();
    await Promise.all([edit, pause]);
    expect(waits.size).toBe(0);
  });

  it("keeps an agent automation enabled after repeated transient turn failures", async () => {
    const { harness } = await bootAutomationsPlugin();
    const automation = await createAgentAutomation(harness);

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const started = await harness.callRpcParsed(
        "automations_run",
        {
          projectId: PROJECT_ID,
          automationId: automation.id,
        },
        { schema: automationRunRpcResponseSchema },
      );

      const threadId = await vi.waitFor(async () => {
        const run = automationRunListResponseSchema
          .parse(
            await harness.callRpc("automations_runs", {
              projectId: PROJECT_ID,
              automationId: automation.id,
            }),
          )
          .runs.find((candidate) => candidate.id === started.run.id);

        if (run?.status !== "running" || run.threadId === null) {
          throw new Error(`run ${started.run.id} has no running thread yet`);
        }

        return run.threadId;
      });

      await harness.emitThreadEvent(
        "turn.failed",
        makeTurnFailedEvent({
          threadId,
          attemptNumber: attempt,
          errorInfo: {
            category: "connection-failed",
            providerCode: "httpConnectionFailed",
            httpStatusCode: 502,
          },
        }),
      );
      await harness.emitThreadEvent("thread.failed", {
        thread: makeThreadResponse({
          id: threadId,
          projectId: PROJECT_ID,
          status: "error",
        }),
        error: "unexpected status 502 Bad Gateway",
      });
    }

    const current = await harness.callRpcParsed(
      "automations_get",
      {
        projectId: PROJECT_ID,
        automationId: automation.id,
      },
      { schema: automationDetailResponseSchema },
    );

    expect(current).toMatchObject({
      enabled: true,
      lastRunStatus: "failed",
    });

    await harness.dispose();
  });

  it("round-trips create, list, get, and delete over RPC and rejects unavailable projects", async () => {
    const host = await bootAutomationsPlugin();
    const { harness } = host;

    const created = await createAgentAutomation(harness, {
      name: "RPC agent",
      targetThreadId: THREAD_ID,
    });

    const listed = await harness.callRpcParsed(
      "automations_list",
      { projectId: PROJECT_ID },
      { schema: automationListResponseSchema },
    );

    expect(listed.map((automation) => automation.id)).toContain(created.id);

    const overview = await harness.callRpcParsed(
      "automations_overview",
      undefined,
      { schema: automationsOverviewResponseSchema },
    );

    expect(overview.automations).toContainEqual(
      expect.objectContaining({
        automation: expect.objectContaining({ id: created.id }),
        project: { id: PROJECT_ID, name: "Test Project" },
      }),
    );

    const overviewEntry = overview.automations.find(
      (entry) => entry.automation.id === created.id,
    );

    expect(overviewEntry?.automation).toHaveProperty("execution.mode", "agent");
    expect(overviewEntry?.automation).not.toHaveProperty("execution.prompt");

    const found = await harness.callRpcParsed(
      "automations_get",
      {
        projectId: PROJECT_ID,
        automationId: created.id,
      },
      { schema: automationDetailResponseSchema },
    );

    expect(found).toMatchObject({
      id: created.id,
      name: "RPC agent",
      execution: expect.objectContaining({ mode: "agent" }),
    });

    await expect(
      harness.callRpc("automations_create", {
        projectId: MISSING_PROJECT_ID,
        name: "Missing project",
        enabled: true,
        trigger: oneShotTrigger(),
        execution: agentExecution(),
        origin: "human",
      }),
    ).rejects.toThrow(`Project ${MISSING_PROJECT_ID} is not available`);

    await expect(
      harness.callRpc("automations_create", {
        projectId: DELETED_PROJECT_ID,
        name: "Deleted project",
        enabled: true,
        trigger: oneShotTrigger(),
        execution: agentExecution(),
        origin: "human",
      }),
    ).rejects.toThrow(`Project ${DELETED_PROJECT_ID} is not available`);

    await expect(
      harness.callRpc("automations_delete", {
        projectId: PROJECT_ID,
        automationId: created.id,
      }),
    ).resolves.toEqual({ ok: true });
    expect(
      await harness.callRpcParsed(
        "automations_list",
        { projectId: PROJECT_ID },
        { schema: automationListResponseSchema },
      ),
    ).toHaveLength(0);
    expect(signalKinds(host)).toContain("automations-changed");

    await harness.dispose();
  });

  it("keeps paused automations visible after their project is removed", async () => {
    const host = await bootAutomationsPlugin();
    const { harness } = host;

    const retained = await createAgentAutomation(harness, {
      name: "Retained paused automation",
    });

    host.api.storage
      .database()
      .prepare(
        "UPDATE automations SET project_id = ?, enabled = 0 WHERE id = ?",
      )
      .run(DELETED_PROJECT_ID, retained.id);

    const overview = await harness.callRpcParsed(
      "automations_overview",
      undefined,
      { schema: automationsOverviewResponseSchema },
    );

    expect(overview.automations).toContainEqual(
      expect.objectContaining({
        automation: expect.objectContaining({
          id: retained.id,
          projectId: DELETED_PROJECT_ID,
          enabled: false,
        }),
        project: { id: DELETED_PROJECT_ID, name: DELETED_PROJECT_ID },
      }),
    );

    await harness.dispose();
  });

  it("keeps script env values in the secret store from create through delete", async () => {
    const host = await bootAutomationsPlugin();

    const created = automationDetailResponseSchema.parse(
      await host.harness.callRpc("automations_create", {
        projectId: PROJECT_ID,
        name: "Env script",
        enabled: true,
        trigger: oneShotTrigger(),
        execution: {
          mode: "script",
          script: "echo ok",
          interpreter: "bash",
          env: { API_TOKEN: "tok-private" },
        },
        origin: "human",
      }),
    );

    expect(created.execution).toMatchObject({
      env: { API_TOKEN: "tok-private" },
    });
    expect(await host.api.experimental_secrets.get(`env/${created.id}`)).toBe(
      '{"API_TOKEN":"tok-private"}',
    );
    expect(JSON.stringify(storedExecution(host, created.id))).not.toContain(
      "tok-private",
    );

    const listed = automationListResponseSchema.parse(
      await host.harness.callRpc("automations_list", {
        projectId: PROJECT_ID,
      }),
    );

    expect(JSON.stringify(listed)).toContain("tok-private");

    await host.harness.callRpc("automations_delete", {
      projectId: PROJECT_ID,
      automationId: created.id,
    });
    expect(await host.api.experimental_secrets.list("env/")).toEqual([]);
  });

  it("creates a script automation through CLI and lists it through both CLI and RPC", async () => {
    const host = await bootAutomationsPlugin();
    const { harness } = host;
    const runAt = new Date(Date.now() + 60_000).toISOString();

    const createdResult = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "CLI script",
      "--at",
      runAt,
      "--script",
      "echo ok",
      "--interpreter",
      "bash",
      "--json",
    ]);

    expect(createdResult.exitCode).toBe(0);

    const created = automationDetailResponseSchema.parse(
      JSON.parse(createdResult.stdout ?? ""),
    );

    expect(created).toMatchObject({
      name: "CLI script",
      execution: expect.objectContaining({ mode: "script" }),
    });

    const cliList = await harness.runCli([
      "list",
      "--project",
      PROJECT_ID,
      "--json",
    ]);

    expect(cliList.exitCode).toBe(0);
    expect(
      automationListResponseSchema
        .parse(JSON.parse(cliList.stdout ?? ""))
        .map((automation) => automation.id),
    ).toEqual([created.id]);
    expect(
      (
        await harness.callRpcParsed(
          "automations_list",
          { projectId: PROJECT_ID },
          { schema: automationListResponseSchema },
        )
      )[0]?.id,
    ).toBe(created.id);

    const editable = await harness.callRpcParsed(
      "automations_get",
      {
        projectId: PROJECT_ID,
        automationId: created.id,
      },
      { schema: automationDetailResponseSchema },
    );

    expect(editable.execution).toMatchObject({
      mode: "script",
      script: "echo ok",
      resolvedWorkingDirectory: "/test/project",
    });
    expect(editable.execution).not.toHaveProperty("scriptFile");

    const agentUpdateResult = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--prompt",
      "triage the inbox",
      "--provider",
      "codex",
      "--model",
      "gpt-5",
      "--reasoning",
      "ultra",
      "--service-tier",
      "fast",
      "--permission-mode",
      "accept-edits",
      "--target-thread",
      THREAD_ID,
      "--json",
    ]);

    expect(agentUpdateResult.exitCode).toBe(0);

    const agentUpdated = automationDetailResponseSchema.parse(
      JSON.parse(agentUpdateResult.stdout ?? ""),
    );

    expect(agentUpdated.execution).toEqual({
      mode: "agent",
      prompt: "triage the inbox",
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "ultra",
      serviceTier: "fast",
      permissionMode: "accept-edits",
      environment: { type: "project-default" },
      targetThreadId: THREAD_ID,
    });

    const scriptUpdateResult = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--script",
      "echo updated",
      "--interpreter",
      "bash",
      "--timeout",
      "12000",
      "--env-json",
      '{"CHANNEL":"qa"}',
      "--json",
    ]);

    expect(scriptUpdateResult.exitCode).toBe(0);

    const scriptUpdated = automationDetailResponseSchema.parse(
      JSON.parse(scriptUpdateResult.stdout ?? ""),
    );

    expect(scriptUpdated.execution).toEqual({
      mode: "script",
      scriptFile: "script.sh",
      storedScriptPath: expect.stringMatching(
        storedScriptPathPattern(created.id),
      ),
      interpreter: "bash",
      workingDirectory: { type: "project" },
      resolvedWorkingDirectory: "/test/project",
      timeoutMs: 12_000,
      env: { CHANNEL: "qa" },
    });

    const updatedEditable = await harness.callRpcParsed(
      "automations_get",
      {
        projectId: PROJECT_ID,
        automationId: created.id,
      },
      { schema: automationDetailResponseSchema },
    );

    expect(updatedEditable.execution).toEqual({
      mode: "script",
      script: "echo updated",
      storedScriptPath: expect.stringMatching(
        storedScriptPathPattern(created.id),
      ),
      interpreter: "bash",
      workingDirectory: { type: "project" },
      resolvedWorkingDirectory: "/test/project",
      timeoutMs: 12_000,
      env: { CHANNEL: "qa" },
    });

    const readScript = async () =>
      (
        await harness.callRpcParsed(
          "automations_get",
          {
            projectId: PROJECT_ID,
            automationId: created.id,
          },
          { schema: automationDetailResponseSchema },
        )
      ).execution;

    const contentOnlyResult = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--script",
      "echo refreshed",
    ]);

    expect(contentOnlyResult.exitCode).toBe(0);
    expect(await readScript()).toMatchObject({
      script: "echo refreshed",
      interpreter: "bash",
      workingDirectory: { type: "project" },
      timeoutMs: 12_000,
      env: { CHANNEL: "qa" },
    });

    const envOnlyResult = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--env-json",
      '{"CHANNEL":"prod"}',
    ]);

    expect(envOnlyResult.exitCode).toBe(0);
    expect(await readScript()).toMatchObject({
      script: "echo refreshed",
      timeoutMs: 12_000,
      env: { CHANNEL: "prod" },
    });
    expect(await host.api.experimental_secrets.get(`env/${created.id}`)).toBe(
      '{"CHANNEL":"prod"}',
    );
    expect(storedExecution(host, created.id)).toMatchObject({
      envKeys: ["CHANNEL"],
    });
    expect(storedExecution(host, created.id)).not.toHaveProperty("env");

    const clearEnvResult = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--env-json",
      "{}",
    ]);

    expect(clearEnvResult.exitCode).toBe(0);
    expect(await readScript()).not.toHaveProperty("env");
    expect(await host.api.experimental_secrets.list("env/")).toEqual([]);

    const mixedResult = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--model",
      "gpt-5",
      "--timeout",
      "5000",
    ]);

    expect(mixedResult.exitCode).toBe(1);
    expect(mixedResult.stderr).toContain(
      "Cannot combine agent execution flags with script flags",
    );

    const errorResult = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "No execution",
      "--in",
      "1h",
    ]);

    expect(errorResult.exitCode).toBe(1);
    expect(errorResult.stderr).toContain("Provide an execution mode");

    await harness.dispose();
  });

  it("accepts a bare millisecond timeout and a duration with a unit", async () => {
    const { harness } = await bootAutomationsPlugin();

    const bare = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "Bare timeout",
      "--in",
      "1h",
      "--script",
      "echo ok",
      "--timeout",
      "5000",
      "--json",
    ]);

    expect(bare.exitCode, bare.stderr).toBe(0);
    expect(
      automationDetailResponseSchema.parse(JSON.parse(bare.stdout ?? ""))
        .execution,
    ).toMatchObject({ mode: "script", timeoutMs: 5_000 });

    const withUnit = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "Unit timeout",
      "--in",
      "1h",
      "--script",
      "echo ok",
      "--timeout",
      "90s",
      "--json",
    ]);

    expect(withUnit.exitCode, withUnit.stderr).toBe(0);
    expect(
      automationDetailResponseSchema.parse(JSON.parse(withUnit.stdout ?? ""))
        .execution,
    ).toMatchObject({ mode: "script", timeoutMs: 90_000 });

    const tooLong = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "Too long",
      "--in",
      "1h",
      "--script",
      "echo ok",
      "--timeout",
      "61m",
    ]);

    expect(tooLong.exitCode).toBe(1);
    expect(tooLong.stderr).toContain("invalid value '61m' for --timeout");

    await harness.dispose();
  });

  it("prints help for the whole CLI and for one command with exit 0", async () => {
    const { harness } = await bootAutomationsPlugin();

    const topLevel = await harness.runCli(["--help"]);
    expect(topLevel.exitCode, topLevel.stderr).toBe(0);
    expect(topLevel.stdout).toContain("omnyo automation list");
    expect(topLevel.stdout).toContain("omnyo automation delete");

    const perCommand = await harness.runCli(["runs", "--help"]);
    expect(perCommand.exitCode, perCommand.stderr).toBe(0);
    expect(perCommand.stdout).toContain("omnyo automation runs <automationId>");
    expect(perCommand.stdout).toContain("--limit <1-200>");

    const bare = await harness.runCli([]);
    expect(bare.exitCode, bare.stderr).toBe(0);
    expect(bare.stdout).toContain("omnyo automation <command> [options]");

    await harness.dispose();
  });

  it("rejects a positional argument to list", async () => {
    const { harness } = await bootAutomationsPlugin();

    const strayArgument = await harness.runCli([
      "list",
      "--project",
      PROJECT_ID,
      "auto_123",
    ]);

    expect(strayArgument.exitCode).toBe(1);
    expect(strayArgument.stderr).toContain("unexpected argument 'auto_123'");

    await harness.dispose();
  });

  it("reports every missing value once and names the thread's project", async () => {
    const { harness } = await bootAutomationsPlugin();

    const missingBoth = await harness.runCli(["show"]);
    expect(missingBoth.exitCode).toBe(1);
    expect(missingBoth.stderr).toContain(
      "missing required arguments: <automationId>",
    );

    const missingName = await harness.runCli(["create", "--script", "echo ok"]);
    expect(missingName.exitCode).toBe(1);
    expect(missingName.stderr).toContain("missing required options: --name");

    const noContext = await harness.runCli(["list"]);
    expect(noContext.exitCode).toBe(1);
    expect(noContext.stderr).toContain("missing required option --project");
    expect(noContext.stderr).toContain("omnyo project list");

    const withContext = await harness.runCli(["list"], {
      projectId: PROJECT_ID,
    });

    expect(withContext.exitCode).toBe(1);
    expect(withContext.stderr).toContain(
      `missing required option --project (This thread's project is ${PROJECT_ID}; re-run with --project ${PROJECT_ID})`,
    );

    const envelope = await harness.runCli(["list", "--json"], {
      projectId: PROJECT_ID,
    });

    expect(envelope.exitCode).toBe(1);
    expect(JSON.parse(envelope.stdout ?? "")).toEqual({
      ok: false,
      error: {
        code: "missing_required",
        message: "missing required option --project",
        hint: `This thread's project is ${PROJECT_ID}; re-run with --project ${PROJECT_ID}`,
      },
    });

    await harness.dispose();
  });

  it("keeps a valid script row canonical when its stored file is missing", async () => {
    const { harness } = await bootAutomationsPlugin();

    const createdResult = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "Missing script file",
      "--in",
      "1h",
      "--script",
      "echo ok",
      "--json",
    ]);

    const created = automationDetailResponseSchema.parse(
      JSON.parse(createdResult.stdout ?? ""),
    );

    if (
      created.execution.mode !== "script" ||
      created.execution.storedScriptPath === undefined
    ) {
      throw new Error("Expected a stored script fixture");
    }

    await unlink(created.execution.storedScriptPath);

    const listed = await harness.callRpcParsed(
      "automations_list",
      { projectId: PROJECT_ID },
      { schema: automationListResponseSchema },
    );

    expect(listed).toContainEqual(
      expect.objectContaining({ id: created.id, name: "Missing script file" }),
    );
    expect(listed[0]).not.toHaveProperty("problem");
    await expect(
      harness.callRpc("automations_get", {
        projectId: PROJECT_ID,
        automationId: created.id,
      }),
    ).rejects.toThrow("Script file was not found");

    await harness.dispose();
  });

  it.each(["agent", "script"] as const)(
    "allows a user thread to create %s work after its heartbeat settles, preserving history",
    async (mode) => {
      const { harness } = await bootAutomationsPlugin();

      const heartbeat = await createAgentAutomation(harness, {
        targetThreadId: THREAD_ID,
      });

      await harness.callRpc("automations_run", {
        projectId: PROJECT_ID,
        automationId: heartbeat.id,
      });
      await vi.waitFor(() => {
        expect(harness.sdk.callsTo("threads.send")).toHaveLength(1);
      });

      const request = {
        projectId: PROJECT_ID,
        createdByThreadId: THREAD_ID,
      };

      const execution =
        mode === "agent"
          ? agentExecution()
          : { mode: "script", script: "echo ok", interpreter: "bash" };

      await expect(
        harness.callRpc("automations_create", {
          ...request,
          name: "Recursive work",
          trigger: oneShotTrigger(),
          execution,
          origin: "agent",
        }),
      ).rejects.toThrow(
        "Threads executing an automation run cannot create automations",
      );

      await harness.emitThreadEvent("thread.idle", {
        thread: makeThreadResponse({ id: THREAD_ID }),
        lastAssistantText: "Build delivered and heartbeat stopped",
      });
      await harness.callRpc("automations_pause", {
        projectId: PROJECT_ID,
        automationId: heartbeat.id,
      });

      const created = await harness.callRpc("automations_create", {
        ...request,
        name: "New closeout",
        trigger: oneShotTrigger(),
        execution,
        origin: "agent",
      });

      expect(created).toMatchObject({
        name: "New closeout",
        createdByThreadId: THREAD_ID,
      });
      expect(
        await harness.callRpc("automations_get", {
          projectId: PROJECT_ID,
          automationId: heartbeat.id,
        }),
      ).toMatchObject({ enabled: false });
      expect(
        await harness.callRpc("automations_runs", {
          projectId: PROJECT_ID,
          automationId: heartbeat.id,
        }),
      ).toMatchObject({
        runs: [expect.objectContaining({ status: "succeeded" })],
      });
    },
  );

  it("rejects threads spawned by automations", async () => {
    const { harness } = await bootAutomationsPlugin();

    harness.sdk.stub("threads.get", async ({ threadId }) =>
      makeThreadResponse({ id: threadId, originPluginId: "automations" }),
    );

    await expect(
      harness.callRpc("automations_create", {
        projectId: PROJECT_ID,
        createdByThreadId: "thr_spawned",
        name: "Recursive scheduler",
        trigger: oneShotTrigger(),
        execution: agentExecution(),
        origin: "agent",
      }),
    ).rejects.toThrow("Automation-spawned threads cannot create automations");
    expect(
      await harness.callRpc("automations_list", { projectId: PROJECT_ID }),
    ).toEqual([]);
  });

  it("rejects creation when the creator thread cannot be read", async () => {
    const { harness } = await bootAutomationsPlugin();

    harness.sdk.stub("threads.get", async () => {
      throw new Error("Creator lookup unavailable");
    });

    await expect(
      harness.callRpc("automations_create", {
        projectId: PROJECT_ID,
        createdByThreadId: THREAD_ID,
        name: "Unknown creator",
        trigger: oneShotTrigger(),
        execution: agentExecution(),
        origin: "agent",
      }),
    ).rejects.toThrow("Creator lookup unavailable");
    expect(
      await harness.callRpc("automations_list", { projectId: PROJECT_ID }),
    ).toEqual([]);
  });

  it.each([
    {
      supported: ["accept-edits", "auto", "full"] as const,
      expected: "auto",
    },
    {
      supported: ["accept-edits", "full"] as const,
      expected: "full",
    },
  ])(
    "defaults agent automations to $expected for provider capabilities",
    async ({ supported, expected }) => {
      const { harness } = await bootAutomationsPlugin([...supported]);

      const result = await harness.runCli([
        "create",
        "--project",
        PROJECT_ID,
        "--name",
        `CLI agent ${expected}`,
        "--at",
        new Date(Date.now() + 60_000).toISOString(),
        "--prompt",
        "Summarize the inbox",
        "--provider",
        "codex",
        "--model",
        "gpt-5",
        "--json",
      ]);

      expect(result.exitCode).toBe(0);

      const automation = automationDetailResponseSchema.parse(
        JSON.parse(result.stdout ?? ""),
      );

      expect(automation.execution).toMatchObject({
        mode: "agent",
        permissionMode: expected,
      });
      await harness.dispose();
    },
  );

  it("rejects an explicit mode the automation provider does not support", async () => {
    const { harness } = await bootAutomationsPlugin(["accept-edits", "full"]);

    const result = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "Unsupported auto",
      "--at",
      new Date(Date.now() + 60_000).toISOString(),
      "--prompt",
      "Summarize the inbox",
      "--provider",
      "codex",
      "--model",
      "gpt-5",
      "--permission-mode",
      "auto",
    ]);

    expect(result).toMatchObject({ exitCode: 1 });
    expect(result.stderr).toContain(
      "Permission mode auto is not supported by provider codex",
    );
    await harness.dispose();
  });

  it("updates agent execution in place through the CLI without resetting omitted fields", async () => {
    const { harness } = await bootAutomationsPlugin();

    const created = await createAgentAutomation(harness, {
      name: "Keep this identity",
      trigger: { triggerType: "schedule", cron: "0 9 * * *", timezone: "UTC" },
    });

    const environmentUpdate = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--prompt",
      "use the new workspace",
      "--permission-mode",
      "auto",
      "--environment",
      "/tmp/design-doctrine",
      "--json",
    ]);

    expect(environmentUpdate.exitCode).toBe(0);

    const environmentTargeted = automationDetailResponseSchema.parse(
      JSON.parse(environmentUpdate.stdout ?? ""),
    );

    expect(environmentTargeted).toMatchObject({
      id: created.id,
      name: "Keep this identity",
      trigger: { triggerType: "schedule", cron: "0 9 * * *", timezone: "UTC" },
      execution: {
        mode: "agent",
        prompt: "use the new workspace",
        providerId: "codex",
        model: "gpt-5",
        permissionMode: "auto",
        environment: {
          type: "host",
          hostId: "host_fake",
          workspace: { type: "unmanaged", path: "/tmp/design-doctrine" },
        },
      },
    });
    expect(environmentTargeted.execution).not.toHaveProperty("targetThreadId");

    const threadTargetUpdate = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--target-thread",
      THREAD_ID,
      "--json",
    ]);

    expect(threadTargetUpdate.exitCode).toBe(0);

    const threadTargeted = automationDetailResponseSchema.parse(
      JSON.parse(threadTargetUpdate.stdout ?? ""),
    );

    expect(threadTargeted.execution).toMatchObject({
      mode: "agent",
      targetThreadId: THREAD_ID,
      environment: {
        type: "host",
        hostId: "host_fake",
        workspace: { type: "unmanaged", path: "/tmp/design-doctrine" },
      },
    });

    const worktreeUpdate = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--new-chat-per-run",
      "--new-environment",
      "worktree",
      "--base-branch",
      "release",
      "--json",
    ]);

    expect(worktreeUpdate.exitCode).toBe(0);

    const worktreeTargeted = automationDetailResponseSchema.parse(
      JSON.parse(worktreeUpdate.stdout ?? ""),
    );

    expect(worktreeTargeted.execution).toMatchObject({
      mode: "agent",
      providerId: "codex",
      model: "gpt-5",
      prompt: "use the new workspace",
      permissionMode: "auto",
      environment: {
        type: "host",
        hostId: "host_fake",
        workspace: {
          type: "managed-worktree",
          baseBranch: { kind: "named", name: "release" },
        },
      },
    });
    expect(worktreeTargeted.execution).not.toHaveProperty("targetThreadId");
    expect(
      await harness.callRpcParsed(
        "automations_list",
        { projectId: PROJECT_ID },
        { schema: automationListResponseSchema },
      ),
    ).toHaveLength(1);

    await harness.dispose();
  });

  it.each([
    {
      flags: ["--environment", "C:\\repo"],
      workspace: { type: "unmanaged", path: "C:\\repo" },
    },
    {
      flags: ["--new-environment", "worktree"],
      workspace: { type: "managed-worktree", baseBranch: { kind: "default" } },
    },
  ])(
    "runs $flags on the calling thread's machine",
    async ({ flags, workspace }) => {
      const { harness } = await bootAutomationsPlugin();

      harness.sdk.stub("threads.get", async ({ threadId }) => ({
        ...makeThreadResponse({ id: threadId }),
        environment: { hostId: "host_caller" },
      }));

      const result = await harness.runCli(
        [
          "create",
          "--project",
          PROJECT_ID,
          "--name",
          "Caller machine",
          "--in",
          "30m",
          "--prompt",
          "Check the build",
          "--provider",
          "codex",
          "--model",
          "gpt-5",
          "--new-chat-per-run",
          ...flags,
          "--json",
        ],
        { threadId: THREAD_ID },
      );

      expect(result.exitCode).toBe(0);
      expect(
        automationDetailResponseSchema.parse(JSON.parse(result.stdout ?? ""))
          .execution,
      ).toMatchObject({
        environment: { type: "host", hostId: "host_caller", workspace },
      });
    },
  );

  it("rejects a date-only --at as ambiguous", async () => {
    const { harness } = await bootAutomationsPlugin();

    const result = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "Date only",
      "--at",
      `${new Date().getFullYear() + 1}-01-01`,
      "--script",
      "echo ok",
    ]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("--at needs a time of day");
  });

  it("accepts a long prompt and keeps the automation readable afterwards", async () => {
    const { harness } = await bootAutomationsPlugin();
    const created = await createAgentAutomation(harness);
    const longPrompt = "review every open pull request carefully. ".repeat(250);
    expect(longPrompt.length).toBeGreaterThan(8_000);

    const update = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--prompt",
      longPrompt,
      "--json",
    ]);

    expect(update.exitCode).toBe(0);
    expect(
      automationDetailResponseSchema.parse(JSON.parse(update.stdout ?? ""))
        .execution,
    ).toMatchObject({ mode: "agent", prompt: longPrompt });

    const listed = await harness.callRpcParsed(
      "automations_list",
      { projectId: PROJECT_ID },
      { schema: automationListResponseSchema },
    );

    expect(listed).toHaveLength(1);
    expect(automationResponseSchema.parse(listed[0]).execution).toMatchObject({
      prompt: longPrompt,
    });

    const shown = await harness.runCli([
      "show",
      created.id,
      "--project",
      PROJECT_ID,
      "--json",
    ]);

    expect(shown.exitCode).toBe(0);
    expect(
      automationDetailResponseSchema.parse(JSON.parse(shown.stdout ?? ""))
        .execution,
    ).toMatchObject({ prompt: longPrompt });

    const repaired = await harness.callRpcParsed(
      "automations_update",
      {
        projectId: PROJECT_ID,
        automationId: created.id,
        agent: { prompt: "short again" },
      },
      { schema: automationDetailResponseSchema },
    );

    expect(repaired.execution).toMatchObject({ prompt: "short again" });

    await harness.dispose();
  });

  it("does not persist a CLI create rejected by execution validation", async () => {
    const { harness } = await bootAutomationsPlugin();

    const result = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "Invalid empty prompt",
      "--in",
      "1h",
      "--prompt",
      "",
      "--provider",
      "codex",
      "--model",
      "gpt-5",
    ]);

    expect(result.exitCode).toBe(1);
    expect(
      await harness.callRpcParsed(
        "automations_list",
        { projectId: PROJECT_ID },
        { schema: automationListResponseSchema },
      ),
    ).toHaveLength(0);

    await harness.dispose();
  });

  it("lists degraded rows and repairs a desktop v0.40.0 failed create", async () => {
    const host = await bootAutomationsPlugin();
    const { harness } = host;
    await createAgentAutomation(harness, { name: "Hidden legacy row" });
    await createAgentAutomation(harness, { name: "Invalid stored row" });
    const healthy = await createAgentAutomation(harness, { name: "Healthy" });
    const database = host.api.storage.database();
    database
      .prepare("UPDATE automations SET execution = ? WHERE name = ?")
      .run(
        JSON.stringify({ ...agentExecution(), prompt: "" }),
        "Hidden legacy row",
      );
    database
      .prepare("UPDATE automations SET execution = ? WHERE name = ?")
      .run("not json", "Invalid stored row");

    const listed = await harness.callRpcParsed(
      "automations_list",
      { projectId: PROJECT_ID },
      { schema: automationListResponseSchema },
    );

    const repairTarget = listed.find(
      (item) => "problem" in item && item.problem === "missing-agent-prompt",
    );

    const invalidTarget = listed.find(
      (item) => "problem" in item && item.problem === "invalid-stored-data",
    );

    expect(repairTarget).toMatchObject({
      name: "Hidden legacy row",
      projectId: PROJECT_ID,
      execution: expect.objectContaining({
        mode: "agent",
        prompt: "",
        providerId: "codex",
        model: "gpt-5",
      }),
    });
    expect(invalidTarget).toMatchObject({ name: "Invalid stored row" });
    expect(listed).toContainEqual(expect.objectContaining({ id: healthy.id }));
    expect(
      (
        await harness.callRpcParsed("automations_overview", undefined, {
          schema: automationsOverviewResponseSchema,
        })
      ).automations,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ automation: repairTarget }),
        expect.objectContaining({ automation: invalidTarget }),
      ]),
    );

    const cliList = await harness.runCli(["list", "--project", PROJECT_ID]);
    expect(cliList).toMatchObject({ exitCode: 0 });
    expect(cliList.stdout).toContain("Prompt required");
    expect(cliList.stdout).toContain("Invalid data");

    const repairRow = cliList.stdout
      ?.split("\n")
      .find((line) => line.includes("Hidden legacy row"));

    expect(repairRow).toContain("yes");
    expect(repairRow).toContain("once at");
    expect(repairRow).toContain("human");

    if (
      repairTarget === undefined ||
      !("execution" in repairTarget) ||
      invalidTarget === undefined ||
      "execution" in invalidTarget
    ) {
      throw new Error("Expected degraded automation descriptors");
    }

    expect(
      await harness.callRpc("automations_get", {
        projectId: PROJECT_ID,
        automationId: repairTarget.id,
      }),
    ).toEqual(repairTarget);
    expect(
      await harness.callRpc("automations_get", {
        projectId: PROJECT_ID,
        automationId: invalidTarget.id,
      }),
    ).toEqual(invalidTarget);

    const cliShow = await harness.runCli([
      "show",
      repairTarget.id,
      "--project",
      PROJECT_ID,
    ]);

    expect(cliShow).toMatchObject({ exitCode: 0 });
    expect(cliShow.stdout).toContain("Status:    Prompt required");
    expect(cliShow.stdout).toContain("Enabled:   yes");
    expect(cliShow.stdout).toContain("Schedule:  once at");
    expect(cliShow.stdout?.endsWith("\n\n")).toBe(true);

    const rejectedLifecycleWrites = [
      ["automations_run", repairTarget.id, "it can run"],
      ["automations_pause", repairTarget.id, "it can be paused"],
      ["automations_resume", repairTarget.id, "it can be resumed"],
    ] as const;

    for (const [method, automationId, operation] of rejectedLifecycleWrites) {
      await expect(
        harness.callRpc(method, { projectId: PROJECT_ID, automationId }),
      ).rejects.toThrow(
        `Automation "Hidden legacy row" requires a prompt before ${operation}. Edit it and add a prompt first.`,
      );
    }

    await expect(
      harness.callRpc("automations_update", {
        projectId: PROJECT_ID,
        automationId: repairTarget.id,
        name: "Must not be persisted",
      }),
    ).rejects.toThrow(
      'Automation "Hidden legacy row" requires a prompt before other fields can be updated. Edit it and add a prompt first.',
    );
    await expect(
      harness.callRpc("automations_pause", {
        projectId: PROJECT_ID,
        automationId: invalidTarget.id,
      }),
    ).rejects.toThrow(
      'Automation "Invalid stored row" has invalid stored data and cannot be paused. Delete it and recreate it.',
    );
    await expect(
      harness.callRpc("automations_update", {
        projectId: PROJECT_ID,
        automationId: invalidTarget.id,
        name: "Must not be persisted either",
      }),
    ).rejects.toThrow(
      'Automation "Invalid stored row" has invalid stored data and cannot be updated. Delete it and recreate it.',
    );
    expect(
      database
        .prepare("SELECT name, enabled FROM automations WHERE id = ?")
        .get(repairTarget.id),
    ).toEqual({ name: "Hidden legacy row", enabled: 1 });

    const update = await harness.runCli([
      "update",
      repairTarget.id,
      "--project",
      PROJECT_ID,
      "--prompt",
      "repaired prompt",
    ]);

    expect(update.exitCode).toBe(0);
    expect(
      await harness.callRpcParsed(
        "automations_list",
        { projectId: PROJECT_ID },
        { schema: automationListResponseSchema },
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: repairTarget.id,
          execution: expect.objectContaining({ prompt: "repaired prompt" }),
        }),
        invalidTarget,
        expect.objectContaining({ id: healthy.id }),
      ]),
    );
    expect(
      await harness.callRpcParsed(
        "automations_list",
        {
          projectId: MISSING_PROJECT_ID,
        },
        { schema: automationListResponseSchema },
      ),
    ).toEqual([]);

    await harness.dispose();
  });

  it("preserves valid rows after rejected full and partial updates", async () => {
    const host = await bootAutomationsPlugin();
    const { harness } = host;
    const full = await createAgentAutomation(harness, { name: "Full" });
    const partial = await createAgentAutomation(harness, { name: "Partial" });

    const fullResult = await harness.runCli([
      "update",
      full.id,
      "--project",
      PROJECT_ID,
      "--prompt",
      "",
      "--provider",
      "codex",
      "--model",
      "gpt-5",
    ]);

    expect(fullResult.exitCode).toBe(1);

    const service = createAutomationService({
      api: host.api as never,
      db: host.api.storage.database(),
      env: new AutomationEnvStore(host.api.experimental_secrets),
      pluginDataDir: "/tmp/omnyo-automations-test",
    });

    await expect(
      service.update({
        projectId: PROJECT_ID,
        automationId: partial.id,
        agent: { prompt: "" },
      } as never),
    ).rejects.toThrow();

    for (const automationId of [full.id, partial.id]) {
      const unchanged = await harness.callRpcParsed(
        "automations_get",
        {
          projectId: PROJECT_ID,
          automationId,
        },
        { schema: automationDetailResponseSchema },
      );

      expect(unchanged.execution).toMatchObject({
        mode: "agent",
        prompt: "summarize the inbox",
      });
    }

    await harness.dispose();
  });

  it("rejects conflicting targets and invalid permission modes before updating", async () => {
    const { harness } = await bootAutomationsPlugin();
    const created = await createAgentAutomation(harness);

    const conflictingTargets = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--target-thread",
      THREAD_ID,
      "--environment",
      "/tmp/design-doctrine",
    ]);

    expect(conflictingTargets.exitCode).toBe(1);
    expect(conflictingTargets.stderr).toContain(
      "Cannot combine target options",
    );

    const invalidPermissionMode = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--permission-mode",
      "write",
    ]);

    expect(invalidPermissionMode.exitCode).toBe(1);
    expect(invalidPermissionMode.stderr).toContain(
      "invalid value 'write' for --permission-mode. Expected one of: accept-edits, auto, full",
    );

    await harness.dispose();
  });

  it("patches agent execution through RPC while preserving its environment", async () => {
    const { harness } = await bootAutomationsPlugin();
    const created = await createAgentAutomation(harness);

    const updated = await harness.callRpcParsed(
      "automations_update",
      {
        projectId: PROJECT_ID,
        automationId: created.id,
        agent: {
          prompt: "updated by RPC",
          providerId: "claude",
          model: "claude-opus-5",
          reasoningLevel: "ultra",
          serviceTier: "fast",
          permissionMode: "full",
          target: { type: "target-thread", threadId: THREAD_ID },
        },
      },
      { schema: automationDetailResponseSchema },
    );

    expect(updated).toMatchObject({
      id: created.id,
      execution: {
        mode: "agent",
        prompt: "updated by RPC",
        providerId: "claude",
        model: "claude-opus-5",
        reasoningLevel: "ultra",
        serviceTier: "fast",
        permissionMode: "full",
        environment: { type: "project-default" },
        targetThreadId: THREAD_ID,
      },
    });

    expect(
      await harness.callRpc("automations_threadSchedules", {
        threadId: THREAD_ID,
      }),
    ).toEqual([
      expect.objectContaining({
        id: created.id,
        name: created.name,
        trigger: created.trigger,
        nextRunAt: created.nextRunAt,
      }),
    ]);
    expect(
      await harness.callRpc("automations_threadSchedules", {
        threadId: "thr_other",
      }),
    ).toEqual([]);

    await expect(
      harness.callRpc("automations_update", {
        projectId: PROJECT_ID,
        automationId: created.id,
        agent: { permissionMode: "write" },
      }),
    ).rejects.toThrow();

    await harness.dispose();
  });

  it("rejects unsupported partial permission updates through RPC and CLI", async () => {
    const { harness } = await bootAutomationsPlugin(["accept-edits", "full"]);
    const created = await createAgentAutomation(harness);

    await expect(
      harness.callRpc("automations_update", {
        projectId: PROJECT_ID,
        automationId: created.id,
        execution: {
          ...agentExecution(),
          permissionMode: "auto",
        },
      }),
    ).rejects.toThrow(
      "Permission mode auto is not supported by provider codex.",
    );

    await expect(
      harness.callRpc("automations_update", {
        projectId: PROJECT_ID,
        automationId: created.id,
        agent: { permissionMode: "auto" },
      }),
    ).rejects.toThrow(
      "Permission mode auto is not supported by provider codex.",
    );

    const cliResult = await harness.runCli([
      "update",
      created.id,
      "--project",
      PROJECT_ID,
      "--permission-mode",
      "auto",
    ]);

    expect(cliResult.exitCode).toBe(1);
    expect(cliResult.stderr).toContain(
      "Permission mode auto is not supported by provider codex.",
    );

    const unchanged = await harness.callRpcParsed(
      "automations_get",
      {
        projectId: PROJECT_ID,
        automationId: created.id,
      },
      { schema: automationDetailResponseSchema },
    );

    expect(unchanged.execution).toMatchObject({
      mode: "agent",
      permissionMode: "accept-edits",
    });

    await harness.dispose();
  });

  it("validates permission updates against the automation target environment", async () => {
    const { harness } = await bootAutomationsPlugin(["accept-edits"], ["full"]);
    const created = await createAgentAutomation(harness);

    await expect(
      harness.callRpc("automations_update", {
        projectId: PROJECT_ID,
        automationId: created.id,
        agent: {
          permissionMode: "full",
          target: {
            type: "environment",
            environment: {
              type: "reuse",
              environmentId: "env_routed",
            },
          },
        },
      }),
    ).resolves.toMatchObject({
      execution: {
        mode: "agent",
        permissionMode: "full",
        environment: { type: "reuse", environmentId: "env_routed" },
      },
    });

    await harness.dispose();
  });

  it("reads retained recovered history without relabeling or rewriting it", async () => {
    const host = await bootAutomationsPlugin();
    const { harness } = host;
    const automation = await createAgentAutomation(harness);
    const db = host.api.storage.database();

    const insert = db.prepare(
      `INSERT INTO automation_runs (
         id, automation_id, run_mode, status, trigger, scheduled_for,
         started_at, finished_at, output
       ) VALUES (?, ?, 'agent', ?, 'schedule', ?, ?, ?, ?)`,
    );

    insert.run(
      "run_recovered",
      automation.id,
      "recovered",
      1000,
      1001,
      1002,
      "retained recovery output",
    );
    insert.run("run_new", automation.id, "succeeded", 2000, 2001, 2002, null);

    const listed = await harness.callRpcParsed(
      "automations_runs",
      {
        projectId: PROJECT_ID,
        automationId: automation.id,
        limit: 30,
      },
      { schema: automationRunListResponseSchema },
    );

    expect(listed.runs.map((run) => [run.id, run.status])).toEqual([
      ["run_new", "succeeded"],
      ["run_recovered", "recovered"],
    ]);
    expect(listed.runs[1]).toMatchObject({
      startedAt: 1001,
      finishedAt: 1002,
      output: "retained recovery output",
    });
    expect(
      db
        .prepare("SELECT status, output FROM automation_runs WHERE id = ?")
        .get("run_recovered"),
    ).toEqual({
      status: "recovered",
      output: "retained recovery output",
    });

    const cli = await harness.runCli([
      "runs",
      automation.id,
      "--project",
      PROJECT_ID,
      "--limit",
      "30",
      "--json",
    ]);

    expect(cli.exitCode).toBe(0);
    expect(JSON.parse(cli.stdout!)).toEqual(listed);

    db.prepare(
      "UPDATE automation_runs SET status = 'unknown-status' WHERE id = ?",
    ).run("run_recovered");
    await expect(
      harness.callRpc("automations_runs", {
        projectId: PROJECT_ID,
        automationId: automation.id,
        limit: 30,
      }),
    ).rejects.toThrow();
  });

  it("dedupes manual runs through RPC idempotency keys", async () => {
    const { harness } = await bootAutomationsPlugin();
    const automation = await createAgentAutomation(harness);

    const first = await harness.callRpcParsed(
      "automations_run",
      {
        projectId: PROJECT_ID,
        automationId: automation.id,
        idempotencyKey: "same-key",
      },
      { schema: automationRunRpcResponseSchema },
    );

    const second = await harness.callRpcParsed(
      "automations_run",
      {
        projectId: PROJECT_ID,
        automationId: automation.id,
        idempotencyKey: "same-key",
      },
      { schema: automationRunRpcResponseSchema },
    );

    expect(second.run.id).toBe(first.run.id);
    expect(
      (
        await harness.callRpcParsed(
          "automations_runs",
          {
            projectId: PROJECT_ID,
            automationId: automation.id,
          },
          { schema: automationRunListResponseSchema },
        )
      ).runs,
    ).toHaveLength(1);

    await harness.dispose();
  });

  it("settles a run orphaned by a restart when the replacement plugin starts", async () => {
    const host = await bootAutomationsPlugin();
    const { harness } = host;
    const automation = await createAgentAutomation(harness);

    const started = await harness.callRpcParsed(
      "automations_run",
      {
        projectId: PROJECT_ID,
        automationId: automation.id,
      },
      { schema: automationRunRpcResponseSchema },
    );

    expect(started.run.status).toBe("running");

    const reloaded = await harness.reload(
      plugin as unknown as Parameters<typeof harness.reload>[0],
    );

    const service = reloaded.harness.runService("automation-sweep");
    await vi.waitFor(async () => {
      const runs = automationRunListResponseSchema.parse(
        await reloaded.harness.callRpc("automations_runs", {
          projectId: PROJECT_ID,
          automationId: automation.id,
        }),
      ).runs;

      expect(runs[0]).toMatchObject({
        id: started.run.id,
        status: "succeeded",
      });
    });
    service.controller.abort();
    await service.done;

    const next = automationRunRpcResponseSchema.parse(
      await reloaded.harness.callRpc("automations_run", {
        projectId: PROJECT_ID,
        automationId: automation.id,
      }),
    );

    expect(next.run.id).not.toBe(started.run.id);
    expect(next.run.status).toBe("running");

    await reloaded.harness.dispose();
  });

  it("discovers a late-enrolled server host before dispatching a project script", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const host = await bootAutomationsPlugin();
    const { harness } = host;
    const source = project();
    source.sources[0]!.path = dirname(host.api.storage.database().name);
    harness.sdk.stub("projects.get", async () => source);

    const created = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "Late enrollment",
      "--in",
      "1m",
      "--script",
      "printf 'late enrollment OK'",
      "--interpreter",
      "sh",
      "--working-directory",
      "project",
      "--json",
    ]);

    expect(created.exitCode).toBe(0);

    const automation = automationDetailResponseSchema.parse(
      JSON.parse(created.stdout!),
    );

    let primaryHostId: string | null = null;
    harness.sdk.stub("system.config", () => ({ primaryHostId }));
    const initialCalls = harness.sdk.callsTo("system.config").length;
    const service = harness.runService("automation-sweep");

    try {
      await vi.waitFor(() =>
        expect(harness.sdk.callsTo("system.config")).toHaveLength(
          initialCalls + 1,
        ),
      );
      primaryHostId = "host_fake";
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.waitFor(
        async () => {
          const { runs } = await harness.callRpcParsed(
            "automations_runs",
            {
              projectId: PROJECT_ID,
              automationId: automation.id,
            },
            { schema: automationRunListResponseSchema },
          );

          expect(runs[0]).toMatchObject({
            status: "succeeded",
            output: expect.stringMatching(/(?:^|\n)late enrollment OK$/),
            exitCode: 0,
            error: null,
          });
        },
        { timeout: 5000 },
      );
      const calls = harness.sdk.callsTo("system.config").length;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(harness.sdk.callsTo("system.config")).toHaveLength(calls);
    } finally {
      service.controller.abort();
      await service.done;
      await harness.dispose();
    }
  });

  it("points a script's omnyo calls at the server the plugin runs in", async () => {
    const host = await bootAutomationsPlugin(
      undefined,
      undefined,
      "http://127.0.0.1:48886",
    );

    const { harness } = host;

    const created = await harness.runCli([
      "create",
      "--project",
      PROJECT_ID,
      "--name",
      "Server URL",
      "--in",
      "1h",
      "--script",
      'printf "%s" "$OMNYO_SERVER_URL"',
      "--interpreter",
      "sh",
      "--working-directory",
      "automation-storage",
      "--json",
    ]);

    expect(created.exitCode).toBe(0);

    const automation = automationDetailResponseSchema.parse(
      JSON.parse(created.stdout ?? ""),
    );

    const { completedRun, stop } = observeCompletedRun(host, automation.id);

    try {
      const started = await harness.callRpcParsed(
        "automations_run",
        {
          projectId: PROJECT_ID,
          automationId: automation.id,
        },
        { schema: automationRunRpcResponseSchema },
      );

      expect(await completedRun).toMatchObject({
        id: started.run.id,
        status: "succeeded",
        output: expect.stringMatching(/(?:^|\n)http:\/\/127\.0\.0\.1:48886$/),
      });
    } finally {
      stop();
      await harness.dispose();
    }
  });

  it("dispatches a due agent automation from one sweep tick and closes it from thread.idle", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const host = await bootAutomationsPlugin();
    const { harness } = host;

    const automation = await createAgentAutomation(harness, {
      name: "Sweep",
      trigger: { triggerType: "schedule", cron: "* * * * *", timezone: "UTC" },
    });

    vi.setSystemTime(new Date("2026-01-01T00:01:05.000Z"));
    const service = harness.runService("automation-sweep");
    await vi.waitFor(() =>
      expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(1),
    );
    service.controller.abort();
    await service.done;

    expect(harness.sdk.callsTo("threads.spawn")).toHaveLength(1);
    expect(harness.sdk.callsTo("threads.spawn")[0]?.[0]).toMatchObject({
      projectId: PROJECT_ID,
      prompt: expect.stringMatching(
        new RegExp(
          `^\\[omnyo automation due:${automation.id} · started .+\\]\\n\\nsummarize the inbox$`,
        ),
      ),
      title: "Sweep",
      origin: "plugin",
      originPluginId: "automations",
    });

    const runningRuns = (
      await harness.callRpcParsed(
        "automations_runs",
        {
          projectId: PROJECT_ID,
          automationId: automation.id,
        },
        { schema: automationRunListResponseSchema },
      )
    ).runs;

    expect(runningRuns).toHaveLength(1);
    expect(runningRuns[0]).toMatchObject({
      automationId: automation.id,
      status: "running",
      threadId: "thr_spawned",
      trigger: "schedule",
    });

    await harness.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "thr_spawned", projectId: PROJECT_ID }),
      lastAssistantText: null,
    });

    const closedRuns = (
      await harness.callRpcParsed(
        "automations_runs",
        {
          projectId: PROJECT_ID,
          automationId: automation.id,
        },
        { schema: automationRunListResponseSchema },
      )
    ).runs;

    expect(closedRuns[0]).toMatchObject({
      status: "succeeded",
      threadId: "thr_spawned",
    });
    expect(signalKinds(host)).toEqual(
      expect.arrayContaining([
        "automations-changed",
        "automation-runs-changed",
      ]),
    );

    await harness.dispose();
  });

  it("closes an idle run as skipped instead of succeeded when the latest turn/completed is interrupted", async () => {
    const { harness } = await bootAutomationsPlugin();

    harness.sdk.stub(
      "threads.events.list",
      async (args: { types?: string[] }) => {
        if (args.types?.includes("turn/completed")) {
          return [
            {
              seq: 11,
              type: "turn/completed",
              data: { status: "interrupted" },
            },
          ];
        }

        if (args.types?.includes("client/turn/requested")) {
          return [{ seq: 10, createdAt: 100, data: { requestId: "req_1" } }];
        }

        return [];
      },
    );

    const automation = await createAgentAutomation(harness, {
      name: "Interrupted sweep",
    });

    await harness.callRpcParsed(
      "automations_run",
      { projectId: PROJECT_ID, automationId: automation.id },
      { schema: automationRunRpcResponseSchema },
    );

    await harness.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "thr_spawned", projectId: PROJECT_ID }),
      lastAssistantText: null,
    });

    const runs = (
      await harness.callRpcParsed(
        "automations_runs",
        { projectId: PROJECT_ID, automationId: automation.id },
        { schema: automationRunListResponseSchema },
      )
    ).runs;

    expect(runs[0]).toMatchObject({
      status: "skipped",
      skipReason: "interrupted: the turn was stopped before completing",
      error: null,
      threadId: "thr_spawned",
    });
    expect(runs[0]?.status).not.toBe("succeeded");

    const detail = await harness.callRpcParsed(
      "automations_get",
      { projectId: PROJECT_ID, automationId: automation.id },
      { schema: automationDetailResponseSchema },
    );

    expect(detail).toMatchObject({
      enabled: true,
      lastRunStatus: "skipped",
      lastRunThreadId: "thr_spawned",
      lastError: null,
    });

    await harness.dispose();
  });

  it("closes an idle run as skipped when the latest turn request has no subsequent turn/completed", async () => {
    const { harness } = await bootAutomationsPlugin();

    harness.sdk.stub(
      "threads.events.list",
      async (args: { types?: string[] }) => {
        if (args.types?.includes("turn/completed")) {
          return [
            {
              seq: 5,
              type: "turn/completed",
              data: { status: "completed" },
            },
          ];
        }

        if (args.types?.includes("client/turn/requested")) {
          return [{ seq: 10, createdAt: 100, data: { requestId: "req_2" } }];
        }

        return [];
      },
    );

    const automation = await createAgentAutomation(harness, {
      name: "Unfinished turn",
    });

    await harness.callRpcParsed(
      "automations_run",
      { projectId: PROJECT_ID, automationId: automation.id },
      { schema: automationRunRpcResponseSchema },
    );

    await harness.emitThreadEvent("thread.idle", {
      thread: makeThreadResponse({ id: "thr_spawned", projectId: PROJECT_ID }),
      lastAssistantText: null,
    });

    const runs = (
      await harness.callRpcParsed(
        "automations_runs",
        { projectId: PROJECT_ID, automationId: automation.id },
        { schema: automationRunListResponseSchema },
      )
    ).runs;

    expect(runs[0]).toMatchObject({
      status: "skipped",
      skipReason: "interrupted: the turn ended without completing",
      error: null,
      threadId: "thr_spawned",
    });
    expect(runs[0]?.status).not.toBe("succeeded");

    await harness.dispose();
  });

  it("disables automations targeting a deleted thread", async () => {
    const { harness } = await bootAutomationsPlugin();

    const automation = await createAgentAutomation(harness, {
      name: "Thread target",
      targetThreadId: THREAD_ID,
    });

    await harness.emitThreadEvent("thread.deleted", {
      thread: makeThreadResponse({
        id: THREAD_ID,
        projectId: PROJECT_ID,
        deletedAt: Date.now(),
      }),
    });

    const disabled = await harness.callRpcParsed(
      "automations_get",
      {
        projectId: PROJECT_ID,
        automationId: automation.id,
      },
      { schema: automationDetailResponseSchema },
    );

    expect(disabled).toMatchObject({
      enabled: false,
      nextRunAt: null,
      lastError: "Target thread thr_target was deleted",
    });

    await harness.dispose();
  });

  it("dispose aborts the sweep service and poisons stale Omnyo handles", async () => {
    const { api, harness } = await bootAutomationsPlugin();
    const service = harness.runService("automation-sweep");

    await harness.dispose();
    await service.done;
    await expect(api.storage.kv.get("after-dispose")).rejects.toThrow(
      PluginContextStaleError,
    );
  });
});

describe("script owner execution", () => {
  const owner = {
    callerSurface: "app",
    experimental_callerUser: { userId: "owner", role: "owner" },
    experimental_humanActionContext: {
      sessionId: "machine-session",
      ownerKey: "workspace",
      expiresAt: Number.MAX_SAFE_INTEGER,
      ownerInteractive: true,
      ownerAdminInteractive: true,
    },
  } as const;

  async function machineFixture(fromChat = false) {
    const target = makeHostResponse({ id: "host_target", name: "Target" });
    const source = project();
    source.sources[0]!.hostId = target.id;
    source.sources[0]!.path = "/target/project";

    let host = createFakePluginHost({
      pluginId: "automations",
      settings: { scriptHostId: "host_default" },
      appUrl: "https://omnyo.private.invalid",
      sdk: {
        system: { config: async () => ({ primaryHostId: "host_primary" }) },
        projects: { get: async () => source, list: async () => [source] },
        threads: {
          get: async ({ threadId }) =>
            makeThreadResponse({ id: threadId, projectId: PROJECT_ID }),
        },
        hosts: {
          list: async () => [target, makeHostResponse({ id: "host_default" })],
        },
      },
      experimental_callHostRpc: async () => ({
        exitCode: 0,
        output: "ok",
        stderr: "",
        timedOut: false,
      }),
    });

    cleanups.add(() => host.harness.dispose());
    await plugin(host.api);

    const created = automationDetailResponseSchema.parse(
      await host.harness.callRpc("automations_create", {
        projectId: PROJECT_ID,
        name: "Machine choice",
        enabled: !fromChat,
        trigger: {
          triggerType: "schedule",
          cron: "* * * * *",
          timezone: "UTC",
        },
        origin: fromChat ? "agent" : "human",
        ...(fromChat ? { createdByThreadId: THREAD_ID } : {}),
        execution: {
          mode: "script",
          script: "echo reviewed",
          interpreter: "sh",
          workingDirectory: { type: "project" },
          env: { EXPLICIT: "fixture-value" },
        },
      }),
    );

    if (created.execution.mode !== "script") throw new Error("Missing script");
    const key = { projectId: PROJECT_ID, automationId: created.id };

    const details = async () => {
      const { execution } = automationDetailResponseSchema.parse(
        await host.harness.callRpc("automations_get", key, owner),
      );

      if (
        execution.mode !== "script" ||
        !execution.machineReview ||
        execution.machineReview === "verify-owner"
      )
        throw new Error("Missing review");

      return execution.machineReview;
    };

    const approval = async () => {
      const review = await details();

      const token = review.choices.find(
        (choice) => choice.id === target.id,
      )?.review;

      return {
        ...key,
        hostId: target.id,
        revision: review.revision,
        action: { type: "approve", review: token },
      };
    };

    const decide = (command: unknown) =>
      host.harness.callRpc("automation_script_machine", command, owner);

    const run = async () => {
      const listener = observeCompletedRun(host, created.id);

      try {
        await host.harness.callRpc("automations_run", key);

        return await listener.completedRun;
      } finally {
        listener.stop();
      }
    };

    return {
      get host() {
        return host;
      },
      async reload() {
        host = await host.harness.reload(plugin);
      },
      target,
      source,
      key,
      details,
      approval,
      decide,
      run,
      path: created.execution.storedScriptPath!,
    };
  }

  const scopedOwner = {
    ...owner,
    experimental_humanActionContext: {
      ...owner.experimental_humanActionContext,
      ownerAdminInteractive: false,
      scriptApprovalInteractive: "session",
    },
  } as const;

  async function requestFixture() {
    const f = await machineFixture(true);
    const { projectId, automationId } = f.key;

    const request = (threadId = THREAD_ID, hostId = f.target.id) =>
      f.host.harness.runCli(
        [
          "request-approval",
          automationId,
          "--project",
          projectId,
          "--machine",
          hostId,
          "--json",
        ],
        { threadId, projectId },
      );

    const list = async () =>
      scriptApprovalContract.automation_approvals.output.parse(
        await f.host.harness.callRpc("automation_approvals", {}, scopedOwner),
      ).requests;

    const decide = (row: Approval, action: "approve" | "decline" | "revoke") =>
      f.host.harness.callRpc(
        "automation_approval_decide",
        {
          id: row.id,
          review: row.review,
          action,
        },
        scopedOwner,
      );

    const pending = async () => {
      const result = await request();
      expect(result.exitCode, result.stderr).toBe(0);
      const row = (await list())[0]!;
      expect(row).toMatchObject({
        automationId,
        projectId,
        threadId: THREAD_ID,
        hostId: f.target.id,
        state: "pending",
        nextRunAt: null,
        runStatus: null,
        review: expect.any(String),
      });
      expect(JSON.parse(result.stdout)).toEqual({
        id: row.id,
        state: "pending",
      });

      return row;
    };

    return { f, request, pending, list, decide };
  }

  it("limits approval details and decisions to the signed-in owner app and the exact chat request", async () => {
    const { f, request, pending, list, decide } = await requestFixture();
    expect((await request("thr_other")).exitCode).not.toBe(0);
    expect((await request(THREAD_ID, "host_missing")).exitCode).not.toBe(0);
    expect(await list()).toHaveLength(0);
    const row = await pending();
    expect(await pending()).toEqual(row);
    expect(await list()).toHaveLength(1);
    expect(JSON.stringify(row)).not.toMatch(
      /fixture-value|echo reviewed|EXPLICIT/,
    );
    const { id, review } = row;

    const detail = await f.host.harness.callRpc(
      "automation_approval_detail",
      { id },
      scopedOwner,
    );

    expect(detail).toMatchObject({
      script: "echo reviewed",
      interpreter: "sh",
      workingDirectory: "/target/project",
      envKeys: ["EXPLICIT"],
    });
    expect(JSON.stringify(detail)).not.toContain("fixture-value");

    for (const context of [
      { ...owner, callerSurface: "cli" as const },
      { ...owner, callerSurface: "agent" as const },
      {
        ...owner,
        experimental_caller: { kind: "plugin" as const, pluginId: "other" },
      },
      { ...owner, experimental_callerUser: null },
      { ...owner, experimental_humanActionContext: null },
      {
        ...owner,
        experimental_humanActionContext: {
          ...owner.experimental_humanActionContext,
          ownerAdminInteractive: false,
        },
      },
      {
        ...owner,
        experimental_humanActionContext: {
          ...owner.experimental_humanActionContext,
          expiresAt: 1,
        },
      },
    ]) {
      await expect(
        f.host.harness.callRpc("automation_approvals", {}, context),
      ).rejects.toThrow();
      await expect(
        f.host.harness.callRpc("automation_approval_detail", { id }, context),
      ).rejects.toThrow();
      await expect(
        f.host.harness.callRpc(
          "automation_approval_decide",
          { id, action: "approve", review },
          context,
        ),
      ).rejects.toThrow();
    }

    await expect(
      f.host.harness.callRpc(
        "automation_approval_decide",
        { id, action: "approve", review },
        {
          ...owner,
          experimental_humanActionContext: {
            ...owner.experimental_humanActionContext,
            sessionId: "other",
          },
        },
      ),
    ).rejects.toThrow(/changed/);
    await expect(
      f.host.harness.callRpc("automations_run", f.key),
    ).rejects.toThrow(/Inbox/);
    await expect(
      f.host.harness.callRpc("automations_resume", f.key),
    ).rejects.toThrow(/Inbox/);
    await decide(row, "decline");
    expect((await list())[0]).toMatchObject({
      state: "declined",
      review: null,
    });
    await expect(decide(row, "approve")).rejects.toThrow();
    await expect(
      f.host.harness.callRpc("automations_run", f.key),
    ).rejects.toThrow(/Inbox/);
    expect(f.host.harness.experimental_hostRpcCalls).toHaveLength(0);

    const audit = f.host.api.storage
      .database()
      .prepare("SELECT * FROM script_approval_requests")
      .all();

    expect(JSON.stringify(audit)).not.toMatch(/fixture-value|echo reviewed/);
  });

  it("withdraws a pending decision when the originating chat is deleted", async () => {
    const { f, pending, list, decide } = await requestFixture();
    const row = await pending();
    await f.host.harness.emitThreadEvent("thread.deleted", {
      thread: makeThreadResponse({
        id: THREAD_ID,
        projectId: PROJECT_ID,
        deletedAt: Date.now(),
      }),
    });
    expect((await list())[0]).toMatchObject({ state: "changed", review: null });
    await expect(decide(row, "approve")).rejects.toThrow();
    expect(f.host.harness.experimental_hostRpcCalls).toHaveLength(0);
  });

  it("atomically starts once, resumes only the approved target after reload, and revokes even offline", async () => {
    const { f, pending, list, decide } = await requestFixture();
    const row = await pending();
    await f.reload();
    const listener = observeCompletedRun(f.host, f.key.automationId);

    try {
      const attempts = await Promise.allSettled([
        decide(row, "approve"),
        decide(row, "approve"),
      ]);

      expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
      expect(await listener.completedRun).toMatchObject({
        status: "succeeded",
        trigger: "manual",
      });
    } finally {
      listener.stop();
    }

    expect(f.host.harness.experimental_hostRpcCalls).toHaveLength(1);
    const approved = (await list())[0]!;
    expect(approved).toMatchObject({
      state: "approved",
      runStatus: "succeeded",
      nextRunAt: expect.any(Number),
    });
    expect(approved.nextRunAt).toBeGreaterThan(0);
    await expect(decide(row, "approve")).rejects.toThrow();
    await expect(
      f.host.harness.callRpc("automations_run", f.key),
    ).rejects.toThrow(/Inbox/);

    await f.reload();
    const db = f.host.api.storage.database();
    db.prepare("UPDATE automations SET next_run_at=? WHERE id=?").run(
      Date.now() - 1,
      f.key.automationId,
    );
    await f.host.harness.callRpc("automations_update", {
      ...f.key,
      trigger: {
        triggerType: "schedule",
        cron: row.cron,
        timezone: row.timezone,
      },
    });
    expect((await list())[0]!.nextRunAt).toBeLessThanOrEqual(Date.now());
    const scheduled = observeCompletedRun(f.host, f.key.automationId);
    const sweep = f.host.harness.runService("automation-sweep");

    try {
      expect(await scheduled.completedRun).toMatchObject({
        status: "succeeded",
        trigger: "schedule",
      });
    } finally {
      scheduled.stop();
      sweep.controller.abort();
      await sweep.done;
    }

    expect(f.host.harness.experimental_hostRpcCalls.at(-1)).toMatchObject({
      hostId: f.target.id,
      input: {
        content: "echo reviewed",
        workingDirectory: { type: "path", path: "/target/project" },
      },
    });
    f.target.status = "disconnected";
    await decide(approved, "revoke");
    expect((await list())[0]).toMatchObject({
      state: "revoked",
      nextRunAt: null,
    });
    expect(
      await f.host.harness.callRpc("automations_get", f.key),
    ).toMatchObject({ enabled: false, nextRunAt: null });
    await expect(
      f.host.harness.callRpc("automations_resume", f.key),
    ).rejects.toThrow(/Inbox/);
  });

  it("holds the request across transient outages and requires a new review after any scope changes", async () => {
    const { f, pending, list, decide } = await requestFixture();
    f.target.status = "disconnected";
    let row = await pending();
    await expect(decide(row, "approve")).rejects.toThrow();
    expect((await list())[0]).toMatchObject({
      state: "pending",
      unavailable: "Offline",
    });
    f.target.status = "connected";

    for (const change of [
      () => writeFile(f.path, "echo edited"),
      () =>
        f.host.harness.callRpc("automations_update", {
          ...f.key,
          script: { env: { EXPLICIT: "replacement" } },
        }),
      () =>
        f.host.harness.callRpc("automations_update", {
          ...f.key,
          trigger: {
            triggerType: "schedule",
            cron: "0 9 * * *",
            timezone: "UTC",
          },
        }),
      () => {
        f.source.sources[0]!.path = "/different";
      },
      () => {
        f.target.createdAt += 1;
      },
    ]) {
      await change();
      await expect(decide(row, "approve")).rejects.toThrow();
      expect((await list())[0]).toMatchObject({ state: "changed" });
      const next = await pending();
      expect(next.id).not.toBe(row.id);
      await expect(
        decide({ ...next, review: row.review }, "approve"),
      ).rejects.toThrow();
      row = next;
    }

    expect(f.host.harness.experimental_hostRpcCalls).toHaveLength(0);
  });

  it("pauses an approved script on scope change, retaining its exact first run status", async () => {
    const { f, pending, decide, list } = await requestFixture();
    const row = await pending();
    const listener = observeCompletedRun(f.host, f.key.automationId);

    try {
      await decide(row, "approve");
      expect(await listener.completedRun).toMatchObject({
        status: "succeeded",
      });
    } finally {
      listener.stop();
    }

    const db = f.host.api.storage.database();
    db.prepare(`INSERT INTO automation_runs
      (id,automation_id,run_mode,status,trigger,scheduled_for,started_at,finished_at)
      VALUES ('later',?,'script','failed','schedule',?,?,?)`).run(
      f.key.automationId,
      Date.now() + 1,
      Date.now() + 1,
      Date.now() + 2,
    );
    expect((await list())[0]).toMatchObject({
      state: "approved",
      runStatus: "succeeded",
    });
    await expect(
      f.host.harness.callRpc("automations_update", {
        ...f.key,
        script: { env: { EXPLICIT: "replacement" } },
      }),
    ).resolves.toMatchObject({ enabled: false, nextRunAt: null });
    expect((await list())[0]).toMatchObject({
      state: "changed",
      nextRunAt: null,
    });
    expect((await pending()).id).not.toBe(row.id);
    await expect(
      f.host.harness.callRpc("automations_resume", f.key),
    ).rejects.toThrow(/Inbox/);
    expect(f.host.harness.experimental_hostRpcCalls).toHaveLength(1);
  });

  it("rolls back approval, schedule and run claim together when activation fails", async () => {
    const { f, pending, decide, list } = await requestFixture();
    const row = await pending();
    const db = f.host.api.storage.database();
    db.exec(`CREATE TRIGGER reject_resume BEFORE UPDATE OF enabled ON automations
      WHEN NEW.enabled=1 BEGIN SELECT RAISE(ABORT,'resume failed'); END;`);
    await expect(decide(row, "approve")).rejects.toThrow(/resume failed/);
    expect((await list())[0]).toEqual(row);
    expect(db.prepare("SELECT * FROM script_machine_events").all()).toEqual([]);
    expect(db.prepare("SELECT * FROM automation_runs").all()).toEqual([]);
    expect(f.host.harness.experimental_hostRpcCalls).toHaveLength(0);
  });

  it("requires a verified owner app and rejects stale reviews, cross-target edits and replays", async () => {
    const f = await machineFixture();
    const command = await f.approval();
    expect(
      await f.host.harness.callRpc("automations_get", f.key),
    ).not.toHaveProperty("execution.machineReview");
    expect(
      await f.host.harness.callRpc("automations_get", f.key, {
        ...owner,
        experimental_humanActionContext: null,
      }),
    ).toHaveProperty("execution.machineReview", "verify-owner");

    for (const context of [
      { ...owner, callerSurface: "agent" as const },
      { ...owner, callerSurface: "cli" as const },
      { ...owner, experimental_callerUser: null },
      { ...owner, experimental_humanActionContext: null },
      {
        ...owner,
        experimental_humanActionContext: {
          ...owner.experimental_humanActionContext,
          ownerAdminInteractive: false,
        },
      },
      {
        ...owner,
        experimental_humanActionContext: {
          ...owner.experimental_humanActionContext,
          expiresAt: 1,
        },
      },
    ])
      await expect(
        f.host.harness.callRpc("automation_script_machine", command, context),
      ).rejects.toThrow();
    await expect(
      f.decide({ ...command, hostId: "host_default" }),
    ).rejects.toThrow();
    await expect(
      f.decide({ ...command, projectId: MISSING_PROJECT_ID }),
    ).rejects.toThrow();
    await writeFile(f.path, "echo new");
    await expect(f.decide(command)).rejects.toThrow(/changed/);
    const fresh = await f.approval();
    await f.decide(fresh);
    await expect(f.decide(fresh)).rejects.toThrow(/changed/);
    expect((await f.details()).state).toBe("approved");
    expect(f.host.harness.experimental_hostRpcCalls).toHaveLength(0);
  });

  it("allows revocation when machine discovery fails and never dispatches on an unknown host", async () => {
    const f = await machineFixture();
    await f.decide(await f.approval());
    f.host.harness.sdk.stub("hosts.list", () => {
      throw new Error("Unavailable");
    });
    const before = await f.details();
    expect(before.error).toContain("Could not load machines");
    expect(await f.run()).toMatchObject({ status: "skipped" });
    await f.decide({
      ...f.key,
      hostId: f.target.id,
      revision: before.revision,
      action: { type: "revoke" },
    });
    expect((await f.details()).history.map((event) => event.state)).toEqual([
      "revoked",
      "approved",
    ]);
    expect(f.host.harness.experimental_hostRpcCalls).toHaveLength(0);
  });

  it("persists approval across reload, dispatches scheduled and manual runs on the approved machine and skips offline or revoked jobs", async () => {
    const f = await machineFixture();
    await f.decide(await f.approval());
    await f.reload();
    const db = f.host.api.storage.database();
    db.prepare("UPDATE automations SET next_run_at=? WHERE id=?").run(
      Date.now() - 1,
      f.key.automationId,
    );
    const listener = observeCompletedRun(f.host, f.key.automationId);
    const service = f.host.harness.runService("automation-sweep");

    try {
      expect(await listener.completedRun).toMatchObject({
        trigger: "schedule",
        status: "succeeded",
      });
    } finally {
      listener.stop();
      service.controller.abort();
      await service.done;
    }

    expect(await f.run()).toMatchObject({
      trigger: "manual",
      status: "succeeded",
    });
    expect(f.host.harness.experimental_hostRpcCalls).toHaveLength(2);

    for (const call of f.host.harness.experimental_hostRpcCalls)
      expect(call).toMatchObject({
        hostId: "host_target",
        input: {
          content: "echo reviewed",
          interpreter: "sh",
          env: { EXPLICIT: "fixture-value" },
          workingDirectory: { type: "path", path: "/target/project" },
        },
      });
    f.target.status = "disconnected";
    expect(await f.run()).toMatchObject({
      status: "skipped",
      skipReason: expect.stringMatching(/Offline/),
    });
    const before = await f.details();
    await f.decide({
      ...f.key,
      hostId: f.target.id,
      revision: before.revision,
      action: { type: "revoke" },
    });
    f.target.status = "connected";
    expect(await f.run()).toMatchObject({
      status: "skipped",
      skipReason: expect.stringMatching(/revoked/),
    });
    expect(f.host.harness.experimental_hostRpcCalls).toHaveLength(2);
    expect(
      db
        .prepare(
          "SELECT state,owner_id,host_id FROM script_machine_events ORDER BY revision",
        )
        .all(),
    ).toEqual(
      ["approved", "revoked"].map((state) => ({
        state,
        owner_id: "owner",
        host_id: "host_target",
      })),
    );
  });

  it("holds edited scripts, changed environment values, working paths and trigger updates without using the default machine", async () => {
    const f = await machineFixture();

    const changes = [
      () => writeFile(f.path, "echo changed"),
      () =>
        f.host.harness.callRpc("automations_update", {
          ...f.key,
          script: { env: { EXPLICIT: "new-value" } },
        }),
      () =>
        f.host.harness.callRpc("automations_update", {
          ...f.key,
          script: { timeoutMs: 10000 },
        }),
      () =>
        f.host.harness.callRpc("automations_update", {
          ...f.key,
          trigger: {
            triggerType: "schedule",
            cron: "*/5 * * * *",
            timezone: "UTC",
          },
        }),
      () => {
        f.source.sources[0]!.path = "/target/changed";
      },
    ];

    for (const change of changes) {
      await f.decide(await f.approval());
      await change();
      expect(await f.run()).toMatchObject({
        status: "skipped",
        skipReason: expect.stringMatching(/changed/),
      });
      expect((await f.details()).state).toBe("changed");
    }

    expect(f.host.harness.experimental_hostRpcCalls).toHaveLength(0);

    const audit = f.host.api.storage
      .database()
      .prepare("SELECT * FROM script_machine_events")
      .all();

    expect(JSON.stringify(audit)).not.toMatch(
      /fixture-value|new-value|echo changed/,
    );
  });

  it("routes stored scripts through the configured owner and preserves process controls", async () => {
    const root = await realpath(tempDirs.create());

    const ownerData = join(root, "owner-data");
    const ownerTemp = join(root, "owner-temp");
    const ownerCwd = join(root, "owner-workspace");
    await Promise.all(
      [ownerData, ownerTemp, ownerCwd].map((path) => mkdir(path)),
    );

    let owner:
      | ReturnType<
          typeof experimental_createHostEntryHarness<
            typeof automationScriptHostContract,
            {}
          >
        >
      | undefined;

    let refuseOwner = false;
    vi.stubEnv("OMNYO_AUTOMATION_TEST_TOKEN", "fixture-only");

    const host = createFakePluginHost({
      pluginId: "automations",
      settings: { scriptHostId: "host_owner" },
      appUrl: "https://omnyo.private.invalid",
      sdk: {
        system: { config: async () => ({ primaryHostId: "host_coordinator" }) },
        projects: {
          get: async () => ({
            ...project(),
            sources: [
              { type: "local_path", hostId: "host_owner", path: ownerCwd },
            ],
          }),
          list: async () => [project()],
        },
      },
      experimental_callHostRpc: async (call) => {
        expect(call.hostId).toBe("host_owner");

        if (refuseOwner) throw new Error("Owner is offline");

        const { default: entry } = await import(
          new URL("./host.js", import.meta.url).href
        );

        owner ??= experimental_createHostEntryHarness<
          typeof automationScriptHostContract,
          {}
        >(entry, {
          experimental_paths: { dataDir: ownerData, tempDir: ownerTemp },
        });

        return owner.experimental_call(
          "executeStoredScript",
          automationScriptHostContract.executeStoredScript.input.parse(
            call.input,
          ),
          { signal: call.signal },
        );
      },
    });

    try {
      await plugin(host.api);

      const runScript = async (
        script: string,
        workingDirectory:
          | { type: "path"; path: string }
          | { type: "automation-storage" }
          | { type: "project" },
        timeoutMs = 2000,
      ) => {
        const created = automationDetailResponseSchema.parse(
          await host.harness.callRpc("automations_create", {
            projectId: PROJECT_ID,
            name: "Owner process fixture",
            enabled: false,
            trigger: oneShotTrigger(),
            origin: "human",
            execution: {
              mode: "script",
              script,
              interpreter: "bash",
              timeoutMs,
              env: { EXPLICIT_ENV: "kept" },
              workingDirectory,
            },
          }),
        );

        const started = automationRunRpcResponseSchema.parse(
          await host.harness.callRpc("automations_run", {
            projectId: PROJECT_ID,
            automationId: created.id,
          }),
        );

        let closed:
          | ReturnType<
              typeof automationRunListResponseSchema.parse
            >["runs"][number]
          | undefined;

        await expect
          .poll(
            async () => {
              const listed = automationRunListResponseSchema.parse(
                await host.harness.callRpc("automations_runs", {
                  projectId: PROJECT_ID,
                  automationId: created.id,
                }),
              );

              closed = listed.runs.find((run) => run.id === started.run.id);

              return closed?.status;
            },
            { timeout: 5000 },
          )
          .toMatch(/^(succeeded|failed|skipped)$/u);
        expect(closed).toBeDefined();

        return { created, run: closed! };
      };

      const body =
        'printf "cwd=%s\\nexplicit=%s\\nserver=%s\\nautomation=%s\\nrun=%s\\nproject=%s\\nfile=%s\\n" "$PWD" "$EXPLICIT_ENV" "$OMNYO_SERVER_URL" "$OMNYO_AUTOMATION_ID" "$OMNYO_AUTOMATION_RUN_ID" "$OMNYO_PROJECT_ID" "$(basename "$0")"\nif [ -n "$OMNYO_AUTOMATION_TEST_TOKEN" ]; then printf "ambient=present\\n"; else printf "ambient=absent\\n"; fi\n';

      const first = await runScript(body, { type: "path", path: ownerCwd });
      expect(host.harness.experimental_hostRpcCalls).toHaveLength(1);
      expect(first.run.status).toBe("succeeded");
      expect(first.run.output).toContain("cwd=" + ownerCwd);
      expect(first.run.output).toContain("explicit=kept");
      expect(first.run.output).toContain("ambient=absent");
      expect(first.run.output).toContain(
        "server=https://omnyo.private.invalid",
      );
      expect(first.run.output).toContain("automation=" + first.created.id);
      expect(first.run.output).toContain("run=" + first.run.id);
      expect(first.run.output).toContain("project=" + PROJECT_ID);
      expect(first.run.output).toContain(
        "file=" +
          basename(
            first.created.execution.mode === "script"
              ? (first.created.execution.storedScriptPath ?? "script.sh")
              : "script.sh",
          ),
      );

      const firstPayload =
        automationScriptHostContract.executeStoredScript.input.parse(
          host.harness.experimental_hostRpcCalls[0]!.input,
        );

      const stable =
        automationScriptHostContract.executeStoredScript.input.parse({
          ...firstPayload,
          scriptFile: "stable.mjs",
          interpreter: "node",
          content:
            'import { readFileSync, writeFileSync } from "node:fs";\nconst state = new URL("./retained-state.txt", import.meta.url);\nlet previous = ""; try { previous = readFileSync(state, "utf8"); } catch (error) { if (error.code !== "ENOENT") throw error; }\nwriteFileSync(state, previous + "x");\nconsole.log(previous + "x");\n',
        });

      const stableFirst = await owner!.experimental_call(
        "executeStoredScript",
        stable,
      );

      const stableSecond = await owner!.experimental_call(
        "executeStoredScript",
        stable,
      );

      expect(stableFirst.output).toContain("x");
      expect(stableSecond.output).toContain("xx");
      const ownerScriptDir = join(ownerData, "scripts", first.created.id);
      expect(
        await readFile(join(ownerScriptDir, "retained-state.txt"), "utf8"),
      ).toBe("xx");
      expect(await readFile(join(ownerScriptDir, "stable.mjs"), "utf8")).toBe(
        stable.content,
      );

      const storage = await runScript('printf "cwd=%s\\n" "$PWD"\n', {
        type: "automation-storage",
      });

      expect(storage.run.output).toContain("cwd=" + join(ownerData, "scripts"));

      const projectRun = await runScript('printf "cwd=%s\\n" "$PWD"\n', {
        type: "project",
      });

      expect(projectRun.run.output).toContain("cwd=" + ownerCwd);

      const failed = await runScript(
        'printf "kept-output\\n"; printf "owner-error\\n" >&2; exit 7\n',
        { type: "path", path: ownerCwd },
      );

      expect(failed.run.status).toBe("failed");
      expect(failed.run.exitCode).toBe(7);
      expect(failed.run.output).toContain("kept-output");
      expect(failed.run.error).toContain("owner-error");

      const timed = await runScript(
        'sleep 30 &\nchild=$!\nprintf "child=%s\\n" "$child"\nwait "$child"\n',
        { type: "path", path: ownerCwd },
        80,
      );

      expect(timed.run.status).toBe("failed");
      expect(timed.run.error).toBe("Script timed out");
      const child = Number(/child=(\d+)/u.exec(timed.run.output ?? "")?.[1]);
      expect(Number.isSafeInteger(child)).toBe(true);
      await expect
        .poll(
          () => {
            try {
              process.kill(child, 0);

              return true;
            } catch {
              return false;
            }
          },
          { timeout: 3000 },
        )
        .toBe(false);
      refuseOwner = true;

      const offline = await runScript('printf "must-not-run-locally\\n"\n', {
        type: "path",
        path: ownerCwd,
      });

      expect(offline.run.status).toBe("failed");
      expect(offline.run.error).toContain("Owner is offline");
      expect(offline.run.output).toBeNull();
      refuseOwner = false;
      const payload = firstPayload;
      await expect(
        owner!.experimental_call("executeStoredScript", {
          ...payload,
          scriptFile: "../outside.sh",
        }),
      ).rejects.toThrow();
      const abort = new AbortController();
      const childFile = join(root, "cancel-child.pid");

      const cancelling = owner!.experimental_call(
        "executeStoredScript",
        {
          ...payload,
          content:
            "sleep 30 &\nchild=$!\nprintf '%s' \"$child\" > '" +
            childFile +
            '\'\nwait "$child"\n',
        },
        { signal: abort.signal },
      );

      void cancelling.catch(() => undefined);
      await expect
        .poll(() => readFile(childFile, "utf8").catch(() => ""), {
          timeout: 3000,
        })
        .not.toBe("");
      abort.abort();
      await expect(cancelling).rejects.toThrow();
      const cancelledChild = Number(await readFile(childFile, "utf8"));
      await expect
        .poll(
          () => {
            try {
              process.kill(cancelledChild, 0);

              return true;
            } catch {
              return false;
            }
          },
          { timeout: 3000 },
        )
        .toBe(false);
      expect(await readdir(ownerTemp)).toEqual([]);
      expect([...host.harness.registrations.rpcMethods].sort()).toEqual(
        rpcMethods,
      );
      console.info(
        JSON.stringify({
          proof: "automation-script-owner",
          hostCalls: host.harness.experimental_hostRpcCalls.length,
          explicitPathAndProject: true,
          hostStorage: true,
          explicitEnvAndIds: true,
          inheritedOmnyoEnvironmentExcluded: true,
          exitOutputTimeoutAndCancellation: true,
          temporaryScriptsClosed: true,
          hostMethodPrivate: true,
          noLocalFallback: true,
        }),
      );
    } finally {
      await owner?.experimental_dispose();
      vi.unstubAllEnvs();
    }
  }, 20000);

  it("validates CLI project context, unknown flags, and --json error formatting", async () => {
    const { harness } = await bootAutomationsPlugin();

    const help = await harness.runCli(["--help"]);

    expect(help.exitCode).toBe(0);
    expect(help.stdout).toContain("automation");

    const missingProject = await harness.runCli(["list"]);

    expect(missingProject.exitCode).not.toBe(0);
    expect(missingProject.stderr).toContain("project");

    const emptyList = await harness.runCli([
      "list",
      "--project",
      PROJECT_ID,
      "--json",
    ]);

    expect(emptyList.exitCode).toBe(0);
    expect(JSON.parse(emptyList.stdout)).toEqual([]);

    const missingGet = await harness.runCli(["get", "missing-id", "--json"]);

    expect(missingGet.exitCode).not.toBe(0);

    const unknown = await harness.runCli(["nonexistent-subcommand"]);

    expect(unknown.exitCode).not.toBe(0);
  });
});
