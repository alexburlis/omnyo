# Status row

Show a thing, its state, details and actions on one line.

| | |
| --- | --- |
| Family | Rows and lists |
| Modules | `status-row`, `status-dot`, `meta-chip` |
| App import | `import { StatusList, StatusRow, StatusBadge, StatusDot, type StatusTone } from "@omnyo/shared-ui/status-row";` and `import { MetaChip } from "@omnyo/shared-ui/meta-chip";` A part that only draws the mark imports `StatusDot` from `"@omnyo/shared-ui/status-dot"`. |
| Plugin import | `import { StatusList, StatusRow, StatusBadge, StatusDot, type StatusTone } from "@/components/ui/status-row";`, `import { StatusDot } from "@/components/ui/status-dot";`, `import { MetaChip } from "@/components/ui/meta-chip";` Standalone plugins in this repository import `@omnyo/shared-ui/status-row`, `@omnyo/shared-ui/status-dot` and `@omnyo/shared-ui/meta-chip` like the app. A plugin built outside this repository installs [`status-row.json`](../../../packages/plugin-registry/r/status-row.json) (it pulls in `resource-row`, with its menus), [`status-dot.json`](../../../packages/plugin-registry/r/status-dot.json) (only `utils`) and [`meta-chip.json`](../../../packages/plugin-registry/r/meta-chip.json) |
| Source | [`status-row.tsx`](../../../packages/shared-ui/src/components/ui/status-row.tsx), [`status-dot.tsx`](../../../packages/shared-ui/src/components/ui/status-dot.tsx), [`meta-chip.tsx`](../../../packages/shared-ui/src/components/ui/meta-chip.tsx) |
| Catalog | Components → Status row (`components--status-row--overview`), example [`status-row.tsx`](../../../apps/app/.ladle/catalog/examples/status-row.tsx), page [`status-row.stories.tsx`](../../../apps/app/src/components/ui/status-row.stories.tsx) |
| Tests | No unit test of its own. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

On 17 December 2026, `status-row` is imported by 30 files outside `shared-ui`, `status-dot` by 20 and `meta-chip` by 3.

`StatusTone` is the one status vocabulary. `StatusDot` draws its mark, `StatusBadge` its word, `StatusRow` puts both on a line with details and actions, and [Notice](notice.md) uses the same tones. The table of meanings is in DESIGN.md, Status marks, and in [Status tones](../foundations/status-tones.md).

## Use it for

- A short list of things that each have a state: dev servers, waits, permissions, trusted devices, machines.
- One line that says what it is, how it is doing and what you can do about it.
- `StatusDot` on its own beside a name, in a [List row](list-row.md), a tab, a timeline step or a card.
- `StatusBadge` on its own after a title, for example in a [Resource list](resource-list.md) row's `state`.
- `MetaChip` for a small glyph, with a count if it needs one, inside a dense row; its description is its tooltip and its accessible name.

## Use something else when

| Situation | Use |
| --- | --- |
| Browsing, searching or filtering a long collection | [Resource list](resource-list.md) |
| A word on a row that is not a state (fork, Official, a branch) | [Badge](badge.md) |
| A problem or result on the page, with a message | [Notice](notice.md) |
| Content could not load | [Load error](load-error.md) |
| Picking which item a panel shows | [List row](list-row.md) |
| Waiting work on an app or tool in navigation | `NavBadgeMark` in [Navigation strip](navigation-strip.md) |
| A count after a section title | `SECTION_COUNT_CLASS` in [Section](section-header.md) |
| A dot that means something else: unread, online, a tag colour | Keep its own style (DESIGN.md, Status marks) |

## Exports

| Export | Module | Kind | Purpose |
| --- | --- | --- | --- |
| `StatusTone` | `status-dot`, re-exported by `status-row` | type | `"active" \| "success" \| "result" \| "pending" \| "warning" \| "error" \| "neutral"` |
| `StatusDot` | `status-dot`, re-exported by `status-row` | component (`svg`) | The 12 px mark for a tone. Its own module so a small part can draw it without the row's menus. |
| `StatusBadge` | `status-row` | component (`span`) | The tone's word in a 20 px tinted pill. |
| `StatusRow` | `status-row` | component | Mark, title, status word, meta, detail, error and actions on one line. |
| `StatusList` | `status-row` | component | The `list` that holds rows, framed as a card or plain. |
| `MetaChip` | `meta-chip` | component | A glyph and an optional count with a tooltip. |
| `MetaChipTone` | `meta-chip` | type | `"neutral" \| "attention" \| "success" \| "error"` |

