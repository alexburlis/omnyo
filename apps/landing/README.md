# Omnyo website release entry

The public website at `https://omnyohq.com` is the TanStack Start app in
`apps/web`. This folder keeps only what the production host builds and runs:

- `Containerfile`: verifies the Mac-built bundle and runs its Node server.
  The release Mac sets the public website Sentry DSN at build time.
- `.containerignore`: limits the build context to the files the build reads.
- `scripts/chibistack-test.mjs`: the offline image test at `/app/test`.

## Image contract

- The server listens on container port 8080 as UID 65532.
- `GET /api/v0/health` returns `{"ok":true}` for readiness.
- The root filesystem is read-only. The only writable mount is
  `/app/apps/landing/.next/cache`, which the server does not use.
- The server loads `/run/secrets/app.env` if it exists. Homepage installer alerts require
  `OMNYO_DOWNLOAD_ALERT_KEY`, a server-only Mailwerk lead key for Omnyo.
  Activate the transactional `homepage_download` template bound to the reviewed
  `site_owner` policy before enabling it. An absent key returns 503 on the
  alert route and leaves downloads available. Only newly consented homepage
  clicks qualify. TestFlight links are excluded. Each server limits sends to
  20 attempts per minute and never retries ambiguous delivery.
- `/releases/latest.json` stays as the static version 0.1.17 updater manifest
  that old Tauri clients still request. It is not a release of the current
  Omnyo application.

## Develop and test

From the repository root:

```sh
pnpm --filter @omnyo/web dev
pnpm exec turbo run build --filter=@omnyo/web
pnpm --filter @omnyo/web start
```

To run the image test against a local build, copy `apps/web/dist`,
`apps/web/server.mjs` and the test script into one folder. Then run
`SITE_TEST_ROOT=<folder> SITE_TEST_PORT=<free port> node <folder>/test.mjs`.

## Release

Use the [hosted publisher](../desktop/README.md#verify-companions-and-hosted-deployments)
with `--landing`. It builds and tests on the Mac and verifies the signed
download before advancing `landing-release` to the approved main commit.

1. Within about a minute the host reads the new tip, checks with GitHub that it
   descends from the live commit and fetches it.
2. The host builds the image, runs `/app/test`, scans it, switches traffic after
   the readiness check and drains the old container. The previous image stays
   on the host for rollback.
3. Verify the change on https://omnyohq.com itself; `/api/v0/health` only proves
   that some release is serving.

A refused or failed commit is not retried until `landing-release` moves again.
Only fast-forward `landing-release` to commits that are already on `main`.
