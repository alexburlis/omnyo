import { describe, expect, it } from "vitest";
import type { ThreadEvent } from "@omnyo/plugin-sdk/provider-bridge/testing";
import {
  ITEM_ID_PATTERN,
  TURN_1,
  TURN_2,
  assistantText,
  createClaudeDeltaHarness,
  loadFixture,
  sdkMsg,
  spawningToolUseFor,
  threadScope,
  turnScope,
} from "./delta-test-harness.js";

const THREAD_ID = "thr_claude_rate_limits";

const sdkMessage = (message: Record<string, unknown>) =>
  sdkMsg(THREAD_ID, message);

const providerErrors = (events: readonly ThreadEvent[]) =>
  events.filter((e) => e.type === "provider/error");

const syntheticNoResponse = {
  type: "assistant",
  message: {
    role: "assistant",
    content: [{ type: "text", text: "No response requested." }],
    model: "<synthetic>",
    stop_reason: "stop_sequence",
    stop_sequence: "",
    usage: {
      input_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      output_tokens: 0,
    },
  },
  session_id: "claude-session-1",
};

describe("claude rate-limit classification (delta path)", () => {
  it("classifies an SDK rate-limit retry as a retrying rate-limit error", () => {
    const h = createClaudeDeltaHarness();
    h.translate(
      sdkMessage({ type: "assistant", message: { id: "a1", content: [] } }),
      { threadId: THREAD_ID },
    );

    const events = h.translate(
      sdkMessage({
        type: "system",
        subtype: "api_retry",
        attempt: 2,
        max_retries: 5,
        retry_delay_ms: 1500,
        error_status: 429,
        error: "rate_limit",
      }),
      { threadId: THREAD_ID },
    );

    expect(providerErrors(events)).toEqual([
      expect.objectContaining({
        type: "provider/error",
        scope: turnScope(TURN_1),
        message: "Provider error",
        detail: "Claude Code API retry 2/5 after 1500ms: HTTP 429 rate_limit",
        willRetry: true,
        errorInfo: {
          category: "rate-limit",
          providerCode: "rate_limit",
          httpStatusCode: 429,
        },
      }),
    ]);
  });

  it("defers a hard rejection into one terminal rate-limit error on the result", () => {
    const h = createClaudeDeltaHarness();

    const rejection = h.translate(
      sdkMessage({
        type: "rate_limit_event",
        rate_limit_info: {
          status: "rejected",
          rateLimitType: "five_hour",
          resetsAt: 12_345,
        },
      }),
      { threadId: THREAD_ID },
    );

    expect(rejection.map((e) => e.type)).toEqual([
      "turn/started",
      "provider/rateLimits/updated",
    ]);
    expect(rejection).toContainEqual(
      expect.objectContaining({
        type: "provider/rateLimits/updated",
        rateLimits: expect.objectContaining({
          status: "blocked",
          kind: "subscription-window",
          reachedReason: "five_hour",
          windows: [
            expect.objectContaining({
              providerKey: "five_hour",
              resetsAtMs: 12_345_000,
            }),
          ],
        }),
      }),
    );
    expect(providerErrors(rejection)).toEqual([]);

    const result = h.translate(
      sdkMessage({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        api_error_status: 429,
        result:
          "You've hit your session limit · resets 1:50pm (America/Los_Angeles)",
        usage: {},
        modelUsage: {},
      }),
      { threadId: THREAD_ID },
    );

    expect(providerErrors(result)).toEqual([
      expect.objectContaining({
        type: "provider/error",
        scope: turnScope(TURN_1),
        detail: expect.stringContaining("You've hit your session limit"),
        errorInfo: {
          category: "rate-limit",
          providerCode: "error_during_execution",
          httpStatusCode: 429,
        },
      }),
    ]);
    expect(result).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "failed",
      }),
    );
  });

  it("drops a pending rejection once the provider reports allowed again", () => {
    const h = createClaudeDeltaHarness();
    h.translate(
      sdkMessage({
        type: "rate_limit_event",
        rate_limit_info: {
          status: "rejected",
          rateLimitType: "five_hour",
          resetsAt: 12_345,
        },
      }),
      { threadId: THREAD_ID },
    );
    h.translate(
      sdkMessage({
        type: "rate_limit_event",
        rate_limit_info: { status: "allowed", rateLimitType: "five_hour" },
      }),
      { threadId: THREAD_ID },
    );

    const result = h.translate(
      sdkMessage({
        type: "result",
        subtype: "success",
        is_error: false,
        usage: {},
        modelUsage: {},
      }),
      { threadId: THREAD_ID },
    );

    expect(providerErrors(result)).toEqual([]);
    expect(result).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "completed",
      }),
    );
  });
});

