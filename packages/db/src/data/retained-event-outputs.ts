import { promisify } from "node:util";
import { zstdCompress, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { and, eq, gt, inArray, lte, sql } from "drizzle-orm";
import {
  parseLegacyImageGenerationCompletion,
  type ThreadEventItemType,
  type ThreadEventType,
} from "@omnyo/domain";
import { sliceUtf16HeadAndTail } from "@omnyo/domain/text-utils";
import { getSqliteClient, type DbQueryConnection } from "../connection.js";
import {
  COMPLETED_EVENT_OUTPUT_RETAINED_HEAD_CHARS,
  COMPLETED_EVENT_OUTPUT_RETAINED_TAIL_CHARS,
  COMPLETED_EVENT_OUTPUT_RETENTION_MS,
  COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS,
  RETAINED_EVENT_OUTPUT_TARGETS,
  type RetainedEventOutputPath,
  type RetainedEventOutputTarget,
} from "../retained-event-output.js";
import { events, retainedEventOutputs } from "../schema.js";
import { queryInSqliteVariableBatches } from "./sqlite-variable-batches.js";

const COMPLETED_EVENT_OUTPUT_TRUNCATION_MARKER =
  "\n\n[... output truncated by retention policy; showing beginning and end ...]\n\n";

interface PreparedRetainedEventOutput {
  expiresAt: number;
  outputPath: RetainedEventOutputPath;
  value: string;
  encodedValue?: string;
}

interface TruncatedOutput {
  retainedHeadLength: number;
  retainedTailLength: number;
  value: string;
}

export interface PreparedCompletedEventOutputData {
  data: string;
  retainedOutput: PreparedRetainedEventOutput | null;
}

export const DEFAULT_RETAINED_EVENT_OUTPUTS_MAX_BYTES = 256 * 1024 * 1024;

interface PrepareCompletedEventOutputDataArgs {
  createdAt: number;
  data: string;
  itemKind: ThreadEventItemType | null;
  retentionMs?: number;
  type: ThreadEventType;
}

interface InsertPreparedRetainedEventOutputArgs {
  eventId: string;
  output: PreparedRetainedEventOutput;
  threadId: string;
}

interface CopyRetainedEventOutputArgs {
  copiedAt: number;
  sourceEventId: string;
  targetEventId: string;
  targetThreadId: string;
}

interface HydratableStoredEventRow {
  data: string;
  id: string;
  type: ThreadEventType;
}

interface RetainedEventOutputHydrationRow {
  encodedValue: string;
  eventId: string;
  outputPath: RetainedEventOutputPath;
}

interface RetainedEventOutputSizeRow {
  eventId: string;
  outputPath: RetainedEventOutputPath;
  valueBytes: number;
}

interface DeleteExpiredRetainedEventOutputsArgs {
  expiredAtOrBefore: number;
  limit: number;
}

export interface DeleteExpiredRetainedEventOutputsResult {
  deleted: number;
  deletedBytes: number;
  threadIds: string[];
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function targetForItemKind(
  itemKind: ThreadEventItemType | null,
): RetainedEventOutputTarget | null {
  return (
    RETAINED_EVENT_OUTPUT_TARGETS.find(
      (target) => target.itemKind === itemKind,
    ) ?? null
  );
}

function truncateOutput(value: string): TruncatedOutput {
  const { head, tail } = sliceUtf16HeadAndTail(
    value,
    COMPLETED_EVENT_OUTPUT_RETAINED_HEAD_CHARS,
    COMPLETED_EVENT_OUTPUT_RETAINED_TAIL_CHARS,
  );

  return {
    retainedHeadLength: head.length,
    retainedTailLength: tail.length,
    value: head + COMPLETED_EVENT_OUTPUT_TRUNCATION_MARKER + tail,
  };
}

function prepareRetainedOutputData(args: {
  createdAt: number;
  data: string;
  item: Record<string, unknown>;
  outputPath: RetainedEventOutputPath;
  payload: Record<string, unknown>;
  retentionMs?: number;
}): PreparedCompletedEventOutputData {
  const value = args.item[args.outputPath];

  if (
    typeof value !== "string" ||
    value.length <= COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS
  ) {
    return { data: args.data, retainedOutput: null };
  }

  const existingTruncation = args.item.truncation;

  if (
    isJsonObject(existingTruncation) &&
    existingTruncation[args.outputPath] !== undefined
  ) {
    return { data: args.data, retainedOutput: null };
  }

  const retentionMs = Math.max(
    0,
    args.retentionMs ?? COMPLETED_EVENT_OUTPUT_RETENTION_MS,
  );

  const expiresAt = args.createdAt + retentionMs;
  const truncation = isJsonObject(existingTruncation) ? existingTruncation : {};
  const preview = truncateOutput(value);
  args.item[args.outputPath] = preview.value;
  truncation[args.outputPath] = {
    originalLength: value.length,
    retainedHeadLength: preview.retainedHeadLength,
    retainedTailLength: preview.retainedTailLength,
    truncatedAt: expiresAt,
  };
  args.item.truncation = truncation;

  return {
    data: JSON.stringify(args.payload),
    retainedOutput: {
      expiresAt,
      outputPath: args.outputPath,
      value,
    },
  };
}

export function prepareCompletedEventOutputData(
  args: PrepareCompletedEventOutputDataArgs,
): PreparedCompletedEventOutputData {
  const target =
    args.type === "item/completed" ? targetForItemKind(args.itemKind) : null;

  if (
    target === null ||
    args.data.length <= COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS
  ) {
    return { data: args.data, retainedOutput: null };
  }

  let payload: unknown;

  try {
    payload = JSON.parse(args.data);
  } catch {
    return { data: args.data, retainedOutput: null };
  }

  if (!isJsonObject(payload) || !isJsonObject(payload.item)) {
    return { data: args.data, retainedOutput: null };
  }

  const item = payload.item;

  if (item.type !== target.itemKind) {
    return { data: args.data, retainedOutput: null };
  }

  return prepareRetainedOutputData({
    createdAt: args.createdAt,
    data: args.data,
    item,
    outputPath: target.outputPath,
    payload,
    ...(args.retentionMs !== undefined
      ? { retentionMs: args.retentionMs }
      : {}),
  });
}

export function prepareLegacyImageGenerationOutputData(args: {
  createdAt: number;
  data: string;
  retentionMs?: number;
}): PreparedCompletedEventOutputData {
  let payload: unknown;

  try {
    payload = JSON.parse(args.data);
  } catch {
    return { data: args.data, retainedOutput: null };
  }

  const imageGeneration = parseLegacyImageGenerationCompletion(payload);

  if (!isJsonObject(payload) || imageGeneration === null) {
    return { data: args.data, retainedOutput: null };
  }

  return prepareRetainedOutputData({
    createdAt: args.createdAt,
    data: args.data,
    item: imageGeneration.item,
    outputPath: "result",
    payload,
    ...(args.retentionMs !== undefined
      ? { retentionMs: args.retentionMs }
      : {}),
  });
}

const zstdCompressAsync = promisify(zstdCompress);

const RETAINED_OUTPUT_COMPRESSION_MIN_CHARS = 512;

const RETAINED_OUTPUT_ZSTD_ENCODING = "zstd-b64";

function encodeRetainedOutputValue(value: string): string {
  const rawJson = JSON.stringify(value);

  if (rawJson.length < RETAINED_OUTPUT_COMPRESSION_MIN_CHARS) {
    return rawJson;
  }

  const rawBytes = Buffer.byteLength(rawJson, "utf8");
  const compressed = zstdCompressSync(Buffer.from(rawJson, "utf8"));

  const envelope = JSON.stringify({
    __omnyoEncoding: RETAINED_OUTPUT_ZSTD_ENCODING,
    jsonBytes: rawBytes,
    data: compressed.toString("base64"),
  });

  return Buffer.byteLength(envelope, "utf8") < rawBytes ? envelope : rawJson;
}

async function encodeRetainedOutputValueAsync(value: string): Promise<string> {
  const rawJson = JSON.stringify(value);

  if (rawJson.length < RETAINED_OUTPUT_COMPRESSION_MIN_CHARS) {
    return rawJson;
  }

  const rawBytes = Buffer.byteLength(rawJson, "utf8");
  const compressed = await zstdCompressAsync(Buffer.from(rawJson, "utf8"));

  const envelope = JSON.stringify({
    __omnyoEncoding: RETAINED_OUTPUT_ZSTD_ENCODING,
    jsonBytes: rawBytes,
    data: compressed.toString("base64"),
  });

  return Buffer.byteLength(envelope, "utf8") < rawBytes ? envelope : rawJson;
}

export async function prepareCompletedEventOutputDataAsync(
  args: PrepareCompletedEventOutputDataArgs,
): Promise<PreparedCompletedEventOutputData> {
  const prepared = prepareCompletedEventOutputData(args);

  if (prepared.retainedOutput === null) {
    return prepared;
  }

  return {
    data: prepared.data,
    retainedOutput: {
      ...prepared.retainedOutput,
      encodedValue: await encodeRetainedOutputValueAsync(
        prepared.retainedOutput.value,
      ),
    },
  };
}

export function insertPreparedRetainedEventOutput(
  db: DbQueryConnection,
  args: InsertPreparedRetainedEventOutputArgs,
): void {
  db.insert(retainedEventOutputs)
    .values({
      eventId: args.eventId,
      expiresAt: args.output.expiresAt,
      outputPath: args.output.outputPath,
      threadId: args.threadId,
      value:
        args.output.encodedValue ??
        encodeRetainedOutputValue(args.output.value),
    })
    .onConflictDoNothing()
    .run();
}

export function copyRetainedEventOutput(
  db: DbQueryConnection,
  args: CopyRetainedEventOutputArgs,
): void {
  db.run(sql`INSERT INTO retained_event_outputs
    (event_id, thread_id, output_path, value, expires_at)
    SELECT
      ${args.targetEventId},
      ${args.targetThreadId},
      output_path,
      value,
      expires_at
    FROM retained_event_outputs
    WHERE event_id = ${args.sourceEventId}
      AND expires_at > ${args.copiedAt}`);
}

function decodeRetainedOutputValue(encodedValue: string): string {
  const value: unknown = JSON.parse(encodedValue);

  if (typeof value === "string") {
    return value;
  }

  if (
    isJsonObject(value) &&
    value.__omnyoEncoding === RETAINED_OUTPUT_ZSTD_ENCODING &&
    typeof value.data === "string"
  ) {
    const decompressed = zstdDecompressSync(
      Buffer.from(value.data, "base64"),
    ).toString("utf8");

    const decoded: unknown = JSON.parse(decompressed);

    if (typeof decoded === "string") {
      return decoded;
    }
  }

  throw new Error("Retained output value is not an encoded string");
}

function hydratableOutputItem(
  row: HydratableStoredEventRow,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (row.type === "item/completed" && isJsonObject(payload.item)) {
    return payload.item;
  }

  if (
    row.type === "provider/unhandled" &&
    payload.rawType === "item/completed" &&
    isJsonObject(payload.rawEvent) &&
    payload.rawEvent.method === "item/completed" &&
    isJsonObject(payload.rawEvent.params) &&
    isJsonObject(payload.rawEvent.params.item) &&
    payload.rawEvent.params.item.type === "imageGeneration"
  ) {
    return payload.rawEvent.params.item;
  }

  throw new Error("Retained output event payload has no hydratable item");
}

function hydrateEventData(
  row: HydratableStoredEventRow,
  output: RetainedEventOutputHydrationRow,
): string {
  const payload: unknown = JSON.parse(row.data);

  if (!isJsonObject(payload)) {
    throw new Error("Retained output event payload is not an object");
  }

  const item = hydratableOutputItem(row, payload);
  item[output.outputPath] = decodeRetainedOutputValue(output.encodedValue);
  removeOutputTruncation(item, output.outputPath);

  return JSON.stringify(payload);
}

function removeOutputTruncation(
  item: Record<string, unknown>,
  outputPath: RetainedEventOutputPath,
): void {
  const truncation = item.truncation;

  if (isJsonObject(truncation)) {
    delete truncation[outputPath];

    if (Object.keys(truncation).length === 0) {
      delete item.truncation;
    }
  }
}

export function hydrateRetainedEventOutputRows<
  TRow extends HydratableStoredEventRow,
>(
  db: DbQueryConnection,
  rows: readonly TRow[],
  now: number = Date.now(),
): TRow[] {
  if (rows.length === 0) {
    return [];
  }

  const outputs = queryInSqliteVariableBatches({
    dedupeKey: (eventId) => eventId,
    fixedVariableCount: 1,
    variableCountPerValue: 1,
    values: rows.map((row) => row.id),
    queryBatch: (batch) =>
      db
        .select({
          encodedValue: retainedEventOutputs.value,
          eventId: retainedEventOutputs.eventId,
          outputPath: retainedEventOutputs.outputPath,
        })
        .from(retainedEventOutputs)
        .where(
          and(
            inArray(retainedEventOutputs.eventId, [...batch]),
            gt(retainedEventOutputs.expiresAt, now),
          ),
        )
        .all(),
  });

  if (outputs.length === 0) {
    return [...rows];
  }

  const outputsByEventId = new Map(
    outputs.map((output) => [output.eventId, output]),
  );

  return rows.map((row) => {
    const output = outputsByEventId.get(row.id);

    return output ? { ...row, data: hydrateEventData(row, output) } : row;
  });
}

function listRetainedEventOutputSizes(
  db: DbQueryConnection,
  eventIds: readonly string[],
  now: number,
): RetainedEventOutputSizeRow[] {
  return queryInSqliteVariableBatches({
    dedupeKey: (eventId) => eventId,
    fixedVariableCount: 1,
    variableCountPerValue: 1,
    values: eventIds,
    queryBatch: (batch) =>
      db
        .select({
          eventId: retainedEventOutputs.eventId,
          outputPath: retainedEventOutputs.outputPath,
          valueBytes: sql<number>`CASE WHEN substr(${retainedEventOutputs.value}, 1, 1) = '{' AND json_valid(${retainedEventOutputs.value}) AND json_extract(${retainedEventOutputs.value}, '$.__omnyoEncoding') = 'zstd-b64' THEN CAST(COALESCE(json_extract(${retainedEventOutputs.value}, '$.jsonBytes'), octet_length(${retainedEventOutputs.value})) AS INTEGER) ELSE octet_length(${retainedEventOutputs.value}) END`,
        })
        .from(retainedEventOutputs)
        .where(
          and(
            inArray(retainedEventOutputs.eventId, [...batch]),
            gt(retainedEventOutputs.expiresAt, now),
          ),
        )
        .all(),
  });
}

function retainedOutputSizeTotal(
  sizes: readonly RetainedEventOutputSizeRow[],
  rowCountsByEventId: ReadonlyMap<string, number>,
): number {
  return sizes.reduce(
    (total, size) =>
      total + size.valueBytes * (rowCountsByEventId.get(size.eventId) ?? 0),
    0,
  );
}

function hydratedEventDataBaseBytes(
  row: HydratableStoredEventRow,
  outputPath: RetainedEventOutputPath,
): number {
  const payload: unknown = JSON.parse(row.data);

  if (!isJsonObject(payload)) {
    throw new Error("Retained output event payload is not an object");
  }

  const item = hydratableOutputItem(row, payload);
  item[outputPath] = "";
  removeOutputTruncation(item, outputPath);

  return Buffer.byteLength(JSON.stringify(payload)) - 2;
}

function projectedHydratedDataBytes<TRow extends HydratableStoredEventRow>(
  rows: readonly TRow[],
  sizes: readonly RetainedEventOutputSizeRow[],
): number {
  const sizesByEventId = new Map(sizes.map((size) => [size.eventId, size]));

  return rows.reduce((total, row) => {
    const size = sizesByEventId.get(row.id);

    if (!size) {
      return total + Buffer.byteLength(row.data);
    }

    return (
      total + hydratedEventDataBaseBytes(row, size.outputPath) + size.valueBytes
    );
  }, 0);
}

export function canHydrateRetainedEventOutputRowsWithinDataByteLimit<
  TRow extends HydratableStoredEventRow,
>(
  db: DbQueryConnection,
  rows: readonly TRow[],
  maxDataBytes: number,
  now: number = Date.now(),
): boolean {
  if (rows.length === 0) {
    return true;
  }

  const storedDataBytes = rows.reduce(
    (total, row) => total + Buffer.byteLength(row.data),
    0,
  );

  if (storedDataBytes > maxDataBytes) {
    return false;
  }

  const rowCountsByEventId = new Map<string, number>();

  for (const row of rows) {
    rowCountsByEventId.set(row.id, (rowCountsByEventId.get(row.id) ?? 0) + 1);
  }

  const eventIds = [...rowCountsByEventId.keys()];
  const sizes = listRetainedEventOutputSizes(db, eventIds, now);

  if (sizes.length === 0) {
    return true;
  }

  if (retainedOutputSizeTotal(sizes, rowCountsByEventId) > maxDataBytes) {
    return false;
  }

  return projectedHydratedDataBytes(rows, sizes) <= maxDataBytes;
}

export function hydrateRetainedEventOutputRowsWithinDataByteLimit<
  TRow extends HydratableStoredEventRow,
>(
  db: DbQueryConnection,
  rows: readonly TRow[],
  maxDataBytes: number,
  now: number = Date.now(),
): TRow[] {
  if (
    !canHydrateRetainedEventOutputRowsWithinDataByteLimit(
      db,
      rows,
      maxDataBytes,
      now,
    )
  ) {
    return [...rows];
  }

  return hydrateRetainedEventOutputRows(db, rows, now);
}

export function deleteExpiredRetainedEventOutputs(
  db: DbQueryConnection,
  args: DeleteExpiredRetainedEventOutputsArgs,
): DeleteExpiredRetainedEventOutputsResult {
  if (args.limit <= 0) {
    return { deleted: 0, deletedBytes: 0, threadIds: [] };
  }

  const rows = db
    .select({
      eventId: retainedEventOutputs.eventId,
      threadId: events.threadId,
      valueBytes: sql<number>`octet_length(${retainedEventOutputs.value})`,
    })
    .from(retainedEventOutputs)
    .innerJoin(events, eq(events.id, retainedEventOutputs.eventId))
    .where(lte(retainedEventOutputs.expiresAt, args.expiredAtOrBefore))
    .orderBy(retainedEventOutputs.expiresAt, retainedEventOutputs.eventId)
    .limit(args.limit)
    .all();

  if (rows.length === 0) {
    return { deleted: 0, deletedBytes: 0, threadIds: [] };
  }

  const eventIds = rows.map((row) => row.eventId);

  const result = db
    .delete(retainedEventOutputs)
    .where(inArray(retainedEventOutputs.eventId, eventIds))
    .run();

  return {
    deleted: result.changes,
    deletedBytes: rows.reduce((total, row) => total + row.valueBytes, 0),
    threadIds: [...new Set(rows.map((row) => row.threadId))],
  };
}

export interface DeleteArchivedRetainedEventOutputsArgs {
  archivedBefore: number;
  limit: number;
}

export function deleteArchivedRetainedEventOutputs(
  db: DbQueryConnection,
  args: DeleteArchivedRetainedEventOutputsArgs,
): DeleteExpiredRetainedEventOutputsResult {
  if (args.limit <= 0) {
    return { deleted: 0, deletedBytes: 0, threadIds: [] };
  }

  const rows = db.all<{
    eventId: string;
    threadId: string;
    valueBytes: number;
  }>(sql`
    SELECT
      r.event_id AS eventId,
      r.thread_id AS threadId,
      octet_length(r.value) AS valueBytes
    FROM threads AS t INDEXED BY threads_archived_status_idx
    CROSS JOIN retained_event_outputs AS r INDEXED BY retained_event_outputs_thread_event_idx
      ON r.thread_id = t.id
    WHERE t.archived_at IS NOT NULL
      AND t.archived_at <= ${args.archivedBefore}
    ORDER BY t.archived_at, r.event_id
    LIMIT ${args.limit}
  `);

  if (rows.length === 0) {
    return { deleted: 0, deletedBytes: 0, threadIds: [] };
  }

  const eventIds = rows.map((row) => row.eventId);

  const result = db
    .delete(retainedEventOutputs)
    .where(inArray(retainedEventOutputs.eventId, eventIds))
    .run();

  return {
    deleted: result.changes,
    deletedBytes: rows.reduce((total, row) => total + row.valueBytes, 0),
    threadIds: [...new Set(rows.map((row) => row.threadId))],
  };
}

export interface RetainedEventOutputsStats {
  rowCount: number;
  totalBytes: number;
}

export interface RetainedEventOutputsStatsState extends RetainedEventOutputsStats {
  initialized: boolean;
  backfillLastEventId: string | null;
}

export const RETAINED_EVENT_OUTPUT_STATS_BACKFILL_BATCH_SIZE = 100;

export function readRetainedEventOutputsStats(
  db: DbQueryConnection,
): RetainedEventOutputsStatsState {
  const row = db.get<{
    rowCount: number;
    totalBytes: number;
    initialized: number;
    backfillLastEventId: string | null;
  }>(sql`
    SELECT
      row_count AS rowCount,
      total_bytes AS totalBytes,
      initialized AS initialized,
      backfill_last_event_id AS backfillLastEventId
    FROM retained_event_output_stats
    WHERE id = 1
  `);

  if (!row) {
    return {
      initialized: false,
      rowCount: 0,
      totalBytes: 0,
      backfillLastEventId: null,
    };
  }

  return {
    initialized: row.initialized === 1,
    rowCount: row.rowCount,
    totalBytes: row.totalBytes,
    backfillLastEventId: row.backfillLastEventId,
  };
}

export interface BackfillRetainedEventOutputStatsBatchResult extends RetainedEventOutputsStatsState {
  scanned: number;
}

export function backfillRetainedEventOutputStatsBatch(
  db: DbQueryConnection,
  options: { limit?: number } = {},
): BackfillRetainedEventOutputStatsBatchResult {
  const limit = Math.max(
    1,
    options.limit ?? RETAINED_EVENT_OUTPUT_STATS_BACKFILL_BATCH_SIZE,
  );

  const runBatch = (conn: DbQueryConnection) => {
    const state = readRetainedEventOutputsStats(conn);

    if (state.initialized) {
      return { ...state, scanned: 0 };
    }

    const batch = conn.get<{
      scanned: number;
      batchBytes: number;
      maxEventId: string | null;
    }>(sql`
      SELECT
        COUNT(*) AS scanned,
        COALESCE(SUM(octet_length(value)), 0) AS batchBytes,
        MAX(event_id) AS maxEventId
      FROM (
        SELECT event_id, value
        FROM retained_event_outputs
        ${
          state.backfillLastEventId === null
            ? sql.empty()
            : sql`WHERE event_id > ${state.backfillLastEventId}`
        }
        ORDER BY event_id ASC
        LIMIT ${limit}
      )
    `);

    const scanned = batch?.scanned ?? 0;
    const batchBytes = batch?.batchBytes ?? 0;
    const nextCursor = batch?.maxEventId ?? state.backfillLastEventId;
    const nextInitialized = scanned < limit ? 1 : 0;

    conn.run(sql`
      INSERT INTO retained_event_output_stats (
        id,
        row_count,
        total_bytes,
        initialized,
        backfill_last_event_id
      )
      VALUES (1, ${scanned}, ${batchBytes}, ${nextInitialized}, ${nextCursor})
      ON CONFLICT(id) DO UPDATE SET
        row_count = retained_event_output_stats.row_count + ${scanned},
        total_bytes = retained_event_output_stats.total_bytes + ${batchBytes},
        initialized = ${nextInitialized},
        backfill_last_event_id = ${nextCursor}
    `);

    return {
      ...readRetainedEventOutputsStats(conn),
      scanned,
    };
  };

  const inTransaction = getSqliteClient(db).inTransaction;

  if (
    !inTransaction &&
    "transaction" in db &&
    typeof db.transaction === "function"
  ) {
    return db.transaction((tx) => runBatch(tx), { behavior: "immediate" });
  }

  return runBatch(db);
}

export function getRetainedEventOutputsStats(
  db: DbQueryConnection,
): RetainedEventOutputsStats {
  let state = readRetainedEventOutputsStats(db);

  while (!state.initialized) {
    const step = backfillRetainedEventOutputStatsBatch(db, {
      limit: RETAINED_EVENT_OUTPUT_STATS_BACKFILL_BATCH_SIZE,
    });

    state = step;

    if (step.scanned === 0 && !step.initialized) {
      break;
    }
  }

  return {
    rowCount: state.rowCount,
    totalBytes: state.totalBytes,
  };
}

export interface DeleteRetainedEventOutputsOverByteCapArgs {
  maxBytes: number;
  limit: number;
}

export function deleteRetainedEventOutputsOverByteCap(
  db: DbQueryConnection,
  args: DeleteRetainedEventOutputsOverByteCapArgs,
): DeleteExpiredRetainedEventOutputsResult {
  if (args.limit <= 0) {
    return { deleted: 0, deletedBytes: 0, threadIds: [] };
  }

  const effectiveMaxBytes = Math.max(0, args.maxBytes);
  const stats = readRetainedEventOutputsStats(db);

  if (!stats.initialized || stats.totalBytes <= effectiveMaxBytes) {
    return { deleted: 0, deletedBytes: 0, threadIds: [] };
  }

  const excessBytes = stats.totalBytes - effectiveMaxBytes;

  const candidates = db.all<{
    eventId: string;
    threadId: string;
    valueBytes: number;
  }>(sql`
    SELECT
      event_id AS eventId,
      thread_id AS threadId,
      octet_length(value) AS valueBytes
    FROM retained_event_outputs INDEXED BY retained_event_outputs_expiry_idx
    ORDER BY expires_at ASC, event_id ASC
    LIMIT ${args.limit}
  `);

  if (candidates.length === 0) {
    return { deleted: 0, deletedBytes: 0, threadIds: [] };
  }

  const toDelete: typeof candidates = [];
  let reclaimed = 0;

  for (const row of candidates) {
    toDelete.push(row);
    reclaimed += row.valueBytes;

    if (reclaimed >= excessBytes) {
      break;
    }
  }

  const eventIds = toDelete.map((row) => row.eventId);

  const result = db
    .delete(retainedEventOutputs)
    .where(inArray(retainedEventOutputs.eventId, eventIds))
    .run();

  return {
    deleted: result.changes,
    deletedBytes: reclaimed,
    threadIds: [...new Set(toDelete.map((row) => row.threadId))],
  };
}
