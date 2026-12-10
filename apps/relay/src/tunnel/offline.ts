import type { HeaderPair } from "@omnyo/tunnel-client/contract";
import { brandTile, eyebrow, page } from "../account/html.js";
import { TUNNEL_OFFLINE_HEADER } from "../gate/protocol-headers.js";

export const OFFLINE_REFRESH_SECONDS = 10;

const OFFLINE_TEXT =
  "omnyo relay: this server is offline (no tunnel connected)\n";

const OFFLINE_PAGE = page(
  "Server offline",
  `<div class="auth-card">${brandTile()}${eyebrow(`Retrying every ${OFFLINE_REFRESH_SECONDS}s`, "live")}<h1>This server is offline</h1>
<p class="lede">Start Omnyo on that computer. This page checks again every ${OFFLINE_REFRESH_SECONDS} seconds.</p></div>`,
  "auth",
  { refreshSeconds: OFFLINE_REFRESH_SECONDS, noindex: true },
);

function acceptsHtml(headers: readonly HeaderPair[]): boolean {
  return headers.some(
    ([name, value]) =>
      name.toLowerCase() === "accept" &&
      value.toLowerCase().includes("text/html"),
  );
}

export function tunnelOfflineResponse(
  requestHeaders: readonly HeaderPair[],
): Response {
  const html = acceptsHtml(requestHeaders);

  return new Response(html ? OFFLINE_PAGE : OFFLINE_TEXT, {
    status: 503,
    headers: {
      "content-type": html
        ? "text/html; charset=utf-8"
        : "text/plain; charset=utf-8",
      "cache-control": "no-store",
      refresh: String(OFFLINE_REFRESH_SECONDS),
      "retry-after": String(OFFLINE_REFRESH_SECONDS),
      [TUNNEL_OFFLINE_HEADER]: "1",
    },
  });
}

export const TEAM_SERVER_TOO_OLD_TEXT =
  "omnyo relay: team server needs an update before team members can connect\n";

const TEAM_SERVER_TOO_OLD_PAGE = page(
  "Team server needs an update",
  `<div class="auth-card">${brandTile()}${eyebrow("Update required", "warn")}<h1>Team server needs an update</h1>
<p class="lede">The server owner needs to update Omnyo on the host machine before team members can connect.</p></div>`,
  "auth",
  { noindex: true },
);

export function teamServerUpdateRequiredResponse(
  requestHeaders: readonly HeaderPair[],
): Response {
  const html = acceptsHtml(requestHeaders);

  return new Response(
    html ? TEAM_SERVER_TOO_OLD_PAGE : TEAM_SERVER_TOO_OLD_TEXT,
    {
      status: 502,
      headers: {
        "content-type": html
          ? "text/html; charset=utf-8"
          : "text/plain; charset=utf-8",
        "cache-control": "no-store",
      },
    },
  );
}

export function relayTextResponse(message: string, status: number): Response {
  return new Response(`omnyo relay: ${message}\n`, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
