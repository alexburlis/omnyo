# Progress

Show how far along a task is.

| | |
| --- | --- |
| Family | Loading, empty and error |
| Modules | `progress` |
| App import | `import { Progress } from "@omnyo/shared-ui/progress";` |
| Plugin import | `import { Progress } from "@/components/ui/progress";` Standalone plugins in this repository import `@omnyo/shared-ui/progress` like the app. A plugin built outside this repository installs [`progress.json`](../../../packages/plugin-registry/r/progress.json) (needs the npm package `@radix-ui/react-progress`, and `@omnyo/motion`, `@omnyo/utils`). |
| Source | [`progress.tsx`](../../../packages/shared-ui/src/components/ui/progress.tsx), fill transition in [`motion.ts`](../../../packages/shared-ui/src/components/ui/motion.ts) (`PROGRESS_FILL_TRANSITION`), sweep in [`theme.css`](../../../apps/app/src/components/ui/theme.css) (`.animate-indeterminate-progress`) |
| Catalog | Components → Progress (`components--progress--overview`), example [`progress.tsx`](../../../apps/app/.ladle/catalog/examples/progress.tsx), page [`progress.stories.tsx`](../../../apps/app/src/components/ui/progress.stories.tsx) |
| Tests | No unit test of its own. [`attachment-chip.test.tsx`](../../../apps/app/src/components/ui/attachment-chip.test.tsx) checks the `progressbar` an [Attachment chip](attachment-chip.md) draws: its name, `aria-valuenow` 41.6, and no `aria-valuenow` when the amount is unknown. [`plugins/tasks/views/manage/manage.test.tsx`](../../../plugins/tasks/views/manage/manage.test.tsx) finds the same bar by name. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts), [`motion-literals.test.ts`](../../../apps/app/src/components/ui/motion-literals.test.ts) (accepts `indeterminate-progress` as a named loop). |

## Use it for

- How far along a task is, when you can count its steps or bytes: importing 2 of 5 chats, uploading a file.
- That a task is working when you cannot count it: pass `value={null}`.
- A thin bar inside another control, such as a file chip (`AttachmentChip`) or a group header (Tasks milestones).

## Use something else when

- The person moves through steps: [Steps](step-indicator.md).
- You show the phases of a workflow: [Workflow progress](workflow-progress.md).
- You wait for content to appear: [Loading](skeleton.md).
- A task finished and the person should see that: [Success check](success-check.md).
- You show a level that is not a task, such as quota used or a context window. Those are meters and charts; [Motion](../foundations/motion.md) gives them their own role (Charts and meters: no animation on first paint or refresh).

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `Progress` | Component (`forwardRef` to the root `<div>`) | A 6 px bar: a fill for a value from 0 to 100, or a sweep for `null`. Its `displayName` is `"Progress"`. |

## Props

`Progress` wraps Radix `Progress.Root` (`@radix-ui/react-progress` 1.1.12) and draws its own `Progress.Indicator`. Every Root prop and every `<div>` attribute passes through; `ref` reaches the root `<div>`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `value` | `number \| null` | `0` | A number is clamped to 0–100 and fills that share. `null` draws the indeterminate sweep. Leaving it out draws an empty bar, not a sweep (Radix's own default is `null`; this wrapper's is `0`). |
| `aria-label` | `string` | none | Names the task ("Import progress"). Always pass it, or `aria-labelledby`. |
| `aria-hidden` | `boolean \| "true" \| "false"` | none | Pass `"true"` when text beside the bar already says the amount and the bar is decoration (`ThreadTodoCard`). |
| `className` | `string` | none | Width, placement and a thinner height (`h-1`, `h-0.5`). Merged last, onto the root. |
| `getValueLabel` | `(value: number, max: number) => string` | Radix: `` `${Math.round(value / max * 100)}%` `` | Sets `aria-valuetext`. Pass it when the amount reads better as words ("2 of 5 chats"). |
| `max` | `number` | Radix: `100` | Passed to Radix only. The fill always treats `value` as a percent, so leave `max` at 100; see Open questions. |
| `asChild` | `boolean` | `false` | Radix: render your own element as the root. |

