import type {
  AccountState,
  IssuedCode,
  MachineSummary,
  MemberServerSummary,
  ServerSummary,
  SignInMethods,
} from "./api.js";
import { type LinkRequestSummary, type LinkRequestView } from "./account.js";

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => ESCAPES[character] ?? "");
}

export const MESSAGES: Readonly<Record<string, string>> = {
  "sign-in-failed": "Sign-in didn't finish. Try again.",
  "already-claimed": "You already have an address.",
  taken: "That name is taken. Try another.",
  "too-short": "Use at least 5 characters.",
  "too-long": "That name is too long.",
  "invalid-format":
    "Use lowercase letters, numbers and single hyphens between them, with at least one letter.",
  reserved: "That name is reserved. Try another.",
  "label-limit":
    "This account can't take new addresses. Pick one you used before.",
  "no-handle": "Pick your address first.",
  "not-allowed": "Your GitHub account can't create servers on this relay.",
  "server-limit": "You've reached the server limit.",
  "no-server": "That server doesn't exist.",
  "not-found": "That item doesn't exist.",
  "is-primary": "Your main address can't be removed.",
  connected: "Disconnect this server before you remove it.",
  "tunnel-close-failed": "Couldn't reach that device. Try again.",
  invalid: "This code isn't valid.",
  expired: "This code has expired. Start again on your computer.",
  used: "This code was already used.",
  denied: "This request was denied.",
  "reconnect-from-dashboard": "Reconnect that server from your dashboard.",
  "label-retired":
    "You used that name before. Add it from your dashboard first, then connect.",
  "server-claimed": "Address claimed.",
  "server-added": "Server added.",
  "server-disconnected": "Server disconnected.",
  "server-removed": "Server removed.",
  "machine-revoked": "Device revoked.",
  "link-denied": "Request denied.",
  "invalid-invite": "This invite link isn't valid.",
  "expired-invite": "This invite link has expired.",
  "invite-used": "This invite link has already been used.",
  "revoked-invite": "This invite link was revoked.",
  "wrong-github-account":
    "Sign in with the invited GitHub account to continue.",
  "sign-in-method-linked": "Sign-in method connected.",
  "sign-in-method-link-failed":
    "That sign-in method couldn't be connected. It may already belong to another Omnyo account.",
  "sign-in-method-unavailable": "That sign-in method isn't available here.",
};

export function messageFor(key: string | null | undefined): string | null {
  if (key === null || key === undefined) return null;

  return Object.hasOwn(MESSAGES, key) ? (MESSAGES[key] ?? null) : null;
}

