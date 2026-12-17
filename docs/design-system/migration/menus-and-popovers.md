# Menus and popovers

Hand-built menus, pickers and floating panels move onto the shared overlays, and shared menus stop overriding their own size and phone title. Target: [Dropdown menu](../components/dropdown-menu.md), [Popover](../components/popover.md), [Command](../components/command.md) and [Context menu](../components/context-menu.md).

The shared overlays do what the hand-built copies skip:

- They add the plugin portal scope through `usePortalScopeProps()`, so the hand-written `data-omnyo-portaled-overlay`, `data-omnyo-plugin-root` and `data-omnyo-plugin` attributes can go.
- They draw the raised material: `bg-(--material-raised)` with its blur filter, `shadow-(--material-shadow-raised)`, `rounded-xl`.
- They handle arrow keys, Home and End, typeahead, Esc and focus return.
- In a window under 768 px wide (`COMPACT_VIEWPORT_QUERY`, `(max-width: 767px)`, any pointer) `DropdownMenuContent` and `PopoverContent` become a bottom sheet. The sheet is announced by `mobileTitle`, which defaults to "Menu" and "Options".

This page holds the hand-written versions that four component pages send here: [Dropdown menu](../components/dropdown-menu.md#hand-written-versions-to-replace), [Popover](../components/popover.md#hand-written-versions-to-replace), [Command](../components/command.md#hand-written-versions-to-replace) and [Context menu](../components/context-menu.md#hand-written-versions-to-replace).

Ownership with other families:

| Site | Owner |
| --- | --- |
| Chat Topics `HoverHint` (`.ct-hint`, `app.tsx:639`) and `useHint` (`.ct-tip`, `components/hint.tsx`) | [Tooltips](tooltips.md). Excluded here. |
| Modal dialogs (`aria-modal`, the Sentry and Skill Discovery modals) | [Dialogs](dialogs.md). Their files are excluded from the `role="dialog"` rule. |
| The blur on the Glance companion panel | [Materials](materials.md) points here: moving the panel to `PopoverContent` removes it. |
| `.pa-inline-error` inside the Project Actions overflow menu | [Notices](notices.md). |
| The Workspace GitHub filter suggestion list (`workbench.tsx:504`) | Stays, as [Search fields](search-fields.md) says: no shared list reads `repo:` and `author:` tokens. |

## Spot it

| Variant | What it looks like | Example |
| --- | --- | --- |
| Hand-built menu | `role="menu"` on a `div` or `PopoverContent`, with its own `querySelectorAll('[role="menuitem"]')` arrow-key handler; the rows are raw `role="menuitem"` or `"menuitemradio"` buttons, and the trigger a raw button with `aria-expanded` | [`PaneTabStrip.tsx:632`](../../../apps/app/src/views/thread-detail/PaneTabStrip.tsx), [`PaneMaximizeButton.tsx:201`](../../../apps/app/src/views/thread-detail/PaneMaximizeButton.tsx), [`AccountCard.tsx:449`](../../../apps/app/src/components/sidebar/AccountCard.tsx) |
| `<details>` menu | A `<details>` styled as a menu or filter panel; its `<summary>` is the trigger | [`standalone-plugins/project-actions/bar-view.tsx:471`](../../../standalone-plugins/project-actions/bar-view.tsx), [`standalone-plugins/skill-discovery/library-page.tsx:202`](../../../standalone-plugins/skill-discovery/library-page.tsx) |
| Role override | `DropdownMenuItem role="menuitemradio"` or `"menuitemcheckbox"` with `aria-checked` and a hand-drawn `Check` | [`ThreadLifecycleFilter.tsx:33`](../../../apps/app/src/components/thread/ThreadLifecycleFilter.tsx), [`resource/toolbar.tsx:764`](../../../packages/shared-ui/src/components/ui/resource/toolbar.tsx), [`PaletteThreadViewMenu.tsx:126`](../../../apps/app/src/components/commands/PaletteThreadViewMenu.tsx), [`PromptBoxActionsMenu.tsx:327`](../../../apps/app/src/components/promptbox/PromptBoxActionsMenu.tsx) |
| Hand-built listbox | `role="listbox"` with `role="option"` rows and its own `ArrowDown` handler | [`NewTabFileSearch.tsx:938`](../../../apps/app/src/components/secondary-panel/NewTabFileSearch.tsx), [`plugins/prompt-library/app.tsx:1001`](../../../plugins/prompt-library/app.tsx), the multi-select category list [`PluginBrowseControls.tsx:548`](../../../apps/app/src/components/plugin/management/PluginBrowseControls.tsx) |
| Hand-built listbox with no roles | Result rows that the search field's own `ArrowDown`, `ArrowUp` and `Enter` handler highlights, marked with `aria-selected` on a plain button or `data-highlighted` on the row | [`plugins/team-chat/app/SearchModal.tsx:398`](../../../plugins/team-chat/app/SearchModal.tsx), [`standalone-plugins/skill-discovery/curated-browser.tsx:453`](../../../standalone-plugins/skill-discovery/curated-browser.tsx), `:520` |
| Menu rows in a popover | Full-width raw buttons with their own hover fill listed inside `PopoverContent`, with no menu role and no arrow keys | [`AccountCard.tsx:179`](../../../apps/app/src/components/sidebar/AccountCard.tsx) (`CARD_ROW_CLASS`, 10 rows), [`standalone-plugins/glance/components/dev-servers.tsx:276`](../../../standalone-plugins/glance/components/dev-servers.tsx) (`popoverActionRowClass`), [`plugins/tasks/views/work/detail.tsx:264`](../../../plugins/tasks/views/work/detail.tsx) (owner), [`NewChatDock.tsx:1314`](../../../apps/app/src/components/promptbox/dock/NewChatDock.tsx) (`MenuRow`), [`ThreadContinueControl.tsx:535`](../../../apps/app/src/components/thread/ThreadContinueControl.tsx) (models), [`standalone-plugins/canvas/components/share.tsx:285`](../../../standalone-plugins/canvas/components/share.tsx) (teammates) |
| Create row in `CommandEmpty` | A raw button that copies the `CommandItem` look (`rounded-sm px-2 py-1.5 hover:bg-accent`) inside `CommandEmpty`, so arrow keys and Return never reach it | [`plugins/tasks/views/detail/rail.tsx:312`](../../../plugins/tasks/views/detail/rail.tsx), [`plugins/tasks/views/manage/new-task-dialog.tsx:659`](../../../plugins/tasks/views/manage/new-task-dialog.tsx) |
| Hand-built floating panel | `createPortal` placed from `getBoundingClientRect`, an `absolute bottom-full` panel, or `popover="manual"`, often with `role="dialog"`; its raw trigger button sets `aria-expanded` (and sometimes `aria-haspopup="dialog"`) by hand | [`standalone-plugins/glance/components/companion.tsx:401`](../../../standalone-plugins/glance/components/companion.tsx) (trigger `:355`), [`plugins/storage-retention/src/worktrees/sidebar.tsx:506`](../../../plugins/storage-retention/src/worktrees/sidebar.tsx) (triggers `:437`, `:478`), [`plugins/team-chat/app/MessageComposer.tsx:1265`](../../../plugins/team-chat/app/MessageComposer.tsx), [`standalone-plugins/chat-topics/components/task-manager.tsx:265`](../../../standalone-plugins/chat-topics/components/task-manager.tsx) |
| Menu size or scroll by `className` | `DropdownMenuContent className="min-w-44"`, `"w-72"`, `"max-h-72 overflow-y-auto"` | [`ArchivedThreadsSettingsSection.tsx:90`](../../../apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx), [`plugins/tasks/views/list/filter-bar.tsx:66`](../../../plugins/tasks/views/list/filter-bar.tsx) |
| No phone title | `DropdownMenuContent` without `mobileTitle` (40 of 67 tags, counting the theme specimen), so the phone sheet is called "Menu" | [`ProjectActionsMenu.tsx:252`](../../../apps/app/src/components/project/ProjectActionsMenu.tsx), [`standalone-plugins/branch-tree/app.tsx:143`](../../../standalone-plugins/branch-tree/app.tsx) |
| Restyled popover surface | `PopoverContent` whose `className` sets the radius, fill, border or shadow | [`MicrophonePreferencesPopoverContent.tsx:20`](../../../apps/app/src/components/promptbox/MicrophonePreferencesPopoverContent.tsx) |
| Items written twice | The same rows as `DropdownMenuItem` and again as `ContextMenuItem` | [`PaneHeaderContextMenu.tsx:173`, `:217`](../../../apps/app/src/views/thread-detail/PaneHeaderContextMenu.tsx) |

```tsx
// Hand-built menu — apps/app/src/views/thread-detail/PaneTabStrip.tsx:630
<PopoverContent align="end" sideOffset={6} className="w-60 p-1">
  <div
    role="menu"
    aria-label="Hidden pane tabs"
    className="flex flex-col gap-0.5"
    onKeyDown={(event) => {
      const items = Array.from(
        event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
      );
```

```tsx
// Role override — apps/app/src/components/thread/ThreadLifecycleFilter.tsx:31
<DropdownMenuItem
  key={option.value}
  role="menuitemcheckbox"
  aria-checked={checked}
  title={required ? "Keep at least one filter selected" : undefined}
  onSelect={(event) => { event.preventDefault(); … }}
>
```

```tsx
// Hand-built floating panel — plugins/team-chat/app/MessageComposer.tsx:1263
{emojiPickerOpen ? (
  <div
    role="dialog"
    aria-label="Emoji picker"
    className="absolute bottom-full left-0 z-20 mb-1.5 w-60 rounded-xl border border-border bg-card p-2 shadow-md"
  >
```

```tsx
// Hand-built floating panel — standalone-plugins/glance/components/companion.tsx:397
createPortal(
  <div
    ref={panelRef}
    role="dialog"
    aria-label="Chat card"
    data-omnyo-portaled-overlay=""
    data-omnyo-plugin-root=""
    data-omnyo-plugin={pluginId}
    style={{ left: panel.left, top: panel.top, maxHeight: panel.maxHeight }}
    className="fixed z-50 flex w-96 … rounded-xl border border-border-hairline bg-(--material-raised) p-0 backdrop-blur-xl … shadow-(--material-shadow-float) …"
  >
```

The plugin CSS that goes with the floating panels:

| Class | File | What it sets |
| --- | --- | --- |
| `.wt-side-popover` | [`plugins/storage-retention/src/worktrees/style.css:766`](../../../plugins/storage-retention/src/worktrees/style.css) | `position: fixed`, `z-index: 100`, `min(380px, …)` wide, 9 px radius, `--popover` fill, its own shadow, 11 px type |
| `.stm-shortcuts` | [`standalone-plugins/state-machines/src/styles/graph.css:780`](../../../standalone-plugins/state-machines/src/styles/graph.css) | `absolute`, 12 px from the left, 60 px from the bottom, 320 px wide, 12 px radius, `--popover`, `--shadow-md` |
| `.pa-popover`, `.pa-error-popover` | [`standalone-plugins/project-actions/app.css:369`](../../../standalone-plugins/project-actions/app.css), `:173` | `absolute` under the trigger, `z-index` 100 and 110, 10 px radius, `--popover` |
| `.sd-filters`, `.sd-filter-fields` | [`standalone-plugins/skill-discovery/app.css:183`](../../../standalone-plugins/skill-discovery/app.css), `:198` | A `<details>` with an absolute field panel |

## Recipe

Split the work into pull requests of about 40 sites at most, as the [playbook](README.md) says: menu props (`mobileTitle`, `size`, `scrollable`) first, then hand-built menus and role overrides, then floating panels and pickers.

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `@omnyo/shared-ui/dropdown-menu`, `@omnyo/shared-ui/popover`, `@omnyo/shared-ui/hover-card`, `@omnyo/shared-ui/command`, `@omnyo/shared-ui/action-menu-items` |
| `plugins/*` | `@/components/ui/dropdown-menu`, `@/components/ui/popover`, `@/components/ui/hover-card`, `@/components/ui/command`, `@/components/ui/action-menu-items` |
| `standalone-plugins/*` in this repository | The same `@omnyo/shared-ui/…` paths as the app |
| A plugin built outside this repository | Install [`dropdown-menu.json`](../../../packages/plugin-registry/r/dropdown-menu.json) (pulls in `@radix-ui/react-dropdown-menu`, `coarse-pointer-sizing`, `icon`, `menu-item-hover`, `menu-styles`, `motion`, `portal-scope`, `responsive-overlay`, `utils`), [`popover.json`](../../../packages/plugin-registry/r/popover.json) (pulls in `@radix-ui/react-popover`, `motion`, `portal-scope`, `responsive-overlay`, `use-pointer-coarse`, `utils`), [`command.json`](../../../packages/plugin-registry/r/command.json) or [`action-menu-items.json`](../../../packages/plugin-registry/r/action-menu-items.json), then import from `@/components/ui/…` |

`useHoverPopover` lives in the app (`apps/app/src/components/ui/hooks/use-hover-popover.ts`); plugins cannot import it.

### Menu size and scroll → `size` and `scrollable`

`DropdownMenuContent` is at least 112 px wide (`min-w-28`). `className` may add `max-w-*`, `w-max` or `min-w-[var(--radix-dropdown-menu-trigger-width)]`; any other width or scroll class becomes a prop. On a phone the same `className` lands on the sheet body, so a fixed width there narrows the sheet.

| Class | Prop |
| --- | --- |
| `min-w-40` | `size="compact"` (160 px) |
| `min-w-44` | `size="default"` (176 px) |
| `min-w-52`, `w-52` | `size="wide"` (208 px) |
| `max-h-72 overflow-y-auto` | `scrollable`. The cap grows from 288 px to `min(24rem, 100vh - 2rem)`. |
| `min-w-48`, `w-56`, `min-w-56`, `w-60`, `min-w-60`, `w-64`, `min-w-64`, `w-72` | No size step yet. See "When the target lacks something". |
| `w-max`, `max-w-*`, `min-w-[var(--radix-dropdown-menu-trigger-width)]` | Allowed. Keep. |

```tsx
// Before — plugins/tasks/views/list/filter-bar.tsx:66
<DropdownMenuContent align="start" className="min-w-44">
// After
<DropdownMenuContent align="start" size="default" mobileTitle={label}>
```

### Phone title → `mobileTitle`

Pass the menu's name: the trigger's visible label or its `aria-label` ("Sort", "Project actions", "Open with"). Never leave the default "Menu" on a new menu.

### Role override → checkbox and radio items

```tsx
// Before — apps/app/src/components/thread/ThreadLifecycleFilter.tsx:31
<DropdownMenuItem
  key={option.value}
  role="menuitemcheckbox"
  aria-checked={checked}
  title={required ? "Keep at least one filter selected" : undefined}
  onSelect={(event) => {
    event.preventDefault();
    if (required) return;
    onChange(next);
  }}
>
  {option.label}
  <span className="ml-auto inline-flex size-4 items-center justify-center">
    {checked && <Icon name="Check" className="size-4" />}
  </span>
</DropdownMenuItem>

// After
<DropdownMenuCheckboxItem
  key={option.value}
  checked={checked}
  title={required ? "Keep at least one filter selected" : undefined}
  onSelect={(event) => event.preventDefault()}
  onCheckedChange={() => {
    if (required) return;
    onChange(next);
  }}
>
  {option.label}
</DropdownMenuCheckboxItem>
```

Keep the `required` check in the handler rather than `disabled={required}`: a disabled item drops to 50 % opacity and leaves the keyboard path, which the hand-built row did not do.

| Hand-built piece | Shared piece |
| --- | --- |
| `role="menuitemcheckbox"`, `aria-checked` | `DropdownMenuCheckboxItem checked` |
| `role="menuitemradio"`, `aria-checked` in a list | `DropdownMenuRadioGroup value onValueChange` around `DropdownMenuRadioItem value` |
| A hand-drawn `Icon name="Check"`: a trailing `ml-auto` slot, or `opacity-0`/`opacity-100` | Delete. In a floating menu the item draws the check in a 14 px slot on the left (`MENU_INDICATOR_SLOT_CLASS`); in the phone sheet it draws it on the right. |
| `onSelect={(event) => event.preventDefault()}` to keep the menu open | Keep it. |
| `title` or `aria-label` on the item | Keep it. In a floating menu `DropdownMenuCheckboxItem` passes it to the row (`dropdown-menu.tsx:339`), and [`PaletteThreadViewMenu.test.tsx:85`](../../../apps/app/src/components/commands/PaletteThreadViewMenu.test.tsx) checks it. The phone sheet drops it (`dropdown-menu.tsx:290`), so when the reason must show on a phone, also add a `DropdownMenuLabel`. |
| An `isCompactViewport` branch that swaps `DropdownMenuRadioItem` for hand-built rows (`PromptBoxActionsMenu.tsx:323`) | Delete the branch. `DropdownMenuRadioGroup` and `DropdownMenuRadioItem` already draw `menuitemradio` buttons in the phone sheet. |
| A sort row with a direction arrow (`PaletteThreadViewMenu.tsx:126`, `resource/toolbar.tsx:764`, `:794`) | Waits; see "When the target lacks something". |
| The same rows in a dropdown and a context menu | `ActionMenuCheckboxItem` and `ActionMenuRadioGroup` with `surface` |

### Hand-built menu → `DropdownMenu`

| Site | Becomes |
| --- | --- |
| `AccountCard.tsx:449`, the Theme disclosure | A `DropdownMenu` whose trigger is the Theme row (`:419`, `DropdownMenuTrigger asChild`) and whose content is a `DropdownMenuRadioGroup` with System, Light and Dark (the `menuitemradio` buttons at `:493`). Delete the arrow-key, Home, End and Escape handler, `themeOpen`, `aria-haspopup`, `aria-expanded`, the turning chevron and the hand-drawn `Check`. See the example below. |
| `PaneTabStrip.tsx:632`, hidden tabs | `DropdownMenu` with one `DropdownMenuItem` per tab (`:672`). The `+N` chip (`:598`) becomes `DropdownMenuTrigger asChild` around `Button variant="ghost"` at the default size (28 px, 36 px on a coarse pointer, as the chip is today) holding the count and the urgency mark. Each row also has its own Close button (`:707`), which a menu row cannot hold today. |
| `PaneMaximizeButton.tsx:201`, pane arrangement | Opens on hover (`useHoverPopover`, 400 ms in, 100 ms out) and shows 4 glyphs in a grid (`role="menuitem"` buttons at `:236` and `:262`). `DropdownMenu` has neither. |
| `bar-view.tsx:471`, `<details className="pa-menu">` | A controlled `Popover`, not `DropdownMenu`. Each overflow row is a full action (`renderAction(action, true)`, `bar-view.tsx:485`, built at `:217`): run and stop buttons, an inline Quit confirm, status lines, an inline error with Dismiss, and its own `ResourceContextMenu`. A menu item cannot hold these. Put a `button` holding the summary's glyphs inside `PopoverTrigger asChild` and keep its `aria-label`. Use `PopoverContent align="end" mobileTitle="Project actions"` with a scope class such as `pa-overflow`, and rename the `.pa-popover …` descendant rules (`app.css:384` to `:428`) to it. Point the `.pa-menu summary` rules (`app.css:10`, `:43`, `:49`, `:169`, `:359`) at the new button, and turn the `[open]` rules (`:44`, `:363`) into `[data-state="open"]`. Delete `.pa-menu` (`:355`), the `::-webkit-details-marker` rule (`:366`) and the `.pa-popover` surface (`:369`). Update [`tests/bar-view.test.ts`](../../../standalone-plugins/project-actions/tests/bar-view.test.ts), which finds `details` and `summary` (lines 114, 183, 204). |

The Account Card Theme menu:

```tsx
// Before — apps/app/src/components/sidebar/AccountCard.tsx:419
<button ref={themeButtonRef} type="button" className={CARD_ROW_CLASS}
  aria-haspopup="menu" aria-expanded={themeOpen} onClick={() => setThemeOpen((current) => !current)}>
  <Icon name="Palette" … />
  <span className="min-w-0 flex-1 truncate">Theme</span>
  …
</button>
{themeOpen ? (
  <div role="menu" aria-label="Theme" onKeyDown={/* arrows, Home, End, Escape */}>
    {THEME_OPTIONS.map((option) => (
      <button key={option.value} type="button" role="menuitemradio"
        aria-checked={themePreference === option.value} onClick={() => setPreferredTheme(option.value)} …>
        <Icon name="Check" … />
        <span>{option.label}</span>
      </button>
    ))}
  </div>
) : null}

// After
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";

<DropdownMenu>
  <DropdownMenuTrigger asChild>
    <button type="button" className={CARD_ROW_CLASS}>
      <Icon name="Palette" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">Theme</span>
      <span className="text-muted-foreground">{themeLabel}</span>
    </button>
  </DropdownMenuTrigger>
  <DropdownMenuContent side="right" align="start" size="compact" mobileTitle="Theme">
    <DropdownMenuRadioGroup value={themePreference} onValueChange={(next) => setPreferredTheme(next as ThemePreference)}>
      {THEME_OPTIONS.map((option) => (
        <DropdownMenuRadioItem key={option.value} value={option.value}>{option.label}</DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  </DropdownMenuContent>
</DropdownMenu>
```

`CARD_ROW_CLASS` on the trigger changes with the other Account Card rows (see "Menu rows in a popover" below).

### Hand-built listbox → `Command`

Follow the [Command example](../components/command.md#example): `Command` with `CommandInput`, `CommandList`, `CommandEmpty`, `CommandGroup` and `CommandItem`. Delete the `ArrowDown`/`ArrowUp`/`Enter` handler, `aria-activedescendant` and the `role="option"` rows. `NewTabFileSearch` maps each `section` to a `CommandGroup heading`; `LauncherTile` (`:312`) and `FileResultRow` (`:353`) become `CommandItem`s that keep their `id`, `disabled`, `appCommandTarget` and `ContextMenu`. The prompt library's preview pane stays beside `CommandList`; each row (`app.tsx:776`) becomes a `CommandItem onSelect={() => choose(row)}` that takes the selected and hover fill, its stretched click body (`:787`) goes, and the `ResourceContextMenu` wrapper and the star toggle stay beside it.

| Site | Becomes |
| --- | --- |
| `plugins/team-chat/app/SearchModal.tsx:398`, search results with no roles | `Command shouldFilter={false} label="Search messages"`: the `SearchField` and its `onKeyDown` become `CommandInput value={query} onValueChange={setQuery}`, and each result a `CommandItem value={item.message.id} onSelect={() => selectResult(item)}` inside its `ResourceContextMenu`. Delete `selectedIndex`, `clampedIndex` and `onMouseEnter`; cmdk moves the highlight with the pointer and the keys. |
| `standalone-plugins/skill-discovery/curated-browser.tsx:453`, `:520`, installed and catalog matches | The same: `CommandInput` for the curated search, a `CommandGroup` for installed matches and one for the catalog, a `CommandItem` per `sd-curated-primary` button. Delete `highlight`, `data-highlighted` and the `ArrowDown`/`Enter` handlers on the list (`:278`) and the field (`:384`). The trailing `.sd-curated-install` button stays a button beside the item ([Buttons](buttons.md)). |
| `PluginBrowseControls.tsx:548`, the multi-select category list | Not `Command`: the shared multi-select menu, as [Resource list](../components/resource-list.md#hand-written-versions-to-replace) says. See below. |

```tsx
// Before — plugins/team-chat/app/SearchModal.tsx:398
<button type="button" aria-selected={isSelected}
  onMouseEnter={() => setSelectedIndex(idx)} onClick={() => selectResult(item)}
  className={`block w-full rounded-xl border p-2.5 text-left … ${isSelected ? "border-transparent bg-surface-selected" : "border-border bg-card hover:bg-state-hover"}`}>
  …
</button>

// After
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";

<Command shouldFilter={false} label="Search messages">
  <CommandInput value={query} onValueChange={setQuery} placeholder="Search channels and direct messages…" />
  <CommandList>
    <CommandEmpty>No matching messages found.</CommandEmpty>
    {results.map((item) => (
      <ResourceContextMenu key={item.message.id} label="Search result" items={…}>
        <CommandItem value={item.message.id} onSelect={() => selectResult(item)}>
          …
        </CommandItem>
      </ResourceContextMenu>
    ))}
  </CommandList>
</Command>
```

The plugin category list moves to the shared multi-select menu items that the Source filter beside it already uses (`PluginBrowseControls.tsx:201`):

```tsx
// Before — apps/app/src/components/plugin/management/PluginBrowseControls.tsx:548
<div role="listbox" aria-label="Plugin categories" aria-multiselectable={true} className="max-h-64 overflow-y-auto">
  {options.map((option) => (
    <button key={option.id} type="button" role="option" aria-selected={selected.has(option.id)}
      onClick={() => toggle(option.id)} onKeyDown={(event) => focusCategoryOption(event, listElement)} …>
      <span data-category-option-count …>{option.count.toLocaleString()}</span>
      <span …>{option.label}</span>
      <CategoryOptionCheckbox enabled={selected.has(option.id)} />
    </button>
  ))}
</div>
<button type="button" disabled={value.length === 0} onClick={clearSelection} …>Clear filter</button>

// After: the "Category" page of the Filter & sort menu
import { ResourceMultiSelectMenuItems } from "@omnyo/shared-ui/resource-list";

<ResourceMultiSelectMenuItems
  label="Category"
  selectedValues={value}
  options={options.map((option) => ({ id: option.id, label: option.label, description: `${option.count.toLocaleString()} plugins` }))}
  onChange={onChange}
  compact
  clearInFooter
  showHeading={false}
/>
```

The standalone Category control (`PluginBrowseCategoryFilter`, a `Popover`) becomes `ResourceMultiSelectMenu label="Category" icon="SlidersHorizontal" showLabel compact clearInFooter showHeading={false}`, like the Source control (`sourceProps`, `PluginBrowseControls.tsx:149`). Delete `CategoryOptionCheckbox`, `focusCategoryOption`, `categoryOptionElements` and the scroll fade. The count moves into the option's `description` or `leading`.

### Menu rows in a popover

A list of raw buttons inside `PopoverContent` is a menu when each row runs an action or picks one value, and a picker when it has a search field. Move it onto the shared part; where the popover also holds other content and cannot be a menu, keep the buttons and give them the shared menu item classes.

| Site | Becomes |
| --- | --- |
| `standalone-plugins/glance/components/dev-servers.tsx:276`, `:300`, `:312` (`popoverActionRowClass`: Restart, Retry or Refresh, Copy URL; Open is the `UrlLink` above them) | `DropdownMenu` with the server facts (status, `ServerMetaRow`, guidance and error lines) in a `DropdownMenuLabel` and one `DropdownMenuItem` per action, `mobileTitle={endpoint}`; `w-60` stays until a size step exists. Open stays a link: `DropdownMenuItem asChild` around the `UrlLink`. Delete `popoverActionRowClass`. |
| `plugins/tasks/views/work/detail.tsx:264`, owner choices | `DropdownMenu` with a `DropdownMenuRadioGroup value={detail.owner?.userId ?? "none"}` and a `DropdownMenuRadioItem` per member plus "No owner" (`value="none"`); `onValueChange` calls `onOwnerChange` with `null` for `"none"`, and `mobileTitle="Owner"`. The trigger at `:237` goes in `DropdownMenuTrigger asChild`. |
| `NewChatDock.tsx:1314`, `MenuRow` in the Start in popover | `Command` inside the `PopoverContent`: the worktree search (`:1213`) becomes `CommandInput`, each `MenuHeading` a `CommandGroup heading`, each `MenuRow` a `CommandItem` with its trailing `Check`. Delete `MENU_ROW_CLASS_NAME`. |
| `ThreadContinueControl.tsx:535`, retry models | `Command` inside the `PopoverContent`: the filter `Input` (`:511`) becomes `CommandInput`, the list `CommandList`, "No matching models" `CommandEmpty`, and each model a `CommandItem onSelect={() => submitContinue(option.value)}` with the "Failed" mark at the end. |
| `standalone-plugins/canvas/components/share.tsx:285`, teammate suggestions under "Add people by name" | `Command shouldFilter={false} label="Add people"` around the field and the suggestions, inside the same `PopoverContent` (the share choices and the Share button stay outside it): the `Input` (`:272`) becomes `CommandInput value={query} onValueChange={setQuery}`, and while `query.trim()` is set a `CommandList` holds `CommandEmpty` ("No teammate matches …") and one `CommandItem value={person.userId} onSelect={…}` per candidate with its `PersonAvatar`; keep `placeholder="Add people by name"`. Arrow keys and Return then reach the suggestions, which today only a click does. [`tests/share-panel.test.tsx:204`](../../../standalone-plugins/canvas/tests/share-panel.test.tsx) clicks a suggestion by `role="button"`; a `CommandItem` is an `option`, so update it. |
| `AccountCard.tsx:179`, `:205`, `:226`, `:247`, `:277`, `:301`, `:333`, `:397`, `:523`, `:539` (`CARD_ROW_CLASS`) | The same `PopoverContent` holds the account header, plugin footer cards and inline plugin disclosures, so it is not a menu. Keep the buttons and give them the shared menu item look, as [Modules](../modules.md#menu-styles) says for a menu-like list that is not a menu: `MENU_ITEM_BASE_CLASS` with `MENU_ITEM_LAST_HOVERED_CLASS` and `useMenuItemHover()` inside one `MenuHoverProvider` (`ModelReasoningMenu.tsx:157` wires the hover the same way). Delete `CARD_ROW_CLASS`. A disclosure row (`:333`, `aria-expanded`) keeps its inline reveal ([Section](../components/section-header.md)); the Settings row's `<kbd>` becomes `Kbd` ([Keycaps](keycaps.md)). |

A field that becomes `CommandInput` here (`NewChatDock.tsx:1213`, `ThreadContinueControl.tsx:511`, `share.tsx:272`, and the curated search in `curated-browser.tsx` above) takes that in place of its [Search fields](search-fields.md) move.

```tsx
// Before — standalone-plugins/glance/components/dev-servers.tsx:300
<PopoverContent …>
  …
  <button type="button" className={popoverActionRowClass} onClick={() => { onRefresh(); setOpen(false); }}>
    <Icon name="RotateCcw" className="size-3.5 shrink-0" aria-hidden="true" />
    <span>{serverError !== null ? "Retry" : "Refresh"}</span>
  </button>
</PopoverContent>

// After
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@omnyo/shared-ui/dropdown-menu";

<DropdownMenu open={open} onOpenChange={setOpen}>
  <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
  <DropdownMenuContent align="end" side="top" mobileTitle={endpoint} className="w-60">
    <DropdownMenuLabel>{/* status, endpoint, ServerMetaRow, guidance and error lines */}</DropdownMenuLabel>
    <DropdownMenuSeparator />
    …
    <DropdownMenuItem onSelect={onRefresh}>
      <Icon name="RotateCcw" aria-hidden="true" />
      {serverError !== null ? "Retry" : "Refresh"}
    </DropdownMenuItem>
  </DropdownMenuContent>
</DropdownMenu>
```

A menu closes itself after `onSelect`, so the `setOpen(false)` calls go.

```tsx
// Before — apps/app/src/components/sidebar/AccountCard.tsx:48
const CARD_ROW_CLASS = cn(
  "flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 pointer-coarse:min-h-9 text-left text-xs text-foreground hover:bg-state-hover",
  LIST_HOVER_TRANSITION,
  INSET_FOCUS_RING_CLASS,
);
<button type="button" className={CARD_ROW_CLASS} onClick={…}>…</button>

// After
import { MENU_ITEM_BASE_CLASS } from "@omnyo/shared-ui/menu-styles";
import { MENU_ITEM_LAST_HOVERED_CLASS, MenuHoverProvider, useMenuItemHover } from "@omnyo/shared-ui/menu-item-hover";

function AccountMenuRow(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  const { hoverProps } = useMenuItemHover();

  return (
    <button type="button" {...props} {...hoverProps}
      className={cn(MENU_ITEM_BASE_CLASS, MENU_ITEM_LAST_HOVERED_CLASS, INSET_FOCUS_RING_CLASS, "w-full text-left", props.className)} />
  );
}

<MenuHoverProvider>
  …
  <AccountMenuRow onClick={…}>…</AccountMenuRow>
</MenuHoverProvider>
```

The rows take the menu's `text-sm`, `rounded-lg`, `px-2 py-1` and `pointer-coarse:min-h-9` in place of `text-xs`, `rounded-[8px]` and `px-2.5 py-1.5`, and the last-hovered fill in place of `hover:bg-state-hover`.

### Create row in `CommandEmpty` → `CommandItem`

```tsx
// Before — plugins/tasks/views/detail/rail.tsx:312
<CommandEmpty className={query.trim() !== "" ? "p-1 text-left" : undefined}>
  {query.trim() !== "" ? (
    <button type="button"
      className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground"
      onClick={() => createLabel(query.trim())}>
      <Icon name="Plus" className="size-3.5" />
      Create “{query.trim()}”
    </button>
  ) : (
    "No labels in this project."
  )}
</CommandEmpty>

// After
<CommandEmpty>No labels in this project.</CommandEmpty>
{query.trim() !== "" && !labelList.some((label) => label.name === query.trim()) ? (
  <CommandGroup forceMount>
    <CommandItem forceMount value={`create ${query.trim()}`} onSelect={() => createLabel(query.trim())}>
      <Icon name="Plus" aria-hidden="true" />
      Create “{query.trim()}”
    </CommandItem>
  </CommandGroup>
) : null}
```

`forceMount` keeps the row whatever cmdk's filter says, so Return in `CommandInput` creates the label, and the row sits after the matches as the empty-list branch below it already does. In `new-task-dialog.tsx:659` pass `disabled={creatingLabel}` to the `CommandItem`.

### Hand-built floating panel → `Popover`

```tsx
// Before — plugins/team-chat/app/MessageComposer.tsx:1263
{emojiPickerOpen ? (
  <div role="dialog" aria-label="Emoji picker"
    className="absolute bottom-full left-0 z-20 mb-1.5 w-60 rounded-xl border border-border bg-card p-2 shadow-md">
    …
  </div>
) : null}

// After
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

<Popover open={emojiPickerOpen} onOpenChange={setEmojiPickerOpen}>
  <PopoverTrigger asChild>{emojiButton}</PopoverTrigger>
  <PopoverContent side="top" align="start" mobileTitle="Emoji picker" aria-label="Emoji picker" className="w-60 p-2">
    …
  </PopoverContent>
</Popover>
```

1. Anchor: the trigger goes in `PopoverTrigger asChild`. When something else opens the panel (a row, a hover), wrap the anchor in `PopoverAnchor asChild` and control `open`.
2. Delete `createPortal`, `getBoundingClientRect` placement, the outside-click and Escape listeners and the portal-scope attributes.
3. `className` keeps width, padding and layout (`w-96 p-0 flex flex-col`). Delete the fill, border, radius, shadow and blur classes.
4. A panel that must stay open on outside clicks sets `dismissOnOutsideInteraction={false}`. A panel that should focus a field on open passes `autoFocusRef`.
5. Delete the plugin CSS for the panel.
6. Give the panel one name. `aria-label` names the floating panel; on a phone it lands on a plain `div` inside the sheet, and the sheet is named by `mobileTitle` (`popover.tsx:87`). Use the same text for both, as above.
7. A picker that inserts into a text field keeps the caret there. When a popover closes, Radix moves focus back to its trigger unless `onCloseAutoFocus` calls `preventDefault()` (`@radix-ui/react-popover` `dist/index.mjs:176`). The composer's `insertAtCaret` focuses the textarea, and the trigger would take focus back. Pass `onCloseAutoFocus={(event) => { event.preventDefault(); textareaRef.current?.focus(); }}` to `PopoverContent`. The phone sheet drops this prop (`stripRadixContentProps`, `responsive-overlay.tsx:268`), so check the caret on a phone by hand.

| Site | Notes |
| --- | --- |
| Glance companion (`companion.tsx:401`) | `PopoverAnchor` on the card; `className="w-96 p-0 flex flex-col overflow-hidden"`. The pill (`:355`) goes in `PopoverTrigger asChild`: delete its `toggle`, Escape and blur handling and its hand-set `aria-haspopup`, `aria-expanded` and `aria-controls`. It keeps its status-tinted look, which no `Button` variant has. |
| Storage `.wt-side-popover` (`sidebar.tsx:506`) | `PopoverAnchor` on the row; `className="w-96 p-0"` (384 px, was 380 px). The checkout chip (`:437`) and the work-in-progress chip (`:478`) open its two sections. Two chips open the one panel and a `Popover` has one trigger, so control `open` and the section and anchor with `PopoverAnchor asChild` (step 1); each chip becomes `Button variant="ghost" size="xs"` that keeps `aria-expanded` and sets the section. Keep the chips' `createPortal` into the host's project row (`mount.element`, `:498`) and the `stopPropagation` in `events()` (`:422`): they put the chips in the sidebar and keep a click on a chip from opening the project. Delete only the panel's `createPortal` (`:503`) and its `getBoundingClientRect` placement (`position`, `:294`). |
| State Machines `.stm-shortcuts` (`Canvas.tsx:1913`) | `PopoverTrigger` on the shortcuts button, `side="top" align="start"`, `className="w-80"`. Drop its hand-built close button; Esc and outside clicks close a popover. |
| Chat Topics Task Manager (`task-manager.tsx:265`) | Controlled `Popover`; keep the hover and focus timers, call `onOpenChange` from them. Delete the `ResponsiveDrawerShell` branch: `PopoverContent` is a sheet on phones. |
| Team Chat custom emoji picker (`ChannelTimeline.tsx:949`) | As the composer picker, `className="w-56 p-2"`. |
| Skill Discovery `.sd-filters` (`library-page.tsx:202`) | `PopoverTrigger` on the Workspace button; the fields go in `PopoverContent`. |
| Project Actions `FailurePopover` (`bar-view.tsx:76`) | Controlled `Popover` anchored to the failed action. Inside, `Notice tone="error" variant="bare"` with `heading`, the message and Retry and Dismiss as `actions`. Delete `.pa-error-popover`. |

### Restyled popover surface

`PopoverContent` takes width, padding and layout in `className`. Radius, fill, border, blur and shadow belong to the component.

```tsx
// Before — apps/app/src/components/promptbox/MicrophonePreferencesPopoverContent.tsx:20
<PopoverContent className="w-80 rounded-xl p-4 shadow-lg" …>
// After
<PopoverContent className="w-80" …>
```

`p-4` is the default and can go too.

### Items written twice → `ActionMenuItem`

Write each row once with `ActionMenuItem` and pass `surface="dropdown"` or `surface="context"`. Follow the [Context menu example](../components/context-menu.md#example). `ActionMenuSeparator`, `ActionMenuCheckboxItem` and `ActionMenuRadioGroup` cover the other row kinds.

### Row menu on phones → `ResponsiveContextMenu`

A list row that shows on phones takes `ResponsiveContextMenu`, not a plain `ContextMenu`. The catalog's Context menu page shows "the same actions as a sheet when a row is held down" on a phone. A plain `ContextMenu` has no sheet: on touch it opens only after Radix's 700 ms hold, as a floating menu. The rows to move are listed on [Context menu](../components/context-menu.md#hand-written-versions-to-replace) (`chat-group-row.tsx:74`, `project-items.tsx:450`, `project-board-row.tsx:29`, `plugins/git/FileRow.tsx:22`, `FileTreePanel.tsx:289`, `:365`, `plugins/docs/app.tsx:2266`, `:2312`); follow its example. They are not in this page's inventory. Menus on desktop-only chrome keep `ContextMenu`.

### When the target lacks something

Add the missing piece to the shared component and its catalog page first, in its own commit, as the [playbook](README.md) says.

| Need | Sites |
| --- | --- |
| A menu wider than 208 px (`size` stops at `wide`) | `w-56` to `w-72` and `min-w-48` to `min-w-64` on 13 menus: `OnboardingViews.tsx:1371`, `:1875`, `ChoiceDropdownSetting.tsx:75`, `plugins/account-pool/app.tsx:948`, `workspace-github/components/inspector.tsx:1157`, `workbench.tsx:1229`, `ProjectPathDialog.tsx:390`, `PluginBrowseControls.tsx:384`, `PromptBoxActionsMenu.tsx:207`, `QueuedMessageStartOnMenu.tsx:175`, `NewChatDock.tsx:885`, `SidebarListHeader.tsx:263`, `property-menus.tsx:170`. Until a step exists, leave their width class; add `mobileTitle` now. |
| A trailing action on a menu row | `PaneTabStrip.tsx:632` (Close per hidden tab) |
| Hover-open and a glyph grid on `DropdownMenu` | `PaneMaximizeButton.tsx:201` |
| A check on the right, beside a sort-direction arrow | `resource/toolbar.tsx:764`, `:794`, `PaletteThreadViewMenu.tsx:126` |
| A frameless popover (no fill, border or shadow) | `ThreadContextWindowIndicator.tsx:302`, `usage-footer.tsx:1317` |

## Leave alone

| Site | Why |
| --- | --- |
| [`TimelineSelectionMenu.tsx:208`](../../../apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx) | Radix `Popover.Root` with a virtual anchor at the text selection, which `PopoverAnchor` cannot do on a phone. |
| The app command palette: the listboxes [`PaletteShell.tsx:98`](../../../apps/app/src/components/commands/PaletteShell.tsx) and [`ThreadSearchPalettePlaceholder.tsx:74`](../../../apps/app/src/components/commands/ThreadSearchPalettePlaceholder.tsx), their options ([`CommandPaletteBody.tsx:484`](../../../apps/app/src/components/commands/CommandPaletteBody.tsx), [`ThreadSearchPaletteMode.tsx:570`](../../../apps/app/src/components/commands/ThreadSearchPaletteMode.tsx)), the `PALETTE_INPUT_CLASS` input band (`PaletteShell.tsx:72`, `LazyCommandPaletteBody.tsx:40`, `ThreadSearchPalettePlaceholder.tsx:47`) and the "Open in split" action on the highlighted thread (`ThreadSearchPaletteMode.tsx:603`) | The palette has its own combobox, listbox, scroll mask and mode chip. Ask before changing it ([Command](../components/command.md#open-questions)); it would move to `Command` and `CommandInput` as a whole. Counted under `command-palette`, left alone. |
| [`MentionMenu.tsx:509`, `:680`](../../../apps/app/src/components/promptbox/mentions/MentionMenu.tsx) with their options (`SuggestionRow`, `:340`) and the slash menu's "Find skills" row (`:966`), [`plugins/team-chat/app/MessageComposer.tsx:942`](../../../plugins/team-chat/app/MessageComposer.tsx) with its options (`:948`), [`plugins/tasks/editor/tasks-editor.tsx:643`](../../../plugins/tasks/editor/tasks-editor.tsx) with its options (`:559`) | Mention and slash menus driven by the editor's caret: the editor owns the query and the keys, and the rows keep focus in it. `Command` needs its own `CommandInput`. Excluded from the listbox rules; counted under `caret-menus`, left alone. |
| `role="combobox"` pickers: [`BranchPicker.tsx:401`](../../../apps/app/src/components/pickers/BranchPicker.tsx), [`plugins/environment-project-checkout/app.tsx:494`](../../../plugins/environment-project-checkout/app.tsx), [`ModelReasoningPicker.tsx:2076`](../../../apps/app/src/components/pickers/ModelReasoningPicker.tsx), [`RailToolsLauncher.tsx:347`](../../../apps/app/src/components/sidebar/RailToolsLauncher.tsx) with its `role="grid"` at `:363` and the cell buttons at `:222`, and [`ModelPickerMatrix.tsx:328`](../../../apps/app/src/components/pickers/ModelPickerMatrix.tsx) (`role="grid"`) with its cell buttons (All models `:568`, more or fewer `:797`, reasoning chips `:969`, model names `:1062`, favourites `:1220` and `:1263`, the editing chip in `model-picker-chip.tsx:29`) | Already in `PopoverContent` (the first two with `branch-picker-primitives`). The model and tool pickers move through a two-dimensional grid with `aria-activedescendant`, and each cell's highlight follows the grid's active cell, which `Command` does not draw. The editing chip is the grid's edit-mode cell (the Model picker settings grid reuses it) and draws the same chip as the reasoning cells, so it stays with them. The grids and their cells are counted under `grid-pickers`, left alone. |
| [`ModelReasoningMenu.tsx:157`](../../../apps/app/src/components/pickers/ModelReasoningMenu.tsx) `MenuActionButton` ("Handoff to new chat") | An action row under the model grid in the same `PopoverContent`. It already shares the menu hover (`MenuHoverProvider`, `MENU_ITEM_LAST_HOVERED_CLASS`); `DropdownMenuItem` and `ActionMenuItem` need a menu root, which this popover is not. Unlike the Account Card rows it keeps its own classes: it matches the `text-xs` grid rows above it, and `MENU_ITEM_BASE_CLASS` is `text-sm`. Counted under `grid-pickers`, left alone. |
| [`standalone-plugins/workspace-github/components/workbench.tsx:504`](../../../standalone-plugins/workspace-github/components/workbench.tsx) | Token suggestions inserted at the caret. [Search fields](search-fields.md) keeps the list. Excluded. |
| [`plugins/plugin-api-docs/src/wireframes.tsx`](../../../plugins/plugin-api-docs/src/wireframes.tsx) (the drawn palette's listbox at 969 and its option at 171) | Drawn wireframes in the docs. Excluded from the move rules; counted under `drawn-wireframes`, left alone. |
| [`packages/plugin-sdk/src/testing/app.tsx`](../../../packages/plugin-sdk/src/testing/app.tsx) (lines 694, 1744) | Test harness. Excluded. |
| [`plugins/theme-preview/specimens.tsx:795`](../../../plugins/theme-preview/specimens.tsx) | A specimen of the menu. Excluded. |
| [`packages/shared-ui/src/components/ui/resource/row.tsx:137`](../../../packages/shared-ui/src/components/ui/resource/row.tsx) | `w-max min-w-32 max-w-72` sizes the overflow menu to its items. `w-max` and `max-w-*` are allowed; 128 px has no step and is close to the 112 px floor. |
| `GitDiffToolbar.tsx:104` trigger width, `GeneralSettingsPage.tsx:251` and `environment-modal-sandbox/app.tsx:171` `max-w-72` | Allowed width classes. Only their missing `mobileTitle` is listed. |
| [`plugins/docs/app.tsx:2136`](../../../plugins/docs/app.tsx), [`standalone-plugins/glance/components/card.tsx:1294`](../../../standalone-plugins/glance/components/card.tsx), [`plugins/voice-mode/app.tsx:202`](../../../plugins/voice-mode/app.tsx), [`ChannelTimeline.tsx:823`](../../../plugins/team-chat/app/ChannelTimeline.tsx) | A drop placeholder, a card that expands in place, a status bar and a hover toolbar. They float, but none is a popover. The Glance card's sheet header (`card.tsx:858`, drag to dismiss) and its status bar toggle (`:995`) are listed by hand, left alone. |
| [`MessageActionBar.tsx:369`](../../../apps/app/src/components/thread/timeline/MessageActionBar.tsx), the message timestamp | A bare `PopoverTrigger asChild` target around the `<time>`: it adds no look of its own, and the shared `Popover` already owns the behaviour. A `Button` would add height, padding and a hover fill to a 10 px meta label. Listed by hand, left alone. |
| [`VoiceInputButton.tsx:58`](../../../apps/app/src/components/promptbox/VoiceInputButton.tsx) | Right-click opens a preferences popover on purpose. |
| `NewChatDock.tsx` and State Machines `Canvas.tsx` dropdown and context menus | They hold different lists; they are not the same items written twice. |
| Selector strings such as `'[role="menu"]'` | Not markup. The rules skip a `role=` preceded by `[`, a quote or a word character. |
| Chat Topics `HoverHint`, `.ct-tip` | [Tooltips](tooltips.md). |

## Check your work

- Run the tests next to what you changed through the build queue. App: `node scripts/build-queue.mjs --label menus -- pnpm --filter @omnyo/app exec vitest run --config vitest.config.ts <file>`. Plugins: `node scripts/build-queue.mjs --label menus -- pnpm --filter <package> test`.

  | Area | Tests |
  | --- | --- |
  | Shared parts | [`dropdown-menu-radio.test.tsx`](../../../apps/app/src/components/ui/dropdown-menu-radio.test.tsx), [`menu-metrics.test.ts`](../../../apps/app/src/components/ui/menu-metrics.test.ts), [`responsive-overlay.test.tsx`](../../../apps/app/src/components/ui/responsive-overlay.test.tsx), [`use-hover-popover.test.tsx`](../../../apps/app/src/components/ui/hooks/use-hover-popover.test.tsx) |
  | App sites | [`PaneTabStrip.test.tsx`](../../../apps/app/src/views/thread-detail/PaneTabStrip.test.tsx), [`PaneMaximizeButton.test.tsx`](../../../apps/app/src/views/thread-detail/PaneMaximizeButton.test.tsx), [`NewTabFileSearch.test.tsx`](../../../apps/app/src/components/secondary-panel/NewTabFileSearch.test.tsx), [`PaletteThreadViewMenu.test.tsx`](../../../apps/app/src/components/commands/PaletteThreadViewMenu.test.tsx), [`PromptBoxActionsMenu.test.tsx`](../../../apps/app/src/components/promptbox/PromptBoxActionsMenu.test.tsx), [`ProjectActionsMenu.test.tsx`](../../../apps/app/src/components/project/ProjectActionsMenu.test.tsx), [`QueuedMessageStartOnMenu.test.tsx`](../../../apps/app/src/components/promptbox/banner/QueuedMessageStartOnMenu.test.tsx), [`ProjectPathDialog.test.tsx`](../../../apps/app/src/components/dialogs/ProjectPathDialog.test.tsx), [`ThreadContextWindowIndicator.test.tsx`](../../../apps/app/src/components/thread/timeline/ThreadContextWindowIndicator.test.tsx), [`MicrophonePreferences.test.tsx`](../../../apps/app/src/components/promptbox/MicrophonePreferences.test.tsx), [`PluginBrowseControls.test.tsx`](../../../apps/app/src/components/plugin/management/PluginBrowseControls.test.tsx), [`NewChatDock.test.tsx`](../../../apps/app/src/components/promptbox/dock/NewChatDock.test.tsx), [`ThreadContinueControl.test.tsx`](../../../apps/app/src/components/thread/ThreadContinueControl.test.tsx). `AccountCard` has no test of its own; open the account popover in the app. |
  | Bundled plugins | `plugins/prompt-library/app.test.tsx` (`omnyo-plugin-omnyo--prompt-library`), `plugins/team-chat/test/app.test.tsx` (`omnyo-plugin-team-chat`), [`plugins/team-chat/test/redesign-ui.test.tsx`](../../../plugins/team-chat/test/redesign-ui.test.tsx) (the composer emoji picker: line 650 finds the dialog named "Emoji picker", inserts `:rocket:` and expects the dialog gone), `plugins/storage-retention/app.test.tsx`, `plugins/tasks` (`views/work/detail.test.tsx` for the owner menu) |
  | Standalone plugins | Glance (`omnyo-plugin-glance`, `vitest run`; `tests/dev-servers-ui.test.tsx` for the server menu); Canvas (`omnyo-plugin-canvas`, `tests/share-panel.test.tsx` for the teammate suggestions); State Machines `tests/ui`; Chat Topics runs `node --test` without UI tests, so check it by hand. Project Actions runs `tsx --test tests/*.test.ts`; `tests/bar-view.test.ts` renders the bar with `react-test-renderer` (`node scripts/build-queue.mjs --label menus -- pnpm --filter omnyo-plugin-project-actions test`). Skill Discovery has no UI tests. |

- Tests that clicked a hand-built row by `role="menuitem"` keep working; tests that read `aria-checked` on a `DropdownMenuItem` now find it on the checkbox or radio item.
- Catalog: `pnpm --filter @omnyo/app storybook`, then Components → Dropdown menu (`components--dropdown-menu--overview`), Popover, Command and Context menu. A new size step or row slot gets its own story.
- Light and dark: menus and popovers draw the raised material with its blur. Look for leftover `bg-card`, `bg-popover` or plugin fills inside.
- Narrow window and coarse pointer: under 768 px wide (any pointer) the menu or popover is a bottom sheet named by `mobileTitle`; its rows are 44 px tall on a coarse pointer. In a floating menu on a coarse pointer, rows are at least 36 px tall (`pointer-coarse:min-h-9`).
- Forced colours: shadows do not paint, and Radix popper content gets a 1 px `CanvasText` outline ([Elevation](../foundations/elevation.md#contrast-transparency-forced-colours-and-palettes)). A hand-built panel gets no outline, so after the move its edge shows. The highlighted menu row uses `Highlight`.
- Keyboard: arrow keys move, Home and End jump, typing jumps to a row, Esc closes and focus goes back to the trigger.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "hand-built-menu",
      "pattern": "(?<![\\[\\w'\"])role=\"menu\"",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "packages/plugin-sdk/src/testing",
        "plugins/plugin-api-docs/src/wireframes.tsx"
      ],
      "note": "A menu built by hand with its own arrow keys. Becomes `DropdownMenu`; two of them need a shared row slot first (see the recipe)."
    },
    {
      "id": "hand-built-menu-items",
      "tag": "button",
      "pattern": "role=\"menuitem(?:radio)?\"",
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "packages/plugin-sdk/src/testing",
        "plugins/plugin-api-docs/src/wireframes.tsx"
      ],
      "note": "A raw `role=\"menuitem\"` or `\"menuitemradio\"` button in a hand-built menu above. Becomes `DropdownMenuItem` or `DropdownMenuRadioItem`; the pane arrangement glyphs wait for a glyph grid."
    },
    {
      "id": "menu-role-override",
      "pattern": "(?<![\\[\\w'\"])role=\"menuitem(?:radio|checkbox)\"",
      "fileTypes": ["tsx"],
      "exclude": [
        "re:^packages/shared-ui/src/components/ui/[^/]+\\.tsx$",
        "packages/plugin-registry",
        "packages/plugin-sdk/src/testing",
        "apps/app/src/components/sidebar/AccountCard.tsx"
      ],
      "note": "A menu item that overrides its role and draws its own check. Becomes `DropdownMenuCheckboxItem` or `DropdownMenuRadioItem`; `PromptBoxActionsMenu` drops its phone-only branch. The sort rows with a direction arrow (`resource/toolbar.tsx`, `PaletteThreadViewMenu.tsx`) wait for the open question on the check side. The Account Card theme rows are raw buttons, counted under `hand-built-menu-items`."
    },
    {
      "id": "hand-built-listbox",
      "pattern": "(?<![\\[\\w'\"])role=\"listbox\"",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "packages/plugin-sdk/src/testing",
        "apps/app/src/components/commands/PaletteShell.tsx",
        "apps/app/src/components/commands/ThreadSearchPalettePlaceholder.tsx",
        "apps/app/src/components/promptbox/mentions/MentionMenu.tsx",
        "plugins/team-chat/app/MessageComposer.tsx",
        "plugins/tasks/editor/tasks-editor.tsx",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "standalone-plugins/workspace-github/components/workbench.tsx"
      ],
      "note": "A search list built by hand. Becomes `Command`; the plugin category list (`PluginBrowseControls.tsx`) becomes `ResourceMultiSelectMenuItems`."
    },
    {
      "id": "hand-built-listbox-options",
      "tag": "div|button",
      "pattern": "role=\"option\"",
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "packages/plugin-sdk/src/testing",
        "apps/app/src/components/commands/",
        "apps/app/src/components/promptbox/mentions/MentionMenu.tsx",
        "plugins/team-chat/app/MessageComposer.tsx",
        "plugins/tasks/editor/tasks-editor.tsx",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "standalone-plugins/workspace-github/components/workbench.tsx"
      ],
      "note": "A `role=\"option\"` row of a listbox above. Becomes a `CommandItem` (a `DropdownMenuCheckboxItem` through `ResourceMultiSelectMenuItems` for the plugin categories)."
    },
    {
      "id": "listbox-without-roles",
      "tag": "button",
      "pattern": "aria-selected=\\{isSelected\\}|data-curated-primary",
      "paths": [
        "plugins/team-chat/app/SearchModal.tsx",
        "standalone-plugins/skill-discovery/curated-browser.tsx"
      ],
      "note": "A result row highlighted by its search field's own `ArrowDown`, `ArrowUp` and `Enter` handler, with no listbox roles. Becomes a `CommandItem` in a `Command` whose field is the `CommandInput`."
    },
    {
      "id": "popover-menu-rows",
      "tag": "button",
      "pattern": "className=\\{(?:CARD_ROW_CLASS|popoverActionRowClass|MENU_ROW_CLASS_NAME)\\}|onClick=\\{\\(\\) => submitContinue\\(option\\.value\\)\\}|className=\"block w-full rounded-sm px-2 py-1\\.5 text-left text-sm hover:bg-state-hover\"|key=\\{person\\.userId\\} type=\"button\" disabled=\\{pending\\} className=\"flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-state-hover\"",
      "unless": "aria-haspopup=",
      "paths": [
        "apps/app/src/components/sidebar/AccountCard.tsx",
        "apps/app/src/components/promptbox/dock/NewChatDock.tsx",
        "apps/app/src/components/thread/ThreadContinueControl.tsx",
        "plugins/tasks/views/work/detail.tsx",
        "standalone-plugins/canvas/components/share.tsx",
        "standalone-plugins/glance/components/dev-servers.tsx"
      ],
      "note": "A menu row drawn by hand inside a `PopoverContent`. Actions and pick-one lists become `DropdownMenu` rows, pickers with a search field become `Command`, and the Account Card rows take the `menu-styles` item classes (see the recipe)."
    },
    {
      "id": "command-empty-create-rows",
      "tag": "button",
      "pattern": "flex w-full items-center gap-2 rounded-sm px-2 py-1\\.5 text-left text-sm hover:bg-accent hover:text-accent-foreground",
      "note": "A \"Create “query”\" row drawn as a raw button inside `CommandEmpty`. Becomes a `CommandItem` with `forceMount` in its own `CommandGroup`."
    },
    {
      "id": "hand-built-floating-panel",
      "pattern": "(?<![\\[\\w'\"])role=\"dialog\"",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "packages/plugin-sdk/src/testing",
        "apps/app/src/components/layout/BlockingOverlay.tsx",
        "apps/app/src/components/commands/AppCommandShortcutOverlay.tsx",
        "apps/app/src/components/secondary-panel/CompactSecondaryPanelShelf.tsx",
        "apps/app/src/components/ui/sidebar.tsx",
        "plugins/tasks/views/detail/attachments.tsx",
        "standalone-plugins/canvas/components/fullscreen.tsx",
        "standalone-plugins/skill-discovery/pack-import-popover.tsx",
        "standalone-plugins/chat-topics/components/task-manager.tsx"
      ],
      "note": "A non-modal panel placed by hand. Becomes `Popover`. Modal layers are [Dialogs](dialogs.md); the Task Manager panel is counted under `html-popover`."
    },
    {
      "id": "floating-panel-triggers",
      "tag": "button",
      "pattern": "className=\"wt-side-checkout\"|className=\\{`wt-side-work |data-glance-companion=\"toolbar\"",
      "paths": [
        "plugins/storage-retention/src/worktrees/sidebar.tsx",
        "standalone-plugins/glance/components/companion.tsx"
      ],
      "note": "The button that opens a hand-built floating panel above. When the panel moves to `Popover`, the Glance pill goes in `PopoverTrigger asChild`; the two Storage chips open one panel, so each becomes a `Button` that opens a controlled `Popover` anchored with `PopoverAnchor`."
    },
    {
      "id": "html-popover",
      "pattern": "\\bpopover=\"(?:manual|auto)\"",
      "fileTypes": ["tsx"],
      "exclude": ["standalone-plugins/chat-topics/components/hint.tsx"],
      "note": "The HTML popover attribute on a panel. Becomes `Popover`. The `.ct-tip` bubble in `hint.tsx` is [Tooltips](tooltips.md)."
    },
    {
      "id": "details-menu",
      "pattern": "<details\\b[^>]*className=\"[a-z]+-(?:menu|filters|popover)\"",
      "fileTypes": ["tsx"],
      "note": "A `<details>` styled as a menu or a filter panel. Becomes `DropdownMenu` (actions) or `Popover` (fields)."
    },
    {
      "id": "dropdown-content-props",
      "pattern": "<DropdownMenuContent\\b(?:(?![^>]*mobileTitle)[^>]*>|[^>]*className=[\"{][^>]*(?<![\\w-])(?:min-w-(?!\\[var)|w-(?:\\d|\\[)|max-h-))",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui/dropdown-menu.tsx",
        "packages/plugin-registry",
        "plugins/theme-preview"
      ],
      "note": "A one-line `DropdownMenuContent` with no `mobileTitle`, or with a width or scroll class. Add `mobileTitle`; turn widths into `size` and `max-h-*` into `scrollable`. Tags that span lines are listed by hand."
    },
    {
      "id": "command-palette",
      "tag": "div|input|button",
      "pattern": "PALETTE_INPUT_CLASS|role=\"(?:listbox|option)\"|aria-label=\"Open in split\"",
      "paths": ["apps/app/src/components/commands/"],
      "leave": true,
      "note": "The app command palette: its `role=\"combobox\"` input band (`PALETTE_INPUT_CLASS`), its listboxes and options, and the \"Open in split\" action that shows only on the highlighted thread. It has its own combobox, listbox, scroll mask and mode chip, and [Command](../components/command.md#open-questions) marks it \"Ask first\": it would move to `Command` and `CommandInput` only as a whole."
    },
    {
      "id": "grid-pickers",
      "unless": "formatModelLoadErrorTitle",
      "tag": "div|button",
      "pattern": "role=\"grid(?:cell)?\"|ALL_MODELS_BUTTON_CLASS_NAME|aria-expanded=\\{more\\.expanded\\}|data-model-matrix-cell=|data-model-matrix-name=\"\"|data-model-favorite-(?:name|option)=|MENU_ITEM_LAST_HOVERED_CLASS|MODEL_PICKER_CHIP_CLASS_NAME|tabIndex=\\{-1\\} disabled=\\{disabled\\} className=\"flex h-8 w-full",
      "paths": [
        "apps/app/src/components/pickers/ModelPickerMatrix.tsx",
        "apps/app/src/components/pickers/ModelReasoningMenu.tsx",
        "apps/app/src/components/pickers/model-picker-chip.tsx",
        "apps/app/src/components/sidebar/RailToolsLauncher.tsx"
      ],
      "leave": true,
      "note": "The error cell with formatModelLoadErrorTitle belongs to [Notices](notices.md). Preserve its grid position. The model picker and the rail tools launcher: a `role=\"grid\"` with `aria-activedescendant` inside `PopoverContent`, and the buttons in its cells, whose highlight follows the grid's active cell. `Command` draws a one-dimensional list, not a grid. The favourite toggle (`FavoriteLevelToggle`, `model-picker-chip.tsx`) is the grid's edit-mode cell, and the Model picker settings grid reuses it; it draws the same `MODEL_PICKER_CHIP_CLASS_NAME` chip as the reasoning cells, so it stays with them. The \"Handoff to new chat\" row under the model grid (`ModelReasoningMenu.tsx`) already shares the menu hover (`MenuHoverProvider`, `MENU_ITEM_LAST_HOVERED_CLASS`), sits in the same popover, which has no menu root for a `DropdownMenuItem`, and keeps the `text-xs` of the grid rows above it (`MENU_ITEM_BASE_CLASS` is `text-sm`)."
    },
    {
      "id": "caret-menus",
      "tag": "div|button",
      "pattern": "role=\"(?:listbox|option)\"|aria-current=\\{findSkills\\.selected",
      "paths": [
        "apps/app/src/components/promptbox/mentions/MentionMenu.tsx",
        "plugins/tasks/editor/tasks-editor.tsx",
        "plugins/team-chat/app/MessageComposer.tsx"
      ],
      "leave": true,
      "note": "Mention and slash menus driven by the editor's caret: the listboxes, their options and the slash menu's \"Find skills\" footer row. The editor owns the query and the keys and keeps focus (`onPointerDown` prevents the default); `Command` needs its own `CommandInput`."
    },
    {
      "id": "drawn-wireframes",
      "tag": "div|button",
      "pattern": "role=\"(?:listbox|option)\"",
      "paths": ["plugins/plugin-api-docs/src/wireframes.tsx"],
      "leave": true,
      "note": "A drawn command palette in the plugin API guide: a picture of the product that runs a demo, not a list to pick from."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/plugin/PluginSettings.tsx", "symbol": "DropdownMenuContent (137)", "note": "Add `mobileTitle`." },
    { "file": "apps/app/src/components/project/ProjectActionsMenu.tsx", "symbol": "DropdownMenuContent (252)", "note": "Add `mobileTitle`." },
    { "file": "apps/app/src/components/secondary-panel/GitDiffToolbar.tsx", "symbol": "DropdownMenuContent (104)", "note": "Add `mobileTitle`. The trigger-width class is allowed." },
    { "file": "apps/app/src/components/settings/AppearanceSettingsPage.tsx", "symbol": "DropdownMenuContent (222, 299, 367)", "note": "Add `mobileTitle` to all three." },
    { "file": "apps/app/src/components/settings/FileOpenersSettingsSection.tsx", "symbol": "DropdownMenuContent (141)", "note": "Add `mobileTitle`." },
    { "file": "apps/app/src/components/settings/FilesSettingsPage.tsx", "symbol": "DropdownMenuContent (141)", "note": "Add `mobileTitle`." },
    { "file": "apps/app/src/components/settings/GeneralSettingsPage.tsx", "symbol": "DropdownMenuContent (249)", "note": "Add `mobileTitle`. `max-w-72` is allowed." },
    { "file": "apps/app/src/components/sidebar/SidebarListHeader.tsx", "symbol": "DropdownMenuContent (263)", "note": "Add `mobileTitle`. `w-60` has no size step yet." },
    { "file": "apps/app/src/views/thread-detail/PaneHeaderContextMenu.tsx", "symbol": "DropdownMenuContent (380), pane items (173, 217)", "note": "Add `mobileTitle`; `w-52` → `size=\"wide\"`. Write the four pane actions once with `ActionMenuItem` and `surface`." },
    { "file": "plugins/environment-modal-sandbox/app.tsx", "symbol": "DropdownMenuContent (169, 432, 500)", "note": "Add `mobileTitle` to all three. `max-w-72` is allowed." },
    { "file": "plugins/tasks/views/work/menu.tsx", "symbol": "DropdownMenuContent (122)", "note": "Add `mobileTitle`." },
    { "file": "plugins/tasks/views/work/rail.tsx", "symbol": "DropdownMenuContent (133)", "note": "Add `mobileTitle`." },
    { "file": "standalone-plugins/branch-tree/app.tsx", "symbol": "DropdownMenuContent (143)", "note": "Add `mobileTitle`." },
    { "file": "standalone-plugins/canvas/components/project.tsx", "symbol": "DropdownMenuContent (2788, 3065)", "note": "Add `mobileTitle` to both." },
    { "file": "standalone-plugins/chat-groups/app.tsx", "symbol": "DropdownMenuContent (498)", "note": "Add `mobileTitle`." },
    { "file": "standalone-plugins/state-machines/src/ui/graph/Canvas.tsx", "symbol": "DropdownMenuContent (1608)", "note": "Add `mobileTitle`." },
    { "file": "apps/app/src/components/dialogs/ProjectPathDialog.tsx", "symbol": "DropdownMenuContent (390)", "note": "`max-h-72 overflow-y-auto` → `scrollable`. `min-w-48` has no size step yet." },
    { "file": "apps/app/src/components/plugin/management/PluginBrowseControls.tsx", "symbol": "DropdownMenuContent (384)", "note": "`w-72` has no size step yet; `md:p-0.5` changes the padding, drop it." },
    { "file": "apps/app/src/components/promptbox/PromptBoxActionsMenu.tsx", "symbol": "DropdownMenuContent (207)", "note": "`w-36`, `w-44` or `w-64` by content. `w-44` → `size=\"default\"`; the others have no step yet." },
    { "file": "apps/app/src/components/promptbox/banner/QueuedMessageStartOnMenu.tsx", "symbol": "DropdownMenuContent (175)", "note": "`min-w-64` has no size step yet. `max-w-80` is allowed." },
    { "file": "apps/app/src/components/promptbox/dock/NewChatDock.tsx", "symbol": "DropdownMenuContent (885)", "note": "`min-w-60` has no size step yet." },
    { "file": "packages/shared-ui/src/components/ui/resource/toolbar.tsx", "symbol": "DropdownMenuContent (604, 676, 896, 991)", "note": "`min-w-44` → `size=\"default\"`, `min-w-40` → `size=\"compact\"`. Keep `w-max` and `max-w-64`." },
    { "file": "plugins/tasks/views/list/filter-bar.tsx", "symbol": "DropdownMenuContent (93)", "note": "`min-w-44` → `size=\"default\"`." },
    { "file": "plugins/tasks/views/list/property-menus.tsx", "symbol": "DropdownMenuContent (170, 232), status and priority items (186, 248, 306)", "note": "`min-w-52` → `size=\"wide\"`; `min-w-56` has no step yet. Write the status and priority rows once with `ActionMenuRadioGroup` and `surface`." },
    { "file": "apps/app/src/components/secondary-panel/info/info-list.tsx", "symbol": "actions (340, 457)", "note": "The same `actions` written as `ContextMenuItem` and `DropdownMenuItem`. `ActionMenuItem` with `surface`." },
    { "file": "apps/app/src/components/plugin/PluginSidebarFooterItems.tsx", "symbol": "Customize footer (343, 439)", "note": "Written twice. `ActionMenuItem` with `surface`." },
    { "file": "apps/app/src/components/promptbox/MicrophonePreferencesPopoverContent.tsx", "symbol": "PopoverContent (20)", "note": "Drop `rounded-xl shadow-lg` (and `p-4`, the default). Keep `w-80`." },
    { "file": "apps/app/src/components/notifications/NotificationCenter.tsx", "symbol": "PopoverContent (346)", "note": "Sets `rounded-2xl border-0 bg-popover bg-[linear-gradient(…)] shadow-(--material-shadow-float)`. Keep `w-96 max-w-[calc(100vw-2rem)] overflow-hidden p-0`; the rest goes after the open question." },
    { "file": "apps/app/src/components/thread/timeline/ThreadContextWindowIndicator.tsx", "symbol": "PopoverContent (302)", "note": "`border-0 bg-transparent p-0 shadow-none`: waits for a frameless popover." },
    { "file": "plugins/account-usage/components/usage-footer.tsx", "symbol": "PopoverContent (1317)", "note": "`bg-sidebar p-0 text-sidebar-foreground`: waits for a frameless popover." },
    { "file": "plugins/team-chat/app/ChannelTimeline.tsx", "symbol": "custom emoji picker (949)", "note": "`absolute right-2 top-5 z-20 w-56 … bg-card shadow-md` panel with no role. `Popover` with `className=\"w-56 p-2\"`." },
    { "file": "standalone-plugins/project-actions/bar-view.tsx", "symbol": "FailurePopover (76)", "note": "`.pa-error-popover role=\"alert\"`. Controlled `Popover` holding a bare error `Notice`; delete `.pa-error-popover`." },
    { "file": "standalone-plugins/project-actions/bar-view.tsx", "symbol": "summary of details.pa-menu", "lines": [472], "note": "Becomes a `button` holding the same glyphs inside `PopoverTrigger asChild`; keep its `aria-label`." },
    { "file": "apps/app/src/components/sidebar/AccountCard.tsx", "symbol": "Theme row", "lines": [419], "note": "The Theme menu's trigger. `DropdownMenuTrigger asChild`; drop `aria-haspopup`, `aria-expanded`, `themeOpen` and the turning chevron." },
    { "file": "apps/app/src/views/thread-detail/PaneTabStrip.tsx", "symbol": "+N overflow chip, Close on a hidden-tab row", "lines": [598, 707], "note": "The chip becomes `DropdownMenuTrigger asChild` around `Button variant=\"ghost\"` at the default size (28 px, as today) with the count and urgency mark. The Close button moves into the trailing action slot once menu rows have one." },
    { "file": "apps/app/src/components/plugin/management/PluginBrowseControls.tsx", "symbol": "Clear filter", "lines": [603], "note": "`clearInFooter` on `ResourceMultiSelectMenuItems` draws the separator and a Clear filter item, disabled when nothing is chosen." },
    { "file": "plugins/prompt-library/app.tsx", "symbol": "stretched click body of a prompt row", "lines": [787], "note": "`CommandItem onSelect={() => choose(row)}` replaces it; its content becomes the item's children." },
    { "file": "standalone-plugins/glance/components/card.tsx", "symbol": "GlanceView sheet header, GlanceStatusBar toggle", "lines": [858, 995], "leave": true, "note": "Parts of Glance's card that expands in place (`card.tsx:1294`): the sheet header collapses it and carries the drag-to-dismiss handlers and grabber; the status bar toggle expands it. It floats, but it is not a popover, and no shared part draws it." },
    { "file": "apps/app/src/components/thread/timeline/MessageActionBar.tsx", "symbol": "message timestamp", "lines": [369], "leave": true, "note": "A bare `PopoverTrigger asChild` target around the message `<time>`: it adds no look of its own. The shared `Popover` already owns the behaviour, and a `Button` would add height, padding and a hover fill to a 10 px meta label." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**69 matching lines in 39 files** (app 31 · shared-ui 2 · plugins 18 · standalone plugins 18), plus 37 listed by hand.

### `hand-built-menu` — 3 lines in 3 files

A menu built by hand with its own arrow keys. Becomes `DropdownMenu`; two of them need a shared row slot first (see the recipe).

| File | Lines |
| --- | --- |
| [apps/app/src/components/sidebar/AccountCard.tsx](../../../apps/app/src/components/sidebar/AccountCard.tsx) | 449 |
| [apps/app/src/views/thread-detail/PaneMaximizeButton.tsx](../../../apps/app/src/views/thread-detail/PaneMaximizeButton.tsx) | 201 |
| [apps/app/src/views/thread-detail/PaneTabStrip.tsx](../../../apps/app/src/views/thread-detail/PaneTabStrip.tsx) | 632 |

### `hand-built-menu-items` — 4 elements in 3 files

A raw `role="menuitem"` or `"menuitemradio"` button in a hand-built menu above. Becomes `DropdownMenuItem` or `DropdownMenuRadioItem`; the pane arrangement glyphs wait for a glyph grid.

| File | Lines |
| --- | --- |
| [apps/app/src/components/sidebar/AccountCard.tsx](../../../apps/app/src/components/sidebar/AccountCard.tsx) | 493 |
| [apps/app/src/views/thread-detail/PaneMaximizeButton.tsx](../../../apps/app/src/views/thread-detail/PaneMaximizeButton.tsx) | 236, 262 |
| [apps/app/src/views/thread-detail/PaneTabStrip.tsx](../../../apps/app/src/views/thread-detail/PaneTabStrip.tsx) | 672 |

### `menu-role-override` — 5 lines in 4 files

A menu item that overrides its role and draws its own check. Becomes `DropdownMenuCheckboxItem` or `DropdownMenuRadioItem`; `PromptBoxActionsMenu` drops its phone-only branch. The sort rows with a direction arrow (`resource/toolbar.tsx`, `PaletteThreadViewMenu.tsx`) wait for the open question on the check side. The Account Card theme rows are raw buttons, counted under `hand-built-menu-items`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/commands/PaletteThreadViewMenu.tsx](../../../apps/app/src/components/commands/PaletteThreadViewMenu.tsx) | 126 |
| [apps/app/src/components/promptbox/PromptBoxActionsMenu.tsx](../../../apps/app/src/components/promptbox/PromptBoxActionsMenu.tsx) | 327 |
| [apps/app/src/components/thread/ThreadLifecycleFilter.tsx](../../../apps/app/src/components/thread/ThreadLifecycleFilter.tsx) | 33 |
| [packages/shared-ui/src/components/ui/resource/toolbar.tsx](../../../packages/shared-ui/src/components/ui/resource/toolbar.tsx) | 764, 794 |

### `hand-built-listbox` — 3 lines in 3 files

A search list built by hand. Becomes `Command`; the plugin category list (`PluginBrowseControls.tsx`) becomes `ResourceMultiSelectMenuItems`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/plugin/management/PluginBrowseControls.tsx](../../../apps/app/src/components/plugin/management/PluginBrowseControls.tsx) | 550 |
| [apps/app/src/components/secondary-panel/NewTabFileSearch.tsx](../../../apps/app/src/components/secondary-panel/NewTabFileSearch.tsx) | 938 |
| [plugins/prompt-library/app.tsx](../../../plugins/prompt-library/app.tsx) | 1001 |

### `hand-built-listbox-options` — 4 elements in 3 files

A `role="option"` row of a listbox above. Becomes a `CommandItem` (a `DropdownMenuCheckboxItem` through `ResourceMultiSelectMenuItems` for the plugin categories).

| File | Lines |
| --- | --- |
| [apps/app/src/components/plugin/management/PluginBrowseControls.tsx](../../../apps/app/src/components/plugin/management/PluginBrowseControls.tsx) | 566 |
| [apps/app/src/components/secondary-panel/NewTabFileSearch.tsx](../../../apps/app/src/components/secondary-panel/NewTabFileSearch.tsx) | 312, 353 |
| [plugins/prompt-library/app.tsx](../../../plugins/prompt-library/app.tsx) | 776 |

### `listbox-without-roles` — 3 elements in 2 files

A result row highlighted by its search field's own `ArrowDown`, `ArrowUp` and `Enter` handler, with no listbox roles. Becomes a `CommandItem` in a `Command` whose field is the `CommandInput`.

| File | Lines |
| --- | --- |
| [plugins/team-chat/app/SearchModal.tsx](../../../plugins/team-chat/app/SearchModal.tsx) | 398 |
| [standalone-plugins/skill-discovery/curated-browser.tsx](../../../standalone-plugins/skill-discovery/curated-browser.tsx) | 453, 520 |

### `popover-menu-rows` — 17 elements in 6 files

A menu row drawn by hand inside a `PopoverContent`. Actions and pick-one lists become `DropdownMenu` rows, pickers with a search field become `Command`, and the Account Card rows take the `menu-styles` item classes (see the recipe).

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/dock/NewChatDock.tsx](../../../apps/app/src/components/promptbox/dock/NewChatDock.tsx) | 1314 |
| [apps/app/src/components/sidebar/AccountCard.tsx](../../../apps/app/src/components/sidebar/AccountCard.tsx) | 179, 205, 226, 247, 277, 301, 333, 397, 523, 539 |
| [apps/app/src/components/thread/ThreadContinueControl.tsx](../../../apps/app/src/components/thread/ThreadContinueControl.tsx) | 535 |
| [plugins/tasks/views/work/detail.tsx](../../../plugins/tasks/views/work/detail.tsx) | 264 |
| [standalone-plugins/canvas/components/share.tsx](../../../standalone-plugins/canvas/components/share.tsx) | 285 |
| [standalone-plugins/glance/components/dev-servers.tsx](../../../standalone-plugins/glance/components/dev-servers.tsx) | 276, 300, 312 |

### `command-empty-create-rows` — 2 elements in 2 files

A "Create “query”" row drawn as a raw button inside `CommandEmpty`. Becomes a `CommandItem` with `forceMount` in its own `CommandGroup`.

| File | Lines |
| --- | --- |
| [plugins/tasks/views/detail/rail.tsx](../../../plugins/tasks/views/detail/rail.tsx) | 312 |
| [plugins/tasks/views/manage/new-task-dialog.tsx](../../../plugins/tasks/views/manage/new-task-dialog.tsx) | 659 |

### `hand-built-floating-panel` — 4 lines in 4 files

A non-modal panel placed by hand. Becomes `Popover`. Modal layers are [Dialogs](dialogs.md); the Task Manager panel is counted under `html-popover`.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/sidebar.tsx](../../../plugins/storage-retention/src/worktrees/sidebar.tsx) | 506 |
| [plugins/team-chat/app/MessageComposer.tsx](../../../plugins/team-chat/app/MessageComposer.tsx) | 1265 |
| [standalone-plugins/glance/components/companion.tsx](../../../standalone-plugins/glance/components/companion.tsx) | 401 |
| [standalone-plugins/state-machines/src/ui/graph/Canvas.tsx](../../../standalone-plugins/state-machines/src/ui/graph/Canvas.tsx) | 1913 |

### `floating-panel-triggers` — 3 elements in 2 files

The button that opens a hand-built floating panel above. When the panel moves to `Popover`, the Glance pill goes in `PopoverTrigger asChild`; the two Storage chips open one panel, so each becomes a `Button` that opens a controlled `Popover` anchored with `PopoverAnchor`.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/sidebar.tsx](../../../plugins/storage-retention/src/worktrees/sidebar.tsx) | 437, 478 |
| [standalone-plugins/glance/components/companion.tsx](../../../standalone-plugins/glance/components/companion.tsx) | 355 |

### `html-popover` — 1 lines in 1 files

The HTML popover attribute on a panel. Becomes `Popover`. The `.ct-tip` bubble in `hint.tsx` is [Tooltips](tooltips.md).

| File | Lines |
| --- | --- |
| [standalone-plugins/chat-topics/components/task-manager.tsx](../../../standalone-plugins/chat-topics/components/task-manager.tsx) | 265 |

### `details-menu` — 2 lines in 2 files

A `<details>` styled as a menu or a filter panel. Becomes `DropdownMenu` (actions) or `Popover` (fields).

| File | Lines |
| --- | --- |
| [standalone-plugins/project-actions/bar-view.tsx](../../../standalone-plugins/project-actions/bar-view.tsx) | 471 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 202 |

### `dropdown-content-props` — 18 lines in 14 files

A one-line `DropdownMenuContent` with no `mobileTitle`, or with a width or scroll class. Add `mobileTitle`; turn widths into `size` and `max-h-*` into `scrollable`. Tags that span lines are listed by hand.

| File | Lines |
| --- | --- |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | 1371, 1875 |
| [apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx](../../../apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx) | 90 |
| [apps/app/src/components/settings/ChoiceDropdownSetting.tsx](../../../apps/app/src/components/settings/ChoiceDropdownSetting.tsx) | 75 |
| [plugins/account-pool/AccountListRow.tsx](../../../plugins/account-pool/AccountListRow.tsx) | 218 |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | 948 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 3074 |
| [plugins/tasks/views/detail/rail.tsx](../../../plugins/tasks/views/detail/rail.tsx) | 108, 140 |
| [plugins/tasks/views/detail/threads.tsx](../../../plugins/tasks/views/detail/threads.tsx) | 389 |
| [plugins/tasks/views/list/filter-bar.tsx](../../../plugins/tasks/views/list/filter-bar.tsx) | 66 |
| [plugins/tasks/views/work/sidebar.tsx](../../../plugins/tasks/views/work/sidebar.tsx) | 242 |
| [standalone-plugins/state-machines/src/ui/outline/Outline.tsx](../../../standalone-plugins/state-machines/src/ui/outline/Outline.tsx) | 340 |
| [standalone-plugins/state-machines/src/ui/run/RunControls.tsx](../../../standalone-plugins/state-machines/src/ui/run/RunControls.tsx) | 80 |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | 416, 1157 |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | 1115, 1229 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/plugin/PluginSettings.tsx](../../../apps/app/src/components/plugin/PluginSettings.tsx) | `DropdownMenuContent (137)` | Add `mobileTitle`. |
| [apps/app/src/components/project/ProjectActionsMenu.tsx](../../../apps/app/src/components/project/ProjectActionsMenu.tsx) | `DropdownMenuContent (252)` | Add `mobileTitle`. |
| [apps/app/src/components/secondary-panel/GitDiffToolbar.tsx](../../../apps/app/src/components/secondary-panel/GitDiffToolbar.tsx) | `DropdownMenuContent (104)` | Add `mobileTitle`. The trigger-width class is allowed. |
| [apps/app/src/components/settings/AppearanceSettingsPage.tsx](../../../apps/app/src/components/settings/AppearanceSettingsPage.tsx) | `DropdownMenuContent (222, 299, 367)` | Add `mobileTitle` to all three. |
| [apps/app/src/components/settings/FileOpenersSettingsSection.tsx](../../../apps/app/src/components/settings/FileOpenersSettingsSection.tsx) | `DropdownMenuContent (141)` | Add `mobileTitle`. |
| [apps/app/src/components/settings/FilesSettingsPage.tsx](../../../apps/app/src/components/settings/FilesSettingsPage.tsx) | `DropdownMenuContent (141)` | Add `mobileTitle`. |
| [apps/app/src/components/settings/GeneralSettingsPage.tsx](../../../apps/app/src/components/settings/GeneralSettingsPage.tsx) | `DropdownMenuContent (249)` | Add `mobileTitle`. `max-w-72` is allowed. |
| [apps/app/src/components/sidebar/SidebarListHeader.tsx](../../../apps/app/src/components/sidebar/SidebarListHeader.tsx) | `DropdownMenuContent (263)` | Add `mobileTitle`. `w-60` has no size step yet. |
| [apps/app/src/views/thread-detail/PaneHeaderContextMenu.tsx](../../../apps/app/src/views/thread-detail/PaneHeaderContextMenu.tsx) | `DropdownMenuContent (380), pane items (173, 217)` | Add `mobileTitle`; `w-52` → `size="wide"`. Write the four pane actions once with `ActionMenuItem` and `surface`. |
| [plugins/environment-modal-sandbox/app.tsx](../../../plugins/environment-modal-sandbox/app.tsx) | `DropdownMenuContent (169, 432, 500)` | Add `mobileTitle` to all three. `max-w-72` is allowed. |
| [plugins/tasks/views/work/menu.tsx](../../../plugins/tasks/views/work/menu.tsx) | `DropdownMenuContent (122)` | Add `mobileTitle`. |
| [plugins/tasks/views/work/rail.tsx](../../../plugins/tasks/views/work/rail.tsx) | `DropdownMenuContent (133)` | Add `mobileTitle`. |
| [standalone-plugins/branch-tree/app.tsx](../../../standalone-plugins/branch-tree/app.tsx) | `DropdownMenuContent (143)` | Add `mobileTitle`. |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | `DropdownMenuContent (2788, 3065)` | Add `mobileTitle` to both. |
| [standalone-plugins/chat-groups/app.tsx](../../../standalone-plugins/chat-groups/app.tsx) | `DropdownMenuContent (498)` | Add `mobileTitle`. |
| [standalone-plugins/state-machines/src/ui/graph/Canvas.tsx](../../../standalone-plugins/state-machines/src/ui/graph/Canvas.tsx) | `DropdownMenuContent (1608)` | Add `mobileTitle`. |
| [apps/app/src/components/dialogs/ProjectPathDialog.tsx](../../../apps/app/src/components/dialogs/ProjectPathDialog.tsx) | `DropdownMenuContent (390)` | `max-h-72 overflow-y-auto` → `scrollable`. `min-w-48` has no size step yet. |
| [apps/app/src/components/plugin/management/PluginBrowseControls.tsx](../../../apps/app/src/components/plugin/management/PluginBrowseControls.tsx) | `DropdownMenuContent (384)` | `w-72` has no size step yet; `md:p-0.5` changes the padding, drop it. |
| [apps/app/src/components/promptbox/PromptBoxActionsMenu.tsx](../../../apps/app/src/components/promptbox/PromptBoxActionsMenu.tsx) | `DropdownMenuContent (207)` | `w-36`, `w-44` or `w-64` by content. `w-44` → `size="default"`; the others have no step yet. |
| [apps/app/src/components/promptbox/banner/QueuedMessageStartOnMenu.tsx](../../../apps/app/src/components/promptbox/banner/QueuedMessageStartOnMenu.tsx) | `DropdownMenuContent (175)` | `min-w-64` has no size step yet. `max-w-80` is allowed. |
| [apps/app/src/components/promptbox/dock/NewChatDock.tsx](../../../apps/app/src/components/promptbox/dock/NewChatDock.tsx) | `DropdownMenuContent (885)` | `min-w-60` has no size step yet. |
| [packages/shared-ui/src/components/ui/resource/toolbar.tsx](../../../packages/shared-ui/src/components/ui/resource/toolbar.tsx) | `DropdownMenuContent (604, 676, 896, 991)` | `min-w-44` → `size="default"`, `min-w-40` → `size="compact"`. Keep `w-max` and `max-w-64`. |
| [plugins/tasks/views/list/filter-bar.tsx](../../../plugins/tasks/views/list/filter-bar.tsx) | `DropdownMenuContent (93)` | `min-w-44` → `size="default"`. |
| [plugins/tasks/views/list/property-menus.tsx](../../../plugins/tasks/views/list/property-menus.tsx) | `DropdownMenuContent (170, 232), status and priority items (186, 248, 306)` | `min-w-52` → `size="wide"`; `min-w-56` has no step yet. Write the status and priority rows once with `ActionMenuRadioGroup` and `surface`. |
| [apps/app/src/components/secondary-panel/info/info-list.tsx](../../../apps/app/src/components/secondary-panel/info/info-list.tsx) | `actions (340, 457)` | The same `actions` written as `ContextMenuItem` and `DropdownMenuItem`. `ActionMenuItem` with `surface`. |
| [apps/app/src/components/plugin/PluginSidebarFooterItems.tsx](../../../apps/app/src/components/plugin/PluginSidebarFooterItems.tsx) | `Customize footer (343, 439)` | Written twice. `ActionMenuItem` with `surface`. |
| [apps/app/src/components/promptbox/MicrophonePreferencesPopoverContent.tsx](../../../apps/app/src/components/promptbox/MicrophonePreferencesPopoverContent.tsx) | `PopoverContent (20)` | Drop `rounded-xl shadow-lg` (and `p-4`, the default). Keep `w-80`. |
| [apps/app/src/components/notifications/NotificationCenter.tsx](../../../apps/app/src/components/notifications/NotificationCenter.tsx) | `PopoverContent (346)` | Sets `rounded-2xl border-0 bg-popover bg-[linear-gradient(…)] shadow-(--material-shadow-float)`. Keep `w-96 max-w-[calc(100vw-2rem)] overflow-hidden p-0`; the rest goes after the open question. |
| [apps/app/src/components/thread/timeline/ThreadContextWindowIndicator.tsx](../../../apps/app/src/components/thread/timeline/ThreadContextWindowIndicator.tsx) | `PopoverContent (302)` | `border-0 bg-transparent p-0 shadow-none`: waits for a frameless popover. |
| [plugins/account-usage/components/usage-footer.tsx](../../../plugins/account-usage/components/usage-footer.tsx) | `PopoverContent (1317)` | `bg-sidebar p-0 text-sidebar-foreground`: waits for a frameless popover. |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | `custom emoji picker (949)` | `absolute right-2 top-5 z-20 w-56 … bg-card shadow-md` panel with no role. `Popover` with `className="w-56 p-2"`. |
| [standalone-plugins/project-actions/bar-view.tsx](../../../standalone-plugins/project-actions/bar-view.tsx) | `FailurePopover (76)` | `.pa-error-popover role="alert"`. Controlled `Popover` holding a bare error `Notice`; delete `.pa-error-popover`. |
| [standalone-plugins/project-actions/bar-view.tsx](../../../standalone-plugins/project-actions/bar-view.tsx) | `summary of details.pa-menu`, lines 472 | Becomes a `button` holding the same glyphs inside `PopoverTrigger asChild`; keep its `aria-label`. |
| [apps/app/src/components/sidebar/AccountCard.tsx](../../../apps/app/src/components/sidebar/AccountCard.tsx) | `Theme row`, lines 419 | The Theme menu's trigger. `DropdownMenuTrigger asChild`; drop `aria-haspopup`, `aria-expanded`, `themeOpen` and the turning chevron. |
| [apps/app/src/views/thread-detail/PaneTabStrip.tsx](../../../apps/app/src/views/thread-detail/PaneTabStrip.tsx) | `+N overflow chip, Close on a hidden-tab row`, lines 598, 707 | The chip becomes `DropdownMenuTrigger asChild` around `Button variant="ghost"` at the default size (28 px, as today) with the count and urgency mark. The Close button moves into the trailing action slot once menu rows have one. |
| [apps/app/src/components/plugin/management/PluginBrowseControls.tsx](../../../apps/app/src/components/plugin/management/PluginBrowseControls.tsx) | `Clear filter`, lines 603 | `clearInFooter` on `ResourceMultiSelectMenuItems` draws the separator and a Clear filter item, disabled when nothing is chosen. |
| [plugins/prompt-library/app.tsx](../../../plugins/prompt-library/app.tsx) | `stretched click body of a prompt row`, lines 787 | `CommandItem onSelect={() => choose(row)}` replaces it; its content becomes the item's children. |

