# Workflow progress

Show the phases of a running workflow.

| | |
| --- | --- |
| Family | Agent questions and progress |
| Modules | `workflow-progress` |
| App import | `import { WorkflowProgress, WorkflowPhaseStrip, WorkflowRunSummary, WorkflowStatusPill, countSettledWorkflowAgents, type WorkflowProgressSnapshot, type WorkflowProgressAgent, type WorkflowProgressAgentState, type WorkflowProgressPhase, type WorkflowStatusPillState } from "@omnyo/shared-ui/workflow-progress";` |
| Plugin import | `import { WorkflowProgress, WorkflowPhaseStrip, WorkflowRunSummary, WorkflowStatusPill, countSettledWorkflowAgents } from "@/components/ui/workflow-progress";` Standalone plugins in this repository import `@omnyo/shared-ui/workflow-progress` like the app. A plugin built outside this repository installs [`workflow-progress.json`](../../../packages/plugin-registry/r/workflow-progress.json), which pulls in `collapsible`, `focus-ring`, `icon`, `motion`, `status-dot`, `status-row` and `utils`. |
| Source | [`workflow-progress.tsx`](../../../packages/shared-ui/src/components/ui/workflow-progress.tsx) |
| Catalog | Components → Workflow progress (`components--workflow-progress--overview`), example [`workflow-progress.tsx`](../../../apps/app/.ladle/catalog/examples/workflow-progress.tsx), page [`workflow-progress.stories.tsx`](../../../apps/app/src/components/ui/workflow-progress.stories.tsx) |
| Tests | [`workflow-progress.test.tsx`](../../../apps/app/src/components/ui/workflow-progress.test.tsx) (only the failed phase is blamed; a phase whose agents were all skipped is not complete) |

## Use it for

- The phases of a workflow run and the agents in each, while it runs and after it ends.
- One line about a run in a card or banner: name, current phase, phase bars, agent count, elapsed time.
- One word for the state of a whole run: queued, complete, failed or cancelled.

## Use something else when

| You want | Use |
| --- | --- |
| How far along one task is | [Progress](progress.md) |
| A flow the person moves through | [Steps](step-indicator.md) |
| A thing with a state, details and actions | [Status row](status-row.md) |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `WorkflowProgress` | component | Phases with their agents, each with state, metrics and duration. Static, or with folding phases. |
| `WorkflowPhaseStrip` | component | One bar per phase, filled by how many of its agents finished. One bar for more than 8 phases. |
| `WorkflowRunSummary` | component | One line for a run: icon, name, current phase, strip, "N/M agents", elapsed. |
| `WorkflowStatusPill` | component | A badge for the end state of a run. |
| `countSettledWorkflowAgents(agents)` | function | How many agents are `done`, `failed`, `skipped` or `cancelled`. Use it for any "N of M" you show. |
| `WorkflowProgressSnapshot` | interface | `{ phases, agents }`, the input of the first three components. |
| `WorkflowProgressPhase` | interface | `{ index: number; title: string }`. |
| `WorkflowProgressAgent` | interface | One agent, below. |
| `WorkflowProgressAgentState` | type | `"queued" \| "running" \| "done" \| "failed" \| "skipped" \| "cancelled"`. |
| `WorkflowStatusPillState` | type | `"queued" \| "completed" \| "failed" \| "cancelled"`. |

### The agent you pass

| `WorkflowProgressAgent` field | Type | Effect |
| --- | --- | --- |
| `index` | `number` | React key when there is no `id`. |
| `id` | `string?` | React key. |
| `label` | `string` | The name, cut with an ellipsis; full text in `title`. A label like `"review:openai/high"` (matching `/^(.+?):([a-z0-9][a-z0-9.-]*\/[a-z0-9-]+)$/i`) shows "review" and a tier chip "openai · high". |
| `state` | `WorkflowProgressAgentState` | Mark, colour and state word. |
| `phaseIndex` | `number?` | The phase it belongs to. Agents without one, or with an unknown index, are listed after the phases with no heading. |
| `model` | `string` | Shown as the letters after `claude-` (`claude-opus-4` → "opus"), else in full. |
| `agentType` | `string?` | Shown before the model, joined with " · ". An empty part, or one the tier chip already starts with, is left out. |
| `metadata` | `readonly string[]?` | Replaces type and model in the descriptor. |
| `attempt` | `number` | Above 1 shows "Attempt N". |
| `cached` | `boolean` | Shows "Cached". |
| `tokens` | `number?` | Shows "48.2k tokens" (k and M, one decimal, a trailing ".0" dropped: "48k"); `title` "48,200 tokens used". Hidden at 0. |
| `toolCalls` | `number?` | Shows "31 tool calls" or "1 tool call". Hidden at 0. |
| `durationMs` | `number?` | Shows "41s" or "1m 04s" (rounded to the second, seconds padded to two digits). |
| `error` | `string?` | Shown under a failed agent. |
| `actionable` | `boolean?` | With `onAgentActivate`, the line becomes a button. |
| `lastProgressAt` | `number` | Required by the type; not drawn. Pass the time of the agent's last progress in epoch milliseconds, as the app's snapshots do; stories and tests pass `0`. |

