import { describe, expect, it } from "vitest";
import {
  encodeClientTurnRequestIdNumber,
  LOCAL_WORKFLOW_TASK_TYPE,
  THREAD_CONTEXT_CLEAR_OPERATION,
  type JsonObject,
  type ThreadEventItemType,
  type ThreadEventType,
} from "@omnyo/domain";
import {
  advanceThreadPruning,
  createThread,
  deleteThreadEventSuffixInTransaction,
  getLatestStoredRateLimitsEvent,
  getLatestThreadSequence,
  noopNotifier,
} from "@omnyo/db";
import { pruneThreadEventHistory } from "../../../src/services/system/event-pruning.js";
import {
  clearTimelineOrderingContextCache,
  getTimelineGroupingContext,
} from "../../../src/services/threads/timeline-context-order.js";
import type { ThreadTimelinePageRequest } from "../../../src/services/threads/timeline-pagination.js";
import {
  countTimelineSelectionMemoEntries,
  TIMELINE_SELECTION_MEMO_MAX_ENTRIES,
} from "../../../src/services/threads/timeline-selection-memo.js";
import { createTestProviderRegistry } from "../../helpers/provider-registry.js";
import {
  appendRows as append,
  createRandom,
  PROVIDER_THREAD_ID as providerThreadId,
  withTestThread,
  type Random,
  type RowSpec,
  type TestThread,
} from "../../helpers/timeline-cache-fixture.js";
import {
  buildRouteTimelinePage,
  clearCrossBuildTimelineCaches,
  selectionWasReused,
  type BuiltTimelinePage,
  type TimelineVariant,
} from "../../provider-corpus/corpus-harness.js";

interface BuildArgs {
  eventBudget: number;
  includeDiagnosticOperations: boolean;
  maxSeq?: number;
  page: ThreadTimelinePageRequest;
  variant: TimelineVariant;
}

interface ClosedTurn {
  commandId: string | null;
  messageId: string | null;
  turnId: string;
}

interface SessionState {
  closedTurns: ClosedTurn[];
  itemCounter: number;
  lastCommandId: string | null;
  lastMessageId: string | null;
  openCommandId: string | null;
  openMessage: { id: string; text: string } | null;
  openReasoningId: string | null;
  openTaskId: string | null;
  openToolCallId: string | null;
  openTurnId: string | null;
  requestCounter: number;
  turnCounter: number;
}

const SEEDS = 5;

const STEPS = 70;

const execution = {
  model: "gpt-5",
  serviceTier: "default",
  reasoningLevel: "medium",
  permissionMode: "full",
  source: "client/turn/requested",
} as const;

const registry = await createTestProviderRegistry();

function userRequest(value: number, target: JsonObject, text: string): RowSpec {
  return {
    data: {
      direction: "outbound",
      source: "tell",
      initiator: "user",
      request: { method: "turn/start", params: {} },
      requestId: encodeClientTurnRequestIdNumber({ value }),
      senderThreadId: null,
      input: [{ type: "text", text, mentions: [] }],
      target,
      execution,
    },
    type: "client/turn/requested",
  };
}

function acceptedInput(value: number, turnId: string): RowSpec {
  return {
    data: { clientRequestId: encodeClientTurnRequestIdNumber({ value }) },
    turnId,
    type: "turn/input/accepted",
  };
}

function itemRow(
  type: "item/started" | "item/completed",
  turnId: string,
  item: JsonObject & { id: string; type: ThreadEventItemType },
  parentToolCallId: string | null = null,
): RowSpec {
  return {
    data: {
      item: parentToolCallId === null ? item : { ...item, parentToolCallId },
    },
    itemId: item.id,
    itemKind: item.type,
    parentToolCallId,
    turnId,
    type,
  };
}

function deltaRow(
  type: ThreadEventType,
  turnId: string,
  itemId: string,
  delta: string,
): RowSpec {
  return { data: { itemId, delta }, itemId, turnId, type };
}

function messageDelta(turnId: string, itemId: string, delta: string): RowSpec {
  return deltaRow("item/agentMessage/delta", turnId, itemId, delta);
}

function messageStarted(turnId: string, id: string): RowSpec {
  return itemRow("item/started", turnId, {
    id,
    text: "",
    type: "agentMessage",
  });
}

function agentToolCall(
  type: "item/started" | "item/completed",
  turnId: string,
  id: string,
): RowSpec {
  return itemRow(type, turnId, {
    arguments: { prompt: "Investigate" },
    id,
    ...(type === "item/started"
      ? { status: "pending" }
      : { result: "done", status: "completed" }),
    tool: "Agent",
    type: "toolCall",
  });
}

function childCommand(
  turnId: string,
  id: string,
  parentToolCallId: string,
): RowSpec {
  return itemRow(
    "item/completed",
    turnId,
    {
      aggregatedOutput: "child output\n",
      approvalStatus: null,
      command: "echo child",
      cwd: "/tmp/memo",
      exitCode: 0,
      id,
      status: "completed",
      type: "commandExecution",
    },
    parentToolCallId,
  );
}

function workflowTask(id: string, completed: boolean) {
  return {
    description: "workflow",
    id,
    skipTranscript: false,
    status: completed ? "completed" : "pending",
    taskStatus: completed ? "completed" : "running",
    taskType: LOCAL_WORKFLOW_TASK_TYPE,
    type: "backgroundTask",
    workflowName: "workflow",
  } as const;
}

function workflowTaskUpdate(id: string, completed: boolean): RowSpec {
  return {
    data: { item: workflowTask(id, completed) },
    itemId: id,
    itemKind: "backgroundTask",
    providerThreadId,
    type: completed
      ? "item/backgroundTask/completed"
      : "item/backgroundTask/progress",
  };
}

function contextUsage(
  turnId: string,
  usedTokens: number,
  parentToolCallId: string | null = null,
): RowSpec {
  return {
    data: {
      contextWindowUsage: {
        estimated: false,
        modelContextWindow: 200_000,
        usedTokens,
      },
    },
    parentToolCallId,
    turnId,
    type: "thread/contextWindowUsage/updated",
  };
}

