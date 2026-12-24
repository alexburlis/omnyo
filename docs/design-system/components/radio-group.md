# Radio group

Choose one option when each needs an explanation.

| | |
| --- | --- |
| Family | Fields |
| Modules | `radio-group` (with `Label` from `label`) |
| App import | `import { RadioGroup, RadioGroupItem } from "@omnyo/shared-ui/radio-group";` |
| Plugin import | `import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";` Standalone plugins in this repository import `@omnyo/shared-ui/radio-group` and `@omnyo/shared-ui/label` like the app. A plugin built outside this repository installs [`radio-group.json`](../../../packages/plugin-registry/r/radio-group.json) (pulls in `focus-ring`, `utils` and `@radix-ui/react-radio-group`) |
| Source | [`radio-group.tsx`](../../../packages/shared-ui/src/components/ui/radio-group.tsx), on Radix Radio Group 1.4.3 (arrow keys from Radix Roving Focus 1.1.15) |
| Catalog | Components → Radio group (`components--radio-group--overview`), example [`radio-group.tsx`](../../../apps/app/.ladle/catalog/examples/radio-group.tsx), page [`radio-group.stories.tsx`](../../../apps/app/src/components/ui/radio-group.stories.tsx) |
| Tests | No test of its own. [`segmented-control.test.tsx:112`](../../../apps/app/src/components/ui/segmented-control.test.tsx) checks that the dot uses `bg-(--system-accent-foreground)`. [`SharePopover.test.tsx`](../../../apps/app/src/components/sharing/SharePopover.test.tsx) drives it through the share visibility choice. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts) |

A column of 16 px circles, one per option, with a Label after each. The chosen circle fills with the system accent and shows a 6 px dot. Arrow keys move between options and choose as they go. On 17 December 2026, 8 files import it: 4 in `apps/app/src` (`SharePopover`, `BrowserImportDialog`, `MachineAccessSettings`, `ProjectMachineSetupDialog`), `mcp-elicitation-field` in `packages/shared-ui`, `plugins/account-pool`, `plugins/keep-awake` and Canvas's `share.tsx`.

## Use it for

- Exactly one of two to five options, when each needs a line of explanation.
- A choice that takes effect when the person saves.

## Use something else when

| Situation | Use |
| --- | --- |
| Any number of options | [Checkbox](checkbox.md) |
| One setting that is on or off | [Switch](switch.md) |
| Choosing a view or mode | [Segmented control](segmented-control.md) |
| Six or more options | [Select](select.md) |
| Answering an agent's question | [Question form](question-form.md) |
| A radio choice inside a menu | `DropdownMenuRadioGroup` in [Dropdown menu](dropdown-menu.md) |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `RadioGroup` | component (`forwardRef<HTMLDivElement>`) | Radix `RadioGroup.Root`: holds the value, names the group and runs the arrow keys. A `grid` with 8 px gaps. `displayName` `"RadioGroup"`. |
| `RadioGroupItem` | component (`forwardRef<HTMLButtonElement>`) | Radix `RadioGroup.Item` with its `Indicator` and dot built in. `displayName` `"RadioGroupItem"`. |

`RadioGroupItem` sets its own children, so anything you pass as children is dropped.

## Props

`RadioGroup` renders a `<div role="radiogroup">`. Every `div` attribute passes through.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `value` | `string \| null` | | Controlled value. `null` or a value no item has means none is chosen. |
| `defaultValue` | `string` | | Uncontrolled starting value. None chosen when absent. |
| `onValueChange` | `(value: string) => void` | | Called when an option is chosen. The type is `string`: narrow it to your union, as `MachineAccessSettings.tsx:890` does. |
| `disabled` | `boolean` | `false` | Disables every item and sets `data-disabled` on the group. |
| `required` | `boolean` | `false` | Sets `aria-required` on the group and `required` on the hidden form inputs. |
| `name` | `string` | | Name of the hidden form inputs. |
| `form` | `string` | | Id of a form outside the group's own. |
| `orientation` | `"horizontal" \| "vertical"` | none | Sets `aria-orientation`. `"vertical"` ignores Left and Right; `"horizontal"` ignores Up and Down. Without it, all four arrows work. |
| `dir` | `"ltr" \| "rtl"` | from `DirectionProvider`, else `"ltr"` | In `"rtl"`, Left and Right swap. |
| `loop` | `boolean` | `true` | Arrow keys wrap from the last option to the first. |
| `aria-label`, `aria-labelledby` | `string` | | Name the group. One is needed. |
| `aria-describedby` | `string` | | Join an error or a note about the whole group. |
| `aria-invalid` | `boolean` | | Draws a red border on every item. |
| `asChild` | `boolean` | `false` | Radix Slot. Not used in the repo. |
| `className` | `string` | | Merged after `grid gap-2`. Call sites change the gap (`gap-1.5`, `gap-2.5`). |
| `ref` | `Ref<HTMLDivElement>` | | The group. |

