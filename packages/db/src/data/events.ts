import { markThreadPruningWork } from "./thread-pruning-work.js";
import { isBeforeLatestThreadEvent } from "./event-pruning-guards.js";
import { acquireProjectAttachmentOwnership } from "./project-attachments.js";
import {
  storedAttachmentPaths,
  type ProjectAttachmentOwnershipMode,
} from "@omnyo/domain";
import {
  and,
  desc,
  DrizzleError,
  eq,
  fillPlaceholders,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  max,
  notExists,
  notInArray,
  or,
  placeholder,
  sql,
} from "drizzle-orm";
import type { Placeholder, SQL } from "drizzle-orm";
import type {
  ClientTurnRequestId,
  PromptInput,
  ThreadEvent,
  StoredThreadEventDataForType,
  SystemThreadInterruptedReason,
  ThreadEventItemStatus,
  ThreadEventItemType,
  ThreadEventScope,
  ThreadEventScopeKind,
  ThreadEventType,
} from "@omnyo/domain";
import {
  LOCAL_AGENT_TASK_TYPE,
  LOCAL_BASH_TASK_TYPE,
  LOCAL_SUBAGENT_TASK_TYPE,
  LOCAL_WORKFLOW_TASK_TYPE,
  THREAD_CONTEXT_CLEAR_OPERATION,
  clientTurnRequestIdSchema,
  getThreadEventScopeTurnId,
  parseStoredThreadEvent,
  legacyCoreThreadStateInputKindsV1,
  systemThreadInterruptedReasonSchema,
  threadEventTypeValues,
} from "@omnyo/domain";
import {
  getDatabaseDataVersion,
  getSqliteClient,
  prepareCachedQuery,
  prepareCachedQueryVariant,
} from "../connection.js";
import type {
  DbConnection,
  DbQueryConnection,
  DbTransaction,
} from "../connection.js";
import { alias, unionAll } from "drizzle-orm/sqlite-core";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import type Database from "better-sqlite3";
import type { DbNotifier } from "../notifier.js";
import { audienceForThread } from "./audience.js";
import {
  environments,
  events,
  promptHistoryEntries,
  threadDynamicContextFileStates,
  threadHistoryEpochs,
  threadSearchSegments,
  threads,
} from "../schema.js";
import { createEventId } from "../ids.js";
import { COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS } from "../retained-event-output.js";
import { truncatedEventDataColumn } from "./event-output-truncation.js";
import { listThreadRewriteEpochs } from "./timeline-history-epoch.js";
import { deriveStoredEventItemFieldsFromSource } from "../stored-event-item-fields.js";
import {
  listRuntimeHostThreadIds,
  upsertThreadSearchSegments,
  type UpsertThreadSearchSegmentInput,
} from "./threads.js";
import {
  copyRetainedEventOutput,
  insertPreparedRetainedEventOutput,
  prepareCompletedEventOutputData,
} from "./retained-event-outputs.js";
import { queryInSqliteVariableBatches } from "./sqlite-variable-batches.js";

const STORED_EVENT_SEQUENCE_LOOKUP_CHUNK_SIZE = 250;

const ITEM_EVENT_TYPES = threadEventTypeValues.filter((type) =>
  type.startsWith("item/"),
);

const isRootTurnStartedEventData = isNull(events.parentToolCallId);

const isNotNestedTurnUsageEvent = sql`NOT EXISTS (
  SELECT 1
  FROM events AS nested_turn_started
  WHERE nested_turn_started.thread_id = ${events.threadId}
    AND nested_turn_started.turn_id = ${events.turnId}
    AND nested_turn_started.type = 'turn/started'
    AND nested_turn_started.parent_tool_call_id IS NOT NULL
)`;

const isNotSupersededBackgroundTaskProgress = sql`NOT (
  ${events.type} = 'item/backgroundTask/progress'
  AND EXISTS (
    SELECT 1
    FROM events AS newer_task_state
    WHERE newer_task_state.thread_id = ${events.threadId}
      AND newer_task_state.item_kind = 'backgroundTask'
      AND newer_task_state.item_id = ${events.itemId}
      AND newer_task_state.type IN ('item/backgroundTask/progress', 'item/backgroundTask/completed')
      AND newer_task_state.sequence > ${events.sequence}
  )
)`;

function isNotSupersededBackgroundTaskProgressBefore(
  beforeSequence: number | Placeholder | undefined,
): SQL {
  if (beforeSequence === undefined)
    return isNotSupersededBackgroundTaskProgress;

  return sql`NOT (
    ${events.type} = 'item/backgroundTask/progress'
    AND EXISTS (
      SELECT 1 FROM events AS newer_task_state
      WHERE newer_task_state.thread_id = ${events.threadId}
        AND newer_task_state.item_kind = 'backgroundTask'
        AND newer_task_state.item_id = ${events.itemId}
        AND newer_task_state.type IN ('item/backgroundTask/progress', 'item/backgroundTask/completed')
        AND newer_task_state.sequence > ${events.sequence}
        AND newer_task_state.sequence < ${beforeSequence}
    )
  )`;
}

export interface InsertEventInput {
  threadId: string;
  environmentId?: string | null;
  scope: ThreadEventScope;
  providerThreadId?: string | null;
  sequence: number;
  type: ThreadEventType;
  itemId: string | null;
  itemKind: ThreadEventItemType | null;
  parentToolCallId: string | null;
  createdAt?: number;
  data: string;
}

export interface InsertEventsResult {
  insertedCount: number;
  insertedInputIndexes: number[];
}

export interface AppendDaemonEventInput {
  data: string;
  environmentId: string | null;
  itemId: string | null;
  itemKind: ThreadEventItemType | null;
  parentToolCallId: string | null;
  providerThreadId: string | null;
  scope: ThreadEventScope;
  threadId: string;
  type: ThreadEventType;
}

export interface AcceptedDaemonEvent {
  sequence: number;
  threadId: string;
}

export interface AppendDaemonEventsResult {
  acceptedEvents: AcceptedDaemonEvent[];
  insertedInputIndexes: number[];
  reopenedInputIndexes: number[];
  skippedTurnUnstartedInputIndexes: number[];
}

interface ItemLifecycleLookupKey {
  itemId: string;
  threadId: string;
}

interface LatestItemLifecycleRow extends ItemLifecycleLookupKey {
  reopenedByPendingProgress: 0 | 1;
  type: "item/started" | "item/completed" | "item/backgroundTask/completed";
}

const TERMINAL_ITEM_EVENT_TYPES = [
  "item/completed",
  "item/backgroundTask/completed",
] as const satisfies readonly ThreadEventType[];

function isTerminalItemEventType(
  type: ThreadEventType,
): type is (typeof TERMINAL_ITEM_EVENT_TYPES)[number] {
  return type === "item/completed" || type === "item/backgroundTask/completed";
}

function buildItemLifecycleKey(args: ItemLifecycleLookupKey): string {
  return `${args.threadId}\0${args.itemId}`;
}

function readStoredEventItemStatus(data: string): unknown {
  const parsed: unknown = JSON.parse(data);

  if (typeof parsed !== "object" || parsed === null || !("item" in parsed)) {
    return undefined;
  }

  const item = parsed.item;

  if (typeof item !== "object" || item === null || !("status" in item)) {
    return undefined;
  }

  return item.status;
}

function isPendingBackgroundTaskProgressInput(
  input: AppendDaemonEventInput,
): boolean {
  return (
    input.type === "item/backgroundTask/progress" &&
    input.itemKind === "backgroundTask" &&
    readStoredEventItemStatus(input.data) ===
      ("pending" satisfies ThreadEventItemStatus)
  );
}

function isPendingBackgroundTaskStartInput(
  input: AppendDaemonEventInput,
): boolean {
  return (
    input.type === "item/started" &&
    input.itemKind === "backgroundTask" &&
    readStoredEventItemStatus(input.data) ===
      ("pending" satisfies ThreadEventItemStatus)
  );
}

function collectSettledItemLookupKeys(
  eventInputs: readonly AppendDaemonEventInput[],
  delivery: DaemonEventDelivery,
): ItemLifecycleLookupKey[] {
  return eventInputs.flatMap((input) =>
    input.itemId !== null &&
    (isTerminalItemEventType(input.type) ||
      isPendingBackgroundTaskProgressInput(input) ||
      (delivery === "retained" && isPendingBackgroundTaskStartInput(input)))
      ? [{ itemId: input.itemId, threadId: input.threadId }]
      : [],
  );
}

function listLatestItemLifecycleRows(
  db: DbQueryConnection,
  lookupKeys: readonly ItemLifecycleLookupKey[],
): LatestItemLifecycleRow[] {
  return queryInSqliteVariableBatches({
    dedupeKey: buildItemLifecycleKey,
    fixedVariableCount: 0,
    queryBatch: (keys) => {
      const requestedValues = sql.join(
        keys.map((key) => sql`(${key.threadId}, ${key.itemId})`),
        sql`, `,
      );

      return db.all<LatestItemLifecycleRow>(sql`
        WITH requested_item(thread_id, item_id) AS (
          VALUES ${requestedValues}
        )
        SELECT
          lifecycle.thread_id AS threadId,
          lifecycle.item_id AS itemId,
          lifecycle.type AS type,
          EXISTS (
            SELECT 1
            FROM ${events} AS reopening
              INDEXED BY events_background_task_thread_type_item_sequence_idx
            WHERE reopening.thread_id = requested.thread_id
              AND reopening.type = 'item/backgroundTask/progress'
              AND reopening.item_id = requested.item_id
              AND reopening.item_kind = 'backgroundTask'
              AND reopening.sequence > lifecycle.sequence
              AND json_extract(reopening.data, '$.item.status') = 'pending'
          ) AS reopenedByPendingProgress
        FROM requested_item requested
        JOIN ${events} AS lifecycle
          INDEXED BY events_item_lifecycle_thread_item_sequence_idx
          ON lifecycle.thread_id = requested.thread_id
          AND lifecycle.item_id = requested.item_id
        WHERE lifecycle.type IN (
          'item/started',
          'item/completed',
          'item/backgroundTask/completed'
        )
          AND lifecycle.sequence = (
            SELECT MAX(candidate.sequence)
            FROM ${events} AS candidate
              INDEXED BY events_item_lifecycle_thread_item_sequence_idx
            WHERE candidate.thread_id = requested.thread_id
              AND candidate.item_id = requested.item_id
              AND candidate.type IN (
                'item/started',
                'item/completed',
                'item/backgroundTask/completed'
              )
          )
      `);
    },
    values: lookupKeys,
    variableCountPerValue: 2,
  });
}

export interface MissingStoredTurnStartedDetails {
  eventType: ThreadEventType;
  scopeKind: ThreadEventScopeKind;
  threadId: string;
  turnId: string;
}

export class MissingStoredTurnStartedError extends Error {
  readonly details: MissingStoredTurnStartedDetails;

  constructor(details: MissingStoredTurnStartedDetails) {
    super(
      `Cannot append ${details.eventType} for turn ${details.turnId} before turn/started is stored`,
    );
    this.name = "MissingStoredTurnStartedError";
    this.details = details;
  }
}

export type AppendStoredThreadEventArgs<
  TType extends ThreadEventType = ThreadEventType,
> = {
  [TEventType in TType]: {
    data: StoredThreadEventDataForType<TEventType>;
    environmentId?: string | null;
    providerThreadId?: string | null;
    scope: ThreadEventScope;
    threadId: string;
    type: TEventType;
  };
}[TType];

export interface StoredTurnRequestEventRow {
  data: string;
  sequence: number;
  threadId: string;
  type: ThreadEventType;
}

export interface DeleteThreadEventSuffixArgs {
  cutoffSequence: number;
  oldMaxSequence: number;
  threadId: string;
}

export interface DeleteThreadEventSuffixResult {
  deletedEventCount: number;
}

export function deleteThreadEventSuffixInTransaction(
  db: DbTransaction,
  args: DeleteThreadEventSuffixArgs,
): DeleteThreadEventSuffixResult {
  db.delete(promptHistoryEntries)
    .where(
      and(
        eq(promptHistoryEntries.threadId, args.threadId),
        gte(promptHistoryEntries.requestSequence, args.cutoffSequence),
        lte(promptHistoryEntries.requestSequence, args.oldMaxSequence),
      ),
    )
    .run();
  db.delete(threadSearchSegments)
    .where(
      and(
        eq(threadSearchSegments.threadId, args.threadId),
        gte(threadSearchSegments.sourceSeq, args.cutoffSequence),
        lte(threadSearchSegments.sourceSeq, args.oldMaxSequence),
      ),
    )
    .run();
  db.delete(threadDynamicContextFileStates)
    .where(eq(threadDynamicContextFileStates.threadId, args.threadId))
    .run();

  const result = db
    .delete(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        gte(events.sequence, args.cutoffSequence),
        lte(events.sequence, args.oldMaxSequence),
      ),
    )
    .run();

  if (result.changes > 0) {
    markThreadPruningWork(db, [args.threadId]);
  }

  return { deletedEventCount: result.changes };
}

function selectBackgroundTaskReopeningAfter(
  db: DbQueryConnection,
  args: {
    aliasName: string;
    beforeSequence?: number;
    settlement: {
      itemId: AnySQLiteColumn;
      sequence: AnySQLiteColumn;
      threadId: AnySQLiteColumn;
    };
  },
) {
  const startedType = "item/started" satisfies ThreadEventType;
  const progressType = "item/backgroundTask/progress" satisfies ThreadEventType;
  const reopening = alias(events, args.aliasName);

  return db
    .select({ one: sql`1` })
    .from(reopening)
    .where(
      and(
        eq(reopening.threadId, args.settlement.threadId),
        sql`${reopening.itemKind} = 'backgroundTask'`,
        eq(reopening.itemId, args.settlement.itemId),
        inArray(reopening.type, [startedType, progressType]),
        gt(reopening.sequence, args.settlement.sequence),
        args.beforeSequence === undefined
          ? undefined
          : lt(reopening.sequence, args.beforeSequence),
        or(
          eq(reopening.type, startedType),
          sql`json_extract(${reopening.data}, '$.item.status') = 'pending'`,
        ),
      ),
    );
}

function suffixSettlementReopeningProbe(args: {
  aliasName: string;
  beforeSequence: number;
  settlement: {
    itemId: SQL;
    sequence: SQL;
    threadId: SQL;
  };
}): SQL {
  const reopening = sql.identifier(args.aliasName);

  return sql`(
    SELECT 1 FROM ${events} AS ${reopening}
      INDEXED BY events_background_task_thread_type_item_sequence_idx
    WHERE ${reopening}.thread_id = ${args.settlement.threadId}
      AND ${reopening}.type IN ('item/started', 'item/backgroundTask/progress')
      AND ${reopening}.item_id = ${args.settlement.itemId}
      AND ${reopening}.item_kind = 'backgroundTask'
      AND ${reopening}.sequence > ${args.settlement.sequence}
      AND ${reopening}.sequence < ${args.beforeSequence}
      AND (
        ${reopening}.type = 'item/started'
        OR json_extract(${reopening}.data, '$.item.status') = 'pending'
      )
  )`;
}

const SUFFIX_SETTLEMENT_ITEM_KINDS = [
  {
    settlementType: "item/backgroundTask/completed",
    itemEvents: sql`${events} AS item_event INDEXED BY events_background_task_thread_type_item_sequence_idx`,
    itemKind: sql.raw("item_event.item_kind = 'backgroundTask'"),
    reopenable: true,
  },
  {
    settlementType: "item/delegation/completed",
    itemEvents: sql`${events} AS item_event INDEXED BY events_delegating_item_lookup_idx`,
    itemKind: sql.raw("item_event.item_kind IN ('toolCall', 'delegation')"),
    reopenable: false,
  },
] as const satisfies ReadonlyArray<{
  settlementType: ThreadEventType;
  itemEvents: SQL;
  itemKind: SQL;
  reopenable: boolean;
}>;

export function listThreadEventSuffixBackgroundSettlementRows(
  db: DbQueryConnection,
  args: DeleteThreadEventSuffixArgs,
): StoredEventRow[] {
  const startedType = "item/started" satisfies ThreadEventType;

  return SUFFIX_SETTLEMENT_ITEM_KINDS.flatMap((kind) => {
    const sameItemEvent = (condition: SQL) => sql`(
      SELECT 1 FROM ${kind.itemEvents}
      WHERE item_event.thread_id = ${events.threadId}
        AND item_event.item_id = ${events.itemId}
        AND ${kind.itemKind}
        AND ${condition}
    )`;

    const prefixSettlementStillClosed = kind.reopenable
      ? sql` AND NOT EXISTS ${suffixSettlementReopeningProbe({
          aliasName: "suffix_settlement_prefix_reopening",
          beforeSequence: args.cutoffSequence,
          settlement: {
            itemId: sql.raw("item_event.item_id"),
            sequence: sql.raw("item_event.sequence"),
            threadId: sql.raw("item_event.thread_id"),
          },
        })}`
      : sql``;

    const suffixSettlementStillClosed = kind.reopenable
      ? sql`NOT EXISTS ${suffixSettlementReopeningProbe({
          aliasName: "suffix_settlement_reopening",
          beforeSequence: args.oldMaxSequence + 1,
          settlement: {
            itemId: sql`${events.itemId}`,
            sequence: sql`${events.sequence}`,
            threadId: sql`${events.threadId}`,
          },
        })}`
      : undefined;

    return db
      .select(storedEventRowFields)
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.type, kind.settlementType),
          gte(events.sequence, args.cutoffSequence),
          lte(events.sequence, args.oldMaxSequence),
          isNotNull(events.itemId),
          sql`EXISTS ${sameItemEvent(
            sql`item_event.type = ${startedType} AND item_event.sequence < ${args.cutoffSequence}`,
          )}`,
          sql`NOT EXISTS ${sameItemEvent(
            sql`item_event.type = ${kind.settlementType} AND item_event.sequence < ${args.cutoffSequence}${prefixSettlementStillClosed}`,
          )}`,
          suffixSettlementStillClosed,
          sql`NOT EXISTS ${sameItemEvent(
            sql`item_event.type = ${kind.settlementType} AND item_event.sequence > ${events.sequence} AND item_event.sequence <= ${args.oldMaxSequence}`,
          )}`,
        ),
      )
      .all();
  }).sort((left, right) => left.sequence - right.sequence);
}

export interface ListThreadIdsWithLatestHostDaemonRestartInterruptionArgs {
  threadIds: readonly string[];
}

export interface ListThreadIdsStoppedSinceLastTurnStartArgs {
  threadIds: readonly string[];
}

export interface ListThreadTurnInterruptionEventStatesArgs {
  threadIds: readonly string[];
}

export interface ThreadTurnInterruptionEventState {
  activeTurnId: string | null;
  latestProviderThreadId: string | null;
  threadId: string;
}

interface InsertStoredEventRowResult {
  id: string;
  inserted: boolean;
}

function prepareStoredEventInsert(
  db: DbQueryConnection,
  insertClause: "INSERT" | "INSERT OR IGNORE",
) {
  const querySql = `${insertClause} INTO events
    (id, thread_id, environment_id, scope_kind, turn_id, provider_thread_id, sequence, type, item_id, item_kind, parent_tool_call_id, data, created_at)
    VALUES (
      @id,
      @threadId,
      @environmentId,
      @scopeKind,
      @turnId,
      @providerThreadId,
      @sequence,
      @type,
      @itemId,
      @itemKind,
      @parentToolCallId,
      @data,
      @createdAt
    )`;

  try {
    return {
      querySql,
      statement: getSqliteClient(db).prepare(querySql),
    };
  } catch (cause) {
    throw new DrizzleError({
      cause,
      message: `Failed to run the query '${querySql}'`,
    });
  }
}

const prepareInsertStoredEvent = (db: DbQueryConnection) =>
  prepareStoredEventInsert(db, "INSERT");

const prepareInsertOrIgnoreStoredEvent = (db: DbQueryConnection) =>
  prepareStoredEventInsert(db, "INSERT OR IGNORE");

function insertStoredEventRow(
  db: DbQueryConnection,
  args: {
    attachmentOwnership: ProjectAttachmentOwnershipMode;
    conflict: "error" | "ignore";
    createdAt: number;
    data: string;
    environmentId: string | null;
    itemId: string | null;
    itemKind: ThreadEventItemType | null;
    parentToolCallId: string | null;
    providerThreadId: string | null;
    scopeKind: ThreadEventScopeKind;
    sequence: number;
    threadId: string;
    turnId: string | null;
    type: ThreadEventType;
  },
): InsertStoredEventRowResult {
  const id = createEventId();

  const prepared = prepareCompletedEventOutputData({
    createdAt: args.createdAt,
    data: args.data,
    itemKind: args.itemKind,
    type: args.type,
  });

  const { querySql, statement } = prepareCachedQuery(
    db,
    args.conflict === "ignore"
      ? prepareInsertOrIgnoreStoredEvent
      : prepareInsertStoredEvent,
  );

  let result: ReturnType<DbQueryConnection["run"]>;

  try {
    result = statement.run({
      id,
      threadId: args.threadId,
      environmentId: args.environmentId,
      scopeKind: args.scopeKind,
      turnId: args.turnId,
      providerThreadId: args.providerThreadId,
      sequence: args.sequence,
      type: args.type,
      itemId: args.itemId,
      itemKind: args.itemKind,
      parentToolCallId: args.parentToolCallId,
      data: prepared.data,
      createdAt: args.createdAt,
    });
  } catch (cause) {
    throw new DrizzleError({
      cause,
      message: `Failed to run the query '${querySql}'`,
    });
  }

  if (result.changes === 0) {
    return { id, inserted: false };
  }

  if (args.type === "client/turn/requested") {
    acquireProjectAttachmentOwnership(
      db,
      args.threadId,
      storedAttachmentPaths(args.data),
      args.attachmentOwnership,
    );
  }

  if (prepared.retainedOutput !== null) {
    insertPreparedRetainedEventOutput(db, {
      eventId: id,
      output: prepared.retainedOutput,
    });
  }

  return { id, inserted: true };
}

export function insertEvents(
  db: DbConnection,
  notifier: DbNotifier,
  eventInputs: InsertEventInput[],
): InsertEventsResult {
  if (eventInputs.length === 0) {
    return {
      insertedCount: 0,
      insertedInputIndexes: [],
    };
  }

  const eventTypesByThreadId = new Map<string, Set<ThreadEventType>>();

  const eventSequencesByThreadId = new Map<
    string,
    { from: number; to: number; count: number }
  >();

  const result = db.transaction(
    (tx) => {
      let insertedCount = 0;
      const insertedInputIndexes: number[] = [];

      for (const [index, input] of eventInputs.entries()) {
        const createdAt = input.createdAt ?? Date.now();
        const turnId = getThreadEventScopeTurnId(input.scope) ?? null;

        const insertResult = insertStoredEventRow(tx, {
          attachmentOwnership: "required",
          conflict: "ignore",
          createdAt,
          data: input.data,
          environmentId: input.environmentId ?? null,
          itemId: input.itemId,
          itemKind: input.itemKind,
          parentToolCallId: input.parentToolCallId,
          providerThreadId: input.providerThreadId ?? null,
          scopeKind: input.scope.kind,
          sequence: input.sequence,
          threadId: input.threadId,
          turnId,
          type: input.type,
        });

        if (insertResult.inserted) {
          insertedCount += 1;
          insertedInputIndexes.push(index);
          const range = eventSequencesByThreadId.get(input.threadId);

          eventSequencesByThreadId.set(input.threadId, {
            from: Math.min(range?.from ?? input.sequence, input.sequence),
            to: Math.max(range?.to ?? input.sequence, input.sequence),
            count: (range?.count ?? 0) + 1,
          });

          const eventTypes = eventTypesByThreadId.get(input.threadId);

          if (eventTypes) {
            eventTypes.add(input.type);
          } else {
            eventTypesByThreadId.set(input.threadId, new Set([input.type]));
          }
        }
      }

      markThreadPruningWork(tx, eventTypesByThreadId.keys());

      return { insertedCount, insertedInputIndexes };
    },
    { behavior: "immediate" },
  );

  for (const [threadId, eventTypes] of eventTypesByThreadId) {
    const range = eventSequencesByThreadId.get(threadId);
    notifier.notifyThread(
      threadId,
      ["events-appended"],
      audienceForThread(db, threadId),
      {
        eventTypes: Array.from(eventTypes),
        timelineSequence: getLatestThreadSequence(db, { threadId }),
        ...(range !== undefined && range.to - range.from + 1 === range.count
          ? { eventSequenceRange: { from: range.from, to: range.to } }
          : {}),
      },
    );
  }

  return result;
}

