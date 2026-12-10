import { describe, expect, it, vi } from "vitest";
import {
  LOCAL_AGENT_TASK_TYPE,
  LOCAL_BASH_TASK_TYPE,
  LOCAL_SUBAGENT_TASK_TYPE,
  LOCAL_WORKFLOW_TASK_TYPE,
  THREAD_CONTEXT_CLEAR_OPERATION,
  encodeClientTurnRequestIdNumber,
  parseStoredThreadEvent,
  threadScope,
  turnScope,
  type ThreadEventType,
} from "@omnyo/domain";
import type { DbConnection } from "../../src/connection.js";
import { createEnvironment } from "../../src/data/environments.js";
import {
  MissingStoredTurnStartedError,
  appendDaemonEventsInTransaction,
  appendStoredThreadEvent,
  appendStoredThreadEventInTransaction,
  appendStoredThreadEventsInTransaction,
  classifyStoredProviderThreadClaim,
  copyStoredThreadEventsInTransaction,
  deleteThreadEventSuffixInTransaction,
  findStoredEventRow,
  findStoredTimelineWindowByteBudgetFloor,
  findTimelineWindowBudgetFloorSequence,
  getActiveStoredTurnId,
  getFirstParentedTimelineBoundarySequence,
  getHighWaterMarks,
  getLastStoredProviderThreadId,
  getLastStoredTurnRequestEvent,
  getLatestCompletedThreadContextClearSequence,
  getLatestThreadOutputEventRow,
  getLatestThreadSequence,
  getStoredProviderSession,
  insertEvents,
  listContextWindowUsageRows,
  listEvents,
  listLatestThreadStateEventRowsByThreadIds,
  listOpenTurnInputAcceptedRowsByThreadIds,
  listStoredClientTurnRequestIdsInRange,
  listStoredClientTurnRequestRowsByKeys,
  listStoredConversationOutlineEventRows,
  listStoredDelegatingItemRowsByItemIds,
  listStoredEventRows,
  listStoredTimelineWindowEventRows,
  listStoredTurnCompletedKeys,
  listStoredTurnInputAcceptedRowsByClientRequestIds,
  listStoredTurnRejectedRowsByClientRequestIds,
  listThreadTurnInterruptionEventStates,
  listTimelineWindowHintsDescending,
  resolveStoredProviderSessions,
  wouldRemoveSharedProviderSessionClaim,
  type AppendDaemonEventInput,
  type InsertEventInput,
  type ListStoredEventRowsArgs,
} from "../../src/data/events.js";
import { upsertHost } from "../../src/data/hosts.js";
import { createProject } from "../../src/data/projects.js";
import {
  advanceThreadPruning,
  type ThreadPruningPolicy,
} from "../../src/data/thread-pruning.js";
import { archiveThread, createThread } from "../../src/data/threads.js";
import {
  listActiveBackgroundTaskCountsByThreadIds,
  listLatestBackgroundTaskStateRowsByItemIds,
  listLatestOpenBackgroundTaskStateRowsForThread,
  listOpenBackgroundTaskItemRowsForHost,
} from "../../src/data/background-work.js";
import { searchThreadsWithPendingInteractionState } from "../helpers/migrated-connection.js";
import { noopNotifier, type DbNotifier } from "../../src/notifier.js";
import {
  backgroundTaskDataJson,
  createDbTestFixture as setup,
  insertThreadEvents,
  makeEventInput,
  textPrompt as textInput,
} from "../helpers/event-fixtures.js";
import { createMigratedConnection } from "../helpers/migrated-connection.js";

function pruneThreadEvents(
  db: DbConnection,
  policy: ThreadPruningPolicy,
): number {
  let removed = 0;

  for (let pass = 0; pass < 100; pass += 1) {
    const result = advanceThreadPruning(db, policy);
    removed += result.removed;

    if (result.action === "cycle-complete") return removed;
  }

  throw new Error("Pruning did not finish a cycle");
}

function createCodexThread(db: DbConnection, projectId: string) {
  return createThread(db, noopNotifier, { projectId, providerId: "codex" });
}

function appendDaemon(
  db: DbConnection,
  inputs: readonly AppendDaemonEventInput[],
) {
  return db.transaction((tx) => appendDaemonEventsInTransaction(tx, inputs), {
    behavior: "immediate",
  });
}

function makeDaemonInput(
  threadId: string,
  type: ThreadEventType,
  overrides: Omit<
    Partial<Omit<AppendDaemonEventInput, "threadId" | "type">>,
    "data"
  > & {
    turnId?: string;
    data?: string | Record<string, unknown>;
  } = {},
): AppendDaemonEventInput {
  const { data, turnId, scope, ...rest } = overrides;

  return {
    threadId,
    type,
    environmentId: rest.environmentId ?? null,
    providerThreadId: rest.providerThreadId ?? null,
    scope: scope ?? (turnId !== undefined ? turnScope(turnId) : threadScope()),
    itemId: rest.itemId ?? null,
    itemKind: rest.itemKind ?? null,
    parentToolCallId: rest.parentToolCallId ?? null,
    data:
      data === undefined
        ? "{}"
        : typeof data === "string"
          ? data
          : JSON.stringify(data),
  };
}

function makeBgTaskEvent(
  threadId: string,
  sequence: number,
  type:
    | "item/started"
    | "item/backgroundTask/progress"
    | "item/backgroundTask/completed",
  args: {
    itemId: string;
    taskStatus?: string;
    itemStatus?: string;
    taskType?: string;
    skipTranscript?: boolean;
    turnId?: string;
    environmentId?: string;
  },
): InsertEventInput {
  const taskStatus =
    args.taskStatus ??
    (type === "item/backgroundTask/completed" ? "completed" : "running");

  return makeEventInput(threadId, sequence, type, {
    ...(args.turnId !== undefined ? { turnId: args.turnId } : {}),
    ...(args.environmentId !== undefined
      ? { environmentId: args.environmentId }
      : {}),
    itemId: args.itemId,
    itemKind: "backgroundTask",
    data: backgroundTaskDataJson({
      itemId: args.itemId,
      taskStatus,
      ...(args.itemStatus !== undefined ? { itemStatus: args.itemStatus } : {}),
      ...(args.taskType !== undefined ? { taskType: args.taskType } : {}),
      ...(args.skipTranscript !== undefined
        ? { skipTranscript: args.skipTranscript }
        : {}),
    }),
  });
}

function runScalingProbe(
  db: DbConnection,
  threadId: string,
  workload: string,
  read: () => unknown[],
  extra?: Record<string, unknown>,
): { smallMs: number; largeMs: number } {
  const measure = () => {
    read();

    return Math.min(
      ...Array.from({ length: 7 }, () => {
        const started = performance.now();

        for (let iteration = 0; iteration < 5; iteration += 1) read();

        return (performance.now() - started) / 5;
      }),
    );
  };

  const smallMs = measure();
  insertThreadEvents(
    db,
    Array.from({ length: 85_000 }, (_, index) =>
      makeEventInput(threadId, index + 10, "item/agentMessage/delta", {
        turnId: "unrelated-turn",
        itemId: "unrelated-message",
        data: '{"itemId":"unrelated-message","delta":"synthetic"}',
      }),
    ),
  );
  const largeMs = measure();
  process.stdout.write(
    JSON.stringify({
      workload,
      ...extra,
      unrelatedEvents: 85_000,
      smallMs,
      largeMs,
    }) + "\n",
  );

  return { smallMs, largeMs };
}

function clientTurnRequestData(requestId: string, text: string): string {
  return JSON.stringify({
    direction: "outbound",
    requestId,
    source: "tell",
    initiator: "user",
    input: textInput(text),
    target: { kind: "new-turn" },
    request: { method: "turn/start", params: {} },
    execution: {
      model: "gpt-5",
      reasoningLevel: "medium",
      permissionMode: "workspace-write",
      source: "client/turn/requested",
      serviceTier: "auto",
    },
  });
}

function listSearchNeedleThreadIds(db: DbConnection, query: string): string[] {
  return searchThreadsWithPendingInteractionState(db, {
    query,
    limitPerGroup: 20,
  }).active.results.map((result) => result.thread.id);
}

function searchNeedleDaemonEventInputs(
  threadId: string,
): AppendDaemonEventInput[] {
  const providerThreadId = "provider-search";
  const turnId = "turn-search";

  return [
    makeDaemonInput(threadId, "turn/started", {
      turnId,
      providerThreadId,
      data: { providerThreadId },
    }),
    makeDaemonInput(threadId, "client/turn/requested", {
      data: {
        direction: "outbound",
        requestId: encodeClientTurnRequestIdNumber({ value: 1 }),
        source: "tell",
        initiator: "user",
        senderThreadId: null,
        input: textInput("userneedle"),
        target: { kind: "new-turn" },
        request: { method: "turn/start", params: {} },
        execution: {
          model: "gpt-5",
          serviceTier: "default",
          reasoningLevel: "medium",
          permissionMode: "full",
          source: "client/turn/requested",
        },
      },
    }),
    makeDaemonInput(threadId, "item/agentMessage/delta", {
      turnId,
      providerThreadId,
      itemId: "msg-search",
      data: { providerThreadId, itemId: "msg-search", delta: "deltaneedle" },
    }),
    makeDaemonInput(threadId, "item/completed", {
      turnId,
      providerThreadId,
      itemId: "msg-search",
      itemKind: "agentMessage",
      data: {
        providerThreadId,
        item: {
          type: "agentMessage",
          id: "msg-search",
          text: "assistantneedle",
        },
      },
    }),
    makeDaemonInput(threadId, "item/completed", {
      turnId,
      providerThreadId,
      itemId: "cmd-search",
      itemKind: "commandExecution",
      data: {
        providerThreadId,
        item: {
          type: "commandExecution",
          id: "cmd-search",
          command: "printf output",
          cwd: "/tmp/project",
          status: "completed",
          approvalStatus: null,
          aggregatedOutput: "toolneedle",
        },
      },
    }),
    makeDaemonInput(threadId, "system/manager/user_message", {
      data: { text: "managerneedle" },
    }),
  ];
}

function expectIndexedNeedles(db: DbConnection, threadId: string): void {
  for (const [query, indexed] of [
    ["userneedle", true],
    ["deltaneedle", false],
    ["assistantneedle", true],
    ["toolneedle", false],
    ["managerneedle", true],
  ] as const) {
    expect({ query, threadIds: listSearchNeedleThreadIds(db, query) }).toEqual({
      query,
      threadIds: indexed ? [threadId] : [],
    });
  }
}

function createTokenUsageData(args: {
  modelContextWindow: number | null;
  totalTokens: number;
}): string {
  const usage = {
    totalTokens: args.totalTokens,
    inputTokens: args.totalTokens,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };

  return JSON.stringify({
    tokenUsage: {
      total: usage,
      last: usage,
      modelContextWindow: args.modelContextWindow,
    },
  });
}

function createContextWindowUsageData(args: {
  estimated?: boolean;
  modelContextWindow: number | null;
  usedTokens: number | null;
}): string {
  return JSON.stringify({
    contextWindowUsage: {
      usedTokens: args.usedTokens,
      modelContextWindow: args.modelContextWindow,
      estimated: args.estimated ?? false,
    },
  });
}

