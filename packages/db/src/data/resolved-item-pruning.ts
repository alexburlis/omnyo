import { prepareCachedQuery } from "../connection.js";
import { isBeforeLatestThreadEvent } from "./event-pruning-guards.js";
import { events, threadPruningCursors } from "../schema.js";
import { and, eq, sql, type SQL } from "drizzle-orm";
import type { DbQueryConnection } from "../connection.js";
import type { ThreadEventType } from "@omnyo/domain";

export interface ResolvedItemPruningProbe {
  probeEventId: string | null;
  probePhase: number;
  probeSequence: number;
  probeWitnessId: string | null;
}

interface ResolvedItemPruningCandidate {
  id: string;
  sequence: number;
  type: ThreadEventType;
  turnId: string | null;
  itemId: string | null;
  parentToolCallId: string | null;
}

interface Support {
  id: string;
  sequence: number;
  type: string;
  itemKind: string | null;
  itemId: string | null;
  parentToolCallId: string | null;
  hasOutput: number;
}

export function emptyResolvedItemPruningProbe(): ResolvedItemPruningProbe {
  return {
    probeEventId: null,
    probePhase: 0,
    probeSequence: 0,
    probeWitnessId: null,
  };
}

const deltaKinds: Partial<Record<ThreadEventType, string>> = {
  "item/agentMessage/delta": "agentMessage",
  "item/commandExecution/outputDelta": "commandExecution",
  "item/reasoning/summaryTextDelta": "reasoning",
  "item/reasoning/textDelta": "reasoning",
};

function prepareSupport(
  db: DbQueryConnection,
  index: string,
  predicate: SQL,
  hasOutput = sql<number>`1`,
) {
  return db
    .select({
      id: sql<string>`${events.id}`,
      sequence: sql<number>`${events.sequence}`,
      type: sql<string>`${events.type}`,
      itemKind: sql<string | null>`${events.itemKind}`,
      itemId: sql<string | null>`${events.itemId}`,
      parentToolCallId: sql<string | null>`${events.parentToolCallId}`,
      hasOutput,
    })
    .from(sql`events INDEXED BY ${sql.raw(index)}`)
    .where(
      sql`thread_id = ${sql.placeholder("threadId")} AND sequence > ${sql.placeholder("afterSequence")} AND ${predicate}`,
    )
    .orderBy(events.sequence)
    .limit(sql.placeholder("limit"))
    .prepare();
}

const completionPredicate = sql`turn_id = ${sql.placeholder("turnId")} AND type = 'item/completed' AND item_id = ${sql.placeholder("itemId")}`;

const prepareLifecycle = (db: DbQueryConnection) =>
  prepareSupport(
    db,
    "events_item_lifecycle_thread_item_sequence_idx",
    sql`item_id = ${sql.placeholder("itemId")} AND type IN ('item/started', 'item/completed', 'item/backgroundTask/completed')`,
  );

const prepareProgress = (db: DbQueryConnection) =>
  prepareSupport(
    db,
    "events_thread_type_sequence_idx",
    sql`type = 'item/backgroundTask/progress'`,
  );

const prepareEarlier = (db: DbQueryConnection) =>
  prepareSupport(
    db,
    "events_thread_turn_type_item_sequence_idx",
    sql`turn_id = ${sql.placeholder("turnId")} AND type = ${sql.placeholder("type")} AND item_id = ${sql.placeholder("itemId")} AND sequence < ${sql.placeholder("beforeSequence")}`,
  );

const prepareOutput = (db: DbQueryConnection) =>
  prepareSupport(
    db,
    "events_thread_turn_type_item_sequence_idx",
    completionPredicate,
    sql<number>`CASE WHEN json_valid(data) THEN json_type(data, '$.item.aggregatedOutput') IS NOT NULL ELSE 0 END`,
  );

const prepareCompletion = (db: DbQueryConnection) =>
  prepareSupport(
    db,
    "events_thread_turn_type_item_sequence_idx",
    completionPredicate,
  );

export const RETAINED_OUTPUT_DELTA_COMPACTION_MIN_BYTES = 256;

