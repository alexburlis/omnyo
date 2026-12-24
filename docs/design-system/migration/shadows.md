# Shadows

Hand-written shadows (`shadow-[0_8px_20px_…]`, `box-shadow: 0 6px 32px rgb(0 0 0 / 18%)`) and scale shadows used for a role that has its own token (`shadow-lg` on a floating panel) move onto the role shadows and materials. Target: [Elevation](../foundations/elevation.md) (`shadow-card`, `shadow-control`, `shadow-control-primary`, `shadow-lift`, `shadow-(--material-shadow-raised)`, `shadow-(--material-shadow-float)`).

Why it matters: the role shadows are tuned per mode (dark shadows are black at
a higher alpha, because grey does not show on the dark canvas), carry the
material edge and highlight, and are built from `--shadow-color` or `--ink`.
A literal `rgb(0 0 0 / x)` is too dark in light mode and ignores palettes; a
scale shadow on a floating panel lacks the material edge.

| Role | Class | CSS | Use for |
| --- | --- | --- | --- |
| Card | `shadow-card` (hover: `.omnyo-card-lift`) | `var(--shadow-card)` | Cards, through [Card](../components/card.md) |
| Control | `shadow-control` | `var(--shadow-control)` | Outline buttons, segmented thumb, tabs |
| Primary control | `shadow-control-primary` | `var(--shadow-control-primary)` | The ink (default) button |
| Raised thumb | `shadow-thumb` with `omnyo-rim` | `var(--shadow-thumb)` | `NavStrip` thumb |
| Bottom-anchored | `shadow-lift` | `var(--shadow-lift)` | Surfaces on the composer, dragged rows (casts upward) |
| Floating | `shadow-(--material-shadow-raised)` with `bg-(--material-raised)` | `var(--material-shadow-raised)` | Menus, popovers, tooltips, floating toolbars and panels |
| Taking over | `shadow-(--material-shadow-float)` with `bg-surface-elevated` | `var(--material-shadow-float)` | Dialogs, sheets, the notification centre, toasts |
| Colour only | none | `var(--shadow-color)` | Inside a shadow that has no role token |

## Spot it

The rules in [Inventory](#inventory) match 54 lines on 17 Dec 2026 (tests and
stories left out).

| Variant | What it looks like | Lines | Example |
| --- | --- | --- | --- |
| A. Arbitrary Tailwind shadow | `shadow-[0_8px_20px_-12px_var(--shadow-color)]`, `shadow-[inset_0_1px_0_var(--border)]` | 3 | [`StickyUserMessage.tsx:363`](../../../apps/app/src/components/thread/timeline/StickyUserMessage.tsx), [`GitDiffCardHeader.tsx:325`](../../../apps/app/src/components/git-diff/GitDiffCardHeader.tsx), [`AppCommandShortcutOverlay.tsx:221`](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) |
| B. Scale shadow on a role surface | `shadow-md`, `shadow-lg`, `shadow-xl` on a hand-made popover, menu, floating panel, banner or modal | 24 | [`ThreadTableOfContents.tsx:1405`](../../../apps/app/src/components/thread/toc/ThreadTableOfContents.tsx), [`tasks-editor.tsx:612`](../../../plugins/tasks/editor/tasks-editor.tsx), [`AppUpdateHost.tsx:211`](../../../apps/app/src/components/app-update/AppUpdateHost.tsx), [`OnboardingStage.tsx:449`](../../../apps/app/src/components/onboarding/OnboardingStage.tsx) |
| C. Drop shadow in plugin CSS or a style object | `box-shadow: 0 6px 32px rgb(0 0 0 / 18%)`, `0 1px 3px color-mix(in oklab, var(--foreground) 10%, transparent)`, `boxShadow: "0 6px 20px …"` | 14 | [`self-improvement/app.css:32`](../../../standalone-plugins/self-improvement/app.css), [`canvas/app.css:75`](../../../standalone-plugins/canvas/app.css), [`splitDragSession.ts:335`](../../../apps/app/src/lib/split-drag/splitDragSession.ts) |
| D. Scale shadow in plugin CSS | `box-shadow: var(--shadow-md)` or `var(--shadow-lg)` on a floating panel, toast or dialog, alone or as the last layer after a halo | 13 | [`canvas/project.css:504`](../../../standalone-plugins/canvas/project.css), [`chat-topics/app.css:2172`](../../../standalone-plugins/chat-topics/app.css), [`sentry/src/ui/style.css:627`](../../../standalone-plugins/sentry/src/ui/style.css), [`callback-links-dom.ts:220`](../../../plugins/ask-user-question/src/sidebar/callback-links-dom.ts) |