describe("claude turn and checkpoint lifecycle", () => {
  const replay = (uuid: string, content: string) => ({
    type: "user",
    uuid,
    message: { role: "user", content },
    parent_tool_use_id: null,
    isReplay: true,
    session_id: "sess-1",
  });

  const lifecycle = (command_uuid: string, state: string) => ({
    type: "command_lifecycle",
    command_uuid,
    state,
    uuid: `${command_uuid}-${state}`,
    session_id: "sess-1",
  });

  const success = {
    type: "result",
    subtype: "success",
    is_error: false,
    session_id: "sess-1",
  };

  function steerDuringReply(
    h: ReturnType<typeof createClaudeDeltaHarness>,
    reportsLifecycle = true,
  ) {
    const context = { threadId: "omnyo-steer" };

    const send = (event: Record<string, unknown>) => {
      if (reportsLifecycle || event.type !== "command_lifecycle") {
        h.translate(event, context);
      }
    };

    h.acceptInput("creq_23456789af", context.threadId);
    send(lifecycle("prompt-1", "queued"));
    send(lifecycle("prompt-1", "started"));
    send(replay("prompt-1", "Write an essay."));
    send(assistantText("First paragraph."));
    h.acceptInput("creq_23456789bg", context.threadId);
    send(lifecycle("prompt-2", "queued"));

    return { context, send };
  }

  it("keeps the turn open while Claude still has the accepted steer queued", () => {
    const h = createClaudeDeltaHarness();
    const { context, send } = steerDuringReply(h);
    expect(h.translate(success, context)).not.toContainEqual(
      expect.objectContaining({ type: "turn/completed" }),
    );

    send(lifecycle("prompt-1", "completed"));
    send(lifecycle("prompt-2", "started"));

    const steered = [
      ...h.translate(replay("prompt-2", "Keep going."), context),
      ...h.translate(assistantText("Steered paragraph."), context),
    ];

    expect(steered).not.toContainEqual(
      expect.objectContaining({ type: "turn/started" }),
    );
    expect(steered).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        scope: turnScope(TURN_1),
        item: expect.objectContaining({ text: "Steered paragraph." }),
      }),
    );
    expect(h.translate(success, context)).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "completed",
      }),
    );
  });

  it("closes the turn at the result once Claude has started the steer", () => {
    const h = createClaudeDeltaHarness();
    const { context, send } = steerDuringReply(h);
    send(lifecycle("prompt-2", "started"));
    send(replay("prompt-2", "Keep going."));
    send(assistantText("Steered paragraph."));

    expect(h.translate(success, context)).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "completed",
      }),
    );
  });

  it("closes the turn at the result when Claude reports no command lifecycle", () => {
    const h = createClaudeDeltaHarness();
    const { context } = steerDuringReply(h, false);
    expect(h.translate(success, context)).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "completed",
      }),
    );
  });

  it("closes the turn on a failed result even with a queued steer", () => {
    const h = createClaudeDeltaHarness();
    const { context } = steerDuringReply(h);
    expect(
      h.translate(
        {
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          session_id: "sess-1",
        },
        context,
      ),
    ).toContainEqual(
      expect.objectContaining({ type: "turn/completed", status: "failed" }),
    );
  });

  it("emits turn/started + item/completed for assistant message", () => {
    const events = createClaudeDeltaHarness().translate(
      assistantText("Hello world", {
        message: {
          id: "msg-1",
          role: "assistant",
          content: [{ type: "text", text: "Hello world" }],
        },
      }),
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(TURN_1),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "agentMessage",
          id: expect.stringMatching(ITEM_ID_PATTERN),
          text: "Hello world",
        }),
      }),
    );
  });

  it.each(["result", "error"])(
    "keeps separate user checkpoints for consecutive failures via %s",
    (failure) => {
      const h = createClaudeDeltaHarness();
      const context = { threadId: "omnyo-checkpoint" };

      for (const [requestId, uuid] of [
        ["creq_23456789af", "user-message-1"],
        ["creq_23456789bg", "user-message-2"],
      ]) {
        h.acceptInput(requestId, context.threadId);
        h.translate(replay(uuid, "Please keep going"), context);

        const events = h.translate(
          failure === "error"
            ? {
                jsonrpc: "2.0",
                method: "error",
                params: { message: "early failure" },
              }
            : {
                type: "result",
                subtype: "error_during_execution",
                is_error: true,
                session_id: "sess-1",
              },
          context,
        );

        expect(events).toContainEqual(
          expect.objectContaining({
            type: "turn/completed",
            status: "failed",
            providerCheckpointId: uuid,
          }),
        );
      }
    },
  );

  it.each([
    { isSynthetic: true },
    { parent_tool_use_id: "subagent-tool" },
    { uuid: undefined },
  ])("does not use a non-checkpoint user echo as a fallback: %j", (fields) => {
    const h = createClaudeDeltaHarness();
    h.acceptInput("creq_23456789af");
    h.translate({
      type: "user",
      uuid: "user-message-1",
      message: { role: "user", content: "echo" },
      session_id: "sess-1",
      ...fields,
    });

    const completion = h
      .translate({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        session_id: "sess-1",
      })
      .find((e) => e.type === "turn/completed");

    expect(completion).toMatchObject({ status: "failed" });
    expect(completion).not.toHaveProperty("providerCheckpointId");
  });

  it("records the latest Claude assistant message as the turn checkpoint", () => {
    const h = createClaudeDeltaHarness();
    h.acceptInput("creq_23456789af");
    h.translate({
      type: "user",
      uuid: "user-message-1",
      message: { role: "user", content: "Start" },
      session_id: "sess-1",
    });
    h.translate(assistantText("Done", { uuid: "assistant-message-42" }));

    expect(
      h.translate({ type: "result", subtype: "success", session_id: "sess-1" }),
    ).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        status: "completed",
        providerCheckpointId: "assistant-message-42",
      }),
    );
  });

  it("does not replace the root checkpoint with a sidechain assistant UUID", () => {
    const h = createClaudeDeltaHarness();
    const ctx = { threadId: "omnyo-thread-1" };
    h.translate(
      assistantText("Root response", { uuid: "root-assistant-message" }),
      ctx,
    );
    h.translate(
      assistantText("Subagent response", {
        uuid: "sidechain-assistant-message",
      }),
      { ...ctx, parentToolCallId: "tool-subagent" },
    );
    expect(
      h.translate(
        { type: "result", subtype: "success", session_id: "sess-1" },
        ctx,
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        providerCheckpointId: "root-assistant-message",
      }),
    );
  });

  it("keeps assistant message ids distinct within one turn", () => {
    const h = createClaudeDeltaHarness();

    const first = h
      .translate(assistantText("Now let me read the main files:"))
      .find((e) => e.type === "item/completed");

    const second = h
      .translate(assistantText("Now let me read the test file:"))
      .find((e) => e.type === "item/completed");

    expect(first?.item).toMatchObject({
      type: "agentMessage",
      text: "Now let me read the main files:",
    });
    expect(second?.item).toMatchObject({
      type: "agentMessage",
      text: "Now let me read the test file:",
    });
    expect(first?.item.id).not.toBe(second?.item.id);
  });

  it("increments turn IDs across turns", () => {
    const h = createClaudeDeltaHarness();
    h.translate(assistantText("first"));
    h.translate({ type: "result", subtype: "end_turn", session_id: "sess-1" });
    expect(h.translate(assistantText("second"))).toContainEqual(
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(TURN_2),
      }),
    );
  });

  it("emits failed status for error result", () => {
    const h = createClaudeDeltaHarness();
    h.translate(assistantText("x"));
    expect(
      h.translate({ type: "result", subtype: "error", session_id: "sess-1" }),
    ).toContainEqual(
      expect.objectContaining({ type: "turn/completed", status: "failed" }),
    );
  });

  it("does not open a provider-only turn while a failed turn's subagent drains", () => {
    const h = createClaudeDeltaHarness();
    const context = { threadId: "omnyo-thread-rate-limited" };
    h.acceptInput("creq_23456789af", context.threadId);
    h.translate(
      spawningToolUseFor(loadFixture("task-started-subagent.json")),
      context,
    );
    h.translate(loadFixture("task-started-subagent.json"), context);
    h.translate(
      {
        type: "rate_limit_event",
        rate_limit_info: {
          status: "rejected",
          rateLimitType: "five_hour",
          resetsAt: 12345,
        },
        session_id: "claude-session-1",
      },
      context,
    );

    expect(
      h.translate(
        {
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          api_error_status: 429,
          result: "You've hit your session limit",
          usage: {},
          modelUsage: {},
          session_id: "claude-session-1",
        },
        context,
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "failed",
      }),
    );

    expect(
      h.translate(loadFixture("task-notification-subagent.json"), context),
    ).toContainEqual(
      expect.objectContaining({ type: "item/backgroundTask/completed" }),
    );
    expect(
      h.translate(assistantText("Late subagent output"), {
        ...context,
        parentToolCallId: "toolu_01W1cLr7AsTRvbya9LM5LSAV",
      }),
    ).toEqual([]);

    const accepted = h.acceptInput("creq_23456789ad", context.threadId);
    const followUp = h.translate(assistantText("Working again"), context);

    expect(accepted).toContainEqual(
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(TURN_2),
      }),
    );
    expect(accepted).toContainEqual(
      expect.objectContaining({
        type: "turn/input/accepted",
        clientRequestId: "creq_23456789ad",
        scope: turnScope(TURN_2),
      }),
    );
    expect(followUp).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        scope: turnScope(TURN_2),
      }),
    );
  });

  it("does not open a provider-only turn for a bridge error after terminal failure", () => {
    const h = createClaudeDeltaHarness();
    const context = { threadId: "omnyo-thread-bridge-error-drain" };
    h.acceptInput("creq_23456789bg", context.threadId);
    h.translate(assistantText("Working"), context);
    expect(
      h.translate(
        {
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          result: "Usage limit reached",
          usage: {},
          modelUsage: {},
          session_id: "claude-session-1",
        },
        context,
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "failed",
      }),
    );
    expect(
      h.translate(
        {
          jsonrpc: "2.0",
          method: "error",
          params: { message: "Late SDK stream failure" },
        },
        context,
      ),
    ).toEqual([]);
  });
});