function buildThreadTurnKey(args: ThreadTurnKey): string {
  return `${args.threadId}\0${args.turnId}`;
}

function listUniqueThreadTurnKeys(
  keys: readonly ThreadTurnKey[],
): ThreadTurnKey[] {
  const uniqueKeys: ThreadTurnKey[] = [];
  const seenKeys = new Set<string>();

  for (const key of keys) {
    const lookupKey = buildThreadTurnKey(key);

    if (seenKeys.has(lookupKey)) {
      continue;
    }

    seenKeys.add(lookupKey);
    uniqueKeys.push(key);
  }

  return uniqueKeys;
}

function collectDaemonTurnStartLookupKeys(
  eventInputs: readonly AppendDaemonEventInput[],
): ThreadTurnKey[] {
  const keys: ThreadTurnKey[] = [];

  for (const input of eventInputs) {
    const turnId = getThreadEventScopeTurnId(input.scope);

    if (turnId === undefined) {
      continue;
    }

    keys.push({ threadId: input.threadId, turnId });
  }

  return keys;
}

function listStoredTurnStartedKeySet(
  db: DbQueryConnection,
  keys: readonly ThreadTurnKey[],
): Set<string> {
  return new Set(
    listStoredTurnStartedKeys(db, { keys }).map((key) =>
      buildThreadTurnKey(key),
    ),
  );
}

const ORPHAN_DROPPABLE_TURN_EVENT_TYPES: ReadonlySet<ThreadEventType> = new Set(
  [
    "thread/tokenUsage/updated",
    "thread/contextWindowUsage/updated",
    "provider/unhandled",
  ],
);

type DaemonTurnStartDisposition =
  | "append"
  | "skip-duplicate-turn-start"
  | "skip-orphan-snapshot";

function resolveDaemonTurnStartDisposition(
  input: AppendDaemonEventInput,
  startedTurnKeys: ReadonlySet<string>,
): DaemonTurnStartDisposition {
  const turnId = getThreadEventScopeTurnId(input.scope);

  if (turnId === undefined) {
    return "append";
  }

  const key = buildThreadTurnKey({ threadId: input.threadId, turnId });

  if (input.type === "turn/started") {
    return startedTurnKeys.has(key) ? "skip-duplicate-turn-start" : "append";
  }

  if (startedTurnKeys.has(key)) {
    return "append";
  }

  if (ORPHAN_DROPPABLE_TURN_EVENT_TYPES.has(input.type)) {
    return "skip-orphan-snapshot";
  }

  throw new MissingStoredTurnStartedError({
    eventType: input.type,
    scopeKind: input.scope.kind,
    threadId: input.threadId,
    turnId,
  });
}

function isStoredEventPayload(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractVisiblePromptText(input: readonly PromptInput[]): string {
  return input
    .filter((part) => part.visibility !== "agent-only")
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();
}

function buildThreadEventSearchSegment(args: {
  sequence: number;
  sourceKind: UpsertThreadSearchSegmentInput["sourceKind"];
  text: string;
  threadId: string;
}): UpsertThreadSearchSegmentInput[] {
  const text = args.text.trim();

  if (text.length === 0) {
    return [];
  }

  return [
    {
      threadId: args.threadId,
      sourceKind: args.sourceKind,
      sourceKey: `event:${args.sequence}`,
      sourceSeq: args.sequence,
      text,
    },
  ];
}

function threadSearchSegmentsFromPayload(args: {
  threadId: string;
  sequence: number;
  type: ThreadEventType;
  input?: readonly PromptInput[];
  item?: { type: string; text?: string };
  text?: string;
}): UpsertThreadSearchSegmentInput[] {
  switch (args.type) {
    case "client/turn/requested":
      return buildThreadEventSearchSegment({
        threadId: args.threadId,
        sequence: args.sequence,
        sourceKind: "user_message",
        text: extractVisiblePromptText(args.input ?? []),
      });
    case "item/completed":
      if (args.item?.type !== "agentMessage") return [];

      return buildThreadEventSearchSegment({
        threadId: args.threadId,
        sequence: args.sequence,
        sourceKind: "assistant_message",
        text: args.item.text ?? "",
      });
    case "system/manager/user_message":
      return buildThreadEventSearchSegment({
        threadId: args.threadId,
        sequence: args.sequence,
        sourceKind: "system_message",
        text: args.text ?? "",
      });
    default:
      return [];
  }
}

function isConversationMessagePayload(
  type: ThreadEventType,
  itemType?: string,
): boolean {
  return (
    type === "client/turn/requested" ||
    type === "system/manager/user_message" ||
    (type === "item/completed" && itemType === "agentMessage")
  );
}

function listThreadSearchSegmentsForStoredEventArgs(args: {
  eventArgs: AppendStoredThreadEventArgs;
  sequence: number;
}): UpsertThreadSearchSegmentInput[] {
  const { eventArgs, sequence } = args;

  return threadSearchSegmentsFromPayload({
    threadId: eventArgs.threadId,
    sequence,
    type: eventArgs.type,
    ...("input" in eventArgs.data ? { input: eventArgs.data.input } : {}),
    ...("item" in eventArgs.data ? { item: eventArgs.data.item } : {}),
    ...("text" in eventArgs.data ? { text: eventArgs.data.text } : {}),
  });
}

function isConversationMessageThreadEvent(event: ThreadEvent): boolean {
  return isConversationMessagePayload(
    event.type,
    event.type === "item/completed" ? event.item.type : undefined,
  );
}

function isConversationMessageStoredEventArgs(
  args: AppendStoredThreadEventArgs,
): boolean {
  return isConversationMessagePayload(
    args.type,
    args.type === "item/completed" ? args.data.item.type : undefined,
  );
}

function setThreadLastMessageAt(
  db: DbTransaction,
  args: { threadId: string; at: number },
): void {
  db.update(threads)
    .set({ lastMessageAt: args.at })
    .where(eq(threads.id, args.threadId))
    .run();
}

function canProduceThreadSearchSegments(args: {
  itemKind: ThreadEventItemType | null;
  type: ThreadEventType;
}): boolean {
  switch (args.type) {
    case "client/turn/requested":
    case "system/manager/user_message":
      return true;
    case "item/completed":
      return args.itemKind === "agentMessage" || args.itemKind === null;
    default:
      return false;
  }
}

function listThreadSearchSegmentsForThreadEvent(args: {
  event: ThreadEvent;
  sequence: number;
}): UpsertThreadSearchSegmentInput[] {
  const { event, sequence } = args;

  return threadSearchSegmentsFromPayload({
    threadId: event.threadId,
    sequence,
    type: event.type,
    ...("input" in event ? { input: event.input } : {}),
    ...("item" in event ? { item: event.item } : {}),
    ...("text" in event ? { text: event.text } : {}),
  });
}

function parseDaemonThreadEvent(
  input: AppendDaemonEventInput,
): ThreadEvent | null {
  if (!canProduceThreadSearchSegments(input)) {
    return null;
  }

  let data: unknown;

  try {
    data = JSON.parse(input.data);
  } catch {
    return null;
  }

  if (!isStoredEventPayload(data)) {
    return null;
  }

  try {
    return parseStoredThreadEvent({
      data,
      providerThreadId: input.providerThreadId,
      scope: input.scope,
      threadId: input.threadId,
      type: input.type,
    });
  } catch {
    return null;
  }
}

type DaemonEventDelivery = "live" | "retained";

export function appendDaemonEventsInTransaction(
  db: DbTransaction,
  eventInputs: readonly AppendDaemonEventInput[],
): AppendDaemonEventsResult {
  return appendDeliveredDaemonEventsInTransaction(db, eventInputs, "live");
}

export function appendRetainedDaemonEventsInTransaction(
  db: DbTransaction,
  eventInputs: readonly AppendDaemonEventInput[],
): AppendDaemonEventsResult {
  return appendDeliveredDaemonEventsInTransaction(db, eventInputs, "retained");
}

function appendDeliveredDaemonEventsInTransaction(
  db: DbTransaction,
  eventInputs: readonly AppendDaemonEventInput[],
  delivery: DaemonEventDelivery,
): AppendDaemonEventsResult {
  if (eventInputs.length === 0) {
    return {
      acceptedEvents: [],
      insertedInputIndexes: [],
      reopenedInputIndexes: [],
      skippedTurnUnstartedInputIndexes: [],
    };
  }

  const threadIds = [...new Set(eventInputs.map((input) => input.threadId))];
  const highWaterMarks = getHighWaterMarks(db, threadIds);

  const nextSequencesByThreadId = new Map(
    threadIds.map((threadId) => [
      threadId,
      (highWaterMarks[threadId] ?? 0) + 1,
    ]),
  );

  const acceptedEvents: AcceptedDaemonEvent[] = [];
  const insertedInputIndexes: number[] = [];
  const reopenedInputIndexes: number[] = [];
  const skippedTurnUnstartedInputIndexes: number[] = [];

  const startedTurnKeys = listStoredTurnStartedKeySet(
    db,
    collectDaemonTurnStartLookupKeys(eventInputs),
  );

  const settledItemKeys = new Set(
    listLatestItemLifecycleRows(
      db,
      collectSettledItemLookupKeys(eventInputs, delivery),
    )
      .filter(
        (row) =>
          isTerminalItemEventType(row.type) &&
          row.reopenedByPendingProgress === 0,
      )
      .map(buildItemLifecycleKey),
  );

  const now = Date.now();

  for (const [index, input] of eventInputs.entries()) {
    if (input.type === "turn/diff/updated") continue;

    const turnStartDisposition = resolveDaemonTurnStartDisposition(
      input,
      startedTurnKeys,
    );

    if (turnStartDisposition === "skip-orphan-snapshot") {
      skippedTurnUnstartedInputIndexes.push(index);
      continue;
    }

    if (turnStartDisposition === "skip-duplicate-turn-start") {
      continue;
    }

    const turnId = getThreadEventScopeTurnId(input.scope) ?? null;

    const itemLifecycleKey =
      input.itemId === null
        ? null
        : buildItemLifecycleKey({
            itemId: input.itemId,
            threadId: input.threadId,
          });

    if (itemLifecycleKey !== null) {
      if (
        delivery === "retained" &&
        settledItemKeys.has(itemLifecycleKey) &&
        (isPendingBackgroundTaskStartInput(input) ||
          isPendingBackgroundTaskProgressInput(input))
      ) {
        continue;
      }

      if (input.type === "item/started") {
        settledItemKeys.delete(itemLifecycleKey);
      } else if (
        settledItemKeys.has(itemLifecycleKey) &&
        isPendingBackgroundTaskProgressInput(input)
      ) {
        settledItemKeys.delete(itemLifecycleKey);
        reopenedInputIndexes.push(index);
      } else if (isTerminalItemEventType(input.type)) {
        if (settledItemKeys.has(itemLifecycleKey)) {
          continue;
        }

        settledItemKeys.add(itemLifecycleKey);
      }
    }

    const sequence = nextSequencesByThreadId.get(input.threadId);

    if (sequence === undefined) {
      throw new Error(`Missing event sequence for thread: ${input.threadId}`);
    }

    insertStoredEventRow(db, {
      attachmentOwnership: "required",
      conflict: "error",
      createdAt: now,
      data: input.data,
      environmentId: input.environmentId,
      itemId: input.itemId,
      itemKind: input.itemKind,
      parentToolCallId: input.parentToolCallId,
      providerThreadId: input.providerThreadId,
      scopeKind: input.scope.kind,
      sequence,
      threadId: input.threadId,
      turnId,
      type: input.type,
    });
    const event = parseDaemonThreadEvent(input);

    if (event !== null) {
      upsertThreadSearchSegments(db, {
        updatedAt: now,
        segments: listThreadSearchSegmentsForThreadEvent({
          event,
          sequence,
        }),
      });

      if (isConversationMessageThreadEvent(event)) {
        setThreadLastMessageAt(db, { threadId: input.threadId, at: now });
      }
    }

    const acceptedEvent: AcceptedDaemonEvent = {
      sequence,
      threadId: input.threadId,
    };

    acceptedEvents.push(acceptedEvent);
    insertedInputIndexes.push(index);

    if (input.type === "turn/started") {
      const turnId = getThreadEventScopeTurnId(input.scope);

      if (turnId !== undefined) {
        startedTurnKeys.add(
          buildThreadTurnKey({ threadId: input.threadId, turnId }),
        );
      }
    }

    nextSequencesByThreadId.set(input.threadId, sequence + 1);
  }

  markThreadPruningWork(
    db,
    acceptedEvents.map((event) => event.threadId),
  );

  return {
    acceptedEvents,
    insertedInputIndexes,
    reopenedInputIndexes,
    skippedTurnUnstartedInputIndexes,
  };
}

export interface CopyStoredThreadEventsArgs {
  rows: readonly StoredEventRow[];
  targetEnvironmentId: string | null;
  targetThreadId: string;
}

const CONSTRUCTED_THREAD_HISTORY_EVENT_TYPES = [
  "client/turn/requested",
  "turn/started",
  "turn/input/accepted",
  "item/completed",
  "turn/completed",
] as const satisfies readonly ThreadEventType[];

export type ConstructedThreadHistoryEventType =
  (typeof CONSTRUCTED_THREAD_HISTORY_EVENT_TYPES)[number];

export type ConstructedThreadEventInput = {
  [TEventType in ConstructedThreadHistoryEventType]: {
    createdAt: number;
    data: StoredThreadEventDataForType<TEventType>;
    scope: ThreadEventScope;
    type: TEventType;
  };
}[ConstructedThreadHistoryEventType];

export interface InsertConstructedThreadEventsArgs {
  rows: readonly ConstructedThreadEventInput[];
  targetEnvironmentId: string | null;
  targetThreadId: string;
}

const constructedThreadHistoryEventTypes: ReadonlySet<ThreadEventType> =
  new Set(CONSTRUCTED_THREAD_HISTORY_EVENT_TYPES);

function insertStoredThreadEventArgs(
  db: DbTransaction,
  args: {
    attachmentOwnership: ProjectAttachmentOwnershipMode;
    createdAt: number;
    eventArgs: AppendStoredThreadEventArgs;
    includeItemIds: boolean;
    now: number;
    sequence: number;
  },
): boolean {
  const { eventArgs } = args;

  const itemFields = deriveStoredEventItemFieldsFromSource({
    type: eventArgs.type,
    item: "item" in eventArgs.data ? eventArgs.data.item : undefined,
    ...(args.includeItemIds
      ? {
          itemId:
            "itemId" in eventArgs.data ? eventArgs.data.itemId : undefined,
          parentToolCallId:
            "parentToolCallId" in eventArgs.data
              ? eventArgs.data.parentToolCallId
              : undefined,
        }
      : {}),
  });

  insertStoredEventRow(db, {
    attachmentOwnership: args.attachmentOwnership,
    conflict: "error",
    createdAt: args.createdAt,
    data: JSON.stringify(eventArgs.data),
    environmentId: eventArgs.environmentId ?? null,
    itemId: itemFields.itemId,
    itemKind: itemFields.itemKind,
    parentToolCallId: itemFields.parentToolCallId,
    providerThreadId: eventArgs.providerThreadId ?? null,
    scopeKind: eventArgs.scope.kind,
    sequence: args.sequence,
    threadId: eventArgs.threadId,
    turnId: getThreadEventScopeTurnId(eventArgs.scope) ?? null,
    type: eventArgs.type,
  });
  upsertThreadSearchSegments(db, {
    updatedAt: args.now,
    segments: listThreadSearchSegmentsForStoredEventArgs({
      eventArgs,
      sequence: args.sequence,
    }),
  });

  return isConversationMessageStoredEventArgs(eventArgs);
}

export function copyStoredThreadEventsInTransaction(
  db: DbTransaction,
  args: CopyStoredThreadEventsArgs,
): number {
  if (args.rows.length === 0) {
    return 0;
  }

  const highWaterMarks = getHighWaterMarks(db, [args.targetThreadId]);
  let sequence = (highWaterMarks[args.targetThreadId] ?? 0) + 1;
  const now = Date.now();

  for (const row of args.rows) {
    const insertResult = insertStoredEventRow(db, {
      attachmentOwnership: "best-effort",
      conflict: "error",
      createdAt: row.createdAt,
      data: row.data,
      environmentId: args.targetEnvironmentId,
      itemId: row.itemId,
      itemKind: row.itemKind,
      parentToolCallId: row.parentToolCallId,
      providerThreadId: row.providerThreadId,
      scopeKind: row.scopeKind,
      sequence,
      threadId: args.targetThreadId,
      turnId: row.turnId,
      type: row.type,
    });

    if (!insertResult.inserted) {
      throw new Error("Expected copied event row to be inserted");
    }

    copyRetainedEventOutput(db, {
      copiedAt: now,
      sourceEventId: row.id,
      targetEventId: insertResult.id,
    });

    const event = parseDaemonThreadEvent({
      data: row.data,
      environmentId: args.targetEnvironmentId,
      itemId: row.itemId,
      itemKind: row.itemKind,
      parentToolCallId: row.parentToolCallId,
      providerThreadId: row.providerThreadId,
      scope:
        row.turnId === null
          ? { kind: "thread" }
          : { kind: "turn", turnId: row.turnId },
      threadId: args.targetThreadId,
      type: row.type,
    });

    if (event !== null) {
      upsertThreadSearchSegments(db, {
        updatedAt: now,
        segments: listThreadSearchSegmentsForThreadEvent({
          event,
          sequence,
        }),
      });

      if (isConversationMessageThreadEvent(event)) {
        setThreadLastMessageAt(db, {
          threadId: args.targetThreadId,
          at: row.createdAt,
        });
      }
    }

    sequence += 1;
  }

  markThreadPruningWork(db, [args.targetThreadId]);

  return args.rows.length;
}

export function insertConstructedThreadEventsInTransaction(
  db: DbTransaction,
  args: InsertConstructedThreadEventsArgs,
): number {
  if (args.rows.length === 0) {
    return 0;
  }

  const highWaterMarks = getHighWaterMarks(db, [args.targetThreadId]);
  let sequence = (highWaterMarks[args.targetThreadId] ?? 0) + 1;
  const now = Date.now();
  let lastMessageAt: number | null = null;

  for (const row of args.rows) {
    if (!constructedThreadHistoryEventTypes.has(row.type)) {
      throw new Error(
        `Constructed thread history cannot contain ${row.type} events`,
      );
    }

    const isConversationMessage = insertStoredThreadEventArgs(db, {
      attachmentOwnership: "best-effort",
      createdAt: row.createdAt,
      eventArgs: {
        ...row,
        environmentId: args.targetEnvironmentId,
        providerThreadId: null,
        threadId: args.targetThreadId,
      },
      includeItemIds: false,
      now,
      sequence,
    });

    if (isConversationMessage) {
      lastMessageAt = Math.max(lastMessageAt ?? 0, row.createdAt);
    }

    sequence += 1;
  }

  if (lastMessageAt !== null) {
    setThreadLastMessageAt(db, {
      threadId: args.targetThreadId,
      at: lastMessageAt,
    });
  }

  markThreadPruningWork(db, [args.targetThreadId]);

  return args.rows.length;
}

export function appendStoredThreadEventInTransaction<
  TType extends ThreadEventType,
>(db: DbTransaction, args: AppendStoredThreadEventArgs<TType>): number;
export function appendStoredThreadEventInTransaction(
  db: DbTransaction,
  args: AppendStoredThreadEventArgs,
): number {
  const [sequence] = appendStoredThreadEventsInTransaction(db, [args]);

  if (sequence === undefined) {
    throw new Error("Expected one appended thread event sequence");
  }

  return sequence;
}

export function appendStoredThreadEventsInTransaction(
  db: DbTransaction,
  eventArgs: readonly AppendStoredThreadEventArgs[],
): number[] {
  if (eventArgs.length === 0) {
    return [];
  }

  const now = Date.now();
  const threadIds = [...new Set(eventArgs.map((args) => args.threadId))];
  const highWaterMarks = getHighWaterMarks(db, threadIds);

  const nextSequencesByThreadId = new Map(
    threadIds.map((threadId) => [
      threadId,
      (highWaterMarks[threadId] ?? 0) + 1,
    ]),
  );

  const sequences: number[] = [];

  for (const args of eventArgs) {
    const sequence = nextSequencesByThreadId.get(args.threadId);

    if (sequence === undefined) {
      throw new Error(`Missing event sequence for thread: ${args.threadId}`);
    }

    const isConversationMessage = insertStoredThreadEventArgs(db, {
      attachmentOwnership: "required",
      createdAt: now,
      eventArgs: args,
      includeItemIds: true,
      now,
      sequence,
    });

    if (isConversationMessage) {
      setThreadLastMessageAt(db, { threadId: args.threadId, at: now });
    }

    sequences.push(sequence);
    nextSequencesByThreadId.set(args.threadId, sequence + 1);
  }

  markThreadPruningWork(db, threadIds);

  return sequences;
}

export function appendStoredThreadEvent<TType extends ThreadEventType>(
  db: DbConnection,
  notifier: DbNotifier,
  args: AppendStoredThreadEventArgs<TType>,
): number;
export function appendStoredThreadEvent(
  db: DbConnection,
  notifier: DbNotifier,
  args: AppendStoredThreadEventArgs,
): number {
  const sequence = db.transaction(
    (tx) => appendStoredThreadEventInTransaction(tx, args),
    { behavior: "immediate" },
  );

  notifier.notifyThread(
    args.threadId,
    ["events-appended"],
    audienceForThread(db, args.threadId),
    {
      eventTypes: [args.type],
      timelineSequence: sequence,
      eventSequenceRange: { from: sequence, to: sequence },
    },
  );

  return sequence;
}

const prepareLatestThreadSequence = (db: DbQueryConnection) =>
  db
    .select({ sequence: events.sequence })
    .from(events)
    .where(eq(events.threadId, placeholder("threadId")))
    .orderBy(desc(events.sequence))
    .limit(1)
    .prepare();

export function getHighWaterMarks(
  db: DbQueryConnection,
  threadIds: string[],
): Record<string, number> {
  if (threadIds.length === 1) {
    const threadId = threadIds[0]!;

    const row = prepareCachedQuery(db, prepareLatestThreadSequence).get({
      threadId,
    });

    return row === undefined ? {} : { [threadId]: row.sequence };
  }

  const result: Record<string, number> = {};

  const rows = queryInSqliteVariableBatches({
    dedupeKey: (threadId) => threadId,
    fixedVariableCount: 0,
    queryBatch: (ids) =>
      db.all<{ threadId: string; maxSeq: number | null }>(sql`
        WITH requested(thread_id) AS (
          VALUES ${sql.join(
            ids.map((id) => sql`(${id})`),
            sql`, `,
          )}
        )
        SELECT thread_id AS threadId, (
          SELECT sequence FROM events
          WHERE events.thread_id = requested.thread_id
          ORDER BY sequence DESC LIMIT 1
        ) AS maxSeq
        FROM requested
      `),
    values: threadIds,
    variableCountPerValue: 1,
  });

  for (const row of rows) {
    if (row.maxSeq != null) {
      result[row.threadId] = row.maxSeq;
    }
  }

  return result;
}

export interface ThreadConversationSequences {
  lastInput: number;
  lastStarted: number;
  lastCompleted: number;
}

export function getThreadConversationSequences(
  db: DbQueryConnection,
  threadIds: string[],
): Record<string, ThreadConversationSequences> {
  const latest = (type: ThreadEventType) => sql`(
    SELECT sequence FROM events
    WHERE events.thread_id = requested.thread_id AND events.type = ${type}
    ORDER BY sequence DESC LIMIT 1
  )`;

  const ids = [...new Set(threadIds)];

  if (ids.length === 0) return {};

  const rows = db.all<{
    threadId: string;
    lastInput: number | null;
    lastStarted: number | null;
    lastCompleted: number | null;
  }>(sql`
    WITH requested(thread_id) AS (
      SELECT value FROM json_each(${JSON.stringify(ids)})
    )
    SELECT thread_id AS threadId,
      ${latest("client/turn/requested")} AS lastInput,
      ${latest("turn/started")} AS lastStarted,
      ${latest("turn/completed")} AS lastCompleted
    FROM requested
  `);

  return Object.fromEntries(
    rows.map((row) => [
      row.threadId,
      {
        lastInput: row.lastInput ?? 0,
        lastStarted: row.lastStarted ?? 0,
        lastCompleted: row.lastCompleted ?? 0,
      },
    ]),
  );
}

export interface ListEventsOptions {
  threadId: string;
  afterSequence?: number;
  limit?: number;
}

const storedEventRowFields = {
  createdAt: events.createdAt,
  data: events.data,
  id: events.id,
  itemId: events.itemId,
  itemKind: events.itemKind,
  parentToolCallId: events.parentToolCallId,
  providerThreadId: events.providerThreadId,
  scopeKind: events.scopeKind,
  sequence: events.sequence,
  threadId: events.threadId,
  turnId: events.turnId,
  type: events.type,
};

const isProviderModelFallbackMessage = sql`COALESCE((
  json_extract(${events.data}, '$.rawEvent.method') = 'sdk/message'
  AND json_extract(${events.data}, '$.rawEvent.params.message.subtype')
    IN ('model_fallback', 'model_refusal_fallback')
  AND json_type(${events.data}, '$.rawEvent.params.message.original_model') = 'text'
  AND length(json_extract(${events.data}, '$.rawEvent.params.message.original_model')) > 0
  AND json_type(${events.data}, '$.rawEvent.params.message.fallback_model') = 'text'
  AND length(json_extract(${events.data}, '$.rawEvent.params.message.fallback_model')) > 0
), 0)`;

export type StoredEventRow = Pick<
  typeof events.$inferSelect,
  keyof typeof storedEventRowFields
> & { diagnosticPayloadDeferred?: number };

export type InlineOutputCharLimit = number | null;

function storedEventRowFieldsWithInlineOutputLimit(
  maxInlineOutputChars: InlineOutputCharLimit,
) {
  return maxInlineOutputChars === null
    ? storedEventRowFields
    : {
        ...storedEventRowFields,
        data: truncatedEventDataColumn(maxInlineOutputChars),
      };
}

function storedEventRowSqlFields(
  maxInlineOutputChars: InlineOutputCharLimit,
  deferDiagnosticPayloads = false,
) {
  const data =
    storedEventRowFieldsWithInlineOutputLimit(maxInlineOutputChars).data;

  const defer = sql<number>`CASE
    WHEN ${events.type} = 'provider/unhandled'
      AND length(CAST(${events.data} AS BLOB)) > 4096
    THEN CASE WHEN json_valid(${data}) THEN
      NOT ${isProviderModelFallbackMessage}
      AND COALESCE(json_extract(${data}, '$.rawEvent.method') <> 'item/completed', 1)
      AND json_type(${data}, '$.rawEvent.params') IS NOT NULL
    ELSE 0 END
    ELSE 0
  END`;

  return {
    createdAt: sql<number>`${events.createdAt}`,
    data: deferDiagnosticPayloads
      ? sql<string>`CASE WHEN ${defer} THEN json_remove(${data}, '$.rawEvent.params') ELSE ${data} END`
      : sql<string>`${data}`,
    ...(deferDiagnosticPayloads ? { diagnosticPayloadDeferred: defer } : {}),
    id: sql<string>`${events.id}`,
    itemId: sql<string | null>`${events.itemId}`,
    itemKind: sql<StoredEventRow["itemKind"]>`${events.itemKind}`,
    parentToolCallId: sql<string | null>`${events.parentToolCallId}`,
    providerThreadId: sql<string | null>`${events.providerThreadId}`,
    scopeKind: sql<StoredEventRow["scopeKind"]>`${events.scopeKind}`,
    sequence: sql<number>`${events.sequence}`,
    threadId: sql<string>`${events.threadId}`,
    turnId: sql<string | null>`${events.turnId}`,
    type: sql<StoredEventRow["type"]>`${events.type}`,
  };
}

function storedEventRowAliasedSqlFields(
  maxInlineOutputChars: InlineOutputCharLimit,
  deferDiagnosticPayloads = false,
) {
  const fields = storedEventRowSqlFields(
    maxInlineOutputChars,
    deferDiagnosticPayloads,
  );

  return {
    createdAt: fields.createdAt.as("createdAt"),
    data: fields.data.as("data"),
    ...(fields.diagnosticPayloadDeferred === undefined
      ? {}
      : {
          diagnosticPayloadDeferred: fields.diagnosticPayloadDeferred.as(
            "diagnosticPayloadDeferred",
          ),
        }),
    id: fields.id.as("id"),
    itemId: fields.itemId.as("itemId"),
    itemKind: fields.itemKind.as("itemKind"),
    parentToolCallId: fields.parentToolCallId.as("parentToolCallId"),
    providerThreadId: fields.providerThreadId.as("providerThreadId"),
    scopeKind: fields.scopeKind.as("scopeKind"),
    sequence: fields.sequence.as("sequence"),
    threadId: fields.threadId.as("threadId"),
    turnId: fields.turnId.as("turnId"),
    type: fields.type.as("type"),
  };
}

export interface ListStoredEventRowsArgs {
  afterSequence?: number;
  beforeSequence?: number;
  limit?: number;
  order?: "asc" | "desc";
  threadId: string;
  types?: readonly ThreadEventType[];
}

export interface FindStoredEventRowArgs {
  afterSequence?: number;
  threadId: string;
  type: ThreadEventType;
}

export interface ListStoredEventRowsByParentToolCallIdsArgs {
  deferDiagnosticPayloads?: boolean;
  excludedSequences?: readonly number[];
  excludeDiagnosticEvents?: boolean;
  beforeSequence?: number;
  excludedTypes?: readonly ThreadEventType[];
  maxInlineOutputChars: InlineOutputCharLimit;
  parentToolCallIds: readonly string[];
  sequenceStart?: number;
  threadId: string;
}

export interface ListLatestThreadStateEventRowsByThreadIdsArgs {
  beforeSequence?: number;
  threadIds: readonly string[];
  kind: string;
}

export interface ListOpenTurnInputAcceptedRowsByThreadIdsArgs {
  threadIds: readonly string[];
}

export interface ThreadClientTurnRequestKey {
  beforeSequence: number | null;
  requestId: ClientTurnRequestId;
  threadId: string;
}

export interface ListStoredClientTurnRequestRowsByKeysArgs {
  keys: readonly ThreadClientTurnRequestKey[];
}

export interface ListStoredToolCallRowsByItemIdsArgs {
  itemIds: readonly string[];
  maxInlineOutputChars: InlineOutputCharLimit;
  threadId: string;
}

export interface ListStoredTurnInputAcceptedRowsByClientRequestIdsArgs {
  beforeSequence?: number;
  afterSequence: number;
  clientRequestIds: readonly ClientTurnRequestId[];
  threadId: string;
}

export interface ListStoredTurnRejectedRowsByClientRequestIdsArgs {
  beforeSequence?: number;
  afterSequence: number;
  clientRequestIds: readonly ClientTurnRequestId[];
  threadId: string;
}

export interface ListStoredClientTurnRequestIdsInRangeArgs {
  seqEnd: number;
  seqStart: number;
  threadId: string;
}

export interface GetStoredTurnRequestEventForTurnArgs {
  threadId: string;
  turnId: string;
}

export interface FindLastRootStoredTurnStartedArgs {
  atOrBeforeSequence?: number;
  threadId: string;
}

export interface StoredTurnStartedKey {
  sequence: number;
  turnId: string;
}

export interface CompletedRootStoredTurn {
  completedSequence: number;
  startedSequence: number;
  turnId: string;
}

export interface GetLatestThreadInterruptedReasonArgs {
  threadId: string;
}

export interface ListStoredTurnStartedRowsByTurnIdsUpToSequenceArgs {
  sequenceCutoff: number;
  threadId: string;
  turnIds: readonly string[];
}

export interface ListStoredTurnCompletedRowsByTurnIdsArgs {
  threadId: string;
  turnIds: readonly string[];
}

export interface HasStoredTurnStartedArgs {
  threadId: string;
  turnId: string;
}

export interface IsStoredTurnMainRunIdleArgs {
  threadId: string;
  turnId: string;
}

export interface ThreadTurnKey {
  threadId: string;
  turnId: string;
}

export interface ListStoredTurnKeysArgs {
  keys: readonly ThreadTurnKey[];
}

export interface ListStoredConversationOutlineEventRowsArgs {
  beforeSequence?: number;
  sequenceStart: number;
  threadId: string;
}

export interface ListStoredTimelineWindowEventRowsArgs {
  deferDiagnosticPayloads?: boolean;
  leafItemId?: string;
  excludeDiagnosticEvents?: boolean;
  beforeSequence?: number;
  excludedTypes?: readonly ThreadEventType[];
  maxInlineOutputChars: InlineOutputCharLimit;
  sequenceStart: number;
  threadId: string;
}

export interface FindStoredTimelineWindowByteBudgetFloorArgs extends ListStoredTimelineWindowEventRowsArgs {
  maxDataBytes: number;
}

export type StoredTimelineWindowByteBudgetFloor =
  | { eventDataBytes: number; kind: "fits" }
  | { eventDataBytes: number; kind: "floor"; sequenceStart: number }
  | {
      createdAt: number;
      eventDataBytes: number;
      hasOlderRows: boolean;
      kind: "single-event-too-large";
      sequenceStart: number;
      turnId: string | null;
    };

export interface ListContextWindowUsageRowsArgs {
  beforeSequence?: number;
  sequenceStart: number;
  threadId: string;
}

export interface GetLatestCompletedThreadContextClearSequenceArgs {
  atOrBeforeSequence?: number;
  threadId: string;
}

export interface GetLatestThreadOutputEventRowArgs {
  threadId: string;
}

export interface GetLatestThreadSequenceArgs {
  threadId: string;
}

interface PruningWindow {
  candidateIds: readonly string[];
  usageKeepers: { latestRootSequence: number; latestContextSequence: number };
  afterSequence: number;
  throughSequence: number;
}

function pruningCandidates(args: PruningWindow & { threadId: string }): SQL {
  if (args.candidateIds.length > 500)
    throw new Error("Pruning candidate limit exceeded");

  return args.candidateIds.length === 0
    ? sql`SELECT id FROM events WHERE 0`
    : sql`SELECT id FROM events INDEXED BY sqlite_autoindex_events_1 WHERE ${inArray(events.id, [...args.candidateIds])} AND thread_id = ${args.threadId}
        AND sequence > ${args.afterSequence} AND sequence <= ${args.throughSequence}`;
}

export interface PruneContextWindowUsageEventsArgs extends PruningWindow {
  threadId: string;
}

export interface PruneTokenUsageEventsArgs extends PruningWindow {
  threadId: string;
}

export interface ListOpenBackgroundTaskItemRowsForHostArgs {
  hostId: string;
}

export interface ListOpenBackgroundTaskItemRowsForThreadArgs {
  threadId: string;
}

export interface OpenBackgroundTaskItemRow {
  data: string;
  environmentId: string | null;
  itemId: string;
  providerThreadId: string | null;
  threadId: string;
}

export function listEvents(db: DbConnection, options: ListEventsOptions) {
  const { threadId, afterSequence, limit } = options;

  if (afterSequence != null) {
    const q = db
      .select()
      .from(events)
      .where(
        sql`${events.threadId} = ${threadId} AND ${events.sequence} > ${afterSequence}`,
      )
      .orderBy(events.sequence);

    if (limit) return q.limit(limit).all();

    return q.all();
  }

  const q = db
    .select()
    .from(events)
    .where(eq(events.threadId, threadId))
    .orderBy(events.sequence);

  if (limit) return q.limit(limit).all();

  return q.all();
}

interface StoredEventRowsPageShape {
  hasAfterSequence: boolean;
  hasBeforeSequence: boolean;
  order: "asc" | "desc";
  typeFilter: "all" | "one" | "many";
}

function prepareStoredEventRowsPage(
  db: DbQueryConnection,
  shape: StoredEventRowsPageShape,
) {
  return db
    .select(storedEventRowSqlFields(null))
    .from(
      shape.typeFilter === "all"
        ? events
        : sql`${events} INDEXED BY events_thread_type_sequence_idx`,
    )
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        shape.hasAfterSequence
          ? gt(events.sequence, placeholder("afterSequence"))
          : undefined,
        shape.hasBeforeSequence
          ? lt(events.sequence, placeholder("beforeSequence"))
          : undefined,
        shape.typeFilter === "one"
          ? eq(events.type, placeholder("type"))
          : shape.typeFilter === "many"
            ? sql`${events.type} IN (SELECT value FROM json_each(${placeholder("types")}))`
            : undefined,
      ),
    )
    .orderBy(shape.order === "desc" ? desc(events.sequence) : events.sequence)
    .limit(placeholder("limit"))
    .prepare();
}

