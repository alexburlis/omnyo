export interface ArchiveFailure {
  threadId: string;
  message: string;
}

export interface ArchiveSnapshot {
  hidden: ReadonlySet<string>;
  failure: string | null;
}

export type ThreadArchiveState = { kind: "pending"; count: number } | { kind: "archived" };

export type ArchiveFailureState = { kind: "none" } | { kind: "failed"; message: string };

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

function formatFailures(failures: readonly ArchiveFailure[]): string {
  return `Could not archive ${failures.length === 1 ? "that chat" : `${failures.length} chats`}: ${failures
    .map((failure) => failure.message)
    .join("; ")}`;
}

export function createArchiveStore() {
  const threads = new Map<string, ThreadArchiveState>();
  let ready: ReadonlySet<string> | null = null;
  let failureState: ArchiveFailureState = { kind: "none" };
  let snapshot: ArchiveSnapshot = { hidden: new Set(), failure: null };
  const listeners = new Set<() => void>();

  const currentFailure = (): string | null => {
    switch (failureState.kind) {
      case "none":
        return null;
      case "failed":
        return failureState.message;
      default:
        return assertNever(failureState);
    }
  };

  const publish = () => {
    snapshot = { hidden: new Set(threads.keys()), failure: currentFailure() };

    for (const listener of listeners) listener();
  };

  const hasPending = () => {
    for (const state of threads.values()) {
      if (state.kind === "pending") return true;
    }

    return false;
  };

  const markPending = (threadId: string) => {
    const state = threads.get(threadId);

    if (state === undefined) {
      threads.set(threadId, { kind: "pending", count: 1 });

      return;
    }

    switch (state.kind) {
      case "pending":
        threads.set(threadId, { kind: "pending", count: state.count + 1 });

        return;
      case "archived":
        threads.set(threadId, { kind: "pending", count: 1 });

        return;
      default:
        assertNever(state);
    }
  };

  const settle = (threadIds: readonly string[], refused: readonly ArchiveFailure[]) => {
    const failed = new Set(refused.map((failure) => failure.threadId));

    for (const threadId of threadIds) {
      const state = threads.get(threadId);

      if (state === undefined) continue;

      switch (state.kind) {
        case "pending":
          if (state.count > 1) {
            threads.set(threadId, { kind: "pending", count: state.count - 1 });
          } else if (!failed.has(threadId) && (ready === null || ready.has(threadId))) {
            threads.set(threadId, { kind: "archived" });
          } else {
            threads.delete(threadId);
          }

          break;
        case "archived":
          break;
        default:
          assertNever(state);
      }
    }
  };

  const apply = async (
    threadIds: readonly string[],
    run: () => Promise<{ failures: readonly ArchiveFailure[] }>,
    action: "archive" | "dismiss",
  ): Promise<void> => {
    const siblingInFlight = hasPending();

    for (const threadId of threadIds) markPending(threadId);

    if (!siblingInFlight && failureState.kind === "failed") failureState = { kind: "none" };
    publish();

    try {
      const { failures } = await run();
      settle(threadIds, failures);

      if (failures.length > 0) failureState = { kind: "failed", message: formatFailures(failures) };
      publish();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      settle(
        threadIds,
        threadIds.map((threadId) => ({ threadId, message })),
      );
      failureState = { kind: "failed", message: `Could not ${action}: ${message}` };
      publish();
    }
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    archive(
      threadIds: readonly string[],
      run: () => Promise<{ failures: readonly ArchiveFailure[] }>,
    ) {
      return apply(threadIds, run, "archive");
    },
    dismiss(threadId: string, run: () => Promise<{ threadId: string; dismissed: boolean }>) {
      if (threads.has(threadId)) return Promise.resolve();

      return apply(
        [threadId],
        async () => {
          await run();

          return { failures: [] };
        },
        "dismiss",
      );
    },
    release(readyIds: readonly string[]) {
      ready = new Set(readyIds);
      let changed = false;

      for (const [threadId, state] of threads) {
        if (state.kind !== "archived" || ready.has(threadId)) continue;
        threads.delete(threadId);
        changed = true;
      }

      if (changed) publish();
    },
    dismissFailure() {
      if (failureState.kind === "failed") {
        failureState = { kind: "none" };
        publish();
      }
    },
  };
}
