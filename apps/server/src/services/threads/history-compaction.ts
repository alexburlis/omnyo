import type { AppDeps } from "../../types.js";
import { audienceForThread } from "../../ws/audience.js";

export async function purgeCompactedThreadHistories(
  deps: Pick<AppDeps, "db" | "hub">,
  threadIds: ReadonlySet<string>,
  _failureMessage = "Compacted history cache cleanup failed",
): Promise<void> {
  for (const threadId of threadIds)
    deps.hub.notifyThread(
      threadId,
      ["history-compacted"],
      audienceForThread(deps.db, threadId),
    );
}
