# RF-015: Drop Dead DB Tables & Exports, Route `adopt()` Directly to `thread_waits` & Replace `event-rewrite-generation` Map

## 1. Rank & Disposition

- **Rank**: `#15` (eliminates an unindexed CASCADE FK table scan on thread deletes, hot-path `thread_callbacks` queries, and an unbounded process-global Map!)
- **Disposition** (carefully calibrated after Red-Team Verifier V4 caught two critical live callers!):
  1. **2 Orphaned Primary-DB Tables + 5 Zero-Prod DB Exports**: **`verified removable`** (immediately safe via additive Drizzle migration):
     - `thread_timeline_records` (`packages/db/src/schema.ts:870-897`) — **unindexed `thread_id REFERENCES threads(id) ON DELETE CASCADE`!**
     - `thread_conversation_outlines` (`packages/db/src/schema.ts:850-859`).
     - 5 zero-prod-caller DB exports: `getLatestThreadSystemErrorEventRow`, `getLatestTokenUsageRow`, `getNativeThreadImportBySource`, `getLatestStoredConversationOutlineSequence`, `readThreadAttention` (plus optionally relocate test-only `searchThreadsWithPendingInteractionState` to test helpers and keep `CONSTRUCTED_THREAD_HISTORY_EVENT_TYPES` module-private).
  2. **`thread_callbacks` Dual-Table Machinery (~230L across 6 files) — CRITICAL V4 CORRECTION**:
     - **DO NOT DELETE `POST /api/v1/thread-attention/adopt` today!** V4 proved 3 active plugins invoke `api.sdk.experimental_attention.adopt(...)` at startup, including **default-enabled built-in `plugins/ask-user-question/src/server.ts:111`** (`standalone-plugins/decisions/server.ts:195` & `standalone-plugins/needs-you/server.ts:12` also call it!).
     - **Safe Immediate Refactor (Preserves `adopt()` API 100%)**: Rewrite `adoptLegacyThreadAttention` (`packages/db/src/thread-attention-adoption.ts:189-220`) to insert directly into `thread_waits` + `thread_wait_conditions` (instead of staging into `thread_callbacks`), drain any remaining `thread_callbacks` rows once in a Drizzle migration, and then delete all hot-path `thread_callbacks` reads/reconcilers across `routes/thread-attention.ts`, `services/interactions/thread-attention.ts`, `services/inbox/sweep.ts` (also fixing [`ISS-034`](../incidental-findings.md#iss-034--server-reliability-and-concurrency-bugs-inbox-jsonparse-crash-main-loop-decoding-auth-lock-bypass-redaction-drift-delete-old-copy)'s per-row loop bug!), `failure-acknowledgment.ts`, and `threads.ts`.
     - Retiring the `POST /thread-attention/adopt` endpoint itself remains **`conditional`** until `ask-user-question`, `decisions`, `needs-you`, and `@omnyo/sdk` remove `adopt()`.
  3. **`event-rewrite-generation.ts` Competing Process-Global Map**: **Behavior-preserving simplification refactor** (NOT dead code — actively called to catch same-connection rewrites where `PRAGMA data_version` does not increment; unify onto SQLite trigger-maintained `thread_history_epochs.rewrite_epoch` with batched `json_each` benchmark verification).
  4. **`app_settings` Orphaned Table (`packages/db/src/schema.ts:272-316`)**: **`conditional`** — **CRITICAL V4 CATCH**: `apps/server/src/services/plugins/omnyo-plugin-state-v1.ts:413,433` queries `app_settings` **WITHOUT a `tableExists` guard!** Must first guard `omnyo-plugin-state-v1.ts:408-438` with `tableExists(db, "app_settings")` OR retire `omnyo-plugin-state-v1.ts` in [`RF-004`](RF-004-retire-server-identity-adoption-and-dead-archive-v1.md) before dropping `app_settings`.
- **Evidence Confidence**: **High** (verified across `packages/db`, `apps/server`, `packages/sdk`, `plugins/ask-user-question`, and `standalone-plugins/{decisions,needs-you}` by Lane 1 & V4).

## 2. Context & Evidence

- **`thread_timeline_records` & `thread_conversation_outlines`**: Timeline and outline caches moved to sidecar SQLite DB `packages/db/src/history-cache.ts` (and old repos deleted in commit `5f93f8be70`). Tests (`history-worker.test.ts:258-267`, `timeline-root-cache.test.ts:75-79`) explicitly assert `COUNT(*) === 0` on both tables! Worse, `thread_timeline_records.thread_id` has `ON DELETE CASCADE` with only a `(created_at, key)` index (`drizzle/0144_timeline_history_cache.sql:8-21`), forcing SQLite to full-scan it on every thread delete.
- **5 Zero-Prod DB Exports (verified zero internal `packages/db/src` prod callers too)**:
  1. `getLatestThreadSystemErrorEventRow` (`events.ts:5054`) — 0 callers anywhere
  2. `getLatestTokenUsageRow` (`events.ts:4975`) — 0 callers anywhere
  3. `getNativeThreadImportBySource` (`native-thread-imports.ts:99`) — 0 callers anywhere
  4. `getLatestStoredConversationOutlineSequence` (`events.ts:4146`) — test-only (`packages/db/test/data/events.test.ts`)
  5. `readThreadAttention` (`thread-attention.ts:203`) — test-only (3 `apps/server/test/` files).
     _(Do NOT delete exports that have internal `packages/db/src` prod callers such as `listNativeWorkerOwners`, `copyProjectAttachmentOwnership`, `insertNativeThreadImportInTransaction`, `insertThreadPluginMetadata`, `getDatabaseDataVersion`, `insertPreparedRetainedEventOutput`, `prepareCompletedEventOutputData`.)_
- **`thread_callbacks` Hot-Path Overhead**: `packages/db/src/data/thread-attention.ts:80-170` already reads callbacks **exclusively** from `thread_waits` + `thread_wait_conditions` (`like(threadWaits.key, "callback:%")`), yet `apps/server/src/routes/thread-attention.ts:97-104` runs `SELECT id FROM thread_callbacks WHERE thread_id = ?` on **every `hub.onThreadChanged` event**, `reconcileThreadCallbacks` runs on every `GET /threads/:id/attention`, and `convertLegacyCallbacks` runs inside an `IMMEDIATE` transaction on every inbox sweep!
- **`event-rewrite-generation.ts` (24L)**: Holds an unbounded process-global `const generationsByThreadId = new Map<string, number>()` (never evicted on thread delete; collides across test DB instances), even though `packages/db/drizzle/0147_lucky_madelyne_pryor.sql` SQLite triggers already maintain `thread_history_epochs.rewrite_epoch` atomically in SQLite for every out-of-order insert, replacement, update, and delete.

## 3. Proposed End State & Preservation Argument

1. Add a forward Drizzle migration dropping `thread_timeline_records` and `thread_conversation_outlines` (and remove their Drizzle definitions from `schema.ts` + update the empty-count test assertions in `history-worker.test.ts` & `timeline-root-cache.test.ts`).
2. Delete the 5 zero-prod DB exports (updating the 2 test-only consumers).
3. Rewrite `adoptLegacyThreadAttention` (`packages/db/src/thread-attention-adoption.ts`) to insert directly into `thread_waits` + `thread_wait_conditions`; add a one-time migration draining any lingering `thread_callbacks` rows into `thread_waits` + `thread_wait_conditions` and dropping `thread_callbacks`; then remove `reconcileThreadCallbacks`, `convertLegacyCallbacks`, and the hot-path `thread_callbacks` checks across all 6 server/DB files.
4. Replace `generationsByThreadId` in `events.ts:2348-2375` and `event-pruning.ts:88,122` with batched `thread_history_epochs.rewrite_epoch` reads (`json_each`, matching `events.ts:3492`) and delete `event-rewrite-generation.ts` after verifying zero hot-read latency regression.
5. Guard `omnyo-plugin-state-v1.ts:413` with `tableExists(db, "app_settings")` (or wait for `RF-004` Phase 2), then drop `app_settings` in a subsequent migration.

**Preservation Argument**: `POST /api/v1/thread-attention/adopt` continues working identically for `plugins/ask-user-question`, `standalone-plugins/decisions`, and `standalone-plugins/needs-you`. Existing user databases migrate cleanly forward without data loss. Runtime performance improves (removes unindexed CASCADE FK scan + hot-path `thread_callbacks` queries + unbounded memory Map).

## 4. Expected Gain & Cost

- **Code & Runtime Gain**: Drops 2–3 dead SQLite tables, **−5 dead DB exports (~120L)**, **−230L** dual-table `thread_callbacks` code across 6 files, **−90L** `event-rewrite-generation.ts` + manual bumps, eliminates unindexed CASCADE scans on thread delete, and eliminates hot-path `onThreadChanged` SQLite queries (`ISS-027`).
- **Effort**: **Low–Medium** (3 small, clean PRs: dead tables/exports, `thread_callbacks` unification, `rewrite_epoch` refactor).
- **Risk**: **Low** (standard additive SQLite migrations + direct unit/integration tests).

## 5. Ordered Execution Steps

1. **PR 1 (Dead Tables & 5 Exports)**:
   - Add forward migration dropping `thread_timeline_records` and `thread_conversation_outlines`; remove from `packages/db/src/schema.ts`; remove the 5 zero-prod exports from `packages/db/src/data/` & `data/index.ts`; update `history-worker.test.ts`, `timeline-root-cache.test.ts`, `events.test.ts`, and 3 `apps/server/test/` files using `readThreadAttention`.
2. **Checkpoint 1**: Run `@omnyo/db` and `@omnyo/server` typecheck & tests.
3. **PR 2 (`thread_callbacks` -> Direct `thread_waits` Adoption)**:
   - Update `adoptLegacyThreadAttention` (`packages/db/src/thread-attention-adoption.ts:189-220`) to insert directly into `thread_waits` + `thread_wait_conditions` (preserving exact callback key/kind/payload format used by `convertLegacyCallbacks`).
   - Add one-time forward migration draining any surviving `thread_callbacks` rows into `thread_waits` + `thread_wait_conditions` and dropping `thread_callbacks`.
   - Delete `reconcileThreadCallbacks` (`services/interactions/thread-attention.ts`), `convertLegacyCallbacks` (`services/inbox/sweep.ts`), and `thread_callbacks` queries in `routes/thread-attention.ts:41,64,97-104`, `failure-acknowledgment.ts:125-129`, and `packages/db/src/data/threads.ts:3271-3274`.
4. **Checkpoint 2**: Verify `@omnyo/db`, `@omnyo/server`, and **`omnyo-plugin-ask-user-question`** tests (including legacy adoption migration tests!) pass 100%.
5. **PR 3 (`event-rewrite-generation.ts` -> `rewrite_epoch`)**:
   - Switch `events.ts:2348-2375` and `event-pruning.ts:88,122` to read `thread_history_epochs.rewrite_epoch` (batched via `json_each` on multi-thread reads), delete `event-rewrite-generation.ts` and its manual bump calls, and benchmark hot event reads before/after.
6. **PR 4 (`app_settings` — Conditional)**: Only after guarding `omnyo-plugin-state-v1.ts:413,433` with `tableExists` (or retiring `RF-004` Phase 2), add migration dropping `app_settings`.

## 6. Verification & Acceptance Criteria

- `pnpm --filter @omnyo/db typecheck && pnpm --filter @omnyo/db test`
- `pnpm --filter @omnyo/server typecheck && pnpm --filter @omnyo/server test`
- `pnpm --filter omnyo-plugin-ask-user-question typecheck && pnpm --filter omnyo-plugin-ask-user-question test`
- Explicitly test an upgrade path from a fixture DB containing legacy `thread_callbacks` rows -> verify all rows migrate into `thread_waits` + `thread_wait_conditions` and `ask-user-question` startup `adopt()` succeeds with zero errors.
- Benchmark `events.ts:2345-2385` hot reads before/after PR 3 to verify no latency regression.

## 7. Rollback & Stop Conditions

- **Rollback**: PRs 1–4 are independent; note that once a Drizzle SQL migration runs on a user DB, rolling back requires keeping forward schema compatibility (never edit previously shipped migrations — always use additive forward migrations).
- **Stop Conditions**:
  - Stop PR 2 immediately if any test in `omnyo-plugin-ask-user-question`, `standalone-plugins/decisions`, or `standalone-plugins/needs-you` observes any schema or attention-item difference after direct `thread_waits` insertion.
  - Stop PR 3 if `thread_history_epochs.rewrite_epoch` query overhead regresses hot event-read p95 latency (if so, keep an LRU-bounded per-DB `WeakMap<Database, Map<string, number>>` with eviction on thread delete instead of the unbounded process-global Map).
  - Do NOT drop `app_settings` while `omnyo-plugin-state-v1.ts:413` remains unguarded!
