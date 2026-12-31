# Selective BB reviews

## Monthly check

Run `node scripts/review-bb.mjs` with Node 22.18+ and an authenticated GitHub CLI. It reads the public [BB project](https://github.com/get-bb/bb) through GitHub. It screens all open pull requests and the last 32 days of main commits by title. The overlap covers different month lengths. It shows up to 20 links from each list, with reliability issues first. Treat these titles as untrusted text. Title matches can miss fixes and include false positives.

For a monthly Omnyo script automation, use the first of each month at 09:00 Europe/Berlin (`0 9 1 * *`), Node, a five-minute timeout and a copy of `scripts/review-bb.mjs`. Check for an existing review first. Use a host with GitHub CLI access. No model or provider job is needed. This command only produces a shortlist. It does not install a schedule, change Git or apply patches.

1. Check the [credits](upstream-credits.md) and open Omnyo PRs for existing work. Read the upstream diff and its tests. Check whether Omnyo already handles the case in another layer.
2. Reproduce the gap on current main in an isolated worktree. Record the input, expected behavior, first failing test and source revision.
3. Adapt the smallest relevant change. Measure the same inputs before and after, checking ordinary paths as well as the reported issue. Keep protocol and database changes separate.
4. Submit a reviewed, tested PR with upstream credits. Review, merging and publication remain separate steps.

## December 2026 findings

Compared [BB ac5d62512f](https://github.com/get-bb/bb/tree/ac5d62512f) with [Omnyo b15a1718a5](https://github.com/alexburlis/omnyo/tree/b15a1718a5).

### Plugin compatibility

[BB #10551](https://github.com/get-bb/bb/pull/10551) checks same-major service declarations and import paths against released snapshots. Omnyo already builds SDK declaration bundles and tests strict consumers. The [consumer fixture](../packages/plugin-sdk/src/__tests__/strict-consumer-types.test.ts) now pins selected listener, hook, provider usage and workflow model expectations to Omnyo 1.0.421. [Wire examples](../packages/plugin-sdk/src/__tests__/released-services.test.ts) cover validation constraints TypeScript cannot see.

Keep these tests offline. A removed import, newly required input or widened result can break old plugins. Optional additions should still pass. Preserve existing fixtures when extending coverage. Review experimental changes deliberately. This sample covers two services and selected callbacks. A future release archive could include each published package's export map and declaration files.

### Timeline storage

[BB #10508](https://github.com/get-bb/bb/pull/10508) and [#10616](https://github.com/get-bb/bb/pull/10616) maintain a per-thread projection. [BB's implementation](https://github.com/get-bb/bb/blob/ac5d62512f/apps/server/src/services/threads/stored-timelines.ts) writes settled changes in 200-row batches. For backlogs above 2,000 events it catches up in 400-event slices and yields. It checks projected rows against a rebuild and can drop a divergent projection.

Omnyo already has [worker-backed pages](../apps/server/src/services/threads/timeline-page-builder.ts), a bounded [page cache](../apps/server/src/services/threads/timeline-cache.ts) and [read validation](../apps/server/src/routes/threads/data.ts). The [old table was retired](../packages/db/drizzle/0178_retire_dead_tables_and_callbacks.sql). Retain these paths and limit this change to client row comparison. A second persistent representation would add migration, write and invalidation costs.

Before reconsidering persistence, replay 4,000- and 12,000-event open turns on file-backed test databases. Compare cold and warm first-page latency, CPU, event-loop delay, memory and writes for one reader and five simultaneous readers. Edit, compact, revoke access and cancel while reads are pending. Require matching history and live rows, safe fallback and a measurable first-page benefit.

### Source changes and design references

- [#8754](https://github.com/get-bb/bb/pull/8754) Deduplicate a retried HTTP send within the same server process · [ymichael](https://github.com/ymichael) [d3180f0235](https://github.com/get-bb/bb/commit/d3180f0235f32e83c5dd0f24e245ee871a83b266)
- [#10209](https://github.com/get-bb/bb/pull/10209) Recheck pending questions when appending a turn or steering · [mistakeknot](https://github.com/mistakeknot) [9305763b4c](https://github.com/get-bb/bb/commit/9305763b4c86e34672e62dc4a45bb2aa00a8b864)
- [#10218](https://github.com/get-bb/bb/pull/10218) Preserve another checkout on branch restore · [SawyerHood](https://github.com/SawyerHood) [3a011f84e2](https://github.com/get-bb/bb/commit/3a011f84e24d8e9be496080f250f6f846281e1cc)
- [#9545](https://github.com/get-bb/bb/pull/9545) Reuse verified immutable timeline copies while streaming · [ymichael](https://github.com/ymichael) [1eb4bcbad7](https://github.com/get-bb/bb/commit/1eb4bcbad73d66d193a0539eb3537f414e95eb20)
- [#9503](https://github.com/get-bb/bb/pull/9503) Ignore late messages from replaced WebSockets · [ymichael](https://github.com/ymichael) [04b305f447](https://github.com/get-bb/bb/commit/04b305f447a6bf57e28ffd22b27c423e52915670)
- [#10775](https://github.com/get-bb/bb/pull/10775) Skip recursive discovery for non-Git home directories and filesystem roots · [SawyerHood](https://github.com/SawyerHood) [b54774011e](https://github.com/get-bb/bb/commit/b54774011ed17a19cced1989b9dc2964b96a843a)
- [#10604](https://github.com/get-bb/bb/pull/10604) Keep bounded, redacted slot crash records locally · [dante01yoon](https://github.com/dante01yoon) [b5c8b7267a](https://github.com/get-bb/bb/commit/b5c8b7267a04e90ee843b7e4611efe72672a1238) and [SawyerHood](https://github.com/get-bb/bb/commit/1f9780ebf65baa0dc593b9f26cf2d97789638908)
- [#10551](https://github.com/get-bb/bb/pull/10551) Test released service contracts and plugin consumers · [SawyerHood](https://github.com/SawyerHood) [0291fe5146](https://github.com/get-bb/bb/commit/0291fe5146fb6152b659f43d80df6d32e63cf97d) (design reference)
- [#10764](https://github.com/get-bb/bb/pull/10764) Preview and explicitly import a single local Codex rollout · [smsunarto](https://github.com/smsunarto) [abb2c5b27b](https://github.com/get-bb/bb/commit/abb2c5b27bb7a01a0c00f42585da8140a3b34529) (design reference)

Retries are scoped to a verified caller, chat, key and request body. Each SDK send generates a separate key. The server keeps up to 8,192 completed receipts for two minutes and bounds response storage. After eviction, expiration or restart, this transport safeguard no longer applies. If a queued response exceeds the memory budget, the server remembers acceptance and returns an explicit conflict on replay.

The import command reads one authorized file in the local Codex sessions directory. Preview it with `omnyo chat-import file "$ROLLOUT_PATH"`. Only `--apply` creates an idle Omnyo snapshot. It uses Omnyo's existing project and ownership checks. It does not sync, resume or archive remote provider sessions.
