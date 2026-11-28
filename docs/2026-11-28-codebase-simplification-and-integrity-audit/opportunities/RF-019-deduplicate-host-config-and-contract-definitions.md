# RF-019: Deduplicate Host-Daemon Inventory, Service Discovery, 104-Cmd Union, `InputPrefix` & SDK Version Lockstep

## 1. Rank & Disposition

- **Rank**: `#19` (eliminates the #1 manual co-change coupling hotspot in the repo and 5 cross-package contract mirrors)
- **Disposition**: **`verified removable`** (behavior-preserving single-sourcing and type-inference cleanup; also resolves `ISS-035` machine service-file parser drift).
- **Evidence Confidence**: **High** (verified across Lanes 1, 2, 4, 8, and 10, including Git co-change Jaccard analysis over 300 commits).

## 2. Context & Evidence

1. **Top Git Co-Change Lockstep Hotspot (`plugin-sdk-version.ts` <-> `plugin-sdk/package.json`)**:
   - `packages/domain/src/plugin-sdk-version.ts` (12 touches) <-> `packages/plugin-sdk/package.json` (12 touches) have **8 co-changes (Jaccard = 0.50)** across the last 283 non-merge commits. Every SDK patch bump requires a manual synchronized edit in `@omnyo/domain`, triggering cascading rebuilds across 34 `@omnyo/domain` dependents + 61 `@omnyo/plugin-sdk` dependents.
2. **4× Hardcoded Host-Daemon Child-Bundle Inventory**:
   - Identical artifact lists are hand-maintained independently in:
     1. `packages/omnyo-app/scripts/build-host.mjs:31-40` (`hostDaemonFiles`)
     2. `packages/omnyo-app/scripts/build-host-artifact.mjs:50-61` (`daemonFiles`)
     3. `packages/omnyo-app/src/launcher.ts:2371-2422` (`requiredHostArtifactPaths`)
     4. `packages/omnyo-app/package.json:45-55` (`files`)
   - _(Pairs directly with [`RF-009`](RF-009-delete-parcel-watcher-subprocess-and-catalog-watch-mode.md) removing the 9th bundle!)_
3. **2× Drifted Machine Service-File Discovery (`@omnyo/config` vs `apps/host-daemon`)**:
   - `packages/config/src/machine-service.ts` (182L) and `apps/host-daemon/src/server-move/service-definition.ts` (539L) duplicate LaunchAgent plist, systemd user unit, and `<dataDir>/systemd` scanning, `app.omnyo.host-daemon.` / `omnyo-host-daemon-` naming, XML/systemd unescaping, and `OMNYO_DATA_DIR` matching.
   - **Active Drift ([`ISS-035`](../incidental-findings.md#iss-035--remaining-verified-p2-functional-portability-and-performance-bugs))**: `machine-service.ts:51-75` uses naive regexes lacking numeric XML entity decoding and multi-assignment systemd `Environment=` parsing, and filters `<dataDir>/systemd` by `omnyo-host-daemon-` whereas `service-definition.ts:112-115` accepts any `.service`.
4. **104-Entry Manual Command Union Mirror (`packages/host-daemon-contract/src/session.ts:498-606`, ~110L)**:
   - Manually re-lists all 104 daemon command types from `hostDaemonCommandRegistry` (`commands.ts:1700-2681`) to build `hostDaemonOnlineRpcResponseSuccessSchema`, even though every entry maps 1:1 to `HOST_DAEMON_ONLINE_RPC_COMMAND_TYPES` + `HOST_DAEMON_SETTLED_COMMAND_TYPES` with zero per-command overrides.
5. **195 Redundant Manual Generics in `public-api.ts` (2,919L) & `hono-typed-routes`**:
   - `packages/hono-typed-routes/src/route-descriptor.ts:194-228` forces callers of `defineRoute` to manually pass `<InputPrefix, BodyInput>` / `<InputPrefix, QueryInput>` across **195 call sites** + ~15 `Path*` type aliases in `packages/server-contract/src/public-api.ts` (2,919L, 605L top import block + stray imports at L2911–2919), despite receiving the literal `path` string and Zod schemas at runtime!
6. **3× Hand-Written Semver Comparators & 2× Dev-Supervisor Helpers**:
   - Hand-rolled semver/prerelease parsers in `apps/cli/src/commands/server-local.ts:129-188`, `apps/cli/src/bundled-plugin-source.ts:279-296`, and `packages/config/src/release-version.mjs` (even though `semver` is already in the workspace).
   - Verbatim duplicate `checkPortAvailable` and `resolveExistingRepoRoot` in `packages/scripts/src/commands/run-dev.ts:148,192` and `run-desktop.ts:151,190`.

## 3. Proposed End State & Preservation Argument

1. Derive `CURRENT_PLUGIN_SDK_VERSION` in `packages/domain/src/plugin-sdk-version.ts` from `packages/plugin-sdk/package.json` via a single `prepare`/codegen step (or assert exact parity in `@omnyo/domain` tests + automate via version-bump script) so manual lockstep disappears.
2. Extract one canonical `packages/omnyo-app/src/host-artifact-manifest.mjs` imported by `build-host.mjs`, `build-host-artifact.mjs`, and `launcher.ts`, with a parity assertion against `packages/omnyo-app/package.json#files` in `published-files.test.ts`.
3. Promote the complete XML/systemd parser and discovery engine from `apps/host-daemon/src/server-move/service-definition.ts` into `packages/config/src/machine-service.ts`, consumed by `apps/host-daemon`, `packages/omnyo-app`, and `apps/cli`.
4. Derive `hostDaemonOnlineRpcResponseSuccessSchema` programmatically from `hostDaemonCommandRegistry` in `packages/host-daemon-contract/src/session.ts` (preserving exact Zod inferred types).
5. Support literal-path `ExtractPathParams<Path>` inference (or curried `defineRoute(path)({ ... })`) in `packages/hono-typed-routes` (keeping the legacy overload if needed) and split `packages/server-contract/src/public-api.ts` into domain route modules re-exported into the exact same `publicApiRoutes` object and `PublicApiSchema` type.
6. Consolidate semver comparison into `@omnyo/config` and extract `checkPortAvailable` / `resolveExistingRepoRoot` into `packages/scripts/src/lib/script-helpers.ts`.

**Preservation Argument**: Every wire schema (`publicApiRoutes`, `hostDaemonOnlineRpcResponseSuccessSchema`), launcher artifact check, CLI version comparison, and service-file discovery contract preserves 100% backward compatibility while strictly closing parser drift.

## 4. Expected Gain & Cost

- **Code & Friction Reduction**: Eliminates ~450–600 LOC of manual mirrors/boilerplate, eliminates 195 manual generic call sites in `public-api.ts`, shrinks a 2,919L god file into modular domain files, removes the #1 co-change hotspot, and prevents silent contract drift when adding daemon commands or worker bundles.
- **Effort**: **Medium** (1–2 days across small independent package PRs).
- **Risk**: **Low** (100% compile-time typecheck + unit-test verified).

## 5. Ordered Execution Steps

1. **PR 1 (`omnyo-app` Manifest & `@omnyo/scripts` Helpers)**: Extract `host-artifact-manifest.mjs` + `published-files.test.ts` parity check; deduplicate `checkPortAvailable` / `resolveExistingRepoRoot` in `packages/scripts`.
2. **PR 2 (`@omnyo/config` Machine Service & Semver)**: Promote full `service-definition.ts` parser into `packages/config/src/machine-service.ts` + unify semver comparison; update `host-daemon`, `omnyo-app`, and `cli`.
3. **PR 3 (`@omnyo/host-daemon-contract` Union & SDK Version Sync)**: Derive `hostDaemonOnlineRpcResponseSuccessSchema` from `hostDaemonCommandRegistry` (asserting type equivalence with `expectTypeOf`); automate `plugin-sdk-version.ts` sync from `packages/plugin-sdk/package.json`.
4. **PR 4 (`@omnyo/hono-typed-routes` & `public-api.ts`)**: Add `ExtractPathParams<Path>` inference to `defineRoute` and modularize `packages/server-contract/src/public-api.ts` by domain while re-exporting identical `publicApiRoutes` & `PublicApiSchema`.

## 6. Verification & Acceptance Criteria

- `pnpm --filter omnyo-app build && pnpm --filter omnyo-app typecheck && pnpm --filter omnyo-app test`
- `pnpm --filter @omnyo/config lint && pnpm --filter @omnyo/config typecheck && pnpm --filter @omnyo/config test`
- `pnpm --filter @omnyo/host-daemon-contract typecheck && pnpm --filter @omnyo/host-daemon-contract test`
- `pnpm --filter @omnyo/host-daemon typecheck && pnpm --filter @omnyo/host-daemon test`
- `pnpm --filter @omnyo/hono-typed-routes typecheck && pnpm --filter @omnyo/hono-typed-routes test`
- `pnpm --filter @omnyo/server-contract typecheck && pnpm --filter @omnyo/server-contract test`
- `pnpm --filter @omnyo/server typecheck && pnpm --filter @omnyo/sdk typecheck && pnpm --filter @omnyo/cli test && pnpm --filter @omnyo/scripts test`

## 7. Rollback & Stop Conditions

- **Rollback**: All 4 PRs are strictly scoped by package and independently revertible.
- **Stop Conditions**:
  - Stop PR 3 (`hostDaemonOnlineRpcResponseSuccessSchema`) or PR 4 (`hono-typed-routes`) if TypeScript 6 / TSGo (`typescript-7`) typecheck latency regresses measurably on derived union/template-literal types — measure `tsc` wall-clock before/after and keep explicit type annotations only where needed for compiler performance.
  - Ensure `packages/domain` does not gain a runtime workspace dependency cycle on `@omnyo/plugin-sdk` when syncing `plugin-sdk-version.ts` (generate at `prepare` time or read JSON in a build script rather than runtime import!).