describe("claude synthetic no-response handling", () => {
  it("maps a conversation reset and settles its zero-work turn", () => {
    const h = createClaudeDeltaHarness();
    const ctx = { threadId: "omnyo-thread-1" };
    h.acceptInput("creq_23456789af", ctx.threadId);

    const resetEvents = h.translate(
      { type: "conversation_reset", session_id: "claude-session-1" },
      ctx,
    );

    expect(resetEvents.map((e) => e.type)).toEqual(["thread/context/cleared"]);
    expect(resetEvents).toContainEqual({
      type: "thread/context/cleared",
      threadId: "",
      providerThreadId: "",
      scope: turnScope(TURN_1),
    });

    const resultEvents = h.translate(
      {
        type: "result",
        subtype: "success",
        is_error: false,
        num_turns: 0,
        result: "",
        session_id: "claude-session-1",
      },
      ctx,
    );

    expect(resultEvents.map((e) => e.type)).toEqual(["turn/completed"]);
    expect(resultEvents).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "completed",
      }),
    );
  });

  it("does not let a recovered task notification settle pending human input", () => {
    const h = createClaudeDeltaHarness();
    const ctx = { threadId: "omnyo-thread-1" };
    const accepted = h.acceptInput("creq_23456789af", ctx.threadId);

    expect(
      h.translate(
        {
          type: "result",
          subtype: "success",
          is_error: false,
          num_turns: 0,
          result: "",
          origin: { kind: "task-notification" },
          session_id: "claude-session-1",
        },
        ctx,
      ),
    ).toEqual([]);

    const assistantEvents = h.translate(
      assistantText("I am working on it."),
      ctx,
    );

    expect(accepted).toContainEqual(
      expect.objectContaining({
        type: "turn/input/accepted",
        scope: turnScope(TURN_1),
        clientRequestId: "creq_23456789af",
      }),
    );
    expect(assistantEvents).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        scope: turnScope(TURN_1),
        item: expect.objectContaining({ text: "I am working on it." }),
      }),
    );
    expect(
      h.translate(
        {
          type: "result",
          subtype: "success",
          is_error: false,
          origin: { kind: "human" },
          session_id: "claude-session-1",
        },
        ctx,
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "completed",
      }),
    );
  });

  it("ignores a trailing result once the turn has closed", () => {
    const h = createClaudeDeltaHarness();
    const ctx = { threadId: "omnyo-thread-1" };
    h.acceptInput("creq_23456789af", ctx.threadId);
    h.translate(assistantText("Hello world"), ctx);
    h.translate(
      { type: "result", subtype: "success", session_id: "claude-session-1" },
      ctx,
    );
    expect(
      h.translate(
        { type: "result", subtype: "success", session_id: "claude-session-1" },
        ctx,
      ),
    ).toEqual([]);
  });

  it("completes a pending turn for wrapped Claude synthetic no-response messages", () => {
    const h = createClaudeDeltaHarness();
    const accepted = h.acceptInput("creq_23456789af", "omnyo-thread-1");

    const events = h.translate(sdkMsg("omnyo-thread-1", syntheticNoResponse), {
      threadId: "omnyo-thread-1",
    });

    expect([...accepted, ...events]).toEqual([
      {
        type: "turn/started",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(TURN_1),
      },
      {
        type: "turn/input/accepted",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(TURN_1),
        clientRequestId: "creq_23456789af",
      },
      {
        type: "turn/completed",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(TURN_1),
        status: "completed",
      },
    ]);
  });

  it("does not treat Claude synthetic assistant errors as no-response messages", () => {
    const events = createClaudeDeltaHarness().translate(
      {
        type: "assistant",
        error: "rate_limit",
        isApiErrorMessage: true,
        apiErrorStatus: 429,
        message: {
          ...syntheticNoResponse.message,
          content: [
            {
              type: "text",
              text: "API Error: Server is temporarily limiting requests.",
            },
          ],
        },
        session_id: "claude-session-1",
      },
      { threadId: "omnyo-thread-1" },
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "agentMessage",
          text: "API Error: Server is temporarily limiting requests.",
        }),
      }),
    );
    expect(events).not.toContainEqual(
      expect.objectContaining({ type: "turn/completed" }),
    );
  });

  it("completes an open turn for Claude synthetic no-response messages", () => {
    const h = createClaudeDeltaHarness();
    const ctx = { threadId: "omnyo-thread-1" };
    h.translate(
      {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Starting" },
        },
        session_id: "claude-session-1",
      },
      ctx,
    );
    expect(h.translate(syntheticNoResponse, ctx)).toEqual([
      {
        type: "turn/completed",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(TURN_1),
        status: "completed",
      },
    ]);
  });

  it("keeps an open turn for synthetic no-response messages while an agent is running", () => {
    const h = createClaudeDeltaHarness();
    const context = { threadId: "omnyo-thread-1" };
    h.translate(
      spawningToolUseFor(loadFixture("task-started-subagent.json")),
      context,
    );
    h.translate(loadFixture("task-started-subagent.json"), context);

    expect(h.translate(syntheticNoResponse, context)).toEqual([
      expect.objectContaining({
        type: "turn/mainRun/updated",
        scope: turnScope(TURN_1),
        state: "idle",
      }),
    ]);

    h.translate(loadFixture("task-notification-subagent.json"), context);
    expect(
      h.translate(
        { type: "result", subtype: "end_turn", session_id: "claude-session-1" },
        context,
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "completed",
      }),
    );
  });
});

