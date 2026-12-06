import { describe, expect, it, vi } from "vitest";
import {
  createViewStateStore,
  type ViewStateEntry,
  type ViewStateStorage,
} from "./view-state-store";

const STORAGE_KEY = "test.viewState";

function memoryStorage(): ViewStateStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();

  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

function storeOver(
  storage: ViewStateStorage,
  overrides: {
    maxRecords?: number;
    maxStoredRecords?: number;
    maxStoredValueLength?: number;
    maxValueLength?: number;
  } = {},
) {
  const onStorageUnavailable = vi.fn();

  const store = createViewStateStore({
    getStorage: () => storage,
    storageKey: STORAGE_KEY,
    maxRecords: overrides.maxRecords ?? 50,
    maxStoredRecords: overrides.maxStoredRecords ?? 50,
    maxStoredValueLength: overrides.maxStoredValueLength ?? 1_000,
    maxValueLength: overrides.maxValueLength ?? 1_000,
    onStorageUnavailable,
  });

  return { store, onStorageUnavailable };
}

const chatA1: ViewStateEntry = { key: "k1", url: "/threads/a" };

const chatA2: ViewStateEntry = { key: "k2", url: "/threads/a" };

const chatB: ViewStateEntry = { key: "k3", url: "/threads/b" };

