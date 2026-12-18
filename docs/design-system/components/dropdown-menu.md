# Dropdown menu

Offer actions or options from a button.

| | |
| --- | --- |
| Family | Menus and popovers |
| Modules | `dropdown-menu`, `action-menu-items` |
| App import | `import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@omnyo/shared-ui/dropdown-menu";` and `import { ActionMenuItem, type ActionMenuSurface } from "@omnyo/shared-ui/action-menu-items";` |
| Plugin import | `import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";` and `import { ActionMenuItem } from "@/components/ui/action-menu-items";` Standalone plugins in this repository import `@omnyo/shared-ui/dropdown-menu` and `@omnyo/shared-ui/action-menu-items` like the app. A plugin built outside this repository installs [`dropdown-menu.json`](../../../packages/plugin-registry/r/dropdown-menu.json) (pulls in `@radix-ui/react-dropdown-menu`, `coarse-pointer-sizing`, `icon`, `menu-item-hover`, `menu-styles`, `motion`, `portal-scope`, `responsive-overlay` and `utils`) and [`action-menu-items.json`](../../../packages/plugin-registry/r/action-menu-items.json) (pulls in `context-menu`, `dropdown-menu`, `icon` and `menu-styles`) |
| Source | [`dropdown-menu.tsx`](../../../packages/shared-ui/src/components/ui/dropdown-menu.tsx), [`action-menu-items.tsx`](../../../packages/shared-ui/src/components/ui/action-menu-items.tsx); classes in [`menu-styles.ts`](../../../packages/shared-ui/src/components/ui/menu-styles.ts); phone sheet in [`responsive-overlay.tsx`](../../../packages/shared-ui/src/components/ui/responsive-overlay.tsx) |
| Catalog | Components → Dropdown menu (`components--dropdown-menu--overview`), example [`dropdown-menu.tsx`](../../../apps/app/.ladle/catalog/examples/dropdown-menu.tsx), page [`dropdown-menu.stories.tsx`](../../../apps/app/src/components/ui/dropdown-menu.stories.tsx) |
| Tests | [`menu-metrics.test.ts`](../../../apps/app/src/components/ui/menu-metrics.test.ts) (row pitch, padding, separators, captions, accent highlight, coarse heights), [`menu-item-hover.test.tsx`](../../../apps/app/src/components/ui/menu-item-hover.test.tsx) (last-hovered highlight and its hand-back to the keyboard), [`dropdown-menu-radio.test.tsx`](../../../apps/app/src/components/ui/dropdown-menu-radio.test.tsx) (phone radio items), [`dropdown-menu-sub.test.tsx`](../../../apps/app/src/components/ui/dropdown-menu-sub.test.tsx) (phone submenu in place; desktop submenu portaled), [`responsive-overlay.test.tsx`](../../../apps/app/src/components/ui/responsive-overlay.test.tsx) (sheet realisation, width reset, dismissal callbacks), [`ResponsiveContextMenu.test.tsx`](../../../apps/app/src/components/ui/ResponsiveContextMenu.test.tsx) (destructive `ActionMenuItem`). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

A Radix dropdown menu (`@radix-ui/react-dropdown-menu` 2.1) on a translucent raised surface, with macOS-style rows: 24 px tall, 13 px type and an accent fill on the highlighted row. Below 768 px wide the same markup becomes a bottom sheet with 44 px rows. The `ActionMenu*` parts draw either a dropdown item or a [context menu](context-menu.md) item from one list.

## Use it for

- A "more actions" button on a row, header or card (ghost `size="icon"` Button with `MoreHorizontal`).
- A short list of commands from a labelled button ("Actions", "New").
- A few on/off options or one-of-several options that apply at once (view, sort, filter), with checkbox and radio items.
- The button half of a list that also opens on right-click: write it once with `ActionMenuItem` and pass `surface="dropdown"`.

## Use something else when

