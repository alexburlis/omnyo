import path from "node:path";
import {
  RootSubscription,
  type ParcelWatcherEventBatch,
  type RootSubscriptionArgs,
} from "./root-subscription.js";

export interface SharedRootSubscriptionHandle {
  dispose(): Promise<void>;
}

interface SharedConsumer {
  onEvents: (events: ParcelWatcherEventBatch) => void;
  onReady?: () => void;
  onDroppedEvents: () => void;
  onWatchError: (message: string) => void;
}

interface SharedEntry {
  key: string;
  subscription: RootSubscription;
  consumers: Set<SharedConsumer>;
  status:
    | { kind: "starting" }
    | { kind: "ready" }
    | { kind: "failed"; message: string };
}

const sharedEntries = new Map<string, SharedEntry>();

function buildSharedKey(args: RootSubscriptionArgs): string {
  return JSON.stringify([
    path.resolve(args.rootPath),
    args.shallow === true,
    args.platform ?? process.platform,
    args.subscribeOptions?.backend ?? null,
    (args.subscribeOptions?.ignore ?? [])
      .map((entry) =>
        typeof entry === "string" ? `path:${entry}` : `regexp:${entry}`,
      )
      .sort(),
  ]);
}

export function acquireSharedRootSubscription(
  args: RootSubscriptionArgs,
): SharedRootSubscriptionHandle {
  const key = buildSharedKey(args);

  const consumer: SharedConsumer = {
    onEvents: args.onEvents,
    onReady: args.onReady,
    onDroppedEvents: args.onDroppedEvents,
    onWatchError: args.onWatchError,
  };

  let entry = sharedEntries.get(key);

  if (entry === undefined) {
    const consumers = new Set<SharedConsumer>([consumer]);

    const created: SharedEntry = {
      key,
      consumers,
      status: { kind: "starting" },
      subscription: new RootSubscription({
        rootPath: args.rootPath,
        subscribeOptions: args.subscribeOptions,
        shallow: args.shallow,
        platform: args.platform,
        retryDelayMs: args.retryDelayMs,
        maxRetryDelayMs: args.maxRetryDelayMs,
        retryResetStabilityMs: args.retryResetStabilityMs,
        onEvents: (events) => {
          for (const target of [...created.consumers]) {
            if (created.consumers.has(target)) {
              target.onEvents(events);
            }
          }
        },
        onDroppedEvents: () => {
          for (const target of [...created.consumers]) {
            if (created.consumers.has(target)) {
              target.onDroppedEvents();
            }
          }
        },
        onReady: () => {
          if (created.status.kind === "ready") return;
          created.status = { kind: "ready" };

          for (const target of [...created.consumers]) {
            if (created.consumers.has(target)) target.onReady?.();
          }
        },
        onWatchError: (message) => {
          created.status = { kind: "failed", message };

          for (const target of [...created.consumers]) {
            if (created.consumers.has(target)) {
              target.onWatchError(message);
            }
          }
        },
      }),
    };

    sharedEntries.set(key, created);
    entry = created;
    created.subscription.start();
  } else {
    entry.consumers.add(consumer);
    const activeEntry = entry;

    const status = activeEntry.status;

    if (status.kind !== "starting") {
      queueMicrotask(() => {
        if (
          activeEntry.status !== status ||
          !activeEntry.consumers.has(consumer)
        )
          return;

        if (status.kind === "ready") consumer.onReady?.();
        else consumer.onWatchError(status.message);
      });
    }
  }

  const ownedEntry = entry;
  let disposed = false;

  return {
    dispose() {
      if (disposed) {
        return Promise.resolve();
      }

      disposed = true;
      ownedEntry.consumers.delete(consumer);

      if (
        ownedEntry.consumers.size === 0 &&
        sharedEntries.get(ownedEntry.key) === ownedEntry
      ) {
        sharedEntries.delete(ownedEntry.key);

        return ownedEntry.subscription.dispose();
      }

      return Promise.resolve();
    },
  };
}