export function listStoredEventRows(
  db: DbQueryConnection,
  args: ListStoredEventRowsArgs,
): StoredEventRow[] {
  if (args.types?.length === 0) {
    return [];
  }

  const limit = args.limit ?? Number.MAX_SAFE_INTEGER;
  const order = args.order ?? "asc";
  const types = args.types === undefined ? undefined : [...new Set(args.types)];

  const listPage = (
    pageTypes: readonly ThreadEventType[] | undefined,
  ): StoredEventRow[] => {
    const shape: StoredEventRowsPageShape = {
      hasAfterSequence: args.afterSequence !== undefined,
      hasBeforeSequence: args.beforeSequence !== undefined,
      order,
      typeFilter:
        pageTypes === undefined
          ? "all"
          : pageTypes.length === 1
            ? "one"
            : "many",
    };

    return prepareCachedQueryVariant(
      db,
      `events.storedEventRowsPage:${shape.typeFilter}:${shape.hasAfterSequence}:${shape.hasBeforeSequence}:${shape.order}`,
      (connection) => prepareStoredEventRowsPage(connection, shape),
    ).all({
      afterSequence: args.afterSequence,
      beforeSequence: args.beforeSequence,
      limit,
      threadId: args.threadId,
      type: pageTypes?.[0],
      types: pageTypes === undefined ? undefined : JSON.stringify(pageTypes),
    });
  };

  if (types === undefined || args.limit === undefined) {
    return listPage(types);
  }

  const rowsByType = types.map((type) => listPage([type]));
  const offsets = rowsByType.map(() => 0);
  const merged: StoredEventRow[] = [];

  while (merged.length < limit) {
    let selectedTypeIndex = -1;
    let selectedRow: StoredEventRow | undefined;

    for (let typeIndex = 0; typeIndex < rowsByType.length; typeIndex += 1) {
      const row = rowsByType[typeIndex]?.[offsets[typeIndex] ?? 0];

      if (
        row !== undefined &&
        (selectedRow === undefined ||
          (order === "desc"
            ? row.sequence > selectedRow.sequence
            : row.sequence < selectedRow.sequence))
      ) {
        selectedTypeIndex = typeIndex;
        selectedRow = row;
      }
    }

    if (selectedRow === undefined || selectedTypeIndex === -1) break;
    merged.push(selectedRow);
    offsets[selectedTypeIndex] = (offsets[selectedTypeIndex] ?? 0) + 1;
  }

  return merged;
}

interface LatestThreadStateCacheEntry {
  dataVersion: number;
  rewriteEpoch: string;
  latestSequence: number | null;
  scannedThroughSequence: number;
}

interface LatestThreadStateScanRow {
  matchedSequence: number | null;
  threadId: string;
  throughSequence: number | null;
}

type LatestThreadStates = Map<
  string,
  Pick<LatestThreadStateCacheEntry, "latestSequence" | "scannedThroughSequence">
>;

interface LatestThreadStateRead {
  rows: StoredEventRow[];
  states: LatestThreadStates;
}

const LATEST_THREAD_STATE_CACHE_LIMIT = 50_000;

const THREAD_STATE_TYPES_PREDICATE = sql.raw(
  `IN (${(
    [
      "thread/goal/updated",
      "thread/goal/cleared",
      "thread/extensionState/updated",
    ] as const satisfies readonly ThreadEventType[]
  )
    .map((type) => `'${type}'`)
    .join(", ")})`,
);

const latestThreadStateCaches = new WeakMap<
  DbConnection,
  Map<string, LatestThreadStateCacheEntry>
>();

function threadStateKindPredicate(alias: SQL, kind: string): SQL {
  return sql`${alias}.type ${THREAD_STATE_TYPES_PREDICATE}
    AND (
      ${alias}.type <> 'thread/extensionState/updated'
      OR json_extract(${alias}.data, '$.kind') IN (SELECT value FROM json_each(${JSON.stringify(legacyCoreThreadStateInputKindsV1(kind))}))
    )`;
}

function listLatestThreadStateRowsBeforeSequence(
  db: DbConnection,
  args: ListLatestThreadStateEventRowsByThreadIdsArgs & {
    beforeSequence: number;
  },
  threadIds: readonly string[],
): StoredEventRow[] {
  return db
    .select(storedEventRowFields)
    .from(events)
    .where(
      sql`${events}.rowid IN (
        SELECT (
          SELECT candidate.rowid
          FROM ${events} AS candidate INDEXED BY events_thread_state_thread_sequence_idx
          WHERE candidate.thread_id = requested.value
            AND candidate.sequence < ${args.beforeSequence}
            AND ${threadStateKindPredicate(sql`candidate`, args.kind)}
          ORDER BY candidate.sequence DESC
          LIMIT 1
        )
        FROM json_each(${JSON.stringify(threadIds)}) AS requested
      )`,
    )
    .all();
}

function scanLatestThreadStateSequences(
  db: DbConnection,
  kind: string,
  scans: readonly (readonly [threadId: string, afterSequence: number])[],
): LatestThreadStateScanRow[] {
  return db.all<LatestThreadStateScanRow>(sql`
    WITH requested(thread_id, after_sequence) AS (
      SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]')
      FROM json_each(${JSON.stringify(scans)})
    )
    SELECT
      requested.thread_id AS threadId,
      (
        SELECT candidate.sequence
        FROM ${events} AS candidate INDEXED BY events_thread_state_thread_sequence_idx
        WHERE candidate.thread_id = requested.thread_id
          AND candidate.sequence > requested.after_sequence
          AND ${threadStateKindPredicate(sql`candidate`, kind)}
        ORDER BY candidate.sequence DESC
        LIMIT 1
      ) AS matchedSequence,
      (
        SELECT candidate.sequence
        FROM ${events} AS candidate INDEXED BY events_thread_state_thread_sequence_idx
        WHERE candidate.thread_id = requested.thread_id
          AND candidate.type ${THREAD_STATE_TYPES_PREDICATE}
        ORDER BY candidate.sequence DESC
        LIMIT 1
      ) AS throughSequence
    FROM requested
  `);
}

function listThreadStateRowsAtSequences(
  db: DbConnection,
  kind: string,
  states: LatestThreadStates,
): StoredEventRow[] {
  const locations = [...states].flatMap(([threadId, state]) =>
    state.latestSequence === null ? [] : [[threadId, state.latestSequence]],
  );

  if (locations.length === 0) return [];

  return db
    .select(storedEventRowFields)
    .from(sql`json_each(${JSON.stringify(locations)}) AS requested`)
    .innerJoin(
      events,
      and(
        eq(events.threadId, sql`json_extract(requested.value, '$[0]')`),
        eq(events.sequence, sql`json_extract(requested.value, '$[1]')`),
      ),
    )
    .where(threadStateKindPredicate(sql`${events}`, kind))
    .all();
}

function readLatestThreadStates(
  db: DbConnection,
  kind: string,
  threadIds: readonly string[],
  cached: ReadonlyMap<string, LatestThreadStateCacheEntry>,
): LatestThreadStateRead {
  const states: LatestThreadStates = new Map();
  const rescanThreadIds: string[] = [];

  for (const scan of scanLatestThreadStateSequences(
    db,
    kind,
    threadIds.map(
      (threadId) =>
        [threadId, cached.get(threadId)?.scannedThroughSequence ?? -1] as const,
    ),
  )) {
    const entry = cached.get(scan.threadId);
    const scannedThroughSequence = scan.throughSequence ?? -1;

    if (
      entry !== undefined &&
      scannedThroughSequence < entry.scannedThroughSequence
    ) {
      rescanThreadIds.push(scan.threadId);
      continue;
    }

    states.set(scan.threadId, {
      latestSequence: scan.matchedSequence ?? entry?.latestSequence ?? null,
      scannedThroughSequence,
    });
  }

  const rows = listThreadStateRowsAtSequences(db, kind, states);
  const foundThreadIds = new Set(rows.map((row) => row.threadId));

  for (const [threadId, state] of states) {
    if (state.latestSequence !== null && !foundThreadIds.has(threadId)) {
      states.delete(threadId);
      rescanThreadIds.push(threadId);
    }
  }

  if (rescanThreadIds.length > 0 && cached.size > 0) {
    const rescanned = readLatestThreadStates(
      db,
      kind,
      rescanThreadIds,
      new Map(),
    );

    rows.push(...rescanned.rows);

    for (const [threadId, state] of rescanned.states) {
      states.set(threadId, state);
    }
  }

  return { rows, states };
}

