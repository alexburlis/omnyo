import { LOCAL_OWNER_USER_ID } from "@omnyo/db";
import type { InboxSnapshot } from "@omnyo/domain";
import {
  isThreadListRelevantChange,
  type NotificationHub,
} from "../../ws/hub.js";

export const SHARED_INBOX_SNAPSHOT_MAX_AGE_MS = 2_000;

export function createSharedInboxSnapshot(args: {
  hub: Pick<NotificationHub, "onThreadChanged">;
  collect: (now: number, ownerUserId: string) => InboxSnapshot;
  now?: () => number;
}): (ownerUserId?: string) => InboxSnapshot {
  const clock = args.now ?? Date.now;

  const sharedByUser = new Map<
    string,
    { snapshot: InboxSnapshot; at: number }
  >();

  args.hub.onThreadChanged((_threadId, changes, metadata) => {
    const nonReadChanges = changes.filter(
      (change) => change !== "read-state-changed",
    );

    if (
      nonReadChanges.length > 0 &&
      isThreadListRelevantChange({ changes: nonReadChanges, metadata })
    ) {
      sharedByUser.clear();
    }
  });

  return (ownerUserId = LOCAL_OWNER_USER_ID) => {
    const now = clock();
    const shared = sharedByUser.get(ownerUserId);

    if (
      shared !== undefined &&
      now >= shared.at &&
      now - shared.at < SHARED_INBOX_SNAPSHOT_MAX_AGE_MS
    ) {
      return shared.snapshot;
    }

    const snapshot = args.collect(now, ownerUserId);
    sharedByUser.set(ownerUserId, { snapshot, at: now });

    return snapshot;
  };
}