## Props

### `StatusDot`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `tone` | `StatusTone` | required | Shape and colour. |
| `label` | `string` | none | With a label the mark is `role="img"` with that `aria-label`. Without one it is `aria-hidden`. |
| `className` | `string` | none | Merged last. Callers add `animate-spin` to spin the arc. |

No other attribute passes through. It sets `data-tone`.

### `StatusBadge`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `tone` | `StatusTone` | required | Fill and text colour. |
| `children` | `ReactNode` | required | One short word or phrase: "Running", "Didn’t start". |
| `className` | `string` | none | Merged last. |

It renders a `span` with `data-tone`. No other attribute passes through.

### `StatusRow`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `tone` | `StatusTone` | required | The mark, and the colour of the status word. |
| `title` | `ReactNode` | required | The name, one line, cut with an ellipsis. |
| `status` | `ReactNode` | none | A `StatusBadge` of the same tone after the title. |
| `meta` | `readonly ReactNode[]` | none | Small facts after the status, joined by `·`. `null`, `undefined` and `false` items are dropped. Each item is cut; the group wraps. |
| `detail` | `ReactNode` | none | A muted sentence under the title line. |
| `error` | `ReactNode` | none | A red sentence with an `AlertCircle` glyph, under the detail. Long words break. |
| `actions` | `ReactNode` | none | Controls at the end of the line, usually `Button size="xs" variant="soft"`. |
| `leading` | `ReactNode` | `<StatusDot tone={tone} />` | Replaces the mark, for example with a spinner glyph. |
| `className` | `string` | none | Merged onto the row `div`. |
| `contextMenuItems` | `readonly ResourceOverflowMenuItem[]` | none | The same actions on right-click and on long press on a phone, through `ResourceContextMenu`. The item type is on the [Resource list](resource-list.md) page. |
| `contextMenuLabel` | `string` | `"<title> actions"` when `title` is a string, else `"Actions"` | Accessible name of that menu. |

No other attribute passes through.

### `StatusList`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `children` | `ReactNode` | required | `StatusRow`s. Each becomes a `listitem`. |
| `label` | `string` | none | `aria-label` of the `list`. Pass it. |
| `variant` | `"card" \| "plain"` | `"card"` | `card` draws the frame. `plain` sits inside a panel or card that already has an edge. |
| `className` | `string` | none | Merged last. |

### `MetaChip`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `description` | `string` | required | The tooltip and the accessible name. Say the whole fact: "2 waits will bring this chat back". |
| `icon` | `IconName` | none | Glyph from [Icon](icon.md), 14 px. |
| `label` | `ReactNode` | none | Usually a count. Without it the chip is a 20 px circle. |
| `tone` | `MetaChipTone` | `"neutral"` | Fill and text colour. |
| `className` | `string` | none | Merged last. |

It renders a focusable `span` (`tabIndex={0}`, `role="img"`) inside a [Tooltip](tooltip.md) that opens on top. It needs a `TooltipProvider` above it; the app has one at its root.

## Variants and sizes

### Tones

| Tone | Meaning | `StatusDot` shape | Mark colour | `StatusBadge` fill | `StatusBadge` text |
| --- | --- | --- | --- | --- | --- |
| `active` | Running | Open arc, 1.5 stroke | `text-timeline-accent` | `bg-timeline-accent/12` | `text-status-running-text` |
| `success` | Done, nothing left | Check, 1.7 stroke | `text-muted-foreground` | `bg-state-hover` | `text-muted-foreground` |
| `result` | A result worth seeing (deploy live); the only green | Check | `text-success-foreground` | `bg-success/12` | `text-success-foreground` |
| `pending` | Not begun, or waiting on something else | Dashed ring, 8 dashes, 1.3 stroke | `text-muted-foreground` | `bg-state-hover` | `text-muted-foreground` |
| `warning` | Needs you | 8 px dot with a 14 px halo at 24 % | `text-status-needs-you` | `bg-status-needs-you/16` | `text-status-needs-you-text` |
| `error` | Failed | Ring with a cross, 1.5 stroke | `text-destructive-text` | `bg-destructive/10` | `text-destructive-text` |
| `neutral` | Neither: idle on purpose, a schedule | 6 px dot | `text-subtle-foreground` | `bg-state-hover` | `text-muted-foreground` |

`StatusList` variants: `card` is `rounded-2xl` (16 px), `border-border`, `bg-card`, `shadow-card`, `overflow-hidden`; `plain` has no frame. Both divide rows with `divide-border-seam`.

