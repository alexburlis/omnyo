import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { COMPACT_VIEWPORT_QUERY } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { getMediaQuerySnapshot } from "@omnyo/shared-ui/hooks/use-media-query";
import { MOTION_DURATION_MS } from "@omnyo/shared-ui/motion";
import { beginForegroundThreadOpen } from "@/lib/foreground-thread-priority";
import { isInsideNativeShell } from "@/lib/native-shell";
import { isRecentPendingChatHandoff } from "@/lib/pending-chat-creations";

const COMPACT_SUPPORTING_DATA_WAIT_MS = 100;

const DESKTOP_SUPPORTING_DATA_WAIT_MS = 210;

function resolveSupportingDataWaitMs(): number {
  return isInsideNativeShell() || getMediaQuerySnapshot(COMPACT_VIEWPORT_QUERY)
    ? COMPACT_SUPPORTING_DATA_WAIT_MS
    : DESKTOP_SUPPORTING_DATA_WAIT_MS;
}

const HANDOFF_ENTRANCE_MS = MOTION_DURATION_MS.base + MOTION_DURATION_MS.fast;

function createInitialLoad(initiallyReady = false, blocksData = true) {
  const listeners = new Set<() => void>();
  let conversation = 0;
  let supporting = 0;
  let supportingExpired = false;
  let started = false;
  let revealed = initiallyReady;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const blocking = () => conversation + (supportingExpired ? 0 : supporting);

  return {
    blocksData,
    subscribe(listener: () => void) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: blocking,
    isRevealed: () => revealed,
    hasStarted: () => started,
    begin(holdsConversation = false) {
      if (revealed) return () => {};

      started = true;

      if (holdsConversation) conversation += 1;
      else supporting += 1;
      notify();
      let finished = false;

      return () => {
        if (finished) return;
        finished = true;

        if (holdsConversation) conversation -= 1;
        else supporting -= 1;
        notify();
      };
    },
    expireSupportingData() {
      if (supportingExpired) return;
      supportingExpired = true;
      notify();
    },
    reveal() {
      if (blocking() !== 0) return false;
      revealed = true;
      notify();

      return true;
    },
  };
}

const InitialLoadContext = createContext<ReturnType<
  typeof createInitialLoad
> | null>(null);

const threadLoads = new Map<
  string,
  Set<ReturnType<typeof createInitialLoad>>
>();

export function beginThreadInitialLoad(input: unknown) {
  if (typeof input !== "object" || input === null) return () => {};

  const threadId = Reflect.get(input, "threadId");

  if (typeof threadId !== "string") return () => {};

  const finishes = [...(threadLoads.get(threadId) ?? [])].map((load) =>
    load.begin(),
  );

  return () => {
    for (const finish of finishes) finish();
  };
}

export function useThreadInitialLoad() {
  return useContext(InitialLoadContext);
}

const subscribeNothing = () => () => {};

const alwaysRevealed = () => true;

export function useThreadInitialLoadRevealed() {
  const load = useThreadInitialLoad();

  return useSyncExternalStore(
    load?.subscribe ?? subscribeNothing,
    load?.isRevealed ?? alwaysRevealed,
  );
}

export function useThreadInitialLoadPending(
  pending: boolean,
  holdsConversation = false,
) {
  const load = useThreadInitialLoad();
  useLayoutEffect(
    () =>
      pending && load?.blocksData !== false
        ? load?.begin(holdsConversation)
        : undefined,
    [holdsConversation, load, pending],
  );
}

export function InitialLoadSurface({
  threadId,
  children,
  fallback,
  initiallyReady = false,
  blocksData = true,
}: {
  threadId?: string;
  children: ReactNode;
  fallback: ReactNode;
  initiallyReady?: boolean;
  blocksData?: boolean;
}) {
  const [load] = useState(() => createInitialLoad(initiallyReady, blocksData));
  const pending = useSyncExternalStore(load.subscribe, load.snapshot);
  const [revealed, setRevealed] = useState(initiallyReady);

  const [handoff, setHandoff] = useState(
    () => threadId !== undefined && isRecentPendingChatHandoff(threadId),
  );

  useEffect(() => {
    if (!handoff) return;
    const timer = setTimeout(() => setHandoff(false), HANDOFF_ENTRANCE_MS);

    return () => clearTimeout(timer);
  }, [handoff]);
  useLayoutEffect(() => {
    if (threadId === undefined) return;
    let loads = threadLoads.get(threadId);

    if (loads === undefined) {
      loads = new Set();
      threadLoads.set(threadId, loads);
    }

    loads.add(load);

    return () => {
      loads.delete(load);

      if (loads.size === 0) threadLoads.delete(threadId);
    };
  }, [load, threadId]);

  useLayoutEffect(() => {
    if (threadId === undefined || revealed) return;

    return beginForegroundThreadOpen(threadId);
  }, [revealed, threadId]);

  useEffect(() => {
    if (threadId === undefined) return;

    const timer = setTimeout(
      () => load.expireSupportingData(),
      resolveSupportingDataWaitMs(),
    );

    return () => clearTimeout(timer);
  }, [load, threadId]);

  useEffect(() => {
    if (revealed || pending !== 0) return;

    if (threadId === undefined && !load.hasStarted() && load.reveal()) {
      setRevealed(true);

      return;
    }

    const firstCommit = window.setTimeout(() => {
      if (load.reveal()) setRevealed(true);
    }, 0);

    return () => {
      window.clearTimeout(firstCommit);
    };
  }, [load, pending, revealed, threadId]);

  return (
    <InitialLoadContext.Provider value={load}>
      <div
        className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col"
        aria-busy={!revealed}
        data-thread-initial-load={threadId}
        data-thread-handoff={handoff ? "" : undefined}
      >
        <div
          className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
          style={{ visibility: revealed ? undefined : "hidden" }}
        >
          {children}
        </div>
        {revealed ? null : (
          <div className="absolute inset-0 flex min-h-0 flex-col">
            {fallback}
          </div>
        )}
      </div>
    </InitialLoadContext.Provider>
  );
}

export function ThreadInitialLoad(props: {
  threadId: string;
  children: ReactNode;
  fallback: ReactNode;
  initiallyReady?: boolean;
}) {
  return <InitialLoadSurface {...props} />;
}
