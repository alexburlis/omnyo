# Label chips

Hand-made word pills, tags and tinted state pills move onto the shared tag components. Target: [`Badge`](../components/badge.md) for a word that names something, `StatusBadge` for a state with a colour, and `MetaChip` for a glyph with a tooltip (both in [Status row](../components/status-row.md)). There is no shared `Pill`: the one named in [`apps/app/src/components/ui/README.md:23`](../../../apps/app/src/components/ui/README.md) does not exist, so read it as `Badge` or `StatusBadge`.

[`DESIGN.md`, Components](../../../DESIGN.md) puts it in two lines: "A state with a colour is a `StatusBadge`, never a tinted `Badge`", and "A small glyph or count with meaning → `MetaChip`". The old code instead builds each pill from `rounded-*`, a grey or tinted fill, 4 to 8 px side padding and a 10 to 12 px text size, or styles a `-pill`, `-chip` or `-badge` class in plugin CSS. On 17 December 2026 there are four copies of `SettingsBadge` alone, and the tinted state pills use five fill strengths (`/10`, `/12`, `/14`, `/15`, `/16`).

| Site | Family |
| --- | --- |
| A number in a pill | [Count badges](count-badges.md). The Canvas project switcher's grey pills (`project-switcher.tsx`) hold a count at line 95 and a word at 121 on the same classes, so that file is excluded from the pill rule and both are listed by hand: the count on Count badges, "New" here. |
| A status dot or icon on its own, with no word | [Status marks](status-marks.md) |
| The dot inside a state pill (`.stm-pill-dot`, `.stm-triage-chip-dot`) | [Status marks](status-marks.md) counts the dot; the CSS rule here skips `-dot` classes. Moving the pill deletes both. |
| A chip you can press, toggle or remove (filters, sort, mentions, attachments) | Not a label. Leave alone, or [Buttons](buttons.md) and [Attachments](attachments.md) |
| A tinted box with a sentence in it | [Notices](notices.md) |
| A glyph in a tinted square or circle | [Icon tiles](icon-tiles.md) |
| A local component named `Pill`, `Chip`, `Badge`, `SettingsBadge`, `InlineBadge` or `StatusChip` | Here, not [Plugin-local primitives](plugin-local-primitives.md): this family is the more specific one. |
| The tint classes themselves (`bg-success/12`) outside a pill | [Status fills](status-fills.md). Pills keep their tint inside `StatusBadge`; the status-fills rules skip lines that also set a status text colour. |

## Spot it

| Variant | What it looks like | Example |
| --- | --- | --- |
| `SettingsBadge` clone | `rounded-sm border border-border bg-muted/40 px-1.5 py-0.5 text-2xs leading-none text-subtle-foreground` | [`settings-section.tsx:125`](../../../apps/app/src/components/ui/settings-section.tsx), [`plugins/account-pool/AccountListRow.tsx:18`](../../../plugins/account-pool/AccountListRow.tsx), [`MachinePicker.tsx:49`](../../../apps/app/src/components/pickers/MachinePicker.tsx) |
| Quiet word pill | `rounded-*` with `bg-state-hover`, `bg-muted`, `bg-secondary` or `bg-surface-recessed`, `px-1` to `px-2`, `text-2xs` or `text-xs`, holding a word | [`plugins/automations/workflow-panel.tsx:158`](../../../plugins/automations/workflow-panel.tsx) (`IntakeTag`), [`plugins/team-chat/app/ChannelTimeline.tsx:444`](../../../plugins/team-chat/app/ChannelTimeline.tsx) ("Bot"), [`standalone-plugins/canvas/components/project.tsx:3044`](../../../standalone-plugins/canvas/components/project.tsx). The same pill without a text size of its own, inheriting it from the row (team-chat `ThreadsView.tsx:140` channel chip, `app.tsx:663` bookmark chip), or at 13 px (chat-groups `app.tsx:248` project chip), is listed by hand. |
| Outlined word pill | `rounded-*` with `border border-border` (or `-hairline`) or `ring-1 ring-inset ring-border`, no fill, `px-1` to `px-2`, a small text size, holding a word or a name | [`ThreadContinueControl.tsx:550`](../../../apps/app/src/components/thread/ThreadContinueControl.tsx) ("Failed"), [`OnboardingViews.tsx:1314`](../../../apps/app/src/components/onboarding/OnboardingViews.tsx), [`plugins/tasks/views/board/index.tsx:457`](../../../plugins/tasks/views/board/index.tsx) (label tag with a colour dot), [`SlackImportView.tsx:1505`](../../../plugins/team-chat/app/SlackImportView.tsx) (public or private), Workspace GitHub reviewer, assignee and label chips ([`inspector.tsx`](../../../standalone-plugins/workspace-github/components/inspector.tsx) 1026, 1435, 1470). The PR state pill in [`ThreadMetadataContent.tsx:533`](../../../apps/app/src/components/secondary-panel/ThreadMetadataContent.tsx) (`bg-background`, inherited size, a state glyph) is listed by hand. |
| Tinted state pill | `rounded-full bg-success/12 … text-success-foreground` or another tone, with a word | [`OnboardingViews.tsx:469`](../../../apps/app/src/components/onboarding/OnboardingViews.tsx), [`DecisionView.tsx:880`](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx); "Running" on `bg-surface-selected` in [`ChatSidebar.tsx:894`](../../../plugins/team-chat/app/ChatSidebar.tsx) (listed by hand) |
| Glyph chip | A glyph whose meaning is only in `title`, `aria-label` or `sr-only` text: `<span className="flex shrink-0" title={…}><PriorityIcon /><span className="sr-only">…</span></span>`, `<span role="img" title={kind.label} aria-label={kind.label}>` | [`plugins/tasks/views/board/index.tsx`](../../../plugins/tasks/views/board/index.tsx) 70 and 444, [`plugins/automations/bots-sidebar.tsx:349`](../../../plugins/automations/bots-sidebar.tsx), Chat Topics `RowChip` |
| Tinted tone map | A `Record` from a state to `bg-<tone>/N text-<tone>-text` for a pill | [`HomeOrientation.tsx:69`](../../../apps/app/src/views/home-orientation/HomeOrientation.tsx), [`standalone-plugins/glance/components/shared.tsx:22`](../../../standalone-plugins/glance/components/shared.tsx), [`standalone-plugins/canvas/components/item-share.tsx:78`](../../../standalone-plugins/canvas/components/item-share.tsx) |
| Recoloured `Badge` | `Badge` with a colour or type size in `className` | [`TurnGitPill.tsx:285`](../../../apps/app/src/components/thread/timeline/TurnGitPill.tsx), [`PluginOfficialBadge.tsx:5`](../../../apps/app/src/components/plugin/management/PluginOfficialBadge.tsx), [`MachineSettingsView.tsx:715`](../../../apps/app/src/views/MachineSettingsView.tsx) |
| Plugin CSS chip | A `-pill`, `-chip`, `-badge` or `-tag` class with a `data-tone` or `--tone` modifier | [`state-machines/src/styles/base.css:195`](../../../standalone-plugins/state-machines/src/styles/base.css) (`.stm-pill`), [`inline-ui/app.css:228`](../../../standalone-plugins/inline-ui/app.css) (`.omnyo-inline-badge`), [`workdesk/app.css:451`](../../../standalone-plugins/workdesk/app.css) (`.wd-chip`) |
| Plugin CSS chip under another name | The same small bordered or tinted word pill, on a class without that suffix, or toned by a separate class | Sentry `.sentry-state` with `.sentry-state-active` and `.sentry-regressed` ([`style.css:422`](../../../standalone-plugins/sentry/src/ui/style.css)), `.sentry-effort` (`:584`); State Machines `.stm-token` and `.stm-token--muted` ([`inspector.css:466`](../../../standalone-plugins/state-machines/src/styles/inspector.css)), `.stm-outline-trigger` ([`chrome.css:860`](../../../standalone-plugins/state-machines/src/styles/chrome.css)); Storage Retention's `.wt-badge` tones `.wt-dirty`, `.wt-unmerged`, `.wt-unavailable` ([`worktrees/style.css:350`](../../../plugins/storage-retention/src/worktrees/style.css)) |
| Plugin CSS chip in JSX | The markup that draws a plugin chip class | `<span className="wt-badge wt-dirty">Uncommitted edits</span>` in [`worktrees/app.tsx`](../../../plugins/storage-retention/src/worktrees/app.tsx) 85, 1720, 1724 and [`git-retention-panel.tsx`](../../../plugins/storage-retention/src/worktrees/git-retention-panel.tsx) 261, 264 |

