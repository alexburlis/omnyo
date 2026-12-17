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

### Tailwind row with `aria-[current=page]:bg-*`

The selected fill follows `aria-current` instead of a ternary. [`plugins/tasks/views/work/sidebar.tsx:68`](../../../plugins/tasks/views/work/sidebar.tsx) defines it once and uses it at `:195`, `:426`, `:573` and `:666`:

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

### Rail and project rows with a selected ternary

[`standalone-plugins/workspace-github/components/workbench.tsx:106`](../../../standalone-plugins/workspace-github/components/workbench.tsx) (`RailButton`, used three times by `RailViews` at `:179`, `:217` and `:233`), `aria-pressed` and a 28 px grid. The repository rows below it in `RailRepositories` (`:340`) look the same but are a filter that turns several on at once; see [Leave alone](#leave-alone).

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
| [`standalone-plugins/sentry/src/ui/view.tsx:471`](../../../standalone-plugins/sentry/src/ui/view.tsx) | `.sentry-project-nav button` ([`style.css:232`](../../../standalone-plugins/sentry/src/ui/style.css)): 8 px side padding, `--sentry-soft` hover | `aria-pressed`, a Sentry-purple 9 % fill and border |
| [`plugins/storage-retention/src/worktrees/app.tsx:2013`](../../../plugins/storage-retention/src/worktrees/app.tsx) | `.wt-files button` ([`style.css:588`](../../../plugins/storage-retention/src/worktrees/style.css)): 5 × 8 px padding, `text-xs`, `--radius-sm` | `aria-pressed`, `--accent` fill, 600 weight |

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

1. Replace the `button` or `a` with `ListRow` (`asChild` for an `a` or a router `Link`). When the row is a wrapper component that spreads its props onto its own `button`, keep the wrapper and put it inside `<ListRow asChild>`; drop only its row classes. Team Chat's `ChannelPaneButton` ([`ChannelPaneButton.tsx:16`](../../../plugins/team-chat/app/ChannelPaneButton.tsx)) adds pane drag and a `ResourceContextMenu`, and spreads the rest onto `<button {...props}>` (`:35`), so `ListRow`'s classes, `data-slot` and `aria-current` reach the button.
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

The rows with hover actions (`MilestoneRow`, the project rows at `:573`) keep their wrapper `div` with `group/row` and the absolutely placed action. Only the inner button becomes `ListRow`; `className="pl-7"` or `"pl-1"` for the indent and `rowWithActionClass` (`pointer-coarse:pr-8`) are placement and stay.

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

Team Chat rows open a channel route (`handleSelectChannel` calls `openRoute`, `ChatSidebar.tsx:409`), so they take `aria-current={active ? "page" : undefined}` on `ChannelPaneButton`, not `selected`. Put `font-semibold` for unread and `text-subtle-foreground` for a muted channel on the name span. The plain rest colour becomes `text-foreground`, ListRow's rest colour, so read rows are no longer dimmed; unread rows still stand out by weight. Colour belongs to the component (`DESIGN.md`, "Is it only missing a size, state or variant?"), and [List row](../components/list-row.md#hand-written-versions-to-replace) says rest rows are `text-foreground`. The disclosure row "Other channels" (`ChatSidebar.tsx:1052`) is a group header and belongs to [`section-headers`](section-headers.md).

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
| Thread rows in `standalone-plugins/chat-topics` (`.ct-row`, `.ctf-row`), `standalone-plugins/chat-groups` (`.cg-row`), `standalone-plugins/branch-tree` (`.bt-row`) | Sidebar thread rows with disclosure, drag, hover actions and `omnyo-sidebar-*` classes; they belong to `sidebar-row-classes`. |
| `plugins/prompt-library/app.tsx:784`, `apps/app/src/components/secondary-panel/NewTabFileSearch.tsx:328`, `:367`, `apps/app/src/components/commands/CommandPaletteBody.tsx:491`, `apps/app/src/components/promptbox/mentions/MentionMenu.tsx:971`, `standalone-plugins/workspace-github/components/workbench.tsx:516` | Listbox or menu options: the fill follows the highlighted item, not the open one. [`menus-and-popovers`](menus-and-popovers.md). |
| `apps/app/src/components/thread/ThreadContinueControl.tsx:543` | A model menu in a popover. [`menus-and-popovers`](menus-and-popovers.md). |
| `plugins/docs/app.tsx:2219`, `plugins/monaco-editor/components/FileTreePanel.tsx`, `standalone-plugins/canvas/components/project.tsx:3109`, `apps/app/src/components/secondary-panel/info/info-list.tsx:279` | Tree rows: depth indent from `style`, folders, drop targets or indent guides. `ListRow` has fixed side padding and no tree semantics. |
| `apps/app/src/components/dialogs/RemotePathBrowser.tsx:434` | A virtualised file browser with its own list keys (`handleListKey`) and two buttons per row. |
| `plugins/tasks/views/work/list.tsx:124`, `plugins/tasks/views/work/slip.tsx:403`, `standalone-plugins/workspace-github/components/workbench.tsx:960` (`.wgh-row`) | Work items with roving `tabIndex`, drag, key commands and row actions; 36 px rows with `bg-surface-selected`. Not a choice beside a panel. |
| `standalone-plugins/workspace-github/components/workbench.tsx:340` (`RailRepositories`) | Repository filter rows: `aria-pressed={active}` with `onToggle`, and several can be on at once. `aria-pressed` is right here; `ListRow` draws a fill only for `aria-current`, so the row would lose its selected look. Decide a pressed state for `ListRow` (Open questions) before moving it. |
| `plugins/storage-retention/app.tsx:2100` | An expanding machine row (`aria-expanded`) with actions; a [Status row](../components/status-row.md) case. |
| `standalone-plugins/canvas/components/sources.tsx:397` (`.cnv-source-item`) | A divided two-line list that colours the chosen title; closer to [Status row](../components/status-row.md). |
| `apps/app/src/components/promptbox/MicrophonePreferences.tsx:141` | A setting chosen from a list with a check mark, not a row that opens content. See [Open questions](#open-questions). |
| `apps/app/src/components/thread/toc/ThreadTableOfContents.tsx:812` | The table of contents marks the reading position with `aria-current="location"` and a hover fill; `ListRow` draws no fill for `location`. |
| `apps/app/src/components/thread/terminal/TerminalMobileControls.tsx:52`, `plugins/theme-preview/theme-picker.tsx:134` | A sticky modifier key and a light/dark pair, not rows. The second is in [`segmented-controls`](segmented-controls.md). |
| `plugins/theme-preview/mock-frame.tsx` | Draws a picture of the app sidebar. |
| `apps/app/src/components/ui/sidebar.tsx:2968` | The sidebar primitive's own row recipe. |
| `plugins/tasks/views/list/row.tsx:232` (`@md:h-[34px]`), `plugins/tasks/views/list/index.tsx:80`, `apps/app/src/components/promptbox/banner/LazyQueuedMessagesList.tsx:108` | [`control-heights`](control-heights.md) sends off-scale row heights here, but these are a task table row with columns and two loading skeletons, not picker rows. |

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
  { "id": "rounded-10-row", "pattern": "rounded-\\[10px\\] px-2(?:\\.5)?\\b", "unless": "items-center gap-1\\.5 rounded-\\[10px\\] px-2 py-1 text-left text-xs text-muted-foreground", "paths": ["apps/app/src", "plugins", "standalone-plugins"], "fileTypes": ["tsx", "ts"], "note": "Hand-copied 10 px rows (Team Chat, Automations). The Team Chat “Other channels” disclosure is left to section-headers." },
  { "id": "current-page-fill", "pattern": "aria-\\[current=(?:page|true)\\]:bg-", "unless": "rounded-\\[10px\\]", "paths": ["apps/app/src", "packages", "plugins", "standalone-plugins"], "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"], "fileTypes": ["tsx", "ts"], "note": "A row class whose selected fill follows aria-current. One line can serve several rows (Tasks rowClass)." },
  { "id": "automations-action-rows", "pattern": "\\bmin-h-7\\b[^\"'`]*\\brounded-md px-2\\b", "paths": ["plugins/automations"], "fileTypes": ["tsx"], "note": "Action rows in the Automations bots sidebar." },
  { "id": "skill-discovery-rows", "pattern": "className=\"sd-(?:item|tree-item)\"", "paths": ["standalone-plugins/skill-discovery"], "fileTypes": ["tsx"], "note": "Rows drawn by .sd-item and .sd-tree-item in app.css; delete those rules too." }
],
  "sites": [
    { "file": "standalone-plugins/workspace-github/components/workbench.tsx", "symbol": "RailButton", "note": "Line 106: aria-pressed rail row with a selected ternary. ListRow selected; count with SECTION_COUNT_CLASS." },
    { "file": "standalone-plugins/canvas/components/canvas-sidebar.tsx", "symbol": "CanvasSidebarView", "note": "Line 208: two-line project row with a selected ternary. ListRow with aria-current=\"page\" and className=\"items-start\"." },
    { "file": "standalone-plugins/sentry/src/ui/view.tsx", "symbol": ".sentry-project-nav", "note": "Line 473 and 488: bare aria-pressed buttons styled in style.css:232–249. ListRow selected; delete the CSS." },
    { "file": "plugins/storage-retention/src/worktrees/app.tsx", "symbol": ".wt-files", "note": "Line 2015: changed-file buttons styled in style.css:588–603. ListRow selected; delete the .wt-files rules." }
  ] }
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**20 matching lines in 5 files** (plugins 14 · standalone plugins 6), plus 4 listed by hand.

