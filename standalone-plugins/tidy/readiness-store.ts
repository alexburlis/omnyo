import type { PluginSidebarThread } from "@omnyo/plugin-sdk/app";

export interface Waiting {
  threadId: string;
  on: string;
}

export interface Readiness {
  threadIds: string[];
  waiting: Waiting[];
  revision: number;
  stale?: boolean;
}

export interface ReadinessSnapshot {
  threadIds: readonly string[];
  waiting: readonly Waiting[];
  revision: number;
  refreshFailed: boolean;
}

export function createReadinessStore() {
  let snapshot: ReadinessSnapshot = {
    threadIds: [],
    waiting: [],
    revision: -1,
    refreshFailed: false,
  };

  let request = 0;
  let requiredRevision = -1;
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const accept = (value: Readiness) => {
    if (value.revision < requiredRevision || value.revision < snapshot.revision) return;
    ++request;
    snapshot = { ...value, refreshFailed: value.stale === true };
    notify();
  };

  return {
    getSnapshot: () => snapshot,
    accept,
    subscribe(listener: () => void) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    async refresh(load: () => Promise<Readiness>, revision = -1) {
      requiredRevision = Math.max(requiredRevision, revision);
      const current = ++request;

      try {
        const value = await load();

        if (
          current !== request ||
          value.revision < requiredRevision ||
          value.revision < snapshot.revision
        )
          return;
        snapshot = { ...value, refreshFailed: value.stale === true };
      } catch {
        if (current !== request) return;
        snapshot = { ...snapshot, refreshFailed: true };
      }

      notify();
    },
  };
}

export const READINESS_EVENT = "omnyo-tidy:readiness";

export const READINESS_REQUEST_EVENT = "omnyo-tidy:readiness-request";

export const READINESS_ENDED_EVENT = "omnyo-tidy:readiness-ended";

export function broadcastReadiness(
  store: ReturnType<typeof createReadinessStore>,
  target: EventTarget,
): () => void {
  const send = () => {
    const { threadIds, waiting, revision, refreshFailed } = store.getSnapshot();

    if (revision < 0) return;
    target.dispatchEvent(
      new CustomEvent(READINESS_EVENT, {
        detail: {
          revision,
          stale: refreshFailed,
          threadIds: [...threadIds],
          waiting: waiting.map((entry) => ({ ...entry })),
        },
      }),
    );
  };

  const unsubscribe = store.subscribe(send);
  target.addEventListener(READINESS_REQUEST_EVENT, send);

  return () => {
    unsubscribe();
    target.removeEventListener(READINESS_REQUEST_EVENT, send);
    target.dispatchEvent(new Event(READINESS_ENDED_EVENT));
  };
}

export function canShowReadiness(thread: PluginSidebarThread | undefined): boolean {
  return thread === undefined || thread.experimental_work?.archive.recommended === true;
}

export type QueueLoadState<T> =
  | { kind: "loading"; seq: number; queue: T | null }
  | { kind: "loaded"; seq: number; queue: T }
  | { kind: "failed"; seq: number; error: string; queue: T | null };

export type QueueLoadEvent<T> =
  | { type: "FETCH_START"; seq: number }
  | { type: "FETCH_OK"; seq: number; queue: T }
  | { type: "FETCH_ERR"; seq: number; error: string };

export type DismissEvent =
  | { type: "START"; threadId: string }
  | { type: "SETTLE"; threadId: string };

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export function transitionQueueLoad<T>(
  state: QueueLoadState<T>,
  event: QueueLoadEvent<T>,
): QueueLoadState<T> {
  switch (event.type) {
    case "FETCH_START":
      if (event.seq <= state.seq) return state;

      return { kind: "loading", seq: event.seq, queue: state.queue };
    case "FETCH_OK":
      if (event.seq !== state.seq) return state;

      switch (state.kind) {
        case "loading":
          return { kind: "loaded", seq: event.seq, queue: event.queue };
        case "loaded":
        case "failed":
          return state;
        default:
          return assertNever(state);
      }

    case "FETCH_ERR":
      if (event.seq !== state.seq) return state;

      switch (state.kind) {
        case "loading":
          return { kind: "failed", seq: event.seq, error: event.error, queue: state.queue };
        case "loaded":
        case "failed":
          return state;
        default:
          return assertNever(state);
      }

    default:
      return assertNever(event);
  }
}

export function transitionDismissing(
  state: ReadonlySet<string>,
  event: DismissEvent,
): ReadonlySet<string> {
  switch (event.type) {
    case "START": {
      if (state.has(event.threadId)) return state;
      const next = new Set(state);
      next.add(event.threadId);

      return next;
    }

    case "SETTLE": {
      if (!state.has(event.threadId)) return state;
      const next = new Set(state);
      next.delete(event.threadId);

      return next;
    }

    default:
      return assertNever(event);
  }
}