describe("events", () => {
  it("preserves reported cache counts through daemon append and stored event decoding", () => {
    const { db, thread } = setup();
    const scope = turnScope("turn-cache-test");
    const providerThreadId = "provider-cache-test";

    appendDaemon(db, [
      makeDaemonInput(thread.id, "turn/started", {
        scope,
        providerThreadId,
        data: { providerThreadId },
      }),
    ]);

    const legacy = {
      totalTokens: 140,
      inputTokens: 80,
      cachedInputTokens: 40,
      outputTokens: 20,
      reasoningOutputTokens: 0,
    };

    const variants = [
      legacy,
      { ...legacy, cacheReadInputTokens: 31, cacheWriteInputTokens: 9 },
      { ...legacy, cacheWriteInputTokens: 0 },
    ];

    for (const last of variants) {
      appendDaemon(db, [
        makeDaemonInput(thread.id, "thread/tokenUsage/updated", {
          scope,
          providerThreadId,
          data: { tokenUsage: { total: last, last, modelContextWindow: null } },
        }),
      ]);
    }

    const rows = listEvents(db, { threadId: thread.id, afterSequence: 1 });
    expect(rows).toHaveLength(variants.length);
    expect(getLatestThreadSequence(db, { threadId: thread.id })).toBe(4);
    rows.forEach((row, index) => {
      expect(
        parseStoredThreadEvent({ ...row, scope, data: JSON.parse(row.data) }),
      ).toMatchObject({
        tokenUsage: { total: variants[index], last: variants[index] },
      });
    });
    db.$client.close();
  });

  it("stores derived item columns when provided", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "item/completed", {
        turnId: "turn-1",
        itemId: "msg-1",
        itemKind: "agentMessage",
        data: { item: { id: "msg-1", type: "agentMessage", text: "hello" } },
      }),
    ]);

    const all = listEvents(db, { threadId: thread.id });
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      itemId: "msg-1",
      itemKind: "agentMessage",
      parentToolCallId: null,
    });
  });

  it("rejects turn scope rows without a stored turn id", () => {
    const { db, thread } = setup();

    expect(() =>
      db.$client
        .prepare(
          `INSERT INTO events (id, thread_id, scope_kind, turn_id, sequence, type, item_id, item_kind, data, created_at)
           VALUES ('evt_bad_scope_shape', ?, 'turn', NULL, 1, 'system/error', NULL, NULL, '{}', 1)`,
        )
        .run(thread.id),
    ).toThrow(/events_scope_shape_check|CHECK constraint failed/);
  });

  it("deduplicates on (threadId, sequence)", () => {
    const { db, thread } = setup();

    expect(
      insertThreadEvents(db, [
        makeEventInput(thread.id, 1, "system/error", {
          data: { message: "first" },
        }),
      ]),
    ).toEqual({ insertedCount: 1, insertedInputIndexes: [0] });

    expect(
      insertThreadEvents(db, [
        makeEventInput(thread.id, 1, "system/error", {
          data: { message: "duplicate" },
        }),
        makeEventInput(thread.id, 2, "system/error", {
          data: { message: "new" },
        }),
      ]),
    ).toEqual({ insertedCount: 1, insertedInputIndexes: [1] });

    const all = listEvents(db, { threadId: thread.id });
    expect(all).toHaveLength(2);
    expect(JSON.parse(all[0]!.data)).toMatchObject({ message: "first" });
  });

  it("appends daemon events with server-owned sequences", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeEventInput(thread.id, 5, "system/error", {
        data: { message: "existing" },
      }),
    ]);

    expect(
      appendDaemon(db, [
        makeDaemonInput(thread.id, "system/error", {
          data: { message: "first daemon" },
        }),
        makeDaemonInput(thread.id, "system/error", {
          data: { message: "second daemon" },
        }),
      ]),
    ).toEqual({
      acceptedEvents: [
        { threadId: thread.id, sequence: 6 },
        { threadId: thread.id, sequence: 7 },
      ],
      insertedInputIndexes: [0, 1],
      reopenedInputIndexes: [],
      skippedTurnUnstartedInputIndexes: [],
    });
    expect(listEvents(db, { threadId: thread.id })).toMatchObject([
      { sequence: 5 },
      { sequence: 6 },
      { sequence: 7 },
    ]);
  });

  it("deduplicates a settled item until item/started reopens it", () => {
    const { db, thread } = setup();
    const turnId = "turn-denied-approval";
    const itemId = "command-denied-approval";

    const commandItem = (
      providerThreadId: string,
      type: "item/started" | "item/completed",
    ) =>
      makeDaemonInput(thread.id, type, {
        turnId,
        itemId,
        itemKind: "commandExecution",
        providerThreadId,
        data: {
          providerThreadId,
          item: {
            type: "commandExecution",
            id: itemId,
            command: "false",
            cwd: "/tmp/project",
            ...(type === "item/started"
              ? { status: "pending" }
              : { status: "interrupted", approvalStatus: "denied" }),
          },
        },
      });

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "turn/started", {
        turnId,
        providerThreadId: "provider-thread-denied-approval",
        data: { providerThreadId: "provider-thread-denied-approval" },
      }),
      {
        ...commandItem("provider-thread-denied-approval", "item/started"),
        sequence: 2,
      },
      {
        ...commandItem("provider-thread-denied-approval", "item/completed"),
        sequence: 3,
      },
    ]);

    expect(
      appendDaemon(db, [
        commandItem("provider-thread-denied-approval", "item/completed"),
        commandItem("provider-thread-after-restart", "item/started"),
        commandItem("provider-thread-after-restart", "item/completed"),
        makeDaemonInput(thread.id, "system/error", {
          data: { message: "neighbor persisted" },
        }),
      ]),
    ).toEqual({
      acceptedEvents: [
        { threadId: thread.id, sequence: 4 },
        { threadId: thread.id, sequence: 5 },
        { threadId: thread.id, sequence: 6 },
      ],
      insertedInputIndexes: [1, 2, 3],
      reopenedInputIndexes: [],
      skippedTurnUnstartedInputIndexes: [],
    });
    expect(listEvents(db, { threadId: thread.id })).toMatchObject([
      { sequence: 1, type: "turn/started" },
      { sequence: 2, type: "item/started", itemId },
      { sequence: 3, type: "item/completed", itemId },
      { sequence: 4, type: "item/started", itemId, turnId },
      { sequence: 5, type: "item/completed", itemId, turnId },
      { sequence: 6, type: "system/error" },
    ]);
  });

  it("uses item/started to reopen a thread-scoped background completion", () => {
    const { db, thread } = setup();
    const turnId = "turn-background-reuse";
    const itemId = "background-reused";
    const providerThreadId = "provider-background-reuse";

    const backgroundItem = {
      type: "backgroundTask" as const,
      id: itemId,
      taskType: LOCAL_BASH_TASK_TYPE,
      status: "pending" as const,
      taskStatus: "running" as const,
      description: "Background command",
      skipTranscript: false,
    };

    const completedBackgroundItem = {
      ...backgroundItem,
      status: "completed" as const,
      taskStatus: "completed" as const,
    };

    const startedEvent = makeDaemonInput(thread.id, "item/started", {
      turnId,
      itemId,
      itemKind: "backgroundTask",
      providerThreadId,
      data: { providerThreadId, item: backgroundItem },
    });

    const completedEvent = makeDaemonInput(
      thread.id,
      "item/backgroundTask/completed",
      {
        itemId,
        itemKind: "backgroundTask",
        providerThreadId,
        data: { providerThreadId, item: completedBackgroundItem },
      },
    );

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "turn/started", {
        turnId,
        providerThreadId,
        data: { providerThreadId },
      }),
      { ...startedEvent, sequence: 2 },
      { ...completedEvent, sequence: 3 },
    ]);

    expect(
      appendDaemon(db, [completedEvent, startedEvent, completedEvent]),
    ).toEqual({
      acceptedEvents: [
        { threadId: thread.id, sequence: 4 },
        { threadId: thread.id, sequence: 5 },
      ],
      insertedInputIndexes: [1, 2],
      reopenedInputIndexes: [],
      skippedTurnUnstartedInputIndexes: [],
    });
  });

  it("skips turn/started when a daemon replays an already-committed batch", () => {
    const { db, thread } = setup();

    const turnStarted = makeDaemonInput(thread.id, "turn/started", {
      turnId: "turn_replayed",
      providerThreadId: "provider_thr_replayed",
      data: {
        providerThreadId: "provider_thr_replayed",
        turnId: "turn_replayed",
      },
    });

    const turnCompleted = makeDaemonInput(thread.id, "turn/completed", {
      turnId: "turn_replayed",
      providerThreadId: "provider_thr_replayed",
      data: {
        providerThreadId: "provider_thr_replayed",
        status: "completed",
        turnId: "turn_replayed",
      },
    });

    const first = appendDaemon(db, [turnStarted, turnCompleted]);
    const replay = appendDaemon(db, [turnStarted, turnCompleted]);

    expect(first.insertedInputIndexes).toEqual([0, 1]);
    expect(replay).toEqual({
      acceptedEvents: [{ threadId: thread.id, sequence: 3 }],
      insertedInputIndexes: [1],
      reopenedInputIndexes: [],
      skippedTurnUnstartedInputIndexes: [],
    });
    expect(
      listEvents(db, { threadId: thread.id }).map((event) => event.type),
    ).toEqual(["turn/started", "turn/completed", "turn/completed"]);
  });

  it("skips a turn/started repeated inside one daemon batch", () => {
    const { db, thread } = setup();

    const turnStarted = makeDaemonInput(thread.id, "turn/started", {
      turnId: "turn_twice",
      providerThreadId: "provider_thr_twice",
      data: { providerThreadId: "provider_thr_twice", turnId: "turn_twice" },
    });

    const result = appendDaemon(db, [turnStarted, turnStarted]);
    expect(result.insertedInputIndexes).toEqual([0]);
    expect(
      listEvents(db, { threadId: thread.id }).map((event) => event.type),
    ).toEqual(["turn/started"]);
  });

  it.each([
    {
      name: "before turn/started is stored",
      inputs: (threadId: string) => [
        makeDaemonInput(threadId, "turn/completed", {
          turnId: "turn_missing",
          providerThreadId: "provider_thr_missing",
          data: {
            providerThreadId: "provider_thr_missing",
            status: "completed",
            turnId: "turn_missing",
          },
        }),
      ],
    },
    {
      name: "before turn/started in the same batch",
      inputs: (threadId: string) => [
        makeDaemonInput(threadId, "turn/completed", {
          turnId: "turn_late_start",
          providerThreadId: "provider_thr_late",
          data: {
            providerThreadId: "provider_thr_late",
            status: "completed",
            turnId: "turn_late_start",
          },
        }),
        makeDaemonInput(threadId, "turn/started", {
          turnId: "turn_late_start",
          providerThreadId: "provider_thr_late",
          data: {
            providerThreadId: "provider_thr_late",
            turnId: "turn_late_start",
          },
        }),
      ],
    },
  ])("rejects daemon turn-scoped events $name", ({ inputs }) => {
    const { db, thread } = setup();
    expect(() => appendDaemon(db, inputs(thread.id))).toThrow(
      MissingStoredTurnStartedError,
    );
    expect(listEvents(db, { threadId: thread.id })).toHaveLength(0);
    expect(getLatestThreadSequence(db, { threadId: thread.id })).toBe(0);
  });

  it.each([
    {
      name: "token-usage snapshots",
      orphan: (threadId: string) =>
        makeDaemonInput(threadId, "thread/tokenUsage/updated", {
          turnId: "turn_carried_over",
          providerThreadId: "provider_thr_resumed",
          data: createTokenUsageData({
            totalTokens: 42,
            modelContextWindow: 200_000,
          }),
        }),
    },
    {
      name: "provider/unhandled events",
      orphan: (threadId: string) =>
        makeDaemonInput(threadId, "provider/unhandled", {
          turnId: "auto-compact-1",
          providerThreadId: "provider_thr_compacting",
          data: {
            providerThreadId: "provider_thr_compacting",
            providerId: "codex",
            rawType: "sdk/custom",
            rawEvent: {
              jsonrpc: "2.0",
              method: "sdk/message",
              params: { turnId: "auto-compact-1" },
            },
          },
        }),
    },
  ])(
    "drops orphan $name with no stored turn/started instead of failing the batch",
    ({ orphan }) => {
      const { db, thread } = setup();

      const result = appendDaemon(db, [
        orphan(thread.id),
        makeDaemonInput(thread.id, "turn/started", {
          turnId: "turn_new",
          providerThreadId: "provider_thr_compacting",
          data: {
            providerThreadId: "provider_thr_compacting",
            turnId: "turn_new",
          },
        }),
      ]);

      expect(result.skippedTurnUnstartedInputIndexes).toEqual([0]);
      expect(result.insertedInputIndexes).toEqual([1]);
      expect(result.acceptedEvents).toEqual([
        { threadId: thread.id, sequence: 1 },
      ]);
      expect(result.reopenedInputIndexes).toEqual([]);
      expect(
        listEvents(db, { threadId: thread.id }).map((event) => event.type),
      ).toEqual(["turn/started"]);
    },
  );

  it("persists neighboring daemon events when accepted input data is malformed", () => {
    const { db, thread } = setup();

    appendDaemon(db, [
      makeDaemonInput(thread.id, "turn/started", {
        turnId: "turn-1",
        providerThreadId: "provider-thread-1",
        data: { providerThreadId: "provider-thread-1" },
      }),
      makeDaemonInput(thread.id, "turn/input/accepted", {
        turnId: "turn-1",
        providerThreadId: "provider-thread-1",
        data: "{malformed-json",
      }),
      makeDaemonInput(thread.id, "system/error", {
        data: { message: "neighbor persisted" },
      }),
    ]);

    expect(
      listEvents(db, { threadId: thread.id }).map((event) => event.type),
    ).toEqual(["turn/started", "turn/input/accepted", "system/error"]);
  });

  it("indexes daemon-appended messages without parsing deltas or tool outputs", () => {
    const { db, thread } = setup();
    const inputs = searchNeedleDaemonEventInputs(thread.id);
    const parse = vi.spyOn(JSON, "parse");

    try {
      appendDaemon(db, inputs);
      const parsedData = new Set(parse.mock.calls.map(([text]) => text));
      expect(
        inputs
          .filter((input) => parsedData.has(input.data))
          .map((input) => input.itemKind ?? input.type),
      ).toEqual([
        "client/turn/requested",
        "agentMessage",
        "system/manager/user_message",
      ]);
    } finally {
      parse.mockRestore();
    }

    expectIndexedNeedles(db, thread.id);
  });

  it("indexes copied messages, including legacy rows without an item kind, when a fork copies events", () => {
    const { db, project, thread } = setup();
    const fork = createCodexThread(db, project.id);

    insertThreadEvents(
      db,
      searchNeedleDaemonEventInputs(thread.id).map((input, index) => ({
        ...input,
        itemKind: null,
        sequence: index + 1,
      })),
    );

    db.transaction(
      (tx) =>
        copyStoredThreadEventsInTransaction(tx, {
          rows: listStoredEventRows(db, { threadId: thread.id }),
          targetEnvironmentId: null,
          targetThreadId: fork.id,
        }),
      { behavior: "immediate" },
    );

    expectIndexedNeedles(db, fork.id);
  });

  it("stores the provided createdAt timestamp", () => {
    const { db, thread } = setup();
    const createdAt = 1_700_000_000_000;

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "system/error", {
        createdAt,
        data: { message: "timestamped" },
      }),
    ]);

    const [event] = listEvents(db, { threadId: thread.id });
    expect(event?.createdAt).toBe(createdAt);
    expect(event?.sequence).toBe(1);
  });

  it("lists and finds stored event rows with shared DB helpers", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "system/error", {
        data: { message: "first" },
      }),
      makeEventInput(thread.id, 2, "system/error", {
        data: { message: "second" },
      }),
      makeEventInput(thread.id, 3, "turn/started", {
        turnId: "turn_1",
        data: { turnId: "turn_1" },
      }),
    ]);

    expect(
      listStoredEventRows(db, {
        afterSequence: 1,
        limit: 1,
        threadId: thread.id,
      }),
    ).toMatchObject([{ sequence: 2, type: "system/error" }]);
    expect(
      listStoredEventRows(db, {
        beforeSequence: 3,
        order: "desc",
        threadId: thread.id,
        types: ["system/error"],
      }),
    ).toMatchObject([
      { sequence: 2, type: "system/error" },
      { sequence: 1, type: "system/error" },
    ]);
    expect(listStoredEventRows(db, { threadId: thread.id, types: [] })).toEqual(
      [],
    );
    expect(
      findStoredEventRow(db, {
        afterSequence: 1,
        threadId: thread.id,
        type: "system/error",
      }),
    ).toMatchObject({ sequence: 2, type: "system/error" });
  });

  it("returns the same type-filtered rows with and without a limit", () => {
    const { db, thread } = setup();

    const types = [
      "turn/started",
      "turn/completed",
      "system/error",
    ] as const satisfies readonly ThreadEventType[];

    const rotation = [...types, "thread/compacted"] as const;
    insertThreadEvents(
      db,
      Array.from({ length: 24 }, (_, index) =>
        makeEventInput(
          thread.id,
          index + 1,
          rotation[index % rotation.length]!,
        ),
      ),
    );

    expect(
      listStoredEventRows(db, { threadId: thread.id, types: [...types] }).map(
        (row) => row.sequence,
      ),
    ).toEqual(
      Array.from({ length: 24 }, (_, index) => index + 1).filter(
        (sequence) => sequence % rotation.length !== 0,
      ),
    );

    for (const args of [
      { threadId: thread.id, types: [...types, ...types], order: "desc" },
      {
        threadId: thread.id,
        types: [...types],
        afterSequence: 3,
        beforeSequence: 20,
      },
    ] satisfies ListStoredEventRowsArgs[]) {
      const unlimited = listStoredEventRows(db, args);
      expect(unlimited.length).toBeGreaterThan(0);
      expect(listStoredEventRows(db, { ...args, limit: 100 })).toEqual(
        unlimited,
      );
    }
  });

  it("finds the latest output event row without scanning unrelated event types", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "system/manager/user_message", {
        data: { text: "manager output" },
      }),
      makeEventInput(thread.id, 2, "item/completed", {
        turnId: "turn-1",
        itemId: "msg_1",
        itemKind: "agentMessage",
        data: {
          item: { id: "msg_1", type: "agentMessage", text: "assistant output" },
        },
      }),
      makeEventInput(thread.id, 3, "item/completed", {
        turnId: "turn-1",
        itemId: "call_1",
        itemKind: "toolCall",
        data: { item: { id: "call_1", type: "toolCall" } },
      }),
      makeEventInput(thread.id, 4, "system/error", {
        data: { message: "ignored" },
      }),
    ]);

    expect(
      getLatestThreadOutputEventRow(db, { threadId: thread.id }),
    ).toMatchObject({
      sequence: 2,
      itemKind: "agentMessage",
      parentToolCallId: null,
      type: "item/completed",
    });
  });

  it("skips empty assistant output when a manager user message is the latest visible output", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "system/manager/user_message", {
        data: { text: "manager output" },
      }),
      makeEventInput(thread.id, 2, "item/completed", {
        turnId: "turn-1",
        itemId: "msg_1",
        itemKind: "agentMessage",
        data: { item: { id: "msg_1", type: "agentMessage", text: "" } },
      }),
    ]);

    expect(
      getLatestThreadOutputEventRow(db, { threadId: thread.id }),
    ).toMatchObject({
      sequence: 1,
      type: "system/manager/user_message",
    });
  });

  it("keeps nested-turn context usage from replacing the root turn report", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "turn/started", { turnId: "turn-root" }),
      makeEventInput(thread.id, 2, "thread/contextWindowUsage/updated", {
        turnId: "turn-root",
        data: createContextWindowUsageData({
          modelContextWindow: 200_000,
          usedTokens: 80_000,
        }),
      }),
      makeEventInput(thread.id, 3, "turn/started", {
        turnId: "turn-subagent",
        parentToolCallId: "call-subagent",
        data: { parentToolCallId: "call-subagent" },
      }),
      makeEventInput(thread.id, 4, "thread/contextWindowUsage/updated", {
        turnId: "turn-subagent",
        data: createContextWindowUsageData({
          modelContextWindow: 200_000,
          usedTokens: 15_000,
        }),
      }),
      makeEventInput(thread.id, 5, "thread/contextWindowUsage/updated", {
        turnId: "turn-root",
        data: createContextWindowUsageData({
          modelContextWindow: null,
          usedTokens: 90_000,
        }),
      }),
    ]);

    expect(
      listContextWindowUsageRows(db, {
        sequenceStart: 0,
        threadId: thread.id,
      }).map((row) => row.sequence),
    ).toEqual([2, 5]);
  });

  it("includes the latest snapshot or invalidation in bounded context reads", () => {
    const { db, thread } = setup();

    const appendUsage = (sequence: number, contextWindowUsage: object) => {
      insertThreadEvents(db, [
        makeEventInput(
          thread.id,
          sequence,
          "thread/contextWindowUsage/updated",
          {
            data: { contextWindowUsage },
          },
        ),
      ]);
    };

    const readSequences = (sequenceStart = 0) =>
      listContextWindowUsageRows(db, {
        threadId: thread.id,
        sequenceStart,
      }).map((row) => row.sequence);

    appendUsage(1, {
      usedTokens: 128_000,
      modelContextWindow: 256_000,
      estimated: true,
      snapshot: {
        capturedAt: "2026-09-11T12:00:00.000Z",
        providerSessionId: "session-1",
        providerTurnId: null,
        model: "claude-test",
        usedTokens: 128_000,
        contextWindowTokens: 256_000,
        autoCompactAtTokens: 230_000,
        estimated: true,
        categories: [],
      },
    });
    appendUsage(2, {
      usedTokens: 140_000,
      modelContextWindow: 1_000_000,
      estimated: true,
    });
    appendUsage(3, {
      usedTokens: 150_000,
      modelContextWindow: 1_000_000,
      estimated: true,
    });
    expect(readSequences()).toEqual([1, 3]);
    expect(readSequences(2)).toEqual([3]);
    appendUsage(4, {
      usedTokens: null,
      modelContextWindow: null,
      estimated: true,
    });
    appendUsage(5, {
      usedTokens: 160_000,
      modelContextWindow: 1_000_000,
      estimated: true,
    });
    expect(readSequences()).toEqual([4, 5]);
  });

  it("lists bounded request-position hints without interpreting input", () => {
    const { db, thread } = setup();

    const req = (
      sequence: number,
      initiator: string,
      input: unknown,
      target?: unknown,
    ) =>
      makeEventInput(thread.id, sequence, "client/turn/requested", {
        data: { initiator, input, ...(target !== undefined ? { target } : {}) },
      });

    insertThreadEvents(db, [
      req(1, "user", textInput("user message"), { kind: "new-turn" }),
      req(2, "system", textInput("system message"), { kind: "new-turn" }),
      req(3, "user", textInput("accepted steer"), {
        kind: "auto",
        expectedTurnId: "turn-1",
      }),
      req(4, "user", textInput("auto new turn"), {
        kind: "auto",
        expectedTurnId: null,
      }),
      req(5, "user", textInput("explicit steer"), {
        kind: "steer",
        expectedTurnId: "turn-1",
      }),
      req(6, "user", textInput(""), { kind: "new-turn" }),
      req(7, "user", [{ type: "localImage", path: "/tmp/image.png" }], {
        kind: "thread-start",
      }),
      req(8, "user", textInput("legacy target")),
      req(
        9,
        "user",
        [{ type: "image", url: "https://example.com/image.png" }],
        { kind: "new-turn" },
      ),
      req(10, "user", [{ type: "localFile", path: "/tmp/input.txt" }], {
        kind: "new-turn",
      }),
      req(11, "agent", textInput("agent message"), { kind: "new-turn" }),
    ]);

    expect(
      listTimelineWindowHintsDescending(db, {
        beforeSequence: 100,
        limit: 10,
        sequenceStart: 0,
        threadId: thread.id,
      }),
    ).toEqual(Array.from({ length: 10 }, (_, i) => ({ sequence: 11 - i })));
    expect(
      listTimelineWindowHintsDescending(db, {
        beforeSequence: 100,
        limit: 3,
        sequenceStart: 0,
        threadId: thread.id,
      }).map((row) => row.sequence),
    ).toEqual([11, 10, 9]);
    expect(
      listTimelineWindowHintsDescending(db, {
        beforeSequence: 8,
        limit: 3,
        sequenceStart: 0,
        threadId: thread.id,
      }),
    ).toEqual([{ sequence: 7 }, { sequence: 6 }, { sequence: 5 }]);
  });

  it("keeps window-hint lookup bounded as request history grows", () => {
    const { db, thread } = setup();

    try {
      const statement = db.$client.prepare(
        "INSERT INTO events (id, thread_id, scope_kind, sequence, type, data, created_at) VALUES (?, ?, 'thread', ?, 'client/turn/requested', ?, 0)",
      );

      const payload = JSON.stringify({
        input: [{ type: "text", text: "x".repeat(2_000) }],
      });

      const seed = (start: number, end: number): void => {
        db.$client.transaction(() => {
          for (let sequence = start; sequence <= end; sequence += 1) {
            statement.run(
              `request-${sequence}`,
              thread.id,
              sequence,
              sequence % 20 === 0 ? "{}" : payload,
            );
          }
        })();
      };

      const sample = (beforeSequence: number): number => {
        const times: number[] = [];

        for (let iteration = 0; iteration < 10; iteration += 1) {
          const start = performance.now();

          const hints = listTimelineWindowHintsDescending(db, {
            threadId: thread.id,
            sequenceStart: 0,
            beforeSequence,
            limit: 21,
          });

          times.push(performance.now() - start);
          expect(hints).toHaveLength(21);
          expect(hints[0]?.sequence).toBe(beforeSequence - 1);
        }

        return Math.min(...times);
      };

      seed(1, 1_000);
      const small = sample(1_001);
      seed(1_001, 30_000);
      const large = sample(30_001);
      expect(large).toBeLessThan(Math.max(2, small * 5));
      expect(sample(501)).toBeLessThan(Math.max(2, small * 5));
    } finally {
      db.$client.close();
    }
  });

  it("uses request positions as hints without resolving acceptance", () => {
    const { db, thread } = setup();

    const request = (
      sequence: number,
      requestId: string,
      expectedTurnId: string,
    ) =>
      makeEventInput(thread.id, sequence, "client/turn/requested", {
        data: {
          initiator: "user",
          requestId,
          input: textInput(`steer ${sequence}`),
          target: { kind: "steer", expectedTurnId },
        },
      });

    const accepted = (
      sequence: number,
      clientRequestId: string,
      turnId: string,
    ) =>
      makeEventInput(thread.id, sequence, "turn/input/accepted", {
        turnId,
        providerThreadId: "provider-1",
        data: { clientRequestId },
      });

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "client/turn/requested", {
        data: {
          initiator: "user",
          requestId: "req-1",
          input: textInput("first"),
          target: { kind: "new-turn" },
        },
      }),
      request(2, "req-2", "turn-1"),
      accepted(5, "req-2", "turn-1"),
      request(6, "req-6", "turn-1"),
      accepted(8, "req-6", "turn-2"),
      request(9, "req-9", "turn-1"),
    ]);

    expect(
      listTimelineWindowHintsDescending(db, {
        limit: 100,
        beforeSequence: 100,
        sequenceStart: 0,
        threadId: thread.id,
      }),
    ).toEqual([
      { sequence: 9 },
      { sequence: 6 },
      { sequence: 2 },
      { sequence: 1 },
    ]);
    expect(
      listTimelineWindowHintsDescending(db, {
        beforeSequence: 100,
        limit: 10,
        sequenceStart: 0,
        threadId: thread.id,
      }).map((row) => row.sequence),
    ).toEqual([9, 6, 2, 1]);
    expect(
      listTimelineWindowHintsDescending(db, {
        limit: 100,
        beforeSequence: 5,
        sequenceStart: 0,
        threadId: thread.id,
      }),
    ).toEqual([{ sequence: 2 }, { sequence: 1 }]);
    expect(
      listTimelineWindowHintsDescending(db, {
        limit: 100,
        beforeSequence: 100,
        sequenceStart: 5,
        threadId: thread.id,
      }),
    ).toEqual([{ sequence: 9 }, { sequence: 6 }]);
  });

  it.each<{
    name: string;
    overrides?: Record<number, Partial<InsertEventInput>>;
    range?: { maxSeq?: number; sequenceStart?: number };
    expected: number | null;
  }>([
    { name: "a user request inside a tool call span", expected: 3 },
    {
      name: "a steer inside a tool call span",
      overrides: {
        3: {
          data: JSON.stringify({
            initiator: "user",
            input: textInput("steer message"),
            target: { kind: "steer", expectedTurnId: "turn-a" },
          }),
        },
      },
      expected: null,
    },
    {
      name: "a delegation span",
      overrides: { 2: { itemKind: "delegation" } },
      expected: 3,
    },
    {
      name: "a parent whose turn only starts as a nested turn",
      overrides: { 1: { parentToolCallId: "call-outer" } },
      expected: null,
    },
    {
      name: "a parented tool call",
      overrides: { 2: { parentToolCallId: "call-outer" } },
      expected: null,
    },
    {
      name: "an agent-initiated request",
      overrides: {
        3: {
          data: JSON.stringify({
            initiator: "agent",
            input: textInput("agent message"),
            target: { kind: "new-turn" },
          }),
        },
      },
      expected: null,
    },
    {
      name: "a parent before sequenceStart",
      range: { sequenceStart: 3 },
      expected: null,
    },
    { name: "a child after maxSeq", range: { maxSeq: 3 }, expected: null },
    {
      name: "a root turn start after maxSeq",
      overrides: { 1: { sequence: 5 } },
      range: { maxSeq: 4 },
      expected: null,
    },
  ])(
    "finds the parented timeline boundary for $name",
    ({ overrides = {}, range, expected }) => {
      const { db, thread } = setup();

      const rows: InsertEventInput[] = [
        makeEventInput(thread.id, 1, "turn/started", { turnId: "turn-a" }),
        makeEventInput(thread.id, 2, "item/started", {
          turnId: "turn-a",
          itemId: "call-a",
          itemKind: "toolCall",
        }),
        makeEventInput(thread.id, 3, "client/turn/requested", {
          data: {
            initiator: "user",
            input: textInput("user message"),
            target: { kind: "new-turn" },
          },
        }),
        makeEventInput(thread.id, 4, "item/started", {
          turnId: "nested-a",
          itemId: "child-a",
          itemKind: "agentMessage",
          parentToolCallId: "call-a",
        }),
      ];

      insertThreadEvents(
        db,
        rows.map((row) => ({ ...row, ...overrides[row.sequence] })),
      );

      expect(
        getFirstParentedTimelineBoundarySequence(db, {
          maxSeq: 10,
          sequenceStart: 0,
          ...range,
          threadId: thread.id,
        }),
      ).toBe(expected);
    },
  );

  it("updates the parented boundary when nested history appears or is removed", () => {
    const { db, thread } = setup();
    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "turn/started", { turnId: "root" }),
      makeEventInput(thread.id, 2, "item/started", {
        turnId: "root",
        itemId: "parent",
        itemKind: "toolCall",
      }),
      makeEventInput(thread.id, 3, "client/turn/requested", {
        data: {
          initiator: "user",
          input: textInput("next request"),
          target: { kind: "new-turn" },
        },
      }),
    ]);

    const read = (maxSeq: number) =>
      getFirstParentedTimelineBoundarySequence(db, {
        threadId: thread.id,
        sequenceStart: 0,
        maxSeq,
      });

    expect(read(3)).toBeNull();
    insertThreadEvents(db, [
      makeEventInput(thread.id, 4, "turn/started", {
        turnId: "child",
        parentToolCallId: "parent",
        data: { parentToolCallId: "parent" },
      }),
    ]);
    expect(read(3)).toBeNull();
    expect(read(4)).toBe(3);
    db.$client
      .prepare("DELETE FROM events WHERE thread_id = ? AND sequence = 4")
      .run(thread.id);
    expect(read(4)).toBeNull();
    db.$client.close();
  });

  it("loads timeline event windows with sequence bounds and exclusions", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "system/error", {
        data: { message: "before" },
      }),
      makeEventInput(thread.id, 2, "thread/contextWindowUsage/updated", {
        turnId: "turn-1",
        data: createContextWindowUsageData({
          modelContextWindow: 16_000,
          usedTokens: 100,
        }),
      }),
      makeEventInput(thread.id, 3, "system/error", {
        data: { message: "inside" },
      }),
      makeEventInput(thread.id, 4, "system/error", {
        data: { message: "after" },
      }),
    ]);

    expect(
      listStoredTimelineWindowEventRows(db, {
        beforeSequence: 4,
        excludedTypes: ["thread/contextWindowUsage/updated"],
        maxInlineOutputChars: null,
        sequenceStart: 2,
        threadId: thread.id,
      }).map((row) => row.sequence),
    ).toEqual([3]);
    expect(
      listStoredTimelineWindowEventRows(db, {
        excludedTypes: [],
        maxInlineOutputChars: null,
        sequenceStart: 2,
        threadId: thread.id,
      }).map((row) => row.sequence),
    ).toEqual([2, 3, 4]);
    expect(
      listStoredTimelineWindowEventRows(db, {
        beforeSequence: 4,
        maxInlineOutputChars: null,
        sequenceStart: 2,
        threadId: thread.id,
      }).map((row) => row.sequence),
    ).toEqual([2, 3]);
  });

  it("skips superseded backgroundTask progress snapshots in timeline reads", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeBgTaskEvent(thread.id, 1, "item/started", {
        itemId: "task:wf-1",
        turnId: "turn-1",
      }),
      makeBgTaskEvent(thread.id, 2, "item/started", {
        itemId: "task:wf-2",
        turnId: "turn-1",
      }),
      makeBgTaskEvent(thread.id, 3, "item/backgroundTask/progress", {
        itemId: "task:wf-1",
      }),
      makeBgTaskEvent(thread.id, 4, "item/backgroundTask/progress", {
        itemId: "task:wf-1",
      }),
      makeBgTaskEvent(thread.id, 5, "item/backgroundTask/progress", {
        itemId: "task:wf-2",
      }),
      makeBgTaskEvent(thread.id, 6, "item/backgroundTask/progress", {
        itemId: "task:wf-1",
      }),
      makeBgTaskEvent(thread.id, 7, "item/backgroundTask/completed", {
        itemId: "task:wf-2",
      }),
    ]);

    expect(
      listStoredTimelineWindowEventRows(db, {
        maxInlineOutputChars: null,
        sequenceStart: 1,
        threadId: thread.id,
      }).map((row) => row.sequence),
    ).toEqual([1, 2, 6, 7]);
    expect(
      listStoredTimelineWindowEventRows(db, {
        beforeSequence: 6,
        maxInlineOutputChars: null,
        sequenceStart: 1,
        threadId: thread.id,
      }).map((row) => row.sequence),
    ).toEqual([1, 2, 4, 5]);
    expect(
      findStoredTimelineWindowByteBudgetFloor(db, {
        maxDataBytes: 1_000_000,
        maxInlineOutputChars: null,
        sequenceStart: 1,
        threadId: thread.id,
      }),
    ).toEqual({
      eventDataBytes: listStoredTimelineWindowEventRows(db, {
        maxInlineOutputChars: null,
        sequenceStart: 1,
        threadId: thread.id,
      }).reduce((bytes, row) => bytes + Buffer.byteLength(row.data), 0),
      kind: "fits",
    });
    expect(
      findTimelineWindowBudgetFloorSequence(db, {
        eventBudget: 2,
        excludedTypes: [],
        sequenceStart: 0,
        threadId: thread.id,
      }),
    ).toBe(2);
    expect(
      findTimelineWindowBudgetFloorSequence(db, {
        eventBudget: 1,
        excludedTypes: [],
        sequenceStart: 0,
        threadId: thread.id,
      }),
    ).toBe(6);
    expect(
      listStoredConversationOutlineEventRows(db, {
        sequenceStart: 0,
        threadId: thread.id,
      }).map((row) => row.sequence),
    ).toEqual([1, 2, 6]);
  });

  it("omits redundant structural completions and unused payload fields", () => {
    const { db, thread } = setup();

    const toolEvent = (
      sequence: number,
      type: "item/started" | "item/completed",
      id: string,
      extra: Record<string, unknown>,
    ) =>
      makeEventInput(thread.id, sequence, type, {
        turnId: "turn-1",
        itemId: id,
        itemKind: "toolCall",
        data: { item: { type: "toolCall", id, tool: "fixture", ...extra } },
      });

    insertThreadEvents(db, [
      toolEvent(1, "item/started", "tool-1", {
        arguments: { prompt: "large input" },
        status: "pending",
      }),
      toolEvent(2, "item/completed", "tool-1", {
        status: "completed",
        result: "large output",
      }),
      toolEvent(3, "item/completed", "tool-2", {
        status: "completed",
        result: "completion without a start",
      }),
      toolEvent(4, "item/started", "tool-3", {
        arguments: { prompt: "failing input" },
        status: "pending",
      }),
      toolEvent(5, "item/completed", "tool-3", {
        status: "failed",
        error: "large failure output",
      }),
    ]);

    const rows = listStoredConversationOutlineEventRows(db, {
      sequenceStart: 0,
      threadId: thread.id,
    });

    expect(rows.map((row) => row.sequence)).toEqual([1, 3, 4, 5]);
    expect(rows.map((row) => JSON.parse(row.data))).toEqual([
      {
        item: {
          type: "toolCall",
          id: "tool-1",
          tool: "fixture",
          status: "pending",
        },
      },
      {
        item: {
          type: "toolCall",
          id: "tool-2",
          tool: "fixture",
          status: "completed",
        },
      },
      {
        item: {
          type: "toolCall",
          id: "tool-3",
          tool: "fixture",
          status: "pending",
        },
      },
      {
        item: {
          type: "toolCall",
          id: "tool-3",
          tool: "fixture",
          status: "failed",
        },
      },
    ]);
    db.$client.close();
  });

  it("lists accepted input rows for requested client turn sequences", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "client/turn/requested", {
        data: clientTurnRequestData("creq_23456789ab", "first"),
      }),
      makeEventInput(thread.id, 2, "client/turn/requested", {
        data: clientTurnRequestData("creq_23456789ac", "second"),
      }),
      makeEventInput(thread.id, 3, "turn/input/accepted", {
        turnId: "turn-1",
        data: { clientRequestId: "creq_23456789ab" },
      }),
      makeEventInput(thread.id, 4, "turn/input/accepted", {
        turnId: "turn-2",
        data: { clientRequestId: "creq_23456789ad" },
      }),
      makeEventInput(thread.id, 5, "turn/input/accepted", {
        turnId: "turn-3",
        data: { clientRequestId: "creq_23456789ac" },
      }),
    ]);

    expect(
      listStoredTurnInputAcceptedRowsByClientRequestIds(db, {
        threadId: thread.id,
        afterSequence: 2,
        clientRequestIds: ["creq_23456789ab", "creq_23456789ac"],
      }).map((row) => row.sequence),
    ).toEqual([3, 5]);
  });

  it("lists rejected rows for requested client turn sequences", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeEventInput(thread.id, 3, "client/turn/rejected", {
        data: {
          requestId: "creq_23456789ab",
          reason: "provider_rpc_error",
          message: "No active turn",
        },
      }),
      makeEventInput(thread.id, 4, "client/turn/rejected", {
        data: {
          requestId: "creq_23456789ac",
          reason: "provider_rpc_error",
          message: "No active turn",
        },
      }),
    ]);

    expect(
      listStoredTurnRejectedRowsByClientRequestIds(db, {
        threadId: thread.id,
        afterSequence: 2,
        clientRequestIds: ["creq_23456789ac"],
      }).map((row) => row.sequence),
    ).toEqual([4]);
  });

  it("lists only the latest goal-state row per thread, legacy and extension rows alike", () => {
    const { db, project, thread } = setup();
    const otherThread = createCodexThread(db, project.id);
    const unrelatedStateThread = createCodexThread(db, project.id);
    const noStateThread = createCodexThread(db, project.id);

    const goalPayload = (objective: string, n: number) => ({
      objective,
      status: "active",
      tokenBudget: null,
      tokensUsed: n,
      timeUsedSeconds: n,
    });

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "thread/goal/updated", {
        providerThreadId: "provider-thread-1",
        data: goalPayload("Old goal", 1),
      }),
      makeEventInput(thread.id, 2, "thread/goal/cleared", {
        providerThreadId: "provider-thread-1",
        data: {},
      }),
      makeEventInput(otherThread.id, 1, "thread/goal/updated", {
        providerThreadId: "provider-thread-2",
        data: goalPayload("Active goal", 2),
      }),
      makeEventInput(otherThread.id, 2, "thread/extensionState/updated", {
        providerThreadId: "provider-thread-2",
        data: {
          kind: "provider-codex/goal",
          payload: goalPayload("Newer goal", 3),
        },
      }),
      makeEventInput(otherThread.id, 3, "thread/extensionState/updated", {
        providerThreadId: "provider-thread-2",
        data: { kind: "other-plugin/widget", payload: {} },
      }),
      makeEventInput(
        unrelatedStateThread.id,
        1,
        "thread/extensionState/updated",
        {
          providerThreadId: "provider-thread-3",
          data: { kind: "other-plugin/widget", payload: {} },
        },
      ),
    ]);

    const rowsByThreadId = new Map(
      listLatestThreadStateEventRowsByThreadIds(db, {
        threadIds: [
          thread.id,
          otherThread.id,
          unrelatedStateThread.id,
          noStateThread.id,
          thread.id,
        ],
        kind: "provider-codex/goal",
      }).map((row) => [row.threadId, row]),
    );

    expect(rowsByThreadId.get(thread.id)?.type).toBe("thread/goal/cleared");
    expect(rowsByThreadId.get(thread.id)?.sequence).toBe(2);
    expect(rowsByThreadId.get(otherThread.id)?.type).toBe(
      "thread/extensionState/updated",
    );
    expect(rowsByThreadId.get(otherThread.id)?.sequence).toBe(2);
    expect(rowsByThreadId.has(unrelatedStateThread.id)).toBe(false);
    expect(rowsByThreadId.has(noStateThread.id)).toBe(false);
    expect(
      listLatestThreadStateEventRowsByThreadIds(db, {
        threadIds: [],
        kind: "provider-codex/goal",
      }),
    ).toEqual([]);
  });

  describe("repeated latest-state lookups", () => {
    function setupLatestState() {
      const { db, thread } = setup();

      const goalState = (sequence: number) =>
        makeEventInput(thread.id, sequence, "thread/extensionState/updated", {
          providerThreadId: "provider-thread-1",
          data: {
            kind: "provider-codex/goal",
            payload: { objective: `goal-${sequence}` },
          },
        });

      const otherState = (sequence: number) =>
        makeEventInput(thread.id, sequence, "thread/extensionState/updated", {
          providerThreadId: "provider-thread-1",
          data: { kind: "other-plugin/widget", payload: {} },
        });

      const latestSequence = () =>
        listLatestThreadStateEventRowsByThreadIds(db, {
          threadIds: [thread.id],
          kind: "provider-codex/goal",
        }).map((row) => row.sequence);

      const deleteSequences = (sequences: readonly number[]) => {
        for (const sequence of sequences) {
          db.$client
            .prepare("DELETE FROM events WHERE thread_id = ? AND sequence = ?")
            .run(thread.id, sequence);
        }
      };

      return {
        db,
        thread,
        goalState,
        otherState,
        latestSequence,
        deleteSequences,
      };
    }

    it("picks up newer matching state and goal events", () => {
      const { db, thread, goalState, otherState, latestSequence } =
        setupLatestState();

      insertThreadEvents(db, [goalState(1), otherState(2)]);
      expect(latestSequence()).toEqual([1]);

      insertThreadEvents(db, [otherState(3), goalState(4)]);
      expect(latestSequence()).toEqual([4]);

      insertThreadEvents(db, [
        makeEventInput(thread.id, 5, "thread/goal/cleared", { data: {} }),
        otherState(6),
      ]);
      expect(latestSequence()).toEqual([5]);
    });

    it("rescans after a rewind replaces events at already-scanned sequences", () => {
      const { db, thread, goalState, otherState, latestSequence } =
        setupLatestState();

      insertThreadEvents(db, [goalState(1), otherState(2)]);
      expect(latestSequence()).toEqual([1]);

      db.transaction((tx) =>
        deleteThreadEventSuffixInTransaction(tx, {
          cutoffSequence: 2,
          oldMaxSequence: 2,
          threadId: thread.id,
        }),
      );
      insertThreadEvents(db, [goalState(2), otherState(3)]);
      expect(latestSequence()).toEqual([2]);
    });

    it("falls back to an older row when the remembered latest row is gone", () => {
      const { db, goalState, otherState, latestSequence, deleteSequences } =
        setupLatestState();

      insertThreadEvents(db, [goalState(1), goalState(2), otherState(3)]);
      expect(latestSequence()).toEqual([2]);
      deleteSequences([2]);
      expect(latestSequence()).toEqual([1]);
    });

    it("rescans when state rows were removed below the scanned sequence", () => {
      const { db, goalState, otherState, latestSequence, deleteSequences } =
        setupLatestState();

      insertThreadEvents(db, [goalState(1), otherState(2), otherState(3)]);
      expect(latestSequence()).toEqual([1]);
      deleteSequences([2, 3]);
      insertThreadEvents(db, [goalState(2)]);
      expect(latestSequence()).toEqual([2]);
    });

    it("does not remember state read from a rolled-back transaction", () => {
      const { db, goalState, otherState, latestSequence } = setupLatestState();

      insertThreadEvents(db, [goalState(1), otherState(2)]);
      expect(() =>
        db.transaction(() => {
          insertThreadEvents(db, [goalState(3), otherState(4)]);
          expect(latestSequence()).toEqual([3]);
          throw new Error("roll back");
        }),
      ).toThrow("roll back");
      insertThreadEvents(db, [goalState(3), goalState(4)]);
      expect(latestSequence()).toEqual([4]);
    });

    it("keeps bounded head lookups exact while the cache is warm", () => {
      const { db, thread, goalState, otherState, latestSequence } =
        setupLatestState();

      insertThreadEvents(db, [goalState(1), otherState(2), goalState(3)]);
      expect(latestSequence()).toEqual([3]);
      expect(
        listLatestThreadStateEventRowsByThreadIds(db, {
          threadIds: [thread.id],
          beforeSequence: 3,
          kind: "provider-codex/goal",
        }).map((row) => row.sequence),
      ).toEqual([1]);
    });
  });

  it("batches latest goal lookups above the SQLite variable limit", () => {
    const { db, project, thread } = setup();
    const finalBatchThread = createCodexThread(db, project.id);

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "thread/goal/updated", {
        data: { objective: "First batch goal" },
      }),
      makeEventInput(finalBatchThread.id, 1, "thread/goal/updated", {
        data: { objective: "Final batch goal" },
      }),
    ]);

    const threadIds = Array.from({ length: 32_767 }, (_, index) =>
      index === 0
        ? thread.id
        : index === 32_766
          ? finalBatchThread.id
          : `thr_missing_goal_${index}`,
    );

    const rows = listLatestThreadStateEventRowsByThreadIds(db, {
      threadIds,
      kind: "provider-codex/goal",
    });

    expect(rows.map((row) => row.threadId).sort()).toEqual(
      [thread.id, finalBatchThread.id].sort(),
    );
  });

  it("lists only open accepted turn inputs after the latest interruption", () => {
    const { db, project, thread } = setup();
    const otherThread = createCodexThread(db, project.id);

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "turn/input/accepted", {
        turnId: "turn-completed",
        data: { clientRequestId: "creq_23456789aa" },
      }),
      makeEventInput(thread.id, 2, "turn/completed", {
        turnId: "turn-completed",
        data: { status: "completed" },
      }),
      makeEventInput(thread.id, 3, "turn/input/accepted", {
        turnId: "turn-interrupted",
        data: { clientRequestId: "creq_23456789ab" },
      }),
      makeEventInput(thread.id, 4, "system/thread/interrupted", {
        data: { reason: "user" },
      }),
      makeEventInput(thread.id, 5, "turn/input/accepted", {
        turnId: "turn-open",
        data: { clientRequestId: "creq_23456789ac" },
      }),
      makeEventInput(otherThread.id, 1, "turn/input/accepted", {
        turnId: "turn-other-open",
        data: { clientRequestId: "creq_23456789ad" },
      }),
    ]);

    const rowsByThreadId = new Map(
      listOpenTurnInputAcceptedRowsByThreadIds(db, {
        threadIds: [thread.id, otherThread.id, thread.id],
      }).map((row) => [row.threadId, row]),
    );

    expect(rowsByThreadId.get(thread.id)?.sequence).toBe(5);
    expect(rowsByThreadId.get(otherThread.id)?.sequence).toBe(1);
  });

  it("lists client turn request rows by thread/request keys", () => {
    const { db, project, thread } = setup();
    const otherThread = createCodexThread(db, project.id);

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "client/turn/requested", {
        data: clientTurnRequestData("creq_23456789aa", "first"),
      }),
      makeEventInput(thread.id, 2, "client/turn/requested", {
        data: clientTurnRequestData("creq_23456789ab", "ignored"),
      }),
      makeEventInput(otherThread.id, 1, "client/turn/requested", {
        data: clientTurnRequestData("creq_23456789aa", "same id elsewhere"),
      }),
    ]);

    const rowsByThreadId = new Map(
      listStoredClientTurnRequestRowsByKeys(db, {
        keys: [
          {
            beforeSequence: 10,
            threadId: thread.id,
            requestId: "creq_23456789aa",
          },
          {
            beforeSequence: 10,
            threadId: otherThread.id,
            requestId: "creq_23456789aa",
          },
          {
            beforeSequence: 10,
            threadId: thread.id,
            requestId: "creq_23456789aa",
          },
        ],
      }).map((row) => [row.threadId, row]),
    );

    expect(rowsByThreadId.get(thread.id)?.sequence).toBe(1);
    expect(rowsByThreadId.get(otherThread.id)?.sequence).toBe(1);
    expect(rowsByThreadId.size).toBe(2);
    expect(
      listStoredClientTurnRequestRowsByKeys(db, {
        keys: [
          {
            beforeSequence: 10,
            threadId: thread.id,
            requestId: "creq_23456789ab",
          },
          {
            beforeSequence: 10,
            threadId: thread.id,
            requestId: "creq_23456789aa",
          },
        ],
      }).map((row) => row.sequence),
    ).toEqual([1, 2]);
  });

  it("returns the latest matching request before the accepted sequence", () => {
    const { db, thread } = setup();
    const requestId = "creq_23456789ab";

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "client/turn/requested", {
        data: clientTurnRequestData(requestId, "first"),
      }),
      makeEventInput(thread.id, 2, "client/turn/requested", {
        data: clientTurnRequestData("creq_23456789aa", "other request"),
      }),
      makeEventInput(thread.id, 3, "client/turn/requested", {
        data: clientTurnRequestData(requestId, "resent"),
      }),
      makeEventInput(thread.id, 5, "client/turn/requested", {
        data: clientTurnRequestData(requestId, "after acceptance"),
      }),
    ]);

    const sequenceBefore = (beforeSequence: number | null) =>
      listStoredClientTurnRequestRowsByKeys(db, {
        keys: [{ beforeSequence, requestId, threadId: thread.id }],
      }).map((row) => row.sequence);

    expect(sequenceBefore(null)).toEqual([5]);
    expect(sequenceBefore(4)).toEqual([3]);
    expect(sequenceBefore(3)).toEqual([1]);
    expect(sequenceBefore(1)).toEqual([]);
    expect(
      listStoredClientTurnRequestRowsByKeys(db, {
        keys: [
          { beforeSequence: 2, requestId, threadId: thread.id },
          { beforeSequence: 4, requestId, threadId: thread.id },
          { beforeSequence: 4, requestId, threadId: "thr_missing_request" },
        ],
      }).map((row) => row.sequence),
    ).toEqual([3]);
  });

  it("lists client turn request ids in range with a storage predicate", () => {
    const { db, project, thread } = setup();
    const otherThread = createCodexThread(db, project.id);

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "client/turn/requested", {
        data: clientTurnRequestData("creq_23456789ab", "first"),
      }),
      makeEventInput(thread.id, 2, "system/error", {
        data: { code: "debug", message: "ignored" },
      }),
      makeEventInput(thread.id, 3, "client/turn/requested", {
        data: clientTurnRequestData("creq_23456789ac", "second"),
      }),
      makeEventInput(otherThread.id, 1, "client/turn/requested", {
        data: clientTurnRequestData("creq_23456789ad", "other thread"),
      }),
    ]);

    expect(
      listStoredClientTurnRequestIdsInRange(db, {
        threadId: thread.id,
        seqStart: 1,
        seqEnd: 3,
      }),
    ).toEqual(["creq_23456789ab", "creq_23456789ac"]);
    expect(
      listStoredClientTurnRequestIdsInRange(db, {
        threadId: thread.id,
        seqStart: 2,
        seqEnd: 3,
      }),
    ).toEqual(["creq_23456789ac"]);
  });

  it("appends stored thread events and exposes the latest thread runtime markers", () => {
    const { db, thread } = setup();

    const firstSequence = appendStoredThreadEvent(db, noopNotifier, {
      threadId: thread.id,
      scope: threadScope(),
      type: "client/turn/requested",
      data: {
        direction: "outbound",
        source: "spawn",
        initiator: "user",
        senderThreadId: null,
        requestId: "creq_runtime",
        input: textInput("start"),
        target: { kind: "thread-start" },
        request: { method: "thread/start", params: {} },
        execution: {
          model: "gpt-5",
          reasoningLevel: "medium",
          permissionMode: "workspace-write",
          source: "client/turn/requested",
          serviceTier: "default",
        },
      },
    });

    const secondSequence = db.transaction(
      (tx) =>
        appendStoredThreadEventInTransaction(tx, {
          threadId: thread.id,
          scope: turnScope("turn_1"),
          providerThreadId: "provider_thr_1",
          type: "turn/started",
          data: { providerThreadId: "provider_thr_1" },
        }),
      { behavior: "immediate" },
    );

    expect(firstSequence).toBe(1);
    expect(secondSequence).toBe(2);
    expect(getActiveStoredTurnId(db, thread.id)).toBe("turn_1");
    expect(getLastStoredProviderThreadId(db, thread.id)).toBeNull();
    appendStoredThreadEvent(db, noopNotifier, {
      threadId: thread.id,
      scope: threadScope(),
      providerThreadId: "provider_thr_1",
      type: "thread/identity",
      data: { providerThreadId: "provider_thr_1" },
    });
    expect(getLastStoredProviderThreadId(db, thread.id)).toBe("provider_thr_1");
    expect(getLastStoredTurnRequestEvent(db, thread.id)).toMatchObject({
      threadId: thread.id,
      sequence: 1,
      type: "client/turn/requested",
    });

    appendStoredThreadEvent(db, noopNotifier, {
      threadId: thread.id,
      scope: turnScope("turn_1"),
      providerThreadId: "provider_thr_1",
      type: "turn/completed",
      data: { providerThreadId: "provider_thr_1", status: "completed" },
    });
    expect(getActiveStoredTurnId(db, thread.id)).toBeNull();
    appendStoredThreadEvent(db, noopNotifier, {
      threadId: thread.id,
      scope: turnScope("turn_1"),
      providerThreadId: "provider_thr_1",
      type: "turn/started",
      data: { providerThreadId: "provider_thr_1" },
    });
    expect(getActiveStoredTurnId(db, thread.id)).toBeNull();
  });

  it("preserves the latest provider thread id after an environment directory update", () => {
    const { db, thread } = setup();

    const appendIdentity = (providerThreadId: string) =>
      appendStoredThreadEvent(db, noopNotifier, {
        threadId: thread.id,
        scope: threadScope(),
        providerThreadId,
        type: "thread/identity",
        data: { providerThreadId },
      });

    const appendClear = (operationId: string) =>
      appendStoredThreadEvent(db, noopNotifier, {
        threadId: thread.id,
        scope: threadScope(),
        type: "system/operation",
        data: {
          operation: THREAD_CONTEXT_CLEAR_OPERATION,
          operationId,
          status: "completed",
          message: "Context cleared",
        },
      });

    appendIdentity("provider_old");
    expect(getLastStoredProviderThreadId(db, thread.id)).toBe("provider_old");

    appendStoredThreadEvent(db, noopNotifier, {
      threadId: thread.id,
      scope: threadScope(),
      type: "system/operation",
      data: {
        operation: "environment_directory_update",
        operationId: "evt_environment_switch",
        status: "completed",
        message: "Updated environment directory",
        metadata: {
          nextEnvironmentId: "env_next",
          nextPath: "/tmp/next",
          previousEnvironmentId: "env_previous",
          previousPath: "/tmp/previous",
        },
      },
    });
    expect(getLastStoredProviderThreadId(db, thread.id)).toBe("provider_old");
    appendStoredThreadEvent(db, noopNotifier, {
      threadId: thread.id,
      scope: turnScope("turn_1"),
      providerThreadId: "provider_old",
      type: "turn/completed",
      data: { providerThreadId: "provider_old", status: "completed" },
    });
    expect(getLastStoredProviderThreadId(db, thread.id)).toBe("provider_old");
    appendClear("evt_context_clear");
    expect(getLastStoredProviderThreadId(db, thread.id)).toBeNull();
    appendClear("evt_context_clear_again");
    expect(getLastStoredProviderThreadId(db, thread.id)).toBeNull();
    appendIdentity("provider_new");
    expect(getLastStoredProviderThreadId(db, thread.id)).toBe("provider_new");
  });

  it("omits provider identities before a clear from batched interruption state", () => {
    const { db, thread } = setup();

    appendStoredThreadEvent(db, noopNotifier, {
      threadId: thread.id,
      scope: threadScope(),
      providerThreadId: "provider_old",
      type: "thread/identity",
      data: { providerThreadId: "provider_old" },
    });
    appendStoredThreadEvent(db, noopNotifier, {
      threadId: thread.id,
      scope: threadScope(),
      type: "system/operation",
      data: {
        operation: THREAD_CONTEXT_CLEAR_OPERATION,
        operationId: "evt_context_clear",
        status: "completed",
        message: "Context cleared",
      },
    });

    expect(
      listThreadTurnInterruptionEventStates(db, { threadIds: [thread.id] }),
    ).toEqual([
      { activeTurnId: null, latestProviderThreadId: null, threadId: thread.id },
    ]);
  });

  it("uses only the latest completed clear as the visible epoch boundary", () => {
    const { db, thread } = setup();
    appendStoredThreadEvent(db, noopNotifier, {
      threadId: thread.id,
      scope: threadScope(),
      providerThreadId: "provider_old",
      type: "thread/identity",
      data: { providerThreadId: "provider_old" },
    });

    const failedSequence = appendStoredThreadEvent(db, noopNotifier, {
      threadId: thread.id,
      scope: threadScope(),
      type: "system/operation",
      data: {
        operation: THREAD_CONTEXT_CLEAR_OPERATION,
        operationId: "failed_context_clear",
        status: "failed",
        message: "Clear failed",
      },
    });

    expect(getLastStoredProviderThreadId(db, thread.id)).toBe("provider_old");
    expect(
      getLatestCompletedThreadContextClearSequence(db, { threadId: thread.id }),
    ).toBeNull();

    const completedSequence = appendStoredThreadEvent(db, noopNotifier, {
      threadId: thread.id,
      scope: threadScope(),
      type: "system/operation",
      data: {
        operation: THREAD_CONTEXT_CLEAR_OPERATION,
        operationId: "completed_context_clear",
        status: "completed",
        message: "Context cleared",
      },
    });

    expect(
      getLatestCompletedThreadContextClearSequence(db, {
        atOrBeforeSequence: failedSequence,
        threadId: thread.id,
      }),
    ).toBeNull();
    expect(
      getLatestCompletedThreadContextClearSequence(db, { threadId: thread.id }),
    ).toBe(completedSequence);
    expect(listEvents(db, { threadId: thread.id })).toHaveLength(3);
  });

  it("ignores delegated child turn starts when reconstructing the active stored turn", () => {
    const { db, thread } = setup();

    appendStoredThreadEvent(db, noopNotifier, {
      threadId: thread.id,
      scope: turnScope("root_turn"),
      providerThreadId: "provider_thr_1",
      type: "turn/started",
      data: { providerThreadId: "provider_thr_1" },
    });
    appendStoredThreadEvent(db, noopNotifier, {
      threadId: thread.id,
      scope: turnScope("child_turn"),
      providerThreadId: "provider_thr_1",
      type: "turn/started",
      data: {
        providerThreadId: "provider_thr_1",
        parentToolCallId: "delegation-1",
      },
    });
    expect(getActiveStoredTurnId(db, thread.id)).toBe("root_turn");

    appendStoredThreadEvent(db, noopNotifier, {
      threadId: thread.id,
      scope: turnScope("root_turn"),
      providerThreadId: "provider_thr_1",
      type: "turn/completed",
      data: { providerThreadId: "provider_thr_1", status: "completed" },
    });
    expect(getActiveStoredTurnId(db, thread.id)).toBeNull();
  });

  it("appends stored thread events in one transaction with per-thread sequences", () => {
    const { db, project, thread } = setup();
    const otherThread = createCodexThread(db, project.id);

    const sequences = db.transaction(
      (tx) =>
        appendStoredThreadEventsInTransaction(tx, [
          {
            threadId: thread.id,
            scope: turnScope("turn_1"),
            providerThreadId: "provider_thr_1",
            type: "turn/started",
            data: { providerThreadId: "provider_thr_1" },
          },
          {
            threadId: thread.id,
            scope: turnScope("turn_1"),
            providerThreadId: "provider_thr_1",
            type: "turn/completed",
            data: { providerThreadId: "provider_thr_1", status: "interrupted" },
          },
          {
            threadId: otherThread.id,
            scope: threadScope(),
            type: "system/thread/interrupted",
            data: { reason: "host-daemon-restarted" },
          },
        ]),
      { behavior: "immediate" },
    );

    expect(sequences).toEqual([1, 2, 1]);
    expect(
      listEvents(db, { threadId: thread.id }).map((event) => event.sequence),
    ).toEqual([1, 2]);
    expect(
      listEvents(db, { threadId: otherThread.id }).map(
        (event) => event.sequence,
      ),
    ).toEqual([1]);
  });

  it("lists only requested turn keys that have a stored turn/completed", () => {
    const { db, project, thread } = setup();
    const otherThread = createCodexThread(db, project.id);

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "turn/started", {
        turnId: "turn_a",
        data: { providerThreadId: "provider_a" },
      }),
      makeEventInput(thread.id, 2, "turn/completed", {
        turnId: "turn_a",
        data: {
          providerThreadId: "provider_a",
          turnId: "turn_a",
          status: "completed",
        },
      }),
      makeEventInput(thread.id, 3, "turn/started", {
        turnId: "turn_open",
        data: { providerThreadId: "provider_a" },
      }),
      makeEventInput(otherThread.id, 1, "turn/completed", {
        turnId: "turn_b",
        data: {
          providerThreadId: "provider_b",
          turnId: "turn_b",
          status: "completed",
        },
      }),
      makeEventInput(otherThread.id, 2, "turn/started", {
        turnId: "turn_a",
        data: { providerThreadId: "provider_b" },
      }),
    ]);

    expect(listStoredTurnCompletedKeys(db, { keys: [] })).toEqual([]);
    expect(
      listStoredTurnCompletedKeys(db, {
        keys: [
          { threadId: thread.id, turnId: "turn_a" },
          { threadId: thread.id, turnId: "turn_a" },
          { threadId: thread.id, turnId: "turn_open" },
          { threadId: otherThread.id, turnId: "turn_a" },
          { threadId: "thr_missing", turnId: "turn_b" },
        ],
      }),
    ).toEqual([{ threadId: thread.id, turnId: "turn_a" }]);
  });

  it("lists stored turn/completed keys across lookup chunks", () => {
    const { db, thread } = setup();
    const turnIds = Array.from({ length: 520 }, (_, index) => `turn_${index}`);
    insertThreadEvents(
      db,
      turnIds.flatMap((turnId, index) => [
        makeEventInput(thread.id, index * 2 + 1, "turn/started", {
          turnId,
          data: { providerThreadId: "provider_chunked" },
        }),
        ...(index % 3 === 0
          ? []
          : [
              makeEventInput(thread.id, index * 2 + 2, "turn/completed", {
                turnId,
                data: {
                  providerThreadId: "provider_chunked",
                  status: "completed",
                },
              }),
            ]),
      ]),
    );

    const completedKeys = listStoredTurnCompletedKeys(db, {
      keys: turnIds.map((turnId) => ({ threadId: thread.id, turnId })),
    });

    expect(
      completedKeys
        .map((key) => key.turnId)
        .sort((left, right) => left.localeCompare(right)),
    ).toEqual(
      turnIds
        .filter((_, index) => index % 3 !== 0)
        .sort((left, right) => left.localeCompare(right)),
    );
    expect(completedKeys.every((key) => key.threadId === thread.id)).toBe(true);
  });

  it("lists active turn and latest provider state for thread interruption", () => {
    const { db, project, thread } = setup();
    const completedThread = createCodexThread(db, project.id);
    const noProviderThread = createCodexThread(db, project.id);
    const noEventThread = createCodexThread(db, project.id);

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "thread/identity", {
        providerThreadId: "provider_active",
        data: { providerThreadId: "provider_active" },
      }),
      makeEventInput(completedThread.id, 1, "thread/identity", {
        providerThreadId: "provider_done",
        data: { providerThreadId: "provider_done" },
      }),
      makeEventInput(thread.id, 2, "turn/started", {
        turnId: "turn_active",
        providerThreadId: "provider_active",
        data: { providerThreadId: "provider_active", turnId: "turn_active" },
      }),
      makeEventInput(completedThread.id, 2, "turn/started", {
        turnId: "turn_done",
        providerThreadId: "provider_done",
        data: { providerThreadId: "provider_done", turnId: "turn_done" },
      }),
      makeEventInput(completedThread.id, 3, "turn/completed", {
        turnId: "turn_done",
        providerThreadId: "provider_done",
        data: {
          providerThreadId: "provider_done",
          turnId: "turn_done",
          status: "completed",
        },
      }),
      makeEventInput(noProviderThread.id, 1, "turn/started", {
        turnId: "turn_no_provider",
        providerThreadId: null,
        data: { providerThreadId: null, turnId: "turn_no_provider" },
      }),
    ]);

    expect(
      listThreadTurnInterruptionEventStates(db, {
        threadIds: [
          thread.id,
          completedThread.id,
          noProviderThread.id,
          noEventThread.id,
        ],
      }),
    ).toEqual([
      {
        activeTurnId: "turn_active",
        latestProviderThreadId: "provider_active",
        threadId: thread.id,
      },
      {
        activeTurnId: null,
        latestProviderThreadId: "provider_done",
        threadId: completedThread.id,
      },
      {
        activeTurnId: "turn_no_provider",
        latestProviderThreadId: null,
        threadId: noProviderThread.id,
      },
      {
        activeTurnId: null,
        latestProviderThreadId: null,
        threadId: noEventThread.id,
      },
    ]);
  });

  it("ignores delegated child turn starts for thread interruption active-turn lookup", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "thread/identity", {
        providerThreadId: "provider_thr_1",
        data: { providerThreadId: "provider_thr_1" },
      }),
      makeEventInput(thread.id, 2, "turn/started", {
        turnId: "root_turn",
        providerThreadId: "provider_thr_1",
        data: { providerThreadId: "provider_thr_1", turnId: "root_turn" },
      }),
      makeEventInput(thread.id, 3, "turn/started", {
        turnId: "child_turn",
        providerThreadId: "provider_thr_1",
        parentToolCallId: "delegation-1",
        data: {
          providerThreadId: "provider_thr_1",
          turnId: "child_turn",
          parentToolCallId: "delegation-1",
        },
      }),
    ]);

    expect(
      listThreadTurnInterruptionEventStates(db, { threadIds: [thread.id] }),
    ).toEqual([
      {
        activeTurnId: "root_turn",
        latestProviderThreadId: "provider_thr_1",
        threadId: thread.id,
      },
    ]);
  });

  it("returns high-water marks for specific threads", () => {
    const { db, project, thread } = setup();
    const thread2 = createCodexThread(db, project.id);

    insertThreadEvents(db, [
      makeEventInput(thread.id, 10, "system/error"),
      makeEventInput(thread2.id, 3, "system/error"),
    ]);

    const hwm = getHighWaterMarks(db, [thread.id]);
    expect(hwm[thread.id]).toBe(10);
    expect(hwm[thread2.id]).toBeUndefined();
  });

  it("omits empty threads and batches deduplicated high-water mark lookups", () => {
    const { db, thread } = setup();
    insertThreadEvents(db, [makeEventInput(thread.id, 10, "system/error")]);
    const missing = Array.from({ length: 32_767 }, (_, i) => `missing-${i}`);
    expect(getHighWaterMarks(db, [thread.id, ...missing, thread.id])).toEqual({
      [thread.id]: 10,
    });
    expect(getHighWaterMarks(db, [])).toEqual({});
  });

  it("returns the latest sequence for a thread", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeEventInput(thread.id, 2, "system/error"),
      makeEventInput(thread.id, 5, "system/error"),
    ]);
    expect(getLatestThreadSequence(db, { threadId: thread.id })).toBe(5);
  });

  it("prunes resolved reasoning deltas but preserves the first delta row per stream type", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "item/reasoning/textDelta", {
        turnId: "turn-1",
        itemId: "reasoning-1",
        data: { itemId: "reasoning-1", delta: "raw " },
      }),
      makeEventInput(thread.id, 2, "item/reasoning/textDelta", {
        turnId: "turn-1",
        itemId: "reasoning-1",
        data: { itemId: "reasoning-1", delta: "content" },
      }),
      makeEventInput(thread.id, 3, "item/reasoning/summaryTextDelta", {
        turnId: "turn-1",
        itemId: "reasoning-1",
        data: { itemId: "reasoning-1", delta: "summary " },
      }),
      makeEventInput(thread.id, 4, "item/reasoning/summaryTextDelta", {
        turnId: "turn-1",
        itemId: "reasoning-1",
        data: { itemId: "reasoning-1", delta: "content" },
      }),
      makeEventInput(thread.id, 5, "item/completed", {
        turnId: "turn-1",
        itemId: "reasoning-1",
        itemKind: "reasoning",
        data: {
          item: {
            id: "reasoning-1",
            type: "reasoning",
            content: ["raw content"],
            summary: ["summary content"],
          },
        },
      }),
    ]);

    expect(pruneThreadEvents(db, "resolved-items")).toBe(2);
    expect(
      listEvents(db, { threadId: thread.id }).map((event) => event.sequence),
    ).toEqual([1, 3, 5]);
  });

  it("keeps only the latest backgroundTask progress row while the task runs", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeBgTaskEvent(thread.id, 1, "item/started", {
        itemId: "task:wf-1",
        turnId: "turn-1",
      }),
      makeBgTaskEvent(thread.id, 2, "item/backgroundTask/progress", {
        itemId: "task:wf-1",
      }),
      makeBgTaskEvent(thread.id, 3, "item/backgroundTask/progress", {
        itemId: "task:wf-1",
      }),
      makeBgTaskEvent(thread.id, 4, "item/backgroundTask/progress", {
        itemId: "task:wf-1",
      }),
    ]);

    expect(pruneThreadEvents(db, "resolved-items")).toBe(2);
    expect(
      listEvents(db, { threadId: thread.id }).map((event) => event.sequence),
    ).toEqual([1, 4]);
  });

  it("removes all backgroundTask progress rows once the completed event exists", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeBgTaskEvent(thread.id, 1, "item/started", {
        itemId: "task:wf-1",
        turnId: "turn-1",
      }),
      makeBgTaskEvent(thread.id, 2, "item/backgroundTask/progress", {
        itemId: "task:wf-1",
      }),
      makeBgTaskEvent(thread.id, 3, "item/backgroundTask/progress", {
        itemId: "task:wf-1",
      }),
      makeBgTaskEvent(thread.id, 4, "item/backgroundTask/completed", {
        itemId: "task:wf-1",
      }),
    ]);

    expect(pruneThreadEvents(db, "resolved-items")).toBe(2);
    expect(
      listEvents(db, { threadId: thread.id }).map((event) => event.sequence),
    ).toEqual([1, 4]);
  });

  it("prunes settled tasks without touching another in-flight task's rows", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeBgTaskEvent(thread.id, 1, "item/backgroundTask/progress", {
        itemId: "task:wf-1",
      }),
      makeBgTaskEvent(thread.id, 2, "item/backgroundTask/progress", {
        itemId: "task:wf-2",
      }),
      makeBgTaskEvent(thread.id, 3, "item/backgroundTask/completed", {
        itemId: "task:wf-1",
        taskStatus: "running",
      }),
    ]);

    expect(pruneThreadEvents(db, "resolved-items")).toBe(1);
    expect(
      listEvents(db, { threadId: thread.id }).map((event) => event.sequence),
    ).toEqual([2, 3]);
  });

  it("returns only the highest-sequence backgroundTask state row per item", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeBgTaskEvent(thread.id, 1, "item/started", {
        itemId: "task:wf-1",
        turnId: "turn-1",
      }),
      makeBgTaskEvent(thread.id, 2, "item/backgroundTask/progress", {
        itemId: "task:wf-1",
      }),
      makeBgTaskEvent(thread.id, 3, "item/backgroundTask/progress", {
        itemId: "task:wf-2",
      }),
      makeBgTaskEvent(thread.id, 4, "item/backgroundTask/completed", {
        itemId: "task:wf-1",
      }),
      makeBgTaskEvent(thread.id, 5, "item/backgroundTask/progress", {
        itemId: "task:wf-other",
      }),
      makeEventInput(thread.id, 6, "item/delegation/completed", {
        providerThreadId: "provider-thread-1",
        itemId: "delegation-1",
        itemKind: "delegation",
        data: {
          item: {
            type: "delegation",
            id: "delegation-1",
            childRef: "agent-1",
            label: "Background audit",
            status: "completed",
            background: true,
          },
        },
      }),
    ]);

    const rows = listLatestBackgroundTaskStateRowsByItemIds(db, {
      threadId: thread.id,
      itemIds: ["task:wf-1", "task:wf-2", "delegation-1"],
    });

    expect(
      rows.map((row) => ({
        itemId: row.itemId,
        sequence: row.sequence,
        type: row.type,
      })),
    ).toEqual([
      {
        itemId: "task:wf-2",
        sequence: 3,
        type: "item/backgroundTask/progress",
      },
      {
        itemId: "task:wf-1",
        sequence: 4,
        type: "item/backgroundTask/completed",
      },
      {
        itemId: "delegation-1",
        sequence: 6,
        type: "item/delegation/completed",
      },
    ]);
    expect(
      listLatestBackgroundTaskStateRowsByItemIds(db, {
        threadId: thread.id,
        itemIds: [],
      }),
    ).toEqual([]);
  });

  it.each(["matched", "missing"])(
    "keeps task-state lookup bounded as unrelated history grows (%s)",
    (kind) => {
      const { db, thread } = setup();

      try {
        const itemIds = [
          "task:selected",
          "delegation:selected",
          "task:missing",
        ];

        if (kind === "matched") {
          insertThreadEvents(db, [
            makeEventInput(thread.id, 1, "item/backgroundTask/progress", {
              itemId: itemIds[0]!,
              itemKind: "backgroundTask",
            }),
            makeEventInput(thread.id, 2, "item/delegation/completed", {
              itemId: itemIds[1]!,
              itemKind: "delegation",
            }),
          ]);
        }

        const read = () =>
          listLatestBackgroundTaskStateRowsByItemIds(db, {
            threadId: thread.id,
            itemIds,
            beforeSequence: 100_000,
          });

        const expected = kind === "matched" ? [1, 2] : [];
        expect(read().map((row) => row.sequence)).toEqual(expected);

        const { smallMs, largeMs } = runScalingProbe(
          db,
          thread.id,
          "timeline-task-state-size-scaling",
          read,
          { kind },
        );

        expect(read().map((row) => row.sequence)).toEqual(expected);
        expect(largeMs).toBeLessThan(Math.max(2, smallMs * 8));
      } finally {
        db.$client.close();
      }
    },
  );

  it.each(["matched", "missing"])(
    "keeps parent backfill bounded as unrelated history grows (%s)",
    (kind) => {
      const { db, project, thread } = setup();

      try {
        const otherThread = createCodexThread(db, project.id);

        const requestedIds = [
          "parent-tool",
          "parent-delegation",
          "parent-tool",
        ];

        const fixture = (
          sequence: number,
          itemId: string,
          itemKind: InsertEventInput["itemKind"],
          type: ThreadEventType,
          threadId = thread.id,
        ) =>
          makeEventInput(threadId, sequence, type, {
            turnId: "fixture-turn",
            itemId,
            itemKind,
            data: {
              item: { id: itemId, type: itemKind, result: "x".repeat(400) },
            },
          });

        insertThreadEvents(db, [
          fixture(1, "parent-tool", "toolCall", "item/started"),
          fixture(2, "parent-delegation", "delegation", "item/started"),
          fixture(3, "parent-tool", "toolCall", "item/completed"),
          fixture(4, "parent-delegation", "delegation", "item/completed"),
          fixture(5, "parent-tool", "agentMessage", "item/completed"),
          fixture(6, "parent-tool", "toolCall", "item/delegation/progress"),
          fixture(1, "parent-tool", "toolCall", "item/started", otherThread.id),
        ]);

        const read = () =>
          listStoredDelegatingItemRowsByItemIds(db, {
            threadId: thread.id,
            itemIds: kind === "matched" ? requestedIds : ["missing-parent"],
            maxInlineOutputChars: 64,
          });

        const expected = kind === "matched" ? [1, 2, 3, 4] : [];
        expect(read().map((row) => row.sequence)).toEqual(expected);
        expect(
          listStoredDelegatingItemRowsByItemIds(db, {
            threadId: thread.id,
            itemIds: [],
            maxInlineOutputChars: 64,
          }),
        ).toEqual([]);

        if (kind === "matched") {
          expect(JSON.parse(read()[0]!.data).item.result).toBe(
            "x".repeat(64) + "\n…[336 more characters truncated]",
          );
        }

        const { smallMs, largeMs } = runScalingProbe(
          db,
          thread.id,
          "timeline-parent-backfill-size-scaling",
          read,
          { kind },
        );

        expect(read().map((row) => row.sequence)).toEqual(expected);
        expect(largeMs).toBeLessThan(Math.max(1, smallMs * 8));
      } finally {
        db.$client.close();
      }
    },
  );

  it("returns latest non-terminal open backgroundTask state rows for a thread", () => {
    const { db, project, thread } = setup();
    const otherThread = createCodexThread(db, project.id);

    insertThreadEvents(db, [
      makeBgTaskEvent(thread.id, 1, "item/started", {
        itemId: "task:wf-start-only",
        turnId: "turn-1",
      }),
      makeBgTaskEvent(thread.id, 2, "item/started", {
        itemId: "task:wf-progress",
        turnId: "turn-1",
      }),
      makeBgTaskEvent(thread.id, 3, "item/backgroundTask/progress", {
        itemId: "task:wf-progress",
      }),
      makeBgTaskEvent(thread.id, 4, "item/started", {
        itemId: "task:wf-terminal-progress",
        turnId: "turn-1",
      }),
      makeBgTaskEvent(thread.id, 5, "item/backgroundTask/progress", {
        itemId: "task:wf-terminal-progress",
        itemStatus: "completed",
        taskStatus: "completed",
      }),
      makeBgTaskEvent(thread.id, 6, "item/started", {
        itemId: "task:wf-completed",
        turnId: "turn-1",
      }),
      makeBgTaskEvent(thread.id, 7, "item/backgroundTask/completed", {
        itemId: "task:wf-completed",
      }),
      makeBgTaskEvent(thread.id, 8, "item/started", {
        itemId: "task:cmd-open",
        turnId: "turn-1",
        taskType: "local_bash",
      }),
      makeBgTaskEvent(thread.id, 9, "item/backgroundTask/progress", {
        itemId: "task:cmd-open",
        taskType: "local_bash",
      }),
      makeBgTaskEvent(otherThread.id, 1, "item/backgroundTask/progress", {
        itemId: "task:other-thread",
      }),
    ]);

    const read = () =>
      listLatestOpenBackgroundTaskStateRowsForThread(db, {
        threadId: thread.id,
      });

    expect(
      read().map((row) => ({
        itemId: row.itemId,
        sequence: row.sequence,
        type: row.type,
      })),
    ).toEqual([
      { itemId: "task:wf-start-only", sequence: 1, type: "item/started" },
      {
        itemId: "task:wf-progress",
        sequence: 3,
        type: "item/backgroundTask/progress",
      },
      {
        itemId: "task:cmd-open",
        sequence: 9,
        type: "item/backgroundTask/progress",
      },
    ]);

    try {
      const { smallMs, largeMs } = runScalingProbe(
        db,
        thread.id,
        "timeline-open-background-size-scaling",
        read,
      );

      expect(read().map((row) => row.sequence)).toEqual([1, 3, 9]);
      expect(largeMs).toBeLessThan(Math.max(1, smallMs * 8));
    } finally {
      db.$client.close();
    }
  });

  it("counts active workflow, agent, subagent, and command snapshots by thread", () => {
    const { db, thread } = setup();

    insertThreadEvents(db, [
      makeBgTaskEvent(thread.id, 1, "item/started", {
        itemId: "task:wf-active",
        turnId: "turn-1",
      }),
      makeBgTaskEvent(thread.id, 2, "item/backgroundTask/progress", {
        itemId: "task:wf-active",
      }),
      makeBgTaskEvent(thread.id, 3, "item/started", {
        itemId: "task:wf-terminal-progress",
        turnId: "turn-1",
      }),
      makeBgTaskEvent(thread.id, 4, "item/backgroundTask/progress", {
        itemId: "task:wf-terminal-progress",
        itemStatus: "completed",
        taskStatus: "completed",
      }),
      makeBgTaskEvent(thread.id, 5, "item/started", {
        itemId: "task:wf-completed",
        turnId: "turn-1",
      }),
      makeBgTaskEvent(thread.id, 6, "item/backgroundTask/completed", {
        itemId: "task:wf-completed",
      }),
      makeBgTaskEvent(thread.id, 7, "item/started", {
        itemId: "task:wf-skip-transcript",
        turnId: "turn-1",
        skipTranscript: true,
      }),
      makeBgTaskEvent(thread.id, 8, "item/started", {
        itemId: "task:cmd-active",
        turnId: "turn-1",
        taskType: LOCAL_BASH_TASK_TYPE,
      }),
      makeBgTaskEvent(thread.id, 9, "item/started", {
        itemId: "task:agent-active",
        turnId: "turn-1",
        taskType: LOCAL_AGENT_TASK_TYPE,
      }),
      makeBgTaskEvent(thread.id, 10, "item/started", {
        itemId: "task:subagent-active",
        turnId: "turn-1",
        taskType: LOCAL_SUBAGENT_TASK_TYPE,
      }),
    ]);

    const countsByThreadId = new Map(
      listActiveBackgroundTaskCountsByThreadIds(db, {
        threadIds: [thread.id, thread.id],
      }).map((row) => [row.threadId, row]),
    );

    expect(countsByThreadId.get(thread.id)).toEqual({
      threadId: thread.id,
      activeWorkflowCount: 1,
      activeBackgroundAgentCount: 2,
      activeBackgroundCommandCount: 1,
      activeSubagentCount: 2,
    });
  });

  it("returns the same counts from chunked and unchunked thread IDs", () => {
    const { db, project, thread } = setup();
    const otherThread = createCodexThread(db, project.id);

    insertThreadEvents(db, [
      makeBgTaskEvent(thread.id, 1, "item/started", {
        itemId: "task:workflow",
        turnId: "turn-1",
        taskType: LOCAL_WORKFLOW_TASK_TYPE,
      }),
      makeBgTaskEvent(otherThread.id, 1, "item/started", {
        itemId: "task:command",
        turnId: "turn-2",
        taskType: LOCAL_BASH_TASK_TYPE,
      }),
    ]);

    const unchunkedRows = listActiveBackgroundTaskCountsByThreadIds(db, {
      threadIds: [thread.id, otherThread.id],
    });

    const missingThreadIds = Array.from(
      { length: 32_751 },
      (_, index) => `thr_missing_${index}`,
    );

    expect(
      listActiveBackgroundTaskCountsByThreadIds(db, {
        threadIds: [thread.id, ...missingThreadIds, otherThread.id],
      }),
    ).toEqual(unchunkedRows);
  });

  it("refreshes reused background-task counts whenever a thread's events change", () => {
    const { db, thread } = setup();

    const task = (
      itemId: string,
      sequence: number,
      type: "item/started" | "item/backgroundTask/completed",
    ) =>
      makeBgTaskEvent(thread.id, sequence, type, {
        itemId,
        turnId: "turn-1",
        taskType: LOCAL_BASH_TASK_TYPE,
      });

    const commands = () =>
      listActiveBackgroundTaskCountsByThreadIds(db, {
        threadIds: [thread.id],
      })[0]?.activeBackgroundCommandCount ?? 0;

    expect(commands()).toBe(0);
    insertThreadEvents(db, [task("task:one", 1, "item/started")]);
    expect(commands()).toBe(1);
    expect(commands()).toBe(1);
    insertThreadEvents(db, [task("task:two", 2, "item/started")]);
    expect(commands()).toBe(2);
    insertThreadEvents(db, [
      task("task:one", 3, "item/backgroundTask/completed"),
    ]);
    expect(commands()).toBe(1);
    db.$client
      .prepare("DELETE FROM events WHERE thread_id = ? AND sequence = ?")
      .run(thread.id, 2);
    expect(commands()).toBe(0);
  });

  it("keeps reused background-task counts equal to fresh counts while a thread streams", () => {
    const { db, project, thread } = setup();
    const idleThread = createCodexThread(db, project.id);
    let sequence = 0;

    const task = (args: {
      itemId: string;
      type:
        | "item/started"
        | "item/backgroundTask/progress"
        | "item/backgroundTask/completed";
      taskType: string;
      status: "pending" | "completed";
      skipTranscript?: boolean;
      sequence?: number;
    }) =>
      makeBgTaskEvent(thread.id, args.sequence ?? ++sequence, args.type, {
        itemId: args.itemId,
        itemStatus: args.status,
        taskStatus: args.status === "pending" ? "running" : "completed",
        taskType: args.taskType,
        skipTranscript: args.skipTranscript ?? false,
      });

    const message = () =>
      makeEventInput(thread.id, ++sequence, "item/agentMessage/delta", {
        itemId: `msg-${sequence}`,
        itemKind: "agentMessage",
        data: { itemId: `msg-${sequence}`, delta: "hello" },
      });

    const threadIds = [thread.id, idleThread.id];

    const expectCounts = (
      counts: {
        activeWorkflowCount: number;
        activeBackgroundAgentCount: number;
        activeBackgroundCommandCount: number;
        activeSubagentCount: number;
      } | null,
    ) => {
      const rows = listActiveBackgroundTaskCountsByThreadIds(db, { threadIds });
      expect(rows).toEqual(
        db.transaction((tx) =>
          listActiveBackgroundTaskCountsByThreadIds(tx, { threadIds }),
        ),
      );
      expect(rows).toEqual(
        counts === null ? [] : [{ threadId: thread.id, ...counts }],
      );
    };

    const none = null;

    const only = (
      field:
        | "activeWorkflowCount"
        | "activeBackgroundAgentCount"
        | "activeBackgroundCommandCount",
    ) => ({
      activeWorkflowCount: 0,
      activeBackgroundAgentCount: 0,
      activeBackgroundCommandCount: 0,
      activeSubagentCount: field === "activeBackgroundAgentCount" ? 1 : 0,
      [field]: 1,
    });

    expectCounts(none);
    insertThreadEvents(db, [
      task({
        itemId: "task:cmd",
        type: "item/started",
        taskType: LOCAL_BASH_TASK_TYPE,
        status: "pending",
      }),
    ]);
    expectCounts(only("activeBackgroundCommandCount"));
    insertThreadEvents(db, [message(), message()]);
    expectCounts(only("activeBackgroundCommandCount"));
    insertThreadEvents(db, [
      task({
        itemId: "task:cmd",
        type: "item/backgroundTask/progress",
        taskType: LOCAL_BASH_TASK_TYPE,
        status: "completed",
      }),
      task({
        itemId: "task:wf",
        type: "item/started",
        taskType: LOCAL_WORKFLOW_TASK_TYPE,
        status: "pending",
      }),
      task({
        itemId: "task:hidden",
        type: "item/started",
        taskType: LOCAL_AGENT_TASK_TYPE,
        status: "pending",
        skipTranscript: true,
      }),
    ]);
    expectCounts(only("activeWorkflowCount"));
    insertThreadEvents(db, [
      message(),
      task({
        itemId: "task:wf",
        type: "item/backgroundTask/progress",
        taskType: LOCAL_WORKFLOW_TASK_TYPE,
        status: "pending",
      }),
    ]);
    expectCounts(only("activeWorkflowCount"));
    insertThreadEvents(db, [
      task({
        itemId: "task:wf",
        type: "item/backgroundTask/completed",
        taskType: LOCAL_WORKFLOW_TASK_TYPE,
        status: "completed",
      }),
    ]);
    expectCounts(none);
    insertThreadEvents(db, [
      task({
        itemId: "task:wf",
        type: "item/backgroundTask/progress",
        taskType: LOCAL_WORKFLOW_TASK_TYPE,
        status: "completed",
      }),
      task({
        itemId: "task:sub",
        type: "item/backgroundTask/progress",
        taskType: LOCAL_SUBAGENT_TASK_TYPE,
        status: "pending",
      }),
    ]);
    expectCounts(only("activeBackgroundAgentCount"));
    db.$client
      .prepare(
        "DELETE FROM events WHERE thread_id = ? AND item_id = 'task:sub'",
      )
      .run(thread.id);
    expectCounts(none);
    insertThreadEvents(db, [
      task({
        itemId: "task:late",
        type: "item/started",
        taskType: LOCAL_AGENT_TASK_TYPE,
        status: "pending",
        sequence: sequence + 100,
      }),
    ]);
    sequence += 100;
    expectCounts(only("activeBackgroundAgentCount"));
    insertThreadEvents(db, [
      task({
        itemId: "task:early",
        type: "item/started",
        taskType: LOCAL_BASH_TASK_TYPE,
        status: "pending",
        sequence: sequence - 50,
      }),
    ]);
    expectCounts({
      activeWorkflowCount: 0,
      activeBackgroundAgentCount: 1,
      activeBackgroundCommandCount: 1,
      activeSubagentCount: 1,
    });
  });

  it("lists the latest lifecycle row per open backgroundTask item on a host", () => {
    const db = createMigratedConnection();
    const host = upsertHost(db, noopNotifier, { name: "task-host" });

    const { project } = createProject(db, noopNotifier, {
      name: "task-project",
      source: { type: "local_path", hostId: host.id, path: "/tmp/test" },
    });

    const environment = createEnvironment(db, noopNotifier, {
      providerOwnsPath: false,
      projectId: project.id,
      hostId: host.id,
    });

    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      environmentId: environment.id,
      providerId: "claude-code",
    });

    insertThreadEvents(db, [
      makeBgTaskEvent(thread.id, 1, "item/started", {
        itemId: "task:wf-open",
        turnId: "turn-1",
        environmentId: environment.id,
      }),
      makeBgTaskEvent(thread.id, 2, "item/backgroundTask/progress", {
        itemId: "task:wf-open",
        environmentId: environment.id,
      }),
      makeBgTaskEvent(thread.id, 3, "item/backgroundTask/progress", {
        itemId: "task:wf-open",
        taskStatus: "paused",
        environmentId: environment.id,
      }),
      makeBgTaskEvent(thread.id, 4, "item/started", {
        itemId: "task:wf-done",
        turnId: "turn-1",
        environmentId: environment.id,
      }),
      makeBgTaskEvent(thread.id, 5, "item/backgroundTask/completed", {
        itemId: "task:wf-done",
        environmentId: environment.id,
      }),
    ]);

    const rows = listOpenBackgroundTaskItemRowsForHost(db, { hostId: host.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      itemId: "task:wf-open",
      threadId: thread.id,
      environmentId: environment.id,
    });
    expect(JSON.parse(rows[0]!.data)).toMatchObject({
      item: { taskStatus: "paused" },
    });

    const otherHost = upsertHost(db, noopNotifier, { name: "other-host" });
    expect(
      listOpenBackgroundTaskItemRowsForHost(db, { hostId: otherHost.id }),
    ).toEqual([]);

    archiveThread(db, noopNotifier, thread.id);
    expect(
      listOpenBackgroundTaskItemRowsForHost(db, { hostId: host.id }),
    ).toEqual([]);
  });

  it("notifies on events-appended per thread", () => {
    const { db, project, thread } = setup();
    const thread2 = createCodexThread(db, project.id);

    const spy: DbNotifier = {
      notifyThread: vi.fn(),
      notifyEnvironment: vi.fn(),
      notifyHost: vi.fn(),
      notifyProject: vi.fn(),
      notifySystem: vi.fn(),
    };

    insertEvents(db, spy, [
      makeEventInput(thread.id, 1, "system/error"),
      makeEventInput(thread.id, 2, "client/turn/requested", {
        data: { input: [] },
      }),
      makeEventInput(thread2.id, 1, "system/error"),
    ]);

    expect(spy.notifyThread).toHaveBeenCalledWith(
      thread.id,
      ["events-appended"],
      { kind: "resource", resourceKind: "thread", resourceId: thread.id },
      {
        eventTypes: ["system/error", "client/turn/requested"],
        timelineSequence: 2,
        eventSequenceRange: { from: 1, to: 2 },
      },
    );
    expect(spy.notifyThread).toHaveBeenCalledWith(
      thread2.id,
      ["events-appended"],
      { kind: "resource", resourceKind: "thread", resourceId: thread2.id },
      {
        eventTypes: ["system/error"],
        timelineSequence: 1,
        eventSequenceRange: { from: 1, to: 1 },
      },
    );
    expect(spy.notifyThread).toHaveBeenCalledTimes(2);
  });

  it("omits contiguous coverage for gapped imports", () => {
    const { db, thread } = setup();
    const notifyThread = vi.fn();

    insertEvents(
      db,
      { ...noopNotifier, notifyThread },
      [1, 3].map((sequence) =>
        makeEventInput(thread.id, sequence, "system/error"),
      ),
    );

    expect(notifyThread).toHaveBeenCalledWith(
      thread.id,
      ["events-appended"],
      { kind: "resource", resourceKind: "thread", resourceId: thread.id },
      {
        eventTypes: ["system/error"],
        timelineSequence: 3,
      },
    );
  });
});