| Situation | Use |
| --- | --- |
| The same actions on right-click or long press | [Context menu](context-menu.md), sharing the list through `ActionMenu*` |
| More actions on a resource row | `ResourceOverflowMenu` from [Resource list](resource-list.md), which builds this menu from an item list |
| A form value chosen from a known list | [Select](select.md) |
| A long list that needs search | [Command list](command.md), usually inside a [Popover](popover.md) |
| Controls (switches, fields) next to a button | [Popover](popover.md) |
| Two to five views | [Segmented control](segmented-control.md) |
| A main action joined to its alternatives | The app's `SplitButton` (`apps/app/src/components/ui/split-button.tsx`, app only; see [app parts](../app-parts.md)) |
| A menu bar | Not used. The catalog excludes `menubar` with "Prefer Dropdown menu" (see [modules](../modules.md)) |

## Exports

`dropdown-menu`:

| Export | Kind | Purpose |
| --- | --- | --- |
| `DropdownMenu` | component | Root. Radix `DropdownMenu.Root` on a wide window; on a phone a context provider for the sheet. |
| `DropdownMenuTrigger` | component (`forwardRef<HTMLButtonElement>`) | The button that opens it. Use `asChild` around a [Button](button.md). |
| `DropdownMenuContent` | component (`forwardRef<HTMLDivElement>`) | The menu surface, portaled. The bottom sheet on a phone. |
| `DropdownMenuItem` | component | An action row. |
| `DropdownMenuCheckboxItem` | component | An on/off row with a check. |
| `DropdownMenuRadioGroup` | component | Holds the value of a set of radio rows. |
| `DropdownMenuRadioItem` | component | One of several rows; shows a check when its `value` is the group's. |
| `DropdownMenuLabel` | component | A small caption that names a group. |
| `DropdownMenuSeparator` | component | A hairline between groups. |
| `DropdownMenuShortcut` | component (`span`) | Shortcut text at the row's end. Text only; it binds nothing. |
| `DropdownMenuGroup` | component | Groups rows (`role="group"`). |
| `DropdownMenuPortal` | component | Radix `Portal`; passes children through on a phone. Content and sub-content already portal themselves, so you rarely need it. |
| `DropdownMenuSub` | component | A submenu root. On a phone, an in-place disclosure. |
| `DropdownMenuSubTrigger` | component | The row that opens a submenu, with a `ChevronRight`. |
| `DropdownMenuSubContent` | component | The submenu surface. On a phone, an indented group under its row. |

`action-menu-items` (each part takes `surface: "context" | "dropdown"` and draws the matching `ContextMenu*` or `DropdownMenu*` part):

| Export | Kind | Purpose |
| --- | --- | --- |
| `ActionMenuSurface` | type | `"context" \| "dropdown"` |
| `ActionMenuItem` | component (`forwardRef<HTMLDivElement>`) | An item with `icon`, `shortcut` and `href` built in. |
| `ActionMenuCheckboxItem` | component | Checkbox item. |
| `ActionMenuRadioGroup` | component | Radio group. |
| `ActionMenuRadioItem` | component | Radio item. |
| `ActionMenuSub` | component | Submenu root (uncontrolled only). |
| `ActionMenuSubTrigger` | component | Submenu row with an optional `icon`. |
| `ActionMenuSubContent` | component | Submenu surface. |
| `ActionMenuShortcut` | component | Shortcut text, `aria-hidden`. |
| `ActionMenuSeparator` | component | Separator. |
| `ActionMenuLabel` | component | Group caption. |

## Props

Unless a row says otherwise, every part takes its Radix part's props and the attributes of the `div` it renders. On a phone most parts render their own `button`, `div` or `hr` and pass only the props listed below (see Touch and phones).

### `DropdownMenu`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `open`, `defaultOpen`, `onOpenChange` | `boolean`, `boolean`, `(open: boolean) => void` | uncontrolled, closed | Open state, shared by the floating menu and the sheet. |
| `modal` | `boolean` | `true` (Radix) | On a wide window: blocks outside pointer events, locks page scroll and hides the rest of the page from screen readers while open. Ignored on a phone. |
| `dir` | `"ltr" \| "rtl"` | inherited | Reading direction. Ignored on a phone. |

### `DropdownMenuTrigger`

A `button` with Radix `DropdownMenu.Trigger` props (`asChild`, `disabled` and every `button` attribute).

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `asChild` | `boolean` | `false` | Use your child (a Button) as the trigger. |
| `className` | `string` | | Merged with `select-none`. |
| `onMouseDown` | handler | | Runs after the trigger's own handler, which calls `preventDefault` (no focus change, no text selection) and blurs a focused text field before the menu opens. Dropped on a phone. |