const STYLE = `
:root { color-scheme: light dark; --ink: #1d1d1f; --canvas: #fbfbfd; --surface: #ffffff; --line: #d9d9de; --line-strong: #b9b9c0; --muted: #6e6e73; --fill: #f0f0f3; --fill-strong: #e6e6ea; --danger: #b3261e; --focus: #1d1d1f; --on-ink: #ffffff; --ink-hover: #34343a; --motion-duration-fast: 150ms; --motion-duration-base: 250ms; --motion-ease-standard: cubic-bezier(0.25, 0.1, 0.25, 1); }
@media (prefers-color-scheme: dark) { :root { --ink: #f2f2f5; --canvas: #0f1116; --surface: #181a20; --line: #34343a; --line-strong: #4b4b53; --muted: #a1a1a8; --fill: #20232a; --fill-strong: #2a2d35; --danger: #ff8a78; --focus: #f2f2f5; --on-ink: #0f1116; --ink-hover: #d9d9de; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--canvas); color: var(--ink); font: 16px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 640px; margin: 0 auto; padding: 32px 16px 64px; }
h1 { font-size: 24px; margin: 0 0 16px; }
h2 { font-size: 18px; margin: 32px 0 8px; }
p { margin: 8px 0; }
a { color: inherit; text-underline-offset: 2px; }
a:focus-visible, button:focus-visible, summary:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.muted { color: var(--muted); }
.notice { border: 1px solid var(--line); border-radius: 8px; padding: 8px 12px; margin: 16px 0; }
.notice.error { color: var(--danger); background: color-mix(in srgb, var(--danger) 8%, transparent); border-color: color-mix(in srgb, var(--danger) 32%, transparent); }
.code { font: 600 22px ui-monospace, monospace; letter-spacing: 1px; }
ul.rows { list-style: none; padding: 0; margin: 0; }
ul.rows li { border-top: 1px solid var(--line); padding: 12px 0; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }
form.inline { display: inline; }
form.stack { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0; }
input[type=text], input[type=email], input.otp { font: inherit; padding: 6px 10px; border: 1px solid var(--line); border-radius: 6px; background: transparent; color: inherit; min-width: 0; flex: 1 1 200px; }
input:focus-visible { outline: 3px solid color-mix(in srgb, var(--focus) 18%, transparent); outline-offset: 0; border-color: var(--line-strong); }
button, a.button { font: inherit; padding: 6px 14px; border-radius: 6px; border: 1px solid var(--line); background: transparent; color: inherit; cursor: pointer; text-decoration: none; transition: background-color var(--motion-duration-fast) var(--motion-ease-standard), border-color var(--motion-duration-fast) var(--motion-ease-standard); }
button:hover, a.button:hover { background: var(--fill); }
button.primary { background: var(--ink); border-color: var(--ink); color: var(--on-ink); }
button.primary:hover { background: var(--ink-hover); border-color: var(--ink-hover); }
button.link { padding: 0; border: 0; background: none; color: inherit; text-decoration: underline; text-underline-offset: 2px; }
button.link:hover { background: none; }
.badge { display: inline-block; padding: 1px 8px; border-radius: 999px; background: var(--fill); color: var(--muted); font-size: 12px; font-weight: 500; line-height: 18px; vertical-align: middle; }
header { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 8px; }
footer.legal { margin-top: 48px; font-size: 13px; color: var(--muted); display: flex; flex-wrap: wrap; gap: 4px 16px; }
details.more { margin: 24px 0 0; border-top: 1px solid var(--line); padding-top: 12px; }
details.more > summary { display: inline-block; cursor: pointer; border-radius: 6px; color: var(--muted); font-size: 14px; list-style: none; }
details.more > summary::-webkit-details-marker { display: none; }
details.more > summary::after { content: "›"; display: inline-block; margin-left: 6px; }
details.more[open] > summary::after { transform: rotate(90deg); }
details.more > summary:hover { color: var(--ink); }
details.more > :not(summary) { margin-top: 12px; }
body.auth { min-height: 100vh; min-height: 100dvh; display: flex; -webkit-font-smoothing: antialiased; }
body.auth main { width: 100%; max-width: 400px; margin: auto; padding: 48px 20px 32px; display: flex; flex-direction: column; align-items: center; }
.auth-card { width: 100%; padding: 40px 32px 28px; border: 1px solid var(--line); border-radius: 16px; background: var(--surface); box-shadow: 0 1px 2px rgb(0 0 0 / 4%), 0 12px 32px -12px rgb(0 0 0 / 14%); text-align: center; }
.brand-mark { display: block; width: 52px; height: 50px; margin: 0 auto 24px; color: var(--ink); }
.auth-card h1 { font-size: 22px; line-height: 1.25; font-weight: 650; letter-spacing: -0.01em; margin: 0 0 6px; overflow-wrap: anywhere; }
.auth-card .lede { margin: 0 0 24px; color: var(--muted); font-size: 15px; overflow-wrap: anywhere; }
.auth-card .lede strong { color: var(--ink); font-weight: 600; }
.auth-card .notice { margin: 0 0 20px; padding: 10px 12px; font-size: 14px; text-align: left; border-radius: 10px; }
.auth-card form.fields { display: flex; flex-direction: column; gap: 12px; margin: 0; text-align: left; }
.auth-card label.field { display: flex; flex-direction: column; gap: 6px; font-size: 13px; font-weight: 500; color: var(--muted); }
.auth-card label.field input { flex: none; width: 100%; padding: 10px 12px; font-size: 16px; font-weight: 400; border-radius: 10px; color: var(--ink); }
.auth-card input.otp { font: 600 22px ui-monospace, monospace; letter-spacing: 0.3em; text-align: center; }
.auth-card .wide { display: flex; width: 100%; align-items: center; justify-content: center; gap: 10px; padding: 11px 16px; font-size: 15px; font-weight: 600; line-height: 20px; border-radius: 10px; }
.auth-card .wide svg { width: 18px; height: 18px; flex: none; }
.auth-card .wide.github svg { fill: currentColor; }
.auth-card .or { display: flex; align-items: center; gap: 12px; margin: 16px 0; color: var(--muted); font-size: 13px; }
.auth-card .or::before, .auth-card .or::after { content: ""; flex: 1; border-top: 1px solid var(--line); }
.auth-card .fine { margin: 16px 0 0; font-size: 13px; line-height: 1.45; color: var(--muted); overflow-wrap: anywhere; }
.auth-card .fine strong { color: var(--ink); font-weight: 600; }
.auth-card .links { display: flex; flex-wrap: wrap; justify-content: center; gap: 4px 16px; margin: 16px 0 0; font-size: 13px; color: var(--muted); }
.auth-card .links button.link { font-size: 13px; }
.auth-card details.more { margin-top: 20px; padding-top: 14px; text-align: center; }
.auth-card details.more .fine { margin-top: 10px; }
.auth-card .terms { margin: 20px 0 0; padding-top: 18px; border-top: 1px solid var(--line); font-size: 12.5px; }
body.auth footer.legal { margin-top: 24px; justify-content: center; font-size: 12.5px; }
body.auth footer.legal a { text-decoration: none; }
body.auth footer.legal a:hover { color: var(--ink); text-decoration: underline; }
@media (prefers-color-scheme: dark) { .auth-card { box-shadow: 0 12px 32px -12px rgb(0 0 0 / 60%); } }
@media (prefers-reduced-motion: reduce) { button, a.button { transition: none; } }
@media (max-width: 420px) { .auth-card { padding: 32px 20px 24px; } }
`;

