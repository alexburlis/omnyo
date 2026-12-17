# Icon buttons

Hand-made icon-only buttons, and icon Buttons resized with `className`, move onto Button's three icon sizes. Target: [Button](../components/button.md) at an icon size. The sizes are `icon-xs`, `icon-sm` and `icon`.

Button has three square sizes, each with a touch size and an icon size, a focus ring, press feedback and the ghost hover fill:

| `size` | Mouse | Touch | Icon |
| --- | --- | --- | --- |
| `icon-xs` | 20 px (`size-5`) | 36 px (`pointer-coarse:size-9`) | 14 px |
| `icon-sm` | 24 px (`size-6`) | 32 px (`pointer-coarse:size-8`) | 16 px |
| `icon` | 28 px (`size-7`) | 36 px (`pointer-coarse:size-9`) | 16 px |

The hand-made ones use 14 to 44 px, rarely grow on touch, often draw their own ring or none, and many carry a `title` instead of a tooltip.

Ownership:

- A hand-made focus ring on an icon button is counted by [focus-rings](focus-rings.md); moving the button here removes it. A `title` on it is a [tooltips](tooltips.md) site.
- Copy buttons are [copy-buttons](copy-buttons.md), tab close buttons [closeable-tabs](closeable-tabs.md), a search field's clear button [search-fields](search-fields.md), an attachment's remove button [attachments](attachments.md), the dismiss inside a tinted error box [notices](notices.md). The rules below exclude or skip them.
- Wrapping text Buttons and `pointer-coarse:min-h-11` belong to [control-heights](control-heights.md) and [touch-targets](touch-targets.md). A resized icon Button is owned here, as `control-heights` says.
- `:focus-visible` selector lines of the plugin icon classes are skipped by `plugin-icon-css`; [focus-rings](focus-rings.md) counts the ring under them.
- Canvas `.cnv-tool` is owned here, including the few that show a label beside the icon (`data-labelled`). The workbench mode toggles in `canvas/components/panel.tsx:835` are also counted by [segmented-controls](segmented-controls.md) on their `aria-pressed` line (836); move them once, as the segmented-controls page decides for the group.
- A `.stm-tool` that shows text (`.stm-tool--text`), and its caret, is [buttons](buttons.md). `:is(.stm-tool, .stm-cause-link):hover` (`state-machines/src/styles/base.css:179`) is counted here; drop `.stm-cause-link` from it when buttons moves that one.

## Spot it

