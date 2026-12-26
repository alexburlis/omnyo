import { createHash, randomBytes } from "node:crypto";
import { zstdCompressSync } from "node:zlib";
import { expect, test, vi } from "vitest";

import {
  decodeHistory,
  imageOffer,
  packImageHistory,
  unpackImageHistory,
  eligibleHistorySize,
  encodeHistory,
  packHistory,
  unpackHistory,
  MAX_HISTORY_PATCH_BYTES,
  HistoryCache,
  HistoryChunks,
  historyEntry,
  historyFromWire,
  historyToWire,
  historyScope,
  isPooledCodexRunToken,
  MAX_HISTORY_BYTES,
} from "./history.js";

const history = randomBytes(1024 * 1024).toString("base64");

test.each([false, true])(
  "reuses exact submitted image bytes with a base=%s",
  async (warm) => {
    const raw = randomBytes(99_001);
    const other = randomBytes(100_000);
    const offer = imageOffer("a".repeat(32), raw);

    const base = historyEntry(
      Buffer.from(JSON.stringify({ input: [history] })),
    );

    const data = (bytes: Buffer) =>
      "data:image/png;base64," + bytes.toString("base64");

    const current = historyEntry(
      Buffer.from(
        JSON.stringify({ input: [history, data(raw), data(other), data(raw)] }),
      ),
    );

    const patch = warm ? encodeHistory(base, current) : null;

    if (warm) expect(patch).not.toBeNull();
    const mismatch = imageOffer("b".repeat(32), randomBytes(raw.length));
    expect(
      await packImageHistory(current, patch, [mismatch], current.bytes.length),
    ).toBeNull();

    const packed = await packImageHistory(
      current,
      patch,
      [offer],
      current.bytes.length,
    );

    expect(packed?.kind).toBe("images");

    const decode = (read: () => Promise<Buffer | null>) =>
      unpackImageHistory(
        warm ? base : undefined,
        packed!.body,
        packed!.compressed,
        read,
      );

    const result = await decode(async () => raw);
    expect(Buffer.from(result!.bytes).equals(current.bytes)).toBe(true);
    expect(await decode(async () => null)).toBeNull();
    expect(await decode(async () => randomBytes(raw.length))).toBeNull();

    if (warm)
      expect(
        await unpackImageHistory(
          undefined,
          packed!.body,
          packed!.compressed,
          async () => raw,
        ),
      ).toBeNull();
  },
);

test("rejects malformed or oversized image references before any reads", async () => {
  const resolve = vi.fn(async () => Buffer.alloc(1));

  for (const [kind, count, offset, length] of [
    [0, 0, 0, 4],
    [2, 1, 0, 4],
    [0, 17, 0, 4],
    [0, 1, 1, 70_000],
    [0, 1, 0, MAX_HISTORY_BYTES + 4],
    [0, 1, 0, 65537],
  ] as const) {
    const data = Buffer.alloc(58);
    data[0] = kind;
    data[1] = count;
    data.writeUInt32LE(offset, 34);
    data.writeUInt32LE(length, 38);
    expect(
      await unpackImageHistory(undefined, data, false, resolve),
    ).toBeNull();
  }

  expect(resolve).not.toHaveBeenCalled();
});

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
    const packed = await packHistory(patch);
    expect(packed.compressed).toBe(true);
    expect(packed.body.length).toBeLessThan(1_250_000);
    const restored = (await unpackHistory(base, packed.body, true))!;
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
    Buffer.concat([base.bytes, Buffer.alloc(MAX_HISTORY_PATCH_BYTES, 2)]),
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
  expect(eligibleHistorySize(36 * 1024 * 1024)).toBe(true);
  expect(eligibleHistorySize(MAX_HISTORY_BYTES)).toBe(true);
  expect(eligibleHistorySize(MAX_HISTORY_BYTES + 1)).toBe(false);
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
    expect(cache.get(historyScope("first", null, "thread-b"))).toBeUndefined();
    expect(historyScope("first", null, "thread-a")).not.toBe(
      historyScope("first", null, "thread-b"),
    );

    const pooledPayload = Buffer.from(
      JSON.stringify({ purpose: "actor-codex-pool", sessionId: null }),
    ).toString("base64url");

    const boundPayload = Buffer.from(
      JSON.stringify({ purpose: "actor-run", sessionId: "thread-a" }),
    ).toString("base64url");

    expect(isPooledCodexRunToken(`run1.${pooledPayload}.sig`)).toBe(true);
    expect(isPooledCodexRunToken(`run1.${boundPayload}.sig`)).toBe(false);
    expect(isPooledCodexRunToken("invalid")).toBe(false);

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
  const cache = new HistoryCache("receiver", { maxBytes: 64 * 1024 * 1024 });
  const entry = historyEntry(Buffer.alloc(16 * 1024 * 1024));

  for (let i = 0; i < 5; i++) cache.set(String(i), entry);
  expect(cache.get("0")).toBeUndefined();
  expect(cache.get("1")).toBe(entry);
  cache.clear();

  const defaultCache = new HistoryCache();

  for (let i = 0; i < 5; i++) defaultCache.set(String(i), entry);
  expect(defaultCache.get("0")).toBeUndefined();
  expect(defaultCache.get("3")).toBeUndefined();
  expect(defaultCache.get("4")).toBe(entry);
  defaultCache.clear();
});

