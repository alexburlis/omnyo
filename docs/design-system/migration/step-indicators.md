# Step indicators

Hand-made rows of steps, bars or dots that show where someone is in a flow move onto `StepIndicator`. Target: [Steps](../components/step-indicator.md).

DESIGN.md: "Multi-step flows: `StepIndicator` above the flow and `StepTransition` around the step body." The Automations workflow setup (`plugins/automations/workflow-setup.tsx:225`, `SetupProgress`) already does this.

Three sites are left, and one of them needs `StepIndicator` to grow first:

| Site | Can move now |
| --- | --- |
| Account Pool sign-in bars | Yes |
| Team Chat Slack import steps | Yes |
| Tasks work lifecycle track | No: needs a small size and an attention tone on `StepIndicator` (see [When the target lacks something](#when-the-target-lacks-something) and [Open questions](#open-questions)) |

Neighbouring families:

| Site | Family |
| --- | --- |
| A bar or percentage for one task (`role="progressbar"`) | [`progress-bars`](progress-bars.md) |
| Phases of a running agent or workflow (Glance `PhaseLane`, `WorkflowPhaseStrip`) | Not here; see [Leave alone](#leave-alone). [`progress-bars`](progress-bars.md) also leaves them. |
| Coloured status dots drawn by hand | [`status-marks`](status-marks.md). It excludes `lifecycle-track.tsx` and sends it here. |
| The step strip of an agent question | Already `QuestionStepper` in [Question form](../components/question-form.md). |

## Spot it

### A local `StepIndicator` drawn as bars

[`plugins/account-pool/app.tsx:977`](../../../plugins/account-pool/app.tsx), rendered at line 2606 in `LoginDialog`:

```tsx
function StepIndicator({ step }: { step: 1 | 2 | 3 }) {
  return (
    <div className="flex gap-1.5" aria-label={`Step ${step} of 3`}>
      {[1, 2, 3].map((value) => (
        <span key={value} className={cn("h-1 flex-1 rounded-full", value <= step ? "bg-primary" : "bg-muted")} />
      ))}
    </div>
  );
}
```

Three 4 px bars in `bg-primary` and `bg-muted`. The steps have no names.

### Numbered chips

[`plugins/team-chat/app/SlackImportView.tsx:976`](../../../plugins/team-chat/app/SlackImportView.tsx), above the Slack import form: three `span` chips, "1. Upload ZIP", "2. Review & Start" and "3. Invite Team", the number written into the label. `activeImportStep` (line 906) is 1, 2 or 3.

```tsx
const reached = activeImportStep >= item.step;
const current = activeImportStep === item.step;

<span key={item.step} className={`rounded-full border px-2.5 py-0.5 font-medium ${
  current ? "border-foreground/40 bg-state-active text-foreground"
    : reached ? "border-border bg-card text-foreground"
    : "border-border text-muted-foreground"}`}>
  {item.label}
</span>
```

No list, no `aria-current`: a screen reader hears three labels and not which one is current. `aria-label` on a plain `div` is not read by screen readers. The dialog only ever shows step 2 (`loginDone === null`) or step 3; step 1 is choosing "Sign in to Codex" from the Add account menu before the dialog opens.

### A copy of the step track

[`plugins/tasks/views/work/lifecycle-track.tsx:19`](../../../plugins/tasks/views/work/lifecycle-track.tsx) `WorkLifecycleTrack`, used at [`plugins/tasks/views/work/detail.tsx:486`](../../../plugins/tasks/views/work/detail.tsx) with the seven `WORK_LIFECYCLE_STEPS` (Chat, Branch, PR, Checks, Review, Merged, Released). It copies `stepState` and `STEP_STATE_LABEL` from `step-indicator.tsx` and draws its own look:

```tsx
<li key={label} aria-current={state === "current" ? "step" : undefined} className="relative flex min-w-0 flex-col items-center">
  {isLast ? null : (
    <span aria-hidden="true" className={cn("absolute left-1/2 top-[5px] h-px w-full", index < currentIndex ? "bg-success" : "bg-border")} />
  )}
  <span aria-hidden="true" className={cn(
    "relative size-[11px] shrink-0 rounded-full border-[1.5px]",
    state === "complete" && "border-success bg-success",
    state === "current" && (attention
      ? "border-attention bg-attention ring-4 ring-attention/20"
      : "border-foreground bg-foreground ring-4 ring-foreground/15"),
    state === "upcoming" && "border-border bg-background",
  )} />
  <span className={cn("mt-1.5 max-w-full truncate text-2xs", …)}>
    {label}
    <span className="sr-only">, {STEP_STATE_LABEL[state]}</span>
  </span>
</li>
```

| | `StepIndicator` | `WorkLifecycleTrack` |
| --- | --- | --- |
| Marker | 24 px circle with the number or a check | 11 px dot, no number |
| Label | `text-sm` beside the marker; only the current label below 480 px | `text-2xs` under the dot, every label at every width |
| Layout | Flex row, connectors between items | Equal grid columns; connector from dot centre to dot centre |
| Complete | Ink (`bg-foreground`) | Green (`bg-success`) |
| Current | Ink ring at 10 % | Ink ring at 15 %, or the attention colour while a review waits |
| Steps | Three to six, per its page | Seven |

## Recipe

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { StepIndicator, type StepIndicatorStep } from "@omnyo/shared-ui/step-indicator";` |
| `plugins/*` (bundled) | `import { StepIndicator, type StepIndicatorStep } from "@/components/ui/step-indicator";` |
| `standalone-plugins/*` in this repository | `import { StepIndicator, type StepIndicatorStep } from "@omnyo/shared-ui/step-indicator";` (each lists `@omnyo/shared-ui` as a workspace dependency) |
| A plugin built outside this repository | Copy [`step-indicator.json`](../../../packages/plugin-registry/r/step-indicator.json) first (it pulls in `motion`, `success-check` and `utils`), then import from `@/components/ui/step-indicator`. |

| Hand-written | `StepIndicator` |
| --- | --- |
| `step: 1 \| 2 \| 3`, one-based | `currentIndex`, zero-based (`step - 1`) |
| Bars or dots with no names | `steps={[{ id, label }, …]}`; every step needs a short name |
| `aria-label={`Step ${step} of 3`}` on a `div` | `ariaLabel` names the flow ("Sign-in progress"); each label reads with its state |
| A local `stepState` and `STEP_STATE_LABEL` | Delete; the component has them |
| `bg-primary` filled bars | Ink markers and connectors; no colour prop |

Before and after, Account Pool:

```tsx
// After: plugins/account-pool/app.tsx
import { StepIndicator } from "@/components/ui/step-indicator";

const SIGN_IN_STEPS = [
  { id: "choose", label: "Choose" },
  { id: "sign-in", label: "Sign in" },
  { id: "connected", label: "Connected" },
] as const;

<StepIndicator steps={SIGN_IN_STEPS} currentIndex={loginDone === null ? 1 : 2} ariaLabel="Sign-in progress" />
```

Delete the local `StepIndicator` function. The bars have no names, so the labels come from the dialog: step 1 is choosing "Sign in to Codex" from the Add account menu, step 2 is the dialog titled "Sign in to Codex", and step 3 is headed "Connected {account}" (`LoginDialog`, line 2560). `LoginDialog` swaps its body by state without motion; wrap the body in `StepTransition` (`stepKey` "sign-in" or "connected", `direction="forward"`) only if the flow should slide, as the Steps page shows.

Before and after, the Slack import steps:

```tsx
// After: plugins/team-chat/app/SlackImportView.tsx
import { StepIndicator } from "@/components/ui/step-indicator";

const IMPORT_STEPS = [
  { id: "upload", label: "Upload ZIP" },
  { id: "review", label: "Review & Start" },
  { id: "invite", label: "Invite Team" },
] as const;

{activeTab === "import" ? (
  <StepIndicator steps={IMPORT_STEPS} currentIndex={activeImportStep - 1} ariaLabel="Slack import progress" />
) : null}
```

Drop the numbers from the labels: the marker draws them. The chips' `text-xs` pills become 24 px markers with `text-sm` labels; below 480 px only the current label shows. Step 3 is reached when the import completes or fails with a summary, so a finished import shows "Invite Team" as current, not complete, as today.

### When the target lacks something

`WorkLifecycleTrack` needs two things `StepIndicator` does not have. Add them to `packages/shared-ui/src/components/ui/step-indicator.tsx` first, in their own commit, with a story on the Steps catalog page (`apps/app/src/components/ui/step-indicator.stories.tsx`) and an update to [Steps](../components/step-indicator.md), then move the track.

| New prop | Type | Default | Effect, derived from `lifecycle-track.tsx` |
| --- | --- | --- | --- |
| `size` | `"default" \| "sm"` | `"default"` | `"sm"`: equal grid columns (`grid` with `repeat(n, minmax(0, 1fr))`); each `li` is `relative flex min-w-0 flex-col items-center`; marker `size-[11px] rounded-full border-[1.5px]` with no number or check; label under it, `mt-1.5 max-w-full truncate text-2xs`, shown at every width; connector `absolute left-1/2 top-[5px] h-px w-full`, filled `bg-foreground` up to the current step. |
| `currentTone` | `"default" \| "attention"` | `"default"` | `"attention"`: the current marker `border-attention bg-attention ring-4 ring-attention/20` and its label `font-medium text-attention-text`. Add ", Needs attention" to the current step's sr-only state. |

The complete markers and connectors stay ink at both sizes: [DESIGN.md](../../../DESIGN.md#status-marks) keeps green for results ("`result` … the only green mark"). The track's green line goes.

After both land:

```tsx
// plugins/tasks/views/work/detail.tsx
import { StepIndicator } from "@/components/ui/step-indicator";

<StepIndicator
  size="sm"
  steps={WORK_LIFECYCLE_STEPS.map((label) => ({ id: label, label }))}
  currentIndex={detail.lifecycleIndex}
  currentTone={review ? "attention" : "default"}
  ariaLabel={WORK_DETAIL_COPY.lifecycle}
  className="mt-5"
/>
```

Then delete `lifecycle-track.tsx`. `currentIndex` of 7 still shows every step complete with no current step, which `detail.test.tsx` checks.

## Leave alone

| Site | Why |
| --- | --- |
| `apps/app/src/components/onboarding/OnboardingViews.tsx:157` | Onboarding steps are buttons that jump back to a done step, with brand motion. The Steps page says markers take no clicks. |
| `standalone-plugins/state-machines/src/ui/outline/Outline.tsx:216`, `standalone-plugins/state-machines/src/ui/graph/Canvas.tsx:1445` | `aria-current="step"` marks a machine's current state in a tree and a graph, not a flow someone moves through. |
| `standalone-plugins/glance/components/shared.tsx:110` `PhaseLane`, `standalone-plugins/glance/components/card.tsx:762` | Phases of a running agent, coloured by run status, as one `role="img"`. The Steps page sends running work to Workflow progress and says the indicator has no tones. |
| `standalone-plugins/project-actions/bar-view.tsx:38` | "Step N of M" text in a running action's status line. |
| `apps/app/src/components/machines/ServerMoveOverlayView.tsx:359` `ServerMoveStepList` | Steps of a running server move with failed, skipped and stopped states and an icon per status. Running work with status belongs to [Workflow progress](../components/workflow-progress.md), not to the indicator. |
| `standalone-plugins/chat-topics/components/peek.tsx:48` `PeekProgress` | A `role="progressbar"` drawn as segments; [`progress-bars`](progress-bars.md) leaves it. |
| `standalone-plugins/state-machines/src/ui/screens/MachineHub.tsx:99` (`.stm-steps`), `standalone-plugins/sentry/src/ui/project-setup.tsx:423` (`.sentry-setup-step`), `standalone-plugins/inline-ui/steps.css` | Numbered instructions or a chat block of ordered steps, not a position in a flow. |

## Check your work

- Tests, through the build queue: `pnpm test --package omnyo-plugin-account-pool -- app.test.tsx`, `pnpm test --package omnyo-plugin-team-chat -- test/app.test.tsx` and `pnpm test --package omnyo-plugin-tasks -- views/work/detail.test.tsx`. The Tasks test finds the track by `getByRole("list", { name: "Lifecycle" })` and expects seven items and `aria-current="step"` on the current one; `StepIndicator` keeps both. For the new props, `pnpm test --package @omnyo/app -- src/components/ui/catalog-manifest.test.ts`.
- Catalog: Components → Steps (`components--step-indicator--overview`); check the new `sm` and attention stories there.
- Screen reader: each step reads "Label, Completed", "Label, Current step" or "Label, Not started". The Account Pool dialog now names its flow.
- Light and dark: markers and connectors are `--foreground` and `--border`; the attention tone uses `--attention`.
- Coarse pointer: nothing to tap. Labels grow on a phone.
- Forced colours: no rule targets the indicator. Fills turn to `Canvas` and the ring disappears, so complete steps differ by their check at the default size and not at all at `sm`. Check the `sm` track in forced colours before landing it (see Open questions).

## Inventory

```inventory
{ "rules": [
  { "id": "aria-current-step", "pattern": "aria-current=\\{[^}]*\"step\"", "paths": ["apps/app/src", "packages", "plugins", "standalone-plugins"], "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "apps/app/src/components/onboarding/OnboardingViews.tsx", "standalone-plugins/state-machines/src/ui/outline/Outline.tsx", "standalone-plugins/state-machines/src/ui/graph/Canvas.tsx"], "fileTypes": ["tsx"], "note": "A hand-drawn step track. Onboarding and the State Machines tree and graph are left alone." },
  { "id": "step-n-of-m-label", "pattern": "aria-label=\\{`Step \\$\\{\\w+\\} of ", "paths": ["apps/app/src", "packages", "plugins", "standalone-plugins"], "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"], "fileTypes": ["tsx"], "note": "A step position named only in an aria-label." },
  { "id": "numbered-step-chips", "pattern": "const reached = \\w*[Ss]tep >= item\\.step", "paths": ["apps/app/src", "plugins", "standalone-plugins"], "fileTypes": ["tsx"], "note": "Numbered chips that mark reached and current steps by hand (Team Chat Slack import)." }
],
  "sites": [] }
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**3 matching lines in 3 files** (plugins 3).

### `aria-current-step` — 1 lines in 1 files

A hand-drawn step track. Onboarding and the State Machines tree and graph are left alone.

| File | Lines |
| --- | --- |
| [plugins/tasks/views/work/lifecycle-track.tsx](../../../plugins/tasks/views/work/lifecycle-track.tsx) | 47 |

### `step-n-of-m-label` — 1 lines in 1 files

A step position named only in an aria-label.

| File | Lines |
| --- | --- |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | 979 |

### `numbered-step-chips` — 1 lines in 1 files

Numbered chips that mark reached and current steps by hand (Team Chat Slack import).

| File | Lines |
| --- | --- |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 982 |

<!-- inventory:end -->

## Open questions

- The lifecycle is a work item's status, with an attention state and seven steps, while the Steps page says "Don't use the indicator for status that can fail or need attention. It has no tones" and suggests three to six steps ([Steps](../components/step-indicator.md), open questions). **Until decided:** keep `WorkLifecycleTrack` and do not add `size` or `currentTone`; the spec in [When the target lacks something](#when-the-target-lacks-something) applies once `StepIndicator` is chosen.
- At `size="sm"` the markers carry no check or number, so in forced colours complete and upcoming steps look the same. **Until decided:** nothing changes while the track stays; it has the same gap today, because both `bg-success` and `bg-background` turn to `Canvas` behind a `CanvasText` border.