export function listLatestThreadStateEventRowsByThreadIds(
  db: DbConnection,
  args: ListLatestThreadStateEventRowsByThreadIdsArgs,
): StoredEventRow[] {
  const threadIds = [...new Set(args.threadIds)];

  if (threadIds.length === 0) return [];

  if (args.beforeSequence !== undefined) {
    return listLatestThreadStateRowsBeforeSequence(
      db,
      { ...args, beforeSequence: args.beforeSequence },
      threadIds,
    );
  }

  if (db.$client.inTransaction) {
    return readLatestThreadStates(db, args.kind, threadIds, new Map()).rows;
  }

  let cache = latestThreadStateCaches.get(db);

  if (cache === undefined) {
    cache = new Map();
    latestThreadStateCaches.set(db, cache);
  }

  const dataVersion = getDatabaseDataVersion(db);
  const rewriteEpochs = listThreadRewriteEpochs(db, threadIds);
  const cacheKey = (threadId: string) => JSON.stringify([threadId, args.kind]);
  const cached = new Map<string, LatestThreadStateCacheEntry>();

  for (const threadId of threadIds) {
    const entry = cache.get(cacheKey(threadId));
    const rewriteEpoch = rewriteEpochs.get(threadId);

    if (
      entry !== undefined &&
      rewriteEpoch !== undefined &&
      entry.dataVersion === dataVersion &&
      entry.rewriteEpoch === rewriteEpoch
    ) {
      cached.set(threadId, entry);
    }
  }

  const read = readLatestThreadStates(db, args.kind, threadIds, cached);

  for (const [threadId, state] of read.states) {
    const rewriteEpoch = rewriteEpochs.get(threadId);

    if (rewriteEpoch === undefined) continue;
    const key = cacheKey(threadId);

    cache.delete(key);
    cache.set(key, {
      ...state,
      dataVersion,
      rewriteEpoch,
    });
  }

  for (const key of cache.keys()) {
    if (cache.size <= LATEST_THREAD_STATE_CACHE_LIMIT) break;
    cache.delete(key);
  }

  return read.rows;
}

export interface ListLatestTimelineHeadStateEventRowsArgs {
  threadId: string;
  beforeSequence: number;
  kinds: readonly string[];
}

export function listLatestTimelineHeadStateEventRows(
  db: DbConnection,
  args: ListLatestTimelineHeadStateEventRowsArgs,
): StoredEventRow[] {
  const kindGroups = args.kinds.map((kind) =>
    legacyCoreThreadStateInputKindsV1(kind),
  );

  return db
    .select(storedEventRowFields)
    .from(events)
    .where(
      sql`${events}.rowid IN (
        SELECT (
          SELECT candidate.rowid
          FROM ${events} AS candidate INDEXED BY events_thread_state_thread_sequence_idx
          WHERE candidate.thread_id = ${args.threadId}
            AND candidate.sequence < ${args.beforeSequence}
            AND candidate.type ${THREAD_STATE_TYPES_PREDICATE}
            AND (
              candidate.type <> 'thread/extensionState/updated'
              OR json_extract(candidate.data, '$.kind') IN (
                SELECT value FROM json_each(requested.value)
              )
            )
          ORDER BY candidate.sequence DESC
          LIMIT 1
        )
        FROM json_each(${JSON.stringify(kindGroups)}) AS requested
        UNION ALL
        SELECT (
          SELECT candidate.rowid
          FROM ${events} AS candidate
          WHERE candidate.thread_id = ${args.threadId}
            AND candidate.sequence < ${args.beforeSequence}
            AND (
              (candidate.item_kind = 'planSteps' AND candidate.type = 'item/completed')
              OR candidate.type = 'turn/plan/updated'
            )
          ORDER BY candidate.sequence DESC
          LIMIT 1
        )
      )`,
    )
    .all();
}

const prepareOpenTurnInputAcceptedRows = (db: DbQueryConnection) => {
  const completed = alias(events, "completed_turn_for_accepted_input");

  return db
    .select(storedEventRowFields)
    .from(events)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        eq(events.type, "turn/input/accepted"),
        isNotNull(events.turnId),
        sql`${events.sequence} > COALESCE((
        SELECT MAX(interrupted.sequence) FROM events interrupted
        WHERE interrupted.thread_id = ${placeholder("threadId")}
          AND interrupted.type = 'system/thread/interrupted'
      ), -1)`,
        notExists(
          db
            .select({ one: sql`1` })
            .from(completed)
            .where(
              and(
                eq(completed.threadId, events.threadId),
                eq(completed.turnId, events.turnId),
                eq(completed.type, "turn/completed"),
              ),
            ),
        ),
      ),
    )
    .orderBy(events.sequence)
    .prepare();
};

export function listOpenTurnInputAcceptedRowsByThreadIds(
  db: DbQueryConnection,
  args: ListOpenTurnInputAcceptedRowsByThreadIdsArgs,
): StoredEventRow[] {
  if (args.threadIds.length === 1) {
    return prepareCachedQuery(db, prepareOpenTurnInputAcceptedRows).all({
      threadId: args.threadIds[0]!,
    });
  }

  const rows = queryInSqliteVariableBatches({
    dedupeKey: (threadId) => threadId,
    fixedVariableCount: 3,
    queryBatch: (threadIds) => {
      const acceptedType = "turn/input/accepted" satisfies ThreadEventType;
      const completedType = "turn/completed" satisfies ThreadEventType;

      const interruptedType =
        "system/thread/interrupted" satisfies ThreadEventType;

      const completed = alias(events, "completed_turn_for_accepted_input");

      return db
        .select(storedEventRowFields)
        .from(
          sql`(VALUES ${sql.join(
            threadIds.map((id) => sql`(${id})`),
            sql`, `,
          )}) AS requested`,
        )
        .innerJoin(events, eq(events.threadId, sql`requested.column1`))
        .where(
          and(
            eq(events.type, acceptedType),
            isNotNull(events.turnId),
            sql`${events.sequence} > COALESCE((
          SELECT MAX(interrupted.sequence)
          FROM events interrupted
          WHERE interrupted.thread_id = requested.column1
            AND interrupted.type = ${interruptedType}
        ), -1)`,
            notExists(
              db
                .select({ one: sql`1` })
                .from(completed)
                .where(
                  and(
                    eq(completed.threadId, events.threadId),
                    eq(completed.turnId, events.turnId),
                    eq(completed.type, completedType),
                  ),
                ),
            ),
          ),
        )
        .orderBy(events.threadId, events.sequence)
        .all();
    },
    values: args.threadIds,
    variableCountPerValue: 1,
  });

  return rows.sort(
    (left, right) =>
      left.threadId.localeCompare(right.threadId) ||
      left.sequence - right.sequence,
  );
}

export function listStoredClientTurnRequestRowsByKeys(
  db: DbQueryConnection,
  args: ListStoredClientTurnRequestRowsByKeysArgs,
): StoredEventRow[] {
  const requestType = "client/turn/requested" satisfies ThreadEventType;
  const keysByRequest = new Map<string, ThreadClientTurnRequestKey>();

  const bound = (key: ThreadClientTurnRequestKey) =>
    key.beforeSequence ?? Number.POSITIVE_INFINITY;

  for (const key of args.keys) {
    const id = `${key.threadId}\0${key.requestId}`;
    const existing = keysByRequest.get(id);

    if (existing === undefined || bound(existing) < bound(key))
      keysByRequest.set(id, key);
  }

  const rows: StoredEventRow[] = [];

  for (const key of keysByRequest.values()) {
    const hasBeforeSequence = key.beforeSequence !== null;

    const row = prepareCachedQueryVariant(
      db,
      `events.clientTurnRequest:${hasBeforeSequence}`,
      (connection) =>
        connection
          .select(storedEventRowSqlFields(null))
          .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
          .where(
            and(
              eq(events.threadId, placeholder("threadId")),
              eq(events.type, requestType),
              hasBeforeSequence
                ? lt(events.sequence, placeholder("beforeSequence"))
                : undefined,
              sql`json_extract(${events.data}, '$.requestId') = ${placeholder("requestId")}`,
            ),
          )
          .orderBy(desc(events.sequence))
          .limit(1)
          .prepare(),
    ).get({
      beforeSequence: key.beforeSequence,
      requestId: key.requestId,
      threadId: key.threadId,
    });

    if (row !== undefined) rows.push(row);
  }

  return rows.sort(
    (left, right) =>
      left.threadId.localeCompare(right.threadId) ||
      left.sequence - right.sequence,
  );
}

export function findStoredEventRow(
  db: DbQueryConnection,
  args: FindStoredEventRowArgs,
): StoredEventRow | null {
  return (
    db
      .select(storedEventRowFields)
      .from(events)
      .where(
        args.afterSequence !== undefined
          ? and(
              eq(events.threadId, args.threadId),
              eq(events.type, args.type),
              gt(events.sequence, args.afterSequence),
            )
          : and(eq(events.threadId, args.threadId), eq(events.type, args.type)),
      )
      .orderBy(events.sequence)
      .limit(1)
      .get() ?? null
  );
}

export function listStoredEventRowsByParentToolCallIds(
  db: DbConnection,
  args: ListStoredEventRowsByParentToolCallIdsArgs,
): StoredEventRow[] {
  const conditions = storedEventRowsByParentToolCallIdsConditions(args);

  if (conditions === null) {
    return [];
  }

  return db
    .select(
      storedEventRowSqlFields(
        args.maxInlineOutputChars,
        args.deferDiagnosticPayloads,
      ),
    )
    .from(
      sql`${events} INDEXED BY events_parent_tool_call_thread_parent_sequence_idx`,
    )
    .where(and(...conditions, isNotNull(events.parentToolCallId)))
    .orderBy(events.sequence)
    .all();
}

function storedEventRowsByParentToolCallIdsConditions(
  args: ListStoredEventRowsByParentToolCallIdsArgs,
): SQL[] | null {
  const parentToolCallIds = [...new Set(args.parentToolCallIds)].filter(
    (parentToolCallId) => parentToolCallId.length > 0,
  );

  if (parentToolCallIds.length === 0) {
    return null;
  }

  const conditions: SQL[] = [
    eq(events.threadId, args.threadId),
    excludeStoredEventSequences(args.excludedSequences),
    isNotSupersededBackgroundTaskProgressBefore(args.beforeSequence),
    inArray(events.parentToolCallId, parentToolCallIds),
  ];

  if (args.excludeDiagnosticEvents) conditions.push(isNotDiagnosticEvent);

  if (args.excludedTypes && args.excludedTypes.length > 0) {
    conditions.push(notInArray(events.type, [...args.excludedTypes]));
  }

  if (args.sequenceStart !== undefined) {
    conditions.push(gte(events.sequence, args.sequenceStart));
  }

  if (args.beforeSequence !== undefined) {
    conditions.push(lt(events.sequence, args.beforeSequence));
  }

  return conditions;
}

export function listStoredDelegatingItemRowsByItemIds(
  db: DbConnection,
  args: ListStoredToolCallRowsByItemIdsArgs,
): StoredEventRow[] {
  const itemIds = [...new Set(args.itemIds)].filter(
    (itemId) => itemId.length > 0,
  );

  if (itemIds.length === 0) {
    return [];
  }

  return db
    .select(storedEventRowSqlFields(args.maxInlineOutputChars))
    .from(sql`${events} INDEXED BY events_delegating_item_lookup_idx`)
    .where(
      and(
        eq(events.threadId, args.threadId),
        inArray(events.itemId, itemIds),
        sql`${events.itemKind} IN ('toolCall', 'delegation')`,
        inArray(events.type, ["item/started", "item/completed"]),
      ),
    )
    .orderBy(events.sequence)
    .all();
}

const prepareTimelineCursorSequence = (db: DbQueryConnection) =>
  db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        eq(events.sequence, placeholder("sequence")),
      ),
    )
    .limit(1)
    .prepare();

export function isTimelineCursorSequencePresent(
  db: DbQueryConnection,
  args: TimelineCursorSequenceLookupArgs,
): boolean {
  const row = prepareCachedQuery(db, prepareTimelineCursorSequence).get({
    sequence: args.sequence,
    threadId: args.threadId,
  });

  return row !== undefined;
}

export interface ScopedItemRef {
  itemId: string;
  scopeKind: ThreadEventScopeKind;
  turnId: string | null;
}

export function scopedItemRefKey(ref: ScopedItemRef): string {
  return `${ref.scopeKind}\u0000${ref.turnId ?? ""}\u0000${ref.itemId}`;
}

function dedupeScopedItemRefs(
  items: readonly ScopedItemRef[],
): ScopedItemRef[] {
  const byKey = new Map<string, ScopedItemRef>();

  for (const item of items) {
    if (item.itemId.length === 0) {
      continue;
    }

    byKey.set(scopedItemRefKey(item), item);
  }

  return [...byKey.values()];
}

function scopedItemRefsPredicate(
  items: readonly ScopedItemRef[],
  sharedPredicates: readonly SQL[] = [],
): SQL | undefined {
  const itemIds = [...new Set(items.map((item) => item.itemId))];

  const scopeGroups = new Map<
    string,
    {
      itemIds: Set<string>;
      scopeKind: ThreadEventScopeKind;
      turnId: string | null;
    }
  >();

  for (const item of items) {
    const scopeKey = `${item.scopeKind}\u0000${item.turnId ?? ""}`;
    const existing = scopeGroups.get(scopeKey);

    if (existing) {
      existing.itemIds.add(item.itemId);
      continue;
    }

    scopeGroups.set(scopeKey, {
      itemIds: new Set([item.itemId]),
      scopeKind: item.scopeKind,
      turnId: item.turnId,
    });
  }

  const scopePredicates = [...scopeGroups.values()].map((group) =>
    and(
      ...sharedPredicates,
      inArray(events.itemId, [...group.itemIds]),
      eq(events.scopeKind, group.scopeKind),
      group.turnId === null
        ? isNull(events.turnId)
        : eq(events.turnId, group.turnId),
    ),
  );

  return and(inArray(events.itemId, itemIds), or(...scopePredicates));
}

export interface ItemEventSpanRow {
  itemId: string;
  maxSequence: number;
  minSequence: number;
  scopeKind: ThreadEventScopeKind;
  turnId: string | null;
}

export function hasOtherStoredTimelineItemsInRange(
  db: DbConnection,
  args: {
    beforeSequence: number;
    item: ScopedItemRef;
    sequenceStart: number;
    threadId: string;
  },
): boolean {
  return (
    db
      .select({ sequence: sql<number>`${events.sequence}` })
      .from(sql`${events} INDEXED BY events_thread_sequence_idx`)
      .where(
        and(
          eq(events.threadId, args.threadId),
          gte(events.sequence, args.sequenceStart),
          lt(events.sequence, args.beforeSequence),
          isNotNull(events.itemId),
          sql`(${events.scopeKind} IS NOT ${args.item.scopeKind}
        OR ${events.turnId} IS NOT ${args.item.turnId}
        OR ${events.itemId} IS NOT ${args.item.itemId})`,
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

export interface ListItemEventSpansByItemsArgs {
  items: readonly ScopedItemRef[];
  threadId: string;
  atOrBeforeSequence?: number;
}

export function listItemEventSpansByItems(
  db: DbConnection,
  args: ListItemEventSpansByItemsArgs,
): ItemEventSpanRow[] {
  const items = dedupeScopedItemRefs(args.items);

  if (items.length === 0) {
    return [];
  }

  return db
    .select({
      itemId: sql<string>`${events.itemId}`,
      maxSequence: sql<number>`MAX(${events.sequence})`,
      minSequence: sql<number>`MIN(${events.sequence})`,
      scopeKind: events.scopeKind,
      turnId: events.turnId,
    })
    .from(events)
    .where(
      scopedItemRefsPredicate(items, [
        eq(events.threadId, args.threadId),
        inArray(events.type, ITEM_EVENT_TYPES),
        ...(args.atOrBeforeSequence === undefined
          ? []
          : [lte(events.sequence, args.atOrBeforeSequence)]),
      ]),
    )
    .groupBy(events.scopeKind, events.turnId, events.itemId)
    .all();
}

export interface FindStoredItemTurnIdInRangeArgs {
  itemId: string;
  sequenceEnd: number;
  sequenceStart: number;
  threadId: string;
}

export function findStoredItemTurnIdInRange(
  db: DbQueryConnection,
  args: FindStoredItemTurnIdInRangeArgs,
): string | null {
  const [row] = db.all<{ turnId: string | null }>(sql`
    SELECT lifecycle.turn_id AS turnId
    FROM ${events} AS lifecycle
      INDEXED BY events_item_lifecycle_thread_item_sequence_idx
    WHERE lifecycle.thread_id = ${args.threadId}
      AND lifecycle.item_id = ${args.itemId}
      AND lifecycle.type IN (
        'item/started',
        'item/completed',
        'item/backgroundTask/completed'
      )
      AND lifecycle.sequence >= ${args.sequenceStart}
      AND lifecycle.sequence <= ${args.sequenceEnd}
    ORDER BY lifecycle.sequence
    LIMIT 1
  `);

  return row?.turnId ?? null;
}

export interface GetStoredItemTreeSequenceRangeArgs {
  itemId: string;
  threadId: string;
  turnId: string;
}

const itemEventTypesSql = sql.join(
  ITEM_EVENT_TYPES.map((type) => sql`${type}`),
  sql`, `,
);

export function getStoredItemTreeSequenceRange(
  db: DbQueryConnection,
  args: GetStoredItemTreeSequenceRangeArgs,
): {
  first: number;
  last: number;
  startedKind: ThreadEventItemType | null;
  hasDescendants: boolean;
  settled: boolean;
} | null {
  const ownEvents = sql`
    FROM ${events} AS item_event
      INDEXED BY events_thread_turn_type_item_sequence_idx
    WHERE item_event.thread_id = ${args.threadId}
      AND item_event.turn_id = ${args.turnId}
      AND item_event.type IN (${itemEventTypesSql})
      AND item_event.item_id = ${args.itemId}
  `;

  const [range] = db.all<{
    descendantLast: number | null;
    first: number | null;
    last: number | null;
    startedKind: ThreadEventItemType | null;
    settled: number;
  }>(sql`
    WITH RECURSIVE own_bounds AS (
      SELECT
        MIN(item_event.sequence) AS first,
        MAX(item_event.sequence) AS last,
        MAX(CASE WHEN item_event.type = 'item/started' THEN item_event.item_kind END) AS startedKind,
        COALESCE(MAX(item_event.type IN ('item/completed', 'item/backgroundTask/completed')), 0) AS settled
      ${ownEvents}
    ),
    descendant(item_id, turn_id) AS (
      SELECT child.item_id, child.turn_id
      FROM ${events} AS child
        INDEXED BY events_parent_tool_call_thread_parent_sequence_idx
      WHERE child.thread_id = ${args.threadId}
        AND child.parent_tool_call_id = ${args.itemId}
        AND child.item_id IS NOT NULL
      UNION
      SELECT child.item_id, child.turn_id
      FROM descendant
      CROSS JOIN ${events} AS child
        INDEXED BY events_parent_tool_call_thread_parent_sequence_idx
      WHERE child.thread_id = ${args.threadId}
        AND child.parent_tool_call_id = descendant.item_id
        AND child.item_id IS NOT NULL
    ),
    delegating_item(item_id) AS (
      SELECT ${args.itemId}
      UNION
      SELECT item_id FROM descendant
    ),
    delegated_turn(turn_id) AS (
      SELECT DISTINCT started.turn_id
      FROM delegating_item
      CROSS JOIN ${events} AS started
        INDEXED BY events_parent_tool_call_thread_parent_sequence_idx
      WHERE started.thread_id = ${args.threadId}
        AND started.parent_tool_call_id = delegating_item.item_id
        AND started.type = 'turn/started'
        AND started.turn_id IS NOT NULL
    ),
    tree_event(sequence) AS (
      SELECT lifecycle.sequence
      FROM descendant
      CROSS JOIN ${events} AS lifecycle
        INDEXED BY events_item_lifecycle_thread_item_sequence_idx
      WHERE lifecycle.thread_id = ${args.threadId}
        AND lifecycle.item_id = descendant.item_id
        AND lifecycle.turn_id IS descendant.turn_id
        AND lifecycle.type IN (
          'item/started',
          'item/completed',
          'item/backgroundTask/completed'
        )
      UNION ALL
      SELECT turn_event.sequence
      FROM delegated_turn
      CROSS JOIN ${events} AS turn_event
        INDEXED BY events_thread_turn_type_item_sequence_idx
      WHERE turn_event.thread_id = ${args.threadId}
        AND turn_event.turn_id = delegated_turn.turn_id
    )
    SELECT own_bounds.*, (SELECT MAX(sequence) FROM tree_event) AS descendantLast
    FROM own_bounds
  `);

  if (range === undefined || range.first === null || range.last === null) {
    return null;
  }

  return {
    first: range.first,
    last: Math.max(range.last, range.descendantLast ?? range.last),
    hasDescendants: range.descendantLast !== null,
    startedKind: range.startedKind,
    settled: range.settled === 1,
  };
}

export interface ListStoredItemLifecycleRowsByItemsArgs {
  items: readonly ScopedItemRef[];
  maxInlineOutputChars: InlineOutputCharLimit;
  threadId: string;
}

export function listStoredItemLifecycleRowsByItems(
  db: DbConnection,
  args: ListStoredItemLifecycleRowsByItemsArgs,
): StoredEventRow[] {
  const items = dedupeScopedItemRefs(args.items);

  if (items.length === 0) {
    return [];
  }

  return db
    .select(storedEventRowSqlFields(args.maxInlineOutputChars))
    .from(
      sql`${events} INDEXED BY events_item_lifecycle_thread_item_sequence_idx`,
    )
    .where(
      and(
        eq(events.threadId, args.threadId),
        scopedItemRefsPredicate(items),
        sql`${events.type} IN ('item/started', 'item/completed', 'item/backgroundTask/completed')`,
        inArray(events.type, ["item/started", "item/completed"]),
      ),
    )
    .orderBy(events.sequence)
    .all();
}

export interface ListStoredBufferedTextDeltaRowsByItemsArgs {
  beforeSequence: number;
  items: readonly ScopedItemRef[];
  threadId: string;
}

export function listStoredBufferedTextDeltaRowsByItems(
  db: DbConnection,
  args: ListStoredBufferedTextDeltaRowsByItemsArgs,
): StoredEventRow[] {
  const items = dedupeScopedItemRefs(args.items);

  if (items.length === 0) {
    return [];
  }

  return db
    .select(storedEventRowSqlFields(null))
    .from(sql`${events} INDEXED BY events_thread_turn_type_item_sequence_idx`)
    .where(
      scopedItemRefsPredicate(items, [
        eq(events.threadId, args.threadId),
        inArray(events.type, [
          "item/agentMessage/delta",
          "item/plan/delta",
          "item/reasoning/summaryTextDelta",
          "item/reasoning/textDelta",
        ]),
        lt(events.sequence, args.beforeSequence),
      ]),
    )
    .orderBy(events.sequence)
    .all();
}

export function listStoredClientTurnRequestIdsInRange(
  db: DbConnection,
  args: ListStoredClientTurnRequestIdsInRangeArgs,
): ClientTurnRequestId[] {
  const rows = db
    .select({
      requestId: sql<
        string | null
      >`json_extract(${events.data}, '$.requestId')`,
    })
    .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "client/turn/requested"),
        gte(events.sequence, args.seqStart),
        lte(events.sequence, args.seqEnd),
      ),
    )
    .orderBy(events.sequence)
    .all();

  return rows.map((row) => clientTurnRequestIdSchema.parse(row.requestId));
}

export function getStoredTurnRequestEventForTurn(
  db: DbQueryConnection,
  args: GetStoredTurnRequestEventForTurnArgs,
): StoredTurnRequestEventRow | null {
  const acceptedInput =
    db
      .select({
        clientRequestId: sql<
          string | null
        >`json_extract(${events.data}, '$.clientRequestId')`,
      })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.turnId, args.turnId),
          eq(events.type, "turn/input/accepted"),
        ),
      )
      .orderBy(desc(events.sequence))
      .limit(1)
      .get() ?? null;

  const requestIdResult = clientTurnRequestIdSchema.safeParse(
    acceptedInput?.clientRequestId,
  );

  if (!requestIdResult.success) {
    return null;
  }

  return (
    db
      .select({
        data: events.data,
        sequence: events.sequence,
        threadId: events.threadId,
        type: events.type,
      })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.type, "client/turn/requested"),
          sql`json_extract(${events.data}, '$.requestId') = ${requestIdResult.data}`,
        ),
      )
      .limit(1)
      .get() ?? null
  );
}

