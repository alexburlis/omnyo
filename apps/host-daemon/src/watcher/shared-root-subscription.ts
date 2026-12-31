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
  readyNotified: boolean;
}

interface SharedEntry {
  key: string;
  subscription: RootSubscription;
  consumers: Set<SharedConsumer>;
  ready: boolean;
  lastError: string | null;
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
    readyNotified: false,
  };

  let entry = sharedEntries.get(key);

  if (entry === undefined) {
    const consumers = new Set<SharedConsumer>([consumer]);

    const created: SharedEntry = {
      key,
      consumers,
      ready: false,
      lastError: null,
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
          created.ready = true;
          created.lastError = null;

          for (const target of [...created.consumers]) {
            if (created.consumers.has(target) && !target.readyNotified) {
              target.readyNotified = true;
              target.onReady?.();
            }
          }
        },
        onWatchError: (message) => {
          created.lastError = message;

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

    if (activeEntry.ready) {
      consumer.readyNotified = true;
      queueMicrotask(() => {
        if (activeEntry.consumers.has(consumer)) {
          consumer.onReady?.();
        }
      });
    } else if (activeEntry.lastError !== null) {
      const lastError = activeEntry.lastError;
      queueMicrotask(() => {
        if (activeEntry.consumers.has(consumer)) {
          consumer.onWatchError(lastError);
        }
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
