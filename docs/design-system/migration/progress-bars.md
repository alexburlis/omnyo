# Progress bars

Hand-drawn task bars (an ARIA `progressbar` on a plain element, a native `<progress>`, a CSS track with a width or `scaleX` fill, a loose indeterminate sweep) move onto the shared bar. Target: [Progress](../components/progress.md).

`Progress` is a 6 px track (`bg-state-active`) with an ink fill (`bg-foreground`). A number from 0 to 100 sets the fill; `value={null}` draws the 1.5 s sweep. Four places already use it: `ThreadGoalCard.tsx:192`, `ThreadTodoCard.tsx:211`, `plugins/chat-importer/src/ui/ChatImportPanel.tsx:612` and `plugins/tasks/views/work/group-header.tsx:37`.

Neighbouring families own the rest:

- The 2 px bar inside a file chip: [Attachments](attachments.md) (`AttachmentChip` draws it).
- Steps the person moves through, and workflow phases: [Step indicators](step-indicators.md).
- Quota, context window and usage bars are meters, not tasks. They stay as they are (see Leave alone).

## Spot it

| Variant | What it looks like | Sites |
| --- | --- | --- |
| ARIA copy | `role="progressbar"` on your own `<div>` or `<span>`, with a child sized by `width: ${…}%` or `scaleX(…)` | [`standalone-plugins/pursue/app.tsx:220`](../../../standalone-plugins/pursue/app.tsx), [`standalone-plugins/chat-topics/components/feed.tsx:1614`](../../../standalone-plugins/chat-topics/components/feed.tsx) (`RunProgress`, `.ctf-progress`), [`standalone-plugins/canvas/components/node.tsx:820`](../../../standalone-plugins/canvas/components/node.tsx) (`.cnv-progress`), [`standalone-plugins/inline-ui/blocks.tsx:151`](../../../standalone-plugins/inline-ui/blocks.tsx) (`.omnyo-inline-progress__track`) |
| Native bar | `<progress max={…} value={…}>`, styled by the browser and `.stm-meter progress` | [`standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx:352`](../../../standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx) |
| Track and fill, no role | `h-2 overflow-hidden rounded-full bg-muted` with an `h-full bg-primary transition-all` child; no `role`, so a screen reader hears nothing | [`plugins/team-chat/app/SlackImportView.tsx:1221`](../../../plugins/team-chat/app/SlackImportView.tsx) (upload), `:1548` (import) |
| Loose sweep | A `w-1/3` child with `animate-indeterminate-progress` in a track you drew | [`standalone-plugins/glance/components/companion.tsx:379`](../../../standalone-plugins/glance/components/companion.tsx) (3 × 44 px, accent), and three 2 px edge lines: [`route-navigation-indicator.tsx:88`](../../../apps/app/src/components/ui/route-navigation-indicator.tsx), [`page-updating-indicator.tsx:98`](../../../apps/app/src/components/ui/page-updating-indicator.tsx), [`BrowserTabContent.tsx:305`](../../../apps/app/src/components/secondary-panel/BrowserTabContent.tsx) |
| Plugin CSS bar | A `.*-progress` or `.*-meter` class with its own track, fill and keyframes | `.ctf-progress`, `.cnv-progress`, `.omnyo-inline-progress__track`, `.stm-meter`, `.pa-meter` (2 px edge line with its own `pa-sweep` 1.4 s) at [`standalone-plugins/project-actions/bar-view.tsx:46`](../../../standalone-plugins/project-actions/bar-view.tsx) |

