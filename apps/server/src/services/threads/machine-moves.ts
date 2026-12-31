import { events, getHost, type DbConnection } from "@omnyo/db";
import type { ThreadMachineMove } from "@omnyo/server-contract";
import { and, desc, eq, sql } from "drizzle-orm";

/** Snapshot both names within the 200-character startup note limit. */
export function machineMoveMessage(db: DbConnection, from: string, to: string) {
  const name = (id: string) => (getHost(db, id)?.name || id).slice(0, 85);

  return `Moved from ${name(from)} to ${name(to)}.`;
}

/** Includes moves outside the loaded timeline, even when another move is unavailable. */
export function listMachineMoves(
  db: DbConnection,
  threadId: string,
): ThreadMachineMove[] {
  return db
    .select({
      sequence: events.sequence,
      createdAt: events.createdAt,
      message: sql<string>`json_extract(${events.data}, '$.message')`,
    })
    .from(events)
    .where(
      and(
        eq(events.threadId, threadId),
        eq(events.type, "system/operation"),
        eq(events.scopeKind, "thread"),
        sql`json_extract(${events.data}, '$.operation') IN ('machine_placement', 'idle_machine_move')`,
        sql`json_extract(${events.data}, '$.status') = 'completed'`,
        sql`json_type(${events.data}, '$.message') = 'text'`,
      ),
    )
    .orderBy(desc(events.sequence))
    .all();
}