function completeTurn(
  state: SessionState,
  turnId: string,
  status = "completed",
): RowSpec {
  closeTurn(state, turnId);

  return { data: { status }, turnId, type: "turn/completed" };
}

function startTurn(state: SessionState): RowSpec[] {
  state.turnCounter += 1;
  state.requestCounter += 1;
  const turnId = `turn-${state.turnCounter}`;
  state.openTurnId = turnId;
  state.openMessage = null;
  state.openReasoningId = null;
  state.openCommandId = null;
  state.openToolCallId = null;
  state.lastCommandId = null;
  state.lastMessageId = null;

  return [
    userRequest(
      state.requestCounter,
      state.turnCounter === 1 ? { kind: "thread-start" } : { kind: "new-turn" },
      `User message ${state.turnCounter}`,
    ),
    { data: {}, turnId, type: "turn/started" },
    acceptedInput(state.requestCounter, turnId),
  ];
}

function nextItemId(state: SessionState, prefix: string): string {
  state.itemCounter += 1;

  return `${prefix}-${state.itemCounter}`;
}

function closeTurn(state: SessionState, turnId: string): void {
  state.closedTurns.push({
    commandId: state.lastCommandId,
    messageId: state.lastMessageId,
    turnId,
  });
  state.openTurnId = null;
}

function lateDeltaRows(state: SessionState, random: Random): RowSpec[] {
  const closed =
    state.closedTurns[Math.floor(random() * state.closedTurns.length)];

  if (closed === undefined) return [];

  if (closed.commandId !== null && random() < 0.6) {
    return [
      deltaRow(
        "item/commandExecution/outputDelta",
        closed.turnId,
        closed.commandId,
        "late output\n",
      ),
    ];
  }

  return [
    messageDelta(
      closed.turnId,
      closed.messageId ?? nextItemId(state, "late-message"),
      random() < 0.5 ? "late line\n" : "late word ",
    ),
  ];
}

function contextClear(operationId: string): RowSpec {
  return {
    data: {
      operation: THREAD_CONTEXT_CLEAR_OPERATION,
      operationId,
      status: "completed",
      message: "Fresh context",
    },
    type: "system/operation",
  };
}

function randomSessionRows(state: SessionState, random: Random): RowSpec[] {
  const turnId = state.openTurnId;
  const outOfOrder = random();

  if (outOfOrder < 0.05 && state.closedTurns.length > 0) {
    return lateDeltaRows(state, random);
  }

  if (outOfOrder < 0.08) {
    const turnNumber = state.turnCounter + 1;

    return [
      messageDelta(
        `turn-${turnNumber}`,
        `early-message-${turnNumber}`,
        "early ",
      ),
    ];
  }

  if (turnId === null) {
    if (random() < 0.1) {
      return [contextClear(`clear-${state.itemCounter}`)];
    }

    return startTurn(state);
  }

  const choice = random();

  if (choice < 0.34) {
    const rows: RowSpec[] = [];

    if (state.openMessage === null) {
      state.openMessage = { id: nextItemId(state, "message"), text: "" };
      state.lastMessageId = state.openMessage.id;
      rows.push(messageStarted(turnId, state.openMessage.id));
    }

    const count = 1 + Math.floor(random() * 3);

    for (let index = 0; index < count; index += 1) {
      const delta = random() < 0.3 ? `line ${index}\n` : `word${index} `;
      state.openMessage.text += delta;
      rows.push(messageDelta(turnId, state.openMessage.id, delta));
    }

    return rows;
  }

  if (choice < 0.4 && state.openMessage !== null) {
    const message = state.openMessage;
    state.openMessage = null;

    return [
      itemRow("item/completed", turnId, {
        id: message.id,
        text: message.text,
        type: "agentMessage",
      }),
    ];
  }

  if (choice < 0.48) {
    const rows: RowSpec[] = [];

    if (state.openReasoningId === null) {
      state.openReasoningId = nextItemId(state, "reasoning");
      rows.push(
        itemRow("item/started", turnId, {
          content: [],
          id: state.openReasoningId,
          summary: [],
          type: "reasoning",
        }),
      );
    }

    rows.push(
      deltaRow(
        random() < 0.5
          ? "item/reasoning/textDelta"
          : "item/reasoning/summaryTextDelta",
        turnId,
        state.openReasoningId,
        "thinking ",
      ),
    );

    if (random() < 0.2) {
      rows.push(
        itemRow("item/completed", turnId, {
          content: ["thinking"],
          id: state.openReasoningId,
          summary: ["summary"],
          type: "reasoning",
        }),
      );
      state.openReasoningId = null;
    }

    return rows;
  }

  if (choice < 0.56) {
    const rows: RowSpec[] = [];

    const command = {
      approvalStatus: null,
      command: "pnpm test",
      cwd: "/tmp/memo",
      type: "commandExecution",
    } as const;

    if (state.openCommandId === null) {
      state.openCommandId = nextItemId(state, "command");
      state.lastCommandId = state.openCommandId;
      rows.push(
        itemRow("item/started", turnId, {
          ...command,
          id: state.openCommandId,
          status: "pending",
        }),
      );
    }

    rows.push(
      deltaRow(
        "item/commandExecution/outputDelta",
        turnId,
        state.openCommandId,
        "ok\n",
      ),
    );

    if (random() < 0.3) {
      rows.push(
        itemRow("item/completed", turnId, {
          ...command,
          aggregatedOutput: "ok\n",
          exitCode: 0,
          id: state.openCommandId,
          status: "completed",
        }),
      );
      state.openCommandId = null;
    }

    return rows;
  }

  if (choice < 0.64) {
    if (state.openToolCallId === null) {
      state.openToolCallId = nextItemId(state, "agent");

      return [agentToolCall("item/started", turnId, state.openToolCallId)];
    }

    const toolCallId = state.openToolCallId;
    const roll = random();

    if (roll < 0.35) {
      return [
        {
          data: { itemId: toolCallId, message: "working" },
          itemId: toolCallId,
          turnId,
          type: "item/toolCall/progress",
        },
      ];
    }

    if (roll < 0.75) {
      return [childCommand(turnId, nextItemId(state, "child"), toolCallId)];
    }

    state.openToolCallId = null;

    return [agentToolCall("item/completed", turnId, toolCallId)];
  }

  if (choice < 0.7) {
    state.requestCounter += 1;

    return [
      userRequest(
        state.requestCounter,
        { kind: "steer", expectedTurnId: turnId },
        `Steer ${state.requestCounter}`,
      ),
      acceptedInput(state.requestCounter, turnId),
    ];
  }

  if (choice < 0.8) {
    const roll = random();

    if (roll < 0.4) {
      return [contextUsage(turnId, state.itemCounter * 10)];
    }

    if (roll < 0.7) {
      const breakdown = {
        cachedInputTokens: 0,
        inputTokens: 10,
        outputTokens: 5,
        reasoningOutputTokens: 0,
        totalTokens: 15,
      };

      return [
        {
          data: {
            tokenUsage: {
              last: breakdown,
              modelContextWindow: 200_000,
              total: breakdown,
            },
          },
          turnId,
          type: "thread/tokenUsage/updated",
        },
      ];
    }

    return [
      { data: { diff: "diff --git" }, turnId, type: "turn/diff/updated" },
    ];
  }

  if (choice < 0.86) {
    if (state.openTaskId === null) {
      state.openTaskId = `task:${nextItemId(state, "wf")}`;

      return [
        itemRow("item/started", turnId, workflowTask(state.openTaskId, false)),
      ];
    }

    const taskId = state.openTaskId;
    const completed = random() < 0.4;

    if (completed) state.openTaskId = null;

    return [workflowTaskUpdate(taskId, completed)];
  }

  if (choice < 0.93) {
    return [completeTurn(state, turnId)];
  }

  closeTurn(state, turnId);

  return [
    { data: { reason: "manual-stop" }, type: "system/thread/interrupted" },
  ];
}