### `rounded-10-row` — 10 lines in 2 files

Hand-copied 10 px rows (Team Chat, Automations). The Team Chat “Other channels” disclosure is left to section-headers.

| File | Lines |
| --- | --- |
| [plugins/automations/bots-sidebar.tsx](../../../plugins/automations/bots-sidebar.tsx) | 195, 343 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 859, 884, 953, 1086, 1188, 1260, 1285, 1570 |

### `current-page-fill` — 1 lines in 1 files

A row class whose selected fill follows aria-current. One line can serve several rows (Tasks rowClass).

| File | Lines |
| --- | --- |
| [plugins/tasks/views/work/sidebar.tsx](../../../plugins/tasks/views/work/sidebar.tsx) | 69 |

### `automations-action-rows` — 3 lines in 1 files

Action rows in the Automations bots sidebar.

| File | Lines |
| --- | --- |
| [plugins/automations/bots-sidebar.tsx](../../../plugins/automations/bots-sidebar.tsx) | 215, 226, 244 |

### `skill-discovery-rows` — 6 lines in 2 files

Rows drawn by .sd-item and .sd-tree-item in app.css; delete those rules too.

| File | Lines |
| --- | --- |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 1561, 1612, 1726, 1825, 1842 |
| [standalone-plugins/skill-discovery/prompt-browser.tsx](../../../standalone-plugins/skill-discovery/prompt-browser.tsx) | 248 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | `RailButton` | Line 106: aria-pressed rail row with a selected ternary. ListRow selected; count with SECTION_COUNT_CLASS. |
| [standalone-plugins/canvas/components/canvas-sidebar.tsx](../../../standalone-plugins/canvas/components/canvas-sidebar.tsx) | `CanvasSidebarView` | Line 208: two-line project row with a selected ternary. ListRow with aria-current="page" and className="items-start". |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | `.sentry-project-nav` | Line 473 and 488: bare aria-pressed buttons styled in style.css:232–249. ListRow selected; delete the CSS. |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | `.wt-files` | Line 2015: changed-file buttons styled in style.css:588–603. ListRow selected; delete the .wt-files rules. |

