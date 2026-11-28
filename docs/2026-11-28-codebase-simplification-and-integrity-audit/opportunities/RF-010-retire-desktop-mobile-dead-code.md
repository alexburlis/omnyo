# RF-010: Retire Dead Desktop Version-Feed/Adoption Files & Mobile Phase 0 WebView Spike

## 1. Rank & Disposition

- **Rank**: `#10`
- **Disposition** (strictly split per Red-Team Verifier V4 — critical `desktop-contract/src/info.ts` schema catch!):
  - **Phase 1 — `verified removable` (zero decision gates, 818L prod src + 721L tests)**:
    1. `apps/desktop/src/desktop-update-check.ts` (237L + 362L test) + dead permanently-`null` `desktopUpdateService` checks in `apps/desktop/src/main.ts:477,710,2799,2862,3484,4158` + dead `versionCheck: false` flag in `desktop-update-provider.ts:63` + dead `OMNYO_DESKTOP_VERSION_FEED_URL` / `/desktop-version.json` plumbing in `apps/desktop/scripts/{smoke-packaged-app.mjs:174,368, measure-packaged-startup.mjs:573}`.
    2. `apps/desktop/src/desktop-origin-first-entry-v1.ts` (522L + 229L test) — zero production callers anywhere.
    3. `apps/desktop/src/desktop-final-runtime-v1.ts` (59L + 130L test) — zero production callers anywhere; hardcodes obsolete `0.46.247+private.1`, `protocolVersion: 254`, `host_0000000002`.
    4. **Trim `packages/desktop-contract/src/version-feed.ts`** (50L + 81L test) **ONLY AFTER relocating `omnyoDesktopVersionFeedPlatformSchema`** into `packages/desktop-contract/src/info.ts`!
  - **Phase 2 — `conditional` (1,275L prod/script LOC + tests)**:
    1. **Mobile Phase 0 WebView Spike (1,157L)**: `apps/mobile/app/dev/webview-spike.tsx` (9L), `apps/mobile/src/screens/dev/WebViewSpikeScreen.tsx` (464L), `apps/mobile/src/screens/dev/webview-spike-probes.ts` (684L), plus `RootNavigator.tsx:120` & developer-route link tests. Confirm Phase 0 diagnostic route is no longer used for manual on-device WebView debugging.
    2. **`apps/desktop/scripts/generate-version-feed.mts` (118L + 104L test)** & `"desktop:version-feed"` script (`apps/desktop/package.json:20`, documented in `apps/desktop/README.md:292,333,405,412`): confirm no external/private CI release job invokes `pnpm --filter @omnyo/desktop desktop:version-feed`.
- **Evidence Confidence**: **High** (verified across `apps/desktop`, `packages/desktop-contract`, `apps/mobile`, and release scripts by Lane 4 & V4).
- **Must Retain**: `apps/desktop/src/desktop-update-scheduler.ts` (actively used by `desktop-auto-update.ts:17` and `main.ts:250`).

## 2. Context & Evidence

- **Dead Desktop Version-Feed Checker**: `apps/desktop/src/main.ts:58,3800,3904` uses `electron-updater` (`desktop-auto-update.ts`) exclusively. `main.ts:477` declares `let desktopUpdateService: DesktopUpdateService | null = null;` and **never assigns it**, leaving 5 null-checked call sites and an unimported 237L `desktop-update-check.ts`.
- **CRITICAL V4 Catch on `version-feed.ts`**: `packages/desktop-contract/src/info.ts:6,22` actively imports `omnyoDesktopVersionFeedPlatformSchema` from `./version-feed.js` to validate `omnyoDesktopInfoSchema.platform` (used across desktop & renderer). Deleting `version-feed.ts` wholesale breaks `@omnyo/desktop-contract` — relocate that platform enum schema into `info.ts` (or keep a tiny `platform.ts`) before deleting the feed schema/filename helpers.
- **Dead Desktop Cutover Files**: Zero non-test references anywhere in the repo for `desktop-origin-first-entry-v1.ts` (522L) or `desktop-final-runtime-v1.ts` (59L). Excluded from [`RF-003`](RF-003-retire-bb-private-desktop-and-origin-adoption.md) to avoid double-counting.
- **Mobile WebView Spike Touchpoints (V4)**: Zero Maestro (`apps/mobile/e2e/**/*.yaml`) or prod callers, but touches `apps/mobile/src/screens/shell/RootNavigator.tsx:120` (`<Stack.Screen name="dev/webview-spike" ... />`), `apps/mobile/src/lib/links/incoming-link.test.ts:159`, `apps/mobile/src/lib/shell/shell-links.test.ts:39,42,48`, `apps/mobile/README.md:37,87` (and `scripts/omnyo-renderer-map.mjs:403` if [`RF-005`](RF-005-retire-bb-rename-tooling.md) has not landed yet).

## 3. Proposed End State & Preservation Argument

