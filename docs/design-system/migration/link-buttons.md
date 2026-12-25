# Link buttons

Raw buttons drawn as underlined text, and `variant="link"` Buttons squeezed into a line with `className`, move onto Button's link variants. Target: [Button](../components/button.md) `variant="link"`.

A link button is an action that reads like a link: "change", "Show more", "Retry", a chat title that opens the chat. Going to a URL or an app route from a sentence stays a real link (`<a>` or the router's `Link`); see [Button](../components/button.md#use-something-else-when).

Button's `link` variant is `text-primary underline-offset-4 hover:underline` and sets `data-link-cursor`, but it still takes the size's height and padding (28 px high, 12 px sides at `default`). That is why every caller in a sentence adds `h-auto p-0 text-xs`, which Button's rules forbid. Most sites wait for the two additions in [Build first](#build-first): `size="inline"` and `variant="link-muted"`.

Ownership:

- Wrapping multi-line Buttons (`h-auto min-h-7 whitespace-normal pointer-coarse:min-h-11`, 45 lines, most in Automations and Memory, some on `variant="link"`) belong to [control-heights](control-heights.md) and [touch-targets](touch-targets.md). The link variant on them is already right.
- A hand-drawn focus ring on a link button (`focus-visible:ring-1 focus-visible:ring-ring`) disappears with the move, but the ring itself is counted by [focus-rings](focus-rings.md).
- Copy state on a link-styled path is [copy-buttons](copy-buttons.md); a link action inside a notice is [notices](notices.md).
- Real links (`<a href>`) drawn as underlined text belong here too, but stay as they are: the inventory lists them under Left alone so the [census](README.md#census) knows their owner.

## Spot it

| Variant | Real snippet | Where |
| --- | --- | --- |
| `variant="link"` resized into a line | `<Button variant="link" size="sm" className="h-auto p-0 text-xs underline underline-offset-4 hover:underline">` | `apps/app/src/components/git-diff/GitDiffCardBody.tsx` (3), `apps/app/src/components/code/OmnyoSourceCode.tsx`, `plugins/account-pool/app.tsx` (`align-baseline text-sm text-foreground underline`), `plugins/automations/workflow-panel.tsx`. A ghost Button made into a link: `apps/app/src/components/permissions/MacosAppDragTile.tsx` (`h-auto px-0 py-0 text-[11px] font-medium text-primary hover:bg-transparent hover:underline`). A muted link with an icon: `apps/app/src/components/plugin/management/OpenPluginGuideButton.tsx` (`px-0 text-muted-foreground hover:text-foreground`) |
| Raw button, primary text, underline on hover | `<button type="button" className="text-primary hover:underline disabled:opacity-50">change</button>` | `apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx`; `plugins/tasks/views/activity/comment-author.tsx` (`truncate font-semibold text-primary`); `standalone-plugins/stats/components/stats-overview.tsx` (`font-medium text-primary underline-offset-4`); `plugins/team-chat/app/SlackImportView.tsx` "Select all" (`text-xs font-medium text-primary`) |
| Raw button, underlined at rest, colour of the text around it | `<button className="rounded-sm underline underline-offset-2 hover:text-foreground …">Check microphone access</button>` | `apps/app/src/components/settings/VoiceInputSettingsSection.tsx`; `apps/app/src/components/thread/user-questions/NativeThreadAttention.tsx` `AttentionThreadLink` (`text-foreground underline decoration-dotted`); `plugins/plugin-api-docs/src/annotation.tsx` (`underline decoration-border underline-offset-2`); `standalone-plugins/glance/components/project-image.tsx` "Retry image", "View image" (`underline`) |
| Muted text action or Show more | `<button aria-expanded={expanded} className="block rounded-sm text-left text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline …">` | `plugins/storage-retention/app.tsx` `ShowMoreToggle` and the thread title in `ExternalWorktrees`; `apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx` "Show N quick steps" (`text-xs text-subtle-foreground underline decoration-border`, `min-h-7 … pointer-coarse:min-h-11`); `apps/app/src/components/tools/plugin-detail-table.tsx` "Show full description"; `plugins/team-chat/app/ChannelTimeline.tsx` "replied to a thread" (`text-caption text-muted-foreground`); `standalone-plugins/glance/components/status-banner.tsx` "+N more"; `apps/app/src/components/onboarding/OnboardingViews.tsx` `ProjectsStep` "Select all", "Select none" (`enabled:hover:text-foreground`, no underline). With no underline at all: `ToolCallDetailBlock.tsx` "Show less", `conversation-message-overflow.tsx` (both toggles), `TerminalFrame.tsx` "Got it", `OnboardingViews.tsx` "Check again", the alternate action and "Show terminal", `stats-overview.tsx` "Open chat", Workspace GitHub's "Show more checks", "Show full description", "Clear", "+N with nothing open" (`workbench.tsx:361`) and "N more" with a chevron (`workbench.tsx:833`), `ThreadContextWindowIndicator.tsx` "Show details" (phone only), `ThreadTimelineRows.tsx` "Show earlier messages" (`text-xs text-muted-foreground`, no hover), `info-list.tsx` `InfoListMoreRow` ("N more", subtle `text-2xs` from `INFO_LIST_QUIET_CONTROL_CLASS`), Team Chat's channel topic and "Add a topic" in the header (`plugins/team-chat/app.tsx`), the project crumb in Tasks' top bar (`plugins/tasks/shell/topbar.tsx`), Report Bug's "Add follow-up email (optional)", Team Chat's bookmark "Remove" in channel details (`plugins/team-chat/app.tsx`, `text-muted-foreground hover:text-destructive-text`) |
| A Show more strip with padding or a fill | `<button className="block w-full border-t border-border px-3 py-1.5 text-left text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground">Show 4 more lines</button>` | `apps/app/src/components/thread/pending-interactions/ThreadPendingInteractionBanner.tsx` `CommandPreview`; `apps/app/src/components/thread/timeline/TerminalOutputBlock.tsx` "Show full command" (`px-4 py-1.5 text-2xs`, inset focus ring); the timeline's middle fold "… N steps" in `ThreadTimelineRows.tsx` (`w-full gap-3 text-timeline-meta`, a 20 px `…` slot on the rail column) |
| A title that opens its item | `<button type="button" onClick={() => onOpenThread(group.threadId)} className="truncate text-left text-sm font-medium text-foreground hover:underline">` | `standalone-plugins/decisions/app.tsx`; `standalone-plugins/tidy/app.tsx` `EntryCard` (`font-semibold text-foreground decoration-border`, `title="Open this chat"`); `standalone-plugins/tidy/ArchiveApproval.tsx` `ChatList`; the thread title in the archived-chat toast (`apps/app/src/components/thread/ArchivedThreadToastDescription.tsx`, no colour, `title` repeating it); Leftover Processes' `ChatGroup` title (`font-semibold text-foreground hover:text-muted-foreground` and a ChevronRight); underlined on hover through a `group` span: Storage Retention's `ThreadTitle` (with inline `Pill` tags) and Workspace GitHub's Launchpad lines (`group-enabled:group-hover:underline`, a tone icon first). Drawn by plugin CSS: Canvas's `.cnv-project-chat-title` and `.cnv-project-section-title`, State Machines' `.stm-attention-machine` (muted, underline on hover) |
| A title that expands its row or itself | `<button aria-expanded={expanded} aria-controls={detailId} className="inline-flex min-w-0 … font-medium text-foreground after:absolute after:inset-0 …">{host.name}<Icon name="ChevronDown" … /></button>` | `apps/app/src/components/settings/UpdatesSettingsSection.tsx` `MachineUpdateRow` (the machine name opens the row's details; `after:inset-0` makes the whole row the hit area); `apps/app/src/components/thread/ThreadInboxReason.tsx` `NeedsYouLip` (the reason text switches between `truncate` and `whitespace-normal break-words`); Glance's goal in `standalone-plugins/glance/components/card.tsx` (the whole muted goal paragraph, `line-clamp-2` until clicked, no `aria-expanded`) |
| A menu trigger drawn as link text | `<button type="button" className="flex items-center gap-0.5 rounded-sm font-medium text-foreground hover:underline …">{project.name}<Icon name="ChevronDown" … /></button>` | `apps/app/src/components/onboarding/OnboardingViews.tsx` `AutomationsStep` ("Runs in ▾") |
| Plugin CSS link classes | `.stm-link { padding: 0; color: inherit; font: inherit; text-decoration: underline; text-decoration-color: color-mix(in oklab, var(--foreground) 35%, transparent) }` | `standalone-plugins/state-machines`: `.stm-link` (`src/styles/base.css`, used in `src/ui/log/InstanceLog.tsx`), `.stm-text-button` (`src/styles/inspector.css`, 12 px muted, used in `src/ui/inspector/StateInspector.tsx`, `src/ui/instance/LiveInspector.tsx`); `standalone-plugins/skill-discovery`: `.sd-link-button` (`app.css`, 24 px, faint underline, used in `library-page.tsx` 4 times and `prompt-browser.tsx`); State Machines' `.stm-meta-link` (`src/styles/chrome.css`, muted 12 px, underline on hover, used in `MachinePage.tsx` 3 times and `MachineHub.tsx`); Workdesk's `.wd-footer li button` (`app.css:768`, the "chats without a checkpoint" list in `views.tsx`); Skill Discovery's breadcrumb steps, bare buttons in `nav.sd-crumb` styled by `.sd-crumb button` (`app.css:449`, muted 12 px, a fill on hover, used twice in `library-page.tsx`) |

Of the raw ones only `ThreadTimelineRows` "Show N quick steps" and `ThreadContextWindowIndicator` "Show details" grow on touch. Several draw no focus ring of their own: `ProjectMachineSetupDialog`, `comment-author`, `stats-overview`, `SlackImportView`, `decisions`, the storage-retention thread title, glance's `project-image` and team-chat's "replied to a thread".

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app/src`, `packages/*` | `import { Button } from "@omnyo/shared-ui/button";` |
| `plugins/*` | `import { Button } from "@/components/ui/button";` Required in the forkable plugins listed in `scripts/forkable-plugins.json` (here `plugin-api-docs`, `tasks`, `account-pool`, `automations`). `team-chat` and `storage-retention` import `@omnyo/shared-ui/<module>`; follow the file's other shared imports. |
| `standalone-plugins/*` | `import { Button } from "@omnyo/shared-ui/button";` (every standalone plugin in this repository imports `@omnyo/shared-ui/<module>`). `decisions`, `glance`, `stats`, `tidy`, `state-machines` and `skill-discovery` already depend on `"@omnyo/shared-ui": "workspace:*"`. |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/button.json` (from `packages/plugin-registry/r/button.json`), then `@/components/ui/button`. |

### Pick the variant and size

| The hand-written one | Becomes |
| --- | --- |
| Primary text (`text-primary`), underline on hover | `variant="link" size="inline"` |
| Muted or subtle text, foreground on hover (`text-muted-foreground`, `text-subtle-foreground`, `.stm-text-button`) | `variant="link-muted" size="inline"` |
| Colour of the text around it, underlined at rest (`underline`, `.stm-link`, `.sd-link-button`) | `variant="link-muted" size="inline"` in muted text, `variant="link" size="inline"` in foreground or coloured text; add `className="underline"` to keep the resting underline |
| A title that opens its item (`text-foreground`, `font-medium` or `font-semibold`, `hover:underline`) | `variant="link" size="inline"` inside the element that sets the title's type |
| A title that expands its row or itself (`aria-expanded`) | `variant="link" size="inline"`; keep `aria-expanded` and `aria-controls` |
| A Show more strip with padding, a full width or a hover fill | `variant="link-muted" size="inline"` inside a wrapper that keeps the padding and the edge; the fill goes |
| `variant="link"` with `h-auto p-0` or `px-0 py-0` | Same variant, `size="inline"`; delete the `className` except placement and `underline` |

### Every variant

1. Replace the element with `<Button type="button" variant="…" size="inline">`. Keep `onClick`, `disabled`, `aria-expanded`, `aria-controls`, `aria-label` and `key`.
2. Move the type to the wrapper. `size="inline"` takes font size, weight and line height from the text around it, so `text-xs`, `text-caption`, `font-medium` or `font-semibold` on the old button go onto the nearest wrapper (`<p>`, `<span>`, the heading) unless the wrapper already sets them.
3. Delete every class that sets colour, hover colour, underline offset or colour (`underline-offset-2`, `decoration-dotted`, `decoration-border`), radius, padding, height, focus ring, `cursor-pointer` and `disabled:opacity-50`. The variant and Button's base do all of these. Keep placement (`ml-auto`, `self-start`, `shrink-0`, `mt-2`, `block` becomes nothing) and `underline` where the site underlined at rest.
4. For a label that must truncate (titles), add `className="min-w-0 max-w-full"` and wrap the text in `<span className="truncate">`, as [Button](../components/button.md#rules) asks.
5. Drop a `title` that repeats the visible text (`comment-author`, `stats-overview`). A `title` that adds something ("Open this chat") becomes a [Tooltip](../components/tooltip.md) or goes.

### Resized `variant="link"` → `size="inline"`

```tsx
// Before: apps/app/src/components/git-diff/GitDiffCardBody.tsx
<Button
  variant="link"
  size="sm"
  className="h-auto p-0 text-xs underline underline-offset-4 hover:underline"
  onClick={…}
>

// After: the surrounding line sets text-xs
<Button variant="link" size="inline" className="underline" onClick={…}>
```

```tsx
// Before: apps/app/src/components/ui/app-toast.tsx
<Button
  type="button"
  variant="link"
  size="sm"
  className="h-auto shrink-0 px-0 py-0 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
  onClick={onShowMore}
>
  Show more
</Button>

// After
<Button type="button" variant="link-muted" size="inline" className="shrink-0 underline" onClick={onShowMore}>
  Show more
</Button>
```

`MacosAppDragTile.tsx` is a ghost `xs` Button restyled as a link: `variant="link" size="inline"` inside a wrapper with `text-caption font-medium` (11 px). `OpenPluginGuideButton.tsx` keeps its icon: `variant="link-muted" size="inline" className="shrink-0"`; the gap drops from 6 px to the inline size's 4 px.

### Raw button in a sentence → `variant="link" size="inline"`

```tsx
// Before: apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx
<p className="break-all text-xs text-muted-foreground">
  into <span className="text-foreground">{clonePath ?? "…"}</span>{" "}
  <button
    type="button"
    className="text-primary hover:underline disabled:opacity-50"
    disabled={pending}
    onClick={…}
  >
    change
  </button>
</p>

// After
<p className="break-all text-xs text-muted-foreground">
  into <span className="text-foreground">{clonePath ?? "…"}</span>{" "}
  <Button type="button" variant="link" size="inline" disabled={pending} onClick={…}>
    change
  </Button>
</p>
```

### Underlined at rest → keep `underline`

```tsx
// Before: apps/app/src/components/settings/VoiceInputSettingsSection.tsx
<button
  type="button"
  className="rounded-sm underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
  onClick={onRequestAccess}
>
  Check microphone access
</button>{" "}
to see available devices.

// After
<Button type="button" variant="link-muted" size="inline" className="underline" onClick={onRequestAccess}>
  Check microphone access
</Button>{" "}
to see available devices.
```

`NativeThreadAttention.tsx` (foreground text) and `glance/components/project-image.tsx` become `variant="link"` with `className="underline"`; the dotted underline becomes solid. Glance's "Retry image" sits in a `text-destructive-text` alert and turns `text-primary`. `plugins/plugin-api-docs/src/annotation.tsx` becomes `variant="link-muted"` with `className="underline"`; keep its `aria-label` and move its `title` to a Tooltip ([tooltips](tooltips.md)).

### Muted action or Show more → `variant="link-muted" size="inline"`

```tsx
// Before: plugins/storage-retention/app.tsx
function ShowMoreToggle({ expanded, total, onToggle, className }: …) {
  return (
    <button
      className={cn(
        "block rounded-sm text-left text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
      aria-expanded={expanded}
      onClick={onToggle}
    >
      {expanded ? "Show fewer" : `Show ${(total - PREVIEW_COUNT).toLocaleString()} more`}
    </button>
  );
}

// After
function ShowMoreToggle({ expanded, total, onToggle, className }: …) {
  return (
    <div className={cn("text-xs", className)}>
      <Button type="button" variant="link-muted" size="inline" aria-expanded={expanded} onClick={onToggle}>
        {expanded ? "Show fewer" : `Show ${(total - PREVIEW_COUNT).toLocaleString()} more`}
      </Button>
    </div>
  );
}
```

The raw `<button>` had no `type`; Button's `type="button"` keeps it from submitting a form. `ThreadTimelineRows.tsx` drops `min-h-7 … pointer-coarse:min-h-11`: the inline size's hit area gives 28 px with a mouse and 36 px on touch around a 20 px line. `plugin-detail-table.tsx` keeps `aria-controls` and moves `mt-2 text-xs font-medium` to a wrapper. `OnboardingViews.tsx` "Select all" and "Select none" had no underline and gain one on hover.

### Title that opens its item → `variant="link" size="inline"`

```tsx
// Before: standalone-plugins/decisions/app.tsx
<div className="min-w-0">
  <button
    type="button"
    onClick={() => onOpenThread(group.threadId)}
    className="truncate text-left text-sm font-medium text-foreground hover:underline"
  >
    {group.title}
  </button>

// After
<div className="min-w-0 text-sm font-medium">
  <Button type="button" variant="link" size="inline" className="min-w-0 max-w-full" onClick={() => onOpenThread(group.threadId)}>
    <span className="truncate">{group.title}</span>
  </Button>
```

The title turns from `text-foreground` to `text-primary`. In the default palette `--primary` (`oklch(0.27 0.014 268)` light, `oklch(0.82 0.008 267)` dark) is close to the ink (`oklch(0.25 0.012 268)`, `oklch(0.897 0.01 267)`); in other palettes it is a hue. See Open questions. Do the same for `tidy/app.tsx` `EntryCard`, `tidy/ArchiveApproval.tsx` `ChatList` (which wraps with `break-words` instead of truncating: leave out the `truncate` span), `plugins/tasks/views/activity/comment-author.tsx` and `standalone-plugins/stats/components/stats-overview.tsx` (keeps `disabled={loading}`).

More titles that open their item:

| Site | After |
| --- | --- |
| `apps/app/src/components/thread/ArchivedThreadToastDescription.tsx` | `variant="link" size="inline" className="min-w-0 max-w-full"` around `<span className="truncate"><ThreadTitle … /></span>`, inside a `min-w-0 flex-1` span; drop `rounded-sm`, the focus ring and the `title` that repeats the text. The title turns from the toast's text colour to `text-primary`. |
| `standalone-plugins/leftover-processes/components/panel.tsx` `ChatGroup` | `variant="link" size="inline" className="min-w-0"` with a `truncate` span and the ChevronRight (Button sizes it to 16 px); `text-sm font-semibold` moves to the row. Drop `rounded-sm`, `FOCUS_RING_CLASS` and `hover:text-muted-foreground`: the title underlines on hover instead of fading. |
| `plugins/storage-retention/app.tsx` `ThreadTitle` | `variant="link" size="inline" className="block min-w-0 break-words"` with `type="button"`, inside a `text-sm` wrapper. `block` replaces Button's `inline-flex` so the title and its `inline-block` `Pill` tags flow and wrap as text; the `group` span goes, because the variant underlines the text (an `inline-block` pill is not underlined). Drop the `title` that repeats it. |
| `standalone-plugins/workspace-github/app.tsx` `InspectorSummary` Launchpad lines | `variant="link" size="inline"` keeping the tone `Icon` and `disabled={sum(line.groups) === 0}`; the `group` span and `h-7` go. `text-sm` moves to the `ul`; give it `gap-3` so the lines keep their 32 px pitch. A disabled line fades with Button's `disabled:opacity-50` instead of turning muted. |
| `standalone-plugins/canvas/components/project-chat.tsx` (`.cnv-project-chat-title`) | `variant="link" size="inline" className="min-w-0 max-w-full"` with the `ThreadTitle` in a `truncate` span; the card header sets the type. "Open this chat here" becomes a [Tooltip](../components/tooltip.md). `.cnv-project-chat-title` also styles two spans (`project-chat.tsx:566`, `:714`), so delete only its button reset (`padding`, `border`, `background`, `cursor`) in `project.css:1172`. |
| `standalone-plugins/canvas/components/project.tsx` (`.cnv-project-section-title`) | `variant="link" size="inline" className="min-w-0 max-w-[45%]"` with the title in a `truncate` span; the section header sets `text-base font-semibold`. Keep `tabIndex={-1}`; "Go to this section" becomes a Tooltip. Delete `.cnv-project-section-title` and its `:hover` (`project.css:330`, `:348`): the negative margin, padding and hover fill go. |
| `standalone-plugins/state-machines/src/ui/attention/AttentionCard.tsx` (`.stm-attention-machine`) | `variant="link-muted" size="inline"` in a `text-sm font-medium` wrapper; drop `m-0`. Delete `.stm-attention-machine`, its `:hover` and its entry in the `:focus-visible` list (`attention.css:38`, `:49`, `:55`). |

### Title that expands its row or itself → `variant="link" size="inline"`

```tsx
// Before: apps/app/src/components/settings/UpdatesSettingsSection.tsx MachineUpdateRow
<span className="flex min-w-0 items-baseline gap-2">
  <button
    type="button"
    aria-expanded={expanded}
    aria-controls={detailId}
    className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-sm text-left font-medium text-foreground after:absolute after:inset-0 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
    onClick={onToggle}
  >
    <span className="min-w-0 truncate">{host.name}</span>
    <Icon aria-hidden name="ChevronDown" className={cn("size-3.5 shrink-0 text-subtle-foreground", DISCLOSURE_CHEVRON_TRANSITION, expanded && "rotate-180")} />
  </button>
  {/* tags */}
</span>

// After: the wrapper sets the weight; the row stays the hit area
<span className="flex min-w-0 items-baseline gap-2">
  <span className="min-w-0 font-medium">
    <Button
      type="button"
      variant="link"
      size="inline"
      aria-expanded={expanded}
      aria-controls={detailId}
      className="static max-w-full after:inset-0 pointer-coarse:after:inset-0"
      onClick={onToggle}
    >
      <span className="truncate">{host.name}</span>
      <Icon aria-hidden name="ChevronDown" className={cn("text-subtle-foreground", DISCLOSURE_CHEVRON_TRANSITION, expanded && "rotate-180")} />
    </Button>
  </span>
  {/* tags */}
</span>
```

The inline size draws its hit area with `relative` and an `::after` 4 px above and below the text. `static` and `after:inset-0` (also under `pointer-coarse:`) hand the `::after` back to the row's `relative` grid, so a click anywhere on the row still opens it, as today. The chevron grows to 16 px.

`apps/app/src/components/thread/ThreadInboxReason.tsx` `NeedsYouLip`: wrap the Button in `<span className="min-w-0 flex-1 text-xs leading-5 font-medium">` and put the text in `<span className={expanded ? "whitespace-normal break-words" : "truncate"}>`; the Button takes `className="max-w-full"`. Keep `aria-expanded`; drop `rounded-sm`, the focus ring and the `title` that repeats the text.

`standalone-plugins/glance/components/card.tsx` goal: `variant="link-muted" size="inline" className="block w-full"` inside a `text-xs leading-snug` wrapper, adding `aria-expanded={goalExpanded}`. Keep the inner span that sets `line-clamp-2` until expanded, and the subtle "Goal" label in it. `block` replaces Button's `inline-flex` so the clamp and the wrapping work as text, as in storage-retention's `ThreadTitle`; `size="inline"` already wraps (`whitespace-normal`). Drop `cursor-pointer` and the focus ring.

### Show more strip → a link in a padded wrapper

```tsx
// Before: apps/app/src/components/thread/pending-interactions/ThreadPendingInteractionBanner.tsx CommandPreview
<button
  type="button"
  onClick={() => setShowsAllLines((value) => !value)}
  className={cn(
    "block w-full border-t border-border px-3 py-1.5 text-left text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground",
    CONTROL_HOVER_TRANSITION,
  )}
>
  {showsAllLines ? "Show less" : `Show ${hiddenLineCount} more lines`}
</button>

// After: the strip is a wrapper; the hover fill goes
<div className="border-t border-border px-3 py-1.5 text-xs">
  <Button type="button" variant="link-muted" size="inline" onClick={() => setShowsAllLines((value) => !value)}>
    {showsAllLines ? "Show less" : `Show ${hiddenLineCount} more lines`}
  </Button>
</div>
```

The click target shrinks from the whole strip to the label and its inline hit area. The frame around the preview (`rounded-lg border border-border bg-card`) is [cards](cards.md)'.

| Site | After |
| --- | --- |
| `apps/app/src/components/thread/timeline/TerminalOutputBlock.tsx` "Show full command" | `variant="link-muted" size="inline"` in a `px-4 py-1.5 text-2xs` wrapper; keep `aria-expanded`. The inset focus ring goes: Button draws its own. |
| `apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx` middle fold | `variant="link-muted" size="inline" className="w-full justify-start gap-3"`, keeping `data-testid="timeline-middle-fold"`, the 20 px `…` slot span (so it stays on the rail column) and the `truncate` label. `justify-start` and `gap-3` replace Button's centring and 4 px gap; `text-timeline-meta` becomes muted and the hand ring goes. |

### More muted actions

| Site | After |
| --- | --- |
| `apps/app/src/components/thread/timeline/ThreadContextWindowIndicator.tsx` "Show details" | `variant="link-muted" size="inline"` in a `ml-auto mt-2 text-xs max-md:pointer-coarse:mt-3 max-md:pointer-coarse:text-sm` wrapper; keep `aria-expanded`, `aria-controls` and the turning chevron (its `svg` has `data-icon-root`, so Button sizes it to 16 px). `pointer-coarse:py-1` goes: the inline hit area grows on touch. |
| `apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx` `TimelineRowsList` "Show earlier messages" | `variant="link-muted" size="inline"` in a `mx-auto mb-3 text-xs` wrapper. It gains a hover colour and underline. |
| `apps/app/src/components/secondary-panel/info/info-list.tsx` `InfoListMoreRow` | `variant="link-muted" size="inline"` in a `text-2xs` wrapper that keeps the indent style; keep `aria-expanded`, the leading caret slot and the chevron. The `li` keeps its indent guides. The row loses its `h-6` and `focus-visible:bg-state-hover`. |
| `plugins/team-chat/app.tsx` channel topic, "Add a topic" | `variant="link-muted" size="inline" className="hidden max-w-full @md:inline-flex"` with the text in a `truncate` span; `text-xs` (topic) or `text-caption` ("Add a topic") moves to the header line. "Edit topic & details" becomes a Tooltip ([tooltips](tooltips.md) counts it). |
| `plugins/tasks/shell/topbar.tsx` `TasksTopbar` project crumb | `variant="link-muted" size="inline" className="hidden min-w-0 gap-2 @md:inline-flex"`, keeping the colour swatch span and the name in a `truncate` span. |
| `standalone-plugins/report-bug/app.tsx` "Add follow-up email (optional)" | `variant="link-muted" size="inline"` in a `text-xs` wrapper, keeping the Mail icon; the gap drops from 6 px to 4 px. |
| `standalone-plugins/workspace-github/components/workbench.tsx` "+N with nothing open", "N more" | `variant="link-muted" size="inline"`; the first in a `mx-1.5 pl-8 text-xs` wrapper, the second keeps its ChevronDown and moves `pl-9 text-xs` to its `li`. `h-6`, `h-7` and `rounded-md` go. |
| `apps/app/src/components/onboarding/OnboardingViews.tsx` "Check again", the alternate action, "Show terminal" | `variant="link-muted" size="inline"`; the surrounding line already sets muted `text-xs`. "Check again" keeps its icon. |
| `plugins/team-chat/app.tsx` `TeamChatPanel` bookmark "Remove" (channel details, Bookmarks) | `variant="link-muted" size="inline" className="shrink-0"`; the bookmark row already sets `text-xs`. The red hover goes: Button has no quiet destructive look (see [buttons](buttons.md)' open question), and the row's context menu keeps "Remove bookmark" in its destructive tone. |

### Menu trigger drawn as link text

```tsx
// Before: apps/app/src/components/onboarding/OnboardingViews.tsx AutomationsStep
<DropdownMenuTrigger asChild>
  <button type="button" className="flex items-center gap-0.5 rounded-sm font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
    {project.name}
    <Icon name="ChevronDown" aria-hidden className="size-3" />
  </button>
</DropdownMenuTrigger>

// After: the wrapping span sets font-medium
<DropdownMenuTrigger asChild>
  <Button type="button" variant="link" size="inline">
    {project.name}
    <Icon name="ChevronDown" aria-hidden />
  </Button>
</DropdownMenuTrigger>
```

The chevron grows from 12 px to Button's 16 px icon size; that is Button's rule, not a choice here.

### Plugin CSS link classes

| Class | Becomes | Then delete |
| --- | --- | --- |
| `.stm-link` (InstanceLog "Load older", and the agent's chat title that opens the chat at `InstanceLog.tsx:405`) | `variant="link-muted" size="inline" className="underline"` | `.stm-link`, `.stm-problem .stm-link`, `.stm-link:disabled` in `src/styles/base.css` |
| `.stm-text-button` (StateInspector "Show full prompt", LiveInspector "View log") | `variant="link-muted" size="inline"` in a `text-xs font-medium` wrapper | `.stm-text-button` and its `:hover`, `:focus-visible` and `svg` rules in `src/styles/inspector.css` |
| `.sd-link-button` (library page Reset, collection chips, Undo; prompt browser Retry) | `variant="link-muted" size="inline" className="underline"` | `.sd-link-button` in `app.css` (four rules, including the `:hover` and the shared `.sd-link-button, .sd-icon-button` rule: keep `.sd-icon-button` there) |
| `.stm-meta-link` (`MachinePage.tsx:111` Show more runs, `:370` more chats, `:388` View log; `MachineHub.tsx:62` unpublished changes) | `variant="link-muted" size="inline"` in a `text-xs` wrapper. Keep `stm-runs-more` for its placement until [spacing-literals](spacing-literals.md) moves it; keep `aria-expanded` | `.stm-meta-link`, `:hover` in `src/styles/chrome.css`, and its entry in the `:is(…):focus-visible` list (`:297`) |
| `.wd-footer li button` (Workdesk "chats without a checkpoint", `views.tsx:1319`, no `type`) | `<Button type="button" variant="link-muted" size="inline">`; keep the `↗` | `.wd-footer li button` and its `:hover` in `workdesk/app.css` |
| `.sd-crumb button` (Skill Discovery's "Collection path" and "Location" breadcrumbs, `library-page.tsx:1775`, `:1946`) | `variant="link-muted" size="inline"`; the `nav.sd-crumb` keeps its 12 px type and `›` separators | `.sd-crumb button` and its `:hover` in `app.css` (`:449`, `:457`); the hover fill goes |
| `.stm-attention-machine`, `.cnv-project-section-title`, `.cnv-project-chat-title` | See [More titles that open their item](#title-that-opens-its-item--variantlink-sizeinline) | As listed there |

### When Button lacks what a site needs

Do not keep a local copy. Add it to `packages/shared-ui/src/components/ui/button.tsx`, its catalog page `apps/app/src/components/ui/button.stories.tsx` and [Button](../components/button.md) in one commit, then migrate.

## Leave alone

| Site | Why |
| --- | --- |
| Buttons with `variant="link"` and a wrapping class constant (`plugins/memory/bot-remember.tsx`, `bot-knowledge-panel.tsx`, `plugins/automations/bot-home.tsx`, `bot-home-picker.tsx`, `src/bot-knowledge-link.tsx`, `src/slack-reply.tsx`, `src/discovery/review.tsx`, `apps/app/src/views/PluginPanelView.tsx`) | A link action on its own line with a long label. The class (`h-auto min-h-7 whitespace-normal pointer-coarse:min-h-11`) is shared with every other wrapping Button in those plugins and belongs to [control-heights](control-heights.md) and [touch-targets](touch-targets.md). The rules here do not match it. |
| `apps/app/src/components/ui/file-path-link.tsx` `FilePathLink`, `apps/app/src/components/secondary-panel/FilePreviewChrome.tsx` `FilePreviewPath`, `plugins/monaco-editor/components/FileToolbar.tsx` `CopyablePath` | Start-truncated file paths (`TruncateStart`, or `direction: rtl`), mono or `text-file-accent`. A path link is its own part; see [app parts](../app-parts.md) on start truncation. The copy state in two of them is a [copy-buttons](copy-buttons.md) site. |
| `apps/app/src/components/promptbox/AttachmentPreview.tsx` `FileAttachmentName` | Part of the composer's attachment chip, which [attachments](attachments.md) replaces with `AttachmentChip`. |
| `plugins/monaco-editor/app.tsx` `NoticeAction` | The action inside the editor's own notice; [notices](notices.md) moves the notice and its action together. |
| `plugins/theme-preview/theme-picker.tsx` "Retry theme" | The theme preview draws with inline styles from the previewed theme (`v("destructive-text", …)`), not the app's tokens. |
| Real links (`<a href>`, router `Link`, `Button asChild` around them) with `underline` or `hover:underline`: external pages (plugin authors and repositories, pull requests, GitHub branches and checks, install guides), app routes in Automations, Team Chat and Chat Topics, the `omnyo://` deep link in `MobileUpdateLogin.tsx`, `data:` downloads (`bot-connector-reply.tsx`, `profile-intake.tsx`), links in rendered Markdown (`PluginOverviewMarkdown.tsx`, Team Chat's `ChatMarkdown.tsx`, `managed-preview-link.tsx`) | They navigate; Button's `link` variant is for actions. Rule `real-link-underlined` lists them; Team Chat's `LightboxImage.tsx` download link moves with its lightbox ([app parts to share](app-parts-to-share.md)). Their touch heights (`min-h-7 pointer-coarse:min-h-11`) and outlines are [touch-targets](touch-targets.md)' and [focus-rings](focus-rings.md)'. |
| `apps/app/src/components/layout/AppShellFrame.tsx` "Skip to main content", `apps/app/src/components/secondary-panel/ThreadMetadataContent.tsx` `PullRequestRow` | Real links drawn without an underline: the skip link (`href="#main-content"`, hidden until focused) and the pull request row (`target="_blank"`). They navigate. |
| `plugins/plugin-api-docs/src/wireframes.tsx` | A drawing of the product. Its annotation targets and badges are `<a href="#surface-…">` boxes measured against the drawing (rule `wireframe-annotation-link`). |

### Link buttons inside a plugin toast

[Toasts](toasts.md) is in the same wave and deletes a toast box together with
its buttons. Skill Discovery's `.sd-toast` Undo (`library-page.tsx:2304`,
`.sd-link-button`) becomes the toast's `action`: migrate the toast first, or in
the same change, and the line leaves this inventory without a move.

## Check your work

- Search: `node scripts/design-system-inventory.mjs --page link-buttons.md --preview` lists what is left.
- App tests, one file at a time through the queue, for example `node scripts/build-queue.mjs --label link-buttons -- pnpm --filter @omnyo/app exec vitest run --config vitest.config.ts src/components/ui/app-toast.test.tsx`. Others: `src/components/ui/menu-metrics.test.ts` and `src/platform-behavior.test.tsx` (after Build first), and the test beside each file you touch (`src/components/onboarding/OnboardingViews.test.tsx`, `src/components/permissions/MacosAppDragTile.test.tsx`, `src/components/settings/VoiceInputSettingsSection.test.tsx`).
- Plugin tests: `node scripts/build-queue.mjs --label link-buttons -- pnpm --filter <package> test`. Packages: `omnyo-plugin-account-pool`, `omnyo-plugin-automations`, `omnyo-plugin-plugin-api-docs`, `omnyo-plugin-omnyo--storage-retention`, `omnyo-plugin-tasks`, `omnyo-plugin-team-chat`, and the standalone `omnyo-plugin-glance`, `omnyo-plugin-stats`, `omnyo-plugin-tidy`, `omnyo-plugin-state-machines`, `omnyo-plugin-decisions`, `omnyo-plugin-canvas`, `omnyo-plugin-leftover-processes`, `omnyo-plugin-omnyo--report-bug`, `omnyo-plugin-workdesk` and `omnyo-plugin-workspace-github`. `omnyo-plugin-skill-discovery` has no `test` script; check it in the app.
- Catalog: `pnpm --filter @omnyo/app storybook`, Components → Button (`components--button--overview`). Compare with the inline specimens in a sentence, a muted line and a truncated title.
- Light and dark: an inline link in body text must be told apart at rest. In the default palette a hover-only `link` in foreground text is not; keep or add `underline` there.
- Coarse pointer: the inline hit area reaches 36 px; check that two inline links on adjacent lines do not overlap.
- Forced colours: the link shows in the system text colour with its underline; focus shows Button's ring.
- Keyboard: Tab reaches every link button, Return or Space presses it, and the focus ring shows.

## Build first

`packages/shared-ui/src/components/ui/button.tsx` gets one size and one variant, derived from the 39 link buttons the page first listed (21 raw buttons, 9 styled by plugin CSS and 9 resized Buttons). A later check added 16 more muted ones (four `.stm-meta-link`, Workdesk's footer list and 11 muted actions with no underline), and the census 25 more raw ones: titles that open or expand their item, a clamped goal that expands in place, Show more strips, muted actions and breadcrumbs. They need the same two additions; the titles that expand their row also rely on overriding the inline hit area (`static after:inset-0`).

### `size="inline"`

| | |
| --- | --- |
| Name | `inline` in `buttonVariants` `size` |
| For | An action inside running text or a line of meta text, a Show more toggle, a title that opens its item |
| Box | No height and no padding: `h-auto p-0`. `gap-1` (4 px) between an icon and text. `rounded-sm` (4 px) for the focus ring. `text-left`, `align-baseline`, `whitespace-normal` so a long label wraps with the text. |
| Type | Inherits font size, weight and line height from the text around it, overriding the base `text-sm`, `font-normal` and `pointer-coarse:font-medium` (for example `text-[length:inherit] leading-[inherit]` and a weight that inherits). `Button` merges with `cn`; check in the catalog that a link inside `text-xs font-semibold` renders at 12 px semibold. |
| Hit area | `relative after:absolute after:inset-x-0 after:-inset-y-1 after:content-[''] pointer-coarse:after:-inset-y-2`: 28 px with a mouse and 36 px on touch around a 20 px line, without moving the text. Same technique as `Checkbox` (`after:-inset-1 pointer-coarse:after:-inset-3.5`). |
| Touch | No `pointer-coarse:` height. The 36 px hit area meets the touch rule: a control smaller than its target draws an `::after` hit area so the layout does not grow ([Touch targets](../foundations/touch.md#touch-targets)). |
| Icons | Button's `[&_[data-icon-root]]:size-4` stays. |
| With other variants | Meant for `link` and `link-muted`. Not shown in the catalog with filled variants. |

### `variant="link-muted"`

| | |
| --- | --- |
| Name | `link-muted` in `buttonVariants` `variant` |
| Classes | `text-muted-foreground underline-offset-4 hover:text-foreground hover:underline` |
| Cursor | Sets `data-link-cursor=""` like `link` (change `variant === "link"` in `Button` to cover both), so `platform-behavior.css` keeps the hand cursor on desktop |
| Press feedback | None, like `link` |
| Disabled | Button's base `disabled:opacity-50` |
| For | Show more, Select all, "replied to a thread", an action inside muted helper text |

### Where it lands

- Source: `packages/shared-ui/src/components/ui/button.tsx`; the registry item `packages/plugin-registry/r/button.json` is regenerated with `pnpm --filter @omnyo/plugin-registry generate` through the queue.
- Catalog: `apps/app/src/components/ui/button.stories.tsx` gets an Inline section: `link` and `link-muted` at `size="inline"` in a `text-sm` sentence, in a `text-xs` muted line, with `underline`, as a truncated title, and disabled. Example: `apps/app/.ladle/catalog/examples/button.tsx`. Page: [Button](../components/button.md) (Variants and sizes, Rules).
- Tests: `apps/app/src/components/ui/menu-metrics.test.ts` loops over every size and expects a fine height, a coarse height, `font-normal` and `pointer-coarse:font-medium`; give `inline` its own case. `apps/app/src/platform-behavior.test.tsx` checks the link cursor; add `link-muted`.

## Inventory

```inventory
{
  "rules": [
    {"id": "machine-name-toggle", "tag": "button", "pattern": "aria-controls=\\{detailId\\}", "paths": ["apps/app/src/components/settings/UpdatesSettingsSection.tsx"], "note": "Use `variant=\"link\" size=\"inline\"` for the machine name in `MachineUpdateRow`. Keep `aria-expanded`, `aria-controls`, the rotating chevron and the surrounding `font-medium` span. Preserve the row-wide hit area with `static after:inset-0 pointer-coarse:after:inset-0`."},
    {"id": "native-destinations", "tag": "a", "pattern": "\\shref=", "unless": "\\sclass(?:Name)?=", "fileTypes": ["ts", "tsx", "jsx", "js", "html"], "exclude": ["packages/shared-ui/src/components/ui/", "packages/plugin-registry/", "re:/testing/"], "leave": true, "note": "Plain links and anchors under `Button asChild` retain navigation, route handling, downloads, link context menus and modifier clicks. Keep the original `target` and `rel`. The server move response is static HTML."},
    {"id": "download-anchor", "pattern": "(?:anchor|link) = document\\.createElement\\(\"a\"\\)", "paths": ["apps/app/src/lib/download-blob.ts", "plugins/automations/workflow-panel-shared.ts", "plugins/team-chat/app/SlackImportView.tsx", "standalone-plugins/self-improvement/draft.ts", "standalone-plugins/skill-discovery/skill-inspector.tsx", "standalone-plugins/stats/components/stats-format.ts"], "leave": true, "note": "Programmatic downloads use a temporary anchor with a filename. Preserve object URL cleanup. There is no visible control here.", "census": "dom-element"},
    {"id": "inline-activation", "tag": "span", "pattern": "role=\"link\"", "paths": ["apps/app/src/components/thread/timeline/ConversationMessageMentions.tsx", "apps/app/src/components/thread/timeline/TimelineTitleView.tsx"], "leave": true, "note": "An inline mention or title segment activates a callback without an href. Keep the focus stop, Enter and Space handling, propagation guard and any clipboard attributes. A block-sized button would break the surrounding text."},
    {
      "id": "link-restyled",
      "pattern": "[\"'`](?=[^\"'`]*\\bh-auto\\b)(?=[^\"'`]*(?<![\\w:-])(?:p|px)-0(?![\\w.-]))",
      "fileTypes": ["tsx", "ts"],
      "exclude": ["packages/shared-ui/src/components/ui/", "packages/plugin-registry"],
      "note": "A Button squeezed into a line with `h-auto p-0` (or `px-0 py-0`). Use `size=\"inline\"` with `variant=\"link\"` or `\"link-muted\"`."
    },
    {
      "id": "raw-underlined-button",
      "tag": "button",
      "pattern": "(?<![\\w-])(?:[\\w-]+:)*underline(?![\\w-])",
      "exclude": ["packages/shared-ui/src/components/ui/", "packages/plugin-registry/", "re:/testing/", "apps/app/src/components/ui/file-path-link.tsx", "apps/app/src/components/secondary-panel/FilePreviewChrome.tsx", "apps/app/src/components/promptbox/AttachmentPreview.tsx", "plugins/monaco-editor/", "plugins/theme-preview/"],
      "note": "A raw `<button>` drawn as a link: underlined at rest (`underline`) or on hover (`hover:underline`). Primary text → `variant=\"link\" size=\"inline\"`; muted or subtle text → `variant=\"link-muted\" size=\"inline\"`; a title in foreground text → `variant=\"link\" size=\"inline\"`; add `className=\"underline\"` where it underlined at rest. Skips the start-truncated paths, the attachment name, the editor's notice action and the theme preview (Leave alone)."
    },
    {
      "id": "muted-text-button",
      "tag": "button",
      "pattern": "^(?=.*(?<![\\w:-])text-(?:muted|subtle)-foreground(?![\\w/-]))(?=.*(?<![\\w-])hover:text-foreground(?![\\w/-]))",
      "unless": "(?<![\\w-])(?:[\\w-]+:)*underline(?![\\w-])|(?<![\\w-])(?:[\\w-]+:)*bg-|(?<![\\w-])size-\\d|(?<![\\w-])border(?:-[trblxy])?(?![\\w-])|\\brounded-(?:md|lg|xl|full)\\b|(?<![\\w-])px-[2-9]|(?<![\\w-])p-\\d|\\brole=|aria-current=|aria-hidden=|cursor-default",
      "exclude": ["packages/shared-ui/src/components/ui/", "packages/plugin-registry/", "re:/testing/"],
      "note": "A raw `<button>` in muted or subtle text that turns foreground on hover, with no fill, border or padding: Show more, Show less, Clear, a header topic, a breadcrumb. → `variant=\"link-muted\" size=\"inline\"`; type and placement go on a wrapper. Skips filled, bordered and padded buttons, icon buttons, step markers and picker rows."
    },
    {
      "id": "plugin-css-title-button",
      "tag": "button",
      "pattern": "className=\"(?:cnv-project-chat-title|cnv-project-section-title|stm-attention-machine)(?![\\w-])",
      "paths": ["standalone-plugins"],
      "note": "A raw title button drawn by plugin CSS: Canvas's chat and section titles, State Machines' machine name on an attention card. Canvas titles → `variant=\"link\" size=\"inline\"` with a `truncate` span; `.stm-attention-machine` → `variant=\"link-muted\" size=\"inline\"`."
    },
    {
      "id": "plugin-link-class",
      "pattern": "className=\"(?:sd-link-button|stm-link|stm-text-button|stm-meta-link)(?:\\s[^\"]*)?\"",
      "paths": ["standalone-plugins"],
      "fileTypes": ["tsx"],
      "note": "A raw button styled as a link by plugin CSS. Use `Button variant=\"link-muted\" size=\"inline\"`."
    },
    {
      "id": "plugin-link-css",
      "pattern": "(?:^|[\\s,])\\.(?:sd-link-button|stm-link|stm-text-button|stm-meta-link|stm-attention-machine|cnv-project-section-title|wd-footer li button|sd-crumb button)(?![\\w-])[^{]*[{,]\\s*$",
      "unless": ":focus-visible",
      "paths": ["standalone-plugins"],
      "fileTypes": ["css"],
      "note": "The plugin CSS behind those classes, Workdesk's footer list rule and Skill Discovery's breadcrumb buttons (`.sd-crumb button`). Delete with the last user. `:focus-visible` lines are counted by focus-rings."
    },
    {
      "id": "real-link-underlined",
      "tag": "a",
      "pattern": "^(?=.*\\bhref=)(?=.*(?<![\\w-])(?:[\\w-]+:)*underline(?![\\w-]))",
      "exclude": ["packages/shared-ui/src/components/ui/", "packages/plugin-registry/", "re:/testing/", "plugins/team-chat/app/LightboxImage.tsx"],
      "leave": true,
      "note": "A real link (`<a href>`) underlined at rest or on hover: an external page, an app route, a deep link, a `data:` download, a link in rendered Markdown. It navigates, so it stays an `<a>`; Button's link variants are for actions. Its touch height and focus outline are counted by touch-targets and focus-rings. Skips Team Chat's `LightboxImage` download link, which app-parts-to-share moves with the lightbox."
    },
    {
      "id": "wireframe-annotation-link",
      "tag": "a",
      "pattern": "href=\\{`#surface-",
      "paths": ["plugins/plugin-api-docs/src/wireframes.tsx"],
      "leave": true,
      "note": "Annotation targets and badges laid over the drawn wireframe that jump to `#surface-<id>`. Their boxes are measured against the drawing, which is a picture of the product, not a link in text."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/plugin/management/OpenPluginGuideButton.tsx", "symbol": "OpenPluginGuideButton", "note": "`variant=\"link\" size=\"sm\"` with `px-0 text-muted-foreground hover:text-foreground` → `variant=\"link-muted\" size=\"inline\"`." },
    { "file": "apps/app/src/components/onboarding/OnboardingViews.tsx", "symbol": "Check again (570), alternate action (809), Show or Hide terminal (817), ProjectsStep Select all (924), Select none (932)", "lines": [581, 820, 828, 935, 943], "note": "Muted text actions whose colour comes from the wrapper → `variant=\"link-muted\" size=\"inline\"`. Check again keeps its icon; Select all and Select none keep `disabled={busy}`." },
    { "file": "apps/app/src/components/secondary-panel/info/info-list.tsx", "symbol": "InfoListMoreRow", "lines": [508], "note": "\"N more\" / \"Show less\" in `INFO_LIST_QUIET_CONTROL_CLASS` (subtle `text-2xs`) → `variant=\"link-muted\" size=\"inline\"` in a `text-2xs` wrapper. Keep `aria-expanded`, the indent style, the leading caret slot and the chevron; the `li` keeps its indent guides." },
    { "file": "apps/app/src/components/thread/ArchivedThreadToastDescription.tsx", "symbol": "ArchivedThreadToastDescription", "lines": [27], "note": "Thread title that opens the chat → `variant=\"link\" size=\"inline\" className=\"min-w-0 max-w-full\"` inside a `min-w-0 flex-1` span, with the title in a `truncate` span; drop `rounded-sm`, the focus ring and the `title` that repeats it." },
    { "file": "apps/app/src/components/thread/ThreadInboxReason.tsx", "symbol": "NeedsYouLip reason text", "lines": [565], "note": "Text that expands itself (`aria-expanded`) → `variant=\"link\" size=\"inline\" className=\"max-w-full\"` inside a `min-w-0 flex-1 text-xs leading-5 font-medium` span, with the text in a span that carries `truncate` or `whitespace-normal break-words`; drop the `title` that repeats it." },
    { "file": "apps/app/src/components/thread/pending-interactions/ThreadPendingInteractionBanner.tsx", "symbol": "CommandPreview Show N more lines", "lines": [753], "note": "Full-width Show more strip → `variant=\"link-muted\" size=\"inline\"` inside a `border-t border-border px-3 py-1.5 text-xs` wrapper; the hover fill goes." },
    { "file": "apps/app/src/components/thread/timeline/TerminalOutputBlock.tsx", "symbol": "TerminalOutputBlock Show full command", "lines": [172], "note": "Padded Show more (`px-4 py-1.5 text-2xs`) → `variant=\"link-muted\" size=\"inline\"` in a `px-4 py-1.5 text-2xs` wrapper; keep `aria-expanded`; the inset ring goes." },
    { "file": "apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx", "symbol": "TimelineRowsList middle fold (3387), Show earlier messages (3473)", "lines": [3440, 3526], "note": "The fold → `variant=\"link-muted\" size=\"inline\" className=\"w-full justify-start gap-3\"`, keeping the 20 px `…` slot and `data-testid`; \"Show earlier messages\" → `variant=\"link-muted\" size=\"inline\"` in a `mx-auto mb-3 text-xs` wrapper." },
    { "file": "plugins/storage-retention/app.tsx", "symbol": "ThreadTitle", "lines": [1887], "note": "Title with inline `Pill` tags, underlined on hover through a `group` span → `variant=\"link\" size=\"inline\" className=\"block min-w-0 break-words\"` with `type=\"button\"`, inside a `text-sm` wrapper, so the title and pills flow as text; drop the `group` span and the `title` that repeats it." },
    { "file": "standalone-plugins/leftover-processes/components/panel.tsx", "symbol": "ChatGroup title", "lines": [239], "note": "Title that opens the chat → `variant=\"link\" size=\"inline\"` with a `truncate` span, keeping the ChevronRight icon; drop `rounded-sm`, `FOCUS_RING_CLASS` and the hover colour." },
    { "file": "standalone-plugins/skill-discovery/library-page.tsx", "symbol": "Collection path (1777) and Location (1948) breadcrumbs", "lines": [1778, 1949], "note": "Bare buttons in `nav.sd-crumb`, styled by `.sd-crumb button` → `variant=\"link-muted\" size=\"inline\"`; the nav keeps its 12 px muted type and `›` separators." },
    { "file": "standalone-plugins/workdesk/views.tsx", "symbol": "WorkdeskPage footer chats without a checkpoint", "lines": [1319], "note": "`.wd-footer li button` → `variant=\"link-muted\" size=\"inline\"`, `type=\"button\"`." },
    { "file": "standalone-plugins/workspace-github/app.tsx", "symbol": "InspectorSummary Launchpad line", "lines": [318], "note": "A line that opens its groups, underlined on hover through a `group` span → `variant=\"link\" size=\"inline\"`, keeping the tone icon and `disabled`; `text-sm` and a `gap-3` move to the `ul`." },
    { "file": "standalone-plugins/workspace-github/components/workbench.tsx", "symbol": "RailRepositories quiet repositories toggle", "lines": [362], "note": "\"+N with nothing open\" / \"Hide quiet repositories\" → `variant=\"link-muted\" size=\"inline\"` in a `mx-1.5 pl-8 text-xs` wrapper." },
    { "file": "standalone-plugins/glance/components/card.tsx", "symbol": "GlanceView goal", "lines": [895], "note": "The muted goal paragraph, clamped to two lines (`line-clamp-2`), that expands in place → `variant=\"link-muted\" size=\"inline\" className=\"block w-full\"` in a `text-xs leading-snug` wrapper; add `aria-expanded`, keep the clamping span. `size=\"inline\"` wraps (`whitespace-normal`)." },
    { "file": "plugins/team-chat/app.tsx", "symbol": "TeamChatPanel bookmark Remove", "lines": [1399], "note": "Muted text action, red on hover, in a bookmark row → `variant=\"link-muted\" size=\"inline\" className=\"shrink-0\"`. The red hover goes (Button has no quiet destructive look); the row's context menu keeps the destructive \"Remove bookmark\"." },
    { "file": "apps/app/src/components/layout/AppShellFrame.tsx", "symbol": "Skip to main content", "lines": [32], "leave": true, "note": "A real in-page link (`href=\"#main-content\"`), hidden until focused. It navigates, so it stays an `<a>`." },
    { "file": "apps/app/src/components/secondary-panel/ThreadMetadataContent.tsx", "symbol": "PullRequestRow", "lines": [521], "leave": true, "note": "A real external link to the pull request (`href={pullRequest.url}`, `target=\"_blank\"`) drawn as a row with no underline. It navigates." },
    { "file": "apps/app/src/components/ui/file-path-link.tsx", "symbol": "FilePathLink", "lines": [29], "leave": true, "note": "A start-truncated file path (`TruncateStart`); a path link is its own part (app parts on start truncation). Its `title` is a tooltips site." },
    { "file": "plugins/theme-preview/theme-picker.tsx", "symbol": "Retry theme", "lines": [335], "leave": true, "note": "The theme preview draws with inline styles from the previewed theme (`v(\"destructive-text\", …)`), not the app's tokens." },
    {"file": "standalone-plugins/chat-topics/components/decision-inbox.tsx", "symbol": "Source title", "lines": [336], "note": "Use the shared link buttons pattern."}
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**84 matching lines in 54 files** (app 20 · plugins 12 · standalone plugins 52), plus 17 listed by hand.

### `machine-name-toggle` — 1 elements in 1 files

Use `variant="link" size="inline"` for the machine name in `MachineUpdateRow`. Keep `aria-expanded`, `aria-controls`, the rotating chevron and the surrounding `font-medium` span. Preserve the row-wide hit area with `static after:inset-0 pointer-coarse:after:inset-0`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/settings/UpdatesSettingsSection.tsx](../../../apps/app/src/components/settings/UpdatesSettingsSection.tsx) | 1592 |

### `link-restyled` — 7 lines in 5 files

A Button squeezed into a line with `h-auto p-0` (or `px-0 py-0`). Use `size="inline"` with `variant="link"` or `"link-muted"`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/code/OmnyoSourceCode.tsx](../../../apps/app/src/components/code/OmnyoSourceCode.tsx) | 614 |
| [apps/app/src/components/git-diff/GitDiffCardBody.tsx](../../../apps/app/src/components/git-diff/GitDiffCardBody.tsx) | 979, 1058, 1083 |
| [apps/app/src/components/permissions/MacosAppDragTile.tsx](../../../apps/app/src/components/permissions/MacosAppDragTile.tsx) | 38 |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | 2552 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 1601 |

### `raw-underlined-button` — 22 elements in 20 files

A raw `<button>` drawn as a link: underlined at rest (`underline`) or on hover (`hover:underline`). Primary text → `variant="link" size="inline"`; muted or subtle text → `variant="link-muted" size="inline"`; a title in foreground text → `variant="link" size="inline"`; add `className="underline"` where it underlined at rest. Skips the start-truncated paths, the attachment name, the editor's notice action and the theme preview (Leave alone).

| File | Lines |
| --- | --- |
| [apps/app/src/components/dialogs/CheckoutDecisionForm.tsx](../../../apps/app/src/components/dialogs/CheckoutDecisionForm.tsx) | 213 |
| [apps/app/src/components/onboarding/AccountStep.tsx](../../../apps/app/src/components/onboarding/AccountStep.tsx) | 315 |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | 1429 |
| [apps/app/src/components/promptbox/chrome/ThreadWorkErrors.tsx](../../../apps/app/src/components/promptbox/chrome/ThreadWorkErrors.tsx) | 237 |
| [apps/app/src/components/settings/VoiceInputSettingsSection.tsx](../../../apps/app/src/components/settings/VoiceInputSettingsSection.tsx) | 93 |
| [apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx) | 1674 |
| [apps/app/src/components/thread/user-questions/NativeThreadAttention.tsx](../../../apps/app/src/components/thread/user-questions/NativeThreadAttention.tsx) | 440 |
| [apps/app/src/components/tools/plugin-detail-table.tsx](../../../apps/app/src/components/tools/plugin-detail-table.tsx) | 119 |
| [plugins/plugin-api-docs/src/annotation.tsx](../../../plugins/plugin-api-docs/src/annotation.tsx) | 105 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 2552, 2676 |
| [plugins/tasks/views/activity/comment-author.tsx](../../../plugins/tasks/views/activity/comment-author.tsx) | 41 |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 486 |
| [plugins/team-chat/app/ChatMarkdown.tsx](../../../plugins/team-chat/app/ChatMarkdown.tsx) | 334 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 1469 |
| [standalone-plugins/decisions/app.tsx](../../../standalone-plugins/decisions/app.tsx) | 117 |
| [standalone-plugins/glance/components/project-image.tsx](../../../standalone-plugins/glance/components/project-image.tsx) | 146, 151 |
| [standalone-plugins/glance/components/status-banner.tsx](../../../standalone-plugins/glance/components/status-banner.tsx) | 277 |
| [standalone-plugins/stats/components/stats-overview.tsx](../../../standalone-plugins/stats/components/stats-overview.tsx) | 118 |
| [standalone-plugins/tidy/app.tsx](../../../standalone-plugins/tidy/app.tsx) | 335 |
| [standalone-plugins/tidy/ArchiveApproval.tsx](../../../standalone-plugins/tidy/ArchiveApproval.tsx) | 56 |

### `muted-text-button` — 17 elements in 12 files

A raw `<button>` in muted or subtle text that turns foreground on hover, with no fill, border or padding: Show more, Show less, Clear, a header topic, a breadcrumb. → `variant="link-muted" size="inline"`; type and placement go on a wrapper. Skips filled, bordered and padded buttons, icon buttons, step markers and picker rows.

| File | Lines |
| --- | --- |
| [apps/app/src/components/onboarding/RecommendedSkillsStep.tsx](../../../apps/app/src/components/onboarding/RecommendedSkillsStep.tsx) | 293 |
| [apps/app/src/components/thread/terminal/TerminalFrame.tsx](../../../apps/app/src/components/thread/terminal/TerminalFrame.tsx) | 231 |
| [apps/app/src/components/thread/timeline/conversation-message-overflow.tsx](../../../apps/app/src/components/thread/timeline/conversation-message-overflow.tsx) | 195, 226 |
| [apps/app/src/components/thread/timeline/ThreadContextWindowIndicator.tsx](../../../apps/app/src/components/thread/timeline/ThreadContextWindowIndicator.tsx) | 179 |
| [apps/app/src/components/thread/timeline/ToolCallDetailBlock.tsx](../../../apps/app/src/components/thread/timeline/ToolCallDetailBlock.tsx) | 92 |
| [plugins/tasks/shell/topbar.tsx](../../../plugins/tasks/shell/topbar.tsx) | 255 |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | 528, 537 |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 1012 |
| [standalone-plugins/stats/components/stats-overview.tsx](../../../standalone-plugins/stats/components/stats-overview.tsx) | 131 |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | 1257, 1282 |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | 269, 344 |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | 302, 885 |

### `plugin-css-title-button` — 3 elements in 3 files

A raw title button drawn by plugin CSS: Canvas's chat and section titles, State Machines' machine name on an attention card. Canvas titles → `variant="link" size="inline"` with a `truncate` span; `.stm-attention-machine` → `variant="link-muted" size="inline"`.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/components/project-chat.tsx](../../../standalone-plugins/canvas/components/project-chat.tsx) | 638 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 2720 |
| [standalone-plugins/state-machines/src/ui/attention/AttentionCard.tsx](../../../standalone-plugins/state-machines/src/ui/attention/AttentionCard.tsx) | 165 |

### `plugin-link-class` — 13 lines in 7 files

A raw button styled as a link by plugin CSS. Use `Button variant="link-muted" size="inline"`.

| File | Lines |
| --- | --- |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 1993, 2137, 2149, 2307 |
| [standalone-plugins/skill-discovery/prompt-browser.tsx](../../../standalone-plugins/skill-discovery/prompt-browser.tsx) | 204 |
| [standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx) | 447 |
| [standalone-plugins/state-machines/src/ui/instance/LiveInspector.tsx](../../../standalone-plugins/state-machines/src/ui/instance/LiveInspector.tsx) | 308 |
| [standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx](../../../standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx) | 343, 432 |
| [standalone-plugins/state-machines/src/ui/screens/MachineHub.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachineHub.tsx) | 62 |
| [standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx) | 193, 744, 762 |

### `plugin-link-css` — 21 lines in 7 files

The plugin CSS behind those classes, Workdesk's footer list rule and Skill Discovery's breadcrumb buttons (`.sd-crumb button`). Delete with the last user. `:focus-visible` lines are counted by focus-rings.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 316, 334 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 130, 150, 165, 175, 446, 454 |
| [standalone-plugins/state-machines/src/styles/attention.css](../../../standalone-plugins/state-machines/src/styles/attention.css) | 39, 50 |
| [standalone-plugins/state-machines/src/styles/base.css](../../../standalone-plugins/state-machines/src/styles/base.css) | 139, 152, 156 |
| [standalone-plugins/state-machines/src/styles/chrome.css](../../../standalone-plugins/state-machines/src/styles/chrome.css) | 116, 134, 298 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 381, 398, 408 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 772, 776 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/plugin/management/OpenPluginGuideButton.tsx](../../../apps/app/src/components/plugin/management/OpenPluginGuideButton.tsx) | `OpenPluginGuideButton` | `variant="link" size="sm"` with `px-0 text-muted-foreground hover:text-foreground` → `variant="link-muted" size="inline"`. |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | `Check again (570), alternate action (809), Show or Hide terminal (817), ProjectsStep Select all (924), Select none (932)`, lines 581, 820, 828, 935, 943 | Muted text actions whose colour comes from the wrapper → `variant="link-muted" size="inline"`. Check again keeps its icon; Select all and Select none keep `disabled={busy}`. |
| [apps/app/src/components/secondary-panel/info/info-list.tsx](../../../apps/app/src/components/secondary-panel/info/info-list.tsx) | `InfoListMoreRow`, lines 508 | "N more" / "Show less" in `INFO_LIST_QUIET_CONTROL_CLASS` (subtle `text-2xs`) → `variant="link-muted" size="inline"` in a `text-2xs` wrapper. Keep `aria-expanded`, the indent style, the leading caret slot and the chevron; the `li` keeps its indent guides. |
| [apps/app/src/components/thread/ArchivedThreadToastDescription.tsx](../../../apps/app/src/components/thread/ArchivedThreadToastDescription.tsx) | `ArchivedThreadToastDescription`, lines 27 | Thread title that opens the chat → `variant="link" size="inline" className="min-w-0 max-w-full"` inside a `min-w-0 flex-1` span, with the title in a `truncate` span; drop `rounded-sm`, the focus ring and the `title` that repeats it. |
| [apps/app/src/components/thread/ThreadInboxReason.tsx](../../../apps/app/src/components/thread/ThreadInboxReason.tsx) | `NeedsYouLip reason text`, lines 565 | Text that expands itself (`aria-expanded`) → `variant="link" size="inline" className="max-w-full"` inside a `min-w-0 flex-1 text-xs leading-5 font-medium` span, with the text in a span that carries `truncate` or `whitespace-normal break-words`; drop the `title` that repeats it. |
| [apps/app/src/components/thread/pending-interactions/ThreadPendingInteractionBanner.tsx](../../../apps/app/src/components/thread/pending-interactions/ThreadPendingInteractionBanner.tsx) | `CommandPreview Show N more lines`, lines 753 | Full-width Show more strip → `variant="link-muted" size="inline"` inside a `border-t border-border px-3 py-1.5 text-xs` wrapper; the hover fill goes. |
| [apps/app/src/components/thread/timeline/TerminalOutputBlock.tsx](../../../apps/app/src/components/thread/timeline/TerminalOutputBlock.tsx) | `TerminalOutputBlock Show full command`, lines 172 | Padded Show more (`px-4 py-1.5 text-2xs`) → `variant="link-muted" size="inline"` in a `px-4 py-1.5 text-2xs` wrapper; keep `aria-expanded`; the inset ring goes. |
| [apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx) | `TimelineRowsList middle fold (3387), Show earlier messages (3473)`, lines 3440, 3526 | The fold → `variant="link-muted" size="inline" className="w-full justify-start gap-3"`, keeping the 20 px `…` slot and `data-testid`; "Show earlier messages" → `variant="link-muted" size="inline"` in a `mx-auto mb-3 text-xs` wrapper. |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | `ThreadTitle`, lines 1887 | Title with inline `Pill` tags, underlined on hover through a `group` span → `variant="link" size="inline" className="block min-w-0 break-words"` with `type="button"`, inside a `text-sm` wrapper, so the title and pills flow as text; drop the `group` span and the `title` that repeats it. |
| [standalone-plugins/leftover-processes/components/panel.tsx](../../../standalone-plugins/leftover-processes/components/panel.tsx) | `ChatGroup title`, lines 239 | Title that opens the chat → `variant="link" size="inline"` with a `truncate` span, keeping the ChevronRight icon; drop `rounded-sm`, `FOCUS_RING_CLASS` and the hover colour. |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | `Collection path (1777) and Location (1948) breadcrumbs`, lines 1778, 1949 | Bare buttons in `nav.sd-crumb`, styled by `.sd-crumb button` → `variant="link-muted" size="inline"`; the nav keeps its 12 px muted type and `›` separators. |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | `WorkdeskPage footer chats without a checkpoint`, lines 1319 | `.wd-footer li button` → `variant="link-muted" size="inline"`, `type="button"`. |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | `InspectorSummary Launchpad line`, lines 318 | A line that opens its groups, underlined on hover through a `group` span → `variant="link" size="inline"`, keeping the tone icon and `disabled`; `text-sm` and a `gap-3` move to the `ul`. |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | `RailRepositories quiet repositories toggle`, lines 362 | "+N with nothing open" / "Hide quiet repositories" → `variant="link-muted" size="inline"` in a `mx-1.5 pl-8 text-xs` wrapper. |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | `GlanceView goal`, lines 895 | The muted goal paragraph, clamped to two lines (`line-clamp-2`), that expands in place → `variant="link-muted" size="inline" className="block w-full"` in a `text-xs leading-snug` wrapper; add `aria-expanded`, keep the clamping span. `size="inline"` wraps (`whitespace-normal`). |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | `TeamChatPanel bookmark Remove`, lines 1399 | Muted text action, red on hover, in a bookmark row → `variant="link-muted" size="inline" className="shrink-0"`. The red hover goes (Button has no quiet destructive look); the row's context menu keeps the destructive "Remove bookmark". |
| [standalone-plugins/chat-topics/components/decision-inbox.tsx](../../../standalone-plugins/chat-topics/components/decision-inbox.tsx) | `Source title`, lines 336 | Use the shared link buttons pattern. |

