import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createStandaloneBuiltinCompactCommandInput,
  type PermissionMode,
  type PromptMode,
} from "@omnyo/domain";
import {
  BRIDGE_JSON_RPC_ERRORS,
  THREAD_DELTA_NOTIFICATION_METHOD,
} from "@omnyo/provider-bridge-protocol";
import { ACP_BRIDGE_MCP_SERVER_NAME } from "../acp/tool-proxy-mcp.js";
import { z } from "zod";
import {
  CLIENT_REQUEST_ID,
  acpLaunchSpec,
  compactCommandInput,
  createAcpBridgeTestEnv,
  deltaKindsOf,
  executionOptions,
  launchProviderOptions,
  loggedAcpRequests,
  loggedPrompts,
  providerThreadIdOf,
  realSetTimeout,
  setConfigRequests,
  waitForFileWithRealTimer,
  type AgentLaunchArgs,
} from "./bridge-test-harness.js";

vi.mock("@omnyo/process-utils", async (original) => ({
  ...(await original<typeof import("@omnyo/process-utils")>()),
  hasInteractiveWindowsSession: async () => true,
}));

let env: ReturnType<typeof createAcpBridgeTestEnv>;

beforeEach(() => {
  env = createAcpBridgeTestEnv();
});

afterEach(async () => {
  await env.cleanup();
});

