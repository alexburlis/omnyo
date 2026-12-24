# States

Show hover, press, focus, selection and errors the same way everywhere. Hover
and pressed are translucent ink layers (`--state-hover`, `--state-active`), so
one step reads the same on the page, a card or a recessed well. Selection is
neutral until a list has keyboard focus, then it takes the system accent.
Text on a filled state steps up a tier by itself. Shared components already
draw every state; this page is for your own row or tile, and for knowing what
a migrated control will look like. Focus rings are on [Focus](./focus.md),
timing on [Motion](./motion.md), and touch sizes on [Touch](./touch.md).

| | |
| --- | --- |
| Source | [`theme.css`](../../../apps/app/src/components/ui/theme.css): state tokens in the light (842–1185) and dark (1187–1478) blocks, sidebar row states (lines 625–758), on-fill text lists (1480–1733), window accent (1751–1765), contrast (1798–1844), forced colours (1848–1908); [`app.css`](../../../apps/app/src/app.css) selected row (line 384), focused selection (2363–2382) and its contrast edge (2383–2387); [`platform-behavior.css`](../../../apps/app/src/platform-behavior.css) line 99 |
| Catalog | Foundations → States (`foundations--states`), page [`theme.stories.tsx`](../../../apps/app/src/components/ui/theme.stories.tsx) |
| Tests | [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts), [`text-tier-guard.test.ts`](../../../apps/app/src/components/ui/text-tier-guard.test.ts), [`app.css.test.ts`](../../../apps/app/src/app.css.test.ts), [`platform-behavior.test.tsx`](../../../apps/app/src/platform-behavior.test.tsx) |

