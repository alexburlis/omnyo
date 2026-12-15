import {
  canHydrateRetainedEventOutputRowsWithinDataByteLimit,
  events,
  findStoredEventRow as findStoredEventRowRecord,
  getLastStoredTurnRequestEvent,
  getLatestThreadOutputEventRow,
  getThread,
  getSingleThreadSpawnRequest,
  hydrateRetainedEventOutputRows,
  listStoredEventRows as listStoredEventRowRecords,
} from "@omnyo/db";
import { and, count, eq, inArray, sql } from "drizzle-orm";
import type {
  DbConnection,
  DbQueryConnection,
  StoredEventRow,
} from "@omnyo/db";
import { toRecord } from "@omnyo/domain/core-ui";
import { buildThreadEventRow, parseStoredThreadEvent } from "@omnyo/domain";
import { threadScope, turnScope } from "@omnyo/domain";
import type {
  ThreadEvent,
  ThreadEventRow,
  ThreadEventScope,
  ThreadEventType,
} from "@omnyo/domain";
import { ApiError } from "../../errors.js";

const THREAD_EVENT_RESPONSE_DATA_BYTE_LIMIT = 8 * 1024 * 1024;

type StoredEventPayloadRow = Pick<
  StoredEventRow,
  "data" | "sequence" | "threadId" | "type"
>;

interface ListThreadEventRowsArgs {
  afterSeq?: number;
  beforeSeq?: number;
  limit?: number;
  order?: "asc" | "desc";
  threadId: string;
  types?: readonly ThreadEventType[];
}

interface FindThreadEventArgs {
  afterSeq?: number;
  threadId: string;
  type: ThreadEventType;
}

export function parseStoredEventPayload(
  row: StoredEventPayloadRow,
): Record<string, unknown> {
  let data: unknown;

  try {
    data = JSON.parse(row.data);
  } catch {
    throw new ApiError(
      500,
      "internal_error",
      `Stored ${row.type} event #${row.sequence} for thread ${row.threadId} is not valid JSON`,
    );
  }

  const record = toRecord(data);

  if (!record) {
    throw new ApiError(
      500,
      "internal_error",
      `Stored ${row.type} event #${row.sequence} for thread ${row.threadId} is malformed`,
    );
  }

  return record;
}

function parseStoredEventScope(row: StoredEventRow): ThreadEventScope {
  switch (row.scopeKind) {
    case "thread":
      return threadScope();
    case "turn":
      if (row.turnId === null) {
        throw new ApiError(
          500,
          "internal_error",
          `Stored ${row.type} event #${row.sequence} for thread ${row.threadId} has turn scope without turn_id`,
        );
      }

      return turnScope(row.turnId);
    default:
      throw new ApiError(
        500,
        "internal_error",
        `Stored ${row.type} event #${row.sequence} for thread ${row.threadId} has invalid scope_kind`,
      );
  }
}

export function parseStoredEvent(row: StoredEventRow): ThreadEvent {
  return parseStoredThreadEvent({
    type: row.type,
    data: parseStoredEventPayload(row),
    threadId: row.threadId,
    providerThreadId: row.providerThreadId,
    scope: parseStoredEventScope(row),
  });
}

function parseStoredEventRow(row: StoredEventRow): ThreadEventRow {
  return buildThreadEventRow({
    id: row.id,
    scope: parseStoredEventScope(row),
    threadId: row.threadId,
    seq: row.sequence,
    createdAt: row.createdAt,
    event: parseStoredEvent(row),
  });
}

function hydrateRawThreadEventRows(
  db: DbConnection,
  rows: readonly StoredEventRow[],
): StoredEventRow[] {
  if (
    !canHydrateRetainedEventOutputRowsWithinDataByteLimit(
      db,
      rows,
      THREAD_EVENT_RESPONSE_DATA_BYTE_LIMIT,
    )
  ) {
    throw new ApiError(
      413,
      "event_data_too_large",
      "Event response exceeds the 8 MiB limit",
    );
  }

  return hydrateRetainedEventOutputRows(db, rows);
}

export function listThreadEventRows(
  db: DbConnection,
  args: ListThreadEventRowsArgs,
): ThreadEventRow[] {
  const rows = listStoredEventRowRecords(db, {
    afterSequence: args.afterSeq,
    beforeSequence: args.beforeSeq,
    limit: args.limit,
    order: args.order,
    threadId: args.threadId,
    types: args.types,
  });

  return hydrateRawThreadEventRows(db, rows).map((row) =>
    parseStoredEventRow(row),
  );
}

