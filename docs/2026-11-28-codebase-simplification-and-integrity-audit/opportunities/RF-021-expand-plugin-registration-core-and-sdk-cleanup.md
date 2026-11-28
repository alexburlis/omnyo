# RF-021: Expand Shared Backend Plugin Registration Core & Next-Major SDK / `ResourcesRailWidget` Cleanup

## 1. Rank & Disposition

- **Rank**: `#21` (reduces the 6,001 LOC dual real-vs-fake plugin harness maintenance tax & schedules clean next-major SDK retirement)
- **Disposition** (strictly split to respect public `@omnyo/plugin-sdk` stability!):
  - **Phase 1 — `verified removable` (zero breaking changes, immediate parity win)**:
    - Expand the shared backend registration core between `apps/server/src/services/plugins/plugin-api.ts` (1,822L) and `packages/plugin-sdk/src/testing/fake-plugin-host.ts` (2,648L) beyond `experimental_hooks.on` (which landed in `96641dd1a0`) to cover events, providers, agents, and `hosts.experimental_client(...)` — closing two open parity bugs (`fake-plugin-host.ts:1458` missing `assertLive()` on client creation & factory-registration activation gating).
    - Derive `CapturedPluginApp` (`packages/plugin-sdk/src/testing/app.tsx:1949`) instead of hand-maintaining a drifting mirror interface.
  - **Phase 2 — `conditional` (next major `@omnyo/plugin-sdk` release + external plugin floor bump)**:
    1. **Scheduled `@omnyo/plugin-sdk` Compatibility Shelf** (tracked in `docs/api_to_audit.md` and pinned by `packages/plugin-sdk/src/__tests__/provider-bridge-scheduled-removals.test.ts`): `claude-task-tools.ts` (65L, 0 repo consumers), `hostDaemonAcpLaunchSpecSchema` / `normalizeHostDaemonAcpLaunchSpec` (`provider-bridge.ts:415-420`), `AcpAgentProfile` alias (`provider-bridge-acp.ts:78`, `provider-bridge-acp-next.ts:105`), `provider-bridge/acp` compat subpath (87L), `experimental_useSidebarThreadActions` (`app.ts:284`, 0 plugin consumers), and `useComposerView` (`app.ts:263` — **migrate live caller `apps/app/src/components/plugin/PluginComposerActions.tsx:318` first!**), plus 2 other zero-plugin-consumer `app-contract.ts` methods (`onVoiceInputActiveChange`, `registerChoiceHandler`).
    2. **9 Unproduced `ThreadListIndicatorKind` Union Members** (`packages/domain/src/thread-indicator.ts`, re-exported as `PluginSidebarThreadIndicator` at `packages/plugin-sdk/src/app-contract.ts:1125`): `"workflow"`, `"background-agent"`, `"background-command"`, `"plan-mode"`, `"goal"`, `"queued-failed"`, `"queued-waiting"`, `"unread-success"`, `"none"` (removes dead switch arms/icons/CSS in `ThreadStatusGlyph.tsx`, `plugin-project-sidebar-items.tsx`, `ask-user-question`; coordinate with [`ISS-035`](../incidental-findings.md#iss-035--remaining-verified-p2-functional-portability-and-performance-bugs) no-op highlight settings).
    3. **Hardcoded `ResourcesRailWidget.tsx` Fallback (535L)** (`apps/app/src/components/layout/ResourcesRailWidget.tsx` + `PluginSidebarFooterCards.tsx:94-132`): gated on the out-of-tree `"resources"` plugin shipping its own `sidebarFooterCard` above the supported version floor.
    4. **Dormant `packages/plugin-sdk/scripts/check-npm-version-guard.mjs` (360L + 200L test)**: short-circuits when `manifest.private === true` (L324) and still targets retired `"https://registry.npmjs.org/@get-bb%2Fplugin-sdk"` (L23) — either update to `@omnyo/plugin-sdk` when public npm publishing resumes or retire.
- **Evidence Confidence**: **High** (verified across all 72 plugins — 46 built-in + 26 standalone — and `apps/server`/`apps/app` by Lanes 3, 4, and 10).

## 2. Context & Evidence

- **Dual Real-vs-Fake Harness Tax (`ISS-025`)**: Every backend `PluginApi` capability requires parallel implementation across `plugin-api.ts` (1,822L) and `fake-plugin-host.ts` (2,648L). Commit `96641dd1a0` (AoR `RF-303`) proved the pattern works cleanly for `experimental_hooks.on` via `registerPluginHook`, leaving events/providers/agents/`hosts.experimental_client` still duplicated — and `fake-plugin-host.ts:1458` still omits `assertLive()` on `hosts.experimental_client(...)`.
- **`@omnyo/plugin-sdk` Consumer Census (All 72 In-Repo Plugins)**:
  - `app-contract.ts` (4,813L) exposes 72 `register*`/`use*`/`on*` methods; **4 have 0 plugin consumers** (`experimental_useSidebarThreadActions`, `onVoiceInputActiveChange`, `registerChoiceHandler`, `useComposerView`), and **5 are consumed ONLY by `plugins/plugin-api-docs`**. Because `@omnyo/plugin-sdk` is an external plugin contract, out-of-tree plugins cannot be observed -> **must remain `conditional` on major SDK bump**.
  - `ThreadListIndicatorKind` declares 20 values; `resolveThreadListIndicator` emits 10 and `plugins/thread-list` emits 1 (`"input-welcome"`), leaving 9 dead union members.
- **`ResourcesRailWidget.tsx` (535L)**: Embeds a private Zod `overviewSchema` and RPC call `sdk.plugins.rpc("resources", "overview")` inside core `apps/app` solely as a transitional fallback when external plugin `"resources"` registers a `navPanel` without a `sidebarFooterCard`.

## 3. Proposed End State & Preservation Argument

- **Phase 1**: Extend `packages/plugin-sdk/src/internal/host-policy.ts` (or sibling `packages/plugin-sdk/src/internal/backend-registration.ts`) with shared registration + `assertLive()` + activation-gate helpers consumed by both `apps/server/src/services/plugins/plugin-api.ts` and `packages/plugin-sdk/src/testing/fake-plugin-host.ts`; derive `CapturedPluginApp` directly from the collector types.
- **Phase 2 (Next Major SDK Release + External `"resources"` Floor)**: Migrate `PluginComposerActions.tsx:318` off `useComposerView`, retire the scheduled compatibility shelf and 9 unproduced indicator kinds in one clean breaking SDK bump, delete `ResourcesRailWidget.tsx` once external `"resources"` ships `sidebarFooterCard`, and update/retire `check-npm-version-guard.mjs`.

**Preservation Argument**: Phase 1 preserves 100% of public SDK types, runtime behavior, and existing plugin compatibility while tightening fake-vs-real test fidelity. Phase 2 explicitly defers every public-contract removal to a documented major SDK bump.

## 4. Expected Gain & Cost

- **Code Reduction**:
  - Phase 1: **−150 to −250 net LOC** + closes `fake-plugin-host.ts` parity bugs + eliminates manual `CapturedPluginApp` drift.
  - Phase 2: **−750+ prod LOC** (`ResourcesRailWidget.tsx` 535L + SDK shelf + 9 dead indicator switch arms) + **−560 tooling/test LOC** (if `check-npm-version-guard.mjs` is retired).
- **Effort**: **Medium** (1 day for Phase 1; coordinated release work for Phase 2).
- **Risk**: **Low** (Phase 1) / **Medium** (Phase 2 — public SDK semver bump).

## 5. Ordered Execution Steps

1. **Phase 1A (Backend Registration Core)**: Extract shared registration & `assertLive()` lifecycle wrappers for events, providers, agents, and `hosts.experimental_client(...)` into `packages/plugin-sdk/src/internal/`; adopt in both `apps/server/src/services/plugins/plugin-api.ts` and `packages/plugin-sdk/src/testing/fake-plugin-host.ts`, adding unit tests verifying post-disposal `hosts.experimental_client(...)` throws identically in real and fake hosts.
2. **Phase 1B (`CapturedPluginApp`)**: Derive `CapturedPluginApp` in `packages/plugin-sdk/src/testing/app.tsx:1949` from the collector return type instead of maintaining a hand-copied interface.
3. **Checkpoint 1**: Run `@omnyo/plugin-sdk` build/types/test and `@omnyo/server` plugin tests.
4. **Phase 2 (Next Major SDK Release — Conditional)**:
   - Migrate `apps/app/src/components/plugin/PluginComposerActions.tsx:318` off `useComposerView`.
   - Execute the scheduled removal checklist pinned by `provider-bridge-scheduled-removals.test.ts` and `docs/api_to_audit.md`, prune the 9 unproduced `ThreadListIndicatorKind` values, delete `ResourcesRailWidget.tsx` once external `"resources"` publishes `sidebarFooterCard`, and update or retire `check-npm-version-guard.mjs`.

## 6. Verification & Acceptance Criteria

- `pnpm --filter @omnyo/plugin-sdk build && pnpm --filter @omnyo/plugin-sdk build:types && pnpm --filter @omnyo/plugin-sdk typecheck && pnpm --filter @omnyo/plugin-sdk test`
- `pnpm --filter @omnyo/server typecheck && pnpm --filter @omnyo/server test -- test/services/plugins`
- `pnpm --filter @omnyo/app typecheck && pnpm --filter @omnyo/app test`
- `pnpm --filter @omnyo/domain typecheck && pnpm --filter @omnyo/domain test`

## 7. Rollback & Stop Conditions

- **Rollback**: Phase 1 is an internal SDK/server refactor (`git revert` safe).
- **Stop Conditions**:
  - Do NOT delete any Phase 2 public `@omnyo/plugin-sdk` export without a planned major/contract version bump and notice to out-of-tree plugin authors.
  - Do NOT delete `ResourcesRailWidget.tsx` until confirming external `"resources"` plugin installations have upgraded to a version registering `sidebarFooterCard`.