Notation as on [Color](./color.md#how-to-read-the-values).

## State tokens

| Token | Tailwind utility | Light | Dark | Use for |
| --- | --- | --- | --- | --- |
| `--state-hover` | `bg-state-hover` | ink 5.9% α | ink 13.8% α | Hover on rows, tiles, icon buttons; focus in compact menus; the resting fill of neutral badges (`StatusBadge` success, pending and neutral; `MetaChip` neutral). 248 `hover:bg-state-hover` uses. |
| `--state-active` | `bg-state-active` | ink 11.8% α | ink 22.5% α | Pressed; an open menu trigger; a neutral selected row (`ListRow`); a pressed ghost `Button` (`aria-pressed:bg-state-active`); a drag target; the hover of `Button variant="soft"` (which rests on `bg-state-hover`). Always stronger than hover (guarded). |
| `--surface-selected` | `bg-surface-selected` | `color-mix(in oklab, var(--primary) 16%, transparent)` | primary 12% | An accent-tinted selection: a chosen tile (`QuestionForm` options, with `border-surface-selected-border` and `shadow-[inset_0_0_0_0.5px_var(--surface-selected-border)]`; MCP elicitation choices; Decision view options), text selection in the prompt editor (`.ProseMirror ::selection`, `app.css` line 417), `Skeleton`. Plugins also use it for selected rows (`tasks` work list and slip, `team-chat` search). No shared toggle uses it: `Toggle` turns on with `bg-accent`, a ghost `Button` presses with `bg-state-active`. |
| `--surface-selected-border` | `border-surface-selected-border` | primary 35% | primary 35% | The edge of a `--surface-selected` tile. |
| `--sidebar-selected` | none (`bg-(--sidebar-selected)`) | ink 9% α | ink 10% α | The neutral selected sidebar row, painted as a background image by `.omnyo-sidebar-selected-row`. |
| `--omnyo-sidebar-open-in-split-background` | none | `color-mix(in oklch, var(--sidebar-accent) 50%, var(--omnyo-sidebar-shield))` | same | Set on `.omnyo-sidebar-open-in-split-row`: a chat already open in another pane. Opaque so sticky rows hide what scrolls under them. |

Both state layers are translucent ink. Over the canvas they equal an opaque
ink-over-canvas mix; on a card or popover they composite for real contrast.

## Every state at a glance

| State | How it looks | What draws it |
| --- | --- | --- |
| Rest | The component's own fill or none | Component |
| Hover (controls) | `--state-hover`, or the variant's own hover (`bg-control-primary-hover`, `hover:bg-muted` on secondary, `hover:bg-state-active` on soft, `hover:bg-destructive/90` on destructive), over 150 ms | `hover:bg-state-hover` with `CONTROL_HOVER_TRANSITION` (`transition-colors duration-(--motion-duration-fast)`); `Button` uses `CONTROL_PRESS_TRANSITION`, which also times `scale` |
| Hover (rows) | `--state-hover`, instantly | `hover:bg-state-hover` with `LIST_HOVER_TRANSITION` (`transition-none motion-safe:active:not-data-[state=open]:scale-100`) |
| Hover (macOS sidebar rows) | No fill: `html[data-desktop-platform="macos"] .omnyo-sidebar-interactive-row:hover:not(:has([data-state="open"]))` sets `background-color: transparent; color: inherit` | `platform-behavior.css` |
| Pressed, fine pointer | `--state-active` painted as a `background-image` over the existing fill, instantly, no scale | `CONTROL_PRESS_FEEDBACK` (`pointer-fine:active:not-data-[state=open]:bg-[image:linear-gradient(var(--state-active),var(--state-active))]`) |
| Pressed, coarse pointer | Scale to 0.97 when motion is allowed | the same constant: `pointer-coarse:motion-safe:active:not-data-[state=open]:scale-[0.97]` |
| Pressed (rows, menu items) | `active:bg-state-active` | `ListRow`, `MENU_COMPACT_ITEM_BASE_CLASS` |
| Focus | Ring, keyboard only | [Focus](./focus.md) |
| Open (a trigger whose menu is open) | `data-[state=open]:bg-state-active` | `SIDEBAR_CONTROL_STATE_CLASS`, buttons |
| Selected, neutral | `bg-state-active` on a list row (`aria-current="page"` or `"true"`); `--sidebar-selected` on a sidebar row | [List row](../components/list-row.md), `SIDEBAR_ROW_SELECTED_STATE_CLASS` |
| Selected, list focused | Solid `--system-selection` with `--system-selection-foreground` text and icons, while `[data-sidebar="content"]` has focus in a focused window | `app.css` lines 2363–2382 |
| Selected, accent tile | `bg-surface-selected` with `border-surface-selected-border` | `QuestionForm` option tiles, your tile |
| Pressed toggle | `Toggle` uses `bg-accent text-accent-foreground` over `--motion-duration-toggle` (140 ms). A ghost `Button` uses `aria-pressed:bg-state-active`. | [Toggle group](../components/toggle-group.md), [Button](../components/button.md) |
| Highlighted menu item | Solid `--system-accent` with `--system-accent-foreground`; destructive items solid `--destructive` | `MENU_ITEM_NEUTRAL_STATE_CLASS`, `MENU_ITEM_DESTRUCTIVE_STATE_CLASS` |
| Checked | Fill and border use `--system-accent`, the mark uses `--system-accent-foreground` and an unchecked switch uses `bg-input`. Fill, mark and thumb change together over `--motion-duration-toggle` (140 ms). | [Checkbox](../components/checkbox.md), [Radio group](../components/radio-group.md), [Switch](../components/switch.md) |
| Disabled | `opacity-50`; buttons ignore the pointer; fields show `cursor-not-allowed` | `disabled:opacity-50` in every shared control |
| Read-only field | Recessed fill and a faint edge, full-contrast text | `FIELD_READ_ONLY_CLASS` ([Focus](./focus.md)) |
| Invalid | Red border from `aria-invalid`; message in `text-destructive-text` | `FIELD_INVALID_CLASS` ([Focus](./focus.md)) |
| Drag target | `FileDropZone`: `data-[dragging=true]:bg-state-active data-[dragging=true]:border-foreground/50`. Sidebar section: `bg-sidebar-accent/45 ring-sidebar-ring/80` (`bg-sidebar-accent/25 ring-muted-foreground/40` when the drop changes nothing) | [File drop zone](../components/file-drop-zone.md); `SIDEBAR_SECTION_DROP_TARGET_CLASS` |
| Revealed on hover | Hidden at rest, shown on row hover or focus; always shown where the device cannot hover | `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS`, the sidebar hover-actions classes below |

## Text on a fill

`theme.css` holds two zero-specificity `:where(...)` lists (lines 1480–1733).
Inside a matching element, the text tiers step up:

| List | Matches | Sets |
| --- | --- | --- |
| Normal | Elements whose `class` contains a listed tint utility: `bg-muted`, `bg-secondary`, `bg-accent`, `bg-sidebar`, `bg-sidebar-accent`, `bg-state-hover`, `bg-surface-*`, `bg-popover`, `bg-(--material-raised)`, `bg-(--rail-track)`, `bg-(--window-backdrop)`, and each opacity form in use (`bg-warning/10`, `bg-destructive/10`, `bg-success/12`, `bg-timeline-accent/7`, `bg-background/80` and so on); `[data-on-fill]`; `.omnyo-sidebar-selected-row`; `[data-highlighted]`; `[data-last-hovered]`; `[data-selected="true"]`; `[aria-selected="true"]`; a few named `group-hover:` and `has-[…]:` forms (`has-[:focus-visible]:bg-state-hover`, the two `has-[…]:bg-sidebar-accent` forms of `SIDEBAR_ROW_ACCENT_STATE_CLASS`); and any `hover:`, `focus:`, `focus-visible:`, `focus-within:`, `active:`, `aria-pressed:`, `aria-expanded:`, `aria-[current=page]:`, `data-[highlighted]:`, `data-[last-hovered]:`, `data-[state=open\|on\|active\|selected\|unchecked]:`, `data-[editing=true]:`, `data-[dragging…]:`, `data-[range-middle=true]:`, `disabled:` or `open:` `bg-` variant while that state is true | `--muted-foreground: var(--muted-foreground-on-fill)`, `--subtle-foreground: var(--subtle-foreground-on-fill)` |
| Strong | `bg-state-active`, `bg-(--state-active)` and `bg-surface-selected` at rest and in every state variant (`hover:`, `focus…:`, `active:`, `aria-pressed:`, `aria-expanded:`, `data-[state=open\|on\|selected\|active]:`, `data-[dragging=true]:`); `group-hover:bg-state-active`; `data-dragging:bg-state-active`; `aria-[current=page]:bg-state-active` (not `aria-[current=true]:`); `[data-on-fill="strong"]` | both tiers set to `var(--muted-foreground-on-fill)` |
| Press (inside `@media (pointer: fine)`) | An element with `CONTROL_PRESS_FEEDBACK` while `:active` and not open | as Strong |

Because the lists use `:where`, any colour a component sets on purpose wins.
For your own surface:

- In TSX, use one of the listed utilities, or add `data-on-fill` (or
  `data-on-fill="strong"` on a pressed-strength fill).
- In plugin CSS, redeclare the tiers on the filled element:
  `--muted-foreground: var(--muted-foreground-on-fill); --subtle-foreground: var(--subtle-foreground-on-fill);`.
  `text-tier-guard.test.ts` requires this in seven plugin stylesheets; six
  have it, `standalone-plugins/state-machines/app.css` does not (see Open
  questions).
- A new opacity form (`bg-warning/12`) is not matched until it is added to the
  list. The guard fails when a committed tint utility or state variant is
  missing.

## Window, contrast, forced colours and palettes

| Condition | Changes |
| --- | --- |
| `html[data-window-focused="false"]` (macOS, inactive window) | `--system-selection: var(--sidebar-selected)`, `--system-selection-foreground: var(--sidebar-foreground)`, `--system-accent` ink 60% with `--system-accent-foreground: var(--canvas)`, `--ring: var(--primary)`, `--chrome-foreground: var(--subtle-foreground)`. The focused-list selection turns neutral. |
| `html[data-system-accent]` (macOS accent) | `--system-accent`, `--system-selection` and `--ring` take the user's colours, with `#ffffff` text on both; see [Color](./color.md#accent-and-selection). The inactive-window rule comes later in `theme.css` and wins. |
| `prefers-contrast: more`, light | `--state-hover` ink 10% α, `--state-active` ink 18% α |
| `prefers-contrast: more`, dark | `--state-hover` ink 18% α, `--state-active` ink 28% α |
| `prefers-contrast: more`, both | The selected sidebar row gets `box-shadow: inset 0 0 0 1px var(--card-edge)` (`app.css`). Segmented and nav-strip thumbs get `outline: 1px solid var(--input)`, offset −1 px; the active tab and switches get it while they are not `:focus-visible`. |
| Coarse pointer | Press scales instead of darkening (`CONTROL_PRESS_FEEDBACK`). Under `@media (hover: none)` hover-only actions are hidden or shown; see below. Sizes are on [Touch](./touch.md). |
| Palettes | `--surface-selected` follows each palette's `--primary`, so it is a hue in Nord, Dracula, Solarized, Gruvbox and Catppuccin and near-grey in the default palette. Hover and active follow `--ink`. |

### Forced colours

Fills do not paint in forced colours, so `theme.css` lines 1848–1908 redraw
state with system colours:

| Selector | Paints |
| --- | --- |
| `[data-highlighted]`, `[aria-selected="true"]` | `background: Highlight; color: HighlightText` (children too); a `nav-badge` or `kbd` inside goes back to `Canvas` / `CanvasText` |
| `[role="switch"][aria-checked="true"]`, `[role="checkbox"]:not([aria-checked="false"])`, `[role="radio"][data-state="checked"]`, `[data-slot="progress-fill"]`, `[data-slot="nav-strip-thumb"]`, `[data-slot="segmented-indicator"]` | `background: Highlight; color: HighlightText` |
| `[data-slot="switch-thumb"]` | `CanvasText`; `HighlightText` when the switch is on. `[data-slot="radio-dot"]`: `HighlightText`. |
| The radio after a segmented indicator, when checked | `color: HighlightText` |
| `[data-radix-popper-content-wrapper] > *`, `[data-slot="progress"]`, switches and sliders without focus | `outline: 1px solid CanvasText`, offset −1 px |
| Focus rings | `--ring` becomes `Highlight` ([Color](./color.md#lines)) |

A state that only a fill shows disappears in forced colours. Give it a border,
an outline, `aria-selected`, `data-highlighted` or one of the slots above.

## Class tokens: `menu-styles`

[`menu-styles.ts`](../../../packages/shared-ui/src/components/ui/menu-styles.ts),
imported by 37 files outside `shared-ui` and 7 inside it. App import
`@omnyo/shared-ui/menu-styles`, plugin import `@/components/ui/menu-styles`,
standalone plugins install
[`menu-styles.json`](../../../packages/plugin-registry/r/menu-styles.json).
[Dropdown menu](../components/dropdown-menu.md),
[Context menu](../components/context-menu.md), [Select](../components/select.md),
[Command](../components/command.md), `menubar`, `native-context-menu` and
`action-menu-items` are built from it.

| Export | Kind | Value or effect |
| --- | --- | --- |
| `MENU_CONTENT_BASE_CLASS` | string | `min-w-28 overflow-hidden rounded-xl omnyo-glass-popover p-[5px] text-popover-foreground` |
| `MENU_CONTENT_SIZE_CLASSES` | object | `auto: ""`, `compact: "min-w-40"`, `default: "min-w-44"`, `wide: "min-w-52"` |
| `MenuContentSize` | type | `"auto" \| "compact" \| "default" \| "wide"` |
| `MENU_CONTENT_SCROLLABLE_CLASS` | string | `max-h-[min(24rem,calc(100vh-2rem))] overflow-y-auto` |
| `MENU_ITEM_BASE_CLASS` | string | `group/menu-item relative flex cursor-default select-none items-center gap-2 rounded-lg px-2 py-1 pointer-coarse:min-h-9 text-sm leading-4 font-normal outline-none`, `data-[disabled]:pointer-events-none data-[disabled]:opacity-50`, icons `size-4 shrink-0`, icons take `text-current` when focused, last-hovered, highlighted or open; plus `LIST_HOVER_TRANSITION` |
| `MENU_COMPACT_ITEM_BASE_CLASS` | string | The phone menu item: `relative flex w-full cursor-default select-none items-center gap-2 rounded-lg px-2 py-1 pointer-coarse:min-h-11 max-md:pointer-coarse:py-2 text-left text-sm leading-4 focus:bg-state-hover focus:text-foreground active:bg-state-active active:text-foreground`, disabled at 50%, icons `size-4 shrink-0`, plus `INSET_FOCUS_RING_CLASS` and `LIST_HOVER_TRANSITION` |
| `MENU_COMPACT_CHECKABLE_ITEM_BASE_CLASS` | string | As the compact item with `pl-2 pr-8` for the check, but no `gap-2` and no icon sizing |
| `MENU_COMPACT_LABEL_BASE_CLASS` | string | `px-2 pt-1 pb-0.5 max-md:pointer-coarse:py-1.5 text-caption leading-[14px] font-semibold text-muted-foreground` |
| `MENU_COMPACT_SEPARATOR_BASE_CLASS` | string | `mx-2 my-1 h-px border-0 bg-border-hairline` |
| `MENU_ITEM_NEUTRAL_STATE_CLASS` | string | `focus:`, `data-[last-hovered]:` and `data-[highlighted]:` set `bg-(--system-accent)` and `text-(--system-accent-foreground)` |
| `MENU_ITEM_DESTRUCTIVE_STATE_CLASS` | string | `text-destructive-text`; the same three states set `bg-destructive text-destructive-foreground` |
| `MENU_ITEM_DESTRUCTIVE_TOUCH_CLASS` | string | `text-destructive-text focus:bg-destructive/15 focus:text-destructive-text active:bg-destructive/20 active:text-destructive-text` |
| `MENU_SUB_TRIGGER_BASE_CLASS` | string | item + neutral state + `data-[state=open]:bg-(--system-accent) data-[state=open]:text-(--system-accent-foreground)` |
| `MENU_CHECKBOX_ITEM_BASE_CLASS` | string | item + neutral state + `pl-7 pr-2` |
| `MENU_RADIO_ITEM_BASE_CLASS` | string | Same value as the checkbox item |
| `MENU_INDICATOR_SLOT_CLASS` | string | `absolute left-2 flex size-3.5 items-center justify-center` |
| `MENU_LABEL_BASE_CLASS` | string | `px-2 pt-1 pb-0.5 text-caption leading-[14px] font-semibold text-muted-foreground` |
| `MENU_LABEL_TRUNCATE_CLASS` | string | `max-w-56 truncate` |
| `MENU_HINT_LABEL_CLASS` | string | `max-w-56 px-2 py-1 text-xs font-normal text-muted-foreground` |
| `MENU_SEPARATOR_BASE_CLASS` | string | `mx-2 my-[5px] h-(--hairline) bg-border-hairline` |
| `MENU_SHORTCUT_BASE_CLASS` | string | `ml-auto pl-4 max-md:pointer-coarse:hidden text-sm tracking-normal tabular-nums text-subtle-foreground`; `text-current` when the item is focused, last-hovered, highlighted, open or selected |
| `truncateMenuLabel(text, maxLength = 110)` | function | Collapses whitespace and trims; a longer label is cut to `max(1, maxLength - 1)` characters, trimmed at the end, plus `…`, so native macOS menus (1–120 characters) accept the title |
| `preventSecondaryPointerUp(caller?)` | function | Returns a pointer-up handler that calls `caller` and then `preventDefault()` for any button but the primary one |

## Class tokens: `sidebar-row-classes`

[`sidebar-row-classes.ts`](../../../packages/shared-ui/src/components/ui/sidebar-row-classes.ts).
App import `@omnyo/shared-ui/sidebar-row-classes`, plugin import
`@/components/ui/sidebar-row-classes`, standalone plugins install
[`sidebar-row-classes.json`](../../../packages/plugin-registry/r/sidebar-row-classes.json).
App importers: `RootComposeStartingChats`, `PluginSidebarFooterItems`,
`SectionSidebar`, `SidebarHeaderActions`, `PluginSidebarEntry`,
`ThreadStatusGlyph`; inside `shared-ui`, `inline-rename-editor`.

| Export | Kind | Value or effect |
| --- | --- | --- |
| `SIDEBAR_ROW_BASE_CLASS` | string | `flex w-full items-center gap-2 rounded-row pr-0 text-sm` + `LIST_HOVER_TRANSITION` |
| `SIDEBAR_ROW_LEAD_SLOT_CLASS` | string | `pointer-events-none relative inline-flex size-4 shrink-0 items-center justify-center` |
| `SIDEBAR_ROW_GLYPH_SLOT_CLASS` | string | `inline-flex shrink-0 items-center justify-center text-subtle-foreground` |
| `SIDEBAR_STATUS_ICON_CLASS` | string | `size-4` |
| `SIDEBAR_STATUS_GLYPH_BOX_CLASS` | string | `h-4 w-4` |
| `SIDEBAR_WORKING_STATUS_COLOR_CLASS` | string | `text-muted-foreground` (ink in the sidebar, per `DESIGN.md` Status marks) |
| `SIDEBAR_SUCCESS_STATUS_COLOR_CLASS` | string | `text-muted-foreground` |
| `SIDEBAR_SUCCESS_STATUS_DOT_CLASS` | string | `size-2 rounded-full bg-success max-md:pointer-coarse:size-2.5` |
| `SIDEBAR_STANDARD_ROW_PADDING_CLASS` | string | `pl-2` |
| `SIDEBAR_ROW_TEXT_CLASS` | string | `text-sidebar-foreground` |
| `SIDEBAR_GROUP_TEXT_CLASS` | string | `text-muted-foreground` |
| `SIDEBAR_CONTROL_TONE_CLASS` | string | `text-subtle-foreground hover:text-muted-foreground data-[state=open]:text-muted-foreground` |
| `SIDEBAR_CONTROL_STATE_CLASS` | string | tone + `hover:bg-state-hover active:bg-state-active data-[state=open]:bg-state-active data-[state=open]:hover:bg-state-active` |
| `SIDEBAR_CONTROL_BUTTON_CLASS` | string | `COARSE_POINTER_ROW_ACTION_SIZE_CLASS` + state + `relative m-0 shrink-0 rounded-md p-0 outline-none` |
| `SIDEBAR_CONTROL_PRIMARY_BUTTON_CLASS` | string | `h-7 w-7 max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-8` + state + base |
| `SIDEBAR_CONTROL_PAIR_GAP_CLASS` | string | `gap-0.5 max-md:pointer-coarse:gap-0` |
| `SIDEBAR_CONTROL_PAIR_SIZE_CLASS` | string | `h-7 w-[3.625rem] max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-[4.25rem]` |
| `getSidebarThreadRowPaddingLeft(depth)` | function | `4 + depth × 24` px |
| `getSidebarThreadGroupLineLeft(depth)` | function | row padding + 8 px (the centre of the 16 px lead slot) |
| `SIDEBAR_ROW_INTERACTIVE_STATE_CLASS` | string | `omnyo-sidebar-interactive-row text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground` |
| `SIDEBAR_ROW_ACCENT_STATE_CLASS` | string | `omnyo-sidebar-accent-row has-[[data-state=open]]:bg-sidebar-accent has-[[data-sidebar-rename-anchor]:focus-visible]:bg-sidebar-accent` |
| `SIDEBAR_ROW_SELECTED_STATE_CLASS` | string | `omnyo-sidebar-selected-row text-sidebar-foreground` |
| `SIDEBAR_ROW_OPEN_IN_SPLIT_STATE_CLASS` | string | `omnyo-sidebar-open-in-split-row` |
| `SIDEBAR_SECTION_DROP_TARGET_CLASS` | string | `pointer-events-none absolute -inset-x-1 -inset-y-0.5 z-[70] rounded-row ring-1 ring-inset bg-sidebar-accent/45 ring-sidebar-ring/80` |
| `SIDEBAR_SECTION_DROP_TARGET_UNCHANGED_CLASS` | string | the same base with `bg-sidebar-accent/25 ring-muted-foreground/40` (a drop that changes nothing) |
| `PROJECT_LIST_ACTION_BUTTON_CLASS` | string | row base + `pl-2` + interactive state + `COARSE_POINTER_ROW_HEIGHT_CLASS` + `INSET_FOCUS_RING_CLASS` + `min-w-0 justify-start overflow-hidden font-normal disabled:cursor-default disabled:opacity-70 max-md:pointer-coarse:[&_[data-icon-root]]:size-5` |
| `SIDEBAR_FOOTER_ACTION_CLASS` | string | `COARSE_POINTER_ROW_HEIGHT_CLASS` + `COARSE_POINTER_CHILD_ICON_BUTTON_CLASS` + `text-muted-foreground hover:text-sidebar-foreground [&>[data-icon-root]]:opacity-80` |

What the row state classes do in CSS:

| Class | Rule |
| --- | --- |
| `.omnyo-sidebar-selected-row` (not `[data-sidebar-touch-armed="true"]`) | `background-image: linear-gradient(var(--sidebar-selected), var(--sidebar-selected))`, sticky tiers included (`app.css` line 384) |
| …inside `html[data-window-focused="true"] [data-sidebar="content"]:focus-within` | `--system-selection` image, `--system-selection-foreground` text and icons, `--timeline-accent: currentColor` (`app.css` 2363) |
| …under `prefers-contrast: more` | `box-shadow: inset 0 0 0 1px var(--card-edge)` (`app.css` 2383) |
| `.omnyo-sidebar-open-in-split-row` | `background-color: var(--omnyo-sidebar-open-in-split-background)`; as an image on sticky tiers |
| `.omnyo-sidebar-accent-row` on a sticky tier, while hovered, open, renaming, customizing or a valid nest target | `--sidebar-accent` image over `--omnyo-sidebar-shield` |
| `.omnyo-sidebar-interactive-row` on macOS | No hover fill (`platform-behavior.css`) |

`theme.css:629` also paints a sticky selected row
(`[data-sidebar-sticky-tier].omnyo-sidebar-selected-row`) with
`--state-active` over `--omnyo-sidebar-shield`. It matches nothing today,
because nothing has rendered `data-sidebar-sticky-tier` since 8 Dec 2026; and
the more specific `app.css:384` rule above would win for any row that is not
touch-armed. The `app.css` rule is the one that paints a selected row.

Only the interactive class reaches the app, through
`PROJECT_LIST_ACTION_BUTTON_CLASS` in `PluginSidebarEntry` and
`SectionSidebar`. No app component applies the selected, accent or
open-in-split classes. Outside stories they appear only as strings:
`chat-topics/app.tsx:415` writes `omnyo-sidebar-selected-row`,
[`theme-preview/mock-frame.tsx:147–148`](../../../plugins/theme-preview/mock-frame.tsx)
writes the selected and open-in-split classes, and `ask-user-question` reads
`.omnyo-sidebar-selected-row` and `.omnyo-sidebar-hover-actions-row` as
selectors (`src/sidebar/highlight-css.ts`). So these classes, their CSS and
their tests are the API for plugin rows that look like sidebar rows: keep
them, and in a plugin write the constant, not the string (see the table
below).

## Class tokens: `hover-reveal` and `sidebar-hover-actions`

[`hover-reveal.ts`](../../../packages/shared-ui/src/components/ui/hover-reveal.ts)
(11 importers: 7 app, 3 plugin, 1 in `shared-ui`; app import
`@omnyo/shared-ui/hover-reveal`) and
[`sidebar-hover-actions.ts`](../../../packages/shared-ui/src/components/ui/sidebar-hover-actions.ts)
(imported only by `sidebar-row-classes.ts`; `packages/shared-ui/package.json`
has no `./sidebar-hover-actions` export, so app code cannot import it by
subpath; bundled plugins can import it as `@/components/ui/sidebar-hover-actions`). Standalone plugins in this repository import
`@omnyo/shared-ui/hover-reveal`. A plugin built outside this repository installs
[`hover-reveal.json`](../../../packages/plugin-registry/r/hover-reveal.json) and
[`sidebar-hover-actions.json`](../../../packages/plugin-registry/r/sidebar-hover-actions.json) first.

| Export | Value | Effect |
| --- | --- | --- |
| `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS` | `[@media(hover:none)]:opacity-100` | Pair it with `opacity-0 group-hover:opacity-100 group-focus-within:opacity-100` so the action stays visible on devices that cannot hover. |
| `SIDEBAR_HOVER_ACTIONS_ROW_CLASS` | `omnyo-sidebar-hover-actions-row` | The row that reveals its actions on `:hover` or `:has(:focus-visible)`. |
| `SIDEBAR_HOVER_ACTIONS_CLASS` | `omnyo-sidebar-hover-actions` | The overlay: `opacity: 0; pointer-events: none` with a 0 ms transition; shown by the row states or `[data-sidebar-hover-actions-open="true"]`. |
| `SIDEBAR_HOVER_ACTIONS_GAP_CLASS` | `gap-0.5` | Gap between the actions. |
| `SIDEBAR_HOVER_ACTIONS_INSET_CLASS` | `omnyo-sidebar-hover-actions-inset` | Content beside the overlay: gains `padding-right: var(--omnyo-sidebar-hover-actions-inset, calc(var(--spacing) * 7.5))` while the actions show, so the title truncates instead of running under them. |
| `SIDEBAR_HOVER_ACTIONS_FADE_CLASS` | `omnyo-sidebar-hover-actions-fade` | Rest content (a timestamp) that hides while the actions show. |
| `SIDEBAR_HOVER_ACTIONS_MOBILE_ALWAYS_VALUE` | `"always"` | Value for `data-sidebar-hover-actions-mobile` that keeps the overlay visible under `@media (hover: none)`. |

Under `@media (hover: none)` (`theme.css` lines 718–758): the overlay stays
hidden on a tap-hover unless it is open or marked `always`; the inset adds no
padding; the fade content and `.omnyo-thread-row-time-rest` stay visible.

## Raw value → token

Counts are matches in `apps/app/src`, `plugins` and `standalone-plugins`
(`.ts`, `.tsx`, `.css`; tests, stories, fixtures and `theme.css` excluded),
taken on 17 Dec 2026.

### Hover, pressed and open fills

| Raw value | Count | Replace with |
| --- | --- | --- |
| `hover:bg-state-hover` | 248 | Correct. Keep. |
| `hover:bg-accent` | 9 | `hover:bg-state-hover` |
| `hover:bg-muted`, `hover:bg-muted/40`, `/60` | 3, 3, 2 | `hover:bg-state-hover`; `hover:bg-muted` is right only on `Button variant="secondary"` |
| `hover:bg-state-hover/50` | 2 | `hover:bg-state-hover` |
| `hover:bg-foreground/3`, `/8`, `/10` | 2, 2, 2 | `hover:bg-state-hover` |
| `hover:bg-surface-recessed` | 3 | `hover:bg-state-hover` |
| `hover:bg-background`, `hover:bg-background/80`, `hover:bg-popover` | 2, 4, 2 | `hover:bg-state-hover` (on a translucent control over media: keep and ask) |
| `hover:bg-state-active` | 13 | `hover:bg-state-hover`; `state-active` is for pressed, open and selected. Keep it where the element already rests on `bg-state-hover` (as `Button variant="soft"` does) or is open or selected (`data-[state=open]:hover:`). |
| `hover:bg-sidebar-accent` | 10 | `SIDEBAR_ROW_INTERACTIVE_STATE_CLASS` |
| `hover:bg-transparent` | 14 | Keep (cancels a component hover on purpose) |
| `hover:bg-primary/90`, `hover:bg-primary/14` | 3, 2 | `Button` default (`bg-control-primary-hover`) / `hover:bg-surface-selected` |
| `hover:bg-control-primary-hover` | 2 | Correct; better through `Button` |
| `hover:bg-destructive/12`, `hover:bg-surface-destructive` | 2, 3 | `Button variant="destructive"` or `ghost` with destructive text; see [Button](../components/button.md) |
| `hover:bg-warning/10`, `hover:bg-success/10` | 2, 2 | No token: ask (a status-tinted hover) |
| `hover:bg-black/60` | 3 | Media controls: keep until `--media-scrim` exists ([Elevation](./elevation.md#media-scrims-38)) |
| `active:bg-state-active`, `active:bg-(--state-active)` | 7, 1 | Correct for rows; buttons use `CONTROL_PRESS_FEEDBACK` |
| `active:bg-sidebar-accent` | 1 | `active:bg-state-active` |
| `data-[state=open]:bg-state-active` | 9 | Correct |
| `data-[state=open]:bg-state-hover`, `bg-accent`, `bg-warning/10`, `bg-transparent` | 2, 1, 1, 1 | `data-[state=open]:bg-state-active` (keep `bg-transparent` if it cancels) |
| `aria-expanded:bg-state-active`, `aria-expanded:bg-state-hover` | 4, 1 | `aria-expanded:bg-state-active` |

### Selection

| Raw value | Count | Replace with |
| --- | --- | --- |
| `aria-pressed:bg-state-active` | 3 | Correct for a neutral toggle |
| `aria-pressed:bg-warning/5` | 1 | No token: ask |
| `aria-[current=page]:bg-state-active` | 1 | Correct; better `ListRow` with `selected` or `aria-current` |
| `aria-[current=page]:bg-muted` | 1 | `aria-[current=page]:bg-state-active` |
| Conditional selected fills (`selected ? "bg-…" : …`): `bg-state-active` 7, `bg-state-hover` 2, `bg-sidebar-accent` 2, `bg-accent` 2, `bg-surface-selected` 1, `bg-state-hover/50` 1, `bg-muted/40` 1, `bg-muted` 1, `bg-foreground/40` 1, `bg-foreground` 1 | 19 | A row: `ListRow selected`. A tile: `bg-surface-selected border-surface-selected-border`. Not hover, not muted. |
| `bg-primary/8`, `/12`, `/14`, `/18`, `/25` | 2, 1, 2, 2, 1 | `bg-surface-selected` (primary 16% light, 12% dark) |
| `border-primary/40`, `/60`, `ring-primary/50` | 2, 1, 1 | `border-surface-selected-border` (primary 35%) |
| `border-ring/40`, `/50`, `/60` on a selected or active item (for example [`memory/app.tsx:208`](../../../plugins/memory/app.tsx)) | 1, 3, 6 | `border-surface-selected-border`; on a focused field use `FIELD_FOCUS_RING_CLASS` ([Focus](./focus.md)) |
| `bg-ring/40`, `/50`, `/70` (split resize guides, drag) | 3, 2, 1 | No token: keep. Resize guides are a [Layers](./layers.md) concern. |
| `border-foreground/40`, `/50` on a selected or drag-over item | 4, 1 | `border-surface-selected-border` |

### Disabled

| Raw value | Count | Replace with |
| --- | --- | --- |
| `disabled:opacity-50` | 26 (plus `aria-disabled:opacity-50` 1, `has-disabled:opacity-50` 1) | Correct |
| `disabled:opacity-100` | 13 | Keep only where a disabled look is drawn some other way (a busy spinner); otherwise `disabled:opacity-50` |
| `disabled:opacity-60`, `-40`, `-35`, `-70`, `-30` | 12, 8, 3, 1, 1 | `disabled:opacity-50`, or the shared control |

### Hover reveal

| Raw value | Count | Replace with |
| --- | --- | --- |
| `[@media(hover:none)]:opacity-100` written out | 12 in 7 files (for example [`ChatSidebar.tsx:1130`](../../../plugins/team-chat/app/ChatSidebar.tsx), [`HomeOrientation.tsx:249`](../../../apps/app/src/views/home-orientation/HomeOrientation.tsx), [`NotificationCenter.tsx:65`](../../../apps/app/src/components/notifications/NotificationCenter.tsx)) | `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS` |
| `group-hover(/name):opacity-100` with no touch fallback on the same line | 27 of 40 lines | Add `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS`, or confirm `cn()` adds it on another line |
| `pointer-coarse:opacity-100` | 8 | `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS` (it asks the right question: can the device hover?) |
| `omnyo-sidebar-hover-actions-row` written as a string | 3 ([`chat-groups/app.tsx:407`](../../../standalone-plugins/chat-groups/app.tsx), [`branch-tree/app.tsx:291`](../../../standalone-plugins/branch-tree/app.tsx), [`chat-topics/app.tsx:415`](../../../standalone-plugins/chat-topics/app.tsx)) | `SIDEBAR_HOVER_ACTIONS_ROW_CLASS` where it can be imported (a bundled plugin). These are standalone plugins, which cannot import it from `@omnyo/shared-ui` yet: keep the string (see [Modules](../modules.md#open-questions)). |
| `omnyo-sidebar-selected-row` written as a string | 2 (`chat-topics/app.tsx:415`, `theme-preview/mock-frame.tsx:147`) | `SIDEBAR_ROW_SELECTED_STATE_CLASS` |
| `omnyo-sidebar-open-in-split-row` written as a string | 1 (`theme-preview/mock-frame.tsx:148`) | `SIDEBAR_ROW_OPEN_IN_SPLIT_STATE_CLASS` |

### Text on fills in plugin CSS

| Raw value | Count | Replace with |
| --- | --- | --- |
| `--muted-foreground: var(--muted-foreground-on-fill)` and the subtle twin in plugin CSS | 240 declarations in 6 files (chat-topics 62, canvas/app 50, workdesk 42, canvas/project 40, storage-retention worktrees 24, chat-groups 22) | Correct for CSS-owned surfaces; guarded. Keep. |

## Rules

- Hover is `bg-state-hover`; pressed, open, neutral selected and drag target
  are `bg-state-active`. Do not use `muted`, `accent` or `foreground/N` for
  states.
- Buttons and controls press with `CONTROL_PRESS_FEEDBACK`; rows and menu items
  with `active:bg-state-active`. Rows change instantly (`LIST_HOVER_TRANSITION`);
  controls fade colour over 150 ms (`CONTROL_HOVER_TRANSITION`).
- A selected row in a list is neutral (`ListRow selected`; `DESIGN.md`
  line 309: never a button with its own selected fill). Accent selection
  (`bg-surface-selected` with its border) is for tiles and chips that show a
  choice. Plugin rows that paint `bg-surface-selected` today, such as
  `plugins/tasks/views/work/list.tsx:133` and
  `plugins/team-chat/app/SearchModal.tsx:292–341`, move to `ListRow selected`. A pressed toggle uses the shared control: `Toggle` (`bg-accent` when
  on) or a ghost `Button` with `aria-pressed` (`bg-state-active`).
- Menu highlight is `--system-accent`; never `bg-state-hover` in a desktop
  menu. Compact phone menus use `focus:bg-state-hover active:bg-state-active`.
- Checked controls use `--system-accent`; never `bg-primary`.
- Disabled is `disabled:opacity-50` through the `disabled` attribute. Say why
  next to the control when it is not obvious.
- Read-only is not disabled: use `readOnly` and keep full-contrast text.
- Text on any fill must not set its own grey. Let the on-fill swap do it; add
  `data-on-fill` for a fill the guard does not know.
- Anything shown only on hover also needs `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS`
  and a focus trigger (`group-focus-within:opacity-100`).
- A state that only a fill shows must also have an attribute or outline that
  forced colours can paint.
- An inactive window swaps tokens; never dim a selection with opacity.

## Guards

| Test | What it fails on |
| --- | --- |
| [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts) "makes the pressed/selected fill stronger than hover" | `--state-active` not stronger than `--state-hover` in either mode |
| `theme.test.ts` "keeps touch sidebar titles stable…", "backs selected sticky sidebar rows with the opaque chrome layer", "backs accent-tinted sticky sidebar rows…", "resolves the open-in-split thread tint to an opaque chrome color" | Sticky sidebar state rules losing their opaque shield or the open-in-split mix |
| `theme.test.ts` "widened text tiers on actual painted fills" | A tier on a painted state fill falling below its recorded ratio |
| [`text-tier-guard.test.ts`](../../../apps/app/src/components/ui/text-tier-guard.test.ts) | The guards no longer matching resting utilities and opacity forms; pressed and open fills applying when their state is false; a committed tint utility (`bg-muted`, `secondary`, `accent`, `sidebar`, `sidebar-accent`, `state-hover`, `surface-*`, `(--material-raised)`, `(--state-hover)`, or any opacity form) missing from the list; a committed state variant on a tint missing from the list; one of seven plugin stylesheets dropping `--muted-foreground-on-fill` |
| [`app.css.test.ts`](../../../apps/app/src/app.css.test.ts) "app.css selected sidebar row" | The selected row not painting one `--sidebar-selected` image, or gaining a box shadow |
| [`platform-behavior.test.tsx`](../../../apps/app/src/platform-behavior.test.tsx) | The macOS no-hover rule or the focused-list selection rule changing |

No test fails on `hover:bg-muted`, a non-50 disabled opacity or a hover-only
action without a touch fallback.

## Open questions

- **`ListRow selected` gets no on-fill text.** `selected` sets
  `aria-current="true"` (`list-row.tsx:24`), but the on-fill lists in
  `theme.css:1639` and `:1715` match only `aria-current="page"`, so secondary
  text on a selected row keeps its resting tiers; `text-tier-guard.test.ts`
  would list the utility as missing (read, not run). **Until decided:** use
  `selected` as it is, and do not add text colours of your own to compensate.
- **A guarded plugin stylesheet has no on-fill roles.**
  `text-tier-guard.test.ts:182–195` requires `--muted-foreground-on-fill` in
  `standalone-plugins/state-machines/app.css`, which only imports seven
  stylesheets, and no file under `standalone-plugins/state-machines` has it,
  so the test fails as written (read, not run). **Until decided:** when you
  touch a filled surface in State Machines, set the on-fill pair on its rule in
  `src/styles/*.css`, as `chat-topics/app.css` does; leave the guard as it is.
- **Shared components that break the state rules.** `Toggle` turns on with
  `bg-accent`; `Table` rows hover with `hover:bg-muted/50` and select with
  `data-[state=selected]:bg-muted` (`table.tsx:66`); `Calendar` selects a day
  with `bg-primary` (`calendar.tsx:188`); `Button variant="secondary"` hovers
  with `bg-muted` (`button.tsx:17`). **Until decided:** use `Toggle group`
  and `Button variant="secondary"` as they are; `Table` and `Calendar` are
  unused shadcn stock the app cannot import
  ([Modules](../modules.md#unused-shadcn-stock)), so do not use them. Never
  copy any of these fills into a hand-built state.
- **Disabled opacity.** Shared controls use 50%, but
  `PROJECT_LIST_ACTION_BUTTON_CLASS` uses `disabled:opacity-70`
  (`sidebar-row-classes.ts:98`). **Until decided:** leave that class; every
  site you migrate uses `disabled:opacity-50` or the shared control, as the
  table above says.
- **`Skeleton` paints `bg-surface-selected`** (`skeleton.tsx:11`), an accent
  tint, not a neutral fill. **Until decided:** use `Skeleton` as it is for
  every placeholder, and never hand-build one with another fill.
- **Status-tinted hovers have no token.** `CompactBeforeSendChip.tsx:29`
  (`hover:bg-warning/10`, `aria-pressed:bg-warning/5`) and
  `workspace-github/components/item-actions.tsx:247` (`hover:bg-success/10`)
  tint the hover. **Until decided:** leave those sites; a new control on a
  status tint hovers with `bg-state-hover` and presses with `bg-state-active`,
  since a neutral state never gets a colour.