```tsx
// SettingsBadge clone — apps/app/src/components/ui/settings-section.tsx:125
export function SettingsBadge({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 rounded-sm border border-border bg-muted/40 px-1.5 py-0.5 text-2xs leading-none text-subtle-foreground">
      {children}
    </span>
  );
}

// Quiet word pill — plugins/team-chat/app/ChannelTimeline.tsx:444
<span className="rounded-md bg-surface-recessed px-1.5 py-0 text-2xs font-medium text-muted-foreground">
  Bot
</span>

// Tinted tone map — apps/app/src/views/home-orientation/HomeOrientation.tsx:66
const HOME_STATUS_KIND_CLASS =
  "inline-flex h-5 w-26 shrink-0 items-center justify-center truncate rounded-full px-2 text-2xs font-medium";
const HOME_KIND_TONE_CLASS: Record<HomeRowKind, string> = {
  question: "bg-surface-attention text-foreground",
  result: "bg-success/12 text-success-foreground",
  returned: "bg-state-hover text-muted-foreground",
  problem: "bg-warning/15 text-warning-text",
  failed: "bg-destructive/10 text-destructive-text",
  …
};

// Recoloured Badge — apps/app/src/components/thread/timeline/TurnGitPill.tsx:285
<Badge variant="outline" size="sm" className="text-warning-text">forced</Badge>
```

```css
/* Plugin CSS chip — standalone-plugins/state-machines/src/styles/base.css */
.stm-pill { … }
.stm-pill--success { … }
.stm-pill--warning { … }
.stm-pill--danger { … }
```

## Recipe

### Pick the target