describe("timeline read-boundary output truncation", () => {
  const maxInlineOutputChars = 1_000;

  function readWindowData(
    db: DbConnection,
    threadId: string,
    limit: number | null,
  ): Record<string, unknown> {
    const row = listStoredTimelineWindowEventRows(db, {
      maxInlineOutputChars: limit,
      sequenceStart: 0,
      threadId,
    }).at(-1);

    if (!row) throw new Error("expected a window row");

    return JSON.parse(row.data) as Record<string, unknown>;
  }

  function makeCommandCompleted(
    threadId: string,
    itemId: string,
    aggregatedOutput: string,
    command: string,
    note?: string,
  ) {
    return makeEventInput(threadId, 1, "item/completed", {
      itemId,
      itemKind: "commandExecution",
      data: {
        providerThreadId: "provider-root",
        ...(note !== undefined ? { note } : {}),
        item: {
          type: "commandExecution",
          id: itemId,
          command,
          cwd: "/tmp/test",
          status: "completed",
          approvalStatus: null,
          exitCode: 0,
          aggregatedOutput,
        },
      },
    });
  }

  it("measures the exact UTF-8 bytes returned by the capped read", () => {
    const { db, thread } = setup();
    insertThreadEvents(db, [
      makeCommandCompleted(
        thread.id,
        "cmd-bytes",
        "x".repeat(maxInlineOutputChars + 500),
        "cat big",
        "Unicode: 🐝",
      ),
    ]);

    const args = {
      maxInlineOutputChars,
      sequenceStart: 0,
      threadId: thread.id,
    };

    const rows = listStoredTimelineWindowEventRows(db, args);
    expect(
      findStoredTimelineWindowByteBudgetFloor(db, {
        ...args,
        maxDataBytes: Number.MAX_SAFE_INTEGER,
      }),
    ).toEqual({
      eventDataBytes: rows.reduce(
        (total, row) => total + Buffer.byteLength(row.data),
        0,
      ),
      kind: "fits",
    });
  });

  it("finds the oldest row in the newest suffix that fits a byte budget", () => {
    const { db, thread } = setup();
    insertThreadEvents(
      db,
      [100, 200, 300].map((messageChars, index) =>
        makeEventInput(thread.id, index + 1, "system/error", {
          data: { message: "x".repeat(messageChars) },
        }),
      ),
    );

    const args = {
      maxInlineOutputChars: null,
      sequenceStart: 0,
      threadId: thread.id,
    };

    const rows = listStoredTimelineWindowEventRows(db, args);

    const rowBytes = new Map(
      rows.map((row) => [row.sequence, Buffer.byteLength(row.data)]),
    );

    const newestTwoBytes = (rowBytes.get(3) ?? 0) + (rowBytes.get(2) ?? 0);

    const allRowBytes = rows.reduce(
      (total, row) => total + Buffer.byteLength(row.data),
      0,
    );

    expect(
      findStoredTimelineWindowByteBudgetFloor(db, {
        ...args,
        maxDataBytes: newestTwoBytes,
      }),
    ).toEqual({
      eventDataBytes: newestTwoBytes,
      kind: "floor",
      sequenceStart: 2,
    });
    expect(
      findStoredTimelineWindowByteBudgetFloor(db, {
        ...args,
        maxDataBytes: allRowBytes,
      }),
    ).toEqual({ eventDataBytes: allRowBytes, kind: "fits" });
    expect(
      findStoredTimelineWindowByteBudgetFloor(db, {
        ...args,
        maxDataBytes: (rowBytes.get(3) ?? 0) - 1,
      }),
    ).toEqual(
      expect.objectContaining({
        eventDataBytes: rowBytes.get(3),
        hasOlderRows: true,
        kind: "single-event-too-large",
        sequenceStart: 3,
        turnId: null,
      }),
    );
  });

  it("stops the byte-budget scan before reading older oversized payloads", () => {
    const { db, thread } = setup();
    const validData = JSON.stringify({ message: "valid" });
    insertThreadEvents(
      db,
      Array.from({ length: 3 }, (_, index) =>
        makeEventInput(thread.id, index + 1, "system/error", {
          data: validData,
        }),
      ),
    );
    db.$client
      .prepare(
        "UPDATE events SET data = ? WHERE thread_id = ? AND sequence = 1",
      )
      .run(`{"item":{"resultText":"${"x".repeat(1_100)}`, thread.id);

    expect(
      findStoredTimelineWindowByteBudgetFloor(db, {
        maxDataBytes: 1,
        maxInlineOutputChars: 1_000,
        sequenceStart: 1,
        threadId: thread.id,
      }),
    ).toEqual({
      createdAt: expect.any(Number),
      eventDataBytes: Buffer.byteLength(validData),
      hasOlderRows: true,
      kind: "single-event-too-large",
      sequenceStart: 3,
      turnId: null,
    });
  });

  it.each(["floor", "single-event-too-large"] as const)(
    "releases its statement after a %s byte-cut result",
    (expectedKind) => {
      const { db, thread } = setup();
      insertThreadEvents(
        db,
        [100, 200].map((messageChars, index) =>
          makeEventInput(thread.id, index + 1, "system/error", {
            data: { message: "x".repeat(messageChars) },
          }),
        ),
      );

      const args = {
        maxInlineOutputChars: null,
        sequenceStart: 0,
        threadId: thread.id,
      };

      const newestRow = listStoredTimelineWindowEventRows(db, args).at(-1);

      if (!newestRow) throw new Error("expected a newest event row");

      const newestRowBytes = Buffer.byteLength(newestRow.data);

      expect(
        findStoredTimelineWindowByteBudgetFloor(db, {
          ...args,
          maxDataBytes:
            expectedKind === "floor" ? newestRowBytes : newestRowBytes - 1,
        }).kind,
      ).toBe(expectedKind);
      insertThreadEvents(db, [
        makeEventInput(thread.id, 3, "system/error", {
          data: { message: "write after byte-cut read" },
        }),
      ]);
      expect(getLatestThreadSequence(db, { threadId: thread.id })).toBe(3);
    },
  );

  it("shortens an oversized text output and leaves the rest of the payload alone", () => {
    const { db, thread } = setup();
    const output = "x".repeat(maxInlineOutputChars + 2_345);
    insertThreadEvents(db, [
      makeCommandCompleted(thread.id, "cmd-1", output, "cat big"),
    ]);

    const storedItem = readWindowData(db, thread.id, null).item as Record<
      string,
      unknown
    >;

    const cappedItem = readWindowData(db, thread.id, maxInlineOutputChars)
      .item as Record<string, unknown>;

    expect(storedItem.aggregatedOutput).toBe(output);
    expect(cappedItem.aggregatedOutput).toBe(
      `${"x".repeat(maxInlineOutputChars)}\n\u2026[2,345 more characters truncated]`,
    );
    expect({ ...cappedItem, aggregatedOutput: null }).toEqual({
      ...storedItem,
      aggregatedOutput: null,
    });
  });

  it("leaves a non-text tool result untouched", () => {
    const { db, thread } = setup();
    const result = { rows: "y".repeat(maxInlineOutputChars + 500) };
    insertThreadEvents(db, [
      makeEventInput(thread.id, 1, "item/completed", {
        itemId: "tool-1",
        itemKind: "toolCall",
        data: {
          providerThreadId: "provider-root",
          item: {
            type: "toolCall",
            id: "tool-1",
            tool: "Read",
            status: "completed",
            result,
          },
        },
      }),
    ]);

    const capped = readWindowData(db, thread.id, maxInlineOutputChars);
    expect((capped.item as Record<string, unknown>).result).toEqual(result);
  });

  it("returns a payload under the cap exactly as stored", () => {
    const { db, thread } = setup();
    insertThreadEvents(db, [
      makeCommandCompleted(thread.id, "cmd-2", "hi", "echo hi"),
    ]);

    const rows = listStoredTimelineWindowEventRows(db, {
      maxInlineOutputChars,
      sequenceStart: 0,
      threadId: thread.id,
    });

    const stored = listStoredTimelineWindowEventRows(db, {
      maxInlineOutputChars: null,
      sequenceStart: 0,
      threadId: thread.id,
    });

    expect(rows.at(-1)?.data).toBe(stored.at(-1)?.data);
  });
});

