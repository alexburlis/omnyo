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
:root { color-scheme: light dark; --brand: #ff4f17; --ink: #141518; --ink-secondary: #3f4149; --canvas: #f5f5f7; --surface: #ffffff; --surface-subtle: #f3f4f6; --input-bg: #fafafb; --input-bg-focus: #ffffff; --btn-bg: #ffffff; --btn-hover: #f4f5f7; --line: rgb(20 21 24 / 10%); --line-strong: rgb(20 21 24 / 20%); --muted: #666872; --subtle: #8b8d98; --fill: rgb(20 21 24 / 5%); --fill-strong: rgb(20 21 24 / 9%); --primary-bg: #141518; --primary-hover: #26282e; --primary-fg: #ffffff; --danger: #c62828; --danger-bg: rgb(198 40 40 / 6%); --danger-line: rgb(198 40 40 / 24%); --ok: #15803d; --ok-line: rgb(21 128 61 / 38%); --focus: #141518; --focus-ring: rgb(20 21 24 / 15%); --on-ink: #ffffff; --ink-hover: #26282e; --card-highlight: inset 0 1px 0 rgb(255 255 255 / 90%); --card-shadow: 0 1px 2px rgb(0 0 0 / 4%), 0 12px 32px -8px rgb(0 0 0 / 8%), 0 28px 64px -16px rgb(0 0 0 / 6%); --control-shadow: 0 1px 2px rgb(0 0 0 / 5%); --primary-shadow: inset 0 1px 0 rgb(255 255 255 / 14%), 0 1px 2px rgb(0 0 0 / 16%), 0 6px 16px -6px rgb(0 0 0 / 22%); --input-shadow: inset 0 1px 2px rgb(0 0 0 / 5%); --motion-duration-fast: 150ms; --motion-duration-base: 250ms; --motion-ease-standard: cubic-bezier(0.25, 0.1, 0.25, 1); }
@media (prefers-color-scheme: dark) { :root { --brand: #ff6230; --ink: #f4f5f7; --ink-secondary: #cfd3dc; --canvas: #0b0c0f; --surface: #13151a; --surface-subtle: #1a1d24; --input-bg: #0d0f13; --input-bg-focus: #101218; --btn-bg: #1b1e25; --btn-hover: #232731; --line: rgb(255 255 255 / 10%); --line-strong: rgb(255 255 255 / 20%); --muted: #9398a6; --subtle: #6e7382; --fill: rgb(255 255 255 / 6%); --fill-strong: rgb(255 255 255 / 11%); --primary-bg: #f4f5f7; --primary-hover: #ffffff; --primary-fg: #0b0c0f; --danger: #ff8a7a; --danger-bg: rgb(255 110 92 / 10%); --danger-line: rgb(255 110 92 / 28%); --ok: #4ade80; --ok-line: rgb(74 222 128 / 42%); --focus: #f4f5f7; --focus-ring: rgb(244 245 247 / 18%); --on-ink: #0b0c0f; --ink-hover: #ffffff; --card-highlight: inset 0 1px 0 rgb(255 255 255 / 7%); --card-shadow: 0 2px 4px rgb(0 0 0 / 35%), 0 24px 56px -12px rgb(0 0 0 / 70%); --control-shadow: inset 0 1px 0 rgb(255 255 255 / 6%), 0 1px 2px rgb(0 0 0 / 28%); --primary-shadow: inset 0 1px 0 rgb(255 255 255 / 85%), 0 1px 2px rgb(0 0 0 / 32%), 0 8px 20px -8px rgb(255 255 255 / 16%); --input-shadow: inset 0 1px 3px rgb(0 0 0 / 35%); } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--canvas); color: var(--ink); font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
main { max-width: 640px; margin: 0 auto; padding: 32px 16px 64px; }
h1 { font-size: 24px; margin: 0 0 16px; }
h2 { font-size: 18px; margin: 32px 0 8px; }
p { margin: 8px 0; }
a { color: inherit; text-underline-offset: 2px; }
a:focus-visible, button:focus-visible, summary:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.muted { color: var(--muted); }
.notice { border: 1px solid var(--line); border-radius: 10px; padding: 10px 12px; margin: 16px 0; }
.notice.error { display: flex; align-items: flex-start; gap: 9px; color: var(--danger); background: var(--danger-bg); border-color: var(--danger-line); }
.notice.error svg { width: 16px; height: 16px; flex: none; margin-top: 2px; }
.code { font: 600 22px ui-monospace, "SF Mono", Menlo, monospace; letter-spacing: 1px; }
ul.rows { list-style: none; padding: 0; margin: 0; }
ul.rows li { border-top: 1px solid var(--line); padding: 12px 0; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; }
form.inline { display: inline; }
form.stack { display: flex; flex-wrap: wrap; gap: 8px; margin: 8px 0; }
input[type=text], input[type=email], input.otp { font: inherit; padding: 6px 10px; border: 1px solid var(--line); border-radius: 6px; background: transparent; color: inherit; min-width: 0; flex: 1 1 200px; }
input:focus-visible { outline: 3px solid var(--focus-ring); outline-offset: 0; border-color: var(--line-strong); }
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
body.auth { min-height: 100vh; min-height: 100dvh; display: flex; -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; background: radial-gradient(680px 360px at 50% 0%, color-mix(in srgb, var(--brand) 9%, transparent), transparent 72%), radial-gradient(880px 480px at 50% 100%, color-mix(in srgb, var(--ink) 4%, transparent), transparent 70%), var(--canvas); }
body.auth main { width: 100%; max-width: 424px; margin: auto; padding: 48px 20px 32px; display: flex; flex-direction: column; align-items: center; }
.auth-card { width: 100%; padding: 36px 32px 28px; border: 1px solid var(--line); border-radius: 20px; background: var(--surface); box-shadow: var(--card-highlight), var(--card-shadow); text-align: center; }
.brand-tile { width: 52px; height: 52px; margin: 0 auto 20px; border-radius: 14px; display: grid; place-items: center; background: linear-gradient(180deg, var(--surface-subtle), var(--surface)); border: 1px solid var(--line); box-shadow: var(--control-shadow), 0 8px 20px -8px color-mix(in srgb, var(--brand) 26%, transparent); }
.brand-mark { display: block; width: 30px; height: 29px; color: var(--ink); }
.steps { display: flex; justify-content: center; gap: 6px; margin: 0 0 18px; }
.step { width: 28px; height: 3px; border-radius: 999px; background: var(--line); }
.step.done { background: color-mix(in srgb, var(--ink) 45%, transparent); }
.step.active { background: var(--brand); }
.eyebrow { display: inline-flex; align-items: center; gap: 6px; padding: 4px 10px; margin: 0 0 14px; border-radius: 999px; background: var(--surface-subtle); border: 1px solid var(--line); font-size: 12px; font-weight: 550; color: var(--muted); }
.eyebrow-dot { width: 6px; height: 6px; border-radius: 999px; background: var(--brand); }
.auth-card h1 { font-size: 23px; line-height: 1.22; font-weight: 680; letter-spacing: -0.025em; margin: 0 0 6px; color: var(--ink); overflow-wrap: anywhere; }
.auth-card .lede { margin: 0 0 22px; color: var(--muted); font-size: 14.5px; line-height: 1.5; overflow-wrap: anywhere; }
.auth-card .lede strong { color: var(--ink); font-weight: 600; }
.recipient-chip { display: inline-flex; align-items: center; justify-content: center; gap: 8px; max-width: 100%; padding: 6px 12px; margin: -8px 0 22px; border-radius: 999px; background: var(--surface-subtle); border: 1px solid var(--line); font-size: 13.5px; font-weight: 550; color: var(--ink); overflow-wrap: anywhere; }
.recipient-chip svg { width: 15px; height: 15px; flex: none; color: var(--muted); }
.auth-card .notice { margin: 0 0 20px; padding: 11px 13px; font-size: 13.5px; line-height: 1.45; text-align: left; border-radius: 11px; }
.auth-card .invite-note { margin: 0 0 18px; padding: 11px 14px; border-radius: 11px; background: var(--surface-subtle); border: 1px solid var(--line); border-left: 2.5px solid var(--brand); font-size: 13.5px; line-height: 1.5; color: var(--ink-secondary); text-align: left; overflow-wrap: anywhere; }
.auth-card .meta-card { margin: 0 0 20px; padding: 12px 14px; border-radius: 12px; background: var(--surface-subtle); border: 1px solid var(--line); text-align: left; font-size: 13.5px; line-height: 1.45; display: flex; flex-direction: column; gap: 8px; }
.auth-card .meta-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.auth-card .meta-label { color: var(--muted); font-size: 12.5px; flex: none; }
.auth-card .meta-value { color: var(--ink); font-weight: 600; text-align: right; overflow-wrap: anywhere; }
.auth-card form.fields { display: flex; flex-direction: column; gap: 12px; margin: 0; text-align: left; }
.auth-card label.field { display: flex; flex-direction: column; gap: 7px; font-size: 13px; font-weight: 550; color: var(--ink-secondary); }
.auth-card .field-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.auth-card .field-hint { font-size: 12px; font-weight: 450; color: var(--subtle); }
.auth-card label.field input { flex: none; width: 100%; height: 44px; padding: 0 13px; font-size: 16px; font-weight: 420; border-radius: 11px; color: var(--ink); background: var(--input-bg); border: 1px solid var(--line); box-shadow: var(--input-shadow); caret-color: var(--brand); transition: background-color var(--motion-duration-fast) var(--motion-ease-standard), border-color var(--motion-duration-fast) var(--motion-ease-standard), box-shadow var(--motion-duration-fast) var(--motion-ease-standard); }
.auth-card label.field input:hover { border-color: var(--line-strong); }
.auth-card label.field input:focus-visible { background: var(--input-bg-focus); border-color: var(--line-strong); outline: none; box-shadow: 0 0 0 3px var(--focus-ring); }
.auth-card label.field input::placeholder { color: var(--subtle); }
.auth-card label.field input.otp { height: 58px; padding: 0 16px; font: 600 28px/1 ui-monospace, "SF Mono", Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; letter-spacing: 0.4em; text-indent: 0.4em; text-align: center; border-radius: 12px; }
.auth-card label.field input.otp::placeholder { color: var(--subtle); opacity: 0.55; }
.auth-card label.field input.otp:valid { border-color: var(--ok-line); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 12%, transparent); }
.auth-card .wide { display: flex; width: 100%; height: 44px; align-items: center; justify-content: center; gap: 10px; padding: 0 16px; font-size: 14.5px; font-weight: 600; letter-spacing: -0.01em; line-height: 1; border-radius: 11px; background: var(--btn-bg); border: 1px solid var(--line); color: var(--ink); box-shadow: var(--control-shadow); transition: background-color var(--motion-duration-fast) var(--motion-ease-standard), border-color var(--motion-duration-fast) var(--motion-ease-standard), box-shadow var(--motion-duration-fast) var(--motion-ease-standard), transform var(--motion-duration-fast) var(--motion-ease-standard); }
.auth-card .wide:hover { background: var(--btn-hover); border-color: var(--line-strong); }
.auth-card .wide:active { transform: translateY(0.5px); }
.auth-card button.primary.wide { background: var(--primary-bg); border-color: transparent; color: var(--primary-fg); box-shadow: var(--primary-shadow); }
.auth-card button.primary.wide:hover { background: var(--primary-hover); border-color: transparent; }
.auth-card .wide svg { width: 18px; height: 18px; flex: none; }
.auth-card .wide.github svg { fill: currentColor; }
.auth-card .or { display: flex; align-items: center; gap: 12px; margin: 18px 0; color: var(--subtle); font-size: 12px; font-weight: 500; }
.auth-card .or::before, .auth-card .or::after { content: ""; flex: 1; border-top: 1px solid var(--line); }
.auth-card .providers { display: flex; flex-direction: column; gap: 10px; }
.auth-card .providers form { margin: 0; }
.auth-card .fine { margin: 14px 0 0; font-size: 13px; line-height: 1.45; color: var(--muted); overflow-wrap: anywhere; }
.auth-card .fine strong { color: var(--ink); font-weight: 600; }
.auth-card .card-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 4px 8px; margin: 20px 0 0; padding-top: 16px; border-top: 1px solid var(--line); font-size: 13px; color: var(--muted); }
.auth-card .card-actions a, .auth-card .card-actions button.link { display: inline-flex; align-items: center; padding: 5px 10px; border-radius: 8px; border: 0; background: none; color: var(--muted); font: inherit; font-weight: 500; text-decoration: none; transition: color var(--motion-duration-fast) var(--motion-ease-standard), background-color var(--motion-duration-fast) var(--motion-ease-standard); }
.auth-card .card-actions a:hover, .auth-card .card-actions button.link:hover { color: var(--ink); background: var(--fill); }
.auth-card .terms { margin: 22px 0 0; padding-top: 16px; border-top: 1px solid var(--line); font-size: 12.5px; color: var(--subtle); }
.auth-card .terms a { color: var(--muted); text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 2px; }
.auth-card .terms a:hover { color: var(--ink); }
body.auth footer.legal { margin-top: 22px; justify-content: center; gap: 6px 18px; font-size: 12.5px; color: var(--subtle); }
body.auth footer.legal a { text-decoration: none; }
body.auth footer.legal a:hover { color: var(--ink); text-decoration: underline; }
@media (prefers-reduced-motion: reduce) { button, a.button, .auth-card label.field input, .auth-card .wide, .auth-card .card-actions a, .auth-card .card-actions button.link { transition: none; } .auth-card .wide:active { transform: none; } }
@media (max-width: 440px) { .auth-card { padding: 28px 20px 24px; border-radius: 18px; } }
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
    ? `<div class="notice error" role="alert">${ALERT_MARK}<span>${escapeHtml(text)}</span></div>`
    : `<p class="notice" role="status">${escapeHtml(text)}</p>`;
}

