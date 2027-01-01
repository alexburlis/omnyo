# Other native inputs

Native radios, the one native range input and visible or hand-wired file inputs move onto the shared radio group, slider and file drop zone. Target: [Radio group](../components/radio-group.md), [Slider](../components/slider.md) and [File drop zone](../components/file-drop-zone.md).

This page merges three small families: radio groups (1 site here), sliders (1) and file pickers (5). Native radios inside a bordered tile move whole to [Option cards](option-cards.md), which counts them. Native text, number, date and time inputs are in [Text fields](text-fields.md), checkboxes in [Checkboxes](checkboxes.md), search inputs in [Search fields](search-fields.md).

## Spot it

| Variant | What it looks like | Where |
| --- | --- | --- |
| A. Native radio list | `input type="radio"` with `name` and `checked={value === x}` in a plain `label` row | `standalone-plugins/state-machines/src/ui/inspector/fields.tsx:211` (`RadioField`: `.stm-option` rows with a hint line, in a `fieldset` with a `legend`). The radio tiles (`plugins/automations/workflow-panel.tsx:1238`, `standalone-plugins/skill-discovery/skill-inspector.tsx:270`, `standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx:833`) belong to [Option cards](option-cards.md). |
| B. Native range | `input type="range"` in a label that prints the value | `standalone-plugins/chime/app.tsx:359` (Master volume, `min="0" max="1" step="0.05"`) |
| C. Dashed box with a hidden file input | A `div` with `onDragOver` and `onDrop`, `border-2 border-dashed`, and a hidden `input type="file"` behind a button | `plugins/team-chat/app/SlackImportView.tsx:1204` (one `.zip`; drop handler at `:1187`) |
| D. Visible native file input | The browser's "Choose File" control, raw or through `Input` | `standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx:915` (one `.json` in a `details`), `plugins/automations/src/profile-intake.tsx:673` (`<Input type="file" accept=".omnyoprofile,.json,.md">`) |
| E. Hidden input with a surface-wide drop | A hidden `input type="file"` behind a button, and an `onDrop` on the whole dialog or page | `standalone-plugins/report-bug/app.tsx:812` (several images, thumbnails; dialog drop at `:713`), `standalone-plugins/skill-discovery/library-page.tsx:2440` (Import; page drop at `:2346`, "Drop a Markdown file or skill pack here." in `pack-explorer.tsx:993`) |

Variant A, from `standalone-plugins/state-machines/src/ui/inspector/fields.tsx`:

```tsx
<fieldset className="stm-field" disabled={disabled}>
  <legend className="stm-field-label">{label}</legend>
  <div className="stm-option-list">
    {options.map((option) => (
      <label key={option.value} className={`stm-option${value === option.value ? " stm-option--selected" : ""}`}>
        <input type="radio" name={name} value={option.value}
          checked={value === option.value} onChange={() => onChange(option.value)} />
        <span className="stm-option-text">
          <span>{option.label}</span>
          {option.hint === undefined ? null : <span className="stm-option-hint">{option.hint}</span>}
        </span>
      </label>
    ))}
  </div>
</fieldset>
```

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `@omnyo/shared-ui/radio-group`, `@omnyo/shared-ui/slider`, `@omnyo/shared-ui/file-drop-zone`, with `Label` from `@omnyo/shared-ui/label` |
| `plugins/*` | `@/components/ui/radio-group`, `@/components/ui/slider`, `@/components/ui/file-drop-zone`, `@/components/ui/label` |
| `standalone-plugins/*` in this repository | The `@omnyo/shared-ui/...` paths, as in the app. Chime, Skill Discovery, State Machines and Report Bug already depend on `@omnyo/shared-ui`. |
| A plugin built outside this repository | Install [`radio-group.json`](../../../packages/plugin-registry/r/radio-group.json), [`slider.json`](../../../packages/plugin-registry/r/slider.json) or [`file-drop-zone.json`](../../../packages/plugin-registry/r/file-drop-zone.json), then `@/components/ui/<module>`. |

