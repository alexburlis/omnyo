# RF-008: Delete Uninvoked QA Harnesses, Dead Root Files/Scripts/Assets & `harness-efficiency`

## 1. Rank & Disposition

- **Rank**: `#8`
- **Disposition** (strictly split per Red-Team Verifier V4):
  - **Phase 1 — `verified removable` (zero decision gates)**:
    - Root `changelog-metadata.ts` (79L) & `changelog-parser.ts` (106L) = **185L** + 6 stale `inputs` lines in `turbo.json:57-58,77-78,536-537`.
    - 3 zero-caller one-off benchmark/watcher scripts = **706L**: `scripts/benchmark-command-metadata.ts` (134L), `scripts/benchmark-command-search.mjs` (173L), `scripts/verify-command-metadata-watchers.mjs` (399L).
    - 2 unreferenced root assets (**122 KB**): `assets/blacksmith-ci.png` (6.7 KB) & `assets/app-screenshot.png` (115 KB). _(Retain `assets/omnyo-logo*` and `assets/omnyo/mark.svg` — used via `assets/omnyo/exports.json`.)_
    - 5 dead/subsumed `pnpm.overrides` in root `package.json` (`fflate@0.4.8`, `seroval@1.5.4`, `vite@>=8.0.0 <9.0.0`, shadowed `drizzle-orm@0.38.4`, shadowed `seroval@1.5.4`) + stale config paths (`.oxlintrc.json:124` `provider-bridge-acp`, `.oxfmtrc.json:28-30` `docs/evidence/**`).
  - **Phase 2 — `conditional` (manual/external automation verification required)**:
    - **12 uninvoked `tests/qa/*` subdirs (41 files / 11,750L)**: `asset-loading`, `chat-scroll`, `chat-ux`, `composer-predictions`, `failed-state`, `inline-mobile`, `instant-chat-history`, `latency-simplification`, `loading-simplification`, `private-native`, `question-submission`, `worker-update-checkpoint`. Confirm none are retained as ad-hoc manual runbooks. **MUST RETAIN** `tests/qa/plugin-loading/` (679L) and `tests/qa/sidebar-rail/` (772L) — actively imported by `apps/server/test/performance/frontend-loading.test.ts:246,265,327`!
    - **`packages/scripts` `harness-efficiency` (4 files / 1,703L)**: `src/lib/harness-efficiency.ts` (1,074L), `src/commands/report-harness-efficiency.ts` (31L), `test/harness-efficiency.test.ts` (390L), `test/fixtures/harness-efficiency/accounting.json` (208L) + build entry in `packages/scripts/package.json:22`. Confirm offline CLI report tool is no longer invoked manually.
    - **`scripts/claude-question-savings.{mjs,test.mjs}` (2 files / 1,461L)**: **CRITICAL V4 CATCH** — lines `31-36` and `971-982` explicitly support `OMNYO_AUTOMATION_ID` on `host_0000000002` (`/Users/developer/projects/fastloop`). Confirm that external Omnyo automation is paused/deleted before removing!
    - _(Optional conditional)_: `scripts/performance.{mjs,test.mjs}` (245L — cites deleted `docs/performance-scorecard.md`).
- **Evidence Confidence**: **High** (exact line counts and cross-repo reference checks verified by Lane 8 and Red-Team Verifier V4).

## 2. Context & Evidence

