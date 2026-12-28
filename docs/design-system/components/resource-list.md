# Resource list

Browse, search and filter a collection on a full page.

| | |
| --- | --- |
| Family | Rows and lists |
| Modules | `resource-list`, `resource-pagination` |
| App import | `import { ResourceToolbar, ResourceListPanel, ResourceRow, ResourceListState } from "@omnyo/shared-ui/resource-list";` and `import { ResourcePagination, useResourcePagination } from "@omnyo/shared-ui/resource-pagination";` |
| Plugin import | `import { ResourceToolbar, ResourceListPanel, ResourceRow, ResourceListState } from "@/components/ui/resource-list";` and `import { ResourcePagination, useResourcePagination } from "@/components/ui/resource-pagination";` Standalone plugins in this repository import `@omnyo/shared-ui/resource-list` and `@omnyo/shared-ui/resource-pagination` like the app. A plugin built outside this repository installs [`resource-list.json`](../../../packages/plugin-registry/r/resource-list.json) (pulls in `resource-atoms`, `resource-collection`, `resource-detail-controls`, `resource-detail-sections`, `resource-detail-shell`, `resource-route-label`, `resource-row`, `resource-toolbar`) and [`resource-pagination.json`](../../../packages/plugin-registry/r/resource-pagination.json) |
| Source | [`resource-list.tsx`](../../../packages/shared-ui/src/components/ui/resource-list.tsx) re-exports [`resource/atoms.tsx`](../../../packages/shared-ui/src/components/ui/resource/atoms.tsx), [`resource/toolbar.tsx`](../../../packages/shared-ui/src/components/ui/resource/toolbar.tsx), [`resource/row.tsx`](../../../packages/shared-ui/src/components/ui/resource/row.tsx), [`resource/detail-shell.tsx`](../../../packages/shared-ui/src/components/ui/resource/detail-shell.tsx), [`resource/detail-sections.tsx`](../../../packages/shared-ui/src/components/ui/resource/detail-sections.tsx), [`resource/detail-controls.tsx`](../../../packages/shared-ui/src/components/ui/resource/detail-controls.tsx), [`resource/collection.tsx`](../../../packages/shared-ui/src/components/ui/resource/collection.tsx) and [`resource-route-label.ts`](../../../packages/shared-ui/src/components/ui/resource-route-label.ts); [`resource-pagination.tsx`](../../../packages/shared-ui/src/components/ui/resource-pagination.tsx) |
| Catalog | Components → Resource list (`components--resource-list--overview`), example [`resource-list.tsx`](../../../apps/app/.ladle/catalog/examples/resource-list.tsx), page [`resource-list.stories.tsx`](../../../apps/app/src/components/ui/resource-list.stories.tsx) |
| Tests | [`resource-row.test.tsx`](../../../apps/app/src/components/ui/resource-row.test.tsx) (title opens; a menu item does not), [`resource-pagination.test.tsx`](../../../apps/app/src/components/ui/resource-pagination.test.tsx) (page rescaling, reset, clamping, infinite items, viewport measuring), [`detail-page-recipes.test.tsx`](../../../apps/app/src/components/tools/detail-page-recipes.test.tsx) (`ResourceDetailPage` header layout). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

A kit for one kind of page: a list of things (automations, plugins, machines, skills) with a search and filter toolbar, rows that open a detail page, loading, empty and error states, pages or infinite scroll, a browse grid of cards, and the detail page itself.

## Use it for

- A full page that lists one kind of thing and lets someone search, filter and sort it.
- A list that can grow past one screen, with pages (`ResourcePagination`) or a scroll that loads more (`ResourceInfiniteScrollSentinel`).
- A row that opens a detail page, with a switch that always shows and actions that show on hover.
- A grid of cards when each item needs a description more than a quick scan (`ResourceBrowseGrid`, `ResourceBrowseCard`).
- The detail page behind a row (`ResourceDetailPage` and the section parts).
- `ResourceOverflowMenu` and `ResourceContextMenu` on any row: DESIGN.md names them for "More actions on a row". `ResourceContextMenu` is the most used export (57 files outside `shared-ui`, tests and stories on 17 December 2026; `resource-list` itself is imported by 81 such files, `resource-pagination` by 3).

## Use something else when

| Situation | Use |
| --- | --- |
| A few things that each have a state and a button | [Status row](status-row.md) |
| A search and a list inside a side panel | [List panel](../patterns/list-panel.md) pattern |
| Picking what the rest of a panel shows | [List row](list-row.md) |
| Choosing one item in a menu or picker | [Command list](command.md) |
| A search box anywhere else | [Search field](search-field.md) |
| Two to five views of one panel | [Segmented control](segmented-control.md) |
| Sections of one page | [Tabs](tabs.md) |
| One empty or loading message outside a resource page | [Empty state](empty-state.md), [Loading](skeleton.md), [Load error](load-error.md) |
| A raised group of fields | [Card](card.md) |

## Exports

### `resource-list`

