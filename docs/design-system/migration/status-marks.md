# Status marks

Hand-drawn status dots, state icons and plugin CSS marks move onto the one mark per meaning. Target: [`StatusDot`](../components/status-row.md) with a `StatusTone`, inside `StatusBadge` or `StatusRow` where the site already shows a word or a row.

[`DESIGN.md`, Status marks](../../../DESIGN.md#status-marks) gives seven meanings, each with its own shape, so a state still reads without its colour: Running `active` (open arc), Waiting `pending` (dashed ring), Needs you `warning` (dot with a halo), Failed `error` (ring with a cross), Done `success` (grey check), Result `result` (the only green mark) and Neither `neutral` (small dot). It also says: "Never draw a coloured circle by hand for one of these meanings." The old code draws a `size-1.5` or `size-2` `rounded-full` span coloured from a tone map, picks `CircleCheck` or `CircleX` from a state map, or styles a `-status-dot` class in plugin CSS. Each picks its own colours: "done" is green in some places and ink in others, "updating" pulses, "disconnected" is amber.

This family owns marks that stand for one of the seven meanings. Neighbours own the rest:

| Site | Family |
| --- | --- |
| A dot or count in a corner of an icon or avatar (`absolute`), or a nav item's dot (including the amber or red signal dot on a Tasks Work rail stage, `plugins/tasks/views/work/rail.tsx:57`) | [Count badges](count-badges.md) (`NavBadgeMark`). Excluded from the dot rule here. |
| A coloured pill with a word in it | [Label chips](label-chips.md) (`StatusBadge`) |
| An icon and a sentence in a box or line that tells the person something | [Notices](notices.md) |
| A spinner for work the app is doing (loading, sending) | [Spinners](spinners.md). A spinner that stands for an item's Running state stays here. |
| Step-by-step progress tracks | [Step indicators](step-indicators.md) |
| Meters and phase pips | [Progress bars](progress-bars.md) |
| A local component named `StatusDot` or `SaveDot` | Here, not [Plugin-local primitives](plugin-local-primitives.md): this family is the more specific one. |
| The dot inside a state pill (`.stm-pill-dot`) or a triage chip (`.stm-triage-chip-dot`) | Here (`css-named-status-dots`). The pill itself is [Label chips](label-chips.md), whose CSS rule skips `-dot` classes. |
| A glyph in a tinted circle beside a cause or a decision (`.stm-cause-glyph` in `CauseSummary.tsx`) | [Icon tiles](icon-tiles.md). Excluded from the icon rule here. |

## Spot it

| Variant | What it looks like | Example |
| --- | --- | --- |
| Dot tone map | A `Record` from a state to `bg-success`, `bg-warning`, `bg-destructive`, `bg-attention` or `bg-timeline-accent`, painted on a `rounded-full` span | [`VersionOverview.tsx:7`](../../../apps/app/src/components/settings/VersionOverview.tsx), [`PreviewActivityRow.tsx:58`](../../../apps/app/src/components/thread/timeline/PreviewActivityRow.tsx), [`plugins/account-pool/NativeClaudeProfiles.tsx:85`](../../../plugins/account-pool/NativeClaudeProfiles.tsx), [`plugins/tasks/views/detail/meta.tsx:4`](../../../plugins/tasks/views/detail/meta.tsx) |
| Dot ternary | The same dot, coloured by a ternary or `&&` | [`TerminalFrame.tsx:121`](../../../apps/app/src/components/thread/terminal/TerminalFrame.tsx), [`TurnGitPill.tsx:178`](../../../apps/app/src/components/thread/timeline/TurnGitPill.tsx), [`HomeOrientation.tsx:289`](../../../apps/app/src/views/home-orientation/HomeOrientation.tsx) |
| State icon map | `CircleCheck`, `CircleX` or `CircleDashed` chosen per state, with its own colour class | [`ServerMoveOverlayView.tsx:20`](../../../apps/app/src/components/machines/ServerMoveOverlayView.tsx), [`TimelineTurnActivityLine.tsx:42`](../../../apps/app/src/components/thread/timeline/TimelineTurnActivityLine.tsx), [`plugins/automations/detail-view.tsx:382`](../../../plugins/automations/detail-view.tsx), [`packages/domain/src/update-state.ts:28`](../../../packages/domain/src/update-state.ts) |
| Local mark component | A plugin function that draws its own dot or glyph per tone | [`plugins/connect/app.tsx:275`](../../../plugins/connect/app.tsx) (`StatusDot`), [`standalone-plugins/state-machines/src/ui/primitives.tsx:57`](../../../standalone-plugins/state-machines/src/ui/primitives.tsx) (`StatusDot`), [`plugins/automations/workflow-run-history.tsx:63`](../../../plugins/automations/workflow-run-history.tsx) (`RunGlyph`) |
| Plugin CSS mark | A `-status-dot`, `-run-icon` or `-presence-dot` class with one rule per state, or a named dot (`.stm-live-dot`, `.stm-now-dot`, `.stm-work-dot`, `.pa-dot-on`) coloured from a status variable, often with a `0 0 0 3px` halo | [`standalone-plugins/state-machines/src/styles/base.css:306`](../../../standalone-plugins/state-machines/src/styles/base.css), [`standalone-plugins/chat-topics/app.css:2418`](../../../standalone-plugins/chat-topics/app.css), [`state-machines/src/styles/inspector.css:868`](../../../standalone-plugins/state-machines/src/styles/inspector.css) (`.stm-now-dot`), [`project-actions/app.css:304`](../../../standalone-plugins/project-actions/app.css) (`.pa-dot`) |

```tsx
// Dot tone map — apps/app/src/components/settings/VersionOverview.tsx:7
const HEALTH_DOT_CLASS: Record<VersionHealth["kind"], string> = {
  checking: "bg-subtle-foreground",
  unavailable: "bg-subtle-foreground",
  current: "bg-success",
  updating: "bg-success animate-pulse",
  blocked: "bg-warning",
  "update-available": "bg-warning",
  "interface-differs": "bg-warning",
};
// …
<span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", HEALTH_DOT_CLASS[summary.health.kind])} />

// Dot ternary — apps/app/src/components/thread/terminal/TerminalFrame.tsx:113
<span
  role="status"
  aria-label={session.status === "running" ? "Running" : "Disconnected"}
  className={cn("size-1.5 shrink-0 rounded-full", session.status === "running" ? "bg-success" : "bg-warning")}
/>

// State icon map — apps/app/src/components/machines/ServerMoveOverlayView.tsx:20
running: { icon: "Spinner", iconClassName: "animate-spin text-foreground", label: "In progress" },
done: { icon: "CircleCheck", iconClassName: "text-foreground", label: "Done" },
failed: { icon: "CircleX", iconClassName: "text-destructive-text", label: "Failed" },

// Local mark component — standalone-plugins/state-machines/src/ui/primitives.tsx:54
export type RunTone = "live" | "attention" | "failed" | "paused" | "ended";
export function StatusDot({ tone }: { tone: RunTone }) {
  return <span className={`stm-status-dot stm-status-dot--${tone}`} aria-hidden="true" />;
}
```

```css
/* Plugin CSS mark — standalone-plugins/state-machines/src/styles/base.css:306 */
.stm-status-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--muted-foreground);
}
.stm-status-dot--live {
  background: var(--stm-live);
  box-shadow: 0 0 0 3px var(--stm-live-ring);
}
```

## Recipe

### Pick the tone

Map each old state by what it means, not by its old colour:

| The old state says | `StatusTone` | Examples in the inventory |
| --- | --- | --- |
| Running, working, live, starting, updating, in progress | `active` | `running` in `PaneTabStrip`, `updating` in `VersionOverview`, `working` in Tasks `meta.tsx` |
| Done, up to date, saved, ready, finished, clean | `success` (grey check) | `current`, `ready`, `finished`, `clean`, `up-to-date` |
| A result worth seeing: a deploy live, checks passed, a review approved | `result` (green check) | `pushed` in `TurnGitPill`, checks `success` in `ChecksGlyph`, a review verdict `ready` |
| Waiting, queued, checking, not started | `pending` | `checking`, `pending`, `que` |
| Needs you, held, sign-in required, blocked on the person | `warning` | `attention`, `needs`, `held`, `sign-in-required`, `blocked` |
| Failed, error, exhausted, conflict, rejected, timed out | `error` | `failed`, `error`, `exhausted`, `conflict` |
| Idle, stopped, disabled, removed, unknown, offline, skipped, update available | `neutral` | `stopped`, `unavailable`, `disabled`, `offline`, `skipped`, `update-available` |

"Update available" and an offline machine are notices, not work for the person, so they take ink (`neutral`), as [`DESIGN.md`, Navigation](../../../DESIGN.md) says for `NavBadgeTone`. A state that is not one of the seven (a PR merged, a tag colour) is not a status mark: see [Leave alone](#leave-alone).

Glance's `blocked` (`GlanceStatusMark`, [`glance/components/shared.tsx:186`](../../../standalone-plugins/glance/components/shared.tsx)) is `error`, not `warning`. Glance has its own `needs-you` status for the person; `blocked` means a gate outside the chat, its tone map at `shared.tsx:37` already says `error`, and the card shows the blocker in red. Replace the `Unavailable` glyph with `StatusDot tone="error"`.

### Imports

| Where | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { StatusDot, type StatusTone } from "@omnyo/shared-ui/status-dot";` With a word or a row: `import { StatusBadge, StatusRow } from "@omnyo/shared-ui/status-row";` |
| `plugins/*` | `import { StatusDot, type StatusTone } from "@/components/ui/status-dot";` (as [`plugins/tasks/components/working-dot.tsx`](../../../plugins/tasks/components/working-dot.tsx) does) |
| `standalone-plugins/*` in this repository | `import { StatusDot, type StatusTone } from "@omnyo/shared-ui/status-dot";`, as [`chat-topics/components/state-dot.tsx`](../../../standalone-plugins/chat-topics/components/state-dot.tsx) and [`glance/components/card.tsx`](../../../standalone-plugins/glance/components/card.tsx) do today |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/status-dot.json` (only `utils`), or `status-row.json` for the row and badge, then `@/components/ui/status-dot` |
| `packages/domain` and other packages that must not depend on React | Keep a string union with the seven tone names and let the app map it to `StatusDot`. Do not import `shared-ui`. |

`standalone-plugins/local-voice` has no `@omnyo/shared-ui` dependency yet ([`package.json:26`](../../../standalone-plugins/local-voice/package.json) lists only `opus-decoder` and `zod`). Add `"@omnyo/shared-ui": "workspace:*"` to its `dependencies` and run `node scripts/build-queue.mjs --label status-marks -- pnpm install`, in its own commit before the map moves ([playbook](README.md#when-a-package-cannot-import-shared-ui-yet), [Buttons](buttons.md#pdf-preview-local-voice-and-inline-ui-need-setup-first)).

`StatusDot` takes `tone` (required), `label` and `className`. It draws a 12 px (`size-3`) SVG with `data-tone`. Without `label` it is `aria-hidden`; with `label` it is `role="img"` with that name. In forced colours it draws in `CanvasText` ([`status-dot.tsx`](../../../packages/shared-ui/src/components/ui/status-dot.tsx)).

### Dot tone map

Turn the class map into a tone map and render `StatusDot`. Keep every word the site already gives assistive technology.

```tsx
// Before — apps/app/src/components/settings/VersionOverview.tsx
const HEALTH_DOT_CLASS: Record<VersionHealth["kind"], string> = { checking: "bg-subtle-foreground", … };
<span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", HEALTH_DOT_CLASS[summary.health.kind])} />

// After
const HEALTH_TONE: Record<VersionHealth["kind"], StatusTone> = {
  checking: "pending",
  unavailable: "neutral",
  current: "success",
  updating: "active",
  blocked: "warning",
  "update-available": "neutral",
  "interface-differs": "warning",
};
<StatusDot tone={HEALTH_TONE[summary.health.kind]} />
```

- A map that also carries a label (`{ label: "Ready", dot: "bg-success" }`, `dotClassName`) keeps the label and swaps `dot` for `tone: StatusTone`.
- Move the whole map, not only the lines the rule counts. A hollow ring (`border-[1.5px] border-subtle-foreground`, "Download needed" in [`local-voice/app.tsx:13`](../../../standalone-plugins/local-voice/app.tsx)) means not started: `pending`, which `StatusDot` draws as a dashed ring (`status-dot.tsx:32`).
- Drop `animate-pulse` and `motion-reduce:animate-none`. The `active` arc does not move in lists; it spins only in the timeline, a workflow's running agent and a sidebar row (`DESIGN.md`).
- Drop the hand halo (`ring-[3px]`, `shadow-[0_0_0_3px_…]`). The `warning` mark draws its own halo.
- A dot that was the only signal (`role="status"`, `aria-label`) passes `label` instead: `<StatusDot tone="active" label="Running" />`.

### Dot ternary

```tsx
// Before — apps/app/src/components/thread/terminal/TerminalFrame.tsx:113
<span
  role="status"
  aria-label={session.status === "running" ? "Running" : "Disconnected"}
  className={cn("size-1.5 shrink-0 rounded-full", session.status === "running" ? "bg-success" : "bg-warning")}
/>

// After
<StatusDot
  tone={session.status === "running" ? "active" : "neutral"}
  label={session.status === "running" ? "Running" : "Disconnected"}
/>
```

Disconnected is `neutral`, not amber: the table above puts offline there, as `DESIGN.md` does for an offline machine.

`StatusDot` with `label` is `role="img"`, not `role="status"`. If the site relied on the live region, keep a separate `sr-only` `role="status"` span with the same words.

### State icon map

Replace the icon name and colour class with a tone. The label stays.

```tsx
// Before — apps/app/src/components/machines/ServerMoveOverlayView.tsx
const STEP_STATUS_PRESENTATION = {
  pending: { icon: "Circle", iconClassName: "text-subtle-foreground", label: "Waiting" },
  running: { icon: "Spinner", iconClassName: "animate-spin text-foreground", label: "In progress" },
  done: { icon: "CircleCheck", iconClassName: "text-foreground", label: "Done" },
  failed: { icon: "CircleX", iconClassName: "text-destructive-text", label: "Failed" },
  skipped: { icon: "Circle", iconClassName: "text-subtle-foreground", label: "Skipped" },
};
<Icon name={presentation.icon} aria-hidden className={cn("mt-0.5 size-4 shrink-0", presentation.iconClassName)} />

// After
const STEP_STATUS_PRESENTATION: Record<ServerMoveStepStatus, { tone: StatusTone; label: string }> = {
  pending: { tone: "pending", label: "Waiting" },
  running: { tone: "active", label: "In progress" },
  done: { tone: "success", label: "Done" },
  failed: { tone: "error", label: "Failed" },
  skipped: { tone: "neutral", label: "Skipped" },
};
<StatusDot tone={presentation.tone} className="mt-0.5" />
```

- The mark is 12 px. Where the old icon was 14 or 16 px and sat on the first line of text, keep the top margin and drop the size class; do not scale the mark.
- A step list where the running arc is the subject (a workflow's running agent) may add `className="animate-spin"` to the `active` mark, as [`workflow-progress.tsx`](../../../packages/shared-ui/src/components/ui/workflow-progress.tsx) does. Everywhere else it stays still.
- A map that also feeds non-status glyphs (`Download`, `Terminal`, `GitMerge`) keeps those for its buttons and gains a `tone` field for the mark. `packages/domain/src/update-state.ts` is one: its `icon` drives the action button in `UpdatesSettingsSection.tsx:369`, and the CLI reads only `label`.
- A row with a title, a status word and actions becomes a `StatusRow` with `tone`, `title` and `status` ([Status row](../components/status-row.md)).

### Local mark component

Delete the component and render `StatusDot` at each call site, or keep a one-line mapper from the local tone to `StatusTone`:

```tsx
// Before — standalone-plugins/state-machines/src/ui/primitives.tsx:57
export function StatusDot({ tone }: { tone: RunTone }) {
  return <span className={`stm-status-dot stm-status-dot--${tone}`} aria-hidden="true" />;
}

// After — the local export goes; callers import the shared mark
import { StatusDot, type StatusTone } from "@omnyo/shared-ui/status-dot";

export const RUN_TONE: Record<RunTone, StatusTone> = {
  live: "active",
  attention: "warning",
  failed: "error",
  paused: "neutral",
  ended: "success",
};
<StatusDot tone={RUN_TONE[run.tone]} />
```

Read what each local tone means at its call sites before you map it. Then delete the CSS it used (here `.stm-status-dot` and its five modifiers, `base.css:306` to `:336`).

A **chat row** in a plugin does not take `StatusDot`. It draws the host's sidebar mark: `experimental_ThreadStatusGlyph` from `@omnyo/plugin-sdk/app`, with the row's `indicator` and `useSidebarThreadRowStatus(threadId)` as `rowStatus`, as [`canvas/components/project-chat.tsx:565`](../../../standalone-plugins/canvas/components/project-chat.tsx) and [`chat-topics/components/project-items.tsx:426`](../../../standalone-plugins/chat-topics/components/project-items.tsx) do. Props are in [`app-contract.ts`](../../../packages/plugin-sdk/src/app-contract.ts) (`PluginThreadStatusGlyphProps`: `indicator`, `archived`, `rowStatus`, `hideIdleDraftLabel`, `size` `"default" | "compact"`).

### Plugin CSS mark

Render `StatusDot` and delete the class, its per-state rules and any `--x-live`, `--x-failed` and `--x-ring` variables that only it used.

```tsx
// Before — standalone-plugins/chat-topics/components/project-items.tsx:274
case "needs-input":
  return (
    <span className="ct-run-icon ct-run-icon--needs-input" aria-hidden>
      <Icon name="AlertTriangle" fallback="Circle" className="size-3.5" />
    </span>
  );

// After — checkoff → result, needs-input → warning, running → active, done → success
case "needs-input":
  return <StatusDot tone="warning" />;
```

Check each plugin's own words before mapping (`ended` may be Done or Result in that plugin). If the plugin CSS sizes the mark (the Chat Topics presence dot is 9 px), see [Open questions](#open-questions).

Named dots map the same way. State Machines colours them from its own variables: `--stm-live` → `active`, `--stm-attention` → `warning`, `--stm-failed` → `error`, `--stm-paused` → `neutral`; `.stm-now-dot` and `.stm-work-dot` take the colour of the run's phase (`--stm-now-color`, `--stm-work-color`, `inspector.css:807` to `:827` and `:1034` to `:1066`), so pass the tone of that phase. `.stm-work--uncertain .stm-work-dot` (a dashed ring) is `pending`. `.stm-now-dot--breathing` pulses while the step executes; the `active` arc replaces it (whether it spins there is in [Open questions](#open-questions)). Project Actions' `.pa-dot-on`, `-attention`, `-off` and `-unknown` (`bar-view.tsx:345`, `:477`) mean "Running", "Needs attention", "Not running" and a status check that could not run (`CHECK_TEXT` and `checkState` in `project-actions/server.ts:246`): `active`, `warning`, `neutral` and `neutral`.

Chat Topics' feed rows draw their running arc by hand. `RowMarkGlyph` ([`standalone-plugins/chat-topics/components/row-rail.tsx:160`](../../../standalone-plugins/chat-topics/components/row-rail.tsx)) returns `<svg className="ctf-row-mark-spin">` for `run` (`:164`) and a `StatusDot` for `need`, `failed`, `wait` and `que`. `RowTrailing` draws it at `feed.tsx:1208` and `:1474`. These rows are chats, so the chat-row rule above applies: draw `experimental_ThreadStatusGlyph` with the row thread's `indicator` (`PluginSidebarThread.indicator`) and `useSidebarThreadRowStatus(threadId)` as `rowStatus`. Keep `trailingMark` (`feed.tsx:378`) deciding whether the slot shows a mark or the age. Then delete `.ctf-row-mark-spin` (`app.css:1365`) and its entries in the closed-drawer pause rule (`:80`), the vibrancy rule (`:824`) and the reduced-motion rule (`:2184`). [Spinners](spinners.md) hands these running marks here.

### When the target lacks something

`StatusDot` has one size (12 px) and seven tones. A site that needs a different size or a meaning outside the seven does not keep its hand-drawn copy: add it to `status-dot.tsx`, its catalog page and [Status row](../components/status-row.md) first, in its own commit. Until it lands, leave the site as it is (see [Open questions](#open-questions)).

## Leave alone

| Site | Why |
| --- | --- |
| [`MachineStatusDot.tsx`](../../../apps/app/src/components/machines/MachineStatusDot.tsx) | The app's machine presence dot (online, offline). `DESIGN.md` lets "a machine or person online" keep its own style. Excluded. Its `attention` and `failed` tones are an open question. |
| [`AccountAvatar.tsx`](../../../apps/app/src/components/layout/AccountAvatar.tsx) connection dot, Team Chat presence dots ([`ChatSidebar.tsx:793`](../../../plugins/team-chat/app/ChatSidebar.tsx), [`team-chat/app.tsx:484`](../../../plugins/team-chat/app.tsx)) | Connection and presence, named in `DESIGN.md` as their own marks. |
| Unread, unseen and changed dots: [`MentionMenu.tsx:708`](../../../apps/app/src/components/promptbox/mentions/MentionMenu.tsx) ("Recently installed"), [`glance/components/card.tsx:226`, `:912`](../../../standalone-plugins/glance/components/card.tsx), [`glance/components/page.tsx:264`](../../../standalone-plugins/glance/components/page.tsx) ("Changed since you last looked"), Chat Topics `.ct-unread-dot` and `.ct-item-dot` (`app.css:767`, `:787`; "Unseen changes" in [`project-items.tsx:438`](../../../standalone-plugins/chat-topics/components/project-items.tsx)) | Unread is not a status (`DESIGN.md`). None of the rules here match them. |
| `dirty` and `saving` in Monaco's `SaveDot` ([`FileToolbar.tsx:120`](../../../plugins/monaco-editor/components/FileToolbar.tsx)) | Unsaved changes, not a status. Only its `error` state moves to `StatusDot tone="error"`. |
| Tag and label colour dots: Tasks `LabelChip`, `ProjectDot`, the Workspace GitHub lane dots | Tag colours keep their own style (`DESIGN.md`). |
| Pull request and issue state: [`pull-request-display.ts:15`](../../../apps/app/src/lib/pull-request-display.ts) `PULL_REQUEST_STATE_DISPLAY`, `PullRequestStateIcon`, Workspace GitHub `StateGlyph` | Open, draft, merged and closed are GitHub's states with GitHub's glyphs, not the seven meanings, and `DESIGN.md` lets a dot that means something else keep its own style. The purple `text-pr-merged` and `bg-pr-merged` stay. Excluded from the dot rule. The checks lines in the same file (line 75) are status marks. |
| App owners: [`ThreadStatusGlyph.tsx`](../../../apps/app/src/components/thread/ThreadStatusGlyph.tsx), `TimelineRowGlyph`, `TimelineStatusIndicator`, `TimelineWorkingDot`, `TodoStatusIcon`, `SlipDot`, Tasks `TaskWorkingDot` | They are the shared marks for their surface and already draw `StatusDot` or the sidebar's arc. Named in the `unless` of the component rule. One gap: `TimelineRowGlyph` ([`TimelineRowHeader.tsx:134`](../../../apps/app/src/components/thread/timeline/TimelineRowHeader.tsx)) draws `StatusDot` only while running and otherwise draws the icon its caller passes, red when failed. A caller that passes `CircleCheck` or `CircleX` for a state (`CHILD_ACTIVITY_GLYPH` in [`ChildActivityRow.tsx:34`](../../../apps/app/src/components/thread/timeline/ChildActivityRow.tsx)) is counted by the icon rule; give those states a `StatusTone`. `TimelineRowDotGlyph` in the same file already draws `StatusDot` from `state` and `settledTone`. |
| Tasks `StatusIcon` (workflow stage pies) | A stage of a task's workflow, not one of the seven meanings. |
| [`GeneratedConversationMessage.tsx:344`](../../../apps/app/src/components/thread/timeline/GeneratedConversationMessage.tsx) | Icons per event kind for system messages; `child-completed` and `child-failed` sit among `MessageSquare`, `UserRound` and `ListTodo`. Excluded. |
| [`app-toast.tsx:109`](../../../apps/app/src/components/ui/app-toast.tsx) `iconForTone` | The toast owner's tone glyphs. Excluded, and no family moves its success `CircleCheck`: [Spinners](spinners.md) changes only its `loading` glyph, and [Icon tiles](icon-tiles.md) keeps `iconForTone` for the notification centre. |
| [`glance/components/status-banner.tsx:118`](../../../standalone-plugins/glance/components/status-banner.tsx), notice icons such as `PluginUpdatesCard.tsx:129` | An icon and a sentence: [Notices](notices.md). Excluded. |
| [`workspace-github/launchpad.ts:5`](../../../standalone-plugins/workspace-github/launchpad.ts), the launchpad summary lines in [`workspace-github/app.tsx:266`](../../../standalone-plugins/workspace-github/app.tsx) | Group icons that name a lane (`GitMerge`, `Eye`, `Clock`, `Archive` beside `CircleX`), not the state of one item. Excluded from the icon rule. |
| Meters and pips: [`usage-rail.tsx`](../../../plugins/account-usage/components/usage-rail.tsx) `TONE_FILL`, the Glance phase pips in [`glance/components/shared.tsx`](../../../standalone-plugins/glance/components/shared.tsx) | Amounts and progress: [Progress bars](progress-bars.md). Excluded. |
| [`plugins/tasks/views/work/lifecycle-track.tsx`](../../../plugins/tasks/views/work/lifecycle-track.tsx) | A step track: [Step indicators](step-indicators.md). Excluded. |
| Corner dots: [`RailBadgeRowIndicator.tsx`](../../../apps/app/src/components/sidebar/RailBadgeRowIndicator.tsx), [`plugins/provider-usage/app.tsx`](../../../plugins/provider-usage/app.tsx), and the Work rail's `SIGNAL_DOT_CLASS` ([`plugins/tasks/views/work/rail.tsx:57`](../../../plugins/tasks/views/work/rail.tsx)) | Nav and corner badges: [Count badges](count-badges.md). Excluded. |
| An icon and a sentence: a sign-in result card ([`AuthCallbackView.tsx:36`](../../../apps/app/src/views/AuthCallbackView.tsx)), "Compatible with your Omnyo" and the failed-update line in [`UpdatePluginDialog.tsx`](../../../apps/app/src/components/plugin/management/UpdatePluginDialog.tsx), "No problems. Ready to publish." ([`DraftOverview.tsx:72`](../../../standalone-plugins/state-machines/src/ui/inspector/DraftOverview.tsx)), "Defaults saved." ([`self-improvement/app.tsx:331`](../../../standalone-plugins/self-improvement/app.tsx)), error lines in [`automations/detail-view.tsx:895`](../../../plugins/automations/detail-view.tsx) and [`glance/components/card.tsx:1200`](../../../standalone-plugins/glance/components/card.tsx) | [Notices](notices.md). Written as JSX `name="CircleX"`, which the icon rule does not see. |
| [`state-machines/src/ui/attention/TriageDeck.tsx:380`](../../../standalone-plugins/state-machines/src/ui/attention/TriageDeck.tsx), `CAUSE_ICON` in [`CauseSummary.tsx:48`](../../../standalone-plugins/state-machines/src/ui/attention/CauseSummary.tsx) (drawn in `.stm-cause-glyph`, a 34 px tinted circle) | A glyph in a tinted tile: [Icon tiles](icon-tiles.md). `CauseSummary.tsx` is excluded from the icon rule. |
| [`plugins/plugin-api-docs/src/wireframes.tsx`](../../../plugins/plugin-api-docs/src/wireframes.tsx), `plugins/theme-preview` | Drawings of the UI, not UI. |

## Check your work

- Run the tests near what you changed, one file at a time, through the build queue:
  - `node scripts/build-queue.mjs --label status-marks -- pnpm --filter @omnyo/app exec vitest run src/components/thread/timeline/PreviewActivityRow.test.tsx`
  - App tests near these sites: [`PreviewActivityRow.test.tsx`](../../../apps/app/src/components/thread/timeline/PreviewActivityRow.test.tsx), [`BrowserSettingsSection.test.tsx`](../../../apps/app/src/components/settings/BrowserSettingsSection.test.tsx), [`PaneTabStrip.test.tsx`](../../../apps/app/src/views/thread-detail/PaneTabStrip.test.tsx), [`TurnGitPill.test.tsx`](../../../apps/app/src/components/thread/timeline/TurnGitPill.test.tsx), [`HomeOrientation.test.tsx`](../../../apps/app/src/views/home-orientation/HomeOrientation.test.tsx), [`UpdatesSettingsSection.test.tsx`](../../../apps/app/src/components/settings/UpdatesSettingsSection.test.tsx), [`plugin-status.test.ts`](../../../apps/app/src/components/plugin/management/plugin-status.test.ts), [`pull-request-display.test.ts`](../../../apps/app/src/lib/pull-request-display.test.ts).
  - Plugins: `pnpm --filter omnyo-plugin-account-pool exec vitest run NativeClaudeProfiles.test.tsx`, `pnpm --filter omnyo-plugin-state-machines exec vitest run tests/ui/project-sidebar.test.ts tests/ui/run-overview.test.tsx`, `pnpm --filter omnyo-plugin-chat-topics test` (node's test runner, all of `tests/`), `pnpm --filter omnyo-plugin-tasks test`, `pnpm --filter omnyo-plugin-automations test`. Each through `node scripts/build-queue.mjs --label status-marks -- …`.
  - `omnyo-plugin-local-voice` has no `test` script (`package.json:15` to `:25`). Run `node scripts/build-queue.mjs --label status-marks -- pnpm --filter omnyo-plugin-local-voice typecheck`, then open its Speech model settings section (`app.tsx:275`) and check the mark for each state in `STATE_BADGES`.
  - The CLI reads `UPDATE_STATE_PRESENTATION` labels: `node scripts/build-queue.mjs --label status-marks -- pnpm --filter @omnyo/cli exec vitest run src/commands/updates.test.ts`.
- Tests that find the dot by colour class break: [`PreviewActivityRow.test.tsx:161`, `:192`, `:203`](../../../apps/app/src/components/thread/timeline/PreviewActivityRow.test.tsx) query `.bg-success`, `.bg-warning` and `.bg-destructive-text`. Query `[data-tone="active"]` and the others instead. [`plugin-status.test.ts:91`](../../../apps/app/src/components/plugin/management/plugin-status.test.ts) expects the `CircleX` icon name.
- Catalog: Components → Status row (`components--status-row--overview`) shows every tone, in rows, badges and alone. Compare your screen with it.
- Light and dark: `success` and `pending` are grey, only `result` is green, `warning` is amber with a halo. A site that was green for "ready" turns grey; that is the intended change.
- Coarse pointer: the mark stays 12 px; it is not a target. A row that was clickable keeps its own hit area.
- Forced colours: every mark draws in `CanvasText` and keeps its shape, so check that each state still reads by shape alone.
- VoiceOver: each state is still read once, from `label`, the row's text or an `sr-only` span, never twice.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "dot-tone-maps",
      "pattern": "^\\s*\"?[a-z_-]+\"?\\s*:\\s*\"bg-(?:success|warning|destructive|destructive-text|attention|status-needs-you|timeline-accent|subtle-foreground|muted-foreground)(?: animate-pulse)?\",?\\s*$|\\bdot(?:Class(?:Name)?)?:\\s*\"bg-(?:success|warning|destructive|destructive-text|attention|status-needs-you|timeline-accent|subtle-foreground|muted-foreground)(?: [\\w/:-]+)*\"",
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/lib/pull-request-display.ts",
        "plugins/account-usage/components/usage-rail.tsx",
        "plugins/tasks/views/work/rail.tsx",
        "standalone-plugins/glance/components/shared.tsx"
      ],
      "note": "Tone maps that colour a hand-drawn dot: a state key mapped to a status `bg-*`, or a `dot`, `dotClass` or `dotClassName` field. Replace with a `StatusTone` map and `StatusDot`. The Work rail's signal dots are a nav mark ([Count badges](count-badges.md))."
    },
    {
      "id": "dot-tone-ternaries",
      "pattern": "\\?\\s*\"(?:[\\w/:\\-\\[\\]().,_%]+ )*bg-(?:success|warning|destructive|destructive-text|attention|status-needs-you|timeline-accent)(?: [\\w/:\\-\\[\\]().,_%]+)*\"\\s*:\\s*\"(?:[\\w/:\\-\\[\\]().,_%]+ )*(?:bg-|border)[\\w/-]*(?: [\\w/:\\-\\[\\]().,_%]+)*\"|&&\\s*\"(?:[\\w/:\\-\\[\\]().,_%]+ )*bg-(?:success|warning|destructive|destructive-text|attention|status-needs-you|timeline-accent)(?: [\\w/:\\-\\[\\]().,_%]+)*\"\\s*,?\\s*$",
      "unless": "online|isOnline|connection ===",
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/machines/MachineStatusDot.tsx",
        "apps/app/src/components/sidebar/RailBadgeRowIndicator.tsx",
        "plugins/account-usage/components/usage-rail.tsx",
        "plugins/provider-usage/app.tsx",
        "plugins/tasks/views/work/lifecycle-track.tsx",
        "plugins/monaco-editor/components/FileToolbar.tsx"
      ],
      "note": "A dot coloured by a ternary or `&&`. Presence dots, corner badges, meters and step tracks are excluded."
    },
    {
      "id": "state-icon-maps",
      "pattern": "(?:^\\s*(?:icon|name):\\s*|\\breturn\\s+(?:\\{\\s*name:\\s*)?|^\\s*[\\w\"-]+:\\s*(?:\\{\\s*icon:\\s*)?|[?:]\\s*)\"(?:CircleCheck|CircleX|CircleDashed)\"",
      "unless": "as const|fallback=|iconName=|\\? \"Circle\" : |Closed issue|\\| \"Spinner|<Chip ",
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/thread/ThreadStatusGlyph.tsx",
        "apps/app/src/components/thread/timeline/GeneratedConversationMessage.tsx",
        "apps/app/src/components/ui/app-toast.tsx",
        "standalone-plugins/glance/components/status-banner.tsx",
        "standalone-plugins/state-machines/src/ui/attention/CauseSummary.tsx",
        "standalone-plugins/state-machines/src/ui/graph/labels.ts",
        "standalone-plugins/workspace-github/app.tsx",
        "standalone-plugins/workspace-github/launchpad.ts"
      ],
      "note": "`CircleCheck`, `CircleX` or `CircleDashed` picked per state in a map, a `return` or a ternary. Replace the icon and its colour class with a `StatusTone`."
    },
    {
      "id": "local-mark-components",
      "pattern": "^\\s*(?:export\\s+)?(?:function\\s+|const\\s+)\\w*(?:Status|State|Run|Step|Health|Slip|Save|Working|Todo|Outcome|Verdict|Check)(?:Dot|Mark|Glyph|Icon|Indicator)\\b\\s*[(=]",
      "unless": "\\b(?:MachineStatusDot|TitledMachineStatusDot|ThreadStatusGlyph|PluginThreadRowStatusIndicator|TimelineStatusIndicator|TimelineWorkingDot|TimelineWorkingIndicator|showWorkingIndicator|experimental_ThreadStatusGlyph|TestThreadStatusGlyph|TodoStatusIcon|PullRequestStateIcon|StepIndicator|TaskWorkingDot|SlipDot|StatusIcon|StateGlyph|SaveIcon)\\b",
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "Local components that draw their own status mark. The app's shared marks and non-status glyphs are named in `unless`."
    },
    {
      "id": "css-status-marks",
      "pattern": "^\\s*\\.[a-z][a-z0-9-]*(?:status|state|health|run|step|presence)[a-z0-9-]*-(?:dot|mark|glyph|icon)(?:--[a-z0-9-]+)?\\s*[{,]",
      "fileTypes": ["css"],
      "note": "Plugin CSS classes that draw a status mark, one rule per state. Delete them with the markup that uses them."
    },
    {
      "id": "css-named-status-dots",
      "pattern": "^\\s*\\.(?:stm-(?:live|now|work|attention-since|triage-chip|triage-clear|pill)-dot|pa-dot)(?:-{1,2}[a-z0-9-]+)?\\s*[{,]",
      "fileTypes": ["css"],
      "note": "Status dots whose class names the rule above cannot guess: State Machines `.stm-live-dot`, `.stm-now-dot`, `.stm-work-dot`, `.stm-attention-since-dot`, `.stm-triage-chip-dot`, `.stm-triage-clear-dot`, `.stm-pill-dot`, and Project Actions `.pa-dot`. Per-state colours set through descendant selectors (`.stm-work--uncertain .stm-work-dot`) go with them."
    }
  ],
  "sites": [
    { "file": "apps/app/src/views/thread-detail/PaneTabStrip.tsx", "symbol": "AlertCircle (564, 615, 688)", "note": "A failed tab or item drawn with `AlertCircle`. `StatusDot tone=\"error\"`, the same mark as the map at line 268." },
    { "file": "apps/app/src/components/ui/managed-preview-link.tsx", "symbol": "dot (448)", "note": "`online` green, failed red, otherwise a ring, built over several lines. `StatusDot` with `active`, `error` and `neutral`." },
    { "file": "apps/app/src/views/RootComposeStartingChats.tsx", "symbol": "Starting chat… (76)", "note": "A spun `Loading` glyph for a chat that is starting. `StatusDot tone=\"active\"`; the words beside it stay." },
    { "file": "apps/app/src/components/settings/UpdatesSettingsSection.tsx", "symbol": "running ring (1241)", "note": "A spinning border ring around `ProviderAvatar` while it updates. `StatusDot tone=\"active\"` beside the avatar; the failed corner dot at 1247 is a count badge." },
    { "file": "plugins/automations/overview-view.tsx", "symbol": "AutomationRowLeading (217)", "note": "`CircleX` for failed and a spun `Loading` for running, as JSX attributes the icon rule cannot see. `StatusDot` with `error` and `active`, keeping `label`." },
    { "file": "plugins/automations/workflow-setup.tsx", "symbol": "Brief saved (763)", "note": "A green `CircleCheck` before \"Brief saved\". `StatusDot tone=\"success\"` (saved is Done, see Pick the tone); the green goes." },
    { "file": "plugins/account-usage/components/usage-footer.tsx", "symbol": "UsageLegend (955), SERVING_HALO (66), serving ring (1036)", "note": "The \"Serving now\" legend dot and the `ring-[3px]` halo that marks the account serving now on top of each `STATUS_DOT`. Serving is the account at work: draw it with `StatusDot tone=\"active\"` beside the row's state mark, and delete the halo map." },    { "file": "standalone-plugins/pursue/plan-runs.tsx", "symbol": "presentation (23)", "note": "Run kinds mapped to `Loading`, `ListTodo` and others with their own colours, spun with `motion-safe:animate-spin`. A `StatusTone` per kind." },
    { "file": "standalone-plugins/workspace-github/components/glyphs.tsx", "symbol": "ChecksGlyph (63)", "note": "`Check`, `CircleX` and `Clock` for checks passing, failing and running, each as JSX. `StatusDot` with `result`, `error` and `active`, keeping each `aria-label` as `label`." },
    { "file": "standalone-plugins/chat-topics/app.tsx", "symbol": "running roll (275)", "note": "A still `Spinner` glyph before the count of running chats. `StatusDot tone=\"active\"`." },
    { "file": "standalone-plugins/chat-groups/app.tsx", "symbol": "working glyphs (284, 366)", "note": "A still `Spinner` for a working group and for a row with working children. The row takes `experimental_ThreadStatusGlyph`; the group heading takes `StatusDot tone=\"active\"`." },
    { "file": "standalone-plugins/chat-topics/components/row-rail.tsx", "symbol": "RowMarkGlyph (160)", "note": "Hand-drawn running arc (`.ctf-row-mark-spin`, line 164) beside `StatusDot`s on feed rows, handed over by Spinners. `experimental_ThreadStatusGlyph` with the thread's `indicator` and `useSidebarThreadRowStatus`; delete `.ctf-row-mark-spin` (`app.css:1365`) and its entries at `:80`, `:824` and `:2184`." },
    { "file": "standalone-plugins/branch-tree/app.tsx", "symbol": "row mark (388)", "note": "Draws `useSidebarThreadRowStatus` as an icon name with its own `bt-spin`. Render `experimental_ThreadStatusGlyph` with `rowStatus` instead." },
    { "file": "standalone-plugins/report-bug/app.tsx", "symbol": "sent badge (189)", "note": "A hand-drawn green check in a tinted circle with a halo, styled by `.report-bug-badge-circle` and `.report-bug-badge-halo`. `SuccessCheck size=\"lg\" animate` ([Success check](../components/success-check.md)); the sparkles stay." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**121 matching lines in 43 files** (app 35 · plugins 35 · standalone plugins 48 · other packages 3), plus 14 listed by hand.

### `dot-tone-maps` — 49 lines in 9 files

Tone maps that colour a hand-drawn dot: a state key mapped to a status `bg-*`, or a `dot`, `dotClass` or `dotClassName` field. Replace with a `StatusTone` map and `StatusDot`. The Work rail's signal dots are a nav mark ([Count badges](count-badges.md)).

| File | Lines |
| --- | --- |
| [apps/app/src/components/settings/BrowserSettingsSection.tsx](../../../apps/app/src/components/settings/BrowserSettingsSection.tsx) | 47, 48 |
| [apps/app/src/components/settings/VersionOverview.tsx](../../../apps/app/src/components/settings/VersionOverview.tsx) | 8, 9, 10, 11, 12, 13, 14 |
| [apps/app/src/components/thread/timeline/PreviewActivityRow.tsx](../../../apps/app/src/components/thread/timeline/PreviewActivityRow.tsx) | 59, 60, 61, 62, 63, 64, 65, 66 |
| [apps/app/src/views/thread-detail/PaneTabStrip.tsx](../../../apps/app/src/views/thread-detail/PaneTabStrip.tsx) | 268, 269, 270 |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | 463, 471, 476, 479, 481 |
| [plugins/account-pool/NativeClaudeProfiles.tsx](../../../plugins/account-pool/NativeClaudeProfiles.tsx) | 87, 88, 89, 90, 93, 95, 96, 203, 205, 207 |
| [plugins/account-usage/components/usage-footer.tsx](../../../plugins/account-usage/components/usage-footer.tsx) | 49, 50, 51, 52, 53, 54 |
| [plugins/tasks/views/detail/meta.tsx](../../../plugins/tasks/views/detail/meta.tsx) | 10, 15, 20, 30 |
| [standalone-plugins/local-voice/app.tsx](../../../standalone-plugins/local-voice/app.tsx) | 11, 12, 14, 15 |

### `dot-tone-ternaries` — 5 lines in 5 files

A dot coloured by a ternary or `&&`. Presence dots, corner badges, meters and step tracks are excluded.

| File | Lines |
| --- | --- |
| [apps/app/src/components/thread/terminal/TerminalFrame.tsx](../../../apps/app/src/components/thread/terminal/TerminalFrame.tsx) | 121 |
| [apps/app/src/components/thread/timeline/TurnGitPill.tsx](../../../apps/app/src/components/thread/timeline/TurnGitPill.tsx) | 178 |
| [apps/app/src/views/home-orientation/HomeOrientation.tsx](../../../apps/app/src/views/home-orientation/HomeOrientation.tsx) | 289 |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | 226 |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | 1223 |

### `state-icon-maps` — 29 lines in 16 files

`CircleCheck`, `CircleX` or `CircleDashed` picked per state in a map, a `return` or a ternary. Replace the icon and its colour class with a `StatusTone`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/machines/ServerMoveOverlayView.tsx](../../../apps/app/src/components/machines/ServerMoveOverlayView.tsx) | 36, 41 |
| [apps/app/src/components/plugin/management/plugin-status.ts](../../../apps/app/src/components/plugin/management/plugin-status.ts) | 28 |
| [apps/app/src/components/settings/UpdatesSettingsSection.tsx](../../../apps/app/src/components/settings/UpdatesSettingsSection.tsx) | 1911 |
| [apps/app/src/components/thread/timeline/ChildActivityRow.tsx](../../../apps/app/src/components/thread/timeline/ChildActivityRow.tsx) | 34, 35 |
| [apps/app/src/components/thread/timeline/TimelineTurnActivityLine.tsx](../../../apps/app/src/components/thread/timeline/TimelineTurnActivityLine.tsx) | 47, 55, 59 |
| [apps/app/src/components/tools/PluginCapabilities.tsx](../../../apps/app/src/components/tools/PluginCapabilities.tsx) | 68, 76 |
| [apps/app/src/lib/pull-request-display.ts](../../../apps/app/src/lib/pull-request-display.ts) | 75 |
| [packages/domain/src/update-state.ts](../../../packages/domain/src/update-state.ts) | 33, 65, 69 |
| [plugins/automations/detail-view.tsx](../../../plugins/automations/detail-view.tsx) | 396, 406 |
| [plugins/automations/overview-view.tsx](../../../plugins/automations/overview-view.tsx) | 528 |
| [plugins/automations/workflow-draft-reader.tsx](../../../plugins/automations/workflow-draft-reader.tsx) | 305, 306 |
| [plugins/automations/workflow-run-history.tsx](../../../plugins/automations/workflow-run-history.tsx) | 77, 79 |
| [standalone-plugins/state-machines/src/ui/graph/Canvas.tsx](../../../standalone-plugins/state-machines/src/ui/graph/Canvas.tsx) | 1860 |
| [standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx](../../../standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx) | 73, 639 |
| [standalone-plugins/state-machines/src/ui/sidebar/project-sidebar.tsx](../../../standalone-plugins/state-machines/src/ui/sidebar/project-sidebar.tsx) | 319 |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | 164, 167, 179 |

### `local-mark-components` — 7 lines in 7 files

Local components that draw their own status mark. The app's shared marks and non-status glyphs are named in `unless`.

| File | Lines |
| --- | --- |
| [plugins/automations/workflow-run-history.tsx](../../../plugins/automations/workflow-run-history.tsx) | 63 |
| [plugins/connect/app.tsx](../../../plugins/connect/app.tsx) | 275 |
| [plugins/monaco-editor/components/FileToolbar.tsx](../../../plugins/monaco-editor/components/FileToolbar.tsx) | 120 |
| [standalone-plugins/chat-topics/components/state-dot.tsx](../../../standalone-plugins/chat-topics/components/state-dot.tsx) | 50 |
| [standalone-plugins/glance/components/shared.tsx](../../../standalone-plugins/glance/components/shared.tsx) | 144 |
| [standalone-plugins/state-machines/src/ui/primitives.tsx](../../../standalone-plugins/state-machines/src/ui/primitives.tsx) | 57 |
| [standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx](../../../standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx) | 58 |

### `css-status-marks` — 15 lines in 4 files

Plugin CSS classes that draw a status mark, one rule per state. Delete them with the markup that uses them.

| File | Lines |
| --- | --- |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 2319, 2418, 2426, 2429, 2432, 2433 |
| [standalone-plugins/state-machines/src/styles/base.css](../../../standalone-plugins/state-machines/src/styles/base.css) | 306, 314, 319, 324, 329, 333 |
| [standalone-plugins/state-machines/src/styles/graph.css](../../../standalone-plugins/state-machines/src/styles/graph.css) | 409, 417 |
| [standalone-plugins/stats/app.css](../../../standalone-plugins/stats/app.css) | 95 |

### `css-named-status-dots` — 16 lines in 5 files

Status dots whose class names the rule above cannot guess: State Machines `.stm-live-dot`, `.stm-now-dot`, `.stm-work-dot`, `.stm-attention-since-dot`, `.stm-triage-chip-dot`, `.stm-triage-clear-dot`, `.stm-pill-dot`, and Project Actions `.pa-dot`. Per-state colours set through descendant selectors (`.stm-work--uncertain .stm-work-dot`) go with them.

| File | Lines |
| --- | --- |
| [standalone-plugins/project-actions/app.css](../../../standalone-plugins/project-actions/app.css) | 304, 311, 314, 317, 320 |
| [standalone-plugins/state-machines/src/styles/attention.css](../../../standalone-plugins/state-machines/src/styles/attention.css) | 321 |
| [standalone-plugins/state-machines/src/styles/base.css](../../../standalone-plugins/state-machines/src/styles/base.css) | 209, 259 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 232, 868, 950, 1076 |
| [standalone-plugins/state-machines/src/styles/overview.css](../../../standalone-plugins/state-machines/src/styles/overview.css) | 167, 174, 178, 198 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/views/thread-detail/PaneTabStrip.tsx](../../../apps/app/src/views/thread-detail/PaneTabStrip.tsx) | `AlertCircle (564, 615, 688)` | A failed tab or item drawn with `AlertCircle`. `StatusDot tone="error"`, the same mark as the map at line 268. |
| [apps/app/src/components/ui/managed-preview-link.tsx](../../../apps/app/src/components/ui/managed-preview-link.tsx) | `dot (448)` | `online` green, failed red, otherwise a ring, built over several lines. `StatusDot` with `active`, `error` and `neutral`. |
| [apps/app/src/views/RootComposeStartingChats.tsx](../../../apps/app/src/views/RootComposeStartingChats.tsx) | `Starting chat… (76)` | A spun `Loading` glyph for a chat that is starting. `StatusDot tone="active"`; the words beside it stay. |
| [apps/app/src/components/settings/UpdatesSettingsSection.tsx](../../../apps/app/src/components/settings/UpdatesSettingsSection.tsx) | `running ring (1241)` | A spinning border ring around `ProviderAvatar` while it updates. `StatusDot tone="active"` beside the avatar; the failed corner dot at 1247 is a count badge. |
| [plugins/automations/overview-view.tsx](../../../plugins/automations/overview-view.tsx) | `AutomationRowLeading (217)` | `CircleX` for failed and a spun `Loading` for running, as JSX attributes the icon rule cannot see. `StatusDot` with `error` and `active`, keeping `label`. |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | `Brief saved (763)` | A green `CircleCheck` before "Brief saved". `StatusDot tone="success"` (saved is Done, see Pick the tone); the green goes. |
| [plugins/account-usage/components/usage-footer.tsx](../../../plugins/account-usage/components/usage-footer.tsx) | `UsageLegend (955), SERVING_HALO (66), serving ring (1036)` | The "Serving now" legend dot and the `ring-[3px]` halo that marks the account serving now on top of each `STATUS_DOT`. Serving is the account at work: draw it with `StatusDot tone="active"` beside the row's state mark, and delete the halo map. |
| [standalone-plugins/pursue/plan-runs.tsx](../../../standalone-plugins/pursue/plan-runs.tsx) | `presentation (23)` | Run kinds mapped to `Loading`, `ListTodo` and others with their own colours, spun with `motion-safe:animate-spin`. A `StatusTone` per kind. |
| [standalone-plugins/workspace-github/components/glyphs.tsx](../../../standalone-plugins/workspace-github/components/glyphs.tsx) | `ChecksGlyph (63)` | `Check`, `CircleX` and `Clock` for checks passing, failing and running, each as JSX. `StatusDot` with `result`, `error` and `active`, keeping each `aria-label` as `label`. |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | `running roll (275)` | A still `Spinner` glyph before the count of running chats. `StatusDot tone="active"`. |
| [standalone-plugins/chat-groups/app.tsx](../../../standalone-plugins/chat-groups/app.tsx) | `working glyphs (284, 366)` | A still `Spinner` for a working group and for a row with working children. The row takes `experimental_ThreadStatusGlyph`; the group heading takes `StatusDot tone="active"`. |
| [standalone-plugins/chat-topics/components/row-rail.tsx](../../../standalone-plugins/chat-topics/components/row-rail.tsx) | `RowMarkGlyph (160)` | Hand-drawn running arc (`.ctf-row-mark-spin`, line 164) beside `StatusDot`s on feed rows, handed over by Spinners. `experimental_ThreadStatusGlyph` with the thread's `indicator` and `useSidebarThreadRowStatus`; delete `.ctf-row-mark-spin` (`app.css:1365`) and its entries at `:80`, `:824` and `:2184`. |
| [standalone-plugins/branch-tree/app.tsx](../../../standalone-plugins/branch-tree/app.tsx) | `row mark (388)` | Draws `useSidebarThreadRowStatus` as an icon name with its own `bt-spin`. Render `experimental_ThreadStatusGlyph` with `rowStatus` instead. |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | `sent badge (189)` | A hand-drawn green check in a tinted circle with a halo, styled by `.report-bug-badge-circle` and `.report-bug-badge-halo`. `SuccessCheck size="lg" animate` ([Success check](../components/success-check.md)); the sparkles stay. |

<!-- inventory:end -->

## Open questions

- Chat Topics `.ct-presence-dot` ([`app.css:2319`](../../../standalone-plugins/chat-topics/app.css)) draws the SDK presence states (`running`, `watching`, `warning`, `attention`, `error`, `paused`) as a 9 px dot on the corner of a 26 px tile, but `StatusDot` is 12 px with no corner form and `NavBadgeMark` has only `neutral`, `attention` and `failed`. **Until decided:** leave `.ct-presence-dot` and its rules as they are.
- Chat Topics `StateDot` ([`state-dot.tsx:50`](../../../standalone-plugins/chat-topics/components/state-dot.tsx)) draws `StatusDot` for `need`, `failed`, `que` and `done`, but its own ink arc with an agent count for `run`, `stop`, `blk`, `ext` and `idle`: `DESIGN.md` makes Running ink in the sidebar while `StatusDot tone="active"` is `text-timeline-accent`, and no tone means Blocked, Stopping or External. **Until decided:** leave `StateDot` as it is.
- [`TurnGitPill.tsx:178`](../../../apps/app/src/components/thread/timeline/TurnGitPill.tsx) draws "Not pushed" as an amber ring, and a commit that is not pushed yet could be `pending` or `warning`. **Until decided:** use `StatusDot tone="pending"`; the row asks nothing of the person, and amber is for work waiting on the owner.
- Connect's local `StatusDot` ([`plugins/connect/app.tsx:275`](../../../plugins/connect/app.tsx)) marks "Connected" (`ok`, line 1451), "Reconnecting…" (`warn`, pulsing, line 1491) and off (`muted`, line 1548); remote access may be a status or a connection that keeps its own dot, like the avatar's. **Until decided:** leave Connect's `StatusDot` and its CSS as they are.
- `MachineStatusDot` ([`MachineStatusDot.tsx`](../../../apps/app/src/components/machines/MachineStatusDot.tsx)) mixes presence (`online`, `offline`) with the status tones `attention` and `failed`. **Until decided:** leave the whole component, as the Leave alone row says.
- `.stm-now-dot--breathing` (`inspector.css:950`) pulses a live inspector's current step, and that step may count as live work being the subject, where `DESIGN.md` lets the arc spin. **Until decided:** draw `StatusDot tone="active"` still; it spins only in the three places `DESIGN.md` names.
