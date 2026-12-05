import { describe, expect, it, vi } from "vitest";

import {
  createPublicMacDownloadLoader,
  handlePublicMacDownloadRoute,
  parsePublicMacDownload,
  readPublicMacDownload,
  resolveFeedUrl,
} from "./mac-download.server";
import { PUBLIC_MAC_DOWNLOAD_PATH, type PublicMacDownload } from "./site";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;

  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

describe("parsePublicMacDownload & readPublicMacDownload", () => {
  it("appends cache-busting query string and returns canonical GitHub URL", async () => {
    const requestedUrls: string[] = [];
    const requestedInits: Array<RequestInit | undefined> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      requestedUrls.push(String(input));
      requestedInits.push(init);

      return new Response(
        "version: 1.0.258\nfiles:\n  - url: omnyo-1.0.258-arm64.zip\n",
        { status: 200 },
      );
    };

    const result = await readPublicMacDownload({
      fetch: mockFetch,
      now: () => 1_796_429_000_000,
      feedUrl: new URL("http://127.0.0.1:4555/public-beta-mac.yml"),
    });

    expect(requestedUrls).toEqual([
      "http://127.0.0.1:4555/public-beta-mac.yml?t=1796429000000",
    ]);
    expect(requestedInits[0]?.cache).toBe("no-store");
    expect(result).toEqual({
      version: "1.0.258",
      url: "https://github.com/alexburlis/omnyo/releases/download/macos/omnyo-1.0.258-arm64.zip",
    });
  });

  it("allows only loopback overrides in resolveFeedUrl", () => {
    expect(resolveFeedUrl("http://127.0.0.1:9000/feed.yml").href).toBe(
      "http://127.0.0.1:9000/feed.yml",
    );
    expect(resolveFeedUrl("http://localhost:9000/feed.yml").href).toBe(
      "http://localhost:9000/feed.yml",
    );
    expect(resolveFeedUrl("https://evil.example/feed.yml").href).toBe(
      "https://github.com/alexburlis/omnyo/releases/download/macos/public-beta-mac.yml",
    );
  });

  it("parses private-suffixed versions too", () => {
    expect(
      parsePublicMacDownload(
        "version: 1.0.258+private.1\nfiles:\n  - url: omnyo-1.0.258+private.1-arm64.zip\n",
      ),
    ).toEqual({
      version: "1.0.258+private.1",
      url: "https://github.com/alexburlis/omnyo/releases/download/macos/omnyo-1.0.258%2Bprivate.1-arm64.zip",
    });
  });
});

