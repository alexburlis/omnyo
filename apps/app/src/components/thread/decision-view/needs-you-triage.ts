import { useCallback, useEffect, useMemo, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { isTriageableNeedsYouEntry, type InboxEntry } from "@omnyo/domain";
import { appToast } from "@/components/ui/app-toast";
import { useRouteState } from "@/hooks/useRouteState";
import { useInboxSnapshot } from "@/hooks/queries/use-inbox-snapshot";
import {
  inboxNeedsYouEntries,
  NEEDS_YOU_ROUTE_PATH,
} from "@/lib/needs-you-model";
import { getThreadRoutePath } from "@/lib/route-paths";
import { clearMinimizedDecisionRequests } from "./decision-view-store";

export const NEEDS_YOU_TRIAGE_PARAM = "triage";

export const NEEDS_YOU_TRIAGE_VALUE = "needs-you";

export interface NeedsYouTriageTarget {
  projectId: string;
  threadId: string;
  title: string;
}

export interface NeedsYouTriageController {
  active: true;
  index: number;
  total: number;
  nextTarget: NeedsYouTriageTarget | null;
  prevTarget: NeedsYouTriageTarget | null;
  goToAdjacent: (delta: -1 | 1) => void;
  advanceAfterResolve: () => void;
  exitTriage: () => void;
}

export function isNeedsYouTriageSearch(search: string): boolean {
  return (
    new URLSearchParams(search).get(NEEDS_YOU_TRIAGE_PARAM) ===
    NEEDS_YOU_TRIAGE_VALUE
  );
}

export function buildNeedsYouTriagePath({
  projectId,
  threadId,
}: {
  projectId: string;
  threadId: string;
}): string {
  const base = getThreadRoutePath({ projectId, threadId });

  return `${base}?${NEEDS_YOU_TRIAGE_PARAM}=${NEEDS_YOU_TRIAGE_VALUE}`;
}

function targetOf(entry: InboxEntry): NeedsYouTriageTarget {
  const targetThreadId =
    entry.card?.failure?.threadId ?? entry.reason.threadId ?? entry.threadId;

  return {
    projectId: entry.projectId,
    threadId: targetThreadId,
    title: entry.title,
  };
}

function sortNeedsYouEntries(entries: readonly InboxEntry[]): InboxEntry[] {
  return [...entries]
    .filter(isTriageableNeedsYouEntry)
    .sort(
      (left, right) =>
        Math.max(right.card?.since ?? 0, right.sortAt) -
          Math.max(left.card?.since ?? 0, left.sortAt) ||
        left.threadId.localeCompare(right.threadId),
    );
}

export function selectNeedsYouTriageQueue(
  entries: readonly InboxEntry[],
): NeedsYouTriageTarget[] {
  const seen = new Set<string>();
  const targets: NeedsYouTriageTarget[] = [];

  for (const entry of sortNeedsYouEntries(entries)) {
    const target = targetOf(entry);

    if (seen.has(target.threadId)) continue;
    seen.add(target.threadId);
    targets.push(target);
  }

  return targets;
}

export function useNeedsYouTriage(
  currentThreadId: string,
): NeedsYouTriageController | null {
  const location = useLocation();
  const navigate = useNavigate();
  const { threadId } = useRouteState();

  const active =
    threadId === currentThreadId && isNeedsYouTriageSearch(location.search);

  const { snapshot } = useInboxSnapshot({ enabled: active });

  const queue = useMemo(
    () =>
      active ? selectNeedsYouTriageQueue(inboxNeedsYouEntries(snapshot)) : [],
    [active, snapshot],
  );

  const currentIndex = queue.findIndex(
    (entry) => entry.threadId === currentThreadId,
  );

  const lastKnownIndexRef = useRef<{ threadId: string; index: number } | null>(
    null,
  );

  useEffect(() => {
    if (currentIndex >= 0) {
      lastKnownIndexRef.current = {
        threadId: currentThreadId,
        index: currentIndex,
      };

      return;
    }

    if (lastKnownIndexRef.current?.threadId !== currentThreadId) {
      lastKnownIndexRef.current = null;
    }
  }, [currentIndex, currentThreadId]);

  const total = currentIndex >= 0 ? queue.length : Math.max(queue.length, 1);
  const index = currentIndex >= 0 ? currentIndex : 0;

  const nextTarget = useMemo(() => {
    if (queue.length === 0) return null;

    if (currentIndex >= 0) {
      return (
        queue[currentIndex + 1] ??
        (currentIndex > 0 ? (queue[0] ?? null) : null)
      );
    }

    return queue.find((entry) => entry.threadId !== currentThreadId) ?? null;
  }, [currentIndex, currentThreadId, queue]);

  const prevTarget = useMemo(() => {
    if (queue.length <= 1 || currentIndex < 0) return null;

    return queue[(currentIndex - 1 + queue.length) % queue.length] ?? null;
  }, [currentIndex, queue]);

  const goToTarget = useCallback(
    (target: NeedsYouTriageTarget) => {
      clearMinimizedDecisionRequests(target.threadId);
      navigate(buildNeedsYouTriagePath(target));
    },
    [navigate],
  );

  const goToAdjacent = useCallback(
    (delta: -1 | 1) => {
      const target = delta > 0 ? nextTarget : prevTarget;

      if (target !== null) goToTarget(target);
    },
    [goToTarget, nextTarget, prevTarget],
  );

  const advanceAfterResolve = useCallback(() => {
    const remaining = queue.filter(
      (entry) => entry.threadId !== currentThreadId,
    );

    const rememberedIndex =
      lastKnownIndexRef.current?.threadId === currentThreadId
        ? lastKnownIndexRef.current.index
        : currentIndex;

    const target =
      remaining.length === 0
        ? null
        : (remaining[rememberedIndex >= 0 ? rememberedIndex : 0] ??
          remaining[0] ??
          null);

    if (target !== null) {
      goToTarget(target);

      return;
    }

    appToast.message("You’re caught up");
    navigate(NEEDS_YOU_ROUTE_PATH);
  }, [currentIndex, currentThreadId, goToTarget, navigate, queue]);

  const exitTriage = useCallback(() => {
    const params = new URLSearchParams(location.search);
    params.delete(NEEDS_YOU_TRIAGE_PARAM);
    const nextSearch = params.toString();

    navigate(
      nextSearch === ""
        ? location.pathname
        : `${location.pathname}?${nextSearch}`,
      { replace: true },
    );
  }, [location.pathname, location.search, navigate]);

  return useMemo(
    () =>
      active
        ? {
            active: true,
            index,
            total,
            nextTarget,
            prevTarget,
            goToAdjacent,
            advanceAfterResolve,
            exitTriage,
          }
        : null,
    [
      active,
      advanceAfterResolve,
      exitTriage,
      goToAdjacent,
      index,
      nextTarget,
      prevTarget,
      total,
    ],
  );
}
