import { RELEASES_REPOSITORY } from "@omnyo/config/public-mac-release";
import { createServerFn } from "@tanstack/react-start";

import { REPO_URL } from "../landing/site";

const REFRESH_MS = 300000;

const RETRY_MS = 30000;

const WINDOW_DAYS = 30;

const AUTHOR = "alexburlis";

export interface RecentCommits {
  count: number;
  days: number;
  href: string;
}

let latest: RecentCommits | null = null;

let expires = 0;

let refreshing = false;

const day = (time: number) => new Date(time).toISOString().slice(0, 10);

async function countRecent(now: number): Promise<RecentCommits | null> {
  const since = now - WINDOW_DAYS * 86400000;

  const url = new URL(
    `https://api.github.com/repos/${RELEASES_REPOSITORY}/commits`,
  );

  url.search = new URLSearchParams({
    sha: "main",
    author: AUTHOR,
    per_page: "1",
    since: new Date(since).toISOString(),
    until: new Date(now).toISOString(),
  }).toString();

  const href = `${REPO_URL}/commits/main/?${new URLSearchParams({
    author: AUTHOR,
    since: day(since),
    until: day(now),
  }).toString()}`;

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3000) });

    if (!response.ok) throw new Error(String(response.status));

    const links = response.headers.get("link");
    const last = links?.match(/<([^>]+)>; rel="last"/);

    if (last?.[1]) {
      const total = Number(new URL(last[1]).searchParams.get("page"));

      if (Number.isSafeInteger(total) && total > 0)
        return { count: total, days: WINDOW_DAYS, href };
    }

    if (links) throw new Error("Missing final page");
    const body: unknown = await response.json();

    if (!Array.isArray(body) || body.length > 1)
      throw new Error("Unexpected commit list");

    return { count: body.length, days: WINDOW_DAYS, href };
  } catch (error) {
    console.warn("Recent GitHub commit count unavailable", error);

    return null;
  }
}

// INVARIANT: renders never await GitHub; the release image is tested without network, where this request hangs until it times out.
const refresh = (now: number) => {
  if (refreshing || expires > now) return;
  refreshing = true;

  void countRecent(now).then((result) => {
    latest = result ?? latest;
    expires = Date.now() + (result ? REFRESH_MS : RETRY_MS);
    refreshing = false;
  });
};

export const getRecentCommits = createServerFn({ method: "GET" }).handler(
  () => {
    refresh(Date.now());

    return latest;
  },
);