describe("acp bridge lifecycle and recovery", () => {
  it("keeps partial output from the cancelled prompt then continues", async () => {
    const { providerThreadId } = await env.startThread();

    expect(providerThreadId).not.toBe("");

    const startRes = await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "slow first", mentions: [] }],
    });

    expect(startRes.error).toBeUndefined();
    await env.waitFor(
      () =>
        env.agentMessageTexts().includes("echo:slow first") ? true : undefined,
      "first prompt echo",
    );

    const steerRes = await env.sendTurn("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "steered", mentions: [] }],
    });

    expect(steerRes.error).toBeUndefined();

    const completed = await env.waitForTurnCompleted();
    expect(completed).toMatchObject({ status: "completed" });
    expect(env.agentMessageTexts().join("")).toContain("echo:slow first");
    expect(env.agentMessageTexts().join("")).toContain("echo:steered");
    expect(env.threadEventsOfType("turn/started")).toHaveLength(1);
    expect(env.threadEventsOfType("turn/completed")).toHaveLength(1);
    expect(env.notifications("session/replaced")).toHaveLength(0);
  });

  it.each([
    { code: -32002, message: "Resource not found" },
    { code: -32602, message: "Invalid params: session not found: abc" },
    { code: -32602, message: "Session abc not found" },
    {
      code: -32603,
      message: "Internal error",
      data: { details: "Session abc not found" },
    },
    {
      code: -32603,
      message: "Internal error",
      data: { details: "session lock unavailable for abc" },
    },
  ])("rebuilds a lost session on the next turn: $message", async (error) => {
    const requestLog = join(env.workspaceDir, "lost-session-requests.jsonl");
    const launchLog = join(env.workspaceDir, "lost-session-launches.txt");

    const { providerThreadId } = await env.startThread({
      envVars: {
        FAKE_ACP_LOAD_SESSION: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
        FAKE_ACP_LAUNCH_LOG: launchLog,
        FAKE_ACP_LOST_SESSION_ERROR: JSON.stringify(error),
        FAKE_ACP_LOST_SESSION_FILE: join(env.workspaceDir, "lost-session-once"),
      },
    });

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "first", mentions: [] }],
    });
    expect(await env.waitForTurnCompleted()).toMatchObject({
      status: "failed",
    });
    expect(env.notifications("session/replaced")).toHaveLength(0);
    await env.completeTurnWith(providerThreadId, "follow-up");
    expect(env.threadEventsOfType("turn/completed")[1]).toMatchObject({
      status: "completed",
    });
    expect(env.agentMessageTexts()).toContain("echo:follow-up");
    expect(env.notifications("session/replaced")).toHaveLength(1);
    expect(env.notifications("session/replaced")[0]?.params).toMatchObject({
      contextLost: false,
      reason:
        "The ACP agent lost its session; the session was rebuilt before continuing.",
    });
    expect(readFileSync(launchLog, "utf8").trim().split("\n")).toHaveLength(2);
    expect(
      loggedAcpRequests(requestLog).filter((r) => r.method === "session/load"),
    ).toEqual([
      expect.objectContaining({
        params: expect.objectContaining({ sessionId: providerThreadId }),
      }),
    ]);
    expect(
      loggedAcpRequests(requestLog).filter(
        (r) => r.method === "session/prompt",
      ),
    ).toHaveLength(2);
  });

  it.each([
    { code: -32602, message: "Invalid params: model not found" },
    {
      code: -32603,
      message: "Internal error",
      data: { details: "credit balance exhausted" },
    },
    { code: -32000, message: "session quota exceeded" },
  ])(
    "does not rebuild an ACP session for unrelated errors: $message",
    async (error) => {
      const launchLog = join(env.workspaceDir, "unrelated-error-launches.txt");

      const { providerThreadId } = await env.startThread({
        envVars: {
          FAKE_ACP_LOST_SESSION_ERROR: JSON.stringify(error),
          FAKE_ACP_LOST_SESSION_FILE: join(
            env.workspaceDir,
            "unrelated-error-once",
          ),
          FAKE_ACP_LAUNCH_LOG: launchLog,
        },
      });

      await env.completeTurnWith(providerThreadId, "first");
      await env.completeTurnWith(providerThreadId, "second");
      expect(
        env.threadEventsOfType("turn/completed").map((e) => e.status),
      ).toEqual(["failed", "failed"]);
      expect(env.notifications("session/replaced")).toHaveLength(0);
      expect(readFileSync(launchLog, "utf8").trim().split("\n")).toHaveLength(
        1,
      );
    },
  );

  it.each(["resume", "fresh", "failed-load"])(
    "recovers a lost session through %s",
    async (restore) => {
      const requestLog = join(env.workspaceDir, "recovery-route.jsonl");

      const { providerThreadId } = await env.startThread({
        envVars: {
          FAKE_ACP_LOST_SESSION_ERROR: JSON.stringify({
            code: -32602,
            message: "Session not found: abc",
          }),
          FAKE_ACP_LOST_SESSION_FILE: join(env.workspaceDir, "route-lost-once"),
          FAKE_ACP_REQUEST_LOG: requestLog,
          ...(restore === "resume" ? { FAKE_ACP_RESUME_SESSION: "1" } : {}),
          ...(restore === "failed-load" ? { FAKE_ACP_FAIL_LOAD: "1" } : {}),
        },
      });

      await env.completeTurnWith(providerThreadId, "first");
      await env.completeTurnWith(providerThreadId, "follow-up");
      expect(env.threadEventsOfType("turn/completed")[1]).toMatchObject({
        status: "completed",
      });
      expect(env.agentMessageTexts()).toContain("echo:follow-up");
      expect(env.notifications("session/replaced")[0]?.params).toMatchObject({
        contextLost: restore !== "resume",
      });

      if (restore === "resume") {
        expect(
          loggedAcpRequests(requestLog).filter(
            (r) => r.method === "session/resume",
          ),
        ).toHaveLength(1);
      } else {
        expect(env.threadEventsOfType("provider/warning")).not.toHaveLength(0);
      }
    },
  );

  it("rebuilds after a compaction request loses the session", async () => {
    const { providerThreadId } = await env.startThread({
      envVars: {
        FAKE_ACP_LOAD_SESSION: "1",
        FAKE_ACP_LOST_SESSION_ERROR: JSON.stringify({
          code: -32002,
          message: "Resource not found",
        }),
        FAKE_ACP_LOST_SESSION_FILE: join(env.workspaceDir, "compact-lost-once"),
      },
    });

    await env.sendTurn("turn/start", providerThreadId, {
      input: createStandaloneBuiltinCompactCommandInput(),
    });
    expect(await env.waitForTurnCompleted()).toMatchObject({
      status: "failed",
    });
    await env.completeTurnWith(providerThreadId, "follow-up");
    expect(env.threadEventsOfType("turn/completed")[1]).toMatchObject({
      status: "completed",
    });
    expect(env.notifications("session/replaced")).toHaveLength(1);
  });

  it.each([
    {
      name: "a native model change",
      extraEnv: { FAKE_ACP_MODEL_CONFIG: "1" },
      turnOptions: (launch: AgentLaunchArgs) =>
        executionOptions({
          model: "fake/strong",
          providerOptions: launchProviderOptions(launch),
        }),
      followUpText: "echo-selected-model",
      expectedReply: "selected-model:fake/strong",
    },
    {
      name: "a session option request",
      extraEnv: { FAKE_ACP_SESSION_OPTIONS: "1" },
      turnOptions: () => ({
        ...executionOptions(),
        sessionOptions: { approach: "plan" },
      }),
      followUpText: "follow-up",
      expectedReply: "echo:follow-up",
    },
  ])(
    "rebuilds when $name loses the session before prompting",
    async ({ extraEnv, turnOptions, followUpText, expectedReply }) => {
      const requestLog = join(env.workspaceDir, "config-lost.jsonl");

      const launch: AgentLaunchArgs = {
        envVars: {
          FAKE_ACP_LOAD_SESSION: "1",
          ...extraEnv,
          FAKE_ACP_LOST_SESSION_ON_CONFIG: "1",
          FAKE_ACP_LOST_SESSION_ERROR: JSON.stringify({
            code: -32002,
            message: "Resource not found",
          }),
          FAKE_ACP_LOST_SESSION_FILE: join(
            env.workspaceDir,
            "config-lost-once",
          ),
          FAKE_ACP_REQUEST_LOG: requestLog,
        },
      };

      const { providerThreadId } = await env.startThread(launch);
      const opts = turnOptions(launch);

      const response = await env.sendTurn("turn/start", providerThreadId, {
        input: [{ type: "text", text: "first", mentions: [] }],
        options: opts,
      });

      expect(response.error?.message).toMatch(/Resource not found/);
      expect(
        loggedAcpRequests(requestLog).filter(
          (r) => r.method === "session/prompt",
        ),
      ).toHaveLength(0);
      await env.completeTurnWith(providerThreadId, followUpText, opts);
      expect(env.agentMessageTexts()).toContain(expectedReply);
      expect(env.notifications("session/replaced")).toHaveLength(1);
    },
  );

  it.each(["0", "1"])(
    "rebuilds a stuck agent after a steer cancellation error (session/load=%s)",
    async (loadSession) => {
      const promptLog = join(env.workspaceDir, "prompts.jsonl");

      const { providerThreadId } = await env.startThread({
        envVars: {
          FAKE_ACP_LOAD_SESSION: loadSession,
          FAKE_ACP_CANCEL_ERROR: "1",
          FAKE_ACP_PROMPT_LOG: promptLog,
        },
      });

      await env.sendTurn("turn/start", providerThreadId, {
        input: [{ type: "text", text: "hang", mentions: [] }],
      });
      await env.waitFor(
        () => (loggedPrompts(promptLog).includes("hang") ? true : undefined),
        "pending prompt",
      );
      await env.sendTurn("turn/steer", providerThreadId, {
        expectedTurnId: "turn-1",
        clientRequestId: "creq_bcdefghjkm",
        input: [{ type: "text", text: "steered", mentions: [] }],
      });
      expect(await env.waitForTurnCompleted()).toMatchObject({
        status: "failed",
      });
      expect(env.notifications("error").at(-1)?.params).toMatchObject({
        message:
          "Internal error: 'NoneType' object has no attribute 'startswith'",
      });
      expect(env.agentMessageTexts()).not.toContain("echo:steered");
      expect(
        env.emittedDeltaKinds().filter((kind) => kind === "input.accepted"),
      ).toHaveLength(1);

      await env.sendTurn("turn/start", providerThreadId, {
        input: [{ type: "text", text: "follow-up", mentions: [] }],
      });
      await env.waitFor(
        () => env.threadEventsOfType("turn/completed")[1],
        "follow-up completion",
      );
      expect(env.threadEventsOfType("turn/completed")[1]).toMatchObject({
        status: "completed",
      });
      expect(env.agentMessageTexts()).toContain("echo:follow-up");
      expect(env.agentMessageTexts()).not.toContain(
        "Queued for the next turn. (1 queued)",
      );
      expect(
        env.notifications("session/replaced").at(-1)?.params,
      ).toMatchObject({ contextLost: loadSession === "0" });
    },
  );

  it("delivers stacked steers on the same turn", async () => {
    const { providerThreadId } = await env.startThread();

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });

    await Promise.all([
      env.sendTurn("turn/steer", providerThreadId, {
        expectedTurnId: "turn-1",
        input: [{ type: "text", text: "first-steer", mentions: [] }],
      }),
      env.sendTurn("turn/steer", providerThreadId, {
        expectedTurnId: "turn-1",
        input: [{ type: "text", text: "second-steer", mentions: [] }],
      }),
    ]);

    const completed = await env.waitForTurnCompleted();
    expect(completed).toMatchObject({ status: "completed" });
    expect(env.agentMessageTexts().join("")).toContain("echo:first-steer");
    expect(env.agentMessageTexts().join("")).toContain("echo:second-steer");
    expect(env.threadEventsOfType("turn/started")).toHaveLength(1);
    expect(env.threadEventsOfType("turn/completed")).toHaveLength(1);
  });

  it("cancels a stacked steer prompt that also hangs", async () => {
    const { providerThreadId } = await env.startThread();

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });

    await Promise.all([
      env.sendTurn("turn/steer", providerThreadId, {
        expectedTurnId: "turn-1",
        input: [{ type: "text", text: "hang again", mentions: [] }],
      }),
      env.sendTurn("turn/steer", providerThreadId, {
        expectedTurnId: "turn-1",
        input: [{ type: "text", text: "second-steer", mentions: [] }],
      }),
    ]);

    const completed = await env.waitForTurnCompleted();
    expect(completed).toMatchObject({ status: "completed" });
    expect(env.agentMessageTexts()).toContain("echo:second-steer");
    expect(env.threadEventsOfType("turn/started")).toHaveLength(1);
    expect(env.threadEventsOfType("turn/completed")).toHaveLength(1);
  });

  it("runs the builtin /compact command as compaction, not as a prompt", async () => {
    const promptLog = join(env.workspaceDir, "compact-prompt-log.jsonl");

    const { providerThreadId } = await env.startThread({
      envVars: { FAKE_ACP_PROMPT_LOG: promptLog },
    });

    const turnRes = await env.sendTurn("turn/start", providerThreadId, {
      input: compactCommandInput(),
    });

    expect(turnRes.error).toBeUndefined();

    const completed = await env.waitForTurnCompleted();
    expect(completed).toMatchObject({ status: "completed" });
    expect(env.threadEventsOfType("thread/compacted")).toHaveLength(1);
    expect(
      env
        .threadEvents()
        .filter(
          (event) =>
            event.type === "item/started" &&
            (event.item as { type?: string } | undefined)?.type ===
              "contextCompaction",
        ),
    ).toHaveLength(1);
    expect(loggedPrompts(promptLog)).toEqual(["/compact"]);
    expect(env.agentMessageTexts()).not.toContain("echo:/compact");
  });

  it("shows one compaction row when the agent reports /compact afterwards through a vendor extension notification", async () => {
    const { providerThreadId } = await env.startThread({
      envVars: { FAKE_ACP_COMPACT_EXTENSION: "1" },
    });

    const turnRes = await env.sendTurn("turn/start", providerThreadId, {
      input: compactCommandInput(),
    });

    expect(turnRes.error).toBeUndefined();
    expect(await env.waitForTurnCompleted()).toMatchObject({
      status: "completed",
    });

    await new Promise((resolve) => setTimeout(resolve, 400));

    const nextTurnRes = await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "after compaction", mentions: [] }],
    });

    expect(nextTurnRes.error).toBeUndefined();
    await env.waitFor(
      () =>
        env.threadEventsOfType("turn/completed").length === 2
          ? true
          : undefined,
      "turn after compaction",
    );
    expect(env.threadEventsOfType("thread/compacted")).toHaveLength(1);
    expect(
      env
        .threadEventsOfType("item/started")
        .filter(
          (event) =>
            (event.item as { type?: string } | undefined)?.type ===
            "contextCompaction",
        ),
    ).toHaveLength(1);
    expect(env.threadEventsOfType("turn/started")).toHaveLength(2);
  });

  it("fails the compaction turn legibly when the agent rejects the request", async () => {
    const { providerThreadId } = await env.startThread({
      envVars: { FAKE_ACP_PROMPT_ERROR: "1" },
    });

    const turnRes = await env.sendTurn("turn/start", providerThreadId, {
      input: compactCommandInput(),
    });

    expect(turnRes.error).toBeUndefined();

    const completed = await env.waitForTurnCompleted();
    expect(completed).toMatchObject({
      status: "failed",
      error: { message: "Fake prompt failure" },
    });
    expect(env.threadEventsOfType("thread/compacted")).toEqual([]);
  });

  it("does not report an ACP refusal as successful compaction", async () => {
    const { providerThreadId } = await env.startThread({
      envVars: { FAKE_ACP_COMPACT_STOP_REASON: "refusal" },
    });

    const turnRes = await env.sendTurn("turn/start", providerThreadId, {
      input: compactCommandInput(),
    });

    expect(turnRes.error).toBeUndefined();

    const completed = await env.waitForTurnCompleted();
    expect(completed).toMatchObject({
      status: "failed",
      error: { message: "Agent stopped compaction: refusal" },
    });
    expect(env.threadEventsOfType("thread/compacted")).toEqual([]);
  });

  it.each([
    { dialect: "generic", startArgs: {} },
    { dialect: "OpenCode", startArgs: { dialectId: "opencode" } },
  ])(
    "does not apply OMP compaction prose to $dialect ACP",
    async ({ startArgs }) => {
      const { providerThreadId } = await env.startThread({
        ...startArgs,
        envVars: {
          FAKE_ACP_COMPACT_AGENT_MESSAGE:
            "The first compaction failed, but retry succeeded and the context is now smaller.",
        },
      });

      const turnRes = await env.sendTurn("turn/start", providerThreadId, {
        input: compactCommandInput(),
      });

      expect(turnRes.error).toBeUndefined();

      const completed = await env.waitForTurnCompleted();
      expect(completed).toMatchObject({ status: "completed" });
      expect(env.threadEventsOfType("thread/compacted")).toHaveLength(1);
    },
  );

  it.each([
    [
      "fails the compaction turn when the agent reports the failure in an end-turn message",
      "Compaction failed: summary model rejected the request",
      "failed",
    ],
    [
      "completes a no-op compaction turn without reporting a compacted context",
      "Compaction failed: Nothing to compact (session too small)",
      "skipped",
    ],
    [
      "keeps classifying a no-op compaction when the agent rewords its prose",
      "compaction failed: nothing to compact — the session is still small",
      "skipped",
    ],
    [
      "fails the compaction turn when the failure report is reworded or preceded by other text",
      "Tried shrinking the context.\nCompaction failed: session is locked by another compaction",
      "failed",
    ],
  ])("%s", async (_name, message, outcome) => {
    const { providerThreadId } = await env.startThread({
      dialectId: "omp",
      envVars: { FAKE_ACP_COMPACT_AGENT_MESSAGE: message },
    });

    const turnRes = await env.sendTurn("turn/start", providerThreadId, {
      input: compactCommandInput(),
    });

    expect(turnRes.error).toBeUndefined();

    const completed = await env.waitForTurnCompleted();
    expect(env.threadEventsOfType("thread/compacted")).toEqual([]);

    if (outcome === "failed") {
      expect(completed).toMatchObject({
        status: "failed",
        error: { message },
      });

      return;
    }

    expect(completed).toMatchObject({ status: "completed" });
    expect(env.threadEventsOfType("provider/warning").at(-1)).toMatchObject({
      category: "compaction-skipped",
      summary: "Context compaction skipped",
      details: message,
    });
  });

  it("accepts turn input only after the prompt carrying it goes out", async () => {
    const { providerThreadId } = await env.startThread();
    await env.completeTurnWith(providerThreadId, "hello there");

    const deltaKinds = env.emittedDeltaKinds();
    expect(deltaKinds.indexOf("input.accepted")).toBe(
      deltaKinds.indexOf("turn.open") + 1,
    );
  });

  it("never accepts a queued steer the stopped turn did not send", async () => {
    const { providerThreadId } = await env.startThread();

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });
    await env.sendTurn("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "never sent", mentions: [] }],
    });
    await env.stopThread(providerThreadId);
    await env.waitForTurnCompleted();

    expect(env.threadEventsOfType("turn/input/accepted")).toHaveLength(1);
  });

  it("rejects steers when no turn is active", async () => {
    const { providerThreadId } = await env.startThread();

    const response = await env.sendTurn("turn/steer", providerThreadId, {
      expectedTurnId: "turn-1",
      input: [{ type: "text", text: "late", mentions: [] }],
    });

    expect(response.error?.code).toBe(BRIDGE_JSON_RPC_ERRORS.NO_ACTIVE_TURN);
    expect(response.error?.message).toMatch(/No active turn/);
  });

  it("cancels the active turn on thread/stop", async () => {
    const { providerThreadId } = await env.startThread();

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });
    expect((await env.stopThread(providerThreadId)).result).toEqual({
      ok: true,
    });
    expect(await env.waitForTurnCompleted()).toMatchObject({
      status: "interrupted",
    });
  });

  it("settles the interrupted turn itself when the agent ignores session/cancel", async () => {
    const { providerThreadId } = await env.startThread({
      envVars: { FAKE_ACP_IGNORE_CANCEL: "1" },
    });

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "hang", mentions: [] }],
    });

    const stopResponse = await env.stopThread(providerThreadId);
    expect(stopResponse.result).toEqual({ ok: true });

    const stopIndex = env.session.messages.indexOf(stopResponse);

    const boundaryIndex = env.session.messages.findIndex((m) =>
      deltaKindsOf(m).includes("turn.boundary"),
    );

    expect(boundaryIndex).toBeGreaterThan(-1);
    expect(boundaryIndex).toBeLessThan(stopIndex);
    const completed = env.threadEventsOfType("turn/completed");
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({ status: "interrupted" });

    await new Promise((resolveTick) => realSetTimeout(resolveTick, 200));
    expect(env.threadEventsOfType("turn/completed")).toHaveLength(1);
    expect(env.notifications("error")).toEqual([]);
  }, 15_000);

  it("forks an advertised ACP session with the target cwd and MCP servers", async () => {
    const forkLog = join(env.workspaceDir, "fork-params.json");

    const response = await env.session.request("thread/fork", {
      threadId: "thread-fork",
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        model: "fake/strong",
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_FORK_SESSION: "1",
              FAKE_ACP_FORK_LOG: forkLog,
              FAKE_ACP_MODELS_FIELD: "1",
            },
          }),
        },
      }) as Record<string, never>,
      dynamicTools: [
        {
          name: "fork_tool",
          description: "Tool available to the fork",
          inputSchema: { type: "object" },
        },
      ] as never[],
      sourceProviderThreadId: "source-session",
    });

    const forkedId = providerThreadIdOf(response);
    env.registerThread("thread-fork", forkedId);
    expect(forkedId).toMatch(/^fake-fork-/u);

    await waitForFileWithRealTimer(forkLog);
    expect(JSON.parse(readFileSync(forkLog, "utf8"))).toMatchObject({
      sessionId: "source-session",
      cwd: env.workspaceDir,
      mcpServers: [{ name: ACP_BRIDGE_MCP_SERVER_NAME }],
    });
    expect(env.notifications("thread/identity").at(-1)?.params).toEqual({
      threadId: "thread-fork",
      providerThreadId: forkedId,
      sessionRestorable: false,
    });

    await env.completeTurnWith(forkedId, "echo-mcp-servers");
    expect(env.agentMessageTexts()).toContain(
      `mcp-servers:${ACP_BRIDGE_MCP_SERVER_NAME}`,
    );

    await env.completeTurnWith(forkedId, "echo-selected-model");
    expect(env.agentMessageTexts()).toContain("selected-model:fake/strong");
  });

  it("rejects a checkpoint fork before session/fork", async () => {
    const forkLog = join(env.workspaceDir, "checkpoint-fork-params.json");

    const response = await env.session.request("thread/fork", {
      threadId: "thread-checkpoint-fork",
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: { FAKE_ACP_FORK_SESSION: "1", FAKE_ACP_FORK_LOG: forkLog },
          }),
        },
      }) as Record<string, never>,
      sourceProviderThreadId: "source-session",
      sourceProviderCheckpointId: "message-7",
    });

    expect(response.error?.message).toMatch(/cannot fork at a checkpoint/u);
    expect(existsSync(forkLog)).toBe(false);
    expect(env.notifications("thread/identity")).toEqual([]);
  });

  it("rejects a fork result that reuses the source session id", async () => {
    const response = await env.session.request("thread/fork", {
      threadId: "thread-colliding-fork",
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_FORK_SESSION: "1",
              FAKE_ACP_FORK_REUSE_SOURCE_ID: "1",
            },
          }),
        },
      }) as Record<string, never>,
      sourceProviderThreadId: "source-session",
    });

    expect(response.error?.message).toMatch(
      /returned an active session ID for session\/fork/u,
    );
    expect(env.notifications("thread/identity")).toEqual([]);
  });

  it("rejects fork before session/fork when the agent omits the capability", async () => {
    const forkLog = join(env.workspaceDir, "unsupported-fork-params.json");

    const response = await env.session.request("thread/fork", {
      threadId: "thread-unsupported-fork",
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_FORK_LOG: forkLog,
              FAKE_ACP_AUTH_METHODS: "agent.login",
              FAKE_ACP_AUTH_OPTIONAL: "1",
            },
          }),
        },
      }) as Record<string, never>,
      sourceProviderThreadId: "source-session",
    });

    expect(response.error?.message).toMatch(
      /does not advertise session\/fork support/u,
    );
    expect(response.error?.data).toBeUndefined();
    expect(existsSync(forkLog)).toBe(false);
    expect(env.notifications("thread/identity")).toEqual([]);
  });

  it("emits session.reset after identity at every construction (start, resume, fork)", async () => {
    const resetIndexesFor = (threadId: string): number[] =>
      env.session.messages.flatMap((message, index) => {
        if (message.method !== "thread/delta") return [];

        const params = message.params as {
          threadId?: unknown;
          deltas?: unknown;
        };

        return params.threadId === threadId &&
          Array.isArray(params.deltas) &&
          params.deltas.some(
            (delta) => (delta as { kind?: unknown }).kind === "session.reset",
          )
          ? [index]
          : [];
      });

    const identityIndexesFor = (threadId: string): number[] =>
      env.session.messages.flatMap((message, index) =>
        message.method === "thread/identity" &&
        (message.params as { threadId?: unknown }).threadId === threadId
          ? [index]
          : [],
      );

    const first = await env.startThread({
      envVars: { FAKE_ACP_LOAD_SESSION: "1" },
    });

    expect(resetIndexesFor(first.appThreadId)).toHaveLength(1);
    await env.stopThread(first.providerThreadId);

    const resumeResponse = await env.session.request("thread/resume", {
      threadId: first.appThreadId,
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: { FAKE_ACP_LOAD_SESSION: "1" },
          }),
        },
      }) as Record<string, never>,
      providerThreadId: first.providerThreadId,
    });

    expect(resumeResponse.error).toBeUndefined();
    env.registerThread(first.appThreadId, first.providerThreadId);
    const resets = resetIndexesFor(first.appThreadId);
    const identities = identityIndexesFor(first.appThreadId);
    expect(resets).toHaveLength(2);
    expect(identities).toHaveLength(2);
    expect(resets[0]).toBeGreaterThan(identities[0] ?? Infinity);
    expect(resets[1]).toBeGreaterThan(identities[1] ?? Infinity);

    const forkResponse = await env.session.request("thread/fork", {
      threadId: "thread-fork-reset",
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: { FAKE_ACP_FORK_SESSION: "1" },
          }),
        },
      }) as Record<string, never>,
      sourceProviderThreadId: "source-session",
    });

    const forkProviderThreadId = providerThreadIdOf(forkResponse);
    env.registerThread("thread-fork-reset", forkProviderThreadId);
    const forkResets = resetIndexesFor("thread-fork-reset");
    const forkIdentities = identityIndexesFor("thread-fork-reset");
    expect(forkResets).toHaveLength(1);
    expect(forkResets[0]).toBeGreaterThan(forkIdentities[0] ?? Infinity);
  });

  it("surfaces Grok context window size and prompt usage from session _meta", async () => {
    const { appThreadId, providerThreadId } = await env.startThread({
      dialectId: "grok",
      envVars: { FAKE_ACP_GROK_CONTEXT: "1" },
    });

    expect(env.contextWindowDeltasFor(appThreadId)).toEqual([
      { used: 0, size: 500_000 },
    ]);
    await env.completeTurnWith(providerThreadId, "hello");
    expect(env.contextWindowDeltasFor(appThreadId)).toEqual([
      { used: 0, size: 500_000 },
      { used: 17_504, size: 500_000 },
    ]);
  });

  it("ignores Grok-shaped session _meta on other ACP dialects", async () => {
    const { appThreadId, providerThreadId } = await env.startThread({
      envVars: { FAKE_ACP_GROK_CONTEXT: "1" },
    });

    expect(env.contextWindowDeltasFor(appThreadId)).toEqual([]);
    await env.completeTurnWith(providerThreadId, "hello");
    expect(env.contextWindowDeltasFor(appThreadId)).toEqual([]);
  });

  it("holds an agent update written with the session/new response until thread/identity is out, and leaves out what the agent said before any prompt", async () => {
    const { appThreadId } = await env.startThread({
      envVars: { FAKE_ACP_UPDATES_WITH_SESSION_RESPONSE: "1" },
    });

    const wire = env.messagesForThread(appThreadId);

    const identityIndex = wire.findIndex(
      (message) => message.method === "thread/identity",
    );

    const firstDeltaIndex = wire.findIndex(
      (message) => message.method === THREAD_DELTA_NOTIFICATION_METHOD,
    );

    expect(identityIndex).toBeGreaterThan(-1);
    expect(firstDeltaIndex).toBeGreaterThan(identityIndex);
    const kinds = wire.flatMap(deltaKindsOf);
    expect(kinds[0]).toBe("session.reset");
    expect(kinds).not.toContain("item.textDelta");
    expect(kinds).not.toContain("turn.open");
    expect(env.contextWindowDeltasFor(appThreadId)).toEqual([
      { used: 12_345, size: 200_000 },
    ]);
  });

  it("holds an agent update written with the session/fork response until the fork's thread/identity is out", async () => {
    const source = await env.startThread({
      envVars: { FAKE_ACP_FORK_SESSION: "1" },
    });

    const forkThreadId = "thread-fork-with-updates";

    const forkResponse = await env.session.request("thread/fork", {
      threadId: forkThreadId,
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_FORK_SESSION: "1",
              FAKE_ACP_UPDATES_WITH_SESSION_RESPONSE: "1",
            },
          }),
        },
      }) as Record<string, never>,
      sourceProviderThreadId: source.providerThreadId,
    });

    const forkedProviderThreadId = providerThreadIdOf(forkResponse);
    env.registerThread(forkThreadId, forkedProviderThreadId);

    const wire = env.messagesForThread(forkThreadId);

    const identityIndex = wire.findIndex(
      (message) => message.method === "thread/identity",
    );

    const firstDeltaIndex = wire.findIndex(
      (message) => message.method === THREAD_DELTA_NOTIFICATION_METHOD,
    );

    expect(identityIndex).toBeGreaterThan(-1);
    expect(firstDeltaIndex).toBeGreaterThan(identityIndex);
    expect(env.contextWindowDeltasFor(forkThreadId)).toEqual([
      { used: 12_345, size: 200_000 },
    ]);
  });

  it("forwards context usage reported during session/load", async () => {
    const first = await env.startThread({
      envVars: { FAKE_ACP_LOAD_SESSION: "1" },
    });

    await env.stopThread(first.providerThreadId);

    const response = await env.session.request("thread/resume", {
      threadId: first.appThreadId,
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_LOAD_SESSION: "1",
              FAKE_ACP_USAGE_ON_LOAD: "1",
            },
          }),
        },
      }) as Record<string, never>,
      providerThreadId: first.providerThreadId,
    });

    env.registerThread(first.appThreadId, first.providerThreadId);
    expect(response.result).toEqual({
      providerThreadId: first.providerThreadId,
      sessionRestorable: true,
    });
    expect(
      env.threadEventsOfType("thread/contextWindowUsage/updated").at(-1),
    ).toMatchObject({
      contextWindowUsage: {
        usedTokens: 24_000,
        modelContextWindow: 128_000,
        estimated: false,
      },
    });
    expect(env.threadEventsOfType("provider/warning")).toHaveLength(0);
  });

  it("ignores load-time context usage for a different session", async () => {
    const first = await env.startThread({
      envVars: { FAKE_ACP_LOAD_SESSION: "1" },
    });

    await env.stopThread(first.providerThreadId);

    const response = await env.session.request("thread/resume", {
      threadId: first.appThreadId,
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_LOAD_SESSION: "1",
              FAKE_ACP_USAGE_ON_LOAD: "1",
              FAKE_ACP_USAGE_SESSION_ID: "different-session",
            },
          }),
        },
      }) as Record<string, never>,
      providerThreadId: first.providerThreadId,
    });

    env.registerThread(first.appThreadId, first.providerThreadId);
    expect(response.result).toEqual({
      providerThreadId: first.providerThreadId,
      sessionRestorable: true,
    });
    expect(env.threadEventsOfType("thread/contextWindowUsage/updated")).toEqual(
      [],
    );
  });

  it("discards load-time context usage when session/load fails", async () => {
    const first = await env.startThread({
      envVars: { FAKE_ACP_LOAD_SESSION: "1" },
    });

    await env.stopThread(first.providerThreadId);

    const response = await env.session.request("thread/resume", {
      threadId: first.appThreadId,
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_FAIL_LOAD: "1",
              FAKE_ACP_USAGE_ON_LOAD: "1",
            },
          }),
        },
      }) as Record<string, never>,
      providerThreadId: first.providerThreadId,
    });

    const resumedId = providerThreadIdOf(response);
    env.registerThread(first.appThreadId, resumedId);
    expect(resumedId).not.toBe(first.providerThreadId);
    expect(env.threadEventsOfType("thread/contextWindowUsage/updated")).toEqual(
      [],
    );
    expect(env.threadEventsOfType("provider/warning")).not.toHaveLength(0);
  });

  it("re-applies ACP-native reasoning after session/load resume", async () => {
    const cfgVars = {
      FAKE_ACP_LOAD_SESSION: "1",
      FAKE_ACP_MODEL_CONFIG: "1",
      FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
    };

    const first = await env.startThread({ envVars: cfgVars });
    await env.stopThread(first.providerThreadId);

    const response = await env.session.request("thread/resume", {
      threadId: first.appThreadId,
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        model: "fake/strong",
        reasoningLevel: "high",
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({ envVars: cfgVars }),
        },
      }) as Record<string, never>,
      providerThreadId: first.providerThreadId,
    });

    env.registerThread(first.appThreadId, first.providerThreadId);
    expect(response.result).toEqual({
      providerThreadId: first.providerThreadId,
      sessionRestorable: true,
    });
    await env.completeTurnWith(first.providerThreadId, "echo-selected-effort");
    expect(env.agentMessageTexts()).toContain("selected-effort:high");
  });

  it("falls back to a fresh session with a warning when load is unsupported", async () => {
    const response = await env.session.request("thread/resume", {
      threadId: "thread-resume-fallback",
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: { acpLaunchSpec: acpLaunchSpec({}) },
      }) as Record<string, never>,
      providerThreadId: "fake-sess-stale",
    });

    const providerThreadId = providerThreadIdOf(response);
    expect(providerThreadId).not.toBe("fake-sess-stale");
    env.registerThread("thread-resume-fallback", providerThreadId);
    expect(env.threadEventsOfType("provider/warning")).not.toHaveLength(0);
  });

  it("reports unexpected agent exits as a single provider error", async () => {
    const { appThreadId, providerThreadId } = await env.startThread();

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "die", mentions: [] }],
    });

    const errors = await env.waitFor(() => {
      const list = env.notifications("error");

      return list.length > 0 ? list : undefined;
    }, "agent exit error notification");

    expect(errors).toHaveLength(1);
    expect(errors[0]?.params).toMatchObject({ threadId: appThreadId });
    expect(env.threadEventsOfType("turn/completed").at(-1)).toMatchObject({
      status: "failed",
    });

    await env.completeTurnWith(providerThreadId, "after");
    expect(
      env.threadEventsOfType("turn/completed").map((e) => e.status),
    ).toEqual(["failed", "completed"]);
    expect(env.agentMessageTexts()).toContain("echo:after");
  });

  it.each([
    { loadSession: "0", failLoad: "0", activeTurn: false },
    { loadSession: "1", failLoad: "0", activeTurn: false },
    { loadSession: "1", failLoad: "1", activeTurn: false },
    { loadSession: "0", failLoad: "0", activeTurn: true },
    { loadSession: "1", failLoad: "0", activeTurn: true },
    { loadSession: "1", failLoad: "1", activeTurn: true },
  ])(
    "recovers after an external agent exit (load=$loadSession, failLoad=$failLoad, active=$activeTurn)",
    async ({ loadSession, failLoad, activeTurn }) => {
      const readyFile = join(env.workspaceDir, "agent-ready");
      const promptLog = join(env.workspaceDir, "prompts.jsonl");
      const requestLog = join(env.workspaceDir, "requests.jsonl");

      const { appThreadId, providerThreadId } = await env.startThread({
        envVars: {
          FAKE_ACP_LOAD_SESSION: loadSession,
          FAKE_ACP_FAIL_LOAD: failLoad,
          FAKE_ACP_READY_FILE: readyFile,
          FAKE_ACP_PROMPT_LOG: promptLog,
          FAKE_ACP_REQUEST_LOG: requestLog,
        },
      });

      await env.sendTurn("turn/start", providerThreadId, {
        input: [
          { type: "text", text: activeTurn ? "hang" : "before", mentions: [] },
        ],
      });

      if (activeTurn) {
        await env.waitFor(
          () => loggedPrompts(promptLog).includes("hang") || undefined,
          "pending prompt before exit",
        );
      } else {
        expect(await env.waitForTurnCompleted()).toMatchObject({
          status: "completed",
        });
      }

      process.kill(Number(readFileSync(readyFile, "utf8")), "SIGTERM");
      await env.waitForAgentExit(readyFile);

      const error = await env.waitFor(
        () => env.notifications("error").at(-1),
        "external agent exit notification",
      );

      expect(error.params).toMatchObject({
        threadId: appThreadId,
        message: expect.stringContaining("exited unexpectedly"),
      });
      expect(env.notifications("error")).toHaveLength(1);

      if (activeTurn) {
        expect(env.threadEventsOfType("turn/completed").at(-1)).toMatchObject({
          status: "failed",
        });
      }

      await env.completeTurnWith(providerThreadId, "after");
      expect(env.threadEventsOfType("turn/completed").at(-1)).toMatchObject({
        status: "completed",
      });
      expect(env.agentMessageTexts()).toContain("echo:after");
      const contextLost = loadSession === "0" || failLoad === "1";
      expect(
        env.notifications("session/replaced").at(-1)?.params,
      ).toMatchObject({ threadId: appThreadId, contextLost });
      expect(
        loggedAcpRequests(requestLog).filter(
          (r) => r.method === "session/load",
        ),
      ).toHaveLength(loadSession === "1" ? 1 : 0);

      if (!contextLost) {
        expect(
          env.notifications("thread/identity").at(-1)?.params,
        ).toMatchObject({ threadId: appThreadId, providerThreadId });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "fails the interrupted turn and accepts the next message while an exited agent's process tree is still being cleaned up",
    async () => {
      const readyFile = join(env.workspaceDir, "agent-ready");
      const descendantPidFile = join(env.workspaceDir, "descendant-pid");
      const promptLog = join(env.workspaceDir, "prompts.jsonl");

      const { providerThreadId } = await env.startThread({
        envVars: {
          FAKE_ACP_LINGERING_DESCENDANT_PID_FILE: descendantPidFile,
          FAKE_ACP_READY_FILE: readyFile,
          FAKE_ACP_PROMPT_LOG: promptLog,
        },
      });

      await env.sendTurn("turn/start", providerThreadId, {
        input: [{ type: "text", text: "hang", mentions: [] }],
      });
      await env.waitFor(
        () => loggedPrompts(promptLog).includes("hang") || undefined,
        "pending prompt before exit",
      );
      await waitForFileWithRealTimer(descendantPidFile);
      const descendantPid = Number(readFileSync(descendantPidFile, "utf8"));
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
      });

      try {
        process.kill(Number(readFileSync(readyFile, "utf8")), "SIGTERM");
        expect(await env.waitForTurnCompleted()).toMatchObject({
          status: "failed",
        });
        expect(process.kill(descendantPid, 0)).toBe(true);

        const steer = await env.sendTurn("turn/steer", providerThreadId, {
          expectedTurnId: "turn-1",
          input: [{ type: "text", text: "late steer", mentions: [] }],
        });

        expect(steer.error?.code).toBe(BRIDGE_JSON_RPC_ERRORS.NO_ACTIVE_TURN);

        const nextTurnPromise = env.sendTurn("turn/start", providerThreadId, {
          input: [{ type: "text", text: "after", mentions: [] }],
        });

        await vi.advanceTimersByTimeAsync(2_000);
        expect((await nextTurnPromise).error).toBeUndefined();
        await env.waitFor(
          () => env.threadEventsOfType("turn/completed")[1],
          "recovered turn completion",
        );
        expect(
          env.threadEventsOfType("turn/completed").map((e) => e.status),
        ).toEqual(["failed", "completed"]);
        expect(loggedPrompts(promptLog)).toEqual(["hang", "after"]);
      } finally {
        await vi.advanceTimersByTimeAsync(2_000);
        vi.useRealTimers();
      }
    },
  );

  it("releases a session still under construction: the agent is reaped and the pending thread/start fails", async () => {
    const readyFile = join(env.workspaceDir, "agent-ready");
    const threadId = "thread-release-during-construction";

    const options = executionOptions({
      providerOptions: {
        acpLaunchSpec: acpLaunchSpec({
          envVars: {
            FAKE_ACP_SESSION_NEW_DELAY_MS: "5000",
            FAKE_ACP_READY_FILE: readyFile,
          },
        }),
      },
    });

    let startSettled = false;

    const startPromise = env.session
      .request("thread/start", {
        threadId,
        cwd: env.workspaceDir,
        instructionMode: "append",
        options: options as Record<string, never>,
      })
      .then((res) => {
        startSettled = true;

        return res;
      });

    await waitForFileWithRealTimer(readyFile);
    expect(startSettled).toBe(false);

    const stopResponse = await env.session.stopThread(
      threadId,
      threadId,
      "release",
    );

    expect(stopResponse.result).toEqual({ ok: true });

    const start = await startPromise;
    expect(start.result).toBeUndefined();
    expect(start.error?.message).toMatch(/exited|not running|released/u);
    await env.waitForAgentExit(readyFile);
    expect(
      env
        .messagesForThread(threadId)
        .filter((m) => m.method === "thread/identity"),
    ).toEqual([]);

    const turn = await env.session.request("turn/start", {
      threadId,
      providerThreadId: threadId,
      clientRequestId: CLIENT_REQUEST_ID,
      input: [{ type: "text", text: "ping", mentions: [] }],
      options: options as Record<string, never>,
    });

    expect(turn.error?.message).toBe("No active ACP session");
  });

  it("lets a retried thread/start supersede a construction still in flight for the same thread", async () => {
    const threadId = "thread-retried-construction";
    const slowReadyFile = join(env.workspaceDir, "slow-agent-ready");

    const firstStartPromise = env.session.request("thread/start", {
      threadId,
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            envVars: {
              FAKE_ACP_SESSION_NEW_DELAY_MS: "5000",
              FAKE_ACP_READY_FILE: slowReadyFile,
            },
          }),
        },
      }) as Record<string, never>,
    });

    await waitForFileWithRealTimer(slowReadyFile);
    await env.session.stopThread(threadId, threadId, "release");

    const secondStart = await env.session.request("thread/start", {
      threadId,
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: { acpLaunchSpec: acpLaunchSpec({}) },
      }) as Record<string, never>,
    });

    const liveProviderThreadId = providerThreadIdOf(secondStart);
    env.registerThread(threadId, liveProviderThreadId);

    const first = await firstStartPromise;
    expect(first.result).toBeUndefined();
    expect(first.error).toBeDefined();
    await env.waitForAgentExit(slowReadyFile);
    expect(
      env
        .messagesForThread(threadId)
        .filter((m) => m.method === "thread/identity")
        .map(
          (m) => (m.params as { providerThreadId: string }).providerThreadId,
        ),
    ).toEqual([liveProviderThreadId]);

    await env.completeTurnWith(liveProviderThreadId, "echo-selected-model");
    expect(env.agentMessageTexts()).toContain("selected-model:fake/default");
  });

  it("fails thread/start with a clear error when the agent command is missing", async () => {
    const response = await env.session.request("thread/start", {
      threadId: "thread-missing-agent",
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({
            agent: { command: "definitely-not-a-real-binary-omnyo", args: [] },
          }),
        },
      }) as Record<string, never>,
    });

    expect(response.error?.message).toMatch(
      /definitely-not-a-real-binary-omnyo/,
    );
  });

  it("rejects thread/start without an ACP launch spec", async () => {
    const response = await env.session.request("thread/start", {
      threadId: "thread-no-launch-spec",
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions() as Record<string, never>,
    });

    expect(response.error).toMatchObject({
      code: -32602,
      message: expect.stringContaining("acpLaunchSpec"),
    });
  });
});

