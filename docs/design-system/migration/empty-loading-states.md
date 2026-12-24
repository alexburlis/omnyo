# Empty and loading states

Hand-written "No …" paragraphs, dashed boxes, local empty blocks, loading text shown at once and home-made skeletons move onto the shared empty, loading and delay parts. Target: [Empty state](../components/empty-state.md) and [Loading](../components/skeleton.md).

| Part | Module | Use for |
| --- | --- | --- |
| `EmptyStateBlock` | `empty-state` | A whole panel or page that is empty, or cannot show anything (`tone="error"`) |
| `EmptyStatePanel` | `empty-state` | One section of a page: a dashed box around text, or around a block with `className="p-0"` |
| `EmptyState` | `empty-state` | One line in a short list or menu |
| `Skeleton` | `skeleton` | The shape of content that is on its way |
| `DelayedLoading` | `delayed-loading` | Nothing for 200 ms, then its child fades in; every loading placeholder sits inside one |

Neighbouring families own the rest, and their sites are not counted here:

- Content that failed to load inside a page that still has other content: [Notices](notices.md) (`LoadError`). A whole panel that cannot show anything stays here (`EmptyStateBlock tone="error"`).
- A spinner line (a spinner and loading text): [Spinners](spinners.md) owns it and moves it to `SpinnerLine delayed`. Its words are skipped here with `unless` (`Loading image…`, `Loading PDF…`, `Loading prompts…`).
- An icon in a tile that is not part of an empty block: [Icon tiles](icon-tiles.md).
- An empty row inside a `Command` list is `CommandEmpty` ([Command](../components/command.md)).

## Spot it

| Variant | What it looks like | Example |
| --- | --- | --- |
| Empty line | A muted `<p>` or `<div>` whose text starts with "No", "Nothing", "None" or "There are no"; also a search miss that quotes the query (`No shortcuts match “{search}”.`) and an empty list that says what will appear ("Your chats will appear here.", "Routes appear here when …") | [`ProjectDetailSettingsView.tsx:431`](../../../apps/app/src/views/ProjectDetailSettingsView.tsx), [`KeyboardSettingsSection.tsx:722`](../../../apps/app/src/components/settings/KeyboardSettingsSection.tsx), [`standalone-plugins/smart-queues/app.tsx:42`](../../../standalone-plugins/smart-queues/app.tsx) |
| Empty panel text | The same, centred with `py-6` to `py-8` (or `my-10`) across a whole pane, sometimes in a plain bordered box; also a no-selection hint ("Select a module … to inspect or edit it.") | [`ThreadTimelineSurface.tsx:340`](../../../apps/app/src/components/thread/timeline/ThreadTimelineSurface.tsx), [`ProjectPathDialog.tsx:495`](../../../apps/app/src/components/dialogs/ProjectPathDialog.tsx), [`standalone-plugins/canvas/components/editor.tsx:161`](../../../standalone-plugins/canvas/components/editor.tsx) |
| Centred block | `flex flex-col items-center … text-center py-8` (or `grid place-content-center … text-center`) with an icon, a `font-medium` title, a line and sometimes a button | [`standalone-plugins/workspace-github/app.tsx:860`](../../../standalone-plugins/workspace-github/app.tsx), [`plugins/prompt-library/app.tsx:1022`](../../../plugins/prompt-library/app.tsx), [`CommandPaletteBody.tsx:534`](../../../apps/app/src/components/commands/CommandPaletteBody.tsx), [`standalone-plugins/canvas/components/view-only.tsx:15`](../../../standalone-plugins/canvas/components/view-only.tsx) |
| Disc copy | `grid size-11 place-items-center rounded-full … ring-1`, then a `text-base font-semibold` title: `EmptyStateBlock` copied by hand | [`standalone-plugins/workspace-github/components/empty-state.tsx:15`](../../../standalone-plugins/workspace-github/components/empty-state.tsx), [`standalone-plugins/tidy/app.tsx:286`](../../../standalone-plugins/tidy/app.tsx), [`plugins/pdf-preview/app.tsx:75`](../../../plugins/pdf-preview/app.tsx) |
| Dashed box | `rounded-lg border border-dashed border-border` around text or around an `EmptyStateBlock` | [`standalone-plugins/decisions/app.tsx:99`](../../../standalone-plugins/decisions/app.tsx), [`plugins/memory/app.tsx:493`](../../../plugins/memory/app.tsx), [`InstalledPluginsTab.tsx:55`](../../../apps/app/src/components/plugin/management/InstalledPluginsTab.tsx) |
| Plugin CSS empty | A `.*-empty`, `.*-empty-text` or `.*-placeholder` class in a plugin stylesheet | `.stm-empty-text` (State Machines), `.ctf-empty`, `.ct-empty`, `.ct-task-empty` (Chat Topics), `.wd-empty` (Workdesk), `.sentry-empty`, `.cnv-project-empty`, `.wt-empty` |
| Loading text at once | "Loading…" or "Loading <thing>…" rendered the moment the data is missing, with no `DelayedLoading`; sometimes as the last branch of a ternary (`: "Loading chats…"`). The same wait spelled "Checking <thing>…" or "Opening <thing>…" (`<p role="status">Checking bot access…</p>`, "Opening Omnyo…") is this variant too | [`ProvidersSettingsSection.tsx:393`](../../../apps/app/src/components/settings/ProvidersSettingsSection.tsx), [`standalone-plugins/sentry/app.tsx:76`](../../../standalone-plugins/sentry/app.tsx), [`plugins/omnyo-account/app.tsx:746`](../../../plugins/omnyo-account/app.tsx) |
| Home-made skeleton | A tinted block or shimmer with its own keyframes, or bars drawn without `Skeleton` (`h-3 w-28 rounded-sm bg-state-hover` rows while a list is `null`) | `.sd-pack-skeleton-row` (`sd-shimmer` 1.2 s), `.report-bug-shimmer` (1.1 s), `.ctf-skeleton-*`, `.wt-skeleton div`, `StatsSkeleton`, the onboarding placeholder rows (`OnboardingViews.tsx:631`, `:878`, `:1188`, `RecommendedSkillsStep.tsx:85`) |
| Skeleton at once | Shared `Skeleton` blocks with no `DelayedLoading` around them | [`plugins/chat-importer/src/ui/ChatImportPanel.tsx:217`](../../../plugins/chat-importer/src/ui/ChatImportPanel.tsx), [`plugins/keep-awake/app.tsx:202`](../../../plugins/keep-awake/app.tsx) and the rest under "Listed by hand" |
| Local empty component | A file-local `EmptyState` that is not built on the shared parts | [`packages/templates/src/plugin-scaffold.ts:653`](../../../packages/templates/src/plugin-scaffold.ts) (teaches every new plugin a dashed box), the app's [`PickerEmptyState.tsx:15`](../../../apps/app/src/components/pickers/PickerEmptyState.tsx) (six pickers), [`ThreadSearchPalettePlaceholder.tsx:23`](../../../apps/app/src/components/commands/ThreadSearchPalettePlaceholder.tsx) `PaletteStatusMessage` (the thread palette's empty, hint and loading text) |

```tsx
// Empty line — apps/app/src/views/ProjectDetailSettingsView.tsx:430
{hosts.length === 0 ? (
  <p className="text-sm text-muted-foreground">
    No machines are paired yet.
  </p>
) : ( … )}

// Disc copy — standalone-plugins/workspace-github/components/empty-state.tsx:13
<div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
  <span className="grid size-11 place-items-center rounded-full bg-state-hover text-muted-foreground ring-1 ring-border">
    <Icon name={icon} aria-hidden="true" className="size-5" />
  </span>
  …
</div>

// Dashed box around a block — plugins/memory/app.tsx:493
<div className="rounded-lg border border-dashed border-border">
  <EmptyStateBlock icon="Brain" title="No memories yet" description="…" />
</div>

// Loading text at once — apps/app/src/components/settings/ProjectsSettingsSection.tsx:349
) : projects === undefined ? (
  <p className="text-sm text-muted-foreground">Loading…</p>
) : …
```

## Recipe

Imports for every variant:

| Where | Import |
| --- | --- |
| `apps/app`, `packages/*`, `standalone-plugins/*` | `import { EmptyState, EmptyStateBlock, EmptyStatePanel } from "@omnyo/shared-ui/empty-state";`, `import { Skeleton } from "@omnyo/shared-ui/skeleton";`, `import { DelayedLoading } from "@omnyo/shared-ui/delayed-loading";` |
| `plugins/*` (bundled) | The same names from `@/components/ui/empty-state`, `@/components/ui/skeleton`, `@/components/ui/delayed-loading` |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/empty-state.json ./vendor/omnyo-ui/skeleton.json ./vendor/omnyo-ui/delayed-loading.json`, then import from `@/components/ui/…` |

### Pick the part

| The empty place is | Use | Text size you get |
| --- | --- | --- |
| A whole pane, page or dialog body | `EmptyStateBlock` (title, optional `description`, `icon`, `actions`) | Title 15 px semibold, description 13 px |
| One section among others (a settings section, a card body) | `EmptyStatePanel` with the text as children | 13 px, centred, dashed 16 px box |
| One line in a list, menu or picker | `EmptyState message="…"` | 12 px (14 px on a phone) |

The shared parts set the type size. A 13 px `text-sm` line that becomes `EmptyState` drops to 12 px; that is intended. An empty line in a settings section is one section among others, so it takes `EmptyStatePanel` and keeps 13 px. Do not pass `text-*` through `className`.

### Empty line

```tsx
// Before — ProjectDetailSettingsView.tsx:430
<p className="text-sm text-muted-foreground">No machines are paired yet.</p>

// After, a section of a settings page
<EmptyStatePanel>No machines are paired yet.</EmptyStatePanel>

// After, one line in a short list (MentionMenu, ModelPickerMatrix)
<EmptyState message="No models match your search" className="px-2 py-3" />
```

`EmptyState` takes a string only. When the text holds markup (a `<code>`, a link), use `EmptyStatePanel` or the block's `description`, which take nodes.

A search miss that quotes the query builds the string with a template literal; the curly quotes stay:

```tsx
// Before — standalone-plugins/canvas/components/share.tsx:280
<p className="text-xs text-muted-foreground">No teammate matches “{query}”.</p>

// After
<EmptyState message={`No teammate matches “${query}”.`} />
```

A line that says what will appear instead of "No …" ("Your chats will appear here." in Branch Tree, "Routes appear here when messages queue behind a busy chat." in Smart Queues) is the same empty line. Keep its words.

### Empty panel text and centred block

```tsx
// Before — standalone-plugins/workspace-github/app.tsx:860
<div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
  <p className="text-sm font-medium text-foreground">No {noun} in {viewLabel}</p>
  <p className="text-xs text-muted-foreground">{count} items are hidden by the type filter.</p>
  <Button size="sm" variant="outline" onClick={() => setType("all")}>Show all types</Button>
</div>

// After
<EmptyStateBlock
  icon="SlidersHorizontal"
  title={`No ${noun} in ${viewLabel}`}
  description={`${count} items are hidden by the type filter.`}
  actions={<Button size="sm" variant="outline" onClick={() => setType("all")}>Show all types</Button>}
  className="py-12"