test("retains multiple bases per scope and resolves digests across interleaved requests", async () => {
  const cache = new HistoryCache();

  const entries = Array.from({ length: 5 }, (_, i) =>
    historyEntry(Buffer.from(history + `entry-${i}`)),
  );

  for (const entry of entries) cache.set("shared", entry);
  expect(cache.list("shared")).toEqual([
    entries[4],
    entries[3],
    entries[2],
    entries[1],
  ]);
  expect(cache.get("shared")).toBe(entries[4]);
  expect(cache.getByDigest("shared", entries[0]!.digest)).toBeUndefined();
  expect(cache.getByDigest("shared", entries[2]!.digest)).toBe(entries[2]);

  const current = historyEntry(Buffer.from(history + "entry-2-next"));
  const patch = encodeHistory(entries[2]!, current)!;
  const packed = await packHistory(patch);

  const restored = await unpackHistory(
    (digest) => cache.getByDigest("shared", digest),
    packed.body,
    packed.compressed,
  );

  expect(restored?.digest).toBe(current.digest);

  const raw = randomBytes(99_001);
  const offer = imageOffer("a".repeat(32), raw);

  const withImage = historyEntry(
    Buffer.from(
      history +
        "entry-1" +
        '"data:image/png;base64,' +
        raw.toString("base64") +
        '"',
    ),
  );

  const imgPatch = encodeHistory(entries[1]!, withImage)!;

  const packedImg = await packImageHistory(
    withImage,
    imgPatch,
    [offer],
    withImage.bytes.length,
  );

  const restoredImg = await unpackImageHistory(
    (digest) => cache.getByDigest("shared", digest),
    packedImg!.body,
    packedImg!.compressed,
    async () => raw,
  );

  expect(restoredImg?.digest).toBe(withImage.digest);

  cache.delete("shared", entries[2]!.digest);
  expect(cache.getByDigest("shared", entries[2]!.digest)).toBeUndefined();
  expect(cache.getByDigest("shared", entries[1]!.digest)).toBe(entries[1]);
  cache.delete("shared");
  expect(cache.list("shared")).toEqual([]);
  cache.clear();
});

test("patches bodies larger than 32 MiB cleanly", async () => {
  const shared = randomBytes(27 * 1024 * 1024).toString("base64");
  const base = historyEntry(Buffer.from(JSON.stringify({ input: [shared] })));

  const current = historyEntry(
    Buffer.from(JSON.stringify({ input: [shared, "follow-up"] })),
  );

  expect(current.bytes.byteLength).toBeGreaterThan(36 * 1024 * 1024);
  expect(eligibleHistorySize(current.bytes.byteLength)).toBe(true);
  const patch = encodeHistory(base, current)!;
  const packed = await packHistory(patch);
  expect(packed.body.length).toBeLessThan(1024);
  const restored = await unpackHistory(base, packed.body, packed.compressed);
  expect(restored?.digest).toBe(current.digest);

  const sender = new HistoryCache("sender");
  const receiver = new HistoryCache();

  try {
    for (const cache of [sender, receiver]) {
      cache.set("large", base, true);
      expect(cache.get("large")).toBeUndefined();
    }

    const chunkPatch = sender.chunks.encode(
      "large",
      current,
      current.bytes.length,
    )!;

    expect(chunkPatch.length).toBeLessThan(256 * 1024);
    const decoded = await receiver.chunks.unpack("large", chunkPatch, false);
    expect(Buffer.from(decoded!.bytes).equals(current.bytes)).toBe(true);
    expect(await sender.chunks.unpack("large", chunkPatch, false)).toBeNull();
  } finally {
    sender.clear();
    receiver.clear();
  }
});

