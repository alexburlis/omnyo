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
    scenario === "reasoning wrong turn"
  ) {
    const reasoningTurnId = scenario === "reasoning wrong turn" ? "other" : turnId;
    const thinking = { type: "reasoning", id: "thinking", summary: [], content: [] };
    notify("item/started", { threadId, turnId: reasoningTurnId, item: thinking });
    notify("item/reasoning/summaryTextDelta", { threadId, turnId: reasoningTurnId, itemId: "thinking", delta: "Done." });
    notify("item/reasoning/textDelta", { threadId, turnId: reasoningTurnId, itemId: "thinking", delta: "Waiting." });
    notify("item/completed", { threadId, turnId: reasoningTurnId, item: thinking });
  }
  if (scenario === "reasoning then later work") {
    notify("item/started", { threadId, turnId, item: { ...item, id: "another", tool: "anotherTool" } });
  }
  if (scenario === "success" || scenario === "reasoning then final") {
    const final = { type: "agentMessage", id: "closing", text: "Waiting", phase: "final_answer" };
    notify("item/started", { threadId, turnId, item: final });
    notify("item/completed", { threadId, turnId, item: final });
  }
  if (scenario === "reasoning then final") {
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

      if (scenario === "success" || scenario === "reasoning then final") {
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

      if (scenario === "reasoning then final") {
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
