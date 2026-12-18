# Plugin-local primitives

Some plugins keep their own kit of building blocks (`primitives.tsx`, `glyphs.tsx`, `fields.tsx`, `shared.tsx`) that copies shared components and hooks under local names; move each export onto the shared module it copies, then shrink or delete the kit. Target: the shared module each export copies, from [the component index](../README.md#index) and [Modules](../modules.md).

A local kit looks like a shared module to the rest of the plugin: 30 State Machines files import `src/ui/primitives.tsx`. Each export drifts on its own (its own button variants, its own label look, its own timer), and a fix in shared-ui never reaches it.

Most exports are a component that another family already covers by what it draws: a pill is [Label chips](./label-chips.md), a dot is [Status marks](./status-marks.md). That family owns the export, and its page has the recipe. This page is the map from each kit to those families, plus the two kinds of export no other family owns: local clock hooks and local `Field` wrappers.

## Spot it

| Variant | What it looks like | Sites |
| --- | --- | --- |
| A. Local kit module | A plugin file whose exports are generic UI parts, imported across the plugin | 9 modules; see [The kits](#the-kits) |
| B. Local clock | A 30 s or 60 s `Date.now()` clock: a local hook (`useNow(…, 30_000)`, `useClock(…)`, `useNowTick()`, `useMinute()`) or the same `setInterval(() => setNow(Date.now()), 30_000)` written inline | 19: State Machines 9 (through `primitives.tsx:293`), Tasks 4 (`useNowTick`, `views/activity/time.ts:74`), `standalone-plugins/chat-topics/components/row-rail.tsx:46` (`useMinute`, a 60 s store of its own), `standalone-plugins/chat-topics/components/feed.tsx:1929` (inline, 60 s), `plugins/scheduled-send/app.tsx:260` (inline, 30 s), `plugins/account-usage/components/usage-panel.tsx:64`, `plugins/push-notifications/chat-notices.tsx:173`, and by hand `plugins/provider-usage/app.tsx:567` (a 60 s re-render counter) |
| C. Local field wrapper | `Field` with `label`, `hint` and sometimes `error` around a control | `standalone-plugins/state-machines/src/ui/primitives.tsx:213` (5 uses), `plugins/tasks/views/manage/shared.tsx:111` (12 uses) |

Variant B, `standalone-plugins/state-machines/src/ui/primitives.tsx:293` and a caller (`screens/MachineList.tsx:38`):

```tsx
export function useNow(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [active, intervalMs]);
  return now;
}

const now = useNow(true, 30_000);
```

Variant C, `plugins/tasks/views/manage/shared.tsx:111`. The `label` names nothing: it has no `htmlFor` and wraps nothing, so the control has no accessible name from it:

```tsx
export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="space-y-1.5">
      <label className="block text-xs font-medium text-muted-foreground">{label}</label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
```

## The kits

Each export is owned by the family in the last column. Work through the owners; the kit is done when only plugin logic is left in it.

### State Machines `src/ui/primitives.tsx` (30 importers)

| Export | Line | Owner |
| --- | --- | --- |
| `Pill`, `Chip` | 31, 44 | [Label chips](./label-chips.md) (`StatusBadge`, `Badge`) |
| `StatusDot` | 57 | [Status marks](./status-marks.md) |
| `Button` (renames `primary` → `default`, `secondary` → `outline`; adds `icon`, `pending`, `disabledReason`) | 61 | [Buttons](./buttons.md); see [Button](../components/button.md) |
| `EmptyState`, `Skeleton` | 122, 201 | [Empty and loading states](./empty-loading-states.md) keeps both: they already render `EmptyStateBlock` and `DelayedLoading` |
| `Alert`, `ErrorAlert` | 134, 164 | [Superseded modules](./superseded-modules.md): `Alert` goes; `ErrorAlert` stays, redrawn on `Notice` |
| `Field` | 213 | This page, variant C |
| `Dialog`, `Sheet` | 241, 269 | [Dialogs](./dialogs.md) |
| `useNow` | 293 | This page, variant B (the 1 s caller in `instance/InstanceScreen.tsx:114` keeps it) |
| `formatClock`, `formatAbsolute`, `formatRelative`, `TimeAgo` | 307–336 | Nobody yet: see [Open questions](#open-questions) |

### State Machines `src/ui/inspector/fields.tsx` (7 importers)

| Export | Line | Owner |
| --- | --- | --- |
| `CommitInput`, `DurationField` | 32, 231 | [Text fields](./text-fields.md) |
| `CommitTextarea` | 92 | [Textareas](./textareas.md) (`.stm-textarea` at line 118) |
| `SelectField` | 133 | [Selects](./selects.md) |
| `RadioField` | 184 | [Other native inputs](./other-native-inputs.md) |
| `Section` | 285 | [Section headers](./section-headers.md) |
| `KvGrid`, `KvRow` | 338, 342 | [Key-value rows](./key-value-rows.md) |
| `IconButton` | 360 | [Icon buttons](./icon-buttons.md) (variant D); its `title` tooltip is [Tooltips](./tooltips.md) |

### Workspace GitHub `components/glyphs.tsx` (4 importers) and `components/empty-state.tsx` (1)

| Export | Line | Owner |
| --- | --- | --- |
| `StateGlyph`, `ChecksGlyph` | 37, 63 | [Status marks](./status-marks.md) |
| `DiffBar`, `DiffNumbers` | 93, 117 | [App parts to share](./app-parts-to-share.md) (diff tally) |
| `RepoTag`, `RefPill`, `LabelPill`, `DraftPill` | 130, 146, 214, 222 | [Label chips](./label-chips.md) |
| `Avatar` | 161 | [Avatars](./avatars.md) |
| `Age` | 189 | Nobody yet: see [Open questions](#open-questions) |
| `Kbd` | 201 | [Keycaps](./keycaps.md) |
| `SectionLabel` | 230 | [Section headers](./section-headers.md) |
| `CountChip` | 249 | [Count badges](./count-badges.md) |
| `EmptyState` (`empty-state.tsx:3`) | 3 | [Empty and loading states](./empty-loading-states.md) (a hand copy of `EmptyStateBlock`) |

### Glance `components/shared.tsx` (4 importers)

| Export | Line | Owner |
| --- | --- | --- |
| `StatusChip` | 76 | [Label chips](./label-chips.md) |
| `PhaseLane`, `GlancePhaseMeter` | 110, 262 | Kept: [Step indicators](./step-indicators.md) leaves `PhaseLane` alone (run phases coloured by status, one `role="img"`) |
| `GlanceStatusMark` | 144 | [Status marks](./status-marks.md) |
| `Row`, `SummaryRows` | 338, 371 | [Key-value rows](./key-value-rows.md): a `<dl>` label and value grid (not in its list yet) |

### Tasks `views/manage/shared.tsx` (5 importers) and `components/empty-state.tsx` (4)

| Export | Line | Owner |
| --- | --- | --- |
| `ColorSwatchPicker` | 45 | [App parts to share](./app-parts-to-share.md) |
| `CheckboxField` | 79 | [Checkboxes](./checkboxes.md) |
| `Field` | 111 | This page, variant C |
| `EmptyState` (`components/empty-state.tsx:5`) | 5 | Kept: [Empty and loading states](./empty-loading-states.md) lists it as a wrapper already on `EmptyStateBlock` |

### Automations `workflow-setup.tsx` (exports used by 5 files)

| Export | Line | Owner |
| --- | --- | --- |
| `selectControl` (a class string for a raw `<select>`, used at `workflow-research.tsx:351`), `NativeSelect` | 35, 43 | [Selects](./selects.md) |
| `StatusPill` | 173 | [Label chips](./label-chips.md) |
| `Panel` | 188 | [Cards](./cards.md) |
| `ErrorNote`, `SetupProgress` | 210, 225 | Kept: they already render `Notice` and `StepIndicator` |
| `Disclosure` | 459 | [Section headers](./section-headers.md) (a native `<details>` fold) |

### Account Usage `components/action-classes.ts` (3 importers) and `components/glyphs.tsx` (3)

| Export | Owner |
| --- | --- |
| `ROW_ACTION_CLASS`, `ROW_PRIMARY_ACTION_CLASS`, `ROW_QUIET_ACTION_CLASS`: 20 px row buttons built from classes | [Buttons](./buttons.md) |
| `RestingGlyph`, `CreditGlyph`, `RefreshGlyph`, `DisclosureGlyph` | [Icons](./icons.md) |

### Plugin stylesheets that style every control

Some plugins style native elements inside their root instead of exporting components: `:where(.sentry-panel) button` (`sentry/src/ui/style.css:88`), `:where(.sd-page, .sd-modal-backdrop) button` (`skill-discovery/app.css:53`), `.wt-app button` (`storage-retention/src/worktrees/style.css:13`), `.wd-sources button` (`workdesk/app.css:584`). The fields among them are [Text fields](./text-fields.md) variant D; the focus rules are [Focus rings](./focus-rings.md); the button rules are [Buttons](./buttons.md). Delete each rule once the controls under it are shared components.

## Where this family stops

| Case | Owner |
| --- | --- |
| Any kit export with an owner in [The kits](#the-kits) | That family. Its rules count the markup; this page counts nothing for it. |
| A local component named like a shared one outside a kit (a one-off `Pill` in a feature file) | The family for what it draws. [Label chips](./label-chips.md) says so for `Pill`, `Chip`, `Badge` and `StatusChip`. |
| Plugin colour tokens in CSS | [Plugin CSS tokens](./plugin-css-tokens.md) |
| A one-second clock (`standalone-plugins/project-actions/app.tsx:26`, State Machines `instance/InstanceScreen.tsx:114`, `standalone-plugins/glance/components/loop.tsx:122`, `plugins/connect/app.tsx:590`, `plugins/account-pool/app.tsx:1549`, `plugins/workflows/src/app.tsx:209`) | Leave alone: `useMinuteNow` ticks every 30 s. |
| A timer that refreshes data (`setInterval(() => void refresh(), 60_000)`, `plugins/provider-usage/settings.tsx:499`) | Leave alone: it polls, it is not a clock. |
| The app's own clock copies (`apps/app/src/components/settings/UpdatesSettingsSection.tsx:2011`) and visibility flags | The `minute-clock` and `document-visibility` candidates in [Modules](../modules.md). If the lead accepts `minute-clock` as a family, variant B moves there. |

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `plugins/*` (bundled) | `import { useMinuteNow } from "@/components/ui/hooks/use-minute-now";` Forkable plugins get it from the registry item `r/use-minute-now.json`. `plugins/account-usage` has `@omnyo/shared-ui` in its `package.json` and imports `@omnyo/shared-ui/…` everywhere (`components/action-classes.ts:1`); use the standalone form there. |
| `standalone-plugins/*` | `import { useMinuteNow } from "@omnyo/shared-ui/hooks/use-minute-now";` through the `workspace:*` dependency, as `glance/components/chat-card.ts` does. |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/use-minute-now.json`, then the `@/components/ui/…` import. |

These match the [Migration README](./README.md#imports) and the [Design system README](../README.md#scope).

### A. Local kit module

1. Pick one export from [The kits](#the-kits) and follow its owner's recipe at every call site.
2. Delete the export. Keep its name only when the owner says so (`ErrorAlert`).
3. When only plugin logic is left (formatters such as `formatRelative`, `problemFor`, `itemIsDraft`, `laneClass`, `derivePrefix`, `statusLabels`), rename the file for what it holds (`format.ts`, `model.ts`) so nobody adds UI to it again, and fix the imports.

### B. Local clock

`useMinuteNow()` ([Modules](../modules.md)) returns `Date.now()` from one shared timer that ticks every 30 s, stops while the window is hidden and ticks at once when it comes back. It takes no arguments.

```tsx
// before (state-machines/src/ui/screens/MachineList.tsx:38)
import { useNow } from "../primitives.js";
const now = useNow(true, 30_000);

// after
import { useMinuteNow } from "@omnyo/shared-ui/hooks/use-minute-now";
const now = useMinuteNow();
```

| Site | Before | After | Notes |
| --- | --- | --- | --- |
| State Machines, 8 files | `useNow(…, 30_000)` | `useMinuteNow()` | `TransitionInspector.tsx:242` passes `lastAt !== null` as `active`; the shared timer runs anyway and costs one interval for the whole page. |
| `state-machines/src/ui/screens/Versions.tsx:46` | `useNow(true, 60_000)` | `useMinuteNow()` | Ticks twice as often; the labels are "N min ago". |
| `plugins/account-usage/components/usage-panel.tsx:64` | `useNow(30_000)` | `useMinuteNow()` | Delete the local `useNow` at line 15. |
| `plugins/push-notifications/chat-notices.tsx:173` | `useClock(shown.length > 0)` | `useMinuteNow()` | `CLOCK_MS` is 30 000 (line 83). Delete `useClock` (line 787) and `CLOCK_MS`. |
| Tasks, 4 files (`shell/navigation-panel.tsx:105`, `views/activity/task-activity.tsx:689`, `views/work/view.tsx:73`, `views/work/deploy-source-dialog.tsx:84`) | `useNowTick()` | `useMinuteNow()` | `useNowTick` (`views/activity/time.ts:74`) skips a tick while a `contentEditable` element has focus; `useMinuteNow` does not. Before moving `task-activity.tsx`, which renders under the task detail's `contentEditable` title (`EditableTitle`, `views/detail/index.tsx:82`), type in that title across a 30 s tick and check the caret stays put. If it jumps, leave that site and see [Open questions](#open-questions). Delete `useNowTick` and `NOW_TICK_INTERVAL_MS` when no caller is left. |
| `standalone-plugins/chat-topics/components/row-rail.tsx:46` | `useMinute()` | `useMinuteNow()` | A 60 s copy of the shared store (lines 11–43: `listeners`, `subscribe`, `useMinute`). Delete them. |
| `standalone-plugins/chat-topics/components/feed.tsx:1929` | `useState(() => Date.now())` at line 1904 plus a 60 s `setInterval` effect at 1928–1932 | `const now = useMinuteNow();` at line 1904 | Delete the effect. |
| `plugins/scheduled-send/app.tsx:260` | `useState` at line 250, `setNow(openedAt)` on open and a 30 s `setInterval` while open | `const now = useMinuteNow();` | Delete `setNow(openedAt)` and the interval; keep `readScheduleSelection(Date.now())` in the open effect. The preset labels can be up to 30 s old when the dialog opens. |
| `plugins/provider-usage/app.tsx:567` (by hand) | `const [, refreshCountdowns] = useState(0)` plus a 60 s `setInterval` that bumps it | `useMinuteNow();` (called for the re-render; the countdowns read `Date.now()` at line 227) | Delete the state and the effect. The countdowns move every 30 s instead of 60 s. |

Keep State Machines' `useNow` for the one-second clock in `instance/InstanceScreen.tsx:114`, and move it out of `primitives.tsx` with the other plugin logic (step A.3).

### C. Local field wrapper

Wait for `Field` in [Build first](#build-first). Then:

```tsx
// before (state-machines/src/ui/screens/NewMachine.tsx:890)
<Field label="Title" htmlFor={nameId} error={name.length > 0 ? nameError : null}>
  <input id={nameId} className="stm-input" … />
</Field>

// after
import { Field, fieldMessageId } from "@omnyo/shared-ui/field";
import { Input } from "@omnyo/shared-ui/input";

const nameMessage = name.length > 0 ? nameError : null;
<Field label="Title" htmlFor={nameId} error={nameMessage}>
  <Input
    id={nameId}
    aria-invalid={nameMessage ? true : undefined}
    aria-describedby={nameMessage ? fieldMessageId(nameId) : undefined}
    …
  />
</Field>
```

| Local prop | `Field` prop |
| --- | --- |
| `label` | `label` |
| `htmlFor` (State Machines; optional) | `htmlFor` (required). Tasks passes none: add a `useId()` per field and put it on the control as `id`. |
| `hint` | `hint` |
| `error` (State Machines) | `error` |
| `.stm-field`, `.stm-field--error` classes | Gone. Delete the rules from the State Machines stylesheet once no `Field` uses them. |

The control inside is the [Text fields](./text-fields.md), [Selects](./selects.md) or other family's job; move it in the same edit if that family's recipe is ready, or keep it.

### When the target lacks something

`useMinuteNow` has one interval. A site that needs a minute label but must stop ticking while closed still takes it: the shared timer stops on its own when nothing subscribes. A site that needs seconds is a countdown and stays local. A `Field` that needs a layout the spec lacks (label beside the control, a counter) gets it added to `field.tsx` first, with its catalog page.

## Leave alone

| What | Why |
| --- | --- |
| Thin wrappers that already render a shared component and add only plugin meaning: State Machines `EmptyState`, `Skeleton`, `ErrorAlert`; Automations `ErrorNote`, `SetupProgress`; Tasks `EmptyState` | The shared component draws everything; the wrapper maps plugin data onto its props. The owning families keep them too. |
| `standalone-plugins/inline-ui/*` directive renderers | They draw agent-written content blocks with their own CSS under `data-omnyo-inline-ui`. Content, not controls ([migration README](README.md#when-a-package-cannot-import-shared-ui-yet)). |
| `packages/plugin-registry/flavors/components/ui/*` | SDK bridges that give plugins the host's icon, context menu, presentation context, question form host and voice input. |
| `packages/plugin-sdk/src/testing/app.tsx` | Test doubles of the host. |
| `experimental_ResponsiveDrawerShell`, `experimental_Icon` | They wrap shared parts with plugin context (`apps/app/src/components/plugin/PluginResponsiveDrawerShell.tsx`). |
| `apps/app/src/components/ui/question-form.tsx` | Wraps the shared question form with the app's markdown renderer. |
| `plugins/theme-preview/` specimens | They draw the palette being edited. |
| Relative time formatters (`formatRelative`, `TimeAgo`, `Age`) | No shared formatter exists; see [Open questions](#open-questions). |

## Check your work

1. Search: `rg -n "useNow\(|useClock\(|useNowTick\(|useMinute\(|setNow\(Date\.now\(\)\), *(30|60)_000" plugins standalone-plugins` shows only the one-second clocks. `rg -n "^export function Field\(" plugins standalone-plugins` returns nothing.
2. Tests, through the build queue:

   ```sh
   node scripts/build-queue.mjs --label plugin-local-primitives -- pnpm --filter omnyo-plugin-state-machines test
   node scripts/build-queue.mjs --label plugin-local-primitives -- pnpm --filter omnyo-plugin-tasks test
   node scripts/build-queue.mjs --label plugin-local-primitives -- pnpm --filter omnyo-plugin-omnyo--account-usage test
   node scripts/build-queue.mjs --label plugin-local-primitives -- pnpm --filter omnyo-plugin-push-notifications test
   node scripts/build-queue.mjs --label plugin-local-primitives -- pnpm --filter omnyo-plugin-chat-topics test
   node scripts/build-queue.mjs --label plugin-local-primitives -- pnpm --filter omnyo-plugin-scheduled-send test
   node scripts/build-queue.mjs --label plugin-local-primitives -- pnpm --filter omnyo-plugin-omnyo--provider-usage test
   ```

   Tests that advance fake timers by a local interval (1 s, 60 s) need `vi.advanceTimersByTime(30_000)` with `useMinuteNow`. For forkable plugins also run `pnpm check:plugin-forks` through the queue: the `omnyo/forkable-plugin-imports` lint rule needs a registry item for every `@/components/ui/…` import.
3. Catalog: [`field.stories.tsx`](#build-first) once it exists, in light and dark; check the label, hint and error states.
4. Open the forms you moved (State Machines New machine and Start instance; Tasks New project and Preset) with a mouse, a coarse pointer and forced colours. Tab to each field: a screen reader now reads the label, and the hint or error after it.
5. Leave a State Machines list open past a minute: "N min ago" labels move on the 30 s tick and stop while the window is hidden.
6. Regenerate the inventory.

## Build first

Variant C waits on a shared `Field`. Variant B does not: `useMinuteNow` exists.

**Module** `packages/shared-ui/src/components/ui/field.tsx`, exported from `packages/shared-ui/package.json` as `./field`, with a registry item (`packages/plugin-registry/registry.json`, then `pnpm --filter @omnyo/plugin-registry generate` writes `r/field.json`).

Not the stock `form` module: it needs `react-hook-form`, nothing imports it, and [Modules](../modules.md) sends its uses to [Text field](../components/text-field.md).

**Exports** `Field`, `fieldMessageId(htmlFor: string): string` (returns `` `${htmlFor}-message` ``), type `FieldProps`.

| Prop | Type | Default | Does |
| --- | --- | --- | --- |
| `label` | `ReactNode` | required | Rendered in `Label` with `htmlFor`. |
| `htmlFor` | `string` | required | The control's `id`. |
| `hint` | `ReactNode` | none | Help under the control. |
| `error` | `ReactNode \| null` | none | Replaces the hint while set. |
| `className` | `string` | none | On the wrapper. |
| `children` | `ReactNode` | required | The control. `Field` does not clone it; the caller sets `id`, `aria-describedby={fieldMessageId(id)}` when there is a hint or error, and `aria-invalid` when there is an error, as [Text field](../components/text-field.md) asks. |

**Anatomy and look**

| Part | Element | Classes |
| --- | --- | --- |
| Wrapper | `div`, `data-slot="field"`, `data-invalid` while `error` is set | `flex min-w-0 flex-col gap-1.5` |
| Label | `Label` | `text-xs font-medium text-muted-foreground`, the look both local wrappers and most raw labels use. If [Text fields](./text-fields.md#open-questions) settles a different label look, `Field` takes it. |
| Hint | `p`, `id={fieldMessageId(htmlFor)}` | `m-0 text-xs text-muted-foreground` |
| Error | `p`, same `id`, `role="alert"` | `m-0 text-xs text-destructive-text` |

Tokens: `--muted-foreground`, `--destructive-text`, `--text-xs`. No size changes by pointer: the control brings its own coarse-pointer height. In forced colours the text takes `CanvasText`; the error keeps `role="alert"`.

**Catalog** `apps/app/src/components/ui/field.stories.tsx` with label only, hint, error, a disabled `Input`, and a `Select` inside; a `component("Forms", "field", "Field", …)` entry in `apps/app/.ladle/catalog/manifest.ts`; a page `docs/design-system/components/field.md` and a row in [the index](../README.md#index); a test beside the story that the label names the control and that the error replaces the hint under the same id.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "local-clock",
      "pattern": "=\\s*useNow\\((?:[^()]*,\\s*)?(?:30_000|60_000)\\)|=\\s*use(?:Clock|NowTick|Minute)\\(|setInterval\\(\\(\\) => setNow\\(Date\\.now\\(\\)\\),\\s*(?:30_000|60_000)\\)",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["ts", "tsx"],
      "note": "Variant B: a 30 s or 60 s clock, from a local hook (useNow, useClock, useNowTick, useMinute) or an inline setInterval. Becomes useMinuteNow()."
    },
    {
      "id": "local-field-wrapper",
      "pattern": "^export function Field\\(",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["tsx"],
      "note": "Variant C: a plugin's own label, hint and error wrapper. Waits on the shared Field (Build first)."
    }
  ],
  "sites": [
    {
      "file": "plugins/provider-usage/app.tsx",
      "symbol": "refreshCountdowns",
      "note": "Variant B: a 60 s re-render counter (useState plus setInterval at lines 567-575) for the reset countdowns. Becomes a bare useMinuteNow() call."
    }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**22 matching lines in 20 files** (plugins 8 · standalone plugins 14), plus 1 listed by hand.

### `local-clock` — 20 lines in 18 files

Variant B: a 30 s or 60 s clock, from a local hook (useNow, useClock, useNowTick, useMinute) or an inline setInterval. Becomes useMinuteNow().

| File | Lines |
| --- | --- |
| [plugins/account-usage/components/usage-panel.tsx](../../../plugins/account-usage/components/usage-panel.tsx) | 64 |
| [plugins/push-notifications/chat-notices.tsx](../../../plugins/push-notifications/chat-notices.tsx) | 173 |
| [plugins/scheduled-send/app.tsx](../../../plugins/scheduled-send/app.tsx) | 260 |
| [plugins/tasks/shell/navigation-panel.tsx](../../../plugins/tasks/shell/navigation-panel.tsx) | 105 |
| [plugins/tasks/views/activity/task-activity.tsx](../../../plugins/tasks/views/activity/task-activity.tsx) | 689 |
| [plugins/tasks/views/work/deploy-source-dialog.tsx](../../../plugins/tasks/views/work/deploy-source-dialog.tsx) | 84 |
| [plugins/tasks/views/work/view.tsx](../../../plugins/tasks/views/work/view.tsx) | 91 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 1943 |
| [standalone-plugins/chat-topics/components/row-rail.tsx](../../../standalone-plugins/chat-topics/components/row-rail.tsx) | 46 |
| [standalone-plugins/chat-topics/components/row-rail.tsx](../../../standalone-plugins/chat-topics/components/row-rail.tsx) | 46 |
| [standalone-plugins/chat-topics/components/row-rail.tsx](../../../standalone-plugins/chat-topics/components/row-rail.tsx) | 46 |
| [standalone-plugins/state-machines/src/ui/attention/AttentionCard.tsx](../../../standalone-plugins/state-machines/src/ui/attention/AttentionCard.tsx) | 33 |
| [standalone-plugins/state-machines/src/ui/attention/RunDecision.tsx](../../../standalone-plugins/state-machines/src/ui/attention/RunDecision.tsx) | 19 |
| [standalone-plugins/state-machines/src/ui/attention/TriageDeck.tsx](../../../standalone-plugins/state-machines/src/ui/attention/TriageDeck.tsx) | 86 |
| [standalone-plugins/state-machines/src/ui/inspector/TransitionInspector.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/TransitionInspector.tsx) | 242 |
| [standalone-plugins/state-machines/src/ui/instance/LiveInspector.tsx](../../../standalone-plugins/state-machines/src/ui/instance/LiveInspector.tsx) | 346 |
| [standalone-plugins/state-machines/src/ui/screens/MachineList.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachineList.tsx) | 38 |
| [standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx) | 55 |
| [standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx](../../../standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx) | 242 |
| [standalone-plugins/state-machines/src/ui/screens/Versions.tsx](../../../standalone-plugins/state-machines/src/ui/screens/Versions.tsx) | 46 |

### `local-field-wrapper` — 2 lines in 2 files

Variant C: a plugin's own label, hint and error wrapper. Waits on the shared Field (Build first).

| File | Lines |
| --- | --- |
| [plugins/tasks/views/manage/shared.tsx](../../../plugins/tasks/views/manage/shared.tsx) | 111 |
| [standalone-plugins/state-machines/src/ui/primitives.tsx](../../../standalone-plugins/state-machines/src/ui/primitives.tsx) | 213 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [plugins/provider-usage/app.tsx](../../../plugins/provider-usage/app.tsx) | `refreshCountdowns` | Variant B: a 60 s re-render counter (useState plus setInterval at lines 567-575) for the reset countdowns. Becomes a bare useMinuteNow() call. |

<!-- inventory:end -->

## Open questions

- **Relative time has no shared formatter.** State Machines (`formatRelative`, `TimeAgo`, `primitives.tsx` 307–336), Workspace GitHub (`Age`, `compactAge`) and about 20 other files format "5m ago" their own way, and the app's `apps/app/src/lib/relative-time.ts` is not importable from plugins. It could move to shared-ui through [App parts to share](./app-parts-to-share.md). **Until decided:** leave the plugin formatters as they are; they stay in Leave alone.
- **Tasks' `useNowTick` pause.** It skips a tick while a `contentEditable` element has focus (`views/activity/time.ts:80`), with no comment saying why, and `useMinuteNow` has no such pause. **Until decided:** move the other three Tasks callers; move `task-activity.tsx` only if the caret check in the recipe passes, otherwise keep `useNowTick` for that file alone.