function expectWarmEqualsCold(
  testThread: TestThread,
  args: BuildArgs,
  label: string,
): BuiltTimelinePage {
  const build = (db: TestThread["db"]) =>
    buildRouteTimelinePage({
      ...args,
      db,
      registry,
      thread: testThread.thread,
    });

  const warm = build(testThread.db);
  clearCrossBuildTimelineCaches(testThread.coldDb);
  clearTimelineOrderingContextCache(testThread.coldDb);
  const cold = build(testThread.coldDb);
  expect(selectionWasReused(cold.profile)).toBe(false);
  expect(JSON.stringify(warm.response), label).toBe(
    JSON.stringify(cold.response),
  );

  const profileSummary = ({ profile }: BuiltTimelinePage) => ({
    eventDataBytes: profile.eventDataBytes,
    eventRowCount: profile.eventRowCount,
    selectionStrategy: profile.selectionStrategy,
  });

  expect(profileSummary(warm), label).toEqual(profileSummary(cold));

  return warm;
}

function walkOlderPages(
  testThread: TestThread,
  latest: BuiltTimelinePage,
  args: BuildArgs,
  label: string,
): void {
  let page = latest;

  for (let depth = 0; depth < 10; depth += 1) {
    const cursor = page.response.timelinePage.olderCursor;

    if (!page.response.timelinePage.hasOlderRows || cursor === null) return;
    page = expectWarmEqualsCold(
      testThread,
      {
        ...args,
        page: {
          beforeCursor: cursor,
          kind: "older",
          segmentLimit: args.page.segmentLimit,
        },
      },
      `${label} older ${depth}`,
    );
  }
}

function initialState(): SessionState {
  return {
    closedTurns: [],
    itemCounter: 0,
    lastCommandId: null,
    lastMessageId: null,
    openCommandId: null,
    openMessage: null,
    openReasoningId: null,
    openTaskId: null,
    openToolCallId: null,
    openTurnId: null,
    requestCounter: 0,
    turnCounter: 0,
  };
}

function latestArgs(
  variant: TimelineVariant,
  includeDiagnosticOperations = false,
): BuildArgs {
  return {
    eventBudget: 20,
    includeDiagnosticOperations,
    page: { kind: "latest", segmentLimit: 3 },
    variant,
  };
}

const singleSegmentArgs: BuildArgs = {
  eventBudget: 200,
  includeDiagnosticOperations: false,
  page: { kind: "latest", segmentLimit: 1 },
  variant: "default",
};

function goalRow(threadId: string, objective: string): RowSpec {
  return {
    data: {
      threadId,
      providerThreadId,
      objective,
      status: "active",
      tokenBudget: null,
      tokensUsed: 1,
      timeUsedSeconds: 1,
    },
    providerThreadId,
    type: "thread/goal/updated",
  };
}

function planStepsRow(turnId: string, id: string, step: string): RowSpec {
  return itemRow("item/completed", turnId, {
    type: "planSteps",
    id,
    steps: [
      { step, status: "active" },
      { step: `${step} docs`, status: "pending" },
    ],
    status: "completed",
  });
}

function pruneUsageSnapshots(testThread: TestThread): void {
  for (let pass = 0; pass < 100; pass += 1) {
    if (
      advanceThreadPruning(testThread.db, "usage").action === "cycle-complete"
    )
      return;
  }

  throw new Error("Usage pruning did not finish a cycle");
}