## Props

No component passes native attributes through. Only `WorkflowPhaseStrip`, `WorkflowRunSummary` and `WorkflowStatusPill` take `className`.

### `WorkflowProgress`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `progress` | `WorkflowProgressSnapshot` | required | What to draw. |
| `settled` | `boolean` | required | The run has ended. Agents still `queued` or `running` then read as "Stopped". |
| `terminalState` | `"completed" \| "failed" \| "cancelled"` | none | How a settled run ended. A phase with no agents in a completed run reads as complete; in any other settled run, as stopped. In a failed run with no failed agent, the current phase reads as failed. |
| `currentPhaseIndex` | `number` | none | The phase the run is in. Without it: the phase with a running agent, else the first with unfinished agents, else the last with any agents. |
| `collapsiblePhases` | `boolean` | `false` | Phase headings become buttons that fold their agents. |
| `error` | `string \| null` | none | A run error in a box under the phases. |
| `onAgentActivate` | `(agent) => void` | none | Makes `actionable` agents buttons that call it. |

### `WorkflowPhaseStrip`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `progress` | `WorkflowProgressSnapshot` | required | Phases without agents still get a bar. Agents with no phase are left out. |
| `settled` | `boolean` | required | As above. |
| `currentPhaseIndex` | `number` | none | As above. |
| `showLabels` | `boolean` | `false` | Phase titles under the bars. |
| `className` | `string` | none | Width and margins, such as `w-14` or `px-3 pb-2`. |

Renders nothing when there are no phases.

### `WorkflowRunSummary`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `name` | `string` | required | The run's name, `font-medium`, cut with an ellipsis. |
| `progress` | `WorkflowProgressSnapshot \| null` | required | `null` hides the strip and the count. With no agents the count hides too; its `title` is "N of M agents finished". |
| `currentPhaseIndex` | `number` | none | As above. |
| `elapsed` | `ReactNode` | none | Shown after a 12 px clock, such as a live duration. `null` or left out hides it and the clock. |
| `icon` | `ReactNode` | none | Leading icon. |
| `className` | `string` | none | On the root `span` (`@container flex min-w-0 flex-1 items-center gap-2 text-left`). |

It always reads the run as not settled.

### `WorkflowStatusPill`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `state` | `WorkflowStatusPillState` | required | Which pill. There is no pill for a running run; the call sites show none. |
| `className` | `string` | none | On the `StatusBadge`. |

## Variants and sizes

Text sizes are 12 px (`text-xs`) and 10 px (`text-2xs`) at a fine pointer; on a phone they become 14 px and 11 px. Nothing else changes with the pointer.