- **Root `changelog-*.ts`**: Zero imports or symbol references anywhere; no root `CHANGELOG.md` exists. Only stale `turbo.json` lines `57-58`, `77-78`, `536-537` list them as `@omnyo/app` inputs.
- **3 Benchmark/Watcher Scripts**: Zero references anywhere in `package.json`, `turbo.json`, `scripts/`, `tests/`, or `docs/`. `verify-command-metadata-watchers.mjs:13` even hardcodes `~/scratch/omnyo`.
- **12 `tests/qa/*` Subdirs**: `tests/qa/vitest.config.ts` only discovers `test/**/*.test.ts`; `tests/qa/package.json` only runs `src/standalone/*`. Deleting `composer-predictions/` and `private-native/` also eliminates public-repo OPSEC leaks (`/Users/developer/...`, `dev.omnyo.private` — [`ISS-022`](../incidental-findings.md#iss-022--standalone-plugin-isolation-escapes-quickjs-stall-and-public-repo-opsec-leaks)).
- **`harness-efficiency`**: Not wired in `bin`, root `package.json`, or docs, though `packages/scripts/package.json:22` still compiles `report-harness-efficiency.ts` via esbuild on every `pnpm build`. (`plugins/provider-pi/src/bridge/harness-efficiency.pi.test.ts` is completely independent and unaffected.)
- **`claude-question-savings.*`**: Hardcodes private repo `alexburlis/fastloop` (`ISS-022`), commit `24323a8d0f`, and `host_0000000002`, and is excluded from all test commands — **but** because lines 971–982 explicitly respond to `OMNYO_AUTOMATION_ID`, deleting it without disabling the external automation on `host_0000000002` would cause that automation to fail.
- **Retained Neighbors (Verified Active)**: `tests/qa/{scripts,src,test,plugin-loading,sidebar-rail}`, `apps/server/scripts/stream-server-export.ts` (tested by `stream-server-export-cli.test.ts`), `packages/scripts/src/commands/{archive-codex-tmp-omnyo-sessions,seed-perf-db}.ts` (root `package.json` scripts).

## 3. Proposed End State & Preservation Argument

- **Phase 1**: Delete root `changelog-*.ts` + 6 `turbo.json` lines, 3 dead scripts, 2 unused PNGs, 5 dead `pnpm.overrides`, and 2 stale linter/formatter ignore entries.
- **Phase 2 (post-owner confirmation)**: Delete the 12 uninvoked `tests/qa/*` subdirs, `harness-efficiency` (+ `packages/scripts/package.json:22`), and `scripts/claude-question-savings.*`.

**Preservation Argument**: Zero product features, active tests, `pnpm qa:standalone:*` commands, or `frontend-loading.test.ts` performance checks are affected.

## 4. Expected Gain & Cost

- **Code & Bloat Reduction**:
  - Phase 1: **−891 LOC** + **−122 KB** images + cleaner `package.json`/`turbo.json`/`.oxlintrc.json`/`.oxfmtrc.json`.
  - Phase 2: **−14,914 LOC (47 files)** + removes 1 esbuild step from `@omnyo/scripts` build + eliminates major personal-path OPSEC leaks (`ISS-022`).
- **Effort**: **Low** (< 1 hour total).
- **Risk**: **Low**.

## 5. Ordered Execution Steps

1. **Phase 1**:
   - Delete `changelog-metadata.ts`, `changelog-parser.ts`, and lines `57-58`, `77-78`, `536-537` in `turbo.json`.
   - Delete `scripts/benchmark-command-metadata.ts`, `scripts/benchmark-command-search.mjs`, `scripts/verify-command-metadata-watchers.mjs`.
   - Delete `assets/blacksmith-ci.png` and `assets/app-screenshot.png` (keep `assets/omnyo*`).
   - Remove the 5 dead/shadowed `pnpm.overrides` in root `package.json`, `.oxlintrc.json:124`, and `.oxfmtrc.json:28-30`; run `pnpm install` to confirm lockfile resolves identically.
2. **Checkpoint 1**: Run `pnpm --filter @omnyo/app typecheck && pnpm --filter @omnyo/app test -- src/omnyo-base-assets.test.ts && pnpm format:check`.
3. **Decision Checkpoint (Phase 2)**:
   - Confirm none of the 12 `tests/qa/*` subdirs are used as active manual runbooks.
   - Confirm `report-harness-efficiency` is no longer used manually.
   - Confirm the external Omnyo automation on `host_0000000002` invoking `scripts/claude-question-savings.mjs` is paused or retired.
4. **Phase 2**:
   - Delete the 12 named `tests/qa/*` subdirs (preserving `scripts/`, `src/`, `test/`, `plugin-loading/`, `sidebar-rail/`).
   - Delete the 4 `harness-efficiency` files in `packages/scripts/` and remove its esbuild command from `packages/scripts/package.json:22`.
   - Delete `scripts/claude-question-savings.mjs` and `scripts/claude-question-savings.test.mjs`.
5. **Checkpoint 2**: Verify `@omnyo/scripts`, `@omnyo/qa`, and `apps/server` `frontend-loading.test.ts` pass cleanly.

## 6. Verification & Acceptance Criteria

- `pnpm --filter @omnyo/scripts build && pnpm --filter @omnyo/scripts typecheck && pnpm --filter @omnyo/scripts test`
- `pnpm --filter @omnyo/server test -- test/performance/frontend-loading.test.ts` (confirms `tests/qa/{plugin-loading,sidebar-rail}` still work)
- `pnpm --filter @omnyo/app test -- src/omnyo-base-assets.test.ts` (confirms brand assets intact)
- `pnpm --filter @omnyo/qa typecheck` _(note: `tests/qa/test/runbook-contract.test.ts` currently fails on `HEAD` due to missing `qa/*.md` — tracked separately in [`ISS-005`](../incidental-findings.md#iss-005--missing-public-ci-pnpm-lint-skipping-55106-workspace-packages-8-orphaned-script-suites-and-2-broken-workspace-test-suites))_
- `pnpm format:check`

## 7. Rollback & Stop Conditions

- **Rollback**: Single `git revert` restores any deleted script, QA directory, or override cleanly.
- **Stop Conditions**:
  - Stop Phase 2 removal of `claude-question-savings.mjs` if an active automation on `host_0000000002` still invokes it.
  - Stop if removing any of the 5 `pnpm.overrides` changes resolved package versions in `pnpm-lock.yaml` unexpectedly (inspect `git diff pnpm-lock.yaml`).
