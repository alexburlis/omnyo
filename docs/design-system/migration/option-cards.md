# Option cards

Hand-made choice cards and radio tiles move onto one shared option card, `RadioGroup` or the question form. Target: Build first, see [Build first](#build-first).

`question-form` already draws the card, but its `QuestionOptionCard`, `OptionMark` and `RecommendedPill` are private, so `DecisionView` copies them. (The catalog's former migration list named `option-display` as the target; that module draws a picker trigger's label and value, not a card.) The card has to be shared before most sites can move. Two variants can move today:

| The choice | Target | Can move now |
| --- | --- | --- |
| One of a few options shown as bordered tiles, each with a label and often a line of explanation | `OptionCard` in `OptionCardGroup` (to build) | No |
| One of a few settings in a framed list, each with an explanation | [Radio group](../components/radio-group.md) with `Label` | Yes |
| An answer to an agent's question, in Chat Topics or on a Canvas decision node | [Question form](../components/question-form.md) | Yes, after the decision in [Open questions](#open-questions) |

Neighbouring families:

| Site | Family |
| --- | --- |
| Rows of two to five `role="radio"` segments (`plugins/prompt-library/app.tsx:952`, `standalone-plugins/skill-discovery/pack-explorer.tsx:775`, Canvas "Island surface" at `standalone-plugins/canvas/components/editor.tsx:312`) | [`segmented-controls`](segmented-controls.md) |
| Colour swatch pickers (`plugins/tasks/views/manage/shared.tsx:54`, Canvas "Island accent" at `standalone-plugins/canvas/components/editor.tsx:294`) | [`app-parts-to-share`](app-parts-to-share.md) |
| The plain radio list `RadioField` (`standalone-plugins/state-machines/src/ui/inspector/fields.tsx:184`) | [`other-native-inputs`](other-native-inputs.md). A native radio inside a tile is not: the tile and its radio move here whole, and `other-native-inputs` excludes those three files, so each tile is counted once. |
| The tile surface of `.sd-source-card` and `.stm-choice-card` | Counted here only; [`cards`](cards.md) skips them. |
| `DecisionView`'s `KeyHint` keycap, and the digit `<kbd>` in Chat Topics' answer options | Counted in [`keycaps`](keycaps.md). Both go away when their cards move here. |
| `title` on Chat Topics' answer options | Counted in [`tooltips`](tooltips.md). The question form's description replaces it. |

## Spot it

### Option cards copied from the question form

A `<button role="radio" aria-checked>` in a 3-column grid: a 16 px mark, a bold label with an optional Recommended pill, a key hint, and a muted description under the label.

[`apps/app/src/components/thread/decision-view/DecisionView.tsx:833`](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx), the approval decisions:

```tsx
<div role="radiogroup" aria-label={title} onKeyDown={handleRadioGroupKeyDown} className="flex flex-col gap-1.5">
  {orderedDecisions.map((decision, index) => {
    const copy = approvalDecisionCopy(decision, subjectKind);
    const checked = effectiveSelected === decision;
    const isFocusable = checked || (effectiveSelected === null && index === 0);

    return (
      <button key={decision} ref={(element) => { radioRefs.current[index] = element; }}
        type="button" role="radio" aria-checked={checked} tabIndex={isFocusable ? 0 : -1}
        disabled={request.busy || voiceBusy} onClick={() => updateSelected(decision)}
        className={cn(
          "grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-0.5 rounded-xl border py-2 pl-3 pr-2.5 text-left disabled:cursor-default",
          CONTROL_HOVER_TRANSITION,
          FOCUS_RING_CLASS,
          checked
            ? "border-surface-selected-border bg-surface-selected shadow-[inset_0_0_0_0.5px_var(--surface-selected-border)]"
            : "border-(--material-line) bg-surface-raised enabled:hover:bg-surface-recessed",
        )}
      >
```

It has its own arrow, Home and End handler (`handleRadioGroupKeyDown`, line 765), digit keys 1 to 9 on the window, a Recommended pill with `text-[11px]` in place of `text-caption` (line 880), and `KeyHint` (line 95) in place of `Kbd`. The hints have no `aria-keyshortcuts`.

The second copy is the quick action card at line 1127: one `role="radio"` outside any radio group. Choosing it sends a fixed reply ("Sends: “…”"); typing in the reply box clears it. Its key hint shows the submit shortcut. It uses `hover:` where the others use `enabled:hover:` and has no `disabled:cursor-default`.

### Radio tiles

A `<label>` tile around a native radio or a `RadioGroupItem`, with a border and a selected fill.

| Where | Tile | Selected | Mark |
| --- | --- | --- | --- |
| [`apps/app/src/components/settings/BrowserImportDialog.tsx:44`](../../../apps/app/src/components/settings/BrowserImportDialog.tsx) "Source profile" | `TILE_CLASS`: `rounded-md border px-3 py-2 text-sm hover:bg-state-hover`; name and cookie count | `border-surface-selected-border bg-surface-selected` | Shared `RadioGroupItem` |
| [`plugins/automations/workflow-panel.tsx:1231`](../../../plugins/automations/workflow-panel.tsx) "Source for this week" | `rounded-lg border px-3 py-2.5 text-sm`, two tiles in `sm:grid-cols-2`; label only | `border-foreground/40 bg-card font-medium shadow-control` | Native radio, `accent-foreground` |
| [`standalone-plugins/skill-discovery/skill-inspector.tsx:268`](../../../standalone-plugins/skill-discovery/skill-inspector.tsx) "Source" | `.sd-source-card` ([`app.css:548`](../../../standalone-plugins/skill-discovery/app.css)): 7 px radius, `8px 9px` padding; scope, plugin and file path | `--sd-line` border, `--sd-hover` fill | Native radio, `accent-color: var(--sd-ink)` |
| [`standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx:830`](../../../standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx) "Start from" | `.stm-choice-card` ([`forms.css:456`](../../../standalone-plugins/state-machines/src/styles/forms.css)): 10 px radius, 12 px padding, `repeat(auto-fit, minmax(180px, 1fr))`; title and body | `--surface-selected-border` border, `--surface-selected` fill | None: the native radio is hidden with `opacity: 0` |
| [`apps/app/src/components/sharing/SharePopover.tsx:535`](../../../apps/app/src/components/sharing/SharePopover.tsx), `:560`, `:584` "Chat visibility" | `rounded-lg border px-2.5 py-2`, `text-xs` title and description; the third tile ("Everyone in …") holds a permission `Select` once chosen | `border-border bg-surface-raised`; rest `border-transparent hover:bg-state-hover` | Shared `RadioGroupItem` |
| [`plugins/keep-awake/app.tsx:266`](../../../plugins/keep-awake/app.tsx), `:288` | `rounded-lg border px-3 py-2.5`, two tiles in `sm:grid-cols-2`, title and description; the `RadioGroup` has no name | `border-ring/60 bg-state-hover` | Shared `RadioGroupItem` with `aria-label` |
| [`apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx:394`](../../../apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx) `SetupOptionCard` "Setup method" | `rounded-md border p-3`, title and summary; the chosen "Clone" card shows the clone destination field inside it (`children`) | `border-primary` | Shared `RadioGroupItem` |

```tsx
// standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx:825
<fieldset className="stm-choice-cards">
  <legend className="text-xs font-medium text-muted-foreground p-0">Start from</legend>
  {TEMPLATES.map((option) => (
    <label key={option.value} className={`stm-choice-card${template === option.value ? " stm-choice-card--selected" : ""}`}>
      <input type="radio" name="template" value={option.value} checked={template === option.value} onChange={() => chooseTemplate(option.value)} />
      <span className="font-medium">{option.title}</span>
      <span className="text-muted-foreground">{option.body}</span>
    </label>
  ))}
</fieldset>
```

`BrowserImportDialog`, `SharePopover`, Keep Awake and `SetupOptionCard` already hold a shared `RadioGroupItem` in a hand-made tile; the three native-radio tiles are the same shape with a native radio. Search for a `RadioGroupItem` whose parent `label` or `div` sets `border` and a selected fill to find more.

### Radio rows built by hand

[`apps/app/src/views/MachineSettingsView.tsx:146`](../../../apps/app/src/views/MachineSettingsView.tsx) `PermissionLimitCards`: a `<button role="radio">` per `SettingsRow`, with its own 16 px circle and an 8 px `bg-foreground` dot, `focus-visible:ring-2`, `opacity-70` when disabled. Tab reaches every option; arrow keys do nothing.

### Answer options that send on click

[`standalone-plugins/chat-topics/components/answer-card.tsx:57`](../../../standalone-plugins/chat-topics/components/answer-card.tsx), an agent question in an inbox card. Each option is a `.ctf-choice` chip (24 px, 12 px type, `app.css:1711` and `:2509`) that sends its answer on click. The recommended one is filled with `--ctf-select`. The description is only a `title`.

```tsx
<div className="ctf-answer-options" role="group" aria-label="Answers">
  {model.options.map((option) => (
    <button key={option.value} type="button" className="ctf-choice ctf-answer-option"
      data-answer-option={option.value} data-recommended={option.recommended ? "" : undefined}
      aria-keyshortcuts={keys ? String(option.digit) : undefined}
      title={option.description ?? option.label} disabled={sending} onClick={() => send(option.value)}>
      {keys ? <kbd>{option.digit}</kbd> : null}
      <span className="ctf-answer-option-label">{option.label}</span>
    </button>
  ))}
</div>
```

Under the options, a `.ctf-input` text field (`answer-card.tsx:85`, "Type an answer") sends a typed answer; it moves with the card.

[`standalone-plugins/canvas/components/node.tsx:774`](../../../standalone-plugins/canvas/components/node.tsx), the options of a Canvas decision node: one `.cnv-option` button per option (`app.css:645` to `:679`: full width, bordered, a stronger edge on `data-recommended`), with a "Recommended" word on the recommended one. A click sends the choice to the agent at once (`actions.choose`) and the chosen button shows a `✓`.

```tsx
{node.options.map((option) => (
  <button key={option} type="button" className="cnv-option" data-recommended={option === node.recommended}
    disabled={disabled} onPointerDown={(event) => event.stopPropagation()} onClick={() => void choose(option)}>
    <span>{sent === option ? `✓ ${option}` : option}</span>
    {option === node.recommended ? <span className="… text-2xs font-bold">Recommended</span> : null}
  </button>
))}
```

## Recipe

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { OptionCard, OptionCardGroup } from "@omnyo/shared-ui/option-card";`, `@omnyo/shared-ui/radio-group`, `@omnyo/shared-ui/label`, `@omnyo/shared-ui/question-form` |
| `plugins/*` (bundled) | The same modules from `@/components/ui/<module>` |
| `standalone-plugins/*` in this repository | The same modules from `@omnyo/shared-ui/<module>` (each lists `@omnyo/shared-ui` as a workspace dependency) |
| A plugin built outside this repository | Copy the module's item from [`packages/plugin-registry/r/`](../../../packages/plugin-registry/r/) first (`radio-group.json`, `label.json` and `question-form.json` exist; `option-card.json` arrives with the build), then import from `@/components/ui/<module>`. |

### Option cards (after `option-card` lands)

| Hand-written | `OptionCard` |
| --- | --- |
| `<div role="radiogroup" aria-label={title} onKeyDown={…}>` | `<OptionCardGroup aria-label={title}>`; delete the key handler, the refs and `tabIndex` |
| `role="radio" aria-checked={checked}` | `checked={checked}` |
| `onClick={() => updateSelected(decision)}` | `onSelect={() => updateSelected(decision)}` |
| The mark `<span>` with its dot | Nothing; the card draws it |
| `{copy.label}` and the Recommended `<span>` | `label={copy.label}` and `recommended={copy.recommended}` |
| `<KeyHint>{index + 1}</KeyHint>` | `shortcut={{ label: String(index + 1), ariaKeyshortcuts: String(index + 1) }}`; the digit handler on the window stays |
| The description `<span className="col-start-2 …">` | `description={copy.description}` |
| `disabled={request.busy \|\| voiceBusy}` on each card | `disabled` on `OptionCardGroup` |

After, the approval decisions:

```tsx
import { OptionCard, OptionCardGroup } from "@omnyo/shared-ui/option-card";

<OptionCardGroup aria-label={title} disabled={request.busy || voiceBusy}>
  {orderedDecisions.map((decision, index) => {
    const copy = approvalDecisionCopy(decision, subjectKind);

    return (
      <OptionCard
        key={decision}
        checked={effectiveSelected === decision}
        onSelect={() => updateSelected(decision)}
        label={copy.label}
        description={copy.description}
        recommended={copy.recommended}
        shortcut={{ label: String(index + 1), ariaKeyshortcuts: String(index + 1) }}
      />
    );
  })}
</OptionCardGroup>
```

Then delete `radioRefs`, `handleRadioGroupKeyDown` and, if nothing else uses it, `KeyHint`. Home and End still choose the first and last card.

Radio tiles: a tile with a `RadioGroupItem` inside it, or a native radio, becomes one `OptionCard`, and the `RadioGroup` or `fieldset` around them becomes `OptionCardGroup`. The tile's native radio goes with it; [`other-native-inputs`](other-native-inputs.md) does not count it.

| Site | Notes |
| --- | --- |
| `DecisionView` quick action (line 1127) | An `OptionCardGroup aria-label={request.needsYou.text}` holding one `OptionCard` with `label={action.label}`, `description={`Sends: “${action.exactReply}”`}` and the submit shortcut as `shortcut`. Typing a reply still sets `useQuickAction` to false. |
| `BrowserImportDialog` source profile | Drop `RadioGroup`, `RadioGroupItem`, the `<label>` and `TILE_CLASS`, `TILE_SELECTED_CLASS`, `TILE_IDLE_CLASS`. `label={profile.name}`, `description={formatCookieCount(…)}` when known; `onSelect` sets `sourceProfileDirectory`. |
| Automations "Source for this week" | `OptionCardGroup layout="grid"` named by the legend (`aria-labelledby`); `disabled={busy}` moves from the `fieldset` to the group. `onSelect` keeps both `setSourceChoice(kind)` and `setDraftStarted(true)`. |
| Skill Discovery source | `label={scopeLabel(candidate.scope)}`; `description` holds the plugin or provider and the `<code>` path. `disabled` while not viewing. Delete the `.sd-source-card` rules. |
| State Machines "Start from" | `layout="grid"`, `label={option.title}`, `description={option.body}`. The card shows a mark where today there is none. The submit reads `template` from state, not from the form, so no hidden input is needed. Delete `.stm-choice-cards` and `.stm-choice-card*` from `forms.css`. |
| Keep Awake machines | `OptionCardGroup layout="grid" aria-label="Machines to keep awake"` (the group has no name today); `label` "All machines" and "Specific machines" with their descriptions; `disabled={!hasHosts}` on the second card. `onSelect` calls `onSelectMode`. The machine list stays below the group. |
| Share popover visibility | "Private" and "Specific people" become `OptionCard`s in `OptionCardGroup aria-label="Chat visibility"`, with `text-sm` titles in place of `text-xs`. The "Everyone in …" tile holds a `Select`, which cannot sit inside a card `<button>`: put the `Select` directly after the group, shown while that card is chosen (see Open questions). |
| Project setup method | `OptionCardGroup aria-label="Setup method"` with "Clone from the project remote" (`description` is the remote URL) and "Use an existing folder". The clone destination field (`children` today) moves out of the card to sit after the group while Clone is chosen, as the folder browser already does. Delete `SetupOptionCard`. |

### Radio rows, to `RadioGroup` now

Before, `PermissionLimitCards` in [`apps/app/src/views/MachineSettingsView.tsx:146`](../../../apps/app/src/views/MachineSettingsView.tsx):

```tsx
<div role="radiogroup" aria-label="Permission limit">
  <SettingsRowList>
    {PERMISSION_MODE_OPTIONS.map((option) => {
      const selected = option.value === value;
      return (
        <SettingsRow key={option.value} className="items-start">
          <button type="button" role="radio" aria-checked={selected} disabled={disabled}
            onClick={() => { if (!selected) onSelect(option.value); }}
            className={cn("flex w-full items-start gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring", disabled && "opacity-70")}>
            {/* 16 px circle with an 8 px dot, label, description */}
