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
- Canvas `.cnv-tool` is owned here, including the few that show a label beside the icon (`data-labelled`). The workbench mode toggles in `canvas/components/panel.tsx:835` are the exception: they are one pressed-state group, so [Segmented controls](segmented-controls.md) owns and moves them, and this page does not count them.
- A `.stm-tool` that shows text (`.stm-tool--text`), and its caret, is [buttons](buttons.md). `:is(.stm-tool, .stm-cause-link):hover` (`state-machines/src/styles/base.css:179`) is counted here; drop `.stm-cause-link` from it when buttons moves that one.

## Spot it

| Variant | Real snippet | Where |
| --- | --- | --- |
| A. Raw square icon button | `"inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"` | 46 lines in 32 files. App: `GitDiffCardHeader.tsx`, `ModelPickerMatrix.tsx`, `ModelReasoningPicker.tsx`, `ModelSpeedControl.tsx`, `ComposerSuggestionCard.tsx`, `MentionMenu.tsx` (44 px), `ThreadStorageSection.tsx`, `info-list.tsx`, `DecisionView.tsx` (round), `PendingInteractionShell.tsx`, `MessageActionBar.tsx` (`ACTION_BUTTON_CLASS`), `TurnGitPill.tsx` (`COMMIT_LINK_CLASS` on an `<a>`), `ThreadTableOfContents.tsx` (`h-7 w-8`), `markdown-preview.tsx`, `open-in-editor-button.tsx`. Plugins: `docs` `DocumentAction`, `inline-vis` (44 px), `plugin-api-docs` (36 px, 28 px in a wide container), `provider-usage`, `account-usage`, `prompt-library`, `push-notifications`, `tasks`, `team-chat` (the composer's formatting toolbar, six `size-6` buttons), `browser-automation` and `workflows` (an expand button joined to a header button), `workspace-github` |
| B. Raw padded icon button | `className="rounded-md p-1 text-muted-foreground hover:bg-state-hover hover:text-foreground"` around a 14 px icon | 17 lines. `plugins/team-chat/app/ChannelTimeline.tsx` message actions (7), `ChatSidebar.tsx` (5), `apps/app/src/components/notifications/NotificationCenter.tsx` (`ROW_ACTION_CLASS`), `ThreadMetadataContent.tsx` (2), `SharePopover.tsx` and `ThreadCommentsPanel.tsx` (destructive dismiss, `rounded p-0.5 text-destructive-text hover:bg-destructive/12`) |
| C. Icon Button resized with `className` | `<Button variant="ghost" size="icon" className="size-8 text-subtle-foreground" …>` | 77 Buttons in 34 files, plus `FilePreview.tsx`'s header constant, listed by hand below. JSX spans lines, so no rule finds them. Most often `size-7` (repeats `icon`), `size-6`, `size-8`, `h-7 w-7`, `rounded-full` |
| D. A local icon-button component | `function ToolbarButton(…) { return <button className={cn("flex size-6 shrink-0 items-center justify-center rounded-md transition-colors", …)} title={unavailableReason ?? label} …> }` | `plugins/monaco-editor/components/FileToolbar.tsx` `ToolbarButton`; `apps/app/src/components/ui/open-in-editor-button.tsx` `OpenInEditorButton`; `plugins/docs/app.tsx` `DocumentAction`; `standalone-plugins/state-machines/src/ui/inspector/fields.tsx` `IconButton` (28 px, `title`, a `danger` tone) |
| E. Plugin CSS icon button | `<button className="cnv-project-icon-button" aria-label="…">` with `.cnv-project-icon-button { width: 26px; height: 26px; border-radius: 7px; … }` | `standalone-plugins/canvas` (`.cnv-project-icon-button`, `.cnv-hud-button`, `.cnv-project-chat-expand`, `.cnv-project-row-menu`), `branch-tree` (`.bt-icon-button`), `skill-discovery` (`.sd-icon-button`), `chat-topics` (`.ct-retry-button` 24 × 26 px, `.ct-tags-button` 26 px, `.ct-task-toggle` 28 px), `project-actions` (`.pa-icon-only`, `.pa-stop`, `.pa-error-close`), `state-machines` (`.stm-icon-button`, `.stm-tool`, `.stm-floating-close`, `.stm-icon-toggle`), and also `canvas` `.cnv-tool` (28 px toolbar), `workdesk` (`.wd-refresh` 30 px round, `.wd-done` 26 px round), `chat-topics` (`.ctf-answer-send` 26 px fill, `.ct-project-new` 24 px), `chat-groups` and `chat-topics` (`.cg-row-menu`, 28 × 36 px row menu), `chat-groups` `.cg-archive-suggestion`, `storage-retention` worktrees (`.wt-side-close`, a `×` glyph). Some have no class and are styled by an element selector: `.wt-detail header button` (worktrees changes inspector close), `.ct-task-overview-title button` (Task Manager overview close), `:where(.sentry-panel) button` (Sentry `RouteEditor` close) |
| F. The plugin scaffold teaches it | `<Button variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-foreground" …><Icon name="Trash2" className="size-4" /></Button>` | `packages/templates/src/plugin-scaffold.ts` (every new plugin starts with it) |
| G. Glyph button | A square button whose glyph is a character, not an `Icon`: `className="inline-flex h-6 min-w-6 items-center justify-center rounded-md px-1.5 text-xs font-bold …"` around `B` | `plugins/team-chat/app/MessageComposer.tsx` Bold, Italic and Strikethrough (981, 990, 999), the quick-reaction emoji in `ChannelTimeline.tsx` (830, `px-1.5 py-0.5`), `workspace-github/components/workbench.tsx` Keyboard shortcuts (1257, a `Kbd` "?") |
| H. Disclosure toggle | An icon-only chevron with `aria-expanded` that folds a section or a row's children: `className="cg-row-toggle"`, `className="sd-disclosure"`, `className="ct-kids"`, or `GitDiffCardHeader.tsx`'s `inline-flex w-8 … rounded-md` with its hover in a ternary | `GitDiffCardHeader.tsx:162`, `PendingInteractionShell.tsx:166`, `chat-groups/app.tsx:412`, `chat-topics/components/project-items.tsx:256`, `skill-discovery/library-page.tsx:1548`, `:1715` |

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
| Placement (`absolute`, `ml-auto`, `shrink-0`, `-mr-1`, `self-start`, `relative z-10`) | Keep. |
| A class constant shared by several raw buttons (`STAR_BUTTON_CLASS_NAME`, `STORAGE_SEARCH_BUTTON_CLASS`, `INFO_ROW_ACTION_CLASS`, `headerIconButtonClass`, `ACTION_BUTTON_CLASS`, `TRIGGER_CLASS`) | Delete it once its last button moves. The `raw-square` rule counts the constant and `raw-square-tags` counts each button that uses it. |
| A `className` prop that callers pass in (`ModelSpeedControl`, inline-vis `OpenPreviewAction`, `InfoRowAction`, `MessageActionBar`'s `HOVER_REVEAL_CLASS`) | Keep the prop and merge it last: `className={cn("text-muted-foreground", className)}`. Check what each caller passes: placement and reveal classes stay, a size or fill does not. `ModelFavoritesBar` passes `SPEED_SEGMENT_CLASS_NAME` (`ModelFavoritesBar.tsx:305`, `:587`) to draw the speed toggle as a bar segment; keep that look when the toggle moves. |
| A shared header size on a raw button: `COARSE_POINTER_HEADER_ICON_BUTTON_CLASS` or `HEADER_ICON_BUTTON_CLASS` (`BrowserFindBar.tsx:72` `BrowserChromeIconButton`, `SharePopover.tsx:438` visibility chip, Agent Annotations' `buttonClass` at `plugins/agent-annotations/app.tsx:713`, `:738`, `:792`) | `variant="ghost" size="icon"`, and keep the constant (and `CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS` where it is there) in `className`, as `PluginPageFocusButton.tsx:57` and `ThreadSecondaryPanel.tsx` already do: `className={cn(COARSE_POINTER_HEADER_ICON_BUTTON_CLASS, CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS)}`. The box is the same 28 / 36 px; the constant only adds the 20 px phone glyph, which [touch-targets](touch-targets.md) decides. Delete the hand-written hover, focus ring, press feedback, `disabled:*` and Agent Annotations' `bg-state-active` pressed fill (ghost draws `aria-pressed`). The visibility chip keeps its `--timeline-accent` tint like a destructive tint, plus `data-[state=open]:bg-(--timeline-accent)/18` so ghost's open fill does not replace it while its popover is open. |
| `cursor-not-allowed opacity-40` with `onClick={… ? handler : undefined}` (`GitDiffCardHeader.tsx:162`) | `disabled={!hasChanges}` alone. Button dims a disabled button and drops its pointer events. |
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

`NotificationCenter.tsx` `ROW_ACTION_CLASS` (line 54) styles both Dismiss (line 236) and `NotificationCopyButton` (line 94), a [copy-buttons](copy-buttons.md) site that waits for that family's Build first. Move Dismiss now to `<Button type="button" variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label="Dismiss notification" onClick={dismissItem}>`. Keep the constant until copy-buttons replaces the copy button, which deletes it: the `raw-padded` rule keeps listing line 55 until then, while `raw-square-tags` counts the Dismiss button itself (236).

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
| `.ctf-answer-send` (`answer-card.tsx:101`, 26 px, `--ctf-select` fill, `type="submit"`; 34 px on touch) | `icon-sm` with the default variant, `type="submit"`. If [Option cards](option-cards.md#open-questions) moves `AnswerCard` to the question form, the form's Submit replaces this button; until then it moves here | `.ctf-answer-send` and its `:disabled` and coarse-pointer rules in `chat-topics/app.css` |
| `.ct-project-new` (`chat-topics/app.tsx:1398`, 24 px, revealed on row hover) | `icon-sm` | Only the box rules (`app.css:450`, `:2212`), listed under sites. Keep the class as the hook for the reveal rules (`:462`, `:1108`), which [hover-reveal](hover-reveal.md) leaves alone |
| `.cg-row-menu` (`chat-groups/app.tsx:492`, `chat-topics/components/chat-actions.tsx:69`; 28 × 36 px row menu trigger) | `icon` | Only the box rules: `chat-groups/app.css:315`, `:333`; `chat-topics/app.css:1011` (shared with `.ct-retry-button`), `:2213`. Keep the class for the row reveal and rail placement rules. The rule counts the class in TSX only; the CSS is listed under sites |
| `.pa-error-close` (`project-actions/bar-view.tsx:100`, 20 px, a hand-drawn `×` path) | `icon-xs`, with `<Icon name="X" aria-hidden />` instead of the `svg` | `.pa-error-close`, `:hover` |
| `.wt-side-close` (`storage-retention/src/worktrees/sidebar.tsx:514`, a 20 px `×` glyph, no `type`) | `icon-sm`, with `<Icon name="X" aria-hidden />` | `.wt-side-close`. `sidebar.tsx:327` focuses it with `querySelector(".wt-side-close")`: forward a ref or query a data attribute instead |
| `.cnv-project-chat-expand` (`canvas/components/project-chat.tsx:894`, 30 px round, recessed fill, primary on hover, an `ArrowUp`) | `icon` with `variant="soft"`, `className="shrink-0"` | `.cnv-project-chat-expand` and its hover and focus rules (`project.css:1065` to `:1092`). The primary fill on hover goes |
| `.cnv-project-row-menu` (`canvas/components/project.tsx:3056`, 26 px, inside `DropdownMenuTrigger asChild`) | `icon-sm`; ghost draws `data-state="open"` | Only the box rules (`project.css:630` to `:642`). Keep the class as the hook for the row reveal (`:645` to `:653`, which [hover-reveal](hover-reveal.md) fixes) |
| `.cg-row-toggle` (`chat-groups/app.tsx:412`, 20 × 36 px chevron) | `icon-xs`, see [H](#h-disclosure-toggle--button-with-aria-expanded) | `.cg-row-toggle`, `.cg-row-toggle:hover` (`app.css:241` to `:258`) |
| `.cg-archive-suggestion` (`chat-groups/app.tsx:533`, the row's trailing Archive) | `icon-sm`; put the success colour on the `Icon` (`className="text-success-foreground"`). Keep `data-archive-suggestion` and `data-sidebar-thread-trailing-indicator`; the `Spinner` swap is [spinners](spinners.md)' | `.cg-archive-suggestion`, `:hover`, `:disabled` (`app.css:301` to `:313`) |
| `.ct-kids` (`chat-topics/components/project-items.tsx:256`, a plugin item's children chevron) | `icon-xs`, see [H](#h-disclosure-toggle--button-with-aria-expanded) | `.ct-kids` hover and expanded tint (`app.css:913` to `:929`) once `row-rail.tsx`'s `ct-kids ct-meta` count stops using them |
| `.ct-task-toggle` (`chat-topics/components/task-manager.tsx:188`, 28 px, 36 px on touch, `role="switch"`) | `icon`. Keep `role="switch"` and `aria-checked` ([switches](switches.md) excludes it on purpose, and `tests/row-interactions.e2e.mjs:1159` finds it by that role). Ghost draws its on fill from `aria-pressed` only, so the checked fill stays in plugin CSS; [menus-and-popovers](menus-and-popovers.md) wraps it in `PopoverAnchor` | `.ct-task-toggle` box, hover and coarse-pointer rules (`task-manager.css:1`, `:15`, `:277`). Keep `.ct-task-toggle[aria-checked="true"]` and its hover (`:19`, `:23`), which the rule skips |
| `.ct-task-overview-title button` (`chat-topics/components/task-overview.tsx:219`, 28 px X) | `icon` with `<Icon name="X" aria-hidden />`; keep `aria-label="Close task overview"` | `.ct-task-overview-title button` (`task-manager.css:79`) |
| `.sd-disclosure` (`skill-discovery/library-page.tsx:1548`, `:1715`, 21 px wide, 28 px tall) | `icon-xs`, see [H](#h-disclosure-toggle--button-with-aria-expanded). [list-rows](list-rows.md) keeps `.sd-branch-row` as the wrapper | `.sd-disclosure` rules in `app.css` (`:321` to `:343`, `:1166` to `:1173`, `:1212`). Size `.sd-disclosure-spacer` to 20 px so rows without children still line up |
| `.stm-floating-close` (`state-machines/src/ui/panel.tsx:21`, a docked aside's X) | `icon-sm`; `title="Close"` goes ([tooltips](tooltips.md)) | `.stm-floating-close` and its hover and `svg` rules (`inspector.css:37` to `:72`) |
| `.stm-icon-toggle` (`state-machines/src/ui/shell.tsx:185` `DetailsToggle`, 28 px, `aria-pressed` fill) | `icon`; keep `aria-pressed`, ghost draws the pressed fill. [segmented-controls](segmented-controls.md) sends it here: one toggle, not a group | `.stm-icon-toggle` rules (`chrome.css:260` to `:290`) and its entry in the `:focus-visible` list at `:294` |

### G. Glyph button → `Button` with the glyph as its child

```tsx
// Before: plugins/team-chat/app/MessageComposer.tsx:981
<button
  type="button"
  aria-label="Bold"
  onMouseDown={(e) => e.preventDefault()}
  onClick={() => applyInlineWrap("**", "**")}
  className="inline-flex h-6 min-w-6 items-center justify-center rounded-md px-1.5 text-xs font-bold text-muted-foreground transition-colors duration-(--motion-duration-fast) hover:bg-state-hover hover:text-foreground"
>
  B
</button>

// After
<Button
  type="button"
  variant="ghost"
  size="icon-sm"
  className="text-muted-foreground"
  aria-label="Bold"
  onMouseDown={(e) => e.preventDefault()}
  onClick={() => applyInlineWrap("**", "**")}
>
  <span aria-hidden="true" className="text-xs font-bold">B</span>
</Button>
```

The glyph's own style (`font-bold`, `font-serif italic`, `line-through`) moves to a `span` inside. Keep the letter: the icon set (`icon.tsx`, `icon-registry.ts`) has no `Bold`, `Italic` or `Strikethrough` glyph, and `Icon` draws its `Zap` fallback for a name it does not know. A quick-reaction emoji (`ChannelTimeline.tsx:830`) is the emoji as the child of a `size="icon-sm"` ghost Button. Workspace GitHub's Keyboard shortcuts button keeps its `<Kbd>?</Kbd>` as the child of a `size="icon-xs"` ghost Button. Team Chat's emoji picker cells are not glyph buttons (Leave alone).

### H. Disclosure toggle → `Button` with `aria-expanded`

```tsx
// Before: apps/app/src/components/git-diff/GitDiffCardHeader.tsx:162
<button
  type="button"
  className={cn(
    "inline-flex w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
    CONTROL_HOVER_TRANSITION,
    hasChanges ? "hover:text-foreground" : "cursor-not-allowed opacity-40",
  )}
  onClick={hasChanges ? onToggleCollapsed : undefined}
  disabled={!hasChanges}
  aria-label={…}
  aria-expanded={hasChanges ? !isCollapsed : undefined}
>
  <Icon name="ChevronRight" className={cn("size-3.5 shrink-0", DISCLOSURE_CHEVRON_TRANSITION, hasChanges && !isCollapsed && "rotate-90")} />
</button>

// After
<Button
  type="button"
  variant="ghost"
  size="icon"
  className="shrink-0 text-muted-foreground"
  onClick={onToggleCollapsed}
  disabled={!hasChanges}
  aria-label={…}
  aria-expanded={hasChanges ? !isCollapsed : undefined}
>
  <Icon
    name="ChevronRight"
    aria-hidden="true"
    className={cn(DISCLOSURE_CHEVRON_TRANSITION, hasChanges && !isCollapsed && "rotate-90")}
  />
</Button>
```

The chevron keeps its turn (`rotate-90` with `DISCLOSURE_CHEVRON_TRANSITION`, or `rotate-180` in `PendingInteractionShell.tsx`); [section headers](section-headers.md) leaves the turn alone. Only its size class goes. Plugin disclosures (`.cg-row-toggle`, `.ct-kids`, `.sd-disclosure`) take `size="icon-xs"`: they sit in 28 to 36 px rows beside a title. A plugin that turned the icon with CSS (`.sd-disclosure[aria-expanded="true"] [data-icon-root]`) moves the turn to the `Icon`'s `className`. A row that is itself the disclosure (the whole header row is the button) is [section headers](section-headers.md) or [list rows](list-rows.md), not this family.

### The scaffold

`packages/templates/src/plugin-scaffold.ts` writes the remove button every new plugin starts with. Change it to `<Button variant="ghost" size="icon" className="text-muted-foreground" aria-label={…} onClick={onRemove}><Icon name="Trash2" aria-hidden="true" /></Button>`. The snippet is a template string in that file, not generated.

### When Button lacks a size or variant

Do not keep the hand-made box. Add the size or variant to `packages/shared-ui/src/components/ui/button.tsx`, its catalog page `apps/app/src/components/ui/button.stories.tsx`, `apps/app/src/components/ui/menu-metrics.test.ts` (it checks every size) and [Button](../components/button.md) in one commit, then migrate. The open sizes are 32 px and 44 px, and the open variants are a quiet destructive icon button and an icon button over media.

## Leave alone

| Site | Why |
| --- | --- |
| Title-bar and sidebar-header buttons: `TOP_ROW_ICON_BUTTON_CLASS` (`SidebarHistoryNavigationControls.tsx`, used by `WindowTopRowControls.tsx`), `SIDEBAR_LIST_HEADER_ICON_BUTTON_CLASS` and the New chat Button in `SidebarListHeader.tsx` (`size-[30px] rounded-[8px] pointer-coarse:size-9`) | Window chrome: 28 or 30 px with the 8 px title-bar radius ([size and shape](../foundations/size-and-shape.md)) and `CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS`. Button has no chrome size. The padded rule skips `rounded-[8px]`; see Open questions. |
| Buttons sized with a shared constant: `COARSE_POINTER_HEADER_ICON_BUTTON_CLASS`, `COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS`, `COARSE_POINTER_CHILD_ICON_BUTTON_CLASS`, `HEADER_PANE_ACTION_ICON_BUTTON_CLASS`, and `HEADER_ICON_BUTTON_CLASS` (`AppPageHeader.tsx:38`, the same header size), on a `Button` | Documented header and toolbar sizes in [Touch](../foundations/touch.md); [touch-targets](touch-targets.md) decides them. A raw `<button>` with one of these constants is not left: it moves to a ghost `size="icon"` Button that keeps the constant (see Map the rest, counted by the `raw-header-size` rule). Agent Annotations' corner count there is [count-badges](count-badges.md)', its `disabled:opacity-40` [disabled-opacity](disabled-opacity.md)'s and its `title`s [tooltips](tooltips.md)'. |
| Drag handles: `SidebarFooterSettings.tsx`, `sortable-settings-rows.tsx`, `plugins/account-pool/app.tsx` `AccountRow` reorder, `QueuedMessagesList.tsx` handle (1367), `NewTabActions.tsx` reorder handle (311, `NEW_TAB_ACTION_DRAG_HANDLE_CLASS`) | `touch-none`, grab cursors and dnd-kit listeners (`ref={setActivatorNodeRef}`, `{...listeners}`); a handle is dragged, not pressed. The square rule skips `touch-none`; the `drag-handles` rule below counts the raw ones. |
| `apps/app/src/components/native-shell/NativeShellChatsPage.tsx:40` New chat | A 44 px round button in the iPhone shell's glass navigation bar, on `NATIVE_SHELL_NAV_BUTTON_CLASS`, shared with the Settings `RouteAnchor` in `NativeShellPage.tsx:60`. The shell uses native iOS metrics on purpose (`NativeShellPage.tsx:7`), and Button's icon sizes stop at 28 and 36 px, as with the window chrome above. |
| `apps/app/src/components/thread/toc/ThreadTableOfContents.tsx:1339` rail markers | A marker in the collapsed table-of-contents rail (`nav` "Chat position"): a 32 px hit area whose content is a drawn 10 × 14 px bar, solid at `aria-current="location"`, pulsing while a jump is pending. It holds no icon, and a ghost hover fill would paint over the rail. |
| `standalone-plugins/canvas/components/node.tsx:376` `.cnv-resize-handle` | A resize grip, not a pressable action: pointer capture drives the module width, ArrowLeft and ArrowRight resize by 40 px (`aria-keyshortcuts`), and it sits on the module's corner with a CSS grip. Button would add press feedback and a hover fill to a drag handle. |
| [`packages/shared-ui/src/components/ui/image-lightbox.tsx`](../../../packages/shared-ui/src/components/ui/image-lightbox.tsx) previous, next, close | 44 px round controls on a photo, `bg-black/45 text-white`. Button has no on-media variant ([scrims](scrims.md)). |
| `apps/app/src/components/ui/copy-button.tsx`, `ThreadDetailHeader.tsx` copy, `glance/components/dev-servers.tsx` copy, the State Machines `IconButton icon="Copy"` in `run/ActiveWork.tsx:336` | [copy-buttons](copy-buttons.md). Excluded. `ChannelTimeline.tsx`'s copy-link button (Variant B) has the same class as its neighbours, so the padded rule counts it here too; move it with copy-buttons. |
| `PaneTabStrip.tsx` close, `tab-pill.tsx` | [closeable-tabs](closeable-tabs.md). Excluded. |
| `GitDiffToolbar.tsx` clear | [search-fields](search-fields.md). Excluded. |
| `AttachmentPreview.tsx`, `plugins/tasks/views/detail/attachments.tsx` | [attachments](attachments.md). Excluded. |
| Dismiss inside team-chat's tinted error boxes (`app.tsx`, `ChatSidebar.tsx`, `ThreadPane.tsx`: `rounded-md p-0.5 hover:bg-state-hover`) | [notices](notices.md) moves the box and gives it a `Button size="icon-xs"` dismiss. The padded rule skips that exact class. |
| Team-chat emoji cells (`ChannelTimeline.tsx:956`, `:971`, `MessageComposer.tsx:1271`: `rounded-md p-1 text-sm`) | A palette of emoji sized by its eight grid columns (22 to 25 px a cell), not icon buttons: Button's fixed icon sizes, 32 or 36 px on touch, would break the grid. The padded rule skips them; the `emoji-cells` rule below counts them as left alone. The picker panels around them (`ChannelTimeline.tsx:949`, `MessageComposer.tsx:1265`) are [menus and popovers](menus-and-popovers.md). |
| `packages/shared-ui/src/components/ui/resource/row.tsx` (`ResourceActionButton`, `size-6`), `resource/toolbar.tsx` (`size-8`) | Shared code; excluded from the rules. See Open questions. |
| `plugins/plugin-api-docs/src/wireframes.tsx`, `plugins/theme-preview/` | Drawings of the product and the theme preview. Excluded. |

### Icon buttons inside a plugin toast

[Toasts](toasts.md) is in the same wave and deletes a toast box together with
its buttons. Skill Discovery's `.sd-toast` close (`library-page.tsx:2315`,
`.sd-icon-button`, "Dismiss notice") goes with the toast: migrate the toast
first, or in the same change, and the line leaves this inventory without a
move.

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
      "id": "raw-square-tags",
      "tag": "button|a",
      "pattern": "className=\\{(?:cn\\( ?)?(?:ROW_ACTION_CLASS|STAR_BUTTON_CLASS_NAME|TOOLBAR_BUTTON_CLASS_NAME|STORAGE_SEARCH_BUTTON_CLASS|INFO_ROW_ACTION_CLASS|headerIconButtonClass|ACTION_BUTTON_CLASS|COMMIT_LINK_CLASS|EXPAND_BUTTON_CLASS|FRAME_OPEN_ACTION_CLASS|TRIGGER_CLASS|WORKFLOW_OPEN_BUTTON_CLASS|splitChipEndClass)\\b|data-speed-tier=|aria-label=\\{`Open \\$\\{file\\} in sidebar`\\}|cn\\( iconClassName, \"cursor-pointer hover:bg-state-hover\"|\"(?:inline-flex w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground|flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md\"|pointer-events-auto relative z-10 inline-flex shrink-0 items-center justify-center)",
      "exclude": [
        "packages/shared-ui/src/components/ui/",
        "packages/plugin-registry",
        "plugins/account-usage/components/speed-allowance.tsx"
      ],
      "note": "A raw icon-only button or link whose box `raw-square` cannot see on one line: it uses a class constant counted where it is defined (`STAR_BUTTON_CLASS_NAME`, `INFO_ROW_ACTION_CLASS`, `TRIGGER_CLASS`, `COMMIT_LINK_CLASS`, …), a `className` prop that carries one (`ModelSpeedControl`, inline-vis `OpenPreviewAction`), or a class split over several strings (`GitDiffCardHeader`, monaco `FileTreePanel`, `ComposerSuggestion`'s `SuggestionAction`, `UpdatesSettingsSection`'s `FailureIndicator`). The element is the site. Replace with `Button variant=\"ghost\"` at an icon size; `SuggestionAction` takes `size=\"xs\"` when it shows a word. `speed-allowance.tsx`'s `ROW_ACTION_CLASS` is a text Retry button, excluded."
    },
    {
      "id": "glyph-buttons",
      "tag": "button",
      "pattern": "\"(?:inline-flex h-6 min-w-6 items-center justify-center rounded-md px-1\\.5|grid h-5 place-items-center rounded px-1 hover:bg-state-hover)|aria-label=\\{`React \\$\\{emoji\\}`\\}",
      "note": "A square button whose glyph is a character (Team Chat's Bold, Italic and Strikethrough, a quick-reaction emoji, Workspace GitHub's `Kbd` \"?\"). `Button variant=\"ghost\" size=\"icon-sm\"` (or `icon-xs` for the `Kbd`) with the glyph as its child, see G."
    },
    {
      "id": "plugin-icon-class",
      "pattern": "\\b(?:bt-icon-button|cnv-project-icon-button|sd-icon-button|stm-icon-button|stm-tool|ct-retry-button|ct-tags-button|pa-icon-only|pa-stop|cnv-hud-button|cnv-tool|wd-refresh|wd-done|ctf-answer-send|ct-project-new|cg-row-menu|pa-error-close|wt-side-close|cnv-project-chat-expand|cnv-project-row-menu|cg-row-toggle|cg-archive-suggestion|ct-kids|ct-task-toggle|sd-disclosure|stm-floating-close|stm-icon-toggle)(?![\\w-])",
      "unless": "stm-tool--text|min-w-\\[|isContainerContextMenuTarget|querySelector|ct-kids ct-meta",
      "paths": ["plugins", "standalone-plugins"],
      "exclude": ["standalone-plugins/canvas/components/panel.tsx"],
      "fileTypes": ["tsx"],
      "note": "A raw button drawn as an icon button by plugin CSS. Replace with `Button variant=\"ghost\"` at the matching icon size. The board toolbar in `canvas/components/panel.tsx` is listed by hand, because its workbench toggles belong to [Segmented controls](segmented-controls.md)."
    },
    {
      "id": "plugin-icon-css",
      "pattern": "(?:^|[\\s,>(])\\.(?:bt-icon-button|cnv-project-icon-button|sd-icon-button|stm-icon-button|stm-tool|ct-retry-button|ct-tags-button|pa-icon-only|pa-stop|cnv-hud-button|cnv-tool|wd-refresh|wd-done|ctf-answer-send|pa-error-close|wt-side-close|cnv-project-chat-expand|cg-row-toggle|cg-archive-suggestion|ct-task-toggle|sd-disclosure|stm-floating-close|stm-icon-toggle)(?![\\w-])[^{]*[{,]\\s*$",
      "unless": ":focus-visible|\\.(?:stm-icon-toggle|stm-floating-close) svg\\b|\\.ct-task-toggle\\[aria-checked",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["css"],
      "note": "The plugin CSS behind those classes. Delete with the last user. `:focus-visible` lines are focus-rings; `.cg-row-menu`, `.ct-project-new`, `.cnv-project-row-menu` and `.ct-kids` keep their reveal or row rules, so their box rules are listed under sites or in the plugin CSS table. The `svg` rules of `.stm-icon-toggle` and `.stm-floating-close` (`chrome.css:287`, `inspector.css:69`) are counted once, by [Icons](icons.md)' `css-svg-rule`; delete them with the button all the same. `.ct-task-toggle[aria-checked=\"true\"]` stays: it draws the switch's on fill, which ghost does not."
    },
    {
      "id": "raw-header-size",
      "tag": "button",
      "pattern": "\\b(?:COARSE_POINTER_(?:HEADER|COMPACT|CHILD)(?:_REDUCED_GLYPH)?_ICON_BUTTON_CLASS|HEADER_PANE_ACTION_ICON_BUTTON_CLASS|HEADER_ICON_BUTTON_CLASS)\\b|className=\\{(?:cn\\( ?)?buttonClass\\b",
      "note": "A raw button sized by a shared header constant (`COARSE_POINTER_HEADER_ICON_BUTTON_CLASS`, or `HEADER_ICON_BUTTON_CLASS`, which is the same class; Agent Annotations' `buttonClass` wraps it) that draws its own hover, focus ring, press feedback and pressed fill. Replace with `Button variant=\"ghost\" size=\"icon\"` (the same 28 / 36 px box) and keep the constant in `className`, as the header Buttons already do; [touch-targets](touch-targets.md) decides the constant."
    },
    {
      "id": "drag-handles",
      "tag": "button",
      "leave": true,
      "pattern": "ref=\\{setActivatorNodeRef\\}",
      "note": "Left alone: a dnd-kit drag handle (`ref={setActivatorNodeRef}`, `{...listeners}`, `touch-none`, grab cursors). It is dragged, not pressed, so Button's press feedback and hover fill do not fit."
    },
    {
      "id": "emoji-cells",
      "tag": "button",
      "leave": true,
      "pattern": "className=\"(?:flex items-center justify-center )?rounded-md p-1 (?:text-sm )?hover:bg-state-hover\"",
      "paths": ["plugins/team-chat"],
      "note": "Left alone: a cell in Team Chat's emoji picker grid (an emoji or a custom-emoji image), a palette option sized by its column: eight columns in a 224 or 240 px panel (`w-56`, `w-60`) leave 22 to 25 px a cell. Button's icon sizes are fixed and grow to 32 or 36 px on touch, which would break the grid."
    }
  ],
  "sites": [
    {"file": "apps/app/src/components/promptbox/ComposerEditorSlot.tsx", "symbol": "Expand or collapse the editor", "lines": [249], "note": "Preserve the expanded state and the large touch target when using the shared icon button."},
    {"file": "plugins/inline-vis/app.tsx", "symbol": "Open document in sidebar", "lines": [817], "note": "Keep the document name in the accessible label and match the other document actions."},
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
    { "file": "plugins/monaco-editor/components/FileToolbar.tsx", "symbol": "ToolbarButton", "lines": [220], "note": "Local 24 px icon button with `title` and an unavailable state → ghost `icon-sm` Button; show the reason as text or a Tooltip." },
    { "file": "standalone-plugins/canvas/components/panel.tsx", "symbol": "board toolbar: New conversation, Undo, Redo, Jump to latest, Exit full screen, Full screen", "lines": [854, 865, 879, 913, 924, 935], "note": "`.cnv-tool` → `Button variant=\"ghost\" size=\"icon\"`, as in the `.cnv-tool` row above. The workbench toggles between Redo and Jump to latest (line 903) are not here: [Segmented controls](segmented-controls.md) moves that group." },
    { "file": "standalone-plugins/canvas/components/item-share.tsx", "symbol": "ItemSharePopoverBody remove", "note": "`size-7` on `icon`: delete." },
    { "file": "standalone-plugins/sentry/src/ui/route-editor.tsx", "symbol": "RouteEditor close", "lines": [112], "note": "A raw `×` text glyph styled by `:where(.sentry-panel) button` (34 px, bordered) → `variant=\"ghost\" size=\"icon-sm\"` with `<Icon name=\"X\" aria-hidden />`; keep `aria-label=\"Close repository mapping\"`. Move it with the other Sentry buttons ([buttons](buttons.md))." },
    { "file": "standalone-plugins/self-improvement/app.tsx", "symbol": "SidebarAction, Review, Overlay (3)", "note": "`size-7` on `icon`: delete. `SidebarAction` (`size-8 pointer-coarse:size-10`) has no step: `icon`, or ask." },
    { "file": "standalone-plugins/workspace-github/app.tsx", "symbol": "PanelHeader refresh, GithubPanel new issue", "note": "`size-8` → `icon`; `size-7` on `icon`: delete." },
    { "file": "standalone-plugins/workspace-github/components/inspector.tsx", "symbol": "InspectorHeader (4)", "note": "`size-7` on `icon`: delete." },
    { "file": "standalone-plugins/workspace-github/components/workbench.tsx", "symbol": "WorkRow (4), RowMenu", "note": "`size-6` → `icon-sm`." },
    { "file": "packages/templates/src/plugin-scaffold.ts", "symbol": "todo remove button", "note": "The scaffold writes `size=\"icon\" className=\"size-7 text-muted-foreground hover:text-foreground\"` into every new plugin → `className=\"text-muted-foreground\"`." },
    { "file": "plugins/storage-retention/src/worktrees/app.tsx", "symbol": "changes inspector close", "lines": [1967], "note": "A raw `×` glyph styled by `.wt-detail header button` (`style.css:559`) → `variant=\"ghost\" size=\"icon-sm\"` with `<Icon name=\"X\" aria-hidden />`, `type=\"button\"`; keep `aria-label`. Delete the CSS rule with it." },
    { "file": "plugins/storage-retention/src/worktrees/sidebar.tsx", "symbol": "popover focus (327)", "note": "`querySelector(\".wt-side-close\")` → a ref or data attribute on the new close Button." },
    { "file": "standalone-plugins/chat-groups/app.css", "symbol": ".cg-row-menu (315), .cg-row-menu:hover (333)", "note": "Box rules for the row menu trigger; delete when it is an `icon` Button. Keep the reveal rules (328–330, 367)." },
    { "file": "standalone-plugins/chat-topics/app.css", "symbol": ".ct-project-new (450), .cg-row-menu in the box list (1011), the hover list (2212, 2213)", "note": "Delete these entries with the buttons. Keep the reveal, rail and coarse-pointer rules (184, 190, 252, 288–322, 462, 1107–1108) that use the classes as hooks." },
    { "file": "standalone-plugins/chat-topics/components/task-overview.tsx", "symbol": "Task Manager overview close", "lines": [220], "note": "A raw X button with no class, sized 28 px by `.ct-task-overview-title button` (`task-manager.css:79`) → `variant=\"ghost\" size=\"icon\"` with `<Icon name=\"X\" aria-hidden />`; keep `aria-label=\"Close task overview\"`. Delete the CSS rule with it." },
    { "file": "apps/app/src/components/native-shell/NativeShellChatsPage.tsx", "symbol": "New chat nav-bar button", "lines": [40], "leave": true, "note": "Left alone: a 44 px round button in the iPhone shell's glass navigation bar on `NATIVE_SHELL_NAV_BUTTON_CLASS`, shared with the Settings `RouteAnchor` (`NativeShellPage.tsx:60`). The shell keeps native iOS metrics on purpose (`NativeShellPage.tsx:7`) and Button has no 44 px size, as with the window chrome buttons." },
    { "file": "apps/app/src/components/thread/toc/ThreadTableOfContents.tsx", "symbol": "collapsed rail marker", "lines": [1365], "leave": true, "note": "Left alone: a position marker in the collapsed table-of-contents rail. Its content is a drawn bar that turns solid at `aria-current=\"location\"` and pulses while a jump is pending; it holds no icon, and a ghost hover fill would paint over the rail." },
    { "file": "standalone-plugins/chat-topics/components/answer-card.tsx", "symbol": "AnswerHead skip button", "lines": [39], "note": "`.ctf-answer-skip` icon-only Skip X button (`X` icon) → `Button variant=\"ghost\" size=\"icon-sm\"`." },
    { "file": "standalone-plugins/canvas/components/node.tsx", "symbol": "cnv-resize-handle", "lines": [411], "leave": true, "note": "Left alone: a resize grip on the module's corner. Pointer capture drives the width and ArrowLeft and ArrowRight resize by 40 px; Button would add press feedback and a hover fill to a drag handle." },
    {"file": "apps/app/src/components/sidebar/AppNavRail.tsx", "symbol": "Unpin app", "lines": [350], "note": "Use the shared icon buttons pattern."},
    {"file": "plugins/push-notifications/chat-notices.tsx", "symbol": "Dismiss countdown", "lines": [438], "note": "Use the shared icon buttons pattern."},
    {"file": "standalone-plugins/chat-topics/components/decision-inbox.tsx", "symbol": "Change decision", "lines": [684, 692], "note": "Use the shared icon buttons pattern."},
    {"file": "standalone-plugins/glance/components/dev-servers.tsx", "symbol": "Restart server", "lines": [350], "note": "Use the shared icon buttons pattern."}
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**251 matching lines in 86 files** (app 41 · plugins 54 · standalone plugins 156), plus 51 listed by hand.

### `raw-square` — 47 lines in 33 files

A raw button (or a class constant for one) with a square size, centring and a hover colour. Replace with `Button variant="ghost" size="icon-xs" | "icon-sm" | "icon"`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/git-diff/GitDiffCardHeader.tsx](../../../apps/app/src/components/git-diff/GitDiffCardHeader.tsx) | 89 |
| [apps/app/src/components/pickers/ModelPickerMatrix.tsx](../../../apps/app/src/components/pickers/ModelPickerMatrix.tsx) | 181, 1084 |
| [apps/app/src/components/pickers/ModelReasoningPicker.tsx](../../../apps/app/src/components/pickers/ModelReasoningPicker.tsx) | 2029 |
| [apps/app/src/components/pickers/ModelSpeedControl.tsx](../../../apps/app/src/components/pickers/ModelSpeedControl.tsx) | 20 |
| [apps/app/src/components/promptbox/editor/PromptImageAnchorPill.tsx](../../../apps/app/src/components/promptbox/editor/PromptImageAnchorPill.tsx) | 292 |
| [apps/app/src/components/promptbox/mentions/MentionMenu.tsx](../../../apps/app/src/components/promptbox/mentions/MentionMenu.tsx) | 424 |
| [apps/app/src/components/secondary-panel/info/info-list.tsx](../../../apps/app/src/components/secondary-panel/info/info-list.tsx) | 388 |
| [apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx](../../../apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx) | 74 |
| [apps/app/src/components/settings/MachinesSettingsSection.tsx](../../../apps/app/src/components/settings/MachinesSettingsSection.tsx) | 294 |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | 493, 508 |
| [apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx](../../../apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx) | 161 |
| [apps/app/src/components/thread/timeline/MessageActionBar.tsx](../../../apps/app/src/components/thread/timeline/MessageActionBar.tsx) | 127 |
| [apps/app/src/components/thread/timeline/TurnGitPill.tsx](../../../apps/app/src/components/thread/timeline/TurnGitPill.tsx) | 66 |
| [apps/app/src/components/thread/toc/ThreadTableOfContents.tsx](../../../apps/app/src/components/thread/toc/ThreadTableOfContents.tsx) | 1411 |
| [apps/app/src/components/ui/markdown-preview.tsx](../../../apps/app/src/components/ui/markdown-preview.tsx) | 985 |
| [apps/app/src/components/ui/open-in-editor-button.tsx](../../../apps/app/src/components/ui/open-in-editor-button.tsx) | 28 |
| [plugins/account-usage/components/usage-footer.tsx](../../../plugins/account-usage/components/usage-footer.tsx) | 1415 |
| [plugins/browser-automation/app.tsx](../../../plugins/browser-automation/app.tsx) | 52 |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 1076 |
| [plugins/inline-vis/app.tsx](../../../plugins/inline-vis/app.tsx) | 140, 347 |
| [plugins/plugin-api-docs/src/product-map.tsx](../../../plugins/plugin-api-docs/src/product-map.tsx) | 749 |
| [plugins/plugin-api-docs/src/surface-card.tsx](../../../plugins/plugin-api-docs/src/surface-card.tsx) | 184, 197 |
| [plugins/plugin-api-docs/src/used-by.tsx](../../../plugins/plugin-api-docs/src/used-by.tsx) | 55, 174, 191 |
| [plugins/prompt-library/app.tsx](../../../plugins/prompt-library/app.tsx) | 815 |
| [plugins/provider-usage/app.tsx](../../../plugins/provider-usage/app.tsx) | 935, 953 |
| [plugins/push-notifications/chat-notices.tsx](../../../plugins/push-notifications/chat-notices.tsx) | 129 |
| [plugins/tasks/views/list/property-menus.tsx](../../../plugins/tasks/views/list/property-menus.tsx) | 140 |
| [plugins/tasks/views/manage/new-task-dialog.tsx](../../../plugins/tasks/views/manage/new-task-dialog.tsx) | 748 |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | 509, 684 |
| [plugins/team-chat/app/MessageComposer.tsx](../../../plugins/team-chat/app/MessageComposer.tsx) | 1085, 1094, 1103, 1112, 1125, 1134 |
| [plugins/workflows/src/app.tsx](../../../plugins/workflows/src/app.tsx) | 103 |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | 597 |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | 230, 494 |

### `raw-padded` — 18 lines in 7 files

A raw button sized by padding around its icon (`rounded-md p-1`, `p-0.5`). Replace with `Button size="icon-sm"` (22 px and up) or `"icon-xs"`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/notifications/NotificationCenter.tsx](../../../apps/app/src/components/notifications/NotificationCenter.tsx) | 45 |
| [apps/app/src/components/secondary-panel/ThreadMetadataContent.tsx](../../../apps/app/src/components/secondary-panel/ThreadMetadataContent.tsx) | 186, 312 |
| [apps/app/src/components/sharing/SharePopover.tsx](../../../apps/app/src/components/sharing/SharePopover.tsx) | 515 |
| [apps/app/src/components/sharing/ThreadCommentsPanel.tsx](../../../apps/app/src/components/sharing/ThreadCommentsPanel.tsx) | 252 |
| [plugins/account-usage/components/usage-footer.tsx](../../../plugins/account-usage/components/usage-footer.tsx) | 1084 |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 813, 851, 870, 893, 909, 927, 941 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 1033, 1127, 1145, 1245, 1609 |

### `raw-square-tags` — 22 elements in 17 files

A raw icon-only button or link whose box `raw-square` cannot see on one line: it uses a class constant counted where it is defined (`STAR_BUTTON_CLASS_NAME`, `INFO_ROW_ACTION_CLASS`, `TRIGGER_CLASS`, `COMMIT_LINK_CLASS`, …), a `className` prop that carries one (`ModelSpeedControl`, inline-vis `OpenPreviewAction`), or a class split over several strings (`GitDiffCardHeader`, monaco `FileTreePanel`, `ComposerSuggestion`'s `SuggestionAction`, `UpdatesSettingsSection`'s `FailureIndicator`). The element is the site. Replace with `Button variant="ghost"` at an icon size; `SuggestionAction` takes `size="xs"` when it shows a word. `speed-allowance.tsx`'s `ROW_ACTION_CLASS` is a text Retry button, excluded.

| File | Lines |
| --- | --- |
| [apps/app/src/components/git-diff/GitDiffCardHeader.tsx](../../../apps/app/src/components/git-diff/GitDiffCardHeader.tsx) | 162 |
| [apps/app/src/components/notifications/NotificationCenter.tsx](../../../apps/app/src/components/notifications/NotificationCenter.tsx) | 220 |
| [apps/app/src/components/pickers/ModelPickerMatrix.tsx](../../../apps/app/src/components/pickers/ModelPickerMatrix.tsx) | 1353 |
| [apps/app/src/components/pickers/ModelReasoningPicker.tsx](../../../apps/app/src/components/pickers/ModelReasoningPicker.tsx) | 1832 |
| [apps/app/src/components/pickers/ModelSpeedControl.tsx](../../../apps/app/src/components/pickers/ModelSpeedControl.tsx) | 136 |
| [apps/app/src/components/promptbox/ComposerSuggestion.tsx](../../../apps/app/src/components/promptbox/ComposerSuggestion.tsx) | 244 |
| [apps/app/src/components/secondary-panel/info/info-list.tsx](../../../apps/app/src/components/secondary-panel/info/info-list.tsx) | 402, 444 |
| [apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx](../../../apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx) | 273, 283 |
| [apps/app/src/components/settings/UpdatesSettingsSection.tsx](../../../apps/app/src/components/settings/UpdatesSettingsSection.tsx) | 328 |
| [apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx](../../../apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx) | 168, 415 |
| [apps/app/src/components/thread/timeline/MessageActionBar.tsx](../../../apps/app/src/components/thread/timeline/MessageActionBar.tsx) | 185, 571 |
| [apps/app/src/components/thread/timeline/TurnGitPill.tsx](../../../apps/app/src/components/thread/timeline/TurnGitPill.tsx) | 196 |
| [plugins/browser-automation/app.tsx](../../../plugins/browser-automation/app.tsx) | 377 |
| [plugins/inline-vis/app.tsx](../../../plugins/inline-vis/app.tsx) | 898 |
| [plugins/monaco-editor/components/FileTreePanel.tsx](../../../plugins/monaco-editor/components/FileTreePanel.tsx) | 179 |
| [plugins/tasks/views/list/property-menus.tsx](../../../plugins/tasks/views/list/property-menus.tsx) | 162, 224 |
| [plugins/workflows/src/app.tsx](../../../plugins/workflows/src/app.tsx) | 846 |

### `glyph-buttons` — 5 elements in 3 files

A square button whose glyph is a character (Team Chat's Bold, Italic and Strikethrough, a quick-reaction emoji, Workspace GitHub's `Kbd` "?"). `Button variant="ghost" size="icon-sm"` (or `icon-xs` for the `Kbd`) with the glyph as its child, see G.

| File | Lines |
| --- | --- |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 830 |
| [plugins/team-chat/app/MessageComposer.tsx](../../../plugins/team-chat/app/MessageComposer.tsx) | 1049, 1058, 1067 |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | 1381 |

### `plugin-icon-class` — 63 lines in 27 files

A raw button drawn as an icon button by plugin CSS. Replace with `Button variant="ghost"` at the matching icon size. The board toolbar in `canvas/components/panel.tsx` is listed by hand, because its workbench toggles belong to [Segmented controls](segmented-controls.md).

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/sidebar.tsx](../../../plugins/storage-retention/src/worktrees/sidebar.tsx) | 564 |
| [standalone-plugins/branch-tree/app.tsx](../../../standalone-plugins/branch-tree/app.tsx) | 140, 397 |
| [standalone-plugins/canvas/components/project-adopt.tsx](../../../standalone-plugins/canvas/components/project-adopt.tsx) | 56 |
| [standalone-plugins/canvas/components/project-chat.tsx](../../../standalone-plugins/canvas/components/project-chat.tsx) | 650, 659, 818, 896 |
| [standalone-plugins/canvas/components/project-header.tsx](../../../standalone-plugins/canvas/components/project-header.tsx) | 212, 253, 267, 284 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 2453, 2484, 2500, 2531, 2782, 3005, 3076, 3496 |
| [standalone-plugins/canvas/components/share.tsx](../../../standalone-plugins/canvas/components/share.tsx) | 59 |
| [standalone-plugins/canvas/components/world.tsx](../../../standalone-plugins/canvas/components/world.tsx) | 1679, 1698 |
| [standalone-plugins/chat-groups/app.tsx](../../../standalone-plugins/chat-groups/app.tsx) | 415, 493, 535 |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | 643, 1655 |
| [standalone-plugins/chat-topics/components/answer-card.tsx](../../../standalone-plugins/chat-topics/components/answer-card.tsx) | 183 |
| [standalone-plugins/chat-topics/components/chat-actions.tsx](../../../standalone-plugins/chat-topics/components/chat-actions.tsx) | 70 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 591 |
| [standalone-plugins/chat-topics/components/inbox-settings.tsx](../../../standalone-plugins/chat-topics/components/inbox-settings.tsx) | 28, 37 |
| [standalone-plugins/chat-topics/components/project-items.tsx](../../../standalone-plugins/chat-topics/components/project-items.tsx) | 279 |
| [standalone-plugins/chat-topics/components/tag-settings.tsx](../../../standalone-plugins/chat-topics/components/tag-settings.tsx) | 185, 194, 203 |
| [standalone-plugins/chat-topics/components/task-manager.tsx](../../../standalone-plugins/chat-topics/components/task-manager.tsx) | 197 |
| [standalone-plugins/project-actions/bar-view.tsx](../../../standalone-plugins/project-actions/bar-view.tsx) | 233, 319, 458 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 1553, 1654, 1720, 1795, 1976, 2318 |
| [standalone-plugins/skill-discovery/pack-explorer.tsx](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | 942 |
| [standalone-plugins/state-machines/src/ui/graph/Canvas.tsx](../../../standalone-plugins/state-machines/src/ui/graph/Canvas.tsx) | 1638, 1647, 1659, 1668, 1680, 1709, 1720, 1921 |
| [standalone-plugins/state-machines/src/ui/inspector/fields.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/fields.tsx) | 376 |
| [standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx](../../../standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx) | 445 |
| [standalone-plugins/state-machines/src/ui/outline/Outline.tsx](../../../standalone-plugins/state-machines/src/ui/outline/Outline.tsx) | 248 |
| [standalone-plugins/state-machines/src/ui/panel.tsx](../../../standalone-plugins/state-machines/src/ui/panel.tsx) | 23 |
| [standalone-plugins/state-machines/src/ui/shell.tsx](../../../standalone-plugins/state-machines/src/ui/shell.tsx) | 187 |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | 914, 1120 |

### `plugin-icon-css` — 91 lines in 15 files

The plugin CSS behind those classes. Delete with the last user. `:focus-visible` lines are focus-rings; `.cg-row-menu`, `.ct-project-new`, `.cnv-project-row-menu` and `.ct-kids` keep their reveal or row rules, so their box rules are listed under sites or in the plugin CSS table. The `svg` rules of `.stm-icon-toggle` and `.stm-floating-close` (`chrome.css:287`, `inspector.css:69`) are counted once, by [Icons](icons.md)' `css-svg-rule`; delete them with the button all the same. `.ct-task-toggle[aria-checked="true"]` stays: it draws the switch's on fill, which ghost does not.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 786 |
| [standalone-plugins/branch-tree/app.css](../../../standalone-plugins/branch-tree/app.css) | 20, 25, 154 |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 86, 105, 111, 115, 123, 124, 135, 695, 712, 717 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 135, 144, 147, 201, 216, 340, 343, 344, 1051, 1070, 1287, 1414 |
| [standalone-plugins/chat-groups/app.css](../../../standalone-plugins/chat-groups/app.css) | 241, 252, 301, 305, 311 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 373, 376, 379, 385, 407, 1046, 1058, 1113, 1135, 2356, 2357, 2681, 2699, 2745, 2748 |
| [standalone-plugins/chat-topics/task-manager.css](../../../standalone-plugins/chat-topics/task-manager.css) | 1, 15, 241 |
| [standalone-plugins/project-actions/app.css](../../../standalone-plugins/project-actions/app.css) | 38, 130, 133, 201, 215, 362, 389 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 129, 149, 166, 170, 318, 324, 334, 338, 1164, 1169, 1174, 1210 |
| [standalone-plugins/state-machines/src/styles/base.css](../../../standalone-plugins/state-machines/src/styles/base.css) | 161, 179, 188 |
| [standalone-plugins/state-machines/src/styles/chrome.css](../../../standalone-plugins/state-machines/src/styles/chrome.css) | 261, 278, 283, 295 |
| [standalone-plugins/state-machines/src/styles/forms.css](../../../standalone-plugins/state-machines/src/styles/forms.css) | 142, 159, 169, 179, 358, 435, 440 |
| [standalone-plugins/state-machines/src/styles/graph.css](../../../standalone-plugins/state-machines/src/styles/graph.css) | 702, 709, 718 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 37, 59 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 56, 71, 529, 549 |

### `raw-header-size` — 5 elements in 3 files

A raw button sized by a shared header constant (`COARSE_POINTER_HEADER_ICON_BUTTON_CLASS`, or `HEADER_ICON_BUTTON_CLASS`, which is the same class; Agent Annotations' `buttonClass` wraps it) that draws its own hover, focus ring, press feedback and pressed fill. Replace with `Button variant="ghost" size="icon"` (the same 28 / 36 px box) and keep the constant in `className`, as the header Buttons already do; [touch-targets](touch-targets.md) decides the constant.

| File | Lines |
| --- | --- |
| [apps/app/src/components/secondary-panel/BrowserFindBar.tsx](../../../apps/app/src/components/secondary-panel/BrowserFindBar.tsx) | 72 |
| [apps/app/src/components/sharing/SharePopover.tsx](../../../apps/app/src/components/sharing/SharePopover.tsx) | 439 |
| [plugins/agent-annotations/app.tsx](../../../plugins/agent-annotations/app.tsx) | 713, 738, 792 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/promptbox/ComposerEditorSlot.tsx](../../../apps/app/src/components/promptbox/ComposerEditorSlot.tsx) | `Expand or collapse the editor`, lines 249 | Preserve the expanded state and the large touch target when using the shared icon button. |
| [plugins/inline-vis/app.tsx](../../../plugins/inline-vis/app.tsx) | `Open document in sidebar`, lines 817 | Keep the document name in the accessible label and match the other document actions. |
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
| [plugins/monaco-editor/components/FileToolbar.tsx](../../../plugins/monaco-editor/components/FileToolbar.tsx) | `ToolbarButton`, lines 220 | Local 24 px icon button with `title` and an unavailable state → ghost `icon-sm` Button; show the reason as text or a Tooltip. |
| [standalone-plugins/canvas/components/panel.tsx](../../../standalone-plugins/canvas/components/panel.tsx) | `board toolbar: New conversation, Undo, Redo, Jump to latest, Exit full screen, Full screen`, lines 854, 865, 879, 913, 924, 935 | `.cnv-tool` → `Button variant="ghost" size="icon"`, as in the `.cnv-tool` row above. The workbench toggles between Redo and Jump to latest (line 903) are not here: [Segmented controls](segmented-controls.md) moves that group. |
| [standalone-plugins/canvas/components/item-share.tsx](../../../standalone-plugins/canvas/components/item-share.tsx) | `ItemSharePopoverBody remove` | `size-7` on `icon`: delete. |
| [standalone-plugins/sentry/src/ui/route-editor.tsx](../../../standalone-plugins/sentry/src/ui/route-editor.tsx) | `RouteEditor close`, lines 112 | A raw `×` text glyph styled by `:where(.sentry-panel) button` (34 px, bordered) → `variant="ghost" size="icon-sm"` with `<Icon name="X" aria-hidden />`; keep `aria-label="Close repository mapping"`. Move it with the other Sentry buttons ([buttons](buttons.md)). |
| [standalone-plugins/self-improvement/app.tsx](../../../standalone-plugins/self-improvement/app.tsx) | `SidebarAction, Review, Overlay (3)` | `size-7` on `icon`: delete. `SidebarAction` (`size-8 pointer-coarse:size-10`) has no step: `icon`, or ask. |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | `PanelHeader refresh, GithubPanel new issue` | `size-8` → `icon`; `size-7` on `icon`: delete. |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | `InspectorHeader (4)` | `size-7` on `icon`: delete. |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | `WorkRow (4), RowMenu` | `size-6` → `icon-sm`. |
| [packages/templates/src/plugin-scaffold.ts](../../../packages/templates/src/plugin-scaffold.ts) | `todo remove button` | The scaffold writes `size="icon" className="size-7 text-muted-foreground hover:text-foreground"` into every new plugin → `className="text-muted-foreground"`. |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | `changes inspector close`, lines 1967 | A raw `×` glyph styled by `.wt-detail header button` (`style.css:559`) → `variant="ghost" size="icon-sm"` with `<Icon name="X" aria-hidden />`, `type="button"`; keep `aria-label`. Delete the CSS rule with it. |
| [plugins/storage-retention/src/worktrees/sidebar.tsx](../../../plugins/storage-retention/src/worktrees/sidebar.tsx) | `popover focus (327)` | `querySelector(".wt-side-close")` → a ref or data attribute on the new close Button. |
| [standalone-plugins/chat-groups/app.css](../../../standalone-plugins/chat-groups/app.css) | `.cg-row-menu (315), .cg-row-menu:hover (333)` | Box rules for the row menu trigger; delete when it is an `icon` Button. Keep the reveal rules (328–330, 367). |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | `.ct-project-new (450), .cg-row-menu in the box list (1011), the hover list (2212, 2213)` | Delete these entries with the buttons. Keep the reveal, rail and coarse-pointer rules (184, 190, 252, 288–322, 462, 1107–1108) that use the classes as hooks. |
| [standalone-plugins/chat-topics/components/task-overview.tsx](../../../standalone-plugins/chat-topics/components/task-overview.tsx) | `Task Manager overview close`, lines 220 | A raw X button with no class, sized 28 px by `.ct-task-overview-title button` (`task-manager.css:79`) → `variant="ghost" size="icon"` with `<Icon name="X" aria-hidden />`; keep `aria-label="Close task overview"`. Delete the CSS rule with it. |
| [standalone-plugins/chat-topics/components/answer-card.tsx](../../../standalone-plugins/chat-topics/components/answer-card.tsx) | `AnswerHead skip button`, lines 39 | `.ctf-answer-skip` icon-only Skip X button (`X` icon) → `Button variant="ghost" size="icon-sm"`. |
| [apps/app/src/components/sidebar/AppNavRail.tsx](../../../apps/app/src/components/sidebar/AppNavRail.tsx) | `Unpin app`, lines 350 | Use the shared icon buttons pattern. |
| [plugins/push-notifications/chat-notices.tsx](../../../plugins/push-notifications/chat-notices.tsx) | `Dismiss countdown`, lines 438 | Use the shared icon buttons pattern. |
| [standalone-plugins/chat-topics/components/decision-inbox.tsx](../../../standalone-plugins/chat-topics/components/decision-inbox.tsx) | `Change decision`, lines 684, 692 | Use the shared icon buttons pattern. |
| [standalone-plugins/glance/components/dev-servers.tsx](../../../standalone-plugins/glance/components/dev-servers.tsx) | `Restart server`, lines 350 | Use the shared icon buttons pattern. |

## Left alone on purpose

5 more sites match this family but stay as they are, for the reason in each rule, plus 3 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `drag-handles` — 2 elements in 2 files

Left alone: a dnd-kit drag handle (`ref={setActivatorNodeRef}`, `{...listeners}`, `touch-none`, grab cursors). It is dragged, not pressed, so Button's press feedback and hover fill do not fit.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx](../../../apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx) | 1409 |
| [apps/app/src/components/secondary-panel/NewTabActions.tsx](../../../apps/app/src/components/secondary-panel/NewTabActions.tsx) | 311 |

### `emoji-cells` — 3 elements in 2 files

Left alone: a cell in Team Chat's emoji picker grid (an emoji or a custom-emoji image), a palette option sized by its column: eight columns in a 224 or 240 px panel (`w-56`, `w-60`) leave 22 to 25 px a cell. Button's icon sizes are fixed and grow to 32 or 36 px on touch, which would break the grid.

| File | Lines |
| --- | --- |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 956, 971 |
| [plugins/team-chat/app/MessageComposer.tsx](../../../plugins/team-chat/app/MessageComposer.tsx) | 1359 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/native-shell/NativeShellChatsPage.tsx](../../../apps/app/src/components/native-shell/NativeShellChatsPage.tsx) | `New chat nav-bar button`, lines 40 | Left alone: a 44 px round button in the iPhone shell's glass navigation bar on `NATIVE_SHELL_NAV_BUTTON_CLASS`, shared with the Settings `RouteAnchor` (`NativeShellPage.tsx:60`). The shell keeps native iOS metrics on purpose (`NativeShellPage.tsx:7`) and Button has no 44 px size, as with the window chrome buttons. |
| [apps/app/src/components/thread/toc/ThreadTableOfContents.tsx](../../../apps/app/src/components/thread/toc/ThreadTableOfContents.tsx) | `collapsed rail marker`, lines 1365 | Left alone: a position marker in the collapsed table-of-contents rail. Its content is a drawn bar that turns solid at `aria-current="location"` and pulses while a jump is pending; it holds no icon, and a ghost hover fill would paint over the rail. |
| [standalone-plugins/canvas/components/node.tsx](../../../standalone-plugins/canvas/components/node.tsx) | `cnv-resize-handle`, lines 411 | Left alone: a resize grip on the module's corner. Pointer capture drives the width and ArrowLeft and ArrowRight resize by 40 px; Button would add press feedback and a hover fill to a drag handle. |

<!-- inventory:end -->

## Open questions

- Button has no 32 px icon size (`button.tsx:28`-`:30`), yet 23 resized Buttons and several raw ones use `size-8` (settings rows, Docs, Workspace GitHub, `ModelSpeedControl`). **Until decided:** move them to `size="icon"` (28 px, 36 px on touch), as the size table says.
- 44 px icon buttons at every pointer (`MentionMenu.tsx`, inline-vis `DOCUMENT_ACTION_CLASS` at `plugins/inline-vis/app.tsx:137`) and the composer's 32 / 40 px round buttons have no Button size; [touch-targets](touch-targets.md) treats 44 px at every size as the design in inline-vis. **Until decided:** leave these as they are.
- **Owner:** Workdesk's `.wd-done` turns green on hover and Chat Topics' `.ctf-answer-send` uses the plugin's `--ctf-select` fill; Button's rules forbid either colour through `className`. Is losing both colours wanted? **Until decided:** map them as the plugin CSS table says (`outline` and the default variant); the colours go.
- **Owner:** No quiet destructive icon button: `SharePopover.tsx` and `ThreadCommentsPanel.tsx` dismiss (`text-destructive-text hover:bg-destructive/12`), team-chat's delete (`text-destructive-text hover:bg-surface-destructive`) and `.stm-icon-button--danger`; Button's `destructive` is a filled red. Add a ghost destructive variant? **Until decided:** move the size and keep the tint classes, as the recipe says; never use the filled `destructive` variant.
- Window chrome buttons (28 and 30 px, 8 px radius) and icon buttons over media (black scrim, white icon) have no Button size or variant. **Until decided:** leave them as they are (Leave alone).
- Shared code resizes its own icon Buttons: `ResourceActionButton` turns `icon` into `size-6` (`packages/shared-ui/src/components/ui/resource/row.tsx:212`), and the resource toolbar uses `size-8` (`resource/toolbar.tsx:259`, `:424`). **Until decided:** leave them; they are excluded from this page's rules and change only with the Button owner.
