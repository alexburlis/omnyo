import { useState } from "react";
import type { ThreadTimelineUnreadDividerPlacement } from "@/components/thread/timeline";

interface ThreadUnreadDividerThreadState {
  id: string;
  lastReadAt: number | null;
  latestAttentionAt: number;
}

interface ThreadUnreadDividerSnapshot {
  attentionAt: number;
  autoScroll: boolean;
  placement: ThreadTimelineUnreadDividerPlacement | null;
  threadId: string;
}

interface ThreadUnreadDividerTrackedState {
  snapshot: ThreadUnreadDividerSnapshot | null;
  trackedThreadId: string | null;
  lastRouteThreadId: string | undefined;
  lastThreadId: string | undefined;
  lastReadAt: number | null | undefined;
  lastAttentionAt: number | undefined;
}

interface ThreadUnreadDividerState {
  autoScroll: boolean;
  placement: ThreadTimelineUnreadDividerPlacement | null;
}

interface UseThreadUnreadDividerStateArgs {
  routeThreadId: string | undefined;
  thread: ThreadUnreadDividerThreadState | undefined;
}

const NO_UNREAD_DIVIDER_STATE: ThreadUnreadDividerState = {
  autoScroll: false,
  placement: null,
};

function shouldTrackThreadUnreadDivider(
  routeThreadId: string | undefined,
  threadId: string | undefined,
): boolean {
  return threadId !== undefined && routeThreadId === threadId;
}

function isThreadUnread(
  lastReadAt: number | null | undefined,
  latestAttentionAt: number | undefined,
): boolean {
  if (lastReadAt === undefined || latestAttentionAt === undefined) {
    return false;
  }

  return lastReadAt === null || lastReadAt < latestAttentionAt;
}

function buildUnreadDividerPlacement(
  thread: ThreadUnreadDividerThreadState,
): ThreadTimelineUnreadDividerPlacement | null {
  if (thread.lastReadAt === null) {
    return { kind: "before-first" };
  }

  if (thread.lastReadAt < thread.latestAttentionAt) {
    return { kind: "after-cutoff", cutoffAt: thread.lastReadAt };
  }

  return null;
}

function reconcileThreadUnreadDividerState(
  previous: ThreadUnreadDividerTrackedState | null,
  routeThreadId: string | undefined,
  threadId: string | undefined,
  threadLastReadAt: number | null | undefined,
  threadLatestAttentionAt: number | undefined,
): ThreadUnreadDividerTrackedState {
  if (
    threadId === undefined ||
    threadLastReadAt === undefined ||
    threadLatestAttentionAt === undefined ||
    !shouldTrackThreadUnreadDivider(routeThreadId, threadId)
  ) {
    return {
      snapshot: null,
      trackedThreadId: null,
      lastRouteThreadId: routeThreadId,
      lastThreadId: threadId,
      lastReadAt: threadLastReadAt,
      lastAttentionAt: threadLatestAttentionAt,
    };
  }

  const currentSnapshot = previous?.snapshot ?? null;
  const isFirstTrackedThreadState = previous?.trackedThreadId !== threadId;

  let nextSnapshot: ThreadUnreadDividerSnapshot;

  if (
    currentSnapshot?.threadId === threadId &&
    currentSnapshot.attentionAt === threadLatestAttentionAt
  ) {
    if (threadLastReadAt === null) {
      const autoScroll =
        currentSnapshot.placement !== null && currentSnapshot.autoScroll;

      nextSnapshot = {
        attentionAt: threadLatestAttentionAt,
        autoScroll,
        placement: { kind: "before-first" },
        threadId,
      };
    } else {
      nextSnapshot = currentSnapshot;
    }
  } else {
    const placement = buildUnreadDividerPlacement({
      id: threadId,
      lastReadAt: threadLastReadAt,
      latestAttentionAt: threadLatestAttentionAt,
    });

    nextSnapshot = {
      attentionAt: threadLatestAttentionAt,
      autoScroll: isFirstTrackedThreadState && placement !== null,
      placement,
      threadId,
    };
  }

  return {
    snapshot: nextSnapshot,
    trackedThreadId: threadId,
    lastRouteThreadId: routeThreadId,
    lastThreadId: threadId,
    lastReadAt: threadLastReadAt,
    lastAttentionAt: threadLatestAttentionAt,
  };
}

export function useThreadUnreadDividerState({
  routeThreadId,
  thread,
}: UseThreadUnreadDividerStateArgs): ThreadUnreadDividerState {
  const threadId = thread?.id;
  const threadLastReadAt = thread?.lastReadAt;
  const threadLatestAttentionAt = thread?.latestAttentionAt;

  const [state, setState] = useState<ThreadUnreadDividerTrackedState>(() =>
    reconcileThreadUnreadDividerState(
      null,
      routeThreadId,
      threadId,
      threadLastReadAt,
      threadLatestAttentionAt,
    ),
  );

  if (
    state.lastRouteThreadId !== routeThreadId ||
    state.lastThreadId !== threadId ||
    state.lastReadAt !== threadLastReadAt ||
    state.lastAttentionAt !== threadLatestAttentionAt
  ) {
    setState(
      reconcileThreadUnreadDividerState(
        state,
        routeThreadId,
        threadId,
        threadLastReadAt,
        threadLatestAttentionAt,
      ),
    );
  }

  const snapshot = state.snapshot;

  if (
    !shouldTrackThreadUnreadDivider(routeThreadId, threadId) ||
    snapshot === null ||
    snapshot.threadId !== threadId ||
    (snapshot.attentionAt !== threadLatestAttentionAt &&
      !isThreadUnread(threadLastReadAt, threadLatestAttentionAt))
  ) {
    return NO_UNREAD_DIVIDER_STATE;
  }

  return {
    autoScroll: snapshot.autoScroll && snapshot.placement !== null,
    placement: snapshot.placement,
  };
}
