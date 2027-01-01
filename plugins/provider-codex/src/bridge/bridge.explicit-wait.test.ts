import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { threadDeltaNotificationParamsSchema } from "@omnyo/plugin-sdk/provider-bridge";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@omnyo/plugin-sdk/provider-bridge/testing";
import { handleLine } from "./bridge.js";
import {
  FULL_ACCESS_SESSION_OPTIONS,
  stubFakeCodexAppServer,
} from "./fake-codex-app-server-harness.js";

afterEach(() => vi.unstubAllEnvs());

const threadId = "thr_explicit_wait";

const tool = "yieldUntil";

const callId = "call-yield";

const input = { requestKey: "test-request" };

const turnScript = `
export async function runTurn({ threadId, turnId, notify, request, close }) {
  const scenario = SCENARIO;
  const tool = ${JSON.stringify(tool)};
  const callId = ${JSON.stringify(callId)};
  const args = ${JSON.stringify(input)};
  const item = {
    type: "dynamicToolCall", id: callId, namespace: null, tool, arguments: args,
    status: "inProgress", contentItems: null, success: null, durationMs: null,
  };
  notify("turn/started", { threadId, turn: { id: turnId, status: "inProgress" } });
  notify("item/started", { threadId, turnId, item });
  const params = {
    threadId: scenario === "child" ? threadId + "-child" : threadId,
    turnId: scenario === "null turn" ? null : scenario === "wrong turn" ? "other" : turnId,
    callId: scenario === "stale call" ? "old-call" : callId,
    tool, arguments: args,
  };
  if (scenario === "missing thread") delete params.threadId;
  const reply = await request("item/tool/call", params);
  const success = reply.result?.success === true;
  notify("item/completed", { threadId, turnId, item: {
    ...item, success, status: success ? "completed" : "failed",
    contentItems: reply.result?.contentItems ?? [], durationMs: 1,
  } });
  if (scenario === "duplicate") await request("item/tool/call", params);
  if (scenario === "later work") {
    notify("item/started", { threadId, turnId, item: { ...item, id: "another", tool: "anotherTool" } });
  }
  if (
    scenario === "reasoning then final" ||
    scenario === "reasoning then later work" ||
    scenario === "reasoning wrong turn" ||
    scenario === "summary part added"
  ) {
    const reasoningTurnId = scenario === "reasoning wrong turn" ? "other" : turnId;
    const thinking = { type: "reasoning", id: "thinking", summary: [], content: [] };
    notify("item/started", { threadId, turnId: reasoningTurnId, item: thinking });
    if (scenario === "summary part added") {
      notify("item/reasoning/summaryPartAdded", { threadId, turnId: reasoningTurnId, itemId: "thinking", summaryIndex: 0 });
    }
    notify("item/reasoning/summaryTextDelta", { threadId, turnId: reasoningTurnId, itemId: "thinking", delta: "Done." });
    notify("item/reasoning/textDelta", { threadId, turnId: reasoningTurnId, itemId: "thinking", delta: "Waiting." });
    notify("item/completed", { threadId, turnId: reasoningTurnId, item: thinking });
  }
  if (scenario === "turn diff during yield") {
    notify("turn/diff/updated", { threadId, turnId, diff: "diff --git a/a b/a" });
  }
  if (scenario === "reasoning then later work") {
    notify("item/started", { threadId, turnId, item: { ...item, id: "another", tool: "anotherTool" } });
  }
  if (scenario === "turn diff after yield") {
    notify("turn/diff/updated", { threadId, turnId, diff: "diff --git a/a b/a" });
  }
  if (
    scenario === "success" ||
    scenario === "reasoning then final" ||
    scenario === "summary part added" ||
    scenario === "turn diff after yield" ||
    scenario === "turn diff during yield"
  ) {
    const final = { type: "agentMessage", id: "closing", text: "Waiting", phase: "final_answer" };
    notify("item/started", { threadId, turnId, item: final });
    notify("item/completed", { threadId, turnId, item: final });
  }
  if (scenario === "reasoning then final" || scenario === "summary part added") {
    notify("thread/readState/changed", { threadId, readState: { revision: "rev-1" } });
  }
  const status = scenario === "interrupted" ? "interrupted" : scenario === "invalid end" ? "inProgress" : "completed";
  notify("turn/completed", { threadId, turn: { id: turnId, status } });
  close();
}
`;

