# Text field

Take one line of text.

| | |
| --- | --- |
| Family | Fields |
| Modules | `input`, `label` |
| App import | `import { Input } from "@omnyo/shared-ui/input";` and `import { Label } from "@omnyo/shared-ui/label";` |
| Plugin import | `import { Input } from "@/components/ui/input";` and `import { Label } from "@/components/ui/label";` Standalone plugins in this repository import `@omnyo/shared-ui/input` and `@omnyo/shared-ui/label` like the app. A plugin built outside this repository installs [`input.json`](../../../packages/plugin-registry/r/input.json) (pulls in `coarse-pointer-sizing`, `focus-ring`, `motion`, `utils`) and [`label.json`](../../../packages/plugin-registry/r/label.json) (pulls in `utils` and `@radix-ui/react-label`) |
| Source | [`input.tsx`](../../../packages/shared-ui/src/components/ui/input.tsx), [`label.tsx`](../../../packages/shared-ui/src/components/ui/label.tsx) |
| Catalog | Components → Text field (`components--text-field--overview`), example [`text-field.tsx`](../../../apps/app/.ladle/catalog/examples/text-field.tsx), page [`text-field.stories.tsx`](../../../apps/app/src/components/ui/text-field.stories.tsx) |
| Tests | No render test. [`menu-metrics.test.ts`](../../../apps/app/src/components/ui/menu-metrics.test.ts) pins `COARSE_POINTER_INPUT_HEIGHT_CLASS`; [`coarse-pointer-font-size.test.ts`](../../../apps/app/src/components/ui/coarse-pointer-font-size.test.ts) pins 16 px field text on touch. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

A native `input` with the field border, focus ring, error and read-only looks built in, and a `label` for its name. The field is 28 px with a mouse and grows to 36 px on a tablet and 40 px on a phone. On 17 December 2026, 73 files import `Input` (26 in `apps/app/src`, 3 in `packages/shared-ui`, 38 in `plugins`, 6 in standalone plugins) and 3 import `Label` (see Hand-written labels).

## Use it for

- One line of free text: a name, a branch, a path, an address, a token.
- A value checked as it is typed or when the field loses focus.
- A value people may read and copy but not change: `readOnly`.
- Other single-line native types (`email`, `url`, `number`, `password`, `date`): pass `type`.

## Use something else when

| Situation | Use |
| --- | --- |
| Several lines | [Text area](textarea.md) |
| Filtering or searching a list next to the field | [Search field](search-field.md). Never an `Input` with an icon placed over it |
| Choosing from a known list | [Select](select.md) |
| Searching a long list and choosing with the keyboard | [Command list](command.md) |
| Renaming something where its name is shown | [Inline rename](inline-rename.md) |
| Renaming something with no name on screen | [Rename dialog](rename-dialog.md) |
| A number set by feel in a range | [Slider](slider.md) |
| A file | [File drop zone](file-drop-zone.md) |

## Exports

| Export | Module | Kind | Purpose |
| --- | --- | --- | --- |
| `Input` | `input` | component (`forwardRef<HTMLInputElement, ComponentProps<"input">>`) | The field. `displayName` is `"Input"`. |
| `Label` | `label` | component (`forwardRef` to Radix `Label.Root`, a `<label>`) | The field's name. `displayName` is `"Label"`. |

## Props

### `Input`

Every native `input` attribute passes through: `value`, `defaultValue`, `onChange`, `placeholder`, `name`, `required`, `pattern`, `min`, `max`, `maxLength`, `inputMode`, `enterKeyHint`, `spellCheck`, `aria-*`, `data-*`, `ref`. There is no size or variant prop; `size` is the native width in characters.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `type` | native input type | none (a text field) | Passed through. File inputs get borderless 13 px medium "Choose file" text. |
| `autoComplete` | `string` | `"off"` | Input sets it before your props, so pass `autoComplete="email"`, `"username"` or `"one-time-code"` to turn the browser's help back on. |
| `aria-invalid` | `boolean` | | Red border; red focus outline. |
| `readOnly` | `boolean` | | Recessed fill and a faint edge; the text keeps full contrast. |
| `disabled` | `boolean` | | 50 % opacity and a not-allowed cursor (the arrow on desktop). |
| `aria-describedby` | `string` | | Joins the help text or the error to the field. |
| `className` | `string` | | Merged last with `cn`. See Rules for what it may change. |

