# Option cards

Hand-made choice cards and radio tiles move onto one shared option card, `RadioGroup` or the question form. Target: Build first, see [Build first](#build-first).

`question-form` already draws the card, but its `QuestionOptionCard`, `OptionMark` and `RecommendedPill` are private, so `DecisionView` copies them. The card has to be shared before most sites can move. Two variants can move today:

| The choice | Target | Can move now |
| --- | --- | --- |
| One of a few options shown as bordered tiles, each with a label and often a line of explanation | `OptionCard` in `OptionCardGroup` (to build) | No |
| One of a few settings in a framed list, each with an explanation | [Radio group](../components/radio-group.md) with `Label` | Yes |
| An answer to an agent's question | [Question form](../components/question-form.md) | Yes, after the decision in [Open questions](#open-questions) |

Neighbouring families:

| Site | Family |
| --- | --- |
| Rows of two to five `role="radio"` segments (`plugins/prompt-library/app.tsx:952`, `standalone-plugins/skill-discovery/pack-explorer.tsx:775`, Canvas "Island surface" at `standalone-plugins/canvas/components/editor.tsx:312`) | [`segmented-controls`](segmented-controls.md) |
| Colour swatch pickers (`plugins/tasks/views/manage/shared.tsx:54`, Canvas "Island accent" at `standalone-plugins/canvas/components/editor.tsx:294`) | [`app-parts-to-share`](app-parts-to-share.md) |
| The native `<input type="radio">` inside a tile, and the plain radio list `RadioField` (`standalone-plugins/state-machines/src/ui/inspector/fields.tsx:184`) | [`other-native-inputs`](other-native-inputs.md). It moves the input to `RadioGroupItem` and leaves the tile around it to this page. |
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

`BrowserImportDialog`, `SharePopover`, Keep Awake and `SetupOptionCard` are what the three native-radio tiles look like after [`other-native-inputs`](other-native-inputs.md) moves their radios: a shared `RadioGroupItem` in a hand-made tile. Search for a `RadioGroupItem` whose parent `label` or `div` sets `border` and a selected fill to find more.

### Radio rows built by hand

[`apps/app/src/views/MachineSettingsView.tsx:146`](../../../apps/app/src/views/MachineSettingsView.tsx) `PermissionLimitCards`: a `<button role="radio">` per `SettingsRow`, with its own 16 px circle and an 8 px `bg-foreground` dot, `focus-visible:ring-2`, `opacity-70` when disabled. Tab reaches every option; arrow keys do nothing.

### Answer options in Chat Topics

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

Radio tiles: a tile with a `RadioGroupItem` inside it, or a native radio, becomes one `OptionCard`, and the `RadioGroup` or `fieldset` around them becomes `OptionCardGroup`. Moving a tile here also removes its native radio, so the [`other-native-inputs`](other-native-inputs.md) count drops with it.

| Site | Notes |
| --- | --- |
| `DecisionView` quick action (line 1127) | An `OptionCardGroup aria-label={request.needsYou.text}` holding one `OptionCard` with `label={action.label}`, `description={`Sends: “${action.exactReply}”`}` and the submit shortcut as `shortcut`. Typing a reply still sets `useQuickAction` to false. |
| `BrowserImportDialog` source profile | Drop `RadioGroup`, `RadioGroupItem`, the `<label>` and `TILE_CLASS`, `TILE_SELECTED_CLASS`, `TILE_IDLE_CLASS`. `label={profile.name}`, `description={formatCookieCount(…)}` when known; `onSelect` sets `sourceProfileDirectory`. |
| Automations "Source for this week" | `OptionCardGroup layout="grid"` named by the legend (`aria-labelledby`); `disabled={busy}` moves from the `fieldset` to the group. `onSelect` keeps both `setSourceChoice(kind)` and `setDraftStarted(true)`. |
| Skill Discovery source | `label={scopeLabel(candidate.scope)}`; `description` holds the plugin or provider and the `<code>` path. `disabled` while not viewing. Delete the `.sd-source-card` rules. |
| State Machines "Start from" | `layout="grid"`, `label={option.title}`, `description={option.body}`. The card shows a mark where today there is none. The submit reads `template` from state, not from the form, so no hidden input is needed. Delete `.stm-choice-cards` and `.stm-choice-card*` from `forms.css`. |
| Keep Awake machines | `OptionCardGroup layout="grid" aria-label="Machines to keep awake"` (the group has no name today); `label` "All machines" and "Specific machines" with their descriptions; `disabled={!hasHosts}` on the second card. `onSelect` calls `onSelectMode`. The machine list stays below the group. |
| Share popover visibility | "Private" and "Specific people" become `OptionCard`s in `OptionCardGroup aria-label="Chat visibility"`, with `text-sm` titles in place of `text-xs`. The "Everyone in …" tile holds a `Select`, which cannot sit inside a card `<button>`: put the `Select` directly after the group, shown while that card is chosen, or wait for the decision in Open questions. |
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

### When the target lacks something

| Need | What to do |
| --- | --- |
| A card with an icon or picture | Not in the spec. Add a `leading` slot to `option-card` first, with a story, or keep the plain card. |
| A tile with no mark (`.stm-choice-card`) | The card always shows its mark. Accept the mark. |
| A control inside the tile (`SharePopover`'s permission `Select`, `SetupOptionCard`'s clone destination) | `OptionCard` is a `<button>` and cannot hold another control. Move the control after the group, or decide a slot first (Open questions). |
| One-click answers (Chat Topics) | Not in the question form. Decide first; do not keep a local option list. |
| Several choices at once in cards | `OptionCardGroup selection="multiple"`; the cards become toggle buttons with square marks. |

## Leave alone

| Site | Why |
| --- | --- |
| `apps/app/src/components/onboarding/OnboardingViews.tsx:1121` `OnboardingPluginTile` | Each tile turns one plugin on or off with the shared `Switch`, at once. That is a switch row, not a choice among options. [`cards`](cards.md) sends it here; see Open questions. |
| `standalone-plugins/chat-topics/components/feed.tsx:904` `CardChoices` (`.ctf-choices`: Wait, Your call, Stop and archive) | Digit-keyed actions that run at once, not answers to an agent's question. |
| `packages/shared-ui/src/components/ui/question-form.tsx` `QuestionOptionCard` | The source of the shared card. It moves into `option-card` as part of the build, not as a migration. |
| `QuestionOptionCompare` in `question-form.tsx` | Compare cards with previews, a different layout. |
| `apps/app/src/components/promptbox/dock/NewChatDock.tsx:426` project grid | Part of the new-chat dock's own design. |

## Check your work

- Tests, through the build queue: `pnpm test --package @omnyo/app -- src/components/thread/decision-view/ThreadDecisionViewLayer.test.tsx src/components/ui/question-form.test.tsx src/components/thread/user-questions/QuestionForm.test.tsx src/views/MachineSettingsView.test.tsx`, then the site's own: `pnpm test --package omnyo-plugin-state-machines -- tests/ui/panel.test.tsx`. For the other tiles: `pnpm test --package @omnyo/app -- src/components/sharing/SharePopover.test.tsx src/components/dialogs/ProjectMachineSetupDialog.test.tsx` and `pnpm test --package omnyo-plugin-keep-awake -- app.test.tsx`. `BrowserImportDialog`, the Automations tiles and Skill Discovery have no test of their own; open them in the app. Chat Topics' tests are `node --test` over `tests/*.test.ts` and do not render `AnswerCard`.
- Catalog: Components → Option card (`components--option-card--overview`) once built; Radio group (`components--radio-group--overview`); Question form (`components--question-form--overview`).
- Keyboard: in a single-choice group, Tab lands on the chosen card (or the first when none is chosen); arrows choose as they move and wrap; Home and End go to the ends. Digit keys in `DecisionView` still choose, and Cmd or Ctrl + Return still sends.
- Light and dark: rest cards sit on `--surface-raised` with a `--material-line` edge; the chosen card on `--surface-selected` with its border. Tiles that used `--sd-line`, `--card` or `shadow-control` change fill.
- Coarse pointer: cards keep their size; the `Kbd` hint hides on a phone (`KeyHint` hid on every coarse pointer). `RadioGroupItem` has a 44 px hit area on touch.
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
  { "id": "hand-radio-cards", "pattern": "role=\"radiogroup\"", "paths": ["apps/app/src", "packages", "plugins", "standalone-plugins"], "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "plugins/prompt-library/app.tsx", "standalone-plugins/skill-discovery/pack-explorer.tsx", "standalone-plugins/canvas/components/editor.tsx", "plugins/tasks/views/manage/shared.tsx"], "fileTypes": ["tsx"], "note": "A hand-written radio group of cards or rows. Segment rows are segmented-controls; swatches are app-parts-to-share." },
  { "id": "radio-tiles", "pattern": "className=(?:\"sd-source-card\"|\\{`stm-choice-card)|cursor-pointer items-center gap-2\\.5 rounded-lg border px-3 py-2\\.5|items-center gap-2\\.5 rounded-md border px-3 py-2 text-left text-sm", "paths": ["apps/app/src", "plugins", "standalone-plugins"], "fileTypes": ["tsx"], "note": "A label tile around a radio. Its radio is counted in other-native-inputs; the tile is counted here." },
  { "id": "radio-group-item-tiles", "pattern": "items-start gap-2\\.5 rounded-lg border px-2\\.5 py-2\"|items-start gap-3 rounded-lg border px-3 py-2\\.5 transition-colors|\"flex items-start gap-3 rounded-md border p-3\"", "paths": ["apps/app/src", "plugins", "standalone-plugins"], "fileTypes": ["tsx"], "note": "A bordered tile around a shared RadioGroupItem: SharePopover visibility, Keep Awake machines, project setup method." }
],
  "sites": [
    { "file": "apps/app/src/components/thread/decision-view/DecisionView.tsx", "symbol": "quick action card", "note": "Line 1127: one role=\"radio\" card outside a group. OptionCardGroup of one OptionCard with the submit shortcut." },
    { "file": "standalone-plugins/chat-topics/components/answer-card.tsx", "symbol": "AnswerCard", "note": "Line 57: agent answer chips that send on click. Question form, after the one-click decision." }
  ] }
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**12 matching lines in 9 files** (app 7 · plugins 3 · standalone plugins 2), plus 2 listed by hand.

