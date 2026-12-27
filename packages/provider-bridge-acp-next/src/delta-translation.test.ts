import path from "node:path";
import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import { threadScope, turnScope, type ThreadEvent } from "@omnyo/domain";
import type { ProviderRuntimeEvent } from "@omnyo/provider-bridge-protocol/bridge-kit";
import { createDeltaTranslationTestHarness } from "@omnyo/provider-bridge-protocol/testing";
import { ACP_TOOL_PAYLOAD_MAX_CHARS } from "./acp/tool-classification.js";
import type { AcpToolCallUpdateEvent } from "./wire.js";
import {
  ACP_COMPACTION_COMPLETED_METHOD,
  ACP_COMPACTION_STARTED_METHOD,
  ACP_FS_WRITE_METHOD,
  ACP_TURN_COMPLETED_METHOD,
  ACP_TURN_STARTED_METHOD,
  ACP_UPDATE_METHOD,
  ACP_WARNING_METHOD,
} from "./bridge-protocol.js";
import { createAcpDeltaTranslator } from "./delta-translation.js";
import { resolveAcpDialect } from "./dialect.js";

const THREAD_ID = "t-acp-translation";

const NON_EMPTY = /^.+$/u;

const SESSION_CWD = "/workspace";

function createHarness(
  options: { cwd?: string; dialectId?: string; now?: () => number } = {},
) {
  const translator = createAcpDeltaTranslator({
    cwd: options.cwd ?? SESSION_CWD,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.dialectId
      ? {
          dialect: resolveAcpDialect({
            dialectId: options.dialectId,
            command:
              options.dialectId === "grok" ? "/usr/local/bin/grok" : "node",
          }),
        }
      : {}),
  });

  const base = createDeltaTranslationTestHarness<ProviderRuntimeEvent>({
    providerId: "acp",
    threadId: THREAD_ID,
    translate: (event) =>
      translator.translateAcpEvent(event, { threadId: THREAD_ID }),
  });

  const assembler = base.createAssembler();

  return {
    assembler,
    translator,
    translate: (event: ProviderRuntimeEvent): ThreadEvent[] =>
      assembler.assemble({
        threadId: THREAD_ID,
        deltas: translator.translateAcpEvent(event, { threadId: THREAD_ID }),
      }),
    openTurnId: () => assembler.getOpenTurnId(THREAD_ID) ?? "",
  };
}

function startedHarness(options: { cwd?: string; dialectId?: string } = {}) {
  const h = createHarness(options);
  h.translate(turnStartedEvent());

  return h;
}

const rpc = (
  method: string,
  params: Record<string, unknown>,
): ProviderRuntimeEvent =>
  ({ jsonrpc: "2.0", method, params }) as ProviderRuntimeEvent;

const turnStartedEvent = () =>
  rpc(ACP_TURN_STARTED_METHOD, { threadId: THREAD_ID });

const turnCompletedEvent = (stopReason: string) =>
  rpc(ACP_TURN_COMPLETED_METHOD, { threadId: THREAD_ID, stopReason });

const updateEvent = (update: Record<string, unknown>) =>
  rpc(ACP_UPDATE_METHOD, { threadId: THREAD_ID, update });

const fsWriteEvent = (
  filePath: string,
  options: { kind?: "add" | "update"; oldText?: string; content?: string } = {},
) =>
  rpc(ACP_FS_WRITE_METHOD, {
    threadId: THREAD_ID,
    path: filePath,
    kind: options.kind ?? "add",
    ...(options.oldText === undefined ? {} : { oldText: options.oldText }),
    content: options.content ?? "hello\n",
  });

const completedItems = (events: ThreadEvent[]) =>
  events.flatMap((e) => (e.type === "item/completed" ? [e.item] : []));

const startedIdOf = (events: ThreadEvent[]) => {
  const found = events.find((e) => e.type === "item/started");

  return found?.type === "item/started" ? found.item.id : "";
};

describe("acp delta translation (bridge-shared invariants)", () => {
  it("does not synthesize a turn for updates that arrive after turn completion", () => {
    const h = startedHarness();
    h.translate(turnCompletedEvent("end_turn"));

    const lateChunk = h.translate(
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "late text" },
      }),
    );

    const lateToolCall = h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "late-call",
        kind: "execute",
        status: "in_progress",
        rawInput: { command: "ls" },
      }),
    );

    for (const events of [lateChunk, lateToolCall]) {
      expect(events.length).toBeGreaterThan(0);
      expect(events.every((e) => e.type === "provider/unhandled")).toBe(true);
    }

    expect(h.openTurnId()).toBe("");
  });

  it("settles both items when a terminal tool_call_update changes the item type", () => {
    const h = startedHarness();

    const startedEvents = h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-1",
        title: "Read file",
        kind: "read",
        status: "in_progress",
      }),
    );

    expect(startedEvents).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          type: "toolCall",
          id: expect.stringMatching(NON_EMPTY),
        }),
      }),
    );

    const startedItemId = startedIdOf(startedEvents);

    const settled = completedItems(
      h.translate(
        updateEvent({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-1",
          status: "completed",
          content: [
            { type: "diff", path: "/tmp/a.ts", oldText: "old", newText: "new" },
          ],
        }),
      ),
    );

    expect(settled.map((item) => item.type).sort()).toEqual([
      "fileChange",
      "toolCall",
    ]);

    for (const item of settled) {
      expect(item.id).toBe(startedItemId);
    }

    const endEvents = h.translate(turnCompletedEvent("end_turn"));
    expect(completedItems(endEvents)).toEqual([]);
    expect(endEvents).toContainEqual(
      expect.objectContaining({ type: "turn/completed", status: "completed" }),
    );
  });

  it("settles the refreshed item at turn end when a non-terminal update changed the item type", () => {
    const h = startedHarness();

    const started = h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-2",
        title: "Edit file",
        kind: "read",
        status: "in_progress",
      }),
    );

    const startedItemId = startedIdOf(started);

    const refreshed = h.translate(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "call-2",
        status: "in_progress",
        content: [
          { type: "diff", path: "/tmp/b.ts", oldText: "x", newText: "y" },
        ],
      }),
    );

    expect(refreshed).toEqual([
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          id: startedItemId,
          type: "fileChange",
        }),
      }),
    ]);

    expect(
      completedItems(h.translate(turnCompletedEvent("end_turn"))).map(
        (i) => i.type,
      ),
    ).toEqual(["fileChange"]);
  });

  it("keeps unmatched fs writes standalone with distinct item ids", () => {
    const h = startedHarness();

    const first = completedItems(
      h.translate(fsWriteEvent("/tmp/file.ts")),
    ).find((i) => i.type === "fileChange");

    const second = completedItems(
      h.translate(fsWriteEvent("/tmp/file.ts")),
    ).find((i) => i.type === "fileChange");

    if (!first || !second) {
      throw new Error("Expected acp/fs/write to complete fileChange items");
    }

    expect(first.id).toMatch(NON_EMPTY);
    expect(second.id).toMatch(NON_EMPTY);
    expect(first.id).not.toBe(second.id);
  });

  it("keeps an fs write standalone when its native file-change match is ambiguous", () => {
    const h = startedHarness();

    for (const toolCallId of ["edit-a", "edit-b"]) {
      h.translate(
        updateEvent({
          sessionUpdate: "tool_call",
          toolCallId,
          kind: "edit",
          status: "pending",
          rawInput: {},
        }),
      );
    }

    expect(
      completedItems(h.translate(fsWriteEvent("/tmp/file.ts")))[0],
    ).toMatchObject({
      type: "fileChange",
      changes: [{ path: "/tmp/file.ts", kind: "add" }],
    });
  });

  it("accumulates repeated client writes and reapplies them after provider updates", () => {
    const h = startedHarness();
    h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "omp-repeated-write",
        title: "edit",
        kind: "edit",
        status: "pending",
        rawInput: {},
      }),
    );

    expect(
      h.translate(
        fsWriteEvent("/workspace/poem.md", {
          kind: "update",
          oldText: "original\n",
          content: "middle\n",
        }),
      ),
    ).toEqual([]);

    h.translate(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "omp-repeated-write",
        status: "in_progress",
        locations: [{ path: "/workspace/poem.md" }],
        content: [
          {
            type: "diff",
            path: "/workspace/poem.md",
            oldText: "provider-old\n",
            newText: "provider-stale\n",
          },
        ],
      }),
    );

    expect(
      h.translate(
        fsWriteEvent("/workspace/poem.md", {
          kind: "update",
          oldText: "middle\n",
          content: "latest\n",
        }),
      ),
    ).toEqual([]);

    const [completed] = completedItems(
      h.translate(
        updateEvent({
          sessionUpdate: "tool_call_update",
          toolCallId: "omp-repeated-write",
          title: "poem.md",
          status: "completed",
          content: [
            {
              type: "content",
              content: { type: "text", text: "Edited file successfully." },
            },
          ],
        }),
      ),
    );

    expect(completed).toMatchObject({
      type: "fileChange",
      changes: [{ path: "/workspace/poem.md", kind: "update" }],
    });

    const change =
      completed?.type === "fileChange" ? completed.changes[0] : undefined;

    expect(change?.diff).toContain("-original");
    expect(change?.diff).toContain("+latest");
    expect(change?.diff).not.toContain("middle");
    expect(change?.diff).not.toContain("provider-stale");
  });
});

