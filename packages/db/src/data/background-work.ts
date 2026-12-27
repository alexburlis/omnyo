import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  max,
  notExists,
  or,
  placeholder,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import type {
  ThreadEventItemType,
  ThreadEventType,
  ThreadStatus,
} from "@omnyo/domain";
import {
  LOCAL_AGENT_TASK_TYPE,
  LOCAL_BASH_TASK_TYPE,
  LOCAL_SUBAGENT_TASK_TYPE,
  LOCAL_WORKFLOW_TASK_TYPE,
} from "@omnyo/domain";
import { prepareCachedQuery, type DbQueryConnection } from "../connection.js";
import {
  environments,
  events,
  threadHistoryEpochs,
  threads,
} from "../schema.js";
import { storedEventRowFields, type StoredEventRow } from "./events.js";
import { queryInSqliteVariableBatches } from "./sqlite-variable-batches.js";
import {
  listRuntimeHostThreadIds,
  liveThreads,
  type RunningThreadRow,
} from "./threads.js";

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

export interface ListLatestBackgroundTaskStateRowsByItemIdsArgs {
  beforeSequence?: number;
  itemIds: readonly string[];
  threadId: string;
}

export interface ListLatestOpenBackgroundTaskStateRowsForThreadArgs {
  beforeSequence?: number;
  threadId: string;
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

type ActiveBackgroundTaskKind =
  | "activeWorkflowCount"
  | "activeBackgroundAgentCount"
  | "activeBackgroundCommandCount";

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

interface ThreadEventStamp {
  rewriteEpoch: string;
  highWaterSequence: number;
}

interface ThreadBackgroundWorkMemo extends ThreadEventStamp {
  activeCounts?: {
    activeSubagentCount: number;
    activeTaskByItemId: Map<string, ActiveBackgroundTask>;
    highWaterSequence: number;
  };
  updateWork?: {
    highWaterSequence: number;
    openWork: Set<string>;
  };
}

const ACTIVE_BACKGROUND_TASK_KIND_BY_TASK_TYPE: ReadonlyMap<
  string,
  ActiveBackgroundTaskKind
> = new Map([
  [LOCAL_WORKFLOW_TASK_TYPE, "activeWorkflowCount"],
  [LOCAL_AGENT_TASK_TYPE, "activeBackgroundAgentCount"],
  [LOCAL_SUBAGENT_TASK_TYPE, "activeBackgroundAgentCount"],
  [LOCAL_BASH_TASK_TYPE, "activeBackgroundCommandCount"],
]);

const BACKGROUND_TASK_EVENT_PREDICATE = sql.raw(
  `item_kind = '${"backgroundTask" satisfies ThreadEventItemType}' AND item_id IS NOT NULL AND type IN ('${"item/started" satisfies ThreadEventType}', '${"item/backgroundTask/progress" satisfies ThreadEventType}', '${"item/backgroundTask/completed" satisfies ThreadEventType}')`,
);

const UPDATE_WORK_ITEM_EVENT_TYPES = sql.raw(
  "'item/started', 'item/completed', 'item/backgroundTask/progress', 'item/backgroundTask/completed', 'item/delegation/progress', 'item/delegation/completed'",
);

const UPDATE_ACTIVE_THREAD_STATUSES: readonly ThreadStatus[] = [
  "starting",
  "active",
  "stopping",
];

const threadBackgroundWorkMemos = new WeakMap<
  DbQueryConnection,
  Map<string, ThreadBackgroundWorkMemo>
>();

function getThreadMemoMap(
  db: DbQueryConnection,
): Map<string, ThreadBackgroundWorkMemo> {
  let memos = threadBackgroundWorkMemos.get(db);

  if (memos === undefined) {
    memos = new Map();
    threadBackgroundWorkMemos.set(db, memos);
  }

  return memos;
}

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

export function listLatestBackgroundTaskStateRowsByItemIds(
  db: DbConnectionCompat,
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

type DbConnectionCompat = DbQueryConnection;

export function listLatestOpenBackgroundTaskStateRowsForThread(
  db: DbQueryConnection,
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

function selectBackgroundTaskReopeningAfter(
  db: DbQueryConnection,
  args: {
    aliasName: string;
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
        or(
          eq(reopening.type, startedType),
          sql`json_extract(${reopening.data}, '$.item.status') = 'pending'`,
        ),
      ),
    );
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
    orderBy: AnySQLiteColumn[];
    scopeFilter: SQL;
  },
): OpenBackgroundTaskItemRow[] {
  const startedType = "item/started" satisfies ThreadEventType;
  const progressType = "item/backgroundTask/progress" satisfies ThreadEventType;

  const latest = sql`(
    SELECT thread_id, MAX(sequence) AS sequence
    FROM events INDEXED BY events_background_task_thread_type_item_sequence_idx
    WHERE ${args.scopeFilter}
      AND item_kind = 'backgroundTask'
      AND item_id IS NOT NULL
      AND type IN (${startedType}, ${progressType})
    GROUP BY thread_id, item_id
  ) latest_task`;

  const rows = db
    .select({
      data: events.data,
      environmentId: threads.environmentId,
      itemId: events.itemId,
      providerThreadId: events.providerThreadId,
      threadId: events.threadId,
    })
    .from(latest)
    .innerJoin(
      events,
      sql`${events.threadId} = latest_task.thread_id AND ${events.sequence} = latest_task.sequence`,
    )
    .innerJoin(threads, eq(events.threadId, threads.id))
    .where(
      and(
        notExists(selectStandingBackgroundTaskSettlement(db, args.aliasPrefix)),

        // INVARIANT: Progress always carries a background task. Only a later start can reuse its ID for another kind.
        sql`NOT EXISTS (
          SELECT 1 FROM events later INDEXED BY events_item_lifecycle_thread_item_sequence_idx
          WHERE later.thread_id = ${events.threadId}
            AND later.item_id = ${events.itemId}
            AND later.sequence > ${events.sequence}
            AND later.type IN ('item/started', 'item/completed', 'item/backgroundTask/completed')
            AND later.type = 'item/started'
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
    orderBy: [events.itemId],
    scopeFilter: eq(events.threadId, args.threadId),
  });
}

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
        AND started.type IN ('item/started', 'item/completed', 'item/backgroundTask/progress', 'item/backgroundTask/completed', 'item/delegation/progress', 'item/delegation/completed')
        AND started.type = 'item/started'
        AND started.item_kind IN ('agentMessage', 'plan', 'backgroundTask', 'delegation', 'toolCall')
        AND started.item_kind = 'delegation'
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

function ensureThreadMemo(
  memos: Map<string, ThreadBackgroundWorkMemo>,
  threadId: string,
  stamp: ThreadEventStamp,
): ThreadBackgroundWorkMemo {
  const existing = memos.get(threadId);

  if (existing !== undefined && existing.rewriteEpoch === stamp.rewriteEpoch) {
    existing.highWaterSequence = stamp.highWaterSequence;

    return existing;
  }

  const fresh: ThreadBackgroundWorkMemo = { ...stamp };
  memos.set(threadId, fresh);

  return fresh;
}

function refreshActiveCounts(
  db: DbQueryConnection,
  threadId: string,
  stamp: ThreadEventStamp,
  memo: ThreadBackgroundWorkMemo,
) {
  const prev = memo.activeCounts;

  if (
    prev !== undefined &&
    prev.highWaterSequence === stamp.highWaterSequence
  ) {
    return prev;
  }

  const appended =
    prev !== undefined && prev.highWaterSequence < stamp.highWaterSequence;

  const activeTaskByItemId = appended
    ? prev.activeTaskByItemId
    : new Map<string, ActiveBackgroundTask>();

  const states: BackgroundTaskItemState[] = appended
    ? prepareCachedQuery(db, prepareBackgroundTaskItemStatesAfterSequence).all({
        threadId,
        afterSequence: prev.highWaterSequence,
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

  const next = {
    highWaterSequence: stamp.highWaterSequence,
    activeSubagentCount: countActiveSubagents(
      pendingDelegationIds,
      activeTaskByItemId.values(),
    ),
    activeTaskByItemId,
  };

  memo.activeCounts = next;

  return next;
}

export function listActiveBackgroundTaskCountsByThreadIds(
  db: DbQueryConnection,
  args: ListActiveBackgroundTaskCountsByThreadIdsArgs,
): ActiveBackgroundTaskCountRow[] {
  const memos = getThreadMemoMap(db);
  const threadIds = new Set(args.threadIds);
  const stamps = readThreadEventStamps(db, threadIds);
  const rows: ActiveBackgroundTaskCountRow[] = [];

  for (const threadId of threadIds) {
    const stamp = stamps.get(threadId);

    if (stamp === undefined) {
      memos.delete(threadId);
      continue;
    }

    const memo = ensureThreadMemo(memos, threadId, stamp);
    const active = refreshActiveCounts(db, threadId, stamp, memo);

    if (
      active.activeTaskByItemId.size === 0 &&
      active.activeSubagentCount === 0
    ) {
      continue;
    }

    const row: ActiveBackgroundTaskCountRow = {
      threadId,
      activeWorkflowCount: 0,
      activeBackgroundAgentCount: 0,
      activeBackgroundCommandCount: 0,
      activeSubagentCount: active.activeSubagentCount,
    };

    for (const task of active.activeTaskByItemId.values()) row[task.kind] += 1;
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

function threadUpdateItemWork(kind: "backgroundTask" | "delegation") {
  const background = kind === "backgroundTask";
  const itemKind = sql.raw(background ? "'backgroundTask'" : "'delegation'");

  const sourceIndex = sql.raw(
    background
      ? "events_background_task_thread_type_item_sequence_idx"
      : "events_thread_type_item_kind_sequence_idx",
  );

  const newerIndex = sql.raw(
    background
      ? "events_background_task_thread_type_item_sequence_idx"
      : "events_delegating_item_lookup_idx",
  );

  const newerKind = background
    ? sql`newer_work.item_kind = 'backgroundTask'`
    : sql`newer_work.item_kind IN ('toolCall', 'delegation') AND newer_work.item_kind = 'delegation'`;

  return {
    source: sql`events update_work INDEXED BY ${sourceIndex}`,
    predicate: sql`update_work.item_kind IN ('agentMessage', 'plan', 'backgroundTask', 'delegation', 'toolCall')
      AND update_work.item_kind = ${itemKind}
      AND update_work.item_id IS NOT NULL
      AND update_work.type IN (${UPDATE_WORK_ITEM_EVENT_TYPES})
      AND NOT EXISTS (
        SELECT 1 FROM events newer_work INDEXED BY ${newerIndex}
        WHERE newer_work.thread_id = update_work.thread_id
          AND newer_work.item_id = update_work.item_id
          AND ${newerKind}
          AND newer_work.sequence > update_work.sequence
          AND newer_work.type IN (${UPDATE_WORK_ITEM_EVENT_TYPES})
      )
      AND json_extract(update_work.data, '$.item.status') = 'pending'`,
  };
}

function threadUpdateChildTurnWork() {
  return {
    source: sql`events update_work INDEXED BY events_thread_type_sequence_idx`,
    predicate: sql`update_work.type = 'turn/started'
      AND update_work.parent_tool_call_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM events completed_turn INDEXED BY events_thread_turn_type_item_sequence_idx
        WHERE completed_turn.thread_id = update_work.thread_id
          AND completed_turn.turn_id = update_work.turn_id
          AND completed_turn.type = 'turn/completed'
          AND completed_turn.sequence > update_work.sequence
      )`,
  };
}

function selectThreadUpdateWork(
  db: DbQueryConnection,
  threadId: string,
  { source, predicate }: ReturnType<typeof threadUpdateChildTurnWork>,
) {
  return db
    .select({
      data: sql<string>`update_work.data`,
      providerThreadId: sql<string | null>`update_work.provider_thread_id`,
      turnId: sql<string | null>`update_work.turn_id`,
      parentToolCallId: sql<string | null>`update_work.parent_tool_call_id`,
      itemKind: sql<string | null>`update_work.item_kind`,
      itemId: sql<string | null>`update_work.item_id`,
    })
    .from(source)
    .where(sql`update_work.thread_id = ${threadId} AND ${predicate}`);
}

export function listOpenThreadUpdateWorkRows(
  db: DbQueryConnection,
  threadId: string,
) {
  return selectThreadUpdateWork(
    db,
    threadId,
    threadUpdateItemWork("delegation"),
  )
    .unionAll(selectThreadUpdateWork(db, threadId, threadUpdateChildTurnWork()))
    .all();
}

function readOpenUpdateItems(
  db: DbQueryConnection,
  threadId: string,
  kind: "backgroundTask" | "delegation",
): string[] {
  const itemKind = sql.raw(
    kind === "backgroundTask" ? "'backgroundTask'" : "'delegation'",
  );

  const sourceIndex = sql.raw(
    kind === "backgroundTask"
      ? "events_background_task_thread_type_item_sequence_idx"
      : "events_thread_type_item_kind_sequence_idx",
  );

  const latest = sql`(
    SELECT MAX(sequence) AS sequence
    FROM events INDEXED BY ${sourceIndex}
    WHERE thread_id = ${threadId}
      AND item_kind IN ('agentMessage', 'plan', 'backgroundTask', 'delegation', 'toolCall')
      AND item_kind = ${itemKind}
      AND item_id IS NOT NULL
      AND type IN (${UPDATE_WORK_ITEM_EVENT_TYPES})
    GROUP BY item_id
  ) latest_update_work`;

  return db
    .select({ itemId: events.itemId })
    .from(latest)
    .innerJoin(
      events,
      and(
        eq(events.threadId, threadId),
        sql`${events.sequence} = latest_update_work.sequence`,
      ),
    )
    .where(sql`json_extract(${events.data}, '$.item.status') = 'pending'`)
    .all()
    .map(({ itemId }) => `${kind}:${itemId}`);
}

function readOpenUpdateWork(
  db: DbQueryConnection,
  threadId: string,
): Set<string> {
  return new Set([
    ...readOpenUpdateItems(db, threadId, "backgroundTask"),
    ...readOpenUpdateItems(db, threadId, "delegation"),
    ...selectThreadUpdateWork(db, threadId, threadUpdateChildTurnWork())
      .all()
      .map(({ turnId }) => `turn:${turnId}`),
  ]);
}

function applyUpdateWorkAppendedAfter(
  db: DbQueryConnection,
  threadId: string,
  afterSequence: number,
  openWork: Set<string>,
): void {
  const appended = db
    .select({
      type: events.type,
      itemKind: events.itemKind,
      itemId: events.itemId,
      turnId: events.turnId,
      parentToolCallId: events.parentToolCallId,
      itemStatus: sql<
        string | null
      >`CASE WHEN ${events.itemKind} IN ('backgroundTask', 'delegation') THEN json_extract(${events.data}, '$.item.status') END`,
    })
    .from(events)
    .where(
      and(
        eq(events.threadId, threadId),
        gt(events.sequence, afterSequence),
        sql`(${events.type} IN ('turn/started', 'turn/completed')
          OR (${events.itemKind} IN ('backgroundTask', 'delegation')
            AND ${events.itemId} IS NOT NULL
            AND ${events.type} IN (${UPDATE_WORK_ITEM_EVENT_TYPES})))`,
      ),
    )
    .orderBy(asc(events.sequence))
    .all();

  for (const event of appended) {
    if (event.type === "turn/started") {
      if (event.parentToolCallId !== null) openWork.add(`turn:${event.turnId}`);
    } else if (event.type === "turn/completed") {
      if (event.turnId !== null) openWork.delete(`turn:${event.turnId}`);
    } else if (event.itemStatus === "pending") {
      openWork.add(`${event.itemKind}:${event.itemId}`);
    } else {
      openWork.delete(`${event.itemKind}:${event.itemId}`);
    }
  }
}

function threadHasOpenUpdateWork(
  db: DbQueryConnection,
  thread: { id: string; rewriteEpoch: string; highWaterSequence: number },
): boolean {
  const memos = getThreadMemoMap(db);

  const memo = ensureThreadMemo(memos, thread.id, {
    rewriteEpoch: thread.rewriteEpoch,
    highWaterSequence: thread.highWaterSequence,
  });

  if (memo.updateWork === undefined) {
    const openWork = readOpenUpdateWork(db, thread.id);
    memo.updateWork = {
      highWaterSequence: thread.highWaterSequence,
      openWork,
    };

    return openWork.size > 0;
  }

  if (memo.updateWork.highWaterSequence !== thread.highWaterSequence) {
    applyUpdateWorkAppendedAfter(
      db,
      thread.id,
      memo.updateWork.highWaterSequence,
      memo.updateWork.openWork,
    );
    memo.updateWork.highWaterSequence = thread.highWaterSequence;
  }

  return memo.updateWork.openWork.size > 0;
}

export function hasThreadUpdateBackgroundWork(
  db: DbQueryConnection,
  threadId: string,
): boolean {
  const stamp = db
    .select({
      rewriteEpoch: threadHistoryEpochs.rewriteEpoch,
      highWaterSequence: threadHistoryEpochs.highWaterSequence,
    })
    .from(threadHistoryEpochs)
    .where(eq(threadHistoryEpochs.threadId, threadId))
    .get();

  return (
    stamp !== undefined &&
    threadHasOpenUpdateWork(db, { id: threadId, ...stamp })
  );
}

export function listThreadsWithUpdateActivity(
  db: DbQueryConnection,
  args: { hostId?: string; includeUnassigned?: boolean } = {},
): RunningThreadRow[] {
  return db
    .select({
      id: threads.id,
      hostId: environments.hostId,
      status: threads.status,
      rewriteEpoch: threadHistoryEpochs.rewriteEpoch,
      highWaterSequence: threadHistoryEpochs.highWaterSequence,
    })
    .from(threads)
    .leftJoin(environments, eq(environments.id, threads.environmentId))
    .innerJoin(
      threadHistoryEpochs,
      eq(threadHistoryEpochs.threadId, threads.id),
    )
    .where(
      and(
        or(
          inArray(threads.status, [...UPDATE_ACTIVE_THREAD_STATUSES]),
          and(liveThreads(), isNotNull(environments.id)),
        ),
        args.hostId === undefined
          ? undefined
          : or(
              eq(environments.hostId, args.hostId),
              args.includeUnassigned === true
                ? isNull(threads.environmentId)
                : undefined,
            ),
      ),
    )
    .orderBy(asc(threads.id))
    .all()
    .filter(
      (thread) =>
        UPDATE_ACTIVE_THREAD_STATUSES.includes(thread.status) ||
        threadHasOpenUpdateWork(db, thread),
    )
    .map(({ id, hostId }) => ({ id, hostId }));
}

export function primeThreadUpdateActivity(db: DbQueryConnection): void {
  listThreadsWithUpdateActivity(db);
}
