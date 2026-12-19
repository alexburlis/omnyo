# Omnyo demo server

A read-only Omnyo server with three sample threads. App reviewers add `https://demo.omnyohq.com` in the Omnyo app and can browse threads without a real server. It runs on Chibistack as the app `omnyo-demo`.

- `server.mjs` serves the web app from `public/`, the API fixtures and a `/ws` socket that answers pings. It uses only Node built-ins.
- `fixtures.mjs` holds the sample data. Unsupported actions, such as sending a message, return a 501 error that says the server is read-only.
- `test.mjs` is the offline `/app/test` the release workflow runs.

## Optional interactive review session

`reviewer.mjs` adds a separate, capability-protected **simulated demo**. Public requests without a valid reviewer capability retain the read-only behavior above. Each capability has separate in-memory threads and preferences. Nothing connects to an Omnyo coordinator, host daemon, AI provider, shell, or user filesystem. State resets when the demo process restarts.

Reviewers can browse the sample threads, create a thread, send text, rename, pin, archive and restore threads, mark them read, and change supported UI preferences. Replies and sample command output are labelled as simulated. Attachments, real AI execution, commands, files, machines, tools, notifications and provider configuration are unavailable; unsupported actions fail visibly. This is not evidence of full AI execution or a substitute for any additional access Apple requires.

The server starts with reviewer access disabled unless `/run/secrets/omnyo-review-capabilities.json` exists. The file contains `{"capabilities":[{"sha256":"<SHA-256 of a 32-byte base64url capability>","expiresAt":"<ISO timestamp>"}]}`. It accepts at most eight separate capabilities. Invalid configuration stops startup; missing configuration preserves the public read-only server. Expiry is checked on every HTTP request and websocket upgrade. Limits per session are twelve threads, 64 timeline rows per thread, 128 submission receipts, eight websocket connections, 4,000 text characters per message and 16 KiB per request. Reusing a submission identifier replays its original receipt; different content returns a conflict.

Create one private capability for each reviewer, without writing the URL to logs or source:

```sh
node apps/demo-server/create-review-capability.mjs https://demo.omnyohq.com /absolute/new/private-directory
```

The new directory is mode 0700. `capabilities.json` and `review-url.txt` are mode 0600. The command prints the directory and expiry, never the capability URL. The URL expires after 30 days. Install only the hash configuration as a read-only runtime secret after deployment approval. Keep the URL in the protected review-access field, and never commit either file. Additional reviewers need different capabilities and entries in the same runtime configuration.

In Omnyo iOS, add the URL from `review-url.txt` as a Direct server. Native requests preserve the URL prefix. Loading the web app also establishes an HttpOnly, SameSite=Strict cookie because the embedded web app requests the origin API. HTTPS cookies are Secure. Reviewer responses disable referrers and indexing. Cross-origin browser requests cannot use the session. Reverse-proxy access logs must be disabled or redact the `/review/` path before activation; do not put the capability URL in diagnostics, screenshots, redirect destinations or analytics. The app has no request access logger.

For local verification, pass a configuration explicitly:

```sh
HOST=127.0.0.1 PORT=42177 node server.mjs --review-capabilities /absolute/private-directory/capabilities.json
```

`node test.mjs` runs the existing public read-only checks plus reviewer HTTP, websocket, isolation, expiry, input-limit and submission-retry checks. Native build 99 and the exact deployed web assets need a separate end-to-end check before review access is published.

This folder has no `package.json`, so it stays outside the pnpm workspace and Turbo graph. The release Mac builds the web app and the Chat Topics plugin from the same commit.

## Run it locally

1. Run `pnpm exec turbo run @omnyo/app#build @omnyo/plugin-build#generate @omnyo/plugin-sdk#build` from the repository root, followed by `pnpm exec tsx apps/demo-server/build-thread-list.mjs` to build the browser plugin.
2. Copy the three `.mjs` files to a scratch folder. Copy `apps/app/dist` to `public/` there, and `app.js`, `app.css` and `app.meta.json` from `standalone-plugins/chat-topics/dist` to `public/demo-plugins/chat-topics/`.
3. Run `node test.mjs`, or `PORT=8080 HOST=127.0.0.1 node server.mjs`.

## Release

Use the [hosted publisher](../desktop/README.md#verify-companions-and-hosted-deployments) with `--demo`. It builds and tests on the Mac and verifies the signed download before advancing `demo-release` to the approved main commit. The host checks that the new tip descends from the live commit, builds the image, runs `/app/test` and switches traffic after the readiness check. The previous image stays on the host for rollback. After a release, check `https://demo.omnyohq.com` and one sample thread.