### `hand-radio-cards` — 2 lines in 2 files

A hand-written radio group of cards or rows. Segment rows are segmented-controls; swatches are app-parts-to-share.

| File | Lines |
| --- | --- |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | 833 |
| [apps/app/src/views/MachineSettingsView.tsx](../../../apps/app/src/views/MachineSettingsView.tsx) | 146 |

### `radio-tiles` — 4 lines in 4 files

A label tile around a radio. Its radio is counted in other-native-inputs; the tile is counted here.

| File | Lines |
| --- | --- |
| [apps/app/src/components/settings/BrowserImportDialog.tsx](../../../apps/app/src/components/settings/BrowserImportDialog.tsx) | 45 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 1231 |
| [standalone-plugins/skill-discovery/skill-inspector.tsx](../../../standalone-plugins/skill-discovery/skill-inspector.tsx) | 268 |
| [standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx](../../../standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx) | 830 |

### `radio-group-item-tiles` — 6 lines in 3 files

A bordered tile around a shared RadioGroupItem: SharePopover visibility, Keep Awake machines, project setup method.

| File | Lines |
| --- | --- |
| [apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx](../../../apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx) | 394 |
| [apps/app/src/components/sharing/SharePopover.tsx](../../../apps/app/src/components/sharing/SharePopover.tsx) | 535, 560, 584 |
| [plugins/keep-awake/app.tsx](../../../plugins/keep-awake/app.tsx) | 266, 288 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | `quick action card` | Line 1127: one role="radio" card outside a group. OptionCardGroup of one OptionCard with the submit shortcut. |
| [standalone-plugins/chat-topics/components/answer-card.tsx](../../../standalone-plugins/chat-topics/components/answer-card.tsx) | `AnswerCard` | Line 57: agent answer chips that send on click. Question form, after the one-click decision. |