As they are in the code:

```tsx
// A: apps/app/src/components/thread/timeline/StickyUserMessage.tsx:363
"group/sticky flex w-full cursor-pointer h-7 items-center gap-2 rounded-lg border border-border-seam bg-surface-recessed-solid px-2.5 text-left shadow-[0_8px_20px_-12px_var(--shadow-color)] …"

// B: apps/app/src/components/thread/toc/ThreadTableOfContents.tsx:1405
<div className="rounded-lg border border-border bg-popover p-1 shadow-lg">
```

```css
/* C: standalone-plugins/self-improvement/app.css:19 */
.self-improvement-panel {
  ...
  box-shadow: 0 6px 32px rgb(0 0 0 / 18%);
}
```

Who owns a line that two families match:

- A frosted surface (`backdrop-blur` on the line) belongs to
  [materials](materials.md), which replaces fill, filter and shadow together
  (`chat-notices.tsx:249`, `:342`, `AppCommandShortcutOverlay.tsx:608`,
  `:668`, `:685`, `:983`, `scroll-to-bottom-button.tsx:21`). The rules here
  skip `backdrop-blur` lines.
- A hand-made card belongs to [cards](cards.md): moving it to `Card` brings
  `shadow-card`. The cards rule skips lines with `shadow-md` and larger, so
  those are counted here; when the element turns out to be a card, use `Card`.
- A hand-made popover, menu or dialog belongs to
  [menus-and-popovers](menus-and-popovers.md) or [dialogs](dialogs.md) when
  its role attribute is on the same line; the shadow goes with the component.
  The line with the shadow is usually a different line, so it is counted
  here.
- Halo rings (`shadow-[0_0_0_3px_color-mix(…var(--warning)…)]`,
  `plugins/connect/app.tsx:282`, `:284`) are status marks:
  [status-marks](status-marks.md) (`StatusDot`). The rules here skip them.
- Focus drawn as a box shadow (`ring-*`, `0 0 0 3px` field halos) is
  [focus-rings](focus-rings.md). Selection drawn as a box shadow (canvas
  `0 0 0 2px var(--ring)`) stays; the drop-shadow rule only matches shadows
  with a blur.
- A thumb inside a hand-made switch or segmented control goes with the element
  ([switches](switches.md), [segmented-controls](segmented-controls.md)):
  `canvas/app.css:908` (`.cnv-switch-thumb`) and `canvas/editor.css:684`.
  They are counted here until that family moves them.
- A shadow written as the fallback of a host token
  (`var(--material-shadow-float, 0 24px …)` at `skill-discovery/app.css:1518`,
  `var(--pill-shadow, …)` at `workdesk/app.css:246`) is counted on
  [token-fallbacks](token-fallbacks.md); the rule here skips layers inside a
  `var(…, …)`. The role advice in the table below still applies.

## Recipe

There is nothing to import. Pick the replacement by what the surface does, not
by how large the old shadow was.

| The surface | Replace the shadow with | And |
| --- | --- | --- |
| A card in a page | `shadow-card` | Prefer [Card](../components/card.md) |
| A control (button, chip, segment thumb) | `shadow-control`; `shadow-control-primary` on the ink button | Prefer the shared control |
| Floats over content: menu, popover, floating toolbar, hover panel, sticky pill | `shadow-(--material-shadow-raised)` | `bg-(--material-raised)` and `[backdrop-filter:var(--material-raised-filter)]`, or the shared [Popover](../components/popover.md) |
| Takes over: modal, update prompt, onboarding stage | `shadow-(--material-shadow-float)` | `bg-surface-elevated`, or [Dialog](../components/dialog.md) |
| Sits on the composer or is dragged | `shadow-lift` | |
| A 1 px top or bottom edge drawn as a shadow | `border-t border-border-seam` (or `border-b`) | Adds 1 px of layout; check the height |

