# Notices

Tinted boxes, plugin CSS banners, local notice components and "Couldn't load" lines move onto the shared notice and load error. Target: [Notice](../components/notice.md) and [Load error](../components/load-error.md).

`Notice` is one row: a status mark for the tone, a medium-weight `heading`, the message, muted `meta` and up to two `xs` actions. It takes the tone colours from [Status tones](../foundations/status-tones.md), grows its actions to a 36 px hit area on touch and draws in system colours under forced colours. `LoadError` says what could not load, shows the reason and any error ID, and offers a retry. Hand-built copies pick their own fills (`bg-destructive/10`, `bg-warning/5`, `bg-attention/10`), radii (6 to 16 px), padding and dismiss buttons.

Ownership with other families:

| Site | Owner |
| --- | --- |
| The retired `alert` module (`<Alert>`, State Machines' `Alert` wrapper and `ErrorAlert`). The [Notice](../components/notice.md#hand-written-versions-to-replace) page counts them here. | [Superseded modules](superseded-modules.md), the more specific family. Its rules count the `<Alert>` elements; the load-error rule below skips lines inside `AlertTitle` and `AlertDescription`. |
| Tinted boxes that warn or confirm, handed over by [Cards](cards.md#leave-alone) (`GitHubAppSettingsSection.tsx:430`, `TeamSettingsPage.tsx:761`) | Here. |
| An icon and a sentence that tell the person something, handed over by [Status marks](status-marks.md) (`PluginUpdatesCard.tsx:124`) | Here. |
| A whole panel that cannot show anything (`plugins/pdf-preview/app.tsx`, `tidy` `Notice:270`, Canvas `.cnv-notice`) | [Empty and loading states](empty-loading-states.md) (`EmptyStateBlock tone="error"`). |
| Inline confirm strips that reuse a notice look (`plugins/team-chat/app/ChannelTimeline.tsx:587`, `skill-inspector.tsx:442`, `plugins/storage-retention/app.tsx:801`) | [Dialogs](dialogs.md), open question there. Skipped by the rules here. |
| Raw palette colours on a tinted box (`bg-red-50`, `border-amber-300`) | [Color, Raw value → token](../foundations/color.md#raw-value--token). The rule below matches theme tokens only. |
| `.pa-inline-error` inside the Project Actions overflow menu | Here. The menu itself is [Menus and popovers](menus-and-popovers.md). |
| State Machines `AuthorityBanner` (`StateInspector.tsx:123`, `.stm-authority`) | Here, listed by hand. [Status fills](status-fills.md) also counts its `color-mix` lines in `styles/inspector.css` (`:548`, `:556`, `:557`); moving the banner onto `Notice` deletes them. |
| `MacosPermissionsCatcherBanner.tsx:144` (`pl-20` for the traffic lights) | [Window chrome insets](window-chrome-insets.md). Line 143 of the same banner is counted here. |

## Spot it

| Variant | What it looks like | Example |
| --- | --- | --- |
| Tinted box | One `className` with a status border and a status fill on a rounded box of text | [`plugins/team-chat/app/ChatSidebar.tsx:821`](../../../plugins/team-chat/app/ChatSidebar.tsx), [`AddPluginDialog.tsx:175`](../../../apps/app/src/components/plugin/management/AddPluginDialog.tsx), [`standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx:442`](../../../standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx) |
| Tinted strip | The same tones on a full-width bar with `border-b` and no radius | [`MacosPermissionsCatcherBanner.tsx:143`](../../../apps/app/src/components/permissions/MacosPermissionsCatcherBanner.tsx), [`plugins/connect/app.tsx:1490`](../../../plugins/connect/app.tsx) |
| CSS-class banner | A plugin class named `*-notice` or `*-error` | [`standalone-plugins/chat-topics/components/feed.tsx:3106`](../../../standalone-plugins/chat-topics/components/feed.tsx) (`.ctf-notice`), [`standalone-plugins/skill-discovery/pack-explorer.tsx:862`](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) (`.sd-notice`), [`standalone-plugins/workdesk/views.tsx:874`](../../../standalone-plugins/workdesk/views.tsx) (`.wd-error`) |
| "Couldn't load" line | JSX text "Couldn't", "Could not", "Failed to" or "Unable to" + load, read, open, show, display, reach or fetch, often in `role="alert"` with a retry | [`ProjectsSettingsSection.tsx:339`](../../../apps/app/src/components/settings/ProjectsSettingsSection.tsx), [`plugins/connect/paired-devices.tsx:52`](../../../plugins/connect/paired-devices.tsx) |
| Local notice component | A plugin or app function named `*Notice`, `*Banner` or `*Alert` that draws its own row | [`plugins/tasks/views/work/page.tsx:159`](../../../plugins/tasks/views/work/page.tsx), [`plugin-detail-banner.tsx:15`](../../../apps/app/src/components/tools/plugin-detail-banner.tsx) |
| Plain neutral box | `rounded-2xl border border-border bg-surface-recessed` with a sentence | [`GitHubAppSettingsSection.tsx:430`](../../../apps/app/src/components/settings/GitHubAppSettingsSection.tsx), [`TeamSettingsPage.tsx:761`](../../../apps/app/src/components/settings/TeamSettingsPage.tsx) |
| Neutral icon box | `rounded-lg bg-state-hover` or `rounded-md bg-surface-recessed`, with an `AlertCircle` or `Info` icon and a sentence, no status colour. No rule finds these; they are listed by hand. | [`plugins/provider-pi/app.tsx:45`](../../../plugins/provider-pi/app.tsx), [`standalone-plugins/glance/components/dev-servers.tsx:987`](../../../standalone-plugins/glance/components/dev-servers.tsx), [`standalone-plugins/leftover-processes/components/panel.tsx:574`](../../../standalone-plugins/leftover-processes/components/panel.tsx) |
| Verdict box | A box tinted 9 % in the tone's colour with a 3 px bar on its left edge (`box-shadow: inset 3px 0 0`), an icon, a title and a detail line | Workspace GitHub `.wgh-verdict` ([`workbench.css:109`](../../../standalone-plugins/workspace-github/workbench.css)), used by `Verdict` ([`components/inspector.tsx:200`](../../../standalone-plugins/workspace-github/components/inspector.tsx)) and the load error at `:546` |

```tsx
// Tinted box with a dismiss button — plugins/team-chat/app/ChatSidebar.tsx:819
<div
  role="alert"
  className="flex items-center justify-between gap-2 rounded-lg border border-surface-destructive-border bg-surface-destructive px-2.5 py-1.5 text-xs text-destructive-text"
>
  <span className="min-w-0 flex-1 truncate">{sidebarError}</span>
  <button type="button" aria-label="Dismiss error" onClick={() => setSidebarError(null)} className="shrink-0 rounded-md p-0.5 hover:bg-state-hover">
    <Icon name="X" className="size-3" />
  </button>
</div>
```

```tsx
// CSS-class banner — standalone-plugins/chat-topics/components/feed.tsx:3111
<p role="alert" className="ctf-notice">
  <Icon name="AlertCircle" aria-hidden className="ctf-notice-icon" />
  Couldn’t refresh the Inbox. It shows the last update.
</p>
```

```tsx
// Local notice component — plugins/tasks/views/work/page.tsx:159
function Notice({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="flex min-h-8 shrink-0 items-center gap-2 border-b border-border-hairline px-4 py-1 text-xs text-muted-foreground" data-work-notice="">
      <Icon name="AlertTriangle" aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </div>
  );
}
```

The plugin CSS behind the class banners:

| Class | File | What it draws |
| --- | --- | --- |
| `.sd-notice` | [`standalone-plugins/skill-discovery/app.css:642`](../../../standalone-plugins/skill-discovery/app.css) | 12 px radius box on `--sd-side`; red border and fill with `[role="alert"]` (`:675`) |
| `.ctf-notice` | [`standalone-plugins/chat-topics/app.css:1152`](../../../standalone-plugins/chat-topics/app.css) | Red flex row: `color-mix` 10 % destructive fill, 10 px radius, 12 px `--destructive-text`, 14 px icon |
| `.ct-notice` | [`standalone-plugins/chat-topics/app.css:1040`](../../../standalone-plugins/chat-topics/app.css) | 8 px padding, 12 px muted text, no box |
| `.sentry-notice`, `.sentry-error` | [`standalone-plugins/sentry/src/ui/style.css`](../../../standalone-plugins/sentry/src/ui/style.css) | Sentry's own notice and red line |
| `.wd-error` | [`standalone-plugins/workdesk/app.css:777`](../../../standalone-plugins/workdesk/app.css) | Red 12 px line, underlined buttons |
| `.wt-error` | [`plugins/storage-retention/src/worktrees/style.css:389`](../../../plugins/storage-retention/src/worktrees/style.css) | Red line with 10 px block padding |
| `.pa-inline-error` | [`standalone-plugins/project-actions/app.css:272`](../../../standalone-plugins/project-actions/app.css) | Error line with a Retry button inside the overflow menu |
| `.cnv-project-chat-error` | [`standalone-plugins/canvas/project.css:1107`](../../../standalone-plugins/canvas/project.css) | Red line under the project chat |
| `.sentry-setup-note` | [`standalone-plugins/sentry/src/ui/style.css:675`](../../../standalone-plugins/sentry/src/ui/style.css) | Plain neutral box around one sentence (`project-setup.tsx:551`, "Watching starts after saving…"): 1 px `--sentry-line` border, 7 px radius, `--sentry-soft` fill, muted text. `Notice` (neutral) |
| `.ct-tags-error` | [`standalone-plugins/chat-topics/app.css:2243`](../../../standalone-plugins/chat-topics/app.css) | Red text. Its load failure (`tag-settings.tsx:296`) is counted by the load-error rule; the save error at `:338` is a plain red line (see Leave alone). |

## Recipe

This family has more than 100 sites. Split it as the [playbook](README.md) says: one pull request per area (app, bundled plugins, each standalone plugin), each under about 40 sites.

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { Notice } from "@omnyo/shared-ui/notice";` and `import { LoadError } from "@omnyo/shared-ui/load-error";` |
| `plugins/*` | `@/components/ui/notice`, `@/components/ui/load-error` |
| `standalone-plugins/*` in this repository | The same `@omnyo/shared-ui/…` paths as the app |
| A plugin built outside this repository | Install [`notice.json`](../../../packages/plugin-registry/r/notice.json) (pulls in `icon`, `status-dot`, `utils`) or [`load-error.json`](../../../packages/plugin-registry/r/load-error.json) (pulls in `button`, `icon`, `utils`), then import from `@/components/ui/…` |

### Which target

| The box says | Use |
| --- | --- |
| Content could not load, and trying again may help | `LoadError` |
| Something failed, is missing, is about to go wrong, or finished with a result worth keeping | `Notice` with a `tone` |
| The whole panel has nothing to show | [Empty state](../components/empty-state.md), not this family |
| A short result of what the person just did | A toast, not this family |

### Tinted box → `Notice`

```tsx
// After — plugins/team-chat/app/ChatSidebar.tsx
import { Notice } from "@/components/ui/notice";

{sidebarError ? (
  <Notice
    tone="error"
    role="alert"
    actions={
      <Button variant="ghost" size="icon-xs" aria-label="Dismiss error" onClick={() => setSidebarError(null)}>
        <Icon name="X" aria-hidden />
      </Button>
    }
  >
    {sidebarError}
  </Notice>
) : null}
```

| Classes on the box | `tone` |
| --- | --- |
| `border-surface-destructive-border bg-surface-destructive`, `border-destructive/N bg-destructive/N` | `error` |
| `border-warning/N bg-warning/N`, `border-attention/N bg-attention/N`, `bg-surface-attention` | `warning` |
| `border-success/N bg-success/N` | `success` |
| `border-border bg-surface-recessed` or `bg-surface-raised` | `neutral` |
| `bg-state-hover` or `bg-surface-recessed` with no status colour (Neutral icon box) | `neutral`. Keep a leading `AlertCircle` as `icon="AlertCircle"`; drop a leading `Info`, which is the neutral notice's own mark (`notice.tsx:74`). |

| Hand-built piece | `Notice` prop |
| --- | --- |
| The bold or first phrase | `heading` |
| The sentence | `children` |
| A count, source or time in muted text | `meta` |
| Retry, Install, Open, a raw X button | `actions`: `Button size="xs"`, `soft` for the main one, `ghost` for the second; an X is `variant="ghost" size="icon-xs"` with `aria-label` |
| Raw error text under the line (`ErrorDetail`) | `footer` |
| A leading `Icon` that only shows the tone | Delete it; the tone draws the mark. Keep a meaningful glyph with `icon="Name"`. |
| `role="alert"` | Keep it when the box appears because of something the person just did; use `role="status"` when it appears by itself. |
| `rounded-*`, `px-*`, `py-*`, `text-xs`, the fill and border, `text-destructive-text` | Delete. `className` keeps width and margins only (`mx-4 mt-3`). |

### Tinted strip → `Notice variant="bare"` in the strip

`Notice` has no strip variant, and none is needed. Keep the bar's wrapper and its `border-b` as layout, and put a bare notice inside it: `DESIGN.md` gives `variant="bare"` to a notice inside a surface that already has its own edge. All 8 full-width bars move this way: the Tasks Work notice, `PluginBannerBar`, `ViewOnlyBanner`, `BrowserControlBanner`, `UsageCountNotice`, Monaco `NoticeRow`, `MacosPermissionsCatcherBanner` and Connect's card strip (`app.tsx:1490`).

```tsx
// Before — plugins/tasks/views/work/page.tsx:159
<div role="status" className="flex min-h-8 shrink-0 items-center gap-2 border-b border-border-hairline px-4 py-1 text-xs text-muted-foreground">
  <Icon name="AlertTriangle" aria-hidden="true" className="size-3.5 shrink-0" />
  <span className="min-w-0 flex-1 truncate">{children}</span>
</div>

// After
<div className="flex min-h-8 shrink-0 items-center border-b border-border-hairline" data-work-notice="">
  <Notice tone="warning" variant="bare" role="status" className="flex-1 px-4 py-1">
    {children}
  </Notice>
</div>
```

`PluginBannerBar` (`plugin-detail-banner.tsx:15`) is the app's own strip with `tone`, `icon`, `title`, `detail`, `errorText` and `action`. Rebuild its body on `Notice variant="bare"`: `tone` `destructive` → `error`, `warning` → `warning`, `muted` → `neutral`; `icon` → `icon` only where the glyph says more than the tone; `title` → `heading`, `detail` → `children`, `action` → `actions`, `errorText` → `footer` with `ErrorDetail` (app-only, `@/components/ui/error-detail`). Its four call sites (`PluginDetail.tsx:231`, `:243`, `:320`, `PluginCapabilities.tsx:609`) do not change.

### CSS-class banner → `Notice` or `LoadError`

1. Replace the element with `Notice` (or `LoadError` when it says something did not load).
2. A leading `Icon` with a `*-icon` class goes; the tone draws the mark.
3. Buttons inside become `Button size="xs"` in `actions`.
4. When no element uses the class any more, delete it and its descendants from the plugin CSS (the table in Spot it).

`.wd-error`, `.wt-error`, `.ct-notice` and `.cnv-project-chat-error` are red or muted lines with no box. Inside a panel that already has an edge, use `variant="bare"`.

Workspace GitHub's `Verdict` (`inspector.tsx:200`) is a `section` with `aria-label="Merge status"` and `data-tone`. `.wgh-verdict` (`workbench.css:109` to `:131`) tints it 9 % in the tone's colour with a 3 px inset bar. Its tones map to `Notice` as ready → `success`, blocked → `error`, attention → `warning`, none → `neutral`; `merged` has no `Notice` tone (see [Open questions](#open-questions)). `title` → `heading`, `detail` → `children`, `code` → `meta`, and the `ChecksList` it wraps → `footer`. Keep `aria-label="Merge status"` (it passes through to the `section`). Delete the `.wgh-verdict` rules once the load error at `:546` has moved too.

### "Couldn't load" line → `LoadError`

```tsx
// Before — plugins/connect/paired-devices.tsx:51
) : failed || devices === null ? (
  <p role="alert" className="text-xs text-destructive-text">
    Could not load paired devices. Try Refresh.
  </p>
) : …

// After
) : failed || devices === null ? (
  <LoadError
    title="Couldn’t load paired devices"
    message={resource.error instanceof Error ? resource.error.message : "Try Refresh."}
    onRetry={refresh}
    retryDisabled={loading}
  />
) : …
```

| Hand-built piece | `LoadError` prop |
| --- | --- |
| The first sentence | `title`, no full stop |
| The error text (`{loadError}`, `{error}`) | `message`. Pass the raw message so an error ID at the end is shown and selectable. |
| "Try again", "Retry", "Reopen to retry" | `onRetry` and `retryLabel`. Leave `onRetry` out when retrying cannot help. |
| Busy retry | `retryDisabled` and `retryLabel="Retrying"` |
| `role="alert"`, `text-destructive-text`, the wrapper | Delete; `LoadError` sets its own `role="alert"`. |

A line that names a consequence instead of a failed load ("Couldn’t read your GitHub login, so @me filters match nothing", `workspace-github/app.tsx:1085`) is a `Notice tone="warning"`.

### Local notice component → rebuild on `Notice`

Keep the function and its props when it has many callers; replace its body with a `Notice`. Delete it when it has one or two callers. See the inventory's "Listed by hand" for each.

### When the target lacks something

| Need | Do this |
| --- | --- |
| Raw error text under a load error (`ErrorDetail`) | `LoadError` has no slot. Nine app sites show `ErrorDetail` beside the copy: `ThreadDetailView.tsx:837`, `RootComposeView.tsx:1196`, `ThreadTimelineSurface.tsx:318`, `ThreadTimelinePanelContent.tsx:172`, `GitDiffCardBody.tsx:865`, `NativeThreadAttention.tsx:331`, `ProjectsSettingsSection.tsx:339`, `ModelPickerSettings.tsx:710`, `MachineEnvironmentSettings.tsx:405`. Add a `detail` prop to `LoadError` and its catalog page first ([Load error](../components/load-error.md#open-questions)), or use `Notice tone="error"` with `ErrorDetail` in `footer`. |
| A focusable notice (`plugins/monaco-editor/app.tsx` `NoticeRow` with `focusRef` and `tabIndex`) | `Notice` takes no `ref`. Keep a wrapper `div` for the ref and focus, with a bare `Notice` inside. |
| A tone `Notice` does not have | Pick the closest tone or add one to `notice.tsx` first. Do not tint by hand. |

## Leave alone

| Site | Why |
| --- | --- |
| Tinted chips, pills and buttons: `CompactBeforeSendChip.tsx`, `PromptImageAnchorPill.tsx`, `AttachmentPreview.tsx`, Tasks `DUE_CHIP_CLASS` (`plugins/tasks/views/list/row.tsx:49`), `lifecycle-track.tsx`, Canvas `TONE_BADGE_CLASS` (`item-share.tsx:78`) | Same colour classes, not notices. Excluded; the rule also skips `inline-flex` and `hover:` lines. |
| The shortcut-conflict drop zone in [`AppCommandShortcutOverlay.tsx`](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) | A drop target. Excluded. |
| [`ThreadContinueControl.tsx`](../../../apps/app/src/components/thread/ThreadContinueControl.tsx) | A prompt-stack card that already holds a bare `Notice`. Excluded. |
| Inline confirm strips (`ChannelTimeline.tsx:587`, `skill-inspector.tsx:442`, `plugins/storage-retention/app.tsx:801`) | Confirmations, not notices ([Dialogs](dialogs.md)). Excluded or skipped. |
| `.sd-banner` ([`skill-inspector.tsx:29`](../../../standalone-plugins/skill-discovery/skill-inspector.tsx), `:347`) | Already a `Notice`; the class only sets its margin. |
| Issue rows `<li className="wt-error">` ([`git-retention-panel.tsx:100`](../../../plugins/storage-retention/src/worktrees/git-retention-panel.tsx)) | Items in the review list, not a banner. Skipped. |
| Already on `Notice` or `LoadError`: Glance `StatusBanner` (`status-banner.tsx`), browser-automation `Notice`, leftover-processes `ErrorNotice`, Workspace GitHub `github-app-banner.tsx`, Canvas `panel.tsx`, `ServerConnectionBanner`, `MachineServerAccessNotice`, `PluginAttentionBanner`, `DiffFileCardNotice`, `CardNotice`, `ProviderRequirementBanner`, workflows `RefreshWarning`, Tidy `ErrorLine` | Done. |
| Prompt-stack banners: `ThreadPendingInteractionBanner`, `ThreadMachineStatus`, `ThreadPromptContextBanner` | Part of the composer stack ([Prompt stack disclosure](../components/prompt-stack-disclosure.md)). |
| `ModelPickerMatrix` `MatrixGroupNotice` and `FavoritesNoticeRow` | Rows in the picker grid. `ModelPickerMatrix.tsx:726` (a warning box above the grid) does move. |
| `.cnv-notice`, `.wt-side-notice`, `.cnv-layout-warning`, inline-ui `.omnyo-inline-callout`, `TurnGitPill`, automations `ProposalBanner`, `PrivateStatusBanner`, composer-predictions `PredictionBanner`, workflows `WorkflowStatusBanner` | A full-panel message, a pill, a chat callout or a banner that is not a status notice. |
| Field validation messages under an input; failure strings passed to `toast`, `appToast`, `Error()` or `throw` | Not notices. |
| Plain red lines with no box: `<p role="alert" className="… text-destructive-text">{error}</p>` after a failed action (83 one-line elements, such as `MoveServerDialog.tsx:297` and `TeamSettingsPage.tsx:1061`), and `tag-settings.tsx:338` | Not counted; see Open questions. The local components that draw one (`ErrorBanner`, `CardAlert`) and the CSS-class lines (`.wd-error`, `.wt-error`, `.cnv-project-chat-error`) are counted. |
| Connect's remote-access flash (`plugins/connect/app.tsx:1770`): a green `Check` and "Remote access turned off" for 4 s after the person turns it off | A short result of what the person just did, not a notice. [Success check](../components/success-check.md) names it (`<SuccessCheck animate size="sm" />`, family [Status marks](status-marks.md)). |
| Canvas `.cnv-overlay-toast` (`project-entry-points.tsx:530`) | A toast. [Status fills](status-fills.md) hands its failed state here, but toasts are not this family. |
| State Machines `.stm-problem` rows (`DraftOverview.tsx:88`, `PublishDialog.tsx:180`) and Project Actions `.pa-status-error` text (`bar-view.tsx:70`) | A list of validation problems and the failure text inside a status line, not banners. |
| `ThreadListProblem` (`ThreadListPlaceholder.tsx:83`) | Sits between an empty state and a notice. Not counted; see Open questions. |

## Check your work

- Run the tests next to what you changed through the build queue. App: `node scripts/build-queue.mjs --label notices -- pnpm --filter @omnyo/app exec vitest run --config vitest.config.ts <file>`. Plugins: `node scripts/build-queue.mjs --label notices -- pnpm --filter <package> test`.

  | Area | Tests |
  | --- | --- |
  | Shared parts (read through call sites) | [`ThreadContinueControl.test.tsx`](../../../apps/app/src/components/thread/ThreadContinueControl.test.tsx) (`[data-notice-actions]`), [`ThreadSecondaryPanelTabContent.panelGate.test.tsx`](../../../apps/app/src/components/secondary-panel/ThreadSecondaryPanelTabContent.panelGate.test.tsx) (`data-notice-tone`), [`PluginPanelView.test.tsx`](../../../apps/app/src/views/PluginPanelView.test.tsx), [`PluginSlotMount.test.tsx`](../../../apps/app/src/components/plugin/PluginSlotMount.test.tsx) (`LoadError`) |
  | App sites | [`PluginUpdatesCard.test.tsx`](../../../apps/app/src/components/plugin/management/PluginUpdatesCard.test.tsx) and the test next to each file you touch |
  | Bundled plugins | `plugins/team-chat/test/app.test.tsx`, `plugins/connect/app.test.tsx`, `plugins/omnyo-account/app.test.tsx`, `plugins/tasks/views/work/page.test.tsx`, `plugins/monaco-editor` and `plugins/provider-usage` suites |
  | Standalone plugins | Canvas `tests/view-only.test.tsx`, `tests/loading-skeleton.test.tsx`; Glance `tests/ui.test.tsx`; State Machines `tests/ui`; Sentry `node scripts/build-queue.mjs --label notices -- pnpm --filter omnyo-plugin-sentry test:ui`; Leftover Processes [`tests/panel.test.tsx:855`](../../../standalone-plugins/leftover-processes/tests/panel.test.tsx) finds "Auto-stop is off." by its exact text, so keep the full stop in `heading`; Glance [`tests/dev-servers-ui.test.tsx`](../../../standalone-plugins/glance/tests/dev-servers-ui.test.tsx) reads the dev server error text and clicks its Retry. Skill Discovery, Chat Topics, Workdesk and Project Actions have no UI tests; check them by hand. |

- Tests that matched the old copy ("Could not load paired devices.") must match the new `title` ("Couldn’t load paired devices") and `getByRole("alert")`.
- Catalog: `pnpm --filter @omnyo/app storybook`, then Components → Notice (`components--notice--overview`) and Load error (`components--load-error--overview`).
- Light and dark: compare each tone against the [Status tones](../foundations/status-tones.md) table. The old fills were often stronger (`/10`) than the notice's (`/8`).
- Coarse pointer: actions draw at 28 px with a 36 px hit area and stay on the text line; on a phone the text grows to 14 px.
- Forced colours: the fill drops, the border and text take system colours, and the mark draws in `CanvasText`. A notice must still read from its heading alone.
- Screen readers: `role="alert"` only after an action; a notice that appears on load uses `role="status"`.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "tinted-box",
      "pattern": "[\"'`](?=[^\"'`]*(?<![\\w:-])border-(?:destructive|warning|attention|success|status-[a-z-]+|surface-(?:destructive|attention|warning|success)-border)(?:/(?:\\d+|\\[[\\d.]+\\]))?(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])bg-(?:destructive|warning|attention|success|status-[a-z-]+|surface-(?:destructive|attention|warning|success))(?:/(?:\\d+|\\[[\\d.]+\\]))?(?![\\w-]))",
      "unless": "inline-flex|\\bhover:",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "re:^packages/shared-ui/src/components/ui/(?!mcp-elicitation-form)[^/]+\\.tsx$",
        "packages/plugin-registry",
        "standalone-plugins/canvas/components/item-share.tsx",
        "plugins/tasks/views/list/row.tsx",
        "plugins/tasks/views/work/lifecycle-track.tsx",
        "apps/app/src/components/commands/AppCommandShortcutOverlay.tsx",
        "apps/app/src/components/promptbox/CompactBeforeSendChip.tsx",
        "apps/app/src/components/promptbox/editor/PromptImageAnchorPill.tsx",
        "apps/app/src/components/promptbox/AttachmentPreview.tsx",
        "apps/app/src/components/thread/ThreadContinueControl.tsx",
        "plugins/storage-retention/app.tsx",
        "plugins/team-chat/app/ChannelTimeline.tsx"
      ],
      "note": "One class string with a status border and a status fill. Becomes `Notice` with the matching `tone`, or `LoadError` when it says something did not load. Chips, pills and the inline confirm strips are excluded."
    },
    {
      "id": "css-class-notice",
      "pattern": "className=\"(?:sd-notice|ctf-notice|sentry-notice|sentry-error|ct-notice|wd-error|wt-error|pa-inline-error|cnv-project-chat-error|sentry-setup-note)\"",
      "unless": ">No [^<]*yet\\.<|<div className=\"sd-notice\">\\s*$|<li\\b",
      "fileTypes": ["tsx"],
      "note": "A plugin CSS class drawn as a notice, an error line or a plain neutral box (`.sentry-setup-note`). Becomes `Notice` or `LoadError`; delete the class when it has no users. The empty-list line, the Skill Discovery delete confirmation and the review issue rows are skipped."
    },
    {
      "id": "load-error-copy",
      "pattern": "(>|^\\s*)(Couldn(?:[’']|&apos;)t|Could not|Failed to|Unable to) (load|read|open|show|display|reach|fetch)\\b",
      "unless": "<Alert(?:Title|Description)\\b",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "standalone-plugins/sentry/src/ui/view.tsx",
        "standalone-plugins/chat-topics/app.tsx",
        "plugins/storage-retention/src/worktrees/git-retention-panel.tsx",
        "plugins/pdf-preview/app.tsx"
      ],
      "note": "Hand-written \"couldn't load\" copy. Becomes `LoadError`. Files whose load errors carry a CSS class are counted by `css-class-notice`; the PDF preview's whole-panel error is Empty and loading states; lines inside the retired `Alert` are Superseded modules."
    },
    {
      "id": "tinted-box-dismiss",
      "tag": "button",
      "pattern": "aria-label=\"Dismiss [^\"]*error\".*className=\"(?:shrink-0 )?rounded-md p-0\\.5 hover:bg-state-hover\"",
      "note": "The raw X inside a Team Chat tinted error box (`app.tsx` panel error, `ChatSidebar.tsx` sidebar error, `ThreadPane.tsx` thread error). It moves with its box, which `tinted-box` counts: `Button variant=\"ghost\" size=\"icon-xs\"` with the same `aria-label` in the `Notice`'s `actions`."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/tools/plugin-detail-banner.tsx", "symbol": "PluginBannerBar (15)", "note": "Full-width strip with tone, icon, title, detail, action and `ErrorDetail`. Rebuild the body on `Notice variant=\"bare\"`; callers stay." },
    { "file": "plugins/monaco-editor/app.tsx", "symbol": "NoticeRow (621)", "note": "Error, warning and neutral fill strips. Bare `Notice` inside a wrapper that keeps `focusRef` and `tabIndex` for the conflict row. Its underlined `NoticeAction` button (`:669`) moves with it, onto `actions` as `Button size=\"xs\"`.", "lines": [669] },
    { "file": "plugins/tasks/views/work/page.tsx", "symbol": "Notice (159)", "note": "`border-b` strip with `AlertTriangle`, `role=\"status\"`. `Notice tone=\"warning\" variant=\"bare\"` inside the strip." },
    { "file": "plugins/provider-usage/app.tsx", "symbol": "UsageNotice (278)", "note": "Icon, message and an `xs` Retry. `Notice` with `actions`, or `LoadError` where it reports a failed load." },
    { "file": "standalone-plugins/glance/components/card.tsx", "symbol": "CardAlert (383)", "note": "Red line with Retry inside the card. `Notice tone=\"error\" variant=\"bare\"` with Retry in `actions`." },
    { "file": "standalone-plugins/canvas/components/view-only.tsx", "symbol": "ViewOnlyBanner (4)", "note": "`border-b bg-muted` strip with an `Eye` icon. Bare `Notice icon=\"Eye\"` inside the strip." },
    { "file": "standalone-plugins/canvas/components/node-inspector.tsx", "symbol": "ErrorBanner (779)", "note": "Red line with `role=\"alert\"`. `Notice tone=\"error\" role=\"alert\"`." },
    { "file": "standalone-plugins/state-machines/src/ui/shell.tsx", "symbol": "ReconnectBanner (324)", "note": "`.stm-reconnect` with `role=\"status\"`. `Notice tone=\"warning\" role=\"status\"`; delete `.stm-reconnect`." },
    { "file": "apps/app/src/components/secondary-panel/BrowserTabContent.tsx", "symbol": "BrowserControlBanner (364)", "note": "`border-b bg-surface-recessed` strip with `xs` ghost actions. Bare `Notice` inside the strip, actions in `actions`." },
    { "file": "apps/app/src/components/settings/UsagePrivacyControls.tsx", "symbol": "UsageCountNotice (268)", "note": "`aside` with `border-b` and two soft `xs` actions. Bare `Notice` inside the `aside`." },
    { "file": "apps/app/src/components/settings/BrowserCookieSyncSettings.tsx", "symbol": "CookieSyncErrorBanner (38)", "note": "Headline plus `ErrorDetail`. `Notice tone=\"error\"` with `ErrorDetail` in `footer`." },
    { "file": "apps/app/src/components/plugin/management/PluginUpdatesCard.tsx", "symbol": "update failed (124)", "note": "`CircleX` and a sentence with `role=\"status\"`, handed over by Status marks. `Notice tone=\"error\" variant=\"bare\" role=\"status\"`." },
    { "file": "apps/app/src/components/settings/GitHubAppSettingsSection.tsx", "symbol": "installNotice (430)", "note": "Neutral recessed box with `role=\"status\"`, handed over by Cards. `Notice role=\"status\"`." },
    { "file": "apps/app/src/components/settings/TeamSettingsPage.tsx", "symbol": "Team Chat is ready (761)", "note": "Neutral recessed box with an \"Import from Slack\" link, handed over by Cards. `Notice` with the link as a `soft` `xs` action." },
    { "file": "standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx", "symbol": "AuthorityBanner (123)", "note": "`.stm-authority` tinted box: attention fill when the step needs authority, a green `--covered` variant with `SecurityCheck` when it is covered. `Notice tone=\"warning\"` and `Notice tone=\"success\"`; delete `.stm-authority` from `styles/inspector.css`." },
    { "file": "standalone-plugins/branch-tree/app.tsx", "symbol": "chat list status (709)", "note": "One `<p>` swaps \"Loading chats…\" and \"Could not load chats. Reload Omnyo to try again.\" (`:715`), so the copy rule misses it. `LoadError` for the error; the loading line stays." },
    { "file": "standalone-plugins/chat-groups/app.tsx", "symbol": "chat list status (867)", "note": "Same `<p>` with \"Could not load chats. Refresh Omnyo to try again.\" (`:873`). `LoadError` for the error." },
    { "file": "plugins/provider-pi/app.tsx", "symbol": "request could not be displayed (45)", "note": "`rounded-lg bg-state-hover` box with `AlertCircle`. `Notice icon=\"AlertCircle\"`." },
    { "file": "standalone-plugins/glance/components/dev-servers.tsx", "symbol": "dev server error (987)", "note": "`bg-surface-recessed` row with `AlertCircle`, `role=\"status\"` and a soft `xs` Retry. The message is not always a failed load (an expired status at `:626`, a failed restart at `:917`), so `Notice icon=\"AlertCircle\" role=\"status\"` with Retry in `actions`, not `LoadError`." },
    { "file": "standalone-plugins/leftover-processes/components/panel.tsx", "symbol": "Auto-stop is off (574)", "note": "`border border-border bg-state-hover` box with `Info`. `Notice` (neutral, its default `Info` mark) with \"Auto-stop is off.\" as `heading`." },
    { "file": "standalone-plugins/workspace-github/components/inspector.tsx", "symbol": "Verdict (200)", "note": "`.wgh-verdict` box (`workbench.css` 109 to 131): tone tint at 9 % with a 3 px inset bar, icon, title, detail and code. `Notice` with ready → `success`, blocked → `error`, attention → `warning`, none → `neutral`; `merged` waits (Open questions). Delete the `.wgh-verdict` rules once `:546` has moved too." },
    { "file": "standalone-plugins/workspace-github/components/repository-settings.tsx", "symbol": "repository catalog (241)", "note": "\"Could not load repositories.\" in a ternary with the loading text (`:242`). `LoadError` with `onRetry` for the error." },
    { "file": "plugins/automations/bots-sidebar.tsx", "symbol": "BotsSidebar load errors", "lines": [268, 295], "note": "Two `role=\"alert\"` red lines, the sidebar's load error (`{currentError}`) and one per failed source, each with a hand-styled Retry button that calls `load`. `LoadError title=\"Couldn’t load bots\"` with `message={currentError}` (or `source.message` for a source) and `onRetry={load}`; it draws the retry button." },
    { "file": "standalone-plugins/workdesk/views.tsx", "symbol": "list load error Retry", "lines": [1000], "note": "The raw Retry button inside the `.wd-error` line (`:999`, counted by `css-class-notice`). It goes with the line: `LoadError` with a `title` naming the list, `message={error}` and `onRetry={() => void refresh()}`." },
    { "file": "apps/app/src/components/plugin/management/plugin-ui.tsx", "symbol": "RollbackNote (355)", "lines": [363], "note": "Neutral box (`rounded-lg border border-border bg-muted/30`) with a `RotateCcw` icon and one sentence. `Notice icon=\"RotateCcw\"` (neutral); keep `data-testid=\"rollback-note\"` on a wrapper if a test reads it." },
    { "file": "apps/app/src/components/commands/ThreadSearchPaletteMode.tsx", "symbol": "thread search load error", "lines": [635], "note": "`role=\"alert\"` block with \"Couldn’t load threads\" (a ternary string set at `:488`, which the copy rule cannot see) and a soft Try again. `LoadError title=\"Couldn’t load threads\"` with the query error as `message`, `retryLabel=\"Try again\"` and the same refetch in `onRetry`." },
    { "file": "apps/app/src/components/promptbox/mentions/MentionMenu.tsx", "symbol": "MenuStatusRow error", "lines": [916], "note": "`MenuStatusRow role=\"alert\"` with \"Couldn’t load commands.\" or \"Couldn’t search mentions.\" in a ternary and an `ErrorDetail`. `LoadError` inside the row with the ternary's sentence as `title` and the error as `message`, or `Notice tone=\"error\" variant=\"bare\"` with `ErrorDetail` in `footer` until `LoadError` has a detail slot." },
    { "file": "apps/app/src/components/onboarding/OnboardingViews.tsx", "symbol": "cleanup settings unavailable", "lines": [1006, 1059], "note": "\"Couldn't check automatic Git cleanup settings.\" and \"Couldn't check automatic archive cleanup.\" in `role=\"alert\"` rows with an outline Try again or Retry. The copy rule has no \"check\". `LoadError` with that sentence as `title` (no full stop), a short `message` (\"Try again.\") and `onRetry={props.onRetry}`." },
    { "file": "plugins/team-chat/app.tsx", "symbol": "archived channel banner (857)", "lines": [857], "note": "`rounded-lg bg-surface-recessed` row with an `Archive` icon, \"You are viewing an archived channel (read-only).\" and an owner-only Unarchive button, in place of the composer. `Notice icon=\"Archive\"` (neutral) with Unarchive as a `soft` `xs` action." },
    { "file": "plugins/account-pool/app.tsx", "symbol": "Antigravity quota failed (1367)", "lines": [1367], "note": "\"Couldn’t load Antigravity. Check the machine connection and try again.\" as a bare string in a ternary inside a `role=\"status\"` div; the copy rule needs `>` or a line start before it. `LoadError title=\"Couldn’t load Antigravity\" message=\"Check the machine connection and try again.\"` with a retry." },
    { "file": "standalone-plugins/glance/components/card.tsx", "symbol": "failed card (1200)", "lines": [1200], "note": "`role=\"alert\"` raised-material pill with `CircleX`, `{card.error}` and a soft Retry. `LoadError` with a `title` naming the card, `message={card.error}` and `onRetry={refresh}`; Materials counts only its blur." },
    { "file": "standalone-plugins/glance/components/project-image.tsx", "symbol": "ProjectImagePreview failure (144)", "lines": [144], "note": "`role=\"alert\"` red block with `{current.error}` and an underlined \"Retry image\" button (Link buttons lists the button). `LoadError title=\"Couldn’t load the image\"` with `message={current.error}`, `onRetry={startLoad}` and `retryLabel=\"Retry image\"`." },
    { "file": "standalone-plugins/decisions/app.tsx", "symbol": "renderOverviewContent errors", "lines": [87, 95, 108], "note": "Red `role=\"alert\"` lines: the load failure (`{view.error}`, `:87`) and the partial-load error above the list (`{view.partialError}`, `:95`, `:108`). `LoadError title=\"Couldn’t load questions\"` with `message={view.error}` and a refetch for the first; `Notice tone=\"error\"` (or `LoadError`) for the partial errors." },
    { "file": "standalone-plugins/leftover-processes/components/panel.tsx", "symbol": "host scan failures", "lines": [292, 297], "note": "\"Could not scan this machine. {host.detail}\" and one red line per `host.failures` entry. The copy rule has no \"scan\". `LoadError title=\"Couldn’t scan this machine\"` with `message={host.detail}` for the scan, or the file's own `ErrorNotice`, which is already a `Notice`." },
    { "file": "standalone-plugins/chime/app.tsx", "symbol": "settings load failure (242)", "lines": [242], "note": "The settings load failure drawn as muted text: `<p className=\"chime-muted\">{state.message}</p>`. `LoadError title=\"Couldn’t load settings\"` with `message={state.message}` and a retry that reloads the settings." },
    { "file": "standalone-plugins/canvas/components/bound-module.tsx", "symbol": "module refresh failed (162)", "lines": [162], "note": "\"Refresh failed: {source.error}. Last successful data remains below.\" in red with `role=\"status\"` above the stale module data. The copy rule misses \"Refresh failed\". `Notice tone=\"warning\" variant=\"bare\"` (the data still shows), or `LoadError` with a retry." },
    { "file": "standalone-plugins/canvas/components/project-section.tsx", "symbol": "section source load error (321)", "lines": [321], "note": "`absolute z-[4] p-2 bg-card text-destructive-text` `role=\"alert\"` box placed at the section's coordinates. `LoadError` (a `title` naming the section's source, `message={loadError}`) inside a wrapper that keeps the position; Layers counts its `z-[4]`." },
    { "file": "standalone-plugins/canvas/components/media.tsx", "symbol": "image preview failure (138)", "lines": [138], "note": "`<div role=\"alert\">Image preview could not load.` with a `cnv-button` Retry. \"could not load\" after a noun escapes the copy rule. `LoadError title=\"Couldn’t load the image preview\"` with a short `message` and the same `onRetry`." },
    { "file": "standalone-plugins/canvas/components/node.tsx", "symbol": "BoardVideo failure (700)", "lines": [700], "note": "`<div role=\"alert\">Video could not load.` with a `cnv-button` Retry. `LoadError title=\"Couldn’t load the video\"` with a short `message` and `onRetry={() => setFailed(false)}`." },
    { "file": "standalone-plugins/canvas/app.css", "symbol": ".cnv-layout-warning (717)", "leave": true, "lines": [717], "note": "Leave: the \"Modules overlap\" warning pill on the canvas HUD (`world.tsx:1697`), a button that focuses the overlapping modules, not a status notice. Its button is not counted here." },
    { "file": "standalone-plugins/inline-ui/blocks.tsx", "symbol": "Callout (87)", "leave": true, "lines": [87], "note": "Leave: `<aside className=\"omnyo-inline-callout\" data-tone>` (CSS at `app.css:168` to `:207`) is a callout an agent writes into a chat reply with the Inline UI blocks, not an app status notice." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**116 matching lines in 75 files** (app 31 · shared-ui 1 · plugins 31 · standalone plugins 53), plus 39 listed by hand.

### `tinted-box` — 32 lines in 29 files

One class string with a status border and a status fill. Becomes `Notice` with the matching `tone`, or `LoadError` when it says something did not load. Chips, pills and the inline confirm strips are excluded.

| File | Lines |
| --- | --- |
| [apps/app/src/components/onboarding/OnboardingFlow.tsx](../../../apps/app/src/components/onboarding/OnboardingFlow.tsx) | 909 |
| [apps/app/src/components/permissions/MacosPermissionsCatcherBanner.tsx](../../../apps/app/src/components/permissions/MacosPermissionsCatcherBanner.tsx) | 154 |
| [apps/app/src/components/pickers/ModelPickerMatrix.tsx](../../../apps/app/src/components/pickers/ModelPickerMatrix.tsx) | 777 |
| [apps/app/src/components/plugin/management/AddPluginDialog.tsx](../../../apps/app/src/components/plugin/management/AddPluginDialog.tsx) | 175, 394 |
| [apps/app/src/components/plugin/management/plugin-ui.tsx](../../../apps/app/src/components/plugin/management/plugin-ui.tsx) | 339 |
| [apps/app/src/components/settings/GitHubAppSettingsSection.tsx](../../../apps/app/src/components/settings/GitHubAppSettingsSection.tsx) | 421 |
| [apps/app/src/components/settings/TeamSettingsPage.tsx](../../../apps/app/src/components/settings/TeamSettingsPage.tsx) | 694 |
| [apps/app/src/components/sharing/SharePopover.tsx](../../../apps/app/src/components/sharing/SharePopover.tsx) | 506 |
| [apps/app/src/components/sharing/ThreadCommentsPanel.tsx](../../../apps/app/src/components/sharing/ThreadCommentsPanel.tsx) | 244 |
| [apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx](../../../apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx) | 192 |
| [apps/app/src/components/thread/user-questions/UserQuestionInteractionContent.tsx](../../../apps/app/src/components/thread/user-questions/UserQuestionInteractionContent.tsx) | 58 |
| [packages/shared-ui/src/components/ui/mcp-elicitation-form.tsx](../../../packages/shared-ui/src/components/ui/mcp-elicitation-form.tsx) | 117 |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | 1922 |
| [plugins/account-usage/components/account-repair.tsx](../../../plugins/account-usage/components/account-repair.tsx) | 585 |
| [plugins/account-usage/components/usage-footer.tsx](../../../plugins/account-usage/components/usage-footer.tsx) | 1430 |
| [plugins/connect/app.tsx](../../../plugins/connect/app.tsx) | 1490 |
| [plugins/provider-acp-next/app.tsx](../../../plugins/provider-acp-next/app.tsx) | 125, 126 |
| [plugins/secrets/app.tsx](../../../plugins/secrets/app.tsx) | 191 |
| [plugins/tasks/views/work/detail.tsx](../../../plugins/tasks/views/work/detail.tsx) | 508 |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | 725, 1186 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 821 |
| [plugins/team-chat/app/ThreadPane.tsx](../../../plugins/team-chat/app/ThreadPane.tsx) | 315 |
| [standalone-plugins/local-voice/app.tsx](../../../standalone-plugins/local-voice/app.tsx) | 262 |
| [standalone-plugins/state-machines/src/ui/attention/DecisionActions.tsx](../../../standalone-plugins/state-machines/src/ui/attention/DecisionActions.tsx) | 285 |
| [standalone-plugins/state-machines/src/ui/attention/RunDecision.tsx](../../../standalone-plugins/state-machines/src/ui/attention/RunDecision.tsx) | 46 |
| [standalone-plugins/state-machines/src/ui/attention/TriageDeck.tsx](../../../standalone-plugins/state-machines/src/ui/attention/TriageDeck.tsx) | 507 |
| [standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx](../../../standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx) | 451 |
| [standalone-plugins/tidy/app.tsx](../../../standalone-plugins/tidy/app.tsx) | 237 |
| [standalone-plugins/workspace-github/components/sync-notice.tsx](../../../standalone-plugins/workspace-github/components/sync-notice.tsx) | 147 |

### `css-class-notice` — 46 lines in 17 files

A plugin CSS class drawn as a notice, an error line or a plain neutral box (`.sentry-setup-note`). Becomes `Notice` or `LoadError`; delete the class when it has no users. The empty-list line, the Skill Discovery delete confirmation and the review issue rows are skipped.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | 1175, 1269, 2001 |
| [plugins/storage-retention/src/worktrees/git-retention-panel.tsx](../../../plugins/storage-retention/src/worktrees/git-retention-panel.tsx) | 269, 285 |
| [standalone-plugins/canvas/components/project-chat.tsx](../../../standalone-plugins/canvas/components/project-chat.tsx) | 906 |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | 1488, 1493, 1498, 1503, 1508 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 3195, 3201 |
| [standalone-plugins/project-actions/bar-view.tsx](../../../standalone-plugins/project-actions/bar-view.tsx) | 480, 618 |
| [standalone-plugins/sentry/src/ui/investigations.tsx](../../../standalone-plugins/sentry/src/ui/investigations.tsx) | 142 |
| [standalone-plugins/sentry/src/ui/project-choices-error.tsx](../../../standalone-plugins/sentry/src/ui/project-choices-error.tsx) | 12 |
| [standalone-plugins/sentry/src/ui/project-setup.tsx](../../../standalone-plugins/sentry/src/ui/project-setup.tsx) | 564 |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | 386, 392, 395, 524, 687, 1021 |
| [standalone-plugins/skill-discovery/curated-browser.tsx](../../../standalone-plugins/skill-discovery/curated-browser.tsx) | 563 |
| [standalone-plugins/skill-discovery/curated-picker.tsx](../../../standalone-plugins/skill-discovery/curated-picker.tsx) | 274 |
| [standalone-plugins/skill-discovery/library-draft.tsx](../../../standalone-plugins/skill-discovery/library-draft.tsx) | 232 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 679, 2039, 2123, 2295, 2495 |
| [standalone-plugins/skill-discovery/pack-explorer.tsx](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | 863, 869, 875, 879, 885, 891, 990, 1123 |
| [standalone-plugins/skill-discovery/prompt-browser.tsx](../../../standalone-plugins/skill-discovery/prompt-browser.tsx) | 201, 319 |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | 874, 880, 999, 1131 |

### `load-error-copy` — 35 lines in 30 files

Hand-written "couldn't load" copy. Becomes `LoadError`. Files whose load errors carry a CSS class are counted by `css-class-notice`; the PDF preview's whole-panel error is Empty and loading states; lines inside the retired `Alert` are Superseded modules.

| File | Lines |
| --- | --- |
| [apps/app/src/components/git-diff/DiffReview.tsx](../../../apps/app/src/components/git-diff/DiffReview.tsx) | 994 |
| [apps/app/src/components/git-diff/GitDiffCardBody.tsx](../../../apps/app/src/components/git-diff/GitDiffCardBody.tsx) | 865, 1052 |
| [apps/app/src/components/machines/MachineAccessPermissions.tsx](../../../apps/app/src/components/machines/MachineAccessPermissions.tsx) | 405 |
| [apps/app/src/components/onboarding/RecommendedSkillsStep.tsx](../../../apps/app/src/components/onboarding/RecommendedSkillsStep.tsx) | 363 |
| [apps/app/src/components/plugin/PluginSettings.tsx](../../../apps/app/src/components/plugin/PluginSettings.tsx) | 669, 807 |
| [apps/app/src/components/project/ProjectRepositories.tsx](../../../apps/app/src/components/project/ProjectRepositories.tsx) | 83 |
| [apps/app/src/components/settings/MachineEnvironmentSettings.tsx](../../../apps/app/src/components/settings/MachineEnvironmentSettings.tsx) | 405 |
| [apps/app/src/components/settings/ModelPickerSettings.tsx](../../../apps/app/src/components/settings/ModelPickerSettings.tsx) | 711 |
| [apps/app/src/components/settings/ProjectsSettingsSection.tsx](../../../apps/app/src/components/settings/ProjectsSettingsSection.tsx) | 339 |
| [apps/app/src/components/sidebar/PluginThreadList.tsx](../../../apps/app/src/components/sidebar/PluginThreadList.tsx) | 103 |
| [apps/app/src/components/thread/timeline/ThreadTimelinePanelContent.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelinePanelContent.tsx) | 172 |
| [apps/app/src/components/thread/timeline/ThreadTimelineSurface.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineSurface.tsx) | 336 |
| [apps/app/src/components/thread/user-questions/NativeThreadAttention.tsx](../../../apps/app/src/components/thread/user-questions/NativeThreadAttention.tsx) | 332 |
| [apps/app/src/views/ProjectDetailSettingsView.tsx](../../../apps/app/src/views/ProjectDetailSettingsView.tsx) | 327, 502 |
| [apps/app/src/views/RootComposeView.tsx](../../../apps/app/src/views/RootComposeView.tsx) | 1195 |
| [apps/app/src/views/thread-detail/ThreadDetailView.tsx](../../../apps/app/src/views/thread-detail/ThreadDetailView.tsx) | 864 |
| [plugins/account-pool/NativeClaudeProfiles.tsx](../../../plugins/account-pool/NativeClaudeProfiles.tsx) | 400 |
| [plugins/account-usage/components/speed-allowance.tsx](../../../plugins/account-usage/components/speed-allowance.tsx) | 178 |
| [plugins/automations/src/bot-access-review.tsx](../../../plugins/automations/src/bot-access-review.tsx) | 146 |
| [plugins/automations/src/discovery/panel.tsx](../../../plugins/automations/src/discovery/panel.tsx) | 74 |
| [plugins/chat-importer/src/ui/ExternalChats.tsx](../../../plugins/chat-importer/src/ui/ExternalChats.tsx) | 172 |
| [plugins/connect/app.tsx](../../../plugins/connect/app.tsx) | 1719, 1758 |
| [plugins/connect/paired-devices.tsx](../../../plugins/connect/paired-devices.tsx) | 52 |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 2524 |
| [plugins/omnyo-account/app.tsx](../../../plugins/omnyo-account/app.tsx) | 740 |
| [plugins/tasks/views/embed/index.tsx](../../../plugins/tasks/views/embed/index.tsx) | 227 |
| [standalone-plugins/chat-topics/components/tag-settings.tsx](../../../standalone-plugins/chat-topics/components/tag-settings.tsx) | 296 |
| [standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx](../../../standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx) | 342 |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | 870, 1178 |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | 548 |

### `tinted-box-dismiss` — 3 elements in 3 files

The raw X inside a Team Chat tinted error box (`app.tsx` panel error, `ChatSidebar.tsx` sidebar error, `ThreadPane.tsx` thread error). It moves with its box, which `tinted-box` counts: `Button variant="ghost" size="icon-xs"` with the same `aria-label` in the `Notice`'s `actions`.

| File | Lines |
| --- | --- |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | 728 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 824 |
| [plugins/team-chat/app/ThreadPane.tsx](../../../plugins/team-chat/app/ThreadPane.tsx) | 318 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/tools/plugin-detail-banner.tsx](../../../apps/app/src/components/tools/plugin-detail-banner.tsx) | `PluginBannerBar (15)` | Full-width strip with tone, icon, title, detail, action and `ErrorDetail`. Rebuild the body on `Notice variant="bare"`; callers stay. |
| [plugins/monaco-editor/app.tsx](../../../plugins/monaco-editor/app.tsx) | `NoticeRow (621)`, lines 669 | Error, warning and neutral fill strips. Bare `Notice` inside a wrapper that keeps `focusRef` and `tabIndex` for the conflict row. Its underlined `NoticeAction` button (`:669`) moves with it, onto `actions` as `Button size="xs"`. |
| [plugins/tasks/views/work/page.tsx](../../../plugins/tasks/views/work/page.tsx) | `Notice (159)` | `border-b` strip with `AlertTriangle`, `role="status"`. `Notice tone="warning" variant="bare"` inside the strip. |
| [plugins/provider-usage/app.tsx](../../../plugins/provider-usage/app.tsx) | `UsageNotice (278)` | Icon, message and an `xs` Retry. `Notice` with `actions`, or `LoadError` where it reports a failed load. |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | `CardAlert (383)` | Red line with Retry inside the card. `Notice tone="error" variant="bare"` with Retry in `actions`. |
| [standalone-plugins/canvas/components/view-only.tsx](../../../standalone-plugins/canvas/components/view-only.tsx) | `ViewOnlyBanner (4)` | `border-b bg-muted` strip with an `Eye` icon. Bare `Notice icon="Eye"` inside the strip. |
| [standalone-plugins/canvas/components/node-inspector.tsx](../../../standalone-plugins/canvas/components/node-inspector.tsx) | `ErrorBanner (779)` | Red line with `role="alert"`. `Notice tone="error" role="alert"`. |
| [standalone-plugins/state-machines/src/ui/shell.tsx](../../../standalone-plugins/state-machines/src/ui/shell.tsx) | `ReconnectBanner (324)` | `.stm-reconnect` with `role="status"`. `Notice tone="warning" role="status"`; delete `.stm-reconnect`. |
| [apps/app/src/components/secondary-panel/BrowserTabContent.tsx](../../../apps/app/src/components/secondary-panel/BrowserTabContent.tsx) | `BrowserControlBanner (364)` | `border-b bg-surface-recessed` strip with `xs` ghost actions. Bare `Notice` inside the strip, actions in `actions`. |
| [apps/app/src/components/settings/UsagePrivacyControls.tsx](../../../apps/app/src/components/settings/UsagePrivacyControls.tsx) | `UsageCountNotice (268)` | `aside` with `border-b` and two soft `xs` actions. Bare `Notice` inside the `aside`. |
| [apps/app/src/components/settings/BrowserCookieSyncSettings.tsx](../../../apps/app/src/components/settings/BrowserCookieSyncSettings.tsx) | `CookieSyncErrorBanner (38)` | Headline plus `ErrorDetail`. `Notice tone="error"` with `ErrorDetail` in `footer`. |
| [apps/app/src/components/plugin/management/PluginUpdatesCard.tsx](../../../apps/app/src/components/plugin/management/PluginUpdatesCard.tsx) | `update failed (124)` | `CircleX` and a sentence with `role="status"`, handed over by Status marks. `Notice tone="error" variant="bare" role="status"`. |
| [apps/app/src/components/settings/GitHubAppSettingsSection.tsx](../../../apps/app/src/components/settings/GitHubAppSettingsSection.tsx) | `installNotice (430)` | Neutral recessed box with `role="status"`, handed over by Cards. `Notice role="status"`. |
| [apps/app/src/components/settings/TeamSettingsPage.tsx](../../../apps/app/src/components/settings/TeamSettingsPage.tsx) | `Team Chat is ready (761)` | Neutral recessed box with an "Import from Slack" link, handed over by Cards. `Notice` with the link as a `soft` `xs` action. |
| [standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx) | `AuthorityBanner (123)` | `.stm-authority` tinted box: attention fill when the step needs authority, a green `--covered` variant with `SecurityCheck` when it is covered. `Notice tone="warning"` and `Notice tone="success"`; delete `.stm-authority` from `styles/inspector.css`. |
| [standalone-plugins/branch-tree/app.tsx](../../../standalone-plugins/branch-tree/app.tsx) | `chat list status (709)` | One `<p>` swaps "Loading chats…" and "Could not load chats. Reload Omnyo to try again." (`:715`), so the copy rule misses it. `LoadError` for the error; the loading line stays. |
| [standalone-plugins/chat-groups/app.tsx](../../../standalone-plugins/chat-groups/app.tsx) | `chat list status (867)` | Same `<p>` with "Could not load chats. Refresh Omnyo to try again." (`:873`). `LoadError` for the error. |
| [plugins/provider-pi/app.tsx](../../../plugins/provider-pi/app.tsx) | `request could not be displayed (45)` | `rounded-lg bg-state-hover` box with `AlertCircle`. `Notice icon="AlertCircle"`. |
| [standalone-plugins/glance/components/dev-servers.tsx](../../../standalone-plugins/glance/components/dev-servers.tsx) | `dev server error (987)` | `bg-surface-recessed` row with `AlertCircle`, `role="status"` and a soft `xs` Retry. The message is not always a failed load (an expired status at `:626`, a failed restart at `:917`), so `Notice icon="AlertCircle" role="status"` with Retry in `actions`, not `LoadError`. |
| [standalone-plugins/leftover-processes/components/panel.tsx](../../../standalone-plugins/leftover-processes/components/panel.tsx) | `Auto-stop is off (574)` | `border border-border bg-state-hover` box with `Info`. `Notice` (neutral, its default `Info` mark) with "Auto-stop is off." as `heading`. |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | `Verdict (200)` | `.wgh-verdict` box (`workbench.css` 109 to 131): tone tint at 9 % with a 3 px inset bar, icon, title, detail and code. `Notice` with ready → `success`, blocked → `error`, attention → `warning`, none → `neutral`; `merged` waits (Open questions). Delete the `.wgh-verdict` rules once `:546` has moved too. |
| [standalone-plugins/workspace-github/components/repository-settings.tsx](../../../standalone-plugins/workspace-github/components/repository-settings.tsx) | `repository catalog (241)` | "Could not load repositories." in a ternary with the loading text (`:242`). `LoadError` with `onRetry` for the error. |
| [plugins/automations/bots-sidebar.tsx](../../../plugins/automations/bots-sidebar.tsx) | `BotsSidebar load errors`, lines 268, 295 | Two `role="alert"` red lines, the sidebar's load error (`{currentError}`) and one per failed source, each with a hand-styled Retry button that calls `load`. `LoadError title="Couldn’t load bots"` with `message={currentError}` (or `source.message` for a source) and `onRetry={load}`; it draws the retry button. |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | `list load error Retry`, lines 1000 | The raw Retry button inside the `.wd-error` line (`:999`, counted by `css-class-notice`). It goes with the line: `LoadError` with a `title` naming the list, `message={error}` and `onRetry={() => void refresh()}`. |
| [apps/app/src/components/plugin/management/plugin-ui.tsx](../../../apps/app/src/components/plugin/management/plugin-ui.tsx) | `RollbackNote (355)`, lines 363 | Neutral box (`rounded-lg border border-border bg-muted/30`) with a `RotateCcw` icon and one sentence. `Notice icon="RotateCcw"` (neutral); keep `data-testid="rollback-note"` on a wrapper if a test reads it. |
| [apps/app/src/components/commands/ThreadSearchPaletteMode.tsx](../../../apps/app/src/components/commands/ThreadSearchPaletteMode.tsx) | `thread search load error`, lines 635 | `role="alert"` block with "Couldn’t load threads" (a ternary string set at `:488`, which the copy rule cannot see) and a soft Try again. `LoadError title="Couldn’t load threads"` with the query error as `message`, `retryLabel="Try again"` and the same refetch in `onRetry`. |
| [apps/app/src/components/promptbox/mentions/MentionMenu.tsx](../../../apps/app/src/components/promptbox/mentions/MentionMenu.tsx) | `MenuStatusRow error`, lines 916 | `MenuStatusRow role="alert"` with "Couldn’t load commands." or "Couldn’t search mentions." in a ternary and an `ErrorDetail`. `LoadError` inside the row with the ternary's sentence as `title` and the error as `message`, or `Notice tone="error" variant="bare"` with `ErrorDetail` in `footer` until `LoadError` has a detail slot. |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | `cleanup settings unavailable`, lines 1006, 1059 | "Couldn't check automatic Git cleanup settings." and "Couldn't check automatic archive cleanup." in `role="alert"` rows with an outline Try again or Retry. The copy rule has no "check". `LoadError` with that sentence as `title` (no full stop), a short `message` ("Try again.") and `onRetry={props.onRetry}`. |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | `archived channel banner (857)`, lines 857 | `rounded-lg bg-surface-recessed` row with an `Archive` icon, "You are viewing an archived channel (read-only)." and an owner-only Unarchive button, in place of the composer. `Notice icon="Archive"` (neutral) with Unarchive as a `soft` `xs` action. |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | `Antigravity quota failed (1367)`, lines 1367 | "Couldn’t load Antigravity. Check the machine connection and try again." as a bare string in a ternary inside a `role="status"` div; the copy rule needs `>` or a line start before it. `LoadError title="Couldn’t load Antigravity" message="Check the machine connection and try again."` with a retry. |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | `failed card (1200)`, lines 1200 | `role="alert"` raised-material pill with `CircleX`, `{card.error}` and a soft Retry. `LoadError` with a `title` naming the card, `message={card.error}` and `onRetry={refresh}`; Materials counts only its blur. |
| [standalone-plugins/glance/components/project-image.tsx](../../../standalone-plugins/glance/components/project-image.tsx) | `ProjectImagePreview failure (144)`, lines 144 | `role="alert"` red block with `{current.error}` and an underlined "Retry image" button (Link buttons lists the button). `LoadError title="Couldn’t load the image"` with `message={current.error}`, `onRetry={startLoad}` and `retryLabel="Retry image"`. |
| [standalone-plugins/decisions/app.tsx](../../../standalone-plugins/decisions/app.tsx) | `renderOverviewContent errors`, lines 87, 95, 108 | Red `role="alert"` lines: the load failure (`{view.error}`, `:87`) and the partial-load error above the list (`{view.partialError}`, `:95`, `:108`). `LoadError title="Couldn’t load questions"` with `message={view.error}` and a refetch for the first; `Notice tone="error"` (or `LoadError`) for the partial errors. |
| [standalone-plugins/leftover-processes/components/panel.tsx](../../../standalone-plugins/leftover-processes/components/panel.tsx) | `host scan failures`, lines 292, 297 | "Could not scan this machine. {host.detail}" and one red line per `host.failures` entry. The copy rule has no "scan". `LoadError title="Couldn’t scan this machine"` with `message={host.detail}` for the scan, or the file's own `ErrorNotice`, which is already a `Notice`. |
| [standalone-plugins/chime/app.tsx](../../../standalone-plugins/chime/app.tsx) | `settings load failure (242)`, lines 242 | The settings load failure drawn as muted text: `<p className="chime-muted">{state.message}</p>`. `LoadError title="Couldn’t load settings"` with `message={state.message}` and a retry that reloads the settings. |
| [standalone-plugins/canvas/components/bound-module.tsx](../../../standalone-plugins/canvas/components/bound-module.tsx) | `module refresh failed (162)`, lines 162 | "Refresh failed: {source.error}. Last successful data remains below." in red with `role="status"` above the stale module data. The copy rule misses "Refresh failed". `Notice tone="warning" variant="bare"` (the data still shows), or `LoadError` with a retry. |
| [standalone-plugins/canvas/components/project-section.tsx](../../../standalone-plugins/canvas/components/project-section.tsx) | `section source load error (321)`, lines 321 | `absolute z-[4] p-2 bg-card text-destructive-text` `role="alert"` box placed at the section's coordinates. `LoadError` (a `title` naming the section's source, `message={loadError}`) inside a wrapper that keeps the position; Layers counts its `z-[4]`. |
| [standalone-plugins/canvas/components/media.tsx](../../../standalone-plugins/canvas/components/media.tsx) | `image preview failure (138)`, lines 138 | `<div role="alert">Image preview could not load.` with a `cnv-button` Retry. "could not load" after a noun escapes the copy rule. `LoadError title="Couldn’t load the image preview"` with a short `message` and the same `onRetry`. |
| [standalone-plugins/canvas/components/node.tsx](../../../standalone-plugins/canvas/components/node.tsx) | `BoardVideo failure (700)`, lines 700 | `<div role="alert">Video could not load.` with a `cnv-button` Retry. `LoadError title="Couldn’t load the video"` with a short `message` and `onRetry={() => setFailed(false)}`. |

## Left alone on purpose

0 more sites match this family but stay as they are, for the reason in each rule, plus 2 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | `.cnv-layout-warning (717)`, lines 717 | Leave: the "Modules overlap" warning pill on the canvas HUD (`world.tsx:1697`), a button that focuses the overlapping modules, not a status notice. Its button is not counted here. |
| [standalone-plugins/inline-ui/blocks.tsx](../../../standalone-plugins/inline-ui/blocks.tsx) | `Callout (87)`, lines 87 | Leave: `<aside className="omnyo-inline-callout" data-tone>` (CSS at `app.css:168` to `:207`) is a callout an agent writes into a chat reply with the Inline UI blocks, not an app status notice. |

<!-- inventory:end -->

## Open questions

- `LoadError` draws its mark in amber (`text-warning-text`, `load-error.tsx:50`), while `DESIGN.md` gives Failed a red ring with a cross and `Notice tone="error"` is red. **Until decided:** move "couldn't load" lines to `LoadError` as the recipe says and accept the amber mark; do not recolour the icon through `className`.
- `ThreadListProblem` (`ThreadListPlaceholder.tsx:83`) replaces the whole sidebar list, which [Empty state](../components/empty-state.md) gives to `EmptyStateBlock tone="error"`, yet the sidebar around it keeps its other content, which that page gives to `LoadError`, and its crashed state shows `ErrorDetail`, which neither has. **Until decided:** leave it as it is; no family counts it.
- Workspace GitHub's `Verdict` (`inspector.tsx:200`) has a `merged` tone drawn in `--pr-merged` (`workbench.css:128`) with a `GitMerge` icon, used for a closed issue (`:1353`), and `Notice` has no such tone (`StatusTone`, `status-dot.tsx:4`). **Until decided:** move the other tones, and keep only `.wgh-verdict[data-tone="merged"]` and the base rule for it.
- **Owner:** 83 one-line `<p role="alert" className="… text-destructive-text">` elements (such as `MoveServerDialog.tsx:297`) report a failed action as a red line with no mark, and `DESIGN.md` names no component for an action error under a form or a row. Should they become `Notice tone="error" variant="bare"` and join this family? **Until decided:** leave the Tailwind lines as they are, and move the counted CSS-class lines and `ErrorBanner` and `CardAlert` to `Notice` as the recipe says.
