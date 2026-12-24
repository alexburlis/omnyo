# Search fields

Hand-built search and filter boxes (an icon placed over an `Input`, a raw `type="search"` input, a plain `Input` that filters a list, a plugin CSS wrapper) move onto the shared search field. Target: [Search field](../components/search-field.md).

`SearchField` already draws the magnifier, the clear button, the busy spinner, the surface fill and the touch sizes, and handles Escape. A hand-built copy usually has one or two of these and its own sizes.

## Spot it

| Variant | What it looks like | Where |
| --- | --- | --- |
| A. Icon over an `Input` | An `Icon name="Search"` (or `Filter`) with `pointer-events-none absolute left-2.5 top-1/2 …`, then an `Input` with `pl-8` | `apps/app/src/components/pickers/ModelReasoningPicker.tsx:2066` (`ModelSearchInput`), `apps/app/src/components/secondary-panel/GitDiffToolbar.tsx:166` (Filter icon, own clear button and Escape), `plugins/docs/app.tsx:1851`, `plugins/provider-acp-next/app.tsx:282`, and in shared code `packages/shared-ui/src/components/ui/resource/toolbar.tsx:221` and `branch-picker-primitives.tsx:159` |
| B. Raw `type="search"` | A native search input with its own field classes | `apps/app/src/components/promptbox/dock/NewChatDock.tsx:1213`, `plugins/storage-retention/src/worktrees/app.tsx:1091`, `plugins/workflows/src/worker-history.tsx:255`, `standalone-plugins/sentry/src/ui/view.tsx:565`, `standalone-plugins/stats/app.tsx:487`, `standalone-plugins/chat-topics/components/task-overview.tsx:251`, Skill Discovery (`library-page.tsx:2394`, `marketplace-page.tsx:256`, `curated-browser.tsx:369`, `pack-explorer.tsx:149`) |
| C. A plain `Input` that filters | An `Input` with a "Search …" or "Filter …" placeholder and no icon, often resized to `h-8 text-xs` | `apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx:253`, `apps/app/src/components/settings/KeyboardSettingsSection.tsx:640`, `apps/app/src/components/thread/ThreadContinueControl.tsx:511`, `apps/app/src/components/sidebar/RailToolsLauncher.tsx:345` (combobox), `plugins/memory/bot-learning-history.tsx:1056`, `plugins/team-chat/app/ChatSidebar.tsx:1401`, `:1482`, `plugins/team-chat/app/SlackImportView.tsx:1662`, `standalone-plugins/workspace-github/components/repository-settings.tsx:220`, `standalone-plugins/canvas/components/share.tsx:272` (Add people by name, filters the teammates listed under it), `plugins/automations/src/recipe-chooser.tsx:1106` (`type="search"`) |
| D. Plugin CSS wrapper | A `*-search` class on a wrapper holding an icon and a raw input, or on the input | Workdesk `.wd-search` (`views.tsx:1145`), Canvas `.cnv-project-search` (`components/project.tsx:2995`), Chat Topics `.ct-task-search`, Skill Discovery `.sd-search`, `.sd-curated-search`, `.sd-marketplace-search`, `.sd-pack-skill-filter` (`app.css:955`), Stats `.stats-control-search`, State Machines `.stm-log-search` (`src/ui/log/InstanceLog.tsx:276`), Storage Retention worktrees `.wt-toolbar input` (`src/worktrees/style.css:122`, grid placement at `:147`) |
| E. Unbordered or local copies | A raw input with a magnifier or spinner beside it; a local component named `SearchField` | `plugins/prompt-library/app.tsx:938` (spinner while slow), `plugins/monaco-editor/components/FileTreePanel.tsx:159` (`type="text"`, own Escape), `standalone-plugins/workspace-github/components/workbench.tsx:389` (a local `SearchField` with token suggestions, imported by `app.tsx:65` and rendered at `app.tsx:1052`) |

Variant A, from `apps/app/src/components/pickers/ModelReasoningPicker.tsx`:

```tsx
<div className="relative min-w-0 flex-1">
  <Icon
    name="Search"
    className="pointer-events-none absolute left-1.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
  />
  <Input
    value={query}
    onChange={(event) => onQueryChange(event.target.value)}
    placeholder="Search models"
    aria-label="Search models"
    role="combobox"
    className="h-7 border-0 bg-transparent pl-8 pr-2 text-xs … focus-visible:ring-0"
  />
</div>
```

