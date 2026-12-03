import { describe, expect, it } from "vitest";
import {
  createImmutableAssetCache,
  etagMatchesIfNoneMatch,
  isCacheableImmutableAssetResponse,
  negotiateAssetEncoding,
} from "./immutable-asset-cache.js";

describe("immutable asset cache helpers", () => {
  it("negotiates br, gzip, or identity from accept-encoding", () => {
    expect(negotiateAssetEncoding(null)).toBe("identity");
    expect(negotiateAssetEncoding("gzip, deflate, br")).toBe("br");
    expect(negotiateAssetEncoding("gzip, deflate")).toBe("gzip");
    expect(negotiateAssetEncoding("br;q=0, gzip;q=0.8")).toBe("gzip");
    expect(negotiateAssetEncoding("br;q=0, *;q=1")).toBe("gzip");
    expect(negotiateAssetEncoding("deflate;q=0.5")).toBe("identity");
  });

  it("only caches 200 public immutable responses without cookies or unsafe Vary", () => {
    expect(
      isCacheableImmutableAssetResponse(
        new Response("ok", {
          status: 200,
          headers: {
            "cache-control": "public, max-age=31536000, immutable",
            vary: "Accept-Encoding, Origin",
            "content-length": "2",
          },
        }),
        1024,
      ),
    ).toBe(true);

    expect(
      isCacheableImmutableAssetResponse(
        new Response("ok", {
          status: 200,
          headers: { "cache-control": "public, max-age=60" },
        }),
        1024,
      ),
    ).toBe(false);

    expect(
      isCacheableImmutableAssetResponse(
        new Response("ok", {
          status: 200,
          headers: {
            "cache-control": "public, immutable, private",
          },
        }),
        1024,
      ),
    ).toBe(false);

    expect(
      isCacheableImmutableAssetResponse(
        new Response("ok", {
          status: 200,
          headers: {
            "cache-control": "public, immutable",
            "set-cookie": "a=b",
          },
        }),
        1024,
      ),
    ).toBe(false);

    expect(
      isCacheableImmutableAssetResponse(
        new Response("ok", {
          status: 200,
          headers: {
            "cache-control": "public, immutable",
            vary: "Cookie",
          },
        }),
        1024,
      ),
    ).toBe(false);

    expect(
      isCacheableImmutableAssetResponse(
        new Response("toolarge", {
          status: 200,
          headers: {
            "cache-control": "public, immutable",
            "content-length": "2048",
          },
        }),
        1024,
      ),
    ).toBe(false);
  });

  it("matches ETags including weak validators and wildcards", () => {
    expect(etagMatchesIfNoneMatch('"abc"', '"abc"')).toBe(true);
    expect(etagMatchesIfNoneMatch('W/"abc"', '"abc"')).toBe(true);
    expect(etagMatchesIfNoneMatch('"def", "abc"', 'W/"abc"')).toBe(true);
    expect(etagMatchesIfNoneMatch("*", '"abc"')).toBe(true);
    expect(etagMatchesIfNoneMatch('"xyz"', '"abc"')).toBe(false);
    expect(etagMatchesIfNoneMatch('"abc"', null)).toBe(false);
  });

  it("evicts least recently used entries and expires entries by TTL", () => {
    let clock = 1_000;

    const cache = createImmutableAssetCache({
      maxBytes: 10,
      maxEntryBytes: 6,
      ttlMs: 500,
      now: () => clock,
    });

    const aKey = cache.key("rk1", "owner", "/assets/a.js", "br");
    const bKey = cache.key("rk1", "owner", "/assets/b.js", "br");
    const cKey = cache.key("rk1", "owner", "/assets/c.js", "br");

    expect(
      cache.set(aKey, {
        headers: [["cache-control", "public, max-age=31536000, immutable"]],
        body: new Uint8Array([1, 2, 3, 4, 5]),
        etag: null,
      }),
    ).toBe(true);

    expect(
      cache.set(bKey, {
        headers: [["cache-control", "public, max-age=31536000, immutable"]],
        body: new Uint8Array([6, 7, 8, 9, 10]),
        etag: null,
      }),
    ).toBe(true);

    expect(cache.get(aKey)).not.toBeNull();

    expect(
      cache.set(cKey, {
        headers: [["cache-control", "public, max-age=31536000, immutable"]],
        body: new Uint8Array([11, 12, 13, 14, 15]),
        etag: null,
      }),
    ).toBe(true);

    expect(cache.get(bKey)).toBeNull();
    expect(cache.get(aKey)).not.toBeNull();
    expect(cache.get(cKey)).not.toBeNull();

    clock += 600;
    expect(cache.get(aKey)).toBeNull();
  });

  it("deduplicates identical bodies across tenants and isolates keys by role", () => {
    const cache = createImmutableAssetCache({
      maxBytes: 16,
      maxEntryBytes: 16,
      ttlMs: 1_000,
    });

    const sharedBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const k1 = cache.key("rk1", "owner", "/assets/shared.js", "br");
    const k2 = cache.key("rk2", "owner", "/assets/shared.js", "br");
    const memberKey = cache.key("rk1", "member", "/assets/shared.js", "br");

    expect(
      cache.set(k1, {
        headers: [["cache-control", "public, max-age=31536000, immutable"]],
        body: sharedBytes,
        etag: '"h"',
      }),
    ).toBe(true);
    expect(cache.sizeBytes()).toBe(8);

    expect(
      cache.set(k2, {
        headers: [["cache-control", "public, max-age=31536000, immutable"]],
        body: new Uint8Array(sharedBytes),
        etag: '"h"',
      }),
    ).toBe(true);
    expect(cache.count()).toBe(2);
    expect(cache.sizeBytes()).toBe(8);
    expect(cache.get(memberKey)).toBeNull();

    const thirdKey = cache.key("rk3", "owner", "/assets/other.js", "br");

    expect(
      cache.set(thirdKey, {
        headers: [["cache-control", "public, max-age=31536000, immutable"]],
        body: new Uint8Array(8),
        etag: '"o"',
      }),
    ).toBe(true);
    expect(cache.get(k1)).not.toBeNull();
    expect(cache.get(k2)).not.toBeNull();
    expect(cache.get(thirdKey)).not.toBeNull();
    expect(cache.sizeBytes()).toBe(16);

    const fourthKey = cache.key("rk4", "owner", "/assets/big.js", "br");

    expect(
      cache.set(fourthKey, {
        headers: [["cache-control", "public, max-age=31536000, immutable"]],
        body: new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9]),
        etag: '"b"',
      }),
    ).toBe(true);
    expect(cache.get(k1)).toBeNull();
    expect(cache.get(k2)).toBeNull();
    expect(cache.get(thirdKey)).not.toBeNull();
    expect(cache.get(fourthKey)).not.toBeNull();
    expect(cache.sizeBytes()).toBe(16);
  });
});