### A. Arbitrary Tailwind shadows

```tsx
// Before (StickyUserMessage.tsx:363): a pill that floats over the transcript
… bg-surface-recessed-solid px-2.5 text-left shadow-[0_8px_20px_-12px_var(--shadow-color)] …

// After
… bg-surface-recessed-solid px-2.5 text-left shadow-(--material-shadow-raised) …
```

| Site | Replace with |
| --- | --- |
| `StickyUserMessage.tsx:363` | `shadow-(--material-shadow-raised)` |
| `GitDiffCardHeader.tsx:325` `shadow-[inset_0_1px_0_var(--border)]` on a stuck header | `border-t border-border-seam`; the border adds 1 px, so check the sticky offset |
| `AppCommandShortcutOverlay.tsx:221` `shadow-[0_1px_0_var(--border)]` on a keycap | The shared `Kbd` ([keycaps](keycaps.md)) |

### B. Scale shadows on a role surface

```tsx
// Before (ThreadTableOfContents.tsx:1405): a popover body
<div className="rounded-lg border border-border bg-popover p-1 shadow-lg">

// After
<div className="rounded-lg bg-(--material-raised) p-1 shadow-(--material-shadow-raised) [backdrop-filter:var(--material-raised-filter)]">
```

The material shadow draws its own 0.5 px edge (`inset 0 0 0 0.5px var(--material-line)`),
so drop `border border-border` with it. Better, render the shared `Popover`
or build on `MENU_CONTENT_BASE_CLASS` ([menus-and-popovers](menus-and-popovers.md)).

| Sites | Role | Replace with |
| --- | --- | --- |
| `ThreadTableOfContents.tsx:1366`, `:1405`, `TimelineSelectionMenu.tsx:24`, `ThreadContextWindowIndicator.tsx:78`, `DesktopZoomIndicator.tsx:69`, `MicrophonePreferencesPopoverContent.tsx:24`, `tasks-editor.tsx:612`, `:646`, `team-chat/app/ChannelTimeline.tsx:952`, `MessageComposer.tsx:945`, `:1267`, `workspace-github/components/workbench.tsx:506`, `plugin-api-docs/src/surface-card.tsx:131`, `voice-mode/app.tsx:202`, `tasks/views/detail/attachments.tsx:160`, `:170` | Floating | `shadow-(--material-shadow-raised)` and the raised material |
| `AppUpdateHost.tsx:211`, `ServerMoveOverlayView.tsx:123`, `OnboardingStage.tsx:449`, `AppShellFrame.tsx:35` (the skip link) | Taking over, or a floating prompt | `shadow-(--material-shadow-float)` with `bg-surface-elevated`; the skip link: raised |
| `ArchiveStorageCleanupBannerHost.tsx:258` | A floating banner | `shadow-(--material-shadow-raised)` |
| `team-chat/app/MessageComposer.tsx:913` | The composer | `shadow-(--material-shadow-raised)` (Elevation lists the composer as raised) |
| `tasks/views/board/index.tsx:414` (a card while dragged), `tasks/views/detail/attachments.tsx:157` (an image in a lightbox) | Dragged; media | `shadow-lift`; ask for the image |

### C. Plugin CSS and style objects

