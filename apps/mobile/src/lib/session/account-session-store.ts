import {
  deriveConnectBaseUrl,
  mobileAccountSessionSchema,
  type MobileAccountSession,
} from "@omnyo/connect-client";
import { z } from "zod";
import {
  SECURE_STORAGE_MAX_VALUE_BYTES,
  utf8ByteLength,
  type SecureStorageLike,
} from "../profiles/secure-storage";

export const ACCOUNT_SESSIONS_INDEX_KEY = "omnyo.connectAccountSessions.index";

const ACCOUNT_SESSION_KEY_PREFIX = "omnyo.connectAccountSession.";

const KEY_ID_PATTERN = /^[a-z0-9._-]+$/u;

const indexSchema = z
  .object({
    entries: z.array(
      z
        .object({
          keyId: z.string().regex(KEY_ID_PATTERN),
          apexUrl: z.string().url(),
        })
        .strict(),
    ),
  })
  .strict();

const storedEntrySchema = z
  .object({
    apexUrl: z.string().url(),
    session: mobileAccountSessionSchema,
  })
  .strict();

export type StoredConnectAccountSession = z.infer<typeof storedEntrySchema>;

export interface AccountSessionStoreState {
  status: "idle" | "loading" | "ready" | "error";
  sessions: Readonly<Record<string, MobileAccountSession>>;
  loadError: string | null;
}

export interface AccountSessionStore {
  load(): Promise<AccountSessionStoreState>;
  getSnapshot(): AccountSessionStoreState;
  subscribe(listener: () => void): () => void;
  getForApex(apexUrl: string): MobileAccountSession | null;
  getForServerUrl(serverUrl: string): MobileAccountSession | null;
  save(apexUrl: string, session: MobileAccountSession): Promise<void>;
  clear(apexUrl: string): Promise<void>;
  clearAll(): Promise<void>;
}

function normalizeApexOrigin(apexUrl: string): string {
  return new URL(apexUrl).origin;
}

function defaultKeyId(): string {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);

  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function storageKey(keyId: string): string {
  return `${ACCOUNT_SESSION_KEY_PREFIX}${keyId}`;
}

function serializeEntry(entry: StoredConnectAccountSession): string {
  const json = JSON.stringify(entry);
  const bytes = utf8ByteLength(json);

  if (bytes > SECURE_STORAGE_MAX_VALUE_BYTES) {
    throw new Error(
      `Account session for ${entry.apexUrl} exceeds ${SECURE_STORAGE_MAX_VALUE_BYTES} bytes`,
    );
  }

  return json;
}

export function createAccountSessionStore(
  storage: SecureStorageLike,
  generateKeyId: () => string = defaultKeyId,
): AccountSessionStore {
  const listeners = new Set<() => void>();
  const keyIds = new Map<string, string>();

  let state: AccountSessionStoreState = {
    status: "idle",
    sessions: {},
    loadError: null,
  };

  let loadPromise: Promise<AccountSessionStoreState> | null = null;
  let mutationChain: Promise<unknown> = Promise.resolve();

  function setState(next: AccountSessionStoreState): void {
    state = next;

    for (const listener of listeners) listener();
  }

  async function writeVerified(key: string, value: string): Promise<void> {
    await storage.setItem(key, value);

    if ((await storage.getItem(key)) !== value) {
      throw new Error(`Could not verify stored value for ${key}`);
    }
  }

  async function persistIndex(): Promise<void> {
    const entries = [...keyIds.entries()].map(([apexUrl, keyId]) => ({
      keyId,
      apexUrl,
    }));

    await writeVerified(
      ACCOUNT_SESSIONS_INDEX_KEY,
      JSON.stringify({ entries }),
    );
  }

  async function doLoad(): Promise<AccountSessionStoreState> {
    setState({ ...state, status: "loading", loadError: null });

    try {
      const rawIndex = await storage.getItem(ACCOUNT_SESSIONS_INDEX_KEY);

      const parsedIndex =
        rawIndex === null
          ? { entries: [] }
          : indexSchema.parse(JSON.parse(rawIndex));

      const loaded: Record<string, MobileAccountSession> = {};
      keyIds.clear();

      await Promise.all(
        parsedIndex.entries.map(async (entry) => {
          const apexOrigin = normalizeApexOrigin(entry.apexUrl);
          const rawEntry = await storage.getItem(storageKey(entry.keyId));

          if (rawEntry === null) return;
          const parsedEntry = storedEntrySchema.safeParse(JSON.parse(rawEntry));

          if (!parsedEntry.success) return;
          keyIds.set(apexOrigin, entry.keyId);
          loaded[apexOrigin] = parsedEntry.data.session;
        }),
      );

      setState({ status: "ready", sessions: loaded, loadError: null });

      return state;
    } catch (error) {
      const loadError = error instanceof Error ? error.message : String(error);
      setState({ ...state, status: "error", loadError });
      throw error;
    }
  }

  function load(): Promise<AccountSessionStoreState> {
    if (state.status === "ready") return Promise.resolve(state);

    if (!loadPromise) {
      loadPromise = doLoad().finally(() => {
        loadPromise = null;
      });
    }

    return loadPromise;
  }

  function mutate<T>(fn: () => Promise<T>): Promise<T> {
    const run = mutationChain.then(load).then(fn);
    mutationChain = run.catch(() => undefined);

    return run;
  }

  function getForApex(apexUrl: string): MobileAccountSession | null {
    try {
      return state.sessions[normalizeApexOrigin(apexUrl)] ?? null;
    } catch {
      return null;
    }
  }

  function getForServerUrl(serverUrl: string): MobileAccountSession | null {
    try {
      return getForApex(deriveConnectBaseUrl(serverUrl));
    } catch {
      return null;
    }
  }

  return {
    load,
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    getForApex,
    getForServerUrl,
    save(apexUrl, session) {
      return mutate(async () => {
        const apexOrigin = normalizeApexOrigin(apexUrl);
        const keyId = keyIds.get(apexOrigin) ?? generateKeyId();
        const json = serializeEntry({ apexUrl: apexOrigin, session });
        await writeVerified(storageKey(keyId), json);
        keyIds.set(apexOrigin, keyId);
        await persistIndex();
        setState({
          ...state,
          sessions: { ...state.sessions, [apexOrigin]: session },
        });
      });
    },
    clear(apexUrl) {
      return mutate(async () => {
        const apexOrigin = normalizeApexOrigin(apexUrl);
        const keyId = keyIds.get(apexOrigin);

        if (keyId === undefined && !(apexOrigin in state.sessions)) return;

        keyIds.delete(apexOrigin);
        await persistIndex();

        if (keyId !== undefined) {
          await storage.deleteItem(storageKey(keyId));
        }

        const nextSessions = { ...state.sessions };
        delete nextSessions[apexOrigin];
        setState({ ...state, sessions: nextSessions });
      });
    },
    clearAll() {
      return mutate(async () => {
        const ids = [...keyIds.values()];
        keyIds.clear();
        await storage.deleteItem(ACCOUNT_SESSIONS_INDEX_KEY);
        await Promise.all(ids.map((id) => storage.deleteItem(storageKey(id))));
        setState({ ...state, sessions: {} });
      });
    },
  };
}