| Export | From | Kind | Purpose |
| --- | --- | --- | --- |
| `ResourceToolbar` | `resource/toolbar` | component | Search, filter and sort controls and one action, in one row that adapts to its width. |
| `ResourceControlButton` | `resource/toolbar` | component (`forwardRef<HTMLButtonElement>`) | The 32 px outline button the toolbar's menus use as triggers. |
| `ResourceFilterMenu` | `resource/toolbar` | component | One "Filters" menu with grouped checkbox options. |
| `ResourceMultiSelectMenu` | `resource/toolbar` | component | One multi-select menu for one dimension. |
| `ResourceMultiSelectMenuItems` | `resource/toolbar` | component | The items of that menu, for a menu you build yourself. |
| `ResourceSortMenu` | `resource/toolbar` | component | Sort field and direction menu. |
| `ResourceSortMenuItems` | `resource/toolbar` | component | The items of that menu. |
| `ResourceCreateButton` | `resource/toolbar` | component | Split "New …" button with a menu of templates and actions. |
| `ResourceTabDescription` | `resource/toolbar` | component (`p`) | The muted sentence under a collection's title. |
| `ResourceOption` | `resource/toolbar` | type | An option in a filter or sort menu. |
| `ResourceCreateMenuAction` | `resource/toolbar` | type | An action in the create menu. |
| `ResourceCreateTemplateGroup` | `resource/toolbar` | type | A labelled group of templates in the create menu. |
| `ResourceRow` | `resource/row` | component | One row that opens a thing. |
| `ResourceListPanel` | `resource/row` | component | The card that holds rows, divided by lines. |
| `ResourceListState` | `resource/row` | component | Loading, empty or error in the place of the list. |
| `ResourceActionButton` | `resource/row` | component | A 24 px icon action with a tooltip, busy and disabled-with-reason states. |
| `ResourceOverflowMenu` | `resource/row` | component | The ⋯ menu for a row. |
| `ResourceOverflowMenuItems` | `resource/row` | component | Its items, rendered for a `dropdown` or `context` surface. |
| `ResourceOverflowMenuItem` | `resource/row` | type | An item or a separator. |
| `ResourceContextMenu` | `resource/row` | component | The same items on right-click, or long press on a phone. |
| `ResourceRowDetailChevron` | `resource/row` | component | A 14 px chevron for `trailingVisual`, shown on hover and focus. |
| `targetsResourceAction` | `resource/row` | function | `true` when a click landed on a link, a button or `[data-row-action]`, or outside the row. Use it to stop a whole-row click. |
| `ResourceStatus` | `resource/atoms` | component | A 6 px coloured dot and a word. See Open questions. |
| `ResourceStatusTone` | `resource/atoms` | type | `"success" \| "warning" \| "error" \| "muted"` |
| `ResourceMeta` | `resource/atoms` | component | Facts joined by `·`, stacked on narrow screens. |
| `ResourceIconFrame` | `resource/atoms` | component | A 24 px box that hands its glyph a 14 px class. |
| `ResourceCardStat` | `resource/atoms` | component | A 12 px glyph and a number. No caller today. |
| `useResourceRouteLabel` | `resource-route-label` | hook | Tells the app shell the name of the open resource for its header. |
| `ResourceCollectionPage` | `resource/collection` | component | Description, mode tabs and actions above a collection. |
| `ResourceCollectionViewport` | `resource/collection` | component | Toolbar, a scroll area and a sticky footer. |
| `ResourceBrowseGrid` | `resource/collection` | component | A grid of 368 px-minimum columns. |
| `ResourceBrowseCard` | `resource/collection` | component | A card that opens a thing. |
| `ResourceTemplateBrowseCard` | `resource/collection` | component | A card that starts something from a template. |
| `ResourceSourceShelf` | `resource/collection` | component | A titled shelf of cards from one source. |
| `ResourceShelfAction` | `resource/collection` | component | A small ghost button for a shelf header. |
| `ResourceShelfSeeAllAction` | `resource/collection` | component | `ResourceShelfAction` that says "See all". No caller today. |
| `ResourceDetailPage` | `resource/detail-sections` | component | The detail page: title row, metadata, actions, sections. |
| `ResourceDetailOverviewSection`, `ResourceDefinitionSection`, `ResourceDetailConfigurationSection`, `ResourceDetailReleaseSection`, `ResourceDetailIncludesSection`, `ResourceActivitySection` | `resource/detail-sections` | components | One titled section each; they differ only in `data-resource-detail-section`. |
| `ResourceDetailStack` | `resource/detail-shell` | component | Stacks sections with 24 px between them and a line. |
| `ResourceDetailPanel` | `resource/detail-shell` | component | A raised, recessed or flat panel inside a section. |
| `ResourceDetailCollection` | `resource/detail-shell` | component | A bordered list of lines inside a section. |
| `ResourcePromptPreview` | `resource/detail-shell` | component | A read-only saved prompt with context chips. |
| `ResourceInstallControl` | `resource/detail-controls` | component | Install button with a pending state. No caller today. |
| `ResourceInstalledControl` | `resource/detail-controls` | component | "Installed" chip. No caller today. |

Not re-exported, so not public: `ResourceFilterGroup`, `ResourceCreateTemplate` (types, toolbar), `ResourceSectionTitle`, `ResourceDetailList`, `ResourceDetailSurface`, `ResourcePromptContextItem` (detail-shell), `ResourceDetailSection`, `ResourceDetailSectionKind`, `ResourceDetailSectionProps` (detail-sections), `ResourceCollectionMode` (collection), `RESOURCE_ROUTE_LABEL_EVENT` (route label; the app shell imports it from `resource-route-label`). To name the two toolbar types, index a public one: `ResourceCreateTemplateGroup["templates"][number]` and `ComponentProps<typeof ResourceFilterMenu>["groups"][number]`.

`ResourceCardStat`, `ResourceDetailOverviewSection`, `ResourceInstallControl`, `ResourceInstalledControl` and `ResourceShelfSeeAllAction` are public but have no product caller; only a story uses `ResourceInstallControl` (`apps/app/src/components/tools/PluginsAndSkillsDetailStates.stories.tsx:931`). Use them where they fit.

### `resource-pagination`

| Export | Kind | Purpose |
| --- | --- | --- |
| `RESOURCE_LIST_PAGE_SIZE` | constant | `10`. The default page size of the hooks below (`resource-pagination.tsx:89`, `:191`, `:251`), so you need not pass it. |
| `RESOURCE_GRID_PAGE_SIZE` | constant | `12` |
| `useResourcePagination` | hook | Slices an array into pages and keeps the page across size changes. |
| `useResourceViewportPageSize` | hook | Measures how many rows fit in a viewport. |
| `useResourceInfiniteItems` | hook | Slices an array for load-more scrolling. |
| `ResourceInfiniteScrollSentinel` | component | Calls `onLoadMore` near the end of the scroll area. |
| `ResourcePagination` | component | "1–10 of 47", Previous, "Page 1 of 5", Next. |

## Props

No component on this page spreads unknown props, except `ResourceControlButton`, `ResourceShelfAction` and `ResourceShelfSeeAllAction` (all `Button` props) and the `h2`-based `ResourceSectionTitle`. Pass only what is listed.