Radix sets, on the root: `role="progressbar"`, `aria-valuemin="0"`, `aria-valuemax` (100), `aria-valuenow` (the clamped value, absent for `null`), `aria-valuetext` (absent for `null`), `data-state` (`"indeterminate"`, `"loading"` or `"complete"` at 100), `data-value`, `data-max`. The indicator gets the same `data-*`. Your props are spread after these, so an `aria-valuetext` you pass replaces `getValueLabel`. The wrapper adds `data-slot="progress"` on the root (before your props, so do not pass `data-slot`: the forced-colours rules need it) and `data-slot="progress-fill"` on the fill.

## Variants and sizes

| | Fine pointer | Coarse pointer |
| --- | --- | --- |
| Track | 6 px high (`h-1.5`), full width, fully rounded, `bg-state-active`, `overflow-hidden` | same |
| Fill | Full height, fully rounded, `bg-foreground` | same |
| Thin | `className="h-1"`: 4 px, for a bar beside text | same |
| Edge line | `className="absolute inset-x-0 bottom-0 h-0.5 rounded-none bg-transparent"`: a 2 px line along a container's edge (`AttachmentChip`) | same |

| Value | Fill |
| --- | --- |
| A number | `w-full`, moved left by `translateX(-(100 − value)%)` from `origin-left`; DESIGN.md's "scales along X" (Motion, Progress fill) describes this slide, and there is no `scaleX`. When the value changes it slides over `--motion-duration-slow` (350 ms) on `--motion-ease-smooth` (`PROGRESS_FILL_TRANSITION`). Below 0 shows 0; above 100 shows 100. |
| `null` | A third of the track (`w-1/3`) sweeps from −100% to +300% of its own width, every 1.5 s on `--motion-ease-in-out` (`animate-indeterminate-progress`, `theme.css:2077-2078`). The 1.5 s is a named loop: `motion-literals.test.ts:15` accepts `indeterminate-progress`, though DESIGN.md's list of named loops leaves it out. |

## States

| State | Look | What drives it |
| --- | --- | --- |
| Determinate | Fill to the value | `value` 0–100 |
| Complete | Full fill; `data-state="complete"` | `value={100}` |
| Indeterminate | Sweep | `value={null}` |
| Value changes | Fill slides over 350 ms | `PROGRESS_FILL_TRANSITION` |
| Reduce Motion, determinate | The fill snaps (`motion-reduce:transition-none`) | Media query |
| Reduce Motion, indeterminate | No sweep; a still fill over half the track (`width: 50%`, `translate: none`) | `theme.css` |
| Forced colours | The fill paints `Highlight`; the track gets a 1 px `CanvasText` outline inset by 1 px | `[data-slot="progress-fill"]`, `[data-slot="progress"]` theme rules |
| Increased contrast | The track darkens (`--state-active` rises to ink 18% light, 28% dark) | `prefers-contrast: more` |

It never takes focus, so it has no hover, pressed, focus, selected, disabled or open state. Finishing does not animate the bar away; remove it, or swap it for a [Success check](success-check.md) when the person started the task.

## Keyboard and screen readers

- No keys. It is not a control.
- A screen reader reads it as a progress bar with its `aria-label` and `aria-valuetext` ("40%" by default). For `null` there is no `aria-valuenow` or `aria-valuetext`, so only the label and role are read.
- Always write the amount beside the bar as text too ("Imported 2 of 5 chats"). The bar cannot say what the number counts.
- Put the bar and its text inside one `role="status"` element when updates should be announced (Chat Importer does this).
- When the bar only repeats text that is already there, hide it with `aria-hidden="true"`.

## Touch and phones

No change. The bar keeps its height on every pointer. If it sits beside text, size the text with the coarse-pointer rules of that text, not the bar.

## Rules

- Pass a number from 0 to 100, or `null`. Convert counts yourself: `(done / total) * 100`, and guard `total === 0`.
- Never pass `max`; never pass `NaN`.
- `className` sets width, placement and a thinner height. It may not change the fill or track colour or the radius, except `rounded-none bg-transparent` for the edge line.
- The bar appears at once. `DESIGN.md` has bars fade out over `fast` on completion; `Progress` does not do that itself, so the caller owns it.

## Tokens it uses