export const OMNYO_MARK = `<svg class="brand-mark" viewBox="3 5 56 54" aria-hidden="true" focusable="false"><path d="M46.85 12.3a24.7 24.7 0 1 0 5.45 5.45L43.2 26.85a12.15 12.15 0 1 1-6.05-6.05Z" fill="currentColor"/><circle cx="49.5" cy="14.5" r="6.5" fill="#ff4f17"/></svg>`;

export const GITHUB_MARK = `<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>`;

export const GOOGLE_MARK = `<svg viewBox="0 0 18 18" aria-hidden="true" focusable="false"><path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z"/><path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.33-1.58-5.04-3.71H.96v2.33A9 9 0 0 0 9 18Z"/><path fill="#FBBC05" d="M3.96 10.71A5.41 5.41 0 0 1 3.68 9c0-.6.1-1.17.28-1.71V4.96H.96A9 9 0 0 0 0 9c0 1.45.35 2.83.96 4.04l3-2.33Z"/><path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.59C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.96l3 2.33C4.67 5.16 6.66 3.58 9 3.58Z"/></svg>`;

export const MAIL_MARK = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="1.75" y="3.25" width="12.5" height="9.5" rx="2"/><path d="m2.5 4.25 5.5 4 5.5-4"/></svg>`;

export const ALERT_MARK = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="6.25"/><path d="M8 5.1v3.3"/><circle cx="8" cy="10.9" r="0.6" fill="currentColor" stroke="none"/></svg>`;

