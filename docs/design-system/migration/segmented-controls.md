# Segmented controls

Hand-made rows of two to five buttons that switch a view, a mode or a setting move onto `SegmentedControl`, and their look-alikes onto `ToggleGroup` or `RadioGroup`. Target: [Segmented control](../components/segmented-control.md).

DESIGN.md: "Choosing between two to five views: `SegmentedControl`. In a narrow panel, at most three short options fit beside a title. Give more their own row."

Choose the target by what the choice does, not by how it looks:

| The choice | Target | Page |
| --- | --- | --- |
| One of two to five views, modes or settings, always one, applies at once | `SegmentedControl` | [Segmented control](../components/segmented-control.md) |
| One or none (pressing the one that is on turns it off), or several on | `ToggleGroup` (`type="single"` or `"multiple"`) | [Toggle group](../components/toggle-group.md) |
| One of a few options in a form that is saved later, or options that each need a line of explanation | `RadioGroup` with `Label` | [Radio group](../components/radio-group.md) |
| Sections of one page, each with its own content | `Tabs` | [`tabs`](tabs.md) family |

No other family moves toggle groups, so this page owns them too.

Neighbouring families:

| Site | Family |
| --- | --- |
| A row of tab-like buttons over panels (`.sentry-tabs`, `.sd-tabs`, `.stats-nav`, Team Chat channel details) | [`tabs`](tabs.md) |
| A row of `role="radio"` colour swatches | [`app-parts-to-share`](app-parts-to-share.md) |
| A single toggle button with `aria-pressed` (wrap lines, show source, follow current) | [`buttons`](buttons.md) or [`icon-buttons`](icon-buttons.md) |
| The hand-written focus ring on a segment | Removed here with the segment; not counted again in [`focus-rings`](focus-rings.md) |
| A native `<input type="radio">` | [`other-native-inputs`](other-native-inputs.md) |

## Spot it

### Tailwind track of `aria-pressed` buttons

A `role="group"` row, often on `bg-surface-recessed p-0.5`, with `aria-pressed={value === option}` and a selected fill in a ternary.

[`standalone-plugins/glance/components/page.tsx:118`](../../../standalone-plugins/glance/components/page.tsx):

```tsx
<div role="group" aria-label="Zoom" className="flex shrink-0 gap-0.5 rounded-lg bg-surface-recessed p-0.5">
  {(["lines", "cards"] as const).map((level) => (
    <button
      key={level}
      type="button"
      aria-pressed={zoom === level}
      onClick={() => setZoom(level)}
      className={cn(
        "h-7 cursor-pointer rounded-md px-3 text-xs font-medium transition-colors duration-(--motion-duration-fast)",
        FOCUS_RING_CLASS,
        zoom === level ? "bg-surface-raised-solid text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
      )}
    >
```

Also: the icon pair in [`plugins/plugin-api-docs/src/product-map.tsx:1241`](../../../plugins/plugin-api-docs/src/product-map.tsx) ("Preview layout", mobile and desktop, `size-10` on touch), and the light and dark pair in [`plugins/theme-preview/theme-picker.tsx:105`](../../../plugins/theme-preview/theme-picker.tsx) ("Colour mode", inline `style`, `aria-pressed={active}`).

### Tracks with no group role

The same look with no `role="group"`, and the pressed state either computed beforehand or missing.

| Where | What | Look |
| --- | --- | --- |
| [`apps/app/src/components/thread/toc/ThreadTableOfContents.tsx:275`](../../../apps/app/src/components/thread/toc/ThreadTableOfContents.tsx) `TocPanelTab`, rendered at `:766` and `:774` | "Agent messages" and "Your messages" over the table of contents; `aria-pressed={active}` | `h-7 flex-1 rounded-md text-xs`, its own sliding `bg-state-hover` thumb (`TocPanelTabIndicator`, `:303`). With no agent messages only "Your messages" is drawn. |
| [`plugins/team-chat/app/SlackImportView.tsx:937`](../../../plugins/team-chat/app/SlackImportView.tsx) | "Import from Slack" and "Export to Slack ZIP"; no `aria-pressed`, nothing tells a screen reader which is on | `inline-flex rounded-md border border-border bg-background p-0.5 text-xs`, segments `rounded px-2.5 py-1 font-medium`, `bg-state-active` on | 

```tsx
// apps/app/src/components/thread/toc/ThreadTableOfContents.tsx:287
<button type="button" onClick={onSelect} aria-pressed={active}
  className={cn(
    "flex h-7 flex-1 cursor-pointer items-center justify-center rounded-md text-xs transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
    active ? cn("text-foreground", !hasSlidingIndicator && "bg-state-hover") : "text-muted-foreground hover:bg-state-hover",
  )}
>
```

`plugins/automations/workflow-panel.tsx:1185` already draws a two-section switch (Setup, Runs) this way with `SegmentedControl size="sm"`.

### Plugin CSS track

The plugin's stylesheet draws the track and `button[aria-pressed="true"]`.

