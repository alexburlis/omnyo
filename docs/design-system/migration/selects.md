# Selects

Native `<select>` elements, the local wrappers around them, and shared `SelectTrigger`s resized with `className` move onto the shared select. Target: [Select](../components/select.md).

A native select draws the browser's menu, ignores the theme in its list, has no phone sheet and takes each plugin's own border, height and chevron. `Select` gives the 28 px trigger (24 px with `size="sm"`; both sizes are 36 px on touch, and the default grows to 40 px on a phone), the floating list on the raised material, the bottom sheet on a phone, typeahead and the focus ring.

## Spot it

| Variant | What it looks like | Where |
| --- | --- | --- |
| A. Tailwind classes | A raw `select` with inline classes or a local class string (`field`, `control`, `fields`, `selectClass`) | `apps/app/src/components/project/ProjectRepositories.tsx:95` (`block min-h-9 w-full rounded-md border bg-background px-2`), `CapabilityInventory.tsx:245`, `DiffReview.tsx:760`, `plugins/tasks/views/work/publication.tsx` (9), `plugins/automations/src/recipe-chooser.tsx` (5), `bot-access-review.tsx` (5, `block min-h-11 w-full rounded-md border border-input bg-background`) |
| B. Styled from a container | No class; a Tailwind container sets `[&_select]:…` or plugin CSS sets `select` under a page class | `plugins/automations/src/bot-schedule-panel.tsx` (5, container at `:334`), `plugins/team-chat/app/BotPanel.tsx` (5, `:34`), Sentry `view.tsx` (5), `route-editor.tsx`, `project-setup.tsx` (`:where(.sentry-panel) :is(input, select, textarea)`, `style.css:126`), Skill Discovery (`.sd-page select`, `app.css:711`), Canvas `node-inspector.tsx` (5, `.cnv-field :where(input, textarea, select)`, `editor.css:100`), Stats (`.stats-page select`, `app.css:34`), Storage Retention worktrees (`.wt-select select`, `style.css:121`) |
| C. Plugin input class | `className="stm-input"` and its modifiers (`select.stm-input`, `forms.css:95`) | State Machines: `NewMachine.tsx` (15), `GuardBuilder.tsx` (4), `StartInstanceDialog.tsx` (3), `ContextEditor.tsx`, `StateInspector.tsx`, `Versions.tsx`, `inspector/fields.tsx` |
| D. Local wrapper | A component that wraps a raw select with a chevron | `NativeSelect` in `plugins/automations/workflow-setup.tsx:43` (used in `workflow-setup.tsx`, `workflow-panel.tsx:138`, `src/profile-intake.tsx`), `Select` in `standalone-plugins/workdesk/views.tsx:286` (`.wd-select`, a `quiet` look), `SelectShell` in `standalone-plugins/chime/app.tsx:173` (`.chime-select`) |
| E. Resized shared trigger | `<SelectTrigger className="h-7 … text-xs">` or `h-8`, or a trigger with its border and shadow removed | `apps/app/src/components/sharing/SharePopover.tsx:613`, `ContinueInOwnChatBar.tsx:335`, `plugins/tasks/views/manage/manage-panel.tsx:177`, `plugins/storage-retention/app.tsx:2259`, `standalone-plugins/workspace-github/app.tsx:1035`, `plugins/docs/app.tsx:2350` (`border-transparent px-2 shadow-none`), `plugins/theme-preview/theme-picker.tsx:235` (`disabled:opacity-100`), `standalone-plugins/canvas/components/item-share.tsx:167` (`ItemPermissionSelect`, height passed in through a `className` prop) |
| F. A `<details>` list used as a single-choice picker | A `summary` that names the current value opens a list of buttons, one of them `aria-pressed`; picking one sets the value | `plugins/storage-retention/src/worktrees/app.tsx:1975` ("Compare with {base}", the base branch for the diff; `.wt-base-list` in `src/worktrees/style.css:573`) |

Variant C, from `standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx`:

```tsx
<Field label="Project" htmlFor={projectFieldId}>
  <select
    id={projectFieldId}
    className="stm-input"
    value={projectId ?? ""}
    onChange={(event) => {
      setProjectId(event.target.value.length > 0 ? event.target.value : null);
      setEnvironmentId(null);
    }}
  >
    <option value="">{projects === null ? "Loading projects…" : "Choose a project"}</option>
    {(projects ?? []).map((project) => (
      <option key={project.id} value={project.id}>{project.name}</option>
    ))}
  </select>
</Field>
```

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@omnyo/shared-ui/select";` |
| `plugins/*` | The same names from `@/components/ui/select` |
| `standalone-plugins/*` in this repository | The same names from `@omnyo/shared-ui/select`. Every standalone plugin with a raw select already depends on `@omnyo/shared-ui`. |
| A plugin built outside this repository | Install [`select.json`](../../../packages/plugin-registry/r/select.json) (pulls in `@radix-ui/react-select` and the overlay, menu and focus modules it lists), then `@/components/ui/select`. |

