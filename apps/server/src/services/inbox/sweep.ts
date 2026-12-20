import {
  queuedThreadMessages,
  threads,
  type DbQueryConnection,
} from "@omnyo/db";
import { and, eq, isNotNull, lte } from "drizzle-orm";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { audienceForThread } from "../../ws/audience.js";
import {
  settleDueRetryDecisions,
  settleUnclaimedHeldRetries,
  surfaceDueProducerHolds,
  writeReceipt,
} from "./engine.js";
import { inboxRootOf } from "./family.js";
import {
  runInboxDueSweep,
  sweepCoordinatorCommit,
  sweepCoordinatorVersion,
  sweepStalledSources,
  sweepWebCommit,
} from "./waits.js";

export function returnTellsToArchivedChats(
  db: DbQueryConnection,
  now: number,
): string[] {
  const changed: string[] = [];

  for (const row of db
    .select({
      id: queuedThreadMessages.id,
      targetId: queuedThreadMessages.threadId,
      senderThreadId: queuedThreadMessages.senderThreadId,
      title: threads.title,
      titleFallback: threads.titleFallback,
    })
    .from(queuedThreadMessages)
    .innerJoin(threads, eq(threads.id, queuedThreadMessages.threadId))
    .where(
      and(
        isNotNull(queuedThreadMessages.senderThreadId),
        isNotNull(queuedThreadMessages.sendAt),
        lte(queuedThreadMessages.sendAt, now),
        isNotNull(threads.archivedAt),
      ),
    )
    .all()) {
    db.delete(queuedThreadMessages)
      .where(eq(queuedThreadMessages.id, row.id))
      .run();

    if (row.senderThreadId === null) continue;

    writeReceipt(db, {
      threadId: row.senderThreadId,
      cause: "dead-wake",
      summary: `Couldn't post to ${row.title ?? row.titleFallback ?? "a chat"}: archived`,
      outcomeRef: row.targetId,
      waitId: null,
      coveredInputIds: [],
      now,
    });
    changed.push(row.senderThreadId);
  }

  return changed;
}

export async function runInboxSweep(
  deps: LoggedPendingInteractionWorkSessionDeps,
  now: number,
): Promise<void> {
  const changed = new Set<string>();

  for (const id of deps.db.transaction(
    (tx) => [
      ...settleDueRetryDecisions(tx, now),
      ...settleUnclaimedHeldRetries(tx, now),
      ...surfaceDueProducerHolds(tx, now),
      ...returnTellsToArchivedChats(tx, now),
    ],
    { behavior: "immediate" },
  ))
    changed.add(id);

  for (const id of await runInboxDueSweep(deps, now)) changed.add(id);

  for (const id of await sweepStalledSources(deps, now)) changed.add(id);

  for (const threadId of await sweepCoordinatorVersion(deps, now))
    changed.add(threadId);

  for (const threadId of await sweepCoordinatorCommit(deps, now))
    changed.add(threadId);

  for (const threadId of await sweepWebCommit(deps, now)) changed.add(threadId);

  const notify = new Set<string>();

  for (const id of changed) {
    notify.add(id);
    notify.add(inboxRootOf(deps.db, id)?.id ?? id);
  }

  for (const id of notify)
    deps.hub.notifyThread(id, ["work-changed"], audienceForThread(deps.db, id));
}
