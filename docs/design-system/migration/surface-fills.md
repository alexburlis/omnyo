# Surface fills

Neutral fills drawn with an opacity modifier, a hand mix of ink or the wrong neutral token for a state move onto the named surface and state tokens. Target: the neutral surface and state tokens on [Color](../foundations/color.md#surfaces) and [States](../foundations/states.md#state-tokens): `bg-surface-raised`, `bg-surface-recessed`, `bg-state-hover`, `bg-state-active`, `bg-surface-selected` and `bg-sidebar-accent`.

A fill such as `bg-muted/40` takes a fraction of an opaque token. `--muted` is ink 11 % in light and ink 16 % in dark ([`theme.css:870`](../../../apps/app/src/components/ui/theme.css), `:1208`), so the result changes with the theme and is not on the ramp. The named tokens are fixed steps ([`theme.css`](../../../apps/app/src/components/ui/theme.css) 910–1039 light, 1241–1362 dark):

| Token | Light | Dark | Role |
| --- | --- | --- | --- |
| `--surface-raised` | ink 2.5 % α | ink 2.5 % α | A faint lift inside a card or on the page |
| `--surface-recessed` | ink 6 % α | ink 6 % α | A sunken well: code, output, read-only values |
| `--surface-recessed-soft-solid` | ink 4.2 % (opaque) | same | 70 % recessed on a card that changes on hover |
| `--state-hover` | ink 5.9 % α | ink 13.8 % α | Hover |
| `--state-active` | ink 11.8 % α | ink 22.5 % α | Pressed, open, selected row |
| `--surface-selected` | primary 16 % α | primary 12 % α | A chosen tile tinted with the accent |
| `--surface-selected-border` | primary 35 % α | primary 35 % α | The edge of a chosen tile |
| `--sidebar-accent` | ink 8 % (opaque) | ink 12 % (opaque) | Hover and open fill in the sidebar column |

The plugin Tailwind theme maps all of them ([`plugin-theme.generated.ts`](../../../packages/plugin-build/src/generated/plugin-theme.generated.ts) lines 37–38, 81–95), so plugins write the same utilities.

This family owns neutral resting, hover and selected fills. Neighbours own the rest:

| Site | Family |
| --- | --- |
| `bg-popover/N`, `bg-background/N`, `bg-card/N`, `bg-surface-scrim/N` with a blur: frosted floating surfaces | [Materials](materials.md) (the fix is the whole material) |
| Dark backdrops behind a modal or over media | [Scrims](scrims.md) |
| `bg-border/N` rules and `border-*/N` lines | [Borders](borders.md) |
| A status tint (`bg-success/N`, `bg-destructive/N`, `bg-warning/N`) | [Status fills](status-fills.md); on a pill, [Label chips](label-chips.md) |
| A small word tag (`px-1.5 py-0.5 text-2xs`) or a count (`tabular-nums`) on a neutral fill | [Label chips](label-chips.md), [Count badges](count-badges.md) |
| An icon in a filled square (`size-6` to `size-11`, `size-[29px]`) | [Icon tiles](icon-tiles.md) |
| Meter tracks, grabbers and phase pips (`h-0.5`, `h-1`, `h-1.5`, `h-px`) | [Progress bars](progress-bars.md), [Step indicators](step-indicators.md) |
| Hand-made buttons (`bg-foreground/N text-…`, `hover:bg-primary/90`) | [Buttons](buttons.md) |
| A card class string with `bg-card` | [Cards](cards.md) |
| Report Bug's screenshot and add tiles (`h-[74px] w-[…]`) | [Attachments](attachments.md) |
| Keycaps in [`KeyboardSettingsSection.tsx`](../../../apps/app/src/components/settings/KeyboardSettingsSection.tsx) | [Keycaps](keycaps.md) |
| A plugin token defined from a neutral mix (`--wt-surface` in `storage-retention/src/worktrees/style.css:6`) | [Plugin CSS tokens](plugin-css-tokens.md) |
| The hover or pressed fill of a hand-made plugin CSS button, icon button or segment (`.cnv-button:hover`, `.bt-icon-button:hover`, `.cg-view-button`, `.ct-tags-button:hover` on `--accent` or `--muted`) | [Buttons](buttons.md), [Icon buttons](icon-buttons.md), [Segmented controls](segmented-controls.md): the rule goes with the control. Rows and other non-controls are listed by hand here. |
| An option card's `hover:bg-surface-recessed` (`DecisionView.tsx:863`, `:1139`) | [Option cards](option-cards.md). The shared `QuestionForm` card hovers the same way, so no rule here matches `hover:bg-surface-recessed`. |

Many matched lines also carry a faded border, a hand-made focus ring, a bare `rounded` or a literal text size. [Borders](borders.md), [Focus rings](focus-rings.md), [Radii](radii.md) and [Text sizes](text-sizes.md) count those properties on the same lines. Fix all of them when you touch a line.

## Spot it

| Variant | Looks like | Where |
| --- | --- | --- |
| A. Neutral token with an opacity modifier | `bg-muted/30`, `bg-muted/40`, `bg-surface-recessed/55`, `bg-sidebar-accent/40`, `bg-state-hover/50`, `bg-accent/20` | 42 app and plugin files, for example [`MachineReconnectDialog.tsx:89`](../../../apps/app/src/components/machines/MachineReconnectDialog.tsx), [`plugin-detail-table.tsx:14`](../../../apps/app/src/components/tools/plugin-detail-table.tsx), [`automations/detail-view.tsx:756`](../../../plugins/automations/detail-view.tsx), [`connect/app.tsx:615`](../../../plugins/connect/app.tsx), [`team-chat/app/ThreadPane.tsx:341`](../../../plugins/team-chat/app/ThreadPane.tsx) |
| B. Hover with an opacity modifier | `hover:bg-muted/50`, `hover:bg-muted/60`, `hover:bg-accent/50`, `hover:bg-foreground/3`, `hover:bg-state-hover/50`, `hover:bg-sidebar-accent/50` | [`PluginSettings.tsx:608`](../../../apps/app/src/components/plugin/PluginSettings.tsx), [`ExpandableTimelineRow.tsx:382`](../../../apps/app/src/components/thread/timeline/ExpandableTimelineRow.tsx), [`ThreadTimelineRows.tsx:970`](../../../apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx), [`concurrency-limit/app.tsx:454`](../../../plugins/concurrency-limit/app.tsx), [`team-chat/app/ChannelTimeline.tsx:405`](../../../plugins/team-chat/app/ChannelTimeline.tsx), [`glance/components/card.tsx:861`](../../../standalone-plugins/glance/components/card.tsx), [`usage-footer.tsx:1029`](../../../plugins/account-usage/components/usage-footer.tsx) |
| C. Selected or current with a faded fill | `selected && "bg-muted/40"`, `isCurrent && "bg-state-hover/50"`, `running && "bg-surface-recessed/40"` | [`storage-retention/app.tsx:2100`](../../../plugins/storage-retention/app.tsx), [`ThreadContinueControl.tsx:543`](../../../apps/app/src/components/thread/ThreadContinueControl.tsx), [`automations/detail-view.tsx:447`](../../../plugins/automations/detail-view.tsx) |
| D. Accent tint as a selection | `border-primary/40 bg-primary/8 … hover:bg-primary/14`, `dragPulse && "… bg-primary/18"` | [`MacosAppDragTile.tsx:80`](../../../apps/app/src/components/permissions/MacosAppDragTile.tsx), [`MacosSpotlightSection.tsx:174`](../../../apps/app/src/components/settings/MacosSpotlightSection.tsx) |
| E. Plugin CSS mixing a neutral token with transparent | `background: color-mix(in oklab, var(--accent) 55%, transparent);` | `standalone-plugins/chat-topics/app.css` 567, 679, 2484; `chat-groups/app.css:67`; `inline-ui/app.css:148` |
| F. A background hand-mixed from ink | `bg-[color-mix(in_oklab,var(--ink)_4.5%,transparent)]`, `background: color-mix(in oklab, var(--foreground) 6%, transparent);` | [`tasks/views/work/slip.tsx:34`](../../../plugins/tasks/views/work/slip.tsx), [`chat-topics/components/task-overview.tsx:224`](../../../standalone-plugins/chat-topics/components/task-overview.tsx), `standalone-plugins/stats/app.css` 497, 538 |
| G. The shared owners themselves | `hover:bg-muted/50`, `bg-surface-recessed/70`, `bg-sidebar-accent/45` | [`table.tsx:50`, `:66`](../../../packages/shared-ui/src/components/ui/table.tsx), [`resource/detail-shell.tsx:23`, `:52`](../../../packages/shared-ui/src/components/ui/resource/detail-shell.tsx), [`sidebar-customize-panel.tsx:72`](../../../packages/shared-ui/src/components/ui/sidebar-customize-panel.tsx), [`sidebar-row-classes.ts:88`, `:90`](../../../packages/shared-ui/src/components/ui/sidebar-row-classes.ts), [`navigation-menu.tsx:47`](../../../packages/shared-ui/src/components/ui/navigation-menu.tsx) |
| H. The wrong neutral token for a state | `hover:bg-accent`, `hover:bg-muted`, `hover:bg-background`, `data-[state=open]:bg-state-hover`, `aria-expanded:bg-state-hover`, `active:bg-sidebar-accent`; in plugin CSS, `background: var(--accent)` or `var(--muted)` under `:hover`, `:focus-within` or `[data-active]` | [`plugins/tasks/views/detail/rail.tsx:207`](../../../plugins/tasks/views/detail/rail.tsx), [`BranchPicker.tsx:392`](../../../apps/app/src/components/pickers/BranchPicker.tsx), [`ThreadDetailHeader.tsx:559`](../../../apps/app/src/views/thread-detail/ThreadDetailHeader.tsx), [`canvas/project.css:585`](../../../standalone-plugins/canvas/project.css) |
| I. A token that does not exist | Replaced `bg-surface-sunken` with `bg-surface-recessed` | [`error-detail.tsx:22`](../../../apps/app/src/components/ui/error-detail.tsx) |

Variant A, [`MachineReconnectDialog.tsx:89`](../../../apps/app/src/components/machines/MachineReconnectDialog.tsx):

```tsx
<div className="flex items-center gap-2.5 rounded-md bg-muted/40 px-3 py-2.5">
```

Variant E, [`standalone-plugins/chat-topics/app.css:565`](../../../standalone-plugins/chat-topics/app.css):

```css
.ct-row:hover,
.ct-row:focus-within {
  background: color-mix(in oklab, var(--accent) 55%, transparent);

  --muted-foreground: var(--muted-foreground-on-fill);
  --subtle-foreground: var(--subtle-foreground-on-fill);
```

Variant F, [`plugins/tasks/views/work/slip.tsx:34`](../../../plugins/tasks/views/work/slip.tsx):

```ts
export const WORK_LANE_WELL_CLASS =
  "min-h-[50px] rounded-xl bg-[color-mix(in_oklab,var(--ink)_4.5%,transparent)] p-1.5";
```

## Recipe

### Pick the token

Decide by role, not by how light the old value looks. The rows come from [Color, neutral fills with an opacity modifier](../foundations/color.md#neutral-fills-with-an-opacity-modifier-137) and [States, hover and selection](../foundations/states.md#hover-pressed-and-open-fills).

| Role on the site | Old values | Utility | Plugin CSS |
| --- | --- | --- | --- |
| A faint panel, band or header cell | `bg-muted/10` to `/25`, `bg-muted/30` (faint), `bg-foreground/2`, `/3`, `bg-state-hover/50` and `bg-surface-raised/50` at rest, `bg-surface-recessed/40` and `/50` | `bg-surface-raised` | `var(--surface-raised)` |
| A sunken well: code or output, a read-only value, an info strip | `bg-muted/30` (sunken), `bg-muted/40` to `/70`, `bg-foreground/4` to `/6` | `bg-surface-recessed` | `var(--surface-recessed)` |
| A compact control at 70 % recessed on a card that changes on hover | `bg-surface-recessed/70` | `bg-surface-recessed-soft-solid` | `var(--surface-recessed-soft-solid)` |
| A hover | `hover:bg-muted/N`, `hover:bg-accent/N`, `hover:bg-foreground/3` to `/10`, `hover:bg-state-hover/50` | `hover:bg-state-hover` | `var(--state-hover)` |
| A selected, current or expanded row; pressed | `selected && "bg-muted/40"`, `isCurrent && "bg-state-hover/50"`, `bg-foreground/10` to `/15` | `bg-state-active`, or [`ListRow`](../components/list-row.md) with `selected` | `var(--state-active)` |
| A chosen tile tinted with the accent | `bg-primary/8` to `/25`; edge `border-primary/40` to `/60` | `bg-surface-selected` with `border-surface-selected-border` | `var(--surface-selected)`, `var(--surface-selected-border)` |
| A panel or hover in the sidebar column | `bg-sidebar-accent/40`, `/50`, `hover:bg-sidebar-accent/50` | `bg-sidebar-accent`; a sidebar row takes `SIDEBAR_ROW_INTERACTIVE_STATE_CLASS` | `var(--sidebar-accent)` |
| A hover drawn with another token | `hover:bg-accent`, `hover:bg-muted`, `hover:bg-background`, `hover:bg-popover`; in plugin CSS `var(--accent)` or `var(--muted)` under `:hover` on a row | `hover:bg-state-hover` (a translucent control over media keeps its fill) | `var(--state-hover)` |
| Open or expanded drawn with the hover step or another token | `data-[state=open]:bg-state-hover`, `data-[state=open]:bg-accent`, `aria-expanded:bg-state-hover`, `aria-expanded:bg-muted` | `data-[state=open]:bg-state-active`, `aria-expanded:bg-state-active` | `var(--state-active)` |
| Pressed in the sidebar colour | `active:bg-sidebar-accent` | `active:bg-state-active` | `var(--state-active)` |
| The selected sidebar thread row in plugin CSS | `.cg-row[data-active="true"]` on `var(--accent)` | `SIDEBAR_ROW_SELECTED_STATE_CLASS` | `var(--sidebar-selected)` ([States](../foundations/states.md#every-state-at-a-glance)) |
| A token that does not exist | `bg-surface-sunken` | `bg-surface-recessed` | `var(--surface-recessed)` |
| A hand mix from ink ([Color, hand-mixed neutrals](../foundations/color.md#hand-mixed-neutrals-and-arbitrary-colour-classes)) | 2.5 % | `bg-surface-raised` | `var(--surface-raised)` |
| | 4 % to 6 % | `bg-surface-recessed` (a well) or `hover:bg-state-hover` (a hover) | `var(--surface-recessed)`, `var(--state-hover)` |

When a line has both a resting fill and a hover, give each its own token: rest on `bg-surface-raised` or `bg-surface-recessed`, hover with `hover:bg-state-hover`.

### Imports

None for the utilities and variables. `ListRow` and `SIDEBAR_ROW_INTERACTIVE_STATE_CLASS` come from:

| Where | Import |
| --- | --- |
| `apps/app` and `packages/*` | `import { ListRow } from "@omnyo/shared-ui/list-row";`, `import { SIDEBAR_ROW_INTERACTIVE_STATE_CLASS } from "@omnyo/shared-ui/sidebar-row-classes";` |
| `plugins/*` | `@/components/ui/list-row`, `@/components/ui/sidebar-row-classes` |
| `standalone-plugins/*` in this repo | `@omnyo/shared-ui/list-row`, `@omnyo/shared-ui/sidebar-row-classes` ([Migration, imports](README.md#imports)) |

### Resting well

```tsx
// before (apps/app/src/components/machines/MachineReconnectDialog.tsx:89)
<div className="flex items-center gap-2.5 rounded-md bg-muted/40 px-3 py-2.5">
// after
<div className="flex items-center gap-2.5 rounded-md bg-surface-recessed px-3 py-2.5">
```

The same holds for the mono wells: [`RouteErrorBoundary.tsx:79`](../../../apps/app/src/components/RouteErrorBoundary.tsx), [`TerminalLinkOpenDialog.tsx:37`](../../../apps/app/src/components/thread/terminal/TerminalLinkOpenDialog.tsx) and [`chat-notices.tsx:593`](../../../plugins/push-notifications/chat-notices.tsx) (`bg-foreground/6`).

### Faint panel

```tsx
// before (apps/app/src/components/tools/plugin-detail-table.tsx:14)
export const PLUGIN_DETAIL_HEADER_CELL_CLASS = "bg-surface-recessed/55";
// after
export const PLUGIN_DETAIL_HEADER_CELL_CLASS = "bg-surface-raised";
```

Color maps `bg-surface-recessed/40` to `/50` to `bg-surface-raised` and does not name `/55`; see [Open questions](#open-questions). Tests read two of these classes: [`plugins/automations/src/detail-view.test.tsx:791`](../../../plugins/automations/src/detail-view.test.tsx) expects `bg-surface-recessed/55` and [`PluginSettings.test.tsx:1135`](../../../apps/app/src/components/plugin/PluginSettings.test.tsx) expects `bg-surface-recessed/70` (from `resource/detail-shell.tsx:23`). Update the expected class in the same commit.

### Hover

```tsx
// before (plugins/concurrency-limit/app.tsx:454)
className="flex min-h-12 items-center gap-3 rounded-md px-2 py-1.5 hover:bg-accent/50"
// after
className="flex min-h-12 items-center gap-3 rounded-md px-2 py-1.5 hover:bg-state-hover"
```

### Selected or expanded row

```tsx
// before (plugins/storage-retention/app.tsx:2100 and :2110)
selected && "bg-muted/40",
"flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left hover:bg-muted/40 …",
// after
selected && "bg-state-active",
"flex min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left hover:bg-state-hover …",
```

Keep the `aria-expanded` the button already has. In forced colours the fill disappears; `aria-expanded` and the details panel carry the state.

### Wrong token for a state

[States](../foundations/states.md#hover-pressed-and-open-fills) gives every hover `--state-hover` and every pressed, open or expanded state `--state-active`. `--accent` and `--muted` are opaque ramp steps (ink 8 % and 11 % in light, 13 % and 16 % in dark; [`theme.css`](../../../apps/app/src/components/ui/theme.css) 868–870, 1206–1208), so a hover on them differs from every other hover and does not get stronger in Increase contrast.

```tsx
// before (plugins/tasks/views/detail/rail.tsx:207, a due-date preset in a popover)
className="flex items-center justify-between rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground"
// after (--accent-foreground is ink, the text colour already)
className="flex items-center justify-between rounded-sm px-2 py-1.5 text-left text-sm hover:bg-state-hover"
```

```tsx
// before (apps/app/src/components/pickers/BranchPicker.tsx:392)
"… hover:bg-state-hover data-[state=open]:bg-state-hover …"
// after: open is a step above hover
"… hover:bg-state-hover data-[state=open]:bg-state-active …"
```

The `tw-wrong-state-fills` rule lists these. It leaves `hover:bg-surface-recessed` to [Option cards](option-cards.md) and `aria-[current=page]:` to [List rows](list-rows.md), and skips a translucent `bg-background/N` or `bg-popover/N` control over media.

[`error-detail.tsx:22`](../../../apps/app/src/components/ui/error-detail.tsx) uses `bg-surface-recessed` for read-only error output on cards and pages.

[`HomeOrientation.tsx:59`](../../../apps/app/src/views/home-orientation/HomeOrientation.tsx) hovers with `hover:bg-[color-mix(in_oklab,var(--material-raised),var(--ink)_5%)]`, an opaque mix of the material it sits on. `hover:bg-state-hover` paints the same ink step over that material and follows Increase contrast.

### Sidebar panel

```tsx
// before (apps/app/src/components/sidebar/LazySidebarFooterCustomize.tsx:19)
className="rounded-lg bg-sidebar-accent/40 py-1"
// after
className="rounded-lg bg-sidebar-accent py-1"
```

### Plugin CSS

```css
/* before (standalone-plugins/chat-topics/app.css:565) */
.ct-row:hover,
.ct-row:focus-within {
  background: color-mix(in oklab, var(--accent) 55%, transparent);
  --muted-foreground: var(--muted-foreground-on-fill);
  --subtle-foreground: var(--subtle-foreground-on-fill);
}
/* after: a sidebar thread row hovers like SIDEBAR_ROW_INTERACTIVE_STATE_CLASS */
.ct-row:hover,
.ct-row:focus-within {
  background: var(--sidebar-accent);
  --muted-foreground: var(--muted-foreground-on-fill);
  --subtle-foreground: var(--subtle-foreground-on-fill);
}
```

Keep the `--*-on-fill` lines: they keep muted text readable on the fill. The other CSS sites:

| Site | Now | After |
| --- | --- | --- |
| `chat-topics/app.css:679` `.ct-group:hover` | `--accent` 55 % | `var(--sidebar-accent)` (same row family as `.ct-row`) |
| `chat-topics/app.css:2484` `.ct-finished-toggle:hover` | `--muted` 55 % | `var(--state-hover)` |
| `chat-groups/app.css:67` `.cg-list-item[data-project-block]::after` | `--muted` 35 % | `var(--surface-raised)` |
| `inline-ui/app.css:148` `.omnyo-inline-metric` | `--muted` 35 % (srgb) | `var(--surface-raised)` |
| `stats/app.css:497` `.stats-facet` | foreground 2 % into `--card` (opaque) | `var(--surface-raised)`, or `var(--surface-raised-solid)` if it must stay opaque |
| `stats/app.css:538` `.stats-facet-node:hover` | foreground 6 % | `var(--state-hover)` |
| `chat-groups/app.css:218` `.cg-row:hover`, `.cg-row:focus-within` | `var(--accent)` | `var(--sidebar-accent)` (a sidebar thread row, like `.ct-row`) |
| `chat-groups/app.css:225` `.cg-row[data-active="true"]` | `var(--accent)` | `var(--sidebar-selected)`, the fill of `.omnyo-sidebar-selected-row` |
| `plugins/storage-retention/src/worktrees/style.css:286` `.wt-row:hover, .wt-selected` | `var(--accent)` | Split the rule: `.wt-row:hover` `var(--state-hover)`, `.wt-selected` `var(--state-active)` |
| `plugins/storage-retention/src/worktrees/style.css:867` `.wt-side-item:hover` | `var(--accent)` | `var(--state-hover)` |
| `canvas/project.css:584` `.cnv-project-row:hover` | `var(--accent)` | `var(--state-hover)` |
| `canvas/project.css:789` `.cnv-project-journal-list > li:hover` | `var(--accent)` | `var(--state-hover)` |
| `self-improvement/app.css:60` `.self-improvement-note:hover` | `var(--muted)` | `var(--state-hover)` |

Keep the `--*-on-fill` lines on each of these. Hovers on plugin CSS buttons, icon buttons and segments (`.wt-side-back`, `.wt-sidebar-project-status button`, `.cnv-project-section-title`, `.cnv-project-chat-target`, `.cg-row-toggle`, `.cg-row-menu`, `.cg-archive-suggestion`, `.ct-task-chat-title`) move with their control's family.

### Hand mix in a class

```ts
// before (plugins/tasks/views/work/slip.tsx:34)
"min-h-[50px] rounded-xl bg-[color-mix(in_oklab,var(--ink)_4.5%,transparent)] p-1.5";
// after
"min-h-[50px] rounded-xl bg-surface-recessed p-1.5";
```

[`task-overview.tsx:224`](../../../standalone-plugins/chat-topics/components/task-overview.tsx) (foreground 4 %, a "Machine usage" group) takes the same token. Color's hand-mix table lists these two as `bg-state-hover` / `bg-surface-raised`, but [Pick the token](#pick-the-token) decides by role: the lane is "the ground cards stand on", a well, and Color's general ramp puts 4–6 % at `--surface-recessed`.

### Accent selection

```tsx
// before (apps/app/src/components/permissions/MacosAppDragTile.tsx:80)
"… rounded-lg border border-primary/40 bg-primary/8 px-3 transition … hover:bg-primary/14",
dragPulse && "scale-[0.985] bg-primary/18",
// after (resting fill and edge only)
"… rounded-lg border border-surface-selected-border bg-surface-selected px-3 transition … hover:bg-primary/14",
dragPulse && "scale-[0.985] bg-primary/18",
```

States maps `bg-primary/8` to `/25` to `bg-surface-selected` and `hover:bg-primary/14` to `hover:bg-surface-selected`. Moving all three steps would leave hover and the pulse with no fill change. Move the resting fill and edge, keep the hover and pulse until the open question is answered. [`MacosSpotlightSection.tsx:174`](../../../apps/app/src/components/settings/MacosSpotlightSection.tsx) is a copy of the same tile.

### Shared owners

The `shared-ui-neutral-alpha` rule lists the fills inside shared components. Changing one changes every consumer, so check the component's catalog page and update its doc in the same commit:

| Site | Now | Per Color and States |
| --- | --- | --- |
| `table.tsx:50` `TableFooter` | `bg-muted/50` | Leave: [Data tables](data-tables.md) restyles `table.tsx` in its Build first and drops this fill |
| `table.tsx:66` `TableRow` | `hover:bg-muted/50 data-[state=selected]:bg-muted` | Leave: Data tables' Build first sets hover to `--state-hover` and selected to `--state-active` |
| `resource/detail-shell.tsx:23` `surface="recessed"` | `bg-surface-recessed/70` | Not named for a static panel; leave it (see [Open questions](#open-questions)) |
| `resource/detail-shell.tsx:52` disabled | `bg-surface-recessed/55` | `bg-surface-raised`, as [Faint panel](#faint-panel) does for `/55` (see [Open questions](#open-questions)) |
| `sidebar-customize-panel.tsx:72` | `bg-sidebar-accent/40` | `bg-sidebar-accent` |
| `sidebar-row-classes.ts:88`, `:90` drop targets | `bg-sidebar-accent/45`, `/25` | Leave: [States](../foundations/states.md#hover-pressed-and-open-fills) gives these as the sidebar section's drag-target state (`SIDEBAR_SECTION_DROP_TARGET_CLASS`, and `…_UNCHANGED_CLASS` for a drop that changes nothing) |
| `navigation-menu.tsx:47` | `data-[state=open]:bg-accent/50` | `data-[state=open]:bg-state-active` |

### Hand site the rules miss

[`splitDragSession.ts:374`](../../../apps/app/src/lib/split-drag/splitDragSession.ts) sets the drop overlay's fill in an inline style:

```ts
background: "color-mix(in oklab, var(--primary) 12%, transparent)",
border: "2px solid color-mix(in oklab, var(--primary) 55%, transparent)",
```

`--surface-selected` is primary 16 % in light and 12 % in dark. If the overlay is a selection, write `background: "var(--surface-selected)"`. The border is 55 % where `--surface-selected-border` is 35 %; see [Open questions](#open-questions).

### When the tokens do not fit

- No step matches (`bg-foreground/20` and stronger, meter fills, a handle): keep it and leave a comment that says why. [Color](../foundations/color.md#neutral-fills-with-an-opacity-modifier-137) lists these as "No token: keep".
- A status-tinted hover (`hover:bg-success/10`): no token; leave it, as [States](../foundations/states.md#open-questions) says.
- Do not add a new `--surface-*` token from a migration. Raise it on [Color](../foundations/color.md#open-questions).

## Leave alone

| Site | Why |
| --- | --- |
| Inline code: `<code className="rounded bg-muted/70 px-1.5 py-0.5 font-mono text-xs">` in [`markdown-preview.tsx:1104`](../../../apps/app/src/components/ui/markdown-preview.tsx), [`markdown-thread-mentions.tsx:495`](../../../apps/app/src/components/ui/markdown-thread-mentions.tsx), [`QueuedMessagesList.tsx:283`](../../../apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx) | The inline-code look, kept in step across three renderers. Not a surface. |
| Mention pills: `bg-surface-raised/50` in [`ConversationMessageMentions.tsx:90`](../../../apps/app/src/components/thread/timeline/ConversationMessageMentions.tsx) and [`ThreadTableOfContents.tsx:329`](../../../apps/app/src/components/thread/toc/ThreadTableOfContents.tsx) | They sit on `PROMPT_MENTION_PILL_CLASS`, which has its own `--pill-*` tokens ([Color, mention pills](../foundations/color.md#mention-pills)). |
| [`ChatWidthSetting.tsx:64`, `:73`](../../../apps/app/src/components/settings/ChatWidthSetting.tsx) | A drawing of the chat column, not UI. |
| [`plugins/plugin-api-docs/src/wireframes.tsx`](../../../plugins/plugin-api-docs/src/wireframes.tsx), `plugins/theme-preview` | Drawings and the theme specimen sheet. |
| [`theme.css`](../../../apps/app/src/components/ui/theme.css) and `apps/app/src/lib/themes` | Where the tokens and the on-fill list are defined. |
| [`ThreadSecondaryPanel.tsx:1835`](../../../apps/app/src/components/secondary-panel/ThreadSecondaryPanel.tsx) `isResizing && "bg-accent/20"` | A zero-width resize handle; a [Layers](layers.md) concern. |
| [`glance/components/card.tsx:734`](../../../standalone-plugins/glance/components/card.tsx) `h-1 w-9 … bg-foreground/15` | The sheet grabber on a coarse pointer. |
| [`glance/components/shared.tsx`](../../../standalone-plugins/glance/components/shared.tsx) 172, 243 | Phase pips ([Progress bars](progress-bars.md)). |
| `chat-topics/app.css` ink mixes (`.ct-meta`, `.ct-kids`, `.ctf-button`, `.ctf-choice`, `.ctf-choices`, `.ctf-input`, `.ctf-skeleton-line`, `.ctf-progress`, `.ctf-row-act`, `.ctf-answer-option`, `.ctf-peek-*`, `.ct-coworker-avatar`) | Chips, buttons, option choices, inputs, a skeleton, progress and avatars: their own families. |
| `.ct-item-badge` (`--muted` 75 %), `.omnyo-inline-comparison__track` (`--muted` 65 %), the Report Bug shimmer (`report-bug/app.css:92`) | A chip, a meter track and a loading shimmer. |
| `sentry/src/ui/style.css:210`, `workdesk/app.css:490`, [`ProjectFace.tsx:48`](../../../apps/app/src/components/sidebar/ProjectFace.tsx), [`SettingsRootList.tsx:42`](../../../apps/app/src/components/settings/SettingsRootList.tsx) | Tab and count chips, ladder pips, avatars and an icon tile. |
| `bg-muted-foreground/N`, `bg-sidebar-foreground/N`, `bg-foreground/20` and stronger | Meter and marker fills; Color says keep. |
| `hover:bg-muted` on `Button variant="secondary"`, `hover:bg-background/80` or `hover:bg-popover/N` on a translucent control over media | States names them as right or "keep and ask". `tw-wrong-state-fills` skips them. |
| [`canvas/lib/frame-styles.ts:26`](../../../standalone-plugins/canvas/lib/frame-styles.ts) `.canvas-popover` | A foreground tint mixed into `--card` for a popover inside a canvas frame: a floating surface ([Materials](materials.md)). |

## Check your work

- Run the tests next to what you changed through the build queue, for example `node scripts/build-queue.mjs --label surface-fills -- pnpm --filter @omnyo/app test src/components/machines/MoveServerDialog.test.tsx`. Others beside matched files: [`AddMachineDialog.test.tsx`](../../../apps/app/src/components/dialogs/AddMachineDialog.test.tsx), [`ProjectPathDialog.test.tsx`](../../../apps/app/src/components/dialogs/ProjectPathDialog.test.tsx), [`MacosAppDragTile.test.tsx`](../../../apps/app/src/components/permissions/MacosAppDragTile.test.tsx), [`MacosSpotlightSection.test.tsx`](../../../apps/app/src/components/settings/MacosSpotlightSection.test.tsx), [`PluginSettings.test.tsx`](../../../apps/app/src/components/plugin/PluginSettings.test.tsx), [`plugin-ui.test.tsx`](../../../apps/app/src/components/plugin/management/plugin-ui.test.tsx), [`ThreadContinueControl.test.tsx`](../../../apps/app/src/components/thread/ThreadContinueControl.test.tsx), [`markdown-preview.test.tsx`](../../../apps/app/src/components/ui/markdown-preview.test.tsx), [`RootComposeStartingChats.test.tsx`](../../../apps/app/src/views/RootComposeStartingChats.test.tsx); and `pnpm --filter omnyo-plugin-automations test`, `pnpm --filter omnyo-plugin-omnyo--storage-retention test`, `pnpm --filter omnyo-plugin-connect test`, `pnpm --filter omnyo-plugin-chat-topics test`, each through `node scripts/build-queue.mjs --label surface-fills -- …`.
- Run `src/components/ui/text-tier-guard.test.ts` after each batch. It requires every committed tint utility to be in the on-fill list in `theme.css`. The targets are all listed; the old opacity forms can come off the list once no file uses them. It fails today ("keeps each committed shared tint utility represented in the guard", line 69): `bg-primary/8`, `/14` and `/18` (`MacosAppDragTile.tsx:80`, `MacosSpotlightSection.tsx:174`), `bg-muted/15` (`ThreadTimelineRows.tsx:987`, `report-bug/app.tsx:965`) and several status tints ([Status fills](status-fills.md)) are on neither list, and CI does not run app tests. Moving a site to a named token clears it; the drag tiles' kept hover and pulse stay in the failure until their question is decided. A failing line outside these is yours to fix.
- Catalog: Foundations → Color (`foundations--color`) shows Surfaces and Fills; Foundations → States (`foundations--states`) shows hover, pressed and selected. Compare the migrated site against them.
- Light and dark: `bg-muted/N` was stronger in dark (muted is ink 16 % there, 11 % in light). The surface tokens are the same alpha in both, so check that a dark well still reads against its card.
- Increase contrast (`prefers-contrast: more`): `--state-hover` and `--state-active` get stronger (ink 10 % and 18 % in light, 18 % and 28 % in dark); `--surface-raised` and `--surface-recessed` do not change.
- Coarse pointer: no change of its own.
- Forced colours: fills are not painted. A panel needs its border; a selected or expanded row needs `aria-selected`, `aria-current` or `aria-expanded` so the state survives ([States, forced colours](../foundations/states.md#forced-colours)).
- Palettes: `--surface-selected` follows each palette's `--primary`, so it is a hue outside the default palette. Check one from Settings → Appearance.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "tw-neutral-alpha",
      "pattern": "(?<![\\w-])(?:[\\w\\[\\]&>=/-]+:)*bg-(?:muted|secondary|accent|state-hover|state-active|surface-recessed|surface-raised|sidebar-accent|primary)/(?:\\d+|\\[[\\d.]+\\])(?![\\w-])|(?<![\\w-])(?:[\\w\\[\\]&>=/-]+:)*bg-foreground/(?:[1-9]|1[0-5])(?![\\w.-])",
      "unless": "(?<![\\w:-])h-(?:0\\.5|1|1\\.5|px)(?![\\w.-])|hover:bg-primary/90|px-1\\.5 py-0\\.5 text-2xs|<code\\b|rounded bg-muted/70 px-1\\.5 py-0\\.5 font-mono|tabular-nums|(?<![\\w:-])size-(?:6|7|8|9|10|11)(?![\\w.-])|(?<![\\w-])bg-(?:success|destructive|warning|attention|timeline-accent)/|^\\s*\"?[\\w-]+\"?\\s*:\\s*\"(?:[\\w/-]+ )*bg-[\\w/-]+ text-[\\w-]+\",?\\s*$|(?<![\\w-])w-px(?![\\w-])|isResizing|\\bh-\\[74px\\] w-\\[\\d+px\\]|(?<![\\w:/-])bg-card(?![\\w/-])|(?<![\\w:/-])bg-foreground/\\d+ text-",
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "plugins/theme-preview",
        "apps/app/src/components/ui/theme.css",
        "apps/app/src/lib/themes",
        "apps/app/src/components/settings/KeyboardSettingsSection.tsx",
        "apps/app/src/components/settings/ChatWidthSetting.tsx",
        "apps/app/src/components/thread/toc/ThreadTableOfContents.tsx",
        "apps/app/src/components/thread/timeline/ConversationMessageMentions.tsx",
        "standalone-plugins/glance/components/shared.tsx"
      ],
      "note": "Neutral fills with an opacity modifier (bg-muted/N, bg-accent/N, bg-state-hover/N, bg-surface-recessed/N, bg-sidebar-accent/N, bg-primary/N, bg-foreground/1-15 and the rest), with any variant prefix. Skips meter tracks and grabbers, w-px rules, inline code, small word tags, counts, icon tiles, status tints, tone-map entries, the resize handle, Report Bug tiles (attachments), card strings with bg-card (cards) and hand-made buttons (buttons)."
    },
    {
      "id": "shared-ui-neutral-alpha",
      "pattern": "(?<![\\w-])(?:[\\w\\[\\]&>=/-]+:)*bg-(?:muted|secondary|accent|state-hover|state-active|surface-recessed|surface-raised|sidebar-accent|primary)/(?:\\d+|\\[[\\d.]+\\])(?![\\w-])|(?<![\\w-])(?:[\\w\\[\\]&>=/-]+:)*bg-foreground/(?:[1-9]|1[0-5])(?![\\w.-])",
      "unless": "(?<![\\w:-])h-(?:0\\.5|1|1\\.5|px)(?![\\w.-])|hover:bg-primary/90|px-1\\.5 py-0\\.5 text-2xs|<code\\b|rounded bg-muted/70 px-1\\.5 py-0\\.5 font-mono|tabular-nums|(?<![\\w:-])size-(?:6|7|8|9|10|11)(?![\\w.-])|(?<![\\w-])bg-(?:success|destructive|warning|attention|timeline-accent)/|^\\s*\"?[\\w-]+\"?\\s*:\\s*\"(?:[\\w/-]+ )*bg-[\\w/-]+ text-[\\w-]+\",?\\s*$|(?<![\\w-])w-px(?![\\w-])",
      "paths": ["packages/shared-ui/src/components/ui"],
      "note": "The same fills inside the shared owners. Changing one changes every consumer; check its catalog page."
    },
    {
      "id": "css-neutral-mixes",
      "pattern": "(?:background(?:-color)?\\s*:\\s*|bg-\\[)color-mix\\(in[ _]\\w+,[ _]*var\\(--(?:muted|secondary|accent|state-hover|state-active|surface-recessed|surface-raised|sidebar-accent)\\)[ _]*[1-5]?\\d(?:\\.\\d+)?%,[ _]*transparent\\)",
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/theme-preview",
        "apps/app/src/components/ui/theme.css",
        "apps/app/src/lib/themes"
      ],
      "note": "A neutral fill token mixed with transparent at 59 % or less, in plugin CSS or an arbitrary bg-[…]. Stronger mixes are a chip (.ct-item-badge, 75 %) and a meter track (.omnyo-inline-comparison__track, 65 %)."
    },
    {
      "id": "ink-mix-fills",
      "pattern": "(?:background(?:-color)?[\"']?\\s*:\\s*[\"'`]?|bg-\\[)color-mix\\(in[ _]\\w+,[ _]*var\\(--(?:ink|foreground)\\)[ _]*(?:\\d(?:\\.\\d+)?|1[0-5](?:\\.\\d+)?)%",
      "unless": "(?<![\\w:-])size-(?:\\[\\d+px\\]|6|7|8|9|10|11)(?![\\w.-])",
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "plugins/theme-preview",
        "apps/app/src/components/ui/theme.css",
        "apps/app/src/lib/themes",
        "standalone-plugins/chat-topics/app.css",
        "standalone-plugins/sentry/src/ui/style.css",
        "standalone-plugins/workdesk/app.css",
        "apps/app/src/components/sidebar/ProjectFace.tsx"
      ],
      "note": "A background hand-mixed from --ink or --foreground at 15 % or less. chat-topics app.css (chips, buttons, choices, inputs, skeleton, progress, avatars), sentry (tab and count chips), workdesk (ladder pips) and ProjectFace (avatars) belong to other families."
    },
    {
      "id": "tw-wrong-state-fills",
      "pattern": "(?<![\\w:-])(?:hover:bg-(?:accent|muted|background|popover)|(?:data-\\[state=open\\]|aria-expanded):bg-(?:state-hover|accent|muted)|active:bg-sidebar-accent)(?![\\w/-])",
      "unless": "(?<![\\w:-])bg-(?:popover|background)/\\d|backdrop-blur|hover:shadow|rounded-\\[10px\\] px-2",
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "plugins/theme-preview",
        "apps/app/src/components/ui/theme.css",
        "apps/app/src/lib/themes"
      ],
      "note": "A hover on --accent, --muted, --background or --popover, an open or expanded state on the hover step or another token, and a press in the sidebar colour (States, hover, pressed and open fills). Skips translucent controls over media (bg-background/N, bg-popover/N, blur), a drag handle that hovers with a shadow, and list rows (rounded-[10px] px-2), whose current-page fill is List rows'."
    }
  ],
  "sites": [
    {
      "file": "apps/app/src/lib/split-drag/splitDragSession.ts",
      "symbol": "createOverlay (lines 374-375)",
      "note": "Inline style: primary 12 % fill and a 2 px primary 55 % border on the split drop overlay. Fill to var(--surface-selected) if the overlay counts as a selection; see Open questions."
    },
    {
      "file": "apps/app/src/views/home-orientation/HomeOrientation.tsx",
      "symbol": "HOME_STATUS_HOVER_CLASS (line 59)",
      "note": "hover:bg-[color-mix(in_oklab,var(--material-raised),var(--ink)_5%)], an opaque hand mix the ink-mix rule misses. hover:bg-state-hover."
    },
    {
      "file": "standalone-plugins/chat-groups/app.css",
      "symbol": ".cg-row:hover, .cg-row:focus-within (218); .cg-row[data-active=\"true\"] (225)",
      "note": "Sidebar thread row on var(--accent). Hover var(--sidebar-accent) like .ct-row; active var(--sidebar-selected)."
    },
    {
      "file": "plugins/storage-retention/src/worktrees/style.css",
      "symbol": ".wt-row:hover, .wt-selected (286); .wt-side-item:hover (867)",
      "note": "Rows on var(--accent). Split the first rule: hover var(--state-hover), .wt-selected var(--state-active). .wt-side-item:hover var(--state-hover)."
    },
    {
      "file": "standalone-plugins/canvas/project.css",
      "symbol": ".cnv-project-row:hover (584); .cnv-project-journal-list > li:hover (789)",
      "note": "Rows hovering on var(--accent). var(--state-hover)."
    },
    {
      "file": "standalone-plugins/self-improvement/app.css",
      "symbol": ".self-improvement-note:hover (60)",
      "note": "Note row hovering on var(--muted). var(--state-hover)."
    },
    {
      "file": "standalone-plugins/canvas/lib/frame-styles.ts",
      "symbol": ".canvas-surface (line 22)",
      "note": "Frame CSS for canvas HTML: foreground mixed at --canvas-surface-tint (6 %) with transparent; the percentage is a variable, so ink-mix-fills misses it. var(--surface-recessed) is already copied into the frame (frame-document.ts:15). See Open questions."
    }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**104 matching lines in 76 files** (app 58 · plugins 27 · standalone plugins 11 · shared-ui 8), plus 7 listed by hand.

### `tw-neutral-alpha` — 66 lines in 49 files

Neutral fills with an opacity modifier (bg-muted/N, bg-accent/N, bg-state-hover/N, bg-surface-recessed/N, bg-sidebar-accent/N, bg-primary/N, bg-foreground/1-15 and the rest), with any variant prefix. Skips meter tracks and grabbers, w-px rules, inline code, small word tags, counts, icon tiles, status tints, tone-map entries, the resize handle, Report Bug tiles (attachments), card strings with bg-card (cards) and hand-made buttons (buttons).

| File | Lines |
| --- | --- |
| [apps/app/src/components/dialogs/AddMachineDialog.tsx](../../../apps/app/src/components/dialogs/AddMachineDialog.tsx) | 542 |
| [apps/app/src/components/dialogs/ProjectPathDialog.tsx](../../../apps/app/src/components/dialogs/ProjectPathDialog.tsx) | 443 |
| [apps/app/src/components/dialogs/RemotePathBrowser.tsx](../../../apps/app/src/components/dialogs/RemotePathBrowser.tsx) | 497, 734 |
| [apps/app/src/components/machines/MachineHealthMonitor.tsx](../../../apps/app/src/components/machines/MachineHealthMonitor.tsx) | 219 |
| [apps/app/src/components/machines/MachineReconnectDialog.tsx](../../../apps/app/src/components/machines/MachineReconnectDialog.tsx) | 89 |
| [apps/app/src/components/machines/MoveServerDialog.tsx](../../../apps/app/src/components/machines/MoveServerDialog.tsx) | 276 |
| [apps/app/src/components/onboarding/InterfaceStep.tsx](../../../apps/app/src/components/onboarding/InterfaceStep.tsx) | 45, 128 |
| [apps/app/src/components/onboarding/OnboardingFlow.tsx](../../../apps/app/src/components/onboarding/OnboardingFlow.tsx) | 953 |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | 2028 |
| [apps/app/src/components/permissions/MacosAppDragTile.tsx](../../../apps/app/src/components/permissions/MacosAppDragTile.tsx) | 21 |
| [apps/app/src/components/permissions/MacosDragHandle.tsx](../../../apps/app/src/components/permissions/MacosDragHandle.tsx) | 51, 52 |
| [apps/app/src/components/plugin/management/AddPluginDialog.tsx](../../../apps/app/src/components/plugin/management/AddPluginDialog.tsx) | 223, 338 |
| [apps/app/src/components/plugin/management/plugin-ui.tsx](../../../apps/app/src/components/plugin/management/plugin-ui.tsx) | 294, 364 |
| [apps/app/src/components/plugin/PluginSettings.tsx](../../../apps/app/src/components/plugin/PluginSettings.tsx) | 608 |
| [apps/app/src/components/plugin/PluginSidebarFooterItems.tsx](../../../apps/app/src/components/plugin/PluginSidebarFooterItems.tsx) | 223 |
| [apps/app/src/components/promptbox/MicrophonePreferences.tsx](../../../apps/app/src/components/promptbox/MicrophonePreferences.tsx) | 100 |
| [apps/app/src/components/RouteErrorBoundary.tsx](../../../apps/app/src/components/RouteErrorBoundary.tsx) | 79 |
| [apps/app/src/components/settings/BrowserSourceIcon.tsx](../../../apps/app/src/components/settings/BrowserSourceIcon.tsx) | 28 |
| [apps/app/src/components/settings/InterfaceDetailSetting.tsx](../../../apps/app/src/components/settings/InterfaceDetailSetting.tsx) | 149 |
| [apps/app/src/components/settings/MacosSpotlightSection.tsx](../../../apps/app/src/components/settings/MacosSpotlightSection.tsx) | 125, 358 |
| [apps/app/src/components/settings/MobileAppSection.tsx](../../../apps/app/src/components/settings/MobileAppSection.tsx) | 123 |
| [apps/app/src/components/settings/UpdatesSettingsSection.tsx](../../../apps/app/src/components/settings/UpdatesSettingsSection.tsx) | 1664 |
| [apps/app/src/components/sharing/ThreadCommentsPanel.tsx](../../../apps/app/src/components/sharing/ThreadCommentsPanel.tsx) | 312 |
| [apps/app/src/components/sidebar/AppNavRail.tsx](../../../apps/app/src/components/sidebar/AppNavRail.tsx) | 323 |
| [apps/app/src/components/sidebar/LazySidebarFooterCustomize.tsx](../../../apps/app/src/components/sidebar/LazySidebarFooterCustomize.tsx) | 19 |
| [apps/app/src/components/sidebar/RailIconSize.tsx](../../../apps/app/src/components/sidebar/RailIconSize.tsx) | 112 |
| [apps/app/src/components/sidebar/ThreadListPlaceholder.tsx](../../../apps/app/src/components/sidebar/ThreadListPlaceholder.tsx) | 107 |
| [apps/app/src/components/thread/terminal/TerminalLinkOpenDialog.tsx](../../../apps/app/src/components/thread/terminal/TerminalLinkOpenDialog.tsx) | 37 |
| [apps/app/src/components/thread/ThreadContinueControl.tsx](../../../apps/app/src/components/thread/ThreadContinueControl.tsx) | 527 |
| [apps/app/src/components/thread/timeline/ExpandableTimelineRow.tsx](../../../apps/app/src/components/thread/timeline/ExpandableTimelineRow.tsx) | 373 |
| [apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx) | 971, 989, 1006, 1017 |
| [apps/app/src/components/tools/plugin-detail-banner.tsx](../../../apps/app/src/components/tools/plugin-detail-banner.tsx) | 39 |
| [apps/app/src/components/tools/plugin-detail-table.tsx](../../../apps/app/src/components/tools/plugin-detail-table.tsx) | 14 |
| [apps/app/src/components/ui/markdown-preview.tsx](../../../apps/app/src/components/ui/markdown-preview.tsx) | 1347 |
| [apps/app/src/components/ui/page-updating-indicator.tsx](../../../apps/app/src/components/ui/page-updating-indicator.tsx) | 57 |
| [apps/app/src/views/RootComposeStartingChats.tsx](../../../apps/app/src/views/RootComposeStartingChats.tsx) | 75 |
| [plugins/account-usage/components/usage-footer.tsx](../../../plugins/account-usage/components/usage-footer.tsx) | 1059 |
| [plugins/automations/detail-view.tsx](../../../plugins/automations/detail-view.tsx) | 449, 548, 758, 797 |
| [plugins/composer-predictions/app.tsx](../../../plugins/composer-predictions/app.tsx) | 743, 770 |
| [plugins/concurrency-limit/app.tsx](../../../plugins/concurrency-limit/app.tsx) | 465 |
| [plugins/connect/app.tsx](../../../plugins/connect/app.tsx) | 615, 1290 |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 1301 |
| [plugins/inline-vis/reply-views.tsx](../../../plugins/inline-vis/reply-views.tsx) | 141 |
| [plugins/push-notifications/chat-notices.tsx](../../../plugins/push-notifications/chat-notices.tsx) | 403 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 1013, 2101, 2111, 2858 |
| [plugins/storage-retention/managed-panel.tsx](../../../plugins/storage-retention/managed-panel.tsx) | 821 |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 405 |
| [plugins/team-chat/app/ThreadPane.tsx](../../../plugins/team-chat/app/ThreadPane.tsx) | 341 |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 942 |

### `shared-ui-neutral-alpha` — 8 lines in 5 files

The same fills inside the shared owners. Changing one changes every consumer; check its catalog page.

| File | Lines |
| --- | --- |
| [packages/shared-ui/src/components/ui/navigation-menu.tsx](../../../packages/shared-ui/src/components/ui/navigation-menu.tsx) | 53 |
| [packages/shared-ui/src/components/ui/resource/detail-shell.tsx](../../../packages/shared-ui/src/components/ui/resource/detail-shell.tsx) | 23, 52 |
| [packages/shared-ui/src/components/ui/sidebar-customize-panel.tsx](../../../packages/shared-ui/src/components/ui/sidebar-customize-panel.tsx) | 72 |
| [packages/shared-ui/src/components/ui/sidebar-row-classes.ts](../../../packages/shared-ui/src/components/ui/sidebar-row-classes.ts) | 88, 90 |
| [packages/shared-ui/src/components/ui/table.tsx](../../../packages/shared-ui/src/components/ui/table.tsx) | 50, 66 |

### `css-neutral-mixes` — 5 lines in 3 files

A neutral fill token mixed with transparent at 59 % or less, in plugin CSS or an arbitrary bg-[…]. Stronger mixes are a chip (.ct-item-badge, 75 %) and a meter track (.omnyo-inline-comparison__track, 65 %).

| File | Lines |
| --- | --- |
| [standalone-plugins/chat-groups/app.css](../../../standalone-plugins/chat-groups/app.css) | 67 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 652, 758, 2611 |
| [standalone-plugins/inline-ui/app.css](../../../standalone-plugins/inline-ui/app.css) | 148 |

### `ink-mix-fills` — 9 lines in 8 files

A background hand-mixed from --ink or --foreground at 15 % or less. chat-topics app.css (chips, buttons, choices, inputs, skeleton, progress, avatars), sentry (tab and count chips), workdesk (ladder pips) and ProjectFace (avatars) belong to other families.

| File | Lines |
| --- | --- |
| [apps/app/src/app.css](../../../apps/app/src/app.css) | 1334 |
| [apps/app/src/components/promptbox/banner/LazyQueuedMessagesList.tsx](../../../apps/app/src/components/promptbox/banner/LazyQueuedMessagesList.tsx) | 74 |
| [apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx](../../../apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx) | 2282 |
| [apps/app/src/components/promptbox/banner/WaitingToSendCard.tsx](../../../apps/app/src/components/promptbox/banner/WaitingToSendCard.tsx) | 250 |
| [plugins/tasks/views/work/slip.tsx](../../../plugins/tasks/views/work/slip.tsx) | 34 |
| [standalone-plugins/chat-topics/components/task-overview.tsx](../../../standalone-plugins/chat-topics/components/task-overview.tsx) | 225 |
| [standalone-plugins/chat-topics/decision-inbox.css](../../../standalone-plugins/chat-topics/decision-inbox.css) | 327 |
| [standalone-plugins/stats/app.css](../../../standalone-plugins/stats/app.css) | 496, 537 |

### `tw-wrong-state-fills` — 16 lines in 12 files

A hover on --accent, --muted, --background or --popover, an open or expanded state on the hover step or another token, and a press in the sidebar colour (States, hover, pressed and open fills). Skips translucent controls over media (bg-background/N, bg-popover/N, blur), a drag handle that hovers with a shadow, and list rows (rounded-[10px] px-2), whose current-page fill is List rows'.

| File | Lines |
| --- | --- |
| [apps/app/src/components/dialogs/RemotePathBrowser.tsx](../../../apps/app/src/components/dialogs/RemotePathBrowser.tsx) | 433, 578 |
| [apps/app/src/components/onboarding/OnboardingGate.tsx](../../../apps/app/src/components/onboarding/OnboardingGate.tsx) | 66, 75 |
| [apps/app/src/components/pickers/BranchPicker.tsx](../../../apps/app/src/components/pickers/BranchPicker.tsx) | 393 |
| [apps/app/src/components/pickers/ParentThreadPicker.tsx](../../../apps/app/src/components/pickers/ParentThreadPicker.tsx) | 101 |
| [apps/app/src/components/promptbox/mentions/MentionMenu.tsx](../../../apps/app/src/components/promptbox/mentions/MentionMenu.tsx) | 984 |
| [apps/app/src/components/ui/sidebar.tsx](../../../apps/app/src/components/ui/sidebar.tsx) | 3091 |
| [apps/app/src/views/thread-detail/ThreadDetailHeader.tsx](../../../apps/app/src/views/thread-detail/ThreadDetailHeader.tsx) | 630 |
| [plugins/inline-vis/interactive-reply.tsx](../../../plugins/inline-vis/interactive-reply.tsx) | 37 |
| [plugins/tasks/editor/tasks-editor.tsx](../../../plugins/tasks/editor/tasks-editor.tsx) | 665 |
| [plugins/tasks/views/detail/rail.tsx](../../../plugins/tasks/views/detail/rail.tsx) | 208, 229, 315 |
| [plugins/tasks/views/manage/new-task-dialog.tsx](../../../plugins/tasks/views/manage/new-task-dialog.tsx) | 662 |
| [standalone-plugins/glance/components/dev-servers.tsx](../../../standalone-plugins/glance/components/dev-servers.tsx) | 1258 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/lib/split-drag/splitDragSession.ts](../../../apps/app/src/lib/split-drag/splitDragSession.ts) | `createOverlay (lines 374-375)` | Inline style: primary 12 % fill and a 2 px primary 55 % border on the split drop overlay. Fill to var(--surface-selected) if the overlay counts as a selection; see Open questions. |
| [apps/app/src/views/home-orientation/HomeOrientation.tsx](../../../apps/app/src/views/home-orientation/HomeOrientation.tsx) | `HOME_STATUS_HOVER_CLASS (line 59)` | hover:bg-[color-mix(in_oklab,var(--material-raised),var(--ink)_5%)], an opaque hand mix the ink-mix rule misses. hover:bg-state-hover. |
| [standalone-plugins/chat-groups/app.css](../../../standalone-plugins/chat-groups/app.css) | `.cg-row:hover, .cg-row:focus-within (218); .cg-row[data-active="true"] (225)` | Sidebar thread row on var(--accent). Hover var(--sidebar-accent) like .ct-row; active var(--sidebar-selected). |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | `.wt-row:hover, .wt-selected (286); .wt-side-item:hover (867)` | Rows on var(--accent). Split the first rule: hover var(--state-hover), .wt-selected var(--state-active). .wt-side-item:hover var(--state-hover). |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | `.cnv-project-row:hover (584); .cnv-project-journal-list > li:hover (789)` | Rows hovering on var(--accent). var(--state-hover). |
| [standalone-plugins/self-improvement/app.css](../../../standalone-plugins/self-improvement/app.css) | `.self-improvement-note:hover (60)` | Note row hovering on var(--muted). var(--state-hover). |
| [standalone-plugins/canvas/lib/frame-styles.ts](../../../standalone-plugins/canvas/lib/frame-styles.ts) | `.canvas-surface (line 22)` | Frame CSS for canvas HTML: foreground mixed at --canvas-surface-tint (6 %) with transparent; the percentage is a variable, so ink-mix-fills misses it. var(--surface-recessed) is already copied into the frame (frame-document.ts:15). See Open questions. |

<!-- inventory:end -->

## Open questions

- **`/55` and a static `/70`.** Color maps `bg-surface-recessed/40` to `/50` to `bg-surface-raised` and `/70` "on a card that changes" to `bg-surface-recessed-soft-solid`, but names neither `/55` (`plugin-detail-table.tsx:14`, `plugin-detail-banner.tsx:39`, `automations/detail-view.tsx` 756 and 795, `resource/detail-shell.tsx:52`) nor a `/70` panel that sits still (`resource/detail-shell.tsx:23`, `team-chat/app/ThreadPane.tsx:341`, `automations/detail-view.tsx:546`). **Until decided:** `/55` takes `bg-surface-raised`, as [Faint panel](#faint-panel) shows; leave a static `/70` as it is.
- **Drag tiles.** `MacosAppDragTile.tsx:80` and its copy in `MacosSpotlightSection.tsx:174` step primary 8 % (rest), 14 % (hover) and 18 % (pulse), and there is one `--surface-selected`; a "drag me" tile may not be a selection at all. **Until decided:** move the resting fill and edge only, as [Accent selection](#accent-selection) shows; keep `hover:bg-primary/14` and the `bg-primary/18` pulse.
- **Split drop overlay.** `splitDragSession.ts:374` fills primary 12 % with a 2 px 55 % edge, while States gives `--state-active` to "a drag target" and `--surface-selected` (edge 35 %) to a chosen tile. **Until decided:** leave the overlay's inline style as it is.
- **Inline code.** Three renderers copy `rounded bg-muted/70 px-1.5 py-0.5 font-mono text-xs` (see [Leave alone](#leave-alone)), and could share one class or token. **Until decided:** leave all three; never change the fill in one of them alone.
- **Chat Groups section heading.** `.cg-section-heading` rests on `var(--muted)` (`chat-groups/app.css:126`) and hovers on `var(--accent)` (`:137`). `--state-hover` is lighter than the resting fill, so a straight swap would make hover look like a release; the heading could rest on `var(--surface-raised)`, or follow [Section headers](section-headers.md) with no resting fill. **Until decided:** leave both rules as they are.
- **Canvas frame tint.** `.canvas-surface` (`canvas/lib/frame-styles.ts:22`) mixes foreground at `--canvas-surface-tint` (6 %), set on `:where(body)`, so any rule in agent-written HTML can override it, though the agent docs describe `canvas-surface` only as "a neutral 6% tint" (`skills/canvas/SKILL.md:577`). `var(--surface-recessed)` already reaches the frame (`frame-document.ts:15`). **Until decided:** leave the rule and the variable; a saved canvas may set it.
