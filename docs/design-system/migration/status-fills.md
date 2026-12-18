# Status fills

Hand-mixed status tints on surfaces (a green card, a red retry box, a blue running panel, an amber frame) move onto status surface tokens. Target: **Build first**: [`--surface-success`, `--surface-running` and their borders, plus `--surface-attention-border`](#build-first), beside the existing `--surface-destructive` and `--surface-attention` on [Status tones](../foundations/status-tones.md).

Only destructive and attention have surface tokens today. Every other status tint is an opacity modifier or a `color-mix` written at the site, so the same meaning comes in many strengths: a success surface is `bg-success/8` in `Notice`, `/10` in `Alert` and `AddMachineDialog`, `color-mix(… 6%, var(--card))` to `7%` in State Machines; an error surface is `/4` (`ThreadContinueControl`), `/5` (`activity-row-styles`, `workflow-progress`), `/8` (`Notice`) and 6 % or 8 % (`--surface-destructive`). [Status tones](../foundations/status-tones.md#open-questions) lists this as an open question.

This family owns a status tint on a **surface**: a card, panel, frame, row or band. Neighbours own the rest:

| Site | Family |
| --- | --- |
| A tinted pill with a word (`StatusBadge` tier, 10 to 16 %) | [Label chips](label-chips.md). Pills keep that stronger tint inside `StatusBadge`, `MetaChip` and the chips, so this page adds no token for it. The rules below skip any line that also sets a status text colour or `rounded-full`. |
| A tinted box with an icon and a sentence | [Notices](notices.md) (`Notice` owns its frame) |
| A glyph in a tinted square or circle | [Icon tiles](icon-tiles.md) |
| A status dot's halo | [Status marks](status-marks.md) |
| A meter fill or progress track | [Progress bars](progress-bars.md) |
| A plugin's own `--x-success-bg` style variables | [Plugin CSS tokens](plugin-css-tokens.md). Lines that define a custom property are skipped here. |
| A status-coloured focus ring or outline | [Focus rings](focus-rings.md) |
| A destructive button's `hover:bg-destructive/90` | [Buttons](buttons.md) |
| Grey (ink) fills | [Surface fills](surface-fills.md) |

## Spot it

| Variant | What it looks like | Example |
| --- | --- | --- |
| Tinted surface class | `bg-<tone>/N` on a card, frame or row, often with `border-<tone>/N` | [`TimelineWorkingIndicator.tsx:120`](../../../apps/app/src/components/thread/timeline/TimelineWorkingIndicator.tsx) (`bg-timeline-accent/10`), [`AddMachineDialog.tsx:400`](../../../apps/app/src/components/dialogs/AddMachineDialog.tsx) (`bg-success/10`), [`ThreadContinueControl.tsx:346`](../../../apps/app/src/components/thread/ThreadContinueControl.tsx) (`border-destructive/25 bg-destructive/[0.04]`) |
| Tinted frame | `border-<tone>/N` alone on a panel | [`plugins/automations/workflow-panel.tsx:1519`](../../../plugins/automations/workflow-panel.tsx) (`border-success/30`), [`ThreadInboxReason.tsx:531`](../../../apps/app/src/components/thread/ThreadInboxReason.tsx) (`border-attention/30`) |
| Arbitrary mix | `bg-[color-mix(in_oklab,var(--attention)_8%,…)]` | [`ThreadInboxReason.tsx:530`](../../../apps/app/src/components/thread/ThreadInboxReason.tsx), [`plugins/tasks/views/work/slip.tsx:47`](../../../plugins/tasks/views/work/slip.tsx) |
| Plugin CSS mix | `background` or `border-color: color-mix(in oklab, var(--success) N%, …)` | [`state-machines/src/styles/overview.css:194`](../../../standalone-plugins/state-machines/src/styles/overview.css), [`state-machines/src/styles/attention.css:7`](../../../standalone-plugins/state-machines/src/styles/attention.css) |
| Tone panel through plugin variables | A panel whose modifiers swap the plugin's own tint variables (`background: var(--stm-attention-bg)`) and whose border is mixed from a tone variable (`color-mix(in oklab, var(--stm-now-color) 30%, transparent)`); the rule cannot see the status colour, so it is listed by hand | [`state-machines/src/styles/inspector.css:831`](../../../standalone-plugins/state-machines/src/styles/inspector.css) (`.stm-now`) |
| Status-tinted hover | `hover:bg-success/10`, `hover:bg-status-needs-you/24` on a control | [`workspace-github/components/workbench.tsx:806`](../../../standalone-plugins/workspace-github/components/workbench.tsx), [`glance/components/companion.tsx:367`](../../../standalone-plugins/glance/components/companion.tsx) |
| Inside shared components | The same tints in the owners themselves | [`notice.tsx:6`](../../../packages/shared-ui/src/components/ui/notice.tsx), [`alert.tsx:16`](../../../packages/shared-ui/src/components/ui/alert.tsx), [`activity-row-styles.ts:15`](../../../packages/shared-ui/src/components/ui/activity-row-styles.ts) |

```tsx
// Tinted surface class — apps/app/src/components/thread/timeline/TimelineWorkingIndicator.tsx:120
<div className="mt-2 rounded-2xl border border-border-hairline bg-timeline-accent/10 px-4 py-2">

// Tinted surface class — apps/app/src/components/thread/ThreadContinueControl.tsx:427
!isAutoRetrying && "border-destructive/25 bg-destructive/[0.04]",

// Arbitrary mix — plugins/tasks/views/work/slip.tsx:47
"bg-[color-mix(in_oklab,var(--attention)_18%,var(--surface-elevated))]",

// Inside shared components — packages/shared-ui/src/components/ui/notice.tsx:6
const NOTICE_FRAME_CLASS: Record<StatusTone, string> = {
  error: "border-destructive/25 bg-destructive/8",
  warning: "border-status-needs-you/40 bg-surface-attention",
  success: "border-success/25 bg-success/8",
  result: "border-success/25 bg-success/8",
  active: "border-timeline-accent/28 bg-timeline-accent/7",
  pending: "border-border bg-surface-raised-solid",
  neutral: "border-border bg-surface-raised-solid",
};
```

```css
/* Plugin CSS mix — standalone-plugins/state-machines/src/styles/overview.css:193 */
.stm-triage-clear {
  border: 1px solid color-mix(in oklab, var(--success) 32%, var(--border));
  background: color-mix(in oklab, var(--success) 7%, var(--card));
}
```

On 17 December 2026 the most common raw values in `apps/app/src`, `packages`, `plugins` and `standalone-plugins` (all tints, including the pills other families own) were `bg-destructive/10` 16, `bg-warning/10` 14, `bg-success/12` 10, `bg-warning/15` 7, `bg-success/10` 6, `bg-timeline-accent/10` 5, `border-warning/30` 6, `border-destructive/40` 5 and `border-success/30` 3.

## Recipe

Wait for the [tokens](#build-first) to land and for `Notice` to use them. Then map by meaning, not by the old colour.

### Pick the token

| Old value on a surface | Meaning | After |
| --- | --- | --- |
| `bg-destructive/4` to `/8`, `bg-destructive/[0.04]`, CSS `var(--destructive) 5–11%` | Failed, broken | `bg-surface-destructive` (exists) |
| `border-destructive/20` to `/40`, `ring-destructive/15` to `/25` | Its edge | `border-surface-destructive-border` (exists), `ring-surface-destructive-border` |
| `bg-success/6` to `/10`, CSS `var(--success) 6–8%` | A result worth seeing, done | `bg-surface-success` (new) |
| `border-success/25` to `/45`, CSS `var(--success) 28–42%` | Its edge | `border-surface-success-border` (new) |
| `bg-timeline-accent/7` to `/10` | Running | `bg-surface-running` (new) |
| `border-timeline-accent/…` | Its edge | `border-surface-running-border` (new) |
| `bg-attention/…`, `bg-status-needs-you/…`, CSS `var(--attention) 6–18%`, and `bg-warning/10` when it means the person must act | Needs you | `bg-surface-attention` (exists) |
| `border-attention/30`, `/50`, `border-status-needs-you/40`, `border-warning/30` to `/60` when it means needs you, CSS `var(--attention) 28–32%` | Its edge | `border-surface-attention-border` (new) |
| `bg-warning/10`, `border-warning/30`, CSS `var(--warning) 6%` for an orange warning that is not needs you | Warning | No token yet. Do not change it or invent a value; the lines stay in the inventory until [Open questions](#open-questions) is answered (`overview.css:350`, `:351`). |
| `hover:bg-<tone>/N` on a control | Status-tinted hover | No token. Leave the line; it stays in the inventory (`workbench.tsx:806`, `companion.tsx:367`). [States](../foundations/states.md#open-questions) holds the question; a new control on a status tint hovers with `bg-state-hover`. |

Strengths change slightly: a `/10` success surface becomes 8 %, an 18 % attention slip becomes 14 % (light) or 12 % (dark). That is the point of the tokens; check the screen still reads.

### Tailwind classes

```tsx
// Before — apps/app/src/components/dialogs/AddMachineDialog.tsx:396
<div className={cn("flex items-center gap-2.5 rounded-md px-3 py-2.5", connectedHost === null ? "bg-muted/40" : "bg-success/10")}>

// After
<div className={cn("flex items-center gap-2.5 rounded-md px-3 py-2.5", connectedHost === null ? "bg-surface-recessed" : "bg-surface-success")}>
```

```tsx
// Before — apps/app/src/components/thread/ThreadContinueControl.tsx:427
!isAutoRetrying && "border-destructive/25 bg-destructive/[0.04]",

// After
!isAutoRetrying && "border-surface-destructive-border bg-surface-destructive",
```

The grey half of a ternary (`bg-muted/40`) is [Surface fills](surface-fills.md); move it in the same change when the line is already open.

### Arbitrary mixes

```tsx
// Before — apps/app/src/components/thread/ThreadInboxReason.tsx:530
"bg-[color-mix(in_oklab,var(--attention)_8%,var(--surface-raised-solid,var(--card)))]",

// After
"bg-surface-attention",
```

A mix over an opaque surface (`var(--card)`, `var(--surface-elevated)`) becomes a translucent token. It looks the same while it sits on that surface. If the element floats over other content, keep an opaque surface under it (a parent with `bg-card`).

### Plugin CSS

Use the host's variables; no import is needed.

```css
/* Before — standalone-plugins/state-machines/src/styles/overview.css:193 */
.stm-triage-clear {
  border: 1px solid color-mix(in oklab, var(--success) 32%, var(--border));
  background: color-mix(in oklab, var(--success) 7%, var(--card));
}

/* After */
.stm-triage-clear {
  border: 1px solid var(--surface-success-border);
  background: var(--surface-success);
}
```

Plugin CSS already reads host surface tokens this way, for example `background: var(--surface-attention)` in [`canvas/app.css:217`](../../../standalone-plugins/canvas/app.css).

A panel that switches tone through the plugin's own variables changes on the panel, not in the variables, which other parts still read:

```css
/* Before — standalone-plugins/state-machines/src/styles/inspector.css:831 */
.stm-now {
  border: 1px solid color-mix(in oklab, var(--stm-now-color) 30%, transparent);
  background: var(--stm-current-bg); /* color-mix(in oklab, var(--success) 8%, var(--popover)) */
}
.stm-now--attention { background: var(--stm-attention-bg); }
.stm-now--failed { background: var(--stm-failed-bg); }

/* After */
.stm-now {
  border: 1px solid var(--surface-running-border);
  background: var(--surface-running);
}
.stm-now--attention {
  border-color: var(--surface-attention-border);
  background: var(--surface-attention);
}
.stm-now--failed {
  border-color: var(--surface-destructive-border);
  background: var(--surface-destructive);
}
```

Use `--surface-running` for a state that is in progress and `--surface-success` where the panel says a result. `.stm-now--paused` and `--ended` are grey (`--stm-hairline`, `--surface-recessed`) and belong to [Surface fills](surface-fills.md). The `--stm-*-bg` definitions in `base.css` are [Plugin CSS tokens](plugin-css-tokens.md)'.

### Imports

Tokens need no import. App, `packages/*`, plugins and standalone plugins in this repository use the utilities (`bg-surface-success`) or the variables (`var(--surface-success)`). A plugin built outside this repository gets the variables from the host page, but not the utilities; see [Open questions](#open-questions).

## Leave alone

| Site | Why |
| --- | --- |
| [`MentionMenu.tsx:371`](../../../apps/app/src/components/promptbox/mentions/MentionMenu.tsx) `bg-timeline-accent/[0.06]` | Marks an unseen row, not a status. No token ([States](../foundations/states.md)). Excluded. |
| [`plugins/monaco-editor/app.tsx:648`](../../../plugins/monaco-editor/app.tsx), [`workspace-github/components/sync-notice.tsx:132`](../../../standalone-plugins/workspace-github/components/sync-notice.tsx), Canvas `.cnv-overlay-toast[data-state="failed"]`, Skill Discovery `.sd-notice[role="alert"]` | A tinted bar or box with a message: [Notices](notices.md). Excluded. |
| Chat Topics chips and badges (`.ctf-wait-chip`, `.ct-item-badge`), State Machines `.stm-pill`, `.stm-chip`, `.stm-meta-chip--start`, Canvas `.cnv-chip`, [`SlackImportView.tsx:1720`](../../../plugins/team-chat/app/SlackImportView.tsx) | Pills: [Label chips](label-chips.md). Excluded by file, by `text-[10px]`, or by the 10–19 % `transparent` background rule. |
| State Machines `.stm-triage-glyph--*` (`overview.css:86`, `:91`) | Icon tiles. Skipped by the 10–19 % `transparent` background rule. |
| Report Bug `.report-bug-badge-halo`, `.report-bug-badge-circle`, `.report-bug-auto-close-fill` | The sent-report success badge and its countdown: a success mark and a progress fill. Excluded. |
| Canvas `.cnv-before`, `.cnv-after` (`editor.css:211`, `:215`) and `.cnv-published-value[data-value-changed]` | Diff edges and a changed-value highlight, not statuses. Excluded. |
| Glance `glance.css:19` (`from {` keyframe) | A flash animation. [Motion values](motion-values.md). Excluded. |
| Project Actions `.pa-failed > .pa-button` | A failed action button and its hover. [Buttons](buttons.md). Excluded. |
| Inline UI `steps.css:83` | A step track. [Step indicators](step-indicators.md). Excluded. |
| Workdesk `.wd-toggle[aria-pressed="true"]` (`app.css:265`) | A pressed toggle tinted amber: a selected state, not a status. Excluded. |
| `app.css` glows and halos (`apps/app/src/app.css`) | Named effects. Excluded; the needs-you band border at `app.css:1343` is listed by hand. |
| `0 0 0 Npx` halo rings, `ring-[…]`, `stroke`, gradients | Marks and illustrations. Named in `unless`. |
| [`plugins/plugin-api-docs/src/wireframes.tsx`](../../../plugins/plugin-api-docs/src/wireframes.tsx), `plugins/theme-preview`, `theme.css`, `apps/app/src/lib/themes` | Drawings, and the token definitions themselves. Excluded. |

## Check your work

- Before migrating, the tokens commit must pass `node scripts/build-queue.mjs --label status-fills -- pnpm --filter @omnyo/app test src/components/ui/theme.test.ts src/components/ui/text-tier-guard.test.ts src/components/ui/design-tokens.test.ts`.
- `text-tier-guard.test.ts` ("keeps each committed shared tint utility represented in the guard", line 69) fails today. Neither on-fill `:where(…)` list in `theme.css` has `bg-destructive/8`, `/12`, `/[0.04]`, `bg-success/8` or `bg-attention/10`, which `notice.tsx` 7 to 10, `ThreadContinueControl.tsx:427`, `ThreadCommentsPanel.tsx` 244 and 252, `SharePopover.tsx` 506 and 514 and `tasks/views/work/detail.tsx:494` use. CI runs only lint, typecheck, the build and `pnpm test:scripts`, so nothing flags it. The tokens commit clears `notice.tsx`; the rest clear as they move here or to [Notices](notices.md) (`ThreadCommentsPanel`, `SharePopover`). Until then, the test may list only those sites; a new line in its failure is yours to fix.
- After each migration, run the tests next to the files you touched through the build queue: [`ThreadContinueControl.test.tsx`](../../../apps/app/src/components/thread/ThreadContinueControl.test.tsx), [`ThreadInboxReason.test.tsx`](../../../apps/app/src/components/thread/ThreadInboxReason.test.tsx), [`AddMachineDialog.test.tsx`](../../../apps/app/src/components/dialogs/AddMachineDialog.test.tsx) with `pnpm --filter @omnyo/app test <path>`, and `pnpm --filter omnyo-plugin-state-machines test`, `pnpm --filter omnyo-plugin-tasks test`, `pnpm --filter omnyo-plugin-automations test`, each through `node scripts/build-queue.mjs --label status-fills -- …`. Re-run `text-tier-guard.test.ts` whenever a file gains a `bg-surface-*` utility.
- Catalog: Foundations → Color (`foundations--color`) shows each status set's tint (`STATUS_SETS` in [`theme.stories.tsx:672`](../../../apps/app/src/components/ui/theme.stories.tsx)); Components → Notice (`components--notice--overview`) shows every framed tone.
- Light and dark: `--surface-destructive` is 6 % in light and 8 % in dark, the others are the same in both. Check text on each tint stays at `text-foreground` or the on-fill tiers, not the plain muted tiers.
- Coarse pointer: no change of its own.
- Forced colours: tints are not painted. A tinted surface must keep a border or another cue (a heading, a mark) so its meaning survives.
- Palettes: Catppuccin swaps the hues of `--attention` and `--warning` ([Status tones](../foundations/status-tones.md#open-questions)); check one non-default palette from Settings → Appearance.

## Build first

Each token added here follows [Adding or removing a token](README.md#adding-or-removing-a-token).

No shared owner exists for success and running surfaces, or for the attention edge. Add the tokens, move `Notice` onto them, and update the catalog and docs in one commit; migrate afterwards.

### Tokens

Add to `:root` (light, near `--surface-destructive`, [`theme.css:993`](../../../apps/app/src/components/ui/theme.css)) and `.dark` (near [`theme.css:1319`](../../../apps/app/src/components/ui/theme.css)). Values copy what `Notice` draws today, so `Notice` does not change when it moves.

| Token | Light | Dark | Copied from |
| --- | --- | --- | --- |
| `--surface-success` | `color-mix(in oklab, var(--success) 8%, transparent)` | same | `Notice` `bg-success/8` |
| `--surface-success-border` | `color-mix(in oklab, var(--success) 25%, transparent)` | same | `Notice` `border-success/25` |
| `--surface-running` | `color-mix(in oklab, var(--timeline-accent) 7%, transparent)` | same | `Notice` `bg-timeline-accent/7` |
| `--surface-running-border` | `color-mix(in oklab, var(--timeline-accent) 28%, transparent)` | same | `Notice` `border-timeline-accent/28` |
| `--surface-attention-border` | `color-mix(in oklab, color-mix(in oklch, var(--attention) 32%, var(--attention-text)) 40%, transparent)` | same formula | `Notice` `border-status-needs-you/40`, with `--color-status-needs-you` written out: it lives only in `@theme inline` (`theme.css:65`), which Tailwind does not emit as a variable, and [Status tones](../foundations/status-tones.md) says to copy its formula exactly |

Register them in the `@theme inline` block beside [`theme.css:104`](../../../apps/app/src/components/ui/theme.css):

```css
--color-surface-success: var(--surface-success);
--color-surface-success-border: var(--surface-success-border);
--color-surface-running: var(--surface-running);
--color-surface-running-border: var(--surface-running-border);
--color-surface-attention-border: var(--surface-attention-border);
```

This gives `bg-surface-success`, `border-surface-success-border`, `bg-surface-running`, `border-surface-running-border` and `border-surface-attention-border`. The running name follows the existing `--color-status-running-text` (`theme.css:75`) and [Status tones](../foundations/status-tones.md); `StatusTone` calls the same meaning `active`. Add the same five `--color-*` lines to [`apps/mobile/global.css`](../../../apps/mobile/global.css) beside lines 68 to 70.

Plugins compile Tailwind against a copy of these `@theme` blocks in [`plugin-theme.generated.ts`](../../../packages/plugin-build/src/generated/plugin-theme.generated.ts) (lines 88 to 92 hold the existing surface pairs). Regenerate it in the same commit with `node packages/plugin-build/scripts/generate-plugin-theme.mjs` (also run by `pnpm --filter @omnyo/plugin-build generate`); without it a plugin's `bg-surface-success` compiles to nothing.

One plugin already asks for the success variable: `.wd-decision:hover` in [`workdesk/app.css:888`](../../../standalone-plugins/workdesk/app.css) reads `var(--surface-success, var(--surface-raised-solid))`, which falls back today. Once the token lands it turns green on hover. [Token fallbacks](token-fallbacks.md) owns that line and replaces it with `var(--surface-raised-solid)`; update that page's recipe in the same commit (keep the success tint or not, but decide).

No `--surface-warning`. `StatusTone` `warning` is needs-you amber, which already has `--surface-attention`; whether orange `--warning` surfaces stay is open.

### Shared owners to move in the same commit

| File | Change |
| --- | --- |
| [`notice.tsx:6`](../../../packages/shared-ui/src/components/ui/notice.tsx) | `success` and `result` → `border-surface-success-border bg-surface-success`; `active` → `border-surface-running-border bg-surface-running`; `warning` → `border-surface-attention-border bg-surface-attention`; `error` → `border-surface-destructive-border bg-surface-destructive`. The error change is visible: 8 % becomes 6 % in light, and the dark edge goes from 25 % to 30 %. |
| [`alert.tsx:18`](../../../packages/shared-ui/src/components/ui/alert.tsx) | `success` → `border-surface-success-border bg-surface-success` (from 30 % and 10 %). Leave `warning` (`border-warning/30 bg-warning/10`, orange) until the warning question is answered. |
| [`activity-row-styles.ts:15`](../../../packages/shared-ui/src/components/ui/activity-row-styles.ts) | `failed`: `bg-destructive/5 ring-destructive/20` → `bg-surface-destructive ring-surface-destructive-border`. |
| [`workflow-progress.tsx:900`](../../../packages/shared-ui/src/components/ui/workflow-progress.tsx) | Error line `bg-destructive/5 ring-destructive/15` → `bg-surface-destructive ring-surface-destructive-border`. |
| [`resource/detail-controls.tsx:101`](../../../packages/shared-ui/src/components/ui/resource/detail-controls.tsx) | `border-success/30 bg-success/10` → `border-surface-success-border bg-surface-success`. |
| [`packages/plugin-registry/r/notice.json`](../../../packages/plugin-registry/r/notice.json), `alert.json`, `activity-row-styles.json`, `workflow-progress.json`, `resource-detail-controls.json` | Regenerate with `pnpm --filter @omnyo/plugin-registry generate` so plugins copy the new classes. All five modules above are published there. |

### Guards and tests

- [`text-tier-guard.test.ts`](../../../apps/app/src/components/ui/text-tier-guard.test.ts) fails on any committed `bg-surface-*` utility missing from the on-fill list. Add `[class~="bg-surface-success"]` and `[class~="bg-surface-running"]` to the `:where(…)` list at [`theme.css:1480`](../../../apps/app/src/components/ui/theme.css) (the one that sets `--subtle-foreground: var(--subtle-foreground-on-fill)`), next to `bg-surface-attention` and `bg-surface-destructive`.
- [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts): add a "semantic surfaces" case per token (registered as `--color-surface-*`, mixed in oklab from its status colour) after the attention case at line 787, and a row per fill to `tierSurfaces` (line 1291). The expected contrasts come from running the test once.
- After the migration, add a literal to `LITERALS` in [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts), for example `/(?<![\w-])(?:bg|border)-(?:success|timeline-accent)\/(?:7|8|25|28)(?![\w])/g` → "a status surface token", so shared code cannot go back.

### Catalog and docs

- [`theme.stories.tsx:672`](../../../apps/app/src/components/ui/theme.stories.tsx) `STATUS_SETS`: set `tint` to `bg-surface-destructive`, `bg-surface-attention`, `bg-surface-success` and `bg-surface-running` (Foundations → Color, `foundations--color`).
- [Status tones](../foundations/status-tones.md): add the five tokens to "Status tokens" and update "Raw value → token".
- [Notice](../components/notice.md): update the frame classes.

### Accessibility

- Text on the new fills uses the on-fill tiers once the utilities are in the `:where(…)` list.
- Tints vanish in forced colours; every component that uses them keeps a border (`Notice`, `Alert`) or a mark.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "tw-status-tints",
      "pattern": "(?<![\\w-])(?:[\\w\\[\\]&>=/-]+:)*(?:bg|border(?:-[trblxy])?|ring|from|to|via|divide|outline)-(?:destructive|warning|success|attention|status-needs-you|timeline-accent|success-foreground|warning-text|attention-text|destructive-text)/(?:\\d+|\\[[\\d.]+\\])(?![\\w-])",
      "unless": "rounded-full|(?<![\\w:-])text-(?:success-foreground|warning-text|destructive-text|attention-text|timeline-accent|status-[a-z-]+)(?![\\w-])|(?<![\\w-])border(?:-[trblxy])? border(?:-[trblxy])?-(?:destructive|warning|success|attention)/\\d+[^\"'`]*bg-(?:destructive|warning|success|attention)/|ring-\\[|0_0_0_|(?<![\\w-])inset-y-0(?![\\w-])|(?<![\\w-])h-1(?:\\.5)?(?![\\w.-])|^\\s*\\w+:\\s*\"ring-[\\w-]+/\\d+\",?$|\\? \"bg-timeline-accent/\\d+\"|: \"bg-timeline-accent/\\d+\"|return \"bg-timeline-accent/\\d+\"|(?<![\\w-])h-px(?![\\w-])|(?<![\\w-])ring-4(?![\\w-])|^\\s*\"?[\\w-]+\"?:\\s*\"bg-[\\w/-]+ text-foreground\",?\\s*$|text-\\[10px\\]",
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "plugins/theme-preview",
        "apps/app/src/components/ui/theme.css",
        "apps/app/src/lib/themes",
        "apps/app/src/components/promptbox/mentions/MentionMenu.tsx",
        "plugins/monaco-editor/app.tsx",
        "standalone-plugins/workspace-github/components/sync-notice.tsx"
      ],
      "note": "A status colour with an opacity modifier on a surface. Pills (a status text colour or `rounded-full` on the line), bars, dividers, halos and tone maps for chips are left to other families."
    },
    {
      "id": "css-status-mixes",
      "pattern": "color-mix\\(in[ _]\\w+,[ _]*var\\(--(?:warning|success|destructive|attention|warning-text|success-foreground|destructive-text|attention-text|timeline-accent)(?:,[^)]*)?\\)[ _]*\\d+(?:\\.\\d+)?%",
      "unless": "^\\s*color:|text-\\[|stroke|shadow|0 0 0 \\d|0_0_0_|ring-\\[|--[\\w-]*(?:text|ring)\\s*:|gradient\\(\\d|radial-gradient|90deg|^\\s*--[\\w-]+\\s*:|background(?:-color)?:\\s*color-mix\\([^;]*\\s1\\d(?:\\.\\d+)?%,\\s*transparent\\)",
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/theme-preview",
        "apps/app/src/components/ui/theme.css",
        "apps/app/src/lib/themes",
        "apps/app/src/app.css",
        "standalone-plugins/canvas/app.css",
        "standalone-plugins/canvas/editor.css",
        "standalone-plugins/chat-topics/app.css",
        "standalone-plugins/glance/components/glance.css",
        "standalone-plugins/inline-ui/steps.css",
        "standalone-plugins/project-actions/app.css",
        "standalone-plugins/report-bug/app.css",
        "standalone-plugins/skill-discovery/app.css",
        "standalone-plugins/state-machines/src/styles/base.css",
        "standalone-plugins/workdesk/app.css"
      ],
      "note": "A status colour mixed by hand into a surface, in plugin CSS or an arbitrary Tailwind value. Text colours, marks, custom property definitions and 10–19 % pill and tile backgrounds are left out; excluded files hold only chips, notices, tiles, buttons or effects."
    }
  ],
  "sites": [
    { "file": "packages/shared-ui/src/components/ui/notice.tsx", "symbol": "NOTICE_FRAME_CLASS (6)", "note": "The values the new tokens copy. Moves in the Build first commit." },
    { "file": "packages/shared-ui/src/components/ui/alert.tsx", "symbol": "success variant (18)", "note": "`border-success/30 bg-success/10`. The success pair, in the Build first commit." },
    { "file": "packages/shared-ui/src/components/ui/activity-row-styles.ts", "symbol": "ACTIVITY_ROW_CLASS.failed (15)", "note": "`bg-destructive/5 ring-destructive/20`. `bg-surface-destructive ring-surface-destructive-border`." },
    { "file": "packages/shared-ui/src/components/ui/workflow-progress.tsx", "symbol": "error line (900)", "note": "`bg-destructive/5 ring-destructive/15`. `bg-surface-destructive ring-surface-destructive-border`." },
    { "file": "packages/shared-ui/src/components/ui/resource/detail-controls.tsx", "symbol": "copied state (101)", "note": "`border-success/30 bg-success/10`. The success pair." },
    { "file": "apps/app/src/components/ui/theme.stories.tsx", "symbol": "STATUS_SETS (672)", "note": "Catalog tints `bg-destructive/8`, `bg-success/8`. Point them at the tokens." },
    { "file": "apps/app/src/app.css", "symbol": "[data-needs-you-layout=\"attached\"] (1342)", "note": "`border: 1px solid color-mix(in oklab, var(--attention) 30%, transparent)`. `var(--surface-attention-border)`." },
    { "file": "standalone-plugins/state-machines/src/styles/inspector.css", "symbol": ".stm-now and its --attention and --failed modifiers", "lines": [831, 842, 846], "note": "The Now panel (`LiveInspector.tsx:135`), tinted per tone through the plugin's `--stm-current-bg` (success 8 %), `--stm-attention-bg` and `--stm-failed-bg`, with a border mixed 30 % from `--stm-now-color`. Point each tone at the status surface token and its border (`--surface-running` or `--surface-success`, `--surface-attention`, `--surface-destructive`). The grey `--paused` and `--ended` rule (850, `--stm-hairline` and `--stm-final-bg`) is not a status tint; it is Surface fills'. Only Radii claims a line of it today (the radius)." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**30 matching lines in 13 files** (app 9 · plugins 4 · standalone plugins 17), plus 8 listed by hand.

### `tw-status-tints` — 14 lines in 9 files

A status colour with an opacity modifier on a surface. Pills (a status text colour or `rounded-full` on the line), bars, dividers, halos and tone maps for chips are left to other families.

| File | Lines |
| --- | --- |
| [apps/app/src/components/commands/AppCommandShortcutOverlay.tsx](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) | 1021 |
| [apps/app/src/components/dialogs/AddMachineDialog.tsx](../../../apps/app/src/components/dialogs/AddMachineDialog.tsx) | 400 |
| [apps/app/src/components/thread/ThreadContinueControl.tsx](../../../apps/app/src/components/thread/ThreadContinueControl.tsx) | 346, 427 |
| [apps/app/src/components/thread/ThreadInboxReason.tsx](../../../apps/app/src/components/thread/ThreadInboxReason.tsx) | 531 |
| [apps/app/src/components/thread/timeline/TimelineWorkingIndicator.tsx](../../../apps/app/src/components/thread/timeline/TimelineWorkingIndicator.tsx) | 120, 188, 212 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 1519 |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | 993 |
| [standalone-plugins/glance/components/companion.tsx](../../../standalone-plugins/glance/components/companion.tsx) | 335 |
| [standalone-plugins/glance/components/companion.tsx](../../../standalone-plugins/glance/components/companion.tsx) | 335 |
| [standalone-plugins/glance/components/companion.tsx](../../../standalone-plugins/glance/components/companion.tsx) | 335 |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | 824 |

### `css-status-mixes` — 16 lines in 5 files

A status colour mixed by hand into a surface, in plugin CSS or an arbitrary Tailwind value. Text colours, marks, custom property definitions and 10–19 % pill and tile backgrounds are left out; excluded files hold only chips, notices, tiles, buttons or effects.

| File | Lines |
| --- | --- |
| [apps/app/src/components/thread/ThreadInboxReason.tsx](../../../apps/app/src/components/thread/ThreadInboxReason.tsx) | 530 |
| [plugins/tasks/views/work/slip.tsx](../../../plugins/tasks/views/work/slip.tsx) | 47, 49, 51 |
| [standalone-plugins/state-machines/src/styles/attention.css](../../../standalone-plugins/state-machines/src/styles/attention.css) | 7, 10, 27 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 548, 556, 557 |
| [standalone-plugins/state-machines/src/styles/overview.css](../../../standalone-plugins/state-machines/src/styles/overview.css) | 194, 195, 345, 346, 350, 351 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [packages/shared-ui/src/components/ui/notice.tsx](../../../packages/shared-ui/src/components/ui/notice.tsx) | `NOTICE_FRAME_CLASS (6)` | The values the new tokens copy. Moves in the Build first commit. |
| [packages/shared-ui/src/components/ui/alert.tsx](../../../packages/shared-ui/src/components/ui/alert.tsx) | `success variant (18)` | `border-success/30 bg-success/10`. The success pair, in the Build first commit. |
| [packages/shared-ui/src/components/ui/activity-row-styles.ts](../../../packages/shared-ui/src/components/ui/activity-row-styles.ts) | `ACTIVITY_ROW_CLASS.failed (15)` | `bg-destructive/5 ring-destructive/20`. `bg-surface-destructive ring-surface-destructive-border`. |
| [packages/shared-ui/src/components/ui/workflow-progress.tsx](../../../packages/shared-ui/src/components/ui/workflow-progress.tsx) | `error line (900)` | `bg-destructive/5 ring-destructive/15`. `bg-surface-destructive ring-surface-destructive-border`. |
| [packages/shared-ui/src/components/ui/resource/detail-controls.tsx](../../../packages/shared-ui/src/components/ui/resource/detail-controls.tsx) | `copied state (101)` | `border-success/30 bg-success/10`. The success pair. |
| [apps/app/src/components/ui/theme.stories.tsx](../../../apps/app/src/components/ui/theme.stories.tsx) | `STATUS_SETS (672)` | Catalog tints `bg-destructive/8`, `bg-success/8`. Point them at the tokens. |
| [apps/app/src/app.css](../../../apps/app/src/app.css) | `[data-needs-you-layout="attached"] (1342)` | `border: 1px solid color-mix(in oklab, var(--attention) 30%, transparent)`. `var(--surface-attention-border)`. |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | `.stm-now and its --attention and --failed modifiers`, lines 831, 842, 846 | The Now panel (`LiveInspector.tsx:135`), tinted per tone through the plugin's `--stm-current-bg` (success 8 %), `--stm-attention-bg` and `--stm-failed-bg`, with a border mixed 30 % from `--stm-now-color`. Point each tone at the status surface token and its border (`--surface-running` or `--surface-success`, `--surface-attention`, `--surface-destructive`). The grey `--paused` and `--ended` rule (850, `--stm-hairline` and `--stm-final-bg`) is not a status tint; it is Surface fills'. Only Radii claims a line of it today (the radius). |

<!-- inventory:end -->

## Open questions

- **Orange warning surfaces.** `StatusTone` `warning` is needs-you amber, while `Alert variant="warning"` (`alert.tsx:18`) and sites such as `bg-warning/10` in `plugins/monaco-editor/app.tsx:648` use orange `--warning`; they could become `--surface-attention` or get a `--surface-warning`. **Until decided:** leave orange warning surfaces as they are; they stay in the inventory.
- **Plugins built outside this repository** read host variables at run time, but their Tailwind theme comes from `@omnyo/plugin-build`, which is `private` (`packages/plugin-build/package.json:3`), so they cannot get the new utilities. **Until decided:** in such a plugin, write `var(--surface-success)` in CSS or `bg-(--surface-success)` in a class, not `bg-surface-success`.