export interface StoredThreadEventDataRow {
  data: string;
  sequence: number;
  turnId: string | null;
  type: ThreadEventType;
}

export function getLatestStoredThreadEventOfTypes(
  db: DbQueryConnection,
  args: {
    threadId: string;
    types: readonly ThreadEventType[];
    afterSequence: number;
    systemErrorRequest?: {
      requestId: ClientTurnRequestId;
      targetTurnId: string | null;
      legacyCodes: readonly string[];
    };
  },
): StoredThreadEventDataRow | null {
  if (args.types.length === 0) {
    return null;
  }

  const errorRequest = args.systemErrorRequest;

  const requestId = sql<
    string | null
  >`json_extract(${events.data}, '$.requestId')`;

  const requestMatch =
    errorRequest === undefined
      ? undefined
      : eq(requestId, errorRequest.requestId);

  return (
    db
      .select({
        data: sql<string>`${events.data}`,
        sequence: sql<number>`${events.sequence}`,
        turnId: sql<string | null>`${events.turnId}`,
        type: sql<ThreadEventType>`${events.type}`,
      })
      .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
      .where(
        and(
          eq(events.threadId, args.threadId),
          inArray(events.type, [...args.types]),
          gt(events.sequence, args.afterSequence),
          errorRequest === undefined
            ? undefined
            : or(
                requestMatch,
                and(
                  isNull(requestId),
                  inArray(
                    sql<string>`json_extract(${events.data}, '$.code')`,
                    errorRequest.legacyCodes,
                  ),
                  or(
                    eq(events.scopeKind, "thread"),
                    errorRequest.targetTurnId === null
                      ? undefined
                      : eq(events.turnId, errorRequest.targetTurnId),
                    sql`EXISTS (
                      SELECT 1 FROM events AS accepted
                      WHERE accepted.thread_id = ${events.threadId}
                        AND accepted.turn_id = ${events.turnId}
                        AND accepted.type = 'turn/input/accepted'
                        AND accepted.sequence > ${args.afterSequence}
                        AND json_extract(accepted.data, '$.clientRequestId') = ${errorRequest.requestId}
                    )`,
                  ),
                ),
              ),
        ),
      )
      .orderBy(
        ...(requestMatch === undefined ? [] : [desc(requestMatch)]),
        desc(events.sequence),
      )
      .limit(1)
      .get() ?? null
  );
}

export function getLatestStoredRateLimitsEvent(
  db: DbQueryConnection,
  args: { threadId: string },
): StoredThreadEventDataRow | null {
  return (
    db
      .select({
        data: events.data,
        sequence: events.sequence,
        turnId: events.turnId,
        type: events.type,
      })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.type, "provider/rateLimits/updated"),
        ),
      )
      .orderBy(desc(events.sequence))
      .limit(1)
      .get() ?? null
  );
}

function listStoredTurnClientRequestRows(
  db: DbQueryConnection,
  args: {
    afterSequence: number;
    beforeSequence?: number;
    clientRequestIds: readonly ClientTurnRequestId[];
    jsonPath: string;
    threadId: string;
    type: "turn/input/accepted" | "client/turn/rejected";
  },
): StoredEventRow[] {
  if (args.clientRequestIds.length === 0) {
    return [];
  }

  const clientRequestIdConditions = args.clientRequestIds.map(
    (clientRequestId) =>
      sql`json_extract(${events.data}, ${sql.raw(`'${args.jsonPath}'`)}) = ${clientRequestId}`,
  );

  return db
    .select(storedEventRowSqlFields(null))
    .from(sql`${events} INDEXED BY events_thread_turn_type_item_sequence_idx`)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, args.type),
        gt(events.sequence, args.afterSequence),
        args.beforeSequence === undefined
          ? undefined
          : lt(events.sequence, args.beforeSequence),
        or(...clientRequestIdConditions),
      ),
    )
    .orderBy(events.sequence)
    .all();
}

export function listStoredTurnInputAcceptedRowsByClientRequestIds(
  db: DbQueryConnection,
  args: ListStoredTurnInputAcceptedRowsByClientRequestIdsArgs,
): StoredEventRow[] {
  return listStoredTurnClientRequestRows(db, {
    ...args,
    jsonPath: "$.clientRequestId",
    type: "turn/input/accepted",
  });
}

export function listStoredTurnRejectedRowsByClientRequestIds(
  db: DbQueryConnection,
  args: ListStoredTurnRejectedRowsByClientRequestIdsArgs,
): StoredEventRow[] {
  return listStoredTurnClientRequestRows(db, {
    ...args,
    jsonPath: "$.requestId",
    type: "client/turn/rejected",
  });
}

export function getLatestThreadInterruptedReason(
  db: DbQueryConnection,
  args: GetLatestThreadInterruptedReasonArgs,
): SystemThreadInterruptedReason | null {
  const row = db
    .select({
      reason: sql<string>`json_extract(${events.data}, '$.reason')`,
    })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "system/thread/interrupted"),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .get();

  if (!row) {
    return null;
  }

  return systemThreadInterruptedReasonSchema.parse(row.reason);
}

function listStoredTurnRowsByTurnIds(
  db: DbConnection,
  args: {
    sequenceCutoff?: number;
    threadId: string;
    turnIds: readonly string[];
    type: "turn/started" | "turn/completed";
  },
): StoredEventRow[] {
  if (args.turnIds.length === 0) {
    return [];
  }

  return db
    .select(storedEventRowSqlFields(null))
    .from(sql`${events} INDEXED BY events_thread_turn_type_item_sequence_idx`)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, args.type),
        inArray(events.turnId, [...args.turnIds]),
        args.sequenceCutoff === undefined
          ? undefined
          : lte(events.sequence, args.sequenceCutoff),
      ),
    )
    .orderBy(events.sequence)
    .all();
}

export function listStoredTurnStartedRowsByTurnIdsUpToSequence(
  db: DbConnection,
  args: ListStoredTurnStartedRowsByTurnIdsUpToSequenceArgs,
): StoredEventRow[] {
  return listStoredTurnRowsByTurnIds(db, { ...args, type: "turn/started" });
}

export function listStoredTurnCompletedRowsByTurnIds(
  db: DbConnection,
  args: ListStoredTurnCompletedRowsByTurnIdsArgs,
): StoredEventRow[] {
  return listStoredTurnRowsByTurnIds(db, { ...args, type: "turn/completed" });
}

export interface ListLatestBackgroundTaskStateRowsByItemIdsArgs {
  beforeSequence?: number;
  itemIds: readonly string[];
  threadId: string;
}

export interface ListLatestOpenBackgroundTaskStateRowsForThreadArgs {
  beforeSequence?: number;
  threadId: string;
}

export interface ListTodoSnapshotEventRowsForThreadArgs {
  beforeSequence?: number;
  threadId: string;
}

export function listTodoSnapshotEventRowsForThread(
  db: DbQueryConnection,
  args: ListTodoSnapshotEventRowsForThreadArgs,
): StoredEventRow[] {
  const hasBeforeSequence = args.beforeSequence !== undefined;

  const row = prepareCachedQueryVariant(
    db,
    `events.todoSnapshot:${hasBeforeSequence}`,
    (connection) =>
      connection
        .select(storedEventRowFields)
        .from(events)
        .where(
          and(
            eq(events.threadId, placeholder("threadId")),
            hasBeforeSequence
              ? lt(events.sequence, placeholder("beforeSequence"))
              : undefined,
            sql`((${events.itemKind} = 'planSteps' AND ${events.type} = 'item/completed') OR ${events.type} = 'turn/plan/updated')`,
          ),
        )
        .orderBy(desc(events.sequence))
        .limit(1)
        .prepare(),
  ).get({
    beforeSequence: args.beforeSequence,
    threadId: args.threadId,
  });

  return row ? [row] : [];
}

export interface ListActiveBackgroundTaskCountsByThreadIdsArgs {
  threadIds: readonly string[];
}

export interface ActiveBackgroundTaskCountRow {
  activeBackgroundAgentCount: number;
  activeBackgroundCommandCount: number;
  activeSubagentCount: number;
  activeWorkflowCount: number;
  threadId: string;
}

export function listLatestBackgroundTaskStateRowsByItemIds(
  db: DbConnection,
  args: ListLatestBackgroundTaskStateRowsByItemIdsArgs,
): StoredEventRow[] {
  if (args.itemIds.length === 0) {
    return [];
  }

  const itemIds = sql.join(
    [...args.itemIds].map((itemId) => sql`${itemId}`),
    sql`, `,
  );

  const beforeSequence =
    args.beforeSequence === undefined
      ? sql``
      : sql`AND sequence < ${args.beforeSequence}`;

  return db
    .select(storedEventRowFields)
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        sql`${events.sequence} IN (
          SELECT MAX(state.sequence)
          FROM (
            SELECT item_id, sequence
            FROM ${events} INDEXED BY events_background_task_thread_type_item_sequence_idx
            WHERE thread_id = ${args.threadId}
              AND item_kind = 'backgroundTask'
              AND type IN ('item/backgroundTask/progress', 'item/backgroundTask/completed')
              AND item_id IN (${itemIds})
              ${beforeSequence}
            UNION ALL
            SELECT item_id, sequence
            FROM ${events} INDEXED BY events_delegating_item_lookup_idx
            WHERE thread_id = ${args.threadId}
              AND item_kind IN ('toolCall', 'delegation')
              AND item_kind = 'delegation'
              AND type IN ('item/delegation/progress', 'item/delegation/completed')
              AND item_id IN (${itemIds})
              ${beforeSequence}
          ) AS state
          GROUP BY state.item_id
        )`,
      ),
    )
    .orderBy(events.sequence)
    .all();
}

export function listLatestOpenBackgroundTaskStateRowsForThread(
  db: DbConnection,
  args: ListLatestOpenBackgroundTaskStateRowsForThreadArgs,
): StoredEventRow[] {
  const startedType = "item/started" satisfies ThreadEventType;
  const progressType = "item/backgroundTask/progress" satisfies ThreadEventType;

  const completedType =
    "item/backgroundTask/completed" satisfies ThreadEventType;

  const latest = alias(events, "latest_open_background_task_state");

  const latestSequences = db
    .select({ sequence: max(latest.sequence) })
    .from(latest)
    .where(
      and(
        eq(latest.threadId, args.threadId),
        args.beforeSequence === undefined
          ? undefined
          : lt(latest.sequence, args.beforeSequence),
        eq(latest.itemKind, "backgroundTask"),
        inArray(latest.type, [startedType, progressType, completedType]),
        isNotNull(latest.itemId),
      ),
    )
    .groupBy(latest.itemId);

  const rows = db
    .select(storedEventRowFields)
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        inArray(events.sequence, latestSequences),
        inArray(events.type, [startedType, progressType]),
        sql`json_extract(${events.data}, '$.item.status') = 'pending'`,
      ),
    )
    .all();

  return rows.sort((left, right) => left.sequence - right.sequence);
}

type ActiveBackgroundTaskKind =
  | "activeWorkflowCount"
  | "activeBackgroundAgentCount"
  | "activeBackgroundCommandCount";

const ACTIVE_BACKGROUND_TASK_KIND_BY_TASK_TYPE: ReadonlyMap<
  string,
  ActiveBackgroundTaskKind
> = new Map([
  [LOCAL_WORKFLOW_TASK_TYPE, "activeWorkflowCount"],
  [LOCAL_AGENT_TASK_TYPE, "activeBackgroundAgentCount"],
  [LOCAL_SUBAGENT_TASK_TYPE, "activeBackgroundAgentCount"],
  [LOCAL_BASH_TASK_TYPE, "activeBackgroundCommandCount"],
]);

interface ThreadEventStamp {
  rewriteEpoch: string;
  highWaterSequence: number;
}

type ActiveBackgroundTask =
  | { kind: "activeWorkflowCount"; runningAgentCount: number }
  | { kind: "activeBackgroundAgentCount"; spawningCallId: string }
  | { kind: "activeBackgroundCommandCount" };

interface BackgroundTaskItemState {
  itemId: string;
  parentToolCallId: string | null;
  runningWorkflowAgentCount: number;
  taskType: string | null;
}

interface ActiveBackgroundTaskMemo extends ThreadEventStamp {
  activeSubagentCount: number;
  activeTaskByItemId: Map<string, ActiveBackgroundTask>;
}

const activeBackgroundTaskMemos = new WeakMap<
  DbQueryConnection,
  Map<string, ActiveBackgroundTaskMemo>
>();

const prepareThreadEventStamps = (db: DbQueryConnection) =>
  db
    .select({
      threadId: threadHistoryEpochs.threadId,
      rewriteEpoch: threadHistoryEpochs.rewriteEpoch,
      highWaterSequence: threadHistoryEpochs.highWaterSequence,
    })
    .from(threadHistoryEpochs)
    .where(
      sql`${threadHistoryEpochs.threadId} IN (SELECT value FROM json_each(${placeholder("threadIds")}))`,
    )
    .prepare();

function readThreadEventStamps(
  db: DbQueryConnection,
  threadIds: ReadonlySet<string>,
): Map<string, ThreadEventStamp> {
  const rows = prepareCachedQuery(db, prepareThreadEventStamps).all({
    threadIds: JSON.stringify([...threadIds]),
  });

  return new Map(rows.map(({ threadId, ...stamp }) => [threadId, stamp]));
}

const BACKGROUND_TASK_EVENT_PREDICATE = sql.raw(
  `item_kind = '${"backgroundTask" satisfies ThreadEventItemType}' AND item_id IS NOT NULL AND type IN ('${"item/started" satisfies ThreadEventType}', '${"item/backgroundTask/progress" satisfies ThreadEventType}', '${"item/backgroundTask/completed" satisfies ThreadEventType}')`,
);

function latestBackgroundTaskSequence(type: ThreadEventType): SQL {
  return sql`(SELECT MAX(sequence) FROM events INDEXED BY events_background_task_thread_type_item_sequence_idx
    WHERE thread_id = ${placeholder("threadId")} AND type = ${type} AND item_id = touched.item_id
      AND item_kind = 'backgroundTask')`;
}

function prepareBackgroundTaskItemStates(db: DbQueryConnection, touched: SQL) {
  return db
    .select({
      itemId: sql<string>`state.item_id`,
      parentToolCallId: sql<string | null>`active_event.parent_tool_call_id`,
      runningWorkflowAgentCount: sql<number>`(
        SELECT COUNT(*) FROM json_each(active_event.data, '$.item.workflow.agents') AS agent
        WHERE json_extract(agent.value, '$.state') = 'running'
      )`,
      taskType: sql<string | null>`CASE
        WHEN (state.completed_sequence IS NULL OR state.completed_sequence < active_event.sequence)
          AND json_extract(active_event.data, '$.item.status') = 'pending'
          AND COALESCE(json_extract(active_event.data, '$.item.skipTranscript'), 0) = 0
        THEN json_extract(active_event.data, '$.item.taskType')
      END`,
    })
    .from(
      sql`(
        SELECT
          touched.item_id AS item_id,
          ${latestBackgroundTaskSequence("item/started")} AS started_sequence,
          ${latestBackgroundTaskSequence("item/backgroundTask/progress")} AS progress_sequence,
          ${latestBackgroundTaskSequence("item/backgroundTask/completed")} AS completed_sequence
        FROM (${touched}) touched
      ) state
      LEFT JOIN events active_event
        ON active_event.thread_id = ${placeholder("threadId")}
        AND active_event.sequence = COALESCE(
          MAX(state.started_sequence, state.progress_sequence),
          state.started_sequence,
          state.progress_sequence
        )`,
    )
    .prepare();
}

const prepareAllBackgroundTaskItemStates = (db: DbQueryConnection) =>
  prepareBackgroundTaskItemStates(
    db,
    sql`SELECT DISTINCT item_id FROM events INDEXED BY events_background_task_thread_type_item_sequence_idx
      WHERE thread_id = ${placeholder("threadId")} AND ${BACKGROUND_TASK_EVENT_PREDICATE}`,
  );

const prepareBackgroundTaskItemStatesAfterSequence = (db: DbQueryConnection) =>
  prepareBackgroundTaskItemStates(
    db,
    sql`SELECT DISTINCT item_id FROM events INDEXED BY events_thread_sequence_idx
      WHERE thread_id = ${placeholder("threadId")} AND sequence > ${placeholder("afterSequence")}
        AND ${BACKGROUND_TASK_EVENT_PREDICATE}`,
  );

const preparePendingLatestRootTurnDelegationIds = (db: DbQueryConnection) =>
  db
    .select({ itemId: sql<string>`started.item_id` })
    .from(
      sql`(
        SELECT sequence, turn_id FROM events INDEXED BY events_thread_type_sequence_idx
        WHERE thread_id = ${placeholder("threadId")}
          AND type = ${"turn/started" satisfies ThreadEventType}
          AND parent_tool_call_id IS NULL
        ORDER BY sequence DESC
        LIMIT 1
      ) root_turn
      JOIN events AS started INDEXED BY events_thread_type_item_kind_sequence_idx
        ON started.thread_id = ${placeholder("threadId")}
        AND started.type = ${"item/started" satisfies ThreadEventType}
        AND started.item_kind = ${"delegation" satisfies ThreadEventItemType}
        AND started.sequence > root_turn.sequence`,
    )
    .where(
      sql`NOT EXISTS (
        SELECT 1 FROM events INDEXED BY events_thread_turn_type_item_sequence_idx
        WHERE thread_id = ${placeholder("threadId")}
          AND turn_id = root_turn.turn_id
          AND type = ${"turn/completed" satisfies ThreadEventType}
      ) AND NOT EXISTS (
        SELECT 1 FROM events INDEXED BY events_delegating_item_lookup_idx
        WHERE thread_id = ${placeholder("threadId")}
          AND item_id = started.item_id
          AND item_kind IN ('toolCall', 'delegation')
          AND item_kind = 'delegation'
          AND type IN ('item/completed', 'item/delegation/completed')
      )`,
    )
    .prepare();

function toActiveBackgroundTask(
  state: BackgroundTaskItemState,
): ActiveBackgroundTask | undefined {
  const kind =
    state.taskType === null
      ? undefined
      : ACTIVE_BACKGROUND_TASK_KIND_BY_TASK_TYPE.get(state.taskType);

  switch (kind) {
    case undefined:
      return undefined;
    case "activeWorkflowCount":
      return { kind, runningAgentCount: state.runningWorkflowAgentCount };
    case "activeBackgroundAgentCount":
      return {
        kind,
        spawningCallId: state.parentToolCallId ?? state.itemId,
      };
    case "activeBackgroundCommandCount":
      return { kind };
  }
}

function countActiveSubagents(
  pendingDelegationIds: readonly string[],
  tasks: Iterable<ActiveBackgroundTask>,
): number {
  const spawningCallIds = new Set(pendingDelegationIds);
  let runningWorkflowAgentCount = 0;

  for (const task of tasks) {
    if (task.kind === "activeBackgroundAgentCount")
      spawningCallIds.add(task.spawningCallId);
    else if (task.kind === "activeWorkflowCount")
      runningWorkflowAgentCount += task.runningAgentCount;
  }

  return spawningCallIds.size + runningWorkflowAgentCount;
}

function refreshActiveBackgroundTaskMemo(
  db: DbQueryConnection,
  threadId: string,
  stamp: ThreadEventStamp,
  memo: ActiveBackgroundTaskMemo | undefined,
): ActiveBackgroundTaskMemo {
  if (
    memo !== undefined &&
    memo.rewriteEpoch === stamp.rewriteEpoch &&
    memo.highWaterSequence === stamp.highWaterSequence
  )
    return memo;

  const appended =
    memo !== undefined &&
    memo.rewriteEpoch === stamp.rewriteEpoch &&
    memo.highWaterSequence < stamp.highWaterSequence;

  const activeTaskByItemId = appended
    ? memo.activeTaskByItemId
    : new Map<string, ActiveBackgroundTask>();

  const states: BackgroundTaskItemState[] = appended
    ? prepareCachedQuery(db, prepareBackgroundTaskItemStatesAfterSequence).all({
        threadId,
        afterSequence: memo.highWaterSequence,
      })
    : prepareCachedQuery(db, prepareAllBackgroundTaskItemStates).all({
        threadId,
      });

  for (const state of states) {
    const task = toActiveBackgroundTask(state);

    if (task === undefined) activeTaskByItemId.delete(state.itemId);
    else activeTaskByItemId.set(state.itemId, task);
  }

  const pendingDelegationIds = prepareCachedQuery(
    db,
    preparePendingLatestRootTurnDelegationIds,
  )
    .all({ threadId })
    .map((row) => row.itemId);

  return {
    ...stamp,
    activeSubagentCount: countActiveSubagents(
      pendingDelegationIds,
      activeTaskByItemId.values(),
    ),
    activeTaskByItemId,
  };
}

export function listActiveBackgroundTaskCountsByThreadIds(
  db: DbQueryConnection,
  args: ListActiveBackgroundTaskCountsByThreadIdsArgs,
): ActiveBackgroundTaskCountRow[] {
  let memos = activeBackgroundTaskMemos.get(db);

  if (memos === undefined) {
    memos = new Map();
    activeBackgroundTaskMemos.set(db, memos);
  }

  const threadIds = new Set(args.threadIds);
  const stamps = readThreadEventStamps(db, threadIds);
  const rows: ActiveBackgroundTaskCountRow[] = [];

  for (const threadId of threadIds) {
    const stamp = stamps.get(threadId);

    if (stamp === undefined) {
      memos.delete(threadId);
      continue;
    }

    const memo = refreshActiveBackgroundTaskMemo(
      db,
      threadId,
      stamp,
      memos.get(threadId),
    );

    memos.set(threadId, memo);

    if (memo.activeTaskByItemId.size === 0 && memo.activeSubagentCount === 0)
      continue;

    const row: ActiveBackgroundTaskCountRow = {
      threadId,
      activeWorkflowCount: 0,
      activeBackgroundAgentCount: 0,
      activeBackgroundCommandCount: 0,
      activeSubagentCount: memo.activeSubagentCount,
    };

    for (const task of memo.activeTaskByItemId.values()) row[task.kind] += 1;
    rows.push(row);
  }

  return rows.sort((left, right) =>
    left.threadId < right.threadId
      ? -1
      : left.threadId > right.threadId
        ? 1
        : 0,
  );
}

type StoredTurnKeyEventType = Extract<
  ThreadEventType,
  "turn/completed" | "turn/started"
>;

