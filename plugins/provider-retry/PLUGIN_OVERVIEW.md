Keep threads moving when a provider is overloaded or your subscription window is used up. This plugin watches for failed turns and schedules a retry at the right time. You do not have to come back and press send.

## What you get

- Automatic retry after a provider overload, with a short delay that doubles on each attempt.
- A retry every 15 minutes while the model stays at capacity, until the maximum automatic wait or the 10-attempt limit is reached.
- Automatic retry after a subscription limit, timed to the reset the provider reports.
- One retry if the Omnyo relay rejects an oversized Codex request with images during an accepted first attempt. Omnyo waits for Codex to confirm compaction before continuing.
- One retry after 5–10 seconds if Antigravity returns `NOT_FOUND` (404) during an accepted turn. **Retry now** starts the scheduled attempt early.
- A queued message card on the thread that you can send now or cancel.
- Four quick retries for transient connections, followed by slow availability checks for exhausted accounts and models at capacity, capped at 10 total attempts across all providers.

## How it works

The plugin reacts to each failed turn. It retries overload errors, subscription-window rate limits with a known reset time, and rate-limit failures routed through Account Pooler when the pool reports a usable account or a known recovery time. Credit and spend limits are not retried. Each retry waits a little past the reset and adds a random spread. Many threads on one account then do not wake at the same instant.

## Settings

- `Maximum automatic wait` (6 hours, 24 hours, or no limit; default no limit): skip a retry when the reset is farther away than this, and stop the 15-minute capacity retries after about this long. Regardless of this setting, automatic retries stop after 10 total attempts across all providers.

## CLI

- `omnyo provider-retry status [thread-id] [--json]`: show pending retries.
- `omnyo provider-retry retry <thread-id>`: send a pending retry now.
- `omnyo provider-retry cancel <thread-id>`: cancel a pending retry.

For pooled threads, the pool’s availability overrides provider-local quota snapshots, which can be missing or refer to an account the pool has already replaced. Recovery uses the earliest usable account after all its blocking windows and temporary holds clear, including limits for the failed request’s model. Parent pools use the same authenticated availability lookup. Unknown reset times and unavailable sources schedule a slow availability recheck, without claiming an account will be ready. Authentication failures remain paused. When the availability lookup itself fails, for example by timing out, the turn retries with the same bounded backoff as an overload, and the next failure checks availability again.

Run `omnyo provider-retry explain [thread-id] [--json]` to inspect the last automatic decision, including skipped retries. This is a historical decision, not the current queue state; use `status` for pending retries. Decisions are recorded after this version is loaded and survive restart. The same diagnostic is available through `api.sdk.plugins.callRpc` using plugin `provider-retry`, method `decision.get`, and input `{ threadId }`.
