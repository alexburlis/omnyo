import {
  createConnection,
  createProject,
  createThread,
  insertEvents,
  migrate,
  noopNotifier,
  upsertHost,
  type DbConnection,
} from "@omnyo/db";
import {
  encodeClientTurnRequestIdNumber,
  LOCAL_WORKFLOW_TASK_TYPE,
  threadScope,
  turnScope,
  type ClientTurnRequestId,
  type Thread,
} from "@omnyo/domain";
import type { TimelinePaginationCursor } from "@omnyo/server-contract";
import {
  buildThreadTimelineWithProfile,
  THREAD_TIMELINE_EVENT_DATA_BYTE_LIMIT,
} from "../../src/services/threads/timeline.js";

export const TIMELINE_PROVIDER_THREAD_ID = "provider-root";

export const TIMELINE_BACKGROUND_TASK_ITEM_ID = "task:wf-1";

export const TIMELINE_TEST_EXECUTION = {
  model: "gpt-5",
  serviceTier: "default",
  reasoningLevel: "medium",
  permissionMode: "full",
  source: "client/turn/requested",
} as const;

export function timelineRequestId(value: number): ClientTurnRequestId {
  return encodeClientTurnRequestIdNumber({ value });
}

export function setupTimelineTestDb(connection?: DbConnection): {
  db: DbConnection;
  thread: Thread;
} {
  const db = connection ?? createConnection(":memory:");

  if (connection === undefined) migrate(db);

  const host = upsertHost(db, noopNotifier, { name: "test-host" });

  const { project } = createProject(db, noopNotifier, {
    name: "test-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/test" },
  });

  const thread = createThread(db, noopNotifier, {
    projectId: project.id,
    providerId: "claude-code",
  });

  return { db, thread };
}

export type TimelineEventInput = Parameters<typeof insertEvents>[2][number];

export function timelineBackgroundTaskData(
  status: "pending" | "completed",
): string {
  return JSON.stringify({
    providerThreadId: TIMELINE_PROVIDER_THREAD_ID,
    item: {
      type: "backgroundTask",
      id: TIMELINE_BACKGROUND_TASK_ITEM_ID,
      taskType: LOCAL_WORKFLOW_TASK_TYPE,
      description: "long workflow",
      status,
      taskStatus: status === "pending" ? "running" : "completed",
      skipTranscript: false,
      workflowName: "long-workflow",
    },
  });
}

export interface TimelineSeedOptions {
  backgroundTask?: "open" | "completed";
  delegateLastTurn?: boolean;
  completeLastTurn: boolean;
  commandChars?: number;
  longRunningItemIndexes?: readonly number[];
  outputChars?: number;
  streamLongRunningOutput?: boolean;
  itemsPerTurn: readonly number[];
  nestedTurn?: "running" | "completed";
}

export function buildTurnHeaderEvents(args: {
  turn: number;
  turnId: string;
}): Array<Omit<TimelineEventInput, "sequence" | "threadId">> {
  const clientRequestId = timelineRequestId(args.turn);

  return [
    {
      type: "client/turn/requested",
      scope: threadScope(),
      itemId: null,
      itemKind: null,
      parentToolCallId: null,
      data: JSON.stringify({
        direction: "outbound",
        source: "tell",
        initiator: "user",
        request: { method: "turn/start", params: {} },
        requestId: clientRequestId,
        senderThreadId: null,
        input: [
          { type: "text", text: `User message ${args.turn}`, mentions: [] },
        ],
        target:
          args.turn === 1 ? { kind: "thread-start" } : { kind: "new-turn" },
        execution: TIMELINE_TEST_EXECUTION,
      }),
    },
    {
      type: "turn/started",
      scope: turnScope(args.turnId),
      providerThreadId: TIMELINE_PROVIDER_THREAD_ID,
      itemId: null,
      itemKind: null,
      parentToolCallId: null,
      data: JSON.stringify({}),
    },
    {
      type: "turn/input/accepted",
      scope: turnScope(args.turnId),
      providerThreadId: TIMELINE_PROVIDER_THREAD_ID,
      itemId: null,
      itemKind: null,
      parentToolCallId: null,
      data: JSON.stringify({ clientRequestId }),
    },
  ];
}