### `Label`

Radix Label 2.1 (`@radix-ui/react-label`). Every native `label` attribute passes through, plus `asChild`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `htmlFor` | `string` | | The `id` of the field it names. Clicking the label focuses the field (or toggles a [Checkbox](checkbox.md)). |
| `asChild` | `boolean` | `false` | Render the label's styles and behaviour on your child. |
| `className` | `string` | | Merged last with `cn`. |
| `children` | `ReactNode` | | The name. |

Radix stops a double-click on the label from selecting its text, unless the click lands on a `button`, `input`, `select` or `textarea` inside it.

## Variants and sizes

One look. Sizes follow the pointer and the width (`COARSE_POINTER_INPUT_HEIGHT_CLASS`, `COARSE_POINTER_TEXT_BASE_CLASS`):

| | Mouse | Tablet (touch, 768 px and wider) | Phone (touch, under 768 px) |
| --- | --- | --- | --- |
| Height | 28 px (`h-7`) | 36 px (`pointer-coarse:h-9`) | 40 px (`max-md:pointer-coarse:h-10`) |
| Side padding | 8 px | 12 px | 12 px |
| Top and bottom padding | 4 px | 4 px | 4 px |
| Text | 13 px (`text-sm`) | 16 px (`pointer-coarse:text-base`) | 16 px |
| Label text | 13 px, weight 500, line height 1 | 13 px | 15 px |

The catalog's Sizes facts give 14 px text with a mouse (`apps/app/src/components/ui/text-field.stories.tsx:156`). The field is `text-sm`, which is 13 px at the default text size (`--text-sm: 0.8125rem` in `theme.css`), so go by 13 px.

Shared: full width (`w-full`), 1 px `border-input`, transparent background, radius 6 px (`rounded-md`), placeholder in `text-muted-foreground`. On every touch screen `theme.css` also holds field text at 16 px or more, so iOS does not zoom into the field.

## States

| State | How it looks | Driven by |
| --- | --- | --- |
| Rest | 1 px `border-input`, no fill | |
| Hover | None. Colours still ease over `--motion-duration-fast` (`CONTROL_HOVER_TRANSITION`) | |
| Focus | Border turns `border-ring`; a 2 px outline in `ring` at 35 % sits on the edge (offset 0). Text fields match `:focus-visible` for mouse focus too | `:focus-visible` (`FIELD_FOCUS_RING_CLASS`) |
| Filled | The text in `text-foreground` | |
| Invalid | `border-destructive`; while focused the border stays red and the outline is `destructive` at 35 % | `aria-invalid="true"` (`FIELD_INVALID_CLASS`) |
| Read-only | `bg-surface-recessed` and `border-border-hairline`; the text keeps its contrast because people copy it | the `readonly` attribute (`FIELD_READ_ONLY_CLASS`). It does not match a disabled field |
| Disabled | 50 % opacity, not-allowed cursor. A `Label` above it does not dim | `disabled` |
| Busy | None. Use [Search field](search-field.md)'s `busy`, or a spinner beside the field | |

Help and error text sit under the field: help in `text-xs text-muted-foreground`, the error in `text-xs text-destructive-text` with `role="alert"`, in place of the help, under the same `id`.

`prefers-contrast: more` darkens `--input` to ink 55 % (light) and 60 % (dark). In forced colours `--ring` is `Highlight`.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab, Shift+Tab | Moves focus to the field. Browsers select its text. |
| Return | Submits the form around the field, if there is one. |
| Esc | Nothing in the field. In a dialog, Esc closes the dialog. |

