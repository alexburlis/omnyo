import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import {
  getBuiltinModels,
  getBuiltinProviders,
} from "@earendil-works/pi-ai/providers/all";
import {
  experimental_createDeltaTranslationTestHarness as createDeltaTranslationTestHarness,
  type ThreadEvent,
} from "@omnyo/plugin-sdk/provider-bridge/testing";
import {
  createPiDeltaTranslator,
  createPiModelContextWindowResolverFrom,
  type PiModelContextWindowResolver,
} from "./delta-translation.js";

const builtinCatalogResolver = createPiModelContextWindowResolverFrom(
  getBuiltinProviders().flatMap((provider) => getBuiltinModels(provider)),
);

const __dirname = dirname(fileURLToPath(import.meta.url));

const FIXTURES = resolve(__dirname, "./__fixtures__/pi");

const THREAD_ID = "omnyo-thread-1";

const NON_EMPTY = /^.+$/u;

const loadFixture = (name: string): AgentSessionEvent =>
  JSON.parse(
    readFileSync(resolve(FIXTURES, name), "utf8"),
  ) as AgentSessionEvent;

const agentStart = () => loadFixture("agent-start.json");

const agentEndWithMessage = () => loadFixture("agent-end-with-message.json");

interface PiTestContext {
  cwd?: string;
  threadId?: string;
  parentToolCallId?: string;
}

function createHarness(options?: {
  resolveModelContextWindow?: PiModelContextWindowResolver;
}) {
  const translator = createPiDeltaTranslator({
    resolveModelContextWindow:
      options?.resolveModelContextWindow ?? builtinCatalogResolver,
  });

  const base = createDeltaTranslationTestHarness({
    providerId: "pi",
    threadId: THREAD_ID,
    translate: () => [],
  });

  const assembler = base.createAssembler();

  const translate = (event: unknown, context?: PiTestContext): ThreadEvent[] =>
    assembler.assemble({
      threadId: context?.threadId ?? THREAD_ID,
      deltas: translator.translate(event, context),
    });

  return {
    assembler,
    translator,
    translate,
    threadScope: base.threadScope,
    turnScope: base.turnScope,
    openTurnId: () => assembler.getOpenTurnId(THREAD_ID) ?? "",
  };
}

function withTurn(options?: {
  resolveModelContextWindow?: PiModelContextWindowResolver;
}) {
  const h = createHarness(options);
  h.translate(agentStart());

  return {
    ...h,
    turnId: h.openTurnId(),
    send: h.translate,
  };
}

const sdkMessage = (message: unknown, threadId = "pi-thread-1") => ({
  jsonrpc: "2.0" as const,
  method: "sdk/message",
  params: { threadId, message },
});

const toolStart = (
  toolCallId: string,
  toolName: string,
  args: Record<string, unknown>,
) =>
  ({
    type: "tool_execution_start",
    toolCallId,
    toolName,
    args,
  }) as AgentSessionEvent;

const toolEnd = (
  toolCallId: string,
  toolName: string,
  isError: boolean,
  result: unknown,
) =>
  ({
    type: "tool_execution_end",
    toolCallId,
    toolName,
    isError,
    result,
  }) as AgentSessionEvent;

const customMsg = (args: {
  content: string | Array<Record<string, unknown>>;
  display?: boolean;
}) => ({
  role: "custom",
  customType: "ad-process:notification",
  content: args.content,
  display: args.display ?? true,
  details: { attention: "turn", kind: "success", processId: "proc_551c" },
  timestamp: 1_786_919_243_630,
});

const errorEnd = (
  errorMessage: string,
  willRetry: boolean,
): AgentSessionEvent => ({
  type: "agent_end",
  messages: [
    {
      role: "assistant",
      content: [],
      stopReason: "error",
      errorMessage,
      api: "anthropic-messages",
      provider: "anthropic",
      model: "claude-haiku-4-5",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      timestamp: 1777995781000,
    },
  ],
  willRetry,
});

const bashUpdate = (threadId: string, toolCallId: string, text: string) =>
  sdkMessage(
    {
      type: "tool_execution_update" as const,
      toolCallId,
      toolName: "bash" as const,
      partialResult: { content: [{ type: "text" as const, text }] },
    },
    threadId,
  );

const agentMessageDeltaId = (events: ThreadEvent[]) =>
  events.find(
    (e): e is Extract<ThreadEvent, { type: "item/agentMessage/delta" }> =>
      e.type === "item/agentMessage/delta",
  )?.itemId;

const itemStartedOf = (event: ThreadEvent | undefined) =>
  event?.type === "item/started" ? event.item : undefined;

const completedMsgs = (events: ThreadEvent[]) =>
  events.flatMap((e) =>
    e.type === "item/completed" && e.item.type === "agentMessage"
      ? [e.item]
      : [],
  );