### A: native radios to `RadioGroup`

| Native | `RadioGroup` and `RadioGroupItem` |
| --- | --- |
| `name={group}` on each input | `name` on `RadioGroup`, only needed inside a `<form>`, where Radix adds hidden inputs. `RadioField` is not in a form; drop it. |
| `checked={value === x}` on each input | `value={value}` on `RadioGroup`, `value={x}` on each item |
| `onChange={() => set(x)}` on each input | `onValueChange={(next) => set(next as Kind)}` once on the group. The type is `string`; narrow it. |
| `disabled` on each input, or `fieldset disabled` | `disabled` on `RadioGroup` (all) or on one item |
| `fieldset` with `legend` | Keep them, give the `legend` an `id` and pass `aria-labelledby` to `RadioGroup`; or drop the `fieldset` and pass `aria-label`. The group must be named. |
| `className="size-4 accent-foreground"` | Delete |
| A selected-row style (`.stm-option--selected`, or `:has(:checked)` in plugin CSS) | Delete it; the item draws its own dot. `:checked` does not match the item (a `button`); use `:has([data-state="checked"])` if a row fill must stay. |
| A bordered `label` tile around the radio | Not here: [Option cards](option-cards.md) moves the tile and its radio to `OptionCard`. |

```tsx
// After: RadioField in standalone-plugins/state-machines/src/ui/inspector/fields.tsx (name = useId())
import { Label } from "@omnyo/shared-ui/label";
import { RadioGroup, RadioGroupItem } from "@omnyo/shared-ui/radio-group";

const legendId = useId();

<fieldset className="stm-field">
  <legend id={legendId} className="stm-field-label">{label}</legend>
  <RadioGroup aria-labelledby={legendId} value={value} disabled={disabled}
    onValueChange={(next) => onChange(next as Value)}>
    {options.map((option) => (
      <div key={option.value} className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1">
        <RadioGroupItem id={`${name}-${option.value}`} value={option.value} />
        <Label htmlFor={`${name}-${option.value}`} className="leading-4">{option.label}</Label>
        {option.hint === undefined ? null : (
          <span className="col-start-2 text-xs text-muted-foreground">{option.hint}</span>
        )}
      </div>
    ))}
  </RadioGroup>
</fieldset>
```

Delete the plugin CSS that drew the native look in the same commit (`.stm-option-list` to `.stm-option-hint`, `forms.css:186` to `:239`). Plugin CSS sits outside cascade layers, so a leftover `input` rule beats the item's classes.

`plugins/automations/src/connector-fields.tsx:275` (`type={spec.single ? "radio" : "checkbox"}`) is counted on [Checkboxes](checkboxes.md), which explains the split.

### B: a native range to `Slider`

```tsx
// Before: standalone-plugins/chime/app.tsx
<label className="chime-stack">
  <span>Master volume · {Math.round(config.volume * 100)}%</span>
  <input type="range" min="0" max="1" step="0.05" value={config.volume}
    onChange={(event) => {
      const volume = Number(event.target.value);
      updateConfig((current) => ({ ...current, volume }));
    }} />
</label>

// After
import { Slider } from "@omnyo/shared-ui/slider";

const volumeId = useId();
const percent = Math.round(config.volume * 100);

<div className="chime-stack">
  <span id={volumeId}>Master volume · {percent}%</span>
  <Slider
    aria-labelledby={volumeId}
    aria-valuetext={`${percent} percent`}
    min={0}
    max={1}
    step={0.05}
    value={[config.volume]}
    onValueChange={([volume]) => updateConfig((current) => ({ ...current, volume }))}
  />
</div>
```

The `label` becomes a `div`: the thumb is a `span`, not a labelable element. Chime saves on Save settings, so `onValueChange` is right; a slider that saves at once uses `onValueCommit`.