### `DropdownMenuContent`

Radix `DropdownMenu.Content` props: `side` (`"bottom"`), `sideOffset`, `align` (`"center"`), `alignOffset`, `avoidCollisions` (`true`), `collisionBoundary`, `collisionPadding`, `sticky` (`"partial"`), `hideWhenDetached` (`false`), `loop` (`false`), `onEscapeKeyDown`, `onPointerDownOutside`, `onFocusOutside`, `onInteractOutside`, `onCloseAutoFocus`, `forceMount`, and `div` attributes.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `mobileTitle` | `string` | `"Menu"` | The phone sheet's screen-reader title (a visually hidden `h2` that names the sheet). Always set it. |
| `size` | `"auto" \| "compact" \| "default" \| "wide"` | `"auto"` | Narrowest width: 112, 160, 176 or 208 px. The menu still grows to its longest row. |
| `scrollable` | `boolean` | `false` | Caps the height at `min(24rem, 100vh - 2rem)` (384 px) and scrolls. |
| `sideOffset` | `number` | `4` | Gap from the trigger in px. |
| `collisionPadding` | `number \| Padding` | `8` | Space kept from the window edge in px. |
| `onCloseAutoFocus` | `(event: Event) => void` | | Runs after the shared rule: focus returns to the trigger only when the menu was used with the keyboard and nothing else has taken focus. |
| `className` | `string` | | Merged last on the floating surface; on a phone merged onto the sheet's list (`flex flex-col gap-0.5 overflow-y-auto p-2`). |
| `onEscapeKeyDown`, `onPointerDownOutside`, `onInteractOutside` | handlers | | Also forwarded to the phone sheet, where `preventDefault` keeps it open. |

On a phone, `size`, `scrollable`, `side`, `sideOffset`, `align`, `alignOffset`, `collisionPadding`, `collisionBoundary`, `arrowPadding`, `sticky`, `hideWhenDetached`, `avoidCollisions`, `onOpenAutoFocus`, `onCloseAutoFocus` and `onFocusOutside` are dropped, and the inline `width`, `minWidth` and `maxWidth` are reset to `auto`, `auto` and `none`, which also overrides width classes such as `w-72`. Other attributes (`aria-label`, `data-*`, handlers) land on the list `div`.

### `DropdownMenuItem`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `onSelect` | `(event: Event) => void` | | Runs when chosen. The menu closes unless you call `event.preventDefault()`. |
| `variant` | `"default" \| "destructive"` | `"default"` | `destructive`: red text and a red highlight. |
| `inset` | `boolean` | `false` | 28 px left padding, to line up with checkable rows. |
| `disabled` | `boolean` | `false` | 50 % opacity, skipped by arrow keys, no pointer events. |
| `textValue` | `string` | text content | Typeahead text on a wide window. Dropped on a phone. (Through `ActionMenuItem surface="context"` it also names the row in the native Mac menu; see [Context menu](context-menu.md).) |
| `asChild` | `boolean` | `false` | Render your child (a link) as the row. Wide window only. |
| `role` | `string` | `"menuitem"` | Passed on both layouts. Prefer the checkbox and radio parts to overriding it. |
| `aria-checked` | | | Passed on both layouts. |
| `onFocus`, `onBlur` | `FocusEventHandler<HTMLElement>` | | Passed on both layouts. |
| `onPointerMove`, `onPointerLeave` | handlers | | Run first; the item then keeps focus while the menu closes. Wide window only. |
| `onPointerEnter`, `onKeyDown` | handlers | | Run first, then the last-hovered highlight logic (`useMenuItemHover`). Wide window only. |
| `className` | `string` | | Merged last. |

On a phone the row is a `button` that takes only `role`, `aria-checked`, `disabled`, `inset`, `variant`, `className`, `onFocus`, `onBlur`, `onSelect` and `children`; `onSelect` gets a cancelable `Event("select")`.