| The pill holds | Target |
| --- | --- |
| A word or name that does not change while you look: "Bot", "Archived", "Original chat", a version, a branch, a role | `Badge variant="outline"`, `size="sm"` beside small text |
| A filled tag in a menu or a dense list | `Badge variant="secondary"` |
| A state: Running, Needs you, Failed, Ready, Done, Waiting | `StatusBadge tone={…}` (map the state with the table in [Status marks](status-marks.md#pick-the-tone)) |
| A glyph, maybe with a short number, that needs a tooltip to explain it | `MetaChip icon description label? tone?` |
| The one tag on a screen that must stand out ("Owner", "New") | `Badge variant="default"`, at most once on a screen |
| A broken item ("Path not found") | `Badge variant="destructive"` |

### Imports

| Where | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { Badge } from "@omnyo/shared-ui/badge";` `import { StatusBadge, type StatusTone } from "@omnyo/shared-ui/status-row";` `import { MetaChip } from "@omnyo/shared-ui/meta-chip";` |
| `plugins/*` | `@/components/ui/badge`, `@/components/ui/status-row`, `@/components/ui/meta-chip` |
| `standalone-plugins/*` in this repository | `@omnyo/shared-ui/badge` and the others, like their other shared imports today ([`canvas/components/item-share.tsx:11`](../../../standalone-plugins/canvas/components/item-share.tsx)) |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/badge.json` (needs `class-variance-authority`), `status-row.json` or `meta-chip.json`, then `@/components/ui/<module>` |

### `SettingsBadge` clone and quiet word pill

```tsx
// Before — plugins/team-chat/app/ChannelTimeline.tsx:444
<span className="rounded-md bg-surface-recessed px-1.5 py-0 text-2xs font-medium text-muted-foreground">Bot</span>

// After
<Badge variant="outline" size="sm">Bot</Badge>
```

- `SettingsBadge` in [`settings-section.tsx:125`](../../../apps/app/src/components/ui/settings-section.tsx) becomes a thin wrapper or goes: `<Badge variant="outline" size="sm" className="shrink-0">{children}</Badge>`. Its callers (`MachinesSettingsSection.tsx:427` and others) keep working. The plugin copies in `AccountListRow.tsx:18`, `provider-usage/settings.tsx:42` and `storage-retention/app.tsx:1857` import `Badge` directly.
- Keep only width classes on `className` (`shrink-0`, `max-w-40`). Drop text size, colour, radius, padding and `leading-*`. Pass `title` when a `max-w-*` can cut the word.
- A glyph and a word go in one `span` inside the badge: `<Badge variant="outline" size="sm"><span className="flex items-center gap-1"><Icon name="GitBranch" aria-hidden="true" className="size-3" />{name}</span></Badge>` ([Badge](../components/badge.md), States).
- Sizes change: `Badge sm` is 18 px high at `text-xs` (22 px on a phone), where the old pills were 16 to 20 px at 10 or 11 px. Check that tight rows still fit.
- A quiet pill with no text size of its own (team-chat `ThreadsView.tsx:140`, the bookmark `span` at `app.tsx:663`) takes `Badge variant="secondary"` at the default size beside 14 px text, `size="sm"` beside 12 px text. A `title` it carries for a cut-off URL stays, on a `span` inside the badge.
- A bare word with no pill around it that another plugin draws as a pill (branch-tree's "Original" at `app.tsx:365`, 9 px with `title="Original chat"`; Canvas draws the same label at `project.tsx:348`) becomes `<Badge variant="secondary" size="sm">Original chat</Badge>`; drop the `title`.

### Outlined word pill

```tsx
// Before — standalone-plugins/workspace-github/components/inspector.tsx:1468
<li
  key={label}
  className="flex items-center gap-1.5 rounded px-1.5 py-0.5 text-xs text-foreground ring-1 ring-inset ring-border"
>
  <LabelSwatch color={labelColors[label]} />
  {label}
</li>

// After — the list item keeps its role, the badge draws the pill
<li key={label}>
  <Badge variant="outline" size="sm">
    <span className="flex items-center gap-1.5">
      <LabelSwatch color={labelColors[label]} />
      {label}
    </span>
  </Badge>
</li>
```

- `outline` is `border-border bg-background`, so the pill gains the page fill. The ring-drawn pills (`ring-1 ring-inset ring-border`) become a real border.
- A leading mark (a GitHub label swatch, a task label's colour dot, an `Avatar`, `PullRequestStateIcon`) goes inside the badge in one `span` with the word, as above. The colour of a label is not a state: keep the dot, never tint the badge.
- A word inside that names a state ("Failed" in a menu option, a reviewer's "Approved") is a `StatusBadge` instead: `<StatusBadge tone="error">Failed</StatusBadge>`. Workspace GitHub's reviewer chips keep the login in an outline `Badge` and put the review state beside it as `StatusBadge` (from `reviewStateClass`).

### Tinted state pill and tinted tone map

```tsx
// Before — apps/app/src/views/home-orientation/HomeOrientation.tsx
<span className={cn(HOME_STATUS_KIND_CLASS, HOME_KIND_TONE_CLASS[kind])}>{label}</span>

// After
const HOME_KIND_TONE: Record<HomeRowKind, StatusTone> = {
  question: "warning",
  result: "result",
  returned: "neutral",
  problem: "warning",
  runs: "neutral",
  chain: "neutral",
  failed: "error",
};
<StatusBadge tone={HOME_KIND_TONE[kind]} className="w-26 justify-center">{label}</StatusBadge>
```

- `StatusBadge` takes `tone`, `children` and `className` only. It is 20 px high, `rounded-full px-2 text-xs font-medium`, with `data-tone`. It sets no `data-type-scale`, and needs none: `text-xs` always uses the chrome scale on iOS ([Type, iOS Dynamic Type](../foundations/type.md#ios-dynamic-type)), so it grows with a `Badge` beside it. The fills per tone are in [`status-row.tsx:12`](../../../packages/shared-ui/src/components/ui/status-row.tsx): `active` is `bg-timeline-accent/12`, `result` `bg-success/12`, `warning` `bg-status-needs-you/16`, `error` `bg-destructive/10`, and the other three `bg-state-hover`.
- The old pills mix amber `bg-warning/15 text-warning-text` (orange) and needs-you `bg-surface-attention`. Both become `warning`, which draws the needs-you amber. That is a visible change for the orange ones, and it is intended: orange `--warning` is for `Alert variant="warning"` only ([Status tones, Attention or warning](../foundations/status-tones.md#attention-or-warning)).
- A state pill that also had a dot or icon (`Pill` with `.stm-pill-dot`, `ReviewChip`) puts `StatusDot` inside and adds `gap-1`, which `StatusBadge` does not set: `<StatusBadge tone="warning" className="gap-1"><StatusDot tone="warning" />Needs review</StatusBadge>`, as `workflow-progress.tsx:939` does. Or drop the glyph when the word says it.
- `TeamSettingsPage.tsx:104` already renders `StatusBadge` but repaints it per role with `ROLE_BADGE_CLASS` (`bg-foreground text-background` for owner, a `border-foreground` outline for admin). A role is not a state: use `Badge` (`default` for owner, `outline` for admin and member).

### Recoloured `Badge`

```tsx
// Before — apps/app/src/components/thread/timeline/TurnGitPill.tsx:285
<Badge variant="outline" size="sm" className="text-warning-text">forced</Badge>

// After — a plain tag, or a state if "forced" must warn
<Badge variant="outline" size="sm">forced</Badge>
<StatusBadge tone="warning">forced</StatusBadge>
```

- Drop colour and type size from `className` (`text-2xs`, `text-muted-foreground`, `text-subtle-foreground`, `text-warning-text`). [Badge](../components/badge.md), Rules: "Don't change the type size or text colour with `className`."
- [`MachineSettingsView.tsx:715`](../../../apps/app/src/views/MachineSettingsView.tsx) tints a `Badge` inside a `Link` ("N to fix", `border-attention/50 bg-surface-attention text-warning-text` with a hover). It becomes `StatusBadge tone="warning"` inside the same `Link`; the link keeps its focus ring and owns the hover.

### Glyph chips

```tsx
// Before — plugins/tasks/views/board/index.tsx:74
<span title={description} className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-state-hover px-1.5 text-2xs font-medium tabular-nums text-muted-foreground">
  <Icon name={icon} aria-hidden="true" className="size-3 shrink-0" />
  <span aria-hidden="true">{label}</span>
  <span className="sr-only">{description}</span>
</span>

// After
<MetaChip icon={icon} label={label} description={description} />
```

`MetaChip` is focusable (`tabIndex={0}`, `role="img"`, `aria-label={description}`) and shows `description` in a tooltip; its hit area grows by 4 px (8 px on a coarse pointer) with a `before:` inset. Tones: `neutral` (`bg-state-hover`), `attention` (`bg-surface-attention`), `success` (`bg-success/12`), `error` (`bg-destructive/10`) ([`meta-chip.tsx`](../../../packages/shared-ui/src/components/ui/meta-chip.tsx)). Chat Topics `RowChip` ([`row-rail.tsx:78`](../../../standalone-plugins/chat-topics/components/row-rail.tsx)) already has the same props; it becomes `MetaChip` and `.ct-meta` goes.

### Plugin CSS chip

Render the shared component and delete the class with all its modifiers. Map each modifier by meaning:

| Plugin modifier | Target |
| --- | --- |
| `--success`, `--positive`, `[data-tone="success"]` | `StatusBadge tone="result"` when it is a result worth seeing, otherwise `success` |
| `--warning`, `--warn`, `--attention`, `[data-warning]` | `StatusBadge tone="warning"` |
| `--danger`, `--negative`, `--failed`, `--problem`, `[data-tone="error"]` | `StatusBadge tone="error"` |
| `--info`, `--muted`, `--plain`, `--neutral`, `--none`, no modifier | `Badge variant="outline"`, or `StatusBadge tone="neutral"` when it names a state |
| `--selected`, `--current` | Not a label: the chip is a control. Leave alone. |

A chip class without the suffix moves the same way, and so do the classes that tone it:

| Plugin class | Target |
| --- | --- |
| Storage Retention `.wt-badge` ([`worktrees/style.css:340`](../../../plugins/storage-retention/src/worktrees/style.css)) with `.wt-unavailable`, `.wt-dirty` (amber at 10 %, through the `--wt-amber` alias) and `.wt-unmerged` (`--wt-purple`, the PR merged colour, at 9 %) | "Unavailable" `StatusBadge tone="error"`, "Uncommitted edits" `StatusBadge tone="warning"`, "Check failed" (`git-retention-panel.tsx:264`) `StatusBadge tone="error"`, "N to review" (`:261`) `Badge variant="outline" size="sm"`. `ComparisonBadge` (`worktrees/app.tsx:85`) names a branch's state against its base: `StatusBadge`, with `.wt-unmerged` (Ahead, Diverged) as `active`; keep the purple only if it is read as a PR state, whose marks keep their own `--pr-merged` language ([Status tones](../foundations/status-tones.md)). Change each JSX use, then delete the four classes. |
| Sentry `.sentry-state` (5 px radius, `--sentry-line` border, `text-xs`), `.sentry-state-active`, `.sentry-regressed`; used at `issue-card.tsx` 88 and 94, `view.tsx` 311, 676, 952, 977, `investigations.tsx:110` | `Badge variant="outline" size="sm"`; "Regressed" becomes `StatusBadge tone="error"`, the active state `StatusBadge tone="active"` |
| Sentry `.sentry-effort` (4 px, accent at 12 %, "{level} effort", `view.tsx:307`) | `Badge variant="secondary" size="sm"` |
| State Machines `.stm-token` (24 px, 7 px radius, hairline border on `--surface-raised`) and `.stm-token--muted`; outcome names, "No model chosen" and the model with its reasoning level (`StateInspector.tsx` 466, 491, 494) | `Badge variant="outline"`; the muted one `variant="secondary"` |
| State Machines `.stm-outline-trigger` (20 px rounded-full hairline pill naming a transition's trigger, `Outline.tsx:315`), the twin of `.stm-trigger-pill` | `Badge variant="outline" size="sm"`. The dashed border on `--secondary` transitions (`chrome.css:877`) has no `Badge` look: keep that one rule until it has one. |

```tsx
// Before — plugins/storage-retention/src/worktrees/app.tsx:1724
<span className="wt-badge wt-dirty">Uncommitted edits</span>

// After
<StatusBadge tone="warning">Uncommitted edits</StatusBadge>
```

Inline UI's `.omnyo-inline-badge` draws badges that agents write into chat ([`inline-ui/blocks.tsx:97`](../../../standalone-plugins/inline-ui/blocks.tsx), tones `positive`, `warning`, `negative`, `neutral`, `muted`). Keep its directive and tone names; render `StatusBadge` (`positive` → `result`, `warning` → `warning`, `negative` → `error`) or `Badge` (`neutral`, `muted`).

The state pill in Inline UI's ordered-steps block (`.omnyo-inline-steps__state`, [`steps.css:100`](../../../standalone-plugins/inline-ui/steps.css), drawn at [`steps.tsx:44`](../../../standalone-plugins/inline-ui/steps.tsx)) is the same kind of chat badge: a state word in a pill tinted by the item's `data-state`. Render `<StatusBadge tone={…}>` with the word capitalised (the CSS does it with `::first-letter` today): `running` → `active`, `done` → `result`, `waiting` and `blocked` → `warning`, `failed` → `error`, any other word an agent writes → `neutral`. Delete `.omnyo-inline-steps__state` and its `::first-letter` rule (`:111`); keep `--inline-step-tone` and `--inline-step-text`, which still colour the numbered marker. [Step indicators](step-indicators.md) leaves the block itself as chat content. Inline UI cannot import shared-ui yet: add `"@omnyo/shared-ui": "workspace:*"` to its `dependencies` first, as [buttons](buttons.md#pdf-preview-local-voice-and-inline-ui-need-setup-first) says; the same holds for `.omnyo-inline-badge`.

### When the target lacks something

- `StatusBadge` has one size (20 px). `Badge` has two (22 and 18 px). A site that needs a 16 px tag waits for a new size on the shared component, added first with its catalog page.
- `StatusBadge` passes no `title` or other attributes. A pill that needs `title` wraps it in a `span` with the title until `StatusBadge` takes native props.
- A tag colour (a repository lane, a task label colour) is not a state and has no shared tag yet; keep the colour dot inside `Badge` and leave the lane tint alone.

## Leave alone

| Site | Why |
| --- | --- |
| Interactive chips: Tasks `FilterChip`, `SortChip` ([`filter-bar.tsx:40`](../../../plugins/tasks/views/list/filter-bar.tsx)), Git `ReadyGitChip`, `GitChangesChip` ([`GitChangesTray.tsx:208`](../../../plugins/git/GitChangesTray.tsx)), [`TabPill`](../../../apps/app/src/components/ui/tab-pill.tsx), `CardPill`, `CompactBeforeSendChip`, `PaletteModeChip`, `TrackChip`, `FavoritePickChip`, State Machines `.stm-state-chip`, `.stm-triage-chip`, Chat Topics `.ctf-pill`, Canvas `.cnv-chip` (buttons) | You can press them. Not labels. Named in `unless` where CSS. Canvas' "N new" and "N updated" `.cnv-chip` buttons ([`panel.tsx:749`](../../../standalone-plugins/canvas/components/panel.tsx), `:760`) focus the changed modules and carry a success or attention tint; `Badge` and `StatusBadge` cannot be pressed and `Button` has no such tone, so the `pressable-chips` rule keeps them. |
| Mention pills: `MessageMentionPill`, `PromptMentionPill` ([`ConversationMessageMentions.tsx:102`](../../../apps/app/src/components/thread/timeline/ConversationMessageMentions.tsx)), `PromptImageAnchorPill`, `ResolvedThreadMentionPill`, `ThreadRelationPill`, `.prompt-mention-pill` in `apps/app/src/app.css` | Inline references inside text with their own behaviour. `app.css` is excluded. The raw `<button>` that opens a path or attachment mention (`ConversationMessageMentions.tsx:234`) is kept by the `pressable-chips` rule. |
| Needs you triage pager in [`DecisionView.tsx:364`](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) (`rounded-full border … bg-surface-raised px-1 py-0.5 text-[11px] tabular-nums`) | A `nav` with previous and next buttons around "N of M", not a chip. [Count badges](count-badges.md) hands it here as a glyph and a number; this page keeps it as it is, so the hand-off has one owner. |
| Already shared: `CrashedPluginChip` and `PluginOfficialBadge` use `Badge` (only their `className` is a site), automations `StatusPill` ([`workflow-setup.tsx:173`](../../../plugins/automations/workflow-setup.tsx)) wraps `StatusBadge`, Tasks `StagedAttachmentChip` | Shared already. |
| Counts: `QueuedMessagesCountPill`, `InfoCountPill`, `CountChip`, `PromptStackMoreCount` | [Count badges](count-badges.md). `tabular-nums` excludes them here. |
| `<code>` and `font-mono` spans, State Machines `.stm-brief-code-chip` | Inline code, not a label. Excluded. |
| Floating status: [`page-updating-indicator.tsx:35`](../../../apps/app/src/components/ui/page-updating-indicator.tsx) `PageUpdatingBadge`, `chat-notices.tsx:249` | Toasts and floating notices. [Notices](notices.md). |
| `AppCommandShortcutPill` | Keycaps. [Keycaps](keycaps.md). |
| [`NotificationCenter.tsx:67`](../../../apps/app/src/components/notifications/NotificationCenter.tsx) `TONE_BADGE_CLASS`, [`plugins/push-notifications/chat-notices.tsx:96`](../../../plugins/push-notifications/chat-notices.tsx) `tile` | A glyph in a 28 px tinted circle: [Icon tiles](icon-tiles.md). Excluded. |
| Workspace GitHub `RepoTag` ([`glyphs.tsx:130`](../../../standalone-plugins/workspace-github/components/glyphs.tsx)), the tinted `RefPill` (`wgh-ref`) | A repository name with its lane colour, not a pill. |
| [`BrowserStatePage.tsx:49`](../../../apps/app/src/components/secondary-panel/BrowserStatePage.tsx) | A detail line in a recessed box, not a chip. Excluded. |
| [`plugins/plugin-api-docs/src/wireframes.tsx`](../../../plugins/plugin-api-docs/src/wireframes.tsx), `plugins/theme-preview` | Drawings of the UI. Excluded. |

## Check your work

- Run the tests near what you changed through the build queue, for example `node scripts/build-queue.mjs --label label-chips -- pnpm --filter @omnyo/app test src/views/home-orientation/HomeOrientation.test.tsx`. Others near these sites: [`TurnGitPill.test.tsx`](../../../apps/app/src/components/thread/timeline/TurnGitPill.test.tsx), [`UpdatesSettingsSection.test.tsx`](../../../apps/app/src/components/settings/UpdatesSettingsSection.test.tsx), [`plugins/account-pool/app.test.tsx`](../../../plugins/account-pool/app.test.tsx), `pnpm --filter omnyo-plugin-tasks test`, `pnpm --filter omnyo-plugin-team-chat test`, `pnpm --filter omnyo-plugin-automations test`, `pnpm --filter omnyo-plugin-state-machines test`, `pnpm --filter omnyo-plugin-glance test`, `pnpm --filter omnyo-plugin-canvas test`, each through `node scripts/build-queue.mjs --label label-chips -- …`.
- Tests that read a pill by its text keep working. Tests that read it by class (`.bg-success\/12`) move to `[data-tone="result"]` on `StatusBadge`.
- Catalog: Components → Badge (`components--badge--overview`) for every variant and size, Components → Status row (`components--status-row--overview`) for `StatusBadge` and `MetaChip`.
- Light and dark: compare against the catalog; `warning` is the needs-you amber, not the orange of `text-warning-text`.
- Coarse pointer: `Badge` text grows to 14 px on a phone, so the tag grows to 22 or 26 px. Check that rows with tags still fit at 375 px. `MetaChip` grows its hit area; `Badge` and `StatusBadge` are not targets.
- Forced colours: `Badge` keeps its 1 px border in every variant, so it stays visible. `StatusBadge` has no border and its fill disappears; make sure the word carries the meaning.
- VoiceOver: a `Badge` and a `StatusBadge` read as plain text with the row. A `MetaChip` reads its `description` once and is in the tab order.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "settings-badge-clones",
      "pattern": "rounded-sm border border-border bg-muted/40 px-1\\.5 py-0\\.5 text-2xs",
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "plugins/plugin-api-docs/src/wireframes.tsx", "plugins/theme-preview"],
      "note": "Copies of `SettingsBadge`. `Badge variant=\"outline\" size=\"sm\"`."
    },
    {
      "id": "quiet-word-pills",
      "pattern": "[\"'`](?=[^\"'`]*(?<![\\w:-])rounded(?:-full|-sm|-md)?(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])bg-(?:state-hover|muted|secondary|surface-recessed|state-active|muted/\\d+)(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])px-(?:1|1\\.5|2)(?![\\w.-]))(?=[^\"'`]*(?<![\\w:-])text-(?:2xs|xs|caption|\\[1[01]px\\])(?![\\w-]))(?![^\"'`]*(?:tabular-nums|font-mono|animate-in|hover:|cursor-pointer|focus-visible|(?<![\\w-])h-(?:6|7|8|9|10)(?![\\w.-])|(?<![\\w-])w-full(?![\\w-])|(?<![\\w-])p-\\d|(?<![\\w-])min-h-(?:8|9|10)(?![\\w-])))",
      "unless": "<code|<pre|rounded-sm border border-border bg-muted/40 px-1\\.5 py-0\\.5 text-2xs",
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "plugins/plugin-api-docs/src/wireframes.tsx", "plugins/theme-preview", "apps/app/src/components/secondary-panel/BrowserStatePage.tsx", "standalone-plugins/canvas/components/project-switcher.tsx"],
      "note": "A small rounded grey pill with a word. Counts (`tabular-nums`), code, controls (`hover:`, `cursor-pointer`, `focus-visible`) and boxes (`h-6` and up, `w-full`, `p-*`) are left out. `Badge`."
    },
    {
      "id": "tinted-status-pills",
      "pattern": "[\"'`](?=[^\"'`]*(?<![\\w:-])rounded(?:-full|-sm|-md)?(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])bg-(?:success|warning|destructive|attention|timeline-accent|status-needs-you|primary)/\\d+(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])text-(?:success-foreground|warning-text|destructive-text|attention-text|status-[a-z-]+|timeline-accent|primary)(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])(?:px-(?:1|1\\.5|2|2\\.5)|text-(?:2xs|xs|caption|\\[1[01]px\\]))(?![\\w.-]))",
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "plugins/plugin-api-docs/src/wireframes.tsx", "plugins/theme-preview"],
      "note": "A rounded pill tinted with a status colour and the matching text colour. `StatusBadge`."
    },
    {
      "id": "tinted-tone-maps",
      "pattern": "^\\s*\"?[\\w-]+\"?\\s*:\\s*[\"'`](?:[\\w/:-]+ )*bg-(?:success|warning|destructive|attention|timeline-accent|status-needs-you|surface-attention|surface-destructive|primary)(?:/\\d+)?(?: [\\w/:-]+)* text-(?:success-foreground|warning-text|destructive-text|attention-text|foreground|status-[\\w-]+|timeline-accent|primary)(?: [\\w/:\\[\\]()%_,-]+)*[\"'`],?\\s*$",
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "plugins/plugin-api-docs/src/wireframes.tsx", "plugins/theme-preview", "apps/app/src/components/notifications/NotificationCenter.tsx", "plugins/push-notifications/chat-notices.tsx"],
      "note": "Tone maps that pair a status fill with a text colour for a pill. A `StatusTone` map and `StatusBadge`. Icon tiles are excluded."
    },
    {
      "id": "badge-classname-overrides",
      "pattern": "<Badge\\b[^>]*className=(?:\\{cn\\(|\\{`)?[\"'`][^\"'`]*(?<![\\w:-])(?:bg-|text-(?:2xs|caption|success|warning|destructive|attention|status|muted-foreground|subtle-foreground)|border-(?!border\\b))",
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "plugins/plugin-api-docs/src/wireframes.tsx", "plugins/theme-preview"],
      "note": "A `Badge` recoloured or resized through `className` on one line. Keep only width classes; a state is a `StatusBadge`."
    },
    {
      "id": "css-chip-classes",
      "pattern": "^\\s*(?::where\\([^)]*\\)\\s+)?\\.[a-z][a-z0-9-]*-(?:pill|chip|badge|tag)(?:--[a-z0-9-]+)?(?![\\w-])[^{]*[{,]\\s*$",
      "unless": "filter-chip|:hover|:focus-visible|\\[aria-pressed|\\bsvg\\b|-dot\\b|\\.(?:stm-state-chip|stm-triage-chip|ctf-pill|stm-brief-code-chip|cnv-chip)(?:--[\\w-]+)?(?![\\w-])|-(?:pill|chip|badge|tag)(?:--[\\w-]+)?(?:\\[[^\\]]*\\])?\\s+(?:>\\s*)?[\\w.]",
      "fileTypes": ["css"],
      "exclude": ["apps/app/src/app.css"],
      "note": "Plugin CSS for a pill, chip, badge or tag and its tone modifiers. Buttons, code chips, hover and focus rules and descendant selectors are left out."
    },
    {
      "id": "outlined-word-pills",
      "pattern": "[\"'`](?=[^\"'`]*(?<![\\w:-])rounded(?:-full|-sm|-md)?(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])(?:border border-(?:border|border-hairline)|ring-1 ring-inset ring-border)(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])px-(?:1|1\\.5|2)(?![\\w.-]))(?=[^\"'`]*(?<![\\w:-])text-(?:2xs|xs|caption|\\[1[01]px\\])(?![\\w-]))(?![^\"'`]*(?:(?<![\\w:-])bg-|tabular-nums|font-mono|hover:|cursor-pointer|focus-visible|focus-within|(?<![\\w-])h-(?:6|7|8|9|10)(?![\\w.-])|(?<![\\w-])w-full(?![\\w-])|(?<![\\w-])p-\\d|min-h-))",
      "unless": "<code|<pre|<kbd",
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "plugins/plugin-api-docs/src/wireframes.tsx", "plugins/theme-preview"],
      "note": "A small rounded pill drawn by a border or an inset ring, with no fill, holding a word or a name. Counts, code, controls and boxes are left out as in `quiet-word-pills`. `Badge variant=\"outline\" size=\"sm\"`; a state word inside becomes `StatusBadge`."
    },
    {
      "id": "css-chip-other-names",
      "pattern": "^\\s*(?::where\\([^)]*\\)\\s+)?\\.(?:sentry-state|sentry-state-active|sentry-regressed|sentry-effort|stm-token|stm-outline-trigger|wt-dirty|wt-unmerged|wt-unavailable)(?:--[a-z0-9-]+)?\\s*[{,]\\s*$",
      "fileTypes": ["css"],
      "paths": ["standalone-plugins/sentry", "standalone-plugins/state-machines", "plugins/storage-retention"],
      "note": "Plugin chip classes the `-pill`/`-chip`/`-badge`/`-tag` rule cannot see, and the separate classes that tone `.wt-badge`. Delete with their last JSX use (table in Plugin CSS chip)."
    },
    {
      "id": "plugin-chip-jsx",
      "pattern": "className=\\{?[\"'`]wt-badge(?![\\w-])",
      "fileTypes": ["tsx"],
      "paths": ["plugins/storage-retention"],
      "note": "The JSX that draws Storage Retention's `.wt-badge`, the markup to change before its CSS goes. `StatusBadge` for a state, `Badge` for a count."
    },
    {
      "id": "pressable-chips",
      "tag": "button",
      "pattern": "className=\"cnv-chip\"|className=\\{mentionPillClassName\\(true\\)\\}",
      "paths": ["standalone-plugins/canvas/components/panel.tsx", "apps/app/src/components/thread/timeline/ConversationMessageMentions.tsx"],
      "leave": true,
      "note": "Raw buttons drawn as chips that you press: Canvas' \"N new\" and \"N updated\" `.cnv-chip`s, which focus the changed modules (Badge and StatusBadge cannot be pressed, Button has no success or attention tone), and the path or attachment mention pill, an inline reference inside message text with its own behaviour. Not labels; see Leave alone."
    }
  ],
  "sites": [
    { "file": "apps/app/src/views/MachineSettingsView.tsx", "symbol": "Badge \"N to fix\" (715)", "note": "Tinted `Badge` inside a `Link`, `className` on its own line. `StatusBadge tone=\"warning\"` inside the same link." },
    { "file": "apps/app/src/components/pickers/ModelPickerMatrix.tsx", "symbol": "Badge \"New chat\" (596)", "note": "`className=\"shrink-0 text-subtle-foreground\"` on its own line. Keep `shrink-0` only." },
    { "file": "apps/app/src/components/thread/timeline/TurnGitPill.tsx", "symbol": "Badge \"new branch\" (290)", "note": "`className=\"text-muted-foreground\"` on its own line. Drop it." },
    { "file": "apps/app/src/views/thread-detail/ThreadDetailHeader.tsx", "symbol": "ThreadShelvedBadge (472)", "note": "`Badge` with `text-2xs text-muted-foreground`. Keep `shrink-0` only." },
    { "file": "apps/app/src/components/settings/TeamSettingsPage.tsx", "symbol": "RoleBadge (104)", "note": "`StatusBadge tone=\"neutral\"` repainted per role through `ROLE_BADGE_CLASS`. `Badge`: `default` for owner, `outline` for admin and member." },
    { "file": "apps/app/src/components/settings/UpdatesSettingsSection.tsx", "symbol": "RowStateCaption (267)", "note": "Tinted caption from `stateTextClass` (`bg-destructive/10` or `bg-state-hover`) with an `AlertCircle`. `StatusBadge` with `error` or `neutral`." },
    { "file": "plugins/automations/overview-view.tsx", "symbol": "problem state pill (540)", "note": "`bg-warning/10 text-warning-text` or `bg-destructive/10 text-destructive-text` across lines. `StatusBadge` with `warning` or `error`." },
    { "file": "plugins/automations/workflow-setup.tsx", "symbol": "ReviewChip (975)", "note": "`h-6` pill with an icon, `bg-warning/15 text-warning-text` or `bg-state-hover`. `StatusBadge tone=\"warning\"` or `Badge`; the glyph goes inside." },
    { "file": "plugins/account-usage/components/usage-footer.tsx", "symbol": "provider ready pill (1141)", "note": "`bg-destructive/10 text-destructive-text` when no account is ready, otherwise `bg-state-hover`, built across lines. `StatusBadge` with `error` or `neutral`." },
    { "file": "plugins/tasks/views/list/row.tsx", "symbol": "DUE_CHIP_CLASS overdue (48)", "note": "The `overdue` entry of `DueChip`'s tone map, split over two lines, so `tinted-tone-maps` counts only `today` (50). Overdue becomes `StatusBadge tone=\"error\"` and today `warning`; delete the map. `RAIL_CHIP_CLASS` (34), shared by `ActiveChip`, `DueChip`, `ProjectChip` and `LabelChip`, is counted by `outlined-word-pills` and becomes `Badge variant=\"outline\" size=\"sm\"` with the label colour dot inside." },
    { "file": "plugins/tasks/views/detail/rail.tsx", "symbol": "LabelChip (78)", "note": "Bordered `rounded-md` label tag with a colour dot. `Badge variant=\"outline\" size=\"sm\"` with the dot inside." },
    { "file": "plugins/tasks/views/board/index.tsx", "symbol": "glyph chip (70)", "note": "Hand-written `MetaChip`: icon, label, `title` and `sr-only` description. `MetaChip`." },
    { "file": "standalone-plugins/chat-topics/components/row-rail.tsx", "symbol": "RowChip (78)", "lines": [88], "note": "Same props and roles as `MetaChip`, styled by `.ct-meta`. `MetaChip`; delete `.ct-meta`." },
    { "file": "standalone-plugins/workspace-github/components/glyphs.tsx", "symbol": "RefPill (146), LabelPill (214)", "note": "Ring-outlined tags: `RefPill`'s untinted branch name (20 px, `ring-border`, `font-mono`, so `outlined-word-pills` skips it; the lane-tinted `wgh-ref` look stays, see Leave alone) and `LabelPill` (16 px, `ring-warning/45`). `Badge variant=\"outline\" size=\"sm\"`; a GitHub label is a word, not a state. `DraftPill` (222, `ring-border`) is counted by `outlined-word-pills`." },
    { "file": "plugins/team-chat/app/SlackImportView.tsx", "symbol": "Joined & Verified (1720)", "note": "\"Joined & Verified\" on `bg-success/15` with `text-foreground`, 10 px. `StatusBadge tone=\"result\"`. Its \"Pending Confirmation\" twin (1724) is counted by `outlined-word-pills`." },
    { "file": "standalone-plugins/canvas/components/project-switcher.tsx", "symbol": "New (121)", "note": "\"New\" on an unread canvas in a grey `rounded-full bg-muted text-2xs` pill. `Badge variant=\"outline\" size=\"sm\"`. The count on line 95 is on Count badges." },
    { "file": "standalone-plugins/canvas/app.css", "symbol": ".cnv-node-flag (413)", "note": "\"New\" or \"Updated\" on a canvas node (`node.tsx:308`): `--text-2xs` bold in `--background` on solid `--success`, pinned 9 px above the node's top edge. `Badge variant=\"secondary\" size=\"sm\"` placed with `className` (opaque, so it still reads over the edge); it is a tag, not a result, so the green goes. Several nodes can show it at once, so not `default`." },
    { "file": "standalone-plugins/state-machines/src/styles/chrome.css", "symbol": ".stm-outline-start (818)", "note": "\"Start\" in the outline (`Outline.tsx:231`): 16 px, `--surface-recessed`, `text-2xs`. `Badge variant=\"secondary\" size=\"sm\"`, like `.stm-meta-chip--start`." },
    { "file": "apps/app/src/components/secondary-panel/ThreadMetadataContent.tsx", "symbol": "PR state pill (533)", "note": "Outlined `rounded-full border border-border bg-background px-1.5` pill with `PullRequestStateIcon` and the state word, at the row's text size. `Badge variant=\"outline\" size=\"sm\"` with the glyph and word in one `span`; the GitHub favicon before it stays." },
    { "file": "plugins/team-chat/app/ChatSidebar.tsx", "symbol": "Import from Slack Running (894)", "note": "\"Running\" on `rounded-full bg-surface-selected … text-2xs font-semibold`, a fill `quiet-word-pills` does not list. `StatusBadge tone=\"active\"`." },
    { "file": "plugins/team-chat/app/ThreadsView.tsx", "symbol": "channel chip (140)", "note": "`rounded-md bg-surface-recessed px-2 py-0.5 font-medium` with the channel name, text size from the row. `Badge variant=\"secondary\" size=\"sm\"`." },
    { "file": "plugins/team-chat/app.tsx", "symbol": "bookmark chip span (663)", "note": "The bookmark drawn as a `span` when its URL is not a safe link (the link twin is at 644): `rounded-md bg-surface-recessed px-2 py-0.5`, inherited size, `title={bm.url}`. `Badge variant=\"secondary\"`; keep the `title` on an inner `span`." },
    { "file": "standalone-plugins/chat-groups/app.tsx", "symbol": "project header chip (248)", "note": "`min-h-[26px] px-[7px] py-[3px] border border-border rounded-full bg-muted text-[13px] font-semibold` with a Folder icon and the project name, inside the group heading. `Badge variant=\"secondary\"` with the icon and name in one `span`." },
    { "file": "standalone-plugins/branch-tree/app.tsx", "symbol": "Original (365)", "note": "Bare \"Original\" at `text-[9px]` with `title=\"Original chat\"`; Canvas draws the same label as a pill (`project.tsx:348`). `Badge variant=\"secondary\" size=\"sm\"` reading \"Original chat\"; drop the `title`." },
    { "file": "plugins/tasks/views/board/index.tsx", "symbol": "priority glyph (444)", "note": "`PriorityIcon` in a `span` with a `title` and an `sr-only` \"… priority\", like the glyph chip at 70. `MetaChip` with that `description`." },
    { "file": "plugins/automations/bots-sidebar.tsx", "symbol": "bot kind glyph (349)", "note": "`role=\"img\"` kind glyph whose meaning is only in `title` and `aria-label`. `MetaChip icon={kind.icon} description={kind.label}`." },
    { "file": "apps/app/src/components/thread/decision-view/DecisionView.tsx", "symbol": "Needs you triage nav (364)", "leave": true, "note": "A pill-shaped `nav` with previous and next buttons around \"N of M\", not a chip. Count badges hands it here; it stays as it is." },
    { "file": "standalone-plugins/inline-ui/steps.css", "symbol": ".omnyo-inline-steps__state (100)", "note": "State pill of the ordered-steps block an agent writes into chat (`steps.tsx:44`), tinted by the item's `data-state`. `StatusBadge`: running `active`, done `result`, waiting and blocked `warning`, failed `error`, anything else `neutral`. Needs `@omnyo/shared-ui` in Inline UI's dependencies first. The steps block itself stays (step indicators)." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**139 matching lines in 58 files** (app 31 · plugins 38 · standalone plugins 70), plus 27 listed by hand.

### `settings-badge-clones` — 4 lines in 4 files

Copies of `SettingsBadge`. `Badge variant="outline" size="sm"`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/pickers/MachinePicker.tsx](../../../apps/app/src/components/pickers/MachinePicker.tsx) | 49 |
| [apps/app/src/components/ui/settings-section.tsx](../../../apps/app/src/components/ui/settings-section.tsx) | 127 |
| [plugins/account-pool/AccountListRow.tsx](../../../plugins/account-pool/AccountListRow.tsx) | 20 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 1868 |

### `quiet-word-pills` — 33 lines in 22 files

A small rounded grey pill with a word. Counts (`tabular-nums`), code, controls (`hover:`, `cursor-pointer`, `focus-visible`) and boxes (`h-6` and up, `w-full`, `p-*`) are left out. `Badge`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/layout/PaneScopeChip.tsx](../../../apps/app/src/components/layout/PaneScopeChip.tsx) | 28 |
| [apps/app/src/components/onboarding/InterfaceStep.tsx](../../../apps/app/src/components/onboarding/InterfaceStep.tsx) | 139 |
| [apps/app/src/components/onboarding/OnboardingStage.tsx](../../../apps/app/src/components/onboarding/OnboardingStage.tsx) | 518, 572, 583, 601 |
| [apps/app/src/components/pickers/ModelReasoningPicker.tsx](../../../apps/app/src/components/pickers/ModelReasoningPicker.tsx) | 1705, 1731 |
| [apps/app/src/views/thread-detail/EditReview.tsx](../../../apps/app/src/views/thread-detail/EditReview.tsx) | 55 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 160 |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | 490 |
| [plugins/git/PullRequestCard.tsx](../../../plugins/git/PullRequestCard.tsx) | 198 |
| [plugins/memory/app.tsx](../../../plugins/memory/app.tsx) | 64 |
| [plugins/provider-usage/app.tsx](../../../plugins/provider-usage/app.tsx) | 437 |
| [plugins/provider-usage/settings.tsx](../../../plugins/provider-usage/settings.tsx) | 44 |
| [plugins/tasks/views/activity/task-activity.tsx](../../../plugins/tasks/views/activity/task-activity.tsx) | 354 |
| [plugins/tasks/views/embed/index.tsx](../../../plugins/tasks/views/embed/index.tsx) | 287 |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | 519 |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 444, 448, 452, 474 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 1104 |
| [plugins/team-chat/app/SearchModal.tsx](../../../plugins/team-chat/app/SearchModal.tsx) | 412, 423, 428 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 1520 |
| [plugins/team-chat/app/ThreadPane.tsx](../../../plugins/team-chat/app/ThreadPane.tsx) | 287 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 350, 3062, 3067 |
| [standalone-plugins/glance/components/page.tsx](../../../standalone-plugins/glance/components/page.tsx) | 261 |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | 1045 |

### `tinted-status-pills` — 6 lines in 4 files

A rounded pill tinted with a status colour and the matching text colour. `StatusBadge`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/onboarding/OnboardingStage.tsx](../../../apps/app/src/components/onboarding/OnboardingStage.tsx) | 577 |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | 480, 1670, 1777 |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | 1067 |
| [plugins/plugin-api-docs/src/annotation.tsx](../../../plugins/plugin-api-docs/src/annotation.tsx) | 46 |

### `tinted-tone-maps` — 15 lines in 5 files

Tone maps that pair a status fill with a text colour for a pill. A `StatusTone` map and `StatusBadge`. Icon tiles are excluded.

| File | Lines |
| --- | --- |
| [apps/app/src/components/ui/app-toast.tsx](../../../apps/app/src/components/ui/app-toast.tsx) | 84, 85, 86, 87, 88 |
| [apps/app/src/views/home-orientation/HomeOrientation.tsx](../../../apps/app/src/views/home-orientation/HomeOrientation.tsx) | 71, 72, 74, 77 |
| [plugins/account-usage/components/usage-footer.tsx](../../../plugins/account-usage/components/usage-footer.tsx) | 155, 156 |
| [plugins/tasks/views/list/row.tsx](../../../plugins/tasks/views/list/row.tsx) | 50 |
| [standalone-plugins/canvas/components/item-share.tsx](../../../standalone-plugins/canvas/components/item-share.tsx) | 80, 81, 82 |

### `badge-classname-overrides` — 4 lines in 4 files

A `Badge` recoloured or resized through `className` on one line. Keep only width classes; a state is a `StatusBadge`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/plugin/management/PluginOfficialBadge.tsx](../../../apps/app/src/components/plugin/management/PluginOfficialBadge.tsx) | 5 |
| [apps/app/src/components/plugin/PluginSlotMount.tsx](../../../apps/app/src/components/plugin/PluginSlotMount.tsx) | 101 |
| [apps/app/src/components/settings/MarketplacesSettingsSection.tsx](../../../apps/app/src/components/settings/MarketplacesSettingsSection.tsx) | 307 |
| [apps/app/src/components/thread/timeline/TurnGitPill.tsx](../../../apps/app/src/components/thread/timeline/TurnGitPill.tsx) | 286 |

### `css-chip-classes` — 52 lines in 13 files

Plugin CSS for a pill, chip, badge or tag and its tone modifiers. Buttons, code chips, hover and focus rules and descendant selectors are left out.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 340 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 347, 367 |
| [standalone-plugins/chat-groups/app.css](../../../standalone-plugins/chat-groups/app.css) | 340, 361 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 2191, 2201, 2500, 2510, 2514, 2518, 2522 |
| [standalone-plugins/chat-topics/decision-inbox.css](../../../standalone-plugins/chat-topics/decision-inbox.css) | 168, 177, 180, 183 |
| [standalone-plugins/inline-ui/app.css](../../../standalone-plugins/inline-ui/app.css) | 183, 188, 193, 198, 203, 228 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 796 |
| [standalone-plugins/state-machines/src/styles/base.css](../../../standalone-plugins/state-machines/src/styles/base.css) | 195, 217, 227, 236, 244, 253, 263, 270, 284, 289, 294, 299 |
| [standalone-plugins/state-machines/src/styles/chrome.css](../../../standalone-plugins/state-machines/src/styles/chrome.css) | 646 |
| [standalone-plugins/state-machines/src/styles/graph.css](../../../standalone-plugins/state-machines/src/styles/graph.css) | 472, 485, 486, 490, 491 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 188, 202, 643, 678 |
| [standalone-plugins/stats/app.css](../../../standalone-plugins/stats/app.css) | 903, 914, 915 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 209, 454, 473, 480 |

### `outlined-word-pills` — 10 lines in 7 files

A small rounded pill drawn by a border or an inset ring, with no fill, holding a word or a name. Counts, code, controls and boxes are left out as in `quiet-word-pills`. `Badge variant="outline" size="sm"`; a state word inside becomes `StatusBadge`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | 1362 |
| [apps/app/src/components/thread/ThreadContinueControl.tsx](../../../apps/app/src/components/thread/ThreadContinueControl.tsx) | 534 |
| [plugins/tasks/views/board/index.tsx](../../../plugins/tasks/views/board/index.tsx) | 457 |
| [plugins/tasks/views/list/row.tsx](../../../plugins/tasks/views/list/row.tsx) | 34 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 1516, 1738 |
| [standalone-plugins/workspace-github/components/glyphs.tsx](../../../standalone-plugins/workspace-github/components/glyphs.tsx) | 224 |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | 1069, 1478, 1513 |

### `css-chip-other-names` — 10 lines in 4 files

Plugin chip classes the `-pill`/`-chip`/`-badge`/`-tag` rule cannot see, and the separate classes that tone `.wt-badge`. Delete with their last JSX use (table in Plugin CSS chip).

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 350, 357, 364 |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 422, 432, 435, 553 |
| [standalone-plugins/state-machines/src/styles/chrome.css](../../../standalone-plugins/state-machines/src/styles/chrome.css) | 863 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 466, 497 |

### `plugin-chip-jsx` — 5 lines in 2 files

The JSX that draws Storage Retention's `.wt-badge`, the markup to change before its CSS goes. `StatusBadge` for a state, `Badge` for a count.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | 85, 1720, 1724 |
| [plugins/storage-retention/src/worktrees/git-retention-panel.tsx](../../../plugins/storage-retention/src/worktrees/git-retention-panel.tsx) | 261, 264 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/views/MachineSettingsView.tsx](../../../apps/app/src/views/MachineSettingsView.tsx) | `Badge "N to fix" (715)` | Tinted `Badge` inside a `Link`, `className` on its own line. `StatusBadge tone="warning"` inside the same link. |
| [apps/app/src/components/pickers/ModelPickerMatrix.tsx](../../../apps/app/src/components/pickers/ModelPickerMatrix.tsx) | `Badge "New chat" (596)` | `className="shrink-0 text-subtle-foreground"` on its own line. Keep `shrink-0` only. |
| [apps/app/src/components/thread/timeline/TurnGitPill.tsx](../../../apps/app/src/components/thread/timeline/TurnGitPill.tsx) | `Badge "new branch" (290)` | `className="text-muted-foreground"` on its own line. Drop it. |
| [apps/app/src/views/thread-detail/ThreadDetailHeader.tsx](../../../apps/app/src/views/thread-detail/ThreadDetailHeader.tsx) | `ThreadShelvedBadge (472)` | `Badge` with `text-2xs text-muted-foreground`. Keep `shrink-0` only. |
| [apps/app/src/components/settings/TeamSettingsPage.tsx](../../../apps/app/src/components/settings/TeamSettingsPage.tsx) | `RoleBadge (104)` | `StatusBadge tone="neutral"` repainted per role through `ROLE_BADGE_CLASS`. `Badge`: `default` for owner, `outline` for admin and member. |
| [apps/app/src/components/settings/UpdatesSettingsSection.tsx](../../../apps/app/src/components/settings/UpdatesSettingsSection.tsx) | `RowStateCaption (267)` | Tinted caption from `stateTextClass` (`bg-destructive/10` or `bg-state-hover`) with an `AlertCircle`. `StatusBadge` with `error` or `neutral`. |
| [plugins/automations/overview-view.tsx](../../../plugins/automations/overview-view.tsx) | `problem state pill (540)` | `bg-warning/10 text-warning-text` or `bg-destructive/10 text-destructive-text` across lines. `StatusBadge` with `warning` or `error`. |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | `ReviewChip (975)` | `h-6` pill with an icon, `bg-warning/15 text-warning-text` or `bg-state-hover`. `StatusBadge tone="warning"` or `Badge`; the glyph goes inside. |
| [plugins/account-usage/components/usage-footer.tsx](../../../plugins/account-usage/components/usage-footer.tsx) | `provider ready pill (1141)` | `bg-destructive/10 text-destructive-text` when no account is ready, otherwise `bg-state-hover`, built across lines. `StatusBadge` with `error` or `neutral`. |
| [plugins/tasks/views/list/row.tsx](../../../plugins/tasks/views/list/row.tsx) | `DUE_CHIP_CLASS overdue (48)` | The `overdue` entry of `DueChip`'s tone map, split over two lines, so `tinted-tone-maps` counts only `today` (50). Overdue becomes `StatusBadge tone="error"` and today `warning`; delete the map. `RAIL_CHIP_CLASS` (34), shared by `ActiveChip`, `DueChip`, `ProjectChip` and `LabelChip`, is counted by `outlined-word-pills` and becomes `Badge variant="outline" size="sm"` with the label colour dot inside. |
| [plugins/tasks/views/detail/rail.tsx](../../../plugins/tasks/views/detail/rail.tsx) | `LabelChip (78)` | Bordered `rounded-md` label tag with a colour dot. `Badge variant="outline" size="sm"` with the dot inside. |
| [plugins/tasks/views/board/index.tsx](../../../plugins/tasks/views/board/index.tsx) | `glyph chip (70)` | Hand-written `MetaChip`: icon, label, `title` and `sr-only` description. `MetaChip`. |
| [standalone-plugins/chat-topics/components/row-rail.tsx](../../../standalone-plugins/chat-topics/components/row-rail.tsx) | `RowChip (78)`, lines 88 | Same props and roles as `MetaChip`, styled by `.ct-meta`. `MetaChip`; delete `.ct-meta`. |
| [standalone-plugins/workspace-github/components/glyphs.tsx](../../../standalone-plugins/workspace-github/components/glyphs.tsx) | `RefPill (146), LabelPill (214)` | Ring-outlined tags: `RefPill`'s untinted branch name (20 px, `ring-border`, `font-mono`, so `outlined-word-pills` skips it; the lane-tinted `wgh-ref` look stays, see Leave alone) and `LabelPill` (16 px, `ring-warning/45`). `Badge variant="outline" size="sm"`; a GitHub label is a word, not a state. `DraftPill` (222, `ring-border`) is counted by `outlined-word-pills`. |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | `Joined & Verified (1720)` | "Joined & Verified" on `bg-success/15` with `text-foreground`, 10 px. `StatusBadge tone="result"`. Its "Pending Confirmation" twin (1724) is counted by `outlined-word-pills`. |
| [standalone-plugins/canvas/components/project-switcher.tsx](../../../standalone-plugins/canvas/components/project-switcher.tsx) | `New (121)` | "New" on an unread canvas in a grey `rounded-full bg-muted text-2xs` pill. `Badge variant="outline" size="sm"`. The count on line 95 is on Count badges. |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | `.cnv-node-flag (413)` | "New" or "Updated" on a canvas node (`node.tsx:308`): `--text-2xs` bold in `--background` on solid `--success`, pinned 9 px above the node's top edge. `Badge variant="secondary" size="sm"` placed with `className` (opaque, so it still reads over the edge); it is a tag, not a result, so the green goes. Several nodes can show it at once, so not `default`. |
| [standalone-plugins/state-machines/src/styles/chrome.css](../../../standalone-plugins/state-machines/src/styles/chrome.css) | `.stm-outline-start (818)` | "Start" in the outline (`Outline.tsx:231`): 16 px, `--surface-recessed`, `text-2xs`. `Badge variant="secondary" size="sm"`, like `.stm-meta-chip--start`. |
| [apps/app/src/components/secondary-panel/ThreadMetadataContent.tsx](../../../apps/app/src/components/secondary-panel/ThreadMetadataContent.tsx) | `PR state pill (533)` | Outlined `rounded-full border border-border bg-background px-1.5` pill with `PullRequestStateIcon` and the state word, at the row's text size. `Badge variant="outline" size="sm"` with the glyph and word in one `span`; the GitHub favicon before it stays. |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | `Import from Slack Running (894)` | "Running" on `rounded-full bg-surface-selected … text-2xs font-semibold`, a fill `quiet-word-pills` does not list. `StatusBadge tone="active"`. |
| [plugins/team-chat/app/ThreadsView.tsx](../../../plugins/team-chat/app/ThreadsView.tsx) | `channel chip (140)` | `rounded-md bg-surface-recessed px-2 py-0.5 font-medium` with the channel name, text size from the row. `Badge variant="secondary" size="sm"`. |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | `bookmark chip span (663)` | The bookmark drawn as a `span` when its URL is not a safe link (the link twin is at 644): `rounded-md bg-surface-recessed px-2 py-0.5`, inherited size, `title={bm.url}`. `Badge variant="secondary"`; keep the `title` on an inner `span`. |
| [standalone-plugins/chat-groups/app.tsx](../../../standalone-plugins/chat-groups/app.tsx) | `project header chip (248)` | `min-h-[26px] px-[7px] py-[3px] border border-border rounded-full bg-muted text-[13px] font-semibold` with a Folder icon and the project name, inside the group heading. `Badge variant="secondary"` with the icon and name in one `span`. |
| [standalone-plugins/branch-tree/app.tsx](../../../standalone-plugins/branch-tree/app.tsx) | `Original (365)` | Bare "Original" at `text-[9px]` with `title="Original chat"`; Canvas draws the same label as a pill (`project.tsx:348`). `Badge variant="secondary" size="sm"` reading "Original chat"; drop the `title`. |
| [plugins/tasks/views/board/index.tsx](../../../plugins/tasks/views/board/index.tsx) | `priority glyph (444)` | `PriorityIcon` in a `span` with a `title` and an `sr-only` "… priority", like the glyph chip at 70. `MetaChip` with that `description`. |
| [plugins/automations/bots-sidebar.tsx](../../../plugins/automations/bots-sidebar.tsx) | `bot kind glyph (349)` | `role="img"` kind glyph whose meaning is only in `title` and `aria-label`. `MetaChip icon={kind.icon} description={kind.label}`. |
| [standalone-plugins/inline-ui/steps.css](../../../standalone-plugins/inline-ui/steps.css) | `.omnyo-inline-steps__state (100)` | State pill of the ordered-steps block an agent writes into chat (`steps.tsx:44`), tinted by the item's `data-state`. `StatusBadge`: running `active`, done `result`, waiting and blocked `warning`, failed `error`, anything else `neutral`. Needs `@omnyo/shared-ui` in Inline UI's dependencies first. The steps block itself stays (step indicators). |

## Left alone on purpose

3 more sites match this family but stay as they are, for the reason in each rule, plus 1 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `pressable-chips` — 3 elements in 2 files

Raw buttons drawn as chips that you press: Canvas' "N new" and "N updated" `.cnv-chip`s, which focus the changed modules (Badge and StatusBadge cannot be pressed, Button has no success or attention tone), and the path or attachment mention pill, an inline reference inside message text with its own behaviour. Not labels; see Leave alone.

| File | Lines |
| --- | --- |
| [apps/app/src/components/thread/timeline/ConversationMessageMentions.tsx](../../../apps/app/src/components/thread/timeline/ConversationMessageMentions.tsx) | 234 |
| [standalone-plugins/canvas/components/panel.tsx](../../../standalone-plugins/canvas/components/panel.tsx) | 816, 827 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | `Needs you triage nav (364)` | A pill-shaped `nav` with previous and next buttons around "N of M", not a chip. Count badges hands it here; it stays as it is. |

<!-- inventory:end -->

## Open questions

- `MetaChipTone` (`neutral`, `attention`, `success`, `error`, `meta-chip.tsx:7`) is a fourth tone set beside `StatusTone`, `NavBadgeTone` and the `Badge` variants. **Until decided:** use `MetaChipTone` as it is: needs you is `attention`, failed is `error`, a result is `success`, anything else `neutral`.
- `StatusBadge` passes no `title` or other native attributes (`status-row.tsx:24`), while Tasks `ActiveChip` and `cnv-project-badge` pass `title`. **Until decided:** wrap the `StatusBadge` in a `span` with the `title`, as When the target lacks something says.
- `StatusBadge` sets no gap (`status-row.tsx:37`), so a pill with a mark needs one from outside. **Until decided:** pass `className="gap-1"`, as `workflow-progress.tsx:939` does.
