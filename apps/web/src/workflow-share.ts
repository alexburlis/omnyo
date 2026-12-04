import { MACOS_DOWNLOAD_URL } from "./landing/site";

export const WORKFLOW_RELAY_ORIGIN = "https://omnyo.link";

const SHARE_ID = /^[a-f0-9]{32}$/u;

const MAX_METADATA = 8192;

let available = 60;

let lastRefill = Date.now();

function admit(): boolean {
  const now = Date.now();
  available = Math.min(60, available + (now - lastRefill) / 1000);
  lastRefill = now;

  if (available < 1) return false;
  available -= 1;

  return true;
}

function escape(value: string): string {
  return value.replace(
    /[&<>"']/gu,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ] ?? c,
  );
}

const headers = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
};

function page(body: string, status = 200): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="theme-color" media="(prefers-color-scheme: light)" content="#f2f1ec"><meta name="theme-color" media="(prefers-color-scheme: dark)" content="#131312"><meta name="robots" content="noindex,nofollow"><title>Shared workflow — Omnyo</title><meta property="og:title" content="Shared workflow — Omnyo"><meta name="description" content="Review a shared workflow in Omnyo."><style>:root{--bg:rgb(242 241 236);--fg:rgb(12 12 13);--muted:rgb(92 92 88);--ring:color-mix(in srgb,var(--fg) 24%,transparent)}@media (prefers-color-scheme:dark){:root{--bg:rgb(19 19 18);--fg:rgb(240 239 233);--muted:rgb(168 167 160)}}body{font:16px/1.6 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;-webkit-font-smoothing:antialiased;margin:0;background:var(--bg);color:var(--fg)}main{max-width:560px;margin:12vh auto;padding:24px}.brand{display:inline-flex;align-items:center;gap:8px;font:600 15px/1 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;color:inherit;text-decoration:none;margin-bottom:24px}.dot{width:8px;height:8px;border-radius:999px;background:#ff4f17}h1{font-size:28px;line-height:1.2;font-weight:600;letter-spacing:-0.02em;margin:0 0 12px}p{white-space:pre-wrap;margin:12px 0}nav{display:flex;gap:10px;flex-wrap:wrap;margin:20px 0}nav a{display:inline-flex;align-items:center;height:36px;padding:0 16px;border-radius:8px;font-size:14px;font-weight:500;text-decoration:none;color:inherit;box-shadow:inset 0 0 0 0.5px var(--ring)}nav a:first-child{background:var(--fg);color:var(--bg);box-shadow:none}a{color:inherit}a:focus-visible{outline:3px solid color-mix(in srgb,#ff4f17 50%,transparent);outline-offset:2px}.footer{margin-top:24px;font-size:14px;color:var(--muted)}.footer a{color:var(--muted)}</style></head><body><main><a class="brand" href="/"><span class="dot" aria-hidden="true"></span><span>Omnyo</span></a>${body}</main></body></html>`,
    { status, headers },
  );
}

export async function workflowSharePage(
  id: string,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  if (!SHARE_ID.test(id)) return page("<h1>Workflow unavailable</h1>", 404);

  if (!admit())
    return page("<h1>Too many requests</h1><p>Try again shortly.</p>", 429);

  try {
    const response = await fetcher(
      `${WORKFLOW_RELAY_ORIGIN}/api/workflow-shares/${id}`,
      {
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      },
    );

    if (!response.ok)
      return page(
        "<h1>Workflow unavailable</h1><p>The link may have expired or been revoked.</p>",
        response.status === 429 ? 429 : response.status === 404 ? 404 : 503,
      );
    const reader = response.body?.getReader();

    if (!reader) throw new Error("Empty metadata");
    const chunks: Uint8Array[] = [];
    let size = 0;

    try {
      for (;;) {
        const { done, value } = await reader.read();

        if (done) break;
        size += value.byteLength;

        if (size > MAX_METADATA) throw new Error("Metadata too large");
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }

    const bytes = new Uint8Array(size);
    let offset = 0;

    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }

    const metadata: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    );

    if (
      !metadata ||
      typeof metadata !== "object" ||
      !("id" in metadata) ||
      metadata.id !== id ||
      !("title" in metadata) ||
      typeof metadata.title !== "string" ||
      metadata.title.length > 200 ||
      !("description" in metadata) ||
      typeof metadata.description !== "string" ||
      metadata.description.length > 2000 ||
      !("capabilities" in metadata) ||
      !Array.isArray(metadata.capabilities) ||
      metadata.capabilities.length > 8 ||
      !metadata.capabilities.every(
        (x: unknown) => typeof x === "string" && x.length < 80,
      )
    )
      throw new Error("Invalid metadata");

    return page(
      `<h1>${escape(metadata.title)}</h1><p>${escape(metadata.description)}</p><p>Shared content is unverified. Review its instructions in Omnyo before saving a disabled copy. Confirm your setup in Omnyo before running. For text workflows, use Omnyo 1.0.143 or later. Choose a connected Codex or Claude Code model in Setup. Omnyo sends your workflow inputs to that model.</p><p>Workflow actions: ${metadata.capabilities.map((x: string) => escape(x)).join(", ")}</p><nav><a href="omnyo://workflows/import/${id}">Open in Omnyo</a><a href="${MACOS_DOWNLOAD_URL}">Download Omnyo</a><a href="${WORKFLOW_RELAY_ORIGIN}/api/workflow-shares/${id}/file">Download workflow file</a></nav><p class="footer"><a href="/abuse">Report this link</a> · <a href="/privacy">Privacy</a> · <a href="/imprint">Imprint</a></p>`,
    );
  } catch {
    return page(
      "<h1>Workflow unavailable</h1><p>The sharing service could not be reached. Try again later.</p>",
      503,
    );
  }
}