### `ResourceToolbar`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `searchValue` | `string` | required | Controlled search text. |
| `onSearchChange` | `(value: string) => void` | required | Called on typing and on Clear. |
| `searchPlaceholder` | `string` | required | Placeholder, and the accessible name when there is no `searchLabel`. |
| `searchLabel` | `string` | `searchPlaceholder` | Names the `search` landmark, the input and the condensed search button. |
| `controls` | `ReactNode` | none | Filter and sort menus after the search. |
| `combinedControls` | `ReactNode` | none | One control that replaces `controls` when they no longer fit. Only used with `compact`. |
| `action` | `ReactNode` | none | One trailing action, pushed to the end (`ml-auto`), usually `ResourceCreateButton`. |
| `compact` | `boolean` | `false` | Keep one line: no wrapping, search `flex-1` with a 160 px basis, 4 px gaps below 768 px, and measure to swap in `combinedControls`. Without it the row wraps: the search takes the full width until the toolbar is 512 px wide (`@min-[32rem]`), then shares the line. |
| `expandSearchOnFocus` | `boolean` | `false` | Only with `compact`, which does the measuring. When the row is short of room, the search becomes a 32 px icon button that expands over the controls. The field uses `text-xs` and `enterKeyHint="search"`. |

### `ResourceControlButton`

`Button` props (see [Button](button.md)) plus:

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `label` | `string` | required | `aria-label`. |
| `icon` | `IconName` | none | Leading 16 px glyph. |
| `text` | `string` | none | Visible text; makes the button `size="sm"` instead of `"icon"`. |
| `count` | `number` | none | A small count after the text when above 0, `aria-hidden`. |
| `trailingIcon` | `IconName` | none | Trailing 16 px glyph. |
| `active` | `boolean` | `false` | Engaged look: a filter or sort is set. |
| `open` | `boolean` | `false` | Engaged look while its menu is open. |
| `tooltip` | `ReactNode` | `label` | Tooltip text, shown below. |

`variant`, `size` and `type` are set by the component.

### `ResourceOption`

| Field | Type | Effect |
| --- | --- | --- |
| `id` | `string` | Value reported to `onChange`. |
| `label` | `string` | Text, 12 px. |
| `leading` | `ReactNode` | 16 px slot before the text. |
| `description` | `string` | Second line, 10 px, `text-subtle-foreground`. |
| `disabled` | `boolean` | Option cannot be toggled or chosen. |
| `omitDirection` | `boolean` | Sort only: no direction arrow, and the label drops "ascending/descending". |

### `ResourceMultiSelectMenu` and `ResourceMultiSelectMenuItems`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `label` | `string` | required | Menu heading, trigger name ("Status" or "Status: 2 selected") and tooltip ("Status: All" or the chosen labels). |
| `selectedValues` | `readonly string[]` | required | Chosen option ids. |
| `options` | `readonly ResourceOption[]` | required | |
| `onChange` | `(values: string[]) => void` | required | New set of ids. |
| `icon` | `IconName` | none | Trigger glyph (menu only). |
| `showLabel` | `boolean` | `false` | Trigger shows `label`, a count and a chevron (menu only). |
| `compact` | `boolean` | `false` | Tighter menu: content `w-max max-w-64` (256 px) with 2 px padding, items 6 px from the edge, on fine pointers and from `md` up. Without it the content is at least 176 px wide (`min-w-44`). |
| `clearInFooter` | `boolean` | `false` | Adds a separator and "Clear filter", disabled when nothing is chosen. |
| `showHeading` | `boolean` | `true` | Shows `label` as the menu heading. |

### `ResourceFilterMenu`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `groups` | `readonly { id: string; label: string; options: readonly ResourceOption[]; selectedValues: readonly string[]; onChange: (values: string[]) => void }[]` | required | One labelled `DropdownMenuGroup` each, separated by lines. Groups with no options are skipped. |
| `compact` | `boolean` | `false` | As above. |

The trigger is a `SlidersHorizontal` icon button named "Filters" or "Filters: Status: Enabled; Trigger: Manual".

### `ResourceSortMenu` and `ResourceSortMenuItems`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `value` | `string \| null` | required | Chosen option id, or `null` for no sort. |
| `direction` | `"asc" \| "desc"` | required | Shown as an up or down arrow on the chosen option. |
| `options` | `readonly ResourceOption[]` | required | |
| `onChange` | `(value: string) => void` | required | Called with the picked id. Flip `direction` yourself when the same id comes back, as the catalog does. |
| `onClear` | `() => void` | none | Adds a "Sort" (placeholder) option, or "Clear sort" in the footer. Also turns on the engaged look while a sort is set. |
| `placeholderLabel` | `string` | `"Sort"` | Name of the no-sort option. |
| `compact` | `boolean` | `false` | Tighter menu. The content is at least 160 px wide (`min-w-40`) either way. |
| `clearInFooter` | `boolean` | `false` | Move clearing to a footer item. |
| `showHeading` | `boolean` | `true` | "Sort" heading. |
| `showLabel` | `boolean` | `false` | Trigger shows the chosen label and a chevron (menu only). |
| `triggerIcon` | `IconName` | `"ArrowUpDown"` | Trigger glyph (menu only). |
| `tooltip` | `string` | the sort state, "Sort: Name, ascending" | Trigger tooltip (menu only). |

### `ResourceCreateButton`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `label` | `string` | required | Text of the main button, e.g. "New automation". The chevron is named "`label` options". |
| `templates` | `readonly { label: string; description: string; prompt: string; icon?: IconName }[]` | required | Shown under "Examples" when there are no `templateGroups`. Only `label` and the 16 px `icon` show; `description` is read by screen readers only (`sr-only`). |
| `templateGroups` | `readonly ResourceCreateTemplateGroup[]` | none | Replaces `templates` with labelled groups. |
| `menuActions` | `readonly ResourceCreateMenuAction[]` | `[]` | `{ label, icon, onSelect }` items above the templates. |
| `onCreate` | `(prompt?: string) => void` | required | Main button calls it with no prompt; a template calls it with its `prompt`. |
| `compactWhenNarrow` | `boolean` | `false` | Tighter padding and a tooltip with `label`. The label stays visible. |