export function findThreadEvent(
  db: DbConnection,
  args: FindThreadEventArgs,
): ThreadEventRow | null {
  const row = findStoredEventRowRecord(db, {
    afterSequence: args.afterSeq,
    threadId: args.threadId,
    type: args.type,
  });

  if (!row) {
    return null;
  }

  const [hydrated] = hydrateRawThreadEventRows(db, [row]);

  return parseStoredEventRow(hydrated ?? row);
}

export function getLastThreadOutput(
  db: DbConnection,
  threadId: string,
): string | null {
  return outputText(getLatestThreadOutputEventRow(db, { threadId }));
}

function outputText(row: StoredEventRow | null): string | null {
  if (!row) return null;

  const eventRow = parseStoredEventRow(row);

  if (eventRow.type === "system/manager/user_message") {
    return eventRow.data.text.length > 0 ? eventRow.data.text : null;
  }

  if (
    eventRow.type === "item/completed" &&
    eventRow.data.item.type === "agentMessage" &&
    eventRow.data.item.text.length > 0
  ) {
    return eventRow.data.item.text;
  }

  return null;
}

/** Release authority comes from a single-use chat's original accepted and completed turn. */
export function readBoundThreadOutput(
  db: DbQueryConnection,
  threadId: string,
  environmentId = getThread(db, threadId)?.environmentId ?? null,
) {
  const row = getLatestThreadOutputEventRow(db, { threadId });
  const output = outputText(row);
  const unbound = { output, turnRequestSequence: null };

  if (
    row?.type !== "item/completed" ||
    !row.turnId ||
    row.parentToolCallId !== null ||
    !environmentId ||
    !output
  )
    return unbound;
  const request = getSingleThreadSpawnRequest(db, threadId);

  if (
    !request ||
    request.environmentId !== environmentId ||
    row.sequence <= request.sequence
  )
    return unbound;
  const { requestId } = request;

  const boundaries = listStoredEventRowRecords(db, {
    threadId,
    afterSequence: request.sequence,
    order: "asc",
    limit: 4,
    types: ["turn/started", "turn/input/accepted", "turn/completed"],
  });

  const accepted = boundaries.find(
    (entry) => entry.type === "turn/input/accepted",
  );

  const ended = boundaries.at(-1);

  if (
    boundaries.length !== 3 ||
    boundaries[0]?.type !== "turn/started" ||
    boundaries.some(
      (entry) =>
        entry.turnId !== row.turnId ||
        entry.providerThreadId !== row.providerThreadId,
    ) ||
    accepted === undefined ||
    accepted.sequence >= row.sequence ||
    typeof requestId !== "string" ||
    !requestId ||
    JSON.parse(accepted.data).clientRequestId !== requestId ||
    ended?.type !== "turn/completed" ||
    ended.sequence <= row.sequence ||
    JSON.parse(ended.data).status !== "completed"
  )
    return unbound;

  const sequences = [
    ...boundaries.map((entry) => entry.sequence),
    row.sequence,
  ];

  // INVARIANT: Check only the four known thread sequences, even in a large environment.
  const matching = db
    .select({ count: count() })
    .from(sql`${events} INDEXED BY events_thread_sequence_idx`)
    .where(
      and(
        eq(events.threadId, threadId),
        eq(events.environmentId, environmentId),
        inArray(events.sequence, sequences),
      ),
    )
    .get();

  if (matching?.count !== sequences.length) return unbound;

  return { output, turnRequestSequence: request.sequence };
}

export function getLastThreadErrorMessage(
  db: DbConnection,
  threadId: string,
): string | null {
  const [row] = listStoredEventRowRecords(db, {
    afterSequence: getLastStoredTurnRequestEvent(db, threadId)?.sequence ?? 0,
    limit: 1,
    order: "desc",
    threadId,
    types: ["system/error", "provider/error"],
  });

  if (!row) return null;

  const eventRow = parseStoredEventRow(row);

  switch (eventRow.type) {
    case "system/error":
      return eventRow.data.message;
    case "provider/error": {
      const text = eventRow.data.detail ?? eventRow.data.message;
      const info = eventRow.data.errorInfo;

      if (info === undefined) return text;

      const facts = [
        info.category,
        info.httpStatusCode === null ? null : `HTTP ${info.httpStatusCode}`,
        info.providerCode,
      ].filter((fact) => fact !== null);

      return `${text} (${facts.join(", ")})`;
    }

    default:
      return null;
  }
}
