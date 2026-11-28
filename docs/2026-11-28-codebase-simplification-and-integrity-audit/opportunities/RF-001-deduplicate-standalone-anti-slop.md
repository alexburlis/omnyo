# RF-001: Deduplicate 24× Vendored `tools/oxlint/anti-slop` Trees in `standalone-plugins/`

## 1. Rank & Disposition

- **Rank**: `#1` (highest raw file/line deduplication opportunity across the repository)
- **Disposition**:
  - `standalone-plugins/quiet-notifications/tools/oxlint/anti-slop/upstream-pristine.tar.gz` (33.8 KB) and ad-hoc duplicate provenance metadata files: **`verified removable`** (immediately safe; subsumed if [`RF-011`](RF-011-retire-quiet-notifications-and-reconcile-github-plugins.md) deletes `quiet-notifications`).
  - **24 duplicated `standalone-plugins/*/tools/oxlint/anti-slop/**` directories (970 text files / 107,414 LOC)**: **`conditional`** — gated on an explicit owner decision regarding the out-of-repo standalone lint contract documented in [`standalone-plugins/README.md`](../../../standalone-plugins/README.md).
- **Evidence Confidence**: **High** (byte-for-byte SHA-256 diff verified across root + all 24 copies + `upstream-pristine.tar.gz` by Lane 7, Lane 9, and Red-Team Verifier V4).
- **Overlap Warning**: **2 of the 24 copies (~8,950 LOC / 82 files)** live inside `standalone-plugins/quiet-notifications` and `standalone-plugins/needs-you` (tracked in [`RF-011`](RF-011-retire-quiet-notifications-and-reconcile-github-plugins.md)). Do not double-count.

## 2. Context & Evidence

- Root `tools/oxlint/anti-slop/` contains **40 files / 4,629 lines**, with 38/38 files matching `source-manifest.json` SHA-256 hashes.
- When the 26 formerly external plugins were imported into `standalone-plugins/` (commits `82821e6826` + `10ee6f3dbf`), **24 of 26** standalone plugins brought full vendored copies of `tools/oxlint/anti-slop/`:
  - **Total footprint**: **971 files** (970 text files + 1 binary `upstream-pristine.tar.gz` of 33,840 bytes) = **107,414 lines** (`23.4%` of all text lines in `standalone-plugins/`, and ~7% of total repo production LOC).
  - The remaining 2 standalone plugins (`standalone-plugins/chime` and `standalone-plugins/workdesk`) have neither `.oxlintrc.json` nor `tools/oxlint/anti-slop` and define no `lint` script.
- **Byte-for-byte parity**: `diff -rq` excluding provenance/metadata files proves **zero byte differences in any `.ts` rule or vendor source file** across all 24 copies and root `tools/oxlint/anti-slop/`. Differences are strictly 9 fragmented provenance filenames (`LICENSE`, `UPSTREAM.md`, `package.json`, `pristine-manifest.json`, `SOURCE-SHA256.txt`, `PRISTINE.json`, `UPSTREAM.sha256`, `PRISTINE.sha256`, `source-snapshot.json`, `upstream-pristine.tar.gz`).
- **Critical Counterevidence (Why `conditional`)**:
  - `standalone-plugins/README.md:3-6` states: _"Each folder here is an Omnyo plugin that builds on its own, outside the pnpm workspace... and runs its own lint, format, typecheck and tests."_
  - All 24 `.oxlintrc.json` files specify `"specifier": "./tools/oxlint/anti-slop/index.ts"`. Simply repointing them to `"../../tools/oxlint/anti-slop/index.ts"` works inside this monorepo, **but breaks standalone `pnpm lint` if a plugin directory is copied out of the monorepo**.
  - `anti-slop` is strictly a dev-time linter — `package-runtime.mjs` never copies `tools/` into built plugin runtime bundles.

## 3. Proposed End State & Preservation Argument

Choose one of two explicit owner options:

- **Option A (In-Repo Monorepo Reference — Fastest)**: Update `standalone-plugins/README.md` to document that standalone plugins share root `tools/oxlint/anti-slop/` while hosted in this monorepo (and re-vendor via `install-anti-slop` only if exported standalone), repoint all 24 (and optionally add `.oxlintrc.json` to `chime` & `workdesk`) to `"../../tools/oxlint/anti-slop/index.ts"`, and delete all 24 `standalone-plugins/*/tools/oxlint/anti-slop/` trees.
- **Option B (Published/Shared Dev Package — Preserves Out-of-Repo Standalone Lint)**: Publish `anti-slop` (or a thin internal/npm dev package) and reference it via `devDependencies` in each standalone plugin's `package.json` + `.oxlintrc.json`, deleting all 24 vendored source trees while keeping out-of-repo `pnpm lint` 100% intact.

**Preservation Argument**: Every standalone plugin continues running the exact same 19 active anti-slop Oxlint rules (`0` rules added, removed, or relaxed). Built plugin runtime artifacts (`dist/`, `server.js`, `app.js`, `host.js`) are untouched byte-for-byte.

## 4. Expected Gain & Cost

- **Code / Repo Reduction**: **−971 files / −107,414 LOC** (net **−889 files / −98,464 LOC** if `RF-011` deletes `quiet-notifications` and `needs-you` first) + removes 33.8 KB binary `upstream-pristine.tar.gz`.
- **Maintenance & Search Gain**: Eliminates 24× noise in ripgrep/IDE/LLM code searches and guarantees anti-slop rule upgrades happen in one place (`tools/oxlint/anti-slop/`) instead of 25 places.
- **Effort**: **Low** (1–2 hours for Option A; half-day for Option B).
- **Risk**: **Low** (dev-time linter only; zero runtime/production impact).

## 5. Ordered Execution Steps

1. **Immediate Zero-Gate Step**: Delete `standalone-plugins/quiet-notifications/tools/oxlint/anti-slop/upstream-pristine.tar.gz` (or complete [`RF-011`](RF-011-retire-quiet-notifications-and-reconcile-github-plugins.md) Phase 1 to delete `quiet-notifications` entirely).
2. **Decision Checkpoint**: Confirm Option A (monorepo relative specifier + README update) vs Option B (packaged devDependency) with repo owner.
3. **Update `.oxlintrc.json` across the 24 standalone plugins**:
   - For Option A: change `"specifier": "./tools/oxlint/anti-slop/index.ts"` to `"../../tools/oxlint/anti-slop/index.ts"` and update `standalone-plugins/README.md` to explain the shared root linter contract.
   - For Option B: add the shared package to each `package.json` `devDependencies` and point `.oxlintrc.json` to the package specifier.
4. **Checkpoint 1**: Run `pnpm lint` inside 2 representative standalone plugins (e.g., `standalone-plugins/canvas` and `standalone-plugins/branch-tree`) before deleting the vendored trees to verify Oxlint resolves the new specifier cleanly.
5. **Delete all 24 `standalone-plugins/*/tools/oxlint/anti-slop/` directories** (and empty `tools/oxlint/` / `tools/` parent directories where nothing else resides).
6. **Checkpoint 2**: Verify `pnpm lint` passes across all 24 standalone plugins and root checks stay green.

## 6. Verification & Acceptance Criteria

- In each of the 24 standalone plugins (e.g., `for d in standalone-plugins/*; do [ -f "$d/.oxlintrc.json" ] && (cd "$d" && pnpm lint); done`): exit 0 with identical rule enforcement (test by temporarily introducing a known `anti-slop` violation in one plugin and confirming Oxlint flags it, then revert).
- Root hygiene checks:
  - `pnpm format:check`
  - `pnpm lint`
- Confirm `git ls-files 'standalone-plugins/*/tools/oxlint/anti-slop/**'` returns empty.

## 7. Rollback & Stop Conditions

- **Rollback**: Purely dev-tooling change; `git revert` restores all 24 vendored directories and `.oxlintrc.json` specifiers cleanly with zero runtime/data migration impact.
- **Stop Conditions**:
  - Stop if an external distribution workflow copies raw `standalone-plugins/<name>` folders outside this repository and requires offline `pnpm lint` without npm access — switch from Option A to Option B or defer.
  - Stop if any standalone plugin's Oxlint version (`1.85.0`–`1.88.0`) fails to load root `tools/oxlint/anti-slop/index.ts` due to an Oxlint plugin API mismatch (align Oxlint version first; see [`ISS-024`](../incidental-findings.md#iss-024--26-standalone-plugins-excluded-from-workspace-ci-lint-typecheck-and-sdk-sync-with-broken-shared-packager)).