### `ResourceRow`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `title` | `ReactNode` | required | Name, inside the open button, one line. |
| `onOpen` | `() => void` | required | Runs on the title button and on a click anywhere on the row that is not a link, button or `[data-row-action]`. |
| `openLabel` | `string` | none | `aria-label` of the title button ("Open Nightly CI check"). Also the context menu's name when there is no `contextMenuLabel`. |
| `leading` | `ReactNode` | none | 24 px slot before the title; adds the first grid column. |
| `titleMeta` | `ReactNode` | none | A muted note after the title, same line. |
| `state` | `ReactNode` | none | Inline after the title, inside the button, e.g. `StatusBadge`. |
| `titleAside` | `ReactNode` | none | Next to the title button but outside it; the title line may wrap. |
| `description` | `ReactNode` | none | One muted line below, cut when too long. Often `ResourceMeta`. |
| `persistentActions` | `ReactNode` | none | Always-visible controls, e.g. a [Switch](switch.md). Marked `data-row-action`. |
| `actions` | `ReactNode` | none | Controls shown on hover and focus, e.g. `ResourceOverflowMenu`. Marked `data-row-action`. |
| `actionsVisibility` | `"hover" \| "always"` | `"hover"` | `always` keeps `actions` visible. |
| `trailingMeta` | `ReactNode` | none | A small fact on the right, always visible. |
| `trailingVisual` | `ReactNode` | none | 24 px slot at the far right, usually `ResourceRowDetailChevron`. |
| `muted` | `boolean` | `false` | 60 % opacity for the whole row. |
| `contextMenuItems` | `readonly ResourceOverflowMenuItem[]` | none | Same actions on right-click and long press. |
| `contextMenuLabel` | `string` | `openLabel`, then `"Actions"` | Name of that menu. |
| `className` | `string` | none | Merged onto the row grid. |

The row sets `data-resource-row`, which `useResourceViewportPageSize` measures.

### `RowActions`

`ResourceRow` already places its controls in [`RowActions`](../../../packages/shared-ui/src/components/ui/row-actions.tsx).
For a custom row, start with the [catalog example](../../../apps/app/.ladle/catalog/examples/row-actions.tsx).
Import from `@omnyo/shared-ui/row-actions` in the app or `@/components/ui/row-actions` in a plugin.

- Put `group/action-row relative` on the row. Its surface stays visible between the controls. Individual buttons still show hover and focus feedback.
- By default the actions reserve space and appear on hover, focus, an open menu or a device without hover. Pass `visibility="always"` for persistent controls.
- For a fluid row, pass `overflow` with a button label, size, expanded state and expansion handler. Below 48rem or without hover, a More button reveals the controls. Keyboard expansion focuses the first enabled button. The caller decides when to collapse the row.
- Give the adjacent text `min-w-0 flex-1` and `rowActionContentFade(expanded)` to fade its edge as actions appear. Keep fills and gradients off the action group.

### `ResourceOverflowMenuItem`

`{ kind?: "item"; label: string; icon?: IconName; tone?: "default" | "destructive"; disabled?: boolean; disabledReason?: string; onSelect: () => void } | { kind: "separator" }`. A disabled item with a `disabledReason` stays focusable in a dropdown, shows the reason in a tooltip on its left and does nothing when chosen.

### `ResourceOverflowMenu`, `ResourceOverflowMenuItems`, `ResourceContextMenu`

| Component | Prop | Type | Default | Effect |
| --- | --- | --- | --- | --- |
| `ResourceOverflowMenu` | `label` | `string` | required | Trigger `aria-label` and the phone sheet's screen-reader heading. |
| | `items` | `readonly ResourceOverflowMenuItem[]` | required | |
| | `disabled` | `boolean` | `false` | Disables the trigger. |
| `ResourceOverflowMenuItems` | `items` | as above | required | |
| | `surface` | `"dropdown" \| "context"` | required | Which menu item styles to use. |
| `ResourceContextMenu` | `label` | `string` | required | Menu name. |
| | `items` | as above | required | With no non-separator item, or without a `document`, it renders only `children`. |
| | `children` | `ReactNode` | required | The trigger area. |
| | `disabled` | `boolean` | `false` | Turns the menu off. |
| | `dragging` | `boolean` | `false` | Keeps it closed during a drag and closes it if a drag starts. |
| | `shouldOpen` | `(event: React.MouseEvent) => boolean` | none | Veto a right-click, e.g. on a nested control. |

Menu content: `align="end"`, `w-max`, 128 to 288 px wide.

### `ResourceActionButton`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `label` | `string` | required | `aria-label`, and the tooltip when there is no `tooltipLabel`. |
| `icon` | `IconName` | required | 16 px glyph. Replaced by a spinning `Loading` glyph while `loading`. |
| `onClick` | `() => void` | required | Not called while `disabled`. |
| `tooltipLabel` | `string` | none | Shorter tooltip ("Run now"). |
| `loading` | `boolean` | `false` | Spinner and `aria-busy`. |
| `disabled` | `boolean` | `false` | Without a reason: native `disabled`. With a reason: stays focusable, `aria-disabled`, 50 % opacity, no hover fill, click swallowed. |
| `disabledReason` | `ReactNode` | none | Tooltip text while disabled. |
| `className` | `string` | none | Merged last. |

### `ResourceListPanel`, `ResourceListState`, `ResourceRowDetailChevron`

| Component | Prop | Type | Default | Effect |
| --- | --- | --- | --- | --- |
| `ResourceListPanel` | `children` | `ReactNode` | required | Rows. |
| | `className` | `string` | none | Merged onto the card. Sets `data-resource-list-panel`. |
| `ResourceListState` | `state` | `"loading" \| "empty" \| "error"` | required | |
| | `message` | `string` | required | Read by screen readers while loading; shown when empty or failed. |
| | `onRetry` | `() => void` | none | Shows Retry, for `error` only. |
| | `loadingRows` | `number` | `4` | Skeleton rows. |
| | `layout` | `"list" \| "detail"` | `"list"` | `detail` centres it at `maxWidthClassName` for a detail page. |
| | `maxWidthClassName` | `string` | `"max-w-3xl"` | Width for `detail`. |
| `ResourceRowDetailChevron` | none | | | |

### Atoms

| Component | Prop | Type | Default | Effect |
| --- | --- | --- | --- | --- |
| `ResourceStatus` | `tone` | `ResourceStatusTone` | required | Dot colour: `bg-success`, `bg-warning`, `bg-destructive`, `bg-muted-foreground/50`. |
| | `children` | `ReactNode` | required | Word, `text-xs text-muted-foreground`, cut. |
| `ResourceMeta` | `items` | `readonly (ReactNode \| null \| undefined \| false)[]` | required | Falsy items dropped. |
| `ResourceIconFrame` | `children` | `(glyphClassName: string) => ReactNode` | required | Called with `"size-3.5"`. |
| | `className`, `style` | | none | On the 24 px box. |
| `ResourceCardStat` | `icon` | `IconName` | required | 12 px glyph. |
| | `children` | `ReactNode` | required | The number. |
| | `iconClassName` | `string` | none | On the glyph. |
| | `accessibleLabel` | `string` | none | `aria-label` of the stat. |
| `ResourceTabDescription` | `children` | `ReactNode` | required | |
| `useResourceRouteLabel(label, routeKey?)` | `label` | `string \| null \| undefined` | | Sends the label on the next microtask; sends `null` on unmount or change. `routeKey` re-sends when the route changes with the same label. |

