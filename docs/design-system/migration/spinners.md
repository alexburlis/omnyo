# Spinners

Hand-rolled spinners (an `Icon` with `animate-spin`, a spun refresh glyph, a CSS keyframe loop) move onto one shared spinner with a size scale and a name for screen readers. Target: **Build first**, a new [`Spinner`](#build-first) in `packages/shared-ui`.

Each site picks its own size (12, 14, 16 or 20 px), its own glyph (`Spinner`, `Loading`, a spun `RotateCcw`), its own speed (Tailwind's 1 s, or 0.85 s to 1.2 s in plugin CSS) and its own Reduce Motion rule. Almost none tells a screen reader that something is working. [`DESIGN.md`, Motion](../../../DESIGN.md#motion) says spinners keep spinning under Reduce Motion and are linear; 8 sites stop them.

This family owns a spinner that means "working on it". Two neighbours own the rest:

- A spinning mark that shows the **Running state of an item** (an agent, a run, a step, a chat) is a status mark: [Status marks](status-marks.md), `StatusDot tone="active"`. Those files are excluded from the rules below. Work the app itself is doing (checking, loading, sending, downloading) stays here, even when a tone map picks the glyph.
- A spinner inside the composer's **attachment chips** goes away with the chip: [Attachments](attachments.md).
- Loading **text** with no spinner, and when to show it at all, is [Empty and loading states](empty-loading-states.md). A spinner line belongs here: its glyph is counted below, and that page skips the words beside it (`Loading image…`, `Loading PDF…`, `Loading prompts…`).

## Spot it

| Variant | What it looks like | Example |
| --- | --- | --- |
| Busy button | `Icon name="Spinner"` with `animate-spin` before the label of a disabled `Button` | [`plugins/connect/app.tsx:532`](../../../plugins/connect/app.tsx) |
| Spinner line | A spinner and a sentence in a muted `<p>`, often `role="status"` | [`plugins/connect/app.tsx:1322`](../../../plugins/connect/app.tsx), [`MachineAccessSettings.tsx:341`](../../../apps/app/src/components/settings/MachineAccessSettings.tsx) |
| Glyph swap | `name={busy ? "Spinner" : "X"}` with `busy && "animate-spin"` | [`plugins/tasks/shell/topbar.tsx:162`](../../../plugins/tasks/shell/topbar.tsx), [`search-field.tsx:94`](../../../packages/shared-ui/src/components/ui/search-field.tsx) |
| Spun glyph | A refresh or reload glyph that spins itself while busy | [`plugins/provider-usage/app.tsx:945`](../../../plugins/provider-usage/app.tsx), [`standalone-plugins/workspace-github/app.tsx:247`](../../../standalone-plugins/workspace-github/app.tsx) |
| Tone map | A `loading` tone that picks `Loading` and adds `animate-spin` | [`app-toast.tsx:292`](../../../apps/app/src/components/ui/app-toast.tsx), [`NotificationCenter.tsx:173`](../../../apps/app/src/components/notifications/NotificationCenter.tsx), [`plugins/provider-usage/usage-ui.tsx:110`](../../../plugins/provider-usage/usage-ui.tsx) |
| Through a prop | `animate-spin` passed as `iconClassName` | [`RemotePathBrowser.tsx:399`](../../../apps/app/src/components/dialogs/RemotePathBrowser.tsx), [`NewTabFileSearch.tsx:922`](../../../apps/app/src/components/secondary-panel/NewTabFileSearch.tsx) (both `EmptyState`) |
| Reduce Motion stop | `motion-safe:animate-spin` or `motion-reduce:animate-none` | [`standalone-plugins/glance/components/dev-servers.tsx:214`](../../../standalone-plugins/glance/components/dev-servers.tsx), [`VoiceRecordingBar.tsx:89`](../../../apps/app/src/components/promptbox/VoiceRecordingBar.tsx), [`standalone-plugins/tidy/app.tsx:289`](../../../standalone-plugins/tidy/app.tsx) |
| Plugin CSS loop | A class with `animation: <name>-spin …` and its own `@keyframes` | [`standalone-plugins/branch-tree/app.css:198`](../../../standalone-plugins/branch-tree/app.css) (`bt-spin` 1.2 s), [`standalone-plugins/canvas/project.css:124`](../../../standalone-plugins/canvas/project.css) (`cnv-project-spin` 900 ms), [`standalone-plugins/project-actions/app.css:338`](../../../standalone-plugins/project-actions/app.css) (`pa-spin` 1 s) |
| Still spinner | The `Spinner` glyph with no spin at all, which reads as a hang | [`plugins/team-chat/app/SlackImportView.tsx:1531`](../../../plugins/team-chat/app/SlackImportView.tsx) and the others under "Listed by hand" |
| Inside shared components | The same hand-rolled spinner in `packages/shared-ui` | [`confirm-delete-dialog.tsx:78`](../../../packages/shared-ui/src/components/ui/confirm-delete-dialog.tsx), [`file-drop-zone.tsx:213`](../../../packages/shared-ui/src/components/ui/file-drop-zone.tsx), [`resource/row.tsx:235`](../../../packages/shared-ui/src/components/ui/resource/row.tsx) |

```tsx
// Busy button — plugins/connect/app.tsx:530
<Button type="submit" disabled={pending || !complete}>
  {pending ? <Icon name="Spinner" className="size-4 animate-spin" /> : null}
  Pair
</Button>

// Spinner line — plugins/connect/app.tsx:1321
<p className="flex items-center gap-2 text-xs text-subtle-foreground">
  <Icon name="Spinner" className="size-3.5 animate-spin" />
  Waiting for you to approve it. You can approve from any device.
</p>

// Glyph swap — plugins/tasks/shell/topbar.tsx:161
<Icon
  name={isRefreshing ? "Loading" : "RotateCcw"}
  className={cn("size-3.5", isRefreshing && "animate-spin")}
/>

// Spun glyph — standalone-plugins/workspace-github/app.tsx:244
<Icon
  name="ArrowReloadHorizontal"
  aria-hidden="true"
  className={cn("size-4", syncing && "animate-spin motion-reduce:animate-none")}
/>
```

```css
/* Plugin CSS loop — standalone-plugins/branch-tree/app.css:197 */
.bt-spin {
  animation: bt-spin 1.2s linear infinite;
}
@keyframes bt-spin {
  to {
    transform: rotate(360deg);
  }
}
```

Sizes on the 129 lines the rules match: `size-3` 20, `size-3.5` 40, `size-4` 32, `size-5` 2, `size-full` 1, and 34 with no size on that line (sized by a `Button`, or the class sits on another line). Colours on the same line: inherited, or `text-muted-foreground` 12, `text-subtle-foreground` 5, `text-attention-text` 1.

## Recipe

Wait for [`Spinner`](#build-first) to land. Then, for every variant:

1. Import it. App, `packages/*` and `standalone-plugins/*`: `import { Spinner, SpinnerLine } from "@omnyo/shared-ui/spinner";`. Bundled `plugins/*`: `import { Spinner, SpinnerLine } from "@/components/ui/spinner";`. A plugin built outside this repository runs `npx shadcn add ./vendor/omnyo-ui/spinner.json` first, then imports from `@/components/ui/spinner`.
2. Map the size: `size-3` → `size="xs"`, `size-3.5` → `"sm"` (the default), `size-4` → `"md"`, `size-5` → `"lg"`. Inside a `Button`, leave `size` out; the button sets 14 px (`xs`, `icon-xs`) or 16 px.
3. Keep a colour class only when the site had one (`className="text-muted-foreground"`).
4. Drop `animate-spin`, `motion-safe:`, `motion-reduce:animate-none`, `shrink-0` and the `Loading` glyph name; the component owns them.
5. Keep the words. If text beside the spinner already says what is happening, leave `label` out. If the spinner stands alone, pass `label`.

### Busy button

```tsx
// Before
<Button type="submit" disabled={pending || !complete}>
  {pending ? <Icon name="Spinner" className="size-4 animate-spin" /> : null}
  Pair
</Button>

// After
<Button type="submit" disabled={pending || !complete} aria-busy={pending || undefined}>
  {pending ? <Spinner /> : null}
  Pair
</Button>
```

Add `aria-busy` when it is missing ([Button](../components/button.md), "Busy"). Change the label while busy when the site already does ("Archiving…").

### Spinner line

```tsx
// Before — plugins/omnyo-account/app.tsx:488
<p className="flex items-center gap-2 text-sm text-muted-foreground">
  <Icon name="Spinner" className="size-4 animate-spin" />
  Getting a sign-in code…
</p>

// After
<SpinnerLine size="md">Getting a sign-in code…</SpinnerLine>
```

Map the text size: `text-2xs` → `size="xs"`, `text-xs` → `"sm"` (default), `text-sm` → `"md"`. Pass `delayed` when the line stands for a load (see [Empty and loading states](empty-loading-states.md)), and remove a `DelayedLoading` that wrapped it, because `SpinnerLine` keeps its live region mounted outside the delay. Drop the site's own `role="status"`.

### Glyph swap and spun glyph

```tsx
// Before — a refresh button that spins its own glyph
<Button variant="ghost" size="icon-xs" aria-label="Refresh" disabled={syncing} onClick={refresh}>
  <Icon name="RotateCcw" aria-hidden="true" className={cn("size-3.5", syncing && "animate-spin")} />
</Button>

// After — the spinner replaces the glyph while busy
<Button variant="ghost" size="icon-xs" aria-label="Refresh" aria-busy={syncing || undefined} disabled={syncing} onClick={refresh}>
  {syncing ? <Spinner /> : <Icon name="RotateCcw" aria-hidden="true" />}
</Button>
```

Every busy state swaps to the spinner glyph. A spun refresh or reload glyph is a second spinner, and [`DESIGN.md`, Motion](../../../DESIGN.md#motion) gives each pattern one owner. That covers the 10 sites that spin `RotateCcw`, `ArrowReloadHorizontal` or another glyph: `plugins/provider-usage/app.tsx:945`, `settings.tsx:407`, `plugins/account-usage/components/usage-footer.tsx:1357`, `plugins/storage-retention/app.tsx:956`, `:1080`, `:2162`, `plugins/provider-acp-next/app.tsx:263`, `VoiceInputSettingsSection.tsx:150`, `standalone-plugins/workspace-github/app.tsx:247`, `plugins/monaco-editor/components/FileToolbar.tsx:94`.

An icon-only button keeps its `aria-label`; do not add `label` to the spinner inside it. Outside a button (the leading glyph of a field, a file row), pass `label` when nothing else says the field is busy, as `SearchField` would: `{busy ? <Spinner label="Searching" /> : <Icon name="Search" … />}`.

### Tone map and `iconClassName`

Render the spinner for the `loading` tone instead of choosing a glyph name and a class:

```tsx
// Before — apps/app/src/components/ui/app-toast.tsx:290
<Icon name={iconForTone(tone)} className={cn("size-4", tone === "loading" && "animate-spin")} aria-hidden />

// After
{tone === "loading" ? <Spinner size="md" /> : <Icon name={iconForTone(tone)} className="size-4" aria-hidden />}
```

For `EmptyState icon="Spinner" iconClassName="animate-spin"` (a one-line wait), use `SpinnerLine` instead of `EmptyState`. [Empty state](../components/empty-state.md) sends a one-line wait to Loading, not to `EmptyState`.

### Plugin CSS loop

Replace the glyph and its class with `Spinner`, then delete the class, its `@keyframes` and its `prefers-reduced-motion` rule:

```tsx
// Before — standalone-plugins/canvas/components/project.tsx:2407
<div className="cnv-project-toast" role="status">
  <Icon name="Loading" className="cnv-project-icon cnv-project-spin" aria-hidden />
  Opening {pendingView}…
</div>

// After
<div className="cnv-project-toast" role="status">
  <Spinner />
  Opening {pendingView}…
</div>
```

| CSS | Users | After |
| --- | --- | --- |
| `.bt-spin`, `@keyframes bt-spin` (`branch-tree/app.css:197`) | `branch-tree/app.tsx:123` and `:405` (busy Branch buttons) | `Spinner` in the button. Line 390 is a row status mark: [Status marks](status-marks.md). |
| `.cnv-project-spin`, `@keyframes cnv-project-spin` (`canvas/project.css:123`) | `canvas/components/project.tsx:2408`, `:2414`, `project-adopt.tsx:65` | `Spinner`, or `SpinnerLine` for the toasts |
| `.pa-glyph-running`, `@keyframes pa-spin` and its reduced-motion rule (`project-actions/app.css:337`, `:346`) | `project-actions/bar-view.tsx:13` (`Glyph kind="running"`, a hand-drawn arc) | `Spinner` in the action button while it runs; the hand-drawn arc goes with [Icons](icons.md) |

### Still spinner

Each one becomes a `Spinner` (it starts spinning) or, where the glyph means a state, a status mark. See "Listed by hand" in the inventory.

### When the spinner is not enough

A shape you know (rows, a card) is a [Skeleton](../components/skeleton.md), not a spinner. A task you can count is [Progress](../components/progress.md). If a site needs a size or colour `Spinner` lacks, add it to `spinner.tsx` and its catalog page first, in its own commit.

## Leave alone

| Site | Why |
| --- | --- |
| `StatusDot tone="active" className="animate-spin"` in [`TimelineRowHeader.tsx:120`, `:151`](../../../apps/app/src/components/thread/timeline/TimelineRowHeader.tsx), [`TimelineStatusIndicator.tsx:26`](../../../apps/app/src/components/thread/timeline/TimelineStatusIndicator.tsx), [`workflow-progress.tsx:109`](../../../packages/shared-ui/src/components/ui/workflow-progress.tsx) | The running arc, allowed to spin where live work is the subject ([`DESIGN.md`, Status marks](../../../DESIGN.md#status-marks)). Excluded with `unless`. |
| [`ThreadStatusGlyph.tsx:69`](../../../apps/app/src/components/thread/ThreadStatusGlyph.tsx) | The sidebar row's running arc. Status marks. |
| [`AccountAvatar.tsx:54`](../../../apps/app/src/components/layout/AccountAvatar.tsx) | The avatar's amber connecting arc ([`DESIGN.md`](../../../DESIGN.md), Navigation). |
| [`UpdatesSettingsSection.tsx:1241`](../../../apps/app/src/components/settings/UpdatesSettingsSection.tsx) | A running ring around `ProviderAvatar`, a status mark drawn with a border. Status marks. Excluded with `unless`. |
| Running entries in status maps: [`ServerMoveOverlayView.tsx:32`](../../../apps/app/src/components/machines/ServerMoveOverlayView.tsx), [`RootComposeStartingChats.tsx:80`](../../../apps/app/src/views/RootComposeStartingChats.tsx), [`plugins/automations/detail-view.tsx:392`](../../../plugins/automations/detail-view.tsx), [`plugins/automations/overview-view.tsx:239`](../../../plugins/automations/overview-view.tsx), [`standalone-plugins/pursue/plan-runs.tsx:115`](../../../standalone-plugins/pursue/plan-runs.tsx) | The state of an item in a list. Status marks own them; their files are excluded here. |
| Chat Topics `ct-status-spin` (`chat-topics/app.css:816`, `:1372`), `ct-spin` (`:2438`, the running run item in `project-items.tsx:284`) and State Machines `stm-brief-spin` (`state-machines/src/styles/overview.css:300`) | Running marks in list rows. Status marks. Excluded with `unless`. |
| Chat Groups working glyph (`chat-groups/app.tsx:284`, `:368`), Chat Topics running roll (`chat-topics/app.tsx:275`) | A still `Spinner` glyph that labels a group of running chats. Status marks. |
| [`apps/app/src/components/promptbox/AttachmentPreview.tsx`](../../../apps/app/src/components/promptbox/AttachmentPreview.tsx) lines 77, 168, 387 | The composer's own attachment chips. [Attachments](attachments.md) replaces them with `AttachmentChip`, which draws its own progress. |
| `omnyo-working-spin` ([`app.css:1110`, `:1220`](../../../apps/app/src/app.css)) | The working orb's ring spin, a named loop in `DESIGN.md`. |
| `omnyo-intro-spin` ([`onboarding-intro.css:298`](../../../apps/app/src/components/onboarding/onboarding-intro.css)) | The first-run logo intro keeps its own timeline. |
| [`app.css:2186`](../../../apps/app/src/app.css) | Pauses `.animate-spin` in the closed phone drawer. It must keep working for `Spinner`, which keeps the `animate-spin` class. |

## Check your work

- Run the tests near what you changed through the build queue, for example `node scripts/build-queue.mjs --label spinners -- pnpm --filter @omnyo/app exec vitest run src/components/sidebar/SidebarUpdatesBadge.test.tsx`. Tests that read the spinner today: [`SidebarUpdatesBadge.test.tsx`](../../../apps/app/src/components/sidebar/SidebarUpdatesBadge.test.tsx), [`QueuedMessagesList.test.tsx`](../../../apps/app/src/components/promptbox/banner/QueuedMessagesList.test.tsx), [`UpdatesSettingsSection.test.tsx`](../../../apps/app/src/components/settings/UpdatesSettingsSection.test.tsx), [`app-toast.test.tsx`](../../../apps/app/src/components/ui/app-toast.test.tsx), [`PromptBoxInternal.test.tsx`](../../../apps/app/src/components/promptbox/PromptBoxInternal.test.tsx), [`PromptBoxActionsMenu.test.tsx`](../../../apps/app/src/components/promptbox/PromptBoxActionsMenu.test.tsx), [`plugins/storage-retention/app.test.tsx`](../../../plugins/storage-retention/app.test.tsx), [`plugins/connect/app.test.tsx`](../../../plugins/connect/app.test.tsx), [`plugins/omnyo-account/app.test.tsx`](../../../plugins/omnyo-account/app.test.tsx).
- Tests that query `[data-icon="Loading"]` must move to `[data-slot="spinner"]`, because `Spinner` always draws the `Spinner` glyph. `.animate-spin` and `[data-icon="Spinner"].animate-spin` keep working.
- Catalog: Components → Spinner once it exists; until then Components → Loading (`components--skeleton--overview`) shows the spinner line and Components → Button shows the busy state.
- Light and dark: the spinner takes the text colour around it; check it on `bg-surface-raised` and inside a filled `Button`.
- Reduce Motion (System Settings → Accessibility → Display → Reduce motion): every spinner keeps turning.
- Coarse pointer: icon buttons grow to 36 px and the spinner inside stays 14 or 16 px; spinner lines keep their text size rule.
- Forced colours: the glyph follows `currentColor`, so it stays visible; a spinner that sat on a coloured fill must not depend on that fill.
- VoiceOver: an icon-only busy button still reads its label; a standalone `Spinner label="…"` is read once when it appears.

## Build first

No shared owner exists. Add it, its catalog page and its component page in one commit; migrate afterwards.

### Module

`packages/shared-ui/src/components/ui/spinner.tsx`, imported as `@omnyo/shared-ui/spinner` in the app and standalone plugins and `@/components/ui/spinner` in bundled plugins. Add `"spinner"` to `uiItems` in [`packages/plugin-registry/registry.json`](../../../packages/plugin-registry/registry.json) and run `pnpm --filter @omnyo/plugin-registry generate`, so plugins built outside this repository get `r/spinner.json`. Its registry dependencies (`@omnyo/icon`, `@omnyo/utils`, `@omnyo/delayed-loading`) come from its imports; the generator adds them.

### Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `Spinner` | component | The turning glyph. |
| `SpinnerLine` | component | A spinner and one short sentence, announced as a status. |
| `SpinnerProps`, `SpinnerLineProps` | types | Their props. |

### `Spinner` props

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `size` | `"xs" \| "sm" \| "md" \| "lg"` | `"sm"` | 12, 14, 16 or 20 px (`size-3`, `size-3.5`, `size-4`, `size-5`). Inside a `Button` the button's `[&_[data-icon-root]]` rule wins, so leave it out there. |
| `label` | `string` | none | What is working ("Loading chats"). Makes the spinner its own `role="status"` with the label in an `sr-only` span. Leave it out when visible text beside it says the same. |
| `className` | `string` | none | Colour (`text-muted-foreground`, `text-subtle-foreground`) and placement only. Merged last onto the root. |

Renders `<span data-slot="spinner" class="inline-flex shrink-0">` around `<Icon name="Spinner" aria-hidden="true" class="animate-spin size-*">`. Without `label` the root also gets `aria-hidden="true"`; with it, `role="status"` and `<span class="sr-only">{label}</span>`. The label goes in a span, not on the `Icon`, because a built-in glyph with `aria-label` gets no `role` (`icon.tsx:440-448`; [Icon](../components/icon.md)). No other attributes and no `ref`; add them only when a site needs one.

### `SpinnerLine` props

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `children` | `ReactNode` | required | The sentence, ending in "…" for a wait ("Loading connection settings…"). |
| `size` | `"xs" \| "sm" \| "md"` | `"sm"` | Text and spinner together: `xs` is `text-2xs` with a 12 px spinner 4 px apart; `sm` is `text-xs` with 14 px, 8 px apart; `md` is `text-sm` with 16 px, 8 px apart. Text sizes grow on phones through their tokens. |
| `delayed` | `boolean` | `false` | The line stays mounted and empty for 200 ms, then its content fades in through `DelayedLoading`. Use it for loads; leave it off for a wait the person just started. |
| `className` | `string` | none | Placement and padding (`py-2`, `min-h-6`). Merged last. |

Renders `<p role="status" data-slot="spinner-line" class="flex min-w-0 items-center text-muted-foreground …">` holding a `Spinner` (`text-subtle-foreground`, no `label`) and `<span class="min-w-0">{children}</span>`. With `delayed`, the `<p>` is always there and its content sits inside `DelayedLoading`, so the live region exists before the words arrive.

### Sizes, tokens and motion

| | Value |
| --- | --- |
| Glyph | `Spinner` (`Loading03Icon`, the same artwork as `Loading`), stroke `--icon-stroke-width` 1.3 |
| Turn | Tailwind `animate-spin`: `spin 1s linear infinite`. `DESIGN.md`'s motion table names `animate-spin` as the spinner and gives it no other speed; nothing overrides `--animate-spin`. Linear, as `DESIGN.md` asks for spinners. One speed everywhere; the plugin loops at 0.85 s, 900 ms and 1.2 s go away. |
| Reduce Motion | Keeps turning. Never `motion-safe:` or `motion-reduce:animate-none`. |
| Closed phone drawer | Paused by the existing `app.css` rule on `.animate-spin`. |
| Colour | `currentColor`; line text `--muted-foreground`, line spinner `--subtle-foreground` |
| Forced colours | Follows `currentColor`; nothing to add. |
| Coarse pointer | No change of its own. |

### Accessibility

- A spinner beside words is decoration: no `label`, `aria-hidden`.
- A spinner alone (a busy search field, a busy row with no text) gets `label`.
- A busy button sets `aria-busy` and `disabled`; its accessible name stays its label.
- `SpinnerLine` is always a status; do not wrap it in another `role="status"`.

### Catalog and docs

- `CATALOG` entry in [`manifest.ts`](../../../apps/app/.ladle/catalog/manifest.ts): `component("Loading, empty and error", "spinner", "Spinner", "Show that something is working when you cannot say how far along it is.")`.
- Page `apps/app/src/components/ui/spinner.stories.tsx` (Guide, Example, sizes, inside each `Button` size, `SpinnerLine` sizes, Reduce Motion note) and example `apps/app/.ladle/catalog/examples/spinner.tsx`.
- Component page `docs/design-system/components/spinner.md`. Update [Button](../components/button.md) ("Busy"), [Loading](../components/skeleton.md) ("A spinner and a short line") and [Empty state](../components/empty-state.md) (`iconClassName`) to point at it.
- Afterwards, turn the first rule below into a guard: `animate-spin` outside `spinner.tsx`, `StatusDot` and the named exceptions fails.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "animate-spin",
      "pattern": "(?<![\\w-])animate-spin(?![\\w-])",
      "unless": "<StatusDot\\b|border-r-transparent|border-t-foreground",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/thread/ThreadStatusGlyph.tsx",
        "apps/app/src/components/layout/AccountAvatar.tsx",
        "apps/app/src/components/machines/ServerMoveOverlayView.tsx",
        "apps/app/src/views/RootComposeStartingChats.tsx",
        "apps/app/src/components/promptbox/AttachmentPreview.tsx",
        "plugins/automations/detail-view.tsx",
        "plugins/automations/overview-view.tsx",
        "standalone-plugins/pursue/plan-runs.tsx"
      ],
      "note": "`animate-spin` in app and plugin code. Running arcs (`StatusDot`, border rings) and files that only spin a status mark or an attachment chip are left to [Status marks](status-marks.md) and [Attachments](attachments.md)."
    },
    {
      "id": "shared-ui-spinners",
      "pattern": "(?<![\\w-])animate-spin(?![\\w-])",
      "unless": "<StatusDot\\b",
      "paths": ["packages/shared-ui/src/components/ui"],
      "fileTypes": ["ts", "tsx"],
      "note": "Shared components that draw their own spinner. They move onto `Spinner` right after it lands."
    },
    {
      "id": "css-spin-loop",
      "pattern": "animation(?:-name)?:\\s*[\\w-]*spin\\b",
      "unless": "\\b(?:ct-status-spin|ct-spin|stm-brief-spin)\\b",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["css"],
      "note": "Plugin CSS spin loops. Delete the class, its `@keyframes` and its reduced-motion rule with the glyphs that use it."
    }
  ],
  "sites": [
    { "file": "plugins/team-chat/app/SlackImportView.tsx", "symbol": "Icon name=\"Spinner\" (1531)", "note": "Still spinner in the running import card. `Spinner size=\"md\"`." },
    { "file": "standalone-plugins/tidy/ArchiveApproval.tsx", "symbol": "Status icon=\"Spinner\" (232)", "note": "Still spinner line \"Checking chats…\". `SpinnerLine size=\"md\" delayed`." },
    { "file": "standalone-plugins/tidy/ArchiveApproval.tsx", "symbol": "Archive button (341)", "note": "Still spinner in a busy button. `Spinner`, plus `aria-busy`." },
    { "file": "standalone-plugins/leftover-processes/components/panel.tsx", "symbol": "Icon name=\"Loading\" (614)", "note": "Still spinner line \"Checking what is still running…\". `SpinnerLine size=\"md\" delayed`." },
    { "file": "standalone-plugins/workspace-github/components/workbench.tsx", "symbol": "agent Button (1046)", "note": "Still spinner in a busy icon button. `{busy ? <Spinner /> : <Icon name=\"Sparkles\" … />}`." },
    { "file": "apps/app/src/components/ui/managed-preview-link.tsx", "symbol": "Restart button (471)", "note": "Still spinner while starting. `{starting ? <Spinner /> : <Icon name=\"RotateCcw\" … />}`." },
    { "file": "standalone-plugins/chat-groups/app.tsx", "symbol": "archive button (544)", "note": "Still spinner while archiving. `Spinner`." },
    { "file": "standalone-plugins/chat-topics/components/feed.tsx", "symbol": "WaitChip (1636)", "note": "Still spinner: `waitingChip` (`lib/inbox.ts:663`) returns `icon: \"Spinner\"` while a wait condition is being checked, drawn at 11 px by `.ctf-wait-chip-icon`. `Spinner size=\"xs\"` for the checking chip, the `Icon` for the retry chip." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**136 matching lines in 85 files** (app 67 · plugins 50 · standalone plugins 11 · shared-ui 8), plus 8 listed by hand.

### `animate-spin` — 125 lines in 74 files

`animate-spin` in app and plugin code. Running arcs (`StatusDot`, border rings) and files that only spin a status mark or an attachment chip are left to [Status marks](status-marks.md) and [Attachments](attachments.md).

| File | Lines |
| --- | --- |
| [apps/app/src/components/app-update/AppUpdateHost.tsx](../../../apps/app/src/components/app-update/AppUpdateHost.tsx) | 229 |
| [apps/app/src/components/app-update/DesktopUpdatePromptHost.tsx](../../../apps/app/src/components/app-update/DesktopUpdatePromptHost.tsx) | 197 |
| [apps/app/src/components/dialogs/AddMachineDialog.tsx](../../../apps/app/src/components/dialogs/AddMachineDialog.tsx) | 407 |
| [apps/app/src/components/dialogs/RemotePathBrowser.tsx](../../../apps/app/src/components/dialogs/RemotePathBrowser.tsx) | 399 |
| [apps/app/src/components/machines/MachineReconnectDialog.tsx](../../../apps/app/src/components/machines/MachineReconnectDialog.tsx) | 112 |
| [apps/app/src/components/machines/MoveServerDialog.tsx](../../../apps/app/src/components/machines/MoveServerDialog.tsx) | 279 |
| [apps/app/src/components/notifications/NotificationCenter.tsx](../../../apps/app/src/components/notifications/NotificationCenter.tsx) | 173 |
| [apps/app/src/components/onboarding/OnboardingPermissionsStep.tsx](../../../apps/app/src/components/onboarding/OnboardingPermissionsStep.tsx) | 197, 248 |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | 357, 465, 714, 799, 872, 1162, 1412 |
| [apps/app/src/components/permissions/MacosPermissionsCatcherBanner.tsx](../../../apps/app/src/components/permissions/MacosPermissionsCatcherBanner.tsx) | 222 |
| [apps/app/src/components/pickers/EnvironmentPicker.tsx](../../../apps/app/src/components/pickers/EnvironmentPicker.tsx) | 378 |
| [apps/app/src/components/pickers/ModelReasoningPicker.tsx](../../../apps/app/src/components/pickers/ModelReasoningPicker.tsx) | 1633 |
| [apps/app/src/components/plugin/management/AddPluginDialog.tsx](../../../apps/app/src/components/plugin/management/AddPluginDialog.tsx) | 424 |
| [apps/app/src/components/plugin/management/OpenPluginGuideButton.tsx](../../../apps/app/src/components/plugin/management/OpenPluginGuideButton.tsx) | 103 |
| [apps/app/src/components/plugin/management/PluginCatalogInstallControl.tsx](../../../apps/app/src/components/plugin/management/PluginCatalogInstallControl.tsx) | 68 |
| [apps/app/src/components/plugin/management/PluginUpdatesCard.tsx](../../../apps/app/src/components/plugin/management/PluginUpdatesCard.tsx) | 80 |
| [apps/app/src/components/plugin/management/UpdatePluginDialog.tsx](../../../apps/app/src/components/plugin/management/UpdatePluginDialog.tsx) | 143, 204 |
| [apps/app/src/components/plugin/PluginPendingInteractionComposer.tsx](../../../apps/app/src/components/plugin/PluginPendingInteractionComposer.tsx) | 256 |
| [apps/app/src/components/promptbox/banner/CollapsibleActiveStackCard.tsx](../../../apps/app/src/components/promptbox/banner/CollapsibleActiveStackCard.tsx) | 128 |
| [apps/app/src/components/promptbox/banner/ProviderCliBanner.tsx](../../../apps/app/src/components/promptbox/banner/ProviderCliBanner.tsx) | 82 |
| [apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx](../../../apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx) | 808, 897 |
| [apps/app/src/components/promptbox/banner/WaitingToSendCard.tsx](../../../apps/app/src/components/promptbox/banner/WaitingToSendCard.tsx) | 133 |
| [apps/app/src/components/promptbox/mentions/MentionMenu.tsx](../../../apps/app/src/components/promptbox/mentions/MentionMenu.tsx) | 482, 873, 901 |
| [apps/app/src/components/promptbox/PromptBoxInternal.tsx](../../../apps/app/src/components/promptbox/PromptBoxInternal.tsx) | 582 |
| [apps/app/src/components/promptbox/VoiceInputTextarea.tsx](../../../apps/app/src/components/promptbox/VoiceInputTextarea.tsx) | 135 |
| [apps/app/src/components/promptbox/VoiceRecordingBar.tsx](../../../apps/app/src/components/promptbox/VoiceRecordingBar.tsx) | 89 |
| [apps/app/src/components/secondary-panel/FilePreview.tsx](../../../apps/app/src/components/secondary-panel/FilePreview.tsx) | 1370 |
| [apps/app/src/components/secondary-panel/NewTabFileSearch.tsx](../../../apps/app/src/components/secondary-panel/NewTabFileSearch.tsx) | 922 |
| [apps/app/src/components/settings/GitHubAppSettingsSection.tsx](../../../apps/app/src/components/settings/GitHubAppSettingsSection.tsx) | 383 |
| [apps/app/src/components/settings/MachineAccessSettings.tsx](../../../apps/app/src/components/settings/MachineAccessSettings.tsx) | 199, 341, 856 |
| [apps/app/src/components/settings/MacosPermissionsSection.tsx](../../../apps/app/src/components/settings/MacosPermissionsSection.tsx) | 241, 329 |
| [apps/app/src/components/settings/MacosSpotlightSection.tsx](../../../apps/app/src/components/settings/MacosSpotlightSection.tsx) | 328, 350, 515 |
| [apps/app/src/components/settings/UpdatesSettingsSection.tsx](../../../apps/app/src/components/settings/UpdatesSettingsSection.tsx) | 179, 389, 417, 1856, 1916 |
| [apps/app/src/components/settings/VoiceInputSettingsSection.tsx](../../../apps/app/src/components/settings/VoiceInputSettingsSection.tsx) | 150 |
| [apps/app/src/components/sidebar/AccountCard.tsx](../../../apps/app/src/components/sidebar/AccountCard.tsx) | 242 |
| [apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx](../../../apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx) | 267 |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | 968, 1232 |
| [apps/app/src/components/thread/decision-view/ThreadWaitingStatus.tsx](../../../apps/app/src/components/thread/decision-view/ThreadWaitingStatus.tsx) | 28 |
| [apps/app/src/components/thread/pending-interactions/ThreadPendingInteractionBanner.tsx](../../../apps/app/src/components/thread/pending-interactions/ThreadPendingInteractionBanner.tsx) | 600 |
| [apps/app/src/components/thread/terminal/TerminalFrame.tsx](../../../apps/app/src/components/thread/terminal/TerminalFrame.tsx) | 179 |
| [apps/app/src/components/thread/ThreadUnarchiveButton.tsx](../../../apps/app/src/components/thread/ThreadUnarchiveButton.tsx) | 34 |
| [apps/app/src/components/tools/PluginCapabilities.tsx](../../../apps/app/src/components/tools/PluginCapabilities.tsx) | 645 |
| [apps/app/src/components/ui/app-toast.tsx](../../../apps/app/src/components/ui/app-toast.tsx) | 292 |
| [apps/app/src/components/ui/page-updating-indicator.tsx](../../../apps/app/src/components/ui/page-updating-indicator.tsx) | 65 |
| [apps/app/src/components/ui/question-form.tsx](../../../apps/app/src/components/ui/question-form.tsx) | 121 |
| [apps/app/src/views/NeedsYouPage.tsx](../../../apps/app/src/views/NeedsYouPage.tsx) | 157 |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | 897 |
| [plugins/account-usage/components/usage-footer.tsx](../../../plugins/account-usage/components/usage-footer.tsx) | 1381 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 349, 542, 1394, 1446 |
| [plugins/automations/workflow-run-history.tsx](../../../plugins/automations/workflow-run-history.tsx) | 68 |
| [plugins/automations/workflow-runs.tsx](../../../plugins/automations/workflow-runs.tsx) | 91 |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | 699 |
| [plugins/connect/app.tsx](../../../plugins/connect/app.tsx) | 532, 663, 729, 980, 1038, 1080, 1140, 1257, 1322, 1553 |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 1201, 1935, 2295 |
| [plugins/monaco-editor/components/FileToolbar.tsx](../../../plugins/monaco-editor/components/FileToolbar.tsx) | 94 |
| [plugins/omnyo-account/app.tsx](../../../plugins/omnyo-account/app.tsx) | 248, 366, 452, 489, 526 |
| [plugins/pdf-preview/app.tsx](../../../plugins/pdf-preview/app.tsx) | 106, 120 |
| [plugins/prompt-library/app.tsx](../../../plugins/prompt-library/app.tsx) | 935, 1016 |
| [plugins/provider-acp-next/app.tsx](../../../plugins/provider-acp-next/app.tsx) | 263, 414 |
| [plugins/provider-usage/app.tsx](../../../plugins/provider-usage/app.tsx) | 945 |
| [plugins/provider-usage/settings.tsx](../../../plugins/provider-usage/settings.tsx) | 407 |
| [plugins/provider-usage/usage-feedback.tsx](../../../plugins/provider-usage/usage-feedback.tsx) | 85 |
| [plugins/provider-usage/usage-ui.tsx](../../../plugins/provider-usage/usage-ui.tsx) | 110 |
| [plugins/secrets/app.tsx](../../../plugins/secrets/app.tsx) | 218 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 840, 956, 1037, 1080, 1991, 2162, 2632 |
| [plugins/tasks/shell/topbar.tsx](../../../plugins/tasks/shell/topbar.tsx) | 163 |
| [plugins/tasks/views/detail/rail.tsx](../../../plugins/tasks/views/detail/rail.tsx) | 410 |
| [plugins/tasks/views/detail/threads.tsx](../../../plugins/tasks/views/detail/threads.tsx) | 360 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 1078 |
| [standalone-plugins/canvas/components/item-share.tsx](../../../standalone-plugins/canvas/components/item-share.tsx) | 425, 962 |
| [standalone-plugins/chat-topics/components/project-items.tsx](../../../standalone-plugins/chat-topics/components/project-items.tsx) | 411 |
| [standalone-plugins/glance/components/dev-servers.tsx](../../../standalone-plugins/glance/components/dev-servers.tsx) | 214, 290, 411 |
| [standalone-plugins/tidy/app.tsx](../../../standalone-plugins/tidy/app.tsx) | 270 |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | 247 |

### `shared-ui-spinners` — 8 lines in 8 files

Shared components that draw their own spinner. They move onto `Spinner` right after it lands.

| File | Lines |
| --- | --- |
| [packages/shared-ui/src/components/ui/confirm-delete-dialog.tsx](../../../packages/shared-ui/src/components/ui/confirm-delete-dialog.tsx) | 78 |
| [packages/shared-ui/src/components/ui/file-drop-zone.tsx](../../../packages/shared-ui/src/components/ui/file-drop-zone.tsx) | 213 |
| [packages/shared-ui/src/components/ui/image-lightbox.tsx](../../../packages/shared-ui/src/components/ui/image-lightbox.tsx) | 258 |
| [packages/shared-ui/src/components/ui/mcp-elicitation-form.tsx](../../../packages/shared-ui/src/components/ui/mcp-elicitation-form.tsx) | 135 |
| [packages/shared-ui/src/components/ui/question-form.tsx](../../../packages/shared-ui/src/components/ui/question-form.tsx) | 1062 |
| [packages/shared-ui/src/components/ui/resource/detail-controls.tsx](../../../packages/shared-ui/src/components/ui/resource/detail-controls.tsx) | 67 |
| [packages/shared-ui/src/components/ui/resource/row.tsx](../../../packages/shared-ui/src/components/ui/resource/row.tsx) | 235 |
| [packages/shared-ui/src/components/ui/search-field.tsx](../../../packages/shared-ui/src/components/ui/search-field.tsx) | 99 |

### `css-spin-loop` — 3 lines in 3 files

Plugin CSS spin loops. Delete the class, its `@keyframes` and its reduced-motion rule with the glyphs that use it.

| File | Lines |
| --- | --- |
| [standalone-plugins/branch-tree/app.css](../../../standalone-plugins/branch-tree/app.css) | 198 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 124 |
| [standalone-plugins/project-actions/app.css](../../../standalone-plugins/project-actions/app.css) | 338 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | `Icon name="Spinner" (1531)` | Still spinner in the running import card. `Spinner size="md"`. |
| [standalone-plugins/tidy/ArchiveApproval.tsx](../../../standalone-plugins/tidy/ArchiveApproval.tsx) | `Status icon="Spinner" (232)` | Still spinner line "Checking chats…". `SpinnerLine size="md" delayed`. |
| [standalone-plugins/tidy/ArchiveApproval.tsx](../../../standalone-plugins/tidy/ArchiveApproval.tsx) | `Archive button (341)` | Still spinner in a busy button. `Spinner`, plus `aria-busy`. |
| [standalone-plugins/leftover-processes/components/panel.tsx](../../../standalone-plugins/leftover-processes/components/panel.tsx) | `Icon name="Loading" (614)` | Still spinner line "Checking what is still running…". `SpinnerLine size="md" delayed`. |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | `agent Button (1046)` | Still spinner in a busy icon button. `{busy ? <Spinner /> : <Icon name="Sparkles" … />}`. |
| [apps/app/src/components/ui/managed-preview-link.tsx](../../../apps/app/src/components/ui/managed-preview-link.tsx) | `Restart button (471)` | Still spinner while starting. `{starting ? <Spinner /> : <Icon name="RotateCcw" … />}`. |
| [standalone-plugins/chat-groups/app.tsx](../../../standalone-plugins/chat-groups/app.tsx) | `archive button (544)` | Still spinner while archiving. `Spinner`. |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | `WaitChip (1636)` | Still spinner: `waitingChip` (`lib/inbox.ts:663`) returns `icon: "Spinner"` while a wait condition is being checked, drawn at 11 px by `.ctf-wait-chip-icon`. `Spinner size="xs"` for the checking chip, the `Icon` for the retry chip. |

<!-- inventory:end -->
