import {
  FEED_NAME,
  PUBLIC_MAC_RELEASE_URL,
} from "@omnyo/config/public-mac-release";

import type { PublicMacDownload } from "./site";

const feedUrl = new URL(FEED_NAME, PUBLIC_MAC_RELEASE_URL);

const feedLifetimeMs = 120_000;

const retryLifetimeMs = 30_000;

export function parsePublicMacDownload(feed: string): PublicMacDownload | null {
  const version = /^version: (\d+\.\d+\.\d+(?:\+private\.\d+)?)\r?$/mu.exec(
    feed,
  )?.[1];

  if (!version) return null;

  const filename = `omnyo-${version}-arm64.zip`;

  if (
    !feed.split(/\r?\n/u).some((line) => line.trim() === `- url: ${filename}`)
  )
    return null;

  return { version, url: new URL(encodeURIComponent(filename), feedUrl).href };
}

async function readPublicMacDownload(): Promise<PublicMacDownload | null> {
  try {
    const response = await fetch(feedUrl, {
      signal: AbortSignal.timeout(1_500),
    });

    if (!response.ok) return null;

    return parsePublicMacDownload(await response.text());
  } catch {
    return null;
  }
}

export function createPublicMacDownloadLoader(
  reader: () => Promise<PublicMacDownload | null> = readPublicMacDownload,
  options: {
    feedLifetimeMs?: number;
    retryLifetimeMs?: number;
    now?: () => number;
  } = {},
) {
  const freshMs = options.feedLifetimeMs ?? feedLifetimeMs;
  const retryMs = options.retryLifetimeMs ?? retryLifetimeMs;
  const now = options.now ?? Date.now;

  let lastKnown: PublicMacDownload | null = null;
  let expiresAt = -Infinity;
  let inflight: Promise<PublicMacDownload | null> | null = null;

  const refresh = () => {
    if (inflight !== null) return inflight;

    const current = reader()
      .then((next) => {
        if (next !== null) {
          lastKnown = next;
          expiresAt = now() + freshMs;

          return next;
        }

        expiresAt = now() + retryMs;

        return lastKnown;
      })
      .catch(() => {
        expiresAt = now() + retryMs;

        return lastKnown;
      })
      .finally(() => {
        if (inflight === current) inflight = null;
      });

    inflight = current;

    return current;
  };

  return (): Promise<PublicMacDownload | null> => {
    if (now() < expiresAt) return Promise.resolve(lastKnown);

    const pending = refresh();

    if (lastKnown !== null) {
      return Promise.resolve(lastKnown);
    }

    return pending;
  };
}

const loadCachedPublicMacDownload = createPublicMacDownloadLoader();

export function publicMacDownload(): Promise<PublicMacDownload | null> {
  return loadCachedPublicMacDownload();
}

export function warmPublicMacDownload(): void {
  void publicMacDownload().catch(() => undefined);
}
