import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  queuedMessageAutoSendAllowedAfterStop,
  listPluginThreadMetadata,
  queuedThreadMessages,
  type DbConnection,
} from "@omnyo/db";

import { OVERFLOW_PLUGIN_ID } from "./automatic-overflow.js";
import { returnedStart, type ReturnedStart } from "./overflow-recovery.js";
import { parseStoredQueuedThreadMessageWaitingOn } from "./thread-queued-messages.js";

export class ThreadWorkFacts {
  readonly returns = new Map<string, ReturnedStart>();
  private readonly covered = new Set<string>();
  readonly queue = new Map<string, ReturnType<typeof readQueuedWorkFacts>>();

  constructor(private readonly db: DbConnection) {}

  ensure(threadIds: readonly string[]): void {
    const missing = [...new Set(threadIds)].filter(
      (id) => !this.covered.has(id),
    );

    for (let offset = 0; offset < missing.length; offset += 400) {
      const batch = missing.slice(offset, offset + 400);

      for (const row of readQueuedWorkFacts(this.db, batch)) {
        const entries = this.queue.get(row.threadId) ?? [];
        entries.push(row);
        this.queue.set(row.threadId, entries);
      }

      const retries = batch.filter((id) =>
        this.queue.get(id)?.some((entry) => entry.payloadKind === "retry"),
      );

      for (const { threadId, metadata } of listPluginThreadMetadata(
        this.db,
        OVERFLOW_PLUGIN_ID,
        retries,
      ).threads) {
        const retry = this.queue
          .get(threadId)
          ?.find(
            (entry) =>
              entry.id === metadata.returnedMessageId &&
              entry.payloadKind === "retry",
          );

        if (
          retry &&
          parseStoredQueuedThreadMessageWaitingOn(retry)?.kind !== "superseded"
        ) {
          this.returns.set(
            threadId,
            returnedStart(
              this.db,
              threadId,
              retry.id,
              metadata.returnedWorkspace,
            ),
          );
        }
      }

      for (const id of batch) this.covered.add(id);
    }
  }
}

function readQueuedWorkFacts(db: DbConnection, threadIds: string[]) {
  return db
    .select({
      id: queuedThreadMessages.id,
      threadId: queuedThreadMessages.threadId,
      sendAt: queuedThreadMessages.sendAt,
      autoSendAllowedAfterStop:
        queuedMessageAutoSendAllowedAfterStop(db).mapWith(Boolean),
      failureReason: queuedThreadMessages.failureReason,
      waitingOn: queuedThreadMessages.waitingOn,
      payloadKind: queuedThreadMessages.payloadKind,
      senderThreadId: queuedThreadMessages.senderThreadId,
      ownerQueued: and(
        eq(queuedThreadMessages.payloadKind, "inline"),
        isNull(queuedThreadMessages.senderThreadId),
        isNull(queuedThreadMessages.requestedByInitiator),
        isNull(queuedThreadMessages.systemNotice),
      )!.mapWith(Boolean),
    })
    .from(queuedThreadMessages)
    .where(inArray(queuedThreadMessages.threadId, threadIds))
    .all();
}
