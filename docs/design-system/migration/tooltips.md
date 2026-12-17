# Tooltips

Native `title` hints on controls, hand-built hover bubbles and restyled tooltips move onto the shared Tooltip. Target: [Tooltip](../components/tooltip.md).

The browser's `title` tooltip ignores the app's 700 ms delay and 500 ms skip window, does not follow the theme, never shows on keyboard focus or touch, and when the control also has `aria-label` a screen reader may read the words twice. `apps/app/src` bans it with two lint rules (`omnyo/no-native-title-with-aria-label`, `omnyo/no-native-title-on-button` in `scripts/oxlint-plugin.mjs`, turned on in `.oxlintrc.json` for `apps/app/src/**` only), so almost every site left is in a plugin. `Button` already leaves `title` out of its props.

Ownership with other families:

- The control itself belongs to its own family: a raw icon button to [icon buttons](icon-buttons.md), a raw text button to [buttons](buttons.md), a copy button whose `title` swaps to "Copied" to [copy buttons](copy-buttons.md). This page owns only the `title` and the hint. When you move the control, do this page's step in the same change.
- A shortcut written inside tooltip text belongs here; a `<kbd>` elsewhere belongs to [keycaps](keycaps.md).
- chat-topics `RowChip` (`components/row-rail.tsx`) is `MetaChip` by another name and belongs to [label chips](label-chips.md); its `useHint` goes with it.

## Spot it