export const LEGAL_SITE_ORIGIN = "https://omnyohq.com";

const LEGAL_LINKS = [
  ["Terms", "/terms"],
  ["Privacy", "/privacy"],
  ["Imprint", "/imprint"],
  ["Report abuse", "/abuse"],
] as const;

const SECURITY_TXT_LIFETIME_MS = 180 * 24 * 60 * 60 * 1000;

export const SECURITY_TXT_PATH = "/.well-known/security.txt";

export function securityTxt(input: {
  appUrl: string;
  contact: string;
  at: number;
}): string {
  return [
    `Contact: mailto:${input.contact}`,
    `Expires: ${new Date(input.at + SECURITY_TXT_LIFETIME_MS).toISOString()}`,
    "Preferred-Languages: en, de",
    `Canonical: ${new URL(SECURITY_TXT_PATH, input.appUrl).toString()}`,
    `Policy: ${LEGAL_SITE_ORIGIN}/abuse`,
    "",
  ].join("\n");
}

function legalFooter(): string {
  return `<footer class="legal">${LEGAL_LINKS.map(
    ([label, path]) => `<a href="${LEGAL_SITE_ORIGIN}${path}">${label}</a>`,
  ).join("")}</footer>`;
}

export function page(
  title: string,
  body: string,
  layout: "default" | "auth" = "default",
): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body${layout === "auth" ? ' class="auth"' : ""}><main>${body}${legalFooter()}</main></body>
</html>`;
}

function hidden(name: string, value: string): string {
  return `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`;
}

function notice(text: string | null, tone: "info" | "error" = "info"): string {
  if (text === null) return "";

  return tone === "error"
    ? `<p class="notice error" role="alert">${escapeHtml(text)}</p>`
    : `<p class="notice" role="status">${escapeHtml(text)}</p>`;
}

export const OMNYO_MARK = `<svg class="brand-mark" viewBox="3 5 56 54" aria-hidden="true" focusable="false"><path d="M46.85 12.3a24.7 24.7 0 1 0 5.45 5.45L43.2 26.85a12.15 12.15 0 1 1-6.05-6.05Z" fill="currentColor"/><circle cx="49.5" cy="14.5" r="6.5" fill="#ff4f17"/></svg>`;

export const GITHUB_MARK = `<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>`;

export const GOOGLE_MARK = `<svg viewBox="0 0 18 18" aria-hidden="true" focusable="false"><path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z"/><path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.33-1.58-5.04-3.71H.96v2.33A9 9 0 0 0 9 18Z"/><path fill="#FBBC05" d="M3.96 10.71A5.41 5.41 0 0 1 3.68 9c0-.6.1-1.17.28-1.71V4.96H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.04l3-2.33Z"/><path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.59C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.96l3 2.33C4.67 5.16 6.66 3.58 9 3.58Z"/></svg>`;

const OTP_LIFETIME_NOTE =
  "The code works for 5 minutes. Check your spam folder if it hasn't arrived.";

function otpField(): string {
  return '<label class="field">6-digit code<input class="otp" name="otp" autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]{6}" minlength="6" maxlength="6" required autofocus></label>';
}

function joinPath(code: string): string {
  return `/join/${encodeURIComponent(code)}`;
}

function nextQuery(next: string): string {
  return escapeHtml(encodeURIComponent(next));
}

