# Link buttons

Raw buttons drawn as underlined text, and `variant="link"` Buttons squeezed into a line with `className`, move onto Button's link variants. Target: [Button](../components/button.md) `variant="link"`.

A link button is an action that reads like a link: "change", "Show more", "Retry", a chat title that opens the chat. Going to a URL or an app route from a sentence stays a real link (`<a>` or the router's `Link`); see [Button](../components/button.md#use-something-else-when).

Button's `link` variant is `text-primary underline-offset-4 hover:underline` and sets `data-link-cursor`, but it still takes the size's height and padding (28 px high, 12 px sides at `default`). That is why every caller in a sentence adds `h-auto p-0 text-xs`, which Button's rules forbid. Most sites wait for the two additions in [Build first](#build-first): `size="inline"` and `variant="link-muted"`.

Ownership:

- Wrapping multi-line Buttons (`h-auto min-h-7 whitespace-normal pointer-coarse:min-h-11`, 45 lines, most in Automations and Memory, some on `variant="link"`) belong to [control-heights](control-heights.md) and [touch-targets](touch-targets.md). The link variant on them is already right.
- A hand-drawn focus ring on a link button (`focus-visible:ring-1 focus-visible:ring-ring`) disappears with the move, but the ring itself is counted by [focus-rings](focus-rings.md).
- Copy state on a link-styled path is [copy-buttons](copy-buttons.md); a link action inside a notice is [notices](notices.md).

## Spot it

| Variant | Real snippet | Where |
| --- | --- | --- |
| `variant="link"` resized into a line | `<Button variant="link" size="sm" className="h-auto p-0 text-xs underline underline-offset-4 hover:underline">` | `apps/app/src/components/git-diff/GitDiffCardBody.tsx` (3), `apps/app/src/components/code/OmnyoSourceCode.tsx`, `apps/app/src/components/ui/app-toast.tsx` (muted Show more), `plugins/account-pool/app.tsx` (`align-baseline text-sm text-foreground underline`), `plugins/automations/workflow-panel.tsx`. A ghost Button made into a link: `apps/app/src/components/permissions/MacosAppDragTile.tsx` (`h-auto px-0 py-0 text-[11px] font-medium text-primary hover:bg-transparent hover:underline`). A muted link with an icon: `apps/app/src/components/plugin/management/OpenPluginGuideButton.tsx` (`px-0 text-muted-foreground hover:text-foreground`) |
| Raw button, primary text, underline on hover | `<button type="button" className="text-primary hover:underline disabled:opacity-50">change</button>` | `apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx`; `plugins/tasks/views/activity/comment-author.tsx` (`truncate font-semibold text-primary`); `standalone-plugins/stats/components/stats-overview.tsx` (`font-medium text-primary underline-offset-4`); `plugins/team-chat/app/SlackImportView.tsx` "Select all" (`text-xs font-medium text-primary`) |
| Raw button, underlined at rest, colour of the text around it | `<button className="rounded-sm underline underline-offset-2 hover:text-foreground …">Check microphone access</button>` | `apps/app/src/components/settings/VoiceInputSettingsSection.tsx`; `apps/app/src/components/thread/user-questions/NativeThreadAttention.tsx` `AttentionThreadLink` (`text-foreground underline decoration-dotted`); `plugins/plugin-api-docs/src/annotation.tsx` (`underline decoration-border underline-offset-2`); `standalone-plugins/glance/components/project-image.tsx` "Retry image", "View image" (`underline`) |
| Muted text action or Show more | `<button aria-expanded={expanded} className="block rounded-sm text-left text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline …">` | `plugins/storage-retention/app.tsx` `ShowMoreToggle` and the thread title in `ExternalWorktrees`; `apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx` "Show N quick steps" (`text-xs text-subtle-foreground underline decoration-border`, `min-h-7 … pointer-coarse:min-h-11`); `apps/app/src/components/tools/plugin-detail-table.tsx` "Show full description"; `plugins/team-chat/app/ChannelTimeline.tsx` "replied to a thread" (`text-caption text-muted-foreground`); `standalone-plugins/glance/components/status-banner.tsx` "+N more"; `apps/app/src/components/onboarding/OnboardingViews.tsx` `ProjectsStep` "Select all", "Select none" (`enabled:hover:text-foreground`, no underline). With no underline at all: `ToolCallDetailBlock.tsx` "Show less", `conversation-message-overflow.tsx` (both toggles), `TerminalFrame.tsx` "Got it", `OnboardingViews.tsx` "Check again", the alternate action and "Show terminal", `stats-overview.tsx` "Open chat", Workspace GitHub's "Show more checks", "Show full description" and "Clear" |
| A title that opens its item | `<button type="button" onClick={() => onOpenThread(group.threadId)} className="truncate text-left text-sm font-medium text-foreground hover:underline">` | `standalone-plugins/decisions/app.tsx`; `standalone-plugins/tidy/app.tsx` `EntryCard` (`font-semibold text-foreground decoration-border`, `title="Open this chat"`); `standalone-plugins/tidy/ArchiveApproval.tsx` `ChatList` |
| A menu trigger drawn as link text | `<button type="button" className="flex items-center gap-0.5 rounded-sm font-medium text-foreground hover:underline …">{project.name}<Icon name="ChevronDown" … /></button>` | `apps/app/src/components/onboarding/OnboardingViews.tsx` `AutomationsStep` ("Runs in ▾") |
| Plugin CSS link classes | `.stm-link { padding: 0; color: inherit; font: inherit; text-decoration: underline; text-decoration-color: color-mix(in oklab, var(--foreground) 35%, transparent) }` | `standalone-plugins/state-machines`: `.stm-link` (`src/styles/base.css`, used in `src/ui/log/InstanceLog.tsx`), `.stm-text-button` (`src/styles/inspector.css`, 12 px muted, used in `src/ui/inspector/StateInspector.tsx`, `src/ui/instance/LiveInspector.tsx`); `standalone-plugins/skill-discovery`: `.sd-link-button` (`app.css`, 24 px, faint underline, used in `library-page.tsx` 4 times and `prompt-browser.tsx`); State Machines' `.stm-meta-link` (`src/styles/chrome.css`, muted 12 px, underline on hover, used in `MachinePage.tsx` 3 times and `MachineHub.tsx`); Workdesk's `.wd-footer li button` (`app.css:768`, the "chats without a checkpoint" list in `views.tsx`) |

Of the raw ones only `ThreadTimelineRows` grows on touch. Several draw no focus ring of their own: `ProjectMachineSetupDialog`, `comment-author`, `stats-overview`, `SlackImportView`, `decisions`, the storage-retention thread title, glance's `project-image` and team-chat's "replied to a thread".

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
| Real links (`<a href>`, router `Link`, `Button asChild` around them) with `hover:underline` | They navigate; Button's `link` variant is for actions. |
| `plugins/plugin-api-docs/src/wireframes.tsx` | A drawing of the product. |

## Check your work

- Search: `node scripts/design-system-inventory.mjs --page link-buttons.md --preview` lists what is left.
- App tests, one file at a time through the queue, for example `node scripts/build-queue.mjs --label link-buttons -- pnpm --filter @omnyo/app exec vitest run --config vitest.config.ts src/components/ui/app-toast.test.tsx`. Others: `src/components/ui/menu-metrics.test.ts` and `src/platform-behavior.test.tsx` (after Build first), and the test beside each file you touch (`src/components/onboarding/OnboardingViews.test.tsx`, `src/components/permissions/MacosAppDragTile.test.tsx`, `src/components/settings/VoiceInputSettingsSection.test.tsx`).
- Plugin tests: `node scripts/build-queue.mjs --label link-buttons -- pnpm --filter <package> test`. Packages: `omnyo-plugin-account-pool`, `omnyo-plugin-automations`, `omnyo-plugin-plugin-api-docs`, `omnyo-plugin-omnyo--storage-retention`, `omnyo-plugin-tasks`, `omnyo-plugin-team-chat`, and the standalone `omnyo-plugin-glance`, `omnyo-plugin-stats`, `omnyo-plugin-tidy`, `omnyo-plugin-state-machines` and `omnyo-plugin-decisions`. `omnyo-plugin-skill-discovery` has no `test` script; check it in the app.
- Catalog: `pnpm --filter @omnyo/app storybook`, Components → Button (`components--button--overview`). Compare with the inline specimens in a sentence, a muted line and a truncated title.
- Light and dark: an inline link in body text must be told apart at rest. In the default palette a hover-only `link` in foreground text is not; keep or add `underline` there.
- Coarse pointer: the inline hit area reaches 36 px; check that two inline links on adjacent lines do not overlap.
- Forced colours: the link shows in the system text colour with its underline; focus shows Button's ring.
- Keyboard: Tab reaches every link button, Return or Space presses it, and the focus ring shows.

## Build first

`packages/shared-ui/src/components/ui/button.tsx` gets one size and one variant, derived from the 39 link buttons the page first listed (21 raw buttons, 9 styled by plugin CSS and 9 resized Buttons). A later check added 16 more muted ones (four `.stm-meta-link`, Workdesk's footer list and 11 muted actions with no underline); they need the same two additions.

### `size="inline"`

| | |
| --- | --- |
| Name | `inline` in `buttonVariants` `size` |
| For | An action inside running text or a line of meta text, a Show more toggle, a title that opens its item |
| Box | No height and no padding: `h-auto p-0`. `gap-1` (4 px) between an icon and text. `rounded-sm` (4 px) for the focus ring. `text-left`, `align-baseline`, `whitespace-normal` so a long label wraps with the text. |
| Type | Inherits font size, weight and line height from the text around it, overriding the base `text-sm`, `font-normal` and `pointer-coarse:font-medium` (for example `text-[length:inherit] leading-[inherit]` and a weight that inherits). `Button` merges with `cn`; check in the catalog that a link inside `text-xs font-semibold` renders at 12 px semibold. |
| Hit area | `relative after:absolute after:inset-x-0 after:-inset-y-1 after:content-[''] pointer-coarse:after:-inset-y-2`: 28 px with a mouse and 36 px on touch around a 20 px line, without moving the text. Same technique as `Checkbox` (`after:-inset-1 pointer-coarse:after:-inset-3.5`). |
| Touch | No `pointer-coarse:` height. |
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
    {
      "id": "link-restyled",
      "pattern": "[\"'`](?=[^\"'`]*\\bh-auto\\b)(?=[^\"'`]*(?<![\\w:-])(?:p|px)-0(?![\\w.-]))",
      "fileTypes": ["tsx", "ts"],
      "exclude": ["packages/shared-ui/src/components/ui/", "packages/plugin-registry"],
      "note": "A Button squeezed into a line with `h-auto p-0` (or `px-0 py-0`). Use `size=\"inline\"` with `variant=\"link\"` or `\"link-muted\"`."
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
      "pattern": "(?:^|[\\s,])\\.(?:sd-link-button|stm-link|stm-text-button|stm-meta-link|wd-footer li button)(?![\\w-])[^{]*[{,]\\s*$",
      "unless": ":focus-visible",
      "paths": ["standalone-plugins"],
      "fileTypes": ["css"],
      "note": "The plugin CSS behind those classes, and Workdesk's footer list rule. Delete with the last user. `:focus-visible` lines are counted by focus-rings."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/plugin/management/OpenPluginGuideButton.tsx", "symbol": "OpenPluginGuideButton", "note": "`variant=\"link\" size=\"sm\"` with `px-0 text-muted-foreground hover:text-foreground` → `variant=\"link-muted\" size=\"inline\"`." },
    { "file": "apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx", "symbol": "ProjectMachineSetupDialogContent", "note": "Raw \"change\" (`text-primary hover:underline`) → `variant=\"link\" size=\"inline\"`." },
    { "file": "apps/app/src/components/settings/VoiceInputSettingsSection.tsx", "symbol": "microphoneSettingDescription", "note": "Raw underlined \"Check microphone access\" → `variant=\"link-muted\" size=\"inline\" className=\"underline\"`." },
    { "file": "apps/app/src/components/thread/user-questions/NativeThreadAttention.tsx", "symbol": "AttentionThreadLink", "note": "Raw dotted-underline thread title → `variant=\"link\" size=\"inline\" className=\"underline\"`." },
    { "file": "apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx", "symbol": "TurnGroupBody", "note": "\"Show N quick steps\" → `variant=\"link-muted\" size=\"inline\" className=\"underline\"` in a `text-xs` wrapper." },
    { "file": "apps/app/src/components/tools/plugin-detail-table.tsx", "symbol": "PluginDetailRow", "note": "\"Show full description\" → `variant=\"link-muted\" size=\"inline\"`; keep `aria-expanded` and `aria-controls`." },
    { "file": "apps/app/src/components/onboarding/OnboardingViews.tsx", "symbol": "ProjectsStep (Select all, Select none), AutomationsStep (project menu trigger), Check again (570), alternate action (809), Show or Hide terminal (817)", "note": "Muted text actions → `variant=\"link-muted\" size=\"inline\"`; the trigger → `variant=\"link\" size=\"inline\"`. Check again keeps its icon." },
    { "file": "plugins/plugin-api-docs/src/annotation.tsx", "symbol": "renderSurfaceCopy", "note": "Raw underlined reference → `variant=\"link-muted\" size=\"inline\" className=\"underline\"`." },
    { "file": "plugins/storage-retention/app.tsx", "symbol": "ShowMoreToggle, ExternalWorktrees thread title", "note": "Muted text actions with no `type` → `variant=\"link-muted\" size=\"inline\"`." },
    { "file": "plugins/tasks/views/activity/comment-author.tsx", "symbol": "CommentAuthor", "note": "Primary title that opens a thread → `variant=\"link\" size=\"inline\"` with a `truncate` span; drop the repeating `title`." },
    { "file": "plugins/team-chat/app/ChannelTimeline.tsx", "symbol": "MessageRow \"replied to a thread\"", "note": "→ `variant=\"link-muted\" size=\"inline\"` in a `text-caption` wrapper." },
    { "file": "plugins/team-chat/app/SlackImportView.tsx", "symbol": "SlackImportView \"Select all\"", "note": "→ `variant=\"link\" size=\"inline\"` in a `text-xs font-medium` wrapper." },
    { "file": "standalone-plugins/decisions/app.tsx", "symbol": "renderOverviewContent group title", "note": "Title that opens the chat → `variant=\"link\" size=\"inline\"` with a `truncate` span." },
    { "file": "standalone-plugins/glance/components/project-image.tsx", "symbol": "ProjectImagePreview (Retry image, View image)", "note": "Raw underlined actions → `variant=\"link\" size=\"inline\" className=\"underline\"`." },
    { "file": "standalone-plugins/glance/components/status-banner.tsx", "symbol": "StatusBanner \"+N more\"", "note": "→ `variant=\"link-muted\" size=\"inline\"`; keep `aria-expanded`." },
    { "file": "standalone-plugins/stats/components/stats-overview.tsx", "symbol": "StatsOverview group filter, Open chat (130)", "note": "Primary title that filters → `variant=\"link\" size=\"inline\"`; keep `disabled={loading}`; drop the repeating `title`. Open chat (muted `text-xs`) → `variant=\"link-muted\" size=\"inline\"`; keep its `aria-label`." },
    { "file": "standalone-plugins/tidy/app.tsx", "symbol": "EntryCard title", "note": "Title that opens the chat → `variant=\"link\" size=\"inline\"`; `title=\"Open this chat\"` becomes a Tooltip or goes." },
    { "file": "standalone-plugins/tidy/ArchiveApproval.tsx", "symbol": "ChatList title", "note": "Title that opens the chat → `variant=\"link\" size=\"inline\"`; it wraps, so no `truncate` span." },
    { "file": "apps/app/src/components/thread/timeline/ToolCallDetailBlock.tsx", "symbol": "ToolCallDetailBlock Show less (92)", "note": "Muted text action → `variant=\"link-muted\" size=\"inline\"`; keep `aria-expanded`." },
    { "file": "apps/app/src/components/thread/timeline/conversation-message-overflow.tsx", "symbol": "ConversationMessageOverflowToggle (194), ConversationMessageInlineOverflowToggle (225)", "note": "Muted `text-xs font-medium` toggles → `variant=\"link-muted\" size=\"inline\"` with the type on a wrapper; the inline one keeps `pointer-events-auto`, its fade background and `pl-1.5`." },
    { "file": "apps/app/src/components/thread/terminal/TerminalFrame.tsx", "symbol": "TerminalFrame help Got it (224)", "note": "Subtle text action → `variant=\"link-muted\" size=\"inline\" className=\"ml-auto\"`." },
    { "file": "standalone-plugins/workspace-github/components/inspector.tsx", "symbol": "checks Show more (256), description Show full (331)", "note": "Muted `h-6 text-xs` toggles → `variant=\"link-muted\" size=\"inline\"` in a `text-xs` wrapper; keep `aria-expanded`." },
    { "file": "standalone-plugins/workspace-github/components/workbench.tsx", "symbol": "Repositories Clear (301)", "note": "Muted text action → `variant=\"link-muted\" size=\"inline\"`." },
    { "file": "standalone-plugins/workdesk/views.tsx", "symbol": "WorkdeskPage footer chats without a checkpoint (1319)", "note": "`.wd-footer li button` → `variant=\"link-muted\" size=\"inline\"`, `type=\"button\"`." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**36 matching lines in 18 files** (app 6 · plugins 2 · standalone plugins 28), plus 24 listed by hand.

### `link-restyled` — 8 lines in 6 files

A Button squeezed into a line with `h-auto p-0` (or `px-0 py-0`). Use `size="inline"` with `variant="link"` or `"link-muted"`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/code/OmnyoSourceCode.tsx](../../../apps/app/src/components/code/OmnyoSourceCode.tsx) | 594 |
| [apps/app/src/components/git-diff/GitDiffCardBody.tsx](../../../apps/app/src/components/git-diff/GitDiffCardBody.tsx) | 979, 1058, 1083 |
| [apps/app/src/components/permissions/MacosAppDragTile.tsx](../../../apps/app/src/components/permissions/MacosAppDragTile.tsx) | 61 |
| [apps/app/src/components/ui/app-toast.tsx](../../../apps/app/src/components/ui/app-toast.tsx) | 209 |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | 2552 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 1601 |

### `plugin-link-class` — 13 lines in 7 files

A raw button styled as a link by plugin CSS. Use `Button variant="link-muted" size="inline"`.

| File | Lines |
| --- | --- |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 1990, 2134, 2146, 2304 |
| [standalone-plugins/skill-discovery/prompt-browser.tsx](../../../standalone-plugins/skill-discovery/prompt-browser.tsx) | 190 |
| [standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx) | 447 |
| [standalone-plugins/state-machines/src/ui/instance/LiveInspector.tsx](../../../standalone-plugins/state-machines/src/ui/instance/LiveInspector.tsx) | 308 |
| [standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx](../../../standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx) | 332, 405 |
| [standalone-plugins/state-machines/src/ui/screens/MachineHub.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachineHub.tsx) | 62 |
| [standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx) | 111, 370, 388 |

### `plugin-link-css` — 15 lines in 5 files

The plugin CSS behind those classes, and Workdesk's footer list rule. Delete with the last user. `:focus-visible` lines are counted by focus-rings.

| File | Lines |
| --- | --- |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 130, 150, 165, 175 |
| [standalone-plugins/state-machines/src/styles/base.css](../../../standalone-plugins/state-machines/src/styles/base.css) | 139, 152, 156 |
| [standalone-plugins/state-machines/src/styles/chrome.css](../../../standalone-plugins/state-machines/src/styles/chrome.css) | 115, 133, 297 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 381, 398, 408 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 768, 772 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/plugin/management/OpenPluginGuideButton.tsx](../../../apps/app/src/components/plugin/management/OpenPluginGuideButton.tsx) | `OpenPluginGuideButton` | `variant="link" size="sm"` with `px-0 text-muted-foreground hover:text-foreground` → `variant="link-muted" size="inline"`. |
| [apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx](../../../apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx) | `ProjectMachineSetupDialogContent` | Raw "change" (`text-primary hover:underline`) → `variant="link" size="inline"`. |
| [apps/app/src/components/settings/VoiceInputSettingsSection.tsx](../../../apps/app/src/components/settings/VoiceInputSettingsSection.tsx) | `microphoneSettingDescription` | Raw underlined "Check microphone access" → `variant="link-muted" size="inline" className="underline"`. |
| [apps/app/src/components/thread/user-questions/NativeThreadAttention.tsx](../../../apps/app/src/components/thread/user-questions/NativeThreadAttention.tsx) | `AttentionThreadLink` | Raw dotted-underline thread title → `variant="link" size="inline" className="underline"`. |
| [apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx) | `TurnGroupBody` | "Show N quick steps" → `variant="link-muted" size="inline" className="underline"` in a `text-xs` wrapper. |
| [apps/app/src/components/tools/plugin-detail-table.tsx](../../../apps/app/src/components/tools/plugin-detail-table.tsx) | `PluginDetailRow` | "Show full description" → `variant="link-muted" size="inline"`; keep `aria-expanded` and `aria-controls`. |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | `ProjectsStep (Select all, Select none), AutomationsStep (project menu trigger), Check again (570), alternate action (809), Show or Hide terminal (817)` | Muted text actions → `variant="link-muted" size="inline"`; the trigger → `variant="link" size="inline"`. Check again keeps its icon. |
| [plugins/plugin-api-docs/src/annotation.tsx](../../../plugins/plugin-api-docs/src/annotation.tsx) | `renderSurfaceCopy` | Raw underlined reference → `variant="link-muted" size="inline" className="underline"`. |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | `ShowMoreToggle, ExternalWorktrees thread title` | Muted text actions with no `type` → `variant="link-muted" size="inline"`. |
| [plugins/tasks/views/activity/comment-author.tsx](../../../plugins/tasks/views/activity/comment-author.tsx) | `CommentAuthor` | Primary title that opens a thread → `variant="link" size="inline"` with a `truncate` span; drop the repeating `title`. |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | `MessageRow "replied to a thread"` | → `variant="link-muted" size="inline"` in a `text-caption` wrapper. |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | `SlackImportView "Select all"` | → `variant="link" size="inline"` in a `text-xs font-medium` wrapper. |
| [standalone-plugins/decisions/app.tsx](../../../standalone-plugins/decisions/app.tsx) | `renderOverviewContent group title` | Title that opens the chat → `variant="link" size="inline"` with a `truncate` span. |
| [standalone-plugins/glance/components/project-image.tsx](../../../standalone-plugins/glance/components/project-image.tsx) | `ProjectImagePreview (Retry image, View image)` | Raw underlined actions → `variant="link" size="inline" className="underline"`. |
| [standalone-plugins/glance/components/status-banner.tsx](../../../standalone-plugins/glance/components/status-banner.tsx) | `StatusBanner "+N more"` | → `variant="link-muted" size="inline"`; keep `aria-expanded`. |
| [standalone-plugins/stats/components/stats-overview.tsx](../../../standalone-plugins/stats/components/stats-overview.tsx) | `StatsOverview group filter, Open chat (130)` | Primary title that filters → `variant="link" size="inline"`; keep `disabled={loading}`; drop the repeating `title`. Open chat (muted `text-xs`) → `variant="link-muted" size="inline"`; keep its `aria-label`. |
| [standalone-plugins/tidy/app.tsx](../../../standalone-plugins/tidy/app.tsx) | `EntryCard title` | Title that opens the chat → `variant="link" size="inline"`; `title="Open this chat"` becomes a Tooltip or goes. |
| [standalone-plugins/tidy/ArchiveApproval.tsx](../../../standalone-plugins/tidy/ArchiveApproval.tsx) | `ChatList title` | Title that opens the chat → `variant="link" size="inline"`; it wraps, so no `truncate` span. |
| [apps/app/src/components/thread/timeline/ToolCallDetailBlock.tsx](../../../apps/app/src/components/thread/timeline/ToolCallDetailBlock.tsx) | `ToolCallDetailBlock Show less (92)` | Muted text action → `variant="link-muted" size="inline"`; keep `aria-expanded`. |
| [apps/app/src/components/thread/timeline/conversation-message-overflow.tsx](../../../apps/app/src/components/thread/timeline/conversation-message-overflow.tsx) | `ConversationMessageOverflowToggle (194), ConversationMessageInlineOverflowToggle (225)` | Muted `text-xs font-medium` toggles → `variant="link-muted" size="inline"` with the type on a wrapper; the inline one keeps `pointer-events-auto`, its fade background and `pl-1.5`. |
| [apps/app/src/components/thread/terminal/TerminalFrame.tsx](../../../apps/app/src/components/thread/terminal/TerminalFrame.tsx) | `TerminalFrame help Got it (224)` | Subtle text action → `variant="link-muted" size="inline" className="ml-auto"`. |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | `checks Show more (256), description Show full (331)` | Muted `h-6 text-xs` toggles → `variant="link-muted" size="inline"` in a `text-xs` wrapper; keep `aria-expanded`. |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | `Repositories Clear (301)` | Muted text action → `variant="link-muted" size="inline"`. |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | `WorkdeskPage footer chats without a checkpoint (1319)` | `.wd-footer li button` → `variant="link-muted" size="inline"`, `type="button"`. |

<!-- inventory:end -->

## Open questions

- Should an inline link be underlined at rest? Of the first 39 sites, 19 underline at rest, 16 only on hover and 4 never (`OnboardingViews` Select all and Select none, `.stm-text-button`). 11 of the 16 muted actions added later (Show less, Clear, Got it, Open chat) never underline either. With the default palette's `--primary` close to the ink, a hover-only link in foreground text cannot be seen at rest. This page keeps each site's current behaviour with `className="underline"` (Button's rules do not list text decoration among what `className` must not change). A compound variant (`link` and `link-muted` at `inline` always underlined) would make it a rule instead.
- `size="inline"` has no coarse height, only a 36 px hit area. Is that enough under the touch rule "every target is at least 36 px on touch", or should inline links be excluded from it by name?
- Titles that open their item turn from `text-foreground` to `text-primary`, which is a hue in non-default palettes. Should titles keep the foreground colour (a third variant), or is the primary colour wanted?
- Should a standalone link action on its own line wrap (`whitespace-normal`, the Automations and Memory pattern) or truncate (Button's rule)? This page leaves those to [control-heights](control-heights.md).
