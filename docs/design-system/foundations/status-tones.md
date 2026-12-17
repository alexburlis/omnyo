# Status tones

Say how something is doing with one mark per meaning. `StatusTone` is the one
status vocabulary: `StatusDot` draws its mark, `StatusBadge` its word,
`Notice` its banner, and they all read the same status tokens, so a state looks
the same in a chat row, a badge, a notice and the timeline, with or without
colour. This page owns the status colour tokens (`--destructive`,
`--attention`, `--warning`, `--success` and their text, foreground and surface
twins), the `status-*` mappings, the tone maps of the shared status components
and the `activity-row-styles` module. The running colour `--timeline-accent`
is on [Color](./color.md#chromatic-tints). The rules come from `DESIGN.md`,
Status marks.

| | |
| --- | --- |
| Source | [`theme.css`](../../../apps/app/src/components/ui/theme.css): status tokens in the light (842–1185) and dark (1187–1478) blocks, `--color-status-*` mixes in `@theme inline` (lines 65–79); [`status-dot.tsx`](../../../packages/shared-ui/src/components/ui/status-dot.tsx), [`status-row.tsx`](../../../packages/shared-ui/src/components/ui/status-row.tsx), [`notice.tsx`](../../../packages/shared-ui/src/components/ui/notice.tsx), [`meta-chip.tsx`](../../../packages/shared-ui/src/components/ui/meta-chip.tsx), [`nav-strip.tsx`](../../../packages/shared-ui/src/components/ui/nav-strip.tsx), [`workflow-progress.tsx`](../../../packages/shared-ui/src/components/ui/workflow-progress.tsx), [`activity-row-styles.ts`](../../../packages/shared-ui/src/components/ui/activity-row-styles.ts) |
| Components | [Status row](../components/status-row.md), [Notice](../components/notice.md), [Badge](../components/badge.md), [Navigation strip](../components/navigation-strip.md), [Workflow progress](../components/workflow-progress.md), [Success check](../components/success-check.md) |
| Catalog | Foundations → Color, "Status" section (`foundations--color`); Components → Status row |
| Tests | [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts) ("Cadence text tokens", "semantic update surfaces") |

Notation as on [Color](./color.md#how-to-read-the-values).

## The tones

From `DESIGN.md`, Status marks, and `STATUS_DOT_CLASS` in `status-dot.tsx`:

| Meaning | `StatusTone` | Mark (12 px SVG, `size-3`) | Mark colour | `StatusBadge` | `Notice` frame and accent |
| --- | --- | --- | --- | --- | --- |
| Running | `active` | Open arc (spins only where live work is the subject) | `text-timeline-accent`; ink in the sidebar | `bg-timeline-accent/12 text-status-running-text` | `border-timeline-accent/28 bg-timeline-accent/7`, `text-status-running-text` |
| Waiting | `pending` | Dashed ring | `text-muted-foreground` | `bg-state-hover text-muted-foreground` | `border-border bg-surface-raised-solid`, title `text-foreground` |
| Needs you | `warning` | Dot with a 24% halo | `text-status-needs-you` | `bg-status-needs-you/16 text-status-needs-you-text` | `border-status-needs-you/40 bg-surface-attention`, `text-status-needs-you-text` |
| Failed | `error` | Ring with a cross | `text-destructive-text` | `bg-destructive/10 text-destructive-text` | `border-destructive/25 bg-destructive/8`, `text-destructive-text` |
| Done | `success` | Check | `text-muted-foreground` (it asks nothing of you) | `bg-state-hover text-muted-foreground` | Draws the `result` mark: `border-success/25 bg-success/8`, `text-success-foreground` |
| Result | `result` | Check | `text-success-foreground`, the only green mark | `bg-success/12 text-success-foreground` | as success |
| Neither | `neutral` | Small dot (r = 3) | `text-subtle-foreground` | `bg-state-hover text-muted-foreground` | `border-border bg-surface-raised-solid`; draws an `Info` icon, not a dot |

`StatusBadge` is `inline-flex h-5 rounded-full px-2 text-xs font-medium`.
`StatusDot` sets `data-tone`, is `role="img"` with `aria-label` when given a
`label` and `aria-hidden` otherwise, and turns `CanvasText` in forced colours.

## Status tokens

| Token | Tailwind utility | Light | Dark | Use for |
| --- | --- | --- | --- | --- |
| `--destructive` | `bg-destructive`, `border-destructive` | `oklch(0.45 0.19 25.8625)` | `oklch(0.56 0.19 22.1703)` | Destructive fills: the destructive button, the failed nav badge, a highlighted destructive menu item, invalid field borders. 3:1 UI duties; not text in dark. |
| `--destructive-foreground` | `text-destructive-foreground` | `oklch(1 0 0)` | `oklch(1 0 0)` | Text on a `--destructive` fill. |
| `--destructive-text` | `text-destructive-text` | same as `--destructive` (8.04:1) | `oklch(0.68 0.15 22)` | Error text and the failed mark. 362 uses. |
| `--surface-destructive` | `bg-surface-destructive` | `color-mix(in oklab, var(--destructive) 6%, transparent)` | destructive 8% | A destructive-tinted row or panel (`Alert variant="destructive"`). |
| `--surface-destructive-border` | `border-surface-destructive-border` | destructive 25% | destructive 30% | Its edge. |
| `--attention` | `bg-attention` | `oklch(0.74 0.15 80)` | `oklch(0.8 0.15 80)` | The amber fill: attention nav badges, needs-you highlights. Too pale for a mark on white in light mode. |
| `--attention-text` | `text-attention-text` | `oklch(0.54 0.13 80)` | `var(--attention)` | Amber text. |
| `--surface-attention` | `bg-surface-attention` | `color-mix(in oklab, var(--attention) 14%, transparent)` | attention 12% | The tint for "something is waiting for you": the warning `Notice`, the attention `MetaChip`, an update row. A tier below destructive. |
| `--warning` | `bg-warning`, `border-warning` | `oklch(0.7 0.16 50)` (orange) | `oklch(0.75 0.16 50)` | Warning fills outside status marks: `Alert variant="warning"`, quota and usage warnings. |
| `--warning-text` | `text-warning-text` | `oklch(0.52 0.14 50)` | `oklch(0.75 0.16 50)` | Warning text outside status marks. 105 uses. |
| `--success` | `bg-success`, `border-success` | `oklch(0.7 0.15 155)` | `oklch(0.74 0.15 155)` | Green fills: the sidebar success dot, the result badge tint. |
| `--success-foreground` | `text-success-foreground` | `color-mix(in oklab, var(--success) 75%, black)` (about 5:1 on white) | `var(--success)` | Green text and the result mark. |
| `--color-status-needs-you` (mapping only) | `text-status-needs-you`, `bg-status-needs-you` | `color-mix(in oklch, var(--attention) 32%, var(--attention-text))` | same formula (equals `--attention` in the default palette, because dark `--attention-text` is `--attention`) | The needs-you mark and its badge tint. |
| `--color-status-needs-you-text` (mapping only) | `text-status-needs-you-text` | `color-mix(in oklab, var(--attention-text) 72%, var(--foreground))` | same formula | Needs-you text on its own tint, stepped towards ink to clear 4.5:1. |
| `--color-status-running-text` (mapping only) | `text-status-running-text` | `color-mix(in oklab, var(--timeline-accent) 60%, var(--foreground))` | same formula | Running text on its own tint. |

The three `--color-status-*` values exist only in `@theme inline`; there is no
`--status-needs-you` custom property to read in CSS. In plain plugin CSS, copy
the formula from the table above (`theme.css:65–79`) exactly; in TSX, use the
utilities.

### Attention or warning

The code has two amber families:

| Family | Hue | Where the shared components use it |
| --- | --- | --- |
| `--attention`, `--attention-text`, `--surface-attention`, `status-needs-you*` | 80 (amber) | `StatusTone` `warning` (the needs-you mark, badge and notice), `MetaChip` `attention`, `NavBadgeMark` `attention` |
| `--warning`, `--warning-text` | 50 (orange) | `Alert variant="warning"` only |

`theming.md` describes `--warning` as "warning fills / warning text outside
status marks" and `--attention` as "needs-you marks, warning badges and
notices". A new status goes through `StatusTone`, so it uses the attention
family.

## Other status maps in shared code

| Component | Tone | Classes |
| --- | --- | --- |
| `MetaChip` (`MetaChipTone`) | `neutral` | `bg-state-hover text-muted-foreground` |
| | `attention` | `bg-surface-attention text-foreground` |
| | `success` | `bg-success/12 text-success-foreground` |
| | `error` | `bg-destructive/10 text-destructive-text` |
| `NavBadgeMark` (`NavBadgeTone`, default `attention`) | `neutral` (news) | `bg-(--chrome-foreground) text-background` |
| | `attention` (work for you) | `bg-attention text-[color-mix(in_oklch,var(--attention)_20%,var(--ink))] dark:text-[color-mix(in_oklch,var(--attention)_20%,var(--canvas))]` |
| | `failed` | `bg-destructive text-destructive-foreground` |
| | shape | No count: `size-[7px]` dot. Count: `h-[15px] min-w-[15px] px-1 text-2xs font-semibold tabular-nums`, `99+` above 99, `data-slot="nav-badge"` |
| `Badge` | `default` | `bg-foreground text-background` |
| | `secondary` | `bg-secondary text-secondary-foreground` |
| | `destructive` | `bg-destructive text-destructive-foreground` |
| | `outline` | `border-border bg-background text-foreground` |
| `Alert` (superseded by `Notice`; 6 plugin files import it) | `default` | `border-border bg-surface-raised`, icon `text-muted-foreground` |
| | `destructive` | `border-surface-destructive-border bg-surface-destructive text-destructive-text` |
| | `warning` | `border-warning/30 bg-warning/10`, icon `text-warning-text` |
| | `success` | `border-success/30 bg-success/10`, icon `text-success-foreground` |
| `WorkflowProgress` agent marks | `done` → `success`; `failed` → `error`; `running` → `active` with `animate-spin`; `queued` → `pending`; `skipped` → an `X` icon, `cancelled` and `interrupted` (shown as "Stopped") → a `Pause` icon, both `text-subtle-foreground` | |

`DESIGN.md`: a state with a colour is a `StatusBadge`, never a tinted `Badge`.

## Class tokens: `activity-row-styles`

[`activity-row-styles.ts`](../../../packages/shared-ui/src/components/ui/activity-row-styles.ts).
App import `@omnyo/shared-ui/activity-row-styles`, plugin import
`@/components/ui/activity-row-styles`, standalone plugins install
[`activity-row-styles.json`](../../../packages/plugin-registry/r/activity-row-styles.json).
It styles a step in an activity list (a task's progress, a checklist).

| Export | Kind | Effect |
| --- | --- | --- |
| `ActivityRowState` | type | `"active" \| "pending" \| "completed" \| "failed" \| "muted"` |
| `activityRowClass(state, className?)` | function, 7 users | Row frame (below), merged with `className` by `cn` |
| `activityIconClass(state, className?)` | function, 8 users | Icon colour |
| `activityTextClass(state, className?)` | function, 6 users | Label style |
| `activityMetaClass(state, className?)` | function, 3 users | Meta text colour |

| State | Row | Icon | Text | Meta |
| --- | --- | --- | --- | --- |
| `active` | `rounded-md bg-background/70 px-2 py-1 shadow-xs ring-1 ring-border/60` | `animate-shine-icon text-foreground` | `animate-shine font-medium text-foreground` | `text-muted-foreground` |
| `pending` | `rounded-md px-2 py-0.5` | `text-subtle-foreground` | `text-muted-foreground` | `text-subtle-foreground` |
| `completed` | `rounded-md px-2 py-0.5` | `text-subtle-foreground` | `text-subtle-foreground line-through decoration-subtle-foreground/70` | `text-subtle-foreground` |
| `failed` | `rounded-md bg-destructive/5 px-2 py-1 ring-1 ring-destructive/20` | `text-destructive-text` | `text-destructive-text` | `text-destructive-text` |
| `muted` | `rounded-md px-2 py-0.5` | `text-subtle-foreground` | `text-subtle-foreground` | `text-subtle-foreground` |

## Contrast, forced colours, coarse pointer and palettes

| Condition | Changes |
| --- | --- |
| `prefers-contrast: more`, dark | `--destructive-text: oklch(0.74 0.14 22)`. No other status token changes. |
| `forced-colors: active` | `StatusDot` uses `forced-colors:text-[CanvasText]`, so marks keep their shape and lose hue. Tinted badges and notice frames lose their fill; the word and the mark carry the state. |
| Coarse pointer | `SIDEBAR_SUCCESS_STATUS_DOT_CLASS` grows from `size-2` to `size-2.5` on phones (`max-md:pointer-coarse:`). `MetaChip` widens its hit area from `before:-inset-1` to `pointer-coarse:before:-inset-2`. `Notice` action buttons grow to `h-7 px-2.5` with a taller hit area. Marks and badges keep their size. |
| Palettes | Every built-in palette sets `--destructive`, `--destructive-text`, `--warning`, `--warning-text`, `--attention`, `--attention-text`, `--success` in both modes. `--success-foreground`, `--surface-*` and the `status-*` mixes re-derive. Catppuccin also sets `--destructive-foreground` (`#eff1f5` light, `#1e1e2e` dark). |

Palette values (light / dark):

| Palette | `--destructive` | `--destructive-text` | `--warning` | `--warning-text` | `--attention` | `--attention-text` | `--success` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `nord` | `#bf616a` / `#bf616a` | `#a1343d` / `#e2959c` | `#d08770` / `#d08770` | `#99543a` / `#e0a48f` | `#ebcb8b` / `#ebcb8b` | `#7d5d18` / `#ebcb8b` | `#6f9655` / `#a3be8c` |
| `dracula` | `#c4314b` / `#ff5555` | `#b3243d` / `#ff7b7b` | `#b8762e` / `#ffb86c` | `#8f5a22` / `#ffb86c` | `#9a7d00` / `#f1fa8c` | `#7c6400` / `#f1fa8c` | `#2c7a4b` / `#50fa7b` |
| `solarized` | `#dc322f` / `#dc322f` | `#c12321` / `#f0746f` | `#cb4b16` / `#cb4b16` | `#a53c12` / `#e07a4e` | `#b58900` / `#b58900` | `#7a5c00` / `#d4a61e` | `#718c00` / `#859900` |
| `gruvbox` | `#cc241d` / `#fb4934` | `#9d0006` / `#ff7a68` | `#d65d0e` / `#fe8019` | `#af3a03` / `#fe8019` | `#b57614` / `#fabd2f` | `#8f5900` / `#fabd2f` | `#79740e` / `#b8bb26` |
| `catppuccin` | `#d20f39` / `#f38ba8` | `#d20f39` / `#f38ba8` | `#df8e1d` / `#f9e2af` | `#b8730a` / `#f9e2af` | `#fe640b` / `#fab387` | `#b84300` / `#fab387` | `#40a02b` / `#a6e3a1` |

In Catppuccin `--attention` is orange (`#fe640b`) and `--warning` is yellow
(`#df8e1d`), the reverse of the default palette's hues. So pick the family by
meaning (needs you is attention, a warning outside a mark is warning), never
by the hue you see.

## Raw value → token

Counts are matches in `apps/app/src`, `plugins` and `standalone-plugins`
(`.ts`, `.tsx`, `.css`; tests, stories, fixtures and `theme.css` excluded),
taken on 17 Dec 2026.

### Hand-drawn marks and badges

| Raw value | Count | Replace with |
| --- | --- | --- |
| A small `rounded-full size-1…2.5 bg-<status>` dot meaning a state (for example [`SidebarUpdatesBadge.tsx:216`](../../../apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx), [`DecisionView.tsx:874`](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx), [`usage-footer.tsx:955`](../../../plugins/account-usage/components/usage-footer.tsx), [`glance/card.tsx:226`](../../../standalone-plugins/glance/components/card.tsx)) | 17 lines | `StatusDot` with the tone. A dot that means unread, online or a tag colour keeps its own style. |
| A tinted status pill (`rounded-* bg-<status>/N text-<status-text>`), for example [`GitChangesTray.tsx:85`](../../../plugins/git/GitChangesTray.tsx), [`OnboardingViews.tsx:469`](../../../apps/app/src/components/onboarding/OnboardingViews.tsx), [`workflow-panel.tsx:432`](../../../plugins/automations/workflow-panel.tsx) | 7 lines | `StatusBadge` (a word) or `StatusDot` (a mark) |
| A tone map of badge strings (`ok: "bg-success/12 text-success-foreground"`), for example [`HomeOrientation.tsx:72–77`](../../../apps/app/src/views/home-orientation/HomeOrientation.tsx), [`glance/shared.tsx:24`](../../../standalone-plugins/glance/components/shared.tsx), [`usage-footer.tsx:150`](../../../plugins/account-usage/components/usage-footer.tsx), [`item-share.tsx:80–82`](../../../standalone-plugins/canvas/components/item-share.tsx), [`NotificationCenter.tsx:68–72`](../../../apps/app/src/components/notifications/NotificationCenter.tsx) | 21 lines | Map the states to `StatusTone` and render `StatusBadge` |
| A tone map of dot classes (`dot: "bg-…"`) in [`NativeClaudeProfiles.tsx:87–207`](../../../plugins/account-pool/NativeClaudeProfiles.tsx), [`account-pool/app.tsx:463–481`](../../../plugins/account-pool/app.tsx), [`tasks/views/detail/meta.tsx:10–30`](../../../plugins/tasks/views/detail/meta.tsx), [`local-voice/app.tsx:11–15`](../../../standalone-plugins/local-voice/app.tsx) | 24 | Map to `StatusTone`, render `StatusDot` |
| The same in [`pull-request-display.ts:24–42`](../../../apps/app/src/lib/pull-request-display.ts) | 4 | Keep: PR state dots have their own language (`--pr-merged`) |
| A halo ring `shadow-[0_0_0_3px_color-mix(…status…)]` | 2 ([`connect/app.tsx:282`, `:284`](../../../plugins/connect/app.tsx)) | `StatusDot` (`warning` already has a halo) |
| `text-success` (fill token used for text) | 1 ([`glance/card.tsx:144`](../../../standalone-plugins/glance/components/card.tsx)) | `text-success-foreground` |
| `text-destructive` (fill token used for text) | 1 ([`tasks/views/work/publication.tsx:282`](../../../plugins/tasks/views/work/publication.tsx)) | `text-destructive-text` |
| `text-neutral-950` on `bg-attention` | 1 | No token yet: proposed `--attention-foreground` (the NavBadge mix). See [Color](./color.md#tailwind-palette-and-keyword-colours). |

### Status fills with an opacity modifier (95)

| Raw value | Count | Replace with |
| --- | --- | --- |
| `bg-destructive/10` | 14 | In a badge: `StatusBadge tone="error"`. In a panel: `Notice tone="error"` or `bg-surface-destructive` |
| `bg-destructive/5`, `/8`, `/12`, `/15`, `/17` | 1, 2, 2, 2, 1 | `bg-surface-destructive` (6% light, 8% dark) |
| `bg-destructive/40` | 2 | No token: ask (a strong error fill) |
| `bg-warning/10`, `/15` | 13, 8 | Needs you: `bg-surface-attention` or `StatusBadge tone="warning"`. A true warning outside a mark: no token yet, proposed `--surface-warning`. |
| `bg-warning/5` | 4 | as above |
| `bg-warning/25`, `/35` | 2, 2 | No token: ask |
| `bg-success/12` | 7 | `StatusBadge tone="result"` or `MetaChip tone="success"` (they use `/12`) |
| `bg-success/10`, `/15` | 6, 3 | No token yet: proposed `--surface-success`. Today `Notice` uses `/8` and `StatusBadge` `/12`. |
| `bg-timeline-accent/10`, `/12`, `/14` | 5, 1, 1 | `StatusBadge tone="active"` (`/12`) or `Notice tone="active"` (`/7`). Proposed `--surface-running`. |
| `bg-timeline-accent/25`, `/45`, `/50`, `/70`, `/75` | 1 each | No token: keep (progress and timeline decoration) |
| `bg-attention/10`, `/17` | 1, 1 | `bg-surface-attention` |
| `bg-status-needs-you/16` | 2 | `StatusBadge tone="warning"` (the same class) |
| `bg-status-needs-you/24` | 1 | `bg-status-needs-you/16`; ask |
| `bg-diff-added/10`, `bg-diff-removed/10` | 2, 2 | No token yet: proposed `--surface-diff-added`, `--surface-diff-removed` |
| `bg-pr-merged/15`, `bg-file-accent/25` | 1, 1 | No token: keep |
| `from-surface-attention/45` | 1 | No token: keep (a fade) |
| `bg-surface-selected/30` | 2 | Not a status. `bg-surface-selected` ([States](./states.md)). |

### Status borders, rings and strokes (46)

| Raw value | Count | Replace with |
| --- | --- | --- |
| `border-destructive/25`, `/30`, `/40` | 2, 5, 4 | `border-surface-destructive-border` (25% light, 30% dark) |
| `border-warning/20`, `/30`, `/40`, `/60` | 3, 6, 3, 1 | Needs you: `border-status-needs-you/40` (the `Notice` warning edge). Warning: as `Alert` (`border-warning/30`); ask for a token. |
| `border-attention/30`, `/50` | 2, 2 | `border-status-needs-you/40` |
| `border-success/30`, `/40`, `/45` | 1 each | `border-success/25` (the `Notice` edge); ask for a token |
| `ring-destructive/20`, `/25` | 1, 2 | `ring-surface-destructive-border` |
| `ring-success/25`, `ring-warning/25`, `/40`, `/45`, `ring-attention/20` | 2, 1, 1, 1, 1 | As the matching border |
| `stroke-destructive/25`, `stroke-success/20`, `stroke-warning/20`, `fill-success/15`, `/65`, `/75` | 1 each | No token: keep (chart and illustration) |

### Bare status fills and text

| Raw value | Count | Replace with |
| --- | --- | --- |
| `bg-destructive` | 35 | Correct on a destructive button, failed count or highlighted destructive item; prefer `Button variant="destructive"` and `NavBadgeMark tone="failed"` |
| `bg-success` | 31 | Correct for the success dot (`SIDEBAR_SUCCESS_STATUS_DOT_CLASS`); a state dot is `StatusDot` |
| `bg-warning` | 24 | A state: `StatusDot tone="warning"`. A meter fill: keep. |
| `bg-attention` | 12 | Attention count: `NavBadgeMark`. Otherwise keep. |
| `bg-timeline-accent` | 12 | Keep for progress fills; a running state is `StatusDot tone="active"` |
| `bg-status-needs-you` | 2 | Keep |
| `bg-surface-destructive`, `border-surface-destructive-border` | 27, 19 | Correct |
| `bg-surface-attention` | 8 | Correct |
| `text-destructive-text` | 362 | Correct |
| `text-warning-text` | 105 | Correct outside status marks. Nothing records which of the 105 are needs-you states, so read each site: if the text says something waits for the person, it is `text-status-needs-you-text` (or `StatusBadge tone="warning"`); otherwise keep it. |
| `text-success-foreground` | 55 | Correct |
| `text-attention-text` | 17 | Correct; on a needs-you tint use `text-status-needs-you-text` |
| `text-status-needs-you-text`, `text-status-running-text` | 4, 1 | Correct |
| `text-destructive-foreground` | 7 | Correct only on a `bg-destructive` fill |

### Status mixes in plugin CSS

| Raw value | Count | Replace with |
| --- | --- | --- |
| `color-mix(in oklab, var(--warning \| --attention \| --success \| --destructive \| --timeline-accent) N%, transparent \| <surface>)` (for example [`glance.css:19`](../../../standalone-plugins/glance/components/glance.css) `warning 16%`, [`stats/app.css:437`](../../../standalone-plugins/stats/app.css) `success 14%`, [`app.css:1030`](../../../apps/app/src/app.css)) | 76 lines, 74 of them in CSS (most common: `warning 16% transparent` ×4, `attention 30%` ×4, `success 14%` ×3) | `var(--surface-destructive)`, `var(--surface-attention)` where they fit; a `0 0 0 Npx` halo ring: keep. Others: no token yet (the proposed `--surface-success`, `--surface-warning`, `--surface-running`). |

## Rules

- One mark per meaning. Never draw a coloured circle by hand for running,
  waiting, needs you, failed, done or result. A dot that means something else
  (unread, online, a tag colour) keeps its own style.
- Keep green for a result worth seeing. Done is muted; `Notice` counts as a
  result, so its `success` draws the green check.
- The arc spins only where live work is the subject: the chat timeline, a
  workflow's running agent and a sidebar row.
- Leave the mark out when the heading above already says it.
- Text uses `*-text` or `*-foreground` tokens: `text-destructive-text`, not
  `text-destructive`; `text-success-foreground`, not `text-success`.
- A status tint comes from the shared component (`StatusBadge`, `Notice`,
  `MetaChip`) or a `--surface-*` token; do not invent a new `/N` step.
- Needs you is the attention family. `--warning` is for warnings outside status
  marks.
- A state with a colour is a `StatusBadge`, never a tinted `Badge`. Errors go
  under the title, never inline.
- `Alert` is superseded; use `Notice`.

## Guards

| Test | What it fails on |
| --- | --- |
| [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts) "Cadence text tokens" | `--destructive-text`, `--attention-text` or `--warning-text` (and readback, timeline accent) below 4.5:1 in either mode |
| `theme.test.ts` "semantic update surfaces" | `bg-surface-attention` not registered; `--surface-attention` not mixed from `--attention` in oklab |
| [`text-tier-guard.test.ts`](../../../apps/app/src/components/ui/text-tier-guard.test.ts) | A committed status tint (`bg-warning/10`, `bg-success/12` …) missing from the on-fill text list ([States](./states.md#text-on-a-fill)) |

No test fails on a hand-drawn status dot or a status tint outside the shared
components.

## Open questions

- **Inconsistent tints in shared components.** Error: `StatusBadge` and
  `MetaChip` `bg-destructive/10` (`status-row.tsx:18`, `meta-chip.tsx:13`),
  `Notice` `/8` (`notice.tsx:7`), `activity-row-styles` `/5` (`:15`),
  `--surface-destructive` 6% / 8%. Success: `StatusBadge` and `MetaChip`
  `/12`, `Notice` `/8`, `Alert` `/10`; edges `Notice` `border-success/25`,
  `Alert` `border-success/30` (`alert.tsx:18`). **Until decided:** use the
  shared component; when you must write a tint by hand, copy the step of the
  component you are replacing (a badge `/12` or `/10`, a banner `/8`), never a
  new one.
- **No surface tokens for success, warning, running or diffs.** Destructive and
  attention have `--surface-*` tokens; success, warning, running and diff
  tints are opacity modifiers in 61 of the 95 places above, and the catalog's
  former migration list records "Status fills: No token yet". **Until
  decided:** use `StatusBadge`, `Notice` or `MetaChip`; where none fits, use
  the step the matching component uses (`bg-success/8` with
  `border-success/25` for a panel, as `Notice` does).
- **No `--attention-foreground`.** `NavBadgeMark` writes text on
  `bg-attention` as an inline `color-mix` with a `dark:` twin
  (`nav-strip.tsx:524`); `ThreadInboxReason.tsx:571` writes
  `text-neutral-950` for the same need. **Until decided:** a count on amber is
  `NavBadgeMark`; other text on `bg-attention` copies the `nav-strip.tsx:524`
  mix, never a palette colour.