describe("acp bridge: work the agent starts on its own", () => {
  const FAKED_TIMERS = ["setTimeout", "clearTimeout"] as const;

  const waitForTurnStartedCount = (count: number) =>
    env.waitFor(
      () =>
        env.threadEventsOfType("turn/started").length >= count
          ? true
          : undefined,
      `turn/started #${count}`,
    );

  const turnStatuses = () =>
    env.threadEventsOfType("turn/completed").map((e) => e.status);

  it("does not show what an agent says before its first prompt, and does not open a turn that would block the prompt", async () => {
    const { providerThreadId } = await env.startThread({
      envVars: { FAKE_ACP_STARTUP_BANNER: "fake agent v1\n\n## Skills" },
    });

    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(env.threadEventsOfType("turn/started")).toHaveLength(0);

    await env.completeTurnWith(providerThreadId, "hello");
    expect(env.threadEventsOfType("turn/started")).toHaveLength(1);
    expect(turnStatuses()).toEqual(["completed"]);
    expect(env.threadEventsOfType("provider/warning")).toEqual([]);
    const texts = env.agentMessageTexts();
    expect(texts).toHaveLength(1);
    expect(texts.join("")).not.toContain("fake agent v1");
  });

  it("says so when the agent ends a prompted turn without sending anything, and stays quiet when it replied", async () => {
    const { providerThreadId } = await env.startThread();

    await env.completeTurnWith(providerThreadId, "hello");
    expect(env.threadEventsOfType("provider/warning")).toEqual([]);

    await env.completeTurnWith(providerThreadId, "end-silently");
    expect(env.threadEventsOfType("provider/warning")).toMatchObject([
      { summary: "The agent ended the turn without replying" },
    ]);
    expect(turnStatuses()).toEqual(["completed", "completed"]);
  });

  const server = {
    sessionUpdate: "tool_call",
    toolCallId: "server",
    kind: "execute",
    status: "in_progress",
    title: "Run command",
    rawInput: {
      command:
        "cd mobile && env -u CI MODE=local pnpm exec expo start --dev-client --port 8081 > dev.log 2>&1",
    },
  };

  const reply = (text: string) => ({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  });

  const updates = (...events: unknown[]) =>
    "turn-updates:" + JSON.stringify(events);

  it("ends an Antigravity reply with a persistent server and isolates its late updates from the next turn", async () => {
    const { providerThreadId } = await env.startThread({
      dialectId: "antigravity",
    });

    const answer = "Preview ready. ".repeat(200);
    await env.completeTurnWith(
      providerThreadId,
      updates(server, reply(answer)),
    );
    expect(turnStatuses()).toEqual(["completed"]);
    expect(env.agentMessageTexts()).toEqual([answer]);

    const late = {
      sessionUpdate: "tool_call_update",
      toolCallId: server.toolCallId,
    };

    await env.completeTurnWith(
      providerThreadId,
      updates(
        { ...late, status: "in_progress" },
        { ...late, status: "completed" },
        {
          sessionUpdate: "tool_call_content_chunk",
          toolCallId: server.toolCallId,
          content: {
            type: "content",
            content: { type: "text", text: "late output" },
          },
        },
        {
          ...server,
          toolCallId: "next-server",
          rawInput: { command: "vite --port 8890" },
        },
        reply("Next reply"),
      ),
    );
    expect(turnStatuses()).toEqual(["completed", "completed"]);
    expect(env.agentMessageTexts()).toEqual([answer, "Next reply"]);

    const commands = env
      .threadEventsOfType("item/completed")
      .filter(
        (event) =>
          (event.item as { type?: string }).type === "commandExecution",
      );

    expect(commands).toHaveLength(2);
    expect(commands[0]?.item).not.toHaveProperty("exitCode", 0);
  });

  it("releases a pending server after a later command finished and the agent replied", async () => {
    const { providerThreadId } = await env.startThread({
      dialectId: "antigravity",
    });

    await env.completeTurnWith(
      providerThreadId,
      updates(
        { ...server, status: "pending" },
        {
          ...server,
          toolCallId: "check",
          status: "completed",
          rawInput: { command: "pnpm test" },
        },
        reply("Checked the preview"),
      ),
    );
    expect(turnStatuses()).toEqual(["completed"]);
  });

  it("keeps a server open when the prompt ends without a reply", async () => {
    const { providerThreadId } = await env.startThread({
      dialectId: "antigravity",
    });

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: updates(server), mentions: [] }],
    });
    await env.waitFor(
      () => env.threadEventsOfType("item/started").at(-1),
      "server started",
    );
    await env.completeTurnWith(providerThreadId, "follow up");
    await env.waitForTurnCompleted(1);
    expect(turnStatuses()).toEqual(["interrupted", "completed"]);
  });

  it("reports a detached server failure without failing the next turn", async () => {
    const { providerThreadId } = await env.startThread({
      dialectId: "antigravity",
    });

    await env.completeTurnWith(
      providerThreadId,
      updates(server, reply("Started")),
    );
    await env.completeTurnWith(
      providerThreadId,
      updates(
        {
          sessionUpdate: "tool_call_update",
          toolCallId: server.toolCallId,
          status: "failed",
        },
        reply("Next reply"),
      ),
    );
    expect(turnStatuses()).toEqual(["completed", "completed"]);
    expect(env.threadEventsOfType("provider/warning")).toMatchObject([
      { summary: "A background command failed after launch" },
    ]);
  });

  it("keeps a genuine Antigravity build open alongside a persistent server until the build settles", async () => {
    const { providerThreadId } = await env.startThread({
      dialectId: "antigravity",
    });

    vi.useFakeTimers({ toFake: [...FAKED_TIMERS] });

    try {
      const build = {
        ...server,
        toolCallId: "build",
        rawInput: { command: "pnpm build" },
      };

      await env.sendTurn("turn/start", providerThreadId, {
        input: [
          {
            type: "text",
            text: updates(server, build, reply("Building")),
            mentions: [],
          },
        ],
      });
      await env.waitFor(
        () => env.agentMessageTexts().includes("Building") || undefined,
        "build started",
      );
      await vi.advanceTimersByTimeAsync(15_000);
      expect(turnStatuses()).toEqual([]);

      await env.sendTurn("turn/steer", providerThreadId, {
        expectedTurnId: "turn-1",
        input: [
          {
            type: "text",
            text: updates(
              {
                sessionUpdate: "tool_call_update",
                toolCallId: "build",
                status: "completed",
              },
              reply("Built"),
            ),
            mentions: [],
          },
        ],
      });
      await env.waitForTurnCompleted();
      expect(turnStatuses()).toEqual(["completed"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("finishes an Antigravity reply with Metro left running and accepts the next prompt", async () => {
    const { providerThreadId } = await env.startThread({
      dialectId: "antigravity",
    });

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "antigravity-dev-server", mentions: [] }],
    });
    await env.waitFor(
      () => turnStatuses().at(0),
      "end_turn with Metro still open",
      2_000,
    );
    expect(env.agentMessageTexts()).toEqual(["Metro is ready"]);
    expect(await env.completeTurnWith(providerThreadId, "follow-up")).toBe(
      "echo:follow-up",
    );
    expect(turnStatuses()).toEqual(["completed", "completed"]);
    expect(env.threadEventsOfType("turn/started")).toHaveLength(2);
  });

  it("waits for a foreground build alongside Metro, then settles the same Antigravity turn", async () => {
    const { providerThreadId } = await env.startThread({
      dialectId: "antigravity",
    });

    vi.useFakeTimers({ toFake: [...FAKED_TIMERS] });

    try {
      await env.sendTurn("turn/start", providerThreadId, {
        input: [
          {
            type: "text",
            text: "antigravity-dev-server-and-build",
            mentions: [],
          },
        ],
      });
      await env.waitFor(
        () => env.agentMessageTexts().at(0),
        "foreground build result",
      );
      expect(turnStatuses()).toEqual([]);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(turnStatuses()).toEqual(["completed"]);
      expect(env.threadEventsOfType("turn/started")).toHaveLength(1);
      expect(env.agentMessageTexts()).toEqual(["Build finished"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens a turn for unprompted output and closes it after a quiet window", async () => {
    const { providerThreadId } = await env.startThread();
    vi.useFakeTimers({ toFake: [...FAKED_TIMERS] });

    try {
      await env.completeTurnWith(providerThreadId, "then-unprompted-stream");
      await waitForTurnStartedCount(2);
      await env.waitFor(
        () =>
          env.agentMessageTexts().includes(" unprompted two")
            ? true
            : undefined,
        "unprompted output",
      );
      expect(turnStatuses()).toEqual(["completed"]);

      await vi.advanceTimersByTimeAsync(5_000);
      await env.waitFor(
        () => (turnStatuses().length === 2 ? true : undefined),
        "agent turn completion",
      );
      expect(turnStatuses()).toEqual(["completed", "completed"]);
      expect(env.agentMessageTexts()).toEqual([
        "prompted reply",
        "unprompted one",
        " unprompted two",
      ]);
      expect(env.threadEventsOfType("provider/unhandled")).toEqual([]);

      const backgroundJob = env
        .threadEventsOfType("item/completed")
        .find(
          (event) =>
            JSON.stringify(event.item ?? {}).includes("Background job") ||
            JSON.stringify(event).includes("unprompted-tool"),
        );

      expect(backgroundJob).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the agent's turn open while a tool it announced is running, and settles it as interrupted when the user sends a message", async () => {
    const { providerThreadId } = await env.startThread();
    vi.useFakeTimers({ toFake: [...FAKED_TIMERS] });

    try {
      await env.completeTurnWith(providerThreadId, "then-unprompted-open-tool");
      await waitForTurnStartedCount(2);
      await vi.advanceTimersByTimeAsync(5_000);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(turnStatuses()).toEqual(["completed"]);

      await env.completeTurnWith(providerThreadId, "after the build");
      await env.waitFor(
        () => (turnStatuses().length === 3 ? true : undefined),
        "prompted turn after the interrupted agent turn",
      );
      expect(turnStatuses()).toEqual(["completed", "interrupted", "completed"]);
      expect(env.agentMessageTexts().at(-1)).toBe("echo:after the build");
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs a steer that arrives during the agent's own turn as a prompt inside that turn", async () => {
    const { providerThreadId } = await env.startThread();
    await env.completeTurnWith(providerThreadId, "then-unprompted-open-tool");
    await waitForTurnStartedCount(2);

    const steer = await env.sendTurn("turn/steer", providerThreadId, {
      expectedTurnId: "turn-2",
      input: [{ type: "text", text: "what is running?", mentions: [] }],
    });

    expect(steer.error).toBeUndefined();
    await env.waitFor(
      () => (turnStatuses().length === 2 ? true : undefined),
      "steered turn completion",
    );
    expect(env.threadEventsOfType("turn/started")).toHaveLength(2);
    expect(turnStatuses()).toEqual(["completed", "completed"]);
    expect(env.agentMessageTexts().at(-1)).toBe("echo:what is running?");
  });

  it("keeps the active turn environment during an unsolicited agent turn steer and applies env changes on the next turn/start", async () => {
    const requestLog = join(env.workspaceDir, "steer-env-agent-turn.jsonl");

    const initialEnv = {
      FAKE_ACP_LOAD_SESSION: "1",
      FAKE_ACP_REQUEST_LOG: requestLog,
      ACP_OPTIONS_ENV: "A-options",
      ACP_INHERITED_ENV: "A-inherited",
    };

    const { providerThreadId } = await env.startThread({ envVars: initialEnv });
    await env.completeTurnWith(providerThreadId, "then-unprompted-open-tool");
    await waitForTurnStartedCount(2);

    const nextLaunchEnv = {
      FAKE_ACP_LOAD_SESSION: "1",
      FAKE_ACP_REQUEST_LOG: requestLog,
      ACP_LAUNCH_ENV: "B-launch",
      ACP_INHERITED_ENV: "B-from-launch",
    };

    const nextOptionsEnv = {
      ACP_OPTIONS_ENV: "B-options",
      ACP_INHERITED_ENV: "B-from-options",
    };

    const steer = await env.sendTurn("turn/steer", providerThreadId, {
      expectedTurnId: "turn-2",
      input: [
        {
          type: "text",
          text: "echo-env:ACP_OPTIONS_ENV,ACP_LAUNCH_ENV,ACP_INHERITED_ENV",
          mentions: [],
        },
      ],
      options: executionOptions({
        envVars: nextOptionsEnv,
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({ envVars: nextLaunchEnv }),
        },
      }),
    });

    expect(steer.error).toBeUndefined();
    await env.waitFor(
      () => (turnStatuses().length === 2 ? true : undefined),
      "steered agent turn completion",
    );
    expect(env.notifications("session/replaced")).toEqual([]);
    expect(env.agentMessageTexts().at(-1)).toBe(
      `env:${JSON.stringify({
        ACP_OPTIONS_ENV: "A-options",
        ACP_LAUNCH_ENV: null,
        ACP_INHERITED_ENV: "A-inherited",
      })}`,
    );

    await env.completeTurnWith(
      providerThreadId,
      "echo-env:ACP_OPTIONS_ENV,ACP_LAUNCH_ENV,ACP_INHERITED_ENV",
      executionOptions({
        envVars: nextOptionsEnv,
        providerOptions: {
          acpLaunchSpec: acpLaunchSpec({ envVars: nextLaunchEnv }),
        },
      }),
    );
    expect(env.notifications("session/replaced")).toHaveLength(1);
    expect(env.agentMessageTexts().at(-1)).toBe(
      `env:${JSON.stringify({
        ACP_OPTIONS_ENV: "B-options",
        ACP_LAUNCH_ENV: "B-launch",
        ACP_INHERITED_ENV: "B-from-options",
      })}`,
    );

    const requests = loggedAcpRequests(requestLog);
    expect(
      requests.filter((entry) => entry.method === "initialize"),
    ).toHaveLength(2);
    expect(
      requests.filter((entry) => entry.method === "session/new"),
    ).toHaveLength(1);
    expect(
      requests
        .filter((entry) => entry.method === "session/load")
        .map((entry) => entry.params?.sessionId),
    ).toEqual([providerThreadId]);
  });

  it("surfaces external user_message_chunk when no omnyo prompt is active and suppresses echoed user_message_chunk during a turn", async () => {
    const { providerThreadId } = await env.startThread();

    const providerUserMessages = () =>
      env
        .threadEventsOfType("item/completed")
        .map(
          (event) =>
            event.item as
              | {
                  type?: string;
                  content?: Array<{ type?: string; text?: string }>;
                }
              | undefined,
        )
        .filter((item) => item?.type === "userMessage")
        .map((item) =>
          (item?.content ?? [])
            .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
            .join(""),
        );

    await env.completeTurnWith(providerThreadId, "echo-user-message");
    expect(providerUserMessages()).toEqual([]);
    expect(env.agentMessageTexts()).toEqual(["echo reply"]);
    expect(env.threadEventsOfType("provider/unhandled")).toEqual([]);

    vi.useFakeTimers({ toFake: [...FAKED_TIMERS] });

    try {
      await env.completeTurnWith(
        providerThreadId,
        "then-external-user-message",
      );
      await waitForTurnStartedCount(3);
      await env.waitFor(
        () =>
          env.agentMessageTexts().includes("reply to other client")
            ? true
            : undefined,
        "external user message reply",
      );
      await vi.advanceTimersByTimeAsync(5_000);
      await env.waitFor(
        () => (turnStatuses().length === 3 ? true : undefined),
        "external user turn completion",
      );

      expect(providerUserMessages()).toEqual(["From another client"]);
      expect(env.agentMessageTexts()).toEqual([
        "echo reply",
        "prompted reply",
        "reply to other client",
      ]);
      expect(env.threadEventsOfType("provider/unhandled")).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops session/load replayed user_message_chunk and surfaces live external user_message_chunk after resume", async () => {
    const first = await env.startThread({
      envVars: {
        FAKE_ACP_LOAD_SESSION: "1",
      },
    });

    await env.stopThread(first.providerThreadId);

    vi.useFakeTimers({ toFake: [...FAKED_TIMERS] });

    try {
      await env.rawRequest("thread/resume", {
        threadId: first.appThreadId,
        cwd: env.workspaceDir,
        instructionMode: "append",
        options: executionOptions({
          providerOptions: {
            acpLaunchSpec: acpLaunchSpec({
              envVars: {
                FAKE_ACP_LOAD_SESSION: "1",
                FAKE_ACP_REPLAY_ON_LOAD: "1",
                FAKE_ACP_EXTERNAL_USER_AFTER_LOAD: "1",
              },
            }),
          },
        }),
        providerThreadId: first.providerThreadId,
      });
      env.registerThread(first.appThreadId, first.providerThreadId);
      await waitForTurnStartedCount(1);
      await env.waitFor(
        () =>
          env.agentMessageTexts().includes("external reply") ? true : undefined,
        "post-load external reply",
      );
      await vi.advanceTimersByTimeAsync(5_000);
      await env.waitFor(
        () => (turnStatuses().length === 1 ? true : undefined),
        "post-load external turn completion",
      );

      const providerUserMessages = env
        .threadEventsOfType("item/completed")
        .map(
          (event) =>
            event.item as
              | {
                  type?: string;
                  content?: Array<{ type?: string; text?: string }>;
                }
              | undefined,
        )
        .filter((item) => item?.type === "userMessage")
        .map((item) =>
          (item?.content ?? [])
            .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
            .join(""),
        );

      expect(providerUserMessages).toEqual(["From web chat"]);
      expect(env.agentMessageTexts()).toEqual(["external reply"]);
      expect(env.threadEventsOfType("provider/unhandled")).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a permission request the agent raises with no prompt in flight instead of cancelling it", async () => {
    const { appThreadId, providerThreadId } = await env.startThread({
      permissionMode: "accept-edits",
      permissionEscalation: "ask",
    });

    await env.completeTurnWith(
      providerThreadId,
      "then-unprompted-permission",
      executionOptions({ permissionMode: "accept-edits" }),
    );

    const req = await env.waitFor(
      () =>
        env.session.messages.find(
          (m) => m.method === "interaction/request" && m.id !== undefined,
        ),
      "forwarded unprompted permission request",
    );

    expect(req.params).toMatchObject({
      threadId: appThreadId,
      payload: { kind: "approval" },
    });
    expect(env.threadEventsOfType("turn/started")).toHaveLength(2);

    env.respond(req.id, { decision: "allow_once", grantedPermissions: null });
    await env.waitFor(
      () =>
        env.agentMessageTexts().includes("permission:allow") ? true : undefined,
      "agent's reaction to the approval",
    );
  });

  it("fails the agent's own turn when the agent exits during it", async () => {
    const readyFile = join(env.workspaceDir, "agent-ready");

    const { providerThreadId } = await env.startThread({
      envVars: { FAKE_ACP_READY_FILE: readyFile },
    });

    await env.completeTurnWith(providerThreadId, "then-unprompted-open-tool");
    await waitForTurnStartedCount(2);

    process.kill(Number(readFileSync(readyFile, "utf8")), "SIGKILL");
    await env.waitFor(
      () => (turnStatuses().length === 2 ? true : undefined),
      "failed agent turn",
    );
    expect(turnStatuses()).toEqual(["completed", "failed"]);
  });

  it("shows a compaction the agent reports through a vendor extension notification", async () => {
    const { providerThreadId } = await env.startThread();
    vi.useFakeTimers({ toFake: [...FAKED_TIMERS] });

    try {
      await env.completeTurnWith(
        providerThreadId,
        "then-extension-compaction:completed",
      );
      await waitForTurnStartedCount(2);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(turnStatuses()).toEqual(["completed"]);

      await env.waitFor(
        () =>
          env.threadEventsOfType("thread/compacted").length === 1
            ? true
            : undefined,
        "extension compaction end",
      );
      await vi.advanceTimersByTimeAsync(5_000);
      await env.waitFor(
        () => (turnStatuses().length === 2 ? true : undefined),
        "agent turn completion",
      );
      expect(turnStatuses()).toEqual(["completed", "completed"]);

      const compactionItems = (type: string) =>
        env
          .threadEventsOfType(type)
          .filter(
            (event) =>
              (event.item as { type?: string } | undefined)?.type ===
              "contextCompaction",
          );

      expect(compactionItems("item/started")).toHaveLength(1);
      expect(compactionItems("item/completed")).toHaveLength(1);
      expect(env.threadEventsOfType("provider/unhandled")).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("acp bridge: busy agents, restored sessions and stop reasons", () => {
  it("waits for a busy agent to go quiet and resends the prompt once", async () => {
    const promptLog = join(env.workspaceDir, "prompts.log");

    const { providerThreadId } = await env.startThread({
      envVars: {
        FAKE_ACP_SESSION_BUSY_PROMPTS: "1",
        FAKE_ACP_PROMPT_LOG: promptLog,
      },
    });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    try {
      const turnRes = await env.sendTurn("turn/start", providerThreadId, {
        input: [{ type: "text", text: "hello", mentions: [] }],
      });

      expect(turnRes.error).toBeUndefined();
      await env.waitFor(
        () => (loggedPrompts(promptLog).length === 1 ? true : undefined),
        "busy rejection",
      );
      expect(env.threadEventsOfType("turn/completed")).toEqual([]);

      await vi.advanceTimersByTimeAsync(2_000);
      expect(await env.waitForTurnCompleted()).toMatchObject({
        status: "completed",
      });
      expect(loggedPrompts(promptLog)).toEqual(["hello", "hello"]);
      expect(env.agentMessageTexts()).toEqual(["echo:hello"]);
      expect(env.threadEventsOfType("turn/input/accepted")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  }, 15_000);

  it("fails the turn with the agent's own error when it stays busy", async () => {
    const promptLog = join(env.workspaceDir, "prompts.log");

    const { providerThreadId } = await env.startThread({
      envVars: {
        FAKE_ACP_SESSION_BUSY_PROMPTS: "10",
        FAKE_ACP_PROMPT_LOG: promptLog,
      },
    });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    try {
      const turnRes = await env.sendTurn("turn/start", providerThreadId, {
        input: [{ type: "text", text: "hello", mentions: [] }],
      });

      expect(turnRes.error).toBeUndefined();

      for (let attempt = 1; attempt <= 4; attempt += 1) {
        await env.waitFor(
          () =>
            loggedPrompts(promptLog).length === attempt ? true : undefined,
          `prompt attempt ${attempt}`,
        );
        await vi.advanceTimersByTimeAsync(2_000);
      }

      expect(await env.waitForTurnCompleted()).toMatchObject({
        status: "failed",
      });
      expect(loggedPrompts(promptLog)).toHaveLength(4);
      expect(
        JSON.stringify(env.threadEventsOfType("provider/error")),
      ).toContain("already processing");
    } finally {
      vi.useRealTimers();
    }
  }, 15_000);

  it("restores a session with session/resume when the agent offers it, without replaying history", async () => {
    const requestLog = join(env.workspaceDir, "requests.log");

    const envVars = {
      FAKE_ACP_RESUME_SESSION: "1",
      FAKE_ACP_LOAD_SESSION: "1",
      FAKE_ACP_REQUEST_LOG: requestLog,
    };

    const first = await env.startThread({ envVars });
    await env.stopThread(first.providerThreadId);

    const resumeRes = await env.session.request("thread/resume", {
      threadId: first.appThreadId,
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
      }) as Record<string, never>,
      providerThreadId: first.providerThreadId,
    });

    expect(resumeRes.result).toEqual({
      providerThreadId: first.providerThreadId,
      sessionRestorable: true,
    });
    env.registerThread(first.appThreadId, first.providerThreadId);

    const methods = loggedAcpRequests(requestLog).map((r) => r.method);
    expect(methods).toContain("session/resume");
    expect(methods).not.toContain("session/load");
    expect(env.threadEventsOfType("provider/warning")).toEqual([]);
  });

  it("loads the same historical session when an advertised session/resume is unavailable", async () => {
    const requestLog = join(env.workspaceDir, "requests.log");

    const envVars = {
      FAKE_ACP_RESUME_SESSION: "1",
      FAKE_ACP_LOAD_SESSION: "1",
      FAKE_ACP_RESUME_METHOD_NOT_FOUND: "1",
      FAKE_ACP_REQUEST_LOG: requestLog,
    };

    const first = await env.startThread({ envVars });
    await env.stopThread(first.providerThreadId);

    const response = await env.session.request("thread/resume", {
      threadId: first.appThreadId,
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
      }) as Record<string, never>,
      providerThreadId: first.providerThreadId,
    });

    const restoredId = providerThreadIdOf(response);
    env.registerThread(first.appThreadId, restoredId);
    expect(response.result).toEqual({
      providerThreadId: first.providerThreadId,
      sessionRestorable: true,
    });

    const setupRequests = loggedAcpRequests(requestLog).filter((r) =>
      ["session/new", "session/resume", "session/load"].includes(
        r.method ?? "",
      ),
    );

    expect(setupRequests).toMatchObject([
      { method: "session/new" },
      {
        method: "session/resume",
        params: { sessionId: first.providerThreadId },
      },
      { method: "session/load", params: { sessionId: first.providerThreadId } },
    ]);
    expect(env.threadEventsOfType("provider/warning")).toEqual([]);
  });

  it("reports a session as restorable when the agent offers only session/resume", async () => {
    const response = await env.startThreadResponse({
      FAKE_ACP_RESUME_SESSION: "1",
    });

    env.registerThread("thread-restorable", providerThreadIdOf(response));
    expect(response.result).toMatchObject({ sessionRestorable: true });
  });

  it("does not send the instructions again to a session the agent restored", async () => {
    const promptLog = join(env.workspaceDir, "prompts.log");

    const envVars = {
      FAKE_ACP_LOAD_SESSION: "1",
      FAKE_ACP_PROMPT_LOG: promptLog,
    };

    const first = await env.startThread({ envVars, instructions: "Be terse." });
    await env.completeTurnWith(first.providerThreadId, "first");
    await env.stopThread(first.providerThreadId);

    const resumeRes = await env.session.request("thread/resume", {
      threadId: first.appThreadId,
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        instructions: "Be terse.",
        providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
      }) as Record<string, never>,
      providerThreadId: first.providerThreadId,
    });

    expect(resumeRes.error).toBeUndefined();
    env.registerThread(first.appThreadId, first.providerThreadId);
    await env.completeTurnWith(first.providerThreadId, "second");

    expect(loggedPrompts(promptLog)).toEqual([
      "<system_instructions>\nBe terse.\n</system_instructions>\nfirst",
      "second",
    ]);
  });

  it("sends the instructions again when the agent could not restore the session", async () => {
    const promptLog = join(env.workspaceDir, "prompts.log");
    const envVars = { FAKE_ACP_PROMPT_LOG: promptLog };
    const first = await env.startThread({ envVars, instructions: "Be terse." });
    await env.stopThread(first.providerThreadId);

    const resumed = await env.session.request("thread/resume", {
      threadId: first.appThreadId,
      cwd: env.workspaceDir,
      instructionMode: "append",
      options: executionOptions({
        instructions: "Be terse.",
        providerOptions: { acpLaunchSpec: acpLaunchSpec({ envVars }) },
      }) as Record<string, never>,
      providerThreadId: first.providerThreadId,
    });

    const resumedProviderThreadId = providerThreadIdOf(resumed);
    env.registerThread(first.appThreadId, resumedProviderThreadId);
    await env.completeTurnWith(resumedProviderThreadId, "second");

    expect(loggedPrompts(promptLog)).toEqual([
      "<system_instructions>\nBe terse.\n</system_instructions>\nsecond",
    ]);
  });

  it.each([
    ["max_tokens", "The agent stopped at its output limit"],
    ["refusal", "The agent declined to continue"],
    ["paused_by_vendor", "The agent stopped the turn"],
  ])(
    "ends a turn that stops with %s as completed with a notice",
    async (stopReason, summary) => {
      const { providerThreadId } = await env.startThread();

      const turnRes = await env.sendTurn("turn/start", providerThreadId, {
        input: [
          { type: "text", text: `stop-reason:${stopReason}`, mentions: [] },
        ],
      });

      expect(turnRes.error).toBeUndefined();
      expect(await env.waitForTurnCompleted()).toMatchObject({
        status: "completed",
      });
      expect(env.threadEventsOfType("provider/warning").at(-1)).toMatchObject({
        summary,
      });
    },
  );
});

describe("acp bridge: questions the agent asks", () => {
  it("tells the agent it can ask form questions", async () => {
    const requestLog = join(env.workspaceDir, "requests.log");
    await env.startThread({ envVars: { FAKE_ACP_REQUEST_LOG: requestLog } });

    const initialize = loggedAcpRequests(requestLog).find(
      (r) => r.method === "initialize",
    );

    expect(initialize?.params?.["clientCapabilities"]).toMatchObject({
      elicitation: { form: {} },
    });
  });

  it("shows a form question as a user question and returns typed answers to the agent", async () => {
    const { appThreadId, providerThreadId } = await env.startThread();

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "ask-form", mentions: [] }],
    });

    const forwarded = await env.waitFor(
      () =>
        env.session.messages.find(
          (m) => m.method === "interaction/request" && m.id !== undefined,
        ),
      "forwarded question",
    );

    expect(forwarded.params).toMatchObject({
      threadId: appThreadId,
      payload: {
        kind: "user_question",
        questions: [
          {
            id: "strategy",
            prompt: "How should I proceed?\n\nStrategy",
            options: [{ value: "conservative" }, { value: "balanced" }],
          },
          { id: "dryRun", options: [{ value: "true" }, { value: "false" }] },
        ],
      },
    });

    env.respond(forwarded.id, {
      kind: "user_answer",
      answers: {
        strategy: { selected: ["balanced"] },
        dryRun: { selected: ["true"] },
      },
    });
    await env.waitForTurnCompleted();
    expect(env.agentMessageTexts()).toContain(
      'elicitation:{"action":"accept","content":{"strategy":"balanced","dryRun":true}}',
    );
  });

  it("declines a form it cannot show and says why", async () => {
    const { providerThreadId } = await env.startThread();
    await env.completeTurnWith(providerThreadId, "ask-form-too-large");

    expect(env.agentMessageTexts()).toContain(
      'elicitation:{"action":"decline"}',
    );
    expect(env.threadEventsOfType("provider/warning").at(-1)).toMatchObject({
      summary: "The agent asked a question Omnyo could not show",
      details:
        "The request was declined because the form has 5 fields and Omnyo shows at most 4.",
    });
    expect(env.notifications("interaction/request")).toEqual([]);
  });

  it("answers a pending question with cancel when the turn is stopped", async () => {
    const requestLog = join(env.workspaceDir, "requests.log");

    const { providerThreadId } = await env.startThread({
      envVars: { FAKE_ACP_REQUEST_LOG: requestLog },
    });

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "ask-form", mentions: [] }],
    });
    await env.waitFor(
      () =>
        env.session.messages.find((m) => m.method === "interaction/request"),
      "forwarded question",
    );

    await env.stopThread(providerThreadId);
    await env.waitFor(
      () =>
        readFileSync(requestLog, "utf8").includes(
          '{"elicitationResult":{"action":"cancel"}}',
        )
          ? true
          : undefined,
      "cancel answer reaching the agent",
    );
  });

  it("folds Antigravity companion *_other properties into inline Other free text", async () => {
    const { appThreadId, providerThreadId } = await env.startThread();

    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "ask-antigravity-form", mentions: [] }],
    });

    const forwarded = await env.waitFor(
      () =>
        env.session.messages.find(
          (m) => m.method === "interaction/request" && m.id !== undefined,
        ),
      "forwarded Antigravity question",
    );

    expect(forwarded.params).toEqual({
      providerThreadId,
      threadId: appThreadId,
      turnId: null,
      payload: {
        kind: "user_question",
        questions: [
          {
            id: "q1",
            prompt: "Which surfaces should ship?",
            shortLabel: "Which surfaces should ship?",
            multiSelect: false,
            options: [
              { value: "1", label: "All surfaces" },
              { value: "3", label: "Push to origin/main only" },
            ],
            allowFreeText: true,
          },
          {
            id: "q2",
            prompt: "How should we sequence it?",
            shortLabel: "How should we sequence it?",
            multiSelect: false,
            options: [
              { value: "1", label: "Wait for 1.0.254" },
              { value: "2", label: "Supersede 1.0.254 now" },
            ],
            allowFreeText: true,
          },
        ],
      },
    });

    env.respond(forwarded.id, {
      kind: "user_answer",
      answers: {
        q1: { selected: ["3"] },
        q2: { selected: [], freeText: "Wait until Monday" },
      },
    });
    await env.waitForTurnCompleted();
    expect(env.agentMessageTexts()).toContain(
      'elicitation:{"action":"accept","content":{"q1":"3","q2_other":"Wait until Monday"}}',
    );
  });
});