it.each([
  "success",
  "reasoning then final",
  "summary part added",
  "turn diff after yield",
  "turn diff during yield",
  "reasoning then later work",
  "reasoning wrong turn",
  "tool failure",
  "duplicate",
  "child",
  "missing thread",
  "null turn",
  "wrong turn",
  "stale call",
  "disabled",
  "later work",
  "interrupted",
  "invalid end",
])(
  "preserves native root and ordered yield evidence for %s",
  async (scenario) => {
    const workspace = mkdtempSync(join(tmpdir(), "omnyo-codex-yield-"));
    const turnModule = join(workspace, "turn.mjs");
    const scriptPath = join(workspace, "script.json");
    const responseLogPath = join(workspace, "responses.jsonl");
    writeFileSync(
      turnModule,
      turnScript.replace("SCENARIO", JSON.stringify(scenario)),
    );
    writeFileSync(scriptPath, JSON.stringify({ turnModule, responseLogPath }));
    stubFakeCodexAppServer(scriptPath);
    const bridge = createBridgeJsonRpcTestHarness(handleLine);

    const deltas = (messages = bridge.messages) =>
      messages.flatMap((message) =>
        message.method === "thread/delta"
          ? threadDeltaNotificationParamsSchema.parse(message.params).deltas
          : [],
      );

    const calls = () =>
      bridge.messages.filter((message) => message.method === "item/tool/call");

    const finished = () =>
      deltas().some((delta) => delta.kind === "turn.boundary");

    let providerThreadId = "not-started";

    try {
      bridge.sendRequest(1, "thread/start", {
        threadId,
        cwd: workspace,
        instructionMode: "append",
        options: FULL_ACCESS_SESSION_OPTIONS,
        dynamicTools:
          scenario === "disabled"
            ? []
            : [
                {
                  name: tool,
                  description: "Wait",
                  inputSchema: { type: "object" },
                },
              ],
      });
      const start = await bridge.waitForResponse(1);
      expect(start.error).toBeUndefined();
      providerThreadId = (start.result as { providerThreadId: string })
        .providerThreadId;
      bridge.sendRequest(2, "turn/start", {
        threadId,
        providerThreadId,
        input: [{ type: "text", text: "Wait", mentions: [] }],
        clientRequestId: "creq_a2b3c4d5e6",
        options: FULL_ACCESS_SESSION_OPTIONS,
      });

      const admitted = [
        "success",
        "reasoning then final",
        "summary part added",
        "turn diff after yield",
        "turn diff during yield",
        "reasoning then later work",
        "reasoning wrong turn",
        "tool failure",
        "duplicate",
        "later work",
        "interrupted",
        "invalid end",
      ].includes(scenario);

      await vi.waitFor(() =>
        expect(calls().length > 0 || finished()).toBe(true),
      );
      expect(calls()).toHaveLength(admitted ? 1 : 0);

      if (admitted) {
        const [call] = calls();

        if (!call) throw new Error("Missing Codex tool request");
        const before = bridge.messages.slice(0, bridge.messages.indexOf(call));

        const opened = deltas(before).find(
          (delta) => delta.kind === "item.open",
        );

        expect(opened).toMatchObject({
          key: { providerItemId: callId },
          item: { type: "tool", server: "omnyo", tool },
          providerTurnId: expect.any(String),
        });
        const turnId = opened?.providerTurnId;
        expect(call.params).toEqual({
          threadId,
          providerThreadId,
          turnId,
          callId,
          tool,
          arguments: input,
          yieldOrigin: {
            version: 1,
            providerId: "codex",
            providerThreadId,
            providerTurnId: turnId,
            providerCallId: callId,
          },
        });
        const success = scenario !== "tool failure";
        const text = success ? "yielding" : "rejected";
        handleLine(
          JSON.stringify({
            jsonrpc: "2.0",
            id: call.id,
            result: { success, contentItems: [{ type: "inputText", text }] },
          }),
        );
        await vi.waitFor(() =>
          expect(finished() || calls().length > 1).toBe(true),
        );
        expect(calls()).toHaveLength(1);
        expect(
          deltas().find((delta) => delta.kind === "item.close"),
        ).toMatchObject({
          key: { providerItemId: callId },
          providerTurnId: turnId,
          status: success ? "completed" : "failed",
          item: { type: "tool", server: "omnyo", tool, result: text },
        });
        expect(
          deltas().find((delta) => delta.kind === "turn.boundary"),
        ).toMatchObject({
          providerTurnId: turnId,
          providerCheckpointId: turnId,
          status: scenario === "interrupted" ? "interrupted" : "completed",
        });
      }

      const completion = bridge.messages
        .filter((message) => message.method === "thread/delta")
        .map((message) =>
          threadDeltaNotificationParamsSchema.parse(message.params),
        )
        .find((batch) =>
          batch.deltas.some((delta) => delta.kind === "turn.boundary"),
        );

      expect(completion).toBeDefined();

      if (
        scenario === "success" ||
        scenario === "reasoning then final" ||
        scenario === "summary part added" ||
        scenario === "turn diff after yield" ||
        scenario === "turn diff during yield"
      ) {
        expect(completion?.yieldOrigin).toEqual(
          expect.objectContaining({
            version: 1,
            providerId: "codex",
            providerThreadId,
            providerCallId: callId,
          }),
        );
      } else {
        expect(completion?.yieldOrigin).toBeUndefined();
      }

      if (
        scenario === "reasoning then final" ||
        scenario === "summary part added"
      ) {
        expect(deltas().some((delta) => delta.kind === "unhandled")).toBe(
          false,
        );
      }

      expect((await bridge.waitForResponse(2)).error).toBeUndefined();

      const replies = readFileSync(responseLogPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));

      expect(replies).toHaveLength(scenario === "duplicate" ? 2 : 1);

      if (!admitted || scenario === "duplicate") {
        expect(replies.at(-1)).toMatchObject({
          error: { message: expect.any(String) },
        });
      }
    } finally {
      try {
        bridge.sendRequest(999, "thread/stop", {
          threadId,
          providerThreadId,
          intent: "release",
          activeTurnId: null,
        });
        await bridge.waitForResponse(999);
      } finally {
        bridge.restore();
        rmSync(workspace, { recursive: true, force: true });
      }
    }
  },
  30_000,
);

