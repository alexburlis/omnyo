# Checkbox

Turn on any number of options, applied on save.

| | |
| --- | --- |
| Family | Fields |
| Modules | `checkbox` (with `Label` from `label`) |
| App import | `import { Checkbox } from "@omnyo/shared-ui/checkbox";` |
| Plugin import | `import { Checkbox } from "@/components/ui/checkbox";` Standalone plugins in this repository import `@omnyo/shared-ui/checkbox` and `@omnyo/shared-ui/label` like the app. A plugin built outside this repository installs [`checkbox.json`](../../../packages/plugin-registry/r/checkbox.json) (pulls in `focus-ring`, `icon`, `utils` and `@radix-ui/react-checkbox`) |
| Source | [`checkbox.tsx`](../../../packages/shared-ui/src/components/ui/checkbox.tsx), on Radix Checkbox 1.3.7 |
| Catalog | Components → Checkbox (`components--checkbox--overview`), example [`checkbox.tsx`](../../../apps/app/.ladle/catalog/examples/checkbox.tsx), page [`checkbox.stories.tsx`](../../../apps/app/src/components/ui/checkbox.stories.tsx) |
| Tests | No test of its own; Space and Return, the indeterminate-to-checked step and the hit area rely on Radix and the catalog. [`segmented-control.test.tsx:112`](../../../apps/app/src/components/ui/segmented-control.test.tsx) checks that `checked="indeterminate"` gives `aria-checked="mixed"` and the system accent classes. Screens test it through their own flows: [`OnboardingSpotlightStep.test.tsx`](../../../apps/app/src/components/onboarding/OnboardingSpotlightStep.test.tsx), [`InstallCliSkillsDialog.test.tsx`](../../../apps/app/src/components/settings/InstallCliSkillsDialog.test.tsx). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts) |

A 16 px square box with a 4 px radius. Checked and indeterminate fill it with the system accent and draw a check or a dash. Its hit area is 24 px with a mouse and 44 px on touch. It has no visible label of its own: put a [Label](text-field.md) after it. On 17 December 2026, 15 files import it: 5 in `apps/app/src`, 2 in `packages/shared-ui` (`mcp-elicitation-field`, `sidebar-visibility-customize`) and 8 in `plugins`, plus the plugin scaffold template in `packages/templates`.

## Use it for

- Any number of options, including none, that take effect when the person saves.
- A single yes that must be given before going on, such as agreeing to a warning.
- A parent that selects all of its children. It shows a dash when only some are chosen.

## Use something else when

| Situation | Use |
| --- | --- |
| A setting that applies the moment it is flipped | [Switch](switch.md) |
| Exactly one choice | [Radio group](radio-group.md) |
| Options that look like buttons and act at once | [Toggle group](toggle-group.md) |
| A tick beside a menu item | `DropdownMenuCheckboxItem` in [Dropdown menu](dropdown-menu.md) |
| A list of many options to search | [Command list](command.md) |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `Checkbox` | component (`forwardRef<HTMLButtonElement>`) | Radix `Checkbox.Root` with its `Indicator`, styled. `displayName` is Radix's, `"Checkbox"`. |

The Radix `Indicator` is built in and cannot be replaced: you cannot pass children.

## Props

All props go to Radix `Checkbox.Root`, which renders a `<button type="button" role="checkbox">`. Every `button` attribute passes through.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `checked` | `boolean \| "indeterminate"` | | Controlled value. `"indeterminate"` draws a dash and sets `aria-checked="mixed"`. |
| `defaultChecked` | `boolean \| "indeterminate"` | `false` | Uncontrolled starting value. |
| `onCheckedChange` | `(checked: boolean \| "indeterminate") => void` | | Called on every toggle. A click on an indeterminate box passes `true`. Compare with `next === true` when you store a boolean. |
| `disabled` | `boolean` | | Native `disabled`: no focus, no clicks, 50 % opacity. A `Label` placed after it dims to 70 %. |
| `required` | `boolean` | | Sets `aria-required`, and `required` on the hidden form input. |
| `name` | `string` | | Name of the hidden form input. |
| `value` | `string \| number \| readonly string[]` | `"on"` | Value the hidden form input submits when checked. |
| `form` | `string` | | Id of a form outside the box's own. |
| `id` | `string` | | Join to `<Label htmlFor>`. |
| `aria-label` | `string` | | Name it when there is no visible label, as in a table row. |
| `aria-describedby` | `string` | | Join a description or an error. |
| `aria-invalid` | `boolean` | | Draws a red border. |
| `asChild` | `boolean` | `false` | Radix Slot. Not used in the repo. |
| `className` | `string` | | Merged last. Use it for placement, such as `mt-0.5` to line up with a first line of text. |
| `ref` | `Ref<HTMLButtonElement>` | | The button. |

