import type {
  AccountState,
  IssuedCode,
  MachineSummary,
  MemberServerSummary,
  ServerSummary,
  SignInMethods,
} from "./api.js";
import type { MobileSessionSummary } from "./mobile-auth.js";
import type { LinkRequestSummary, LinkRequestView } from "./account.js";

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
  "mobile-session-revoked": "Mobile app signed out.",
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

/**
 * One stylesheet serves every relay page: account, link, GitHub App, gate and
 * tunnel fallbacks. Pages stay script-free under `default-src 'none'`, so all
 * visuals come from this inline sheet and the exported inline SVG marks.
 */
const STYLE = `
:root { color-scheme: light dark; --brand: #ff4f17; --brand-soft: rgb(255 79 23 / 10%); --ink: #141518; --ink-secondary: #3f4149; --canvas: #f5f5f7; --surface: #ffffff; --surface-subtle: #f3f4f6; --input-bg: #fafafb; --input-bg-focus: #ffffff; --btn-bg: #ffffff; --btn-hover: #f4f5f7; --line: rgb(20 21 24 / 10%); --line-strong: rgb(20 21 24 / 20%); --muted: #666872; --subtle: #8b8d98; --fill: rgb(20 21 24 / 5%); --fill-strong: rgb(20 21 24 / 9%); --primary-bg: #141518; --primary-hover: #26282e; --primary-fg: #ffffff; --danger: #c62828; --danger-bg: rgb(198 40 40 / 6%); --danger-line: rgb(198 40 40 / 24%); --ok: #15803d; --ok-bg: rgb(21 128 61 / 8%); --ok-line: rgb(21 128 61 / 38%); --warn: #b45309; --warn-bg: rgb(217 119 6 / 8%); --warn-line: rgb(217 119 6 / 30%); --focus: #141518; --focus-ring: rgb(20 21 24 / 15%); --on-ink: #ffffff; --ink-hover: #26282e; --card-highlight: inset 0 1px 0 rgb(255 255 255 / 90%); --card-shadow: 0 1px 2px rgb(0 0 0 / 4%), 0 12px 32px -8px rgb(0 0 0 / 8%), 0 28px 64px -16px rgb(0 0 0 / 6%); --panel-shadow: 0 1px 2px rgb(0 0 0 / 4%), 0 10px 28px -14px rgb(0 0 0 / 12%); --control-shadow: 0 1px 2px rgb(0 0 0 / 5%); --primary-shadow: inset 0 1px 0 rgb(255 255 255 / 14%), 0 1px 2px rgb(0 0 0 / 16%), 0 6px 16px -6px rgb(0 0 0 / 22%); --input-shadow: inset 0 1px 2px rgb(0 0 0 / 5%); --scroll-shadow: rgb(0 0 0 / 9%); --mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace; --motion-duration-fast: 150ms; --motion-duration-base: 250ms; --motion-ease-standard: cubic-bezier(0.25, 0.1, 0.25, 1); --motion-ease-in-out: cubic-bezier(0.42, 0, 0.58, 1); }
@media (prefers-color-scheme: dark) { :root { --brand: #ff6230; --brand-soft: rgb(255 98 48 / 14%); --ink: #f4f5f7; --ink-secondary: #cfd3dc; --canvas: #0b0c0f; --surface: #13151a; --surface-subtle: #1a1d24; --input-bg: #0d0f13; --input-bg-focus: #101218; --btn-bg: #1b1e25; --btn-hover: #232731; --line: rgb(255 255 255 / 10%); --line-strong: rgb(255 255 255 / 20%); --muted: #9398a6; --subtle: #6e7382; --fill: rgb(255 255 255 / 6%); --fill-strong: rgb(255 255 255 / 11%); --primary-bg: #f4f5f7; --primary-hover: #ffffff; --primary-fg: #0b0c0f; --danger: #ff8a7a; --danger-bg: rgb(255 110 92 / 10%); --danger-line: rgb(255 110 92 / 28%); --ok: #4ade80; --ok-bg: rgb(74 222 128 / 10%); --ok-line: rgb(74 222 128 / 42%); --warn: #fbbf24; --warn-bg: rgb(251 191 36 / 10%); --warn-line: rgb(251 191 36 / 30%); --focus: #f4f5f7; --focus-ring: rgb(244 245 247 / 18%); --on-ink: #0b0c0f; --ink-hover: #ffffff; --card-highlight: inset 0 1px 0 rgb(255 255 255 / 7%); --card-shadow: 0 2px 4px rgb(0 0 0 / 35%), 0 24px 56px -12px rgb(0 0 0 / 70%); --panel-shadow: 0 1px 2px rgb(0 0 0 / 30%), 0 16px 40px -18px rgb(0 0 0 / 65%); --control-shadow: inset 0 1px 0 rgb(255 255 255 / 6%), 0 1px 2px rgb(0 0 0 / 28%); --primary-shadow: inset 0 1px 0 rgb(255 255 255 / 85%), 0 1px 2px rgb(0 0 0 / 32%), 0 8px 20px -8px rgb(255 255 255 / 16%); --input-shadow: inset 0 1px 3px rgb(0 0 0 / 35%); --scroll-shadow: rgb(0 0 0 / 36%); } }
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
body { margin: 0; background: var(--canvas); color: var(--ink); font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; }
p { margin: 8px 0; }
a { color: inherit; text-underline-offset: 2px; }
code { font-family: var(--mono); font-size: 0.92em; }
a:focus-visible, button:focus-visible, summary:focus-visible, [tabindex]:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.muted { color: var(--muted); }
.notice { display: flex; align-items: flex-start; gap: 10px; margin: 0 0 16px; padding: 11px 14px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); box-shadow: var(--control-shadow); font-size: 14px; line-height: 1.45; overflow-wrap: anywhere; }
.notice:not(.error)::before { content: ""; flex: none; width: 7px; height: 7px; margin-top: 6px; border-radius: 999px; background: var(--brand); }
.notice.error { color: var(--danger); background: var(--danger-bg); border-color: var(--danger-line); box-shadow: none; }
.notice.error svg { width: 16px; height: 16px; flex: none; margin-top: 2px; }
.code { font-family: var(--mono); font-weight: 600; font-variant-numeric: tabular-nums; letter-spacing: 0.04em; overflow-wrap: anywhere; }
.badge { display: inline-flex; align-items: center; gap: 5px; padding: 1px 8px; border-radius: 999px; background: var(--fill); color: var(--muted); font-size: 12px; font-weight: 550; line-height: 18px; white-space: nowrap; font-variant-numeric: tabular-nums; vertical-align: middle; }
.badge svg { width: 12px; height: 12px; flex: none; }
button, a.button { display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-height: 34px; padding: 0 13px; border-radius: 9px; border: 1px solid var(--line); background: var(--btn-bg); color: var(--ink); box-shadow: var(--control-shadow); font: inherit; font-size: 13.5px; font-weight: 560; line-height: 1; white-space: nowrap; cursor: pointer; text-decoration: none; transition: background-color var(--motion-duration-fast) var(--motion-ease-standard), border-color var(--motion-duration-fast) var(--motion-ease-standard), color var(--motion-duration-fast) var(--motion-ease-standard), box-shadow var(--motion-duration-fast) var(--motion-ease-standard); }
button:hover, a.button:hover { background: var(--btn-hover); border-color: var(--line-strong); }
button svg, a.button svg { width: 16px; height: 16px; flex: none; }
button.primary, a.button.primary { background: var(--primary-bg); border-color: transparent; color: var(--primary-fg); box-shadow: var(--primary-shadow); }
button.primary:hover, a.button.primary:hover { background: var(--primary-hover); border-color: transparent; }
button.danger { color: var(--danger); }
button.danger:hover { background: var(--danger-bg); border-color: var(--danger-line); }
button.quiet, a.button.quiet { background: transparent; border-color: transparent; box-shadow: none; color: var(--muted); }
button.quiet:hover, a.button.quiet:hover { background: var(--fill); border-color: transparent; color: var(--ink); }
button.link { min-height: 0; padding: 0; border: 0; border-radius: 4px; background: none; box-shadow: none; color: inherit; font-weight: inherit; text-decoration: underline; text-underline-offset: 2px; }
button.link:hover { background: none; }
form.inline { display: inline-flex; margin: 0; }
form.stack { display: flex; flex-wrap: wrap; gap: 8px; margin: 0; }
form.stack button { min-height: 38px; }
input[type=text], input[type=email] { flex: 1 1 200px; min-width: 0; height: 38px; padding: 0 12px; font: inherit; font-size: 15px; color: var(--ink); background: var(--input-bg); border: 1px solid var(--line); border-radius: 10px; box-shadow: var(--input-shadow); caret-color: var(--brand); transition: background-color var(--motion-duration-fast) var(--motion-ease-standard), border-color var(--motion-duration-fast) var(--motion-ease-standard), box-shadow var(--motion-duration-fast) var(--motion-ease-standard); }
input[type=text]:hover, input[type=email]:hover { border-color: var(--line-strong); }
input:focus-visible { outline: none; background: var(--input-bg-focus); border-color: var(--line-strong); box-shadow: 0 0 0 3px var(--focus-ring); }
input::placeholder { color: var(--subtle); }
footer.legal { display: flex; flex-wrap: wrap; justify-content: center; gap: 6px 18px; margin-top: 22px; font-size: 12.5px; color: var(--subtle); }
footer.legal a { text-decoration: none; border-radius: 4px; }
footer.legal a:hover { color: var(--ink); text-decoration: underline; }
body.auth { min-height: 100vh; min-height: 100dvh; display: flex; background: radial-gradient(680px 360px at 50% 0%, color-mix(in srgb, var(--brand) 9%, transparent), transparent 72%), radial-gradient(880px 480px at 50% 100%, color-mix(in srgb, var(--ink) 4%, transparent), transparent 70%), var(--canvas); }
body.auth main { width: 100%; max-width: 424px; margin: auto; padding: 48px 20px 32px; display: flex; flex-direction: column; align-items: center; }
body.auth.auth-wide main { max-width: 540px; }
.auth-card { width: 100%; padding: 36px 32px 28px; border: 1px solid var(--line); border-radius: 20px; background: var(--surface); box-shadow: var(--card-highlight), var(--card-shadow); text-align: center; }
.brand-tile { width: 52px; height: 52px; margin: 0 auto 20px; border-radius: 14px; display: grid; place-items: center; background: linear-gradient(180deg, var(--surface-subtle), var(--surface)); border: 1px solid var(--line); box-shadow: var(--control-shadow), 0 8px 20px -8px color-mix(in srgb, var(--brand) 26%, transparent); }
.brand-mark { display: block; width: 30px; height: 29px; color: var(--ink); }
.steps { display: flex; justify-content: center; gap: 6px; margin: 0 0 18px; }
.step { width: 28px; height: 3px; border-radius: 999px; background: var(--line); }
.step.done { background: color-mix(in srgb, var(--ink) 45%, transparent); }
.step.active { background: var(--brand); }
.eyebrow { display: inline-flex; align-items: center; gap: 6px; max-width: 100%; padding: 4px 10px; margin: 0 0 14px; border-radius: 999px; background: var(--surface-subtle); border: 1px solid var(--line); font-size: 12px; font-weight: 550; line-height: 16px; color: var(--muted); font-variant-numeric: tabular-nums; }
.eyebrow svg { width: 13px; height: 13px; flex: none; }
.eyebrow-dot { flex: none; width: 6px; height: 6px; border-radius: 999px; background: var(--brand); }
.eyebrow.neutral .eyebrow-dot { background: var(--subtle); }
.eyebrow.ok { color: var(--ok); background: var(--ok-bg); border-color: var(--ok-line); }
.eyebrow.ok .eyebrow-dot { background: var(--ok); }
.eyebrow.warn { color: var(--warn); background: var(--warn-bg); border-color: var(--warn-line); }
.eyebrow.warn .eyebrow-dot { background: var(--warn); }
.eyebrow.danger { color: var(--danger); background: var(--danger-bg); border-color: var(--danger-line); }
.eyebrow.danger .eyebrow-dot { background: var(--danger); }
.eyebrow.live .eyebrow-dot { background: var(--warn); animation: relay-pulse 2s var(--motion-ease-in-out) infinite; }
@keyframes relay-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.3; } }
.auth-card h1 { font-size: 23px; line-height: 1.22; font-weight: 680; letter-spacing: -0.025em; margin: 0 0 6px; color: var(--ink); overflow-wrap: anywhere; }
.auth-card h1 code { padding: 1px 7px; border-radius: 7px; background: var(--fill); border: 1px solid var(--line); font-size: 0.82em; font-weight: 600; letter-spacing: -0.01em; }
.auth-card .lede { margin: 0 0 22px; color: var(--muted); font-size: 14.5px; line-height: 1.5; overflow-wrap: anywhere; }
.auth-card .lede strong { color: var(--ink); font-weight: 600; }
.auth-card .lede a { color: var(--ink); font-weight: 550; text-decoration-color: var(--line-strong); }
.auth-card .lede a:hover { text-decoration-color: currentColor; }
.auth-card .lede code { padding: 1px 6px; border-radius: 6px; background: var(--fill); border: 1px solid var(--line); color: var(--ink); font-size: 0.86em; }
.recipient-chip { display: inline-flex; align-items: center; justify-content: center; gap: 8px; max-width: 100%; padding: 6px 12px; margin: -8px 0 22px; border-radius: 999px; background: var(--surface-subtle); border: 1px solid var(--line); font-size: 13.5px; font-weight: 550; color: var(--ink); overflow-wrap: anywhere; }
.recipient-chip svg { width: 15px; height: 15px; flex: none; color: var(--muted); }
.auth-card .notice { margin: 0 0 20px; padding: 11px 13px; font-size: 13.5px; line-height: 1.45; text-align: left; border-radius: 11px; }
.auth-card .invite-note { margin: 0 0 18px; padding: 11px 14px; border-radius: 11px; background: var(--surface-subtle); border: 1px solid var(--line); border-left: 2.5px solid var(--brand); font-size: 13.5px; line-height: 1.5; color: var(--ink-secondary); text-align: left; overflow-wrap: anywhere; }
.auth-card .meta-card { margin: 0 0 20px; padding: 12px 14px; border-radius: 12px; background: var(--surface-subtle); border: 1px solid var(--line); text-align: left; font-size: 13.5px; line-height: 1.45; display: flex; flex-direction: column; gap: 8px; }
.auth-card .meta-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; }
.auth-card .meta-label { color: var(--muted); font-size: 12.5px; flex: none; }
.auth-card .meta-value { color: var(--ink); font-weight: 600; text-align: right; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.auth-card .meta-card code { color: var(--ink); font-size: 13px; font-weight: 550; overflow-wrap: anywhere; }
.auth-card form { margin: 0; }
.auth-card form.fields { display: flex; flex-direction: column; gap: 12px; margin: 0; text-align: left; }
.auth-card label.field { display: flex; flex-direction: column; gap: 7px; font-size: 13px; font-weight: 550; color: var(--ink-secondary); }
.auth-card .field-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.auth-card .field-hint { font-size: 12px; font-weight: 450; color: var(--subtle); }
.auth-card label.field input { flex: none; width: 100%; height: 44px; padding: 0 13px; font-size: 16px; font-weight: 420; border-radius: 11px; color: var(--ink); background: var(--input-bg); border: 1px solid var(--line); box-shadow: var(--input-shadow); caret-color: var(--brand); }
.auth-card label.field input:hover { border-color: var(--line-strong); }
.auth-card label.field input:focus-visible { background: var(--input-bg-focus); border-color: var(--line-strong); outline: none; box-shadow: 0 0 0 3px var(--focus-ring); }
.auth-card label.field input::placeholder { color: var(--subtle); }
.auth-card label.field input.otp { height: 58px; padding: 0 16px; font: 600 28px/1 var(--mono); font-variant-numeric: tabular-nums; letter-spacing: 0.4em; text-indent: 0.4em; text-align: center; border-radius: 12px; }
.auth-card label.field input.otp::placeholder { color: var(--subtle); opacity: 0.55; }
.auth-card label.field input.otp:valid { border-color: var(--ok-line); box-shadow: 0 0 0 3px color-mix(in srgb, var(--ok) 12%, transparent); }
.auth-card .field-note { margin: -4px 0 0; font-size: 12.5px; font-weight: 450; line-height: 1.45; color: var(--muted); overflow-wrap: anywhere; }
.address { font-family: var(--mono); font-size: 0.94em; color: var(--ink-secondary); overflow-wrap: anywhere; }
.address .slot { color: var(--brand); font-weight: 600; }
.auth-card .wide { display: flex; width: 100%; height: 44px; align-items: center; justify-content: center; gap: 10px; padding: 0 16px; font-size: 14.5px; font-weight: 600; letter-spacing: -0.01em; line-height: 1; border-radius: 11px; background: var(--btn-bg); border: 1px solid var(--line); color: var(--ink); box-shadow: var(--control-shadow); transition: background-color var(--motion-duration-fast) var(--motion-ease-standard), border-color var(--motion-duration-fast) var(--motion-ease-standard), box-shadow var(--motion-duration-fast) var(--motion-ease-standard), transform var(--motion-duration-fast) var(--motion-ease-standard); }
.auth-card .wide:hover { background: var(--btn-hover); border-color: var(--line-strong); }
.auth-card .wide:active, button:active, a.button:active { transform: translateY(0.5px); }
.auth-card .primary.wide { background: var(--primary-bg); border-color: transparent; color: var(--primary-fg); box-shadow: var(--primary-shadow); }
.auth-card .primary.wide:hover { background: var(--primary-hover); border-color: transparent; }
.auth-card .quiet.wide { background: transparent; border-color: transparent; box-shadow: none; color: var(--muted); font-weight: 550; }
.auth-card .quiet.wide:hover { background: var(--fill); color: var(--ink); }
.auth-card .wide svg { width: 18px; height: 18px; flex: none; }
.auth-card .wide.github svg { fill: currentColor; }
.auth-card .actions { display: flex; flex-direction: column; gap: 10px; }
.auth-card .or { display: flex; align-items: center; gap: 12px; margin: 18px 0; color: var(--subtle); font-size: 12px; font-weight: 500; }
.auth-card .or::before, .auth-card .or::after { content: ""; flex: 1; border-top: 1px solid var(--line); }
.auth-card .providers { display: flex; flex-direction: column; gap: 10px; }
.auth-card .providers form { margin: 0; }
.auth-card .fine { margin: 14px 0 0; font-size: 13px; line-height: 1.45; color: var(--muted); overflow-wrap: anywhere; }
.auth-card .fine strong { color: var(--ink); font-weight: 600; }
.auth-card .fine a { color: var(--ink-secondary); text-decoration-color: var(--line-strong); }
.auth-card .card-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 4px 8px; margin: 20px 0 0; padding-top: 16px; border-top: 1px solid var(--line); font-size: 13px; color: var(--muted); overflow-wrap: anywhere; }
.auth-card .card-actions a, .auth-card .card-actions button.link { display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: 8px; border: 0; background: none; color: var(--muted); font: inherit; font-weight: 500; text-decoration: none; transition: color var(--motion-duration-fast) var(--motion-ease-standard), background-color var(--motion-duration-fast) var(--motion-ease-standard); }
.auth-card .card-actions a:hover, .auth-card .card-actions button.link:hover { color: var(--ink); background: var(--fill); }
.auth-card .card-actions svg { width: 14px; height: 14px; }
.auth-card .terms { margin: 22px 0 0; padding-top: 16px; border-top: 1px solid var(--line); font-size: 12.5px; color: var(--subtle); }
.auth-card .terms a { color: var(--muted); text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 2px; }
.auth-card .terms a:hover { color: var(--ink); }
.auth-card .request { margin: 0 0 4px; padding: 14px; border-radius: 14px; background: var(--surface-subtle); border: 1px solid var(--line); text-align: left; }
.auth-card .pair-code { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 14px 12px; border-radius: 11px; background: var(--surface); border: 1px solid var(--line); box-shadow: var(--control-shadow); }
.auth-card .pair-code-label { font-size: 11px; font-weight: 650; letter-spacing: 0.08em; text-transform: uppercase; color: var(--subtle); }
.auth-card .pair-code-value { max-width: 100%; font: 650 28px/1.15 var(--mono); letter-spacing: 0.1em; font-variant-numeric: tabular-nums; color: var(--ink); text-align: center; overflow-wrap: anywhere; }
.auth-card .approve-note { margin: 12px 2px 0; font-size: 13px; line-height: 1.5; color: var(--muted); overflow-wrap: anywhere; }
.auth-card .approve-note .code { padding: 1px 6px; border-radius: 6px; background: var(--fill); color: var(--ink); font-size: 12.5px; letter-spacing: 0.06em; }
.auth-card .card-section { margin: 22px 0 0; padding-top: 20px; border-top: 1px solid var(--line); text-align: left; }
.auth-card .card-section h2 { margin: 0 0 12px; font-size: 15px; line-height: 1.3; font-weight: 650; letter-spacing: -0.012em; color: var(--ink); overflow-wrap: anywhere; }
.auth-card .card-section .or { margin: 16px 0 12px; }
.auth-card .choices { list-style: none; margin: 0; padding: 0; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); overflow: hidden; }
.auth-card .choices > li { display: flex; align-items: center; gap: 12px; padding: 10px 10px 10px 14px; }
.auth-card .choices > li + li { border-top: 1px solid var(--line); }
.auth-card .choice-main { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; font-size: 14px; overflow-wrap: anywhere; }
.auth-card .deny { margin: 10px 0 0; }
.auth-card .list-panel { margin: 0 0 12px; border: 1px solid var(--line); border-radius: 14px; background: var(--surface-subtle); text-align: left; overflow: hidden; }
.auth-card .list-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 14px; border-bottom: 1px solid var(--line); background: var(--surface); font-size: 11.5px; font-weight: 650; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); }
.auth-card .list-head .count { padding: 1px 8px; border-radius: 999px; background: var(--fill); color: var(--ink-secondary); font-size: 12px; font-weight: 600; letter-spacing: 0; text-transform: none; font-variant-numeric: tabular-nums; }
.auth-card .repo-list { list-style: none; margin: 0; padding: 0; max-height: 176px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; background: linear-gradient(var(--surface-subtle) 30%, transparent) center top, linear-gradient(transparent, var(--surface-subtle) 70%) center bottom, radial-gradient(farthest-side at 50% 0, var(--scroll-shadow), transparent) center top, radial-gradient(farthest-side at 50% 100%, var(--scroll-shadow), transparent) center bottom; background-color: var(--surface-subtle); background-repeat: no-repeat; background-size: 100% 28px, 100% 28px, 100% 10px, 100% 10px; background-attachment: local, local, scroll, scroll; }
.auth-card .repo-list:focus-visible { outline-offset: -2px; }
.auth-card .repo-list li { display: flex; align-items: center; gap: 10px; min-width: 0; padding: 7px 14px; font-size: 13.5px; line-height: 1.35; }
.auth-card .repo-list li + li { border-top: 1px solid var(--line); }
.auth-card .repo-list svg { width: 15px; height: 15px; flex: none; color: var(--subtle); }
.auth-card .repo-name { min-width: 0; overflow-wrap: anywhere; }
.auth-card .repo-owner { color: var(--muted); }
.auth-card .repo-repo { color: var(--ink); font-weight: 600; }
.auth-card .perm-list { list-style: none; margin: 0; padding: 0; }
.auth-card .perm-list li { display: flex; align-items: center; gap: 12px; padding: 8px 14px; }
.auth-card .perm-list li + li { border-top: 1px solid var(--line); }
.auth-card .perm-icon { flex: none; width: 26px; height: 26px; display: grid; place-items: center; border-radius: 8px; background: var(--surface); border: 1px solid var(--line); box-shadow: var(--control-shadow); color: var(--ink-secondary); }
.auth-card .perm-icon svg { width: 15px; height: 15px; }
.auth-card .perm-icon.read { color: var(--ok); }
.auth-card .perm-icon.write { color: var(--brand); }
.auth-card .perm-icon.off { color: var(--subtle); }
.auth-card .perm-text { display: flex; flex-direction: column; gap: 1px; min-width: 0; font-size: 13px; line-height: 1.4; color: var(--muted); }
.auth-card .perm-text strong { color: var(--ink); font-size: 13.5px; font-weight: 600; }
.auth-card .list-panel + form { margin-top: 14px; }
body.auth.auth-wide main { padding: 24px 20px; }
.auth-wide .auth-card { padding: 26px 28px 22px; }
.auth-wide .brand-tile { margin-bottom: 14px; }
.auth-wide .eyebrow { margin-bottom: 10px; }
.auth-wide .auth-card .lede { margin-bottom: 16px; }
.auth-wide .auth-card .card-actions { margin-top: 14px; padding-top: 12px; }
body.auth.auth-wide footer.legal { margin-top: 14px; }
body.app { min-height: 100vh; min-height: 100dvh; background: radial-gradient(1100px 420px at 50% -180px, color-mix(in srgb, var(--brand) 8%, transparent), transparent 72%), var(--canvas); background-repeat: no-repeat; }
body.app main { max-width: 720px; margin: 0 auto; padding: 0 20px 40px; }
.topbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 68px; padding: 14px 0; }
.brand-link { display: inline-flex; align-items: center; gap: 10px; padding: 2px 4px 2px 0; border-radius: 10px; color: var(--ink); font-size: 15.5px; font-weight: 680; letter-spacing: -0.02em; text-decoration: none; }
.brand-link .brand-mark { width: 24px; height: 23px; }
.topbar-actions { display: flex; align-items: center; gap: 6px; min-width: 0; }
.identity { display: inline-block; min-width: 0; max-width: 260px; padding: 0 11px; border-radius: 999px; background: var(--surface); border: 1px solid var(--line); box-shadow: var(--control-shadow); font-size: 12.5px; font-weight: 550; line-height: 28px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.page-head { padding: 26px 0 22px; }
.page-head h1 { margin: 0; font-size: 30px; line-height: 1.15; font-weight: 720; letter-spacing: -0.03em; overflow-wrap: anywhere; }
.page-head p { margin: 6px 0 0; color: var(--muted); font-size: 15px; }
.panel { margin: 0 0 16px; background: var(--surface); border: 1px solid var(--line); border-radius: 16px; box-shadow: var(--card-highlight), var(--panel-shadow); overflow: hidden; }
.panel-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 20px; }
.panel-head h2 { margin: 0; font-size: 15px; line-height: 1.3; font-weight: 650; letter-spacing: -0.012em; }
.panel-sub { margin: 3px 0 0; font-size: 13.5px; line-height: 1.45; color: var(--muted); overflow-wrap: anywhere; }
.panel-body { padding: 0 20px 20px; }
.panel-foot { padding: 14px 20px; border-top: 1px solid var(--line); background: var(--surface-subtle); }
ul.rows { list-style: none; margin: 0; padding: 0; }
.panel ul.rows { border-top: 1px solid var(--line); }
ul.rows > li { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; padding: 14px 20px; }
ul.rows > li + li { border-top: 1px solid var(--line); }
.row-main { flex: 1 1 220px; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.row-title { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; font-size: 14.5px; font-weight: 600; line-height: 1.35; overflow-wrap: anywhere; }
.row-title strong { font-weight: inherit; }
.row-title .muted { font-weight: 450; }
.row-sub { font-size: 13px; line-height: 1.4; color: var(--muted); overflow-wrap: anywhere; }
.row-sub a { color: var(--muted); text-decoration: none; border-radius: 4px; }
.row-sub a:hover { color: var(--ink); text-decoration: underline; }
.row-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; margin-left: auto; }
.row-actions form { display: inline-flex; margin: 0; }
.row-link { color: var(--ink); text-decoration: none; border-radius: 4px; }
.row-link:hover { text-decoration: underline; text-decoration-color: var(--line-strong); }
.status { display: inline-flex; align-items: center; gap: 6px; height: 20px; padding: 0 8px; border-radius: 999px; background: var(--fill); color: var(--muted); font-size: 11.5px; font-weight: 600; line-height: 1; white-space: nowrap; }
.status::before { content: ""; flex: none; width: 6px; height: 6px; border-radius: 999px; background: currentColor; opacity: 0.75; }
.status.online { color: var(--ok); background: var(--ok-bg); }
.status.online::before { opacity: 1; box-shadow: 0 0 0 2.5px color-mix(in srgb, var(--ok) 22%, transparent); }
.status.idle::before { background: transparent; box-shadow: inset 0 0 0 1.5px currentColor; }
.code-panel { border-color: color-mix(in srgb, var(--brand) 30%, var(--line)); box-shadow: var(--card-highlight), var(--panel-shadow), 0 0 0 4px color-mix(in srgb, var(--brand) 7%, transparent); }
.code-panel p.code { margin: 0; font-size: 34px; line-height: 1.15; font-weight: 650; letter-spacing: 0.08em; color: var(--ink); -webkit-user-select: all; user-select: all; }
.code-panel .hint { margin: 14px 0 8px; font-size: 13.5px; color: var(--muted); }
.command { display: flex; align-items: center; gap: 10px; padding: 11px 14px; border-radius: 11px; background: var(--surface-subtle); border: 1px solid var(--line); font: 500 13.5px/1.4 var(--mono); overflow-x: auto; }
.command .prompt { color: var(--subtle); -webkit-user-select: none; user-select: none; }
.command code { font-size: inherit; color: var(--ink); white-space: nowrap; -webkit-user-select: all; user-select: all; }
.callout { display: flex; align-items: flex-start; gap: 10px; margin: 14px 0 0; padding: 11px 13px; border-radius: 11px; font-size: 13.5px; line-height: 1.45; }
.callout p { margin: 0; }
.callout svg { width: 16px; height: 16px; flex: none; margin-top: 1px; }
.callout.warn { background: var(--warn-bg); border: 1px solid var(--warn-line); color: var(--ink-secondary); }
.callout.warn svg { color: var(--warn); }
.nav-row { display: flex; align-items: center; gap: 14px; padding: 16px 20px; color: inherit; text-decoration: none; transition: background-color var(--motion-duration-fast) var(--motion-ease-standard); }
.nav-row:hover { background: var(--surface-subtle); }
.nav-row:focus-visible { outline-offset: -2px; border-radius: 16px; }
.nav-row .row-main { flex: 1 1 auto; }
.nav-row .row-title { font-size: 15px; font-weight: 650; }
.tile-icon { flex: none; width: 34px; height: 34px; display: grid; place-items: center; border-radius: 10px; background: var(--surface-subtle); border: 1px solid var(--line); color: var(--ink-secondary); }
.tile-icon svg { width: 17px; height: 17px; }
.chevron { flex: none; width: 16px; height: 16px; color: var(--subtle); }
.chevron svg { display: block; width: 16px; height: 16px; }
details.more > summary { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 20px; cursor: pointer; list-style: none; font-size: 15px; font-weight: 650; letter-spacing: -0.012em; transition: background-color var(--motion-duration-fast) var(--motion-ease-standard); }
details.more > summary::-webkit-details-marker { display: none; }
details.more > summary::after { content: ""; flex: none; width: 7px; height: 7px; margin-right: 4px; border-right: 1.5px solid var(--subtle); border-bottom: 1.5px solid var(--subtle); transform: rotate(-45deg); transition: transform var(--motion-duration-base) var(--motion-ease-standard); }
details.more[open] > summary::after { transform: rotate(45deg); }
details.more > summary:hover { background: var(--surface-subtle); }
details.more > summary:focus-visible { outline-offset: -2px; border-radius: 16px; }
details.more .panel-sub { margin: 0; padding: 0 20px 14px; }
.empty { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 36px 24px 40px; border-top: 1px solid var(--line); text-align: center; }
.empty .tile-icon { margin-bottom: 10px; }
.empty strong { font-size: 15px; font-weight: 650; }
.empty p { margin: 0; max-width: 340px; font-size: 13.5px; color: var(--muted); }
body.app footer.legal { margin-top: 32px; padding-top: 20px; border-top: 1px solid var(--line); }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition: none !important; } .eyebrow.live .eyebrow-dot { animation: none; } button:active, a.button:active, .auth-card .wide:active { transform: none; } }
@media (max-width: 560px) { body.app main { padding: 0 14px 32px; } .page-head { padding: 18px 0 18px; } .page-head h1 { font-size: 26px; } .panel-head, ul.rows > li, .nav-row, details.more > summary { padding-left: 16px; padding-right: 16px; } .panel-body { padding: 0 16px 16px; } .panel-foot { padding: 12px 16px; } details.more .panel-sub { padding: 0 16px 14px; } .row-actions { margin-left: 0; justify-content: flex-start; } .identity { max-width: 150px; } .code-panel p.code { font-size: 28px; } input[type=text], input[type=email] { font-size: 16px; } }
@media (max-width: 440px) { .auth-card { padding: 28px 20px 24px; border-radius: 18px; } body.auth main { padding: 32px 14px 24px; } body.auth.auth-wide main { padding: 24px 14px; } .auth-wide .auth-card { padding: 24px 18px 20px; } }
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

/**
 * `auth` is the centered 424 px card, `auth-wide` the same card at 540 px for
 * lists, and `app` (also `default`) the 720 px workspace shell with a top bar.
 */
export type PageLayout = "default" | "app" | "auth" | "auth-wide";

export type PageReferrerPolicy =
  | "strict-origin-when-cross-origin"
  | "same-origin"
  | "no-referrer";

export interface PageOptions {
  /** Must match the route's Referrer-Policy header. */
  referrerPolicy?: PageReferrerPolicy;
  refreshSeconds?: number;
  noindex?: boolean;
}

const BODY_CLASS: Readonly<Record<PageLayout, string>> = {
  default: "app",
  app: "app",
  auth: "auth",
  "auth-wide": "auth auth-wide",
};

export function page(
  title: string,
  body: string,
  layout: PageLayout = "default",
  options: PageOptions = {},
): string {
  const refresh =
    options.refreshSeconds === undefined
      ? ""
      : `\n<meta http-equiv="refresh" content="${options.refreshSeconds}">`;

  const robots = options.noindex
    ? '\n<meta name="robots" content="noindex">'
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="referrer" content="${options.referrerPolicy ?? "strict-origin-when-cross-origin"}">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#f5f5f7" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0b0c0f" media="(prefers-color-scheme: dark)">${refresh}${robots}
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body class="${BODY_CLASS[layout]}"><main>${body}${legalFooter()}</main></body>
</html>`;
}