describe("acp bridge: live session state", () => {
  it("passes /goal through only after the agent advertises it", async () => {
    const { providerThreadId } = await env.startThread();
    await env.completeTurnWith(providerThreadId, "advertise-goal");
    await env.completeTurnWith(providerThreadId, "/goal Verify");
    expect(env.agentMessageTexts()).toContain("echo:/goal Verify");
  });
  it("does not submit an unsupported /goal as model text", async () => {
    const { providerThreadId } = await env.startThread();
    await env.sendTurn("turn/start", providerThreadId, {
      input: [{ type: "text", text: "/goal Verify", mentions: [] }],
    });
    expect(await env.waitForTurnCompleted()).toMatchObject({
      status: "failed",
    });
    expect(env.notifications("error").at(-1)?.params).toMatchObject({
      message: expect.stringContaining("does not advertise"),
    });
    expect(env.agentMessageTexts()).not.toContain("echo:/goal Verify");
  });

  it("publishes the agent's slash commands once per distinct list", async () => {
    const { providerThreadId } = await env.startThread();
    await env.completeTurnWith(providerThreadId, "advertise-commands");
    expect(env.threadStates("core/provider-commands")).toEqual([
      {
        commands: [
          { name: "review", description: "Review the current diff" },
          { name: "web", description: "Search the web", inputHint: "query" },
        ],
      },
    ]);
  });

  it("publishes the session's own options and leaves the model and reasoning to Omnyo's pickers", async () => {
    await env.startThread({ envVars: { FAKE_ACP_SESSION_OPTIONS: "1" } });
    expect(env.threadStates("core/session-options")).toEqual([
      {
        options: [
          {
            id: "approach",
            label: "Approach",
            description: "How the agent works on a task",
            category: "mode",
            type: "select",
            value: "build",
            values: [
              { id: "build", label: "Build" },
              { id: "plan", label: "Plan", description: "Read only" },
            ],
          },
          { id: "web", label: "Web search", type: "boolean", value: false },
        ],
      },
    ]);
  });

  it("lists the agent's options on every model before any thread exists, whichever way the models were found", async () => {
    const expected = [
      {
        id: "approach",
        label: "Approach",
        description: "How the agent works on a task",
        category: "mode",
        type: "select",
        value: "build",
        values: [
          { id: "build", label: "Build" },
          { id: "plan", label: "Plan", description: "Read only" },
        ],
      },
      { id: "web", label: "Web search", type: "boolean", value: false },
    ];

    const optionsOf = async (res: { result?: unknown }) =>
      (
        res.result as {
          models: { id: string; sessionOptions?: unknown }[];
        }
      ).models.map((model) => model.sessionOptions);

    expect(
      await optionsOf(
        await env.sendModelList({ envVars: { FAKE_ACP_SESSION_OPTIONS: "1" } }),
      ),
    ).toEqual([expected]);

    expect(
      await optionsOf(
        await env.sendModelList({
          modelLines: "alpha - Alpha\nbeta - Beta",
          envVars: { FAKE_ACP_SESSION_OPTIONS: "1" },
        }),
      ),
    ).toEqual([expected, expected]);

    expect(await optionsOf(await env.sendModelList())).toEqual([undefined]);
  }, 20_000);

  it("publishes no session options for an agent whose only options are its model and thought level", async () => {
    await env.startThread({
      envVars: {
        FAKE_ACP_MODEL_CONFIG: "1",
        FAKE_ACP_THOUGHT_LEVEL_CONFIG: "1",
      },
      model: "fake/strong",
      reasoningLevel: "high",
    });
    expect(env.threadStates("core/session-options")).toEqual([]);
  });

  it("applies requested session options before the prompt and does not repeat a value the session already has", async () => {
    const requestLog = join(env.workspaceDir, "requests.log");

    const { providerThreadId } = await env.startThread({
      envVars: {
        FAKE_ACP_SESSION_OPTIONS: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    });

    const sessionOptions = {
      approach: "plan",
      web: true,
      absent: "anything",
    };

    await env.completeTurnWith(providerThreadId, "hello", {
      ...executionOptions(),
      sessionOptions,
    });

    expect(setConfigRequests(requestLog)).toEqual([
      { sessionId: providerThreadId, configId: "approach", value: "plan" },
      {
        sessionId: providerThreadId,
        configId: "web",
        type: "boolean",
        value: true,
      },
    ]);

    const requests = loggedAcpRequests(requestLog).map((r) => r.method);
    expect(requests.lastIndexOf("session/set_config_option")).toBeLessThan(
      requests.indexOf("session/prompt"),
    );
    expect(env.threadStates("core/session-options").at(-1)).toMatchObject({
      options: [
        { id: "approach", value: "plan" },
        { id: "web", value: true },
      ],
    });

    await env.completeTurnWith(providerThreadId, "again", {
      ...executionOptions(),
      sessionOptions,
    });
    expect(setConfigRequests(requestLog)).toHaveLength(2);
  });

  it("never sends a value the option does not offer", async () => {
    const requestLog = join(env.workspaceDir, "requests.log");

    const { providerThreadId } = await env.startThread({
      envVars: {
        FAKE_ACP_SESSION_OPTIONS: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    });

    await env.completeTurnWith(providerThreadId, "hello", {
      ...executionOptions(),
      sessionOptions: { approach: "yolo", web: "true" },
    });

    expect(setConfigRequests(requestLog)).toEqual([]);
  });

  it("warns and keeps the agent's value when the agent rejects a requested option", async () => {
    const { providerThreadId } = await env.startThread({
      envVars: {
        FAKE_ACP_SESSION_OPTIONS: "1",
        FAKE_ACP_SESSION_OPTION_REJECTED_VALUE: "plan",
      },
    });

    await env.completeTurnWith(providerThreadId, "hello", {
      ...executionOptions(),
      sessionOptions: { approach: "plan" },
    });

    expect(env.threadEventsOfType("provider/warning").at(-1)).toMatchObject({
      summary: "The agent did not apply Approach",
      details: expect.stringContaining("approach unavailable: plan"),
    });
    expect(env.threadStates("core/session-options").at(-1)).toMatchObject({
      options: [{ id: "approach", value: "build" }, { id: "web" }],
    });
  });

  it("rewrites a leading Omnyo skill command the agent did not advertise, so the agent does not swallow it as an unknown command", async () => {
    const promptLog = join(env.workspaceDir, "prompts.log");

    const { providerThreadId } = await env.startThread({
      envVars: { FAKE_ACP_PROMPT_LOG: promptLog },
    });

    const skillTurn = (name: string) => [
      {
        type: "text",
        text: `/${name} summarize the repo`,
        mentions: [
          {
            start: 0,
            end: name.length + 1,
            resource: {
              kind: "command",
              trigger: "/",
              name,
              source: "skill",
              origin: "user",
              label: name,
              argumentHint: null,
            },
          },
        ],
      },
    ];

    const run = async (input: unknown[]) => {
      const before = env.threadEventsOfType("turn/completed").length;
      await env.sendTurn("turn/start", providerThreadId, { input });
      await env.waitForTurnCompleted(before);
    };

    await run(skillTurn("example-skill"));
    await run([{ type: "text", text: "advertise-commands", mentions: [] }]);
    await run(skillTurn("example-skill"));
    await run(skillTurn("review"));

    expect(loggedPrompts(promptLog)).toEqual([
      "/example-skill summarize the repo",
      "advertise-commands",
      'Use the Omnyo skill "example-skill": summarize the repo',
      "/review summarize the repo",
    ]);
  });

  it("publishes nothing for an agent with no commands or options", async () => {
    const { providerThreadId } = await env.startThread();
    await env.completeTurnWith(providerThreadId, "hello");
    expect(env.threadEventsOfType("thread/extensionState/updated")).toEqual([]);
  });

  it("hides the separate mode option and drives Antigravity mode from Omnyo access policy and plan mode", async () => {
    const requestLog = join(env.workspaceDir, "agy-requests.log");

    const launchArgs: AgentLaunchArgs = {
      dialectId: "antigravity",
      permissionCli: {
        full: ["--dangerously-skip-permissions"],
        insertAfterArgs: 1,
      },
      envVars: {
        FAKE_ACP_ANTIGRAVITY_MODE_CONFIG: "1",
        FAKE_ACP_LOAD_SESSION: "1",
        FAKE_ACP_REQUEST_LOG: requestLog,
      },
    };

    const antigravityModels = (
      (await env.sendModelList(launchArgs)).result as {
        models: { id: string; sessionOptions?: { id: string }[] }[];
      }
    ).models;

    expect(
      antigravityModels.flatMap((m) =>
        (m.sessionOptions ?? []).map((o) => o.id),
      ),
    ).not.toContain("mode");
    expect(antigravityModels[0]?.sessionOptions?.map((o) => o.id)).toEqual(
      expect.arrayContaining(["web"]),
    );

    const { providerThreadId } = await env.startThread({
      ...launchArgs,
      permissionMode: "auto",
    });

    const publishedOptionIds = env
      .threadStates("core/session-options")
      .flatMap((state) =>
        (state as { options: { id: string }[] }).options.map((o) => o.id),
      );

    expect(publishedOptionIds).not.toContain("mode");
    expect(publishedOptionIds).toContain("web");
    expect(setConfigRequests(requestLog)).toContainEqual({
      sessionId: providerThreadId,
      configId: "mode",
      value: "auto",
    });

    const providerOpts = launchProviderOptions(launchArgs);

    const probePolicy = async (args: {
      permissionMode: PermissionMode;
      promptMode?: PromptMode;
      sessionOptions?: Record<string, string | boolean>;
    }) => {
      await env.completeTurnWith(
        providerThreadId,
        "echo-antigravity-mode-and-argv",
        executionOptions({
          ...args,
          providerOptions: providerOpts,
          envVars: launchArgs.envVars,
        }),
      );

      const text = env.agentMessageTexts().at(-1);

      if (!text) throw new Error("Expected agent mode/argv probe message");

      return z
        .object({ mode: z.string(), argv: z.array(z.string()) })
        .parse(JSON.parse(text));
    };

    const autoProbe = await probePolicy({ permissionMode: "auto" });
    expect(autoProbe.mode).toBe("auto");
    expect(autoProbe.argv).not.toContain("--dangerously-skip-permissions");

    const acceptEditsProbe = await probePolicy({
      permissionMode: "accept-edits",
      sessionOptions: { mode: "plan" },
    });

    expect(acceptEditsProbe.mode).toBe("accept-edits");
    expect(acceptEditsProbe.argv).not.toContain(
      "--dangerously-skip-permissions",
    );

    const planProbe = await probePolicy({
      permissionMode: "full",
      promptMode: "plan",
    });

    expect(planProbe.mode).toBe("plan");
    expect(planProbe.argv).not.toContain("--dangerously-skip-permissions");

    const fullProbe = await probePolicy({ permissionMode: "full" });
    expect(fullProbe.mode).toBe("default");
    expect(fullProbe.argv).toContain("--dangerously-skip-permissions");

    const planAfterFullProbe = await probePolicy({
      permissionMode: "full",
      promptMode: "plan",
    });

    expect(planAfterFullProbe.mode).toBe("plan");
    expect(planAfterFullProbe.argv).not.toContain(
      "--dangerously-skip-permissions",
    );
  }, 20_000);

  it("isolates subagent session updates tagged with _meta.claudeCode.parentToolUseId from the main assistant message", async () => {
    const { providerThreadId } = await env.startThread();
    await env.completeTurnWith(
      providerThreadId,
      "subagent-isolation",
      executionOptions({}),
    );

    const completed = env
      .threadEventsOfType("item/completed")
      .flatMap((event) =>
        typeof event.item === "object" && event.item !== null
          ? [event.item as Record<string, unknown>]
          : [],
      );

    const parentAgent = completed.find((item) => item.type === "toolCall");
    expect(parentAgent).toBeDefined();
    const parentId = parentAgent?.id;

    const mainMessages = completed.filter(
      (item) =>
        item.type === "agentMessage" && item.parentToolCallId === undefined,
    );

    expect(mainMessages).toHaveLength(1);
    expect(mainMessages[0]).toMatchObject({
      type: "agentMessage",
      text: "Main start. Main end.",
    });

    expect(
      completed.find(
        (item) =>
          item.type === "reasoning" && item.parentToolCallId === parentId,
      ),
    ).toMatchObject({
      type: "reasoning",
      content: ["Child thought"],
      parentToolCallId: parentId,
    });
    expect(
      completed.find(
        (item) =>
          item.type === "agentMessage" && item.parentToolCallId === parentId,
      ),
    ).toMatchObject({
      type: "agentMessage",
      text: "Child text",
      parentToolCallId: parentId,
    });
    expect(
      completed.find(
        (item) =>
          item.type === "fileRead" && item.parentToolCallId === parentId,
      ),
    ).toMatchObject({
      type: "fileRead",
      status: "completed",
      parentToolCallId: parentId,
    });
  });
});