## Left alone on purpose

42 more sites match this family but stay as they are, for the reason in each rule, plus 2 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `command-palette` — 8 elements in 5 files

The app command palette: its `role="combobox"` input band (`PALETTE_INPUT_CLASS`), its listboxes and options, and the "Open in split" action that shows only on the highlighted thread. It has its own combobox, listbox, scroll mask and mode chip, and [Command](../components/command.md#open-questions) marks it "Ask first": it would move to `Command` and `CommandInput` only as a whole.

| File | Lines |
| --- | --- |
| [apps/app/src/components/commands/CommandPaletteBody.tsx](../../../apps/app/src/components/commands/CommandPaletteBody.tsx) | 484 |
| [apps/app/src/components/commands/LazyCommandPaletteBody.tsx](../../../apps/app/src/components/commands/LazyCommandPaletteBody.tsx) | 40 |
| [apps/app/src/components/commands/PaletteShell.tsx](../../../apps/app/src/components/commands/PaletteShell.tsx) | 72, 98 |
| [apps/app/src/components/commands/ThreadSearchPaletteMode.tsx](../../../apps/app/src/components/commands/ThreadSearchPaletteMode.tsx) | 570, 603 |
| [apps/app/src/components/commands/ThreadSearchPalettePlaceholder.tsx](../../../apps/app/src/components/commands/ThreadSearchPalettePlaceholder.tsx) | 47, 74 |

### `grid-pickers` — 24 elements in 4 files

The error cell with formatModelLoadErrorTitle belongs to [Notices](notices.md). Preserve its grid position. The model picker and the rail tools launcher: a `role="grid"` with `aria-activedescendant` inside `PopoverContent`, and the buttons in its cells, whose highlight follows the grid's active cell. `Command` draws a one-dimensional list, not a grid. The favourite toggle (`FavoriteLevelToggle`, `model-picker-chip.tsx`) is the grid's edit-mode cell, and the Model picker settings grid reuses it; it draws the same `MODEL_PICKER_CHIP_CLASS_NAME` chip as the reasoning cells, so it stays with them. The "Handoff to new chat" row under the model grid (`ModelReasoningMenu.tsx`) already shares the menu hover (`MenuHoverProvider`, `MENU_ITEM_LAST_HOVERED_CLASS`), sits in the same popover, which has no menu root for a `DropdownMenuItem`, and keeps the `text-xs` of the grid rows above it (`MENU_ITEM_BASE_CLASS` is `text-sm`).

| File | Lines |
| --- | --- |
| [apps/app/src/components/pickers/model-picker-chip.tsx](../../../apps/app/src/components/pickers/model-picker-chip.tsx) | 29 |
| [apps/app/src/components/pickers/ModelPickerMatrix.tsx](../../../apps/app/src/components/pickers/ModelPickerMatrix.tsx) | 328, 526, 567, 568, 625, 702, 796, 797, 831, 943, 969, 1030, 1062, 1160, 1166, 1219, 1220, 1263 |
| [apps/app/src/components/pickers/ModelReasoningMenu.tsx](../../../apps/app/src/components/pickers/ModelReasoningMenu.tsx) | 157 |
| [apps/app/src/components/sidebar/RailToolsLauncher.tsx](../../../apps/app/src/components/sidebar/RailToolsLauncher.tsx) | 221, 222, 246, 363 |

### `caret-menus` — 8 elements in 3 files

Mention and slash menus driven by the editor's caret: the listboxes, their options and the slash menu's "Find skills" footer row. The editor owns the query and the keys and keeps focus (`onPointerDown` prevents the default); `Command` needs its own `CommandInput`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/mentions/MentionMenu.tsx](../../../apps/app/src/components/promptbox/mentions/MentionMenu.tsx) | 340, 509, 680, 966 |
| [plugins/tasks/editor/tasks-editor.tsx](../../../plugins/tasks/editor/tasks-editor.tsx) | 559, 643 |
| [plugins/team-chat/app/MessageComposer.tsx](../../../plugins/team-chat/app/MessageComposer.tsx) | 942, 948 |

