import type { z } from "zod";
import { createJsonLocalStorage } from "@/lib/browser-storage";

interface LastKnownCache<T> {
  key(...scope: ReadonlyArray<string | null>): string;
  read(key: string): T | null;
  write(key: string, value: T): void;
  keys(): string[];
  remove(key: string): void;
  clear(): void;
}

export function createLastKnownCache<T>({
  prefix,
  version,
  schema,
  maxEntries,
  obsoletePrefixes = [],
}: {
  prefix: string;
  version: string;
  schema: z.ZodType<T>;
  maxEntries?: number;
  obsoletePrefixes?: readonly string[];
}): LastKnownCache<T> {
  const storage = createJsonLocalStorage<unknown>();
  const zeroScopeKey = `${prefix}.${version}`;
  const versionPrefix = `${zeroScopeKey}.`;
  let pruned = false;
  let pendingPruneKey: string | null = null;
  let pruneIdleHandle: number | null = null;
  let pruneTimerHandle: ReturnType<typeof setTimeout> | null = null;

  const cancelScheduledPrune = () => {
    pendingPruneKey = null;

    if (pruneIdleHandle !== null && typeof window !== "undefined") {
      window.cancelIdleCallback?.(pruneIdleHandle);
      pruneIdleHandle = null;
    }

    if (pruneTimerHandle !== null) {
      clearTimeout(pruneTimerHandle);
      pruneTimerHandle = null;
    }
  };

  const runDeferredPrune = () => {
    const keyToRetain = pendingPruneKey;
    pendingPruneKey = null;
    pruneIdleHandle = null;
    pruneTimerHandle = null;
    pruneOtherVersions();

    if (keyToRetain !== null) {
      pruneExcessEntries(keyToRetain, false);
    }
  };

  const schedulePrune = (currentKey: string) => {
    pendingPruneKey = currentKey;

    if (pruneIdleHandle !== null || pruneTimerHandle !== null) return;

    if (
      typeof window !== "undefined" &&
      typeof window.requestIdleCallback === "function"
    ) {
      pruneIdleHandle = window.requestIdleCallback(runDeferredPrune, {
        timeout: 1500,
      });

      return;
    }

    pruneTimerHandle = setTimeout(runDeferredPrune, 0);
  };

  const pruneOtherVersions = () => {
    if (pruned) return;
    pruned = true;

    try {
      const stale: string[] = [];

      for (let index = 0; index < window.localStorage.length; index += 1) {
        const stored = window.localStorage.key(index);

        if (
          stored !== null &&
          ((stored.startsWith(`${prefix}.`) &&
            stored !== zeroScopeKey &&
            !stored.startsWith(versionPrefix)) ||
            obsoletePrefixes.some(
              (obsoletePrefix) =>
                stored === obsoletePrefix ||
                stored.startsWith(`${obsoletePrefix}.`),
            ))
        ) {
          stale.push(stored);
        }
      }

      for (const key of stale) window.localStorage.removeItem(key);
    } catch {}
  };

  const pruneExcessEntries = (
    currentKey: string,
    reservesCurrentKey: boolean,
  ) => {
    if (maxEntries === undefined) return;

    try {
      const otherKeys: string[] = [];
      let hasCurrentKey = false;

      for (let index = 0; index < window.localStorage.length; index += 1) {
        const stored = window.localStorage.key(index);

        if (stored === currentKey) {
          hasCurrentKey = true;
          continue;
        }

        if (
          stored !== null &&
          (stored === zeroScopeKey || stored.startsWith(versionPrefix))
        ) {
          otherKeys.push(stored);
        }
      }

      const entryLimit = Math.max(1, Math.floor(maxEntries));

      const retainedOtherEntries = Math.max(
        0,
        entryLimit - (reservesCurrentKey || hasCurrentKey ? 1 : 0),
      );

      for (
        let index = 0;
        index < otherKeys.length - retainedOtherEntries;
        index += 1
      ) {
        const key = otherKeys[index];

        if (key !== undefined) window.localStorage.removeItem(key);
      }
    } catch {}
  };

  const ownedKeys = (): string[] => {
    const owned: string[] = [];

    try {
      for (let index = 0; index < window.localStorage.length; index += 1) {
        const stored = window.localStorage.key(index);

        if (
          stored !== null &&
          (stored === zeroScopeKey || stored.startsWith(versionPrefix))
        ) {
          owned.push(stored);
        }
      }
    } catch {}

    return owned;
  };

  return {
    key: (...scope) =>
      [prefix, version, ...scope.map((part) => part ?? "-")].join("."),
    read: (key) => {
      try {
        const stored = storage.getItem(key, null);

        if (stored === null) return null;
        const parsed = schema.safeParse(stored);

        return parsed.success ? parsed.data : null;
      } catch {
        return null;
      }
    },
    write: (key, value) => {
      try {
        storage.setItem(key, value);
      } catch {}

      schedulePrune(key);
    },
    keys: ownedKeys,
    remove: (key) => {
      try {
        storage.removeItem(key);
      } catch {}
    },
    clear: () => {
      cancelScheduledPrune();

      try {
        for (const key of ownedKeys()) window.localStorage.removeItem(key);
      } catch {}
    },
  };
}