describe("view state store", () => {
  it("returns each history entry's own snapshot", () => {
    const { store } = storeOver(memoryStorage());

    store.write(chatA1, "timeline", { top: 10 });
    store.write(chatA2, "timeline", { top: 20 });

    expect(store.read(chatA1, "timeline")).toEqual({ top: 10 });
    expect(store.read(chatA2, "timeline")).toEqual({ top: 20 });
  });

  it("falls back to the newest snapshot for the same URL and slot on a fresh entry", () => {
    const { store } = storeOver(memoryStorage());

    store.write(chatA1, "timeline", { top: 10 });
    store.write(chatA2, "timeline", { top: 20 });
    store.write(chatA1, "timeline", { top: 30 });

    expect(store.read({ key: "fresh", url: "/threads/a" }, "timeline")).toEqual(
      { top: 30 },
    );
    expect(store.read({ key: "fresh", url: "/threads/a" }, "other")).toBeNull();
    expect(store.read({ key: "fresh", url: "/threads/c" }, "timeline")).toBe(
      null,
    );
  });

  it("reads only the entry's own snapshot through readEntry", () => {
    const { store } = storeOver(memoryStorage());

    store.write(chatA1, "timeline", { top: 10 });

    expect(store.readEntry(chatA1, "timeline")).toEqual({ top: 10 });
    expect(
      store.readEntry({ key: "fresh", url: chatA1.url }, "timeline"),
    ).toBeNull();
  });

  it("does not match a reused entry key with a different URL", () => {
    const { store } = storeOver(memoryStorage());

    store.write({ key: "default", url: "/threads/a" }, "timeline", 1);

    expect(store.read({ key: "default", url: "/threads/b" }, "timeline")).toBe(
      null,
    );
  });

  it("returns copies so callers cannot change a saved snapshot", () => {
    const { store } = storeOver(memoryStorage());
    store.write(chatB, "board", { columns: [1] });
    const first = store.read(chatB, "board") as { columns: number[] };
    first.columns.push(2);

    expect(store.read(chatB, "board")).toEqual({ columns: [1] });
  });

  it("drops the oldest superseded snapshots beyond the bound", () => {
    const { store } = storeOver(memoryStorage(), { maxRecords: 1 });
    const chatA3: ViewStateEntry = { key: "k4", url: "/threads/a" };

    store.write(chatA1, "timeline", 1);
    store.write(chatA2, "timeline", 2);
    store.write(chatA3, "timeline", 3);

    expect(store.readEntry(chatA1, "timeline")).toBeNull();
    expect(store.readEntry(chatA2, "timeline")).toBe(2);
    expect(store.readEntry(chatA3, "timeline")).toBe(3);
  });

  it("never drops a page's newest snapshot, however many newer records follow", () => {
    const { store } = storeOver(memoryStorage(), { maxRecords: 2 });

    store.write(chatB, "board", { top: 640 });

    for (let index = 0; index < 500; index += 1) {
      store.write(
        { key: `later-${index}`, url: `/threads/${index % 7}` },
        "timeline",
        index,
      );
    }

    expect(store.read({ key: "return", url: chatB.url }, "board")).toEqual({
      top: 640,
    });
    expect(store.readEntry(chatB, "board")).toEqual({ top: 640 });
  });

  it("mirrors only the newest records to the storage", () => {
    const storage = memoryStorage();
    const { store } = storeOver(storage, { maxStoredRecords: 2 });

    store.write(chatA1, "timeline", 1);
    store.write(chatA2, "timeline", 2);
    store.write(chatB, "timeline", 3);

    expect(store.readEntry(chatA1, "timeline")).toBe(1);
    expect(
      JSON.parse(storage.data.get(STORAGE_KEY) ?? "{}").records,
    ).toHaveLength(2);
  });

  it("restores records written by an earlier load of this window", () => {
    const storage = memoryStorage();
    storeOver(storage).store.write(chatA1, "timeline", { top: 10 });

    expect(storeOver(storage).store.read(chatA1, "timeline")).toEqual({
      top: 10,
    });
  });

  it("ignores stored data in an unknown shape", () => {
    const storage = memoryStorage();
    storage.setItem(STORAGE_KEY, "not json");
    expect(storeOver(storage).store.read(chatA1, "timeline")).toBeNull();

    storage.setItem(STORAGE_KEY, JSON.stringify({ version: 99, records: [] }));
    expect(storeOver(storage).store.read(chatA1, "timeline")).toBeNull();
  });

  it("keeps working in memory and reports once when storage throws", () => {
    const failure = new Error("storage disabled");

    const storage: ViewStateStorage = {
      getItem: () => {
        throw failure;
      },
      setItem: () => {
        throw failure;
      },
    };

    const { store, onStorageUnavailable } = storeOver(storage);

    store.write(chatA1, "timeline", { top: 10 });
    store.write(chatA2, "timeline", { top: 20 });

    expect(store.read(chatA1, "timeline")).toEqual({ top: 10 });
    expect(onStorageUnavailable).toHaveBeenCalledTimes(1);
    expect(onStorageUnavailable).toHaveBeenCalledWith(failure);
  });

  it("falls back to memory when a write exceeds the storage quota", () => {
    const storage = memoryStorage();
    const quota = new Error("QuotaExceededError");
    const { store, onStorageUnavailable } = storeOver(storage);
    store.write(chatA1, "timeline", 1);
    storage.setItem = () => {
      throw quota;
    };

    store.write(chatA2, "timeline", 2);

    expect(store.read(chatA2, "timeline")).toBe(2);
    expect(onStorageUnavailable).toHaveBeenCalledWith(quota);
  });

  it("keeps a large snapshot for the session and leaves it out of the storage", () => {
    const storage = memoryStorage();

    const { store } = storeOver(storage, {
      maxStoredValueLength: 10,
      maxValueLength: 100,
    });

    const large = "x".repeat(40);

    store.write(chatA1, "timeline", "small");
    store.write(chatA2, "timeline", large);

    expect(store.readEntry(chatA2, "timeline")).toBe(large);
    expect(store.readEntry(chatA1, "timeline")).toBe("small");

    const reloaded = storeOver(storage, {
      maxStoredValueLength: 10,
      maxValueLength: 100,
    }).store;

    expect(reloaded.readEntry(chatA1, "timeline")).toBe("small");
    expect(reloaded.readEntry(chatA2, "timeline")).toBeNull();
  });

  it("rejects values that are not JSON or are too large", () => {
    const { store } = storeOver(memoryStorage(), { maxValueLength: 10 });

    expect(() => store.write(chatA1, "timeline", undefined)).toThrow(TypeError);
    expect(() => store.write(chatA1, "timeline", "x".repeat(20))).toThrow(
      RangeError,
    );

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => store.write(chatA1, "timeline", cyclic)).toThrow(TypeError);
    expect(store.read(chatA1, "timeline")).toBeNull();
  });
});
