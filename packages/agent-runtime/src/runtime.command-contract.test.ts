import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promptTextInput } from "./test/prompt-input.js";
import { UNSOLICITED_TURN_THREAD_ID_ENV } from "./test/bridges/unsolicited-turn-bridge.js";
import {
  createRuntimeHarnessContext,
  createScriptedEchoLaunch,
  fullRuntimeOptions,
  resumeDefaultThread,
  runPromptTurn,
  scriptedEchoProcessEnv,
  startDefaultThread,
  steerPromptTurn,
  wait,
  waitForRuntimeThreadEvent,
  waitForThreadTurnCompleted,
  waitForThreadTurnStarted,
  type CreateScriptedEchoLaunchOptions,
  type LaunchBoundAgentRuntime,
} from "./test/runtime-test-harness.js";
import type { AgentRuntime, AgentRuntimeOptions } from "./types.js";

const missingProviderThreadId = "t-missing";

const missingProviderThreadIdError =
  /No provider thread id available for t-missing/;

const acpLaunchSpec = {
  displayName: "Custom ACP",
  command: "custom-agent",
  args: ["serve"],
  env: { CUSTOM_AGENT_TOKEN: "token" },
};

const unsolicitedTurnBridgeModulePath = fileURLToPath(
  new URL("./test/bridges/unsolicited-turn-bridge.ts", import.meta.url),
);

const registerMissingProviderThread = (runtime: LaunchBoundAgentRuntime) =>
  expect(
    resumeDefaultThread(runtime, "", {
      threadId: missingProviderThreadId,
      providerThreadId: undefined,
    }),
  ).rejects.toThrow(missingProviderThreadIdError);

