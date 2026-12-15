import { createHash, randomBytes } from "node:crypto";
import { zstdCompressSync } from "node:zlib";
import { expect, test, vi } from "vitest";

import {
  decodeHistory,
  eligibleHistorySize,
  encodeHistory,
  HistoryCache,
  historyEntry,
  historyFromWire,
  historyToWire,
  historyScope,
  MAX_HISTORY_BYTES,
} from "./history.js";

const history = randomBytes(1024 * 1024).toString("base64");

test.each(["identity", "zstd"])(
  "reuses exact %s bytes across shifted metadata and appended input",
  async (encoding) => {
    function body(turn: string, input: string[]) {
      const bytes = Buffer.from(JSON.stringify({ turn, input }));

      return historyFromWire(
        encoding === "zstd" ? zstdCompressSync(bytes) : bytes,
        encoding,
      );
    }

    const base = (await body("1", [history]))!;
    const current = (await body("next turn", [history, "new text"]))!;
    const patch = encodeHistory(base, current)!;
    expect(patch.byteLength).toBeLessThan(current.bytes.byteLength / 3);
    const restored = decodeHistory(base, patch)!;
    expect(restored.digest).toBe(current.digest);
    const wire = (await historyToWire(restored, encoding))!;
    expect((await historyFromWire(wire, encoding))?.digest).toBe(
      current.digest,
    );
    expect(Buffer.from(restored.bytes).equals(current.bytes)).toBe(true);
  },
);

test("reuses an image-heavy turn across the old 16 MiB boundary in both encodings", async () => {
  const previousSize = 16_608_001;
  const currentSize = 18_232_124;

  const data = createHash("shake256", { outputLength: 14_000_000 })
    .update("image fixture")
    .digest("base64");

  const turn = (length: number) =>
    Buffer.from(
      JSON.stringify({ input: data.slice(0, length - '{"input":""}'.length) }),
    );

  const previous = turn(previousSize);
  const current = turn(currentSize);
  const wire = zstdCompressSync(current);
  expect(current.length).toBe(currentSize);
  expect(wire.length).toBeLessThan(16 * 1024 * 1024);
  const base = historyEntry(previous);

  for (const [body, encoding] of [
    [wire, "zstd"],
    [current, "identity"],
  ] as const) {
    const entry = await historyFromWire(body, encoding);
    expect(entry).not.toBeNull();
    const patch = encodeHistory(base, entry!)!;
    expect(patch.length).toBeLessThan(2 * 1024 * 1024);
    const restored = decodeHistory(base, patch)!;
    expect(current.equals(restored.bytes)).toBe(true);
    const cache = new HistoryCache();
    cache.set("large", restored);
    expect(cache.get("large")).toBe(restored);
    cache.clear();
  }
});

test("declines malformed and over-budget Zstd before negotiation", async () => {
  expect(await historyFromWire(randomBytes(65536), "zstd")).toBeNull();

  const tooLarge = zstdCompressSync(
    Buffer.concat([randomBytes(128 * 1024), Buffer.alloc(MAX_HISTORY_BYTES)]),
  );

  expect(await historyFromWire(tooLarge, "zstd")).toBeNull();
});

test("rejects malformed patches, wrong bases, corruption and oversized expansions", () => {
  const base = historyEntry(Buffer.from(history));
  const current = historyEntry(Buffer.from(history + "tail"));
  const patch = encodeHistory(base, current)!;
  expect(decodeHistory(undefined, patch)).toBeNull();
  expect(decodeHistory(current, patch)).toBeNull();
  expect(decodeHistory(base, patch.subarray(0, 75))).toBeNull();

  for (const offset of [0, 4, 8, 12, 44, patch.length - 4]) {
    const corrupt = Buffer.from(patch);
    corrupt.writeUInt32LE(0xffffffff, offset);
    expect(decodeHistory(base, corrupt)).toBeNull();
  }

  const large = Buffer.alloc(MAX_HISTORY_BYTES);
  patch.copy(large);
  expect(decodeHistory(base, large)).toBeNull();
});

test("keeps the full route when the patch exceeds its tunnel budget or saves no bytes", () => {
  const base = historyEntry(Buffer.alloc(4 * 1024 * 1024, 1));

  const current = historyEntry(
    Buffer.concat([base.bytes, Buffer.alloc(16 * 1024 * 1024, 2)]),
  );

  expect(eligibleHistorySize(current.bytes.length)).toBe(true);
  expect(encodeHistory(base, current)).toBeNull();
  const small = historyEntry(Buffer.concat([base.bytes, Buffer.alloc(1024)]));
  const patch = encodeHistory(base, small)!;
  expect(encodeHistory(base, small, patch.length)).toBeNull();
});

test("sends unrelated, tiny and oversized bodies in full", () => {
  const first = historyEntry(Buffer.from(history));
  expect(
    encodeHistory(first, historyEntry(randomBytes(128 * 1024))),
  ).toBeNull();
  expect(eligibleHistorySize(64 * 1024 - 1)).toBe(false);
  expect(eligibleHistorySize(32 * 1024 * 1024)).toBe(true);
  expect(eligibleHistorySize(32 * 1024 * 1024 + 1)).toBe(false);
});

test("separates credentials and encodings, replaces and expires cached bytes", () => {
  vi.useFakeTimers();
  const cache = new HistoryCache();

  try {
    const key = historyScope("first", null);
    const entry = historyEntry(Buffer.from(history));
    cache.set(key, entry);
    expect(cache.get(historyScope("second", null))).toBeUndefined();
    expect(cache.get(historyScope("first", "zstd"))).toBeUndefined();

    for (let i = 0; i < 64; i++) cache.set(key, entry);
    expect(cache.get(key)).toBe(entry);

    for (let i = 0; i < 32; i++) cache.set(String(i), entry);
    expect(cache.get(key)).toBeUndefined();
    expect(cache.get("31")).toBe(entry);
    vi.advanceTimersByTime(300_000);
    expect(cache.get("31")).toBeUndefined();
    cache.set(key, entry);
    cache.clear();
    expect(cache.get(key)).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

test("evicts oldest bodies by byte budget before reaching the session limit", () => {
  const cache = new HistoryCache();
  const entry = historyEntry(Buffer.alloc(16 * 1024 * 1024));

  for (let i = 0; i < 5; i++) cache.set(String(i), entry);
  expect(cache.get("0")).toBeUndefined();
  expect(cache.get("1")).toBe(entry);
  cache.clear();
});