### Collection

| Component | Prop | Type | Default | Effect |
| --- | --- | --- | --- | --- |
| `ResourceCollectionPage` | `id` | `string` | required | Prefix for tab and panel ids (`<id>-<mode>-tab`). |
| | `description` | `ReactNode` | required | `ResourceTabDescription` at the top. |
| | `modes` | `readonly { id: Mode; label: ReactNode; count?: number; accessibleLabel?: string }[]` | none | Mode tabs. With `modes` you must pass `activeMode` and `onModeChange`. |
| | `activeMode` | `Mode` | | |
| | `onModeChange` | `(mode: Mode) => void` | | |
| | `actions` | `ReactNode` | none | End of the mode row. |
| | `bandClassName` | `string` | none | On the inner band of each row, to align with the content. |
| | `children` | `ReactNode` | required | The `tabpanel`. |
| `ResourceCollectionViewport` | `toolbar` | `ReactNode` | none | Above the scroll area. |
| | `children` | `ReactNode` | required | Scrolls. |
| | `footer` | `ReactNode` | none | Sticky at the bottom. |
| | `scrollId` | `string` | none | `id` of the scroll viewport, for `ResourcePagination`'s `scrollTargetId`. |
| | `viewportRef` | `Ref<HTMLDivElement>` | none | The scroll viewport, for `useResourceViewportPageSize`. |
| | `contentClassName`, `bandClassName` | `string` | none | On the viewport and on the toolbar and footer bands. |
| `ResourceBrowseGrid` | `children`, `className` | | | |
| `ResourceBrowseCard` | `title` | `ReactNode` | required | One line. |
| | `openLabel` and `onOpen` | `string` and `(trigger: HTMLButtonElement) => void` | none | Both or neither. With them, a full-card button opens the thing and the card gets a hover look. |
| | `pointerOnlyOpen` | `boolean` | `false` | The full-card button leaves the tab order and the accessibility tree; use when `headerAction` does the same thing. |
| | `leading`, `leadingClassName` | | none | 24 px slot before the title. |
| | `description` | `ReactNode` | none | Clamped to `descriptionLines`. |
| | `descriptionLines` | `2 \| 3` | `2` | |
| | `byline` | `ReactNode` | none | Bottom left. |
| | `footerMeta` | `ReactNode` | none | Bottom right. |
| | `footer` | `ReactNode` | none | Bottom row across both columns. |
| | `headerAction` | `ReactNode` | none | Top right; marked `data-row-action`. |
| | `contextMenuItems`, `contextMenuLabel` | | none | As on `ResourceRow`; the label defaults to "`title` actions" when `title` is a string, else "Actions". |
| | `className` | `string` | none | |
| `ResourceTemplateBrowseCard` | `title` | `string` | required | |
| | `description` | `ReactNode` | required | Three lines. |
| | `onUse` | `() => void` | required | Card click and the "Use template" action. |
| `ResourceSourceShelf` | `label` | `ReactNode` | required | Shelf title (`h2`, 13 px, muted). |
| | `description` | `ReactNode` | none | Muted sentence under it. |
| | `hideDescriptionWhenNarrow` | `boolean` | `false` | Hides it below a 640 px shelf. |
| | `leading` | `ReactNode` | none | Before the title. |
| | `browseAction` | `ReactNode` | none | Right of the header, e.g. `ResourceShelfSeeAllAction`. |
| | `children` | `ReactNode` | required | |
| `ResourceShelfAction` | `Button` props without `size` and `variant` | | | Ghost, `text-xs`, muted. |
| `ResourceShelfSeeAllAction` | `Button` props without `children`, `size`, `variant` | | | Says "See all". |

### Detail page

| Component | Prop | Type | Default | Effect |
| --- | --- | --- | --- | --- |
| `ResourceDetailPage` | `title` | `ReactNode` | required | `h1`, one line. |
| | `children` | `ReactNode` | required | Sections, usually in `ResourceDetailStack`. |
| | `titleMeta` | `ReactNode` | none | Muted note after the title. |
| | `leading`, `leadingClassName` | | none | 16 × 24 px slot before the title. |
| | `metadata` | `ReactNode` | none | `text-xs` subtle line under the title. |
| | `metadataLeading` | `ReactNode` | none | With `leading` and `metadata`, puts the title and metadata in a two-column grid. |
| | `actionMenu` | `ComponentProps<typeof ResourceOverflowMenu>` | none | Use one label and item list for the overflow button and the header context menu. This takes precedence over `overflowMenu`. |
| | `actions`, `lifecycleControl`, `overflowMenu` | `ReactNode` | none | Right of the title, in that order, 8 px apart. |
| | `maxWidthClassName` | `string` | `"max-w-3xl"` | Page width (768 px). |
| Section parts | `label` | `ReactNode` | required | Section `h2`. |
| | `children` | `ReactNode` | required | |
| | `actions` | `ReactNode` | none | Right of the heading. |
| | `id`, `className` | | none | On the `section`. |
| `ResourceDetailStack` | `children`, `className` | | | |
| `ResourceDetailPanel` | `surface` | `"raised" \| "recessed" \| "flat"` | `"raised"` | |
| | `children`, `className` | | | |
| `ResourceDetailCollection` | `children`, `className` | | | |
| `ResourcePromptPreview` | `children` | `ReactNode` | required | Prompt text, whitespace kept. |
| | `context` | `readonly { icon?: IconName; label: ReactNode }[]` | `[]` | Chips under the text. |
| | `disabled` | `boolean` | `false` | Recessed fill, muted text, `aria-disabled`. |
| | `className` | `string` | none | |
| `ResourceInstallControl` | `accessibleLabel` | `string` | required | `aria-label`. |
| | `onAction` | `() => void` | required | |
| | `label` | `string` | `"Install"` | |
| | `icon` | `IconName` | `"Download"` | |
| | `pendingLabel` | `string` | `"Installing"` | |
| | `pending` | `boolean` | `false` | Spinner, disabled, `aria-busy`. |
| | `disabled` | `boolean` | `false` | |
| | `presentation` | `"label" \| "icon" \| "compact"` | `"label"` | `icon` and `compact` hide the text and show `tooltip`. |
| | `tooltip` | `ReactNode` | none | Only without a label. |
| | `count` | `{ display: string; accessibleLabel: string }` | none | Count after the label, linked by `aria-describedby`. |
| | `className` | `string` | none | |
| `ResourceInstalledControl` | `accessibleLabel` | `string` | required | |
| | `count` | as above | none | |