export function compactRetainedCommandOutputDeltaData(
  data: string,
): string | null {
  if (
    Buffer.byteLength(data, "utf8") <=
    RETAINED_OUTPUT_DELTA_COMPACTION_MIN_BYTES
  ) {
    return null;
  }

  let payload: unknown;

  try {
    payload = JSON.parse(data);
  } catch {
    return null;
  }

  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload)
  ) {
    return null;
  }

  const record = payload as Record<string, unknown>;

  if (typeof record.delta !== "string" || record.delta.length === 0) {
    return null;
  }

  record.delta = "";
  const compacted = JSON.stringify(record);

  return Buffer.byteLength(compacted, "utf8") < Buffer.byteLength(data, "utf8")
    ? compacted
    : null;
}

function compactRetainedCommandOutputDeltaRows(
  db: DbQueryConnection,
  eventIds: readonly string[],
): { compacted: number; compactedBytes: number } {
  if (eventIds.length === 0) {
    return { compacted: 0, compactedBytes: 0 };
  }

  const eventIdsJson = JSON.stringify(eventIds);

  const rows = db.all<{ id: string; data: string }>(
    sql`SELECT id, data FROM events WHERE id IN (SELECT value FROM json_each(${eventIdsJson})) AND octet_length(data) > ${RETAINED_OUTPUT_DELTA_COMPACTION_MIN_BYTES}`,
  );

  let compacted = 0;
  let compactedBytes = 0;

  for (const row of rows) {
    const nextData = compactRetainedCommandOutputDeltaData(row.data);

    if (nextData === null) continue;

    const update = db.run(
      sql`UPDATE events SET data = ${nextData} WHERE id = ${row.id} AND data = ${row.data}`,
    );

    if (update.changes === 1) {
      compacted += 1;
      compactedBytes +=
        Buffer.byteLength(row.data, "utf8") -
        Buffer.byteLength(nextData, "utf8");
    }
  }

  return { compacted, compactedBytes };
}