### C, D, E: file inputs to `FileDropZone`

| Native | `FileDropZone` |
| --- | --- |
| `accept` | `accept` (same string) |
| `multiple` | `multiple` with `files`, `onFilesSelect` and `onRemove` |
| `onChange={(e) => { const f = e.target.files?.[0]; … }}` | Single: `onFileSelect={(file) => …}`. Keep `{ name, size }` of the chosen file in state and pass it as `file`; pass `onClear` to show Remove. |
| `event.target.value = ""` to allow the same file twice | Delete. Set `file` back to `null` when the work is done. |
| `onDragOver`, `onDragLeave`, `onDrop` and a `dragging` flag on a box | Delete. The zone has its own drag state and checks the type. |
| The hidden input, its `ref` and the button that clicks it | Delete. The zone is the button. |
| `aria-label` on the input, a wrapping `label` | Put the words in `title` (for example `title="Drop a Slack export ZIP"`) and what is allowed in `hint`. The input takes its name from the zone. |
| Your own type or size error | `onFileReject={(message) => setError(message)}`; show it next to the zone. Use `maxBytes` for a size limit. |
| A spinner or disabled state while reading | `busy` |

```tsx
// After: plugins/team-chat/app/SlackImportView.tsx
import { FileDropZone, type ChosenFile } from "@/components/ui/file-drop-zone";

const [chosen, setChosen] = useState<ChosenFile | null>(null);

<FileDropZone
  title="Drop a Slack export ZIP"
  hint="ZIP from Slack's workspace export"
  accept=".zip,application/zip"
  file={chosen}
  busy={uploading}
  onFileSelect={(file) => {
    setChosen({ name: file.name, size: file.size });
    void handleZipFile(file);
  }}
  onClear={() => setChosen(null)}
  onFileReject={setError}
/>
```

Keep the upload progress under the zone. A drop on a whole dialog or page (variant E) is outside the zone. Keep it only if the surface had it before and say so in the hint; Report Bug's dialog drop and Skill Discovery's page drop stay, and the zone replaces the hidden input and the button that opened it.

### When the targets lack what a site needs

| Need | Do |
| --- | --- |
| Thumbnails of chosen images (Report Bug) | The zone lists names and sizes only. Add a thumbnail row to `FileDropZone` first, in its own commit with its catalog page, then migrate; until then Report Bug keeps its strip. See Open questions. |
| A small inline "Choose file" link rather than a zone (`NewMachine.tsx:915` inside a `details`) | No compact zone, and none is needed: `DESIGN.md` names `FileDropZone` for picking one file in a form. Use the zone inside the `details`. |
| A slider with marks or two thumbs | No. One thumb, no marks. |

## Leave alone

| Site | Why |
| --- | --- |
| `apps/app/src/components/promptbox/PromptBoxInternal.tsx:4464`, `plugins/team-chat/app/MessageComposer.tsx:1218`, `plugins/tasks/views/manage/new-task-dialog.tsx:755`, `plugins/tasks/views/detail/index.tsx:654`, `plugins/tasks/views/activity/task-activity.tsx:569` | Chat and comment attachments: a paperclip button and a hidden input. [Attachments](attachments.md) owns them. |
| `plugins/automations/workflow-setup.tsx:293` | A visually hidden (`sr-only`) file input inside a "Load from file" label that fills a text box; a button that opens the chooser fits it, not a drop zone. The `file-input` rule excludes the file, and a hand-listed site records it as left alone. The label's look is [focus-rings](focus-rings.md)' and [control-heights](control-heights.md)'. |
| `packages/shared-ui/src/components/ui/question-form.tsx:1038`, `file-drop-zone.tsx` | Shared code that already owns its input |
| `apps/app/src/lib/chat-file-drop.ts`, `apps/app/src/components/sidebar/useRailFolderDrop.ts` | Whole-surface drops: files on a reply box, a folder on the sidebar |
| Native radios in bordered tiles (`workflow-panel.tsx:1238`, `skill-inspector.tsx:270`, `NewMachine.tsx:833`), and `role="radio"` or `role="radiogroup"` built by hand (`MachineSettingsView.tsx:146`, `DecisionView.tsx:833`, `plugins/prompt-library/app.tsx:952`, `pack-explorer.tsx:775`, `canvas/components/editor.tsx:294`, `:312`, `plugins/tasks/views/manage/shared.tsx:54`) | [Option cards](option-cards.md), [Segmented controls](segmented-controls.md) and [App parts to share](app-parts-to-share.md) (colour swatches) |
| `apps/app/src/components/ui/sidebar.tsx:1151` | `[role="slider"]` is a selector, not a slider |
| `type="hidden"` inputs | Not UI |