describe("acp delta translation (moved from the legacy adapter suite)", () => {
  it("completes streamed items before ending a compaction turn", () => {
    const h = createHarness();
    h.translate(rpc(ACP_COMPACTION_STARTED_METHOD, { threadId: THREAD_ID }));
    h.translate(
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Compacted successfully" },
      }),
    );

    const events = h.translate(
      rpc(ACP_COMPACTION_COMPLETED_METHOD, {
        threadId: THREAD_ID,
        status: "completed",
      }),
    );

    expect(events.map((e) => e.type)).toEqual([
      "item/completed",
      "thread/compacted",
      "turn/completed",
    ]);
    expect(events[0]).toMatchObject({
      item: { type: "agentMessage", text: "Compacted successfully" },
    });
  });

  function countChangedLines(diff: string | undefined) {
    let added = 0;
    let removed = 0;

    for (const line of diff?.split("\n") ?? []) {
      if (line.startsWith("+++ ") || line.startsWith("--- ")) continue;

      if (line.startsWith("+")) added += 1;

      if (line.startsWith("-")) removed += 1;
    }

    return { added, removed };
  }

  it("translates ACP usage updates into exact context-window usage", () => {
    const h = startedHarness();
    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "usage_update",
          used: 32_768,
          size: 200_000,
          cost: { amount: 0.42, currency: "USD" },
        }),
      ),
    ).toEqual([
      {
        type: "thread/contextWindowUsage/updated",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(h.openTurnId()),
        contextWindowUsage: {
          usedTokens: 32_768,
          modelContextWindow: 200_000,
          estimated: false,
          cost: { amount: 0.42, currency: "USD" },
        },
      },
    ]);
  });

  it("keeps the last reported cumulative cost on usage updates that omit it", () => {
    const h = startedHarness();
    h.translate(
      updateEvent({
        sessionUpdate: "usage_update",
        used: 1_000,
        size: 200_000,
        cost: { amount: 0.42, currency: "USD" },
      }),
    );
    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "usage_update",
          used: 2_000,
          size: 200_000,
        }),
      ),
    ).toMatchObject([
      {
        contextWindowUsage: {
          usedTokens: 2_000,
          cost: { amount: 0.42, currency: "USD" },
        },
      },
    ]);
    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "usage_update",
          used: 3_000,
          size: 200_000,
          cost: { amount: "free" },
        }),
      ),
    ).toMatchObject([
      { contextWindowUsage: { cost: { amount: 0.42, currency: "USD" } } },
    ]);
  });

  it("reports ACP usage before a turn without creating a synthetic turn", () => {
    const h = createHarness();
    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "usage_update",
          used: 65_536,
          size: 1_000_000,
        }),
      ),
    ).toEqual([
      {
        type: "thread/contextWindowUsage/updated",
        threadId: "",
        providerThreadId: "",
        scope: threadScope(),
        contextWindowUsage: {
          usedTokens: 65_536,
          modelContextWindow: 1_000_000,
          estimated: false,
        },
      },
    ]);
  });

  it("ignores malformed ACP usage updates", () => {
    const h = startedHarness();
    expect(
      h.translate(
        updateEvent({ sessionUpdate: "usage_update", used: -1, size: 200_000 }),
      ),
    ).toEqual([]);
    expect(
      h.translate(
        updateEvent({ sessionUpdate: "usage_update", used: 1, size: "200000" }),
      ),
    ).toEqual([]);
  });

  it("accumulates thought chunks into a reasoning item", () => {
    const h = startedHarness();
    const turnId = h.openTurnId();

    const thoughtEvents = h.translate(
      updateEvent({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "Considering..." },
      }),
    );

    expect(thoughtEvents.map((e) => e.type)).toEqual([
      "item/started",
      "item/reasoning/textDelta",
    ]);
    expect(thoughtEvents[1]).toEqual({
      type: "item/reasoning/textDelta",
      threadId: "",
      providerThreadId: "",
      scope: turnScope(turnId),
      itemId: expect.stringMatching(NON_EMPTY),
      delta: "Considering...",
    });

    const reasoningItemId =
      thoughtEvents[1]?.type === "item/reasoning/textDelta"
        ? thoughtEvents[1].itemId
        : "";

    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Answer" },
        }),
      )[0],
    ).toEqual({
      type: "item/completed",
      threadId: "",
      providerThreadId: "",
      scope: turnScope(turnId),
      item: {
        type: "reasoning",
        id: reasoningItemId,
        summary: [],
        content: ["Considering..."],
      },
    });
  });

  it("translates execute tool calls into command executions", () => {
    const h = startedHarness();
    const turnId = h.openTurnId();

    const startedEvents = h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-1",
        title: "Run tests",
        kind: "execute",
        status: "in_progress",
        rawInput: { command: "pnpm test" },
      }),
    );

    expect(startedEvents).toEqual([
      {
        type: "item/started",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(turnId),
        item: {
          type: "commandExecution",
          id: expect.stringMatching(NON_EMPTY),
          command: "pnpm test",
          cwd: SESSION_CWD,
          status: "pending",
          approvalStatus: null,
          presentation: {
            label: { pending: "Running command", completed: "Ran command" },
            icon: { glyph: "Terminal" },
            title: "pnpm test",
          },
        },
      },
    ]);

    const startedItemId = startedIdOf(startedEvents);

    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-1",
          status: "completed",
          content: [
            { type: "content", content: { type: "text", text: "1 passed" } },
          ],
        }),
      ),
    ).toEqual([
      {
        type: "item/completed",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(turnId),
        item: {
          type: "commandExecution",
          id: startedItemId,
          command: "pnpm test",
          cwd: SESSION_CWD,
          status: "completed",
          approvalStatus: null,
          aggregatedOutput: "1 passed",
          presentation: {
            label: { pending: "Running command", completed: "Ran command" },
            icon: { glyph: "Terminal" },
            title: "pnpm test",
          },
        },
      },
    ]);
  });

  describe("command exit codes", () => {
    function completeCommand(
      toolCallId: string,
      command: string,
      update: Record<string, unknown>,
    ) {
      const h = startedHarness();
      h.translate(
        updateEvent({
          sessionUpdate: "tool_call",
          toolCallId,
          title: `\`${command}\``,
          kind: "execute",
          status: "pending",
          rawInput: { command },
        }),
      );

      const items = completedItems(
        h.translate(
          updateEvent({
            sessionUpdate: "tool_call_update",
            toolCallId,
            ...update,
          }),
        ),
      );

      expect(items).toHaveLength(1);
      const item = items[0];

      if (item?.type !== "commandExecution") {
        throw new Error(`expected a commandExecution, got ${item?.type}`);
      }

      return item;
    }

    it("uses rawOutput.exitCode when the agent reports a non-zero exit as completed", () => {
      const item = completeCommand("call-false", "false", {
        status: "completed",
        rawOutput: { exitCode: 1, stdout: "", stderr: "" },
      });

      expect(item.status).toBe("completed");
      expect(item.exitCode).toBe(1);
    });

    it("does not claim OpenCode metadata for a generic ACP agent", () => {
      const item = completeCommand("call-generic", "echo ok", {
        status: "completed",
        rawOutput: {
          output: "ok\n",
          metadata: { exit: 0, output: "ok\n", truncated: false },
        },
      });

      expect(item.exitCode).toBeUndefined();
      expect(item.aggregatedOutput).toContain('"metadata"');
    });

    it("omits the exit code when a completed call carries no result at all", () => {
      const item = completeCommand(
        "call-8d1faebb\nfc_366d93fb_0",
        "echo hi; git status",
        { status: "completed" },
      );

      expect(item.status).toBe("completed");
      expect(item.aggregatedOutput).toBeUndefined();
      expect(item.exitCode).toBeUndefined();
    });

    it("keeps exit code 1 for failed calls without a reported exit code", () => {
      const item = completeCommand("call-failed", "boom", {
        status: "failed",
        content: [
          {
            type: "content",
            content: { type: "text", text: "boom: not found" },
          },
        ],
      });

      expect(item.status).toBe("failed");
      expect(item.exitCode).toBe(1);
    });

    it("prefers a reported exit code over the failed-status fallback", () => {
      expect(
        completeCommand("call-127", "nope", {
          status: "failed",
          rawOutput: { exitCode: 127, stdout: "", stderr: "nope: not found" },
        }).exitCode,
      ).toBe(127);
    });

    it("ignores non-integer exit codes in rawOutput", () => {
      expect(
        completeCommand("call-str", "true", {
          status: "completed",
          rawOutput: { exitCode: "0", stdout: "ok" },
        }).exitCode,
      ).toBeUndefined();
    });
  });

  it("summarizes inline image attachments from raw tool output", () => {
    const events = startedHarness().translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-image",
        title: "Inspect image",
        kind: "other",
        status: "completed",
        rawOutput: {
          output: "",
          attachments: [
            {
              url: "data:image/svg+xml;charset=utf-8;base64,PHN2Zy8+",
              contentType: "image/svg+xml",
            },
          ],
        },
      }),
    );

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "item/completed",
      item: {
        type: "toolCall",
        result: {
          output: "",
          attachments: [{ url: "[image]", contentType: "image/svg+xml" }],
        },
      },
    });
    expect(JSON.stringify(events)).not.toContain("PHN2Zy8+");
  });

  it("translates diff tool calls into file changes", () => {
    const events = startedHarness().translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-2",
        title: "Edit file",
        kind: "edit",
        status: "completed",
        content: [
          {
            type: "diff",
            path: "/workspace/a.ts",
            oldText: "same\nold line\nsame\n",
            newText: "same\nnew line\nsame\n",
          },
        ],
      }),
    );

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "item/completed",
      item: {
        type: "fileChange",
        id: expect.stringMatching(NON_EMPTY),
        status: "completed",
        changes: [{ path: "/workspace/a.ts", kind: "update" }],
      },
    });

    const change =
      events[0]?.type === "item/completed" &&
      events[0].item.type === "fileChange"
        ? events[0].item.changes[0]
        : undefined;

    expect(change?.diff).toContain("-old line");
    expect(change?.diff).toContain("+new line");
    expect(change?.diff).not.toContain("-same");
    expect(change?.diff).not.toContain("+same");
    expect(countChangedLines(change?.diff)).toEqual({ added: 1, removed: 1 });
  });

  it("keeps a Cursor edit in one file-change lifecycle when the final diff supplies its path", () => {
    const h = startedHarness();
    const turnId = h.openTurnId();

    const startedEvents = h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-edit",
        title: "Edit file",
        kind: "edit",
        status: "in_progress",
        rawInput: {},
      }),
    );

    expect(startedEvents).toEqual([
      {
        type: "item/started",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(turnId),
        item: {
          type: "fileChange",
          id: expect.stringMatching(NON_EMPTY),
          changes: [],
          status: "pending",
          approvalStatus: null,
          presentation: {
            label: { pending: "Editing file", completed: "Edited file" },
            icon: { glyph: "EditFile" },
          },
        },
      },
    ]);

    const startedItemId = startedIdOf(startedEvents);

    const completedEvents = h.translate(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "call-edit",
        status: "completed",
        content: [
          {
            type: "diff",
            path: "/workspace/a.ts",
            oldText: "before\n",
            newText: "after\n",
          },
        ],
      }),
    );

    expect(completedEvents).toHaveLength(1);
    expect(completedEvents[0]).toMatchObject({
      type: "item/completed",
      item: {
        type: "fileChange",
        id: startedItemId,
        status: "completed",
        changes: [{ path: "/workspace/a.ts", kind: "update" }],
      },
    });

    const change =
      completedEvents[0]?.type === "item/completed" &&
      completedEvents[0].item.type === "fileChange"
        ? completedEvents[0].item.changes[0]
        : undefined;

    expect(countChangedLines(change?.diff)).toEqual({ added: 1, removed: 1 });
  });

  it("keeps an OpenCode edit in one file-change lifecycle when its path arrives late", () => {
    const h = startedHarness();
    const turnId = h.openTurnId();

    const startedEvents = h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-opencode-write",
        title: "write",
        kind: "edit",
        status: "pending",
        locations: [],
        rawInput: {},
      }),
    );

    expect(startedEvents).toEqual([
      {
        type: "item/started",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(turnId),
        item: {
          type: "fileChange",
          id: expect.stringMatching(NON_EMPTY),
          changes: [],
          status: "pending",
          approvalStatus: null,
          presentation: {
            label: { pending: "Editing file", completed: "Edited file" },
            icon: { glyph: "EditFile" },
          },
        },
      },
    ]);

    const startedItemId = startedIdOf(startedEvents);

    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-opencode-write",
          title: "notes.md",
          status: "completed",
          locations: [{ path: "/workspace/notes.md" }],
          rawInput: { content: "updated\n", filePath: "/workspace/notes.md" },
          rawOutput: { output: "Wrote file successfully." },
        }),
      ),
    ).toEqual([
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "fileChange",
          id: startedItemId,
          status: "completed",
          changes: [
            expect.objectContaining({
              path: "/workspace/notes.md",
              kind: "update",
            }),
          ],
          presentation: expect.objectContaining({ title: "notes.md" }),
        }),
      }),
    ]);
  });

  it("folds an OMP client fs write into its path-pending native edit", () => {
    const h = startedHarness();

    const startedEvents = h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-omp-edit",
        title: "edit",
        kind: "edit",
        status: "pending",
        rawInput: {},
      }),
    );

    expect(startedEvents[0]).toMatchObject({
      type: "item/started",
      item: { type: "fileChange", changes: [] },
    });

    const startedItemId = startedIdOf(startedEvents);

    expect(
      h.translate(
        fsWriteEvent("/workspace/poem.md", {
          kind: "update",
          oldText: "# Lions\n",
          content: "# Rabbits\n",
        }),
      ),
    ).toEqual([]);

    const completedEvents = h.translate(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "call-omp-edit",
        title: "poem.md",
        status: "completed",
        locations: [{ path: "/workspace/poem.md" }],
        content: [
          {
            type: "content",
            content: { type: "text", text: "Edited file successfully." },
          },
        ],
      }),
    );

    expect(completedEvents).toHaveLength(1);
    expect(completedEvents[0]).toMatchObject({
      type: "item/completed",
      item: {
        type: "fileChange",
        id: startedItemId,
        status: "completed",
        changes: [{ path: "/workspace/poem.md", kind: "update" }],
      },
    });

    const change =
      completedEvents[0]?.type === "item/completed" &&
      completedEvents[0].item.type === "fileChange"
        ? completedEvents[0].item.changes[0]
        : undefined;

    expect(countChangedLines(change?.diff)).toEqual({ added: 1, removed: 1 });
    expect(completedItems(h.translate(turnCompletedEvent("end_turn")))).toEqual(
      [],
    );
  });

  it("translates plan updates into settled planSteps snapshots", () => {
    const h = startedHarness();

    const first = h.translate(
      updateEvent({
        sessionUpdate: "plan",
        entries: [
          { content: "Read files", status: "completed" },
          { content: "Fix bug", status: "in_progress" },
          { content: "Run tests", status: "pending" },
        ],
      }),
    );

    expect(first).toEqual([
      {
        type: "item/completed",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(h.openTurnId()),
        item: {
          type: "planSteps",
          id: expect.stringMatching(NON_EMPTY),
          steps: [
            { step: "Read files", status: "completed" },
            { step: "Fix bug", status: "active" },
            { step: "Run tests", status: "pending" },
          ],
          status: "completed",
          presentation: {
            label: { pending: "Updating plan", completed: "Updated plan" },
            icon: { glyph: "ListTodo" },
            suppress: true,
            title: "Fix bug",
          },
        },
      },
    ]);

    const second = completedItems(
      h.translate(
        updateEvent({
          sessionUpdate: "plan",
          entries: [{ content: "Run tests", status: "in_progress" }],
        }),
      ),
    );

    expect(second).toHaveLength(1);
    expect(second[0]?.id).not.toBe(completedItems(first)[0]?.id);
    expect(first.some((e) => e.type === "turn/plan/updated")).toBe(false);
  });

  it("maps Antigravity update_steps tool calls into deduplicated planSteps snapshots", () => {
    const h = startedHarness({ dialectId: "antigravity" });

    const stepsInput = {
      steps: [
        { title: "Inspect bridge", status: "done" },
        { title: "Skip unused migration", status: "skipped" },
        { title: "Map statuses", status: "in_progress" },
        { title: "Handle failure", status: "failed" },
        { title: "Run tests", status: "pending" },
      ],
    };

    const opened = h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "steps-1",
        name: "update_steps",
        title: "Run update_steps",
        kind: "other",
        status: "in_progress",
        rawInput: stepsInput,
      }),
    );

    expect(opened).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          type: "toolCall",
          tool: "update_steps",
          presentation: expect.objectContaining({
            suppress: true,
          }),
        }),
      }),
    );
    expect(completedItems(opened)).toEqual([
      {
        type: "planSteps",
        id: expect.stringMatching(NON_EMPTY),
        steps: [
          { step: "Inspect bridge", status: "completed" },
          { step: "Skip unused migration", status: "completed" },
          { step: "Map statuses", status: "active" },
          { step: "Handle failure", status: "failed" },
          { step: "Run tests", status: "pending" },
        ],
        status: "completed",
        presentation: {
          label: { pending: "Updating plan", completed: "Updated plan" },
          icon: { glyph: "ListTodo" },
          suppress: true,
          title: "Map statuses",
        },
      },
    ]);

    const closedSame = h.translate(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "steps-1",
        status: "completed",
        rawInput: stepsInput,
      }),
    );

    expect(
      completedItems(closedSame).filter((item) => item.type === "planSteps"),
    ).toEqual([]);
    expect(completedItems(closedSame)).toEqual([
      expect.objectContaining({
        type: "toolCall",
        tool: "update_steps",
        status: "completed",
        presentation: expect.objectContaining({ suppress: true }),
      }),
    ]);

    const cleared = h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "steps-clear",
        name: "update_steps",
        status: "completed",
        rawInput: { steps: [] },
      }),
    );

    expect(
      completedItems(cleared).filter((item) => item.type === "planSteps"),
    ).toEqual([
      expect.objectContaining({
        type: "planSteps",
        steps: [],
      }),
    ]);
  });

  it("emits planSteps when rawInput arrives on tool_call_update and ignores failed update_steps", () => {
    const h = startedHarness({ dialectId: "antigravity" });

    expect(
      completedItems(
        h.translate(
          updateEvent({
            sessionUpdate: "tool_call",
            toolCallId: "steps-late",
            name: "update_steps",
            status: "pending",
          }),
        ),
      ),
    ).toEqual([]);

    const mid = h.translate(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "steps-late",
        status: "in_progress",
        rawInput: { steps: [{ title: "Step one", status: "in_progress" }] },
      }),
    );

    expect(completedItems(mid)).toEqual([
      expect.objectContaining({
        type: "planSteps",
        steps: [{ step: "Step one", status: "active" }],
      }),
    ]);

    const doneChanged = h.translate(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "steps-late",
        status: "completed",
        rawInput: { steps: [{ title: "Step one", status: "done" }] },
      }),
    );

    expect(
      completedItems(doneChanged).filter((item) => item.type === "planSteps"),
    ).toEqual([
      expect.objectContaining({
        type: "planSteps",
        steps: [{ step: "Step one", status: "completed" }],
      }),
    ]);

    const failed = h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "steps-fail",
        name: "update_steps",
        status: "failed",
        rawInput: { steps: [{ title: "Bogus", status: "done" }] },
      }),
    );

    expect(
      completedItems(failed).filter((item) => item.type === "planSteps"),
    ).toEqual([]);
    expect(completedItems(failed)).toEqual([
      expect.objectContaining({
        type: "toolCall",
        tool: "update_steps",
        status: "failed",
      }),
    ]);
  });

  it("translates bridge warnings", () => {
    const h = createHarness();
    expect(
      h.translate(
        rpc(ACP_WARNING_METHOD, {
          threadId: THREAD_ID,
          summary: "History not restored",
        }),
      ),
    ).toEqual([
      {
        type: "provider/warning",
        threadId: "",
        providerThreadId: "",
        scope: threadScope(),
        category: "general",
        summary: "History not restored",
      },
    ]);
  });

  it("fails the open turn on bridge errors", () => {
    const h = startedHarness();
    const turnId = h.openTurnId();
    expect(
      h.translate(
        rpc("error", { threadId: THREAD_ID, message: "agent exploded" }),
      ),
    ).toEqual([
      {
        type: "provider/error",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(turnId),
        message: "Provider error",
        detail: "agent exploded",
      },
      {
        type: "turn/completed",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(turnId),
        status: "failed",
        error: { message: "agent exploded" },
      },
    ]);
  });

  it("marks cancelled turns interrupted and ends other stop reasons as completed with a notice", () => {
    const h = startedHarness();
    const firstTurnId = h.openTurnId();

    expect(h.translate(turnCompletedEvent("cancelled"))).toEqual([
      {
        type: "turn/completed",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(firstTurnId),
        status: "interrupted",
      },
    ]);

    const notices: Record<string, unknown>[] = [];

    for (const stopReason of [
      "refusal",
      "max_tokens",
      "max_turn_requests",
      "paused_by_vendor",
    ]) {
      h.translate(turnStartedEvent());
      const turnId = h.openTurnId();
      const events = h.translate(turnCompletedEvent(stopReason));
      expect(events.at(-1)).toEqual({
        type: "turn/completed",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(turnId),
        status: "completed",
      });
      notices.push(
        ...events
          .filter((e) => e.type === "provider/warning")
          .map((e) => ({ ...e })),
      );
    }

    expect(notices.map((n) => [n["summary"], n["details"]])).toEqual([
      ["The agent declined to continue", undefined],
      [
        "The agent stopped at its output limit",
        "The model reached its maximum output length before finishing this turn.",
      ],
      [
        "The agent stopped at its request limit",
        "The agent reached its limit of model requests for a single turn.",
      ],
      ["The agent stopped the turn", "Stop reason: paused_by_vendor"],
    ]);
  });

  it("drops noise updates and reports unknown updates", () => {
    const h = startedHarness();
    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "compaction_summary_chunk",
          content: { type: "text", text: "ignored" },
        }),
      ),
    ).toEqual([]);
    expect(
      h.translate(updateEvent({ sessionUpdate: "totally_new_update" })),
    ).toMatchObject([
      { type: "provider/unhandled", rawType: "acp/update:totally_new_update" },
    ]);
  });

  it("coalesces user_message_chunk updates into a single provider userMessage before agent output or turn end", () => {
    const h = startedHarness();

    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "user_message_chunk",
          content: { type: "text", text: "From " },
        }),
      ),
    ).toEqual([]);
    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "user_message_chunk",
          content: { type: "text", text: "" },
        }),
      ),
    ).toEqual([]);
    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "user_message_chunk",
          content: { type: "text", text: "web chat" },
        }),
      ),
    ).toEqual([]);

    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Hello!" },
        }),
      ),
    ).toMatchObject([
      {
        type: "item/completed",
        item: {
          type: "userMessage",
          content: [{ type: "text", text: "From web chat" }],
        },
      },
      {
        type: "item/started",
        item: { type: "agentMessage", text: "" },
      },
      {
        type: "item/agentMessage/delta",
        delta: "Hello!",
      },
    ]);

    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "user_message_chunk",
          content: { type: "text", text: "Follow-up" },
        }),
      ),
    ).toMatchObject([
      {
        type: "item/completed",
        item: { type: "agentMessage", text: "Hello!" },
      },
    ]);

    expect(h.translate(turnCompletedEvent("end_turn"))).toMatchObject([
      {
        type: "item/completed",
        item: {
          type: "userMessage",
          content: [{ type: "text", text: "Follow-up" }],
        },
      },
      {
        type: "turn/completed",
        status: "completed",
      },
    ]);
  });
});