## Left alone on purpose

62 more sites match this family but stay as they are, for the reason in each rule, plus 4 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `native-destinations` — 14 elements in 14 files

Plain links and anchors under `Button asChild` retain navigation, route handling, downloads, link context menus and modifier clicks. Keep the original `target` and `rel`. The server move response is static HTML.

| File | Lines |
| --- | --- |
| [apps/app/src/components/machines/ServerMoveOverlayView.tsx](../../../apps/app/src/components/machines/ServerMoveOverlayView.tsx) | 208 |
| [apps/app/src/components/plugin/PluginUrlLink.tsx](../../../apps/app/src/components/plugin/PluginUrlLink.tsx) | 231 |
| [apps/app/src/components/project/ProjectRepositories.tsx](../../../apps/app/src/components/project/ProjectRepositories.tsx) | 608 |
| [apps/app/src/components/secondary-panel/FilePreview.tsx](../../../apps/app/src/components/secondary-panel/FilePreview.tsx) | 1487 |
| [apps/app/src/components/ui/app-route-anchor.tsx](../../../apps/app/src/components/ui/app-route-anchor.tsx) | 486 |
| [packages/omnyo-app/src/moved-responder.ts](../../../packages/omnyo-app/src/moved-responder.ts) | 125 |
| [plugins/automations/bot-home.tsx](../../../plugins/automations/bot-home.tsx) | 574 |
| [standalone-plugins/canvas/components/media.tsx](../../../standalone-plugins/canvas/components/media.tsx) | 164 |
| [standalone-plugins/sentry/src/ui/investigations.tsx](../../../standalone-plugins/sentry/src/ui/investigations.tsx) | 161 |
| [standalone-plugins/sentry/src/ui/issue-card.tsx](../../../standalone-plugins/sentry/src/ui/issue-card.tsx) | 183 |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | 802 |
| [standalone-plugins/skill-discovery/curated-browser.tsx](../../../standalone-plugins/skill-discovery/curated-browser.tsx) | 324 |
| [standalone-plugins/workspace-github/components/github-app-banner.tsx](../../../standalone-plugins/workspace-github/components/github-app-banner.tsx) | 91 |
| [standalone-plugins/workspace-github/components/investigation.tsx](../../../standalone-plugins/workspace-github/components/investigation.tsx) | 255 |