### `DropdownMenuCheckboxItem`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `checked` | `boolean \| "indeterminate"` | | `true` shows `Check`, `"indeterminate"` shows `Minus` (`aria-checked="mixed"`). |
| `onCheckedChange` | `(checked: boolean) => void` | | Called with the new value; from `"indeterminate"` it is `true`. |
| `onSelect` | `(event: Event) => void` | | `preventDefault()` keeps the menu open while someone toggles several. |
| `disabled`, `textValue`, `className` | | | As on `DropdownMenuItem`. |

### `DropdownMenuRadioGroup` and `DropdownMenuRadioItem`

| Part | Prop | Type | Effect |
| --- | --- | --- | --- |
| Group | `value`, `onValueChange` | `string`, `(value: string) => void` | The chosen value. On a phone the group is a `div role="radiogroup"` and passes `div` attributes. |
| Item | `value` | `string`, required | This row's value. |
| Item | `onSelect`, `disabled`, `textValue`, `className` | | As on `DropdownMenuItem`. |

### `DropdownMenuLabel`, `DropdownMenuSeparator`, `DropdownMenuGroup`, `DropdownMenuShortcut`

| Part | Extra props | Effect |
| --- | --- | --- |
| `DropdownMenuLabel` | `inset?: boolean` | 28 px left padding. On a phone only `className`, `inset` and `children` are used. |
| `DropdownMenuSeparator` | none | On a phone only `className` is used. |
| `DropdownMenuGroup` | none | `div` attributes on both layouts. |
| `DropdownMenuShortcut` | `span` attributes | Text at the end of a row. |

### Submenus

| Part | Prop | Type | Default | Effect |
| --- | --- | --- | --- | --- |
| `DropdownMenuSub` | `open`, `defaultOpen`, `onOpenChange` | | closed | Submenu state, on both layouts. |
| `DropdownMenuSubTrigger` | `inset`, `disabled`, `textValue`, `className` | | | As on `DropdownMenuItem`. On a phone a `button` with `aria-expanded` and `aria-controls`. |
| `DropdownMenuSubContent` | `size`, `scrollable` | as on content | `"auto"`, `false` | Width and height as on `DropdownMenuContent`. |
| `DropdownMenuSubContent` | `collisionPadding` | `number` | `8` | Radix sub-content props (`sideOffset`, `alignOffset`, `avoidCollisions`, `loop`, and so on) apply on a wide window. On a phone only `className` is used. |

### `ActionMenu*`

All take `surface` (required). None pass other props through.

| Part | Props |
| --- | --- |
| `ActionMenuItem` | `children`, `variant`, `disabled`, `aria-disabled` (keeps the row focusable and normal-looking, for a [Tooltip](tooltip.md) that says why; it does not block `onSelect`, so guard it yourself as `ResourceOverflowMenuItems` does in `packages/shared-ui/src/components/ui/resource/row.tsx:73`; dropped on a phone), `inset`, `icon?: IconName` (drawn first, `aria-hidden`), `shortcut?: string` (drawn last, `aria-hidden`), `textValue`, `href` (wraps the content in `<a href>` and sets `asChild`), `className`, `onSelect`, `onFocus`, `onBlur`, `onPointerEnter`, `onPointerMove`, `onPointerLeave` |
| `ActionMenuCheckboxItem` | `children`, `checked`, `disabled`, `textValue`, `className`, `onCheckedChange`, `onSelect` (it also declares `onFocus`, `onBlur` and the pointer handlers, but drops them) |
| `ActionMenuRadioGroup` | `children`, `value`, `onValueChange` |
| `ActionMenuRadioItem` | `children`, `value` (required), `disabled`, `textValue`, `className`, `onSelect` (same dropped handlers) |
| `ActionMenuSub` | `children` |
| `ActionMenuSubTrigger` | `children`, `icon`, `disabled`, `inset`, `textValue`, `className` |
| `ActionMenuSubContent` | `children`, `className`, `size`, `scrollable`, `aria-label` |
| `ActionMenuShortcut` | `children`, `className` |
| `ActionMenuSeparator` | none |
| `ActionMenuLabel` | `children`, `inset`, `className` |

## Variants and sizes

Surface (`MENU_CONTENT_BASE_CLASS`):