describe("acp delta translation (session title)", () => {
  it("reports a title the agent sets once, as an agent-sourced thread name", () => {
    const h = createHarness();

    const titled = updateEvent({
      sessionUpdate: "session_info_update",
      title: "Fix the login redirect",
      updatedAt: "2026-10-08T00:00:00Z",
    });

    expect(h.translate(titled)).toEqual([
      {
        type: "thread/name/updated",
        threadId: "",
        providerThreadId: "",
        scope: threadScope(),
        threadName: "Fix the login redirect",
        source: "agent",
      },
    ]);
    expect(h.translate(titled)).toEqual([]);
    expect(
      h.translate(
        updateEvent({ sessionUpdate: "session_info_update", title: null }),
      ),
    ).toEqual([]);
    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "session_info_update",
          updatedAt: "2026-10-08T01:00:00Z",
        }),
      ),
    ).toEqual([]);
  });
});

describe("acp delta translation (presentation)", () => {
  const itemDeltas = (
    translator: ReturnType<typeof createAcpDeltaTranslator>,
    event: ProviderRuntimeEvent,
  ) =>
    translator
      .translateAcpEvent(event, { threadId: THREAD_ID })
      .filter((d) => d.kind === "item.open" || d.kind === "item.close");

  it("attaches a presentation to every item.open and item.close", () => {
    const translator = createAcpDeltaTranslator({ cwd: SESSION_CWD });
    translator.translateAcpEvent(turnStartedEvent(), { threadId: THREAD_ID });

    const items = [
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-exec",
        title: "`pnpm test`",
        kind: "execute",
        status: "pending",
        rawInput: { command: "pnpm test" },
      }),
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-read",
        title: "Read File",
        kind: "read",
        status: "in_progress",
      }),
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-mcp",
        title: "MCP: tool",
        kind: "other",
        status: "completed",
      }),
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "call-exec",
        status: "completed",
      }),
      fsWriteEvent("/tmp/new.ts"),
      turnCompletedEvent("end_turn"),
      rpc(ACP_COMPACTION_STARTED_METHOD, { threadId: THREAD_ID }),
    ].flatMap((e) => itemDeltas(translator, e));

    expect(items.map((d) => d.kind)).toEqual([
      "item.open",
      "item.open",
      "item.close",
      "item.close",
      "item.close",
      "item.close",
      "item.open",
    ]);

    for (const delta of items) {
      expect(delta.presentation).toBeDefined();
    }

    expect(items.map((d) => d.presentation)).toEqual([
      {
        label: { pending: "Running command", completed: "Ran command" },
        icon: { glyph: "Terminal" },
        title: "pnpm test",
      },
      {
        label: { pending: "Reading file", completed: "Read file" },
        icon: { glyph: "FileText" },
        title: "Read File",
      },
      {
        label: { pending: "Running tool", completed: "Ran tool" },
        icon: { glyph: "Toolbox" },
        title: "MCP: tool",
      },
      {
        label: { pending: "Running command", completed: "Ran command" },
        icon: { glyph: "Terminal" },
        title: "pnpm test",
      },
      {
        label: { pending: "Writing file", completed: "Wrote file" },
        icon: { glyph: "EditFile" },
        title: "new.ts",
      },
      {
        label: { pending: "Reading file", completed: "Read file" },
        icon: { glyph: "FileText" },
        title: "Read File",
      },
      {
        label: {
          pending: "Compacting context",
          completed: "Compacted context",
        },
        icon: { glyph: "Archive" },
      },
    ]);
  });

  it("strips the agent's code ticks from a command headline and names deleted files", () => {
    const translator = createAcpDeltaTranslator({ cwd: SESSION_CWD });
    translator.translateAcpEvent(turnStartedEvent(), { threadId: THREAD_ID });

    const [command] = itemDeltas(
      translator,
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-title",
        title: "`touch approved.txt`",
        kind: "execute",
        status: "pending",
      }),
    );

    expect(command?.presentation?.title).toBe("touch approved.txt");

    const [deletion] = itemDeltas(
      translator,
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-delete",
        title: "Delete old.ts",
        kind: "delete",
        status: "completed",
        locations: [{ path: "/workspace/old.ts" }],
      }),
    );

    expect(deletion?.presentation).toEqual({
      label: { pending: "Deleting file", completed: "Deleted file" },
      icon: { glyph: "Trash2" },
      title: "old.ts",
    });
  });
});