Variant D, from `standalone-plugins/workdesk/views.tsx`:

```tsx
<span className="wd-search">
  <Icon name="Search" className="size-3.5" />
  <input
    aria-label="Search actions and work"
    placeholder="Search…"
    value={search}
    onChange={(e) => setSearch(e.target.value)}
  />
</span>
```

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` (including the shared resource toolbar and branch picker) | `import { SearchField } from "@omnyo/shared-ui/search-field";` (inside `packages/shared-ui/src/components/ui`, import `./search-field`) |
| `plugins/*` | `import { SearchField } from "@/components/ui/search-field";` |
| `standalone-plugins/*` in this repository | `import { SearchField } from "@omnyo/shared-ui/search-field";` |
| A plugin built outside this repository | Install [`search-field.json`](../../../packages/plugin-registry/r/search-field.json) (pulls in `button`, `coarse-pointer-sizing`, `icon`, `input`, `utils`), then `@/components/ui/search-field`. |

### Prop mapping

| Hand-built | `SearchField` |
| --- | --- |
| `value={query} onChange={(e) => setQuery(e.target.value)}` | `value={query} onValueChange={setQuery}`. The field is controlled; keep the text in state. |
| `aria-label` | Required. A visible `<label htmlFor>` or `sr-only` label (`InstanceLog.tsx:273`) becomes `aria-label` with the same words. A field with no label takes the placeholder's words without the ellipsis: `aria-label="Filter teammates"` on `ChatSidebar.tsx:1401` and `SlackImportView.tsx:1662`. |
| `placeholder`, `autoFocus`, `id`, `maxLength`, `disabled`, `ref` | Pass through. `ref` reaches the input. |
| `type="search"` | Drop. The input gets `role="searchbox"`, `enterKeyHint="search"` and `spellCheck={false}`. |
| `role="combobox"`, `aria-expanded`, `aria-controls`, `aria-activedescendant`, `aria-autocomplete`, `aria-haspopup` | Pass through; they reach the input. |
| `onKeyDown` with arrow keys for a results list | Keep. It runs before the field's own Escape handling. |
| `onKeyDown` that empties the field on Escape | Delete it and pass `clearOnEscape`, where the field is the main thing in its panel. |
| `onKeyDown` that empties, then closes the popover or panel on a second Escape | Keep the close part in `onKeyDown`; leave `clearOnEscape` off so Escape reaches the surface (see [Search field](../components/search-field.md), Keyboard). |
| The `Icon` and its wrapper `div`, `pl-8`, `pl-12` | Delete. |
| A hand-made clear button | Delete. The field shows "Clear search" once it has text and puts focus back in the input. |
| A spinner swapped for the magnifier | `busy={isSlowSearch}`. |
| `bg-surface-recessed` on a sidebar well, `bg-card` on a tinted panel | `surface="recessed"` or `surface="raised"`; otherwise leave the default `plain`. |
| `h-7`, `h-8`, `text-xs`, `border-0 bg-transparent`, `focus-visible:ring-0` | Delete. There is no small or borderless search field; see below. |
| Width classes (`flex-1`, `min-w-56`, `max-w-xs`) | `className`. It sits on the wrapper and cannot reach the input. |

### A, C: an `Input` used as a search box

```tsx
// Before: plugins/provider-acp-next/app.tsx
<div className="relative">
  <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-subtle-foreground">
    <Icon name="Search" className="size-3.5" />
  </span>
  <Input
    type="search"
    value={query}
    placeholder="Search agents"
    aria-label="Search agents"
    className="pl-8"
    onChange={(event) => setQuery(event.target.value)}
  />
</div>

// After
import { SearchField } from "@/components/ui/search-field";

<SearchField
  aria-label="Search agents"
  placeholder="Search agents"
  value={query}
  onValueChange={setQuery}
/>
```

### B, D: a raw input in a plugin wrapper

1. Replace the wrapper and the input with one `SearchField`. Keep `aria-label` and `placeholder`.
2. Delete the `*-search` CSS block in the same commit. Plugin CSS is outside cascade layers, so a leftover `.wd-search input` or `.ct-task-search input` rule would restyle the shared input. Where the block also places the field in a grid (`.wt-toolbar input` at `style.css:147`: `grid-column: 1; grid-row: 2`), move that placement to the `SearchField` wrapper through `className` (`col-start-1 row-start-2`) and drop the `input` selector.
3. Pick `surface` by the background it sits on.

```tsx
// Before: standalone-plugins/chat-topics/components/task-overview.tsx
<label className="ct-task-search">
  <Icon name="Search" aria-hidden className="size-4" />
  <input
    type="search"
    aria-label="Find chats or processes"
    placeholder="Find chat, process or PID"
    value={search}
    disabled={!threads.length}
    onChange={(event) => setSearch(event.target.value)}
  />
</label>

// After
import { SearchField } from "@omnyo/shared-ui/search-field";

<SearchField
  aria-label="Find chats or processes"
  placeholder="Find chat, process or PID"
  value={search}
  disabled={!threads.length}
  onValueChange={setSearch}
/>
```

### E: a combobox with suggestions

`standalone-plugins/workspace-github/components/workbench.tsx:389` keeps its own suggestion list (no shared owner reads `repo:` and `author:` tokens). Replace only the box: the `div` with `focus-within:ring-1`, the `Icon` and the raw `input` become one `SearchField` with `surface="recessed"`, `role="combobox"` and the same ARIA props, `ref={inputRef}`, `onSelect`, `onFocus`, `onBlur` and `onKeyDown`. `SearchField` takes no `onChange`, and `onValueChange` gets only the text: move the body of the old `onChange` into `onValueChange` and read the caret from `inputRef.current?.selectionStart` instead of `event.target.selectionStart`. Rename the local component (for example `WorkFilterField`) so it no longer shadows the shared name, and rename its import and use in `standalone-plugins/workspace-github/app.tsx` (`:65`, `:1052`).

### When `SearchField` lacks what a site needs

| Need | Do |
| --- | --- |
| A borderless field in a popover header (`ModelSearchInput`, `BranchPickerSearch`) | There is no such surface. Add one to `SearchField` first, in its own commit with its catalog page, then migrate these two. Do not pass `border-0` (it cannot reach the input anyway). See the open question on [Search field](../components/search-field.md). |
| A 24 px or 32 px field with 12 px text | There is no size. Use the 28 px field. |
| A match count and previous and next buttons (`BrowserFindBar`) | No slot for trailing controls. Leave alone until the owner decides. |
| A search that runs on Return with a Search button | Not a search field: a query form. Keep `Input` (see Leave alone). |

### Fields that become `CommandInput`

Four filter fields here drive a hand-built result list that
[Menus and popovers](menus-and-popovers.md#hand-built-listbox--command) turns
into a `Command` list. There the field becomes the list's `CommandInput`, not
a `SearchField`:

| Field | Its list |
| --- | --- |
| `apps/app/src/components/promptbox/dock/NewChatDock.tsx:1213`, worktree search | The Start in popover's `MenuRow`s (`:1314`) |
| `apps/app/src/components/thread/ThreadContinueControl.tsx:511`, model filter | The retry models (`:535`) |
| `standalone-plugins/skill-discovery/curated-browser.tsx:373`, curated search | The curated results (`:453`, `:520`) |
| `standalone-plugins/canvas/components/share.tsx:272`, Add people by name | The teammate suggestions (`:285`) |

Move each one together with its list, in the same change as the Menus and
popovers site. If that change has to wait, move the field to `SearchField`
now; `CommandInput` replaces it later.

## Leave alone

| Site | Why |
| --- | --- |
| `CommandInput` in [Command list](../components/command.md), and the palettes (`apps/app/src/components/commands/PaletteShell.tsx:72`, `LazyCommandPaletteBody.tsx:40`, `ThreadSearchPalettePlaceholder.tsx:47`) | The palette's input band (`PALETTE_INPUT_CLASS`) |
| `apps/app/src/components/secondary-panel/BrowserTabContent.tsx:266` | The browser address bar |
| The suggestion list under Workspace GitHub's filter field (`workbench.tsx:502`, its options at `:509`) | Kept by recipe E: no shared list reads `repo:` and `author:` tokens inserted at the caret. |
| `apps/app/src/components/secondary-panel/BrowserFindBar.tsx:144` | Find in page: a match count, previous and next, its own keys. See Open questions. |
| `apps/app/src/components/secondary-panel/NewTabContentSearch.tsx:417` | A query form: Match case, a Search button and Esc to cancel a running search |
| Fields already on `SearchField` (`SettingsRootList.tsx`, `ArchivedThreadsSettingsSection.tsx`, `RemotePathBrowser.tsx`, `NewTabFileSearch.tsx`, `plugins/team-chat/app/ChatSidebar.tsx:840`, `SearchModal.tsx`, `plugins/tasks/views/work/header.tsx`) | Done. `standalone-plugins/workspace-github/app.tsx` is not among them: its `SearchField` is the local copy from `workbench.tsx` (recipe E). |
| `plugins/theme-preview/specimens.tsx:1118`, `plugins/plugin-api-docs/src/wireframes.tsx:962` | Specimens and drawings of the UI |
| A focus ring on a hand-built search box | [Focus rings](focus-rings.md) counts it too; it goes away with the box here |
| The same sites in [Control heights](control-heights.md) (an `Input` with `h-8 text-xs`) or in the [Text field](../components/text-field.md) resized-Input list | This family owns search and filter fields |

## Check your work

- Run the tests of the files you touched, through the build queue. Examples:
  - `node scripts/build-queue.mjs --label search-fields -- pnpm --filter @omnyo/app exec vitest run src/components/pickers/ModelReasoningPicker.test.tsx src/components/secondary-panel/GitDiffToolbar.test.tsx src/components/settings/KeyboardSettingsSection.test.tsx src/components/sidebar/RailToolsLauncher.test.tsx src/components/ui/search-field.test.tsx`
  - `node scripts/build-queue.mjs --label search-fields -- pnpm --filter omnyo-plugin-omnyo--prompt-library exec vitest run --config vitest.config.ts app.test.tsx`
  - `node scripts/build-queue.mjs --label search-fields -- pnpm --filter omnyo-plugin-workflows exec vitest run --config vitest.config.ts src/worker-history.test.tsx`
  - Then the package's `typecheck` through the queue.
- Tests that query `getByRole("searchbox")` work on `type="search"` inputs and on `SearchField`. A test that queried `getByRole("textbox", { name: "Search files" })` on a plain `Input` must switch to `searchbox`. A combobox keeps `combobox`. `fireEvent.change` still reaches `onValueChange`.
- Compare with the catalog: Components → Search field (`components--search-field--overview`). For the shared toolbar, also Components → Resource list.
- Look at each moved field: the magnifier at the start, the clear button after typing (and focus back in the field after pressing it), Escape (clears with `clearOnEscape`, otherwise closes the surface), `busy` spinner, `surface` against its background in light and dark, a coarse pointer (36 px on a tablet, 40 px on a phone, 36 px clear button), and forced colours (focus outline in `Highlight`). Check that no plugin CSS still pads or borders the input.

## Inventory

`type="search"` and a hand-placed icon each sit on a line of their own, so rules find them. A plain `Input` or raw input that filters a list carries nothing on one line that `SearchField` or `CommandInput` users do not also carry, so those are listed by hand.

```inventory
{
  "rules": [
    {
      "id": "raw-search-input",
      "pattern": "\\btype=\"search\"",
      "unless": "\\[type=\"search\"\\]",
      "fileTypes": ["tsx"],
      "exclude": ["packages/shared-ui/src/components/ui/search-field.tsx", "packages/plugin-registry"],
      "note": "A raw `input` or an `Input` with `type=\"search\"`. Move each to `SearchField`."
    },
    {
      "id": "icon-over-input",
      "pattern": "pointer-events-none absolute (?:left-[\\d.]+ top-1/2 [^\"]*-translate-y-1/2 text-(?:muted|subtle)-foreground|inset-y-0 left-[\\d.]+ flex [^\"]*items-center[^\"]*text-(?:muted|subtle)-foreground)",
      "fileTypes": ["tsx"],
      "exclude": ["packages/shared-ui/src/components/ui/search-field.tsx", "packages/plugin-registry"],
      "note": "A magnifier or filter icon placed over an `Input` by hand, including two in shared code (the resource toolbar and the branch picker)."
    },
    {
      "id": "search-wrapper-css",
      "pattern": "^(?::where\\([^)]*\\)\\s+)?\\.(?:[a-z][a-z0-9-]*-(?:search|search-field|search-input|filter-input|skill-filter)|wt-toolbar input)\\s*[{,]",
      "fileTypes": ["css"],
      "paths": ["plugins", "standalone-plugins"],
      "note": "Plugin CSS for a hand-built search box (top-level blocks only; media-query copies go with them). Delete the block with its last user; `.wt-toolbar input` at `style.css:147` is grid placement that moves to the field's `className`."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx", "symbol": "ThreadStorageSection", "note": "Search files `Input` in the section header, with its own blur-to-close." },
    { "file": "apps/app/src/components/settings/KeyboardSettingsSection.tsx", "symbol": "KeyboardSettingsSection", "note": "Search shortcuts `Input`." },
    { "file": "apps/app/src/components/thread/ThreadContinueControl.tsx", "symbol": "ThreadContinueControl", "note": "Filter models `Input` with `h-8 text-xs`." },
    { "file": "apps/app/src/components/sidebar/RailToolsLauncher.tsx", "symbol": "RailToolsLauncher", "note": "Find a tool `Input` with `role=\"combobox\"` over a grid of results; keep the ARIA props and `onKeyDown`." },
    { "file": "plugins/memory/bot-learning-history.tsx", "symbol": "KnowledgeFilters", "note": "Search knowledge `Input` with the `control` class." },
    { "file": "plugins/team-chat/app/ChatSidebar.tsx", "symbol": "ChatSidebarInner", "note": "Two Filter teammates `Input`s with `h-8 text-xs`; the first has no `aria-label`." },
    { "file": "plugins/team-chat/app/SlackImportView.tsx", "symbol": "SlackImportView", "note": "Filter teammates `Input` with `h-8 text-xs` and no `aria-label`." },
    { "file": "standalone-plugins/workspace-github/components/repository-settings.tsx", "symbol": "RepositorySettings", "note": "Search repositories `Input`." },
    { "file": "standalone-plugins/canvas/components/share.tsx", "symbol": "SharePanelView", "note": "Add people by name `Input` that filters the teammate buttons under it; keep the No teammate matches line. The buttons (285) are not this page's: list-rows hands them to menus-and-popovers as a Command list. If they become one, the field becomes its `CommandInput` and this site goes with them." },
    { "file": "standalone-plugins/workspace-github/components/workbench.tsx", "symbol": "SearchField", "lines": [447], "note": "Local copy with token suggestions; replace its box (the raw `role=\"combobox\"` input at 447), keep the list, rename it and its use in `app.tsx` (recipe E)." },
    { "file": "plugins/prompt-library/app.tsx", "symbol": "PromptLibraryPopup", "lines": [938], "note": "Raw input beside a magnifier that turns into a spinner; use `busy={isSlowSearch}`." },
    { "file": "plugins/monaco-editor/components/FileTreePanel.tsx", "symbol": "FileTreePanel", "lines": [159], "note": "Filter files raw `type=\"text\"` input; Escape clears, then closes the panel." },
    { "file": "standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx", "symbol": "InstanceLog", "lines": [286], "note": "`.stm-input stm-log-search` raw input with an `sr-only` label, which becomes its `aria-label`; delete `.stm-log-search`." },
    { "file": "standalone-plugins/workdesk/views.tsx", "symbol": "WorkdeskPage", "lines": [1146], "note": "`.wd-search` wrapper with an icon and a raw input; `aria-label=\"Search actions and work\"`. Delete `.wd-search` (`app.css:86`) in the same commit." },
    { "file": "standalone-plugins/canvas/components/project.tsx", "symbol": "ProjectCanvasBody", "lines": [3015], "note": "`.cnv-project-search` label with an icon and a raw input (Find a section or view)." },
    { "file": "apps/app/src/components/secondary-panel/GitDiffToolbar.tsx", "symbol": "Clear file filter (189)", "lines": [189], "note": "The filter box's own clear button. `SearchField`'s clear button replaces it and puts focus back in the field, as this one does; keep Escape → `onChange(null)` in `onKeyDown`. The box itself is counted by `icon-over-input` at 166; icon-buttons sends this button here." },
    { "file": "apps/app/src/components/secondary-panel/BrowserFindBar.tsx", "symbol": "Find in page input", "lines": [144], "leave": true, "note": "Find in page needs a match count, previous and next buttons and its own keys; `SearchField` has no trailing slot (Open questions)." },
    { "file": "apps/app/src/components/secondary-panel/BrowserTabContent.tsx", "symbol": "address bar input", "lines": [266], "leave": true, "note": "The browser's address and search bar (\"Enter a URL\"), not a search field." },
    { "file": "standalone-plugins/workspace-github/components/workbench.tsx", "symbol": "filter suggestion listbox", "lines": [509, 524], "leave": true, "note": "The local field's `role=\"listbox\"` of `repo:`, `author:` and `label:` tokens inserted at the caret, and its options. Recipe E keeps it: no shared list reads those tokens; menus-and-popovers leaves it for the same reason." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**31 matching lines in 26 files** (app 4 · plugins 8 · standalone plugins 17 · shared-ui 2), plus 16 listed by hand.

### `raw-search-input` — 14 lines in 14 files

A raw `input` or an `Input` with `type="search"`. Move each to `SearchField`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/onboarding/RecommendedSkillsStep.tsx](../../../apps/app/src/components/onboarding/RecommendedSkillsStep.tsx) | 339 |
| [apps/app/src/components/promptbox/dock/NewChatDock.tsx](../../../apps/app/src/components/promptbox/dock/NewChatDock.tsx) | 1015 |
| [plugins/automations/src/recipe-chooser.tsx](../../../plugins/automations/src/recipe-chooser.tsx) | 1107 |
| [plugins/provider-acp-next/app.tsx](../../../plugins/provider-acp-next/app.tsx) | 287 |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | 1092 |
| [plugins/workflows/src/worker-history.tsx](../../../plugins/workflows/src/worker-history.tsx) | 257 |
| [standalone-plugins/chat-topics/components/task-overview.tsx](../../../standalone-plugins/chat-topics/components/task-overview.tsx) | 253 |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | 566 |
| [standalone-plugins/skill-discovery/curated-browser.tsx](../../../standalone-plugins/skill-discovery/curated-browser.tsx) | 373 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 2404 |
| [standalone-plugins/skill-discovery/marketplace-page.tsx](../../../standalone-plugins/skill-discovery/marketplace-page.tsx) | 260 |
| [standalone-plugins/skill-discovery/pack-explorer.tsx](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | 151 |
| [standalone-plugins/stats/app.tsx](../../../standalone-plugins/stats/app.tsx) | 489 |
| [standalone-plugins/workspace-github/components/review-browser.tsx](../../../standalone-plugins/workspace-github/components/review-browser.tsx) | 285 |

### `icon-over-input` — 6 lines in 6 files

A magnifier or filter icon placed over an `Input` by hand, including two in shared code (the resource toolbar and the branch picker).

| File | Lines |
| --- | --- |
| [apps/app/src/components/pickers/ModelReasoningPicker.tsx](../../../apps/app/src/components/pickers/ModelReasoningPicker.tsx) | 2072 |
| [apps/app/src/components/secondary-panel/GitDiffToolbar.tsx](../../../apps/app/src/components/secondary-panel/GitDiffToolbar.tsx) | 166 |
| [packages/shared-ui/src/components/ui/branch-picker-primitives.tsx](../../../packages/shared-ui/src/components/ui/branch-picker-primitives.tsx) | 162 |
| [packages/shared-ui/src/components/ui/resource/toolbar.tsx](../../../packages/shared-ui/src/components/ui/resource/toolbar.tsx) | 223 |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 1885 |
| [plugins/provider-acp-next/app.tsx](../../../plugins/provider-acp-next/app.tsx) | 282 |

### `search-wrapper-css` — 11 lines in 7 files

Plugin CSS for a hand-built search box (top-level blocks only; media-query copies go with them). Delete the block with its last user; `.wt-toolbar input` at `style.css:147` is grid placement that moves to the field's `className`.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 122, 147 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 515 |
| [standalone-plugins/chat-topics/task-manager.css](../../../standalone-plugins/chat-topics/task-manager.css) | 123 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 91, 952, 1229, 1348 |
| [standalone-plugins/state-machines/src/styles/chrome.css](../../../standalone-plugins/state-machines/src/styles/chrome.css) | 990 |
| [standalone-plugins/stats/app.css](../../../standalone-plugins/stats/app.css) | 304 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 86 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx](../../../apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx) | `ThreadStorageSection` | Search files `Input` in the section header, with its own blur-to-close. |
| [apps/app/src/components/settings/KeyboardSettingsSection.tsx](../../../apps/app/src/components/settings/KeyboardSettingsSection.tsx) | `KeyboardSettingsSection` | Search shortcuts `Input`. |
| [apps/app/src/components/thread/ThreadContinueControl.tsx](../../../apps/app/src/components/thread/ThreadContinueControl.tsx) | `ThreadContinueControl` | Filter models `Input` with `h-8 text-xs`. |
| [apps/app/src/components/sidebar/RailToolsLauncher.tsx](../../../apps/app/src/components/sidebar/RailToolsLauncher.tsx) | `RailToolsLauncher` | Find a tool `Input` with `role="combobox"` over a grid of results; keep the ARIA props and `onKeyDown`. |
| [plugins/memory/bot-learning-history.tsx](../../../plugins/memory/bot-learning-history.tsx) | `KnowledgeFilters` | Search knowledge `Input` with the `control` class. |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | `ChatSidebarInner` | Two Filter teammates `Input`s with `h-8 text-xs`; the first has no `aria-label`. |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | `SlackImportView` | Filter teammates `Input` with `h-8 text-xs` and no `aria-label`. |
| [standalone-plugins/workspace-github/components/repository-settings.tsx](../../../standalone-plugins/workspace-github/components/repository-settings.tsx) | `RepositorySettings` | Search repositories `Input`. |
| [standalone-plugins/canvas/components/share.tsx](../../../standalone-plugins/canvas/components/share.tsx) | `SharePanelView` | Add people by name `Input` that filters the teammate buttons under it; keep the No teammate matches line. The buttons (285) are not this page's: list-rows hands them to menus-and-popovers as a Command list. If they become one, the field becomes its `CommandInput` and this site goes with them. |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | `SearchField`, lines 447 | Local copy with token suggestions; replace its box (the raw `role="combobox"` input at 447), keep the list, rename it and its use in `app.tsx` (recipe E). |
| [plugins/prompt-library/app.tsx](../../../plugins/prompt-library/app.tsx) | `PromptLibraryPopup`, lines 938 | Raw input beside a magnifier that turns into a spinner; use `busy={isSlowSearch}`. |
| [plugins/monaco-editor/components/FileTreePanel.tsx](../../../plugins/monaco-editor/components/FileTreePanel.tsx) | `FileTreePanel`, lines 159 | Filter files raw `type="text"` input; Escape clears, then closes the panel. |
| [standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx](../../../standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx) | `InstanceLog`, lines 286 | `.stm-input stm-log-search` raw input with an `sr-only` label, which becomes its `aria-label`; delete `.stm-log-search`. |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | `WorkdeskPage`, lines 1146 | `.wd-search` wrapper with an icon and a raw input; `aria-label="Search actions and work"`. Delete `.wd-search` (`app.css:86`) in the same commit. |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | `ProjectCanvasBody`, lines 3015 | `.cnv-project-search` label with an icon and a raw input (Find a section or view). |
| [apps/app/src/components/secondary-panel/GitDiffToolbar.tsx](../../../apps/app/src/components/secondary-panel/GitDiffToolbar.tsx) | `Clear file filter (189)`, lines 189 | The filter box's own clear button. `SearchField`'s clear button replaces it and puts focus back in the field, as this one does; keep Escape → `onChange(null)` in `onKeyDown`. The box itself is counted by `icon-over-input` at 166; icon-buttons sends this button here. |

## Left alone on purpose

0 more sites match this family but stay as they are, for the reason in each rule, plus 3 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/secondary-panel/BrowserFindBar.tsx](../../../apps/app/src/components/secondary-panel/BrowserFindBar.tsx) | `Find in page input`, lines 144 | Find in page needs a match count, previous and next buttons and its own keys; `SearchField` has no trailing slot (Open questions). |
| [apps/app/src/components/secondary-panel/BrowserTabContent.tsx](../../../apps/app/src/components/secondary-panel/BrowserTabContent.tsx) | `address bar input`, lines 266 | The browser's address and search bar ("Enter a URL"), not a search field. |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | `filter suggestion listbox`, lines 509, 524 | The local field's `role="listbox"` of `repo:`, `author:` and `label:` tokens inserted at the caret, and its options. Recipe E keeps it: no shared list reads those tokens; menus-and-popovers leaves it for the same reason. |

<!-- inventory:end -->

## Open questions

- The browser's find-in-page bar (`BrowserFindBar.tsx:144`) needs a match count and previous and next buttons, and `SearchField` has no slot for trailing controls. **Until decided:** leave it; it is in Leave alone.
- `ModelSearchInput` (`ModelReasoningPicker.tsx:2066`) and the shared branch picker's `BranchPickerSearch` (`branch-picker-primitives.tsx:159`) want a borderless search box in a popover header, which `SearchField` cannot draw. It could gain a `surface` for that, or a small size. **Until decided:** leave these pickers as they are; do not pass `border-0` to `SearchField`.
