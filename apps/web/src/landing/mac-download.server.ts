import {
  FEED_NAME,
  PUBLIC_MAC_RELEASE_URL,
} from "@omnyo/config/public-mac-release";

import {
  PUBLIC_MAC_DOWNLOAD_PATH,
  PUBLIC_MAC_VERSION_PATTERN,
  type PublicMacDownload,
  publicMacInstallerUrl,
} from "./site";

const releaseBaseUrl = new URL(PUBLIC_MAC_RELEASE_URL);

const defaultFeedUrl = new URL(FEED_NAME, releaseBaseUrl);

const feedLifetimeMs = 30_000;

const retryLifetimeMs = 10_000;

const fetchTimeoutMs = 2_500;

const ssrWaitMs = 1_500;

const backgroundRefreshMs = 30_000;

const NO_STORE_HEADERS = {
  "cache-control": "private, no-store",
  "cdn-cache-control": "no-store",
  "cloudflare-cdn-cache-control": "no-store",
  "x-robots-tag": "noindex",
} as const;

export function resolveFeedUrl(
  rawOverride: string | undefined = process.env.OMNYO_PUBLIC_MAC_FEED_URL,
): URL {
  if (!rawOverride || !URL.canParse(rawOverride)) return defaultFeedUrl;

  const parsed = new URL(rawOverride);

  if (
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
  ) {
    return parsed;
  }

  return defaultFeedUrl;
}

export function parsePublicMacDownload(feed: string): PublicMacDownload | null {
  const version = /^version: (\d+\.\d+\.\d+(?:\+private\.\d+)?)\r?$/mu.exec(
    feed,
  )?.[1];

  if (!version || !PUBLIC_MAC_VERSION_PATTERN.test(version)) return null;

  const filename = `omnyo-${version}-arm64.zip`;

  if (
    !feed.split(/\r?\n/u).some((line) => line.trim() === `- url: ${filename}`)
  )
    return null;

  return { version, url: publicMacInstallerUrl(version) };
}

export async function readPublicMacDownload(options?: {
  fetch?: typeof fetch;
  now?: () => number;
  feedUrl?: URL;
}): Promise<PublicMacDownload | null> {
  try {
    const targetUrl = options?.feedUrl ?? resolveFeedUrl();
    const requestUrl = new URL(targetUrl.href);
    const now = options?.now ?? Date.now;

    requestUrl.searchParams.set("t", String(now()));

    const fetchImpl = options?.fetch ?? globalThis.fetch;

    const response = await fetchImpl(requestUrl, {
      cache: "no-store",
      headers: { "cache-control": "no-cache" },
      signal: AbortSignal.timeout(fetchTimeoutMs),
    });

    if (!response.ok) return null;

    return parsePublicMacDownload(await response.text());
  } catch {
    return null;
  }
}

function awaitWithin<T>(
  promise: Promise<T>,
  timeoutMs: number,
  fallback: T,
): Promise<T> {
  if (timeoutMs <= 0) return Promise.resolve(fallback);

  return new Promise<T>((resolve) => {
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(fallback);
    }, timeoutMs);

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

export function createPublicMacDownloadLoader(
  reader: () => Promise<PublicMacDownload | null> = () =>
    readPublicMacDownload(),
  options: {
    feedLifetimeMs?: number;
    retryLifetimeMs?: number;
    ssrWaitMs?: number;
    now?: () => number;
    onChange?: (
      next: PublicMacDownload,
      previous: PublicMacDownload | null,
    ) => void;
  } = {},
) {
  const freshMs = options.feedLifetimeMs ?? feedLifetimeMs;
  const retryMs = options.retryLifetimeMs ?? retryLifetimeMs;
  const waitMs = options.ssrWaitMs ?? ssrWaitMs;
  const now = options.now ?? Date.now;

  let lastKnown: PublicMacDownload | null = null;
  let expiresAt = -Infinity;
  let inflight: Promise<PublicMacDownload | null> | null = null;

  const refresh = () => {
    if (inflight !== null) return inflight;

    const current = reader()
      .then((next) => {
        if (next !== null) {
          const previous = lastKnown;

          const changed =
            previous?.version !== next.version || previous?.url !== next.url;

          lastKnown = next;
          expiresAt = now() + freshMs;

          if (changed) {
            try {
              options.onChange?.(next, previous);
            } catch {
              return next;
            }
          }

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

  return (requestOptions?: {
    waitForRefresh?: boolean;
  }): Promise<PublicMacDownload | null> => {
    if (now() < expiresAt) return Promise.resolve(lastKnown);

    const pending = refresh();

    if (requestOptions?.waitForRefresh) return pending;

    return awaitWithin(pending, waitMs, lastKnown);
  };
}

const changeListeners = new Set<() => void>();

const loadCachedPublicMacDownload = createPublicMacDownloadLoader(
  () => readPublicMacDownload(),
  {
    onChange: () => {
      for (const listener of changeListeners) {
        try {
          listener();
        } catch {
          continue;
        }
      }
    },
  },
);

let warmTimer: ReturnType<typeof setInterval> | null = null;

export function onPublicMacDownloadChange(listener: () => void): () => void {
  changeListeners.add(listener);

  return () => {
    changeListeners.delete(listener);
  };
}

export function publicMacDownload(options?: {
  waitForRefresh?: boolean;
}): Promise<PublicMacDownload | null> {
  return loadCachedPublicMacDownload(options);
}

export function warmPublicMacDownload(): void {
  void publicMacDownload().catch(() => undefined);

  if (warmTimer !== null) return;

  warmTimer = setInterval(() => {
    void publicMacDownload().catch(() => undefined);
  }, backgroundRefreshMs);
  warmTimer.unref?.();
}

export function stopWarmPublicMacDownload(): void {
  if (warmTimer === null) return;
  clearInterval(warmTimer);
  warmTimer = null;
}

export async function handlePublicMacDownloadRoute(
  request: Request,
  load: (options?: {
    waitForRefresh?: boolean;
  }) => Promise<PublicMacDownload | null> = publicMacDownload,
): Promise<Response | null> {
  const url = new URL(request.url, "http://localhost");

  if (url.pathname !== PUBLIC_MAC_DOWNLOAD_PATH) return null;

  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, {
      status: 405,
      headers: { ...NO_STORE_HEADERS, allow: "GET, HEAD" },
    });
  }

  const download = await load({ waitForRefresh: true });

  if (request.method === "HEAD") {
    return new Response(null, {
      status: 200,
      headers: {
        ...NO_STORE_HEADERS,
        "content-type": "application/json; charset=utf-8",
      },
    });
  }

  return Response.json(download, { status: 200, headers: NO_STORE_HEADERS });
}