/>
```

A block centred with `grid h-full place-content-center gap-3 p-6 text-center` (Canvas `CanvasUnavailable` and `ItemUnavailable`, `view-only.tsx:15`, `:29`) is the same block: the `h2` is `title`, the muted line `description`, the Back button `actions` (`<Button variant="outline" size="sm" onClick={onBack}>Back to Canvas</Button>`). Keep the `h-full` on a wrapper so it still fills the pane.

A centred line in a plain bordered box (`rounded-md border px-3 py-6 text-center`, `ProjectPathDialog.tsx:495`, "Every machine is offline…") becomes `EmptyStatePanel`; the border turns dashed. A no-selection hint that fills an inspector (`canvas/components/editor.tsx:161`) or a reading pane (`canvas/components/project.tsx:2588`) is `EmptyState` or `EmptyStatePanel` by the table above; a loading branch in the same ternary ("Opening section…") goes behind `DelayedLoading`.

Split a two-sentence line into `title` (why it is empty) and `description` (what to do), keeping the words. Add an `icon` only when the site had one or the empty-state page names one for the case (`Search` for no match, `SlidersHorizontal` for filters).

### Disc copy

Map the copy's parts one to one: the disc's glyph is `icon`, `bg-surface-destructive` means `tone="error"`, the bold line is `title`, the rest is `description`, buttons go in `actions` as `Button size="sm"`.

```tsx
// Before — plugins/pdf-preview/app.tsx:71 (a hand-made primary button at line 86)
<div className="flex max-w-sm flex-col items-center gap-3 text-center" role="alert">
  <span className="grid size-11 … bg-surface-destructive text-destructive-text …"><Icon name="FileText" … /></span>
  <p className="text-base font-semibold text-foreground">Couldn’t open this PDF</p>
  <p className="text-sm …">{state.message}</p>
  <button type="button" className="mt-1 inline-flex h-8 … bg-control-primary …" onClick={retry}>…Try again</button>
</div>

// After
<div role="alert">
  <EmptyStateBlock
    tone="error"
    icon="FileText"
    title="Couldn’t open this PDF"
    description={state.message}
    actions={
      <Button size="sm" onClick={retry}>
        <Icon name="RotateCcw" aria-hidden="true" />
        Try again
      </Button>
    }
  />
</div>
```

`EmptyStateBlock` takes no `role`, so keep a wrapper with `role="status"` (empty after a load or search) or `role="alert"` (error tone) where the copy had one. Delete the local component once nothing imports it (`workspace-github/components/empty-state.tsx`; Tidy's local `Notice` at `tidy/app.tsx:270`, whose `Spinner` case becomes a spinner line, see [Spinners](spinners.md)).

### Dashed box

```tsx
// Before — plugins/memory/app.tsx:493
<div className="rounded-lg border border-dashed border-border">
  <EmptyStateBlock icon="Brain" title="No memories yet" description="…" />
</div>

// After
<EmptyStatePanel className="p-0">
  <EmptyStateBlock icon="Brain" title="No memories yet" description="…" />
</EmptyStatePanel>
```

Text inside a dashed box that says the place is empty (Decisions `app.tsx:99`, "No open decisions.", Glance dev servers, the plugin template) becomes `<EmptyStatePanel>text</EmptyStatePanel>`. A dashed box that holds loading text (Decisions `app.tsx:81`, "Loading…") is not an empty state, though the `dashed-box` rule counts it: drop the box and follow [Loading text at once](#loading-text-at-once). For an empty box, keep `role="status"` on it when the copy had one (it passes through). Where the dashed class was passed to the block itself (`leftover-processes/components/panel.tsx:628`), wrap the block instead. The radius becomes 16 px (`rounded-2xl`).

### Plugin CSS empty

Replace the element with the matching part, then delete the class and every rule under it (`-mark`, `-glyph`, `-title`, `-hint`, `-new`). `.stm-empty-text` paragraphs become `EmptyState`; `.ctf-empty`, `.cnv-project-empty` and `.sentry-empty` (glyph, title, hint) become `EmptyStateBlock`; `.wd-empty`, `.wt-empty` and `.ct-task-empty` lines become `EmptyState` or `EmptyStatePanel` by the table above.

### Loading text at once

1. Decide what is coming. A list, a card or a page with a known shape gets `Skeleton` blocks. One line or a single value gets a spinner line.
2. Put the status element outside `DelayedLoading`, and the placeholder inside it:

```tsx
// Before — ProvidersSettingsSection.tsx:393
<p className="text-sm text-muted-foreground">Loading providers…</p>

// After, a known shape
<div role="status" aria-label="Loading providers">
  <DelayedLoading>
    <div className="flex flex-col gap-3 py-0.5">
      <Skeleton aria-hidden className="h-3 w-3/4" />
      <Skeleton aria-hidden className="h-3 w-1/2" />
    </div>
  </DelayedLoading>
</div>

// After, one line (once Spinner exists)
<SpinnerLine size="md" delayed>Loading providers…</SpinnerLine>

// After, one line, until then
<div role="status" className="min-h-5">
  <DelayedLoading>
    <p className="text-sm text-muted-foreground">Loading providers…</p>
  </DelayedLoading>
</div>
```

The same goes for a wait spelled "Checking <thing>…" or "Opening <thing>…" (`BotAccessSettingsPage.tsx:389`, Team Chat `BotPanel.tsx:478`, Sentry `settings-summary.tsx:41`, "Opening Omnyo…" in `OnboardingGate.tsx:39`, "Checking the speech model…" in `local-voice/app.tsx:256`): the words only say the data is not here yet. When the other branch of the ternary is a failure ("Bot access unavailable."), give the failure its own line or a [`LoadError`](notices.md) and put only the wait behind `DelayedLoading`. A "Checking…" label inside a button while it works is Button's busy state (Leave alone).

Give the wrapper a `min-h-*` equal to the line so the layout does not jump when the text appears. A loading line that already sits behind a route-level loader or a `DelayedLoading` stays as it is for now, such as `MachineSettingsView.tsx:495`, `MachinesSettingsSection.tsx:1417`, `MachineEnvironmentSettings.tsx:325` and `plugins/docs/app.tsx:2476`. A bare text line behind `DelayedLoading` is the interim form; it becomes `SpinnerLine` when [Spinners](spinners.md) lands.

`DelayedLoading` fades in only a single element child (`delayed-loading.tsx:29`). Text, a fragment or several children still wait 200 ms but then appear without the fade. Wrap text in an element: `standalone-plugins/workspace-github/app.tsx:230` passes `{label}`; make it `<DelayedLoading><span>{label}</span></DelayedLoading>`.

When the words are the last branch of a ternary in a `role={status === "error" ? "alert" : "status"}` line (Branch Tree `app.tsx:716`, Chat Groups `app.tsx:874`, Chat Topics `app.tsx:1270`, Concurrency limit `app.tsx:316`), split the line: the error branch stays a line of its own (or a [`LoadError`](notices.md)), and the loading branch goes behind `DelayedLoading` inside its own `role="status"` element.

### Home-made skeleton

Draw each block with `Skeleton`, sized like the content it stands for, and delete the CSS class and its keyframes:

```tsx
// Before — standalone-plugins/skill-discovery/pack-explorer.tsx:898 with .sd-pack-skeleton-row (46 px, own sd-shimmer)
<div className="sd-pack-skeleton" aria-hidden="true">{rows.map((row) => <div key={row} className="sd-pack-skeleton-row" />)}</div>

// After
<div role="status" aria-label="Loading package details">
  <DelayedLoading>
    <div className="grid gap-2">
      {rows.map((row) => <Skeleton key={row} aria-hidden className="h-11 w-full rounded-lg" />)}
    </div>
  </DelayedLoading>
</div>
```

`StatsSkeleton` (`standalone-plugins/stats/components/stats-skeleton.tsx:9`) keeps its layout and swaps `SkeletonBar` for `<Skeleton aria-hidden className="mt-1 h-2 w-3/5" />`; its disabled `<select>` placeholders (line 26) become `Skeleton` blocks the size of the real field (`<Skeleton aria-hidden className="h-7 w-full rounded-md" />` under the label text). The same bar is copied into the empty facet slots of `stats-fabric.tsx:76` while the report is `null`; swap it the same way, inside `DelayedLoading`.

Onboarding draws its loading rows by hand with `bg-state-hover` blocks: the agent list while `agents === null` (`OnboardingViews.tsx:631`), the project scan (`:878`), `OnboardingPluginSections` while `sections === null` (`:1188`) and the skills check (`RecommendedSkillsStep.tsx:85`). Keep each row's layout and draw its tile and bars with `Skeleton` at the same sizes, inside one `DelayedLoading` per list, with `role="status"` and a label on an element outside it:

```tsx
// Before — apps/app/src/components/onboarding/OnboardingViews.tsx:631
<span className="size-10 rounded-lg bg-state-hover" />
<span className="flex flex-1 flex-col gap-1.5">
  <span className="h-3 w-28 rounded-sm bg-state-hover" />
  <span className="h-2.5 w-40 rounded-sm bg-state-hover" />
</span>

// After
<Skeleton aria-hidden className="size-10 rounded-lg" />
<span className="flex flex-1 flex-col gap-1.5">
  <Skeleton aria-hidden className="h-3 w-28" />
  <Skeleton aria-hidden className="h-2.5 w-40" />
</span>
```

Report Bug's capturing tile (`.report-bug-shimmer`) becomes a `Skeleton` with the tile's size.

### Skeleton at once

Wrap the blocks in `DelayedLoading` and move `role="status"` and the label to an element outside it:

```tsx
// Before — plugins/chat-importer/src/ui/ChatImportPanel.tsx:217
<div className="space-y-2" aria-busy="true" aria-label="Looking for chats">
  <Skeleton className="h-4 w-56" />
  <Skeleton className="h-10 w-full" />
</div>

// After
<div role="status" aria-label="Looking for chats">
  <DelayedLoading>
    <div className="space-y-2">
      <Skeleton aria-hidden className="h-4 w-56" />
      <Skeleton aria-hidden className="h-10 w-full" />
    </div>
  </DelayedLoading>
