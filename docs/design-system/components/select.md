# Select

Choose one of a known list in a form.

| | |
| --- | --- |
| Family | Pickers |
| Modules | `select` |
| App import | `import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@omnyo/shared-ui/select";` |
| Plugin import | `import { Select, … } from "@/components/ui/select";` Standalone plugins install [`packages/plugin-registry/r/select.json`](../../../packages/plugin-registry/r/select.json) (needs `@radix-ui/react-select` and `@omnyo/coarse-pointer-sizing`, `@omnyo/focus-ring`, `@omnyo/icon`, `@omnyo/menu-styles`, `@omnyo/motion`, `@omnyo/overlay-trigger`, `@omnyo/portal-scope`, `@omnyo/responsive-overlay`, `@omnyo/utils`). Standalone plugins inside this repo list `@omnyo/shared-ui` as a workspace dependency and import `@omnyo/shared-ui/select` like the app. |
| Source | [`select.tsx`](../../../packages/shared-ui/src/components/ui/select.tsx), built on Radix Select 2.3.3 (`@radix-ui/react-select`). On a phone it draws its own list in [`responsive-overlay.tsx`](../../../packages/shared-ui/src/components/ui/responsive-overlay.tsx)'s bottom sheet. |
| Catalog | Components → Select (`components--select--overview`), example [`select.tsx`](../../../apps/app/.ladle/catalog/examples/select.tsx), page [`select.stories.tsx`](../../../apps/app/src/components/ui/select.stories.tsx) |
| Tests | [`select.test.tsx`](../../../apps/app/src/components/ui/select.test.tsx) (phone sheet inside a phone dialog: dismissal, choosing, keyboard, typeahead, value ownership; the desktop list stays floating). Also [`segmented-control.test.tsx`](../../../apps/app/src/components/ui/segmented-control.test.tsx), [`responsive-overlay.test.tsx`](../../../apps/app/src/components/ui/responsive-overlay.test.tsx) and [`portal-scope.test.tsx`](../../../apps/app/src/lib/portal-scope.test.tsx). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts). |

## Use it for

- Choosing one value from a short, fixed list in a form, such as a machine, a provider or a permission ([`SharePopover.tsx:613`](../../../apps/app/src/components/sharing/SharePopover.tsx), [`ContinueInOwnChatBar.tsx:335`](../../../apps/app/src/components/sharing/ContinueInOwnChatBar.tsx), [`plugins/chat-importer/src/ui/ChatImportPanel.tsx:490`](../../../plugins/chat-importer/src/ui/ChatImportPanel.tsx)).
- A list where each choice is a word or two.

## Use something else when

- The list is long enough to need a search box: [Command](command.md).
- There are two to five views or modes, all worth showing at once: [Segmented control](segmented-control.md).
- The choices are long or need a sentence each: [Radio group](radio-group.md).
- Picking runs an action instead of setting a value: [Dropdown menu](dropdown-menu.md).
- More than one can be on: [Checkbox](checkbox.md) or [Toggle group](toggle-group.md).

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `Select` | Component (plain function, no `ref`) | Root. Holds the value and the open state. Switches to the phone sheet on a compact viewport (`max-width: 767px`, any pointer). |
| `SelectTrigger` | Component (`forwardRef` to `<button>`) | The field that shows the value and opens the list. Adds `size`. |
| `SelectValue` | Component | Radix `Select.Value` as is. Shows the chosen item's text, or `placeholder`. |
| `SelectContent` | Component (`forwardRef`) | The list: a floating panel on desktop, a bottom sheet on a phone. `position` defaults to `"popper"`. |
| `SelectItem` | Component (`forwardRef`) | One choice, with a check when chosen. |
| `SelectGroup` | Component (`forwardRef`) | Groups items under a `SelectLabel`. |
| `SelectLabel` | Component (`forwardRef`) | A small heading for a group. |
| `SelectSeparator` | Component (`forwardRef`) | A hairline between groups. |
| `SelectScrollUpButton`, `SelectScrollDownButton` | Component (`forwardRef`) | Chevrons that scroll a tall desktop list. `SelectContent` already renders both; you do not need to add them. |

## Props

### `Select`