### Prop mapping

| Native | `Select` |
| --- | --- |
| `value={x}` on `select` | `value={x}` on `Select` |
| `onChange={(e) => set(e.target.value)}` | `onValueChange={set}` on `Select`. It gets the string; it is not called when the same item is picked again. |
| `onChange={(e) => set(Number(e.target.value))}` | `onValueChange={(next) => set(Number(next))}`; item values are strings (`value={String(n)}`). |
| `name`, `defaultValue`, `required`, `form` in a `<form>` | On `Select`. Radix renders a hidden native select with the same `name`, so `FormData` reads the same value (`bot-schedule-panel.tsx:631`, `route-editor.tsx:146`, `DiffReview.tsx:760`). |
| `disabled` | On `Select` |
| `id` with a `label htmlFor` or `Field htmlFor` | `id` on `SelectTrigger`, `Label htmlFor` |
| A wrapping `<label>` with text | Keep it or use `Label htmlFor`. The trigger is a `button`, so the label names it, and a click on the label focuses it. That click opens the list only until the first mouse press on the trigger: Radix Select 2.3.3 opens from a click only when the last pointer on the trigger was not a mouse. |
| `aria-label` on `select` | `aria-label` on `SelectTrigger` |
| `<option value={v}>Text</option>` | `<SelectItem value={v}>Text</SelectItem>` in `SelectContent` |
| `<option value="">Choose a project</option>` used as a prompt | Delete it. `<SelectValue placeholder="Choose a project" />` shows while the value is `""`. |
| `<option value="">None</option>` (or "Any", "No folder") that a person can pick | A non-empty sentinel: `<SelectItem value="none">None</SelectItem>`, mapped back in `onValueChange` (`next === "none" ? "" : next`). There are 81 `<option value="">` in 42 files; decide which kind each is. |
| `<option disabled>` | `<SelectItem disabled>` |
| `<optgroup label="…">` | `<SelectGroup>` with `<SelectLabel>` (Chime's sound list, `app.tsx:454`) |
| Classes for border, height, padding, chevron, `appearance-none` | Delete. Width stays on `SelectTrigger` (`w-44`, `w-full`, `flex-1`). `SelectTrigger` is `w-full` by default (`select.tsx:252`), so a select that sat inline (a filter row, beside a heading, inside an inline `label`) needs `className="w-auto"`, plus `min-w-*` for any old minimum width (`.wd-filters .wd-select select { min-width: 168px }` becomes `w-auto min-w-42`), as `plugins/tasks/views/work/detail.tsx:348` does with `w-auto min-w-0 max-w-full`. |
| A select sized by plugin CSS (`padding`, `min-height`, `font-size`) | Delete the rule. Use `size="sm"` when the old select was 26 px or less with a mouse (11 to 12 px text with 4 to 5 px vertical padding, such as Workdesk's `.wd-controls .wd-select select`, `workdesk/app.css:629`); otherwise the default size. |
| A smaller trigger (`h-6`, `h-7` with `text-xs`) | `size="sm"` (24 px) |
| `h-8`, `h-9`, `min-h-9`, `min-h-11` | Delete; `size="default"` (28 px, 36 px on touch, 40 px on a phone) |
| `multiple` | Not supported; none in the code today |

### A, B, C: a raw select

```tsx
// After: NewMachine.tsx
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@omnyo/shared-ui/select";

<Field label="Project" htmlFor={projectFieldId}>
  <Select
    value={projectId ?? ""}
    onValueChange={(next) => {
      setProjectId(next);
      setEnvironmentId(null);
    }}
  >
    <SelectTrigger id={projectFieldId}>
      <SelectValue placeholder={projects === null ? "Loading projects…" : "Choose a project"} />
    </SelectTrigger>
    <SelectContent>
      {(projects ?? []).map((project) => (
        <SelectItem key={project.id} value={project.id}>{project.name}</SelectItem>
      ))}
    </SelectContent>
  </Select>
</Field>
```

Delete the CSS that styled the old select in the same commit, with its last user: `select.stm-input` (`forms.css:95`), `.sd-page select` and `.sd-modal-backdrop select` (`app.css:711`), `.sd-marketplace select` (`:1355`), `.wd-select`, `.wd-select svg`, `.wd-select select` and `.wd-select-quiet select` (`workdesk/app.css:131` to `:166`, `:629`, `:844`), `.wd-select-quiet select` inside the hover rule at `:71`, and `.wd-page select:focus-visible` (`:868`), `.chime-select select` (`chime/app.css:21`), `.wt-select select` (`worktrees/style.css:121`, `:133`, `:668`), `.stats-* select` (`stats/app.css:34`, `:295`, `:663`, `:1060` to `:1124`), `.ct-task-overview-title select` (`chat-topics/task-manager.css:71`), `.cnv-project-chat-recipient select` (`canvas/project.css:234`, `:1005`). Narrow shared rules that list `select` beside other elements (`sentry/src/ui/style.css:126`, `canvas/editor.css:100`) once no select is left under them.

Plugin CSS sits outside cascade layers and beats the trigger's own classes. These rules reach the trigger because it is a `button`. Narrow each in the same commit with `:not([role="combobox"])`:

- Sentry styles every panel button (`style.css:88`, `:101`, `:104`: padding, a 34 px minimum height, a border and a fill). Exclude the trigger, for example `button:where(:not(.sentry-model *, [role="combobox"]))`.
- Focus rings on every button: Workdesk `.wd-page button:focus-visible` (`workdesk/app.css:866`), Stats `.stats-page button:focus-visible` (`stats/app.css:16`, 3 px out), Canvas `.cnv-workbench :where(button, …):focus-visible` (`canvas/editor.css:127`). They draw a second outline 2 to 3 px outside the trigger's own.
- Chat Topics `.ct-task-overview-title button` (`chat-topics/task-manager.css:79`) sizes every button in the task title to 28 × 28 px; the Machine select (`components/task-overview.tsx:204`) sits in that title.
- Tailwind containers that size descendant buttons (`[&_button]:h-auto [&_button]:min-h-7`, `min-h-11` on touch, and `[&_select]:…`): `plugins/automations/bot-editor.tsx:57`, `src/bot-schedule-panel.tsx:334`, `src/recipe-chooser.tsx:1073`, `src/profile-intake.tsx:564`, `plugins/team-chat/app/BotPanel.tsx:34`, `plugins/tasks/views/work/publication.tsx:538` and `:1007`. They are more specific than the trigger's classes. Narrow them (`[&_button:not([role=combobox])]`) and drop the `[&_select]` parts when the last raw select goes.

### D: a local wrapper

Replace each use, then delete the wrapper and its CSS:

| Wrapper | Uses | Notes |
| --- | --- | --- |
| `NativeSelect` (`plugins/automations/workflow-setup.tsx:43`, with `nativeSelectControl`) | `workflow-setup.tsx:542`, `:553`, `workflow-panel.tsx:138`, `src/profile-intake.tsx:612`, `:626`, `:653`, `:794` | Its props (`value`, `required`, `disabled`, `onChange(value)`) map onto `Select` one to one; its `option` children become `SelectItem`s |
| `Select` (`standalone-plugins/workdesk/views.tsx:286`, `.wd-select`) | `views.tsx:768`, `:1136`, `:1164` | Its `label` becomes `aria-label` on `SelectTrigger`. The `quiet` use (Action status, `:1164`) has no shared look; see below. Rename or delete the local function so it stops shadowing the shared name. |
| `SelectShell` (`standalone-plugins/chime/app.tsx:173`, `.chime-select` and `SelectChevron`) | The three raw selects in Chime's settings | Delete `SelectShell` and `SelectChevron`; the trigger draws its own chevron |

### E: a resized shared trigger

```tsx
// Before: apps/app/src/components/sharing/SharePopover.tsx
<SelectTrigger aria-label={`Permission for ${display.name}`} className="h-7 w-27 text-xs">

// After
<SelectTrigger size="sm" aria-label={`Permission for ${display.name}`} className="w-27">
```

Use `size="sm"` for `h-6` and `h-7`; drop `h-8` to the default size. Keep width and placement classes. Drop text colour classes such as `text-muted-foreground` (`plugins/tasks/views/manage/manage-panel.tsx:703`): the trigger draws its placeholder in `--muted-foreground`, so a muted value reads as no value. A trigger that sets both `size="sm"` and `h-7` (`plugins/tasks/views/work/detail.tsx:346`) keeps only `size="sm"`. This family owns these sites; [Control heights](control-heights.md) leaves resized triggers to it.

### F: a `<details>` list → `Select`

The list chooses one value, so it is a select, not a disclosure. The `summary` text becomes a visible label and `SelectValue` shows the current choice.

```tsx
// Before: plugins/storage-retention/src/worktrees/app.tsx
<details>
  <summary>Compare with {refLabel(selection.base)}</summary>
  <div className="wt-base-list">
    {bases.map((base) => (
      <button
        key={base}
        aria-pressed={selection.base === base}
        onClick={() => setSelection({ ...selection, base })}
      >
        {refLabel(base)}
      </button>
    ))}
  </div>
</details>

// After
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

<span className="flex items-center gap-2">
  <span id={compareLabelId}>Compare with</span>
  <Select value={selection.base} onValueChange={(base) => setSelection({ ...selection, base })}>
    <SelectTrigger size="sm" aria-labelledby={compareLabelId} className="w-auto">
      <SelectValue />
    </SelectTrigger>
    <SelectContent>
      {bases.map((base) => (
        <SelectItem key={base} value={base}>{refLabel(base)}</SelectItem>
      ))}
    </SelectContent>
  </Select>
</span>
```

`bases` is the de-duplicated list the code builds inline today (the current base, then each local branch as `refs/heads/…`), and `compareLabelId` comes from `useId()`. The trigger's phone sheet takes its title from `aria-labelledby`. Delete `.wt-base-list` and `.wt-base-list button` (`style.css:573`, `:579`) and the `.wt-base-list button[aria-pressed="true"]` half of the rule shared with `.wt-files` (`:597`); `.wt-files` stays.

### When `Select` lacks what a site needs

| Need | Do |
| --- | --- |
| A borderless, quiet trigger (`plugins/docs/app.tsx:2350`, Workdesk's `quiet` select) | No such variant. Leave these two until it is decided (Open questions); then add it to `Select` first, in its own commit with its catalog page, and migrate them. |
| 12 px text in the trigger | No. `size="sm"` keeps 13 px. |
| A trigger that stays at full strength while disabled (`theme-picker.tsx:235`, `disabled:opacity-100`) | No. Show "Loading…" as the value and let it dim. |
| Several values (`multiple`) | Not supported. Use checkboxes in a list or a command list. |
| A long list to search | [Command list](../components/command.md) in a popover, not `Select` |

## Leave alone

| Site | Why |
| --- | --- |
| `standalone-plugins/stats/components/stats-skeleton.tsx` | Disabled placeholder selects in a loading skeleton. [Empty and loading states](empty-loading-states.md) replaces them with `Skeleton`. |
| `packages/plugin-sdk/src/testing/app.tsx`, `standalone-plugins/inline-ui/tests/demo.tsx` | Test harnesses |
| `SelectTrigger`s that set only width (`w-full`, `w-44`) | Allowed |
| `DropdownMenuRadioGroup` menus, `SegmentedControl`, `ModelReasoningPicker` | Other pickers with their own pages |
| `datalist` suggestions (`standalone-plugins/state-machines/src/ui/inspector/GuardBuilder.tsx:189`, `standalone-plugins/canvas/components/node-inspector.tsx:546`) | They suggest text for an input, not a choice; [Text fields](text-fields.md) keeps the input |
| A focus ring that a plugin draws on `select:focus-visible` | [Focus rings](focus-rings.md) counts it; it goes with the select here |

## Check your work

- Run the tests of the files you touched, through the build queue. Examples:
  - `node scripts/build-queue.mjs --label selects -- pnpm --filter @omnyo/app exec vitest run src/components/ui/select.test.tsx src/components/git-diff/diff-review-drafts.test.tsx`
  - `node scripts/build-queue.mjs --label selects -- pnpm --filter omnyo-plugin-state-machines exec vitest run tests/ui/panel.test.tsx tests/ui/sentry-auto-solve-ui.test.tsx tests/fsm-ui-regression.test.tsx`
  - `node scripts/build-queue.mjs --label selects -- pnpm --filter omnyo-plugin-automations exec vitest run --config vitest.config.ts src/bot-access.test.tsx src/profile-intake.test.tsx src/workflow-setup.test.tsx`
  - `node scripts/build-queue.mjs --label selects -- pnpm --filter omnyo-plugin-tasks exec vitest run --config vitest.config.ts views/work/detail.test.tsx views/manage/manage.test.tsx`
  - `node scripts/build-queue.mjs --label selects -- pnpm --filter omnyo-plugin-workdesk test` (Node's test runner through `tsx --test`, not Vitest). `tests/ui.test.ts` changes the Workdesk selects with `fireEvent.change` at `:64`, `:79`, `:104`, `:155` and `:205`: open the trigger and click the option instead. Add the `Element.prototype.scrollIntoView` stub to `tests/dom-setup.ts`, which builds its own JSDOM without one.
  - Then the package's `typecheck` through the queue.
- Tests that call `user.selectOptions(...)` or `fireEvent.change(select, …)` on a native select must open the trigger and click the option, as `plugins/tasks/views/work/detail.test.tsx:293` does: `getByRole("combobox", { name })`, `fireEvent.click`, then `findByRole("option", { name })`. Assert the shown text with `textContent`, not `.value`. A plugin whose test setup lacks an `Element.prototype.scrollIntoView` stub needs one (`plugins/tasks/vitest.setup.ts:44`, `apps/app/src/test/setup.ts:48`).
- Compare with the catalog: Components → Select (`components--select--overview`).
- Look at each moved select: the placeholder, a long value cut to one line, the list on the raised material in light and dark, arrows and typeahead, Esc back to the trigger, a coarse pointer (36 px trigger), a phone width under 768 px (bottom sheet, 44 px rows, named after the label), forced colours (`Highlight` rows). In a plugin, check that no plugin rule pads, borders or re-rings the trigger.

## Inventory

Every raw select starts with `<select` on its line. Uses of the local wrappers and single-line resized triggers have rules too. A resized trigger whose `className` sits on a later line carries nothing that other triggers lack, so those are listed by hand. So is the `<details>` picker (variant F), with the line of its `summary` and of its option `button`.

```inventory
{
  "rules": [
    {"id": "chime-chevron", "tag": "svg", "pattern": "chime-select-chevron", "paths": ["standalone-plugins/chime/app.tsx"], "note": "Remove SelectChevron with SelectShell when the native select moves. The shared trigger supplies the chevron."},
    {
      "id": "raw-select",
      "pattern": "<select\\b",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "packages/plugin-sdk/src/testing/",
        "standalone-plugins/stats/components/stats-skeleton.tsx"
      ],
      "note": "A native `select`. Move it to `Select`; an `option value=\"\"` becomes a placeholder or a non-empty sentinel."
    },
    {
      "id": "native-select-wrapper",
      "pattern": "<NativeSelect\\b",
      "fileTypes": ["tsx"],
      "note": "A use of the Automations `NativeSelect` wrapper. Replace each, then delete the wrapper."
    },
    {
      "id": "workdesk-local-select",
      "pattern": "<Select\\b",
      "fileTypes": ["tsx"],
      "paths": ["standalone-plugins/workdesk/views.tsx"],
      "note": "A use of the Workdesk `Select` wrapper (`.wd-select`), which shadows the shared name."
    },
    {
      "id": "resized-select-trigger",
      "pattern": "<SelectTrigger\\b[^>]*className=\"[^\"]*(?<![\\w:-])(?:h-(?:6|7|8|9|10)|text-(?:xs|sm))(?![\\w-])",
      "fileTypes": ["tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "A shared trigger with its height or text size changed by `className`. Use `size`."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/sharing/ContinueInOwnChatBar.tsx", "symbol": "ContinueInOwnChatBar", "note": "Two triggers with `h-8 … text-xs` (machine, provider)." },
    { "file": "apps/app/src/components/sharing/SharePopover.tsx", "symbol": "SharePopover", "note": "Four permission and teammate triggers with `h-7` or `h-8` and `text-xs`." },
    { "file": "plugins/storage-retention/app.tsx", "symbol": "DeveloperStorage", "note": "Filter trigger with `h-8 w-56`." },
    { "file": "plugins/tasks/views/manage/manage-panel.tsx", "symbol": "FolderRow", "note": "Parent folder trigger with `h-7 w-40 text-xs text-muted-foreground`." },
    { "file": "plugins/tasks/views/work/detail.tsx", "symbol": "WorkDetail", "note": "Milestone trigger with `size=\"sm\"` and `h-7 … text-xs`." },
    { "file": "plugins/theme-preview/theme-picker.tsx", "symbol": "ThemePicker", "note": "Theme trigger with `h-8 … text-sm disabled:opacity-100`." },
    { "file": "plugins/docs/app.tsx", "symbol": "Tree", "note": "Vault trigger drawn borderless (`border-transparent px-2 shadow-none`); needs a quiet variant first." },
    { "file": "standalone-plugins/canvas/components/item-share.tsx", "symbol": "ItemPermissionSelect", "note": "Trigger takes `className` from a prop that defaults to `h-8 w-32`; both callers (`:471`, `:512`) pass `h-8 w-28 shrink-0`. Drop `h-8` from the default and the callers." },
    { "file": "plugins/storage-retention/src/worktrees/app.tsx", "symbol": "Compare with picker (1975)", "lines": [1976, 1986], "note": "Variant F: a `<details>` whose `summary` (\"Compare with {base}\") opens `.wt-base-list`, a row of `aria-pressed` branch buttons that sets the diff's base. One `Select` with a `SelectItem` per branch; delete the `.wt-base-list` rules." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**180 matching lines in 78 files** (standalone plugins 87 · app 11 · plugins 82), plus 9 listed by hand.

### `chime-chevron` — 1 elements in 1 files

Remove SelectChevron with SelectShell when the native select moves. The shared trigger supplies the chevron.

| File | Lines |
| --- | --- |
| [standalone-plugins/chime/app.tsx](../../../standalone-plugins/chime/app.tsx) | 167 |

### `raw-select` — 157 lines in 66 files

A native `select`. Move it to `Select`; an `option value=""` becomes a placeholder or a non-empty sentinel.

| File | Lines |
| --- | --- |
| [apps/app/src/components/git-diff/DiffReview.tsx](../../../apps/app/src/components/git-diff/DiffReview.tsx) | 760, 771, 978 |
| [apps/app/src/components/machines/MachineAccessPermissions.tsx](../../../apps/app/src/components/machines/MachineAccessPermissions.tsx) | 128, 146, 231 |
| [apps/app/src/components/project/ProjectRepositories.tsx](../../../apps/app/src/components/project/ProjectRepositories.tsx) | 95, 339 |
| [apps/app/src/components/settings/CapabilityInventory.tsx](../../../apps/app/src/components/settings/CapabilityInventory.tsx) | 245, 294, 309 |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | 1328 |
| [plugins/account-pool/NativeClaudeProfiles.tsx](../../../plugins/account-pool/NativeClaudeProfiles.tsx) | 957 |
| [plugins/account-usage/components/speed-allowance.tsx](../../../plugins/account-usage/components/speed-allowance.tsx) | 204, 348 |
| [plugins/agent-annotations/app.tsx](../../../plugins/agent-annotations/app.tsx) | 766 |
| [plugins/automations/bot-editor.tsx](../../../plugins/automations/bot-editor.tsx) | 617, 786 |
| [plugins/automations/src/bot-access-review.tsx](../../../plugins/automations/src/bot-access-review.tsx) | 255, 526, 620, 639, 709 |
| [plugins/automations/src/bot-event-rule.tsx](../../../plugins/automations/src/bot-event-rule.tsx) | 191, 437, 632, 695 |
| [plugins/automations/src/bot-schedule-panel.tsx](../../../plugins/automations/src/bot-schedule-panel.tsx) | 631, 693, 731, 761, 774 |
| [plugins/automations/src/bot-suggestion-inbox.tsx](../../../plugins/automations/src/bot-suggestion-inbox.tsx) | 450, 511 |
| [plugins/automations/src/bot-suggestion-review.tsx](../../../plugins/automations/src/bot-suggestion-review.tsx) | 293 |
| [plugins/automations/src/bot-upkeep-view.tsx](../../../plugins/automations/src/bot-upkeep-view.tsx) | 139 |
| [plugins/automations/src/connector-fields.tsx](../../../plugins/automations/src/connector-fields.tsx) | 296 |
| [plugins/automations/src/discovery/review.tsx](../../../plugins/automations/src/discovery/review.tsx) | 448 |
| [plugins/automations/src/luna-brief.tsx](../../../plugins/automations/src/luna-brief.tsx) | 127, 208 |
| [plugins/automations/src/luna-routing-panel.tsx](../../../plugins/automations/src/luna-routing-panel.tsx) | 449, 467 |
| [plugins/automations/src/recipe-chooser.tsx](../../../plugins/automations/src/recipe-chooser.tsx) | 720, 762, 972, 1021, 1123 |
| [plugins/automations/src/script-machine-panel.tsx](../../../plugins/automations/src/script-machine-panel.tsx) | 98 |
| [plugins/automations/src/webhook-fields.tsx](../../../plugins/automations/src/webhook-fields.tsx) | 70, 162 |
| [plugins/automations/workflow-research.tsx](../../../plugins/automations/workflow-research.tsx) | 350 |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | 58 |
| [plugins/browser-automation/visual-controls.tsx](../../../plugins/browser-automation/visual-controls.tsx) | 298 |
| [plugins/inline-vis/interactive-reply.tsx](../../../plugins/inline-vis/interactive-reply.tsx) | 135 |
| [plugins/memory/bot-learning-history.tsx](../../../plugins/memory/bot-learning-history.tsx) | 1081, 1097 |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | 1064 |
| [plugins/storage-retention/src/worktrees/git-retention-panel.tsx](../../../plugins/storage-retention/src/worktrees/git-retention-panel.tsx) | 303, 349 |
| [plugins/tasks/views/work/linear-triage.tsx](../../../plugins/tasks/views/work/linear-triage.tsx) | 264, 288 |
| [plugins/tasks/views/work/publication.tsx](../../../plugins/tasks/views/work/publication.tsx) | 562, 583, 605, 647, 664, 709, 729, 751, 780 |
| [plugins/team-chat/app/BotPanel.tsx](../../../plugins/team-chat/app/BotPanel.tsx) | 533, 547, 562, 1039, 1081 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 1429, 1819 |
| [plugins/workflows/src/worker-history.tsx](../../../plugins/workflows/src/worker-history.tsx) | 263, 276 |
| [standalone-plugins/canvas/components/connections.tsx](../../../standalone-plugins/canvas/components/connections.tsx) | 110 |
| [standalone-plugins/canvas/components/node-inspector.tsx](../../../standalone-plugins/canvas/components/node-inspector.tsx) | 429, 470, 492, 508, 933 |
| [standalone-plugins/canvas/components/project-chat.tsx](../../../standalone-plugins/canvas/components/project-chat.tsx) | 780 |
| [standalone-plugins/canvas/components/sources.tsx](../../../standalone-plugins/canvas/components/sources.tsx) | 503 |
| [standalone-plugins/chat-topics/components/task-overview.tsx](../../../standalone-plugins/chat-topics/components/task-overview.tsx) | 205 |
| [standalone-plugins/chime/app.tsx](../../../standalone-plugins/chime/app.tsx) | 342, 402, 445 |
| [standalone-plugins/inline-ui/plan-action.tsx](../../../standalone-plugins/inline-ui/plan-action.tsx) | 721 |
| [standalone-plugins/pursue/plan-settings.tsx](../../../standalone-plugins/pursue/plan-settings.tsx) | 79 |
| [standalone-plugins/self-improvement/app.tsx](../../../standalone-plugins/self-improvement/app.tsx) | 442, 838 |
| [standalone-plugins/sentry/src/ui/project-setup.tsx](../../../standalone-plugins/sentry/src/ui/project-setup.tsx) | 464, 489, 512 |
| [standalone-plugins/sentry/src/ui/route-editor.tsx](../../../standalone-plugins/sentry/src/ui/route-editor.tsx) | 146, 159, 185 |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | 539, 580, 600, 616, 1116 |
| [standalone-plugins/skill-discovery/library-draft.tsx](../../../standalone-plugins/skill-discovery/library-draft.tsx) | 164 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 210, 229, 258, 269, 619, 651 |
| [standalone-plugins/skill-discovery/marketplace-page.tsx](../../../standalone-plugins/skill-discovery/marketplace-page.tsx) | 269, 278, 290 |
| [standalone-plugins/skill-discovery/pack-explorer.tsx](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | 818, 836 |
| [standalone-plugins/skill-discovery/skill-inspector.tsx](../../../standalone-plugins/skill-discovery/skill-inspector.tsx) | 313 |
| [standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx](../../../standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx) | 79, 307 |
| [standalone-plugins/state-machines/src/ui/inspector/fields.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/fields.tsx) | 156 |
| [standalone-plugins/state-machines/src/ui/inspector/GuardBuilder.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/GuardBuilder.tsx) | 246, 383, 438, 455 |
| [standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx) | 1128, 1142 |
| [standalone-plugins/state-machines/src/ui/instance/StartInstanceDialog.tsx](../../../standalone-plugins/state-machines/src/ui/instance/StartInstanceDialog.tsx) | 201, 266, 292 |
| [standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx](../../../standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx) | 146, 163, 192, 210, 227, 264, 398, 415, 434, 468, 487, 506, 525, 575, 844 |
| [standalone-plugins/state-machines/src/ui/screens/Versions.tsx](../../../standalone-plugins/state-machines/src/ui/screens/Versions.tsx) | 383 |
| [standalone-plugins/stats/app.tsx](../../../standalone-plugins/stats/app.tsx) | 447, 468 |
| [standalone-plugins/stats/components/stats-chart.tsx](../../../standalone-plugins/stats/components/stats-chart.tsx) | 129 |
| [standalone-plugins/stats/components/stats-speed.tsx](../../../standalone-plugins/stats/components/stats-speed.tsx) | 71 |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | 303 |
| [standalone-plugins/workspace-github/components/private-checks.tsx](../../../standalone-plugins/workspace-github/components/private-checks.tsx) | 361 |
| [standalone-plugins/workspace-github/components/review-browser.tsx](../../../standalone-plugins/workspace-github/components/review-browser.tsx) | 375, 475 |
| [standalone-plugins/workspace-github/components/review-follow-up.tsx](../../../standalone-plugins/workspace-github/components/review-follow-up.tsx) | 153 |
| [standalone-plugins/workspace-github/components/review-form.tsx](../../../standalone-plugins/workspace-github/components/review-form.tsx) | 133 |

### `native-select-wrapper` — 7 lines in 3 files

A use of the Automations `NativeSelect` wrapper. Replace each, then delete the wrapper.

| File | Lines |
| --- | --- |
| [plugins/automations/src/profile-intake.tsx](../../../plugins/automations/src/profile-intake.tsx) | 612, 626, 653, 794 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 138 |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | 542, 553 |

### `workdesk-local-select` — 3 lines in 1 files

A use of the Workdesk `Select` wrapper (`.wd-select`), which shadows the shared name.

| File | Lines |
| --- | --- |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | 768, 1136, 1164 |

### `resized-select-trigger` — 12 lines in 10 files

A shared trigger with its height or text size changed by `className`. Use `size`.

| File | Lines |
| --- | --- |
| [plugins/chat-importer/src/ui/ChatImportPanel.tsx](../../../plugins/chat-importer/src/ui/ChatImportPanel.tsx) | 536 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 2260 |
| [plugins/tasks/views/manage/manage-panel.tsx](../../../plugins/tasks/views/manage/manage-panel.tsx) | 178 |
| [plugins/tasks/views/manage/new-project-dialog.tsx](../../../plugins/tasks/views/manage/new-project-dialog.tsx) | 246 |
| [plugins/tasks/views/manage/omnyo-project-link.tsx](../../../plugins/tasks/views/manage/omnyo-project-link.tsx) | 33 |
| [plugins/tasks/views/manage/preset-dialog.tsx](../../../plugins/tasks/views/manage/preset-dialog.tsx) | 297, 334 |
| [standalone-plugins/canvas/components/item-share.tsx](../../../standalone-plugins/canvas/components/item-share.tsx) | 455 |
| [standalone-plugins/canvas/components/share.tsx](../../../standalone-plugins/canvas/components/share.tsx) | 101 |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | 1205, 1452 |
| [standalone-plugins/workspace-github/components/bulk-merge.tsx](../../../standalone-plugins/workspace-github/components/bulk-merge.tsx) | 291 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/sharing/ContinueInOwnChatBar.tsx](../../../apps/app/src/components/sharing/ContinueInOwnChatBar.tsx) | `ContinueInOwnChatBar` | Two triggers with `h-8 … text-xs` (machine, provider). |
| [apps/app/src/components/sharing/SharePopover.tsx](../../../apps/app/src/components/sharing/SharePopover.tsx) | `SharePopover` | Four permission and teammate triggers with `h-7` or `h-8` and `text-xs`. |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | `DeveloperStorage` | Filter trigger with `h-8 w-56`. |
| [plugins/tasks/views/manage/manage-panel.tsx](../../../plugins/tasks/views/manage/manage-panel.tsx) | `FolderRow` | Parent folder trigger with `h-7 w-40 text-xs text-muted-foreground`. |
| [plugins/tasks/views/work/detail.tsx](../../../plugins/tasks/views/work/detail.tsx) | `WorkDetail` | Milestone trigger with `size="sm"` and `h-7 … text-xs`. |
| [plugins/theme-preview/theme-picker.tsx](../../../plugins/theme-preview/theme-picker.tsx) | `ThemePicker` | Theme trigger with `h-8 … text-sm disabled:opacity-100`. |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | `Tree` | Vault trigger drawn borderless (`border-transparent px-2 shadow-none`); needs a quiet variant first. |
| [standalone-plugins/canvas/components/item-share.tsx](../../../standalone-plugins/canvas/components/item-share.tsx) | `ItemPermissionSelect` | Trigger takes `className` from a prop that defaults to `h-8 w-32`; both callers (`:471`, `:512`) pass `h-8 w-28 shrink-0`. Drop `h-8` from the default and the callers. |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | `Compare with picker (1975)`, lines 1976, 1986 | Variant F: a `<details>` whose `summary` ("Compare with {base}") opens `.wt-base-list`, a row of `aria-pressed` branch buttons that sets the diff's base. One `Select` with a `SelectItem` per branch; delete the `.wt-base-list` rules. |

<!-- inventory:end -->

## Open questions

- Two sites want a borderless trigger: the Docs vault picker (`plugins/docs/app.tsx:2350`, `border-transparent px-2 shadow-none`) and Workdesk's Action status (`workdesk/views.tsx:1164`, the `quiet` look). `Select` has no quiet variant. **Until decided:** leave both as they are.
- Forms that block submit with a `required` native select and an empty first option keep `required` on `Select`'s hidden native select, but the browser's message then points at a hidden element. `DESIGN.md` gives a field error `aria-invalid` and `aria-describedby`. **Until decided:** pass `required` to `Select`, as the prop mapping says; it still blocks submit.
