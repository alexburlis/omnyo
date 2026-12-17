# List panel

Search a list in a panel, with its loading, empty and error states.

| | |
| --- | --- |
| Family | Pattern |
| Components | [Search field](../components/search-field.md), [Section](../components/section-header.md), [Segmented control](../components/segmented-control.md), [List row](../components/list-row.md), [Status row](../components/status-row.md) (`StatusDot`), [Skeleton](../components/skeleton.md), [Load error](../components/load-error.md), [Empty state](../components/empty-state.md), [Button](../components/button.md) |
| App import | `@omnyo/shared-ui/search-field`, `section-header`, `segmented-control`, `list-row`, `status-row`, `skeleton`, `load-error`, `empty-state`, `button` |
| Plugin import | The same modules under `@/components/ui/<module>`; each has a registry item in [`packages/plugin-registry/r`](../../../packages/plugin-registry/r) |
| Example | [`examples/list-panel.tsx`](../../../apps/app/.ladle/catalog/examples/list-panel.tsx) (123 lines, `ListPanelExample`) |
| Catalog | Patterns → List panel (`patterns--list-panel--overview`), page [`list-panel.stories.tsx`](../../../apps/app/.ladle/catalog/list-panel.stories.tsx) |
| Tests | No test of its own. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts) checks that every example import is an app export and a plugin registry item; [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) bans raw radius, text-size and ring literals in the example |

Search on top, a section header with the count and a filter, then the rows. The
search field and the header stay put in every state, so the panel does not jump
when the rows arrive.

## Use it for

- A list beside other content that people search, such as chats, branches or
  plugins in a side panel.
- Picking the item that the rest of the panel shows.

## Use something else when

| You need | Use |
| --- | --- |
| A full page of things to sort, filter and page through | [Resource list](../components/resource-list.md) |
| To choose one item from a long list and close | [Command list](../components/command.md) |
| A few items, each with a status and actions | [Status row](../components/status-row.md) |
| The rows on their own, with no search or states | [List row](../components/list-row.md) |

These four come from the catalog page's guide.

## Anatomy

In this order, top to bottom, inside one column:

| # | Part | Component and props in the example |
| --- | --- | --- |
| 1 | Frame | A `div` with `flex max-h-80 w-full max-w-90 flex-col gap-1` (at most 320 px tall and 360 px wide, 4 px between parts) |
| 2 | Search | `SearchField` with `ref`, `aria-label="Search chats"`, `placeholder="Search chats"`, `value`, `onValueChange`, `busy={load === "loading"}` and `clearOnEscape`. No `surface`, so it is `plain`, right for a panel on the page or in a popover. In a sidebar pass `surface="recessed"`; on a grouped or tinted background, `surface="raised"` (`search-field.tsx:14–22`). |
| 3 | Header | `SectionHeader` with `title="Chats"`, `count` (only when `load === "ready"`) and `actions` |
| 3a | Filter, in the header's `actions` | `SegmentedControl` with `ariaLabel="Show"`, `size="sm"`, `value`, `onValueChange` and two `options`: All and Running |
| 4 | Scroll region | A `div` with `min-h-0 flex-1 overflow-y-auto`. Only this part scrolls. |
| 5 | Body, one of the states below | Loading skeletons, `LoadError`, `EmptyState`, or the rows |
| 5a | Row | `ListRow` with `selected` and `onClick`, holding a `StatusDot` (`tone` `active` or `neutral`, `label` "Running" or "Idle") and the title in a `span` with `min-w-0 flex-1 truncate` |

The example's own props:

| Prop | Type | Default | What it does |
| --- | --- | --- | --- |
| `chats` | `readonly { id; title; running }[]` | required | The items. The first is selected at mount. |
| `load` | `"loading"` \| `"error"` \| `"ready"` | `"ready"` | Which body to draw |
| `defaultQuery` | `string` | `""` | Starting text in the search field |
| `onRetry` | `() => void` | none | Shown as Retry in the error state; without it there is no Retry |

Filtering runs on every render: a row shows when the filter is All or the chat
is running, and its title contains the trimmed, lower-cased query.

## Sizes

From the catalog page, and the components' own classes:

| Part | Mouse | Tablet | Phone |
| --- | --- | --- | --- |
| Search field | 28 px | 36 px | 40 px |
| Filter (`SegmentedControl` `sm`) | 24 px | 28 px | 28 px |
| Row (`ListRow`) | 28 px | 36 px | 40 px |
| Section header | 32 px (`min-h-8`) | 32 px | 32 px |
| Skeleton row | 28 px (`h-7`) | 28 px | 28 px |
| Clear filters and Retry (`Button` `outline` `sm`) | 24 px | 32 px | 32 px |

