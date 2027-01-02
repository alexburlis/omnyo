import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadEvent } from "@omnyo/domain";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { createAgentRuntime } from "./runtime.js";
import {
  createScriptedEchoLaunch,
  createScriptedEchoRequestRecord,
  fullRuntimeOptions,
  runPromptTurn,
  steerPromptTurn,
  waitForRuntimeState,
  waitForThreadAgentMessageText,
  waitForThreadTurnCompleted,
  waitForThreadTurnStarted,
  withBridgeLaunch,
  type LaunchBoundAgentRuntime,
} from "./test/runtime-test-harness.js";
import { promptTextInput } from "./test/prompt-input.js";
import type {
  AgentRuntime,
  AgentRuntimeBridgeLaunch,
  AgentRuntimeOptions,
} from "./types.js";

const codexBridgeModulePath = fileURLToPath(
  new URL(
    "../../../plugins/provider-codex/src/bridge/bridge.ts",
    import.meta.url,
  ),
);

const fakeAppServerPath = fileURLToPath(
  new URL(
    "../../../plugins/provider-codex/src/bridge/fake-codex-app-server.mjs",
    import.meta.url,
  ),
);

interface CodexTopologyRuntime {
  events: ThreadEvent[];
  runtime: LaunchBoundAgentRuntime;
  spawned(): number;
  exited(): number;
  bridges(): number;
  childPids(): number[];
  childOwnership(): string[];
  bridgeExits: { expected: boolean }[];
  launch(digest: string): AgentRuntimeBridgeLaunch;
}

