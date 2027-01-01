import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JsonRpcRequestTimeoutError } from "@omnyo/provider-bridge-protocol/bridge-kit";
import { promptTextInput } from "./test/prompt-input.js";
import {
  createRuntimeHarnessContext,
  createScriptedEchoLaunch,
  fullRuntimeOptions,
  resumeDefaultThread,
  runPromptTurn,
  startDefaultThread,
  steerPromptTurn,
  wait,
  waitForThreadAgentMessageText,
  waitForThreadTurnCompleted,
  waitForThreadTurnStarted,
  type ScriptedEchoLaunchScript,
  type ScriptedEchoRequestRecord,
} from "./test/runtime-test-harness.js";
import type { AgentRuntime, AgentRuntimeOptions } from "./types.js";

const recordedMethods = (record: ScriptedEchoRequestRecord) =>
  record.read().map((r) => r.method);

describe("createAgentRuntime lifecycle", () => {
  let tmpDir: string;
  const runtimes: AgentRuntime[] = [];

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "omnyo-runtime-test-"));
  });

  afterEach(async () => {
    await Promise.all(runtimes.splice(0).map((r) => r.shutdown()));
    vi.useRealTimers();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  const setup = (
    runtime?: Omit<Partial<AgentRuntimeOptions>, "workspacePath">,
    scripted?: ScriptedEchoLaunchScript,
    launch?: Parameters<typeof createRuntimeHarnessContext>[0]["launch"],
  ) =>
    createRuntimeHarnessContext({
      workspacePath: tmpDir,
      runtimes,
      runtime,
      launch: scripted !== undefined ? { scripted, ...launch } : launch,
    });

  describe("thread setup and configuration", () => {
    it("binds daemon recovery for the live thread and releases it on shutdown", async () => {
      const release = vi.fn();
      const bindCliSession = vi.fn(() => ({ key: "local-session", release }));

      const { record, runtime } = setup({
        bindCliSession,
        shellEnv: { OMNYO_SERVER_URL: "http://127.0.0.1:3123" },
      });

      await startDefaultThread(runtime, {
        instructions: "Project instructions",
        contributedEnv: [
          {
            name: "omnyo_project_id",
            value: "other",
            source: { plugin: "example" },
            reason: "spoof",
          },
        ],
      });
      expect(bindCliSession).toHaveBeenCalledWith({
        threadId: "t1",
        environmentId: "env-1",
        projectId: "p1",
        serverUrl: "http://127.0.0.1:3123",
      });
      const params = record.last("thread/start")?.params;
      expect(params).toMatchObject({
        options: {
          instructions: expect.stringContaining(
            "omnyo --session local-session",
          ),
          envVars: { OMNYO_PROJECT_ID: "p1" },
        },
      });
      expect(JSON.stringify(params)).not.toContain("omnyo_project_id");
      await runtime.shutdown();
      expect(release).toHaveBeenCalledTimes(1);
    });
    it.each([
      {
        method: "start",
        requestTimeoutMs: undefined,
        advanceMs: 30_001,
        timesOut: false,
      },
      {
        method: "resume",
        requestTimeoutMs: undefined,
        advanceMs: 30_001,
        timesOut: false,
      },
      {
        method: "resume",
        requestTimeoutMs: 500,
        advanceMs: 501,
        timesOut: true,
      },
    ] as const)(
      "uses the construction deadline for thread/$method (requestTimeoutMs=$requestTimeoutMs)",
      async ({ method, requestTimeoutMs, advanceMs, timesOut }) => {
        const realSetTimeout = setTimeout;

        const sleepReal = (ms: number) =>
          new Promise<void>((r) => {
            realSetTimeout(r, ms);
          });

        vi.useFakeTimers();

        const { record, runtime } = setup(
          { threadCreation: { requestTimeoutMs } },
          { startDelayMs: 1_500 },
        );

        let settled = false;

        const construction =
          method === "start"
            ? startDefaultThread(runtime)
            : resumeDefaultThread(runtime, "prov-1");

        const constructionOutcome = construction.then(
          (result) => ({ status: "resolved" as const, result }),
          (error: unknown) => ({ status: "rejected" as const, error }),
        );

        void constructionOutcome.then(() => {
          settled = true;
        });

        for (
          let attempt = 0;
          record.last(`thread/${method}`) === undefined;
          attempt += 1
        ) {
          if (attempt >= 1_000) {
            throw new Error(`The bridge never received thread/${method}`);
          }

          await sleepReal(10);
        }

        await vi.advanceTimersByTimeAsync(advanceMs);

        if (timesOut) {
          expect(await constructionOutcome).toEqual({
            status: "rejected",
            error: new JsonRpcRequestTimeoutError(`thread/${method}`),
          });
          expect(runtime.hasThread("t1")).toBe(false);
          expect(runtime.getProviderSession("t1")).toBeNull();
        } else {
          expect(settled).toBe(false);
          expect(await constructionOutcome).toEqual({
            status: "resolved",
            result: { providerThreadId: "prov-1" },
          });
        }
      },
    );

    it("fails session construction when the thread/start result carries no providerThreadId", async () => {
      const { record, runtime } = setup(undefined, {
        answerStartWithoutIdentity: true,
      });

      await expect(startDefaultThread(runtime)).rejects.toThrow(
        /Invalid JSON-RPC result for thread\/start: providerThreadId/,
      );
      expect(runtime.hasThread("t1")).toBe(false);
      expect(runtime.getProviderSession("t1")).toBeNull();
      expect(record.last("thread/stop")?.params).toMatchObject({
        threadId: "t1",
        intent: "release",
      });
    });

    it("fails session construction when the thread/resume result carries no providerThreadId", async () => {
      const { record, runtime } = setup(undefined, {
        answerStartWithoutIdentity: true,
      });

      await expect(
        resumeDefaultThread(runtime, "old-prov-123"),
      ).rejects.toThrow(
        /Invalid JSON-RPC result for thread\/resume: providerThreadId/,
      );
      expect(runtime.hasThread("t1")).toBe(false);
      expect(runtime.getProviderSession("t1")).toBeNull();
      expect(record.last("thread/stop")?.params).toMatchObject({
        threadId: "t1",
        providerThreadId: "old-prov-123",
        intent: "release",
      });
    });

    it("forgets a thread whose thread/resume request was rejected", async () => {
      const { record, runtime } = setup(undefined, {
        failMethods: [
          { method: "thread/resume", message: "resume refused", times: 1 },
        ],
      });

      await expect(
        resumeDefaultThread(runtime, "old-prov-123"),
      ).rejects.toThrow("resume refused");
      expect(runtime.hasThread("t1")).toBe(false);
      expect(runtime.getProviderSession("t1")).toBeNull();
      expect(record.last("thread/stop")?.params).toMatchObject({
        threadId: "t1",
        providerThreadId: "old-prov-123",
        intent: "release",
      });

      await expect(
        resumeDefaultThread(runtime, "old-prov-123", {
          bridgeLaunch: createScriptedEchoLaunch({ digest: "resume-success" }),
        }),
      ).resolves.toEqual({ providerThreadId: "old-prov-123" });
      expect(runtime.hasThread("t1")).toBe(true);
    });

    it("merges runtime shell env with per-thread context on start", async () => {
      const threadStorageRootPath = join(tmpDir, "thread-storage");

      const contributedEnv = [
        {
          name: "PATH",
          value: "/plugin/bin",
          source: { plugin: "env-test" },
          reason: "Use the plugin toolchain",
        },
        {
          name: "AUTH_PROXY_URL",
          value: { serverPath: "/plugins/env-test/auth" },
          source: { plugin: "env-test" },
          reason: "Use the authenticated server proxy",
        },
        {
          name: "ANTHROPIC_AUTH_TOKEN",
          value: "synthetic-runtime-plugin-value",
          source: { plugin: "env-test" },
          reason: "Synthetic authentication contribution",
        },
      ] as const;

      const { events, record, runtime } = setup({
        threadStorageRootPath,
        shellEnv: {
          PATH: "/tmp/omnyo-bin:/usr/bin",
          OMNYO_HOST_DAEMON_PORT: "3002",
          OMNYO_PROJECT_ID: "wrong-project",
          OMNYO_SERVER_URL: "http://127.0.0.1:3334",
          OMNYO_THREAD_ID: "wrong-thread",
          OMNYO_ACCOUNT_POOL_PARENT_TOKEN: "synthetic-runtime-shell-value",
        },
      });

      await startDefaultThread(runtime, { contributedEnv });
      const threadStart = record.last("thread/start");
      expect(threadStart).toBeDefined();
      expect(threadStart?.params).toEqual(
        expect.objectContaining({
          threadId: "t1",
          cwd: tmpDir,
          options: expect.objectContaining({
            envVars: {
              PATH: "/plugin/bin",
              AUTH_PROXY_URL: "http://127.0.0.1:3334/plugins/env-test/auth",
              ANTHROPIC_AUTH_TOKEN: "synthetic-runtime-plugin-value",
              OMNYO_ACCOUNT_POOL_PARENT_TOKEN: "synthetic-runtime-shell-value",
              OMNYO_HOST_DAEMON_PORT: "3002",
              OMNYO_PROJECT_ID: "p1",
              OMNYO_SERVER_URL: "http://127.0.0.1:3334",
              OMNYO_THREAD_STORAGE: join(threadStorageRootPath, "t1"),
              OMNYO_THREAD_ID: "t1",
              OMNYO_ENVIRONMENT_ID: "env-1",
            },
          }),
        }),
      );
      const diagnostic = events.find((e) => e.type === "provider.env-resolved");
      expect(diagnostic).toMatchObject({
        entries: expect.arrayContaining([
          {
            name: "PATH",
            source: { plugin: "env-test" },
            value: { masked: true },
            reason: "Use the plugin toolchain",
          },
          {
            name: "AUTH_PROXY_URL",
            source: { plugin: "env-test" },
            value: { masked: true },
            reason: "Use the authenticated server proxy",
          },
        ]),
      });
      expect(JSON.stringify(diagnostic)).not.toContain(
        "synthetic-runtime-plugin-value",
      );
      expect(JSON.stringify(diagnostic)).not.toContain(
        "synthetic-runtime-shell-value",
      );
      expect(JSON.stringify(diagnostic)).not.toContain(
        "/plugins/env-test/auth",
      );

      await runPromptTurn(runtime, "follow up", { contributedEnv });
      expect(
        events.filter((e) => e.type === "provider.env-resolved"),
      ).toHaveLength(1);
    });

    it("reinjects rotated machine credentials on the next turn and resume", async () => {
      const { events, record, runtime } = setup();

      const credentials = (value: string) => [
        {
          name: "GH_TOKEN",
          value,
          source: { core: "machine-git" as const },
          reason: "Server gh login",
        },
      ];

      await startDefaultThread(runtime, {
        threadId: "git-thread",
        contributedEnv: credentials("first-git-token"),
      });
      await runPromptTurn(runtime, "rotated-git-token", {
        threadId: "git-thread",
        contributedEnv: credentials("rotated-git-token"),
      });
      expect(record.last("turn/start")?.params).toMatchObject({
        options: { envVars: { GH_TOKEN: "rotated-git-token" } },
      });
      await waitForThreadAgentMessageText({
        events,
        providerId: "fake",
        runtime,
        text: "rotated-git-token",
        threadId: "git-thread",
      });

      await resumeDefaultThread(runtime, "old-git-thread", {
        threadId: "git-resumed",
        contributedEnv: credentials("resumed-git-token"),
      });
      expect(record.last("thread/resume")?.params).toMatchObject({
        options: { envVars: { GH_TOKEN: "resumed-git-token" } },
      });

      const envEvents = events.filter(
        (e) => e.type === "provider.env-resolved",
      );

      expect(JSON.stringify(envEvents)).not.toContain("first-git-token");
      expect(JSON.stringify(envEvents)).not.toContain("resumed-git-token");
      expect(envEvents).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            entries: expect.arrayContaining([
              expect.objectContaining({
                name: "GH_TOKEN",
                value: { masked: true },
              }),
            ]),
          }),
        ]),
      );
    });

    it("removes project overrides from a reused runtime on the next turn", async () => {
      const { events, record, runtime } = setup();

      await startDefaultThread(runtime, {
        environmentId: "env-project",
        projectId: "project-a",
        threadId: "project-thread",
        contributedEnv: [
          {
            name: "PROJECT_SECRET",
            value: "project-private",
            reason: "Project",
            source: { core: "project-environment" },
          },
        ],
      });
      expect(record.last("thread/start")?.params).toMatchObject({
        options: { envVars: { PROJECT_SECRET: "project-private" } },
      });
      await runPromptTurn(runtime, "removed", {
        threadId: "project-thread",
        contributedEnv: [],
      });
      const options = record.last("turn/start")?.params?.options;
      expect(options).toHaveProperty("envVars.OMNYO_PROJECT_ID", "project-a");
      expect(options).not.toHaveProperty("envVars.PROJECT_SECRET");
      expect(
        JSON.stringify(
          events.filter((e) => e.type === "provider.env-resolved"),
        ),
      ).not.toContain("project-private");
    });

    it("drops unresolved server paths without preventing thread start", async () => {
      const { events, record, runtime } = setup({
        shellEnv: { PATH: "/usr/bin" },
      });

      await startDefaultThread(runtime, {
        contributedEnv: [
          {
            name: "AUTH_PROXY_URL",
            value: { serverPath: "/plugins/env-test/auth" },
            source: { plugin: "env-test" },
            reason: "Use the authenticated server proxy",
          },
        ],
      });
      const threadStart = record.last("thread/start");
      expect(threadStart).toBeDefined();
      expect(threadStart?.params).toEqual(
        expect.objectContaining({
          options: expect.objectContaining({
            envVars: expect.not.objectContaining({
              AUTH_PROXY_URL: expect.anything(),
            }),
          }),
        }),
      );
      expect(
        events.find((e) => e.type === "provider.env-resolved"),
      ).toMatchObject({
        entries: expect.arrayContaining([
          {
            name: "AUTH_PROXY_URL",
            source: { plugin: "env-test" },
            value: { masked: true },
            reason:
              "Use the authenticated server proxy (dropped: no OMNYO_SERVER_URL)",
          },
        ]),
      });
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "provider/warning",
          category: "config",
          summary:
            'Dropped environment variable "AUTH_PROXY_URL" from plugin "env-test".',
        }),
      );
    });

    it("does not configure provider skills unless skill roots are supplied", async () => {
      const { record, runtime } = setup();

      await startDefaultThread(runtime);
      expect(recordedMethods(record)).toContain("thread/start");
      expect(recordedMethods(record)).not.toContain("skills/configure");
    });

    it("configures provider skills from runtime skill roots before thread start", async () => {
      const skillRootPath = join(tmpDir, "skill-root");

      const { record, runtime } = setup({
        skillRoots: [
          {
            id: "omnyo-cli",
            path: skillRootPath,
            skills: [{ name: "omnyo-cli", description: "Use the omnyo CLI." }],
          },
        ],
      });

      await startDefaultThread(runtime, { providerId: "codex" });
      expect(record.last("skills/configure")?.params).toEqual({
        roots: [
          {
            id: "omnyo-cli",
            path: skillRootPath,
            skills: [{ name: "omnyo-cli", description: "Use the omnyo CLI." }],
          },
        ],
      });
      const methods = recordedMethods(record);
      expect(methods.indexOf("skills/configure")).toBeGreaterThan(-1);
      expect(methods.indexOf("thread/start")).toBeGreaterThan(-1);
      expect(methods.indexOf("skills/configure")).toBeLessThan(
        methods.indexOf("thread/start"),
      );
    });

    it("carries changed settings on the next turn without rebuilding the session", async () => {
      const { record, runtime } = setup();

      await startDefaultThread(runtime, {
        instructions: "Initial instructions",
        options: {
          ...fullRuntimeOptions,
          permissionMode: "auto",
          permissionScope: "workspace",
          approvalReviewer: "automatic",
          permissionEscalation: "ask",
          providerOptions: {
            memoryEnabled: true,
            providerSubagentsEnabled: true,
          },
        },
      });
      await runPromptTurn(runtime, "follow up", {
        clientRequestId: "creq_222222224h",
        instructions: "Initial instructions",
        options: {
          ...fullRuntimeOptions,
          model: "test-model-2",
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "deny",
          reasoningLevel: "high",
          providerOptions: {
            memoryEnabled: false,
            providerSubagentsEnabled: false,
            workflowsEnabled: true,
          },
        },
      });
      expect(recordedMethods(record)).not.toContain("thread/resume");
      expect(record.last("thread/start")?.params).toMatchObject({
        options: {
          model: "test-model",
          permissionMode: "auto",
          permissionScope: "workspace",
          approvalReviewer: "automatic",
          permissionEscalation: "ask",
          reasoningLevel: "medium",
          providerOptions: {
            memoryEnabled: true,
            providerSubagentsEnabled: true,
          },
        },
      });
      expect(record.last("turn/start")?.params).toMatchObject({
        clientRequestId: "creq_222222224h",
        options: {
          model: "test-model-2",
          permissionMode: "accept-edits",
          permissionScope: "workspace",
          approvalReviewer: "user",
          permissionEscalation: "deny",
          reasoningLevel: "high",
          serviceTier: "default",
          providerOptions: {
            memoryEnabled: false,
            providerSubagentsEnabled: false,
            workflowsEnabled: true,
          },
        },
      });
    });

    it("passes the workspace cwd when resuming a thread", async () => {
      const { record, runtime } = setup({
        shellEnv: {
          PATH: "/tmp/omnyo-bin:/usr/bin",
          OMNYO_HOST_DAEMON_PORT: "3002",
          OMNYO_SERVER_URL: "http://127.0.0.1:3334",
        },
      });

      await resumeDefaultThread(runtime, "prov-1");
      const resume = record.last("thread/resume");
      expect(resume).toBeDefined();
      expect(resume?.params).toEqual(
        expect.objectContaining({
          threadId: "t1",
          providerThreadId: "prov-1",
          cwd: tmpDir,
          options: expect.objectContaining({
            envVars: {
              PATH: "/tmp/omnyo-bin:/usr/bin",
              OMNYO_HOST_DAEMON_PORT: "3002",
              OMNYO_SERVER_URL: "http://127.0.0.1:3334",
              OMNYO_PROJECT_ID: "p1",
              OMNYO_THREAD_ID: "t1",
              OMNYO_ENVIRONMENT_ID: "env-1",
            },
          }),
        }),
      );
    });
  });

  describe("turn execution and thread commands", () => {
    it("drops replayed completed turn starts before emitting to consumers", async () => {
      const { events, runtime, stderr } = setup(undefined, undefined, {
        pluginId: "provider-replayed-turn",
        digest: "replayed-turn",
        modulePath: fileURLToPath(
          new URL("./test/bridges/replayed-turn-bridge.ts", import.meta.url),
        ),
      });

      await startDefaultThread(runtime);
      await runPromptTurn(runtime, "hello");
      await waitForThreadTurnCompleted({ events, runtime, threadId: "t1" });
      await wait(50);
      expect(events.filter((e) => e.type === "turn/started")).toHaveLength(1);
      expect(stderr.some((l) => l.includes("turn/starts-once"))).toBe(true);
      expect(runtime.getActiveTurnId("t1")).toBeNull();
      expect(events.some((e) => e.type === "item/completed")).toBe(true);
    });

    it("runs the initial turn when startThread includes input", async () => {
      const { events, runtime } = setup();

      await startDefaultThread(runtime, {
        clientRequestId: "creq_222222223n",
        input: [promptTextInput({ text: "hello from start" })],
      });
      await waitForThreadTurnCompleted({ events, runtime, threadId: "t1" });
      expect(events.some((e) => e.type === "thread/identity")).toBe(true);
      expect(events.some((e) => e.type === "turn/started")).toBe(true);
      expect(events.some((e) => e.type === "turn/completed")).toBe(true);
    });

    it("does not start a turn until input is sent separately", async () => {
      const { events, runtime } = setup();

      await startDefaultThread(runtime);
      await wait(100);
      expect(events.some((e) => e.type === "thread/identity")).toBe(true);
      expect(events.some((e) => e.type === "turn/started")).toBe(false);
      expect(events.some((e) => e.type === "turn/completed")).toBe(false);

      await runPromptTurn(runtime, "hello after start");
      await waitForThreadTurnCompleted({ events, runtime, threadId: "t1" });
      expect(events.some((e) => e.type === "turn/started")).toBe(true);
      expect(events.some((e) => e.type === "turn/completed")).toBe(true);
    });

    it("preserves active turn state when the stop request fails", async () => {
      const { events, record, runtime } = setup(undefined, {
        failMethods: [
          { method: "thread/stop", message: "stop command failed" },
        ],
      });

      await startDefaultThread(runtime);
      await runPromptTurn(runtime, "delay:500");

      const { turnId } = await waitForThreadTurnStarted({
        events,
        providerId: "fake",
        runtime,
        threadId: "t1",
      });

      await expect(runtime.stopThread({ threadId: "t1" })).rejects.toThrow(
        /stop command failed/,
      );
      expect(runtime.getActiveTurnId("t1")).toBe(turnId);
      await expect(
        steerPromptTurn(runtime, turnId, "still active", {
          clientRequestId: "creq_222222223r",
        }),
      ).resolves.toEqual({ status: "steered" });
      expect(record.last("turn/steer")?.params).toMatchObject({
        threadId: "t1",
        clientRequestId: "creq_222222223r",
      });
    });

    it("finishes concurrent update stops when a shared provider refuses interruption", async () => {
      const onProcessExit =
        vi.fn<NonNullable<AgentRuntimeOptions["onProcessExit"]>>();

      const { events, record, runtime } = setup(
        { onProcessExit },
        { failStopForThreadIds: ["t1", "t2"] },
      );

      const { providerThreadId } = await startDefaultThread(runtime);
      await startDefaultThread(runtime, { threadId: "t2" });
      await runPromptTurn(runtime, "delay:30000");

      const { turnId } = await waitForThreadTurnStarted({
        events,
        providerId: "fake",
        runtime,
        threadId: "t1",
      });

      await expect(
        Promise.all(
          ["t1", "t2"].map((threadId) =>
            runtime.stopThread({ threadId, forceForUpdate: true }),
          ),
        ),
      ).resolves.toEqual([
        { providerCheckpointId: null },
        { providerCheckpointId: null },
      ]);
      expect(record.read()).toContainEqual(
        expect.objectContaining({
          method: "thread/stop",
          params: expect.objectContaining({
            threadId: "t1",
            intent: "interrupt",
            activeTurnId: "turn-1",
          }),
        }),
      );
      expect(onProcessExit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          expected: true,
          threads: expect.arrayContaining([
            expect.objectContaining({ threadId: "t1", activeTurnId: turnId }),
            expect.objectContaining({ threadId: "t2" }),
          ]),
        }),
      );
      expect(runtime.listRunningProviders()).toEqual([]);
      expect(runtime.getLiveThreadIds()).toEqual([]);
      expect(runtime.getActiveTurnId("t1")).toBeNull();

      await resumeDefaultThread(runtime, providerThreadId);
      expect(runtime.hasThread("t1")).toBe(true);
    });

    it("force stops when the update deadline passes before a bridge reply", async () => {
      const onProcessExit =
        vi.fn<NonNullable<AgentRuntimeOptions["onProcessExit"]>>();

      const { runtime, stderr } = setup({ onProcessExit });
      await startDefaultThread(runtime);

      vi.useFakeTimers();
      const stop = runtime.stopThread({ threadId: "t1", forceForUpdate: true });

      vi.advanceTimersByTime(10_000);
      vi.useRealTimers();

      await expect(stop).resolves.toEqual({ providerCheckpointId: null });
      expect(stderr).toContainEqual(expect.stringContaining("timed out"));
      expect(onProcessExit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          expected: true,
          threads: [expect.objectContaining({ threadId: "t1" })],
        }),
      );
      expect(runtime.hasThread("t1")).toBe(false);
      expect(runtime.listRunningProviders()).toEqual([]);
    });

    it("treats a bridge exit during an update stop as expected", async () => {
      const onProcessExit =
        vi.fn<NonNullable<AgentRuntimeOptions["onProcessExit"]>>();

      const { runtime } = setup({ onProcessExit }, { crashOn: "thread/stop" });
      await startDefaultThread(runtime);
      await runtime.stopThread({ threadId: "t1", forceForUpdate: true });
      expect(onProcessExit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          expected: true,
        }),
      );
      expect(runtime.hasThread("t1")).toBe(false);
    });

    it("retires the provider after thread stop and starts it for resume", async () => {
      const { events, runtime } = setup();
      const startResult = await startDefaultThread(runtime);

      expect(runtime.listRunningProviders()).toEqual(["fake"]);
      expect(runtime.hasThread("t1")).toBe(true);
      expect(runtime.getProviderSession("t1")).toEqual({
        providerId: "fake",
        providerThreadId: startResult.providerThreadId,
      });

      await runtime.stopThread({ threadId: "t1" });
      expect(runtime.listRunningProviders()).toEqual([]);
      expect(runtime.hasThread("t1")).toBe(false);
      expect(runtime.getProviderSession("t1")).toBeNull();
      expect(runtime.getActiveTurnId("t1")).toBeNull();

      await resumeDefaultThread(runtime, startResult.providerThreadId);
      await runPromptTurn(runtime, "after stop");
      await waitForThreadAgentMessageText({
        events,
        providerId: "fake",
        runtime,
        text: "after stop",
        threadId: "t1",
      });
    });

    it("resolves waitForActiveTurn and rejects a competing start while active", async () => {
      const { events, record, runtime } = setup();

      await startDefaultThread(runtime);
      expect(runtime.getActiveTurnId("t1")).toBeNull();
      await runPromptTurn(runtime, "delay:500");

      const pendingTurnId = runtime.waitForActiveTurn("t1", {
        timeoutMs: 5_000,
      });

      const { turnId } = await waitForThreadTurnStarted({
        events,
        providerId: "fake",
        runtime,
        threadId: "t1",
      });

      await expect(pendingTurnId).resolves.toBe(turnId);
      expect(runtime.getActiveTurnId("t1")).toBe(turnId);
      expect(runtime.getLiveThreadIds()).toEqual(["t1"]);
      expect(runtime.hasThread("t1")).toBe(true);
      expect(runtime.listRunningProviders()).toEqual(["fake"]);
      await expect(
        runPromptTurn(runtime, "competing active turn"),
      ).rejects.toThrow(/active or starting/);
      expect(
        recordedMethods(record).filter((m) => m === "turn/start"),
      ).toHaveLength(1);
    });

    it("resolves waitForActiveTurn with null at once when no turn is starting", async () => {
      const { runtime } = setup();

      await startDefaultThread(runtime);
      expect(runtime.hasThread("t1")).toBe(true);
      const startedAt = performance.now();
      await expect(
        runtime.waitForActiveTurn("t1", { timeoutMs: 60_000 }),
      ).resolves.toBeNull();
      expect(performance.now() - startedAt).toBeLessThan(1_000);
    });

    it("waits for a turn whose runTurn call has not reached the provider yet", async () => {
      const { events, runtime } = setup();

      await startDefaultThread(runtime);
      const run = runPromptTurn(runtime, "delay:500");

      const awaitedTurnId = runtime.waitForActiveTurn("t1", {
        timeoutMs: 5_000,
      });

      await run;

      const { turnId } = await waitForThreadTurnStarted({
        events,
        providerId: "fake",
        runtime,
        threadId: "t1",
      });

      await expect(awaitedTurnId).resolves.toBe(turnId);
    });

    it("resolves waitForActiveTurn with null once an in-flight operation ends without a turn", async () => {
      const { runtime } = setup();
      const start = startDefaultThread(runtime);
      const startedAt = performance.now();

      const awaitedTurnId = runtime.waitForActiveTurn("t1", {
        timeoutMs: 60_000,
      });

      await start;
      await expect(awaitedTurnId).resolves.toBeNull();
      expect(performance.now() - startedAt).toBeLessThan(5_000);
      expect(runtime.hasThread("t1")).toBe(true);
      expect(runtime.getActiveTurnId("t1")).toBeNull();
    });

    it("keeps waiting for the active turn while a turn start is pending", async () => {
      const { runtime } = setup(undefined, { swallowTurnStart: true });

      await startDefaultThread(runtime);
      await runPromptTurn(runtime, "wait for first event");
      const startedAt = performance.now();
      await expect(
        runtime.waitForActiveTurn("t1", { timeoutMs: 300 }),
      ).resolves.toBeNull();
      expect(performance.now() - startedAt).toBeGreaterThanOrEqual(250);
    });

    it("reports pending work and rejects a competing start before the first event", async () => {
      const { record, runtime } = setup(undefined, { swallowTurnStart: true });

      await startDefaultThread(runtime);
      await runPromptTurn(runtime, "wait for first event");
      expect(runtime.getActiveTurnId("t1")).toBeNull();
      expect(runtime.getLiveThreadIds()).toEqual(["t1"]);
      await expect(
        runPromptTurn(runtime, "competing pending turn"),
      ).rejects.toThrow(/active or starting/);
      expect(
        recordedMethods(record).filter((m) => m === "turn/start"),
      ).toHaveLength(1);
    });

    it("resolves pending waitForActiveTurn waiters with null when the provider crashes", async () => {
      const { runtime } = setup(undefined, {
        swallowTurnStart: true,
        exitAfter: "turn/start",
      });

      await startDefaultThread(runtime);
      await runPromptTurn(runtime, "never starts");
      await expect(
        runtime.waitForActiveTurn("t1", { timeoutMs: 30_000 }),
      ).resolves.toBeNull();
      expect(runtime.hasThread("t1")).toBe(false);
      expect(runtime.getProviderSession("t1")).toBeNull();
      expect(runtime.getActiveTurnId("t1")).toBeNull();
      expect(runtime.listRunningProviders()).toEqual([]);
    });

    it("carries changed settings and instructions on later run turns", async () => {
      const { record, runtime } = setup();

      await startDefaultThread(runtime, {
        options: { ...fullRuntimeOptions, model: "fake-model" },
        instructions: "Initial instructions",
      });
      const methodsBeforeTurn = recordedMethods(record).length;

      await runPromptTurn(runtime, "use a different setup", {
        clientRequestId: "creq_222222223v",
        options: { ...fullRuntimeOptions, model: "fake-model-2" },
        instructions: "Updated instructions",
      });
      expect(recordedMethods(record).slice(methodsBeforeTurn)).toEqual([
        "turn/start",
      ]);
      expect(record.last("turn/start")?.params).toMatchObject({
        clientRequestId: "creq_222222223v",
        options: {
          instructions: "Updated instructions",
          model: "fake-model-2",
        },
      });
    });

    it("carries changed settings and instructions on steer turns", async () => {
      const { events, record, runtime } = setup();

      await startDefaultThread(runtime, {
        options: { ...fullRuntimeOptions, model: "fake-model" },
        instructions: "Initial instructions",
      });
      await runPromptTurn(runtime, "delay:500", {
        options: { ...fullRuntimeOptions, model: "fake-model" },
        instructions: "Initial instructions",
      });

      const { turnId } = await waitForThreadTurnStarted({
        events,
        providerId: "fake",
        runtime,
        threadId: "t1",
      });

      const methodsBeforeSteer = recordedMethods(record).length;

      await steerPromptTurn(runtime, turnId, "apply a new setup now", {
        clientRequestId: "creq_222222223x",
        options: { ...fullRuntimeOptions, model: "fake-model-2" },
        instructions: "Updated instructions",
      });
      expect(recordedMethods(record).slice(methodsBeforeSteer)).toEqual([
        "turn/steer",
      ]);
      expect(record.last("turn/steer")?.params).toMatchObject({
        threadId: "t1",
        expectedTurnId: "turn-1",
        clientRequestId: "creq_222222223x",
        options: {
          instructions: "Updated instructions",
          model: "fake-model-2",
        },
      });
      expect(turnId).not.toBe("turn-1");
    });
  });

  describe("models", () => {
    it("lists models", async () => {
      const { runtime } = setup();
      const { models } = await runtime.listModels({ providerId: "fake" });
      expect(models).toHaveLength(1);
      expect(models[0]?.id).toBe("fake-model");
      expect(models[0]?.isDefault).toBe(true);
    });
  });

  describe("errors", () => {
    it("rejects runTurn for unknown thread", async () => {
      const { runtime } = setup();

      await expect(
        runPromptTurn(runtime, "hi", { threadId: "nonexistent" }),
      ).rejects.toThrow('No provider associated with thread "nonexistent"');
    });
  });
});