### `resource-pagination`

| Export | Signature | Behaviour |
| --- | --- | --- |
| `useResourcePagination` | `(items, { pageSize?: number = 10, resetKey?: string = "" })` → `{ items, page, pageSize, total, visibleCount, setPage }` | Pages are 0-based. A new `resetKey` (the query and filters) returns to page 0. A new `pageSize` keeps the first visible item on screen. The page is clamped when `items` shrink. |
| `useResourceViewportPageSize` | `(viewport: HTMLElement \| null, { fallbackPageSize?: number = 10, resetKey?: string })` → `number` | Fits whole rows: viewport height minus the `[data-resource-list-panel]` padding and border, divided by the tallest `[data-resource-row]`. Re-measures once per frame on resize and DOM changes; forgets the tallest row when the width changes. |
| `useResourceInfiniteItems` | `(items, { pageSize?: number = 10, resetKey?: string })` → `{ items, total, hasMore, loadMore }` | Shows at least one page; `loadMore` adds a page. Loaded rows stay when `pageSize` shrinks. |
| `ResourceInfiniteScrollSentinel` | `{ hasMore: boolean; itemCount: number; loading?: boolean = false; onLoadMore: () => void }` | Watches itself with an `IntersectionObserver` rooted at the nearest `[data-resource-collection-scroll]` or `[data-infinite-scroll-root]`, 240 px early. Renders nothing when there is no more and nothing loading. |
| `ResourcePagination` | `{ page: number; pageSize: number; total: number; visibleCount: number; onPageChange: (page: number) => void; scrollTargetId?: string }` | Renders nothing when `total <= pageSize`. On a page change, scrolls `scrollTargetId` to the top on the next frame. |

## Variants and sizes

`text-sm` is 13 px (15 px on a phone), `text-xs` 12 px (14 px), `text-2xs` 10 px (11 px), `text-base` 15 px (16 px on any coarse pointer).

| Part | Fine pointer | Coarse pointer | Type | Radius | Colours |
| --- | --- | --- | --- | --- | --- |
| `ResourceListPanel` | 16 px side padding, 4 px top and bottom | same | | 16 px (`rounded-2xl`) | `bg-card`, `border-border`, rows `divide-border` |
| `ResourceRow` | grid, 12 px gaps, 12 px above and below; leading column 24 px | same | title `text-sm` medium; `titleMeta` and `description` `text-xs` | | title `text-foreground`; notes `text-muted-foreground` |
| `ResourceActionButton` | 24 px, 16 px glyph | 36 px | | 6 px | ghost, `text-muted-foreground`, hover `text-foreground` |
| `ResourceOverflowMenu` trigger | 28 px | 36 px | | 6 px | ghost, muted |
| `ResourceRowDetailChevron` | 14 px | 14 px | | | `text-subtle-foreground` |
| Toolbar search field | 32 px; 32 px left padding; 14 px glyph 10 px from the edge | 36 px on a tablet, 32 px on a phone | `text-sm`, 16 px on touch | 6 px | field tokens, see [Text field](text-field.md) |
| Toolbar clear button | 32 px | 36 px | | | ghost, muted |
| `ResourceControlButton` | 32 px; icon-only 32 px square | icon-only 36 px; with text 32 px | `text-xs` | 6 px | `border-input bg-background text-muted-foreground`; engaged `bg-state-active text-foreground` |
| `ResourceCreateButton` | 24 px (`Button size="sm"`), split | 32 px | `text-sm` | 6 px outer corners | `default` (ink) button |
| `ResourcePagination` | outline `Button size="sm"`, 24 px; "Page n of m" at least 96 px | buttons 32 px | range and page `text-xs`; buttons `text-sm` | 6 px buttons | range `text-subtle-foreground`, page `text-muted-foreground` |
| `ResourceListState` empty or error | dashed panel, 12 px sides, 24 px top and bottom | same | `text-sm` | 16 px | `text-muted-foreground`, `border-border` dashed |
| `ResourceListState` loading | skeleton rows: 24 px square, 14 × 144 px and 12 × 224 px lines | same | | 4 px square | `bg-surface-selected` pulse |
| Mode tabs (`ResourceCollectionPage`) | 12 px sides, 4 px top and bottom | same | `text-sm` medium; count `text-2xs` | 6 px | active `bg-accent text-foreground`; rest `text-muted-foreground` |
| `ResourceCollectionViewport` | 20 px gaps; 12 px right gutter from `md`; 8 px scrollbar that hides after 600 ms | same | | | footer `bg-background`, `border-border/70` top |
| `ResourceBrowseGrid` | columns at least 368 px (`23rem`) or the full width, 10 px gaps | same | | | |
| `ResourceBrowseCard` | at least 112 px tall, 12 px padding, 8 px gaps | same | title `text-sm` medium; description and byline `text-xs` | 16 px | `bg-card`, `border-border`; hover `border-foreground/30`, ink 2.5 % fill, `shadow-sm` |
| `ResourceSourceShelf` | inset 12 px, gaps 8 px, label gap 6 px (`--resource-source-shelf-*` in `theme.css`) | same | title `text-sm` medium; description `text-xs` | | `text-muted-foreground` |
| `ResourceDetailPage` | up to 768 px, 24 px between blocks | same | title `text-base` semibold; metadata `text-xs` | | metadata `text-subtle-foreground` |
| Detail section | 12 px between heading and body; heading row at least 24 px | same | heading `text-sm` medium | | `text-foreground` |
| `ResourceDetailStack` | 24 px above and below each section, line between | same | | | `divide-border/80` |
| `ResourceDetailPanel` | | | | 6 px | raised `bg-surface-raised shadow-sm border-border`; recessed `bg-surface-recessed/70 border-border` |
| `ResourcePromptPreview` | at least 68 px; 16 px left, 56 px right padding | same | `text-sm`, relaxed | 16 px | `bg-background`; disabled `bg-surface-recessed/55` |
| `ResourceInstallControl` | 28 px; label at least 80 px wide | 32 px | `text-xs` | 6 px | outline button |
| `ResourceInstalledControl` | 28 px | same | `text-xs` medium | 6 px | `bg-success/10`, `border-success/30`, success mixed 72 % with ink |

