# Keycaps

Hand-styled `<kbd>` elements and local keycap components move onto `Kbd`. Target: [Keyboard hint](../components/kbd.md).

`Kbd` is one 20 px cap (`h-5 min-w-5 px-1`, 12 px `text-xs`, `rounded-sm`), `aria-hidden` by default, hidden on a phone, in two looks: `keycap` (1 px `--material-line` border on `bg-surface-raised`) for a hint that stands alone, and `soft` (`bg-state-hover`, no border) at the end of a row or inside a button. Every hand-written copy below differs from it in height (16 to 28 px), type (10, 10.5, 11, 12 px, mono or sans), radius (4, 5 px) or colour, and most are read aloud by screen readers.

Menu shortcut columns are not this family: `DropdownMenuShortcut`, `ContextMenuShortcut` and `CommandShortcut` already own them (`SidebarListHeader.tsx` `RailJumpShortcutHint` is correct as it is).

Ownership: a `<kbd>` inside a plugin button, and the CSS for it (`.ctf-button kbd`, `.ctf-choice kbd`), is counted here, not by [buttons](buttons.md), which skips `kbd` lines. The button around it is buttons' or [option-cards](option-cards.md)'.

## Spot it

| Variant | Real snippet | Where |
| --- | --- | --- |
| A local keycap component | `<kbd className="inline-flex h-5 min-w-5 … rounded-sm border border-(--material-line) bg-surface-raised px-1.5 font-sans text-[11px] … pointer-coarse:hidden">` | `apps/app/src/components/thread/decision-view/DecisionView.tsx` `KeyHint`; `standalone-plugins/workspace-github/components/glyphs.tsx` `Kbd` (`h-4 min-w-4 … font-mono text-2xs font-medium`, used 8 times in `components/workbench.tsx`) |
| A soft pill copied from `Kbd` | `"pointer-events-none inline-flex … rounded-sm bg-state-hover px-1.5 py-1 font-sans text-xs … text-subtle-foreground opacity-60"` | `apps/app/src/components/commands/AppCommandShortcutHint.tsx` `AppCommandShortcutPill` (and `AppCommandShortcutHint`, which wraps it); used in 17 files: `AppLayout`, `WindowRightPanelToggle`, `ModelReasoningPicker`, `ComposerSuggestion`, `PromptBoxInternal`, `composer-terminal`, `FilePreview`, `NewTabActions`, `NewTabFileSearch`, `ThreadSecondaryPanel`, `KeyboardSettingsSection`, `RailToolsLauncher`, `SidebarHistoryNavigationControls`, `ThreadWorkspaceOpenButton`, `TerminalFrame`, `RootComposeView`, `ThreadDetailHeader` |
| Bare shortcut text at the end of a row | `<kbd className="text-xs text-muted-foreground">{shortcut.label}</kbd>` | `standalone-plugins/chat-groups/app.tsx` `ChatRow`; `standalone-plugins/branch-tree/app.tsx` (`text-[10px]`); `standalone-plugins/chat-topics/app.tsx` (`text-[11px]`); `apps/app/src/components/sidebar/AccountCard.tsx` Settings row (`font-sans text-[11px]`) |
| A hint inside a button | `<kbd className="hidden @lg:inline rounded bg-background px-1 text-2xs …">⌘F</kbd>` | `plugins/team-chat/app.tsx` search button |
| A hint on a filled primary button | `<kbd className="ml-1 hidden rounded bg-primary-foreground/15 px-1 py-0.5 font-mono text-[10px] sm:inline">⌘↵</kbd>` | `standalone-plugins/report-bug/app.tsx` Send report |
| "Press / to search" in a field, styled by plugin CSS | `<kbd className="cnv-project-kbd" title="Press / to focus" aria-hidden="true">/</kbd>` with `.cnv-project-kbd { padding: 0 6px; border: 1px solid var(--border); border-radius: 5px; font-family: var(--font-mono, …); font-size: var(--text-2xs) }` | `standalone-plugins/canvas/components/project-chat.tsx`, `canvas/project.css` (three rules); `standalone-plugins/skill-discovery/library-page.tsx` with `.sd-search kbd` in `skill-discovery/app.css` (two rules) |
| Digit hints in choice buttons, styled by plugin CSS | `<kbd>{choice.digit}</kbd>` with `.ctf-choice kbd, .ctf-button kbd { font-size: 10.5px; font-weight: 650; color: var(--ctf-label3) }` | `standalone-plugins/chat-topics/components/feed.tsx`, `components/answer-card.tsx`; CSS in `chat-topics/app.css` (`.ctf-row-act kbd`, `.ctf-choice kbd`, `.ctf-button kbd`, `.ctf-answer-option[data-recommended] kbd`, and `kbd` inside the two `:is(.ct-age, …, kbd)` hide lists). No `.ctf-row-act` or `.ctf-button` holds a `<kbd>` today, so `app.css:1238` and `:2097` are dead; delete them now |
| A shortcut written as plain text in a hint line | `<span className="text-2xs text-subtle-foreground">⌘↵ to send</span>` | `standalone-plugins/workspace-github/components/inspector.tsx:748` `CommentBox`; `apps/app/src/components/sharing/ThreadCommentsPanel.tsx:487` ("Cmd/Ctrl+Enter to send") |
| A shortcut list | `<dt><kbd className="stm-kbd">{keys}</kbd></dt>` with `.stm-kbd { height: 18px; padding: 0 5px; border-radius: 5px; background: var(--surface-recessed); font-family: var(--font-mono, …) }` | `standalone-plugins/state-machines/src/ui/graph/Canvas.tsx` shortcuts dialog, `state-machines/src/styles/graph.css` |

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app/src`, `packages/*` | `import { Kbd } from "@omnyo/shared-ui/kbd";` |
| `plugins/*` | `import { Kbd } from "@/components/ui/kbd";` Required in the forkable plugins listed in `scripts/forkable-plugins.json`; elsewhere follow the file's other shared imports. |
| `standalone-plugins/*` | `import { Kbd } from "@omnyo/shared-ui/kbd";` (every standalone plugin in this repository imports `@omnyo/shared-ui/<module>`; none use `@/`). The plugin's `package.json` needs `"@omnyo/shared-ui": "workspace:*"`; the ones above already have it. |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/kbd.json` (from `packages/plugin-registry/r/kbd.json`, which needs `utils`), then `@/components/ui/kbd`. |

### Every variant

1. Replace the element with `<Kbd>`; keep the text as one string per shortcut (`⌘⇧P`, `Esc`). `Kbd` is `aria-hidden="true"` unless you pass `aria-hidden={false}`.
2. Pick the look: `variant="soft"` at the end of a row or inside a button, after the label; the default `keycap` when the hint stands alone (an empty field, a hint line, a list).
3. Delete every class that sets height, padding, type size, font, weight, colour, border, radius or opacity. Keep only placement: margins, `absolute` position, `hidden` plus a container or breakpoint variant (`hidden @lg:inline-flex`, not `@lg:inline`: `Kbd` is `inline-flex`).
4. Put `aria-keyshortcuts` on the control the shortcut belongs to (`Meta+F`, `Meta+Enter`, `Escape`, `/`). In the app, `useAppCommandShortcut(id)` returns `{ label, ariaKeyshortcuts }`: `label` goes into the `Kbd`, `ariaKeyshortcuts` onto the control.
5. Delete the plugin CSS rule once its last `kbd` is gone. Remove `kbd` from shared selector lists such as chat-topics' `:is(.ct-age, …, kbd)` only if no other `kbd` remains in that row.

### Local keycap component → `Kbd`

```tsx
// Before: DecisionView.tsx
function KeyHint({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-sm border border-(--material-line) bg-surface-raised px-1.5 font-sans text-[11px] tabular-nums text-subtle-foreground pointer-coarse:hidden">
      {children}
    </kbd>
  );
}

// After: delete KeyHint and render the shared part where it was used
import { Kbd } from "@omnyo/shared-ui/kbd";

<Kbd>{index + 1}</Kbd>            // in an option card (885, 1156), as question-form draws it
<Kbd variant="soft">esc</Kbd>     // inside the Back to chat button (458)
```

`KeyHint` is used three times. The two option-card hints keep the `keycap` look, which `question-form`'s option cards already use and which [option-cards](option-cards.md) will bring with it. The `esc` hint sits inside a ghost button, so it takes `soft`, as the Kbd rules ask. `KeyHint` hides on every coarse pointer; `Kbd` hides on phones only (`max-md:pointer-coarse:hidden`), so the hint now shows on tablets. That is intended: a tablet can have a keyboard, and only a phone has none (`kbd.tsx:14`). Workspace GitHub's own `Kbd` has the same name: delete it from `components/glyphs.tsx` and change the import in `components/workbench.tsx` to `@omnyo/shared-ui/kbd`. Its keys grow from 16 to 20 px and from 10 px mono to 12 px sans.

### Soft pill → `Kbd variant="soft"`

```tsx
// Before: AppCommandShortcutHint.tsx
<kbd
  aria-hidden={ariaHidden}
  {...(inlineHint ? { [APP_COMMAND_INLINE_HINT_ATTRIBUTE]: "" } : {})}
  className={cn(APP_COMMAND_SHORTCUT_HINT_CLASS, className)}
>
  {shortcut.label}
</kbd>

// After: keep the exported names, so its 17 calling files do not change
<Kbd
  variant="soft"
  aria-hidden={ariaHidden}
  {...(inlineHint ? { [APP_COMMAND_INLINE_HINT_ATTRIBUTE]: "" } : {})}
  className={className}
>
  {shortcut.label}
</Kbd>
```

Delete `APP_COMMAND_SHORTCUT_HINT_CLASS`. The pill loses `opacity-60` and `px-1.5 py-1`; it becomes 20 px high. `Kbd` passes `data-*` attributes through, so the inline-hint attribute keeps working. Keep the `animate-in fade-in-0 duration-(--motion-duration-fast)` that `AppCommandShortcutHint` adds: it is an entrance, not a restyle.

### Bare shortcut text in a row → `Kbd variant="soft"`

```tsx
// Before: standalone-plugins/chat-groups/app.tsx
{shortcut !== null ? (
  <kbd className="text-xs text-muted-foreground">{shortcut.label}</kbd>
) : null}

// After
import { Kbd } from "@omnyo/shared-ui/kbd";

{shortcut !== null ? <Kbd variant="soft">{shortcut.label}</Kbd> : null}
```

Keep attributes the row needs, such as chat-topics' `data-ct-trailing=""`. Do the same for `branch-tree/app.tsx`, `chat-topics/app.tsx` and `AccountCard.tsx`.

### Hint inside a button

```tsx
// Before: plugins/team-chat/app.tsx
<kbd className="hidden @lg:inline rounded bg-background px-1 text-2xs font-normal text-muted-foreground">⌘F</kbd>

// After: also add aria-keyshortcuts="Meta+F" to the <button>
<Kbd variant="soft" className="hidden @lg:inline-flex">⌘F</Kbd>
```

### "/" hint in a field → `Kbd`

```tsx
// Before: standalone-plugins/canvas/components/project-chat.tsx
<kbd className="cnv-project-kbd" title="Press / to focus" aria-hidden="true">/</kbd>

// After
<Kbd className="shrink-0">/</Kbd>
```

Drop the `title`: the element is hidden from screen readers and takes no pointer events, so the tooltip never shows. Delete `.cnv-project-kbd` (`project.css`, three rules) but keep its behaviour: the field hides the hint while focused (`.cnv-project-chat-field:focus-within .cnv-project-kbd { display: none }`) and on narrow layouts. Express that with a class on the `Kbd`, for example `group-focus-within/field:hidden` on a field marked `group/field`. Skill Discovery's `<kbd aria-hidden="true">/</kbd>` becomes `<Kbd>/</Kbd>`; delete `.sd-search kbd` and its `@media` copy in `app.css`.

### Digit hints in choice buttons → `Kbd variant="soft"`

```tsx
// Before: standalone-plugins/chat-topics/components/feed.tsx
<button type="button" className="ctf-choice" aria-keyshortcuts={String(choice.digit)} …>
  <kbd>{choice.digit}</kbd>
  {choice.label}
</button>

// After
<button type="button" className="ctf-choice" aria-keyshortcuts={String(choice.digit)} …>
  {choice.label}
  <Kbd variant="soft">{choice.digit}</Kbd>
</button>
```

The hint moves after the label, as the Kbd rules ask. `AnswerCard` (`answer-card.tsx`) is an agent-question option list, which `DESIGN.md` says must use `@omnyo/shared-ui/question-form`; when the [option cards](option-cards.md) family moves it, its digit hint comes from `question-form` (which already renders `Kbd`) and this site disappears. Leave its digit hint for that family. Its recommended option is a filled button today (`[data-recommended]`, `answer-card.tsx:64`), where the soft fill loses contrast, but `question-form` marks the recommended option with `RecommendedPill` (`question-form.tsx:836`), not a fill, so the problem goes away with the move.

### Shortcut in a hint line → `Kbd`

```tsx
// Before: standalone-plugins/workspace-github/components/inspector.tsx CommentBox
<span className="text-2xs text-subtle-foreground">⌘↵ to send</span>

// After: the hint stands alone, so keycap
<span className="flex items-center gap-1 text-2xs text-subtle-foreground">
  <Kbd>⌘↵</Kbd> to send
</span>
```

Put `aria-keyshortcuts="Meta+Enter"` on the textarea. `ThreadCommentsPanel.tsx` writes "Cmd/Ctrl+Enter" for every platform; use `modifierSubmitShortcutLabel()` (`apps/app/src/components/promptbox/modifier-submit-shortcut.ts`) for the `Kbd` and `modifierSubmitShortcutAria()` for `aria-keyshortcuts`.

### Shortcut list → `Kbd aria-hidden={false}`

```tsx
// Before: standalone-plugins/state-machines/src/ui/graph/Canvas.tsx
<dt><kbd className="stm-kbd">{keys}</kbd></dt>

// After: the keys are the content here, so screen readers must read them
<dt><Kbd aria-hidden={false}>{keys}</Kbd></dt>
```

Delete `.stm-kbd` from `styles/graph.css`. Keep `.stm-shortcut-row` (the `dl` row layout).

### When `Kbd` lacks what a site needs

Do not keep a local copy. Add the size or variant to `packages/shared-ui/src/components/ui/kbd.tsx` (`VARIANT_CLASS`), its catalog page `apps/app/src/components/ui/kbd.stories.tsx` and [Keyboard hint](../components/kbd.md) in one commit, then migrate. Two sites wait on such a decision: the hint on a filled primary button (Report bug) and the per-key caps of the shortcut overlay (see Leave alone).

## Leave alone

| Site | Why |
| --- | --- |
| `apps/app/src/components/commands/AppCommandShortcutOverlay.tsx` `Keycaps` | Per-key physical caps at 18 px and 28 px with a 1 px bottom shadow, for the shortcut sheet. `Kbd` has one 20 px size and one cap per shortcut. Leave until `Kbd` gets a large per-key size (Open questions on [Keyboard hint](../components/kbd.md)). The inventory excludes this file. |
| `apps/app/src/components/layout/WindowTopRowControls.tsx`, `apps/app/src/components/sidebar/SidebarHistoryNavigationControls.tsx` (`<kbd className="font-sans leading-4 tabular-nums">` inside `TooltipContent`) | Shortcut text inside a tooltip. The Kbd page keeps these as inline text until it is decided whether a tooltip shortcut is a `Kbd`. The inventory skips this class string. Their `TooltipContent className="px-1.5 py-1"` is a [tooltips](tooltips.md) site. |
| `plugins/plugin-api-docs/src/wireframes.tsx` | A drawing of the product, not the product. Change it only if the wireframe should copy `Kbd` exactly. Excluded. |
| `DropdownMenuShortcut`, `ContextMenuShortcut`, `CommandShortcut` | Already the shared menu shortcut column. |
| `packages/shared-ui/src/components/ui/question-form.tsx` and the command palette (`CommandPaletteBody.tsx`, `ThreadSearchPaletteMode.tsx`) | Already use `Kbd`. |

## Check your work

- Search: `node scripts/design-system-inventory.mjs --page keycaps.md --preview` lists what is left.
- App tests, one file at a time through the queue, for example `node scripts/build-queue.mjs --label keycaps -- pnpm --filter @omnyo/app exec vitest run --config vitest.config.ts src/components/commands/CommandPalette.test.tsx` (palette hints, hidden on compact layouts) and `src/components/commands/AppCommandShortcutOverlay.test.tsx`, plus the test beside any file you touched (`src/components/thread/decision-view/*.test.tsx` for `KeyHint`).
- Plugin tests: `node scripts/build-queue.mjs --label keycaps -- pnpm --filter <package> test`. Packages: `omnyo-plugin-workspace-github` (`tests/app.test.tsx`), `omnyo-plugin-chat-topics` (`tests/row-trailing.test.ts` checks trailing row marks), `omnyo-plugin-chat-groups`, `omnyo-plugin-branch-tree`, `omnyo-plugin-canvas`, `omnyo-plugin-skill-discovery`, `omnyo-plugin-state-machines`, `omnyo-plugin-omnyo--report-bug`, `omnyo-plugin-team-chat`.
- Catalog: `pnpm --filter @omnyo/app storybook`, Components → Keyboard hint (`components--kbd--overview`). Compare your hint with the `keycap` and `soft` specimens.
- Light and dark: the soft fill and `text-subtle-foreground` must stay readable on the row's hover and selected fills.
- Coarse pointer: on a tablet (coarse, 768 px or wider) the hint shows; on a phone it is gone. No label may depend on it.
- Forced colours: the keycap border turns `CanvasText`; inside a highlighted or `aria-selected="true"` row the hint draws Canvas on CanvasText.
- Screen reader: hints are silent; the control announces its shortcut from `aria-keyshortcuts`. Only the state-machines shortcut list reads its keys.

## Inventory

```inventory
{
  "rules": [
    {"id": "per-key-chord", "tag": "kbd", "pattern": "", "paths": ["apps/app/src/components/commands/AppCommandShortcutOverlay.tsx"], "leave": true, "note": "Separate chord keys use two physical sizes that the shared cap lacks."},
    {"id": "inline-tooltip-text", "tag": "kbd", "pattern": "font-sans leading-4 tabular-nums", "paths": ["apps/app/src/components/layout/WindowTopRowControls.tsx", "apps/app/src/components/sidebar/SidebarHistoryNavigationControls.tsx"], "leave": true, "note": "Keep the two inline tooltip shortcuts pending the decision below."},
    {"id": "illustrated-shortcut", "tag": "kbd", "pattern": "", "paths": ["plugins/plugin-api-docs/src/wireframes.tsx"], "leave": true, "note": "A key in a product illustration has no live shortcut."},
    {
      "id": "raw-kbd",
      "pattern": "<kbd\\b",
      "unless": "className=\"font-sans leading-4 tabular-nums\"",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui/",
        "packages/plugin-registry",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "plugins/theme-preview/",
        "apps/app/src/components/commands/AppCommandShortcutOverlay.tsx"
      ],
      "note": "A hand-written `<kbd>`, including the two local keycap components (`KeyHint`, Workspace GitHub `Kbd`) and `AppCommandShortcutPill`. Replace with `Kbd` (`keycap` alone, `soft` in a row or button)."
    },
    {
      "id": "plugin-css-kbd",
      "pattern": "(?:^|[\\s,>(])kbd\\b[^{]*[{,]\\s*$|\\.[a-z0-9-]*-kbd\\b[^{]*[{,]\\s*$",
      "paths": ["plugins", "standalone-plugins", "apps/app/src"],
      "fileTypes": ["css"],
      "note": "Plugin CSS that styles a keycap (`.cnv-project-kbd`, `.sd-search kbd`, `.stm-kbd`, chat-topics `.ctf-* kbd`). Delete once the `<kbd>` it styles is a `Kbd`."
    }
  ],
  "sites": [
    { "file": "standalone-plugins/workspace-github/components/inspector.tsx", "symbol": "CommentBox ⌘↵ to send (748)", "note": "Plain-text shortcut → `<Kbd>⌘↵</Kbd> to send`; `aria-keyshortcuts` on the textarea." },
    { "file": "apps/app/src/components/sharing/ThreadCommentsPanel.tsx", "symbol": "new comment hint (487)", "note": "\"Cmd/Ctrl+Enter to send\" → `<Kbd>{modifierSubmitShortcutLabel()}</Kbd> to send`." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**43 matching lines in 18 files** (app 3 · plugins 1 · standalone plugins 39), plus 2 listed by hand.

### `raw-kbd` — 18 lines in 14 files

A hand-written `<kbd>`, including the two local keycap components (`KeyHint`, Workspace GitHub `Kbd`) and `AppCommandShortcutPill`. Replace with `Kbd` (`keycap` alone, `soft` in a row or button).

| File | Lines |
| --- | --- |
| [apps/app/src/components/commands/AppCommandShortcutHint.tsx](../../../apps/app/src/components/commands/AppCommandShortcutHint.tsx) | 28 |
| [apps/app/src/components/sidebar/AccountCard.tsx](../../../apps/app/src/components/sidebar/AccountCard.tsx) | 416 |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | 97 |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | 628 |
| [standalone-plugins/branch-tree/app.tsx](../../../standalone-plugins/branch-tree/app.tsx) | 379 |
| [standalone-plugins/canvas/components/project-chat.tsx](../../../standalone-plugins/canvas/components/project-chat.tsx) | 891 |
| [standalone-plugins/chat-groups/app.tsx](../../../standalone-plugins/chat-groups/app.tsx) | 469 |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | 517 |
| [standalone-plugins/chat-topics/components/answer-card.tsx](../../../standalone-plugins/chat-topics/components/answer-card.tsx) | 120 |
| [standalone-plugins/chat-topics/components/answer-card.tsx](../../../standalone-plugins/chat-topics/components/answer-card.tsx) | 120 |
| [standalone-plugins/chat-topics/components/answer-card.tsx](../../../standalone-plugins/chat-topics/components/answer-card.tsx) | 120 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 930 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 930 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 930 |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 1073 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 2419 |
| [standalone-plugins/state-machines/src/ui/graph/Canvas.tsx](../../../standalone-plugins/state-machines/src/ui/graph/Canvas.tsx) | 1924 |
| [standalone-plugins/workspace-github/components/glyphs.tsx](../../../standalone-plugins/workspace-github/components/glyphs.tsx) | 203 |

### `plugin-css-kbd` — 25 lines in 4 files

Plugin CSS that styles a keycap (`.cnv-project-kbd`, `.sd-search kbd`, `.stm-kbd`, chat-topics `.ctf-* kbd`). Delete once the `<kbd>` it styles is a `Kbd`.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 1052, 1062, 1401, 1434 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 1238, 2096, 2097, 2549, 2943, 2947 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 1238, 2096, 2097, 2549, 2943, 2947 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 1238, 2096, 2097, 2549, 2943, 2947 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 120, 1196 |
| [standalone-plugins/state-machines/src/styles/graph.css](../../../standalone-plugins/state-machines/src/styles/graph.css) | 766 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | `CommentBox ⌘↵ to send (748)` | Plain-text shortcut → `<Kbd>⌘↵</Kbd> to send`; `aria-keyshortcuts` on the textarea. |
| [apps/app/src/components/sharing/ThreadCommentsPanel.tsx](../../../apps/app/src/components/sharing/ThreadCommentsPanel.tsx) | `new comment hint (487)` | "Cmd/Ctrl+Enter to send" → `<Kbd>{modifierSubmitShortcutLabel()}</Kbd> to send`. |

## Left alone on purpose

4 more sites match this family but stay as they are, for the reason in each rule. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `per-key-chord` — 1 elements in 1 files

Separate chord keys use two physical sizes that the shared cap lacks.

| File | Lines |
| --- | --- |
| [apps/app/src/components/commands/AppCommandShortcutOverlay.tsx](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) | 218 |

### `inline-tooltip-text` — 2 elements in 2 files

Keep the two inline tooltip shortcuts pending the decision below.

| File | Lines |
| --- | --- |
| [apps/app/src/components/layout/WindowTopRowControls.tsx](../../../apps/app/src/components/layout/WindowTopRowControls.tsx) | 108 |
| [apps/app/src/components/sidebar/SidebarHistoryNavigationControls.tsx](../../../apps/app/src/components/sidebar/SidebarHistoryNavigationControls.tsx) | 100 |

### `illustrated-shortcut` — 1 elements in 1 files

A key in a product illustration has no live shortcut.

| File | Lines |
| --- | --- |
| [plugins/plugin-api-docs/src/wireframes.tsx](../../../plugins/plugin-api-docs/src/wireframes.tsx) | 847 |

<!-- inventory:end -->

## Open questions

- A hint on a filled primary button has no shared look: `Kbd`'s fills lose contrast on `bg-primary`, and Report bug draws its own (`standalone-plugins/report-bug/app.tsx:1073`, `bg-primary-foreground/15`). **Until decided:** leave Report bug's hint as it is, and do not put a `Kbd` on a filled `default` button in new code.
- The [Tooltip](../components/tooltip.md) rules (`tooltip.md:128`) and the catalog Details story (`apps/app/src/components/ui/tooltip.stories.tsx:130`) put a tooltip shortcut in `Kbd variant="soft"`, while the [Keyboard hint](../components/kbd.md) page keeps it as inline text. **Until decided:** leave the inline `<kbd>` in `WindowTopRowControls.tsx:108` and `SidebarHistoryNavigationControls.tsx:100`, as Leave alone says.
