# RF-013: Retire Mobile & CLI BB Migrations, CocoaPods `MMKVCore` Patch & Over-Engineered `localStorage` Receipt Machines

## 1. Rank & Disposition

- **Rank**: `#13` (unlocks React Native/Expo/MMKV upgrades AND drops production `typescript` 6 compiler from `@omnyo/cli`!)
- **Disposition**:
  - **Phase 1 — Ready Now (Behavior-Preserving Simplification)**: Simplify the 315L conflict-blocking BB `localStorage` receipt machine in `plugins/thread-list/app/preferences/preferences-sync.ts:28-341` and guard `navigator.locks` in `plugins/push-notifications/client.ts:9-146` (matching `plugins/scheduled-send/app.tsx:131-143`'s clean 10-line pattern; also fixes [`ISS-033`](../incidental-findings.md#iss-033--unconditional-navigatorlocks-requirement-aborts-app-boot-and-push-init-on-non-secure-http-lan-origins) on plain-HTTP LAN origins).
  - **Phase 2 — `conditional` (gated on confirming BB->Omnyo upgrade windows have closed)**:
    1. **Mobile BB storage migration + CocoaPods `MMKVCore@2.4.0` C++ patch (~1,100+ LOC)** — once active private iOS/Android devices have upgraded past `bb.*` -> `omnyo.*`.
    2. **BB-era `omnyo plugin migrate` AST rewriter & legacy BB config/build shims (~1,550+ LOC + drops production `typescript` 6 dependency from `@omnyo/templates` -> `@omnyo/cli`!)** — once external `@get-bb/plugin-sdk` plugins & legacy `BB_*` env/headers are retired.
    3. Full removal of remaining `bb.*` `localStorage` fallback keys in `thread-list`, `push-notifications`, and `scheduled-send`.
- **Evidence Confidence**: **High** (verified across `apps/mobile`, `packages/mobile-bridge`, `packages/templates`, `apps/cli`, `packages/config`, `packages/plugin-build`, `plugins/thread-list`, `plugins/push-notifications`).

## 2. Context & Evidence

- **Mobile BB Storage Migration & Brittle `MMKVCore@2.4.0` Patch (~1,100+ LOC)**:
  - Files: `apps/mobile/src/lib/native/{legacy-preferences-storage-v1.ts (505L), legacy-session-storage-v1.ts (105L)}`, `apps/mobile/src/lib/profiles/legacy-profile-storage-v1.ts (177L)`, `preferences-records-v1.ts`, `apps/mobile/plugins/with-preferences-records-v1.js (138L)`, `apps/mobile/plugins/ios-identity-handoff/{mmkv-core-patch-v1.rb, mmkv-core-patch-v1.json, OmnyoPreferencesRecordsV1.{h,mm}, OmnyoPreferencesModuleV1.mm}`, and `packages/mobile-bridge/src/legacy-native-global-v1.ts`.
  - **Systemic Drag (`ISS-028`)**: `mmkv-core-patch-v1.rb` hard-pins CocoaPods `MMKVCore` C++ source files to exact version `2.4.0` via pre/post SHA-256 digests, blocking routine React Native / Expo / MMKV upgrades until manually rebased.
- **CLI `omnyo plugin migrate` BB AST Rewriter (~1,550+ LOC + Heavy Runtime `typescript` Dependency)**:
  - `packages/templates/src/legacy-plugin-sdk-layout-v1.ts` (206L), `packages/templates/src/plugin-scaffold.ts:58-931` (~870L), and `apps/cli/src/commands/plugin.ts:199-258,1829-1891` (~125L) exist solely to rewrite legacy `@get-bb/plugin-sdk` plugins to `@omnyo/plugin-sdk`.
  - Because `legacy-plugin-sdk-layout-v1.ts:1` imports `ts from "typescript"`, `packages/templates/package.json:36` declares `"typescript": "npm:@typescript/typescript6@^6.0.2"` as a **production `dependency`**, dragging the entire TypeScript 6 compiler into `@omnyo/cli`'s runtime install graph!
  - Sibling BB shims ready to sunset in the same wave: `packages/config/src/omnyo-environment.ts` (181L), 5 `packages/config/src/legacy-*-v1.ts` files (167L), `packages/plugin-build/src/build-plugin-app.ts:239-277` (`pkg.bb.pluginTailwindContent`), and `packages/plugin-build/src/toolchain.ts:25,153-191` (`.bb-toolchain.json`, plus immediate dead double-read at `toolchain.ts:160`: `return canonical ?? legacyV1 ?? (await readToolchainMarker(canonicalPath));`).
- **Over-Engineered BB `localStorage` Receipt Machines (453L)**:
  - `plugins/thread-list/app/preferences/preferences-sync.ts:28-341` spends **315 lines** on a two-phase commit + JSON receipt state machine purely to rename a client `localStorage` cache (`bb.<pluginId>.preferences.v1` -> `omnyo.<pluginId>.preferences.v1`), permanently blocking sidebar hydration with an infinite toast if cache disagrees with authoritative server KV!
  - `plugins/push-notifications/client.ts:9-146` spends **138 lines** acquiring `navigator.locks` across `bb.push-notifications.*` keys, throwing `NotificationStateMigrationErrorV1` on plain-HTTP LAN origins (`ISS-033`).
  - Contrast: `plugins/scheduled-send/app.tsx:131-143` migrates `bb:scheduled-send:selection:v1` cleanly in **10 lines**.

## 3. Proposed End State & Preservation Argument

- **Phase 1**: Replace `thread-list`'s 315L conflict-blocking receipt machine with a ~15L one-time copy-if-absent + server-wins hydration, add graceful `navigator.locks` fallback in `push-notifications/client.ts`, and delete the dead double-read at `packages/plugin-build/src/toolchain.ts:160`.
- **Phase 2 (post-BB cutover sign-off)**:
  - Delete mobile's `legacy-*-storage-v1` stack, `with-preferences-records-v1.js`, and `mmkv-core-patch-v1.*`, unblocking MMKV/Expo upgrades.
  - Delete `legacy-plugin-sdk-layout-v1.ts` + BB migration branches in `plugin-scaffold.ts` & `apps/cli/src/commands/plugin.ts`, removing `typescript` from `packages/templates/package.json` `dependencies`!
  - Delete `packages/config/src/legacy-*-v1.ts`, `pkg.bb.pluginTailwindContent`, `.bb-toolchain.json`, and remaining `bb.*` `localStorage` keys.

**Preservation Argument**: Phase 1 preserves one-time migration of existing `bb.*` `localStorage` keys while eliminating infinite error toasts and HTTP LAN boot failures. Phase 2 only deletes pre-Omnyo `bb.*` migration shims after explicit confirmation that active devices/plugins have migrated.

## 4. Expected Gain & Cost

- **Code & Dependency Reduction**:
  - Phase 1: **−300+ LOC** + removes dead `toolchain.ts:160` read + unblocks plain-HTTP LAN push init.
  - Phase 2: **−3,100+ prod LOC**, **removes CocoaPods `MMKVCore@2.4.0` C++ patch**, and **drops production `typescript` 6 compiler dependency from `@omnyo/templates` / `@omnyo/cli`**.
- **Effort**: **Low** (Phase 1) / **Medium** (Phase 2).
- **Risk**: **Low** (Phase 1) / **Low–Medium** (Phase 2 — verify iOS/Android Expo prebuild after removing `with-preferences-records-v1.js`).

## 5. Ordered Execution Steps

1. **Phase 1 (Zero Gate)**:
   - Simplify `plugins/thread-list/app/preferences/preferences-sync.ts:28-341` to copy `bb.*` cache if absent and defer to authoritative server KV without conflict-blocking toasts.
   - Guard `navigator.locks` in `plugins/push-notifications/client.ts:9-146` (skip lock acquisition when `navigator.locks` is unavailable or no `bb.*` keys exist).
   - Remove the redundant `await readToolchainMarker(canonicalPath)` fallback at `packages/plugin-build/src/toolchain.ts:160`.
2. **Checkpoint 1**: Run `omnyo-plugin-thread-list`, `omnyo-plugin-push-notifications`, and `@omnyo/plugin-build` typecheck and tests.
3. **Decision Checkpoint (Phase 2)**:
   - Confirm active mobile devices have upgraded past `bb.*` storage migration (also check [`ISS-035`](../incidental-findings.md#iss-035--remaining-verified-p2-functional-portability-and-performance-bugs) `identity-binding-v1.test.mjs`).
   - Confirm external `@get-bb/plugin-sdk` migration via `omnyo plugin migrate` and `BB_*` env vars are ready for sunset.
4. **Phase 2A (Mobile)**: Remove `legacy-{preferences,session,profile}-storage-v1.ts`, `with-preferences-records-v1.js`, `mmkv-core-patch-v1.*`, `OmnyoPreferences*V1.*`, `legacy-native-global-v1.ts`, and Expo plugin registration in `apps/mobile/app.config.js`.
5. **Phase 2B (Templates / CLI / Config / Plugin-Build)**: Remove `legacy-plugin-sdk-layout-v1.ts`, BB rewrite code in `plugin-scaffold.ts` & `apps/cli/src/commands/plugin.ts`, remove `"typescript"` from `packages/templates/package.json` `dependencies` (keep in `devDependencies` if needed for typecheck), and delete `packages/config/src/legacy-*-v1.ts` + `.bb-toolchain.json` / `pkg.bb.pluginTailwindContent`.
6. **Checkpoint 2**: Run full mobile, mobile-bridge, templates, CLI, config, and plugin-build typecheck/test/build checks.

## 6. Verification & Acceptance Criteria

- **Phase 1**:
  - `pnpm --filter omnyo-plugin-thread-list typecheck && pnpm --filter omnyo-plugin-thread-list test`
  - `pnpm --filter omnyo-plugin-push-notifications typecheck && pnpm --filter omnyo-plugin-push-notifications test`
  - `pnpm --filter @omnyo/plugin-build typecheck && pnpm --filter @omnyo/plugin-build test`
- **Phase 2**:
  - `pnpm --filter @omnyo/mobile-bridge typecheck && pnpm --filter @omnyo/mobile-bridge test`
  - `pnpm --filter @omnyo/mobile typecheck && pnpm --filter @omnyo/mobile lint && pnpm --filter @omnyo/mobile test`
  - `pnpm --filter @omnyo/templates typecheck && pnpm --filter @omnyo/templates test`
  - `pnpm --filter @omnyo/cli build && pnpm --filter @omnyo/cli typecheck && pnpm --filter @omnyo/cli test`
  - `pnpm --filter @omnyo/config typecheck && pnpm --filter @omnyo/config test`
  - Verify `packages/templates/package.json` `dependencies` no longer lists `typescript`.

## 7. Rollback & Stop Conditions

- **Rollback**: Phase 1, Phase 2A (mobile), and Phase 2B (CLI/templates/config) are independent PRs and cleanly revertible.
- **Stop Conditions**:
  - Stop Phase 2A if telemetry or release history shows active private mobile devices still upgrading directly from pre-Omnyo `BB` builds.
  - Stop Phase 2B if `omnyo plugin migrate` is still documented/used for external `@get-bb/plugin-sdk` repositories.