`MetaChip` tones: `neutral` `bg-state-hover text-muted-foreground`; `attention` `bg-surface-attention text-foreground`; `success` `bg-success/12 text-success-foreground`; `error` `bg-destructive/10 text-destructive-text`.

### Sizes

`text-sm` is 13 px (15 px on a phone), `text-xs` 12 px (14 px on a phone).

| Part | Fine pointer | Coarse pointer | Type | Radius |
| --- | --- | --- | --- | --- |
| `StatusDot` | 12 px box (`size-3`); the warning halo spills 1 px past it | same | | |
| `StatusBadge` | 20 px tall (`h-5`), 8 px side padding | same | `text-xs`, medium | full |
| `StatusRow` | 12 px side padding, 10 px top and bottom, 12 px gaps; a one-line row is 44 px | same | title `text-sm` medium; meta `text-xs`; detail and error `text-xs`, 20 px line | |
| Mark slot | 14 px wide, 24 px tall, centred on the title line | same | | |
| Title line | at least 24 px, wraps status and meta under the title when short of room (4 px row gap) | same | | |
| Actions slot | at least 24 px tall, 6 px gaps | same | | |
| `MetaChip` | 20 px tall, 6 px side padding; 20 px circle without `label`; glyph 14 px | same drawn size | `text-xs`, medium, `tabular-nums` | full |
| `MetaChip` hit area | 28 px tall (`before:-inset-1`) | 36 px (`pointer-coarse:before:-inset-2`) | | |
| Action `Button size="xs"` | 20 px | 36 px | | 6 px |

In the iOS app `text-xs` follows the chrome scale everywhere (at most 1.35 times the base size), so `StatusBadge`, `MetaChip` and the row's meta, detail and error lines all grow that far with the system text size. The title (`text-sm`) follows the reading scale, up to 2 times. `MetaChip` also sets `data-type-scale="chrome"`, which holds any `text-sm` inside it to the chrome scale; `StatusBadge` does not set it. Put only the plain status word in `StatusBadge`, so the missing attribute changes nothing.

## States

| State | How it looks | Driven by |
| --- | --- | --- |
| Rest | Row has no fill, hover or focus of its own | |
| Hover, pressed, focus | Only on the buttons inside; see [Button](button.md) | |
| Error | Red line with `AlertCircle` under the title; mark and badge take `tone="error"` | `error` and `tone` |
| Busy | Pass a spinner as `leading` and `aria-busy` on the busy button; the catalog's Busy specimen uses `Icon name="Spinner"` (`size-3.5 animate-spin text-muted-foreground`) with `tone="pending"` and a disabled `aria-busy` action | caller |
| Disabled action | The action's own disabled look | caller |
| Running arc | Still in lists. Spins only where live work is the subject (timeline, running workflow agent, sidebar row): `StatusDot tone="active" className="animate-spin"` | caller |
| `MetaChip` focus | 2 px `ring/80` outline, 2 px offset (`FOCUS_RING_CLASS`); tooltip opens | keyboard focus |
| Forced colours | `StatusDot` draws in `CanvasText`; shapes still differ | `forced-colors:text-[CanvasText]` |

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | Moves to each action and each `MetaChip`, in order. A row is not a stop |
| Return or Space | Presses the focused action |
| Esc | Closes a focused `MetaChip`'s tooltip; focus stays |

`contextMenuItems` open on right-click (desktop) or long press (phone) only. DESIGN.md puts the same items in a `ResourceOverflowMenu` in `actions`, which is how the keyboard reaches them.

Roles: `StatusList` is a `list` named by `label`; a `StatusRow` inside it is a `listitem` (outside a list it is a plain `div`). The row's mark is hidden from screen readers, so always give a `status` word. A standalone `StatusDot` that carries meaning needs `label`. `MetaChip` is `role="img"` named by `description`; its glyph and count are hidden.

## Touch and phones

- Actions in `size="xs"` grow to 36 px; the row grows with them.
- `MetaChip` keeps its 20 px drawing and takes taps over 36 px.
- `contextMenuItems` open on long press on a viewport up to 767 px (`CompactLongPressMenu`), and on right-click elsewhere.
- The mobile app (`apps/mobile`) cannot use these components. Its `global.css` has `timeline-accent`, `destructive-text`, `success-foreground`, `muted-foreground`, `subtle-foreground` and `surface-attention`, but not `status-needs-you`, `status-needs-you-text` or `status-running-text`.

## Rules

