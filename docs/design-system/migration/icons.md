# Icons

Raw Hugeicons, hand-drawn glyph `svg`s and plugin CSS that sizes or colours `svg` move onto the shared icon and its names. Target: [Icon](../components/icon.md).

`Icon` draws a named glyph at the interface stroke (`--icon-stroke-width`, 1.3), sets `data-icon-root` so buttons and menus can size it, and resolves names a plugin registers. A raw `HugeiconsIcon` skips the stroke and the registry; a hand-drawn `svg` skips all three and draws its own stroke width.

Neighbouring families own the rest:

- A glyph that spins for a wait: [Spinners](spinners.md). `plugins/secrets/app.tsx:216` (a raw `Loading03Icon` with `animate-spin`) is counted there, so this page skips that file's rule and lists its other icon by hand.
- A glyph that stands for a state (running, done, failed, a coloured dot or ring): [Status marks](status-marks.md). Status-coloured `svg` rules (`.stm-brief-step--*`, `.stm-brief-gate--*`, `.stm-decision-recorded-glyph`) are skipped here.
- The tile around a glyph and its `svg` size rule (`.stm-cause-glyph`, `.stm-header-tile`, `.stm-triage-glyph`): [Icon tiles](icon-tiles.md).
- Chevrons drawn inside a select (`standalone-plugins/chime/app.tsx:167` `SelectChevron`, `.wd-select svg`): [Selects](selects.md). The icon in a search wrapper (`.wd-search svg`): [Search fields](search-fields.md).
- The `svg` rule of a plugin-made icon button (`.stm-icon-button svg`, `.stm-tool svg`, `.cnv-hud-button > svg` and the other classes [Icon buttons](icon-buttons.md) lists) or link button (`.stm-text-button svg`, [Link buttons](link-buttons.md)): those pages count it and delete it with the button. Skipped here with `unless`.
- An icon written out at its phone size (`size-3.5 max-md:pointer-coarse:size-5` in `SidebarUpdatesBadge.tsx` 62, 211): [Control heights](control-heights.md), variant C, which moves it to `COARSE_POINTER_COMPACT_ICON_SIZE_CLASS`.

## Spot it

| Variant | What it looks like | Sites |
| --- | --- | --- |
| Raw Hugeicons | `import { HugeiconsIcon } from "@hugeicons/react"` and `<HugeiconsIcon icon={Search01Icon} className="size-4" />` | [`plugins/docs/app.tsx`](../../../plugins/docs/app.tsx) (14, from line 1374), [`plugins/tasks/views/activity/task-activity.tsx`](../../../plugins/tasks/views/activity/task-activity.tsx) (5, from line 150), [`plugins/tasks/views/work/icons.tsx:52`](../../../plugins/tasks/views/work/icons.tsx) (a name map of its own), `plugins/tasks/editor/tasks-editor.tsx`, `plugins/plugin-api-docs/src/product-map.tsx`, `surface-card.tsx`, `plugins/theme-preview/theme-picker.tsx`, `plugins/secrets/app.tsx:177` |
| Hand-drawn glyph | A small function returning `<svg viewBox="0 0 24 24" stroke="currentColor">` or `viewBox="0 0 16 16"` with one or two paths | [`plugins/monaco-editor/components/FileToolbar.tsx`](../../../plugins/monaco-editor/components/FileToolbar.tsx) (`SaveIcon` 246, `TreeIcon` 260, file glyphs 277, 291, 304, `RotateIcon` 362), [`FileTreePanel.tsx`](../../../plugins/monaco-editor/components/FileTreePanel.tsx) (190, `Chevron` 454), [`standalone-plugins/project-actions/bar-view.tsx`](../../../standalone-plugins/project-actions/bar-view.tsx) (`ActionGlyph` 13, 104, 357, 480), [`plugins/account-usage/components/glyphs.tsx`](../../../plugins/account-usage/components/glyphs.tsx) (3, 22, 54, 84), [`standalone-plugins/stats/app.tsx`](../../../standalone-plugins/stats/app.tsx) (390, 518), [`standalone-plugins/sentry/src/ui/issue-card.tsx:98`](../../../standalone-plugins/sentry/src/ui/issue-card.tsx), [`standalone-plugins/inline-ui/blocks.tsx:15`](../../../standalone-plugins/inline-ui/blocks.tsx) (`CalloutGlyph`), [`records.tsx:98`](../../../standalone-plugins/inline-ui/records.tsx) (`FileGlyph`) |
| CSS `svg` rule | `.x svg { width: 14px; height: 14px; color: … }` in a plugin stylesheet, sizing or colouring whatever icon sits inside | `standalone-plugins/state-machines/src/styles/*.css` (`.stm-token svg`, `.stm-badge svg`, `.stm-run-chat svg` and others), `plugins/storage-retention/src/worktrees/style.css` (`.wt-*`), `standalone-plugins/workdesk/app.css`, `stats/app.css`, `sentry/src/ui/style.css`, `canvas/app.css` |

```tsx
// Raw Hugeicons — plugins/docs/app.tsx:1374
<HugeiconsIcon icon={HtmlFile01Icon} className="size-4" />

// Hand-drawn glyph — plugins/monaco-editor/components/FileTreePanel.tsx:452
function Chevron({ isOpen }: { isOpen: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" … className={cn("size-3 transition-transform", isOpen && "rotate-90")}>
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

/* CSS svg rule — standalone-plugins/state-machines/src/styles/graph.css:480 */
.stm-badge svg {
  width: 12px;
  height: 12px;
}
```