describe("claude streaming", () => {
  const textDeltaEvent = (text: string) => ({
    type: "stream_event",
    event: {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    },
    session_id: "sess-1",
  });

  it("emits item/agentMessage/delta for stream text", () => {
    const h = createClaudeDeltaHarness();
    h.translate(assistantText("x"));
    expect(h.translate(textDeltaEvent("streaming..."))).toContainEqual(
      expect.objectContaining({
        type: "item/agentMessage/delta",
        itemId: expect.stringMatching(ITEM_ID_PATTERN),
        delta: "streaming...",
      }),
    );
  });

  it("reuses the streamed assistant item id when the final assistant arrives", () => {
    const h = createClaudeDeltaHarness();

    const deltaEvent = h
      .translate(textDeltaEvent("PONG"))
      .find(
        (e): e is Extract<ThreadEvent, { type: "item/agentMessage/delta" }> =>
          e.type === "item/agentMessage/delta",
      );

    expect(deltaEvent?.itemId).toMatch(ITEM_ID_PATTERN);
    expect(h.translate(assistantText("PONG"))).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "agentMessage",
          id: deltaEvent?.itemId,
          text: "PONG",
        }),
      }),
    );
  });

  it("starts a turn when stream text arrives before the assistant envelope", () => {
    const events = createClaudeDeltaHarness().translate(textDeltaEvent("PONG"));

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(TURN_1),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        scope: turnScope(TURN_1),
        item: expect.objectContaining({
          type: "agentMessage",
          id: expect.stringMatching(ITEM_ID_PATTERN),
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "item/agentMessage/delta",
        itemId: expect.stringMatching(ITEM_ID_PATTERN),
        scope: turnScope(TURN_1),
        delta: "PONG",
      }),
    );
  });

  it("settles a partially streamed assistant message when interrupted", () => {
    const h = createClaudeDeltaHarness();

    const started = h
      .translate(textDeltaEvent("partial answer"))
      .find((e) => e.type === "item/started" && e.item.type === "agentMessage");

    const settled = h.settleSession();
    expect(started).toMatchObject({
      type: "item/started",
      item: {
        type: "agentMessage",
        id: expect.stringMatching(ITEM_ID_PATTERN),
      },
    });
    expect(settled).toEqual([
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "agentMessage",
          id: started?.type === "item/started" ? started.item.id : "",
          text: "partial answer",
        }),
      }),
      expect.objectContaining({
        type: "turn/completed",
        status: "interrupted",
      }),
    ]);
  });

  it("streams thinking and finalizes it on the assistant message", () => {
    const h = createClaudeDeltaHarness();

    const deltaEvents = h.translate({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        index: 0,
        delta: {
          type: "thinking_delta",
          thinking: "Let me inspect this first.",
        },
      },
      session_id: "sess-1",
    });

    const reasoningDelta = deltaEvents.find(
      (e): e is Extract<ThreadEvent, { type: "item/reasoning/textDelta" }> =>
        e.type === "item/reasoning/textDelta",
    );

    const assistantEvents = h.translate({
      type: "assistant",
      message: {
        role: "assistant",
        content: [{ type: "thinking", thinking: "Let me inspect this first." }],
      },
      session_id: "sess-1",
    });

    expect(reasoningDelta?.itemId).toMatch(ITEM_ID_PATTERN);
    expect(deltaEvents).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          type: "reasoning",
          id: reasoningDelta?.itemId,
        }),
      }),
    );
    expect(assistantEvents).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "reasoning",
          id: reasoningDelta?.itemId,
          content: ["Let me inspect this first."],
        }),
      }),
    );
  });

  it("finalizes each thinking block of a response on its own assistant message", () => {
    const h = createClaudeDeltaHarness();

    const streamThinking = (index: number, thinking: string) =>
      h.translate({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          index,
          delta: { type: "thinking_delta", thinking },
        },
        session_id: "sess-1",
      });

    const finalizeThinking = (thinking: string) =>
      h.translate({
        type: "assistant",
        message: {
          id: "msg-1",
          role: "assistant",
          content: [{ type: "thinking", thinking }],
        },
        session_id: "sess-1",
      });

    const reasoningLifecycle = [
      ...streamThinking(0, "First thought."),
      ...finalizeThinking("First thought."),
      ...streamThinking(1, "Second thought."),
      ...finalizeThinking("Second thought."),
    ].flatMap((e) =>
      (e.type === "item/started" || e.type === "item/completed") &&
      e.item.type === "reasoning"
        ? [{ type: e.type, id: e.item.id }]
        : [],
    );

    const [firstStart, , secondStart] = reasoningLifecycle;
    expect(reasoningLifecycle).toEqual([
      { type: "item/started", id: firstStart?.id },
      { type: "item/completed", id: firstStart?.id },
      { type: "item/started", id: secondStart?.id },
      { type: "item/completed", id: secondStart?.id },
    ]);
    expect(secondStart?.id).not.toBe(firstStart?.id);
  });
});

