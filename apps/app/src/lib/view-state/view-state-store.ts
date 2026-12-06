/**
 * Tab-scoped view-state snapshots keyed by history entry.
 *
 * A view (a chat timeline, a plugin board, a canvas camera) saves a small JSON
 * snapshot per (history entry, slot). Back and Forward return to an entry and
 * read its own snapshot. A fresh entry for the same URL, such as a space tile
 * reopening the last chat, has no snapshot of its own and reads the newest one
 * saved for that URL and slot instead.
 *
 * Records live in memory for the session. The newest snapshot of every URL
 * and slot is never dropped, so returning to a page always finds its last
 * position; only snapshots a newer one for the same URL has superseded are
 * bounded, to `maxRecords`, oldest first. The newest `maxStoredRecords` are
 * mirrored to one sessionStorage key, so they survive a reload of this
 * window. A snapshot longer than
 * `maxStoredValueLength` stays in memory only: it is restored for the rest of
 * the session and not after a reload, so one large view cannot fill the
 * storage. When the storage throws (disabled, private mode, quota), the store
 * keeps working in memory for the rest of the session and reports the storage
 * failure once.
 */

export interface ViewStateEntry {
  /** The history entry's `location.key`. */
  key: string;
  /** The entry's pathname, search and hash. */
  url: string;
}

export interface ViewStateStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface ViewStateStore {
  /** The entry's own snapshot, else the newest one for the same URL and slot. */
  read(entry: ViewStateEntry, slotId: string): unknown;
  /** The entry's own snapshot only: non-null means the reader returned to this entry. */
  readEntry(entry: ViewStateEntry, slotId: string): unknown;
  write(entry: ViewStateEntry, slotId: string, value: unknown): void;
}

interface ViewStateRecord {
  key: string;
  url: string;
  slot: string;
  value: string;
}

interface ViewStateStoreOptions {
  getStorage: () => ViewStateStorage;
  storageKey: string;
  /** Most superseded snapshots kept in memory; the newest of each URL and slot is kept besides. */
  maxRecords: number;
  /** Most snapshots mirrored to the storage, newest first. */
  maxStoredRecords: number;
  /** Longest serialized snapshot mirrored to the storage; longer ones are kept in memory only. */
  maxStoredValueLength: number;
  /** Longest serialized snapshot accepted at all; `write` throws beyond it. */
  maxValueLength: number;
  onStorageUnavailable: (error: unknown) => void;
}

const STORED_VERSION = 1;

function isRecord(value: unknown): value is ViewStateRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;

  return (
    typeof record.key === "string" &&
    typeof record.url === "string" &&
    typeof record.slot === "string" &&
    typeof record.value === "string"
  );
}

function parseStoredRecords(raw: string | null): ViewStateRecord[] {
  if (raw === null) return [];
  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as { version?: unknown }).version !== STORED_VERSION
  ) {
    return [];
  }

  const records = (parsed as { records?: unknown }).records;

  return Array.isArray(records) ? records.filter(isRecord) : [];
}

function findLastIndex(
  records: readonly ViewStateRecord[],
  matches: (record: ViewStateRecord) => boolean,
): number {
  for (let index = records.length - 1; index >= 0; index -= 1) {
    if (matches(records[index]!)) return index;
  }

  return -1;
}

/**
 * The records to keep: every URL and slot's newest snapshot, plus the newest
 * `maxRecords` of the superseded ones. Order is preserved.
 */
function retainRecords(
  records: readonly ViewStateRecord[],
  maxRecords: number,
): ViewStateRecord[] {
  const newest = new Map<string, number>();

  records.forEach((record, index) => {
    newest.set(JSON.stringify([record.url, record.slot]), index);
  });

  let surplus = records.length - newest.size - maxRecords;

  if (surplus <= 0) return [...records];
  const current = new Set(newest.values());

  return records.filter((_, index) => {
    if (current.has(index) || surplus <= 0) return true;
    surplus -= 1;

    return false;
  });
}

function serializeValue(value: unknown, maxValueLength: number): string {
  const serialized = JSON.stringify(value);

  if (serialized === undefined) {
    throw new TypeError("View state must be a JSON value");
  }

  if (serialized.length > maxValueLength) {
    throw new RangeError(
      `View state is ${serialized.length} characters; the limit is ${maxValueLength}`,
    );
  }

  return serialized;
}

export function createViewStateStore({
  getStorage,
  storageKey,
  maxRecords,
  maxStoredRecords,
  maxStoredValueLength,
  maxValueLength,
  onStorageUnavailable,
}: ViewStateStoreOptions): ViewStateStore {
  let records: ViewStateRecord[] | null = null;
  let storageAvailable = true;

  const storageFailed = (error: unknown) => {
    storageAvailable = false;
    onStorageUnavailable(error);
  };

  const load = (): ViewStateRecord[] => {
    if (records !== null) return records;
    let raw: string | null = null;

    try {
      raw = getStorage().getItem(storageKey);
    } catch (error) {
      storageFailed(error);
    }

    records = retainRecords(parseStoredRecords(raw), maxRecords);

    return records;
  };

  const persist = (next: readonly ViewStateRecord[]) => {
    if (!storageAvailable) return;

    try {
      getStorage().setItem(
        storageKey,
        JSON.stringify({
          version: STORED_VERSION,
          records: next
            .filter((record) => record.value.length <= maxStoredValueLength)
            .slice(-maxStoredRecords),
        }),
      );
    } catch (error) {
      storageFailed(error);
    }
  };

  const entryIndex = (
    current: readonly ViewStateRecord[],
    entry: ViewStateEntry,
    slotId: string,
  ) =>
    findLastIndex(
      current,
      (record) =>
        record.key === entry.key &&
        record.url === entry.url &&
        record.slot === slotId,
    );

  return {
    readEntry(entry, slotId) {
      const current = load();
      const index = entryIndex(current, entry, slotId);

      return index < 0 ? null : (JSON.parse(current[index]!.value) as unknown);
    },
    read(entry, slotId) {
      const current = load();
      let index = entryIndex(current, entry, slotId);

      if (index < 0) {
        index = findLastIndex(
          current,
          (record) => record.url === entry.url && record.slot === slotId,
        );
      }

      return index < 0 ? null : (JSON.parse(current[index]!.value) as unknown);
    },
    write(entry, slotId, value) {
      const serialized = serializeValue(value, maxValueLength);

      const next = load().filter(
        (record) =>
          !(
            record.key === entry.key &&
            record.url === entry.url &&
            record.slot === slotId
          ),
      );

      next.push({
        key: entry.key,
        url: entry.url,
        slot: slotId,
        value: serialized,
      });
      records = retainRecords(next, maxRecords);
      persist(records);
    },
  };
}
