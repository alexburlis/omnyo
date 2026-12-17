# Notice

Tell someone about a problem or result, next to what it affects.

| | |
| --- | --- |
| Family | Notices |
| Modules | `notice` |
| App import | `import { Notice, type NoticeProps } from "@omnyo/shared-ui/notice";` |
| Plugin import | `import { Notice, type NoticeProps } from "@/components/ui/notice";` Standalone plugins in this repository import `@omnyo/shared-ui/notice` like the app. A plugin built outside this repository installs [`notice.json`](../../../packages/plugin-registry/r/notice.json) (needs `@omnyo/icon`, `@omnyo/status-dot`, `@omnyo/utils`). |
| Source | [`notice.tsx`](../../../packages/shared-ui/src/components/ui/notice.tsx), marks from [`status-dot.tsx`](../../../packages/shared-ui/src/components/ui/status-dot.tsx) |
| Catalog | Components → Notice (`components--notice--overview`), example [`notice.tsx`](../../../apps/app/.ladle/catalog/examples/notice.tsx), page [`notice.stories.tsx`](../../../apps/app/src/components/ui/notice.stories.tsx) |
| Tests | No unit test of its own. Call-site tests read its data attributes: [`ThreadSecondaryPanelTabContent.panelGate.test.tsx`](../../../apps/app/src/components/secondary-panel/ThreadSecondaryPanelTabContent.panelGate.test.tsx) (`data-notice-tone`), [`ThreadContinueControl.test.tsx`](../../../apps/app/src/components/thread/ThreadContinueControl.test.tsx) (`[data-notice-actions]`, `[data-notice-meta]`), [`standalone-plugins/glance/tests/ui.test.tsx`](../../../standalone-plugins/glance/tests/ui.test.tsx). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts). |

## Use it for

- A problem or result about something that is still on screen: a failed child chat, a missing CLI, a lost server connection.
- A message that stays until the person fixes it or dismisses it.
- A next step the person can take, as one or two `xs` buttons.

## Use something else when

| Situation | Use |
| --- | --- |
| A short result of what the person just did, which can go away by itself | A toast: `appToast` from `@/components/ui/app-toast` in the app ([App parts](../app-parts.md)), `toast` from `sonner` in a plugin (shimmed to the host toaster). |
| A list or panel with nothing in it | [Empty state](empty-state.md) |
| Content that failed to load and can be retried | [Load error](load-error.md) |
| A question that must be answered first | [Dialog](dialog.md) or [Confirmation](confirm-delete-dialog.md) |
| A state inside a list row (thing + state + meta + actions) | [Status row](status-row.md) |
| A save that finished | [Success check](success-check.md) beside the words |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `Notice` | Component | One-row status banner: tone mark, medium-weight heading, message, muted meta, trailing actions and an optional footer line. |
| `NoticeProps` | Type | Its props: `<section>` attributes without `children`, plus the props below. |

`NoticeMark`, `NOTICE_FRAME_CLASS`, `NOTICE_ACCENT_CLASS`, `NOTICE_TITLE_CLASS` and `NOTICE_MARK` are internal.

## Props

