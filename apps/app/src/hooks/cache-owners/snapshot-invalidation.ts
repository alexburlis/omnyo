import type { QueryClient, QueryKey } from "@tanstack/react-query";
import {
  isDocumentVisible,
  subscribeToDocumentVisibility,
} from "@/lib/document-visibility";

type SnapshotInvalidationState =
  | {
      kind: "debouncing";
      timer: ReturnType<typeof setTimeout>;
      supersedeActive: boolean;
    }
  | {
      kind: "waiting-visible";
      supersedeActive: boolean;
      unsubscribe: () => void;
    }
  | { kind: "waiting-for-active"; unsubscribe: () => void }
  | { kind: "canceling-active" };

const BACKGROUND_SNAPSHOT_INVALIDATION_DEBOUNCE_MS = 50;

const BACKGROUND_SNAPSHOT_INVALIDATION_MIN_INTERVAL_MS = 250;

export function createSnapshotInvalidator(queryKey: QueryKey) {
  const refreshStates = new WeakMap<QueryClient, SnapshotInvalidationState>();
  const lastBackgroundRefetchAt = new WeakMap<QueryClient, number>();
  const filters = { queryKey, exact: true };

  function scheduleVisibilityDeferredRefetch(
    queryClient: QueryClient,
    supersedeActive: boolean,
  ): void {
    const waitingState: Extract<
      SnapshotInvalidationState,
      { kind: "waiting-visible" }
    > = {
      kind: "waiting-visible",
      supersedeActive,
      unsubscribe: () => {},
    };

    const unsubscribe = subscribeToDocumentVisibility(() => {
      if (
        !isDocumentVisible() ||
        refreshStates.get(queryClient) !== waitingState
      ) {
        return;
      }

      unsubscribe();
      refreshStates.delete(queryClient);
      scheduleDebouncedRefetch(queryClient, waitingState.supersedeActive);
    });

    waitingState.unsubscribe = unsubscribe;
    refreshStates.set(queryClient, waitingState);
  }

  function scheduleDebouncedRefetch(
    queryClient: QueryClient,
    supersedeActive: boolean,
  ): void {
    const delayMs = supersedeActive
      ? 0
      : Math.max(
          BACKGROUND_SNAPSHOT_INVALIDATION_DEBOUNCE_MS,
          BACKGROUND_SNAPSHOT_INVALIDATION_MIN_INTERVAL_MS -
            (Date.now() -
              (lastBackgroundRefetchAt.get(queryClient) ?? -Infinity)),
        );

    const entry: Extract<SnapshotInvalidationState, { kind: "debouncing" }> = {
      kind: "debouncing",
      timer: setTimeout(() => {
        if (refreshStates.get(queryClient) !== entry) {
          return;
        }

        if (!isDocumentVisible()) {
          scheduleVisibilityDeferredRefetch(queryClient, entry.supersedeActive);

          return;
        }

        if (entry.supersedeActive) {
          const cancelingState: SnapshotInvalidationState = {
            kind: "canceling-active",
          };

          refreshStates.set(queryClient, cancelingState);
          void queryClient
            .cancelQueries(
              { ...filters, type: "active" },
              { revert: false, silent: true },
            )
            .then(() => {
              if (refreshStates.get(queryClient) !== cancelingState) {
                return;
              }

              refreshStates.delete(queryClient);
              lastBackgroundRefetchAt.set(queryClient, Date.now());
              void queryClient.refetchQueries(
                { ...filters, type: "active" },
                { cancelRefetch: false },
              );
            });

          return;
        }

        if (queryClient.isFetching(filters) > 0) {
          let active = true;

          const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
            if (
              event.type === "observerAdded" ||
              event.type === "observerRemoved" ||
              event.type === "observerOptionsUpdated" ||
              event.type === "observerResultsUpdated"
            ) {
              return;
            }

            if (!active || queryClient.isFetching(filters) > 0) {
              return;
            }

            active = false;
            unsubscribe();

            if (refreshStates.get(queryClient) === waitingState) {
              refreshStates.delete(queryClient);
              invalidate(queryClient);
            }
          });

          const waitingState: SnapshotInvalidationState = {
            kind: "waiting-for-active",
            unsubscribe: () => {
              active = false;
              unsubscribe();
            },
          };

          refreshStates.set(queryClient, waitingState);

          return;
        }

        refreshStates.delete(queryClient);
        lastBackgroundRefetchAt.set(queryClient, Date.now());
        void queryClient.refetchQueries(
          { ...filters, type: "active" },
          { cancelRefetch: false },
        );
      }, delayMs),
      supersedeActive,
    };

    refreshStates.set(queryClient, entry);
  }

  function invalidate(
    queryClient: QueryClient,
    options: { supersedeActive?: boolean } = {},
  ): void {
    void queryClient.invalidateQueries({ ...filters, refetchType: "none" });
    const current = refreshStates.get(queryClient);
    const supersedeActive = Boolean(options.supersedeActive);

    if (!isDocumentVisible()) {
      if (!current) {
        scheduleVisibilityDeferredRefetch(queryClient, supersedeActive);

        return;
      }

      switch (current.kind) {
        case "waiting-visible":
          current.supersedeActive = current.supersedeActive || supersedeActive;

          return;
        case "debouncing":
          clearTimeout(current.timer);
          scheduleVisibilityDeferredRefetch(
            queryClient,
            current.supersedeActive || supersedeActive,
          );

          return;
        case "waiting-for-active":
          current.unsubscribe();
          scheduleVisibilityDeferredRefetch(queryClient, supersedeActive);

          return;
        case "canceling-active":
          return;
      }
    }

    if (!current) {
      scheduleDebouncedRefetch(queryClient, supersedeActive);

      return;
    }

    switch (current.kind) {
      case "debouncing":
        if (supersedeActive && !current.supersedeActive) {
          clearTimeout(current.timer);
          scheduleDebouncedRefetch(queryClient, true);
        }

        return;
      case "waiting-visible":
        current.unsubscribe();
        scheduleDebouncedRefetch(
          queryClient,
          current.supersedeActive || supersedeActive,
        );

        return;
      case "waiting-for-active":
        if (supersedeActive) {
          current.unsubscribe();
          scheduleDebouncedRefetch(queryClient, true);
        }

        return;
      case "canceling-active":
        return;
    }
  }

  function dispose(queryClient: QueryClient): void {
    const state = refreshStates.get(queryClient);

    if (!state) return;

    if (state.kind === "debouncing") {
      clearTimeout(state.timer);
    } else if (state.kind === "waiting-for-active") {
      state.unsubscribe();
    }

    refreshStates.delete(queryClient);
  }

  return { invalidate, dispose };
}