describe("acp delta translation (native kinds → core kinds)", () => {
  function openItem(update: Record<string, unknown>) {
    const h = startedHarness();

    const events = h.translate(
      updateEvent({ sessionUpdate: "tool_call", status: "pending", ...update }),
    );

    const started = events.find((e) => e.type === "item/started");

    if (started?.type !== "item/started") {
      throw new Error(
        `Expected an item/started, got ${JSON.stringify(events)}`,
      );
    }

    return started.item;
  }

  it("maps a read with a location to fileRead", () => {
    expect(
      openItem({
        toolCallId: "read-1",
        title: "Read File",
        kind: "read",
        locations: [{ path: "/workspace/src/a.ts", line: 3 }],
      }),
    ).toMatchObject({
      type: "fileRead",
      path: "/workspace/src/a.ts",
      presentation: {
        label: { pending: "Reading file", completed: "Read file" },
        icon: { glyph: "FileText" },
        title: "a.ts",
      },
    });
  });

  it("recovers the read path from a single code-ticked title token", () => {
    expect(
      openItem({
        toolCallId: "read-2",
        title: "Read `/home/user/project/README.md`",
        kind: "read",
        rawInput: {},
      }),
    ).toMatchObject({ type: "fileRead", path: "/home/user/project/README.md" });
  });

  it.each([
    [
      { locations: [{ path: "/workspace/capture.png" }] },
      "/workspace/capture.png",
    ],
    [{ locations: [{ path: "/workspace/photo.jpg" }] }, "/workspace/photo.jpg"],
    [
      { rawInput: { file_path: "assets/photo.JPEG" } },
      path.resolve(SESSION_CWD, "assets/photo.JPEG"),
    ],
    [
      { locations: [{ path: "~/animation.gif" }] },
      path.join(homedir(), "animation.gif"),
    ],
    [
      { title: "Read `./assets/preview.webp`" },
      path.resolve(SESSION_CWD, "assets/preview.webp"),
    ],
    [{ rawInput: { path: "/workspace/bitmap.bmp" } }, "/workspace/bitmap.bmp"],
  ])(
    "previews a local image read through one stable lifecycle: %j",
    (source, imagePath) => {
      const harness = createHarness();
      harness.translate(turnStartedEvent());

      const started = harness.translate(
        updateEvent({
          sessionUpdate: "tool_call",
          toolCallId: "local-image",
          kind: "read",
          status: "in_progress",
          ...source,
        }),
      );

      const completed = harness.translate(
        updateEvent({
          sessionUpdate: "tool_call_update",
          toolCallId: "local-image",
          status: "completed",
        }),
      );

      expect(started).toHaveLength(1);
      expect(completed).toHaveLength(1);
      const startedEvent = started[0];
      const completedEvent = completed[0];

      if (
        startedEvent?.type !== "item/started" ||
        completedEvent?.type !== "item/completed"
      ) {
        throw new Error("Expected one started and one completed image item");
      }

      const image = {
        type: "imageView",
        path: imagePath,
        presentation: {
          label: { pending: "Viewing image", completed: "Viewed image" },
          icon: { glyph: "Eye" },
          title: path.basename(imagePath),
        },
      };

      expect(startedEvent.item).toMatchObject(image);
      expect(completedEvent.item).toMatchObject({
        ...image,
        id: startedEvent.item.id,
      });
      expect(
        completedItems(harness.translate(turnCompletedEvent("end_turn"))),
      ).toEqual([]);
    },
  );

  it.each([
    "/workspace/notes.md",
    "/workspace/picture.png.txt",
    "https://images.invalid/capture.png",
    "file:///workspace/capture.png",
    "//images.invalid/capture.png",
    "~another/capture.png",
  ])("keeps non-local-image reads out of imageView: %s", (readPath) => {
    expect(
      openItem({
        toolCallId: "ordinary-read",
        kind: "read",
        locations: [{ path: readPath }],
      }),
    ).toMatchObject({ type: "fileRead" });
  });

  it.each([
    ["~/notes/plan.md", path.join(homedir(), "notes/plan.md")],
    ["https://example.invalid/plan.md", "https://example.invalid/plan.md"],
  ])("resolves an edit path %s like a read path", (editPath, expected) => {
    expect(
      openItem({
        toolCallId: "edit-path",
        kind: "edit",
        locations: [{ path: editPath }],
      }),
    ).toMatchObject({ type: "fileChange", changes: [{ path: expected }] });
  });

  it("keeps a read with no path a generic tool that presents as a read", () => {
    expect(
      openItem({
        toolCallId: "read-3",
        title: "Read File",
        kind: "read",
        rawInput: {},
      }),
    ).toEqual(
      expect.objectContaining({
        type: "toolCall",
        tool: "read",
        presentation: {
          label: { pending: "Reading file", completed: "Read file" },
          icon: { glyph: "FileText" },
          title: "Read File",
        },
      }),
    );
  });

  it("maps a path-pending delete to an empty file change", () => {
    expect(
      openItem({
        toolCallId: "delete-1",
        title: "Delete file",
        kind: "delete",
        rawInput: {},
      }),
    ).toMatchObject({
      type: "fileChange",
      changes: [],
      presentation: {
        label: { pending: "Deleting file", completed: "Deleted file" },
        icon: { glyph: "Trash2" },
      },
    });
  });

  it("maps a fetch to webFetch when the URL is known", () => {
    expect(
      openItem({
        toolCallId: "fetch-1",
        title: "Fetch: https://example.com/docs",
        kind: "fetch",
      }),
    ).toMatchObject({
      type: "webFetch",
      url: "https://example.com/docs",
      pattern: null,
      presentation: {
        label: { pending: "Fetching page", completed: "Fetched page" },
        title: "https://example.com/docs",
      },
    });
    expect(
      openItem({ toolCallId: "fetch-2", title: "Web Fetch", kind: "fetch" }),
    ).toMatchObject({
      type: "toolCall",
      tool: "fetch",
      presentation: { label: { pending: "Fetching" }, title: "Web Fetch" },
    });
  });

  it("maps a search with a query to the search kind", () => {
    expect(
      openItem({
        toolCallId: "search-1",
        title: "Grep",
        kind: "search",
        rawInput: { pattern: "TODO", path: "/workspace/src" },
      }),
    ).toMatchObject({
      type: "search",
      mode: "content",
      query: "TODO",
      path: "/workspace/src",
      presentation: { label: { completed: "Searched files" }, title: "TODO" },
    });
    expect(
      openItem({
        toolCallId: "search-2",
        title: "Find",
        kind: "search",
        rawInput: { glob: "**/*.test.ts" },
      }),
    ).toMatchObject({ type: "search", mode: "path", query: "**/*.test.ts" });
    expect(
      openItem({ toolCallId: "search-3", title: "Find", kind: "search" }),
    ).toMatchObject({ type: "toolCall", tool: "search" });
  });

  it("maps a think call to a reasoning item with its thought", () => {
    const h = startedHarness();
    h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "think-1",
        title: "Thinking",
        kind: "think",
        status: "in_progress",
      }),
    );
    expect(
      completedItems(
        h.translate(
          updateEvent({
            sessionUpdate: "tool_call_update",
            toolCallId: "think-1",
            status: "completed",
            content: [
              {
                type: "content",
                content: { type: "text", text: "Plan: A then B" },
              },
            ],
          }),
        ),
      )[0],
    ).toMatchObject({
      type: "reasoning",
      summary: [],
      content: ["Plan: A then B"],
      presentation: { label: { pending: "Thinking", completed: "Thought" } },
    });
  });

  it("keeps a call whose kind the schema does not know", () => {
    const h = startedHarness();

    const opened = h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-deploy",
        title: "Deploy preview",
        kind: "deploy",
        status: "in_progress",
      }),
    );

    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      type: "item/started",
      item: {
        type: "toolCall",
        tool: "deploy",
        status: "pending",
        presentation: {
          label: { pending: "Running tool", completed: "Ran tool" },
          icon: { glyph: "Toolbox" },
          title: "Deploy preview",
        },
      },
    });

    const openedId = startedIdOf(opened);

    const closed = h.translate(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "call-deploy",
        status: "completed",
        rawOutput: { url: "https://preview.example" },
      }),
    );

    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({
      type: "item/completed",
      item: {
        type: "toolCall",
        id: openedId,
        tool: "deploy",
        status: "completed",
        presentation: { title: "Deploy preview" },
      },
    });
  });

  it("settles a cancelled call as interrupted and a switch_mode call as its own kind", () => {
    const h = startedHarness();
    h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-mode",
        title: "Switch to plan mode",
        kind: "switch_mode",
        status: "pending",
      }),
    );

    const closed = h.translate(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "call-mode",
        status: "cancelled",
      }),
    );

    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({
      type: "item/completed",
      item: {
        type: "toolCall",
        tool: "switch_mode",
        status: "interrupted",
        presentation: {
          label: { pending: "Switching mode", completed: "Switched mode" },
          icon: { glyph: "SlidersHorizontal" },
          title: "Switch to plan mode",
        },
      },
    });
  });

  it("names a generic call by its kind and keeps the title as the headline", () => {
    expect(
      openItem({ toolCallId: "other-1", title: "MCP: tool", kind: "other" }),
    ).toEqual(
      expect.objectContaining({
        type: "toolCall",
        tool: "other",
        presentation: {
          label: { pending: "Running tool", completed: "Ran tool" },
          icon: { glyph: "Toolbox" },
          title: "MCP: tool",
        },
      }),
    );
    expect(
      openItem({ toolCallId: "other-2", title: "Task: Subagent task" }),
    ).toMatchObject({ type: "toolCall", tool: "tool" });
  });
});