| Part | Size |
| --- | --- |
| Static phase heading | `min-h-6` 24 px, `px-2`, `gap-2`; title `text-xs font-medium` |
| Folding phase heading | `button`, `min-h-7` 28 px, `rounded-md` 6 px, `px-2`, hover `bg-state-hover`; 14 px `ChevronDown` at the end in `text-subtle-foreground` (`text-muted-foreground` on hover), turned `-rotate-90` when folded. A phase with no agents is a plain row of the same height, with a 14 px blank where the chevron would be. Open agents sit in `pt-0.5 pb-1`. |
| Phase glyph | 14 px box with a 12 px `StatusDot`, or a 14 px `Circle` icon when stopped |
| Phase count | "settled/total" in `text-xs tabular-nums`, `title` "N of M agents finished"; with no agents: "No agents", "Didn’t run" or "Not started" |
| Phase meter | `h-1 w-10` (4 × 40 px), round, track `bg-state-active`; not drawn for a phase with no agents; hidden when the list is narrower than 22rem |
| Agent line | `rounded-md` 6 px, `px-2 py-1`, 24 px with one line of `text-xs`; 14 px mark box, `gap-2` |
| Nested agents | `ml-3.5 border-l border-border-seam pl-1.5`, 1 px apart |
| Tier chip | `rounded` 4 px, `px-1.5 py-px`, `text-2xs font-medium`, `bg-state-hover` |
| Agent details | `text-xs text-subtle-foreground tabular-nums`; descriptor up to 224 px (`max-w-56`), hidden below 26rem; metrics hidden below 24rem; duration at least 40 px, right-aligned |
| Agent error | `text-xs` on 20 px leading, `pl-5.5` (22 px) to line up with the name |
| Run error | `rounded-md`, `px-2 py-1.5`, `text-xs` on 20 px leading, `bg-destructive/5 ring-1 ring-destructive/15`, 14 px `AlertCircle` |
| List spacing | Static: `gap-2 py-1`. Folding: `gap-0.5`. |
| Strip | Bars `h-1.5` (6 px), `gap-1`, round, equal width, track `bg-state-active`; labels `text-2xs text-subtle-foreground`, 6 px below, cut with an ellipsis; while `settled` is false the current phase's label is `font-medium text-foreground`. An active phase shows at least 12 % fill. More than 8 phases: one bar with the overall share (`bg-destructive` if any phase failed, `bg-muted-foreground` when all are complete, else `bg-foreground`) and the label "Phase N of M · Title", or "K of M phases complete" with no current phase. |
| Run summary | `gap-2`; current phase `text-xs`, only with 2 or more phases, hidden below 24rem; strip `w-14` (56 px), hidden below 18rem; meta `text-xs`, `gap-2.5`; clock 12 px. The name takes the parent's text size. |
| Status pill | `StatusBadge`: `h-5` 20 px, `rounded-full`, `px-2`, `gap-1`, `text-xs font-medium`; 12 px icon or a 6 px dot |

The catalog's Long content note says the token and tool call counts hide below 20 rem (`apps/app/src/components/ui/workflow-progress.stories.tsx:311`); the code hides them below 24rem (`workflow-progress.tsx:291`), so go by 24rem.

The widths above are container queries. Only the roots of `WorkflowProgress` and `WorkflowRunSummary` are `@container`, so the descriptor, metrics and meter measure the whole list, not their own line.

### Status pill

| `state` | Tone | Mark | Text |
| --- | --- | --- | --- |
| `queued` | `pending` (`bg-state-hover text-muted-foreground`) | 6 px `bg-muted-foreground` dot | Queued |
| `completed` | `success` (`bg-state-hover text-muted-foreground`) | `Check` | Complete |
| `failed` | `error` (`bg-destructive/10 text-destructive-text`) | `X` | Failed |
| `cancelled` | `neutral` (`bg-state-hover text-muted-foreground`) | `Pause` | Cancelled |

## States

### Agents

| Shown as | When | Mark | Name colour | State word | Screen reader |
| --- | --- | --- | --- | --- | --- |
| Done | `done` | `StatusDot` `success` (check) | `text-muted-foreground` | — | "Finished" |
| Failed | `failed` | `StatusDot` `error` (circled x) | `text-destructive-text` | — | "Failed" |
| Running | `running` | `StatusDot` `active` (arc), spinning; line filled `bg-state-hover` | `font-medium text-foreground` | — | "Running" |
| Queued | `queued` | `StatusDot` `pending` (dashed ring) | `text-subtle-foreground` | Waiting | "Waiting to start" |
| Skipped | `skipped` | 14 px `X` icon | `text-subtle-foreground` | Skipped | "Skipped" |
| Cancelled | `cancelled` | 14 px `Pause` icon | `text-subtle-foreground` | Cancelled | "Cancelled" |
| Stopped | `queued` or `running` once `settled` | 14 px `Pause` icon | `text-subtle-foreground` | Stopped | "Stopped" |

An actionable line hovers to `bg-state-active` with no transition (`LIST_HOVER_TRANSITION`) and shows `FOCUS_RING_CLASS` on focus.

### Phases

| State | Glyph | Title colour | Meter and strip fill | Screen reader |
| --- | --- | --- | --- | --- |
| Complete | `success` dot | `text-muted-foreground` | full, `bg-muted-foreground` | "Complete" |
| Active | `active` dot, not spinning | `text-foreground` | share finished, `bg-foreground` | "In progress" |
| Failed | `error` dot; count turns `text-destructive-text` | `text-destructive-text` | full, `bg-destructive` | "Has a failure" |
| Pending | `pending` dot | `text-subtle-foreground` | empty | "Not started" |
| Stopped | 14 px `Circle` icon | `text-subtle-foreground` | share finished, `bg-subtle-foreground` | "Stopped" |