| Property | Floating menu | Phone sheet (under 768 px) |
| --- | --- | --- |
| Width | At least 112 px (`min-w-28`), or the `size` minimum; grows to the longest row | Full width |
| Padding | 5 px (`p-[5px]`) | 8 px (`p-2`), 2 px between rows |
| Radius | 12 px (`rounded-xl`) | 16 px top corners (`rounded-t-2xl`) |
| Fill | `bg-(--material-raised)` (`--popover` at 92 % in light, 94 % in dark) behind `--material-raised-filter` (`blur(30px) saturate(180%)`) | `bg-background`, 1 px `border` |
| Edge and shadow | `shadow-(--material-shadow-raised)`: a 0.5 px inner `--material-line`, a 0.5 px top `--material-highlight` and a `0 10px 28px -8px` drop shadow | none; `bg-black/40` backdrop |
| Text | `text-popover-foreground` | same |
| Layer | `z-50` | `z-50` |

Rows (`MENU_ITEM_BASE_CLASS`, `MENU_COMPACT_ITEM_BASE_CLASS`):

| Where | Row height | Padding | Type |
| --- | --- | --- | --- |
| Floating menu, mouse | 24 px; 27 px with shortcut text | 8 px sides, 4 px top and bottom | `text-sm` (13 px) on a 16 px line, `font-normal` |
| Floating menu, touch (tablet) | 36 px (`pointer-coarse:min-h-9`) | same | 13 px |
| Phone sheet | 44 px (`pointer-coarse:min-h-11`) | 8 px sides, 8 px top and bottom | 15 px |

| Part | Detail |
| --- | --- |
| Row radius, gap | 8 px (`rounded-lg`), 8 px between icon and text |
| Icon | 16 px (`size-4`), does not shrink |
| `inset`, checkable rows | 28 px left padding (`pl-7`); the check sits in a 14 px slot 8 px from the left |
| Check on a phone | On the right, 8 px from the edge, 20 px on a coarse phone (`COARSE_POINTER_CHECK_SLOT_CLASS`); the row has 32 px right padding |
| Label | `text-caption` (11 px) on a 14 px line, `font-semibold`, `text-muted-foreground`, 8 px sides, 4 px top, 2 px bottom; 6 px top and bottom on a phone |
| Separator | `--hairline` tall (1 px; 0.5 px on 2x screens), `bg-border-hairline`, 8 px sides, 5 px above and below; on a phone an `hr` 1 px tall, 4 px above and below |
| Shortcut | `text-sm`, `tabular-nums`, `text-subtle-foreground`, 16 px left padding, pushed right (`ml-auto`); hidden on a coarse phone |
| Submenu chevron | 16 px `ChevronRight` at the row's end; on a phone it turns 90° when open |
| Submenu on a phone | Indented 16 px (`pl-4`) under its row |

`variant`:

| Variant | Rest | Highlighted (floating) | Focused / pressed (phone) |
| --- | --- | --- | --- |
| `default` | `text-popover-foreground` | `bg-(--system-accent)`, `text-(--system-accent-foreground)`; icons and shortcut take the text colour | `bg-state-hover` / `bg-state-active`, `text-foreground` |
| `destructive` | `text-destructive-text` | `bg-destructive`, `text-destructive-foreground` | `bg-destructive/15` / `bg-destructive/20`, `text-destructive-text` |

`--system-accent` is `--primary` in light, ink at 50 % in dark, the person's macOS accent when the desktop app sets `html[data-system-accent]`, and ink at 60 % while the window is not focused.

## States

| State | How it looks | Driven by |
| --- | --- | --- |
| Opening | Fades in, scales from 0.97 and slides 4 px from the trigger side over `--motion-duration-fast` (150 ms), from the Radix transform origin (`FLOATING_MENU_MOTION`). Submenus only fade (`FLOATING_FADE_MOTION`). The phone sheet slides up over 240 ms | `data-state="open"`, `data-side` |
| Closing | Fades out over `--motion-duration-fast` (150 ms); with reduced motion every entrance and exit is a fade only | `data-state="closed"` |
| Highlighted | Accent fill (table above) | Radix `data-highlighted`, `:focus`, or `data-last-hovered`: the last row under the pointer keeps the fill when the pointer leaves the menu; an arrow, Home, End or Page key clears it (`menu-item-hover`) |
| Pressed | No scale while open (`LIST_HOVER_TRANSITION`) | |
| Checked | `Check` (14 px) in the slot; `Minus` for indeterminate | `checked`, radio `value` |
| Submenu open | The sub-trigger keeps the accent fill | `data-state="open"` |
| Disabled | 50 % opacity, no pointer events, skipped by arrow keys | `disabled` (`data-disabled`) |
| Trigger open | A ghost Button trigger shows `bg-state-active` | `data-state="open"` on the trigger |