Takes every prop of Radix `Select.Root`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `value` | `string` | none | Controlled value. `""` or `undefined` shows the placeholder. |
| `defaultValue` | `string` | `""` | Uncontrolled start value. `Select` tracks it itself, so the phone sheet and the desktop list agree. |
| `onValueChange` | `(value: string) => void` | none | Called when a different item is chosen. Not called when the chosen item is picked again. |
| `open` | `boolean` | none | Controlled open state, used for both the floating list and the phone sheet. |
| `defaultOpen` | `boolean` | `false` | Opens on first render. |
| `onOpenChange` | `(open: boolean) => void` | none | Called when the list or sheet opens or closes. |
| `disabled` | `boolean` | `false` | Disables the trigger. |
| `required` | `boolean` | `false` | Marks the hidden form field required, and sets `aria-required` on the trigger. |
| `name` | `string` | none | Radix renders a hidden native `<select>` with this name so the value submits with a form. |
| `form` | `string` | none | Ties the hidden field to a form by id. |
| `autoComplete` | `string` | none | Passed to the hidden field. |
| `dir` | `"ltr" \| "rtl"` | inherited | Reading direction. |

### `SelectTrigger`

Takes every `<button>` attribute and Radix `Select.Trigger` prop. `ref` reaches the button.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `size` | `"default" \| "sm"` | `"default"` | Height. See [Variants and sizes](#variants-and-sizes). |
| `id` | `string` | none | Pair with `<Label htmlFor>`. On a phone the sheet takes its name from the label. |
| `aria-label`, `aria-labelledby` | `string` | none | Name the trigger when there is no `Label`. The phone sheet uses them first. |
| `aria-invalid` | `boolean` | none | Turns the border red (`FIELD_INVALID_CLASS`). |
| `disabled` | `boolean` | none | Same as on `Select`. |
| `className` | `string` | none | For width (`w-44`). Do not change height or text size (see [Rules](#rules)). |
| `onClick`, `onKeyDown`, `onPointerDown` | handlers | none | Run first. Calling `preventDefault()` stops the list from opening. |
| `asChild` | `boolean` | `false` | Radix: render your own element as the trigger. |

### `SelectValue`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `placeholder` | `ReactNode` | none | Shown in `--muted-foreground` while the value is `""` or `undefined`. |
| `children` | `ReactNode` | the chosen item's text | Replace the shown text. |
| `asChild`, `className`, span attributes | | | Radix pass-through. |

### `SelectContent`

Takes every Radix `Select.Content` prop. On a phone, `stripRadixContentProps` removes the positioning and focus props (`side`, `sideOffset`, `align`, `alignOffset`, `collisionPadding`, `collisionBoundary`, `arrowPadding`, `sticky`, `hideWhenDetached`, `avoidCollisions`, `onOpenAutoFocus`, `onCloseAutoFocus`, `onFocusOutside`, `onInteractOutside`) and `position` does nothing. DOM props, `className` and `style` reach the sheet's `role="listbox"` list, which also takes the `ref`; `onEscapeKeyDown` and `onPointerDownOutside` go to the sheet itself.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `position` | `"popper" \| "item-aligned"` | `"popper"` | `"popper"` opens the list under the trigger, at least as wide as it. `"item-aligned"` is Radix's macOS-style list over the trigger with the chosen row aligned. |
| `side` | `"top" \| "right" \| "bottom" \| "left"` | `"bottom"` | Popper only. |
| `sideOffset` | `number` | `0` | Popper only. The list also moves 4 px away from the trigger with `translate-y-1` (or `x`). |
| `align` | `"start" \| "center" \| "end"` | `"start"` | Popper only. |
| `collisionPadding` | `number \| Partial<Record<Side, number>>` | `10` | Popper only. Keeps the list 10 px from the viewport edge. |
| `alignOffset`, `avoidCollisions`, `collisionBoundary`, `arrowPadding`, `sticky`, `hideWhenDetached` | | Radix defaults | Popper only. |
| `onCloseAutoFocus`, `onEscapeKeyDown`, `onPointerDownOutside` | handlers | none | Radix dismissal hooks. The last two also reach the phone sheet. |
| `className` | `string` | none | On the floating panel, and on the phone list. |

### `SelectItem`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `value` | `string` | required | The value. Do not use `""`: it shows the placeholder when chosen. |
| `disabled` | `boolean` | `false` | Dimmed to 50%, skipped by arrows and typeahead, cannot be chosen. |
| `textValue` | `string` | the item's text | The text typeahead matches. Set it when `children` is not plain text. |
| `children` | `ReactNode` | | The label, shown in the list and in the trigger. |
| `className`, `onClick`, `onKeyDown`, `<div>` attributes | | | Pass through. |

`SelectGroup`, `SelectLabel` and `SelectSeparator` take the Radix props and `<div>` attributes of their parts, plus `className`.

## Variants and sizes

One look, two trigger sizes. Height on any coarse pointer comes from `pointer-coarse`; "phone" means a coarse pointer and a viewport under 768 px (`max-md:pointer-coarse`).

| Size | Mouse | Coarse pointer | Phone | Padding | Where |
| --- | --- | --- | --- | --- | --- |
| `default` | 28 px (`h-7`) | 36 px (`h-9`) | 40 px (`h-10`) | `px-2`; `px-3 py-2` on a coarse pointer | Forms and dialogs |
| `sm` | 24 px (`h-6`) | 36 px (`h-9`) | 36 px | same | Tight toolbars and side panels |

| Part | Look |
| --- | --- |
| Trigger | `w-full`, `rounded-md` (6 px), 1 px `border-input`, transparent fill, `text-sm` (13 px; 15 px on a phone), value cut to one line, 16 px ChevronDown at 50% opacity |
| Desktop list | `rounded-xl` (12 px), `bg-(--material-raised)` with its backdrop filter and `--material-shadow-raised`, 5 px padding, at least 128 px wide (`min-w-[8rem]`) and as wide as the trigger, at most 384 px tall (`max-h-96`), then it scrolls with chevrons |
| Desktop row | `MENU_CHECKBOX_ITEM_BASE_CLASS`: `rounded-lg`, `px-2 py-1` with `pl-7` for the check, `text-sm leading-4`, 24 px tall; at least 36 px on a coarse pointer (`pointer-coarse:min-h-9`). The check is 14 px at `left-2`. |
| Group label | `text-caption` (11 px), 14 px line, semibold, `--muted-foreground`, `px-2 pt-1 pb-0.5` |
| Separator | `h-(--hairline)` in `--border-hairline`, `mx-2 my-[5px]` |
| Phone sheet | The shared bottom sheet (`ResponsiveDrawerShell`): `rounded-t-2xl` (16 px top corners), 1 px border, `bg-background`, a 40 × 4 px grab handle in `--muted-foreground` at 20%, a 40% black backdrop (`bg-black/40`), at most 92% of the dynamic viewport height less the on-screen keyboard. The list inside is `px-2 pt-1 pb-3` and scrolls. |
| Phone row | `rounded-lg py-2 pl-2 pr-8 text-sm`, at least 44 px tall on a coarse pointer (`pointer-coarse:min-h-11`). The check is on the right (`right-2`), 14 px, 20 px on a phone. |

## States

| State | How it looks | What drives it |
| --- | --- | --- |
| Placeholder | Text in `--muted-foreground` | Value `""` or `undefined` (`data-placeholder`) |
| Hover (trigger) | No change. `CONTROL_HOVER_TRANSITION` is set, but no hover colour. | |
| Focus (trigger) | Border turns `--ring`, plus a 2 px outline in `--ring` at 35% with no offset, only for keyboard focus | `:focus-visible` (`FIELD_FOCUS_RING_CLASS`) |
| Open | Radix sets `data-state="open"` and `aria-expanded="true"`. Desktop list fades in and grows from 97% over `--motion-duration-fast`, sliding 4 px from the trigger; it fades out on close. | `open` |
| Highlighted row (desktop) | Fill `--system-accent`, text `--system-accent-foreground` (the macOS accent when set) | Pointer or keyboard (`data-highlighted`) |
| Focused or pressed row (phone) | Fill `--state-hover` when focused, `--state-active` while pressed; 2 px inset outline for keyboard focus | `:focus`, `:active` |
| Chosen row | Check mark | `value` |
| Disabled row | 50% opacity, no pointer events | `disabled` on the item |
| Invalid | Red border; red outline at 35% on focus | `aria-invalid` on the trigger |
| Disabled | 50% opacity, `cursor-not-allowed` (the default cursor in the desktop app) | `disabled` |
| Long value | Cut to one line in the trigger. In the desktop list, a long option widens it, and a tall list scrolls. | |
| Forced colours | Highlighted desktop rows (`data-highlighted`) and the chosen phone row (`aria-selected="true"`) use `Highlight` with `HighlightText`. The floating list gets a 1 px `CanvasText` outline (`[data-radix-popper-content-wrapper] > *`). Focus draws in `Highlight`. | `forced-colors: active` in `theme.css` |

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | Moves to the trigger. The focus ring shows only for keys. |
| Return, Space, Up or Down (on the trigger) | Opens the list with the chosen row focused. |
| A letter (on the closed trigger) | Radix picks the next item that starts with what you type, without opening. |
| Up, Down | Move through the rows. Disabled rows are skipped. The list does not wrap. |
| Home, End | First or last row. |
| A letter (in the list) | Jumps to the next row that starts with what you type. Typing the same letter again cycles. The search resets after one second. |
| Return or Space | Chooses the focused row and closes the list. |
| Esc | Closes the list and returns focus to the trigger. |
| Tab (in the desktop list) | Does nothing; Radix keeps focus in the list. |

- The trigger is `role="combobox"` with `aria-expanded` and `aria-autocomplete="none"` from Radix. Name it with `<Label htmlFor>`, or `aria-label` when there is no visible label.
- The phone list is a `role="listbox"` named after the trigger: its `aria-label`, then the text of its `aria-labelledby`, then its `<label>` elements, then "Options". Rows are `role="option"` with `aria-selected`; groups are `role="group"` named by their `SelectLabel`.
- On a phone, the list focuses the chosen row on open only when the sheet was opened from the keyboard.

## Touch and phones

- On a viewport under 768 px the list opens as a bottom sheet instead of a floating panel. Rows there are at least 44 px tall, and choosing one closes the sheet.
- On a mouse, the floating list opens on pointer down. With touch it opens on the click, so a scroll that starts on the trigger does not open it.
- The trigger is 36 px tall on any coarse pointer and 40 px (`default`) on a phone. The trigger is a `<button>`, so the theme's 16 px rule for text inputs does not apply to it.
- The React Native app has no shared select. Its settings use [`SegmentedChoice`](../../../apps/mobile/src/screens/settings/SegmentedChoice.tsx) for short lists.

## Rules

- Do give the trigger a name: `<Label htmlFor>` with a matching `id`, or `aria-label`.
- Do put options in `SelectGroup` with a `SelectLabel` when the list has natural sections.
- Do use `size="sm"` for a smaller trigger. Don't set `h-*` or `text-*` on the trigger with `className`; the touch heights stay and the sizes stop matching the rest of the app.
- Don't give an item `value=""`. Use a word such as `"none"` or `"all"`, and map it in `onValueChange`.
- Don't put actions, links or toggles in the list.
- Don't use a native `<select>`.

## Tokens it uses

| Token | Utility | Light | Dark | Use |
| --- | --- | --- | --- | --- |
| `--input` | `border-input` | ink 46% in canvas | ink 50% in canvas | Trigger border |
| `--muted-foreground` | `data-placeholder:text-muted-foreground` | `oklch(0.518 0.01 268)` | `oklch(0.657 0.008 267)` | Placeholder, group labels |
| `--ring` | `focus-visible:border-ring outline-ring/35` | `--primary` | `--primary` | Trigger focus |
| `--destructive` | `aria-invalid:border-destructive` | `oklch(0.45 0.19 25.86)` | `oklch(0.56 0.19 22.17)` | Invalid trigger |
| `--material-raised` | `bg-(--material-raised)` | popover 92% over transparent | popover 94% over transparent | Desktop list |
| `--material-shadow-raised` | `shadow-(--material-shadow-raised)` | 0.5 px inset `--material-line` edge, 0.5 px inset `--material-highlight` top, `0 10px 28px -8px` `--material-shadow` | same | Desktop list shadow |
| `--material-raised-filter` | `[backdrop-filter:var(--material-raised-filter)]` | `blur(30px) saturate(180%)` | same | Desktop list backdrop. Reduced transparency and increased contrast set it to `none` and the fill to solid `--popover`. |
| `--popover-foreground` | `text-popover-foreground` | `--ink` | `--ink` | Desktop list text |
| `--system-accent`, `--system-accent-foreground` | `MENU_ITEM_NEUTRAL_STATE_CLASS` | `--primary`, `--primary-foreground` | ink 50% in canvas, `#ffffff` | Highlighted desktop row |
| `--state-hover`, `--state-active` | `focus:bg-state-hover active:bg-state-active` | ink 5.9%, 11.8% | ink 13.8%, 22.5% | Phone rows |
| `--background`, `--muted-foreground` | `bg-background`, `bg-muted-foreground/20` | `--canvas`; see above | `--canvas`; see above | Phone sheet and its grab handle |
| `--border-hairline`, `--hairline` | `MENU_SEPARATOR_BASE_CLASS` | ink 12%; 1 px, 0.5 px on 2x screens | ink 20%; same | Separator |
| `--motion-duration-fast` | `FLOATING_MENU_MOTION` | | | List open and close |

See [Color](../foundations/color.md), [Layers](../foundations/layers.md), [Elevation](../foundations/elevation.md), [Focus](../foundations/focus.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

Migration family: [`selects`](../migration/selects.md). Recognise one by `<select\b` in a `.tsx` file, by a local `Select`, `NativeSelect` or `SelectShell` wrapper, by `<option value="">`, or by `<SelectTrigger className="… h-N … text-…">`.

Raw `<select>` elements, not counting tests, stories and the two test harnesses ([`standalone-plugins/inline-ui/tests/demo.tsx`](../../../standalone-plugins/inline-ui/tests/demo.tsx), [`packages/plugin-sdk/src/testing/app.tsx`](../../../packages/plugin-sdk/src/testing/app.tsx), 2 each): 148 in 61 files.

| Area | Count | Examples |
| --- | --- | --- |
| App | 8 in 3 files | [`DiffReview.tsx:760`, `771`, `978`](../../../apps/app/src/components/git-diff/DiffReview.tsx) (a form `name`), [`CapabilityInventory.tsx:245`, `294`, `309`](../../../apps/app/src/components/settings/CapabilityInventory.tsx), [`ProjectRepositories.tsx:95`, `339`](../../../apps/app/src/components/project/ProjectRepositories.tsx) |
| Bundled plugins | 66 in 28 files | [`plugins/tasks/views/work/publication.tsx`](../../../plugins/tasks/views/work/publication.tsx) (9), [`plugins/team-chat/app/BotPanel.tsx`](../../../plugins/team-chat/app/BotPanel.tsx) (5), [`plugins/automations/src/recipe-chooser.tsx`](../../../plugins/automations/src/recipe-chooser.tsx) (5), [`bot-schedule-panel.tsx`](../../../plugins/automations/src/bot-schedule-panel.tsx) (5), [`bot-access-review.tsx`](../../../plugins/automations/src/bot-access-review.tsx) (5) |
| Standalone plugins | 74 in 30 files | [`standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx`](../../../standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx) (15), [`skill-discovery/library-page.tsx`](../../../standalone-plugins/skill-discovery/library-page.tsx) (6), [`sentry/src/ui/view.tsx`](../../../standalone-plugins/sentry/src/ui/view.tsx) (5), [`canvas/components/node-inspector.tsx`](../../../standalone-plugins/canvas/components/node-inspector.tsx) (5) |

Local wrappers to delete: `Select` in [`standalone-plugins/workdesk/views.tsx:286`](../../../standalone-plugins/workdesk/views.tsx) (`wd-select`), `NativeSelect` in [`plugins/automations/workflow-setup.tsx:43`](../../../plugins/automations/workflow-setup.tsx) (7 uses in `workflow-setup.tsx`, `workflow-panel.tsx` and `src/profile-intake.tsx`), `SelectShell` in [`standalone-plugins/chime/app.tsx:173`](../../../standalone-plugins/chime/app.tsx).

`<option value="">` appears 81 times in 42 files. Each needs a non-empty sentinel when it moves to `SelectItem`.

Shared `SelectTrigger`s resized with `className` (22: 16 with `h-8`, 6 with `h-7`; 10 also set `text-xs`): [`SharePopover.tsx:613`, `644`, `675`, `762`](../../../apps/app/src/components/sharing/SharePopover.tsx) and [`ContinueInOwnChatBar.tsx:335`, `365`](../../../apps/app/src/components/sharing/ContinueInOwnChatBar.tsx) (`h-7 … text-xs`), [`ChatImportPanel.tsx:490`](../../../plugins/chat-importer/src/ui/ChatImportPanel.tsx), [`plugins/tasks/views/manage/manage-panel.tsx:177`, `701`](../../../plugins/tasks/views/manage/manage-panel.tsx), [`omnyo-project-link.tsx:33`](../../../plugins/tasks/views/manage/omnyo-project-link.tsx), [`new-project-dialog.tsx:246`](../../../plugins/tasks/views/manage/new-project-dialog.tsx), [`preset-dialog.tsx:262`, `299`](../../../plugins/tasks/views/manage/preset-dialog.tsx), [`plugins/tasks/views/work/detail.tsx:346`](../../../plugins/tasks/views/work/detail.tsx), [`plugins/storage-retention/app.tsx:2259`, `2827`](../../../plugins/storage-retention/app.tsx), [`plugins/theme-preview/theme-picker.tsx:235`](../../../plugins/theme-preview/theme-picker.tsx), [`standalone-plugins/workspace-github/app.tsx:1035`, `1226`](../../../standalone-plugins/workspace-github/app.tsx), [`bulk-merge.tsx:291`](../../../standalone-plugins/workspace-github/components/bulk-merge.tsx), [`standalone-plugins/canvas/components/share.tsx:101`](../../../standalone-plugins/canvas/components/share.tsx), [`item-share.tsx:455`](../../../standalone-plugins/canvas/components/item-share.tsx). Move each to `size="default"` or `size="sm"`.

## Example

```tsx
import { useId, useState } from "react";
import { Label } from "@omnyo/shared-ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@omnyo/shared-ui/select";

export function RunOn() {
  const id = useId();
  const [machine, setMachine] = useState("mac-studio");

  return (
    <div className="flex w-56 flex-col gap-1.5">
      <Label htmlFor={id}>Run on</Label>
      <Select value={machine} onValueChange={setMachine}>
        <SelectTrigger id={id}>
          <SelectValue placeholder="Choose a machine" />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            <SelectLabel>This computer</SelectLabel>
            <SelectItem value="mac-studio">Mac Studio</SelectItem>
          </SelectGroup>
          <SelectGroup>
            <SelectLabel>Remote</SelectLabel>
            <SelectItem value="fedora-tower">Fedora tower</SelectItem>
            <SelectItem value="build-box" disabled>
              Build box (offline)
            </SelectItem>
          </SelectGroup>
        </SelectContent>
      </Select>
    </div>
  );
}
```

In a plugin, import from `@/components/ui/select`.

## Open questions

- 22 call sites resize the trigger with `h-7`, `h-8` or `text-xs`. `h-8` (32 px) is not a size; `h-7 text-xs` is a third size that `sm` (24 px, 13 px text) does not cover. Should `size` gain a 28 px small-text option, or should these move to `sm` or `default`?
- Radix 2.3.3 accepts `value=""` on an item but then shows the placeholder instead of its text. Should `SelectItem` refuse `""` in development?
- The phone sheet's group labels and separators reuse the desktop classes (`MENU_LABEL_BASE_CLASS`, `MENU_SEPARATOR_BASE_CLASS`), while `menu-styles.ts` has `MENU_COMPACT_LABEL_BASE_CLASS` and `MENU_COMPACT_SEPARATOR_BASE_CLASS` for phone menus. The phone row also does not use `MENU_COMPACT_CHECKABLE_ITEM_BASE_CLASS`.
- The migration family is named `selects-in-plugins`, but 8 raw `<select>` elements and 6 resized triggers are in `apps/app/src`.
- The trigger sets `CONTROL_HOVER_TRANSITION` but has no hover style.