The active phase's arc stays still while a running agent's arc spins: DESIGN.md spins the arc only where live work is the subject, and in a workflow that is the running agent.

In forced colours every `StatusDot` draws in `CanvasText` (`forced-colors:text-[CanvasText]` in [`status-dot.tsx`](../../../packages/shared-ui/src/components/ui/status-dot.tsx)), so agent and phase marks keep their shapes and lose their colours.

How a phase's state is chosen (`derivePhaseState`):

1. Any failed agent: failed.
2. No agents: pending while running; once settled, complete if `terminalState` is `"completed"`, else stopped.
3. Settled run: failed if it is the current phase of a failed run; else, if every agent finished, complete (or stopped when any agent was cancelled or all were skipped); else stopped.
4. Running: all agents finished and not current: complete or stopped as above. Current, or any agent running, or any finished: active. Otherwise pending.

When `terminalState` is `"failed"` and some agent failed, the current phase is not blamed as well.

Fills move with `PROGRESS_FILL_TRANSITION` (transform, `--motion-duration-slow`, `--motion-ease-smooth`; none under reduced motion).

### Folding

With `collapsiblePhases`, each phase opens or folds on its own and remembers the choice. Before that:

| Run | A phase starts open when |
| --- | --- |
| Running | any agent is unfinished or failed |
| Settled | any agent is not `done` and not `skipped` |

The chevron turns with `DISCLOSURE_CHEVRON_TRANSITION`; the agents open with `COLLAPSIBLE_CONTENT_MOTION` (through `CollapsibleContent`). While the run is going (`settled` false), each time a phase becomes current it scrolls to 12 px below the top of the nearest `[data-detail-scroll-area]`. Only folding lists scroll; a static list does not.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | With `collapsiblePhases`, moves to each phase that has agents. Agents are stops only with `onAgentActivate` and `actionable`. |
| Return or Space | Folds or opens the phase, or calls `onAgentActivate`. |

| Part | What is read |
| --- | --- |
| Phase heading | Title, count, then ", {state}" from a hidden span. The folding heading is a `button` with `aria-expanded`. |
| Agent line | "{state}: " from a hidden span, then the name, tier and details as text. |
| Marks, glyphs, meters, chevrons, clock | `aria-hidden` |
| Strip | `role="img"`, `aria-label` "Phase 2 of 3: Draft. 1 of 3 phases complete" (or "1 of 3 phases complete" with no current phase); labels under it are `aria-hidden` |
| Status pill | Its text |

The count, the tokens and the name carry a `title` tooltip with the full value. Pointer only; screen readers get the visible text.

## Touch and phones

No part grows for a coarse pointer. Agent lines are 24 px (28 px on a phone, where `text-xs` gets 20 px leading) and folding phase headings are 28 px. Text follows the phone type scale. The container queries hide the descriptor, metrics, meter and summary strip in narrow panels.

## Rules

- Do pass `settled` as soon as the run ends, and `terminalState` to say how. Without them, an ended run still reads as running.
- Do pass `currentPhaseIndex` when a run fails. Without it the current phase is guessed (a phase with a running agent, else the first with unfinished agents, else the last with any agents), and in a failed run with no failed agent that guess is the phase marked failed. The catalog story States of a run says the last phase with agents, which is the case once every agent has finished.
- Do put a folding list inside an element with `data-detail-scroll-area`, as the call sites do, so the current phase stays in view.
- Do use `WorkflowRunSummary` for a one-line run, and `countSettledWorkflowAgents` for any agent count. Don't write "N/M agents" by hand.
- Do pass `onAgentActivate` only when activating opens something, and set `actionable` on those agents only.
- Don't use the strip or the meter for a single task's progress. Use [Progress](progress.md).
- Show `WorkflowStatusPill` only for a run that is queued or has ended.

## Tokens it uses