function gitHubButton(primary: boolean): string {
  return `<button class="wide github${primary ? " primary" : ""}" type="submit">${GITHUB_MARK}<span>Continue with GitHub</span></button>`;
}

function moreOptions(summary: string, body: string): string {
  return `<details class="more"><summary>${escapeHtml(summary)}</summary>${body}</details>`;
}

export function emailCodePage(
  next: string,
  email: string,
  message: string | null,
): string {
  const identity = `${hidden("next", next)}${hidden("email", email)}`;

  return page(
    "Check your email",
    `<div class="auth-card">${OMNYO_MARK}<h1>Check your email</h1>
<p class="lede">Enter the 6-digit code sent to <strong>${escapeHtml(email)}</strong>.</p>
${notice(message, "error")}
<form class="fields" method="post" action="/sign-in">${identity}${hidden("method", "verify")}${otpField()}<button class="primary wide" type="submit">Sign in</button></form>
<p class="fine">${OTP_LIFETIME_NOTE}</p>
<div class="links"><form class="inline" method="post" action="/sign-in">${identity}${hidden("method", "email")}<button class="link" type="submit">Send a new code</button></form><a href="/sign-in?next=${nextQuery(next)}">Use a different email</a></div></div>`,
    "auth",
  );
}

export function joinEmailChallengePage(input: {
  code: string;
  email: string;
  serverName: string;
  errorMessage: string | null;
  codeSent: boolean;
}): string {
  const base = `${joinPath(input.code)}/email`;
  const email = `<strong>${escapeHtml(input.email)}</strong>`;
  const server = `<strong>${escapeHtml(input.serverName)}</strong>`;

  const body = input.codeSent
    ? `<h1>Check your email</h1>
<p class="lede">Enter the 6-digit code sent to ${email} to join ${server}.</p>
${notice(input.errorMessage, "error")}
<form class="fields" method="post" action="${base}/verify">${otpField()}<button class="primary wide" type="submit">Verify and continue</button></form>
<p class="fine">${OTP_LIFETIME_NOTE}</p>
<div class="links"><form class="inline" method="post" action="${base}/start"><button class="link" type="submit">Send a new code</button></form></div>`
    : `<h1>Confirm your email</h1>
<p class="lede">This invitation to ${server} is for ${email}. We'll email a 6-digit code to confirm the address is yours.</p>
${notice(input.errorMessage, "error")}
<form class="fields" method="post" action="${base}/start"><button class="primary wide" type="submit">Email me a code</button></form>`;

  return page(
    "Confirm your email",
    `<div class="auth-card">${OMNYO_MARK}${body}
${moreOptions("Not your address?", `<p class="fine">Sign out, then open the invitation again with the account that owns ${email}.</p>${signOutForm(joinPath(input.code))}`)}</div>`,
    "auth",
  );
}

export function signInPage(
  next: string,
  message: string | null,
  googleEnabled = false,
  emailEnabled = true,
): string {
  const emailForm = emailEnabled
    ? `<form class="fields" method="post" action="/sign-in">${hidden("next", next)}${hidden("method", "email")}<label class="field">Email address<input type="email" name="email" autocomplete="email" placeholder="you@example.com" required></label><button class="primary wide" type="submit">Email me a code</button></form>`
    : "";

  const google = googleEnabled
    ? `<a class="button wide" href="/sign-in?provider=google&amp;next=${nextQuery(next)}">${GOOGLE_MARK}<span>Continue with Google</span></a>`
    : "";

  const primaryPaths = emailEnabled || googleEnabled;
  const gitHubForm = `<form method="post" action="/sign-in">${hidden("next", next)}${gitHubButton(!primaryPaths)}</form>`;
  const gitHubNote = `<p class="fine">Signing in never gives Omnyo access to your repositories.</p>`;

  const gitHub = primaryPaths
    ? moreOptions("More sign-in options", `${gitHubForm}${gitHubNote}`)
    : `${gitHubForm}${gitHubNote}`;

  return page(
    "Sign in to Omnyo",
    `<div class="auth-card">${OMNYO_MARK}
<h1>Sign in to Omnyo</h1>
<p class="lede">Open your Omnyo from anywhere.</p>
${notice(message, "error")}
${emailForm}
${emailEnabled && googleEnabled ? '<div class="or">or</div>' : ""}
${google}
${gitHub}
<p class="muted terms">By signing in you accept the <a href="${LEGAL_SITE_ORIGIN}/terms">Terms</a>. See <a href="${LEGAL_SITE_ORIGIN}/privacy">Privacy</a>.</p></div>`,
    "auth",
  );
}