- Name every field: `Label htmlFor` pointing at the field's `id`, or `aria-label` when a heading beside it already names it.
- Join help and error text with `aria-describedby`, and set `aria-invalid` when the value is wrong. Screen readers then read the message with the field.
- Use `required` for a required field; the browser sets the required state.

## Touch and phones

The field is 36 px on a tablet and 40 px on a phone, with 12 px side padding and 16 px text. `theme.css` sets `touch-action: manipulation` on inputs and labels, so a tap does not wait for a double-tap zoom. The mobile app (`apps/mobile`) cannot use it.

## Rules

- Do give every field a `Label` or an `aria-label`.
- Do show errors with `aria-invalid` and `aria-describedby`. Don't add `border-destructive` or `ring-destructive` classes.
- Do use `readOnly` for a value people only read and copy, and `disabled` for a field that will work later.
- Do pass `autoComplete` when the browser should help (email, username, one-time code).
- `className` may set width (`w-44`, `flex-1`, `min-w-0`, `max-w-*`, `basis-*`), `font-mono`, `tabular-nums` and text alignment.
- `className` must not change height (`h-*`, `min-h-*`), padding, text size, radius, border colour, background or focus ring. A field on a tinted surface belongs in a [Search field](search-field.md) `surface` or a new Input option, not a class.
- Don't add `focus-visible:ring-*` or `focus-visible:ring-0`: the field draws focus with an outline, and ring classes in shared code fail `design-tokens.test.ts`.
- Don't put an icon over an Input; use [Search field](search-field.md).

## Tokens it uses