| Where | Classes | Options |
| --- | --- | --- |
| [`standalone-plugins/chat-topics/app.tsx:597`](../../../standalone-plugins/chat-topics/app.tsx) `ViewToggle` | `.ct-toggle`, `.ct-toggle-button` ([`app.css:329`](../../../standalone-plugins/chat-topics/app.css)): 24 px, 12 px type, `--accent` fill | Projects, Inbox, each with an icon |
| [`standalone-plugins/chat-groups/app.tsx:141`](../../../standalone-plugins/chat-groups/app.tsx) | Tailwind track `p-0.5 border rounded-lg` and `.cg-view-button` ([`app.css:1`](../../../standalone-plugins/chat-groups/app.css)): 24 px, 11 px type | Projects, Status, each with an icon; disabled while saving |
| [`standalone-plugins/canvas/components/project.tsx:2497`](../../../standalone-plugins/canvas/components/project.tsx) | `.cnv-project-segmented` ([`project.css:1269`](../../../standalone-plugins/canvas/project.css)): 28 px segments, 10 px track radius | Outline, Board |
| [`standalone-plugins/workdesk/views.tsx:1188`](../../../standalone-plugins/workdesk/views.tsx) | `.wd-segmented` ([`app.css:217`](../../../standalone-plugins/workdesk/app.css)): pill track, 11 px type | 1h, 24h, 7d, All, Custom |

```tsx
// standalone-plugins/chat-topics/app.tsx:597
function ViewToggle({ view, onChange }: { view: ViewMode; onChange: (view: ViewMode) => void }) {
  return (
    <div role="group" aria-label="Chat view" className="ct-toggle">
      <button type="button" className="ct-toggle-button" aria-pressed={view === "projects"} onClick={() => onChange("projects")}>
        <Icon name="Folder" aria-hidden className="size-3.5" />
        Projects
      </button>
```

### Hand-written `role="radiogroup"`

Buttons with `role="radio"` and `aria-checked`, no arrow keys.

| Where | Classes | Applies |
| --- | --- | --- |
| [`plugins/prompt-library/app.tsx:952`](../../../plugins/prompt-library/app.tsx) "Search scope" | Tailwind `rounded px-1.5 py-0.5 text-xs`; `onMouseDown` prevents focus leaving the search input | At once |
| [`standalone-plugins/skill-discovery/pack-explorer.tsx:775`](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) "Install destination" | `.sd-dest-segment`, `.sd-dest-option` ([`app.css:839`](../../../standalone-plugins/skill-discovery/app.css)); icon, label and a `small` line | When Install is pressed |
| [`standalone-plugins/canvas/components/editor.tsx:312`](../../../standalone-plugins/canvas/components/editor.tsx) "Island surface" | `.cnv-segmented` ([`editor.css:661`](../../../standalone-plugins/canvas/editor.css)) | When Save is pressed |

### Two `Button`s that swap `variant`

[`apps/app/src/components/secondary-panel/NewTabContentSearch.tsx:144`](../../../apps/app/src/components/secondary-panel/NewTabContentSearch.tsx):

```tsx
<div role="group" aria-label="Search in" className="flex items-center gap-1">
  {(["File names", "Contents"] as const).map((label, index) => (
    <Button
      key={label}
      className="min-h-7 pointer-coarse:min-h-11"
      size="sm"
      variant={contents === (index === 1) ? "secondary" : "ghost"}
      aria-pressed={contents === (index === 1)}
```

The same shape, inside a form that saves later: [`plugins/storage-retention/managed-panel.tsx:355`](../../../plugins/storage-retention/managed-panel.tsx) ("Quarantine approval", `secondary` and `outline`) and [`plugins/team-chat/app/ChatSidebar.tsx:1341`](../../../plugins/team-chat/app/ChatSidebar.tsx) (Public or Private in the Create channel dialog, `default` and `outline`, no `aria-pressed`).

### `ToggleGroup` restyled as a track

[`apps/app/src/components/pickers/ModelReasoningMenu.tsx:94`](../../../apps/app/src/components/pickers/ModelReasoningMenu.tsx) gives a `ToggleGroup type="single"` the favourites bar's recessed track (`FAVORITE_SEGMENTS_CLASS_NAME`, `CHOICE_ITEM_CLASS_NAME`) and ignores the `""` that a second press sends.

### One or none, or several on

| Where | Behaviour |
| --- | --- |
| [`plugins/browser-automation/visual-controls.tsx:216`](../../../plugins/browser-automation/visual-controls.tsx) | Phone, Tablet, Desktop presets as `Button`s; no preset is on until one is picked; "Restore viewport" clears it |
| [`standalone-plugins/canvas/components/panel.tsx:827`](../../../standalone-plugins/canvas/components/panel.tsx) | `.cnv-tool` icon buttons; pressing the open tool sets `null` |
| [`standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx:254`](../../../standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx) | "Filter events", `.stm-filter-chip`, `aria-pressed={filters.includes(filter.id)}` |
| [`plugins/team-chat/app/SearchModal.tsx:286`](../../../plugins/team-chat/app/SearchModal.tsx) to `:335` | Five search filters (In this channel, Include archived, Has files, Pinned only, Threads only), each its own boolean with `aria-pressed={includeArchived}` and `onClick={() => setIncludeArchived((prev) => !prev)}`, drawn as `rounded-full px-2.5 py-0.5` pills; any number can be on. The first shows only inside a channel. |