### `download-anchor` — 6 lines in 6 files

Programmatic downloads use a temporary anchor with a filename. Preserve object URL cleanup. There is no visible control here.

| File | Lines |
| --- | --- |
| [apps/app/src/lib/download-blob.ts](../../../apps/app/src/lib/download-blob.ts) | 5 |
| [plugins/automations/workflow-panel-shared.ts](../../../plugins/automations/workflow-panel-shared.ts) | 21 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 593 |
| [standalone-plugins/self-improvement/draft.ts](../../../standalone-plugins/self-improvement/draft.ts) | 50 |
| [standalone-plugins/skill-discovery/skill-inspector.tsx](../../../standalone-plugins/skill-discovery/skill-inspector.tsx) | 431 |
| [standalone-plugins/stats/components/stats-format.ts](../../../standalone-plugins/stats/components/stats-format.ts) | 144 |

### `inline-activation` — 2 elements in 2 files

An inline mention or title segment activates a callback without an href. Keep the focus stop, Enter and Space handling, propagation guard and any clipboard attributes. A block-sized button would break the surrounding text.

| File | Lines |
| --- | --- |
| [apps/app/src/components/thread/timeline/ConversationMessageMentions.tsx](../../../apps/app/src/components/thread/timeline/ConversationMessageMentions.tsx) | 180 |
| [apps/app/src/components/thread/timeline/TimelineTitleView.tsx](../../../apps/app/src/components/thread/timeline/TimelineTitleView.tsx) | 280 |