## Check your work

- Run the tests of the files you touched, through the build queue:
  - `node scripts/build-queue.mjs --label other-native-inputs -- pnpm --filter omnyo-plugin-state-machines exec vitest run tests/ui/panel.test.tsx tests/ui/sentry-auto-solve-ui.test.tsx`
  - `node scripts/build-queue.mjs --label other-native-inputs -- pnpm --filter omnyo-plugin-automations exec vitest run --config vitest.config.ts src/profile-intake.test.tsx src/bot-profile.test.tsx`
  - `node scripts/build-queue.mjs --label other-native-inputs -- pnpm --filter omnyo-plugin-team-chat exec vitest run --config vitest.config.ts test/app.test.tsx`
  - `node scripts/build-queue.mjs --label other-native-inputs -- pnpm --filter omnyo-plugin-omnyo--report-bug exec vitest run tests/app.test.tsx`
  - `node scripts/build-queue.mjs --label other-native-inputs -- pnpm --filter omnyo-plugin-chime-local exec vitest run app.test.tsx`
  - Then the package's `typecheck` through the queue. Skill Discovery's tests (`test:library`, `test:pack` and the other `node --test` scripts) do not render the page: check its Import button and page drop by hand.
- Tests: radios keep `getByRole("radio", { name })`; read `aria-checked` or `toBeChecked()`, not `.checked`. The slider thumb is `getByRole("slider", { name })`; drive it with arrow keys, not `fireEvent.change`. The zone's input is named by the zone's text, so `getByLabelText("Omnyo profile package or Markdown role")` (`profile-intake.test.tsx:153`) must match the new `title`; `fireEvent.change(input, { target: { files } })` still works.
- Compare with the catalog: Components → Radio group (`components--radio-group--overview`), Slider (`components--slider--overview`), File drop zone (`components--file-drop-zone--overview`).
- Look at each: arrow keys move through radios and skip disabled ones; the slider's value text follows the thumb; drag a wrong file type onto the zone and read the message; Tab to the zone and press Space to open the chooser. Light and dark, a coarse pointer (44 px radio hit area, larger slider thumb), and forced colours.

## Inventory

Each native input carries its `type` on a line of its own. Attachment inputs are left to [Attachments](attachments.md), and radios in tiles to [Option cards](option-cards.md); the `native-radio` rule excludes those three files, none of which has another radio.

