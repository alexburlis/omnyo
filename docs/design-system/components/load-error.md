# Load error

Say that content could not load, and offer to retry.

| | |
| --- | --- |
| Family | Loading, empty and error |
| Modules | `load-error` |
| App import | `import { LoadError } from "@omnyo/shared-ui/load-error";` |
| Plugin import | `import { LoadError } from "@/components/ui/load-error";` Standalone plugins in this repository import `@omnyo/shared-ui/load-error` like the app. A plugin built outside this repository installs [`load-error.json`](../../../packages/plugin-registry/r/load-error.json) (needs `@omnyo/button`, `@omnyo/icon`, `@omnyo/utils`). |
| Source | [`load-error.tsx`](../../../packages/shared-ui/src/components/ui/load-error.tsx); the message format it parses is written by [`plugin-request-error.ts`](../../../apps/app/src/lib/plugin-request-error.ts) |
| Catalog | Components → Load error (`components--load-error--overview`), example [`load-error.tsx`](../../../apps/app/.ladle/catalog/examples/load-error.tsx), page [`load-error.stories.tsx`](../../../apps/app/src/components/ui/load-error.stories.tsx) |
| Tests | No unit test of its own. Call-site tests read its `role="alert"` and Error ID: [`PluginPanelView.test.tsx`](../../../apps/app/src/views/PluginPanelView.test.tsx), [`PluginSlotMount.test.tsx`](../../../apps/app/src/components/plugin/PluginSlotMount.test.tsx), [`standalone-plugins/canvas/tests/loading-skeleton.test.tsx`](../../../standalone-plugins/canvas/tests/loading-skeleton.test.tsx). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts). |

## Use it for

- Content that should be here could not be fetched or drawn: chats, a panel, a diff, a plugin's styles.
- A failure the person can retry, such as a slow machine or a crashed panel.
- A failure with an error ID that someone may need to quote.

## Use something else when

