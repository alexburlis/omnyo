import { and, eq, isNull, sql } from "drizzle-orm";
import { environments, events, threads, type DbConnection } from "@omnyo/db";

export function poolTrafficContext(db: DbConnection, viaRelay: boolean) {
  return {
    viaRelay,
    lookup(hostId: string, providerThreadId: string): string | null {
      if (!/^[\da-f-]{36}$/iu.test(providerThreadId)) return null;

      const matches = db
        .selectDistinct({ id: threads.id })
        .from(events)
        .innerJoin(threads, eq(threads.id, events.threadId))
        .innerJoin(environments, eq(environments.id, threads.environmentId))
        .where(
          and(
            sql`${events.type} = 'thread/identity'`,
            eq(events.providerThreadId, providerThreadId),
            eq(environments.hostId, hostId),
            eq(threads.ownerUserId, "local-owner"),
            isNull(threads.deletedAt),
          ),
        )
        .limit(2)
        .all();

      return matches.length === 1 ? matches[0]!.id : null;
    },
  };
}
