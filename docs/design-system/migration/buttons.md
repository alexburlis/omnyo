# Buttons

Plugin CSS button classes, local button wrappers and raw buttons with a hand-written fill or border move onto the shared Button. Target: [Button](../components/button.md).

Most of this family is in plugins. Many draw their own buttons from CSS (Skill Discovery `.sd-button`, Canvas `.cnv-button`, Chat Topics `.ctf-button`, Project Actions `.pa-button`, Branch Tree `.bt-branch-button`, Workdesk `.wd-action`, Storage's `.wt-purge`, Inline UI's plan button, Sentry's element rule), State Machines wraps Button to rename its variants and restyle it, and Account Usage rebuilds Button `xs` as class strings. The app and bundled plugins add raw buttons with a hand-written fill, border or hover fill, many of them menu and popover triggers (variant H) or pressable pills (variant I), and a few Buttons recoloured red.

Ownership. The more specific family owns a site; this page does not count it:

| Site | Owner |
| --- | --- |
| A button whose only child is an icon or a `×` (`.pa-icon-only`, `.pa-stop`, `.cnv-hud-button` arrows, `.stm-tool`, `.sd-icon-button`, `.bt-icon-button`) | [icon-buttons](icon-buttons.md) |
| A button drawn as underlined text (`.sd-link-button`, `.stm-link`, `.stm-text-button`), or as muted text with no padding and no hover fill (Team Chat's bookmark Remove, `plugins/team-chat/app.tsx:1395`) | [link-buttons](link-buttons.md) |
| A chip that only labels something (no `onClick`, or `role="img"` like `MetaChip`) | [label-chips](label-chips.md). A chip you can press, toggle or open is a Button here (variant I) |
| A button that copies | [copy-buttons](copy-buttons.md) |
| A shared Button resized with `className` (`size="sm" className="h-7 px-2 text-xs"`) | [control-heights](control-heights.md) |
| `pointer-coarse:min-h-11`, `min-height: 44px` under a coarse or narrow query | [touch-targets](touch-targets.md) |
| A hand-drawn focus ring (`focus-visible:ring-1`, `outline: 2px solid var(--ring)`), including the `:focus-visible` selector lines of the plugin button classes (`.bt-branch-button:focus-visible`, `.pa-button:focus-visible`, `.ctf-button:focus-visible`). The `plugin-button-css` rule skips them; delete them with the ring | [focus-rings](focus-rings.md) |
| A `<kbd>` inside a plugin button and its CSS (`.ctf-button kbd`, `.ctf-choice kbd`) | [keycaps](keycaps.md) |
| Canvas `.cnv-tool` toolbar buttons (icon-only, or icon plus a label with `data-labelled`) | [icon-buttons](icon-buttons.md) |
| A local State Machines `Button` that copies (`RunOverviewScreen.tsx`, Copy replication command) | [copy-buttons](copy-buttons.md). The `stm-local-button` rule still lists its `<Button` line, because the line cannot be told apart; move it with copy-buttons |
| Tab rows (`.sentry-tabs`, `.sd-tabs`, `.stats-nav`), project lists (`.sentry-project-nav`), segmented rows (`.cg-view-button`, `.ct-toggle-button`) | [tabs](tabs.md), [list-rows](list-rows.md), [segmented-controls](segmented-controls.md) |
| `.sentry-switch` | [switches](switches.md) |
| A `<details>` used as a menu or filter panel (`.sd-filters`, `.pa-menu`) | [menus-and-popovers](menus-and-popovers.md). Its trigger becomes a Button from this page inside `PopoverTrigger asChild` |
| Buttons inside a plugin notice (`.sd-notice`, Project Actions' `FailurePopover`) | [notices](notices.md) decides the layout; the buttons are `size="xs"` here |
| `plugins/pdf-preview/app.tsx` Try again | [empty-loading-states](empty-loading-states.md) moves the whole error block and writes the Button; see [pdf-preview](#pdf-preview-local-voice-and-inline-ui-need-setup-first) for the setup it needs |
| State Machines' `primitives.tsx` and Account Usage's `action-classes.ts` as kits | [plugin-local-primitives](plugin-local-primitives.md) maps their `Button` and `ROW_*_ACTION_CLASS` exports to this page |

Two canvas buttons counted here are icon-only: `canvas/components/editor.tsx:108` (`×`, "Close Canvas workbench") and any `.cnv-button` whose label is a glyph. They move to `size="icon-sm"` as [icon-buttons](icon-buttons.md) describes.

## Spot it

| Variant | Real snippet | Where |
| --- | --- | --- |
| A. Plugin CSS button class | `<button type="button" className="sd-button sd-primary" disabled={!writeReady} onClick={…}>New subcollection</button>` over `.sd-button { min-height: 30px; padding: 4px 9px; border: 1px solid var(--sd-line); border-radius: 7px; font-weight: 550 }` | `skill-discovery` (`.sd-button`, `.sd-primary`, `.sd-quiet`, `.sd-danger`, `.sd-back`), `canvas` (`.cnv-button`, `.cnv-header-button`, `.cnv-project-primary-button`, `.cnv-project-quiet-button`, `.cnv-project-toast-action`, `.cnv-project-chat-target`, `.cnv-project-crumb`, `.cnv-layout-warning`), `chat-topics` (`.ctf-button`, `.ct-tags-add`, `.ct-more`, `.ct-roll-item`, `.ct-empty-new`, `.ct-section-action`, `.ct-finished-toggle`, `.ct-kids.ct-meta`, `.ctf-row-act`, `.ctf-pill`, and `.ctf-choice` in `feed.tsx`), `project-actions` (`.pa-button`, `.pa-error-button`, `.pa-inline-dismiss`), `branch-tree` (`.bt-branch-button`), `sentry` (`.sentry-primary`, `.sentry-solve`), `state-machines` (`.stm-tool--text`, `.stm-log-new`, `.stm-cause-link`, `.stm-header-status`, `.stm-triage-chip`, `.stm-state-chip`, `.stm-run-chat`, `.stm-brief-step`, and `.stm-brief-ext-link`, `.stm-brief-pr-link` on `<a>`), `workdesk` (`.wd-action`, `.wd-decision`, `.wd-toggle`), `storage-retention` worktrees (`.wt-purge`), `inline-ui` (`.omnyo-inline-file__execute`) |
| B. A rule that styles every `button` under a plugin root or container | `:where(.sentry-panel) button:where(:not(.sentry-model *)) { padding: 7px 11px; min-height: 34px; border: 1px solid var(--sentry-line); border-radius: 7px; background: var(--sentry-soft) }` | `sentry/src/ui/style.css:88` (with `:hover` 101, `:disabled` 104), `skill-discovery/app.css:53`, `:57`, `storage-retention/src/worktrees/style.css:13`, `:17`, `:840` (`.wt-side-popover footer button`), `workdesk/app.css:584`, `:608`, `canvas/editor.css:412`, `:429`, `:433` (`.cnv-sources :where(button:not(.cnv-source-item))`, nine buttons in `components/sources.tsx`), `chat-topics/app.css:2855`, `:2859` (`.ct-need-foot > button`, which recolours two shared ghost Buttons), and `stats/app.css:327`, `:335` (`.stats-dimension-shortcuts button`, the six Explore shortcuts) |
| C. A local wrapper over Button | `<Button variant="primary" icon="Play" onClick={onStartNew} disabledReason={blockedReason(instance)}>Start new instance</Button>` from `../primitives.js` | `standalone-plugins/state-machines/src/ui/primitives.tsx:61`, used 100 times in 25 files |
| D. Button rebuilt as a class string | `ROW_ACTION_CLASS = "inline-flex h-5 … px-2 text-2xs … font-medium … pointer-coarse:h-8 … bg-state-hover text-sidebar-foreground hover:bg-state-active"` | `plugins/account-usage/components/action-classes.ts` (3 constants, 12 uses in `reset-credits.tsx`, `account-repair.tsx`, `speed-allowance.tsx`); Tasks `RAIL_ROW_CLASS` and `CHIP_CLASS` (`views/detail/rail.tsx`, passed as `triggerClassName`), `chipTriggerClass()` (`views/list/filter-bar.tsx`) and `RAIL_CHIP_CLASS` on a button (`views/list/row.tsx:284`); `NewChatDock.tsx` `CHIP_CLASS_NAME`, `STAGE_CHIP_CLASS_NAME`, `MACHINE_ICON_CLASS_NAME`; `TurnGitPill.tsx` `PILL_CLASS`; `TimelineSelectionMenu.tsx` `SELECTION_ACTION_BUTTON_CLASS`; Glance `dev-servers.tsx` `chipClass`, `splitChipButtonClass` |
| E. Raw button or link with a hand-written fill | `<button type="button" className="mt-4 w-full cursor-pointer rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground">Reload Omnyo</button>` | `apps/app/src/components/AppErrorBoundary.tsx:70`, `plugins/team-chat/app/SlackImportView.tsx:1114`, `:1149` (two `<a>`), `standalone-plugins/local-voice/app.tsx:247` (`bg-foreground text-background`). Tinted or recessed fills: `app-update/DesktopUpdatePromptHost.tsx:143` (`bg-muted`), `settings/MachinesSettingsSection.tsx:292` (`bg-state-hover`, or `bg-warning/15`; left until Button has a warning tone), `plugins/team-chat/app.tsx` 620 (Search) and 644 (bookmark `<a>`), `team-chat/app/ChannelTimeline.tsx:773` (thread summary), `push-notifications/chat-notices.tsx:409` (Open chat in the notice footer) |
| F. Raw outlined or ghost text button | `className="relative inline-flex items-center gap-1 h-5 px-1.5 rounded-md border border-border bg-background text-xs font-medium …"` | `apps/app/src/components/ui/managed-preview-link.tsx:456`, `DecisionView.tsx:443`, `glance/components/card.tsx` 442, 533, `automations/src/bot-usage.tsx:122`, `push-notifications/chat-notices.tsx` (`CHOICE`, `PRIMARY_CHOICE`), `ThreadInboxReason.tsx:565` (attention fill), `workdesk/views.tsx:332`, `canvas/components/world.tsx:1673` (zoom percentage). Ghost text buttons with a hover fill: `RemotePathBrowser.tsx:573` (breadcrumb), `ComposerStatusTray.tsx:188`, `settings/ShowMoreToggle.tsx:20`, `NewTabFileSearch.tsx:526`, `OnboardingViews.tsx:986`, `PendingInteractionShell.tsx:321` (Minimize), `ThreadTimelineRows.tsx` 965, 993 (Show raw, Hide raw), `PreviewActivityRow.tsx:151` (an `<a>`), `plugins/inline-vis/app.tsx:295`, `tasks/views/detail/rail.tsx` 204, 226 (due-date rows), `tasks/views/list/filter-bar.tsx:278` (Clear), `workspace-github/components/workbench.tsx:803`, `storage-retention/src/worktrees/app.tsx:1996`. Bare or bordered: `PluginComposerPopup.tsx:26`, `message-actions.tsx:404`, `plugins/agent-annotations/app.tsx:804`, `plugins/voice-mode/app.tsx:210`, and Sentry's and Canvas' `.cnv-sources` buttons under variant B |
| G. A Button recoloured red with `className` | `<Button size="sm" variant="ghost" className="text-destructive-text" onClick={() => act("remove")}>Remove</Button>` | `plugins/account-pool/app.tsx:2428`, `environment-modal-sandbox/app.tsx:528`, `workflows/src/app.tsx:1430`, `pursue/app.tsx:250`, `ThreadTimelineRows.tsx:1789`, `PluginCatalogInstallControl.tsx` 44, 153 |
| H. A hand-drawn menu or popover trigger | `<PopoverTrigger asChild><button type="button" className="inline-flex h-7 max-w-48 … rounded-md px-1.5 text-xs text-subtle-foreground … hover:bg-state-hover … aria-expanded:bg-state-hover">` | `views/thread-detail/ThreadDetailHeader.tsx:555`, `pickers/ParentThreadPicker.tsx:97`, `promptbox/dock/NewChatDock.tsx` 862, 1125, 1159 (and the New worktree toggle at 666), `promptbox/banner/ThreadGoalCard.tsx:121`, `thread/timeline/TurnGitPill.tsx:384`, Tasks' rail and filter chips (variant D) and `views/work/detail.tsx:237` (Owner), Glance `dev-servers.tsx` 204, 1024, 1163, Workspace GitHub `workbench.tsx:1217` |
| I. A pressable pill or chip | `<button type="button" title="Sub-tasks completed" onClick={onClick} className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary px-2.5 py-0.5 text-xs text-muted-foreground shadow-2xs hover:border-input hover:text-foreground">` | `plugins/tasks/views/detail/index.tsx` 64, 582, `tasks/views/list/row.tsx:284`, `TurnGitPill.tsx:384`, `ThreadGoalCard.tsx:121`, `team-chat/app/ChannelTimeline.tsx:742` (reaction, a toggle), `workspace-github/app.tsx:1074` and `components/inspector.tsx:471` (`ring-1 ring-inset ring-border` chips), and the plugin pills of variant A: `.stm-triage-chip`, `.stm-state-chip`, `.stm-run-chat`, `.stm-brief-step`, `.ct-roll-item`, `.ct-kids.ct-meta`, `.ctf-pill`, `.wd-toggle`, Stats' Explore shortcuts |

Variant A in numbers: 181 lines in 47 files use one of the classes (two of them shared Buttons that still carry `stm-button`, four of them `<a>` links); 141 selector lines in 15 stylesheets define them. Sentry has 27 more action buttons that the class rule cannot see (no class, `.sentry-clear` or `.sentry-secondary-action`); they take their look from variant B and are listed by hand.

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app/src`, `packages/*` | `import { Button } from "@omnyo/shared-ui/button";` |
| `plugins/*` | `import { Button } from "@/components/ui/button";` in the forkable plugins of `scripts/forkable-plugins.json` (here `automations`, `account-pool`, `environment-modal-sandbox`, `workflows`, `push-notifications`, `pdf-preview`, `tasks`, `agent-annotations`, `inline-vis`). `account-usage` and `team-chat` are not forkable; follow the file's other shared imports (`team-chat/app.tsx` already imports `@/components/ui/button`). `voice-mode` needs setup first; see below. |
| `standalone-plugins/*` | `import { Button } from "@omnyo/shared-ui/button";` `canvas`, `chat-topics`, `glance`, `project-actions`, `sentry`, `state-machines`, `skill-discovery`, `branch-tree`, `workdesk` and `pursue` already depend on `"@omnyo/shared-ui": "workspace:*"`. `local-voice` does not; see below. |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/button.json` (from `packages/plugin-registry/r/button.json`), then `@/components/ui/button`. |

Plugins that draw an icon inside the Button keep their icon import: `experimental_Icon` from `@omnyo/plugin-sdk/app` in State Machines and Canvas, `@/components/ui/icon` in forkable plugins.

### Pick the variant and size

Variant by what the old button looks like ([Button](../components/button.md#variants-and-sizes)):

| The hand-written one | `variant` |
| --- | --- |
| Filled with ink or primary (`.sd-primary`, `.sentry-primary`, `[data-variant="primary"]`, `bg-primary`, `bg-foreground text-background`, `bg-control-primary`) | `default` (omit the prop) |
| A 1 px border, transparent or card fill (`.sd-button`, `.cnv-button`, `.cnv-header-button`, `.ct-tags-add`, `.bt-branch-button`, Sentry's base rule) | `outline` |
| A light tint and no border (`.ctf-button`, `bg-state-hover`, Account Usage `ROW_ACTION_CLASS`) | `soft` |
| No border, no fill, a fill on hover (`.sd-quiet`, `.pa-button`, `.cnv-project-quiet-button`, `.sentry-clear`, `[data-ghost]`, `.stm-tool--text`) | `ghost` |
| Red fill (`.sd-danger`) | `destructive` |

Size by where the button sits:

| Where | `size` | Mouse → touch |
| --- | --- | --- |
| An error or empty page (`AppErrorBoundary`) | `lg` | 36 → 40 px |
| A plugin page, dialog, form or toolbar (`.sd-button`, `.cnv-project-*`, `.ct-tags-add`, Sentry, `.stm-tool--text`, Chat Topics' peek sheet) | `default` | 28 → 36 px |
| A header, inspector or dense panel (the thread header slot, `.cnv-button` in the inspector and editor, `.ctf-button` on feed cards) | `sm` | 24 → 32 px |
| A list row or a notice's actions (Account Usage rows, `.pa-error-button`, `.sd-notice .sd-button`, `.wd-sources`) | `xs` | 20 → 36 px |

Heights that fall between rungs (26 px `.ctf-button`, `.pa-button`, `.cnv-header-button`; 30 px `.sd-button`, `.cnv-project-*`; 34 px Sentry) take the rung for their place in the table above; do not keep the old height with `className`.

### Every variant

1. Replace the element with `<Button type="button" variant="…" size="…">`. Write `type="submit"` only on a form's submit button; Button sets no `type`, and a raw `<button>` without one inside a `<form>` submits it.
2. Keep `onClick`, `disabled`, `aria-label`, `aria-busy`, `aria-expanded`, `aria-pressed`, `aria-describedby`, `autoFocus`, `key` and `ref` (Button forwards it).
3. Put an icon first in the children with `aria-hidden`. Drop its `size-3`, `size-3.5` or `w-3.5 h-3.5`: Button sizes any `[data-icon-root]` to 16 px (14 px at `xs`).
4. Delete the plugin class, and in the same commit the selector lines for it (see [Delete the plugin CSS](#delete-the-plugin-css)). Plugin CSS sits outside Tailwind's cascade layers, so a leftover rule still beats Button's classes.
5. Keep placement in `className`: `ml-auto`, `w-full`, `flex-1`, `shrink-0`, `min-w-0`, margins, `relative` for a dot. Drop everything that sets height, padding, text size, weight, radius, colour, border, shadow, cursor, focus ring and disabled opacity.
6. A `title` on the button becomes a [Tooltip](../components/tooltip.md) (counted by [tooltips](tooltips.md)). A `title` that explains why it is disabled becomes text beside it.

### A. Skill Discovery `.sd-button`

```tsx
// Before: standalone-plugins/skill-discovery/library-page.tsx:2220
<button
  type="button"
  className="sd-button sd-primary"
  disabled={!writeReady}
  onClick={() => edit({ kind: "collection", parentId: collection.id })}
>
  New subcollection
</button>
<button type="button" className="sd-button" disabled={!writeReady} onClick={…}>
  Link reference
</button>

// After
import { Button } from "@omnyo/shared-ui/button";

<Button type="button" disabled={!writeReady} onClick={() => edit({ kind: "collection", parentId: collection.id })}>
  New subcollection
</Button>
<Button type="button" variant="outline" disabled={!writeReady} onClick={…}>
  Link reference
</Button>
```

| Class | Becomes | Note |
| --- | --- | --- |
| `sd-button` | `variant="outline"` | 30 px, 35 px in a container under 620 px wide (`app.css:1175`) → 28 px, 36 px on touch |
| `sd-button sd-primary` | `default` | |
| `sd-button sd-quiet` | `variant="ghost"` | |
| `sd-button sd-danger` (`skill-inspector.tsx:446`, Delete skill) | `variant="destructive"` | `.sd-danger` has no rule in any Skill Discovery stylesheet, so this button looks like its Cancel today. It confirms "Delete this skill and its package files from this workspace?" in an inline notice, which is what the filled `destructive` variant is for |
| `sd-button sd-back` (`library-page.tsx:1769`, `:1905`; `prompt-browser.tsx`) | `variant="ghost" className="sd-back"` | `.sd-back` only hides the button above the narrow layout (`app.css:425`, `:1156`); keep the class for that |
| `.sd-notice .sd-button` | `size="xs"`; `soft` for the main action, `ghost` for the other | As [notices](notices.md) lays out notice actions |
| `<summary className="sd-button">` (`library-page.tsx:203`, Workspace) | `<PopoverTrigger asChild><Button variant="outline">…</Button></PopoverTrigger>` | [menus-and-popovers](menus-and-popovers.md) replaces the `<details>` |
| `<FileLink target={…} className="sd-button">` (`library-page.tsx:351`) | `<Button asChild variant="outline"><FileLink target={…}>Open file</FileLink></Button>` | `FileLink` renders an `<a>` and takes its props |

### A. Canvas

| Class | Becomes | Note |
| --- | --- | --- |
| `.cnv-button` (inspector, editor, panel, connections, media: 3 × 9 px padding around 12 px text, 1 px border, card fill) | `variant="outline" size="sm"` | `data-variant="primary"` (`node-inspector.tsx:650`, `editor.tsx:338`, `panel.tsx:177`, `:244`) → `default size="sm"`. `.cnv-button[aria-pressed="true"]` (`app.css:245`) has no user |
| `.cnv-project-quiet-button` (30 px, no border) | `variant="ghost"` | `aria-pressed` (`project-chat.tsx:681`) shows Button's pressed fill. `aria-expanded` (`project.tsx:3254`, Add a chat's board) does not: Button's ghost fills for `aria-pressed` and `data-state="open"` only; see [Open questions](#open-questions) |
| `.cnv-project-primary-button` (30 px fill) | `default` | |
| `.cnv-header-button` (`components/header.tsx:79`, 26 px pill in the thread header) | `variant="outline" size="sm"`; `size="icon-sm"` when `isCompactViewport` | Keep `aria-label`; add `className="relative"` for the unseen dot. `components/fullscreen.tsx:36` finds the button with `querySelector(".cnv-header-button")` to return focus: give the Button a `data-canvas-header-button` attribute and query that |
| Zoom percentage (`components/world.tsx:1673`, `cnv-hud-button min-w-[46px]`) | `variant="ghost" size="sm" className="min-w-[46px] tabular-nums"` | `zoomButtonRef` writes `textContent` and `aria-label` directly (`world.tsx:683`); Button forwards the ref, so that keeps working. The arrows beside it are [icon-buttons](icon-buttons.md) |
| `.cnv-project-crumb` (`project-header.tsx:211`, the project and place crumb: 28 px, transparent, muted 14 px) | `variant="ghost"`, default size, like the toolbar's icon Buttons beside it | Keep the `GridView` icon, the project and place spans (`truncate`) and the chevron; keep `aria-label` and `disabled`. Its `title` is a [tooltip](tooltips.md). Delete `project.css:153`, `:168`, `:185`, `:206` and its entry in the shared `:hover` list (`:229`); the `:focus-visible` line (`:210`) is [focus-rings](focus-rings.md) |
| `.cnv-project-chat-target` (`project-chat.tsx:740`, "Sending to …": 26 px pill, border, raised fill) | `variant="outline" size="sm"` | Keep `aria-label` and `data-scope`, the `Target` or `GridView` icon, a `truncate` label and the `×` glyph. The 999 px radius and the blue icon tint for `data-scope="canvas"` go. Delete `project.css:932`–`:974` and `:1404` (keep the 62 % `max-width` as `className="max-w-[62%]"` under the same query if it still matters) |
| `.cnv-project-exit` (`project.tsx:2912`, Exit full screen: 30 px pill on the raised material with `--shadow-md`, placed `absolute` over the board) | Leave it | A floating control on a material surface, like the app's in [Leave alone](#leave-alone): no variant draws one, and [shadows](shadows.md) swaps its shadow in place (`project.css:884`) |
| `.cnv-layout-warning` (`world.tsx:1695`, "Modules overlap" in the HUD: pill, border, warning text) | `variant="outline" size="sm"` with a leading warning `Icon` | Button may not recolour its text, so the warning tone moves to the icon. It stays inside the `role="status"` `.cnv-hud`; the `title` is a [tooltip](tooltips.md). Delete `app.css:717` |

```tsx
// Before: standalone-plugins/canvas/components/node-inspector.tsx:647
<button type="submit" className="cnv-button" data-variant="primary" disabled={disabled || !dirty}>
  {submitting ? "Applying…" : "Apply change"}
</button>

// After
<Button type="submit" size="sm" disabled={disabled || !dirty}>
  {submitting ? "Applying…" : "Apply change"}
</Button>
```

### A. Thread header actions: Canvas, Branch Tree, Project Actions

Plugins mount these in the thread header through `experimental_threadHeaderAction`. The host wraps each in `flex max-h-7 min-w-0 shrink-0 items-center` (`apps/app/src/components/plugin/PluginThreadHeaderActions.tsx`) and passes `isCompactViewport` = coarse pointer.

| Plugin | Today | Becomes |
| --- | --- | --- |
| Canvas `CanvasHeaderButton` | `.cnv-header-button`: 26 px pill, border, muted 12 px text | See the Canvas table |
| Branch Tree `BranchButton` (`app.tsx:86`) | `.bt-branch-button`: 28 px, border, 6 px radius, muted 12 px text, `title` | `variant="outline" size="sm"`; `size="icon-sm"` when `isCompactViewport`. Keep the `GitBranch` / `Spinner` swap; `.bt-spin` is [spinners](spinners.md) |
| Project Actions `bar-view.tsx` | `.pa-button`: 26 px, transparent, muted 12 px text, 7 px radius | `variant="ghost" size="sm"`. `pa-danger` (Force quit, `:256`) has no Button variant: see [When Button lacks what a site needs](#when-button-lacks-what-a-site-needs). `.pa-failed > .pa-button` paints a 10 % destructive tint; keep it on the group, not the Button |
| Project Actions `FailurePopover` | `.pa-error-button` Retry (`pa-error-retry`, `--state-hover` fill) and Dismiss (border) | `size="xs"`: Retry `variant="soft"`, Dismiss `variant="ghost"`, inside the `Notice` that [menus-and-popovers](menus-and-popovers.md) builds |

### A. Chat Topics

| Class | Becomes |
| --- | --- |
| `.ctf-button` (26 px, 9 px radius, 7 % foreground tint, 12 px semibold) on feed cards (`feed.tsx:979`, `:1004`, `answer-card.tsx:35`) | `variant="soft" size="sm"`; `data-primary` → `default size="sm"`. The two in `feed.tsx` are `type="submit"` |
| `.ctf-button` in the peek sheet (`peek.tsx:166`; 36 px on touch) | First action `default`, the rest `variant="ghost"` (they carry `data-primary` and `data-ghost` today), `size="default"` |
| `.ct-tags-add` (28 px, border; `tag-settings.tsx:328` is `type="submit"`, `inbox-settings.tsx:123`) | `variant="outline"` |
| `.ctf-choice` in `feed.tsx` `CardChoices` (916: 24 px, 7 % tint, 12 px semibold, digit-keyed actions that run at once) | `variant="soft" size="sm"`; keep `aria-keyshortcuts`. The `<kbd>` inside is [keycaps](keycaps.md). The `.ctf-choice` answer options in `answer-card.tsx` are [option-cards](option-cards.md), so the `.ctf-choice` rules stay until both move |
| `.ctf-row-act` (`feed.tsx:1592` It happened, `:3146` Cancel, `:3160` Archive (*n*), `:3267` Retry *n* failed: 20 px, 8 % tint, 11 px semibold, 28 px on touch) | `variant="soft" size="xs"`. `[data-confirm]` (`:3149`, the confirming Archive) → `default size="xs"`; keep `aria-keyshortcuts="Enter"`. `ctf-heading-action` is placement; keep it until [spacing-literals](spacing-literals.md) moves it |
| `.ctf-pill` (`feed.tsx:3315`, "*n* new questions ↑": 24 px, ink fill, sticky, shadow) | `default size="sm"`. Put the sticky placement (`position: sticky`, the top offset and the negative margin) on a wrapper; the shadow goes |
| `.ct-roll-item` (`app.tsx` `RollBadges` 228, 241, 254, 267, 280: a glyph and a count that filter the project) | `variant="ghost" size="xs"`, the state colour on the `Icon` only. `MetaChip` cannot be pressed (`role="img"`). The `title`s are [tooltips](tooltips.md). Delete `app.css:387`, `:517`, `:539`, `:551`, `:554`, `:2242` |
| `.ct-section-action` (`app.tsx:1428`, Retry *n* failed beside a section header: 20 px, transparent, hover fill) | `variant="ghost" size="xs"`. Delete `app.css:402`, `:415`, `:419` |
| `.ct-empty-new` (`app.tsx:1298`, New chat in `.ct-empty`: 26 px, border) | `variant="outline" size="sm"` with the `Plus` icon. Delete `app.css:473` and split `:352` out of the `.ct-toggle-button` block it shares |
| `.ct-finished-toggle` (`project-items.tsx:531`, Show or Hide finished runs: muted 11.5 px, hover fill) | `variant="ghost" size="xs"`; keep `aria-expanded` and the depth indent `style={{ paddingInlineStart }}`. Delete `app.css:2468`, `:2482` |
| `.ct-kids.ct-meta` (`row-rail.tsx:121` `SubChatToggle`: a 20 px `.ct-meta` pill with a count that expands sub-chats) | `variant="soft" size="xs"`, `size="icon-xs"` when only the chevron shows; keep `aria-expanded` and `aria-label`. Its `useHint` bubble is [tooltips](tooltips.md). The `.ct-kids` rules stay while the icon-only chevron in `project-items.tsx` uses them ([icon-buttons](icon-buttons.md)) |

`.ctf-button[data-approve]` (`app.css:2083`, `:2223`) has no user in the plugin; `tests/notification-styles.e2e.mjs:69` builds it as static markup. Update that fixture when the rule goes.

### A. State Machines toolbar text buttons

`.stm-tool--text` (`src/ui/graph/Canvas.tsx:1602`, Add state, a `DropdownMenuTrigger asChild`; `:1690`, Error paths, a toggle with `aria-pressed`) → `variant="ghost"`, default size (28 px beside the `icon` tools). The ghost variant shows `aria-pressed` and the open menu (`data-state="open"`). Keep `.stm-tool-count` and `.stm-tool-caret` inside. Delete `.stm-tool--text` (`graph.css:713`); `.stm-toolbar .stm-tool--toggle[aria-pressed="true"]` goes when the icon toggle beside it moves too.

### A. Other plugin classes

| Class | Today | Becomes |
| --- | --- | --- |
| Canvas `.cnv-project-toast-action` (`project.tsx:2426`, `:2459` in the board toasts; `:3323` Restore, `:3508`, `:3519` Undo and Redo in the journal) | 24 px pill, `--muted` fill, no border, 12 px medium | `variant="soft" size="xs"`. Drop `className="cnv-project-icon"` from the icon inside; Button sizes it. Delete `project.css:459`, `:478`, `:482` |
| Chat Topics `.ct-more` (`ShelfMore` in `feed.tsx:447`, called from `app.tsx:1447`; `feed.tsx:3179` "*n* more running") | 24 px, no border, muted 11.5 px, `--accent` on hover | `variant="ghost" size="xs"`. Give `ShelfMore` a Button instead of taking `className`. Keep `ctf-more-running` for its margins until [spacing-literals](spacing-literals.md) moves them |
| Project Actions `.pa-inline-dismiss` (`bar-view.tsx:390`, `:489`) | 20 px, 1 px border, muted 12 px | `variant="outline" size="xs"` |
| State Machines `.stm-log-new` (`log/InstanceLog.tsx:293`, "*n* new") | 24 px pill, border, `--popover` fill, small shadow | `variant="outline" size="sm"`. The floating shadow goes; Button's `outline` has its own |
| State Machines `.stm-cause-link` (`attention/CauseSummary.tsx:87`) | Pill, border, card fill, 12 px medium, an arrow that nudges right on hover | `variant="outline" size="sm"`. Keep the arrow icon; its nudge (`attention.css:172`) moves to `group-hover:translate-x-0.5` on the icon with `group` on the Button, or goes |
| State Machines `.stm-header-status` (`MachinesPanel.tsx:109`) | 26 px, transparent, `--state-hover` on hover | `variant="ghost" size="sm"` |
| Workdesk `.wd-action` (`views.tsx:790`, `:804`, `:817`, `:831`) | 11 px pill, `--border-seam` border, muted text | `variant="outline" size="xs"` |
| Workdesk `.wd-decision` (`views.tsx:891` Approve, `:901` Decline with `.wd-decline`) | 11 px, border, background fill; hover turns green (Approve) or red (Decline) | `variant="outline" size="xs"`. The coloured hovers go: Button has no success or quiet destructive look (see [When Button lacks what a site needs](#when-button-lacks-what-a-site-needs)). `cursor: wait` when disabled becomes `aria-busy` |
| Storage worktrees `.wt-purge` (`worktrees/app.tsx:1755`, `:1880`, Remove folder…) | 12 px, border, 5 × 7 px padding, no `type` | `<Button type="button" variant="outline" size="xs">`. The row menus' `closest("input, textarea, select, a, .wt-purge")` (`app.tsx:1635`, `:1824`) must find the Button another way: give it `data-worktree-purge` and query that |
| Storage worktrees `.wt-side-back` (`sidebar-details.tsx:179`, Overview) | Muted text, arrow icon, hover fill | `variant="ghost" size="sm"`. Keep `aria-label` and the ref |
| State Machines `.stm-triage-chip` (`attention/TriageDeck.tsx:471`, one per item in the triage strip) | Pill, border, muted 12 px; `--current` adds a raised fill | `variant="outline" size="xs"` with `aria-current="true"` on the current item ([label-chips](label-chips.md) calls a chip with a current state a control). The dot inside is [status-marks](status-marks.md). Delete `overview.css:146`, `:161` |
| State Machines `.stm-state-chip` (`inspector/TransitionInspector.tsx:232`, `StateChip`) | 30 px, border, node fill, 600 weight, a kind glyph | `variant="outline" size="sm"` with `KindGlyph` first. The `stm-state-chip--none` span at `:92` is not a button. Delete `inspector.css:735`, `:757` |
| State Machines `.stm-run-chat` (`screens/MachinePage.tsx:350`) | 28 px, hairline border, thread glyph, truncated title | `variant="outline" size="xs"` with the glyph first and the title in a `truncate` span; the `title` is a [tooltip](tooltips.md). Delete `chrome.css:607`, `:626` and its entry in the `:is(…)` list (`:296`) |
| State Machines `.stm-brief-ext-link`, `.stm-brief-pr-link` on `<a>` (`screens/RunOverviewScreen.tsx:374` PR, `:380` Issue, `:580` PR in the root-cause card) | Outlined 12 px link, card fill, raised hover | `<Button asChild variant="outline" size="sm"><a href={prHref} target="_blank" rel="noreferrer">PR #{overview.fix.prNumber ?? "link"} <Icon name="ExternalLink" fallback="ArrowUpRight" aria-hidden /></a></Button>` (the icon loses its `size-3`; Button sizes it). Delete `overview.css:235`, `:236`, `:250`, `:251` with the last of the three |
| State Machines `.stm-brief-step` (`screens/RunOverviewScreen.tsx:395`, the Workflow steps row) | Pill, border, card fill, 12 px, a status icon | `variant="outline" size="sm"` with the status `Icon` first; keep `disabled={step.threadId === null}`. The `title` is a [tooltip](tooltips.md); the `--ok`, `--warn`, `--danger`, `--running` icon tones are [status-marks](status-marks.md); the 0.72 disabled opacity is [disabled-opacity](disabled-opacity.md). Delete `overview.css:263`, `:277`, `:282` |
| Workdesk `.wd-toggle` (`views.tsx:1229`, the single Important toggle) | 11 px pill; attention fill and warning text when pressed | `variant="ghost" size="xs" aria-pressed={ledgerFilter.tag === "important"}` with the `Star` icon; only `ghost` shows `aria-pressed`, so the attention fill goes. The `.wd-count` inside is [count-badges](count-badges.md). Delete `app.css:251`, `:262` and its entry in `:71` |
| Inline UI `.omnyo-inline-file__execute` (`plan-action.tsx:502` Refresh, `:614` Run, Open run) | Primary fill, border, 600 weight, no `type`; `cursor: progress` when disabled | `<Button type="button" size="sm">`. Needs the dependency in [setup first](#pdf-preview-local-voice-and-inline-ui-need-setup-first). Show the busy state with `aria-busy` and a [spinner](spinners.md) |

### B. Sentry: every button in the panel

Sentry has 39 raw buttons. 34 are action buttons for this page; the tab row (`view.tsx:402`), the project list (`:473`, `:488`), the switch (`policy-control.tsx:30`) and the `×` in `route-editor.tsx:112` belong to [tabs](tabs.md), [list-rows](list-rows.md), [switches](switches.md) and [icon-buttons](icon-buttons.md).

| Today | Becomes |
| --- | --- |
| No class (base rule: 34 px, border, `--sentry-soft` fill) | `variant="outline"` |
| `.sentry-primary` | `default` |
| `.sentry-solve` (accent text and tint, `view.tsx:295`, `issue-card.tsx:204`, `investigations.tsx:156`) | `variant="outline"`; the accent tint has no Button variant (see [Open questions](#open-questions)) |
| `.sentry-clear`, `.sentry-secondary-action` (muted, 12 px) | `variant="ghost"`; `size="sm"` for `.sentry-secondary-action` |

Size `default` for all. These are submit buttons and must say so: `policy-control.tsx:72` (Save limit), `project-setup.tsx:565` (Save and watch), `route-editor.tsx:241` (Save route) and `view.tsx:1107` (Start solver) sit in a `<form>`; every other Sentry button gets `type="button"` (most have no `type` today).

Move all of them in one change. The tab row and project list still take their padding, border width, radius and 34 px height from the base rule, so narrow it rather than delete it until those families finish:

```css
/* Before: standalone-plugins/sentry/src/ui/style.css:88 */
:where(.sentry-panel) button:where(:not(.sentry-model *)) { … }
:where(.sentry-panel) button:where(:not(.sentry-model *)):hover { … }
:where(.sentry-panel) button:where(:not(.sentry-model *)):disabled { … }

/* After: only the rows other families still own */
:where(.sentry-panel) :is(.sentry-tabs, .sentry-project-nav) button { … }
:where(.sentry-panel) :is(.sentry-tabs, .sentry-project-nav) button:hover { … }
:where(.sentry-panel) :is(.sentry-tabs, .sentry-project-nav) button:disabled { … }
```

[switches](switches.md) narrows the same rule for its switch; whichever lands second keeps both exclusions. Delete `.sentry-primary`, `.sentry-solve`, `.sentry-clear` (`:312`) and `.sentry-secondary-action` (`:868`).

### B. Other element rules

| Rule | What it does | When it goes |
| --- | --- | --- |
| `:where(.sd-page, .sd-modal-backdrop) button` and `button:disabled, select:disabled` (`skill-discovery/app.css:53`, `:57`) | Pointer cursor; 0.55 opacity when disabled | With the last raw button in Skill Discovery. Keep `select:disabled` until [selects](selects.md) moves the selects |
| `.wt-app button`, `.wt-app button:disabled` (`storage-retention/src/worktrees/style.css:13`, `:17`) | Pointer cursor; 0.45 opacity when disabled | With the last raw button in the worktrees view. `summary` in the same rule stays |
| `.wd-sources button`, `:hover` (`workdesk/app.css:584`, `:608`) | 11 px pill chips "Open chat *title* ↗" in `views.tsx:332` `SourceLinks` | Now: `variant="outline" size="xs"` with `className="max-w-full"` and the title in `<span className="truncate">`. The deleted-source `span` keeps a plain style |
| `.cnv-sources :where(button:not(.cnv-source-item))`, its `:hover`, and `.cnv-sources :where(button):disabled` (`canvas/editor.css:412`, `:429`, `:433`) | 1 px border, card fill, 6 × 9 px padding, 12 px text: about 30 px tall | Now: the nine buttons in `components/sources.tsx` (372 Add source, 431 Refresh now, 438 pause, 449 Inspect dataset, 466 add module, 525 Replace definition, 533 Keep editing, 564 Save source, 581 push dataset) become `variant="outline"`, default size. 395 is the `.cnv-source-item` row; [list-rows](list-rows.md) owns it. Delete the three rules with the last of them |
| `.wt-side-popover footer button` (`storage-retention/src/worktrees/style.css:840`) | 11 px, `--accent` fill, 4 px radius | Now: the footer's "Worktrees & branches" (`sidebar.tsx:539`) becomes `variant="soft" size="xs"` with `type="button"` |
| `.ct-need-foot > button` and its `:hover` (`chat-topics/app.css:2855`, `:2859`) | Recolours two shared ghost Buttons in the needs footer | Delete both rules. The Buttons keep their own `ghost` look |
| `.stats-dimension-shortcuts button` and its `[aria-pressed="true"]` (`stats/app.css:327`, `:335`) | Bordered 11 px pills for the six Explore shortcuts (`app.tsx:504`); accent tint and text when pressed | Now: `<Button type="button" variant="ghost" size="xs" aria-pressed={groupBy === dimension}>`. Only `ghost` shows `aria-pressed`; none is pressed while the Group by select holds another dimension, which is why [segmented-controls](segmented-controls.md) leaves them. Delete both rules |

On the desktop app `platform-behavior.css` already resets every `button` to the default cursor, so the pointer rules only show in a browser.

### C. State Machines' local `Button`

`src/ui/primitives.tsx:61` defaults to `variant="secondary"`, `size="sm"` and `type="button"`, maps `primary` → `default`, `secondary` → `outline`, adds `stm-button stm-button--<variant>`, and takes `icon`, `ariaLabel`, `pending` and `disabledReason`. Replace each call with the shared Button:

| Local prop | Shared Button |
| --- | --- |
| no `variant` (28 calls), `variant="secondary"` (6) | `variant="outline"` |
| `variant="primary"` (18) | omit `variant` |
| `variant="ghost"` (38), `"destructive"` (9) | the same |
| no `size` (95) | `size="sm"` |
| `size="xs"` (5) | `size="xs"` |
| `icon` and `ariaLabel` with no children (`TriageDeck.tsx:351`, `:361`, `InstanceLog.tsx:283`, `RunControls.tsx:78`) | `size="icon-sm"`, as [icon-buttons](icon-buttons.md) describes. `sm` would draw a 24 px wide pill around one icon |
| no `type` | `type="button"` |
| `type="submit"` (`NewMachine.tsx:943`) | keep `type="submit"` |
| `icon="Play"` (42) | `<Icon name="Play" fallback="Circle" aria-hidden />` as the first child |
| `ariaLabel` (7, one of them the copy button in `RunOverviewScreen.tsx:536` that [copy-buttons](copy-buttons.md) moves) | `aria-label` |
| `pending` | `disabled={disabled \|\| pending}` and `aria-busy={pending \|\| undefined}`. The wrapper also set `aria-disabled`; drop it, `disabled` says the same |
| `disabledReason` (5: `GuardBuilder.tsx:496`, `StateInspector.tsx:1015`, `StartInstanceDialog.tsx:274`, `RunControls.tsx:129`, `DraftEditor.tsx:336`) | The wrapper puts it in a `title` on a `span`. Button's rules forbid `title` and a Tooltip on a disabled button: show the reason as text next to the button (for example a `<p className="text-xs text-muted-foreground">` under it). On a toolbar or inspector row, put that line under the row, not inside it, so the row keeps its height |

```tsx
// Before: standalone-plugins/state-machines/src/ui/run/RunControls.tsx:129
<Button
  variant="primary"
  icon="Play"
  onClick={onStartNew}
  disabled={instance.unknownOutcomes.some((outcome) => outcome.blocksRestartIn !== null)}
  disabledReason={blockedReason(instance)}
>
  Start new instance
</Button>

// After
import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";

const blocked = instance.unknownOutcomes.some((outcome) => outcome.blocksRestartIn !== null);
<Button type="button" size="sm" disabled={blocked} onClick={onStartNew}>
  <Icon name="Play" fallback="Circle" aria-hidden />
  Start new instance
</Button>
{blocked ? <p className="text-xs text-muted-foreground">{blockedReason(instance)}</p> : null}
```

Move every local `Button` call in a file in one change, and drop `Button` from that file's `../primitives.js` import. The shared import has the same name, so a half-moved file does not compile. `RunControls.tsx` has nine calls (lines 60, 78, 103, 116, 129, 145, 148, 182, 185). The `Dialog` footers' Cancel, Stop instance and Resume take `size="sm"` like the rest, because the wrapper gave every call `sm`. When the old call sits inside a JSX branch (line 129 is inside `{instance.lifecycle === … ? (…) : null}`), compute `blocked` in the component body, not inline.

Then:

1. In `src/styles/attention.css`, delete the `.stm-button` rules at 233–269 and 329–336. Decision options (`DecisionActions.tsx`, inside `.stm-decision-actions`) wrapped long labels at a 36 px minimum and 10 px radius; give those Buttons the wrapping classes from [touch-targets](touch-targets.md) (`h-auto min-h-7 max-w-full whitespace-normal`, plus its coarse class) and `text-left`. Keep `size="default"`: [Button](../components/button.md#variants-and-sizes) gives `default` to dialogs and forms and `lg` to onboarding and empty pages only, so the options go from a 36 px minimum and 10 px radius to 28 px and 6 px. The 44 px rule at 379–383 is counted by touch-targets; delete it with the others.
2. Delete `Button` and `BUTTON_VARIANTS` from `primitives.tsx` once nothing imports them.
3. Two shared Buttons carry the wrapper's class by hand: `graph/Canvas.tsx:1552` (`stm-button stm-button--primary`) and `outline/Outline.tsx:336` (`stm-button stm-button--secondary`). Delete the class from both; the `plugin-button-class` rule lists them.

### D. Account Usage `ROW_*_ACTION_CLASS`

| Constant (`action-classes.ts`) | Becomes |
| --- | --- |
| `ROW_ACTION_CLASS` (imported as `BUTTON_CLASS` in `reset-credits.tsx`, `account-repair.tsx`) | `<Button type="button" variant="soft" size="xs">` |
| `ROW_PRIMARY_ACTION_CLASS` | `<Button type="button" size="xs">` |
| `ROW_QUIET_ACTION_CLASS` (`QUIET_BUTTON_CLASS` in `account-repair.tsx`) | `<Button type="button" variant="ghost" size="xs">` |

```tsx
// Before: plugins/account-usage/components/speed-allowance.tsx:180
<button type="button" className={ROW_ACTION_CLASS} onClick={retry}>

// After
import { Button } from "@omnyo/shared-ui/button";
<Button type="button" variant="soft" size="xs" onClick={retry}>
```

What changes: text 10 px (`text-2xs`) → 11 px (`text-caption`); touch height 32 → 36 px; weight `font-medium` → Button's `font-normal` with a mouse; the soft label colour `text-sidebar-foreground` → `text-foreground`; the quiet one loses `text-muted-foreground` (`className` may mute only an icon-only ghost Button). Delete `action-classes.ts` with its last import.

### D. Other class strings

Each constant becomes a Button where it is used, and goes with its last user. Most of these buttons are menu or popover triggers; see [H](#h-menu-and-popover-triggers) for what the trigger keeps.

| Constant | Where | Becomes |
| --- | --- | --- |
| `RAIL_ROW_CLASS` (`plugins/tasks/views/detail/rail.tsx:544`, `h-7 w-full … px-1.5 text-sm hover:bg-state-hover`) | The Status, Priority, Due date, Project and Starts in triggers of the properties rail (`triggerClassName` at 103, 135, 180, 394, 495) | `variant="ghost" className="w-full justify-start"` |
| `CHIP_CLASS` (`rail.tsx:738`, bordered `bg-secondary` chip) | The same triggers in `InlineProperties` | `variant="outline" size="xs"` |
| `chipTriggerClass()` (`plugins/tasks/views/list/filter-bar.tsx:31`, 24 px chip, dashed while inactive) | `FilterChip` (56) and `SortChip` (85) triggers | `variant="outline" size="sm"`. The dashed inactive look goes; the selected names stay in a `truncate` span |
| `RAIL_CHIP_CLASS` on a button (`plugins/tasks/views/list/row.tsx:284`, the sub-task toggle) | The chevron and *done*/*total* | `variant="outline" size="xs"`, keep `aria-expanded`; drop `disabled:opacity-70` ([disabled-opacity](disabled-opacity.md)). The read-only chips on the same constant are [label-chips](label-chips.md) |
| `CHIP_CLASS_NAME`, `STAGE_CHIP_CLASS_NAME`, `MACHINE_ICON_CLASS_NAME` (`apps/app/src/components/promptbox/dock/NewChatDock.tsx:102`, 30 px chip) | New worktree toggle (666), Machine (862), Start in (1125, 1159) | `variant="ghost"`, default size (the 30 px chip takes the 28 px step); `size="icon"` for the unlabeled Machine trigger. Keep `aria-pressed` on the toggle, `onMouseDown={keepEditorFocus}`, the trigger `ref` and `STAGE_FOLDING_CLASS_NAME` with `min-w-0 shrink` in `className` |
| `PILL_CLASS` (`apps/app/src/components/thread/timeline/TurnGitPill.tsx:58`, 20 px bordered pill) | The git summary trigger (384) | `variant="outline" size="xs"`; keep `aria-label` and `data-turn-git-pill`. The radius goes from full to Button's |
| `SELECTION_ACTION_BUTTON_CLASS` (`apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx:21`, `min-h-7 px-1.5 text-xs`) | The selection toolbar's actions (73) | `variant="ghost"`, default size; keep the pointer and mouse handlers that keep the text selection. The popover around it stays ([menus-and-popovers](menus-and-popovers.md)) |
| `chipClass`, `splitChipButtonClass` (`standalone-plugins/glance/components/dev-servers.tsx:118`, `:121`, 28 px muted chip) | `ServerChip` trigger (204, `triggerClass`), `DevServerChips` (1024) | `variant="ghost"`, default size. When split, keep `rounded-r-none` so it joins the Open link and Restart beside it (hand-joined pairs, see [Leave alone](#leave-alone)) |

The due-date trigger (`rail.tsx:180`) also turns its text red when overdue (`text-destructive-text`). Button may not recolour its label, and it has no quiet destructive look (see [Open questions](#open-questions)): keep the `AlertCircle` icon and the "Overdue" text, and leave the red text off until that is decided.

### E. Raw fill

| Site | Becomes |
| --- | --- |
| `apps/app/src/components/AppErrorBoundary.tsx:70` Reload Omnyo | `<Button type="button" size="lg" className="mt-4 w-full" onClick={…}>`. The file imports only React today; `@omnyo/shared-ui/button` is a plain component. `AppErrorBoundary.test.tsx:51` reads the button's text and keeps passing |
| `plugins/team-chat/app/SlackImportView.tsx:1114` Download ZIP, `:1149` Open Slack Export Page (`<a>`) | `<Button asChild><a href={…} download={…}>…</a></Button>`; keep `target` and `rel` on the second. The `h-8` and `h-9` become the 28 px default |
| `standalone-plugins/local-voice/app.tsx:247` download action | `<Button type="button" className="shrink-0" disabled={…} onClick={…}>`; its fill moves from `bg-foreground` to `bg-control-primary`. Needs the dependency below |
| `apps/app/src/components/app-update/DesktopUpdatePromptHost.tsx:143` `SidebarDesktopUpdate` Install now (`bg-muted`, `px-2 py-2 text-xs`) | `<Button type="button" variant="soft" size="sm" className="mx-2 my-1 min-w-0 shrink-0">`. Keep the icon, the `flex-1 truncate` version span and the "Install now" span; the hover fill and the ring go |
| `apps/app/src/components/settings/MachinesSettingsSection.tsx:292` permission limit trigger (24 px tinted pill) | Leave it until Button has a warning tone: its warning branch (`bg-warning/15 text-warning-text`) has none ([When Button lacks what a site needs](#when-button-lacks-what-a-site-needs), [Open questions](#open-questions)). Then `variant="soft" size="xs"` with the permission icon and chevron; keep `aria-label` and `disabled` |
| `plugins/team-chat/app.tsx:644` bookmark chip (`<a>` on `bg-surface-recessed`) | `<Button asChild variant="soft" size="xs"><a href={bm.url} target="_blank" rel="noopener noreferrer">…</a></Button>`. Keep the emoji or `Link` icon and the truncated title; the `title={bm.url}` is a [tooltip](tooltips.md) |
| `plugins/team-chat/app/ChannelTimeline.tsx:773` thread summary under a message (reply avatars, *N* replies, last reply) | `variant="soft" size="sm" className="mt-1.5 min-w-0 max-w-full"`, the text in a `truncate` span; keep the prefetch handlers |
| `plugins/push-notifications/chat-notices.tsx:409` Open chat, `:417` Later (a full-bleed 40 px bar of two halves) | A row of two Buttons: Open chat `variant="soft"`, Later `variant="ghost"`, each `className="min-w-0 flex-1"`, default size. Button may not set a height or radius through `className`, so the bar becomes a padded `flex gap-1` row; the `border-l` divider goes |

```tsx
// Before: apps/app/src/components/app-update/DesktopUpdatePromptHost.tsx:143
<button
  type="button"
  aria-label={`Install now — Desktop ${readyVersion}`}
  className="mx-2 my-1 flex min-w-0 shrink-0 items-center gap-2 rounded-md bg-muted px-2 py-2 text-xs text-foreground hover:bg-state-hover focus-visible:ring-2 focus-visible:ring-ring"
  onClick={() => relaunchIntoDesktopUpdate(desktopApi)}
>

// After
import { Button } from "@omnyo/shared-ui/button";

<Button
  type="button"
  variant="soft"
  size="sm"
  aria-label={`Install now — Desktop ${readyVersion}`}
  className="mx-2 my-1 min-w-0 shrink-0"
  onClick={() => relaunchIntoDesktopUpdate(desktopApi)}
>
```

### pdf-preview, local-voice and inline-ui need setup first

None of them can import Button today.

- `plugins/pdf-preview` (forkable): add `"@omnyo/shared-ui": "workspace:*"` to `dependencies`, `"paths": { "@/*": ["../../packages/shared-ui/src/*"] }` to `tsconfig.json`, and `resolve: { tsconfigPaths: true }` to `vitest.config.ts`, as `plugins/keep-awake` has. It uses the SDK's `experimental_Icon`, so it needs no `@/components/ui/icon` path. Then `import { Button } from "@/components/ui/button";`.
- `standalone-plugins/local-voice` and `standalone-plugins/inline-ui`: add `"@omnyo/shared-ui": "workspace:*"` to `dependencies`, as `glance`, `branch-tree`, `project-actions` and `stats` have. Inline UI draws its blocks inside chat messages, where bundled plugins already draw shared components (the Workflows and Browser automation preview cards). `omnyo plugin build` bundles each shared-ui module a plugin imports and compiles the Tailwind classes in it (`packages/plugin-build/src/build-plugin-app.ts:517-538`), so a Button keeps its look in a plan card. Inline UI's own CSS stays under its `data-omnyo-inline-ui` root (`inline-ui/AGENTS.md`); its agent-written blocks (charts, comparisons, callouts) are content, and each family page says whether they move. See [Migration, When a package cannot import shared-ui yet](README.md#when-a-package-cannot-import-shared-ui-yet).
- `plugins/voice-mode` (not forkable): add `"@omnyo/shared-ui": "workspace:*"` to `dependencies`. Its `tsconfig.json` already maps `@/*` to `packages/shared-ui/src` and its `vitest.config.ts` already resolves `tsconfigPaths`, so then `import { Button } from "@/components/ui/button";`.
- Then `node scripts/build-queue.mjs --label buttons -- pnpm install` to link the workspace package.

### F. Raw outlined and ghost text buttons

| Site | Becomes | Note |
| --- | --- | --- |
| `apps/app/src/components/ui/managed-preview-link.tsx:456` Restart | `variant="outline" size="xs"` | Keeps `aria-disabled` and the `if (starting) return` guard; Button does not style `aria-disabled` (see [Button](../components/button.md#open-questions)). The spinner swap is [spinners](spinners.md) |
| `apps/app/src/components/thread/decision-view/DecisionView.tsx:443` Back to chat | `variant="ghost" size="sm"`, `size="icon-sm"` when `narrow` | Keep `aria-keyshortcuts` and `MACOS_WINDOW_NO_DRAG_CLASS` in `className`. The `esc` hint is [keycaps](keycaps.md) |
| `standalone-plugins/glance/components/card.tsx` `NotReadyButton` (442), `ArchiveButton` (533) | One `Button` per component: quiet → `variant="ghost" size="xs"` (Not ready) and `size="xs"` (Archive), as the `buttonVariants` calls already say; otherwise `variant="outline"` (28 px), `size="icon"` when `compact` shows only the icon | Today the quiet branch spreads `buttonVariants` on a raw `<button>` and the other branch writes `h-7 … border … text-xs` by hand. The `title`s are [tooltips](tooltips.md) |
| `plugins/automations/src/bot-usage.tsx:122` Pause and request stop | `variant="outline"` | The `pointer-coarse:min-h-11` is [touch-targets](touch-targets.md) |
| `plugins/push-notifications/chat-notices.tsx` `CHOICE` (Answer here, `:496`), `PRIMARY_CHOICE` (Continue, `:600`), `quickAnswerClassName` (`:516`) | `variant="outline" size="sm"`, `size="sm"` (default variant), and per option `recommended ? default : outline` | Stacked quick answers wrap long labels: add the wrapping classes from [touch-targets](touch-targets.md) and `w-full justify-start text-left`. Keep `pointer-events-auto`, which `CHOICE_BASE` sets today. Delete `CHOICE_BASE`, `CHOICE_TONE`, `PRIMARY_CHOICE_TONE` and the layout constants |
| `apps/app/src/components/secondary-panel/NewTabFileSearch.tsx:526` `ShowMoreToggle` | `variant="ghost" size="sm"` | Keep `data-panel-new-tab-item` and `aria-expanded`. The chevron's rotation stays on the icon |
| `apps/app/src/components/onboarding/OnboardingViews.tsx:986` Add a folder that isn't listed | `variant="ghost" size="sm"` | Keep `-ml-2 self-start` for placement. Its `text-muted-foreground` goes |
| `plugins/team-chat/app.tsx:620` Search | `variant="soft"`, default size | The recessed well (`bg-surface-recessed`, `WELL_INSET_CLASS`) goes. The label hides below `@md`, so keep `aria-label`. The `⌘F` hint is [keycaps](keycaps.md) |
| `plugins/storage-retention/src/worktrees/app.tsx:1996` Split view / Unified view | `<Button type="button" variant="ghost" size="xs">` | Unstyled today apart from `.wt-app button`; it has no `type` |
| `apps/app/src/components/dialogs/RemotePathBrowser.tsx:573` breadcrumb crumb | `variant="ghost" size="xs" className="max-w-32"`, the crumb name in `<span className="truncate">` | `truncate` on the Button itself does not cut the text: Button is `inline-flex`, so the label needs its own span. Keep `disabled` and `onClick`; `title={crumb.path}` is a [tooltip](tooltips.md). The ring and `LIST_HOVER_TRANSITION` go |
| `apps/app/src/components/plugin/PluginComposerPopup.tsx:26` Close popup in the crash fallback | `<Button type="button" variant="outline" size="sm" onClick={onClose}>` | A bare browser-default button today |
| `apps/app/src/components/promptbox/ComposerStatusTray.tsx:188` status tray toggle | `variant="ghost"`, default size (the old `h-7`) | Not a Radix trigger, so add `data-state={open ? "open" : "closed"}` beside `aria-expanded`: ghost fills for `data-state="open"`, not `aria-expanded`. Keep the `List` icon, the queued count, the turning chevron and `onMouseDown` |
| `apps/app/src/components/settings/ShowMoreToggle.tsx:20` Show more, Show less | `variant="ghost" size="xs" className="-ml-1 self-start"` | Keep `aria-expanded` and the turning chevron. It has a hover fill, so it is not a [link-buttons](link-buttons.md) muted action |
| `apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx:321` drawer Minimize | `variant="ghost"`, default size, with the `ChevronDown` icon | Keep the `sr-only` label when `headerBadge` is set. `min-h-10`, `px-2` and the ring go |
| `apps/app/src/components/thread/timeline/PreviewActivityRow.tsx:151` Open (an `<a>`) | `<Button asChild variant="ghost" size="xs" className="ml-auto -mr-1.5"><a href={routedHref} target="_blank" rel="noopener noreferrer" …>Open</a></Button>` | Keep `aria-label` and the `openManagedPreviewInApp` `onClick`; `leading-5.5`, `px-1.5`, the ring and the press classes go |
| `apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx:965` Show raw, `:993` Hide raw | `variant="ghost" size="xs" className="shrink-0"` | Keep `aria-expanded`. `text-[11px]` is the `xs` size's 11 px |
| `apps/app/src/components/thread/timeline/message-actions.tsx:404` keyboard entry to the phone action sheet | `variant="outline" size="xs" className="sr-only focus:not-sr-only"` | Keep `aria-haspopup="menu"`; the hand outline is [focus-rings](focus-rings.md) and goes with it |
| `plugins/agent-annotations/app.tsx:804` Retry capture | `variant="ghost" size="xs"`, `disabled={busy}` | `className="px-2 text-xs"` today, no hover or ring |
| `plugins/inline-vis/app.tsx:295` Show more, Show less under a document card | `variant="ghost" className="w-full"` | Keep `aria-expanded` and the chevron. The `border-t` goes to the card ([cards](cards.md)); its 44 px height is [touch-targets](touch-targets.md) |
| `plugins/voice-mode/app.tsx:210` End call (Dismiss in the `error` phase) | `variant="outline" size="sm"` | `rounded border px-2 py-1` today. After [Toasts](toasts.md) variant C the bar has no error phase and the button only ends the call. Needs the dependency in [setup first](#pdf-preview-local-voice-and-inline-ui-need-setup-first) |
| `plugins/tasks/views/detail/rail.tsx:204` due-date presets, `:226` Remove due date | `variant="ghost" className="w-full justify-between"` (`justify-start` with the `X` icon for Remove) | They stay in the `PopoverContent`: the native date field below them rules out a `DropdownMenu`, whose typeahead takes typed keys. `hover:bg-accent` is [surface-fills](surface-fills.md) |
| `plugins/tasks/views/list/filter-bar.tsx:278` Clear filters | `variant="ghost" size="sm"` with the `X` icon first | The dashed border, `h-6 … pointer-coarse:h-8` and colours go |
| `standalone-plugins/workspace-github/components/workbench.tsx:803` Merge all *N* | `variant="ghost" size="xs"` with the `GitMerge` icon | The `hover:bg-success/10` tint goes ([status-fills](status-fills.md)) |

### G. Red text on a quiet Button

These set `text-destructive-text` (and sometimes `border-destructive` or `hover:bg-destructive/10`) on a `ghost` or `outline` Button, which Button's rules forbid. They wait for an answer in [Open questions](#open-questions). Until then leave them; do not turn them into the filled `destructive` variant, which is for confirming in a [Confirmation](../components/confirm-delete-dialog.md).

### H. Menu and popover triggers

A raw button inside `PopoverTrigger asChild` or `DropdownMenuTrigger asChild` that draws its own look. Keep the trigger and put a Button in it: Radix passes `aria-expanded`, `data-state` and its handlers to the Button through `asChild`, and Button forwards the ref. `ghost` fills while `data-state="open"`, so the hand-written `aria-expanded:bg-…` and `data-[state=open]:bg-…` go; `outline` has no open fill, which suits a bordered chip.

```tsx
// Before: apps/app/src/views/thread-detail/ThreadDetailHeader.tsx:555
<PopoverTrigger asChild>
  <button
    type="button"
    data-testid="thread-composer-context"
    aria-label={`${summary.text}, chat details`}
    className="inline-flex h-7 max-w-48 min-w-8 shrink cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs text-subtle-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-state-hover aria-expanded:text-foreground"
  >
    <Icon name={summary.icon} className="size-3.5 shrink-0" aria-hidden="true" />
    <span title={summary.text} className="truncate">{summary.text}</span>
  </button>
</PopoverTrigger>

// After
import { Button } from "@omnyo/shared-ui/button";

<PopoverTrigger asChild>
  <Button
    type="button"
    variant="ghost"
    data-testid="thread-composer-context"
    aria-label={`${summary.text}, chat details`}
    className="max-w-48 min-w-8 shrink"
  >
    <Icon name={summary.icon} aria-hidden="true" />
    <span className="truncate">{summary.text}</span>
  </Button>
</PopoverTrigger>
```

The muted label goes with the other colours (`className` may mute only an icon-only ghost Button), and the `title` on the span becomes a [tooltip](tooltips.md).

| Site | Becomes | Note |
| --- | --- | --- |
| `apps/app/src/views/thread-detail/ThreadDetailHeader.tsx:555` chat details | `variant="ghost"`, default size | As above |
| `apps/app/src/components/pickers/ParentThreadPicker.tsx:97` | `variant="ghost" size="xs" className="-mx-1 w-fit max-w-full min-w-0"` | Keep `ThreadTitle` and the chevron. `ring-sidebar-ring`, the radius, padding, press classes and `COARSE_POINTER_TEXT_SM_CLASS` go. [Command](../components/command.md#open-questions) says to build picker triggers from `Button variant="ghost"` until a shared one exists |
| `apps/app/src/components/promptbox/banner/ThreadGoalCard.tsx:121` goal pill | `variant="outline"`, default size (28 px, the old `h-7`) | Keep `aria-label` and the caller's `className` for placement. `rounded-full`, `bg-card/95`, `shadow-sm`, the ring and the press classes go; `max-sm:h-11 max-sm:px-3` is [touch-targets](touch-targets.md) |
| `plugins/tasks/views/work/detail.tsx:237` Owner | `variant="ghost" size="sm"` | The `Avatar`, the name and "Owner" stay inside |
| `standalone-plugins/glance/components/dev-servers.tsx:1163` `ServerHeader` | `variant="ghost" size="sm"` | `h-8`, `hover:bg-accent` and `pointer-coarse:min-h-10` go ([control-heights](control-heights.md) and [surface-fills](surface-fills.md) count those classes) |
| `standalone-plugins/workspace-github/components/workbench.tsx:1217` Sync incomplete, Recent cache | `variant="ghost" size="xs"` | The status dot is [status-marks](status-marks.md) |
| The class-string triggers of variant D (Tasks rail and filter chips, `NewChatDock.tsx`, `TurnGitPill.tsx`, Glance's chips) | See their table | `MachinesSettingsSection.tsx:292` (variant E) waits for a warning tone |

### I. Pressable pills and chips

A pill or chip that opens, filters or toggles something is a Button, not a [Badge](../components/badge.md) ([label-chips](label-chips.md) sends them here). Pick the variant from its look (bordered → `outline`, tinted → `soft`, transparent → `ghost`) and `size="xs"` for a 20 px chip, `sm` for a 24 px one. The full radius goes; Button's radius is the same for every button. A chip that toggles takes `variant="ghost"` with `aria-pressed`, because only `ghost` shows the pressed state.

```tsx
// Before: plugins/tasks/views/detail/index.tsx:64
<button
  type="button"
  title="Sub-tasks completed"
  onClick={onClick}
  className="inline-flex items-center gap-1.5 rounded-full border border-border bg-secondary px-2.5 py-0.5 text-xs text-muted-foreground shadow-2xs hover:border-input hover:text-foreground"
>
  <span aria-hidden className="inline-block size-3 rounded-full" style={{ background: `conic-gradient(…)` }} />
  {done}/{subtasks.length} sub-tasks
</button>

// After
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

<Tooltip>
  <TooltipTrigger asChild>
    <Button type="button" variant="outline" size="xs" onClick={onClick}>
      <span aria-hidden className="inline-block size-3 rounded-full" style={{ background: `conic-gradient(…)` }} />
      {done}/{subtasks.length} sub-tasks
    </Button>
  </TooltipTrigger>
  <TooltipContent>Sub-tasks completed</TooltipContent>
</Tooltip>
```

| Site | Becomes | Note |
| --- | --- | --- |
| `plugins/tasks/views/detail/index.tsx:64` `SubTaskDonut` | `variant="outline" size="xs"` | As above. Button takes no `title` |
| `plugins/tasks/views/detail/index.tsx:582` Sub-task of *KEY* *title* | `variant="outline" size="xs" className="min-w-0 max-w-full"` | The parent title goes in a `truncate` span |
| `plugins/team-chat/app/ChannelTimeline.tsx:742` reaction (emoji and count) | `variant="ghost" size="xs" aria-pressed={reaction.reactedByMe}` | The round pill, its border and the recessed rest fill go; ghost draws the pressed fill. `title` → `aria-label` and a [tooltip](tooltips.md) |
| `standalone-plugins/workspace-github/app.tsx:1074` repository scope chip, `components/inspector.tsx:471` `AgentLinks` | `variant="outline" size="xs"` | `ring-1 ring-inset ring-border` is the border. The scope chip keeps `aria-label="Clear repository scope"` and puts the `X` icon after its label |
| Plugin pills: `.stm-triage-chip`, `.stm-state-chip`, `.stm-run-chat`, `.stm-brief-step`, `.ct-roll-item`, `.ct-kids.ct-meta`, `.ctf-pill`, `.wd-toggle`, Stats' Explore shortcuts | See the variant A and B tables | |

### When Button lacks what a site needs

| Need | Sites | Until it exists |
| --- | --- | --- |
| A quiet destructive button (red text, no fill) | Variant G (7), Project Actions `pa-danger` Force quit, the overdue Tasks due-date trigger (`plugins/tasks/views/detail/rail.tsx:180`, `text-destructive-text`) | Leave the site; move the due-date trigger without the red text (see the variant D table) |
| An attention or warning fill | `ThreadInboxReason.tsx:565` Send (`bg-attention text-neutral-950`, `xs` sizes by hand); `MachinesSettingsSection.tsx:292` when the permission tone is `warning` (`bg-warning/15 text-warning-text`) | Leave the site; Send's text colour is [raw-colors](raw-colors.md) |
| A dashed outline | Tasks' two "Edit labels" buttons (`plugins/tasks/views/detail/rail.tsx:635`, `:795`) | Leave the site; it is listed as left alone |
| An accent tint | Sentry `.sentry-solve` | `variant="outline"` |
| An open state on `outline` or for `aria-expanded` | Canvas Add a chat's board, `ComposerStatusTray.tsx:188` | `variant="ghost"`, keep `aria-expanded`, and add `data-state={picker ? "open" : "closed"}`; see [Open questions](#open-questions) |

The [playbook](README.md#when-the-target-is-missing-something) says to add a missing variant to `button.tsx` with its catalog page first, then migrate.

### Delete the plugin CSS

Delete each selector line the `plugin-button-css` rule lists, with the declarations under it, once no markup uses the class. Where a line lists classes from other families (`skill-discovery/app.css:128` shares its block with `.sd-icon-button` and `.sd-link-button`; `chat-topics/app.css:388` and `:389` share theirs with rows, `:352` with `.ct-toggle-button`; `canvas/project.css:229` and `state-machines/src/styles/chrome.css:296` sit in `:is(…)` lists; `workdesk/app.css:71`, which the rule leaves to icon-buttons, also lists `.wd-toggle`), remove only this page's class from the list.

## Leave alone

| Site | Why |
| --- | --- |
| `buttonVariants` on a link component: `ThreadInboxReason.tsx:555` (`RouteAnchor`), `glance/components/dev-servers.tsx:392` (`UrlLink`) | The documented use: a link that looks like a button where Button cannot be the element |
| `apps/app/src/components/promptbox/banner/prompt-banner-actions.tsx` `PromptBannerActionButton` | Already `buttonVariants({ variant: "soft", size: "xs" })`; a forwardRef wrapper that only adds `disabled:cursor-not-allowed` |
| Wrappers that add behaviour and render a shared Button: `ItemShareButton`, `ShareButton`, `CloseCardButton`, `InspectorBackButton`, `AgentButton`, `RefreshTasksButton`, `OpenInTasksButton`, `HomeChatButton`, `StopRunButton`, `PersonActionButton`, `RetryButton` (account-usage) | They hold state or data fetching, not a look. Their inner raw buttons, if any, are counted above |
| `plugins/team-chat/app/ChannelPaneButton.tsx` | An unstyled wrapper that makes rows draggable into panes; the rows are [list-rows](list-rows.md) |
| `apps/app/src/components/ui/split-button.tsx` and hand-joined pairs (`rounded-r-none`, `rounded-l-none`: `plugins/git/PullRequestCard.tsx:99`, `plugins/tasks/views/detail/threads.tsx:358`) | `className` may fit two Buttons together; plugins cannot import the app's `SplitButton` (see [Button](../components/button.md#open-questions)) |
| `chat-topics/components/feed.tsx:591` `.ctf-peek-button` | A touch-only 36 px row affordance with a progress ring, not an action button |
| `plugins/plugin-api-docs/src/wireframes.tsx` (837 Quick palette, 1052 and 1092 the drawer demo), `plugins/theme-preview/*` (`mock-frame.tsx:1605`, a transparent `absolute inset-0` target over the drawn phone) | Imitations on purpose |
| Floating controls on a material surface: `AppCommandShortcutOverlay.tsx:666` (Show all *n* shortcuts, the collapsed sheet's restore pill), `ui/scroll-to-bottom-button.tsx:18` (Latest), `thread/timeline/StickyUserMessage.tsx:358` (Jump to your message), `plugins/push-notifications/chat-notices.tsx:246` ("+*N* more waiting" over the notice stack), `standalone-plugins/canvas/components/project.tsx:2912` (`.cnv-project-exit`, Exit full screen over the board) | A frosted or raised pill or strip that floats over content on its own layer. No variant draws one, and Button's `className` may not set the fill, radius or shadow; [materials](materials.md), [shadows](shadows.md) and [layers](layers.md) change their classes in place. `ScrollToBottomButton` stays an app part ([App parts](../app-parts.md)) |
| Hit targets with no look of their own: `layout/AppPageHeader.tsx:153` (an empty `absolute inset-0` Scroll to top under the compact header), `promptbox/ComposerWorkingTab.tsx:254` (an always `sr-only` toggle for keyboard and screen-reader users; the visible target is the tab), `plugins/browser-automation/visual-controls.tsx:269` (the frozen screenshot, where the click position picks an element) | There is nothing to restyle, and Button would add a fill, a size and press feedback. Their rings are [focus-rings](focus-rings.md) |
| `layout/AppPageHeader.tsx:108`, the compact header | Not a button: the census counts it because the `closest()` selector string in its `onClick` contains `[role="button"]` |
| `sidebar/SidebarListHeader.tsx:171` project switcher title | A 30 px title-bar control with the 8 px chrome radius and a 650 weight title; [control-heights](control-heights.md) and [icon-buttons](icon-buttons.md) leave the sidebar header until Button has a chrome size |
| `thread/terminal/TerminalMobileControls.tsx:36` `Key` | A `flex-1` 44 px key of the phone terminal keyboard (Esc, Tab, Ctrl, arrows) that prevents pointer-down focus so the soft keyboard stays up; no Button size stretches into a key |
| `plugins/account-usage/components/usage-footer.tsx:1254` `FooterUsage` trigger | Its content is the quota status and meters, a 64 px column in the rail; no Button size holds it. Its popover is [menus-and-popovers](menus-and-popovers.md) |
| `state-machines/src/ui/graph/Canvas.tsx:1433` state node, `:1797` edge label | Placed and sized by the graph layout, with roving focus, dragging and rename; their geometry is the drawing |
| `plugins/tasks/views/detail/rail.tsx:635`, `:795` dashed Edit labels | Waiting for the dashed-button [open question](#open-questions) |
| `thread/ThreadInboxReason.tsx:565` Send (attention fill), `settings/MachinesSettingsSection.tsx:292` permission limit (warning tint) | Waiting for the attention and warning tone [open question](#open-questions) |
| `packages/plugin-sdk/src/testing/app.tsx` | Test harness |
| `standalone-plugins/report-bug/app.tsx` capture tiles (884, 896, 963) | Attachment tiles: [attachments](attachments.md) |
| `.stats-page button` (`stats/app.css:24`, `:27`) | Only a colour transition and a default cursor when disabled; Stats' buttons are tabs and chips owned by other families |

### Buttons inside a plugin toast

[Toasts](toasts.md) is in the same wave and deletes a toast box together with
its buttons. Migrate a plugin's toast first, or in the same change, and these
buttons leave this inventory without a move:

- Canvas `.cnv-overlay-toast` (`project-entry-points.tsx:530`): Retry (`:539`),
  Undo (`:544`) and Dismiss (`:558`), all `.cnv-button`. They become the
  toast's `action` and its close.
- Voice Mode's call bar (`plugins/voice-mode/app.tsx:210`) is one button that
  reads Dismiss in the `error` phase and End call otherwise. Toasts variant C
  takes the error phase out of the bar, so only End call is left to move:
  `variant="outline" size="sm"`, `onClick` ends the call.

The Canvas board stack's `.cnv-project-toast-action` buttons (`project.tsx:2426`,
`:2459`) are different. Toasts leaves that stack in place until its
[owner question](toasts.md#open-questions) is settled, so move them here as the
row above says.

## Check your work

- Search: `node scripts/design-system-inventory.mjs --page buttons.md --preview` lists what is left.
- App tests, one file at a time through the queue, for example `node scripts/build-queue.mjs --label buttons -- pnpm --filter @omnyo/app exec vitest run src/components/AppErrorBoundary.test.tsx`. Others: `src/components/ui/managed-preview-link.test.tsx`, `src/components/thread/ThreadInboxReason.test.tsx`, `src/components/plugin/management/PluginCatalogInstallControl.test.tsx`, `src/components/ui/menu-metrics.test.ts` (every Button size keeps its fine and coarse heights) and `src/platform-behavior.test.tsx` (cursors).
- Plugin tests, the test beside each file you change: `node scripts/build-queue.mjs --label buttons -- pnpm --filter <package> exec vitest run <path inside the package>`, for example `pnpm --filter omnyo-plugin-omnyo--account-usage exec vitest run components/account-repair.test.tsx` behind the queue prefix. Vitest packages: `omnyo-plugin-omnyo--account-usage` (`account-repair.test.tsx`, `reset-credits.test.tsx`, `speed-allowance.test.tsx`), `omnyo-plugin-push-notifications`, `omnyo-plugin-team-chat`, `omnyo-plugin-pdf-preview`, `omnyo-plugin-automations`, `omnyo-plugin-account-pool`, `omnyo-plugin-environment-modal-sandbox`, `omnyo-plugin-workflows`, `omnyo-plugin-omnyo--storage-retention`, and the standalone `omnyo-plugin-canvas`, `omnyo-plugin-glance`, `omnyo-plugin-sentry`, `omnyo-plugin-state-machines`, `omnyo-plugin-inline-ui`. `omnyo-plugin-chat-topics`, `omnyo-plugin-project-actions`, `omnyo-plugin-workdesk` and `omnyo-plugin-pursue` have their own runner: `node scripts/build-queue.mjs --label buttons -- pnpm --filter <package> test`. `omnyo-plugin-skill-discovery`, `omnyo-plugin-branch-tree` and `omnyo-plugin-local-voice` have no tests: run their `typecheck` through the queue and check them in the app.
- Catalog: `pnpm --filter @omnyo/app storybook`, Components → Button (`components--button--overview`). Compare each migrated screen with the variant and size specimens.
- In the app: open Skill Discovery, Canvas (board, inspector, project), Chat Topics (feed and peek on a tablet), Sentry (every tab), State Machines (a decision card with a long option, the graph toolbar), Account Usage rows, and a thread header with Canvas, Branch and Project Actions on. Check that no plugin rule still draws a border, fill, radius or 26–34 px height on a shared Button.
- Light and dark: `default` is `--control-primary`, which differs from Skill Discovery's `--sd-ink` and Sentry's `--ink` fills; check contrast of the label in both.
- Coarse pointer: sizes grow to 32 px (`sm`), 36 px (`default`, `xs`) and 40 px (`lg`). In the thread header slot (`max-h-7`) a 32 px Button overflows the 28 px slot; see [Open questions](#open-questions).
- Forced colours: Button's border and focus ring show; a ghost button shows only its text, like the old quiet ones.
- Keyboard: Tab reaches every button, Return or Space presses it, submit buttons still submit with Return in their field, and Button's focus ring shows instead of the plugin outline.

## Inventory

```inventory
{
  "rules": [
    {"id": "composer-panel-trigger", "tag": "button", "pattern": "data-panel-trigger=", "paths": ["apps/app/src/components/promptbox/ComposerPanels.tsx"], "note": "Use the shared button for the panel toolbar and preserve its focus target."},
    {"id": "composer-mobile-archive", "tag": "button", "pattern": "data-mobile-archive-button=", "paths": ["apps/app/src/components/promptbox/chrome/MobileTwoTapArchiveButton.tsx"], "note": "Keep the two-tap confirmation and touch target when moving to the shared button."},
    {"id": "startup-reload", "pattern": "createElement\\(\"button\"\\)", "paths": ["apps/app/src/main.tsx"], "leave": true, "note": "Reload has to work when startup fails before React mounts. Keep the native button and its reload listener."},
    {"id": "external-embed-gate", "pattern": "createElement\\(\"button\"\\)", "paths": ["plugins/docs/app.tsx"], "leave": true, "note": "Notes returns a DOM node to the editor. Keep the explicit click before creating the external iframe and preserve its sandbox."},
    {"id": "callback-edge", "pattern": "createElement\\(\"button\"\\)", "paths": ["plugins/ask-user-question/src/sidebar/callback-links-dom.ts"], "leave": true, "note": "The sidebar overlay owns these positioned chips outside React. Preserve their edge assignment, focus and click listeners."},
    {"id": "annotation-buttons", "pattern": "part\\(\"button\",", "paths": ["plugins/agent-annotations/page-script.ts"], "leave": true, "note": "The injected annotation UI runs inside the inspected page. The pin and editor actions must work without the app renderer."},
    {"id": "browser-smoke-fixtures", "tag": "button|input", "pattern": "", "paths": ["plugins/browser-automation/smoke.ts", "plugins/browser-automation/smoke-deltas.ts", "plugins/browser-automation/smoke-install.ts", "plugins/browser-automation/smoke-visuals.ts"], "fileTypes": ["ts"], "leave": true, "note": "These controls belong to synthetic pages used to verify browser actions and screenshots. Keep the fixture markup stable."},
    {
      "id": "plugin-button-class",
      "pattern": "\\b(?:sd-button|cnv-button|cnv-header-button|cnv-project-primary-button|cnv-project-quiet-button|ctf-button|ct-tags-add|pa-button|pa-error-button|sentry-primary|sentry-solve|bt-branch-button|stm-tool--text|stm-button|cnv-project-toast-action|ct-more|pa-inline-dismiss|stm-log-new|stm-cause-link|stm-header-status|wd-action|wd-decision|wt-purge|wt-side-back|omnyo-inline-file__execute|cnv-project-chat-target|cnv-project-crumb|cnv-layout-warning|ct-roll-item|ct-empty-new|ct-section-action|ct-finished-toggle|ct-kids ct-meta|ctf-row-act|ctf-pill|stm-triage-chip|stm-state-chip|stm-run-chat|stm-brief-ext-link|stm-brief-pr-link|stm-brief-step|wd-toggle)(?![\\w-])",
      "unless": "querySelector|pa-icon-only|pa-stop|, \\.wt-purge\"|stm-state-chip--none|<ShelfMore\\b",
      "paths": ["plugins", "standalone-plugins"],
      "exclude": ["standalone-plugins/state-machines/src/ui/primitives.tsx"],
      "fileTypes": ["tsx", "ts"],
      "note": "A raw button or link styled by a plugin CSS button class, or a shared Button still carrying State Machines' `stm-button` class. Use Button with the variant and size from the plugin's table. `pa-icon-only` and `pa-stop` are icon-buttons; the `.wt-purge` `closest()` selector strings are listed under sites; the `stm-state-chip--none` span is not a button; the icon-only `ct-kids` chevron in `project-items.tsx` is icon-buttons; `<ShelfMore className=\"ct-more\">` is the `ShelfMore` site's one caller, so its button is counted once, in `feed.tsx`. Canvas' floating `.cnv-project-exit` is left alone (see sites)."
    },
    {
      "id": "plugin-button-css",
      "pattern": "(?:^|[\\s,>(])\\.(?:sd-button|sd-primary|sd-quiet|cnv-button|cnv-header-button|cnv-project-primary-button|cnv-project-quiet-button|ctf-button|ct-tags-add|pa-button|pa-error-button|sentry-primary|sentry-solve|bt-branch-button|stm-button(?:--[a-z]+)?|stm-tool--text|cnv-project-toast-action|ct-more|pa-inline-dismiss|stm-log-new|stm-cause-link|stm-header-status|wd-action|wd-decision|wt-purge|wt-side-back|omnyo-inline-file__execute|wd-decline|cnv-project-chat-target|cnv-project-crumb|cnv-layout-warning|ct-roll-item|ct-empty-new|ct-section-action|ct-finished-toggle|ctf-row-act|ctf-pill|stm-triage-chip(?:--current)?|stm-state-chip|stm-run-chat|stm-brief-ext-link|stm-brief-pr-link|stm-brief-step|wd-toggle)(?![\\w-])[^{]*[{,]\\s*$",
      "unless": "\\.(?:cnv-hud-button|bt-icon-button|pa-stop|pa-icon-only|stm-tool|cnv-tool|wd-refresh|wd-count)(?![\\w-])|:focus-visible|\\b(?:kbd|svg)\\b",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["css"],
      "note": "A selector line for a plugin button class, including State Machines' `.stm-button` restyles. Delete with the last user; lines shared with icon-button classes are counted by icon-buttons, `:focus-visible` lines by focus-rings, `kbd` lines by keycaps, `svg` lines by icons and `.wd-toggle .wd-count` by count-badges."
    },
    {
      "id": "plugin-button-element-css",
      "pattern": "^\\s*(?::where\\(\\.sentry-panel\\) button:where\\(:not\\(\\.sentry-model \\*\\)\\)|:where\\(\\.sd-page, \\.sd-modal-backdrop\\) button|\\.wt-app button|\\.wd-sources button|\\.cnv-sources :where\\(button(?::not\\(\\.cnv-source-item\\))?\\)|\\.ct-need-foot > button|\\.wt-side-popover footer button|\\.stats-dimension-shortcuts button)(?:\\[aria-pressed=\"true\"\\]|:hover(?::not\\(:disabled\\))?|:disabled)?\\s*[{,]\\s*$",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["css"],
      "note": "A rule that styles every button under a plugin root or container. Narrow or delete it in the same change as the buttons under it."
    },
    {
      "id": "stm-local-button",
      "pattern": "<Button\\b",
      "paths": ["standalone-plugins/state-machines/src"],
      "exclude": [
        "standalone-plugins/state-machines/src/ui/primitives.tsx",
        "standalone-plugins/state-machines/src/ui/graph/Canvas.tsx",
        "standalone-plugins/state-machines/src/ui/outline/Outline.tsx"
      ],
      "fileTypes": ["tsx"],
      "note": "A call to State Machines' local `Button` from `primitives.tsx`. Replace with the shared Button using the prop table. `Canvas.tsx` and `Outline.tsx` import the shared one already."
    },
    {
      "id": "account-usage-action-class",
      "pattern": "className=\\{(?:ROW_(?:PRIMARY_|QUIET_)?ACTION_CLASS|BUTTON_CLASS|QUIET_BUTTON_CLASS)\\}|^export const ROW_(?:PRIMARY_|QUIET_)?ACTION_CLASS\\b",
      "paths": ["plugins/account-usage"],
      "fileTypes": ["tsx", "ts"],
      "note": "Button `xs` rebuilt as a class string. `soft`, `default` or `ghost` at `size=\"xs\"`."
    },
    {
      "id": "raw-filled",
      "pattern": "(?=.*\\bpx-[2-9]\\b)(?:\\bbg-(?:primary|foreground|control-primary)(?![\\w/-])[^\"`]*\\btext-(?:primary-foreground|background|control-primary-foreground)\\b)",
      "unless": "rounded-full|<span",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "plugins/theme-preview",
        "plugins/pdf-preview/app.tsx"
      ],
      "note": "A raw button or link with a hand-written primary or ink fill. Use Button (`asChild` for a link). pdf-preview is moved by empty-loading-states."
    },
    {
      "id": "dock-chip-class",
      "tag": "button",
      "pattern": "className=\\{(?:labeled \\? |cn\\()?(?:STAGE_)?CHIP_CLASS_NAME\\b",
      "paths": ["apps/app/src/components/promptbox/dock/NewChatDock.tsx"],
      "note": "A new-chat dock chip drawn with `CHIP_CLASS_NAME`, `STAGE_CHIP_CLASS_NAME` or `MACHINE_ICON_CLASS_NAME`: the New worktree toggle and the Machine and Start in triggers. `variant=\"ghost\"`, default size; `size=\"icon\"` for the unlabeled Machine trigger. Delete the constants with the last user."
    },
    {
      "id": "tasks-trigger-class",
      "tag": "button",
      "pattern": "className=\\{(?:cn\\( ?)?(?:triggerClassName\\b|chipTriggerClass\\()",
      "paths": ["plugins/tasks/views"],
      "note": "A Tasks menu or popover trigger drawn by the caller's class string: `RAIL_ROW_CLASS` or `CHIP_CLASS` through `triggerClassName` in the detail rail, `chipTriggerClass()` in the list filter bar. Rail rows → `variant=\"ghost\" className=\"w-full justify-start\"`; chips → `variant=\"outline\" size=\"xs\"` in the detail, `size=\"sm\"` in the filter bar."
    }
  ],
  "sites": [
    { "file": "standalone-plugins/state-machines/src/ui/primitives.tsx", "symbol": "Button, BUTTON_VARIANTS", "note": "Delete once the `stm-local-button` rule reads none left." },
    { "file": "standalone-plugins/sentry/src/ui/view.tsx", "symbol": "SentryView (16 unclassed and sentry-clear buttons)", "note": "`variant=\"outline\"` (`ghost` for Clear filters, 638), `type=\"button\"`; Start solver (1107) is `type=\"submit\"`. Leave the tab row (402) and project list (473, 488).", "lines": [325, 328, 335, 377, 638, 811, 822, 937, 951, 1012, 1046, 1048, 1089, 1097, 1137, 1169] },
    { "file": "standalone-plugins/sentry/src/ui/investigations.tsx", "symbol": "Investigations Open inbox, Stop run, Retry", "note": "`variant=\"outline\"`, `type=\"button\"`.", "lines": [40, 166, 173] },
    { "file": "standalone-plugins/sentry/src/ui/issue-card.tsx", "symbol": "IssueCard Last chat", "note": "`.sentry-secondary-action` → `variant=\"ghost\" size=\"sm\"`.", "lines": [195] },
    { "file": "standalone-plugins/sentry/src/ui/policy-control.tsx", "symbol": "PolicyControl Save limit", "note": "`variant=\"outline\" type=\"submit\"`. The switch at 30 is switches.", "lines": [70] },
    { "file": "standalone-plugins/sentry/src/ui/project-choices-error.tsx", "symbol": "ProjectChoicesError Retry project choices", "note": "`variant=\"outline\"`.", "lines": [15] },
    { "file": "standalone-plugins/sentry/src/ui/project-setup.tsx", "symbol": "ProjectSetup Find projects, Cancel", "note": "`variant=\"outline\"`.", "lines": [452, 575] },
    { "file": "standalone-plugins/sentry/src/ui/route-editor.tsx", "symbol": "RouteEditor Save route, Cancel", "note": "`type=\"submit\"` and `variant=\"outline\"`; the close × at 112 is icon-buttons.", "lines": [241, 242] },
    { "file": "standalone-plugins/sentry/src/ui/settings-summary.tsx", "symbol": "SentrySettingsSummary Open Sentry", "note": "`variant=\"outline\"`.", "lines": [59] },
    { "file": "standalone-plugins/canvas/components/fullscreen.tsx", "symbol": "focus return (36)", "note": "`querySelector(\".cnv-header-button\")` → a data attribute on the new header Button." },
    { "file": "standalone-plugins/canvas/components/world.tsx", "symbol": "zoom percentage", "note": "`cnv-hud-button min-w-[46px]` → `variant=\"ghost\" size=\"sm\" className=\"min-w-[46px] tabular-nums\"`.", "lines": [1686] },
    { "file": "standalone-plugins/workdesk/views.tsx", "symbol": "SourceLinks", "note": "`.wd-sources button` pill → `variant=\"outline\" size=\"xs\"`.", "lines": [332] },
    {"file": "plugins/push-notifications/chat-notices.tsx", "symbol": "Cycle notices, Quick answer and continue", "lines": [446, 597, 674], "note": "Use the shared buttons pattern."},
    { "file": "apps/app/src/components/thread/ThreadInboxReason.tsx", "symbol": "approve or manual Send", "note": "Attention fill (`bg-attention text-neutral-950`); Button has no attention variant. Left until that open question is answered.", "lines": [595], "leave": true },
    { "file": "apps/app/src/components/ui/managed-preview-link.tsx", "symbol": "Restart", "note": "`variant=\"outline\" size=\"xs\"`.", "lines": [456] },
    { "file": "apps/app/src/components/thread/decision-view/DecisionView.tsx", "symbol": "DecisionHeader Back to chat", "note": "`variant=\"ghost\" size=\"sm\"`, `icon-sm` when narrow.", "lines": [558] },
    { "file": "standalone-plugins/glance/components/card.tsx", "symbol": "NotReadyButton, ArchiveButton", "note": "Raw button with `buttonVariants` or hand classes → one Button per component.", "lines": [442, 533] },
    { "file": "plugins/automations/src/bot-usage.tsx", "symbol": "BotUsagePanel Pause and request stop", "note": "`variant=\"outline\"`.", "lines": [122] },
    { "file": "apps/app/src/components/plugin/management/PluginCatalogInstallControl.tsx", "symbol": "PluginInstallJobControl (44), PluginCatalogInstallControl (153)", "note": "`hover:text-destructive-text`, `text-subtle-foreground`; waits for a quiet destructive variant. The `h-7 … text-xs` is control-heights." },
    { "file": "apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx", "symbol": "TimelineDetailLoadError Retry (1789)", "note": "`border-destructive text-destructive-text` on `outline`; waits for a quiet destructive variant. `h-7` is control-heights." },
    { "file": "plugins/account-pool/app.tsx", "symbol": "AccountDialog Remove (2428)", "note": "`ghost` with `text-destructive-text`; waits for a quiet destructive variant." },
    { "file": "plugins/environment-modal-sandbox/app.tsx", "symbol": "LaunchOptionsSettings image Remove (528)", "note": "Same." },
    { "file": "plugins/workflows/src/app.tsx", "symbol": "WorkflowRunPanelLoaded Stop workflow (1430)", "note": "`outline` with `text-destructive-text`; same." },
    { "file": "standalone-plugins/pursue/app.tsx", "symbol": "GoalDialogContent Cancel goal (250)", "note": "`ghost` with `text-destructive-text hover:bg-destructive/10`; same." },
    { "file": "standalone-plugins/canvas/components/sources.tsx", "symbol": "SourcePanel", "note": "Nine raw buttons styled by `.cnv-sources :where(button…)` → `variant=\"outline\"`. 395 is the `.cnv-source-item` row (list-rows).", "lines": [372, 431, 438, 449, 466, 525, 533, 564, 581] },
    { "file": "standalone-plugins/chat-topics/components/feed.tsx", "symbol": "ShelfMore", "note": "The raw button behind `<ShelfMore className=\"ct-more\">` (`app.tsx:1447`, its one caller); becomes `variant=\"ghost\" size=\"xs\"`, and the caller drops `className`.", "lines": [454] },
    {"file": "standalone-plugins/chat-topics/components/feed.tsx", "symbol": "Wait preview and choices", "note": "Use the shared button and keep the keyboard shortcuts.", "lines": [898, 933, 943, 1048]},
    { "file": "plugins/storage-retention/src/worktrees/app.tsx", "symbol": "row menu shouldOpen (1635, 1824), Split view (1996)", "note": "`closest(\"…, .wt-purge\")` → a data attribute on the purge Button; the Split/Unified toggle → `variant=\"ghost\" size=\"xs\"`.", "lines": [1635, 1824, 1996] },
    { "file": "plugins/storage-retention/src/worktrees/sidebar.tsx", "symbol": "popover footer Worktrees & branches", "note": "`.wt-side-popover footer button` → `variant=\"soft\" size=\"xs\"`, `type=\"button\"`.", "lines": [593] },
    { "file": "apps/app/src/components/secondary-panel/NewTabFileSearch.tsx", "symbol": "ShowMoreToggle", "note": "Raw ghost button → `variant=\"ghost\" size=\"sm\"`.", "lines": [526] },
    {"file": "apps/app/src/components/onboarding/OnboardingViews.tsx", "symbol": "Add folder and choose automation model", "note": "Use the shared button for the folder action and the menu trigger.", "lines": [997, 1462]},
    { "file": "plugins/team-chat/app.tsx", "symbol": "TeamChatPanel Search", "note": "Recessed raw button → `variant=\"soft\"`; the `⌘F` kbd is keycaps.", "lines": [622] },
    { "file": "plugins/team-chat/app.tsx", "symbol": "bookmark chip link", "note": "Recessed `<a>` chip → `<Button asChild variant=\"soft\" size=\"xs\"><a …></Button>`.", "lines": [646] },
    { "file": "plugins/team-chat/app/ChannelTimeline.tsx", "symbol": "reaction pill, thread summary", "note": "Reaction → `variant=\"ghost\" size=\"xs\" aria-pressed={reaction.reactedByMe}`; thread summary → `variant=\"soft\" size=\"sm\"`.", "lines": [742, 773] },
    { "file": "apps/app/src/components/app-update/DesktopUpdatePromptHost.tsx", "symbol": "SidebarDesktopUpdate Install now", "note": "`bg-muted` fill → `variant=\"soft\" size=\"sm\" className=\"mx-2 my-1 min-w-0 shrink-0\"`.", "lines": [143] },
    { "file": "apps/app/src/components/settings/MachinesSettingsSection.tsx", "symbol": "permission limit trigger", "note": "Tinted pill whose warning branch (`bg-warning/15 text-warning-text`) has no Button tone. Left until that open question is answered; then `variant=\"soft\" size=\"xs\"`.", "lines": [292], "leave": true },
    { "file": "apps/app/src/components/dialogs/RemotePathBrowser.tsx", "symbol": "breadcrumb crumb", "note": "→ `variant=\"ghost\" size=\"xs\" className=\"max-w-32\"` with the crumb name in `<span className=\"truncate\">`.", "lines": [573] },
    { "file": "apps/app/src/components/plugin/PluginComposerPopup.tsx", "symbol": "crash fallback Close popup", "note": "Unstyled → `variant=\"outline\" size=\"sm\"`.", "lines": [26] },
    { "file": "apps/app/src/components/promptbox/ComposerStatusTray.tsx", "symbol": "status tray toggle", "note": "→ `variant=\"ghost\"` with `data-state={open ? \"open\" : \"closed\"}`; keep `aria-expanded` and `onMouseDown`.", "lines": [192] },
    { "file": "apps/app/src/components/settings/ShowMoreToggle.tsx", "symbol": "ShowMoreToggle", "note": "→ `variant=\"ghost\" size=\"xs\" className=\"-ml-1 self-start\"`; keep `aria-expanded`.", "lines": [20] },
    { "file": "apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx", "symbol": "drawer Minimize", "note": "→ `variant=\"ghost\"` with the `ChevronDown` icon; keep the `sr-only` label when `headerBadge` is set.", "lines": [324] },
    { "file": "apps/app/src/components/thread/timeline/PreviewActivityRow.tsx", "symbol": "preview Open link", "note": "→ `<Button asChild variant=\"ghost\" size=\"xs\" className=\"ml-auto -mr-1.5\"><a …></Button>`.", "lines": [151] },
    { "file": "apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx", "symbol": "CollapsedDecisionProseRow Show raw, Hide raw", "note": "→ `variant=\"ghost\" size=\"xs\" className=\"shrink-0\"`; keep `aria-expanded`.", "lines": [984, 1012] },
    { "file": "apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx", "symbol": "SelectionActionButton (`SELECTION_ACTION_BUTTON_CLASS`)", "note": "→ `variant=\"ghost\"`, default size; keep the pointer handlers. Delete the constant.", "lines": [76] },
    { "file": "apps/app/src/components/thread/timeline/message-actions.tsx", "symbol": "phone message-action sheet keyboard entry", "note": "→ `variant=\"outline\" size=\"xs\" className=\"sr-only focus:not-sr-only\"`; keep `aria-haspopup`.", "lines": [404] },
    { "file": "plugins/agent-annotations/app.tsx", "symbol": "Retry capture", "note": "`px-2 text-xs` → `variant=\"ghost\" size=\"xs\"`.", "lines": [804] },
    { "file": "plugins/inline-vis/app.tsx", "symbol": "document card Show more footer", "note": "Full-width ghost bar → `variant=\"ghost\" className=\"w-full\"`; keep `aria-expanded`.", "lines": [298] },
    { "file": "plugins/voice-mode/app.tsx", "symbol": "End call (Dismiss in the error phase)", "note": "`rounded border px-2 py-1` → `variant=\"outline\" size=\"sm\"`. Toasts variant C removes the error phase, so only End call is left.", "lines": [318] },
    { "file": "plugins/tasks/views/detail/index.tsx", "symbol": "SubTaskDonut, Sub-task of parent", "note": "Bordered pills → `variant=\"outline\" size=\"xs\"`; the parent title goes in a `truncate` span.", "lines": [64, 604] },
    { "file": "plugins/tasks/views/detail/rail.tsx", "symbol": "DueDateMenu presets, Remove due date", "note": "Hand rows in the popover → `variant=\"ghost\" className=\"w-full justify-between\"` (`justify-start` for Remove).", "lines": [205, 227] },
    { "file": "plugins/tasks/views/list/filter-bar.tsx", "symbol": "Clear filters", "note": "Dashed muted button → `variant=\"ghost\" size=\"sm\"` with the `X` icon.", "lines": [278] },
    { "file": "plugins/tasks/views/list/row.tsx", "symbol": "sub-task expand toggle", "note": "`RAIL_CHIP_CLASS` on a button → `variant=\"outline\" size=\"xs\"`; keep `aria-expanded`.", "lines": [284] },
    { "file": "plugins/tasks/views/work/detail.tsx", "symbol": "Owner trigger", "note": "Hand hover fill → `variant=\"ghost\" size=\"sm\"` inside `PopoverTrigger asChild`.", "lines": [247] },
    { "file": "apps/app/src/components/pickers/ParentThreadPicker.tsx", "symbol": "picker trigger", "note": "→ `variant=\"ghost\" size=\"xs\" className=\"-mx-1 w-fit max-w-full min-w-0\"` inside `PopoverTrigger asChild`.", "lines": [97] },
    { "file": "apps/app/src/components/promptbox/banner/ThreadGoalCard.tsx", "symbol": "goal pill trigger", "note": "Bordered pill → `variant=\"outline\"`, default size, inside `PopoverTrigger asChild`.", "lines": [263] },
    { "file": "apps/app/src/components/thread/timeline/TurnGitPill.tsx", "symbol": "git summary pill (`PILL_CLASS`)", "note": "→ `variant=\"outline\" size=\"xs\"` inside `PopoverTrigger asChild`; delete `PILL_CLASS`.", "lines": [385] },
    { "file": "apps/app/src/views/thread-detail/ThreadDetailHeader.tsx", "symbol": "composer chat details trigger", "note": "→ `variant=\"ghost\" className=\"max-w-48\"` inside `PopoverTrigger asChild`.", "lines": [626] },
    { "file": "standalone-plugins/glance/components/dev-servers.tsx", "symbol": "ServerChip trigger, DevServerChips, ServerHeader", "note": "`chipClass` / `splitChipButtonClass` triggers → `variant=\"ghost\"` (keep `rounded-r-none` when split); the header trigger → `variant=\"ghost\" size=\"sm\"`.", "lines": [211, 408, 1102, 1256] },
    { "file": "standalone-plugins/stats/app.tsx", "symbol": "Explore dimension shortcuts", "note": "`.stats-dimension-shortcuts button` → `variant=\"ghost\" size=\"xs\" aria-pressed={groupBy === dimension}`.", "lines": [504] },
    { "file": "standalone-plugins/workspace-github/app.tsx", "symbol": "repository scope chip", "note": "Ring-bordered chip → `variant=\"outline\" size=\"xs\"` with the `X` icon.", "lines": [1235] },
    { "file": "standalone-plugins/workspace-github/components/inspector.tsx", "symbol": "AgentLinks chips", "note": "Ring-bordered chips → `variant=\"outline\" size=\"xs\"`.", "lines": [484] },
    { "file": "standalone-plugins/workspace-github/components/workbench.tsx", "symbol": "Merge all, sync status trigger", "note": "→ `variant=\"ghost\" size=\"xs\"`; the sync trigger stays in `DropdownMenuTrigger asChild`.", "lines": [866, 1342] },
    { "file": "apps/app/src/components/promptbox/banner/prompt-banner-actions.tsx", "symbol": "PromptBannerActionButton", "note": "Already `buttonVariants({ variant: \"soft\", size: \"xs\" })`; the wrapper only adds `disabled:cursor-not-allowed`.", "lines": [18], "leave": true },
    { "file": "apps/app/src/components/commands/AppCommandShortcutOverlay.tsx", "symbol": "collapsed sheet Show all shortcuts", "note": "A floating restore pill on a `pointer-events-none` overlay layer, like `ScrollToBottomButton`; materials and layers change its glass and z in place.", "lines": [726], "leave": true },
    { "file": "standalone-plugins/canvas/components/project.tsx", "symbol": "`.cnv-project-exit` Exit full screen", "note": "A 30 px pill on the raised material (`--material-raised`, `--shadow-md`) placed `absolute` over the board; no variant draws a floating material, and shadows swaps its shadow in place (`project.css:884`).", "lines": [2930], "leave": true },
    { "file": "apps/app/src/components/ui/scroll-to-bottom-button.tsx", "symbol": "ScrollToBottomButton", "note": "The floating frosted \"Latest\" pill over the transcript; no variant draws a floating material pill. Materials and shadows change its classes.", "lines": [55], "leave": true },
    { "file": "apps/app/src/components/thread/timeline/StickyUserMessage.tsx", "symbol": "Jump to your message strip", "note": "A floating full-width strip with a seam border and float shadow over the transcript; materials, shadows and hover-reveal change it in place.", "lines": [359], "leave": true },
    {"file": "apps/app/src/components/layout/AppPageHeader.tsx", "symbol": "Compact title and scroll target", "note": "The compact header and empty tap target let the reader return to the top.", "lines": [120, 166], "leave": true},
    {"file": "apps/app/src/components/thread/CompactScrollTitle.tsx", "symbol": "Compact scroll-up title tap target", "note": "Floating fade-to-blur chat title over the compact chromeless transcript that scrolls to the top.", "lines": [190], "leave": true},
    { "file": "apps/app/src/components/sidebar/SidebarListHeader.tsx", "symbol": "project switcher title", "note": "A 30 px title-bar control with the chrome radius and 650 weight; control-heights and icon-buttons leave the sidebar header until Button has a chrome size.", "lines": [171], "leave": true },
    { "file": "apps/app/src/components/thread/terminal/TerminalMobileControls.tsx", "symbol": "Key", "note": "A `flex-1` 44 px key of the phone terminal keyboard that keeps the terminal focused on press; no Button size is a stretching key.", "lines": [36], "leave": true },
    { "file": "plugins/account-usage/components/usage-footer.tsx", "symbol": "FooterUsage popover trigger", "note": "Its content is the quota meters, a 64 px column in the rail; no Button size holds a meter column.", "lines": [1314], "leave": true },
    { "file": "plugins/browser-automation/visual-controls.tsx", "symbol": "frozen screenshot hit target", "note": "The whole image is the control: the click position picks a page element.", "lines": [269], "leave": true },
    { "file": "plugins/plugin-api-docs/src/wireframes.tsx", "symbol": "Quick palette, drawer Open and Close", "note": "Imitations on purpose: drawn controls of the wireframes.", "lines": [850, 1065, 1105], "leave": true },
    { "file": "plugins/theme-preview/mock-frame.tsx", "symbol": "Return to conversation preview", "note": "A transparent `absolute inset-0` hit target over the drawn phone in a picture of the app.", "lines": [1505], "leave": true },
    { "file": "plugins/tasks/views/detail/rail.tsx", "symbol": "dashed Edit labels buttons", "note": "Button has no dashed variant; kept until the open question is answered.", "lines": [651, 813], "leave": true },
    { "file": "standalone-plugins/chat-topics/components/feed.tsx", "symbol": "peekRowButton `.ctf-peek-button`", "note": "A touch-only 36 px row affordance with a progress ring that opens the peek sheet, not an action button.", "lines": [607], "leave": true },
    { "file": "standalone-plugins/state-machines/src/ui/graph/Canvas.tsx", "symbol": "graph state node, edge label", "note": "Positioned and sized by the graph layout, with roving focus and drag; their geometry is the drawing.", "lines": [1434, 1798], "leave": true },
    {"file": "apps/app/src/components/onboarding/OnboardingGate.tsx", "symbol": "Retry or continue setup", "lines": [63, 72], "note": "Use the shared buttons pattern."},
    {"file": "apps/app/src/components/sidebar/AppNavRail.tsx", "symbol": "App switcher", "lines": [941], "note": "Keep the dedicated app switcher.", "leave": true},
    {"file": "apps/app/src/components/sidebar/AppNavRail.tsx", "symbol": "Add apps", "lines": [1076], "note": "Use the shared component for this role."},
    {"file": "plugins/inline-vis/interactive-reply.tsx", "symbol": "Reset and toggle source", "lines": [310, 359], "note": "Use the shared buttons pattern."},
    {"file": "standalone-plugins/chat-topics/components/decision-field.tsx", "symbol": "Approve or deny", "lines": [28], "note": "Use the shared buttons pattern."},
    {"file": "standalone-plugins/chat-topics/components/decision-inbox.tsx", "symbol": "Decision and snooze controls", "lines": [202, 437, 459, 476, 484, 499, 509, 524, 564, 568, 674], "note": "Use the shared buttons pattern."},
    {"file": "standalone-plugins/chat-topics/components/inbox-sidebar.tsx", "symbol": "Refresh and archive all", "lines": [107, 147], "note": "Use the shared buttons pattern."}
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**480 matching lines in 98 files** (app 5 · plugins 38 · standalone plugins 437), plus 66 listed by hand.

### `composer-panel-trigger` — 1 elements in 1 files

Use the shared button for the panel toolbar and preserve its focus target.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/ComposerPanels.tsx](../../../apps/app/src/components/promptbox/ComposerPanels.tsx) | 290 |

### `composer-mobile-archive` — 1 elements in 1 files

Keep the two-tap confirmation and touch target when moving to the shared button.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/chrome/MobileTwoTapArchiveButton.tsx](../../../apps/app/src/components/promptbox/chrome/MobileTwoTapArchiveButton.tsx) | 86 |

### `plugin-button-class` — 182 lines in 47 files

A raw button or link styled by a plugin CSS button class, or a shared Button still carrying State Machines' `stm-button` class. Use Button with the variant and size from the plugin's table. `pa-icon-only` and `pa-stop` are icon-buttons; the `.wt-purge` `closest()` selector strings are listed under sites; the `stm-state-chip--none` span is not a button; the icon-only `ct-kids` chevron in `project-items.tsx` is icon-buttons; `<ShelfMore className="ct-more">` is the `ShelfMore` site's one caller, so its button is counted once, in `feed.tsx`. Canvas' floating `.cnv-project-exit` is left alone (see sites).

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | 1755, 1880 |
| [plugins/storage-retention/src/worktrees/sidebar-details.tsx](../../../plugins/storage-retention/src/worktrees/sidebar-details.tsx) | 179 |
| [standalone-plugins/branch-tree/app.tsx](../../../standalone-plugins/branch-tree/app.tsx) | 110 |
| [standalone-plugins/canvas/components/connections.tsx](../../../standalone-plugins/canvas/components/connections.tsx) | 99, 131 |
| [standalone-plugins/canvas/components/editor.tsx](../../../standalone-plugins/canvas/components/editor.tsx) | 109, 337, 347, 615, 633 |
| [standalone-plugins/canvas/components/fullscreen.tsx](../../../standalone-plugins/canvas/components/fullscreen.tsx) | 10 |
| [standalone-plugins/canvas/components/header.tsx](../../../standalone-plugins/canvas/components/header.tsx) | 79 |
| [standalone-plugins/canvas/components/media.tsx](../../../standalone-plugins/canvas/components/media.tsx) | 144 |
| [standalone-plugins/canvas/components/node-inspector.tsx](../../../standalone-plugins/canvas/components/node-inspector.tsx) | 326, 372, 381, 630, 649, 657, 686, 694, 703, 712, 720, 1010, 1016, 1021, 1029 |
| [standalone-plugins/canvas/components/node.tsx](../../../standalone-plugins/canvas/components/node.tsx) | 702 |
| [standalone-plugins/canvas/components/panel.tsx](../../../standalone-plugins/canvas/components/panel.tsx) | 86, 201, 268, 966, 997, 1009 |
| [standalone-plugins/canvas/components/project-chat.tsx](../../../standalone-plugins/canvas/components/project-chat.tsx) | 683, 742 |
| [standalone-plugins/canvas/components/project-entry-points.tsx](../../../standalone-plugins/canvas/components/project-entry-points.tsx) | 539, 546, 560 |
| [standalone-plugins/canvas/components/project-header.tsx](../../../standalone-plugins/canvas/components/project-header.tsx) | 221 |
| [standalone-plugins/canvas/components/project-return.tsx](../../../standalone-plugins/canvas/components/project-return.tsx) | 144, 149 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 2371, 2440, 2473, 3260, 3274, 3342, 3469, 3476, 3528, 3543 |
| [standalone-plugins/canvas/components/world.tsx](../../../standalone-plugins/canvas/components/world.tsx) | 1710 |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | 270, 283, 296, 309, 322, 1543, 1722, 1738 |
| [standalone-plugins/chat-topics/components/answer-card.tsx](../../../standalone-plugins/chat-topics/components/answer-card.tsx) | 87 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 1111, 1136, 1735, 3254, 3259, 3270, 3374, 3413 |
| [standalone-plugins/chat-topics/components/inbox-settings.tsx](../../../standalone-plugins/chat-topics/components/inbox-settings.tsx) | 125 |
| [standalone-plugins/chat-topics/components/project-items.tsx](../../../standalone-plugins/chat-topics/components/project-items.tsx) | 565 |
| [standalone-plugins/chat-topics/components/row-rail.tsx](../../../standalone-plugins/chat-topics/components/row-rail.tsx) | 179 |
| [standalone-plugins/chat-topics/components/tag-settings.tsx](../../../standalone-plugins/chat-topics/components/tag-settings.tsx) | 330 |
| [standalone-plugins/inline-ui/plan-action.tsx](../../../standalone-plugins/inline-ui/plan-action.tsx) | 478, 495, 614, 774 |
| [standalone-plugins/project-actions/bar-view.tsx](../../../standalone-plugins/project-actions/bar-view.tsx) | 244, 248, 400, 406, 417, 483, 619 |
| [standalone-plugins/sentry/src/ui/investigations.tsx](../../../standalone-plugins/sentry/src/ui/investigations.tsx) | 156 |
| [standalone-plugins/sentry/src/ui/issue-card.tsx](../../../standalone-plugins/sentry/src/ui/issue-card.tsx) | 206 |
| [standalone-plugins/sentry/src/ui/project-setup.tsx](../../../standalone-plugins/sentry/src/ui/project-setup.tsx) | 579 |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | 297, 380, 651, 704 |
| [standalone-plugins/skill-discovery/curated-browser.tsx](../../../standalone-plugins/skill-discovery/curated-browser.tsx) | 310, 354, 479, 544 |
| [standalone-plugins/skill-discovery/library-draft.tsx](../../../standalone-plugins/skill-discovery/library-draft.tsx) | 177, 187, 190, 204 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 204, 278, 352, 686, 692, 1772, 1885, 1893, 1908, 2010, 2026, 2046, 2104, 2111, 2162, 2173, 2183, 2201, 2225, 2233, 2241, 2249, 2263, 2271, 2434 |
| [standalone-plugins/skill-discovery/marketplace-page.tsx](../../../standalone-plugins/skill-discovery/marketplace-page.tsx) | 117, 124, 130, 134, 138, 248, 251, 307, 323, 353 |
| [standalone-plugins/skill-discovery/pack-explorer.tsx](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | 676, 679, 686, 692, 702, 711, 721, 729, 735, 738, 1114, 1117, 1134 |
| [standalone-plugins/skill-discovery/prompt-browser.tsx](../../../standalone-plugins/skill-discovery/prompt-browser.tsx) | 184, 298, 307 |
| [standalone-plugins/skill-discovery/skill-inspector.tsx](../../../standalone-plugins/skill-discovery/skill-inspector.tsx) | 356, 363, 398, 417, 424, 446, 454, 470 |
| [standalone-plugins/state-machines/src/ui/attention/CauseSummary.tsx](../../../standalone-plugins/state-machines/src/ui/attention/CauseSummary.tsx) | 113 |
| [standalone-plugins/state-machines/src/ui/attention/TriageDeck.tsx](../../../standalone-plugins/state-machines/src/ui/attention/TriageDeck.tsx) | 549 |
| [standalone-plugins/state-machines/src/ui/graph/Canvas.tsx](../../../standalone-plugins/state-machines/src/ui/graph/Canvas.tsx) | 1553, 1603, 1691 |
| [standalone-plugins/state-machines/src/ui/inspector/TransitionInspector.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/TransitionInspector.tsx) | 232 |
| [standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx](../../../standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx) | 303 |
| [standalone-plugins/state-machines/src/ui/MachinesPanel.tsx](../../../standalone-plugins/state-machines/src/ui/MachinesPanel.tsx) | 109 |
| [standalone-plugins/state-machines/src/ui/outline/Outline.tsx](../../../standalone-plugins/state-machines/src/ui/outline/Outline.tsx) | 336 |
| [standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx) | 726 |
| [standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx](../../../standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx) | 383, 389, 407, 616 |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | 790, 804, 817, 831, 891, 901, 1230 |

### `plugin-button-css` — 140 lines in 16 files

A selector line for a plugin button class, including State Machines' `.stm-button` restyles. Delete with the last user; lines shared with icon-button classes are counted by icon-buttons, `:focus-visible` lines by focus-rings, `kbd` lines by keycaps, `svg` lines by icons and `.wd-toggle .wd-count` by count-badges.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 367, 374, 680, 914, 925 |
| [standalone-plugins/branch-tree/app.css](../../../standalone-plugins/branch-tree/app.css) | 6, 24 |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 216, 230, 237, 245, 251, 258, 673, 778 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 139, 154, 171, 192, 215, 217, 228, 243, 244, 251, 266, 272, 445, 464, 468, 917, 934, 940, 945, 951, 954, 957, 1193, 1390 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 437, 472, 473, 474, 487, 500, 504, 558, 602, 624, 636, 639, 1062, 1071, 1123, 1136, 1251, 1254, 1558, 1574, 1640, 1937, 1955, 1962, 2212, 2218, 2225, 2226, 2231, 2364, 2365, 2366, 2372, 2373, 2385, 2595, 2609 |
| [standalone-plugins/inline-ui/records.css](../../../standalone-plugins/inline-ui/records.css) | 231, 242 |
| [standalone-plugins/project-actions/app.css](../../../standalone-plugins/project-actions/app.css) | 9, 42, 126, 152, 156, 234, 248, 276, 288, 385, 390 |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 108, 113, 116 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 128, 148, 154, 160, 164, 677, 684, 691, 1173, 1209 |
| [standalone-plugins/state-machines/app.css](../../../standalone-plugins/state-machines/app.css) | 12 |
| [standalone-plugins/state-machines/src/styles/attention.css](../../../standalone-plugins/state-machines/src/styles/attention.css) | 144, 174, 235, 250, 254, 260, 264, 269, 331, 336, 382 |
| [standalone-plugins/state-machines/src/styles/chrome.css](../../../standalone-plugins/state-machines/src/styles/chrome.css) | 297, 608, 627, 997, 1080, 1095 |
| [standalone-plugins/state-machines/src/styles/graph.css](../../../standalone-plugins/state-machines/src/styles/graph.css) | 713 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 735, 757 |
| [standalone-plugins/state-machines/src/styles/overview.css](../../../standalone-plugins/state-machines/src/styles/overview.css) | 146, 161, 235, 236, 250, 251, 263, 277, 282 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 253, 264, 644, 662, 881, 892, 899, 906 |

### `plugin-button-element-css` — 12 lines in 5 files

A rule that styles every button under a plugin root or container. Narrow or delete it in the same change as the buttons under it.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 13, 17, 834 |
| [standalone-plugins/canvas/editor.css](../../../standalone-plugins/canvas/editor.css) | 412, 429, 433 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 2818, 2822 |
| [standalone-plugins/stats/app.css](../../../standalone-plugins/stats/app.css) | 326, 334 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 587, 611 |

### `stm-local-button` — 113 lines in 27 files

A call to State Machines' local `Button` from `primitives.tsx`. Replace with the shared Button using the prop table. `Canvas.tsx` and `Outline.tsx` import the shared one already.

| File | Lines |
| --- | --- |
| [standalone-plugins/state-machines/src/ui/attention/AttentionCard.tsx](../../../standalone-plugins/state-machines/src/ui/attention/AttentionCard.tsx) | 75, 212, 275, 303 |
| [standalone-plugins/state-machines/src/ui/attention/CauseSummary.tsx](../../../standalone-plugins/state-machines/src/ui/attention/CauseSummary.tsx) | 37 |
| [standalone-plugins/state-machines/src/ui/attention/DecisionActions.tsx](../../../standalone-plugins/state-machines/src/ui/attention/DecisionActions.tsx) | 156, 181, 233, 245 |
| [standalone-plugins/state-machines/src/ui/attention/RunDecision.tsx](../../../standalone-plugins/state-machines/src/ui/attention/RunDecision.tsx) | 64, 70 |
| [standalone-plugins/state-machines/src/ui/attention/TriageDeck.tsx](../../../standalone-plugins/state-machines/src/ui/attention/TriageDeck.tsx) | 384, 398, 408, 445, 449, 516, 533 |
| [standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx](../../../standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx) | 292, 342 |
| [standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx](../../../standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx) | 325, 336, 370, 390, 401, 423, 514, 517, 544, 547, 625 |
| [standalone-plugins/state-machines/src/ui/editor/PublishDialog.tsx](../../../standalone-plugins/state-machines/src/ui/editor/PublishDialog.tsx) | 157, 160 |
| [standalone-plugins/state-machines/src/ui/inspector/GuardBuilder.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/GuardBuilder.tsx) | 199, 274, 284, 292, 496 |
| [standalone-plugins/state-machines/src/ui/inspector/ModelField.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/ModelField.tsx) | 84, 95, 108 |
| [standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx) | 385, 711, 909, 1015, 1343, 1358, 1487, 1516, 1519 |
| [standalone-plugins/state-machines/src/ui/inspector/TransitionInspector.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/TransitionInspector.tsx) | 163, 190 |
| [standalone-plugins/state-machines/src/ui/instance/InstanceScreen.tsx](../../../standalone-plugins/state-machines/src/ui/instance/InstanceScreen.tsx) | 377, 385, 513 |
| [standalone-plugins/state-machines/src/ui/instance/LiveInspector.tsx](../../../standalone-plugins/state-machines/src/ui/instance/LiveInspector.tsx) | 113, 496, 629 |
| [standalone-plugins/state-machines/src/ui/instance/StartInstanceDialog.tsx](../../../standalone-plugins/state-machines/src/ui/instance/StartInstanceDialog.tsx) | 245, 248 |
| [standalone-plugins/state-machines/src/ui/instance/UpgradeInstanceDialog.tsx](../../../standalone-plugins/state-machines/src/ui/instance/UpgradeInstanceDialog.tsx) | 314, 318, 326 |
| [standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx](../../../standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx) | 293, 349, 466, 559, 579 |
| [standalone-plugins/state-machines/src/ui/MachinesPanel.tsx](../../../standalone-plugins/state-machines/src/ui/MachinesPanel.tsx) | 83 |
| [standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx](../../../standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx) | 139, 150, 157, 164, 218, 221, 271, 274 |
| [standalone-plugins/state-machines/src/ui/run/RunControls.tsx](../../../standalone-plugins/state-machines/src/ui/run/RunControls.tsx) | 60, 78, 103, 116, 129, 145, 148, 182, 185 |
| [standalone-plugins/state-machines/src/ui/screens/MachineHub.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachineHub.tsx) | 35, 71, 75 |
| [standalone-plugins/state-machines/src/ui/screens/MachineList.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachineList.tsx) | 52, 63, 86, 89 |
| [standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx) | 247, 250, 308, 322, 455, 470, 624 |
| [standalone-plugins/state-machines/src/ui/screens/MachineSettings.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachineSettings.tsx) | 56 |
| [standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx](../../../standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx) | 940, 948 |
| [standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx](../../../standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx) | 323, 362, 373, 505, 516, 572, 595 |
| [standalone-plugins/state-machines/src/ui/screens/Versions.tsx](../../../standalone-plugins/state-machines/src/ui/screens/Versions.tsx) | 407, 479, 482 |

### `account-usage-action-class` — 17 lines in 4 files

Button `xs` rebuilt as a class string. `soft`, `default` or `ghost` at `size="xs"`.

| File | Lines |
| --- | --- |
| [plugins/account-usage/components/account-repair.tsx](../../../plugins/account-usage/components/account-repair.tsx) | 385, 394, 429, 436, 457, 472, 525, 603 |
| [plugins/account-usage/components/action-classes.ts](../../../plugins/account-usage/components/action-classes.ts) | 10, 12, 14 |
| [plugins/account-usage/components/reset-credits.tsx](../../../plugins/account-usage/components/reset-credits.tsx) | 249, 287, 301, 309, 329 |
| [plugins/account-usage/components/speed-allowance.tsx](../../../plugins/account-usage/components/speed-allowance.tsx) | 180 |

### `raw-filled` — 5 lines in 4 files

A raw button or link with a hand-written primary or ink fill. Use Button (`asChild` for a link). pdf-preview is moved by empty-loading-states.

| File | Lines |
| --- | --- |
| [apps/app/src/components/AppErrorBoundary.tsx](../../../apps/app/src/components/AppErrorBoundary.tsx) | 70 |
| [plugins/inline-vis/interactive-reply.tsx](../../../plugins/inline-vis/interactive-reply.tsx) | 221 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 1121, 1156 |
| [standalone-plugins/local-voice/app.tsx](../../../standalone-plugins/local-voice/app.tsx) | 247 |

### `dock-chip-class` — 2 elements in 1 files

A new-chat dock chip drawn with `CHIP_CLASS_NAME`, `STAGE_CHIP_CLASS_NAME` or `MACHINE_ICON_CLASS_NAME`: the New worktree toggle and the Machine and Start in triggers. `variant="ghost"`, default size; `size="icon"` for the unlabeled Machine trigger. Delete the constants with the last user.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/dock/NewChatDock.tsx](../../../apps/app/src/components/promptbox/dock/NewChatDock.tsx) | 537, 961 |

### `tasks-trigger-class` — 7 elements in 2 files

A Tasks menu or popover trigger drawn by the caller's class string: `RAIL_ROW_CLASS` or `CHIP_CLASS` through `triggerClassName` in the detail rail, `chipTriggerClass()` in the list filter bar. Rail rows → `variant="ghost" className="w-full justify-start"`; chips → `variant="outline" size="xs"` in the detail, `size="sm"` in the filter bar.

| File | Lines |
| --- | --- |
| [plugins/tasks/views/detail/rail.tsx](../../../plugins/tasks/views/detail/rail.tsx) | 104, 136, 181, 402, 509 |
| [plugins/tasks/views/list/filter-bar.tsx](../../../plugins/tasks/views/list/filter-bar.tsx) | 56, 85 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/state-machines/src/ui/primitives.tsx](../../../standalone-plugins/state-machines/src/ui/primitives.tsx) | `Button, BUTTON_VARIANTS` | Delete once the `stm-local-button` rule reads none left. |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | `SentryView (16 unclassed and sentry-clear buttons)`, lines 325, 328, 335, 377, 638, 811, 822, 937, 951, 1012, 1046, 1048, 1089, 1097, 1137, 1169 | `variant="outline"` (`ghost` for Clear filters, 638), `type="button"`; Start solver (1107) is `type="submit"`. Leave the tab row (402) and project list (473, 488). |
| [standalone-plugins/sentry/src/ui/investigations.tsx](../../../standalone-plugins/sentry/src/ui/investigations.tsx) | `Investigations Open inbox, Stop run, Retry`, lines 40, 166, 173 | `variant="outline"`, `type="button"`. |
| [standalone-plugins/sentry/src/ui/issue-card.tsx](../../../standalone-plugins/sentry/src/ui/issue-card.tsx) | `IssueCard Last chat`, lines 195 | `.sentry-secondary-action` → `variant="ghost" size="sm"`. |
| [standalone-plugins/sentry/src/ui/policy-control.tsx](../../../standalone-plugins/sentry/src/ui/policy-control.tsx) | `PolicyControl Save limit`, lines 70 | `variant="outline" type="submit"`. The switch at 30 is switches. |
| [standalone-plugins/sentry/src/ui/project-choices-error.tsx](../../../standalone-plugins/sentry/src/ui/project-choices-error.tsx) | `ProjectChoicesError Retry project choices`, lines 15 | `variant="outline"`. |
| [standalone-plugins/sentry/src/ui/project-setup.tsx](../../../standalone-plugins/sentry/src/ui/project-setup.tsx) | `ProjectSetup Find projects, Cancel`, lines 452, 575 | `variant="outline"`. |
| [standalone-plugins/sentry/src/ui/route-editor.tsx](../../../standalone-plugins/sentry/src/ui/route-editor.tsx) | `RouteEditor Save route, Cancel`, lines 241, 242 | `type="submit"` and `variant="outline"`; the close × at 112 is icon-buttons. |
| [standalone-plugins/sentry/src/ui/settings-summary.tsx](../../../standalone-plugins/sentry/src/ui/settings-summary.tsx) | `SentrySettingsSummary Open Sentry`, lines 59 | `variant="outline"`. |
| [standalone-plugins/canvas/components/fullscreen.tsx](../../../standalone-plugins/canvas/components/fullscreen.tsx) | `focus return (36)` | `querySelector(".cnv-header-button")` → a data attribute on the new header Button. |
| [standalone-plugins/canvas/components/world.tsx](../../../standalone-plugins/canvas/components/world.tsx) | `zoom percentage`, lines 1686 | `cnv-hud-button min-w-[46px]` → `variant="ghost" size="sm" className="min-w-[46px] tabular-nums"`. |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | `SourceLinks`, lines 332 | `.wd-sources button` pill → `variant="outline" size="xs"`. |
| [plugins/push-notifications/chat-notices.tsx](../../../plugins/push-notifications/chat-notices.tsx) | `Cycle notices, Quick answer and continue`, lines 446, 597, 674 | Use the shared buttons pattern. |
| [apps/app/src/components/ui/managed-preview-link.tsx](../../../apps/app/src/components/ui/managed-preview-link.tsx) | `Restart`, lines 456 | `variant="outline" size="xs"`. |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | `DecisionHeader Back to chat`, lines 558 | `variant="ghost" size="sm"`, `icon-sm` when narrow. |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | `NotReadyButton, ArchiveButton`, lines 442, 533 | Raw button with `buttonVariants` or hand classes → one Button per component. |
| [plugins/automations/src/bot-usage.tsx](../../../plugins/automations/src/bot-usage.tsx) | `BotUsagePanel Pause and request stop`, lines 122 | `variant="outline"`. |
| [apps/app/src/components/plugin/management/PluginCatalogInstallControl.tsx](../../../apps/app/src/components/plugin/management/PluginCatalogInstallControl.tsx) | `PluginInstallJobControl (44), PluginCatalogInstallControl (153)` | `hover:text-destructive-text`, `text-subtle-foreground`; waits for a quiet destructive variant. The `h-7 … text-xs` is control-heights. |
| [apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx) | `TimelineDetailLoadError Retry (1789)` | `border-destructive text-destructive-text` on `outline`; waits for a quiet destructive variant. `h-7` is control-heights. |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | `AccountDialog Remove (2428)` | `ghost` with `text-destructive-text`; waits for a quiet destructive variant. |
| [plugins/environment-modal-sandbox/app.tsx](../../../plugins/environment-modal-sandbox/app.tsx) | `LaunchOptionsSettings image Remove (528)` | Same. |
| [plugins/workflows/src/app.tsx](../../../plugins/workflows/src/app.tsx) | `WorkflowRunPanelLoaded Stop workflow (1430)` | `outline` with `text-destructive-text`; same. |
| [standalone-plugins/pursue/app.tsx](../../../standalone-plugins/pursue/app.tsx) | `GoalDialogContent Cancel goal (250)` | `ghost` with `text-destructive-text hover:bg-destructive/10`; same. |
| [standalone-plugins/canvas/components/sources.tsx](../../../standalone-plugins/canvas/components/sources.tsx) | `SourcePanel`, lines 372, 431, 438, 449, 466, 525, 533, 564, 581 | Nine raw buttons styled by `.cnv-sources :where(button…)` → `variant="outline"`. 395 is the `.cnv-source-item` row (list-rows). |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | `ShelfMore`, lines 454 | The raw button behind `<ShelfMore className="ct-more">` (`app.tsx:1447`, its one caller); becomes `variant="ghost" size="xs"`, and the caller drops `className`. |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | `Wait preview and choices`, lines 898, 933, 943, 1048 | Use the shared button and keep the keyboard shortcuts. |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | `row menu shouldOpen (1635, 1824), Split view (1996)`, lines 1635, 1824, 1996 | `closest("…, .wt-purge")` → a data attribute on the purge Button; the Split/Unified toggle → `variant="ghost" size="xs"`. |
| [plugins/storage-retention/src/worktrees/sidebar.tsx](../../../plugins/storage-retention/src/worktrees/sidebar.tsx) | `popover footer Worktrees & branches`, lines 593 | `.wt-side-popover footer button` → `variant="soft" size="xs"`, `type="button"`. |
| [apps/app/src/components/secondary-panel/NewTabFileSearch.tsx](../../../apps/app/src/components/secondary-panel/NewTabFileSearch.tsx) | `ShowMoreToggle`, lines 526 | Raw ghost button → `variant="ghost" size="sm"`. |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | `Add folder and choose automation model`, lines 997, 1462 | Use the shared button for the folder action and the menu trigger. |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | `TeamChatPanel Search`, lines 622 | Recessed raw button → `variant="soft"`; the `⌘F` kbd is keycaps. |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | `bookmark chip link`, lines 646 | Recessed `<a>` chip → `<Button asChild variant="soft" size="xs"><a …></Button>`. |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | `reaction pill, thread summary`, lines 742, 773 | Reaction → `variant="ghost" size="xs" aria-pressed={reaction.reactedByMe}`; thread summary → `variant="soft" size="sm"`. |
| [apps/app/src/components/app-update/DesktopUpdatePromptHost.tsx](../../../apps/app/src/components/app-update/DesktopUpdatePromptHost.tsx) | `SidebarDesktopUpdate Install now`, lines 143 | `bg-muted` fill → `variant="soft" size="sm" className="mx-2 my-1 min-w-0 shrink-0"`. |
| [apps/app/src/components/dialogs/RemotePathBrowser.tsx](../../../apps/app/src/components/dialogs/RemotePathBrowser.tsx) | `breadcrumb crumb`, lines 573 | → `variant="ghost" size="xs" className="max-w-32"` with the crumb name in `<span className="truncate">`. |
| [apps/app/src/components/plugin/PluginComposerPopup.tsx](../../../apps/app/src/components/plugin/PluginComposerPopup.tsx) | `crash fallback Close popup`, lines 26 | Unstyled → `variant="outline" size="sm"`. |
| [apps/app/src/components/promptbox/ComposerStatusTray.tsx](../../../apps/app/src/components/promptbox/ComposerStatusTray.tsx) | `status tray toggle`, lines 192 | → `variant="ghost"` with `data-state={open ? "open" : "closed"}`; keep `aria-expanded` and `onMouseDown`. |
| [apps/app/src/components/settings/ShowMoreToggle.tsx](../../../apps/app/src/components/settings/ShowMoreToggle.tsx) | `ShowMoreToggle`, lines 20 | → `variant="ghost" size="xs" className="-ml-1 self-start"`; keep `aria-expanded`. |
| [apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx](../../../apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx) | `drawer Minimize`, lines 324 | → `variant="ghost"` with the `ChevronDown` icon; keep the `sr-only` label when `headerBadge` is set. |
| [apps/app/src/components/thread/timeline/PreviewActivityRow.tsx](../../../apps/app/src/components/thread/timeline/PreviewActivityRow.tsx) | `preview Open link`, lines 151 | → `<Button asChild variant="ghost" size="xs" className="ml-auto -mr-1.5"><a …></Button>`. |
| [apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx) | `CollapsedDecisionProseRow Show raw, Hide raw`, lines 984, 1012 | → `variant="ghost" size="xs" className="shrink-0"`; keep `aria-expanded`. |
| [apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx](../../../apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx) | `SelectionActionButton (`SELECTION_ACTION_BUTTON_CLASS`)`, lines 76 | → `variant="ghost"`, default size; keep the pointer handlers. Delete the constant. |
| [apps/app/src/components/thread/timeline/message-actions.tsx](../../../apps/app/src/components/thread/timeline/message-actions.tsx) | `phone message-action sheet keyboard entry`, lines 404 | → `variant="outline" size="xs" className="sr-only focus:not-sr-only"`; keep `aria-haspopup`. |
| [plugins/agent-annotations/app.tsx](../../../plugins/agent-annotations/app.tsx) | `Retry capture`, lines 804 | `px-2 text-xs` → `variant="ghost" size="xs"`. |
| [plugins/inline-vis/app.tsx](../../../plugins/inline-vis/app.tsx) | `document card Show more footer`, lines 298 | Full-width ghost bar → `variant="ghost" className="w-full"`; keep `aria-expanded`. |
| [plugins/voice-mode/app.tsx](../../../plugins/voice-mode/app.tsx) | `End call (Dismiss in the error phase)`, lines 318 | `rounded border px-2 py-1` → `variant="outline" size="sm"`. Toasts variant C removes the error phase, so only End call is left. |
| [plugins/tasks/views/detail/index.tsx](../../../plugins/tasks/views/detail/index.tsx) | `SubTaskDonut, Sub-task of parent`, lines 64, 604 | Bordered pills → `variant="outline" size="xs"`; the parent title goes in a `truncate` span. |
| [plugins/tasks/views/detail/rail.tsx](../../../plugins/tasks/views/detail/rail.tsx) | `DueDateMenu presets, Remove due date`, lines 205, 227 | Hand rows in the popover → `variant="ghost" className="w-full justify-between"` (`justify-start` for Remove). |
| [plugins/tasks/views/list/filter-bar.tsx](../../../plugins/tasks/views/list/filter-bar.tsx) | `Clear filters`, lines 278 | Dashed muted button → `variant="ghost" size="sm"` with the `X` icon. |
| [plugins/tasks/views/list/row.tsx](../../../plugins/tasks/views/list/row.tsx) | `sub-task expand toggle`, lines 284 | `RAIL_CHIP_CLASS` on a button → `variant="outline" size="xs"`; keep `aria-expanded`. |
| [plugins/tasks/views/work/detail.tsx](../../../plugins/tasks/views/work/detail.tsx) | `Owner trigger`, lines 247 | Hand hover fill → `variant="ghost" size="sm"` inside `PopoverTrigger asChild`. |
| [apps/app/src/components/pickers/ParentThreadPicker.tsx](../../../apps/app/src/components/pickers/ParentThreadPicker.tsx) | `picker trigger`, lines 97 | → `variant="ghost" size="xs" className="-mx-1 w-fit max-w-full min-w-0"` inside `PopoverTrigger asChild`. |
| [apps/app/src/components/promptbox/banner/ThreadGoalCard.tsx](../../../apps/app/src/components/promptbox/banner/ThreadGoalCard.tsx) | `goal pill trigger`, lines 263 | Bordered pill → `variant="outline"`, default size, inside `PopoverTrigger asChild`. |
| [apps/app/src/components/thread/timeline/TurnGitPill.tsx](../../../apps/app/src/components/thread/timeline/TurnGitPill.tsx) | `git summary pill (`PILL_CLASS`)`, lines 385 | → `variant="outline" size="xs"` inside `PopoverTrigger asChild`; delete `PILL_CLASS`. |
| [apps/app/src/views/thread-detail/ThreadDetailHeader.tsx](../../../apps/app/src/views/thread-detail/ThreadDetailHeader.tsx) | `composer chat details trigger`, lines 626 | → `variant="ghost" className="max-w-48"` inside `PopoverTrigger asChild`. |
| [standalone-plugins/glance/components/dev-servers.tsx](../../../standalone-plugins/glance/components/dev-servers.tsx) | `ServerChip trigger, DevServerChips, ServerHeader`, lines 211, 408, 1102, 1256 | `chipClass` / `splitChipButtonClass` triggers → `variant="ghost"` (keep `rounded-r-none` when split); the header trigger → `variant="ghost" size="sm"`. |
| [standalone-plugins/stats/app.tsx](../../../standalone-plugins/stats/app.tsx) | `Explore dimension shortcuts`, lines 504 | `.stats-dimension-shortcuts button` → `variant="ghost" size="xs" aria-pressed={groupBy === dimension}`. |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | `repository scope chip`, lines 1235 | Ring-bordered chip → `variant="outline" size="xs"` with the `X` icon. |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | `AgentLinks chips`, lines 484 | Ring-bordered chips → `variant="outline" size="xs"`. |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | `Merge all, sync status trigger`, lines 866, 1342 | → `variant="ghost" size="xs"`; the sync trigger stays in `DropdownMenuTrigger asChild`. |
| [apps/app/src/components/onboarding/OnboardingGate.tsx](../../../apps/app/src/components/onboarding/OnboardingGate.tsx) | `Retry or continue setup`, lines 63, 72 | Use the shared buttons pattern. |
| [apps/app/src/components/sidebar/AppNavRail.tsx](../../../apps/app/src/components/sidebar/AppNavRail.tsx) | `Add apps`, lines 1076 | Use the shared component for this role. |
| [plugins/inline-vis/interactive-reply.tsx](../../../plugins/inline-vis/interactive-reply.tsx) | `Reset and toggle source`, lines 310, 359 | Use the shared buttons pattern. |
| [standalone-plugins/chat-topics/components/decision-field.tsx](../../../standalone-plugins/chat-topics/components/decision-field.tsx) | `Approve or deny`, lines 28 | Use the shared buttons pattern. |
| [standalone-plugins/chat-topics/components/decision-inbox.tsx](../../../standalone-plugins/chat-topics/components/decision-inbox.tsx) | `Decision and snooze controls`, lines 202, 437, 459, 476, 484, 499, 509, 524, 564, 568, 674 | Use the shared buttons pattern. |
| [standalone-plugins/chat-topics/components/inbox-sidebar.tsx](../../../standalone-plugins/chat-topics/components/inbox-sidebar.tsx) | `Refresh and archive all`, lines 107, 147 | Use the shared buttons pattern. |

## Left alone on purpose

16 more sites match this family but stay as they are, for the reason in each rule, plus 19 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `startup-reload` — 1 lines in 1 files

Reload has to work when startup fails before React mounts. Keep the native button and its reload listener.

| File | Lines |
| --- | --- |
| [apps/app/src/main.tsx](../../../apps/app/src/main.tsx) | 15 |

### `external-embed-gate` — 1 lines in 1 files

Notes returns a DOM node to the editor. Keep the explicit click before creating the external iframe and preserve its sandbox.

| File | Lines |
| --- | --- |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 399 |

### `callback-edge` — 0 lines in 0 files

The sidebar overlay owns these positioned chips outside React. Preserve their edge assignment, focus and click listeners.

None.

### `annotation-buttons` — 4 lines in 1 files

The injected annotation UI runs inside the inspected page. The pin and editor actions must work without the app renderer.

| File | Lines |
| --- | --- |
| [plugins/agent-annotations/page-script.ts](../../../plugins/agent-annotations/page-script.ts) | 394, 517, 520, 526 |

### `browser-smoke-fixtures` — 10 elements in 4 files

These controls belong to synthetic pages used to verify browser actions and screenshots. Keep the fixture markup stable.

| File | Lines |
| --- | --- |
| [plugins/browser-automation/smoke-deltas.ts](../../../plugins/browser-automation/smoke-deltas.ts) | 61, 65, 65, 65, 69, 69 |
| [plugins/browser-automation/smoke-install.ts](../../../plugins/browser-automation/smoke-install.ts) | 60 |
| [plugins/browser-automation/smoke-visuals.ts](../../../plugins/browser-automation/smoke-visuals.ts) | 65, 65 |
| [plugins/browser-automation/smoke.ts](../../../plugins/browser-automation/smoke.ts) | 88 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/thread/ThreadInboxReason.tsx](../../../apps/app/src/components/thread/ThreadInboxReason.tsx) | `approve or manual Send`, lines 595 | Attention fill (`bg-attention text-neutral-950`); Button has no attention variant. Left until that open question is answered. |
| [apps/app/src/components/settings/MachinesSettingsSection.tsx](../../../apps/app/src/components/settings/MachinesSettingsSection.tsx) | `permission limit trigger`, lines 292 | Tinted pill whose warning branch (`bg-warning/15 text-warning-text`) has no Button tone. Left until that open question is answered; then `variant="soft" size="xs"`. |
| [apps/app/src/components/promptbox/banner/prompt-banner-actions.tsx](../../../apps/app/src/components/promptbox/banner/prompt-banner-actions.tsx) | `PromptBannerActionButton`, lines 18 | Already `buttonVariants({ variant: "soft", size: "xs" })`; the wrapper only adds `disabled:cursor-not-allowed`. |
| [apps/app/src/components/commands/AppCommandShortcutOverlay.tsx](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) | `collapsed sheet Show all shortcuts`, lines 726 | A floating restore pill on a `pointer-events-none` overlay layer, like `ScrollToBottomButton`; materials and layers change its glass and z in place. |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | ``.cnv-project-exit` Exit full screen`, lines 2930 | A 30 px pill on the raised material (`--material-raised`, `--shadow-md`) placed `absolute` over the board; no variant draws a floating material, and shadows swaps its shadow in place (`project.css:884`). |
| [apps/app/src/components/ui/scroll-to-bottom-button.tsx](../../../apps/app/src/components/ui/scroll-to-bottom-button.tsx) | `ScrollToBottomButton`, lines 55 | The floating frosted "Latest" pill over the transcript; no variant draws a floating material pill. Materials and shadows change its classes. |
| [apps/app/src/components/thread/timeline/StickyUserMessage.tsx](../../../apps/app/src/components/thread/timeline/StickyUserMessage.tsx) | `Jump to your message strip`, lines 359 | A floating full-width strip with a seam border and float shadow over the transcript; materials, shadows and hover-reveal change it in place. |
| [apps/app/src/components/layout/AppPageHeader.tsx](../../../apps/app/src/components/layout/AppPageHeader.tsx) | `Compact title and scroll target`, lines 120, 166 | The compact header and empty tap target let the reader return to the top. |
| [apps/app/src/components/thread/CompactScrollTitle.tsx](../../../apps/app/src/components/thread/CompactScrollTitle.tsx) | `Compact scroll-up title tap target`, lines 190 | Floating fade-to-blur chat title over the compact chromeless transcript that scrolls to the top. |
| [apps/app/src/components/sidebar/SidebarListHeader.tsx](../../../apps/app/src/components/sidebar/SidebarListHeader.tsx) | `project switcher title`, lines 171 | A 30 px title-bar control with the chrome radius and 650 weight; control-heights and icon-buttons leave the sidebar header until Button has a chrome size. |
| [apps/app/src/components/thread/terminal/TerminalMobileControls.tsx](../../../apps/app/src/components/thread/terminal/TerminalMobileControls.tsx) | `Key`, lines 36 | A `flex-1` 44 px key of the phone terminal keyboard that keeps the terminal focused on press; no Button size is a stretching key. |
| [plugins/account-usage/components/usage-footer.tsx](../../../plugins/account-usage/components/usage-footer.tsx) | `FooterUsage popover trigger`, lines 1314 | Its content is the quota meters, a 64 px column in the rail; no Button size holds a meter column. |
| [plugins/browser-automation/visual-controls.tsx](../../../plugins/browser-automation/visual-controls.tsx) | `frozen screenshot hit target`, lines 269 | The whole image is the control: the click position picks a page element. |
| [plugins/plugin-api-docs/src/wireframes.tsx](../../../plugins/plugin-api-docs/src/wireframes.tsx) | `Quick palette, drawer Open and Close`, lines 850, 1065, 1105 | Imitations on purpose: drawn controls of the wireframes. |
| [plugins/theme-preview/mock-frame.tsx](../../../plugins/theme-preview/mock-frame.tsx) | `Return to conversation preview`, lines 1505 | A transparent `absolute inset-0` hit target over the drawn phone in a picture of the app. |
| [plugins/tasks/views/detail/rail.tsx](../../../plugins/tasks/views/detail/rail.tsx) | `dashed Edit labels buttons`, lines 651, 813 | Button has no dashed variant; kept until the open question is answered. |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | `peekRowButton `.ctf-peek-button``, lines 607 | A touch-only 36 px row affordance with a progress ring that opens the peek sheet, not an action button. |
| [standalone-plugins/state-machines/src/ui/graph/Canvas.tsx](../../../standalone-plugins/state-machines/src/ui/graph/Canvas.tsx) | `graph state node, edge label`, lines 1434, 1798 | Positioned and sized by the graph layout, with roving focus and drag; their geometry is the drawing. |
| [apps/app/src/components/sidebar/AppNavRail.tsx](../../../apps/app/src/components/sidebar/AppNavRail.tsx) | `App switcher`, lines 941 | Keep the dedicated app switcher. |

<!-- inventory:end -->

## Open questions

- **Owner:** Button has no quiet destructive look (red text on `ghost` or `outline`; `button.tsx:13` lists the variants). Seven text Buttons build one with `className` (variant G), Project Actions' Force quit uses `.pa-danger` (`standalone-plugins/project-actions/bar-view.tsx:256`), and [icon-buttons](icon-buttons.md) has the same question for trash icons. Add a variant, or make them plain `ghost` and leave the red to a [Confirmation](../components/confirm-delete-dialog.md)? **Until decided:** leave these eight sites as they are; never turn them into the filled `destructive` variant.
- **Owner:** `ThreadInboxReason.tsx:565` fills its Send button with `--attention`, and `MachinesSettingsSection.tsx:292` tints its permission-limit pill with `bg-warning/15 text-warning-text` when the limit is a warning; Button has no attention or warning variant and `theme.css` has no `--attention-foreground` ([raw-colors](raw-colors.md) asks for the token). Should Button get one? **Until decided:** leave the Send button and the permission-limit pill as they are.
- **Owner:** Sentry's `.sentry-solve` (Solve all, Start solver) is tinted with the plugin's accent (`standalone-plugins/sentry/src/ui/style.css:116`), which Button's rules forbid through `className`. Plain `outline`, or the surface's one `default`? **Until decided:** use `variant="outline"` as the Sentry table says; the tint goes.
- The thread header slot is `max-h-7` (28 px, `PluginThreadHeaderActions.tsx:36`), but the host sets `isCompactViewport` from a coarse pointer (`:41`), where `sm` and `icon-sm` are 32 px; the SDK says Omnyo's own header controls grow to touch size there (`packages/plugin-sdk/src/app-contract.ts:289`). **Until decided:** use `size="sm"`, or `size="icon-sm"` when `isCompactViewport`, as the thread header table says; do not shrink the Button with `className` and do not edit the host slot in a migration commit.
- Only `ghost` styles `aria-pressed` and `data-state="open"` (`button.tsx:19`), and no variant styles `aria-expanded`, so Canvas' "Add a chat's board" (`standalone-plugins/canvas/components/project.tsx:3254`) would lose the open fill `project.css:258` gives it. **Until decided:** use `variant="ghost"`, keep `aria-expanded={picker}`, and add `data-state={picker ? "open" : "closed"}`, as a Radix `CollapsibleTrigger` would set.
- **Owner:** Tasks draws two dashed "+" buttons in the detail rail: "Edit labels" with the title "Add or remove labels" (`plugins/tasks/views/detail/rail.tsx:635`) and a second "Edit labels" (`:795`). Both are `rounded-md border border-dashed border-border … hover:border-input`; the second has no focus ring. `Button` has no dashed variant (`button.tsx:13`); the inventory lists them as left alone. Should `Button` get one, or should they become `variant="ghost" size="xs"` with a `Plus` icon? **Until decided:** leave the look, and add `FOCUS_RING_CLASS` to the button at `:795`.