export function htmlPageResponse(
  html: string,
  status = 200,
  headers: Readonly<Record<string, string>> = {},
): Response {
  return new Response(html, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", ...headers },
  });
}

function hidden(name: string, value: string): string {
  return `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`;
}

export function hiddenField(name: string, value: string): string {
  return hidden(name, value);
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

function icon(paths: string, strokeWidth = 1.4): string {
  return `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;
}

export const MAIL_MARK = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><rect x="1.75" y="3.25" width="12.5" height="9.5" rx="2"/><path d="m2.5 4.25 5.5 4 5.5-4"/></svg>`;

export const ALERT_MARK = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="6.25"/><path d="M8 5.1v3.3"/><circle cx="8" cy="10.9" r="0.6" fill="currentColor" stroke="none"/></svg>`;

export const CHECK_MARK = icon('<path d="m3.5 8.4 2.9 2.85L12.5 5"/>', 1.7);

export const CLOCK_MARK = icon(
  '<circle cx="8" cy="8" r="6.25"/><path d="M8 4.75V8l2.25 1.5"/>',
);

export const REFRESH_MARK = icon(
  '<path d="M13.25 8a5.25 5.25 0 1 1-1.54-3.71"/><path d="M13.25 2.5v2.75H10.5"/>',
  1.5,
);

export const LOCK_MARK = icon(
  '<rect x="3.25" y="7" width="9.5" height="7" rx="1.75"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>',
);

export const REPO_MARK = icon(
  '<path d="M3.25 12.75V3.5c0-.69.56-1.25 1.25-1.25h8.25v10H4.5c-.69 0-1.25.56-1.25 1.25Zm0 0c0 .69.56 1.25 1.25 1.25h8.25"/><path d="M6.25 5.25h3.5"/>',
  1.3,
);

export const EYE_MARK = icon(
  '<path d="M1.75 8S4 3.75 8 3.75 14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8Z"/><circle cx="8" cy="8" r="1.75"/>',
);

export const BRANCH_MARK = icon(
  '<circle cx="4.5" cy="3.75" r="1.5"/><circle cx="4.5" cy="12.25" r="1.5"/><circle cx="11.5" cy="8" r="1.5"/><path d="M4.5 5.25v5.5M4.5 5.25c0 1.6 1.4 2.75 3 2.75H10"/>',
);

export const BLOCK_MARK = icon(
  '<circle cx="8" cy="8" r="6.25"/><path d="m3.6 3.6 8.8 8.8"/>',
);

export const LINK_MARK = icon(
  '<path d="M6.75 9.25a2.75 2.75 0 0 0 3.9 0l2.1-2.1a2.75 2.75 0 0 0-3.9-3.9l-.6.6"/><path d="M9.25 6.75a2.75 2.75 0 0 0-3.9 0l-2.1 2.1a2.75 2.75 0 0 0 3.9 3.9l.6-.6"/>',
);

export const CHEVRON_MARK = icon('<path d="m6 3.75 4.25 4.25L6 12.25"/>', 1.6);

export const ARROW_LEFT_MARK = icon(
  '<path d="M12.75 8H3.5M7.5 4 3.5 8l4 4"/>',
  1.6,
);

export function brandTile(): string {
  return `<div class="brand-tile">${OMNYO_MARK}</div>`;
}

export type EyebrowTone =
  | "brand"
  | "neutral"
  | "ok"
  | "warn"
  | "danger"
  | "live";

/** A status pill above a card heading. A mark replaces the coloured dot. */
export function eyebrow(
  label: string,
  tone: EyebrowTone = "brand",
  mark?: string,
): string {
  const className = tone === "brand" ? "eyebrow" : `eyebrow ${tone}`;

  return `<div class="${className}">${mark ?? '<span class="eyebrow-dot"></span>'}<span>${escapeHtml(label)}</span></div>`;
}

function stepBar(current: number, total: number): string {
  const pills = Array.from({ length: total }, (_, index) => {
    const step = index + 1;

    const state = step < current ? " done" : step === current ? " active" : "";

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

function signOutLinkForm(nextPath: string | undefined, label: string): string {
  const nextInput = nextPath === undefined ? "" : hidden("next", nextPath);

  return `<form class="inline" method="post" action="/sign-out">${nextInput}<button class="link" type="submit">${escapeHtml(label)}</button></form>`;
}

const DASHBOARD_ACTION = `<a class="button wide primary" href="/dashboard">Go to dashboard</a>`;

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

function signedInAs(githubLogin: string | null): string {
  return githubLogin === null
    ? "Signed in"
    : `Signed in as @${escapeHtml(githubLogin)}`;
}

/** The workspace top bar: Omnyo mark on the left, `actions` on the right. */
export function appTopbar(actions: string): string {
  return `<header class="topbar"><a class="brand-link" href="/dashboard" aria-label="Omnyo account">${OMNYO_MARK}<span>Omnyo</span></a><nav class="topbar-actions" aria-label="Account">${actions}</nav></header>`;
}

function accountTopbar(githubLogin: string | null): string {
  return appTopbar(
    `<span class="identity">${signedInAs(githubLogin)}</span><form class="inline" method="post" action="/sign-out"><button class="quiet" type="submit">Sign out</button></form>`,
  );
}

function pageHead(title: string, lede: string): string {
  return `<div class="page-head"><h1>${title}</h1><p>${lede}</p></div>`;
}

/** `title`, `sub` and `meta` are trusted HTML; escape any input before passing it. */
function panel(
  title: string,
  content: string,
  options: {
    sub?: string;
    meta?: string;
    className?: string;
    role?: "status";
  } = {},
): string {
  const className =
    options.className === undefined ? "panel" : `panel ${options.className}`;

  const role = options.role === undefined ? "" : ` role="${options.role}"`;

  const sub =
    options.sub === undefined ? "" : `<p class="panel-sub">${options.sub}</p>`;

  return `<section class="${className}"${role}><div class="panel-head"><div><h2>${title}</h2>${sub}</div>${options.meta ?? ""}</div>${content}</section>`;
}

function rows(items: string[]): string {
  return `<ul class="rows">${items.join("")}</ul>`;
}

function addressPreview(template: string): string {
  const at = template.indexOf("{label}");

  if (at === -1) return `<span class="address">${escapeHtml(template)}</span>`;

  return `<span class="address">${escapeHtml(template.slice(0, at))}<span class="slot">name</span>${escapeHtml(template.slice(at + "{label}".length))}</span>`;
}

function statusPill(label: "Online" | "Offline" | "Not connected"): string {
  const tone =
    label === "Online" ? "online" : label === "Offline" ? "offline" : "idle";

  return `<span class="status ${tone}">${label}</span>`;
}

function serverStatus(
  srv: ServerSummary,
): "Online" | "Offline" | "Not connected" {
  if (!srv.connected) return "Not connected";

  return srv.online ? "Online" : "Offline";
}

function postButton(action: string, label: string, className = ""): string {
  const classAttr = className === "" ? "" : ` class="${className}"`;

  return `<form class="inline" method="post" action="${action}"><button${classAttr} type="submit">${label}</button></form>`;
}

function serverRow(srv: ServerSummary): string {
  const id = escapeHtml(encodeURIComponent(srv.id));

  const actions = [
    postButton(`/dashboard/servers/${id}/code`, "Get connect code"),
  ];

  if (srv.connected) {
    actions.push(
      postButton(`/dashboard/servers/${id}/disconnect`, "Disconnect"),
    );
  } else if (!srv.isPrimary) {
    actions.push(
      postButton(`/dashboard/servers/${id}/remove`, "Remove", "danger"),
    );
  }

  const main = srv.isPrimary ? '<span class="badge">Main</span>' : "";

  return `<li><div class="row-main"><span class="row-title"><strong>${escapeHtml(srv.subdomain)}</strong>${main}${statusPill(serverStatus(srv))}</span><span class="row-sub"><a href="${escapeHtml(srv.serverUrl)}">${escapeHtml(srv.serverUrl)}</a></span></div><div class="row-actions">${actions.join("")}</div></li>`;
}

function machineRow(item: MachineSummary): string {
  const id = escapeHtml(encodeURIComponent(item.id));
  const name = item.name ?? "Unnamed device";

  return `<li><div class="row-main"><span class="row-title"><strong>${escapeHtml(name)}</strong>${statusPill(item.online ? "Online" : "Offline")}</span></div><div class="row-actions">${postButton(`/dashboard/machines/${id}/revoke`, "Revoke", "danger")}</div></li>`;
}

function issuedCodePanel(issued: IssuedCode): string {
  const minutes = Math.max(1, Math.round(issued.expiresInMs / 60_000));
  const span = minutes === 1 ? "1 minute" : `${minutes} minutes`;
  const code = escapeHtml(issued.code);

  const replaces = issued.replacesConnectedServer
    ? "Use it only on your own computer. It takes over this connected server's address and the devices paired with it."
    : issued.takesOverDevices > 0
      ? `Use it only on your own computer. It takes over this server's address and the ${issued.takesOverDevices === 1 ? "1 device" : `${issued.takesOverDevices} devices`} paired with it. Revoke any device you don't recognize first.`
      : null;

  const warning =
    replaces === null
      ? ""
      : `<div class="callout warn">${ALERT_MARK}<p>${replaces}</p></div>`;

  return panel(
    "Connect code",
    `<div class="panel-body"><p class="code">${code}</p><p class="hint">Run this on that computer within ${span}:</p><div class="command"><span class="prompt" aria-hidden="true">$</span><code>omnyo connect --code ${code}</code></div>${warning}</div>`,
    {
      className: "code-panel",
      role: "status",
      meta: `<span class="badge">${CLOCK_MARK}Expires in ${minutes} min</span>`,
    },
  );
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
      : `<strong>${escapeHtml(srv.name)}</strong><span class="muted">${escapeHtml(srv.subdomain)}</span>`;

  const url = escapeHtml(srv.serverUrl);

  return `<li><div class="row-main"><span class="row-title">${title}${statusPill(srv.online ? "Online" : "Offline")}</span><span class="row-sub"><a href="${url}">${url}</a></span></div><div class="row-actions"><a class="button primary" href="${url}">Open</a></div></li>`;
}

function signInMethodRow(
  label: string,
  detail: string | null,
  provider: "github" | "google" | null,
): string {
  const state =
    detail !== null
      ? `<span class="badge">${CHECK_MARK}Connected</span>`
      : provider === null
        ? '<span class="muted">Not connected</span>'
        : `<form class="inline" method="post" action="/dashboard/sign-in-methods/link">${hidden("provider", provider)}<button type="submit">Connect</button></form>`;

  const sub =
    detail === null ? "" : `<span class="row-sub">${escapeHtml(detail)}</span>`;

  return `<li><div class="row-main"><span class="row-title"><strong>${escapeHtml(label)}</strong></span>${sub}</div><div class="row-actions">${state}</div></li>`;
}

function signInMethodsSection(
  methods: SignInMethods,
  githubLogin: string | null,
  googleEnabled: boolean,
): string {
  const items = [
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

  return `<details class="more panel"><summary>Connected sign-in methods</summary>
<p class="panel-sub">Each connected method signs you in to this same account. To use a different account, sign out first.</p>
${rows(items)}</details>`;
}

const WORKFLOW_LINKS_PANEL = `<section class="panel"><a class="nav-row" href="/dashboard/workflows"><span class="tile-icon">${LINK_MARK}</span><span class="row-main"><span class="row-title">Existing workflow links</span><span class="row-sub">Review the workflow links you've shared and revoke any you no longer need.</span></span><span class="chevron">${CHEVRON_MARK}</span></a></section>`;

function claimPanel(state: AccountState): string {
  return panel(
    "Pick your address",
    `<div class="panel-body"><form class="stack" method="post" action="/dashboard/claim-handle"><input type="text" name="handle" required autocomplete="off" autocapitalize="none" spellcheck="false" aria-label="Address name" value="${escapeHtml(state.suggestedHandle ?? "")}"><button class="primary" type="submit">Claim</button></form></div>`,
    {
      sub: `Your Omnyo will live at ${addressPreview(state.serverUrlTemplate)}.`,
    },
  );
}

function serversPanel(state: AccountState, handle: string): string {
  const addForm =
    state.servers.length < state.maxServers
      ? `<div class="panel-foot"><form class="stack" method="post" action="/dashboard/servers"><input type="text" name="label" required autocomplete="off" autocapitalize="none" spellcheck="false" aria-label="New server name" placeholder="${escapeHtml(`${handle}-laptop`)}"><button type="submit">Add server</button></form></div>`
      : "";

  return panel("Servers", `${rows(state.servers.map(serverRow))}${addForm}`, {
    meta: `<span class="badge">${state.servers.length} of ${state.maxServers}</span>`,
  });
}

function mobileSessionRow(item: MobileSessionSummary): string {
  const id = escapeHtml(encodeURIComponent(item.id));
  const name = item.deviceName ?? "Omnyo mobile app";
  const lastUsed = new Date(item.lastUsedAt).toISOString().slice(0, 10);

  return `<li><div class="row-main"><span class="row-title"><strong>${escapeHtml(name)}</strong><span class="badge">${CLOCK_MARK}Active ${lastUsed}</span></span></div><div class="row-actions">${postButton(`/dashboard/mobile-sessions/${id}/revoke`, "Revoke", "danger")}</div></li>`;
}

function mobileSessionsPanel(
  sessions: readonly MobileSessionSummary[],
): string {
  return panel("Signed-in mobile apps", rows(sessions.map(mobileSessionRow)), {
    meta: `<span class="badge">${sessions.length}</span>`,
    sub: "Phones signed in with owner access to updates, plugins, machines, and settings.",
  });
}

function devicesPanel(machines: readonly MachineSummary[]): string {
  return panel("Devices", rows(machines.map(machineRow)), {
    meta: `<span class="badge">${machines.length}</span>`,
  });
}

export function dashboardPage(
  state: AccountState,
  extras: DashboardExtras,
): string {
  const parts = [
    accountTopbar(state.githubLogin),
    pageHead(
      "Your Omnyo",
      "Servers, devices and sign-in methods for this account.",
    ),
    notice(extras.message),
  ];

  if (extras.issued !== null) parts.push(issuedCodePanel(extras.issued));

  const memberServers = state.memberServers ?? [];

  if (memberServers.length > 0) {
    parts.push(
      panel("Team servers", rows(memberServers.map(memberServerRow)), {
        meta: `<span class="badge">${memberServers.length}</span>`,
      }),
    );
  }

  if (state.handle === null) {
    if (memberServers.length === 0) parts.push(claimPanel(state));
    else if (state.machines.length > 0)
      parts.push(devicesPanel(state.machines));
  } else {
    parts.push(serversPanel(state, state.handle));

    if (state.machines.length > 0) parts.push(devicesPanel(state.machines));
  }

  if ((state.mobileSessions ?? []).length > 0) {
    parts.push(mobileSessionsPanel(state.mobileSessions ?? []));
  }

  parts.push(WORKFLOW_LINKS_PANEL);

  if (state.signInMethods !== undefined) {
    parts.push(
      signInMethodsSection(
        state.signInMethods,
        state.githubLogin,
        extras.googleEnabled === true,
      ),
    );
  }

  return page("Your Omnyo", parts.join("\n"), "app");
}

function requestCard(request: LinkRequestSummary): string {
  const code = escapeHtml(request.userCode);

  return `<div class="request"><div class="pair-code"><span class="pair-code-label">Pairing code</span><span class="pair-code-value">${code}</span></div>
<p class="approve-note">Only approve if your own computer shows <span class="code">${code}</span>, because it gets an address in your account.</p></div>`;
}

function requestLede(request: LinkRequestSummary): string {
  const from =
    request.location === null ? "" : ` from ${escapeHtml(request.location)}`;

  return `<p class="lede"><strong>${escapeHtml(request.clientName)}</strong> wants to connect${from}.</p>`;
}

function denyForm(code: string): string {
  return `<form class="deny" method="post" action="/link/deny">${hidden("code", code)}<button class="wide quiet" type="submit">Deny</button></form>`;
}

function freeServerChoice(code: string, srv: ServerSummary): string {
  const fields = [
    hidden("code", code),
    hidden("kind", "existing"),
    hidden("serverId", srv.id),
  ];

  return `<li><span class="choice-main"><strong>${escapeHtml(srv.subdomain)}</strong><span class="status idle">Free</span></span><form method="post" action="/link/approve">${fields.join("")}<button type="submit">Use this server</button></form></li>`;
}

const RECONNECT_HINT =
  '<p class="fine">Reconnect a server you used before from your <a href="/dashboard">dashboard</a>.</p>';

const LINK_STATE_EYEBROW: Readonly<
  Record<"invalid" | "expired" | "used" | "denied", [string, EyebrowTone]>
> = {
  invalid: ["Invalid code", "danger"],
  expired: ["Code expired", "warn"],
  used: ["Already used", "neutral"],
  denied: ["Request denied", "neutral"],
};

export function linkPage(
  view: LinkRequestView,
  githubLogin: string | null,
  message: string | null,
): string {
  const account = `<div class="card-actions"><span>${signedInAs(githubLogin)}</span>${signOutLinkForm(undefined, "Sign out")}</div>`;
  const status = notice(message);

  const card = (body: string) =>
    `<div class="auth-card">${brandTile()}${body}${account}</div>`;

  switch (view.state) {
    case "invalid":
    case "expired":
    case "used":
    case "denied": {
      const [label, tone] = LINK_STATE_EYEBROW[view.state];

      return page(
        "Connect your Omnyo",
        card(
          `${eyebrow(label, tone)}<h1>Connect your Omnyo</h1>
<p class="lede">${escapeHtml(MESSAGES[view.state] ?? "")}</p>
${status}${DASHBOARD_ACTION}`,
        ),
        "auth",
      );
    }

    case "approved": {
      const url = escapeHtml(view.serverUrl);

      return page(
        "Connect your Omnyo",
        card(
          `${eyebrow("Connected", "ok", CHECK_MARK)}<h1>Your Omnyo is connected</h1>
<p class="lede">Connected. Your Omnyo is at <a href="${url}">${url}</a>.</p>
${status}<div class="actions"><a class="button wide primary" href="${url}">Open your Omnyo</a><a class="button wide" href="/dashboard">Go to dashboard</a></div>`,
        ),
        "auth",
      );
    }

    case "claim-handle": {
      const code = view.request.userCode;

      return page(
        "Connect your Omnyo",
        card(
          `${eyebrow("Device request")}<h1>Connect your Omnyo</h1>
${requestLede(view.request)}
${status}${requestCard(view.request)}
<section class="card-section"><h2>First, pick your address</h2>
<form class="fields" method="post" action="/link/claim-handle">${hidden("code", code)}<label class="field">Address name<input type="text" name="handle" required autocomplete="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(view.suggestedHandle)}"></label><p class="field-note">Your Omnyo will live at ${addressPreview(view.serverUrlTemplate)}.</p><button class="primary wide" type="submit">Claim</button></form></section>
${denyForm(code)}`,
        ),
        "auth-wide",
      );
    }

    case "choose-server": {
      const code = view.request.userCode;

      const canCreate =
        view.servers.length + view.usedServers < view.maxServers;

      const create = canCreate
        ? `<form class="fields" method="post" action="/link/approve">${hidden("code", code)}${hidden("kind", "new")}<label class="field">New server name<input type="text" name="label" required autocomplete="off" autocapitalize="none" spellcheck="false" value="${escapeHtml(view.suggestedLabel)}"></label><button class="primary wide" type="submit">Create and connect</button></form>`
        : "";

      const existing =
        view.servers.length === 0
          ? ""
          : `${canCreate ? '<div class="or">or use a free server</div>' : ""}<ul class="choices">${view.servers.map((srv) => freeServerChoice(code, srv)).join("")}</ul>`;

      return page(
        "Connect your Omnyo",
        card(
          `${eyebrow("Device request")}<h1>Connect your Omnyo</h1>
${requestLede(view.request)}
${status}${requestCard(view.request)}
<section class="card-section"><h2>Where should this Omnyo live?</h2>
${create}${existing}${view.usedServers > 0 ? RECONNECT_HINT : ""}</section>
${denyForm(code)}`,
        ),
        "auth-wide",
      );
    }
  }
}

const ERROR_COPY: Readonly<Record<number, { title: string; text: string }>> = {
  400: { title: "Invalid request", text: "This request isn't valid." },
  403: { title: "Request blocked", text: "This request was blocked." },
  404: {
    title: "Page not found",
    text: "This page doesn't exist or has moved.",
  },
  429: {
    title: "Too many attempts",
    text: "Too many attempts. Wait a minute and try again.",
  },
  503: {
    title: "Temporarily unavailable",
    text: "Something went wrong. Try again.",
  },
};

const FALLBACK_ERROR = {
  title: "Something went wrong",
  text: "Something went wrong. Try again.",
};

export function errorPage(status: number): string {
  const copy = ERROR_COPY[status] ?? FALLBACK_ERROR;

  return page(
    `${copy.title} — Omnyo`,
    `<div class="auth-card">${brandTile()}${eyebrow(`Error ${status}`, status === 429 ? "warn" : "danger")}<h1>${escapeHtml(copy.title)}</h1>
<p class="lede">${escapeHtml(copy.text)}</p>
${DASHBOARD_ACTION}</div>`,
    "auth",
  );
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
${eyebrow("Team invitation")}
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
<div class="card-actions"><span>${signedInAs(input.githubLogin)}</span>${signOutLinkForm(joinPath(input.code), "Switch account")}</div></div>`,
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

const INVITE_EYEBROW: Readonly<
  Record<"invalid" | "expired" | "used" | "revoked", [string, EyebrowTone]>
> = {
  invalid: ["Invalid invite", "danger"],
  expired: ["Invite expired", "warn"],
  used: ["Invite used", "neutral"],
  revoked: ["Invite revoked", "danger"],
};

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
  const back = `<div class="card-actions"><a href="/dashboard">Back to dashboard</a></div>`;

  if (
    (input.reason === "already-owner" || input.reason === "already-member") &&
    input.serverUrl !== undefined
  ) {
    const url = escapeHtml(input.serverUrl);
    const owner = input.reason === "already-owner";

    return page(
      owner ? "You already own this server" : "You're already in this team",
      `<div class="auth-card">${brandTile()}${eyebrow(owner ? "Your server" : "Already a member", "ok", CHECK_MARK)}<h1>${owner ? "You already own this team server" : "You're already in this team"}</h1>
<p class="lede">Open your ${owner ? "server" : "team"} directly at <a href="${url}">${url}</a>.</p>
<a class="button wide primary" href="${url}">${owner ? "Open your server" : "Open team"}</a>
${back}</div>`,
      "auth",
    );
  }

  const reason =
    input.reason === "already-owner" || input.reason === "already-member"
      ? "invalid"
      : input.reason;

  const key =
    reason === "expired"
      ? "expired-invite"
      : reason === "used"
        ? "invite-used"
        : reason === "revoked"
          ? "revoked-invite"
          : "invalid-invite";

  const [label, tone] = INVITE_EYEBROW[reason];

  return page(
    "Invite unavailable",
    `<div class="auth-card">${brandTile()}${eyebrow(label, tone)}<h1>Invite unavailable</h1>
<p class="lede">${escapeHtml(MESSAGES[key] ?? "This invite link isn't valid.")} Ask the team owner for a new invitation.</p>
<a class="button wide primary" href="/dashboard">Go to Omnyo dashboard</a></div>`,
    "auth",
  );
}

export interface WorkflowLinkSummary {
  id: string;
  title: string;
  expiresAt: number;
}

function workflowLinkRow(share: WorkflowLinkSummary): string {
  const id = escapeHtml(encodeURIComponent(share.id));
  const expires = new Date(share.expiresAt).toISOString().slice(0, 10);

  return `<li><div class="row-main"><a class="row-title row-link" href="${LEGAL_SITE_ORIGIN}/w/${id}">${escapeHtml(share.title)}</a><span class="row-sub"><span class="badge">${CLOCK_MARK}Expires ${expires}</span></span></div><div class="row-actions">${postButton(`/dashboard/workflows/${id}/revoke`, "Revoke link", "danger")}</div></li>`;
}

export function mobileSignInApprovePage(input: {
  displayName: string;
  githubLogin: string | null;
  email: string;
  codeChallenge: string;
  state: string;
  nextPath: string;
}): string {
  const accountLabel =
    input.githubLogin !== null
      ? `@${input.githubLogin}`
      : input.email || input.displayName;

  return page(
    "Sign in to Omnyo app",
    `<div class="auth-card">${brandTile()}${eyebrow("Omnyo mobile app")}<h1>Sign in to Omnyo app</h1>
<p class="lede">Signed in as <strong>${escapeHtml(accountLabel)}</strong>. Continuing gives the Omnyo app owner access to your servers (updates, plugins, machines, and settings).</p>
<form class="actions" method="post" action="/mobile/sign-in/approve">${hidden("code_challenge", input.codeChallenge)}${hidden("state", input.state)}<button class="primary wide" type="submit">Continue to Omnyo app</button></form>
<div class="card-actions"><span>Not your account?</span>${signOutLinkForm(input.nextPath, "Switch account")}</div></div>`,
    "auth",
  );
}

export function workflowLinksPage(
  shares: readonly WorkflowLinkSummary[],
): string {
  const content =
    shares.length === 0
      ? `<div class="empty"><span class="tile-icon">${LINK_MARK}</span><strong>No active workflow links</strong><p>Links you share from Omnyo appear here until they expire or you revoke them.</p></div>`
      : rows(shares.map(workflowLinkRow));

  return page(
    "Workflow links — Omnyo",
    `${appTopbar(`<a class="button quiet" href="/dashboard">${ARROW_LEFT_MARK}<span>Account</span></a>`)}
${pageHead("Existing workflow links", "Revoke any links you no longer want to use.")}
${panel("Active links", content, { meta: `<span class="badge">${shares.length}</span>` })}`,
    "app",
    { referrerPolicy: "no-referrer" },
  );
}
