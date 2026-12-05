import { createServerFn } from "@tanstack/react-start";

let cached: { expires: number; count: Promise<number | null> } | undefined;

async function countWeek(now: number) {
  const url = new URL("https://api.github.com/repos/alexburlis/omnyo/commits");
  url.search = new URLSearchParams({
    sha: "main",
    author: "alexburlis",
    per_page: "1",
    since: new Date(now - 7 * 86400000).toISOString(),
    until: new Date(now).toISOString(),
  }).toString();

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(3000) });

    if (!response.ok) throw new Error(String(response.status));

    const links = response.headers.get("link");
    const last = links?.match(/<([^>]+)>; rel="last"/);

    if (last?.[1]) {
      const total = Number(new URL(last[1]).searchParams.get("page"));

      if (Number.isSafeInteger(total) && total > 0) return total;
    }

    if (links) throw new Error("Missing final page");
    const body: unknown = await response.json();

    if (!Array.isArray(body) || body.length > 1)
      throw new Error("Unexpected commit list");

    return body.length;
  } catch (error) {
    console.warn("Weekly GitHub commit count unavailable", error);

    return null;
  }
}

export const getWeeklyCommits = createServerFn({ method: "GET" }).handler(
  () => {
    const now = Date.now();

    if (!cached || cached.expires <= now)
      cached = { expires: now + 300000, count: countWeek(now) };

    return cached.count;
  },
);
