import { useThreadInitialLoadRevealed } from "@/components/thread/ThreadInitialLoad";
import { useEffect, useRef } from "react";
import type { Thread } from "@omnyo/domain";
import { isThreadRead, type ThreadReadState } from "@omnyo/client-core";
import {
  useDocumentVisibilityRevision,
  useDocumentVisible,
} from "@/lib/document-visibility";
import { useUserActive } from "@/lib/user-activity";

type ThreadReadTrackingState = ThreadReadState & Pick<Thread, "id">;

interface MarkThreadReadMutation {
  mutateAsync: (input: {
    signal?: AbortSignal;
    threadId: string;
  }) => Promise<ThreadReadState>;
}

interface UseThreadReadTrackingParams {
  markThreadRead: MarkThreadReadMutation;
  thread?: ThreadReadTrackingState;
}

interface ReadTrackingSnapshot {
  isActive: boolean;
  isVisible: boolean;
  isRead: boolean | null;
  latestAttentionAt: number | null;
  threadId: string | null;
}

export function useThreadReadTracking({
  markThreadRead,
  thread,
}: UseThreadReadTrackingParams) {
  const failedReadKeysRef = useRef<Set<string>>(new Set());

  const pendingReadControllersRef = useRef<Map<string, AbortController>>(
    new Map(),
  );

  const suppressedManualUnreadKeysRef = useRef<Set<string>>(new Set());
  const previousSnapshotRef = useRef<ReadTrackingSnapshot | null>(null);
  const visibilityRevision = useDocumentVisibilityRevision();
  const isDocumentVisible = useDocumentVisible();
  const isInitialLoadRevealed = useThreadInitialLoadRevealed();
  const isVisible = isDocumentVisible && isInitialLoadRevealed;
  const threadIsRead = thread ? isThreadRead(thread) : null;
  const isActive = useUserActive(threadIsRead === false);

  useEffect(() => {
    const controllers = pendingReadControllersRef.current;

    return () => {
      for (const controller of controllers.values()) controller.abort();
    };
  }, []);

  useEffect(() => {
    const previousSnapshot = previousSnapshotRef.current;

    const currentSnapshot: ReadTrackingSnapshot = {
      isActive,
      isVisible,
      isRead: threadIsRead,
      latestAttentionAt: thread?.latestAttentionAt ?? null,
      threadId: thread?.id ?? null,
    };

    previousSnapshotRef.current = currentSnapshot;

    if (previousSnapshot?.threadId !== currentSnapshot.threadId) {
      for (const controller of pendingReadControllersRef.current.values()) {
        controller.abort();
      }
    }

    if (!isVisible) {
      return;
    }

    if (!thread) {
      return;
    }

    const marker = `${thread.id}:${thread.latestAttentionAt}`;

    const isOpenedThread =
      previousSnapshot === null || previousSnapshot.threadId !== thread.id;

    const hasNewAttention =
      previousSnapshot?.threadId === thread.id &&
      previousSnapshot.latestAttentionAt !== thread.latestAttentionAt;

    if (isOpenedThread || hasNewAttention) {
      suppressedManualUnreadKeysRef.current.clear();
    }

    if (threadIsRead) {
      failedReadKeysRef.current.delete(marker);
      suppressedManualUnreadKeysRef.current.delete(marker);

      return;
    }

    const becameVisible =
      previousSnapshot?.threadId === thread.id &&
      previousSnapshot.isVisible === false;

    const isRetry = failedReadKeysRef.current.has(marker);

    const becameManuallyUnread =
      previousSnapshot?.threadId === thread.id &&
      previousSnapshot.latestAttentionAt === thread.latestAttentionAt &&
      previousSnapshot.isVisible &&
      previousSnapshot.isRead === true &&
      !isRetry;

    if (becameManuallyUnread) {
      suppressedManualUnreadKeysRef.current.add(marker);
    }

    if (
      suppressedManualUnreadKeysRef.current.has(marker) &&
      !isOpenedThread &&
      !hasNewAttention
    ) {
      return;
    }

    if (!isActive) {
      return;
    }

    const becameActive =
      previousSnapshot?.threadId === thread.id &&
      previousSnapshot.isActive === false;

    if (
      !isOpenedThread &&
      !hasNewAttention &&
      !becameVisible &&
      !becameActive &&
      !isRetry
    ) {
      return;
    }

    if (pendingReadControllersRef.current.has(marker)) {
      return;
    }

    failedReadKeysRef.current.delete(marker);
    const controller = new AbortController();
    pendingReadControllersRef.current.set(marker, controller);
    void markThreadRead
      .mutateAsync({ signal: controller.signal, threadId: thread.id })
      .catch(() => {
        failedReadKeysRef.current.add(marker);
      })
      .finally(() => {
        if (pendingReadControllersRef.current.get(marker) === controller) {
          pendingReadControllersRef.current.delete(marker);
        }
      });
  }, [
    isActive,
    isVisible,
    markThreadRead,
    thread,
    threadIsRead,
    visibilityRevision,
  ]);
}