| Token | Utility | Light | Dark |
| --- | --- | --- | --- |
| `--state-active` | `bg-state-active` (track) | ink 11.8%, transparent | ink 22.5%, transparent |
| `--foreground` | `bg-foreground` (fill) | `--ink` `oklch(0.25 0.012 268)` | `--ink` `oklch(0.897 0.01 267)` |
| `--motion-duration-slow` | `duration-(--motion-duration-slow)` | 350 ms | 350 ms |
| `--motion-ease-smooth` | `ease-(--motion-ease-smooth)` | SwiftUI `.smooth` spring, `linear(…)` | same |
| `--motion-ease-in-out` | sweep keyframes | `cubic-bezier(0.42, 0, 0.58, 1)` | same |

See [Motion](../foundations/motion.md) (Progress fill, Spinners and progress) and [Color](../foundations/color.md).

## Hand-written versions to replace

Family: [Progress bars](../migration/progress-bars.md) (a new family; the catalog's former migration list did not have it). Recognise them by `role="progressbar"` on your own element, a native `<progress>`, or a fill sized with `` width: `${…}%` `` or `` transform: `scaleX(${…})` `` inside a rounded track. Counted on 17 December 2026:

| Site | What it is | Move to |
| --- | --- | --- |
| `standalone-plugins/pursue/app.tsx:220` | "Checks used" bar: a copy of `Progress` with `scaleX` | `<Progress aria-label="Checks used" value={…} />` plus the text it has |
| `standalone-plugins/chat-topics/components/feed.tsx:1614` | `RunProgress`, `.ctf-progress` with `scaleX` | `<Progress>`; delete `.ctf-progress*` |
| `standalone-plugins/canvas/components/node.tsx:820` | `.cnv-progress` with a width fill | `<Progress>` |
| `standalone-plugins/inline-ui/blocks.tsx:151` | The inline UI progress block, `.omnyo-inline-progress__track` | `<Progress>`, `value` converted from `value / maximum` |
| `standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx:352` | Native `<progress max={limit}>` for budgets | `<Progress>` with the value as a percent |
| `standalone-plugins/project-actions/bar-view.tsx:51` | `.pa-meter`, with an indeterminate CSS variant | `<Progress value={progress ? … : null}>` |
| `standalone-plugins/glance/components/companion.tsx:379` | 3 px × 44 px sweep with `animate-indeterminate-progress` in `bg-timeline-accent` | `<Progress value={null} aria-hidden className="h-0.75 w-11">`; the accent colour is lost |
| `apps/app/src/components/ui/route-navigation-indicator.tsx:80`, `page-updating-indicator.tsx:89`, `secondary-panel/BrowserTabContent.tsx:305` | 2 px edge loading lines with a transparent track that fade in and out; their sweeps are `bg-muted-foreground`, `bg-muted-foreground/60` and `bg-ring/70`, not `bg-foreground` | Candidates for the edge-line form above with `value={null}`; they keep their own fade, and moving them makes the sweep ink |
| `standalone-plugins/chat-topics/components/peek.tsx:54` | Segmented steps when there are few, a bar when many | Leave: segments are a different display |

Leave alone (meters, not tasks): `plugins/provider-usage/usage-ui.tsx`, `plugins/provider-usage/settings.tsx`, `plugins/account-pool/app.tsx:1019`, `plugins/account-usage/components/usage-footer.tsx`, `standalone-plugins/stats/*`, `ThreadContextWindowDetails.tsx`, `ThreadContextWindowIndicator.tsx`.

## Example

```tsx
import { Progress } from "@omnyo/shared-ui/progress";

export function ImportProgress({ done, total }: { done: number; total: number }) {
  return (
    <div role="status" className="flex w-72 flex-col gap-1.5">
      <Progress
        aria-label="Import progress"
        value={total === 0 ? null : (done / total) * 100}
      />
      <p className="text-xs text-muted-foreground tabular-nums">
        Imported {done} of {total} chats
      </p>
    </div>
  );
}
```

## Open questions

- `max` reaches Radix but not the fill (`progress.tsx:12` clamps `value` to 0 to 100). With `max={5} value={3}` the bar draws 3 % while `aria-valuetext` says 60 %; with `value` above `max` Radix logs an error and reports indeterminate while the bar still fills. **Until decided:** never pass `max`; pass `value` as a percent (`done / total * 100`), and `getValueLabel` when the amount reads better as words.
- `NaN` (for example `0 / 0 * 100`) makes Radix log an error and report indeterminate, while the fill's `translateX(-NaN%)` is ignored and the bar draws full. **Until decided:** guard the division: pass `null` while the total is unknown and `0` when it is 0.