```

After:

```tsx
import { Label } from "@omnyo/shared-ui/label";
import { RadioGroup, RadioGroupItem } from "@omnyo/shared-ui/radio-group";

const groupId = useId();

<RadioGroup
  aria-label="Permission limit"
  value={value}
  disabled={disabled}
  onValueChange={(next) => onSelect(next as PermissionMode)}
  className="block"
>
  <SettingsRowList>
    {PERMISSION_MODE_OPTIONS.map((option) => {
      const id = `${groupId}-${option.value}`;
      return (
        <SettingsRow key={option.value} className="items-start gap-3">
          <RadioGroupItem id={id} value={option.value} aria-describedby={option.description ? `${id}-description` : undefined} className="mt-0.5" />
          <div className="min-w-0 flex-1">
            <Label htmlFor={id}>{option.label}</Label>
            {option.description ? (
              <p id={`${id}-description`} className="mt-0.5 text-xs leading-snug text-subtle-foreground">{option.description}</p>
            ) : null}
          </div>
        </SettingsRow>
      );
    })}
  </SettingsRowList>
</RadioGroup>
```

`RadioGroup` calls `onValueChange` only when the value changes, so the `if (!selected)` guard goes. The circle turns from `border-foreground` with a foreground dot to the system accent, arrow keys now choose, and disabled drops from 70 % to 50 % opacity.

### Answer options, to the question form

`DESIGN.md`: "An agent question: `useQuestionFormController` and the parts in `@omnyo/shared-ui/question-form`. Never a local option list." Build the inbox card's question as a `Question` (`prompt`, `options` with `label`, `description`, `recommended`) and render `QuestionOptionCards` with `QuestionNoteField` for the free-text answer, in place of the chips and the text input. The digit hints come from the app's question-form host through the SDK. This changes behaviour: today one click sends; with the form, a click chooses and Submit or Return sends. Decide that first (Open questions).

The Canvas decision node does the same, after the same decision:

```tsx
// Before — standalone-plugins/canvas/components/node.tsx:774
{node.options.map((option) => (
  <button key={option} type="button" className="cnv-option" data-recommended={option === node.recommended}
    disabled={disabled} onPointerDown={(event) => event.stopPropagation()} onClick={() => void choose(option)}>
    …
  </button>
))}

