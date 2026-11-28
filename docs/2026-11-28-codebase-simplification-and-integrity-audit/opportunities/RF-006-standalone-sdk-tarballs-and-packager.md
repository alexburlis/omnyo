# RF-006: Replace 26 Stale SDK `.tgz` Tarballs, 26 Lockfiles & 14 Fragmented Standalone Packagers

## 1. Rank & Disposition

- **Rank**: `#6` (eliminates 26.86 MiB binary Git bloat, 57.1K lockfile LOC, 10-way SDK version skew, and broken runtime packaging)
- **Disposition**: **`conditional`** — gated on owner decision to either (a) bring `standalone-plugins/*` into a workspace/shared-SDK contract inside the monorepo (generating standalone `.tgz` bundles on demand at export/release time), or (b) publish `@omnyo/plugin-sdk` to npm and reference a published semver range. Consolidating the 14 fragmented packaging/install scripts into a manifest-driven `standalone-plugins/package-runtime.mjs` is **ready immediately** (and fixes an active bug where the shared packager crashes on 8/26 plugins and drops `host.js` on 9/9 host-bearing plugins).
- **Evidence Confidence**: **High** (all 26 tarballs, 26 lockfiles, and 14 scripts inspected at implementation depth in Lanes 7, 9, and 10).

## 2. Context & Evidence

- **26 Opaque Binary SDK Tarballs in Git (`26.86 MiB` / `28,162,827` bytes)**:
  - Every `standalone-plugins/<name>/vendor/omnyo-plugin-sdk-*.tgz` commits a ~1.05 MiB binary tarball directly to Git.
  - Across the 26 plugins, tarballs span **10 distinct stale SDK builds — ZERO match core `packages/plugin-sdk` (`0.6.59`)**:
    - `0.6.46-3b89f84383f5` (12 plugins), `0.6.46-510c24583342` (`desktop-helper`), `0.6.47` (`stats`), `0.6.51` (`glance`), `0.6.52` (6 plugins), `0.6.53` (`chat-topics`), `0.6.54` (`chief`), `0.6.55` (`canvas`), `0.6.56` (`state-machines`), `0.6.57` (`sentry`).
