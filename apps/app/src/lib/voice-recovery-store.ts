export interface VoiceRecoveryRecord {
  recordingId: string;
  name: string;
  mimeType: string;
  promptContext?: string;
  createdAtMs: number;
  blob: Blob;
}

const DB_NAME = "omnyo-voice-recovery";

const STORE_NAME = "recordings";

const DB_VERSION = 1;

const MAX_ENTRIES = 5;

const MAX_AGE_MS = 24 * 60 * 60 * 1000;

function openRecoveryDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;

        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, {
            keyPath: "recordingId",
          });

          store.createIndex("createdAtMs", "createdAtMs", { unique: false });
        }
      };

      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function finishTransaction(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
    tx.onabort = () => resolve();
  });
}

function readAllRecords(store: IDBObjectStore): Promise<VoiceRecoveryRecord[]> {
  return new Promise((resolve) => {
    const request = store.getAll();

    request.onsuccess = () => {
      const result: unknown = request.result;
      resolve(Array.isArray(result) ? (result as VoiceRecoveryRecord[]) : []);
    };

    request.onerror = () => resolve([]);
  });
}

function pruneStore(
  store: IDBObjectStore,
  records: VoiceRecoveryRecord[],
): void {
  const cutoff = Date.now() - MAX_AGE_MS;
  const fresh: VoiceRecoveryRecord[] = [];

  for (const record of records) {
    if (record.createdAtMs < cutoff) {
      store.delete(record.recordingId);
    } else {
      fresh.push(record);
    }
  }

  if (fresh.length <= MAX_ENTRIES) {
    return;
  }

  fresh.sort((left, right) => left.createdAtMs - right.createdAtMs);
  const excess = fresh.length - MAX_ENTRIES;

  for (let index = 0; index < excess; index += 1) {
    const oldest = fresh[index];

    if (oldest) {
      store.delete(oldest.recordingId);
    }
  }
}

export async function saveVoiceRecordingForRecovery(
  record: VoiceRecoveryRecord,
): Promise<void> {
  const db = await openRecoveryDb();

  if (!db) {
    return;
  }

  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    store.put(record);
    const all = await readAllRecords(store);
    pruneStore(store, all);
    await finishTransaction(tx);
  } catch {
    return;
  } finally {
    db.close();
  }
}

export async function deleteVoiceRecordingRecovery(
  recordingId: string,
): Promise<void> {
  const db = await openRecoveryDb();

  if (!db) {
    return;
  }

  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).delete(recordingId);
    await finishTransaction(tx);
  } catch {
    return;
  } finally {
    db.close();
  }
}

export async function pruneVoiceRecordingRecoveries(): Promise<void> {
  const db = await openRecoveryDb();

  if (!db) {
    return;
  }

  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const all = await readAllRecords(store);
    pruneStore(store, all);
    await finishTransaction(tx);
  } catch {
    return;
  } finally {
    db.close();
  }
}