describe("pi delta translation equivalence", () => {
  it.each([false, true])(
    "drops system prompt boundaries with an active turn: %s",
    (activeTurn) => {
      const harness = createHarness();

      if (activeTurn) {
        harness.translate(sdkMessage(loadFixture("agent-start.json")));
      }

      const message = {
        role: "system",
        content: "",
        sections: { instructions: "Synthetic prompt section. ".repeat(2048) },
        timestamp: 0,
      };

      const events = ["message_start", "message_end"].flatMap((type) =>
        harness.translate(sdkMessage({ type, message })),
      );

      expect(events).toEqual([]);
    },
  );

  it.each(["message_start", "message_end"])(
    "preserves diagnostics for an unknown role at %s",
    (type) => {
      const harness = createHarness();

      const envelope = sdkMessage({
        type,
        message: { role: "unrecognized-role", content: "diagnostic payload" },
      });

      expect(harness.translate(envelope)).toEqual([
        expect.objectContaining({
          type: "provider/unhandled",
          rawType: `sdk/${type}`,
          rawEvent: envelope,
        }),
      ]);
    },
  );

  it("keeps turn_start as internal noise while agent_start owns the Omnyo turn", () => {
    const { send } = withTurn();
    expect(send({ type: "turn_start" } as AgentSessionEvent)).toEqual([]);
  });

  it("agent_start opens exactly one Omnyo turn", () => {
    const h = createHarness();
    expect(h.translate(agentStart())).toEqual([
      expect.objectContaining({ type: "turn/started", threadId: "" }),
    ]);
    expect(h.openTurnId()).toMatch(NON_EMPTY);
    expect(h.translate(agentStart())).toEqual([]);
  });

  it("agent_end emits agentMessage + turn/completed", () => {
    const { send, turnId, turnScope } = withTurn();

    const events = send({
      ...agentEndWithMessage(),
      providerCheckpointId: "pi-entry-42",
    });

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "agentMessage",
          text: "I've updated the configuration file to use the new database connection string. The change affects `/src/config/database.ts` and should resolve the timeout issues you were experiencing.",
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(turnId),
        status: "completed",
        providerCheckpointId: "pi-entry-42",
      }),
    );
    expect(events.some((e) => e.type === "provider/error")).toBe(false);
  });

  it("completes each assistant message at its own message_end, once", () => {
    const { send } = withTurn();

    const assistant = (text: string) => {
      const message = {
        role: "assistant",
        content: [{ type: "text", text }],
        stopReason: "stop",
      };

      return {
        message,
        events: [
          ...send({ type: "message_start", message }),
          ...send({
            type: "message_update",
            message,
            assistantMessageEvent: {
              type: "text_delta",
              contentIndex: 0,
              delta: text,
            },
          }),
          ...send({ type: "message_end", message }),
        ],
      };
    };

    const first = assistant("Checking the workspace.");
    expect(completedMsgs(first.events)).toEqual([
      expect.objectContaining({
        id: agentMessageDeltaId(first.events),
        text: "Checking the workspace.",
      }),
    ]);

    send(toolStart("tool-1", "bash", { command: "pwd", cwd: "/repo" }));
    send(loadFixture("tool-execution-end-bash.json"));
    const last = assistant("The workspace is ready.");

    const end = send({
      type: "agent_end",
      messages: [first.message, last.message],
    });

    expect(completedMsgs(last.events)).toEqual([
      expect.objectContaining({
        id: agentMessageDeltaId(last.events),
        text: "The workspace is ready.",
      }),
    ]);
    expect(agentMessageDeltaId(last.events)).not.toBe(
      agentMessageDeltaId(first.events),
    );
    expect(completedMsgs(end)).toEqual([]);
    expect(end).toContainEqual(
      expect.objectContaining({ type: "turn/completed", status: "completed" }),
    );
  });

  it("completes extension-triggered turns when agent_end includes string custom content", () => {
    const { send, turnId, turnScope } = withTurn();

    const events = send({
      type: "agent_end",
      messages: [
        {
          role: "custom",
          customType: "pi-processes",
          content: "Process completed successfully",
          display: true,
          timestamp: 1777995780000,
        },
        {
          role: "assistant",
          content: [{ type: "text", text: "The process finished." }],
          api: "anthropic-messages",
          provider: "anthropic",
          model: "claude-haiku-4-5",
          usage: {
            input: 10,
            output: 5,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 15,
            cost: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              total: 0,
            },
          },
          stopReason: "stop",
          timestamp: 1777995781000,
        },
      ],
      willRetry: false,
    } satisfies AgentSessionEvent);

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(turnId),
        status: "completed",
      }),
    );
    expect(events.some((e) => e.type === "provider/unhandled")).toBe(false);
  });

  it("records a displayed Pi custom message as the input of the turn it triggered", () => {
    const h = createHarness();
    h.translate(sdkMessage(agentStart()));
    const turnId = h.openTurnId();

    const message = customMsg({
      content:
        '<process_event kind="success" process_id="proc_551c">Process completed successfully</process_event>',
    });

    expect(h.translate(sdkMessage({ type: "message_start", message }))).toEqual(
      [
        {
          type: "item/completed",
          threadId: "",
          providerThreadId: "",
          scope: h.turnScope(turnId),
          item: {
            type: "userMessage",
            id: expect.stringMatching(NON_EMPTY),
            content: [
              {
                type: "text",
                text: '<process_event kind="success" process_id="proc_551c">Process completed successfully</process_event>',
              },
            ],
          },
        },
      ],
    );
    expect(h.translate(sdkMessage({ type: "message_end", message }))).toEqual(
      [],
    );
    expect(h.openTurnId()).toBe(turnId);
  });

  it("joins the text blocks of an array-content Pi custom message", () => {
    const { send } = withTurn();
    expect(
      send(
        sdkMessage({
          type: "message_start",
          message: customMsg({
            content: [
              { type: "text", text: "first" },
              { type: "image", data: "AAAA", mimeType: "image/png" },
              { type: "text", text: "second" },
            ],
          }),
        }),
      ),
    ).toEqual([
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "userMessage",
          content: [{ type: "text", text: "first\nsecond" }],
        }),
      }),
    ]);
  });

  it("drops hidden and idle Pi custom messages without surfacing them as unhandled", () => {
    const h = createHarness();
    const idleMessage = customMsg({ content: "idle context note" });
    expect(
      h.translate(sdkMessage({ type: "message_start", message: idleMessage })),
    ).toEqual([]);
    expect(
      h.translate(sdkMessage({ type: "message_end", message: idleMessage })),
    ).toEqual([]);
    expect(h.openTurnId()).toBe("");

    h.translate(sdkMessage(agentStart()));
    const hiddenMessage = customMsg({ content: "hidden", display: false });
    expect(
      h.translate(
        sdkMessage({ type: "message_start", message: hiddenMessage }),
      ),
    ).toEqual([]);
    expect(
      h.translate(sdkMessage({ type: "message_end", message: hiddenMessage })),
    ).toEqual([]);
  });

  it("agent_end preserves the checkpoint when Pi assistant stop errors fail the turn", () => {
    const { send, turnId, turnScope } = withTurn();

    const quotaMessage =
      '400 {"type":"error","error":{"type":"invalid_request_error","message":"You\'re out of extra usage. Add more at claude.ai/settings/usage and keep going."},"request_id":"req_011CajgGfxCAhmznZJw7t6Br"}';

    const events = send({
      ...errorEnd(quotaMessage, false),
      providerCheckpointId: "pi-failed-entry",
    });

    expect(events).toEqual([
      {
        type: "provider/error",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(turnId),
        message: "Provider error",
        detail: quotaMessage,
        errorInfo: {
          category: "bad-request",
          providerCode: null,
          httpStatusCode: 400,
        },
      },
      {
        type: "turn/completed",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(turnId),
        status: "failed",
        providerCheckpointId: "pi-failed-entry",
      },
    ]);
    expect(events.some((e) => e.type === "item/completed")).toBe(false);
  });

  it("keeps the Pi turn active while the SDK retries an assistant error", () => {
    const { send, turnId, turnScope } = withTurn();
    const retryEvents = send(errorEnd("temporary provider failure", true));
    const completedEvents = send(agentEndWithMessage());

    expect(retryEvents).toEqual([
      expect.objectContaining({
        type: "provider/error",
        detail: "temporary provider failure",
        willRetry: true,
      }),
    ]);
    expect(retryEvents.some((e) => e.type === "turn/completed")).toBe(false);
    expect(completedEvents).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(turnId),
        status: "completed",
      }),
    );
  });

  it("compaction_start emits a compaction item in the open turn", () => {
    const { send, turnId, turnScope } = withTurn();
    expect(
      send({
        type: "compaction_start",
        reason: "threshold",
      } satisfies AgentSessionEvent),
    ).toEqual([
      expect.objectContaining({
        type: "item/started",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(turnId),
        item: {
          type: "contextCompaction",
          id: expect.stringMatching(NON_EMPTY),
        },
      }),
    ]);
  });

  it("compaction_end emits thread/compacted", () => {
    const { send, turnId, turnScope } = withTurn();
    send({
      type: "compaction_start",
      reason: "threshold",
    } satisfies AgentSessionEvent);
    expect(
      send({
        type: "compaction_end",
        reason: "threshold",
        result: undefined,
        aborted: false,
        willRetry: false,
      } satisfies AgentSessionEvent),
    ).toContainEqual(
      expect.objectContaining({
        type: "thread/compacted",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(turnId),
      }),
    );
  });

  it.each([
    {
      label: "failed",
      end: { aborted: false, errorMessage: "Automatic compaction overflowed" },
      detail: "Automatic compaction overflowed",
    },
    {
      label: "aborted",
      end: { aborted: true },
      detail: "Automatic context compaction was interrupted",
    },
  ])("terminates a $label automatic compaction", ({ end, detail }) => {
    const { send, turnId, turnScope } = withTurn();
    send({
      type: "compaction_start",
      reason: "threshold",
    } satisfies AgentSessionEvent);

    const events = send({
      type: "compaction_end",
      reason: "threshold",
      result: undefined,
      willRetry: false,
      ...end,
    } satisfies AgentSessionEvent);

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        scope: turnScope(turnId),
        detail,
      }),
    );
    expect(events.some((e) => e.type === "thread/compacted")).toBe(false);
  });

  function translateManualCompaction(args: {
    aborted: boolean;
    errorMessage?: string;
  }) {
    const h = createHarness();

    const started = h.translate({
      type: "compaction_start",
      reason: "manual",
    } satisfies AgentSessionEvent);

    const turnId = h.openTurnId();

    const completed = h.translate({
      type: "compaction_end",
      reason: "manual",
      result: undefined,
      willRetry: false,
      ...args,
    } satisfies AgentSessionEvent);

    return { completed, started, turnId, turnScope: h.turnScope };
  }

  it("manual compaction owns a complete maintenance turn", () => {
    const { completed, started, turnId, turnScope } = translateManualCompaction(
      {
        aborted: false,
      },
    );

    expect(started.map((e) => e.type)).toEqual([
      "turn/started",
      "item/started",
    ]);
    expect(completed).toEqual([
      expect.objectContaining({
        type: "thread/compacted",
        scope: turnScope(turnId),
      }),
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(turnId),
        status: "completed",
      }),
    ]);
  });

  it.each([
    "Compaction failed: Nothing to compact (session too small)",
    "Compaction failed: Already compacted",
  ])(
    "manual compaction refusal %j completes the turn as a no-op",
    (errorMessage) => {
      const { completed, turnId, turnScope } = translateManualCompaction({
        aborted: false,
        errorMessage,
      });

      expect(completed).toEqual([
        expect.objectContaining({
          type: "provider/warning",
          scope: turnScope(turnId),
          category: "compaction-skipped",
          summary: "Context compaction skipped",
          details: errorMessage,
        }),
        expect.objectContaining({
          type: "turn/completed",
          scope: turnScope(turnId),
          status: "completed",
        }),
      ]);
      expect(completed.some((e) => e.type === "thread/compacted")).toBe(false);
    },
  );

  it.each([
    {
      label: "failed",
      args: {
        aborted: false,
        errorMessage: "Compaction failed: Summarization failed: 500",
      },
      expected: {
        status: "failed",
        error: { message: "Compaction failed: Summarization failed: 500" },
      },
    },
    {
      label: "aborted",
      args: { aborted: true },
      expected: { status: "interrupted" },
    },
  ])(
    "$label manual compaction does not report success",
    ({ args, expected }) => {
      const { completed, turnId, turnScope } = translateManualCompaction(args);
      expect(completed).toEqual([
        expect.objectContaining({
          type: "turn/completed",
          scope: turnScope(turnId),
          ...expected,
        }),
      ]);
    },
  );

  it("compaction_end without a known turn is unhandled", () => {
    const h = createHarness();
    expect(
      h.translate({
        type: "compaction_end",
        reason: "threshold",
        result: undefined,
        aborted: false,
        willRetry: false,
      } satisfies AgentSessionEvent),
    ).toEqual([
      expect.objectContaining({
        type: "provider/unhandled",
        providerId: "pi",
        rawType: "sdk/compaction_end",
        scope: h.threadScope(),
        rawEvent: expect.objectContaining({ method: "sdk/message" }),
      }),
    ]);
  });

  it("compaction_start reuses the last completed turn id without opening a new turn", () => {
    const { openTurnId, send, turnId, turnScope } = withTurn();
    send(agentEndWithMessage());
    expect(
      send({
        type: "compaction_start",
        reason: "threshold",
      } satisfies AgentSessionEvent),
    ).toEqual([
      {
        type: "item/started",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(turnId),
        item: {
          type: "contextCompaction",
          id: expect.stringMatching(NON_EMPTY),
        },
      },
    ]);
    expect(openTurnId()).toBe("");
  });

  it("reuses the streamed assistant item id when the turn ends", () => {
    const { send } = withTurn();
    const deltaEvents = send(loadFixture("message-update-delta.json"));
    const deltaItemId = agentMessageDeltaId(deltaEvents);
    const completedEvents = send(agentEndWithMessage());

    expect(deltaItemId).toMatch(NON_EMPTY);
    expect(deltaEvents.map((e) => e.type)).toEqual([
      "item/started",
      "item/agentMessage/delta",
    ]);
    expect(completedEvents).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "agentMessage",
          id: deltaItemId,
        }),
      }),
    );
  });

  it("assigns a new assistant id after a tool call interrupts streaming", () => {
    const { send } = withTurn();

    const preItemId = agentMessageDeltaId(
      send(loadFixture("message-update-delta.json")),
    );

    send(toolStart("tool-bash-1", "bash", { command: "ls" }));

    const postItemId = agentMessageDeltaId(
      send(loadFixture("message-update-delta.json")),
    );

    const completed = send(agentEndWithMessage()).find(
      (e) => e.type === "item/completed" && e.item.type === "agentMessage",
    );

    expect(preItemId).toMatch(NON_EMPTY);
    expect(postItemId).toMatch(NON_EMPTY);
    expect(preItemId).not.toBe(postItemId);
    expect(completed).toBeDefined();

    if (
      completed?.type === "item/completed" &&
      completed.item.type === "agentMessage"
    ) {
      expect(completed.item.id).toBe(postItemId);
    }
  });

  it("streams and finalizes Pi thinking with a stable reasoning id", () => {
    const { send } = withTurn();

    const deltaEvents = send({
      type: "message_update",
      assistantMessageEvent: {
        type: "thinking_delta",
        contentIndex: 0,
        delta: "Thinking through the edit.",
      },
    } as AgentSessionEvent);

    const reasoningDelta = deltaEvents.find(
      (e): e is Extract<ThreadEvent, { type: "item/reasoning/textDelta" }> =>
        e.type === "item/reasoning/textDelta",
    );

    const completedEvents = send({
      type: "message_update",
      assistantMessageEvent: {
        type: "thinking_end",
        contentIndex: 0,
        content: "Thinking through the edit.",
      },
    } as AgentSessionEvent);

    expect(reasoningDelta?.itemId).toMatch(NON_EMPTY);
    expect(completedEvents).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "reasoning",
          id: reasoningDelta?.itemId,
          content: ["Thinking through the edit."],
        }),
      }),
    );
  });

  it("surfaces Pi thinking without contentIndex as provider/unhandled", () => {
    const { send, turnId, turnScope } = withTurn();
    expect(
      send({
        type: "message_update",
        assistantMessageEvent: {
          type: "thinking_delta",
          delta: "Thinking without a scope.",
        },
      } as AgentSessionEvent),
    ).toEqual([
      expect.objectContaining({
        type: "provider/unhandled",
        providerId: "pi",
        rawType: "sdk/message_update:thinking_delta",
        scope: turnScope(turnId),
      }),
    ]);
  });

  it("tool_execution_start emits item/started with an assembler-minted id", () => {
    const { assembler, send } = withTurn();
    const events = send(loadFixture("tool-execution-start-bash.json"));
    expect(events).toEqual([
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          type: "commandExecution",
          id: expect.stringMatching(NON_EMPTY),
          status: "pending",
        }),
      }),
    ]);

    const startedId = itemStartedOf(events[0])?.id ?? "";
    expect(assembler.getProviderItemId(THREAD_ID, startedId)).toBe(
      "tc_01a2b3c4d5e6f7g8h9i0j1k2",
    );
  });

  it("keeps the call's own cwd over the session's", () => {
    const { send } = withTurn();
    expect(
      send(loadFixture("tool-execution-start-bash.json"), {
        threadId: THREAD_ID,
        cwd: "/work/tree",
      })[0],
    ).toMatchObject({
      type: "item/started",
      item: { type: "commandExecution", cwd: "/Users/developer/project" },
    });
  });

  it("never fabricates a command item without a cwd, on start or on a close without start", () => {
    const { send } = withTurn();
    expect(
      send(
        sdkMessage(toolStart("tool-bash-nocwd", "bash", { command: "ls" })),
      )[0],
    ).toMatchObject({ type: "item/started", item: { type: "toolCall" } });

    const closed = send(
      sdkMessage(
        toolEnd("tool-bash-unseen", "bash", false, {
          content: [{ type: "text", text: "done" }],
        }),
      ),
    );

    expect(
      closed.some(
        (e) => e.type === "item/started" || e.type === "item/completed",
      ),
    ).toBe(true);
    expect(JSON.stringify(closed)).not.toContain('"cwd":""');
    expect(
      closed.every((e) => !("item" in e) || e.item.type !== "commandExecution"),
    ).toBe(true);
  });

  it("maps parent_tool_use_id on nested sdk/message events to the parent's minted id", () => {
    const { send } = withTurn();

    const started = send({
      jsonrpc: "2.0",
      method: "sdk/message",
      params: {
        threadId: "pi-thread-1",
        parent_tool_use_id: "agent-parent-1",
        message: toolStart("tool-bash-1", "bash", {
          command: "ls",
          cwd: "/repo",
        }),
      },
    }).find(
      (e) => e.type === "item/started" && e.item.type === "commandExecution",
    );

    if (started?.type !== "item/started") {
      throw new Error("expected a commandExecution item/started");
    }

    expect(started.item.parentToolCallId).toBeDefined();
    expect(started.item.parentToolCallId).not.toBe("agent-parent-1");
    expect(send(toolStart("agent-parent-1", "spawn_agent", {}))).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({ id: started.item.parentToolCallId }),
      }),
    );
  });

  it("falls back to a generic tool call when bash args are malformed", () => {
    const { send } = withTurn();
    expect(
      send(toolStart("tool-bash-1", "bash", { command: 42 })),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          type: "toolCall",
          tool: "bash",
          status: "pending",
        }),
      }),
    );
  });

  it("surfaces malformed handled sdk envelopes as provider/unhandled and drops agent_settled", () => {
    const h = createHarness();
    expect(h.translate(sdkMessage({ type: "agent_end" }))).toEqual([
      expect.objectContaining({
        type: "provider/unhandled",
        providerId: "pi",
        rawType: "sdk/agent_end",
        scope: h.threadScope(),
        rawEvent: expect.objectContaining({ method: "sdk/message" }),
      }),
    ]);
    expect(h.translate(sdkMessage({ type: "agent_settled" }))).toEqual([]);
  });

  it("scopes unknown sdk envelopes to the active turn and keeps late ones thread scoped", () => {
    const { send, turnId, turnScope, threadScope } = withTurn();
    expect(send(sdkMessage({ type: "future_event", value: true }))).toEqual([
      expect.objectContaining({
        type: "provider/unhandled",
        providerId: "pi",
        scope: turnScope(turnId),
        rawEvent: expect.objectContaining({ method: "sdk/message" }),
      }),
    ]);
    send(agentEndWithMessage());
    expect(send(sdkMessage({ type: "future_event", value: true }))).toEqual([
      expect.objectContaining({
        type: "provider/unhandled",
        providerId: "pi",
        scope: threadScope(),
        rawEvent: expect.objectContaining({ method: "sdk/message" }),
      }),
    ]);
  });

  it("tool_execution_start with edit args emits fileChange with diff", () => {
    const { send } = withTurn();
    expect(
      send(
        toolStart("tool-edit-1", "edit", {
          path: "src/app.ts",
          oldText: "const enabled = false;\n",
          newText: "const enabled = true;\n",
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          type: "fileChange",
          status: "pending",
          changes: [
            expect.objectContaining({
              path: "src/app.ts",
              diff: expect.stringContaining("const enabled = true;"),
            }),
          ],
        }),
      }),
    );
  });

  it("tool_execution_start with edit batch args marks the change as an update", () => {
    const { send } = withTurn();

    const started = send(
      toolStart("tool-edit-batch", "edit", {
        path: "src/app.ts",
        edits: [
          { oldText: "before", newText: "after" },
          { oldText: "second before", newText: "second after" },
        ],
      }),
    ).find(
      (e): e is Extract<ThreadEvent, { type: "item/started" }> =>
        e.type === "item/started",
    );

    expect(started?.item).toMatchObject({
      type: "fileChange",
      status: "pending",
    });

    if (!started || started.item.type !== "fileChange") return;
    expect(started.item.changes[0]).toMatchObject({
      path: "src/app.ts",
      kind: "update",
    });
    expect(started.item.changes).toHaveLength(2);
    expect(started.item.changes[0]?.diff).toContain("+after");
    expect(started.item.changes[0]?.diff).toContain("-before");
    expect(started.item.changes[1]?.diff).toContain("+second after");
    expect(started.item.changes[1]?.diff).toContain("-second before");
  });

  it("falls back to an update without a diff for unrecognized edit batches", () => {
    const { send } = withTurn();

    const started = send(
      toolStart("tool-edit-unknown-batch", "edit", {
        path: "src/app.ts",
        edits: [{ old: "before", replacement: "after" }],
      }),
    ).find(
      (e): e is Extract<ThreadEvent, { type: "item/started" }> =>
        e.type === "item/started",
    );

    expect(started?.item).toMatchObject({
      type: "fileChange",
      status: "pending",
      changes: [{ path: "src/app.ts", kind: "update" }],
    });

    if (!started || started.item.type !== "fileChange") return;
    expect(started.item.changes[0]?.diff).toBeUndefined();
  });

  it("tool_execution_start with content-only write args marks the change as an add", () => {
    const { send } = withTurn();

    const started = send(
      toolStart("tool-write-1", "write", {
        path: "src/app.ts",
        content: "console.log('updated');\n",
      }),
    ).find(
      (e): e is Extract<ThreadEvent, { type: "item/started" }> =>
        e.type === "item/started",
    );

    expect(started?.item).toMatchObject({
      type: "fileChange",
      status: "pending",
      changes: [{ path: "src/app.ts", kind: "add" }],
    });

    if (!started || started.item.type !== "fileChange") return;
    expect(started.item.changes[0]?.diff).toContain("+++ b/src/app.ts");
  });

  it("tool_execution_start with read args preserves structured tool arguments", () => {
    const { send } = withTurn();
    expect(
      send(
        toolStart("tool-read-1", "read", {
          path: "src/app.ts",
          offset: 1,
          limit: 20,
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          type: "toolCall",
          tool: "read",
          status: "pending",
          arguments: expect.objectContaining({
            path: "src/app.ts",
            offset: 1,
            limit: 20,
          }),
        }),
      }),
    );
  });

  it("tool_execution_end emits item/completed under the started item's id", () => {
    const { send } = withTurn();

    const startedId =
      itemStartedOf(send(loadFixture("tool-execution-start-bash.json"))[0])
        ?.id ?? "";

    expect(send(loadFixture("tool-execution-end-bash.json"))).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "commandExecution",
          id: startedId,
          status: "completed",
        }),
      }),
    );
  });

  it("tool_execution_end marks bash failures", () => {
    const { send } = withTurn();
    send(
      toolStart("tool-bash-1", "bash", { command: "npm test", cwd: "/repo" }),
    );
    expect(
      send(toolEnd("tool-bash-1", "bash", true, "tests failed")),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "commandExecution",
          command: "npm test",
          cwd: "/repo",
          aggregatedOutput: "tests failed",
          exitCode: 1,
          status: "failed",
        }),
      }),
    );
  });

  it("recovers non-bash tool results from the started item", () => {
    const { send } = withTurn();
    send(
      toolStart("tool-read-1", "read", {
        path: "src/app.ts",
        offset: 1,
        limit: 20,
      }),
    );
    expect(
      send(toolEnd("tool-read-1", "read", false, "file contents")),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "toolCall",
          tool: "read",
          status: "completed",
          result: "file contents",
          arguments: expect.objectContaining({
            path: "src/app.ts",
            offset: 1,
            limit: 20,
          }),
        }),
      }),
    );
  });

  it("maps bash tool execution updates to command output deltas", () => {
    const { send } = withTurn();

    const startedId =
      itemStartedOf(
        send(
          toolStart("tool-bash-1", "bash", {
            command: "printf 'FIRST\\nSECOND\\n'",
            cwd: "/repo",
          }),
        )[0],
      )?.id ?? "";

    expect(
      send(bashUpdate("pi-thread-1", "tool-bash-1", "FIRST\n")),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/commandExecution/outputDelta",
        itemId: startedId,
        delta: "FIRST\n",
      }),
    );
    expect(
      send(bashUpdate("pi-thread-1", "tool-bash-1", "FIRST\nSECOND\n")),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/commandExecution/outputDelta",
        itemId: startedId,
        delta: "SECOND\n",
      }),
    );
  });

  it("emits the full bash delta when Pi resets cumulative output", () => {
    const { send } = withTurn();
    send(
      toolStart("tool-bash-1", "bash", {
        command: "printf 'FIRST\\nSECOND\\n'",
        cwd: "/repo",
      }),
    );
    send(bashUpdate("pi-thread-1", "tool-bash-1", "FIRST\nSECOND\n"));
    expect(
      send(bashUpdate("pi-thread-1", "tool-bash-1", "RESET\n")),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/commandExecution/outputDelta",
        delta: "RESET\n",
        reset: true,
      }),
    );
  });

  it("clears bash output snapshots when a turn completes", () => {
    const { send } = withTurn();
    send(
      toolStart("tool-bash-1", "bash", {
        command: "printf 'FIRST\\n'",
        cwd: "/repo",
      }),
    );
    send(bashUpdate(THREAD_ID, "tool-bash-1", "FIRST\n"));
    send(agentEndWithMessage());

    send(agentStart());
    send(
      toolStart("tool-bash-1", "bash", {
        command: "printf 'FIRST\\nSECOND\\n'",
        cwd: "/repo",
      }),
    );
    expect(
      send(bashUpdate(THREAD_ID, "tool-bash-1", "FIRST\nSECOND\n")),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/commandExecution/outputDelta",
        delta: "FIRST\nSECOND\n",
      }),
    );
  });

  it.each(["", "(no output)"])(
    "skips empty or placeholder bash updates %j",
    (text) => {
      const { send } = withTurn();
      expect(send(bashUpdate("pi-thread-1", "tool-bash-1", text))).toEqual([]);
    },
  );

  it("keeps non-bash tool execution updates as shared tool progress and falls back when empty", () => {
    const update = (content: unknown[]) =>
      sdkMessage({
        type: "tool_execution_update",
        toolCallId: "tool-read-1",
        toolName: "read",
        partialResult: { content },
      });

    expect(
      withTurn().send(update([{ type: "text", text: "partial output" }])),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/toolCall/progress",
        message: "partial output",
      }),
    );
    expect(withTurn().send(update([]))).toContainEqual(
      expect.objectContaining({
        type: "item/toolCall/progress",
        message: "read progress update",
      }),
    );
  });

  it("strips Pi no-output placeholders from bash completions", () => {
    const { send } = withTurn();
    send(toolStart("tool-bash-1", "bash", { command: "true", cwd: "/repo" }));

    const completedEvent = send(
      toolEnd("tool-bash-1", "bash", false, {
        content: [{ type: "text", text: "(no output)" }],
      }),
    ).find(
      (e): e is Extract<ThreadEvent, { type: "item/completed" }> =>
        e.type === "item/completed",
    );

    expect(completedEvent?.item).toMatchObject({
      type: "commandExecution",
      command: "true",
      cwd: "/repo",
      status: "completed",
      exitCode: 0,
    });

    if (completedEvent?.item.type !== "commandExecution") {
      throw new Error("Expected commandExecution completion");
    }

    expect(completedEvent.item.aggregatedOutput).toBeUndefined();
  });

  it("surfaces tool events without an active turn as provider/unhandled and ignores auto retry", () => {
    const h = createHarness();
    expect(
      h.translate(
        sdkMessage(toolStart("tool-bash-1", "bash", { command: "npm test" })),
      ),
    ).toEqual([
      expect.objectContaining({
        type: "provider/unhandled",
        providerId: "pi",
        rawType: "sdk/tool_execution_start",
        scope: h.threadScope(),
        rawEvent: expect.objectContaining({ method: "sdk/message" }),
      }),
    ]);
    expect(h.openTurnId()).toBe("");
    expect(
      h.translate(
        sdkMessage({
          type: "auto_retry_start",
          attempt: 1,
          maxAttempts: 2,
          delayMs: 2000,
        }),
      ),
    ).toEqual([]);
  });

  it.each([
    [{}, {}],
    [{ cacheRead: 0 }, { cacheReadInputTokens: 0 }],
    [{ cacheWrite: 0 }, { cacheWriteInputTokens: 0 }],
    [{ cacheRead: 31 }, { cacheReadInputTokens: 31 }],
    [{ cacheWrite: 9 }, { cacheWriteInputTokens: 9 }],
  ])(
    "preserves independently omitted Pi cache counts %j",
    (counts, expected) => {
      const { send } = withTurn();

      const event = send({
        type: "agent_end",
        messages: [
          {
            role: "assistant",
            content: [],
            usage: { input: 80, output: 20, ...counts },
          },
        ],
      }).find((e) => e.type === "thread/tokenUsage/updated");

      expect(event).toBeDefined();
      expect(event?.tokenUsage.last).toMatchObject(expected);
      expect(
        Object.keys(event?.tokenUsage.last ?? {})
          .filter(
            (k) =>
              k === "cacheReadInputTokens" || k === "cacheWriteInputTokens",
          )
          .sort(),
      ).toEqual(Object.keys(expected).sort());
    },
  );

  it("reports the prompt cache TTL of the latest cache write across turns", () => {
    const h = createHarness();

    const turns: [Record<string, unknown>, number | undefined][] = [
      [{ cacheWrite: 9 }, undefined],
      [{ cacheWrite: 9, cacheWrite1h: 9 }, 3_600_000],
      [{ cacheWrite: 0, cacheWrite1h: 0 }, 3_600_000],
      [{ cacheWrite: 9, cacheWrite1h: 0 }, 300_000],
      [{ cacheWrite: 9, cacheWrite1h: "invalid" }, 300_000],
    ];

    const reported = turns.map(([cache]) => {
      h.translate(agentStart());

      const event = h
        .translate({
          type: "agent_end",
          messages: [
            {
              role: "assistant",
              content: [],
              usage: { input: 80, output: 20, ...cache },
            },
          ],
        })
        .find((e) => e.type === "thread/tokenUsage/updated");

      expect(event?.tokenUsage.last.inputTokens).toBe(80);

      return event?.tokenUsage.promptCacheTtlMs;
    });

    expect(reported).toEqual(turns.map(([, ttl]) => ttl));
  });

  it.each(["cacheRead", "cacheWrite"])(
    "invalid %s cannot discard Pi completion or valid usage",
    (field) => {
      for (const invalid of [-1, null, "invalid", Infinity, NaN]) {
        const { openTurnId, send } = withTurn();

        const events = send({
          type: "agent_end",
          providerCheckpointId: "checkpoint-cache",
          messages: [
            {
              role: "assistant",
              content: [{ type: "text", text: "Finished" }],
              usage: {
                input: 80,
                output: 20,
                cacheRead: 31,
                cacheWrite: 9,
                [field]: invalid,
              },
            },
          ],
        });

        expect(events).toContainEqual(
          expect.objectContaining({
            type: "item/completed",
            item: expect.objectContaining({ text: "Finished" }),
          }),
        );
        expect(events).toContainEqual(
          expect.objectContaining({
            type: "turn/completed",
            providerCheckpointId: "checkpoint-cache",
          }),
        );
        expect(openTurnId()).toBe("");

        const event = events.find(
          (e) => e.type === "thread/tokenUsage/updated",
        );

        const validCounts =
          field === "cacheRead"
            ? { cacheWriteInputTokens: 9 }
            : { cacheReadInputTokens: 31 };

        expect(event?.tokenUsage.last).toEqual({
          totalTokens: field === "cacheRead" ? 109 : 131,
          inputTokens: 80,
          outputTokens: 20,
          cachedInputTokens: field === "cacheRead" ? 9 : 31,
          reasoningOutputTokens: 0,
          ...validCounts,
        });
      }
    },
  );

  it("invalid cache counts in earlier messages cannot discard Pi error settlement", () => {
    const { openTurnId, send } = withTurn();

    const events = send({
      type: "agent_end",
      messages: [
        { role: "assistant", content: [], usage: { cacheRead: -1 } },
        {
          role: "assistant",
          content: [],
          stopReason: "error",
          errorMessage: "Provider failed",
          usage: { cacheWrite: -1 },
        },
      ],
    });

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        detail: "Provider failed",
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({ type: "turn/completed", status: "failed" }),
    );
    expect(openTurnId()).toBe("");
  });

  it("accumulates Pi token usage across turns", () => {
    const { send } = withTurn({ resolveModelContextWindow: () => 123_456 });
    const firstTurnEvents = send(agentEndWithMessage());
    send(agentStart());
    const secondTurnEvents = send(agentEndWithMessage());

    const usageOf = (events: ThreadEvent[]) =>
      events.find(
        (e): e is Extract<ThreadEvent, { type: "thread/tokenUsage/updated" }> =>
          e.type === "thread/tokenUsage/updated",
      );

    const firstTokenUsage = usageOf(firstTurnEvents);
    const secondTokenUsage = usageOf(secondTurnEvents);

    expect(firstTokenUsage?.tokenUsage.last).toMatchObject({
      totalTokens: 7736,
      inputTokens: 4200,
      cachedInputTokens: 3380,
      cacheReadInputTokens: 3100,
      cacheWriteInputTokens: 280,
      outputTokens: 156,
    });
    expect(firstTokenUsage?.tokenUsage.modelContextWindow).toBe(123_456);
    expect(secondTokenUsage?.tokenUsage.total).toMatchObject({
      totalTokens: 15472,
      inputTokens: 8400,
      cachedInputTokens: 6760,
      cacheReadInputTokens: 6200,
      cacheWriteInputTokens: 560,
      outputTokens: 312,
    });
    expect(secondTokenUsage?.tokenUsage.last).toEqual(
      firstTokenUsage?.tokenUsage.last,
    );
    expect(secondTokenUsage?.tokenUsage.modelContextWindow).toBe(123_456);
  });

  it("maps bridge context-window usage updates into the meter event", () => {
    const { send, turnId, turnScope } = withTurn();
    send(agentEndWithMessage());

    expect(
      send({
        jsonrpc: "2.0",
        method: "thread/contextWindowUsage/updated",
        params: {
          threadId: THREAD_ID,
          contextWindowUsage: {
            usedTokens: 54321,
            modelContextWindow: 123456,
            estimated: true,
          },
        },
      }),
    ).toContainEqual(
      expect.objectContaining({
        type: "thread/contextWindowUsage/updated",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(turnId),
        contextWindowUsage: {
          usedTokens: 54321,
          modelContextWindow: 123456,
          estimated: true,
        },
      }),
    );
  });

  it("clears stale tool state when a turn ends without tool results", () => {
    const { send } = withTurn();
    send(
      toolStart("tool-bash-1", "bash", { command: "npm test", cwd: "/repo" }),
    );
    send(agentEndWithMessage());
    send(agentStart());

    expect(
      send(toolEnd("tool-bash-1", "bash", false, "late output")),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "toolCall",
          tool: "bash",
          result: "late output",
        }),
      }),
    );
  });

  it("prompt-settled settles only a turn owed to accepted input", () => {
    const h = createHarness();

    const settled = {
      jsonrpc: "2.0",
      method: "pi/prompt/settled",
      params: { threadId: THREAD_ID, status: "completed" as const },
    };

    expect(h.translate(settled)).toEqual([]);
    h.assembler.assemble({
      threadId: THREAD_ID,
      deltas: [
        {
          kind: "input.accepted",
          clientRequestId: "creq_abcdefghjk" as never,
        },
      ],
    });
    expect(h.translate(settled).map((e) => e.type)).toEqual([
      "turn/started",
      "turn/input/accepted",
      "turn/completed",
    ]);
    expect(h.openTurnId()).toBe("");
  });

  it.each(["aborted", "error"])(
    "structured %s without errorMessage cannot complete successfully",
    (stopReason) => {
      const { send } = withTurn();

      const events = send(
        sdkMessage({
          type: "agent_end",
          messages: [
            { role: "assistant", stopReason, content: [] },
            { role: "toolResult", content: [] },
          ],
        }),
      );

      expect(events).toContainEqual(
        expect.objectContaining({ type: "turn/completed", status: "failed" }),
      );
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "provider/error",
          detail: expect.any(String),
        }),
      );
      expect(
        events.some(
          (e) => e.type === "turn/completed" && e.status === "completed",
        ),
      ).toBe(false);
    },
  );

  it("defers finality across native recovery and does not double-count text or usage at settlement", () => {
    const translator = createPiDeltaTranslator({
      resolveModelContextWindow: builtinCatalogResolver,
    });

    const initial = translator.translate(
      sdkMessage({
        type: "agent_end",
        deferSettlement: true,
        messages: [
          {
            role: "assistant",
            stopReason: "length",
            content: [{ type: "text", text: "partial" }],
            usage: { input: 2, output: 3 },
          },
        ],
      }),
    );

    expect(initial.some((d) => d.kind === "turn.boundary")).toBe(false);
    expect(initial.filter((d) => d.kind === "usage")).toHaveLength(1);

    const settled = translator.translate(
      sdkMessage({
        type: "agent_end",
        settlementOnly: true,
        providerCheckpointId: "settled-checkpoint",
        messages: [
          {
            role: "assistant",
            stopReason: "stop",
            content: [{ type: "text", text: "partial" }],
            usage: { input: 2, output: 3 },
          },
        ],
      }),
    );

    expect(settled).toEqual([
      expect.objectContaining({
        kind: "turn.boundary",
        status: "completed",
        providerCheckpointId: "settled-checkpoint",
      }),
    ]);
  });

  it("reports a failed run that queued work superseded without ending the turn", () => {
    const translator = createPiDeltaTranslator({
      resolveModelContextWindow: builtinCatalogResolver,
    });

    expect(
      translator.translate(
        sdkMessage({
          type: "agent_end",
          deferSettlement: true,
          messages: [
            {
              role: "assistant",
              stopReason: "error",
              errorMessage: "original prompt failed",
              content: [],
              usage: { input: 0, output: 0 },
            },
          ],
        }),
      ),
    ).toEqual([]);
    expect(
      translator.translate(
        sdkMessage({
          type: "agent_end",
          deferSettlement: true,
          settlementSuperseded: true,
          settlementError: "original prompt failed",
          messages: [],
        }),
      ),
    ).toEqual([
      {
        kind: "provider.error",
        message: "Provider error",
        detail: "original prompt failed",
        errorInfo: {
          category: "unknown",
          providerCode: null,
          httpStatusCode: null,
        },
      },
    ]);
  });

  it("does not repeat a recovery failure that compaction already reported", () => {
    const translator = createPiDeltaTranslator({
      resolveModelContextWindow: builtinCatalogResolver,
    });

    const compaction = translator.translate(
      sdkMessage({
        type: "compaction_end",
        reason: "overflow",
        aborted: false,
        willRetry: false,
        errorMessage: "overflow recovery exhausted",
      }),
    );

    expect(compaction.filter((d) => d.kind === "provider.error")).toEqual([
      expect.objectContaining({ detail: "overflow recovery exhausted" }),
    ]);
    expect(
      translator.translate(
        sdkMessage({
          type: "agent_end",
          settlementOnly: true,
          settlementError: "overflow recovery exhausted",
          settlementErrorReported: true,
          providerCheckpointId: "settled-checkpoint",
          messages: [],
        }),
      ),
    ).toEqual([
      {
        kind: "turn.boundary",
        status: "failed",
        providerCheckpointId: "settled-checkpoint",
      },
    ]);
  });

  it.each([true, "false", null, 0])(
    "reports explicit or malformed settlement abort %s as failed",
    (aborted) => {
      const translator = createPiDeltaTranslator({
        resolveModelContextWindow: builtinCatalogResolver,
      });

      const deltas = translator.translate(
        sdkMessage({ type: "agent_end", aborted, messages: [] }),
      );

      expect(deltas).toContainEqual(
        expect.objectContaining({ kind: "turn.boundary", status: "failed" }),
      );
      expect(
        deltas.some(
          (d) => d.kind === "turn.boundary" && d.status === "completed",
        ),
      ).toBe(false);
    },
  );

  it("session error envelopes settle the open turn as failed", () => {
    const { send, turnId, turnScope } = withTurn();
    expect(
      send({
        jsonrpc: "2.0",
        method: "error",
        params: { threadId: THREAD_ID, message: "pi exploded" },
      }),
    ).toEqual([
      expect.objectContaining({
        type: "provider/error",
        scope: turnScope(turnId),
        message: "Provider error",
        detail: "pi exploded",
      }),
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(turnId),
        status: "failed",
      }),
    ]);
  });
});