describe("acp delta translation (raw payloads and real results)", () => {
  it("settles a call from updates that send the SDK's null fields", () => {
    const h = startedHarness();

    const events = [
      {
        sessionUpdate: "tool_call",
        toolCallId: "call-null",
        title: "`pnpm test`",
        kind: "execute",
        status: "pending",
        rawInput: { command: "pnpm test" },
      },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-null",
        status: "in_progress",
        title: null,
        content: null,
        locations: null,
      },
      {
        sessionUpdate: "tool_call_update",
        toolCallId: "call-null",
        status: "failed",
        title: null,
        locations: null,
        content: [
          { type: "content", content: { type: "text", text: "3 failed\n" } },
        ],
      },
    ].flatMap((u) => h.translate(updateEvent(u)));

    expect(completedItems(events)).toEqual([
      expect.objectContaining({
        type: "commandExecution",
        command: "pnpm test",
        status: "failed",
        aggregatedOutput: "3 failed\n",
      }),
    ]);
  });

  it("reports the exit code and stderr Cursor sent, not a status guess", () => {
    const events = startedHarness().translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-exit",
        title: "`node -e boom`",
        kind: "execute",
        status: "failed",
        rawInput: { command: "node -e boom" },
        rawOutput: { exitCode: 2, stdout: "", stderr: "SyntaxError: boom\n" },
      }),
    );

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "item/completed",
      item: {
        type: "commandExecution",
        command: "node -e boom",
        status: "failed",
        exitCode: 2,
        aggregatedOutput: "SyntaxError: boom\n",
      },
    });
  });

  it("reads grok's exit_code and notes a timeout and a signal", () => {
    const events = startedHarness().translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-grok-exit",
        title: "Execute `sleep 100`",
        kind: "execute",
        status: "failed",
        rawInput: { command: "sleep 100" },
        rawOutput: {
          type: "Bash",
          exit_code: 124,
          output_for_prompt: "exit: 124\n",
          signal: "SIGKILL",
          timed_out: true,
        },
      }),
    );

    expect(events[0]).toMatchObject({
      type: "item/completed",
      item: {
        type: "commandExecution",
        exitCode: 124,
        aggregatedOutput: "exit: 124\n[timed out] [signal SIGKILL]",
      },
    });
  });

  it("shows no output for a command that printed nothing", () => {
    const events = startedHarness().translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-silent",
        title: '`node -e "process.exit(3)"`',
        kind: "execute",
        status: "completed",
        rawInput: { command: 'node -e "process.exit(3)"' },
        rawOutput: { exitCode: 3, stdout: "", stderr: "" },
      }),
    );

    const item =
      events[0]?.type === "item/completed" ? events[0].item : undefined;

    expect(item).toMatchObject({ type: "commandExecution", exitCode: 3 });
    expect(
      item?.type === "commandExecution" ? item.aggregatedOutput : "unset",
    ).toBeUndefined();
  });

  it("streams nothing or bare-string/cumulative output on running commands", () => {
    const startQuiet = (id: string) => {
      const h = startedHarness();
      h.translate(
        updateEvent({
          sessionUpdate: "tool_call",
          toolCallId: id,
          title: "Execute `build`",
          kind: "execute",
          status: "in_progress",
          rawInput: { command: "build" },
        }),
      );

      return h;
    };

    expect(
      startQuiet("call-quiet").translate(
        updateEvent({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-quiet",
          status: "in_progress",
          rawOutput: { exit_code: 0, output: [] },
        }),
      ),
    ).toEqual([]);

    expect(
      startQuiet("call-string").translate(
        updateEvent({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-string",
          status: "in_progress",
          rawOutput: "compiling...\n",
        }),
      ),
    ).toEqual([
      expect.objectContaining({
        type: "item/commandExecution/outputDelta",
        delta: "compiling...",
      }),
    ]);

    const h = startQuiet("call-stream");

    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-stream",
          status: "in_progress",
          content: [
            { type: "content", content: { type: "text", text: "one\n" } },
          ],
        }),
      ),
    ).toEqual([
      expect.objectContaining({
        type: "item/commandExecution/outputDelta",
        delta: "one\n",
      }),
    ]);
    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-stream",
          status: "in_progress",
          content: [
            { type: "content", content: { type: "text", text: "one\ntwo\n" } },
          ],
        }),
      ),
    ).toEqual([
      expect.objectContaining({
        type: "item/commandExecution/outputDelta",
        delta: "two\n",
      }),
    ]);
    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-stream",
          status: "completed",
          content: [
            { type: "content", content: { type: "text", text: "one\ntwo\n" } },
          ],
        }),
      ),
    ).toEqual([
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({ aggregatedOutput: "one\ntwo\n" }),
      }),
    ]);

    expect(
      startQuiet("call-envelope").translate(
        updateEvent({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-envelope",
          status: "in_progress",
          rawOutput: {
            type: "Bash",
            output_for_prompt: "working\n",
            exit_code: 0,
            command: "node -e exit",
          },
        }),
      ),
    ).toEqual([
      expect.objectContaining({
        type: "item/commandExecution/outputDelta",
        delta: "working\n",
      }),
    ]);
  });

  it("forwards rawInput as args, rawOutput as result, and the failure text as error", () => {
    expect(
      startedHarness().translate(
        updateEvent({
          sessionUpdate: "tool_call",
          toolCallId: "call-mcp",
          title: "MCP: lookup",
          kind: "other",
          status: "failed",
          rawInput: { query: "acp", limit: 3 },
          rawOutput: { message: "upstream refused" },
        }),
      )[0],
    ).toMatchObject({
      type: "item/completed",
      item: {
        type: "toolCall",
        arguments: { query: "acp", limit: 3 },
        result: { message: "upstream refused" },
        error: '{"message":"upstream refused"}',
      },
    });
  });

  it("caps an oversized raw payload instead of putting megabytes on the row", () => {
    const events = startedHarness().translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-huge",
        title: "MCP: dump",
        kind: "other",
        status: "completed",
        rawOutput: { body: "x".repeat(ACP_TOOL_PAYLOAD_MAX_CHARS + 5_000) },
      }),
    );

    const item =
      events[0]?.type === "item/completed" ? events[0].item : undefined;

    const result = item?.type === "toolCall" ? item.result : undefined;
    expect(typeof result).toBe("string");
    expect(String(result).length).toBeLessThan(
      ACP_TOOL_PAYLOAD_MAX_CHARS + 200,
    );
    expect(String(result)).toContain("more characters truncated");
  });

  it("resolves a relative location and grok's target_file against the session cwd", () => {
    const h = startedHarness({ cwd: "/workspace/app" });

    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "tool_call",
          toolCallId: "read-rel",
          title: "Read `README.md`",
          kind: "read",
          status: "completed",
          locations: [{ path: "README.md" }],
        }),
      )[0],
    ).toMatchObject({
      item: {
        type: "fileRead",
        path: path.resolve("/workspace/app/README.md"),
      },
    });

    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "tool_call",
          toolCallId: "read-target",
          title: "read_file",
          kind: "read",
          status: "completed",
          rawInput: { target_file: "src/index.ts" },
        }),
      )[0],
    ).toMatchObject({
      item: {
        type: "fileRead",
        path: path.resolve("/workspace/app/src/index.ts"),
      },
    });
  });

  it("names a generic row by the unstable tool name", () => {
    expect(
      startedHarness().translate(
        updateEvent({
          sessionUpdate: "tool_call",
          toolCallId: "call-named",
          title: "Searching the web",
          name: "web_search_exa",
          kind: "other",
          status: "pending",
        }),
      )[0],
    ).toMatchObject({
      type: "item/started",
      item: {
        type: "toolCall",
        tool: "web_search_exa",
        presentation: {
          label: {
            pending: "Running web_search_exa",
            completed: "Ran web_search_exa",
          },
          title: "Searching the web",
        },
      },
    });
  });

  it("opens a grok tool call as the kind its dialect reports", () => {
    const h = startedHarness({ cwd: "/workspace/app", dialectId: "grok" });

    const opened = h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-grok",
        title: "run_terminal_command",
        rawInput: { command: "ls", description: "List files" },
        _meta: {
          "x.ai/tool": {
            version: 1,
            name: "run_terminal_command",
            kind: "execute",
            read_only: false,
          },
        },
      }),
    );

    expect(opened[0]).toMatchObject({
      type: "item/started",
      item: { type: "commandExecution", command: "ls", cwd: "/workspace/app" },
    });

    const openedId = startedIdOf(opened);

    const closed = h.translate(
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "call-grok",
        kind: "execute",
        title: "Execute `ls`",
        status: "completed",
        content: [
          { type: "content", content: { type: "text", text: "README.md\n" } },
        ],
        rawOutput: {
          type: "Bash",
          exit_code: 0,
          output_for_prompt: "exit: 0\n",
        },
      }),
    );

    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({
      type: "item/completed",
      item: {
        type: "commandExecution",
        id: openedId,
        exitCode: 0,
        aggregatedOutput: "README.md\n",
      },
    });
  });

  it("binds a permission request by kind and gives the row the URL it named", () => {
    const h = startedHarness();

    const opened = h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-fetch",
        title: "Web Fetch",
        kind: "fetch",
        status: "in_progress",
        rawInput: {},
      }),
    );

    expect(opened[0]).toMatchObject({
      item: {
        type: "toolCall",
        tool: "fetch",
        presentation: { title: "Web Fetch" },
      },
    });

    const openedId = startedIdOf(opened);

    const bound = h.translator.notePermissionToolCall(THREAD_ID, {
      toolCallId: "web_fetch_0",
      title: "Fetch https://nodejs.org/dist/index.json",
      kind: "fetch",
    });

    expect(bound.toolCallId).toBe("call-fetch");

    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-fetch",
          status: "completed",
          rawOutput: { success: true },
        }),
      ),
    ).toEqual([
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          id: openedId,
          type: "toolCall",
          tool: "fetch",
          presentation: expect.objectContaining({
            title: "Fetch https://nodejs.org/dist/index.json",
          }),
        }),
      }),
    ]);
  });

  it("merges a permission that keeps the row's shape", () => {
    const h = startedHarness();
    h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-mcp",
        title: "MCP: tool",
        kind: "other",
        status: "in_progress",
      }),
    );

    const bound = h.translator.notePermissionToolCall(THREAD_ID, {
      toolCallId: "call-mcp",
      title: "omnyo-bridge-AskUserQuestion: AskUserQuestion",
      kind: "other",
      rawInput: { question: "Which one?" },
    });

    expect(bound.event?.rawInput).toEqual({ question: "Which one?" });
    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-mcp",
          status: "completed",
          rawOutput: { success: true },
        }),
      )[0],
    ).toMatchObject({
      type: "item/completed",
      item: {
        type: "toolCall",
        tool: "other",
        arguments: { question: "Which one?" },
        presentation: {
          title: "omnyo-bridge-AskUserQuestion: AskUserQuestion",
        },
      },
    });
  });

  it("leaves a call that already has a core shape alone", () => {
    const h = startedHarness();
    h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "write-tool-1",
        title: "Editing notes.md",
        kind: "edit",
        status: "pending",
        locations: [{ path: "/tmp/qa-1719/notes.md" }],
      }),
    );

    const bound = h.translator.notePermissionToolCall(THREAD_ID, {
      toolCallId: "write-tool-1",
      title: "/tmp/qa-1719",
      kind: "other",
      locations: [{ path: "/tmp/qa-1719/notes.md" }, { path: "/tmp/qa-1719" }],
    });

    expect(bound.event?.kind).toBe("edit");
    expect(bound.event?.title).toBe("Editing notes.md");
  });

  it.each([
    {
      name: "Read",
      toolCallId: "deferred-read",
      kind: "read" as const,
      title: "Read",
      rawInput: { file_path: "/repo/src/index.ts" },
      expectedItem: {
        type: "fileRead",
        path: "/repo/src/index.ts",
      },
      expectedTitle: "index.ts",
    },
    {
      name: "Glob",
      toolCallId: "deferred-glob",
      kind: "search" as const,
      title: "Glob",
      rawInput: { glob: "**/*.ts" },
      expectedItem: {
        type: "search",
        mode: "path",
        query: "**/*.ts",
      },
      expectedTitle: "**/*.ts",
    },
    {
      name: "Grep",
      toolCallId: "deferred-grep",
      kind: "search" as const,
      title: "Grep",
      rawInput: { pattern: "needle", path: "src" },
      expectedItem: {
        type: "search",
        mode: "content",
        query: "needle",
        path: "src",
      },
      expectedTitle: "needle",
    },
    {
      name: "Fetch",
      toolCallId: "deferred-fetch",
      kind: "fetch" as const,
      title: "Fetch",
      rawInput: { url: "https://example.com" },
      expectedItem: {
        type: "webFetch",
        url: "https://example.com",
      },
      expectedTitle: "https://example.com",
    },
    {
      name: "Edit",
      toolCallId: "deferred-edit",
      kind: "edit" as const,
      title: "Edit",
      rawInput: { file_path: "/repo/src/app.ts" },
      initialItem: {
        type: "fileChange",
        presentation: {
          label: { pending: "Editing file", completed: "Edited file" },
        },
      },
      expectedItem: {
        type: "fileChange",
        changes: [{ path: "/repo/src/app.ts", kind: "update" }],
      },
      expectedTitle: "app.ts",
    },
  ])(
    "refreshes $name presentation when late rawInput arrives on tool_call_update",
    ({
      toolCallId,
      kind,
      title,
      rawInput,
      initialItem,
      expectedItem,
      expectedTitle,
    }) => {
      const h = startedHarness();

      const opened = h.translate(
        updateEvent({
          sessionUpdate: "tool_call",
          toolCallId,
          title,
          kind,
          status: "in_progress",
        }),
      );

      const initial = opened.find((event) => event.type === "item/started");

      const initialStartedItem =
        initial?.type === "item/started" ? initial.item : undefined;

      expect(initialStartedItem).toMatchObject(
        initialItem ?? {
          type: "toolCall",
          presentation: expect.objectContaining({ title }),
        },
      );

      const lateUpdate = {
        sessionUpdate: "tool_call_update" as const,
        toolCallId,
        status: "in_progress" as const,
        rawInput,
      };

      const refreshed = h.translate(updateEvent(lateUpdate));
      expect(refreshed).toEqual([
        expect.objectContaining({
          type: "item/started",
          item: expect.objectContaining({
            id: initialStartedItem?.id,
            ...expectedItem,
            presentation: expect.objectContaining({ title: expectedTitle }),
          }),
        }),
      ]);

      expect(h.translate(updateEvent(lateUpdate))).toEqual([]);

      const completed = completedItems(
        h.translate(
          updateEvent({
            sessionUpdate: "tool_call_update",
            toolCallId,
            status: "completed",
          }),
        ),
      );

      expect(completed).toEqual([
        expect.objectContaining({
          id: initialStartedItem?.id,
          ...expectedItem,
          presentation: expect.objectContaining({ title: expectedTitle }),
        }),
      ]);
    },
  );

  it("preserves late rawInput args on generic tool completion without redundant item.open", () => {
    const h = startedHarness();

    const opened = h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "deferred-tool",
        title: "custom_tool",
        kind: "other",
        status: "in_progress",
      }),
    );

    const initial = opened.find((event) => event.type === "item/started");

    const initialStartedItem =
      initial?.type === "item/started" ? initial.item : undefined;

    expect(initialStartedItem).toMatchObject({
      type: "toolCall",
      tool: "other",
      presentation: expect.objectContaining({ title: "custom_tool" }),
    });

    const lateUpdate = {
      sessionUpdate: "tool_call_update" as const,
      toolCallId: "deferred-tool",
      status: "in_progress" as const,
      rawInput: { target: "alpha" },
    };

    expect(h.translate(updateEvent(lateUpdate))).toEqual([]);

    const completed = completedItems(
      h.translate(
        updateEvent({
          sessionUpdate: "tool_call_update",
          toolCallId: "deferred-tool",
          status: "completed",
        }),
      ),
    );

    expect(completed).toEqual([
      expect.objectContaining({
        id: initialStartedItem?.id,
        type: "toolCall",
        arguments: { target: "alpha" },
        status: "completed",
        presentation: expect.objectContaining({
          title: "custom_tool",
        }),
      }),
    ]);
  });
});

