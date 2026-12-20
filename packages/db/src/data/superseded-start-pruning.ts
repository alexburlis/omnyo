import { sql } from "drizzle-orm";
import type { DbQueryConnection } from "../connection.js";

const COMPACTION_MIN_DATA_BYTES = 512;

const COMMAND_PREVIEW_CHARS = 160;

const TOOL_FIELD_MAX_JSON_BYTES = 256;

interface StartCandidateRow {
  id: string;
  sequence: number;
  turnId: string | null;
  itemId: string | null;
  itemKind: string | null;
  data: string;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truncateCommandPreview(command: string): string {
  if (command.length <= COMMAND_PREVIEW_CHARS) return command;
  const lastCode = command.charCodeAt(COMMAND_PREVIEW_CHARS - 1);

  const cut =
    lastCode >= 0xd800 && lastCode <= 0xdbff
      ? COMMAND_PREVIEW_CHARS - 1
      : COMMAND_PREVIEW_CHARS;

  return `${command.slice(0, cut)}…`;
}

export function compactSupersededItemStartData(
  itemKind: string,
  data: string,
): string | null {
  if (Buffer.byteLength(data, "utf8") <= COMPACTION_MIN_DATA_BYTES) {
    return null;
  }

  let payload: unknown;

  try {
    payload = JSON.parse(data);
  } catch {
    return null;
  }

  if (!isJsonObject(payload) || !isJsonObject(payload.item)) {
    return null;
  }

  const item = payload.item;
  let changed = false;

  if (itemKind === "commandExecution" && item.type === "commandExecution") {
    if (
      typeof item.command === "string" &&
      item.command.length > COMMAND_PREVIEW_CHARS
    ) {
      item.command = truncateCommandPreview(item.command);
      changed = true;
    }

    if ("aggregatedOutput" in item) {
      delete item.aggregatedOutput;
      changed = true;
    }
  } else if (itemKind === "fileChange" && item.type === "fileChange") {
    if (Array.isArray(item.changes) && item.changes.length > 0) {
      item.changes = [];
      changed = true;
    }
  } else if (itemKind === "toolCall" && item.type === "toolCall") {
    if (
      isJsonObject(item.arguments) &&
      Object.keys(item.arguments).length > 0 &&
      Buffer.byteLength(JSON.stringify(item.arguments), "utf8") >
        TOOL_FIELD_MAX_JSON_BYTES
    ) {
      item.arguments = {};
      changed = true;
    }

    if (
      "result" in item &&
      Buffer.byteLength(JSON.stringify(item.result), "utf8") >
        TOOL_FIELD_MAX_JSON_BYTES
    ) {
      delete item.result;
      changed = true;
    }
  }

  if (!changed) return null;

  const compacted = JSON.stringify(payload);

  return Buffer.byteLength(compacted, "utf8") < Buffer.byteLength(data, "utf8")
    ? compacted
    : null;
}

export function compactSupersededItemStartsWindow(
  db: DbQueryConnection,
  args: {
    threadId: string;
    afterSequence: number;
    throughSequence: number;
    limit: number;
  },
): {
  scanned: number;
  removed: number;
  removedBytes: number;
  nextSequence: number;
  complete: boolean;
} {
  const rows = db.all<StartCandidateRow>(sql`
    SELECT id, sequence, turn_id AS turnId, item_id AS itemId, item_kind AS itemKind, data
    FROM events INDEXED BY events_thread_type_sequence_idx
    WHERE thread_id = ${args.threadId}
      AND type = 'item/started'
      AND sequence > ${args.afterSequence}
      AND sequence <= ${args.throughSequence}
    ORDER BY sequence
    LIMIT ${args.limit}
  `);

  const completedCache = new Map<string, boolean>();
  let removed = 0;
  let removedBytes = 0;

  for (const row of rows) {
    if (
      row.turnId === null ||
      row.itemId === null ||
      (row.itemKind !== "commandExecution" &&
        row.itemKind !== "fileChange" &&
        row.itemKind !== "toolCall")
    ) {
      continue;
    }

    const compacted = compactSupersededItemStartData(row.itemKind, row.data);

    if (compacted === null) continue;

    const key = `${row.turnId}\0${row.itemId}`;
    let completed = completedCache.get(key);

    if (completed === undefined) {
      completed =
        db.get(sql`
          SELECT 1 FROM events INDEXED BY events_thread_turn_type_item_sequence_idx
          WHERE thread_id = ${args.threadId}
            AND turn_id = ${row.turnId}
            AND type = 'item/completed'
            AND item_id = ${row.itemId}
            AND sequence > ${row.sequence}
          LIMIT 1
        `) !== undefined;
      completedCache.set(key, completed);
    }

    if (!completed) continue;

    const update = db.run(sql`
      UPDATE events SET data = ${compacted}
      WHERE id = ${row.id} AND data = ${row.data}
    `);

    if (update.changes === 1) {
      removed += 1;
      removedBytes +=
        Buffer.byteLength(row.data, "utf8") -
        Buffer.byteLength(compacted, "utf8");
    }
  }

  const nextSequence = rows.at(-1)?.sequence ?? args.afterSequence;

  return {
    scanned: rows.length,
    removed,
    removedBytes,
    nextSequence,
    complete: rows.length < args.limit || nextSequence >= args.throughSequence,
  };
}