function pruneResolvedItemCandidates(
  db: DbQueryConnection,
  args: {
    threadId: string;
    candidates: readonly ResolvedItemPruningCandidate[];
    kind: "deltas" | "background";
    probe: ResolvedItemPruningProbe;
    limit: number;
  },
) {
  const rows = args.candidates;
  const probe = args.probe;
  const discarded: string[] = [];
  const retainedCommandDeltaIds: string[] = [];
  const completionMemo = new Map<string, string | null>();
  const earliestMemo = new Map<string, number>();
  let remaining = args.limit;
  let sequence = 0;
  let processed = 0;
  const reset = () => Object.assign(probe, emptyResolvedItemPruningProbe());

  const readSupport = (
    candidate: ResolvedItemPruningCandidate,
    limit: number,
  ): Support[] => {
    const build =
      args.kind === "background"
        ? probe.probePhase === 0
          ? prepareLifecycle
          : prepareProgress
        : probe.probePhase === 1
          ? prepareEarlier
          : candidate.type === "item/commandExecution/outputDelta"
            ? prepareOutput
            : prepareCompletion;

    return prepareCachedQuery(db, build).all({
      threadId: args.threadId,
      turnId: candidate.turnId,
      itemId: candidate.itemId,
      type: candidate.type,
      afterSequence:
        args.kind === "background"
          ? Math.max(candidate.sequence, probe.probeSequence)
          : probe.probeSequence,
      beforeSequence: candidate.sequence,
      limit,
    });
  };

  for (const candidate of rows) {
    if (remaining <= 0) break;
    remaining -= 1;

    if (probe.probeEventId !== candidate.id) {
      reset();
      probe.probeEventId = candidate.id;
    }

    const kind = deltaKinds[candidate.type];

    const relevant =
      args.kind === "background"
        ? candidate.type === "item/backgroundTask/progress"
        : kind !== undefined && candidate.turnId !== null;

    let finished = !relevant || candidate.itemId === null;

    const memoKey =
      !finished && args.kind === "deltas"
        ? `${candidate.turnId}\0${candidate.type}\0${candidate.itemId}\0${candidate.parentToolCallId ?? ""}`
        : null;

    if (
      !finished &&
      args.kind === "deltas" &&
      probe.probePhase === 1 &&
      remaining > 0
    ) {
      const witness =
        db.get(sql`SELECT 1 FROM events WHERE id = ${probe.probeWitnessId}
        AND thread_id = ${args.threadId} AND turn_id = ${candidate.turnId} AND type = 'item/completed'
        AND item_id = ${candidate.itemId} AND item_kind = ${kind} AND parent_tool_call_id IS ${candidate.parentToolCallId}
        AND (${candidate.type} <> 'item/commandExecution/outputDelta' OR CASE WHEN json_valid(data) THEN json_type(data, '$.item.aggregatedOutput') IS NOT NULL ELSE 0 END)`);

      remaining -= 1;

      if (!witness) {
        probe.probePhase = 0;
        probe.probeSequence = 0;
        probe.probeWitnessId = null;
      } else if (memoKey !== null && probe.probeWitnessId !== null) {
        completionMemo.set(memoKey, probe.probeWitnessId);
      }
    }

    if (memoKey !== null && !finished && probe.probePhase === 0) {
      if (completionMemo.has(memoKey)) {
        const cachedWitness = completionMemo.get(memoKey) ?? null;

        if (cachedWitness === null) {
          finished = true;
        } else {
          probe.probePhase = 1;
          probe.probeSequence = 0;
          probe.probeWitnessId = cachedWitness;
        }
      }
    }

    if (memoKey !== null && !finished && probe.probePhase === 1) {
      const earliest = earliestMemo.get(memoKey);

      if (earliest !== undefined && earliest < candidate.sequence) {
        discarded.push(candidate.id);
        finished = true;
      }
    }

    while (!finished && remaining > 0) {
      const limit = Math.min(remaining, probe.probeSequence === 0 ? 1 : 64);
      const support = readSupport(candidate, limit);
      remaining -= Math.max(1, support.length);

      const match = support.find((row) =>
        args.kind === "background"
          ? probe.probePhase === 0
            ? row.type === "item/backgroundTask/completed"
            : row.itemId === candidate.itemId
          : row.parentToolCallId === candidate.parentToolCallId &&
            (probe.probePhase === 1 ||
              (row.itemKind === kind &&
                (candidate.type !== "item/commandExecution/outputDelta" ||
                  row.hasOutput !== 0))),
      );

      if (match) {
        if (args.kind === "background" || probe.probePhase === 1) {
          if (memoKey !== null) {
            const prev = earliestMemo.get(memoKey);
            earliestMemo.set(
              memoKey,
              prev === undefined
                ? match.sequence
                : Math.min(prev, match.sequence),
            );
          }

          discarded.push(candidate.id);
          finished = true;
        } else {
          if (memoKey !== null) completionMemo.set(memoKey, match.id);
          probe.probePhase = 1;
          probe.probeSequence = 0;
          probe.probeWitnessId = match.id;

          if (memoKey !== null) {
            const earliest = earliestMemo.get(memoKey);

            if (earliest !== undefined && earliest < candidate.sequence) {
              discarded.push(candidate.id);
              finished = true;
            }
          }
        }
      } else if (support.length < limit) {
        if (args.kind === "background" && probe.probePhase === 0) {
          probe.probePhase = 1;
          probe.probeSequence = 0;
        } else {
          if (memoKey !== null) {
            if (probe.probePhase === 0) {
              completionMemo.set(memoKey, null);
            } else {
              const prev = earliestMemo.get(memoKey);
              earliestMemo.set(
                memoKey,
                prev === undefined
                  ? candidate.sequence
                  : Math.min(prev, candidate.sequence),
              );

              if (candidate.type === "item/commandExecution/outputDelta") {
                retainedCommandDeltaIds.push(candidate.id);
              }
            }
          }

          finished = true;
        }
      } else {
        const last = support.at(-1);

        if (!last) throw new Error("Missing resolved-item support cursor");
        probe.probeSequence = last.sequence;
      }
    }

    if (!finished) break;
    sequence = candidate.sequence;
    processed += 1;
    reset();
  }

  const discardedJson =
    discarded.length === 0 ? null : JSON.stringify(discarded);

  const discardedBytes =
    discardedJson === null
      ? 0
      : (db.get<{ bytes: number }>(
          sql`SELECT COALESCE(SUM(octet_length(data)), 0) AS bytes FROM events WHERE id IN (SELECT value FROM json_each(${discardedJson})) AND ${isBeforeLatestThreadEvent(args.threadId)}`,
        )?.bytes ?? 0);

  const removed =
    discardedJson === null
      ? 0
      : db.run(
          sql`DELETE FROM events WHERE id IN (SELECT value FROM json_each(${discardedJson})) AND ${isBeforeLatestThreadEvent(args.threadId)}`,
        ).changes;

  const compaction = compactRetainedCommandOutputDeltaRows(
    db,
    retainedCommandDeltaIds,
  );

  return {
    removed,
    compacted: compaction.compacted,
    removedBytes:
      (removed > 0 ? discardedBytes : 0) + compaction.compactedBytes,
    sequence,
    complete: processed === rows.length,
  };
}