The catalog page lists the first three rows. Tablet forces the touch rules
(`pointer-coarse:`); Phone also forces the narrow-screen rules
(`max-md:pointer-coarse:`).

## States

| State | When | What shows |
| --- | --- | --- |
| Ready | `load="ready"` and at least one row matches | The rows. The count shows the number of matching rows. |
| Loading | `load="loading"` | The search field shows a spinner in place of the magnifier and sets `aria-busy`. The count is hidden. The body is a `div` with `role="status"` and `aria-label="Loading chats"` holding four 28 px rows, each a `Skeleton` dot (`size-2 rounded-full`) and a 12 px bar (`h-3`) at `w-40`, `w-28`, `w-36` and `w-24`. The example shows them at once; in real code wrap that body in `DelayedLoading` (200 ms, `delayed-loading.tsx:10`), as `plugins/tasks/shell/sidebar.tsx:247` does. `DESIGN.md` ("Loading reveal") says skeletons appear only after the reveal delay, and the catalog's former migration list moves loading onto `delayed-loading`. |
| Error | `load="error"` | `LoadError` with `title="Could not load chats"` and `message="Mac Studio did not answer. Check that it is online, then retry."`, and Retry when `onRetry` is set. The count is hidden. The catalog's Load error specimen goes to loading on Retry, then to ready after 1200 ms. |
| Empty | `chats` is empty | `EmptyState` with `icon="MessageSquare"`, `message="No chats yet. Chats you start here show up in this list."` and `className="px-2 py-3"`. The count shows 0. |
| No results | Chats exist but none match | `EmptyState` with `icon="Search"` and "No chats match.", then `Button variant="outline" size="sm"` "Clear filters", in a column with `gap-2 px-2 py-3`. The catalog specimen opens with the query "release notes". |
| Long content | Many chats, long titles | Titles cut on one line. The rows scroll inside the scroll region while the search field and header stay on top. The catalog uses 40 chats, one of them with a 99-character title. |
| Phone | The catalog's Side panel or Phone device | Both draw the stage at 360 px. Phone also forces the touch and narrow-screen rules, so rows and the search field take their 40 px phone heights, and wraps the stage in `CompactViewportOverrideProvider`, so `useIsCompactViewport()` is true. Nothing else changes. |

## Keyboard and screen readers

| Key or action | What happens | Where it comes from |
| --- | --- | --- |
| Tab | Search field, then Clear search (only while there is text), then the filter, then each row in turn, or Retry or Clear filters in those states | DOM order; `SegmentedControl` gives its group one tab stop (the selected segment has `tabIndex` 0) |
| Left and Right arrows on the filter | Change the filter. Up, Down, Home and End also move it. | `SegmentedControl` (`role="radiogroup"`, segments `role="radio"`) |
| Return or Space on a row | Makes it the selected row | `ListRow` is a `button type="button"` |
| Esc in the search field | Empties it while it has text, and stops the key there so the surface around it does not close | `SearchField` `clearOnEscape` |
| Clear search | Empties the field and puts focus back in it | `SearchField` |
| Clear filters | Empties the search and resets the filter to All, then focuses the search field | Example `clearFilters` |
| Retry | Focuses the search field, then calls `onRetry` | Example. The comment marks it as an INVARIANT: Retry goes away while loading, so focus must move before it does. |

Screen readers hear:

- The search field as a search box (`role="searchbox"`) named "Search chats",
  busy while loading.
- "Chats" and the count as plain text: `SectionHeader` draws its title in a
  `span`, not a heading. The example passes no `countLabel`, so the count is a
  bare number. Pass one (for example `countLabel="12 chats"`): `SectionCount`
  then hides the number from screen readers and reads the label
  (`section-header.tsx:17–24`).
- The filter as a radio group named "Show".
- The selected row with `aria-current="true"`, which `ListRow` sets from
  `selected`.
- Each row's status as an image named "Running" or "Idle", because `StatusDot`
  gets a `label`.
- "Loading chats" as a status while loading, and the error through `LoadError`'s
  `role="alert"`.

## Touch and phones

- Rows grow to 36 px on a coarse pointer and 40 px on a phone; the search field
  does the same. Do not set heights on them.
- The filter stays 28 px on touch, below the 36 px the other controls reach.
- Keep the filter to three short options at most beside the title, as `DESIGN.md`
  says for a narrow panel. More options get their own row.

## Rules

1. Keep the order: search, header, body. The search field and header render in
   every state.
2. Give the panel a maximum height and let only the body scroll
   (`min-h-0 flex-1 overflow-y-auto`).
3. Show the count only when the list is loaded. A count of 0 is fine for an
   empty list. Give it a `countLabel` that names the items.
4. Tell empty and no results apart. Empty says how items arrive. No results
   offers Clear filters.