`border-input`, `border-ring`, `ring` (35 %), `destructive` (border and 35 % outline), `border-border-hairline`, `bg-surface-recessed`, `text-muted-foreground` (placeholder and help line), `text-foreground`, `text-destructive-text` and `text-xs` (the error and help lines you add), `--radius-md`, `text-sm`, `text-base`, `--motion-duration-fast`. Class modules: `FIELD_FOCUS_RING_CLASS`, `FIELD_INVALID_CLASS` and `FIELD_READ_ONLY_CLASS` from `focus-ring`; `COARSE_POINTER_INPUT_HEIGHT_CLASS` and `COARSE_POINTER_TEXT_BASE_CLASS` from `coarse-pointer-sizing`; `CONTROL_HOVER_TRANSITION` from `motion`. Label: `text-sm`, `font-medium`. See [Color](../foundations/color.md), [Type](../foundations/type.md), [States](../foundations/states.md), [Focus](../foundations/focus.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

Counts are from 17 December 2026 and leave out tests and stories.

**Raw fields.** Family [`text-fields`](../migration/text-fields.md). A raw `<input>` (no type, or `text`, `number`, `url`, `date`, `datetime-local`, `time`) with its own `rounded-md border border-input|border-border bg-background px-2` classes, often from a local `field`, `control` or `input` string with `focus-visible:outline-2 focus-visible:outline-foreground` and `min-h-11` for touch. Regex for the class strings: `^(?:export )?const (?:field|control|input|area)\s*=\s*$|"[^"]*\brounded-md border(?: border-(?:input|border))? bg-background px-[23]\b`. The regex finds the class strings (44 lines on 17 December 2026, a few of them `<select>` classes). Counting raw text-like `<input>` elements (not checkbox, radio, file, range, hidden or color): 3 field-like ones in `apps/app/src` (the other 6 are the palette, find bar, address bar and dock search), 24 in `plugins` outside the wireframe fixtures, and 90 in standalone plugins, most styled from their own CSS.

| Site | What it does |
| --- | --- |
| `apps/app/src/components/onboarding/OnboardingViews.tsx:769` | `h-8 rounded-md border border-input bg-background px-2.5 font-mono text-xs` |
| `apps/app/src/components/git-diff/DiffReview.tsx:65` (`field`), used at `:778`, `:789` | Number fields with `min-h-7 pointer-coarse:min-h-11 ... text-xs` |
| `plugins/automations/bot-editor.tsx:59`, `src/bot-event-rule.tsx:520`, `src/bot-upkeep-view.tsx:29` | `field`, `input` and `control` strings for raw inputs |
| `plugins/team-chat/app/BotPanel.tsx:28` | `field` string, used on inputs at `:630`, `:1063`, `:1147` |
| `plugins/tasks/views/detail/rail.tsx:216`, `views/manage/new-task-dialog.tsx:695` | Date inputs, `h-7 rounded-md border border-input`; the dialog one adds `focus:ring-1 focus:ring-ring`, the rail one has no focus style |
| `plugins/storage-retention/managed-panel.tsx:457`, `plugins/monaco-editor/components/FileTreePanel.tsx:159`, `plugins/team-chat/app/ChannelTimeline.tsx:1002` | Number, rename and inline fields with their own fills |
| `standalone-plugins/workspace-github/components/investigation-entry.tsx:23` | `field` string |
| `standalone-plugins/state-machines` (`.stm-input`, about 22 fields), `standalone-plugins/sentry/src/ui/style.css` (`:where(.sentry-panel) :is(input, select, textarea)`, 20 inputs), `standalone-plugins/canvas` (`.cnv-input`, 16), `standalone-plugins/skill-discovery` (14), `standalone-plugins/chat-topics` (`.ctf-input`, `.ct-tags-input`, 8), `standalone-plugins/workdesk` (4), `standalone-plugins/workspace-github` (4), `standalone-plugins/branch-tree/app.tsx:316` | Fields styled from plugin CSS |

**Error drawn with classes.** Family [`text-fields`](../migration/text-fields.md). `border-destructive` with `ring-1 ring-destructive` or `focus-visible:ring-destructive` on an `Input` that already sets `aria-invalid`: `apps/app/src/components/settings/GeneralSettingsPage.tsx:146`, `plugins/connect/app.tsx:517`, `plugins/omnyo-account/app.tsx:434`, `plugins/tasks/views/manage/new-project-dialog.tsx:214`. Delete the classes.

**Resized Inputs.** Family [`control-heights`](../migration/control-heights.md). `<Input className="h-8 … text-xs">`, `h-7 text-xs` or `min-h-11`. The 28 px mouse height changes but the touch heights stay, and `min-h-11` makes a 44 px field with a mouse. Counting whole `<Input>` tags whose `className` sets a height or `text-xs` on 17 December 2026: 15 in `apps/app/src` (`MachineAccessSettings.tsx:429`, `PluginSettings.tsx:271`, `:318`, `AddPluginDialog.tsx:360`, `MarketplacesSettingsSection.tsx:189`, `:197`, `ContinueInOwnChatBar.tsx:319`, `ThreadContinueControl.tsx:511`, `ProjectMachineSetupDialog.tsx:233`, `RemotePathBrowser.tsx:654`, `OnboardingViews.tsx:1697`, `GeneralSettingsPage.tsx:146`, and three search boxes that belong to [Search field](search-field.md): `ThreadStorageSection.tsx:253` at 20 px, `ModelReasoningPicker.tsx:2070`, `GitDiffToolbar.tsx:169`), 2 in `packages/shared-ui` (the search boxes in `branch-picker-primitives.tsx:163` and `resource/toolbar.tsx:226`), and 30 in plugins: 14 `min-h-11` fields in `plugins/automations` (`src/webhook-fields.tsx` 8 from `:110` to `:344`, `src/bot-access-review.tsx` 4 from `:607` to `:1189`, `src/connector-fields.tsx:248`, `:309`), 7 in `plugins/tasks` (`views/manage/manage-panel.tsx:89`, `:660`, `new-project-dialog.tsx:195`, `:214`, `:268`, `preset-dialog.tsx:207`, `:277`), 6 in `plugins/team-chat` (`app.tsx:1498`, `:1504`, `app/ChatSidebar.tsx:1401`, `:1482`, `app/SlackImportView.tsx:1662`, `:1758`), `plugins/chat-importer/src/ui/ChatImportPanel.tsx:463`, `plugins/storage-retention/app.tsx:2215` and the `plugins/docs/app.tsx:1855` search box.

**Hand-written labels.** Family [`text-fields`](../migration/text-fields.md). A raw `<label htmlFor>` with `text-sm font-medium` or `text-xs font-medium`. The app imports `Label` nowhere; the shared `mcp-elicitation-field.tsx` and two plugins do (`plugins/secrets`, `plugins/scheduled-send`). Regex: `<label\b[^>]*className="[^"]*\bfont-(?:medium|semibold)` (single-line; multi-line tags need a JSX-aware search). 19 such labels in all (2 in `apps/app/src`, 8 in `plugins`, 9 in standalone plugins), 13 of them with `htmlFor`, for example `apps/app/src/components/machines/MoveServerDialog.tsx:369`, `apps/app/src/components/plugin/management/AddPluginDialog.tsx:354`, `plugins/automations/workflow-setup.tsx:375`, `standalone-plugins/report-bug/app.tsx:781`, `standalone-plugins/workspace-github/app.tsx:378`, `standalone-plugins/state-machines/src/ui/primitives.tsx:228`.

Leave alone: the command palette's input band (`PALETTE_INPUT_CLASS` in `apps/app/src/components/commands/PaletteInputBand.tsx`, part of [Command list](command.md)), the browser address bar (`BrowserTabContent.tsx:266`), borderless title and rename inputs that sit in their own frame (`plugins/tasks/views/manage/new-task-dialog.tsx:512`, `InlineRenameEditor`), and fixtures in `plugins/plugin-api-docs/src/wireframes.tsx`. A wrapping `<label>` with no weight around a checkbox is a [Checkbox](checkbox.md) migration, not this one.

## Example

```tsx
import { useId, useState } from "react";
import { Input } from "@omnyo/shared-ui/input";
import { Label } from "@omnyo/shared-ui/label";

export function BranchField() {
  const id = useId();
  const messageId = `${id}-message`;
  const [branch, setBranch] = useState("feat/design-system-library");
  const hasSpace = /\s/.test(branch);

  return (
    <div className="flex w-full max-w-sm flex-col gap-1.5">
      <Label htmlFor={id}>Branch name</Label>
      <Input
        id={id}
        value={branch}
        aria-invalid={hasSpace}
        aria-describedby={messageId}
        onChange={(event) => setBranch(event.target.value)}
      />
      {hasSpace ? (
        <p id={messageId} role="alert" className="text-xs text-destructive-text">
          A branch name cannot contain spaces.
        </p>
      ) : (
        <p id={messageId} className="text-xs text-muted-foreground">
          Name the branch after the change it holds.
        </p>
      )}
    </div>
  );
}
```

## Open questions

- `DESIGN.md` says "Fields and segmented tracks are 28 px or 24 px small", but `Input` has no small size, and 24 `Input` call sites set a 32 px `h-8` that is on no ladder. **Until decided:** use the 28 px field and drop `h-7`, `h-8` and `text-xs`, as recipe E in [Control heights](../migration/control-heights.md) says.
- `Label` dims with `peer-disabled:` (`label.tsx:13`) only when it follows an element with the `peer` class, and `Input` has none, so a `Label` above a disabled `Input` stays at full strength. **Until decided:** leave it, and say why the field is off in its help text.
- The app writes raw `<label>` elements and imports `Label` in no file. **Until decided:** keep raw labels with their classes in existing code, as the [`text-fields`](../migration/text-fields.md) playbook says; new fields use `Label` or `aria-label`, as the Rules ask.