`RadioGroupItem` renders a `<button type="button" role="radio">`. Every `button` attribute passes through.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `value` | `string` | required | The value this option stands for. |
| `disabled` | `boolean` | | Disables this option. Arrow keys skip it. |
| `id` | `string` | | Join to `<Label htmlFor>`. |
| `aria-describedby` | `string` | | Join the option's explanation. |
| `aria-invalid` | `boolean` | | Red border on this option only. |
| `className` | `string` | | Merged last. Use it for placement, such as `mt-0.5`. |
| `ref` | `Ref<HTMLButtonElement>` | | The circle. |

Inside a `<form>`, Radix renders a hidden radio input per item so the value submits, and a form reset puts the group back to its first value.

## Variants and sizes

There are no variants or sizes.

| | Mouse | Touch (`pointer: coarse`) |
| --- | --- | --- |
| Circle | 16 px, 1 px border | 16 px |
| Hit area (`after:` inset) | 24 px (4 px each side) | 44 px (14 px each side) |
| Dot | 6 px (`size-1.5`) | 6 px |
| Gap between options | 8 px (`gap-2`) | 8 px |

The catalog example sets each option as a two-column grid, `grid-cols-[auto_1fr] gap-x-2 gap-y-1`, with the Label at `leading-4` beside the circle and the explanation (`text-xs text-muted-foreground`) under the Label in the second column.

## States

