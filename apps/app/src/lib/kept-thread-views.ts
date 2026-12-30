import { useMemo, useRef, useSyncExternalStore } from "react";
import { isPendingChatId } from "@/lib/pending-chat-creations";
import { getMediaQuerySnapshot } from "@omnyo/shared-ui/hooks/use-media-query";
import { POINTER_COARSE_QUERY } from "@omnyo/shared-ui/hooks/use-pointer-coarse";

export const KEPT_THREAD_VIEW_LIMIT = 0;

export const COARSE_POINTER_KEPT_THREAD_VIEW_LIMIT = 0;

export const MAX_RETAINED_INTERACTIVE_THREAD_VIEWS = 2;

export interface KeptThreadView {
  projectId: string;
  threadId: string;
}

interface KeptThreadViewEntry extends KeptThreadView {
  scope: string;
  usedAt: number;
}

const EMPTY_VIEWS: readonly KeptThreadView[] = [];

let entries: readonly KeptThreadViewEntry[] = [];

let viewsByScope = new Map<string, readonly KeptThreadView[]>();

let clock = 0;

let focusedScope: string | null = null;

const shownByScope = new Map<string, string>();

const retainedInteractiveThreadIds = new Set<string>();

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

function resolveInteractiveViewLimit(): number {
  return getMediaQuerySnapshot(POINTER_COARSE_QUERY)
    ? COARSE_POINTER_KEPT_THREAD_VIEW_LIMIT
    : MAX_RETAINED_INTERACTIVE_THREAD_VIEWS;
}

function isShown(entry: KeptThreadViewEntry): boolean {
  return shownByScope.get(entry.scope) === entry.threadId;
}

function publish(next: readonly KeptThreadViewEntry[]): void {
  entries = next;
  const grouped = new Map<string, KeptThreadView[]>();

  for (const entry of next) {
    const views = grouped.get(entry.scope) ?? [];

    const previous = viewsByScope
      .get(entry.scope)
      ?.find(
        (view) =>
          view.threadId === entry.threadId &&
          view.projectId === entry.projectId,
      );

    views.push(
      previous ?? { projectId: entry.projectId, threadId: entry.threadId },
    );
    grouped.set(entry.scope, views);
  }

  const nextViewsByScope = new Map<string, readonly KeptThreadView[]>();

  for (const [scope, views] of grouped) {
    const previous = viewsByScope.get(scope);

    nextViewsByScope.set(
      scope,
      previous !== undefined &&
        previous.length === views.length &&
        previous.every((view, index) => view === views[index])
        ? previous
        : views,
    );
  }

  viewsByScope = nextViewsByScope;

  for (const listener of listeners) listener();
}

function pruneHiddenEntries(
  candidates: readonly KeptThreadViewEntry[],
): readonly KeptThreadViewEntry[] {
  const hiddenLimit = resolveInteractiveViewLimit();

  let next = candidates.filter(
    (entry) =>
      isShown(entry) ||
      (hiddenLimit > 0 && retainedInteractiveThreadIds.has(entry.threadId)),
  );

  let hiddenCount = next.filter((entry) => !isShown(entry)).length;

  while (hiddenCount > hiddenLimit) {
    const evicted = next
      .filter((entry) => !isShown(entry))
      .reduce<KeptThreadViewEntry | null>(
        (oldest, entry) =>
          oldest === null || entry.usedAt < oldest.usedAt ? entry : oldest,
        null,
      );

    if (evicted === null) break;
    next = next.filter((entry) => entry !== evicted);
    hiddenCount -= 1;
  }

  return next;
}

function touch(scope: string, view: KeptThreadView): void {
  if (isPendingChatId(view.threadId)) return;
  clock += 1;
  const usedAt = clock;

  const existing = entries.find(
    (entry) => entry.scope === scope && entry.threadId === view.threadId,
  );

  const updated =
    existing === undefined
      ? [...entries, { ...view, scope, usedAt }]
      : entries.map((entry) =>
          entry === existing ? { ...entry, ...view, usedAt } : entry,
        );

  publish(pruneHiddenEntries(updated));
}

export function setThreadViewRetainedInteractive(
  threadId: string,
  retained: boolean,
): void {
  if (retained) {
    retainedInteractiveThreadIds.add(threadId);

    return;
  }

  if (!retainedInteractiveThreadIds.delete(threadId)) return;

  if (entries.some((entry) => !isShown(entry) && entry.threadId === threadId)) {
    publish(pruneHiddenEntries(entries));
  }
}

export function showThreadView(scope: string, view: KeptThreadView): void {
  shownByScope.set(scope, view.threadId);
  touch(scope, view);
}

export function focusThreadViewScope(scope: string): void {
  focusedScope = scope;
}

export function releaseThreadViewScope(scope: string): void {
  shownByScope.delete(scope);

  if (focusedScope === scope) focusedScope = null;

  if (entries.some((entry) => entry.scope === scope))
    publish(entries.filter((entry) => entry.scope !== scope));
}

export function isThreadViewKept(threadId: string): boolean {
  if (focusedScope !== null) {
    return entries.some(
      (entry) => entry.scope === focusedScope && entry.threadId === threadId,
    );
  }

  return entries.some((entry) => entry.threadId === threadId);
}

export function useKeptThreadViews(
  scope: string,
  current: KeptThreadView,
): readonly KeptThreadView[] {
  const kept = useSyncExternalStore(
    subscribe,
    () => viewsByScope.get(scope) ?? EMPTY_VIEWS,
    () => EMPTY_VIEWS,
  );

  if (
    kept.some(
      (view) =>
        view.threadId === current.threadId &&
        view.projectId === current.projectId,
    )
  )
    return kept;

  return [
    ...kept.filter((view) => view.threadId !== current.threadId),
    current,
  ];
}

export function useStableThreadViewOrder(
  views: readonly KeptThreadView[],
): readonly KeptThreadView[] {
  const orderRef = useRef<readonly string[]>([]);

  return useMemo(() => {
    const byId = new Map<string, KeptThreadView>();

    for (const view of views)
      if (!byId.has(view.threadId)) byId.set(view.threadId, view);

    const order = [
      ...orderRef.current.filter((threadId) => byId.has(threadId)),
      ...[...byId.keys()].filter(
        (threadId) => !orderRef.current.includes(threadId),
      ),
    ];

    orderRef.current = order;

    return order.flatMap((threadId) => {
      const view = byId.get(threadId);

      return view === undefined ? [] : [view];
    });
  }, [views]);
}