```inventory
{
  "rules": [
    {
      "id": "native-radio",
      "pattern": "\\btype=\"radio\"",
      "unless": "\\[type=",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/automations/workflow-panel.tsx",
        "standalone-plugins/skill-discovery/skill-inspector.tsx",
        "standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx"
      ],
      "note": "A native radio outside a tile. Move the set to `RadioGroup`. Radios in tiles are counted on option-cards."
    },
    {
      "id": "native-range",
      "pattern": "\\btype=\"range\"|\\brole=\"slider\"",
      "unless": "\\[(?:type|role)=",
      "fileTypes": ["tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "A native range or a hand-built slider. Move it to `Slider`."
    },
    {
      "id": "file-input",
      "pattern": "\\btype=\"file\"",
      "unless": "\\[type=",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/promptbox/PromptBoxInternal.tsx",
        "plugins/team-chat/app/MessageComposer.tsx",
        "plugins/tasks/views/manage/new-task-dialog.tsx",
        "plugins/tasks/views/detail/index.tsx",
        "plugins/tasks/views/activity/task-activity.tsx",
        "plugins/automations/workflow-setup.tsx"
      ],
      "note": "A file input outside the chat attachments. Move it to `FileDropZone`."
    }
  ],
  "sites": [
    { "file": "plugins/automations/workflow-setup.tsx", "symbol": "Load from file", "lines": [293], "leave": true, "note": "Left alone: a visually hidden file input inside a \"Load from file\" label that reads a small text file into a text box. A button that opens the chooser fits it, not a drop zone." },
    {"file": "plugins/inline-vis/interactive-reply.tsx", "symbol": "Colour picker", "lines": [155], "note": "Keep the dedicated colour picker.", "leave": true},
    {"file": "standalone-plugins/chat-topics/components/decision-inbox.tsx", "symbol": "Snooze date", "lines": [453], "note": "Keep the dedicated snooze date.", "leave": true}
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**11 matching lines in 11 files** (app 3 · standalone plugins 5 · plugins 3).

### `native-radio` — 2 lines in 2 files

A native radio outside a tile. Move the set to `RadioGroup`. Radios in tiles are counted on option-cards.

| File | Lines |
| --- | --- |
| [apps/app/src/components/settings/InterfaceDetailSetting.tsx](../../../apps/app/src/components/settings/InterfaceDetailSetting.tsx) | 51 |
| [standalone-plugins/state-machines/src/ui/inspector/fields.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/fields.tsx) | 211 |

### `native-range` — 4 lines in 4 files

A native range or a hand-built slider. Move it to `Slider`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/sidebar/RailIconSize.tsx](../../../apps/app/src/components/sidebar/RailIconSize.tsx) | 66 |
| [apps/app/src/components/thread/toc/ThreadTableOfContents.tsx](../../../apps/app/src/components/thread/toc/ThreadTableOfContents.tsx) | 867 |
| [plugins/inline-vis/interactive-reply.tsx](../../../plugins/inline-vis/interactive-reply.tsx) | 74 |
| [standalone-plugins/chime/app.tsx](../../../standalone-plugins/chime/app.tsx) | 359 |

### `file-input` — 5 lines in 5 files

A file input outside the chat attachments. Move it to `FileDropZone`.

| File | Lines |
| --- | --- |
| [plugins/automations/src/profile-intake.tsx](../../../plugins/automations/src/profile-intake.tsx) | 673 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 1211 |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 782 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 2344 |
| [standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx](../../../standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx) | 814 |

## Left alone on purpose

0 more sites match this family but stay as they are, for the reason in each rule, plus 3 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | `Load from file`, lines 293 | Left alone: a visually hidden file input inside a "Load from file" label that reads a small text file into a text box. A button that opens the chooser fits it, not a drop zone. |
| [plugins/inline-vis/interactive-reply.tsx](../../../plugins/inline-vis/interactive-reply.tsx) | `Colour picker`, lines 155 | Keep the dedicated colour picker. |
| [standalone-plugins/chat-topics/components/decision-inbox.tsx](../../../standalone-plugins/chat-topics/components/decision-inbox.tsx) | `Snooze date`, lines 453 | Keep the dedicated snooze date. |

<!-- inventory:end -->

## Open questions

- Report Bug shows thumbnails of the chosen screenshots (`report-bug/app.tsx:812`), and `FileDropZone` lists names and sizes only. Should the zone take a row renderer, or should Report Bug keep its strip beside a zone? **Until decided:** leave Report Bug's input and strip as they are.