Inside a `<form>`, Radix also renders a hidden `<input type="checkbox" aria-hidden>` so the value submits, and a form reset puts the box back to its first value.

## Variants and sizes

There are no variants or sizes.

| | Mouse | Touch (`pointer: coarse`) |
| --- | --- | --- |
| Box | 16 px, 1 px border, 4 px radius (`rounded-sm`) | 16 px |
| Hit area (`after:` inset) | 24 px (4 px each side) | 44 px (14 px each side) |
| Check or dash | 14 px `Check` or `Minus` icon | 14 px |

The catalog puts 8 px (`gap-2`) between the box and its label. The hit area is an `::after` layer, so it overlaps the gap and takes no space.

## States

| State | How it looks | Driven by |
| --- | --- | --- |
| Unchecked | `border-input`, `shadow-xs`, no fill | `data-state="unchecked"` |
| Checked | Border and fill `--system-accent`, check in `--system-accent-foreground` | `data-state="checked"` |
| Indeterminate | As checked, with a dash | `data-state="indeterminate"` |
| Focus | 2 px outline in `ring` at 80 %, 2 px off the box | `:focus-visible` (`FOCUS_RING_CLASS`) |
| Disabled | 50 % opacity; the label after it 70 % | `disabled` |
| Invalid | `border-destructive` | `aria-invalid="true"` on the box |
| Hover, pressed | None | |
| Read-only, busy | None. There is no read-only box: use `disabled` and say why nearby, or show the value as text | |

The mark fades in and grows from 95 % to 100 % over 250 ms (`--motion-duration-base`) on `--motion-ease-snappy`; the fill changes over 250 ms. Under reduced motion only the fade runs. The system accent is the near-black ink in light mode, ink 50 % in dark mode, the person's macOS accent when `html[data-system-accent]` is set, and grey when the window is not focused.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab, Shift+Tab | Moves to the next or previous box. Each box is its own tab stop. |
| Space | Turns the focused box on or off. An indeterminate box turns on. |
| Return | Nothing. Radix prevents it, so it does not submit a form. |

- The box is a `checkbox` with `aria-checked` of `true`, `false` or `mixed`.
- Name it with a `<Label htmlFor>` or a wrapping `<label>`; both make the label text clickable. Use `aria-label` only when no text is shown.
- Wrap a set of boxes in `role="group"` with `aria-label` or `aria-labelledby`, as the catalog example does.
- Join an explanation with `aria-describedby`. An error goes in its place with `role="alert"`.
- In forced colors, a checked or indeterminate box fills with `Highlight` and its mark uses `HighlightText` (`theme.css`).

## Touch and phones

The box stays 16 px and its hit area grows to 44 px on any coarse pointer, tablets included, so neighbouring hit areas can overlap in dense rows. In the desktop app a disabled box shows the arrow cursor, not `not-allowed` (`platform-behavior.css`).

## Rules

- Do put the `Label` after the `Checkbox` as its sibling. Label's `peer-disabled` styles only work that way.
- Do keep the value in state and use `checked` and `onCheckedChange`. Store `next === true`.
- Do use `checked="indeterminate"` for a parent whose children are partly chosen. Pressing it turns all on.
- Do apply the choice on save. For a setting that applies at once, use a [Switch](switch.md).
- Do line the box up with the first line of a multi-line label with `className="mt-0.5"` or a `leading-4` label in a two-column grid.
- Don't draw a box with a `<span>` and an icon, or style `<input type="checkbox">` with `accent-*`.

## Tokens it uses