describe("acp delta translation (dialects)", () => {
  function completedDialectCommand(args: {
    dialectId: string;
    rawInput: Record<string, unknown>;
    rawOutput: unknown;
    content?: AcpToolCallUpdateEvent["content"];
    status?: "completed" | "failed";
  }) {
    const h = startedHarness({ dialectId: args.dialectId });
    h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-command",
        title: "command",
        kind: "execute",
        status: "pending",
        rawInput: args.rawInput,
      }),
    );

    return completedItems(
      h.translate(
        updateEvent({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-command",
          status: args.status ?? "completed",
          ...(args.content === undefined ? {} : { content: args.content }),
          rawOutput: args.rawOutput,
        }),
      ),
    )[0];
  }

  it("normalizes omp foreground command output and successful completion", () => {
    expect(
      completedDialectCommand({
        dialectId: "omp",
        rawInput: { command: "echo ok" },
        rawOutput: {
          content: [{ type: "text", text: "ok\n\nWall time: 0.25 seconds" }],
          details: { timeoutSeconds: 10, wallTimeMs: 250 },
        },
      }),
    ).toMatchObject({
      type: "commandExecution",
      command: "echo ok",
      status: "completed",
      exitCode: 0,
      aggregatedOutput: "ok",
    });
  });

  it.each([
    {
      label: "explicit",
      rawInput: { command: "sleep 10", async: true },
      details: { wallTimeMs: 250 },
    },
    {
      label: "automatic",
      rawInput: { command: "sleep 10" },
      details: { async: { state: "running" }, wallTimeMs: 250 },
    },
  ])(
    "leaves a completed omp $label background launch without exit zero",
    (sample) => {
      const item = completedDialectCommand({
        dialectId: "omp",
        rawInput: sample.rawInput,
        rawOutput: {
          content: [{ type: "text", text: "Command running in background" }],
          details: sample.details,
        },
      });

      expect(item).toMatchObject({
        type: "commandExecution",
        status: "completed",
        aggregatedOutput: "Command running in background",
      });
      expect(item).not.toHaveProperty("exitCode");
    },
  );

  it("preserves omp timeout failure semantics", () => {
    const output =
      "partial\n\nWall time: 1.00 seconds\n\n[Command timed out after 1 seconds]";

    expect(
      completedDialectCommand({
        dialectId: "omp",
        rawInput: { command: "sleep 10" },
        rawOutput: {
          content: [{ type: "text", text: output }],
          details: { timedOut: true, wallTimeMs: 1_000 },
        },
        status: "failed",
      }),
    ).toMatchObject({
      status: "failed",
      exitCode: 1,
      aggregatedOutput: output,
    });
  });

  it("preserves shared ACP semantics inside and outside the omp dialect", () => {
    expect(
      completedDialectCommand({
        dialectId: "omp",
        rawInput: { command: "sleep 10" },
        rawOutput: {
          exit_code: 124,
          output_for_prompt: "exit: 124\n",
          signal: "SIGKILL",
          timed_out: true,
        },
        status: "failed",
      }),
    ).toMatchObject({
      exitCode: 124,
      aggregatedOutput: "exit: 124\n[timed out] [signal SIGKILL]",
    });

    const decoratedOutput = "ok\n\nWall time: 0.25 seconds";

    const generic = completedDialectCommand({
      dialectId: "unknown",
      rawInput: { command: "echo ok" },
      rawOutput: {
        content: [{ type: "text", text: decoratedOutput }],
        details: { wallTimeMs: 250 },
      },
    });

    expect(generic).toMatchObject({ aggregatedOutput: decoratedOutput });
    expect(generic).not.toHaveProperty("exitCode");
  });

  it("normalizes the recorded OpenCode command completion envelope", () => {
    expect(
      completedDialectCommand({
        dialectId: "opencode",
        rawInput: { command: "echo ok" },
        rawOutput: {
          output: "ok\n",
          metadata: { exit: 0, output: "ok\n", truncated: false },
        },
      }),
    ).toMatchObject({
      type: "commandExecution",
      command: "echo ok",
      status: "completed",
      exitCode: 0,
      aggregatedOutput: "ok\n",
    });
  });

  it("keeps standard content and shared result fields ahead of OpenCode fallbacks", () => {
    expect(
      completedDialectCommand({
        dialectId: "opencode",
        rawInput: { command: "echo protocol" },
        content: [
          {
            type: "content",
            content: { type: "text", text: "protocol content\n" },
          },
        ],
        rawOutput: {
          exit_code: 9,
          stdout: "shared stdout\n",
          output_for_prompt: "shared prompt output\n",
          output: "OpenCode output\n",
          metadata: {
            exit: 0,
            output: "OpenCode metadata output\n",
            truncated: false,
          },
        },
      }),
    ).toMatchObject({
      type: "commandExecution",
      exitCode: 9,
      aggregatedOutput: "protocol content\n",
    });
  });

  it("opens a Cursor task call as a delegation and takes the report's detail", () => {
    const h = startedHarness({ dialectId: "cursor" });

    const opened = h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-task",
        title: "Task: Subagent task",
        kind: "other",
        status: "pending",
        rawInput: { _toolName: "task" },
      }),
    );

    expect(opened[0]).toMatchObject({
      type: "item/started",
      item: {
        type: "delegation",
        childRef: "call-task",
        background: false,
        presentation: { icon: { glyph: "UserRound" } },
      },
    });

    const openedId = startedIdOf(opened);

    expect(
      h.assembler.assemble({
        threadId: THREAD_ID,
        deltas: h.translator.noteDelegationReport(THREAD_ID, {
          toolCallId: "call-task",
          childRef: "78d1cd3b-94d2-4c87-82a2-c83fe54712f1",
          label: "Read README first line",
          detail: "model default",
        }),
      }),
    ).toEqual([
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          id: openedId,
          type: "delegation",
          childRef: "78d1cd3b-94d2-4c87-82a2-c83fe54712f1",
          label: "Read README first line",
        }),
      }),
    ]);

    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "tool_call_update",
          toolCallId: "call-task",
          status: "completed",
          rawOutput: { durationMs: 4764, isBackground: false },
        }),
      ),
    ).toEqual([
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          id: openedId,
          type: "delegation",
          childRef: "78d1cd3b-94d2-4c87-82a2-c83fe54712f1",
          label: "Read README first line",
        }),
      }),
    ]);
  });

  it("ignores a delegation report for a call that already settled", () => {
    const h = startedHarness({ dialectId: "cursor" });
    h.translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-task",
        title: "Task: Subagent task",
        kind: "other",
        status: "completed",
        rawInput: { _toolName: "task" },
      }),
    );

    expect(
      h.translator.noteDelegationReport(THREAD_ID, {
        toolCallId: "call-task",
        childRef: "agent-1",
        label: "Read README first line",
      }),
    ).toEqual([]);
  });

  it("opens a grok spawn_subagent call as a delegation", () => {
    expect(
      startedHarness({ dialectId: "grok" }).translate(
        updateEvent({
          sessionUpdate: "tool_call",
          toolCallId: "call-spawn",
          title: "spawn_subagent",
          status: "pending",
          rawInput: {
            description: "Audit the config loader",
            subagent_type: "explore",
          },
          _meta: {
            "x.ai/tool": { name: "spawn_subagent", kind: "other", version: 1 },
          },
        }),
      )[0],
    ).toMatchObject({
      type: "item/started",
      item: {
        type: "delegation",
        childRef: "call-spawn",
        label: "Audit the config loader",
        background: false,
        presentation: {
          label: {
            pending: "Running subagent",
            completed: "Subagent finished",
          },
          icon: { glyph: "UserRound" },
          title: "Audit the config loader",
          detail: "explore",
        },
      },
    });
  });

  it("keeps an Omnyo-injected tool binding ahead of the dialect", () => {
    const h = startedHarness({ dialectId: "cursor" });
    h.translator.configureInjectedTools([{ name: "AskUserQuestion" }]);
    h.translator.noteInjectedToolCall(THREAD_ID, "AskUserQuestion");
    expect(
      h.translate(
        updateEvent({
          sessionUpdate: "tool_call",
          toolCallId: "call-omnyo",
          title: "MCP: AskUserQuestion",
          kind: "other",
          status: "pending",
          rawInput: { _toolName: "task" },
        }),
      )[0],
    ).toMatchObject({
      type: "item/started",
      item: { type: "toolCall", tool: "AskUserQuestion", server: "omnyo" },
    });
  });
});

