# RF-009: Delete Dead `@parcel/watcher` Subprocess Backend, 9th Daemon Bundle & `CatalogCache` Self-Watch

## 1. Rank & Disposition

- **Rank**: `#9` (highest-leverage zero-gate infrastructure & build deletion on `origin/main`)
- **Disposition**:
  - `packages/host-watcher/src/parcel-subprocess/*` + `real-parcel-watcher.ts` + `omnyo-parcel-watcher-child.mjs` bundle + `CatalogCache` self-watching mode: **`verified removable`** (with lockstep launcher/manifest/test-hook updates verified by Red-Team Verifier V4).
  - **`@parcel/watcher` dependency**: **`RETAIN`** (actively imported directly by `apps/host-daemon/src/workspace-observer-child.ts:2,39` and fallback `parcel-watcher-backend.ts:44`).
- **Evidence Confidence**: **High** (verified zero runtime callers across macOS, Linux, Windows, and WSL2 by Lane 2 & Red-Team Verifier V4).

## 2. Context & Evidence

### Part A — Dead `parcel-subprocess/*` & 9th Daemon Child Bundle (3,102 LOC)

- `createSubprocessParcelWatcherBackend` (`packages/host-watcher/src/parcel-watcher-backend.ts:106`, re-exported at `src/index.ts:14`) has **ZERO callers anywhere in the repository** (not even unit tests).
- `disposeParcelWatcherBackend` (`parcel-watcher-backend.ts:135`) is called only by `packages/host-watcher/test/{parcel-watcher-proxy,root-recovery-benchmark}.test.ts`.
- `real-parcel-watcher.ts` (4L) is imported only by `parcel-child-entry.ts:2` and `test/fixtures/parcel-recovery-benchmark-child.ts:7`.
- Production watcher isolation moved entirely to `apps/host-daemon/src/workspace-observer-child.ts` (which imports `@parcel/watcher` directly and registers it via `setParcelWatcherBackend`).
- **Exact Footprint**: **913L prod src** (`parcel-subprocess/*.ts` 909L + `real-parcel-watcher.ts` 4L) + **2,189L tests/fixtures** (`parcel-watcher-proxy.test.ts` 897L, `fork-channel.test.ts` 112L, `root-recovery-benchmark.test.ts` 1,056L, `parcel-recovery-benchmark-child.ts` 124L) = **3,102L** (+ ~40L in `parcel-watcher-backend.ts` and build manifests).
- **CRITICAL Lockstep Touchpoints Caught by V4**: Even though nothing spawns `omnyo-parcel-watcher-child.mjs`, removing it without updating **all** of these breaks builds and `omnyo-app` startup assertions:
  - `packages/omnyo-app/src/launcher.ts:2394` (`requiredHostDaemonArtifactPaths` asserts `omnyo-parcel-watcher-child.mjs` exists at startup!)
  - `apps/host-daemon/scripts/bundle-manifest.mjs:90-100`
  - `packages/omnyo-app/scripts/build-host.mjs:33`, `packages/omnyo-app/scripts/build-host-artifact.mjs:54`, `packages/omnyo-app/package.json:49`
  - Test/fixture expectations: `packages/omnyo-app/test/{startup-runtime-record,host-daemon-startup,build-host-artifact,index}.test.*`, `apps/server/test/app/omnyo-app-artifact*.test.ts`, `apps/host-daemon/src/server-move/test-fixture.ts:448`, `tests/qa/worker-update-checkpoint/proof.mjs:317-318`.

### Part B — Unused `CatalogCache` Self-Watching Mode (~250L src + test updates)

- `packages/host-watcher/src/catalog-cache.ts` (636L) maintains two modes: observation-only mode (fed by `apps/host-daemon/src/catalog-watch-owner.ts`, 318L) and a legacy self-owned watcher mode (~250L of duplicate subscription/debounce/restart state).
- **Production path**: `apps/host-daemon/src/start-host-daemon.ts:184` invokes `createHostDaemonApp` without `options.hostWatcher`, so `apps/host-daemon/src/app.ts:756-760` constructs `IsolatedCommandMetadataCatalog`, whose child `apps/host-daemon/src/workspace-read-child.ts:37` runs `new CommandMetadataCatalog({ mode: "observation-only" })`.
- **Overlooked Test-Injection Branch Caught by V4**: `apps/host-daemon/src/app.ts:761-763` falls back to `new CommandMetadataCatalog(hostWatcher, ...)` whenever a test injects `options.hostWatcher` (`plugin-host-manager.test.ts`, `app.test.ts`, `command-metadata.test.ts:25,138,325`, `packages/host-watcher/test/catalog-cache.test.ts` [741L]). Update that test-injection path to wire `CatalogWatchOwner` + observation-only `CatalogCache` so tests exercise the exact production architecture.

