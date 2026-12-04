# Report a bug

Send deliberate bug reports directly to Sentry from Omnyo's footer or command palette without polling or background telemetry.

## What each report includes

- Your note and optional follow-up email.
- A privacy-redacted screenshot of what is currently on screen: chat messages, thread titles, breadcrumbs, sidebar chat rows, drafts, and terminal text are masked with neutral bars before image encoding.
- Any extra screenshots you paste, drop, or attach, previewable at full size before sending.
- A structural reference of what you are currently viewing (view kind, normalized route pattern, panel kind, viewport dimensions, theme, split pane count, structural thread/plugin inventory, and recent uncaught client error names) with credentials and home paths scrubbed and zero chat text or titles.

## Configuration

Open **Settings -> Plugins -> Report a bug** to override `sentryDsn` (leave empty for Omnyo's default bug-report recipient or set `off` to disable), set a default follow-up `defaultEmail`, or toggle `includeAutoScreenshotByDefault`.

## CLI

- `omnyo report-bug status --json`
- `omnyo report-bug send "<message>" [--email <address>] --json`
- `omnyo report-bug history --json`