export interface CompactResolvedCommandOutputDeltasWindowArgs {
  threadId: string;
  afterSequence: number;
  throughSequence: number;
  limit: number;
}

export interface CompactResolvedCommandOutputDeltasWindowResult {
  scanned: number;
  removed: number;
  compacted: number;
  removedBytes: number;
  nextSequence: number;
  complete: boolean;
}

export function compactResolvedCommandOutputDeltasWindow(
  db: DbQueryConnection,
  args: CompactResolvedCommandOutputDeltasWindowArgs,
): CompactResolvedCommandOutputDeltasWindowResult {
  if (args.limit <= 0) {
    return {
      scanned: 0,
      removed: 0,
      compacted: 0,
      removedBytes: 0,
      nextSequence: args.afterSequence,
      complete: false,
    };
  }

  const rows = db.all<
    ResolvedItemPruningCandidate & {
      dataBytes: number;
    }
  >(sql`
    SELECT id, sequence, type, turn_id AS turnId, item_id AS itemId,
      parent_tool_call_id AS parentToolCallId, octet_length(data) AS dataBytes
    FROM events INDEXED BY events_thread_type_sequence_idx
    WHERE thread_id = ${args.threadId}
      AND type = 'item/commandExecution/outputDelta'
      AND sequence > ${args.afterSequence}
      AND sequence <= ${args.throughSequence}
    ORDER BY sequence
    LIMIT ${args.limit}
  `);

  const completionMemo = new Map<string, boolean>();
  const earliestMemo = new Map<string, number>();
  const discarded: string[] = [];
  const retainedToCompact: string[] = [];

  for (const row of rows) {
    if (row.turnId === null || row.itemId === null) {
      continue;
    }

    const memoKey = `${row.turnId}\0${row.itemId}\0${row.parentToolCallId ?? ""}`;
    let hasCompletedWithOutput = completionMemo.get(memoKey);

    if (hasCompletedWithOutput === undefined) {
      hasCompletedWithOutput =
        db.get(sql`
          SELECT 1
          FROM events INDEXED BY events_thread_turn_type_item_sequence_idx
          WHERE thread_id = ${args.threadId}
            AND turn_id = ${row.turnId}
            AND type = 'item/completed'
            AND item_id = ${row.itemId}
            AND item_kind = 'commandExecution'
            AND parent_tool_call_id IS ${row.parentToolCallId}
            AND sequence > ${row.sequence}
            AND CASE WHEN json_valid(data) THEN json_type(data, '$.item.aggregatedOutput') IS NOT NULL ELSE 0 END
          LIMIT 1
        `) !== undefined;
      completionMemo.set(memoKey, hasCompletedWithOutput);
    }

    if (!hasCompletedWithOutput) continue;

    let earliest = earliestMemo.get(memoKey);

    if (earliest === undefined) {
      const earliestRow = db.get<{ minSequence: number | null }>(sql`
        SELECT MIN(sequence) AS minSequence
        FROM events INDEXED BY events_thread_turn_type_item_sequence_idx
        WHERE thread_id = ${args.threadId}
          AND turn_id = ${row.turnId}
          AND type = 'item/commandExecution/outputDelta'
          AND item_id = ${row.itemId}
          AND parent_tool_call_id IS ${row.parentToolCallId}
      `);

      earliest = earliestRow?.minSequence ?? row.sequence;
      earliestMemo.set(memoKey, earliest);
    }

    if (row.sequence > earliest) {
      discarded.push(row.id);
    } else if (row.dataBytes > RETAINED_OUTPUT_DELTA_COMPACTION_MIN_BYTES) {
      retainedToCompact.push(row.id);
    }
  }

  const discardedJson =
    discarded.length === 0 ? null : JSON.stringify(discarded);

  const discardedBytes =
    discardedJson === null
      ? 0
      : (db.get<{ bytes: number }>(
          sql`SELECT COALESCE(SUM(octet_length(data)), 0) AS bytes FROM events WHERE id IN (SELECT value FROM json_each(${discardedJson})) AND ${isBeforeLatestThreadEvent(args.threadId)}`,
        )?.bytes ?? 0);

  const removed =
    discardedJson === null
      ? 0
      : db.run(
          sql`DELETE FROM events WHERE id IN (SELECT value FROM json_each(${discardedJson})) AND ${isBeforeLatestThreadEvent(args.threadId)}`,
        ).changes;

  const compaction = compactRetainedCommandOutputDeltaRows(
    db,
    retainedToCompact,
  );

  const nextSequence = rows.at(-1)?.sequence ?? args.afterSequence;

  return {
    scanned: rows.length,
    removed,
    compacted: compaction.compacted,
    removedBytes:
      (removed > 0 ? discardedBytes : 0) + compaction.compactedBytes,
    nextSequence,
    complete: rows.length < args.limit || nextSequence >= args.throughSequence,
  };
}