| Site | Selector | Replace with |
| --- | --- | --- |
| `canvas/app.css:75` | floating toolbar | `var(--material-shadow-raised)` |
| `canvas/app.css:1010`, `:1028`, `:1198`, `:1244` | islands and their labels over the board (`:1028` and `:1244` are the selected state) | `var(--material-shadow-raised)`; `rgb(0 0 0 / 0.5)` → `var(--shadow-color)` if a stronger selected shadow stays |
| `canvas/app.css:908` | `.cnv-switch-thumb` | The shared `Switch` ([switches](switches.md)) |
| `canvas/editor.css:684`, `workdesk/app.css:246` | segmented thumbs | `var(--shadow-control)`, or `SegmentedControl`; drop the `--pill-shadow` fallback |
| `storage-retention/src/worktrees/style.css:777` | `.wt-side-popover` | `var(--material-shadow-raised)` |
| `chat-topics/task-manager.css:52`, `:53` | `.ct-task-overview` (two layers) | `var(--material-shadow-raised)` |
| `self-improvement/app.css:32` | `.self-improvement-panel` | `var(--material-shadow-raised)` |
| `state-machines/src/styles/inspector.css:34` | `.stm-floating-panel`, casts left | No left-casting token: leave it (see [Open questions](#open-questions)). It already uses `--shadow-color`. |
| `state-machines/src/styles/attention.css:254` | primary button | `var(--shadow-control-primary)` (or the shared `Button`) |
| `skill-discovery/app.css:1518` | `.sd-modal-dialog` | `var(--material-shadow-float)` without the fallback (or [Dialog](../components/dialog.md)) |
| `apps/app/src/lib/split-drag/splitDragSession.ts:335` | drag ghost | `"var(--material-shadow-raised)"` |

```css
/* Before: standalone-plugins/self-improvement/app.css:32 */
box-shadow: 0 6px 32px rgb(0 0 0 / 18%);
/* After */
box-shadow: var(--material-shadow-raised);
```

### D. Scale shadows in plugin CSS

The CSS form of variant B. Every match is a surface that floats over the
page, so the material shadow replaces it. Where the rule already sets
`background: var(--material-raised, …)` (the Canvas project panels), the
pair is complete once the shadow moves; drop the fallback on the
background too ([token-fallbacks](token-fallbacks.md)).

```css
/* Before: standalone-plugins/chat-topics/app.css:2172 (.ct-hint, a fixed popover) */
box-shadow: var(--shadow-md);
/* After */
box-shadow: var(--material-shadow-raised);
```

| Site | Selector | Replace with |
| --- | --- | --- |
| `canvas/project.css:435`, `:504`, `:884`, `:1356` | `.cnv-project-toast`, `.cnv-project-journal`, `.cnv-project-exit`, `.cnv-project .cnv-workbench` (absolute panels over the board) | `var(--material-shadow-raised)` |
| `canvas/project.css:1228` | `.cnv-project-attention`, last layer after an attention halo | Keep the halo layer, replace `var(--shadow-md)` with `var(--material-shadow-raised)` |
| `canvas/project.css:1578`, `:1588` | `.cnv-project-load-status[data-loading]`, `.cnv-load-card` | `var(--material-shadow-raised)` |
| `chat-topics/app.css:1563` | `.ctf-pill`, a sticky ink pill | `var(--material-shadow-raised)`, or ask: an ink fill with no material |
| `chat-topics/app.css:2172`, `skill-discovery/app.css:209`, `state-machines/src/styles/graph.css:794`, `callback-links-dom.ts:220` | `.ct-hint`, `.sd-filter-fields`, `.stm-shortcuts`, the Needs-you callback card (all `bg-popover`-like, absolute or fixed) | `var(--material-shadow-raised)` |
| `sentry/src/ui/style.css:627` | `.sentry-dialog` | `var(--material-shadow-float)`, or [Dialog](../components/dialog.md) |

### Scale shadows not counted here

`shadow-xs` and `shadow-sm` (33 and 23 uses), and `var(--shadow-xs)` and
`var(--shadow-sm)` in plugin CSS, are mostly on controls and chips;
`shadow-2xs` only in `plugins/tasks`. Change them with the element:
a hand-made control to the shared control ([buttons](buttons.md)), a chip to
[label-chips](label-chips.md), a card to [cards](cards.md). The rule here only
counts `shadow-md` and larger (`var(--shadow-md)` and larger in CSS), which
are never right on a control.

## Leave alone

| Site | Why |
| --- | --- |
| `sidebar.tsx:153` `shadow-[inset_0_1px_0_color-mix(in_oklab,var(--ink)_4%,transparent)]` | The dark top highlight of the work card; no token. The rule skips it. |
| `shadow-[inset_0_0_0_0.5px_var(--surface-selected-border)]` (2) | A selected edge drawn as a shadow; [States](../foundations/states.md) allows it. The rule skips it. |
| `inset-shadow-[…]` in [`team-chat/app/depth.ts`](../../../plugins/team-chat/app/depth.ts) lines 4 and 8 | Sunken wells; no token. The rule does not match `inset-shadow-`. |
| `shadow-none` | Removes a component shadow on purpose. |
| `0 0 0 Npx` rings and halos in CSS (no blur) | Selection marks, status halos or focus; see the owners above. |
| `app.css` sheen and glow, `onboarding-brand.css`, `chime` flash | Decoration, not elevation. |
| `packages/shared-ui/src/components/ui/*` (the literal shadows in `switch.tsx`, `slider.tsx`, `drawer.tsx`) | The owners; see [Open questions](#open-questions). |
| `plugins/agent-annotations/page-script.ts`, `plugins/theme-preview`, `plugins/plugin-api-docs/src/wireframes.tsx` | Third-party pages and mock-ups. |

## Check your work

- **Tests.** `node scripts/build-queue.mjs --label shadows -- pnpm --filter @omnyo/app test <file>`
  for each changed app file with a test (no `--` before the file, or Vitest
  ignores it and runs every test); plugin tests with
  `pnpm --filter <package name> test` through the queue. `theme.test.ts`
  guards the scale (every step has a blur) and the materials.
- **Catalog.** `pnpm --filter @omnyo/app storybook`, Foundations → Elevation
  (`foundations--elevation`): compare against the ladder.
- **Light and dark.** Dark shadows are stronger black; check that floating
  surfaces separate from the canvas in both, and that the material edge is
  visible.
- **Reduce Transparency and increased contrast.** The raised material turns
  opaque and the filter turns off; nothing should become unreadable.
- **Forced colours.** Shadows do not paint; Radix popper content gets a
  `CanvasText` outline. A hand-placed floating surface needs a real border
  to stay visible: check that one is still there.
- **Coarse pointer.** No change.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "tw-arbitrary-shadow",
      "pattern": "(?<![\\w-])(?:[\\w\\[\\]&>=/()-]+:)*shadow-\\[",
      "unless": "--surface-selected-border|var\\(--ink\\)_4%|shadow-\\[0_0_0_\\d+px_color-mix|backdrop-blur",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/theme-preview",
        "plugins/plugin-api-docs/src/wireframes.tsx"
      ],
      "note": "Variant A: `shadow-[…]`. Replace by role: raised material, a seam border, or the shared `Kbd`."
    },
    {
      "id": "tw-scale-shadow",
      "pattern": "(?<![\\w-])(?:[\\w\\[\\]&>=/()-]+:)*shadow-(?:md|lg|xl|2xl)(?![\\w-])",
      "unless": "backdrop-blur",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/theme-preview",
        "plugins/plugin-api-docs/src/wireframes.tsx"
      ],
      "note": "Variant B: a scale shadow on a floating, modal or dragged surface. Use the material shadow for its role, or the shared component."
    },
    {
      "id": "css-drop-shadow",
      "pattern": "(?<=(?:box-shadow:|boxShadow:|^|,)\\s*[\"'`]?\\s*)(?:inset\\s+)?-?\\d+(?:\\.\\d+)?(?:px)?\\s+-?\\d+(?:\\.\\d+)?(?:px)?\\s+(?:0?\\.\\d+|[1-9]\\d*(?:\\.\\d+)?)px(?:\\s+-?\\d+(?:\\.\\d+)?(?:px)?)?\\s+(?:rgba?\\(|hsla?\\(|#[0-9a-fA-F]|color-mix\\(|var\\(--)",
      "unless": "var\\(--[\\w-]+\\s*,",
      "fileTypes": ["css", "ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/ui/theme.css",
        "apps/app/src/components/onboarding/onboarding-brand.css",
        "plugins/agent-annotations/page-script.ts",
        "plugins/theme-preview"
      ],
      "note": "Variant C: a shadow layer with a blur written out in CSS or a style object. Replace by role with `var(--shadow-card)`, `var(--shadow-control)`, `var(--material-shadow-raised)` or `var(--material-shadow-float)`."
    },
    {
      "id": "css-scale-shadow",
      "pattern": "(?:box-shadow:\\s*|^\\s*)var\\(--shadow-(?:md|lg|xl|2xl)\\)(?=\\s*[;,]|\\s*$)",
      "fileTypes": ["css", "ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/ui/theme.css",
        "plugins/agent-annotations/page-script.ts",
        "plugins/theme-preview"
      ],
      "note": "Variant D: `var(--shadow-md)` or larger as a layer in plugin CSS, all on floating panels, toasts and dialogs. Use `var(--material-shadow-raised)` or `var(--material-shadow-float)`. Fallbacks (`var(--material-shadow-raised, var(--shadow-lg))`) are counted on token-fallbacks and do not match."
    }
  ],
  "sites": []
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**56 matching lines in 37 files** (app 19 · plugins 15 · standalone plugins 22).

