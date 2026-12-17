# App parts to share

Plugin copies of six small app parts (overflow fades, split buttons, diff tallies, start truncation, error details, image lightboxes) and two colour swatch pickers move onto shared parts. Target: **Build first**, [five app parts moved to shared-ui, a new swatch picker and a wider SDK image preview](app-parts-to-share.md#build-first).

Each part below exists in `apps/app/src/components/ui` and is described in [App parts](../app-parts.md). Plugins cannot import app modules, so they draw their own. Every part waits for its own Build first step; the parts are independent, so move them one at a time. This family merges the earlier `overflow-fades`, `diff-tallies` and `swatch-pickers` families and the `split-buttons`, `start-truncation`, `error-details` and `image-lightboxes` rows of the App parts table.

| Part | App owner | Shared module after Build first | Lines found |
| --- | --- | --- | --- |
| Overflow fade | [`overflow-fade.tsx`](../../../apps/app/src/components/ui/overflow-fade.tsx) `OverflowFade` | `@omnyo/shared-ui/overflow-fade` | 12 |
| Split button | [`split-button.tsx`](../../../apps/app/src/components/ui/split-button.tsx) `SplitButton` | `@omnyo/shared-ui/split-button` | 2, plus 1 in shared-ui |
| Diff tally | [`diff-stats-tally.tsx`](../../../apps/app/src/components/ui/diff-stats-tally.tsx) `DiffStatsTally`, `DiffSizeBar` | `@omnyo/shared-ui/diff-stats-tally` | 3 |
| Start truncation | [`truncate-start.tsx`](../../../apps/app/src/components/ui/truncate-start.tsx) `TruncateStart` | `@omnyo/shared-ui/truncate-start` | 2 |
| Error detail | [`error-detail.tsx`](../../../apps/app/src/components/ui/error-detail.tsx) `ErrorDetail` | `@omnyo/shared-ui/error-detail` | 2, plus 2 raw `details` listed by hand at their `summary` |
| Colour swatch picker | none | `@omnyo/shared-ui/color-swatch-picker` (new) | 4: 2 pickers, each a group and its swatch radio |
| Image lightbox | [`image-lightbox.tsx`](../../../apps/app/src/components/ui/image-lightbox.tsx), reached by plugins only through the SDK's `experimental_ImagePreview` | the SDK component, widened | 5 by hand |

## Spot it

| Part | Real example | What it is |
| --- | --- | --- |
| Overflow fade | `plugins/workflows/src/app.tsx:286` `className="pointer-events-none absolute inset-x-0 top-0 z-10 h-6 bg-gradient-to-b from-background to-transparent"` | A gradient laid over a scroller's edge so content fades into the surface. Depths seen: 12, 24, 32, 64 and 80 px. Three fade into `popover/90` (`ThreadTableOfContents.tsx:860`, `:866`, `PluginBrowseControls.tsx:598`). Team Chat draws one with `before:` (`plugins/team-chat/app/depth.ts:16`). |
| Split button | `plugins/tasks/views/detail/threads.tsx:361` a filled `Button` with `rounded-r-none` and a `DropdownMenuTrigger` `Button` with `rounded-l-none border-l border-control-primary-foreground/25` | A main action and a chevron menu, glued by hand. Also `plugins/git/PullRequestCard.tsx:104` (outline, 24 px, and the main half is missing when merging is not allowed) and `ResourceCreateButton` in shared-ui (`resource/toolbar.tsx:959`). |
| Diff tally | `plugins/git/DiffTally.tsx:4` `+N` in `text-diff-added` and `−N` in `text-diff-removed` | Line counts of a change. Also `DiffNumbers` (`standalone-plugins/workspace-github/components/glyphs.tsx:117`, `text-success-foreground` and `text-destructive-text`) and `DiffBar` (`:93`, a proportional bar with `role="img"`). |
| Start truncation | `plugins/environment-git-worktree/app.tsx:514` `<span className="min-w-0 truncate text-left [direction:rtl]"><bdi dir="ltr">{worktree.path}</bdi></span>` | A path cut at its start so the end stays visible. Also `plugins/monaco-editor/components/FileToolbar.tsx:196` (`style={{ direction: "rtl", textAlign: "left" }}`). |
| Error detail | `apps/app/src/components/AppErrorBoundary.tsx:60` `<details className="mt-4">` with `Error details` and a `pre` | Raw failure text hidden behind a disclosure. Also `MachinesSettingsSection.tsx:254`, `UpdatePluginDialog.tsx:112` and `plugins/automations/workflow-run-history.tsx:231` ("Technical details" over a run's output). |
| Colour swatch picker | `plugins/tasks/views/manage/shared.tsx:45` `ColorSwatchPicker`: `role="radiogroup"` around 20 px `button role="radio"` squares with `ring-2 ring-ring ring-offset-2` when checked | Picking a colour from a palette. Also Canvas's island accent (`standalone-plugins/canvas/components/editor.tsx:294`, 26 px `.cnv-swatch`, 8 px radius). Neither moves focus with the arrow keys. |
| Image lightbox | `plugins/tasks/views/detail/attachments.tsx:94` `Lightbox`: a `fixed inset-0 z-50` `role="dialog"` (`:135`) with its own Escape listener, its own Close button (`:166`) and an `img` from `attachmentDownloadUrl` | A full-window image viewer, or the plugin's own thumbnail that opens one. Also `plugins/team-chat/app/LightboxImage.tsx:5` with its Download link (`:54`) and the thumbnail that opens it (`ChannelTimeline.tsx:647`), `plugins/browser-automation/app.tsx:414` (a `Dialog` around a screenshot), and Self-improvement's screenshot thumbnail, which grows in place (`standalone-plugins/self-improvement/app.tsx:487`, `aria-expanded`). |

## Recipe

Wait for the part's [Build first](#build-first) step. Then:

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { OverflowFade } from "@omnyo/shared-ui/overflow-fade";` (and the same for `split-button`, `diff-stats-tally`, `truncate-start`, `error-detail`, `color-swatch-picker`) |
| `plugins/*` | `import { OverflowFade } from "@/components/ui/overflow-fade";` |
| `standalone-plugins/*` in this repository | `import { OverflowFade } from "@omnyo/shared-ui/overflow-fade";` |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/overflow-fade.json`, then import from `@/components/ui/overflow-fade`. |
| Image preview, any plugin | `import { experimental_ImagePreview as ImagePreview } from "@omnyo/plugin-sdk/app";` |

### Overflow fade

```tsx
// Before: plugins/workflows/src/app.tsx:286 and :293
<div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-6 bg-gradient-to-b from-background to-transparent" />
<div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-6 bg-gradient-to-t from-background to-transparent" />

// After
<OverflowFade placement="above" inset />
<OverflowFade placement="below" inset />
```

| Hand-written | `OverflowFade` |
| --- | --- |
| `top-0 … bg-gradient-to-b from-<surface>` (solid at the top) | `placement="above" inset` |
| `bottom-0 … bg-gradient-to-t from-<surface>`, or `bg-gradient-to-b from-transparent to-<surface>` | `placement="below" inset` |
| A fade outside the box, touching it (`bottom-full`, `-top-*`) | `placement="above"` or `"below"` without `inset` |
| `h-2` / `h-6` / `h-24` | `size="sm"` / default / `size="lg"` |
| `h-16` | `size="md"` once Build first adds it |
| `h-3`, `h-8`, `h-20` | No step. Leave the fade as it is; see Open questions. |
| `from-background` / `from-sidebar` / `from-surface-raised-solid` | `tone` default / `"sidebar"` / `"surface-raised"` |
| `from-popover/90 via-popover/60` | `tone="popover"` (Build first) |
| `via-background/95` stop (`plugins/docs/app.tsx:1322`) | Drop it. |
| `pointer-events-none`, `absolute`, `inset-x-0`, `aria-hidden` | Drop them; the part sets them. Keep `relative` on the parent. |
| `z-10` | Keep in `className` only if content inside the scroller is layered above 0. |
| A `before:` pseudo-element fade (`plugins/team-chat/app/depth.ts:16`) | Render `<OverflowFade placement="above" />` as the first child of the docked element instead of the class string. This one is 12 px (`before:h-3`), so it waits with the other off-step fades. |

### Split button

```tsx
// Before: plugins/tasks/views/detail/threads.tsx:350
<div className={cn("flex min-w-0", className)}>
  <Hint label={current ? `Start a new agent chat on this task with the ${current.name} preset` : "Start a new agent chat on this task"}>
    <Button size="sm" disabled={dispatching || !current} className="h-7 min-w-0 flex-1 gap-1.5 rounded-r-none" onClick={() => { if (current) pickPreset(current); }}>
      <Icon name={dispatching ? "Loading" : "Play"} className={cn("size-3.5 shrink-0", dispatching && "animate-spin")} />
      <span className="truncate">{dispatching ? "Starting agent…" : current ? `Start ${current.name}` : "Start agent"}</span>
    </Button>
  </Hint>
  <DropdownMenu>
    <DropdownMenuTrigger asChild disabled={dispatching || !current}>
      <Button size="sm" aria-label="Choose which preset starts the agent" className="h-7 shrink-0 rounded-l-none border-l border-control-primary-foreground/25 px-1.5">
        <Icon name="ChevronDown" className="size-3.5" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align={align}>
      <DropdownMenuLabel>Start an agent with</DropdownMenuLabel>
      {(presets ?? []).map((preset) => <DropdownMenuItem key={preset.id} onSelect={() => pickPreset(preset)}>…name, model, check…</DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>
</div>

// After
<SplitButton
  variant="default"
  disabled={dispatching || !current}
  groupClassName={cn("flex min-w-0", className)}
  primaryClassName="min-w-0 flex-1 gap-1.5"
  primaryTooltip={current ? `Start a new agent chat on this task with the ${current.name} preset` : "Start a new agent chat on this task"}
  triggerLabel="Choose which preset starts the agent"
  primaryAction={{
    label: current ? `Start ${current.name}` : "Start agent",
    onSelect: () => { if (current) pickPreset(current); },
    content: (
      <>
        <Icon name={dispatching ? "Loading" : "Play"} className={cn("size-3.5 shrink-0", dispatching && "animate-spin")} />
        <span className="truncate">{dispatching ? "Starting agent…" : current ? `Start ${current.name}` : "Start agent"}</span>
      </>
    ),
  }}
  secondaryActions={(presets ?? []).map((preset) => ({
    label: preset.name,
    groupLabel: "Start an agent with",
    onSelect: () => pickPreset(preset),
    content: <>…name, model, check, as today…</>,
  }))}
/>
```

- `label` is the button's accessible name and the menu item's type-ahead text; `content` keeps today's icon, busy text and the model and check mark in each menu row.
- `primaryTooltip` takes the `Hint` text and replaces the `Hint`; it must be a string.
- `SplitButton` keys menu rows by `label`, so preset names must be unique, and its menu always opens with `align="end"`; the `align` prop of the site has no equivalent. Add it in Build first if a site needs `start`.
- Both halves are 28 px (`h-7`, 32 px on a coarse pointer, 36 px on a phone), the same as the site's `h-7`.

`PullRequestCard.tsx:104` is 24 px and hides its main half when the pull request cannot be merged. Wait for `size="xs"` and a `null` `primaryAction` in Build first; until then a lone chevron stays a plain `DropdownMenu`. `ResourceCreateButton` (`packages/shared-ui/src/components/ui/resource/toolbar.tsx:959`) uses `SplitButton` from inside shared-ui once it moves there.

### Diff tally

```tsx
// Before: plugins/git/DiffTally.tsx:4 (used as <DiffTally tally={tally} />)
// After
{tally.insertions + tally.deletions > 0 ? (
  <DiffStatsTally
    insertions={tally.insertions}
    deletions={tally.deletions}
    hideZero
    title={tally.complete ? undefined : "Some files have no line counts"}
    className="shrink-0"
  />
) : null}
```

- `DiffNumbers` becomes `DiffStatsTally`; its colours change from `text-success-foreground` and `text-destructive-text` to the diff tokens.
- Keep `DiffBar` for now. Replacing it with `DiffSizeBar` changes the look from a proportional bar to five `aria-hidden` squares; see Open questions.
- The minus sign becomes the shared ASCII `-`. Update tests that expect `−`, such as `plugins/git/app.test.tsx:115` and `:121`.

### Start truncation

```tsx
// Before: plugins/environment-git-worktree/app.tsx:514
<span className="min-w-0 truncate text-left [direction:rtl]">
  <bdi dir="ltr">{worktree.path}</bdi>
</span>

// After
<TruncateStart className="min-w-0">{worktree.path}</TruncateStart>
```

Drop the `bdi`, `dir`, `[direction:rtl]` and `text-left`; `TruncateStart` isolates the string itself. `children` must be a string. In `FileToolbar.tsx:196`, remove `style` from the `button` and put `TruncateStart` inside it.

### Error detail

```tsx
// Before: apps/app/src/components/AppErrorBoundary.tsx:60
<details className="mt-4">
  <summary className="cursor-pointer text-sm text-muted-foreground">Error details</summary>
  <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border p-3 text-xs">
    {formatErrorDetails(error)}
  </pre>
</details>

// After
<ErrorDetail text={formatErrorDetails(error)} className="mt-4" />
```

The text is always visible, 160 px tall at most with its own scroll, with a copy button. `MachineErrorDetails` (`MachinesSettingsSection.tsx:230`) and the "Technical details" `DetailsDisclosure` in `UpdatePluginDialog.tsx:110` become the same. Leave the "Technical details" fold in `workflow-run-history.tsx:221` as it is for now; see Open questions. If it moves, pass `copyLabel="Copy output"`, since the text is a run's output rather than an error.

### Colour swatch picker

```tsx
// Before: plugins/tasks/views/manage/shared.tsx:45, used as <ColorSwatchPicker value={color} onChange={setColor} />
// After: delete the local component and import the shared one
<ColorSwatchPicker
  label="Color"
  value={color}
  onValueChange={setColor}
  options={COLOR_PALETTE.map((swatch) => ({ value: swatch.value, label: swatch.label, color: swatch.value }))}
/>
```

Canvas: pass the accent colours the plugin already declares (`--cnv-accent-blue` and the rest in `standalone-plugins/canvas/app.css:962`; neutral is drawn with `color-mix` in `editor.css:651`), with `size="lg"`, then delete `.cnv-swatch` from `editor.css`:

```tsx
const accentColor = (value: IslandAccent) =>
  value === "neutral"
    ? "color-mix(in oklab, var(--foreground) 22%, var(--card))"
    : `var(--cnv-accent-${value})`;

<ColorSwatchPicker
  label="Island accent"
  size="lg"
  value={accent}
  onValueChange={(value) => setAccent(value as IslandAccent)}
  options={islandAccents.map((value) => ({ value, label: accentNames[value], color: accentColor(value) }))}
/>
```

Keyboard changes with the move: the group takes one Tab stop and the arrow keys move the choice, where each swatch used to be its own stop. Existing tests click a swatch by role and name (`standalone-plugins/canvas/tests/islands-ui.test.tsx:333`, `getByRole("radio", { name: "Teal" })`); Radix `RadioGroupItem` keeps `role="radio"` and the name, so they pass unchanged. No Tasks test touches the swatches.

### Image lightbox

Blocked until the SDK preview takes what the plugins have (Build first). `experimental_ImagePreview` draws its own thumbnail button (an `img` up to 256 px tall) and opens the app's `ImageLightbox` from it, so it replaces the thumbnail that opens the viewer as well as the viewer. Then:

```tsx
// After: the image attachment button in plugins/team-chat/app/ChannelTimeline.tsx:647
<ImagePreview src={img.downloadUrl} alt={img.fileName} title={img.fileName} mimeType={img.mime as "image/png" | "image/jpeg" | "image/webp"} />
```

- Render it only when `img.mime` is PNG, JPEG or WebP; `mime` is a free string, and the host shows "Image preview is unavailable" for anything else.
- Delete `LightboxImage`, the `lightboxImage` state and the `Dialog` around it in `ChannelTimeline.tsx:1450` and `ThreadPane.tsx`. Team Chat's dialog is already the shared `Dialog`; what goes is the plugin's own thumbnail and viewer.
- The download link under the image (`LightboxImage.tsx:53`) has no place in the preview; keep a download action next to the attachment.
- Tasks (`attachments.tsx:94`): delete `Lightbox`, its `fixed inset-0 z-50` overlay (`:135`), its Close button (`:166`) and its `keydown` Escape listener. Browser automation (`app.tsx:414`): delete `LightboxBody` and its `Dialog`.
- Self-improvement (`standalone-plugins/self-improvement/app.tsx:487`): the button that toggles `aria-expanded` to enlarge the screenshot in place becomes `<ImagePreview src={shot.url} alt="Selected element" mimeType="image/png" />`, and its `[aria-expanded="true"] img` rule in the plugin CSS goes. `shot.url` is a PNG `data:` URL: wait for the SDK to take one, or pass a `blob:` URL made from it (`URL.createObjectURL`, revoked when the note goes).

### When the target lacks something

Each missing size, tone or prop is listed in Build first. For anything else, add it to the shared part first in its own commit, with its catalog example, then migrate, as the [playbook](README.md#when-the-target-is-missing-something) says.

## Leave alone

| Sites | Why |
| --- | --- |
| Mask fades (`[mask-image:linear-gradient(…)]` and `mask-image:` in plugin CSS): 17 lines in 12 files, such as `apps/app/src/components/pickers/ProjectSelector.tsx:301`, `standalone-plugins/chat-topics/app.css:234` | They fade the content itself, so they work on any surface. `OverflowFade` paints a colour. Wait for a mask mode; see Open questions. |
| `apps/app/src/components/promptbox/banner/prompt-banner-actions.tsx:28`, `apps/app/src/components/thread/timeline/conversation-message-overflow.tsx:221` | Fades under a control, not at a scroll edge ([App parts](../app-parts.md#overflow-fade)). |
| `standalone-plugins/stats/app.css:141` | A decorative grid fade. |
| `apps/app/src/components/promptbox/ComposerSendMenu.tsx:143` | The send pill; its chevron grows in and out. |
| `apps/app/src/components/git-diff/GitDiffCardHeader.tsx:61` | Tallies bytes, not lines. |
| `standalone-plugins/canvas/components/editor.tsx:312` (island surface), `plugins/theme-preview/theme-picker.tsx` | A segmented choice ([Segmented controls](segmented-controls.md)) and theme previews, not colour swatches. |
| `LiveInspector.tsx:314` "Technical details" | A key and value section, not error text. [Section headers](section-headers.md). |
| Other `<details>` and `Collapsible` folds | [Section headers](section-headers.md). Its `native-details` rule skips the two `details` this page counts. |
| Closeable tabs (`TabPill`, `PaneTabStrip`) | Their own family, [Closeable tabs](closeable-tabs.md). |
| The app's own image thumbnails (`apps/app/src/components/git-diff/GitDiffCardBody.tsx:792`, `secondary-panel/FilePreview.tsx:1281`, `thread/timeline/TimelineRowDetails.tsx:126`) and the host's `PluginImagePreview` thumbnail (`apps/app/src/components/plugin/PluginImagePreview.tsx:29`) | They already open the app's `ImageLightbox`; `PluginImagePreview` is the host side of `experimental_ImagePreview`, the target itself. Listed as left alone. |
| `plugins/automations/workflow-panel.tsx:1475` "Technical details" | An execution digest and the bindings of a workflow copy, not failure text. The `hidden-error-details` rule excludes the file; the `details` is counted under [Section headers](section-headers.md). |
| `apps/app/src/views/thread-detail/thread-header-menu-items.ts:39` | A `+N −N` string inside a menu item label, not a tally element. |
| [`standalone-plugins/workspace-github/workbench.css:101`](../../../standalone-plugins/workspace-github/workbench.css) (`.wgh-diff-track`) | The track of `DiffBar` ([`glyphs.tsx:106`](../../../standalone-plugins/workspace-github/components/glyphs.tsx)). It goes with `DiffBar`; while `DiffBar` stays (see [Open questions](#open-questions)), keep it. |
| [`plugins/monaco-editor/components/FileTreePanel.tsx:291`](../../../plugins/monaco-editor/components/FileTreePanel.tsx) (file tree divider) | Copies `SplitResizeDivider`'s look: a 1 px `role="separator"` (`bg-border`, where the app's uses `bg-border-seam`), `bg-ring/40` on hover and while dragging (`:307`), and a 12 px hit area (`:311`). `SplitResizeDivider` stays in the app ([App parts](../app-parts.md)), so there is nothing to import yet. |

## Check your work

1. Run the tests next to what you changed, through the build queue. For example:
   - `pnpm run queue:run -- --label app-parts -- pnpm --filter @omnyo/app exec vitest run src/components/ui/split-button.test.tsx src/components/ui/diff-stats-tally.test.ts`
   - `pnpm run queue:run -- --label app-parts -- pnpm --dir plugins/tasks exec vitest run views/detail/threads.test.tsx views/detail/attachments.test.tsx`
   - `pnpm run queue:run -- --label app-parts -- pnpm --dir plugins/git exec vitest run app.test.tsx`
   - The same for `plugins/workflows` (`src/app.test.tsx`), `plugins/docs`, `plugins/inline-vis`, `plugins/environment-git-worktree`, `plugins/monaco-editor`, `plugins/team-chat` (`test/app.test.tsx`), `plugins/browser-automation`, `standalone-plugins/canvas` (`tests/editor.test.tsx`) and `standalone-plugins/workspace-github` (`tests/app.test.tsx`).
2. Search those tests for text the shared parts change: the minus sign (`−` and `-`), "Error details", "Technical details", `role="radio"` and `aria-checked`.
3. Open each part's catalog page (`pnpm --filter @omnyo/app storybook`) once Build first adds it.
4. Light and dark: fades must end in the surface they sit on, with no band; swatches keep a visible edge on a matching background.
5. Coarse pointer: split-button halves are 32 px (36 px on a phone); swatches have a 44 px hit area.
6. Forced colours (DevTools → Rendering → `forced-colors: active`): no fade leaves a solid band over text, split-button halves keep their borders, the checked swatch shows a `Highlight` ring.
7. Keyboard: the swatch picker takes one Tab stop and the arrow keys move the choice; the split button's chevron opens the menu with Return or Space; the lightbox closes with Escape and returns focus.
8. Rerun `node scripts/design-system-inventory.mjs` and commit the smaller inventory.

## Build first

Each move follows the steps in [App parts](../app-parts.md#parts-that-should-move-to-shared-ui): the file goes to `packages/shared-ui/src/components/ui/`, an `exports` entry in `packages/shared-ui/package.json`, a catalog entry in `apps/app/.ladle/catalog/manifest.ts`, a `uiItems` entry in `packages/plugin-registry/registry.json` and a regenerated `r/<module>.json`. Leave an app wrapper only where the app adds data.

### `overflow-fade`

Move as it is, then add what the copies need:

| Prop | Type | Default | Change | Comes from |
| --- | --- | --- | --- | --- |
| `placement` | `"above" \| "below" \| "left" \| "right"` | required | none | |
| `tone` | `"background" \| "sidebar" \| "surface-raised" \| "popover"` | `"background"` | Add `popover` (`--popover`) | 3 app fades into `popover/90` |
| `size` | `"sm" \| "default" \| "md" \| "lg"` | `"default"` | Add `md`, 64 px (`h-16`) | `inline-vis/app.tsx:335`, `workspace-github/components/inspector.tsx:327` |
| `inset` | `boolean` | `false` | none | |
| `className` | `string` | none | none | |

Sizes: `sm` 8 px, `default` 24 px, `md` 64 px, `lg` 96 px. It stays `aria-hidden` and `pointer-events-none`. Catalog: `component("Panels", "overflow-fade", "Overflow fade", "Fade a scroller's edge into its surface.")`; the existing `overflow-fade.stories.tsx` becomes the page.

### `split-button`

Move with the API in [App parts](../app-parts.md#split-button) (`command` dropped, `variant` added, `primaryButtonProps` for the app's command attribute), plus:

| Prop | Type | Default | Effect | Comes from |
| --- | --- | --- | --- | --- |
| `variant` | `"outline" \| "default"` | `"outline"` | `default` draws both halves filled, with a `border-control-primary-foreground/25` seam | `threads.tsx:361`, `ResourceCreateButton` |
| `size` | `"xs" \| "sm"` | `"sm"` | `xs` is 24 px, as in `PullRequestCard` (`h-6 px-2 text-xs`) | `PullRequestCard.tsx:33` |
| `primaryAction` | `SplitButtonAction \| null` | required | `null` draws the chevron alone with full rounding | `PullRequestCard.tsx:98` |

Catalog: the existing `split-button.stories.tsx` becomes `component("Actions", "split-button", "Split button", "Offer one main action and its alternatives.")`.

### `diff-stats-tally`

Move with the API in [App parts](../app-parts.md#diff-tally-and-size-bar), with its own `Intl.NumberFormat("en-US")` in place of `@omnyo/thread-view`, plus: other `span` attributes (`title`) pass through to the outer `span`; `hideZero` with both sides 0 renders nothing. Catalog: `component("Media", "diff-stats-tally", "Diff tally", "Show how many lines a change adds and removes.")`.

### `truncate-start`

Move as it is. Catalog: `component("Media", "truncate-start", "Start truncation", "Cut a long path at its start.")`.

### `error-detail`

Move after `CopyIconButton` exists ([Copy buttons](copy-buttons.md)), with `onCopyText` as in [App parts](../app-parts.md#error-detail); the app keeps a wrapper that supplies it. Replace `text-foreground/85` with `text-foreground` and `border-border/70` with `border-border-hairline`. Catalog: `component("Notices", "error-detail", "Error detail", "Show the raw text of a failure so people can copy it.")`.

### `color-swatch-picker` (new)

No owner exists. Build it on Radix `RadioGroup` (as [`radio-group.tsx`](../../../packages/shared-ui/src/components/ui/radio-group.tsx) is) so arrow keys and one Tab stop come for free.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `options` | `{ value: string; label: string; color: string }[]` | required | One swatch each; `label` is its name and tooltip, `color` any CSS colour |
| `value` | `string` | none | The checked swatch |
| `onValueChange` | `(value: string) => void` | none | Called with the chosen `value` |
| `label` | `string` | required | `aria-label` of the group |
| `size` | `"sm" \| "lg"` | `"sm"` | `sm` 20 px squares with a 6 px radius (Tasks); `lg` 26 px with an 8 px radius (Canvas) |
| `disabled` | `boolean` | `false` | Disables every swatch |
| `className` | `string` | none | On the group, merged last |

- Look: a 1 px inner edge of `--foreground` at 12% (`box-shadow: inset 0 0 0 1px`, as `.cnv-swatch` has), so a swatch that matches its background still shows; checked swatch gets a 2 px `--ring` ring 2 px outside a gap in the surface colour; swatches 6 px apart, wrapping.
- Touch: a 44 px hit area through `after:` on a coarse pointer, as `RadioGroupItem` does.
- Keyboard: one Tab stop; arrow keys move and choose; focus shows `FOCUS_RING_CLASS`.
- Forced colours: the swatch fill is kept with `forced-color-adjust: none`; the checked ring shows as `Highlight`.
- Each swatch has a `Tooltip` with its `label`, not a `title`.
- Tokens: `--ring`, `--background`, `--radius` (`rounded-md`, `rounded-lg`).
- Catalog: `component("Pickers", "color-swatch-picker", "Colour swatch picker", "Pick a colour from a short palette.")`, showing both sizes, a checked swatch, a light swatch on a light surface and disabled.

### Image preview in the SDK

The app's `ImageLightbox` already reaches plugins as `experimental_ImagePreview` ([`app-contract.ts:4350`](../../../packages/plugin-sdk/src/app-contract.ts)). Today it takes one image whose `src` must be a `blob:` URL from the app's own origin ([`PluginImagePreview.tsx`](../../../apps/app/src/components/plugin/PluginImagePreview.tsx)) and a `mimeType` of PNG, JPEG or WebP. The three copies need:

| Need | Copies | Today |
| --- | --- | --- |
| A plugin download URL as `src` | Tasks (`attachmentDownloadUrl`), Team Chat (`downloadUrl`) | Only `blob:` URLs |
| A `data:` URL as `src` | Browser automation (base64 screenshot frames), Self-improvement (the captured PNG) | Only `blob:` URLs |
| A list with previous and next | Tasks attachments | One image |
| Open from a trigger the plugin draws | Team Chat (a thumbnail with `srcSet`, a context menu and prefetch on hover, `ChannelTimeline.tsx:647`), Tasks (a 144 × 96 px cover thumbnail with a file name overlay and a context menu, `attachments.tsx:324`) | The preview always draws its own `max-h-64` thumbnail button |

This is an SDK change: decide it with the SDK owners, then widen `ExperimentalImagePreviewProps` and the host check together.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "hand-made-overflow-fades",
      "pattern": "(?=[^\"'`]*\\bpointer-events-none\\b)(?=[^\"'`]*\\babsolute\\b)[^\"'`]*\\bbg-gradient-to-[tblr]\\b",
      "flags": "",
      "fileTypes": ["tsx", "ts"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/ui/overflow-fade.tsx",
        "apps/app/src/components/promptbox/banner/prompt-banner-actions.tsx"
      ],
      "note": "A gradient laid over a scroller's edge. Becomes OverflowFade with placement, tone and size."
    },
    {
      "id": "hand-made-split-buttons",
      "pattern": "\\brounded-r-none\\b",
      "flags": "",
      "fileTypes": ["tsx", "ts"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/ui/split-button.tsx",
        "apps/app/src/components/promptbox/ComposerSendMenu.tsx"
      ],
      "note": "The main half of a hand-glued split button. Becomes SplitButton."
    },
    {
      "id": "local-diff-tallies",
      "pattern": "^\\s*(?:export\\s+)?function\\s+(?:DiffTally|DiffNumbers|DiffBar)\\s*\\(",
      "flags": "",
      "fileTypes": ["tsx", "ts"],
      "exclude": ["packages/plugin-registry", "apps/app/src/components/ui/diff-stats-tally.tsx"],
      "note": "A plugin's own diff tally or bar. Becomes DiffStatsTally or DiffSizeBar."
    },
    {
      "id": "hand-made-start-truncation",
      "pattern": "\\[direction:rtl\\]|dir=\"rtl\"|direction:\\s*[\"']?rtl",
      "flags": "",
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/ui/truncate-start.tsx"
      ],
      "note": "Right-to-left direction used to cut a path at its start. Becomes TruncateStart."
    },
    {
      "id": "hidden-error-details",
      "pattern": "^\\s*(?:Error|Technical) details\\s*$|summary=\"(?:Error|Technical) details\"",
      "flags": "",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/automations/workflow-panel.tsx",
        "apps/app/src/components/AppErrorBoundary.tsx",
        "plugins/automations/workflow-run-history.tsx"
      ],
      "note": "Raw failure text behind an Error details or Technical details disclosure. Becomes an always-visible ErrorDetail. The two raw `<details>` (`AppErrorBoundary.tsx`, `workflow-run-history.tsx`) are listed by hand at their `summary` instead, so each counts once."
    },
    {
      "id": "swatch-radio-groups",
      "tag": "div|button",
      "pattern": "\\brole=\"radiogroup\"[^>]*\\baria-label=\"[^\"]*(?:[Cc]olou?r|[Aa]ccent)|aria-checked=\\{[^}]*\\b(?:swatch|accent|colou?r)\\b",
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "A hand-made colour swatch picker: the radiogroup and its swatch radios. Becomes ColorSwatchPicker."
    },
    {
      "id": "app-lightbox-thumbnails",
      "tag": "button",
      "pattern": "\\bcursor-zoom-in\\b",
      "paths": [
        "apps/app/src/components/git-diff/GitDiffCardBody.tsx",
        "apps/app/src/components/secondary-panel/FilePreview.tsx",
        "apps/app/src/components/thread/timeline/TimelineRowDetails.tsx"
      ],
      "leave": true,
      "note": "The app's own image thumbnails: the image is the button (cursor-zoom-in) and it opens the app's ImageLightbox directly. The Image lightbox part moves plugin copies onto that lightbox; there is nothing here to replace."
    }
  ],
  "sites": [
    {
      "file": "apps/app/src/components/ui/overflow-fade.tsx",
      "symbol": "OverflowFade",
      "note": "Owner. Move to shared-ui and add the popover tone and the 64 px md size."
    },
    {
      "file": "apps/app/src/components/ui/split-button.tsx",
      "symbol": "SplitButton (main half and chevron)",
      "lines": [99, 120],
      "note": "Owner. Move to shared-ui without the command prop, with variant, size and an optional primaryAction."
    },
    {
      "file": "apps/app/src/components/ui/diff-stats-tally.tsx",
      "symbol": "DiffStatsTally, DiffSizeBar, getDiffSizeBarBlocks",
      "note": "Owner. Move to shared-ui with its own en-US number format."
    },
    {
      "file": "apps/app/src/components/ui/truncate-start.tsx",
      "symbol": "TruncateStart",
      "note": "Owner. Move to shared-ui as it is."
    },
    {
      "file": "apps/app/src/components/ui/error-detail.tsx",
      "symbol": "ErrorDetail",
      "note": "Owner. Move to shared-ui after CopyIconButton exists; drop the opacity modifiers."
    },
    {
      "file": "packages/shared-ui/src/components/ui/resource/toolbar.tsx",
      "symbol": "ResourceCreateButton (line 959)",
      "note": "A filled split button glued by hand inside shared-ui. Use SplitButton variant=\"default\" once it moves."
    },
    {
      "file": "plugins/tasks/views/detail/attachments.tsx",
      "symbol": "Lightbox (from line 94): its role=dialog layer and its Close button",
      "lines": [135, 166],
      "note": "Own fixed dialog with an Escape listener and its own Close button. Becomes experimental_ImagePreview once it takes download URLs and a list; ImageLightbox brings its own close control."
    },
    {
      "file": "plugins/team-chat/app/LightboxImage.tsx",
      "symbol": "LightboxImage (from line 5) and its Download link",
      "lines": [54],
      "note": "Becomes experimental_ImagePreview once it takes download URLs. The Download link under the image goes with it; keep a download action next to the attachment."
    },
    {
      "file": "plugins/team-chat/app/ChannelTimeline.tsx",
      "symbol": "image attachment thumbnail (button)",
      "lines": [647],
      "note": "The plugin's own thumbnail that opens LightboxImage. experimental_ImagePreview draws the thumbnail button itself, once it takes download URLs and a plugin-drawn trigger (Build first)."
    },
    {
      "file": "standalone-plugins/self-improvement/app.tsx",
      "symbol": "ScreenshotPreview thumbnail (button)",
      "lines": [487],
      "note": "Enlarges the captured screenshot in place (aria-expanded). experimental_ImagePreview draws the thumbnail and opens the app's lightbox. The capture is a PNG data: URL, so it waits for the SDK preview to take one (Build first), or passes a blob: URL made from it."
    },
    {
      "file": "apps/app/src/components/AppErrorBoundary.tsx",
      "symbol": "Error details summary",
      "lines": [61],
      "note": "The details and summary pair (60 to 67) becomes an always-visible ErrorDetail. Listed here, at the summary, instead of by the hidden-error-details rule, which skips this file."
    },
    {
      "file": "plugins/automations/workflow-run-history.tsx",
      "symbol": "Technical details summary",
      "lines": [222],
      "note": "The fold over a run's output (221 to 236). Listed here, at the summary, instead of by the hidden-error-details rule, which skips this file. Stays until the open question on run output is answered; then ErrorDetail with copyLabel=\"Copy output\"."
    },
    {
      "file": "apps/app/src/components/plugin/PluginImagePreview.tsx",
      "symbol": "PluginImagePreview thumbnail (button)",
      "lines": [29],
      "leave": true,
      "note": "The host side of the SDK's experimental_ImagePreview, the target plugin copies move onto. Its thumbnail button is unstyled on purpose (the caller's className) and opens ImageLightbox."
    },
    {
      "file": "plugins/browser-automation/app.tsx",
      "symbol": "LightboxBody (line 414)",
      "note": "A Dialog around a base64 screenshot. Becomes experimental_ImagePreview once it takes data: URLs."
    }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**25 matching lines in 19 files** (app 7 · plugins 13 · standalone plugins 5), plus 13 listed by hand.

### `hand-made-overflow-fades` — 12 lines in 9 files

A gradient laid over a scroller's edge. Becomes OverflowFade with placement, tone and size.

| File | Lines |
| --- | --- |
| [apps/app/src/components/plugin/management/PluginBrowseControls.tsx](../../../apps/app/src/components/plugin/management/PluginBrowseControls.tsx) | 598 |
| [apps/app/src/components/thread/timeline/TimelineDetailScroll.tsx](../../../apps/app/src/components/thread/timeline/TimelineDetailScroll.tsx) | 91, 98 |
| [apps/app/src/components/thread/toc/ThreadTableOfContents.tsx](../../../apps/app/src/components/thread/toc/ThreadTableOfContents.tsx) | 860, 866 |
| [plugins/automations/detail-view.tsx](../../../plugins/automations/detail-view.tsx) | 252 |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 1322 |
| [plugins/inline-vis/app.tsx](../../../plugins/inline-vis/app.tsx) | 335 |
| [plugins/team-chat/app/depth.ts](../../../plugins/team-chat/app/depth.ts) | 16 |
| [plugins/workflows/src/app.tsx](../../../plugins/workflows/src/app.tsx) | 286, 293 |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | 327 |

### `hand-made-split-buttons` — 2 lines in 2 files

The main half of a hand-glued split button. Becomes SplitButton.

| File | Lines |
| --- | --- |
| [plugins/git/PullRequestCard.tsx](../../../plugins/git/PullRequestCard.tsx) | 104 |
| [plugins/tasks/views/detail/threads.tsx](../../../plugins/tasks/views/detail/threads.tsx) | 361 |

### `local-diff-tallies` — 3 lines in 2 files

A plugin's own diff tally or bar. Becomes DiffStatsTally or DiffSizeBar.

| File | Lines |
| --- | --- |
| [plugins/git/DiffTally.tsx](../../../plugins/git/DiffTally.tsx) | 4 |
| [standalone-plugins/workspace-github/components/glyphs.tsx](../../../standalone-plugins/workspace-github/components/glyphs.tsx) | 93, 117 |

### `hand-made-start-truncation` — 2 lines in 2 files

Right-to-left direction used to cut a path at its start. Becomes TruncateStart.

| File | Lines |
| --- | --- |
| [plugins/environment-git-worktree/app.tsx](../../../plugins/environment-git-worktree/app.tsx) | 514 |
| [plugins/monaco-editor/components/FileToolbar.tsx](../../../plugins/monaco-editor/components/FileToolbar.tsx) | 196 |

### `hidden-error-details` — 2 lines in 2 files

Raw failure text behind an Error details or Technical details disclosure. Becomes an always-visible ErrorDetail. The two raw `<details>` (`AppErrorBoundary.tsx`, `workflow-run-history.tsx`) are listed by hand at their `summary` instead, so each counts once.

| File | Lines |
| --- | --- |
| [apps/app/src/components/plugin/management/UpdatePluginDialog.tsx](../../../apps/app/src/components/plugin/management/UpdatePluginDialog.tsx) | 112 |
| [apps/app/src/components/settings/MachinesSettingsSection.tsx](../../../apps/app/src/components/settings/MachinesSettingsSection.tsx) | 254 |

### `swatch-radio-groups` — 4 elements in 2 files

A hand-made colour swatch picker: the radiogroup and its swatch radios. Becomes ColorSwatchPicker.

| File | Lines |
| --- | --- |
| [plugins/tasks/views/manage/shared.tsx](../../../plugins/tasks/views/manage/shared.tsx) | 53, 59 |
| [standalone-plugins/canvas/components/editor.tsx](../../../standalone-plugins/canvas/components/editor.tsx) | 294, 296 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/ui/overflow-fade.tsx](../../../apps/app/src/components/ui/overflow-fade.tsx) | `OverflowFade` | Owner. Move to shared-ui and add the popover tone and the 64 px md size. |
| [apps/app/src/components/ui/split-button.tsx](../../../apps/app/src/components/ui/split-button.tsx) | `SplitButton (main half and chevron)`, lines 99, 120 | Owner. Move to shared-ui without the command prop, with variant, size and an optional primaryAction. |
| [apps/app/src/components/ui/diff-stats-tally.tsx](../../../apps/app/src/components/ui/diff-stats-tally.tsx) | `DiffStatsTally, DiffSizeBar, getDiffSizeBarBlocks` | Owner. Move to shared-ui with its own en-US number format. |
| [apps/app/src/components/ui/truncate-start.tsx](../../../apps/app/src/components/ui/truncate-start.tsx) | `TruncateStart` | Owner. Move to shared-ui as it is. |
| [apps/app/src/components/ui/error-detail.tsx](../../../apps/app/src/components/ui/error-detail.tsx) | `ErrorDetail` | Owner. Move to shared-ui after CopyIconButton exists; drop the opacity modifiers. |
| [packages/shared-ui/src/components/ui/resource/toolbar.tsx](../../../packages/shared-ui/src/components/ui/resource/toolbar.tsx) | `ResourceCreateButton (line 959)` | A filled split button glued by hand inside shared-ui. Use SplitButton variant="default" once it moves. |
| [plugins/tasks/views/detail/attachments.tsx](../../../plugins/tasks/views/detail/attachments.tsx) | `Lightbox (from line 94): its role=dialog layer and its Close button`, lines 135, 166 | Own fixed dialog with an Escape listener and its own Close button. Becomes experimental_ImagePreview once it takes download URLs and a list; ImageLightbox brings its own close control. |
| [plugins/team-chat/app/LightboxImage.tsx](../../../plugins/team-chat/app/LightboxImage.tsx) | `LightboxImage (from line 5) and its Download link`, lines 54 | Becomes experimental_ImagePreview once it takes download URLs. The Download link under the image goes with it; keep a download action next to the attachment. |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | `image attachment thumbnail (button)`, lines 647 | The plugin's own thumbnail that opens LightboxImage. experimental_ImagePreview draws the thumbnail button itself, once it takes download URLs and a plugin-drawn trigger (Build first). |
| [standalone-plugins/self-improvement/app.tsx](../../../standalone-plugins/self-improvement/app.tsx) | `ScreenshotPreview thumbnail (button)`, lines 487 | Enlarges the captured screenshot in place (aria-expanded). experimental_ImagePreview draws the thumbnail and opens the app's lightbox. The capture is a PNG data: URL, so it waits for the SDK preview to take one (Build first), or passes a blob: URL made from it. |
| [apps/app/src/components/AppErrorBoundary.tsx](../../../apps/app/src/components/AppErrorBoundary.tsx) | `Error details summary`, lines 61 | The details and summary pair (60 to 67) becomes an always-visible ErrorDetail. Listed here, at the summary, instead of by the hidden-error-details rule, which skips this file. |
| [plugins/automations/workflow-run-history.tsx](../../../plugins/automations/workflow-run-history.tsx) | `Technical details summary`, lines 222 | The fold over a run's output (221 to 236). Listed here, at the summary, instead of by the hidden-error-details rule, which skips this file. Stays until the open question on run output is answered; then ErrorDetail with copyLabel="Copy output". |
| [plugins/browser-automation/app.tsx](../../../plugins/browser-automation/app.tsx) | `LightboxBody (line 414)` | A Dialog around a base64 screenshot. Becomes experimental_ImagePreview once it takes data: URLs. |

## Left alone on purpose

3 more sites match this family but stay as they are, for the reason in each rule, plus 1 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `app-lightbox-thumbnails` — 3 elements in 3 files

The app's own image thumbnails: the image is the button (cursor-zoom-in) and it opens the app's ImageLightbox directly. The Image lightbox part moves plugin copies onto that lightbox; there is nothing here to replace.

| File | Lines |
| --- | --- |
| [apps/app/src/components/git-diff/GitDiffCardBody.tsx](../../../apps/app/src/components/git-diff/GitDiffCardBody.tsx) | 792 |
| [apps/app/src/components/secondary-panel/FilePreview.tsx](../../../apps/app/src/components/secondary-panel/FilePreview.tsx) | 1281 |
| [apps/app/src/components/thread/timeline/TimelineRowDetails.tsx](../../../apps/app/src/components/thread/timeline/TimelineRowDetails.tsx) | 126 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/plugin/PluginImagePreview.tsx](../../../apps/app/src/components/plugin/PluginImagePreview.tsx) | `PluginImagePreview thumbnail (button)`, lines 29 | The host side of the SDK's experimental_ImagePreview, the target plugin copies move onto. Its thumbnail button is unstyled on purpose (the caller's className) and opens ImageLightbox. |

<!-- inventory:end -->

## Open questions

- **Owner:** Mask fades (17 lines) fade the content itself, so they work on any surface; `OverflowFade` paints a colour (`overflow-fade.tsx:62`) and needs a known one. Give `OverflowFade` a mask mode, or give mask fades their own owner? **Until decided:** leave every mask fade as it is (Leave alone).
- **Owner:** `OverflowFade` has no 12, 32 or 80 px step (`overflow-fade.tsx:7`); Build first adds only 64 px. Moving the Team Chat composer dock (12 px, `plugins/team-chat/app/depth.ts:16`), the table of contents (32 px, `ThreadTableOfContents.tsx:860`) and `plugins/docs/app.tsx:1322` (80 px) to the nearest step changes how they look. **Until decided:** migrate only fades of 8, 24 or 96 px (64 px once `md` exists) and leave the 12, 32 and 80 px fades hand-written.
- A diff tally's minus sign differs: `DiffStatsTally` draws ASCII `-` (`diff-stats-tally.tsx:27`), while `plugins/git/DiffTally.tsx:26` and `standalone-plugins/workspace-github/components/glyphs.tsx:121` draw U+2212 `−`. [App parts](../app-parts.md#open-questions) asks the same. **Until decided:** use `DiffStatsTally` as it is and change the tests that expect `−` (`plugins/git/app.test.tsx:115`, `:121`).
- **Owner:** `DiffSizeBar` (five squares, `diff-stats-tally.tsx:56`) would replace Workspace GitHub's proportional `DiffBar` (`glyphs.tsx:93`), whose length grows with the change. Is the five-square look wanted there? **Until decided:** move `DiffNumbers` to `DiffStatsTally` and keep `DiffBar`.
- **Owner:** `workflow-run-history.tsx:221` folds a run's output, not only errors, behind "Technical details". Should every run show its output, as `ErrorDetail` would? **Until decided:** leave that fold as it is and migrate only the other three error-detail sites.
- **Owner:** `experimental_ImagePreview` takes one same-origin `blob:` image (`packages/plugin-sdk/src/app-contract.ts:4350`). Widening it to plugin download URLs, `data:` URLs and a gallery changes the public SDK. **Until decided:** keep the three plugin lightboxes as they are.