### `real-link-underlined` — 37 elements in 28 files

A real link (`<a href>`) underlined at rest or on hover: an external page, an app route, a deep link, a `data:` download, a link in rendered Markdown. It navigates, so it stays an `<a>`; Button's link variants are for actions. Its touch height and focus outline are counted by touch-targets and focus-rings. Skips Team Chat's `LightboxImage` download link, which app-parts-to-share moves with the lightbox.

| File | Lines |
| --- | --- |
| [apps/app/src/components/pickers/model-load-error-message.tsx](../../../apps/app/src/components/pickers/model-load-error-message.tsx) | 118 |
| [apps/app/src/components/plugin/management/AddPluginDialog.tsx](../../../apps/app/src/components/plugin/management/AddPluginDialog.tsx) | 212, 247 |
| [apps/app/src/components/plugin/management/PluginAuthorPage.tsx](../../../apps/app/src/components/plugin/management/PluginAuthorPage.tsx) | 185 |
| [apps/app/src/components/plugin/management/PluginMarketplaceListing.tsx](../../../apps/app/src/components/plugin/management/PluginMarketplaceListing.tsx) | 125, 180 |
| [apps/app/src/components/plugin/management/PluginOverviewMarkdown.tsx](../../../apps/app/src/components/plugin/management/PluginOverviewMarkdown.tsx) | 48 |
| [apps/app/src/components/settings/MobileUpdateLogin.tsx](../../../apps/app/src/components/settings/MobileUpdateLogin.tsx) | 218 |
| [apps/app/src/components/settings/UpstreamCredit.tsx](../../../apps/app/src/components/settings/UpstreamCredit.tsx) | 10 |
| [apps/app/src/components/ui/managed-preview-link.tsx](../../../apps/app/src/components/ui/managed-preview-link.tsx) | 482 |
| [plugins/account-pool/NativeClaudeProfiles.tsx](../../../plugins/account-pool/NativeClaudeProfiles.tsx) | 243 |
| [plugins/automations/bot-home.tsx](../../../plugins/automations/bot-home.tsx) | 351 |
| [plugins/automations/src/bot-connector-reply.tsx](../../../plugins/automations/src/bot-connector-reply.tsx) | 815 |
| [plugins/automations/src/bot-suggestion-inbox.tsx](../../../plugins/automations/src/bot-suggestion-inbox.tsx) | 78 |
| [plugins/automations/src/bot-suggestion-review.tsx](../../../plugins/automations/src/bot-suggestion-review.tsx) | 322 |
| [plugins/automations/src/luna-brief.tsx](../../../plugins/automations/src/luna-brief.tsx) | 350, 378, 412 |
| [plugins/automations/src/luna-routing-panel.tsx](../../../plugins/automations/src/luna-routing-panel.tsx) | 246, 367, 418, 434 |
| [plugins/automations/src/profile-intake.tsx](../../../plugins/automations/src/profile-intake.tsx) | 867 |
| [plugins/automations/src/recipe-chooser.tsx](../../../plugins/automations/src/recipe-chooser.tsx) | 143 |
| [plugins/automations/workflow-research.tsx](../../../plugins/automations/workflow-research.tsx) | 263, 270 |
| [plugins/plugin-api-docs/src/surface-card.tsx](../../../plugins/plugin-api-docs/src/surface-card.tsx) | 250 |
| [plugins/provider-acp-next/app.tsx](../../../plugins/provider-acp-next/app.tsx) | 367 |
| [plugins/tasks/views/work/linear-triage.tsx](../../../plugins/tasks/views/work/linear-triage.tsx) | 347 |
| [plugins/team-chat/app/BotPanel.tsx](../../../plugins/team-chat/app/BotPanel.tsx) | 206 |
| [plugins/team-chat/app/ChatMarkdown.tsx](../../../plugins/team-chat/app/ChatMarkdown.tsx) | 389 |
| [standalone-plugins/canvas/components/item-share.tsx](../../../standalone-plugins/canvas/components/item-share.tsx) | 658 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 1193 |
| [standalone-plugins/workspace-github/components/bot-draft.tsx](../../../standalone-plugins/workspace-github/components/bot-draft.tsx) | 206, 216 |
| [standalone-plugins/workspace-github/components/investigation.tsx](../../../standalone-plugins/workspace-github/components/investigation.tsx) | 132 |
| [standalone-plugins/workspace-github/components/mention-card.tsx](../../../standalone-plugins/workspace-github/components/mention-card.tsx) | 55 |