### `tw-arbitrary-shadow` — 3 lines in 3 files

Variant A: `shadow-[…]`. Replace by role: raised material, a seam border, or the shared `Kbd`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/commands/AppCommandShortcutOverlay.tsx](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) | 221 |
| [apps/app/src/components/git-diff/GitDiffCardHeader.tsx](../../../apps/app/src/components/git-diff/GitDiffCardHeader.tsx) | 325 |
| [apps/app/src/components/thread/timeline/StickyUserMessage.tsx](../../../apps/app/src/components/thread/timeline/StickyUserMessage.tsx) | 363 |

### `tw-scale-shadow` — 26 lines in 20 files

Variant B: a scale shadow on a floating, modal or dragged surface. Use the material shadow for its role, or the shared component.

| File | Lines |
| --- | --- |
| [apps/app/src/components/app-update/AppUpdateHost.tsx](../../../apps/app/src/components/app-update/AppUpdateHost.tsx) | 225 |
| [apps/app/src/components/app-update/DesktopUpdatePromptHost.tsx](../../../apps/app/src/components/app-update/DesktopUpdatePromptHost.tsx) | 193 |
| [apps/app/src/components/layout/AppShellFrame.tsx](../../../apps/app/src/components/layout/AppShellFrame.tsx) | 35 |
| [apps/app/src/components/layout/DesktopZoomIndicator.tsx](../../../apps/app/src/components/layout/DesktopZoomIndicator.tsx) | 69 |
| [apps/app/src/components/machines/ServerMoveOverlayView.tsx](../../../apps/app/src/components/machines/ServerMoveOverlayView.tsx) | 123 |
| [apps/app/src/components/onboarding/OnboardingStage.tsx](../../../apps/app/src/components/onboarding/OnboardingStage.tsx) | 488 |
| [apps/app/src/components/promptbox/MicrophonePreferencesPopoverContent.tsx](../../../apps/app/src/components/promptbox/MicrophonePreferencesPopoverContent.tsx) | 24 |
| [apps/app/src/components/storage/ArchiveStorageCleanupBannerHost.tsx](../../../apps/app/src/components/storage/ArchiveStorageCleanupBannerHost.tsx) | 262 |
| [apps/app/src/components/thread/timeline/ThreadContextWindowIndicator.tsx](../../../apps/app/src/components/thread/timeline/ThreadContextWindowIndicator.tsx) | 72 |
| [apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx](../../../apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx) | 26 |
| [apps/app/src/components/thread/toc/ThreadTableOfContents.tsx](../../../apps/app/src/components/thread/toc/ThreadTableOfContents.tsx) | 1386, 1425 |
| [plugins/agent-annotations/page-script.ts](../../../plugins/agent-annotations/page-script.ts) | 48 |
| [plugins/plugin-api-docs/src/surface-card.tsx](../../../plugins/plugin-api-docs/src/surface-card.tsx) | 131 |
| [plugins/tasks/editor/tasks-editor.tsx](../../../plugins/tasks/editor/tasks-editor.tsx) | 712, 766 |
| [plugins/tasks/views/board/index.tsx](../../../plugins/tasks/views/board/index.tsx) | 414 |
| [plugins/tasks/views/detail/attachments.tsx](../../../plugins/tasks/views/detail/attachments.tsx) | 124, 126, 137 |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 952 |
| [plugins/team-chat/app/MessageComposer.tsx](../../../plugins/team-chat/app/MessageComposer.tsx) | 955, 1007, 1356 |
| [plugins/voice-mode/app.tsx](../../../plugins/voice-mode/app.tsx) | 202 |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | 521 |

