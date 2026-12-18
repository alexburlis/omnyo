# Dividers

Lines drawn as an element of their own (an empty `div` or `span` that is only `h-px` or `w-px` and a line fill) move onto an edge of the group beside them. Target: a border on the neighbouring group (`border-t`, or `divide-y` on the parent) in a line token from [Color → Lines](../foundations/color.md#lines).

Shared-ui has a stock `Separator` ([`separator.tsx`](../../../packages/shared-ui/src/components/ui/separator.tsx)) but does not export it, and [Modules](../modules.md) names its replacement: "A border or `divide-y`". A border belongs to the group it edges, so the line goes when the group is not rendered and moves when the group moves; a drawn line stays behind as an orphan, and each site picks its own colour, inset and margin. Forced colours also paints every background with the system background, so a line drawn as a fill disappears there, while a border keeps a system colour. The menus already have their own separators (`DropdownMenuSeparator`, `ContextMenuSeparator`, `CommandSeparator`, from `MENU_SEPARATOR_BASE_CLASS` in `menu-styles.ts`).

## Spot it

| Variant | What it looks like | Sites |
| --- | --- | --- |
| A. Line between stacked groups | A self-closing `div` with `h-px` and `bg-border…`, between two groups of a rail, panel or picker | [`standalone-plugins/workspace-github/app.tsx:988`](../../../standalone-plugins/workspace-github/app.tsx) (`mx-3 h-px bg-border-seam` between Views and Repositories in the Launchpad rail); [`plugins/workflows/src/app.tsx`](../../../plugins/workflows/src/app.tsx) 1377, 1398 (`my-4 h-px bg-border-seam` before Phases and Run details); [`plugins/environment-git-worktree/app.tsx:455`](../../../plugins/environment-git-worktree/app.tsx) and [`plugins/environment-project-checkout/app.tsx:611`](../../../plugins/environment-project-checkout/app.tsx) (`my-1 h-px bg-border/60` between branch-picker sections) |
| B. Tick between toolbar groups | A self-closing `span` or `div`, `w-px` and 14 to 20 px tall, between buttons or header parts | `DesktopZoomIndicator.tsx:126`, `ModelFavoritesBar.tsx:627`, `PluginSidebarFooterCards.tsx:109` (`FooterDivider`, `role="separator"`), `DecisionView.tsx` 403, 419, 439, `TimelineSelectionMenu.tsx:234`, Team Chat `ChannelTimeline.tsx:855` and `MessageComposer.tsx` 1008, 1048, Canvas `panel.tsx` 784, 826, 844 and `project-header.tsx:270`; in plugin CSS, State Machines `.stm-toolbar-sep` (`graph.css:751`, used at `Canvas.tsx` 1653, 1686). See [Open questions](#open-questions). |
| C. Labelled divider | A rule on each side of a label (an `h-px flex-1` pair, or `before:h-px after:h-px` on the label), or after it | Team Chat's day and "New messages" dividers (`ChannelTimeline.tsx` 1406, 1410, 1415, 1419) and reply count (`ThreadPane.tsx` 364, 368); the timeline's update pause (`ThreadTimelineRows.tsx` 1397, 1399) and its unread divider, "New" with an accent fade after it (`ThreadTimelineRows.tsx:1376`, listed by hand); Decision view's Earlier and Latest (`DecisionContextPane.tsx` 726, 733); Chat Topics' continuation divider (`.ctf-kids-divider::after`, `app.css:1511`, used at `feed.tsx:692`). See [Open questions](#open-questions). |

Variant A, `standalone-plugins/workspace-github/app.tsx:976`:

```tsx
<RailViews … />
<div className="mx-3 h-px bg-border-seam" />
<RailRepositories … />
```

Variant B, `apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx:234`:

```tsx
{index > 0 ? (
  <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border" />
) : null}
```

Variant C, `plugins/team-chat/app/ChannelTimeline.tsx:1405`:

```tsx
<div className="my-4 flex items-center gap-3 text-caption font-medium text-muted-foreground">
  <div className="h-px flex-1 bg-border-hairline" />
  <span className="rounded-full bg-surface-recessed px-3 py-0.5">
    {formatDayDivider(message.createdAt)}
  </span>
  <div className="h-px flex-1 bg-border-hairline" />
</div>
```

## Recipe

There is nothing to import.

### A. Line between stacked groups → the next group's top edge

Delete the line and put `border-t` on the group after it, with padding where the line's margin was. When the groups are siblings in one list, `divide-y` on the parent does the same for every gap.

| Line | Edge on the next group |
| --- | --- |
| `h-px bg-border-seam` | `border-t border-border-seam` |
| `h-px bg-border-hairline` | `border-t border-border-hairline` |
| `h-px bg-border/60` (faded, as in the branch pickers) | `border-t border-border-hairline`, as [Borders](borders.md#a-faded-neutral-lines) gives a faded line inside a popover or list |
| `my-1`, `my-4` on the line | `mt-1 pt-1`, `mt-4 pt-4` on the group |
| `mx-3` on the line (an inset) | Nothing: the edge runs the group's full width |

```tsx
// Before: standalone-plugins/workspace-github/app.tsx:976
<RailViews … />
<div className="mx-3 h-px bg-border-seam" />
<RailRepositories … />

// After
<RailViews … />
<RailRepositories … />

// standalone-plugins/workspace-github/components/workbench.tsx:295
<section aria-label="Repositories" className="flex min-h-0 flex-col border-t border-border-seam pt-2">
```

The rail's `gap-2` (`app.tsx:971`) stays above the edge and `pt-2` keeps the same space below it. The line now runs the rail's full width instead of stopping 12 px from each side, like the rail's own `border-r border-border-seam` and the `border-t border-border-seam` on its footer button (`app.tsx:998`).

```tsx
// Before: plugins/workflows/src/app.tsx:1377
<div className="my-4 h-px bg-border-seam" />
<h3 className="mb-2 text-xs font-medium text-muted-foreground">Phases</h3>
<div className="-mx-2">
  <WorkflowProgress … />
</div>
<div className="my-4 h-px bg-border-seam" />
<h3 className="mb-2 text-xs font-medium text-muted-foreground">Run details</h3>
<dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">…</dl>

// After: each group is a section whose top edge is the line
<section className="mt-4 border-t border-border-seam pt-4">
  <h3 className="mb-2 text-xs font-medium text-muted-foreground">Phases</h3>
  <div className="-mx-2">
    <WorkflowProgress … />
  </div>
</section>
<section className="mt-4 border-t border-border-seam pt-4">
  <h3 className="mb-2 text-xs font-medium text-muted-foreground">Run details</h3>
  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">…</dl>
</section>
```

```tsx
// Before: plugins/environment-git-worktree/app.tsx:455 (and environment-project-checkout/app.tsx:611)
</BranchPickerRow>
<div className="my-1 h-px bg-border/60" />
{intent === "new" ? (
  <>
    <BranchPickerSectionHeader label="Branch from:" />
    …
  </>
) : (
  …
)}

// After
</BranchPickerRow>
<div className="mt-1 border-t border-border-hairline pt-1">
  {intent === "new" ? (
    <>
      <BranchPickerSectionHeader label="Branch from:" />
      …
    </>
  ) : (
    …
  )}
</div>
```

`BranchPickerRow` is a plain `button` and the list is not a `listbox`, so the wrapper adds no role to fix. The sticky `BranchPickerSectionHeader` now sticks within the wrapper, which holds the whole section below it.

[Borders](borders.md#a-faded-neutral-lines) also counts these two lines for their faded colour and fixes them as a fill (`my-1 h-(--hairline) bg-border-hairline`). This move replaces that fix: once the line is a `border-t` on the wrapper, Borders has nothing left to change there.

### B. Tick between toolbar groups

Waits on [Open questions](#open-questions). A `border-l` on the next group runs that group's full height (28 px or more), not the 14 to 20 px tick, so the recipe for A does not fit.

### C. Labelled divider

Waits on [Open questions](#open-questions). No shared part draws a rule with a label in it.

## Leave alone

| Site | Why |
| --- | --- |
| Scroll sentinels: `<div ref={topSentinelRef} aria-hidden className="h-px w-full" />` in `PluginBrowseControls.tsx` 555, 592, `QueuedMessagesList.tsx` 2248, 2264, `ThreadTableOfContents.tsx` 789, 855, `PaletteShell.tsx` 113, 120, `TimelineDetailScroll.tsx` 74, 84 and `plugins/workflows/src/app.tsx` 273, 280 | Invisible targets for an `IntersectionObserver`. They have no fill, and the rules need one. |
| Resize handles: [`SplitResizeDivider.tsx`](../../../apps/app/src/components/ui/SplitResizeDivider.tsx) ([App parts](../app-parts.md)), `FileTreePanel.tsx:306`, `split-resize-snap.ts` 86, 87, the sidebar rail in `SidebarChrome.tsx:155` | Draggable separators with a hit area and keyboard steps. The rules skip `absolute`, `fixed` and `cursor-` lines, and the snap guides are classes set in a script, which a tag rule does not read. |
| Rails, connectors and marks placed with `absolute` or `before:`: `info-list.tsx` 216, 566, `timeline-nested-group-line.ts`, `timeline-step-rail.ts`, `task-activity.tsx:749`, `ThreadSecondaryPanel.tsx:1848`, `lifecycle-track.tsx:54`, `chat-notices.tsx:350`, the meter marks in `usage-footer.tsx` 860, 964 | They join items or mark a value; they do not sit between two groups. |
| Drawings: `OnboardingStage.tsx:417` (`DeviceLink`, the link between two devices), `ShowcaseFrame.tsx:89`, `MiniAppScenes.tsx:181`, and the tick in the API docs' drawing of the selection toolbar (`plugins/plugin-api-docs/src/wireframes.tsx:1457`, `aria-hidden` fixture) | Part of a picture. The wireframes and `theme-preview` are excluded, as on [Borders](borders.md) and [Buttons](buttons.md); redraw the wireframe tick only if `TimelineSelectionMenu.tsx:234` changes. |
| Menu separators: `MENU_SEPARATOR_BASE_CLASS` and `MENU_COMPACT_SEPARATOR_BASE_CLASS` (`menu-styles.ts` 78, 41), used by `DropdownMenuSeparator`, `ContextMenuSeparator`, `CommandSeparator` and `PaneMaximizeButton.tsx:253` | The shared owners. A hand-drawn line inside a menu becomes one of them ([Menus and popovers](menus-and-popovers.md)). |
| `<hr>` with a border: `markdown-preview.tsx:1546`, `PluginOverviewMarkdown.tsx:99`, `PluginMarketplaceListing.tsx:311` | Already a border, on a real thematic break. |
| A rule after a group title in plugin CSS: `.ctf-group::after` (`chat-topics/app.css:1833`), `.wd-group::after` (`workdesk/app.css:700`) | Part of the title; it goes with the title ([Section headers](section-headers.md)). |

## Check your work

- Run the tests next to each file you change, through the build queue ([Running checks](README.md#running-checks)):
  - `node scripts/build-queue.mjs --label dividers -- pnpm --filter omnyo-plugin-workspace-github exec vitest run tests/app.test.tsx`
  - `node scripts/build-queue.mjs --label dividers -- pnpm --filter omnyo-plugin-workflows exec vitest run src/app.test.tsx`
  - `node scripts/build-queue.mjs --label dividers -- pnpm --filter omnyo-plugin-environment-git-worktree exec vitest run app.test.tsx`
  - `node scripts/build-queue.mjs --label dividers -- pnpm --filter omnyo-plugin-environment-project-checkout exec vitest run app.test.tsx`
  - Then each package's `typecheck` through the queue.
- No test asserts on the line itself; check the screens. Workspace GitHub's Launchpad rail shows the edge only when the window is wide enough for the rail (`@[76rem]/wgh:flex`). Open a workflow run for Phases and Run details, and the "Work in:" pickers for the branch sections.
- The gap above and below each edge matches the old line's margin, in light and dark. Increased contrast makes `--border-seam` and `--border-hairline` darker ([Borders](borders.md)). In forced colours the edge shows, where the old drawn line vanished.

## Inventory

`tag` rules match each line element's whole opening tag, so a `className` on its own line counts. The rules need the line's fill and skip `absolute`, `fixed` and `cursor-` lines (rails and resize handles) and the drawings of the app (`wireframes.tsx`, `theme-preview`, `showcase-hero`); variant A also skips `flex-1` lines, which are variant C. The timeline's unread divider is listed by hand.

```inventory
{
  "rules": [
    {"id": "thematic-break", "tag": "hr", "pattern": "", "paths": ["apps/app/src/components/plugin/management/PluginMarketplaceListing.tsx", "apps/app/src/components/plugin/management/PluginOverviewMarkdown.tsx", "apps/app/src/components/ui/markdown-preview.tsx"], "leave": true, "note": "Keep the native thematic break and its existing border in listings and Markdown."},
    {
      "id": "group-divider",
      "tag": "div|span|li",
      "pattern": "^(?=.*/>$)(?=.*className=\"(?:[^\"]*\\s)?h-(?:px|\\(--hairline\\))[\\s\"])(?=.*className=\"(?:[^\"]*\\s)?bg-(?:border|input|sidebar-border)\\b)",
      "unless": "className=\"[^\"]*(?:(?:^|\\s)flex-1(?=[\\s\"])|(?:^|\\s)(?:absolute|fixed)(?=[\\s\"])|cursor-|(?:^|[\\s\"])w-px(?=[\\s\"]))",
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "plugins/plugin-api-docs/src/wireframes.tsx", "plugins/theme-preview", "apps/app/src/components/showcase-hero"],
      "note": "A horizontal line drawn as an empty element between two groups (variant A). Delete it and give the next group `border-t` in the same line token."
    },
    {
      "id": "toolbar-tick",
      "tag": "div|span",
      "pattern": "^(?=.*/>$)(?=.*className=\"(?:[^\"]*\\s)?w-px[\\s\"])(?=.*className=\"(?:[^\"]*\\s)?h-(?:3|3\\.5|4|5)[\\s\"])(?=.*className=\"(?:[^\"]*\\s)?bg-)",
      "unless": "className=\"[^\"]*(?:(?:^|\\s)(?:absolute|fixed)(?=[\\s\"])|cursor-|animate-)",
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "plugins/plugin-api-docs/src/wireframes.tsx", "plugins/theme-preview", "apps/app/src/components/showcase-hero"],
      "note": "A short vertical tick between toolbar or header groups (variant B). Waits on Open questions."
    },
    {
      "id": "labelled-divider",
      "tag": "div|span|p",
      "pattern": "className=\"(?:(?=(?:[^\"]*\\s)?h-px[\\s\"])(?=(?:[^\"]*\\s)?flex-1[\\s\"])(?=(?:[^\"]*\\s)?bg-)|(?=[^\"]*before:h-px)(?=[^\"]*after:h-px)(?=[^\"]*before:bg-))",
      "unless": "className=\"[^\"]*(?:(?:^|\\s)(?:absolute|fixed)(?=[\\s\"])|cursor-)",
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "plugins/plugin-api-docs/src/wireframes.tsx", "plugins/theme-preview", "apps/app/src/components/showcase-hero"],
      "note": "A rule beside a label: each `h-px flex-1` line, or a label that draws both with `before:` and `after:` (variant C). Waits on Open questions."
    },
    {
      "id": "divider-css",
      "pattern": "^\\s*\\.[a-z][a-z0-9_-]*(?:-sep|-separator|-divider::(?:before|after))\\s*\\{",
      "fileTypes": ["css"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "A tick or a label's rule drawn in plugin CSS (variants B and C). Waits with them."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx", "symbol": "Unread divider, the rule after \"New\"", "note": "A labelled divider (variant C): `role=\"separator\" aria-label=\"New messages\"`, the word New and a 56 px accent fade after it, which retracts once read (`app.css:1938`). It is `w-14`, not `flex-1`, so the rules miss it. Waits on Open questions.", "lines": [1376] }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**37 matching lines in 18 files** (plugins 13 · standalone plugins 13 · app 11), plus 1 listed by hand.

### `group-divider` — 5 elements in 4 files

A horizontal line drawn as an empty element between two groups (variant A). Delete it and give the next group `border-t` in the same line token.

| File | Lines |
| --- | --- |
| [plugins/environment-git-worktree/app.tsx](../../../plugins/environment-git-worktree/app.tsx) | 455 |
| [plugins/environment-project-checkout/app.tsx](../../../plugins/environment-project-checkout/app.tsx) | 611 |
| [plugins/workflows/src/app.tsx](../../../plugins/workflows/src/app.tsx) | 1377, 1398 |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | 988 |

### `toolbar-tick` — 20 elements in 9 files

A short vertical tick between toolbar or header groups (variant B). Waits on Open questions.

| File | Lines |
| --- | --- |
| [apps/app/src/components/layout/DesktopZoomIndicator.tsx](../../../apps/app/src/components/layout/DesktopZoomIndicator.tsx) | 126 |
| [apps/app/src/components/pickers/ModelFavoritesBar.tsx](../../../apps/app/src/components/pickers/ModelFavoritesBar.tsx) | 627 |
| [apps/app/src/components/plugin/PluginSidebarFooterCards.tsx](../../../apps/app/src/components/plugin/PluginSidebarFooterCards.tsx) | 109 |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | 403, 419, 439 |
| [apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx](../../../apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx) | 266 |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 855 |
| [plugins/team-chat/app/MessageComposer.tsx](../../../plugins/team-chat/app/MessageComposer.tsx) | 1038, 1078 |
| [standalone-plugins/canvas/components/panel.tsx](../../../standalone-plugins/canvas/components/panel.tsx) | 851, 893, 911 |
| [standalone-plugins/canvas/components/panel.tsx](../../../standalone-plugins/canvas/components/panel.tsx) | 851, 893, 911 |
| [standalone-plugins/canvas/components/panel.tsx](../../../standalone-plugins/canvas/components/panel.tsx) | 851, 893, 911 |
| [standalone-plugins/canvas/components/project-header.tsx](../../../standalone-plugins/canvas/components/project-header.tsx) | 278 |

### `labelled-divider` — 10 elements in 4 files

A rule beside a label: each `h-px flex-1` line, or a label that draws both with `before:` and `after:` (variant C). Waits on Open questions.

| File | Lines |
| --- | --- |
| [apps/app/src/components/thread/decision-view/DecisionContextPane.tsx](../../../apps/app/src/components/thread/decision-view/DecisionContextPane.tsx) | 726, 733 |
| [apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx) | 1397, 1399 |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 1406, 1410, 1415, 1419 |
| [plugins/team-chat/app/ThreadPane.tsx](../../../plugins/team-chat/app/ThreadPane.tsx) | 364, 368 |

### `divider-css` — 2 lines in 2 files

A tick or a label's rule drawn in plugin CSS (variants B and C). Waits with them.

| File | Lines |
| --- | --- |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 1507 |
| [standalone-plugins/state-machines/src/styles/graph.css](../../../standalone-plugins/state-machines/src/styles/graph.css) | 751 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx) | `Unread divider, the rule after "New"`, lines 1376 | A labelled divider (variant C): `role="separator" aria-label="New messages"`, the word New and a 56 px accent fade after it, which retracts once read (`app.css:1938`). It is `w-14`, not `flex-1`, so the rules miss it. Waits on Open questions. |

## Left alone on purpose

3 more sites match this family but stay as they are, for the reason in each rule. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `thematic-break` — 3 elements in 3 files

Keep the native thematic break and its existing border in listings and Markdown.

| File | Lines |
| --- | --- |
| [apps/app/src/components/plugin/management/PluginMarketplaceListing.tsx](../../../apps/app/src/components/plugin/management/PluginMarketplaceListing.tsx) | 311 |
| [apps/app/src/components/plugin/management/PluginOverviewMarkdown.tsx](../../../apps/app/src/components/plugin/management/PluginOverviewMarkdown.tsx) | 99 |
| [apps/app/src/components/ui/markdown-preview.tsx](../../../apps/app/src/components/ui/markdown-preview.tsx) | 1584 |

<!-- inventory:end -->

## Open questions

- **Owner:** Fourteen toolbar ticks (variant B) use four colours (`bg-border` 6, `bg-border-hairline` 6, `bg-border-seam` 1, `bg-input` 1) and three heights (14, 16 and 20 px), and State Machines draws two more from one CSS class (`.stm-toolbar-sep`, 16 px, `var(--border)`). A border on a neighbour does not give a short tick. Should shared-ui export its stock `Separator` (`orientation="vertical"`, `decorative` by default) with one height and `bg-border-hairline`, with a registry item for plugins, or should the ticks go and the groups be told apart by spacing alone? **Until decided:** leave them; when you touch one, keep it `aria-hidden` (or `role="separator"` with `aria-orientation="vertical"`, as `FooterDivider` has) and use `bg-border-hairline`.
- **Owner:** Eight labelled dividers (variant C) come in five looks: Team Chat puts its day and reply count in a `bg-surface-recessed` pill between hairlines, and "New messages" in a `bg-surface-destructive` pill between `bg-destructive/40` lines; the timeline's update pause and Decision view's Earlier and Latest are 2xs or xs text between hairlines; Chat Topics draws one rule after its label, and the timeline's unread divider an accent fade after "New" that retracts once read. Should shared-ui get one labelled divider for timelines, or should each stay with the timeline it belongs to? **Until decided:** leave them as they are.