<!-- inventory:end -->

## Open questions

- Should `DecisionView`'s approvals use a new exported `OptionCard`, or become a single-choice `Question` in `QuestionForm`? The [Question form](../components/question-form.md) page asks the same. This page specifies `OptionCard` because the radio tiles need it too.
- [`migrations.md`](../../../apps/app/.ladle/catalog/migrations.md) files `MachineSettingsView`'s permission cards under option cards; the [Radio group](../components/radio-group.md) and Question form pages say Radio group. This page follows Radio group: a settings choice whose options each need a sentence.
- `migrations.md` names `option-display` as the target for option cards. `option-display` draws a picker trigger's label and value, not a card.
- Chat Topics answers on one click. The question form chooses on click and sends on Submit. Keep one-click answers (and add that mode to the question form), or accept the extra step?
- [`cards`](cards.md) sends `OnboardingPluginTile` here as a card that wraps a checkbox or radio, but it wraps a `Switch` that applies at once. This page leaves it alone; its tile surface may belong back in `cards`.
- The radio tiles are counted twice over two families: the radio on [`other-native-inputs`](other-native-inputs.md), the tile here. Both pages say so. If the lead wants one count per site, `other-native-inputs` should exclude `workflow-panel.tsx`, `skill-inspector.tsx` and `NewMachine.tsx`, which move here whole.
- `KeyHint` hides on every coarse pointer; `Kbd` hides only on a phone. The [`keycaps`](keycaps.md) page asks the same for the Decision view.
- Two tiles hold a second control once chosen: `SharePopover`'s "Everyone in …" permission `Select` and `SetupOptionCard`'s clone destination. A card `<button>` cannot contain them. Move the control after the group (this page's recipe), or give `OptionCardGroup` a slot that renders content after the chosen card?
