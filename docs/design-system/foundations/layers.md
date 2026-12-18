# Layers

Layers decide what draws on top: the page, the app's compact chrome, toasts,
shared overlays, context menus and the few surfaces above them. Shared
overlays sit at `z-50`. The app names its own layers in `APP_OVERLAY_LAYER`.
Everything else uses a small z-index inside a container that starts its own
stacking context, so it cannot rise above app chrome. Shadows that make a
surface look raised are on [Elevation](elevation.md).

| | |
| --- | --- |
| Source | [`app-overlay-layers.ts`](../../../apps/app/src/components/ui/app-overlay-layers.ts) (app only); `z-50` in the shared overlays; the sidebar sticky stack in [`theme.css`](../../../apps/app/src/components/ui/theme.css) |
| Catalog | Foundations → Elevation, "Stacking order" (`foundations--elevation`), data `LAYERS` in [`theme.stories.tsx`](../../../apps/app/src/components/ui/theme.stories.tsx) |
| Tests | [`CompactSecondaryPanelShelf.test.tsx`](../../../apps/app/src/components/secondary-panel/CompactSecondaryPanelShelf.test.tsx) (lines 112 to 118 assert the order of the shelf, trigger and backdrop layers); [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts) (sticky tiers) |

## `APP_OVERLAY_LAYER`

`apps/app/src/components/ui/app-overlay-layers.ts` exports one object. It is
not in shared-ui, so plugins cannot import it. Each value is set as an inline
`zIndex`.

| Token | Tailwind utility | Light value | Dark value | Use for |
| --- | --- | --- | --- | --- |
| `APP_OVERLAY_LAYER.sharedPortaledOverlay` | `z-50` (the shared overlays write the class) | 50 | same | The overlay layer: dialogs, sheets, drawers, popovers, dropdown menus, selects, tooltips, hover cards, the command palette. `DesktopZoomIndicator.tsx:63` sets it inline. |
| `APP_OVERLAY_LAYER.toast` | none | 49 | same | Toasts (`AppToasterView.tsx:26`). Below overlays, so an open dialog covers a toast. |
| `APP_OVERLAY_LAYER.mobileSidebarPanel` | none | 48 | same | The sidebar drawer on a phone (`sidebar.tsx:2426`). |
| `APP_OVERLAY_LAYER.mobileSidebarBackdrop` | none | 47 | same | Its backdrop (`sidebar.tsx:2383`, `:2400`). |
| `APP_OVERLAY_LAYER.compactSidebarTrigger` | none | 46 | same | The sidebar button on compact layouts (`AppLayout.tsx:416`). |
| `APP_OVERLAY_LAYER.secondaryPanelFullPage` | none | 45 | same | The side panel shelf when it covers the page (`CompactSecondaryPanelShelf.tsx:184`). |
| `APP_OVERLAY_LAYER.sidebarTrigger` | none | 44 | same | The sidebar button over the page (`AppLayout.tsx:378`, `:417`), the archive storage banner host (`ArchiveStorageCleanupBannerHost.tsx:257`), the thread companion morph (`thread-companion/morph.ts:69`). |
| `APP_OVERLAY_LAYER.secondaryPanel` | none | 0 | same | The side panel shelf at rest (`CompactSecondaryPanelShelf.tsx:185`). |

## The whole order

Highest first. The catalog's "Stacking order" lists the rows marked "catalog";
the others are in the code but not in the catalog.