```tsx
// ARIA copy — standalone-plugins/pursue/app.tsx:219
<div
  role="progressbar"
  aria-label="Checks used"
  aria-valuemin={0}
  aria-valuemax={goal.maxIterations}
  aria-valuenow={goal.iterations}
  className="h-1.5 overflow-hidden rounded-full bg-state-active"
>
  <div
    className="h-full origin-left rounded-full bg-foreground transition-transform …"
    style={{ transform: `scaleX(${Math.min(1, goal.iterations / Math.max(1, goal.maxIterations))})` }}
  />
</div>

// Track and fill, no role — plugins/team-chat/app/SlackImportView.tsx:1221
<div className="h-2 overflow-hidden rounded-full bg-muted">
  <div className="h-full bg-primary transition-all" style={{ width: `${…}%` }} />
</div>

// Loose sweep — standalone-plugins/glance/components/companion.tsx:374
<span aria-hidden="true" data-glance-update-progress="" className="h-0.75 w-11 shrink-0 overflow-hidden rounded-full bg-surface-recessed">
  <span className="block h-full w-1/3 animate-indeterminate-progress rounded-full bg-timeline-accent" />
</span>
```

## Recipe

| Where | Import |
| --- | --- |
| `apps/app`, `packages/*`, `standalone-plugins/*` | `import { Progress } from "@omnyo/shared-ui/progress";` |
| `plugins/*` (bundled) | `import { Progress } from "@/components/ui/progress";` |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/progress.json` (pulls in `@radix-ui/react-progress`), then import from `@/components/ui/progress` |

### Map the props

| Hand-written | `Progress` |
| --- | --- |
| `role="progressbar"`, `aria-valuemin`, `aria-valuemax`, `aria-valuenow` | Delete. Radix sets them (`aria-valuemax` is always 100). |
| `aria-label` | `aria-label`, unchanged |
| A count: `done` of `total` | `value={total === 0 ? 0 : (done / total) * 100}` and `getValueLabel={() => `${done} of ${total}`}` so the screen reader hears the count, not a percent |
| A fraction from 0 to 1 (`node.progress`) | `value={fraction * 100}` |
| `max={limit}` on `<progress>` | Do not pass `max`; convert to a percent. The fill ignores `max` ([Progress](../components/progress.md), Open questions). |
| `scaleX(…)` or `width: …%` on a fill | Delete the fill; `Progress` draws it |
| `w-1/3 animate-indeterminate-progress` sweep | `value={null}` |
| Track height `h-1.5` | Nothing (the default). `h-1` or `h-0.5` through `className` for a thinner bar. |
| Track `h-2` (Slack import) | Drop to the default 6 px |
| Track size and margin in plugin CSS | Move them into `className` before you delete the rule: `.ctf-progress` (2 px, `margin: -2px 10px 6px 36px`) → `h-0.5 -mt-0.5 mr-2.5 mb-1.5 ml-9`; `.cnv-progress` (6 px, `margin: 6px 0 4px`) → `mt-1.5 mb-1`; `.omnyo-inline-progress__track` (5 px) → the default; `.stm-meter progress` (4 px) → `h-1`. |
| Fill colour (`bg-primary`, `bg-timeline-accent`, `--primary`) | Dropped. The fill is always ink, and `className` may not recolour it. `--primary` is already near-ink in both modes (`theme.css` 861, 1200), so only the Glance update bar's accent visibly changes. |
| `transition-all` or a CSS width transition | Delete. The fill slides over 350 ms and snaps under Reduce Motion. |

### ARIA copy and native bar

```tsx
// After — standalone-plugins/pursue/app.tsx
<Progress
  aria-label="Checks used"
  value={(goal.iterations / Math.max(1, goal.maxIterations)) * 100}
  getValueLabel={() => `${goal.iterations} of ${goal.maxIterations}`}
/>

// After — standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx:352
<Progress
  aria-label={`${budget.label}: ${budget.used} of ${budget.limit}`}
  value={budget.limit === 0 ? 0 : (Math.min(budget.used, budget.limit) / budget.limit) * 100}
  className="h-1"
/>
```

Keep the text the site writes beside the bar ("3 of 10"). Then delete the plugin CSS for the track and fill: `.ctf-progress` and `.ctf-progress-fill` (including the reduce-motion rule at `chat-topics/app.css:2797`), `.cnv-progress` and `.cnv-progress > span`, `.omnyo-inline-progress__track` and `> span`, `.stm-meter progress`. Keep layout classes such as `.omnyo-inline-progress__heading` until that block is rebuilt.

### Track and fill with no role

```tsx
// After — plugins/team-chat/app/SlackImportView.tsx:1216
<div role="status" className="mx-auto max-w-sm space-y-2">
  <p className="text-sm font-medium text-foreground">
    Uploading and scanning {uploadProgress.fileName}…
  </p>
  <Progress
    aria-label="Upload progress"
    value={uploadProgress.total > 0 ? Math.min(100, (uploadProgress.sent / uploadProgress.total) * 100) : null}
  />