5. Before a control goes away, move focus to one that stays: Retry and Clear
   filters both focus the search field.
6. Use `ListRow` with `selected` for rows, a `StatusDot` with a `label` for state,
   and a truncating title. Never a button with its own height, radius and
   selected fill.
7. Say what failed and what to do next in the error, as the example's message
   does.
8. Wrap the loading skeletons in `DelayedLoading`, so they appear only after
   200 ms.

## Tokens

`max-h-80` (320 px), `max-w-90` (360 px), `gap-1` (4 px), `px-2 py-3` around
the empty states, and through the components: `rounded-row`,
`bg-state-hover`, `bg-state-active`, `bg-surface-selected` (skeleton),
`INSET_FOCUS_RING_CLASS` on rows and `LIST_HOVER_TRANSITION`.

## Real screens

| Screen | Status | Notes |
| --- | --- | --- |
| [`plugins/tasks/shell/sidebar.tsx`](../../../plugins/tasks/shell/sidebar.tsx) | Closest | `ListRow` at line 62, skeletons in `DelayedLoading` at line 247. No search field. |
| [`plugins/team-chat/app/ChatSidebar.tsx`](../../../plugins/team-chat/app/ChatSidebar.tsx) | Should follow | Has `SearchField` (line 835) and `LoadError` (line 808), but its conversation rows are hand-written (`rounded-[10px] px-2 py-1.5` at lines 859 and 884; `rounded-[10px] px-2 py-1` with `conversationRowClass`, defined at line 52, at 953, 1086 and 1188) and its skeleton is its own `ConversationRowsSkeleton` (line 1042). |
| [`plugins/tasks/views/work/sidebar.tsx`](../../../plugins/tasks/views/work/sidebar.tsx) | Should follow | Has `SegmentedControl` (line 393), `LoadError` (line 374) and `Skeleton`, but its rows use a hand-written `rowClass` at line 68 (`min-h-8 rounded-lg px-2 text-xs … aria-[current=page]:bg-state-active`). |
| [`apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx`](../../../apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx) | Same states, other parts | `SearchField` (line 234), skeletons, a `Notice` with `role="alert"` and "Try again" (line 279) for the error, and `EmptyStateBlock` for no results. A settings list, not a side panel. |

## Hand-written versions to replace

The pattern has no family of its own. Its parts belong to these families,
which list every site:

| Part | Family |
| --- | --- |
| Rows | [List rows](../migration/list-rows.md) |
| Search fields | [Search fields](../migration/search-fields.md) |
| Loading and empty bodies | [Empty and loading states](../migration/empty-loading-states.md) |
| Error bodies | [Notices](../migration/notices.md) (covers `load-error`) |

## Example

The full code is
[`apps/app/.ladle/catalog/examples/list-panel.tsx`](../../../apps/app/.ladle/catalog/examples/list-panel.tsx).
Its shape:

```tsx
<div className="flex max-h-80 w-full max-w-90 flex-col gap-1">
  <SearchField ref={searchRef} aria-label="Search chats" placeholder="Search chats"
    value={query} onValueChange={setQuery} busy={load === "loading"} clearOnEscape />
  <SectionHeader title="Chats" count={load === "ready" ? visible.length : undefined}
    actions={<SegmentedControl ariaLabel="Show" size="sm" value={filter}
      onValueChange={setFilter} options={[{ value: "all", label: "All" },
      { value: "running", label: "Running" }]} />} />
  <div className="min-h-0 flex-1 overflow-y-auto">
    {/* loading skeletons | LoadError | EmptyState | no results | rows */}
    <ListRow selected={chat.id === selectedId} onClick={() => setSelectedId(chat.id)}>
      <StatusDot tone={chat.running ? "active" : "neutral"} label={chat.running ? "Running" : "Idle"} />
      <span className="min-w-0 flex-1 truncate">{chat.title}</span>
    </ListRow>
  </div>
</div>
```

## Open questions

- **Skeleton rows do not match row heights on touch.** The example's skeleton
  rows are a fixed 28 px (`h-7`, `examples/list-panel.tsx`), while `ListRow`
  grows to 36 px on touch and 40 px on a phone, so the list jumps when it
  loads. **Until decided:** copy the example's 28 px skeleton rows and do not
  write a fine and touch height pair for them.
- **Every row is a tab stop.** With 40 chats that is 40 Tab presses; neither
  `ListRow` nor the example handles Up, Down, Home or End. **Until decided:**
  keep one tab stop per row, as the example does, and add no roving focus of
  your own.
- **The filter is 28 px on touch**, below the 36 px of the other controls,
  because `SegmentedControl` `sm` stops there. **Until decided:** use
  `size="sm"` as the example does and set no height.