// After
import { QuestionForm } from "@omnyo/shared-ui/question-form";
import type { Question } from "@omnyo/shared-ui/question-form-state";

const question: Question = {
  id: node.id,
  prompt: node.title ?? "Decision",
  shortLabel: "Decision",
  multiSelect: false,
  allowFreeText: false,
  options: node.options.map((option) => ({ value: option, label: option, recommended: option === node.recommended })),
};

<div onPointerDown={(event) => event.stopPropagation()}>
  <QuestionForm
    draftKey={node.id}
    questions={[question]}
    disabled={disabled}
    cancelDisabled
    onSubmit={(answers) => choose(answers[node.id]?.selected[0] ?? "")}
    onCancel={() => undefined}
  />
</div>
```

The wrapper keeps a press on the form from dragging the node. The "✓" on the sent option becomes the card's chosen state; keep the "could not be sent" alert. Delete `.cnv-option` and its `:hover`, `:disabled` and `[data-recommended]` rules (`app.css:645` to `:679`).

### When the target lacks something

| Need | What to do |
| --- | --- |
| A card with an icon or picture | Not in the spec. Add a `leading` slot to `option-card` first, with a story, or keep the plain card. |
| A tile with no mark (`.stm-choice-card`) | The card always shows its mark. Accept the mark. |
| A control inside the tile (`SharePopover`'s permission `Select`, `SetupOptionCard`'s clone destination) | `OptionCard` is a `<button>` and cannot hold another control. Move the control after the group, shown while that card is chosen (see Open questions). |
| One-click answers (Chat Topics, the Canvas decision node) | Not in the question form. Decide first; do not keep a local option list. |
| Several choices at once in cards | `OptionCardGroup selection="multiple"`; the cards become toggle buttons with square marks. |

## Leave alone

| Site | Why |
| --- | --- |
| `apps/app/src/components/onboarding/OnboardingViews.tsx:1121` `OnboardingPluginTile` | Each tile turns one plugin on or off with the shared `Switch`, at once. That is a switch row, not a choice among options. [`cards`](cards.md) sends it here as a card around a checkbox or radio, but it holds a `Switch`; its tile surface (`rounded-xl border border-border bg-card … shadow-xs`, line 1131) is a plain card for the cards family. |
| `standalone-plugins/chat-topics/components/feed.tsx:904` `CardChoices` (`.ctf-choices`: Wait, Your call, Stop and archive) | Digit-keyed actions that run at once, not answers to an agent's question. |
| `packages/shared-ui/src/components/ui/question-form.tsx` `QuestionOptionCard` | The source of the shared card. It moves into `option-card` as part of the build, not as a migration. |
| `QuestionOptionCompare` in `question-form.tsx` | Compare cards with previews, a different layout. |
| `apps/app/src/components/promptbox/dock/NewChatDock.tsx:426` project grid: the `aria-pressed` project tiles (`:433`) and the More projects cell (`:489`) | Part of the new-chat dock's own design, as [`segmented-controls`](segmented-controls.md) also says. Counted under `dock-project-grid`, left alone. |

## Check your work

- Tests, through the build queue: `pnpm test --package @omnyo/app -- src/components/thread/decision-view/ThreadDecisionViewLayer.test.tsx src/components/ui/question-form.test.tsx src/components/thread/user-questions/QuestionForm.test.tsx src/views/MachineSettingsView.test.tsx`, then the site's own: `pnpm test --package omnyo-plugin-state-machines -- tests/ui/panel.test.tsx`. For the other tiles: `pnpm test --package @omnyo/app -- src/components/sharing/SharePopover.test.tsx src/components/dialogs/ProjectMachineSetupDialog.test.tsx` and `pnpm test --package omnyo-plugin-keep-awake -- app.test.tsx`. `BrowserImportDialog`, the Automations tiles and Skill Discovery have no test of their own; open them in the app. Chat Topics' tests are `node --test` over `tests/*.test.ts` and do not render `AnswerCard`.
- Catalog: Components → Option card (`components--option-card--overview`) once built; Radio group (`components--radio-group--overview`); Question form (`components--question-form--overview`).
- Keyboard: in a single-choice group, Tab lands on the chosen card (or the first when none is chosen); arrows choose as they move and wrap; Home and End go to the ends. Digit keys in `DecisionView` still choose, and Cmd or Ctrl + Return still sends.
- Light and dark: rest cards sit on `--surface-raised` with a `--material-line` edge; the chosen card on `--surface-selected` with its border. Tiles that used `--sd-line`, `--card` or `shadow-control` change fill.
- Coarse pointer: cards keep their size; the `Kbd` hint hides on a phone only, so tablets now show it (`KeyHint` hid on every coarse pointer). That is intended: `DESIGN.md` says `Kbd` hides itself on a phone, and the catalog keeps hints on tablets. `RadioGroupItem` has a 44 px hit area on touch.
- Forced colours: the chosen card must show an outline and a filled mark (see the spec).

## Build first

### `option-card`

Extract the card from `question-form` so `DecisionView` and plugins can use it, then make `QuestionOptionCards` use it. Derived from `QuestionOptionCard`, `OptionMark` and `RecommendedPill` in [`question-form.tsx`](../../../packages/shared-ui/src/components/ui/question-form.tsx) (lines 509 to 547 and 777 to 852), the two copies in `DecisionView`, and the seven radio tiles above.

| | |
| --- | --- |
| Module | `packages/shared-ui/src/components/ui/option-card.tsx`, imported as `@omnyo/shared-ui/option-card` and `@/components/ui/option-card` |
| Exports | `OptionCardGroup`, `OptionCard`, types `OptionCardGroupProps`, `OptionCardProps`, `OptionCardShortcut`, `OptionCardSelectSource` |
| Uses | `Kbd`, `Icon`, `FOCUS_RING_CLASS`, `CONTROL_HOVER_TRANSITION`, `cn` |
| Registry | Add `"option-card"` to `uiItems` in `packages/plugin-registry/registry.json`, then `pnpm --filter @omnyo/plugin-registry generate` |

`OptionCardGroup` renders a `div` and passes every `div` attribute through.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `selection` | `"single" \| "multiple"` | `"single"` | `"single"`: `role="radiogroup"`, cards are radios, roving focus and arrow keys. `"multiple"`: `role="group"`, cards are toggle buttons, each a tab stop, no arrow keys. |
| `aria-label`, `aria-labelledby` | `string` | | Name the group. One is needed. |
| `disabled` | `boolean` | `false` | Disables every card. |
| `layout` | `"stack" \| "grid"` | `"stack"` | `"stack"`: `flex flex-col gap-1.5` (question form, `DecisionView`). `"grid"`: `grid grid-cols-[repeat(auto-fit,minmax(11.25rem,1fr))] gap-2` (`.stm-choice-cards`, the Automations tiles). |
| `className` | `string` | | Merged last. |

`OptionCard` renders a `<button type="button">` and passes other button attributes through, except `role`, `aria-checked`, `aria-pressed` and `onClick`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `checked` | `boolean` | required | Chosen. `aria-checked` in a single group, `aria-pressed` in a multiple group. |
| `onSelect` | `(source: OptionCardSelectSource) => void` | required | `"click"` for a click, Space or Return; `"arrow"` when an arrow, Home or End moved onto the card. `QuestionOptionCards` passes `toggleOption(value, source === "click")` so arrows do not advance. |
| `label` | `string` | required | Bold line, `text-sm leading-5 font-medium`, wraps anywhere. Also the accessible name. |
| `description` | `ReactNode` | | Muted line under the label, `col-start-2 text-xs leading-[17px] text-muted-foreground`, joined with `aria-describedby`. |
| `recommended` | `boolean` | `false` | Shows the Recommended pill (`rounded-full bg-timeline-accent/14 px-1.5 text-caption font-medium leading-4 text-timeline-accent`) and adds ", recommended" to the accessible name. |
| `shortcut` | `OptionCardShortcut` (`{ label: string; ariaKeyshortcuts: string }`, the shape of `QuestionShortcut`) | | `Kbd` at the end of the first line (`mt-px`, hidden when the card is under 11rem wide) and `aria-keyshortcuts`. The caller handles the key. |
| `disabled` | `boolean` | from the group | `disabled:cursor-default`; no hover fill. |

Look, one size (the question form's `compact` and `comfortable` branches are identical):

| Part | Classes |
| --- | --- |
| Card | `@container grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-0.5 rounded-xl border py-2 pl-3 pr-2.5 text-left`, `CONTROL_HOVER_TRANSITION`, `FOCUS_RING_CLASS`, `data-slot="option-card"` |
| Rest | `border-(--material-line) bg-surface-raised enabled:hover:bg-surface-recessed` |
| Chosen | `border-surface-selected-border bg-surface-selected shadow-[inset_0_0_0_0.5px_var(--surface-selected-border)]` |
| Mark | `mt-0.5 flex size-4 shrink-0 items-center justify-center border-[1.5px]`, `rounded-full` (single) or `rounded-sm` (multiple); `border-primary text-primary` chosen, `border-input` at rest; a `size-1.5 rounded-full bg-primary` dot or a `Check` icon at `size-2.5`; `aria-hidden`, `data-slot="option-card-mark"` |

Keys:

| Key | Single | Multiple |
| --- | --- | --- |
| Tab | Lands on the chosen card, or the first enabled card when none is chosen | Each card |
| Down, Right / Up, Left | Next or previous enabled card, wrapping; focuses it and calls `onSelect("arrow")` | Nothing |
| Home, End | First or last enabled card; focuses it and calls `onSelect("arrow")` | Nothing |
| Space, Return | `onSelect("click")` | `onSelect("click")` |

Keep `data-question-option` on the cards `QuestionOptionCards` renders; tests and the host use it. Add to the forced-colours block in `apps/app/src/components/ui/theme.css`: `[data-slot="option-card"]:is([aria-checked="true"], [aria-pressed="true"])` gets `outline: 2px solid Highlight; outline-offset: -2px`, and its `[data-slot="option-card-mark"]` gets `forced-color-adjust: none; background: Highlight`. Do not set `data-state="checked"` on the card: the existing `[role="radio"][data-state="checked"]` rule would paint the whole card `Highlight` behind `CanvasText` labels.

Catalog page: `apps/app/src/components/ui/option-card.stories.tsx` (`Overview`), example `apps/app/.ladle/catalog/examples/option-card.tsx`, and `component("Pickers", "option-card", "Option card", "Choose one of a few options that each need a sentence.")` in `apps/app/.ladle/catalog/manifest.ts`. Show single and multiple, recommended, with and without description and shortcut, stack and grid, disabled, a long label, and the keys table. Tests: `apps/app/src/components/ui/option-card.test.tsx` for roles, roving `tabIndex`, arrows skipping disabled cards, Home and End, and the `onSelect` source.

## Inventory

```inventory
{ "rules": [
  { "id": "browser-profile-tile", "tag": "label", "pattern": "TILE_CLASS", "paths": ["apps/app/src/components/settings/BrowserImportDialog.tsx"], "note": "The Source profile tile moves with its radio and the tile classes." },
  { "id": "hand-radio-cards", "pattern": "role=\"radiogroup\"", "paths": ["apps/app/src", "packages", "plugins", "standalone-plugins"], "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "plugins/prompt-library/app.tsx", "standalone-plugins/skill-discovery/pack-explorer.tsx", "standalone-plugins/canvas/components/editor.tsx", "plugins/tasks/views/manage/shared.tsx"], "fileTypes": ["tsx"], "note": "A hand-written radio group of cards or rows. Segment rows are segmented-controls; swatches are app-parts-to-share." },
  { "id": "hand-radio-card-buttons", "tag": "button", "pattern": "role=\"radio\"", "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "plugins/prompt-library/app.tsx", "standalone-plugins/skill-discovery/pack-explorer.tsx", "standalone-plugins/canvas/components/editor.tsx", "plugins/tasks/views/manage/shared.tsx"], "note": "A raw `<button role=\"radio\">` card or row: the cards inside the groups above, and DecisionView's quick action card, which sits outside any group. Each becomes an `OptionCard` (the permission rows a `RadioGroupItem`)." },
  { "id": "radio-tiles", "pattern": "className=(?:\"sd-source-card\"|\\{`stm-choice-card)|cursor-pointer items-center gap-2\\.5 rounded-lg border px-3 py-2\\.5|items-center gap-2\\.5 rounded-md border px-3 py-2 text-left text-sm", "paths": ["apps/app/src", "plugins", "standalone-plugins"], "fileTypes": ["tsx"], "note": "A label tile around a radio. The tile and its radio move here whole; other-native-inputs does not count them." },
  { "id": "radio-tile-inputs", "tag": "input", "pattern": "type=\"radio\" name=(?:\\{sourceGroup\\}|\"template\")", "paths": ["plugins/automations/workflow-panel.tsx", "standalone-plugins/skill-discovery/skill-inspector.tsx", "standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx"], "note": "The native radio inside a tile above. It goes with its tile: `OptionCard` draws the mark." },
  { "id": "radio-group-item-tiles", "pattern": "items-start gap-2\\.5 rounded-lg border px-2\\.5 py-2\"|items-start gap-3 rounded-lg border px-3 py-2\\.5 transition-colors|\"flex items-start gap-3 rounded-md border p-3\"", "paths": ["apps/app/src", "plugins", "standalone-plugins"], "fileTypes": ["tsx"], "note": "A bordered tile around a shared RadioGroupItem: SharePopover visibility, Keep Awake machines, project setup method." },
  { "id": "dock-project-grid", "tag": "button", "pattern": "className=\\{cellClassName\\}", "paths": ["apps/app/src/components/promptbox/dock/NewChatDock.tsx"], "leave": true, "note": "The new-chat dock's project tiles and its More projects cell: `aria-pressed` tiles inside `ContextMenuTrigger asChild`, part of the dock's own design (segmented-controls says the same)." }
],
  "sites": [
    { "file": "standalone-plugins/chat-topics/components/answer-card.tsx", "symbol": "AnswerCard: answer options, free-text answer", "lines": [119, 162], "note": "Agent answer chips that send on click (group at line 113) and the typed answer beside them. Question form with `QuestionNoteField`, after the one-click decision." },
    { "file": "standalone-plugins/canvas/components/node.tsx", "symbol": "DecisionContent options (.cnv-option)", "lines": [811], "note": "Answers to an agent's decision node that send on click, with a recommended mark. Question form after the one-click decision; delete `.cnv-option` (`app.css:645` to `:679`)." },
    {"file": "apps/app/src/components/promptbox/dock/NewChatDock.tsx", "symbol": "Project and machine tiles", "lines": [304, 359, 738, 767], "note": "Keep the dedicated project and machine tiles.", "leave": true},
    {"file": "plugins/composer-predictions/app.tsx", "symbol": "Prediction model", "lines": [764], "note": "Use the shared option cards pattern."},
    {"file": "standalone-plugins/chat-topics/components/decision-field.tsx", "symbol": "Question options", "lines": [94], "note": "Use the shared option cards pattern."}
  ] }
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**21 matching lines in 10 files** (app 13 · plugins 4 · standalone plugins 4), plus 4 listed by hand.

### `browser-profile-tile` — 1 elements in 1 files

The Source profile tile moves with its radio and the tile classes.

| File | Lines |
| --- | --- |
| [apps/app/src/components/settings/BrowserImportDialog.tsx](../../../apps/app/src/components/settings/BrowserImportDialog.tsx) | 255 |

### `hand-radio-cards` — 3 lines in 3 files

A hand-written radio group of cards or rows. Segment rows are segmented-controls; swatches are app-parts-to-share.

| File | Lines |
| --- | --- |
| [apps/app/src/components/onboarding/InterfaceStep.tsx](../../../apps/app/src/components/onboarding/InterfaceStep.tsx) | 110 |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | 1020 |
| [apps/app/src/views/MachineSettingsView.tsx](../../../apps/app/src/views/MachineSettingsView.tsx) | 145 |

### `hand-radio-card-buttons` — 4 elements in 3 files

A raw `<button role="radio">` card or row: the cards inside the groups above, and DecisionView's quick action card, which sits outside any group. Each becomes an `OptionCard` (the permission rows a `RadioGroupItem`).

| File | Lines |
| --- | --- |
| [apps/app/src/components/onboarding/InterfaceStep.tsx](../../../apps/app/src/components/onboarding/InterfaceStep.tsx) | 118 |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | 1033, 1279 |
| [apps/app/src/views/MachineSettingsView.tsx](../../../apps/app/src/views/MachineSettingsView.tsx) | 152 |

### `radio-tiles` — 4 lines in 4 files

A label tile around a radio. The tile and its radio move here whole; other-native-inputs does not count them.

| File | Lines |
| --- | --- |
| [apps/app/src/components/settings/BrowserImportDialog.tsx](../../../apps/app/src/components/settings/BrowserImportDialog.tsx) | 45 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 1231 |
| [standalone-plugins/skill-discovery/skill-inspector.tsx](../../../standalone-plugins/skill-discovery/skill-inspector.tsx) | 268 |
| [standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx](../../../standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx) | 828 |

### `radio-tile-inputs` — 3 elements in 3 files

The native radio inside a tile above. It goes with its tile: `OptionCard` draws the mark.

| File | Lines |
| --- | --- |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 1237 |
| [standalone-plugins/skill-discovery/skill-inspector.tsx](../../../standalone-plugins/skill-discovery/skill-inspector.tsx) | 269 |
| [standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx](../../../standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx) | 830 |

### `radio-group-item-tiles` — 6 lines in 3 files

A bordered tile around a shared RadioGroupItem: SharePopover visibility, Keep Awake machines, project setup method.

| File | Lines |
| --- | --- |
| [apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx](../../../apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx) | 308 |
| [apps/app/src/components/sharing/SharePopover.tsx](../../../apps/app/src/components/sharing/SharePopover.tsx) | 535, 560, 584 |
| [plugins/keep-awake/app.tsx](../../../plugins/keep-awake/app.tsx) | 266, 288 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/chat-topics/components/answer-card.tsx](../../../standalone-plugins/chat-topics/components/answer-card.tsx) | `AnswerCard: answer options, free-text answer`, lines 119, 162 | Agent answer chips that send on click (group at line 113) and the typed answer beside them. Question form with `QuestionNoteField`, after the one-click decision. |
| [standalone-plugins/canvas/components/node.tsx](../../../standalone-plugins/canvas/components/node.tsx) | `DecisionContent options (.cnv-option)`, lines 811 | Answers to an agent's decision node that send on click, with a recommended mark. Question form after the one-click decision; delete `.cnv-option` (`app.css:645` to `:679`). |
| [plugins/composer-predictions/app.tsx](../../../plugins/composer-predictions/app.tsx) | `Prediction model`, lines 764 | Use the shared option cards pattern. |
| [standalone-plugins/chat-topics/components/decision-field.tsx](../../../standalone-plugins/chat-topics/components/decision-field.tsx) | `Question options`, lines 94 | Use the shared option cards pattern. |

## Left alone on purpose

0 more sites match this family but stay as they are, for the reason in each rule, plus 1 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `dock-project-grid` — 0 elements in 0 files

The new-chat dock's project tiles and its More projects cell: `aria-pressed` tiles inside `ContextMenuTrigger asChild`, part of the dock's own design (segmented-controls says the same).

None.

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/promptbox/dock/NewChatDock.tsx](../../../apps/app/src/components/promptbox/dock/NewChatDock.tsx) | `Project and machine tiles`, lines 304, 359, 738, 767 | Keep the dedicated project and machine tiles. |

<!-- inventory:end -->

## Open questions

- `DecisionView`'s approvals (`DecisionView.tsx:833`) could take the new `OptionCard` or become a single-choice `Question` in `QuestionForm`; the [Question form](../components/question-form.md) page asks the same. **Until decided:** leave the approvals as they are and build `option-card` as specified, since the radio tiles need it either way.
- **Owner:** Chat Topics answers on one click (`answer-card.tsx:57`), and so does the Canvas decision node (`node.tsx:774`); the question form chooses on click and sends on Submit or Return. Add a one-click mode to the question form, or accept the extra step? **Until decided:** leave `AnswerCard` and the Canvas options as they are.
- `SharePopover`'s "Everyone in …" tile holds a permission `Select` and `SetupOptionCard` holds the clone destination, and a card `<button>` cannot contain a control. `OptionCardGroup` could get a slot after the chosen card. **Until decided:** put the control directly after the group, shown while that card is chosen, as the recipe says.