function listStoredTurnKeysOfTypeChunk(
  db: DbQueryConnection,
  keys: readonly ThreadTurnKey[],
  type: StoredTurnKeyEventType,
): ThreadTurnKey[] {
  const turnConditions = keys.map((key) =>
    and(eq(events.threadId, key.threadId), eq(events.turnId, key.turnId)),
  );

  const rows = db
    .select({ threadId: events.threadId, turnId: events.turnId })
    .from(events)
    .where(and(eq(events.type, type), or(...turnConditions)))
    .all();

  return rows.flatMap((row) =>
    row.turnId === null ? [] : [{ threadId: row.threadId, turnId: row.turnId }],
  );
}

function listStoredTurnKeysOfType(
  db: DbQueryConnection,
  keys: readonly ThreadTurnKey[],
  type: StoredTurnKeyEventType,
): ThreadTurnKey[] {
  if (keys.length === 0) {
    return [];
  }

  const uniqueKeys = listUniqueThreadTurnKeys(keys);
  const rows: ThreadTurnKey[] = [];

  for (
    let offset = 0;
    offset < uniqueKeys.length;
    offset += STORED_EVENT_SEQUENCE_LOOKUP_CHUNK_SIZE
  ) {
    rows.push(
      ...listStoredTurnKeysOfTypeChunk(
        db,
        uniqueKeys.slice(
          offset,
          offset + STORED_EVENT_SEQUENCE_LOOKUP_CHUNK_SIZE,
        ),
        type,
      ),
    );
  }

  return rows;
}

export function listStoredTurnStartedKeys(
  db: DbQueryConnection,
  args: ListStoredTurnKeysArgs,
): ThreadTurnKey[] {
  return listStoredTurnKeysOfType(db, args.keys, "turn/started");
}

export function listStoredTurnCompletedKeys(
  db: DbQueryConnection,
  args: ListStoredTurnKeysArgs,
): ThreadTurnKey[] {
  return listStoredTurnKeysOfType(db, args.keys, "turn/completed");
}

export function hasStoredSpawnAgentToolCall(
  db: DbQueryConnection,
  threadId: string,
): boolean {
  return (
    db
      .select({ found: sql<number>`1` })
      .from(sql`${events} INDEXED BY events_delegating_item_lookup_idx`)
      .where(
        and(
          eq(events.threadId, threadId),
          sql`${events.itemKind} IN ('toolCall', 'delegation')`,
          eq(events.itemKind, "toolCall"),
          sql`json_extract(${events.data}, '$.item.tool') = 'spawnAgent'`,
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

function hasStoredTurnEvent(
  db: DbQueryConnection,
  args: HasStoredTurnStartedArgs & { type: "turn/started" | "turn/completed" },
): boolean {
  const row = db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, args.type),
        eq(events.turnId, args.turnId),
      ),
    )
    .limit(1)
    .get();

  return row !== undefined;
}

export function hasStoredTurnStarted(
  db: DbQueryConnection,
  args: HasStoredTurnStartedArgs,
): boolean {
  return hasStoredTurnEvent(db, { ...args, type: "turn/started" });
}

export function hasStoredTurnCompleted(
  db: DbQueryConnection,
  args: HasStoredTurnStartedArgs,
): boolean {
  return hasStoredTurnEvent(db, { ...args, type: "turn/completed" });
}

export interface HasStoredTerminalClientTurnRequestEventArgs {
  requestId: ClientTurnRequestId;
  threadId: string;
}

export function hasStoredTerminalClientTurnRequestEvent(
  db: DbQueryConnection,
  args: HasStoredTerminalClientTurnRequestEventArgs,
): boolean {
  return (
    db
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          inArray(events.type, ["turn/input/accepted", "client/turn/rejected"]),
          or(
            and(
              eq(events.type, "turn/input/accepted"),
              sql`json_extract(${events.data}, '$.clientRequestId') = ${args.requestId}`,
            ),
            and(
              eq(events.type, "client/turn/rejected"),
              sql`json_extract(${events.data}, '$.requestId') = ${args.requestId}`,
            ),
          ),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

export function findLatestUnresolvedClientTurnRequestIdAfterSequence(
  db: DbQueryConnection,
  args: { afterSequence: number; threadId: string },
): ClientTurnRequestId | null {
  const row = db
    .select({
      requestId: sql<
        string | null
      >`json_extract(${events.data}, '$.requestId')`,
    })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "client/turn/requested"),
        gt(events.sequence, args.afterSequence),
        sql`NOT EXISTS (
          SELECT 1
          FROM events AS terminal
          WHERE terminal.thread_id = ${events.threadId}
            AND (
              (
                terminal.type = 'turn/input/accepted'
                AND json_extract(terminal.data, '$.clientRequestId') = json_extract(${events.data}, '$.requestId')
              )
              OR (
                terminal.type = 'client/turn/rejected'
                AND json_extract(terminal.data, '$.requestId') = json_extract(${events.data}, '$.requestId')
              )
            )
        )`,
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .get();

  return row ? clientTurnRequestIdSchema.parse(row.requestId) : null;
}

export function hasRootStoredTurnStarted(
  db: DbQueryConnection,
  args: HasStoredTurnStartedArgs,
): boolean {
  const row = db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "turn/started"),
        eq(events.turnId, args.turnId),
        isRootTurnStartedEventData,
      ),
    )
    .limit(1)
    .get();

  return row !== undefined;
}

export function findLastCompletedRootStoredTurn(
  db: DbQueryConnection,
  args: { threadId: string },
): CompletedRootStoredTurn | null {
  const completed = alias(events, "completed");

  const row = db
    .select({
      completedSequence: completed.sequence,
      startedSequence: sql<number>`${events.sequence}`,
      turnId: sql<string | null>`${events.turnId}`,
    })
    .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
    .innerJoin(
      completed,
      and(
        eq(completed.threadId, events.threadId),
        eq(completed.turnId, events.turnId),
        eq(completed.type, "turn/completed"),
      ),
    )
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "turn/started"),
        isRootTurnStartedEventData,
      ),
    )
    .orderBy(desc(events.sequence), desc(completed.sequence))
    .limit(1)
    .get();

  return row?.turnId
    ? {
        completedSequence: row.completedSequence,
        startedSequence: row.startedSequence,
        turnId: row.turnId,
      }
    : null;
}

export function findLastRootStoredTurnStarted(
  db: DbQueryConnection,
  args: FindLastRootStoredTurnStartedArgs,
): StoredTurnStartedKey | null {
  const row = db
    .select({ sequence: events.sequence, turnId: events.turnId })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "turn/started"),
        isRootTurnStartedEventData,
        args.atOrBeforeSequence === undefined
          ? undefined
          : lte(events.sequence, args.atOrBeforeSequence),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .get();

  return row?.turnId ? { sequence: row.sequence, turnId: row.turnId } : null;
}

const conversationOutlineLifecycleTypes = [
  "client/turn/requested",
  "client/turn/rejected",
  "turn/input/accepted",
  "turn/started",
  "turn/completed",
  "system/manager/user_message",
  "system/thread/interrupted",
  "system/error",
  "provider/error",
  "item/agentMessage/delta",
  "item/plan/delta",
] satisfies ThreadEventType[];

const conversationOutlineItemKinds = [
  "agentMessage",
  "plan",
] satisfies ThreadEventItemType[];

const conversationOutlineStructuralItemKinds = [
  "backgroundTask",
  "delegation",
  "toolCall",
] satisfies ThreadEventItemType[];

const conversationOutlineStructuralLifecycleTypes = [
  "item/started",
  "item/completed",
  "item/backgroundTask/progress",
  "item/backgroundTask/completed",
  "item/delegation/progress",
  "item/delegation/completed",
] satisfies ThreadEventType[];

function storedConversationOutlineLifecycleWhere(
  threadId: string | Placeholder,
  sequenceStart: number | Placeholder,
): SQL {
  return and(
    eq(events.threadId, threadId),
    gte(events.sequence, sequenceStart),
    inArray(events.type, conversationOutlineLifecycleTypes),
  )!;
}

function storedConversationOutlineCompletedWhere(
  threadId: string | Placeholder,
  sequenceStart: number | Placeholder,
): SQL {
  return and(
    eq(events.threadId, threadId),
    gte(events.sequence, sequenceStart),
    eq(events.type, "item/completed"),
    inArray(events.itemKind, conversationOutlineItemKinds),
  )!;
}

function storedConversationOutlineStructuralWhere(
  threadId: string | Placeholder,
  sequenceStart: number | Placeholder,
): SQL {
  return and(
    eq(events.threadId, threadId),
    gte(events.sequence, sequenceStart),
    inArray(events.type, conversationOutlineStructuralLifecycleTypes),
    inArray(events.itemKind, conversationOutlineStructuralItemKinds),
  )!;
}

function storedConversationOutlineStructuralEventRowFields() {
  return {
    ...storedEventRowFields,
    data: sql<string>`CASE ${events.itemKind}
      WHEN 'toolCall' THEN json_remove(
        ${events.data},
        '$.item.arguments',
        '$.item.result',
        '$.item.error',
        '$.item.durationMs',
        '$.item.truncation'
      )
      WHEN 'backgroundTask' THEN json_remove(
        ${events.data},
        '$.item.workflow',
        '$.item.usage',
        '$.item.summary',
        '$.item.error',
        '$.item.outputFile'
      )
      ELSE ${events.data}
    END`,
  };
}

export function listStoredConversationOutlineEventRows(
  db: DbQueryConnection,
  args: ListStoredConversationOutlineEventRowsArgs,
): StoredEventRow[] {
  return selectStoredConversationOutlineEventRows(db, args, false);
}

export function listStoredRootConversationOutlineEventRows(
  db: DbQueryConnection,
  args: ListStoredConversationOutlineEventRowsArgs,
): StoredEventRow[] {
  return selectStoredConversationOutlineEventRows(db, args, true);
}

export function getStoredConversationOutlineProjectionState(
  db: DbConnection,
  args: ListStoredConversationOutlineEventRowsArgs & {
    classificationSequenceStart: number;
    summaryCompactionDeltaThreshold: number;
  },
) {
  const crossTurnState = db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        gte(events.sequence, args.classificationSequenceStart),
        inArray(events.type, [
          "item/started",
          "item/completed",
          "item/backgroundTask/progress",
          "item/backgroundTask/completed",
          "item/delegation/progress",
          "item/delegation/completed",
        ]),
        inArray(events.itemKind, ["backgroundTask", "delegation"]),
      ),
    )
    .limit(1)
    .get();

  const acceptedNestedRoot = db
    .select({ found: sql<number>`1` })
    .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
    .where(
      and(
        eq(events.threadId, args.threadId),
        gte(events.sequence, args.classificationSequenceStart),
        inArray(events.type, ["turn/input/accepted", "turn/started"]),
        sql`EXISTS (
          SELECT 1 FROM events AS nested_start
            INDEXED BY events_thread_turn_type_item_sequence_idx
          WHERE nested_start.thread_id = ${events.threadId}
            AND nested_start.turn_id = ${events.turnId}
            AND nested_start.type = 'turn/started'
            AND nested_start.parent_tool_call_id IS NOT NULL
        ) AND EXISTS (
          SELECT 1 FROM events AS accepted_root
          WHERE accepted_root.thread_id = ${events.threadId}
            AND accepted_root.turn_id = ${events.turnId}
            AND accepted_root.type = 'turn/input/accepted'
            AND json_extract((
              SELECT root_request.data
              FROM events AS root_request
                INDEXED BY events_thread_type_sequence_idx
              WHERE root_request.thread_id = accepted_root.thread_id
                AND root_request.type = 'client/turn/requested'
                AND root_request.sequence < accepted_root.sequence
                AND json_extract(root_request.data, '$.requestId') = json_extract(accepted_root.data, '$.clientRequestId')
              ORDER BY root_request.sequence DESC
              LIMIT 1
            ), '$.target.kind') IN ('new-turn', 'thread-start')
        )`,
      ),
    )
    .limit(1)
    .get();

  const compactionDelta = db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        gte(events.sequence, args.sequenceStart),
        eq(events.type, "item/agentMessage/delta"),
      ),
    )
    .offset(args.summaryCompactionDeltaThreshold - 1)
    .limit(1)
    .get();

  return {
    includeNestedEvents:
      crossTurnState !== undefined || acceptedNestedRoot !== undefined,
    summaryCompactionEnabled: compactionDelta !== undefined,
  };
}

function prepareStoredConversationOutlineEventRows(
  db: DbQueryConnection,
  rootOnly: boolean,
  hasBeforeSequence: boolean,
) {
  const threadId = placeholder("threadId");
  const sequenceStart = placeholder("sequenceStart");

  const rootWhere = rootOnly
    ? and(
        isNull(events.parentToolCallId),
        sql`NOT EXISTS (
          SELECT 1 FROM events AS nested_turn_started
            INDEXED BY events_thread_turn_type_item_sequence_idx
          WHERE nested_turn_started.thread_id = ${events.threadId}
            AND nested_turn_started.turn_id = ${events.turnId}
            AND nested_turn_started.type = 'turn/started'
            AND nested_turn_started.parent_tool_call_id IS NOT NULL
        )`,
      )
    : undefined;

  const beforeCutoff = hasBeforeSequence
    ? lt(events.sequence, placeholder("beforeSequence"))
    : undefined;

  const outlineWhere = (where: SQL | undefined) =>
    and(rootWhere, beforeCutoff, where);

  const lifecycleRows = db
    .select(storedEventRowFields)
    .from(events)
    .where(
      outlineWhere(
        storedConversationOutlineLifecycleWhere(threadId, sequenceStart),
      ),
    );

  const completedConversationRows = db
    .select(storedEventRowFields)
    .from(events)
    .where(
      outlineWhere(
        storedConversationOutlineCompletedWhere(threadId, sequenceStart),
      ),
    );

  const structuralRows = db
    .select(storedConversationOutlineStructuralEventRowFields())
    .from(events)
    .where(
      outlineWhere(
        and(
          storedConversationOutlineStructuralWhere(threadId, sequenceStart),
          or(
            eq(events.itemKind, "delegation"),
            eq(events.type, "item/started"),
            sql`json_extract(${events.data}, '$.item.status') <> 'completed'`,
            sql`NOT EXISTS (
              SELECT 1
              FROM events AS earlier_structural_start
                INDEXED BY events_item_lifecycle_thread_item_sequence_idx
              WHERE earlier_structural_start.thread_id = ${events.threadId}
                AND earlier_structural_start.item_id = ${events.itemId}
                AND earlier_structural_start.type IN (
                  'item/started',
                  'item/completed',
                  'item/backgroundTask/completed'
                )
                AND earlier_structural_start.type = 'item/started'
                AND earlier_structural_start.item_kind = ${events.itemKind}
                AND earlier_structural_start.sequence < ${events.sequence}
            )`,
          ),
          isNotSupersededBackgroundTaskProgress,
        ),
      ),
    );

  return unionAll(
    lifecycleRows,
    completedConversationRows,
    structuralRows,
  ).prepare();
}

function selectStoredConversationOutlineEventRows(
  db: DbQueryConnection,
  args: ListStoredConversationOutlineEventRowsArgs,
  rootOnly: boolean,
): StoredEventRow[] {
  const hasBeforeSequence = args.beforeSequence !== undefined;

  const rows = prepareCachedQueryVariant(
    db,
    `events.conversationOutlineRows:${rootOnly}:${hasBeforeSequence}`,
    (connection) =>
      prepareStoredConversationOutlineEventRows(
        connection,
        rootOnly,
        hasBeforeSequence,
      ),
  ).all({
    beforeSequence: args.beforeSequence,
    sequenceStart: args.sequenceStart,
    threadId: args.threadId,
  });

  return rows.sort((left, right) => left.sequence - right.sequence);
}

export interface TimelineWindowHint {
  sequence: number;
}

export interface ListTimelineWindowHintsDescendingArgs {
  threadId: string;
  beforeSequence: number;
  limit: number;
  sequenceStart: number;
}

const visibleTimelineRequestInputSql = sql`EXISTS (
  SELECT 1
  FROM json_each(events.data, '$.input') AS input_part
  WHERE COALESCE(json_extract(input_part.value, '$.visibility'), '') <> 'agent-only'
    AND (
      (
        json_extract(input_part.value, '$.type') = 'text'
        AND COALESCE(json_extract(input_part.value, '$.text'), '') <> ''
      )
      OR json_extract(input_part.value, '$.type')
        IN ('image', 'localImage', 'localFile')
    )
)`;

export interface FindTimelineWindowBudgetFloorSequenceArgs {
  excludeDiagnosticEvents?: boolean;
  excludedTypes: readonly ThreadEventType[];
  eventBudget: number;
  sequenceStart: number;
  threadId: string;
  beforeSequence?: number;
}

export function findTimelineWindowBudgetFloorSequence(
  db: DbQueryConnection,
  args: FindTimelineWindowBudgetFloorSequenceArgs,
): number | undefined {
  const hasBeforeSequence = args.beforeSequence !== undefined;

  const row = prepareCachedQueryVariant(
    db,
    `events.budgetFloor:${hasBeforeSequence}:${args.excludeDiagnosticEvents === true}:${args.excludedTypes.join(",")}`,
    (connection) =>
      connection
        .select({ sequence: events.sequence })
        .from(events)
        .where(
          and(
            eq(events.threadId, placeholder("threadId")),
            gte(events.sequence, placeholder("sequenceStart")),
            isNotSupersededBackgroundTaskProgress,
            args.excludeDiagnosticEvents ? isNotDiagnosticEvent : undefined,
            args.excludedTypes.length > 0
              ? notInArray(events.type, [...args.excludedTypes])
              : undefined,
            hasBeforeSequence
              ? lt(events.sequence, placeholder("beforeSequence"))
              : undefined,
          ),
        )
        .orderBy(desc(events.sequence))
        .limit(1)
        .offset(placeholder("eventBudget"))
        .prepare(),
  ).get({
    beforeSequence: args.beforeSequence,
    eventBudget: args.eventBudget,
    sequenceStart: args.sequenceStart,
    threadId: args.threadId,
  });

  return row?.sequence;
}

export interface ThreadEventTypeWatermark {
  count: number;
  maxSequence: number | null;
}

export function getThreadEventTypeWatermark(
  db: DbConnection,
  args: { threadId: string; type: ThreadEventType },
): ThreadEventTypeWatermark {
  const row = db.get<ThreadEventTypeWatermark>(sql`
    SELECT count(*) AS count, max(sequence) AS maxSequence
    FROM events INDEXED BY events_thread_type_sequence_idx
    WHERE thread_id = ${args.threadId}
      AND type = ${args.type}
  `);

  return { count: row?.count ?? 0, maxSequence: row?.maxSequence ?? null };
}

export function getLatestThreadInterruptionSequence(
  db: DbConnection,
  args: { threadId: string; maxSeq: number },
): number | null {
  return (
    db.get<{ sequence: number }>(sql`
    SELECT sequence FROM events INDEXED BY events_thread_type_sequence_idx
    WHERE thread_id = ${args.threadId}
      AND type = 'system/thread/interrupted'
      AND sequence <= ${args.maxSeq}
    ORDER BY sequence DESC LIMIT 1
  `)?.sequence ?? null
  );
}

const prepareTimelineInterruptionRows = (db: DbQueryConnection) =>
  db
    .select(storedEventRowSqlFields(null))
    .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        eq(events.type, "system/thread/interrupted"),
        gte(events.sequence, placeholder("sequenceStart")),
        lte(events.sequence, placeholder("maxSeq")),
      ),
    )
    .orderBy(events.sequence)
    .prepare();

export function listTimelineInterruptionRows(
  db: DbQueryConnection,
  args: { threadId: string; sequenceStart: number; maxSeq: number },
): StoredEventRow[] {
  return prepareCachedQuery(db, prepareTimelineInterruptionRows).all({
    maxSeq: args.maxSeq,
    sequenceStart: args.sequenceStart,
    threadId: args.threadId,
  });
}

const TIMELINE_ORDERING_CONTEXT_EVENT_TYPES = [
  "client/turn/requested",
  "turn/input/accepted",
  "turn/started",
  "turn/completed",
] as const satisfies readonly ThreadEventType[];

export function listTimelineOrderingContext(
  db: DbConnection,
  args: { threadId: string; sequenceStart: number; maxSeq: number },
) {
  return db
    .select({
      sequence: sql<number>`${events.sequence}`,
      turnId: sql<string | null>`${events.turnId}`,
      type: sql<StoredEventRow["type"]>`${events.type}`,
      parentToolCallId: sql<string | null>`${events.parentToolCallId}`,
      requestId: sql<
        string | null
      >`json_extract(${events.data}, '$.requestId')`,
      clientRequestId: sql<
        string | null
      >`json_extract(${events.data}, '$.clientRequestId')`,
      expectedTurnId: sql<
        string | null
      >`json_extract(${events.data}, '$.target.expectedTurnId')`,
      hasVisibleUserInput: sql<number>`CASE
        WHEN ${events.type} = 'client/turn/requested'
          AND json_extract(${events.data}, '$.initiator') = 'user'
        THEN CASE WHEN ${visibleTimelineRequestInputSql} THEN 1 ELSE 0 END
        ELSE 0
      END`,
    })
    .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
    .where(
      and(
        eq(events.threadId, args.threadId),
        gte(events.sequence, args.sequenceStart),
        lte(events.sequence, args.maxSeq),
        inArray(events.type, [...TIMELINE_ORDERING_CONTEXT_EVENT_TYPES]),
      ),
    )
    .orderBy(events.sequence)
    .all();
}

export function getTimelineGroupingContextChangesInRange(
  db: DbConnection,
  args: { afterSequence: number; threadId: string; throughSequence: number },
): { ordering: boolean; parented: boolean } {
  const row = db
    .select({
      ordering: sql<number>`COALESCE(MAX(CASE WHEN ${inArray(events.type, [...TIMELINE_ORDERING_CONTEXT_EVENT_TYPES])} THEN 1 ELSE 0 END), 0)`,
      parented: sql<number>`COALESCE(MAX(CASE WHEN ${events.parentToolCallId} is not null THEN 1 ELSE 0 END), 0)`,
    })
    .from(sql`${events} INDEXED BY events_thread_sequence_idx`)
    .where(
      and(
        eq(events.threadId, args.threadId),
        gt(events.sequence, args.afterSequence),
        lte(events.sequence, args.throughSequence),
      ),
    )
    .get();

  return { ordering: row?.ordering === 1, parented: row?.parented === 1 };
}

export function listStoredEventRowsInSequenceRange(
  db: DbConnection,
  args: {
    afterSequence: number;
    limit: number;
    maxInlineOutputChars: InlineOutputCharLimit;
    threadId: string;
    throughSequence: number;
  },
): StoredEventRow[] {
  return db
    .select(storedEventRowSqlFields(args.maxInlineOutputChars))
    .from(sql`${events} INDEXED BY events_thread_sequence_idx`)
    .where(
      and(
        eq(events.threadId, args.threadId),
        gt(events.sequence, args.afterSequence),
        lte(events.sequence, args.throughSequence),
      ),
    )
    .orderBy(events.sequence)
    .limit(args.limit)
    .all();
}