- **26 Separate `pnpm-lock.yaml` Files (`57,139` lines)**:
  - `12.4%` of all text lines in `standalone-plugins/` are duplicated lockfiles driving **46 external dependency version drifts** (4 TypeScript majors `5.7`–`7.0.2`, 5 Oxlint versions, 5 Vitest configs including `"vitest": "latest"` in `sentry`, and conflicting duplicate `hono` overrides in `inline-ui`). See [`ISS-024`](../incidental-findings.md#iss-024--26-standalone-plugins-excluded-from-workspace-ci-lint-typecheck-and-sdk-sync-with-broken-shared-packager).
- **14 Fragmented Runtime Packager & Installer Scripts (`2,284` LOC)**:
  - Root `standalone-plugins/package-runtime.mjs` (117L) hardcodes `["server.js", "server.meta.json", "app.js", "app.css", "app.meta.json"]`, mandatory `skills/`, and mandatory `PLUGIN_OVERVIEW.md`, while **never packaging `host.js` / `host.meta.json`**.
  - As a result, it crashes on **8/26 plugins** and silently breaks host entrypoints on **all 9 host-bearing plugins** (`desktop-helper`, `fastloop`, `leftover-processes`, `local-voice`, `project-actions`, `sentry`, `skill-discovery`, `state-machines`, `workspace-github`).
  - To work around this, plugins forked **5 separate `scripts/package-runtime.mjs`** copies (668L: `canvas`, `chime`, `leftover-processes`, `sentry`, `workspace-github`) and **8 separate `scripts/install-runtime.mjs`** copies (1,499L: `canvas`, `chat-topics`, `chime`, `glance`, `leftover-processes`, `sentry`, `tidy`, `workspace-github`).
- **Counterevidence Checked**: `standalone-plugins/README.md` documents the historical reason for out-of-workspace packaging (formerly a separate `omnyo-plugins` repository). However, all 26 plugins now live in the same monorepo as `packages/plugin-sdk` (`apps/server/src/services/plugins/plugin-consolidations.ts:56` already recognizes `omnyo/tree/HEAD/standalone-plugins/*`).

## 3. Proposed End State & Preservation Argument

1. **Manifest-Driven Shared Packager & Installer (Immediate)**:
   - Upgrade `standalone-plugins/package-runtime.mjs` to inspect each plugin's `package.json` (`omnyo.entries`: `server`, `app`, `host`, plus declared optional `skills/` / `PLUGIN_OVERVIEW.md` / native helper assets via a tiny per-plugin `runtimeFiles` declaration where needed), and add one shared `standalone-plugins/install-runtime.mjs`.
   - Delete all **13** per-plugin `scripts/{package,install}-runtime.mjs` forks (preserving any plugin-specific native build hooks like `local-voice/scripts/build-helper.mjs` or `fastloop/scripts/prepare-runtime.mjs`).
2. **SDK Tarball & Lockfile Unification (Owner-Gated)**:
   - **Option A (Workspace Member + On-Demand Standalone Export)**: Add `standalone-plugins/*` (or a dedicated workspace group) to `pnpm-workspace.yaml` referencing `"@omnyo/plugin-sdk": "workspace:*"` (matching `examples/plugins/*` and `plugins/*`), delete the 26 binary `.tgz` tarballs and 26 separate lockfiles, and let `package-runtime.mjs` / an `export-standalone` script pack `@omnyo/plugin-sdk` on demand if a plugin is ever shipped as an external standalone repo.
   - **Option B (Published npm SDK)**: Publish `@omnyo/plugin-sdk` to npm and replace all 26 `file:vendor/omnyo-plugin-sdk-*.tgz` references with semver ranges, deleting the 26 binary tarballs from Git.

**Preservation Argument**: Every standalone plugin's built runtime tarball (`dist/` output consumed by `omnyo plugin install`) contains the exact same or strictly repaired (`host.js` included!) runtime bundle, with zero change to plugin behavior or UI.

## 4. Expected Gain & Cost

- **Code & Bloat Reduction**: **−26.86 MiB** binary Git bloat, **−57,139 lockfile LOC** (Option A), **−2,167 LOC** across 13 duplicated packaging/install scripts, and brings all 26 standalone plugins onto live `@omnyo/plugin-sdk@0.6.59` typechecking.
- **Effort**: **Medium** (1–2 days: 0.5 day for unified manifest-driven packager; 1–1.5 days to align any minor `0.6.46` -> `0.6.59` SDK type diffs across the 26 plugins).
- **Risk**: **Medium** (upgrading 12 plugins from SDK `0.6.46` to `0.6.59` may surface minor breaking type adjustments — must run each plugin's typecheck + unit tests).

## 5. Ordered Execution Steps

1. **Step 1 (Manifest-Driven Packager — Zero Gate)**: Upgrade `standalone-plugins/package-runtime.mjs` to derive artifact sets from `package.json` (`omnyo.entries`, optional `skills/`, `PLUGIN_OVERVIEW.md`, declared extra runtime files), add shared `standalone-plugins/install-runtime.mjs`, and verify byte-for-byte/structural equivalence of packaged outputs for `canvas`, `chime`, `leftover-processes`, `sentry`, and `workspace-github`.
2. **Checkpoint 1**: Delete the 13 redundant per-plugin `scripts/{package,install}-runtime.mjs` files and verify packaging succeeds on all 26 plugins (including all 9 host-bearing plugins).
3. **Decision Checkpoint**: Confirm Option A (monorepo workspace + on-demand standalone export) vs Option B (published npm `@omnyo/plugin-sdk`).
4. **Step 2 (SDK & Lockfile Migration)**: Update `standalone-plugins/*/package.json` to drop `file:vendor/omnyo-plugin-sdk-*.tgz`, delete all 26 `vendor/*.tgz` binaries (and 26 `pnpm-lock.yaml` under Option A), pin `sentry`'s 5 `"latest"` devDeps (`ISS-022`), and resolve any SDK `0.6.46`->`0.6.59` type errors.
5. **Checkpoint 2**: Run `typecheck`, `test`, and `package-runtime.mjs` across all 26 standalone plugins + update `standalone-plugins/README.md`.

## 6. Verification & Acceptance Criteria

- For every surviving plugin in `standalone-plugins/*`:
  - `node standalone-plugins/package-runtime.mjs --plugin <name>` succeeds (including host-bearing plugins, verifying `host.js` is packaged when `omnyo.entries.host` is declared).
  - Plugin `pnpm typecheck` and `pnpm test` pass against `@omnyo/plugin-sdk@0.6.59`.
- `git ls-files 'standalone-plugins/*/vendor/*.tgz'` returns empty.
- Under Option A: `pnpm install --frozen-lockfile` succeeds at root and `pnpm typecheck` covers `standalone-plugins/*`.

## 7. Rollback & Stop Conditions

- **Rollback**: Step 1 and Step 2 are separate PRs; reverting either restores the prior packager scripts or vendored tarballs cleanly.
- **Stop Conditions**:
  - Stop Step 2 if upgrading any standalone plugin from SDK `0.6.46` to `0.6.59` requires behavior-changing runtime redesign rather than mechanical type alignment — fix that plugin in a dedicated PR first.
  - Stop Option A if external consumers `git clone` individual subdirectories via sparse-checkout and run `pnpm install` without access to the root workspace (use Option B instead).