describe("latest timeline selection memo", () => {
  it("keeps account updates out of the timeline budget and preserves the latest limit", () => {
    withTestThread((testThread) => {
      const args = latestArgs("default");
      append(testThread, [
        ...startTurn(initialState()),
        messageStarted("turn-1", "message-1"),
        messageDelta("turn-1", "message-1", "Before"),
      ]);
      const initial = expectWarmEqualsCold(testThread, args, "before updates");

      const snapshot = (status: "allowed" | "blocked"): RowSpec => ({
        type: "provider/rateLimits/updated",
        providerThreadId,
        data: {
          rateLimits: {
            providerId: "codex",
            status,
            kind: "subscription-window",
            windows: [],
            reachedReason: status === "blocked" ? "rate_limit_reached" : null,
            overageStatus: null,
            overageReason: null,
          },
        },
      });

      const blocked = snapshot("blocked");

      const maxSeq = append(testThread, [
        ...Array.from({ length: 128 }, () => snapshot("allowed")),
        blocked,
        messageDelta("turn-1", "message-1", " and after\n"),
      ]);

      const next = expectWarmEqualsCold(testThread, args, "after updates");
      expect(selectionWasReused(next.profile)).toBe(true);
      expect(next.profile.eventRowCount).toBe(
        initial.profile.eventRowCount + 1,
      );
      expect(next.response.maxSeq).toBe(maxSeq);
      expect(JSON.stringify(next.response)).toContain("Before and after");
      expect(
        getLatestStoredRateLimitsEvent(testThread.db, {
          threadId: testThread.thread.id,
        }),
      ).toMatchObject({
        sequence: maxSeq - 1,
        data: JSON.stringify(blocked.data),
      });
    });
  });

  it("decodes a long completed turn once across empty window retries", () => {
    withTestThread((testThread) => {
      const thread = { ...testThread.thread, status: "idle" as const };
      const turnId = "root";
      const text = "a line.\n";
      const chunks = 4_096;

      const rows: RowSpec[] = [
        { type: "turn/started", turnId },
        ...Array.from({ length: 4 }, (_, i) =>
          itemRow("item/completed", turnId, {
            id: `cmd-${i}`,
            type: "commandExecution",
            command: "printf synthetic",
            cwd: "/tmp/memo",
            status: "completed",
            approvalStatus: null,
            aggregatedOutput: `synthetic-${i}`,
            exitCode: 0,
          }),
        ),
        messageStarted(turnId, "message"),
        ...Array.from({ length: chunks }, () =>
          messageDelta(turnId, "message", text),
        ),
        itemRow("item/completed", turnId, {
          id: "message",
          type: "agentMessage",
          text: text.repeat(chunks),
        }),
        { type: "turn/completed", turnId, data: { status: "completed" } },
      ];

      append(testThread, rows);

      const build = (eventBudget: number) =>
        buildRouteTimelinePage({
          ...latestArgs("default"),
          thread,
          db: testThread.db,
          registry,
          eventBudget,
        });

      const page = build(1_500);
      expect(page.profile.eventRowCount).toBe(rows.length * 3);
      expect(page.profile.decodedEventCount).toBe(rows.length);
      expect(page.response.rows.length).toBeGreaterThan(0);
      expect(page.response.rows).toEqual(build(rows.length + 1).response.rows);
    });
  });

  it("decodes only appended root text while preserving the cold response and prior snapshots", () => {
    withTestThread((testThread) => {
      const args = {
        ...latestArgs("default"),
        eventBudget: 1_500,
      };

      append(testThread, [
        ...startTurn(initialState()),
        messageStarted("turn-1", "message-1"),
        ...Array.from({ length: 2_048 }, () =>
          messageDelta("turn-1", "message-1", "A complete line.\n"),
        ),
      ]);

      const initial = expectWarmEqualsCold(
        testThread,
        args,
        "initial long turn",
      );

      const retained = [
        { response: initial.response, json: JSON.stringify(initial.response) },
      ];

      expect(initial.profile.decodedEventCount).toBeGreaterThan(2_048);

      const unchanged = expectWarmEqualsCold(
        testThread,
        args,
        "unchanged head",
      );

      expect(unchanged.response).toEqual(initial.response);
      expect(unchanged.profile.decodedEventCount).toBe(0);
      expect(selectionWasReused(unchanged.profile)).toBe(true);

      for (const chunk of ["partial", " tail\n", "next\n", "unfinished"]) {
        append(testThread, [messageDelta("turn-1", "message-1", chunk)]);
        const tick = expectWarmEqualsCold(testThread, args, chunk);
        expect(selectionWasReused(tick.profile)).toBe(true);
        expect(tick.profile.decodedEventCount).toBeLessThanOrEqual(2);

        for (const previous of retained) {
          expect(JSON.stringify(previous.response)).toBe(previous.json);
        }

        retained.push({
          response: tick.response,
          json: JSON.stringify(tick.response),
        });
      }
    });
  });

  it("retains incomplete buffers and command reset semantics without changing delivered snapshots", () => {
    withTestThread((testThread) => {
      const args = latestArgs("nested");
      append(testThread, [
        ...startTurn(initialState()),
        messageStarted("turn-1", "message-1"),
        itemRow("item/started", "turn-1", {
          approvalStatus: null,
          command: "printf output",
          cwd: "/tmp/memo",
          id: "command-1",
          status: "pending",
          type: "commandExecution",
        }),
        messageDelta("turn-1", "message-1", "visible\n"),
        deltaRow(
          "item/commandExecution/outputDelta",
          "turn-1",
          "command-1",
          "old output\n",
        ),
      ]);
      const first = expectWarmEqualsCold(testThread, args, "initial buffers");

      const retained = [
        { response: first.response, json: JSON.stringify(first.response) },
      ];

      const batches: RowSpec[][] = [
        [messageDelta("turn-1", "message-1", "partial")],
        [
          deltaRow(
            "item/commandExecution/outputDelta",
            "turn-1",
            "command-1",
            "old suffix",
          ),
        ],
        [
          {
            ...deltaRow(
              "item/commandExecution/outputDelta",
              "turn-1",
              "command-1",
              "replacement\n",
            ),
            data: { itemId: "command-1", delta: "replacement\n", reset: true },
          },
        ],
        [messageDelta("turn-1", "message-1", " line\n")],
        [
          itemRow("item/completed", "turn-1", {
            id: "message-1",
            type: "agentMessage",
            text: "corrected final text",
          }),
        ],
        [
          deltaRow(
            "item/commandExecution/outputDelta",
            "turn-1",
            "command-1",
            "last line\n",
          ),
        ],
        [
          itemRow("item/completed", "turn-1", {
            approvalStatus: null,
            command: "printf output",
            cwd: "/tmp/memo",
            id: "command-1",
            status: "completed",
            exitCode: 0,
            aggregatedOutput: "replacement\nlast line\n",
            type: "commandExecution",
          }),
        ],
        [
          {
            data: { status: "completed" },
            turnId: "turn-1",
            type: "turn/completed",
          },
        ],
      ];

      for (const [index, batch] of batches.entries()) {
        append(testThread, batch);

        const tick = expectWarmEqualsCold(
          testThread,
          args,
          `buffer batch ${index}`,
        );

        for (const previous of retained) {
          expect(JSON.stringify(previous.response)).toBe(previous.json);
        }

        retained.push({
          response: tick.response,
          json: JSON.stringify(tick.response),
        });
      }
    });
  });

  it("rebuilds accepted and rejected steer context before resuming root deltas", () => {
    withTestThread((testThread) => {
      const args = latestArgs("default");
      append(testThread, [
        ...startTurn(initialState()),
        messageStarted("turn-1", "message-1"),
        messageDelta("turn-1", "message-1", "first\n"),
      ]);
      expectWarmEqualsCold(testThread, args, "before steers");

      const batches: RowSpec[][] = [
        [
          userRequest(
            2,
            { kind: "steer", expectedTurnId: "turn-1" },
            "Accepted steer",
          ),
        ],
        [acceptedInput(2, "turn-1")],
        [messageDelta("turn-1", "message-1", "after accepted\n")],
        [
          userRequest(
            3,
            { kind: "steer", expectedTurnId: "turn-1" },
            "Rejected steer",
          ),
        ],
        [
          {
            type: "client/turn/rejected",
            data: {
              requestId: encodeClientTurnRequestIdNumber({ value: 3 }),
              reason: "command_failed",
              message: "The steer was rejected",
            },
          },
        ],
        [messageDelta("turn-1", "message-1", "after rejected\n")],
        [
          {
            ...messageDelta("turn-1", "message-1", "nested\n"),
            parentToolCallId: "agent-1",
          },
        ],
        [messageDelta("turn-1", "message-1", "after nested\n")],
      ];

      for (const [index, batch] of batches.entries()) {
        append(testThread, batch);
        expectWarmEqualsCold(testThread, args, `steer batch ${index}`);
      }
    });
  });

  it("keeps projection options isolated when alternating variants around root appends", () => {
    withTestThread((testThread) => {
      append(testThread, [
        ...startTurn(initialState()),
        messageStarted("turn-1", "message-1"),
        messageDelta("turn-1", "message-1", "first\n"),
        itemRow("item/started", "turn-1", {
          id: "reasoning-1",
          type: "reasoning",
          content: [],
          summary: [],
        }),
      ]);

      for (let index = 0; index < 4; index += 1) {
        append(testThread, [
          messageDelta("turn-1", "message-1", `line ${index}\n`),
        ]);

        for (const variant of ["default", "nested"] as const) {
          for (const diagnostics of [false, true]) {
            expectWarmEqualsCold(
              testThread,
              latestArgs(variant, diagnostics),
              `${index} ${variant} ${diagnostics}`,
            );
          }
        }
      }
    });
  });

  it("matches a cold build over randomized streaming, out-of-order deltas, rewrites, prunes and context clears", () => {
    let reused = 0;
    let rebuilt = 0;

    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const random = createRandom(seed);
      withTestThread((testThread) => {
        const state = initialState();

        for (let step = 0; step < STEPS; step += 1) {
          const roll = random();

          const latest = getLatestThreadSequence(testThread.db, {
            threadId: testThread.thread.id,
          });

          if (step > 8 && roll < 0.05) {
            testThread.db.transaction((tx) => {
              deleteThreadEventSuffixInTransaction(tx, {
                cutoffSequence: Math.max(1, latest - Math.floor(random() * 3)),
                oldMaxSequence: latest,
                threadId: testThread.thread.id,
              });
            });
            Object.assign(state, {
              ...initialState(),
              closedTurns: state.closedTurns,
              itemCounter: state.itemCounter,
              requestCounter: state.requestCounter,
              turnCounter: state.turnCounter,
            });
          } else if (step > 8 && roll < 0.1) {
            pruneThreadEventHistory(
              { db: testThread.db },
              { mode: "active", threadId: testThread.thread.id },
            );
            pruneUsageSnapshots(testThread);
          } else {
            append(testThread, randomSessionRows(state, random));
          }

          const label = JSON.stringify({ seed, step });
          const includeDiagnosticOperations = random() < 0.2;

          const warm = expectWarmEqualsCold(
            testThread,
            latestArgs("default", includeDiagnosticOperations),
            label,
          );

          if (selectionWasReused(warm.profile)) {
            reused += 1;
          } else {
            rebuilt += 1;
          }

          expectWarmEqualsCold(
            testThread,
            latestArgs("nested", includeDiagnosticOperations),
            `${label} nested`,
          );

          if (step % 10 === 9) {
            walkOlderPages(
              testThread,
              warm,
              latestArgs("default", includeDiagnosticOperations),
              label,
            );
          }
        }
      });
    }

    expect(reused).toBeGreaterThan(SEEDS * 10);
    expect(rebuilt).toBeGreaterThan(SEEDS * 15);
  }, 120_000);

  it("reuses the selection for root deltas and rebuilds for lifecycle rows", () => {
    withTestThread((testThread) => {
      const args = latestArgs("default");
      append(testThread, [
        ...startTurn(initialState()),
        messageStarted("turn-1", "message-1"),
      ]);
      const initial = expectWarmEqualsCold(testThread, args, "initial");
      expect(selectionWasReused(initial.profile)).toBe(false);

      append(testThread, [
        messageDelta("turn-1", "message-1", "Hello"),
        messageDelta("turn-1", "message-1", " world\n"),
        contextUsage("turn-1", 12),
      ]);
      const delta = expectWarmEqualsCold(testThread, args, "delta");
      expect(selectionWasReused(delta.profile)).toBe(true);

      const nested = expectWarmEqualsCold(
        testThread,
        latestArgs("nested"),
        "nested at the same sequence",
      );

      expect(selectionWasReused(nested.profile)).toBe(true);

      append(testThread, [
        itemRow("item/started", "turn-1", {
          approvalStatus: null,
          command: "ls",
          cwd: "/tmp/memo",
          id: "command-1",
          status: "pending",
          type: "commandExecution",
        }),
      ]);
      const lifecycle = expectWarmEqualsCold(testThread, args, "lifecycle");
      expect(selectionWasReused(lifecycle.profile)).toBe(false);

      append(testThread, [
        deltaRow(
          "item/commandExecution/outputDelta",
          "turn-1",
          "command-1",
          "file\n",
        ),
      ]);
      const outputDelta = expectWarmEqualsCold(testThread, args, "output");
      expect(selectionWasReused(outputDelta.profile)).toBe(true);

      append(testThread, [
        {
          ...messageDelta("turn-1", "message-1", "nested"),
          parentToolCallId: "agent-1",
        },
      ]);
      const parented = expectWarmEqualsCold(testThread, args, "parented");
      expect(selectionWasReused(parented.profile)).toBe(false);
    });
  });

  it("rebuilds when a root delta arrives for an earlier turn outside the latest window", () => {
    withTestThread((testThread) => {
      const state = initialState();
      const args = latestArgs("default");
      append(testThread, [
        ...startTurn(state),
        messageStarted("turn-1", "message-1"),
        messageDelta("turn-1", "message-1", "old\n"),
        messageDelta("turn-1", "message-1", "partial"),
        completeTurn(state, "turn-1", "interrupted"),
        ...startTurn(state),
        messageStarted("turn-2", "message-2"),
        ...Array.from({ length: 40 }, (_, index) =>
          messageDelta("turn-2", "message-2", `w${index}\n`),
        ),
      ]);
      const before = expectWarmEqualsCold(testThread, args, "before");
      expect(before.response.timelinePage.returnedSegmentCount).toBe(1);
      append(testThread, [messageDelta("turn-2", "message-2", "tick\n")]);
      const tick = expectWarmEqualsCold(testThread, args, "tick");
      expect(selectionWasReused(tick.profile)).toBe(true);

      append(testThread, [messageDelta("turn-1", "message-1", " late\n")]);
      const late = expectWarmEqualsCold(testThread, args, "late delta");
      expect(selectionWasReused(late.profile)).toBe(false);
      append(testThread, [
        deltaRow(
          "item/commandExecution/outputDelta",
          "turn-1",
          "command-9",
          "late output\n",
        ),
      ]);

      const fetchedLate = expectWarmEqualsCold(
        testThread,
        args,
        "late delta for a fetched turn",
      );

      expect(selectionWasReused(fetchedLate.profile)).toBe(false);
    });
  });

  it("rebuilds when deltas arrive before their turn/started", () => {
    withTestThread((testThread) => {
      const args = latestArgs("default");
      append(testThread, [
        ...startTurn(initialState()),
        messageStarted("turn-1", "message-1"),
        messageDelta("turn-1", "message-1", "one\n"),
      ]);
      expectWarmEqualsCold(testThread, args, "initial");
      append(testThread, [messageDelta("turn-1", "message-1", "two\n")]);
      const tick = expectWarmEqualsCold(testThread, args, "tick");
      expect(selectionWasReused(tick.profile)).toBe(true);

      append(testThread, [messageDelta("turn-2", "message-9", "early\n")]);
      const early = expectWarmEqualsCold(testThread, args, "early delta");
      expect(selectionWasReused(early.profile)).toBe(false);
      append(testThread, [messageDelta("turn-2", "message-9", "again\n")]);
      const earlyAgain = expectWarmEqualsCold(testThread, args, "early again");
      expect(selectionWasReused(earlyAgain.profile)).toBe(false);

      append(testThread, [{ turnId: "turn-2", type: "turn/started" }]);
      expectWarmEqualsCold(testThread, args, "late started");
    });
  });

  it("rebuilds a snapshot below the head without leaking later head state, and reuses at the head", () => {
    withTestThread((testThread) => {
      const state = initialState();
      append(testThread, [
        ...startTurn(state),
        goalRow(testThread.thread.id, "first goal"),
        contextUsage("turn-1", 100),
        planStepsRow("turn-1", "plan-1", "Ship it"),
        itemRow("item/started", "turn-1", workflowTask("task:wf-1", false)),
        messageStarted("turn-1", "message-1"),
        messageDelta("turn-1", "message-1", "one\n"),
        itemRow("item/completed", "turn-1", {
          id: "message-1",
          text: "one\n",
          type: "agentMessage",
        }),
        completeTurn(state, "turn-1"),
        ...startTurn(state),
        messageStarted("turn-2", "message-2"),
        messageDelta("turn-2", "message-2", "two\n"),
      ]);

      const initial = expectWarmEqualsCold(
        testThread,
        singleSegmentArgs,
        "initial",
      );

      expect({
        goal: initial.response.goal?.objective,
        todos: initial.response.pendingTodos?.items.map((item) => item.text),
        workflows: initial.response.activeWorkflows.map((row) => row.itemId),
      }).toEqual({
        goal: "first goal",
        todos: ["Ship it", "Ship it docs"],
        workflows: ["task:wf-1"],
      });

      const laggingSeq = append(testThread, [
        messageDelta("turn-2", "message-2", "three\n"),
      ]);

      const savedBeforeAppend = buildRouteTimelinePage({
        ...singleSegmentArgs,
        db: testThread.coldDb,
        registry,
        thread: testThread.thread,
        maxSeq: laggingSeq,
      }).response;

      append(testThread, [
        goalRow(testThread.thread.id, "second goal"),
        contextUsage("turn-2", 200),
        planStepsRow("turn-2", "plan-2", "Ship again"),
        workflowTaskUpdate("task:wf-1", true),
      ]);

      const lagging = expectWarmEqualsCold(
        testThread,
        { ...singleSegmentArgs, maxSeq: laggingSeq },
        "lagging snapshot",
      );

      expect(selectionWasReused(lagging.profile)).toBe(false);
      expect(lagging.response).toEqual(savedBeforeAppend);

      expectWarmEqualsCold(testThread, singleSegmentArgs, "head snapshot");
      append(testThread, [messageDelta("turn-2", "message-2", "four\n")]);
      const head = expectWarmEqualsCold(testThread, singleSegmentArgs, "head");
      expect(selectionWasReused(head.profile)).toBe(true);
    });
  });

  it("rebuilds and reorders rows when a parented excluded row extends a delegating span past a user request", () => {
    withTestThread((testThread) => {
      const state = initialState();
      const args = latestArgs("default");

      const boundary = (maxSeq: number) =>
        getTimelineGroupingContext(testThread.coldDb, {
          maxSeq,
          sequenceStart: 0,
          threadId: testThread.thread.id,
        }).orderingBoundarySequence;

      const rowStarts = (page: BuiltTimelinePage) =>
        page.response.rows.map((row) => row.sourceSeqStart);

      const message = (id: string) =>
        itemRow("item/completed", "turn-1", {
          id,
          text: id,
          type: "agentMessage",
        });

      const steerSeq = append(testThread, [
        ...startTurn(state),
        agentToolCall("item/started", "turn-1", "agent-1"),
        userRequest(2, { kind: "new-turn" }, "Steer"),
      ]);

      const requestSeq = append(testThread, [
        acceptedInput(2, "turn-1"),
        message("message-1"),
        agentToolCall("item/started", "turn-1", "agent-2"),
        userRequest(3, { kind: "new-turn" }, "Queued"),
      ]);

      const beforeSeq = append(testThread, [
        message("message-2"),
        completeTurn(state, "turn-1"),
      ]);

      const before = expectWarmEqualsCold(testThread, args, "before");
      expect(boundary(beforeSeq)).toBe(requestSeq);
      expect(rowStarts(before)).toEqual([1, 4, 5, 8, 7, 9, 10]);

      const maxSeq = append(testThread, [
        contextUsage("turn-1", 42, "agent-1"),
      ]);

      const after = expectWarmEqualsCold(testThread, args, "after");
      expect(boundary(maxSeq)).toBe(steerSeq);
      expect(rowStarts(after)).toEqual([1, 4, 5, 7, 8, 9, 10]);
      expect(selectionWasReused(after.profile)).toBe(false);
    });
  });

  it.each([
    { itemId: "task:wf-1", itemKind: "backgroundTask" },
    { itemId: "agent-1", itemKind: "toolCall" },
  ] as const)(
    "rebuilds for a delta row whose item kind is $itemKind",
    (testCase) => {
      withTestThread((testThread) => {
        const args = latestArgs("default");
        append(testThread, [
          ...startTurn(initialState()),
          messageStarted("turn-1", "message-1"),
        ]);
        expectWarmEqualsCold(testThread, args, "before");
        append(testThread, [
          {
            data: { itemId: testCase.itemId, message: "working" },
            itemId: testCase.itemId,
            itemKind: testCase.itemKind,
            turnId: "turn-1",
            type: "item/toolCall/progress",
          },
        ]);
        const after = expectWarmEqualsCold(testThread, args, "after");
        expect(selectionWasReused(after.profile)).toBe(false);
      });
    },
  );

  it("rebuilds when appended deltas move the budget floor past an anchor", () => {
    withTestThread((testThread) => {
      const state = initialState();
      const args = latestArgs("default");
      append(testThread, [
        ...startTurn(state),
        completeTurn(state, "turn-1"),
        ...startTurn(state),
        messageStarted("turn-2", "message-2"),
      ]);
      const before = expectWarmEqualsCold(testThread, args, "before floor");
      expect(before.response.timelinePage.returnedSegmentCount).toBe(2);

      let crossed = false;

      for (let index = 0; index < 20 && !crossed; index += 1) {
        append(testThread, [messageDelta("turn-2", "message-2", "word ")]);
        const page = expectWarmEqualsCold(testThread, args, `delta ${index}`);
        crossed = page.response.timelinePage.returnedSegmentCount === 1;

        if (crossed) {
          expect(selectionWasReused(page.profile)).toBe(false);
        }
      }

      expect(crossed).toBe(true);
    });
  });

  it("keeps the warm selection valid after resolved deltas are pruned", () => {
    withTestThread((testThread) => {
      const args = latestArgs("nested");
      append(testThread, [
        ...startTurn(initialState()),
        messageStarted("turn-1", "message-1"),
        messageStarted("turn-1", "message-2"),
        messageDelta("turn-1", "message-1", "one\n"),
        messageDelta("turn-1", "message-1", "two\n"),
        itemRow("item/completed", "turn-1", {
          id: "message-1",
          text: "one\ntwo\n",
          type: "agentMessage",
        }),
      ]);
      expectWarmEqualsCold(testThread, args, "completed");

      expect(
        advanceThreadPruning(testThread.db, "resolved-items").removed,
      ).toBe(1);
      append(testThread, [messageDelta("turn-1", "message-2", "three")]);

      const warm = buildRouteTimelinePage({
        ...args,
        db: testThread.db,
        registry,
        thread: testThread.thread,
      });

      clearCrossBuildTimelineCaches(testThread.coldDb);
      clearTimelineOrderingContextCache(testThread.coldDb);

      const cold = buildRouteTimelinePage({
        ...args,
        db: testThread.coldDb,
        registry,
        thread: testThread.thread,
      });

      expect(JSON.stringify(warm.response)).toBe(JSON.stringify(cold.response));
      expect(selectionWasReused(warm.profile)).toBe(true);
    });
  });

  it("rebuilds after another connection deletes a non-superseded delta", () => {
    withTestThread((testThread) => {
      const args = latestArgs("nested");
      append(testThread, [
        ...startTurn(initialState()),
        messageStarted("turn-1", "message-1"),
        messageStarted("turn-1", "message-2"),
      ]);

      const deletedSeq = append(testThread, [
        messageDelta("turn-1", "message-1", "one\n"),
      ]);

      append(testThread, [
        messageDelta("turn-1", "message-1", "two\n"),
        itemRow("item/completed", "turn-1", {
          id: "message-1",
          text: "one\ntwo\n",
          type: "agentMessage",
        }),
      ]);
      expectWarmEqualsCold(testThread, args, "completed");

      expect(
        testThread.coldDb.$client
          .prepare("DELETE FROM events WHERE thread_id = ? AND sequence = ?")
          .run(testThread.thread.id, deletedSeq).changes,
      ).toBe(1);
      append(testThread, [messageDelta("turn-1", "message-2", "three")]);
      const rewritten = expectWarmEqualsCold(testThread, args, "rewritten");
      expect(selectionWasReused(rewritten.profile)).toBe(false);
    });
  });

  it("builds cold for idle threads and forgets a thread once it stops being active", () => {
    withTestThread((testThread) => {
      append(testThread, [
        ...startTurn(initialState()),
        messageStarted("turn-1", "message-1"),
      ]);
      expectWarmEqualsCold(testThread, latestArgs("default"), "active");
      expect(countTimelineSelectionMemoEntries(testThread.db)).toBe(1);

      const idle: TestThread = {
        ...testThread,
        thread: { ...testThread.thread, status: "idle" },
      };

      append(idle, [messageDelta("turn-1", "message-1", "word")]);
      const page = expectWarmEqualsCold(idle, latestArgs("default"), "idle");
      expect(selectionWasReused(page.profile)).toBe(false);
      expect(countTimelineSelectionMemoEntries(idle.db)).toBe(0);
    });
  });

  it("keeps one entry per thread across a context clear", () => {
    withTestThread((testThread) => {
      const state = initialState();
      append(testThread, startTurn(state));
      expectWarmEqualsCold(testThread, latestArgs("default"), "first epoch");
      append(testThread, [
        completeTurn(state, "turn-1"),
        contextClear("clear-1"),
        ...startTurn(state),
      ]);

      const second = expectWarmEqualsCold(
        testThread,
        latestArgs("default"),
        "second epoch",
      );

      expect(second.response.contextBoundarySeq).not.toBeNull();
      expect(countTimelineSelectionMemoEntries(testThread.db)).toBe(1);
    });
  });

  it("bounds the memo to its entry cap across threads", () => {
    withTestThread((testThread) => {
      for (
        let index = 0;
        index < TIMELINE_SELECTION_MEMO_MAX_ENTRIES + 4;
        index += 1
      ) {
        const thread = createThread(testThread.db, noopNotifier, {
          projectId: testThread.projectId,
          providerId: "codex",
          status: "active",
        });

        append({ db: testThread.db, thread }, startTurn(initialState()));
        buildRouteTimelinePage({
          ...latestArgs("default"),
          db: testThread.db,
          registry,
          thread,
        });
      }

      expect(countTimelineSelectionMemoEntries(testThread.db)).toBe(
        TIMELINE_SELECTION_MEMO_MAX_ENTRIES,
      );
    });
  });

  it("skips budget floor SQL scans on incremental streaming deltas while headroom holds", () => {
    withTestThread((testThread) => {
      const state = initialState();
      const args: BuildArgs = { ...latestArgs("default"), eventBudget: 200 };
      const raw = testThread.db.$client;
      let countExecutions = false;
      const executed: string[] = [];
      const originalPrepare = raw.prepare.bind(raw);
      Object.defineProperty(raw, "prepare", {
        configurable: true,
        writable: true,
        value: (source: string) => {
          const stmt = originalPrepare(source);
          const originalGet = stmt.get.bind(stmt);
          const originalIterate = stmt.iterate.bind(stmt);
          stmt.get = (...stmtArgs: unknown[]) => {
            if (countExecutions) executed.push(source);

            return originalGet(...stmtArgs);
          };

          stmt.iterate = (...stmtArgs: unknown[]) => {
            if (countExecutions) executed.push(source);

            return originalIterate(...stmtArgs);
          };

          return stmt;
        },
      });

      try {
        append(testThread, [
          ...startTurn(state),
          messageStarted("turn-1", "message-1"),
        ]);
        expectWarmEqualsCold(testThread, args, "warm seed");

        append(testThread, [messageDelta("turn-1", "message-1", "a")]);
        expectWarmEqualsCold(testThread, args, "headroom init");

        countExecutions = true;
        append(testThread, [messageDelta("turn-1", "message-1", "b")]);
        expectWarmEqualsCold(
          testThread,
          args,
          "incremental hit without floor scans",
        );
        countExecutions = false;
      } finally {
        Object.defineProperty(raw, "prepare", {
          configurable: true,
          writable: true,
          value: originalPrepare,
        });
      }

      expect(
        executed.some((sql) => sql.includes("CAST(") || sql.includes("OFFSET")),
      ).toBe(false);

      append(
        testThread,
        Array.from({ length: 33 }, (_, index) =>
          messageDelta("turn-1", "message-1", String(index)),
        ),
      );
      expectWarmEqualsCold(testThread, args, "headroom refresh");
    });
  });
});