## Recipe

| Where | Import |
| --- | --- |
| `apps/app`, `packages/*`, `standalone-plugins/*` | `import { Icon } from "@omnyo/shared-ui/icon";` |
| `plugins/*` (bundled) | `import { Icon } from "@/components/ui/icon";` (some files use `experimental_Icon as Icon` from `@omnyo/plugin-sdk/app`, the same component) |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/icon.json`, then import from `@/components/ui/icon` |

### Raw Hugeicons

Swap the component and use the name. Keep the size class; drop `strokeWidth` if one is set.

The left column is every Hugeicons glyph these files import. "Same" means `icon.tsx` or `icon-extended.tsx` maps the name to that exact artwork; "nearest" means the name draws a sibling glyph, so check it on screen.

| Hugeicons import | `Icon name` |
| --- | --- |
| `Cancel01Icon` | `X` (same) |
| `Search01Icon` | `Search` (same) |
| `File01Icon` | `FileText` (same) |
| `Folder01Icon` | `Folder` (nearest: `FolderIcon`) |
| `Folder02Icon` | `FolderOpen` (same) |
| `FolderAddIcon` | `FolderPlus` (same) |
| `PlusSignIcon` | `Plus` (same) |
| `AlertCircleIcon` | `AlertCircle` (same) |
| `ArrowUpRight01Icon` | `ArrowUpRight` (same) |
| `ArrowRight01Icon` | `ChevronRight` (same; `ArrowRight` is `ArrowRight02Icon`, a different glyph) |
| `ArrowUp02Icon` | `ArrowUp` (same) |
| `AttachmentIcon` | `Paperclip` (same) |
| `ViewIcon`, `ViewOffSlashIcon` | `Eye` (same), `EyeOff` (nearest: `ViewOffIcon`) |
| `Notification02Icon` | `Bell` (nearest: `Notification01Icon`) |
| `BubbleChatIcon` | `MessageSquare` (same) |
| `CheckListIcon` | `ListTodo` (same) |
| `SourceCodeIcon` | `Code` (same) |
| `Clock01Icon`, `ComputerTerminal01Icon`, `Layers01Icon`, `SparklesIcon`, `SmartPhone01Icon` | `Clock`, `Terminal`, `Layers`, `Sparkles`, `Smartphone` (same) |
| `Loading03Icon` | `Spinner` ([Spinners](spinners.md)) |
| `HtmlFile01Icon`, `FileAddIcon`, `NotificationOff02Icon`, `Moon02Icon`, `Sun03Icon`, `CodeIcon`, `Heading02Icon`, `LeftToRightBlockQuoteIcon`, `LeftToRightListBulletIcon`, `TextBoldIcon`, `TextItalicIcon`, and in `plugin-icons.ts` `Activity03Icon`, `ArrowDataTransferHorizontalIcon`, `ComputerIcon`, `DatabaseIcon`, `TestTubeIcon` | No name yet. See "No name" below. |

`WorkGlyph` (`plugins/tasks/views/work/icons.tsx:22`, 11 uses) maps its own keys to Hugeicons. Its keys become: `pr` `GitPullRequest`, `draft` `GitPullRequestDraft`, `merge` `GitMerge`, `branch` `GitBranch`, `check` `CircleCheck`, `alert` `AlertTriangle`, `filter` `FilterHorizontal`, `external` `ArrowUpRight`, `close` `X` (all same), `review` `Eye` and `hidden` `EyeOff` (nearest). `kanban`, `progress` (`Task01Icon`), `live` (`Rocket01Icon`), `backlog` (`InboxIcon`), `display` (`PreferenceHorizontalIcon`) and `milestone` (`DiamondIcon`) have no name.

```tsx
// Before — plugins/secrets/app.tsx:177
<HugeiconsIcon icon={isRevealed ? ViewOffSlashIcon : ViewIcon} className="size-4" aria-hidden="true" />

// After (inside a Button, which sizes it)
<Icon name={isRevealed ? "EyeOff" : "Eye"} aria-hidden="true" />
```

Maps that pass a Hugeicons object through a prop (`plugins/tasks/views/work/icons.tsx` `glyphs`, `tasks-editor.tsx` `action.icon`, `plugin-api-docs` `icon`, `theme-picker.tsx` `option`) change their value type to `IconName` and render `<Icon name={…}>`. Remove the `@hugeicons/react` and `@hugeicons/core-free-icons` imports and, when nothing else uses them, the plugin's dependency on them.

### Hand-drawn glyph

Replace the function with `Icon` and the matching name; keep its size and placement classes.

| Site | Glyph | `Icon name` |
| --- | --- | --- |
| `FileTreePanel.tsx:190` | Close | `X` |
| `FileTreePanel.tsx:454` `Chevron` | Disclosure, turned when open | `ChevronRight` with `rotate-90` when open |
| `FileToolbar.tsx:277`, `:291`, `:304` | Code, braces, file | `Code`, no name (braces), `FileText` |
| `FileToolbar.tsx:362` `RotateIcon` | Reload | `RotateCcw` |
| `FileToolbar.tsx:246` `SaveIcon`, `:260` `TreeIcon` | Floppy disk, file tree | No name |
| `bar-view.tsx:13` `ActionGlyph` | `command` play, `link` arrow, `running` arc, `done` tick, `failed` mark | `Play`, `ArrowUpRight`, `Spinner` ([Spinners](spinners.md)), `Check`, `AlertCircle` |
| `bar-view.tsx:104`, `:357` | Close | `X` |
| `bar-view.tsx:480` | Menu chevron | `ChevronDown` |
| `glyphs.tsx:3` `RestingGlyph` | Clock | `Clock` |
| `glyphs.tsx:22` `CreditGlyph` | Coin stack | No name |
| `glyphs.tsx:54` `RefreshGlyph` | Refresh | `RotateCcw`. The drawn one turns the other way, but there is no clockwise name (`icon-registry.ts:113`), and `RotateCcw` is the refresh glyph everywhere else (48 uses in 39 files) |
| `glyphs.tsx:84` `DisclosureGlyph` | Disclosure | `ChevronRight` |
| `stats/app.tsx:390` | Refresh | `RotateCcw` |
| `stats/app.tsx:518` | Funnel | `Filter` |
| `issue-card.tsx:98` | Disclosure | `ChevronDown` |
| `inline-ui/blocks.tsx:15` `CalloutGlyph` | Info, warning, success in a circle | `Info`, `AlertCircle`, `CircleCheck`, once decided (see Open questions) |
| `inline-ui/records.tsx:98` `FileGlyph` | Link, file, download | `Link`, `FileText`, `Download`, once decided (see Open questions) |

```tsx
// Before — plugins/monaco-editor/components/FileTreePanel.tsx:452
<Chevron isOpen={isOpen} />