export function getFirstParentedTimelineBoundarySequence(
  db: DbConnection,
  args: { threadId: string; sequenceStart: number; maxSeq: number },
): number | null {
  const result = db.get<{ sequence: number | null }>(sql`
    WITH nested_history AS MATERIALIZED (
      SELECT 1
      FROM events INDEXED BY events_parent_tool_call_thread_parent_sequence_idx
      WHERE thread_id = ${args.threadId} AND parent_tool_call_id IS NOT NULL
      LIMIT 1
    ), parents AS MATERIALIZED (
      SELECT item_id, turn_id, min(sequence) AS start
      FROM nested_history CROSS JOIN events INDEXED BY events_delegating_item_lookup_idx
      WHERE thread_id = ${args.threadId}
        AND item_kind IN ('toolCall', 'delegation')
        AND parent_tool_call_id IS NULL
        AND sequence >= ${args.sequenceStart} AND sequence <= ${args.maxSeq}
        AND EXISTS (
          SELECT 1 FROM events AS root_start INDEXED BY events_thread_turn_type_item_sequence_idx
          WHERE root_start.thread_id = events.thread_id
            AND root_start.turn_id = events.turn_id
            AND root_start.type = 'turn/started'
            AND root_start.parent_tool_call_id IS NULL
            AND root_start.sequence <= ${args.maxSeq}
        )
      GROUP BY item_id, turn_id
    ), spans AS MATERIALIZED (
      SELECT start, (
        SELECT max(child.sequence)
        FROM events AS child INDEXED BY events_parent_tool_call_thread_parent_sequence_idx
        WHERE child.thread_id = ${args.threadId}
          AND child.parent_tool_call_id IS NOT NULL
          AND child.parent_tool_call_id = parents.item_id
          AND child.sequence <= ${args.maxSeq}
      ) AS end FROM parents
    )
    SELECT min(${events.sequence}) AS sequence
    FROM events INNER JOIN spans
      ON ${events.sequence} > spans.start AND ${events.sequence} < spans.end
    WHERE ${events.type} = 'client/turn/requested'
      AND ${events.threadId} = ${args.threadId}
      AND ${visibleTimelineRequestInputSql}
      AND (
        COALESCE(json_extract(${events.data}, '$.target.kind'), 'new-turn')
          IN ('thread-start', 'new-turn')
        OR (
          json_extract(${events.data}, '$.target.kind') IN ('auto', 'steer')
          AND json_extract(${events.data}, '$.target.expectedTurnId') IS NULL
        )
      )
      AND json_extract(${events.data}, '$.initiator') = 'user'
  `);

  return result?.sequence ?? null;
}

const prepareTimelineWindowHintsDescending = (db: DbQueryConnection) =>
  db
    .select({ sequence: sql<number>`${events.sequence}` })
    .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        eq(events.type, "client/turn/requested"),
        gte(events.sequence, placeholder("sequenceStart")),
        lt(events.sequence, placeholder("beforeSequence")),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(placeholder("limit"))
    .prepare();

export function listTimelineWindowHintsDescending(
  db: DbQueryConnection,
  args: ListTimelineWindowHintsDescendingArgs,
): TimelineWindowHint[] {
  return prepareCachedQuery(db, prepareTimelineWindowHintsDescending).all({
    beforeSequence: args.beforeSequence,
    limit: args.limit,
    sequenceStart: args.sequenceStart,
    threadId: args.threadId,
  });
}

export interface TimelineCursorSequenceLookupArgs {
  threadId: string;
  sequence: number;
}

function storedTimelineWindowConditions(args: {
  beforeSequence?: number | Placeholder;
  excludeDiagnosticEvents?: boolean;
  excludedTypes?: readonly ThreadEventType[];
  leafItemId?: string | Placeholder;
  sequenceStart: number | Placeholder;
  threadId: string | Placeholder;
}): SQL[] {
  const conditions: SQL[] = [
    eq(events.threadId, args.threadId),
    gte(events.sequence, args.sequenceStart),
    isNotSupersededBackgroundTaskProgressBefore(args.beforeSequence),
  ];

  if (args.leafItemId !== undefined) {
    conditions.push(
      sql`(${events.itemId} IS NULL OR ${events.itemId} = ${args.leafItemId})`,
    );
  }

  if (args.beforeSequence !== undefined) {
    conditions.push(lt(events.sequence, args.beforeSequence));
  }

  if (args.excludeDiagnosticEvents) conditions.push(isNotDiagnosticEvent);

  if (args.excludedTypes && args.excludedTypes.length > 0) {
    conditions.push(notInArray(events.type, [...args.excludedTypes]));
  }

  return conditions;
}

function storedTimelineWindowDataColumn(
  maxInlineOutputChars: InlineOutputCharLimit,
) {
  return maxInlineOutputChars === null
    ? events.data
    : truncatedEventDataColumn(maxInlineOutputChars);
}

interface CachedRawStatement<TRow> {
  params: unknown[];
  statement: Database.Statement<unknown[], TRow>;
}

function prepareCachedRawStatement<TRow>(
  db: DbQueryConnection,
  key: string,
  build: (db: DbQueryConnection) => {
    toSQL(): { sql: string; params: unknown[] };
  },
): CachedRawStatement<TRow> {
  return prepareCachedQueryVariant(db, key, (connection) => {
    const query = build(connection).toSQL();

    return {
      params: query.params,
      statement: getSqliteClient(connection).prepare<unknown[], TRow>(
        query.sql,
      ),
    };
  });
}

function storedTimelineWindowPlaceholderConditions(args: {
  excludeDiagnosticEvents?: boolean;
  excludedTypes: readonly ThreadEventType[];
  hasBeforeSequence: boolean;
  hasLeafItemId: boolean;
}): SQL[] {
  return storedTimelineWindowConditions({
    beforeSequence: args.hasBeforeSequence
      ? placeholder("beforeSequence")
      : undefined,
    excludeDiagnosticEvents: args.excludeDiagnosticEvents,
    excludedTypes: args.excludedTypes,
    leafItemId: args.hasLeafItemId ? placeholder("leafItemId") : undefined,
    sequenceStart: placeholder("sequenceStart"),
    threadId: placeholder("threadId"),
  });
}

export function findStoredTimelineWindowByteBudgetFloor(
  db: DbQueryConnection,
  args: FindStoredTimelineWindowByteBudgetFloorArgs,
): StoredTimelineWindowByteBudgetFloor {
  const hasBeforeSequence = args.beforeSequence !== undefined;
  const hasLeafItemId = args.leafItemId !== undefined;
  const excludedTypes = args.excludedTypes ?? [];

  const query = prepareCachedRawStatement<{
    created_at: number;
    data_bytes: number;
    sequence: number;
    turn_id: string | null;
  }>(
    db,
    `events.timelineByteBudgetFloor:${args.maxInlineOutputChars}:${hasBeforeSequence}:${hasLeafItemId}:${args.excludeDiagnosticEvents === true}:${excludedTypes.join(",")}`,
    (connection) => {
      const data = storedTimelineWindowDataColumn(args.maxInlineOutputChars);

      return connection
        .select({
          createdAt: sql<number>`${events.createdAt}`,
          dataBytes: sql<number>`length(CAST(${data} AS BLOB))`.as(
            "data_bytes",
          ),
          sequence: sql<number>`${events.sequence}`,
          turnId: sql<string | null>`${events.turnId}`,
        })
        .from(sql`${events} INDEXED BY events_thread_sequence_idx`)
        .where(
          and(
            ...storedTimelineWindowPlaceholderConditions({
              excludeDiagnosticEvents: args.excludeDiagnosticEvents,
              excludedTypes,
              hasBeforeSequence,
              hasLeafItemId,
            }),
          ),
        )
        .orderBy(desc(events.sequence));
    },
  );

  let includedDataBytes = 0;
  let sequenceStart: number | null = null;
  let result: StoredTimelineWindowByteBudgetFloor | null = null;

  let oversizedEvent: Extract<
    StoredTimelineWindowByteBudgetFloor,
    { kind: "single-event-too-large" }
  > | null = null;

  for (const row of query.statement.iterate(
    ...fillPlaceholders(query.params, {
      beforeSequence: args.beforeSequence,
      leafItemId: args.leafItemId,
      sequenceStart: args.sequenceStart,
      threadId: args.threadId,
    }),
  )) {
    if (oversizedEvent !== null) {
      oversizedEvent.hasOlderRows = true;
      result = oversizedEvent;
      break;
    }

    if (includedDataBytes + row.data_bytes > args.maxDataBytes) {
      if (sequenceStart === null) {
        oversizedEvent = {
          createdAt: row.created_at,
          eventDataBytes: row.data_bytes,
          hasOlderRows: false,
          kind: "single-event-too-large",
          sequenceStart: row.sequence,
          turnId: row.turn_id,
        };
        continue;
      }

      result = {
        eventDataBytes: includedDataBytes,
        kind: "floor",
        sequenceStart,
      };
      break;
    }

    includedDataBytes += row.data_bytes;
    sequenceStart = row.sequence;
  }

  if (result !== null) {
    return result;
  }

  if (oversizedEvent !== null) {
    return oversizedEvent;
  }

  return { eventDataBytes: includedDataBytes, kind: "fits" };
}

export function listStoredTimelineTurnEventRows(
  db: DbQueryConnection,
  args: ListStoredTimelineWindowEventRowsArgs & {
    turnIds: readonly string[];
    types?: readonly ThreadEventType[];
    excludedSequences?: readonly number[];
  },
): StoredEventRow[] {
  if (args.turnIds.length === 0 || args.types?.length === 0) return [];

  const hasBeforeSequence = args.beforeSequence !== undefined;
  const hasLeafItemId = args.leafItemId !== undefined;
  const hasExcludedSequences = (args.excludedSequences?.length ?? 0) > 0;
  const hasTypes = args.types !== undefined;
  const excludedTypes = args.excludedTypes ?? [];

  const query = prepareCachedRawStatement<StoredEventRow>(
    db,
    `events.timelineTurnRows:${args.maxInlineOutputChars}:${args.deferDiagnosticPayloads === true}:${hasBeforeSequence}:${hasLeafItemId}:${args.excludeDiagnosticEvents === true}:${excludedTypes.join(",")}:${hasExcludedSequences}:${hasTypes}`,
    (connection) =>
      connection
        .select(
          storedEventRowAliasedSqlFields(
            args.maxInlineOutputChars,
            args.deferDiagnosticPayloads,
          ),
        )
        .from(
          sql`${events} INDEXED BY events_thread_turn_type_item_sequence_idx`,
        )
        .where(
          and(
            ...storedTimelineWindowPlaceholderConditions({
              excludeDiagnosticEvents: args.excludeDiagnosticEvents,
              excludedTypes,
              hasBeforeSequence,
              hasLeafItemId,
            }),
            hasExcludedSequences
              ? sql`${events.sequence} NOT IN (SELECT value FROM json_each(${placeholder("excludedSequences")}))`
              : undefined,
            sql`${events.turnId} IN (SELECT value FROM json_each(${placeholder("turnIds")}))`,
            hasTypes
              ? sql`${events.type} IN (SELECT value FROM json_each(${placeholder("types")}))`
              : undefined,
          ),
        ),
  );

  return query.statement
    .all(
      ...fillPlaceholders(query.params, {
        beforeSequence: args.beforeSequence,
        excludedSequences: hasExcludedSequences
          ? JSON.stringify(args.excludedSequences)
          : undefined,
        leafItemId: args.leafItemId,
        sequenceStart: args.sequenceStart,
        threadId: args.threadId,
        turnIds: JSON.stringify(args.turnIds),
        types: hasTypes ? JSON.stringify(args.types) : undefined,
      }),
    )
    .sort((left, right) => left.sequence - right.sequence);
}

function excludeStoredEventSequences(sequences: readonly number[] = []): SQL {
  return sequences.length === 0
    ? sql`1`
    : sql`${events.sequence} NOT IN (SELECT value FROM json_each(${JSON.stringify(sequences)}))`;
}

export function listTimelineRootWindowTurnIds(
  db: DbQueryConnection,
  args: ListStoredTimelineWindowEventRowsArgs,
): string[] {
  const hasBeforeSequence = args.beforeSequence !== undefined;
  const hasLeafItemId = args.leafItemId !== undefined;
  const excludedTypes = args.excludedTypes ?? [];

  return prepareCachedQueryVariant(
    db,
    `events.timelineRootTurns:${hasBeforeSequence}:${hasLeafItemId}:${args.excludeDiagnosticEvents === true}:${excludedTypes.join(",")}`,
    (connection) =>
      connection
        .selectDistinct({ turnId: sql<string>`${events.turnId}` })
        .from(events)
        .where(
          and(
            ...storedTimelineWindowPlaceholderConditions({
              excludeDiagnosticEvents: args.excludeDiagnosticEvents,
              excludedTypes,
              hasBeforeSequence,
              hasLeafItemId,
            }),
            isNotNull(events.turnId),
            isNull(events.parentToolCallId),
            sql`EXISTS (SELECT 1 FROM events AS root_start
      WHERE root_start.thread_id = ${events.threadId}
        AND root_start.turn_id = ${events.turnId}
        AND root_start.type = 'turn/started'
        AND root_start.parent_tool_call_id IS NULL)`,
          ),
        )
        .prepare(),
  )
    .all({
      beforeSequence: args.beforeSequence,
      leafItemId: args.leafItemId,
      sequenceStart: args.sequenceStart,
      threadId: args.threadId,
    })
    .map((row) => row.turnId);
}

export function listStoredTimelineThreadWindowEventRows(
  db: DbQueryConnection,
  args: ListStoredTimelineWindowEventRowsArgs,
): StoredEventRow[] {
  const hasBeforeSequence = args.beforeSequence !== undefined;
  const hasLeafItemId = args.leafItemId !== undefined;
  const excludedTypes = args.excludedTypes ?? [];

  return prepareCachedQueryVariant(
    db,
    `events.timelineThreadWindow:${args.maxInlineOutputChars}:${args.deferDiagnosticPayloads === true}:${hasBeforeSequence}:${hasLeafItemId}:${args.excludeDiagnosticEvents === true}:${excludedTypes.join(",")}`,
    (connection) =>
      connection
        .select(
          storedEventRowSqlFields(
            args.maxInlineOutputChars,
            args.deferDiagnosticPayloads,
          ),
        )
        .from(
          sql`${events} INDEXED BY events_thread_turn_type_item_sequence_idx`,
        )
        .where(
          and(
            ...storedTimelineWindowPlaceholderConditions({
              excludeDiagnosticEvents: args.excludeDiagnosticEvents,
              excludedTypes,
              hasBeforeSequence,
              hasLeafItemId,
            }),
            isNull(events.turnId),
          ),
        )
        .orderBy(events.sequence)
        .prepare(),
  ).all({
    beforeSequence: args.beforeSequence,
    leafItemId: args.leafItemId,
    sequenceStart: args.sequenceStart,
    threadId: args.threadId,
  });
}

export function listStoredTimelineWindowEventRows(
  db: DbQueryConnection,
  args: ListStoredTimelineWindowEventRowsArgs,
): StoredEventRow[] {
  const hasBeforeSequence = args.beforeSequence !== undefined;
  const hasLeafItemId = args.leafItemId !== undefined;
  const excludedTypes = args.excludedTypes ?? [];

  return prepareCachedQueryVariant(
    db,
    `events.timelineWindow:${args.maxInlineOutputChars}:${args.deferDiagnosticPayloads === true}:${hasBeforeSequence}:${hasLeafItemId}:${args.excludeDiagnosticEvents === true}:${excludedTypes.join(",")}`,
    (connection) =>
      connection
        .select(
          storedEventRowSqlFields(
            args.maxInlineOutputChars,
            args.deferDiagnosticPayloads,
          ),
        )
        .from(sql`${events} INDEXED BY events_thread_sequence_idx`)
        .where(
          and(
            ...storedTimelineWindowPlaceholderConditions({
              excludeDiagnosticEvents: args.excludeDiagnosticEvents,
              excludedTypes,
              hasBeforeSequence,
              hasLeafItemId,
            }),
          ),
        )
        .orderBy(events.sequence)
        .prepare(),
  ).all({
    beforeSequence: args.beforeSequence,
    leafItemId: args.leafItemId,
    sequenceStart: args.sequenceStart,
    threadId: args.threadId,
  });
}

function selectLatestContextWindowUsageRow(
  db: DbQueryConnection,
  args: {
    beforeSequence?: number;
    eventType:
      | "thread/contextWindowUsage/updated"
      | "thread/tokenUsage/updated";
    sequenceStart: number;
    threadId: string;
  },
  extraWhere?: SQL,
): StoredEventRow | undefined {
  return db
    .select(storedEventRowSqlFields(null))
    .from(sql`${events} INDEXED BY events_thread_type_sequence_idx`)
    .where(
      and(
        eq(events.threadId, args.threadId),
        gte(events.sequence, args.sequenceStart),
        args.beforeSequence === undefined
          ? undefined
          : lt(events.sequence, args.beforeSequence),
        eq(events.type, args.eventType),
        isNotNestedTurnUsageEvent,
        extraWhere,
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .get();
}

const contextWindowBoundaryWhere = sql`(
  json_extract(${events.data}, '$.contextWindowUsage.snapshot') IS NOT NULL
  OR json_extract(${events.data}, '$.contextWindowUsage.usedTokens') IS NULL
  OR json_extract(${events.data}, '$.contextWindowUsage.estimated') = 0
)`;

function listLatestRowsForContextWindowUsage(
  db: DbConnection,
  args: {
    beforeSequence?: number;
    contextWindowJsonPath: string;
    eventType:
      | "thread/contextWindowUsage/updated"
      | "thread/tokenUsage/updated";
    sequenceStart: number;
    threadId: string;
  },
): StoredEventRow[] {
  const latestRow = selectLatestContextWindowUsageRow(db, args);

  if (!latestRow) {
    return [];
  }

  const latestContextRow = selectLatestContextWindowUsageRow(
    db,
    args,
    sql`json_extract(${events.data}, ${args.contextWindowJsonPath}) IS NOT NULL`,
  );

  const latestWindowBoundary = selectLatestContextWindowUsageRow(
    db,
    { ...args, eventType: "thread/contextWindowUsage/updated" },
    contextWindowBoundaryWhere,
  );

  return [
    ...new Map(
      [latestWindowBoundary, latestContextRow, latestRow]
        .filter((row): row is StoredEventRow => row !== undefined)
        .map((row) => [row.id, row]),
    ).values(),
  ].sort((left, right) => left.sequence - right.sequence);
}

export function listContextWindowUsageRows(
  db: DbConnection,
  args: ListContextWindowUsageRowsArgs,
): StoredEventRow[] {
  return listLatestRowsForContextWindowUsage(db, {
    beforeSequence: args.beforeSequence,
    threadId: args.threadId,
    sequenceStart: args.sequenceStart,
    eventType: "thread/contextWindowUsage/updated",
    contextWindowJsonPath: "$.contextWindowUsage.modelContextWindow",
  });
}

const reportsProviderRequestUsage = sql`(
  COALESCE(json_extract(${events.data}, '$.tokenUsage.last.inputTokens'), 0)
  + COALESCE(json_extract(${events.data}, '$.tokenUsage.last.cachedInputTokens'), 0)
  + COALESCE(json_extract(${events.data}, '$.tokenUsage.last.cacheReadInputTokens'), 0)
  + COALESCE(json_extract(${events.data}, '$.tokenUsage.last.cacheWriteInputTokens'), 0)
) > 0`;

export function getLatestRequestTokenUsageRow(
  db: DbConnection,
  args: ListContextWindowUsageRowsArgs,
): StoredEventRow | null {
  return (
    db
      .select(storedEventRowFields)
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          gte(events.sequence, args.sequenceStart),
          eq(events.type, "thread/tokenUsage/updated"),
          isNotNestedTurnUsageEvent,
          reportsProviderRequestUsage,
        ),
      )
      .orderBy(desc(events.sequence))
      .limit(1)
      .get() ?? null
  );
}

export function getLatestThreadOutputEventRow(
  db: DbQueryConnection,
  args: GetLatestThreadOutputEventRowArgs,
): StoredEventRow | null {
  return (
    db
      .select(storedEventRowFields)
      .from(events)
      .where(
        sql`${events.threadId} = ${args.threadId} AND (
        (
          ${events.type} = 'system/manager/user_message'
          AND COALESCE(json_extract(${events.data}, '$.text'), '') <> ''
        )
        OR (
          ${events.type} = 'item/completed'
          AND ${events.itemKind} = 'agentMessage'
          AND COALESCE(json_extract(${events.data}, '$.item.text'), '') <> ''
        )
      )`,
      )
      .orderBy(desc(events.sequence))
      .limit(1)
      .get() ?? null
  );
}

const isNotDiagnosticEvent = sql`(
  ${events.type} <> 'provider.env-resolved'
  AND (
    ${events.type} <> 'provider/unhandled'
    OR ${isProviderModelFallbackMessage}
    OR CASE
      WHEN instr(${events.data}, '"imageGeneration"') = 0 THEN 0
      WHEN json_valid(${events.data}) THEN
        json_extract(${events.data}, '$.rawType') = 'item/completed'
        AND json_extract(${events.data}, '$.rawEvent.method') = 'item/completed'
        AND json_extract(${events.data}, '$.rawEvent.params.item.type') = 'imageGeneration'
        AND (
          json_type(${events.data}, '$.rawEvent.params.item.truncation.result') = 'object'
          OR json_type(${events.data}, '$.rawEvent.params.item.result') IS NULL
          OR json_type(${events.data}, '$.rawEvent.params.item.result') = 'null'
          OR (
            json_type(${events.data}, '$.rawEvent.params.item.result') = 'text'
            AND length(json_extract(${events.data}, '$.rawEvent.params.item.result'))
              <= ${COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS}
          )
        )
      ELSE 0
    END
  )
)`;

export function getLatestThreadSequence(
  db: DbQueryConnection,
  args: GetLatestThreadSequenceArgs,
): number {
  return getHighWaterMarks(db, [args.threadId])[args.threadId] ?? 0;
}

const prepareActiveTurnStarted = (db: DbQueryConnection) =>
  db
    .select({ turnId: events.turnId })
    .from(events)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        eq(events.type, "turn/started"),
        isNotNull(events.turnId),
        isRootTurnStartedEventData,
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .prepare();

const prepareActiveTurnCompleted = (db: DbQueryConnection) =>
  db
    .select({ sequence: events.sequence })
    .from(events)
    .where(
      and(
        eq(events.threadId, placeholder("threadId")),
        eq(events.turnId, placeholder("turnId")),
        eq(events.type, "turn/completed"),
      ),
    )
    .limit(1)
    .prepare();

export function getActiveStoredTurnId(
  db: DbQueryConnection,
  threadId: string,
): string | null {
  const latestStarted = prepareCachedQuery(db, prepareActiveTurnStarted).get({
    threadId,
  });

  if (!latestStarted?.turnId) {
    return null;
  }

  const completed = prepareCachedQuery(db, prepareActiveTurnCompleted).get({
    threadId,
    turnId: latestStarted.turnId,
  });

  return completed ? null : latestStarted.turnId;
}

export function isStoredTurnMainRunIdle(
  db: DbQueryConnection,
  args: IsStoredTurnMainRunIdleArgs,
): boolean {
  const latest = db
    .select({
      idle: sql<number>`json_extract(${events.data}, '$.state') = 'idle'`,
    })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.turnId, args.turnId),
        eq(events.type, "turn/mainRun/updated"),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1)
    .get();

  return latest?.idle === 1;
}

