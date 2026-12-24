# Checkboxes

Native `<input type="checkbox">` boxes and one hand-built `role="checkbox"` button move onto the shared checkbox. Target: [Checkbox](../components/checkbox.md).

A native box takes the browser's look, its own size and the `accent-color` a plugin gives it. `Checkbox` draws a 16 px box filled with the system accent, a 24 px hit area (44 px on touch), the focus outline and the forced-colours fill.

## Spot it

| Variant | What it looks like | Where |
| --- | --- | --- |
| A. Native box in a label | `<label>` with a raw `input type="checkbox"` and text, no styling | `apps/app/src/components/secondary-panel/NewTabContentSearch.tsx:435` (Match case), `dialogs/AddMachineDialog.tsx:561`, `plugins/team-chat/app/BotPanel.tsx:573` to `:619` (`GrantForm`), `plugins/team-chat/app/MessageComposer.tsx:1206`, `standalone-plugins/workspace-github/components/investigation-entry.tsx:135` |
| B. Styled with `accent-*` | `className="size-4 accent-foreground"` or `size-3.5 accent-current`, sometimes its own focus outline | `plugins/automations/workflow-panel.tsx:608`, `workflow-research.tsx:498`, `workflow-setup.tsx:358`, `standalone-plugins/workspace-github/components/bulk-merge.tsx:355`, `plugins/automations/bot-editor.tsx:684` (`focus-visible:outline-2 focus-visible:outline-ring`) |
| C. Plugin CSS wrapper | A plugin class on the `label` that sets gap and font size, and sometimes `accent-color` on the `input` | State Machines `.stm-check` (`NewMachine.tsx:248`, `:256`, `:546`, `:554`; `forms.css:121`), Chat Topics `.ct-inbox-toggle` (`inbox-settings.tsx:88`, `:116`; `app.css:1055`), Chime `.chime-row` and `.chime-event label` (`app.tsx:331`, `:373`, `:438`, `:489`; `app.css:18`, `:26`), Skill Discovery `.sd-muted` (`prompt-browser.tsx:179`), Canvas `.cnv-evidence-choice` (`node-inspector.tsx:612`) |
| D. Uncontrolled in a form | `name` and `defaultChecked`; the submit handler reads `FormData` | `plugins/automations/src/bot-access-review.tsx:563`, `:672`, `:687` (`values.has("scheduledAsk")`), `src/connector-fields.tsx:275` (`type={spec.single ? "radio" : "checkbox"}`, `form.getAll("events")`), `standalone-plugins/skill-discovery/library-page.tsx:642` (`data.get("entry")`) |
| E. No visible label | A box that selects a row, named with `aria-label` | `plugins/storage-retention/src/worktrees/app.tsx:1644`, `plugins/team-chat/app/ChatSidebar.tsx:1531`, `bulk-merge.tsx:355`, `standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx:63` |
| F. Hand-built | A `<button role="checkbox">` with a 14 px `span` box, a `bg-primary` fill, a hover colour and no focus ring | `plugins/tasks/views/manage/shared.tsx:79` (`CheckboxField`, used at `new-task-dialog.tsx:724` for Create more) |

Variant B, from `plugins/automations/workflow-panel.tsx`:

```tsx
<label className="flex items-start gap-2 text-sm">
  <input
    type="checkbox"
    className="mt-0.5 size-4 accent-foreground"
    checked={keepBase}
    onChange={(event) => setKeepBase(event.target.checked)}
  />
  <span>
    <span className="block">Edit this local copy</span>
    <span className="block text-xs text-muted-foreground">
      Turn this off when the JSON is a newer version from whoever shared
      the workflow.
    </span>
  </span>
</label>
```

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { Checkbox } from "@omnyo/shared-ui/checkbox";` and `import { Label } from "@omnyo/shared-ui/label";` |
| `plugins/*` | `import { Checkbox } from "@/components/ui/checkbox";` and `import { Label } from "@/components/ui/label";` |
| `standalone-plugins/*` in this repository | `import { Checkbox } from "@omnyo/shared-ui/checkbox";` Every standalone plugin with a native box already depends on `@omnyo/shared-ui` and imports from it this way. |
| A plugin built outside this repository | Install [`checkbox.json`](../../../packages/plugin-registry/r/checkbox.json) (pulls in `focus-ring`, `icon`, `utils` and `@radix-ui/react-checkbox`) and [`label.json`](../../../packages/plugin-registry/r/label.json), then `@/components/ui/checkbox`. |

### Prop mapping

| Native | `Checkbox` |
| --- | --- |
| `checked={x}` | `checked={x}` |
| `onChange={(e) => setX(e.target.checked)}` | `onCheckedChange={(next) => setX(next === true)}`. The callback gets `true`, `false` or `"indeterminate"`, never an event. |
| `onChange={() => toggle(id)}` that ignores the event | `onCheckedChange={() => toggle(id)}` |
| `onChange` that reads `e.currentTarget.checked` | As above; there is no event. |
| `checked={!signInOnly}` with `setSignInOnly(!e.target.checked)` (`AddMachineDialog.tsx:561`) | Keep the inversion: `onCheckedChange={(next) => setSignInOnly(next !== true)}`. |
| `disabled`, `aria-label`, `title`, `id`, `ref` | Pass through. `ref` is now an `HTMLButtonElement`; `focus()` still works (`DiffReview.tsx:846` focuses the first note). |
| `name`, `defaultChecked`, `value` inside a `<form>` | Pass through. Inside a form Radix adds a hidden checkbox input with the same `name` and `value` (default `"on"`), so `FormData.get`, `getAll` and `has` read the same values. |
| `className="size-4 accent-foreground"`, `size-3.5 accent-current`, a hand-made focus outline | Delete. Keep only placement, such as `mt-0.5`. |
| The wrapping `<label>` with the text | Put a `Label` after the `Checkbox` as its sibling, joined by `id` and `htmlFor` (`useId`). A wrapping `<label>` also works and keeps the text clickable, but `Label`'s `peer-disabled` dimming only works for a sibling. |
| Label text that was `text-xs` or normal weight (it inherited its size, as in `AddMachineDialog.tsx:559`, inside the `text-xs` panel at `:558`) | `Label` is 13 px, medium, `leading-none` (`packages/shared-ui/src/components/ui/label.tsx:13`), so the text grows and gets bolder. **Owner:** keep the old small look here? **Until decided:** use `Label` as it is and call out the change in the pull request. |
| A label with a title and a description | Wrap both in `<span className="min-w-0 flex-1">` after the box, give the box `className="mt-0.5"`, as `MoveServerDialog.tsx` does. Or join the description with `aria-describedby`. |
| A group of boxes under a heading or `legend` | Keep the `fieldset` and `legend`, or use `role="group"` with `aria-labelledby`. |

### A, B, C: a box with its label

```tsx
// Before: standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx
<label className="stm-check">
  <input
    type="checkbox"
    checked={config.requireReview}
    onChange={(event) => onConfigChange({ requireReview: event.target.checked })}
  />
  <span>Run independent review before PR</span>
</label>

// After
import { Checkbox } from "@omnyo/shared-ui/checkbox";
import { Label } from "@omnyo/shared-ui/label";

const reviewId = useId();

<div className="flex items-center gap-2">
  <Checkbox
    id={reviewId}
    checked={config.requireReview}
    onCheckedChange={(next) => onConfigChange({ requireReview: next === true })}
  />
  <Label htmlFor={reviewId}>Run independent review before PR</Label>
</div>
```

For variant C, delete the wrapper's CSS block with its last user, in the same commit: `.stm-check` and `.stm-check--compact` (`forms.css:121`), `.ct-inbox-toggle` (`app.css:1055`), `.chime-event label` (`app.css:26`). Plugin CSS sits outside cascade layers, so a leftover rule beats the component's utilities. Keep a class that also lays out a row (`.chime-row`, `.wt-row`) and drop only what it sets on the `input`.

Some Tailwind forms size every descendant button from the container: `[&_button]:h-auto [&_button]:min-h-7`, and `min-h-11` on touch (`plugins/automations/bot-editor.tsx:57`, `plugins/team-chat/app/BotPanel.tsx:34`, `plugins/tasks/views/work/publication.tsx:538` and `:1007`). `Checkbox` renders a `button`, and these selectors are more specific than its classes, so the box would stretch to 28 or 44 px. Narrow them in the same commit, for example `[&_button:not([role=checkbox])]:min-h-7`.

### D: uncontrolled in a form

```tsx
// Before: plugins/automations/src/bot-access-review.tsx
<label className="flex min-h-11 items-center gap-2">
  <input
    name="scheduledAsk"
    type="checkbox"
    defaultChecked={request.scope.operation === operation && request.scope.unattended}
  />
  Scheduled questions, reviewed excerpts and event investigations
</label>

// After
<div className="flex min-h-11 items-center gap-2">
  <Checkbox
    id={scheduledAskId}
    name="scheduledAsk"
    defaultChecked={request.scope.operation === operation && request.scope.unattended}
  />
  <Label htmlFor={scheduledAskId}>
    Scheduled questions, reviewed excerpts and event investigations
  </Label>
</div>
```

`plugins/automations/src/connector-fields.tsx:275` switches between radio and checkbox with `spec.single`. Split it: render a [Radio group](../components/radio-group.md) with `name="events"` when `spec.single`, and a `Checkbox` per event with `name="events"` and `value={event}` otherwise. This family owns the site; [Other native inputs](other-native-inputs.md) does not count it.

### F: the hand-built `CheckboxField`

Replace the body of `CheckboxField` in `plugins/tasks/views/manage/shared.tsx` with a `Checkbox` and a `Label` (props `checked`, `onCheckedChange` and `label` stay the same), or inline them at the one call site and delete the component. The 14 px box, `bg-primary` fill and `text-xs` label go; the box becomes 16 px in the system accent with a focus outline.

### A box that should be a switch

`Checkbox` is for choices applied on save. A single setting that applies the moment it is flipped is a [Switch](../components/switch.md):

| Site | Why |
| --- | --- |
| `standalone-plugins/workspace-github/components/investigation-entry.tsx:135` | Its `onChange` calls `run({ kind: "review" }, …)` (line 139), so each flip re-runs the review at once. Make it a `Switch`. |
| `standalone-plugins/chat-topics/components/task-overview.tsx:300` | The sidebar preference uses the shared `Switch` CSS. [Switches](switches.md) owns and counts it. |

Lists of things to show or hide that apply at once stay checkboxes, as the shared `sidebar-visibility-customize` does: Chat Topics `inbox-settings.tsx:88` and `:116` move to `Checkbox`. Chime's boxes (`app.tsx:331` to `:489`) apply on Save settings, so they stay checkboxes too.

### When `Checkbox` lacks what a site needs

| Need | Do |
| --- | --- |
| A 14 px box in a dense row (`bulk-merge.tsx:355`, `CheckboxField`) | There is no size. Use the 16 px box. The bulk-merge row's first grid column is already 16 px (`grid-cols-[1rem_1rem_…]`, `bulk-merge.tsx:353`), so the row does not move. |
| A box in `currentColor` (`accent-current`) | No. The fill is the system accent. |
| A read-only box | No. Use `disabled` and say why nearby, or show the value as text. |

## Leave alone

| Site | Why |
| --- | --- |
| Task-list boxes in the rich-text editors (`plugins/docs/app.tsx:500`, `plugins/tasks/editor/tasks-editor.tsx:91`, `plugins/docs/raw-html.ts:94`) | Tiptap and the Markdown parser render them inside the document |
| CSS selectors that name a checkbox (`standalone-plugins/skill-discovery/app.css:709`, `standalone-plugins/report-bug/src/redacted-screenshot.ts:82`) | They exclude or hide checkboxes; they draw none |
| `role="menuitemcheckbox"` items (`ThreadLifecycleFilter.tsx:33`) | Menu items. Use `DropdownMenuCheckboxItem` from [Dropdown menu](../components/dropdown-menu.md) |
| Hand-built `role="switch"` buttons and `role="radio"` cards | [Switches](switches.md), [Option cards](option-cards.md) and [Segmented controls](segmented-controls.md) |
| Native radios, ranges and file inputs | [Other native inputs](other-native-inputs.md) |
| Boxes already on `Checkbox` (`InstallCliSkillsDialog.tsx`, `MoveServerDialog.tsx`, `ChatImportPanel.tsx`, `storage-retention/app.tsx:2992`, `packages/templates/src/plugin-scaffold.ts`) | Done |
| A hand-made focus outline on a native box (`plugins/automations/bot-editor.tsx:685`) | [Focus rings](focus-rings.md) counts it too; it goes away with the box here |
| Tests, stories and `packages/plugin-sdk/src/testing` | Not product UI |

## Check your work

- Run the tests of the files you touched, through the build queue. Examples:
  - `node scripts/build-queue.mjs --label checkboxes -- pnpm --filter @omnyo/app exec vitest run src/components/dialogs/AddMachineDialog.test.tsx src/components/git-diff/diff-review-drafts.test.tsx`
  - `node scripts/build-queue.mjs --label checkboxes -- pnpm --filter omnyo-plugin-automations exec vitest run --config vitest.config.ts src/bot-access.test.tsx src/bot-event-rule.test.tsx src/workflow-setup.test.tsx src/workflow-research-draft.test.tsx`
  - `node scripts/build-queue.mjs --label checkboxes -- pnpm --filter omnyo-plugin-tasks exec vitest run --config vitest.config.ts views/manage/manage.test.tsx`
  - `node scripts/build-queue.mjs --label checkboxes -- pnpm --filter omnyo-plugin-chime-local exec vitest run app.test.tsx`
  - `node scripts/build-queue.mjs --label checkboxes -- pnpm --filter omnyo-plugin-state-machines exec vitest run tests/ui/panel.test.tsx`
  - `node scripts/build-queue.mjs --label checkboxes -- pnpm --filter omnyo-plugin-workspace-github exec vitest run tests/app.test.tsx`
  - Then the package's `typecheck` through the queue.
- Tests that use `getByRole("checkbox", { name })`, `fireEvent.click` or `user.click` keep working. Tests that read the DOM property `.checked` (`AddMachineDialog.test.tsx:340`, `standalone-plugins/chime/app.test.tsx:106`, `toHaveProperty("checked", …)` in `standalone-plugins/workspace-github/tests/app.test.tsx:615`) must read `aria-checked` instead, for example `expect(box.getAttribute("aria-checked")).toBe("true")`: the box is a button. No package registers `@testing-library/jest-dom`, so `toBeChecked()` is not available. `fireEvent.change` on a box no longer toggles it.
- Compare with the catalog: Components → Checkbox (`components--checkbox--overview`).
- Look at each moved box: checked, unchecked and disabled in light and dark; the label text toggles it; Space toggles and Return does not submit; a coarse pointer (44 px hit area, check that neighbouring rows do not steal taps); forced colours (`Highlight` fill when checked). In a plugin, check that no plugin rule on `input`, `button` or `:focus-visible` inside the container still restyles the box.

## Inventory

Every native box carries `type="checkbox"` on a line of its own. The `unless` drops CSS strings that only select checkboxes. The Chat Topics box drawn as a switch is left to [Switches](switches.md).

```inventory
{
  "rules": [
    {
      "id": "native-checkbox",
      "pattern": "\\btype=\"checkbox\"|\\btype=\\{[^}]*\"checkbox\"",
      "unless": "\\[type=\"checkbox\"\\]",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "standalone-plugins/chat-topics/components/task-overview.tsx"
      ],
      "note": "A native `input type=\"checkbox\"`. Move each to `Checkbox` with a `Label`."
    },
    {
      "id": "hand-built-checkbox",
      "pattern": "\\brole=\"checkbox\"",
      "unless": "\\[role=",
      "fileTypes": ["tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "A button drawn as a checkbox. Replace it with `Checkbox`."
    }
  ],
  "sites": []
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**66 matching lines in 38 files** (app 4 · plugins 39 · standalone plugins 23).

### `native-checkbox` — 65 lines in 37 files

A native `input type="checkbox"`. Move each to `Checkbox` with a `Label`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/dialogs/AddMachineDialog.tsx](../../../apps/app/src/components/dialogs/AddMachineDialog.tsx) | 561 |
| [apps/app/src/components/git-diff/DiffReview.tsx](../../../apps/app/src/components/git-diff/DiffReview.tsx) | 846 |
| [apps/app/src/components/secondary-panel/NewTabContentSearch.tsx](../../../apps/app/src/components/secondary-panel/NewTabContentSearch.tsx) | 435 |
| [apps/app/src/components/settings/InterfaceOptions.tsx](../../../apps/app/src/components/settings/InterfaceOptions.tsx) | 37 |
| [plugins/automations/bot-editor.tsx](../../../plugins/automations/bot-editor.tsx) | 645, 684, 757, 767 |
| [plugins/automations/bot-home.tsx](../../../plugins/automations/bot-home.tsx) | 642 |
| [plugins/automations/src/bot-access-review.tsx](../../../plugins/automations/src/bot-access-review.tsx) | 563, 661, 672, 687 |
| [plugins/automations/src/bot-event-rule.tsx](../../../plugins/automations/src/bot-event-rule.tsx) | 723 |
| [plugins/automations/src/connector-fields.tsx](../../../plugins/automations/src/connector-fields.tsx) | 275 |
| [plugins/automations/src/discovery/review.tsx](../../../plugins/automations/src/discovery/review.tsx) | 410, 432, 469, 606 |
| [plugins/automations/src/luna-brief.tsx](../../../plugins/automations/src/luna-brief.tsx) | 159 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 608 |
| [plugins/automations/workflow-research.tsx](../../../plugins/automations/workflow-research.tsx) | 498 |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | 358 |
| [plugins/inline-vis/interactive-reply.tsx](../../../plugins/inline-vis/interactive-reply.tsx) | 170 |
| [plugins/memory/bot-learning-history.tsx](../../../plugins/memory/bot-learning-history.tsx) | 892 |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | 1644 |
| [plugins/tasks/views/work/publication.tsx](../../../plugins/tasks/views/work/publication.tsx) | 683, 809 |
| [plugins/team-chat/app/BotPanel.tsx](../../../plugins/team-chat/app/BotPanel.tsx) | 573, 581, 592, 601, 611, 619, 1129 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 1420, 1531 |
| [plugins/team-chat/app/MessageComposer.tsx](../../../plugins/team-chat/app/MessageComposer.tsx) | 1279 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 1066, 1418, 1490, 1705 |
| [standalone-plugins/canvas/components/node-inspector.tsx](../../../standalone-plugins/canvas/components/node-inspector.tsx) | 612 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 3450 |
| [standalone-plugins/chat-topics/components/inbox-settings.tsx](../../../standalone-plugins/chat-topics/components/inbox-settings.tsx) | 88, 116 |
| [standalone-plugins/chime/app.tsx](../../../standalone-plugins/chime/app.tsx) | 331, 373, 438, 489 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 643 |
| [standalone-plugins/skill-discovery/prompt-browser.tsx](../../../standalone-plugins/skill-discovery/prompt-browser.tsx) | 193 |
| [standalone-plugins/state-machines/src/ui/attention/DecisionActions.tsx](../../../standalone-plugins/state-machines/src/ui/attention/DecisionActions.tsx) | 221 |
| [standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx](../../../standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx) | 63, 336 |
| [standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx) | 1449 |
| [standalone-plugins/state-machines/src/ui/instance/StartInstanceDialog.tsx](../../../standalone-plugins/state-machines/src/ui/instance/StartInstanceDialog.tsx) | 193 |
| [standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx](../../../standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx) | 315 |
| [standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx](../../../standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx) | 246, 254, 544, 552 |
| [standalone-plugins/workspace-github/components/bulk-merge.tsx](../../../standalone-plugins/workspace-github/components/bulk-merge.tsx) | 355 |
| [standalone-plugins/workspace-github/components/investigation-entry.tsx](../../../standalone-plugins/workspace-github/components/investigation-entry.tsx) | 135 |
| [standalone-plugins/workspace-github/components/review-browser.tsx](../../../standalone-plugins/workspace-github/components/review-browser.tsx) | 439 |

### `hand-built-checkbox` — 1 lines in 1 files

A button drawn as a checkbox. Replace it with `Checkbox`.

| File | Lines |
| --- | --- |
| [plugins/tasks/views/manage/shared.tsx](../../../plugins/tasks/views/manage/shared.tsx) | 91 |

<!-- inventory:end -->