export function advanceLiveEventPruning(
  db: DbQueryConnection,
  args: { threadId: string; kind: "deltas" | "background"; limit: number },
) {
  const key = and(
    eq(threadPruningCursors.scope, args.threadId),
    eq(threadPruningCursors.policy, args.kind),
  );

  let cursor = db.select().from(threadPruningCursors).where(key).get();

  if (!cursor) {
    const latest = db.get<{ sequence: number }>(
      sql`SELECT sequence FROM events WHERE thread_id = ${args.threadId} ORDER BY sequence DESC LIMIT 1`,
    );

    if (!latest) return { removed: 0, scanned: 0, complete: true };
    cursor = db
      .insert(threadPruningCursors)
      .values({
        policy: args.kind,
        scope: args.threadId,
        threadId: args.threadId,
        version: 1,
        updatedAt: Date.now(),
        upperSequence: latest.sequence,
      })
      .returning()
      .get();
  }

  const types =
    args.kind === "background"
      ? ["item/backgroundTask/progress"]
      : Object.keys(deltaKinds);

  const candidates = db.all<ResolvedItemPruningCandidate>(sql`
    WITH candidate_ids AS MATERIALIZED (
      SELECT eventRowid, sequence FROM (${sql.join(
        types.map(
          (type) => sql`
        SELECT eventRowid, sequence FROM (
          SELECT rowid AS eventRowid, sequence FROM events INDEXED BY events_thread_type_sequence_idx
          WHERE thread_id = ${args.threadId} AND type = ${type}
            AND sequence > ${cursor.sequence} AND sequence <= ${cursor.upperSequence}
          ORDER BY sequence LIMIT ${args.limit}
        )`,
        ),
        sql` UNION ALL `,
      )})
      ORDER BY sequence LIMIT ${args.limit}
    )
    SELECT events.id, events.sequence, events.type, events.turn_id AS turnId,
      events.item_id AS itemId, events.parent_tool_call_id AS parentToolCallId
    FROM candidate_ids JOIN events ON events.rowid = candidate_ids.eventRowid
    ORDER BY events.sequence
  `);

  const result = pruneResolvedItemCandidates(db, {
    ...args,
    candidates,
    probe: cursor,
  });

  if (result.sequence > 0) cursor.sequence = result.sequence;

  const complete =
    result.complete &&
    (candidates.length < args.limit || cursor.sequence >= cursor.upperSequence);

  cursor.updatedAt = Date.now();

  if (complete) {
    db.delete(threadPruningCursors).where(key).run();
  } else {
    db.insert(threadPruningCursors)
      .values(cursor)
      .onConflictDoUpdate({
        target: [threadPruningCursors.policy, threadPruningCursors.scope],
        set: cursor,
      })
      .run();
  }

  return {
    removed: result.removed,
    compacted: result.compacted,
    removedBytes: result.removedBytes,
    scanned: candidates.length,
    complete,
  };
}