### `css-drop-shadow` — 12 lines in 8 files

Variant C: a shadow layer with a blur written out in CSS or a style object. Replace by role with `var(--shadow-card)`, `var(--shadow-control)`, `var(--material-shadow-raised)` or `var(--material-shadow-float)`.

| File | Lines |
| --- | --- |
| [apps/app/src/app.css](../../../apps/app/src/app.css) | 1152, 1153 |
| [apps/app/src/components/sidebar/glassy/app-picker.css](../../../apps/app/src/components/sidebar/glassy/app-picker.css) | 281 |
| [apps/app/src/lib/split-drag/splitDragSession.ts](../../../apps/app/src/lib/split-drag/splitDragSession.ts) | 335 |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 774 |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 75, 966, 984 |
| [standalone-plugins/chat-topics/task-manager.css](../../../standalone-plugins/chat-topics/task-manager.css) | 48, 49 |
| [standalone-plugins/state-machines/src/styles/attention.css](../../../standalone-plugins/state-machines/src/styles/attention.css) | 254 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 34 |

### `css-scale-shadow` — 15 lines in 7 files

Variant D: `var(--shadow-md)` or larger as a layer in plugin CSS, all on floating panels, toasts and dialogs. Use `var(--material-shadow-raised)` or `var(--material-shadow-float)`. Fallbacks (`var(--material-shadow-raised, var(--shadow-lg))`) are counted on token-fallbacks and do not match.

