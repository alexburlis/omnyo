import { and, eq, exists, ne, sql } from "drizzle-orm";
import type { DbTransaction } from "../connection.js";
import {
  pluginThreadWorkspaceReleases,
  queuedThreadMessages,
  threads,
  threadWaitConditions,
  threadWaits,
} from "../schema.js";
import { getLastStoredTurnRequestEvent } from "./events.js";

export interface RecordPluginThreadWorkspaceReleaseArgs {
  threadId: string;
  pluginId: string;
  environmentId: string;
  turnRequestSequence: number;
}

export type RecordPluginThreadWorkspaceReleaseOutcome =
  | "released"
  | "already-released"
  | "busy"
  | "stale";

export function recordPluginThreadWorkspaceRelease(
  tx: DbTransaction,
  args: RecordPluginThreadWorkspaceReleaseArgs,
): RecordPluginThreadWorkspaceReleaseOutcome {
  const thread = tx
    .select()
    .from(threads)
    .where(eq(threads.id, args.threadId))
    .get();

  if (
    thread === undefined ||
    thread.environmentId !== args.environmentId ||
    thread.originPluginId !== args.pluginId ||
    thread.status !== "idle" ||
    thread.visibility !== "hidden" ||
    thread.pluginHome ||
    thread.pinnedAt !== null ||
    thread.shelvedAt !== null ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    getLastStoredTurnRequestEvent(tx, args.threadId)?.sequence !==
      args.turnRequestSequence
  )
    return "stale";

  const outstanding = tx
    .select({
      queued: sql<boolean>`exists (select 1 from ${queuedThreadMessages} where ${queuedThreadMessages.threadId} = ${args.threadId})`,
      waiting: sql<boolean>`exists (select 1 from ${threadWaits} where ${threadWaits.threadId} = ${args.threadId} and ${threadWaits.status} <> 'closed' and (${threadWaits.proposalKind} is null or ${threadWaits.proposalKind} <> 'archive'))`,
      awaited: exists(
        tx
          .select({ id: threadWaits.id })
          .from(threadWaitConditions)
          .innerJoin(
            threadWaits,
            eq(threadWaits.id, threadWaitConditions.waitId),
          )
          .where(
            and(
              eq(threadWaitConditions.kind, "chat"),
              eq(threadWaitConditions.target, args.threadId),
              ne(threadWaits.status, "closed"),
            ),
          ),
      ),
    })
    .from(threads)
    .where(eq(threads.id, args.threadId))
    .get();

  if (outstanding?.queued || outstanding?.waiting || outstanding?.awaited)
    return "busy";

  const previous = tx
    .select()
    .from(pluginThreadWorkspaceReleases)
    .where(eq(pluginThreadWorkspaceReleases.threadId, args.threadId))
    .get();

  if (previous?.active) {
    return previous.environmentId === args.environmentId &&
      previous.pluginId === args.pluginId &&
      previous.turnRequestSequence === args.turnRequestSequence
      ? "already-released"
      : "stale";
  }

  if (
    previous !== undefined &&
    args.turnRequestSequence <= previous.turnRequestSequence
  )
    return "stale";

  tx.insert(pluginThreadWorkspaceReleases)
    .values({ ...args, active: true, releasedAt: Date.now() })
    .onConflictDoUpdate({
      target: pluginThreadWorkspaceReleases.threadId,
      set: { ...args, active: true, releasedAt: Date.now() },
    })
    .run();

  return "released";
}

export function threadHoldsWorkspaceLease() {
  return and(
    sql`((${threads.archivedAt} is null and ${threads.deletedAt} is null) or ${threads.status} in ('active', 'stopping'))`,
    sql`not (
      ${threads.status} = 'idle' and ${threads.visibility} = 'hidden'
      and ${threads.pinnedAt} is null and ${threads.shelvedAt} is null and ${threads.pluginHome} = 0
      and exists (
        select 1 from ${pluginThreadWorkspaceReleases}
        where ${pluginThreadWorkspaceReleases.threadId} = ${threads.id}
          and ${pluginThreadWorkspaceReleases.environmentId} = ${threads.environmentId}
          and ${pluginThreadWorkspaceReleases.pluginId} = ${threads.originPluginId}
          and ${pluginThreadWorkspaceReleases.active} = 1
      )
    )`,
  );
}
