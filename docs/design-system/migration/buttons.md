# Buttons

Plugin CSS button classes, local button wrappers and raw buttons with a hand-written fill or border move onto the shared Button. Target: [Button](../components/button.md).

Most of this family is in plugins. Many draw their own buttons from CSS (Skill Discovery `.sd-button`, Canvas `.cnv-button`, Chat Topics `.ctf-button`, Project Actions `.pa-button`, Branch Tree `.bt-branch-button`, Workdesk `.wd-action`, Storage's `.wt-purge`, Inline UI's plan button, Sentry's element rule), State Machines wraps Button to rename its variants and restyle it, and Account Usage rebuilds Button `xs` as class strings. The app and bundled plugins add a handful of raw buttons with a hand-written fill and a few Buttons recoloured red.

Ownership. The more specific family owns a site; this page does not count it:

| Site | Owner |
| --- | --- |
| A button whose only child is an icon or a `×` (`.pa-icon-only`, `.pa-stop`, `.cnv-hud-button` arrows, `.stm-tool`, `.sd-icon-button`, `.bt-icon-button`) | [icon-buttons](icon-buttons.md) |
| A button drawn as underlined text (`.sd-link-button`, `.stm-link`, `.stm-text-button`) | [link-buttons](link-buttons.md) |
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
| A. Plugin CSS button class | `<button type="button" className="sd-button sd-primary" disabled={!writeReady} onClick={…}>New subcollection</button>` over `.sd-button { min-height: 30px; padding: 4px 9px; border: 1px solid var(--sd-line); border-radius: 7px; font-weight: 550 }` | `skill-discovery` (`.sd-button`, `.sd-primary`, `.sd-quiet`, `.sd-danger`, `.sd-back`), `canvas` (`.cnv-button`, `.cnv-header-button`, `.cnv-project-primary-button`, `.cnv-project-quiet-button`, `.cnv-project-toast-action`), `chat-topics` (`.ctf-button`, `.ct-tags-add`, `.ct-more`), `project-actions` (`.pa-button`, `.pa-error-button`, `.pa-inline-dismiss`), `branch-tree` (`.bt-branch-button`), `sentry` (`.sentry-primary`, `.sentry-solve`), `state-machines` (`.stm-tool--text`, `.stm-log-new`, `.stm-cause-link`, `.stm-header-status`), `workdesk` (`.wd-action`, `.wd-decision`), `storage-retention` worktrees (`.wt-purge`), `inline-ui` (`.omnyo-inline-file__execute`) |
| B. A rule that styles every `button` under a plugin root or container | `:where(.sentry-panel) button:where(:not(.sentry-model *)) { padding: 7px 11px; min-height: 34px; border: 1px solid var(--sentry-line); border-radius: 7px; background: var(--sentry-soft) }` | `sentry/src/ui/style.css:88` (with `:hover` 101, `:disabled` 104), `skill-discovery/app.css:53`, `:57`, `storage-retention/src/worktrees/style.css:13`, `:17`, `:840` (`.wt-side-popover footer button`), `workdesk/app.css:584`, `:608`, `canvas/editor.css:412`, `:429`, `:433` (`.cnv-sources :where(button:not(.cnv-source-item))`, nine buttons in `components/sources.tsx`), and `chat-topics/app.css:2855`, `:2859` (`.ct-need-foot > button`, which recolours two shared ghost Buttons) |
| C. A local wrapper over Button | `<Button variant="primary" icon="Play" onClick={onStartNew} disabledReason={blockedReason(instance)}>Start new instance</Button>` from `../primitives.js` | `standalone-plugins/state-machines/src/ui/primitives.tsx:61`, used 100 times in 25 files |
| D. Button rebuilt as a class string | `ROW_ACTION_CLASS = "inline-flex h-5 … px-2 text-2xs … font-medium … pointer-coarse:h-8 … bg-state-hover text-sidebar-foreground hover:bg-state-active"` | `plugins/account-usage/components/action-classes.ts` (3 constants, 12 uses in `reset-credits.tsx`, `account-repair.tsx`, `speed-allowance.tsx`) |
| E. Raw button or link with a hand-written fill | `<button type="button" className="mt-4 w-full cursor-pointer rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground">Reload Omnyo</button>` | `apps/app/src/components/AppErrorBoundary.tsx:70`, `plugins/team-chat/app/SlackImportView.tsx:1114`, `:1149` (two `<a>`), `standalone-plugins/local-voice/app.tsx:247` (`bg-foreground text-background`) |
| F. Raw outlined or ghost text button | `className="relative inline-flex items-center gap-1 h-5 px-1.5 rounded-md border border-border bg-background text-xs font-medium …"` | `apps/app/src/components/ui/managed-preview-link.tsx:456`, `DecisionView.tsx:443`, `glance/components/card.tsx` 442, 533, `automations/src/bot-usage.tsx:122`, `push-notifications/chat-notices.tsx` (`CHOICE`, `PRIMARY_CHOICE`), `ThreadInboxReason.tsx:565` (attention fill), `workdesk/views.tsx:332`, `canvas/components/world.tsx:1673` (zoom percentage) |
| G. A Button recoloured red with `className` | `<Button size="sm" variant="ghost" className="text-destructive-text" onClick={() => act("remove")}>Remove</Button>` | `plugins/account-pool/app.tsx:2428`, `environment-modal-sandbox/app.tsx:528`, `workflows/src/app.tsx:1430`, `pursue/app.tsx:250`, `ThreadTimelineRows.tsx:1789`, `PluginCatalogInstallControl.tsx` 44, 153 |

Variant A in numbers: 156 lines in 39 files use one of the classes (two of them shared Buttons that still carry `stm-button`); 90 selector lines in 13 stylesheets define them. Sentry has 27 more action buttons that the class rule cannot see (no class, `.sentry-clear` or `.sentry-secondary-action`); they take their look from variant B and are listed by hand.

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app/src`, `packages/*` | `import { Button } from "@omnyo/shared-ui/button";` |
| `plugins/*` | `import { Button } from "@/components/ui/button";` in the forkable plugins of `scripts/forkable-plugins.json` (here `automations`, `account-pool`, `environment-modal-sandbox`, `workflows`, `push-notifications`, `pdf-preview`). `account-usage` and `team-chat` are not forkable and import `@omnyo/shared-ui/<module>`; follow the file's other shared imports. |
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

### E. Raw fill

| Site | Becomes |
| --- | --- |
| `apps/app/src/components/AppErrorBoundary.tsx:70` Reload Omnyo | `<Button type="button" size="lg" className="mt-4 w-full" onClick={…}>`. The file imports only React today; `@omnyo/shared-ui/button` is a plain component. `AppErrorBoundary.test.tsx:51` reads the button's text and keeps passing |
| `plugins/team-chat/app/SlackImportView.tsx:1114` Download ZIP, `:1149` Open Slack Export Page (`<a>`) | `<Button asChild><a href={…} download={…}>…</a></Button>`; keep `target` and `rel` on the second. The `h-8` and `h-9` become the 28 px default |
| `standalone-plugins/local-voice/app.tsx:247` download action | `<Button type="button" className="shrink-0" disabled={…} onClick={…}>`; its fill moves from `bg-foreground` to `bg-control-primary`. Needs the dependency below |

### pdf-preview, local-voice and inline-ui need setup first

None of them can import Button today.

- `plugins/pdf-preview` (forkable): add `"@omnyo/shared-ui": "workspace:*"` to `dependencies`, `"paths": { "@/*": ["../../packages/shared-ui/src/*"] }` to `tsconfig.json`, and `resolve: { tsconfigPaths: true }` to `vitest.config.ts`, as `plugins/keep-awake` has. It uses the SDK's `experimental_Icon`, so it needs no `@/components/ui/icon` path. Then `import { Button } from "@/components/ui/button";`.
- `standalone-plugins/local-voice` and `standalone-plugins/inline-ui`: add `"@omnyo/shared-ui": "workspace:*"` to `dependencies`, as `glance`, `branch-tree`, `project-actions` and `stats` have. Inline UI draws its blocks inside chat messages, where bundled plugins already draw shared components (the Workflows and Browser automation preview cards). `omnyo plugin build` bundles each shared-ui module a plugin imports and compiles the Tailwind classes in it (`packages/plugin-build/src/build-plugin-app.ts:517-538`), so a Button keeps its look in a plan card. Inline UI's own CSS stays under its `data-omnyo-inline-ui` root (`inline-ui/AGENTS.md`); its agent-written blocks (charts, comparisons, callouts) are content, and each family page says whether they move. See [Migration, When a package cannot import shared-ui yet](README.md#when-a-package-cannot-import-shared-ui-yet).
- Then `node scripts/build-queue.mjs --label buttons -- pnpm install` to link the workspace package.

### F. Raw outlined and ghost text buttons

| Site | Becomes | Note |
| --- | --- | --- |
| `apps/app/src/components/ui/managed-preview-link.tsx:456` Restart | `variant="outline" size="xs"` | Keeps `aria-disabled` and the `if (starting) return` guard; Button does not style `aria-disabled` (see [Button](../components/button.md#open-questions)). The spinner swap is [spinners](spinners.md) |
| `apps/app/src/components/thread/decision-view/DecisionView.tsx:443` Back to chat | `variant="ghost" size="sm"`, `size="icon-sm"` when `narrow` | Keep `aria-keyshortcuts` and `MACOS_WINDOW_NO_DRAG_CLASS` in `className`. The `esc` hint is [keycaps](keycaps.md) |
| `standalone-plugins/glance/components/card.tsx` `NotReadyButton` (442), `ArchiveButton` (533) | One `Button` per component: quiet → `variant="ghost" size="xs"` (Not ready) and `size="xs"` (Archive), as the `buttonVariants` calls already say; otherwise `variant="outline"` (28 px), `size="icon"` when `compact` shows only the icon | Today the quiet branch spreads `buttonVariants` on a raw `<button>` and the other branch writes `h-7 … border … text-xs` by hand. The `title`s are [tooltips](tooltips.md) |
| `plugins/automations/src/bot-usage.tsx:122` Pause and request stop | `variant="outline"` | The `pointer-coarse:min-h-11` is [touch-targets](touch-targets.md) |
| `plugins/push-notifications/chat-notices.tsx` `CHOICE` (Answer here, `:501`), `PRIMARY_CHOICE` (Continue, `:604`), `quickAnswerClassName` (`:526`) | `variant="outline" size="sm"`, `size="sm"` (default variant), and per option `recommended ? default : outline` | Stacked quick answers wrap long labels: add the wrapping classes from [touch-targets](touch-targets.md) and `w-full justify-start text-left`. Keep `pointer-events-auto`, which `CHOICE_BASE` sets today. Delete `CHOICE_BASE`, `CHOICE_TONE`, `PRIMARY_CHOICE_TONE` and the layout constants |
| `apps/app/src/components/secondary-panel/NewTabFileSearch.tsx:520` `ShowMoreToggle` | `variant="ghost" size="sm"` | Keep `data-panel-new-tab-item` and `aria-expanded`. The chevron's rotation stays on the icon |
| `apps/app/src/components/onboarding/OnboardingViews.tsx:986` Add a folder that isn't listed | `variant="ghost" size="sm"` | Keep `-ml-2 self-start` for placement. Its `text-muted-foreground` goes |
| `plugins/team-chat/app.tsx:620` Search | `variant="soft"`, default size | The recessed well (`bg-surface-recessed`, `WELL_INSET_CLASS`) goes. The label hides below `@md`, so keep `aria-label`. The `⌘F` hint is [keycaps](keycaps.md) |
| `plugins/storage-retention/src/worktrees/app.tsx:1996` Split view / Unified view | `<Button type="button" variant="ghost" size="xs">` | Unstyled today apart from `.wt-app button`; it has no `type` |

### G. Red text on a quiet Button

These set `text-destructive-text` (and sometimes `border-destructive` or `hover:bg-destructive/10`) on a `ghost` or `outline` Button, which Button's rules forbid. They wait for an answer in [Open questions](#open-questions). Until then leave them; do not turn them into the filled `destructive` variant, which is for confirming in a [Confirmation](../components/confirm-delete-dialog.md).

### When Button lacks what a site needs

| Need | Sites | Until it exists |
| --- | --- | --- |
| A quiet destructive button (red text, no fill) | Variant G (7), Project Actions `pa-danger` Force quit | Leave the site |
| An attention fill | `ThreadInboxReason.tsx:565` Send (`bg-attention text-neutral-950`, `xs` sizes by hand) | Leave the site; its text colour is [raw-colors](raw-colors.md) |
| An accent tint | Sentry `.sentry-solve` | `variant="outline"` |
| An open state on `outline` or for `aria-expanded` | Canvas Add a chat's board | `variant="ghost"`, keep `aria-expanded`, and add `data-state={picker ? "open" : "closed"}`; see [Open questions](#open-questions) |

The [playbook](README.md#when-the-target-is-missing-something) says to add a missing variant to `button.tsx` with its catalog page first, then migrate.

### Delete the plugin CSS

Delete each selector line the `plugin-button-css` rule lists, with the declarations under it, once no markup uses the class. Where a line lists classes from other families (`skill-discovery/app.css:128` shares its block with `.sd-icon-button` and `.sd-link-button`; `chat-topics/app.css:388` and `:389` share theirs with rows), remove only this page's class from the list.

## Leave alone

| Site | Why |
| --- | --- |
| `buttonVariants` on a link component: `ThreadInboxReason.tsx:555` (`RouteAnchor`), `glance/components/dev-servers.tsx:392` (`UrlLink`) | The documented use: a link that looks like a button where Button cannot be the element |
| `apps/app/src/components/promptbox/banner/prompt-banner-actions.tsx` `PromptBannerActionButton` | Already `buttonVariants({ variant: "soft", size: "xs" })`; a forwardRef wrapper that only adds `disabled:cursor-not-allowed` |
| Wrappers that add behaviour and render a shared Button: `ItemShareButton`, `ShareButton`, `CloseCardButton`, `InspectorBackButton`, `AgentButton`, `RefreshTasksButton`, `OpenInTasksButton`, `HomeChatButton`, `StopRunButton`, `PersonActionButton`, `RetryButton` (account-usage) | They hold state or data fetching, not a look. Their inner raw buttons, if any, are counted above |
| `plugins/team-chat/app/ChannelPaneButton.tsx` | An unstyled wrapper that makes rows draggable into panes; the rows are [list-rows](list-rows.md) |
| `apps/app/src/components/ui/split-button.tsx` and hand-joined pairs (`rounded-r-none`, `rounded-l-none`: `plugins/git/PullRequestCard.tsx:99`, `plugins/tasks/views/detail/threads.tsx:358`) | `className` may fit two Buttons together; plugins cannot import the app's `SplitButton` (see [Button](../components/button.md#open-questions)) |
| `chat-topics/components/feed.tsx:593` `.ctf-peek-button` | A touch-only 36 px row affordance with a progress ring, not an action button |
| `plugins/plugin-api-docs/src/wireframes.tsx`, `plugins/theme-preview/*` | Imitations on purpose |
| `packages/plugin-sdk/src/testing/app.tsx` | Test harness |
| `standalone-plugins/report-bug/app.tsx` capture tiles (884, 896, 963) | Attachment tiles: [attachments](attachments.md) |
| `.stats-page button` (`stats/app.css:24`, `:27`) | Only a colour transition and a default cursor when disabled; Stats' buttons are tabs and chips owned by other families |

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
    {
      "id": "plugin-button-class",
      "pattern": "\\b(?:sd-button|cnv-button|cnv-header-button|cnv-project-primary-button|cnv-project-quiet-button|ctf-button|ct-tags-add|pa-button|pa-error-button|sentry-primary|sentry-solve|bt-branch-button|stm-tool--text|stm-button|cnv-project-toast-action|ct-more|pa-inline-dismiss|stm-log-new|stm-cause-link|stm-header-status|wd-action|wd-decision|wt-purge|wt-side-back|omnyo-inline-file__execute)(?![\\w-])",
      "unless": "querySelector|pa-icon-only|pa-stop|, \\.wt-purge\"",
      "paths": ["plugins", "standalone-plugins"],
      "exclude": ["standalone-plugins/state-machines/src/ui/primitives.tsx"],
      "fileTypes": ["tsx", "ts"],
      "note": "A raw button styled by a plugin CSS button class, or a shared Button still carrying State Machines' `stm-button` class. Use Button with the variant and size from the plugin's table. `pa-icon-only` and `pa-stop` are icon-buttons; the `.wt-purge` `closest()` selector strings are listed under sites."
    },
    {
      "id": "plugin-button-css",
      "pattern": "(?:^|[\\s,>(])\\.(?:sd-button|sd-primary|sd-quiet|cnv-button|cnv-header-button|cnv-project-primary-button|cnv-project-quiet-button|ctf-button|ct-tags-add|pa-button|pa-error-button|sentry-primary|sentry-solve|bt-branch-button|stm-button(?:--[a-z]+)?|stm-tool--text|cnv-project-toast-action|ct-more|pa-inline-dismiss|stm-log-new|stm-cause-link|stm-header-status|wd-action|wd-decision|wt-purge|wt-side-back|omnyo-inline-file__execute|wd-decline)(?![\\w-])[^{]*[{,]\\s*$",
      "unless": "\\.(?:cnv-hud-button|bt-icon-button|pa-stop|pa-icon-only|stm-tool|cnv-tool)(?![\\w-])|:focus-visible|\\b(?:kbd|svg)\\b",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["css"],
      "note": "A selector line for a plugin button class, including State Machines' `.stm-button` restyles. Delete with the last user; lines shared with icon-button classes are counted by icon-buttons, `:focus-visible` lines by focus-rings, `kbd` lines by keycaps and `svg` lines by icons."
    },
    {
      "id": "plugin-button-element-css",
      "pattern": "^\\s*(?::where\\(\\.sentry-panel\\) button:where\\(:not\\(\\.sentry-model \\*\\)\\)|:where\\(\\.sd-page, \\.sd-modal-backdrop\\) button|\\.wt-app button|\\.wd-sources button|\\.cnv-sources :where\\(button(?::not\\(\\.cnv-source-item\\))?\\)|\\.ct-need-foot > button|\\.wt-side-popover footer button)(?::hover(?::not\\(:disabled\\))?|:disabled)?\\s*[{,]\\s*$",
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
    }
  ],
  "sites": [
    { "file": "standalone-plugins/state-machines/src/ui/primitives.tsx", "symbol": "Button, BUTTON_VARIANTS", "note": "Delete once the `stm-local-button` rule reads none left." },
    { "file": "standalone-plugins/sentry/src/ui/view.tsx", "symbol": "SentryView (16 unclassed and sentry-clear buttons)", "note": "`variant=\"outline\"` (`ghost` for Clear filters), `type=\"button\"`; Start solver (1107) is `type=\"submit\"`. Leave the tab row (402) and project list (473, 488)." },
    { "file": "standalone-plugins/sentry/src/ui/investigations.tsx", "symbol": "Investigations (40, 166, 173)", "note": "Open inbox, Stop run, Retry → `variant=\"outline\"`, `type=\"button\"`." },
    { "file": "standalone-plugins/sentry/src/ui/issue-card.tsx", "symbol": "IssueCard Last chat (195)", "note": "`.sentry-secondary-action` → `variant=\"ghost\" size=\"sm\"`." },
    { "file": "standalone-plugins/sentry/src/ui/policy-control.tsx", "symbol": "PolicyControl Save limit (72)", "note": "`variant=\"outline\" type=\"submit\"`. The switch at 30 is switches." },
    { "file": "standalone-plugins/sentry/src/ui/project-choices-error.tsx", "symbol": "ProjectChoicesError Retry project choices (15)", "note": "`variant=\"outline\"`." },
    { "file": "standalone-plugins/sentry/src/ui/project-setup.tsx", "symbol": "ProjectSetup Find projects (439), Cancel (562)", "note": "`variant=\"outline\"`." },
    { "file": "standalone-plugins/sentry/src/ui/route-editor.tsx", "symbol": "RouteEditor Save route (241), Cancel (242)", "note": "`type=\"submit\"` and `variant=\"outline\"`; the close × at 112 is icon-buttons." },
    { "file": "standalone-plugins/sentry/src/ui/settings-summary.tsx", "symbol": "SentrySettingsSummary Open Sentry (59)", "note": "`variant=\"outline\"`." },
    { "file": "standalone-plugins/canvas/components/fullscreen.tsx", "symbol": "focus return (36)", "note": "`querySelector(\".cnv-header-button\")` → a data attribute on the new header Button." },
    { "file": "standalone-plugins/canvas/components/world.tsx", "symbol": "zoom percentage (1673)", "note": "`cnv-hud-button min-w-[46px]` → `variant=\"ghost\" size=\"sm\" className=\"min-w-[46px] tabular-nums\"`." },
    { "file": "standalone-plugins/workdesk/views.tsx", "symbol": "SourceLinks (332)", "note": "`.wd-sources button` pill → `variant=\"outline\" size=\"xs\"`." },
    { "file": "plugins/push-notifications/chat-notices.tsx", "symbol": "CHOICE, PRIMARY_CHOICE, quickAnswerClassName", "note": "`outline` / `default` at `size=\"sm\"`; stacked answers wrap." },
    { "file": "apps/app/src/components/thread/ThreadInboxReason.tsx", "symbol": "approve or manual Send (565)", "note": "Attention fill; waits for a Button variant." },
    { "file": "apps/app/src/components/ui/managed-preview-link.tsx", "symbol": "Restart (456)", "note": "`variant=\"outline\" size=\"xs\"`." },
    { "file": "apps/app/src/components/thread/decision-view/DecisionView.tsx", "symbol": "DecisionHeader Back to chat (443)", "note": "`variant=\"ghost\" size=\"sm\"`, `icon-sm` when narrow." },
    { "file": "standalone-plugins/glance/components/card.tsx", "symbol": "NotReadyButton (442), ArchiveButton (533)", "note": "Raw button with `buttonVariants` or hand classes → one Button per component." },
    { "file": "plugins/automations/src/bot-usage.tsx", "symbol": "BotUsagePanel Pause and request stop (122)", "note": "`variant=\"outline\"`." },
    { "file": "apps/app/src/components/plugin/management/PluginCatalogInstallControl.tsx", "symbol": "PluginInstallJobControl (44), PluginCatalogInstallControl (153)", "note": "`hover:text-destructive-text`, `text-subtle-foreground`; waits for a quiet destructive variant. The `h-7 … text-xs` is control-heights." },
    { "file": "apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx", "symbol": "TimelineDetailLoadError Retry (1789)", "note": "`border-destructive text-destructive-text` on `outline`; waits for a quiet destructive variant. `h-7` is control-heights." },
    { "file": "plugins/account-pool/app.tsx", "symbol": "AccountDialog Remove (2428)", "note": "`ghost` with `text-destructive-text`; waits for a quiet destructive variant." },
    { "file": "plugins/environment-modal-sandbox/app.tsx", "symbol": "LaunchOptionsSettings image Remove (528)", "note": "Same." },
    { "file": "plugins/workflows/src/app.tsx", "symbol": "WorkflowRunPanelLoaded Stop workflow (1430)", "note": "`outline` with `text-destructive-text`; same." },
    { "file": "standalone-plugins/pursue/app.tsx", "symbol": "GoalDialogContent Cancel goal (250)", "note": "`ghost` with `text-destructive-text hover:bg-destructive/10`; same." },
    { "file": "standalone-plugins/canvas/components/sources.tsx", "symbol": "SourcePanel (372, 431, 438, 449, 466, 525, 533, 564, 581)", "note": "Nine raw buttons styled by `.cnv-sources :where(button…)` → `variant=\"outline\"`. 395 is the `.cnv-source-item` row (list-rows)." },
    { "file": "standalone-plugins/chat-topics/components/feed.tsx", "symbol": "ShelfMore (447)", "note": "The raw button behind `<ShelfMore className=\"ct-more\">`; becomes `variant=\"ghost\" size=\"xs\"`." },
    { "file": "plugins/storage-retention/src/worktrees/app.tsx", "symbol": "row menu shouldOpen (1635, 1824), Split view (1996)", "note": "`closest(\"…, .wt-purge\")` → a data attribute on the purge Button; the Split/Unified toggle → `variant=\"ghost\" size=\"xs\"`." },
    { "file": "plugins/storage-retention/src/worktrees/sidebar.tsx", "symbol": "popover footer Worktrees & branches (539)", "note": "`.wt-side-popover footer button` → `variant=\"soft\" size=\"xs\"`, `type=\"button\"`." },
    { "file": "apps/app/src/components/secondary-panel/NewTabFileSearch.tsx", "symbol": "ShowMoreToggle (520)", "note": "Raw ghost button → `variant=\"ghost\" size=\"sm\"`." },
    { "file": "apps/app/src/components/onboarding/OnboardingViews.tsx", "symbol": "ProjectsStep Add a folder that isn't listed (986)", "note": "Raw ghost button → `variant=\"ghost\" size=\"sm\"`." },
    { "file": "plugins/team-chat/app.tsx", "symbol": "TeamChatPanel Search (620)", "note": "Recessed raw button → `variant=\"soft\"`; the `⌘F` kbd is keycaps." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**380 matching lines in 82 files** (plugins 28 · standalone plugins 351 · app 1), plus 31 listed by hand.

### `plugin-button-class` — 156 lines in 39 files

A raw button styled by a plugin CSS button class, or a shared Button still carrying State Machines' `stm-button` class. Use Button with the variant and size from the plugin's table. `pa-icon-only` and `pa-stop` are icon-buttons; the `.wt-purge` `closest()` selector strings are listed under sites.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | 1755, 1880 |
| [plugins/storage-retention/src/worktrees/sidebar-details.tsx](../../../plugins/storage-retention/src/worktrees/sidebar-details.tsx) | 179 |
| [standalone-plugins/branch-tree/app.tsx](../../../standalone-plugins/branch-tree/app.tsx) | 109 |
| [standalone-plugins/canvas/components/connections.tsx](../../../standalone-plugins/canvas/components/connections.tsx) | 99, 131 |
| [standalone-plugins/canvas/components/editor.tsx](../../../standalone-plugins/canvas/components/editor.tsx) | 109, 337, 347, 615, 633 |
| [standalone-plugins/canvas/components/header.tsx](../../../standalone-plugins/canvas/components/header.tsx) | 79 |
| [standalone-plugins/canvas/components/media.tsx](../../../standalone-plugins/canvas/components/media.tsx) | 142 |
| [standalone-plugins/canvas/components/node-inspector.tsx](../../../standalone-plugins/canvas/components/node-inspector.tsx) | 326, 372, 381, 630, 649, 657, 686, 694, 703, 712, 720, 1010, 1016, 1021, 1029 |
| [standalone-plugins/canvas/components/node.tsx](../../../standalone-plugins/canvas/components/node.tsx) | 665 |
| [standalone-plugins/canvas/components/panel.tsx](../../../standalone-plugins/canvas/components/panel.tsx) | 64, 176, 243, 898, 929, 941 |
| [standalone-plugins/canvas/components/project-chat.tsx](../../../standalone-plugins/canvas/components/project-chat.tsx) | 683 |
| [standalone-plugins/canvas/components/project-entry-points.tsx](../../../standalone-plugins/canvas/components/project-entry-points.tsx) | 539, 546, 560 |
| [standalone-plugins/canvas/components/project-return.tsx](../../../standalone-plugins/canvas/components/project-return.tsx) | 144, 149 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 2362, 2426, 2459, 3242, 3256, 3323, 3449, 3456, 3508, 3519 |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | 1447 |
| [standalone-plugins/chat-topics/components/answer-card.tsx](../../../standalone-plugins/chat-topics/components/answer-card.tsx) | 35 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 979, 1004, 3179 |
| [standalone-plugins/chat-topics/components/inbox-settings.tsx](../../../standalone-plugins/chat-topics/components/inbox-settings.tsx) | 125 |
| [standalone-plugins/chat-topics/components/peek.tsx](../../../standalone-plugins/chat-topics/components/peek.tsx) | 169 |
| [standalone-plugins/chat-topics/components/tag-settings.tsx](../../../standalone-plugins/chat-topics/components/tag-settings.tsx) | 330 |
| [standalone-plugins/inline-ui/plan-action.tsx](../../../standalone-plugins/inline-ui/plan-action.tsx) | 502, 614 |
| [standalone-plugins/project-actions/bar-view.tsx](../../../standalone-plugins/project-actions/bar-view.tsx) | 111, 115, 256, 262, 319, 390, 412, 489 |
| [standalone-plugins/sentry/src/ui/investigations.tsx](../../../standalone-plugins/sentry/src/ui/investigations.tsx) | 156 |
| [standalone-plugins/sentry/src/ui/issue-card.tsx](../../../standalone-plugins/sentry/src/ui/issue-card.tsx) | 206 |
| [standalone-plugins/sentry/src/ui/project-setup.tsx](../../../standalone-plugins/sentry/src/ui/project-setup.tsx) | 566 |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | 297, 380, 651, 704 |
| [standalone-plugins/skill-discovery/curated-browser.tsx](../../../standalone-plugins/skill-discovery/curated-browser.tsx) | 310, 354, 479, 544 |
| [standalone-plugins/skill-discovery/library-draft.tsx](../../../standalone-plugins/skill-discovery/library-draft.tsx) | 177, 187, 190, 204 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 203, 277, 351, 685, 691, 1769, 1882, 1890, 1905, 2007, 2023, 2043, 2101, 2108, 2159, 2170, 2180, 2198, 2222, 2230, 2238, 2246, 2260, 2268, 2431 |
| [standalone-plugins/skill-discovery/marketplace-page.tsx](../../../standalone-plugins/skill-discovery/marketplace-page.tsx) | 115, 120, 127, 131, 135, 245, 248, 304, 320, 350 |
| [standalone-plugins/skill-discovery/pack-explorer.tsx](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | 675, 678, 685, 691, 701, 710, 720, 728, 734, 737, 1113, 1116, 1133 |
| [standalone-plugins/skill-discovery/prompt-browser.tsx](../../../standalone-plugins/skill-discovery/prompt-browser.tsx) | 170, 288, 296 |
| [standalone-plugins/skill-discovery/skill-inspector.tsx](../../../standalone-plugins/skill-discovery/skill-inspector.tsx) | 356, 363, 398, 417, 424, 446, 454, 470 |
| [standalone-plugins/state-machines/src/ui/attention/CauseSummary.tsx](../../../standalone-plugins/state-machines/src/ui/attention/CauseSummary.tsx) | 87 |
| [standalone-plugins/state-machines/src/ui/graph/Canvas.tsx](../../../standalone-plugins/state-machines/src/ui/graph/Canvas.tsx) | 1552, 1602, 1690 |
| [standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx](../../../standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx) | 293 |
| [standalone-plugins/state-machines/src/ui/MachinesPanel.tsx](../../../standalone-plugins/state-machines/src/ui/MachinesPanel.tsx) | 109 |
| [standalone-plugins/state-machines/src/ui/outline/Outline.tsx](../../../standalone-plugins/state-machines/src/ui/outline/Outline.tsx) | 336 |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | 790, 804, 817, 831, 891, 901 |

### `plugin-button-css` — 90 lines in 13 files

A selector line for a plugin button class, including State Machines' `.stm-button` restyles. Delete with the last user; lines shared with icon-button classes are counted by icon-buttons, `:focus-visible` lines by focus-rings, `kbd` lines by keycaps and `svg` lines by icons.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 367, 374, 680, 920, 930 |
| [standalone-plugins/branch-tree/app.css](../../../standalone-plugins/branch-tree/app.css) | 6, 24 |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 224, 238, 245, 253, 259, 266, 822 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 231, 242, 257, 258, 265, 280, 286, 459, 478, 482, 1207 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 388, 389, 1028, 1037, 1089, 1102, 1462, 1478, 2070, 2076, 2083, 2084, 2089, 2223, 2224, 2230, 2775, 2779 |
| [standalone-plugins/inline-ui/records.css](../../../standalone-plugins/inline-ui/records.css) | 179, 190 |
| [standalone-plugins/project-actions/app.css](../../../standalone-plugins/project-actions/app.css) | 9, 42, 135, 161, 165, 246, 260, 288, 300, 416, 421 |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 108, 113, 116 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 128, 148, 154, 160, 164, 680, 687, 694, 1175, 1211 |
| [standalone-plugins/state-machines/src/styles/attention.css](../../../standalone-plugins/state-machines/src/styles/attention.css) | 142, 172, 233, 248, 252, 258, 262, 267, 329, 334, 380 |
| [standalone-plugins/state-machines/src/styles/chrome.css](../../../standalone-plugins/state-machines/src/styles/chrome.css) | 994, 1077, 1092 |
| [standalone-plugins/state-machines/src/styles/graph.css](../../../standalone-plugins/state-machines/src/styles/graph.css) | 713 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 640, 658, 876, 887, 894, 901 |

### `plugin-button-element-css` — 15 lines in 6 files

A rule that styles every button under a plugin root or container. Narrow or delete it in the same change as the buttons under it.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 13, 17, 840 |
| [standalone-plugins/canvas/editor.css](../../../standalone-plugins/canvas/editor.css) | 412, 429, 433 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 2855, 2859 |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 88, 101, 104 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 53, 57 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 584, 608 |

### `stm-local-button` — 100 lines in 25 files

A call to State Machines' local `Button` from `primitives.tsx`. Replace with the shared Button using the prop table. `Canvas.tsx` and `Outline.tsx` import the shared one already.

| File | Lines |
| --- | --- |
| [standalone-plugins/state-machines/src/ui/attention/AttentionCard.tsx](../../../standalone-plugins/state-machines/src/ui/attention/AttentionCard.tsx) | 75, 207, 270, 298 |
| [standalone-plugins/state-machines/src/ui/attention/CauseSummary.tsx](../../../standalone-plugins/state-machines/src/ui/attention/CauseSummary.tsx) | 36 |
| [standalone-plugins/state-machines/src/ui/attention/DecisionActions.tsx](../../../standalone-plugins/state-machines/src/ui/attention/DecisionActions.tsx) | 150, 170, 222, 234 |
| [standalone-plugins/state-machines/src/ui/attention/RunDecision.tsx](../../../standalone-plugins/state-machines/src/ui/attention/RunDecision.tsx) | 54 |
| [standalone-plugins/state-machines/src/ui/attention/TriageDeck.tsx](../../../standalone-plugins/state-machines/src/ui/attention/TriageDeck.tsx) | 351, 361, 397, 401, 441, 457 |
| [standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx](../../../standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx) | 292, 342 |
| [standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx](../../../standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx) | 325, 336, 359, 376, 387, 409, 500, 503, 530, 533, 611 |
| [standalone-plugins/state-machines/src/ui/editor/PublishDialog.tsx](../../../standalone-plugins/state-machines/src/ui/editor/PublishDialog.tsx) | 157, 160 |
| [standalone-plugins/state-machines/src/ui/inspector/GuardBuilder.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/GuardBuilder.tsx) | 199, 274, 284, 292, 496 |
| [standalone-plugins/state-machines/src/ui/inspector/ModelField.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/ModelField.tsx) | 84, 95, 108 |
| [standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx) | 385, 711, 909, 1015, 1343, 1358, 1487, 1516, 1519 |
| [standalone-plugins/state-machines/src/ui/inspector/TransitionInspector.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/TransitionInspector.tsx) | 163, 190 |
| [standalone-plugins/state-machines/src/ui/instance/InstanceScreen.tsx](../../../standalone-plugins/state-machines/src/ui/instance/InstanceScreen.tsx) | 334, 450 |
| [standalone-plugins/state-machines/src/ui/instance/LiveInspector.tsx](../../../standalone-plugins/state-machines/src/ui/instance/LiveInspector.tsx) | 113, 496, 629 |
| [standalone-plugins/state-machines/src/ui/instance/StartInstanceDialog.tsx](../../../standalone-plugins/state-machines/src/ui/instance/StartInstanceDialog.tsx) | 271, 274 |
| [standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx](../../../standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx) | 283, 338, 439, 532, 552 |
| [standalone-plugins/state-machines/src/ui/MachinesPanel.tsx](../../../standalone-plugins/state-machines/src/ui/MachinesPanel.tsx) | 83 |
| [standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx](../../../standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx) | 133, 144, 151, 158, 212, 215, 265, 268 |
| [standalone-plugins/state-machines/src/ui/run/RunControls.tsx](../../../standalone-plugins/state-machines/src/ui/run/RunControls.tsx) | 60, 78, 103, 116, 129, 145, 148, 182, 185 |
| [standalone-plugins/state-machines/src/ui/screens/MachineHub.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachineHub.tsx) | 35, 71, 75 |
| [standalone-plugins/state-machines/src/ui/screens/MachineList.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachineList.tsx) | 52, 63, 86, 89 |
| [standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx) | 250 |
| [standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx](../../../standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx) | 942, 950 |
| [standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx](../../../standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx) | 322, 353, 364, 472, 483, 536, 559 |
| [standalone-plugins/state-machines/src/ui/screens/Versions.tsx](../../../standalone-plugins/state-machines/src/ui/screens/Versions.tsx) | 407, 479, 482 |

### `account-usage-action-class` — 15 lines in 4 files

Button `xs` rebuilt as a class string. `soft`, `default` or `ghost` at `size="xs"`.

| File | Lines |
| --- | --- |
| [plugins/account-usage/components/account-repair.tsx](../../../plugins/account-usage/components/account-repair.tsx) | 218, 225, 246, 261, 314, 377 |
| [plugins/account-usage/components/action-classes.ts](../../../plugins/account-usage/components/action-classes.ts) | 10, 12, 14 |
| [plugins/account-usage/components/reset-credits.tsx](../../../plugins/account-usage/components/reset-credits.tsx) | 249, 287, 301, 309, 329 |
| [plugins/account-usage/components/speed-allowance.tsx](../../../plugins/account-usage/components/speed-allowance.tsx) | 180 |

### `raw-filled` — 4 lines in 3 files

A raw button or link with a hand-written primary or ink fill. Use Button (`asChild` for a link). pdf-preview is moved by empty-loading-states.

| File | Lines |
| --- | --- |
| [apps/app/src/components/AppErrorBoundary.tsx](../../../apps/app/src/components/AppErrorBoundary.tsx) | 70 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 1114, 1149 |
| [standalone-plugins/local-voice/app.tsx](../../../standalone-plugins/local-voice/app.tsx) | 247 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/state-machines/src/ui/primitives.tsx](../../../standalone-plugins/state-machines/src/ui/primitives.tsx) | `Button, BUTTON_VARIANTS` | Delete once the `stm-local-button` rule reads none left. |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | `SentryView (16 unclassed and sentry-clear buttons)` | `variant="outline"` (`ghost` for Clear filters), `type="button"`; Start solver (1107) is `type="submit"`. Leave the tab row (402) and project list (473, 488). |
| [standalone-plugins/sentry/src/ui/investigations.tsx](../../../standalone-plugins/sentry/src/ui/investigations.tsx) | `Investigations (40, 166, 173)` | Open inbox, Stop run, Retry → `variant="outline"`, `type="button"`. |
| [standalone-plugins/sentry/src/ui/issue-card.tsx](../../../standalone-plugins/sentry/src/ui/issue-card.tsx) | `IssueCard Last chat (195)` | `.sentry-secondary-action` → `variant="ghost" size="sm"`. |
| [standalone-plugins/sentry/src/ui/policy-control.tsx](../../../standalone-plugins/sentry/src/ui/policy-control.tsx) | `PolicyControl Save limit (72)` | `variant="outline" type="submit"`. The switch at 30 is switches. |
| [standalone-plugins/sentry/src/ui/project-choices-error.tsx](../../../standalone-plugins/sentry/src/ui/project-choices-error.tsx) | `ProjectChoicesError Retry project choices (15)` | `variant="outline"`. |
| [standalone-plugins/sentry/src/ui/project-setup.tsx](../../../standalone-plugins/sentry/src/ui/project-setup.tsx) | `ProjectSetup Find projects (439), Cancel (562)` | `variant="outline"`. |
| [standalone-plugins/sentry/src/ui/route-editor.tsx](../../../standalone-plugins/sentry/src/ui/route-editor.tsx) | `RouteEditor Save route (241), Cancel (242)` | `type="submit"` and `variant="outline"`; the close × at 112 is icon-buttons. |
| [standalone-plugins/sentry/src/ui/settings-summary.tsx](../../../standalone-plugins/sentry/src/ui/settings-summary.tsx) | `SentrySettingsSummary Open Sentry (59)` | `variant="outline"`. |
| [standalone-plugins/canvas/components/fullscreen.tsx](../../../standalone-plugins/canvas/components/fullscreen.tsx) | `focus return (36)` | `querySelector(".cnv-header-button")` → a data attribute on the new header Button. |
| [standalone-plugins/canvas/components/world.tsx](../../../standalone-plugins/canvas/components/world.tsx) | `zoom percentage (1673)` | `cnv-hud-button min-w-[46px]` → `variant="ghost" size="sm" className="min-w-[46px] tabular-nums"`. |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | `SourceLinks (332)` | `.wd-sources button` pill → `variant="outline" size="xs"`. |
| [plugins/push-notifications/chat-notices.tsx](../../../plugins/push-notifications/chat-notices.tsx) | `CHOICE, PRIMARY_CHOICE, quickAnswerClassName` | `outline` / `default` at `size="sm"`; stacked answers wrap. |
| [apps/app/src/components/thread/ThreadInboxReason.tsx](../../../apps/app/src/components/thread/ThreadInboxReason.tsx) | `approve or manual Send (565)` | Attention fill; waits for a Button variant. |
| [apps/app/src/components/ui/managed-preview-link.tsx](../../../apps/app/src/components/ui/managed-preview-link.tsx) | `Restart (456)` | `variant="outline" size="xs"`. |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | `DecisionHeader Back to chat (443)` | `variant="ghost" size="sm"`, `icon-sm` when narrow. |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | `NotReadyButton (442), ArchiveButton (533)` | Raw button with `buttonVariants` or hand classes → one Button per component. |
| [plugins/automations/src/bot-usage.tsx](../../../plugins/automations/src/bot-usage.tsx) | `BotUsagePanel Pause and request stop (122)` | `variant="outline"`. |
| [apps/app/src/components/plugin/management/PluginCatalogInstallControl.tsx](../../../apps/app/src/components/plugin/management/PluginCatalogInstallControl.tsx) | `PluginInstallJobControl (44), PluginCatalogInstallControl (153)` | `hover:text-destructive-text`, `text-subtle-foreground`; waits for a quiet destructive variant. The `h-7 … text-xs` is control-heights. |
| [apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx) | `TimelineDetailLoadError Retry (1789)` | `border-destructive text-destructive-text` on `outline`; waits for a quiet destructive variant. `h-7` is control-heights. |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | `AccountDialog Remove (2428)` | `ghost` with `text-destructive-text`; waits for a quiet destructive variant. |
| [plugins/environment-modal-sandbox/app.tsx](../../../plugins/environment-modal-sandbox/app.tsx) | `LaunchOptionsSettings image Remove (528)` | Same. |
| [plugins/workflows/src/app.tsx](../../../plugins/workflows/src/app.tsx) | `WorkflowRunPanelLoaded Stop workflow (1430)` | `outline` with `text-destructive-text`; same. |
| [standalone-plugins/pursue/app.tsx](../../../standalone-plugins/pursue/app.tsx) | `GoalDialogContent Cancel goal (250)` | `ghost` with `text-destructive-text hover:bg-destructive/10`; same. |
| [standalone-plugins/canvas/components/sources.tsx](../../../standalone-plugins/canvas/components/sources.tsx) | `SourcePanel (372, 431, 438, 449, 466, 525, 533, 564, 581)` | Nine raw buttons styled by `.cnv-sources :where(button…)` → `variant="outline"`. 395 is the `.cnv-source-item` row (list-rows). |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | `ShelfMore (447)` | The raw button behind `<ShelfMore className="ct-more">`; becomes `variant="ghost" size="xs"`. |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | `row menu shouldOpen (1635, 1824), Split view (1996)` | `closest("…, .wt-purge")` → a data attribute on the purge Button; the Split/Unified toggle → `variant="ghost" size="xs"`. |
| [plugins/storage-retention/src/worktrees/sidebar.tsx](../../../plugins/storage-retention/src/worktrees/sidebar.tsx) | `popover footer Worktrees & branches (539)` | `.wt-side-popover footer button` → `variant="soft" size="xs"`, `type="button"`. |
| [apps/app/src/components/secondary-panel/NewTabFileSearch.tsx](../../../apps/app/src/components/secondary-panel/NewTabFileSearch.tsx) | `ShowMoreToggle (520)` | Raw ghost button → `variant="ghost" size="sm"`. |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | `ProjectsStep Add a folder that isn't listed (986)` | Raw ghost button → `variant="ghost" size="sm"`. |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | `TeamChatPanel Search (620)` | Recessed raw button → `variant="soft"`; the `⌘F` kbd is keycaps. |

<!-- inventory:end -->

## Open questions

- **Owner:** Button has no quiet destructive look (red text on `ghost` or `outline`; `button.tsx:13` lists the variants). Seven text Buttons build one with `className` (variant G), Project Actions' Force quit uses `.pa-danger` (`standalone-plugins/project-actions/bar-view.tsx:256`), and [icon-buttons](icon-buttons.md) has the same question for trash icons. Add a variant, or make them plain `ghost` and leave the red to a [Confirmation](../components/confirm-delete-dialog.md)? **Until decided:** leave these eight sites as they are; never turn them into the filled `destructive` variant.
- **Owner:** `ThreadInboxReason.tsx:565` fills its Send button with `--attention`; Button has no attention variant and `theme.css` has no `--attention-foreground` ([raw-colors](raw-colors.md) asks for the token). Should Button get one? **Until decided:** leave the Send button as it is.
- **Owner:** Sentry's `.sentry-solve` (Solve all, Start solver) is tinted with the plugin's accent (`standalone-plugins/sentry/src/ui/style.css:116`), which Button's rules forbid through `className`. Plain `outline`, or the surface's one `default`? **Until decided:** use `variant="outline"` as the Sentry table says; the tint goes.
- The thread header slot is `max-h-7` (28 px, `PluginThreadHeaderActions.tsx:36`), but the host sets `isCompactViewport` from a coarse pointer (`:41`), where `sm` and `icon-sm` are 32 px; the SDK says Omnyo's own header controls grow to touch size there (`packages/plugin-sdk/src/app-contract.ts:289`). **Until decided:** use `size="sm"`, or `size="icon-sm"` when `isCompactViewport`, as the thread header table says; do not shrink the Button with `className` and do not edit the host slot in a migration commit.
- Only `ghost` styles `aria-pressed` and `data-state="open"` (`button.tsx:19`), and no variant styles `aria-expanded`, so Canvas' "Add a chat's board" (`standalone-plugins/canvas/components/project.tsx:3254`) would lose the open fill `project.css:258` gives it. **Until decided:** use `variant="ghost"`, keep `aria-expanded={picker}`, and add `data-state={picker ? "open" : "closed"}`, as a Radix `CollapsibleTrigger` would set.
- **Owner:** Tasks draws two dashed "+" buttons in the detail rail: "Edit labels" with the title "Add or remove labels" (`plugins/tasks/views/detail/rail.tsx:640`) and a second "Edit labels" (`:798`). Both are `rounded-md border border-dashed border-border … hover:border-input`; the second has no focus ring. `Button` has no dashed variant (`button.tsx:13`), and no rule here counts them. Should `Button` get one, or should they become `variant="ghost" size="xs"` with a `Plus` icon? **Until decided:** leave the look, and add `FOCUS_RING_CLASS` to the button at `:798`.