const goalTurnScript = `
import { appendFileSync } from "node:fs";

let callIndex = 0;

export async function runTurn({ threadId, turnId, params, notify, request, close }) {
  const scenario = SCENARIO;
  const requestLogPath = REQUEST_LOG_PATH;
  const tool = ${JSON.stringify(tool)};
  const args = ${JSON.stringify(input)};
  const text = params.input?.[0]?.text ?? "";
  notify("turn/started", { threadId, turn: { id: turnId, status: "inProgress" } });
  if (text === "Yield") {
    callIndex += 1;
    const callId = "call-yield-" + callIndex;
    const item = {
      type: "dynamicToolCall", id: callId, namespace: null, tool, arguments: args,
      status: "inProgress", contentItems: null, success: null, durationMs: null,
    };
    notify("item/started", { threadId, turnId, item });
    const reply = await request("item/tool/call", { threadId, turnId, callId, tool, arguments: args });
    appendFileSync(requestLogPath, JSON.stringify({ method: "test:toolReply", params: { callId, reply } }) + "\\n");
    const success = reply.result?.success === true;
    notify("item/completed", { threadId, turnId, item: {
      ...item, success, status: success ? "completed" : "failed",
      contentItems: reply.result?.contentItems ?? [], durationMs: 1,
    } });
    if (scenario === "withdraw-mid-turn") {
      notify("item/started", { threadId, turnId, item: { ...item, id: "later-work", tool: "anotherTool" } });
    } else {
      const final = { type: "agentMessage", id: "closing-" + callIndex, text: "Waiting", phase: "final_answer" };
      notify("item/started", { threadId, turnId, item: final });
      notify("item/completed", { threadId, turnId, item: final });
    }
  }
  notify("turn/completed", { threadId, turn: { id: turnId, status: "completed" } });
  close();
}
`;