| State | How it looks | Driven by |
| --- | --- | --- |
| Unchosen | `border-input`, `shadow-xs`, no fill | `data-state="unchecked"` |
| Chosen | Border and fill `--system-accent`, dot in `--system-accent-foreground` | `data-state="checked"` |
| None chosen | Every circle empty | No `value` or `defaultValue` |
| Focus | 2 px outline in `ring` at 80 %, 2 px off the circle | `:focus-visible` (`FOCUS_RING_CLASS`) |
| Disabled | 50 % opacity on the circle. The Label does not dim (see [Open questions](#open-questions)). | `disabled` on the item or the group |
| Invalid | `border-destructive` | `aria-invalid="true"` on the item, or on the group or any ancestor (`in-aria-invalid:`) |
| Hover, pressed | None | |
| Read-only, busy | None. Use `disabled` on the group and say why nearby | |

The fill and dot change together over `--motion-duration-toggle` (140 ms). The dot fades in and grows from 95% to 100% on `--motion-ease-snappy`. Reduce Motion keeps the fade and skips the scale change. Once an option is chosen, the group cannot go back to none. The system accent is the near-black ink in light mode, ink 50 % in dark mode, the person's macOS accent when `html[data-system-accent]` is set, and grey when the window is not focused.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | Enters the group at the chosen option, or at the first one if none is chosen. A second Tab leaves the group. |
| Up, Left | Moves to the previous option and chooses it. |
| Down, Right | Moves to the next option and chooses it. Past the last, back to the first while `loop` is on. |
| Home, Page Up | Moves to the first option without choosing it. |
| End, Page Down | Moves to the last option without choosing it. The catalog's Keyboard table lists only the arrows, Tab, Space and Return; these four come from Radix. |
| Space | Chooses the focused option. |
| Return | Nothing. Radix prevents it, so it does not submit a form. |

- Arrow keys with Command, Control, Option or Shift held do nothing. Disabled options are skipped.
- The group is a `radiogroup` with `aria-required`; each option is a `radio` with `aria-checked`.
- Name the group with `aria-label` or `aria-labelledby`, give each option a `<Label htmlFor>`, and join its explanation with `aria-describedby`.
- For an error, set `aria-invalid` on the group and join the message to it with `aria-describedby`; give the message `role="alert"`.
- In forced colors, the chosen circle fills with `Highlight` and its dot with `HighlightText` (`theme.css`).

## Touch and phones

The circle stays 16 px and its hit area grows to 44 px on any coarse pointer, tablets included. In the desktop app a disabled option shows the arrow cursor, not `not-allowed` (`platform-behavior.css`).

## Rules

- Do keep to two to five options, each with a short Label and the detail in a line under it.
- Do name the group. Never leave a `RadioGroup` without `aria-label` or `aria-labelledby`.
- Do put the Label after the item, joined by `htmlFor`. A wrapping `<label>` also works (`SharePopover.tsx:532`).
- Don't use a native `<input type="radio">` with `accent-*`, or draw a circle with a `<span>`.
- Don't pass children to `RadioGroupItem`.

## Tokens it uses

`--input` (border), `--system-accent` and `--system-accent-foreground` (fill and dot), `--destructive` (invalid border), `--ring` (focus), `--shadow-xs`, `--motion-duration-toggle` (140 ms), `--motion-ease-snappy`, and `FOCUS_RING_CLASS` from `focus-ring`. See [Color](../foundations/color.md), [Focus](../foundations/focus.md), [Motion](../foundations/motion.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

Family [`other-native-inputs`](../migration/other-native-inputs.md) (new). Counts are from 17 December 2026 and leave out tests and stories.

Recognise them by a native radio input, usually inside a `<label>` card. Regex: `<input\b[^>]*type="radio"`. 4 sites, all in plugins.

| Site | What it does |
| --- | --- |
| `plugins/automations/workflow-panel.tsx:1237` | Native radio with `size-4 shrink-0 accent-foreground` inside a bordered `<label>` card, in a two-column grid |
| `standalone-plugins/skill-discovery/skill-inspector.tsx:269` | Native radio in a `.sd-source-card` label, inside `<fieldset class="sd-source-set">` |
| `standalone-plugins/state-machines/src/ui/inspector/fields.tsx:210` | Native radio in a `.stm-option` label with a hint line, inside a `<fieldset>` with a `<legend>` |
| `standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx:832` | Native radio in a `.stm-choice-card` label with a title and body |

Hand-built `role="radiogroup"` code that belongs to other families:

| Site | Family |
| --- | --- |
| `apps/app/src/views/MachineSettingsView.tsx:146` `PermissionLimitCards`: `<button role="radio">` with its own 16 px circle and 8 px `bg-foreground` dot, no arrow keys | This component, by the [`option-cards`](../migration/option-cards.md#radio-rows-to-radiogroup-now) playbook's "Radio rows, to `RadioGroup` now" recipe: one choice among options that each have an explanation |
| `apps/app/src/components/thread/decision-view/DecisionView.tsx:833`: option cards with their own arrow-key handler | [`option-cards`](../migration/option-cards.md) |
| `standalone-plugins/canvas/components/editor.tsx:312` (`.cnv-segmented`), `standalone-plugins/skill-discovery/pack-explorer.tsx:775` (`.sd-dest-segment`), `plugins/prompt-library/app.tsx:952` | [`segmented-controls`](../migration/segmented-controls.md) |

Leave alone: the colour swatch pickers (`plugins/tasks/views/manage/shared.tsx:45` `ColorSwatchPicker`, `standalone-plugins/canvas/components/editor.tsx:294` "Island accent"), which are `role="radio"` swatches and have no shared component (see Open questions), and the radio groups inside `SegmentedControl` and `DropdownMenuRadioGroup` in `packages/shared-ui`.

## Example

```tsx
import { useId, useState } from "react";
import { Label } from "@omnyo/shared-ui/label";
import { RadioGroup, RadioGroupItem } from "@omnyo/shared-ui/radio-group";

const OPTIONS = [
  { value: "this-mac", label: "This Mac", description: "Runs in a worktree on this computer." },
  { value: "studio", label: "Studio server", description: "Runs on the machine in the office." },
  { value: "ask", label: "Ask each time", description: "Pick a machine when you start a chat." },
];

export function RunLocation() {
  const id = useId();
  const [value, setValue] = useState("this-mac");

  return (
    <div className="flex max-w-xs flex-col gap-2">
      <p id={`${id}-title`} className="text-sm font-medium">
        Run new chats on
      </p>
      <RadioGroup value={value} onValueChange={setValue} aria-labelledby={`${id}-title`}>
        {OPTIONS.map((option) => (
          <div key={option.value} className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1">
            <RadioGroupItem
              id={`${id}-${option.value}`}
              value={option.value}
              aria-describedby={`${id}-${option.value}-description`}
            />
            <Label htmlFor={`${id}-${option.value}`} className="leading-4">
              {option.label}
            </Label>
            <p
              id={`${id}-${option.value}-description`}
              className="col-start-2 text-xs text-muted-foreground"
            >
              {option.description}
            </p>
          </div>
        ))}
      </RadioGroup>
    </div>
  );
}
```

## Open questions

- `RadioGroupItem` has no `peer` class (`radio-group.tsx:30`), so `Label`'s `peer-disabled:` styles never apply and a disabled option's Label stays at full strength, while `Checkbox` has `peer` and its Label dims to 70 %. **Until decided:** leave the Label as it is; don't dim it or add `peer` through `className`.
- `RadioGroupItem` turns red from an ancestor's `aria-invalid` (`in-aria-invalid:`, `radio-group.tsx:30`); `Checkbox` only from its own. **Until decided:** on a radio group put `aria-invalid` on the group, as [Keyboard and screen readers](#keyboard-and-screen-readers) says; on checkboxes put it on each box (see [Checkbox](checkbox.md)).
- The two colour swatch pickers (`plugins/tasks/views/manage/shared.tsx:45`, `standalone-plugins/canvas/components/editor.tsx:294`) are `role="radiogroup"` without arrow keys, every swatch its own tab stop, and there is no shared swatch picker yet. **Until decided:** leave both until `ColorSwatchPicker` lands ([migration/app-parts-to-share.md](../migration/app-parts-to-share.md#colour-swatch-picker)); don't move them onto `RadioGroup` with custom items.
