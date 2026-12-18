# Steps

Show progress through a flow and move between its steps.

| | |
| --- | --- |
| Family | Navigation |
| Modules | `step-indicator`, `step-transition` |
| App import | `import { StepIndicator, type StepIndicatorStep } from "@omnyo/shared-ui/step-indicator";` and `import { StepTransition, type StepDirection } from "@omnyo/shared-ui/step-transition";` |
| Plugin import | `import { StepIndicator, type StepIndicatorStep } from "@/components/ui/step-indicator";` and `import { StepTransition, type StepDirection } from "@/components/ui/step-transition";` Standalone plugins install [`step-indicator.json`](../../../packages/plugin-registry/r/step-indicator.json) (pulls in `motion`, `success-check`, `utils`) and [`step-transition.json`](../../../packages/plugin-registry/r/step-transition.json) (pulls in `motion`, `utils`). The standalone plugins in this repo import `@omnyo/shared-ui/<module>` like the app. |
| Source | [`step-indicator.tsx`](../../../packages/shared-ui/src/components/ui/step-indicator.tsx), [`step-transition.tsx`](../../../packages/shared-ui/src/components/ui/step-transition.tsx). The motion classes live in [`app.css`](../../../apps/app/src/app.css) (`.omnyo-step-enter`, `.omnyo-step-exit`, `.omnyo-check-draw`). |
| Catalog | Components → Steps (`components--step-indicator--overview`), example [`step-indicator.tsx`](../../../apps/app/.ladle/catalog/examples/step-indicator.tsx), page [`step-indicator.stories.tsx`](../../../apps/app/src/components/ui/step-indicator.stories.tsx) |
| Tests | No unit test of its own. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

Two parts that work together. `StepIndicator` is a numbered row of steps joined by lines; it only shows where you are. `StepTransition` wraps the body of the step and slides the old body out and the new one in. Your own Back and Continue buttons move between steps (DESIGN.md: "StepIndicator above the flow and StepTransition around the step body").

## Use it for

- A setup or import flow with three to six named steps that someone moves through in order: the Automations workflow setup (Import, Brief, Preview, Run) in `plugins/automations/workflow-setup.tsx:227`.
- `StepTransition` alone for a two-state swap inside one panel that should read as forward and back: choose a workflow, then review it (`plugins/automations/workflow-panel.tsx:310`).

## Use something else when

| Situation | Use |
| --- | --- |
| Sections someone can open in any order | [Tabs](tabs.md) |
| One task's completion as a bar or percentage | [Progress](progress.md) |
| The stages of a running workflow or agent, with their own state | [Workflow progress](workflow-progress.md) |
| A question flow inside the composer | [Question form](question-form.md) |
| A single step that finished | [Success check](success-check.md) |

## Exports

| Export | Module | Kind | Purpose |
| --- | --- | --- | --- |
| `StepIndicator` | `step-indicator` | component (function) | The numbered row of steps. Renders `div > ol > li`. |
| `StepIndicatorStep` | `step-indicator` | interface | `{ id: string; label: string }`, one step. |
| `StepTransition` | `step-transition` | component (function) | Keeps the outgoing step on screen for one short exit while the new one enters. |
| `StepDirection` | `step-transition` | type | `"forward" \| "back"`. |

`StepIndicator` uses `CheckMark` from [`success-check`](success-check.md) for done steps.

## Props

### `StepIndicator`

No native attributes pass through.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `steps` | `readonly StepIndicatorStep[]` | required | The steps in order. `id` is the React key, so it must be unique. `label` is the visible name and its `title` tooltip. |
| `currentIndex` | `number` | required | Zero-based current step. Steps before it are complete, after it upcoming. Pass `steps.length` to show every step complete. |
| `ariaLabel` | `string` | `"Progress"` | `aria-label` of the `ol`. Name the flow ("Setup progress"). |
| `className` | `string` | none | On the outer `div` (`@container w-full min-w-0`). Use it for width (`max-w-lg`). |

When `currentIndex` goes up, the check marks of the steps that just completed draw in. When it goes down or stays the same, they show without drawing.

### `StepTransition`

No native attributes pass through.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `stepKey` | `string` | required | Identity of the step shown. Changing it starts the transition. Use the step id. |
| `direction` | `StepDirection` | `"forward"` | Which way the content travels. Set it in the same update that changes `stepKey`. |
| `children` | `ReactNode` | required | The body of the current step. |
| `className` | `string` | none | On the wrapper, a one-cell `grid min-w-0`. |

The old and new bodies share one grid cell (`[grid-area:1/1]`), so the wrapper is as tall as the taller of the two during the change.

## Variants and sizes

One look. Sizes are the same on fine and coarse pointers; only type grows on a phone.