export function seedTimelineTurns(
  db: DbConnection,
  thread: Thread,
  options: TimelineSeedOptions,
): void {
  const events: TimelineEventInput[] = [];
  let sequence = 0;

  const push = (
    event: Omit<TimelineEventInput, "sequence" | "threadId">,
  ): void => {
    sequence += 1;
    events.push({ ...event, sequence, threadId: thread.id });
  };

  options.itemsPerTurn.forEach((items, index) => {
    const turn = index + 1;
    const isLastTurn = turn === options.itemsPerTurn.length;
    const turnId = `turn-${turn}`;

    for (const headerEvent of buildTurnHeaderEvents({ turn, turnId })) {
      push(headerEvent);
    }

    if (isLastTurn && options.backgroundTask !== undefined) {
      push({
        type: "item/started",
        scope: turnScope(turnId),
        providerThreadId: TIMELINE_PROVIDER_THREAD_ID,
        itemId: TIMELINE_BACKGROUND_TASK_ITEM_ID,
        itemKind: "backgroundTask",
        parentToolCallId: null,
        data: timelineBackgroundTaskData("pending"),
      });

      if (options.backgroundTask === "completed") {
        push({
          type: "item/backgroundTask/completed",
          scope: threadScope(),
          providerThreadId: TIMELINE_PROVIDER_THREAD_ID,
          itemId: TIMELINE_BACKGROUND_TASK_ITEM_ID,
          itemKind: "backgroundTask",
          parentToolCallId: null,
          data: timelineBackgroundTaskData("completed"),
        });
      }
    }

    const parentToolCallId =
      isLastTurn && options.delegateLastTurn ? `${turnId}-delegate` : null;

    if (parentToolCallId !== null) {
      push({
        type: "item/started",
        scope: turnScope(turnId),
        providerThreadId: TIMELINE_PROVIDER_THREAD_ID,
        itemId: parentToolCallId,
        itemKind: "toolCall",
        parentToolCallId: null,
        data: JSON.stringify({
          item: {
            type: "toolCall",
            id: parentToolCallId,
            tool: "Agent",
            arguments: { prompt: "Do the long task." },
            status: "pending",
          },
        }),
      });
    }

    const longRunning = new Set(
      isLastTurn ? (options.longRunningItemIndexes ?? []) : [],
    );

    const itemTurnId =
      parentToolCallId !== null && options.nestedTurn !== undefined
        ? `${turnId}-child`
        : turnId;

    if (itemTurnId !== turnId) {
      push({
        type: "turn/started",
        scope: turnScope(itemTurnId),
        providerThreadId: TIMELINE_PROVIDER_THREAD_ID,
        itemId: null,
        itemKind: null,
        parentToolCallId,
        data: JSON.stringify({ parentToolCallId }),
      });
    }

    const deferred: number[] = [];

    for (let item = 0; item < items; item += 1) {
      const itemId = `${turnId}-item-${item}`;

      const command =
        options.commandChars === undefined
          ? `echo ${item}`
          : "x".repeat(options.commandChars);

      push({
        type: "item/started",
        scope: turnScope(itemTurnId),
        providerThreadId: TIMELINE_PROVIDER_THREAD_ID,
        itemId,
        itemKind: "commandExecution",
        parentToolCallId,
        data: JSON.stringify({
          item: {
            type: "commandExecution",
            id: itemId,
            command,
            cwd: "/tmp/test",
            ...(parentToolCallId === null ? {} : { parentToolCallId }),
            status: "pending",
            approvalStatus: null,
          },
        }),
      });

      if (longRunning.has(item)) {
        deferred.push(item);
        continue;
      }

      for (const streaming of deferred) {
        if (!options.streamLongRunningOutput) break;

        push({
          type: "item/commandExecution/outputDelta",
          scope: turnScope(itemTurnId),
          providerThreadId: TIMELINE_PROVIDER_THREAD_ID,
          itemId: `${turnId}-item-${streaming}`,
          itemKind: null,
          parentToolCallId: null,
          data: JSON.stringify({
            threadId: thread.id,
            providerThreadId: TIMELINE_PROVIDER_THREAD_ID,
            itemId: `${turnId}-item-${streaming}`,
            delta: `tick ${item}\n`,
          }),
        });
      }

      push({
        type: "item/completed",
        scope: turnScope(itemTurnId),
        providerThreadId: TIMELINE_PROVIDER_THREAD_ID,
        itemId,
        itemKind: "commandExecution",
        parentToolCallId,
        data: JSON.stringify({
          item: {
            type: "commandExecution",
            id: itemId,
            command,
            cwd: "/tmp/test",
            ...(parentToolCallId === null ? {} : { parentToolCallId }),
            status: "completed",
            approvalStatus: null,
            exitCode: 0,
            aggregatedOutput:
              options.outputChars === undefined
                ? `output ${item}`
                : "o".repeat(options.outputChars),
          },
        }),
      });
    }

    for (const item of deferred) {
      const itemId = `${turnId}-item-${item}`;
      push({
        type: "item/completed",
        scope: turnScope(itemTurnId),
        providerThreadId: TIMELINE_PROVIDER_THREAD_ID,
        itemId,
        itemKind: "commandExecution",
        parentToolCallId,
        data: JSON.stringify({
          item: {
            type: "commandExecution",
            id: itemId,
            command:
              options.commandChars === undefined
                ? `echo ${item}`
                : "x".repeat(options.commandChars),
            cwd: "/tmp/test",
            ...(parentToolCallId === null ? {} : { parentToolCallId }),
            status: "completed",
            approvalStatus: null,
            exitCode: 0,
            aggregatedOutput:
              options.outputChars === undefined
                ? `late output ${item}`
                : "o".repeat(options.outputChars),
          },
        }),
      });
    }

    if (itemTurnId !== turnId && options.nestedTurn === "completed") {
      push({
        type: "turn/completed",
        scope: turnScope(itemTurnId),
        providerThreadId: TIMELINE_PROVIDER_THREAD_ID,
        itemId: null,
        itemKind: null,
        parentToolCallId,
        data: JSON.stringify({
          status: "completed",
          providerThreadId: TIMELINE_PROVIDER_THREAD_ID,
        }),
      });
    }

    if (parentToolCallId !== null) {
      push({
        type: "item/completed",
        scope: turnScope(turnId),
        providerThreadId: TIMELINE_PROVIDER_THREAD_ID,
        itemId: parentToolCallId,
        itemKind: "toolCall",
        parentToolCallId: null,
        data: JSON.stringify({
          item: {
            type: "toolCall",
            id: parentToolCallId,
            tool: "Agent",
            arguments: { prompt: "Do the long task." },
            result: "",
            status: "completed",
          },
        }),
      });
    }

    if (!isLastTurn || options.completeLastTurn) {
      push({
        type: "turn/completed",
        scope: turnScope(turnId),
        providerThreadId: TIMELINE_PROVIDER_THREAD_ID,
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        data: JSON.stringify({
          status: "completed",
          providerThreadId: TIMELINE_PROVIDER_THREAD_ID,
        }),
      });
    }
  });

  insertEvents(db, noopNotifier, events);
}

export function buildTimelinePage(
  db: DbConnection,
  thread: Thread,
  eventBudget: number,
  cursor: TimelinePaginationCursor | null,
  segmentLimit = 20,
  responseByteBudget = THREAD_TIMELINE_EVENT_DATA_BYTE_LIMIT,
  includeNestedRows = false,
  deferContent = false,
) {
  return buildThreadTimelineWithProfile(db, thread, {
    completedTurnDisplay: "collapse",
    deferContent,
    eventBudget,
    responseByteBudget,
    includeClearedContextHistory: false,
    includeDiagnosticOperations: false,
    compactionOfferEnabled: false,
    includeNestedRows,
    maxInlineOutputChars: 32_000,
    maxSeq: undefined,
    page: cursor
      ? { kind: "older", beforeCursor: cursor, segmentLimit }
      : { kind: "latest", segmentLimit },
  });
}
