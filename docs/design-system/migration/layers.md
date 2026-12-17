# Layers

Hand-written z-indexes that place a surface on the app's stacking ladder (`z-60`, `z-90`, `z-95`, `z-[100]`, `z-index: 1000` in a plugin) move onto named layers, and plugin layers move back inside the plugin. Target: [`APP_OVERLAY_LAYER`](../foundations/layers.md#app_overlay_layer) plus the `--layer-*` tokens in [Build first](layers.md#build-first).

The app names the layers from the page (0) to the shared overlays (50) in [`app-overlay-layers.ts`](../../../apps/app/src/components/ui/app-overlay-layers.ts). Everything above 50 (the blocking overlay, context menus, the shortcut overlay and editor, the skip link, resize guides, the loading bar, the split drag ghost) is a number written in place. Plugins cannot import `APP_OVERLAY_LAYER` at all. The whole order is on [Layers](../foundations/layers.md#the-whole-order).

The rules on [Layers](../foundations/layers.md#rules) decide most sites:

- Anything that floats over the app is a shared overlay (`Dialog`, `Popover`, `DropdownMenu`, `Tooltip`, `ResponsiveOverlay`). It brings `z-50`, focus handling and `data-omnyo-portaled-overlay`.
- Inside a component, use `z-10` to `z-30` on a container with `isolate`.
- Plugins stay inside their own stacking context.

## Spot it

| Variant | What it looks like | Sites |
| --- | --- | --- |
| A. App surface above the overlay layer | `z-60`, `z-90`, `z-95`, `z-100`, `z-[100]`, `focus:z-[100]`, inline `zIndex: "90"` / `"100"` | `apps/app/src/components/layout/BlockingOverlay.tsx:174`; `apps/app/src/components/commands/AppCommandShortcutOverlay.tsx` 571, 665, 682, 983; `apps/app/src/components/layout/AppShellFrame.tsx:35`; `apps/app/src/lib/split-resize-snap.ts` 86, 87; `apps/app/src/components/ui/route-navigation-indicator.tsx:84`; `apps/app/src/lib/split-drag/splitDragSession.ts` 321, 368 |
| B. App surface on the overlay layer by hand | `fixed inset-0 z-50` on something that is not a shared overlay, or `z-index: 50` in app CSS | `apps/app/src/components/ui/image-lightbox.tsx` 244, 288; `apps/app/src/lib/iframe-drag-guard.tsx:21`; `apps/app/src/components/onboarding/onboarding-intro.css:7` (`.omnyo-intro`, listed by hand) |
| C. App surface just under compact chrome | `fixed z-40` | `apps/app/src/views/RootComposeView.tsx:1171` (the pinned right-panel toggle) |
| D. Plugin surface on the app ladder | `fixed … z-50` in a plugin; CSS `z-index` from 41 to 2147483646; a `fixed` plugin surface over the whole window at any number | `plugins/tasks/views/board/index.tsx:1071` (drag ghost); `plugins/voice-mode/app.tsx:202` (the floating Voice Mode status bar, `fixed bottom-6 … z-50` on `bg-popover`) and `plugins/push-notifications/chat-notices.tsx:218` (the chat notification stack, `fixed z-30`), both listed by hand; `standalone-plugins/canvas/app.css` 160 (51), 578, 614 (1000); `standalone-plugins/canvas/project.css:29` (100); `standalone-plugins/project-actions/app.css` 100, 373 (100), 177 (110); `plugins/storage-retention/src/worktrees/style.css:768` (100); `plugins/ask-user-question/src/sidebar/callback-links-dom.ts` 169, 211 (41); `standalone-plugins/self-improvement/app.css:14` (2147483646) |
| E. Small arbitrary z | `z-[1]`, `z-[4]`, `z-[5]` | `plugins/tasks/views/activity/provider-logo.tsx:8`, `plugins/tasks/views/activity/task-activity.tsx` 134, 257, `standalone-plugins/canvas/components/project-section.tsx:322`, `standalone-plugins/chat-groups/app.tsx:881` |

Variant A, `apps/app/src/components/commands/AppCommandShortcutOverlay.tsx:983`:

```tsx
className="fixed z-95 rounded-2xl bg-popover/95 p-3 text-popover-foreground shadow-xl ring-1 ring-border backdrop-blur-xl outline-none animate-in …"
```

Variant A, `apps/app/src/lib/split-drag/splitDragSession.ts:321`:

```ts
zIndex: "100",
```

Variant B, `apps/app/src/lib/iframe-drag-guard.tsx:21`:

```tsx
"fixed inset-0 z-50",
```

Variant D, `standalone-plugins/canvas/app.css:573`:

```css
.cnv-overlay-toast {
  position: fixed;
  bottom: max(16px, env(safe-area-inset-bottom));
  left: 50%;
  transform: translateX(-50%);
  z-index: 1000;
```

Variant E, `standalone-plugins/chat-groups/app.tsx:881`:

```tsx
<div className="sticky top-0 h-0 z-[5]">
```

### Where this family stops

| Site | Owner |
| --- | --- |
| A hand-built floating panel with `z-50` and a popover fill: `standalone-plugins/glance/components/companion.tsx:409`, `plugins/tasks/editor/tasks-editor.tsx:646` | [menus-and-popovers](menus-and-popovers.md). Moving to `Popover` or `DropdownMenu` removes the `z-50`. The rule skips a `z-50` line that also has `bg-popover` or `bg-(--material-raised)`. Two surfaces with the same classes stay as they are, so this page lists them by hand: the Voice Mode status bar (`plugins/voice-mode/app.tsx:202`), a status bar, not a popover (menus-and-popovers leaves it), and the Workspace GitHub filter suggestion list (`workbench.tsx:506`), which [search-fields](search-fields.md) keeps and menus-and-popovers leaves. |
| `apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx:24` (`SELECTION_MENU_CONTENT_CLASS`) | Already Radix popover content at the overlay layer; [menus-and-popovers](menus-and-popovers.md) leaves it alone (a virtual anchor at the text selection). Skipped by the same `unless`. Name it `z-(--layer-overlay)` once the tokens exist. |
| `plugins/tasks/views/detail/attachments.tsx:141` (the plugin `Lightbox`) | [app-parts-to-share](../app-parts.md): it moves to `ImageLightbox` through `experimental_ImagePreview`. |
| `.sentry-dialog` (`standalone-plugins/sentry/src/ui/style.css:617`, 61), `.sd-modal-backdrop` (`standalone-plugins/skill-discovery/app.css:1498`, 50) | [dialogs](dialogs.md) |
| `.ct-tip` and `.ct-hint` (`standalone-plugins/chat-topics/app.css` 936, 2162, 50) | [tooltips](tooltips.md) |
| `.pa-status` (`standalone-plugins/project-actions/app.css:96`, 100), the hover card under a project action | [tooltips](tooltips.md) moves it to `Tooltip`. This page still counts its `z-index` line; it goes with the card. |
| `.pa-popover` (`standalone-plugins/project-actions/app.css:373`) under the `<details>` menu `.pa-menu` | [menus-and-popovers](menus-and-popovers.md) also lists `.pa-menu`; this page counts the z-index too. Whichever moves first deletes the line. |

Lines this page shares with other families, each fixing a different class: `image-lightbox.tsx` 244 and 288 ([scrims](scrims.md)); `AppCommandShortcutOverlay.tsx:983` ([materials](materials.md)).

## Recipe

### A. App surfaces above the overlay layer

Add the layers in [Build first](#build-first), then name them.

| Before | Layer | After (class) | After (inline style) |
| --- | --- | --- | --- |
| `focus:z-[100]` (skip link), `z-[100]` (resize guides), `z-100` (loading bar), `zIndex: "100"` (drag ghost) | top, 100 | `z-(--layer-top)`, `focus:z-(--layer-top)` | `zIndex: String(APP_OVERLAY_LAYER.top)` |
| `z-95` | shortcut editor, 95 | `z-(--layer-shortcut-editor)` | `APP_OVERLAY_LAYER.shortcutEditor` |
| `z-90`, `zIndex: "90"` (drop label) | shortcut overlay, 90 | `z-(--layer-shortcut-overlay)` | `APP_OVERLAY_LAYER.shortcutOverlay` |
| `z-60` | blocking, 60 | `z-(--layer-blocking)` | `APP_OVERLAY_LAYER.blocking` |

`BlockingOverlay` (`BlockingOverlay.tsx:174`) covers the whole window while the app installs an update (`AppUpdateHost.tsx:170`) or the server moves (`ServerMoveOverlayView.tsx:94`). It must cover any open dialog, so it sits above the shared overlays at 60. Step 5 of Build first adds its row to the catalog.

```tsx
// before (apps/app/src/components/commands/AppCommandShortcutOverlay.tsx:571)
className="pointer-events-none fixed inset-0 z-90"
// after
className="pointer-events-none fixed inset-0 z-(--layer-shortcut-overlay)"
```

```ts
// before (apps/app/src/lib/split-drag/splitDragSession.ts:368)
zIndex: "90",
// after
zIndex: String(APP_OVERLAY_LAYER.shortcutOverlay),
```

The split drag label sharing 90 with the shortcut overlay is today's order, not a design; see [Open questions](#open-questions).

### B. App surfaces on the overlay layer by hand

The image lightbox and the iframe drag guard sit at 50 because they must cover everything the shared overlays cover. Name the layer, so a change to the ladder moves them too:

```tsx
// before (apps/app/src/lib/iframe-drag-guard.tsx:21)
"fixed inset-0 z-50",
// after
"fixed inset-0 z-(--layer-overlay)",
```

`APP_OVERLAY_LAYER.sharedPortaledOverlay` is the same number for inline styles. Keep `usePortalScopeProps()` on the lightbox; it already spreads it.

`onboarding-intro.css:7` (`.omnyo-intro`, the full-window first-run intro) is plain CSS: `z-index: 50;` becomes `z-index: var(--layer-overlay);`. The rules do not scan app CSS, so it is listed by hand.

### C. App surface just under compact chrome

`RootComposeView.tsx:1171` places the pinned right-panel toggle at 40, under the sidebar trigger (44) and the shelf (45). It is the right-panel counterpart of the sidebar trigger. Leave `z-40` until it has a row; see [Open questions](#open-questions). Do not pick a number by hand.

### D. Plugin surfaces on the app ladder

A plugin does not choose an app layer. In order of preference:

1. **Floating UI becomes a shared overlay.** `.pa-error-popover` (`project-actions/app.css:173`) and `.wt-side-popover` (`storage-retention/src/worktrees/style.css:766`) are popovers: use `Popover`, `PopoverTrigger` and `PopoverContent` and delete the `position` and `z-index` rules. `.pa-status` (`app.css:96`) is a hover card with no controls: it becomes a `Tooltip` ([tooltips](tooltips.md)), which brings its own layer. Project Actions is a standalone plugin, so it imports `@omnyo/shared-ui/popover`; Storage Retention is a bundled plugin and imports `@/components/ui/popover`. A toast (`.cnv-overlay-toast`, declared twice with the same rules, at `canvas/app.css:573` and `:609`) becomes `toast()` from `sonner`, which the host stacks at `APP_OVERLAY_LAYER.toast`; delete both copies.
2. **A full-window plugin view stays inside the plugin.** `.cnv-fullscreen` (51) and `.cnv-project[data-fullscreen="true"]` (100) cover the plugin's own page. Give the plugin root `isolation: isolate` and drop the z-index to `1`, or use `Dialog` if it must cover app chrome.
3. **A layer inside the plugin uses a small number on an isolated container.** The Tasks drag ghost (`board/index.tsx:1071`, `fixed … z-50`) becomes `z-30` inside the board's `isolate` container, or uses dnd-kit's `DragOverlay`. The Workspace GitHub filter suggestion list (`workspace-github/components/workbench.tsx:506`, `absolute inset-x-0 top-full z-50` under the field), which stays hand-built, becomes `z-20` with `isolate` on the workbench's root, so it still covers the list below it.

```css
/* before (standalone-plugins/project-actions/app.css:173) */
.pa-error-popover {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 110;
  …
}
/* after: the markup becomes <Popover>…<PopoverContent align="end">; the rule keeps only the content styles */
.pa-error-popover {
  width: max-content;
  min-width: 240px;
  …
}
```

`callback-links-dom.ts` (169, 211, `z-index: 41`) draws the "needs you" link edges into the host sidebar, above the page and below compact chrome. That is an app layer. Leave 41 until it has a row; see [Open questions](#open-questions).

Two bundled plugins draw a status surface fixed over the whole window, outside their own page: the Voice Mode bar (`plugins/voice-mode/app.tsx:202`, `fixed bottom-6 left-1/2 z-50`) and the chat notification stack (`plugins/push-notifications/chat-notices.tsx:218`, `fixed z-30`, placed beside the composer by `placement`). Neither is a popover, a dialog or a toast the host stacks, and neither lives inside an isolated plugin root, so options 1 to 3 do not fit. Each needs a row on the ladder, named in its class (`z-(--layer-…)`) once Build first adds it. The stack's `z-30` is not a local layer: it is `fixed` and competes with app chrome. Leave both numbers until the rows exist; see [Open questions](#open-questions).

```tsx
// before (plugins/push-notifications/chat-notices.tsx:218)
className="pointer-events-none fixed z-30 flex flex-col gap-2.5"
// after, once the ladder has a row for it
className="pointer-events-none fixed z-(--layer-…) flex flex-col gap-2.5"
```

`self-improvement/app.css:14` (`.self-improvement-picker`, 2147483646) is the element picker that must sit above everything, including shared overlays. Leave it for now; see [Open questions](#open-questions).

### E. Small arbitrary z

Tailwind 4 takes any integer, so the brackets go:

```tsx
// before (plugins/tasks/views/activity/provider-logo.tsx:8)
"z-[1] mt-px flex size-[22px] shrink-0 items-center justify-center"
// after
"z-1 mt-px flex size-[22px] shrink-0 items-center justify-center"
```

Check that the parent has `isolate` (or `relative` with its own z-index); add `isolate` if not. `size-[22px]` on that line belongs to [icon-tiles](icon-tiles.md).

### Imports

| Where | Layers |
| --- | --- |
| App | `import { APP_OVERLAY_LAYER } from "@/components/ui/app-overlay-layers"` for inline styles; `z-(--layer-*)` in classes |
| Bundled plugin, standalone plugin in this repo, plugin built outside the repo | None. Use a shared overlay, or a small z-index inside the plugin. `var(--layer-*)` is readable, but a plugin should not place itself on the app ladder. |

### When there is no layer

Do not add a number between two layers to fix an ordering bug; open the surface from the right parent (a menu inside a dialog is a child of the dialog's portal). If the app needs a new row, add it to `APP_OVERLAY_LAYER`, the CSS mirror and the catalog's "Stacking order" together.

## Leave alone

| Site | Why |
| --- | --- |
| `z-10`, `z-20`, `z-30`, `-z-10` (118 uses) | Local layers inside a component. Not the `fixed z-30` chat notification stack (`chat-notices.tsx:218`), which floats over the window and is listed by hand. |
| `SecondaryPanelLayout.tsx:449` (`absolute inset-0 z-40`), `bottom-anchored-scroll-body.tsx:1356` (`relative z-40`) | Local to the panel and the scroll body. [Layers](../foundations/layers.md) says keep or ask. The rule skips them. |
| `z-[21]` (`SplitThreadArea.tsx:2204`, `ThreadDetailHeader.tsx:405`) | Split chrome; one level above the resize handle's neighbours. |
| `MACOS_WINDOW_NO_DRAG_CLASS` (`apps/app/src/lib/omnyo-desktop.ts:25`, `relative z-50`) | Already a named constant for a control inside a window-drag region. Excluded. |
| `plugins/plugin-api-docs/src/wireframes.tsx` | Illustrations of the app's layers. Excluded. |
| `plugins/agent-annotations/page-script.ts:136`, `standalone-plugins/canvas/components/html-frame.tsx:289` (`2147483647`) | Inside a third-party page or the plugin's own frame document, not the app. Excluded. |
| `plugins/monaco-editor/lib/monaco-loader.ts:96` (`node.style.zIndex = "40"`), `plugins/tasks/editor/tasks-editor.tsx:611` (`zIndex: 40` on a hidden measuring copy) | Monaco's overflow-widget host appended to `body`, kept under compact chrome; a measuring node that never shows. |
| `theme.css` sidebar sticky tiers (40 to 60) | Compete only inside the sidebar scroll container. |
| `useSidebarSortable` `zIndex: 100` (`sortable-motion.ts`), `chart.tsx` | Shared-ui owners. |
| `SIDEBAR_SECTION_DROP_TARGET_CLASS` and `_UNCHANGED_CLASS` (`sidebar-row-classes.ts:86`, `z-[70]`) | Nothing renders them; the two exports are their only use. The first caller gives them a local layer (`z-10` on an `isolate` list), as the Layers rules ask. |
| `plugins/theme-preview` inline `zIndex` | A mock of the app. |

## Check your work

```sh
node scripts/build-queue.mjs --label layers -- pnpm --filter @omnyo/app test src/components/ui/theme.test.ts src/components/secondary-panel/CompactSecondaryPanelShelf.test.tsx src/lib/portal-scope.test.tsx
node scripts/build-queue.mjs --label layers -- pnpm --filter @omnyo/app test src/components/commands/AppCommandShortcutOverlay.test.tsx src/components/layout/BlockingOverlay.test.tsx src/components/ui/route-navigation-indicator.test.tsx src/lib/split-resize-snap.test.ts src/lib/split-drag/splitDragSession.test.ts src/components/ui/image-lightbox.interaction.test.tsx src/views/RootComposeView.test.ts
node scripts/build-queue.mjs --label layers -- pnpm --filter omnyo-plugin-tasks test
node scripts/build-queue.mjs --label layers -- pnpm --filter omnyo-plugin-ask-user-question test src/sidebar/callback-links.test.ts
node scripts/build-queue.mjs --label layers -- pnpm --filter omnyo-plugin-canvas test
node scripts/build-queue.mjs --label layers -- pnpm --filter omnyo-plugin-project-actions test
```

Catalog: Foundations → Elevation, "Stacking order" (`foundations--elevation`).

Then try the orderings by hand:

- Open a context menu inside a dialog: the menu shows above the dialog.
- Hold the shortcut-overlay key with a dialog open: the badges show above the dialog; edit a shortcut: the editor shows above the badges.
- Tab to "Skip to main content" with a dialog open; drag a split divider and watch the guides.
- On a phone-sized window (coarse pointer, `max-md`): open the sidebar drawer; the backdrop covers the page and the compact triggers; a toast stays under an open dialog.
- In a plugin you changed: open its popover near the window edge and near the sidebar; it must not hide under app chrome or cover a shared dialog.
- Forced colours and light or dark: no z-index changes; check only that no surface lost its outline when its markup changed.

## Build first

Each token added here follows [Adding or removing a token](README.md#adding-or-removing-a-token).

The ladder above 50 has no names, shared-ui cannot read `APP_OVERLAY_LAYER`, and classes cannot use a TypeScript constant. Add the missing rows and a CSS mirror, derived from every hand-written value above 50.

1. In [`app-overlay-layers.ts`](../../../apps/app/src/components/ui/app-overlay-layers.ts), add:

   ```ts
   export const APP_OVERLAY_LAYER = {
     secondaryPanel: 0,
     sidebarTrigger: 44,
     secondaryPanelFullPage: 45,
     compactSidebarTrigger: 46,
     mobileSidebarBackdrop: 47,
     mobileSidebarPanel: 48,
     toast: 49,
     sharedPortaledOverlay: 50,
     blocking: 60, // BlockingOverlay
     contextMenu: 70, // shared ContextMenu, above a dialog
     shortcutOverlay: 90, // shortcut badges and sheet; split drag drop label
     shortcutEditor: 95, // the shortcut editor popup
     top: 100, // skip link, split resize guides, loading bar, split drag ghost
   } as const;
   ```

2. In [`theme.css`](../../../apps/app/src/components/ui/theme.css), in the unlayered `:root` block that holds the motion tokens (line 296), add the CSS mirror. Unitless integers, the same in light, dark, every palette and forced colours:

   | Token | Value | Class |
   | --- | --- | --- |
   | `--layer-toast` | `49` | `z-(--layer-toast)` |
   | `--layer-overlay` | `50` | `z-(--layer-overlay)` |
   | `--layer-blocking` | `60` | `z-(--layer-blocking)` |
   | `--layer-context-menu` | `70` | `z-(--layer-context-menu)` |
   | `--layer-shortcut-overlay` | `90` | `z-(--layer-shortcut-overlay)` |
   | `--layer-shortcut-editor` | `95` | `z-(--layer-shortcut-editor)` |
   | `--layer-top` | `100` | `z-(--layer-top)` |

3. Shared-ui: `CONTEXT_MENU_LAYER_CLASS` (`packages/shared-ui/src/components/ui/context-menu.tsx:118`) becomes `"z-(--layer-context-menu)"`; regenerate `packages/plugin-registry/r/context-menu.json`. Update `apps/app/src/lib/portal-scope.test.tsx:137`, which checks for `z-[70]`.
4. Guard: in `theme.test.ts`, assert that each `--layer-*` equals its `APP_OVERLAY_LAYER` value, as "theme.css motion tokens" does for `MOTION_DURATION_MS`; and that the values increase in the order above.
5. Catalog: in `theme.stories.tsx`, give each `LAYERS` row its token name and add the rows it misses: blocking overlay (60), page loading bar and split drag ghost (100), split drag drop label (90). Update [Layers](../foundations/layers.md#the-whole-order).
6. Accessibility: no change. A layer decides paint order only; focus order and `inert` stay with the overlay owners.

Whether the ladder should instead move to shared-ui as a published `OVERLAY_LAYER` is open on [Layers](../foundations/layers.md#open-questions). This plan keeps it in the app, where every row above 50 lives, and makes it readable from CSS.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "ladder-z-class",
      "pattern": "(?<![\\w-])-?z-(?:\\[(?:[4-9]\\d|\\d{3,})\\]|(?:[4-9]\\d|\\d{3,}))(?![\\w-])",
      "unless": "^(?=.*(?<![\\w-])z-50(?![\\w-]))(?=.*(?<![\\w-])bg-(?:popover|\\(--material-raised\\))(?![\\w-]))|(?:absolute inset-0|relative) z-40(?![\\w-])",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "apps/app/src/lib/omnyo-desktop.ts",
        "plugins/tasks/views/detail/attachments.tsx"
      ],
      "note": "A z-index class of 40 or more outside the shared overlays. Variants A to D. Skips hand-built popovers (menus-and-popovers) and the two panel-local z-40 layers."
    },
    {
      "id": "app-inline-z-index",
      "pattern": "zIndex\\s*:\\s*[\"'`]?\\d{2,}",
      "paths": ["apps/app/src"],
      "fileTypes": ["ts", "tsx"],
      "note": "An inline z-index number in the app instead of APP_OVERLAY_LAYER. Variant A."
    },
    {
      "id": "plugin-css-z-index",
      "pattern": "z-index:\\s*(?:[4-9]\\d|\\d{3,})\\b",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["css", "ts", "tsx"],
      "exclude": [
        "standalone-plugins/sentry/src/ui/style.css",
        "standalone-plugins/skill-discovery/app.css",
        "standalone-plugins/chat-topics/app.css",
        "plugins/agent-annotations/page-script.ts",
        "standalone-plugins/canvas/components/html-frame.tsx"
      ],
      "note": "A plugin z-index of 40 or more. Variant D. The Sentry dialog, the Skill Discovery modal and the Chat Topics hint bubbles belong to dialogs and tooltips."
    },
    {
      "id": "small-arbitrary-z",
      "pattern": "(?<![\\w-])-?z-\\[[1-9]\\](?![\\w-])",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/plugin-api-docs/src/wireframes.tsx"
      ],
      "note": "z-[1] to z-[9]; Tailwind 4 writes them as z-1 to z-9. Variant E."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/ui/SplitResizeDivider.tsx", "symbol": "divider className (278)", "note": "Writes `z-[25]` again; use `PANEL_RESIZE_HANDLE_LAYER_CLASS` from `panelTransitionTokens.ts`." },
    { "file": "packages/shared-ui/src/components/ui/context-menu.tsx", "symbol": "CONTEXT_MENU_LAYER_CLASS (118)", "note": "`z-[70]` becomes `z-(--layer-context-menu)` once the tokens exist. Build first, step 3." },
    { "file": "apps/app/src/components/onboarding/onboarding-intro.css", "symbol": ".omnyo-intro (7)", "note": "Full-window first-run intro at `z-index: 50` by hand. `var(--layer-overlay)`. Variant B." },
    { "file": "plugins/voice-mode/app.tsx", "symbol": "Voice Mode status bar (202)", "note": "`pointer-events-auto fixed bottom-6 left-1/2 z-50 … bg-popover … shadow-lg`: a floating status bar, not a popover, so `ladder-z-class` skips it and menus-and-popovers leaves it. Name its row (`z-(--layer-…)`) once the ladder has one. Variant D; Open questions." },
    { "file": "standalone-plugins/workspace-github/components/workbench.tsx", "symbol": "filter suggestion list (506)", "note": "`absolute inset-x-0 top-full z-50 … bg-popover`: the token suggestion list under the filter field, which search-fields keeps (recipe E) and menus-and-popovers leaves, so `ladder-z-class` skips it and no other family removes the `z-50`. A layer inside the plugin: `z-20` with `isolate` on the workbench's root. Variant D, option 3." },
    { "file": "plugins/push-notifications/chat-notices.tsx", "symbol": "chat notification stack (218)", "note": "`pointer-events-none fixed z-30` section over the whole window. Not a local layer: it is fixed and competes with app chrome. Name its row (`z-(--layer-…)`) once the ladder has one. Variant D; Open questions." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**32 matching lines in 20 files** (app 15 · plugins 7 · standalone plugins 10), plus 6 listed by hand.

### `ladder-z-class` — 14 lines in 9 files

A z-index class of 40 or more outside the shared overlays. Variants A to D. Skips hand-built popovers (menus-and-popovers) and the two panel-local z-40 layers.

| File | Lines |
| --- | --- |
| [apps/app/src/components/commands/AppCommandShortcutOverlay.tsx](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) | 571, 665, 682, 983 |
| [apps/app/src/components/layout/AppShellFrame.tsx](../../../apps/app/src/components/layout/AppShellFrame.tsx) | 35 |
| [apps/app/src/components/layout/BlockingOverlay.tsx](../../../apps/app/src/components/layout/BlockingOverlay.tsx) | 174 |
| [apps/app/src/components/ui/image-lightbox.tsx](../../../apps/app/src/components/ui/image-lightbox.tsx) | 244, 288 |
| [apps/app/src/components/ui/route-navigation-indicator.tsx](../../../apps/app/src/components/ui/route-navigation-indicator.tsx) | 84 |
| [apps/app/src/lib/iframe-drag-guard.tsx](../../../apps/app/src/lib/iframe-drag-guard.tsx) | 21 |
| [apps/app/src/lib/split-resize-snap.ts](../../../apps/app/src/lib/split-resize-snap.ts) | 86, 87 |
| [apps/app/src/views/RootComposeView.tsx](../../../apps/app/src/views/RootComposeView.tsx) | 1171 |
| [plugins/tasks/views/board/index.tsx](../../../plugins/tasks/views/board/index.tsx) | 1071 |

### `app-inline-z-index` — 2 lines in 1 files

An inline z-index number in the app instead of APP_OVERLAY_LAYER. Variant A.

| File | Lines |
| --- | --- |
| [apps/app/src/lib/split-drag/splitDragSession.ts](../../../apps/app/src/lib/split-drag/splitDragSession.ts) | 321, 368 |

### `plugin-css-z-index` — 11 lines in 6 files

A plugin z-index of 40 or more. Variant D. The Sentry dialog, the Skill Discovery modal and the Chat Topics hint bubbles belong to dialogs and tooltips.

| File | Lines |
| --- | --- |
| [plugins/ask-user-question/src/sidebar/callback-links-dom.ts](../../../plugins/ask-user-question/src/sidebar/callback-links-dom.ts) | 169, 211 |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 768 |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 160, 578, 614 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 29 |
| [standalone-plugins/project-actions/app.css](../../../standalone-plugins/project-actions/app.css) | 100, 177, 373 |
| [standalone-plugins/self-improvement/app.css](../../../standalone-plugins/self-improvement/app.css) | 14 |

### `small-arbitrary-z` — 5 lines in 4 files

z-[1] to z-[9]; Tailwind 4 writes them as z-1 to z-9. Variant E.

| File | Lines |
| --- | --- |
| [plugins/tasks/views/activity/provider-logo.tsx](../../../plugins/tasks/views/activity/provider-logo.tsx) | 8 |
| [plugins/tasks/views/activity/task-activity.tsx](../../../plugins/tasks/views/activity/task-activity.tsx) | 134, 257 |
| [standalone-plugins/canvas/components/project-section.tsx](../../../standalone-plugins/canvas/components/project-section.tsx) | 322 |
| [standalone-plugins/chat-groups/app.tsx](../../../standalone-plugins/chat-groups/app.tsx) | 881 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/ui/SplitResizeDivider.tsx](../../../apps/app/src/components/ui/SplitResizeDivider.tsx) | `divider className (278)` | Writes `z-[25]` again; use `PANEL_RESIZE_HANDLE_LAYER_CLASS` from `panelTransitionTokens.ts`. |
| [packages/shared-ui/src/components/ui/context-menu.tsx](../../../packages/shared-ui/src/components/ui/context-menu.tsx) | `CONTEXT_MENU_LAYER_CLASS (118)` | `z-[70]` becomes `z-(--layer-context-menu)` once the tokens exist. Build first, step 3. |
| [apps/app/src/components/onboarding/onboarding-intro.css](../../../apps/app/src/components/onboarding/onboarding-intro.css) | `.omnyo-intro (7)` | Full-window first-run intro at `z-index: 50` by hand. `var(--layer-overlay)`. Variant B. |
| [plugins/voice-mode/app.tsx](../../../plugins/voice-mode/app.tsx) | `Voice Mode status bar (202)` | `pointer-events-auto fixed bottom-6 left-1/2 z-50 … bg-popover … shadow-lg`: a floating status bar, not a popover, so `ladder-z-class` skips it and menus-and-popovers leaves it. Name its row (`z-(--layer-…)`) once the ladder has one. Variant D; Open questions. |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | `filter suggestion list (506)` | `absolute inset-x-0 top-full z-50 … bg-popover`: the token suggestion list under the filter field, which search-fields keeps (recipe E) and menus-and-popovers leaves, so `ladder-z-class` skips it and no other family removes the `z-50`. A layer inside the plugin: `z-20` with `isolate` on the workbench's root. Variant D, option 3. |
| [plugins/push-notifications/chat-notices.tsx](../../../plugins/push-notifications/chat-notices.tsx) | `chat notification stack (218)` | `pointer-events-none fixed z-30` section over the whole window. Not a local layer: it is fixed and competes with app chrome. Name its row (`z-(--layer-…)`) once the ladder has one. Variant D; Open questions. |

<!-- inventory:end -->

## Open questions

- The ladder lives in the app, and shared-ui writes its layers as literals (`context-menu.tsx:118`). (Also on [Layers](../foundations/layers.md#open-questions).) **Until decided:** follow Build first: keep `APP_OVERLAY_LAYER` in the app and add the `--layer-*` CSS mirror.
- The split drag drop label (`splitDragSession.ts:368`, 90) and drag ghost (`:321`, 100) borrow the shortcut overlay's and the skip link's numbers. **Until decided:** give them the `shortcutOverlay` and `top` rows from Build first, and add no rows.
- The pinned right-panel toggle (`RootComposeView.tsx:1171`, 40), the "needs you" link edges (`callback-links-dom.ts:169`, `:211`, 41), the Voice Mode status bar (`voice-mode/app.tsx:202`, 50) and the chat notification stack (`chat-notices.tsx:218`, 30) have no row on the ladder. **Until decided:** leave these numbers as they are.
- `.self-improvement-picker` (`self-improvement/app.css:14`) sits at 2147483646, above every app layer, including the `top` row. **Until decided:** leave it as it is.