test("packs new base64 and text losslessly and refuses oversized or invalid compressed patches", async () => {
  const base = historyEntry(Buffer.from(history));

  const current = historyEntry(
    Buffer.from(history + randomBytes(256 * 1024).toString("base64")),
  );

  const raw = encodeHistory(base, current)!;
  const packed = await packHistory(raw);
  expect(packed.compressed).toBe(true);
  expect(packed.body.length).toBeLessThan(0.8 * raw.length);
  const restored = await unpackHistory(base, packed.body, true);
  expect(restored?.digest).toBe(current.digest);
  expect(Buffer.from(restored!.bytes).equals(current.bytes)).toBe(true);
  expect(await unpackHistory(undefined, packed.body, true)).toBeNull();
  expect(
    await unpackHistory(base, packed.body.subarray(0, 43), true),
  ).toBeNull();
  expect(
    await unpackHistory(
      base,
      zstdCompressSync(Buffer.alloc(MAX_HISTORY_PATCH_BYTES + 1)),
      true,
    ),
  ).toBeNull();
  const tiny = encodeHistory(base, historyEntry(Buffer.from(history + "ok")))!;
  expect(await packHistory(tiny)).toEqual({ compressed: false, body: tiny });
  const noise = randomBytes(32768);
  expect(await packHistory(noise)).toEqual({ compressed: false, body: noise });
});

test("retires the sender's history before a receiver expires it", () => {
  vi.useFakeTimers();
  const sender = new HistoryCache("sender");
  const receiver = new HistoryCache();

  try {
    const entry = historyEntry(Buffer.from(history));
    receiver.set("key", entry);
    vi.advanceTimersByTime(8_000);
    sender.set("key", entry);
    vi.advanceTimersByTime(285_000);
    expect(receiver.get("key")).toBe(entry);
    expect(sender.get("key")).toBeUndefined();
  } finally {
    sender.clear();
    receiver.clear();
    vi.useRealTimers();
  }
});

test("reuses disjoint chunks across multiple requests and rejects missing, malformed or mis-scoped content", async () => {
  const turn = (label: string, ...images: string[]) =>
    historyEntry(Buffer.from(JSON.stringify({ label, images })));

  const one = randomBytes(256 * 1024).toString("base64");
  const two = randomBytes(256 * 1024).toString("base64");
  const third = randomBytes(256 * 1024).toString("base64");
  const sender = new HistoryChunks("sender");
  const receiver = new HistoryChunks("receiver");
  const scope = historyScope("credential", "identity", "thread");

  try {
    for (const cache of [sender, receiver]) {
      cache.remember(scope, turn("one", one, two));
      cache.remember(scope, turn("two", third));
    }

    const current = turn("shifted metadata", third, two, one, third);
    const raw = sender.encode(scope, current, current.bytes.length)!;
    expect(raw.length).toBeLessThan(current.bytes.length / 3);
    expect(sender.encode(scope, current, raw.length)).toBeNull();
    expect(sender.encode("other", current, current.bytes.length)).toBeNull();
    const packed = await packHistory(raw);
    const read = (bytes: Buffer) => receiver.unpack(scope, bytes, false);
    const result = await receiver.unpack(scope, packed.body, packed.compressed);
    expect(Buffer.from(result!.bytes).equals(current.bytes)).toBe(true);

    for (const other of [
      historyScope("other", "identity", "thread"),
      historyScope("credential", "zstd", "thread"),
      historyScope("credential", "identity", "other"),
    ])
      expect(await receiver.unpack(other, raw, false)).toBeNull();

    for (const position of [0, 2, 34, 38, 70, raw.length - 4]) {
      const bad = Buffer.from(raw);
      bad.writeUInt32LE(0xffffffff, position);
      expect(await read(bad)).toBeNull();
    }

    expect(await read(raw.subarray(0, 35))).toBeNull();
    expect(await read(Buffer.alloc(MAX_HISTORY_PATCH_BYTES + 1))).toBeNull();
    receiver.clear(scope);
    expect(await read(raw)).toBeNull();
  } finally {
    receiver.clear();
    sender.clear();
  }
});

test("bounds chunks by bytes across scopes, frees stale bytes and expires sender references first", async () => {
  vi.useFakeTimers();
  const budget = 256 * 1024;
  const sender = new HistoryChunks("sender", budget);
  const receiver = new HistoryChunks("receiver", budget);
  const first = historyEntry(randomBytes(budget));
  const second = historyEntry(randomBytes(budget));

  try {
    for (const cache of [sender, receiver]) {
      cache.remember("a", first);
      cache.remember("b", second);
      expect(cache.has("a")).toBe(false);
      expect(cache.has("b")).toBe(true);
    }

    const patch = sender.encode("b", second, budget)!;
    vi.advanceTimersByTime(281_000);
    expect(sender.encode("b", second, budget)).toBeNull();
    expect((await receiver.unpack("b", patch, false))?.digest).toBe(
      second.digest,
    );
    vi.advanceTimersByTime(19_000);
    expect(await receiver.unpack("b", patch, false)).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    sender.clear();
    receiver.clear();
    vi.useRealTimers();
  }
});