## Recipe

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";` (also `@omnyo/shared-ui/toggle-group`, `@omnyo/shared-ui/radio-group`, `@omnyo/shared-ui/label`) |
| `plugins/*` (bundled) | `import { SegmentedControl } from "@/components/ui/segmented-control";` (also `toggle-group`, `radio-group`, `label`) |
| `standalone-plugins/*` in this repository | `import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";` (each lists `@omnyo/shared-ui` as a workspace dependency) |
| A plugin built outside this repository | Copy [`segmented-control.json`](../../../packages/plugin-registry/r/segmented-control.json), [`toggle-group.json`](../../../packages/plugin-registry/r/toggle-group.json) or [`radio-group.json`](../../../packages/plugin-registry/r/radio-group.json) and [`label.json`](../../../packages/plugin-registry/r/label.json) first, then import from `@/components/ui/<module>`. |

### To `SegmentedControl`

`SegmentedControl` is controlled, generic over the value type, and takes only `value`, `onValueChange`, `options`, `ariaLabel`, `size` (`"default"` 28 px, `"sm"` 24 px; 4 px taller on any coarse pointer), `fullWidth` and `className`. Each option is `{ value, label, icon?, ariaLabel?, title?, disabled? }`.

| Hand-written | `SegmentedControl` |
| --- | --- |
| `role="group"` or `role="radiogroup"` with `aria-label="Zoom"` | `ariaLabel="Zoom"`. The group becomes `role="radiogroup"`. |
| `aria-pressed={zoom === level}`, `aria-checked`, `variant={x === y ? "secondary" : "ghost"}` | `value={zoom}`; delete the per-button state. |
| `onClick={() => setZoom(level)}` | `onValueChange={setZoom}`. It also fires on the selected segment and on every arrow key. |
| A list of literals mapped to buttons | `options={[{ value: "lines", label: "Lines" }, …]}` |
| A leading `<Icon name="Folder" className="size-3.5" />` | `icon: "Folder"` on the option (14 px, hidden from screen readers) |
| An icon-only segment with `aria-label` | `label` set to the icon, `ariaLabel` set to the name; or `icon` with a short `label` |
| `title` on a segment | `title` on the option |
| `disabled` on one button, or on all while saving (`disabled={pending}`) | `disabled` on each option; there is no group-level `disabled` |
| `h-7`, `px-3`, `text-sm` (page header, settings) | `size="default"` |
| `h-6`, `px-2`, `text-xs`, 24 px CSS segments (toolbars, side panels) | `size="sm"` |
| `flex-1` segments filling a panel, `max-width: 280px` | `fullWidth`; keep a max width on the parent |
| `pointer-coarse:min-h-11`, `size-10` on touch | Drop. The track takes its own touch height, 32 px (`default`) or 28 px (`sm`) (`segmented-control.tsx` 60, 61); the [rules](../README.md#rules-for-every-component) say to use the component's sizes and never set a height by hand. `NewTabContentSearch` and the product map shrink from 40 to 44 px. |
| Track and segment CSS (`.ct-toggle`, `.cg-view-button`, `.cnv-project-segmented`, `.wd-segmented`, `.cnv-segmented`, `.sd-dest-segment`) | Delete the rules once nothing uses them. |

Before, `ViewToggle` in [`standalone-plugins/chat-topics/app.tsx:597`](../../../standalone-plugins/chat-topics/app.tsx):

```tsx
<div role="group" aria-label="Chat view" className="ct-toggle">
  <button type="button" className="ct-toggle-button" aria-pressed={view === "projects"} onClick={() => onChange("projects")}>
    <Icon name="Folder" aria-hidden className="size-3.5" />
    Projects
  </button>
  <button type="button" className="ct-toggle-button" aria-pressed={view === "inbox"} onClick={() => onChange("inbox")}>
    <Icon name="Mail" aria-hidden className="size-3.5" />
    Inbox
  </button>
</div>
```

After:

```tsx
import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";

<SegmentedControl
  ariaLabel="Chat view"
  size="sm"
  value={view}
  onValueChange={onChange}
  options={[
    { value: "projects", label: "Projects", icon: "Folder" },
    { value: "inbox", label: "Inbox", icon: "Mail" },
  ]}
/>
```

Then delete `.ct-toggle`, `.ct-toggle-button` and `.ct-toggle-button:hover` from `app.css`, and split `.ct-toggle-button[aria-pressed="true"], .ct-empty-new:hover` so `.ct-empty-new:hover` keeps its rule. `plugins/tasks/shell/topbar.tsx` (`ViewToggle`) and `standalone-plugins/state-machines/src/ui/shell.tsx` (`ViewSwitch`) already look like this.

Per site:

| Site | Notes |
| --- | --- |
| Glance zoom | `size="default"`, `ariaLabel="Zoom"`. |
| Chat Groups view | Keep `choose` as `onValueChange`; pass `disabled: pending` on both options and keep the `role="alert"` retry icon beside the control. The `aria-label`s "Show project view" and "Group chats by status" become each option's `ariaLabel`. |
| Canvas display | `fullWidth`, `ariaLabel="Canvas display"`. The Board branch also clears `lastRoute.current`; do that inside `onValueChange`. |
| Workdesk period | Five options, `size="sm"`. "Custom" keeps revealing the date fields. While the Important toggle is on, today no period shows as pressed; `SegmentedControl` always shows one. See Open questions. |
| New tab search | `size="sm"`, `ariaLabel="Search in"`, values `"names"` and `"contents"`; keep the bookmark cancel in `onValueChange`. |
| Theme Preview colour mode | Icon-only segments with `ariaLabel` and `title` "Light mode" and "Dark mode"; `disabled` on both while `disabled`. The shared icon set has no sun or moon (`icon.tsx`, `icon-registry.ts`), so pass today's `<HugeiconsIcon icon={Sun03Icon} aria-hidden className="size-4" />` (and `Moon02Icon`) as the option's `label`, not `icon`. Delete the inline `style` track. |
| Table of contents panel | `SegmentedControl size="sm" fullWidth ariaLabel="Messages"`, values `"agent"` and `"user"`, `onValueChange={onSelectTab}`. Delete `TocPanelTab` and `TocPanelTabIndicator`. With no agent messages there is one option: render no control (or a plain label), not a one-segment track. |
| Slack import and export | `SegmentedControl size="sm" ariaLabel="Import or export"`, values `"import"` and `"export"`, `onValueChange={setActiveTab}`. Keep "Import another export" beside it. |
| Product map preview layout | Icon options `Smartphone` and `Laptop` with `ariaLabel`; `disabled` and `title` on Desktop while `desktopLocked`. |
| Prompt Library search scope | Applies at once, so `SegmentedControl size="sm"`. The site keeps focus in the search box with `onMouseDown={preventDefault}`; `SegmentedControl` takes no event props and moves focus to the segment. Leave it until that is decided (Open questions). |
| `ModelReasoningMenu` | `SegmentedControl size="sm"` with `options` from `section.items` (`label`, `title: item.description`), when a section has at most five items. Drop `FAVORITE_SEGMENTS_CLASS_NAME` and `CHOICE_ITEM_CLASS_NAME` here. A section with more items needs a [Select](../components/select.md). |

### To `ToggleGroup`

| Hand-written | `ToggleGroup` |
| --- | --- |
| `onClick={() => set(current === x ? null : x)}` | `type="single"`, `value={current ?? ""}`, `onValueChange={(next) => set(next === "" ? null : next)}` |
| `aria-pressed={list.includes(x)}` with add and remove | `type="multiple"`, `value={list}`, `onValueChange={setList}` |
| `role="group" aria-label="…"` | `aria-label` on `ToggleGroup`; add `className="justify-start"` (its default is centred) |
| `.cnv-tool`, `.stm-filter-chip`, `Button variant` swaps | `variant` and `size` on the group (`"sm"` is 32 px, `"default"` 36 px); `aria-label` on each icon-only item |

```tsx
// standalone-plugins/canvas/components/panel.tsx, after
import { ToggleGroup, ToggleGroupItem } from "@omnyo/shared-ui/toggle-group";
import { Icon } from "@omnyo/shared-ui/icon";

<ToggleGroup
  type="single"
  size="sm"
  aria-label="Workbench tools"
  value={workbench ?? ""}
  onValueChange={(next) => setWorkbench(next === "" ? null : (next as WorkbenchMode))}
  className="justify-start"
>
  {workbenchTools.map((tool) => (
    <ToggleGroupItem key={tool.mode} value={tool.mode} aria-label={tool.label} title={tool.title}>
      <Icon name={tool.icon} aria-hidden />
    </ToggleGroupItem>
  ))}
</ToggleGroup>
```

Keep the `toolButtons` refs: `ToggleGroupItem` forwards its ref to the button. Browser Automation presets: `type="single"`, and map `""` to `changePreset("original")`, the same as "Restore viewport", which can stay.

Several independent booleans in one row, each with its own setter (Team Chat's search filters), become one `type="multiple"` group whose value is built from the booleans:

```tsx
// Before: plugins/team-chat/app/SearchModal.tsx:299 (and four more like it)
<button
  type="button"
  aria-pressed={includeArchived}
  onClick={() => setIncludeArchived((prev) => !prev)}
  className={`rounded-full px-2.5 py-0.5 transition-colors duration-(--motion-duration-fast) ${
    includeArchived ? "bg-surface-selected font-medium text-foreground" : "bg-surface-recessed text-muted-foreground hover:bg-state-hover hover:text-foreground"
  }`}
>
  Include archived
</button>

// After
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

const inChannel = Boolean(activeChannelId && !activeChannelId.startsWith("optimistic_"));
const filters = [
  inChannel && inThisChannel ? "channel" : null,
  includeArchived ? "archived" : null,
  hasFile ? "files" : null,
  onlyPinned ? "pinned" : null,
  threadsOnly ? "threads" : null,
].filter((value) => value !== null);

<ToggleGroup
  type="multiple"
  size="sm"
  aria-label="Search filters"
  className="flex-wrap justify-start"
  value={filters}
  onValueChange={(next) => {
    if (inChannel) setInThisChannel(next.includes("channel"));
    setIncludeArchived(next.includes("archived"));
    setHasFile(next.includes("files"));
    setOnlyPinned(next.includes("pinned"));
    setThreadsOnly(next.includes("threads"));
  }}
>
  {inChannel ? <ToggleGroupItem value="channel">In this channel</ToggleGroupItem> : null}
  <ToggleGroupItem value="archived">Include archived</ToggleGroupItem>
  <ToggleGroupItem value="files">Has files</ToggleGroupItem>
  <ToggleGroupItem value="pinned">Pinned only</ToggleGroupItem>
  <ToggleGroupItem value="threads">Threads only</ToggleGroupItem>
</ToggleGroup>
```

The pills become 32 px `Toggle`s (`sm`) with the accent fill when on; the row loses its `rounded-full` look. Tests that read `aria-pressed` keep working: a `multiple` group sets it on each item.

### To `RadioGroup`

For a choice that is saved later, or whose options need a line of explanation.

| Hand-written | `RadioGroup` |
| --- | --- |
| `role="group"` of `Button`s with `variant` swaps | `<RadioGroup value={…} onValueChange={…} aria-labelledby={headingId}>` |
| One button per option | `<RadioGroupItem id={…} value={…} />` followed by `<Label htmlFor={…}>` |
| A shared description under the row that changes with the choice | One description per option, joined with `aria-describedby` |
| `disabled={busy}` on each button | `disabled` on the group |

`onValueChange` hands you a `string`; narrow it to your union. Before, [`plugins/storage-retention/managed-panel.tsx:355`](../../../plugins/storage-retention/managed-panel.tsx):

```tsx
<p className="text-sm font-medium">Quarantine approval</p>
<div className="flex flex-wrap gap-2" role="group" aria-label="Quarantine approval">
  <Button variant={draft.mode === "review" ? "secondary" : "outline"} size="sm" aria-pressed={draft.mode === "review"} disabled={busy}
    onClick={() => { editingPolicy.current = true; setDraft({ ...draft, mode: "review" }); setConfirmation(null); }}>
    Review each release
  </Button>
```

After:

```tsx
import { useId } from "react";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

const titleId = useId(); // at the top of the component

<p id={titleId} className="text-sm font-medium">Quarantine approval</p>
<RadioGroup
  aria-labelledby={titleId}
  value={draft.mode}
  disabled={busy}
  onValueChange={(mode) => {
    editingPolicy.current = true;
    setDraft({ ...draft, mode: mode as typeof draft.mode });
    setConfirmation(null);
  }}
>
  <div className="flex items-center gap-2">
    <RadioGroupItem id={`${titleId}-review`} value="review" />
    <Label htmlFor={`${titleId}-review`}>Review each release</Label>
  </div>
  <div className="flex items-center gap-2">
    <RadioGroupItem id={`${titleId}-owner`} value="owner-approved" />
    <Label htmlFor={`${titleId}-owner`}>Use owner chat releases</Label>
  </div>
</RadioGroup>
```

The same goes for the Team Chat channel kind (put "Anyone in the workspace can view and join this channel." and "Invite-only. Only selected members can view messages." under their own options), Skill Discovery's install destination ("All projects", "Single project" or "No checkouts" as each option's description; `disabled` on Project when there are no checkouts) and Canvas's island surface. Delete `.sd-dest-segment`, `.sd-dest-option` and `.cnv-segmented` afterwards.

### When the target lacks something

| Need | What to do |
| --- | --- |
| A count in a segment (`TypeSegments`, Needs-you filters) | Not supported; the segmented-control page says not to put counts in labels. Leave those sites until it is decided (Open questions). |
| No segment selected | `SegmentedControl` shows the first. Use `ToggleGroup type="single"` if none is a real state; otherwise pass a real value. |
| More than five options, or long labels | [Select](../components/select.md). |
| Keep focus in another field on click | Leave the site until that is decided (Open questions); the fix would be a prop on `segmented-control`, added in its own commit with a test. |
| A whole-group `disabled` | Set `disabled` on every option. |

## Leave alone

| Site | Why |
| --- | --- |
| `apps/app/src/views/NeedsYouPage.tsx:292`, `standalone-plugins/workspace-github/components/workbench.tsx:537` (`TypeSegments`), `standalone-plugins/workspace-github/components/repository-settings.tsx:191`, `plugins/storage-retention/src/worktrees/app.tsx:1053` | Filters that show a count in every option. No shared control takes counts yet; wait for the decision in Open questions. The two raw-button ones are kept by the `count-filter-tracks` rule. |
| `apps/app/src/components/pickers/ModelFavoritesBar.tsx`, and the bar's "all models" segment `allModelsTrigger` in `ModelReasoningPicker.tsx:1770` | Favourite picks, menus and pinned or unpinned states in one bar; not one choice. Every raw button of the bar (picks on `favoritePickClassName`, the star and "all models" on `FAVORITE_BAR_ICON_SEGMENT_CLASS_NAME`, the "Change model" caption) is kept by the `favorites-bar` rule; moving one segment alone would break the bar. |
| `standalone-plugins/stats/app.tsx:501` | Six "Explore" shortcuts beside the Group by select; none is pressed when the select holds another dimension. |
| `plugins/storage-retention/src/worktrees/app.tsx:1977` | A list of branches to compare with; [`selects`](selects.md). |
| `apps/app/src/components/promptbox/dock/NewChatDock.tsx:425` | A grid of project tiles in the new-chat dock, part of the dock's own design. |
| `apps/app/src/components/secondary-panel/FilePreview.tsx:1037`, `GitDiffToolbar.tsx:412`, `apps/app/src/components/ui/markdown-mermaid-diagram.tsx:1205`, `NewChatDock.tsx:668`, `standalone-plugins/workdesk/views.tsx:1231` (`.wd-toggle`), `standalone-plugins/state-machines/src/ui/graph/Canvas.tsx:1709`, `.stm-icon-toggle` in `standalone-plugins/state-machines/src/ui/shell.tsx:187` | One toggle button, not a group. [`buttons`](buttons.md) or [`icon-buttons`](icon-buttons.md). |
| `plugins/automations/src/recipe-chooser.tsx:1093`, `plugins/automations/src/bot-connector-reply.tsx:546`, `standalone-plugins/canvas/components/sources.tsx:400`, `apps/app/src/components/promptbox/MicrophonePreferences.tsx:135` | Quick picks or rows that select an item from a list. |
| `plugins/tasks/views/work/loading.tsx:65`, `plugins/plugin-api-docs/src/wireframes.tsx:545` | A loading placeholder and a drawn picture of a track. |
| `standalone-plugins/stats/app.tsx:404`, `standalone-plugins/sentry/src/ui/view.tsx:400`, `standalone-plugins/skill-discovery/skill-inspector.tsx:284` | Tab rows over panels. [`tabs`](tabs.md). |
| `plugins/tasks/views/manage/shared.tsx:54`, `standalone-plugins/canvas/components/editor.tsx:294` | Colour swatches. [`app-parts-to-share`](app-parts-to-share.md). |
| `SegmentedControl`s resized with `className` (`FilePreview.tsx:917`, `COARSE_SEGMENT_CLASS` in `plugins/tasks/views/work/header.tsx:99`) | Already shared. They wait for the 40 px question below, not for this family. |

## Check your work

- Tests, through the build queue: `pnpm test --package @omnyo/app -- src/components/ui/segmented-control.test.tsx src/components/pickers/ModelReasoningPicker.test.tsx`, then the site's own: `pnpm test --package omnyo-plugin-browser-automation -- visual-controls.test.tsx`, `pnpm test --package omnyo-plugin-prompt-library -- app.test.tsx`, `pnpm test --package omnyo-plugin-canvas -- tests/editor.test.tsx tests/project-header.test.tsx`, `pnpm test --package omnyo-plugin-glance -- tests/ui.test.tsx`, `pnpm test --package omnyo-plugin-team-chat -- test/app.test.tsx`. Tests that query `aria-pressed` must now query `role="radio"` with `aria-checked` (segmented, single toggle group) or keep `aria-pressed` (multiple toggle group).
- Catalog: Components → Segmented control (`components--segmented-control--overview`), Toggle group (`components--toggle-group--overview`) and Radio group (`components--radio-group--overview`).
- Keyboard: Tab lands on the selected segment only; Left and Right change the value at once. Check that every change is cheap to show; if one starts work (a server call, a navigation), it now runs on each arrow press.
- Light and dark: the track is `--surface-recessed`, the thumb `--surface-thumb` with `shadow-control`. Plugin tracks that used `--accent` or a border lose the border.
- Coarse pointer: `default` grows to 32 px and `sm` to 28 px. Sites that were 40 or 44 px on touch get smaller; note it in the pull request.
- Forced colours: the thumb paints `Highlight` and the selected label `HighlightText`.
- Reduce Motion: the thumb jumps instead of sliding.

## Inventory

```inventory
{ "rules": [
  { "id": "pressed-equals", "pattern": "aria-pressed=\\{\\s*[\\w.?]+\\s*===\\s*", "unless": "===\\s*true\\b", "paths": ["apps/app/src", "packages", "plugins", "standalone-plugins"], "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "standalone-plugins/stats/app.tsx", "standalone-plugins/sentry/src/ui/view.tsx", "standalone-plugins/skill-discovery/skill-inspector.tsx", "apps/app/src/views/NeedsYouPage.tsx", "standalone-plugins/workdesk/views.tsx", "standalone-plugins/workspace-github/components/workbench.tsx", "standalone-plugins/workspace-github/components/repository-settings.tsx", "plugins/storage-retention/src/worktrees/app.tsx", "plugins/automations/src/bot-connector-reply.tsx", "plugins/automations/src/recipe-chooser.tsx", "standalone-plugins/canvas/components/sources.tsx", "apps/app/src/components/promptbox/dock/NewChatDock.tsx", "apps/app/src/components/promptbox/MicrophonePreferences.tsx", "apps/app/src/components/ui/markdown-mermaid-diagram.tsx", "apps/app/src/components/secondary-panel/FilePreview.tsx", "apps/app/src/components/secondary-panel/GitDiffToolbar.tsx"], "fileTypes": ["tsx"], "note": "A pressed state compared with one value: one of several. Excluded files hold tabs, lists, single toggles or filters with counts (see Leave alone)." },
  { "id": "hand-radiogroup-segments", "tag": "div|button", "pattern": "\\brole=\"radio(?:group)?\"", "unless": "Island accent|className=\"cnv-swatch\"", "paths": ["plugins/prompt-library", "standalone-plugins/skill-discovery", "standalone-plugins/canvas"], "fileTypes": ["tsx"], "note": "Hand-written role=\"radiogroup\" tracks and their role=\"radio\" segments, each element once. The Canvas accent swatches are app-parts-to-share." },
  { "id": "several-on-toggles", "pattern": "aria-pressed=\\{[^}]*\\.(?:includes|has)\\(", "paths": ["apps/app/src", "packages", "plugins", "standalone-plugins"], "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"], "fileTypes": ["tsx"], "note": "Several buttons on at once: ToggleGroup type=\"multiple\"." },
  { "id": "tracks-without-group", "tag": "button", "pattern": "aria-pressed=\\{active\\} className=\\{cn\\( \"flex h-7 flex-1 cursor-pointer items-center justify-center rounded-md text-xs|onClick=\\{\\(\\) => setActiveTab\\(\"(?:import|export)\"\\)\\}", "paths": ["apps/app/src/components/thread/toc", "plugins/team-chat"], "note": "The segments of hand-drawn two-option tracks with no group role: the table of contents' TocPanelTab (Agent messages, Your messages) and Slack import or export." },
  { "id": "boolean-filter-toggles", "tag": "button", "pattern": "aria-pressed=\\{\\w+\\} onClick=\\{\\(\\) => set\\w+\\(\\(prev\\) => !prev\\)\\} className=\\{`rounded-full px-2\\.5 py-0\\.5", "paths": ["plugins/team-chat/app/SearchModal.tsx"], "note": "A row of independent boolean filters, several on at once: ToggleGroup type=\"multiple\" with the value built from the booleans." },
  { "id": "favorites-bar", "tag": "button", "pattern": "favoritePickClassName\\(|FAVORITE_BAR_ICON_SEGMENT_CLASS_NAME|aria-label=\\{`Change model \\(", "paths": ["apps/app/src/components/pickers/ModelFavoritesBar.tsx", "apps/app/src/components/pickers/ModelReasoningPicker.tsx"], "leave": true, "note": "The model favourites bar: favourite and effort picks with pinned and unpinned looks, the star, the all-models segment and the Change model caption share one track. Favourite picks, menus and pin states in one bar, not one choice, so it stays whole (Leave alone)." },
  { "id": "count-filter-tracks", "tag": "button", "pattern": "aria-pressed=\\{(?:filter === value|option\\.id === value)\\}", "paths": ["plugins/storage-retention/src/worktrees/app.tsx", "standalone-plugins/workspace-github/components/workbench.tsx"], "leave": true, "note": "Filter tracks with a count in every option (worktree status filters, Workspace GitHub TypeSegments). SegmentedControl takes no count; they wait for the open question." }
],
  "sites": [
    {"file": "standalone-plugins/workspace-github/components/review-workspace.tsx", "symbol": "Review section navigation", "lines": [280], "note": "Keep the wrapping navigation links and counts together. Selection changes the review page.", "leave": true},
    { "file": "standalone-plugins/workdesk/views.tsx", "symbol": ".wd-segmented", "lines": [1197], "note": "Line 1188: period track with aria-pressed={pressed}; its buttons open at 1197. SegmentedControl size=\"sm\"; delete .wd-segmented rules in app.css. Waits for the open question on no period while Important is on." },
    { "file": "plugins/theme-preview/theme-picker.tsx", "symbol": "Colour mode", "lines": [122], "note": "Line 105: light and dark icon pair with aria-pressed={active}; the buttons open at 122. SegmentedControl with icon options." },
    { "file": "plugins/plugin-api-docs/src/product-map.tsx", "symbol": "Preview layout", "lines": [1251], "note": "Line 1241: mobile and desktop icon pair in a role=\"group\"; the buttons open at 1248. SegmentedControl with Smartphone and Laptop icons; Desktop disabled while locked." },
    { "file": "apps/app/src/components/pickers/ModelReasoningMenu.tsx", "symbol": "ToggleGroup type=\"single\"", "note": "Line 94: ToggleGroup restyled with FAVORITE_SEGMENTS_CLASS_NAME. SegmentedControl size=\"sm\"." },
    { "file": "plugins/team-chat/app/ChatSidebar.tsx", "symbol": "Create channel kind", "note": "Line 1343: Public and Private Buttons swapping variant, no aria-pressed. RadioGroup with a description per option." }
  ] }
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**36 matching lines in 21 files** (app 5 · plugins 15 · standalone plugins 16), plus 5 listed by hand.

