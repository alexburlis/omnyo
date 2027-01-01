import { useCallback, useMemo } from "react";
import { useLocation } from "react-router-dom";
import { useLatestRef } from "@/hooks/useLatestRef";
import { createViewStateStore, type ViewStateStore } from "./view-state-store";

const VIEW_STATE_STORAGE_KEY = "omnyo.viewState";

const VIEW_STATE_MAX_RECORDS = 2_000;

const VIEW_STATE_MAX_STORED_RECORDS = 200;

const VIEW_STATE_MAX_STORED_VALUE_LENGTH = 4_096;

const VIEW_STATE_MAX_VALUE_LENGTH = 262_144;

let appStore: ViewStateStore | null = null;

function appViewStateStore(): ViewStateStore {
  appStore ??= createViewStateStore({
    getStorage: () => window.sessionStorage,
    storageKey: VIEW_STATE_STORAGE_KEY,
    maxRecords: VIEW_STATE_MAX_RECORDS,
    maxStoredRecords: VIEW_STATE_MAX_STORED_RECORDS,
    maxStoredValueLength: VIEW_STATE_MAX_STORED_VALUE_LENGTH,
    maxValueLength: VIEW_STATE_MAX_VALUE_LENGTH,
    onStorageUnavailable: (error) => {
      console.warn(
        "Session storage is unavailable, so view positions last only until this window reloads",
        error,
      );
    },
  });

  return appStore;
}

export function resetViewStateStoreForTest(): void {
  appStore = null;
}

/**
 * A view's snapshot for one history entry. The object is bound to the entry
 * it was returned for, so a cleanup that captured it still writes to the entry
 * the view is leaving after the route has changed.
 */
export interface ViewStateSlot<T> {
  /**
   * The snapshot saved for this history entry, else the newest one saved for
   * the same URL and slot, else null. A value `isValue` rejects reads as null.
   */
  read(): T | null;
  /**
   * The snapshot saved for exactly this history entry, else null. Non-null
   * means the reader came back to this entry (Back, Forward or a reload), so
   * a view can tell that from a new visit to the same URL.
   */
  readEntry(): T | null;
  /**
   * Save a JSON snapshot for this history entry. One over 4,096 characters is
   * kept until the window reloads instead of across the reload. Throws for a
   * non-JSON value or one over 262,144 characters.
   */
  write(value: T): void;
}

export function useViewStateSlot<T>(
  slotId: string,
  isValue: (value: unknown) => value is T,
): ViewStateSlot<T> {
  const { key, pathname, search, hash } = useLocation();
  const url = `${pathname}${search}${hash}`;
  const isValueRef = useLatestRef(isValue);

  return useMemo<ViewStateSlot<T>>(() => {
    const entry = { key, url };

    return {
      read: () => {
        const value = appViewStateStore().read(entry, slotId);

        return value !== null && isValueRef.current(value) ? value : null;
      },
      readEntry: () => {
        const value = appViewStateStore().readEntry(entry, slotId);

        return value !== null && isValueRef.current(value) ? value : null;
      },
      write: (value) => {
        appViewStateStore().write(entry, slotId, value);
      },
    };
  }, [isValueRef, key, slotId, url]);
}

export function useCollectionHistory() {
  const { key, pathname, search, hash } = useLocation();

  return useCallback(
    <T>(name: string, valid: (value: unknown) => value is T) => {
      const entry = { key, url: pathname + search + hash };
      const slot = "collection:" + name;

      return {
        readEntry() {
          const value = appViewStateStore().readEntry(entry, slot);

          return !hash && valid(value) ? value : null;
        },
        write(value: T) {
          appViewStateStore().write(entry, slot, value);
        },
      };
    },
    [key, pathname, search, hash],
  );
}