</div>
```

For a composition used in many places (`CanvasLoadingSkeleton`, Team Chat's six in `load-state.tsx`), add the delay inside the composition once rather than at each caller.

The 29 app files that import `Skeleton` without `DelayedLoading` are not listed: many are `Suspense` fallbacks (`LazyCommandPaletteBody.tsx`, `route-loading-skeleton.tsx`, `ThreadTimelineLoadingSkeleton.tsx`, `ListLoadingPlaceholder.tsx`, `code-loading-skeletons.tsx`) whose callers may already delay them. [Loading](../components/skeleton.md) says to wrap a skeleton unless it is already behind a delay, so when you touch one, follow its callers: wrap it only if nothing above it delays.

### Local empty component

The plugin template ([`plugin-scaffold.ts:653`](../../../packages/templates/src/plugin-scaffold.ts)) writes a local `EmptyState` (a dashed box with `role="status"`) into every new plugin. Make it import `EmptyStatePanel` from `@/components/ui/empty-state`, add `"empty-state"` (and `"delayed-loading"` for "Loading todos…" at line 709) to `STARTER_ITEMS` in [`packages/templates/scripts/generate-plugin-scaffold.mjs`](../../../packages/templates/scripts/generate-plugin-scaffold.mjs) (today `button`, `card`, `input`, `checkbox`, `dialog`) so the starter vendors them, regenerate the starter files, and use `<EmptyStatePanel role="status">`. The thread palette's `PaletteStatusMessage` (`apps/app/src/components/commands/ThreadSearchPalettePlaceholder.tsx:23`, a centred `px-3 py-4 text-sm` paragraph) shows every message the palette has: no match, "Type at least 2 characters", and "Loading threads" or "Searching threads" (`ThreadSearchPaletteMode.tsx:485`), all at once. Render the empty and hint messages with `<EmptyState message={emptyMessage} className="px-3 py-4" />`, and the two loading messages with `ListLoadingPlaceholder label="Loading threads"` (or `"Searching threads"`) inside `DelayedLoading`; then delete `PaletteStatusMessage`. `ListLoadingPlaceholder` has no delay of its own.

`EmptyOrError` in Workflows keeps its `panel` variant (already on `EmptyStateBlock`). Its `inline` variant (`plugins/workflows/src/app.tsx:721`, a `role="alert"` muted line) shows only errors (a bad attribute, a failed load, "Workflow run not found."), so it belongs to [Notices](notices.md) and is not counted here.

### When the parts are not enough

- A block that needs a `role` or `id`: wrap it, as above. [Empty state](../components/empty-state.md) asks whether the parts should pass attributes through.
- A smaller disc than 44 px (the 32 and 36 px discs in `CommandPaletteBody`, Prompt Library and Team Chat's empty channel): use `EmptyStateBlock`'s disc. If the smaller size is needed, add a size to `EmptyStateBlock` and its catalog page first.
- `PickerEmptyState` (`apps/app/src/components/pickers/PickerEmptyState.tsx:15`, used by `BranchPicker`, `ProjectSelector`, `ReuseEnvironmentPicker`, `EnvironmentPicker`, `MachinePicker` and `ParentThreadPicker`) is a centred, `role="status"` column with a 16 px icon, a `text-xs` message and an optional `hint`. `EmptyState` is one row and `EmptyStateBlock` is page-sized ([App parts](../app-parts.md)), so neither fits as is. Add a compact size to `EmptyStateBlock` first, then replace the component and keep `pickerNoMatchMessage`.
- A loading line needs a spinner: see [Spinners](spinners.md), which specifies `SpinnerLine`.

## Leave alone

| Site | Why |
| --- | --- |
| An empty value in a field, a key and value row or a property: "No description", "No one assigned", "None yet" under Labels (`workspace-github/components/inspector.tsx`), "No answer" (`QuestionWorkRowBody.tsx:57`), "No git remote" (`ProjectsSettingsSection.tsx:238`), "None detected", "None installed", "No folder · shared Git storage" | A value, not an empty place. Excluded with `unless` or by file. |
| `<option>`, `SelectItem` or menu choices named "No project", "No folder", "No condition", "No host selected" | A choice the person can pick. The rules only match `<p>` and `<div>`. |
| Sentences that start with "No" inside longer text: "Nothing goes to Work." (`recipe-chooser.tsx:1168`), "No permissions, learning or schedules were enabled." (`profile-intake.tsx:882`), "No Work item, push or post." (`bot-event-rule.tsx:119`), "No chat history or attachments." (`bot-editor.tsx:660`), "No posting, edits, worker starts or automatic runs." (`bot-access-review.tsx:1079`) | Summaries, not empty states. Excluded with `unless`. |
| `stm-field-hint` lines ("No shell. Arguments are passed as-is.") and `sr-only` loading labels inside a `role="status"` skeleton | Field hints; correct screen-reader labels. Excluded with `unless`. |
| Wrappers already on the shared parts: `plugins/tasks/components/empty-state.tsx` and State Machines `EmptyState` (`state-machines/src/ui/primitives.tsx:122`) on `EmptyStateBlock`; Workflows `EmptyOrError variant="panel"` and `LoadingPreview` (`plugins/workflows/src/app.tsx:747`, already delayed); State Machines `Skeleton` (`primitives.tsx:200`), `ThreadTimelineLoadingSkeleton`, `RouteLoadingSkeleton`, `PickerLoadingRows` | Already migrated. Check each sits behind `DelayedLoading`. |
| `ThreadListEmptyState` (`thread-list-empty-state`) | Built on `EmptyState`, in `CATALOG_EXCLUSIONS` as one app list. |
| Loading lines already inside `DelayedLoading`: `MachineSettingsView.tsx:495`, `MachinesSettingsSection.tsx:1417`, `MachineEnvironmentSettings.tsx:325`, `MachineAccessSettings.tsx:200` and `:342`, `plugins/docs/app.tsx:2476`; `FilePreview.tsx:1375` is an `sr-only` status | Already delayed; their files are excluded from the loading rule. The spinner lines among them are [Spinners](spinners.md). |
| `FilePreview.tsx:1459` `UnsupportedFilePreview` | Shows the file itself (a tile with its extension and name), not an empty place. |
| The Tasks board's empty column drop zone (`plugins/tasks/views/board/index.tsx:514`), dashed filter chips (`plugins/tasks/views/list/filter-bar.tsx`), drop overlays (`plugins/team-chat/app/MessageComposer.tsx:937`, `standalone-plugins/report-bug/app.tsx:758`) | A drop target or a control, not an empty state. Excluded by `unless` on `h-*`, `inline-flex`, `hover:`, `absolute`. |
| Team Chat `load-state.tsx:163` | A dashed box drawn with `Skeleton` blocks: the loading shape of an empty-state panel. Excluded by file. |
| `plugins/plugin-api-docs/src/wireframes.tsx` | Drawings of the product, not loading states. The onboarding bars once listed here (`OnboardingViews.tsx:633`, `:880`, `RecommendedSkillsStep.tsx:85`) render only while their data is missing, so they are home-made skeletons and listed by hand. |
| `AppCommandShortcutOverlay.tsx:1029` (`animate-pulse` "…") | Shows that a shortcut is being recorded, not a load. |
| Busy labels in buttons ("Saving…", "Archiving…") | Button state ([Button](../components/button.md), Busy). |

## Check your work

- Run the tests near what you changed through the build queue, for example `node scripts/build-queue.mjs --label empty-loading-states -- pnpm --filter @omnyo/app exec vitest run src/components/settings/ProjectsSettingsSection.test.tsx`. Tests that read these places: [`ProjectsSettingsSection.test.tsx`](../../../apps/app/src/components/settings/ProjectsSettingsSection.test.tsx), [`ProjectDetailSettingsView.test.tsx`](../../../apps/app/src/views/ProjectDetailSettingsView.test.tsx), [`ThreadTimelineSurface.test.tsx`](../../../apps/app/src/components/thread/timeline/ThreadTimelineSurface.test.tsx), [`MachineAccessSettings.test.tsx`](../../../apps/app/src/components/settings/MachineAccessSettings.test.tsx), [`plugins/omnyo-account/app.test.tsx`](../../../plugins/omnyo-account/app.test.tsx), [`plugins/connect/app.test.tsx`](../../../plugins/connect/app.test.tsx), [`plugins/team-chat/test/app.test.tsx`](../../../plugins/team-chat/test/app.test.tsx), [`standalone-plugins/workspace-github/tests/app.test.tsx`](../../../standalone-plugins/workspace-github/tests/app.test.tsx), [`standalone-plugins/sentry/tests/badge-loading.test.tsx`](../../../standalone-plugins/sentry/tests/badge-loading.test.tsx), [`standalone-plugins/canvas/tests/loading-skeleton.test.tsx`](../../../standalone-plugins/canvas/tests/loading-skeleton.test.tsx) (counts `.animate-pulse` blocks), [`CodeHosts.cold-load.test.tsx`](../../../apps/app/src/components/code/CodeHosts.cold-load.test.tsx).
- A test that finds "Loading…" right after render now has to wait 200 ms (fake timers, or `findBy…`). A test that reads `role="status"` keeps working when the status element sits outside `DelayedLoading`.
- A test that checks the loading text is gone passes for the wrong reason once the text becomes skeletons: the text no longer exists, so the check passes even if loading never ends. [`ProjectsSettingsSection.test.tsx:416`](../../../apps/app/src/components/settings/ProjectsSettingsSection.test.tsx) does `expect(screen.queryByText("Loading…")).toBeNull()` after a failed load. Check the status label you gave the wrapper instead, for example `expect(screen.queryByRole("status", { name: "Loading projects" })).toBeNull()` for `aria-label="Loading projects"`.
- Keep Awake (`plugins/keep-awake/app.tsx:202`, listed by hand) has a panel test: [`plugins/keep-awake/app.test.tsx`](../../../plugins/keep-awake/app.test.tsx), run with `node scripts/build-queue.mjs --label empty-loading-states -- pnpm --filter omnyo-plugin-keep-awake exec vitest run app.test.tsx`. Decisions runs `node --test server.test.mjs overview-state.test.mjs` (`package.json:16`), which test the server and the overview state, not what it draws; check its overview in the app in the loading and empty states.
- Catalog: Components → Empty state (`components--empty-state--overview`) and Components → Loading (`components--skeleton--overview`). Compare the migrated screen with the matching specimen.
- Light and dark: the neutral disc on `bg-state-hover`, the error disc on `bg-surface-destructive`, the dashed `border-border` box, `Skeleton` on `bg-surface-selected`.
- Coarse pointer and phone width (under 768 px): `EmptyState` text grows to 14 px and the block title to 16 px; `Button size="sm"` actions grow to 32 px.
- Forced colours: the dashed border turns CanvasText; the disc's fill and ring drop, so the title must carry the meaning; skeleton blocks may vanish, so the status label must name the wait.
- Reduce Motion: skeletons hold still; the reveal still fades.
- Screen readers: an empty state that replaces content after a load or a search is announced through its `role="status"` wrapper; a loading label is read once, not twice.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "empty-text-line",
      "pattern": "^\\s*(?:No|Nothing|None|There (?:are|is) no|You have no) [^=;(){}<>\"'`]*$",
      "unless": "No folder · |Nothing goes to Work|No permissions, learning|No suggested reply|^\\s*No prompts found\\s*$|^\\s*No agents installed\\s*$|^\\s*No messages yet\\. Say hello",
      "fileTypes": ["tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "JSX text on its own line that starts with an empty-state phrase. The element around it is the site. `No agents installed` (`MachinesSettingsSection.tsx:343`) is a link, skipped. Team Chat's \"No messages yet. Say hello…\" (`ChannelTimeline.tsx:1375`) is the last line of the welcome card listed by hand at 1357, skipped so the card counts once."
    },
    {
      "id": "empty-text-inline",
      "pattern": "<(?:p|div)\\b[^>]*>\\s*(?:No|Nothing|None|There (?:are|is) no|You have no)\\b[^<{}]*</(?:p|div)>",
      "unless": "sr-only|stm-field-hint|font-(?:medium|semibold)|No answer\\b|No arguments|No git remote|No Work item|No chat history or attachments|No posting, edits|No skills assigned",
      "fileTypes": ["tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "standalone-plugins/workspace-github/components/inspector.tsx"],
      "note": "A `<p>` or `<div>` on one line whose text is an empty-state phrase. `No skills assigned.` (`plugins/automations/bot-home.tsx:434`) is a value beside \"Assigned skills\", skipped."
    },
    {
      "id": "empty-text-match",
      "pattern": "(?:^|>)\\s*(?:No|Nothing)\\b[^<>{}=\"]*\\bmatch(?:es)?\\s+“\\{",
      "fileTypes": ["tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "apps/app/src/components/commands/CommandPaletteBody.tsx"],
      "note": "A search miss that quotes the query (`No shortcuts match “{search}”.`, `Nothing matches “{search}”.`), which the two rules above miss because of the brace. `EmptyState` with a template literal. `CommandPaletteBody.tsx` is counted once, by its centred block."
    },
    {
      "id": "centred-block",
      "pattern": "[\"'`](?=[^\"'`]*\\bflex-col\\b)(?=[^\"'`]*\\bitems-center\\b)(?=[^\"'`]*\\btext-center\\b)(?=[^\"'`]*\\bpy-(?:6|8|10|12|14|16)\\b)(?![^\"'`]*\\bborder-dashed\\b)[^\"'`]*[\"'`]",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/secondary-panel/FilePreview.tsx",
        "standalone-plugins/workspace-github/components/empty-state.tsx"
      ],
      "note": "A centred column with an icon, a title and a line, built by hand. `EmptyStateBlock`."
    },
    {
      "id": "disc-copy",
      "pattern": "\\bgrid size-11 place-items-center rounded-full\\b",
      "fileTypes": ["tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "standalone-plugins/tidy/app.tsx"],
      "note": "The 44 px disc of `EmptyStateBlock`, copied by hand. Tidy's copy is counted once, by its dashed box."
    },
    {
      "id": "dashed-box",
      "pattern": "\\brounded-(?:md|lg|xl|2xl)\\b[^\"`]*\\bborder(?:-2)? border-dashed border-border\\b",
      "unless": "hover:|inline-flex|pointer-events-none|\\babsolute\\b|\\bh-(?:\\d|\\[)|border-border/",
      "fileTypes": ["ts", "tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "plugins/team-chat/app/load-state.tsx"],
      "note": "A dashed box around empty text or a block. `EmptyStatePanel`."
    },
    {
      "id": "loading-text",
      "pattern": ">\\s*Loading\\b[^<{}]*(?:…|\\.\\.\\.)\\s*<|^\\s*Loading\\b[^=;(){}<>\"'`]*(?:…|\\.\\.\\.)\\s*$",
      "unless": "sr-only|Loading image…|Loading PDF…|Loading prompts…",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/views/MachineSettingsView.tsx",
        "apps/app/src/components/settings/MachineAccessSettings.tsx",
        "apps/app/src/components/settings/MachinesSettingsSection.tsx",
        "apps/app/src/components/settings/MachineEnvironmentSettings.tsx",
        "apps/app/src/components/secondary-panel/FilePreview.tsx",
        "plugins/docs/app.tsx"
      ],
      "note": "Loading text shown the moment data is missing. Put it behind `DelayedLoading`, or replace it with `Skeleton` blocks. The words of a spinner line (`image-lightbox.tsx:324`, `plugins/pdf-preview/app.tsx:107`, `plugins/prompt-library/app.tsx:1018`) are skipped: [Spinners](spinners.md) owns those lines."
    },
    {
      "id": "loading-text-ternary",
      "pattern": "^\\s*(?::|\\{[^?]*\\?\\?)\\s*\"Loading [a-z][a-z ]*(?:…|\\.\\.\\.)\"\\s*\\}?\\s*$",
      "unless": "Loading issues…",
      "fileTypes": ["tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "Loading text as the last branch of a ternary inside a status line (`: \"Loading chats…\"`, `{error ?? \"Loading limits…\"}`), shown at once. Same change as above. Sentry's `Loading issues…` subtitle is a header value, skipped."
    },
    {
      "id": "checking-text",
      "pattern": "<p\\b[^>]*>\\s*(?:Checking|Opening)\\b[^<{}]*…\\s*</p>",
      "unless": "sr-only",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/views/MachineSettingsView.tsx",
        "apps/app/src/components/settings/MachineAccessSettings.tsx",
        "apps/app/src/components/settings/MachinesSettingsSection.tsx",
        "apps/app/src/components/settings/MachineEnvironmentSettings.tsx"
      ],
      "note": "The same wait spelled \"Checking …\" or \"Opening …\" in a one-line `<p>`, usually an early return while the data is missing (`<p role=\"status\">Checking bot access…</p>`). Put it behind `DelayedLoading`. Multi-line and ternary forms are listed by hand; a \"Checking…\" label inside a button is Button's busy state."
    },
    {
      "id": "css-empty-skeleton",
      "pattern": "^\\s*(?::where\\([^)]*\\)\\s+)?\\.[a-z][a-z0-9-]*-(?:empty|skeleton|shimmer|placeholder)(?:-text)?\\s*[{,]",
      "unless": "stats-filters-empty",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["css"],
      "note": "Plugin CSS for an empty state or a skeleton. Delete it with the markup that uses it."
    }
  ],
  "sites": [
    { "file": "standalone-plugins/stats/components/stats-skeleton.tsx", "symbol": "StatsSkeleton, SkeletonBar, disabled select placeholder", "lines": [26], "note": "Bars drawn without `Skeleton`, disabled `<select>` placeholders (line 26, one per speed filter), no `DelayedLoading`. Each `<select>` becomes a `Skeleton` block the size of the real field; [Selects](selects.md) excludes the file and points here." },
    { "file": "plugins/chat-importer/src/ui/ChatImportPanel.tsx", "symbol": "LoadingRows (217)", "note": "Shared `Skeleton` shown at once. Wrap in `DelayedLoading`; `role=\"status\"` outside." },
    { "file": "plugins/team-chat/app/load-state.tsx", "symbol": "MessageRowsSkeleton, ThreadCardsSkeleton, ConversationRowsSkeleton, PinnedMessagesSkeleton, SearchResultsSkeleton, ImportFormSkeleton", "note": "Six shared-`Skeleton` compositions, all shown at once (`app.tsx:810`, `:1670`, `ThreadPane.tsx:338`, `:371`, `ChatSidebar.tsx:1042`, `:1254`, `SearchModal.tsx:361`, `ThreadsView.tsx:74`, `SlackImportView.tsx:872`, `:1039`). Add the delay inside each." },
    { "file": "plugins/team-chat/app/SlackImportView.tsx", "symbol": "owner gate card (880)", "note": "\"Workspace owner required\" in a centred card. `EmptyStateBlock` with the same title and description; [Cards](cards.md) hands it here." },
    { "file": "plugins/tasks/views/work/loading.tsx", "symbol": "WorkListSkeleton (4), WorkInspectorSkeleton (34)", "note": "Shared `Skeleton` shown at once by `views/work/page.tsx:776` and `views/work/view.tsx:407`, `:467`. Add the delay inside each." },
    { "file": "standalone-plugins/canvas/components/loading-skeleton.tsx", "symbol": "CanvasLoadingSkeleton (14)", "note": "Shared `Skeleton` shown at once, rendered in 15 places. Add the delay inside, keep `role=\"status\"` outside it." },
    { "file": "plugins/provider-acp-next/app.tsx", "symbol": "RegistrySkeleton (143)", "note": "Shared `Skeleton` shown at once. Wrap in `DelayedLoading`." },
    { "file": "apps/app/src/components/pickers/PickerEmptyState.tsx", "symbol": "PickerEmptyState (15)", "note": "App-local empty column used by six pickers. Needs a compact `EmptyStateBlock` size first (see When the parts are not enough)." },
    { "file": "plugins/automations/detail-view.tsx", "symbol": "runs empty (1023)", "note": "Centred \"No runs yet.\" with a Run button. `EmptyStatePanel` or `EmptyStateBlock title=\"No runs yet\"` with the button in `actions`." },
    { "file": "plugins/docs/app.tsx", "symbol": "vault load error (2460)", "note": "Whole panel: \"Could not load vaults\" and Retry. `EmptyStateBlock tone=\"error\"` in a `role=\"alert\"` wrapper." },
    { "file": "apps/app/src/components/sharing/ThreadCommentsPanel.tsx", "symbol": "no comments (282)", "note": "Ternary empty line (\"No comments yet. Leave a note for teammates.\"). `EmptyState` or `EmptyStatePanel`." },
    { "file": "plugins/environment-git-worktree/app.tsx", "symbol": "branch and worktree lists (482, 492)", "note": "Ternary empty and loading lines in a picker. `EmptyState`; the loading branch goes behind `DelayedLoading`." },
    { "file": "plugins/environment-project-checkout/app.tsx", "symbol": "branch list (653)", "note": "Same as the worktree picker: ternary empty and loading lines. `EmptyState`, loading behind `DelayedLoading`." },
    { "file": "plugins/storage-retention/managed-panel.tsx", "symbol": "no allocations (540)", "note": "Ternary empty line in a section. `EmptyStatePanel`." },
    { "file": "standalone-plugins/canvas/components/item-share.tsx", "symbol": "no teammates (486)", "note": "Ternary empty line in the share popover. `EmptyState`." },
    { "file": "plugins/tasks/views/manage/manage-panel.tsx", "symbol": "no projects (157)", "note": "Ternary empty line (\"No projects yet.\"). `EmptyStatePanel`." },
    { "file": "plugins/keep-awake/app.tsx", "symbol": "Loading machines (202)", "note": "Shared `Skeleton` shown at once. Wrap in `DelayedLoading`; `role=\"status\"` outside." },
    { "file": "plugins/memory/app.tsx", "symbol": "Loading memories (469)", "note": "Shared `Skeleton` shown at once. Wrap in `DelayedLoading`." },
    { "file": "plugins/inline-vis/app.tsx", "symbol": "document loading (800)", "note": "Shared `Skeleton` shown at once. Wrap in `DelayedLoading`; add `aria-hidden` to each block." },
    { "file": "plugins/provider-usage/settings.tsx", "symbol": "UsageWindowsSkeleton (152)", "note": "Shared `Skeleton` composition shown at once. Add the delay inside." },
    { "file": "plugins/browser-automation/app.tsx", "symbol": "browser preview loading (240)", "note": "Full-size `Skeleton` shown at once. Wrap in `DelayedLoading`." },
    { "file": "plugins/tasks/shell/app-shell.tsx", "symbol": "project scope loading (296)", "note": "`Skeleton` shown at once with no status. Wrap in `DelayedLoading` inside a `role=\"status\"` element." },
    { "file": "plugins/tasks/views/embed/index.tsx", "symbol": "task card loading (175)", "note": "`Skeleton` shown at once. Wrap in `DelayedLoading`." },
    { "file": "plugins/tasks/views/work/slip.tsx", "symbol": "WorkSlipSkeleton (449)", "note": "Composition shown at once by `board.tsx:621`. Add the delay inside." },
    { "file": "plugins/tasks/views/work/sidebar.tsx", "symbol": "count (442), projects (472)", "note": "`Skeleton` shown at once. Wrap each in `DelayedLoading`." },
    { "file": "plugins/tasks/views/work/rail.tsx", "symbol": "lane counts (229, 462)", "note": "Count placeholders shown at once. Wrap in `DelayedLoading`." },
    { "file": "standalone-plugins/canvas/components/share.tsx", "symbol": "audience loading (514)", "note": "`Skeleton` shown at once beside an `sr-only` label. Wrap the block in `DelayedLoading`; keep the status outside." },
    { "file": "plugins/pdf-preview/app.tsx", "symbol": "error block Try again", "lines": [86], "note": "The hand-made primary \"Try again\" in the whole-panel error block whose disc `disc-copy` counts at line 75. It becomes `actions={<Button size=\"sm\" onClick={retry}>…</Button>}` on `EmptyStateBlock tone=\"error\"` (see Disc copy); [Buttons](buttons.md) hands it here." },
    { "file": "apps/app/src/components/dialogs/ProjectPathDialog.tsx", "symbol": "every machine offline", "lines": [495], "note": "\"Every machine is offline. Bring one online to browse its folders.\" centred in a plain bordered box. `EmptyStatePanel`." },
    { "file": "apps/app/src/components/commands/ThreadSearchPalettePlaceholder.tsx", "symbol": "PaletteStatusMessage", "lines": [23], "note": "Local centred paragraph for the thread palette's empty, hint and loading text. `EmptyState` for the empty and hint text; delete it (see Local empty component)." },
    { "file": "apps/app/src/components/commands/ThreadSearchPaletteMode.tsx", "symbol": "Loading threads, Searching threads", "lines": [485], "note": "Loading words shown at once through `PaletteStatusMessage` (line 655). `ListLoadingPlaceholder` inside `DelayedLoading`." },
    { "file": "apps/app/src/components/onboarding/OnboardingViews.tsx", "symbol": "agent rows, project scan rows, OnboardingPluginSections", "lines": [631, 878, 1188], "note": "Loading rows drawn with `bg-state-hover` tiles and bars while `agents === null` (631), while the scan runs (878) and while `sections === null` (1188). `Skeleton` at the same sizes inside `DelayedLoading`." },
    { "file": "apps/app/src/components/onboarding/RecommendedSkillsStep.tsx", "symbol": "skills check rows", "lines": [85], "note": "Bars drawn while `checking` is true. `Skeleton` inside `DelayedLoading`." },
    { "file": "apps/app/src/components/onboarding/OnboardingGate.tsx", "symbol": "OnboardingLoading", "lines": [39], "note": "Full-screen \"Opening Omnyo…\" status shown at once. Keep `role=\"status\"` outside and the words inside `DelayedLoading`." },
    { "file": "plugins/team-chat/app/ChannelTimeline.tsx", "symbol": "empty channel card", "lines": [1357], "note": "The welcome card of a channel with no messages: a 36 px disc, a title (\"Welcome to #…\" or \"No messages yet\"), the topic and a line. `EmptyStateBlock` (44 px disc) with the topic in `description`; its last line (1375, \"No messages yet. Say hello…\") goes with it, so `empty-text-line` skips that line. [Cards](cards.md) hands it here." },
    { "file": "plugins/team-chat/app/BotPanel.tsx", "symbol": "permissions, private results, facts", "lines": [478, 841, 931], "note": "\"Checking permissions…\", \"Checking private results…\" and \"Checking facts…\" in a bare `<p>`, shown at once, in a ternary with the failure (\"Bot access unavailable.\"). `DelayedLoading` for the wait; the failure becomes its own line or `LoadError`." },
    { "file": "plugins/account-usage/components/usage-footer.tsx", "symbol": "popover header subtitle", "lines": [1367], "note": "A bare `\"Loading…\"` subtitle in the usage popover header, shown at once. Render nothing until the first reading arrives, or put the word behind `DelayedLoading`." },
    { "file": "standalone-plugins/branch-tree/app.tsx", "symbol": "empty chat list", "lines": [720], "note": "\"Your chats will appear here.\" when the list is ready but empty. `EmptyState`." },
    { "file": "standalone-plugins/canvas/components/project.tsx", "symbol": "outline pane", "lines": [2602], "note": "\"Choose a section in Contents to read it here.\" centred over the outline pane, and \"Opening section…\" shown at once in the same `<p>`. `EmptyState` for the hint, `DelayedLoading` for the wait." },
    { "file": "standalone-plugins/canvas/components/view-only.tsx", "symbol": "CanvasUnavailable, ItemUnavailable", "lines": [15, 29], "note": "`grid h-full place-content-center … text-center` sections with a title, a line and a Back button. `EmptyStateBlock` with the button in `actions`." },
    { "file": "standalone-plugins/canvas/components/editor.tsx", "symbol": "inspector no selection", "lines": [161], "note": "\"Select a module or an island title on the board to inspect or edit it.\" filling the inspector. `EmptyState`; its `text-[13px]` goes." },
    { "file": "standalone-plugins/glance/components/card.tsx", "symbol": "evidence detail: excerpt unavailable, not linked", "lines": [177, 188], "note": "\"Output excerpt unavailable.\" and \"Not linked\", beside \"No text output.\" (179, counted by `empty-text-inline`). The same empty line." },
    { "file": "standalone-plugins/local-voice/app.tsx", "symbol": "Checking the speech model", "lines": [256], "note": "`<p role=\"status\">` shown as soon as the status is `null`. `DelayedLoading` inside the status element." },
    { "file": "standalone-plugins/stats/components/stats-fabric.tsx", "symbol": "empty facet slot bar", "lines": [76], "note": "The `SkeletonBar` copy drawn in empty facet slots while the report is `null`, with no delay. `<Skeleton aria-hidden className=\"mt-1 h-2 w-3/5\" />` inside `DelayedLoading`." },
    { "file": "standalone-plugins/smart-queues/app.tsx", "symbol": "empty route list", "lines": [42], "note": "\"Routes appear here when messages queue behind a busy chat.\" when there are no jobs. `EmptyState`." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**267 matching lines in 158 files** (app 56 · plugins 96 · standalone plugins 114 · other packages 1), plus 45 listed by hand.

### `empty-text-line` — 65 lines in 52 files

JSX text on its own line that starts with an empty-state phrase. The element around it is the site. `No agents installed` (`MachinesSettingsSection.tsx:343`) is a link, skipped. Team Chat's "No messages yet. Say hello…" (`ChannelTimeline.tsx:1375`) is the last line of the welcome card listed by hand at 1357, skipped so the card counts once.

| File | Lines |
| --- | --- |
| [apps/app/src/components/git-diff/DiffReview.tsx](../../../apps/app/src/components/git-diff/DiffReview.tsx) | 820 |
| [apps/app/src/components/git-diff/GitDiffCardBody.tsx](../../../apps/app/src/components/git-diff/GitDiffCardBody.tsx) | 754, 877 |
| [apps/app/src/components/machines/MachineAccessPermissions.tsx](../../../apps/app/src/components/machines/MachineAccessPermissions.tsx) | 437 |
| [apps/app/src/components/machines/MoveServerDialog.tsx](../../../apps/app/src/components/machines/MoveServerDialog.tsx) | 424 |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | 1925 |
| [apps/app/src/components/onboarding/RecommendedSkillsStep.tsx](../../../apps/app/src/components/onboarding/RecommendedSkillsStep.tsx) | 367 |
| [apps/app/src/components/pickers/ModelPickerMatrix.tsx](../../../apps/app/src/components/pickers/ModelPickerMatrix.tsx) | 474 |
| [apps/app/src/components/plugin/management/PluginBrowseControls.tsx](../../../apps/app/src/components/plugin/management/PluginBrowseControls.tsx) | 563 |
| [apps/app/src/components/promptbox/banner/QueuedMessageStartOnMenu.tsx](../../../apps/app/src/components/promptbox/banner/QueuedMessageStartOnMenu.tsx) | 106 |
| [apps/app/src/components/promptbox/dock/NewChatDock.tsx](../../../apps/app/src/components/promptbox/dock/NewChatDock.tsx) | 718 |
| [apps/app/src/components/settings/BrowserCookieSyncSettings.tsx](../../../apps/app/src/components/settings/BrowserCookieSyncSettings.tsx) | 302 |
| [apps/app/src/components/settings/BrowserSettingsSection.tsx](../../../apps/app/src/components/settings/BrowserSettingsSection.tsx) | 292 |
| [apps/app/src/components/settings/GitHubAppSettingsSection.tsx](../../../apps/app/src/components/settings/GitHubAppSettingsSection.tsx) | 413 |
| [apps/app/src/components/settings/ModelPickerSettings.tsx](../../../apps/app/src/components/settings/ModelPickerSettings.tsx) | 736 |
| [apps/app/src/components/settings/ProjectsSettingsSection.tsx](../../../apps/app/src/components/settings/ProjectsSettingsSection.tsx) | 352 |
| [apps/app/src/components/settings/ProvidersSettingsSection.tsx](../../../apps/app/src/components/settings/ProvidersSettingsSection.tsx) | 396 |
| [apps/app/src/components/settings/TeamSettingsPage.tsx](../../../apps/app/src/components/settings/TeamSettingsPage.tsx) | 925 |
| [apps/app/src/components/sharing/SharePopover.tsx](../../../apps/app/src/components/sharing/SharePopover.tsx) | 798, 802, 825 |
| [apps/app/src/components/thread/ThreadContinueControl.tsx](../../../apps/app/src/components/thread/ThreadContinueControl.tsx) | 609 |
| [apps/app/src/components/thread/timeline/ThreadTimelineSurface.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineSurface.tsx) | 357 |
| [apps/app/src/components/thread/timeline/TimelineFileDiffBlock.tsx](../../../apps/app/src/components/thread/timeline/TimelineFileDiffBlock.tsx) | 120 |
| [apps/app/src/views/ProjectDetailSettingsView.tsx](../../../apps/app/src/views/ProjectDetailSettingsView.tsx) | 454 |
| [apps/app/src/views/thread-detail/ThreadDetailInspectorBody.tsx](../../../apps/app/src/views/thread-detail/ThreadDetailInspectorBody.tsx) | 102 |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | 2019, 2454 |
| [plugins/account-usage/components/speed-allowance.tsx](../../../plugins/account-usage/components/speed-allowance.tsx) | 192, 391 |
| [plugins/concurrency-limit/app.tsx](../../../plugins/concurrency-limit/app.tsx) | 396 |
| [plugins/connect/paired-devices.tsx](../../../plugins/connect/paired-devices.tsx) | 56 |
| [plugins/keep-awake/app.tsx](../../../plugins/keep-awake/app.tsx) | 366 |
| [plugins/memory/bot-learning-history.tsx](../../../plugins/memory/bot-learning-history.tsx) | 786 |
| [plugins/memory/bot-remember.tsx](../../../plugins/memory/bot-remember.tsx) | 328 |
| [plugins/provider-acp-next/app.tsx](../../../plugins/provider-acp-next/app.tsx) | 302 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 967, 1458, 2369, 3105 |
| [plugins/storage-retention/housekeeping-panel.tsx](../../../plugins/storage-retention/housekeeping-panel.tsx) | 251, 317 |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | 1187, 1920 |
| [plugins/tasks/views/detail/rail.tsx](../../../plugins/tasks/views/detail/rail.tsx) | 721 |
| [plugins/tasks/views/manage/manage-panel.tsx](../../../plugins/tasks/views/manage/manage-panel.tsx) | 794 |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | 1413, 1677 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 1317, 1493, 1497 |
| [plugins/team-chat/app/SearchModal.tsx](../../../plugins/team-chat/app/SearchModal.tsx) | 364 |
| [plugins/team-chat/app/ThreadPane.tsx](../../../plugins/team-chat/app/ThreadPane.tsx) | 374 |
| [plugins/team-chat/app/ThreadsView.tsx](../../../plugins/team-chat/app/ThreadsView.tsx) | 77 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 3289 |
| [standalone-plugins/chat-topics/components/task-overview.tsx](../../../standalone-plugins/chat-topics/components/task-overview.tsx) | 290 |
| [standalone-plugins/decisions/app.tsx](../../../standalone-plugins/decisions/app.tsx) | 100 |
| [standalone-plugins/self-improvement/app.tsx](../../../standalone-plugins/self-improvement/app.tsx) | 826 |
| [standalone-plugins/state-machines/src/ui/attention/TriageDeck.tsx](../../../standalone-plugins/state-machines/src/ui/attention/TriageDeck.tsx) | 338 |
| [standalone-plugins/state-machines/src/ui/inspector/GuardBuilder.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/GuardBuilder.tsx) | 197 |
| [standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx) | 239 |
| [standalone-plugins/state-machines/src/ui/screens/MachineSettings.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachineSettings.tsx) | 118 |
| [standalone-plugins/stats/components/stats-overview.tsx](../../../standalone-plugins/stats/components/stats-overview.tsx) | 182 |
| [standalone-plugins/stats/components/stats-speed.tsx](../../../standalone-plugins/stats/components/stats-speed.tsx) | 180 |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | 1586 |

### `empty-text-inline` — 68 lines in 49 files

A `<p>` or `<div>` on one line whose text is an empty-state phrase. `No skills assigned.` (`plugins/automations/bot-home.tsx:434`) is a value beside "Assigned skills", skipped.

| File | Lines |
| --- | --- |
| [apps/app/src/components/settings/MachinesSettingsSection.tsx](../../../apps/app/src/components/settings/MachinesSettingsSection.tsx) | 1121 |
| [apps/app/src/components/settings/ModelPickerSettings.tsx](../../../apps/app/src/components/settings/ModelPickerSettings.tsx) | 785 |
| [plugins/automations/bot-home-picker.tsx](../../../plugins/automations/bot-home-picker.tsx) | 246 |
| [plugins/automations/bot-home.tsx](../../../plugins/automations/bot-home.tsx) | 463 |
| [plugins/automations/bot-profiles.tsx](../../../plugins/automations/bot-profiles.tsx) | 911 |
| [plugins/automations/src/bot-access-review.tsx](../../../plugins/automations/src/bot-access-review.tsx) | 150, 727 |
| [plugins/automations/src/bot-suggestion-inbox.tsx](../../../plugins/automations/src/bot-suggestion-inbox.tsx) | 334, 443 |
| [plugins/automations/src/discovery/review.tsx](../../../plugins/automations/src/discovery/review.tsx) | 172 |
| [plugins/automations/src/luna-brief.tsx](../../../plugins/automations/src/luna-brief.tsx) | 310 |
| [plugins/automations/src/recipe-chooser.tsx](../../../plugins/automations/src/recipe-chooser.tsx) | 124, 134, 1145 |
| [plugins/memory/bot-knowledge-panel.tsx](../../../plugins/memory/bot-knowledge-panel.tsx) | 172 |
| [plugins/memory/bot-remember.tsx](../../../plugins/memory/bot-remember.tsx) | 165 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 2339 |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | 1935, 2033 |
| [plugins/storage-retention/src/worktrees/sidebar-details.tsx](../../../plugins/storage-retention/src/worktrees/sidebar-details.tsx) | 242 |
| [plugins/tasks/views/activity/task-activity.tsx](../../../plugins/tasks/views/activity/task-activity.tsx) | 759 |
| [plugins/tasks/views/work/publication.tsx](../../../plugins/tasks/views/work/publication.tsx) | 601, 1020 |
| [plugins/team-chat/app/BotPanel.tsx](../../../plugins/team-chat/app/BotPanel.tsx) | 366, 527 |
| [plugins/workflows/src/worker-history.tsx](../../../plugins/workflows/src/worker-history.tsx) | 288 |
| [standalone-plugins/canvas/components/bound-module.tsx](../../../standalone-plugins/canvas/components/bound-module.tsx) | 171, 197 |
| [standalone-plugins/canvas/components/canvas-sidebar.tsx](../../../standalone-plugins/canvas/components/canvas-sidebar.tsx) | 167 |
| [standalone-plugins/canvas/components/editor.tsx](../../../standalone-plugins/canvas/components/editor.tsx) | 538 |
| [standalone-plugins/canvas/components/item-share.tsx](../../../standalone-plugins/canvas/components/item-share.tsx) | 1036, 1158 |
| [standalone-plugins/canvas/components/overview.tsx](../../../standalone-plugins/canvas/components/overview.tsx) | 479 |
| [standalone-plugins/canvas/components/project-return.tsx](../../../standalone-plugins/canvas/components/project-return.tsx) | 139 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 3507 |
| [standalone-plugins/chat-groups/app.tsx](../../../standalone-plugins/chat-groups/app.tsx) | 885 |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | 1540, 1551 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 3421 |
| [standalone-plugins/chime/app.tsx](../../../standalone-plugins/chime/app.tsx) | 483 |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | 159 |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 1197 |
| [standalone-plugins/skill-discovery/curated-browser.tsx](../../../standalone-plugins/skill-discovery/curated-browser.tsx) | 558 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 1876, 1879 |
| [standalone-plugins/skill-discovery/marketplace-page.tsx](../../../standalone-plugins/skill-discovery/marketplace-page.tsx) | 332 |
| [standalone-plugins/skill-discovery/prompt-browser.tsx](../../../standalone-plugins/skill-discovery/prompt-browser.tsx) | 291 |
| [standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx](../../../standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx) | 231 |
| [standalone-plugins/state-machines/src/ui/inspector/DraftOverview.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/DraftOverview.tsx) | 164 |
| [standalone-plugins/state-machines/src/ui/inspector/GuardBuilder.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/GuardBuilder.tsx) | 435 |
| [standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx) | 262, 349, 403, 506, 1330 |
| [standalone-plugins/state-machines/src/ui/instance/LiveInspector.tsx](../../../standalone-plugins/state-machines/src/ui/instance/LiveInspector.tsx) | 459 |
| [standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx](../../../standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx) | 319 |
| [standalone-plugins/state-machines/src/ui/outline/Outline.tsx](../../../standalone-plugins/state-machines/src/ui/outline/Outline.tsx) | 331 |
| [standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx](../../../standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx) | 53, 350 |
| [standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx) | 719 |
| [standalone-plugins/state-machines/src/ui/screens/MachineSettings.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachineSettings.tsx) | 65, 88, 176 |
| [standalone-plugins/workspace-github/components/private-checks.tsx](../../../standalone-plugins/workspace-github/components/private-checks.tsx) | 99 |
| [standalone-plugins/workspace-github/components/review-browser.tsx](../../../standalone-plugins/workspace-github/components/review-browser.tsx) | 524 |
| [standalone-plugins/workspace-github/components/review-workspace.tsx](../../../standalone-plugins/workspace-github/components/review-workspace.tsx) | 321, 327 |

### `empty-text-match` — 4 lines in 4 files

A search miss that quotes the query (`No shortcuts match “{search}”.`, `Nothing matches “{search}”.`), which the two rules above miss because of the brace. `EmptyState` with a template literal. `CommandPaletteBody.tsx` is counted once, by its centred block.

| File | Lines |
| --- | --- |
| [apps/app/src/components/settings/KeyboardSettingsSection.tsx](../../../apps/app/src/components/settings/KeyboardSettingsSection.tsx) | 722 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 3253 |
| [standalone-plugins/canvas/components/share.tsx](../../../standalone-plugins/canvas/components/share.tsx) | 280 |
| [standalone-plugins/skill-discovery/pack-explorer.tsx](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | 161 |

### `centred-block` — 5 lines in 4 files

A centred column with an icon, a title and a line, built by hand. `EmptyStateBlock`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/commands/CommandPaletteBody.tsx](../../../apps/app/src/components/commands/CommandPaletteBody.tsx) | 535 |
| [plugins/prompt-library/app.tsx](../../../plugins/prompt-library/app.tsx) | 1022 |
| [plugins/provider-acp-next/app.tsx](../../../plugins/provider-acp-next/app.tsx) | 306 |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | 936, 961 |

### `disc-copy` — 2 lines in 2 files

The 44 px disc of `EmptyStateBlock`, copied by hand. Tidy's copy is counted once, by its dashed box.

| File | Lines |
| --- | --- |
| [plugins/pdf-preview/app.tsx](../../../plugins/pdf-preview/app.tsx) | 75 |
| [standalone-plugins/workspace-github/components/empty-state.tsx](../../../standalone-plugins/workspace-github/components/empty-state.tsx) | 15 |

### `dashed-box` — 12 lines in 11 files

A dashed box around empty text or a block. `EmptyStatePanel`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | 903 |
| [apps/app/src/components/plugin/management/InstalledPluginsTab.tsx](../../../apps/app/src/components/plugin/management/InstalledPluginsTab.tsx) | 55 |
| [packages/templates/src/plugin-scaffold.ts](../../../packages/templates/src/plugin-scaffold.ts) | 657 |
| [plugins/memory/app.tsx](../../../plugins/memory/app.tsx) | 493 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 1103 |
| [plugins/tasks/views/manage/preset-list.tsx](../../../plugins/tasks/views/manage/preset-list.tsx) | 33 |
| [standalone-plugins/decisions/app.tsx](../../../standalone-plugins/decisions/app.tsx) | 81, 99 |
| [standalone-plugins/glance/components/dev-servers.tsx](../../../standalone-plugins/glance/components/dev-servers.tsx) | 990 |
| [standalone-plugins/glance/components/page.tsx](../../../standalone-plugins/glance/components/page.tsx) | 170 |
| [standalone-plugins/leftover-processes/components/panel.tsx](../../../standalone-plugins/leftover-processes/components/panel.tsx) | 628 |
| [standalone-plugins/tidy/app.tsx](../../../standalone-plugins/tidy/app.tsx) | 265 |

### `loading-text` — 62 lines in 53 files

Loading text shown the moment data is missing. Put it behind `DelayedLoading`, or replace it with `Skeleton` blocks. The words of a spinner line (`image-lightbox.tsx:324`, `plugins/pdf-preview/app.tsx:107`, `plugins/prompt-library/app.tsx:1018`) are skipped: [Spinners](spinners.md) owns those lines.

| File | Lines |
| --- | --- |
| [apps/app/src/components/git-diff/DiffReview.tsx](../../../apps/app/src/components/git-diff/DiffReview.tsx) | 179 |
| [apps/app/src/components/git-diff/GitDiffCardBody.tsx](../../../apps/app/src/components/git-diff/GitDiffCardBody.tsx) | 1077 |
| [apps/app/src/components/machines/MachineAccessPermissions.tsx](../../../apps/app/src/components/machines/MachineAccessPermissions.tsx) | 409 |
| [apps/app/src/components/onboarding/RecommendedSkillsStep.tsx](../../../apps/app/src/components/onboarding/RecommendedSkillsStep.tsx) | 359 |
| [apps/app/src/components/project/ProjectRepositories.tsx](../../../apps/app/src/components/project/ProjectRepositories.tsx) | 89 |
| [apps/app/src/components/promptbox/dock/NewChatDock.tsx](../../../apps/app/src/components/promptbox/dock/NewChatDock.tsx) | 674, 1051 |
| [apps/app/src/components/settings/BrowserSettingsSection.tsx](../../../apps/app/src/components/settings/BrowserSettingsSection.tsx) | 287 |
| [apps/app/src/components/settings/CapabilityInventory.tsx](../../../apps/app/src/components/settings/CapabilityInventory.tsx) | 235 |
| [apps/app/src/components/settings/ModelPickerSettings.tsx](../../../apps/app/src/components/settings/ModelPickerSettings.tsx) | 721 |
| [apps/app/src/components/settings/ProjectsSettingsSection.tsx](../../../apps/app/src/components/settings/ProjectsSettingsSection.tsx) | 349 |
| [apps/app/src/components/settings/ProvidersSettingsSection.tsx](../../../apps/app/src/components/settings/ProvidersSettingsSection.tsx) | 393 |
| [apps/app/src/components/settings/TeamSettingsPage.tsx](../../../apps/app/src/components/settings/TeamSettingsPage.tsx) | 445, 838 |
| [apps/app/src/components/settings/UsagePrivacyControls.tsx](../../../apps/app/src/components/settings/UsagePrivacyControls.tsx) | 172 |
| [apps/app/src/components/sharing/SharePopover.tsx](../../../apps/app/src/components/sharing/SharePopover.tsx) | 817 |
| [apps/app/src/components/sharing/ThreadCommentsPanel.tsx](../../../apps/app/src/components/sharing/ThreadCommentsPanel.tsx) | 265 |
| [apps/app/src/components/thread/timeline/ThreadTimelinePanelContent.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelinePanelContent.tsx) | 165 |
| [apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx) | 1857, 1920 |
| [apps/app/src/views/NeedsYouPage.tsx](../../../apps/app/src/views/NeedsYouPage.tsx) | 345 |
| [apps/app/src/views/ProjectDetailSettingsView.tsx](../../../apps/app/src/views/ProjectDetailSettingsView.tsx) | 356, 527 |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | 2014 |
| [plugins/account-usage/components/speed-allowance.tsx](../../../plugins/account-usage/components/speed-allowance.tsx) | 186 |
| [plugins/automations/bot-profiles.tsx](../../../plugins/automations/bot-profiles.tsx) | 126 |
| [plugins/automations/bots-sidebar.tsx](../../../plugins/automations/bots-sidebar.tsx) | 183 |
| [plugins/automations/src/bot-access-review.tsx](../../../plugins/automations/src/bot-access-review.tsx) | 235 |
| [plugins/chat-importer/src/ui/LiveTranscript.tsx](../../../plugins/chat-importer/src/ui/LiveTranscript.tsx) | 217 |
| [plugins/composer-predictions/app.tsx](../../../plugins/composer-predictions/app.tsx) | 674 |
| [plugins/connect/app.tsx](../../../plugins/connect/app.tsx) | 1764 |
| [plugins/connect/paired-devices.tsx](../../../plugins/connect/paired-devices.tsx) | 48 |
| [plugins/environment-modal-sandbox/app.tsx](../../../plugins/environment-modal-sandbox/app.tsx) | 270 |
| [plugins/monaco-editor/components/FileTreePanel.tsx](../../../plugins/monaco-editor/components/FileTreePanel.tsx) | 205 |
| [plugins/omnyo-account/app.tsx](../../../plugins/omnyo-account/app.tsx) | 746 |
| [plugins/storage-retention/managed-panel.tsx](../../../plugins/storage-retention/managed-panel.tsx) | 351 |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | 2006, 2036 |
| [plugins/tasks/views/work/milestone-dialog.tsx](../../../plugins/tasks/views/work/milestone-dialog.tsx) | 127 |
| [standalone-plugins/chat-topics/components/decision-inbox.tsx](../../../standalone-plugins/chat-topics/components/decision-inbox.tsx) | 222, 353 |
| [standalone-plugins/chat-topics/components/inbox-sidebar.tsx](../../../standalone-plugins/chat-topics/components/inbox-sidebar.tsx) | 95 |
| [standalone-plugins/chime/app.tsx](../../../standalone-plugins/chime/app.tsx) | 241 |
| [standalone-plugins/decisions/app.tsx](../../../standalone-plugins/decisions/app.tsx) | 82 |
| [standalone-plugins/glance/components/page.tsx](../../../standalone-plugins/glance/components/page.tsx) | 165 |
| [standalone-plugins/pursue/plan-settings.tsx](../../../standalone-plugins/pursue/plan-settings.tsx) | 55 |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 1150 |
| [standalone-plugins/self-improvement/app.tsx](../../../standalone-plugins/self-improvement/app.tsx) | 516, 823 |
| [standalone-plugins/sentry/app.tsx](../../../standalone-plugins/sentry/app.tsx) | 76 |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | 390 |
| [standalone-plugins/skill-discovery/curated-browser.tsx](../../../standalone-plugins/skill-discovery/curated-browser.tsx) | 473 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 364, 1807 |
| [standalone-plugins/skill-discovery/marketplace-page.tsx](../../../standalone-plugins/skill-discovery/marketplace-page.tsx) | 302 |
| [standalone-plugins/skill-discovery/pack-explorer.tsx](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | 627 |
| [standalone-plugins/skill-discovery/skill-inspector.tsx](../../../standalone-plugins/skill-discovery/skill-inspector.tsx) | 305, 379 |
| [standalone-plugins/smart-queues/app.tsx](../../../standalone-plugins/smart-queues/app.tsx) | 26 |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | 1006 |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | 1156 |
| [standalone-plugins/workspace-github/components/review-workspace.tsx](../../../standalone-plugins/workspace-github/components/review-workspace.tsx) | 326 |

### `loading-text-ternary` — 4 lines in 4 files

Loading text as the last branch of a ternary inside a status line (`: "Loading chats…"`, `{error ?? "Loading limits…"}`), shown at once. Same change as above. Sentry's `Loading issues…` subtitle is a header value, skipped.

| File | Lines |
| --- | --- |
| [plugins/concurrency-limit/app.tsx](../../../plugins/concurrency-limit/app.tsx) | 327 |
| [standalone-plugins/branch-tree/app.tsx](../../../standalone-plugins/branch-tree/app.tsx) | 716 |
| [standalone-plugins/chat-groups/app.tsx](../../../standalone-plugins/chat-groups/app.tsx) | 882 |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | 1513 |

### `checking-text` — 23 lines in 20 files

The same wait spelled "Checking …" or "Opening …" in a one-line `<p>`, usually an early return while the data is missing (`<p role="status">Checking bot access…</p>`). Put it behind `DelayedLoading`. Multi-line and ternary forms are listed by hand; a "Checking…" label inside a button is Button's busy state.

| File | Lines |
| --- | --- |
| [apps/app/src/components/settings/BotAccessSettingsPage.tsx](../../../apps/app/src/components/settings/BotAccessSettingsPage.tsx) | 389 |
| [plugins/automations/bot-home-picker.tsx](../../../plugins/automations/bot-home-picker.tsx) | 243 |
| [plugins/automations/bot-home.tsx](../../../plugins/automations/bot-home.tsx) | 276 |
| [plugins/automations/src/bot-access-review.tsx](../../../plugins/automations/src/bot-access-review.tsx) | 148 |
| [plugins/automations/src/bot-connector-reply.tsx](../../../plugins/automations/src/bot-connector-reply.tsx) | 425 |
| [plugins/automations/src/bot-event-rule.tsx](../../../plugins/automations/src/bot-event-rule.tsx) | 312 |
| [plugins/automations/src/bot-handoff-panel.tsx](../../../plugins/automations/src/bot-handoff-panel.tsx) | 274 |
| [plugins/automations/src/bot-suggestion-inbox.tsx](../../../plugins/automations/src/bot-suggestion-inbox.tsx) | 319, 438 |
| [plugins/automations/src/bot-webhook-panel.tsx](../../../plugins/automations/src/bot-webhook-panel.tsx) | 213 |
| [plugins/automations/src/connector-panel.tsx](../../../plugins/automations/src/connector-panel.tsx) | 152 |
| [plugins/automations/src/discovery/panel.tsx](../../../plugins/automations/src/discovery/panel.tsx) | 78 |
| [plugins/automations/src/luna-routing-panel.tsx](../../../plugins/automations/src/luna-routing-panel.tsx) | 184 |
| [plugins/automations/src/recipe-chooser.tsx](../../../plugins/automations/src/recipe-chooser.tsx) | 703 |
| [plugins/memory/bot-knowledge-panel.tsx](../../../plugins/memory/bot-knowledge-panel.tsx) | 121 |
| [plugins/memory/bot-knowledge-workspace.tsx](../../../plugins/memory/bot-knowledge-workspace.tsx) | 129, 170 |
| [plugins/memory/bot-remember.tsx](../../../plugins/memory/bot-remember.tsx) | 148 |
| [plugins/tasks/views/work/linked-linear-review.tsx](../../../plugins/tasks/views/work/linked-linear-review.tsx) | 119 |
| [standalone-plugins/sentry/src/ui/settings-summary.tsx](../../../standalone-plugins/sentry/src/ui/settings-summary.tsx) | 41 |
| [standalone-plugins/workspace-github/components/investigation-entry.tsx](../../../standalone-plugins/workspace-github/components/investigation-entry.tsx) | 109 |
| [standalone-plugins/workspace-github/components/item-actions.tsx](../../../standalone-plugins/workspace-github/components/item-actions.tsx) | 275, 492 |

### `css-empty-skeleton` — 22 lines in 11 files

Plugin CSS for an empty state or a skeleton. Delete it with the markup that uses it.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 381, 614, 978 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 791 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 551, 1240, 1659, 1689 |
| [standalone-plugins/chat-topics/decision-inbox.css](../../../standalone-plugins/chat-topics/decision-inbox.css) | 436, 553 |
| [standalone-plugins/chat-topics/task-manager.css](../../../standalone-plugins/chat-topics/task-manager.css) | 95, 222 |
| [standalone-plugins/report-bug/app.css](../../../standalone-plugins/report-bug/app.css) | 21, 61 |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 438 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 246, 752, 1585 |
| [standalone-plugins/state-machines/src/styles/chrome.css](../../../standalone-plugins/state-machines/src/styles/chrome.css) | 453 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 358, 1298 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 713 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/stats/components/stats-skeleton.tsx](../../../standalone-plugins/stats/components/stats-skeleton.tsx) | `StatsSkeleton, SkeletonBar, disabled select placeholder`, lines 26 | Bars drawn without `Skeleton`, disabled `<select>` placeholders (line 26, one per speed filter), no `DelayedLoading`. Each `<select>` becomes a `Skeleton` block the size of the real field; [Selects](selects.md) excludes the file and points here. |
| [plugins/chat-importer/src/ui/ChatImportPanel.tsx](../../../plugins/chat-importer/src/ui/ChatImportPanel.tsx) | `LoadingRows (217)` | Shared `Skeleton` shown at once. Wrap in `DelayedLoading`; `role="status"` outside. |
| [plugins/team-chat/app/load-state.tsx](../../../plugins/team-chat/app/load-state.tsx) | `MessageRowsSkeleton, ThreadCardsSkeleton, ConversationRowsSkeleton, PinnedMessagesSkeleton, SearchResultsSkeleton, ImportFormSkeleton` | Six shared-`Skeleton` compositions, all shown at once (`app.tsx:810`, `:1670`, `ThreadPane.tsx:338`, `:371`, `ChatSidebar.tsx:1042`, `:1254`, `SearchModal.tsx:361`, `ThreadsView.tsx:74`, `SlackImportView.tsx:872`, `:1039`). Add the delay inside each. |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | `owner gate card (880)` | "Workspace owner required" in a centred card. `EmptyStateBlock` with the same title and description; [Cards](cards.md) hands it here. |
| [plugins/tasks/views/work/loading.tsx](../../../plugins/tasks/views/work/loading.tsx) | `WorkListSkeleton (4), WorkInspectorSkeleton (34)` | Shared `Skeleton` shown at once by `views/work/page.tsx:776` and `views/work/view.tsx:407`, `:467`. Add the delay inside each. |
| [standalone-plugins/canvas/components/loading-skeleton.tsx](../../../standalone-plugins/canvas/components/loading-skeleton.tsx) | `CanvasLoadingSkeleton (14)` | Shared `Skeleton` shown at once, rendered in 15 places. Add the delay inside, keep `role="status"` outside it. |
| [plugins/provider-acp-next/app.tsx](../../../plugins/provider-acp-next/app.tsx) | `RegistrySkeleton (143)` | Shared `Skeleton` shown at once. Wrap in `DelayedLoading`. |
| [apps/app/src/components/pickers/PickerEmptyState.tsx](../../../apps/app/src/components/pickers/PickerEmptyState.tsx) | `PickerEmptyState (15)` | App-local empty column used by six pickers. Needs a compact `EmptyStateBlock` size first (see When the parts are not enough). |
| [plugins/automations/detail-view.tsx](../../../plugins/automations/detail-view.tsx) | `runs empty (1023)` | Centred "No runs yet." with a Run button. `EmptyStatePanel` or `EmptyStateBlock title="No runs yet"` with the button in `actions`. |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | `vault load error (2460)` | Whole panel: "Could not load vaults" and Retry. `EmptyStateBlock tone="error"` in a `role="alert"` wrapper. |
| [apps/app/src/components/sharing/ThreadCommentsPanel.tsx](../../../apps/app/src/components/sharing/ThreadCommentsPanel.tsx) | `no comments (282)` | Ternary empty line ("No comments yet. Leave a note for teammates."). `EmptyState` or `EmptyStatePanel`. |
| [plugins/environment-git-worktree/app.tsx](../../../plugins/environment-git-worktree/app.tsx) | `branch and worktree lists (482, 492)` | Ternary empty and loading lines in a picker. `EmptyState`; the loading branch goes behind `DelayedLoading`. |
| [plugins/environment-project-checkout/app.tsx](../../../plugins/environment-project-checkout/app.tsx) | `branch list (653)` | Same as the worktree picker: ternary empty and loading lines. `EmptyState`, loading behind `DelayedLoading`. |
| [plugins/storage-retention/managed-panel.tsx](../../../plugins/storage-retention/managed-panel.tsx) | `no allocations (540)` | Ternary empty line in a section. `EmptyStatePanel`. |
| [standalone-plugins/canvas/components/item-share.tsx](../../../standalone-plugins/canvas/components/item-share.tsx) | `no teammates (486)` | Ternary empty line in the share popover. `EmptyState`. |
| [plugins/tasks/views/manage/manage-panel.tsx](../../../plugins/tasks/views/manage/manage-panel.tsx) | `no projects (157)` | Ternary empty line ("No projects yet."). `EmptyStatePanel`. |
| [plugins/keep-awake/app.tsx](../../../plugins/keep-awake/app.tsx) | `Loading machines (202)` | Shared `Skeleton` shown at once. Wrap in `DelayedLoading`; `role="status"` outside. |
| [plugins/memory/app.tsx](../../../plugins/memory/app.tsx) | `Loading memories (469)` | Shared `Skeleton` shown at once. Wrap in `DelayedLoading`. |
| [plugins/inline-vis/app.tsx](../../../plugins/inline-vis/app.tsx) | `document loading (800)` | Shared `Skeleton` shown at once. Wrap in `DelayedLoading`; add `aria-hidden` to each block. |
| [plugins/provider-usage/settings.tsx](../../../plugins/provider-usage/settings.tsx) | `UsageWindowsSkeleton (152)` | Shared `Skeleton` composition shown at once. Add the delay inside. |
| [plugins/browser-automation/app.tsx](../../../plugins/browser-automation/app.tsx) | `browser preview loading (240)` | Full-size `Skeleton` shown at once. Wrap in `DelayedLoading`. |
| [plugins/tasks/shell/app-shell.tsx](../../../plugins/tasks/shell/app-shell.tsx) | `project scope loading (296)` | `Skeleton` shown at once with no status. Wrap in `DelayedLoading` inside a `role="status"` element. |
| [plugins/tasks/views/embed/index.tsx](../../../plugins/tasks/views/embed/index.tsx) | `task card loading (175)` | `Skeleton` shown at once. Wrap in `DelayedLoading`. |
| [plugins/tasks/views/work/slip.tsx](../../../plugins/tasks/views/work/slip.tsx) | `WorkSlipSkeleton (449)` | Composition shown at once by `board.tsx:621`. Add the delay inside. |
| [plugins/tasks/views/work/sidebar.tsx](../../../plugins/tasks/views/work/sidebar.tsx) | `count (442), projects (472)` | `Skeleton` shown at once. Wrap each in `DelayedLoading`. |
| [plugins/tasks/views/work/rail.tsx](../../../plugins/tasks/views/work/rail.tsx) | `lane counts (229, 462)` | Count placeholders shown at once. Wrap in `DelayedLoading`. |
| [standalone-plugins/canvas/components/share.tsx](../../../standalone-plugins/canvas/components/share.tsx) | `audience loading (514)` | `Skeleton` shown at once beside an `sr-only` label. Wrap the block in `DelayedLoading`; keep the status outside. |
| [plugins/pdf-preview/app.tsx](../../../plugins/pdf-preview/app.tsx) | `error block Try again`, lines 86 | The hand-made primary "Try again" in the whole-panel error block whose disc `disc-copy` counts at line 75. It becomes `actions={<Button size="sm" onClick={retry}>…</Button>}` on `EmptyStateBlock tone="error"` (see Disc copy); [Buttons](buttons.md) hands it here. |
| [apps/app/src/components/dialogs/ProjectPathDialog.tsx](../../../apps/app/src/components/dialogs/ProjectPathDialog.tsx) | `every machine offline`, lines 495 | "Every machine is offline. Bring one online to browse its folders." centred in a plain bordered box. `EmptyStatePanel`. |
| [apps/app/src/components/commands/ThreadSearchPalettePlaceholder.tsx](../../../apps/app/src/components/commands/ThreadSearchPalettePlaceholder.tsx) | `PaletteStatusMessage`, lines 23 | Local centred paragraph for the thread palette's empty, hint and loading text. `EmptyState` for the empty and hint text; delete it (see Local empty component). |
| [apps/app/src/components/commands/ThreadSearchPaletteMode.tsx](../../../apps/app/src/components/commands/ThreadSearchPaletteMode.tsx) | `Loading threads, Searching threads`, lines 485 | Loading words shown at once through `PaletteStatusMessage` (line 655). `ListLoadingPlaceholder` inside `DelayedLoading`. |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | `agent rows, project scan rows, OnboardingPluginSections`, lines 631, 878, 1188 | Loading rows drawn with `bg-state-hover` tiles and bars while `agents === null` (631), while the scan runs (878) and while `sections === null` (1188). `Skeleton` at the same sizes inside `DelayedLoading`. |
| [apps/app/src/components/onboarding/RecommendedSkillsStep.tsx](../../../apps/app/src/components/onboarding/RecommendedSkillsStep.tsx) | `skills check rows`, lines 85 | Bars drawn while `checking` is true. `Skeleton` inside `DelayedLoading`. |
| [apps/app/src/components/onboarding/OnboardingGate.tsx](../../../apps/app/src/components/onboarding/OnboardingGate.tsx) | `OnboardingLoading`, lines 39 | Full-screen "Opening Omnyo…" status shown at once. Keep `role="status"` outside and the words inside `DelayedLoading`. |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | `empty channel card`, lines 1357 | The welcome card of a channel with no messages: a 36 px disc, a title ("Welcome to #…" or "No messages yet"), the topic and a line. `EmptyStateBlock` (44 px disc) with the topic in `description`; its last line (1375, "No messages yet. Say hello…") goes with it, so `empty-text-line` skips that line. [Cards](cards.md) hands it here. |
| [plugins/team-chat/app/BotPanel.tsx](../../../plugins/team-chat/app/BotPanel.tsx) | `permissions, private results, facts`, lines 478, 841, 931 | "Checking permissions…", "Checking private results…" and "Checking facts…" in a bare `<p>`, shown at once, in a ternary with the failure ("Bot access unavailable."). `DelayedLoading` for the wait; the failure becomes its own line or `LoadError`. |
| [plugins/account-usage/components/usage-footer.tsx](../../../plugins/account-usage/components/usage-footer.tsx) | `popover header subtitle`, lines 1367 | A bare `"Loading…"` subtitle in the usage popover header, shown at once. Render nothing until the first reading arrives, or put the word behind `DelayedLoading`. |
| [standalone-plugins/branch-tree/app.tsx](../../../standalone-plugins/branch-tree/app.tsx) | `empty chat list`, lines 720 | "Your chats will appear here." when the list is ready but empty. `EmptyState`. |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | `outline pane`, lines 2602 | "Choose a section in Contents to read it here." centred over the outline pane, and "Opening section…" shown at once in the same `<p>`. `EmptyState` for the hint, `DelayedLoading` for the wait. |
| [standalone-plugins/canvas/components/view-only.tsx](../../../standalone-plugins/canvas/components/view-only.tsx) | `CanvasUnavailable, ItemUnavailable`, lines 15, 29 | `grid h-full place-content-center … text-center` sections with a title, a line and a Back button. `EmptyStateBlock` with the button in `actions`. |
| [standalone-plugins/canvas/components/editor.tsx](../../../standalone-plugins/canvas/components/editor.tsx) | `inspector no selection`, lines 161 | "Select a module or an island title on the board to inspect or edit it." filling the inspector. `EmptyState`; its `text-[13px]` goes. |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | `evidence detail: excerpt unavailable, not linked`, lines 177, 188 | "Output excerpt unavailable." and "Not linked", beside "No text output." (179, counted by `empty-text-inline`). The same empty line. |
| [standalone-plugins/local-voice/app.tsx](../../../standalone-plugins/local-voice/app.tsx) | `Checking the speech model`, lines 256 | `<p role="status">` shown as soon as the status is `null`. `DelayedLoading` inside the status element. |
| [standalone-plugins/stats/components/stats-fabric.tsx](../../../standalone-plugins/stats/components/stats-fabric.tsx) | `empty facet slot bar`, lines 76 | The `SkeletonBar` copy drawn in empty facet slots while the report is `null`, with no delay. `<Skeleton aria-hidden className="mt-1 h-2 w-3/5" />` inside `DelayedLoading`. |
| [standalone-plugins/smart-queues/app.tsx](../../../standalone-plugins/smart-queues/app.tsx) | `empty route list`, lines 42 | "Routes appear here when messages queue behind a busy chat." when there are no jobs. `EmptyState`. |

<!-- inventory:end -->

## Open questions

- Several hand-written empty blocks use a 32 or 36 px disc (`CommandPaletteBody.tsx:539`, `plugins/prompt-library/app.tsx:1023`, `plugins/team-chat/app/ChannelTimeline.tsx:1358`), but `EmptyStateBlock` has only the 44 px disc (`size-11`, `empty-state.tsx:89`). **Until decided:** use `EmptyStateBlock` with its 44 px disc, as [When the parts are not enough](#when-the-parts-are-not-enough) says; do not resize the disc with `className`.
