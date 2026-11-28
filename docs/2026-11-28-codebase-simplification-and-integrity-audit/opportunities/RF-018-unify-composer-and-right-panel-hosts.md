# RF-018: Unify 8× Composer Draft-Submission Transactions, 3× Right-Panel Hosts & Dock/Shelf Halves

## 1. Rank & Disposition

- **Rank**: `#18` (highest-leverage frontend edit-amplification reduction inside `apps/app`)
- **Disposition**: **`verified removable`** (behavior-preserving consolidation eliminating recurring divergence across `ThreadDetailPromptArea`, `EmbeddedThreadChat`, `NewThreadComposer`, `RootComposeView`, `ThreadDetailView`, and `PluginPanelRightPanelHost`).
- **Evidence Confidence**: **High** (line-level analysis across all 6 host files in Lane 3).

## 2. Context & Evidence

1. **8× Duplicated Composer Draft-Submission Transaction (~300–400 LOC)**:
   - `apps/app/src/views/thread-detail/ThreadDetailPromptArea.tsx`: 4 copies (`handleSend` ~L1325, `handleQueueMessage` ~L1478, `handleEditQueuedMessage` ~L1647, `handleSteer` ~L1809)
   - `apps/app/src/components/thread/EmbeddedThreadChat.tsx`: 3 copies (`handleSubmit` ~L562, `handleQueue` ~L646, `handleSteer` ~L732)
   - `apps/app/src/components/promptbox/NewThreadComposer.tsx`: 1 copy (`handleSubmit` L1996–2095)
   - All 8 repeat the identical multi-step rollback transaction: read current draft -> capture pending uploads -> `prepareComposerAttachmentSubmission` -> empty/readiness guard -> `clearIfCurrentMatches(submittedDraft)` -> invoke mutation/dispatch -> `attachmentSubmission.complete()` on success -> on error `attachmentSubmission.restoreFailed(...)` + `showMutationErrorToast(...)`.
   - Copy-paste drift already exists (`ThreadDetailPromptArea.handleSend` stages into the send outbox whereas `EmbeddedThreadChat.handleSubmit` does not; `setFullHistoryThreadId(null)` and error toasts diverge subtly).
2. **3× Duplicated Right-Panel Terminal Sync & Tab Command Hosts (~450–600 LOC)**:
   - `apps/app/src/components/secondary-panel/useThreadFileTabs.ts:463-471` already runs `pruneTerminalTabsInFixedPanelState`, yet BOTH `apps/app/src/views/RootComposeView.tsx:874-896` and `apps/app/src/views/thread-detail/ThreadDetailView.tsx:1162-1184` repeat identical `buildTerminalSyncedSecondaryFileTabs` memos and `syncTerminalTabsInFixedPanelState` effects.
   - `RootComposeView.tsx:1081-1194`, `ThreadDetailView.tsx:1665-1679,1843-1947`, and `apps/app/src/components/plugin/PluginPanelRightPanelHost.tsx:622-773` all duplicate `panel.newTab`, `panel.reopenClosedTab`, `file.quickOpen`, `handleCloseWindowRequest` (`Cmd+W`), `renderBrowserDeck`, `openAttachment`, and `appNavigationCapabilities`.
   - `PluginPanelRightPanelHost.tsx` also hand-rolls `openedPluginIds` / `activePluginDetailId`, duplicating `usePluginDetailNavigation` (`apps/app/src/components/plugin/plugin-detail-navigation.tsx`).
3. **2× Duplicated `queued-message` `PluginComposerHost` Wiring (~90 LOC)**:
   - `ThreadDetailPromptArea.tsx:2275-2323` and `EmbeddedThreadChat.tsx:1025-1082` construct near-identical `kind: "queued-message"` `PluginComposerHost` objects, `useComposerTextEffects`, and queued-draft history restoration wrappers.
4. **2× Duplicated Dock/Shelf Launcher Halves (~180 LOC)**:
   - `apps/app/src/components/promptbox/dock/NewChatDock.tsx:180-258` (`NewChatDock`) vs `L264-351` (`NewChatStageDock`), and `L353-440` (`ProjectDock`, 88L) vs `L442-554` (`ProjectShelf`, 113L) share virtually identical state, selection callbacks, empty-state handling, and item rendering, differing only in layout CSS classes and icon-tile sizing.