## States

| State | Where | How it looks | Driven by |
| --- | --- | --- | --- |
| Rest | Row | No fill; `actions` and chevron hidden (opacity 0) | `actionsVisibility="hover"` |
| Hover | Row | `actions` and chevron appear; no row fill | `group-hover` |
| Hover | Card | Darker border, faint fill, small shadow | `onOpen` present |
| Focus | Title button, card button, toolbar buttons | 2 px `ring/80` outline, 2 px offset (`FOCUS_RING_CLASS`); the chevron and `actions` appear when focus enters the row. The search field uses the field ring instead (`FIELD_FOCUS_RING_CLASS`: `ring` border and a 2 px `ring/35` outline) | `:focus-visible`, `focus-within` |
| Menu open | Row | `actions` stay visible while a menu in them is open | `has-[[data-state=open]]` |
| Muted | Row | 60 % opacity | `muted` |
| Busy | `ResourceActionButton`, `ResourceInstallControl` | Spinning `Loading` glyph, `aria-busy` | `loading`, `pending` |
| Disabled with reason | `ResourceActionButton`, menu items | 50 % opacity, still focusable, reason in the tooltip | `disabled` + `disabledReason` |
| Engaged | `ResourceControlButton` | `bg-state-active text-foreground` | `active` or `open` |
| Loading | List | Skeleton panel after 200 ms (`DelayedLoading`) | `ResourceListState state="loading"` |
| Empty | List | Dashed panel with the message | `state="empty"` |
| Error | List | Dashed panel, message and an outline Retry | `state="error"` and `onRetry` |
| Search condensed, expanded | Toolbar | 32 px search button; expanded field covers the controls, which become `inert` and hidden | `expandSearchOnFocus` and width |
| Selected mode | Collection page | `bg-accent` tab | `activeMode` |

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | Each row's title button, then its persistent actions, then its actions (revealed on focus) |
| Return or Space | Opens the row or card, or presses the focused action |
| Return in the search | Submits the `search` form: focus stays in the field, or the expanded field collapses |
| Esc in an expanded search | Collapses it and returns focus to the search button |
| Esc in a menu | Closes it |
| Left, Right in mode tabs | Selects and focuses the previous or next mode, wrapping |
| Home, End in mode tabs | Selects and focuses the first or last mode |
| Space or Return on a checkbox item | Toggles it; the menu stays open |
| Space or Return on a sort option | Picks it (`onChange`); the menu stays open |

Roles: the toolbar's form is a `search` landmark; the search input, filter and sort triggers are named with their current state ("Filters: Status: Enabled", "Sort: Last run, descending"); the sort options are `menuitemradio` with `aria-checked`; mode tabs are a `tablist` of `tab`s with `aria-selected` and `aria-controls`, and the panel is a focusable `tabpanel`; loading announces `message` through a `status`, empty is a `status`, error an `alert`; `ResourcePagination` is a `nav` named "Results pagination"; the infinite sentinel says "Loading more…" in a polite `status`; `ResourcePromptPreview` is a read-only `textbox` named "Saved prompt".

You must supply: `openLabel` on every `ResourceRow` and `ResourceBrowseCard` ("Open Nightly CI check"); `label` on every overflow menu ("Weekly content feed actions"); an `aria-label` on a switch in `persistentActions`; `aria-hidden="true"` on a decorative `leading` glyph.

## Touch and phones

- `actions` and the chevron are always visible where the device has no hover (`[@media(hover:none)]:opacity-100`). The catalog's Tablet and Phone frames only change sizes, so they do not show this.
- Row action buttons grow to 36 px.
- `contextMenuItems` open on long press on a viewport up to 767 px.
- Dropdown menus (overflow, filter, sort, create) become bottom sheets on a viewport up to 767 px. Each sheet's `sr-only` heading is its `mobileTitle`: the overflow menu's `label`, "Filters", the multi-select `label`, "Sort", "Examples".
- Toolbar inputs render at 16 px on touch because `theme.css` raises every text input to at least 16 px.
- `ResourceMeta` stacks its items in a column below 640 px and drops the dots.
- The mobile app (`apps/mobile`) cannot use these components.

## Rules

- Do put the toolbar, then the list (or its state), then the pagination, as in the example.
- Do pass `resetKey` (the query and filters) to `useResourcePagination` so a new search starts on page 1.
- Do give every row `openLabel`, and put row menus in `actions` with the same items in `contextMenuItems`.
- Do use `StatusBadge` from [Status row](status-row.md) in `state` for a state word.
- Do mark any extra control inside a row with `data-row-action`, or the row's click opens the thing as well.
- Don't put a `Button` in `title` or `description`; use `persistentActions` or `actions`.
- Don't change row padding, type size or colours with `className`.
- Don't build a bordered list with `divide-y` and your own rows for a collection.

## Tokens it uses