function signOutForm(nextPath?: string): string {
  const nextInput = nextPath === undefined ? "" : hidden("next", nextPath);

  return `<form class="inline" method="post" action="/sign-out">${nextInput}<button type="submit">Sign out</button></form>`;
}

function accountHeader(githubLogin: string | null): string {
  const who =
    githubLogin === null
      ? "Signed in"
      : `Signed in as @${escapeHtml(githubLogin)}`;

  return `<header><span class="muted">${who}</span>${signOutForm()}</header>`;
}

function addressPreview(template: string, label: string): string {
  return template.replace("{label}", label);
}

function claimHandleForm(
  action: string,
  suggested: string,
  template: string,
  extra: string,
): string {
  return `<p class="muted">Your Omnyo will live at ${escapeHtml(addressPreview(template, "NAME"))}.</p>
<form class="stack" method="post" action="${escapeHtml(action)}">${extra}<input type="text" name="handle" required autocomplete="off" aria-label="Address name" value="${escapeHtml(suggested)}"><button class="primary" type="submit">Claim</button></form>`;
}

function serverStatus(srv: ServerSummary): string {
  if (!srv.connected) return "Not connected";

  return srv.online ? "Online" : "Offline";
}

function serverRow(srv: ServerSummary): string {
  const id = encodeURIComponent(srv.id);

  const actions = [
    `<form class="inline" method="post" action="/dashboard/servers/${id}/code"><button type="submit">Get connect code</button></form>`,
  ];

  if (srv.connected) {
    actions.push(
      `<form class="inline" method="post" action="/dashboard/servers/${id}/disconnect"><button type="submit">Disconnect</button></form>`,
    );
  } else if (!srv.isPrimary) {
    actions.push(
      `<form class="inline" method="post" action="/dashboard/servers/${id}/remove"><button type="submit">Remove</button></form>`,
    );
  }

  return `<li><span><strong>${escapeHtml(srv.subdomain)}</strong><br><a href="${escapeHtml(srv.serverUrl)}">${escapeHtml(srv.serverUrl)}</a> <span class="muted">${serverStatus(srv)}</span></span><span>${actions.join(" ")}</span></li>`;
}

function machineRow(item: MachineSummary): string {
  const id = encodeURIComponent(item.id);
  const name = item.name ?? "Unnamed device";

  return `<li><span><strong>${escapeHtml(name)}</strong> <span class="muted">${item.online ? "Online" : "Offline"}</span></span><form class="inline" method="post" action="/dashboard/machines/${id}/revoke"><button type="submit">Revoke</button></form></li>`;
}

function issuedCodePanel(issued: IssuedCode): string {
  const minutes = Math.max(1, Math.round(issued.expiresInMs / 60_000));

  const replaces = issued.replacesConnectedServer
    ? `<p class="muted">Use it only on your own computer. It takes over this connected server's address and the devices paired with it.</p>`
    : issued.takesOverDevices > 0
      ? `<p class="muted">Use it only on your own computer. It takes over this server's address and the ${issued.takesOverDevices === 1 ? "1 device" : `${issued.takesOverDevices} devices`} paired with it. Revoke any device you don't recognize first.</p>`
      : "";

  return `<div class="notice" role="status"><p>Connect code</p><p class="code">${escapeHtml(issued.code)}</p><p class="muted">Run <code>omnyo connect --code ${escapeHtml(issued.code)}</code> on that computer within ${minutes} minutes.</p>${replaces}</div>`;
}

export interface DashboardExtras {
  message: string | null;
  issued: IssuedCode | null;
  googleEnabled?: boolean;
}

function memberServerRow(srv: MemberServerSummary): string {
  const title =
    srv.name === srv.subdomain
      ? `<strong>${escapeHtml(srv.subdomain)}</strong>`
      : `<strong>${escapeHtml(srv.name)}</strong> <span class="muted">(${escapeHtml(srv.subdomain)})</span>`;

  return `<li><span>${title}<br><a href="${escapeHtml(srv.serverUrl)}">${escapeHtml(srv.serverUrl)}</a> <span class="muted">${srv.online ? "Online" : "Offline"}</span></span><a href="${escapeHtml(srv.serverUrl)}"><button type="button" class="primary">Open</button></a></li>`;
}

