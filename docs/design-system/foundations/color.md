# Color

Choose colours by role. The default dark palette is Onyx. Light mode and saved palettes derive most neutrals from `--canvas` and `--ink`. Use status colours for meaning and honour the user's system accent. This page owns the anchors, text tiers, surfaces, fills, lines, accent,
chromatic tints, mention pills and the terminal and diff colours. Shadows and
materials are on [Elevation](./elevation.md), hover, pressed and selected fills
on [States](./states.md), status colours on [Status tones](./status-tones.md),
and the React Native copy on [Mobile tokens](./mobile-tokens.md).

| | |
| --- | --- |
| Source | [`theme.css`](../../../apps/app/src/components/ui/theme.css) owns the light and dark ramps, Onyx overrides, Tailwind mapping and accessibility rules. |
| Palettes | [`apps/app/src/lib/themes/`](../../../apps/app/src/lib/themes/index.ts) |
| Catalog | Foundations → Color (`foundations--color`), page [`theme.stories.tsx`](../../../apps/app/src/components/ui/theme.stories.tsx) |
| Tests | [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts), [`text-tier-guard.test.ts`](../../../apps/app/src/components/ui/text-tier-guard.test.ts), [`preview.test.ts`](../../../apps/app/src/lib/themes/preview.test.ts) |

## Onyx

The root uses Onyx in dark mode when no palette stylesheet is active. The app sets `data-app-palette` before first paint for saved CSS and updates it for live previews. Named and custom palettes inherit the base ramp detailed below. Restore Onyx by clearing the stylesheet. The default light palette stays independent.

| Surface | Tokens | Default dark |
| --- | --- | --- |
| Window, sidebar and sticky rows | `--window-backdrop`, `--sidebar`, `--material-chrome-edge` | `#080809` |
| Chat, title and inline content | `--canvas`, `--background`, `--card` | `#0e0e10` |
| Tool strip and account footer | `--rail-track`, `--material-bar-shadow` | `#171719` with an inset edge |
| Selected chat and active tool | `--sidebar-selected`, `--rail-thumb`, `--state-active` | `#29292d` |
| Hover | `--state-hover` | `#1e1e21` |
| Header actions and composer | `--material-panel`, `--material-composer` | `#161618` |
| User bubble and inline code | `--secondary`, `--material-code` | `#202023` and `#262629` |
| Find and its edge | `--popover`, `--border` | `#252529` and `#353539` |
| Body, secondary text and icons | `--ink`, `--muted-foreground`, `--chrome-foreground` | `#eaeaed` and `#ababb3` |
| Primary action | `--control-primary` | `#f5f5f7` |
| Success, warning and error text | `--success`, `--attention`, `--destructive-text` | `#76dfac`, `#f6bd68` and `#ff8084` |

Use `--material-onyx-canvas` and `--material-onyx-ink` only for the Onyx definition and previews that explicitly show the dark palette. All active views read semantic roles. The desktop renderer resolves CSS expressions and sends validated sRGB values including alpha to its own window. Find uses these values for the field, count, controls, focus and no-match state. It updates in place as palettes change.

