# App parts

Reusable UI parts that live in `apps/app` and not in `packages/shared-ui`.
Most sit in [`apps/app/src/components/ui`](../../apps/app/src/components/ui);
a few that several screens share live next to their feature. This page says
what each part is for, who uses it, whether a plugin keeps its own copy, and
whether it should stay in the app, move to shared-ui, or give way to a shared
component that already does the job.

| | |
| --- | --- |
| App import | `import { SettingsSection } from "@/components/ui/settings-section";` (relative `./<module>.js` inside the folder) |
| Plugin import | None. Of the 35 bundled plugins whose `tsconfig.json` maps `@/*`, 33 point it at `packages/shared-ui/src` (for example [`plugins/git/tsconfig.json`](../../plugins/git/tsconfig.json)); `connect` and `omnyo-account` point it at their own folder. Either way `@/components/ui/settings-section` never reaches the app. A plugin that wants one of these parts copies it today. |
| Standalone plugins | None. No app part has a `packages/plugin-registry/r/<module>.json` item. `r/copy-button.json` and `r/question-form.json` exist, but they hold the shared-ui modules of the same name, not the app files. |
| Counted | 17 December 2026, commit `3d25d26aac` |
| Rules | [`apps/app/src/components/ui/README.md`](../../apps/app/src/components/ui/README.md) (what belongs in the folder), [`DESIGN.md`](../../DESIGN.md#components) (the "Do two places need it?" step) |

## How to read this page

**Importers** is the number of production files that import the module, found
by resolving every import specifier (`@/…` and relative paths) in
`apps/app/src`, `apps/app/.ladle`, `packages`, `plugins` and
`standalone-plugins`. The number after the slash counts tests, stories and
`.ladle` files. A `vi.mock("…")` of the module does not count as an import.
A plain `rg` misses relative imports, so recount with both forms, and end the
pattern at the closing quote so `./settings-sections` (another module) does
not match:

```sh
rg -l --glob '!**/*.test.*' --glob '!**/*.stories.*' \
  '/ui/settings-section(\.js)?"|"\./settings-section(\.js)?"' apps/app/src
```

This prints the 35 production importers of `settings-section`.

**Status** is one of:

| Status | Meaning |
| --- | --- |
| Keep app-only | It depends on app data, routing or app CSS, or one caller uses it. Leave it where it is. |
| Move to shared-ui | It is pure presentation and a plugin already keeps a copy, or two places need it. The section below names the module and API it should get. |
| Duplicate of `<shared>` | A shared component already does the job. Move the callers onto it. |

**Plugin copy** names a plugin file that builds the same thing by hand.
"None found" means a search for its classes, labels and structure found none.
"No (integration)" means the part wires app state, so a plugin copy would make
no sense; plugins reach the host's version through the plugin SDK where one
exists.

Every module in `apps/app/src/components/ui` is on this page except
`theme.css` (the tokens; see the foundation pages) and `shine-sweep.png` (the
mask image behind the `animate-shine` and `animate-shine-icon` classes in
`theme.css`).

## At a glance

### Parts that should move to shared-ui

| Part | Module | Importers | Plugin copy | Proposed module |
| --- | --- | --- | --- | --- |
| [Settings sections](#settings-sections) | [`settings-section.tsx`](../../apps/app/src/components/ui/settings-section.tsx) | 35 / 0 | `account-pool`, `storage-retention` | `@omnyo/shared-ui/settings-section` |
| [Key and value rows](#key-and-value-rows) | [`detail-card.tsx`](../../apps/app/src/components/ui/detail-card.tsx) | 4 / 2 | Many `<dl>` grids, including `state-machines` `KvGrid` | `@omnyo/shared-ui/detail-card` |
| [Icon copy button](#the-two-copy-buttons) | [`copy-button.tsx`](../../apps/app/src/components/ui/copy-button.tsx) | 12 / 1 | `inline-vis`, `docs`, `connect`, `monaco-editor`, `glance` | add to `@omnyo/shared-ui/copy-button` |
| [Error detail](#error-detail) | [`error-detail.tsx`](../../apps/app/src/components/ui/error-detail.tsx) | 23 / 0 | `automations` run history | `@omnyo/shared-ui/error-detail` |
| [Overflow fade](#overflow-fade) | [`overflow-fade.tsx`](../../apps/app/src/components/ui/overflow-fade.tsx) | 8 / 1 | `docs`, `workflows`, `inline-vis`, `automations`, `workspace-github` | `@omnyo/shared-ui/overflow-fade` |
| [Start truncation](#start-truncation) | [`truncate-start.tsx`](../../apps/app/src/components/ui/truncate-start.tsx) | 6 / 0 | `environment-git-worktree`, `monaco-editor` | `@omnyo/shared-ui/truncate-start` |
| [Split button](#split-button) | [`split-button.tsx`](../../apps/app/src/components/ui/split-button.tsx) | 1 / 2 | `git` pull request card, `tasks` dispatch control | `@omnyo/shared-ui/split-button` |
| [Diff tally](#diff-tally-and-size-bar) | [`diff-stats-tally.tsx`](../../apps/app/src/components/ui/diff-stats-tally.tsx) | 7 / 1 | `git` `DiffTally`, `workspace-github` `DiffNumbers` and `DiffBar` | `@omnyo/shared-ui/diff-stats-tally` |
| [Closeable tab](#closeable-tabs) | [`tab-pill.tsx`](../../apps/app/src/components/ui/tab-pill.tsx) and the tab in [`PaneTabStrip.tsx`](https://github.com/alexburlis/omnyo/blob/3d25d26aace79be5def26056131cf9414537d64e/apps/app/src/views/thread-detail/PaneTabStrip.tsx) | 4 / 1 and 3 / 1 | None found | `@omnyo/shared-ui/tab-pill` |

### Parts that duplicate a shared component

| Part | Where | Importers | Use instead |
| --- | --- | --- | --- |
| `InfoSection` | [`info-list.tsx:169`](../../apps/app/src/components/secondary-panel/info/info-list.tsx) | 4 / 2 | `CollapsibleSection` ([Section](components/section-header.md)); `SectionHeader` when it has no `collapse` |
| `InfoCountPill` | [`info-list.tsx:65`](../../apps/app/src/components/secondary-panel/info/info-list.tsx) | 1 / 0 | `SECTION_COUNT_CLASS` ([Section](components/section-header.md)) |
| `SettingsBadge` | [`settings-section.tsx:125`](../../apps/app/src/components/ui/settings-section.tsx) | 7 / 0 | `Badge` ([Badge](components/badge.md)) |
| `AppCommandShortcutPill` | [`AppCommandShortcutHint.tsx:21`](../../apps/app/src/components/commands/AppCommandShortcutHint.tsx) | 6 / 1 (`AppCommandShortcutHint` 11 / 0) | `Kbd variant="soft"` ([Keyboard hint](components/kbd.md)) |
| `PickerEmptyState` | [`PickerEmptyState.tsx:15`](../../apps/app/src/components/pickers/PickerEmptyState.tsx) | 6 / 0 | [Empty state](components/empty-state.md). `EmptyState` is one row; `EmptyStateBlock` is centred and stacked but page-sized (44 px icon ring, `text-base` title, 24 × 40 px padding). Neither matches the picker's 16 px icon, `text-xs` message and `role="status"`, so a compact block size comes first. |
| `OpenInEditorButton` | [`open-in-editor-button.tsx:13`](../../apps/app/src/components/ui/open-in-editor-button.tsx) | 2 / 0 | `Button variant="ghost" size="icon-xs"` ([Button](components/button.md)) |
| `KeyValueGrid` | [`plugin-ui.tsx:317`](../../apps/app/src/components/plugin/management/plugin-ui.tsx) | 1 / 0 | `DetailRow` (see [Key and value rows](#key-and-value-rows)) |
| `DetailsDisclosure` | [`plugin-ui.tsx:275`](../../apps/app/src/components/plugin/management/plugin-ui.tsx) | 2 / 0 | `CollapsibleSection` ([Section](components/section-header.md)) |

What each draws today, from the source:

| Part | Props | Look |
| --- | --- | --- |
| `InfoSection` | `label`, `count?`, `accessory?`, `trailing?`, `collapse?` (`{ collapsed, setCollapsed }`), `children` | Title `<h3>` `text-[12px] font-medium leading-5 text-subtle-foreground` (`text-[12px]` moves to `text-xs`, [Text sizes](migration/text-sizes.md)); with `collapse` the title is a button with `aria-expanded` and `aria-controls`, and the body is a Radix `Collapsible` |
| `InfoCountPill` | `count` | `rounded-full bg-surface-recessed px-1.5 text-2xs leading-4 font-normal text-muted-foreground tabular-nums`, 6 px left margin. `SECTION_COUNT_CLASS` is `bg-state-hover` and `font-semibold` with a 16 px minimum. |
| `SettingsBadge` | `children` | See [Settings sections](#settings-sections) |
| `AppCommandShortcutPill` | `shortcut` (`{ label }`), `ariaHidden` (`true`), `inlineHint` (`false`; adds the app's inline-hint data attribute), `className` | `<kbd>` `rounded-sm bg-state-hover px-1.5 py-1 font-sans text-xs leading-none tabular-nums text-subtle-foreground opacity-60` |
| `AppCommandShortcutHint` | `shortcut` (or `null`), `className` | The pill, shown only while the primary modifier key is held, fading in over `--motion-duration-fast` |
| `PickerEmptyState` | `icon`, `message`, `hint?`, `className` | `role="status"`, centred column, `gap-1 px-3 py-4` (`py-5` on a coarse pointer under `md`), `text-xs text-muted-foreground`, 16 px icon; `hint` in `text-subtle-foreground` |
| `OpenInEditorButton` | `onClick`, `label` (`"Open in editor"`, the `aria-label`), other `<button>` attributes except `type` and `title`; forwards its ref | 20 px (`size-5`) `rounded-md`, 12 px `ExternalLink`, `text-muted-foreground`, `hover:bg-state-hover`, `focus-visible:ring-1 ring-ring`. No coarse-pointer size. |
| `KeyValueGrid` | `entries` (`{ key, value }[]`) | `<dl>` `grid-cols-[8rem_1fr] gap-x-3 gap-y-1.5 text-xs`; key `text-muted-foreground`, value `font-mono text-foreground` |
| `DetailsDisclosure` | `summary` (string), `children`, `defaultExpanded` (`false`), `className` | `rounded-lg border border-border-seam text-xs`; trigger row `bg-muted/40 px-3 py-2 text-muted-foreground`, 14 px `ChevronDown` that turns 180°; body `border-t px-3 py-2.5` |

The modules hold more than these parts. `PickerEmptyState.tsx` also exports
`pickerNoMatchMessage(noun, query)`, which returns `No <noun> match “<query>”`.
`info-list.tsx` also exports `InfoList`, `InfoListRow`, `InfoListMoreRow`,
`InfoRowTime`, `InfoSubheading`, `infoListCollapses`,
`INFO_LIST_CARET_CLASS` and the types `InfoSectionCollapse`,
`InfoSectionHeadingProps`, `InfoSectionProps`, `InfoListRowTarget`,
`InfoListRowProps`, `InfoRowActionItem` and `InfoListProps`: the Info panel's
rows, which stay with that feature. `plugin-ui.tsx` also exports the plugin
manager's helpers (`PluginLogo`, `PluginCategoryIcon`, `CatalogEntryIcon`,
`CatalogEntryIconChip`, `FullTrustWarning`, `RollbackNote`,
`pluginCatalogCategoryIconName`, `pluginInstallCountPresentation`,
`PluginInstallCountPresentation`, `isReadablePluginVersion`,
`displayPluginVersion`, `formatAbsoluteDate`, `formatUrlLabel`,
`UPDATE_ICON_STYLE`, `SUCCESS_TEXT_STYLE`, `NEW_TEXT_STYLE`), which also stay
with their feature.

### Parts to keep in the app

| Part | Module | Exports | For | Importers | Plugin copy |
| --- | --- | --- | --- | --- | --- |
| Page shell | [`page-shell.tsx`](../../apps/app/src/components/ui/page-shell.tsx), [`page-shell-content-style.ts`](../../apps/app/src/components/ui/page-shell-content-style.ts) | `PageShell`, `PageShellFooter`, `THREAD_TIMELINE_SHELL_PROPS`, `threadPageFrameClassName`; `PAGE_SHELL_CONTENT_STYLE` | The centred scroll column of a chat or settings page with a sticky footer. See [Page shell](#page-shell). | 8 / 4; 3 / 1 | None found |
| Route loading skeleton | [`route-loading-skeleton.tsx`](../../apps/app/src/components/ui/route-loading-skeleton.tsx) | `RouteLoadingSkeleton`, `isRouteLoadingSkeletonMounted` | The placeholder for a lazy route: header bar, body, composer. See [Route loading skeleton](#route-loading-skeleton). | 8 / 1 | None found |
| Scroll to latest | [`scroll-to-bottom-button.tsx`](../../apps/app/src/components/ui/scroll-to-bottom-button.tsx) | `ScrollToBottomButton` | The floating "Latest" pill over a chat. See [Scroll to latest](#scroll-to-latest). | 1 / 2 | None found |
| App toasts | [`app-toast.tsx`](../../apps/app/src/components/ui/app-toast.tsx), [`app-toast-runtime.ts`](../../apps/app/src/components/ui/app-toast-runtime.ts) | `appToast`, `AppToastContent`, `AppToastOptions`, `AppToastTone`, `iconForTone`; `withSonnerToast`, `attachSonnerToast`, `requestToaster`, `subscribeToasterRequest`, `isToasterRequested`, `markToasterUnavailable`, `whenToasterSettled` | Every app toast, recorded in the notification centre. See [Toasts](#toasts). | 79 / 29; 4 / 4 | No (plugins call `toast` from `sonner`, shimmed to the host) |
| Overlay layers | [`app-overlay-layers.ts`](../../apps/app/src/components/ui/app-overlay-layers.ts) | `APP_OVERLAY_LAYER` | The z-index map of app chrome. See [Layers](#layers). | 7 / 4 | No (integration) |
| Timeline disclosure | [`disclosure.tsx`](../../apps/app/src/components/ui/disclosure.tsx) | `CollapsibleHeader`, `ExpandablePanel`, `ExpandablePanelIntentHandlers`, `getCollapsibleHeaderToneClass`, `COLLAPSIBLE_HEADER_COLLAPSED_TONE_CLASS`, `COLLAPSIBLE_HEADER_STATIC_TONE_CLASS`, `COLLAPSIBLE_HEADER_BUTTON_BASE_CLASS` | Folding timeline rows with a height animation and optional collapsed content. Reads a Jotai atom (`layoutAnimationInFlightCountAtom`) and the app's shared resize observer. The closest shared part, `CollapsibleSection`, has no collapsed content and no measured height. | 2 / 2 | None found |
| Height transition | [`height-transition.tsx`](../../apps/app/src/components/ui/height-transition.tsx) | `HeightTransition` | Grows or shrinks a block on `visible`, used by the timeline surface. Uses the Jotai store and document visibility. | 1 / 2 | None found |
| Middle path truncation | [`truncate-path-middle.tsx`](../../apps/app/src/components/ui/truncate-path-middle.tsx) | `useFittedPathMiddle`, `fitPathMiddle`, `splitPathForMiddleTruncation` | Fits a path to its box as `head/…/last/two`, measured on a canvas. One caller (`ThreadMetadataContent`). Move it with `TruncateStart` if a plugin needs it. | 1 / 1 | None found |
| File path link | [`file-path-link.tsx`](../../apps/app/src/components/ui/file-path-link.tsx) | `FilePathLink` | A file path (or `displayName`) as `text-xs leading-5` text, start-truncated, with `title` set to the full path; a button with hover underline when `onClick` is given. Props: `path`, `displayName`, `onClick`, `className`. Plugins use the SDK's `experimental_FileLink` instead. | 2 / 0 | None found |
| Pane tab strip | [`PaneTabStrip.tsx`](https://github.com/alexburlis/omnyo/blob/3d25d26aace79be5def26056131cf9414537d64e/apps/app/src/views/thread-detail/PaneTabStrip.tsx) | `PaneTabStrip`, `PaneTabUrgency`, `partitionPaneTabsForWidth`, `partitionPaneTabsByVisibleInactiveCount`, `countVisibleInactivePaneTabs`, `resolveMostUrgentTabTone`, `PartitionPaneTabsResult` | The tabs of a split pane, from `PaneContext` and the thread list. Its tab drawing should become the shared tab; see [Closeable tabs](#closeable-tabs). | 3 / 1 | None found |
| Image lightbox | [`image-lightbox.tsx`](../../packages/shared-ui/src/components/ui/image-lightbox.tsx), [`zoomable-image.tsx`](../../packages/shared-ui/src/components/ui/zoomable-image.tsx) | `ImageLightbox`, `getWrappedImageIndex`, `getImageLightboxKeyAction`, `IMAGE_TRANSPARENCY_CHECKER_STYLE`; `ZoomableImage` | Full-window image viewer with zoom, previous and next (Esc closes, Left and Right step). Plugins reach it through the SDK's `experimental_ImagePreview` ([`PluginImagePreview.tsx`](../../apps/app/src/components/plugin/PluginImagePreview.tsx)), which takes one same-origin `blob:` PNG, JPEG or WebP. | 9 / 2; 1 / 0 | `tasks` `Lightbox` ([`attachments.tsx:94`](../../plugins/tasks/views/detail/attachments.tsx)), `team-chat` `LightboxImage` ([`LightboxImage.tsx:5`](../../plugins/team-chat/app/LightboxImage.tsx)), `browser-automation` `LightboxBody` ([`app.tsx:414`](../../plugins/browser-automation/app.tsx)) |
| List loading placeholder | [`ListLoadingPlaceholder.tsx`](../../apps/app/src/components/ui/ListLoadingPlaceholder.tsx) | `ListLoadingPlaceholder` | Three `Skeleton` bars (12 px tall at 75%, 50%, 67% width, 12 px apart) in a `role="status"` box (`px-3 py-4`) with `aria-label={label}` and the same text `sr-only`, for picker and palette lists. Shows at once; it does not wrap `DelayedLoading`. | 4 / 0 | Plugins draw their own `Skeleton` stacks, such as [`keep-awake/app.tsx:202`](../../plugins/keep-awake/app.tsx) |
| Picker and code loading rows | [`PickerLoadingRows.tsx`](../../apps/app/src/components/pickers/PickerLoadingRows.tsx), [`code-loading-skeletons.tsx`](../../apps/app/src/components/code/code-loading-skeletons.tsx) | `PickerLoadingRows`, `ReasoningLoadingIndicator`; `DiffLoadingSkeleton`, `SourceLoadingSkeleton` | `Skeleton` compositions. `PickerLoadingRows` (`label`, `rowDataAttribute`): a `role="status"` list of four rows padded like picker items, each a 12 px bar (80, 112, 96, 128 px wide, at most 75%) that waits for `DelayedLoading`. `ReasoningLoadingIndicator`: a 12 × 32 px delayed bar labelled "Loading reasoning levels". `DiffLoadingSkeleton`: six 12 px bars, 100% to 84%. `SourceLoadingSkeleton`: six 12 px bars of mixed width, `aria-busy`. | 4 / 0; 10 / 0 | None found |
| Page updating | [`page-updating-indicator.tsx`](../../apps/app/src/components/ui/page-updating-indicator.tsx) | `PageUpdatingBadge`, `PageUpdatingBar` | "Updating" pill and 2 px indeterminate bar while a page refetches. Reads `useIsPageRefreshing` and shows with the same 120 ms delay and 320 ms minimum as the route indicator. Badge: `label` (`"Updating"`), `className`; `rounded-full border-border-hairline bg-muted/60 px-2 py-0.5`, a 12 px spinning `Spinner`, `role="status"` `aria-live="polite"`; the word shows only once the `page-header` container is 360 px wide. Bar: `label` (`"Updating page data"`), `className`; `role="progressbar"`, at the bottom of its parent, a one-third `bg-muted-foreground/60` segment. The badge's `text-[11px]` moves to `text-caption` ([Text sizes](migration/text-sizes.md)). | 3 / 0 | None found |
| Route navigation indicator | [`route-navigation-indicator.tsx`](../../apps/app/src/components/ui/route-navigation-indicator.tsx) | `RouteNavigationIndicator`, `useDelayedBusyIndicator`, `ROUTE_NAVIGATION_INDICATOR_REVEAL_DELAY_MS` (120), `ROUTE_NAVIGATION_INDICATOR_MIN_VISIBLE_MS` (320) | A 2 px bar at the top of the window while a route loads. Shows after 120 ms and stays at least 320 ms. Shared `DelayedLoading` waits 200 ms and has no minimum. | 2 / 2 | None found |
| Split resize divider | [`SplitResizeDivider.tsx`](../../apps/app/src/components/ui/SplitResizeDivider.tsx) | `SplitResizeDivider`, `SplitResizeCursor` | 1 px `role="separator"` between panes (`bg-border-seam`; `bg-ring/40` while dragging; `bg-ring` with a 2 px `outline-ring` on focus) with a 12 px hit area. Left/Right (or Up/Down when stacked) move 3%, 10% with Shift, clamped to 15%–85%; Home and Enter reset to 50%; Esc cancels a drag. A drag snaps through `split-resize-snap`. `aria-label` defaults to "Resize split panes" or "Resize stacked panes". Required props: `boundaryIndex`, `childCount`, `dir` (`"row"` or `"col"`), `hidden`, `onResize(fraction)`; optional `ariaHidden`, `ariaLabel`, `className`, `hitTargetDataAttr`, `onBeforeDrag`, `onPreviewResize`, `onResizeDragChange`, `requirePointerMoveToCommit`. | 2 / 0 | `monaco-editor` file tree divider ([`FileTreePanel.tsx:293`](../../plugins/monaco-editor/components/FileTreePanel.tsx)) |
| Sidebar | [`sidebar.tsx`](../../apps/app/src/components/ui/sidebar.tsx) | `Sidebar`, `SidebarContent`, `SidebarInset`, `SidebarMenu`, `SidebarMenuButton`, `SidebarMenuItem`, `SidebarProvider`, `SidebarTrigger`; hooks `useCloseMobileSidebar`, `useIsMobileSidebarOpen`, `useIsSidebarCompactViewport`, `useIsSidebarFramed`, `useIsSidebarShowing`, `useOptionalIsSidebarShowing`, `useOptionalSidebarActions`, `useSidebarActions`, `useSidebarDesktopOpen`, `useSidebarWidth`; constants `SIDEBAR_MOBILE_REALIZE_TIMEOUT_MS` (250), `SIDEBAR_MOBILE_SPRING` (`response` 0.14, `dampingRatio` 0.92, `durationMs` 100), `SIDEBAR_MOBILE_FLICK_MIN_MS` (50), `SIDEBAR_MOBILE_PANEL_SLIDE_PX` (64) | The window's sidebar column, its phone drawer and the swipe gestures. `SidebarMenuButton` is a 32 px (`h-8`) `text-sm` row with a 10 px radius, `hover:bg-sidebar-accent`, `focus-visible:ring-2 ring-sidebar-ring`, and a right-side tooltip only while the sidebar is collapsed on desktop; `PluginSidebarFooterItems` and `SidebarPluginAttentionGlyph` use it. | 24 / 33 | No (integration) |
| Gestures | [`use-horizontal-swipe-gesture.ts`](../../apps/app/src/components/ui/use-horizontal-swipe-gesture.ts), [`use-horizontal-dismiss-drag.ts`](../../apps/app/src/components/ui/use-horizontal-dismiss-drag.ts), [`gesture-dom.ts`](../../apps/app/src/components/ui/gesture-dom.ts) | `useHorizontalSwipeGesture`, `HorizontalSwipeSession`, `SwipeInput` (`"pointer" \| "touch"`), `HORIZONTAL_SWIPE_BROWSER_EDGE_GUARD_PX` (24); `useHorizontalDismissDrag`, `DragProgress`; `findTouchById`, `isHorizontallyScrollableElement`, `hasTextSelectionWithin`, `listenToGesture` | Swipe to open or dismiss the phone sidebar (`sidebar.tsx`) and the compact secondary panel (`CompactSecondaryPanelShelf`). | 2 / 0; 2 / 1; 3 / 0 | No (integration) |
| Visibility stores | [`secondary-panel-shelf-visibility.ts`](../../apps/app/src/components/ui/secondary-panel-shelf-visibility.ts), [`sidebar-mobile-drawer-visibility.ts`](../../apps/app/src/components/ui/sidebar-mobile-drawer-visibility.ts), [`layoutAnimationAtoms.ts`](../../apps/app/src/components/ui/layoutAnimationAtoms.ts), [`timeline-resize.ts`](../../apps/app/src/components/ui/timeline-resize.ts) | `usePanelShelfState`, `getCompactSecondaryPanelPresentation`, `setCompactSecondaryPanelPresentation`, `subscribeCompactSecondaryPanelShelfShowing`, `COMPACT_SHELF_HIDDEN_FIXED_CHROME_CLASS`, `CompactSecondaryPanelPresentation`; `isCompactSidebarDrawerShowing`, `setCompactSidebarDrawerShowing`, `subscribeCompactSidebarDrawerShowing`; `layoutAnimationInFlightCountAtom`; `trackTimelineWidth`, `freezeSplitTimelines` | Module state that chrome reads to stay in step. Nothing to draw. | 3 / 3; 3 / 3; 3 / 1; 2 / 0 | No (integration) |
| Hover popover | [`hooks/use-hover-popover.ts`](../../apps/app/src/components/ui/hooks/use-hover-popover.ts) | `useHoverPopover` | Opens a `Popover` on hover or focus with open and close delays (`openDelayMs` 0, `closeDelayMs` 160, `hoverableContent` `true`; with `false`, moving the pointer onto the content does not keep it open). Opening never moves focus into the content. Returns `open`, `triggerHoverProps`, `contentHoverProps` and `handleOpenChange`. On a device without hover, pointer and focus do nothing; only a tap through `handleOpenChange` opens it. Used by the context-window indicator and the pane maximize button. Shared `HoverCard` covers read-only hover content. | 2 / 1 | None found |
| Bottom-anchored scroll | [`bottom-anchored-scroll-body.tsx`](../../apps/app/src/components/ui/bottom-anchored-scroll-body.tsx), [`bottom-anchored-scroll-snapshot.ts`](../../apps/app/src/components/ui/bottom-anchored-scroll-snapshot.ts) | `BottomAnchoredScrollBody`, `useBottomAnchoredScroll`, `useBottomAnchoredScrollActions`, `BottomAnchorContext`, `BottomAnchorActionsContext`, `BottomAnchorContextValue`, `BottomAnchorActionsContextValue`; `TimelineScrollViewState`, `TimelineScrollSnapshot`, `BOTTOM_SCROLL_SNAPSHOT`, `TIMELINE_ROW_ID_SELECTOR`, `READING_ANCHOR_SELECTOR`, `anchorScrollSnapshot`, `isTimelineScrollSnapshot`, `scrollTopForSnapshotOffset`, `findTimelineRow`, `resolveAnchorElement` | The chat transcript's scroller: follows the latest message, keeps the reading position, restores it per history entry. | 18 / 17; 5 / 2 | No (plugins embed the host's `ThreadChat`) |
| Route anchors | [`app-route-anchor.tsx`](../../apps/app/src/components/ui/app-route-anchor.tsx) | `RouteAnchor`, `RouteNavigationProvider`, `PluginDetailRouteNavigationProvider`, `useRouteNavigate`, `useImmediateRouteNavigate`, `useActivatedRouteNavigate`, `useOptionalRouteNavigation`, `useOptimisticPathname`, `useIsRouteNavigationPending`, `useRouteAnchorDelegate`, `classifyOpenIntent`, `OpenIntent` | In-app links that honour Click, ⌥ Click and ⌘ or Ctrl Click (`classifyOpenIntent` returns `"here"`, `"tab"`, `"beside"`). Shift Click, ⌥⌘ Click, a non-primary button, a prevented event or a `target` other than `_self` go to the browser. | 40 / 31 | No (plugins use the SDK's `UrlLink`) |
| Menu item sets | [`tab-context-menu-items.tsx`](../../apps/app/src/components/ui/tab-context-menu-items.tsx), [`web-link-context-menu-items.tsx`](../../apps/app/src/components/ui/web-link-context-menu-items.tsx), [`file-context-menu-items.tsx`](../../apps/app/src/components/ui/file-context-menu-items.tsx) | `TabCloseMenuItems`, `TabCloseMenuItemsProps`; `WebLinkContextMenuItems`, `WebLinkContextMenuItemsProps`, `applyLinkOpenPreferenceChange`; `FileContextMenuItems`, `FileContextMenuItemsProps`, `FileOpenerMenuEntry`, `buildLocalFileContextMenuItems`, `matchingFileOpeners`, `getFileExtension` | Fixed menu items built on `ActionMenuItem` and `ContextMenuItem`: Close tab, Close other tabs, Close tabs to the right (only with `onCloseRight`); open the link, open it in the app browser, "Copy link" (`copyLabel`) and an in-app or external radio preference; Open with, "Open preview", "Copy file path", "Copy file name". | 1 / 0; 3 / 1; 3 / 0 | No (integration) |
| Global menus | [`GlobalLinkContextMenuHost.tsx`](../../apps/app/src/components/ui/GlobalLinkContextMenuHost.tsx), [`NativeDesktopContextMenuProvider.tsx`](../../apps/app/src/components/ui/NativeDesktopContextMenuProvider.tsx) | `GlobalLinkContextMenuHost`, `GlobalLinkContextMenuTarget`, `resolveGlobalLinkContextMenuTarget`; `NativeDesktopContextMenuProvider` | The right-click menu for any link in the window, and the bridge that shows shared context menus as NSMenu on macOS. Mounted once in `App.tsx`. | 1 / 1; 1 / 1 | No (integration) |
| Managed preview link | [`managed-preview-link.tsx`](../../apps/app/src/components/ui/managed-preview-link.tsx), [`preview-announcements.tsx`](../../apps/app/src/components/ui/preview-announcements.tsx) | `ManagedPreviewLink`, `useManagedPreviewList`, `useManagedPreviewStatus`, `freshManagedPreviewStatus`, `useManagedPreviewVisibility`, `useManagedPreviewRefresh`, `routeManagedPreviewHref`, `openManagedPreviewInApp`; `PreviewAnnouncementsProvider`, `PreviewAnnouncementContext` | Dev-server links in chat messages with live status, and the polite live region that announces their changes. Uses React Query and the host daemon. | 2 / 1; 2 / 1 | No (integration) |
| Question form wrapper | [`question-form.tsx`](../../apps/app/src/components/ui/question-form.tsx) | `QuestionForm`, `useAppQuestionFormController`, `QuestionPendingStatus`, `QuestionMarkdown`, `QuestionPreview` | Wraps the shared `QuestionForm` with the app's send lifecycle (one request at a time, a selection haptic, scroll to latest) and Markdown, code and diff previews. | 4 / 8 | No (wraps [Question form](components/question-form.md)) |
| Timeline blocks | [`event-code-block.tsx`](../../apps/app/src/components/ui/event-code-block.tsx), [`expandable-line.tsx`](../../apps/app/src/components/ui/expandable-line.tsx), [`conversation.tsx`](../../apps/app/src/components/ui/conversation.tsx), [`detail-scroll-size.ts`](../../apps/app/src/components/ui/detail-scroll-size.ts) | `EventCodeBlock`; `ExpandableLine`; `ConversationTimeline`; `getDetailScrollMaxHeightClass`, `DetailScrollSize` | `EventCodeBlock` (`children`, `className`, `tone`): a `font-mono text-xs leading-tight` `<pre>` with a 12 px radius; `tone="default"` has `border-border bg-surface-raised text-muted-foreground`, `"danger"` only `text-destructive-text`. `ExpandableLine` (`fullText`, `children`, `collapsedClassName`): a button with `aria-expanded` that toggles between your collapsed classes and full wrapped text, ignores the click while text is selected, and shows `fullText` as its `title`. `ConversationTimeline`: the transcript's column (`flex-col gap-1`), passing `<div>` attributes through. `getDetailScrollMaxHeightClass`: `summary` 240 px, `base` 288 px, `delegation` 768 px. | 2 / 0; 1 / 0; 4 / 1; 3 / 0 | None found |
| Omnyo logo | [`omnyo-logo.tsx`](../../apps/app/src/components/ui/omnyo-logo.tsx) | `OmnyoLogo` | The logo as two `<img>`s swapped by `dark:`; `aria-hidden`; default `size-4`. | 4 / 0 | None found |
| Page header | [`AppPageHeader.tsx`](../../apps/app/src/components/layout/AppPageHeader.tsx) | `AppPageHeader`, `HEADER_ICON_BUTTON_CLASS`, `HEADER_PANE_ACTION_ICON_BUTTON_CLASS`, `HEADER_SEAM_CLASS`, `APP_PAGE_HEADER_SURFACE_CLASS` | The pane and page header with window-drag, traffic-light reserve and the page-updating badge and bar. Height is `--omnyo-app-chrome-row-height` (48 px); `dense` makes it 40 px when the sidebar is framed, the viewport is not compact and the header is not a split pane's. Props: `center`, `actions`, `className`, `dense` (`false`), `headerRef`, `isWindowDragRegion` (`true`), `ownsWindowTopLeft` (`true`). On a compact viewport a tap on empty header space scrolls the page to the top. `HEADER_SEAM_CLASS` is `border-b border-border-seam-vertical/60`; `APP_PAGE_HEADER_SURFACE_CLASS` is `bg-surface-scrim`. | 13 / 8 | No (plugins get the host header) |
| Option picker | [`OptionPicker.tsx`](../../apps/app/src/components/pickers/OptionPicker.tsx) | `OptionPicker`, `PickerOption` | The composer's dropdown pickers, built on `option-display` classes and `DropdownMenu`. Plugins copy the [Chat toolbar](patterns/chat-toolbar.md) pattern instead. | 19 / 11 | None found |
| Plugin icon | [`PluginIcon.tsx`](../../apps/app/src/components/plugin/PluginIcon.tsx) | `PluginIcon`, `PluginItemIcon`, `pluginIconName`, re-export `PluginCompactIconMask` | Looks up a plugin's branding, then draws the shared `PluginCompactIconMask` or an `Icon`. | 28 / 3 | No (wraps [Avatar](components/avatar.md)'s `plugin-icon`) |
| Machine status dot | [`MachineStatusDot.tsx`](../../apps/app/src/components/machines/MachineStatusDot.tsx) | `MachineStatusDot` | A 6 px dot by `tone` (or `connected`): `online` `bg-success`, `attention` `bg-attention`, `failed` `bg-destructive`, `offline` a 1 px `border-muted-foreground` ring. With `label` it gets a tooltip and, unless `decorative`, `role="img"` and `aria-label`; otherwise it is `aria-hidden`. `DESIGN.md` lets a machine-online dot keep its own style. | 8 / 0 | None found |
| Markdown rendering | 31 modules: `markdown-*.ts(x)`, [`lazy-markdown-html.tsx`](../../apps/app/src/components/ui/lazy-markdown-html.tsx), [`code-fence-box-memory.ts`](../../apps/app/src/components/ui/code-fence-box-memory.ts), [`inline-image-gallery-context.ts`](../../apps/app/src/components/ui/inline-image-gallery-context.ts), plus `markdown-code-highlight.css` and `markdown-image-group.css` | Entry point `MarkdownPreview` (also `MarkdownTablesContainedContext`, `MarkdownThreadMentions`) in [`markdown-preview.tsx`](../../apps/app/src/components/ui/markdown-preview.tsx); the rest are parsers, remark and rehype plugins, link routing, Mermaid, KaTeX, code highlighting and the parse worker | Chat message and document Markdown. 29 files outside the group import it. Plugins get it as the SDK's `Markdown` component ([`LazyPluginMarkdown`](../../apps/app/src/components/plugin/LazyPluginMarkdown.tsx)). | `MarkdownPreview` 9 / 14 | No (plugins use the SDK `Markdown`) |

## Parts that should move to shared-ui

Each part below is pure presentation, or can be once one app dependency is
passed in as a prop. Moving one means: put the file in
`packages/shared-ui/src/components/ui/`, add it to
`packages/shared-ui/package.json` `exports`, give it a catalog entry in
[`manifest.ts`](../../apps/app/.ladle/catalog/manifest.ts) (or a reason in
`CATALOG_EXCLUSIONS`), add its name to `uiItems` in
[`packages/plugin-registry/registry.json`](../../packages/plugin-registry/registry.json)
and run `pnpm --filter @omnyo/plugin-registry generate` so
`packages/plugin-registry/r/<module>.json` exists, and leave a thin app
wrapper only where the app adds data.
[`catalog-manifest.test.ts`](../../apps/app/src/components/ui/catalog-manifest.test.ts)
fails until every exported or registry module has a catalog entry or an
exclusion.

### Settings sections

[`apps/app/src/components/ui/settings-section.tsx`](../../apps/app/src/components/ui/settings-section.tsx)
draws every Settings page: a titled section with a bordered body, rows inside
it, and a row that pairs a label and description with its control. It imports
only React and `cn`.

| Export | Kind | Importers | Purpose |
| --- | --- | --- | --- |
| `SettingsSection` | component | 26 | Title, optional description and action, then a body card |
| `SettingsWithControl` | component | 19 | One setting: label, optional badge and description, and its control |
| `SettingsRow` | component (`forwardRef` to `div`, passes `HTMLAttributes`) | 10 | A plain row inside a body |
| `SettingsRowList` | component | 9 | Rows with a 1 px `divide-border` between them |
| `SettingsBadge` | component | 7 | A small tag beside a setting label |
| `SettingsDetailRow` | component | 2 | A label and a read-only value |
| `SettingsControlPlacement` | type | 0 | `"inline" \| "below" \| "trailing"` |

35 production files import the module: 30 in `components/settings`, plus
`MachineSettingsView`, `ProjectDetailSettingsView`, `OldServerCopySection`,
`ProjectIconSettings` and `PluginSettings`, which draws every
plugin-declared setting with `SettingsWithControl`.

What it draws, from the source:

| Part | Values |
| --- | --- |
| `SettingsSection` | `<section>` with `@container/settings` and 12 px between header and body. Title `<h2>` `text-sm font-semibold text-foreground`; description `text-xs leading-snug text-subtle-foreground`, 2 px below. Body `rounded-2xl border border-border bg-card px-4 py-3.5` (16 px radius, 16 × 14 px padding), plus `bodyClassName`. `actionPlacement="responsive"` (default) stacks the action under the title until the container is 36 rem wide; `"inline"` keeps them on one row. |
| `SettingsRow` | `flex items-center gap-3 py-2.5 text-sm`, no top padding on the first row and no bottom padding on the last |
| `SettingsWithControl` | Its own `@container/settings`. Label `<p id={labelId}>` `text-sm font-normal text-foreground`, then `labelBadge` as a `SettingsBadge`; description as in `SettingsSection`. `controlPlacement="inline"` (default) puts the control below the label in a container under 36 rem, beside it from 36 rem, and always beside it when the row contains a `role="switch"`. `"below"` always stacks, with the control full width; `"trailing"` always puts it beside. Stacked parts are 10 px apart, side-by-side ones 20 px; the control aligns to the top when there is a description and to the centre when not. The wrapper carries `data-control-placement`. |
| `SettingsDetailRow` | Label `text-foreground`, value `text-subtle-foreground`; stacked under 36 rem, value right-aligned from 36 rem |
| `SettingsBadge` | `rounded-sm border border-border bg-muted/40 px-1.5 py-0.5 text-2xs leading-none text-subtle-foreground` (4 px radius) |

The label is a `<p>`, not a `<label>`. Give the control
`aria-labelledby={labelId}` yourself.

Plugin copies:

- `plugins/account-pool` defines its own `SettingsSection`
  ([`app.tsx:497`](../../plugins/account-pool/app.tsx)) with the same header
  classes, a `@container/pool-section` query, and a `border-t` body instead of
  a card.
- `plugins/storage-retention` builds settings rows by hand: `RetentionField`
  ([`app.tsx:2170`](../../plugins/storage-retention/app.tsx)) is a
  `SettingsWithControl`, `SectionHeading`
  ([`app.tsx:1904`](../../plugins/storage-retention/app.tsx)) is a
  `SettingsSection` header, and four more description lines repeat
  `mt-0.5 text-xs leading-snug text-subtle-foreground`.
- Plugin settings stories (for example `plugins/keep-awake/app.stories.tsx:27`)
  imitate the body with `rounded-lg border border-border bg-card px-4 py-3.5`,
  an 8 px radius where the app uses 16 px.

Proposed module: `@omnyo/shared-ui/settings-section`, moved as it is.

```tsx
export function SettingsSection(props: {
  title: ReactNode;
  description?: string;
  action?: ReactNode;
  actionPlacement?: "inline" | "responsive"; // default "responsive"
  bodyClassName?: string;
  children: ReactNode;
}): JSX.Element;
export function SettingsRowList(props: { children: ReactNode }): JSX.Element;
export const SettingsRow: ForwardRefExoticComponent<
  Omit<HTMLAttributes<HTMLDivElement>, "children"> & { children: ReactNode } & RefAttributes<HTMLDivElement>
>;
export type SettingsControlPlacement = "inline" | "below" | "trailing";
export function SettingsWithControl(props: {
  label?: string;
  labelId?: string;
  labelBadge?: string;
  description?: ReactNode;
  controlPlacement?: SettingsControlPlacement; // default "inline"
  children: ReactNode;
}): JSX.Element;
export function SettingsDetailRow(props: { label: string; children: ReactNode }): JSX.Element;
```

The body classes equal `Card variant="flat"` (`rounded-2xl border border-border
bg-card`) plus `px-4 py-3.5`, so the shared version can draw the body with
[Card](components/card.md). `SettingsBadge` is a
[Label chips](migration/label-chips.md) site that becomes `Badge`; see
[Open questions](#open-questions).

### Key and value rows

[`apps/app/src/components/ui/detail-card.tsx`](../../apps/app/src/components/ui/detail-card.tsx)
lays out labels and values as a `<dl>` grid. It imports only `Icon` and `cn`.

| Export | Kind | Importers | Purpose |
| --- | --- | --- | --- |
| `DetailCard` | component (`<dl>`) | 2 | The list. `appearance` `"card"` (default) or `"flat"`; `labelWidth` sets `--detail-label-width`; `onScroll` passes through |
| `DetailRow` | component | 3 | One `<dt>`/`<dd>` pair. `align` `"center"` (default) or `"start"`; `orientation` `"horizontal"` (default) or `"vertical"`; `className`, `labelClassName`, `valueClassName` |
| `DetailRowIconLabel` | component | 2 | A 12 px icon and a truncated label |
| `DETAIL_GRID_CLASS` | class string | 1 | `grid grid-cols-[var(--detail-label-width,96px)_minmax(0,1fr)] gap-x-3` |
| `DETAIL_ROW_ICON_CLASS` | class string | 1 | `size-3 shrink-0 text-subtle-foreground max-md:pointer-coarse:size-4` |

Importers: `ThreadGitActionDialog`, `ThreadMetadataCard`,
`ThreadMetadataContent`, `ChangedFilesDetailRow`.

Sizes: rows are 4 px apart (`gap-1`) with 2 px vertical padding; label and
value are `text-xs leading-5`, label `text-muted-foreground`, value
`text-foreground`; the label column is 96 px unless `labelWidth` says
otherwise, with a 12 px gap. `align="center"` centres label and value
vertically; `"start"` leaves them at the top of the row. `orientation="vertical"`
drops the grid and stacks the value 4 px under the label. `appearance="card"`
adds `rounded-md border border-border bg-surface-raised px-2 py-1` (6 px
radius); `"flat"` adds nothing. `DetailRowIconLabel` puts its icon 6 px before
the label; the icon is 16 px on a coarse pointer under `md`.

Plugin copies: 39 `<dl>` lists in 34 files outside `detail-card.tsx`, most of
them label and value grids. Examples:
`standalone-plugins/state-machines` `KvGrid` and `KvRow`
([`fields.tsx:338`](../../standalone-plugins/state-machines/src/ui/inspector/fields.tsx)),
[`plugins/account-pool/app.tsx:2501`](../../plugins/account-pool/app.tsx)
(`grid-cols-[7rem_1fr]`),
[`plugins/tasks/views/detail/rail.tsx:592`](../../plugins/tasks/views/detail/rail.tsx)
(`grid-cols-[4.75rem_minmax(0,1fr)]`),
[`standalone-plugins/glance/components/shared.tsx:373`](../../standalone-plugins/glance/components/shared.tsx),
[`plugins/workflows/src/app.tsx:1402`](../../plugins/workflows/src/app.tsx).
In the app, `KeyValueGrid` in
[`plugin-ui.tsx:317`](../../apps/app/src/components/plugin/management/plugin-ui.tsx)
is a third version (`grid-cols-[8rem_1fr]`, monospaced values).

Proposed module: `@omnyo/shared-ui/detail-card`, moved as it is, with all five
exports.

```tsx
export function DetailCard(props: {
  children: ReactNode;
  className?: string;
  onScroll?: UIEventHandler<HTMLDListElement>;
  labelWidth?: string; // CSS length, sets --detail-label-width
  appearance?: "card" | "flat"; // default "card"
}): JSX.Element;
export function DetailRow(props: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
  labelClassName?: string;
  valueClassName?: string;
  align?: "start" | "center"; // default "center"
  orientation?: "horizontal" | "vertical"; // default "horizontal"
}): JSX.Element;
export function DetailRowIconLabel(props: { icon: IconName; children: ReactNode }): JSX.Element;
export const DETAIL_GRID_CLASS: string;
export const DETAIL_ROW_ICON_CLASS: string;
```

`SettingsDetailRow` is a key and value row too, but `text-sm` and
container-responsive. It stays in the settings module.

### The two copy buttons

The app has its own [`copy-button.tsx`](../../apps/app/src/components/ui/copy-button.tsx).
The shared [Copy button](components/copy-button.md) module
([`packages/shared-ui/src/components/ui/copy-button.tsx`](../../packages/shared-ui/src/components/ui/copy-button.tsx))
has the same file name and different exports.

| | App `copy-button` | Shared `copy-button` |
| --- | --- | --- |
| Exports | `CopyButton`, `CopyGlyph`, `CopyableInlineLabel` | `CopyActionButton`, `useCopyFeedback` |
| Importers | `CopyButton` 11, `CopyableInlineLabel` 1, `CopyGlyph` 0 (1 story) | `CopyActionButton` 1 (`TeamSettingsPage`), `useCopyFeedback` 1 (`plugins/account-pool`) |
| Looks like | A 20 px icon-only `<button>` (`size-5`), no fill, `text-muted-foreground` turning `text-foreground` on hover. `CopyGlyph` cross-fades a 12 px Copy icon into a Check. | A text `Button` reading "Copy", then "Copied". `variant` default `ghost`, `size` default `sm`. |
| Touch | Stays 20 px | Follows `Button`: `sm` is 32 px on a coarse pointer |
| Focus | No ring class, only `focus-visible:opacity-100` (so a caller's hover-reveal opacity lifts on focus); the global `:focus-visible` outline in `app.css` (2 px `--ring`, 1 px offset) shows | `Button`'s ring |
| Writes with | `useClipboardCopy` from `@/lib/clipboard`: desktop and native-shell clipboards, optional `imageUrl` | `onCopyText(text)` from the caller, which returns `true` when it wrote |
| Feedback | Check for 2000 ms. No success toast unless `successMessage` is set; an error toast "Failed to copy" by default. Clicks while copied do nothing. | "Copied" for 1500 ms, and a `role="status"` `sr-only` span that says "Copied" |
| Label | `label` → `aria-label`, default "Copy to clipboard" | `label` → `aria-label`, required |
| Props | `text` (required), `label`, `iconClassName`, `successMessage` (`null`), `errorMessage` (`"Failed to copy"`), `imageUrl`, `className`, and `<button>` attributes except `type`, `onClick` and `title`; forwards its ref | `text`, `label`, `onCopyText` (all required), `idleLabel` (`"Copy"`), `copiedLabel` (`"Copied"`), `variant` (`"ghost"`), `size` (`"sm"`), `className` |

`CopyGlyph` (`copied`, `className`, `iconClassName`) stacks a 12 px `Copy` and
`Check` in one grid cell and cross-fades them: the incoming icon scales from
90% to 100% over `--motion-duration-base` on `--motion-ease-snappy`, the
outgoing one fades over `--motion-duration-fast`. It is `aria-hidden`.

`CopyableInlineLabel` (`text`, `label`, `title`, `children`, `successMessage`,
`errorMessage`) is a text button that copies its own text: truncated,
`title` (default `text`) on the text, `label` as its `aria-label`, a
`text-subtle-foreground` copy glyph that shows on hover or focus (always on
devices without hover), and a compact right-click menu with one item, named
by `label`, that copies. `children` replaces the shown text.

The catalog page says: "A copy icon on its own in the app: use the app's
CopyButton. Plugins cannot import it, so build one with useCopyFeedback."
([`copy-button.stories.tsx:79`](../../apps/app/src/components/ui/copy-button.stories.tsx))
So the "Copying text | `CopyButton`" row of `DESIGN.md` means the app's
`CopyButton`. A plugin uses `CopyActionButton` for a text button, or
`useCopyFeedback` under its own trigger.

Hand-written copies, by what they draw:

| Site | What it is | Move to |
| --- | --- | --- |
| [`plugins/inline-vis/app.tsx:220`](../../plugins/inline-vis/app.tsx) | Icon `<button>` that calls `navigator.clipboard.writeText` and swaps `Copy` for `Check` | `CopyIconButton` (proposed) |
| [`plugins/docs/app.tsx:1219`](../../plugins/docs/app.tsx) | `DocumentAction`, a 20 px icon button with a tooltip, swapping `Copy` for `Check` | `CopyIconButton` (proposed) |
| [`standalone-plugins/glance/components/dev-servers.tsx:427`](../../standalone-plugins/glance/components/dev-servers.tsx) | 24 px icon button calling `experimental_copyToClipboard`, no copied state | `CopyIconButton` (proposed) |
| [`apps/app/src/components/tools/PluginDetail.tsx:145`](../../apps/app/src/components/tools/PluginDetail.tsx) | `ResourceActionButton` whose icon and tooltip swap | App `CopyButton`, or keep the resource action and use `CopyGlyph` |
| [`plugins/connect/app.tsx:441`](../../plugins/connect/app.tsx) | A ghost `sm` text `Button` reading "Copy" then "Copied" with its own 1500 ms timer: `CopyActionButton` rebuilt by hand | `CopyActionButton` now |
| [`plugins/monaco-editor/components/FileToolbar.tsx:189`](../../plugins/monaco-editor/components/FileToolbar.tsx) | The file path as a start-truncated text button that copies itself; "Copied" shows only in `title` | `CopyableInlineLabel` if it moves; see [Start truncation](#start-truncation) |
| [`apps/app/src/components/dialogs/ProviderCliInstallLogDialog.tsx:108`](../../apps/app/src/components/dialogs/ProviderCliInstallLogDialog.tsx), [`AddMachineDialog.tsx:667`](../../apps/app/src/components/dialogs/AddMachineDialog.tsx) | Text `Button`s with a `Copy`/`Check` icon and a "Copy"/"Copied" label | `CopyActionButton` (it has no icon today) |

Status: move `CopyGlyph` and an icon button into the shared module; keep
`CopyableInlineLabel` in the app (one caller). Proposed additions to
`@omnyo/shared-ui/copy-button`:

```tsx
export function CopyGlyph(props: {
  copied: boolean;
  className?: string;
  iconClassName?: string;
}): JSX.Element; // aria-hidden, as today

export const CopyIconButton: ForwardRefExoticComponent<
  Omit<ComponentPropsWithoutRef<"button">, "type" | "onClick" | "title"> & {
    text: string;
    label?: string; // default "Copy to clipboard"
    onCopyText: (text: string) => Promise<boolean> | boolean;
    iconClassName?: string;
  } & RefAttributes<HTMLButtonElement>
>; // uses useCopyFeedback and announces "Copied" like CopyActionButton
```

The app keeps `CopyButton` as a wrapper that passes `onCopyText` built on
`copyToClipboardWithToast`, so image copies and error toasts still work. A
plugin passes `(text) => experimental_copyToClipboard({ text })` from the
plugin SDK, which resolves to a boolean and never rejects. The two durations
have to become one first; see [Open questions](#open-questions).

### Error detail

[`apps/app/src/components/ui/error-detail.tsx`](../../apps/app/src/components/ui/error-detail.tsx)
exports `ErrorDetail`: the raw text of a failure, always visible, selectable
and copyable. Its comment says long output scrolls inside the block "instead
of being hidden behind a disclosure".

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `text` | `string` | required | The error text |
| `copyLabel` | `string` | `"Copy error"` | `aria-label` of the copy button |
| `className` | `string` | | Placement on the outer box |

It draws `rounded-md border border-border/70 bg-surface-recessed` around a
`<pre>`: `max-h-40` (160 px) with its own scroll, `font-mono text-2xs
leading-4 text-foreground/85`, `whitespace-pre-wrap`, `wrap-anywhere`,
`select-text`, padding 6 px vertical, 10 px left and 32 px right. The app
`CopyButton` (20 px, `rounded`, 4 px radius) sits 4 px in from the top right
with no success toast; a failed copy shows the "Failed to copy" toast. The box
carries `data-error-detail` and `group/error-detail`.

23 production files use it, in banners and settings rows: for example
`PluginAttentionBanner`, `UpdatesSettingsSection`, `GitDiffCardBody`,
`ThreadTimelineRows`, `ThreadDetailView`, `RootComposeView`.

Copies that hide the text behind a disclosure instead:
`plugins/automations` "Technical details" over a run's output
([`workflow-run-history.tsx:231`](../../plugins/automations/workflow-run-history.tsx)),
and in the app `AppErrorBoundary.tsx:62`, `MachinesSettingsSection.tsx:254`
and `UpdatePluginDialog.tsx:112`.

Proposed module: `@omnyo/shared-ui/error-detail`, after `CopyIconButton`
exists.

```tsx
export function ErrorDetail(props: {
  text: string;
  copyLabel?: string; // default "Copy error"
  onCopyText: (text: string) => Promise<boolean> | boolean;
  className?: string;
}): JSX.Element;
```

The app keeps a wrapper that supplies `onCopyText`. The move also drops the
two opacity modifiers. `text-foreground/85` becomes `text-foreground`, because
`DESIGN.md` does not use opacity modifiers on text (line 379).
`border-border/70` becomes `border-border-hairline`, the line inside a tinted
box ([Borders](migration/borders.md)).

### Overflow fade

[`apps/app/src/components/ui/overflow-fade.tsx`](../../apps/app/src/components/ui/overflow-fade.tsx)
exports `OverflowFade` and the type `OverflowFadeTone`. It draws an
`aria-hidden`, `pointer-events-none`, absolutely placed gradient at the edge of
a scroller, so content fades into the surface. The parent must be
`relative`. It imports only `cn`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `placement` | `"above" \| "below" \| "left" \| "right"` | required | Which edge |
| `tone` | `"background" \| "sidebar" \| "surface-raised"` | `"background"` | The surface it fades into: `--background`, `--sidebar` or `--surface-raised-solid` |
| `inset` | `boolean` | `false` | Vertical fades sit outside the box (`-top-*`, `-bottom-*`) unless `inset`, which puts them inside (`top-0`, `bottom-0`). Left and right fades are always inside. |
| `size` | `"default" \| "sm" \| "lg"` | `"default"` | 24 px, 8 px or 96 px deep |
| `className` | `string` | | Placement |

The solid end of the gradient always lies on the parent's edge. So a
non-inset `above` fade sits just above its parent and turns solid where it
meets it (`PageShellFooter` uses this over the content it covers), an inset
`above` fade is solid at the parent's top, `below` mirrors both, `left` is
solid at the left edge and `right` at the right edge.

It sets `data-overflow-fade={placement}`, `data-overflow-fade-tone={tone}` and
`data-overflow-fade-inset` when inset. 8 production files use it, among them
`PageShellFooter`, `AppSidebar`, `SecondaryPanelTabStrip`, `StickyUserMessage`
and `ToolsView`.

Hand-written fades (`pointer-events-none absolute … bg-gradient-to-*`): 11 in 8
files. Plugins: `plugins/docs/app.tsx:1322` (80 px, with a `via-background/95`
stop), `plugins/workflows/src/app.tsx:286` and `:293` (24 px),
`plugins/inline-vis/app.tsx:335` (64 px),
`plugins/automations/detail-view.tsx:252` (24 px),
`standalone-plugins/workspace-github/components/inspector.tsx:327` (64 px).
App: `TimelineDetailScroll.tsx:91` and `:98` (24 px), and three 32 px fades
into `popover/90` with a `via-popover/60` stop that no tone covers
(`ThreadTableOfContents.tsx:860` and `:866`, `PluginBrowseControls.tsx:598`).
The 64 and 80 px plugin fades fall between `size` steps; pick `lg` (96 px) or
`default` (24 px).

The pattern misses three fades drawn another way: `team-chat`'s
`COMPOSER_DOCK_FADE_CLASS` (a 12 px `before:` gradient above the docked
composer, [`depth.ts:16`](../../plugins/team-chat/app/depth.ts)), the app's
`PROMPT_STACK_ROW_ACTION_TAKEOVER_CLASS` (a 16 px `before:` gradient behind
row actions, [`prompt-banner-actions.tsx:28`](../../apps/app/src/components/promptbox/banner/prompt-banner-actions.tsx)),
and the 48 px fade behind the inline Show more toggle
([`conversation-message-overflow.tsx:221`](../../apps/app/src/components/thread/timeline/conversation-message-overflow.tsx)).
The last two fade under a control rather than at a scroll edge; leave them.

Proposed module: `@omnyo/shared-ui/overflow-fade`, moved as it is. Add a
`"popover"` tone before moving the popover fades.

### Start truncation

[`apps/app/src/components/ui/truncate-start.tsx`](../../apps/app/src/components/ui/truncate-start.tsx)
exports `TruncateStart`: a `<span dir="rtl">` with `block w-min max-w-full
truncate` that cuts a long string at its start, so the end of a path stays
visible. It wraps the text in U+200E left-to-right marks, so leading and
trailing punctuation keep their places. `children` must be a string; other
`HTMLAttributes` pass through and `className` merges, but `dir` is always
`rtl`.

Importers (6): `FilePathLink`, `GitDiffCardHeader`, `MentionMenu`,
`FilePreviewChrome`, `NewTabFileSearch`, `info-list`.

Plugin copies, both isolating the path in a `<bdi>` instead of marks:

- `plugins/environment-git-worktree`: `<span className="min-w-0 truncate
  text-left [direction:rtl]">` around `<bdi dir="ltr">`
  ([`app.tsx:514`](../../plugins/environment-git-worktree/app.tsx)).
- `plugins/monaco-editor`: the file path button sets
  `style={{ direction: "rtl", textAlign: "left" }}` around `<bdi>`
  ([`FileToolbar.tsx:196`](../../plugins/monaco-editor/components/FileToolbar.tsx)).

Proposed module: `@omnyo/shared-ui/truncate-start`, moved as it is.

```tsx
export function TruncateStart(
  props: Omit<HTMLAttributes<HTMLSpanElement>, "children"> & { children: string },
): JSX.Element;
```

### Split button

[`apps/app/src/components/ui/split-button.tsx`](../../apps/app/src/components/ui/split-button.tsx)
exports `SplitButton` and the type `SplitButtonAction`: a primary action and a
chevron that opens the other actions in a `DropdownMenu`. One caller,
`ThreadWorkspaceOpenButton` (the header's Open in pill).

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `primaryAction` | `SplitButtonAction` | required | The left half |
| `secondaryActions` | `SplitButtonAction[]` | required | Menu items. A new `groupLabel` starts a group with a `DropdownMenuLabel`, and a separator unless it is the first item. |
| `disabled` | `boolean` | `false` | Disables both halves |
| `className`, `groupClassName`, `primaryClassName`, `triggerClassName` | `string` | | Both halves, the wrapper, the left half, the chevron |
| `triggerLabel` | `string` | `"More actions"` | `aria-label` of the chevron |
| `primaryTooltip`, `triggerTooltip` | `string` | | Tooltips for each half |
| `mobileTitle` | `string` | | The menu's sheet title on phones |
| `defaultOpen`, `modal` | `boolean` | | Passed to `DropdownMenu` |

`SplitButtonAction` is `{ label; onSelect; content?; groupLabel?;
ariaKeyshortcuts?; command?: KeyboardCommandId }`. The primary half's
`aria-label` is `label` and it shows `content ?? label`; `ariaKeyshortcuts`
becomes its `aria-keyshortcuts`, and `command` adds the app's command-target
data attribute through `appCommandTarget`. In the menu, each item shows
`content ?? label` with `textValue={label}`; `ariaKeyshortcuts` and `command`
do nothing there, and `label` is the React key, so labels must be unique.

Each half is `buttonVariants({ variant: "outline", size: "sm" })` with
`COARSE_POINTER_TOOLBAR_ACTION_BUTTON_CLASS`: 28 px tall, 32 px on a coarse
pointer, 36 px on a coarse pointer under `md`; `text-xs font-medium`,
`bg-transparent`, `hover:bg-state-hover`, 6 px radius. The halves share a
border: the left loses its right radius and border and has 4 px right
padding, the chevron (12 px `ChevronDown`, 4 px side padding) its left ones.
Each half takes `z-10` while focused. An open menu
gives the chevron `bg-state-active text-foreground`. The menu opens at the end
with a 2 px offset. A `triggerTooltip` wraps the chevron in an `inline-flex`
`<span>` that is the tooltip's trigger.

Copies built from two buttons with `rounded-r-none` and `rounded-l-none`:

| File | Function | Look |
| --- | --- | --- |
| [`plugins/git/PullRequestCard.tsx:104`](../../plugins/git/PullRequestCard.tsx) | `PullRequestAction` | Outline, 24 px (`h-6`) |
| [`plugins/tasks/views/detail/threads.tsx:361`](../../plugins/tasks/views/detail/threads.tsx) | `DispatchControl` | Filled default, 28 px |
| [`packages/shared-ui/src/components/ui/resource/toolbar.tsx:959`](../../packages/shared-ui/src/components/ui/resource/toolbar.tsx) | `ResourceCreateButton` | Filled default, `size="sm"` |
| [`apps/app/src/components/promptbox/ComposerSendMenu.tsx:143`](../../apps/app/src/components/promptbox/ComposerSendMenu.tsx) | `ComposerSendMenu` | The send pill; its chevron grows in and out. Leave alone. |

Proposed module: `@omnyo/shared-ui/split-button`. The README says a primitive
has no `@omnyo/domain` types in its public API, and `command` is one, so drop
it and let the app pass the attribute.

```tsx
export interface SplitButtonAction {
  label: string;
  onSelect: () => void;
  content?: ReactNode;
  groupLabel?: string;
  ariaKeyshortcuts?: string;
}
export function SplitButton(props: {
  primaryAction: SplitButtonAction;
  secondaryActions: SplitButtonAction[];
  variant?: "outline" | "default"; // default "outline", as today
  primaryButtonProps?: Record<`data-${string}`, string>; // the app passes appCommandTarget(command)
  disabled?: boolean;
  className?: string;
  groupClassName?: string;
  primaryClassName?: string;
  triggerClassName?: string;
  triggerLabel?: string; // default "More actions"
  primaryTooltip?: string;
  triggerTooltip?: string;
  mobileTitle?: string;
  defaultOpen?: boolean;
  modal?: boolean;
}): JSX.Element;
```

`variant="default"` covers the two filled copies.

### Diff tally and size bar

[`apps/app/src/components/ui/diff-stats-tally.tsx`](../../apps/app/src/components/ui/diff-stats-tally.tsx)

| Export | Kind | Importers | Purpose |
| --- | --- | --- | --- |
| `DiffStatsTally` | component | 7 | `+N -N` (ASCII hyphen) in `text-diff-added` and `text-diff-removed`, one space apart, `whitespace-nowrap tabular-nums`; size and weight come from the parent. Counts use en-US grouping (`formatDiffCount` from `@omnyo/thread-view`). `hideZero` hides a side that is 0, and draws an empty span when both are. |
| `DiffSizeBar` | component | 1 | Five 6 px squares (`rounded-[1px]`, 1 px apart), `aria-hidden`. Filled squares: `min(5, max(1, ceil(log10(total + 1) × 2)))`, none when the total is 0. `round(insertions / total × filled)` of them are `bg-diff-added`, the rest of the filled ones `bg-diff-removed`, the unfilled ones `bg-muted`. |
| `getDiffSizeBarBlocks` | function | 0 (1 test) | The square counts |

Copies:

- `plugins/git` `DiffTally` ([`DiffTally.tsx:4`](../../plugins/git/DiffTally.tsx)):
  same tokens and en-US grouping, U+2212 minus instead of `-`, hides a side
  that is 0, renders nothing when both are 0, and a `title` ("Some files have
  no line counts") when counts are incomplete.
- `standalone-plugins/workspace-github` `DiffNumbers`
  ([`glyphs.tsx:117`](../../standalone-plugins/workspace-github/components/glyphs.tsx)):
  `text-success-foreground` and `text-destructive-text` instead of the diff
  tokens, U+2212, no grouping. `DiffBar` (line 93) is a proportional bar
  (`role="img"` with an `aria-label`, a 48 px track by default, its length
  growing with the square root of the total), not five squares.
- In the app, `GitDiffCardHeader.tsx:61` tallies bytes, not lines.

Proposed module: `@omnyo/shared-ui/diff-stats-tally` with all three exports.
Shared-ui does not depend on `@omnyo/thread-view`, so it needs its own
`Intl.NumberFormat("en-US")`.

```tsx
export function DiffStatsTally(props: {
  insertions: number;
  deletions: number;
  hideZero?: boolean; // default false
  className?: string;
}): JSX.Element;
export function DiffSizeBar(props: { insertions: number; deletions: number; className?: string }): JSX.Element;
export function getDiffSizeBarBlocks(input: { insertions: number; deletions: number }): { added: number; removed: number };
```

### Closeable tabs

> **Historical comparison.** The workspace now shows one chat or tool per pane. The right panel still uses `TabPill`. The two tab controls no longer need to merge.

Two app parts draw a tab with a close button, and put it on opposite sides.

| | `TabPill` | Tab in `PaneTabStrip` |
| --- | --- | --- |
| Where | [`tab-pill.tsx:59`](../../apps/app/src/components/ui/tab-pill.tsx) | [`PaneTabStrip.tsx:536`](https://github.com/alexburlis/omnyo/blob/3d25d26aace79be5def26056131cf9414537d64e/apps/app/src/views/thread-detail/PaneTabStrip.tsx) |
| Used by | `SecondaryPanelTabStrip`, `ThreadSecondaryPanel`, `MobilePanelTabPager`, `PaletteModeChip` | The pane header of a split with two or more tabs |
| Role | `<button aria-pressed>`; no tablist | `role="tablist"` with `role="tab"` and `aria-selected`; roving `tabIndex`; Left, Right, Home and End move between tabs |
| Height | 28 px; 36 px on a coarse pointer under `md` | 28 px |
| Radius | 6 px (`rounded-md`) | 8 px (`rounded-lg`) |
| Type | `text-xs`, `text-sm` on a coarse pointer under `md` | `text-[13px]`, which moves to `text-sm` ([Text sizes](migration/text-sizes.md)) |
| Selected | `bg-state-active` (`CONTEXT_SELECTION_SURFACE_CLASS`), `text-foreground` | `bg-state-selected font-medium` at natural width; `text-foreground`, or `text-muted-foreground` when the pane is not focused |
| Rest and hover | `text-muted-foreground`, `hover:bg-state-hover` | `text-muted-foreground`, `hover:bg-state-hover hover:text-foreground`; inactive tabs are 100–188 px wide |
| Leading visual | `leadingVisual`, 16 px box with a 14 px icon (20 px on a coarse pointer under `md`) | The chat's status glyph, or a 14 px icon for new chat, plugin detail and plugin panel |
| Status | none | A failed chat adds a 12 px `AlertCircle` in `text-destructive-text`; failed, needs-attention and running add sr-only "(Failed)", "(Needs attention)", "(Running)" |
| Close button | Leading. 20 px (24 px on a coarse pointer under `md`) over the leading visual, `aria-label={closeLabel}`, shown on hover or keyboard focus and always on devices without hover; there, an icon-only tab hides it until focused and a compact inactive tab drops it. After you click an icon-only tab, its close button stays hidden until the pointer leaves and comes back. `enlargeCloseTargetOnCoarsePointer` makes it at least 36 px. Optional tooltip. | Trailing. 20 px (28 px on a coarse pointer) with a 4 px larger hit area on every side, always shown on the active tab, on hover or focus within the others. `aria-label="Close <title>"`. |
| Middle click | Closes | Closes |
| Focus ring | Hand-written `ring-1 ring-ring` | `INSET_FOCUS_RING_CLASS` |
| Overflow | none | A `+N` chip (28 px, 36 px on a coarse pointer) opens a 240 px menu of hidden tabs (Up, Down, Home, End). The chip shows the most urgent hidden tab as an `AlertCircle` or a 6 px dot (`bg-attention`, `bg-timeline-accent`) and says it in its `aria-label`. |

`TabPill` props. Required: `label`, `title` (the label's `title`, not used
when `iconOnly`), `isActive` (also `aria-pressed`), `onSelect`, `closeAction`
(`{ onClose, closeLabel, tooltip? }` or `null`). Optional: `ariaLabel`,
`ariaKeyshortcuts`, `iconOnly` (`false`; the label goes `sr-only`), `compact`
(`false`; caps the pill at its parent's width, and an icon-only compact tab is
a 28 px square, 36 px on a coarse pointer under `md`), `leadingVisual`,
`secondaryLabel` (`null`; `text-muted-foreground` after the label),
`labelMaxWidthClass` (`"max-w-[180px]"`), `enlargeCloseTargetOnCoarsePointer`
(`false`).

`TabPill` imports only shared modules, but its leading visual hides with
`tab-pill-close-focus-visible:`, a custom variant declared in
[`theme.css:25`](../../apps/app/src/components/ui/theme.css). The generated
plugin theme (`packages/plugin-build/src/generated/plugin-theme.generated.ts`)
declares no custom variants, so a plugin build would drop that class.

No plugin builds a closeable tab. Status: move to
`@omnyo/shared-ui/tab-pill` once the close side is decided, give it a
`role="tab"` mode for strips with a tablist, and have `PaneTabStrip` draw its
tabs with it. The custom variant has to move into the shared CSS or become an
arbitrary `has-[…]` class first.

## Parts to keep in the app, in detail

### Page shell

[`page-shell.tsx`](../../apps/app/src/components/ui/page-shell.tsx) frames a
page's scrolling column and its sticky footer. It bleeds out of the route's
padding (`-m-4`, `-m-5` from `md`).

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `children` | `ReactNode` | required | The column |
| `footer` | `ReactNode` | | Drawn in `PageShellFooter`: `bg-background`, an `OverflowFade placement="above"`, `px-4 pb-4` (`px-3` and `pb-(--omnyo-compact-composer-pb,0.5rem)` under `md`), as wide as `maxWidthClassName`. `PageShellFooter` (`children`, `footerClassName`, `maxWidthClassName`) renders nothing without children. |
| `scrollBehavior` | `"static" \| "bottom-anchor"` | `"static"` | `"bottom-anchor"` renders `BottomAnchoredScrollBody` (chat). `"static"` renders a plain `overflow-y-auto` viewport with `@container/page`, `data-page-scroll-viewport` and `data-toolbar-scroll-edge`. |
| `maxWidthClassName` | `string` | `"max-w-[760px]"` | The column width |
| `scrollOverlay`, `takeover` | `ReactNode` | | Passed to `BottomAnchoredScrollBody`; ignored when `scrollBehavior="static"` |
| `animateFollowLatest`, `viewState` | `boolean`, `TimelineScrollViewState \| null` | | Passed to `BottomAnchoredScrollBody`; `viewState` saves and restores the reading position. Ignored when static. |
| `shellClassName`, `scrollAreaClassName`, `contentClassName`, `footerClassName` | `string` | | Per-layer classes |

The static column is `mx-auto px-4 pb-4 pt-2` (`px-3` under `md`) with
`--md-content-w: var(--omnyo-chat-max-width, 836px)`.
`THREAD_TIMELINE_SHELL_PROPS` is the chat preset: no bleed, `scroll-pt-4`,
`gap-2 pt-4`, the footer class `chat-prompt-box`, and 12 px gutters when the
`page` container is narrower than 34 rem.
`threadPageFrameClassName(isBoundedPane)` is the chat frame's class: a clipped
flex column that bleeds like the shell unless the pane is bounded.
Importers (8): `ThreadDetailView`, `ThreadDetailSecondaryContent`,
`PendingThreadChat`, `EmbeddedThreadChat`, `RootComposeView`,
`settings-view-split`, `MachineSettingsView` and `ProjectDetailSettingsView`.
Keep app-only: it is the app's page frame, built on the chat scroller.

### Route loading skeleton

[`route-loading-skeleton.tsx`](../../apps/app/src/components/ui/route-loading-skeleton.tsx)
holds a route's place while its code loads: `role="status"`, `aria-busy`,
`aria-label="Loading"`. When `isBoundedPane` or the viewport is compact it
draws a header row (`CHROME_ROW_CLASS` and `HEADER_SEAM_CLASS` from the app,
with a 16 × 160 px `Skeleton`), then `children`, then a 96 px `rounded-2xl`
composer `Skeleton`. Props: `isBoundedPane` (required), `children`,
`maxWidthClassName` (`max-w-[760px]`). Outside a bounded pane it bleeds out of
the route's padding like `PageShell`, and its header row is `px-3 pl-12`
instead of `px-4`.
`isRouteLoadingSkeletonMounted()` reports whether one is on screen; the
timeline reads it. Keep app-only: it imports app chrome classes.

### Scroll to latest

[`scroll-to-bottom-button.tsx`](../../apps/app/src/components/ui/scroll-to-bottom-button.tsx)
draws a centred pill 44 px above the bottom of the transcript: 28 px tall,
`rounded-full border border-border bg-background/95 backdrop-blur-sm
shadow-md`, `text-xs font-medium`, a 14 px `ArrowDown` and the word "Latest";
`aria-label="Jump to latest"`; `hover:bg-accent` and
`CONTROL_PRESS_FEEDBACK`. Props: `visible`, `active` (`false`; with
`visible` the icon gets `animate-shine-icon`), `onClick`. Hidden, it drops
6 px and fades out. It does not grow on a coarse pointer. One caller,
`ThreadTimelineScrollToBottomButton`, wires it to `useBottomAnchoredScroll`.
Keep app-only.

### Toasts

`appToast` in [`app-toast.tsx`](../../apps/app/src/components/ui/app-toast.tsx)
has `message`, `success`, `warning`, `error`, `loading`, `dismiss` and
`dismissTransient`. Each show method takes a title and `AppToastOptions`:
`description`, `action`, `cancel`, `undo`, `persistent`, `badge` (default:
every tone but `success`), `onCloseClick`, and the Sonner options
`className`, `classNames`, `dismissible`, `duration`, `id`, `invert`,
`onAutoClose`, `onDismiss`, `position`, `richColors`, `style`, `unstyled`.

| | Value |
| --- | --- |
| Return | Each show method returns the toast id (`id`, or `app-toast-<n>`) for `dismiss(id)`; `dismiss()` with no id clears all, `dismissTransient()` clears all but persistent ones |
| Duration | 4000 ms; `persistent` stays until dismissed; `loading` stays unless you pass `duration` |
| Surface | `AppToastContent`: 320 px wide (`--width`), at most `100vw − 32px`, `rounded-2xl`, `bg-(--material-raised)` with its backdrop filter, `shadow-(--material-shadow-float)`; padding 10 px top, bottom and right, 12 px left |
| Tone icon (16 px) | success `CircleCheck` `text-success-foreground`; warning `AlertTriangle` `text-warning-text`; error `AlertCircle` `text-destructive-text`; loading `Loading`, spinning, muted; message `Info`, muted |
| Text | Title `text-sm font-medium leading-5`; description `text-xs leading-5 text-muted-foreground`. Both clamp at four lines and offer "Show more", which opens the notification centre. |
| Actions | `Button size="xs"` in a wrapping row 6 px apart: `action` soft; Undo soft, or ghost beside an action; `cancel` ghost `text-muted-foreground`. `action` and `cancel` close the toast unless it is `persistent`, and `action` also keeps it open when its handler calls `preventDefault()`. Undo always closes it and removes the notification. |
| Dismiss | 20 px ghost icon button, 14 px X, `aria-label="Dismiss notification"`; absent when `dismissible: false`. On a `persistent` toast, or with `onCloseClick`, it also removes the persistent notification. |
| Record | Every tone but `loading` is recorded in the notification store; a `badge` entry counts toward the unseen-notifications count. Undo, and a persistent toast's `action` and `cancel`, are recorded as the entry's actions. |

[`AppToasterView`](../../apps/app/src/components/AppToasterView.tsx) places
toasts bottom right on desktop, 16 px from the edges, and top centre on a
compact viewport, 16 px below the chrome row; 6 px apart, 320 px `--width`, at
`APP_OVERLAY_LAYER.toast`, swipeable up, left or right. Each offset adds the
safe-area inset. `app-toast-runtime.ts` queues calls until that toaster
mounts. Keep app-only.

Plugins do not get `AppToastContent`. They call `toast` from `sonner`; the
host swaps in a recording `toast` ([`plugin-frontend.ts:316`](../../apps/app/src/lib/plugin-frontend.ts)),
so plugin toasts reach the notification centre but render as Sonner's own
toast, restyled in [`app.css:1853`](../../apps/app/src/app.css): 12 px radius
(`--radius-xl`), `--popover` fill, `--material-shadow-float`. See
[Open questions](#open-questions).

### Layers

[`app-overlay-layers.ts`](../../apps/app/src/components/ui/app-overlay-layers.ts)

| Key | z-index | Used by |
| --- | --- | --- |
| `secondaryPanel` | 0 | Compact secondary panel shelf |
| `sidebarTrigger` | 44 | Sidebar trigger, archive cleanup banner, companion morph |
| `secondaryPanelFullPage` | 45 | Compact shelf at full page |
| `compactSidebarTrigger` | 46 | Sidebar trigger on a compact viewport |
| `mobileSidebarBackdrop` | 47 | Phone drawer backdrop |
| `mobileSidebarPanel` | 48 | Phone drawer |
| `toast` | 49 | `AppToasterView` |
| `sharedPortaledOverlay` | 50 | The value of shared-ui's `z-50` overlays; `DesktopZoomIndicator` |

Shared-ui overlays use `z-50` and context menus `z-70`
([`theme.stories.tsx`](../../apps/app/src/components/ui/theme.stories.tsx)
lists the stack). 14 lines in 9 app files set a high z-index by hand instead:
`z-60` in `BlockingOverlay.tsx:174`, `z-90` and `z-95` in
`AppCommandShortcutOverlay.tsx`, `z-100` in `route-navigation-indicator.tsx`,
`z-[100]` in `split-resize-snap.ts` and `AppShellFrame.tsx`, and `z-50` in
`image-lightbox.tsx`, `iframe-drag-guard.tsx`, `omnyo-desktop.ts` and
`TimelineSelectionMenu.tsx`. Keep `APP_OVERLAY_LAYER` in the app; the
[Layers foundation](foundations/layers.md) owns the scale.

## Hand-written versions to replace

Each row is a family of hand-written copies of a part on this page. The
Family column links the [migration](migration/README.md) page that owns the
row. Counts are production sites on 17 December 2026, without tests and
stories.

| Family | Target | How to spot it | Sites | Examples |
| --- | --- | --- | --- | --- |
| [`copy-buttons`](migration/copy-buttons.md) | [Copy button](components/copy-button.md) (`CopyActionButton` now, `CopyIconButton` once added) | `\bcopied \? "(Check\|Copied)` in `.tsx`; an icon button calling `navigator.clipboard.writeText` or `experimental_copyToClipboard` | 8 in 8 files | `plugins/inline-vis/app.tsx:220`, `plugins/docs/app.tsx:1219`, `apps/app/src/components/dialogs/AddMachineDialog.tsx:667`, `standalone-plugins/glance/components/dev-servers.tsx:427` |
| [`settings-sections`](migration/settings-sections.md) | `SettingsSection`, `SettingsWithControl` (proposed `@omnyo/shared-ui/settings-section`) | `function SettingsSection\(` outside the app; `mt-0\.5 text-xs leading-snug text-subtle-foreground` | 9 in 5 files | `plugins/account-pool/app.tsx:497`, `plugins/storage-retention/app.tsx:2198`, `plugins/storage-retention/managed-panel.tsx:310` |
| [`key-value-rows`](migration/key-value-rows.md) | `DetailCard`, `DetailRow` (proposed `@omnyo/shared-ui/detail-card`) | `<dl\b` outside `detail-card.tsx`; most have `grid-cols-[<width>_1fr]` | 39 in 34 files | `standalone-plugins/state-machines/src/ui/inspector/fields.tsx:339`, `plugins/tasks/views/detail/rail.tsx:592`, `apps/app/src/components/plugin/management/plugin-ui.tsx:323` |
| [`app-parts-to-share`](migration/app-parts-to-share.md) (split button) | `SplitButton` (proposed `@omnyo/shared-ui/split-button`) | `rounded-r-none` on a `Button` beside a `DropdownMenuTrigger` whose `Button` has `rounded-l-none` | 4 | `plugins/git/PullRequestCard.tsx:104`, `plugins/tasks/views/detail/threads.tsx:361`, `packages/shared-ui/src/components/ui/resource/toolbar.tsx:959` |
| [`app-parts-to-share`](migration/app-parts-to-share.md) (diff tally) | `DiffStatsTally`, `DiffSizeBar` (proposed `@omnyo/shared-ui/diff-stats-tally`) | `<span className="text-(diff-added\|success-foreground)">` followed by `+` (finds the first two; `DiffBar` and the byte tally need a look) | 4 | `plugins/git/DiffTally.tsx:19`, `standalone-plugins/workspace-github/components/glyphs.tsx:120`, `standalone-plugins/workspace-github/components/glyphs.tsx:93` |
| [`app-parts-to-share`](migration/app-parts-to-share.md) (start truncation) | `TruncateStart` (proposed `@omnyo/shared-ui/truncate-start`) | `\[direction:rtl\]\|dir="rtl"\|direction: "rtl"` outside `truncate-start.tsx` | 2 | `plugins/environment-git-worktree/app.tsx:514`, `plugins/monaco-editor/components/FileToolbar.tsx:196` |
| [`app-parts-to-share`](migration/app-parts-to-share.md) (overflow fade) | `OverflowFade` (proposed `@omnyo/shared-ui/overflow-fade`) | `pointer-events-none absolute[^"]*bg-gradient-to-[tblr]` | 11 in 8 files | `plugins/workflows/src/app.tsx:286`, `plugins/inline-vis/app.tsx:335`, `apps/app/src/components/thread/timeline/TimelineDetailScroll.tsx:91` |
| [`app-parts-to-share`](migration/app-parts-to-share.md) (error detail) | `ErrorDetail` (proposed `@omnyo/shared-ui/error-detail`) | "Error details" or "Technical details" on a `<details>` or `Collapsible` that holds raw error text | 4 | `plugins/automations/workflow-run-history.tsx:231`, `apps/app/src/components/AppErrorBoundary.tsx:62`, `apps/app/src/components/settings/MachinesSettingsSection.tsx:254`, `apps/app/src/components/plugin/management/UpdatePluginDialog.tsx:112` |
| [`closeable-tabs`](migration/closeable-tabs.md) | `TabPill` (proposed `@omnyo/shared-ui/tab-pill`) | `group/pane-tab` | 1 | `apps/app/src/views/thread-detail/PaneTabStrip.tsx:536` |
| [`section-headers`](migration/section-headers.md) | `CollapsibleSection` ([Section](components/section-header.md)) | App-local disclosure sections | 2 | `apps/app/src/components/secondary-panel/info/info-list.tsx:169`, `apps/app/src/components/plugin/management/plugin-ui.tsx:275` |
| [`count-badges`](migration/count-badges.md) | `SECTION_COUNT_CLASS` ([Section](components/section-header.md)) | `InfoCountPill` | 1 | `apps/app/src/components/secondary-panel/info/info-list.tsx:65` |
| [`label-chips`](migration/label-chips.md) | `Badge` ([Badge](components/badge.md)) | `SettingsBadge` | 1 definition, 7 importers | `apps/app/src/components/ui/settings-section.tsx:125` |
| [`keycaps`](migration/keycaps.md) | `Kbd` ([Keyboard hint](components/kbd.md)) | `AppCommandShortcutPill` (a `<kbd>` with `bg-state-hover px-1.5 py-1 opacity-60`, not hidden on phones) | 1 definition, 17 importers through it and `AppCommandShortcutHint` | `apps/app/src/components/commands/AppCommandShortcutHint.tsx:21` |
| [`empty-loading-states`](migration/empty-loading-states.md) | `EmptyState` ([Empty state](components/empty-state.md)) | `PickerEmptyState` (centred, stacked, with a hint) | 1 definition, 6 importers | `apps/app/src/components/pickers/PickerEmptyState.tsx:15` |
| [`icon-buttons`](migration/icon-buttons.md) | `Button size="icon-xs"` ([Button](components/button.md)) | 20 px raw icon buttons with no coarse-pointer size | 2 | `apps/app/src/components/ui/open-in-editor-button.tsx:13`; `apps/app/src/components/ui/copy-button.tsx:68`, which moves with `copy-buttons` |
| [`layers`](migration/layers.md) | `APP_OVERLAY_LAYER`, [Layers](foundations/layers.md) | `\bz-(50\|60\|90\|95\|100)\b\|z-\[(?:[5-9]\d\|100)\]` in `apps/app/src` | 14 in 9 files | `apps/app/src/components/layout/BlockingOverlay.tsx:174`, `apps/app/src/components/commands/AppCommandShortcutOverlay.tsx:571`, `apps/app/src/lib/split-resize-snap.ts:86` |
| [`app-parts-to-share`](migration/app-parts-to-share.md) (image lightbox) | `ImageLightbox` through the SDK's `experimental_ImagePreview` | A plugin's own full-window image viewer | 3 | `plugins/tasks/views/detail/attachments.tsx:94`, `plugins/team-chat/app/LightboxImage.tsx:5`, `plugins/browser-automation/app.tsx:414` |

## Open questions

- **Copy feedback lasts 2000 ms in the app and 1500 ms in shared-ui**
  (`apps/app/src/lib/clipboard.ts:271`, `useCopyFeedback` in shared
  `copy-button.tsx:7`), and the app's `CopyButton` announces nothing, where
  the shared one has a `role="status"` span. **Until decided:** a site that
  moves to the shared module takes its 1500 ms and its status line, as
  [Copy buttons](migration/copy-buttons.md) says; leave `useClipboardCopy` and
  the app's `CopyButton` at 2000 ms until `CopyIconButton` replaces them.
- **Plugin toasts and app toasts look different.** App toasts are 16 px
  (`rounded-2xl`) on `--material-raised`, with tone icons and Undo
  (`app-toast.tsx:281`); plugin toasts are Sonner's own toast at 12 px
  (`--radius-xl`) on `--popover` (`app.css:1853`). **Until decided:** plugins
  keep calling `toast` from `sonner` and the app keeps `appToast`; restyle
  neither.
- **Owner:** Where does a tab's close button go? `TabPill` puts it before the
  label, over the leading visual (`tab-pill.tsx:209`); the pane tab puts it
  after (`PaneTabStrip.tsx:575`). **Until decided:** do not build the shared
  tab; leave `TabPill` and the pane tab as they are, as
  [Closeable tabs](migration/closeable-tabs.md) says.
- **`SplitResizeDivider` reports a fixed value**: `aria-valuenow` is always 50
  and `aria-valuemin`/`aria-valuemax` 15 and 85, whatever the split is
  (`SplitResizeDivider.tsx:273–275`). **Until decided:** leave the divider as
  it is; a new resizable separator reports its real value, as the sidebar's
  does (`SidebarChrome.tsx:149–151`).
- **`SettingsBadge` → `Badge` changes the look**: `SettingsBadge` is a 4 px
  radius `text-2xs` tag on `bg-muted/40` (`settings-section.tsx:125`), `Badge`
  is `rounded-full` `text-xs` (`badge.tsx:7`), and `DESIGN.md` line 359 still
  gives inline badges 4 px. **Until decided:** use
  `<Badge variant="outline" size="sm">`, as
  [Label chips](migration/label-chips.md) says, since `DESIGN.md` line 305
  makes `Badge` the short word next to a name.
- **Several `components/ui` files fail the README's primitive test** (no
  queries, atoms, routing or `@omnyo/domain` types): `app-route-anchor`
  (`app-route-anchor.tsx:15–16`), `managed-preview-link`,
  `GlobalLinkContextMenuHost`, `web-link-context-menu-items`, `app-toast`,
  `page-updating-indicator`, `disclosure`, `height-transition` and the
  Markdown group read app state, and `split-button`'s `command` is a
  `KeyboardCommandId` (`split-button.tsx:2`). Nothing enforces the rule.
  **Until decided:** leave these files where they are; a part that moves to
  shared-ui drops its app wiring first, as the split button proposal above
  drops `command`.
- **Owner:** The SDK image preview cannot replace the plugin lightboxes as it
  stands: `experimental_ImagePreview` takes one same-origin `blob:` image and
  has no previous and next (`packages/plugin-sdk/src/app-contract.ts:4350`,
  `PluginImagePreview.tsx:16–20`), while `tasks` and `team-chat` show uploads
  by URL. Widening it changes the public SDK. **Until decided:** keep the three
  plugin lightboxes as they are, as
  [App parts to share](migration/app-parts-to-share.md) says.
- **Which minus sign does a diff tally use?** `DiffStatsTally` draws an ASCII
  `-` (`diff-stats-tally.tsx:27`); `plugins/git/DiffTally.tsx:26` and
  `workspace-github` `glyphs.tsx:121` draw U+2212 `−`. **Until decided:** use
  `DiffStatsTally` as it is and change the tests that expect `−`
  (`plugins/git/app.test.tsx:115`, `:121`).
