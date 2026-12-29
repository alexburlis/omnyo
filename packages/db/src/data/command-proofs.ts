import { and, desc, eq, sql } from "drizzle-orm";
import type { DbConnection } from "../connection.js";
import { events } from "../schema.js";

export function listRecentCompletedCommandHeaders(
  db: DbConnection,
  args: { threadId: string; completedEventLimit: number },
) {
  const completed = db
    .select({
      sequence: events.sequence,
      itemKind: events.itemKind,
      data: events.data,
    })
    .from(events)
    .where(
      and(
        eq(events.threadId, args.threadId),
        eq(events.type, "item/completed"),
      ),
    )
    .orderBy(desc(events.sequence))
    .limit(args.completedEventLimit)
    .as("completed_window");

  return db
    .select({
      sequence: completed.sequence,
      command: sql<string>`json_extract(${completed.data}, '$.item.command')`,
    })
    .from(completed)
    .where(eq(completed.itemKind, "commandExecution"))
    .orderBy(desc(completed.sequence))
    .all();
}