describe("stored provider thread identity ownership", () => {
  function setupThreads(args: { providerIds?: readonly string[] } = {}) {
    const db = createMigratedConnection();

    const host = upsertHost(db, noopNotifier, {
      name: "identity-host",
      type: "persistent",
    });

    const { project } = createProject(db, noopNotifier, {
      name: "identity-project",
      source: { type: "local_path", hostId: host.id, path: "/tmp/identity" },
    });

    const environment = createEnvironment(db, noopNotifier, {
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/identity",
      status: "ready",
      providerOwnsPath: false,
    });

    const threadIds = (args.providerIds ?? ["codex", "codex"]).map(
      (providerId) =>
        createThread(db, noopNotifier, {
          projectId: project.id,
          environmentId: environment.id,
          providerId,
        }).id,
    );

    return { db, environment, host, project, threadIds };
  }

  function nextSequence(db: DbConnection, threadId: string): number {
    return (getHighWaterMarks(db, [threadId])[threadId] ?? 0) + 1;
  }

  function announceIdentity(
    db: DbConnection,
    args: {
      createdAt: number;
      providerThreadId: string | null;
      threadId: string;
    },
  ): void {
    insertThreadEvents(db, [
      makeEventInput(
        args.threadId,
        nextSequence(db, args.threadId),
        "thread/identity",
        {
          createdAt: args.createdAt,
          providerThreadId: args.providerThreadId,
          data:
            args.providerThreadId === null
              ? {}
              : { providerThreadId: args.providerThreadId },
        },
      ),
    ]);
  }

  function stampTurn(
    db: DbConnection,
    args: {
      createdAt: number;
      providerThreadId: string;
      threadId: string;
      turnId: string;
    },
  ): void {
    for (const type of ["turn/started", "turn/completed"] as const) {
      insertThreadEvents(db, [
        makeEventInput(args.threadId, nextSequence(db, args.threadId), type, {
          createdAt: args.createdAt,
          turnId: args.turnId,
          providerThreadId: args.providerThreadId,
          data:
            type === "turn/completed"
              ? { providerThreadId: args.providerThreadId, status: "completed" }
              : { providerThreadId: args.providerThreadId },
        }),
      ]);
    }
  }

  function clearContext(db: DbConnection, threadId: string): void {
    appendStoredThreadEvent(db, noopNotifier, {
      threadId,
      scope: threadScope(),
      type: "system/operation",
      data: {
        operation: THREAD_CONTEXT_CLEAR_OPERATION,
        operationId: `evt_clear_${threadId}`,
        status: "completed",
        message: "Context cleared",
      },
    });
  }

  function requireThreadIds(threadIds: readonly string[]): [string, string] {
    const [first, second] = threadIds;

    if (first === undefined || second === undefined) {
      throw new Error("Expected two threads");
    }

    return [first, second];
  }

  it.each([null, ""])(
    "refuses an invalid persisted identity handle %s instead of treating it as a fresh thread",
    (providerThreadId) => {
      const { db, threadIds } = setupThreads();
      const [threadId] = requireThreadIds(threadIds);
      announceIdentity(db, {
        threadId,
        providerThreadId: "valid-earlier",
        createdAt: 100,
      });
      announceIdentity(db, { threadId, providerThreadId, createdAt: 101 });
      expect(getStoredProviderSession(db, threadId)).toEqual({
        kind: "invalid",
        providerThreadId,
        claimantThreadIds: [],
      });
      clearContext(db, threadId);
      expect(getStoredProviderSession(db, threadId)).toEqual({ kind: "none" });
      db.$client.close();
    },
  );

  it("ignores provider ids stamped on ordinary events", () => {
    const { db, threadIds } = setupThreads();
    const [first, second] = requireThreadIds(threadIds);
    announceIdentity(db, {
      createdAt: 1_787_775_164_121,
      providerThreadId: "session-alpha",
      threadId: first,
    });
    announceIdentity(db, {
      createdAt: 1_787_775_164_240,
      providerThreadId: "session-beta",
      threadId: second,
    });
    stampTurn(db, {
      createdAt: 1_787_775_656_758,
      providerThreadId: "session-beta",
      threadId: first,
      turnId: "turn-contaminated",
    });

    expect(getStoredProviderSession(db, first)).toEqual({
      kind: "owned",
      providerThreadId: "session-alpha",
    });
    expect(getLastStoredProviderThreadId(db, second)).toBe("session-beta");
    db.$client.close();
  });

  it("falls back to the thread's own session when a later identity names a session another thread claimed first", () => {
    const { db, threadIds } = setupThreads();
    const [owner, contaminated] = requireThreadIds(threadIds);
    announceIdentity(db, {
      createdAt: 1_787_776_927_220,
      providerThreadId: "session-own",
      threadId: contaminated,
    });
    announceIdentity(db, {
      createdAt: 1_787_776_927_349,
      providerThreadId: "session-shared",
      threadId: owner,
    });
    stampTurn(db, {
      createdAt: 1_787_777_231_409,
      providerThreadId: "session-shared",
      threadId: contaminated,
      turnId: "turn-stamped-foreign",
    });
    announceIdentity(db, {
      createdAt: 1_787_777_258_917,
      providerThreadId: "session-shared",
      threadId: contaminated,
    });

    expect(getStoredProviderSession(db, contaminated)).toEqual({
      kind: "owned",
      providerThreadId: "session-own",
    });
    expect(getStoredProviderSession(db, owner)).toEqual({
      kind: "owned",
      providerThreadId: "session-shared",
    });
    expect(
      classifyStoredProviderThreadClaim(db, {
        providerThreadId: "session-shared",
        threadId: contaminated,
      }),
    ).toBe("foreign");
    expect(
      classifyStoredProviderThreadClaim(db, {
        providerThreadId: "session-shared",
        threadId: owner,
      }),
    ).toBe("owned");
    expect(
      classifyStoredProviderThreadClaim(db, {
        providerThreadId: "session-never-announced",
        threadId: contaminated,
      }),
    ).toBe("unannounced");
    expect(
      classifyStoredProviderThreadClaim(db, {
        providerThreadId: "session-shared",
        threadId: "thr_missing",
      }),
    ).toBe("foreign");
    db.$client.close();
  });

  it("reports a thread whose only identity belongs to another thread as foreign", () => {
    const { db, threadIds } = setupThreads();
    const [owner, contaminated] = requireThreadIds(threadIds);
    announceIdentity(db, {
      createdAt: 1_787_952_405_288,
      providerThreadId: "session-shared",
      threadId: owner,
    });
    announceIdentity(db, {
      createdAt: 1_787_952_405_428,
      providerThreadId: "session-shared",
      threadId: contaminated,
    });

    expect(getStoredProviderSession(db, contaminated)).toEqual({
      kind: "foreign",
      providerThreadId: "session-shared",
      claimantThreadIds: [owner],
    });
    expect(getLastStoredProviderThreadId(db, contaminated)).toBeNull();
    expect(getLastStoredProviderThreadId(db, owner)).toBe("session-shared");
    db.$client.close();
  });

  it("treats claims tied in the same millisecond as ambiguous for both threads, as in archived pre-#3496 concurrent starts", () => {
    const { db, threadIds } = setupThreads();
    const [early, late] = requireThreadIds(threadIds);
    const batchAt = 1_787_775_164_121;
    announceIdentity(db, {
      createdAt: batchAt,
      providerThreadId: "01a03fb4-1bb9-session-a",
      threadId: early,
    });
    announceIdentity(db, {
      createdAt: batchAt,
      providerThreadId: "01a03fb4-1c1a-session-b",
      threadId: late,
    });
    announceIdentity(db, {
      createdAt: batchAt,
      providerThreadId: "01a03fb4-1bb9-session-a",
      threadId: early,
    });
    announceIdentity(db, {
      createdAt: batchAt,
      providerThreadId: "01a03fb4-1bb9-session-a",
      threadId: late,
    });

    for (const [threadId, providerThreadId] of [
      [early, "01a03fb4-1c1a-session-b"],
      [late, "01a03fb4-1bb9-session-a"],
    ] as const) {
      stampTurn(db, {
        createdAt: 1_787_775_164_240,
        providerThreadId,
        threadId,
        turnId: `turn-${threadId}`,
      });
    }

    expect(
      resolveStoredProviderSessions(db, { threadIds: [early, late] }),
    ).toEqual(
      new Map([
        [
          early,
          {
            kind: "ambiguous",
            providerThreadId: "01a03fb4-1bb9-session-a",
            claimantThreadIds: [late],
          },
        ],
        [
          late,
          {
            kind: "ambiguous",
            providerThreadId: "01a03fb4-1bb9-session-a",
            claimantThreadIds: [early],
          },
        ],
      ]),
    );
    expect(getLastStoredProviderThreadId(db, early)).toBeNull();
    expect(getLastStoredProviderThreadId(db, late)).toBeNull();
    expect(
      classifyStoredProviderThreadClaim(db, {
        providerThreadId: "01a03fb4-1bb9-session-a",
        threadId: early,
      }),
    ).toBe("ambiguous");
    expect(
      classifyStoredProviderThreadClaim(db, {
        providerThreadId: "01a03fb4-1c1a-session-b",
        threadId: late,
      }),
    ).toBe("owned");
    expect(
      listThreadTurnInterruptionEventStates(db, {
        threadIds: [early, late],
      }).map((state) => state.latestProviderThreadId),
    ).toEqual([null, null]);
    db.$client.close();
  });

  it("keeps a strictly earlier claim as the owner even when a later batch ties, as in archived pre-#3496 starts 140 ms apart", () => {
    const { db, threadIds } = setupThreads();
    const [first, second] = requireThreadIds(threadIds);
    announceIdentity(db, {
      createdAt: 1_787_952_405_288,
      providerThreadId: "01a04a44-7dd6-session-a",
      threadId: first,
    });
    announceIdentity(db, {
      createdAt: 1_787_952_405_288,
      providerThreadId: "01a04a44-80e8-session-b",
      threadId: second,
    });
    announceIdentity(db, {
      createdAt: 1_787_952_405_428,
      providerThreadId: "01a04a44-7dd6-session-a",
      threadId: first,
    });
    announceIdentity(db, {
      createdAt: 1_787_952_405_428,
      providerThreadId: "01a04a44-7dd6-session-a",
      threadId: second,
    });

    expect(
      resolveStoredProviderSessions(db, { threadIds: [first, second] }),
    ).toEqual(
      new Map([
        [first, { kind: "owned", providerThreadId: "01a04a44-7dd6-session-a" }],
        [
          second,
          { kind: "owned", providerThreadId: "01a04a44-80e8-session-b" },
        ],
      ]),
    );
    db.$client.close();
  });

  it("stops at an ambiguous newest identity instead of resuming an older session", () => {
    const { db, threadIds } = setupThreads();
    const [first, second] = requireThreadIds(threadIds);
    announceIdentity(db, {
      createdAt: 1_787_789_348_554,
      providerThreadId: "session-own-earlier",
      threadId: second,
    });
    announceIdentity(db, {
      createdAt: 1_787_789_957_543,
      providerThreadId: "session-tied",
      threadId: first,
    });
    announceIdentity(db, {
      createdAt: 1_787_789_957_543,
      providerThreadId: "session-tied",
      threadId: second,
    });

    expect(getStoredProviderSession(db, second)).toEqual({
      kind: "ambiguous",
      providerThreadId: "session-tied",
      claimantThreadIds: [first],
    });
    db.$client.close();
  });

  it("lets a thread outside a tie treat the tied session as foreign", () => {
    const { db, threadIds } = setupThreads({
      providerIds: ["codex", "codex", "codex"],
    });

    const [first, second, third] = threadIds;

    if (first === undefined || second === undefined || third === undefined) {
      throw new Error("Expected three threads");
    }

    for (const threadId of [first, second]) {
      announceIdentity(db, {
        createdAt: 1_787_775_164_121,
        providerThreadId: "session-tied",
        threadId,
      });
    }

    announceIdentity(db, {
      createdAt: 1_787_775_100_000,
      providerThreadId: "session-third-own",
      threadId: third,
    });
    announceIdentity(db, {
      createdAt: 1_787_775_200_000,
      providerThreadId: "session-tied",
      threadId: third,
    });

    expect(getStoredProviderSession(db, third)).toEqual({
      kind: "owned",
      providerThreadId: "session-third-own",
    });
    expect(
      classifyStoredProviderThreadClaim(db, {
        providerThreadId: "session-tied",
        threadId: third,
      }),
    ).toBe("foreign");
    db.$client.close();
  });

  it("resolves no session after a completed context clear while ownership of earlier sessions persists", () => {
    const { db, threadIds } = setupThreads();
    const [owner, other] = requireThreadIds(threadIds);
    announceIdentity(db, {
      createdAt: 1_787_775_164_121,
      providerThreadId: "session-alpha",
      threadId: owner,
    });
    announceIdentity(db, {
      createdAt: 1_787_775_164_121,
      providerThreadId: "session-alpha",
      threadId: other,
    });
    clearContext(db, owner);

    expect(getStoredProviderSession(db, owner)).toEqual({ kind: "none" });
    expect(getStoredProviderSession(db, other)).toEqual({
      kind: "ambiguous",
      providerThreadId: "session-alpha",
      claimantThreadIds: [owner],
    });
    announceIdentity(db, {
      createdAt: 1_787_775_300_000,
      providerThreadId: "session-gamma",
      threadId: owner,
    });
    expect(getStoredProviderSession(db, owner)).toEqual({
      kind: "owned",
      providerThreadId: "session-gamma",
    });
    clearContext(db, other);
    expect(getStoredProviderSession(db, other)).toEqual({ kind: "none" });
    db.$client.close();
  });

  it("detects edits that would erase the original shared ownership claim", () => {
    const { db, threadIds } = setupThreads();
    const [owner, contaminated] = requireThreadIds(threadIds);
    announceIdentity(db, {
      createdAt: 1_787_775_164_121,
      providerThreadId: "session-shared",
      threadId: owner,
    });
    announceIdentity(db, {
      createdAt: 1_787_775_164_240,
      providerThreadId: "session-shared",
      threadId: contaminated,
    });
    expect(getStoredProviderSession(db, contaminated).kind).toBe("foreign");
    expect(
      wouldRemoveSharedProviderSessionClaim(db, {
        cutoffSequence: 1,
        oldMaxSequence: 1,
        threadId: owner,
      }),
    ).toBe(true);
    expect(getStoredProviderSession(db, contaminated)).toEqual({
      kind: "foreign",
      providerThreadId: "session-shared",
      claimantThreadIds: [owner],
    });
    db.$client.close();
  });

  it.each([
    "same-host",
    "other-host",
    "other-provider",
    "unknown-host",
  ] as const)("checks shared claim removal within the %s scope", (kind) => {
    const { db, environment, project, threadIds } = setupThreads();
    const [owner] = requireThreadIds(threadIds);

    const host = upsertHost(db, noopNotifier, {
      name: "claim-other-host",
      type: "persistent",
    });

    const otherEnvironment = createEnvironment(db, noopNotifier, {
      projectId: project.id,
      hostId: host.id,
      path: "/tmp/claim-other-host",
      status: "ready",
      providerOwnsPath: false,
    });

    const other = createThread(db, noopNotifier, {
      projectId: project.id,
      ...(kind === "unknown-host"
        ? {}
        : {
            environmentId:
              kind === "other-host" ? otherEnvironment.id : environment.id,
          }),
      providerId: kind === "other-provider" ? "claude-code" : "codex",
    });

    for (const threadId of [owner, other.id]) {
      announceIdentity(db, {
        threadId,
        createdAt: 100,
        providerThreadId: "shared",
      });
    }

    expect(
      wouldRemoveSharedProviderSessionClaim(db, {
        threadId: owner,
        cutoffSequence: 1,
        oldMaxSequence: 1,
      }),
    ).toBe(kind === "same-host" || kind === "unknown-host");
    db.$client.close();
  });

  it("allows removing later duplicate or foreign claims while retaining the original evidence", () => {
    const { db, threadIds } = setupThreads();
    const [owner, other] = requireThreadIds(threadIds);

    for (const [threadId, createdAt] of [
      [owner, 100],
      [owner, 101],
      [other, 102],
    ] as const) {
      announceIdentity(db, { threadId, createdAt, providerThreadId: "shared" });
    }

    expect(
      wouldRemoveSharedProviderSessionClaim(db, {
        threadId: owner,
        cutoffSequence: 2,
        oldMaxSequence: 2,
      }),
    ).toBe(false);
    expect(
      wouldRemoveSharedProviderSessionClaim(db, {
        threadId: other,
        cutoffSequence: 1,
        oldMaxSequence: 1,
      }),
    ).toBe(false);
    clearContext(db, owner);
    expect(getStoredProviderSession(db, owner)).toEqual({ kind: "none" });
    expect(getStoredProviderSession(db, other).kind).toBe("foreign");
    expect(
      wouldRemoveSharedProviderSessionClaim(db, {
        threadId: owner,
        cutoffSequence: 1,
        oldMaxSequence: 2,
      }),
    ).toBe(true);
    db.$client.close();
  });

  it("scopes claims to threads of the same provider on the same host", () => {
    const { db, host, project, threadIds } = setupThreads({
      providerIds: ["codex", "claude-code"],
    });

    const [codexThread, claudeThread] = requireThreadIds(threadIds);

    const otherHost = upsertHost(db, noopNotifier, {
      name: "identity-other-host",
      type: "persistent",
    });

    const otherEnvironment = createEnvironment(db, noopNotifier, {
      projectId: project.id,
      hostId: otherHost.id,
      path: "/tmp/identity-other",
      status: "ready",
      providerOwnsPath: false,
    });

    const otherHostThread = createThread(db, noopNotifier, {
      projectId: project.id,
      environmentId: otherEnvironment.id,
      providerId: "codex",
    });

    const detachedThread = createCodexThread(db, project.id);

    for (const threadId of [claudeThread, otherHostThread.id]) {
      announceIdentity(db, {
        createdAt: 1_787_775_100_000,
        providerThreadId: "session-shared",
        threadId,
      });
    }

    announceIdentity(db, {
      createdAt: 1_787_775_200_000,
      providerThreadId: "session-shared",
      threadId: codexThread,
    });

    expect(getLastStoredProviderThreadId(db, codexThread)).toBe(
      "session-shared",
    );
    expect(getLastStoredProviderThreadId(db, claudeThread)).toBe(
      "session-shared",
    );
    expect(getLastStoredProviderThreadId(db, otherHostThread.id)).toBe(
      "session-shared",
    );

    announceIdentity(db, {
      createdAt: 1_787_775_050_000,
      providerThreadId: "session-shared",
      threadId: detachedThread.id,
    });
    expect(getStoredProviderSession(db, detachedThread.id)).toEqual({
      kind: "owned",
      providerThreadId: "session-shared",
    });
    expect(getStoredProviderSession(db, codexThread)).toEqual({
      kind: "foreign",
      providerThreadId: "session-shared",
      claimantThreadIds: [detachedThread.id],
    });
    expect(host.id).not.toBe(otherHost.id);
    db.$client.close();
  });

  it("resolves a batch of threads and unknown ids", () => {
    const { db, threadIds } = setupThreads();
    const [first, second] = requireThreadIds(threadIds);
    announceIdentity(db, {
      createdAt: 1_787_775_164_121,
      providerThreadId: "session-alpha",
      threadId: first,
    });
    announceIdentity(db, {
      createdAt: 1_787_775_164_240,
      providerThreadId: "session-beta",
      threadId: second,
    });

    expect(
      resolveStoredProviderSessions(db, {
        threadIds: [first, second, "thr_missing", first],
      }),
    ).toEqual(
      new Map([
        [first, { kind: "owned", providerThreadId: "session-alpha" }],
        [second, { kind: "owned", providerThreadId: "session-beta" }],
        ["thr_missing", { kind: "none" }],
      ]),
    );
    expect(
      listThreadTurnInterruptionEventStates(db, {
        threadIds: [first, second],
      }).map((state) => state.latestProviderThreadId),
    ).toEqual(["session-alpha", "session-beta"]);
    expect(resolveStoredProviderSessions(db, { threadIds: [] })).toEqual(
      new Map(),
    );
    db.$client.close();
  });
});
