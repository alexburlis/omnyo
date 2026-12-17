# Touch

Every control has a mouse size and a touch size. A touch screen is a coarse
pointer; a phone is a coarse pointer under 768 px. On touch, controls grow,
type grows, fields never go under 16 px, press feedback scales instead of
tinting, and actions that a mouse reveals on hover stay visible. Shared
components do all of this by themselves; the constants below cover parts that
have no component. Heights per component are on
[Size and shape](size-and-shape.md#control-heights); type growth is on
[Type](type.md#touch-phones-and-ios).

| | |
| --- | --- |
| Source | [`coarse-pointer-sizing.ts`](../../../packages/shared-ui/src/components/ui/coarse-pointer-sizing.ts), [`hover-reveal.ts`](../../../packages/shared-ui/src/components/ui/hover-reveal.ts), [`sidebar-hover-actions.ts`](../../../packages/shared-ui/src/components/ui/sidebar-hover-actions.ts), hooks [`use-pointer-coarse.ts`](../../../packages/shared-ui/src/components/ui/hooks/use-pointer-coarse.ts), [`use-compact-viewport.tsx`](../../../packages/shared-ui/src/components/ui/hooks/use-compact-viewport.tsx), [`use-media-query.ts`](../../../packages/shared-ui/src/components/ui/hooks/use-media-query.ts); `@media (pointer: coarse)` and `(hover: none)` blocks in [`theme.css`](../../../apps/app/src/components/ui/theme.css) |
| App import | `import { COARSE_POINTER_ICON_SIZE_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";`, `@omnyo/shared-ui/hover-reveal`, `@omnyo/shared-ui/hooks/use-pointer-coarse`, `@omnyo/shared-ui/hooks/use-compact-viewport` |
| Plugin import | Bundled (`plugins/*`): `@/components/ui/coarse-pointer-sizing`, `@/components/ui/hover-reveal`, `@/components/ui/sidebar-hover-actions`, `@/components/ui/hooks/use-pointer-coarse`. Standalone plugins in this repository use the app imports (`@omnyo/shared-ui/...`); `sidebar-hover-actions` has no subpath. A plugin built outside this repository installs [`coarse-pointer-sizing.json`](../../../packages/plugin-registry/r/coarse-pointer-sizing.json), [`hover-reveal.json`](../../../packages/plugin-registry/r/hover-reveal.json), [`sidebar-hover-actions.json`](../../../packages/plugin-registry/r/sidebar-hover-actions.json), [`use-pointer-coarse.json`](../../../packages/plugin-registry/r/use-pointer-coarse.json), [`use-compact-viewport.json`](../../../packages/plugin-registry/r/use-compact-viewport.json), [`use-media-query.json`](../../../packages/plugin-registry/r/use-media-query.json) first. See [Imports](../migration/README.md#imports). |
| Catalog | Foundations → Size and shape (`foundations--size-and-shape`) shows the fine, touch and phone sizes; Foundations → Type, "Growing on phones". `coarse-pointer-sizing`, `hover-reveal` and `sidebar-hover-actions` are excluded from the component catalog as class names; the three hooks as "Behaviour with nothing of its own to draw." |
| Guards | [`coarse-pointer-font-size.test.ts`](../../../apps/app/src/components/ui/coarse-pointer-font-size.test.ts), [`menu-metrics.test.ts`](../../../apps/app/src/components/ui/menu-metrics.test.ts), [`control-press-css.test.ts`](../../../apps/app/src/components/ui/control-press-css.test.ts), [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts) (hover actions) |

## Where touch starts

| Name | Tailwind variant | CSS | JavaScript | Means |
| --- | --- | --- | --- | --- |
| Touch | `pointer-coarse:` | `@media (pointer: coarse)` | `usePointerCoarse()`, `POINTER_COARSE_QUERY = "(pointer: coarse)"` | The primary pointer is a finger: phones and tablets. |
| Mouse | `pointer-fine:` | `@media (pointer: fine)` | | A mouse or trackpad. |
| Phone | `max-md:pointer-coarse:` | `@media (max-width: 767px) and (pointer: coarse)` (`theme.css`), `@media (width < 48rem) and (pointer: coarse)` (`app.css`) | `usePointerCoarse() && useIsCompactViewport()` | Touch and under 768 px wide. |
| Compact | `max-md:` | `@media (max-width: 767px)` | `useIsCompactViewport()`, `COMPACT_VIEWPORT_QUERY = "(max-width: 767px)"` | Under 768 px wide, any pointer (a narrow desktop window too). |
| No hover | `[@media(hover:none)]:`, `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS` | `@media (hover: none)` | | The primary input cannot hover. |
| Hover | `[@media(hover:hover)]:` | `@media (hover: hover)` | | `.omnyo-card-lift` lifts only here. |

Hooks (all in shared-ui `components/ui/hooks`):

| Export | Kind | Effect |
| --- | --- | --- |
| `POINTER_COARSE_QUERY` | string | `"(pointer: coarse)"` |
| `usePointerCoarse()` | hook | `true` while the query matches |
| `COMPACT_VIEWPORT_QUERY` | string | `"(max-width: 767px)"` |
| `useIsCompactViewport()` | hook | `true` while the query matches, unless a `CompactViewportOverrideProvider` above says otherwise |
| `CompactViewportOverrideProvider` | component | Prop `isCompactViewport: boolean`; forces the answer for its subtree (stories, tests, `compact-long-press-menu.tsx`) |
| `useMediaQuery(query)` | hook | Any media query, through `subscribeMediaQuery` and `getMediaQuerySnapshot` |
| `subscribeMediaQuery(query, notify)`, `getMediaQuerySnapshot(query)` | functions | The same outside React: `subscribeMediaQuery` returns an unsubscribe function; `getMediaQuerySnapshot` returns `false` without `window.matchMedia` |
| `REDUCED_MOTION_QUERY`, `usePrefersReducedMotion()` | string, hook | See [Motion](motion.md#media-query-helpers) |
| `DARK_COLOR_SCHEME_QUERY` | string | `"(prefers-color-scheme: dark)"` |

Use CSS variants when only styles change. Use the hooks when behaviour
changes (open a sheet instead of a popover, a different layout).

## Touch targets

There is no touch-target token. Shared components use these sizes:

| Size | Where |
| --- | --- |
| 44 px | `Checkbox` and `RadioGroupItem` hit areas (`pointer-coarse:after:-inset-3.5` around a 16 px box); the dialog close button (`pointer-coarse:size-11`); menu rows in a sheet (`MENU_COMPACT_ITEM_BASE_CLASS`, `pointer-coarse:min-h-11`); select items (`pointer-coarse:min-h-11`); `Slider` thumb hit area (24 px thumb, `pointer-coarse:after:-inset-2.5`); `Toggle` `lg` on a phone |
| 40 px | `Input` and `SelectTrigger` on a phone; `Toggle` `default` on a phone; `ListRow` and sidebar rows on a phone; `Button` `lg` on touch; prompt action buttons on a phone |
| 36 px | `Button` `default`, `xs`, `icon`, `icon-xs` on touch; `Input` on a tablet; compact rows, row actions, compact icon buttons and toolbar actions on a phone; `MENU_ITEM_BASE_CLASS` on touch |
| 32 px | `Button` `sm` and `icon-sm` on touch; `SegmentedControl` and `TabsList` on touch |

A control smaller than its target draws a transparent `::after` over the hit
area (`after:content-[''] after:absolute after:-inset-…`), as `Checkbox`,
`RadioGroupItem`, `Switch` and `Slider` do, so the layout does not grow.
`DESIGN.md` (Components, "A status banner or notice") does the same for
notice actions: 28 px drawn, 36 px hit area.

## `coarse-pointer-sizing`

Every export. "Fine / touch / phone" in px. "Refs" counts references,
imports included, in app / plugins / standalone plugins, then in shared-ui;
tests and stories excluded.

| Export | Classes | Fine / touch / phone | Use for | Refs |
| --- | --- | --- | --- | --- |
| `COARSE_POINTER_TEXT_BASE_CLASS` | `text-sm pointer-coarse:text-base` | 13 / 16 / 16 px type | Fields and anything a person types into | 4 / 0 / 0; 8 |
| `COARSE_POINTER_TEXT_SM_CLASS` | `text-xs max-md:pointer-coarse:text-sm` | 12 / 12 / 15 px type | Secondary text that must grow on phones | 30 / 0 / 0; 0 |
| `COARSE_POINTER_ICON_SIZE_CLASS` | `size-4 max-md:pointer-coarse:size-5` | 16 / 16 / 20 | An icon beside text in a row or header | 44 / 4 / 0; 4 |
| `COARSE_POINTER_ICON_SIZE_SHRINK_CLASS` | the same + `shrink-0` | 16 / 16 / 20 | The same in a flex row | 0 / 5 / 0; 2 |
| `COARSE_POINTER_COMPACT_ICON_SIZE_CLASS` | `size-3.5 max-md:pointer-coarse:size-5` | 14 / 14 / 20 | An icon in dense chrome, such as a chip | 28 / 6 / 0; 2 |
| `COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS` | the same + `shrink-0` | 14 / 14 / 20 | The same in a flex row | 27 / 2 / 0; 5 |
| `COARSE_POINTER_DOT_SIZE_CLASS` | `size-1.5 max-md:pointer-coarse:size-2` | 6 / 6 / 8 | A status dot | 3 / 0 / 0; 0 |
| `COARSE_POINTER_GLYPH_BOX_CLASS` | `h-4 w-4 max-md:pointer-coarse:h-5 max-md:pointer-coarse:w-5` | 16 / 16 / 20 | A box for a glyph | 0; 0 |
| `COARSE_POINTER_CHECK_SLOT_CLASS` | `h-3.5 w-3.5 max-md:pointer-coarse:h-5 max-md:pointer-coarse:w-5` | 14 / 14 / 20 | A check mark slot in a list | 0; 11 |
| `COARSE_POINTER_HEADER_ICON_BUTTON_CLASS` | `h-[28px] w-[28px] rounded-md p-0 pointer-coarse:h-[36px] pointer-coarse:w-[36px] [&_[data-icon-root]]:size-[16px] max-md:pointer-coarse:[&_[data-icon-root]]:size-[20px]` | 28 / 36 / 36; icon 16 / 16 / 20 | An icon button in a page or panel header | 14 / 2 / 0; 0 |
| `COARSE_POINTER_HEADER_REDUCED_GLYPH_ICON_BUTTON_CLASS` | the same box, icon `size-[13px]`, phone `size-[16px]` | 28 / 36 / 36; icon 13 / 13 / 16 | A header icon button with a smaller glyph | 2 / 0 / 0; 0 |
| `COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS` | `h-7 w-7 rounded-md p-0 [&_[data-icon-root]]:size-3.5 max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-9 max-md:pointer-coarse:[&_[data-icon-root]]:size-5` | 28 / 28 / 36; icon 14 / 14 / 20 | An icon button in dense chrome | 8 / 0 / 0; 0 |
| `COARSE_POINTER_CHILD_ICON_BUTTON_CLASS` | `h-8 w-8 justify-center p-0 [&>[data-icon-root]]:size-4 max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-9 max-md:pointer-coarse:[&>[data-icon-root]]:size-5` | 32 / 32 / 36; icon 16 / 16 / 20 | An icon button inside a row (`SIDEBAR_FOOTER_ACTION_CLASS`, where `cn()` lets its `h-8 w-8` override the row height; see [Size and shape](size-and-shape.md#open-questions)) | 0; 2 |
| `COARSE_POINTER_TOOLBAR_ACTION_BUTTON_CLASS` | `h-7 rounded-md border-border bg-transparent px-2 text-xs font-medium text-foreground shadow-none hover:bg-state-hover hover:text-foreground max-md:pointer-coarse:h-9` | 28 / 28 / 36 | A text action in a toolbar | 2 / 0 / 0; 0 |
| `COARSE_POINTER_PROMPT_ACTION_BUTTON_CLASS` | `h-8 px-2 transition-[color,background-color,border-color,opacity,box-shadow] max-md:pointer-coarse:h-10 max-md:pointer-coarse:px-3` | 32 / 32 / 40 | An action beside the composer | 0; 0 |
| `COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS` | `size-auto` + the prompt action classes | 32 / 32 / 40 | An icon action beside the composer | 8 / 2 / 0; 0 |
| `COARSE_POINTER_PROMPT_COMBO_BUTTON_CLASS` | `h-8 w-8 rounded-l-none border-l border-l-primary-foreground/20 px-0 … hover:border-l-primary-foreground/30 max-md:pointer-coarse:h-10 max-md:pointer-coarse:w-10` | 32 / 32 / 40 | The menu half of a split send button | 0; 0 |
| `COARSE_POINTER_INPUT_HEIGHT_CLASS` | `h-7 pointer-coarse:h-9 max-md:pointer-coarse:h-10` | 28 / 36 / 40 | `Input`, `SelectTrigger`; any field-height control | 8 / 0 / 0; 4 |
| `COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS` | `h-7 max-md:pointer-coarse:h-9` | 28 / 28 / 36 | A dense row | 4 / 0 / 0; 3 |
| `COARSE_POINTER_ROW_HEIGHT_CLASS` | `h-[var(--omnyo-sidebar-row-height)] max-md:pointer-coarse:h-[var(--omnyo-sidebar-row-height-coarse)]` | 28 / 28 / 40 | A sidebar row | 0 / 2 / 0; 3 |
| `COARSE_POINTER_PROVIDER_TAB_SIZE_CLASS` | `h-7 w-6 max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-9` | 28 × 24 / same / 36 × 36 | A provider tab | 0; 0 |
| `COARSE_POINTER_ROW_ACTION_SIZE_CLASS` | `h-7 w-7 max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-9` | 28 / 28 / 36 | An action button in a row (`SIDEBAR_CONTROL_BUTTON_CLASS`) | 0; 5 |

## Actions revealed on hover

A mouse can reveal row actions on hover. Where the primary input cannot hover,
they must stay visible or move into a menu.

### `hover-reveal`

| Export | Kind | Value | Use for |
| --- | --- | --- | --- |
| `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS` | string | `[@media(hover:none)]:opacity-100` | Add it next to `opacity-0 group-hover:opacity-100` so the action is visible where nothing can hover. 21 references (14 app, 7 plugins). |

### Sidebar hover actions

`sidebar-hover-actions.ts` names classes whose behaviour is in `theme.css`
(`@layer components`). It is published to plugins but missing from
shared-ui's `package.json` exports, so the app cannot import
`@omnyo/shared-ui/sidebar-hover-actions`.

| Export | Value | Effect (`theme.css`) |
| --- | --- | --- |
| `SIDEBAR_HOVER_ACTIONS_ROW_CLASS` | `"omnyo-sidebar-hover-actions-row"` | The row. Hovering it, or keyboard focus inside it (`:has(:focus-visible)`), reveals its actions. |
| `SIDEBAR_HOVER_ACTIONS_CLASS` | `"omnyo-sidebar-hover-actions"` | The actions: `opacity: 0`, `pointer-events: none`, `transition-duration: 0ms` until revealed, or while `[data-sidebar-hover-actions-open="true"]` (a menu from it is open). |
| `SIDEBAR_HOVER_ACTIONS_GAP_CLASS` | `"gap-0.5"` | Gap between the actions (`SIDEBAR_CONTROL_PAIR_GAP_CLASS` builds on it). |
| `SIDEBAR_HOVER_ACTIONS_INSET_CLASS` | `"omnyo-sidebar-hover-actions-inset"` | The row content: reserves `padding-right: var(--omnyo-sidebar-hover-actions-inset, calc(var(--spacing) * 7.5))` (30 px) while the actions show, so the title truncates instead of running under them. |
| `SIDEBAR_HOVER_ACTIONS_FADE_CLASS` | `"omnyo-sidebar-hover-actions-fade"` | Content that hides while the actions show (a time stamp). |
| `SIDEBAR_HOVER_ACTIONS_MOBILE_ALWAYS_VALUE` | `"always"` | Set `data-sidebar-hover-actions-mobile="always"` on the actions to keep them visible where nothing can hover. |

Under `@media (hover: none)`: no inset is reserved; a tap that leaves `:hover`
on the row does not reveal the actions unless they are open or marked
`always`; the fade content stays visible; `.omnyo-thread-row-time-rest` stays
at `opacity: 1` with no transform. The app no longer uses these classes. The
standalone plugins `chat-topics` (`app.tsx:415`), `branch-tree`
(`app.tsx:291`) and `chat-groups` (`app.tsx:407`) write
`omnyo-sidebar-hover-actions-row` as a literal; `ask-user-question` queries it
(`callback-links-dom.ts:33`) and styles it (`highlight-css.ts:3`).

## Other touch behaviour

| Rule | Where | Effect |
| --- | --- | --- |
| `touch-action: manipulation` on `button, a, [role="button"], input, textarea, select, label` | `theme.css` base layer | No double-tap zoom on controls. |
| `touch-action: pan-x pan-y` on `html.omnyo-app-shell-root` | `app.css` | The app shell pans but does not pinch-zoom. |
| `touch-none` and `touch-pan-y` (20 uses) | components | Drag handles, sliders and the phone sidebar (`sidebar.tsx:2420`, `touch-pan-y`). |
| `CONTROL_PRESS_FEEDBACK` | `motion.ts` | Touch with motion allowed: pressing scales to 0.97. Mouse: pressing paints `--state-active`. See [Motion](motion.md). |
| 16 px fields | `theme.css` `@media (pointer: coarse)` | See [Type](type.md#touch-phones-and-ios). |
| `MENU_SHORTCUT_BASE_CLASS`, `Kbd` | `max-md:pointer-coarse:hidden` | Keyboard hints are hidden on phones. |
| `--omnyo-sidebar-rail-padding` | `app.css` | 8 px; 12 px on a phone. |
| `--omnyo-effective-safe-bottom`, `--omnyo-compact-composer-pb`, `--omnyo-ios-bottom-trim` | `app.css` | Bottom safe-area handling for the composer and sheets on iOS. |

## Forced colours and palettes

Nothing on this page changes with forced colours or a palette.

## Raw value → token

Counted with `rg` over `apps/app/src`, `plugins` and `standalone-plugins`,
tests and stories excluded, on 17 Dec 2026. "a / p / s" is app / plugins /
standalone plugins. `pointer-coarse:` on its own (no `max-md:` before it)
appears 177 times (59 / 96 / 22) and `max-md:pointer-coarse:` 154 times
(142 / 12 / 0). Migration families:
[control-heights](../migration/control-heights.md),
[touch-targets](../migration/touch-targets.md) and
[hover-reveal](../migration/hover-reveal.md).

### Fine and touch pairs written by hand

A fine size and a `pointer-coarse:` or `max-md:pointer-coarse:` size in the
same class string: about 62 sites.

| Raw pair | Count | Replace with |
| --- | --- | --- |
| `h-7 … pointer-coarse:h-9` | 7 (1 any touch, 6 phone only) | Any touch: `Button` (`default`), or `COARSE_POINTER_INPUT_HEIGHT_CLASS` for a field. Phone only (`max-md:`): `COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS` for a row, `COARSE_POINTER_TOOLBAR_ACTION_BUTTON_CLASS` for a text action |
| `h-5 … pointer-coarse:h-9` | 5 (2 any touch, 3 phone only) | Any touch: `Button size="xs"`. Phone only: no shared class; ask |
| `size-5 … pointer-coarse:size-9` | 2 (1 any touch, 1 phone only) | Any touch: `Button size="icon-xs"`. Phone only: no shared class; ask |
| `size-7 … max-md:pointer-coarse:size-9` | 1, phone only | `COARSE_POINTER_ROW_ACTION_SIZE_CLASS`, or `COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS` for an icon button (`Button size="icon"` grows on any touch screen) |
| `h-6 … pointer-coarse:h-8`, `size-6 … pointer-coarse:size-8` | 3 | `Button size="sm"`, `size="icon-sm"` |
| `h-6 … pointer-coarse:h-9` | 3 | `SelectTrigger size="sm"`, or ask |
| `size-6 … pointer-coarse:size-9` | 10 | No shared size (24 / 36): ask; nearest `Button size="icon"` |
| `size-8 … pointer-coarse:size-10` | 8 | No shared size (32 / 40): ask; nearest `COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS` (phones only) |
| `h-8 … pointer-coarse:h-10` | 5 | `COARSE_POINTER_PROMPT_ACTION_BUTTON_CLASS` if it is a prompt action; else ask |
| `size-5 … pointer-coarse:size-7` 3, `size-5 … size-8` 2, `size-7 … size-10` 2, `h-7.5 … h-10` 2, `h-8 … h-9` 2, and 7 single pairs | 18 | Ask |
| `h-[28px] w-[28px] … pointer-coarse:h-[36px]` | in shared-ui | `h-7 w-7 … pointer-coarse:h-9` (`HEADER_ICON_BUTTON_BOX_CLASS`) |

### Touch targets

| Raw value | Count (a / p / s) | Replace with | Examples |
| --- | --- | --- | --- |
| `pointer-coarse:min-h-11` | 75 lines | No token yet. Propose `COARSE_POINTER_TOUCH_TARGET_CLASS = "pointer-coarse:min-h-11"` in `coarse-pointer-sizing`. On a row, use `ListRow`; in a sheet menu, `MENU_COMPACT_ITEM_BASE_CLASS`. | `PluginPanelView.tsx:42`, `ToolsView.tsx:196`, `plugins/memory/bot-memory-receipt.tsx:34` |
| `max-sm:min-h-11` | 34 lines (mostly Automations and Memory) | `pointer-coarse:min-h-11`, or `ListRow` / `MENU_COMPACT_ITEM_BASE_CLASS` as above. `max-sm:` grows the target on any narrow window, mouse included. | `ToolsView.tsx:196`, `plugins/memory/bot-learning-history.tsx:40` |
| `min-h-11` with no variant | 78 (11 / 57 / 10) | Keep where a 44 px row is the design at every size; otherwise the token above | `HomeOrientation.tsx:356`, `DecisionView.tsx:936`, `plugins/inline-vis/app.tsx:298` |
| `pointer-coarse:h-11` 7, `pointer-coarse:size-11` 2 | 9 | Same | `standalone-plugins/tidy/ArchiveApproval.tsx:25`, `plugins/tasks/views/list/status-group.tsx:41`, `SidebarBottomBar.tsx:51`, `plugins/account-pool/app.tsx:1096` |
| `after:absolute after:-inset-…` hit areas | 12 | Keep; this is the pattern | |

### Hover reveal and media queries

| Raw value | Count | Replace with | Examples |
| --- | --- | --- | --- |
| `[@media(hover:none)]:opacity-100` | 12 (10 app, 2 plugins) | `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS` | `tab-pill.tsx:23`, `:143`, `:148`, `QueuedMessagesList.tsx:1045`, `:1245`, `:1386`, `NotificationCenter.tsx:65`, `NewTabActions.tsx:79`, `info-list.tsx:125`, `HomeOrientation.tsx:249`, `plugins/team-chat/app/ChatSidebar.tsx:1130`, `:1145` |
| Other `[@media(hover:none)]:` utilities (`opacity-0` 4, `pointer-events-auto` 3, `hidden` 2, and 10 single ones) | 19 | No token: keep | `tab-pill.tsx`, `QueuedMessagesList.tsx`, `info-list.tsx` |
| `omnyo-sidebar-hover-actions-row` as a string | 3 | `SIDEBAR_HOVER_ACTIONS_ROW_CLASS` where it can be imported (a bundled plugin). These three are standalone plugins, which cannot import it from `@omnyo/shared-ui` yet: keep the string (see [Modules](../modules.md#open-questions)). | `standalone-plugins/chat-topics/app.tsx:415`, `standalone-plugins/branch-tree/app.tsx:291`, `standalone-plugins/chat-groups/app.tsx:407` |
| `matchMedia("(pointer: coarse)")`, `useMediaQuery("(pointer: coarse)")` | 6 | `usePointerCoarse()`; outside React `getMediaQuerySnapshot(POINTER_COARSE_QUERY)` | `ThreadTerminalView.tsx:1453`, `realtime-cache-effects.ts:61`, `boot-cache-owner.ts:252`, `standalone-plugins/canvas/components/node-measurement.ts:15`, `standalone-plugins/glance/components/card.tsx:1159`, `plugins/inline-vis/frame-runtime.ts:35` (runs in an iframe: keep) |
| `matchMedia("(max-width: 767px)")` | 2 | `useIsCompactViewport()` / `COMPACT_VIEWPORT_QUERY` | `plugins/plugin-api-docs/src/product-map.tsx:866`, `:919` |
| `(max-width: 640px)` | 2 | No token: ask (Tailwind's `sm`, not the app's breakpoint) | `OnboardingFlow.tsx:2139`, `standalone-plugins/chat-topics/components/task-manager.tsx:64` |
| CSS `@media (pointer: coarse)` | 16, all in standalone plugins (plus 1 in `theme.css`) | Keep in plugin CSS | `standalone-plugins/chat-topics/app.css` (8), `standalone-plugins/canvas/app.css` (2), `standalone-plugins/skill-discovery/app.css` (2) |
| CSS `@media (max-width: 767px) and (pointer: coarse)` 3, `(width < 48rem) and (pointer: coarse)` 2 | 5 | Keep; both are the phone breakpoint | `app.css:59`, `:713` |
| CSS `@media (hover: none), (pointer: coarse)` | 2 | Ask; it mixes two conditions | `standalone-plugins/canvas` |

## Rules

- Use shared components; they have both sizes. Never set a control's height
  for touch by hand.
- For a part with no component, use a `coarse-pointer-sizing` constant.
- Every target is at least 36 px on touch; rows, sheet menu items and small
  controls reach 44 px through their hit area.
- Grow on `pointer-coarse:` when a tablet needs it too and on
  `max-md:pointer-coarse:` when only a phone does. Do not use `max-sm:` or
  `max-md:` alone for touch sizing; a narrow desktop window has a mouse.
- An action revealed on hover is visible where nothing can hover:
  `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS`, or put it in the row's menu.
- Fields are at least 16 px type on touch.
- Read the pointer and viewport in JavaScript only through the hooks.

## Guards

| Guard | Checks |
| --- | --- |
| [`coarse-pointer-font-size.test.ts`](../../../apps/app/src/components/ui/coarse-pointer-font-size.test.ts) | 16 px fields on any touch screen; `pointer-coarse:text-base` without a width cap on named controls |
| [`menu-metrics.test.ts`](../../../apps/app/src/components/ui/menu-metrics.test.ts) | The `Button` fine and coarse ladder; `COARSE_POINTER_INPUT_HEIGHT_CLASS` is `h-7 pointer-coarse:h-9 max-md:pointer-coarse:h-10` |
| [`control-press-css.test.ts`](../../../apps/app/src/components/ui/control-press-css.test.ts) | Press feedback compiles to fine-pointer paint and coarse-pointer scale |
| [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts) | The hover-actions inset rules |
| [`realtime-cache-effects.coarse-pointer.test.ts`](../../../apps/app/src/hooks/realtime-cache-effects.coarse-pointer.test.ts) | Cache behaviour on a coarse pointer |

No guard finds hand-written fine and touch pairs or missing touch targets.

## Open questions

- **No touch-target token.** Shared components land on 32, 36, 40 and 44 px
  (table above) with no constant for a hit area, and the catalog's former
  migration list lists "Touch targets: No token yet". **Until decided:** use
  the shared component; for a small control with none, draw the transparent
  `::after` hit area as `Checkbox` does, and keep every target at 36 px or
  more on touch, as the rules say.
- **The 28 px / 36 px pair grows at two breakpoints.**
  `HEADER_ICON_BUTTON_BOX_CLASS` (`coarse-pointer-sizing.ts:28`) grows on any
  touch screen; `COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS` (`:35`) and
  `COARSE_POINTER_ROW_ACTION_SIZE_CLASS` (`:65`) only on phones.
  **Until decided:** as on [Size and shape](./size-and-shape.md#open-questions):
  use `Button size="icon"` or the constant named for the part, with the
  breakpoint it has; never write a new pair.
- **Owner:** keep or remove `COARSE_POINTER_GLYPH_BOX_CLASS`,
  `COARSE_POINTER_PROMPT_ACTION_BUTTON_CLASS`,
  `COARSE_POINTER_PROMPT_COMBO_BUTTON_CLASS` and
  `COARSE_POINTER_PROVIDER_TAB_SIZE_CLASS` (`coarse-pointer-sizing.ts:22`,
  `:44`, `:50`, `:62`). None has a caller, and all ship in
  `packages/plugin-registry/r/coarse-pointer-sizing.json`. **Until decided:**
  leave them, and use one only where the table above names it as the
  replacement (for example `COARSE_POINTER_PROMPT_ACTION_BUTTON_CLASS` for an
  `h-8 … pointer-coarse:h-10` prompt action).
- **`text-caption` does not grow on phones** (`theme.css:166–167` has no
  phone value). **Until decided:** as on
  [Type](type.md#open-questions): move `text-[11px]` to `text-caption`
  anyway.