The Onyx composer blurs the scrolling conversation. The [design playground](../README.md#design-playground) uses the same composer dock and adds reflections to the header actions and navigation strip in glass mode. Set `data-material-finish="matte"` on the preview document for a solid composer. Reduced transparency, extra contrast and forced colours take precedence.

| Onyx surface | Backdrop blur | Tint opacity |
| --- | --- | --- |
| Composer | `--glass-composer-blur` (24px) | `--glass-composer-opacity` (56%) |
| Menus | `--glass-popover-blur` (20px) | `--glass-popover-opacity` (76%) |
| Toasts | `--glass-toast-blur` (20px) | `--glass-toast-opacity` (68%) |

The composer and toasts share a highlight, a fine rim and an inset bevel. On supported browsers, the shared GlassLens filter bends the backdrop near the edge. The playground’s Edge refraction switch lets you isolate that effect. If frames drop, the app keeps the blur and turns off refraction.

Use `--composer-reflection-strength` for the composer highlight (5%). The dock owns the entire backdrop and rim. Keep the editor inside it flat. A second blur on the inner form paints a rectangle over the rounded corners. On Sonner notifications, put the blur and tint on the moving list item. Its filter and opacity transitions can prevent a child from sampling the conversation. The playground test checks the rendered pixels against solid fields and fine lines.

The chat title uses `--material-header-tint` over the chat background. Apply `--material-header-filter` and `--material-header-mask` to its backdrop. Keep the blur at full strength behind the title and fade it across the bottom quarter of the header. Use the solid background if the browser lacks backdrop filters or the user requests less transparency, more contrast or forced colours.

| Shared treatment | Tokens |
| --- | --- |
| Mobile sidebar veil | `--material-sidebar-backdrop` |
| Dialog and sheet backdrops | `--material-overlay`, `--material-scrim` |
| Labels on filled status marks | `--material-on-success`, `--material-on-attention` |
| Composer surface, reflection and controls | `--material-composer-glass`, `--material-composer-filter`, `--material-composer-face`, `--material-composer-reflection`, `--material-composer-shadow`, `--material-composer-button` |
| Glass labels and buttons | `--material-glass-label`, `--material-glass-control` |
| Glass lighting and edges | `--material-glass-sheen`, `--material-glass-rim`, `--material-glass-rim-width`, `--material-glass-bevel`, `--glass-edge-filter`, `--composer-rim` |
| Composer status edge | `--material-status-fade` |
| Slider and switch | `--material-knob`, `--material-knob-shadow` |
| Surface highlights | `--material-reflection`, `--material-glint`, `--material-glint-soft`, `--material-glint-medium`, `--material-glint-strong` |
| Ultracode gradient and sparkle | `--material-ultra-start`, `--material-ultra-middle`, `--material-ultra-peak`, `--material-ultra-text` |

## How to read the values

The dark column in the following tables describes the base ramp for named and custom palettes. Onyx replaces the roles above.

- Dark mode is the `dark` class on `<html>`. `applyThemeClass` in
  [`useTheme.ts`](../../../apps/app/src/hooks/useTheme.ts) toggles it.
  `@custom-variant dark (&:is(.dark *))` makes `dark:` follow the class. No
  code sets `.light`; `:root` carries the light values.
- **ink N%** means `color-mix(in oklch, var(--ink) N%, var(--canvas))`: an
  opaque step from the canvas towards the ink.
- **ink N% α** means `color-mix(in oklab, var(--ink) N%, transparent)`: a
  translucent ink tint that composites over whatever is below it.
- **ink N% (oklab)** means `color-mix(in oklab, var(--ink) N%, var(--canvas))`.
- Every `--color-*` utility is declared in `@theme inline`, so the utility
  resolves the live variable and follows palettes and modes. An opacity
  modifier (`bg-border/60`) compiles to a `color-mix` with `transparent`.
- A token with "none" in the utility column has no `--color-*` entry. Use the
  arbitrary form, for example `bg-(--window-backdrop)`.
- "N uses" counts matches in `apps/app/src`, `plugins` and
  `standalone-plugins` (tests, stories and `theme.css` excluded), not in
  `packages/shared-ui`, unless the row names a shared component.

## Anchors

| Token | Tailwind utility | Light | Dark | Use for |
| --- | --- | --- | --- | --- |
| `--canvas` | none (`bg-(--canvas)`) | `oklch(0.997 0.002 268)` | `oklch(0.21 0.011 268)` | The page colour every neutral mixes from. Read it in mixes; paint with `bg-background`. |
| `--ink` | none (`text-(--ink)`) | `oklch(0.25 0.012 268)` | `oklch(0.897 0.01 267)` | The text colour every neutral mixes towards. Paint with `text-foreground`. |
| `--background` | `bg-background` | `var(--canvas)` | `var(--canvas)` | The page and the work card. |
| `--foreground` | `text-foreground` | `var(--ink)` | `var(--ink)` | Body text, titles, icons at full strength. |

## Text tiers

| Token | Tailwind utility | Light | Dark | Use for |
| --- | --- | --- | --- | --- |
| `--foreground` | `text-foreground` | ink | ink | Primary text. |
| `--readback-foreground` | `text-readback-foreground` | `oklch(0.47 0.01 268)` | `oklch(0.715 0.008 267)` | Settled machinery in the timeline: finished steps read back at a recede tier between foreground and muted. |
| `--muted-foreground` | `text-muted-foreground` | `oklch(0.518 0.01 268)` | `oklch(0.657 0.008 267)` | Secondary text: meta, descriptions, labels, idle icons. |
| `--subtle-foreground` | `text-subtle-foreground` | `oklch(0.56 0.01 268)` | `oklch(0.605 0.008 267)` | Tertiary text: section labels, shortcuts, timestamps, the quietest icons. |
| `--chrome-foreground` | none (`text-(--chrome-foreground)`) | `var(--muted-foreground)` | `var(--muted-foreground)` | Title-bar and chrome glyphs. Drops to `--subtle-foreground` in an inactive macOS window. 3 uses: the `NavStrip` trigger and the neutral `NavBadgeMark` fill (both in `nav-strip.tsx`), and `RailAccountButton.tsx:120`. |
| `--version-upgrade` | `text-version-upgrade` | ink 96% | ink 96% | The version an update moves you to. 1 use: `UpdatesSettingsSection`. |
| `--muted-foreground-on-fill` | none | `color-mix(in oklch, var(--muted-foreground) 71%, var(--ink))` | same at 49% | Never set by hand on text. Swapped in for `--muted-foreground` inside filled surfaces; see [States](./states.md#text-on-a-fill). |
| `--subtle-foreground-on-fill` | none | `color-mix(in oklch, var(--subtle-foreground) 81%, var(--ink))` | same at 71% | As above, for `--subtle-foreground`. |
| `--card-foreground`, `--popover-foreground`, `--secondary-foreground`, `--accent-foreground` | `text-card-foreground`, `text-popover-foreground`, `text-secondary-foreground`, `text-accent-foreground` | `var(--ink)` | `var(--ink)` | The text slot of each surface or fill. All equal ink; use the slot that matches the surface. |

All four body tiers clear 4.5:1 on the canvas in both modes (guarded).
Opacity modifiers on text tokens, such as `text-subtle-foreground/75`, fall
below that floor; `DESIGN.md` forbids them for text and allows them on icons,
which need 3:1.

## Surfaces

| Token | Tailwind utility | Light | Dark | Use for |
| --- | --- | --- | --- | --- |
| `--window-backdrop` | none (`bg-(--window-backdrop)`) | ink 5% | `oklch(0.155 0.007 268)` | Title bar and sidebar behind the work card, about 1.1:1 darker than the card in both modes. With `html[data-window-vibrancy]` it turns translucent (see below). 1 use. |
| `--background` | `bg-background` | canvas | canvas | The page and the work card. 181 uses. |
| `--card` | `bg-card` | canvas | canvas | `Card`. Flush with the canvas in both modes: a card is told apart by its border and `shadow-card`, not by a tint. 134 uses. |
| `--popover` | `bg-popover` | canvas | ink 7% | The opaque floating surface. Menus and popovers use the `--material-raised` glass built from it; see [Elevation](./elevation.md#materials). |
| `--surface-elevated` | `bg-surface-elevated` | canvas | ink 10% | Dialogs, alert dialogs, sheets and drawers (`shared-ui` dialog, alert-dialog, sheet, drawer). |
| `--surface-raised` | `bg-surface-raised` | ink 2.5% α | ink 2.5% α | A faint lift inside a card or on the page: `Alert` default, quiet panels. |
| `--surface-raised-solid` | `bg-surface-raised-solid` | ink 2.5% (oklab) | same | Opaque twin of raised: `CONTEXT_CARD_CLASS`, `Notice` pending and neutral frames. |
| `--surface-recessed` | `bg-surface-recessed` | ink 6% α | ink 6% α | A sunken well: code blocks, read-only fields (`FIELD_READ_ONLY_CLASS`), `Card variant="recessed"`, the `SegmentedControl` track (`SEGMENTED_TRACK_CLASS`), `SearchField`. |
| `--surface-recessed-solid` | `bg-surface-recessed-solid` | ink 6% (oklab) | same | Opaque twin of recessed for overlays that must not double the tint, such as the queued-list scroll fades. |
| `--surface-recessed-soft-solid` | `bg-surface-recessed-soft-solid` | ink 4.2% | same | Opaque equal of a 70% recessed fill for compact controls that sit on a card that changes on hover. Only 3 standalone plugin CSS files use it. |
| `--surface-thumb` | `bg-surface-thumb` | canvas (ink 0%) | ink 21% | The raised thumb of `SegmentedControl` (`segmented-indicator`) and the active `Tabs` trigger (`data-[state=active]:bg-surface-thumb`). `NavStrip` uses `--rail-thumb` instead ([Elevation](./elevation.md#rail-and-rim)). |
| `--surface-scrim` | `bg-surface-scrim` | canvas 92% α (`color-mix(in oklab, var(--canvas) 92%, transparent)`) | same | Frosted top bars over scrolling content (`AppPageHeader`; theming.md: the thread and page header), `BlockingOverlay`, and controls floating over media (`markdown-mermaid-diagram`). |
| `--sidebar` | `bg-sidebar` | ink 2.2% | ink 4.3% | The sidebar column and its sticky tiers. 46 uses. |
| `--sidebar-foreground` | `text-sidebar-foreground` | ink | ink | Sidebar row text. |
| `--sidebar-accent` | `bg-sidebar-accent` | ink 8% | ink 12% | Sidebar row hover and open-menu fill (`SIDEBAR_ROW_INTERACTIVE_STATE_CLASS`, `SIDEBAR_ROW_ACCENT_STATE_CLASS`). |
| `--sidebar-accent-foreground` | `text-sidebar-accent-foreground` | ink | ink | Text on `--sidebar-accent`. |
| `--sidebar-border` | `border-sidebar-border` | ink 14% | ink 18.1% | Lines inside the sidebar. |
| `--sidebar-ring` | `ring-sidebar-ring` | `var(--primary)` | `var(--primary)` | The section drop-target ring (`SIDEBAR_SECTION_DROP_TARGET_CLASS`). |
| `--omnyo-sidebar-shield` | none | `var(--material-chrome-solid)` | same | The opaque layer painted under translucent sticky sidebar rows so scrolled rows do not show through. `[data-framed]` uses `var(--material-chrome-edge)`. |

## Fills and actions

| Token | Tailwind utility | Light | Dark | Use for |
| --- | --- | --- | --- | --- |
| `--secondary` | `bg-secondary` | ink 8% | ink 13% | `Button variant="secondary"` and other low-emphasis fills. |
| `--accent` | `bg-accent` | ink 8% | ink 13% | Highlight slots in stock components: calendar ranges, the `Toggle` on state (`data-[state=on]:bg-accent`), the active mode tab in `resource/collection`. Same value as secondary; kept apart for its component slots. |
| `--muted` | `bg-muted` | ink 11% | ink 16% | A stronger neutral fill: the avatar fallback, the secondary button's hover (`hover:bg-muted`), chips, the active question tab in `QuestionForm`; the shared `Table` row selects with `data-[state=selected]:bg-muted` (see [States](./states.md#open-questions)). 59 bare uses. |
| `--primary` | `bg-primary`, `text-primary` | `oklch(0.27 0.014 268)` | `oklch(0.82 0.008 267)` | The palette's accent. Near-ink in the default palette, a hue in the others. Feeds `--ring`, `--sidebar-ring`, `--surface-selected`, light `--control-primary` and light `--system-accent` (dark `--system-accent` is ink 50%). |
| `--primary-foreground` | `text-primary-foreground` | `var(--canvas)` | `oklch(0.2178 0.011 268)` | Text on `--primary`. |
| `--control-primary` | `bg-control-primary` | `var(--primary)` | `color-mix(in oklch, var(--ink) 40%, oklch(0.995 0.003 267))` | The default `Button` fill, the ink button. |
| `--control-primary-foreground` | `text-control-primary-foreground` | `var(--canvas)` | `var(--canvas)` | Text on the default button. |
| `--control-primary-hover` | `bg-control-primary-hover` | `color-mix(in oklch, var(--control-primary) 84%, var(--canvas))` | same at 88% | The default button's hover. |

## Lines

| Token | Tailwind utility | Light | Dark | Use for |
| --- | --- | --- | --- | --- |
| `--border` | `border-border` (also the default: `* { @apply border-border }`) | ink 14% | ink 19.4% | Card, field and control edges. Opaque. |
| `--border-hairline` | `border-border-hairline`, `bg-border-hairline` | ink 12% α | ink 20% α | Translucent dividers that sit over any surface: menu separators, read-only field edges, list dividers. |
| `--border-seam` | `border-border-seam`, `divide-border-seam` | ink 9.5% | ink 11% | App-shell seams between the nav, sidebar, split panes and panels, and the `StatusList` dividers. |
| `--border-seam-vertical` | `border-border-seam-vertical` | `var(--border-seam)` | same | Compatibility alias for plugin CSS written before seams were unified. Do not use in new code. |
| `--input` | `border-input` | ink 46% | ink 50% | Checkbox and radio edges, the unchecked switch track (`bg-input`), and other control edges that must reach 3:1. |
| `--card-edge` | none (`border-(--card-edge)`) | ink 10% α | ink 8% α | The framed work card's outline (`sidebar.tsx:153`, `border-y border-l`) and the 1 px lines between its list, content and inspector columns (`ThreadSecondaryPanel.tsx`); under increased contrast, the selected sidebar row's inset edge (`app.css`). 6 uses. |
| `--ring` | `ring-ring`, `outline-ring` | `var(--primary)` | `var(--primary)` | The focus ring colour. Classes are on [Focus](./focus.md). |

Order, guarded in both modes: fills (`secondary`, `accent`, `muted`) sit below
`border`, which sits at or below `input`.

Line thickness, `--hairline` (1 px, 0.5 px on 2x screens), is on
[Size and shape](./size-and-shape.md).

[`theming.md`](../../../plugins/omnyo-guide/skills/omnyo-cli/references/theming.md)
is out of date on three points: it gives `--input` as about ink 30% (code:
46% light, 50% dark), `--border-hairline` as about ink 15% (code: 12% α light,
20% α dark), and calls the `--pill-*` tokens fixed literals (only
`--pill-shadow` is). The values on this page are read from `theme.css`.

## Accent and selection

| Token | Tailwind utility | Light | Dark | Use for |
| --- | --- | --- | --- | --- |
| `--system-accent` | none (`bg-(--system-accent)`) | `var(--primary)` | ink 50% | Checked controls and the highlighted menu item (`MENU_ITEM_NEUTRAL_STATE_CLASS`). |
| `--system-accent-foreground` | none | `var(--primary-foreground)` | `#ffffff` | Text on `--system-accent`. |
| `--system-selection` | none | `var(--system-accent)` | same | The selected sidebar row while the thread list has keyboard focus in the active window. |
| `--system-selection-foreground` | none | `var(--system-accent-foreground)` | same | Text and icons on `--system-selection`. |
| `--system-accent-user`, `--system-selection-user` | none | not defined in CSS | not defined | Set inline on `<html>` by [`DesktopWindowReporter.tsx`](../../../apps/app/src/lib/desktop-window/DesktopWindowReporter.tsx) from the macOS accent colour. Read only by the `html[data-system-accent]` block. |

On macOS the desktop app sets two attributes on `<html>`
([`DesktopWindowReporter.tsx`](../../../apps/app/src/lib/desktop-window/DesktopWindowReporter.tsx)):

| Attribute | Token changes |
| --- | --- |
| `data-system-accent` (an accent other than Multicolor) | `--system-accent: var(--system-accent-user)`, `--system-selection: var(--system-selection-user)`, both foregrounds `#ffffff`, `--ring: var(--system-accent-user)` |
| `data-window-focused="false"` | `--system-accent`: ink 60%; `--system-accent-foreground: var(--canvas)`; `--system-selection: var(--sidebar-selected)`; `--system-selection-foreground: var(--sidebar-foreground)`; `--ring: var(--primary)`; `--chrome-foreground: var(--subtle-foreground)` |

`data-window-focused="false"` comes later in the file, so it wins over
`data-system-accent`. An inactive window swaps tokens and never uses opacity.
`DESIGN.md` (line 360) says the inactive accent is ink 55%; `theme.css:1759`
sets ink 60%. Never write either value: the attribute swaps the token for you.

## Chromatic tints

| Token | Tailwind utility | Light | Dark | Use for |
| --- | --- | --- | --- | --- |
| `--timeline-accent` | `text-timeline-accent`, `bg-timeline-accent` | `oklch(0.55 0.1 250)` (about 5:1 on white) | `oklch(0.72 0.09 250)` | The one tint in the timeline; the running (`active`) status mark. |
| `--file-accent` | `text-file-accent` | `var(--timeline-accent)` | same | File-path titles in the timeline and file names in file trees (`monaco-editor`). |
| `--diff-added` | `text-diff-added`, `bg-diff-added` | `oklch(0.4 0.13 163)` | `oklch(0.77 0.17 163)` | Added lines and `+N` counts. |
| `--diff-removed` | `text-diff-removed`, `bg-diff-removed` | `oklch(0.4 0.17 28)` | `oklch(0.72 0.19 22)` | Removed lines and `-N` counts. |
| `--pr-merged` | `text-pr-merged`, `bg-pr-merged` | `oklch(0.53 0.2 295)` | `oklch(0.68 0.18 295)` | The merged pull-request dot, the one chromatic PR state. |
| `--brand-discord` | `text-brand-discord` | `oklch(0.5774 0.2091 273.85)` | `var(--foreground)` | Discord mark. 0 uses in web or mobile components; `apps/mobile/global.css:53` maps it. The catalog's former migration list marks it "Unused → Remove" (with the mobile mapping): do not use it. |
| `--sidebar-search-match` | none (`bg-(--sidebar-search-match)`) | `color-mix(in oklab, oklch(0.8 0.13 88), var(--canvas) 76%)` | same with canvas 80% | The manilla highlight on a search match. 1 use: `ThreadTitleMentions.tsx:1038`. |

Status colours (`--destructive`, `--warning`, `--attention`, `--success` and
their text and surface tokens) are on [Status tones](./status-tones.md).

## Mention pills

Prompt mention pills in the composer. Every face derives from the anchors so a
palette tints the pill.

| Token | Tailwind utility | Light | Dark | Use for |
| --- | --- | --- | --- | --- |
| `--pill-surface` | none (CSS `background: var(--pill-surface)`, `app.css` line 430) | `linear-gradient(to bottom, ink 4.4%, ink 4.7%)` | ink 13% → ink 11.9% | Pill face. |
| `--pill-surface-border` | none | `var(--border)` | same | Pill edge. |
| `--pill-foreground` | none | `var(--ink)` | same | Pill label. |
| `--pill-icon` | none | `var(--ink)` | same | Pill icon. |
| `--pill-shadow` | none | `0 1px 1px 0 oklch(0.2 0 0 / 0.02)` | `0 1px 1px 0 oklch(0 0 0 / 0.08)` | Pill drop. The only literal in the set. |
| `--pill-surface-selected` | none | ink 11.8% → ink 13% | ink 20.7% → ink 18.7% | Selected pill face. |
| `--pill-surface-selected-border` | none | ink 19.2% | ink 25.2% | Selected pill edge. |

## Terminal and diff renderer

| Token | Tailwind utility | Light | Dark | Use for |
| --- | --- | --- | --- | --- |
| `--ansi-0` … `--ansi-15` | none | `#000000 #a11616 #13704a #7f6a00 #1f5ca6 #8a2f8a #0b6f88 #3d3d3d #3a3a3a #d32f2f #197c52 #a35f00 #2666b0 #9b349b #0f7798 #1f1f1f` | `#858585 #d85e5e #0dbc79 #e5e510 #3c88dc #c85ac8 #11a8cd #e5e5e5 #9a9a9a #ff6f6f #23d18b #f5f543 #5aaaf2 #d670d6 #29b8db #ffffff` | ANSI colours 0–15 in terminal output. |
| `--ansi-bg-fg-0` … `--ansi-bg-fg-15` | none | all `#ffffff` | all `#000000` | Text drawn on an ANSI background colour. |
| `--diffs-light-bg`, `--diffs-light`, `--diffs-light-addition-color`, `--diffs-light-deletion-color` | none | `var(--background)`, `var(--foreground)`, `var(--diff-added)`, `var(--diff-removed)` | (light branch only) | Inputs the `@pierre/diffs` renderer reads in light mode. |
| `--diffs-dark-bg`, `--diffs-dark`, `--diffs-dark-addition-color`, `--diffs-dark-deletion-color` | none | (dark branch only) | the same four mappings | Inputs the renderer reads in dark mode. Declared in `.dark`. |

The ANSI hex values are the only hex colours in the theme blocks, apart from
dark `--system-accent-foreground: #ffffff` (and the same `#ffffff` in the
`html[data-system-accent]` override). Every built-in palette sets its own
`--ansi-0…15` and `--ansi-bg-fg-0…15`. Catppuccin sets them in both blocks;
Nord, Dracula, Solarized and Gruvbox set them only in `:root, .light`, and
because that block also matches in dark mode, the same ANSI set applies in
both modes. That is by design (see [Palettes](#palettes)).

## Colour tokens outside `theme.css`

These are colour roles declared elsewhere. They are listed so a migrator does
not invent a duplicate.

| Token | Where | Light | Dark | Use for |
| --- | --- | --- | --- | --- |
| `--timeline-meta` (`text-timeline-meta`) | [`app.css`](../../../apps/app/src/app.css) lines 3–20 | ink 62% | same | Timeline meta text. |
| `--timeline-figure` (`text-timeline-figure`) | `app.css` | ink 58% | same | Timeline figures. |
| `--timeline-rail` (`bg-timeline-rail`) | `app.css` | ink 15% | same | The timeline step rail. |
| `--scrollbar-thumb`, `-container`, `-hover`, `-active` | `app.css` lines 162–201 | foreground 12%, 24%, 40%, 52% α | 14%, 28%, 44%, 56% α | Custom desktop scrollbars; see [Scrollbars](#scrollbars). |
| `--sh-keyword`, `--sh-string`, `--sh-class`, `--sh-property`, `--sh-entity`, `--sh-jsxliterals` | [`markdown-code-highlight.css`](../../../apps/app/src/components/ui/markdown-code-highlight.css), scoped to `.omnyo-code-highlight` | oklch literals (for example keyword `oklch(0.5 0.16 18)`) | lighter oklch literals (keyword `oklch(0.74 0.14 18)`) | Syntax hues in Markdown code blocks. They do not follow palettes. |
| `--sh-identifier`, `--sh-sign`, `--sh-comment`, `--sh-space` | same file | `var(--foreground)`, `var(--muted-foreground)`, `var(--subtle-foreground)`, `inherit` | same | The neutral syntax roles; they follow palettes. Added and removed diff lines set identifier and sign to `--diff-added` / `--diff-removed`. |
| `--omnyo-brand` | [`onboarding-brand.css`](../../../apps/app/src/components/onboarding/onboarding-brand.css) | `oklch(0.67 0.22 35.9)` | `oklch(0.704 0.192 37.1)` | Onboarding brand orange only. |
| `UNREAD_BADGE_FILL` and favicon colours | [`favicon-color-preference.ts`](../../../apps/app/src/lib/favicon-color-preference.ts) | `#e00000` and 8 hex values | n/a | Canvas-drawn favicons; CSS variables cannot reach them. |

### Scrollbars

[`app.css`](../../../apps/app/src/app.css) 162 to 210 sets the scrollbar
variables, and 253 to 369 draws them on every screen that can hover with a
fine pointer, except the iOS and Android apps (`data-native-platform`). macOS
is not excluded.

| Part | Value | Source |
| --- | --- | --- |
| Width | 10 px, thumb inset by a 3 px transparent border (2 px on hover). 8 px with a 2 px border in `textarea`, `[contenteditable]`, the composer editor (`[data-promptbox-editor-scroll]`) and Glance (`[data-omnyo-glance-scroll]`). | `app.css` 162–166, 204–210 |
| Thumb, light | foreground 12 % at rest, 24 % while the pointer is over its container, 40 % on hover, 52 % while dragged | `app.css` 167–183 |
| Thumb, dark | 14 %, 28 %, 44 %, 56 % | `app.css` 186–201 |
| Track, corner | Transparent; the track is inset 4 px; no arrow buttons | `app.css` 275–277, 334, 343 |
| Browsers without `::-webkit-scrollbar` | `scrollbar-width: thin` with the 24 % container thumb | `app.css` 359–368 |
| `.thread-scrollbar`, `[data-sidebar="content"]` | `scrollbar-gutter: stable`, so content does not shift when the bar appears | `app.css` 348–355 |
| `.persistent-scrollbar` | Always-visible 10 px bar with the 24 % thumb, for two-axis data such as the CSV preview | `app.css` 985–1009 |

To hide a scrollbar, use `.no-scrollbar` (`app.css:964`; one use,
`SecondaryPanelTabStrip.tsx:865`). The global
rule also skips any class containing `scrollbar-width:none`, and `app.css:970`
hides the WebKit bar for it, so the six lines that write
`[scrollbar-width:none]` need nothing else: `RemotePathBrowser.tsx:553`,
`FooterStatusLine.tsx:87`, `ComposerRailExtras.tsx:64`,
`PromptBoxInternal.tsx:4482`, `packages/shared-ui/src/components/ui/tabs.tsx:25`
and `plugins/plugin-api-docs/src/scroll-edges.ts:4` (the first and last also
add a redundant `[&::-webkit-scrollbar]:hidden`). Plugin CSS writes
`scrollbar-width: none` and `::-webkit-scrollbar { display: none }`
(`standalone-plugins/chat-topics/app.css` 16, 20).
`plugins/inline-vis/frame.ts:204` hides the bar inside a sandboxed frame that
cannot load `app.css`; keep it.

## Palettes

A palette is a CSS string injected into `<style id="omnyo-app-theme">`, which
[`index.ts`](../../../apps/app/src/lib/themes/index.ts) appends last in
`<head>`, so a palette's `:root, .light` and `.dark` blocks win over
`theme.css` by source order. The committed CSS is cached in `localStorage`
under `omnyo.appThemeCss` and replayed before first paint
(`applyCachedAppThemeCss`). `previewAppThemeCss` swaps it without saving;
`clearAppThemePreview` restores the committed CSS.

| Palette | Light canvas / ink / primary | Dark canvas / ink / primary | Source |
| --- | --- | --- | --- |
| `default` | `theme.css` values (no CSS) | `theme.css` values | none |
| `nord` | `#eceff4` / `#2e3440` / `#5e81ac` | `#2e3440` / `#d8dee9` / `#88c0d0` | [`nord.ts`](../../../apps/app/src/lib/themes/nord.ts) |
| `dracula` | `#f8f8f2` / `#282a36` / `#7d5bbe` | `#282a36` / `#f8f8f2` / `#bd93f9` | [`dracula.ts`](../../../apps/app/src/lib/themes/dracula.ts) |
| `solarized` | `#fdf6e3` / `#073642` / `#268bd2` | `#002b36` / `#93a1a1` / `#268bd2` | [`solarized.ts`](../../../apps/app/src/lib/themes/solarized.ts) |
| `gruvbox` | `#fbf1c7` / `#3c3836` / `#076678` | `#282828` / `#ebdbb2` / `#83a598` | [`gruvbox.ts`](../../../apps/app/src/lib/themes/gruvbox.ts) |
| `catppuccin` | `#eff1f5` / `#4c4f69` / `#8839ef` | `#1e1e2e` / `#cdd6f4` / `#cba6f7` | [`catppuccin.ts`](../../../apps/app/src/lib/themes/catppuccin.ts) |

What a built-in palette overrides:

| Block | Tokens |
| --- | --- |
| `:root, .light` | `--canvas`, `--ink`, `--primary`, `--primary-foreground`, `--muted-foreground`, `--subtle-foreground`, `--readback-foreground`, `--timeline-accent`, `--file-accent`, `--destructive`, `--destructive-text`, `--warning`, `--warning-text`, `--attention`, `--attention-text`, `--success`, `--diff-added`, `--diff-removed`, `--pr-merged`, `--ansi-0…15`, `--ansi-bg-fg-0…15` |
| `.dark` | Nord, Dracula, Solarized, Gruvbox: the same list without the three text tiers and without `--ansi-*` / `--ansi-bg-fg-*`. Catppuccin: the full list, including the three tiers and the ANSI set, plus `--destructive-foreground` in both blocks. |

Everything else (surfaces, fills, lines, state layers, shadows, materials)
re-derives from the new anchors and primary. Nord, Dracula, Solarized and
Gruvbox set the tiers as ink 70% (muted), ink 58% (subtle) and ink 64%
(readback); Catppuccin sets hex values. A palette's `:root, .light` block
also matches in dark mode, so its tier mixes and ANSI colours apply there too
unless its `.dark` block sets them again. That is by design:
[`theming.md`](../../../plugins/omnyo-guide/skills/omnyo-cli/references/theming.md)
(lines 59–63) tells authors to put mode-independent values (the tier mixes,
the ANSI set, fonts) only in `:root, .light`. So in dark mode Nord, Dracula,
Solarized and Gruvbox show ink 70/58/64% mixes of their dark anchors, not
`theme.css`'s dark tiers, and the ANSI set from their `:root, .light` block.
The mobile theme generator replays the same cascade. No palette sets
`--success-foreground`; it re-derives from `--success`.

Other palette sources:

- **Custom themes**: `<data-dir>/theme/<name>/theme.css`, listed by
  `omnyo theme dir`. `customCss` is capped at 256,000 characters
  (`CUSTOM_THEME_CSS_MAX_LENGTH` in
  [`app-theme.ts`](../../../packages/domain/src/app-theme.ts)).
- **Plugin themes**: a plugin manifest's `"omnyo": { "themes": [{ "id", "name", "css" }] }`,
  listed as `plugin:<pluginId>:<id>` (`formatPluginThemeId`).
- Authoring guide:
  [`theming.md`](../../../plugins/omnyo-guide/skills/omnyo-cli/references/theming.md)
  and the theme-preview skill
  [`SKILL.md`](../../../plugins/theme-preview/skills/omnyo-theme-authoring/SKILL.md).

## Window, contrast, transparency and forced colours

| Condition | Token changes |
| --- | --- |
| `html[data-window-vibrancy]` (macOS native vibrancy, set by `useWindowVibrancyAttribute.ts`) | `--window-backdrop`: light `color-mix(in oklab, <ink 5%> 55%, transparent)`, Onyx stays solid, other dark palettes use `color-mix(in oklab, oklch(0.155 0.007 268) 72%, transparent)`. `html` and `body` turn transparent; `[data-app-ambient]` is hidden. |
| `[data-framed]` (framed sidebar) | `--omnyo-sidebar-shield: var(--background)` |
| `prefers-contrast: more`, light | `--border` ink 32%; `--border-hairline` ink 45% α; `--border-seam` ink 24%; `--input` ink 55%; `--muted-foreground` `oklch(0.36 0.01 268)`; `--subtle-foreground` `oklch(0.4 0.01 268)`; `--card-edge` ink 40% α |
| `prefers-contrast: more`, dark | `--border` ink 42%; `--border-hairline` ink 50% α; `--border-seam` ink 30%; `--input` ink 60%; `--muted-foreground` `oklch(0.88 0.008 267)`; `--subtle-foreground` `oklch(0.82 0.008 267)`; `--destructive-text` `oklch(0.74 0.14 22)`; `--card-edge` ink 40% α |
| `forced-colors: active` | `--ring: Highlight`; `--border`, `--border-hairline` and `--material-line`: `CanvasText`. State and control rules are on [States](./states.md#forced-colours). |

The contrast and transparency blocks also change state layers and materials;
those rows are on [States](./states.md) and [Elevation](./elevation.md).
There is no coarse-pointer colour change.

## Class tokens: `chrome-style-tokens`

[`chrome-style-tokens.ts`](../../../packages/shared-ui/src/components/ui/chrome-style-tokens.ts),
imported by 22 files in `apps/app` and `plugins` (19 app, 3 plugin), plus
`prompt-stack-disclosure.tsx` and `sidebar-customize-panel.tsx` in
`shared-ui`. The "Uses" column counts files. App import `@omnyo/shared-ui/chrome-style-tokens`, plugin
import `@/components/ui/chrome-style-tokens`, standalone plugins install
[`chrome-style-tokens.json`](../../../packages/plugin-registry/r/chrome-style-tokens.json).
It is a class-names module, so it has no catalog page; the components that use
it show the result.

| Export | Value | Use for | Uses |
| --- | --- | --- | --- |
| `CHROME_SECTION_LABEL_CLASS` | `text-xs font-normal leading-5 text-subtle-foreground` | A quiet section label in chrome | 5 |
| `SIDEBAR_DISCLOSURE_ACTION_CLASS` | `text-sm leading-5 text-subtle-foreground [&>[data-icon-root]]:size-3.5` | A sidebar disclosure action | 0 |
| `CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS` | `text-subtle-foreground hover:text-muted-foreground data-[state=open]:text-subtle-foreground` | Icon buttons in chrome that brighten one tier on hover | 15 |
| `CONTEXT_CARD_CLASS` | `rounded-2xl border border-border bg-surface-raised-solid` | The context card frame | 3 |
| `CONTEXT_CARD_INSET_CLASS` | `p-1` | Its inner padding | 1 |
| `CONTEXT_CARD_SEGMENT_CLASS` | `min-h-6 px-2 py-1 rounded-xl` | A segment inside the card | 1 |
| `CONTEXT_CARD_TOGGLE_CLASS` | `flex cursor-pointer items-center text-xs transition-colors hover:bg-state-hover` | A toggle row inside the card | 1 |
| `CONTEXT_CARD_CHEVRON_CLASS` | `` `size-3.5 shrink-0 text-subtle-foreground ${DISCLOSURE_CHEVRON_TRANSITION}` `` | Its chevron (motion from [Motion](./motion.md)) | 0 |

## Raw value → token

Counts are matches in `apps/app/src`, `plugins` and `standalone-plugins`
(`.ts`, `.tsx`, `.css`; tests, stories, fixtures, `node_modules` and
`theme.css` excluded), taken on 17 Dec 2026. Status fills are on
[Status tones](./status-tones.md#raw-value--token), hover and selection on
[States](./states.md#raw-value--token), shadows and scrims on
[Elevation](./elevation.md#raw-value--token).

### Neutral fills with an opacity modifier (137)

| Raw value | Count | Replace with |
| --- | --- | --- |
| `bg-muted/40` | 21 | A resting well: `bg-surface-recessed`. A hover: `hover:bg-state-hover`. |
| `bg-muted/60` | 14 | Placeholder bars in wireframes: `Skeleton` ([Skeleton](../components/skeleton.md)). A well: `bg-surface-recessed`. |
| `bg-muted/30` | 11 | `bg-surface-raised` (faint) or `bg-surface-recessed` (sunken) |
| `bg-muted/25`, `/20`, `/15`, `/10` | 5, 3, 2, 1 | `bg-surface-raised` |
| `bg-muted/50`, `/70`, `/35` | 3, 3, 1 | `bg-surface-recessed` |
| `bg-foreground/2`, `/3`, `/4`, `/5`, `/6`, `/8` | 1, 2, 1, 1, 1, 3 | `bg-surface-raised` (2.5%), `bg-state-hover` (5.9% light) or `bg-surface-recessed` (6%) by role |
| `bg-foreground/10`, `/12`, `/15` | 4, 1, 4 | `bg-state-active` (11.8% light) when it marks a state; else `bg-muted` |
| `bg-foreground/20`, `/40`, `/50`, `/60`, `/70` | 1, 4, 1, 3, 1 | No token: keep. Markers, scrubber handles and decorative bars. Ask before adding one. |
| `bg-foreground/86`, `/90` | 1, 1 | Ink-button hover: `Button` default uses `bg-control-primary-hover` |
| `bg-muted-foreground/15`, `/20`, `/40`, `/50`, `/60` | 1 each | No token: keep (meter and bar fills) |
| `bg-accent/10`, `/20`, `/50` | 1 each | `bg-state-hover` (hover), `bg-secondary` (rest) |
| `bg-accent-foreground/35`, `/50` | 2, 1 | No token: keep (decorative) |
| `bg-sidebar-accent/40`, `/50` | 2, 2 | `bg-sidebar-accent` or `--omnyo-sidebar-open-in-split-background` for "open elsewhere" ([States](./states.md)) |
| `bg-sidebar-foreground/8`, `/10`, `/12`, `/45` | 1, 2, 2, 2 | `bg-state-hover` / `bg-state-active`; `/45` no token: keep |
| `bg-state-hover/50` | 3 | `bg-surface-raised` |
| `bg-surface-raised/50` | 2 | `bg-surface-raised` |
| `bg-surface-recessed/40`, `/50`, `/55`, `/70` | 1, 6, 5, 2 | `bg-surface-raised` (≤ 50%), `bg-surface-recessed-soft-solid` (70% on a card that changes) |
| `bg-subtle-foreground/60` | 1 | No token: keep (marker) |
| `bg-primary-foreground/15` | 1 | No token: keep (on a primary fill) |

### Lines with an opacity modifier (61, plus 4 `bg-*` lines)

| Raw value | Count | Replace with |
| --- | --- | --- |
| `border-border/70` | 14 | `border-border-seam` (opaque, between panels) or `border-border-hairline` (over tinted or translucent surfaces) |
| `border-border/60` | 12 | as above |
| `border-border/35`, `/50`, `/80` | 4, 2, 2 | `border-border-hairline` (≤ 50%), `border-border` (80%) |
| `divide-border/60` | 3 | `divide-border-seam` |
| `ring-border/60` | 1 | `ring-border-hairline` |
| `bg-border/60` | 2 | `bg-border-hairline` (a 1 px rule: `h-(--hairline) bg-border-hairline`) |
| `bg-sidebar-border/50`, `/60` | 1, 1 | `bg-border-hairline` |
| `border-foreground/10`, `/14` | 4, 1 | `border-border-hairline` |
| `border-foreground/25` | 1 | `border-border` |
| `border-foreground/40`, `/50` | 4, 1 | Selected edge: `border-surface-selected-border` ([States](./states.md)). Drag-over edge: the shared `FileDropZone` itself uses `data-[dragging=true]:border-foreground/50`, so match it or use `FileDropZone`. Else `border-input`. |
| `border-muted-foreground/50`, `/75` | 3, 1 | `border-input` (control edge, 3:1) |
| `border-subtle-foreground/60` | 1 | `border-input` |
| `border-input/50` | 1 | `border-border` |
| `border-accent/40` | 1 | `border-border-hairline` |
| `border-border-seam-vertical/60` | 1 | `border-border-seam` (the alias is retired) |
| `ring-foreground/15` | 1 | `ring-border-hairline` |
| `ring-sidebar-foreground/25`, `ring-subtle-foreground/25` | 1, 2 | `ring-border` |

### Hand-made ink and primary buttons

| Raw value | Count | Replace with |
| --- | --- | --- |
| `bg-foreground … text-background` on a button | 7 (for example [`chat-notices.tsx:141`](../../../plugins/push-notifications/chat-notices.tsx), [`local-voice/app.tsx:247`](../../../standalone-plugins/local-voice/app.tsx)) | `Button` default (`bg-control-primary text-control-primary-foreground shadow-control-primary`), see [Button](../components/button.md) |
| `bg-primary` on a button | 5 (`UpdatesSettingsSection.tsx:151`, `AppErrorBoundary.tsx:70`, `SlackImportView.tsx:1114` and `:1149`, `wireframes.tsx:1056`) | `Button` default |
| `bg-primary` elsewhere | 17 of 22 | Keep where it is the palette accent (a progress fill, a slider range); a selected state is `bg-surface-selected` ([States](./states.md)) |

### Tailwind palette and keyword colours

| Raw value | Count | Replace with |
| --- | --- | --- |
| `bg-white` behind a QR code | 2 ([`MobileAppSection.tsx:76`](../../../apps/app/src/components/settings/MobileAppSection.tsx), [`connect/app.tsx:324`](../../../plugins/connect/app.tsx)) | No token: keep. A QR code needs a white quiet zone in every palette. |
| `bg-white` behind an embedded page | 1 ([`docs/app.tsx:1441`](../../../plugins/docs/app.tsx)) | No token: ask (an iframe page that assumes white) |
| `text-white`, `bg-black/N` over media | 38 | See [Elevation](./elevation.md#raw-value--token), media scrims |

### Hex, rgb, hsl and oklch literals (outside palettes)

| Raw value | Count | Replace with |
| --- | --- | --- |
| Hex in `plugins/theme-preview/server.ts` | 40 | No token: keep. It renders palette swatches. |
| Hex in `report-bug/redacted-screenshot.ts` | 10 | No token: keep. Canvas drawing of a redaction. |
| Hex in `inline-vis/frame.ts` | 10 | Keep. Chart series 2–6 per mode (`frame.ts:59–62`); series 1 is `--timeline-accent` (`frame.ts:54`). See Open questions. |
| Favicon hex in `favicon-color-preference.ts` | 9 | No token: keep (canvas-drawn) |
| Provider `iconTint` hex (`acp-next` 8, `provider-pi` 2, `claude-code` 2) | 12 | No token: keep (brand marks) |
| `tasks/story-fixtures.ts` | 5 | Fixture data: keep |
| `#000` mask in `FooterStatusLine.tsx` | 4 | Keep (mask, not paint) |
| `theme-preview/mock-frame.tsx` | 3 | Keep (preview of a palette) |
| `#71717a` in `canvas/edges-canvas.ts`, `#888888` in `grid-canvas.ts` | 2 | Keep. They are first-frame defaults: `resolveColors` (`edges-canvas.ts:99–115`) and `resolveColor` (`grid-canvas.ts:50–64`) read `--foreground` and `--muted-foreground` with `getComputedStyle` at draw time and re-read when the root theme key changes. |
| `#ff4f17` in onboarding | 2 | `--omnyo-brand`: keep (brand) |
| `oklch` `--cnv-accent-*` in `canvas/app.css` | 10 | Accent hues: keep as plugin tokens. Shadows: [Elevation](./elevation.md). |
| `oklch` in `markdown-code-highlight.css` | 12 | `--sh-*`: keep (syntax palette) |
| Hue-based `oklch` in `team-chat/app/depth.ts` | 3 | No token: keep (computed hues) |
| `oklch(0.62 0.12 var(--omnyo-project-hue))` in `ProjectFace.tsx:24` | 1 | No token: keep (project colour) |
| `rgba(128,128,128,0.35)` in `canvas/edges-canvas.ts:53` | 1 | Keep: first-frame default, replaced by `--foreground` at 35% on the first draw |

### Hand-mixed neutrals and arbitrary colour classes

| Raw value | Count | Replace with |
| --- | --- | --- |
| `color-mix(in …, var(--foreground \| --ink \| --canvas \| --background \| --primary) N%, …)` in plugin and app CSS | 131 (chat-topics 44, canvas/app 16, sentry 9, state-machines 7, `app.css` 7, others) | Nearest ramp token: 2.5% → `--surface-raised`; 4–6% → `--surface-recessed` or `--state-hover`; 9.5–14% → `--border-seam` / `--border`; 12% α → `--border-hairline`; 46–50% → `--input`; 58–70% → a text tier. Keep a mix only when no step matches, and say why in a comment. Most common: `foreground 12% transparent` ×13 → `--border-hairline`. |
| `bg-[color-mix(in_oklab,var(--canvas)_80%,transparent)]` | 2 (`AppPageHeader.tsx:145`, `StickyUserMessage.tsx:347`) | `bg-surface-scrim` (92%) or `bg-(--material-raised)`; ask if 80% matters |
| `bg-[color-mix(in_oklab,var(--ink)_8%,transparent)]`, `_4.5%`, `--foreground_4%` | 3 | `bg-state-hover` / `bg-surface-raised` |
| `bg-[color-mix(in_oklch,var(--ink)_12%,var(--canvas))]`, `_18%` | 2 | `bg-muted` (11% / 16%) |
| `border-[color-mix(in_oklab,var(--ink)_15%,transparent)]` | 1 (`RailAccountButton.tsx:91`) | `border-border-hairline` |
| `text-[color-mix(in_oklch,var(--ink)_64%,var(--canvas))]`, `_46%` | 2 (`ComposerSuggestion.tsx:22`, `:25`) | `text-readback-foreground` / `text-subtle-foreground`; ask (ghost text) |
| `bg-[color-mix(in_oklab,var(--material-raised),var(--ink)_5%)]` | 1 (`HomeOrientation.tsx:59`) | No token: ask |
| `stroke-[color-mix(in_oklab,var(--foreground)_18%,transparent)]` | 1 | `stroke-border` |
| `text-[var(--warning-text)]` | 3 | `text-warning-text` |
| `bg-[var(--sidebar-search-match)]` | 1 | `bg-(--sidebar-search-match)`: same thing, shorter |
| `outline-[Highlight]`, `border-[Highlight]`, `border-[CanvasText]` | 2, 1, 1 | Keep inside `forced-colors:` variants only |

### Fallbacks and plugin-local tokens

| Raw value | Count | Replace with |
| --- | --- | --- |
| `var(--token, <fallback>)` on a colour | 139 (chat-topics/app.css 51, canvas/project 28, canvas/app 15, project-actions 9, chat-topics/task-manager 9, chime 7, report-bug 6, workdesk 5, stats 3, canvas `frame-styles.ts` 3) | Drop the fallback. The host always defines theme tokens. |
| … of which the fallback is a literal colour | 21 (success 8, warning 4, destructive 4, success-foreground 3, attention 2), plus 2 shadow fallbacks with an `rgb` literal | Drop it: a literal fallback shows the wrong colour in every palette if it ever applies. |
| Plugin-local tokens (`--stm-*` 83, `--inline-*` 29, `--cnv-*` 25, `--wgh-*` 18, `--ctf-*` 18, `--ct-*` 16, `--stats-*` 13, `--sd-*` 9, `--sentry-*` 8, `--cg-*` 6, `--wt-*` 5, `--wd-*`, `--tw-*`, `--lane-*` 2 each) | 236 definitions in 17 CSS files | Keep an alias of a core token (`--stm-border: var(--border)`). Replace a new `color-mix` step with the nearest core token, as for hand-mixed neutrals. |

### Illustrations and charts

| Raw value | Count | Replace with |
| --- | --- | --- |
| `stroke-foreground/15 … /45`, `fill-foreground/10 … /45`, `fill-muted/N`, `fill-muted-foreground/35`, `stroke-muted-foreground/70` | 65 (62 in `MachineHardwareGraphic.tsx`, the rest in account-usage, `MacosSpotlightSection`, `MacosAppDragTile`) | No token: keep. Illustration shading follows ink and canvas already. |
| `text-foreground/85` | 1 | `text-foreground` or `text-readback-foreground` (no opacity on text) |

## Rules

- Paint with role utilities (`bg-card`, `text-muted-foreground`,
  `border-border-hairline`). Never write a hex, `rgb`, `hsl` or `oklch` value
  for a UI colour; it will not follow palettes or dark mode.
- Mix only from `--canvas` and `--ink` when you truly need a new neutral, and
  mix translucent values in **oklab** (`color-mix(in oklab, …, transparent)`),
  opaque ones in oklch. Guarded for `theme.css`.
- Do not put an opacity modifier on a text token. Pick the tier instead:
  foreground → readback → muted → subtle.
- Use `bg-card` for cards and `bg-background` for the page. In the default
  palette they are the same value; the card's border and shadow carry it.
- Keep hue for meaning. A neutral state (hover, selected, disabled) never gets
  a colour; a status gets its tone from [Status tones](./status-tones.md).
- Inactive windows swap tokens; never fade chrome with opacity.
- Drop literal fallbacks in plugin CSS (`var(--success, #22c55e)`).
- `--border-seam-vertical` is an alias for old plugin CSS. Write
  `--border-seam`.
- Two equal values are still two roles. `--secondary` and `--accent` are the
  same step; use the one that names your slot.
- A canvas 2D drawing reads tokens at draw time: `getComputedStyle(canvas)`
  and `getPropertyValue("--token")`, cached until the root theme changes, as
  `resolveColors` in `standalone-plugins/canvas/components/edges-canvas.ts:99–115`
  does. A literal is allowed only as the first-frame default. There is no
  shared helper; copy that pattern.

## Guards

| Test | What it fails on |
| --- | --- |
| [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts) "theme.css neutral ramp" | Anchors missing; a ramp token (`secondary`, `accent`, `muted`, `state-hover`, `state-active`, `border`, `border-hairline`, `border-seam`, `input`, `sidebar`, `sidebar-accent`, `sidebar-border`) not derived from ink and canvas; seam alias broken; card not flush with canvas; dark popover not above canvas or elevated not above popover; fills not below border, border not at or below input; active not stronger than hover; sidebar not below the fills; light and dark defining different ramp tokens; a translucent mix in oklch |
| `theme.test.ts` "Cadence text tokens" | `--readback-foreground`, `--timeline-accent`, `--destructive-text`, `--attention-text` or `--warning-text` below 4.5:1 |
| `theme.test.ts` "body text" | `--foreground`, `--muted-foreground` or `--subtle-foreground` below 4.5:1 on the canvas |
| `theme.test.ts` "framed card contrast" | Backdrop-to-card ratio outside 1.05–1.2 |
| `theme.test.ts` "widened text tiers on actual painted fills" | A tier falling below its recorded ratio on a painted fill; retina and contrast hairlines |
| [`text-tier-guard.test.ts`](../../../apps/app/src/components/ui/text-tier-guard.test.ts) | A committed tint utility missing from the on-fill guard; see [States](./states.md#guards) |
| [`preview.test.ts`](../../../apps/app/src/lib/themes/preview.test.ts) | Preview persisting, or clear not restoring the committed palette |

No test fails on a raw colour in app or plugin code.
[`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts)
checks radius, text size and focus literals only, and only in
`packages/shared-ui/src` and `apps/app/.ladle/catalog/examples`.

## Open questions

- **Readback order.** In the default palette `--readback-foreground` has more
  contrast than `--muted-foreground` (`theme.css:896` light 0.47 vs 0.518,
  `:1233` dark 0.715 vs 0.657), but the `@theme` comment (`theme.css:44`),
  `theming.md:162` and the four hue palettes (ink 64%) put it between muted
  and subtle. **Until decided:** use `text-readback-foreground` only for its
  role, settled timeline machinery, and never as a contrast step between
  foreground and muted; everywhere else pick foreground, muted or subtle.
- **Owner:** keep or remove `SIDEBAR_DISCLOSURE_ACTION_CLASS` and
  `CONTEXT_CARD_CHEVRON_CLASS` (`chrome-style-tokens.ts:6` and `:22`). Both
  have 0 users but ship in `packages/plugin-registry/r/chrome-style-tokens.json`.
  **Until decided:** leave both exports in place and do not add new uses;
  nothing needs to move onto them.
- **Owner:** chart series have no tokens. `inline-vis` maps series 1 to
  `--timeline-accent` (`frame.ts:54`) and hard-codes series 2–6 as 10 hex
  values (`frame.ts:59–62`). **Until decided:** leave `frame.ts` as it is; a
  chart outside `inline-vis` uses `--timeline-accent` for a single series and
  status tones for meaning, and does not copy the hex values.
- **Owner: who draws the scrollbar on macOS.** `DESIGN.md` (Platform
  behavior) says macOS scrollbars follow System Settings and Windows and
  Linux use "a thin ink-20% thumb". `app.css` draws its own thumb on macOS too
  (the selector excludes only the iOS and Android apps), at 12 % when the
  pointer is not over its container and 24 % when it is. Which is right?
  **Until decided:** leave `app.css` as it is. In new code hide a scrollbar
  only with `.no-scrollbar`, and add no other scrollbar style.