| Part | Size | Classes |
| --- | --- | --- |
| Marker | 24 px circle, 1.5 px border | `size-6 rounded-full border-[1.5px]` |
| Number in marker | `text-xs` 12 px (14 px on a phone), semibold, tabular | `text-xs font-semibold tabular-nums` |
| Check in marker | 14 px, 1.75 stroke on a 16 viewBox | `CheckMark className="size-3.5"` |
| Current ring | 4 px of `--foreground` at 10% | `ring-4 ring-foreground/10` |
| Label | `text-sm` 13 px (15 px on a phone), 8 px from the marker, truncates with a `title` | `min-w-0 truncate text-sm`, `gap-2` |
| Connector | 2 px high, at least 16 px wide, 12 px from each side | `mx-3 h-0.5 min-w-4 flex-1 rounded-full` |

| State | Marker | Label | Connector after it |
| --- | --- | --- | --- |
| Complete | `border-foreground bg-foreground`, check in `text-background` | `text-muted-foreground` | filled with `bg-foreground` |
| Current | `border-foreground bg-background`, number in `text-foreground`, 4 px ring | `font-medium text-foreground` | empty (`bg-border`) |
| Upcoming | `border-border bg-background`, number in `text-subtle-foreground` | `text-subtle-foreground` | empty |

Narrow width: the indicator measures its own width (`@container`). Below 30 rem (480 px), only the current step's label shows; the others become `sr-only`, the current item grows three times as fast (`grow-[3]`) and the others keep their content width (`min-w-max`).

Motion:

| What | Duration and easing | Reduced motion |
| --- | --- | --- |
| Connector fill (`PROGRESS_FILL_TRANSITION`, `scaleX` 0 to 1 from the left) | `--motion-duration-slow` 350 ms, `--motion-ease-smooth` | none |
| Check draw (`.omnyo-check-draw`) | `--motion-duration-base` 250 ms, `--motion-ease-snappy`, 50 ms delay | none |
| New step enters (`.omnyo-step-enter`) | fade over 250 ms `--motion-ease-out`; travels 8 px from the right (forward) or left (back) over 350 ms `--motion-ease-smooth` | fade over 150 ms `--motion-ease-standard` |
| Old step exits (`.omnyo-step-exit`) | fade over 150 ms `--motion-ease-standard`; travels 4 px left (forward) or right (back) over 150 ms `--motion-ease-in` | fade over 150 ms `--motion-ease-standard` |
| Old step removed | after 200 ms (`MOTION_DURATION_MS.fast` + `TRANSITION_FALLBACK_SLACK_MS`) | same |

The first render plays no enter animation.

## States

| State | How it looks | What drives it |
| --- | --- | --- |
| Rest | See the state table above | `currentIndex` |
| Hover, pressed, focus | None. Neither part takes pointer input or focus. | none |
| Selected | The current step: ring and medium label, `aria-current="step"` | `currentIndex` |
| All complete | Every marker checked, every connector filled | `currentIndex >= steps.length` |
| Disabled, read-only, busy, error, open | None. Show busy and errors in the step body or on your buttons. | none |
| Changing step | Old body fades out and is `inert`, `aria-hidden` and `pointer-events: none`; new body fades and slides in | `stepKey` change |
| Forced colours | No rule targets this component. The browser replaces fills with `Canvas` and drops the ring (a box shadow), so the connector fill disappears and complete steps differ only by their check mark. `--border` becomes `CanvasText`. | `theme.css` forced-colors block |

## Keyboard and screen readers

- No keys. Neither part is focusable. Move with your own buttons: Back as a ghost [Button](button.md), disabled on the first step, and Continue as the default button. Return or Space on those buttons does the work.
- The list is an `ol` named by `ariaLabel`. The current `li` has `aria-current="step"`.
- Each label reads with its state: "Import, Completed", "Brief, Current step", "Preview, Not started". The marker and connector are `aria-hidden`. Hidden labels on narrow widths are still read.
- Nothing announces a step change. Move focus to the new step's heading or first field, or announce the change yourself.
- During a change, the old body is `inert` and `aria-hidden`, so only the new body is reachable.

## Touch and phones

- Nothing to tap. Keep the Back and Continue buttons at their touch sizes (see [Button](button.md)).
- Marker and connector sizes do not change on a coarse pointer. Labels grow to 15 px and numbers to 14 px on a phone.
- The narrow layout depends on the indicator's own width, not the viewport, so it also applies in a narrow panel on desktop.

## Rules

Do:

- Put `StepIndicator` above the flow and `StepTransition` around the body, as in the example.
- Keep `currentIndex` and `direction` in your state and set both in one update (`go()` in the example).
- Give the parent `overflow-hidden` when the 8 px travel would show outside it (the example wraps `StepTransition` in `Card className="overflow-hidden p-4"`).
- Keep labels to one or two words. They truncate.

Don't:

- Don't make the markers clickable or wrap the indicator in buttons. It takes no clicks.
- Don't use the indicator for status that can fail or need attention. It has no tones.
- Don't start work on mount inside the step body, and don't keep state there that must survive a step change. The exiting copy moves from key `step-<key>` to `exit-<key>` (`step-transition.tsx:82`, `:92`), so React mounts the old body again for its 200 ms exit: its local state resets and its mount effects run a second time. Keep step state in the parent.
- Don't key `StepTransition` by something that changes on every render.