| z-index | What | Where | In the catalog |
| --- | --- | --- | --- |
| 100 | Skip to main content, while it has focus | `AppShellFrame.tsx:35` (`focus:z-[100]`) | yes |
| 100 | Split resize guides | `split-resize-snap.ts:86`, `:87` (`z-[100]`) | yes |
| 100 | Page loading bar | `route-navigation-indicator.tsx:84` (`z-100`) | no |
| 100 | Split drag ghost | `split-drag/splitDragSession.ts:321` (inline `"100"`) | no |
| 95 | Shortcut editor | `AppCommandShortcutOverlay.tsx:983` (`z-95`) | yes |
| 90 | Shortcut badges and sheet | `AppCommandShortcutOverlay.tsx:571`, `:665`, `:682` (`z-90`) | yes |
| 90 | Split drag drop label | `split-drag/splitDragSession.ts:368` (inline `"90"`) | no |
| 70 | Context menus, so one opened inside a dialog shows above it | `packages/shared-ui/src/components/ui/context-menu.tsx:118` (`z-[70]`) | yes |
| 60 | Blocking overlay (a modal scrim the app raises itself) | `BlockingOverlay.tsx:174` (`z-60`) | no |
| 50 | Shared overlays (`APP_OVERLAY_LAYER.sharedPortaledOverlay`) | `z-50` in `alert-dialog`, `dialog`, `drawer`, `dropdown-menu`, `hover-card`, `inline-rename-editor`, `menubar`, `popover`, `responsive-overlay`, `select`, `sheet`, `tooltip` | yes |
| 49 | Toasts | `APP_OVERLAY_LAYER.toast` | yes |
| 48, 47 | Phone sidebar and its backdrop | `APP_OVERLAY_LAYER` | yes |
| 44 to 46 | Compact chrome: sidebar buttons, the shelf when it covers the page | `APP_OVERLAY_LAYER` | yes |
| 40 | Pinned panel toggle on Root compose; panel and scroll-body overlays | `RootComposeView.tsx:1171` (`fixed z-40`), `SecondaryPanelLayout.tsx:449`, `bottom-anchored-scroll-body.tsx:1356` | no |
| 25 | Panel resize handles | `SplitResizeDivider.tsx:278`, `PANEL_RESIZE_HANDLE_LAYER_CLASS` in `panelTransitionTokens.ts:57` (`z-[25]`) | no |
| 21 | A split pane while it is bounded or being dragged | `SplitThreadArea.tsx:2204`, `ThreadDetailHeader.tsx:405` (`z-[21]`) | no |
| 0 | The page | `APP_OVERLAY_LAYER.secondaryPanel` | yes |

`z-10`, `z-20` and `z-30` (116 uses) and `-z-10` lift or sink a part inside
its own component: a sticky header over its list, a badge over an avatar, a
fill behind a segment.

### Sidebar sticky stack