| Variant | Real snippet | Where |
| --- | --- | --- |
| A control with `aria-label` and `title` | `<button type="button" className="stm-tool" aria-label="Zoom in" title="Zoom in (+)" …>` | 109 controls in 48 files, none in `apps/app/src`: biggest are `standalone-plugins/state-machines/src/ui/graph/Canvas.tsx` (9), `standalone-plugins/canvas/components/panel.tsx` (7), `plugins/team-chat/app/ChannelTimeline.tsx` (6). Listed by hand below. |
| A shortcut inside `title` | `title="Undo (⌘Z)"`, `title="Close (Esc)"`, `title="Contents (C)"` | state-machines `Canvas.tsx`, canvas `project-chat.tsx`, `project-header.tsx`, `project.tsx`, chat-topics `feed.tsx` (`(H)`, `(Shift E)`) |
| `title` explaining why a control is disabled | `title={unsupported ? "This provider does not support branching" : "Branch this chat with its current context"}`, `title={form.title.trim() === "" ? "Enter a name first" : undefined}` | `standalone-plugins/branch-tree/app.tsx` `BranchButton`, canvas `project.tsx`, canvas `panel.tsx` `Notice`, chat-topics `inbox-settings.tsx`, state-machines `primitives.tsx` `Button` (`disabledReason` becomes `<span title>`) |
| A hint `title` on a control without `aria-label` | `<button type="button" title="Sub-tasks completed" …>`, `title="Show new modules"`, `title="Copy commit SHA"` | `plugins/tasks/views/detail/index.tsx`, canvas `panel.tsx`, `apps/app/src/components/thread/timeline/TurnGitPill.tsx` and the rest of the hand list |
| A hand-built hover bubble | `useHint` with a 350 ms timer and a `popover="manual"` `.ct-tip` span (`--primary` fill, 6 px radius, 12 px type); `HoverHint` with `role="tooltip"` and `.ct-hint` (`--popover` fill, 8 px radius, `--shadow-md`, 120 ms `ease-out`) | `standalone-plugins/chat-topics/components/hint.tsx` (used by `row-rail.tsx` `SubChatToggle`), `standalone-plugins/chat-topics/app.tsx` `HoverHint`, CSS in `chat-topics/app.css` |
| A second `TooltipProvider` | `<TooltipProvider>` around the top-row controls | `apps/app/src/components/layout/WindowTopRowControls.tsx` |
| `TooltipContent` restyled | `<TooltipContent className="px-1.5 py-1">` | `WindowTopRowControls.tsx`, `apps/app/src/components/sidebar/SidebarHistoryNavigationControls.tsx` |

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app/src`, `packages/*` | `import { Tooltip, TooltipContent, TooltipTrigger } from "@omnyo/shared-ui/tooltip";` |
| `plugins/*` | `import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";` (required in forkable plugins; see `plugins/tasks/components/hint.tsx`) |
| `standalone-plugins/*` | `import { Tooltip, TooltipContent, TooltipTrigger } from "@omnyo/shared-ui/tooltip";` with `"@omnyo/shared-ui": "workspace:*"` in `package.json` (all plugins in the hand list have it) |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/tooltip.json` (pulls in `@radix-ui/react-tooltip`, `motion`, `overlay-trigger`, `portal-scope`, `utils`), then `@/components/ui/tooltip` |

Do not add a `TooltipProvider` in app or plugin code: the app mounts one in `apps/app/src/App.tsx` and hands its Radix tooltip module to plugins (`apps/app/src/lib/plugin-frontend.ts:315`). The plugin build, `omnyo plugin build` for standalone plugins too, maps `@radix-ui/react-tooltip` to that module (`packages/plugin-build/src/runtime-shims.mjs:35`), so a plugin's Tooltip finds the app's provider, as the Tasks `Hint` does today. No standalone plugin uses Tooltip yet, so check the first one in the app by hand.

Plugin tests do need a provider: without one Radix throws "`Tooltip` must be used within `TooltipProvider`" in every test that renders the migrated control. Do one of two things:

- Wrap the render in each test file in `<TooltipProvider>`, as `plugins/docs/app.test.tsx` and `plugins/storage-retention/app.test.tsx` do.
- Or copy the `vi.mock("@testing-library/react", …)` block from `plugins/tasks/vitest.setup.ts` into the plugin's `vitest.setup.ts`, and add `setupFiles: ["./vitest.setup.ts"]` to its `vitest.config.ts`, as `plugins/tasks/vitest.config.ts:30` does. Most plugins have neither the file nor the setting yet (`prompt-library`, `monaco-editor`).

In a standalone plugin, import `TooltipProvider` from `@omnyo/shared-ui/tooltip`: the Tasks block imports `@/components/ui/tooltip`, which a standalone plugin cannot resolve. In State Machines, the UI tests are their own Vitest project: add the setup file to the `ui` project in `vitest.config.ts`, because `tests/ui/graph-canvas.test.tsx` renders `Canvas` with plain `render`.

### Control with `aria-label` and `title` → Tooltip

```tsx
// Before: standalone-plugins/canvas/components/world.tsx
<button type="button" className="cnv-hud-button" aria-label="Zoom in" title="Zoom in" onClick={() => zoomBy(1.25)}>
  <HudGlyph path="M12 5v14M5 12h14" />
</button>

// After: the button itself moves per icon-buttons.md
<Tooltip>
  <TooltipTrigger asChild>
    <Button type="button" variant="ghost" size="icon-sm" aria-label="Zoom in" onClick={() => zoomBy(1.25)}>
      <HudGlyph path="M12 5v14M5 12h14" />
    </Button>
  </TooltipTrigger>
  <TooltipContent>Zoom in</TooltipContent>
</Tooltip>
```

1. Delete `title`.
2. Keep `aria-label` as the name and use the same words in `TooltipContent`. When `title` held more than the label ("Open the board beside this chat" next to `aria-label="Open Canvas"`), keep the short name in `aria-label` and put the longer words in the tooltip.
3. Wrap with `TooltipTrigger asChild`. The child must forward its ref and props: shared `Button` does; a local function component that renders `<button {...props}>` without `forwardRef` does not (React 19 passes `ref` as a prop, so check the component spreads it).
4. The default side is `top`. Use `side="bottom"` under a toolbar at the top of its panel, such as Canvas' board toolbar (`.cnv-toolbar`, `canvas/app.css:13`, with a bottom border). State Machines' graph toolbar floats at the bottom-left of the canvas (`.stm-toolbar`, `state-machines/src/styles/graph.css:685`, `bottom: 12px`), so keep `top` there.
5. A raw `<button>` that is a row or a card (state-machines `EdgeLabel`, pursue `RunRow`) can take the same `TooltipTrigger asChild`; it does not have to become a `Button` first.

### Shortcut in `title` → `Kbd` in the tooltip and `aria-keyshortcuts`

```tsx
// Before: standalone-plugins/state-machines/src/ui/graph/Canvas.tsx
<button type="button" className="stm-tool" aria-label="Undo" title="Undo (⌘Z)" onClick={edit.onUndo}>
  <Icon name="ArrowTurnBackward" aria-hidden />
</button>

// After: .stm-tool is icon (28 px) on icon-buttons.md
<Tooltip>
  <TooltipTrigger asChild>
    <Button type="button" variant="ghost" size="icon" aria-label="Undo" aria-keyshortcuts="Meta+Z" onClick={edit.onUndo}>
      <Icon name="ArrowTurnBackward" aria-hidden="true" />
    </Button>
  </TooltipTrigger>
  <TooltipContent className="flex items-center gap-2">
    Undo
    <Kbd variant="soft">⌘Z</Kbd>
  </TooltipContent>
</Tooltip>
```

`className="flex items-center gap-2"` only lays out the content; it is what `composer-terminal.tsx` and `ThreadDetailHeader.tsx` pass. Map the symbols: ⌘ `Meta`, ⇧ `Shift`, ⌥ `Alt`, ⌃ `Control`, ↵ `Enter`, Esc `Escape`; a bare letter or `?` stays as it is. `−` in a title (U+2212, State Machines' "Zoom out (−)", `Canvas.tsx:1669`) is the `-` key: write `aria-keyshortcuts="-"` and keep `−` in the `Kbd`. `+` joins keys in `aria-keyshortcuts`, so it cannot name the plus key. For Zoom in, whose handler accepts `+` and `=` (`Canvas.tsx:1030`), write `aria-keyshortcuts="="` and show `+` in the `Kbd`.

### `title` on a disabled control → text beside it

A tooltip never opens on a `disabled` button (it takes no pointer events) and never on touch. Say why in visible text next to the control, or in the surface's description. If the hint must also show on hover, keep the control focusable with `aria-disabled="true"` instead of `disabled`, guard the click handler, and wrap it in a Tooltip, as `ResourceOverflowMenuItems` does. The state-machines `Button` wrapper's `disabledReason` (`<span className="inline-flex" title={disabledReason}>`) is the same case; remove it when the wrapper goes (see [buttons](buttons.md)).

### Hint `title` on a control without `aria-label`

- The hint repeats the visible text (`title={thread.displayTitle}` on a truncated row title, `title={repo}`): this is the allowed "full value of truncated text" case. Move `title` onto the truncating element (`<span className="truncate" title={…}>`), not the button. If the text never truncates, delete it.
- The hint adds words ("Show only the changes this chat made", "Tell the chat that what it's waiting for has happened (H)"): wrap in a Tooltip with those words. If the control is icon-only or a glyph (team-chat emoji and reaction buttons), also give it an `aria-label`.
- The hint is a status ("Sub-tasks completed" on a donut, "Retry failed: …"): show it as visible text or `MetaChip` with a `description` ([label chips](label-chips.md)); do not hide state in a tooltip.

### Hand-built bubble → Tooltip

```tsx
// Before: standalone-plugins/chat-topics/components/row-rail.tsx
const { ref, trigger, hint } = useHint<HTMLButtonElement>(subchatHint(count, fresh, expanded, earlier));
<button ref={ref} {...trigger} type="button" className="ct-kids ct-meta" aria-label={…} …>
  …
  {hint}
</button>

// After
<Tooltip>
  <TooltipTrigger asChild>
    <button type="button" className="ct-kids ct-meta" aria-label={…} …>…</button>
  </TooltipTrigger>
  <TooltipContent>{subchatHint(count, fresh, expanded, earlier)}</TooltipContent>
</Tooltip>
```

The delay goes from 350 ms to the app's 700 ms and the bubble from a filled `--primary` chip to the raised material. Delete `components/hint.tsx`, `.ct-tip` and its `@keyframes ct-tip-in` once `RowChip` has moved too. `HoverHint` in `chat-topics/app.tsx` shows a clipped row's full title and summary: render the row's `Tooltip` with `open` controlled by the existing clip check (`isClipped`), `side="right"`, the title as the first line and the summary in `text-muted-foreground` below; then delete `.ct-hint`, `.ct-hint[data-side="above"]` and the `.ct-tip` and `.ct-hint` entries in the reduced-motion lists (`app.css:2182`, `:2185`, `:2192`). `.ct-hint` names `animation: ct-hint-in`, but no `@keyframes ct-hint-in` exists, so the bubble never animated; nothing else needs deleting for it.

### Nested provider and restyled content

```tsx
// Before: WindowTopRowControls.tsx
<TooltipProvider>
  <div data-testid="window-top-row-controls" …>
…
<TooltipContent className="px-1.5 py-1">

// After
<div data-testid="window-top-row-controls" …>
…
<TooltipContent>
```

In the app nothing depends on the inner provider. `WindowTopRowControls` renders only in `AppPageHeader`, `DecisionView` and the sidebar's `WindowLeftColumnTopRow`, all under the app's provider in the one React root (`App.tsx:843`). Removing it restores the one skip window `DESIGN.md` asks for ("One app provider owns both delays").

Two tests relied on it, because they render the top row without a provider of their own: `WindowTopRowControls.test.tsx` ("applies disabled hover and active suppression…", line 172) and `AppPageHeader.test.tsx` (`renderHeaderReserve`, line 47, sidebar closed, so the header draws the top row). They throw once the provider goes. Wrap those renders in `<TooltipProvider>` in the same change. The harness at `WindowTopRowControls.test.tsx:49` already has one.

Keep the inline `<kbd className="font-sans leading-4 tabular-nums">` inside these two `TooltipContent`s: [Keyboard hint](../components/kbd.md#rules) and [keycaps](keycaps.md) leave it until their open question is settled.

`className` on `TooltipContent` may set `max-w-*`, `whitespace-nowrap`, `break-all` or lay out its children (`flex items-center gap-*`). It must not set padding, type size, radius, fill or shadow.

### When Tooltip lacks something

Add it to `packages/shared-ui/src/components/ui/tooltip.tsx`, its catalog page `apps/app/src/components/ui/tooltip.stories.tsx` and [Tooltip](../components/tooltip.md) first. Nothing in this family needs a new variant.

## Leave alone

| Site | Why |
| --- | --- |
| `title` on truncated text that repeats the visible value: `apps/app/src/components/ui/file-path-link.tsx`, `NewTabFileSearch.tsx`, `MentionMenu.tsx`, `BrowserNewTabScreen.tsx`, `info-list.tsx`, `ConversationMessageMentions.tsx`, `RemotePathBrowser.tsx`, `ArchivedThreadToastDescription.tsx`; `plugins/monaco-editor/components/FileTreePanel.tsx` `Rows`, `plugins/storage-retention/app.tsx` `ThreadTitle`, `plugins/tasks` attachment and author names, `plugins/team-chat/app.tsx` bookmark links, `standalone-plugins/branch-tree` `ChatRow`, state-machines `MachinePage` `RunDetail`, `stats-overview.tsx`, workspace-github `RailRepositories` | The rule allows `title` for the full value of truncated text. Moving it from the button to the truncating span is optional tidying. |
| `title` props of components (`SettingsSection`, `EmptyState`, `LoadError`, `Dialog`, `ConfirmDeleteDialogContent`, …) | A heading prop, not a tooltip. |
| `standalone-plugins/inline-ui/chart.tsx` (`role="tooltip"`) | A chart's data tooltip. |
| `plugins/tasks/components/hint.tsx` | `Hint`, a thin wrapper over this Tooltip. |
| `plugins/theme-preview/specimens.tsx` `useDelayedTooltip` | A specimen that drives a Tooltip's `open` to show it in the theme preview. |
| `apps/app/src/components/thread/toc/ThreadTableOfContents.tsx` (`delayDuration={0}`) | The one sanctioned instant tooltip (`DESIGN.md`). |
| `plugins/plugin-api-docs/src/wireframes.tsx`, `plugins/theme-preview/*` mocks | Drawings of the product. |

## Check your work

- Search: `node scripts/design-system-inventory.mjs --page tooltips.md --preview`. The hand list cannot be searched by line; after each change remove its row and search the file for `title=` yourself.
- Lint: `pnpm --filter @omnyo/app lint` for app files. For a plugin, the two title rules are not on yet; temporarily add the plugin's folder to the `apps/app/src/**` override in `.oxlintrc.json` and run `pnpm exec oxlint --config .oxlintrc.json <plugin folder>` to list every `title` it still reports, then revert the config unless you are adding the guard (see below).
- Tests: `node scripts/build-queue.mjs --label tooltips -- pnpm --filter <package> test`. Tests that find a control with `getByTitle` or check `toHaveAttribute("title", …)` must switch to `getByRole("button", { name })`: `plugins/team-chat/test/app.test.tsx`, `plugins/tasks/shell/shell.test.tsx`, `plugins/tasks/views/list/row-metadata.test.tsx`, `plugins/storage-retention/app.test.tsx`, `plugins/storage-retention/src/worktrees/reclaim-ui.test.ts`, `standalone-plugins/canvas/tests/ui.test.tsx`, `semantic.test.tsx`, `deferred.test.tsx`, `sm-batch1-ui.test.tsx`. App: `node scripts/build-queue.mjs --label tooltips -- pnpm --filter @omnyo/app exec vitest run --config vitest.config.ts src/components/ui/tooltip-focus-modality.test.tsx` plus the test beside the file you changed.
- Catalog: Components → Tooltip (`components--tooltip--overview`); compare delay, look and the Details story's shortcut.
- By hand: hover rests 700 ms before the first tooltip and opens the next at once; Tab opens it, a click does not; Esc closes it and keeps focus.
- Light and dark: the raised material and its shadow on the panel behind it.
- Coarse pointer: nothing opens. Every hint that matters must also be visible or in an `aria-label`.
- Forced colours: a 1 px `CanvasText` outline around the tooltip.
- Guard: turn the lint rules on for plugins only after the migration, not before. When the plugin entries are gone, extend the `apps/app/src/**/*.{ts,tsx}` override in `.oxlintrc.json` that turns on `omnyo/no-native-title-with-aria-label` and `omnyo/no-native-title-on-button` to `plugins/**` and `standalone-plugins/**`, keeping tests and stories off as for the app.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "hand-made-hint",
      "pattern": "role=\"tooltip\"|\\buseHint<",
      "unless": "useHint<HTMLSpanElement>|querySelector|\\.matches\\(",
      "fileTypes": ["tsx", "ts"],
      "paths": ["apps/app/src", "packages", "plugins", "standalone-plugins"],
      "exclude": ["packages/shared-ui/src/components/ui/", "packages/plugin-registry", "standalone-plugins/inline-ui/chart.tsx"],
      "note": "A hover bubble with its own timer and surface (chat-topics `useHint`, `HoverHint`). Replace with `Tooltip`. `RowChip`'s `useHint<HTMLSpanElement>` is left to the label-chips family."
    },
    {
      "id": "hand-made-hint-css",
      "pattern": "^\\s*\\.(?:ct-tip|ct-hint)(?![\\w-])[^{]*[{,]\\s*$|^@keyframes ct-tip-in\\b",
      "paths": ["standalone-plugins/chat-topics"],
      "fileTypes": ["css"],
      "note": "The CSS of chat-topics' hand-made bubbles, including their entries in the reduced-motion lists. Delete with the last user. There is no `@keyframes ct-hint-in`."
    },
    {
      "id": "nested-provider",
      "pattern": "<TooltipProvider\\b",
      "paths": ["apps/app/src", "packages", "plugins", "standalone-plugins"],
      "fileTypes": ["tsx"],
      "exclude": ["apps/app/src/App.tsx", "packages/shared-ui/src/components/ui/", "packages/plugin-registry"],
      "note": "A second provider under the app's. Delete it; tests wrap their own (tests are not scanned)."
    },
    {
      "id": "tooltip-content-restyled",
      "pattern": "<TooltipContent\\b[^>]*className=\"[^\"]*(?<![\\w:-])(?:p[xytrbl]?-[\\d.]+|text-(?:xs|sm|2xs|caption|\\[)|rounded|bg-|shadow)",
      "fileTypes": ["tsx"],
      "exclude": ["packages/shared-ui/src/components/ui/", "packages/plugin-registry"],
      "note": "`TooltipContent` with padding, type, radius, fill or shadow set by `className`. Drop those classes."
    }
  ],
  "sites": [
    { "file": "plugins/account-usage/components/account-repair.tsx", "symbol": "RetryButton", "note": "`title` \"Retry failed: …\" on the retry button: show the failure as text beside it." },
    { "file": "plugins/account-usage/components/usage-footer.tsx", "symbol": "FooterUsage", "note": "Refresh icon button: `aria-label` + `title` → Tooltip." },
    { "file": "plugins/agent-annotations/app.tsx", "symbol": "AnnotationTabAction (3 buttons)", "note": "`aria-label` + `title` (error or label, \"Attach a crop with each note\", \"Add the original crop…\") → Tooltip." },
    { "file": "plugins/browser-automation/app.tsx", "symbol": "BrowserPreviewCard Expand", "note": "`aria-label` + `title` → Tooltip." },
    { "file": "plugins/git/FileRow.tsx", "symbol": "FileRow", "note": "Row with `aria-label` + `title` repeating status and path: move `title` to the truncated path or drop it." },
    { "file": "plugins/inline-vis/app.tsx", "symbol": "CopyDocumentAction, OpenPreviewAction (button and link), InlineVisFence source toggle", "note": "`aria-label` + `title` → Tooltip. The copy button's Copied swap is a copy-buttons site." },
    { "file": "plugins/monaco-editor/components/FileToolbar.tsx", "symbol": "ToolbarButton, CopyablePath", "note": "`title={unavailableReason ?? label}` with `aria-label` → Tooltip, and visible text for the unavailable reason. `CopyablePath`'s Copied swap is a copy-buttons site." },
    { "file": "plugins/monaco-editor/components/FileTreePanel.tsx", "symbol": "FileTreePanel Hide files", "note": "`aria-label` + `title` → Tooltip." },
    { "file": "plugins/plugin-api-docs/src/annotation.tsx", "symbol": "renderSurfaceCopy", "note": "`aria-label` + `title` (\"On <page>\") → Tooltip." },
    { "file": "plugins/plugin-api-docs/src/product-map.tsx", "symbol": "ProductMap mode toggle", "note": "`aria-label` + `title` → Tooltip." },
    { "file": "plugins/plugin-api-docs/src/surface-card.tsx", "symbol": "SurfaceCard (3 buttons)", "note": "`aria-label` + `title` (label, Close annotation, Copy for agent) → Tooltip." },
    { "file": "plugins/prompt-library/app.tsx", "symbol": "PromptLibraryPopup star", "note": "`aria-label` + `title` → Tooltip." },
    { "file": "plugins/provider-usage/app.tsx", "symbol": "UsageWindow, ProviderUsageStatusContent (2)", "note": "`aria-label` + `title` → Tooltip; the reset time in `UsageWindow` should also be visible text." },
    { "file": "plugins/storage-retention/src/worktrees/app.tsx", "symbol": "WorktreesSection (2 rows)", "note": "`title` \"View changes in/on …\" on rows: Tooltip or drop." },
    { "file": "plugins/tasks/shell/sidebar.tsx", "symbol": "SidebarSection", "note": "`title` Collapse/Show on a labelled disclosure that has `aria-expanded`: drop it." },
    { "file": "plugins/tasks/views/activity/task-activity.tsx", "symbol": "ImageAttachmentFigure", "note": "`aria-label` + `title` (file name) → Tooltip or `title` on the name only." },
    { "file": "plugins/tasks/views/detail/index.tsx", "symbol": "SubTaskDonut", "note": "`title` \"Sub-tasks completed\" is the only name of the donut button: add `aria-label` with the count, Tooltip for the words." },
    { "file": "plugins/tasks/views/detail/rail.tsx", "symbol": "DispatchTargetMenu, PropertiesRail", "note": "`aria-label` + `title` → Tooltip." },
    { "file": "plugins/tasks/views/list/status-group.tsx", "symbol": "StatusGroupHeader", "note": "`aria-label` + `title` (Collapse/Show) → drop `title`; `aria-expanded` carries the state." },
    { "file": "plugins/tasks/views/manage/new-task-dialog.tsx", "symbol": "NewTaskDialog Attach files", "note": "`aria-label` + `title` → Tooltip." },
    { "file": "plugins/tasks/views/manage/shared.tsx", "symbol": "ColorSwatchPicker", "note": "`aria-label` + `title` (colour name) → Tooltip." },
    { "file": "plugins/team-chat/app.tsx", "symbol": "TeamChatPanel", "note": "`title` \"Edit topic & details\" → Tooltip." },
    { "file": "plugins/team-chat/app/ChannelTimeline.tsx", "symbol": "MessageRow (6 hover actions, reaction and emoji buttons)", "note": "`aria-label` + `title` on Pick emoji, Reply, Copy link, Pin, Edit, Delete → Tooltip. Reaction and emoji buttons have only `title`: add `aria-label`, Tooltip for the names." },
    { "file": "plugins/team-chat/app/ChatSidebar.tsx", "symbol": "ChatSidebarInner mute, leave", "note": "`aria-label` + `title` → Tooltip." },
    { "file": "plugins/theme-preview/theme-picker.tsx", "symbol": "ModeSwitch", "note": "`aria-label` + `title` (Light mode, Dark mode) → Tooltip." },
    { "file": "standalone-plugins/branch-tree/app.tsx", "symbol": "BranchButton, ChatRow Branch chat", "note": "`aria-label` + `title`; `BranchButton`'s unsupported reason must become text, the rest a Tooltip." },
    { "file": "standalone-plugins/canvas/components/editor.tsx", "symbol": "IslandInspector accent swatches", "note": "`aria-label` + `title` → Tooltip." },
    { "file": "standalone-plugins/canvas/components/header.tsx", "symbol": "CanvasHeaderButton", "note": "`aria-label` + `title` \"Open the board beside this chat\" → Tooltip." },
    { "file": "standalone-plugins/canvas/components/panel.tsx", "symbol": "BoardView (7 toolbar buttons, Show new/updated modules), Notice", "note": "`aria-label` + `title` → Tooltip; \"Exit full screen (Esc)\" → `Kbd` + `aria-keyshortcuts`. `Notice`'s disabled reason → text." },
    { "file": "standalone-plugins/canvas/components/project-adopt.tsx", "symbol": "AddBoardToProject", "note": "`aria-label` + `title` → Tooltip." },
    { "file": "standalone-plugins/canvas/components/project-chat.tsx", "symbol": "ProjectChatSurface (5 with aria-label, 4 title-only)", "note": "→ Tooltip; \"Close (Esc)\", \"Collapse (Esc)\" → `Kbd` + `aria-keyshortcuts`." },
    { "file": "standalone-plugins/canvas/components/project-header.tsx", "symbol": "ProjectTools (5)", "note": "`aria-label` + `title` → Tooltip; \"Contents (C)\", \"…view (B)\" → `Kbd`." },
    { "file": "standalone-plugins/canvas/components/project.tsx", "symbol": "ProjectCanvasBody (3 with aria-label, 3 title-only)", "note": "→ Tooltip; \"Close (C)\" → `Kbd`; \"Enter a name first\" on a disabled button → text." },
    { "file": "standalone-plugins/canvas/components/world.tsx", "symbol": "WorldSurface zoom out, fit, zoom in, overlap warning", "note": "`aria-label` + `title` → Tooltip; the overlap warning is state → visible text." },
    { "file": "standalone-plugins/chat-groups/app.tsx", "symbol": "ViewToggle (2), ChatRow link and archive", "note": "`aria-label` + `title` → Tooltip; the failure \"Could not change the view\" → visible text." },
    { "file": "standalone-plugins/chat-topics/app.tsx", "symbol": "RollBadges (5), ChatRow Continue now, ChatList New chat", "note": "`aria-label` + `title` → Tooltip." },
    { "file": "standalone-plugins/chat-topics/components/answer-card.tsx", "symbol": "AnswerCard send, option description", "note": "→ Tooltip, or gone when option-cards moves AnswerCard onto question-form." },
    { "file": "standalone-plugins/chat-topics/components/feed.tsx", "symbol": "retryRowButton, ItemLink, FeedMember (H), InboxFeed archive (Shift E)", "note": "→ Tooltip; shortcuts → `Kbd` + `aria-keyshortcuts`." },
    { "file": "standalone-plugins/chat-topics/components/inbox-settings.tsx", "symbol": "InboxSectionSettings locked input", "note": "\"Needs you can't be hidden\" on a disabled input → text." },
    { "file": "standalone-plugins/chat-topics/components/tag-settings.tsx", "symbol": "TagFields input, TagRow delete", "note": "`aria-label` + `title` → Tooltip; the input's hint → field description." },
    { "file": "standalone-plugins/glance/components/card.tsx", "symbol": "NotReadyButton, ArchiveButton", "note": "`aria-label` + `title` → Tooltip." },
    { "file": "standalone-plugins/glance/components/companion.tsx", "symbol": "ToolbarCard", "note": "`aria-label` + `title` → Tooltip." },
    { "file": "standalone-plugins/glance/components/dev-servers.tsx", "symbol": "ServerChip (2), ServerListRow Copy URL, ServerHeader", "note": "`aria-label` + `title` → Tooltip." },
    { "file": "standalone-plugins/project-actions/bar-view.tsx", "symbol": "ProjectActionsBarView force quit, action detail", "note": "→ Tooltip." },
    { "file": "standalone-plugins/pursue/plan-runs.tsx", "symbol": "RunRow", "note": "`aria-label` + `title` → Tooltip, or `title` on the truncated run name." },
    { "file": "standalone-plugins/sentry/src/ui/issue-card.tsx", "symbol": "IssueCard solve", "note": "`aria-label` + `title` → Tooltip." },
    { "file": "standalone-plugins/sentry/src/ui/view.tsx", "symbol": "SentryView start fresh chat", "note": "`aria-label` + `title` → Tooltip." },
    { "file": "standalone-plugins/skill-discovery/curated-browser.tsx", "symbol": "CuratedBrowser install", "note": "`aria-label` + `title` → Tooltip; \"Choose a workspace…\" when disabled → text." },
    { "file": "standalone-plugins/state-machines/src/ui/graph/Canvas.tsx", "symbol": "Canvas toolbar (8), EdgeLabel", "note": "`aria-label` + `title` → Tooltip; \"Undo (⌘Z)\", \"Fit (F)\", \"Keyboard shortcuts (?)\" → `Kbd` + `aria-keyshortcuts`." },
    { "file": "standalone-plugins/state-machines/src/ui/inspector/fields.tsx", "symbol": "IconButton", "note": "`title={label}` with `aria-label` → Tooltip (the button itself is an icon-buttons site)." },
    { "file": "standalone-plugins/state-machines/src/ui/panel.tsx", "symbol": "FloatingPanel Close", "note": "`aria-label` + `title` → Tooltip." },
    { "file": "standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx", "symbol": "RunOverviewScreen step buttons", "note": "`title` \"Open … chat\" / \"(command step)\" → Tooltip; the disabled command step → text." },
    { "file": "standalone-plugins/state-machines/src/ui/shell.tsx", "symbol": "DetailsToggle", "note": "`aria-label` + `title` → Tooltip." },
    { "file": "standalone-plugins/stats/components/stats-fabric.tsx", "symbol": "StatsFabric bars", "note": "`aria-label` + `title` (label, tokens, share) → Tooltip." },
    { "file": "standalone-plugins/tidy/app.tsx", "symbol": "EntryCard", "note": "`title` \"Open this chat\" on the card title: drop it." },
    { "file": "standalone-plugins/workdesk/views.tsx", "symbol": "RecordRow approve, dismiss, mark done", "note": "`aria-label` + `title` → Tooltip." },
    { "file": "apps/app/src/components/thread/timeline/TurnGitPill.tsx", "symbol": "TurnGitCommitRow", "note": "`title` \"Copy commit SHA\" on the commit row → Tooltip." },
    { "file": "apps/app/src/components/thread/ThreadInboxReason.tsx", "symbol": "approve or manual send button", "note": "`title` `Send: \"…\"` → Tooltip." },
    { "file": "apps/app/src/components/commands/AppCommandShortcutOverlay.tsx", "symbol": "shortcut editor rows", "note": "`title={row.description}` → Tooltip, or show the description." },
    { "file": "apps/app/src/components/ui/expandable-line.tsx", "symbol": "ExpandableLine", "note": "`title` \"Click to collapse\" or the full text: drop the instruction; `aria-expanded` carries the state." },
    { "file": "apps/app/src/components/ui/managed-preview-link.tsx", "symbol": "ManagedPreviewLink link (486)", "note": "`title` \"Opens privately through Omnyo\" or \"Opens on <host>\" adds words, it is not truncated text → Tooltip with the same words. The `sr-only` description (`aria-describedby`) already tells screen readers." },
    { "file": "plugins/monaco-editor/app.tsx", "symbol": "NoticeAction Keep disk version (559), Save my edits (566)", "note": "`title` explaining what each action does → Tooltip, or a line of text in the notice. notices moves the actions themselves." },
    { "file": "standalone-plugins/canvas/components/project-switcher.tsx", "symbol": "ProjectBoardRow (115)", "note": "`title` \"Open the <name> canvas\" on a tree row whose visible name is the canvas: drop it." },
    { "file": "apps/app/src/components/thread/ThreadLifecycleFilter.tsx", "symbol": "ThreadLifecycleFilter item (35)", "note": "`title` \"Keep at least one filter selected\" on a `DropdownMenuItem` that ignores the press: a reason in `title` never shows on keyboard or touch. Show it as text in the menu, or leave the item silent." },
    { "file": "apps/app/src/components/ui/markdown-preview.tsx", "symbol": "anchor fallback title (799)", "note": "The fallback `Open in <target>` → Tooltip or drop it. Keep a `title` the Markdown author wrote (`anchorProps.title`)." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**13 matching lines in 6 files** (standalone plugins 10 · app 3), plus 65 listed by hand.

### `hand-made-hint` — 3 lines in 3 files

A hover bubble with its own timer and surface (chat-topics `useHint`, `HoverHint`). Replace with `Tooltip`. `RowChip`'s `useHint<HTMLSpanElement>` is left to the label-chips family.

| File | Lines |
| --- | --- |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | 642 |
| [standalone-plugins/chat-topics/components/hint.tsx](../../../standalone-plugins/chat-topics/components/hint.tsx) | 25 |
| [standalone-plugins/chat-topics/components/row-rail.tsx](../../../standalone-plugins/chat-topics/components/row-rail.tsx) | 116 |

### `hand-made-hint-css` — 7 lines in 1 files

The CSS of chat-topics' hand-made bubbles, including their entries in the reduced-motion lists. Delete with the last user. There is no `@keyframes ct-hint-in`.

| File | Lines |
| --- | --- |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 933, 955, 2160, 2177, 2182, 2185, 2192 |

### `nested-provider` — 1 lines in 1 files

A second provider under the app's. Delete it; tests wrap their own (tests are not scanned).

| File | Lines |
| --- | --- |
| [apps/app/src/components/layout/WindowTopRowControls.tsx](../../../apps/app/src/components/layout/WindowTopRowControls.tsx) | 128 |

### `tooltip-content-restyled` — 2 lines in 2 files

`TooltipContent` with padding, type, radius, fill or shadow set by `className`. Drop those classes.

| File | Lines |
| --- | --- |
| [apps/app/src/components/layout/WindowTopRowControls.tsx](../../../apps/app/src/components/layout/WindowTopRowControls.tsx) | 103 |
| [apps/app/src/components/sidebar/SidebarHistoryNavigationControls.tsx](../../../apps/app/src/components/sidebar/SidebarHistoryNavigationControls.tsx) | 95 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [plugins/account-usage/components/account-repair.tsx](../../../plugins/account-usage/components/account-repair.tsx) | `RetryButton` | `title` "Retry failed: …" on the retry button: show the failure as text beside it. |
| [plugins/account-usage/components/usage-footer.tsx](../../../plugins/account-usage/components/usage-footer.tsx) | `FooterUsage` | Refresh icon button: `aria-label` + `title` → Tooltip. |
| [plugins/agent-annotations/app.tsx](../../../plugins/agent-annotations/app.tsx) | `AnnotationTabAction (3 buttons)` | `aria-label` + `title` (error or label, "Attach a crop with each note", "Add the original crop…") → Tooltip. |
| [plugins/browser-automation/app.tsx](../../../plugins/browser-automation/app.tsx) | `BrowserPreviewCard Expand` | `aria-label` + `title` → Tooltip. |
| [plugins/git/FileRow.tsx](../../../plugins/git/FileRow.tsx) | `FileRow` | Row with `aria-label` + `title` repeating status and path: move `title` to the truncated path or drop it. |
| [plugins/inline-vis/app.tsx](../../../plugins/inline-vis/app.tsx) | `CopyDocumentAction, OpenPreviewAction (button and link), InlineVisFence source toggle` | `aria-label` + `title` → Tooltip. The copy button's Copied swap is a copy-buttons site. |
| [plugins/monaco-editor/components/FileToolbar.tsx](../../../plugins/monaco-editor/components/FileToolbar.tsx) | `ToolbarButton, CopyablePath` | `title={unavailableReason ?? label}` with `aria-label` → Tooltip, and visible text for the unavailable reason. `CopyablePath`'s Copied swap is a copy-buttons site. |
| [plugins/monaco-editor/components/FileTreePanel.tsx](../../../plugins/monaco-editor/components/FileTreePanel.tsx) | `FileTreePanel Hide files` | `aria-label` + `title` → Tooltip. |
| [plugins/plugin-api-docs/src/annotation.tsx](../../../plugins/plugin-api-docs/src/annotation.tsx) | `renderSurfaceCopy` | `aria-label` + `title` ("On <page>") → Tooltip. |
| [plugins/plugin-api-docs/src/product-map.tsx](../../../plugins/plugin-api-docs/src/product-map.tsx) | `ProductMap mode toggle` | `aria-label` + `title` → Tooltip. |
| [plugins/plugin-api-docs/src/surface-card.tsx](../../../plugins/plugin-api-docs/src/surface-card.tsx) | `SurfaceCard (3 buttons)` | `aria-label` + `title` (label, Close annotation, Copy for agent) → Tooltip. |
| [plugins/prompt-library/app.tsx](../../../plugins/prompt-library/app.tsx) | `PromptLibraryPopup star` | `aria-label` + `title` → Tooltip. |
| [plugins/provider-usage/app.tsx](../../../plugins/provider-usage/app.tsx) | `UsageWindow, ProviderUsageStatusContent (2)` | `aria-label` + `title` → Tooltip; the reset time in `UsageWindow` should also be visible text. |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | `WorktreesSection (2 rows)` | `title` "View changes in/on …" on rows: Tooltip or drop. |
| [plugins/tasks/shell/sidebar.tsx](../../../plugins/tasks/shell/sidebar.tsx) | `SidebarSection` | `title` Collapse/Show on a labelled disclosure that has `aria-expanded`: drop it. |
| [plugins/tasks/views/activity/task-activity.tsx](../../../plugins/tasks/views/activity/task-activity.tsx) | `ImageAttachmentFigure` | `aria-label` + `title` (file name) → Tooltip or `title` on the name only. |
| [plugins/tasks/views/detail/index.tsx](../../../plugins/tasks/views/detail/index.tsx) | `SubTaskDonut` | `title` "Sub-tasks completed" is the only name of the donut button: add `aria-label` with the count, Tooltip for the words. |
| [plugins/tasks/views/detail/rail.tsx](../../../plugins/tasks/views/detail/rail.tsx) | `DispatchTargetMenu, PropertiesRail` | `aria-label` + `title` → Tooltip. |
| [plugins/tasks/views/list/status-group.tsx](../../../plugins/tasks/views/list/status-group.tsx) | `StatusGroupHeader` | `aria-label` + `title` (Collapse/Show) → drop `title`; `aria-expanded` carries the state. |
| [plugins/tasks/views/manage/new-task-dialog.tsx](../../../plugins/tasks/views/manage/new-task-dialog.tsx) | `NewTaskDialog Attach files` | `aria-label` + `title` → Tooltip. |
| [plugins/tasks/views/manage/shared.tsx](../../../plugins/tasks/views/manage/shared.tsx) | `ColorSwatchPicker` | `aria-label` + `title` (colour name) → Tooltip. |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | `TeamChatPanel` | `title` "Edit topic & details" → Tooltip. |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | `MessageRow (6 hover actions, reaction and emoji buttons)` | `aria-label` + `title` on Pick emoji, Reply, Copy link, Pin, Edit, Delete → Tooltip. Reaction and emoji buttons have only `title`: add `aria-label`, Tooltip for the names. |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | `ChatSidebarInner mute, leave` | `aria-label` + `title` → Tooltip. |
| [plugins/theme-preview/theme-picker.tsx](../../../plugins/theme-preview/theme-picker.tsx) | `ModeSwitch` | `aria-label` + `title` (Light mode, Dark mode) → Tooltip. |
| [standalone-plugins/branch-tree/app.tsx](../../../standalone-plugins/branch-tree/app.tsx) | `BranchButton, ChatRow Branch chat` | `aria-label` + `title`; `BranchButton`'s unsupported reason must become text, the rest a Tooltip. |
| [standalone-plugins/canvas/components/editor.tsx](../../../standalone-plugins/canvas/components/editor.tsx) | `IslandInspector accent swatches` | `aria-label` + `title` → Tooltip. |
| [standalone-plugins/canvas/components/header.tsx](../../../standalone-plugins/canvas/components/header.tsx) | `CanvasHeaderButton` | `aria-label` + `title` "Open the board beside this chat" → Tooltip. |
| [standalone-plugins/canvas/components/panel.tsx](../../../standalone-plugins/canvas/components/panel.tsx) | `BoardView (7 toolbar buttons, Show new/updated modules), Notice` | `aria-label` + `title` → Tooltip; "Exit full screen (Esc)" → `Kbd` + `aria-keyshortcuts`. `Notice`'s disabled reason → text. |
| [standalone-plugins/canvas/components/project-adopt.tsx](../../../standalone-plugins/canvas/components/project-adopt.tsx) | `AddBoardToProject` | `aria-label` + `title` → Tooltip. |
| [standalone-plugins/canvas/components/project-chat.tsx](../../../standalone-plugins/canvas/components/project-chat.tsx) | `ProjectChatSurface (5 with aria-label, 4 title-only)` | → Tooltip; "Close (Esc)", "Collapse (Esc)" → `Kbd` + `aria-keyshortcuts`. |
| [standalone-plugins/canvas/components/project-header.tsx](../../../standalone-plugins/canvas/components/project-header.tsx) | `ProjectTools (5)` | `aria-label` + `title` → Tooltip; "Contents (C)", "…view (B)" → `Kbd`. |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | `ProjectCanvasBody (3 with aria-label, 3 title-only)` | → Tooltip; "Close (C)" → `Kbd`; "Enter a name first" on a disabled button → text. |
| [standalone-plugins/canvas/components/world.tsx](../../../standalone-plugins/canvas/components/world.tsx) | `WorldSurface zoom out, fit, zoom in, overlap warning` | `aria-label` + `title` → Tooltip; the overlap warning is state → visible text. |
| [standalone-plugins/chat-groups/app.tsx](../../../standalone-plugins/chat-groups/app.tsx) | `ViewToggle (2), ChatRow link and archive` | `aria-label` + `title` → Tooltip; the failure "Could not change the view" → visible text. |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | `RollBadges (5), ChatRow Continue now, ChatList New chat` | `aria-label` + `title` → Tooltip. |
| [standalone-plugins/chat-topics/components/answer-card.tsx](../../../standalone-plugins/chat-topics/components/answer-card.tsx) | `AnswerCard send, option description` | → Tooltip, or gone when option-cards moves AnswerCard onto question-form. |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | `retryRowButton, ItemLink, FeedMember (H), InboxFeed archive (Shift E)` | → Tooltip; shortcuts → `Kbd` + `aria-keyshortcuts`. |
| [standalone-plugins/chat-topics/components/inbox-settings.tsx](../../../standalone-plugins/chat-topics/components/inbox-settings.tsx) | `InboxSectionSettings locked input` | "Needs you can't be hidden" on a disabled input → text. |
| [standalone-plugins/chat-topics/components/tag-settings.tsx](../../../standalone-plugins/chat-topics/components/tag-settings.tsx) | `TagFields input, TagRow delete` | `aria-label` + `title` → Tooltip; the input's hint → field description. |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | `NotReadyButton, ArchiveButton` | `aria-label` + `title` → Tooltip. |
| [standalone-plugins/glance/components/companion.tsx](../../../standalone-plugins/glance/components/companion.tsx) | `ToolbarCard` | `aria-label` + `title` → Tooltip. |
| [standalone-plugins/glance/components/dev-servers.tsx](../../../standalone-plugins/glance/components/dev-servers.tsx) | `ServerChip (2), ServerListRow Copy URL, ServerHeader` | `aria-label` + `title` → Tooltip. |
| [standalone-plugins/project-actions/bar-view.tsx](../../../standalone-plugins/project-actions/bar-view.tsx) | `ProjectActionsBarView force quit, action detail` | → Tooltip. |
| [standalone-plugins/pursue/plan-runs.tsx](../../../standalone-plugins/pursue/plan-runs.tsx) | `RunRow` | `aria-label` + `title` → Tooltip, or `title` on the truncated run name. |
| [standalone-plugins/sentry/src/ui/issue-card.tsx](../../../standalone-plugins/sentry/src/ui/issue-card.tsx) | `IssueCard solve` | `aria-label` + `title` → Tooltip. |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | `SentryView start fresh chat` | `aria-label` + `title` → Tooltip. |
| [standalone-plugins/skill-discovery/curated-browser.tsx](../../../standalone-plugins/skill-discovery/curated-browser.tsx) | `CuratedBrowser install` | `aria-label` + `title` → Tooltip; "Choose a workspace…" when disabled → text. |
| [standalone-plugins/state-machines/src/ui/graph/Canvas.tsx](../../../standalone-plugins/state-machines/src/ui/graph/Canvas.tsx) | `Canvas toolbar (8), EdgeLabel` | `aria-label` + `title` → Tooltip; "Undo (⌘Z)", "Fit (F)", "Keyboard shortcuts (?)" → `Kbd` + `aria-keyshortcuts`. |
| [standalone-plugins/state-machines/src/ui/inspector/fields.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/fields.tsx) | `IconButton` | `title={label}` with `aria-label` → Tooltip (the button itself is an icon-buttons site). |
| [standalone-plugins/state-machines/src/ui/panel.tsx](../../../standalone-plugins/state-machines/src/ui/panel.tsx) | `FloatingPanel Close` | `aria-label` + `title` → Tooltip. |
| [standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx](../../../standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx) | `RunOverviewScreen step buttons` | `title` "Open … chat" / "(command step)" → Tooltip; the disabled command step → text. |
| [standalone-plugins/state-machines/src/ui/shell.tsx](../../../standalone-plugins/state-machines/src/ui/shell.tsx) | `DetailsToggle` | `aria-label` + `title` → Tooltip. |
| [standalone-plugins/stats/components/stats-fabric.tsx](../../../standalone-plugins/stats/components/stats-fabric.tsx) | `StatsFabric bars` | `aria-label` + `title` (label, tokens, share) → Tooltip. |
| [standalone-plugins/tidy/app.tsx](../../../standalone-plugins/tidy/app.tsx) | `EntryCard` | `title` "Open this chat" on the card title: drop it. |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | `RecordRow approve, dismiss, mark done` | `aria-label` + `title` → Tooltip. |
| [apps/app/src/components/thread/timeline/TurnGitPill.tsx](../../../apps/app/src/components/thread/timeline/TurnGitPill.tsx) | `TurnGitCommitRow` | `title` "Copy commit SHA" on the commit row → Tooltip. |
| [apps/app/src/components/thread/ThreadInboxReason.tsx](../../../apps/app/src/components/thread/ThreadInboxReason.tsx) | `approve or manual send button` | `title` `Send: "…"` → Tooltip. |
| [apps/app/src/components/commands/AppCommandShortcutOverlay.tsx](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) | `shortcut editor rows` | `title={row.description}` → Tooltip, or show the description. |
| [apps/app/src/components/ui/expandable-line.tsx](../../../apps/app/src/components/ui/expandable-line.tsx) | `ExpandableLine` | `title` "Click to collapse" or the full text: drop the instruction; `aria-expanded` carries the state. |
| [apps/app/src/components/ui/managed-preview-link.tsx](../../../apps/app/src/components/ui/managed-preview-link.tsx) | `ManagedPreviewLink link (486)` | `title` "Opens privately through Omnyo" or "Opens on <host>" adds words, it is not truncated text → Tooltip with the same words. The `sr-only` description (`aria-describedby`) already tells screen readers. |
| [plugins/monaco-editor/app.tsx](../../../plugins/monaco-editor/app.tsx) | `NoticeAction Keep disk version (559), Save my edits (566)` | `title` explaining what each action does → Tooltip, or a line of text in the notice. notices moves the actions themselves. |
| [standalone-plugins/canvas/components/project-switcher.tsx](../../../standalone-plugins/canvas/components/project-switcher.tsx) | `ProjectBoardRow (115)` | `title` "Open the <name> canvas" on a tree row whose visible name is the canvas: drop it. |
| [apps/app/src/components/thread/ThreadLifecycleFilter.tsx](../../../apps/app/src/components/thread/ThreadLifecycleFilter.tsx) | `ThreadLifecycleFilter item (35)` | `title` "Keep at least one filter selected" on a `DropdownMenuItem` that ignores the press: a reason in `title` never shows on keyboard or touch. Show it as text in the menu, or leave the item silent. |
| [apps/app/src/components/ui/markdown-preview.tsx](../../../apps/app/src/components/ui/markdown-preview.tsx) | `anchor fallback title (799)` | The fallback `Open in <target>` → Tooltip or drop it. Keep a `title` the Markdown author wrote (`anchorProps.title`). |

<!-- inventory:end -->
