# Command list

Search a long list and choose with the keyboard.

| | |
| --- | --- |
| Family | Pickers |
| Modules | `command`, `option-display` |
| App import | `import { Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem } from "@omnyo/shared-ui/command";` and `import { OptionDisplay } from "@omnyo/shared-ui/option-display";` |
| Plugin import | `import { Command, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem } from "@/components/ui/command";` and `import { OptionDisplay } from "@/components/ui/option-display";` Standalone plugins in this repository import `@omnyo/shared-ui/command` and `@omnyo/shared-ui/option-display` like the app. A plugin built outside this repository installs [`command.json`](../../../packages/plugin-registry/r/command.json) and [`option-display.json`](../../../packages/plugin-registry/r/option-display.json) |
| Source | [`command.tsx`](../../../packages/shared-ui/src/components/ui/command.tsx), [`option-display.tsx`](../../../packages/shared-ui/src/components/ui/option-display.tsx) |
| Catalog | Components → Command (`components--command--overview`; the manifest titles it Command list), example [`command.tsx`](../../../apps/app/.ladle/catalog/examples/command.tsx), page [`command.stories.tsx`](../../../apps/app/src/components/ui/command.stories.tsx) |
| Tests | No unit test of its own. [`detail-view.test.tsx`](../../../plugins/automations/src/detail-view.test.tsx) counts `[data-option-display]` nodes in the Automations prompt footer. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

