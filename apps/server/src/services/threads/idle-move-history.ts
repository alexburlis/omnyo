import {
  findStoredEventRow,
  getLatestCompletedThreadContextClearSequence,
  type DbConnection,
} from "@omnyo/db";
import { pathLooksRuntimeReadable, type Thread } from "@omnyo/domain";
import { historyForMove } from "./existing-overflow.js";
import { idleConflict } from "./idle-move-state.js";
import { sharedThreadAttachmentPaths } from "./timeline.js";

export function idleHistory(
  db: DbConnection,
  thread: Thread,
  sequence: number,
) {
  const history = historyForMove(db, thread, sequence, "idle");

  if (history) {
    for (const path of sharedThreadAttachmentPaths(db, thread, {
      completedTurnDisplay: "flat",
      includeClearedContextHistory: false,
      maxSeq: sequence,
    })) {
      if (pathLooksRuntimeReadable(path))
        idleConflict(
          "This chat still references a file on the original machine. Clear context before moving and reattach the file on the destination.",
        );
    }

    return [history];
  }

  const cleared =
    getLatestCompletedThreadContextClearSequence(db, { threadId: thread.id }) ??
    0;

  for (const type of [
    "client/turn/requested",
    "turn/started",
    "thread/identity",
  ] as const) {
    const row = findStoredEventRow(db, {
      threadId: thread.id,
      type,
      afterSequence: cleared,
    });

    if (row && row.sequence <= sequence)
      idleConflict(
        "This chat’s history is unavailable or exceeds the move limit. Clear context explicitly to move without it.",
      );
  }

  return [];
}