`bg-card`, `border-border`, `divide-border`, `border-input`, `bg-background`, `bg-state-hover`, `bg-state-active`, `bg-accent`, `bg-surface-raised`, `bg-surface-recessed`, `bg-surface-selected`, `bg-success`, `bg-warning`, `bg-destructive`, `text-foreground`, `text-muted-foreground`, `text-subtle-foreground`, `text-popover-foreground`, `shadow-sm`, `rounded-2xl`, `rounded-md`, `rounded-sm`, `text-base`, `text-sm`, `text-xs`, `text-2xs`, `FOCUS_RING_CLASS`, `FIELD_FOCUS_RING_CLASS` (search field), `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS`, `--resource-source-shelf-inset`, `--resource-source-shelf-section-gap`, `--resource-source-shelf-label-gap`, `--resource-source-shelf-action-inline`, `--resource-source-shelf-action-block`, `--resource-source-shelf-header-inset`. See [Color](../foundations/color.md), [Elevation](../foundations/elevation.md), [States](../foundations/states.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

Family: [`list-rows`](../migration/list-rows.md). Recognise them by a bordered card that divides hand-built rows with `divide-y`, often with its own skeleton, empty paragraph and "Load more" button. Regex: `divide-y[^"`]*rounded-(lg|xl|2xl)[^"`]*border|rounded-(lg|xl|2xl)[^"`]*border[^"`]*divide-y` (31 matches in `apps/app/src`, `plugins` and `standalone-plugins` on 17 December 2026). The table also lists sites found by reading, not by the regex: hand-built "Load more" buttons, a hand-built listbox and a tinted state pill. Judge each: a collection to browse moves to `ResourceListPanel` and `ResourceRow`; a list of things with a state moves to `StatusList` ([Status row](status-row.md)); fixed content moves to [Card](card.md).

| Site | What it is | Move to |
| --- | --- | --- |
| `apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx:269` | Hand-built skeleton panel | `ResourceListState state="loading"` |
| `apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx:350`, `:416` | Archived chats per project, rows with links, a "Load more" button | `ResourceListPanel`, `ResourceRow`, and `ResourceInfiniteScrollSentinel` or keep the button |
| `plugins/storage-retention/app.tsx:962`, `:1174`, `:1454`, `:1702`, `:1845`; `plugins/storage-retention/managed-panel.tsx:352` | Machine and worktree lists with their own empty paragraphs | `ResourceListPanel` and `ResourceRow`, `ResourceListState` |
| `plugins/automations/detail-view.tsx:1054` | Run history with "Load more" | `ResourceInfiniteScrollSentinel` or `ResourcePagination` |
| `standalone-plugins/smart-queues/app.tsx:46` | Queue jobs with a state | `StatusList` |
| `plugins/team-chat/app/SlackImportView.tsx:1670`, `plugins/tasks/views/manage/preset-list.tsx:46`, `standalone-plugins/pursue/plan-runs.tsx:168`, `plugins/automations/workflow-panel.tsx:1104`, `:1969`, `workflow-research.tsx:81`, `:490`, `workflow-setup.tsx:861`, `:1066`, `:1099` | Bordered lists inside panels | Judge each |
| `apps/app/src/components/onboarding/OnboardingViews.tsx` (9 lists), `RecommendedSkillsStep.tsx:81`, `:91`, `apps/app/src/views/NeedsYouPage.tsx:407` | Bordered lists in onboarding and Needs you | Judge each; likely `StatusList` or [Card](card.md) |
| `apps/app/src/components/plugin/management/PluginBrowseControls.tsx:550` | A hand-built multi-select category `listbox` with its own arrow-key handler | `ResourceMultiSelectMenuItems` or `ResourceFilterMenu` |
| `plugins/automations/overview-view.tsx` (`AutomationProblemRow` `state`) | Tinted status pill | `StatusBadge`, family `label-chips` |

The toolbar's own search field is an `Input` with an absolutely placed glyph (`resource/toolbar.tsx`), which DESIGN.md forbids; it belongs to the [`search-fields`](../migration/search-fields.md) family, which moves it to `SearchField` inside shared code. Callers of `ResourceToolbar` change nothing.

## Example

```tsx
import { useState } from "react";
import {
  ResourceListPanel,
  ResourceListState,
  ResourceRow,
  ResourceToolbar,
} from "@omnyo/shared-ui/resource-list";
import {
  ResourcePagination,
  useResourcePagination,
} from "@omnyo/shared-ui/resource-pagination";

const PLUGINS = ["Git", "Stats", "Tasks", "Memory", "Canvas", "Skills"];

export function PluginList() {
  const [query, setQuery] = useState("");
  const matches = PLUGINS.filter((name) =>
    name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const pages = useResourcePagination(matches, { pageSize: 4, resetKey: query });

  return (
    <div className="flex flex-col gap-3">
      <ResourceToolbar
        searchValue={query}
        searchPlaceholder="Search plugins"
        onSearchChange={setQuery}
      />
      {matches.length === 0 ? (
        <ResourceListState state="empty" message="No plugins match." />
      ) : (
        <ResourceListPanel>
          {pages.items.map((name) => (
            <ResourceRow
              key={name}
              title={name}
              description="Installed on Mac Pro"
              openLabel={`Open ${name}`}
              onOpen={() => {}}
            />
          ))}
        </ResourceListPanel>
      )}
      <ResourcePagination
        page={pages.page}
        pageSize={pages.pageSize}
        total={pages.total}
        visibleCount={pages.visibleCount}
        onPageChange={pages.setPage}
      />
    </div>
  );
}
```

## Open questions

- `ResourceStatus` draws a hand-coloured 6 px dot (`resource/atoms.tsx:16-25`), where DESIGN.md says to use `StatusDot`. **Until decided:** leave its one caller (`apps/app/src/components/tools/PluginCapabilities.tsx:739`); a new status word on a resource page uses `StatusDot` beside the text.
- `ResourceOverflowMenu`, `ResourceActionButton` and `ResourceTemplateBrowseCard` resize `Button size="icon"` to `size-7` or `size-6` (`resource/row.tsx:130`, `:212`, `resource/collection.tsx:466`), not `icon-xs` or `icon-sm`. **Until decided:** leave them, as the [`icon-buttons`](../migration/icon-buttons.md) playbook does, and pass no size class to these components.
- `ResourceCollectionPage`'s mode tabs are hand-built buttons with `bg-accent` and no `FOCUS_RING_CLASS` (`resource/collection.tsx:76-90`), not [Tabs](tabs.md) or [Segmented control](segmented-control.md). **Until decided:** pass `modes` and do not wrap the collection in `Tabs` or `SegmentedControl` of your own.
- `ResourceInstalledControl` writes a raw colour, `text-[color:color-mix(in_oklab,var(--success)_72%,var(--ink))]` (`resource/detail-controls.tsx:101`), where `text-success-foreground` exists. **Until decided:** leave it; it has no product caller, and it takes no `className` to override.
- `ResourceInstalledControl`, its `count` and `ResourceCardStat` put `aria-label` on a plain `span` with no role (`resource/detail-controls.tsx:100`, `:108`, `resource/atoms.tsx:95`), so screen readers read the visible text instead. **Until decided:** make the visible text say enough on its own, and treat `accessibleLabel` on these three as unread.