### `pressed-equals` — 20 lines in 14 files

A pressed state compared with one value: one of several. Excluded files hold tabs, lists, single toggles or filters with counts (see Leave alone).

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/chrome/ComposerUnifiedStrip.tsx](../../../apps/app/src/components/promptbox/chrome/ComposerUnifiedStrip.tsx) | 181 |
| [apps/app/src/components/secondary-panel/NewTabContentSearch.tsx](../../../apps/app/src/components/secondary-panel/NewTabContentSearch.tsx) | 156 |
| [apps/app/src/components/sidebar/RailIconSize.tsx](../../../apps/app/src/components/sidebar/RailIconSize.tsx) | 111 |
| [apps/app/src/components/sidebar/RailToolsLauncher.tsx](../../../apps/app/src/components/sidebar/RailToolsLauncher.tsx) | 486 |
| [plugins/browser-automation/visual-controls.tsx](../../../plugins/browser-automation/visual-controls.tsx) | 226 |
| [plugins/composer-predictions/app.tsx](../../../plugins/composer-predictions/app.tsx) | 695, 705, 739 |
| [plugins/storage-retention/managed-panel.tsx](../../../plugins/storage-retention/managed-panel.tsx) | 369, 386 |
| [standalone-plugins/canvas/components/panel.tsx](../../../standalone-plugins/canvas/components/panel.tsx) | 903 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 2514, 2521 |
| [standalone-plugins/chat-groups/app.tsx](../../../standalone-plugins/chat-groups/app.tsx) | 151, 163 |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | 726, 735 |
| [standalone-plugins/glance/components/page.tsx](../../../standalone-plugins/glance/components/page.tsx) | 134 |
| [standalone-plugins/workspace-github/components/review-browser.tsx](../../../standalone-plugins/workspace-github/components/review-browser.tsx) | 349 |
| [standalone-plugins/workspace-github/components/review-form.tsx](../../../standalone-plugins/workspace-github/components/review-form.tsx) | 170 |

