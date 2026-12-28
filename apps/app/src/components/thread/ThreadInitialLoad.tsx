import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { MOTION_DURATION_MS } from "@omnyo/shared-ui/motion";
import { beginForegroundThreadOpen } from "@/lib/foreground-thread-priority";
import { isRecentPendingChatHandoff } from "@/lib/pending-chat-creations";

const HANDOFF_ENTRANCE_MS = MOTION_DURATION_MS.base + MOTION_DURATION_MS.fast;

function createInitialLoad(
  initiallyReady: boolean,
  blocksData: boolean,
  conversationOnly: boolean,
) {
  const listeners = new Set<() => void>();
  let pending = 0;
  let revealed = initiallyReady;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const blocking = () => pending;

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
    begin(holdsConversation = false) {
      if (revealed || (conversationOnly && !holdsConversation)) return () => {};

      pending += 1;
      notify();
      let finished = false;

      return () => {
        if (finished) return;
        finished = true;

        pending -= 1;
        notify();
      };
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

/** Commit the conversation first. A warm editor can follow in the next task. */
export function AfterThreadReadPaint({
  children,
  fallback,
  preload,
  isEditorLoaded,
  isEditorWarm,
}: {
  children: ReactNode;
  fallback: ReactNode;
  preload: () => void;
  isEditorLoaded?: () => boolean;
  isEditorWarm?: () => boolean;
}) {
  const revealed = useThreadInitialLoadRevealed();

  const [mounted, setMounted] = useState(false);

  const warmNow = revealed && !mounted && isEditorWarm?.() === true;

  if (warmNow) {
    setMounted(true);
  }

  useEffect(() => {
    if (!revealed || mounted || warmNow) return;

    const mount = () => setMounted(true);

    if (isEditorLoaded?.()) {
      const task = window.setTimeout(mount, 0);

      return () => window.clearTimeout(task);
    }

    preload();

    let task: number | undefined;

    const frame = requestAnimationFrame(() => {
      window.clearTimeout(task);
      task = window.setTimeout(mount, 0);
    });

    task = window.setTimeout(() => {
      if (document.visibilityState !== "visible") return;
      cancelAnimationFrame(frame);
      mount();
    }, 50);

    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(task);
    };
  }, [isEditorLoaded, mounted, preload, revealed, warmNow]);

  return mounted || warmNow ? children : fallback;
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
  const [load] = useState(() =>
    createInitialLoad(initiallyReady, blocksData, threadId !== undefined),
  );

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
    const loads = threadLoads.get(threadId) ?? new Set();
    threadLoads.set(threadId, loads);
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

  useLayoutEffect(() => {
    if (!revealed && pending === 0 && load.reveal()) setRevealed(true);
  }, [load, pending, revealed]);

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
