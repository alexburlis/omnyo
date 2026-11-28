# RF-007: Retire `polish-review/` & Delete Dead `apps/app` and `packages/client-core` UI/Sidebar Code

## 1. Rank & Disposition

- **Rank**: `#7` (high-confidence frontend dead-code sweep after red-team verification)
- **Disposition** (strictly split per Red-Team Verifier V4 catches):
  - **Phase 1 — `verified removable` (zero decision gates, ~1,292 prod LOC + ~670 test LOC)**:
    1. **Retired Skills UI** (533L prod + dead chrome branches): `apps/app/src/components/tools/{SkillDetailView.tsx (419L), SkillsCollection.tsx (69L), ProvenancePill.tsx (45L)}` + `buildSkillEditThreadPrompt` in `packages/shared-ui/src/components/ui/resource-edit-prompt.ts:15` + dead `"skills"` nav/sidebar branches (keep `/skills*` -> `/plugins/skill-discovery/browse*` redirect in `App.tsx:475-511`!).
    2. **Partial `packages/client-core/src/sidebar/`** (**~432L dead src + 537L dead tests ONLY**): delete 5 unreferenced files (`machineThreadGroups.ts` 1L, `pinnedSidebarThreads.ts` 74L, `sectionKeys.ts` 17L, `sidebarSectionId.ts` 8L, `sidebarSectionOrder.ts` 112L) + dead 220L of `projectThreadGroups.ts` + unused exports in `thread/thread-activity.ts` (`getCollapsedChildActivity`, `CollapsedChildActivity`, `isUnreadThread`).
       - **CRITICAL RETAIN**: Keep `neighbor-reorder.ts` (62L), `threadReadState.ts` (10L), and `isSidebarProjectThread` (5L in `projectThreadGroups.ts:222-226`) — all 3 ARE actively imported by production `apps/app/src`!
    3. **`AutoHeightContainer` / `AutoHeightSnapContext`** (`apps/app/src/components/ui/height-transition.tsx:259-432` = **174L src + 130L test**; retain live `HeightTransition` L1–258).
    4. **`collectTimelineAutoExpansionRowIds`** (`packages/client-core/src/timeline/timeline-auto-expand.ts:12-19,99-190` = **~100L src**; retain live `isRowExpandable` & `isNonExpandableSummary` L21–97).
    5. **4 unreferenced `apps/app/src` files (53L src + tests)**: `components/onboarding/useSetupComplete.ts` (18L), `components/ui/native-question-form.tsx` (6L), `components/ui/native-question-draft.ts` (1L — also eliminates a 5-hop relative path escape!), `components/ui/app-toast-descriptions.tsx` (28L).
  - **Phase 2 — `conditional` (`apps/app/src/polish-review/`, 10,122L)**:
    - `polish-review-manifest.ts` (8,919L, 474 KB) + `PolishReview.stories.tsx` (1,203L). Downgraded from `verified removable` to `conditional` because `apps/app/.ladle/config.mjs:46` globs `"src/**/*.stories.tsx"` so Ladle actively serves `"Polish review"` (even though it references a local worktree `~/worktrees/omnyo/thr_jt64u7zs77--ladle-before`, commit `f93ae67314`, and missing `.ladle/polish-shots/*.png`). Confirm with the owner that this historical visual-polish comparison story is no longer needed in Ladle before deleting.
- **Evidence Confidence**: **High** (1,244-file transitive reachability graph from `apps/app/src/main.tsx` + Red-Team V4 verification).

## 2. Context & Evidence

- **Skills UI**: `apps/app/src/App.tsx:475-511` unconditionally redirects `/skills*` and `/extensions/skills*` to `/plugins/skill-discovery/browse*`. `SkillDetailView.tsx`, `SkillsCollection.tsx`, and `ProvenancePill.tsx` have zero production callers and zero `packages/plugin-registry` exports. Update story/test consumers: `apps/app/src/components/tools/PluginsAndSkillsDetailStates.stories.tsx:31-34,182-188,1182-1208` and `apps/app/src/components/tools/detail-page-recipes.test.tsx:22,537,563,577,616,692`. (`packages/scripts/test/omnyo-selected-path-edges.test.mjs:64` uses an inline string fixture only, not a disk read; update if still present.) **Retain** `packages/shared-ui/src/components/ui/resource/detail-controls.tsx` (mirrored in `packages/plugin-registry/r/resource-detail-controls.json`).
- **`packages/client-core/src/sidebar/` (V4 Partial Refutation)**: Sidebar thread list moved into forkable `plugins/thread-list` (0 imports from `@omnyo/client-core`), leaving 5 files + 220L of `projectThreadGroups.ts` orphaned — **but** 3 live callers remain in `apps/app/src`:
  - `apps/app/src/lib/queued-message-reorder.ts:1,23` -> `applyNeighborReorder` (`neighbor-reorder.ts`)
  - `apps/app/src/components/thread/ThreadActionsProvider.tsx:60,1110` -> `getThreadReadToggleAction` (`threadReadState.ts`)
  - `apps/app/src/components/layout/faviconAttentionDot.ts:2,28,33` -> `isSidebarProjectThread` (`projectThreadGroups.ts:222-226`).