function signInMethodRow(
  label: string,
  detail: string | null,
  provider: "github" | "google" | null,
): string {
  const state =
    detail !== null
      ? `<span class="muted">${escapeHtml(detail)}</span> <span class="badge">Connected</span>`
      : provider === null
        ? '<span class="muted">Not connected</span>'
        : `<form class="inline" method="post" action="/dashboard/sign-in-methods/link">${hidden("provider", provider)}<button type="submit">Connect</button></form>`;

  return `<li><span><strong>${escapeHtml(label)}</strong></span><span>${state}</span></li>`;
}

function signInMethodsSection(
  methods: SignInMethods,
  githubLogin: string | null,
  googleEnabled: boolean,
): string {
  const rows = [
    ...methods.emails.map((email) => signInMethodRow("Email", email, null)),
    ...(googleEnabled || methods.google
      ? [
          signInMethodRow(
            "Google",
            methods.google ? "Google account" : null,
            "google",
          ),
        ]
      : []),
    signInMethodRow(
      "GitHub",
      methods.github
        ? githubLogin === null
          ? "GitHub account"
          : `@${githubLogin}`
        : null,
      "github",
    ),
  ];

  return `<details class="more"><summary>Connected sign-in methods</summary>
<p class="muted">Each connected method signs you in to this same account. To use a different account, sign out first.</p>
<ul class="rows">${rows.join("")}</ul></details>`;
}

export function dashboardPage(
  state: AccountState,
  extras: DashboardExtras,
): string {
  const parts = [
    accountHeader(state.githubLogin),
    "<h1>Omnyo</h1>",
    '<p><a href="/dashboard/workflows">Existing workflow links</a></p>',
    notice(extras.message),
  ];

  if (extras.issued !== null) parts.push(issuedCodePanel(extras.issued));

  const signInMethods =
    state.signInMethods === undefined
      ? ""
      : signInMethodsSection(
          state.signInMethods,
          state.githubLogin,
          extras.googleEnabled === true,
        );

  const memberServers = state.memberServers ?? [];

  if (memberServers.length > 0) {
    parts.push(
      "<h2>Team servers</h2>",
      `<ul class="rows">${memberServers.map(memberServerRow).join("")}</ul>`,
    );
  }

  if (state.handle === null) {
    if (memberServers.length === 0) {
      parts.push(
        "<h2>Pick your address</h2>",
        claimHandleForm(
          "/dashboard/claim-handle",
          state.suggestedHandle ?? "",
          state.serverUrlTemplate,
          "",
        ),
      );
    } else if (state.machines.length > 0) {
      parts.push(
        "<h2>Devices</h2>",
        `<ul class="rows">${state.machines.map(machineRow).join("")}</ul>`,
      );
    }

    parts.push(signInMethods);

    return page("Omnyo", parts.join("\n"));
  }

  parts.push(
    "<h2>Servers</h2>",
    `<ul class="rows">${state.servers.map(serverRow).join("")}</ul>`,
  );

  if (state.servers.length < state.maxServers) {
    parts.push(
      `<form class="stack" method="post" action="/dashboard/servers"><input type="text" name="label" required autocomplete="off" aria-label="New server name" placeholder="${escapeHtml(`${state.handle}-laptop`)}"><button type="submit">Add server</button></form>`,
    );
  }

  if (state.machines.length > 0) {
    parts.push(
      "<h2>Devices</h2>",
      `<ul class="rows">${state.machines.map(machineRow).join("")}</ul>`,
    );
  }

  parts.push(signInMethods);

  return page("Omnyo", parts.join("\n"));
}

function requestSummary(request: LinkRequestSummary): string {
  const from =
    request.location === null
      ? ""
      : ` <span class="muted">from ${escapeHtml(request.location)}</span>`;

  return `<p><strong>${escapeHtml(request.clientName)}</strong> wants to connect${from}.</p>
<p>Only approve if your own computer shows <span class="code">${escapeHtml(request.userCode)}</span>, because it gets an address in your account.</p>`;
}

function denyForm(code: string): string {
  return `<form class="inline" method="post" action="/link/deny">${hidden("code", code)}<button type="submit">Deny</button></form>`;
}

function freeServerChoice(code: string, srv: ServerSummary): string {
  const fields = [
    hidden("code", code),
    hidden("kind", "existing"),
    hidden("serverId", srv.id),
  ];

  return `<li><span><strong>${escapeHtml(srv.subdomain)}</strong> <span class="muted">Free</span></span><form class="stack" method="post" action="/link/approve">${fields.join("")}<button type="submit">Use this server</button></form></li>`;
}