describe("codex process topology", () => {
  let workspaceDir: string;
  const runtimes: AgentRuntime[] = [];

  beforeEach(() => {
    workspaceDir = mkdtempSync(join(tmpdir(), "omnyo-codex-topology-"));
  });

  afterEach(async () => {
    await Promise.all(runtimes.splice(0).map((runtime) => runtime.shutdown()));
    await rm(workspaceDir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    });
  });

  function createCodexTopologyRuntime(
    args: {
      env?: Record<string, string>;
      fakeScript?: Record<string, unknown>;
      onToolCall?: AgentRuntimeOptions["onToolCall"];
      onToolImageReady?: AgentRuntimeOptions["onToolImageReady"];
      threadCreationTimeoutMs?: number;
    } = {},
  ): CodexTopologyRuntime {
    const processLogPath = join(workspaceDir, "app-server-processes.log");
    const scriptPath = join(workspaceDir, "fake-codex-script.json");
    writeFileSync(
      scriptPath,
      JSON.stringify({
        processLogPath,
        archiveStatePath: join(workspaceDir, "fake-codex-archived.json"),
        ...args.fakeScript,
      }),
    );
    const events: ThreadEvent[] = [];
    const bridgeExits: { expected: boolean }[] = [];
    const record = createScriptedEchoRequestRecord();

    const launch = (digest: string): AgentRuntimeBridgeLaunch =>
      createScriptedEchoLaunch({
        pluginId: "provider-codex",
        digest,
        modulePath: codexBridgeModulePath,
      });

    const runtime = withBridgeLaunch(
      createAgentRuntime({
        workspacePath: workspaceDir,
        threadStorageRootPath: join(workspaceDir, "thread-storage"),
        env: {
          ...record.env,
          OMNYO_CODEX_BRIDGE_APP_SERVER_COMMAND: process.execPath,
          OMNYO_CODEX_BRIDGE_APP_SERVER_ARGS: JSON.stringify([
            fakeAppServerPath,
            scriptPath,
          ]),
          ...args.env,
        },
        onEvent: (event) => events.push(event),
        onProcessExit: (info) => bridgeExits.push({ expected: info.expected }),
        onToolCall:
          args.onToolCall ??
          (async () => ({ contentItems: [], success: true })),
        onToolImageReady: args.onToolImageReady,
        ...(args.threadCreationTimeoutMs === undefined
          ? {}
          : {
              threadCreation: {
                requestTimeoutMs: args.threadCreationTimeoutMs,
              },
            }),
      }),
      launch("codex-v1"),
    );

    runtimes.push(runtime);

    const readLog = (): string[] => {
      try {
        return readFileSync(processLogPath, "utf8")
          .split("\n")
          .filter((line) => line.length > 0);
      } catch {
        return [];
      }
    };

    const spawnLines = (): string[] =>
      readLog().filter((line) => line.startsWith("spawn:"));

    return {
      events,
      runtime,
      childPids: () => spawnLines().map((line) => Number(line.split(":")[1])),
      childOwnership: () =>
        readLog()
          .filter((line) => line.startsWith("ownership:"))
          .map((line) => line.slice("ownership:".length)),
      spawned: () => spawnLines().length,
      exited: () => readLog().filter((line) => line.startsWith("exit:")).length,
      bridges: () =>
        new Set(spawnLines().map((line) => line.split(":")[2])).size,
      bridgeExits,
      launch,
    };
  }

  function hosted(runtime: AgentRuntime): string[] {
    return ["t1", "t2", "t3", "t4"].filter((threadId) =>
      runtime.hasThread(threadId),
    );
  }

  async function startCodexThread(
    runtime: LaunchBoundAgentRuntime,
    threadId: string,
    bridgeLaunch?: AgentRuntimeBridgeLaunch,
  ): Promise<string> {
    const { providerThreadId } = await runtime.startThread({
      ...(bridgeLaunch === undefined ? {} : { bridgeLaunch }),
      environmentId: "env-1",
      projectId: "p1",
      providerId: "codex",
      threadId,
      options: fullRuntimeOptions,
    });

    return providerThreadId;
  }

  it("uses the new turn's catalog for outcome reports after a steer", async () => {
    const turn = (turnId: string, tools: string[]) => {
      const threadId = "native-id-placeholder";

      return [
        {
          method: "turn/started",
          params: { threadId, turn: { id: turnId, status: "inProgress" } },
        },
        ...tools.map((tool) => ({
          kind: "request",
          method: "item/tool/call",
          params: {
            threadId,
            turnId,
            callId: turnId + tool,
            tool,
            arguments: {},
          },
        })),
        {
          method: "turn/completed",
          params: { threadId, turn: { id: turnId, status: "completed" } },
        },
      ];
    };

    const calls: [string, string | undefined][] = [];

    const { events, runtime } = createCodexTopologyRuntime({
      fakeScript: {
        turns: [
          turn("first", ["omnyo_lookup", "report_chat_outcome"]),
          turn("second", ["report_chat_outcome"]),
        ],
      },
      onToolCall: async ({ tool, catalogRevision }) => {
        calls.push([tool, catalogRevision]);

        if (tool === "omnyo_lookup") {
          const { turnId } = await waitForThreadTurnStarted({
            events,
            runtime,
            threadId: "t1",
          });

          await steerPromptTurn(runtime, turnId, "adjust the task", {
            catalogRevision: "cat_steer",
          });
        }

        return { success: true, contentItems: [] };
      },
    });

    await startCodexThread(runtime, "t1");
    await runPromptTurn(runtime, "first", { catalogRevision: "cat_first" });
    await runPromptTurn(runtime, "next", { catalogRevision: "cat_next" });

    expect(calls).toEqual([
      ["omnyo_lookup", "cat_first"],
      ["report_chat_outcome", "cat_steer"],
      ["report_chat_outcome", "cat_next"],
    ]);
  });

  it("attributes a delayed native thread/start to the provider request", async () => {
    const { runtime } = createCodexTopologyRuntime({
      fakeScript: { threadStartDelayMs: 80 },
    });

    const result = await runtime.startThread({
      environmentId: "env-1",
      projectId: "p1",
      providerId: "codex",
      threadId: "t1",
      options: fullRuntimeOptions,
    });

    const startup = result.startupMs;
    expect(startup).toBeDefined();

    if (!startup) throw new Error("Missing startup timings");
    expect(startup.provider.threadRequest).toBeGreaterThanOrEqual(70);
    expect(startup.provider.threadStartedAfterRequest).toBeGreaterThanOrEqual(
      70,
    );
    expect(startup.provider.threadStartedAfterRequest).toBeLessThanOrEqual(
      startup.provider.threadRequest,
    );
    expect(startup.threadConstruction).toBeGreaterThanOrEqual(
      startup.provider.threadRequest,
    );
    expect(
      Object.values(startup.provider).every(
        (ms) => Number.isFinite(ms) && ms >= 0,
      ),
    ).toBe(true);
    expect(JSON.stringify(startup)).not.toContain(workspaceDir);
  });

  it.each(["account-pool", "other-plugin"] as const)(
    "routes native tool-image readiness only through the account pool callback (%s)",
    async (plugin) => {
      const onToolImageReady =
        vi.fn<(poolToken: string, readyAtMs: number) => void>();

      const turnId = "turn-tool-image";

      const toolOutput = (type: string, output: unknown) => ({
        method: "rawResponseItem/completed",
        params: {
          threadId: "native-id-placeholder",
          turnId,
          item: { type, call_id: "fixture-call", output },
        },
      });

      const image = {
        type: "input_image",
        image_url: "data:image/png;base64,AA==",
      };

      const { runtime, events } = createCodexTopologyRuntime({
        onToolImageReady,
        fakeScript: {
          turns: [
            [
              {
                method: "turn/started",
                params: {
                  threadId: "native-id-placeholder",
                  turn: { id: turnId, status: "inProgress" },
                },
              },
              toolOutput("function_call_output", "text-only result"),
              toolOutput("custom_tool_call_output", [
                { type: "input_text", text: "text" },
              ]),
              toolOutput("function_call_output", [image]),
              toolOutput("custom_tool_call_output", [image]),
              {
                method: "turn/completed",
                params: {
                  threadId: "native-id-placeholder",
                  turn: { id: turnId, status: "completed" },
                },
              },
            ],
          ],
        },
      });

      await runtime.startThread({
        environmentId: "env-1",
        projectId: "p1",
        providerId: "codex",
        threadId: "t1",
        options: fullRuntimeOptions,
        contributedEnv: [
          {
            name: "CODEX_OPENAI_BASE_URL",
            value: "http://127.0.0.1:1/v1",
            source: { plugin },
            reason: "fixture",
          },
          {
            name: "CODEX_POOL_AUTH_TOKEN",
            value: "fixture",
            source: { plugin },
            reason: "fixture",
          },
        ],
      });
      const startedAtMs = Date.now();
      await runtime.runTurn({
        clientRequestId: "creq_cdxtpgy325",
        threadId: "t1",
        input: [promptTextInput({ text: "run fixture" })],
        options: fullRuntimeOptions,
      });
      await waitForThreadTurnCompleted({
        events,
        providerId: "codex",
        runtime,
        threadId: "t1",
      });

      expect(onToolImageReady).toHaveBeenCalledTimes(
        plugin === "account-pool" ? 2 : 0,
      );

      for (const [poolToken, readyAtMs] of onToolImageReady.mock.calls) {
        expect(poolToken).toBe("fixture");
        expect(readyAtMs).toBeGreaterThanOrEqual(startedAtMs);
        expect(readyAtMs).toBeLessThanOrEqual(Date.now());
      }
    },
  );

  it("keeps a fork checkpoint paired with its session after another thread starts", async () => {
    const { runtime, events } = createCodexTopologyRuntime();

    const source = await runtime.startThread({
      environmentId: "env-1",
      providerId: "codex",
      threadId: "source",
      projectId: "p1",
      options: fullRuntimeOptions,
      fork: { sourceProviderThreadId: "historical-session" },
    });

    const sibling = await startCodexThread(runtime, "sibling");
    await runtime.runTurn({
      clientRequestId: "creq_cdxtpgy328",
      threadId: "source",
      input: [promptTextInput({ text: "continue source" })],
      options: fullRuntimeOptions,
    });
    await waitForThreadTurnCompleted({
      events,
      providerId: "codex",
      runtime,
      threadId: "source",
    });
    expect(source.providerThreadId).not.toBe(sibling);
    expect(
      events.find((event) => event.type === "turn/completed"),
    ).toMatchObject({
      providerThreadId: source.providerThreadId,
      providerCheckpointId: "turn-fx-1",
    });
    expect(runtime.getProviderSession("source")?.providerThreadId).toBe(
      source.providerThreadId,
    );
  });

  it("runs N codex threads on one bridge process with one app-server child each, and reaps the children on stop, archive, and bridge retirement", async () => {
    const topology = createCodexTopologyRuntime({
      env: { OMNYO_CODEX_SHARED_APP_SERVER: "0" },
    });

    const { runtime, events } = topology;

    await startCodexThread(runtime, "t1");
    await startCodexThread(runtime, "t2");
    await startCodexThread(runtime, "t3");

    expect(runtime.listRunningProviders()).toEqual(["codex"]);
    expect(hosted(runtime)).toEqual(["t1", "t2", "t3"]);
    expect(topology.spawned()).toBe(3);
    expect(topology.bridges()).toBe(1);
    expect(topology.exited()).toBe(0);
    expect(topology.childOwnership()).toEqual(
      ["t1", "t2", "t3"].map((id) =>
        JSON.stringify([id, join(workspaceDir, "thread-storage", id)]),
      ),
    );

    await runtime.runTurn({
      clientRequestId: "creq_cdxtpgy222",
      threadId: "t2",
      input: [promptTextInput({ text: "hello" })],
      options: fullRuntimeOptions,
    });
    await waitForThreadAgentMessageText({
      events,
      providerId: "codex",
      runtime,
      text: "hello from codex turn",
      threadId: "t2",
    });
    expect(topology.spawned()).toBe(3);

    await runtime.stopThread({ threadId: "t1" });
    await waitForRuntimeState({
      label: "t1's app-server child exited",
      predicate: () => topology.exited() === 1,
      timeoutMs: 5_000,
    });
    expect(runtime.listRunningProviders()).toEqual(["codex"]);
    expect(hosted(runtime)).toEqual(["t2", "t3"]);

    const session2 = runtime.getProviderSession("t2");

    if (!session2) throw new Error("expected a codex session for t2");
    await runtime.archiveThread({
      providerId: "codex",
      providerThreadId: session2.providerThreadId,
      threadId: "t2",
    });
    await waitForRuntimeState({
      label: "t2's app-server child exited",
      predicate: () => topology.exited() === 2,
      timeoutMs: 5_000,
    });
    expect(runtime.listRunningProviders()).toEqual(["codex"]);
    expect(hosted(runtime)).toEqual(["t3"]);
    expect(topology.spawned()).toBe(3);

    const v2 = topology.launch("codex-v2");
    await startCodexThread(runtime, "t4", v2);
    expect(topology.spawned()).toBe(4);
    expect(topology.bridges()).toBe(2);
    expect(topology.exited()).toBe(2);
    expect(topology.bridgeExits).toEqual([]);

    await runtime.stopThread({ threadId: "t3" });
    await waitForRuntimeState({
      label: "the superseded bridge and t3's child exited",
      predicate: () =>
        topology.exited() === 3 && topology.bridgeExits.length === 1,
      timeoutMs: 10_000,
    });
    expect(topology.bridgeExits).toEqual([{ expected: true }]);
    expect(hosted(runtime)).toEqual(["t4"]);
    expect(topology.spawned()).toBe(4);

    await runtime.unarchiveThread({
      providerId: "codex",
      providerThreadId: session2.providerThreadId,
      threadId: "t2",
      bridgeLaunch: v2,
    });
    await runtime.resumeThread({
      bridgeLaunch: v2,
      environmentId: "env-1",
      projectId: "p1",
      providerId: "codex",
      providerThreadId: session2.providerThreadId,
      threadId: "t2",
      options: fullRuntimeOptions,
    });
    expect(hosted(runtime)).toEqual(["t2", "t4"]);
    await waitForRuntimeState({
      label: "the maintenance child was reaped",
      predicate: () => topology.exited() === 4,
      timeoutMs: 5_000,
    });
    expect(topology.spawned()).toBe(6);
    expect(topology.bridges()).toBe(2);
    expect(topology.bridgeExits).toHaveLength(1);
  }, 60_000);

  it.each(["late", "early", "missing"] as const)(
    "keeps the active parent through idle cleanup when the follow-up link is %s",
    async (link) => {
      const turnModule = join(workspaceDir, "followup.mjs");
      writeFileSync(
        turnModule,
        `export async function runTurn({ threadId, turnId, notify, request, close }) {
          notify("turn/started", { threadId, turn: { id: turnId, status: "inProgress" } });
          const link = ${JSON.stringify(link)};
          const child = link === "missing" ? threadId : threadId + "-child";
          const interact = (method) => notify(method, {
            threadId, turnId, item: {
              type: "subAgentActivity", kind: "interacted", id: "resume",
              agentThreadId: child, agentPath: "/root/reviewer",
            },
          });
          if (link !== "missing") interact("item/started");
          if (link === "early") interact("item/completed");
          notify("item/agentMessage/delta", {
            threadId: child, turnId: "followup", itemId: "answer", delta: "Done",
          });
          if (link === "late") interact("item/completed");
          notify("turn/completed", { threadId: child, turn: { id: "followup", status: "completed" } });
          await request("item/tool/call", {
            threadId, turnId, callId: "hold", tool: "omnyo_lookup", arguments: {},
          });
          notify("turn/completed", { threadId, turn: { id: turnId, status: "completed" } });
          close();
        }`,
      );
      const finishParent = createDeferredPromise<void>();

      const { runtime, events } = createCodexTopologyRuntime({
        fakeScript: { turnModule },
        onToolCall: async () => {
          await finishParent.promise;

          return { success: true, contentItems: [] };
        },
      });

      const providerThreadId = await startCodexThread(runtime, "t1");
      await runPromptTurn(runtime, "follow up with the reviewer");
      const thread = { events, runtime, threadId: "t1" };
      const { turnId } = await waitForThreadTurnStarted(thread);

      const sweep = () =>
        runtime.reapIdleProviderSessions({
          idleForMs: 120_000,
          nowMs: Date.now() + 180_000,
        });

      try {
        await waitForThreadTurnCompleted(thread);
        expect(await sweep()).toMatchObject({
          reapedSessions: [],
          retainedSessions: [{ threadId: "t1", reason: "active-turn" }],
        });
        expect(runtime.getActiveTurnId("t1")).toBe(turnId);
        const starts = events.filter((event) => event.type === "turn/started");
        expect(starts).toHaveLength(2);

        if (link !== "missing") {
          const delegation = events.find(
            (event) =>
              event.type === "item/started" && event.item.type === "delegation",
          );

          expect(delegation).toMatchObject({
            type: "item/started",
            scope: { turnId },
            item: {
              id: starts[1]?.parentToolCallId,
              childRef: providerThreadId + "-child",
            },
          });
        }
      } finally {
        finishParent.resolve();
      }

      await waitForThreadTurnCompleted({ ...thread, turnId });
      expect((await sweep()).reapedSessions).toMatchObject([
        { threadId: "t1", providerThreadId },
      ]);
    },
  );

  it("interrupt-stop settles the turn on the wire and then releases the thread's child", async () => {
    const topology = createCodexTopologyRuntime();
    const { runtime, events } = topology;
    await startCodexThread(runtime, "t1");
    await runtime.runTurn({
      clientRequestId: "creq_cdxtpgy223",
      threadId: "t1",
      input: [promptTextInput({ text: "/wait-for-interrupt" })],
      options: fullRuntimeOptions,
    });
    await waitForRuntimeState({
      label: "the held turn started",
      predicate: () => runtime.getActiveTurnId("t1") !== null,
      runtime,
      timeoutMs: 5_000,
    });
    expect(topology.spawned()).toBe(1);

    await runtime.stopThread({ threadId: "t1" });

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        threadId: "t1",
        status: "interrupted",
      }),
    );
    expect(runtime.hasThread("t1")).toBe(false);
    await waitForRuntimeState({
      label: "t1's app-server child exited after the interrupt-stop",
      predicate: () => topology.exited() === 1,
      timeoutMs: 5_000,
    });
    expect(runtime.listRunningProviders()).toEqual([]);
    expect(topology.bridgeExits).toEqual([{ expected: true }]);
  }, 30_000);

  it("releases the thread on the bridge when a construction times out on the runtime's side", async () => {
    const realSetTimeout = setTimeout;

    const sleepReal = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        realSetTimeout(resolve, ms);
      });

    const topology = createCodexTopologyRuntime({
      fakeScript: { stallThreadStart: true },
      threadCreationTimeoutMs: 200,
    });

    const { runtime } = topology;
    await runtime.ensureProvider({ providerId: "codex" });
    vi.useFakeTimers();

    try {
      const startOutcome = startCodexThread(runtime, "t1").then(
        (providerThreadId) => ({
          status: "resolved" as const,
          providerThreadId,
        }),
        (error: unknown) => ({ status: "rejected" as const, error }),
      );

      for (let attempt = 0; topology.spawned() === 0; attempt += 1) {
        if (attempt >= 1_000) {
          throw new Error("The fake app-server child never started");
        }

        await sleepReal(10);
      }

      await vi.advanceTimersByTimeAsync(201);
      const outcome = await startOutcome;

      if (outcome.status === "resolved") {
        throw new Error(
          `Expected thread construction to time out, but it resolved as ${outcome.providerThreadId}`,
        );
      }

      expect(outcome.error).toBeInstanceOf(Error);
      expect(String(outcome.error)).toMatch(/timed out: thread\/start/i);
    } finally {
      vi.useRealTimers();
    }

    expect(runtime.hasThread("t1")).toBe(false);
    const [childPid] = topology.childPids();

    if (childPid === undefined) {
      throw new Error("Expected the stalled construction to spawn a child");
    }

    await waitForRuntimeState({
      label: "the stalled construction child exited gracefully",
      predicate: () => topology.exited() === 1 && !isAlive(childPid),
      timeoutMs: 10_000,
    });
    expect(topology.spawned()).toBe(1);
    expect(topology.exited()).toBe(1);
    expect(runtime.listRunningProviders()).toEqual([]);
    expect(topology.bridgeExits).toEqual([{ expected: true }]);
  }, 30_000);

  it("refuses to resume a provider thread that another hosted thread already owns", async () => {
    const topology = createCodexTopologyRuntime();
    const { runtime } = topology;

    const providerThreadId1 = await startCodexThread(runtime, "t1");

    await expect(
      runtime.resumeThread({
        environmentId: "env-1",
        projectId: "p1",
        providerId: "codex",
        providerThreadId: providerThreadId1,
        threadId: "t2",
        options: fullRuntimeOptions,
      }),
    ).rejects.toThrow(
      `provider thread "${providerThreadId1}" is already hosted by thread "t1"`,
    );
    expect(runtime.hasThread("t2")).toBe(false);
    expect(runtime.getProviderSession("t1")?.providerThreadId).toBe(
      providerThreadId1,
    );
    expect(topology.spawned()).toBe(1);
  }, 30_000);

  it("sweeps every app-server child when the bridge dies unexpectedly", async () => {
    const topology = createCodexTopologyRuntime({
      env: { OMNYO_CODEX_SHARED_APP_SERVER: "0" },
    });

    const { runtime } = topology;
    await startCodexThread(runtime, "t1");
    await startCodexThread(runtime, "t2");
    expect(topology.spawned()).toBe(2);
    const [child1, child2] = topology.childPids();

    if (child1 === undefined || child2 === undefined) {
      throw new Error("expected two app-server children");
    }

    const bridgePid = Number(
      readFileSync(join(workspaceDir, "app-server-processes.log"), "utf8")
        .split("\n")[0]
        ?.split(":")[2],
    );

    process.kill(bridgePid, "SIGKILL");
    await waitForRuntimeState({
      label: "the runtime reported the unexpected bridge exit",
      predicate: () => topology.bridgeExits.length === 1,
      timeoutMs: 10_000,
    });
    expect(topology.bridgeExits).toEqual([{ expected: false }]);
    await waitForRuntimeState({
      label: "both app-server children exited",
      predicate: () => !isAlive(child1) && !isAlive(child2),
      timeoutMs: 10_000,
    });
    expect(runtime.hasThread("t1")).toBe(false);
    expect(runtime.hasThread("t2")).toBe(false);
  }, 30_000);
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
}