describe("claude unhandled and ignored events", () => {
  it("falls back to provider/unhandled for unknown sdk envelopes", () => {
    expect(
      createClaudeDeltaHarness().translate(
        sdkMsg("omnyo-thread-1", { type: "custom_event" }),
      ),
    ).toEqual([
      expect.objectContaining({
        type: "provider/unhandled",
        providerId: "claude-code",
        rawType: "sdk/custom_event",
        scope: threadScope(),
        rawEvent: expect.objectContaining({ method: "sdk/message" }),
      }),
    ]);
  });

  it("ignores sdk user text echoes and stream ping keepalives", () => {
    const h = createClaudeDeltaHarness();
    expect(
      h.translate(
        sdkMsg("omnyo-thread-1", {
          type: "user",
          message: {
            role: "user",
            content: [
              {
                type: "text",
                text: "This session is being continued from a previous conversation.",
              },
            ],
          },
          parent_tool_use_id: null,
          session_id: "sess-1",
          uuid: "user-message-1",
          timestamp: "2026-05-03T07:53:31.543Z",
          isSynthetic: true,
        }),
      ),
    ).toEqual([]);
    expect(
      h.translate(
        sdkMsg("omnyo-thread-1", {
          type: "stream_event",
          event: { type: "ping" },
          session_id: "sess-1",
          parent_tool_use_id: null,
          uuid: "stream-ping-1",
        }),
      ),
    ).toEqual([]);
  });

  it("preserves the active turn on unknown sdk envelopes", () => {
    const h = createClaudeDeltaHarness();
    const ctx = { threadId: "omnyo-thread-1" };
    h.translate(assistantText("Working on it."), ctx);
    expect(
      h.translate(sdkMsg("omnyo-thread-1", { type: "custom_event" }), ctx),
    ).toEqual([
      expect.objectContaining({
        type: "provider/unhandled",
        scope: turnScope(TURN_1),
        rawType: "sdk/custom_event",
      }),
    ]);
  });

  it("surfaces malformed handled sdk envelopes as provider/unhandled", () => {
    expect(
      createClaudeDeltaHarness().translate(
        sdkMsg("claude-thread-1", { type: "result" }),
      ),
    ).toEqual([
      expect.objectContaining({
        type: "provider/unhandled",
        providerId: "claude-code",
        rawType: "sdk/result",
        scope: threadScope(),
        rawEvent: expect.objectContaining({ method: "sdk/message" }),
      }),
    ]);
  });

  it("ignores task-updated, thinking-tokens, async hook, non-compaction init, and command lifecycle events", () => {
    const h = createClaudeDeltaHarness();

    const noise: unknown[] = [
      sdkMsg("claude-thread-1", {
        type: "system",
        subtype: "task_updated",
        task_id: "task-1",
        patch: { is_backgrounded: true },
      }),
      sdkMsg("claude-thread-1", {
        type: "system",
        subtype: "thinking_tokens",
        estimated_tokens: 24,
        estimated_tokens_delta: 23,
        uuid: "message-1",
        session_id: "session-1",
      }),
      ...[
        "hook_started",
        "hook_progress",
        "hook_response",
        "commands_changed",
        "session_title_changed",
        "dev_intent",
      ].map((subtype) =>
        sdkMsg("claude-thread-1", {
          type: "system",
          subtype,
          hook_name: "SessionStart:startup",
          hook_event: "SessionStart",
          uuid: "message-1",
          session_id: "session-1",
        }),
      ),
      { type: "system", subtype: "init", session_id: "sess-1" },
      sdkMsg("thread-1", {
        type: "command_lifecycle",
        command_uuid: "command-1",
        state: "started",
        uuid: "message-1",
        session_id: "session-1",
      }),
    ];

    for (const msg of noise) {
      expect(h.translate(msg)).toEqual([]);
    }
  });
});

describe("claude warnings and identity", () => {
  it("surfaces automatic permission denials as warnings", () => {
    const events = createClaudeDeltaHarness().translate(
      sdkMsg("claude-thread-1", {
        type: "system",
        subtype: "permission_denied",
        tool_name: "Bash",
        tool_use_id: "tool-1",
        decision_reason_type: "classifier",
        decision_reason: "The command is too risky to approve automatically.",
        message: "Permission denied",
        uuid: "message-1",
        session_id: "session-1",
      }),
    );

    expect(events).toEqual([
      expect.objectContaining({
        type: "provider/warning",
        category: "general",
        summary: "Bash was denied automatically",
        details:
          "The command is too risky to approve automatically. (classifier)",
      }),
    ]);
    expect(events.some((e) => e.type === "provider/unhandled")).toBe(false);
  });

  it("maps thread identity envelopes", () => {
    expect(
      createClaudeDeltaHarness().translate({
        jsonrpc: "2.0",
        method: "thread/identity",
        params: {
          threadId: "omnyo-thread-1",
          providerThreadId: "claude-thread-1",
        },
      }),
    ).toEqual([
      {
        type: "thread/identity",
        threadId: "",
        providerThreadId: "claude-thread-1",
        scope: threadScope(),
      },
    ]);
  });

  it("tracks the open turn for the bridge's interaction gate", () => {
    const h = createClaudeDeltaHarness();
    expect(h.translator.hasOpenTurn("thr_1")).toBe(false);
    h.translate(assistantText("x"), { threadId: "thr_1" });
    expect(h.translator.hasOpenTurn("thr_1")).toBe(true);
    h.translate(
      { type: "result", subtype: "end_turn", session_id: "sess-1" },
      { threadId: "thr_1" },
    );
    expect(h.translator.hasOpenTurn("thr_1")).toBe(false);
  });
});