| File | Lines |
| --- | --- |
| [plugins/ask-user-question/src/sidebar/callback-links-dom.ts](../../../plugins/ask-user-question/src/sidebar/callback-links-dom.ts) | 166 |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 1154, 1200 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 421, 490, 870, 1214, 1342, 1563, 1573 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 1677, 2311 |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 629 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 209 |
| [standalone-plugins/state-machines/src/styles/graph.css](../../../standalone-plugins/state-machines/src/styles/graph.css) | 794 |

<!-- inventory:end -->

## Open questions

- `packages/shared-ui` writes literal shadows in `switch.tsx`, `slider.tsx`
  and `drawer.tsx` (the light drawer uses
  `shadow-[0_-12px_36px_-8px_<ink 18% α>,0_-2px_10px_-2px_<ink 8% α>]`), so
  a plugin thumb or drawer has no role token to copy. **Until decided:**
  leave the shared-ui shadows, and move plugin thumbs and drawers onto the
  shared `Switch`, `Slider` and `Drawer` instead of copying a shadow.
- No token casts sideways from a right-hand panel (`.stm-floating-panel`,
  `inspector.css:34`, `-16px 0 32px -28px`). `--material-drawer-shadow`
  (`theme.css:1075`) casts the other way, to the right, and is much heavier
  (`12px 0 36px -8px` ink 18 %), and nothing reads it. **Until decided:**
  leave the `.stm-floating-panel` shadow as it is.
- [Elevation](../foundations/elevation.md) leaves open whether every
  `bg-popover` floating panel should become the translucent raised material
  or some must stay opaque. **Until decided:** move variant B to the raised
  material, as the Elevation rule says.
