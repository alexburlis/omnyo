import type { QueryClient, QueryKey } from "@tanstack/react-query";

type SnapshotInvalidationState =
  | {
      kind: "debouncing";
      timer: ReturnType<typeof setTimeout>;
      supersedeActive: boolean;
    }
  | { kind: "waiting-for-active"; unsubscribe: () => void }
  | { kind: "canceling-active" };

export function createSnapshotInvalidator(queryKey: QueryKey) {
  const refreshStates = new WeakMap<QueryClient, SnapshotInvalidationState>();
  const filters = { queryKey, exact: true };

  function scheduleDebouncedRefetch(
    queryClient: QueryClient,
    supersedeActive: boolean,
  ): void {
    const entry: Extract<SnapshotInvalidationState, { kind: "debouncing" }> = {
      kind: "debouncing",
      timer: setTimeout(() => {
        if (refreshStates.get(queryClient) !== entry) {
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
              void queryClient.refetchQueries(
                { ...filters, type: "active" },
                { cancelRefetch: false },
              );
            });

          return;
        }

        if (queryClient.isFetching(filters) > 0) {
          let active = true;

          const unsubscribe = queryClient.getQueryCache().subscribe(() => {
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
        void queryClient.refetchQueries(
          { ...filters, type: "active" },
          { cancelRefetch: false },
        );
      }, 0),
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

    if (!current) {
      scheduleDebouncedRefetch(queryClient, supersedeActive);

      return;
    }

    switch (current.kind) {
      case "debouncing":
        if (supersedeActive) {
          current.supersedeActive = true;
        }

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