const RECONNECT_HINT =
  '<p class="muted">Reconnect a server you used before from your <a href="/dashboard">dashboard</a>.</p>';

export function linkPage(
  view: LinkRequestView,
  githubLogin: string | null,
  message: string | null,
): string {
  const parts = [accountHeader(githubLogin), "<h1>Connect your Omnyo</h1>"];
  parts.push(notice(message));

  switch (view.state) {
    case "invalid":
    case "expired":
    case "used":
    case "denied":
      parts.push(`<p>${escapeHtml(MESSAGES[view.state] ?? "")}</p>`);
      break;
    case "approved":
      parts.push(
        `<p>Connected. Your Omnyo is at <a href="${escapeHtml(view.serverUrl)}">${escapeHtml(view.serverUrl)}</a>.</p>`,
      );
      break;
    case "claim-handle":
      parts.push(
        requestSummary(view.request),
        "<h2>First, pick your address</h2>",
        claimHandleForm(
          "/link/claim-handle",
          view.suggestedHandle,
          view.serverUrlTemplate,
          hidden("code", view.request.userCode),
        ),
        denyForm(view.request.userCode),
      );
      break;
    case "choose-server": {
      const code = view.request.userCode;
      parts.push(
        requestSummary(view.request),
        "<h2>Where should this Omnyo live?</h2>",
      );

      if (view.servers.length + view.usedServers < view.maxServers) {
        parts.push(
          `<form class="stack" method="post" action="/link/approve">${hidden("code", code)}${hidden("kind", "new")}<input type="text" name="label" required autocomplete="off" aria-label="New server name" value="${escapeHtml(view.suggestedLabel)}"><button class="primary" type="submit">Create and connect</button></form>`,
        );
      }

      parts.push(
        `<ul class="rows">${view.servers.map((srv) => freeServerChoice(code, srv)).join("")}</ul>`,
      );

      if (view.usedServers > 0) parts.push(RECONNECT_HINT);
      parts.push(denyForm(code));
      break;
    }
  }

  return page("Connect your Omnyo", parts.join("\n"));
}

export function errorPage(status: number): string {
  const text =
    status === 403
      ? "This request was blocked."
      : status === 429
        ? "Too many attempts. Wait a minute and try again."
        : status === 400
          ? "This request isn't valid."
          : status === 404
            ? "Page not found."
            : "Something went wrong. Try again.";

  return page("Omnyo", `<h1>Omnyo</h1><p>${escapeHtml(text)}</p>`);
}

export function joinInviteLandingPage(input: {
  code: string;
  serverName: string;
  ownerName: string;
  ownerGithubLogin: string | null;
  expectedEmail?: string | null;
  expectedGithubLogin: string | null;
  note: string | null;
  isMobile: boolean;
}): string {
  const startAction = `${joinPath(input.code)}/start`;

  const ownerLabel =
    input.ownerGithubLogin !== null
      ? `@${escapeHtml(input.ownerGithubLogin)}`
      : escapeHtml(input.ownerName);

  const noteLine =
    input.note === null
      ? ""
      : `<p class="fine">"${escapeHtml(input.note)}"</p>`;

  const emailLine = input.expectedEmail
    ? `<p class="fine">This invitation is for <strong>${escapeHtml(input.expectedEmail)}</strong>. You'll confirm that address with a code.</p>`
    : "";

  const gitHubLine =
    input.expectedGithubLogin === null
      ? ""
      : `<p class="fine">This invitation is for the GitHub account <strong>@${escapeHtml(input.expectedGithubLogin)}</strong>.</p>`;

  const mobileHint = input.isMobile
    ? `<p class="fine">Joining from a phone? After signing in you can open Team Chat in the browser or pair the Omnyo mobile app.</p>`
    : "";

  const gitHubForm = (primary: boolean) =>
    `<form method="post" action="${startAction}">${gitHubButton(primary)}</form>`;

  const chooseForm = (label: string, primary: boolean) =>
    `<form method="post" action="${startAction}">${hidden("method", "choose")}<button class="wide${primary ? " primary" : ""}" type="submit">${label}</button></form>`;

  const paths =
    input.expectedGithubLogin === null
      ? `${chooseForm("Accept invitation", true)}
<p class="fine">You'll sign in or create your account on the next step.</p>
${moreOptions("More sign-in options", `${gitHubForm(false)}<p class="fine">For accounts created with GitHub.</p>`)}`
      : `${gitHubForm(true)}
${moreOptions("More sign-in options", `${chooseForm("Sign in another way", false)}<p class="fine">Works when your Omnyo account already has that GitHub account connected.</p>`)}`;

  return page(
    `Join ${input.serverName} on Omnyo`,
    `<div class="auth-card">${OMNYO_MARK}
<h1>Join ${escapeHtml(input.serverName)}</h1>
<p class="lede">Invited by ${ownerLabel}.</p>
${noteLine}
${emailLine}
${gitHubLine}
${paths}
${mobileHint}</div>`,
    "auth",
  );
}

