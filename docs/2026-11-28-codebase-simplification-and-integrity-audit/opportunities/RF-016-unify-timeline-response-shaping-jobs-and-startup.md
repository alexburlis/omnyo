# RF-016: Unify Timeline Response Shaping, Plugin Job Queues, `start-server` Lifecycle & Timeline Cache Keys

## 1. Rank & Disposition

- **Rank**: `#16` (high-signal `apps/server` deduplication that closes real test-vs-prod and startup-vs-resume drift)
- **Disposition**: **`verified removable`** (behavior-preserving consolidation + relocating 1 test-only production export; `conditional` only for merging overlapping 8 MB LRU caches pending hit-rate benchmark).
- **Evidence Confidence**: **High** (all 4 clusters read line-by-line in Lane 1).

## 2. Context & Evidence

1. **Duplicated Timeline / Outline / Events / Turn-Details Response-Shaping Pipelines (~450–550 LOC across 3 files)**:
   - `apps/server/src/services/threads/timeline-worker.ts:267-593` (file-backed DB worker path)
   - `apps/server/src/services/threads/timeline-page-builder.ts:643-850` (in-memory DB fallback path)
   - `apps/server/src/routes/threads/data.ts:845-855` (third copy of raw event response shaping)
   - **Active Drift Already Verified ([`ISS-034`](../incidental-findings.md#iss-034--server-reliability-and-concurrency-bugs-inbox-jsonparse-crash-main-loop-decoding-auth-lock-bypass-redaction-drift-delete-old-copy))**: `timeline-worker.ts:414-416` calls `redactThreadHistory` with `{ invalidJsonText: "withhold" }`, while `timeline-page-builder.ts:723-729` omits `{ invalidJsonText: "withhold" }`, making in-memory tests diverge from production redaction!
2. **Duplicated Plugin Job Queues (~180–220 LOC across 4 files)**:
   - `apps/server/src/services/plugins/plugin-install-jobs.ts` (185L) and `apps/server/src/services/plugins/plugin-update-jobs.ts` (131L) implement the exact same FIFO single-runner in-memory job queue (`FINISHED_JOB_RETENTION_MS = 10 * 60_000`, `pruneFinished`, `update`, `pump`, active-key deduplication, deferred `settled` Promise, `get`/`list`/`start`/`notifyChanged`).
   - `apps/server/src/routes/plugins.ts:896-909` duplicates `respondWithInstallJob` from `apps/server/src/routes/plugin-install-jobs.ts:14-34`.
3. **Duplicated `start-server.ts` Background Worker Lifecycle (~80–100 LOC)**:
   - `apps/server/src/start-server.ts:673-696,744-752` (initial start), `L764-784` (maintenance resume), `L785-799` (maintenance suspend), and `L814-826` (process shutdown) start and stop the same 6 background workers twice.
   - **Active Drift**: `resume` (L765) calls `pendingInteractions.start()`, while neither `suspend` (L785–799) nor `runShutdown` (L808–833) stops `pendingInteractions`. Additionally, `sweepDeps` is closed over at L526–532 before declaration at L654 (`ISS-038`).
4. **Redundant Timeline Cache Key Encoding & Test-Only Prod Export (~100–150 LOC)**:
   - `apps/server/src/routes/threads/data.ts:453-467` concatenates `threadTimelineBuildIdentity` (already hashing 19 fields) WITH `buildThreadTimelineParamsKey` re-encoding 10 of those exact same fields.
   - `buildThreadConversationOutline` (`apps/server/src/services/threads/timeline.ts:2746-2772`) has **ZERO production callers** — used solely by unit tests as a reference oracle against `loadThreadConversationOutline`.

## 3. Proposed End State & Preservation Argument

1. Extract pure DB-read -> projection -> redaction -> response-shaping helpers (shared by `timeline-worker.ts`, `timeline-page-builder.ts`, and `routes/threads/data.ts`), keeping `worker_threads` structured-clone transport at the worker boundary only. *(Coordinate with `ISS-034` to align `{ invalidJsonText: "withhold" }` cleanly.)*
2. Extract `createSingleRunnerJobQueue<TJob, TInput>()` in `apps/server/src/services/plugins/single-runner-job-queue.ts` and share `respondWithInstallJob` between `routes/plugin-install-jobs.ts` and `routes/plugins.ts`.
3. Extract a cohesive `createBackgroundWorkSupervisor(deps)` helper inside `apps/server/src/start-server.ts` with one `startAll()` and one `stopAll()` called uniformly by initial boot, maintenance suspend/resume, and shutdown (and declare `sweepDeps` before `appUpdate` callbacks).
4. Deduplicate the redundant 10-field cache key suffix in `routes/threads/data.ts:453-467` (keeping every distinct input field represented exactly once in the cache key!) and move `buildThreadConversationOutline` into `apps/server/test/` test helpers. *(Keep the two 8 MB LRU caches `timelineCache` and `timelineLatestRowsCache` separate unless a dedicated benchmark proves merging preserves tail-append hit rates.)*

**Preservation Argument**: Wire JSON payloads, cache invalidation keys, worker-thread isolation, job HTTP status codes, and server lifecycle ordering remain 100% preserved while eliminating real drift between prod and tests.

## 4. Expected Gain & Cost

- **Code Reduction**: **−750 to −900 prod LOC** across 10 core server files + eliminates 3 verified drift bugs (`timeline-worker` vs `timeline-page-builder`, `pendingInteractions` suspend/shutdown, `sweepDeps` declaration order).
- **Effort**: **Medium** (1–2 days across 4 small cohesive PRs).
- **Risk**: **Low** (heavily covered by existing `apps/server` timeline, plugin job, and startup/maintenance test suites).

## 5. Ordered Execution Steps

1. **PR 1 (Plugin Job Queue)**: Extract `createSingleRunnerJobQueue<TJob, TInput>()`, refactor `plugin-install-jobs.ts` & `plugin-update-jobs.ts`, and deduplicate `respondWithInstallJob` in `routes/plugins.ts`. Run plugin job tests.
2. **PR 2 (`start-server.ts` Background Supervisor)**: Extract `startBackgroundWork` / `stopBackgroundWork` controller in `start-server.ts` (including symmetric `pendingInteractions.stop()` if available, and initializing `sweepDeps` before `appUpdate` callbacks). Run server startup & maintenance tests.
3. **PR 3 (Timeline Cache Key & Test-Only Oracle)**: Remove duplicate 10-field encoding in `routes/threads/data.ts:453-467` (verify key uniqueness across all 19 fields) and move `buildThreadConversationOutline` out of `timeline.ts` into test helpers.
4. **PR 4 (Shared Timeline/Outline/Events Shaping)**: Extract pure shaping/redaction helpers used by both `timeline-worker.ts` and `timeline-page-builder.ts` (and `routes/threads/data.ts:845-855`), ensuring identical redaction flags across file-backed and in-memory DBs.
5. **Checkpoint**: Run full `@omnyo/server` typecheck, build, and test suites (including `history-worker.test.ts` and `timeline-root-cache.test.ts`).

## 6. Verification & Acceptance Criteria

- `pnpm --filter @omnyo/server typecheck`
- `pnpm --filter @omnyo/server build`
- `pnpm --filter @omnyo/server test` (specifically verifying `test/services/threads/*`, `test/services/plugins/*`, `test/routes/plugins*`, and startup/maintenance tests)
- `pnpm exec oxlint apps/server/src/start-server.ts apps/server/src/services/threads apps/server/src/services/plugins apps/server/src/routes/threads/data.ts`

## 7. Rollback & Stop Conditions

- **Rollback**: Each of the 4 PRs is self-contained and cleanly revertible.
- **Stop Conditions**:
  - Stop PR 4 if sharing helpers across `timeline-worker.ts` pulls Node main-thread-only imports into the worker bundle — keep shared shaping helpers strictly pure (DB handle + options -> serializable response).
  - Do NOT merge `timelineCache` and `timelineLatestRowsCache` without before/after benchmark evidence showing zero tail-append cache-hit regression.