`className` on `StepIndicator` may set width, margins and alignment. It may not recolour markers or labels. `className` on `StepTransition` may add padding and a minimum height.

## Tokens it uses

| Token | Utility | Used for |
| --- | --- | --- |
| `--foreground` | `bg-foreground`, `border-foreground`, `text-foreground`, `ring-foreground/10` | Complete marker, current marker and label, connector fill |
| `--background` | `bg-background`, `text-background` | Current and upcoming marker fill, check colour |
| `--border` | `bg-border`, `border-border` | Empty connector, upcoming marker |
| `--muted-foreground` | `text-muted-foreground` | Complete label |
| `--subtle-foreground` | `text-subtle-foreground` | Upcoming number and label |
| `--text-xs`, `--text-sm` | `text-xs`, `text-sm` | Number, label |
| `--motion-duration-fast`, `-base`, `-slow` | through the classes above | Step, check and fill motion |
| `--motion-ease-out`, `-in`, `-smooth`, `-snappy`, `-standard` | through the classes above | Step, check and fill motion |

Class tokens: `PROGRESS_FILL_TRANSITION`, `STEP_ENTER_CLASS`, `STEP_EXIT_CLASS`, `SUCCESS_CHECK_DRAW_CLASS` and `MOTION_DURATION_MS` from `motion`. See [Motion](../foundations/motion.md) and [Color](../foundations/color.md).

## Hand-written versions to replace

Family: [`step-indicators`](../migration/step-indicators.md). Recognise them by an `ol` or row of dots or bars with `aria-current="step"`, or a label built as `Step N of M`. Regex over `.tsx` in `apps/app/src`, `plugins` and `standalone-plugins`: `aria-current=\{[^}]*"step"|Step \$\{\w+\} of` (5 matches on 17 December 2026; three are left alone, below).

| Site | What it is | Note |
| --- | --- | --- |
| `plugins/account-pool/app.tsx:977` | Local `StepIndicator({ step })`: three 4 px bars in `bg-primary` and `bg-muted`, rendered at `:2606` | `aria-label` on a plain `div` is not read. Replace with `StepIndicator` and named steps. |
| `plugins/tasks/views/work/lifecycle-track.tsx:19` | `WorkLifecycleTrack`, used at `plugins/tasks/views/work/detail.tsx:486` | Copies `stepState` and `STEP_STATE_LABEL`, but draws 11 px dots, `text-2xs` labels under them, a `bg-success` line and an attention tone. `StepIndicator` has none of these. Keep the track for now (see Open questions). |

Leave alone: `apps/app/src/components/onboarding/OnboardingViews.tsx:157` (brand onboarding with clickable steps), `standalone-plugins/state-machines/src/ui/outline/Outline.tsx:216` and `standalone-plugins/state-machines/src/ui/graph/Canvas.tsx:1445` (the current state of a machine in a tree and a graph).

## Example

```tsx
import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { StepIndicator } from "@omnyo/shared-ui/step-indicator";
import {
  StepTransition,
  type StepDirection,
} from "@omnyo/shared-ui/step-transition";

const STEPS = [
  { id: "import", label: "Import" },
  { id: "brief", label: "Brief" },
  { id: "run", label: "Run" },
] as const;

export function Setup() {
  const [index, setIndex] = useState(0);
  const [direction, setDirection] = useState<StepDirection>("forward");
  const go = (next: number) => {
    setDirection(next > index ? "forward" : "back");
    setIndex(next);
  };

  return (
    <div className="flex w-full max-w-lg flex-col gap-4">
      <StepIndicator steps={STEPS} currentIndex={index} ariaLabel="Setup progress" />
      <div className="overflow-hidden">
        <StepTransition stepKey={STEPS[index].id} direction={direction}>
          <p className="text-sm">{STEPS[index].label}</p>
        </StepTransition>
      </div>
      <div className="flex justify-between">
        <Button variant="ghost" disabled={index === 0} onClick={() => go(index - 1)}>
          Back
        </Button>
        <Button disabled={index === STEPS.length - 1} onClick={() => go(index + 1)}>
          Continue
        </Button>
      </div>
    </div>
  );
}
```

## Open questions

- The step and check animations live in `apps/app/src/app.css:1996-2078`, not in shared-ui or `theme.css`, and `step-indicator.json` and `step-transition.json` carry only the class names. **Until decided:** use the parts inside the app or a plugin it hosts, where they animate; anywhere else the steps change with no motion, which is acceptable.
- In forced colours the filled connector and the current ring do not show (`step-indicator.tsx:22`, `:123`), so the current step differs from the next ones only by its medium label. **Until decided:** keep a visible label on every step and add no forced-colours rule of your own; the spoken state ("Current step") still marks it.
- `WorkLifecycleTrack` in Tasks (`plugins/tasks/views/work/lifecycle-track.tsx:19`) needs a small size, a success line and an attention tone that `StepIndicator` lacks. **Until decided:** keep the track, and do not add `size` or a tone to `StepIndicator`, as the [`step-indicators`](../migration/step-indicators.md) playbook says.