| Situation | Use |
| --- | --- |
| A panel that is empty, with nothing wrong | [Empty state](empty-state.md) |
| A whole panel that cannot show anything and has nothing else on it | [Empty state](empty-state.md), `EmptyStateBlock tone="error"` (the catalog's "This server isn’t answering") |
| A problem next to content that is still showing | [Notice](notice.md) |
| The result of an action, such as a failed save | A toast: `appToast` from `@/components/ui/app-toast` in the app, `toast` from `sonner` in a plugin |
| A field's validation message | `aria-invalid` and `aria-describedby` on the field ([Text field](text-field.md)) |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `LoadError` | Component | A bordered box with a warning icon, a title, the reason, an optional operation and error ID, and an optional retry button. |

`LoadErrorProps` and `diagnosticParts` are not exported.

## Props

Renders a `<div role="alert">`. No other attributes pass through, and there is no `ref`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `title` | `string` | required | What could not load: "Couldn’t load chats". |
| `message` | `string` | required | Why. Parsed for an error ID; see below. Breaks anywhere. |
| `onRetry` | `() => void` | none | Draws the retry button (`type="button"`, so it never submits a form around it). Leave it out when trying again cannot help. |
| `retryLabel` | `string` | `"Retry"` | The button's text. Name what it retries ("Retry panel", "Try again"), or change it while retrying ("Retrying"). |
| `retryDisabled` | `boolean` | `undefined` | Disables the button, for example while a retry runs. |
| `className` | `string` | none | Width and margins (`w-full`, `m-3`, `max-w-md`). Merged last. |

### How `message` is read

| `message` is | It shows |
| --- | --- |
| `reason · Error ID <32 hex digits>` | The reason, then "Error ID" and the ID in small text. The ID is `select-all`, so one click selects it. |
| `operation — reason · Error ID <32 hex digits>` | The same, with the operation in small text above the ID. The split is at the first ` — ` (space, em dash, space). |
| Anything else | The whole text as the reason, with no ID. An ` — ` without an ID stays in the reason. |

The ID must be exactly 32 hexadecimal digits at the very end, after ` · Error ID ` (space, middle dot, space), case-insensitive. `createPluginRequestError` in the app writes messages as `<pluginId> · <operation> — <reason>[ (HTTP <status>)] · Error ID <id>`, where the ID is a UUID without dashes, so the operation line reads `<pluginId> · <operation>` and the reason ends with the HTTP status when there was one.

## Variants and sizes

Each part appears only when you give it something.

| Part | Fine pointer | Coarse pointer, 768 px and wider | Coarse pointer, under 768 px (phone) |
| --- | --- | --- | --- |
| Box | Padding 12 px (`p-3`), radius 8 px (`rounded-lg`), 1 px `border-border-hairline`, `bg-surface-raised`, two columns 10 px apart (`gap-x-2.5`), left aligned | same | same |
| Icon | `AlertCircle`, 16 px, 2 px from the top, `text-warning-text` | same | same |
| Title | 13 px `text-sm`, line 20 px, medium weight, `text-foreground` | same | 15 px, line 20 px |
| Reason | 12 px `text-xs`, line 1.625 (19.5 px), `text-muted-foreground`, breaks anywhere | same | 14 px, line about 22.8 px |
| Operation and ID | 11 px `text-caption`, line 1.5, `text-subtle-foreground`, 8 px below the reason (4 px row gap + `pt-1`), 2 px apart; ID in `font-mono` | same | same |
| Retry button | `Button size="sm" variant="outline"`, 16 px `RotateCcw` icon: 24 px high, 10 px sides, 13 px text, 10 px below the text above it (4 px row gap + `pt-1.5`) | 32 px high, 12 px sides, medium weight | 32 px high, 15 px text |
| Gap between rows | 4 px (`space-y-1`) | same | same |

The box sets `pointer-events-auto`, so it stays clickable inside a `pointer-events-none` overlay.

## States

| State | Look | What drives it |
| --- | --- | --- |
| Message only | No button | `onRetry` left out |
| With retry | Outline button with `RotateCcw` and the label | `onRetry` |
| Retry hover, pressed, focus | [Button](button.md) `outline` states: hover fill `bg-state-hover`, focus ring | Button |
| Retrying | Button disabled at 50% opacity, label changed by you | `retryDisabled`, `retryLabel` |
| With error ID | Small diagnostic block under the reason | `message` format |
| Arrival | Appears at once, no animation | `DESIGN.md`: errors appear at once |
| Forced colours | The hairline border becomes CanvasText; the fill drops | Theme rules |

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | Moves to the retry button, when there is one. |
| Return or Space | Retries. |

- The box is `role="alert"`, so a screen reader reads the title and reason as soon as it appears. Show it only when the failure is new; do not keep re-mounting it.
- The icon is `aria-hidden`. The title must say what failed.
- The retry button's name is `retryLabel`; name what it retries when several errors can be on screen.

## Touch and phones

The retry button grows to 32 px on any coarse pointer. Type grows on phones as in the table. The ID stays one tap to select.

## Rules

- Say what could not load in the title and why in the message. Pass the server's message through unchanged so the error ID survives.
- Pass `onRetry` only when trying again can work.
- `className` sets width and margins only. It may not change the icon, colours or button.
- Use it inside a page that still has other content. When the whole panel is the failure, use `EmptyStateBlock tone="error"`.
- Do not wrap a `LoadError` in another `role="alert"`.

## Tokens it uses

| Token | Utility | Light | Dark |
| --- | --- | --- | --- |
| `--border-hairline` | `border-border-hairline` | ink 12%, transparent | ink 20%, transparent |
| `--surface-raised` | `bg-surface-raised` | ink 2.5%, transparent | ink 2.5%, transparent |
| `--warning-text` | `text-warning-text` | `oklch(0.52 0.14 50)` | `oklch(0.75 0.16 50)` |
| `--foreground` | `text-foreground` | `--ink` | `--ink` |
| `--muted-foreground` | `text-muted-foreground` | `oklch(0.518 0.01 268)` | `oklch(0.657 0.008 267)` |
| `--subtle-foreground` | `text-subtle-foreground` | `oklch(0.56 0.01 268)` | `oklch(0.605 0.008 267)` |
| `--radius-lg` | `rounded-lg` | 8 px | 8 px |
| `--text-caption` | `text-caption` | 11 px, line 14 px (overridden here by `leading-normal`) | same |

`bg-surface-raised` is in the on-fill list, so muted and subtle text inside use the on-fill tiers.

## Hand-written versions to replace

Family: [Notices](../migration/notices.md), which covers `notice` and `load-error`. Recognise them by JSX text that starts with "Couldn’t", "Could not", "Failed to" or "Unable to" followed by load, read, open, show, display, reach or fetch (regex `(>|^\s*)(Couldn[’']t|Could not|Failed to|Unable to) (load|read|open|show|display|reach|fetch)\b`), usually in a `role="alert"` element with `text-destructive-text` and sometimes a `Button` "Try again". Counted on 17 December 2026: 38 lines in 33 files.

| Area | Sites |
| --- | --- |
| App (16) | `ThreadDetailView.tsx:837`, `RootComposeView.tsx:1196`, `ProjectDetailSettingsView.tsx:327` and `:502`, `ThreadTimelineSurface.tsx:318`, `ThreadTimelinePanelContent.tsx:172`, `ProjectsSettingsSection.tsx:339`, `NativeThreadAttention.tsx:331`, `MachineEnvironmentSettings.tsx:405`, `ModelPickerSettings.tsx:710`, `PluginThreadList.tsx:101`, `PluginSettings.tsx:669` and `:807`, `ProjectRepositories.tsx:83`, `DiffReview.tsx:994`, `GitDiffCardBody.tsx:865` |
| Plugins (14) | `omnyo-account/app.tsx:740`, `account-pool/NativeClaudeProfiles.tsx:400`, `account-usage/components/speed-allowance.tsx:178`, `connect/app.tsx:1719` and `:1758`, `connect/paired-devices.tsx:52`, `automations/src/bot-access-review.tsx:146`, `automations/src/discovery/panel.tsx:74`, `keep-awake/app.tsx:196` and `inline-vis/app.tsx:822` (both on the retired `Alert`), `docs/app.tsx:2462`, `pdf-preview/app.tsx:80` (the whole panel: goes to `EmptyStateBlock tone="error"`, see [Empty state](empty-state.md)), `storage-retention/src/worktrees/git-retention-panel.tsx:286`, `tasks/views/embed/index.tsx:227` |
| Standalone plugins (8) | `sentry/src/ui/view.tsx:992`, `workspace-github/components/inspector.tsx:548`, `workspace-github/app.tsx:821` and `:1085`, `chat-topics/components/tag-settings.tsx:296`, `chat-topics/app.tsx:1253` and `:1258`, `state-machines/src/ui/log/InstanceLog.tsx:331` |

Imports: Canvas's 11 files import `@omnyo/shared-ui/load-error`, which is right for a standalone plugin (see [Scope](../README.md#scope)). Team Chat is a bundled plugin and imports every other module as `@/components/ui/<module>`, so its 6 `@omnyo/shared-ui/load-error` imports (`plugins/team-chat/app.tsx` and 5 files under `app/`) become `@/components/ui/load-error` when you touch them.

CSS-class versions: `.wd-error` (Workdesk, `role="alert"` lines with an underlined retry), `.sentry-error` (Sentry), `.pa-inline-error` (Project Actions), `.ct-notice` with `role="alert"` (Chat Topics).

Recipe: the first sentence becomes `title`, the error text becomes `message` (keep the raw server message so an error ID is parsed), the retry button becomes `onRetry` and `retryLabel`, and the wrapper's `role="alert"` and destructive text colour go away.

Leave alone: an error that is the whole panel (PDF preview, a dead dev server), which is `EmptyStateBlock tone="error"`; failure strings passed to `toast` or `appToast`; `Error(...)` and `throw` messages.

## Example

```tsx
import { LoadError } from "@omnyo/shared-ui/load-error";

export function ChatsLoadError({
  message,
  isRetrying,
  onRetry,
}: {
  message: string;
  isRetrying: boolean;
  onRetry: () => void;
}) {
  return (
    <LoadError
      className="w-full max-w-md"
      title="Couldn’t load chats"
      message={message}
      retryLabel={isRetrying ? "Retrying" : "Try again"}
      retryDisabled={isRetrying}
      onRetry={onRetry}
    />
  );
}
```

## Open questions

- The icon is `AlertCircle` in `--warning-text`, amber (`load-error.tsx:50`), while [Notice](notice.md)'s `error` tone and `EmptyStateBlock tone="error"` use `--destructive-text`, red, and DESIGN.md gives Failed a red ring with a cross. **Until decided:** use `LoadError` as it is and don't recolour its icon; keep the catalog's split between it and `EmptyStateBlock tone="error"`.
- App load errors show the raw error in `ErrorDetail` (`apps/app/src/components/ui/error-detail.tsx`, a copyable, scrolling `<pre>`), and `LoadError` has no slot for it. **Until decided:** leave `ThreadDetailView`, `RootComposeView` and `ThreadTimelineSurface` as they are; move only sites that show no raw detail.