### `wireframe-annotation-link` — 3 elements in 1 files

Annotation targets and badges laid over the drawn wireframe that jump to `#surface-<id>`. Their boxes are measured against the drawing, which is a picture of the product, not a link in text.

| File | Lines |
| --- | --- |
| [plugins/plugin-api-docs/src/wireframes.tsx](../../../plugins/plugin-api-docs/src/wireframes.tsx) | 140, 214, 437 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/layout/AppShellFrame.tsx](../../../apps/app/src/components/layout/AppShellFrame.tsx) | `Skip to main content`, lines 32 | A real in-page link (`href="#main-content"`), hidden until focused. It navigates, so it stays an `<a>`. |
| [apps/app/src/components/secondary-panel/ThreadMetadataContent.tsx](../../../apps/app/src/components/secondary-panel/ThreadMetadataContent.tsx) | `PullRequestRow`, lines 521 | A real external link to the pull request (`href={pullRequest.url}`, `target="_blank"`) drawn as a row with no underline. It navigates. |
| [apps/app/src/components/ui/file-path-link.tsx](../../../apps/app/src/components/ui/file-path-link.tsx) | `FilePathLink`, lines 29 | A start-truncated file path (`TruncateStart`); a path link is its own part (app parts on start truncation). Its `title` is a tooltips site. |
| [plugins/theme-preview/theme-picker.tsx](../../../plugins/theme-preview/theme-picker.tsx) | `Retry theme`, lines 335 | The theme preview draws with inline styles from the previewed theme (`v("destructive-text", …)`), not the app's tokens. |

<!-- inventory:end -->

## Open questions

- Inline links disagree on underlining at rest: of the first 39 sites, 19 underline at rest, 16 only on hover and 4 never, and Button's `link` variant underlines only on hover (`button.tsx:20`). **Until decided:** keep each site's current look: add `className="underline"` where the old site underlined at rest, as the recipe says.
- **Owner:** A title that opens its item turns from `text-foreground` to `text-primary`, which is a hue in non-default palettes. Keep the primary colour, or add a third variant for titles? **Until decided:** move titles to `variant="link" size="inline"` as the recipe says; in the default palette the colour barely changes.
- A link action on its own line wraps today (`whitespace-normal`, `plugins/memory/bot-remember.tsx:27`, `plugins/automations/bot-home.tsx:21`), but Button's rules ask a long label to truncate. **Until decided:** leave those Buttons as they are, as Leave alone says.