### `hand-radiogroup-segments` — 7 elements in 3 files

Hand-written role="radiogroup" tracks and their role="radio" segments, each element once. The Canvas accent swatches are app-parts-to-share.

| File | Lines |
| --- | --- |
| [plugins/prompt-library/app.tsx](../../../plugins/prompt-library/app.tsx) | 951, 957 |
| [standalone-plugins/canvas/components/editor.tsx](../../../standalone-plugins/canvas/components/editor.tsx) | 312, 314 |
| [standalone-plugins/skill-discovery/pack-explorer.tsx](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | 776, 777, 791 |

### `several-on-toggles` — 1 lines in 1 files

Several buttons on at once: ToggleGroup type="multiple".

| File | Lines |
| --- | --- |
| [standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx](../../../standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx) | 270 |

### `tracks-without-group` — 3 elements in 2 files

The segments of hand-drawn two-option tracks with no group role: the table of contents' TocPanelTab (Agent messages, Your messages) and Slack import or export.

| File | Lines |
| --- | --- |
| [apps/app/src/components/thread/toc/ThreadTableOfContents.tsx](../../../apps/app/src/components/thread/toc/ThreadTableOfContents.tsx) | 290 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 945, 956 |

### `boolean-filter-toggles` — 5 elements in 1 files

A row of independent boolean filters, several on at once: ToggleGroup type="multiple" with the value built from the booleans.

| File | Lines |
| --- | --- |
| [plugins/team-chat/app/SearchModal.tsx](../../../plugins/team-chat/app/SearchModal.tsx) | 286, 299, 311, 323, 335 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | `.wd-segmented`, lines 1197 | Line 1188: period track with aria-pressed={pressed}; its buttons open at 1197. SegmentedControl size="sm"; delete .wd-segmented rules in app.css. Waits for the open question on no period while Important is on. |
| [plugins/theme-preview/theme-picker.tsx](../../../plugins/theme-preview/theme-picker.tsx) | `Colour mode`, lines 122 | Line 105: light and dark icon pair with aria-pressed={active}; the buttons open at 122. SegmentedControl with icon options. |
| [plugins/plugin-api-docs/src/product-map.tsx](../../../plugins/plugin-api-docs/src/product-map.tsx) | `Preview layout`, lines 1251 | Line 1241: mobile and desktop icon pair in a role="group"; the buttons open at 1248. SegmentedControl with Smartphone and Laptop icons; Desktop disabled while locked. |
| [apps/app/src/components/pickers/ModelReasoningMenu.tsx](../../../apps/app/src/components/pickers/ModelReasoningMenu.tsx) | `ToggleGroup type="single"` | Line 94: ToggleGroup restyled with FAVORITE_SEGMENTS_CLASS_NAME. SegmentedControl size="sm". |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | `Create channel kind` | Line 1343: Public and Private Buttons swapping variant, no aria-pressed. RadioGroup with a description per option. |

## Left alone on purpose

8 more sites match this family but stay as they are, for the reason in each rule, plus 1 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `favorites-bar` — 6 elements in 2 files

The model favourites bar: favourite and effort picks with pinned and unpinned looks, the star, the all-models segment and the Change model caption share one track. Favourite picks, menus and pin states in one bar, not one choice, so it stays whole (Leave alone).

| File | Lines |
| --- | --- |
| [apps/app/src/components/pickers/ModelFavoritesBar.tsx](../../../apps/app/src/components/pickers/ModelFavoritesBar.tsx) | 684, 791, 857, 1074, 1142 |
| [apps/app/src/components/pickers/ModelReasoningPicker.tsx](../../../apps/app/src/components/pickers/ModelReasoningPicker.tsx) | 1765 |

### `count-filter-tracks` — 2 elements in 2 files

Filter tracks with a count in every option (worktree status filters, Workspace GitHub TypeSegments). SegmentedControl takes no count; they wait for the open question.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | 1042 |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | 576 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/workspace-github/components/review-workspace.tsx](../../../standalone-plugins/workspace-github/components/review-workspace.tsx) | `Review section navigation`, lines 280 | Keep the wrapping navigation links and counts together. Selection changes the review page. |

<!-- inventory:end -->

## Open questions

- Filters that show a count in every option (`NeedsYouPage.tsx:292`, `TypeSegments` at `workbench.tsx:537`, `repository-settings.tsx:191`, `worktrees/app.tsx:1053`) have no shared owner: `SegmentedControl` takes no count, and the segmented-control page sends counts to a Navigation strip, which is for an app's places. **Until decided:** leave the four filters as they are; they are in Leave alone.
- Workdesk's period track (`workdesk/views.tsx:1188`) shows no period while the Important filter is on, and `SegmentedControl` always shows one. **Until decided:** leave the Workdesk track as it is.
- `SegmentedControl` passes no event props, so Prompt Library (`prompt-library/app.tsx:952`) cannot keep focus in its search box when a scope is clicked. **Until decided:** leave the Prompt Library scope row as it is; do not let focus leave the search box.
- `SegmentedControl` options take only a shared `IconName` as `icon`, and the shared set has no sun or moon for Theme Preview (`theme-picker.tsx:105`). **Until decided:** pass today's Hugeicons glyph as the option's `label`, as the recipe says.
