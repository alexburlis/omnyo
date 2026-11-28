# RF-005: Retire BB-to-Omnyo Bulk Source Rename Tooling (`scripts/omnyo-*`)

## 1. Rank & Disposition

- **Rank**: `#5` (sole still-open card from the Nov 26 Audit of Record — carried forward from AoR `RF-003` / WF `RF-012`)
- **Disposition**: **`conditional`** — gated on confirming that no further automated bulk BB-to-Omnyo source-tree rename imports are planned (recent upstream backports in commit `5d575187b6` and `docs/upstream-credits.md` are curated cherry-picks rather than bulk automated renames).
- **Evidence Confidence**: **High** (verified zero callers outside itself and its own 11 tests; critical safeguard verified against `omnyo-private-sdk-artifact.test.mjs`).

## 2. Context & Evidence

- **Exact Scope (24 files / 9,311 LOC)**:
  - **`scripts/` (13 files / 6,349 LOC)**:
    - `scripts/omnyo-source-map.mjs` (1,711L)
    - `scripts/omnyo-rename.mjs` (1,119L)
    - `scripts/omnyo-rename/selectors.mjs` (870L)
    - `scripts/omnyo-renderer-map.mjs` (439L)
    - `scripts/omnyo-copy-map.mjs` (412L)
    - `scripts/omnyo-embedded-source-map.mjs` (392L)
    - `scripts/omnyo-guide-map.mjs` (296L)
    - `scripts/omnyo-environment-map.mjs` (280L)
    - `scripts/omnyo-runtime-path-map.mjs` (231L)
    - `scripts/omnyo-inventory.mjs` (206L)
    - `scripts/omnyo-wire-map.mjs` (167L)
    - `scripts/omnyo-rename/README.md` (129L — cites `docs/omnyo-migration/rename-rules.json`, which no longer exists in the repo!)
    - `scripts/omnyo-rename/selected-path-edges.mjs` (97L)
  - **`packages/scripts/test/` (11 files / 2,962 LOC)**:
    - `omnyo-rename.test.mjs` (1,164L), `omnyo-source-map.test.mjs` (879L), `omnyo-copy-map.test.mjs` (245L), `omnyo-environment-map.test.mjs` (111L), `omnyo-sdk-consumer-map.test.mjs` (111L), `omnyo-selected-path-edges.test.mjs` (104L), `omnyo-guide-map.test.mjs` (92L), `omnyo-inventory.test.mjs` (82L), `omnyo-renderer-map.test.mjs` (75L), `omnyo-embedded-source-map.test.mjs` (67L), `omnyo-wire-map.test.mjs` (32L).
- **Zero Production/Build/CI Callers**: Not referenced in root `package.json`, `turbo.json`, `packages/scripts/package.json`, or any runtime code.
- **Drift & Friction**: These maps hardcode legacy file paths that constantly drift as files are retired (e.g., `omnyo-renderer-map.mjs:403,405` references `WebViewSpikeScreen` and `plugins/agent-annotations/smoke-design.mjs`; `omnyo-selected-path-edges.test.mjs:64` references dead `SkillsCollection.tsx`).
- **CRITICAL SAFEGUARD (DO NOT DELETE)**:
  - **`packages/scripts/test/omnyo-private-sdk-artifact.test.mjs` (618L)** is **NOT** part of `omnyo-rename`! It actively tests `packages/plugin-sdk/scripts/private-artifact.mjs`. **MUST BE RETAINED.**

## 3. Proposed End State & Preservation Argument

- Delete all 13 `scripts/omnyo-*` files and all 11 rename test files in `packages/scripts/test/`, keeping `packages/scripts/test/omnyo-private-sdk-artifact.test.mjs` intact.
- **Preservation Argument**: Zero runtime, build, CLI, desktop, server, mobile, or plugin behavior depends on bulk source-rename scripts. If a historical rename script is ever needed again, it remains permanently recoverable from Git history (`c4c29aa42e`).

## 4. Expected Gain & Cost

- **Code Reduction**: **−24 files / −9,311 LOC** (eliminates 11 slow/unrelated test suites from `packages/scripts` test runs and stops rename-map path churn during refactors like `RF-007`, `RF-010`, `RF-023`).
- **Effort**: **Low** (< 30 minutes).
- **Risk**: **Low** (zero runtime coupling once owner confirms no further bulk BB tree renames).

## 5. Ordered Execution Steps

1. **Decision Checkpoint**: Confirm with the repo owner that the private BB->Omnyo bulk source-rename phase is complete and future upstream syncs will be standard git cherry-picks.
2. **Verify Zero Unexpected Callers**: Run `rg "omnyo-(rename|source-map|renderer-map|copy-map|embedded-source-map|guide-map|environment-map|runtime-path-map|inventory|wire-map)"` across the repo to confirm no new references were added since `c4c29aa42e`.
3. **Delete the 13 `scripts/omnyo-*` files** and the `scripts/omnyo-rename/` directory.
4. **Delete ONLY the 11 named `packages/scripts/test/omnyo-*.test.mjs` files** — explicitly verifying `packages/scripts/test/omnyo-private-sdk-artifact.test.mjs` remains untouched!
5. **Checkpoint**: Run `@omnyo/scripts` build, typecheck, and test suites (including explicitly verifying `omnyo-private-sdk-artifact.test.mjs` still runs and passes).

## 6. Verification & Acceptance Criteria

- `test -f packages/scripts/test/omnyo-private-sdk-artifact.test.mjs` exits 0.
- `pnpm --filter @omnyo/scripts build`
- `pnpm --filter @omnyo/scripts typecheck`
- `pnpm --filter @omnyo/scripts test` (verify `omnyo-private-sdk-artifact.test.mjs` executes and passes).
- `pnpm format:check`

## 7. Rollback & Stop Conditions

- **Rollback**: Single `git revert` restores all 24 files intact.
- **Stop Conditions**:
  - Stop if the private migration plan still schedules another automated bulk tree rename from upstream `get-bb/bb`.
  - Stop if `omnyo-private-sdk-artifact.test.mjs` is accidentally staged for deletion.