describe("createAgentRuntime command contracts", () => {
  let tmpDir: string;
  const runtimes: AgentRuntime[] = [];

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "omnyo-runtime-test-"));
  });

  afterEach(async () => {
    await Promise.all(runtimes.splice(0).map((r) => r.shutdown()));
    rmSync(tmpDir, { recursive: true, force: true });
  });

  const setup = (
    runtime?: Omit<Partial<AgentRuntimeOptions>, "workspacePath">,
    launch?: CreateScriptedEchoLaunchOptions,
  ) =>
    createRuntimeHarnessContext({
      workspacePath: tmpDir,
      runtimes,
      runtime: {
        onToolCall: async () => ({
          contentItems: [{ type: "inputText", text: "ok" }],
          success: true,
        }),
        ...runtime,
      },
      launch,
    });

  it.each(["thread/start", "thread/fork"] as const)(
    "passes the same catalog to %s and its initial turn",
    async (method) => {
      const { record, runtime } = setup();
      await startDefaultThread(runtime, {
        clientRequestId: "creq_222222223n",
        input: [promptTextInput({ text: "hello" })],
        catalogRevision: "cat_initial",
        ...(method === "thread/fork"
          ? { fork: { sourceProviderThreadId: "prov-source" } }
          : {}),
      });

      for (const request of [method, "turn/start"] as const) {
        expect(record.last(request)?.params).toMatchObject({
          catalogRevision: "cat_initial",
        });
      }
    },
  );

  it("refreshes a resumed provider's catalog on a later callback without replaying the turn", async () => {
    const { events, record, runtime } = setup({
      onInteractiveRequest: async () => ({
        decision: "deny",
        grantedPermissions: null,
      }),
    });

    const thread = { events, runtime, threadId: "t1", providerId: "fake" };

    await resumeDefaultThread(runtime, "provider-resume", {
      catalogRevision: "cat_before",
    });
    await runPromptTurn(runtime, "approve_after_steer:command", {
      catalogRevision: "cat_before",
    });

    const { turnId } = await waitForThreadTurnStarted(thread);
    await steerPromptTurn(runtime, turnId, "continue", {
      catalogRevision: "cat_steer",
    });
    await waitForThreadTurnCompleted({ ...thread, turnId });
    await runPromptTurn(runtime, "terminal exited", {
      catalogRevision: "cat_after",
    });

    expect(record.last("thread/resume")?.params).toMatchObject({
      catalogRevision: "cat_before",
    });
    expect(record.last("turn/steer")?.params).toMatchObject({
      catalogRevision: "cat_steer",
    });
    expect(
      record
        .read()
        .filter((entry) => entry.method === "turn/start")
        .map((entry) => entry.params),
    ).toMatchObject([
      { catalogRevision: "cat_before" },
      { catalogRevision: "cat_after" },
    ]);
  });

  it("passes runtime workspace-write roots to the provider as provider options", async () => {
    const additionalWorkspaceWriteRoots = [
      "/repo/.git/worktrees/bb13",
      "/repo/.git/objects",
    ];

    const { record, runtime } = setup({ additionalWorkspaceWriteRoots });

    await runtime.listModels({ providerId: "fake" });
    await startDefaultThread(runtime);
    expect(record.last("model/list")?.params).toEqual({
      providerOptions: { additionalWorkspaceWriteRoots },
    });
    expect(record.last("thread/start")?.params).toMatchObject({
      threadId: "t1",
      cwd: tmpDir,
      options: { providerOptions: { additionalWorkspaceWriteRoots } },
    });
  });

  it("updates additionalWorkspaceWriteRoots for an already-started provider", async () => {
    const { record, runtime } = setup({
      additionalWorkspaceWriteRoots: ["/repo/.git"],
    });

    await startDefaultThread(runtime);

    runtime.updateAdditionalWorkspaceWriteRoots([
      "/repo/.git",
      "/home/alex/scratch/omnyo/11111111-1111-4111-8111-111111111111--managed-cleanup",
    ]);

    await runtime.listModels({ providerId: "fake" });
    await runPromptTurn(runtime, "hi", {
      options: {
        ...fullRuntimeOptions,
        permissionMode: "auto",
        permissionScope: "workspace",
        approvalReviewer: "automatic",
        permissionEscalation: "ask",
        providerOptions: {},
      },
    });

    expect(record.last("model/list")?.params).toEqual({
      providerOptions: {
        additionalWorkspaceWriteRoots: [
          "/repo/.git",
          "/home/alex/scratch/omnyo/11111111-1111-4111-8111-111111111111--managed-cleanup",
        ],
      },
    });
    expect(record.last("turn/start")?.params).toMatchObject({
      threadId: "t1",
      options: {
        providerOptions: {
          additionalWorkspaceWriteRoots: [
            "/repo/.git",
            "/home/alex/scratch/omnyo/11111111-1111-4111-8111-111111111111--managed-cleanup",
          ],
        },
      },
    });

    runtime.updateAdditionalWorkspaceWriteRoots([]);
    await runtime.listModels({ providerId: "fake" });
    expect(record.last("model/list")?.params).toEqual({});
  });

  it("sends a model list's contributed environment with server paths expanded", async () => {
    const { record, runtime } = setup({
      shellEnv: { OMNYO_SERVER_URL: "http://127.0.0.1:38886" },
    });

    await runtime.listModels({
      providerId: "fake",
      selectedModel: "acme/beta",
      contributedEnv: [
        {
          name: "CODEX_OPENAI_BASE_URL",
          value: { serverPath: "/api/v1/plugins/account-pool/http/v1" },
          source: { plugin: "account-pool" },
          reason: "Routed through the Account Pooler hub",
        },
        {
          name: "CODEX_POOL_AUTH_TOKEN",
          value: "pool-test-token",
          source: { plugin: "account-pool" },
          reason: "Account Pooler hub token for this machine",
        },
      ],
    });
    expect(record.last("model/list")?.params).toEqual({
      selectedModel: "acme/beta",
      envVars: {
        CODEX_OPENAI_BASE_URL:
          "http://127.0.0.1:38886/api/v1/plugins/account-pool/http/v1",
        CODEX_POOL_AUTH_TOKEN: "pool-test-token",
      },
    });
  });

  it("passes a provider's declared launch spec on model list, start, and resume", async () => {
    const { record, runtime } = setup();

    const bridgeLaunch = createScriptedEchoLaunch({
      providerOptions: { acpLaunchSpec },
    });

    await runtime.listModels({ providerId: "acp-custom", bridgeLaunch });
    await startDefaultThread(runtime, {
      bridgeLaunch,
      threadId: "t-start",
      providerId: "acp-custom",
    });
    await resumeDefaultThread(runtime, "provider-resume", {
      bridgeLaunch,
      threadId: "t-resume",
      providerId: "acp-custom",
    });
    expect(record.last("model/list")?.params).toEqual({
      providerOptions: { acpLaunchSpec },
    });
    expect(record.last("thread/start")?.params).toMatchObject({
      threadId: "t-start",
      options: { providerOptions: { acpLaunchSpec } },
    });
    expect(record.last("thread/resume")?.params).toMatchObject({
      threadId: "t-resume",
      providerThreadId: "provider-resume",
      options: { providerOptions: { acpLaunchSpec } },
    });
  });

  it("launches the caller's bridge for archive and unarchive", async () => {
    const { record, runtime } = setup();

    const bridgeLaunch = createScriptedEchoLaunch({
      pluginId: "provider-graduated",
    });

    await runtime.archiveThread({
      bridgeLaunch,
      threadId: "t-archive-bridge",
      providerId: "graduated",
      providerThreadId: "provider-explicit",
    });
    await runtime.unarchiveThread({
      bridgeLaunch,
      threadId: "t-archive-bridge",
      providerId: "graduated",
      providerThreadId: "provider-explicit",
    });
    const requests = record.read();
    expect(requests.filter((e) => e.method === "initialize")).toHaveLength(2);
    expect(requests).toContainEqual({
      method: "thread/archive",
      params: {
        threadId: "t-archive-bridge",
        providerThreadId: "provider-explicit",
      },
    });
    expect(requests).toContainEqual({
      method: "thread/unarchive",
      params: {
        threadId: "t-archive-bridge",
        providerThreadId: "provider-explicit",
      },
    });
  });

  it("uses a new provider process cache entry when the declared launch spec changes", async () => {
    const { record, runtime } = setup();

    for (const marker of ["first", "second"]) {
      await runtime.listModels({
        providerId: "acp-custom",
        bridgeLaunch: createScriptedEchoLaunch({
          providerOptions: {
            acpLaunchSpec: { ...acpLaunchSpec, env: { CACHE_MARKER: marker } },
          },
        }),
      });
    }

    const requests = record.read();
    expect(requests.filter((e) => e.method === "initialize")).toHaveLength(2);
    expect(
      requests.filter((e) => e.method === "model/list").map((e) => e.params),
    ).toEqual([
      {
        providerOptions: {
          acpLaunchSpec: { ...acpLaunchSpec, env: { CACHE_MARKER: "first" } },
        },
      },
      {
        providerOptions: {
          acpLaunchSpec: { ...acpLaunchSpec, env: { CACHE_MARKER: "second" } },
        },
      },
    ]);
  }, 30_000);

  it("prefixes provider rename titles and normalizes provider title events", async () => {
    const { events, record, runtime } = setup();

    await startDefaultThread(runtime);
    await runtime.renameThread({ threadId: "t1", title: "New Title" });
    await waitForRuntimeThreadEvent({
      events,
      label: "normalized provider title event",
      predicate: (e) =>
        e.type === "thread/name/updated" &&
        e.threadId === "t1" &&
        e.threadName === "New Title",
      runtime,
      threadId: "t1",
    });
    expect(record.last("thread/name/set")?.params).toEqual({
      threadId: "t1",
      providerThreadId: "prov-1",
      title: "[omnyo] New Title",
    });
    expect(events).not.toContainEqual(
      expect.objectContaining({
        threadName: "[omnyo] New Title",
        type: "thread/name/updated",
      }),
    );
  });

  it("does not retry a rename: the bridge owns the not-ready-rollout ladder", async () => {
    const { record, runtime } = setup(undefined, {
      scripted: {
        failMethods: [
          {
            method: "thread/name/set",
            message:
              "failed to set thread name: rollout at /tmp/new-rollout.jsonl is empty",
            times: 1,
          },
        ],
      },
    });

    await startDefaultThread(runtime, { providerId: "codex" });
    await expect(
      runtime.renameThread({ threadId: "t1", title: "New Title" }),
    ).rejects.toThrow(/rollout at .+ is empty/i);
    expect(
      record.read().filter((e) => e.method === "thread/name/set"),
    ).toHaveLength(1);
  });

  it("rejects unsupported thread rename instead of silently succeeding", async () => {
    const { record, runtime } = setup(undefined, {
      capabilities: { supportsThreadRename: false },
    });

    await startDefaultThread(runtime);
    await expect(
      runtime.renameThread({ threadId: "t1", title: "New Title" }),
    ).rejects.toThrow(/does not support thread rename/);
    expect(record.last("thread/name/set")).toBeUndefined();
  });

  it.each([
    { reportedCleared: true, label: "confirms success" },
    { reportedCleared: false, label: "reconciles a stale failure" },
  ])(
    "$label after a provider persists a delayed Goal clear",
    async ({ reportedCleared }) => {
      const { events, record, runtime } = setup(undefined, {
        scripted: {
          goalClearNotifyDelayMs: 600,
          goalClearReportsCleared: reportedCleared,
        },
      });

      await startDefaultThread(runtime, { threadId: "t-goal" });
      let settled = false;
      const clearPromise = runtime.clearThreadGoal({ threadId: "t-goal" });

      void clearPromise.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      await vi.waitFor(() => {
        expect(record.last("thread/goal/clear")).toBeDefined();
      });
      await wait(100);
      expect(settled).toBe(false);
      await expect(clearPromise).resolves.toEqual({ cleared: true });
      expect(events).toContainEqual(
        expect.objectContaining({
          threadId: "t-goal",
          type: "thread/extensionState/updated",
          kind: "provider-codex/goal",
          payload: null,
        }),
      );
    },
    10_000,
  );

  it("rejects thread resume when providerThreadId cannot be resolved", async () => {
    const { record, runtime } = setup();

    await registerMissingProviderThread(runtime);
    expect(record.last("thread/resume")).toBeUndefined();
  });

  it("rejects turn start when providerThreadId cannot be resolved", async () => {
    const { record, runtime } = setup();

    await registerMissingProviderThread(runtime);
    await expect(
      runPromptTurn(runtime, "hello", { threadId: missingProviderThreadId }),
    ).rejects.toThrow(missingProviderThreadIdError);
    expect(record.last("turn/start")).toBeUndefined();
  });

  it("rejects thread rename when providerThreadId cannot be resolved", async () => {
    const { record, runtime } = setup();

    await registerMissingProviderThread(runtime);
    await expect(
      runtime.renameThread({
        threadId: missingProviderThreadId,
        title: "New Title",
      }),
    ).rejects.toThrow(missingProviderThreadIdError);
    expect(record.last("thread/name/set")).toBeUndefined();
  });

  it("propagates a bridge's archive and unarchive rejections verbatim", async () => {
    const { record, runtime } = setup({
      env: scriptedEchoProcessEnv({
        failMethods: [
          {
            method: "thread/archive",
            message: "no rollout found for thread id provider-explicit",
          },
          {
            method: "thread/unarchive",
            message:
              "no archived rollout found for thread id provider-explicit",
          },
        ],
      }),
    });

    const bridgeLaunch = createScriptedEchoLaunch();

    await expect(
      runtime.archiveThread({
        bridgeLaunch,
        threadId: "t-archive-rejected",
        providerId: "fake",
        providerThreadId: "provider-explicit",
      }),
    ).rejects.toThrow("no rollout found for thread id provider-explicit");
    await expect(
      runtime.unarchiveThread({
        bridgeLaunch,
        threadId: "t-archive-rejected",
        providerId: "fake",
        providerThreadId: "provider-explicit",
      }),
    ).rejects.toThrow(
      "no archived rollout found for thread id provider-explicit",
    );
    expect(record.last("thread/archive")).toBeDefined();
    expect(record.last("thread/unarchive")).toBeDefined();
  });

  it("unarchives Codex sessions before retrying a resume", async () => {
    const { record, runtime } = setup(undefined, {
      scripted: { archivedSession: true },
    });

    await expect(
      resumeDefaultThread(runtime, "prov-archived-resume", {
        providerId: "codex",
        threadId: "t-archived-resume",
      }),
    ).resolves.toEqual({ providerThreadId: "prov-archived-resume" });
    const requests = record.read();
    expect(requests).toContainEqual({
      method: "thread/unarchive",
      params: {
        threadId: "t-archived-resume",
        providerThreadId: "prov-archived-resume",
      },
    });
    expect(requests.filter((e) => e.method === "thread/resume")).toHaveLength(
      2,
    );
  });

  it("reports the archived-session error when unarchiving fails", async () => {
    const { record, runtime } = setup(
      { env: scriptedEchoProcessEnv({ unarchiveFails: true }) },
      { scripted: { archivedSession: true } },
    );

    await expect(
      resumeDefaultThread(runtime, "prov-unarchive-fails", {
        providerId: "codex",
        threadId: "t-unarchive-fails",
      }),
    ).rejects.toThrow(/session prov-unarchive-fails is archived/);
    const requests = record.read();
    expect(requests).toContainEqual({
      method: "thread/unarchive",
      params: {
        threadId: "t-unarchive-fails",
        providerThreadId: "prov-unarchive-fails",
      },
    });
    expect(requests.filter((e) => e.method === "thread/resume")).toHaveLength(
      1,
    );
  });

  it("keeps the archived-session error when the provider exits mid-recovery", async () => {
    const { runtime } = setup(undefined, {
      scripted: { archivedSession: true, exitAfterArchivedError: true },
    });

    await expect(
      resumeDefaultThread(runtime, "prov-exit-recovery", {
        providerId: "codex",
        threadId: "t-exit-recovery",
      }),
    ).rejects.toThrow(/session prov-exit-recovery is archived/);
  });

  it("rejects turn steer when providerThreadId cannot be resolved", async () => {
    const { events, runtime } = setup(
      { env: { [UNSOLICITED_TURN_THREAD_ID_ENV]: missingProviderThreadId } },
      {
        modulePath: unsolicitedTurnBridgeModulePath,
        pluginId: "provider-unsolicited-turn",
      },
    );

    await registerMissingProviderThread(runtime);

    const { turnId } = await waitForThreadTurnStarted({
      events,
      label: "synthetic active turn without provider identity",
      providerId: "fake",
      runtime,
      threadId: missingProviderThreadId,
      timeoutMs: 1000,
    });

    expect(runtime.getActiveTurnId(missingProviderThreadId)).toBe(turnId);
    await expect(
      steerPromptTurn(runtime, turnId, "steer", {
        threadId: missingProviderThreadId,
      }),
    ).rejects.toThrow(missingProviderThreadIdError);
  });

  it("rejects unsupported execution options before they reach the provider", async () => {
    const { record, runtime } = setup();

    await expect(
      startDefaultThread(runtime, {
        options: { ...fullRuntimeOptions, serviceTier: "fast" },
      }),
    ).rejects.toThrow(/does not support service tiers/);
    expect(record.last("thread/start")).toBeUndefined();
  });

  it("interrupts an active turn on stop and releases an idle thread", async () => {
    const { events, record, runtime } = setup();
    const startResult = await startDefaultThread(runtime);

    await expect(runtime.stopThread({ threadId: "t1" })).resolves.toEqual({
      providerCheckpointId: null,
    });
    expect(record.last("thread/stop")?.params).toEqual({
      threadId: "t1",
      providerThreadId: startResult.providerThreadId,
      intent: "release",
      activeTurnId: null,
    });
    expect(runtime.hasThread("t1")).toBe(false);

    await resumeDefaultThread(runtime, startResult.providerThreadId);
    await runPromptTurn(runtime, "delay:500");

    const { turnId } = await waitForThreadTurnStarted({
      events,
      providerId: "fake",
      runtime,
      threadId: "t1",
    });

    await runtime.stopThread({ threadId: "t1" });
    expect(record.last("thread/stop")?.params).toEqual({
      threadId: "t1",
      providerThreadId: startResult.providerThreadId,
      intent: "interrupt",
      activeTurnId: "turn-1",
    });
    await waitForThreadTurnCompleted({
      events,
      providerId: "fake",
      runtime,
      threadId: "t1",
      turnId,
    });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        threadId: "t1",
        status: "interrupted",
      }),
    );
  });
});
