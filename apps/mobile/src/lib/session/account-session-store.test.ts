import type { MobileAccountSession } from "@omnyo/connect-client";
import { describe, expect, it } from "vitest";
import type { SecureStorageLike } from "../profiles/secure-storage";
import {
  ACCOUNT_SESSIONS_INDEX_KEY,
  createAccountSessionStore,
} from "./account-session-store";

function createMemoryStorage(
  initial: Record<string, string> = {},
): SecureStorageLike & { dump(): Record<string, string> } {
  const map = new Map<string, string>(Object.entries(initial));

  return {
    getItem: async (key) => map.get(key) ?? null,
    setItem: async (key, value) => {
      map.set(key, value);
    },
    deleteItem: async (key) => {
      map.delete(key);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

function makeSession(id = "ms_1", token = "omnyoms_1"): MobileAccountSession {
  return {
    sessionId: id,
    sessionToken: token,
    expiresAt: Date.UTC(2027, 0, 1),
    user: {
      id: "user_1",
      name: "Alex",
      email: "alex@example.com",
      githubLogin: "alex",
    },
  };
}

describe("createAccountSessionStore", () => {
  it("persists sessions with random key IDs and reloads them in a fresh store", async () => {
    const storage = createMemoryStorage();
    let seq = 0;
    const first = createAccountSessionStore(storage, () => `hex_${++seq}`);

    const loaded = await first.load();
    expect(loaded).toEqual({ status: "ready", sessions: {}, loadError: null });

    const session = makeSession();
    await first.save("https://omnyo.link/extra", session);

    expect(first.getForApex("https://omnyo.link")).toEqual(session);
    expect(first.getForServerUrl("https://home.omnyo.link")).toEqual(session);
    expect(storage.dump()).toEqual({
      "omnyo.connectAccountSession.hex_1": JSON.stringify({
        apexUrl: "https://omnyo.link",
        session,
      }),
      [ACCOUNT_SESSIONS_INDEX_KEY]: JSON.stringify({
        entries: [{ keyId: "hex_1", apexUrl: "https://omnyo.link" }],
      }),
    });

    const reloaded = createAccountSessionStore(storage);
    await reloaded.load();
    expect(reloaded.getForApex("https://omnyo.link")).toEqual(session);
    expect(reloaded.getForServerUrl("https://home.omnyo.link")).toEqual(
      session,
    );
  });

  it("reuses the existing key ID on overwrite and clears entries cleanly", async () => {
    const storage = createMemoryStorage();
    let seq = 0;
    const store = createAccountSessionStore(storage, () => `hex_${++seq}`);

    await store.save("https://omnyo.link", makeSession("ms_1", "omnyoms_1"));
    const updated = makeSession("ms_2", "omnyoms_2");
    await store.save("https://omnyo.link", updated);

    expect(seq).toBe(1);
    expect(store.getForApex("https://omnyo.link")).toEqual(updated);

    await store.save(
      "https://stg.omnyo.link",
      makeSession("ms_stg", "omnyoms_stg"),
    );
    expect(seq).toBe(2);

    await store.clear("https://omnyo.link");
    expect(store.getForApex("https://omnyo.link")).toBeNull();
    expect(store.getForApex("https://stg.omnyo.link")).not.toBeNull();
    expect(storage.dump()["omnyo.connectAccountSession.hex_1"]).toBeUndefined();

    await store.clearAll();
    expect(store.getSnapshot().sessions).toEqual({});
    expect(storage.dump()).toEqual({});
  });

  it("ignores corrupt per-entry payloads while preserving valid sessions", async () => {
    const valid = makeSession("ms_good", "omnyoms_good");

    const storage = createMemoryStorage({
      [ACCOUNT_SESSIONS_INDEX_KEY]: JSON.stringify({
        entries: [
          { keyId: "good1", apexUrl: "https://omnyo.link" },
          { keyId: "bad1", apexUrl: "https://stg.omnyo.link" },
        ],
      }),
      "omnyo.connectAccountSession.good1": JSON.stringify({
        apexUrl: "https://omnyo.link",
        session: valid,
      }),
      "omnyo.connectAccountSession.bad1": JSON.stringify({
        apexUrl: "https://stg.omnyo.link",
        session: { broken: true },
      }),
    });

    const store = createAccountSessionStore(storage);
    const snapshot = await store.load();
    expect(snapshot.status).toBe("ready");
    expect(store.getForApex("https://omnyo.link")).toEqual(valid);
    expect(store.getForApex("https://stg.omnyo.link")).toBeNull();
  });
});
