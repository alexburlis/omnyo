import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

export interface PageRefreshActivity {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => boolean;
  begin: (key: string) => () => void;
  set: (key: string, refreshing: boolean) => void;
}

export function createPageRefreshActivity(): PageRefreshActivity {
  const listeners = new Set<() => void>();
  const activeCounts = new Map<string, number>();
  const activeFlags = new Set<string>();
  let snapshot = false;

  const updateSnapshot = () => {
    const next = activeCounts.size > 0 || activeFlags.size > 0;

    if (next === snapshot) {
      return;
    }

    snapshot = next;

    for (const listener of listeners) {
      listener();
    }
  };

  return {
    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return snapshot;
    },
    begin(key) {
      activeCounts.set(key, (activeCounts.get(key) ?? 0) + 1);
      updateSnapshot();

      let released = false;

      return () => {
        if (released) {
          return;
        }

        released = true;

        const nextCount = (activeCounts.get(key) ?? 0) - 1;

        if (nextCount <= 0) {
          activeCounts.delete(key);
        } else {
          activeCounts.set(key, nextCount);
        }

        updateSnapshot();
      };
    },
    set(key, refreshing) {
      const hadKey = activeFlags.has(key);

      if (refreshing === hadKey) {
        return;
      }

      if (refreshing) {
        activeFlags.add(key);
      } else {
        activeFlags.delete(key);
      }

      updateSnapshot();
    },
  };
}

const PageRefreshActivityContext = createContext<PageRefreshActivity | null>(
  null,
);

const NOOP_SUBSCRIBE = () => () => {};

const RETURN_FALSE = () => false;

export function PageRefreshActivityProvider({
  activity: controlledActivity,
  children,
}: {
  activity?: PageRefreshActivity;
  children: ReactNode;
}) {
  const [defaultActivity] = useState(createPageRefreshActivity);
  const activity = controlledActivity ?? defaultActivity;

  return (
    <PageRefreshActivityContext.Provider value={activity}>
      {children}
    </PageRefreshActivityContext.Provider>
  );
}

export function usePageRefreshActivity(): PageRefreshActivity | null {
  return useContext(PageRefreshActivityContext);
}

export function useIsPageRefreshing(): boolean {
  const activity = usePageRefreshActivity();

  return useSyncExternalStore(
    activity ? activity.subscribe : NOOP_SUBSCRIBE,
    activity ? activity.getSnapshot : RETURN_FALSE,
    RETURN_FALSE,
  );
}

export function usePageBackgroundRefresh(
  key: string,
  refreshing: boolean,
): void {
  const activity = usePageRefreshActivity();

  useEffect(() => {
    if (!activity || !refreshing) {
      return;
    }

    return activity.begin(key);
  }, [activity, key, refreshing]);
}