export function joinConfirmProfilePage(input: {
  code: string;
  serverName: string;
  subdomain: string;
  githubLogin: string | null;
  suggestedDisplayName: string;
  suggestedHandle: string;
  errorMessage: string | null;
}): string {
  const who =
    input.githubLogin === null
      ? "Signed in."
      : `Signed in as @${escapeHtml(input.githubLogin)}.`;

  return page(
    `Join ${input.serverName} on Omnyo`,
    `<div class="auth-card">${OMNYO_MARK}
<h1>Join ${escapeHtml(input.serverName)}</h1>
<p class="lede">Choose how teammates see you on ${escapeHtml(input.subdomain)}.</p>
${notice(input.errorMessage, "error")}
<form class="fields" method="post" action="${joinPath(input.code)}">
<label class="field">Display name<input type="text" name="displayName" required maxlength="80" autocomplete="name" value="${escapeHtml(input.suggestedDisplayName)}"></label>
<label class="field">@handle<input type="text" name="handle" required maxlength="32" autocomplete="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(input.suggestedHandle)}"></label>
<button class="primary wide" type="submit">Join team</button>
</form>
${moreOptions("Use a different account", `<p class="fine">${who} Sign out to accept this invitation with another account.</p>${signOutForm(joinPath(input.code))}`)}</div>`,
    "auth",
  );
}

export function joinMismatchAccountPage(input: {
  code?: string;
  serverName: string;
  expectedGithubLogin: string;
  currentGithubLogin: string | null;
}): string {
  const who =
    input.currentGithubLogin === null
      ? "an account without that GitHub connection"
      : `@${escapeHtml(input.currentGithubLogin)}`;

  const nextPath = input.code === undefined ? undefined : joinPath(input.code);
  const expected = `<strong>@${escapeHtml(input.expectedGithubLogin)}</strong>`;

  return page(
    `Invite for @${input.expectedGithubLogin}`,
    `<div class="auth-card">${OMNYO_MARK}
<h1>Wrong GitHub account</h1>
<p class="lede">This invitation to <strong>${escapeHtml(input.serverName)}</strong> is for ${expected}, but you're signed in as ${who}.</p>
<form method="post" action="/sign-out">${nextPath === undefined ? "" : hidden("next", nextPath)}<button class="primary wide" type="submit">Sign out and switch account</button></form>
<p class="fine">Then open the invitation again and continue with ${expected}.</p></div>`,
    "auth",
  );
}

export function joinUnavailablePage(input: {
  reason:
    | "invalid"
    | "expired"
    | "used"
    | "revoked"
    | "already-owner"
    | "already-member";
  serverUrl?: string;
}): string {
  if (input.reason === "already-owner" && input.serverUrl !== undefined) {
    return page(
      "You already own this server",
      `<h1>You already own this team server</h1>
<p>Open your server directly at <a href="${escapeHtml(input.serverUrl)}">${escapeHtml(input.serverUrl)}</a>.</p>
<p class="muted"><a href="/dashboard">Back to dashboard</a></p>`,
    );
  }

  if (input.reason === "already-member" && input.serverUrl !== undefined) {
    return page(
      "You're already in this team",
      `<h1>You're already in this team</h1>
<p>Open your team directly at <a href="${escapeHtml(input.serverUrl)}">${escapeHtml(input.serverUrl)}</a>.</p>
<p class="muted"><a href="/dashboard">Back to dashboard</a></p>`,
    );
  }

  const key =
    input.reason === "expired"
      ? "expired-invite"
      : input.reason === "used"
        ? "invite-used"
        : input.reason === "revoked"
          ? "revoked-invite"
          : "invalid-invite";

  return page(
    "Invite unavailable",
    `<h1>Invite unavailable</h1><p>${escapeHtml(MESSAGES[key] ?? "This invite link isn't valid.")}</p>
<p class="muted"><a href="/dashboard">Go to Omnyo dashboard</a></p>`,
  );
}
