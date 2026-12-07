import {
  getLastStoredTurnRequestEvent,
  getThread,
  listActiveBackgroundTaskCountsByThreadIds,
  listPendingInteractionsByThread,
  recordPluginThreadWorkspaceRelease,
} from "@omnyo/db";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import { refreshProviderRetirement } from "../environments/environment-engine.js";
import { listActiveProducers } from "../inbox/store.js";
import { readBoundThreadOutput } from "./thread-data.js";

export function releasePluginThreadWorkspace(
  deps: Pick<AppDeps, "db" | "hub">,
  args: {
    threadId: string;
    pluginId: string;
    environmentId: string;
    turnRequestSequence: number;
  },
) {
  const result = deps.db.transaction(
    (tx) => {
      const thread = getThread(tx, args.threadId);

      if (!thread || thread.originPluginId !== args.pluginId)
        throw new ApiError(
          403,
          "forbidden",
          "Only the plugin that created this chat can release its workspace.",
        );

      if (
        thread.environmentId !== args.environmentId ||
        thread.visibility !== "hidden" ||
        thread.pluginHome ||
        thread.deletedAt !== null ||
        thread.archivedAt !== null ||
        thread.pinnedAt !== null ||
        thread.shelvedAt !== null ||
        getLastStoredTurnRequestEvent(tx, thread.id)?.sequence !==
          args.turnRequestSequence
      )
        return "stale";

      if (
        thread.status !== "idle" ||
        listPendingInteractionsByThread(tx, {
          threadId: thread.id,
          statuses: ["pending", "resolving"],
        }).length ||
        listActiveProducers(tx, [thread.id]).length ||
        listActiveBackgroundTaskCountsByThreadIds(tx, {
          threadIds: [thread.id],
        }).length
      )
        return "busy";

      if (
        readBoundThreadOutput(tx, thread.id, args.environmentId)
          .turnRequestSequence !== args.turnRequestSequence
      )
        return "stale";

      return recordPluginThreadWorkspaceRelease(tx, args);
    },
    { behavior: "immediate" },
  );

  if (result === "released" || result === "already-released")
    refreshProviderRetirement(deps, args.environmentId);

  return result;
}
