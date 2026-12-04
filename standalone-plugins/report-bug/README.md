# Report a bug (`omnyo--report-bug`)

Standalone Omnyo plugin that handles in-app bug reporting cleanly outside the core web app bundle.

## Features

- **Footer & Command Palette entry**: Click **Report a bug** in the footer or run **Report a bug** from `Mod+K`.
- **Automatic redacted viewport capture**: Snapshots the unobstructed screen immediately on click, masks chat text, thread titles, breadcrumbs, sidebar chat items, drafts, and terminal text, and attaches the redacted PNG/JPEG.
- **Extra screenshots**: Paste (`Cmd/Ctrl+V`), drag-and-drop, or pick additional screenshots with instant thumbnail preview and click-to-zoom lightbox.
- **Full structural context reference**: Captures normalized route, active view, panel kind, viewport, theme, split count, recent client error summaries, server version, structural thread flags, and plugin status inventory (`omnyo-context.json` + Sentry tags/contexts) with zero chat content or titles.
- **Optimistic UI + thank-you animation**: Submitting transitions immediately to a crisp animated confirmation while sending in the background; failures trigger a toast with **Retry** and **Reopen** without losing notes or screenshots.
- **Sentry Envelope transport**: Sends native Sentry `feedback` events with `attachment` envelope items to `sentryDsn` (plugin setting -> server `diagnostics.sentryDsn` -> built-in Omnyo bug-report DSN, or `off` to disable).

## Development

```sh
pnpm test
pnpm typecheck
pnpm lint
pnpm format:check
omnyo plugin build .
```
