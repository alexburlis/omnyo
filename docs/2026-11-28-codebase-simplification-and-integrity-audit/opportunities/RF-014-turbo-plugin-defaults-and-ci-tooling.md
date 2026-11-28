# RF-014: Replace 94 Hand-Copied `turbo.json` Plugin Tasks & Resolve 16 Orphaned CI Scripts

## 1. Rank & Disposition

- **Rank**: `#14` (high-payoff build-graph simplification & active cache-correctness fix)
- **Disposition**:
  - **Phase 1 — `verified removable` structural refactor (`turbo.json`, 58 KB / 1,706 LOC -> ~1,040 LOC)**: Replace **94 hand-copied per-plugin `#typecheck` and `#test` entries** with package-local `plugins/*/turbo.json` (`"extends": ["//"]`) or a generated/validated convention, fix 7 missing plugin `#test` deps + missing `browser-automation#typecheck` + stale deleted `provider-acp` entries + missing cache inputs/outputs (`tools/oxlint/**`, `scripts/lib/semantic-comment.mjs`, `.vitest-report/**`).
  - **Phase 2 — `conditional` (16 orphaned GitHub Actions CI scripts & tests = 2,394 LOC)**: Decide whether to restore `.github/workflows/ci.yml` (strongly recommended per [`ISS-005`](../incidental-findings.md#iss-005--missing-public-ci-pnpm-lint-skipping-55106-workspace-packages-8-orphaned-script-suites-and-2-broken-workspace-test-suites)) consuming the viable subset (`plan-ci.mjs`, `ci-test-shards.json`, `check-source-nul.mjs`, `prune-turbo-cache.mjs`), OR delete/move all 16 orphaned scripts out of the public repo.
- **Evidence Confidence**: **High** (all 1,706 lines of `turbo.json` and all 16 CI scripts read line-by-line by Lane 8).

## 2. Context & Evidence

### Phase 1 — `turbo.json` Bloat & Active Drift

- `turbo.json` is **58,187 bytes / 1,706 lines / 183 task keys**.
- **94 keys** are near-identical copy-pasted `omnyo-plugin-*#typecheck` and `omnyo-plugin-*#test` blocks differing only in package name, created solely to add `dependsOn: ["@omnyo/plugin-sdk#build:types"]` / `["@omnyo/plugin-sdk#build"]` and `$TURBO_ROOT$/packages/plugin-sdk/src/**` inputs (because forkable plugins intentionally avoid workspace `devDependencies` on internal packages).
- **Concrete Drift Verified at `HEAD` (`c4c29aa42e`)**:
  1. `omnyo-plugin-browser-automation#typecheck` is **missing** (no `dependsOn: ["@omnyo/plugin-sdk#build:types"]`).
  2. **7 plugins are missing `#test` entries**: `browser-automation`, `connect`, `environment-git-worktree`, `environment-project-checkout`, `environment-temporary-copy`, `omnyo-account`, `storage-retention` (causing clean-checkout test failures if `plugin-sdk` is unbuilt).
  3. **Stale deleted `provider-acp` entries** remain at `turbo.json:626-628,1457-1466` (and `@omnyo/provider-parity#test` lists deleted `$TURBO_ROOT$/plugins/provider-acp/{package.json,tsconfig.json}`).
  4. **Missing `"lint"` inputs**: `turbo.json:411-422` includes `$TURBO_ROOT$/scripts/oxlint-plugin.mjs` and `.oxlintrc*.json`, but **omits** `$TURBO_ROOT$/tools/oxlint/**` and `$TURBO_ROOT$/scripts/lib/semantic-comment.mjs` (causing stale cache hits when anti-slop rules change!).
  5. **Missing `"test"` outputs**: `turbo.json` `"test"` omits `.vitest-report/**`, silently corrupting `executedTests` in `scripts/test-modes.mjs` verification receipts on Turbo cache hits (`ISS-028`).
  6. `packages/scripts/test/bundled-plugin-tasks.test.mjs` only checks a subset of bundled plugins, missing the 7 omitted plugins and stale entries.

### Phase 2 — 16 Orphaned GitHub Actions CI Scripts (2,394 LOC)

- **No `.github/` directory exists** in this repository.
- **12 scripts (1,412L)**: `scripts/plan-ci.mjs` (215L — references deleted `docs/ci-performance.md`, `docs/windows-ci.md`, `docs/debugging-and-qa.md`, `docs/filing-issues.md`), `scripts/ci-test-shards.json` (170L), `scripts/check-actions-cache-usage.mjs` (27L), `scripts/cleanup-actions-caches.mjs` (71L), `scripts/report-ci-health.mjs` (50L), `scripts/ci-comparison-base.mjs` (27L), `scripts/ci-dependencies-changed.mjs` (25L), `scripts/check-source-nul.mjs` (32L), `scripts/prepare-nightly-version.mjs` (81L), `scripts/prune-turbo-cache.mjs` (190L), `scripts/lib/actions-cache.mjs` (178L — references Blacksmith CI), `scripts/lib/ci-health.mjs` (346L — hardcodes upstream `ci.yml` job names).
- **4 tests (982L)** in `packages/scripts/test/`: `actions-api.test.mjs` (185L), `ci-health.test.mjs` (205L), `ci-selection.test.mjs` (341L), `ci-performance.test.mjs` (251L — note part of `ci-performance.test.mjs` validates `turbo.json`; retain that portion!).

## 3. Proposed End State & Preservation Argument

- **Phase 1**:
  - Replace the 94 hand-copied plugin entries in root `turbo.json` using either (a) Turborepo's native `plugins/*/turbo.json` package configurations (`"extends": ["//"]`, verified by an expanded `packages/scripts/test/bundled-plugin-tasks.test.mjs` + `scripts/check-plugin-forks.mjs` ignoring `turbo.json` or keeping plugin manifests clean), OR (b) a tiny `scripts/check-turbo-tasks.mjs` test/generator asserting 100% 1:1 parity across all `plugins/*` (and fixing the 7 missing `#test` deps, `browser-automation#typecheck`, `flavors` inputs, stale `provider-acp`, `tools/oxlint/**` lint inputs, and `.vitest-report/**` test outputs).
  - Note: Option (a) shrinks root `turbo.json` by ~660 lines immediately while keeping each forkable plugin's `package.json` 100% free of workspace devDependencies.
- **Phase 2 (owner decision coordinated with `ISS-005`)**:
  - **If restoring `.github/workflows/ci.yml`**: Keep and update `plan-ci.mjs`, `ci-test-shards.json`, `check-source-nul.mjs`, `prune-turbo-cache.mjs`, and delete only dead Blacksmith/upstream-only scripts (`actions-cache.mjs`, `ci-health.mjs`, `check-actions-cache-usage.mjs`, `cleanup-actions-caches.mjs`, `report-ci-health.mjs`).
  - **If CI remains external/private**: Delete all 12 orphaned scripts + 3 pure CI test files (keeping the `turbo.json` assertions inside `ci-performance.test.mjs`).

**Preservation Argument**: Every existing `pnpm build`, `pnpm typecheck`, `pnpm lint`, `pnpm test`, and `pnpm test:full` invocation produces identical task graphs — except previously broken clean-checkout plugin tasks and stale lint/test caches are now strictly accurate.

## 4. Expected Gain & Cost

- **Code Reduction**: **−660 LOC** in root `turbo.json` (Phase 1) + up to **−2,394 LOC** across 16 orphaned CI scripts (Phase 2).
- **Effort**: **Low–Medium** (half-day for Phase 1; 1–2 hours for Phase 2).
- **Risk**: **Low** (verifiable directly via `turbo run ... --dry=json` before/after diff!).

## 5. Ordered Execution Steps

1. **Baseline Dry-Run Capture**: Run `pnpm exec turbo run typecheck --dry=json` and `pnpm exec turbo run test --dry=json` on clean `HEAD` and save task graphs for before/after comparison.
2. **Phase 1 (`turbo.json` Cleanup & Parity Test)**:
   - Remove deleted `omnyo-plugin-provider-acp` entries (L626–628, L1457–1466) and stale `plugins/provider-acp` inputs in `@omnyo/provider-parity#test`.
   - Add missing `$TURBO_ROOT$/tools/oxlint/**` and `$TURBO_ROOT$/scripts/lib/semantic-comment.mjs` to `"lint"` inputs, and `.vitest-report/**` to `"test"` outputs.
   - Migrate the 94 boilerplate per-plugin `#typecheck`/`#test` tasks to package-local `turbo.json` (verifying `scripts/check-plugin-forks.mjs` permits or skips `turbo.json`, and that `plugins/*` don't ship `turbo.json` in packaged runtime bundles), including all 7 previously omitted plugins + `browser-automation`.
   - Expand `packages/scripts/test/bundled-plugin-tasks.test.mjs` to assert 100% 1:1 coverage across all `plugins/*` (failing on any missing or deleted plugin task).
3. **Checkpoint 1**: Diff `turbo run typecheck --dry=json` and `turbo run test --dry=json` against the baseline — confirm zero unintended task drops and verify the 7 omitted plugins now depend on `@omnyo/plugin-sdk#build`.
4. **Decision Checkpoint (Phase 2)**: Decide whether public `.github/workflows/ci.yml` will be restored (`ISS-005`) or whether the 16 orphaned CI scripts should be deleted/moved to private infra. Execute the selected branch while keeping `ci-performance.test.mjs`'s `turbo.json` checks intact.

## 6. Verification & Acceptance Criteria

- `pnpm --filter @omnyo/scripts test` (specifically `bundled-plugin-tasks.test.mjs` and `ci-performance.test.mjs`)
- `pnpm check:plugin-forks`
- `pnpm exec turbo run typecheck --dry=json` & `pnpm exec turbo run test --dry=json` (verify every plugin in `plugins/*` has the right `@omnyo/plugin-sdk` dependency and zero deleted `provider-acp` tasks remain)
- `pnpm --filter omnyo-plugin-browser-automation typecheck && pnpm --filter omnyo-plugin-browser-automation test`
- `pnpm format:check`

## 7. Rollback & Stop Conditions

- **Rollback**: Pure build-config/script changes; `git revert` restores `turbo.json` and CI scripts immediately.
- **Stop Conditions**:
  - Stop Phase 1 if package-local `plugins/*/turbo.json` interferes with `omnyo plugin build` or forkable-plugin tarball packing (verify `package-plugin` excludes `turbo.json`; otherwise use a checked-in generator + `bundled-plugin-tasks.test.mjs` parity check on root `turbo.json`).
  - Do NOT delete `scripts/plan-ci.mjs` or `scripts/ci-test-shards.json` if `.github/workflows/ci.yml` is being restored in `ISS-005`.