function brandTile(): string {
  return `<div class="brand-tile">${OMNYO_MARK}</div>`;
}

function stepBar(current: number, total: number): string {
  const pills = Array.from({ length: total }, (_, index) => {
    const step = index + 1;

    const state =
      step < current ? " done" : step === current ? " active" : "";

    return `<span class="step${state}"></span>`;
  }).join("");

  return `<div class="steps" aria-hidden="true">${pills}</div>`;
}

function otpField(): string {
  return '<label class="field"><span class="field-head"><span>6-digit code</span><span class="field-hint">Expires in 5 min</span></span><input class="otp" name="otp" autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]{6}" minlength="6" maxlength="6" placeholder="······" spellcheck="false" autocapitalize="off" required autofocus></label>';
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

function signOutLinkForm(nextPath: string, label: string): string {
  return `<form class="inline" method="post" action="/sign-out">${hidden("next", nextPath)}<button class="link" type="submit">${escapeHtml(label)}</button></form>`;
}

export function emailCodePage(
  next: string,
  email: string,
  message: string | null,
): string {
  const identity = `${hidden("next", next)}${hidden("email", email)}`;

  return page(
    "Check your email",
    `<div class="auth-card">${brandTile()}${stepBar(2, 2)}<h1>Check your email</h1>
<p class="lede">Enter the 6-digit code we sent to</p>
<div class="recipient-chip">${MAIL_MARK}<span>${escapeHtml(email)}</span></div>
${notice(message, "error")}
<form class="fields" method="post" action="/sign-in">${identity}${hidden("method", "verify")}${otpField()}<button class="primary wide" type="submit">Sign in</button></form>
<p class="fine">Check your spam folder if the email hasn't arrived.</p>
<div class="card-actions"><form class="inline" method="post" action="/sign-in">${identity}${hidden("method", "email")}<button class="link" type="submit">Send a new code</button></form><a href="/sign-in?next=${nextQuery(next)}">Use a different email</a></div></div>`,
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
  const emailChip = `<div class="recipient-chip">${MAIL_MARK}<span>${escapeHtml(input.email)}</span></div>`;
  const server = `<strong>${escapeHtml(input.serverName)}</strong>`;

  const body = input.codeSent
    ? `<h1>Check your email</h1>
<p class="lede">Verify your address to join ${server}.</p>
${emailChip}
${notice(input.errorMessage, "error")}
<form class="fields" method="post" action="${base}/verify">${otpField()}<button class="primary wide" type="submit">Verify and continue</button></form>
<p class="fine">Check your spam folder if the email hasn't arrived.</p>
<div class="card-actions"><form class="inline" method="post" action="${base}/start"><button class="link" type="submit">Send a new code</button></form>${signOutLinkForm(joinPath(input.code), "Switch account")}</div>`
    : `<h1>Confirm your email</h1>
<p class="lede">We'll send a 6-digit code to confirm you own this address before joining ${server}.</p>
${emailChip}
${notice(input.errorMessage, "error")}
<form class="fields" method="post" action="${base}/start"><button class="primary wide" type="submit">Email me a code</button></form>
<div class="card-actions"><span>Not your address?</span>${signOutLinkForm(joinPath(input.code), "Sign out")}</div>`;

  return page(
    input.codeSent ? "Check your email" : "Confirm your email",
    `<div class="auth-card">${brandTile()}${stepBar(2, 3)}${body}</div>`,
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
  const providers = `<div class="providers">${google}${gitHubForm}</div>`;

  return page(
    "Sign in to Omnyo",
    `<div class="auth-card">${brandTile()}
<h1>Sign in to Omnyo</h1>
<p class="lede">Open your Omnyo from anywhere.</p>
${notice(message, "error")}
${emailForm}
${emailEnabled ? '<div class="or">or</div>' : ""}
${providers}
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

  const noteBox =
    input.note === null
      ? ""
      : `<div class="invite-note">"${escapeHtml(input.note)}"</div>`;

  const metaRows = [
    input.expectedEmail
      ? `<div class="meta-row"><span class="meta-label">Invited email</span><span class="meta-value">${escapeHtml(input.expectedEmail)}</span></div>`
      : "",
    input.expectedGithubLogin === null
      ? ""
      : `<div class="meta-row"><span class="meta-label">GitHub account</span><span class="meta-value">@${escapeHtml(input.expectedGithubLogin)}</span></div>`,
  ].filter(Boolean);

  const metaCard =
    metaRows.length > 0
      ? `<div class="meta-card">${metaRows.join("")}</div>`
      : "";

  const mobileHint = input.isMobile
    ? `<p class="fine">After signing in, open Team Chat here or pair the Omnyo mobile app.</p>`
    : "";

  const gitHubForm = (primary: boolean) =>
    `<form method="post" action="${startAction}">${gitHubButton(primary)}</form>`;

  const chooseForm = (label: string, primary: boolean) =>
    `<form method="post" action="${startAction}">${hidden("method", "choose")}<button class="wide${primary ? " primary" : ""}" type="submit">${label}</button></form>`;

  const paths =
    input.expectedGithubLogin === null
      ? `<div class="providers">${chooseForm("Accept invitation", true)}</div>
<div class="or">or</div>
<div class="providers">${gitHubForm(false)}</div>`
      : `<div class="providers">${gitHubForm(true)}</div>
<div class="or">or</div>
<div class="providers">${chooseForm("Sign in another way", false)}</div>
<p class="fine">Works if <strong>@${escapeHtml(input.expectedGithubLogin)}</strong> is already linked to your account.</p>`;

  return page(
    `Join ${input.serverName} on Omnyo`,
    `<div class="auth-card">${brandTile()}
<div class="eyebrow"><span class="eyebrow-dot"></span><span>Team invitation</span></div>
<h1>Join ${escapeHtml(input.serverName)}</h1>
<p class="lede">Invited by <strong>${ownerLabel}</strong></p>
${noteBox}
${metaCard}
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
      ? "Signed in"
      : `Signed in as @${escapeHtml(input.githubLogin)}`;

  return page(
    `Join ${input.serverName} on Omnyo`,
    `<div class="auth-card">${brandTile()}${stepBar(3, 3)}
<h1>Join ${escapeHtml(input.serverName)}</h1>
<p class="lede">Choose how teammates see you on <strong>${escapeHtml(input.subdomain)}</strong>.</p>
${notice(input.errorMessage, "error")}
<form class="fields" method="post" action="${joinPath(input.code)}">
<label class="field">Display name<input type="text" name="displayName" required maxlength="80" autocomplete="name" value="${escapeHtml(input.suggestedDisplayName)}"></label>
<label class="field">@handle<input type="text" name="handle" required maxlength="32" autocomplete="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(input.suggestedHandle)}"></label>
<button class="primary wide" type="submit">Join team</button>
</form>
<div class="card-actions"><span>${who}</span>${signOutLinkForm(joinPath(input.code), "Switch account")}</div></div>`,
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
      ? "account without GitHub"
      : `@${escapeHtml(input.currentGithubLogin)}`;

  const nextPath = input.code === undefined ? undefined : joinPath(input.code);
  const expected = `@${escapeHtml(input.expectedGithubLogin)}`;

  return page(
    `Invite for @${input.expectedGithubLogin}`,
    `<div class="auth-card">${brandTile()}
<h1>Wrong GitHub account</h1>
<p class="lede">This invitation to <strong>${escapeHtml(input.serverName)}</strong> is for a different GitHub account.</p>
<div class="meta-card"><div class="meta-row"><span class="meta-label">Invited</span><span class="meta-value">${expected}</span></div><div class="meta-row"><span class="meta-label">Signed in</span><span class="meta-value">${who}</span></div></div>
<form method="post" action="/sign-out">${nextPath === undefined ? "" : hidden("next", nextPath)}<button class="primary wide" type="submit">Sign out and switch account</button></form>
<p class="fine">Then reopen the invitation and continue with <strong>${expected}</strong>.</p></div>`,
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