| Token | Utility | Use |
| --- | --- | --- |
| `--state-hover`, `--state-active` | `bg-state-hover`, `bg-state-active` | Running line, phase hover, tier chip, actionable hover, bar track |
| `--foreground`, `--muted-foreground`, `--subtle-foreground` | `text-*`, `bg-*` | Text, fills |
| `--destructive`, `--destructive-text` | `bg-destructive`, `text-destructive-text`, `bg-destructive/5`, `ring-destructive/15`, `bg-destructive/10` | Failed fill and text, error box, Failed pill |
| `--radius-md` | `rounded-md` 6 px | Agent lines, folding headings, run error |
| `--timeline-accent` | through `StatusDot` `active` | Running mark |
| `--border-seam` | `border-border-seam` | Nested agent rule |
| `--ring` | `FOCUS_RING_CLASS` | Focus |
| `--motion-duration-slow`, `--motion-duration-expand`, `--motion-ease-smooth` | motion classes | Fill and chevron |
| `--text-xs`, `--text-2xs` | `text-xs`, `text-2xs` | All text |

## Hand-written versions to replace

Family: `workflow-progress`. Playbook: [migration/workflow-progress.md](../migration/progress-bars.md).

How to recognise one: an agent count built from `countSettledWorkflowAgents` and `agents.length` with " agents" after it (`\}/\$?\{[^}]*\.length\} agents`), usually beside a duration.

| Site | What it rebuilds | Replace with |
| --- | --- | --- |
| `plugins/workflows/src/app.tsx:1076` | Run card header: name, "{settled}/{total} agents" and duration in `text-2xs` inside the disclosure button | `WorkflowRunSummary` (it brings the strip, which the card already draws under the header), once it has a trailing slot (see Open questions) |
| `plugins/workflows/src/app.tsx:1353` | Run panel meta line (`WorkflowRunPanelLoaded`): "`{settled}/{total} agents · {duration} elapsed`" ("total" once the run ended, "Not started" with no duration) in `text-2xs text-subtle-foreground` | `WorkflowRunSummary`, or a decision to add a meta-only part (see Open questions) |

Leave alone: one-task progress bars such as `standalone-plugins/chat-topics/components/feed.tsx:1622` and `peek.tsx:68` belong to [Progress](progress.md).

## Example

```tsx
import {
  WorkflowPhaseStrip,
  WorkflowProgress,
  type WorkflowProgressSnapshot,
} from "@omnyo/shared-ui/workflow-progress";

export function RunDetails({
  progress,
  running,
}: {
  progress: WorkflowProgressSnapshot;
  running: boolean;
}) {
  return (
    <div className="flex w-full max-w-lg flex-col gap-3">
      <WorkflowPhaseStrip progress={progress} settled={!running} showLabels />
      <div data-detail-scroll-area="base" className="max-h-72 overflow-y-auto">
        <WorkflowProgress
          progress={progress}
          settled={!running}
          terminalState={running ? undefined : "completed"}
          collapsiblePhases
        />
      </div>
    </div>
  );
}
```

## Open questions

- `WorkflowPhaseStrip` takes no `terminalState` (`workflow-progress.tsx:988-1001`), so in a completed run a phase with no agents reads as stopped and is not counted in "K of M phases complete", while `WorkflowProgress` calls the same phase complete. **Until decided:** use the strip as it is, and do not work out phase states yourself.
- `WorkflowRunSummary` always passes `settled={false}` to its strip (`workflow-progress.tsx:1151`), so a finished run's current phase still shows as active. **Until decided:** use it only while the run is going, as both callers do (`apps/app/src/components/promptbox/banner/ThreadWorkflowCard.tsx:33`, `plugins/workflows/src/app.tsx:788`).
- The phase meter and strip fills are plain spans without `data-slot="progress-fill"` (`workflow-progress.tsx:530-534`, `:1039-1043`, `:1074-1078`), so the forced-colours rule that redraws progress in `Highlight` misses them and their fills may not show. **Until decided:** leave them, and add no forced-colours rule of your own; the strip's `aria-label` and each phase's count still give the state.
- No part has a coarse-pointer size: actionable agent lines are 24 px and folding headings 28 px on touch. **Until decided:** leave them, and add no `pointer-coarse:` heights with `className`.
- The folding heading is a plain `button` with `aria-expanded` and no `aria-controls` (`workflow-progress.tsx:750-752`), not a `CollapsibleTrigger`. **Until decided:** nothing to do at the call site; the heading still reads as open or folded.
- `WorkflowRunSummary` sets no text size on the name and has no slot for a trailing pill or chevron, so the run card header (`plugins/workflows/src/app.tsx:1042`, in `WorkflowPreviewLoaded`) and the run panel meta line (`:1353`) cannot adopt it. **Until decided:** leave both hand-written until a `trailing` slot or a meta-only part exists.
