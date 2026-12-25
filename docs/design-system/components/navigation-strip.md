# Navigation strip

Switch between an app's top-level places, with badges.

**Desktop app rail.** Use the [rail grid](../../../apps/app/src/components/sidebar/app-rail.css) with `variant="inline"`. Follow [RailSpaceTile](../../../apps/app/src/components/sidebar/RailSpaceTile.tsx) by passing an empty visible label, a meaningful `aria-label` and a tooltip. The active icon keeps its width when selected. The phone rail uses `captioned` with visible labels. The sizing table below describes the generic strip. The [playground](../README.md#design-playground) uses the app rail.

| | |
| --- | --- |
| Family | Navigation |
| Modules | `nav-strip`, `navigation-icons` |
| App import | `import { NavStrip, NavStripItem, NavAction, NavBadgeMark } from "@omnyo/shared-ui/nav-strip";` |
| Plugin import | `import { NavStrip, NavStripItem, NavAction, NavBadgeMark } from "@/components/ui/nav-strip";` Standalone plugins in this repository import `@omnyo/shared-ui/nav-strip` like the app. A plugin built outside this repository installs [`nav-strip.json`](../../../packages/plugin-registry/r/nav-strip.json) (pulls in `button`, `focus-ring`, `motion`, `tooltip`, `utils`) |
| Source | [`nav-strip.tsx`](../../../packages/shared-ui/src/components/ui/nav-strip.tsx) |
| Catalog | Components → Navigation strip (`components--navigation-strip--overview`), example [`navigation-strip.tsx`](../../../apps/app/.ladle/catalog/examples/navigation-strip.tsx), page [`nav-strip.stories.tsx`](../../../apps/app/src/components/ui/nav-strip.stories.tsx) |
| Tests | [`nav-strip.test.tsx`](../../../apps/app/src/components/ui/nav-strip.test.tsx) (arrow keys move focus without opening; one raised place and one tab stop; reachable with nothing selected; focus stays on a place when it opens; badge caps at 99+ and takes its tone), [`AppNavRail.test.tsx`](../../../apps/app/src/components/sidebar/AppNavRail.test.tsx). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

A row of glyph buttons, one per place (Chats, Bots, Team, Tasks). The selected place sits on a raised pill and shows its name; the others show only their glyph and a tooltip. A count or a dot on a glyph says work is waiting there. Icon actions such as Tools can follow the places. The app's own strip is `AppNavRail` (DESIGN.md, Navigation). On 17 December 2026, 5 files outside `shared-ui`, tests and stories import `nav-strip`.

## Destination icons

Import `NAVIGATION_ICONS` from `@omnyo/shared-ui/navigation-icons`. A standalone plugin can install [`navigation-icons.json`](../../../packages/plugin-registry/r/navigation-icons.json) and import from `@/components/ui/navigation-icons`. The module holds names only. [Icon](icon.md) supplies the artwork and inherits the control's colour and stroke weight.

| Destination | Role | Glyph |
| --- | --- | --- |
| Inbox | `inbox` | `Inbox` |
| Chats | `agents` | `MessageSquare` |
| Bots | `bots` | `Bot` |
| Team | `team` | `Users` |
| Tasks | `work` | `ListTodo` |
| Canvas | `canvas` | `Whiteboard` |
| Skills | `skills` | `BookOpen` |
| Storage | `storage` | `HardDrive` |
| Tools | `tools` | `Wrench` |

Change the [mapping](../../../packages/shared-ui/src/components/ui/navigation-icons.ts) once. A new built-in plugin destination also needs its exact plugin and panel identifiers in [panel chrome](../../../apps/app/src/lib/plugin-nav-panel-chrome.ts). This keeps pinned tools, menus and split panes consistent during startup and after registration. Other panels keep their own icons. The Tools launcher uses the wrench. Customization still uses sliders.

## Use it for

- Switching between an app's top-level places in a sidebar header (`inline`).
- A phone tab bar that names every place under its glyph (`captioned`).
- Showing that work waits on a place, with a count or a dot (`badge`).
- An icon action in navigation chrome, after the places or on its own in a sidebar footer (`NavAction`).
- A badge on a control that stands in for the strip, such as the button that opens a hidden sidebar (`NavBadgeMark`).

## Use something else when

| Situation | Use |
| --- | --- |
| Sections of one page | [Tabs](tabs.md) |
| Two to five views or modes of one panel | [Segmented control](segmented-control.md) |
| Steps in a flow | [Steps](step-indicator.md) |
| A list of actions | [Dropdown menu](dropdown-menu.md) |
| Picking what the rest of a panel shows, from a list | [List row](list-row.md) |
| A count after a section title | [Section](section-header.md) |
| A state next to a thing | `StatusDot` or `StatusBadge` from [Status row](status-row.md) |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `NavStrip` | component (`forwardRef<HTMLDivElement>`) | The strip: a `tablist` of places and an optional row of trailing actions. |
| `NavStripItem` | component (`forwardRef<HTMLButtonElement>`) | One place, a `tab`. |
| `NavAction` | component (`forwardRef<HTMLButtonElement>`) | An icon action in navigation chrome. |
| `NavBadgeMark` | component (`span`) | The count or dot on its own. |
| `NavStripVariant` | type | `"inline" \| "captioned"` |
| `NavBadgeTone` | type | `"neutral" \| "attention" \| "failed"` |
| `NavBadge` | type | `{ count?: number; tone?: NavBadgeTone }` |

## Props

### `NavStrip`

Passes no other props. Its `ref` is the outer `div`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `label` | `string` | required | `aria-label` of the `tablist` ("Apps"). |
| `variant` | `NavStripVariant` | `"inline"` | `inline` sits in a track and names only the selected place. `captioned` has no track, names every place and splits the row evenly. |
| `scopeKey` | `string` | none | What the places belong to, such as the open project. The thumb slides between places in one scope and jumps when the scope changes. |
| `trailing` | `ReactNode` | none | `NavAction`s after the places, outside the `tablist`. |
| `className` | `string` | none | Merged onto the outer `div`. |
| `children` | `ReactNode` | required | `NavStripItem`s, each optionally inside a `span role="none"`. |

### `NavStripItem` and `NavAction`

Both render [Button](button.md) (`variant="ghost"`, `size="icon"`, `type="button"`) and pass every other `Button` prop to it, and through it every native `button` prop (`onClick`, `disabled`, `aria-*`, `data-*`). `children`, `size` and `variant` are not accepted. Props you pass are spread after the component's own, so `aria-label`, `role`, `tabIndex` or `aria-selected` from a caller win.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `icon` | `ReactNode` | required | Usually `<Icon name="…" aria-hidden="true" />`. |
| `label` | `string` | required | `aria-label`, the visible name when shown, and the default tooltip. |
| `badge` | `NavBadge` | none | A count or a dot on the glyph. It is `aria-hidden`; say the same in `aria-label` ("Team · 3"). |
| `tooltip` | `ReactNode` | `label` when the name is not visible | Tooltip on hover and focus. `null` shows none, for example while dragging. |
| `tooltipSide` | `"top" \| "right" \| "bottom" \| "left"` | `bottom` in `inline` or alone, `top` in `captioned` | Side of the tooltip. Use `top` in a footer. |
| `className` | `string` | none | Merged last into the button's classes. |

`NavStripItem` only:

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `selected` | `boolean` | `false` | Raised pill, the name, a filled glyph, `aria-selected="true"` and the one tab stop. |
| `openElsewhere` | `boolean` | `false` | A 1 px inner outline on a place open in another pane, `inline` only, and not when selected. Sets `data-open-elsewhere` whenever the place is not selected, in `captioned` too. |

A caller's `aria-current="page"` reaches a place too (caller props are spread last) but draws nothing: only `NavAction` styles `aria-current` (`nav-strip.tsx:436`). `RailSpaceTile.tsx:198` sets it from its own `active` beside `selected={isShowing}`; don't add it elsewhere, since `selected` already says which place is chosen.

`NavAction` only:

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `active` | `boolean` | `false` | The action whose page is open: flat `bg-state-active` fill, filled glyph, `aria-current="page"`. The fill keys off `aria-current="page"`, so a caller's own `aria-current` gets the fill without the filled glyph. |

### `NavBadgeMark`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `badge` | `NavBadge` | required | `count` draws a number (above 99 shows "99+"); leave `count` out for a dot. `tone` defaults to `"attention"`. |
| `className` | `string` | none | Position it, for example `absolute -top-px -right-px`. |

### `NavBadge` tones

| Tone | Meaning (source comment and catalog) | Fill | Text |
| --- | --- | --- | --- |
| `attention` (default) | Work waiting on the person | `bg-attention` | attention mixed 20 % with ink (with canvas in dark) |
| `failed` | Something went wrong | `bg-destructive` | `text-destructive-foreground` |
| `neutral` | A notice that waits on nobody, such as a waiting update or an offline machine | `bg-(--chrome-foreground)` | `text-background` |

## Variants and sizes

The catalog's size table, with the source classes behind it. Coarse pointer means any touch device, phone or tablet.

| Part | Fine pointer | Coarse pointer | Radius |
| --- | --- | --- | --- |
| Inline strip (track) | 36 px tall, 3 px padding, 2 px gaps | 42 px | 12 px (`rounded-xl`) |
| Inline place, height | 30 px (`h-7.5`) | 36 px | 9 px (`--radius-xl` minus 3 px) |
| Inline place, not selected, width | 28 px, shrinks to 24 px first | 36 px | 9 px |
| Inline place, selected, width | at least 40 px, 8 px side padding, grows with the name | same | 9 px |
| Action in an inline strip | 30 px tall, 28 px wide | 36 × 36 px | 9 px |
| Action on its own, as in a footer | 28 × 28 px | 36 × 36 px | 8 px (`rounded-lg`) |
| Captioned place or action | 48 px tall, full column width, glyph over name with 3 px between | 48 px | 12 px |
| Glyph | 16 px inline, 22 px captioned | same | |
| Dot badge | 7 px | 7 px | full |
| Count badge | 15 px tall, at least 15 px wide, 4 px side padding | same | full |

| Text | Fine pointer | Phone (up to 767 px, coarse) |
| --- | --- | --- |
| Selected inline name | `text-sm` 13 px, `leading-none`, semibold | 15 px |
| Captioned name | `text-caption` 11 px on a 13 px line; semibold when selected, medium otherwise | 11 px |
| Count | `text-2xs` 10 px, semibold, `tabular-nums` | 11 px |

In the iOS app, `text-caption` and `text-2xs` scale with the system text size up to 1.35 times.

| Variant | Layout |
| --- | --- |
| `inline` | One flex row in a `--rail-track` track. When room runs out, unselected glyphs shrink first (`shrink-[9999]`, down to 24 px), then the selected name is cut. `trailing` sits at the end (`ml-auto`). |
| `captioned` | No track. The places and the trailing actions are each a grid of equal columns, and each group grows by its number of children, so every place and action gets the same width. A name that does not fit is cut. |

| Colour | Token |
| --- | --- |
| Track | `--rail-track`: ink 6 % (light), black 32 % (dark) |
| Thumb | `--rail-thumb` (canvas in light, ink 14 % on canvas in dark), `shadow-thumb`, and the `omnyo-rim` hairline from `apps/app/src/app.css` |
| Glyph and name, rest | `--chrome-foreground` (`muted-foreground`; `subtle-foreground` when the window is not focused) |
| Glyph and name, hover, selected, open | `text-foreground` |
| Filled glyph (selected or `active`) | ink 18 % fill inside the glyph |
| Open-elsewhere outline | inset 1 px, ink 15 % |

## States

| State | Place (`NavStripItem`) | Action (`NavAction`) |
| --- | --- | --- |
| Rest | Glyph only, `--chrome-foreground`, tooltip with the name | Glyph only (inline, alone) or glyph and name (captioned) |
| Hover | `bg-state-hover`, `text-foreground`; a selected place keeps a clear background | `bg-state-hover`, `text-foreground` |
| Focus | 2 px `ring/80` ring inside the edge (`INSET_FOCUS_RING_CLASS`) | Same |
| Pressed | Fine pointer: `--state-active` layer. Touch: scales to 0.97 unless reduced motion (`CONTROL_PRESS_FEEDBACK`) | Same |
| Selected | Raised thumb (`data-slot="nav-strip-thumb"`), name shown, semibold, filled glyph; inline badge moves after the name | Not applicable |
| Active | Not applicable | Flat `bg-state-active`, `text-foreground`, filled glyph, `aria-current="page"` |
| Menu open (`data-state="open"`) | `bg-state-active`, `text-foreground` | Same |
| Open in another pane | Inset 1 px ink outline (`inline` only) | Not applicable |
| Disabled | 50 % opacity, no pointer events, skipped by the arrow keys | 50 % opacity, no pointer events |
| Badge | Dot or count on the glyph; the glyph is cut away under it (radial mask, 5 px around a dot, 9 px around a count) so it reads on the track, a hover fill and the thumb | Same |
| More contrast (`prefers-contrast: more`) | Thumb gets a 1 px `--input` outline | |
| Forced colours | Selected place and thumb paint `Highlight` with `HighlightText`; a badge inside a selected place paints `Canvas` with `CanvasText` | |

Thumb motion: when the selection moves within one `scopeKey`, the new thumb starts where the old one was and slides home over 250 ms (`MOTION_DURATION_MS.base`) on the `smooth` curve. It does not slide under reduced motion, for moves under 1 px, or when `scopeKey` changes.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | Moves into the strip, onto the selected place. With nothing selected, every place is a tab stop. Trailing actions sit outside the `tablist`, so Tab reaches each of them. |
| Right or Down | Moves focus to the next place; wraps after the last |
| Left or Up | Moves focus to the previous place; wraps before the first |
| Home, End | Moves focus to the first or last place |
| Return or Space | Selects the focused place (a `button` click) |

The arrow keys move focus only, so passing over a place never opens it. They skip disabled places. Opening a place keeps focus on it.

Roles: the strip is a `tablist` with `aria-orientation="horizontal"` and your `label`; each place is a `tab` with `aria-selected`, named by `label`; a `NavAction` is a `button` named by `label`, with `aria-current="page"` when `active`. The thumb and badge are `aria-hidden`.

You must supply: a `label` on the strip ("Apps"); a `label` on every place and action; an `aria-label` that includes the badge count ("Team · 3") when there is a count, because the mark is hidden; `aria-hidden="true"` on the glyph. Tooltips need a `TooltipProvider` above the strip; the app has one at its root.

## Touch and phones

- On touch, inline places grow to 36 px tall and unselected ones to 36 px wide; the strip grows to 42 px. Captioned places stay 48 px.
- The app switches `AppNavRail` to `captioned` on a viewport up to 767 px (`AppNavRail.tsx:768`).
- `captioned` ignores `openElsewhere`, because a phone shows one pane.
- For a right-click menu on a place, wrap the item in `<span role="none">` and make the span the `ContextMenuTrigger`, as `RailSpaceTile.tsx:189` does. The strip sizes that span by the same shrink rules, and the menu still opens when the place is disabled.
- The mobile app (`apps/mobile`) cannot use this component, and its theme does not define `--rail-track`, `--rail-thumb` or `--chrome-foreground`.

## Rules

- Do keep place names to one short word.
- Do raise one place at a time; show an open tool or page with `NavAction active`, a flat fill, never a second pill (DESIGN.md: "only one pill is ever raised").
- Do put the badge count in `aria-label`.
- Do use `attention` and `failed` only for work waiting on the person. A waiting update or an offline machine is `neutral` (DESIGN.md, Navigation).
- Do set `tooltipSide="top"` on a `NavAction` in a footer.
- Don't pass `size`, `variant` or `children`; the types leave them out.
- Don't restyle the thumb, the track or the badge with `className`.
- Don't use `NavStrip` for sections of one page or modes of one panel.

## Tokens it uses

`--rail-track`, `--rail-thumb`, `shadow-thumb`, `--chrome-foreground`, `--radius-xl`, `rounded-lg`, `bg-state-hover`, `bg-state-active`, `--state-active`, `text-foreground`, `bg-attention`, `--attention`, `bg-destructive`, `text-destructive-foreground`, `text-background`, `--ink`, `--canvas`, `--input`, `text-sm`, `text-caption`, `text-2xs`, `INSET_FOCUS_RING_CLASS`, `CONTROL_PRESS_FEEDBACK`, `MOTION_DURATION_MS.base`, `smooth` ease, `.omnyo-rim`. See [Color](../foundations/color.md), [States](../foundations/states.md), [Motion](../foundations/motion.md), [Focus](../foundations/focus.md), [Status tones](../foundations/status-tones.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

Family: [`count-badges`](../migration/count-badges.md). Recognise them by a 6 to 8 px dot, or a small "99+" count, coloured by hand on a navigation glyph or row. Regex: `=== "failed"\s*\?\s*"bg-destructive"|size-\[7px\] rounded-full"|rounded-full bg-destructive px-1 text-\[10px\]|-top-0\.5 -right-0\.5 size-1\.5 rounded-full bg-|data-testid="sidebar-entry-dot"` (6 matches in `apps/app/src`, `plugins` and `standalone-plugins` on 17 December 2026).

| Site | What it is | Move to |
| --- | --- | --- |
| `apps/app/src/components/sidebar/RailBadgeRowIndicator.tsx:30` | 6 px dot, `failed` → `bg-destructive`, else `bg-attention` | `NavBadgeMark badge={{ tone }}` |
| `apps/app/src/components/plugin/PluginSidebarEntry.tsx:164` | 8 px (10 px on a phone) dot on a plugin's sidebar entry, same tone rule | `NavBadgeMark` |
| `apps/app/src/components/sidebar/RailAccountButton.tsx:117` | 7 px avatar dot: `bg-destructive` when the connection is lost, else `--chrome-foreground` | `NavBadgeMark` with `failed` or `neutral` |
| `apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx:216` | 6 px `bg-warning` dot for a machine that needs attention; DESIGN.md says an offline machine is `neutral` ink | `NavBadgeMark badge={{ tone: "neutral" }}` |
| `apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx:66` | 6 px `bg-primary` dot for a waiting update; DESIGN.md says a waiting update is `neutral` ink | `NavBadgeMark badge={{ tone: "neutral" }}` |
| `apps/app/src/components/commands/CommandPaletteBody.tsx:509` | 16 px red count with "99+" on a plugin-provided palette action (`badgeCount`) | Judge: `NavBadgeMark badge={{ count, tone: "failed" }}`, or the [`count-badges`](../migration/count-badges.md) family |

Fix in place: `apps/app/src/components/sidebar/SidebarFooterBar.tsx:70` passes `aria-pressed={isSettingsActive}` as well as `active` to the Settings `NavAction`, so it reads both "current page" and "pressed". Drop `aria-pressed`; `active` already sets `aria-current="page"`.

Leave alone: unread counts in team chat (`plugins/team-chat/app/ChatSidebar.tsx`, `ThreadsView.tsx`) belong to `count-badges`; section tabs in State Machines (`standalone-plugins/state-machines/src/ui/shell.tsx:115`) and the Tasks stage `tablist` (`plugins/tasks/views/work/rail.tsx:409`) are [Tabs](tabs.md), not places.

## Example

```tsx
import { useState } from "react";
import { NAVIGATION_ICONS } from "@omnyo/shared-ui/navigation-icons";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import {
  NavAction,
  NavStrip,
  NavStripItem,
  type NavBadge,
} from "@omnyo/shared-ui/nav-strip";

const PLACES: readonly {
  id: string;
  label: string;
  icon: IconName;
  badge?: NavBadge;
}[] = [
  { id: "chats", label: "Chats", icon: NAVIGATION_ICONS.agents, badge: { count: 5 } },
  { id: "bots", label: "Bots", icon: NAVIGATION_ICONS.bots },
  { id: "team", label: "Team", icon: NAVIGATION_ICONS.team, badge: { count: 3 } },
  { id: "work", label: "Tasks", icon: NAVIGATION_ICONS.work },
];

export function AppPlaces() {
  const [selectedId, setSelectedId] = useState("chats");

  return (
    <NavStrip
      label="Apps"
      trailing={
        <NavAction
          icon={<Icon name={NAVIGATION_ICONS.tools} aria-hidden="true" />}
          label="Tools"
        />
      }
    >
      {PLACES.map(({ id, label, icon, badge }) => (
        <NavStripItem
          key={id}
          icon={<Icon name={icon} aria-hidden="true" />}
          label={label}
          aria-label={
            badge?.count === undefined ? label : `${label} · ${badge.count}`
          }
          badge={badge}
          selected={id === selectedId}
          onClick={() => setSelectedId(id)}
        />
      ))}
    </NavStrip>
  );
}
```

## Open questions

- The thumb's hairline comes from `.omnyo-rim` in `apps/app/src/app.css:2090`, not from shared-ui, and `r/nav-strip.json` ships no CSS, so outside the app's stylesheet the thumb has no rim. **Until decided:** nothing to add for code that renders inside Omnyo; don't copy the rim CSS into a plugin stylesheet.
- Badge dots come in three sizes: `NavBadgeMark` 7 px (`nav-strip.tsx:547`), `RailBadgeRowIndicator` and `SidebarUpdatesBadge` 6 px, `PluginSidebarEntry` 8 px, and nothing says whether a dot on a row should differ from one on a glyph. **Until decided:** move them onto `NavBadgeMark` at its 7 px, as the table in [Hand-written versions to replace](#hand-written-versions-to-replace) says.
