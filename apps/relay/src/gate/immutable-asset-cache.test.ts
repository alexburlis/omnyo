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

    const aKey = cache.key("rk1", "/assets/a.js", "br");
    const bKey = cache.key("rk1", "/assets/b.js", "br");
    const cKey = cache.key("rk1", "/assets/c.js", "br");

    expect(
      cache.set(aKey, {
        headers: [["cache-control", "public, max-age=31536000, immutable"]],
        body: new Uint8Array(5),
        etag: null,
      }),
    ).toBe(true);

    expect(
      cache.set(bKey, {
        headers: [["cache-control", "public, max-age=31536000, immutable"]],
        body: new Uint8Array(5),
        etag: null,
      }),
    ).toBe(true);

    expect(cache.get(aKey)).not.toBeNull();

    expect(
      cache.set(cKey, {
        headers: [["cache-control", "public, max-age=31536000, immutable"]],
        body: new Uint8Array(5),
        etag: null,
      }),
    ).toBe(true);

    expect(cache.get(bKey)).toBeNull();
    expect(cache.get(aKey)).not.toBeNull();
    expect(cache.get(cKey)).not.toBeNull();

    clock += 600;
    expect(cache.get(aKey)).toBeNull();
  });
});