function readLog(
  path: string,
): Array<{ method: string; params: Record<string, unknown> }> {
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function runGoalYieldScenario(scenario: {
  name: string;
  responseKind: "yielding" | "ready";
  turnMode?: "normal" | "withdraw-mid-turn";
  afterYield?: "none" | "user-pause" | "clear";
}) {
  const workspace = mkdtempSync(join(tmpdir(), "omnyo-codex-yield-goal-"));
  const dataDir = join(workspace, "data");
  const tempDir = join(workspace, "temp");
  const turnModule = join(workspace, "turn.mjs");
  const scriptPath = join(workspace, "script.json");
  const requestLogPath = join(workspace, "requests.jsonl");
  const goalStatePath = join(workspace, "goal.json");
  writeFileSync(
    turnModule,
    goalTurnScript
      .replace("SCENARIO", JSON.stringify(scenario.turnMode ?? "normal"))
      .replace("REQUEST_LOG_PATH", JSON.stringify(requestLogPath)),
  );
  writeFileSync(
    goalStatePath,
    JSON.stringify({
      objective: "Finish background job",
      status: "active",
      tokenBudget: null,
      tokensUsed: 10,
      timeUsedSeconds: 5,
    }),
  );
  writeFileSync(
    scriptPath,
    JSON.stringify({ turnModule, requestLogPath, goalStatePath }),
  );
  stubFakeCodexAppServer(scriptPath);
  vi.resetModules();
  const bridgeMod = await import("./bridge.js");
  bridgeMod.experimental_providerBridge.start?.({
    pluginId: "codex",
    dataDir,
    tempDir,
  });
  const bridge = createBridgeJsonRpcTestHarness(bridgeMod.handleLine);

  const deltas = () =>
    bridge.messages.flatMap((message) =>
      message.method === "thread/delta"
        ? threadDeltaNotificationParamsSchema.parse(message.params).deltas
        : [],
    );

  const calls = () =>
    bridge.messages.filter((message) => message.method === "item/tool/call");

  const boundaries = () =>
    bridge.messages
      .filter((message) => message.method === "thread/delta")
      .map((message) =>
        threadDeltaNotificationParamsSchema.parse(message.params),
      )
      .filter((batch) =>
        batch.deltas.some((delta) => delta.kind === "turn.boundary"),
      );

  const dynamicTools = [
    { name: tool, description: "Wait", inputSchema: { type: "object" } },
  ];

  let providerThreadId = "not-started";

  try {
    bridge.sendRequest(1, "thread/start", {
      threadId,
      cwd: workspace,
      instructionMode: "append",
      options: FULL_ACCESS_SESSION_OPTIONS,
      dynamicTools,
    });
    const start = await bridge.waitForResponse(1);
    expect(start.error).toBeUndefined();
    providerThreadId = (start.result as { providerThreadId: string })
      .providerThreadId;

    bridge.sendRequest(2, "turn/start", {
      threadId,
      providerThreadId,
      input: [{ type: "text", text: "Yield", mentions: [] }],
      clientRequestId: "creq_a2b3c4d5e6",
      options: FULL_ACCESS_SESSION_OPTIONS,
    });

    await vi.waitFor(() => expect(calls()).toHaveLength(1));
    const [call] = calls();
    bridgeMod.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id: call!.id,
        result: {
          success: true,
          contentItems: [
            {
              type: "inputText",
              text: JSON.stringify({ kind: scenario.responseKind }),
            },
          ],
        },
      }),
    );

    await vi.waitFor(() => expect(boundaries()).toHaveLength(1));
    expect((await bridge.waitForResponse(2)).error).toBeUndefined();

    const firstBoundary = boundaries()[0]!;
    const afterFirstTurn = readLog(requestLogPath);

    if (scenario.responseKind === "ready") {
      expect(
        afterFirstTurn.filter((entry) => entry.method === "thread/goal/set"),
      ).toHaveLength(0);

      return;
    }

    const pauseIndex = afterFirstTurn.findIndex(
      (entry) =>
        entry.method === "thread/goal/set" && entry.params.status === "paused",
    );

    const toolReplyIndex = afterFirstTurn.findIndex(
      (entry) => entry.method === "test:toolReply",
    );

    expect(pauseIndex).toBeGreaterThanOrEqual(0);
    expect(toolReplyIndex).toBeGreaterThan(pauseIndex);

    if (scenario.turnMode === "withdraw-mid-turn") {
      expect(firstBoundary.yieldOrigin).toBeUndefined();
      await vi.waitFor(() =>
        expect(
          readLog(requestLogPath).some(
            (entry) =>
              entry.method === "thread/goal/set" &&
              entry.params.status === "active",
          ),
        ).toBe(true),
      );

      return;
    }

    expect(firstBoundary.yieldOrigin).toEqual(
      expect.objectContaining({
        version: 1,
        providerId: "codex",
        providerThreadId,
      }),
    );

    bridge.sendRequest(3, "thread/stop", {
      threadId,
      providerThreadId,
      intent: "release",
      activeTurnId: null,
    });
    expect((await bridge.waitForResponse(3)).error).toBeUndefined();

    bridge.sendRequest(4, "thread/resume", {
      threadId,
      providerThreadId,
      cwd: workspace,
      instructionMode: "append",
      options: FULL_ACCESS_SESSION_OPTIONS,
      dynamicTools,
    });
    expect((await bridge.waitForResponse(4)).error).toBeUndefined();

    if (scenario.afterYield === "user-pause") {
      bridge.sendRequest(5, "turn/start", {
        threadId,
        providerThreadId,
        input: [{ type: "text", text: "/goal pause", mentions: [] }],
        clientRequestId: "creq_b2b3c4d5e6",
        options: FULL_ACCESS_SESSION_OPTIONS,
      });
      expect((await bridge.waitForResponse(5)).error).toBeUndefined();
    } else if (scenario.afterYield === "clear") {
      bridge.sendRequest(5, "thread/goal/clear", {
        threadId,
        providerThreadId,
      });
      expect((await bridge.waitForResponse(5)).error).toBeUndefined();
    }

    const beforeResumeTurn = readLog(requestLogPath).length;
    bridge.sendRequest(6, "turn/start", {
      threadId,
      providerThreadId,
      input: [{ type: "text", text: "Resume after wait", mentions: [] }],
      clientRequestId: "creq_c2b3c4d5e6",
      options: FULL_ACCESS_SESSION_OPTIONS,
    });
    await vi.waitFor(() => expect(boundaries()).toHaveLength(2));
    expect((await bridge.waitForResponse(6)).error).toBeUndefined();

    const afterResume = readLog(requestLogPath).slice(beforeResumeTurn);

    const turnStartIndex = afterResume.findIndex(
      (entry) => entry.method === "turn/start",
    );

    const resumeGoalIndex = afterResume.findIndex(
      (entry) =>
        entry.method === "thread/goal/set" && entry.params.status === "active",
    );

    expect(turnStartIndex).toBeGreaterThanOrEqual(0);

    if (
      scenario.afterYield === "user-pause" ||
      scenario.afterYield === "clear"
    ) {
      expect(resumeGoalIndex).toBe(-1);
    } else {
      expect(resumeGoalIndex).toBeGreaterThan(turnStartIndex);
    }

    expect(deltas().some((delta) => delta.kind === "unhandled")).toBe(false);
  } finally {
    try {
      bridge.sendRequest(999, "thread/stop", {
        threadId,
        providerThreadId,
        intent: "release",
        activeTurnId: null,
      });
      await bridge.waitForResponse(999);
    } finally {
      bridge.restore();
      rmSync(workspace, { recursive: true, force: true });
    }
  }
}

it.each([
  {
    name: "pauses active goal on yield and resumes after next turn/start",
    responseKind: "yielding" as const,
  },
  {
    name: "leaves active goal untouched on ready response",
    responseKind: "ready" as const,
  },
  {
    name: "restores active goal mid-turn when post-yield work withdraws yield",
    responseKind: "yielding" as const,
    turnMode: "withdraw-mid-turn" as const,
  },
  {
    name: "respects explicit /goal pause while waiting",
    responseKind: "yielding" as const,
    afterYield: "user-pause" as const,
  },
  {
    name: "respects thread/goal/clear while waiting",
    responseKind: "yielding" as const,
    afterYield: "clear" as const,
  },
])("$name", runGoalYieldScenario, 30_000);
