---
name: report-bug
description: Send or inspect Omnyo bug reports with redacted screenshots, context references, and Sentry delivery settings.
---

# Report a bug (`omnyo--report-bug`)

Use the **Report a bug** footer action or `Mod+K` command to send a user-initiated bug report to Sentry with notes, a privacy-redacted screenshot of the current view, optional extra screenshots, and a structural context snapshot.

## CLI commands

- `omnyo report-bug status [--json]` — Inspect whether bug reporting is configured, the active DSN source (`plugin-setting`, `server-config`, `default`, or `disabled`), remembered follow-up email, and recent report receipts.
- `omnyo report-bug send "<message>" [--email <address>] [--json]` — Send a text-only bug report through the configured Sentry endpoint from the CLI.
- `omnyo report-bug history [--json]` — List recent bug report receipts stored by the plugin.

## Settings

Configured in **Settings -> Plugins -> Report a bug**:

- `sentryDsn` — Optional Sentry DSN override. Leave empty to use the server's configured Sentry DSN or Omnyo's built-in bug-report DSN, or set `off` / `disabled` to turn off bug reports.
- `defaultEmail` — Optional remembered email pre-filled for follow-up.
- `includeAutoScreenshotByDefault` — Automatically capture and attach a redacted screenshot of the current screen when opening the bug report dialog (default `true`).

## Privacy constraints

- Reports are never sent automatically; submission happens only on explicit user action.
- Chat messages, thread titles, breadcrumbs, sidebar chat labels, drafts, and terminal text are masked with neutral bars before viewport rasterization and omitted from `omnyo-context.json` and Sentry feedback metadata.
- Credentials and home directory paths are scrubbed server-side before building the Sentry envelope.