## 3. Proposed End State & Preservation Argument

- `packages/host-watcher` retains `workspace-observer-child`, `setParcelWatcherBackend`, default `@parcel/watcher` fallback, and observation-only `CatalogCache`, while dropping all dead subprocess IPC code and the 9th esbuild daemon child bundle (`omnyo-parcel-watcher-child.mjs`).
- Keep `@parcel/watcher` in `package.json`, `apps/host-daemon/package.json`, `packages/omnyo-app/package.json`, `scripts/build-utils.mjs`, and `apps/desktop/scripts/prepare-native-modules.cjs`.
- **Preservation Argument**: Production watcher behavior, crash isolation (`workspace-observer-child.ts`), and catalog cache invalidation (`CatalogWatchOwner` -> `CatalogCache`) remain 100% identical across macOS, Linux, WSL2, and Windows; test harnesses now align with production instead of exercising a separate watcher codepath.

## 4. Expected Gain & Cost

- **Code & Build Reduction**: **−3,102 LOC** (`parcel-subprocess` + tests) + **−250L src** (`CatalogCache` self-watch), **1 fewer esbuild child bundle** compiled, copied, packaged, and verified on every daemon startup.
- **Effort**: **Low–Medium** (half-day; mechanical lockstep across `host-watcher`, `host-daemon`, and `omnyo-app`).
- **Risk**: **Low** (all packaging touchpoints explicitly enumerated above).

## 5. Ordered Execution Steps

1. **Step 1 (Remove `parcel-subprocess` & 9th Bundle in Lockstep)**:
   - Delete `packages/host-watcher/src/parcel-subprocess/*`, `packages/host-watcher/src/real-parcel-watcher.ts`, and their dead tests/fixtures (`parcel-watcher-proxy.test.ts`, `fork-channel.test.ts`, `root-recovery-benchmark.test.ts`, `parcel-recovery-benchmark-child.ts`).
   - Remove `createSubprocessParcelWatcherBackend` / `disposeParcelWatcherBackend` from `packages/host-watcher/src/parcel-watcher-backend.ts` and `src/index.ts` (keep `setParcelWatcherBackend` and default `@parcel/watcher` import).
   - Remove `omnyo-parcel-watcher-child.mjs` from `apps/host-daemon/scripts/bundle-manifest.mjs:90-100`, `packages/omnyo-app/src/launcher.ts:2394`, `packages/omnyo-app/scripts/build-host.mjs:33`, `packages/omnyo-app/scripts/build-host-artifact.mjs:54`, `packages/omnyo-app/package.json:49`, and the enumerated test/fixture assertions.
2. **Checkpoint 1**: Run `@omnyo/host-watcher`, `@omnyo/host-daemon`, `omnyo-app`, and `@omnyo/server` artifact tests.
3. **Step 2 (Remove `CatalogCache` Self-Watching Mode)**:
   - Update `apps/host-daemon/src/app.ts:756-763` and `command-metadata.ts:34-45` so test-injected `options.hostWatcher` feeds observation-only `CommandMetadataCatalog` via `CatalogWatchOwner` (matching production).
   - Strip self-watching subscription/restart state from `packages/host-watcher/src/catalog-cache.ts` and migrate `packages/host-watcher/test/catalog-cache.test.ts` + `apps/host-daemon` `command-metadata.test.ts` / `app.test.ts` / `plugin-host-manager.test.ts`.
4. **Checkpoint 2**: Verify full watcher, host-daemon, and `omnyo-app` build & test suites pass.

## 6. Verification & Acceptance Criteria

- `pnpm --filter @omnyo/host-watcher typecheck && pnpm --filter @omnyo/host-watcher test`
- `pnpm --filter @omnyo/host-daemon build && pnpm --filter @omnyo/host-daemon typecheck && pnpm --filter @omnyo/host-daemon test`
- `pnpm --filter omnyo-app build && pnpm --filter omnyo-app typecheck && pnpm --filter omnyo-app test`
- `pnpm --filter @omnyo/server test -- test/app/omnyo-app-artifact`
- `rg "omnyo-parcel-watcher-child|createSubprocessParcelWatcherBackend" apps/ packages/ plugins/` returns 0 hits.

## 7. Rollback & Stop Conditions

- **Rollback**: Step 1 and Step 2 are independent, cleanly revertible commits.
- **Stop Conditions**:
  - Stop immediately if any packaging smoke test (`omnyo-app` launcher or server artifact validation) still references `omnyo-parcel-watcher-child.mjs` — fix the missed manifest entry before proceeding (and consider following up with [`RF-019`](RF-019-deduplicate-host-config-and-contract-definitions.md) to single-source the daemon artifact list!).
  - Do NOT remove `@parcel/watcher` from `package.json` or `prepare-native-modules.cjs`.
