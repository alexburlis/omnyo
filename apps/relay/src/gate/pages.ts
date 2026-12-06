import {
  brandTile,
  escapeHtml,
  eyebrow,
  htmlPageResponse,
  LOCK_MARK,
  page,
} from "../account/html.js";

export interface GatePageOptions {
  status: number;
  refreshSeconds?: number;
  headers?: Record<string, string>;
}

/** Tenant-host pages share the account site's card and stylesheet. */
export function gatePage(
  title: string,
  cardBody: string,
  options: GatePageOptions,
): Response {
  const document = page(
    title,
    `<div class="auth-card">${brandTile()}${cardBody}</div>`,
    "auth",
    options.refreshSeconds === undefined
      ? {}
      : { refreshSeconds: options.refreshSeconds },
  );

  return htmlPageResponse(document, options.status, {
    "cache-control": "no-store",
    "content-security-policy":
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    "x-frame-options": "DENY",
    "referrer-policy": "strict-origin-when-cross-origin",
    ...options.headers,
  });
}

export function relativeTime(date: Date, now: number): string {
  const minutes = Math.floor(Math.max(0, now - date.getTime()) / 60_000);

  if (minutes < 1) return "just now";

  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.floor(minutes / 60);

  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;

  return new Date(date).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

export function offlinePage(
  lastSeenAt: Date | null,
  kind: "server" | "machine",
  now: number,
  headers: Record<string, string>,
): Response {
  const heading =
    kind === "machine" ? "This machine is offline" : "Team server is offline";

  const lastSeen =
    lastSeenAt === null
      ? ""
      : `<div class="meta-card"><div class="meta-row"><span class="meta-label">Last seen</span><span class="meta-value">${escapeHtml(relativeTime(lastSeenAt, now))}</span></div></div>`;

  return gatePage(
    heading,
    `${eyebrow("Retrying every 10s", "live")}<h1>${heading}</h1>
<p class="lede">The computer running this Omnyo server may be asleep or disconnected. This page retries on its own.</p>
${lastSeen}`,
    { status: 503, refreshSeconds: 10, headers },
  );
}

export function notYourServerPage(
  label: string,
  dashboardUrl?: string,
): Response {
  const action =
    dashboardUrl === undefined
      ? ""
      : `\n<a class="button wide primary" href="${escapeHtml(dashboardUrl)}">Switch account</a>`;

  return gatePage(
    "You don't have access",
    `${eyebrow("Access restricted", "warn", LOCK_MARK)}<h1>You don't have access</h1>
<p class="lede"><code>${escapeHtml(label)}</code> isn't available to this GitHub account. Sign in with the account that owns or joined it.</p>${action}`,
    { status: 403 },
  );
}

export function machinePage(
  label: string,
  accountOrigin: string,
  baseHost: string,
): Response {
  return gatePage(
    `${label} is a machine`,
    `${eyebrow("Machine", "neutral")}<h1><code>${escapeHtml(label)}</code> is a machine</h1>
<p class="lede">Its shares open at their own addresses.</p>
<div class="meta-card"><span class="meta-label">Share address</span><code>${escapeHtml(label)}--&lt;port&gt;.${escapeHtml(baseHost)}</code></div>
<a class="button wide primary" href="${escapeHtml(accountOrigin)}">Open your account</a>`,
    { status: 200 },
  );
}

export function egressCapPage(
  capBytes: number,
  resetsAt: Date,
  now: number,
): Response {
  const gigabytes = Math.round(capBytes / 1_000_000_000);

  const resets = resetsAt.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });

  return gatePage(
    "Monthly relay traffic used up",
    `${eyebrow("Monthly quota reached", "warn")}<h1>Monthly relay traffic used up</h1>
<p class="lede">This account has used its ${gigabytes} GB for this month. Access returns on ${escapeHtml(resets)}.</p>
<div class="meta-card"><div class="meta-row"><span class="meta-label">Monthly allowance</span><span class="meta-value">${gigabytes} GB</span></div><div class="meta-row"><span class="meta-label">Access returns</span><span class="meta-value">${escapeHtml(resets)}</span></div></div>`,
    {
      status: 429,
      headers: {
        "retry-after": String(
          Math.max(0, Math.ceil((resetsAt.getTime() - now) / 1000)),
        ),
      },
    },
  );
}

export function signInLinkExpiredPage(): Response {
  return gatePage(
    "Sign-in link expired",
    `${eyebrow("Link expired", "warn")}<h1>This sign-in link has expired</h1>
<p class="lede">Open your server's address again to sign in.</p>`,
    { status: 400 },
  );
}

export function gateErrorPage(): Response {
  return gatePage(
    "Temporary problem",
    `${eyebrow("Retrying in 5s", "live")}<h1>The relay hit a temporary problem</h1>
<p class="lede">This page retries in a few seconds.</p>`,
    { status: 502, refreshSeconds: 5 },
  );
}