| Variant | Real snippet | Where |
| --- | --- | --- |
| A. Raw square icon button | `"inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"` | 46 lines in 32 files. App: `GitDiffCardHeader.tsx`, `ModelPickerMatrix.tsx`, `ModelReasoningPicker.tsx`, `ModelSpeedControl.tsx`, `ComposerSuggestionCard.tsx`, `MentionMenu.tsx` (44 px), `ThreadStorageSection.tsx`, `info-list.tsx`, `DecisionView.tsx` (round), `PendingInteractionShell.tsx`, `MessageActionBar.tsx` (`ACTION_BUTTON_CLASS`), `TurnGitPill.tsx` (`COMMIT_LINK_CLASS` on an `<a>`), `ThreadTableOfContents.tsx` (`h-7 w-8`), `markdown-preview.tsx`, `open-in-editor-button.tsx`. Plugins: `docs` `DocumentAction`, `inline-vis` (44 px), `plugin-api-docs` (36 px, 28 px in a wide container), `provider-usage`, `account-usage`, `prompt-library`, `push-notifications`, `tasks`, `team-chat` (the composer's formatting toolbar, six `size-6` buttons), `browser-automation` and `workflows` (an expand button joined to a header button), `workspace-github` |
| B. Raw padded icon button | `className="rounded-md p-1 text-muted-foreground hover:bg-state-hover hover:text-foreground"` around a 14 px icon | 17 lines. `plugins/team-chat/app/ChannelTimeline.tsx` message actions (7), `ChatSidebar.tsx` (5), `apps/app/src/components/notifications/NotificationCenter.tsx` (`ROW_ACTION_CLASS`), `ThreadMetadataContent.tsx` (2), `SharePopover.tsx` and `ThreadCommentsPanel.tsx` (destructive dismiss, `rounded p-0.5 text-destructive-text hover:bg-destructive/12`) |
| C. Icon Button resized with `className` | `<Button variant="ghost" size="icon" className="size-8 text-subtle-foreground" …>` | 77 Buttons in 34 files, plus `FilePreview.tsx`'s header constant, listed by hand below. JSX spans lines, so no rule finds them. Most often `size-7` (repeats `icon`), `size-6`, `size-8`, `h-7 w-7`, `rounded-full` |
| D. A local icon-button component | `function ToolbarButton(…) { return <button className={cn("flex size-6 shrink-0 items-center justify-center rounded-md transition-colors", …)} title={unavailableReason ?? label} …> }` | `plugins/monaco-editor/components/FileToolbar.tsx` `ToolbarButton`; `apps/app/src/components/ui/open-in-editor-button.tsx` `OpenInEditorButton`; `plugins/docs/app.tsx` `DocumentAction`; `standalone-plugins/state-machines/src/ui/inspector/fields.tsx` `IconButton` (28 px, `title`, a `danger` tone) |
| E. Plugin CSS icon button | `<button className="cnv-project-icon-button" aria-label="…">` with `.cnv-project-icon-button { width: 26px; height: 26px; border-radius: 7px; … }` | `standalone-plugins/canvas` (`.cnv-project-icon-button`, `.cnv-hud-button`), `branch-tree` (`.bt-icon-button`), `skill-discovery` (`.sd-icon-button`), `chat-topics` (`.ct-retry-button` 24 × 26 px, `.ct-tags-button` 26 px), `project-actions` (`.pa-icon-only`, `.pa-stop`, `.pa-error-close`), `state-machines` (`.stm-icon-button`, `.stm-tool`), and also `canvas` `.cnv-tool` (28 px toolbar), `workdesk` (`.wd-refresh` 30 px round, `.wd-done` 26 px round), `chat-topics` (`.ctf-answer-send` 26 px fill, `.ct-project-new` 24 px), `chat-groups` and `chat-topics` (`.cg-row-menu`, 28 × 36 px row menu), `storage-retention` worktrees (`.wt-side-close`, a `×` glyph) |
| F. The plugin scaffold teaches it | `<Button variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-foreground" …><Icon name="Trash2" className="size-4" /></Button>` | `packages/templates/src/plugin-scaffold.ts` (every new plugin starts with it) |

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app/src`, `packages/*` | `import { Button } from "@omnyo/shared-ui/button";` and `import { Icon } from "@omnyo/shared-ui/icon";` |
| `plugins/*` | `import { Button } from "@/components/ui/button";` Required in the forkable plugins listed in `scripts/forkable-plugins.json` (here `docs`, `inline-vis`, `monaco-editor`, `plugin-api-docs`, `provider-usage`, `prompt-library`, `push-notifications`, `tasks`, `browser-automation`, `workflows`, `secrets`, `environment-modal-sandbox`, `account-pool`). `team-chat`, `storage-retention` and `account-usage` import `@omnyo/shared-ui/<module>`; follow the file's other shared imports. |
| `standalone-plugins/*` | `import { Button } from "@omnyo/shared-ui/button";` (every standalone plugin in this repository imports `@omnyo/shared-ui/<module>`). Check `package.json` has `"@omnyo/shared-ui": "workspace:*"`. |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/button.json`, then `@/components/ui/button`. |

### Pick the size

| The hand-made box | `size` | Change |
| --- | --- | --- |
| 14 to 20 px: `size-3.5`, `size-4`, `size-5`, `p-0.5` around a 12 or 14 px icon | `icon-xs` | None at 20 px; smaller ones grow. 36 px on touch |
| 22 to 26 px: `size-6`, `size-6.5`, `p-1` around a 14 px icon, plugin CSS at 24 to 26 px | `icon-sm` | 32 px on touch |
| 28 px: `size-7`, `h-7 w-7`, `h-7 w-8`, `.stm-icon-button` | `icon` | 36 px on touch |
| 32 px: `size-8`, `min-h-8 w-8` | `icon` | 4 px smaller with a mouse. See Open questions |
| 36 to 44 px: `size-9 @2xl/guide:size-7` (plugin-api-docs), `size-10`, `size-11` (`MentionMenu`, inline-vis) | `icon` | 28 px with a mouse, 36 px on touch. The 44 px ones are a [touch-targets](touch-targets.md) question first |

A site that also grows on touch by hand (`pointer-coarse:size-9`, `max-md:pointer-coarse:size-8`) loses that class: the size brings its own. `size-6 pointer-coarse:size-9` (tasks top bar, `AppSidebar`) becomes `icon-sm`, which is 32 px on touch, not 36; that `icon-sm` stops at 32 px is an open question on [control-heights](control-heights.md#open-questions), not something to fix at the call site.

### Map the rest

| The hand-made one | Becomes |
| --- | --- |
| `hover:bg-state-hover`, no resting fill | `variant="ghost"` |
| A resting fill (`bg-surface-recessed`, team-chat "Add bookmark") | `variant="soft"` |
| `text-muted-foreground` or `text-subtle-foreground` at rest | `className="text-muted-foreground"`, the one colour change [Button's rules](../components/button.md#rules) allow. Subtle becomes muted, one step darker; that is intended. |
| `hover:text-foreground`, `hover:bg-*`, `aria-pressed:bg-*`, `data-[state=open]:bg-*` | Delete. `ghost` styles hover, `aria-pressed` and `data-state="open"`. |
| Sidebar colours (`hover:bg-sidebar-accent hover:text-sidebar-foreground`, provider-usage, account-usage) | Delete; `ghost`'s `bg-state-hover` works on the sidebar surface. |
| `rounded`, `rounded-sm`, `rounded-full` | Delete. Icon sizes are `rounded-md` (6 px). |
| A hand focus ring (`focus-visible:ring-*`, `outline-none`) | Delete. |
| `transition-*`, `duration-*`, `cursor-pointer`, `disabled:opacity-*` | Delete. Button has its own. |
| `<Icon className="size-3.5" />` or `size-4` | Delete the size. The Button sizes the icon. |
| A raw `<svg>` child (monaco `FileToolbar` `SaveIcon`, `TreeIcon`, `RotateIcon`) | Keep its size class, or swap it for `Icon`. Button sizes only `[data-icon-root]` (`Icon` and the SDK's `experimental_Icon`), not a bare `svg` ([`button.tsx:10`](../../../packages/shared-ui/src/components/ui/button.tsx)). |
| `FOCUS_RING_CLASS` or `INSET_FOCUS_RING_CLASS` from `focus-ring` (`NotificationCenter.tsx` `ROW_ACTION_CLASS`) | Delete. Button draws `FOCUS_RING_CLASS`, 2 px outside its edge, and `className` may not swap it. Leave at least 4 px between the button and an `overflow-hidden` edge so the ring is not clipped. |
| `title` | Delete, and wrap the Button in a [Tooltip](../components/tooltip.md) when the label is not obvious. |
| Hover-reveal (`opacity-0 group-hover:opacity-100`, `HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS`) | Keep; it is placement, and [hover-reveal](hover-reveal.md) owns it. |
| Placement (`absolute`, `ml-auto`, `shrink-0`, `-mr-1`, `self-start`) | Keep. |
| An `<a href>` drawn as an icon button | `<Button asChild variant="ghost" size="icon-sm"><a …>…</a></Button>` |
| Destructive tint (`text-destructive-text hover:bg-destructive/12`, `.stm-icon-button--danger`) | No shared variant yet. Leave the tint and move the size; see Open questions. |

Every icon-only Button keeps `type="button"` and its `aria-label`.

### A. Raw square → `Button`

```tsx
// Before: plugins/docs/app.tsx DocumentAction
<Tooltip>
  <TooltipTrigger asChild>
    <span className="inline-flex">
      <button
        type="button"
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
        className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-default disabled:opacity-40"
      >
        <Icon name={icon} className="size-3" />
      </button>
    </span>
  </TooltipTrigger>
  <TooltipContent>{label}</TooltipContent>
</Tooltip>

// After
import { Button } from "@/components/ui/button";

<Tooltip>
  <TooltipTrigger asChild>
    <span className="inline-flex">
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="text-muted-foreground"
        aria-label={label}
        disabled={disabled}
        onClick={onClick}
      >
        <Icon name={icon} aria-hidden="true" />
      </Button>
    </span>
  </TooltipTrigger>
  <TooltipContent>{label}</TooltipContent>
</Tooltip>
```

The `span` stays: it lets the tooltip open over a disabled button. The icon grows from 12 to 14 px. The copy action in the same toolbar is a [copy-buttons](copy-buttons.md) site.

### B. Raw padded → `Button`

```tsx
// Before: plugins/team-chat/app/ChannelTimeline.tsx MessageRow
<button
  type="button"
  aria-label="Reply in thread"
  title="Reply in thread"
  onClick={…}
  className="rounded-md p-1 text-muted-foreground hover:bg-state-hover hover:text-foreground"
>
  <Icon name="MessageSquare" className="size-3.5" />
</button>

// After
<Button type="button" variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Reply in thread" onClick={…}>
  <Icon name="MessageSquare" aria-hidden="true" />
</Button>
```

The box grows from 22 to 24 px and the icon from 14 to 16 px. The `title` goes ([tooltips](tooltips.md)).

`NotificationCenter.tsx` `ROW_ACTION_CLASS` (line 54) styles both Dismiss (line 236) and `NotificationCopyButton` (line 94), a [copy-buttons](copy-buttons.md) site that waits for that family's Build first. Move Dismiss now to `<Button type="button" variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Dismiss notification" onClick={dismissItem}>`. Keep the constant until copy-buttons replaces the copy button, which deletes it: the `raw-padded` rule keeps listing line 55 until then.

The `raw-padded` rule also matches a shared `Button size="icon"` resized with `size-6 … rounded-full p-0` (`ThreadMetadataContent.tsx:186`, Clear parent thread). Move that one as [variant C](#c-resized-button--pick-the-size): `size="icon-sm"`, keep `shrink-0` and `text-muted-foreground`, and drop the size, radius, padding, hover, `max-md:pointer-coarse:*` and `[&_[data-icon-root]]` classes. The icon grows from 12 to 16 px.

### C. Resized `Button` → pick the size

```tsx
// Before: standalone-plugins/workspace-github/components/workbench.tsx WorkRow
<Button variant="ghost" size="icon" className="size-6 text-muted-foreground" aria-label={`Open #${item.number} on GitHub`} …>

// After
<Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={`Open #${item.number} on GitHub`} …>
```

```tsx
// Before: apps/app/src/components/thread/terminal/TerminalFrame.tsx
<Button variant="ghost" size="icon" className="size-7 rounded-full text-subtle-foreground hover:text-foreground" aria-label="Hide terminal" …>

// After: size-7 repeats icon; the round corner goes
<Button variant="ghost" size="icon" className="text-muted-foreground" aria-label="Hide terminal" …>
```

### D. An icon link → `Button asChild`

```tsx
// Before: apps/app/src/components/thread/timeline/TurnGitPill.tsx
const COMMIT_LINK_CLASS = `inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground ${CONTROL_PRESS_TRANSITION} ${CONTROL_PRESS_FEEDBACK} hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:size-8`;
<a className={COMMIT_LINK_CLASS} href={…} …>

// After
<Button asChild variant="ghost" size="icon-sm" className="text-muted-foreground">
  <a href={…} …>…</a>
</Button>
```

### E. A local component → a thin wrapper or none

```tsx
// Before: standalone-plugins/state-machines/src/ui/inspector/fields.tsx
export function IconButton({ icon, label, onClick, disabled = false, tone = "default" }: …) {
  return (
    <button type="button" className={`stm-icon-button${tone === "danger" ? " stm-icon-button--danger" : ""}`} aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <Icon name={icon} fallback="Circle" aria-hidden />
    </button>
  );
}

// After: keep the name so callers do not change
import { Button } from "@omnyo/shared-ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@omnyo/shared-ui/tooltip";

export function IconButton({ icon, label, onClick, disabled = false, tone = "default" }: …) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={tone === "danger" ? "text-muted-foreground stm-icon-button--danger" : "text-muted-foreground"}
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          <Icon name={icon} fallback="Circle" aria-hidden />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
```

Then delete `.stm-icon-button` and its `:hover`, `:disabled`, `:focus-visible` and `svg` rules in `src/styles/forms.css`, keeping only `.stm-icon-button--danger:hover` until the open question on a destructive icon button is answered. The two context rules (`.stm-argv-row .stm-icon-button`, `.stm-kv-grid .stm-icon-button`) are placement; move them to classes on the row. A disabled button does not open a tooltip; when the reason matters, say it in text.

Monaco's `ToolbarButton` becomes a ghost `icon-sm` Button inside `<Tooltip><TooltipTrigger asChild><span className="inline-flex shrink-0">…</span></TooltipTrigger><TooltipContent side="bottom">{label}</TooltipContent></Tooltip>`. It keeps `aria-disabled`, `aria-description` and the `onClick` guard for `unavailableReason`. Button does not style `aria-disabled` (see [Button](../components/button.md#open-questions)), so the unavailable Save loses its 50 % dim (`FileToolbar.tsx:232`); do not add `opacity-50` with `className`. Show `unavailableReason` as visible text, as [tooltips](tooltips.md) asks: a tooltip never shows on touch. The conflict notice under the editor (`plugins/monaco-editor/app.tsx`, `conflictNoticeRef`) already says it.

`OpenInEditorButton` keeps its `forwardRef` and becomes a ghost `icon-xs` Button.

### F. Plugin CSS icon buttons

| Class | `size` | Delete |
| --- | --- | --- |
| `.cnv-project-icon-button` (26 px, 7 px radius) | `icon-sm` | The class in `canvas/project.css`, including its `:focus-visible`; keep the `.cnv-project-section > header > …` reveal rules as classes on the Button |
| `.cnv-hud-button` (zoom in and out over the board; the percentage between them is a text button, see [buttons](buttons.md)) | `icon-sm` with `variant="ghost"`; the HUD keeps its own frame | `.cnv-hud-button` rules in `canvas/app.css` once the percentage button moves too |
| `.bt-icon-button` | `icon-sm` | `.bt-icon-button` rules and its entry in `:is(.bt-branch-button, .bt-disclosure, .bt-icon-button):hover` in `branch-tree/app.css` |
| `.sd-icon-button` (30 px) | `icon` | The rules in `skill-discovery/app.css`; keep `.sd-link-button` in the shared selector lists until [link-buttons](link-buttons.md) removes it |
| `.ct-retry-button` (24 × 26 px), `.ct-tags-button` (26 px) | `icon-sm` | The rules in `chat-topics/app.css`, and `.ct-retry-button` from the `:is(.cg-row-menu, .ct-retry-button)` rail lists |
| `.pa-icon-only` and `.pa-stop` on `.pa-button` (project-actions bar: the refresh-failed glyph and the Force quit ×) | `icon` | `.pa-icon-only`, `.pa-running .pa-stop`, `.pa-stop:hover` and `.pa-popover .pa-stop` in `project-actions/app.css`; drop `:not(.pa-stop)` from `.pa-popover .pa-running > .pa-button` |
| `.stm-tool` (state-machines graph toolbar: Undo, Redo, Fit, Zoom, Keep in view, shortcuts, Close; and the log and outline toolbars) | `icon` | `.stm-tool`, `.stm-tool:focus-visible`, `.stm-tool svg` in `src/styles/base.css` and the `.stm-toolbar .stm-tool` rules in `graph.css`. `.stm-tool--text` and `.stm-tool--toggle` with text stay for [buttons](buttons.md); `.stm-toolbar .stm-tool .stm-tool-caret` (`graph.css:718`) is the caret of the text button and goes with it |
| `.cnv-tool` (canvas board toolbar in `panel.tsx`, project header in `project-header.tsx`, `share.tsx`, `project-adopt.tsx`, `project.tsx:2517`; 28 px, transparent, muted, `aria-pressed` fill) | `icon` with `variant="ghost" className="text-muted-foreground"`. With `data-labelled` (an icon and a word) it is a text Button: `variant="ghost"`, default size; where `data-labelled={!compact}`, pick the size from `compact` | `.cnv-tool` rules in `canvas/app.css` and `project.css`, and its entry in the `:is(.cnv-tool…, .cnv-hud-button, .cnv-header-button):hover` list (`app.css:761`). Drop `className="cnv-project-icon"` from the icon. Keep `cnv-add-to-project` as a hook while `app.css:152` hides its label on narrow screens |
| `.wd-refresh` (`workdesk/views.tsx:1120`, 30 px round, no `type`) | `icon` | `.wd-refresh` and its entry in `:is(.wd-refresh, .wd-select-quiet select, .wd-toggle):hover` (`app.css:71`) |
| `.wd-done` (`views.tsx:914`, 26 px round, border, green on hover, `title="Mark done"`) | `icon-sm` with `variant="outline"` | `.wd-done`, `.wd-done:hover`. The green hover goes (see Open questions) |
| `.ctf-answer-send` (`answer-card.tsx:101`, 26 px, `--ctf-select` fill, `type="submit"`; 34 px on touch) | `icon-sm` with the default variant, `type="submit"` | `.ctf-answer-send` and its `:disabled` and coarse-pointer rules in `chat-topics/app.css` |
| `.ct-project-new` (`chat-topics/app.tsx:1398`, 24 px, revealed on row hover) | `icon-sm` | Only the box rules (`app.css:450`, `:2212`), listed under sites. Keep the class as the hook for the reveal rules (`:462`, `:1108`), which [hover-reveal](hover-reveal.md) leaves alone |
| `.cg-row-menu` (`chat-groups/app.tsx:492`, `chat-topics/components/chat-actions.tsx:69`; 28 × 36 px row menu trigger) | `icon` | Only the box rules: `chat-groups/app.css:315`, `:333`; `chat-topics/app.css:1011` (shared with `.ct-retry-button`), `:2213`. Keep the class for the row reveal and rail placement rules. The rule counts the class in TSX only; the CSS is listed under sites |
| `.pa-error-close` (`project-actions/bar-view.tsx:100`, 20 px, a hand-drawn `×` path) | `icon-xs`, with `<Icon name="X" aria-hidden />` instead of the `svg` | `.pa-error-close`, `:hover` |
| `.wt-side-close` (`storage-retention/src/worktrees/sidebar.tsx:514`, a 20 px `×` glyph, no `type`) | `icon-sm`, with `<Icon name="X" aria-hidden />` | `.wt-side-close`. `sidebar.tsx:327` focuses it with `querySelector(".wt-side-close")`: forward a ref or query a data attribute instead |

### The scaffold

`packages/templates/src/plugin-scaffold.ts` writes the remove button every new plugin starts with. Change it to `<Button variant="ghost" size="icon" className="text-muted-foreground" aria-label={…} onClick={onRemove}><Icon name="Trash2" aria-hidden="true" /></Button>`. The snippet is a template string in that file, not generated.

### When Button lacks a size or variant

Do not keep the hand-made box. Add the size or variant to `packages/shared-ui/src/components/ui/button.tsx`, its catalog page `apps/app/src/components/ui/button.stories.tsx`, `apps/app/src/components/ui/menu-metrics.test.ts` (it checks every size) and [Button](../components/button.md) in one commit, then migrate. The open sizes are 32 px and 44 px, and the open variants are a quiet destructive icon button and an icon button over media.

## Leave alone

| Site | Why |
| --- | --- |
| Title-bar and sidebar-header buttons: `TOP_ROW_ICON_BUTTON_CLASS` (`SidebarHistoryNavigationControls.tsx`, used by `WindowTopRowControls.tsx`), `SIDEBAR_LIST_HEADER_ICON_BUTTON_CLASS` and the New chat Button in `SidebarListHeader.tsx` (`size-[30px] rounded-[8px] pointer-coarse:size-9`) | Window chrome: 28 or 30 px with the 8 px title-bar radius ([size and shape](../foundations/size-and-shape.md)) and `CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS`. Button has no chrome size. The padded rule skips `rounded-[8px]`; see Open questions. |
| Buttons sized with a shared constant: `COARSE_POINTER_HEADER_ICON_BUTTON_CLASS`, `COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS`, `COARSE_POINTER_CHILD_ICON_BUTTON_CLASS`, `HEADER_PANE_ACTION_ICON_BUTTON_CLASS` | Documented header and toolbar sizes in [Touch](../foundations/touch.md); [touch-targets](touch-targets.md) decides them. |
| Drag handles: `SidebarFooterSettings.tsx`, `sortable-settings-rows.tsx`, `plugins/account-pool/app.tsx` `AccountRow` reorder, `QueuedMessagesList.tsx` handle | `touch-none`, grab cursors and dnd-kit listeners; a handle is dragged, not pressed. The square rule skips `touch-none`. |
| `apps/app/src/components/ui/image-lightbox.tsx` previous, next, close | 44 px round controls on a photo, `bg-black/45 text-white`. Button has no on-media variant ([scrims](scrims.md)). |
| `apps/app/src/components/ui/copy-button.tsx`, `ThreadDetailHeader.tsx` copy, `glance/components/dev-servers.tsx` copy, the State Machines `IconButton icon="Copy"` in `run/ActiveWork.tsx:336` | [copy-buttons](copy-buttons.md). Excluded. `ChannelTimeline.tsx`'s copy-link button (Variant B) has the same class as its neighbours, so the padded rule counts it here too; move it with copy-buttons. |
| `PaneTabStrip.tsx` close, `tab-pill.tsx` | [closeable-tabs](closeable-tabs.md). Excluded. |
| `GitDiffToolbar.tsx` clear | [search-fields](search-fields.md). Excluded. |
| `AttachmentPreview.tsx`, `plugins/tasks/views/detail/attachments.tsx` | [attachments](attachments.md). Excluded. |
| Dismiss inside team-chat's tinted error boxes (`app.tsx`, `ChatSidebar.tsx`, `ThreadPane.tsx`: `rounded-md p-0.5 hover:bg-state-hover`) | [notices](notices.md) moves the box and gives it a `Button size="icon-xs"` dismiss. The padded rule skips that exact class. |
| Team-chat emoji cells (`ChannelTimeline.tsx`, `MessageComposer.tsx`: `rounded-md p-1 text-sm`) | A grid of emoji, not icon buttons. Skipped. |
| `packages/shared-ui/src/components/ui/resource/row.tsx` (`ResourceActionButton`, `size-6`), `resource/toolbar.tsx` (`size-8`) | Shared code; excluded from the rules. See Open questions. |
| `plugins/plugin-api-docs/src/wireframes.tsx`, `plugins/theme-preview/` | Drawings of the product and the theme preview. Excluded. |

## Check your work

- Search: `node scripts/design-system-inventory.mjs --page icon-buttons.md --preview` lists what is left.
- App tests, one file at a time through the queue, for example `node scripts/build-queue.mjs --label icon-buttons -- pnpm --filter @omnyo/app exec vitest run --config vitest.config.ts src/components/thread/timeline/MessageActionBar.test.tsx`. Find the tests for a file with `rg -l "<ComponentName>|<aria-label text>" apps/app/src --glob '*.test.tsx'`: some files have none beside them (`NotificationCenter.tsx` is covered by `src/lib/notifications/notification-center.test.tsx` and `src/components/sidebar/AppSidebar.test.tsx`). `src/components/ui/menu-metrics.test.ts` checks the size ladder.
- Plugin tests: `node scripts/build-queue.mjs --label icon-buttons -- pnpm --filter <package> test`, for example `omnyo-plugin-team-chat`, `omnyo-plugin-simple-notes` (`plugins/docs`), `omnyo-plugin-tasks`, `omnyo-plugin-monaco-editor`, `omnyo-plugin-workspace-github`, `omnyo-plugin-state-machines`, `omnyo-plugin-canvas`. A directory filter (`--filter ./plugins/<dir>` or `./standalone-plugins/<dir>`) saves looking up names such as `omnyo-plugin-omnyo--prompt-library`. Tests that find a button by `title` change to its accessible name. If you wrapped a button in a Tooltip, give the plugin's tests a `TooltipProvider` first ([tooltips](tooltips.md#imports)), or they throw "`Tooltip` must be used within `TooltipProvider`": `plugins/monaco-editor/vitest.config.ts` has no setup file, and `app.test.tsx` renders the toolbar through `renderSlot`.
- Templates: `node scripts/build-queue.mjs --label icon-buttons -- pnpm --filter @omnyo/templates test` after changing the scaffold.
- Catalog: `pnpm --filter @omnyo/app storybook`, Components → Button (`components--button--overview`), the icon sizes. Compare hover, pressed and focus with your button.
- Light and dark: `text-muted-foreground` on the hover fill; a button on the sidebar surface.
- Coarse pointer: rows of `icon-sm` actions grow to 32 px and `icon-xs` to 36 px; check rows and toolbars still fit on a tablet.
- Forced colours: the icon draws in `currentColor` and the focus ring shows.
- Keyboard and screen readers: Tab reaches every button, the ring shows, and each is named by `aria-label`.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "raw-square",
      "pattern": "[\"'`](?=[^\"'`]*\\b(?:size-(?:3\\.5|4|5|6|6\\.5|7|8|9|10|11)|h-[4-9] w-[4-9]|size-\\[\\d+px\\])(?![\\w-]))(?=[^\"'`]*\\b(?:items-center justify-center|justify-center items-center|place-items-center|place-content-center)\\b)(?=[^\"'`]*\\bhover:(?:bg|text)-)",
      "unless": "\\btouch-none\\b",
      "fileTypes": ["tsx", "ts"],
      "exclude": [
        "packages/shared-ui/src/components/ui/",
        "packages/plugin-registry",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "plugins/theme-preview/",
        "apps/app/src/components/ui/copy-button.tsx",
        "apps/app/src/views/thread-detail/ThreadDetailHeader.tsx",
        "standalone-plugins/glance/components/dev-servers.tsx",
        "apps/app/src/views/thread-detail/PaneTabStrip.tsx",
        "apps/app/src/components/secondary-panel/GitDiffToolbar.tsx",
        "apps/app/src/components/promptbox/AttachmentPreview.tsx",
        "plugins/tasks/views/detail/attachments.tsx"
      ],
      "note": "A raw button (or a class constant for one) with a square size, centring and a hover colour. Replace with `Button variant=\"ghost\" size=\"icon-xs\" | \"icon-sm\" | \"icon\"`."
    },
    {
      "id": "raw-padded",
      "pattern": "[\"'`](?=[^\"'`]*\\brounded(?:-md|-sm|-full)?\\b)(?=[^\"'`]*(?<![\\w-])p-(?:0|0\\.5|1|1\\.5)(?![\\w.-]))(?=[^\"'`]*\\bhover:(?:bg|text)-)(?![^\"'`]*\\b(?:px-|py-|gap-|w-full|flex-1|truncate)\\S*)",
      "unless": "rounded-\\[8px\\]|\\btext-sm\\b|justify-center rounded-md p-1 hover:bg-state-hover\"|^\\s*className=\"(?:shrink-0 )?rounded-md p-0\\.5 hover:bg-state-hover\"\\s*$",
      "fileTypes": ["tsx", "ts"],
      "exclude": [
        "packages/shared-ui/src/components/ui/",
        "packages/plugin-registry",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "plugins/theme-preview/",
        "plugins/tasks/views/detail/attachments.tsx"
      ],
      "note": "A raw button sized by padding around its icon (`rounded-md p-1`, `p-0.5`). Replace with `Button size=\"icon-sm\"` (22 px and up) or `\"icon-xs\"`."
    },
    {
      "id": "plugin-icon-class",
      "pattern": "\\b(?:bt-icon-button|cnv-project-icon-button|sd-icon-button|stm-icon-button|stm-tool|ct-retry-button|ct-tags-button|pa-icon-only|pa-stop|cnv-hud-button|cnv-tool|wd-refresh|wd-done|ctf-answer-send|ct-project-new|cg-row-menu|pa-error-close|wt-side-close)(?![\\w-])",
      "unless": "stm-tool--text|min-w-\\[|isContainerContextMenuTarget|querySelector",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["tsx"],
      "note": "A raw button drawn as an icon button by plugin CSS. Replace with `Button variant=\"ghost\"` at the matching icon size."
    },
    {
      "id": "plugin-icon-css",
      "pattern": "(?:^|[\\s,>(])\\.(?:bt-icon-button|cnv-project-icon-button|sd-icon-button|stm-icon-button|stm-tool|ct-retry-button|ct-tags-button|pa-icon-only|pa-stop|cnv-hud-button|cnv-tool|wd-refresh|wd-done|ctf-answer-send|pa-error-close|wt-side-close)(?![\\w-])[^{]*[{,]\\s*$",
      "unless": ":focus-visible",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["css"],
      "note": "The plugin CSS behind those classes. Delete with the last user. `:focus-visible` lines are focus-rings; `.cg-row-menu` and `.ct-project-new` keep their reveal rules, so their box rules are listed under sites."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/commands/AppCommandShortcutOverlay.tsx", "symbol": "ShortcutSheet, ShortcutEditorPopover", "note": "`size-7` on `icon` (delete); `size-6` → `icon-sm`." },
    { "file": "apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx", "symbol": "ProjectMachineSetupDialogContent", "note": "`size-7` on `icon`: delete the class." },
    { "file": "apps/app/src/components/dialogs/RemotePathBrowser.tsx", "symbol": "RemotePathBrowser", "note": "`size-8` → `icon` (32 → 28 px)." },
    { "file": "apps/app/src/components/layout/DesktopZoomIndicator.tsx", "symbol": "DesktopZoomIndicator (2)", "note": "`size-7` on `icon`: delete." },
    { "file": "apps/app/src/components/plugin/management/PluginRowSignal.tsx", "symbol": "PluginRowSignalView", "note": "Resized status Button → pick `icon-xs` or `icon`; delete the size classes." },
    { "file": "apps/app/src/components/promptbox/FollowUpPromptBox.tsx", "symbol": "FollowUpPromptBoxWithComposer", "note": "`size-6 text-subtle-foreground` → `icon-sm`, `text-muted-foreground`." },
    { "file": "apps/app/src/components/promptbox/InlineMessageEditorFrame.tsx", "symbol": "InlineMessageEditorFrame", "note": "`size-6` → `icon-sm`." },
    { "file": "apps/app/src/components/promptbox/VoiceInputTextarea.tsx", "symbol": "VoiceInputTextarea (2)", "note": "`size-8 rounded-full p-0 max-md:pointer-coarse:size-10`: no 32 / 40 px round step; waits on the composer question in control-heights." },
    { "file": "apps/app/src/components/promptbox/banner/QueuedMessageStartOnMenu.tsx", "symbol": "QueuedMessageStartOnMenu", "note": "`compact ? size-7 : size-8` → `icon`." },
    { "file": "apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx", "symbol": "QueuedMessageRow (4)", "note": "`compact ? size-7 : size-8` → `icon`; keep the handle (Leave alone)." },
    { "file": "apps/app/src/components/secondary-panel/FilePreview.tsx", "symbol": "FilePreviewHeader, FILE_PREVIEW_HEADER_ICON_BUTTON_CLASS", "note": "20 px, 12 px icon, 36 px on phones → `icon-xs`; delete the constant; the menu trigger's `max-md:pointer-coarse:size-10` goes." },
    { "file": "apps/app/src/components/settings/KeyboardSettingsSection.tsx", "symbol": "KeyboardCommandRow (2)", "note": "`size-7` on `icon`: delete." },
    { "file": "apps/app/src/components/settings/MachineEnvironmentSettings.tsx", "symbol": "Automatic, Inherited and Variable rows (4)", "note": "`size-8 text-subtle-foreground` → `icon`, `text-muted-foreground`." },
    { "file": "apps/app/src/components/settings/ProvidersSettingsSection.tsx", "symbol": "ProviderActionsMenu", "note": "`size-8` → `icon`." },
    { "file": "apps/app/src/components/settings/VoiceInputSettingsSection.tsx", "symbol": "VoiceInputSettingsSectionContent", "note": "`size-7` on `icon`: delete." },
    { "file": "apps/app/src/components/sidebar/AppSidebar.tsx", "symbol": "AppSidebar dismiss", "note": "`size-6 pointer-coarse:size-9` → `icon-sm` (32 px on touch)." },
    { "file": "apps/app/src/components/sidebar/RailToolsLauncher.tsx", "symbol": "RailToolsLauncher pin", "note": "`size-7` on `icon`: delete." },
    { "file": "apps/app/src/components/storage/ArchiveStorageCleanupBannerHost.tsx", "symbol": "ArchiveStorageCleanupBannerHost", "note": "`size-7` on `icon`: delete." },
    { "file": "apps/app/src/components/thread/terminal/TerminalFrame.tsx", "symbol": "TerminalFrame (3)", "note": "`size-7 rounded-full text-subtle-foreground hover:text-foreground` → `icon`, `text-muted-foreground`." },
    { "file": "apps/app/src/components/ui/app-toast.tsx", "symbol": "AppToastContent dismiss", "note": "`size=\"icon\"` with `size-5 rounded-md` → `icon-xs`." },
    { "file": "apps/app/src/components/ui/markdown-mermaid-diagram.tsx", "symbol": "MermaidDiagramDialog (3), MarkdownMermaidDiagram (2)", "note": "`size-7` on `icon`: delete. The copy button there is a copy-buttons site." },
    { "file": "apps/app/src/views/thread-detail/PaneHeaderContextMenu.tsx", "symbol": "PaneHeaderControls close", "note": "`size-7` on `icon`: delete." },
    { "file": "plugins/account-pool/AccountListRow.tsx", "symbol": "AccountListRow actions", "note": "`h-7 w-7` and its own open fill → `icon`; `ghost` styles `data-state=open`." },
    { "file": "plugins/docs/app.tsx", "symbol": "DocsDirectiveCard, DocumentPanel, DocsFileOpener, NotesSidebarNavigation (4), Tree", "note": "`size-8` → `icon`; `size-7` on `icon`: delete." },
    { "file": "plugins/environment-modal-sandbox/app.tsx", "symbol": "LaunchOptionsSettings remove", "note": "`size-8` → `icon`." },
    { "file": "plugins/secrets/app.tsx", "symbol": "SecretRequestInteraction reveal", "note": "`size-7` on `icon`: delete." },
    { "file": "plugins/storage-retention/app.tsx", "symbol": "MachineRow, RowActionButton, DeveloperStorage", "note": "`size-7` on `icon`: delete." },
    { "file": "plugins/tasks/editor/tasks-editor.tsx", "symbol": "TasksEditor actions", "note": "`size-7` on `icon`: delete." },
    { "file": "plugins/tasks/shell/topbar.tsx", "symbol": "TaskPager (2), RefreshTasksButton, TasksTopbar back", "note": "`size-6 max-md:pointer-coarse:size-9` → `icon-sm`; `size-7 … active:bg-state-active … max-md:pointer-coarse:size-9` → `icon`." },
    { "file": "plugins/tasks/views/manage/manage-panel.tsx", "symbol": "LabelsSection (2), FolderRow (2)", "note": "`size-6` → `icon-sm`." },
    { "file": "plugins/monaco-editor/components/FileToolbar.tsx", "symbol": "ToolbarButton", "note": "Local 24 px icon button with `title` and an unavailable state → ghost `icon-sm` Button; show the reason as text or a Tooltip." },
    { "file": "standalone-plugins/canvas/components/item-share.tsx", "symbol": "ItemSharePopoverBody remove", "note": "`size-7` on `icon`: delete." },
    { "file": "standalone-plugins/sentry/src/ui/route-editor.tsx", "symbol": "RouteEditor close (112)", "note": "A raw `×` text glyph styled by `:where(.sentry-panel) button` (34 px, bordered) → `variant=\"ghost\" size=\"icon-sm\"` with `<Icon name=\"X\" aria-hidden />`; keep `aria-label=\"Close repository mapping\"`. Move it with the other Sentry buttons ([buttons](buttons.md))." },
    { "file": "standalone-plugins/self-improvement/app.tsx", "symbol": "SidebarAction, Review, Overlay (3)", "note": "`size-7` on `icon`: delete. `SidebarAction` (`size-8 pointer-coarse:size-10`) has no step: `icon`, or ask." },
    { "file": "standalone-plugins/workspace-github/app.tsx", "symbol": "PanelHeader refresh, GithubPanel new issue", "note": "`size-8` → `icon`; `size-7` on `icon`: delete." },
    { "file": "standalone-plugins/workspace-github/components/inspector.tsx", "symbol": "InspectorHeader (4)", "note": "`size-7` on `icon`: delete." },
    { "file": "standalone-plugins/workspace-github/components/workbench.tsx", "symbol": "WorkRow (4), RowMenu", "note": "`size-6` → `icon-sm`." },
    { "file": "packages/templates/src/plugin-scaffold.ts", "symbol": "todo remove button", "note": "The scaffold writes `size=\"icon\" className=\"size-7 text-muted-foreground hover:text-foreground\"` into every new plugin → `className=\"text-muted-foreground\"`." },
    { "file": "plugins/storage-retention/src/worktrees/app.tsx", "symbol": "changes inspector close (1967)", "note": "A raw `×` glyph styled by `.wt-detail header button` (`style.css:559`) → `variant=\"ghost\" size=\"icon-sm\"` with `<Icon name=\"X\" aria-hidden />`, `type=\"button\"`; keep `aria-label`. Delete the CSS rule with it." },
    { "file": "plugins/storage-retention/src/worktrees/sidebar.tsx", "symbol": "popover focus (327)", "note": "`querySelector(\".wt-side-close\")` → a ref or data attribute on the new close Button." },
    { "file": "standalone-plugins/chat-groups/app.css", "symbol": ".cg-row-menu (315), .cg-row-menu:hover (333)", "note": "Box rules for the row menu trigger; delete when it is an `icon` Button. Keep the reveal rules (328–330, 367)." },
    { "file": "standalone-plugins/chat-topics/app.css", "symbol": ".ct-project-new (450), .cg-row-menu in the box list (1011), the hover list (2212, 2213)", "note": "Delete these entries with the buttons. Keep the reveal, rail and coarse-pointer rules (184, 190, 252, 288–322, 462, 1107–1108) that use the classes as hooks." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**191 matching lines in 73 files** (app 22 · plugins 40 · standalone plugins 129), plus 42 listed by hand.

### `raw-square` — 46 lines in 32 files

A raw button (or a class constant for one) with a square size, centring and a hover colour. Replace with `Button variant="ghost" size="icon-xs" | "icon-sm" | "icon"`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/git-diff/GitDiffCardHeader.tsx](../../../apps/app/src/components/git-diff/GitDiffCardHeader.tsx) | 89 |
| [apps/app/src/components/pickers/ModelPickerMatrix.tsx](../../../apps/app/src/components/pickers/ModelPickerMatrix.tsx) | 171, 1040 |
| [apps/app/src/components/pickers/ModelReasoningPicker.tsx](../../../apps/app/src/components/pickers/ModelReasoningPicker.tsx) | 2025 |
| [apps/app/src/components/pickers/ModelSpeedControl.tsx](../../../apps/app/src/components/pickers/ModelSpeedControl.tsx) | 22 |
| [apps/app/src/components/promptbox/ComposerSuggestionCard.tsx](../../../apps/app/src/components/promptbox/ComposerSuggestionCard.tsx) | 548 |
| [apps/app/src/components/promptbox/mentions/MentionMenu.tsx](../../../apps/app/src/components/promptbox/mentions/MentionMenu.tsx) | 422 |
| [apps/app/src/components/secondary-panel/info/info-list.tsx](../../../apps/app/src/components/secondary-panel/info/info-list.tsx) | 388 |
| [apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx](../../../apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx) | 74 |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | 378, 393 |
| [apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx](../../../apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx) | 159 |
| [apps/app/src/components/thread/timeline/MessageActionBar.tsx](../../../apps/app/src/components/thread/timeline/MessageActionBar.tsx) | 127 |
| [apps/app/src/components/thread/timeline/TurnGitPill.tsx](../../../apps/app/src/components/thread/timeline/TurnGitPill.tsx) | 65 |
| [apps/app/src/components/thread/toc/ThreadTableOfContents.tsx](../../../apps/app/src/components/thread/toc/ThreadTableOfContents.tsx) | 1385 |
| [apps/app/src/components/ui/markdown-preview.tsx](../../../apps/app/src/components/ui/markdown-preview.tsx) | 943 |
| [apps/app/src/components/ui/open-in-editor-button.tsx](../../../apps/app/src/components/ui/open-in-editor-button.tsx) | 28 |
| [plugins/account-usage/components/usage-footer.tsx](../../../plugins/account-usage/components/usage-footer.tsx) | 1354 |
| [plugins/browser-automation/app.tsx](../../../plugins/browser-automation/app.tsx) | 52 |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 1045 |
| [plugins/inline-vis/app.tsx](../../../plugins/inline-vis/app.tsx) | 137, 344 |
| [plugins/plugin-api-docs/src/product-map.tsx](../../../plugins/plugin-api-docs/src/product-map.tsx) | 746 |
| [plugins/plugin-api-docs/src/surface-card.tsx](../../../plugins/plugin-api-docs/src/surface-card.tsx) | 184, 197 |
| [plugins/plugin-api-docs/src/used-by.tsx](../../../plugins/plugin-api-docs/src/used-by.tsx) | 55, 174, 191 |
| [plugins/prompt-library/app.tsx](../../../plugins/prompt-library/app.tsx) | 815 |
| [plugins/provider-usage/app.tsx](../../../plugins/provider-usage/app.tsx) | 935, 953 |
| [plugins/push-notifications/chat-notices.tsx](../../../plugins/push-notifications/chat-notices.tsx) | 385 |
| [plugins/tasks/views/list/property-menus.tsx](../../../plugins/tasks/views/list/property-menus.tsx) | 140 |
| [plugins/tasks/views/manage/new-task-dialog.tsx](../../../plugins/tasks/views/manage/new-task-dialog.tsx) | 748 |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | 507, 682 |
| [plugins/team-chat/app/MessageComposer.tsx](../../../plugins/team-chat/app/MessageComposer.tsx) | 1017, 1026, 1035, 1044, 1057, 1066 |
| [plugins/workflows/src/app.tsx](../../../plugins/workflows/src/app.tsx) | 103 |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | 584 |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | 229, 487 |

### `raw-padded` — 17 lines in 6 files

A raw button sized by padding around its icon (`rounded-md p-1`, `p-0.5`). Replace with `Button size="icon-sm"` (22 px and up) or `"icon-xs"`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/notifications/NotificationCenter.tsx](../../../apps/app/src/components/notifications/NotificationCenter.tsx) | 55 |
| [apps/app/src/components/secondary-panel/ThreadMetadataContent.tsx](../../../apps/app/src/components/secondary-panel/ThreadMetadataContent.tsx) | 186, 312 |
| [apps/app/src/components/sharing/SharePopover.tsx](../../../apps/app/src/components/sharing/SharePopover.tsx) | 514 |
| [apps/app/src/components/sharing/ThreadCommentsPanel.tsx](../../../apps/app/src/components/sharing/ThreadCommentsPanel.tsx) | 252 |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 813, 851, 870, 893, 909, 927, 941 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 1033, 1127, 1145, 1245, 1609 |

### `plugin-icon-class` — 60 lines in 24 files

A raw button drawn as an icon button by plugin CSS. Replace with `Button variant="ghost"` at the matching icon size.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/sidebar.tsx](../../../plugins/storage-retention/src/worktrees/sidebar.tsx) | 514 |
| [standalone-plugins/branch-tree/app.tsx](../../../standalone-plugins/branch-tree/app.tsx) | 139, 397 |
| [standalone-plugins/canvas/components/panel.tsx](../../../standalone-plugins/canvas/components/panel.tsx) | 789, 800, 814, 835, 848, 859, 870 |
| [standalone-plugins/canvas/components/project-adopt.tsx](../../../standalone-plugins/canvas/components/project-adopt.tsx) | 56 |
| [standalone-plugins/canvas/components/project-chat.tsx](../../../standalone-plugins/canvas/components/project-chat.tsx) | 650, 659, 818 |
| [standalone-plugins/canvas/components/project-header.tsx](../../../standalone-plugins/canvas/components/project-header.tsx) | 204, 245, 259, 276 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 2439, 2470, 2486, 2517, 2768, 2987, 3476 |
| [standalone-plugins/canvas/components/share.tsx](../../../standalone-plugins/canvas/components/share.tsx) | 59 |
| [standalone-plugins/canvas/components/world.tsx](../../../standalone-plugins/canvas/components/world.tsx) | 1666, 1685 |
| [standalone-plugins/chat-groups/app.tsx](../../../standalone-plugins/chat-groups/app.tsx) | 492 |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | 558, 1398 |
| [standalone-plugins/chat-topics/components/answer-card.tsx](../../../standalone-plugins/chat-topics/components/answer-card.tsx) | 101 |
| [standalone-plugins/chat-topics/components/chat-actions.tsx](../../../standalone-plugins/chat-topics/components/chat-actions.tsx) | 69 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 541 |
| [standalone-plugins/chat-topics/components/inbox-settings.tsx](../../../standalone-plugins/chat-topics/components/inbox-settings.tsx) | 28, 37 |
| [standalone-plugins/chat-topics/components/tag-settings.tsx](../../../standalone-plugins/chat-topics/components/tag-settings.tsx) | 185, 194, 203 |
| [standalone-plugins/project-actions/bar-view.tsx](../../../standalone-plugins/project-actions/bar-view.tsx) | 100, 352, 500 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 1651, 1792, 1973, 2315 |
| [standalone-plugins/skill-discovery/pack-explorer.tsx](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | 941 |
| [standalone-plugins/state-machines/src/ui/graph/Canvas.tsx](../../../standalone-plugins/state-machines/src/ui/graph/Canvas.tsx) | 1637, 1646, 1658, 1667, 1679, 1708, 1719, 1916 |
| [standalone-plugins/state-machines/src/ui/inspector/fields.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/fields.tsx) | 376 |
| [standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx](../../../standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx) | 418 |
| [standalone-plugins/state-machines/src/ui/outline/Outline.tsx](../../../standalone-plugins/state-machines/src/ui/outline/Outline.tsx) | 248 |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | 914, 1120 |

### `plugin-icon-css` — 68 lines in 11 files

The plugin CSS behind those classes. Delete with the last user. `:focus-visible` lines are focus-rings; `.cg-row-menu` and `.ct-project-new` keep their reveal rules, so their box rules are listed under sites.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 792 |
| [standalone-plugins/branch-tree/app.css](../../../standalone-plugins/branch-tree/app.css) | 20, 25, 154 |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 86, 105, 111, 115, 123, 124, 135, 739, 756, 761 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 149, 158, 161, 215, 230, 354, 357, 358, 1301, 1428 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 288, 291, 294, 300, 322, 1012, 1024, 1079, 1101, 2214, 2215, 2529, 2547, 2593, 2596 |
| [standalone-plugins/project-actions/app.css](../../../standalone-plugins/project-actions/app.css) | 38, 139, 142, 213, 227, 393, 420 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 129, 149, 166, 170, 1176 |
| [standalone-plugins/state-machines/src/styles/base.css](../../../standalone-plugins/state-machines/src/styles/base.css) | 161, 179, 188 |
| [standalone-plugins/state-machines/src/styles/forms.css](../../../standalone-plugins/state-machines/src/styles/forms.css) | 142, 159, 169, 179, 358, 435, 440 |
| [standalone-plugins/state-machines/src/styles/graph.css](../../../standalone-plugins/state-machines/src/styles/graph.css) | 702, 709, 718 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 56, 71, 526, 546 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/commands/AppCommandShortcutOverlay.tsx](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) | `ShortcutSheet, ShortcutEditorPopover` | `size-7` on `icon` (delete); `size-6` → `icon-sm`. |
| [apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx](../../../apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx) | `ProjectMachineSetupDialogContent` | `size-7` on `icon`: delete the class. |
| [apps/app/src/components/dialogs/RemotePathBrowser.tsx](../../../apps/app/src/components/dialogs/RemotePathBrowser.tsx) | `RemotePathBrowser` | `size-8` → `icon` (32 → 28 px). |
| [apps/app/src/components/layout/DesktopZoomIndicator.tsx](../../../apps/app/src/components/layout/DesktopZoomIndicator.tsx) | `DesktopZoomIndicator (2)` | `size-7` on `icon`: delete. |
| [apps/app/src/components/plugin/management/PluginRowSignal.tsx](../../../apps/app/src/components/plugin/management/PluginRowSignal.tsx) | `PluginRowSignalView` | Resized status Button → pick `icon-xs` or `icon`; delete the size classes. |
| [apps/app/src/components/promptbox/FollowUpPromptBox.tsx](../../../apps/app/src/components/promptbox/FollowUpPromptBox.tsx) | `FollowUpPromptBoxWithComposer` | `size-6 text-subtle-foreground` → `icon-sm`, `text-muted-foreground`. |
| [apps/app/src/components/promptbox/InlineMessageEditorFrame.tsx](../../../apps/app/src/components/promptbox/InlineMessageEditorFrame.tsx) | `InlineMessageEditorFrame` | `size-6` → `icon-sm`. |
| [apps/app/src/components/promptbox/VoiceInputTextarea.tsx](../../../apps/app/src/components/promptbox/VoiceInputTextarea.tsx) | `VoiceInputTextarea (2)` | `size-8 rounded-full p-0 max-md:pointer-coarse:size-10`: no 32 / 40 px round step; waits on the composer question in control-heights. |
| [apps/app/src/components/promptbox/banner/QueuedMessageStartOnMenu.tsx](../../../apps/app/src/components/promptbox/banner/QueuedMessageStartOnMenu.tsx) | `QueuedMessageStartOnMenu` | `compact ? size-7 : size-8` → `icon`. |
| [apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx](../../../apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx) | `QueuedMessageRow (4)` | `compact ? size-7 : size-8` → `icon`; keep the handle (Leave alone). |
| [apps/app/src/components/secondary-panel/FilePreview.tsx](../../../apps/app/src/components/secondary-panel/FilePreview.tsx) | `FilePreviewHeader, FILE_PREVIEW_HEADER_ICON_BUTTON_CLASS` | 20 px, 12 px icon, 36 px on phones → `icon-xs`; delete the constant; the menu trigger's `max-md:pointer-coarse:size-10` goes. |
| [apps/app/src/components/settings/KeyboardSettingsSection.tsx](../../../apps/app/src/components/settings/KeyboardSettingsSection.tsx) | `KeyboardCommandRow (2)` | `size-7` on `icon`: delete. |
| [apps/app/src/components/settings/MachineEnvironmentSettings.tsx](../../../apps/app/src/components/settings/MachineEnvironmentSettings.tsx) | `Automatic, Inherited and Variable rows (4)` | `size-8 text-subtle-foreground` → `icon`, `text-muted-foreground`. |
| [apps/app/src/components/settings/ProvidersSettingsSection.tsx](../../../apps/app/src/components/settings/ProvidersSettingsSection.tsx) | `ProviderActionsMenu` | `size-8` → `icon`. |
| [apps/app/src/components/settings/VoiceInputSettingsSection.tsx](../../../apps/app/src/components/settings/VoiceInputSettingsSection.tsx) | `VoiceInputSettingsSectionContent` | `size-7` on `icon`: delete. |
| [apps/app/src/components/sidebar/AppSidebar.tsx](../../../apps/app/src/components/sidebar/AppSidebar.tsx) | `AppSidebar dismiss` | `size-6 pointer-coarse:size-9` → `icon-sm` (32 px on touch). |
| [apps/app/src/components/sidebar/RailToolsLauncher.tsx](../../../apps/app/src/components/sidebar/RailToolsLauncher.tsx) | `RailToolsLauncher pin` | `size-7` on `icon`: delete. |
| [apps/app/src/components/storage/ArchiveStorageCleanupBannerHost.tsx](../../../apps/app/src/components/storage/ArchiveStorageCleanupBannerHost.tsx) | `ArchiveStorageCleanupBannerHost` | `size-7` on `icon`: delete. |
| [apps/app/src/components/thread/terminal/TerminalFrame.tsx](../../../apps/app/src/components/thread/terminal/TerminalFrame.tsx) | `TerminalFrame (3)` | `size-7 rounded-full text-subtle-foreground hover:text-foreground` → `icon`, `text-muted-foreground`. |
| [apps/app/src/components/ui/app-toast.tsx](../../../apps/app/src/components/ui/app-toast.tsx) | `AppToastContent dismiss` | `size="icon"` with `size-5 rounded-md` → `icon-xs`. |
| [apps/app/src/components/ui/markdown-mermaid-diagram.tsx](../../../apps/app/src/components/ui/markdown-mermaid-diagram.tsx) | `MermaidDiagramDialog (3), MarkdownMermaidDiagram (2)` | `size-7` on `icon`: delete. The copy button there is a copy-buttons site. |
| [apps/app/src/views/thread-detail/PaneHeaderContextMenu.tsx](../../../apps/app/src/views/thread-detail/PaneHeaderContextMenu.tsx) | `PaneHeaderControls close` | `size-7` on `icon`: delete. |
| [plugins/account-pool/AccountListRow.tsx](../../../plugins/account-pool/AccountListRow.tsx) | `AccountListRow actions` | `h-7 w-7` and its own open fill → `icon`; `ghost` styles `data-state=open`. |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | `DocsDirectiveCard, DocumentPanel, DocsFileOpener, NotesSidebarNavigation (4), Tree` | `size-8` → `icon`; `size-7` on `icon`: delete. |
| [plugins/environment-modal-sandbox/app.tsx](../../../plugins/environment-modal-sandbox/app.tsx) | `LaunchOptionsSettings remove` | `size-8` → `icon`. |
| [plugins/secrets/app.tsx](../../../plugins/secrets/app.tsx) | `SecretRequestInteraction reveal` | `size-7` on `icon`: delete. |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | `MachineRow, RowActionButton, DeveloperStorage` | `size-7` on `icon`: delete. |
| [plugins/tasks/editor/tasks-editor.tsx](../../../plugins/tasks/editor/tasks-editor.tsx) | `TasksEditor actions` | `size-7` on `icon`: delete. |
| [plugins/tasks/shell/topbar.tsx](../../../plugins/tasks/shell/topbar.tsx) | `TaskPager (2), RefreshTasksButton, TasksTopbar back` | `size-6 max-md:pointer-coarse:size-9` → `icon-sm`; `size-7 … active:bg-state-active … max-md:pointer-coarse:size-9` → `icon`. |
| [plugins/tasks/views/manage/manage-panel.tsx](../../../plugins/tasks/views/manage/manage-panel.tsx) | `LabelsSection (2), FolderRow (2)` | `size-6` → `icon-sm`. |
| [plugins/monaco-editor/components/FileToolbar.tsx](../../../plugins/monaco-editor/components/FileToolbar.tsx) | `ToolbarButton` | Local 24 px icon button with `title` and an unavailable state → ghost `icon-sm` Button; show the reason as text or a Tooltip. |
| [standalone-plugins/canvas/components/item-share.tsx](../../../standalone-plugins/canvas/components/item-share.tsx) | `ItemSharePopoverBody remove` | `size-7` on `icon`: delete. |
| [standalone-plugins/sentry/src/ui/route-editor.tsx](../../../standalone-plugins/sentry/src/ui/route-editor.tsx) | `RouteEditor close (112)` | A raw `×` text glyph styled by `:where(.sentry-panel) button` (34 px, bordered) → `variant="ghost" size="icon-sm"` with `<Icon name="X" aria-hidden />`; keep `aria-label="Close repository mapping"`. Move it with the other Sentry buttons ([buttons](buttons.md)). |
| [standalone-plugins/self-improvement/app.tsx](../../../standalone-plugins/self-improvement/app.tsx) | `SidebarAction, Review, Overlay (3)` | `size-7` on `icon`: delete. `SidebarAction` (`size-8 pointer-coarse:size-10`) has no step: `icon`, or ask. |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | `PanelHeader refresh, GithubPanel new issue` | `size-8` → `icon`; `size-7` on `icon`: delete. |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | `InspectorHeader (4)` | `size-7` on `icon`: delete. |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | `WorkRow (4), RowMenu` | `size-6` → `icon-sm`. |
| [packages/templates/src/plugin-scaffold.ts](../../../packages/templates/src/plugin-scaffold.ts) | `todo remove button` | The scaffold writes `size="icon" className="size-7 text-muted-foreground hover:text-foreground"` into every new plugin → `className="text-muted-foreground"`. |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | `changes inspector close (1967)` | A raw `×` glyph styled by `.wt-detail header button` (`style.css:559`) → `variant="ghost" size="icon-sm"` with `<Icon name="X" aria-hidden />`, `type="button"`; keep `aria-label`. Delete the CSS rule with it. |
| [plugins/storage-retention/src/worktrees/sidebar.tsx](../../../plugins/storage-retention/src/worktrees/sidebar.tsx) | `popover focus (327)` | `querySelector(".wt-side-close")` → a ref or data attribute on the new close Button. |
| [standalone-plugins/chat-groups/app.css](../../../standalone-plugins/chat-groups/app.css) | `.cg-row-menu (315), .cg-row-menu:hover (333)` | Box rules for the row menu trigger; delete when it is an `icon` Button. Keep the reveal rules (328–330, 367). |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | `.ct-project-new (450), .cg-row-menu in the box list (1011), the hover list (2212, 2213)` | Delete these entries with the buttons. Keep the reveal, rail and coarse-pointer rules (184, 190, 252, 288–322, 462, 1107–1108) that use the classes as hooks. |

<!-- inventory:end -->

## Open questions

- Button has no 32 px icon size (`button.tsx:28`-`:30`), yet 23 resized Buttons and several raw ones use `size-8` (settings rows, Docs, Workspace GitHub, `ModelSpeedControl`). **Until decided:** move them to `size="icon"` (28 px, 36 px on touch), as the size table says.
- 44 px icon buttons at every pointer (`MentionMenu.tsx`, inline-vis `DOCUMENT_ACTION_CLASS` at `plugins/inline-vis/app.tsx:137`) and the composer's 32 / 40 px round buttons have no Button size; [touch-targets](touch-targets.md) treats 44 px at every size as the design in inline-vis. **Until decided:** leave these as they are.
- **Owner:** Workdesk's `.wd-done` turns green on hover and Chat Topics' `.ctf-answer-send` uses the plugin's `--ctf-select` fill; Button's rules forbid either colour through `className`. Is losing both colours wanted? **Until decided:** map them as the plugin CSS table says (`outline` and the default variant); the colours go.
- **Owner:** No quiet destructive icon button: `SharePopover.tsx` and `ThreadCommentsPanel.tsx` dismiss (`text-destructive-text hover:bg-destructive/12`), team-chat's delete (`text-destructive-text hover:bg-surface-destructive`) and `.stm-icon-button--danger`; Button's `destructive` is a filled red. Add a ghost destructive variant? **Until decided:** move the size and keep the tint classes, as the recipe says; never use the filled `destructive` variant.
- Window chrome buttons (28 and 30 px, 8 px radius) and icon buttons over media (black scrim, white icon) have no Button size or variant. **Until decided:** leave them as they are (Leave alone).
- Shared code resizes its own icon Buttons: `ResourceActionButton` turns `icon` into `size-6` (`packages/shared-ui/src/components/ui/resource/row.tsx:212`), and the resource toolbar uses `size-8` (`resource/toolbar.tsx:259`, `:424`). **Until decided:** leave them; they are excluded from this page's rules and change only with the Button owner.