// After
<Icon name="ChevronRight" aria-hidden="true" className={cn("size-3 transition-transform", isOpen && "rotate-90")} />
```

Hand-drawn glyphs at 10 px (`glyphs.tsx`, `size-2.5`) keep that size through `className`; the shared stroke at 10 px is thinner than the drawn 1.2. Check them at 1× and 2×.

The context-window controls use two small disclosures. Replace the SVG
in `ThreadContextWindowDetails.tsx` with `<Icon name="ChevronRight" aria-hidden
className={…} />` and the one in `ThreadContextWindowIndicator.tsx` with
`ChevronDown`. Keep the existing size, rotation, transition and visibility
classes. Leave the separate usage ring alone. For Canvas zoom, replace the
two `HudGlyph` calls in `world.tsx` with `<Icon name="Minus" aria-hidden />`
and `<Icon name="Plus" aria-hidden />`. Keep the accessible names on their
buttons. Delete `HudGlyph` once both calls have moved.

### No name

When `ICON_NAMES` has no glyph for the picture:

1. If only one plugin needs it, register the artwork once, as [Skill Discovery does for refresh](../../../standalone-plugins/skill-discovery/app.tsx): `app.experimental_icons.register({ name: "monaco-save", component: SaveArtwork })`, then `<Icon name="monaco-save" />`. Draw the artwork with `stroke="currentColor"` and let it take `className`. `Icon` renders it inside a `data-icon-root` span, and the `[data-icon-root] :where(path, circle, …)` rule in `theme.css` sets its stroke to `--icon-stroke-width`, so a `strokeWidth` on the artwork has no effect.
2. If the app or several plugins need it, add the name to `EXTENDED_ICON_NAMES` and the artwork to `EXTENDED_ICON_MAP`. Use the [shared destination roles](../components/navigation-strip.md#destination-icons) for app navigation.

Do not keep a raw `HugeiconsIcon` for a missing name. Count the users of each glyph in the table above to choose between 1 and 2; Tasks' six `WorkGlyph` keys with no name (`kanban`, `progress`, `live`, `backlog`, `display`, `milestone`) are one plugin's, so they take 1.

### CSS `svg` rule

Move the size and colour onto the `Icon` and delete the rule:

```tsx
// Before — StateInspector.tsx:493, styled by .stm-token svg { width: 12px; height: 12px; color: var(--muted-foreground) } (inspector.css:487)
<span className="stm-token stm-token--model" title={…}>
  <Icon name="Bot" fallback="Circle" aria-hidden />
  {state.action.execution.model}
</span>

// After: the size and colour sit on the Icon; delete .stm-token svg
<span className="stm-token stm-token--model" title={…}>
  <Icon name="Bot" fallback="Circle" aria-hidden className="size-3 text-muted-foreground" />
  {state.action.execution.model}