`--input` (border), `--system-accent` and `--system-accent-foreground` (checked fill and mark), `--destructive` (invalid border), `--ring` (focus), `--shadow-xs`, `--radius-sm` (4 px), `--motion-duration-base` (250 ms), `--motion-ease-snappy`, and `FOCUS_RING_CLASS` from `focus-ring`. See [Color](../foundations/color.md), [Focus](../foundations/focus.md), [Motion](../foundations/motion.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

Family [`checkboxes`](../migration/checkboxes.md) (new). Counts are from 17 December 2026 and leave out tests and stories.

Recognise them by a native checkbox or a hand-built `role="checkbox"`. Regex: `<input\b[^>]*type="checkbox"|role="checkbox"`. 63 native checkboxes in JSX: 4 in `apps/app/src`, 36 in `plugins` and 23 in `standalone-plugins`, plus one hand-built `role="checkbox"`.

| Where | Sites |
| --- | --- |
| `apps/app/src` | `dialogs/AddMachineDialog.tsx:561`, `git-diff/DiffReview.tsx:846`, `secondary-panel/NewTabContentSearch.tsx:435`, `thread/terminal/TerminalHandoff.tsx:232` |
| `plugins/automations` (18) | `bot-editor.tsx` (4), `src/bot-access-review.tsx` (4), `src/discovery/review.tsx` (4), `bot-home.tsx`, `src/bot-event-rule.tsx`, `src/luna-brief.tsx`, `workflow-panel.tsx:607` (`size-4 accent-foreground`), `workflow-research.tsx:497`, `workflow-setup.tsx:357` |
| `plugins/team-chat` (14) | `app/BotPanel.tsx` (7), `app/SlackImportView.tsx` (4), `app/ChatSidebar.tsx` (2), `app/MessageComposer.tsx` |
| Other plugins | `tasks/views/work/publication.tsx` (2), `memory/bot-learning-history.tsx`, `storage-retention/src/worktrees/app.tsx` |
| `standalone-plugins` | State Machines 10 (`NewMachine.tsx` 4 in `.stm-check` labels, `ContextEditor.tsx` 2, and one each in `ActiveWork`, `StartInstanceDialog`, `StateInspector`, `DecisionActions`), Chime 4, Chat Topics 3, Canvas 2, Skill Discovery 2, Workspace GitHub 2 (`bulk-merge.tsx:354` with `size-3.5 accent-current`, `investigation-entry.tsx`) |
| Hand-built | `plugins/tasks/views/manage/shared.tsx:79` `CheckboxField`: a `<button role="checkbox">` with a 14 px span box, `bg-primary` fill, a hover colour and no focus ring |

Leave alone: the task-list checkboxes inside the rich-text editors (`plugins/docs/app.tsx:500`, `plugins/tasks/editor/tasks-editor.tsx:91`), which Tiptap renders, and CSS selectors that only exclude checkboxes (`standalone-plugins/skill-discovery/app.css:709`, `standalone-plugins/report-bug/src/redacted-screenshot.ts:82`).

## Example

```tsx
import { useId, useState } from "react";
import { Checkbox } from "@omnyo/shared-ui/checkbox";
import { Label } from "@omnyo/shared-ui/label";

const OPTIONS = ["Chats", "Projects", "Machines", "Plugin settings"];

export function ExportOptions() {
  const id = useId();
  const [selected, setSelected] = useState(["Chats", "Projects"]);
  const all =
    selected.length === OPTIONS.length
      ? true
      : selected.length === 0
        ? false
        : "indeterminate";

  return (
    <div role="group" aria-label="Include in export" className="grid gap-2">
      <div className="flex items-center gap-2">
        <Checkbox
          id={`${id}-all`}
          checked={all}
          onCheckedChange={(next) => setSelected(next === true ? OPTIONS : [])}
        />
        <Label htmlFor={`${id}-all`}>Everything</Label>
      </div>
      {OPTIONS.map((option, index) => (
        <div key={option} className="ml-6 flex items-center gap-2">
          <Checkbox
            id={`${id}-${index}`}
            checked={selected.includes(option)}
            onCheckedChange={(next) =>
              setSelected((current) =>
                next === true
                  ? [...current, option]
                  : current.filter((item) => item !== option),
              )
            }
          />
          <Label htmlFor={`${id}-${index}`}>{option}</Label>
        </div>
      ))}
    </div>
  );
}
```

## Open questions

- Checkbox turns red only on its own `aria-invalid` (`checkbox.tsx:15`), while `RadioGroupItem` also turns red inside an ancestor with `aria-invalid` (`in-aria-invalid:`, `radio-group.tsx:30`). **Until decided:** in an invalid `role="group"` of checkboxes, put `aria-invalid` and `aria-describedby` on each `Checkbox`, not only on the group.
- The disabled box dims to 50 % (`checkbox.tsx:15`) and the `Label` after it to 70 % (`label.tsx:13`). **Until decided:** keep both as they are; don't override either opacity with `className`.