- **Phase 1**: Remove the 3 dead desktop modules, 5 dead `desktopUpdateService` null checks in `main.ts`, dead smoke-script env plumbing, and (after relocating `omnyoDesktopVersionFeedPlatformSchema`) unused version-feed contract helpers if Phase 2 also retires `generate-version-feed.mts`.
- **Phase 2 (owner-approved)**: Remove `WebViewSpikeScreen` + probes + `/dev/webview-spike` route (updating `isDeveloperRoutePath` tests to use `/e2e/reset` or another active dev route) and `generate-version-feed.mts` + `desktop:version-feed`.

**Preservation Argument**: Active `electron-updater` (`desktop-auto-update.ts` + `desktop-update-scheduler.ts`), `omnyoDesktopInfoSchema.platform`, and mobile `ProfileWebViewScreen.tsx` remain 100% unchanged.

## 4. Expected Gain & Cost

- **Code Reduction**:
  - Phase 1: **−818 prod LOC + −721 test LOC** (`−1,539 LOC` total) + cleaner `apps/desktop/src/main.ts`.
  - Phase 2: **−1,275 prod/script LOC + −104 test LOC** (`−1,379 LOC` total).
- **Effort**: **Low** (1–2 hours).
- **Risk**: **Low**.

## 5. Ordered Execution Steps

1. **Phase 1A (Dead Desktop Adoption Files)**: Delete `apps/desktop/src/desktop-origin-first-entry-v1.ts`, `apps/desktop/test/desktop-origin-first-entry-v1.test.ts`, `apps/desktop/src/desktop-final-runtime-v1.ts`, and `apps/desktop/test/desktop-final-runtime-v1.test.ts`.
2. **Phase 1B (Dead Desktop Version-Feed Checker)**:
   - Delete `apps/desktop/src/desktop-update-check.ts` and its unit test `desktop-update-check.test.ts`.
   - Remove `desktopUpdateService` declaration and 5 permanently-null references in `apps/desktop/src/main.ts:477,710,2799,2862,3484,4158` and `versionCheck: false` in `apps/desktop/src/desktop-update-provider.ts:63`.
   - Remove dead `OMNYO_DESKTOP_VERSION_FEED_URL` / `/desktop-version.json` scaffolding in `apps/desktop/scripts/smoke-packaged-app.mjs:174,368` and `measure-packaged-startup.mjs:573`.
   - Move `omnyoDesktopVersionFeedPlatformSchema` (or export `omnyoDesktopPlatformSchema` with backward-compatible alias) into `packages/desktop-contract/src/info.ts`.
3. **Checkpoint 1**: Run `@omnyo/desktop-contract` and `@omnyo/desktop` typecheck, test, and build.
4. **Decision Checkpoint (Phase 2)**:
   - Confirm no external/private release CI calls `desktop:version-feed`; if confirmed, delete `apps/desktop/scripts/generate-version-feed.mts`, its test, `desktop:version-feed` in `apps/desktop/package.json:20`, the remaining feed schemas in `packages/desktop-contract/src/version-feed.ts`, and its docs in `apps/desktop/README.md`.
   - Confirm mobile `/dev/webview-spike` is no longer needed; if confirmed, delete `apps/mobile/app/dev/webview-spike.tsx`, `WebViewSpikeScreen.tsx`, `webview-spike-probes.ts`, remove `<Stack.Screen name="dev/webview-spike" ... />` in `RootNavigator.tsx:120`, and update `incoming-link.test.ts`, `shell-links.test.ts`, and `apps/mobile/README.md`.
5. **Checkpoint 2**: Verify `@omnyo/desktop-contract`, `@omnyo/desktop`, and `@omnyo/mobile` typecheck, lint, and tests pass.

## 6. Verification & Acceptance Criteria

- `pnpm --filter @omnyo/desktop-contract typecheck && pnpm --filter @omnyo/desktop-contract test`
- `pnpm --filter @omnyo/desktop typecheck && pnpm --filter @omnyo/desktop test && pnpm --filter @omnyo/desktop build`
- `pnpm --filter @omnyo/mobile typecheck && pnpm --filter @omnyo/mobile lint && pnpm --filter @omnyo/mobile test`
- Verify `apps/desktop/src/desktop-update-scheduler.ts` and `desktop-auto-update.ts` remain intact and pass auto-update tests.

## 7. Rollback & Stop Conditions

- **Rollback**: Purely dead-code removals; single `git revert` restores any file cleanly.
- **Stop Conditions**:
  - Stop Phase 1B if `packages/desktop-contract/src/info.ts` fails typechecking due to missing `omnyoDesktopVersionFeedPlatformSchema` — always relocate the schema before trimming `version-feed.ts`.
  - Stop Phase 2 removal of `generate-version-feed.mts` if a private release pipeline outside this repo still runs `pnpm --filter @omnyo/desktop desktop:version-feed`.