These z-indexes compete only inside the sidebar's scroll container; they are
not on the app ladder. Sizes are on [Size and shape](size-and-shape.md#sidebar-sticky-stack).
Since 8 Dec 2026 nothing renders the stack's attributes.

| Variable or rule | Value | Effect |
| --- | --- | --- |
| `--omnyo-sidebar-sticky-tier-z-index` | label tier `60`; project tier `50`; parent tier `calc(var(--omnyo-sidebar-sticky-parent-base-z) - var(--omnyo-sidebar-sticky-parent-level, 0))` | `z-index` of each pinned tier. Shallower parents win the overlap. |
| `--omnyo-sidebar-sticky-parent-base-z` | `40` | Base of the parent tiers. |
| `[data-sidebar-sticky-stack]::before` | `z-index: 55` | Caps the strip of top padding above every tier but the label. |
| `[data-sidebar-sticky-tier]` | `isolation: isolate`; its `::before` and `::after` shields are `z-index: -1` | Each tier is its own stacking context. The shields paint `--omnyo-sidebar-shield` above and below the tier. |

### Other local layers

| Where | Value | Note |
| --- | --- | --- |
| `SIDEBAR_SECTION_DROP_TARGET_CLASS` and `_UNCHANGED_CLASS` (`sidebar-row-classes.ts:86`) | `z-[70]` | A drop highlight over rows. Same number as context menus, but both exports have 0 users, so nothing renders at that layer. Do not copy `z-[70]` for a local highlight; use `z-10` inside an `isolate` container. |
| `useSidebarSortable` (`sortable-motion.ts`) | `zIndex: 100` with `position: relative` | The dragged row over its siblings. |
| `MACOS_WINDOW_NO_DRAG_CLASS` (`apps/app/src/lib/omnyo-desktop.ts:25`) | `relative z-50` | A control inside a macOS window-drag region. |
| `isolate` | 12 class uses (7 app, 3 plugins, 2 shared-ui: `segmented-control.tsx`, `nav-strip.tsx`) and 2 CSS rules (`isolation: isolate` in `theme.css` for the sticky tier and `standalone-plugins/chat-topics/app.css:1297`) | Starts a stacking context so the z-indexes inside stay inside. |

## Portaled overlays

Every shared overlay (context menu, select, sheet, dropdown menu, menubar,
alert dialog, responsive overlay, dialog, popover, tooltip, drawer) spreads
`usePortalScopeProps()` from `@omnyo/shared-ui/lib/portal-scope` on its
portaled content. That adds `data-omnyo-portaled-overlay`, which:

- turns off window dragging under the overlay (`theme.css`:
  `[data-omnyo-portaled-overlay] { app-region: no-drag; }`), so a menu that
  crosses split chrome keeps its hit target;
- tells `useIsBrowserViewOccluded.ts` that something covers the native browser
  view;
- lets `app-route-anchor.tsx` and `FollowUpPromptBox.tsx` recognise a click
  inside an overlay.

It also tags plugin-owned portals (`data-omnyo-plugin-root`,
`data-omnyo-plugin`, retention scope) so plugin overlays hide with their
plugin. The app has its own `usePortalScopeProps()` in
`apps/app/src/lib/portal-scope.ts` that reads `PluginContext`. A custom
portaled surface needs the same attribute.
`CompactSecondaryPanelShelf.tsx:176` is one: it portals its own dialog and
sets `data-omnyo-portaled-overlay=""` by hand.

Toasts: `theme.css` gives `[data-sonner-toaster]::before` a no-drag strip
`calc(var(--front-toast-height, 0px) + 16px)` tall and 8 px wider on each
side. Sonner sets `--front-toast-height`.

## Coarse pointer, forced colours and palettes

- **Coarse pointer and phones.** The ladder is the same. On compact layouts
  the sidebar trigger moves from 44 to 46 and the phone sidebar uses 47 and
  48.
- **Forced colours.** No z-index changes. `theme.css` outlines
  `[data-radix-popper-content-wrapper] > *` with `1px solid CanvasText`, so a
  floating surface keeps an edge when its shadow is removed.
- **Palettes.** No layer token is themeable.

## Raw value → token

Counted with `rg` over `apps/app/src`, `plugins` and `standalone-plugins`,
tests and stories excluded, on 17 Dec 2026. "a / p / s" is app / plugins /
standalone plugins. There is no shared layer token yet; see
[Open questions](#open-questions). Migration family:
[layers](../migration/layers.md).

| Raw value | Count (a / p / s) | Replace with | Examples |
| --- | --- | --- | --- |
| `z-50` on a hand-built overlay or scrim | 15 (5 / 7 / 2, +1 in JSON) | The shared component that owns the surface (`Dialog`, `Popover`, `DropdownMenu`, `ResponsiveOverlay`); it brings `z-50`, focus handling and `data-omnyo-portaled-overlay`. Where none fits: keep `z-50`, ask for a shared token. | `image-lightbox.tsx:244`, `:288`, `TimelineSelectionMenu.tsx:24`, `iframe-drag-guard.tsx:21`, `plugins/tasks/editor/tasks-editor.tsx:646`, `plugins/tasks/views/detail/attachments.tsx:141`, `plugins/voice-mode/app.tsx:202`, `standalone-plugins/glance/components/companion.tsx:409`, `standalone-plugins/workspace-github/components/workbench.tsx:506` |
| Inline `zIndex: 44` to `50` in the app | | `APP_OVERLAY_LAYER.*` | already done; keep it that way |
| `z-[100]`, `z-100`, inline `"100"` | 5 | No token yet. Propose `APP_OVERLAY_LAYER.top` (100) for the skip link, resize guides, loading bar and drag ghost. | `AppShellFrame.tsx:35`, `split-resize-snap.ts:86`, `:87`, `route-navigation-indicator.tsx:84`, `splitDragSession.ts:321` |
| `z-95`, `z-90`, inline `"90"` | 5 | No token yet. Propose `APP_OVERLAY_LAYER.shortcutEditor` (95) and `shortcutOverlay` (90). | `AppCommandShortcutOverlay.tsx:571`, `:665`, `:682`, `:983`, `splitDragSession.ts:368` |
| `z-[70]` | 2 in shared-ui | No token yet. Propose `contextMenu` (70). | `context-menu.tsx:118`, `sidebar-row-classes.ts:86` |
| `z-60` | 1 | No token: ask where the blocking overlay belongs | `BlockingOverlay.tsx:174` |
| `z-40`, inline `40` | 3 + 2 | Keep inside its container, or ask | `RootComposeView.tsx:1171`, `SecondaryPanelLayout.tsx:449`, `bottom-anchored-scroll-body.tsx:1356`, `plugins/monaco-editor/lib/monaco-loader.ts:96`, `plugins/tasks/editor/tasks-editor.tsx:611` |
| `z-[25]`, `z-[21]` | 4 | Keep (split chrome); `PANEL_RESIZE_HANDLE_LAYER_CLASS` for the handle | `SplitResizeDivider.tsx:278`, `SplitThreadArea.tsx:2204`, `ThreadDetailHeader.tsx:405` |
| `z-10` 73 (54 / 17 / 2), `z-20` 31, `z-30` 12, `-z-10` 2 | 118 | Keep, inside an `isolate` container | `AppPageHeader.tsx:164`, `ModelPickerMatrix.tsx:534`, `GitDiffCardHeader.tsx:321` |
| `z-[1]` 4, `z-[2]` 2, `z-[4]` 2, `z-[5]` 2, `z-[6]` 1 | 11 | `z-1` … `z-6` (Tailwind 4 takes any integer), inside an `isolate` container | `plugins/tasks/views/activity/provider-logo.tsx:8`, `standalone-plugins/chat-groups/app.tsx:881`, `standalone-plugins/canvas/components/project-section.tsx:322` |
| `z-[60]` in plugin docs wireframes | 3 | Keep (an illustration of the app's layers) | `plugins/plugin-api-docs/src/wireframes.tsx:1951`, `:2001`, `:2052` |
| CSS `z-index: 2147483646` | 1 | Keep. The element picker (`.self-improvement-picker`, `position: fixed; inset: 0`) must cover every app layer. | `standalone-plugins/self-improvement/app.css:14` |
| CSS `z-index: 1000` | 2 | A value from 1 to 30 under `isolation: isolate` on the plugin's container (plugin roots do not isolate, see Rules); a toast uses `toast` from `sonner`, which the host shims to its toaster (`plugin-sdk/src/app.ts:42–43`) | `standalone-plugins/canvas/app.css:578`, `:614` |
| CSS `z-index: 100` and `110` | 5 | Same | `standalone-plugins/project-actions/app.css:100`, `:177`, `:373`, `standalone-plugins/canvas/project.css:29`, `plugins/storage-retention/src/worktrees/style.css:768` |
| CSS `z-index: 50` to `61` | 5 | Same | `standalone-plugins/chat-topics/app.css:936`, `:2162`, `standalone-plugins/skill-discovery/app.css:1498`, `standalone-plugins/canvas/app.css:160` (51), `standalone-plugins/sentry/src/ui/style.css:617` (61) |
| CSS `z-index: 20` | 1 | Keep, inside the plugin's own stacking context | `standalone-plugins/state-machines/src/styles/graph.css:784` |
| CSS `z-index: 1` to `8` | 31 | Keep, inside the plugin's own stacking context | standalone plugin stylesheets |
| CSS `z-index: -1` | 1 | Keep, inside an `isolation: isolate` parent | `standalone-plugins/chat-topics/app.css:1661` |
| Inline `zIndex` in `plugins/theme-preview` | 5 | Keep (a mock of the app) | `plugins/theme-preview/mock-frame.tsx:721`, `:1401` |

## Rules

- Use a shared overlay component for anything that floats over the app. It
  brings the overlay layer, the portal attribute, focus trapping and motion.
- In the app, a surface that must sit between the page and the overlays uses
  `APP_OVERLAY_LAYER`. Do not write `z-44` to `z-50` by hand.
- Context menus are 70 so they show above a dialog. Do not raise another
  overlay above 50 to fix an ordering bug; open it from the right parent.
- Inside a component, use `z-10` to `z-30` (or `-z-10`) and give the container
  `isolate`, so the value cannot compete with app chrome.
- Plugins stay inside their own stacking context. A plugin's floating UI uses
  the shared overlays, which portal to the app's overlay layer. The host does
  not isolate a plugin: its root is `display: contents`
  (`PluginSlotMount.tsx:349`, `className="contents"`), so any `z-index` a
  plugin writes competes with the app's ladder. That is why
  `self-improvement/app.css:14` (`2147483646`, the element picker that must
  cover the whole app) and Canvas's `1000` (`canvas/app.css:578`, a fixed
  toast) rise above dialogs. Put `isolation: isolate` on the plugin's own
  container before using any `z-index` inside it.
- A custom portaled surface spreads `usePortalScopeProps()`.

## Guards

No test checks z-index values outside the app's own layers.
`CompactSecondaryPanelShelf.test.tsx` checks that the shelf, compact sidebar
trigger and phone backdrop keep their order. `theme.test.ts` checks the
sidebar sticky tier z-indexes.

## Open questions

- **The layer ladder lives in the app.** `APP_OVERLAY_LAYER`
  (`app-overlay-layers.ts`) is app-only, shared-ui writes `z-50` and `z-[70]`
  as literals (`context-menu.tsx:118`), and plugins cannot import the layers.
  **Until decided:** app code uses `APP_OVERLAY_LAYER`; shared-ui and plugin
  code use a shared overlay component, and where none fits, write `z-50` and
  nothing higher.
- **The sidebar sticky stack has no producer.** Nothing has rendered
  `data-sidebar-sticky-stack` or `data-sidebar-sticky-tier` since 8 Dec 2026,
  yet `theme.css` keeps the tier z-indexes (40 to 60), `theme.test.ts:179–203`
  guards them, and `ask-user-question/src/sidebar/callback-links-dom.ts:42`
  still queries the tier attribute.
  **Until decided:** leave the CSS and its test, and do not render or query
  these attributes in new code.