`command` wraps [cmdk](https://cmdk.paco.me) 1.1.1 (`packages/shared-ui/node_modules/cmdk`). The parts keep every cmdk prop and add Omnyo classes. `option-display` is the read-only stand-in that a picker shows when there is nothing to choose.

Callers on 17 December 2026: `command` in 7 files outside `shared-ui` (`MachinePicker`, `ParentThreadPicker`, `ReuseEnvironmentPicker`, `EnvironmentPicker`, `ProjectSelector`, and the Tasks plugin's `views/manage/new-task-dialog.tsx` and `views/detail/rail.tsx`); `option-display` in 13.

## Use it for

- Choosing one thing from a list long enough to need a search box: branches, projects, machines, environments, parent chats.
- A list that people drive from the keyboard, inside a [Popover](popover.md) opened by a picker button.
- `OptionDisplay`: showing a picker's value where nothing can be chosen, such as a single machine, so the toolbar keeps its shape.
- `OPTION_*` class names: the trigger button of a composer picker (Machine, Project, Environment, Model), so every trigger has the same height, padding and muted text.

## Use something else when

| Situation | Use |
| --- | --- |
| A short fixed list in a form | [Select](select.md) |
| A few actions behind a button | [Dropdown menu](dropdown-menu.md) |
| The same actions on right-click | [Context menu](context-menu.md) |
| Switching between two to five views | [Segmented control](segmented-control.md) |
| Picking what the rest of a panel shows, with the list staying on screen | [List row](list-row.md) |
| Searching or filtering a list that stays on the page | [Search field](search-field.md) above the list, or the [List panel](../patterns/list-panel.md) pattern |
| Browsing a whole collection on a page | [Resource list](resource-list.md) |
| Answering an agent's question with options | [Question form](question-form.md) |

## Exports

| Export | Module | Kind | Purpose |
| --- | --- | --- | --- |
| `Command` | `command` | component (`forwardRef`, `div`) | Root. Owns the search text, the filter and the highlighted row. |
| `CommandInput` | `command` | component (`forwardRef`, `input`) | Search box with a leading search glyph, in a bordered band. |
| `CommandList` | `command` | component (`forwardRef`, `div`) | The scrolling `listbox` that holds groups and rows. |
| `CommandEmpty` | `command` | component (`forwardRef`, `div`) | Shown only when no row matches the search. |
| `CommandGroup` | `command` | component (`forwardRef`, `div`) | Rows under an optional small heading. |
| `CommandItem` | `command` | component (`forwardRef`, `div`) | One row (`option`). |
| `CommandSeparator` | `command` | component (`forwardRef`, `div`) | A hairline between groups. |
| `CommandShortcut` | `command` | component (`span`) | Trailing text in a row, such as a shortcut. Hidden on phones. |
| `CommandDialog` | `command` | component | The same list in a centred [Dialog](dialog.md), for a command palette. No caller in the app or plugins today. |
| `OptionDisplay` | `option-display` | component | Read-only `label: value` in the shape of a picker trigger. |
| `OptionDisplayProps` | `option-display` | type | Props of `OptionDisplay`. |
| `OPTION_BASE_CLASS_NAME` | `option-display` | class string | `h-8 w-fit max-w-full min-w-0 items-center justify-start gap-1 px-1 text-xs leading-tight`. Size and type of a picker trigger. |
| `OPTION_INTERACTIVE_CLASS_NAME` | `option-display` | class string | `border-none bg-transparent shadow-none`. Strips a `Button`'s frame when the trigger is enabled. |
| `OPTION_CONTENT_CLASS_NAME` | `option-display` | class string | `flex min-w-0 items-center gap-1.5`. The inner row of glyph and text. |
| `OPTION_TRIGGER_CONTENT_CLASS_NAME` | `option-display` | class string | `contents`. Lets a trigger's inner span take part in the button's own flex row. |
| `OPTION_MENU_CONTENT_CLASS_NAME` | `option-display` | class string | Sizes a picker's [Dropdown menu](dropdown-menu.md) content: width `max-content`, at most 384 px (`max-w-96`), height capped at the Radix available height or `100dvh - 8px`, scrolls. |
| `OPTION_MUTED_CLASS_NAME` | `option-display` | class string | `text-muted-foreground hover:text-muted-foreground`. A trigger that shows a default value. |

## Props

### `Command`

cmdk `Command` (root). Any `div` attribute passes through; `className` merges onto the root. cmdk adds `tabIndex={-1}` and handles the keys on this root, so they work wherever focus is inside it. Your `onKeyDown` runs first; calling `preventDefault()` in it stops cmdk's handling of that key.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `label` | `string` | none | Accessible name. cmdk renders it in a visually hidden `<label>` and points the input's `aria-labelledby` at it, so it names the search box. Always pass it. |
| `shouldFilter` | `boolean` | `true` | `false` turns off cmdk's filter and sort. Render only the matching rows yourself, as `MachinePicker` does. |
| `filter` | `(value, search, keywords?) => number` | cmdk `command-score` | Score from 0 (hidden) to 1 (best). |
| `value` | `string` | none | Controlled highlighted row (the row's `value`). |
| `defaultValue` | `string` | none | Highlighted row on first render. |
| `onValueChange` | `(value: string) => void` | none | Called when the highlight moves. |
| `loop` | `boolean` | `false` | Arrow keys wrap from last to first. |
| `disablePointerSelection` | `boolean` | `false` | The pointer no longer moves the highlight. |
| `vimBindings` | `boolean` | `true` | `Ctrl+N`, `Ctrl+J`, `Ctrl+P`, `Ctrl+K` move the highlight. |
| `asChild` | `boolean` | `false` | Radix `Primitive` slot. |

### `CommandInput`

cmdk `Command.Input`. Any `input` attribute passes through except `value`, `onChange` and `type`. `className` and `ref` go to the `input`; the wrapping band cannot be styled.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `value` | `string` | none | Controlled search text. |
| `onValueChange` | `(search: string) => void` | none | Called on every keystroke. Use it in place of `onChange`. |
| `placeholder` | `string` | none | Say what is searched: "Search branches". |

cmdk sets `role="combobox"`, `aria-expanded`, `aria-controls`, `aria-labelledby`, `aria-activedescendant`, `aria-autocomplete="list"`, `autoComplete="off"`, `autoCorrect="off"`, `spellCheck={false}`, `id` and `type="text"` itself, after your props, so you cannot override them.

### `CommandList`

cmdk `Command.List`. Any `div` attribute passes through.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `label` | `string` | `"Suggestions"` | `aria-label` of the `listbox`. |

cmdk sets the CSS variable `--cmdk-list-height` on the list for height animations. Omnyo does not use it.

### `CommandGroup`

cmdk `Command.Group`. Any `div` attribute passes through.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `heading` | `ReactNode` | none | Small heading above the rows. |
| `value` | `string` | none | Required, and unique, when there is no `heading`. |
| `forceMount` | `boolean` | `false` | Keep the group when nothing in it matches. |

### `CommandItem`

cmdk `Command.Item`. Any `div` attribute passes through, including `aria-current`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `value` | `string` | the row's text | What the filter matches and what `onSelect` receives. Pass a stable, unique value whenever the text can change. |
| `keywords` | `string[]` | none | Extra words the filter matches. |
| `onSelect` | `(value: string) => void` | none | Runs on click and on Return. |
| `disabled` | `boolean` | `false` | Dims the row, removes pointer events and takes it out of keyboard navigation. |
| `forceMount` | `boolean` | `false` | Keep the row when it does not match. |

### `CommandEmpty`, `CommandSeparator`, `CommandShortcut`

| Part | Props |
| --- | --- |
| `CommandEmpty` | `div` attributes. Renders only while the filtered count is 0. With `shouldFilter={false}` cmdk counts every mounted row, so it shows only when you render no rows at all. |
| `CommandSeparator` | `div` attributes and `alwaysRender?: boolean` (default `false`). Without it the separator hides while there is search text. |
| `CommandShortcut` | `span` attributes. |

### `CommandDialog`

Radix Dialog root props (`DialogProps` from `@radix-ui/react-dialog`): `open`, `defaultOpen`, `onOpenChange`, `modal`, `children`. Nothing reaches the inner `Command`, so it has no `label`, `shouldFilter` or `filter`.

### `OptionDisplay`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `label` | `string` | required | Not drawn. Read first by screen readers (`sr-only` "Label: ") and used in the hover `title`. |
| `value` | `ReactNode` | required | What is drawn, cut to one line. When it is a string and there is no `tooltip`, the `title` is `"<label>: <value>"`. |
| `leading` | `ReactNode` | none | A glyph before the value. Size it yourself, `size-3.5 shrink-0`. |
| `compactValue` | `ReactNode` | none | A shorter value, for the prompt box only. `apps/app/src/app.css:611` hides `[data-promptbox-compact-label]` everywhere, and swaps it in for `value` inside a `[data-promptbox]` container up to 30 rem wide (`:628`) or a `[data-promptbox-shell]` container up to 34 rem (`:665`). Outside the app stylesheet both values would show, so leave it out anywhere else. |
| `tooltip` | `ReactNode` | none | Replaces the `title` with a [Tooltip](tooltip.md), adds `tabIndex={0}`, a 6 px radius and the focus ring. |
| `className` | `string` | none | Merged last. |

It renders a `div` with `data-option-display`. No other attribute passes through.

## Variants and sizes

Type sizes: `text-sm` is 13 px, and 15 px on a phone (`max-md` and a coarse pointer). `text-xs` is 12 px, 14 px on a phone. `text-caption` is 11 px.

| Part | Fine pointer | Coarse pointer | Type | Radius | Colours |
| --- | --- | --- | --- | --- | --- |
| `Command` | fills its parent | same | inherits | 12 px (`rounded-xl`) | `text-popover-foreground` on `bg-popover`, transparent inside a glass popover |
| `CommandInput` band | 40 px input (`h-10`), 12 px side padding, 1 px bottom border | same | `text-sm`; 16 px on any coarse pointer (`pointer-coarse:text-base`, and `theme.css` raises every text input to 16 px) | none | placeholder `text-muted-foreground`; 16 px search glyph at 50 % opacity |
| `CommandList` | at most 300 px tall, scrolls | same | | | |
| `CommandGroup` | 4 px padding | same | heading `text-caption`, 14 px line, semibold | | heading `text-muted-foreground`, rows `text-foreground` |
| `CommandItem` | 28 px (6 px padding, 16 px line) | at least 36 px (`pointer-coarse:min-h-9`) | `text-sm`, `leading-4` | 8 px (`rounded-lg`) | highlight `bg-(--system-accent)`, `text-(--system-accent-foreground)` |
| Glyphs in a row | 16 px | 16 px | | | turn `currentColor` while highlighted |
| `CommandEmpty` | 24 px above and below, centred | same | `text-sm` | | inherits |
| `CommandSeparator` | 8 px side inset, 5 px above and below, `--hairline` thick (1 px, 0.5 px on 2x screens) | same | | | `bg-border-hairline` |
| `CommandShortcut` | trailing, 16 px left padding | hidden on a phone (`max-md:pointer-coarse:hidden`) | `text-sm`, `tabular-nums` | | `text-subtle-foreground`, `currentColor` while highlighted |
| `CommandDialog` | [Dialog](dialog.md) at most 512 px wide (`max-w-lg`), no padding; input 48 px; rows 40 px (12 px padding); glyphs 20 px; heading `font-medium` | same | | 16 px (dialog) | `omnyo-spotlight` and `omnyo-spotlight-backdrop` animations from `apps/app/src/app.css` |
| `OptionDisplay` | 32 px (`h-8`), 4 px side padding, width fits its content up to 100 % | same height | `text-xs`, `leading-tight` | 6 px only with `tooltip` | `text-muted-foreground`, also on hover |

`--system-accent` is `--primary` (ink) by default, the macOS accent colour when the owner set one, and a grey mix when the window is inactive (`theme.css`, `html[data-window-focused="false"]`).

## States

| State | How it looks | Driven by |
| --- | --- | --- |
| Rest | Foreground text on the popover fill | |
| Highlighted (hover or arrow keys) | Accent fill, accent text, glyphs and shortcut in the text colour | cmdk sets `data-selected="true"` and `aria-selected="true"` on pointer move and on keyboard moves |
| Pressed | Same as highlighted. `MachinePicker` adds `LIST_HOVER_TRANSITION`; the item itself has no press style | |
| Checked (the current value) | Nothing from the component. Callers add `aria-current="true"` and a trailing `Check` glyph | caller |
| Disabled | 50 % opacity, no pointer events, skipped by arrow keys | `disabled` → `data-disabled="true"`, `aria-disabled="true"` |
| Focus | The input keeps focus. There is no ring on rows; the highlight is the focus indicator | cmdk `aria-activedescendant` |
| Empty result | `CommandEmpty` appears; groups with no matches are hidden | cmdk filtered count |
| Busy | No state of its own. cmdk's `Command.Loading` is not wrapped | |
| Forced colours | The highlighted row gets `Highlight` and `HighlightText`, through the `[aria-selected="true"]` rule in `theme.css` | |
| `OptionDisplay` with `tooltip` | Focus ring (`FOCUS_RING_CLASS`: 2 px `ring/80` outline, 2 px offset) | keyboard focus |

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Any character | Filters the rows and highlights the first match |
| Down, Up | Move the highlight one row. Stops at the ends unless `loop` |
| Alt+Down, Alt+Up | First row of the next or previous group |
| Cmd+Down, Cmd+Up (Meta) | Last or first row |
| Home, End | First or last row |
| Ctrl+N or Ctrl+J, Ctrl+P or Ctrl+K | Same as Down and Up while `vimBindings` is on |
| Return | Runs the highlighted row's `onSelect` |
| Esc | Nothing in the list. The [Popover](popover.md) or [Dialog](dialog.md) around it closes |

Keys are ignored during IME composition. These are cmdk 1.1.1's own keys (`packages/shared-ui/node_modules/cmdk/dist/index.mjs`); the catalog's Keyboard table lists only Ctrl+N and Ctrl+P of the `vimBindings` and leaves out Cmd+Up and Cmd+Down.

Roles: the input is a `combobox` pointing at the `listbox` (`CommandList`); rows are `option` with `aria-selected` for the highlight; a group's rows sit in a `group` labelled by its heading (the visible heading itself is `aria-hidden`); `CommandSeparator` is a `separator`; `CommandEmpty` is `presentation`.

You must supply: `label` on `Command`, which names the search box through `aria-labelledby`; `aria-current="true"` on the row that holds the current value; `aria-hidden="true"` on decorative glyphs. An `aria-label` on `CommandInput` (`MachinePicker` passes "Search machines", the same text as its `label`) only takes effect when `label` is empty, because `aria-labelledby` wins.

`OptionDisplay` reads as "Label: value". Its `leading` glyph needs `aria-hidden="true"`.

## Touch and phones

- Rows grow to at least 36 px on a coarse pointer. Text grows to 15 px on a phone; the 16 px line stays, so padding absorbs the difference.
- The search field is 16 px on touch so iOS does not zoom.
- `CommandShortcut` hides on a phone.
- In a picker, put `Command` inside `PopoverContent` with `className="p-0"` and a `mobileTitle`. On a viewport up to 767 px the popover becomes a bottom sheet; `mobileTitle` is its screen-reader heading (`sr-only`), not a visible title. `MachinePicker` also lets the list fill the sheet: `CommandList className="min-h-0 max-h-none flex-1"`.
- The mobile app (`apps/mobile`) cannot use this component.

## Rules

- Do give `Command` a `label`, every row a stable `value`, and the current row `aria-current="true"` with a trailing `Check`.
- Do pass `shouldFilter={false}` when you filter on the server or with your own matcher, and render only the matches.
- Do put a [Popover](popover.md) around it for a picker; the list itself has no border or shadow.
- Don't build a search box and an arrow-key `listbox` by hand. Use this list.
- Don't restyle row height, type size or the highlight with `className`. Width, max height and flex placement are fine.
- Don't use `CommandDialog` for the app's command palette; the palette has its own shell (see Open questions).
- `OptionDisplay` is not a button. If the value can change, build a picker trigger with `Button` and the `OPTION_*` class names instead.

## Tokens it uses

`bg-popover`, `text-popover-foreground`, `text-foreground`, `text-muted-foreground`, `text-subtle-foreground`, `--system-accent`, `--system-accent-foreground`, `bg-border-hairline`, `--hairline`, `rounded-xl` (12 px), `rounded-lg` (8 px), `rounded-md` (6 px), `text-sm`, `text-xs`, `text-caption`, `text-base`, `FOCUS_RING_CLASS`, `COARSE_POINTER_TEXT_BASE_CLASS`, `MENU_SEPARATOR_BASE_CLASS` and `MENU_SHORTCUT_BASE_CLASS` (from `menu-styles`). See [Color](../foundations/color.md), [Type](../foundations/type.md), [Focus](../foundations/focus.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

Family: [`menus-and-popovers`](../migration/menus-and-popovers.md). Recognise them by an `input` with `role="combobox"` or an `onKeyDown` that handles `ArrowDown`, beside an element with `role="listbox"` whose children are `role="option"` with `aria-selected`. Regex: `(^|\s)role="listbox"` (11 matches in `apps/app/src`, `plugins` and `standalone-plugins` on 17 December 2026).

| Site | What it is | Move? |
| --- | --- | --- |
| `apps/app/src/components/secondary-panel/NewTabFileSearch.tsx:938` | File search in a new tab: `aria-activedescendant`, its own `ArrowDown` handler (line 734) | Yes |
| `plugins/prompt-library/app.tsx:1001` | Prompt search with its own `ArrowDown`, `ArrowUp`, `Enter`, `Escape` handler (line 644) | Yes |
| `standalone-plugins/workspace-github/components/workbench.tsx:504` | Filter suggestions under a `combobox` input (line 441) | Yes, if the suggestion list can own the text; it inserts tokens at the caret |
| `apps/app/src/components/commands/PaletteShell.tsx:101`, `ThreadSearchPalettePlaceholder.tsx:77`, `CommandPaletteBody.tsx`, `ThreadSearchPaletteMode.tsx` | The app command palette: own `combobox`, `listbox`, scroll mask and mode chip | Ask first; see Open questions |
| `apps/app/src/components/promptbox/mentions/MentionMenu.tsx:509`, `:680`; `plugins/team-chat/app/MessageComposer.tsx:943`; `plugins/tasks/editor/tasks-editor.tsx:644` | Mention and slash menus driven by a text editor's caret | Leave alone: cmdk needs its own `CommandInput` |
| `plugins/plugin-api-docs/src/wireframes.tsx:970` | A drawn wireframe in documentation | Leave alone |
| `apps/app/src/components/plugin/management/PluginBrowseControls.tsx:550` | A multi-select category `listbox` | Not this component: see [Resource list](resource-list.md) |

Pickers that already use `Command` override its sizes: `CommandInput className="h-8 text-xs"` in `MachinePicker.tsx:188`, `ReuseEnvironmentPicker.tsx:277`, `ProjectSelector.tsx:287` and `EnvironmentPicker.tsx:450`, and `CommandItem` with `py-[0.3125rem] text-xs` (`MachinePicker.tsx:215`, `PROJECT_PICKER_ITEM_CLASS_NAME` in `ProjectSelector.tsx:42`). See Open questions.

Not `OptionDisplay` sites: the option cards in `DecisionView` and `MachineSettingsView`, which the catalog's former migration list paired with `option-display`, are question-form option cards. They belong to [Question form](question-form.md).

Callers that give `Command` no `label`, so the search box has no name: `plugins/tasks/views/manage/new-task-dialog.tsx:103` and `plugins/tasks/views/detail/rail.tsx:301`. Add one when you touch them.

## Example

```tsx
import { useState } from "react";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@omnyo/shared-ui/command";
import { Icon } from "@omnyo/shared-ui/icon";

const BRANCHES = ["main", "release/1.0", "feat/relay-reconnect"];

export function BranchList() {
  const [branch, setBranch] = useState("main");

  return (
    <Command label="Branches" className="w-72 border border-border">
      <CommandInput placeholder="Search branches" />
      <CommandList>
        <CommandEmpty>No branches match.</CommandEmpty>
        <CommandGroup heading="All branches">
          {BRANCHES.map((name) => (
            <CommandItem
              key={name}
              value={name}
              aria-current={name === branch ? "true" : undefined}
              onSelect={() => setBranch(name)}
            >
              <Icon name="GitBranch" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{name}</span>
              {name === branch ? <Icon name="Check" aria-hidden="true" /> : null}
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
}
```

Read-only value:

```tsx
<OptionDisplay
  label="Machine"
  value="Mac Studio"
  leading={<Icon name="Laptop" className="size-3.5 shrink-0" aria-hidden="true" />}
/>
```

## Open questions

- Four pickers shrink `CommandInput` to `h-8 text-xs` and rows to `py-[0.3125rem] text-xs` (`MachinePicker.tsx:188`, `:215`, `ProjectSelector.tsx:42`, `:287`), so a compact size seems to be missing; on touch the input still renders at 16 px. **Until decided:** leave those four as they are, and give new lists the component's own sizes with no height or type override.
- **Owner:** `CommandDialog` passes no `label` to `Command` and no title to the dialog, so it has no accessible name, and callers cannot set `shouldFilter` (`command.tsx:29-42`). Its spotlight motion lives in `apps/app/src/app.css`, not in shared-ui, and it has no caller; the app palette (`components/commands/PaletteShell.tsx`) is separate. Remove it, or make it the palette? **Until decided:** don't use `CommandDialog`; for a list in a dialog put `Command` with a `label` inside a [Dialog](dialog.md) that has a `DialogTitle`.
- There is no shared picker trigger: `MachinePicker`, `ProjectSelector`, `EnvironmentPicker`, `ReuseEnvironmentPicker`, `BranchPicker`, `OptionPicker`, `ModelReasoningPicker`, `SessionOptionsMenu` and three plugins each build one from `Button` and the `OPTION_*` class names, and five copy `OptionDisplay`'s `data-promptbox-full-label` markup (`option-display.tsx:58-65`). **Until decided:** build a trigger the same way, `Button variant="ghost"` with `OPTION_BASE_CLASS_NAME`, `OPTION_INTERACTIVE_CLASS_NAME` and an inner `span` with `OPTION_CONTENT_CLASS_NAME`; copy the two label spans only when the trigger sits in the prompt box.