describe("claude model refusals", () => {
  it("normalizes Claude model refusal fallbacks", () => {
    expect(
      createClaudeDeltaHarness().translate({
        type: "system",
        subtype: "model_refusal_fallback",
        original_model: "claude-fable-5",
        fallback_model: "claude-opus-4-8",
        content: "Fable refused this request. Switched to Opus.",
        session_id: "sess-1",
      }),
    ).toEqual([
      expect.objectContaining({
        type: "provider/modelFallback",
        scope: threadScope(),
        originalModel: "claude-fable-5",
        fallbackModel: "claude-opus-4-8",
        reason: "refusal",
        message: "Fable refused this request. Switched to Opus.",
      }),
    ]);
  });

  it("emits the early assistant fallback block and deduplicates the later system event", () => {
    const h = createClaudeDeltaHarness();
    expect(
      h.translate({
        type: "assistant",
        message: {
          role: "assistant",
          model: "claude-opus-4-8",
          content: [
            {
              type: "fallback",
              from: { model: "claude-fable-5" },
              to: { model: "claude-opus-4-8" },
            },
          ],
        },
        session_id: "sess-1",
      }),
    ).toEqual([
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(TURN_1),
      }),
      expect.objectContaining({
        type: "provider/modelFallback",
        scope: turnScope(TURN_1),
        originalModel: "claude-fable-5",
        fallbackModel: "claude-opus-4-8",
        reason: "provider",
        message: "Switched from claude-fable-5 to claude-opus-4-8.",
      }),
    ]);
    expect(
      h.translate({
        type: "system",
        subtype: "model_refusal_fallback",
        original_model: "claude-fable-5",
        fallback_model: "claude-opus-4-8",
        content: "Fable refused this request. Switched to Opus.",
        session_id: "sess-1",
      }),
    ).toEqual([]);
  });

  it("surfaces refusal without fallback as a warning", () => {
    expect(
      createClaudeDeltaHarness().translate({
        type: "system",
        subtype: "model_refusal_no_fallback",
        content: "The model refused and no fallback was configured.",
        session_id: "sess-1",
      }),
    ).toEqual([
      expect.objectContaining({
        type: "provider/warning",
        category: "general",
        summary: "Model refused the request",
        details: "The model refused and no fallback was configured.",
      }),
    ]);
  });
});

describe("claude compaction", () => {
  const compacting = {
    type: "system",
    subtype: "status",
    status: "compacting",
    session_id: "sess-1",
  };

  it("status compacting starts a turn and emits a compaction item", () => {
    const events = createClaudeDeltaHarness().translate(compacting);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn/started",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(TURN_1),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(TURN_1),
        item: {
          type: "contextCompaction",
          id: expect.stringMatching(ITEM_ID_PATTERN),
          presentation: {
            label: {
              pending: "Compacting context",
              completed: "Compacted context",
            },
            icon: { glyph: "Archive" },
          },
        },
      }),
    );
  });

  it("status null completes the open compaction item and emits nothing after turn end", () => {
    const h = createClaudeDeltaHarness();

    const startedItem = h
      .translate(compacting)
      .find((e) => e.type === "item/started");

    expect(
      h.translate({
        type: "system",
        subtype: "status",
        status: null,
        session_id: "sess-1",
      }),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        scope: turnScope(TURN_1),
        item: {
          type: "contextCompaction",
          id: startedItem?.item.id,
          presentation: {
            label: {
              pending: "Compacting context",
              completed: "Compacted context",
            },
            icon: { glyph: "Archive" },
          },
        },
      }),
    );

    const h2 = createClaudeDeltaHarness();
    h2.translate(compacting);
    h2.translate({ type: "result", subtype: "end_turn", session_id: "sess-1" });
    expect(
      h2
        .translate({
          type: "system",
          subtype: "status",
          status: null,
          session_id: "sess-1",
        })
        .filter((e) => e.type === "item/completed"),
    ).toHaveLength(0);
  });

  it("compact_boundary emits thread/compacted when in turn, unhandled otherwise", () => {
    const h = createClaudeDeltaHarness();
    h.translate(compacting);
    expect(
      h.translate({
        type: "system",
        subtype: "compact_boundary",
        session_id: "sess-1",
        compact_metadata: { pre_tokens: 199622, trigger: "auto" },
      }),
    ).toContainEqual(
      expect.objectContaining({
        type: "thread/compacted",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(TURN_1),
      }),
    );
    expect(
      createClaudeDeltaHarness().translate({
        type: "system",
        subtype: "compact_boundary",
        session_id: "sess-1",
      }),
    ).toContainEqual(expect.objectContaining({ type: "provider/unhandled" }));
  });
});