- Do give every row a `status` word; the mark alone is hidden from screen readers.
- Do put the error under the title (`error`), never inline in the title or meta.
- Do use `variant="plain"` inside a panel or card that already has an edge.
- Do keep green for `result`. `success` is grey because it asks nothing of you.
- Do leave the mark out when the heading above already says it: no dashed ring under Waiting, no amber dot under Needs you.
- Don't draw a coloured circle by hand for one of these meanings. Use `StatusDot`.
- Don't tint a [Badge](badge.md) for a state; use `StatusBadge`.
- Don't change colours, type size or heights with `className`. A title that may need two lines goes in a `span` with `whitespace-normal`.
- Don't wrap the row in a button. If the whole thing opens a page, use [Resource list](resource-list.md).

## Tokens it uses

`text-timeline-accent`, `text-status-running-text`, `text-muted-foreground`, `text-subtle-foreground`, `text-success-foreground`, `bg-success`, `text-status-needs-you`, `text-status-needs-you-text`, `bg-status-needs-you`, `text-destructive-text`, `bg-destructive`, `bg-timeline-accent`, `bg-state-hover`, `bg-surface-attention`, `text-foreground`, `bg-card`, `border-border`, `shadow-card`, `divide-border-seam`, `rounded-2xl`, `text-sm`, `text-xs`, `FOCUS_RING_CLASS`. See [Status tones](../foundations/status-tones.md), [Color](../foundations/color.md), [Elevation](../foundations/elevation.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

### Coloured status dots

Family: [`status-marks`](../migration/status-marks.md). A `size-1.5` or `size-2` `rounded-full` span whose `bg-success`, `bg-warning`, `bg-destructive`, `bg-attention` or `bg-timeline-accent` comes from a tone map or ternary, and means one of the `StatusTone` meanings. Regex for the maps: `^\s*"?[a-z_-]+"?\s*:\s*"bg-(success|warning|destructive|destructive-text|attention|timeline-accent|subtle-foreground|muted-foreground)( animate-pulse)?",?\s*$` (45 lines in `apps/app/src`, `plugins` and `standalone-plugins` outside tests and stories on 17 December 2026, plus 3 in shared-ui's own `workflow-progress.tsx:461`; some are meter fills, so judge each).

| Site | Meaning | Move to |
| --- | --- | --- |
| `apps/app/src/views/thread-detail/PaneTabStrip.tsx:268` | `failed`, `needs`, `running` on a pane tab | `StatusDot` `error`, `warning`, `active` |
| `plugins/tasks/views/work/rail.tsx:57` (`SIGNAL_DOT_CLASS`) | `needs_you`, `failing`, `unreadable` | Not a status mark: a nav item's corner dot. It moves to `NavBadgeMark` in [Count badges](../migration/count-badges.md). |
| `apps/app/src/components/settings/VersionOverview.tsx:8` | checking, current, updating, blocked, update available | `StatusDot` |
| `apps/app/src/components/settings/BrowserSettingsSection.tsx:47` | ready, attention | `StatusDot` |
| `apps/app/src/components/thread/timeline/PreviewActivityRow.tsx:59` | online, starting, conflict, error, stopped | `StatusDot`, or a `StatusRow` |
| `apps/app/src/components/ui/managed-preview-link.tsx:450` | preview online or failed | `StatusDot` |
| `apps/app/src/components/thread/terminal/TerminalFrame.tsx:121` | running or disconnected, with `role="status"` | `StatusDot` with `label` |
| `plugins/account-pool/app.tsx:463` (Held, Exhausted, Error, Disabled, Ready), `plugins/account-pool/NativeClaudeProfiles.tsx:85` (`STATUS_LABELS`: Ready, Sign in required, Removed, Check timed out and others) | A dot and a word per account or profile | `StatusDot` and `StatusBadge` |
| `plugins/account-usage/components/usage-footer.tsx:49` | ready, exhausted, held, error | `StatusDot` |
| `plugins/automations/workflow-draft-reader.tsx:84` | review rejected or approved (4 px dot) | `StatusDot` |
| `standalone-plugins/state-machines/src/ui/primitives.tsx:56` (its own `StatusDot`, `.stm-status-dot`), `:31` (`Pill` dot) | live, attention, failed, paused, ended | `StatusDot` |
| `packages/shared-ui/src/components/ui/resource/atoms.tsx:7` (`ResourceStatus`) | success, warning, error, muted dot | See [Resource list](resource-list.md), Open questions |

Leave alone (DESIGN.md: a dot that means something else keeps its style): machine and person online (`MachineStatusDot.tsx`, `team-chat/app/ChatSidebar.tsx:794`, `storage-retention/app.tsx:2020`, `sidebar-row-classes.ts:28`), the account connection dot (`AccountAvatar.tsx`, `RailAccountButton.tsx`), pull-request state (`lib/pull-request-display.ts`), meter fills (`account-usage/components/usage-rail.tsx:39`, `provider-usage/usage-format.ts`, `account-pool/app.tsx:1013`), progress pips (`automations/workflow-setup.tsx:249`), Glance phase fills (`glance/components/shared.tsx:48`).

### Status words in tinted pills

Family: [`label-chips`](../migration/label-chips.md). A `rounded-full` span with a status tint (`bg-*/10` to `bg-*/16`) and the matching text colour. Regex: `rounded-full[^"`]*bg-(destructive|success|warning|status-needs-you|timeline-accent)/1[0-9][^"`]*\b(px|pl)-` (4 matches in `apps/app/src`, `plugins` and `standalone-plugins`, and a fifth in shared-ui, `question-form.tsx:511`, the "Recommended" pill) plus the tone maps below.

| Site | Move to |
| --- | --- |
| `standalone-plugins/glance/components/shared.tsx:76` (`StatusChip`, `statusClasses` at `:22`) | `StatusBadge`; the file already maps each status to a `StatusTone` in `statusTones` (`:35`) |
| `plugins/automations/overview-view.tsx:544` (`AutomationProblemRow` at `:484`, a span with `bg-warning/10` or `bg-destructive/10`) | `StatusBadge tone="warning"` or `"error"` |
| `apps/app/src/components/onboarding/OnboardingViews.tsx:469`, `:1569`, `:1678` | `StatusBadge tone="result"` |
| `apps/app/src/components/thread/decision-view/DecisionView.tsx:880` | Not a state: a copy of `question-form`'s "Recommended" pill (`RecommendedPill`, `question-form.tsx:509`) with `text-[11px]` for `text-caption`. It goes when `DecisionView` moves onto [Question form](question-form.md) (`option-cards` family) |
| `standalone-plugins/state-machines/src/ui/primitives.tsx:31` (`Pill`) | `StatusBadge` with `StatusDot` |

### Glyph and count chips

Family: [`label-chips`](../migration/label-chips.md). A 20 px `rounded-full bg-state-hover` span with an icon, a number and a `title` or `sr-only` description.

| Site | Move to |
| --- | --- |
| `plugins/tasks/views/board/index.tsx:64` (`CardMeta`: 20 px `bg-state-hover` pill, `text-2xs`, 12 px glyph, a `title` and an `sr-only` description) | `MetaChip` |

Other 20 px `bg-state-hover` pills hold words or counts, not glyphs: see [Badge](badge.md) and the `count-badges` family.

## Example

```tsx
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { StatusList, StatusRow } from "@omnyo/shared-ui/status-row";

export function DevServers() {
  return (
    <StatusList label="Dev servers">
      <StatusRow
        tone="active"
        title="localhost:61424"
        status="Running"
        meta={["Mac Pro", "started 4 min ago"]}
        actions={
          <Button size="xs" variant="soft">
            <Icon name="ExternalLink" aria-hidden="true" />
            Open
          </Button>
        }
      />
      <StatusRow
        tone="error"
        title="localhost:61423"
        status="Didn’t start"
        meta={["Mac Pro"]}
        error="The preview command exited with code 1."
      />
    </StatusList>
  );
}
```

A chip in a dense row:

```tsx
<MetaChip icon="Clock" label="2" tone="attention" description="2 waits will bring this chat back" />
```

## Open questions

- `MetaChipTone` names differ from `StatusTone`, and the same name looks different: `MetaChip` `success` is green like `StatusBadge` `result`, while `StatusBadge` `success` is grey (`meta-chip.tsx:9-14`, `status-row.tsx:12-20`). **Until decided:** map by look: `warning` becomes `attention`, `result` becomes `success`, `error` stays `error`, and `active`, `success`, `pending` and `neutral` become `neutral`.
- Some callers pass `Button variant="default"` or `"outline"` in `actions` (`MacosPermissionsSection.tsx:262`, `:292`), where DESIGN.md asks for `size="xs" variant="soft"` in a row. **Until decided:** new rows use `size="xs" variant="soft"`; leave the existing callers as they are.
- `status-row.json` depends on `resource-row` only for `ResourceContextMenu` (`status-row.tsx:134`), so a plugin built outside the repo that installs it also installs `resource-row.json`'s ten dependencies. **Until decided:** install it as it is; a plugin that needs only the mark installs `status-dot.json`.
