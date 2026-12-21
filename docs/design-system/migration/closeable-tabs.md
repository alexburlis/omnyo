# Closeable tabs

> **Historical comparison.** The workspace now shows one chat or tool per pane. The right panel still uses `TabPill`. The two tab controls no longer need to merge.

The app's two closeable tabs, `TabPill` and the tab drawn inside `PaneTabStrip`, become one shared tab in `@omnyo/shared-ui/tab-pill`. Target: Build first, see [Build first](#build-first).

[App parts](../app-parts.md#closeable-tabs) compares the two and sets the status: "move to `@omnyo/shared-ui/tab-pill` once the close side is decided, give it a `role="tab"` mode for strips with a tablist, and have `PaneTabStrip` draw its tabs with it." `PaneTabStrip` and `TabPill` put the close button on opposite sides. No plugin builds a closeable tab.

Neighbouring families:

| Site | Family |
| --- | --- |
| Tab rows without close buttons over sections of a page | [`tabs`](tabs.md) |
| The `+N` overflow menu in `PaneTabStrip` (`role="menu"`, line 632) | [`menus-and-popovers`](menus-and-popovers.md) |
| The failed `AlertCircle` in a pane tab (line 564) | [`status-marks`](status-marks.md) |
| `text-[13px]` on the pane tab title | [`text-sizes`](text-sizes.md) |
| The ring on `TabPill`'s close surface (`tab-pill.tsx:19`) | [`focus-rings`](focus-rings.md). The build replaces it. |
| `PaletteModeChip`, a removable chip drawn with `TabPill` | Listed here because it imports `TabPill`; [`label-chips`](label-chips.md) leaves it alone as a pressable chip. See Open questions. |

## Spot it

### `TabPill`, app-only

[`apps/app/src/components/ui/tab-pill.tsx`](../../../apps/app/src/components/ui/tab-pill.tsx): a 28 px `<div className="group/tab-pill …">` holding a `<button aria-pressed>` and an optional close button placed over the leading visual.

```tsx
<div
  onAuxClick={…}
  className={cn(
    `group/tab-pill relative inline-flex h-7 shrink-0 items-center rounded-md ${LIST_HOVER_TRANSITION} max-md:pointer-coarse:h-9`,
    COARSE_POINTER_TEXT_SM_CLASS,
    isActive ? cn(CONTEXT_SELECTION_SURFACE_CLASS, "text-foreground") : "text-muted-foreground hover:bg-state-hover",
  )}
>
  <button type="button" onClick={…} aria-label={ariaLabel} aria-pressed={isActive}
    className="flex h-full min-w-0 items-center rounded-md focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring …">
```

Its leading visual hides while the close button has focus through `tab-pill-close-focus-visible:`, a custom variant declared at [`apps/app/src/components/ui/theme.css:25`](../../../apps/app/src/components/ui/theme.css). The generated plugin theme declares no custom variants.

Callers:

| Where | What | Overrides from outside |
| --- | --- | --- |
| [`apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx:1110`](../../../apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx) `PanelTab` | The secondary panel's tabs; `labelMaxWidthClass="max-w-[160px]"`, `(status)` as `secondaryLabel`, larger close target for file previews | The strip (line 821) recolours and shrinks the close glyph: `[&_[data-tab-pill-close]]:text-subtle-foreground [&_[data-tab-pill-close]:hover]:text-foreground [&_[data-tab-pill-close]_[data-icon-root]]:size-3`. A wrapper (line 971) closes an icon-only inactive tab on middle click, because those tabs get `closeAction={null}`. |
| [`apps/app/src/components/secondary-panel/ThreadSecondaryPanel.tsx:1753`](../../../apps/app/src/components/secondary-panel/ThreadSecondaryPanel.tsx) `PinnedIconTab` | Pinned icon-only tabs, no close | none |
| [`apps/app/src/components/secondary-panel/MobilePanelTabPager.tsx:188`](../../../apps/app/src/components/secondary-panel/MobilePanelTabPager.tsx) and `:282` | `compact` tabs on a phone: fixed icon tabs, then one paged tab with `enlargeCloseTargetOnCoarsePointer` | Line 186 resizes every button to 32 px (36 px on a phone) with `[&_button]:size-8`; line 220 sets the close glyph to `text-subtle-foreground` and 14 px |
| [`apps/app/src/components/commands/PaletteModeChip.tsx:29`](../../../apps/app/src/components/commands/PaletteModeChip.tsx) | The command palette's mode chip: always `isActive`, `onSelect` does nothing, the close button clears the mode | none |

### The tab inside `PaneTabStrip`

[`apps/app/src/views/thread-detail/PaneTabStrip.tsx:536`](https://github.com/alexburlis/omnyo/blob/3d25d26aace79be5def26056131cf9414537d64e/apps/app/src/views/thread-detail/PaneTabStrip.tsx): a `role="tablist"` (line 489) whose arrow keys only move focus, and per tab a `group/pane-tab` row with a `role="tab"` button and a trailing close button.

```tsx
<div key={tab.tabId} role="none" data-pane-tab-id={tab.tabId} onAuxClick={…}
  className={cn(
    "group/pane-tab relative flex h-7 items-center rounded-lg px-2 transition-colors",
    isActive
      ? cn("min-w-0 max-w-full shrink font-medium", isPaneFocused ? "bg-state-selected text-foreground" : "bg-state-selected text-muted-foreground")
      : "min-w-[100px] max-w-[188px] shrink text-muted-foreground hover:bg-state-hover hover:text-foreground",
  )}
>
  <button type="button" role="tab" aria-selected={isActive} tabIndex={isActive ? 0 : -1} onClick={…}
    className={cn("flex min-w-0 flex-1 cursor-pointer items-center gap-[5px] rounded-sm text-left", INSET_FOCUS_RING_CLASS)}>
    {info.leading}
    <span className="truncate text-[13px] leading-none">{info.title}</span>
    …
  </button>
  <button type="button" aria-label={`Close ${info.title}`} onClick={…}
    className={cn(
      "relative ml-1 inline-flex size-5 pointer-coarse:size-7 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-opacity after:content-[''] after:absolute after:-inset-1 hover:bg-state-active hover:text-foreground focus-visible:opacity-100",
      INSET_FOCUS_RING_CLASS,
      isActive ? "opacity-100" : "opacity-0 group-hover/pane-tab:opacity-100 group-focus-within/pane-tab:opacity-100",
    )}>
```

`bg-state-selected` (`PaneTabStrip.tsx:541`, `:542`) is not defined anywhere: `theme.css` declares only `--color-state-hover` and `--color-state-active`. The selected pane tab draws no fill today. The class name shows a fill was meant, so the shared tab gives it `--state-active`, as `TabPill` has.

### The two side by side

| | `TabPill` | Pane tab |
| --- | --- | --- |
| Role | `<button aria-pressed>`, no tablist | `role="tab"`, `aria-selected`, roving `tabIndex`; arrows, Home and End move focus only |
| Height | 28 px; 36 px on a phone | 28 px |
| Radius | 6 px (`rounded-md`) | 8 px (`rounded-lg`) |
| Type | `text-xs`; `text-sm` on a phone | `text-[13px] leading-none`; `font-medium` when selected |
| Selected | `bg-state-active`, `text-foreground` | `bg-state-selected` (undefined); `text-muted-foreground` when the pane has no focus |
| Hover | `hover:bg-state-hover` | `hover:bg-state-hover hover:text-foreground` |
| Width | label up to 180 px | inactive 100 to 188 px; selected at natural width |
| Status | `secondaryLabel` | failed `AlertCircle` (12 px) and sr-only "(Failed)", "(Needs attention)", "(Running)" |
| Close side | Leading, over the leading visual | Trailing |
| Close size | 20 px, 24 px on a phone; 36 px with `enlargeCloseTargetOnCoarsePointer` | 20 px, 28 px on any coarse pointer, hit area 4 px larger |
| Close shows | on hover or focus; always without hover, except icon-only and compact inactive tabs | always on the selected tab; on hover or focus within on others |
| Close glyph | 14 px (16 px on a phone), inherits colour; `bg-muted-foreground/15` on hover | 12 px, `text-muted-foreground`, `hover:bg-state-active` |
| Focus ring | `focus-visible:ring-1 ring-ring` on the tab and the close surface | `INSET_FOCUS_RING_CLASS` on both buttons |
| Middle click | closes | closes |

## Recipe

There is nothing to migrate until the shared tab exists. Then:

| Where the code is | Import |
| --- | --- |
| `apps/app` | `import { TabPill, TabPillList } from "@omnyo/shared-ui/tab-pill";` |
| `plugins/*`, `standalone-plugins/*`, plugins outside this repository | Not published to plugins: no plugin builds a closeable tab, so there is nothing to publish. Add `"tab-pill"` to `uiItems` in `packages/plugin-registry/registry.json` in the same change as the first plugin that needs it. |

1. Land the shared module (see [Build first](#build-first)) and move `tab-pill.test.tsx` with it.
2. Point the four importers at `@omnyo/shared-ui/tab-pill` and delete `apps/app/src/components/ui/tab-pill.tsx`.
3. Delete the outside overrides: the `[&_[data-tab-pill-close]…]` classes in `SecondaryPanelTabStrip.tsx:821` and `MobilePanelTabPager.tsx:220`, and `[&_button]:size-8 max-md:pointer-coarse:[&_button]:size-9` in `MobilePanelTabPager.tsx:186`. The shared close glyph is already 12 px and subtle; `compact iconOnly` tabs are already 28 px (36 px on a phone).
4. In `SecondaryPanelTabStrip`, pass `closeAction` to icon-only inactive tabs with `closeButton="hidden"` and delete the `onAuxClick` wrapper at line 971.
5. Delete the `tab-pill-close-focus-visible` custom variant from `theme.css:25`.
6. Redraw `PaneTabStrip`'s tabs with the shared tab:

```tsx
import { StatusDot } from "@omnyo/shared-ui/status-dot";
import { TabPill, TabPillList } from "@omnyo/shared-ui/tab-pill";

<TabPillList ref={containerRef} aria-label="Pane tabs" data-testid="pane-tab-strip" className={cn("flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden", MACOS_APP_REGION_NO_DRAG_CLASS)}>
  {visibleTabs.map((tab) => {
    const isActive = tab.tabId === activeTabId;
    const info = presentations.get(tab.tabId)!;

    return (
      <TabPill
        key={tab.tabId}
        ref={isActive ? activeTabRef : undefined}
        data-pane-tab-id={tab.tabId}
        size="default"
        label={info.title}
        title={info.title}
        leadingVisual={info.leading}
        statusLabel={info.urgency === null ? undefined : URGENCY_SR_LABEL[info.urgency]}
        statusMark={info.urgency === "failed" ? <StatusDot tone="error" /> : undefined}
        isActive={isActive}
        dimmed={isActive && !isPaneFocused}
        onSelect={() => onSelectTab?.(tab.tabId)}
        closeAction={{ onClose: () => onCloseTab?.(tab.tabId), closeLabel: `Close ${info.title}` }}
        className={isActive ? "min-w-0 max-w-full shrink" : "min-w-[100px] max-w-[188px] shrink"}
        labelMaxWidthClass="max-w-full"
      />
    );
  })}
  {/* +N chip and menu stay */}
</TabPillList>
```

Delete `focusTabByOffset` and the list's `onKeyDown`: `TabPillList` moves focus with Left, Right, Home and End. Keep the overflow chip and its menu (moved by [`menus-and-popovers`](menus-and-popovers.md)). `StatusDot` comes from `@omnyo/shared-ui/status-dot`, as [`status-marks`](status-marks.md) asks. Keep `ref={containerRef}` on the list: the strip measures it to decide how many tabs fit.

`PaletteModeChip` waits for the decision in Open questions; leave it on `TabPill` without a `TabPillList`, which keeps `aria-pressed`.

## Leave alone

| Site | Why |
| --- | --- |
| `PaneTabStrip`'s `+N` overflow chip and its menu (`PaneTabStrip.tsx:600`, `:632`) | Not a tab. The menu is [`menus-and-popovers`](menus-and-popovers.md)'s. |
| `standalone-plugins/project-actions/bar-view.tsx:101`, `standalone-plugins/state-machines/src/ui/panel.tsx:24` | `Close ${…}` buttons on a popover and a floating panel, not tabs. |
| `apps/app/src/components/promptbox/ComposerWorkingTab.tsx` | The docked working tab above the composer: a card with its own 12 px radius (`DESIGN.md`), no close button. |
| `apps/app/src/components/showcase-hero/ShowcaseHeroCarousel.tsx:373` | A carousel pager: a `role="tablist"` of 4 px bars (`role="tab"` buttons at 382 that grow when active), not tabs over panels. Listed by hand as left alone. |

## Check your work

- Tests, through the build queue: `pnpm test --package @omnyo/app -- src/components/ui/tab-pill.test.tsx src/views/thread-detail/PaneTabStrip.test.tsx src/components/secondary-panel/MobilePanelTabPager.test.tsx src/components/secondary-panel/SecondaryPanelTabStrip.test.ts src/components/secondary-panel/SecondaryPanelTabStrip.context-menu.test.tsx src/components/secondary-panel/SecondaryPanelTabStrip.touch-sensor.test.tsx src/components/secondary-panel/CompactSecondaryPanelShelf.test.tsx src/components/commands/CommandPalette.test.tsx src/components/ui/catalog-manifest.test.ts`. Keep `data-tab-pill-close`, `data-testid="pane-tab-strip"` and `data-pane-tab-id`; tests query them.
- Catalog: Navigation → Closeable tab (`components--tab-pill--overview`) once built.
- Keyboard: in the pane strip, Tab lands on the selected tab; Left and Right move focus without selecting; Return or Space selects; the close buttons stay reachable with Tab. Middle click closes in both strips.
- Light and dark: the selected tab now draws `--state-active` (11.8 % ink in light, 22.5 % in dark). The pane strip had no fill, so the selected pane tab gains one.
- Coarse pointer: tabs are 36 px on a phone; close buttons 28 px on any coarse pointer and 36 px with `enlargeCloseTargetOnCoarsePointer`. On a device without hover, close buttons stay visible.
- Forced colours: `aria-selected="true"` fills the selected pane tab with `Highlight`; check that the close glyph stays visible on it.

## Build first

`TabPill` in shared-ui, with a tablist mode. Derived from `apps/app/src/components/ui/tab-pill.tsx`, the tab in `PaneTabStrip.tsx` (lines 489 to 590) and the overrides its callers add.

| | |
| --- | --- |
| Module | `packages/shared-ui/src/components/ui/tab-pill.tsx`, imported as `@omnyo/shared-ui/tab-pill` |
| Exports | `TabPill`, `TabPillList`, types `TabPillProps`, `TabPillListProps`, `TabPillCloseAction` |
| Uses | `Icon`, `Tooltip`, `INSET_FOCUS_RING_CLASS`, `CONTEXT_SELECTION_SURFACE_CLASS`, `COARSE_POINTER_TEXT_SM_CLASS`, `LIST_HOVER_TRANSITION`, `cn` |
| Registry | Not published; no plugin needs it yet |

`TabPillList` renders a `div` with `role="tablist"`, forwards its ref (`forwardRef<HTMLDivElement>`) and passes every `div` attribute through. `aria-label` or `aria-labelledby` is required. Left and Right move focus to the previous or next enabled tab, wrapping; Home and End to the first and last. Focus moves without selecting (the pane strip's behaviour); Return or Space selects. Each `TabPill` inside it renders `role="tab"` with `aria-selected`, and only the selected tab has `tabIndex={0}`. Outside a list, `TabPill` keeps today's `<button aria-pressed>`.

`TabPill` props (`forwardRef<HTMLDivElement>` on the row; other `div` attributes such as `data-*` pass through):

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `label` | `string` | required | The tab's name; truncates. |
| `title` | `string` | required | Native `title` on the label (not with `iconOnly`). |
| `isActive` | `boolean` | required | Selected. |
| `onSelect` | `() => void` | required | Click, Return or Space. |
| `closeAction` | `TabPillCloseAction \| null` (`{ onClose: () => void; closeLabel: string; tooltip?: string }`) | required | `null`: no close. Middle click calls `onClose` whenever it is set. |
| `closeButton` | `"auto" \| "hidden"` | `"auto"` | `"hidden"` keeps middle-click close but draws no button (icon-only inactive panel tabs). |
| `size` | `"sm" \| "default"` | `"sm"` | `"sm"`: `COARSE_POINTER_TEXT_SM_CLASS` (secondary panel, pager). `"default"`: `text-sm`, `font-medium` when selected (pane strip). |
| `dimmed` | `boolean` | `false` | Selected label in `text-muted-foreground`, for a pane without focus. |
| `iconOnly` | `boolean` | `false` | Label `sr-only`; pass `ariaLabel`. |
| `compact` | `boolean` | `false` | Caps the tab at its parent's width; an icon-only compact tab is 28 px square, 36 px on a phone. |
| `leadingVisual` | `ReactNode` | | 16 px box, 14 px icon (20 px on a phone). |
| `secondaryLabel` | `string \| null` | `null` | Muted text after the label. |
| `statusLabel` | `string` | | Appended to the accessible name in parentheses, sr-only. |
| `statusMark` | `ReactNode` | | Drawn after the label, `aria-hidden`. |
| `ariaLabel`, `ariaKeyshortcuts` | `string` | | On the tab button. |
| `labelMaxWidthClass` | `string` | `"max-w-[180px]"` | Label cap. |
| `enlargeCloseTargetOnCoarsePointer` | `boolean` | `false` | Close hit area at least 36 px on a phone. |
| `className` | `string` | | On the row, for width only (`min-w-[100px] max-w-[188px]`). |

Look:

| Part | Shared value | From |
| --- | --- | --- |
| Row | `group/tab-pill relative inline-flex h-7 shrink-0 items-center`, `max-md:pointer-coarse:h-9`, `LIST_HOVER_TRANSITION` | Both are 28 px; `TabPill` grows on a phone |
| Radius | Decide first (Open questions): `rounded-md` (6 px, `TabPill`) or `rounded-lg` (8 px, pane tab) | |
| Selected | `CONTEXT_SELECTION_SURFACE_CLASS` (`bg-state-active`) and `text-foreground` | `TabPill`; the pane tab's `bg-state-selected` does not exist |
| Rest, hover | `text-muted-foreground hover:bg-state-hover hover:text-foreground` | Pane tab (adds the text colour) |
| Focus | `INSET_FOCUS_RING_CLASS` on the tab and on the close button | Pane tab; `DESIGN.md`: "`INSET_FOCUS_RING_CLASS` inside tight tracks" |
| Close side | Decide first (Open questions): leading over the leading visual (`TabPill`) or trailing (`PaneTabStrip`) | |
| Close button | `size-5 pointer-coarse:size-7`, `after:absolute after:-inset-1` hit area, `rounded-sm`, `hover:bg-state-active`, `data-tab-pill-close`, `aria-label={closeLabel}`, optional `Tooltip` | Pane tab's size and hover; `TabPill`'s data attribute and tooltip |
| Close glyph | `X`, `size-3` (12 px), `max-md:pointer-coarse:size-3.5`; `text-subtle-foreground hover:text-foreground` | What `SecondaryPanelTabStrip` and `MobilePanelTabPager` force from outside |
| Close shows | Always on the selected tab; on others on hover or focus within; always on a device without hover | Union of both |
| Hiding the leading visual while the close has focus (leading side only) | `group-has-[[data-tab-pill-close]:focus-visible]/tab-pill:opacity-0`, an arbitrary variant, in place of the `theme.css` custom variant | [App parts](../app-parts.md#closeable-tabs) |

Catalog page: `apps/app/src/components/ui/tab-pill.stories.tsx` (`Overview`), example `apps/app/.ladle/catalog/examples/tab-pill.tsx`, and `component("Navigation", "tab-pill", "Closeable tab", "Switch between open chats and files, and close them.")` in `apps/app/.ladle/catalog/manifest.ts`. Show both sizes, in and out of a `TabPillList`, icon-only, compact, with a status, a long label, close on hover and on a device without hover, and the keyboard. Tests: move `tab-pill.test.tsx` beside the new stories and add the list's roles, roving focus and middle click with `closeButton="hidden"`.

## Inventory

```inventory
{ "rules": [
    {"id": "middle-click", "tag": "div", "pattern": "onAuxClick=", "paths": ["apps/app/src/components/ui/tab-pill.tsx"], "note": "Move the middle-click close handler into the shared TabPill. Respect closeAction and keep the close button separate."},
  { "id": "app-tab-pill-imports", "pattern": "from \"@/components/ui/tab-pill\"", "paths": ["apps/app/src"], "fileTypes": ["tsx", "ts"], "note": "Imports the app-only TabPill. Point at @omnyo/shared-ui/tab-pill once it lands." },
  { "id": "closeable-tab-parts", "tag": "div|button", "pattern": "aria-pressed=\\{isActive\\}|\\bdata-tab-pill-close\\b|\\brole=\"tab(?:list)?\"|\"relative ml-1 inline-flex size-5 pointer-coarse:size-7", "paths": ["apps/app/src/components/ui/tab-pill.tsx", "apps/app/src/views/thread-detail/PaneTabStrip.tsx"], "note": "The raw parts of the two hand-drawn closeable tabs, each once: TabPill's aria-pressed select button and its data-tab-pill-close button; PaneTabStrip's role=\"tablist\" (its own arrow, Home and End keys), each role=\"tab\" button and its trailing close button. They all become the shared TabPill and TabPillList (Build first); nothing moves until the close side is decided. The +N overflow chip and menu are menus-and-popovers'." },
  { "id": "tab-pill-outside-overrides", "pattern": "\\[&_\\[data-tab-pill-close\\]|\\[&_button\\]:size-8", "paths": ["apps/app/src/components/secondary-panel"], "fileTypes": ["tsx"], "note": "A caller restyling TabPill from outside. Delete once the shared tab draws it." }
],
  "sites": [
    { "file": "apps/app/src/components/ui/theme.css", "symbol": "@custom-variant tab-pill-close-focus-visible", "note": "Line 25. Replace with an arbitrary group-has variant in the shared tab, then delete." },
    { "file": "apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx", "symbol": "onAuxClick wrapper", "note": "Line 971: closes icon-only inactive tabs on middle click because they get closeAction={null}. Use closeButton=\"hidden\"." },
    { "file": "apps/app/src/components/showcase-hero/ShowcaseHeroCarousel.tsx", "symbol": "carousel pager (tablist and dots)", "lines": [371, 382], "leave": true, "note": "A role=\"tablist\" of 4 px pager bars (role=\"tab\" buttons that grow when active) under the showcase carousel. A carousel pager, not tabs over panels, and nothing to close." }
  ] }
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**13 matching lines in 6 files** (app 13), plus 2 listed by hand.

### `middle-click` — 1 elements in 1 files

Move the middle-click close handler into the shared TabPill. Respect closeAction and keep the close button separate.

| File | Lines |
| --- | --- |
| [apps/app/src/components/ui/tab-pill.tsx](../../../apps/app/src/components/ui/tab-pill.tsx) | 79 |

### `app-tab-pill-imports` — 4 lines in 4 files

Imports the app-only TabPill. Point at @omnyo/shared-ui/tab-pill once it lands.

| File | Lines |
| --- | --- |
| [apps/app/src/components/commands/PaletteModeChip.tsx](../../../apps/app/src/components/commands/PaletteModeChip.tsx) | 2 |
| [apps/app/src/components/secondary-panel/MobilePanelTabPager.tsx](../../../apps/app/src/components/secondary-panel/MobilePanelTabPager.tsx) | 10 |
| [apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx](../../../apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx) | 51 |
| [apps/app/src/components/secondary-panel/ThreadSecondaryPanel.tsx](../../../apps/app/src/components/secondary-panel/ThreadSecondaryPanel.tsx) | 103 |

### `closeable-tab-parts` — 5 elements in 2 files

The raw parts of the two hand-drawn closeable tabs, each once: TabPill's aria-pressed select button and its data-tab-pill-close button; PaneTabStrip's role="tablist" (its own arrow, Home and End keys), each role="tab" button and its trailing close button. They all become the shared TabPill and TabPillList (Build first); nothing moves until the close side is decided. The +N overflow chip and menu are menus-and-popovers'.

| File | Lines |
| --- | --- |
| [apps/app/src/components/ui/tab-pill.tsx](../../../apps/app/src/components/ui/tab-pill.tsx) | 99, 202 |
| [apps/app/src/views/thread-detail/PaneTabStrip.tsx](https://github.com/alexburlis/omnyo/blob/3d25d26aace79be5def26056131cf9414537d64e/apps/app/src/views/thread-detail/PaneTabStrip.tsx) | 487, 547, 575 |

### `tab-pill-outside-overrides` — 3 lines in 2 files

A caller restyling TabPill from outside. Delete once the shared tab draws it.

| File | Lines |
| --- | --- |
| [apps/app/src/components/secondary-panel/MobilePanelTabPager.tsx](../../../apps/app/src/components/secondary-panel/MobilePanelTabPager.tsx) | 174, 208 |
| [apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx](../../../apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx) | 820 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/ui/theme.css](../../../apps/app/src/components/ui/theme.css) | `@custom-variant tab-pill-close-focus-visible` | Line 25. Replace with an arbitrary group-has variant in the shared tab, then delete. |
| [apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx](../../../apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx) | `onAuxClick wrapper` | Line 971: closes icon-only inactive tabs on middle click because they get closeAction={null}. Use closeButton="hidden". |

## Left alone on purpose

0 more sites match this family but stay as they are, for the reason in each rule, plus 1 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/showcase-hero/ShowcaseHeroCarousel.tsx](../../../apps/app/src/components/showcase-hero/ShowcaseHeroCarousel.tsx) | `carousel pager (tablist and dots)`, lines 371, 382 | A role="tablist" of 4 px pager bars (role="tab" buttons that grow when active) under the showcase carousel. A carousel pager, not tabs over panels, and nothing to close. |

<!-- inventory:end -->

## Open questions

- **Owner:** Which side does the close button go on? `TabPill` puts it before the label, over the leading visual (`tab-pill.tsx:209`); the pane tab puts it after (`PaneTabStrip.tsx:575`). [App parts](../app-parts.md#closeable-tabs) asks the same. **Until decided:** do not build the shared tab; leave `TabPill` and the pane tab as they are.
- **Owner:** Which radius? `TabPill` is 6 px (`rounded-md`), the pane tab 8 px (`rounded-lg`, `PaneTabStrip.tsx:538`). The `DESIGN.md` radii line names "segmented tracks 8 px" and "buttons, inputs, and inline controls 6 px" but not these tabs. **Until decided:** as above, nothing moves; each tab keeps its radius.
- The secondary panel's tabs and the phone pager switch what the panel shows, which is what tabs do, yet they are `<button aria-pressed>` (`SecondaryPanelTabStrip.tsx:1110`, `MobilePanelTabPager.tsx:188`) while the pane strip is a `role="tablist"`. **Until decided:** when the shared tab lands, keep them on `TabPill` outside a `TabPillList`, so they stay pressed buttons and their tests (`MobilePanelTabPager.test.tsx:97`) still pass.
- `PaletteModeChip` (`apps/app/src/components/commands/PaletteModeChip.tsx:29`) uses `TabPill` as a removable chip that is always pressed and selects nothing; no shared removable chip exists. **Until decided:** keep it on `TabPill` outside a `TabPillList`, as the recipe says.
