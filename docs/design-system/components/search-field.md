# Search field

Filter or search what is next to it.

| | |
| --- | --- |
| Family | Fields |
| Modules | `search-field` |
| App import | `import { SearchField } from "@omnyo/shared-ui/search-field";` |
| Plugin import | `import { SearchField } from "@/components/ui/search-field";` Standalone plugins in this repository import `@omnyo/shared-ui/search-field` like the app. A plugin built outside this repository installs [`search-field.json`](../../../packages/plugin-registry/r/search-field.json) (pulls in `button`, `coarse-pointer-sizing`, `icon`, `input`, `utils`) |
| Source | [`search-field.tsx`](../../../packages/shared-ui/src/components/ui/search-field.tsx) |
| Catalog | Components → Search field (`components--search-field--overview`), example [`search-field.tsx`](../../../apps/app/.ladle/catalog/examples/search-field.tsx), page [`search-field.stories.tsx`](../../../apps/app/src/components/ui/search-field.stories.tsx) |
| Tests | [`search-field.test.tsx`](../../../apps/app/src/components/ui/search-field.test.tsx): the clear button empties the field and returns focus; Escape reaches the surface unless `clearOnEscape`, and never while composing; the owner's `onKeyDown` runs first and can stop the clear; combobox props, the ref and `aria-busy` reach the input. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

A [Text field](text-field.md) with a magnifier at the start, a clear button at the end once it has text, a spinner while results load, and a fill chosen by the surface it sits on. It is controlled: you hold the text. On 17 December 2026, 7 files use it: `SettingsRootList.tsx`, `ArchivedThreadsSettingsSection.tsx`, `RemotePathBrowser.tsx` and `NewTabFileSearch.tsx` in the app, Team Chat's `ChatSidebar.tsx` and `SearchModal.tsx`, and the Tasks work header.

## Use it for

- Filtering a list, a table or a board next to the field.
- Searching a page, with results that arrive from a server (`busy`).
- The input of a results list you drive with the arrow keys: pass `role="combobox"` and its ARIA props.

## Use something else when

| Situation | Use |
| --- | --- |
| Choosing from a long list with the keyboard, in a popover or palette | [Command list](command.md) |
| One line of text in a form | [Text field](text-field.md) |
| Choosing from a short known list | [Select](select.md) |
| A searchable list in a panel, with loading, empty and error states | The [List panel](../patterns/list-panel.md) pattern, which already holds a Search field |
| A full-page collection with search, filters and pages | [Resource list](resource-list.md), whose toolbar has its own search |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `SearchField` | component (`forwardRef<HTMLInputElement>`) | The field. The ref is the `input`, not the wrapper. `displayName` is `"SearchField"`. |

The surface class map (`SURFACE_CLASS`) is not exported.

## Props

Every native `input` attribute except `onChange`, `type` and `value` goes to the inner [Input](text-field.md) (so `autoComplete` is `"off"` unless you pass it). `className` is the exception: it goes to the wrapper.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `aria-label` | `string` | required | The field's name. It has no visible label. |
| `value` | `string` | required | The text. |
| `onValueChange` | `(value: string) => void` | required | Called on every edit, with `""` from the clear button and from `clearOnEscape`. |
| `surface` | `"plain" \| "raised" \| "recessed"` | `"plain"` | The fill, by what the field sits on. See below. |
| `busy` | `boolean` | `false` | Swaps the magnifier for a spinning `Spinner` and sets `aria-busy="true"`. Use it while results for the current text are on their way. |
| `clearOnEscape` | `boolean` | `false` | Escape empties a field that has text, and stops there (`preventDefault`, `stopPropagation`). Leave it off where Escape already closes the surface. |
| `disabled` | `boolean` | | Disables the input, dims the magnifier to 50 % and removes the clear button. |
| `onKeyDown` | `KeyboardEventHandler<HTMLInputElement>` | | Runs before the field's own Escape handling. Call `preventDefault()` to stop `clearOnEscape`. |
| `className` | `string` | | On the wrapper `div` (`relative w-full min-w-0`, `data-slot="search-field"`). For width and placement only. |
| `role` | `string` | `"searchbox"` | Override with `"combobox"`, with `aria-expanded`, `aria-controls`, `aria-activedescendant` and `aria-autocomplete`, for a results list. |
| `enterKeyHint` | `string` | `"search"` | The label of the phone keyboard's return key. |
| `spellCheck` | `boolean` | `false` | |
| `placeholder`, `autoFocus`, `name`, `id`, `aria-*`, `data-*` | | | Passed to the input. |
| `ref` | `Ref<HTMLInputElement>` | | The input. |

## Variants and sizes

Surfaces:

| `surface` | Field | Use for |
| --- | --- | --- |
| `plain` | Input's own: 1 px `border-input`, no fill | On the page or in a popover |
| `raised` | `bg-card`, with the border | On a grouped or tinted background, such as a recessed [Card](card.md) or the settings list |
| `recessed` | `border-transparent`, `bg-surface-recessed` and an inset shadow `0 1px 2px var(--shadow-color)` | A well in a sidebar, as Team Chat's conversation filter |