`Notice` renders a native `<section>`. Every `<section>` attribute except `children` passes through (`role`, `id`, `aria-*`, `data-*`, `style`, event handlers). `ref` is not in its type.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `tone` | `StatusTone`: `"error" \| "warning" \| "success" \| "result" \| "active" \| "pending" \| "neutral"` | `"neutral"` | Frame colours, mark and heading colour. See [Variants](#variants-and-sizes). Written to `data-notice-tone`. |
| `variant` | `"framed" \| "bare"` | `"framed"` | `bare` drops radius, border, padding and fill; everything else stays. Written to `data-notice-variant`. |
| `icon` | `IconName \| null` | `undefined` | `undefined`: the tone's status mark (neutral draws `Info`). A name: that [Icon](icon.md) at 14 px in the tone's accent colour. `null`: no mark. |
| `heading` | `ReactNode` | none | Medium-weight (`font-medium`, 500) lead-in on the same line as the message, in the tone's title colour, in a `<span>` with a 2 px right margin (`mr-0.5`), then a space. `null` and `undefined` draw nothing. |
| `children` | `ReactNode` | none | The message, inline after the heading, in `text-foreground`. |
| `meta` | `ReactNode` | none | Muted text after the message (`text-muted-foreground`, 2 px left margin), in a `span[data-notice-meta]`. |
| `actions` | `ReactNode` | none | Usually one or two `Button size="xs"`. Floats right after the text in `div[data-notice-actions]`; shares the last line when it fits, else takes its own right-aligned line. |
| `footer` | `ReactNode` | none | A full-width line under everything (`basis-full`, 4 px above). |
| `className` | `string` | none | Merged last. Width, margins, the padding of a `bare` notice and container-query layout tweaks only. |
| `role` | ARIA role | none | Not set by default. Pass `"alert"` or `"status"`; see [Keyboard and screen readers](#keyboard-and-screen-readers). |
| `aria-label` / `aria-labelledby` | `string` | none | Naming a `<section>` turns it into a region landmark. Only for a notice that should be one (`PluginAttentionBanner` does this). |

## Variants and sizes

### Layout

| Part | Fine pointer | Coarse pointer, 768 px and wider | Coarse pointer, under 768 px (phone) |
| --- | --- | --- | --- |
| Type | 12 px `text-xs`, line height 20 px (`leading-5`) | same | 14 px, line height 20 px |
| Row (`framed`) | 20 px line + 6 px top and bottom (`py-1.5`) = 32 px inside a 1 px border (34 px outer). DESIGN.md's "one 32 px row" is this content box, and its "bold heading" is `font-medium` (500) | same | same |
| Side padding (`framed`) | 10 px (`px-2.5`) | same | same |
| Radius (`framed`) | 12 px (`rounded-xl`) | same | same |
| Gap between mark and text | 8 px (`gap-x-2`); 4 px between rows (`gap-y-1`) | same | same |
| Status mark | 12 px `StatusDot` centred in a 14 × 20 px slot | same | same |
| Icon (when `icon` is a name) | 14 px (`size-3.5`), 3 px from the top | same | same |
| Actions | `Button size="xs"`: 20 px high, 6 px sides, 11 px `text-caption`; 4 px apart (`gap-1`), 6 px from the text (`ml-1.5`) | Every `button` or `a` inside `actions` is forced to 28 px high (`h-7`, which beats the button's own coarse `h-9`) with 10 px sides, and a `::before` extends its hit area 4 px up and down to 36 px. The actions group moves up 2 px (`-mt-0.5`) and takes 6 px less room below (`-mb-1.5`), and the text column gains 4 px at the bottom (`pb-1`), so the 28 px buttons stay centred on the line. An `icon-xs` button keeps its coarse 36 px width (`size-9`) and gets the 28 px height. | same as tablet |
| Footer | Full width under the mark and text | same | same |

Text breaks anywhere (`[overflow-wrap:anywhere]`), so a long path never widens the pane. To line a footer up under the message, indent it 22 px (`pl-5.5`): 14 px slot + 8 px gap.

### Tones

| Tone | Border | Fill | Default mark (`StatusDot`) | Heading colour | Icon colour when `icon` is set |
| --- | --- | --- | --- | --- | --- |
| `error` | `destructive` at 25% | `destructive` at 8% | `error`: ring with a cross, `text-destructive-text` | `text-destructive-text` | `text-destructive-text` |
| `warning` | `status-needs-you` at 40% | `bg-surface-attention` | `warning`: dot with a halo, `text-status-needs-you` | `text-status-needs-you-text` | `text-status-needs-you-text` |
| `success` | `success` at 25% | `success` at 8% | `result`: green check, `text-success-foreground` | `text-success-foreground` | `text-success-foreground` |
| `result` | same as `success` | same | same | same | same |
| `active` | `timeline-accent` at 28% | `timeline-accent` at 7% | `active`: open arc, `text-timeline-accent` (still; it does not spin) | `text-status-running-text` | `text-status-running-text` |
| `pending` | `border-border` | `bg-surface-raised-solid` | `pending`: dashed ring, `text-muted-foreground` | `text-foreground` | `text-muted-foreground` |
| `neutral` | `border-border` | `bg-surface-raised-solid` | none; draws the `Info` icon in `text-muted-foreground` | `text-foreground` | `text-muted-foreground` |

`success` draws the green check, not the grey `success` mark a status row uses, because a notice only speaks up for a result worth seeing ([Status tones](../foundations/status-tones.md)). Pick the tone for how much the person has to act: `error` failed or cannot continue, `warning` missing or about to go wrong, `success` a result worth keeping on screen, `active` running now, `pending` waiting to start, `neutral` plain information.

`bare` keeps type, mark, colours and layout, and removes the frame (radius, border, `px-2.5 py-1.5`, fill). Give it padding with `className` to match the surface it sits in (`px-3 py-1.5` in a diff card).

## States

| State | How it looks | What drives it |
| --- | --- | --- |
| Rest | As above. The notice itself is never hovered, pressed or focused. | — |
| Action hover, pressed, focus, disabled | The [Button](button.md) states of each action. | The buttons you pass. |
| Busy | Disable the actions and change the label (Installing). No spinner is built in. | Your state. |
| Error, warning, success… | The tone. | `tone` |
| Dismissed | Not built in. Unmount it, or keep it and swap its content. | Your state. |
| Arrival | Appears at once; no entrance animation. | `DESIGN.md`: errors and inline alerts appear at once. A notice that leaves may fold away (Removal and fold role), which the caller owns. |
| Forced colours | Fill drops, borders and text take system colours, the status mark draws in CanvasText. | `forced-colors:text-[CanvasText]` on `StatusDot`, theme rules. |

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | Moves through the actions. The notice itself is skipped. |
| Return or Space | Presses the focused action. |

- No role by default. Pass `role="alert"` when the notice appears because of something the person just did, so it is read out (the catalog, `DiffFileCard` for its error tone, Chat Importer). Pass `role="status"` for a notice that appears or changes on its own (`ServerConnectionBanner`, `NeedsYouPage`, Sentry callbacks).
- The status mark is `aria-hidden` and the `icon` is `aria-hidden="true"`. The heading must say what the mark means ("Failed", "Needs you"); colour and shape are not read.
- A plain `<section>` has no landmark role. Adding `aria-label` or `aria-labelledby` makes it a region landmark.
- Give every icon-only action an `aria-label`.

## Touch and phones

- Actions grow to 28 px with a 36 px hit area on any coarse pointer, so they stay centred on the 20 px text line (see Layout).
- On phones the type grows to 14 px and the line stays 20 px.
- Actions drop to their own right-aligned line when the text leaves no room, which happens more often in narrow panes.

## Rules

- One row: mark, heading, message, meta, actions. Never stack a badge, a repeated title and the message.
- Keep the heading to a few words, and put the detail in `children`. Use `meta` for a count or source (`+2 more`).
- Actions are `Button size="xs"`: `soft` for the main action, `ghost` for the second. Two at most.
- Use `bare` inside a card, diff or panel that already has an edge; never nest a framed notice in a framed surface.
- `className` may set width, margins and the padding of a `bare` notice. Container-query overrides of the parts through `[&_[data-notice-actions]]` and `[&_[data-notice-meta]]` are in use (`ThreadContinueControl` stacks them under 32 rem). It may not change the tone colours, radius, type size or action sizes.
- For a tone the notice does not have, do not tint it by hand; pick the closest tone or add one to `notice.tsx`.

## Tokens it uses

| Token | Utility | Light | Dark |
| --- | --- | --- | --- |
| `--destructive` | `border-destructive/25`, `bg-destructive/8` | `oklch(0.45 0.19 25.86)` | `oklch(0.56 0.19 22.17)` |
| `--destructive-text` | `text-destructive-text` | `oklch(0.45 0.19 25.86)` | `oklch(0.68 0.15 22)` |
| `--color-status-needs-you` | `border-status-needs-you/40`, mark | `--attention` 32% with `--attention-text` (oklch) | same mix |
| `--color-status-needs-you-text` | `text-status-needs-you-text` | `--attention-text` 72% with `--foreground` | same mix |
| `--surface-attention` | `bg-surface-attention` | `--attention` (`oklch(0.74 0.15 80)`) at 14% | `--attention` (`oklch(0.8 0.15 80)`) at 12% |
| `--success` | `border-success/25`, `bg-success/8` | `oklch(0.7 0.15 155)` | `oklch(0.74 0.15 155)` |
| `--success-foreground` | `text-success-foreground` | `--success` 75% with black | `--success` |
| `--timeline-accent` | `border-timeline-accent/28`, `bg-timeline-accent/7`, mark | `oklch(0.55 0.1 250)` | `oklch(0.72 0.09 250)` |
| `--color-status-running-text` | `text-status-running-text` | `--timeline-accent` 60% with `--foreground` | same mix |
| `--border` | `border-border` | ink 14% over canvas | ink 19.4% over canvas |
| `--surface-raised-solid` | `bg-surface-raised-solid` | ink 2.5% over canvas | ink 2.5% over canvas |
| `--muted-foreground` | `text-muted-foreground` | `oklch(0.518 0.01 268)` | `oklch(0.657 0.008 267)` |
| `--foreground` | `text-foreground` | `--ink` | `--ink` |
| `--radius-xl` | `rounded-xl` | 12 px | 12 px |

`bg-surface-attention`, `bg-surface-raised-solid` and `bg-timeline-accent/7` are in the theme's on-fill list, so muted and subtle text inside those notices use the on-fill tiers. See [Color](../foundations/color.md) and [Status tones](../foundations/status-tones.md).

## Hand-written versions to replace

Family: [Notices](../migration/notices.md). Three kinds, counted on 17 December 2026:

| Kind | How to recognise it | Sites |
| --- | --- | --- |
| The retired `alert` module | `import { Alert, … } from "@/components/ui/alert"` or `"@omnyo/shared-ui/alert"`; `<Alert variant="destructive \| warning \| success">` with `AlertTitle` and `AlertDescription` | 11 elements in 6 files: `plugins/memory/app.tsx` (2), `plugins/keep-awake/app.tsx`, `plugins/automations/workflow-panel.tsx` (3), `plugins/push-notifications/device-settings.tsx`, `plugins/inline-vis/app.tsx` (3), `standalone-plugins/state-machines/src/ui/primitives.tsx:148` (State Machines' own `Alert` wrapper around `SharedAlert`; move the wrapper and its 9 callers follow: `ErrorAlert` in the same file, `DraftEditor.tsx` ×4, `RunControls.tsx`, `InstanceScreen.tsx` ×3) |
| Tinted Tailwind banners | One `className` with a status border (`border-surface-destructive-border`, `border-destructive/N`, `border-warning/N`, `border-success/N`, `border-attention/N`) and a status fill (`bg-surface-destructive`, `bg-destructive/N`, `bg-warning/N`, `bg-attention/N`, `bg-surface-attention`) on a rounded box with text | 32 lines (31 elements; `provider-acp-next/app.tsx:125-126` is one element with two branches), such as `mcp-elicitation-form.tsx:117` in shared-ui (failed submission, already `role="alert"`), `SharePopover.tsx:506`, `ThreadCommentsPanel.tsx:244`, `GitHubAppSettingsSection.tsx:421`, `TeamSettingsPage.tsx:694`, `AddPluginDialog.tsx:175` and `:394`, `ModelPickerMatrix.tsx:726`, `plugin-ui.tsx:339`, `PendingInteractionShell.tsx:190`, `UserQuestionInteractionContent.tsx:58`, `MacosPermissionsCatcherBanner.tsx:143`, Team Chat (5), State Machines (4), `provider-acp-next`, `secrets`, `account-pool`, `account-usage`, `connect`, `tasks/views/work/detail.tsx`, `tidy`, `local-voice`, `workspace-github/components/sync-notice.tsx` |
| CSS-class banners in standalone plugins | A class named `*-notice`, `*-banner` or `*-error` with a tinted background or border | `.ctf-notice` (Chat Topics), `.sd-notice` and `.sd-banner` (Skill Discovery), `.sentry-notice` and `.sentry-error` (Sentry), `.wd-error` (Workdesk, a red line; closer to [Load error](load-error.md)) |

Map `Alert variant` to `tone`: `destructive` → `error`, `warning` → `warning`, `success` → `success`, `default` → `neutral`. `AlertTitle` becomes `heading`, `AlertDescription` becomes `children`, and the child `Icon` is dropped (the tone draws the mark) unless it carries meaning, in which case pass its name as `icon`. `Alert` sets `role="alert"` by default (State Machines overrides it with `status` for non-danger tones); keep `role="alert"` only where the notice follows an action. In State Machines' wrapper, `tone` `danger` → `error`, `warning` → `warning`, `info` → `neutral`, and its `title` becomes `heading`.

Many tinted banners are dismissible action errors: text plus a raw X button (Team Chat's `panelError` and `sidebarError`). They become `<Notice tone="error" role="alert" actions={<Button variant="ghost" size="icon-xs" aria-label="Dismiss error"><Icon name="X" aria-hidden /></Button>}>`. A tinted banner that says content could not load, with a retry, moves to [Load error](load-error.md) instead.

Imports: nine standalone plugin files import `@omnyo/shared-ui/notice` (Glance ×3, Sentry, Workspace GitHub, Tidy, Leftover processes, Chat Topics, Skill Discovery), which is right for a standalone plugin (see [Scope](../README.md#scope)). `plugins/connect/app.tsx` is a bundled plugin, and DESIGN.md gives bundled plugins `@/components/ui/<name>`; it imports every shared module from `@omnyo/shared-ui`, so switch them together when you touch it.

Leave alone: tinted chips, badges, pills and buttons that match the same colour classes (`CompactBeforeSendChip`, `PromptImageAnchorPill`, `AttachmentPreview` error chip, `plugin-api-docs/src/annotation.tsx`, the `Badge` in `MachineSettingsView.tsx:718`, Tasks' `DUE_CHIP_CLASS` in `views/list/row.tsx:49`, Canvas' `TONE_BADGE_CLASS` in `components/item-share.tsx:78`); the shortcut-conflict drop zone in `AppCommandShortcutOverlay.tsx:1018`; and the Storage Retention cleanup confirmation (`plugins/storage-retention/app.tsx:801`, a `role="region"` with Cancel and a destructive confirm button), which is a confirmation, not a notice.

## Example

```tsx
import { Button } from "@omnyo/shared-ui/button";
import { Notice } from "@omnyo/shared-ui/notice";

export function CodexMissingNotice({ onInstall }: { onInstall: () => void }) {
  return (
    <Notice
      tone="warning"
      heading="Codex CLI is not installed"
      actions={
        <Button variant="soft" size="xs" onClick={onInstall}>
          Install
        </Button>
      }
    >
      Install it on this machine to start chats with Codex.
    </Notice>
  );
}
```

## Open questions

- `bg-destructive/8` and `bg-success/8`, the `error`, `success` and `result` fills (`notice.tsx:7-10`), are not in the theme's on-fill list (`theme.css:1512-1518` lists other `bg-destructive/*` forms), while the other tone fills are, so muted `meta` in those tones stays on the plain tier. **Until decided:** nothing to add in your code; don't recolour `meta` through `className`.
- The retired `Alert` uses `bg-warning/10` and `bg-success/10`, `Notice` uses `bg-surface-attention` and `bg-success/8`, and there is no warning or success surface token yet. **Until decided:** map `Alert` onto `Notice` as the recipe above says and take `Notice`'s own fills; never write `bg-warning/10` or `bg-success/10` by hand.