## 3. Proposed End State & Preservation Argument

1. Extract a tested `runComposerDraftSubmission(...)` transaction helper accepting explicit lifecycle hooks (`onDispatch`, `onStaged`, `onError`, `explicitDraft`, `registerNewChatStagedCallback`) so `NewThreadComposer`'s extra staged callback and `ThreadDetailPromptArea`'s send-outbox staging stay 100% preserved while sharing the attachment/clear/rollback core (and drop dead `buildSideChatSubmitMode` once unified).
2. Move terminal-tab sync exclusively inside `useThreadFileTabs.ts`, extract `useSecondaryPanelCommands` / `useRightPanelHost` for the 3 right-panel host views, and switch `PluginPanelRightPanelHost.tsx` onto `usePluginDetailNavigation`.
3. Extract `useQueuedMessageComposerHost` shared by `ThreadDetailPromptArea.tsx` and `EmbeddedThreadChat.tsx`.
4. Parameterize `NewChatDock` and `ProjectDock` with `variant: "dock" | "shelf"` preserving exact DOM classes, icon tile dimensions, and layout geometry byte-for-byte.

**Preservation Argument**: Zero visual, keyboard-shortcut (`Cmd+W`, quick-open, reopen tab), draft-rollback, or plugin-composer behavior changes — every distinct host option is explicitly passed as a typed parameter.

## 4. Expected Gain & Cost

- **Code Reduction**: **−1,000 to −1,250 prod LOC** directly carved out of 6 of the largest god files in `apps/app` (`ThreadDetailView` 3,619L, `ThreadDetailPromptArea` 2,951L, `NewThreadComposer` 2,758L, `EmbeddedThreadChat` 1,570L, `RootComposeView` 1,452L, `NewChatDock`).
- **Effort**: **Medium** (1–2 days across 4 small cohesive PRs).
- **Risk**: **Low–Medium** (careful preservation of `useEffect` / `useCallback` stability and exact CSS classes in `NewChatDock`).

## 5. Ordered Execution Steps

1. **PR 1 (`NewChatDock` / `ProjectDock` Variant Consolidation)**: Collapse `ProjectDock`/`ProjectShelf` and `NewChatDock`/`NewChatStageDock` via `variant: "dock" | "shelf"`, asserting exact class names and rendered DOM in unit tests/stories.
2. **PR 2 (`useQueuedMessageComposerHost` & `runComposerDraftSubmission`)**: Extract both helpers with dedicated unit tests covering attachment restore-on-failure, send-outbox staging, and `NewThreadComposer` staged callbacks; migrate all 8 submit handlers and 2 queued-message hosts.
3. **PR 3 (Terminal Sync & `useSecondaryPanelCommands`)**: Fold `buildTerminalSyncedSecondaryFileTabs` / `syncTerminalTabsInFixedPanelState` into `useThreadFileTabs.ts`, extract shared right-panel command/navigation wiring across `RootComposeView`, `ThreadDetailView`, and `PluginPanelRightPanelHost`, and reuse `usePluginDetailNavigation`.
4. **Checkpoint**: Run `@omnyo/app` typecheck, lint, unit tests, production build, and `storybook:build`.

## 6. Verification & Acceptance Criteria

- `pnpm --filter @omnyo/app typecheck`
- `pnpm --filter @omnyo/app lint`
- `pnpm --filter @omnyo/app test` (specifically verifying composer submission/rollback, queued-message editing, secondary-panel terminal sync, `Cmd+W` close-tab, and `NewChatDock` tests)
- `pnpm --filter @omnyo/app build && pnpm --filter @omnyo/app storybook:build`

## 7. Rollback & Stop Conditions

- **Rollback**: All 3 PRs are independent UI refactors and cleanly revertible.
- **Stop Conditions**:
  - Stop PR 2 if unifying `ThreadDetailPromptArea.handleSend` and `EmbeddedThreadChat.handleSubmit` alters send-outbox behavior unintentionally — keep outbox staging explicitly controlled by a caller option rather than forcing identical send semantics.
  - Stop PR 1 if visual inspection in Ladle shows any spacing/padding drift between `"dock"` and `"shelf"` variants.