- **`AutoHeightContainer` & `collectTimelineAutoExpansionRowIds`**: Zero production callers for either; `collectTimelineAutoExpansionRowIds` has zero callers even in tests (superseded by `apps/app/src/components/thread/timeline/timeline-live-expansion.ts:53`).
- **4 unreferenced `apps/app/src` files**: Zero prod callers; `app-toast-descriptions.tsx` is imported only by `apps/app/src/components/ui/sonner.stories.tsx:2` (update story when deleting). `packages/plugin-registry` vendors `@omnyo/shared-ui`'s `question-form` directly (does not use `apps/app/src/components/ui/native-question-form.tsx`).

## 3. Proposed End State & Preservation Argument

- **Phase 1**: Clean `apps/app` and `packages/client-core` of all verified dead UI, sidebar, animation, timeline-expansion, and shim code while keeping `/skills*` redirects, `HeightTransition`, `isRowExpandable`, `neighbor-reorder.ts`, `threadReadState.ts`, `isSidebarProjectThread`, and `packages/shared-ui/src/components/ui/resource/detail-controls.tsx` 100% intact.
- **Phase 2 (owner-approved)**: Delete `apps/app/src/polish-review/`, removing the single largest file in `apps/app/src` (474 KB) from `tsc`, `oxlint`, and Ladle indexing.

**Preservation Argument**: Zero runtime paths, UI states, redirects, or `packages/plugin-registry` exports change.

## 4. Expected Gain & Cost

- **Code Reduction**:
  - Phase 1: **−1,292 prod LOC + ~670 test LOC** across `apps/app`, `packages/client-core`, and `packages/shared-ui` (plus removes dead skills chrome across 9 nav files and 1 relative path escape).
  - Phase 2: **−10,122 dev/story LOC (−510 KB)** from `apps/app/src`, accelerating `tsc`, `oxlint`, and Ladle builds.
- **Effort**: **Low** (half-day for Phase 1; 15 minutes for Phase 2).
- **Risk**: **Low**.

## 5. Ordered Execution Steps

1. **Phase 1A (Skills UI & Nav Chrome)**: Update `PluginCapabilities.tsx:446-449` to point to `/plugins/skill-discovery/browse`, delete `SkillDetailView.tsx`, `SkillsCollection.tsx`, `ProvenancePill.tsx`, and `buildSkillEditThreadPrompt`, prune dead `"skills"` nav branches in `tools-navigation.ts`, `ResourceSidebar.tsx`, `AppLayoutSidebar.tsx`, `useRouteState.ts`, `visible-app-context.ts`, `sidebarNavigationItems.ts`, `SidebarNavigationModel.tsx`, and update `PluginsAndSkillsDetailStates.stories.tsx` + `detail-page-recipes.test.tsx`. Keep `App.tsx:475-511` redirects intact!
2. **Phase 1B (`client-core` Partial Sidebar & Timeline Cleanup)**: Delete the 5 unreferenced `sidebar/` files + their 3 dead test files (`projectThreadGroups.test.ts`, `pinnedSidebarThreads.test.ts`, `sidebarSectionOrder.test.ts`), trim `projectThreadGroups.ts` down to `isSidebarProjectThread` + its minimal visibility type, remove unused `thread-activity.ts` exports, and remove `collectTimelineAutoExpansionRowIds` + its 4 private helpers from `timeline-auto-expand.ts`. **Do not remove** `neighbor-reorder.ts`, `threadReadState.ts`, `isSidebarProjectThread`, or `isRowExpandable`.
3. **Phase 1C (`AutoHeightContainer` & 4 App Files)**: Remove `AutoHeightContainer` / `AutoHeightSnapContext` from `height-transition.tsx` (+ tests L130–259), delete the 4 unreferenced `apps/app/src` files (+ their test shims), and remove the unused `AppToastCommitDescription` import in `sonner.stories.tsx:2`.
4. **Checkpoint 1**: Run `@omnyo/client-core`, `@omnyo/shared-ui`, and `@omnyo/app` typecheck, lint, tests, build, and `storybook:build`.
5. **Decision Checkpoint (Phase 2)**: Confirm `"Polish review"` Ladle story is no longer needed; if approved, delete `apps/app/src/polish-review/` and re-run `pnpm --filter @omnyo/app storybook:build`.

## 6. Verification & Acceptance Criteria

- `pnpm --filter @omnyo/client-core typecheck && pnpm --filter @omnyo/client-core test`
- `pnpm --filter @omnyo/shared-ui typecheck`
- `pnpm --filter @omnyo/app typecheck && pnpm --filter @omnyo/app lint && pnpm --filter @omnyo/app test` (specifically verifying `App.legacy-skill-route.test.tsx`, `height-transition.test.tsx`, `timeline-auto-expand.test.ts`, `detail-page-recipes.test.tsx` pass)
- `pnpm --filter @omnyo/app build && pnpm --filter @omnyo/app storybook:build`

## 7. Rollback & Stop Conditions

- **Rollback**: Clean `git revert` of Phase 1 or Phase 2 (pure UI/dead-code cleanup; zero persistent-state impact).
- **Stop Conditions**:
  - Stop Phase 1B if any external consumer outside `apps/app` imports removed `sidebar/` symbols (verified zero in `c4c29aa42e`).
  - Stop Phase 2 if a designer/maintainer actively uses the Ladle `"Polish review"` story locally with untracked `.ladle/polish-shots/*.png` screenshots.