</span>
```

An icon inside a shared `Button` needs no size at all; the button's `[&_[data-icon-root]]` rule sets it. If the rule sizes icons in a plugin-made button (`.stm-floating-close`, `.wd-expand`), that button belongs to [Icon buttons](icon-buttons.md); moving it to `Button size="icon-sm"` removes the need for the rule. A rule that colours a glyph with a status colour (`.stm-ready svg` and `.stm-authority svg`, both `--success-foreground`, beside "Ready to publish" and "Covered by existing standing authority") is a status mark: replace the glyph with `StatusDot tone="result"` ([Status marks](status-marks.md)) and delete the rule. Rules that rotate a disclosure (`.wd-row details[open] .wd-expand svg`, `.sentry-disclosure svg`) become a `rotate-*` class driven by the open state on the `Icon`, or `group-open:rotate-90` on a `<details>` group.

## Leave alone

| Site | Why |
| --- | --- |
| Brand marks and logos: `GithubFaviconIcon.tsx`, `OnboardingMark.tsx`, `OnboardingIntro.tsx`, `IosPlatformIcon.tsx`, the Stats masthead mark (`stats/app.tsx:352`, `.stats-brand-mark`) | Not interface glyphs. The Stats mark is skipped with `unless`. |
| Meters, rings and charts: the usage ring in `ThreadContextWindowIndicator.tsx`, `plugins/account-usage/components/usage-rail.tsx`, `usage-footer.tsx`, `usage-avatar-ring.tsx`, `plugins/push-notifications/chat-notices.tsx`, `chat-topics/components/peek.tsx`, `task-overview.tsx`, `stats-chart.tsx`, `stats-fabric.tsx` (and `.stats-fabric-trunk svg`), `inline-ui/chart.tsx`, `canvas/components/bound-module.tsx`, `board-layer.tsx`, `project-chat.tsx:500` (connectors), `state-machines/src/ui/graph/Canvas.tsx`, `MachineHardwareGraphic.tsx` | Data drawings. |
| Artwork registered with `app.experimental_icons.register`: Skill Discovery (`skill-discovery-refresh`), Glance (`CompanionIcon`, `glance/app.tsx:125`), Storage Retention (`icons/database-restore.tsx`), Push Notifications (`notification-icons.tsx`) | Already reaches `Icon` through the registry. |
| Status marks drawn by hand: `chat-topics/components/state-dot.tsx`, `row-rail.tsx:164`, `plugins/tasks/shared/icons.tsx` (status and priority) | [Status marks](status-marks.md). |
| `apps/app/src/components/ui/disclosure.tsx` | Already uses `omnyo-icon-stroke` and `data-icon-root`. |
| Drag arrows in `MacosSpotlightSection.tsx:191` and `MacosAppDragTile.tsx:100` | Illustrations of a macOS gesture. |
| `standalone-plugins/report-bug/app.tsx:200` | The animated thank-you tick, drawn with `pathLength` so it can stroke in. Keep its custom scene timing. Use [Success check](../components/success-check.md) for ordinary confirmations. |
| `standalone-plugins/self-improvement/screenshot.ts`, `report-bug/src/redacted-screenshot.ts`, `packages/plugin-build/src/svg-asset.ts` | `svg` strings for images and assets, not glyphs. |
| `.stats-page svg:focus-visible` (`stats/app.css:20`) | A focus outline for chart marks: [Focus rings](focus-rings.md). Skipped with `unless`. |
| `.stm-kind svg` (`state-machines/src/styles/base.css:84`, `:95`, `:106`) | Part of State Machines' `KindGlyph` tile, coloured per step kind; see [Icon tiles](icon-tiles.md), Leave alone. Skipped with `unless`. |

## Check your work

- Run the tests near what you changed through the build queue:
  - `node scripts/build-queue.mjs --label icons -- pnpm --filter @omnyo/app exec vitest run src/components/ui/icon-root.test.tsx`
  - Plugins: `node scripts/build-queue.mjs --label icons -- pnpm --filter <package> test` for each one touched: `omnyo-plugin-simple-notes` (`plugins/docs`), `omnyo-plugin-tasks` (`editor/editor.test.tsx`, `views/embed/embed.test.tsx`), `omnyo-plugin-secrets`, `omnyo-plugin-plugin-api-docs` (`test/surface-card.test.ts`, `app.test.tsx`), `omnyo-plugin-theme-preview`, `omnyo-plugin-monaco-editor`, `omnyo-plugin-omnyo--account-usage`, `omnyo-plugin-project-actions` (`tests/bar-view.test.ts`), `omnyo-plugin-stats`, `omnyo-plugin-sentry`, `omnyo-plugin-inline-ui`, `omnyo-plugin-state-machines`, `omnyo-plugin-workdesk`, `omnyo-plugin-omnyo--storage-retention`.
- Tests that find a glyph by `svg` or by `path` move to `[data-icon="<Name>"]`.
- No test guards plugins: [`icon-root.test.tsx`](../../../apps/app/src/components/ui/icon-root.test.tsx) scans only `apps/app/src`, `apps/web/src` and `packages/shared-ui/src` (lines 28–30). Check plugins with `node scripts/design-system-inventory.mjs --page icons.md --preview`.
- Catalog: Components → Icon (`components--icon--overview`). Find each new name in the glyph grid.
- Light and dark: `currentColor` follows the text colour; check icons that lost a CSS `color` rule.
- Coarse pointer under 768 px: icons in shared buttons grow with the button; an icon that lost a CSS size keeps its fine size unless you give it a `COARSE_POINTER_*_ICON_SIZE_CLASS`.
- Forced colours: `currentColor` maps to `CanvasText` or `ButtonText`; nothing to add.
- Zoom to 200%: the shared stroke stays at 1.3; hand-drawn strokes (1.2 to 2.25) no longer differ.

## Inventory

```inventory
{
  "rules": [
    {"id": "context-disclosure", "tag": "svg", "pattern": "DISCLOSURE_CHEVRON_TRANSITION", "paths": ["apps/app/src/components/thread/timeline/ThreadContextWindowDetails.tsx", "apps/app/src/components/thread/timeline/ThreadContextWindowIndicator.tsx"], "note": "Use ChevronRight in the details and ChevronDown in the indicator. Keep the 12 px size, rotation, visibility and transition."},
    {"id": "canvas-zoom", "tag": "svg", "pattern": "viewBox=\"0 0 24 24\"", "paths": ["standalone-plugins/canvas/components/world.tsx"], "note": "Replace both HudGlyph calls with Icon (Minus and Plus). [Icon buttons](icon-buttons.md) owns their controls."},
    {"id": "product-mark", "tag": "svg", "pattern": "", "paths": ["apps/app/src/components/onboarding/OnboardingIntro.tsx", "apps/app/src/components/onboarding/OnboardingMark.tsx", "apps/app/src/components/pull-request/GithubFaviconIcon.tsx", "apps/app/src/components/settings/IosPlatformIcon.tsx"], "leave": true, "note": "Keep brand artwork, platform marks and the Stats masthead."},
    {"id": "stats-brand", "tag": "svg", "pattern": "stats-brand-mark", "paths": ["standalone-plugins/stats/app.tsx"], "leave": true, "note": "The Stats logo identifies the plugin."},
    {"id": "illustration", "tag": "svg", "pattern": "", "paths": ["apps/app/src/components/machines/MachineHardwareGraphic.tsx", "apps/app/src/components/permissions/MacosAppDragTile.tsx", "apps/app/src/components/settings/MacosSpotlightSection.tsx"], "leave": true, "note": "Hardware silhouettes and drag diagrams explain a specific device or gesture."},
    {"id": "context-meter", "tag": "svg", "pattern": "viewBox=\"0 0 16 16\"", "paths": ["apps/app/src/components/thread/timeline/ThreadContextWindowIndicator.tsx"], "unless": "DISCLOSURE_CHEVRON_TRANSITION", "leave": true, "note": "The ring shows the proportion of context used. Its arc length carries data."},
    {"id": "data-drawing", "tag": "svg", "pattern": "", "paths": ["plugins/account-usage/components/usage-avatar-ring.tsx", "plugins/account-usage/components/usage-footer.tsx", "plugins/account-usage/components/usage-rail.tsx", "plugins/push-notifications/chat-notices.tsx", "standalone-plugins/canvas/components/board-layer.tsx", "standalone-plugins/canvas/components/bound-module.tsx", "standalone-plugins/canvas/components/project-chat.tsx", "standalone-plugins/chat-topics/components/peek.tsx", "standalone-plugins/chat-topics/components/task-overview.tsx", "standalone-plugins/inline-ui/chart.tsx", "standalone-plugins/state-machines/src/ui/graph/Canvas.tsx", "standalone-plugins/stats/components/stats-chart.tsx", "standalone-plugins/stats/components/stats-fabric.tsx"], "leave": true, "note": "These charts, connectors, usage arcs and countdowns encode values or geometry. Preserve their labels, data and motion preferences."},
    {"id": "registered-icons", "tag": "svg", "pattern": "", "paths": ["plugins/push-notifications/notification-icons.tsx", "plugins/storage-retention/icons/database-restore.tsx", "standalone-plugins/skill-discovery/app.tsx", "standalone-plugins/glance/components/companion.tsx"], "leave": true, "note": "Artwork already supplied to the icon registry. Keep the drawing behind the registered name."},
    {"id": "disclosure-root", "tag": "svg", "pattern": "omnyo-icon-stroke", "paths": ["apps/app/src/components/ui/disclosure.tsx"], "leave": true, "note": "The disclosure primitive already follows the stroke and icon root contract."},
    {"id": "thank-you", "tag": "svg", "pattern": "viewBox=\"0 0 24 24\"", "paths": ["standalone-plugins/report-bug/app.tsx"], "leave": true, "note": "This completion illustration draws its own animated stroke in the thank-you scene. Preserve the animation and timing."},
    {"id": "screenshot-xml", "tag": "svg", "pattern": "", "paths": ["standalone-plugins/report-bug/src/redacted-screenshot.ts", "standalone-plugins/self-improvement/screenshot.ts", "packages/plugin-build/src/svg-asset.ts"], "fileTypes": ["ts"], "leave": true, "note": "SVG strings used for screenshot encoding and the asset validator's example root are outside the component renderer."},
    {"id": "callback-arrows", "pattern": "svg\\(\"svg\",", "paths": ["plugins/ask-user-question/src/sidebar/callback-links-dom.ts"], "leave": true, "note": "The sidebar overlay draws connectors between measured rows, outside React."},
    {
      "id": "raw-hugeicons",
      "pattern": "<HugeiconsIcon\\b",
      "fileTypes": ["tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "plugins/secrets/app.tsx"],
      "note": "A raw Hugeicons render. `Icon` with the matching name."
    },
    {
      "id": "drawn-glyph",
      "pattern": "<svg\\b",
      "unless": "stats-brand-mark",
      "paths": [
        "plugins/monaco-editor/components/FileToolbar.tsx",
        "plugins/monaco-editor/components/FileTreePanel.tsx",
        "standalone-plugins/project-actions/bar-view.tsx",
        "plugins/account-usage/components/glyphs.tsx",
        "standalone-plugins/stats/app.tsx",
        "standalone-plugins/sentry/src/ui/issue-card.tsx",
        "standalone-plugins/inline-ui/blocks.tsx",
        "standalone-plugins/inline-ui/records.tsx"
      ],
      "fileTypes": ["tsx"],
      "note": "A hand-drawn glyph `svg` in the files that draw interface glyphs. `Icon`, or a registered name."
    },
    {
      "id": "css-svg-rule",
      "pattern": "(?:^|[\\s,>(])svg\\b[^{};]*[{,]\\s*$",
      "unless": "stm-(?:cause-glyph|header-tile|triage-glyph|decision-recorded-glyph|kind)\\b|stm-brief-(?:step|gate)--|wd-search|wd-select|stats-page svg:focus|stats-fabric-trunk|\\.(?:bt-icon-button|cnv-project-icon-button|sd-icon-button|stm-icon-button|stm-tool|ct-retry-button|ct-tags-button|pa-icon-only|pa-stop|cnv-hud-button|stm-text-button|stm-link|sd-link-button)(?![\\w-])",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["css"],
      "note": "Plugin CSS that sizes or colours an icon through `svg`. Put the size and colour on the `Icon` and delete the rule. Rules of icon buttons and link buttons are left to [Icon buttons](icon-buttons.md) and [Link buttons](link-buttons.md)."
    }
  ],
  "sites": [
    { "file": "plugins/secrets/app.tsx", "symbol": "reveal button icon (177)", "note": "`ViewIcon` / `ViewOffSlashIcon` → `Icon name=\"Eye\"` / `\"EyeOff\"`. The file's other raw icon (216) is a spinner, counted in [Spinners](spinners.md)." },
    {"file": "apps/app/src/components/machines/MachineHealthCharts.tsx", "symbol": "Usage graph", "lines": [271], "note": "Keep the dedicated usage graph.", "leave": true},
    {"file": "apps/app/src/components/machines/MachineLabel.tsx", "symbol": "Platform mark", "lines": [31], "note": "Keep the dedicated platform mark.", "leave": true},
    {"file": "apps/app/src/components/ui/glass-lens.tsx", "symbol": "Lens filter", "lines": [5], "note": "Keep the shared backdrop filter.", "leave": true},
    {"file": "apps/app/src/components/permissions/MacosDragHandle.tsx", "symbol": "Drag handle", "lines": [56], "note": "Use the shared icons pattern."},
    {"file": "apps/app/src/components/pickers/ModelSpeedControl.tsx", "symbol": "Speed filter", "lines": [59], "note": "Keep the dedicated speed filter.", "leave": true},
    {"file": "apps/app/src/components/settings/InterfaceDetailSetting.tsx", "symbol": "Interface example", "lines": [15], "note": "Keep the dedicated interface example.", "leave": true},
    {"file": "apps/app/src/components/ui/scroll-to-bottom-button.tsx", "symbol": "Jump button filter", "lines": [26], "note": "Keep the dedicated jump button filter.", "leave": true},
    {"file": "plugins/inline-vis/reply-views.tsx", "symbol": "Inline preview", "lines": [142], "note": "Keep the dedicated inline preview.", "leave": true},
    {"file": "standalone-plugins/chat-topics/components/state-dot.tsx", "symbol": "Chat speed and agent badges", "lines": [65, 77], "note": "The bolt and robot fit the existing icon corners and row margin.", "leave": true},
    {"file": "standalone-plugins/chat-topics/components/feed.tsx", "symbol": "Completion mark and wait indicator", "lines": [508, 862], "note": "Keep the dedicated completion mark and wait indicator.", "leave": true}
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**86 matching lines in 30 files** (app 2 · standalone plugins 36 · plugins 48), plus 2 listed by hand.

### `context-disclosure` — 2 elements in 2 files

Use ChevronRight in the details and ChevronDown in the indicator. Keep the 12 px size, rotation, visibility and transition.

| File | Lines |
| --- | --- |
| [apps/app/src/components/thread/timeline/ThreadContextWindowDetails.tsx](../../../apps/app/src/components/thread/timeline/ThreadContextWindowDetails.tsx) | 193 |
| [apps/app/src/components/thread/timeline/ThreadContextWindowIndicator.tsx](../../../apps/app/src/components/thread/timeline/ThreadContextWindowIndicator.tsx) | 190 |

### `canvas-zoom` — 1 elements in 1 files

Replace both HudGlyph calls with Icon (Minus and Plus). [Icon buttons](icon-buttons.md) owns their controls.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/components/world.tsx](../../../standalone-plugins/canvas/components/world.tsx) | 1922 |

### `raw-hugeicons` — 26 lines in 7 files

A raw Hugeicons render. `Icon` with the matching name.

| File | Lines |
| --- | --- |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 1405, 1418, 1540, 1787, 1883, 1910, 1923, 1937, 1947, 2193, 2283, 2297, 2427, 2435 |
| [plugins/plugin-api-docs/src/product-map.tsx](../../../plugins/plugin-api-docs/src/product-map.tsx) | 211, 1275 |
| [plugins/plugin-api-docs/src/surface-card.tsx](../../../plugins/plugin-api-docs/src/surface-card.tsx) | 136 |
| [plugins/tasks/editor/tasks-editor.tsx](../../../plugins/tasks/editor/tasks-editor.tsx) | 675, 736 |
| [plugins/tasks/views/activity/task-activity.tsx](../../../plugins/tasks/views/activity/task-activity.tsx) | 151, 380, 595, 608, 667 |
| [plugins/tasks/views/work/icons.tsx](../../../plugins/tasks/views/work/icons.tsx) | 52 |
| [plugins/theme-preview/theme-picker.tsx](../../../plugins/theme-preview/theme-picker.tsx) | 138 |

### `drawn-glyph` — 21 lines in 8 files

A hand-drawn glyph `svg` in the files that draw interface glyphs. `Icon`, or a registered name.

| File | Lines |
| --- | --- |
| [plugins/account-usage/components/glyphs.tsx](../../../plugins/account-usage/components/glyphs.tsx) | 3, 22, 54, 84 |
| [plugins/monaco-editor/components/FileToolbar.tsx](../../../plugins/monaco-editor/components/FileToolbar.tsx) | 246, 260, 277, 291, 304, 362 |
| [plugins/monaco-editor/components/FileTreePanel.tsx](../../../plugins/monaco-editor/components/FileTreePanel.tsx) | 190, 454 |
| [standalone-plugins/inline-ui/blocks.tsx](../../../standalone-plugins/inline-ui/blocks.tsx) | 15 |
| [standalone-plugins/inline-ui/records.tsx](../../../standalone-plugins/inline-ui/records.tsx) | 98 |
| [standalone-plugins/project-actions/bar-view.tsx](../../../standalone-plugins/project-actions/bar-view.tsx) | 25, 237, 463, 609 |
| [standalone-plugins/sentry/src/ui/issue-card.tsx](../../../standalone-plugins/sentry/src/ui/issue-card.tsx) | 98 |
| [standalone-plugins/stats/app.tsx](../../../standalone-plugins/stats/app.tsx) | 390, 518 |

### `css-svg-rule` — 36 lines in 12 files

Plugin CSS that sizes or colours an icon through `svg`. Put the size and colour on the `Icon` and delete the rule. Rules of icon buttons and link buttons are left to [Icon buttons](icon-buttons.md) and [Link buttons](link-buttons.md).

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 66, 67, 210, 263, 725, 872, 873, 874, 880, 963 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 674, 930, 2103 |
| [standalone-plugins/chat-topics/decision-inbox.css](../../../standalone-plugins/chat-topics/decision-inbox.css) | 69, 70, 196, 461 |
| [standalone-plugins/glance/components/glance.css](../../../standalone-plugins/glance/components/glance.css) | 32 |
| [standalone-plugins/inline-ui/records.css](../../../standalone-plugins/inline-ui/records.css) | 190, 195 |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 393, 397 |
| [standalone-plugins/state-machines/src/styles/attention.css](../../../standalone-plugins/state-machines/src/styles/attention.css) | 164 |
| [standalone-plugins/state-machines/src/styles/chrome.css](../../../standalone-plugins/state-machines/src/styles/chrome.css) | 284, 607 |
| [standalone-plugins/state-machines/src/styles/graph.css](../../../standalone-plugins/state-machines/src/styles/graph.css) | 454, 474 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 69, 487, 560, 1161 |
| [standalone-plugins/stats/app.css](../../../standalone-plugins/stats/app.css) | 112, 358 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 470, 522, 526 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [plugins/secrets/app.tsx](../../../plugins/secrets/app.tsx) | `reveal button icon (177)` | `ViewIcon` / `ViewOffSlashIcon` → `Icon name="Eye"` / `"EyeOff"`. The file's other raw icon (216) is a spinner, counted in [Spinners](spinners.md). |
| [apps/app/src/components/permissions/MacosDragHandle.tsx](../../../apps/app/src/components/permissions/MacosDragHandle.tsx) | `Drag handle`, lines 56 | Use the shared icons pattern. |

## Left alone on purpose

27 more sites match this family but stay as they are, for the reason in each rule, plus 9 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `product-mark` — 4 elements in 4 files

Keep brand artwork, platform marks and the Stats masthead.

| File | Lines |
| --- | --- |
| [apps/app/src/components/onboarding/OnboardingIntro.tsx](../../../apps/app/src/components/onboarding/OnboardingIntro.tsx) | 74 |
| [apps/app/src/components/onboarding/OnboardingMark.tsx](../../../apps/app/src/components/onboarding/OnboardingMark.tsx) | 10 |
| [apps/app/src/components/pull-request/GithubFaviconIcon.tsx](../../../apps/app/src/components/pull-request/GithubFaviconIcon.tsx) | 40 |
| [apps/app/src/components/settings/IosPlatformIcon.tsx](../../../apps/app/src/components/settings/IosPlatformIcon.tsx) | 6 |

### `stats-brand` — 1 elements in 1 files

The Stats logo identifies the plugin.

| File | Lines |
| --- | --- |
| [standalone-plugins/stats/app.tsx](../../../standalone-plugins/stats/app.tsx) | 352 |

### `illustration` — 0 elements in 0 files

Hardware silhouettes and drag diagrams explain a specific device or gesture.

None.

### `context-meter` — 1 elements in 1 files

The ring shows the proportion of context used. Its arc length carries data.

| File | Lines |
| --- | --- |
| [apps/app/src/components/thread/timeline/ThreadContextWindowIndicator.tsx](../../../apps/app/src/components/thread/timeline/ThreadContextWindowIndicator.tsx) | 239 |

### `data-drawing` — 12 elements in 12 files

These charts, connectors, usage arcs and countdowns encode values or geometry. Preserve their labels, data and motion preferences.

| File | Lines |
| --- | --- |
| [plugins/account-usage/components/usage-avatar-ring.tsx](../../../plugins/account-usage/components/usage-avatar-ring.tsx) | 55 |
| [plugins/account-usage/components/usage-footer.tsx](../../../plugins/account-usage/components/usage-footer.tsx) | 495 |
| [plugins/account-usage/components/usage-rail.tsx](../../../plugins/account-usage/components/usage-rail.tsx) | 265 |
| [plugins/push-notifications/chat-notices.tsx](../../../plugins/push-notifications/chat-notices.tsx) | 776 |
| [standalone-plugins/canvas/components/board-layer.tsx](../../../standalone-plugins/canvas/components/board-layer.tsx) | 439 |
| [standalone-plugins/canvas/components/bound-module.tsx](../../../standalone-plugins/canvas/components/bound-module.tsx) | 200 |
| [standalone-plugins/canvas/components/project-chat.tsx](../../../standalone-plugins/canvas/components/project-chat.tsx) | 500 |
| [standalone-plugins/chat-topics/components/task-overview.tsx](../../../standalone-plugins/chat-topics/components/task-overview.tsx) | 34 |
| [standalone-plugins/inline-ui/chart.tsx](../../../standalone-plugins/inline-ui/chart.tsx) | 206 |
| [standalone-plugins/state-machines/src/ui/graph/Canvas.tsx](../../../standalone-plugins/state-machines/src/ui/graph/Canvas.tsx) | 1251 |
| [standalone-plugins/stats/components/stats-chart.tsx](../../../standalone-plugins/stats/components/stats-chart.tsx) | 145 |
| [standalone-plugins/stats/components/stats-fabric.tsx](../../../standalone-plugins/stats/components/stats-fabric.tsx) | 41 |

### `registered-icons` — 4 elements in 4 files

Artwork already supplied to the icon registry. Keep the drawing behind the registered name.

| File | Lines |
| --- | --- |
| [plugins/push-notifications/notification-icons.tsx](../../../plugins/push-notifications/notification-icons.tsx) | 9 |
| [plugins/storage-retention/icons/database-restore.tsx](../../../plugins/storage-retention/icons/database-restore.tsx) | 3 |
| [standalone-plugins/glance/components/companion.tsx](../../../standalone-plugins/glance/components/companion.tsx) | 31 |
| [standalone-plugins/skill-discovery/app.tsx](../../../standalone-plugins/skill-discovery/app.tsx) | 12 |

### `disclosure-root` — 1 elements in 1 files

The disclosure primitive already follows the stroke and icon root contract.

| File | Lines |
| --- | --- |
| [apps/app/src/components/ui/disclosure.tsx](../../../apps/app/src/components/ui/disclosure.tsx) | 56 |

### `thank-you` — 0 elements in 0 files

This completion illustration draws its own animated stroke in the thank-you scene. Preserve the animation and timing.

None.

### `screenshot-xml` — 3 elements in 3 files

SVG strings used for screenshot encoding and the asset validator's example root are outside the component renderer.

| File | Lines |
| --- | --- |
| [packages/plugin-build/src/svg-asset.ts](../../../packages/plugin-build/src/svg-asset.ts) | 238 |
| [standalone-plugins/report-bug/src/redacted-screenshot.ts](../../../standalone-plugins/report-bug/src/redacted-screenshot.ts) | 589 |
| [standalone-plugins/self-improvement/screenshot.ts](../../../standalone-plugins/self-improvement/screenshot.ts) | 263 |

### `callback-arrows` — 1 lines in 1 files

The sidebar overlay draws connectors between measured rows, outside React.

| File | Lines |
| --- | --- |
| [plugins/ask-user-question/src/sidebar/callback-links-dom.ts](../../../plugins/ask-user-question/src/sidebar/callback-links-dom.ts) | 931 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/machines/MachineHealthCharts.tsx](../../../apps/app/src/components/machines/MachineHealthCharts.tsx) | `Usage graph`, lines 271 | Keep the dedicated usage graph. |
| [apps/app/src/components/machines/MachineLabel.tsx](../../../apps/app/src/components/machines/MachineLabel.tsx) | `Platform mark`, lines 31 | Keep the dedicated platform mark. |
| [apps/app/src/components/ui/glass-lens.tsx](../../../apps/app/src/components/ui/glass-lens.tsx) | `Lens filter`, lines 5 | Keep the shared backdrop filter. |
| [apps/app/src/components/pickers/ModelSpeedControl.tsx](../../../apps/app/src/components/pickers/ModelSpeedControl.tsx) | `Speed filter`, lines 59 | Keep the dedicated speed filter. |
| [apps/app/src/components/settings/InterfaceDetailSetting.tsx](../../../apps/app/src/components/settings/InterfaceDetailSetting.tsx) | `Interface example`, lines 15 | Keep the dedicated interface example. |
| [apps/app/src/components/ui/scroll-to-bottom-button.tsx](../../../apps/app/src/components/ui/scroll-to-bottom-button.tsx) | `Jump button filter`, lines 26 | Keep the dedicated jump button filter. |
| [plugins/inline-vis/reply-views.tsx](../../../plugins/inline-vis/reply-views.tsx) | `Inline preview`, lines 142 | Keep the dedicated inline preview. |
| [standalone-plugins/chat-topics/components/state-dot.tsx](../../../standalone-plugins/chat-topics/components/state-dot.tsx) | `Chat speed and agent badges`, lines 65, 77 | The bolt and robot fit the existing icon corners and row margin. |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | `Completion mark and wait indicator`, lines 508, 862 | Keep the dedicated completion mark and wait indicator. |

<!-- inventory:end -->

## Open questions

- Four raw glyphs have only a sibling name (`Folder01Icon` → `Folder`, `ViewOffSlashIcon` → `EyeOff`, `Notification02Icon` → `Bell`, and Tasks' `EyeIcon` → `Eye`, which draws `ViewIcon`), so their artwork changes slightly (`icon-extended.tsx` maps each name to the sibling). **Until decided:** use the nearest name as the Raw Hugeicons table says and check it on screen; do not register the exact glyphs.
- **Owner:** The inline UI blocks (`standalone-plugins/inline-ui/blocks.tsx:15`, `records.tsx:98`) render agent output under their own stylesheet and import no shared UI today (only `@omnyo/plugin-sdk`); Inline UI takes the shared-ui dependency for its controls ([migration README](README.md#when-a-package-cannot-import-shared-ui-yet)). Should they follow the app's icon set, through the SDK's `experimental_Icon`? **Until decided:** leave `CalloutGlyph` and `FileGlyph` as they are.