describe("claude error translation", () => {
  describe("DNS failures", () => {
    it.each(["ENOTFOUND", "EAI_AGAIN"])(
      "classifies %s bridge errors with and without thread context",
      (code) => {
        const detail = `API Error: Can't reach the API server (${code})`;

        for (const context of [undefined, { threadId: THREAD_ID }]) {
          const h = createClaudeDeltaHarness();

          const events = h.translate(
            { jsonrpc: "2.0", method: "error", params: { message: detail } },
            context,
          );

          expect(providerErrors(events)).toEqual([
            expect.objectContaining({
              detail,
              errorInfo: {
                category: "connection-failed",
                providerCode: code,
                httpStatusCode: null,
              },
            }),
          ]);

          if (context !== undefined) {
            expect(events).toContainEqual(
              expect.objectContaining({
                type: "turn/completed",
                status: "failed",
              }),
            );
          }
        }
      },
    );

    it.each(["ENOTFOUND", "EAI_AGAIN"])(
      "classifies %s in SDK result errors and error result text",
      (code) => {
        const detail = `getaddrinfo ${code} api.example.invalid`;

        for (const result of [
          { subtype: "error_during_execution", errors: [detail] },
          { subtype: "success", result: detail },
        ]) {
          const h = createClaudeDeltaHarness();
          h.translate(
            sdkMessage({
              type: "assistant",
              message: { id: "assistant-dns", content: [] },
            }),
            { threadId: THREAD_ID },
          );

          const events = h.translate(
            sdkMessage({ type: "result", is_error: true, ...result }),
            { threadId: THREAD_ID },
          );

          expect(providerErrors(events)).toEqual([
            expect.objectContaining({
              detail,
              errorInfo: {
                category: "connection-failed",
                providerCode: code,
                httpStatusCode: null,
              },
            }),
          ]);
          expect(events).toContainEqual(
            expect.objectContaining({
              type: "turn/completed",
              status: "failed",
            }),
          );
        }
      },
    );

    it.each([
      {
        status: 401,
        subtype: "error_during_execution",
        category: "unauthorized",
      },
      { status: 402, subtype: "error_during_execution", category: "billing" },
      {
        status: 400,
        subtype: "error_during_execution",
        category: "bad-request",
      },
      {
        status: null,
        subtype: "error_max_budget_usd",
        category: "budget-exceeded",
      },
    ])(
      "preserves $category despite DNS text",
      ({ status, subtype, category }) => {
        const h = createClaudeDeltaHarness();
        h.translate(
          sdkMessage({
            type: "assistant",
            message: { id: "assistant-dns", content: [] },
          }),
          { threadId: THREAD_ID },
        );

        const events = h.translate(
          sdkMessage({
            type: "result",
            subtype,
            is_error: true,
            api_error_status: status,
            errors: ["API Error: ENOTFOUND"],
          }),
          { threadId: THREAD_ID },
        );

        expect(providerErrors(events)).toEqual([
          expect.objectContaining({
            errorInfo: expect.objectContaining({
              category,
              httpStatusCode: status,
            }),
          }),
        ]);
      },
    );

    it.each([
      "Unexpected provider failure",
      "PREFIX_ENOTFOUND",
      "ENOTFOUND_SUFFIX",
      "EAI_AGAIN_SUFFIX",
    ])("does not classify unrelated or partial DNS text %s", (detail) => {
      const events = createClaudeDeltaHarness().translate({
        jsonrpc: "2.0",
        method: "error",
        params: { message: detail },
      });

      expect(providerErrors(events)).toEqual([
        expect.objectContaining({ detail }),
      ]);
      expect(providerErrors(events)[0]?.errorInfo).toBeUndefined();
    });
  });

  it("maps error envelopes", () => {
    expect(
      createClaudeDeltaHarness().translate({
        jsonrpc: "2.0",
        method: "error",
        params: { message: "bridge failed" },
      }),
    ).toEqual([
      {
        type: "provider/error",
        threadId: "",
        providerThreadId: "",
        scope: threadScope(),
        message: "Provider error",
        detail: "bridge failed",
      },
    ]);
  });

  it("completes a failed turn for thread-scoped bridge errors", () => {
    expect(
      createClaudeDeltaHarness().translate(
        {
          jsonrpc: "2.0",
          method: "error",
          params: { message: "Claude auth expired" },
        },
        { threadId: "omnyo-thread-1" },
      ),
    ).toEqual([
      {
        type: "turn/started",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(TURN_1),
      },
      {
        type: "provider/error",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(TURN_1),
        message: "Provider error",
        detail: "Claude auth expired",
      },
      {
        type: "turn/completed",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(TURN_1),
        status: "failed",
      },
    ]);
  });

  it("marks Claude result events with is_error as failed", () => {
    const h = createClaudeDeltaHarness();

    const text =
      'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded. https://docs.claude.com/en/api/errors"},"request_id":"req_123"}';

    h.translate(
      sdkMsg("claude-thread-1", {
        type: "assistant",
        message: { id: "assistant-1", content: [{ type: "text", text }] },
      }),
    );

    const events = h.translate(
      sdkMsg("claude-thread-1", {
        type: "result",
        subtype: "success",
        is_error: true,
        api_error_status: 529,
        result: text,
        usage: {},
        modelUsage: {},
      }),
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "failed",
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        message: "Provider error",
        errorInfo: {
          category: "overloaded",
          providerCode: null,
          httpStatusCode: 529,
        },
      }),
    );
  });

  it("maps Claude result error subtypes to provider error info", () => {
    const h = createClaudeDeltaHarness();
    h.translate(
      sdkMsg("claude-thread-1", {
        type: "assistant",
        message: { id: "assistant-1", content: [] },
      }),
    );
    expect(
      h.translate(
        sdkMsg("claude-thread-1", {
          type: "result",
          subtype: "error_max_budget_usd",
          is_error: true,
          errors: ["Budget limit reached"],
          usage: {},
          modelUsage: {},
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        scope: turnScope(TURN_1),
        message: "Provider error",
        detail: "Budget limit reached",
        errorInfo: {
          category: "budget-exceeded",
          providerCode: "error_max_budget_usd",
          httpStatusCode: null,
        },
      }),
    );
  });

  it("preserves unknown Claude rate limit window keys", () => {
    expect(
      createClaudeDeltaHarness().translate(
        sdkMsg("claude-thread-1", {
          type: "rate_limit_event",
          rate_limit_info: {
            status: "allowed",
            rateLimitType: "seven_day_fable",
            overageStatus: "rejected",
            overageDisabledReason: "out_of_credits",
          },
        }),
      ),
    ).toEqual([
      expect.objectContaining({
        type: "provider/rateLimits/updated",
        scope: threadScope(),
        rateLimits: expect.objectContaining({
          providerId: "claude-code",
          status: "allowed",
          windows: [
            expect.objectContaining({
              providerKey: "seven_day_fable",
              label: null,
            }),
          ],
        }),
      }),
    ]);
  });

  it("emits a warning and completes the turn when success is_error is caused only by auto_mode_unchecked", () => {
    const h = createClaudeDeltaHarness();

    const assistantReply = "**TL;DR:** Yes, the dark frame fits the brand.";

    h.translate(
      sdkMsg("claude-thread-1", {
        type: "assistant",
        message: {
          id: "assistant-1",
          content: [{ type: "text", text: assistantReply }],
        },
      }),
    );

    const uncheckedError =
      "Auto mode could not check some actions Claude tried, so they did not run: Bash (4 calls). To run them, try again or use another permission mode. [auto_mode_unchecked]";

    const events = h.translate(
      sdkMsg("claude-thread-1", {
        type: "result",
        subtype: "success",
        is_error: true,
        api_error_status: null,
        result: assistantReply,
        errors: [uncheckedError],
        permission_denials: [
          {
            tool_name: "Bash",
            tool_use_id: "t1",
            auto_mode_unchecked: "no_verdict",
          },
        ],
        usage: {},
        modelUsage: {},
      }),
    );

    expect(providerErrors(events)).toEqual([]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "provider/warning",
        scope: turnScope(TURN_1),
        summary: "Auto mode could not check some actions",
        details: uncheckedError,
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "completed",
      }),
    );
  });

  it("prefers errors[] over result text when a success result fails for non-auto-mode reasons", () => {
    const h = createClaudeDeltaHarness();

    h.translate(
      sdkMsg("claude-thread-1", {
        type: "assistant",
        message: {
          id: "assistant-1",
          content: [{ type: "text", text: "Partial assistant answer" }],
        },
      }),
    );

    const events = h.translate(
      sdkMsg("claude-thread-1", {
        type: "result",
        subtype: "success",
        is_error: true,
        result: "Partial assistant answer",
        errors: ["Actual execution failure"],
        usage: {},
        modelUsage: {},
      }),
    );

    expect(providerErrors(events)).toEqual([
      expect.objectContaining({
        type: "provider/error",
        scope: turnScope(TURN_1),
        message: "Provider error",
        detail: "Actual execution failure",
      }),
    ]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "failed",
      }),
    );
  });

  it("classifies structured api_error and api_error_type on Claude result errors", () => {
    for (const testCase of [
      {
        fields: { api_error: "safety_monitor_blocked" },
        expectedInfo: {
          category: "policy",
          providerCode: "safety_monitor_blocked",
          httpStatusCode: null,
        },
      },
      {
        fields: { api_error_type: "overloaded_error" },
        expectedInfo: {
          category: "overloaded",
          providerCode: "overloaded_error",
          httpStatusCode: null,
        },
      },
    ]) {
      const h = createClaudeDeltaHarness();

      h.translate(
        sdkMsg("claude-thread-1", {
          type: "assistant",
          message: { id: "assistant-1", content: [] },
        }),
      );

      const events = h.translate(
        sdkMsg("claude-thread-1", {
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          errors: ["Request failed"],
          ...testCase.fields,
          usage: {},
          modelUsage: {},
        }),
      );

      expect(providerErrors(events)).toEqual([
        expect.objectContaining({
          errorInfo: testCase.expectedInfo,
        }),
      ]);
    }
  });

  it("keeps result failed when auto_mode_unchecked appears alongside another error", () => {
    const h = createClaudeDeltaHarness();

    h.translate(
      sdkMsg("claude-thread-1", {
        type: "assistant",
        message: {
          id: "assistant-1",
          content: [{ type: "text", text: "Partial reply" }],
        },
      }),
    );

    const events = h.translate(
      sdkMsg("claude-thread-1", {
        type: "result",
        subtype: "success",
        is_error: true,
        result: "Partial reply",
        errors: [
          "Auto mode could not check some actions [auto_mode_unchecked]",
          "Fatal error",
        ],
        permission_denials: [
          {
            tool_name: "Bash",
            auto_mode_unchecked: true,
          },
        ],
        usage: {},
        modelUsage: {},
      }),
    );

    expect(providerErrors(events)).toEqual([
      expect.objectContaining({
        type: "provider/error",
        scope: turnScope(TURN_1),
        detail:
          "Auto mode could not check some actions [auto_mode_unchecked]\nFatal error",
      }),
    ]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "failed",
      }),
    );
  });

  it("parses nullable api_error fields cleanly without dropping the result", () => {
    const h = createClaudeDeltaHarness();

    h.translate(
      sdkMsg("claude-thread-1", {
        type: "assistant",
        message: {
          id: "assistant-1",
          content: [{ type: "text", text: "Done" }],
        },
      }),
    );

    const events = h.translate(
      sdkMsg("claude-thread-1", {
        type: "result",
        subtype: "success",
        is_error: false,
        api_error_status: null,
        api_error_code: null,
        api_error_type: null,
        api_error: null,
        api_error_origin: null,
        result: "Done",
        usage: {},
        modelUsage: {},
      }),
    );

    expect(providerErrors(events)).toEqual([]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "completed",
      }),
    );
  });

  it("keeps overage-covered rejections nonterminal", () => {
    expect(
      createClaudeDeltaHarness().translate(
        sdkMsg("claude-thread-1", {
          type: "rate_limit_event",
          rate_limit_info: {
            status: "rejected",
            rateLimitType: "five_hour",
            resetsAt: 1781120400,
            overageStatus: "allowed",
          },
        }),
      ),
    ).toEqual([
      expect.objectContaining({
        type: "provider/rateLimits/updated",
        rateLimits: expect.objectContaining({
          status: "allowed",
          overageStatus: "allowed",
          windows: [
            expect.objectContaining({
              providerKey: "five_hour",
              status: "blocked",
              resetsAtMs: 1_781_120_400_000,
            }),
          ],
        }),
      }),
    ]);
  });
});