describe("acp delta translation (Omnyo-injected tools)", () => {
  const ASK_PRESENTATION = {
    label: { pending: "Asking a question", completed: "Asked a question" },
    icon: { glyph: "MessageQuestion" },
    suppress: true,
  };

  function injectedHarness() {
    const h = startedHarness();
    h.translator.configureInjectedTools([
      { name: "ask_user_question", presentation: ASK_PRESENTATION },
      { name: "omnyo_workflow_run" },
    ]);

    return h;
  }

  it("binds the agent's announced MCP call when the proxy forwards the Omnyo tool call", () => {
    const { translate, translator } = injectedHarness();

    expect(
      translate(
        updateEvent({
          sessionUpdate: "tool_call",
          toolCallId: "mcp-1",
          title: "MCP: tool",
          kind: "other",
          status: "pending",
        }),
      )[0],
    ).toMatchObject({
      type: "item/started",
      item: { type: "toolCall", tool: "other" },
    });

    translator.noteInjectedToolCall(THREAD_ID, "ask_user_question");

    expect(
      completedItems(
        translate(
          updateEvent({
            sessionUpdate: "tool_call_update",
            toolCallId: "mcp-1",
            status: "completed",
          }),
        ),
      )[0],
    ).toMatchObject({
      type: "toolCall",
      server: "omnyo",
      tool: "ask_user_question",
      status: "completed",
      presentation: ASK_PRESENTATION,
    });
  });

  it("holds a proxied call until the agent announces it, and presents an unknown definition generically", () => {
    const { translate, translator } = injectedHarness();
    translator.noteInjectedToolCall(THREAD_ID, "omnyo_workflow_run");
    translator.noteInjectedToolCall(THREAD_ID, "not_configured");

    expect(
      completedItems(
        translate(
          updateEvent({
            sessionUpdate: "tool_call",
            toolCallId: "mcp-2",
            title: "tool",
            status: "completed",
          }),
        ),
      )[0],
    ).toMatchObject({
      type: "toolCall",
      server: "omnyo",
      tool: "omnyo_workflow_run",
      presentation: {
        label: {
          pending: "Running omnyo_workflow_run",
          completed: "Ran omnyo_workflow_run",
        },
        icon: { glyph: "Toolbox" },
      },
    });
    expect(
      completedItems(
        translate(
          updateEvent({
            sessionUpdate: "tool_call",
            toolCallId: "mcp-3",
            title: "tool",
            kind: "other",
            status: "completed",
          }),
        ),
      )[0],
    ).toMatchObject({
      type: "toolCall",
      server: "omnyo",
      tool: "not_configured",
    });
  });

  it("binds by name when the title names the tool, and never binds a command", () => {
    const { translate, translator } = injectedHarness();
    translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "exec-1",
        title: "`sleep 1`",
        kind: "execute",
        status: "pending",
        rawInput: { command: "sleep 1" },
      }),
    );
    expect(
      translate(
        updateEvent({
          sessionUpdate: "tool_call",
          toolCallId: "mcp-4",
          title: "ask_user_question (omnyo-bridge MCP Server)",
          kind: "other",
          status: "pending",
        }),
      )[0],
    ).toMatchObject({
      type: "item/started",
      item: { type: "toolCall", server: "omnyo", tool: "ask_user_question" },
    });

    translator.noteInjectedToolCall(THREAD_ID, "omnyo_workflow_run");
    const settled = completedItems(translate(turnCompletedEvent("end_turn")));
    expect(settled.map((i) => i.type)).toEqual([
      "commandExecution",
      "toolCall",
    ]);
    expect(settled[1]).toMatchObject({ tool: "ask_user_question" });
  });
});

describe("acp delta translation (claudeCode parentToolUseId subagent isolation)", () => {
  it("keeps the main assistant message unsplit and scopes subagent text, reasoning, and tool calls to parentToolCallId", () => {
    const h = createHarness();

    const events = [
      turnStartedEvent(),
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "agent-parent-1",
        title: "Agent",
        kind: "other",
        status: "in_progress",
      }),
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Main part 1. " },
      }),
      updateEvent({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "Subagent thinking." },
        _meta: { claudeCode: { parentToolUseId: "agent-parent-1" } },
      }),
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Subagent part 1. " },
        _meta: { claudeCode: { parentToolUseId: "agent-parent-1" } },
      }),
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "child-read-1",
        title: "Read",
        kind: "read",
        status: "in_progress",
        locations: [{ path: `${SESSION_CWD}/src/a.ts` }],
        _meta: { claudeCode: { parentToolUseId: "agent-parent-1" } },
      }),
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "child-read-1",
        status: "completed",
        _meta: { claudeCode: { parentToolUseId: "agent-parent-1" } },
      }),
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Subagent part 2." },
        _meta: { claudeCode: { parentToolUseId: "agent-parent-1" } },
      }),
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Main part 2." },
      }),
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "agent-parent-1",
        status: "completed",
        rawOutput: "Agent result",
      }),
      turnCompletedEvent("end_turn"),
    ].flatMap((event) => h.translate(event));

    const parentId = h.assembler.getAppItemId(THREAD_ID, "agent-parent-1");
    expect(parentId).toBeDefined();

    const completed = completedItems(events);

    const mainMessages = completed.filter(
      (item) =>
        item.type === "agentMessage" && item.parentToolCallId === undefined,
    );

    expect(mainMessages).toHaveLength(1);
    expect(mainMessages[0]).toMatchObject({
      type: "agentMessage",
      text: "Main part 1. Main part 2.",
    });

    const subagentReasoning = completed.filter(
      (item) => item.type === "reasoning" && item.parentToolCallId === parentId,
    );

    expect(subagentReasoning).toHaveLength(1);
    expect(subagentReasoning[0]).toMatchObject({
      type: "reasoning",
      content: ["Subagent thinking."],
      parentToolCallId: parentId,
    });

    const subagentMessages = completed.filter(
      (
        item,
      ): item is Extract<
        (typeof completed)[number],
        { type: "agentMessage" }
      > => item.type === "agentMessage" && item.parentToolCallId === parentId,
    );

    expect(subagentMessages.map((item) => item.text)).toEqual([
      "Subagent part 1. ",
      "Subagent part 2.",
    ]);

    const subagentRead = completed.find(
      (item) => item.type === "fileRead" && item.parentToolCallId === parentId,
    );

    expect(subagentRead).toMatchObject({
      type: "fileRead",
      path: `${SESSION_CWD}/src/a.ts`,
      status: "completed",
      parentToolCallId: parentId,
    });

    const startedChildRead = events.find(
      (event) =>
        event.type === "item/started" &&
        event.item.type === "fileRead" &&
        event.item.parentToolCallId === parentId,
    );

    expect(startedChildRead).toBeDefined();
  });

  it("isolates concurrent subagents, closes open subagent streams on turn end, and ignores subagent usage updates", () => {
    const h = createHarness();

    const events = [
      turnStartedEvent(),
      updateEvent({
        sessionUpdate: "usage_update",
        used: 1200,
        size: 200_000,
      }),
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "agent-1",
        title: "Agent",
        kind: "other",
        status: "in_progress",
      }),
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "agent-2",
        title: "Agent",
        kind: "other",
        status: "in_progress",
      }),
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "One" },
        _meta: { claudeCode: { parentToolUseId: "agent-1" } },
      }),
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Two" },
        _meta: { claudeCode: { parentToolUseId: "agent-2" } },
      }),
      updateEvent({
        sessionUpdate: "usage_update",
        used: 99_999,
        size: 100_000,
        _meta: { claudeCode: { parentToolUseId: "agent-1" } },
      }),
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "cmd-1",
        title: "Bash",
        kind: "execute",
        status: "in_progress",
        rawInput: { command: "echo hi" },
        _meta: { claudeCode: { parentToolUseId: "agent-1" } },
      }),
      updateEvent({
        sessionUpdate: "tool_call_update",
        toolCallId: "cmd-1",
        status: "in_progress",
        content: [{ type: "content", content: { type: "text", text: "hi\n" } }],
        _meta: { claudeCode: { parentToolUseId: "agent-1" } },
      }),
      turnCompletedEvent("end_turn"),
    ].flatMap((event) => h.translate(event));

    const parent1 = h.assembler.getAppItemId(THREAD_ID, "agent-1");
    const parent2 = h.assembler.getAppItemId(THREAD_ID, "agent-2");
    expect(parent1).toBeDefined();
    expect(parent2).toBeDefined();

    const completed = completedItems(events);
    expect(
      completed.filter(
        (item) =>
          item.type === "agentMessage" && item.parentToolCallId === parent1,
      ),
    ).toMatchObject([{ text: "One", parentToolCallId: parent1 }]);
    expect(
      completed.filter(
        (item) =>
          item.type === "agentMessage" && item.parentToolCallId === parent2,
      ),
    ).toMatchObject([{ text: "Two", parentToolCallId: parent2 }]);
    expect(
      completed.find(
        (item) =>
          item.type === "commandExecution" && item.parentToolCallId === parent1,
      ),
    ).toMatchObject({
      type: "commandExecution",
      status: "completed",
      parentToolCallId: parent1,
    });

    const contextUsages = events.filter(
      (event) => event.type === "thread/contextWindowUsage/updated",
    );

    expect(contextUsages).toHaveLength(1);
    expect(contextUsages[0]).toMatchObject({
      contextWindowUsage: { usedTokens: 1200, modelContextWindow: 200_000 },
    });
  });
});

