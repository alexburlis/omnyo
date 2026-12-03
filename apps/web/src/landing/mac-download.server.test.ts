import { describe, expect, it, vi } from "vitest";

import { createPublicMacDownloadLoader } from "./mac-download.server";
import type { PublicMacDownload } from "./site";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;

  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

describe("createPublicMacDownloadLoader", () => {
  const v1: PublicMacDownload = {
    version: "1.0.1",
    url: "https://omnyo.test/omnyo-1.0.1-arm64.zip",
  };

  const v2: PublicMacDownload = {
    version: "1.0.2",
    url: "https://omnyo.test/omnyo-1.0.2-arm64.zip",
  };

  it("awaits cold start once, serves fresh cache, and refreshes stale values in the background", async () => {
    let time = 1_000;
    const second = deferred<PublicMacDownload | null>();

    const reader = vi
      .fn<() => Promise<PublicMacDownload | null>>()
      .mockResolvedValueOnce(v1)
      .mockImplementationOnce(() => second.promise);

    const load = createPublicMacDownloadLoader(reader, {
      feedLifetimeMs: 120_000,
      retryLifetimeMs: 30_000,
      now: () => time,
    });

    await expect(load()).resolves.toEqual(v1);
    expect(reader).toHaveBeenCalledTimes(1);

    time += 60_000;
    await expect(load()).resolves.toEqual(v1);
    expect(reader).toHaveBeenCalledTimes(1);

    time += 70_000;
    await expect(load()).resolves.toEqual(v1);
    expect(reader).toHaveBeenCalledTimes(2);

    second.resolve(v2);
    await Promise.resolve();
    await Promise.resolve();

    await expect(load()).resolves.toEqual(v2);
    expect(reader).toHaveBeenCalledTimes(2);
  });

  it("preserves the last known release when a background refresh fails or returns null", async () => {
    let time = 1_000;
    const failed = deferred<PublicMacDownload | null>();

    const reader = vi
      .fn<() => Promise<PublicMacDownload | null>>()
      .mockResolvedValueOnce(v1)
      .mockImplementationOnce(() => failed.promise)
      .mockResolvedValueOnce(null);

    const load = createPublicMacDownloadLoader(reader, {
      feedLifetimeMs: 120_000,
      retryLifetimeMs: 30_000,
      now: () => time,
    });

    await expect(load()).resolves.toEqual(v1);

    time += 130_000;
    await expect(load()).resolves.toEqual(v1);
    failed.reject(new Error("timeout"));
    await Promise.resolve();
    await Promise.resolve();

    await expect(load()).resolves.toEqual(v1);
    expect(reader).toHaveBeenCalledTimes(2);

    time += 35_000;
    await expect(load()).resolves.toEqual(v1);
    await Promise.resolve();
    expect(reader).toHaveBeenCalledTimes(3);
    await expect(load()).resolves.toEqual(v1);
  });
});