### `drawn-wireframes` — 2 elements in 1 files

A drawn command palette in the plugin API guide: a picture of the product that runs a demo, not a list to pick from.

| File | Lines |
| --- | --- |
| [plugins/plugin-api-docs/src/wireframes.tsx](../../../plugins/plugin-api-docs/src/wireframes.tsx) | 171, 969 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | `GlanceView sheet header, GlanceStatusBar toggle`, lines 858, 995 | Parts of Glance's card that expands in place (`card.tsx:1294`): the sheet header collapses it and carries the drag-to-dismiss handlers and grabber; the status bar toggle expands it. It floats, but it is not a popover, and no shared part draws it. |
| [apps/app/src/components/thread/timeline/MessageActionBar.tsx](../../../apps/app/src/components/thread/timeline/MessageActionBar.tsx) | `message timestamp`, lines 369 | A bare `PopoverTrigger asChild` target around the message `<time>`: it adds no look of its own. The shared `Popover` already owns the behaviour, and a `Button` would add height, padding and a hover fill to a 10 px meta label. |

<!-- inventory:end -->

## Open questions

- `MENU_CONTENT_SIZE_CLASSES` (`menu-styles.ts:8`) stops at `wide` (208 px), yet 13 menus ask for 192 to 288 px (`min-w-48` to `w-72`). Add a step, or let them take `wide`? **Until decided:** leave their width class, add `mobileTitle`, and list them in "When the target lacks something".
- `ThreadContextWindowIndicator.tsx:308` (`border-0 bg-transparent p-0 shadow-none`, its card draws the frame) and `usage-footer.tsx:1323` (`bg-sidebar`) restyle the popover surface, which `PopoverContent` has no variant for. **Until decided:** leave both `className`s as they are and add only what the recipe adds elsewhere.
- `NotificationCenter.tsx:356` draws the toast surface (opaque popover under the raised tint, `rounded-2xl`, `--material-shadow-float`, as `app-toast.tsx:281`), because it opens in the toast corner; every other popover takes the raised material, `rounded-xl` and `--material-shadow-raised` (`popover.tsx:120`). **Until decided:** keep its surface classes and move only its width and layout as the site note says.
- `resource/toolbar.tsx:764`, `:794` and `PaletteThreadViewMenu.tsx:126` draw the check or the sort-direction arrow in a right-hand slot; `DropdownMenuRadioItem` draws its check on the left in a floating menu. **Until decided:** leave these three rows hand-built; do not move the check to the left.