describe("antigravity quota notice translation", () => {
  function createAntigravityHarness(nowMs = 1_700_000_000_000) {
    return createHarness({ dialectId: "antigravity", now: () => nowMs });
  }

  it("fails the turn with rate-limit errorInfo and blocked rateLimits when Antigravity emits a standalone quota notice", () => {
    const nowMs = 1_700_000_000_000;
    const { translate } = createAntigravityHarness(nowMs);
    translate({
      jsonrpc: "2.0",
      method: ACP_TURN_STARTED_METHOD,
      params: { threadId: THREAD_ID },
    });
    translate(
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Individual quota reached" },
      }),
    );
    translate(
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: " for Claude Opus. Resets in 3h." },
      }),
    );
    const endEvents = translate(turnCompletedEvent("end_turn"));

    expect(endEvents).toContainEqual(
      expect.objectContaining({
        type: "provider/rateLimits/updated",
        rateLimits: {
          providerId: "antigravity",
          status: "blocked",
          kind: "subscription-window",
          windows: [
            {
              providerKey: "individual_quota",
              label: "Individual quota",
              status: "blocked",
              resetsAtMs: nowMs + 3 * 60 * 60 * 1_000,
            },
          ],
          reachedReason: "rate_limit_reached",
          overageStatus: null,
          overageReason: null,
        },
      }),
    );
    expect(endEvents).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        message: "Individual quota reached",
        detail: "Individual quota reached for Claude Opus. Resets in 3h.",
        errorInfo: {
          category: "rate-limit",
          providerCode: "individual_quota_reached",
          httpStatusCode: null,
        },
      }),
    );
    expect(endEvents).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        status: "failed",
      }),
    );
  });

  it("fails the turn with null resetsAtMs when Antigravity quota notice omits reset duration", () => {
    const { translate } = createAntigravityHarness();
    translate({
      jsonrpc: "2.0",
      method: ACP_TURN_STARTED_METHOD,
      params: { threadId: THREAD_ID },
    });
    translate(
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Individual quota reached." },
      }),
    );
    const endEvents = translate(turnCompletedEvent("end_turn"));

    expect(endEvents).toContainEqual(
      expect.objectContaining({
        type: "provider/rateLimits/updated",
        rateLimits: expect.objectContaining({
          status: "blocked",
          kind: "subscription-window",
          windows: [
            expect.objectContaining({
              status: "blocked",
              resetsAtMs: null,
            }),
          ],
        }),
      }),
    );
    expect(endEvents).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        status: "failed",
      }),
    );
  });

  it("does not fail a tool-using Antigravity turn that quotes the quota notice", () => {
    const { translate } = createAntigravityHarness();
    translate({
      jsonrpc: "2.0",
      method: ACP_TURN_STARTED_METHOD,
      params: { threadId: THREAD_ID },
    });
    translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-1",
        title: "Read",
        kind: "read",
        status: "completed",
      }),
    );
    translate(
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: "Individual quota reached. Resets in 3h.",
        },
      }),
    );
    const endEvents = translate(turnCompletedEvent("end_turn"));

    expect(endEvents).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        status: "completed",
      }),
    );
    expect(endEvents.some((event) => event.type === "provider/error")).toBe(
      false,
    );
  });

  it("does not fail an Antigravity turn that discusses or quotes the quota notice in prose", () => {
    const { translate } = createAntigravityHarness();

    for (const reply of [
      'The error says: "Individual quota reached. Resets in 3h."',
      "Individual quota reached means your account hit its usage cap.",
      "> Individual quota reached. Resets in 3h.",
    ]) {
      translate({
        jsonrpc: "2.0",
        method: ACP_TURN_STARTED_METHOD,
        params: { threadId: THREAD_ID },
      });
      translate(
        updateEvent({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: reply },
        }),
      );
      const endEvents = translate(turnCompletedEvent("end_turn"));
      expect(endEvents).toContainEqual(
        expect.objectContaining({
          type: "turn/completed",
          status: "completed",
        }),
      );
    }
  });

  it("does not fail a generic ACP turn with the same text", () => {
    const { translate } = createHarness();
    translate({
      jsonrpc: "2.0",
      method: ACP_TURN_STARTED_METHOD,
      params: { threadId: THREAD_ID },
    });
    translate(
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: "Individual quota reached. Resets in 3h.",
        },
      }),
    );
    const endEvents = translate(turnCompletedEvent("end_turn"));
    expect(endEvents).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        status: "completed",
      }),
    );
  });

  it("fails a mid-turn Antigravity reply when a tool call is followed by a 404 warning banner", () => {
    const { translate } = createAntigravityHarness();
    translate({
      jsonrpc: "2.0",
      method: ACP_TURN_STARTED_METHOD,
      params: { threadId: THREAD_ID },
    });
    translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-1",
        title: "Read",
        kind: "read",
        status: "completed",
      }),
    );
    translate(
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: "\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n",
        },
      }),
    );
    const endEvents = translate(turnCompletedEvent("end_turn"));

    expect(endEvents).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        message: "Provider entity not found",
        detail: "⚠ NOT_FOUND (code 404): Requested entity was not found.",
        errorInfo: {
          category: "unknown",
          providerCode: "NOT_FOUND",
          httpStatusCode: 404,
        },
      }),
    );
    expect(endEvents).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        status: "failed",
      }),
    );
  });

  it("fails a mid-turn Antigravity reply with blocked rateLimits when a tool call is followed by a warning quota banner", () => {
    const nowMs = 1_700_000_000_000;
    const { translate } = createAntigravityHarness(nowMs);
    translate({
      jsonrpc: "2.0",
      method: ACP_TURN_STARTED_METHOD,
      params: { threadId: THREAD_ID },
    });
    translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-1",
        title: "Run",
        kind: "execute",
        status: "completed",
      }),
    );
    translate(
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: "\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 96h51m50s.\n",
        },
      }),
    );
    const endEvents = translate(turnCompletedEvent("end_turn"));

    expect(endEvents).toContainEqual(
      expect.objectContaining({
        type: "provider/rateLimits/updated",
        rateLimits: expect.objectContaining({
          providerId: "antigravity",
          status: "blocked",
          windows: [
            expect.objectContaining({
              providerKey: "individual_quota",
              resetsAtMs: nowMs + ((96 * 60 + 51) * 60 + 50) * 1_000,
            }),
          ],
        }),
      }),
    );
    expect(endEvents).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        message: "Individual quota reached",
        errorInfo: {
          category: "rate-limit",
          providerCode: "individual_quota_reached",
          httpStatusCode: null,
        },
      }),
    );
    expect(endEvents).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        status: "failed",
      }),
    );
  });

  it("fails a mid-turn Antigravity reply when reasoning is followed by a network issue banner", () => {
    const { translate } = createAntigravityHarness();
    translate({
      jsonrpc: "2.0",
      method: ACP_TURN_STARTED_METHOD,
      params: { threadId: THREAD_ID },
    });
    translate(
      updateEvent({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "Checking repository state." },
      }),
    );
    translate(
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: "\n⚠ There was a network issue connecting to the server, please try again.\n",
        },
      }),
    );
    const endEvents = translate(turnCompletedEvent("end_turn"));

    expect(endEvents).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        message: "Provider connection failed",
        errorInfo: {
          category: "connection-failed",
          providerCode: "network_error",
          httpStatusCode: null,
        },
      }),
    );
    expect(endEvents).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        status: "failed",
      }),
    );
  });

  it("fails standalone and mid-turn generic 429 RESOURCE_EXHAUSTED Antigravity banners", () => {
    const banner =
      "\n⚠ RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).\n";

    for (const includeTool of [false, true]) {
      const { translate } = createAntigravityHarness();
      translate({
        jsonrpc: "2.0",
        method: ACP_TURN_STARTED_METHOD,
        params: { threadId: THREAD_ID },
      });

      if (includeTool) {
        translate(
          updateEvent({
            sessionUpdate: "tool_call",
            toolCallId: "call-1",
            title: "Read",
            kind: "read",
            status: "completed",
          }),
        );
      }

      translate(
        updateEvent({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: banner },
        }),
      );
      const endEvents = translate(turnCompletedEvent("end_turn"));

      expect(endEvents).toContainEqual(
        expect.objectContaining({
          type: "provider/error",
          message: "Provider rate limit reached",
          errorInfo: {
            category: "rate-limit",
            providerCode: "RESOURCE_EXHAUSTED",
            httpStatusCode: 429,
          },
        }),
      );
      expect(endEvents).toContainEqual(
        expect.objectContaining({
          type: "turn/completed",
          status: "failed",
        }),
      );
    }
  });

  it("fails an Antigravity turn interrupted mid-stream by a trailing warning banner chunk", () => {
    const { translate } = createAntigravityHarness();
    translate({
      jsonrpc: "2.0",
      method: ACP_TURN_STARTED_METHOD,
      params: { threadId: THREAD_ID },
    });
    translate(
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Here is what I checked so far." },
      }),
    );
    translate(
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: "\n⚠ There was a network issue connecting to the server, please try again.\n",
        },
      }),
    );
    const endEvents = translate(turnCompletedEvent("end_turn"));

    expect(endEvents).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        message: "Provider connection failed",
        errorInfo: {
          category: "connection-failed",
          providerCode: "network_error",
          httpStatusCode: null,
        },
      }),
    );
    expect(endEvents).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        status: "failed",
      }),
    );
  });

  it("completes normally when an earlier warning banner is recovered by later tool calls and final text", () => {
    const { translate } = createAntigravityHarness();
    translate({
      jsonrpc: "2.0",
      method: ACP_TURN_STARTED_METHOD,
      params: { threadId: THREAD_ID },
    });
    translate(
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text: "\n⚠ There was a network issue connecting to the server, please try again.\n",
        },
      }),
    );
    translate(
      updateEvent({
        sessionUpdate: "tool_call",
        toolCallId: "call-recover",
        title: "Read",
        kind: "read",
        status: "completed",
      }),
    );
    translate(
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Finished reconciling all branches." },
      }),
    );
    const endEvents = translate(turnCompletedEvent("end_turn"));

    expect(endEvents).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        status: "completed",
      }),
    );
    expect(endEvents.some((event) => event.type === "provider/error")).toBe(
      false,
    );
  });

  it("classifies Antigravity JSON-RPC error envelopes into structured errorInfo and rateLimits", () => {
    const nowMs = 1_700_000_000_000;

    const h404 = createAntigravityHarness(nowMs);
    h404.translate(turnStartedEvent());

    const events404 = h404.translate(
      rpc("error", {
        threadId: THREAD_ID,
        message: "⚠ NOT_FOUND (code 404): Requested entity was not found.",
      }),
    );

    expect(events404).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        message: "Provider entity not found",
        errorInfo: {
          category: "unknown",
          providerCode: "NOT_FOUND",
          httpStatusCode: 404,
        },
      }),
    );
    expect(events404).toContainEqual(
      expect.objectContaining({ type: "turn/completed", status: "failed" }),
    );

    const hNetwork = createAntigravityHarness(nowMs);
    hNetwork.translate(turnStartedEvent());

    const eventsNetwork = hNetwork.translate(
      rpc("error", {
        threadId: THREAD_ID,
        message:
          "⚠ There was a network issue connecting to the server, please try again.",
      }),
    );

    expect(eventsNetwork).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        message: "Provider connection failed",
        errorInfo: {
          category: "connection-failed",
          providerCode: "network_error",
          httpStatusCode: null,
        },
      }),
    );

    const hQuota = createAntigravityHarness(nowMs);
    hQuota.translate(turnStartedEvent());

    const eventsQuota = hQuota.translate(
      rpc("error", {
        threadId: THREAD_ID,
        message: "⚠ Individual quota reached. Resets in 2h.",
      }),
    );

    expect(eventsQuota).toContainEqual(
      expect.objectContaining({
        type: "provider/rateLimits/updated",
        rateLimits: expect.objectContaining({
          status: "blocked",
          windows: [
            expect.objectContaining({
              resetsAtMs: nowMs + 2 * 3_600_000,
            }),
          ],
        }),
      }),
    );
    expect(eventsQuota).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        message: "Individual quota reached",
        errorInfo: {
          category: "rate-limit",
          providerCode: "individual_quota_reached",
          httpStatusCode: null,
        },
      }),
    );
  });

  it("does not emit no-op thought closes on consecutive assistant chunks", () => {
    const translator = createAcpDeltaTranslator({ cwd: SESSION_CWD });
    const ctx = { threadId: THREAD_ID };

    const first = translator.translateAcpEvent(
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Hello " },
      }),
      ctx,
    );

    const second = translator.translateAcpEvent(
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "world" },
      }),
      ctx,
    );

    expect(
      [...first, ...second].some(
        (delta) =>
          delta.kind === "item.textClose" && delta.channel === "reasoningText",
      ),
    ).toBe(false);

    const thought = translator.translateAcpEvent(
      updateEvent({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "thinking" },
      }),
      ctx,
    );

    const afterThought = translator.translateAcpEvent(
      updateEvent({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "!" },
      }),
      ctx,
    );

    expect(
      thought.some(
        (delta) =>
          delta.kind === "item.textDelta" && delta.channel === "reasoningText",
      ),
    ).toBe(true);
    expect(
      afterThought.some(
        (delta) =>
          delta.kind === "item.textClose" && delta.channel === "reasoningText",
      ),
    ).toBe(true);
  });
});