Sizes (the field takes [Text field](text-field.md)'s heights):

| | Mouse | Tablet (touch, 768 px and wider) | Phone (touch, under 768 px) |
| --- | --- | --- | --- |
| Field height | 28 px | 36 px | 40 px |
| Text | 13 px | 16 px | 16 px |
| Text inset from each side | 28 px (`pl-7 pr-7`) | 36 px | 36 px |
| Magnifier | 14 px, 8 px from the start | 14 px, 10 px from the start | 20 px, 10 px from the start |
| Clear button | 20 px (`icon-xs`), 4 px from the end | 36 px, at the end | 36 px, at the end |
| Clear glyph | 14 px X | 14 px X | 14 px X |

The catalog's Sizes facts give 14 px text with a mouse (`apps/app/src/components/ui/search-field.stories.tsx:193`). The field is `text-sm`, which is 13 px at the default text size (`theme.css:184`), so go by 13 px.

The magnifier and spinner are `text-subtle-foreground`; the clear button is a ghost [Button](button.md) in `text-muted-foreground`. A long query is cut with an ellipsis (`text-ellipsis`).

## States

| State | How it looks | Driven by |
| --- | --- | --- |
| Rest, empty | Magnifier, placeholder, no clear button | `value === ""` |
| Focus | Input's focus: `border-ring` and a 2 px outline in `ring` at 35 % | `:focus-visible` on the input |
| Filled | The clear button appears | `value !== ""` |
| Busy | The magnifier becomes a spinning `Spinner`; `aria-busy="true"` | `busy` |
| Disabled | Input at 50 %, magnifier at 50 %, no clear button | `disabled` |
| Invalid | Input's red border | `aria-invalid="true"`, passed through |
| Read-only | Input's recessed look. The clear button still shows and still calls `onValueChange("")` | `readOnly`, passed through |
| Hover | None on the field; the clear button has Button's ghost hover | |

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab, Shift+Tab | Moves to the field, then to its clear button. |
| Esc | With `clearOnEscape` and text in the field: empties it and stops there. Otherwise, when the field is empty, while an IME is composing, or when your `onKeyDown` called `preventDefault()`: it passes on to the dialog or panel around the field. |
| Return or Space on Clear search | Empties the field and moves focus back to it. |
| Return in the field | Nothing of its own. It submits a surrounding form; handle it in `onKeyDown` otherwise. |
| Arrow keys | Nothing of their own. Handle them in `onKeyDown` for a results list, as `plugins/team-chat/app/SearchModal.tsx:260` does. |

- The input is a `searchbox` named by `aria-label`; the clear button is named "Clear search"; the magnifier is hidden from screen readers.
- `busy` sets `aria-busy` on the input. Announce the number of results yourself if it matters.

## Touch and phones

The field grows to 36 px on a tablet and 40 px on a phone, the clear button to 36 px, and the magnifier to 20 px on a phone. The phone keyboard's return key reads Search (`enterKeyHint="search"`).

## Rules

- Do pass `surface` for the background it sits on, instead of a fill class.
- Do keep the text in state and pass `value` and `onValueChange`.
- Do turn on `clearOnEscape` where the field is the main thing in its panel (Settings filter, archived chats, Team Chat's sidebar). Leave it off in a dialog or popover that Escape should close.
- Do set `busy` while results for the current text load, not while the person types.
- `className` places the wrapper: width (`min-w-56 flex-1`, `max-w-xs`), margins, order. It cannot reach the input.
- Don't build a search box from an `Input` and an absolutely placed `Icon`. `DESIGN.md`: "Never an `Input` with an icon placed over it."

## Tokens it uses

Those of [Text field](text-field.md), plus `text-subtle-foreground` (magnifier, spinner), `text-muted-foreground` (clear button), `bg-card` (`raised`), `bg-surface-recessed` and `--shadow-color` (`recessed`), `COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS` from `coarse-pointer-sizing`, and the ghost `icon-xs` [Button](button.md). See [Color](../foundations/color.md), [Elevation](../foundations/elevation.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

Family [`search-fields`](../migration/search-fields.md). Counts are from 17 December 2026 and leave out tests and stories.

Recognise them by an `Icon name="Search"` (or `Filter`) placed `absolute` over an `Input` with `pl-8`, a raw `<input type="search">`, or a raw input inside a wrapper class named `*-search`. Regex: `name="Search"\s+className="pointer-events-none absolute|<input\b[^>]*\btype="search"|className="[a-z]+-(?:[a-z]+-)?search\b`. JSX spans lines, so line by line it finds only 7 of them (the CSS wrappers and one raw `type="search"`); the table lists 30 sites found by hand on 17 December 2026.

| Site | What it does |
| --- | --- |
| `apps/app/src/components/pickers/ModelReasoningPicker.tsx:2057` | `ModelSearchInput`: a 16 px Icon over an `Input` with `h-7 border-0 bg-transparent pl-8 text-xs`, `role="combobox"`. Leave it until the popover-header question in Open questions is settled |
| `apps/app/src/components/secondary-panel/GitDiffToolbar.tsx:165`, `:189` | A Filter icon over an `Input` with `h-8 rounded-lg pl-12 pr-8 text-xs`, a raw `size-6` clear button, its own Escape |
| `apps/app/src/components/promptbox/dock/NewChatDock.tsx:1213` | Raw `<input type="search">` with `h-7 … bg-surface-recessed px-2 text-xs` |
| `packages/shared-ui/src/components/ui/resource/toolbar.tsx:220` | Icon over an `Input` with `h-8 pl-8` in the Resource list toolbar |
| `packages/shared-ui/src/components/ui/branch-picker-primitives.tsx:160` | Icon over a borderless `Input` with `h-8 pl-8 text-xs`. Leave it until the popover-header question in Open questions is settled |
| `plugins/provider-acp-next/app.tsx:282`, `plugins/docs/app.tsx:1851` | Icon over an `Input` with `pl-8` |
| `plugins/workflows/src/worker-history.tsx:255`, `plugins/storage-retention/src/worktrees/app.tsx:1091`, `plugins/automations/src/recipe-chooser.tsx:1107` | Raw or plain `type="search"` inputs |
| `plugins/prompt-library/app.tsx:938` | Raw input beside its own spinner-or-magnifier icon |
| `standalone-plugins/workdesk/views.tsx:1145` (`.wd-search`), `standalone-plugins/canvas/components/project.tsx:2996` (`.cnv-project-search`), `standalone-plugins/chat-topics/components/task-overview.tsx:250` (`.ct-task-search`) | Icon and raw input in a CSS-styled wrapper |
| `standalone-plugins/skill-discovery/library-page.tsx:2393`, `marketplace-page.tsx:256`, `curated-browser.tsx:369`, `pack-explorer.tsx:149` | `.sd-search` and friends |
| `standalone-plugins/stats/app.tsx:487`, `standalone-plugins/sentry/src/ui/view.tsx:565`, `standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx:276` | Raw search inputs with their own field classes |
| `apps/app/src/components/settings/KeyboardSettingsSection.tsx:640`, `apps/app/src/components/thread/ThreadContinueControl.tsx:511`, `apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx:253`, `plugins/team-chat/app/ChatSidebar.tsx:1401`, `:1482`, `plugins/team-chat/app/SlackImportView.tsx:1662`, `plugins/memory/bot-learning-history.tsx:1056`, `standalone-plugins/workspace-github/components/repository-settings.tsx:220` | A plain `Input` used as a search or filter, with no icon (`ThreadContinueControl` and Team Chat at `h-8 text-xs`; `ThreadStorageSection` at 20 px with its own close button and Escape) |
| `standalone-plugins/workspace-github/components/workbench.tsx:389` | A local component also named `SearchField`: a combobox with token suggestions, `h-7 … bg-surface-recessed`, `focus-within:ring-1` |

Leave alone: the command palette input (`PALETTE_INPUT_CLASS` in `apps/app/src/components/commands/PaletteInputBand.tsx:3`), `CommandInput` in `command.tsx`, and the browser address bar (`BrowserTabContent.tsx:266`). Check the find-in-page bar (`apps/app/src/components/secondary-panel/BrowserFindBar.tsx:144`), which carries a match count and next and previous buttons.

## Example

```tsx
import { useState } from "react";
import { SearchField } from "@omnyo/shared-ui/search-field";

export function ChatFilter({ chats }: { chats: readonly string[] }) {
  const [query, setQuery] = useState("");
  const matches = chats.filter((chat) =>
    chat.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <div className="flex w-full max-w-xs flex-col gap-3">
      <SearchField
        aria-label="Search chats"
        placeholder="Search chats"
        value={query}
        onValueChange={setQuery}
        clearOnEscape
      />
      <ul className="flex flex-col gap-1 text-sm">
        {matches.map((chat) => (
          <li key={chat}>{chat}</li>
        ))}
      </ul>
    </div>
  );
}
```

## Open questions

- A `readOnly` field still shows the clear button, and pressing it calls `onValueChange("")`; only `disabled` hides it (`search-field.tsx:119`). **Until decided:** do not pass `readOnly`; use `disabled` for a field that must not change.
- There is no 24 px size and no borderless surface for a popover header, so `ModelSearchInput` (`ModelReasoningPicker.tsx:2057`) and `BranchPickerSearch` (`branch-picker-primitives.tsx:160`) keep a restyled `Input`. **Until decided:** use the 28 px field everywhere else, leave those two pickers as they are, and never pass `border-0` or a height to `SearchField`.