Forced colours: the highlighted row gets `Highlight` and `HighlightText`, and the surface a 1 px `CanvasText` outline. With reduced transparency or more contrast the surface is the opaque `--popover` with no blur.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Return, Space or ArrowDown | On the trigger, opens the menu and focuses the first row. |
| ArrowUp, ArrowDown | Moves between rows, skipping disabled ones. No wrap unless `loop`. |
| Home or PageUp, End or PageDown | Jumps to the first or last row. |
| A letter | Jumps to the next row that starts with it (`textValue` or the text). Letters typed within 1 s build one search. |
| Return or Space | Runs the focused row. On a sub-trigger, opens the submenu. |
| ArrowRight, ArrowLeft | Opens a submenu, closes it (reversed with `dir="rtl"`). A submenu also opens when the pointer rests on its row for 100 ms. |
| Esc | Closes the menu; focus returns to the trigger after keyboard use. |
| Tab | Does nothing inside the menu. |

On a phone the rows are plain buttons: Tab and Shift+Tab move between them inside the sheet, Esc closes it, and arrow keys, Home, End and typeahead do nothing.

- Floating: the trigger has `aria-haspopup="menu"`, `aria-expanded` and `aria-controls`. The surface is `role="menu"` labelled by the trigger. Rows are `menuitem`, `menuitemcheckbox` or `menuitemradio` with `aria-checked`; separators are `role="separator"`.
- Phone: the trigger is a `button` with `aria-expanded`, `aria-haspopup="menu"` and `data-state`. The sheet is `role="dialog"` with `aria-modal`, named by `mobileTitle`. Rows are `button` elements with the same roles; radio groups are `role="radiogroup"` and groups `role="group"`.
- An icon-only trigger needs `aria-label`. Mark row icons `aria-hidden="true"` (`ActionMenuItem` does).
- `DropdownMenuShortcut` is text; it does not bind the key. `ActionMenuItem` hides it from screen readers.

## Touch and phones

- Below 768 px wide (or inside `CompactViewportOverrideProvider`) the menu is a bottom sheet with a 32 px drag handle, at most 92 % of the screen tall. A tap on the backdrop, Esc, dragging down a quarter of the sheet or faster than 450 px/s, or choosing a row closes it. The sheet takes focus, traps Tab and returns focus on close.
- The sheet's content renders two animation frames after the first open (120 ms fallback) and stays mounted after.
- On a phone each part renders its own element and passes only the props listed in Props. Caller `aria-label`, `aria-disabled`, `title`, `data-*`, `asChild`, `textValue` and handlers other than `onFocus`, `onBlur` and `onSelect` on items, checkbox and radio items, labels and separators are dropped.
- Shortcut text is hidden on a coarse phone. Checks move to the right edge.
- Submenus open in place, under their row, and choosing a row in one closes the whole sheet.
- A tablet (coarse pointer, 768 px or wider) gets the floating menu with 36 px rows.
- The trigger never takes focus or selects text on press, and it blurs a focused text field first, so the on-screen keyboard drops before the sheet rises.
- The mobile app (`apps/mobile`) cannot use it.

## Rules

- Do set `mobileTitle` on every `DropdownMenuContent`; it is the sheet's only name on a phone.
- Do set width with `size` and long lists with `scrollable`, not `className`.
- Do use `DropdownMenuCheckboxItem` and `DropdownMenuRadioGroup`/`DropdownMenuRadioItem` for state. Don't set `role="menuitemradio"` and draw your own check.
- Do call `event.preventDefault()` in `onSelect` to keep the menu open while someone changes several options.
- Do put a destructive row last, after a separator, with `variant="destructive"`.
- Do write a list once with `ActionMenu*` when it also opens on right-click, as a component that takes `surface`.
- Do keep children mounted; don't gate them on `open` (DESIGN.md "Keep content during exits"). Reset view state when it opens.
- Don't nest submenus more than one level.
- `className` on the content may cap the width (`max-w-72`), set `w-max`, or match the trigger (`min-w-[var(--radix-dropdown-menu-trigger-width)]`). `className` on a row may truncate (`min-w-0`, a `truncate` span). Neither may change padding, radius, fill, shadow, row height, type size or highlight colours.