</div>
```

The bar now has a name and a role. Put the bar and its text in one `role="status"` element only when the text changes as the work moves (the import count at `:1548` does; check the upload line, whose text holds the file name only).

### Loose sweep and edge lines

```tsx
// After — standalone-plugins/glance/components/companion.tsx:374 (inside the pill's <button>; see below)
<Progress value={null} aria-hidden="true" data-glance-update-progress="" className="h-0.75 w-11 shrink-0" />

// After — apps/app/src/components/ui/page-updating-indicator.tsx:87, keeping its fade
<Progress
  value={null}
  aria-label={visible ? label : undefined}
  aria-hidden={visible ? undefined : true}
  data-testid="page-updating-bar"
  className={cn(
    "pointer-events-none absolute inset-x-0 bottom-0 z-20 h-0.5 rounded-none bg-transparent transition-opacity duration-(--motion-duration-fast) animate-in fade-in-0",
    visible ? "opacity-100" : "opacity-0",
    className,
  )}
/>
```

`Progress` renders a `div` root and a `div` fill (Radix `Progress.Root` and `Progress.Indicator`). The Glance bar sits inside the companion pill's `<button>` (`companion.tsx:355`), where HTML allows only phrasing content such as `span`. The snippet above is the target once `Progress` can render a `span`; until then leave that bar hand-drawn (see Open questions). `Progress` always has `role="progressbar"`. The route and page indicators drop the role while hidden (`role={visible ? "progressbar" : undefined}`); with `Progress`, `aria-hidden` while hidden does the same job. `BrowserTabContent.tsx:296` pauses its sweep while hidden with `[animation-play-state:paused]`; there is no prop for that, so unmount the bar when the tab is not loading instead. The edge lines are written up in [Progress](../components/progress.md) as candidates, because moving them turns a muted sweep into an ink one; check each in light and dark before you move it.

`.pa-meter` (`standalone-plugins/project-actions/bar-view.tsx:46`) is an edge line too: `className="absolute inset-x-2 bottom-px h-0.5 rounded-none bg-transparent"` (or keep a `bg-state-hover` track by leaving out `bg-transparent`), `value={progress ? (progress.current / progress.total) * 100 : null}`, `aria-hidden` (the status text beside it is the live region). Then delete `.pa-meter`, `.pa-meter-fill`, `.pa-meter-indeterminate`, `@keyframes pa-sweep` and their reduce-motion and popover rules.

### When `Progress` is not enough

- A bar that must keep a colour (accent, primary, a tone): there is no `tone` prop. Move it with the ink fill; do not override the fill through a descendant selector.
- A bar with segments: use [Step indicators](step-indicators.md), or leave it (Chat Topics `PeekProgress`).
- A level that is not a task: it is a meter. Leave it.

## Leave alone

| Site | Why |
| --- | --- |
| `plugins/provider-usage/usage-ui.tsx:191`, `plugins/provider-usage/settings.tsx:83`, `plugins/account-pool/app.tsx:1008`, `plugins/account-usage/components/usage-footer.tsx:846`, `ThreadContextWindowIndicator.tsx:108`, `ThreadContextWindowDetails.tsx`, `standalone-plugins/stats/components/*` | Meters (quota, context window, usage share), not task progress. [Progress](../components/progress.md) sends them elsewhere. There is no shared meter yet, so each keeps its own colours and minimum width (`Math.max(usedPercent, 2)`) until one exists. |
| `plugins/automations/src/bot-usage.tsx:85` (`<meter>`) | A daily quota meter, native and labelled. |
| `plugins/account-usage/components/usage-rail.tsx:38` (`TONE_FILL`) and Glance's `PhaseLane` pips (`standalone-plugins/glance/components/shared.tsx:110`) | [Status marks](status-marks.md) sends these here. The rail colours a usage meter by tone; `PhaseLane` draws 10 × 4 px segments (`h-1 w-2.5`) as one `role="img"` ("step 2 of 4"). Neither is a task bar; segments belong with [Step indicators](step-indicators.md) if they move. |
| `standalone-plugins/chat-topics/components/peek.tsx:52` (`PeekProgress`, `.ctf-peek-progress`) and `plugins/automations/workflow-setup.tsx:240` (`FactsProgress`, one pill per weekly fact) | Segments when there are few steps; a different display. `PeekProgress` is excluded by file and by `unless`. Both are listed by hand as left alone. |
| `standalone-plugins/inline-ui/comparison.tsx:106` | A comparison range bar, not progress. |
| `MiniAppScenes.tsx:290`, `ShowcaseHeroCarousel.tsx` with `.omnyo-hero-progress-fill` (`apps/app/src/app.css:1830`), `plugins/plugin-api-docs/src/wireframes.tsx:677` | A slide timer and drawings, not task progress. The wireframe is excluded by `exclude`. |
| `AttachmentChip`'s bar, `StepIndicator`, `WorkflowProgress` internals | Already shared components. |
| `standalone-plugins/report-bug/app.css:163` (`.report-bug-auto-close-track`, `.report-bug-auto-close-fill`) | A 1.25 s countdown before the thank-you view closes, not task progress. Not matched by the rules. |
| `standalone-plugins/workspace-github/app.tsx:442` | A `Skeleton` with a width; a loading shape ([Empty and loading states](empty-loading-states.md)). |

## Check your work

- Run the tests near what you changed through the build queue:
  - `node scripts/build-queue.mjs --label progress-bars -- pnpm --filter omnyo-plugin-canvas exec vitest run tests/ui.test.tsx` (reads `aria-valuenow` "50"; still holds, since `value={0.5 * 100}`).
  - `node scripts/build-queue.mjs --label progress-bars -- pnpm --filter omnyo-plugin-glance exec vitest run tests/ui.test.tsx` (line 2395 looks for `[data-glance-update-progress] span` with `animate-indeterminate-progress`; `Progress` renders a `div` fill, so query `[data-slot="progress-fill"]`).
  - `node scripts/build-queue.mjs --label progress-bars -- pnpm --filter @omnyo/app exec vitest run src/components/ui/route-navigation-indicator.test.tsx src/components/plugin/PluginPageLoad.test.tsx` (`data-testid="page-updating-bar"` must still reach the root).
  - `omnyo-plugin-team-chat`, `omnyo-plugin-pursue`, `omnyo-plugin-chat-topics`, `omnyo-plugin-inline-ui`, `omnyo-plugin-state-machines` and `omnyo-plugin-project-actions` (`tests/bar-view.test.ts`) the same way, for the files you touched.
- A test that reads `aria-valuemax` from a hand-written bar now gets 100, and `aria-valuenow` becomes a percent.
- Catalog: Components → Progress (`components--progress--overview`). Compare the determinate, indeterminate and thin specimens.
- Light and dark: the ink fill on `bg-state-active`; check edge lines over their own surface.
- Coarse pointer: no change; the text beside the bar follows its own rules.
- Forced colours: the fill paints `Highlight`, the track gets a `CanvasText` outline. Hand-drawn bars lost both.
- Reduce Motion: the fill snaps; the sweep becomes a still half-width fill.

## Inventory

```inventory
{
  "rules": [
    {"id": "conditional-progress", "tag": "div", "pattern": "role=\\{visible \\? \"progressbar\"", "paths": ["apps/app/src/components/ui/page-updating-indicator.tsx", "apps/app/src/components/ui/route-navigation-indicator.tsx"], "note": "Move the conditional role and the inner sweep together, retaining the accessible label only while visible."},
    {"id": "quota-meter", "tag": "meter", "pattern": "background starts", "paths": ["plugins/automations/src/bot-usage.tsx"], "leave": true, "note": "The labelled meter measures quota usage. Progress would imply a task that completes."},
    {
      "id": "aria-progressbar",
      "pattern": "role=\"progressbar\"",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "standalone-plugins/chat-topics/components/peek.tsx",
        "apps/app/src/components/ui/route-navigation-indicator.tsx",
        "apps/app/src/components/ui/page-updating-indicator.tsx"
      ],
      "note": "`role=\"progressbar\"` on your own element. `Progress`. The two app edge lines are counted by their sweep."
    },
    {
      "id": "native-progress",
      "pattern": "<progress\\b",
      "fileTypes": ["tsx"],
      "note": "A native `<progress>`. `Progress` with the value as a percent."
    },
    {
      "id": "track-and-fill",
      "pattern": "\\bh-(?:1|1\\.5|2)\\s+overflow-hidden\\s+rounded-full\\s+bg-muted\\b",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/account-pool/app.tsx",
        "plugins/plugin-api-docs/src/wireframes.tsx"
      ],
      "note": "A rounded track with a width fill and no role. `Progress`."
    },
    {
      "id": "loose-sweep",
      "pattern": "\\banimate-indeterminate-progress\\b",
      "fileTypes": ["tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "An indeterminate sweep in a track you drew. `<Progress value={null}>`."
    },
    {
      "id": "css-progress",
      "pattern": "^\\s*\\.[a-z][\\w-]*-(?:progress__track|progress|meter)(?:\\s+progress)?\\s*\\{",
      "unless": "ctf-peek-progress|\\.omnyo-inline-progress\\s*\\{|\\.stm-meter\\s*\\{",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["css"],
      "note": "A plugin's own bar track (for State Machines, the `.stm-meter progress` rule; `.stm-meter` itself is the label and bar layout). Delete it with its fill, keyframes and reduce-motion rules once the markup uses `Progress`."
    }
  ],
  "sites": [
    { "file": "standalone-plugins/project-actions/bar-view.tsx", "symbol": "pa-meter (46)", "note": "A 2 px edge line with a width fill and its own sweep, `aria-hidden`. The CSS rule counts `.pa-meter`; this is the markup." },
    { "file": "standalone-plugins/chat-topics/components/peek.tsx", "symbol": "PeekProgress (.ctf-peek-progress, role=progressbar)", "lines": [52], "leave": true, "note": "One segment per step up to SEGMENT_MAX, a bar only beyond that: a segment display for few steps, not a task bar. Excluded from `aria-progressbar`." },
    { "file": "plugins/automations/workflow-setup.tsx", "symbol": "FactsProgress (role=status)", "lines": [240], "leave": true, "note": "One `h-1.5 w-5` pill per weekly fact (filled, green when complete) beside a count: a segment display for a few steps, like PeekProgress and Glance's PhaseLane, not a Progress bar. Segments belong with Step indicators if they move." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**22 matching lines in 15 files** (app 5 · standalone plugins 15 · plugins 2), plus 1 listed by hand.

### `conditional-progress` — 2 elements in 2 files

Move the conditional role and the inner sweep together, retaining the accessible label only while visible.

| File | Lines |
| --- | --- |
| [apps/app/src/components/ui/page-updating-indicator.tsx](../../../apps/app/src/components/ui/page-updating-indicator.tsx) | 87 |
| [apps/app/src/components/ui/route-navigation-indicator.tsx](../../../apps/app/src/components/ui/route-navigation-indicator.tsx) | 78 |

### `aria-progressbar` — 6 lines in 4 files

`role="progressbar"` on your own element. `Progress`. The two app edge lines are counted by their sweep.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/components/node.tsx](../../../standalone-plugins/canvas/components/node.tsx) | 857 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 1628 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 1628 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 1628 |
| [standalone-plugins/inline-ui/blocks.tsx](../../../standalone-plugins/inline-ui/blocks.tsx) | 151 |
| [standalone-plugins/pursue/app.tsx](../../../standalone-plugins/pursue/app.tsx) | 220 |

### `native-progress` — 1 lines in 1 files

A native `<progress>`. `Progress` with the value as a percent.

| File | Lines |
| --- | --- |
| [standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx](../../../standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx) | 352 |

### `track-and-fill` — 2 lines in 1 files

A rounded track with a width fill and no role. `Progress`.

| File | Lines |
| --- | --- |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 1221, 1548 |

### `loose-sweep` — 4 lines in 4 files

An indeterminate sweep in a track you drew. `<Progress value={null}>`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/secondary-panel/BrowserTabContent.tsx](../../../apps/app/src/components/secondary-panel/BrowserTabContent.tsx) | 305 |
| [apps/app/src/components/ui/page-updating-indicator.tsx](../../../apps/app/src/components/ui/page-updating-indicator.tsx) | 98 |
| [apps/app/src/components/ui/route-navigation-indicator.tsx](../../../apps/app/src/components/ui/route-navigation-indicator.tsx) | 88 |
| [standalone-plugins/glance/components/companion.tsx](../../../standalone-plugins/glance/components/companion.tsx) | 379 |

### `css-progress` — 7 lines in 5 files

A plugin's own bar track (for State Machines, the `.stm-meter progress` rule; `.stm-meter` itself is the label and bar layout). Delete it with its fill, keyframes and reduce-motion rules once the markup uses `Progress`.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 543 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 1776 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 1776 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 1776 |
| [standalone-plugins/inline-ui/app.css](../../../standalone-plugins/inline-ui/app.css) | 272 |
| [standalone-plugins/project-actions/app.css](../../../standalone-plugins/project-actions/app.css) | 66 |
| [standalone-plugins/state-machines/src/styles/base.css](../../../standalone-plugins/state-machines/src/styles/base.css) | 520 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/project-actions/bar-view.tsx](../../../standalone-plugins/project-actions/bar-view.tsx) | `pa-meter (46)` | A 2 px edge line with a width fill and its own sweep, `aria-hidden`. The CSS rule counts `.pa-meter`; this is the markup. |

## Left alone on purpose

1 more sites match this family but stay as they are, for the reason in each rule, plus 2 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `quota-meter` — 1 elements in 1 files

The labelled meter measures quota usage. Progress would imply a task that completes.

| File | Lines |
| --- | --- |
| [plugins/automations/src/bot-usage.tsx](../../../plugins/automations/src/bot-usage.tsx) | 85 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/chat-topics/components/peek.tsx](../../../standalone-plugins/chat-topics/components/peek.tsx) | `PeekProgress (.ctf-peek-progress, role=progressbar)`, lines 52 | One segment per step up to SEGMENT_MAX, a bar only beyond that: a segment display for few steps, not a task bar. Excluded from `aria-progressbar`. |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | `FactsProgress (role=status)`, lines 240 | One `h-1.5 w-5` pill per weekly fact (filled, green when complete) beside a count: a segment display for a few steps, like PeekProgress and Glance's PhaseLane, not a Progress bar. Segments belong with Step indicators if they move. |

<!-- inventory:end -->

## Open questions

- The State Machines budget bars (`ActiveWork.tsx:352`) and Pursue's "Checks used" bar (`pursue/app.tsx:220`) show how much of a limit is used. [Progress](../components/progress.md) lists them for `Progress`, but its own rule sends levels that are not tasks to meters. **Until decided:** move both to `Progress` as the recipe shows; Pursue already draws exactly the `Progress` look.
- The inline UI progress block (`inline-ui/blocks.tsx:151`) draws agent-written chat output. [Plugin-local primitives](plugin-local-primitives.md) and [Plugin CSS tokens](plugin-css-tokens.md) leave those renderers alone as content; Inline UI takes the shared-ui dependency only for its controls ([migration README](README.md#when-a-package-cannot-import-shared-ui-yet)). Whether a progress block is content or a control is open. **Until decided:** leave the block and `.omnyo-inline-progress__track` as they are; they stay in the inventory.
- `Progress` always renders `div`s (`progress.tsx:15`), and the Glance update bar sits inside the companion pill's `<button>` (`companion.tsx:355`), which may hold only phrasing content. `Progress` could render a `span` root on request. **Until decided:** leave the Glance update bar hand-drawn.