describe("createPublicMacDownloadLoader", () => {
  const v1: PublicMacDownload = {
    version: "1.0.1",
    url: "https://omnyo.test/omnyo-1.0.1-arm64.zip",
  };

  const v2: PublicMacDownload = {
    version: "1.0.2",
    url: "https://omnyo.test/omnyo-1.0.2-arm64.zip",
  };

  it("awaits prompt refresh on expiry and fires onChange only when release changes", async () => {
    let time = 1_000;
    const onChange = vi.fn();

    const reader = vi
      .fn<() => Promise<PublicMacDownload | null>>()
      .mockResolvedValueOnce(v1)
      .mockResolvedValueOnce(v1)
      .mockResolvedValueOnce(v2);

    const load = createPublicMacDownloadLoader(reader, {
      feedLifetimeMs: 30_000,
      retryLifetimeMs: 10_000,
      ssrWaitMs: 500,
      now: () => time,
      onChange,
    });

    await expect(load()).resolves.toEqual(v1);
    expect(reader).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(v1, null);

    time += 15_000;
    await expect(load()).resolves.toEqual(v1);
    expect(reader).toHaveBeenCalledTimes(1);

    time += 20_000;
    await expect(load()).resolves.toEqual(v1);
    expect(reader).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenCalledTimes(1);

    time += 35_000;
    await expect(load()).resolves.toEqual(v2);
    expect(reader).toHaveBeenCalledTimes(3);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith(v2, v1);
  });

  it("returns last known value only if refresh exceeds ssrWaitMs, and waitForRefresh waits to completion", async () => {
    let time = 1_000;
    const slow = deferred<PublicMacDownload | null>();
    const onChange = vi.fn();

    const reader = vi
      .fn<() => Promise<PublicMacDownload | null>>()
      .mockResolvedValueOnce(v1)
      .mockImplementationOnce(() => slow.promise);

    const load = createPublicMacDownloadLoader(reader, {
      feedLifetimeMs: 30_000,
      retryLifetimeMs: 10_000,
      ssrWaitMs: 15,
      now: () => time,
      onChange,
    });

    await expect(load()).resolves.toEqual(v1);

    time += 35_000;
    const ssrResult = load();
    const fullResult = load({ waitForRefresh: true });

    await expect(ssrResult).resolves.toEqual(v1);
    expect(reader).toHaveBeenCalledTimes(2);

    slow.resolve(v2);
    await expect(fullResult).resolves.toEqual(v2);
    expect(onChange).toHaveBeenLastCalledWith(v2, v1);

    await expect(load()).resolves.toEqual(v2);
  });

  it("preserves the last known release when a refresh fails or returns null", async () => {
    let time = 1_000;
    const failed = deferred<PublicMacDownload | null>();

    const reader = vi
      .fn<() => Promise<PublicMacDownload | null>>()
      .mockResolvedValueOnce(v1)
      .mockImplementationOnce(() => failed.promise)
      .mockResolvedValueOnce(null);

    const load = createPublicMacDownloadLoader(reader, {
      feedLifetimeMs: 30_000,
      retryLifetimeMs: 10_000,
      ssrWaitMs: 100,
      now: () => time,
    });

    await expect(load()).resolves.toEqual(v1);

    time += 35_000;
    const pending = load();
    failed.reject(new Error("timeout"));
    await expect(pending).resolves.toEqual(v1);
    expect(reader).toHaveBeenCalledTimes(2);

    time += 15_000;
    await expect(load()).resolves.toEqual(v1);
    expect(reader).toHaveBeenCalledTimes(3);
  });
});

describe("handlePublicMacDownloadRoute", () => {
  const sample: PublicMacDownload = {
    version: "1.0.258",
    url: "https://github.com/alexburlis/omnyo/releases/download/macos/omnyo-1.0.258-arm64.zip",
  };

  it("serves GET/HEAD with strict no-store headers, awaits refresh, and rejects POST", async () => {
    expect(
      await handlePublicMacDownloadRoute(new Request("https://omnyohq.com/")),
    ).toBeNull();

    const load = vi.fn(async () => sample);

    const getResponse = await handlePublicMacDownloadRoute(
      new Request(`https://omnyohq.com${PUBLIC_MAC_DOWNLOAD_PATH}`),
      load,
    );

    expect(load).toHaveBeenCalledWith({ waitForRefresh: true });
    expect(getResponse?.status).toBe(200);
    expect(getResponse?.headers.get("cache-control")).toBe("private, no-store");
    expect(getResponse?.headers.get("cdn-cache-control")).toBe("no-store");
    expect(getResponse?.headers.get("cloudflare-cdn-cache-control")).toBe(
      "no-store",
    );
    expect(getResponse?.headers.get("x-robots-tag")).toBe("noindex");
    await expect(getResponse?.json()).resolves.toEqual(sample);

    const headResponse = await handlePublicMacDownloadRoute(
      new Request(`https://omnyohq.com${PUBLIC_MAC_DOWNLOAD_PATH}`, {
        method: "HEAD",
      }),
      load,
    );

    expect(headResponse?.status).toBe(200);
    expect(headResponse?.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    expect(await headResponse?.text()).toBe("");

    const postResponse = await handlePublicMacDownloadRoute(
      new Request(`https://omnyohq.com${PUBLIC_MAC_DOWNLOAD_PATH}`, {
        method: "POST",
      }),
      load,
    );

    expect(postResponse?.status).toBe(405);
    expect(postResponse?.headers.get("allow")).toBe("GET, HEAD");
  });
});