## Tokens it uses

Colour: `--material-raised` (from `--popover`), `popover-foreground`, `--system-accent`, `--system-accent-foreground`, `destructive`, `destructive-foreground`, `destructive-text`, `muted-foreground`, `subtle-foreground`, `border-hairline`, `state-hover`, `state-active`, `background`, `border`. Material: `--material-raised-filter`, `--material-shadow-raised`. Size: `--hairline`, `rounded-xl` (12 px), `rounded-lg` (8 px). Type: `text-sm`, `text-caption`. Motion: `FLOATING_MENU_MOTION`, `FLOATING_FADE_MOTION`, `LIST_HOVER_TRANSITION`, `DISCLOSURE_CHEVRON_TRANSITION`, `--motion-duration-fast`, `--motion-duration-sheet`. Focus on phone rows: `INSET_FOCUS_RING_CLASS`. See [Color](../foundations/color.md), [Elevation](../foundations/elevation.md), [Size and shape](../foundations/size-and-shape.md), [Type](../foundations/type.md), [States](../foundations/states.md), [Motion](../foundations/motion.md), [Layers](../foundations/layers.md), [Focus](../foundations/focus.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

Counts are from 17 December 2026 and leave out tests and stories. Family [`menus-and-popovers`](../migration/menus-and-popovers.md).

**A hand-built menu.** A Popover or `div` with `role="menu"` and its own arrow-key handling (`querySelectorAll('[role="menuitem…"]')`), or a `<details>` menu. 4 sites.

| Site | What it does |
| --- | --- |
| `apps/app/src/views/thread-detail/PaneTabStrip.tsx:632` | `role="menu"` list with hand-written arrow keys |
| `apps/app/src/views/thread-detail/PaneMaximizeButton.tsx:201` | `PopoverContent role="menu"` opened on hover |
| `apps/app/src/components/sidebar/AccountCard.tsx:449` | Inline Theme list of `menuitemradio` buttons |
| `standalone-plugins/project-actions/bar-view.tsx:471` | `<details className="pa-menu">` with `.pa-popover` |

**A role override with a hand-drawn check.** `DropdownMenuItem` with `role="menuitemradio"` or `"menuitemcheckbox"`, `aria-checked` and a `Check` icon in a `span`. Regex: `<(?:DropdownMenuItem|ContextMenuItem|ActionMenuItem)\b[^>]*?role="menuitem(?:radio|checkbox)"`. 5 sites: `apps/app/src/components/thread/ThreadLifecycleFilter.tsx:31` (also sets `title`, lost on phones), `apps/app/src/components/promptbox/PromptBoxActionsMenu.tsx:325`, `apps/app/src/components/commands/PaletteThreadViewMenu.tsx:124` (also sets `aria-label`, lost on phones), `packages/shared-ui/src/components/ui/resource/toolbar.tsx:763`, `:791`.

**Width or scroll set by `className`.** `DropdownMenuContent` with `min-w-*`, `w-*` or `max-h-* overflow-y-auto`. `min-w-40`, `min-w-44` and `min-w-52` are `size="compact"`, `"default"` and `"wide"`; `max-h-72 overflow-y-auto` is `scrollable`. Regex: `<DropdownMenuContent\b[^>]*className="[^"]*\b(?:min-w-|w-\d|w-\[|max-h-)`. 21 in 18 files, for example `plugins/tasks/views/list/filter-bar.tsx:66`, `:93`, `apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx:90`, `plugins/tasks/views/list/property-menus.tsx:232` (`min-w-52`), `standalone-plugins/workspace-github/components/inspector.tsx:1157` (`max-h-72 w-56 overflow-y-auto`), `apps/app/src/components/dialogs/ProjectPathDialog.tsx:390` (`max-h-72 min-w-48 overflow-y-auto`), `plugins/account-pool/app.tsx:948` (`w-64`), `packages/shared-ui/src/components/ui/resource/toolbar.tsx:991` (`min-w-40 w-max`). The regex misses `resource/toolbar.tsx:604`, `:676` and `:896`, which set `min-w-44`, `min-w-40` or `w-max max-w-64` through `cn()` and also change the padding (`md:p-0.5 pointer-fine:p-0.5`).

**No `mobileTitle`.** `DropdownMenuContent` without it, so every such sheet is announced as "Menu". Regex: `<DropdownMenuContent\b(?![^>]*mobileTitle)[^>]*>`. 40 of 67 in 31 files, for example `apps/app/src/components/sidebar/SidebarListHeader.tsx:263`, `apps/app/src/components/project/ProjectActionsMenu.tsx:252`, `plugins/tasks/views/work/menu.tsx:122`, `standalone-plugins/branch-tree/app.tsx:143`, `standalone-plugins/chat-groups/app.tsx:498`.

Leave alone: `packages/plugin-sdk/src/testing/app.tsx:694` (a test harness) and selectors that only look for `[role="menu"]`.

## Example

```tsx
import { Button } from "@omnyo/shared-ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import { Icon } from "@omnyo/shared-ui/icon";

export function ThreadActionsMenu(props: { onRename: () => void; onDelete: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon" aria-label="Thread actions">
          <Icon name="MoreHorizontal" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" mobileTitle="Thread actions">
        <DropdownMenuItem onSelect={props.onRename}>
          <Icon name="Edit" aria-hidden="true" />
          Rename
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={props.onDelete}>
          <Icon name="Trash2" aria-hidden="true" />
          Delete thread
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
```

## Open questions

- On a phone, items, checkbox and radio items, labels and separators render their own element and drop caller DOM props (`aria-label`, `aria-disabled`, `title`, `data-*`, `asChild`; `dropdown-menu.tsx:198-225`). So `PaletteThreadViewMenu.tsx:124` loses its `aria-label`, `ThreadLifecycleFilter.tsx:31` its `title`, and a `ResourceOverflowMenuItems` row with a disabled reason is announced as enabled. **Until decided:** name every row by its visible text, use `disabled` rather than `aria-disabled` where the row must read as unavailable on a phone, and put nothing a phone needs in `title` or `data-*`.
- `ActionMenuItem` with `href` wraps its content in `<a>` and sets `asChild` (`action-menu-items.tsx:167-191`); on a phone `asChild` is dropped, so the link sits inside a `<button>`. No caller passes `href` today. **Until decided:** don't pass `href`; navigate in `onSelect`.
- The phone sheet holds `role="menuitem"` buttons with no `role="menu"` around them; the sheet itself is a `role="dialog"` (`ResponsiveDrawerShell`). **Until decided:** add nothing; don't set `role` on `DropdownMenuContent` yourself.
- `ActionMenuCheckboxItem` and `ActionMenuRadioItem` declare `onFocus`, `onBlur` and pointer handlers but never pass them on (`action-menu-items.tsx:207-237`), and `ActionMenuSub` takes no `open` (`:291`). **Until decided:** drive those rows through `onCheckedChange` and `onSelect` only; for a submenu you must control, use `DropdownMenuSub` or `ContextMenuSub` directly.
- The phone trigger drops a caller's `onMouseDown` (`responsive-overlay.tsx:442-455`; only the desktop trigger calls it). **Until decided:** use `onPointerDown` or `onClick` on a menu trigger, never `onMouseDown`.
- `size` stops at `wide`, 208 px (`menu-styles.ts:8-13`), but 11 contents set wider fixed widths (`w-56` to `w-72`, `min-w-56` to `min-w-64`). **Until decided:** leave those 11 as they are; in new menus use `size`, and `w-max` with a `max-w-*` cap when the rows need more room.
- Some settings pages use this menu as a value picker (`ChoiceDropdownSetting.tsx:75`, `AppearanceSettingsPage.tsx:222`, `:299`, `:367`), while the catalog says "Choosing a value in a form: use Select". **Until decided:** leave those four as they are; build a new value picker with [Select](select.md).
