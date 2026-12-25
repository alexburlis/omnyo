# List rows

Hand-styled rows that pick what the rest of a panel shows move onto `ListRow`. Target: [List row](../components/list-row.md).

DESIGN.md: "Picking what a panel shows: `ListRow` with `selected`, or `asChild` and `aria-current="page"` for a link. Never a button with its own height, radius and selected fill."

What belongs here: a `button` or `a` in a vertical list, full width, with its own radius, padding, hover fill and a selected fill that marks the open item, plus the plain action rows in the same list ("New bot", "Manage") so every row keeps one height and radius. What does not: menu and combobox options (`role="option"`, a highlighted item that follows the arrow keys), tree rows with indent and drag targets, rows with roving focus and hover actions, and the app sidebar's own rows. See [Leave alone](#leave-alone).

Families that touch these rows own their part:

| Part of the row | Family |
| --- | --- |
| A hand-written `focus-visible:ring-*` or `outline-*` on the row | Removed here: `ListRow` brings `INSET_FOCUS_RING_CLASS`. Do not count it again in [`focus-rings`](focus-rings.md). |
| An unread or item count at the end of the row | [`count-badges`](count-badges.md) (use `SECTION_COUNT_CLASS`) |
| A status dot at the start of the row | [`status-marks`](status-marks.md) |
| A row in a sidebar of the app itself (`SectionSidebar`, `PluginSidebarEntry`, thread rows) | Stays on `sidebar-row-classes`; see [modules](../modules.md#sidebar-row-classes) |

## Spot it

### Tailwind row with a 10 px radius

Team Chat and Automations copy the sidebar row by hand: `rounded-[10px]`, `px-2` or `px-2.5`, `py-1` or `py-1.5`, a selected fill chosen in a ternary, no `aria-current` in Team Chat.

[`plugins/team-chat/app/ChatSidebar.tsx:52`](../../../plugins/team-chat/app/ChatSidebar.tsx) and `:953`:

```tsx
function conversationRowClass(active: boolean, hasUnread: boolean, muted: boolean): string {
  if (active) return "bg-state-active font-medium text-foreground";
  if (hasUnread) return "font-semibold text-foreground hover:bg-state-hover";
  if (muted) return "text-subtle-foreground hover:bg-state-hover hover:text-foreground";
  return "text-muted-foreground hover:bg-state-hover hover:text-foreground";
}
// …
className={`flex w-full items-center justify-between rounded-[10px] px-2 py-1 text-left ${conversationRowClass(active, hasUnread, channel.muted)}`}
```

[`plugins/automations/bots-sidebar.tsx:343`](../../../plugins/automations/bots-sidebar.tsx), a link with `aria-current="page"`, a 34 px minimum and `bg-muted` as the selected fill:

```tsx
className={`group flex min-h-[34px] items-center gap-2 rounded-[10px] px-2.5 py-1.5 text-sm leading-tight transition-colors hover:bg-state-hover focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring ${
  isActive ? "bg-muted font-medium text-foreground" : "text-foreground"
}`}
```

Every Team Chat channel, DM and Threads row is drawn by [`ChannelPaneButton`](../../../plugins/team-chat/app/ChannelPaneButton.tsx), whose own `<button {...props}>` (`:35`) takes the caller's `rounded-[10px]` classes and adds pane drag. In the same Channels list, "Other channels" ([`ChatSidebar.tsx:1049`](../../../plugins/team-chat/app/ChatSidebar.tsx)) is a plain action row that shows more channels: `rounded-[10px] px-2 py-1 text-xs text-muted-foreground`, `aria-expanded` and a turning `ChevronRight`. It is not a group title ([`section-headers`](section-headers.md) leaves it out too).

### Tailwind row with `aria-[current=page]:bg-*`

The selected fill follows `aria-current` instead of a ternary. [`plugins/tasks/views/work/sidebar.tsx:68`](../../../plugins/tasks/views/work/sidebar.tsx) defines it once and uses it at `:192` (milestone), `:424` (view), `:570` (project) and `:664` ("Manage"):

```tsx
const rowClass = cn(
  "flex min-h-8 w-full items-center gap-2 rounded-lg px-2 text-left text-xs transition-colors hover:bg-state-hover aria-[current=page]:bg-state-active",
  WORK_INSET_FOCUS_RING_CLASS,
);
```

`bots-sidebar.tsx:195` ("Ask Luna") does the same with `aria-[current=page]:bg-muted` and `pointer-coarse:min-h-11`.

### Tailwind action rows with `rounded-md`

Rows in the same list that only act ("New bot", a bot profile, "Suggestions"): [`plugins/automations/bots-sidebar.tsx:215`](../../../plugins/automations/bots-sidebar.tsx), `:226`, `:244`.

```tsx
className="block min-h-7 w-full truncate rounded-md px-2 text-left text-sm hover:bg-state-hover focus-visible:outline-2 max-sm:min-h-11 pointer-coarse:min-h-11"
```

The same kind of row, one per list, elsewhere:

| Where | What it does | Hand-written look |
| --- | --- | --- |
| [`apps/app/src/components/secondary-panel/BrowserNewTabScreen.tsx:47`](../../../apps/app/src/components/secondary-panel/BrowserNewTabScreen.tsx) | A browser history row on the new-tab screen, inside `ContextMenuTrigger asChild` | `cn(LAUNCHER_ROW_BASE_CLASS, "hover:bg-state-hover")`: `rounded px-2 py-1.5`, `focus-visible:ring-1` ([`launcherRow.tsx:11`](../../../apps/app/src/components/secondary-panel/launcherRow.tsx)) |
| [`apps/app/src/components/secondary-panel/NewTabContentSearch.tsx:510`](../../../apps/app/src/components/secondary-panel/NewTabContentSearch.tsx) | A content match that opens the file at the line; a path line and an excerpt line | `min-h-11 rounded-md px-2 py-1 break-all hover:bg-state-hover focus-visible:ring-1 focus-visible:ring-foreground` |
| [`apps/app/src/components/thread/WorkspaceChangesList.tsx:72`](../../../apps/app/src/components/thread/WorkspaceChangesList.tsx), [`plugins/git/FileRow.tsx:24`](../../../plugins/git/FileRow.tsx) | A changed file that opens it, inside `ContextMenuTrigger asChild` | `rounded px-1` on the `WORKSPACE_CHANGE_ROW_CLASS` grid, or `rounded-md px-2 py-1 text-xs`; `hover:bg-state-hover` and a ring or `focus-visible:bg-state-hover` |
| [`apps/app/src/components/thread/timeline/TurnGitPill.tsx:163`](../../../apps/app/src/components/thread/timeline/TurnGitPill.tsx) | A commit row that copies its SHA, beside a link out | `COMMIT_ROW_BUTTON_CLASS` (`:62`): `rounded-sm px-1.5 py-1 text-xs`, `max-md:pointer-coarse:py-2` |
| [`standalone-plugins/workspace-github/components/workbench.tsx:264`](../../../standalone-plugins/workspace-github/components/workbench.tsx) | "Save this view" at the foot of `RailViews` | `h-7 rounded-md px-2.5 text-xs text-muted-foreground` |
| [`standalone-plugins/workspace-github/app.tsx:996`](../../../standalone-plugins/workspace-github/app.tsx) | "Manage repositories" at the foot of the rail, with a count | `mt-auto h-9 border-t border-border-seam px-4 text-xs text-muted-foreground hover:text-foreground`, no fill |

### Keyboard-shortcut sheet rows

[`apps/app/src/components/commands/AppCommandShortcutOverlay.tsx:725`](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx): one row per command, with its `Keycaps` at the end. Clicking a row opens the shortcut editor beside it, and the row stays filled while it is being edited.

```tsx
<button
  className={cn(
    "flex w-full items-center gap-3 rounded-md px-1.5 py-1 text-left text-xs text-foreground hover:bg-state-hover focus-visible:bg-state-hover",
    INSET_FOCUS_RING_CLASS,
    editingCommand === row.command && "bg-surface-selected hover:bg-surface-selected",
  )}
  data-app-shortcut-row={row.command}
  onClick={(event) => onEdit(row.command, event.currentTarget.getBoundingClientRect())}
  title={row.description}
  type="button"
>
```

### Unstyled row button inside a styled wrapper

The `button` has no look of its own; a wrapper `div` draws the row and holds other controls beside the button.

- [`apps/app/src/components/secondary-panel/NewTabActions.tsx:343`](../../../apps/app/src/components/secondary-panel/NewTabActions.tsx): the new-tab action row. The wrapper (`:336`) carries `LAUNCHER_ACTION_ROW_BASE_CLASS` and the hover fill; the `AppCommandShortcutHint`, the drag handle and `action.trailing` sit beside the button.
- [`plugins/team-chat/app/ChatSidebar.tsx:1508`](../../../plugins/team-chat/app/ChatSidebar.tsx): a teammate in "Start a direct message". The wrapper is a bordered hover row (`rounded-md border border-border px-3 py-2 hover:bg-state-hover`); the button opens the DM, and a "Group" checkbox `label` sits beside it.

### Divided rows in a framed list

Full-width rows divided by a line, in a frame another family owns ([`cards`](cards.md), Bordered list).

| Where | What it does | Hand-written look |
| --- | --- | --- |
| [`plugins/tasks/views/detail/sections.tsx:106`](../../../plugins/tasks/views/detail/sections.tsx) | A sub-task (status, key, title, status word) that opens it | `h-9 border-b border-border-hairline px-3 text-sm last:border-b-0 hover:bg-state-hover`, `INSET_FOCUS_RING_CLASS` |
| [`standalone-plugins/workspace-github/app.tsx:1272`](../../../standalone-plugins/workspace-github/app.tsx) (`PullPicker`) | A pull request that the side panel then shows | `grid min-h-8 grid-cols-[1rem_minmax(0,1fr)_auto] px-2.5 text-sm hover:bg-state-hover` in an `li` with `border-b` |
| [`standalone-plugins/workspace-github/components/inspector.tsx:1367`](../../../standalone-plugins/workspace-github/components/inspector.tsx) | A related pull request that opens in the panel | The same grid at `min-h-6 text-xs hover:text-foreground`, no fill, no padding |

### Rail and project rows with a selected ternary

[`standalone-plugins/workspace-github/components/workbench.tsx:106`](../../../standalone-plugins/workspace-github/components/workbench.tsx) (`RailButton`, used three times by `RailViews` at `:179`, `:217` and `:233`), `aria-pressed` and a 28 px grid. The repository rows below it in `RailRepositories` (`:338`) look the same but are a filter that turns several on at once; see [Leave alone](#leave-alone).

```tsx
<button
  type="button"
  aria-pressed={selected}
  onClick={onSelect}
  className={cn(
    "grid h-7 w-full grid-cols-[0.875rem_minmax(0,1fr)_auto] items-center gap-x-2 rounded-md px-2.5 text-left text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
    selected ? "bg-state-active text-foreground" : "text-foreground hover:bg-state-hover",
  )}
>
```

[`standalone-plugins/canvas/components/canvas-sidebar.tsx:208`](../../../standalone-plugins/canvas/components/canvas-sidebar.tsx) (`CanvasSidebarView`), a two-line project row:

```tsx
aria-current={activeProjectId === entry.projectId ? "page" : undefined}
className={`flex w-full items-start gap-2 rounded-md px-2 py-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring hover:bg-state-hover ${activeProjectId === entry.projectId ? "bg-state-active" : ""}`}
```

### Plugin CSS rows

The row is a bare `button` or a class, and the plugin's stylesheet draws the radius, hover and selected fill.

| Where | Class and rule | Selected state |
| --- | --- | --- |
| [`standalone-plugins/skill-discovery/library-page.tsx:1825`](../../../standalone-plugins/skill-discovery/library-page.tsx), `:1842`, [`prompt-browser.tsx:248`](../../../standalone-plugins/skill-discovery/prompt-browser.tsx) | `.sd-item` ([`app.css:373`](../../../standalone-plugins/skill-discovery/app.css)): 8 px padding, 8 px radius, `--sd-hover`, `--sd-selected` | `aria-current="true"` |
| [`library-page.tsx:1561`](../../../standalone-plugins/skill-discovery/library-page.tsx), `:1612`, `:1726` | `.sd-tree-item` ([`app.css:288`](../../../standalone-plugins/skill-discovery/app.css)): 31 px minimum, 6 px radius, inside `.sd-branch-row` which draws the fill and a 2 px ink bar | `aria-current="page"` (650 weight), fill on the wrapper's `data-selected` |
| [`standalone-plugins/sentry/src/ui/view.tsx:473`](../../../standalone-plugins/sentry/src/ui/view.tsx) ("All projects"), `:488` | `.sentry-project-nav button` ([`style.css:232`](../../../standalone-plugins/sentry/src/ui/style.css)): 8 px side padding, `--sentry-soft` hover | `aria-pressed`, a Sentry-purple 9 % fill and border |
| [`plugins/storage-retention/src/worktrees/app.tsx:2015`](../../../plugins/storage-retention/src/worktrees/app.tsx) | `.wt-files button` ([`style.css:588`](../../../plugins/storage-retention/src/worktrees/style.css)): 5 × 8 px padding, `text-xs`, `--radius-sm` | `aria-pressed`, `--accent` fill, 600 weight |
| [`plugins/storage-retention/src/worktrees/app.tsx:1679`](../../../plugins/storage-retention/src/worktrees/app.tsx) (worktree), `:1830` (branch) | `.wt-open` ([`style.css:293`](../../../plugins/storage-retention/src/worktrees/style.css)): the body of a `.wt-row`, a two-column grid (identity, condition), 10 × 12 px padding; the row draws `--accent` on hover (`:286`). The checkbox, purge button and `ResourceContextMenu` sit beside it | `.wt-selected` on the `.wt-row` wrapper (`app.tsx:1641`) while the changes inspector shows it |
| [`plugins/storage-retention/src/worktrees/sidebar-details.tsx:131`](../../../plugins/storage-retention/src/worktrees/sidebar-details.tsx) | `.wt-side-item` ([`style.css:855`](../../../plugins/storage-retention/src/worktrees/style.css)): a bordered 6 px card row, 10 px padding, `--accent` hover; it opens that item's detail in the project Git popover | None |
| [`standalone-plugins/canvas/components/editor.tsx:366`](../../../standalone-plugins/canvas/components/editor.tsx) | `.cnv-island-members :where(button)` ([`editor.css:695`](../../../standalone-plugins/canvas/editor.css) to `:727`): 6 × 8 px padding, 6 px radius, 13 px, `--accent` hover, `small` meta at 11 px; it picks the node the inspector shows | None |
| [`standalone-plugins/canvas/components/project.tsx:2331`](../../../standalone-plugins/canvas/components/project.tsx) (`adoptBoardRow`, also used by the board picker at `:3274`), `:2569` (outline "Chats"), `:3353` ("Resolved chats") | `.cnv-project-row` ([`project.css:566`](../../../standalone-plugins/canvas/project.css)), with `.cnv-project-row-meta` for the count | `data-current="true"` or a parent's `aria-selected` (`:590`); these three rows set neither |
| [`standalone-plugins/canvas/components/sources.tsx:395`](../../../standalone-plugins/canvas/components/sources.tsx) | `button.cnv-source-item` ([`editor.css:438`](../../../standalone-plugins/canvas/editor.css) to `:459`, plus the `.cnv-source-item` rules at `:171` and `:225`): a two-line row (title, then provider and status in `text-xs` muted), 12 px block padding, no side padding, a line under each row. It picks the data source whose refresh, pause and modules the Sources panel shows below the list | `aria-pressed`, the title in `--primary` (`:457`) |
| [`standalone-plugins/self-improvement/app.tsx:619`](../../../standalone-plugins/self-improvement/app.tsx) | `.self-improvement-note` ([`app.css:50`](../../../standalone-plugins/self-improvement/app.css)): 6 × 2 px padding, 6 px radius, `--muted` hover; a Trash icon `Button` sits beside it | `aria-expanded={active}`: the open note shows its editor, one at a time |
| [`standalone-plugins/state-machines/src/ui/inspector/DraftOverview.tsx:90`](../../../standalone-plugins/state-machines/src/ui/inspector/DraftOverview.tsx) | `.stm-problem-row` ([`inspector.css:1191`](../../../standalone-plugins/state-machines/src/styles/inspector.css)): `align-items: flex-start`, 9 × 10 px padding, `--state-hover`; it selects the problem's target | None |
| [`standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx:237`](../../../standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx) (`TransitionRow`) | `.stm-next-row` ([`inspector.css:580`](../../../standalone-plugins/state-machines/src/styles/inspector.css)): 36 px minimum, 8 px radius, `--state-hover` and `--state-active`; `.stm-row-actions` sit beside it in the `.stm-next-item` `li` (`StateInspector.tsx:353`) | None |
| [`standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx:700`](../../../standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx) | `.stm-brief-history-btn` ([`overview.css:568`](../../../standalone-plugins/state-machines/src/styles/overview.css) to `:593`): 6 × 8 px padding, 7 px radius, `text-xs`, `--surface-raised` hover; it picks which run cycle the page shows | `.stm-brief-history-row--current` on the `li` (`:698`), 600 weight, `disabled` |

```tsx
// standalone-plugins/sentry/src/ui/view.tsx:488
<button key={id} aria-pressed={selectedProject === id} onClick={() => chooseProject(id)}>
  <span className="sentry-project-icon" aria-hidden="true">{projectName(id).slice(0, 1).toUpperCase()}</span>
  <span className="sentry-nav-name">{projectName(id)}</span>
  <span className="sentry-count">{issueCount(id)}</span>
</button>
```

## Recipe

`ListRow` is a `button type="button"` (or its only child with `asChild`) with `min-h-7` (28 px; 36 px on a tablet, 40 px on a phone), `px-2 py-1`, `gap-2`, `rounded-row` (10 px), `text-sm`, `text-foreground`, `hover:bg-state-hover`, `active:bg-state-active`, the same `bg-state-active` for `aria-current="true"` or `"page"`, and `INSET_FOCUS_RING_CLASS`. A direct `Icon` child is 16 px.

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { ListRow } from "@omnyo/shared-ui/list-row";` |
| `plugins/*` (bundled) | `import { ListRow } from "@/components/ui/list-row";` |
| `standalone-plugins/*` in this repository | `import { ListRow } from "@omnyo/shared-ui/list-row";` (each lists `@omnyo/shared-ui` as a workspace dependency) |
| A plugin built outside this repository | Copy [`list-row.json`](../../../packages/plugin-registry/r/list-row.json) first (it pulls in `focus-ring`, `motion`, `utils`, `@radix-ui/react-slot`), then import from `@/components/ui/list-row`. |

### Props to map

| Hand-written | `ListRow` |
| --- | --- |
| `selected ? "bg-state-active" : "hover:bg-state-hover"`, `bg-muted`, `bg-sidebar-accent`, `--sd-selected`, `--accent` | `selected` on a button. Drop the fill classes. |
| `aria-pressed={selected}` on a row | `selected`. `aria-pressed` says "toggle"; a row that opens something is current, not pressed. |
| `aria-current={x ? "page" : undefined}` on a link | `<ListRow asChild><a … aria-current={x ? "page" : undefined}>` |
| `aria-current={x ? "true" : undefined}` on a button | `selected={x}` (sets `aria-current="true"`) |
| `rounded-[10px]`, `rounded-md`, `rounded-lg`, `rounded`, CSS `border-radius` | Drop. `rounded-row` is built in. |
| `min-h-[34px]`, `min-h-8`, `h-7`, `pointer-coarse:min-h-11`, `max-sm:min-h-11` | Drop. Heights come from the component. See [Open questions](#open-questions) on the 44 px coarse rows. |
| `px-2.5`, `py-1.5`, `py-2`, `gap-x-2`, `text-left`, `w-full`, `flex items-center` | Drop. Keep `items-start` only for a two-line row (`className="items-start"` is placement). |
| `text-xs` on the row (Tasks, Team Chat footer rows, Storage Retention) | Drop. The row is `text-sm`. |
| `focus-visible:ring-*`, `focus-visible:outline-*`, `WORK_INSET_FOCUS_RING_CLASS` | Drop. |
| `transition-colors`, `LIST_HOVER_TRANSITION` | Drop. |
| `font-medium` on the selected row | Drop. The fill marks the row. |
| Unread weight (`font-semibold`) | Put it on the name `span`, not the row. |
| `grid grid-cols-[…]` with glyph, name, count | Glyph, then `<span className="min-w-0 flex-1 truncate">name</span>`, then the count with `SECTION_COUNT_CLASS` from `section-header`. |
| `title`, `onClick`, `onPointerDown`, `disabled`, `data-*`, `ref` | Pass through unchanged. |

### Steps for a Tailwind row

1. Replace the `button` or `a` with `ListRow` (`asChild` for an `a` or a router `Link`). When the row is a wrapper component that spreads its props onto its own `button`, keep the wrapper and render `ListRow` in place of its `button`, so no raw `button` is left. Team Chat's `ChannelPaneButton` ([`ChannelPaneButton.tsx:16`](../../../plugins/team-chat/app/ChannelPaneButton.tsx)) adds pane drag and a `ResourceContextMenu`, and spreads the rest onto `<button {...props}>` (`:35`): make that `<ListRow {...props} onPointerDown={…} onClick={…} />`. `ListRow` forwards its ref, so `ResourceContextMenu`'s trigger still works, and callers pass `aria-current={active ? "page" : undefined}` and drop their `rounded-[10px]` row classes.
2. Map the selected state with the table above and delete the ternary or helper (`conversationRowClass`, `rowClass`). Keep the helper only for text weight on the name span.
3. Move the glyph to be the first direct child so it gets the 16 px size; give it `aria-hidden="true"`.
4. Keep everything that is not styling: `ContextMenu` triggers (`ListRow` forwards its ref, so `ContextMenuTrigger asChild` works), prefetch handlers, `openIntentFromClick` and `aria-label`.

Before, [`plugins/tasks/views/work/sidebar.tsx:424`](../../../plugins/tasks/views/work/sidebar.tsx):

```tsx
<button
  type="button"
  className={rowClass}
  aria-label={value === undefined ? label : `${label} ${value}`}
  aria-current={route.view === view && route.projectId === null ? "page" : undefined}
  onClick={() => onNavigate({ ...scope, view, projectId: null })}
>
  <WorkGlyph name={icon} className="size-3.5 shrink-0 text-muted-foreground" />
  <span className="min-w-0 flex-1 truncate">{label}</span>
```

After:

```tsx
import { ListRow } from "@/components/ui/list-row";

<ListRow
  aria-label={value === undefined ? label : `${label} ${value}`}
  aria-current={route.view === view && route.projectId === null ? "page" : undefined}
  onClick={() => onNavigate({ ...scope, view, projectId: null })}
>
  <WorkGlyph name={icon} className="size-3.5 shrink-0 text-muted-foreground" />
  <span className="min-w-0 flex-1 truncate">{label}</span>
```

`aria-current="page"` on a button also draws the fill and, unlike `selected`, lifts muted text on the fill to its on-fill tier (see the list-row page's open question). Use `"page"` when the row changes the route, as Tasks does.

The rows with hover actions (`MilestoneRow` at `:192`, the project rows at `:570`) keep their wrapper `div` with `group/row` and the absolutely placed action. Only the inner button becomes `ListRow`; `className="pl-7"` or `"pl-1"` for the indent and `rowWithActionClass` (`pointer-coarse:pr-8`) are placement and stay.

Before, [`plugins/automations/bots-sidebar.tsx:330`](../../../plugins/automations/bots-sidebar.tsx):

```tsx
<a
  href={bot.openPath}
  aria-current={isActive ? "page" : undefined}
  onClick={…}
  className={`group flex min-h-[34px] items-center gap-2 rounded-[10px] px-2.5 py-1.5 text-sm leading-tight … ${isActive ? "bg-muted font-medium text-foreground" : "text-foreground"}`}
>
```

After:

```tsx
<ListRow asChild>
  <a href={bot.openPath} aria-current={isActive ? "page" : undefined} onClick={…}>
    <span role="img" aria-label={kind.label} className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground">
      <Icon name={kind.icon} className="size-4" aria-hidden />
    </span>
    <span className="min-w-0 flex-1">
      <span className="block truncate">{bot.name}</span>
      {bot.detail !== null ? <span className="block truncate text-xs text-muted-foreground">{bot.detail}</span> : null}
    </span>
  </a>
</ListRow>
```

Team Chat rows open a channel route (`handleSelectChannel` calls `openRoute`, `ChatSidebar.tsx:409`), so they take `aria-current={active ? "page" : undefined}` on `ChannelPaneButton`, not `selected`. Put `font-semibold` for unread and `text-subtle-foreground` for a muted channel on the name span. The plain rest colour becomes `text-foreground`, ListRow's rest colour, so read rows are no longer dimmed; unread rows still stand out by weight. Colour belongs to the component (`DESIGN.md`, "Is it only missing a size, state or variant?"), and [List row](../components/list-row.md#hand-written-versions-to-replace) says rest rows are `text-foreground`. "Other channels" (`ChatSidebar.tsx:1049`) is an action row in the same list, not a group title, so it becomes a `ListRow` too and keeps the list's height and radius:

```tsx
<ListRow key="other-channels" aria-expanded={expanded} onClick={() => setOtherChannelsOpen((open) => !open)}>
  <Icon name="ChevronRight" aria-hidden="true" className={`${DISCLOSURE_CHEVRON_TRANSITION} ${expanded ? "rotate-90" : ""}`} />
  <span className="min-w-0 flex-1 truncate">Other channels</span>
</ListRow>
```

Its text grows from `text-xs` to the row's `text-sm` and its muted rest colour goes, as for the channel rows.

### Other Tailwind rows

| Site | `ListRow` | Keep | Drop |
| --- | --- | --- | --- |
| Keyboard-shortcut sheet row (`AppCommandShortcutOverlay.tsx:725`) | `selected={editingCommand === row.command}` | `data-app-shortcut-row`, the `onClick` that reads `event.currentTarget.getBoundingClientRect()` (the row is a `button` with a forwarded ref), `title` (a [tooltips](tooltips.md) site), the trailing `Keycaps` | `rounded-md px-1.5 py-1`, `gap-3`, `text-xs`, the hover and `bg-surface-selected` fills, `INSET_FOCUS_RING_CLASS`. Text grows from 12 to 13 px and the row to `min-h-7`. |
| History row (`BrowserNewTabScreen.tsx:47`) | `ListRow` inside the existing `ContextMenuTrigger asChild` | `onClick`, `title`, the icon span, `LauncherRowTrailing` | `LAUNCHER_ROW_BASE_CLASS`, `hover:bg-state-hover`. Keep the constant in `launcherRow.tsx` while `NewTabFileSearch`'s options (menus-and-popovers) use it. |
| Content match (`NewTabContentSearch.tsx:510`) | `ListRow className="items-start"`; the path line and the excerpt `code` stack in a `min-w-0 flex-1` span | `key`, `data-panel-new-tab-item` (the panel's arrow keys), `ref`, `aria-disabled`, `onClick`, `break-all` on the text | `min-h-11` ([touch-targets](touch-targets.md)), `rounded-md px-2 py-1`, the hover and ring classes |
| Changed file (`WorkspaceChangesList.tsx:72`, `plugins/git/FileRow.tsx:24`) | `ListRow` inside the existing `ContextMenuTrigger asChild` | `aria-label`, `title`, `onClick`; `WORKSPACE_CHANGE_ROW_CLASS` as `className` (its grid is layout) | `rounded`, `rounded-md`, `px-1`, `px-2 py-1`, `text-xs`, the hover, `focus-visible:*` and `LIST_HOVER_TRANSITION` classes |
| Commit row (`TurnGitPill.tsx:163`) | `ListRow className="flex-1"` with the dot, SHA, subject and branch spans | The copy `onClick`; the link out beside it in the `li` | `COMMIT_ROW_BUTTON_CLASS`. Its `title` becomes a `Tooltip` ([tooltips](tooltips.md)). |
| "Save this view" (`workbench.tsx:264`), "Manage repositories" (`workspace-github/app.tsx:996`) | `ListRow` with the `Plus` or `FolderGit` icon first, so the foot rows keep the views' height and radius; the repository count in `SECTION_COUNT_CLASS` | `mt-auto` and `border-t border-border-seam` on a wrapper `div` around the "Manage repositories" row | `h-7`, `h-9`, `px-2.5`, `px-4`, `text-xs text-muted-foreground hover:text-foreground` |

Before, `AppCommandShortcutOverlay.tsx:725`:

```tsx
<button
  className={cn(
    "flex w-full items-center gap-3 rounded-md px-1.5 py-1 text-left text-xs text-foreground hover:bg-state-hover focus-visible:bg-state-hover",
    INSET_FOCUS_RING_CLASS,
    editingCommand === row.command && "bg-surface-selected hover:bg-surface-selected",
  )}
  data-app-shortcut-row={row.command}
  onClick={(event) => onEdit(row.command, event.currentTarget.getBoundingClientRect())}
  title={row.description}
  type="button"
>
  <span className="min-w-0 flex-1 truncate">{row.label}</span>
  <Keycaps keys={appShortcutKeycaps(row.shortcut, platform)} />
</button>
```

After:

```tsx
import { ListRow } from "@omnyo/shared-ui/list-row";

<ListRow
  selected={editingCommand === row.command}
  data-app-shortcut-row={row.command}
  onClick={(event) => onEdit(row.command, event.currentTarget.getBoundingClientRect())}
  title={row.description}
>
  <span className="min-w-0 flex-1 truncate">{row.label}</span>
  <Keycaps keys={appShortcutKeycaps(row.shortcut, platform)} />
</ListRow>
```

### Unstyled row button inside a styled wrapper

The wrapper drew the row because controls sit beside the button. Move the row look onto the button with `ListRow`, and make the wrapper a `group/row` `div` that only lays the siblings out, as in [When `ListRow` lacks something](#when-listrow-lacks-something) (hover actions).

- `NewTabActions.tsx:343`: `ListRow` keeps `id`, `data-panel-new-tab-item`, the `appCommandTarget(…)` spread, `aria-keyshortcuts`, `disabled` and `onClick`. The wrapper drops `LAUNCHER_ACTION_ROW_BASE_CLASS`, its hover and `focus-within` fills, and keeps `relative scroll-mt-7` and the `AppCommandShortcutHint`, drag handle and `action.trailing` beside the row.
- `ChatSidebar.tsx:1508`: `ListRow` holds the presence dot, the name and the `@handle`; the "Group" checkbox `label` stays beside it. The wrapper drops `rounded-md border border-border px-3 py-2 hover:bg-state-hover`; a per-row border goes.

Before, `ChatSidebar.tsx:1504`:

```tsx
<div key={member.userId} className="flex w-full items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm hover:bg-state-hover">
  <button type="button" onClick={() => { handleOpenDm(member.userId); }} className="flex min-w-0 flex-1 items-center gap-2 text-left">
    <span className={…presence dot…} />
    <span className="truncate font-medium">{member.displayName}</span>
    <span className="truncate text-xs text-muted-foreground">@{member.handle}</span>
  </button>
  <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">…Group</label>
</div>
```

After:

```tsx
<div key={member.userId} className="group/row flex w-full items-center gap-2">
  <ListRow className="flex-1" onClick={() => handleOpenDm(member.userId)}>
    <span className={…presence dot…} />
    <span className="truncate font-medium">{member.displayName}</span>
    <span className="truncate text-xs text-muted-foreground">@{member.handle}</span>
  </ListRow>
  <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">…Group</label>
</div>
```

### Divided rows in a framed list

The frame and the lines between rows stay with the list ([`cards`](cards.md), Bordered list); each row becomes `ListRow`.

| Site | `ListRow` | Drop |
| --- | --- | --- |
| Sub-task (`plugins/tasks/views/detail/sections.tsx:106`) | `ListRow` with `StatusIcon`, the key, the title `min-w-0 flex-1 truncate` and the status word; `onClick={() => onOpen(subtask.key)}` | `h-9`, `px-3`, `gap-2.5`, `hover:bg-state-hover`, `LIST_HOVER_TRANSITION`, `INSET_FOCUS_RING_CLASS`. Keep `border-b border-border-hairline last:border-b-0` as the divider, or move it to the frame as `divide-y divide-border-hairline`. |
| Pull request (`workspace-github/app.tsx:1272`, `PullPicker`) | `ListRow` with `StateGlyph`, the title `min-w-0 flex-1 truncate` and `#number` trailing | `grid min-h-8 grid-cols-[…]`, `gap-x-2 px-2.5`, `text-left text-sm`, `hover:bg-state-hover` |
| Related pull request (`components/inspector.tsx:1367`) | The same; it gains the row's hover fill and padding | `grid min-h-6 grid-cols-[…]`, `text-xs`, `hover:text-foreground`. The `Verdict` box around it is [notices](notices.md)'. |

### Plugin CSS rows that open a detail

| Site | `ListRow` | Delete from the stylesheet |
| --- | --- | --- |
| `.wt-open` (`worktrees/app.tsx:1679`, `:1830`) | `ListRow selected={selection?.target === w.path}` (or `b.name`), `className="items-start"`; keep `title`, `disabled` and the `open(…, event.currentTarget)` click. The checkbox, purge button and `ResourceContextMenu` stay outside it. | `.wt-open`, `.wt-with-diff .wt-open`, the `.wt-row:hover` and `.wt-selected` fill, once both rows move. Check the two-column identity and condition layout fits one row first. |
| `.wt-side-item` (`worktrees/sidebar-details.tsx:131`) | `ListRow` with the glyph as a direct child; keep the `ref` map (focus returns to the row) and the `aria-label` | `.wt-side-item`, `:hover`, `:focus-visible`; keep `.wt-side-item-info` while it styles the text |
| `.cnv-island-members` buttons (`canvas/components/editor.tsx:366`) | `ListRow` with the title `span` (`min-w-0 flex-1 truncate`) and the `span`/`lead` `small` as trailing meta in `text-xs text-muted-foreground` | `.cnv-island-members :where(button)`, `:where(button:hover)`, `:where(button > span)`, `:where(small)` (`editor.css:695` to `:727`) |
| `.cnv-project-row` (`canvas/components/project.tsx:2331`, `:2569`, `:3353`) | `ListRow` with the `GridView` icon or `ChatLabel`; the module count as trailing meta; keep `disabled={adopting}`. The "Open this chat" `title` goes. | Nothing yet: the Contents tree rows (Leave alone) still use `.cnv-project-row` |
| `.cnv-source-item` (`canvas/components/sources.tsx:395`) | `ListRow selected={panel.selectedId === entry.source.definition.id} className="items-start"` (replaces `aria-pressed`); the title and the provider and status line stack in a `min-w-0 flex-1` span, the second in `text-xs text-muted-foreground`. Keep `key`, `aria-label` and `onClick`. The line under each row goes; the selected fill marks the chosen source instead of the `--primary` title. | `button.cnv-source-item`, its `span` and `[aria-pressed="true"] strong` rules (`editor.css:438` to `:459`), then `.cnv-source-item` from the selectors at `:171` and `:192` and the rules at `:225` to `:237`. In `.cnv-sources :where(button:not(.cnv-source-item))` and its `:hover` (`:412`, `:429`), swap `.cnv-source-item` for `[data-slot="list-row"]`, or those rules give the row a border, card fill and 6 × 9 px padding until [Buttons](buttons.md) deletes them. |
| `.self-improvement-note` (`self-improvement/app.tsx:619`) | `ListRow selected={active} className="items-start"`; keep `aria-expanded` and `disabled={busy}`; the Trash `Button` stays a sibling | `.self-improvement-note`, `:hover` (`app.css:50` to `:62`) |
| `.stm-problem-row` (`DraftOverview.tsx:90`) | `ListRow className="items-start"` for wrapped messages; keep `disabled={target === null}` | `.stm-problem-row`, `:hover`, `:disabled`, `:focus-visible` |
| `.stm-next-row` (`StateInspector.tsx:237`) | `ListRow` with `aria-label` and the `onSelectTransition` click; keep `.stm-next-row--alt` only for the pill and arrow colours (`inspector.css:677`) | `.stm-next-row`, `:hover`, `:active`, `:focus-visible`, `.stm-next-item .stm-next-row`; keep the `.stm-next-item` wrapper and `.stm-row-actions` beside the row |
| `.stm-brief-history-btn` (`RunOverviewScreen.tsx:700`) | `ListRow selected={isCurrent}`, the label `min-w-0 flex-1 truncate`, the meta trailing. Drop `disabled={isCurrent}`: `ListRow` draws `disabled` at 50 % opacity, so the current cycle would look unavailable; `selected` marks it, and clicking it opens the cycle already shown. | `.stm-brief-history-btn`, `:not(:disabled):hover`, `.stm-brief-history-row--current .stm-brief-history-btn` (`overview.css:568` to `:593`) |

### Steps for a plugin CSS row

1. Replace the bare `button` with `ListRow`, mapping `aria-pressed` or `aria-current` as above.
2. Delete the row rules from the stylesheet: the base rule, `:hover`, and the `[aria-current]`, `[aria-pressed="true"]` or `[data-selected="true"]` rule. Keep rules for the children (`.sentry-project-icon`, `.sd-item small`) only while they still style something; prefer Tailwind on the child. Keep a class that a test finds rows by, such as `.sentry-nav-name` (see [Check your work](#check-your-work)).
3. Look for element rules that still reach the row. Plugin CSS is not in a cascade layer, so it beats `ListRow`'s Tailwind utilities whatever the specificity ([Buttons](buttons.md), step 4 of the recipe). Sentry's `:where(.sentry-panel) button:where(:not(.sentry-model *))` ([`style.css:88`](../../../standalone-plugins/sentry/src/ui/style.css), `:hover` at `:101`, `:disabled` at `:104`) gives every button in the panel 7 × 11 px padding, a 34 px minimum, a border, a 7 px radius and the `--sentry-soft` fill. Leave the row out of it with `ListRow`'s `data-slot` (`list-row.tsx:36`): `:where(.sentry-panel) button:where(:not(.sentry-model *, [data-slot="list-row"]))`, and the same on the `:hover` and `:disabled` rules.
4. For `.sd-tree-item`, keep `.sd-branch-row` as the wrapper for the disclosure button and drop its fill and the `::before` bar; the `ListRow` inside draws the selection. Keep `data-sd-row` and the plugin's `keyboardRows` handler: `ListRow` has no arrow keys of its own.
5. For `.sd-item`, which holds a bold title and a description, use `className="items-start"` and put the two lines in a `min-w-0 flex-1` span (`text-xs text-muted-foreground` for the second).

Before, [`plugins/storage-retention/src/worktrees/app.tsx:2013`](../../../plugins/storage-retention/src/worktrees/app.tsx):

```tsx
<nav className="wt-files" aria-label="Changed files">
  {files?.map((path) => (
    <button key={path} aria-pressed={path === file} onClick={() => setFile(path)}>
      {path}
    </button>
  ))}
</nav>
```

After:

```tsx
import { ListRow } from "@/components/ui/list-row";

<nav className="wt-files" aria-label="Changed files">
  {files?.map((path) => (
    <ListRow key={path} selected={path === file} onClick={() => setFile(path)}>
      <span className="min-w-0 flex-1 break-all">{path}</span>
    </ListRow>
  ))}
</nav>
```

Then delete `.wt-files button` and `.wt-files button[aria-pressed="true"]` from `style.css` (the `.wt-base-list` half of that selector goes with the [`selects`](selects.md) family).

### When `ListRow` lacks something

| Need | What to do |
| --- | --- |
| A muted rest colour (Team Chat, `plugins/tasks/shell/sidebar.tsx:62`) | None. Rest rows are `text-foreground`: drop `text-muted-foreground hover:text-foreground` from the row, as [List row](../components/list-row.md#hand-written-versions-to-replace) says for the Tasks sidebar. |
| A 44 px row on touch (`pointer-coarse:min-h-11` in Automations) | `ListRow` stops at 40 px. Add a size to `list-row` first if 44 px is wanted; do not keep the override. |
| Hover actions inside the row | Keep them as siblings of `ListRow` in a `group/row` wrapper, as the Tasks sidebar does. |
| Arrow keys between rows | Keep the list's own handler (Skill Discovery `keyboardRows`). |

## Leave alone

| Site | Why |
| --- | --- |
| `apps/app/src/components/sidebar/SectionSidebar.tsx:88`, `apps/app/src/components/plugin/PluginSidebarEntry.tsx:116` | The app's own sidebar. They use `PROJECT_LIST_ACTION_BUTTON_CLASS` from `sidebar-row-classes`; their `bg-sidebar-accent` fill is the sidebar's (see [Open questions](#open-questions)). |
| Thread rows in `standalone-plugins/chat-topics` (`.ct-row`, `.ctf-row`: `app.tsx:433`, `components/feed.tsx:746`, `:860`, `components/project-items.tsx:353`), `standalone-plugins/chat-groups` (`.cg-row`, `app.tsx:428`), `standalone-plugins/branch-tree` (`.bt-row`, the link at `app.tsx:335` and the `.bt-disclosure` at `:299`) | Sidebar thread and project-item rows with disclosure, drag (split-pane props, or reorder on Chat Topics' project items), prefetch, shortcut targets, rename, hover actions and `omnyo-sidebar-*` or `.ct-row` classes; they belong to `sidebar-row-classes`. Branch Tree's 18 × 28 px disclosure shares its slot with `.bt-junction`, which draws the branch lines from the depth indent. Rule `sidebar-thread-rows`. |
| `plugins/prompt-library/app.tsx:784`, `apps/app/src/components/secondary-panel/NewTabFileSearch.tsx:328`, `:367`, `apps/app/src/components/commands/CommandPaletteBody.tsx:491`, `apps/app/src/components/promptbox/mentions/MentionMenu.tsx:971`, `standalone-plugins/workspace-github/components/workbench.tsx:516` | Listbox or menu options: the fill follows the highlighted item, not the open one. [`menus-and-popovers`](menus-and-popovers.md). |
| `apps/app/src/components/thread/ThreadContinueControl.tsx:543` | A model menu in a popover. [`menus-and-popovers`](menus-and-popovers.md). |
| `plugins/docs/app.tsx:2177` (row) and `:2133` (the "Move to top level" drop target shown while dragging), `plugins/monaco-editor/components/FileTreePanel.tsx:367`, `apps/app/src/components/secondary-panel/info/info-list.tsx:266` (the button of the `li` at `:279`), Canvas's Contents tree (`project-outline.tsx:20`, `role="tree"`; `project.tsx:3149`, `:3202`, `role="treeitem"`; `project-board-row.tsx:31`, `ProjectBoardRow`, used at `project.tsx:3028`, `:3102` and `project-switcher.tsx:107`) | Tree rows: depth indent from `style`, folders, drop targets, indent guides or roving focus over `[role="treeitem"]`. `ListRow` has fixed side padding and no tree semantics. Rule `tree-rows`. |
| `apps/app/src/components/dialogs/RemotePathBrowser.tsx:440` | A virtualised file browser with its own list keys (`handleListKey`) and two buttons per row. |
| `plugins/tasks/views/work/list.tsx:119`, `plugins/tasks/views/work/slip.tsx:398` (`role="button"` divs), `standalone-plugins/workspace-github/components/workbench.tsx:964` (`WorkRow` in `.wgh-row`) | Work items with roving `tabIndex`, drag, key commands, double-click open and row actions; 36 px rows with `bg-surface-selected`. Not a choice beside a panel. Rule `work-items`. |
| `standalone-plugins/workspace-github/components/workbench.tsx:338` (`RailRepositories`) | Repository filter rows: `aria-pressed={active}` with `onToggle`, and several can be on at once. `aria-pressed` is right here; `ListRow` draws a fill only for `aria-current`, so the row would lose its selected look. Decide a pressed state for `ListRow` (Open questions) before moving it. |
| `plugins/storage-retention/app.tsx:2103` | An expanding machine row (`aria-expanded`, `aria-controls="storage-machine-details"`) with actions beside it; a [Status row](../components/status-row.md) case. `ListRow` only picks content, and `StatusRow` cannot expand. |
| `plugins/account-pool/AccountListRow.tsx:176` | The pool account's name button stretches over the whole row (`after:absolute after:inset-0`) so the row opens details, while the state dot, quota meters, reorder handle and actions menu in the same row stay clickable. `ListRow` is one button and cannot hold the row's own controls: a [Status row](../components/status-row.md) case. |
| `standalone-plugins/canvas/components/editor.tsx:543` (`.cnv-history-item`) | A history entry that opens its before and after details inline (`aria-expanded`) in a divided list (`.cnv-history-item`, `editor.css:170`), and a second click folds them again. `ListRow` has no disclosure: a [Status row](../components/status-row.md) case. |
| `standalone-plugins/canvas/components/share.tsx:285` | Teammate suggestions under the "Add people by name" field: type, pick one, and the list empties. One choice from a list that then closes is a Command list ([List row](../components/list-row.md#use-something-else-when)), so it is [`menus-and-popovers`](menus-and-popovers.md)' (Hand-built listbox → `Command`), not a row here. |
| `apps/app/src/components/promptbox/MicrophonePreferences.tsx:132` | A setting chosen from a list with a check mark, not a row that opens content. See [Open questions](#open-questions). |
| `apps/app/src/components/thread/toc/ThreadTableOfContents.tsx:800` | The table of contents marks the reading position with `aria-current="location"` and a hover fill; `ListRow` draws no fill for `location`. |
| `apps/app/src/components/thread/terminal/TerminalMobileControls.tsx:52`, `plugins/theme-preview/theme-picker.tsx:134` | A sticky modifier key and a light/dark pair, not rows. The second is in [`segmented-controls`](segmented-controls.md). |
| `plugins/theme-preview/mock-frame.tsx` | Draws a picture of the app sidebar. |
| `apps/app/src/components/ui/sidebar.tsx:2968` | The sidebar primitive's own row recipe. |
| `plugins/tasks/views/list/row.tsx:232` (`@md:h-[34px]`), `plugins/tasks/views/list/index.tsx:80`, `apps/app/src/components/promptbox/banner/LazyQueuedMessagesList.tsx:108` | [`control-heights`](control-heights.md) sends off-scale row heights here, but these are a task table row with columns and two loading skeletons, not picker rows. The row's open target (`row.tsx:239`, `absolute inset-0` under the status and priority menus, sub-task toggle and chips) stays with it: `ListRow` cannot sit under sibling controls. |
| `apps/app/src/components/settings/SettingsRootList.tsx:102` | The phone Settings root list drawn like iOS Settings: 44 px rows (`min-h-11`), read-scaled 15 px text, hairlines inset 57 px past a 29 px icon tile, a chevron, in a `rounded-xl bg-card` group. This button ("This iPhone", iOS shell only) shares `ROW_CLASS` with the router `Link` rows beside it. `ListRow` is a rounded 28/36/40 px row with no separators and no 44 px size. |
| `apps/app/src/views/home-orientation/HomeOrientation.tsx:153` (`HomeNeedsRowButton`), `:399`, `:449` ("see all in Inbox") | Full-bleed divided rows (`divide-y`, `px-4 py-2.5`) on the raised home status panel; they open a chat and drag into a split (`useThreadRowSplitDrag`). Not a choice beside a panel, and a rounded `ListRow` would break the divided panel. Their hover mix is [`surface-fills`](surface-fills.md)' (`HOME_STATUS_HOVER_CLASS`, `:56`). |
| `standalone-plugins/stats/components/stats-fabric.tsx:82` (`.stats-facet-node`) | A filter drawn as a node of the Execution fabric chart: six fixed 27 px slots in a 245 px `.stats-facet`, a share rail whose width is the data, and a live count. `ListRow`'s 28/36/40 px heights and side padding would break the chart. |

## Check your work

- Tests, through the build queue:
  - `node scripts/build-queue.mjs --label list-rows -- pnpm --filter omnyo-plugin-tasks exec vitest run views/work/sidebar.test.tsx`
  - `node scripts/build-queue.mjs --label list-rows -- pnpm --filter omnyo-plugin-team-chat exec vitest run test/app.test.tsx test/redesign-ui.test.tsx`
  - `node scripts/build-queue.mjs --label list-rows -- pnpm --filter omnyo-plugin-canvas exec vitest run tests/canvas-sidebar.test.tsx`
  - `node scripts/build-queue.mjs --label list-rows -- pnpm --filter omnyo-plugin-workspace-github exec vitest run tests/app.test.tsx`
  - Sentry's UI project, which its `test` script skips (it pins `--project contract`): `node scripts/build-queue.mjs --label list-rows -- pnpm --filter omnyo-plugin-sentry test:ui`.
  - Sentry's browser journey finds a project by `.sentry-nav-name` ([`tests/ui-browser-journey.mjs:296`](../../../standalone-plugins/sentry/tests/ui-browser-journey.mjs)). Keep that class on the name span, or change the locator in the same commit, then run `node scripts/build-queue.mjs --label list-rows -- pnpm --filter omnyo-plugin-sentry test:browser` (`package.json:27`).

  Tests that query `aria-pressed` on a row must now query `aria-current`.
- Catalog: Components → List row (`components--list-row--overview`). Compare a migrated row with the specimen at the same pointer.
- Light and dark: the selected fill is `--state-active` (ink 11.8 % light, 22.5 % dark), the same as pressed. Rows that used `bg-muted` or a plugin `--sd-selected` get lighter or darker; check the name stays readable on the fill.
- Coarse pointer: rows grow to 36 px (tablet) and 40 px with 15 px text (phone). Automations rows shrink from 44 px; see Open questions.
- Forced colours: the `@media (forced-colors: active)` block in `theme.css` has no rule for `aria-current` or `aria-pressed`, so neither the hand-written rows nor `ListRow` show the selected row there today (list-row page). The `[class*="aria-[current=page]:bg-"][aria-current="page"]` selector in `theme.css` is the on-fill text rule, not a forced-colours rule; `ListRow` carries the same class, so a row with `aria-current="page"` keeps it. Check with macOS Increase Contrast or Chrome's forced-colours emulation and record what you see in the pull request.
- Keyboard: Tab reaches every row; Return and Space open; the focus ring is inside the row, so an `overflow-hidden` card does not clip it.

## Inventory

```inventory
{ "rules": [
    {"id": "outline-structure", "tag": "div|details|ul|li", "pattern": "role=\"tree(?:item)?\"", "paths": ["standalone-plugins/canvas/components/project-switcher.tsx", "standalone-plugins/canvas/components/project.tsx", "standalone-plugins/chat-topics/components/project-items.tsx", "standalone-plugins/state-machines/src/ui/outline/Outline.tsx"], "leave": true, "note": "Preserve the outline hierarchy, expanded state, roving focus and arrow keys. The action inside each branch has its own inventory."},
  {"id": "rounded-10-row", "pattern": "rounded-\\[10px\\] px-2(?:\\.5)?\\b", "unless": "items-center gap-1\\.5 rounded-\\[10px\\] px-2 py-1 text-left text-xs text-muted-foreground", "paths": ["apps/app/src", "plugins", "standalone-plugins"], "fileTypes": ["tsx", "ts"], "note": "Hand-copied 10 px rows (Team Chat, Automations). The Team Chat “Other channels” row is listed by hand (ChatSidebar.tsx:1049); its class line stays in radii's count."},
  {"id": "current-page-fill", "pattern": "aria-\\[current=(?:page|true)\\]:bg-", "unless": "rounded-\\[10px\\]", "paths": ["apps/app/src", "packages", "plugins", "standalone-plugins"], "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"], "fileTypes": ["tsx", "ts"], "note": "A row class whose selected fill follows aria-current. One line can serve several rows (Tasks rowClass)."},
  {"id": "automations-action-rows", "pattern": "\\bmin-h-7\\b[^\"'`]*\\brounded-md px-2\\b", "paths": ["plugins/automations"], "fileTypes": ["tsx"], "note": "Action rows in the Automations bots sidebar."},
  {"id": "skill-discovery-rows", "pattern": "className=\"sd-(?:item|tree-item)\"", "paths": ["standalone-plugins/skill-discovery"], "fileTypes": ["tsx"], "note": "Rows drawn by .sd-item and .sd-tree-item in app.css; delete those rules too."},
  {"id": "tasks-work-rows", "tag": "button", "pattern": "className=\\{(?:cn\\(\\s*)?rowClass\\b", "paths": ["plugins/tasks/views/work/sidebar.tsx"], "note": "Milestone, view, project and Manage rows of the Tasks work sidebar on rowClass (its class line is current-page-fill). ListRow with aria-current=\"page\"; keep pl-7, pl-1 and rowWithActionClass on the rows with hover actions."},
  {"id": "new-tab-rows", "tag": "button", "pattern": "LAUNCHER_ROW_BASE_CLASS|data-panel-new-tab-item=", "unless": "role=\"option\"|aria-expanded=", "paths": ["apps/app/src/components/secondary-panel"], "note": "History, action and content-match rows on the new-tab screen. ListRow; keep data-panel-new-tab-item, id and the command target. NewTabFileSearch's role=\"option\" rows are menus-and-popovers' and its Show more toggle is buttons'."},
  {"id": "plugin-css-rows", "tag": "button", "pattern": "className=\\{?[\"`](?:wt-open|wt-side-item|cnv-project-row|cnv-source-item|self-improvement-note|stm-problem-row|stm-next-row|stm-brief-history-btn)(?=[\"`$ ])", "unless": "role=\"treeitem\"", "paths": ["plugins/storage-retention/src/worktrees", "standalone-plugins/canvas/components", "standalone-plugins/self-improvement", "standalone-plugins/state-machines/src/ui"], "note": "Rows drawn by a plugin class that open a detail (.wt-open, .wt-side-item, .cnv-project-row, .cnv-source-item, .self-improvement-note, .stm-problem-row, .stm-next-row, .stm-brief-history-btn). ListRow, selected where the row marks the open item (the Canvas source list's aria-pressed becomes selected); delete the class rules with the last user. The Contents tree's role=\"treeitem\" rows are tree-rows."},
  {"id": "pull-request-rows", "tag": "button", "pattern": "grid-cols-\\[1rem_minmax\\(0,1fr\\)_auto\\]", "paths": ["standalone-plugins/workspace-github"], "note": "Pull request rows (glyph, title, #number) in PullPicker and the inspector's related pull requests. ListRow with StateGlyph, the title min-w-0 flex-1 truncate and #number trailing."},
  {"id": "sidebar-thread-rows", "leave": true, "tag": "a|button", "pattern": "className=\"(?:bt-chat-link|bt-disclosure|cg-row-link|ct-row-link|ctf-kid|ctf-row-link)\"", "paths": ["standalone-plugins/branch-tree", "standalone-plugins/chat-groups", "standalone-plugins/chat-topics"], "note": "Leave: the links (and Branch Tree's disclosure) of sidebar thread rows in Chat Topics, Chat Groups and Branch Tree, and of Chat Topics' project items. They carry drag (split-pane props, or reorder on project items), disclosure, prefetch, shortcut targets or rename, sit in omnyo-sidebar-* or .ct-row rows, and belong to sidebar-row-classes, not ListRow."},
  {"id": "tree-rows", "leave": true, "tag": "button|div", "pattern": "role=\"tree\" aria-label|^<button role=\"treeitem\"|^<button \\{\\.\\.\\.props\\} type=\"button\" onPointerDown=\\{onPointerDown\\}|style=\\{\\{ paddingLeft: (?:`\\$\\{8 \\+ depth \\* 15\\}px`|8 \\+ level \\* INDENT_PER_LEVEL_PX) \\}\\}|onDrop=\\{\\(event\\) => moveIntoFolder\\(event, \"\"\\)\\}|className=\\{INFO_LIST_PRIMARY_CLASS\\}", "paths": ["plugins/docs/app.tsx", "plugins/monaco-editor/components/FileTreePanel.tsx", "apps/app/src/components/secondary-panel/info/info-list.tsx", "standalone-plugins/canvas/components/project.tsx", "standalone-plugins/canvas/components/project-outline.tsx", "standalone-plugins/canvas/components/project-board-row.tsx"], "note": "Leave: tree rows and their tree: depth indent from style, folders, drop targets, indent guides or roving focus over role=\"treeitem\" (Docs notes tree, Monaco file tree, the Info panel list, Canvas's Contents tree and ProjectBoardRow). ListRow has fixed side padding and no tree semantics."},
  {"id": "work-items", "leave": true, "tag": "*", "pattern": "tabIndex=\\{tabbable \\? 0 : -1\\}", "paths": ["plugins/tasks/views/work", "standalone-plugins/workspace-github/components"], "note": "Leave: work items with roving tabIndex, drag, key commands, double-click open and row actions (Tasks work list and slip, Workspace GitHub WorkRow). Not a choice beside a panel."}
],
  "sites": [
    {"file": "standalone-plugins/workspace-github/components/review-browser.tsx", "symbol": "Review file selection", "lines": [400], "note": "Use a selected ListRow for the current file. Keep the path and current-file indication."},
    {"file": "standalone-plugins/workspace-github/components/workbench.tsx", "symbol": "RailButton", "note": "Line 107: aria-pressed rail row with a selected ternary. ListRow selected; count with SECTION_COUNT_CLASS.", "lines": [107]},
    {"file": "standalone-plugins/canvas/components/canvas-sidebar.tsx", "symbol": "CanvasSidebarView", "note": "Line 208: two-line project row with a selected ternary. ListRow with aria-current=\"page\" and className=\"items-start\".", "lines": [208]},
    {"file": "standalone-plugins/sentry/src/ui/view.tsx", "symbol": ".sentry-project-nav", "note": "Line 473 and 488: bare aria-pressed buttons styled in style.css:232–249. ListRow selected; keep .sentry-nav-name on the name span; delete the CSS.", "lines": [473, 488]},
    {"file": "plugins/storage-retention/src/worktrees/app.tsx", "symbol": ".wt-files", "note": "Line 2015: changed-file buttons styled in style.css:588–603. ListRow selected; delete the .wt-files rules.", "lines": [2015]},
    {"file": "apps/app/src/components/commands/AppCommandShortcutOverlay.tsx", "symbol": "keyboard-shortcut sheet row", "note": "Line 789: a row per command, filled while its shortcut is edited. ListRow selected={editingCommand === row.command}; keep data-app-shortcut-row, the getBoundingClientRect click and Keycaps.", "lines": [789]},
    {"file": "apps/app/src/components/thread/WorkspaceChangesList.tsx", "symbol": "changed-file row", "note": "Line 72: a changed file that opens it, inside ContextMenuTrigger asChild. ListRow with WORKSPACE_CHANGE_ROW_CLASS as layout; drop rounded px-1, the hover and ring.", "lines": [72]},
    {"file": "apps/app/src/components/thread/timeline/TurnGitPill.tsx", "symbol": "commit row (COMMIT_ROW_BUTTON_CLASS)", "note": "Line 163: a commit row that copies its SHA. ListRow className=\"flex-1\"; its title becomes a Tooltip.", "lines": [164]},
    {"file": "plugins/git/FileRow.tsx", "symbol": "FileRow", "note": "Line 24: a changed file that opens its diff, inside ContextMenuTrigger asChild. ListRow; drop rounded-md px-2 py-1 text-xs and the hover and focus fills.", "lines": [24]},
    {"file": "plugins/tasks/views/detail/sections.tsx", "symbol": "sub-task row", "note": "Line 106: a divided sub-task row in a framed list that opens the sub-task. ListRow; drop h-9, px-3, the hover fill and INSET_FOCUS_RING_CLASS.", "lines": [106]},
    {"file": "plugins/team-chat/app/ChannelPaneButton.tsx", "symbol": "ChannelPaneButton", "note": "Line 35: the element of every Team Chat channel, DM and Threads row. Render ListRow in place of the button (props spread through); callers pass aria-current=\"page\" and drop their rounded-[10px] classes.", "lines": [35]},
    {"file": "plugins/team-chat/app/ChatSidebar.tsx", "symbol": "Other channels row", "note": "Line 1049: an action row in the Channels list that shows more channels. ListRow with aria-expanded and the turning chevron.", "lines": [1049]},
    {"file": "plugins/team-chat/app/ChatSidebar.tsx", "symbol": "Start a direct message teammate row", "note": "Line 1508: the button that opens a DM, inside a bordered hover row with a Group checkbox beside it. ListRow; keep the checkbox label as a sibling in a group/row wrapper; drop the per-row border.", "lines": [1508]},
    {"file": "standalone-plugins/canvas/components/editor.tsx", "symbol": ".cnv-island-members", "note": "Line 366: island member rows that pick the node the inspector shows. ListRow with the span/lead small as trailing meta; delete .cnv-island-members :where(button…) (editor.css:695–727).", "lines": [366]},
    {"file": "standalone-plugins/workspace-github/components/workbench.tsx", "symbol": "RailViews Save this view", "note": "Line 265: plain action row at the foot of the views list. ListRow with the Plus icon.", "lines": [265]},
    {"file": "standalone-plugins/self-improvement/app.tsx", "symbol": "Note row button", "note": "Line 718: aria-pressed note list row inside `.self-improvement-note`. ListRow selected={active}.", "lines": [758]},
    {"file": "standalone-plugins/workspace-github/app.tsx", "symbol": "Manage repositories", "note": "Line 1087: plain action row at the foot of the rail with a count. ListRow with FolderGit and the count in SECTION_COUNT_CLASS; keep mt-auto and border-t on a wrapper.", "lines": [1087]},
    {"file": "apps/app/src/components/dialogs/RemotePathBrowser.tsx", "symbol": "folder row", "leave": true, "note": "Leave: a virtualised file browser row (absolutely placed by the virtualiser) with its own list keys (handleListKey), double-click or Enter to open, and a second button beside it.", "lines": [440]},
    {"file": "apps/app/src/components/promptbox/MicrophonePreferences.tsx", "symbol": "device row", "leave": true, "note": "Leave: one device picked from a list with a check mark and aria-pressed, applied at once; neither ListRow nor RadioGroup yet (Open questions).", "lines": [158]},
    {"file": "apps/app/src/components/settings/SettingsRootList.tsx", "symbol": "ROW_CLASS (This iPhone)", "leave": true, "note": "Leave: an iOS-style grouped settings row (44 px, 15 px read-scaled text, inset hairlines, chevron) shared with the router Link rows beside it; ListRow has no 44 px size and no separators.", "lines": [102]},
    {"file": "apps/app/src/components/thread/toc/ThreadTableOfContents.tsx", "symbol": "table of contents row", "leave": true, "note": "Leave: marks the reading position with aria-current=\"location\" and a hover fill; ListRow draws no fill for location (Open questions).", "lines": [803]},
    {"file": "apps/app/src/views/home-orientation/HomeOrientation.tsx", "symbol": "home status panel rows", "leave": true, "note": "Leave: full-bleed divided rows on the raised home status panel (HOME_STATUS_ROW_CLASS, HOME_STATUS_MORE_CLASS) that open a chat or the Inbox and drag into a split; a rounded ListRow would break the divided panel.", "lines": [153, 399, 449]},
    {"file": "plugins/account-pool/AccountListRow.tsx", "symbol": "account name button", "leave": true, "note": "Leave: stretches over the row (after:absolute after:inset-0) while the reorder handle and actions menu stay clickable; a Status row case.", "lines": [176]},
    {"file": "plugins/storage-retention/app.tsx", "symbol": "machine row", "leave": true, "note": "Leave: an expanding machine row (aria-expanded, aria-controls) with actions beside it; a Status row case.", "lines": [2104]},
    {"file": "plugins/tasks/views/list/row.tsx", "symbol": "task row open target", "leave": true, "note": "Leave: the stretched open target (absolute inset-0) under a task table row with columns, menus and chips; ListRow cannot sit under sibling controls.", "lines": [239]},
    {"file": "standalone-plugins/canvas/components/editor.tsx", "symbol": ".cnv-history-item", "leave": true, "note": "Leave: an aria-expanded history entry that opens its details inline in a divided list; ListRow has no disclosure.", "lines": [543]},
    {"file": "standalone-plugins/stats/components/stats-fabric.tsx", "symbol": ".stats-facet-node", "leave": true, "note": "Leave: a filter drawn as a node of the Execution fabric chart, in fixed 27 px slots of a 245 px facet with a data-width share rail; ListRow's heights and padding would break the chart.", "lines": [82]},
    {"file": "standalone-plugins/workspace-github/components/workbench.tsx", "symbol": "RailRepositories", "leave": true, "note": "Leave: repository filter rows, aria-pressed with onToggle, several on at once; ListRow draws no pressed fill (Open questions).", "lines": [339]},
    {"file": "apps/app/src/views/RootComposeStartingChats.tsx", "symbol": "Open chat", "lines": [71], "note": "Use the shared list rows pattern."},
    {"file": "plugins/chat-importer/src/ui/ExternalChats.tsx", "symbol": "CLI overview and chat", "lines": [216, 319], "note": "Use the shared list rows pattern."},
    {"file": "standalone-plugins/chat-topics/components/decision-inbox.tsx", "symbol": "Queued decision", "lines": [247], "note": "Use the shared list rows pattern."},
    {"file": "standalone-plugins/chat-topics/components/inbox-sidebar.tsx", "symbol": "Open inbox chat", "lines": [175], "note": "Use the shared list rows pattern."}
  ] }
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**41 matching lines in 19 files** (plugins 21 · app 5 · standalone plugins 15), plus 21 listed by hand.

### `rounded-10-row` — 10 lines in 2 files

Hand-copied 10 px rows (Team Chat, Automations). The Team Chat “Other channels” row is listed by hand (ChatSidebar.tsx:1049); its class line stays in radii's count.

| File | Lines |
| --- | --- |
| [plugins/automations/bots-sidebar.tsx](../../../plugins/automations/bots-sidebar.tsx) | 193, 341 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 859, 884, 953, 1086, 1188, 1260, 1285, 1570 |

### `current-page-fill` — 3 lines in 3 files

A row class whose selected fill follows aria-current. One line can serve several rows (Tasks rowClass).

| File | Lines |
| --- | --- |
| [apps/app/src/components/pickers/ProjectSelector.tsx](../../../apps/app/src/components/pickers/ProjectSelector.tsx) | 53 |
| [apps/app/src/components/sidebar/SectionSidebar.tsx](../../../apps/app/src/components/sidebar/SectionSidebar.tsx) | 42 |
| [plugins/tasks/views/work/sidebar.tsx](../../../plugins/tasks/views/work/sidebar.tsx) | 70 |

### `automations-action-rows` — 3 lines in 1 files

Action rows in the Automations bots sidebar.

| File | Lines |
| --- | --- |
| [plugins/automations/bots-sidebar.tsx](../../../plugins/automations/bots-sidebar.tsx) | 213, 224, 242 |

### `skill-discovery-rows` — 6 lines in 2 files

Rows drawn by .sd-item and .sd-tree-item in app.css; delete those rules too.

| File | Lines |
| --- | --- |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 1564, 1615, 1729, 1828, 1845 |
| [standalone-plugins/skill-discovery/prompt-browser.tsx](../../../standalone-plugins/skill-discovery/prompt-browser.tsx) | 262 |

### `tasks-work-rows` — 4 elements in 1 files

Milestone, view, project and Manage rows of the Tasks work sidebar on rowClass (its class line is current-page-fill). ListRow with aria-current="page"; keep pl-7, pl-1 and rowWithActionClass on the rows with hover actions.

| File | Lines |
| --- | --- |
| [plugins/tasks/views/work/sidebar.tsx](../../../plugins/tasks/views/work/sidebar.tsx) | 193, 431, 577, 671 |

### `new-tab-rows` — 3 elements in 3 files

History, action and content-match rows on the new-tab screen. ListRow; keep data-panel-new-tab-item, id and the command target. NewTabFileSearch's role="option" rows are menus-and-popovers' and its Show more toggle is buttons'.

| File | Lines |
| --- | --- |
| [apps/app/src/components/secondary-panel/BrowserNewTabScreen.tsx](../../../apps/app/src/components/secondary-panel/BrowserNewTabScreen.tsx) | 47 |
| [apps/app/src/components/secondary-panel/NewTabActions.tsx](../../../apps/app/src/components/secondary-panel/NewTabActions.tsx) | 343 |
| [apps/app/src/components/secondary-panel/NewTabContentSearch.tsx](../../../apps/app/src/components/secondary-panel/NewTabContentSearch.tsx) | 510 |

### `plugin-css-rows` — 10 elements in 7 files

Rows drawn by a plugin class that open a detail (.wt-open, .wt-side-item, .cnv-project-row, .cnv-source-item, .self-improvement-note, .stm-problem-row, .stm-next-row, .stm-brief-history-btn). ListRow, selected where the row marks the open item (the Canvas source list's aria-pressed becomes selected); delete the class rules with the last user. The Contents tree's role="treeitem" rows are tree-rows.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | 1679, 1830 |
| [plugins/storage-retention/src/worktrees/sidebar-details.tsx](../../../plugins/storage-retention/src/worktrees/sidebar-details.tsx) | 131 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 2340, 2583, 3373 |
| [standalone-plugins/canvas/components/sources.tsx](../../../standalone-plugins/canvas/components/sources.tsx) | 395 |
| [standalone-plugins/state-machines/src/ui/inspector/DraftOverview.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/DraftOverview.tsx) | 90 |
| [standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx) | 237 |
| [standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx](../../../standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx) | 736 |

### `pull-request-rows` — 2 elements in 2 files

Pull request rows (glyph, title, #number) in PullPicker and the inspector's related pull requests. ListRow with StateGlyph, the title min-w-0 flex-1 truncate and #number trailing.

| File | Lines |
| --- | --- |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | 1498 |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | 1410 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/workspace-github/components/review-browser.tsx](../../../standalone-plugins/workspace-github/components/review-browser.tsx) | `Review file selection`, lines 400 | Use a selected ListRow for the current file. Keep the path and current-file indication. |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | `RailButton`, lines 107 | Line 107: aria-pressed rail row with a selected ternary. ListRow selected; count with SECTION_COUNT_CLASS. |
| [standalone-plugins/canvas/components/canvas-sidebar.tsx](../../../standalone-plugins/canvas/components/canvas-sidebar.tsx) | `CanvasSidebarView`, lines 208 | Line 208: two-line project row with a selected ternary. ListRow with aria-current="page" and className="items-start". |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | `.sentry-project-nav`, lines 473, 488 | Line 473 and 488: bare aria-pressed buttons styled in style.css:232–249. ListRow selected; keep .sentry-nav-name on the name span; delete the CSS. |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | `.wt-files`, lines 2015 | Line 2015: changed-file buttons styled in style.css:588–603. ListRow selected; delete the .wt-files rules. |
| [apps/app/src/components/commands/AppCommandShortcutOverlay.tsx](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) | `keyboard-shortcut sheet row`, lines 789 | Line 789: a row per command, filled while its shortcut is edited. ListRow selected={editingCommand === row.command}; keep data-app-shortcut-row, the getBoundingClientRect click and Keycaps. |
| [apps/app/src/components/thread/WorkspaceChangesList.tsx](../../../apps/app/src/components/thread/WorkspaceChangesList.tsx) | `changed-file row`, lines 72 | Line 72: a changed file that opens it, inside ContextMenuTrigger asChild. ListRow with WORKSPACE_CHANGE_ROW_CLASS as layout; drop rounded px-1, the hover and ring. |
| [apps/app/src/components/thread/timeline/TurnGitPill.tsx](../../../apps/app/src/components/thread/timeline/TurnGitPill.tsx) | `commit row (COMMIT_ROW_BUTTON_CLASS)`, lines 164 | Line 163: a commit row that copies its SHA. ListRow className="flex-1"; its title becomes a Tooltip. |
| [plugins/git/FileRow.tsx](../../../plugins/git/FileRow.tsx) | `FileRow`, lines 24 | Line 24: a changed file that opens its diff, inside ContextMenuTrigger asChild. ListRow; drop rounded-md px-2 py-1 text-xs and the hover and focus fills. |
| [plugins/tasks/views/detail/sections.tsx](../../../plugins/tasks/views/detail/sections.tsx) | `sub-task row`, lines 106 | Line 106: a divided sub-task row in a framed list that opens the sub-task. ListRow; drop h-9, px-3, the hover fill and INSET_FOCUS_RING_CLASS. |
| [plugins/team-chat/app/ChannelPaneButton.tsx](../../../plugins/team-chat/app/ChannelPaneButton.tsx) | `ChannelPaneButton`, lines 35 | Line 35: the element of every Team Chat channel, DM and Threads row. Render ListRow in place of the button (props spread through); callers pass aria-current="page" and drop their rounded-[10px] classes. |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | `Other channels row`, lines 1049 | Line 1049: an action row in the Channels list that shows more channels. ListRow with aria-expanded and the turning chevron. |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | `Start a direct message teammate row`, lines 1508 | Line 1508: the button that opens a DM, inside a bordered hover row with a Group checkbox beside it. ListRow; keep the checkbox label as a sibling in a group/row wrapper; drop the per-row border. |
| [standalone-plugins/canvas/components/editor.tsx](../../../standalone-plugins/canvas/components/editor.tsx) | `.cnv-island-members`, lines 366 | Line 366: island member rows that pick the node the inspector shows. ListRow with the span/lead small as trailing meta; delete .cnv-island-members :where(button…) (editor.css:695–727). |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | `RailViews Save this view`, lines 265 | Line 265: plain action row at the foot of the views list. ListRow with the Plus icon. |
| [standalone-plugins/self-improvement/app.tsx](../../../standalone-plugins/self-improvement/app.tsx) | `Note row button`, lines 758 | Line 718: aria-pressed note list row inside `.self-improvement-note`. ListRow selected={active}. |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | `Manage repositories`, lines 1087 | Line 1087: plain action row at the foot of the rail with a count. ListRow with FolderGit and the count in SECTION_COUNT_CLASS; keep mt-auto and border-t on a wrapper. |
| [apps/app/src/views/RootComposeStartingChats.tsx](../../../apps/app/src/views/RootComposeStartingChats.tsx) | `Open chat`, lines 71 | Use the shared list rows pattern. |
| [plugins/chat-importer/src/ui/ExternalChats.tsx](../../../plugins/chat-importer/src/ui/ExternalChats.tsx) | `CLI overview and chat`, lines 216, 319 | Use the shared list rows pattern. |
| [standalone-plugins/chat-topics/components/decision-inbox.tsx](../../../standalone-plugins/chat-topics/components/decision-inbox.tsx) | `Queued decision`, lines 247 | Use the shared list rows pattern. |
| [standalone-plugins/chat-topics/components/inbox-sidebar.tsx](../../../standalone-plugins/chat-topics/components/inbox-sidebar.tsx) | `Open inbox chat`, lines 175 | Use the shared list rows pattern. |

## Left alone on purpose

26 more sites match this family but stay as they are, for the reason in each rule, plus 11 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `outline-structure` — 8 elements in 4 files

Preserve the outline hierarchy, expanded state, roving focus and arrow keys. The action inside each branch has its own inventory.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/components/project-switcher.tsx](../../../standalone-plugins/canvas/components/project-switcher.tsx) | 77 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 3039, 3104 |
| [standalone-plugins/chat-topics/components/project-items.tsx](../../../standalone-plugins/chat-topics/components/project-items.tsx) | 474, 668 |
| [standalone-plugins/state-machines/src/ui/outline/Outline.tsx](../../../standalone-plugins/state-machines/src/ui/outline/Outline.tsx) | 154, 212, 303 |

### `sidebar-thread-rows` — 7 elements in 5 files

Leave: the links (and Branch Tree's disclosure) of sidebar thread rows in Chat Topics, Chat Groups and Branch Tree, and of Chat Topics' project items. They carry drag (split-pane props, or reorder on project items), disclosure, prefetch, shortcut targets or rename, sit in omnyo-sidebar-* or .ct-row rows, and belong to sidebar-row-classes, not ListRow.

| File | Lines |
| --- | --- |
| [standalone-plugins/branch-tree/app.tsx](../../../standalone-plugins/branch-tree/app.tsx) | 299, 335 |
| [standalone-plugins/chat-groups/app.tsx](../../../standalone-plugins/chat-groups/app.tsx) | 429 |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | 496 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 774, 987 |
| [standalone-plugins/chat-topics/components/project-items.tsx](../../../standalone-plugins/chat-topics/components/project-items.tsx) | 375 |

### `tree-rows` — 8 elements in 6 files

Leave: tree rows and their tree: depth indent from style, folders, drop targets, indent guides or roving focus over role="treeitem" (Docs notes tree, Monaco file tree, the Info panel list, Canvas's Contents tree and ProjectBoardRow). ListRow has fixed side padding and no tree semantics.

| File | Lines |
| --- | --- |
| [apps/app/src/components/secondary-panel/info/info-list.tsx](../../../apps/app/src/components/secondary-panel/info/info-list.tsx) | 266 |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 2177, 2223 |
| [plugins/monaco-editor/components/FileTreePanel.tsx](../../../plugins/monaco-editor/components/FileTreePanel.tsx) | 367 |
| [standalone-plugins/canvas/components/project-board-row.tsx](../../../standalone-plugins/canvas/components/project-board-row.tsx) | 31 |
| [standalone-plugins/canvas/components/project-outline.tsx](../../../standalone-plugins/canvas/components/project-outline.tsx) | 20 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 3167, 3220 |

### `work-items` — 3 elements in 3 files

Leave: work items with roving tabIndex, drag, key commands, double-click open and row actions (Tasks work list and slip, Workspace GitHub WorkRow). Not a choice beside a panel.

| File | Lines |
| --- | --- |
| [plugins/tasks/views/work/list.tsx](../../../plugins/tasks/views/work/list.tsx) | 119 |
| [plugins/tasks/views/work/slip.tsx](../../../plugins/tasks/views/work/slip.tsx) | 398 |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | 1034 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/dialogs/RemotePathBrowser.tsx](../../../apps/app/src/components/dialogs/RemotePathBrowser.tsx) | `folder row`, lines 440 | Leave: a virtualised file browser row (absolutely placed by the virtualiser) with its own list keys (handleListKey), double-click or Enter to open, and a second button beside it. |
| [apps/app/src/components/promptbox/MicrophonePreferences.tsx](../../../apps/app/src/components/promptbox/MicrophonePreferences.tsx) | `device row`, lines 158 | Leave: one device picked from a list with a check mark and aria-pressed, applied at once; neither ListRow nor RadioGroup yet (Open questions). |
| [apps/app/src/components/settings/SettingsRootList.tsx](../../../apps/app/src/components/settings/SettingsRootList.tsx) | `ROW_CLASS (This iPhone)`, lines 102 | Leave: an iOS-style grouped settings row (44 px, 15 px read-scaled text, inset hairlines, chevron) shared with the router Link rows beside it; ListRow has no 44 px size and no separators. |
| [apps/app/src/components/thread/toc/ThreadTableOfContents.tsx](../../../apps/app/src/components/thread/toc/ThreadTableOfContents.tsx) | `table of contents row`, lines 803 | Leave: marks the reading position with aria-current="location" and a hover fill; ListRow draws no fill for location (Open questions). |
| [apps/app/src/views/home-orientation/HomeOrientation.tsx](../../../apps/app/src/views/home-orientation/HomeOrientation.tsx) | `home status panel rows`, lines 153, 399, 449 | Leave: full-bleed divided rows on the raised home status panel (HOME_STATUS_ROW_CLASS, HOME_STATUS_MORE_CLASS) that open a chat or the Inbox and drag into a split; a rounded ListRow would break the divided panel. |
| [plugins/account-pool/AccountListRow.tsx](../../../plugins/account-pool/AccountListRow.tsx) | `account name button`, lines 176 | Leave: stretches over the row (after:absolute after:inset-0) while the reorder handle and actions menu stay clickable; a Status row case. |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | `machine row`, lines 2104 | Leave: an expanding machine row (aria-expanded, aria-controls) with actions beside it; a Status row case. |
| [plugins/tasks/views/list/row.tsx](../../../plugins/tasks/views/list/row.tsx) | `task row open target`, lines 239 | Leave: the stretched open target (absolute inset-0) under a task table row with columns, menus and chips; ListRow cannot sit under sibling controls. |
| [standalone-plugins/canvas/components/editor.tsx](../../../standalone-plugins/canvas/components/editor.tsx) | `.cnv-history-item`, lines 543 | Leave: an aria-expanded history entry that opens its details inline in a divided list; ListRow has no disclosure. |
| [standalone-plugins/stats/components/stats-fabric.tsx](../../../standalone-plugins/stats/components/stats-fabric.tsx) | `.stats-facet-node`, lines 82 | Leave: a filter drawn as a node of the Execution fabric chart, in fixed 27 px slots of a 245 px facet with a data-width share rail; ListRow's heights and padding would break the chart. |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | `RailRepositories`, lines 339 | Leave: repository filter rows, aria-pressed with onToggle, several on at once; ListRow draws no pressed fill (Open questions). |

<!-- inventory:end -->

## Open questions

- Automations rows are 44 px on touch (`bots-sidebar.tsx:195`, `:244`, `pointer-coarse:min-h-11`), while `ListRow` is 36 px on a tablet and 40 px on a phone, the row size [Touch](../foundations/touch.md#touch-targets) lists. **Until decided:** drop the override and take `ListRow`'s heights, as Props to map says.
- `SectionSidebar.tsx:88` and `PluginSidebarEntry.tsx:116` mark the open section with a hand fill (`bg-sidebar-accent text-sidebar-foreground`, the hover fill) instead of `SIDEBAR_ROW_SELECTED_STATE_CLASS`. **Until decided:** leave both, as Leave alone says.
- `MicrophonePreferences.tsx:132` picks one device from a list with a check mark and `aria-pressed`, and the choice applies at once, so [Radio group](../components/radio-group.md) (a choice that takes effect on save) does not fit; it could be a [Select](../components/select.md) or a `ListRow selected` list. **Until decided:** leave it, as Leave alone says.
- `ListRow` draws its fill only for `aria-current="true"` and `"page"` (`list-row.tsx:39`), so the table of contents, which marks the reading position with `aria-current="location"` (`ThreadTableOfContents.tsx:806`), would lose its fill. **Until decided:** leave it, as Leave alone says.
- The GitHub repository filter (`workbench.tsx:338`) toggles rows with `aria-pressed`, several on at once, and `ListRow` draws no fill for `aria-pressed`. **Until decided:** leave it, as Leave alone says.