export function getLatestCompletedThreadContextClearSequence(
  db: DbQueryConnection,
  args: GetLatestCompletedThreadContextClearSequenceArgs,
): number | null {
  const conditions: SQL[] = [
    eq(events.threadId, args.threadId),
    eq(events.type, "system/operation"),
    sql`json_extract(${events.data}, '$.operation') = ${THREAD_CONTEXT_CLEAR_OPERATION}`,
    sql`json_extract(${events.data}, '$.status') = 'completed'`,
  ];

  if (args.atOrBeforeSequence !== undefined) {
    conditions.push(lte(events.sequence, args.atOrBeforeSequence));
  }

  const row = db
    .select({ sequence: events.sequence })
    .from(events)
    .where(and(...conditions))
    .orderBy(desc(events.sequence))
    .limit(1)
    .get();

  return row?.sequence ?? null;
}

interface StoredProviderThreadIdentityScope {
  hostId: string | null;
  providerId: string;
  threadId: string;
}

type StoredProviderThreadClaim =
  | { kind: "owned"; threadId: string }
  | { kind: "tied"; threadIds: string[] };

export type StoredProviderSession =
  | { kind: "none" }
  | {
      kind: "invalid";
      providerThreadId: string | null;
      claimantThreadIds: string[];
    }
  | { kind: "owned"; providerThreadId: string }
  | {
      kind: "foreign";
      providerThreadId: string;
      claimantThreadIds: string[];
    }
  | {
      kind: "ambiguous";
      providerThreadId: string;
      claimantThreadIds: string[];
    };

export type StoredProviderThreadClaimClass =
  | "owned"
  | "unannounced"
  | "foreign"
  | "ambiguous";

function listStoredProviderThreadIdentityScopes(
  db: DbQueryConnection,
  threadIds: readonly string[],
): StoredProviderThreadIdentityScope[] {
  return db
    .select({
      hostId: environments.hostId,
      providerId: threads.providerId,
      threadId: threads.id,
    })
    .from(threads)
    .leftJoin(environments, eq(environments.id, threads.environmentId))
    .where(inArray(threads.id, [...threadIds]))
    .all();
}

function readStoredProviderThreadClaim(
  db: DbQueryConnection,
  scope: StoredProviderThreadIdentityScope,
  providerThreadId: string,
): StoredProviderThreadClaim | undefined {
  const earliestHostCondition =
    scope.hostId === null
      ? sql`1`
      : sql`(earliest_environment.host_id IS NULL OR earliest_environment.host_id = ${scope.hostId})`;

  const claimantThreadIds = db
    .selectDistinct({ threadId: events.threadId })
    .from(events)
    .innerJoin(threads, eq(threads.id, events.threadId))
    .leftJoin(environments, eq(environments.id, threads.environmentId))
    .where(
      and(
        eq(events.type, "thread/identity"),
        eq(events.providerThreadId, providerThreadId),
        eq(threads.providerId, scope.providerId),
        scope.hostId === null
          ? undefined
          : or(
              isNull(environments.hostId),
              eq(environments.hostId, scope.hostId),
            ),
        sql`${events.createdAt} = (
          SELECT earliest.created_at
          FROM events AS earliest
          INNER JOIN threads AS earliest_thread
            ON earliest_thread.id = earliest.thread_id
          LEFT JOIN environments AS earliest_environment
            ON earliest_environment.id = earliest_thread.environment_id
          WHERE earliest.type = 'thread/identity'
            AND earliest.provider_thread_id = ${providerThreadId}
            AND earliest_thread.provider_id = ${scope.providerId}
            AND ${earliestHostCondition}
          ORDER BY earliest.created_at
          LIMIT 1
        )`,
      ),
    )
    .orderBy(events.threadId)
    .all()
    .map((row) => row.threadId);

  const [owner, ...others] = claimantThreadIds;

  if (owner === undefined) {
    return undefined;
  }

  return others.length === 0
    ? { kind: "owned", threadId: owner }
    : { kind: "tied", threadIds: claimantThreadIds };
}

function classifyClaim(
  claim: StoredProviderThreadClaim | undefined,
  threadId: string,
): StoredProviderThreadClaimClass {
  if (claim === undefined) {
    return "unannounced";
  }

  if (claim.kind === "owned") {
    return claim.threadId === threadId ? "owned" : "foreign";
  }

  return claim.threadIds.includes(threadId) ? "ambiguous" : "foreign";
}

function otherClaimants(
  claim: StoredProviderThreadClaim | undefined,
  threadId: string,
): string[] {
  if (claim === undefined) {
    return [];
  }

  const claimants = claim.kind === "owned" ? [claim.threadId] : claim.threadIds;

  return claimants.filter((claimant) => claimant !== threadId);
}

function buildNewestStoredProviderThreadIdentityQuery(
  db: DbQueryConnection,
  args: {
    excludedProviderThreadIds: readonly string[];
    threadId: string | Placeholder;
  },
) {
  return db
    .select({
      hostId: environments.hostId,
      providerId: threads.providerId,
      providerThreadId: events.providerThreadId,
    })
    .from(events)
    .innerJoin(threads, eq(threads.id, events.threadId))
    .leftJoin(environments, eq(environments.id, threads.environmentId))
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "thread/identity"),
        sql`${events.sequence} > COALESCE((
          SELECT MAX(context_clear.sequence)
          FROM events AS context_clear
          WHERE context_clear.thread_id = ${args.threadId}
            AND context_clear.type = 'system/operation'
            AND json_extract(context_clear.data, '$.operation') = ${THREAD_CONTEXT_CLEAR_OPERATION}
            AND json_extract(context_clear.data, '$.status') = 'completed'
        ), 0)`,
        args.excludedProviderThreadIds.length === 0
          ? undefined
          : or(
              isNull(events.providerThreadId),
              notInArray(events.providerThreadId, [
                ...args.excludedProviderThreadIds,
              ]),
            ),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(1);
}

function readNewestStoredProviderThreadIdentity(
  db: DbQueryConnection,
  args: {
    excludedProviderThreadIds: readonly string[];
    threadId: string;
  },
):
  | (StoredProviderThreadIdentityScope & { providerThreadId: string | null })
  | null {
  const row =
    args.excludedProviderThreadIds.length === 0
      ? prepareCachedQueryVariant(
          db,
          "events.newestProviderIdentity",
          (connection) =>
            buildNewestStoredProviderThreadIdentityQuery(connection, {
              threadId: placeholder("threadId"),
              excludedProviderThreadIds: [],
            }).prepare(),
        ).get({ threadId: args.threadId })
      : buildNewestStoredProviderThreadIdentityQuery(db, args).get();

  if (row === undefined) {
    return null;
  }

  return {
    hostId: row.hostId,
    providerId: row.providerId,
    providerThreadId: row.providerThreadId,
    threadId: args.threadId,
  };
}

function resolveThreadProviderSession(
  db: DbQueryConnection,
  threadId: string,
): StoredProviderSession {
  const visited: string[] = [];
  let firstForeign: StoredProviderSession | null = null;

  for (;;) {
    const identity = readNewestStoredProviderThreadIdentity(db, {
      excludedProviderThreadIds: visited,
      threadId,
    });

    if (identity === null) {
      return firstForeign ?? { kind: "none" };
    }

    const { providerThreadId } = identity;

    if (providerThreadId === null || providerThreadId.length === 0) {
      return { kind: "invalid", providerThreadId, claimantThreadIds: [] };
    }

    visited.push(providerThreadId);
    const claim = readStoredProviderThreadClaim(db, identity, providerThreadId);

    switch (classifyClaim(claim, threadId)) {
      case "owned":
      case "unannounced":
        return { kind: "owned", providerThreadId };
      case "ambiguous":
        return {
          kind: "ambiguous",
          providerThreadId,
          claimantThreadIds: otherClaimants(claim, threadId),
        };
      case "foreign":
        firstForeign ??= {
          kind: "foreign",
          providerThreadId,
          claimantThreadIds: otherClaimants(claim, threadId),
        };
    }
  }
}

export function resolveStoredProviderSessions(
  db: DbQueryConnection,
  args: {
    threadIds: readonly string[];
  },
): Map<string, StoredProviderSession> {
  return new Map(
    [...new Set(args.threadIds)].map(
      (threadId): [string, StoredProviderSession] => [
        threadId,
        resolveThreadProviderSession(db, threadId),
      ],
    ),
  );
}

export function getStoredProviderSession(
  db: DbQueryConnection,
  threadId: string,
): StoredProviderSession {
  return resolveThreadProviderSession(db, threadId);
}

export function getLastStoredProviderThreadId(
  db: DbQueryConnection,
  threadId: string,
): string | null {
  const session = getStoredProviderSession(db, threadId);

  return session.kind === "owned" ? session.providerThreadId : null;
}

export function wouldRemoveSharedProviderSessionClaim(
  db: DbQueryConnection,
  args: DeleteThreadEventSuffixArgs,
): boolean {
  const [scope] = listStoredProviderThreadIdentityScopes(db, [args.threadId]);

  if (scope === undefined) return false;

  const removedClaims = db
    .select({
      providerThreadId: events.providerThreadId,
      createdAt: sql<number>`min(${events.createdAt})`,
    })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "thread/identity"),
        isNotNull(events.providerThreadId),
        gte(events.sequence, args.cutoffSequence),
        lte(events.sequence, args.oldMaxSequence),
      ),
    )
    .groupBy(events.providerThreadId)
    .all();

  for (const removed of removedClaims) {
    if (removed.providerThreadId === null) continue;

    const claim = readStoredProviderThreadClaim(
      db,
      scope,
      removed.providerThreadId,
    );

    if (classifyClaim(claim, args.threadId) === "foreign") continue;

    const retained = db
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.threadId),
          eq(events.type, "thread/identity"),
          eq(events.providerThreadId, removed.providerThreadId),
          lte(events.createdAt, removed.createdAt),
          or(
            lt(events.sequence, args.cutoffSequence),
            gt(events.sequence, args.oldMaxSequence),
          ),
        ),
      )
      .limit(1)
      .get();

    if (retained !== undefined) continue;

    const other = db
      .select({ id: events.id })
      .from(events)
      .innerJoin(threads, eq(threads.id, events.threadId))
      .leftJoin(environments, eq(environments.id, threads.environmentId))
      .where(
        and(
          eq(events.type, "thread/identity"),
          eq(events.providerThreadId, removed.providerThreadId),
          sql`${events.threadId} != ${args.threadId}`,
          eq(threads.providerId, scope.providerId),
          scope.hostId === null
            ? undefined
            : or(
                isNull(environments.hostId),
                eq(environments.hostId, scope.hostId),
              ),
        ),
      )
      .limit(1)
      .get();

    if (other !== undefined) return true;
  }

  return false;
}

export function classifyStoredProviderThreadClaim(
  db: DbQueryConnection,
  args: {
    providerThreadId: string;
    threadId: string;
  },
): StoredProviderThreadClaimClass {
  const [scope] = listStoredProviderThreadIdentityScopes(db, [args.threadId]);

  if (scope === undefined) {
    return "foreign";
  }

  return classifyClaim(
    readStoredProviderThreadClaim(db, scope, args.providerThreadId),
    args.threadId,
  );
}

export function listThreadTurnInterruptionEventStates(
  db: DbQueryConnection,
  args: ListThreadTurnInterruptionEventStatesArgs,
): ThreadTurnInterruptionEventState[] {
  const threadIds = [...new Set(args.threadIds)];

  if (threadIds.length === 0) {
    return [];
  }

  const statesByThreadId = new Map<string, ThreadTurnInterruptionEventState>(
    threadIds.map((threadId) => [
      threadId,
      {
        activeTurnId: null,
        latestProviderThreadId: null,
        threadId,
      },
    ]),
  );

  const latestStartedTurnRows = db
    .select({
      threadId: events.threadId,
      turnId: events.turnId,
    })
    .from(events)
    .where(
      and(
        inArray(events.threadId, threadIds),
        eq(events.type, "turn/started"),
        isNotNull(events.turnId),
        isRootTurnStartedEventData,
        sql`${events.sequence} = (
          SELECT MAX(latest.sequence)
          FROM events AS latest
          WHERE latest.thread_id = ${events.threadId}
            AND latest.type = 'turn/started'
            AND latest.turn_id IS NOT NULL
            AND latest.parent_tool_call_id IS NULL
        )`,
        sql`NOT EXISTS (
          SELECT 1
          FROM events AS completed
          WHERE completed.thread_id = ${events.threadId}
            AND completed.turn_id = ${events.turnId}
            AND completed.type = 'turn/completed'
        )`,
      ),
    )
    .all();

  for (const row of latestStartedTurnRows) {
    if (row.turnId === null) {
      continue;
    }

    const state = statesByThreadId.get(row.threadId);

    if (state) {
      state.activeTurnId = row.turnId;
    }
  }

  for (const [threadId, session] of resolveStoredProviderSessions(db, {
    threadIds,
  })) {
    const state = statesByThreadId.get(threadId);

    if (state) {
      state.latestProviderThreadId =
        session.kind === "owned" ? session.providerThreadId : null;
    }
  }

  return threadIds.flatMap((threadId) => {
    const state = statesByThreadId.get(threadId);

    return state ? [state] : [];
  });
}

export function listThreadIdsStoppedSinceLastTurnStart(
  db: DbConnection,
  args: ListThreadIdsStoppedSinceLastTurnStartArgs,
): string[] {
  if (args.threadIds.length === 0) {
    return [];
  }

  return db
    .select({ threadId: events.threadId })
    .from(events)
    .where(
      and(
        inArray(events.threadId, [...args.threadIds]),
        eq(events.type, "system/thread/interrupted"),
        sql`json_extract(${events.data}, '$.reason') = 'manual-stop'`,
        sql`${events.sequence} = (
          SELECT MAX(latest.sequence)
          FROM events AS latest
          WHERE latest.thread_id = ${events.threadId}
            AND latest.type IN ('turn/started', 'system/thread/interrupted')
        )`,
      ),
    )
    .all()
    .map((row) => row.threadId);
}

export function listThreadIdsWithLatestHostDaemonRestartInterruption(
  db: DbConnection,
  args: ListThreadIdsWithLatestHostDaemonRestartInterruptionArgs,
): string[] {
  if (args.threadIds.length === 0) {
    return [];
  }

  return db
    .select({ threadId: events.threadId })
    .from(events)
    .where(
      and(
        inArray(events.threadId, [...args.threadIds]),
        eq(events.type, "system/thread/interrupted"),
        sql`json_extract(${events.data}, '$.reason') = 'host-daemon-restarted'`,
        sql`${events.sequence} = (
          SELECT MAX(latest.sequence)
          FROM events AS latest
          WHERE latest.thread_id = ${events.threadId}
        )`,
      ),
    )
    .all()
    .map((row) => row.threadId);
}

const turnRequestEventTypes = [
  "client/turn/requested",
  "client/turn/start",
  "client/thread/start",
] as const;

const prepareGetLastStoredTurnRequestEventOfType = (db: DbQueryConnection) =>
  db
    .select({
      data: events.data,
      sequence: events.sequence,
      threadId: events.threadId,
      type: events.type,
    })
    .from(events)
    .where(
      sql`${events.threadId} = ${placeholder("threadId")}
        AND ${events.type} = ${placeholder("type")}
        AND (
          ${events.type} = 'client/turn/requested'
          OR json_type(${events.data}, '$.input') IS NOT NULL
        )`,
    )
    .orderBy(sql`${events.sequence} DESC`)
    .limit(1)
    .prepare();

export function getLastStoredTurnRequestEvent(
  db: DbQueryConnection,
  threadId: string,
): StoredTurnRequestEventRow | null {
  let latest: StoredTurnRequestEventRow | null = null;

  for (const type of turnRequestEventTypes) {
    const row = prepareCachedQuery(
      db,
      prepareGetLastStoredTurnRequestEventOfType,
    ).get({ threadId, type });

    if (
      row !== undefined &&
      (latest === null || row.sequence > latest.sequence)
    )
      latest = row;
  }

  return latest;
}

export function hasStoredTurnRequestEventSince(
  db: DbQueryConnection,
  args: { since: number; threadId: string },
): boolean {
  return (
    db
      .select({ id: events.id })
      .from(events)
      .where(
        sql`${events.threadId} = ${args.threadId}
        AND ${events.type} = 'client/turn/requested'
        AND ${events.createdAt} >= ${args.since}`,
      )
      .limit(1)
      .get() !== undefined
  );
}

/** Only an original spawn can release its workspace. Edits and retries can replace history. */
export function getSingleThreadSpawnRequest(
  db: DbQueryConnection,
  threadId: string,
) {
  const requests = db
    .select({
      sequence: events.sequence,
      environmentId: events.environmentId,
      type: events.type,
      requestId: sql<
        string | null
      >`json_extract(${events.data}, '$.requestId')`,
      source: sql<string | null>`json_extract(${events.data}, '$.source')`,
      target: sql<string | null>`json_extract(${events.data}, '$.target.kind')`,
      retryOf: sql<
        string | null
      >`json_extract(${events.data}, '$.retryOfRequestId')`,
    })
    .from(events)
    .where(sql`
    ${events.threadId} = ${threadId} AND (${events.type} = 'client/turn/requested' OR (
      ${events.type} IN ('client/thread/start', 'client/turn/start') AND json_type(${events.data}, '$.input') IS NOT NULL
    ))
  `)
    .limit(2)
    .all();

  const [request] = requests;

  return requests.length === 1 &&
    request?.type === "client/turn/requested" &&
    request.source === "spawn" &&
    request.target === "thread-start" &&
    request.retryOf === null
    ? request
    : null;
}

function pruneUsageSnapshots(
  db: DbQueryConnection,
  args: PruningWindow & {
    eventType:
      | "thread/contextWindowUsage/updated"
      | "thread/tokenUsage/updated";
    threadId: string;
  },
): number {
  const keepers = args.usageKeepers;

  const boundarySequence =
    args.eventType === "thread/contextWindowUsage/updated"
      ? (selectLatestContextWindowUsageRow(
          db,
          {
            threadId: args.threadId,
            sequenceStart: 0,
            eventType: "thread/contextWindowUsage/updated",
          },
          contextWindowBoundaryWhere,
        )?.sequence ?? 0)
      : 0;

  const sequences = [
    ...new Set([keepers.latestRootSequence, keepers.latestContextSequence]),
  ].filter((sequence) => sequence > 0);

  for (const sequence of sequences) {
    if (
      !db.get(
        sql`SELECT 1 FROM events WHERE thread_id = ${args.threadId} AND type = ${args.eventType} AND sequence = ${sequence}`,
      )
    )
      return 0;
  }

  return db.run(sql`DELETE FROM events INDEXED BY sqlite_autoindex_events_1
    WHERE id IN (${pruningCandidates(args)}) AND thread_id = ${args.threadId}
      AND type = ${args.eventType}
      AND ${isBeforeLatestThreadEvent(args.threadId)}
      AND sequence NOT IN (${keepers.latestRootSequence}, ${keepers.latestContextSequence}, ${boundarySequence})`)
    .changes;
}

export function pruneContextWindowUsageEventsInTransaction(
  db: DbQueryConnection,
  args: PruneContextWindowUsageEventsArgs,
): number {
  return pruneUsageSnapshots(db, {
    ...args,
    eventType: "thread/contextWindowUsage/updated",
  });
}

export function pruneTokenUsageEventsInTransaction(
  db: DbQueryConnection,
  args: PruneTokenUsageEventsArgs,
): number {
  return pruneUsageSnapshots(db, {
    ...args,
    eventType: "thread/tokenUsage/updated",
  });
}

function selectStandingBackgroundTaskSettlement(
  db: DbQueryConnection,
  aliasPrefix: string,
) {
  const completedType =
    "item/backgroundTask/completed" satisfies ThreadEventType;

  const settled = alias(events, `${aliasPrefix}_settlement`);

  return db
    .select({ one: sql`1` })
    .from(settled)
    .where(
      and(
        eq(settled.threadId, events.threadId),
        sql`${settled.itemKind} = 'backgroundTask'`,
        eq(settled.itemId, events.itemId),
        eq(settled.type, completedType),
        notExists(
          selectBackgroundTaskReopeningAfter(db, {
            aliasName: `${aliasPrefix}_reopening`,
            settlement: settled,
          }),
        ),
      ),
    );
}

function listOpenBackgroundTaskItemRows(
  db: DbQueryConnection,
  args: {
    aliasPrefix: string;
    from: typeof events | SQL;
    joinEnvironments: boolean;
    orderBy: AnySQLiteColumn[];
    scopeFilter: SQL | undefined;
  },
): OpenBackgroundTaskItemRow[] {
  const startedType = "item/started" satisfies ThreadEventType;
  const progressType = "item/backgroundTask/progress" satisfies ThreadEventType;

  const base = db
    .select({
      data: sql<string>`${events.data}`,
      environmentId: sql<string | null>`${threads.environmentId}`,
      itemId: sql<string | null>`${events.itemId}`,
      providerThreadId: sql<string | null>`${events.providerThreadId}`,
      threadId: sql<string>`${events.threadId}`,
    })
    .from(args.from)
    .innerJoin(threads, eq(events.threadId, threads.id));

  const joined = args.joinEnvironments
    ? base.innerJoin(environments, eq(threads.environmentId, environments.id))
    : base;

  const rows = joined
    .where(
      and(
        args.scopeFilter,
        sql`${events.itemKind} = 'backgroundTask'`,
        inArray(events.type, [startedType, progressType]),
        isNotNull(events.itemId),
        notExists(selectStandingBackgroundTaskSettlement(db, args.aliasPrefix)),
        sql`${events.sequence} = (
          SELECT MAX(latest.sequence)
          FROM events latest
          WHERE latest.thread_id = ${events.threadId}
            AND latest.item_id = ${events.itemId}
            AND latest.type IN (${startedType}, ${progressType})
        )`,
      ),
    )
    .orderBy(...args.orderBy)
    .all();

  return rows.flatMap((row) =>
    row.itemId === null ? [] : [{ ...row, itemId: row.itemId }],
  );
}

export function listOpenBackgroundTaskItemRowsForHost(
  db: DbQueryConnection,
  args: ListOpenBackgroundTaskItemRowsForHostArgs,
): OpenBackgroundTaskItemRow[] {
  return queryInSqliteVariableBatches({
    dedupeKey: (threadId) => threadId,
    fixedVariableCount: 6,
    values: listRuntimeHostThreadIds(db, args),
    variableCountPerValue: 1,
    queryBatch: (threadIds) =>
      listOpenBackgroundTaskItemRows(db, {
        aliasPrefix: "host_background_task",
        from: sql`${events} INDEXED BY events_background_task_thread_type_item_sequence_idx`,
        joinEnvironments: false,
        orderBy: [events.threadId, events.itemId],
        scopeFilter: inArray(events.threadId, threadIds),
      }),
  });
}

export function listOpenBackgroundTaskItemRowsForThread(
  db: DbQueryConnection,
  args: ListOpenBackgroundTaskItemRowsForThreadArgs,
): OpenBackgroundTaskItemRow[] {
  return listOpenBackgroundTaskItemRows(db, {
    aliasPrefix: "thread_background_task",
    from: sql`${events} INDEXED BY events_background_task_thread_type_item_sequence_idx`,
    joinEnvironments: false,
    orderBy: [events.itemId],
    scopeFilter: eq(events.threadId, args.threadId),
  });
}