<!-- inventory:end -->

## Open questions

- Automations rows are 44 px on touch (`bots-sidebar.tsx:195`, `:244`, `pointer-coarse:min-h-11`), while `ListRow` is 36 px on a tablet and 40 px on a phone, the row size [Touch](../foundations/touch.md#touch-targets) lists. **Until decided:** drop the override and take `ListRow`'s heights, as Props to map says.
- `SectionSidebar.tsx:88` and `PluginSidebarEntry.tsx:116` mark the open section with a hand fill (`bg-sidebar-accent text-sidebar-foreground`, the hover fill) instead of `SIDEBAR_ROW_SELECTED_STATE_CLASS`. **Until decided:** leave both, as Leave alone says.
- `MicrophonePreferences.tsx:141` picks one device from a list with a check mark and `aria-pressed`, and the choice applies at once, so [Radio group](../components/radio-group.md) (a choice that takes effect on save) does not fit; it could be a [Select](../components/select.md) or a `ListRow selected` list. **Until decided:** leave it, as Leave alone says.
- `ListRow` draws its fill only for `aria-current="true"` and `"page"` (`list-row.tsx:39`), so the table of contents, which marks the reading position with `aria-current="location"` (`ThreadTableOfContents.tsx:806`), would lose its fill. **Until decided:** leave it, as Leave alone says.
- The GitHub repository filter (`workbench.tsx:340`) toggles rows with `aria-pressed`, several on at once, and `ListRow` draws no fill for `aria-pressed`. **Until decided:** leave it, as Leave alone says.
