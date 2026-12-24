# Borders

Line colours made by fading a token (`border-border/70`, `divide-border/60`, `border-foreground/40`), lines mixed by hand in plugin CSS, and half-pixel widths move onto the line tokens. Target: [Color → Lines](../foundations/color.md#lines) (`border-border`, `border-border-hairline`, `border-border-seam`, `border-input`) and [Size and shape → Lines](../foundations/size-and-shape.md#lines) (`--hairline`).

Why it matters: each line token has a job and is tuned for both modes and for
increased contrast (`theme.css` raises `--border` to ink 32%, `--border-hairline`
to 45% and `--border-seam` to 24% under `prefers-contrast: more`, and
`--hairline` back to 1 px). An opacity modifier or a hand mix sits outside
that: it may be too faint to see, and it does not follow the contrast setting
the way the right token does.

| Token | Class | Light | Dark | Use for |
| --- | --- | --- | --- | --- |
| `--border` | `border-border` (the default for `border`) | ink 14%, opaque | ink 19.4% | Card, field and control edges |
| `--border-hairline` | `border-border-hairline`, `divide-border-hairline`, `ring-border-hairline` | ink 12% α | ink 20% α | Translucent dividers over any surface: list dividers, menu separators, read-only fields |
| `--border-seam` | `border-border-seam`, `divide-border-seam` | ink 9.5%, opaque | ink 11% | App-shell seams between panes and panels, `StatusList` dividers |
| `--input` | `border-input` | ink 46% | ink 50% | Control edges that must reach 3:1 (checkbox, radio, hover edge of an interactive card) |
| `--surface-selected-border` | `border-surface-selected-border` | primary 35% α | primary 35% α | The edge of a selected, accent-tinted tile ([States](../foundations/states.md)) |
| `--hairline` | `border-b-(length:--hairline)`, `h-(--hairline)` | 1 px; 0.5 px on 2x screens; 1 px under increased contrast | same | Line thickness for one-device-pixel separators |

## Spot it

The rules in [Inventory](#inventory) match 71 lines on 17 Dec 2026 (tests and
stories left out), plus 3 listed by hand.

| Variant | What it looks like | Lines | Example |
| --- | --- | --- | --- |
| A. Faded neutral line | `border-border/70` (14), `/60` (11), `/35` (4), `/50`, `/80`; `divide-border/60`; `ring-border/60` | 37 | [`GitChangesTray.tsx:137`](../../../plugins/git/GitChangesTray.tsx), [`MachinesSettingsSection.tsx:1510`](../../../apps/app/src/components/settings/MachinesSettingsSection.tsx), [`QueuedMessagesList.tsx:1005`](../../../apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx) |
| B. Line made from a text colour | `border-foreground/10`, `/14`, `/25`, `/40`, `/50`; `border-[color-mix(in_oklab,var(--ink)_15%,transparent)]` | 9 | [`chat-notices.tsx:408`](../../../plugins/push-notifications/chat-notices.tsx), [`ChannelTimeline.tsx:749`](../../../plugins/team-chat/app/ChannelTimeline.tsx), [`RailAccountButton.tsx:91`](../../../apps/app/src/components/sidebar/RailAccountButton.tsx) |
| C. Ring or accent colour used as a state edge | `border-ring/60` on a selected tile, `ring-ring/50` while editing, `border-primary/60` or `ring-primary/50` on a drop target; in CSS, `color-mix(in oklab, var(--ring) 70%, …)` on a selected or hovered box | 8, plus 3 by hand | [`keep-awake/app.tsx:268`](../../../plugins/keep-awake/app.tsx), [`memory/app.tsx:208`](../../../plugins/memory/app.tsx), [`plugins/docs/app.tsx:2138`](../../../plugins/docs/app.tsx), [`canvas/project.css:316`](../../../standalone-plugins/canvas/project.css) |
| D. Retired seam alias | `border-border-seam-vertical/60` | 1 | [`AppPageHeader.tsx:43`](../../../apps/app/src/components/layout/AppPageHeader.tsx) (`HEADER_SEAM_CLASS`) |
| E. Hand-mixed line in plugin CSS | `border-top: 1px solid color-mix(in oklab, var(--foreground) 8%, transparent)` | 10 | [`state-machines/src/styles/inspector.css:907`](../../../standalone-plugins/state-machines/src/styles/inspector.css), [`canvas/app.css:360`](../../../standalone-plugins/canvas/app.css), [`chat-topics/app.css:96`](../../../standalone-plugins/chat-topics/app.css) |
| F. Half-pixel width | `border-b-[0.5px]`, `divide-y-[0.5px]`, `border-bottom: 0.5px solid` | 6 | [`NotificationCenter.tsx:397`](../../../apps/app/src/components/notifications/NotificationCenter.tsx), [`sidebar.tsx:2064`](../../../apps/app/src/components/ui/sidebar.tsx), [`AppPageHeader.css:27`](../../../apps/app/src/components/layout/AppPageHeader.css) |

As they are in the code:

```tsx
// A: plugins/git/GitChangesTray.tsx:137
<div className="flex min-w-0 items-center gap-2 border-b border-border/70 px-3 py-2 text-xs">

// B: plugins/team-chat/app/ChannelTimeline.tsx:749 (the selected channel)
? "border border-foreground/40 bg-surface-selected font-medium text-foreground"

// C: plugins/keep-awake/app.tsx:268 (the chosen option)
? "border-ring/60 bg-state-hover"

// F: apps/app/src/components/notifications/NotificationCenter.tsx:397
<div className="flex items-center justify-between gap-2 border-b-[0.5px] border-(--material-line) py-2 pr-2 pl-3.5">
```

```css
/* E: standalone-plugins/canvas/app.css:358 */
.cnv-section {
  border-top: 1px solid color-mix(in oklab, var(--foreground) 12%, transparent);
}
```

Who owns a line that two families match:

- A line drawn as an element of its own, even in a faded line token
  (`my-1 h-px bg-border/60` between the branch pickers' sections in
  `environment-git-worktree/app.tsx:455` and
  `environment-project-checkout/app.tsx:611`), belongs to
  [dividers](dividers.md): it deletes the line and gives the next group a
  `border-t border-border-hairline` edge, so there is no fill left to recolour.
  A faded line token used as a plain fill (the `bg-sidebar-border/50`
  skeleton bars in `ThreadListPlaceholder.tsx`) is not a line. The rules here
  match only `border-`, `divide-` and `ring-` colours.
- Status-coloured edges (`border-warning/60`, `border-destructive/40`,
  `ring-[color-mix(…var(--attention)…)]`) belong to
  [status-fills](status-fills.md) or [notices](notices.md). The rules here
  only match neutral and ring colours.
- Dots with a faded ring or border are marks, not lines, and the rules skip
  them: Team Chat presence dots (`border border-muted-foreground/50`, which
  [status-marks](status-marks.md) leaves alone as presence), and the hollow
  commit and timeline dots (`CommitsSection.tsx:52`, `TimelineRowHeader.tsx:124`,
  `size-[7px] rounded-full`). The usage meters in
  `plugins/account-usage/components/usage-footer.tsx` (meters,
  [progress-bars](progress-bars.md) leaves them alone) and the step ring in
  `plugins/tasks/views/work/lifecycle-track.tsx`
  ([step-indicators](step-indicators.md), which deletes the file) are skipped
  too.
- Report Bug's `h-[74px]` screenshot, add and retry tiles belong to
  [attachments](attachments.md), and the `info` tone in Canvas's
  `TONE_BADGE_CLASS` (`item-share.tsx:83`) to
  [label-chips](label-chips.md); an accent tile with `bg-primary/N` beside
  its `border-primary/N` edge (`MacosAppDragTile.tsx:80`) to
  [surface-fills](surface-fills.md), whose recipe moves fill and edge
  together. The rule skips all three.
- Frosted surfaces with `backdrop-blur` belong to [materials](materials.md);
  the rule skips those lines. Plugin-local line variables (`--sentry-line`,
  `--stm-node-border`) belong to [plugin-css-tokens](plugin-css-tokens.md).
- A border on a hand-made card, field or row goes with the element when its
  family replaces it ([cards](cards.md), [text-fields](text-fields.md),
  [list-rows](list-rows.md)). Until then the line is counted here.
- A focus edge (`focus-visible:border-ring/60`) is [focus-rings](focus-rings.md);
  the rule skips `focus:` and `focus-visible:` borders.
- One line can need two unrelated changes, such as a faded border and an
  arbitrary text size (`ThreadTimelineRows.tsx:987`). Each family counts its
  own change.

## Recipe

There is nothing to import.

### A. Faded neutral lines

Choose by what the line separates, not by how faint it looked.

| Raw | Replace with | When |
| --- | --- | --- |
| `border-border/70`, `/60` | `border-border-seam` | Between panes, panels, a header and its body: opaque surfaces |
| `border-border/70`, `/60` | `border-border-hairline` | Inside a card, list or tinted box; over translucent or coloured surfaces |
| `border-border/70`, `/60` | `border-border-hairline` | Between stacked sections of one page or panel, and indent guides (`plugins/concurrency-limit/app.tsx:358`, `:376`, `:382`) |
| `border-border/N` in a `className` passed to a shared control (`Button variant="outline"`, `SelectTrigger`, `Input`; `SETTINGS_DROPDOWN_TRIGGER_BASE` in `apps/app/src/components/settings/settings-dropdown.ts:2`) | Delete it | The component already paints `border-border` and its own hover edge ([`button.tsx:16`](../../../packages/shared-ui/src/components/ui/button.tsx): `border border-border … hover:border-input`) |
| `border-border/35`, `/50` | `border-border-hairline` | |
| `border-border/80` | `border-border` | |
| `divide-border/60` | `divide-border-seam` (or `divide-border-hairline` inside a card) | |
| `ring-border/60` | `ring-border-hairline` | |

```tsx
// Before (plugins/git/GitChangesTray.tsx:137): the tray header's bottom edge
<div className="flex min-w-0 items-center gap-2 border-b border-border/70 px-3 py-2 text-xs">

// After
<div className="flex min-w-0 items-center gap-2 border-b border-border-hairline px-3 py-2 text-xs">
```

### B. Lines made from a text colour

| Raw | Replace with |
| --- | --- |
| `border-foreground/10`, `/14`, `border-[color-mix(in_oklab,var(--ink)_15%,transparent)]` | `border-border-hairline` |
| `border-foreground/25` (hover edge of a card, `ThreadsView.tsx:136`) | `hover:border-input`, as `Card variant="interactive"` does ([`card.tsx:14`](../../../packages/shared-ui/src/components/ui/card.tsx)) |
| `border-foreground/40` on a selected item (`ChannelTimeline.tsx:749`, `SlackImportView.tsx:990`, `workflow-panel.tsx:1233`) | `border-surface-selected-border` with `bg-surface-selected` ([States](../foundations/states.md)) |
| `border-foreground/40`, `/50` on a drag-over target (`MessageComposer.tsx:914`, `:937`) | Match `FileDropZone` (`data-[dragging=true]:border-foreground/50`), or use `FileDropZone` |

```tsx
// Before (ChannelTimeline.tsx:749)
? "border border-foreground/40 bg-surface-selected font-medium text-foreground"

// After
? "border border-surface-selected-border bg-surface-selected font-medium text-foreground"
```

The selected edge changes from grey to the accent tint, which is what the
`bg-surface-selected` fill beside it already is.

### C. Ring colour used as a state edge

`--ring` is the focus colour; a selected or editing edge should not look like
focus.

| Raw | Replace with |
| --- | --- |
| `border-ring/60`, `border-ring/50` on a selected tile (`AppCommandShortcutOverlay.tsx:1017`, `keep-awake/app.tsx:268`, `:290`) | `border-surface-selected-border` (and `bg-surface-selected` if the fill should mark it too) |
| `hover:border-ring/40`, `/50` on a dashed add tile (`report-bug/app.tsx:898`, `:965`, counted on [attachments](attachments.md)) | `hover:border-input` |
| `border-primary/60`, `ring-1 ring-inset ring-primary/50` on a drop target while a file is dragged over it (`plugins/docs/app.tsx:2138`, `:2224`) | Match `FileDropZone`'s drag-over edge (`data-[dragging=true]:border-foreground/50`, see B), or ask: a drop target is not a selection |
| CSS `border-color: color-mix(in oklab, var(--ring) N%, …)`: a selected section (`canvas/project.css:316`), a hovered card or field (`:1036`, `:1145`) | `var(--surface-selected-border)` for selected; `var(--input)` for hover |
| `border-ring/50` or `ring-ring/50` while a row is being edited (`memory/app.tsx:208`, `docs/app.tsx:1270`) | No "editing" edge token. Leave both as they are for now; see Open questions. |
| `ring-2 ring-ring/70` on the shortcut overlay's emphasised target (`AppCommandShortcutOverlay.tsx:597`) | Ask: a highlight, not a border. |

### D. Retired seam alias

```tsx
// Before (AppPageHeader.tsx:43)
export const HEADER_SEAM_CLASS = "border-b border-border-seam-vertical/60";
// After
export const HEADER_SEAM_CLASS = "border-b border-border-seam";
```

`/60` of the alias was ink 5.7%; the seam is 9.5%, so the header edge gets a
little stronger. Check it against the pane seams beside it.

### E. Plugin CSS

| Raw | Replace with |
| --- | --- |
| `color-mix(in oklab, var(--foreground) 7%`, `8%`, `12%, transparent)` | `var(--border-hairline)` |
| `color-mix(in oklab, var(--border) 60%`, `85%, transparent)` | `var(--border-hairline)` (inside a box) or `var(--border-seam)` (between panels) |
| `color-mix(in oklab, var(--foreground) 25%, transparent)` dashed | `var(--border)` |
| `color-mix(in oklab, var(--foreground) 24%, var(--input))` on a hovered field (`state-machines/src/styles/forms.css:81`) | `var(--input)`, or the shared `Input` ([text-fields](text-fields.md)) |
| `color-mix(in oklab, var(--foreground) 32%, var(--border))` on the current triage chip (`overview.css:163`) | `var(--surface-selected-border)`, or ask |

```css
/* Before: state-machines/src/styles/inspector.css:907 */
border-top: 1px solid color-mix(in oklab, var(--foreground) 8%, transparent);
/* After */
border-top: 1px solid var(--border-hairline);
```

### F. Half-pixel widths

`0.5px` is a hairline on a 2x screen and a blurred or missing line on a 1x
screen; `--hairline` switches between them.

```tsx
// Before (NotificationCenter.tsx:397)
border-b-[0.5px] border-(--material-line)
// After
border-b-(length:--hairline) border-(--material-line)
```

| Raw | Replace with |
| --- | --- |
| `border-b-[0.5px]`, `border-r-[0.5px]` | `border-b-(length:--hairline)`, `border-r-(length:--hairline)` (as `NativeShellPage.tsx:150` does) |
| `divide-y-[0.5px]` | `divide-y-(length:--hairline)` |
| `border-bottom: 0.5px solid …` | `border-bottom: var(--hairline) solid …` |

## Leave alone

| Site | Why |
| --- | --- |
| `border-(--card-edge)` (`sidebar.tsx:153`, `ThreadSecondaryPanel.tsx`) | A named token for the framed work card. |
| `border-(--material-line)` | The material's own line ([Elevation → Materials](../foundations/elevation.md#materials)). |
| `canvas/project.css:43` `4px dotted` 26% foreground | A drop-target pattern, not a line. The rule skips `dotted`. |
| `border-[Highlight]`, `border-[CanvasText]` in `forced-colors:` variants | System colours for forced colours. |
| `data-[dragging=true]:border-foreground/50` in `file-drop-zone.tsx` and other `packages/shared-ui` lines | The owners. |
| `plugins/theme-preview`, `plugins/plugin-api-docs/src/wireframes.tsx` | Mock-ups. |
| `border-l border-control-primary-foreground/25` between the halves of a split ink button ([`plugins/tasks/views/detail/threads.tsx:384`](../../../plugins/tasks/views/detail/threads.tsx)) | A seam on `bg-control-primary`; no line token reads on the ink fill. The rule does not match it. |

## Check your work

- **Tests.** Run the tests of each file you touch:
  `node scripts/build-queue.mjs --label borders -- pnpm --filter @omnyo/app test <file>`
  (put no `--` before the file, or Vitest ignores it and runs every test),
  and `pnpm --filter <package name> test` for a plugin, through the queue.
  [`AppPageHeader.test.tsx:234`](../../../apps/app/src/components/layout/AppPageHeader.test.tsx)
  asserts `border-b-[0.5px]` on the scrolled header; update it with
  `AppPageHeader.tsx:145`. `NotificationCenter` has a story but no test.
- **Catalog.** `pnpm --filter @omnyo/app storybook`, Foundations → Color
  (`foundations--color`), Lines; Foundations → States (`foundations--states`)
  for the selected edge.
- **Light and dark.** The seam and hairline differ more in dark (11% opaque
  vs 20% α): check each changed line in both.
- **Increased contrast.** macOS "Increase contrast" or DevTools "Emulate
  prefers-contrast: more": lines get stronger, and 0.5 px lines become 1 px.
- **Retina and 1x.** On a 1x display (or DevTools device pixel ratio 1), a
  migrated hairline is 1 px and visible.
- **Forced colours.** Borders become `CanvasText`; nothing should disappear.
- **Coarse pointer.** No change.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "tw-faded-line",
      "pattern": "(?<![\\w-])(?:[\\w\\[\\]&>=/()-]+:)*(?:border(?:-[trblxyse])?|divide(?:-[xy])?|ring)-(?:(?:border|border-hairline|border-seam|border-seam-vertical|foreground|muted-foreground|subtle-foreground|sidebar-border|sidebar-foreground|input|accent|ring|primary)/\\d+(?![\\w-])|\\[color-mix\\(in_\\w+,var\\(--(?:ink|foreground|border|input|muted-foreground)\\))",
      "unless": "\"border border-muted-foreground/50\"|backdrop-blur|focus(?:-visible|-within)?:(?:border|ring)-|\\brounded-full\\b[^\"'`]*\\bsize-(?:1|1\\.5|2|2\\.5|\\[[2-9]px\\])(?![\\w-])|\\bsize-(?:1|1\\.5|2|2\\.5|\\[[2-9]px\\])(?![\\w-])[^\"'`]*\\brounded-full|\\bbg-primary/\\d+|\\bh-\\[74px\\] w-\\[\\d+px\\]|\\bbg-accent/\\d+ text-accent-ink\\b",
      "fileTypes": ["ts", "tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "plugins/theme-preview", "plugins/plugin-api-docs/src/wireframes.tsx", "plugins/account-usage/components/usage-footer.tsx", "plugins/tasks/views/work/lifecycle-track.tsx"],
      "note": "Variants A–D: a line, divider or ring colour with an opacity modifier, or mixed by hand in a class. Use `border-border-seam`, `border-border-hairline`, `border-border`, `border-input` or `border-surface-selected-border`. Skips focus edges (focus-rings), frosted lines (materials), dots and meters, accent tiles with `bg-primary/N` (surface-fills), Report Bug tiles (attachments) and the Canvas badge tone map (label-chips)."
    },
    {
      "id": "css-mixed-line",
      "pattern": "(?:^|[\\s;{])border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-color)?\\s*:[^;]*color-mix\\(in \\w+,\\s*var\\(--(?:foreground|ink|border|input|muted-foreground)\\)",
      "unless": "\\bdotted\\b",
      "fileTypes": ["css", "ts", "tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "apps/app/src/components/ui/theme.css", "plugins/theme-preview", "plugins/agent-annotations/page-script.ts", "plugins/inline-vis/frame.ts", "standalone-plugins/canvas/lib/frame-styles.ts"],
      "note": "Variant E: a border colour mixed from a neutral in plugin CSS. Use `var(--border-hairline)`, `var(--border-seam)`, `var(--border)` or `var(--input)`."
    },
    {
      "id": "half-pixel-line",
      "pattern": "(?:border(?:-[trblxyse])?|divide-[xy]|ring)-\\[0?\\.5px\\]|border(?:-(?:top|right|bottom|left))?(?:-width)?\\s*:\\s*0?\\.5px\\b",
      "fileTypes": ["css", "ts", "tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "apps/app/src/components/ui/theme.css", "plugins/theme-preview"],
      "note": "Variant F: a 0.5 px line. Use the `--hairline` width (`border-b-(length:--hairline)`, `var(--hairline)`)."
    }
  ],
  "sites": [
    { "file": "standalone-plugins/canvas/project.css", "symbol": ".cnv-project-section[data-selected=\"true\"] (line 316)", "note": "Variant C in CSS: `border-color` from `--ring` at 70% on a selected section. → `var(--surface-selected-border)`. Its 3 px ring halo on line 317 is a selection mark (focus-rings, Leave alone)." },
    { "file": "standalone-plugins/canvas/project.css", "symbol": ".cnv-project-chat-field:hover, :focus-within (line 1036)", "note": "Variant C in CSS: `--ring` at 55% over `--border`. Hover → `var(--input)`; split `:focus-within` off as a field-frame ring (focus-rings, variant F)." },
    { "file": "standalone-plugins/canvas/project.css", "symbol": ".cnv-project-chat-card:hover (line 1145)", "note": "Variant C in CSS: `--ring` at 45% over `--border` as a card's hover edge. → `var(--input)`, as `Card variant=\"interactive\"` does." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**75 matching lines in 45 files** (app 33 · plugins 27 · standalone plugins 15), plus 3 listed by hand.

### `tw-faded-line` — 57 lines in 35 files

Variants A–D: a line, divider or ring colour with an opacity modifier, or mixed by hand in a class. Use `border-border-seam`, `border-border-hairline`, `border-border`, `border-input` or `border-surface-selected-border`. Skips focus edges (focus-rings), frosted lines (materials), dots and meters, accent tiles with `bg-primary/N` (surface-fills), Report Bug tiles (attachments) and the Canvas badge tone map (label-chips).

| File | Lines |
| --- | --- |
| [apps/app/src/components/commands/AppCommandShortcutOverlay.tsx](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) | 597, 1020 |
| [apps/app/src/components/layout/AppPageHeader.tsx](../../../apps/app/src/components/layout/AppPageHeader.tsx) | 45 |
| [apps/app/src/components/machines/MachineHealthMonitor.tsx](../../../apps/app/src/components/machines/MachineHealthMonitor.tsx) | 219, 243 |
| [apps/app/src/components/onboarding/InterfaceStep.tsx](../../../apps/app/src/components/onboarding/InterfaceStep.tsx) | 128 |
| [apps/app/src/components/permissions/MacosAppDragTile.tsx](../../../apps/app/src/components/permissions/MacosAppDragTile.tsx) | 21 |
| [apps/app/src/components/plugin/management/PluginCard.tsx](../../../apps/app/src/components/plugin/management/PluginCard.tsx) | 54 |
| [apps/app/src/components/plugin/management/PluginCatalogInstallControl.tsx](../../../apps/app/src/components/plugin/management/PluginCatalogInstallControl.tsx) | 173 |
| [apps/app/src/components/promptbox/banner/LazyQueuedMessagesList.tsx](../../../apps/app/src/components/promptbox/banner/LazyQueuedMessagesList.tsx) | 88 |
| [apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx](../../../apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx) | 1019, 1487, 2186 |
| [apps/app/src/components/secondary-panel/BrowserFindBar.tsx](../../../apps/app/src/components/secondary-panel/BrowserFindBar.tsx) | 136 |
| [apps/app/src/components/secondary-panel/BrowserTabContent.tsx](../../../apps/app/src/components/secondary-panel/BrowserTabContent.tsx) | 236 |
| [apps/app/src/components/settings/MachinesSettingsSection.tsx](../../../apps/app/src/components/settings/MachinesSettingsSection.tsx) | 696, 725, 1202, 1249 |
| [apps/app/src/components/settings/MacosSpotlightSection.tsx](../../../apps/app/src/components/settings/MacosSpotlightSection.tsx) | 125, 358 |
| [apps/app/src/components/settings/settings-dropdown.ts](../../../apps/app/src/components/settings/settings-dropdown.ts) | 2 |
| [apps/app/src/components/sidebar/RailAccountButton.tsx](../../../apps/app/src/components/sidebar/RailAccountButton.tsx) | 91 |
| [apps/app/src/components/thread/terminal/TerminalMobileControls.tsx](../../../apps/app/src/components/thread/terminal/TerminalMobileControls.tsx) | 78 |
| [apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx) | 974, 1009 |
| [apps/app/src/components/ui/error-detail.tsx](../../../apps/app/src/components/ui/error-detail.tsx) | 22 |
| [plugins/automations/detail-view.tsx](../../../plugins/automations/detail-view.tsx) | 618, 1062 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 1233 |
| [plugins/browser-automation/app.tsx](../../../plugins/browser-automation/app.tsx) | 52, 213 |
| [plugins/concurrency-limit/app.tsx](../../../plugins/concurrency-limit/app.tsx) | 358, 376, 382, 441, 447 |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 1301, 2182, 2272 |
| [plugins/git/ChangeGroup.tsx](../../../plugins/git/ChangeGroup.tsx) | 42 |
| [plugins/git/GitChangesTray.tsx](../../../plugins/git/GitChangesTray.tsx) | 138, 176 |
| [plugins/keep-awake/app.tsx](../../../plugins/keep-awake/app.tsx) | 268, 290 |
| [plugins/memory/app.tsx](../../../plugins/memory/app.tsx) | 208 |
| [plugins/push-notifications/chat-notices.tsx](../../../plugins/push-notifications/chat-notices.tsx) | 134 |
| [plugins/secrets/app.tsx](../../../plugins/secrets/app.tsx) | 198 |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 749 |
| [plugins/team-chat/app/MessageComposer.tsx](../../../plugins/team-chat/app/MessageComposer.tsx) | 956, 979 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 997 |
| [plugins/team-chat/app/ThreadsView.tsx](../../../plugins/team-chat/app/ThreadsView.tsx) | 136 |
| [plugins/workflows/src/app.tsx](../../../plugins/workflows/src/app.tsx) | 103 |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 972, 999, 1004 |

### `css-mixed-line` — 12 lines in 7 files

Variant E: a border colour mixed from a neutral in plugin CSS. Use `var(--border-hairline)`, `var(--border-seam)`, `var(--border)` or `var(--input)`.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 352, 1300 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 291 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 100, 2014, 2094 |
| [standalone-plugins/state-machines/src/styles/attention.css](../../../standalone-plugins/state-machines/src/styles/attention.css) | 308 |
| [standalone-plugins/state-machines/src/styles/forms.css](../../../standalone-plugins/state-machines/src/styles/forms.css) | 81 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 907 |
| [standalone-plugins/state-machines/src/styles/overview.css](../../../standalone-plugins/state-machines/src/styles/overview.css) | 134, 163, 451 |

### `half-pixel-line` — 6 lines in 4 files

Variant F: a 0.5 px line. Use the `--hairline` width (`border-b-(length:--hairline)`, `var(--hairline)`).

| File | Lines |
| --- | --- |
| [apps/app/src/components/layout/AppPageHeader.css](../../../apps/app/src/components/layout/AppPageHeader.css) | 106 |
| [apps/app/src/components/layout/AppPageHeader.tsx](../../../apps/app/src/components/layout/AppPageHeader.tsx) | 152 |
| [apps/app/src/components/notifications/NotificationCenter.tsx](../../../apps/app/src/components/notifications/NotificationCenter.tsx) | 324, 346, 370 |
| [apps/app/src/components/ui/sidebar.tsx](../../../apps/app/src/components/ui/sidebar.tsx) | 1986 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | `.cnv-project-section[data-selected="true"] (line 316)` | Variant C in CSS: `border-color` from `--ring` at 70% on a selected section. → `var(--surface-selected-border)`. Its 3 px ring halo on line 317 is a selection mark (focus-rings, Leave alone). |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | `.cnv-project-chat-field:hover, :focus-within (line 1036)` | Variant C in CSS: `--ring` at 55% over `--border`. Hover → `var(--input)`; split `:focus-within` off as a field-frame ring (focus-rings, variant F). |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | `.cnv-project-chat-card:hover (line 1145)` | Variant C in CSS: `--ring` at 45% over `--border` as a card's hover edge. → `var(--input)`, as `Card variant="interactive"` does. |

<!-- inventory:end -->

## Open questions

- **Owner:** No token marks an "editing" edge: `plugins/memory/app.tsx:208` (`border-ring/50`) and `plugins/docs/app.tsx:1270` (`ring-1 ring-inset ring-ring/50`) draw the focus colour around a row while it is edited. Should editing use the field ring, the selected edge, or nothing? **Until decided:** leave both edges as they are.
