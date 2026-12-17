# Focus

Keyboard focus is always visible. Three class constants draw every focus
ring: one outside the control, one inside it, and one for text fields. Each
shows only for keyboard focus (`:focus-visible`); a text field shows it on
click too, because browsers treat any focus in a field as visible. The rings
are outlines, not box shadows, so they survive forced colours. Never write
your own ring. The ring colour, `--ring`, is on [Color](color.md).

| | |
| --- | --- |
| Source | [`focus-ring.ts`](../../../packages/shared-ui/src/components/ui/focus-ring.ts); the default ring in [`app.css`](../../../apps/app/src/app.css) (`@layer base`, `:focus-visible`); forced colours in [`theme.css`](../../../apps/app/src/components/ui/theme.css) |
| App import | `import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";` |
| Plugin import | Bundled (`plugins/*`): `import { FOCUS_RING_CLASS } from "@/components/ui/focus-ring";` Standalone plugins in this repository: `import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";` A plugin built outside this repository installs [`focus-ring.json`](../../../packages/plugin-registry/r/focus-ring.json) first. See [Imports](../migration/README.md#imports). |
| Catalog | Foundations → States, "Focus" and "Invalid" (`foundations--states`), page [`theme.stories.tsx`](../../../apps/app/src/components/ui/theme.stories.tsx). `focus-ring` is excluded from the component catalog as class names. |
| Guards | [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

## Rings

Values are the same in light and dark; only `--ring` changes (see
[Color](color.md)). On macOS the desktop bridge supplies the system accent as
`--ring`; under Multicolor it stays Omnyo ink (`app.css` comment).

| Token | Tailwind classes | Light value | Dark value | Use for |
| --- | --- | --- | --- | --- |
| `FOCUS_RING_CLASS` | `outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring/80` | 2 px solid outline, 2 px outside the border, `--ring` at 80% | same | Buttons, links, cards, chips, switches, checkboxes, radios, slider thumbs: anything with room around it. |
| `INSET_FOCUS_RING_CLASS` | `outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring/80` | 2 px solid outline, 2 px inside the border, `--ring` at 80% | same | Rows inside an `overflow-hidden` card or list, segments in a track, nav strip items, sheet menu rows: anywhere an outside ring would be clipped. |
| `FIELD_FOCUS_RING_CLASS` | `outline-none focus-visible:border-ring focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-ring/35` | Border turns `--ring`; 2 px solid outline on the border, `--ring` at 35% | same | Text fields, text areas and select triggers. |
| `FIELD_INVALID_CLASS` | `aria-invalid:border-destructive aria-invalid:focus-visible:border-destructive aria-invalid:focus-visible:outline-destructive/35` | Border `--destructive`; with focus, outline `--destructive` at 35% | same | Follows `aria-invalid`, so a field turns red when it says it is wrong. Pair with `FIELD_FOCUS_RING_CLASS`. |
| `FIELD_READ_ONLY_CLASS` | `[&[readonly]]:border-border-hairline [&[readonly]]:bg-surface-recessed` | Hairline border, recessed fill | same | Follows the `readonly` attribute (`:read-only` would also match disabled and file fields). |
| Default ring (`app.css`) | none: `:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }` in `@layer base` | 2 px solid, 1 px outside, full `--ring` | same | Anything focusable without a class. Any `outline-*` utility overrides it. |
| Toast ring (`app.css:1861`) | none: `box-shadow: var(--material-shadow-float), 0 0 0 2px var(--ring)` on `[data-sonner-toast][data-styled="true"]:focus-visible` | 2 px spread shadow | same | Sonner toasts. |

Shared users:

| Constant | Used by (shared-ui) |
| --- | --- |
| `FOCUS_RING_CLASS` | `attachment-chip`, `button`, `card`, `checkbox`, `dialog`, `meta-chip`, `option-display`, `question-form`, `radio-group`, `resizable`, `resource/collection`, `resource/row`, `section-header`, `sheet`, `slider`, `switch`, `tabs`, `toggle`, `workflow-progress` |
| `INSET_FOCUS_RING_CLASS` | `list-row`, `menu-styles` (sheet menu rows), `nav-strip`, `prompt-stack-disclosure`, `question-form`, `segmented-control`, `select`, `sidebar-row-classes`, `sidebar-visibility-customize`, `tabs` |
| `FIELD_FOCUS_RING_CLASS` | `input`, `question-form`, `select`, `textarea` |
| `FIELD_INVALID_CLASS` | `input`, `select`, `textarea` |
| `FIELD_READ_ONLY_CLASS` | `input`, `textarea` |

References outside shared-ui (app / plugins / standalone plugins, imports
included): `FOCUS_RING_CLASS` 47 / 34 / 7, `INSET_FOCUS_RING_CLASS` 28 / 6 / 0,
`FIELD_FOCUS_RING_CLASS` 5 / 7 / 2. The invalid and read-only classes are
used only inside shared-ui.

Menu rows built on `MENU_ITEM_BASE_CLASS` are `outline-none`: the highlight
fill (`--system-accent`) is their focus indicator, as in a native menu.

### Why `outline-solid` is in every class

In Tailwind 4, `outline-none` sets `--tw-outline-style: none` and
`outline-style: none`, and `outline-2` sets only the width and
`outline-style: var(--tw-outline-style)`. So
`outline-none focus-visible:outline-2` draws nothing. The classes add
`focus-visible:outline-solid`, which sets the style back to `solid` (checked in
the built CSS). A hand-made ring after `outline-none` needs the same. Without
`outline-none`, `--tw-outline-style` keeps its initial value `solid` and
`focus-visible:outline-2` works.

### Keyboard or pointer

`:focus-visible` already tells keyboard focus from a click. Code that must
know the last input in JavaScript calls `isLastInputKeyboard()` from
[`overlay-trigger.ts`](../../../packages/shared-ui/src/components/ui/overlay-trigger.ts):
`keydown` sets it to keyboard and `pointerdown` to pointer, both in the
capture phase on `document`.

### Focus inside a group

[`theme.css`](../../../apps/app/src/components/ui/theme.css) defines custom
variants that react to focus or hover inside a named group. They use
`:where(.group/<name>):has(...)` because
[`tailwind-has-variants.test.ts`](../../../apps/app/src/components/ui/tailwind-has-variants.test.ts)
forbids `group-has-*` and `peer-has-*` in the app and `shared-ui`.

| Variant | Matches when | Uses in source |
| --- | --- | --- |
| `message-focus-visible:` | anything in `.group/message` is `:focus-visible` | 3 in `MessageActionBar.tsx` (130, 137, 155), plus 2 in tests |
| `notification-focus-visible:` | anything in `.group/notification` is `:focus-visible` | 2 in `NotificationCenter.tsx` (60, 65) |
| `tab-pill-close-focus-visible:` | `[data-tab-pill-close]` in `.group/tab-pill` is `:focus-visible` | 1 in `tab-pill.tsx:138` |
| `queue-boundary-row-hover:` / `queue-boundary-row-focus-within:` | a `[data-queued-message-group-boundary-row]` in `.group/queue` is hovered or holds focus | 2 lines in `QueuedMessagesList.tsx` (1371, 1386) |
| `note-voice-idle:` | `.group/note` holds `[data-voice-input-idle]` | 3 in shared-ui `question-form.tsx` (1056, 1077, 1078; the group is at 972). `VoiceInputTextarea.tsx:76` sets the attribute. It moves the note's buttons, not focus. |

Use these to reveal row actions on keyboard focus, so the actions are not
only shown on hover.

## Coarse pointer, forced colours, contrast and palettes

- **Coarse pointer.** No change. A field shows its ring on a tap as on a
  click.
- **Forced colours.** `theme.css` sets `--ring: Highlight`. Outlines stay;
  box shadows are removed, so a `ring-*` (box-shadow) focus indicator
  disappears in Windows high contrast while the classes above keep working.
  Floating surfaces (`[data-radix-popper-content-wrapper] > *`) and progress
  bars get a `1px solid CanvasText` outline; switches and sliders get it only
  while not `:focus-visible`, so the focus outline replaces it. Highlighted
  and selected rows (`[data-highlighted]`, `[aria-selected="true"]`) repaint
  as `Highlight` with `HighlightText`, so a menu row's fill, its focus
  indicator, survives.
- **Increased contrast** (`prefers-contrast: more`). The segmented indicator
  and nav strip thumb get `outline: 1px solid var(--input)`; the active tab
  and the switch get it while not `:focus-visible`.
- **Palettes.** Palettes do not set `--ring`. It is `var(--primary)` in
  light and dark (the system accent on macOS while the window is focused),
  and palettes set `--primary`; see [Color](color.md).

## Raw value → token

Counted with `rg` over `apps/app/src`, `plugins` and `standalone-plugins`,
tests and stories excluded, on 17 Dec 2026. "a / p / s" is app / plugins /
standalone plugins. Migration family: [focus-rings](../migration/focus-rings.md).

### Box-shadow rings

Lines that match the guard's pattern `focus-visible:ring-(\d|ring)\b`:
205 (129 lines in 80 app files, 50 in 25 plugin files, 26 in 8 standalone
plugin files). Most common spellings:

| Raw value | Count | Replace with | Examples |
| --- | --- | --- | --- |
| `focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring` | 82 | `FOCUS_RING_CLASS`; `FIELD_FOCUS_RING_CLASS` on a text field | `UpdatesSettingsSection.tsx:303`, `plugins/inline-vis/app.tsx:137`, `:344`, `standalone-plugins/glance/components/card.tsx:477` |
| `focus-visible:ring-1 focus-visible:ring-ring` (also with `outline-none` after) | 37 | `FOCUS_RING_CLASS` | `MachineSettingsView.tsx:204`, `plugins/monaco-editor/components/FileTreePanel.tsx:176` |
| `focus-visible:ring-2` with `focus-visible:ring-ring`, not inset (29 of the lines also have `focus-visible:outline-none`) | 39 lines | `FOCUS_RING_CLASS` | `MachineSettingsView.tsx:162`, `standalone-plugins/canvas/components/canvas-sidebar.tsx:211` |
| `… focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring` and the `ring-2` form | 24 lines | `INSET_FOCUS_RING_CLASS` | `BrowserTabContent.tsx:209`, `NeedsYouPage.tsx:105` |
| `focus-visible:ring-2 focus-visible:ring-sidebar-ring` | 12 | `INSET_FOCUS_RING_CLASS` for rows, `FOCUS_RING_CLASS` otherwise | |
| `focus-visible:ring-offset-2` (`-1` once), `focus-visible:ring-offset-background` | 6, on 4 lines | `FOCUS_RING_CLASS` (the offset is built in) | `MachineSettingsView.tsx:713`, `plugins/pdf-preview/app.tsx:88`, `plugins/automations/detail-view.tsx:149`, `plugins/theme-preview/specimens.tsx:714` |
| `focus-visible:ring-destructive` | 2 | `FIELD_INVALID_CLASS` with `aria-invalid` | |
| `focus:ring-ring`, `focus:ring-1`, `focus:ring-2`, `focus:ring-offset-2` | 7 | The matching class; `focus:` also fires on click | `plugins/account-pool/app.tsx:1183` |
| `focus-within:ring-1 focus-within:ring-ring` | 2 | The field inside should carry `FIELD_FOCUS_RING_CLASS`; for a framed group, ask | |
| `focus-visible:ring-0` | 4 | Remove; it cancels a ring | |

Files with the most: `standalone-plugins/workspace-github/components/workbench.tsx`
(9 lines), `standalone-plugins/glance/components/dev-servers.tsx` (7),
`MachinesSettingsSection.tsx` (6), `OnboardingViews.tsx` (6).

### Hand-made outline rings

| Raw value | Count | Replace with | Examples |
| --- | --- | --- | --- |
| `focus-visible:outline-2 focus-visible:outline-ring` | 16 (13 with no offset) | `FOCUS_RING_CLASS` | `standalone-plugins/report-bug/app.tsx:841`, `:925`, `plugins/automations/bot-editor.tsx:685` |
| `focus-visible:outline-2 focus-visible:outline-foreground` | 11 | `FOCUS_RING_CLASS`; on a field, `FIELD_FOCUS_RING_CLASS` | `DiffReview.tsx:66`, `plugins/team-chat/app/BotPanel.tsx:29`, `plugins/workflows/src/worker-history.tsx:12`, `plugins/automations/src/luna-brief.tsx:44` |
| `focus-visible:outline-ring/60` | 11 (+1 in shared-ui) | `FOCUS_RING_CLASS` | `plugins/automations/workflow-panel.tsx:498`, `:1109`, `plugins/automations/workflow-setup.tsx:482`, `standalone-plugins/local-voice/app.tsx:247`, `inline-rename-editor.tsx:124` (shared) |
| `focus-visible:outline-2` with no colour (draws in `currentColor`) | 4 | `FOCUS_RING_CLASS` | `plugins/automations/bots-sidebar.tsx:215`, `:226`, `plugins/automations/src/recipe-chooser.tsx:144`, `plugins/tasks/views/work/publication.tsx:44` |
| `focus-visible:-outline-offset-2`, `focus-visible:outline-offset-[-2px]` | 5 | `INSET_FOCUS_RING_CLASS` | `plugins/automations/bots-sidebar.tsx:343` |
| `focus-visible:outline` (bare) | 7 | `FOCUS_RING_CLASS` (the bare class draws 1 px) | `ThreadSearchPaletteMode.tsx:613`, `standalone-plugins/workspace-github/components/mention-card.tsx:56`, `bot-draft.tsx:197` |
| `focus-visible:outline-3 … outline-ring/15` | 1 | `FIELD_FOCUS_RING_CLASS` | `standalone-plugins/self-improvement/app.tsx:389` |
| `focus-within:outline-2 outline-solid outline-offset-0 outline-ring/35 border-ring` | 1 | A field ring for a framed find bar; ask for a `focus-within` form of `FIELD_FOCUS_RING_CLASS` | `BrowserFindBar.tsx:142` |
| A local `FOCUS_RING_CLASS` | 1 | Import the shared one (the local copy has no `outline-none` and no `/80`) | `plugins/plugin-api-docs/src/annotation.tsx:27` |
| `WORK_FOCUS_RING_CLASS`, `WORK_INSET_FOCUS_RING_CLASS`, `WORK_OUTLINE_SOLID_CLASS`, `WORK_FOCUS_SCOPE_CLASS`, `WORK_DIALOG_FOCUS_SCOPE_CLASS` | 5 exports | A workaround for shared rings that lacked `outline-solid`. The shared classes have had it since `cc71a10183` (9 Dec 2026) (`focus-ring.ts`), so the workaround is dead: use `FOCUS_RING_CLASS` and `INSET_FOCUS_RING_CLASS`, and drop the two scope classes (shared segments, checkboxes and the dialog close button now draw their own solid ring) | `plugins/tasks/views/work/focus.ts` |

### Removed outlines

| Raw value | Count | Replace with |
| --- | --- | --- |
| `focus-visible:outline-none` | 166 (93 / 50 / 23) | Nothing on its own; it comes with a `ring-*` above. With the shared class it is redundant. |
| `outline-none` with no focus style on the line | about 30 (depends on what counts as a focus style) | Check each. A bare text input inside a framed control is fine when the frame shows focus; a focusable element with nothing else loses its ring. Examples: `plugins/prompt-library/app.tsx:949`, `plugins/tasks/views/detail/sections.tsx:142`, `plugins/tasks/views/detail/index.tsx:96` |

### Plain CSS in plugins

Plugin stylesheets have 118 `:focus-visible` selectors.

| Raw value | Count | Replace with | Examples |
| --- | --- | --- | --- |
| `outline: 2px solid var(--ring)` with offset `-2px` 11, `1px` 10, `2px` 7, `-1px` 3, `3px` 2, `4px` 1, none 1 | 35 rules (one more, `standalone-plugins/canvas/app.css:404`, marks a selected node) | Keep (same ring as the classes); use offset `2px` outside or `-2px` inside, and `color-mix(in oklab, var(--ring) 80%, transparent)` to match exactly | `standalone-plugins/chat-topics/app.css`, `standalone-plugins/canvas/app.css` |
| `outline: 2px solid var(--stm-focus)` (offset `1px` 6, `-2px` 5, `2px` 4) | 15 | `var(--ring)` | `standalone-plugins/state-machines/src/styles/inspector.css` |
| `outline: 2px solid var(--primary)` (offset `3px`) | 2 | `var(--ring)` | `standalone-plugins/inline-ui` |
| `outline: 2px solid var(--sentry-accent)` | 1 | `var(--ring)` | `standalone-plugins/sentry/src/ui/style.css` |
| `box-shadow: 0 0 0 3px color-mix(in oklab, var(--ring) 22%, transparent)` | 3 | An outline (box shadows vanish in forced colours) | `standalone-plugins/state-machines/src/styles/forms.css:87`, `attention.css:284` (on `:focus`), `standalone-plugins/chat-topics/app.css:1753` (with an inset ring) |
| `outline: none` on `:focus-visible` | 5 | Remove, unless another rule draws focus | `standalone-plugins/chat-topics/app.css:1749`, `:2127`, `standalone-plugins/chat-topics/task-manager.css:158`, `standalone-plugins/state-machines/src/styles/base.css:428`, `forms.css:84` |

## Rules

- Every focusable element shows keyboard focus. Use a shared component, or
  one of the three ring classes.
- Outside ring by default; inset ring when a parent clips (`overflow-hidden`)
  or the element sits in a track; field ring for text entry.
- Never draw focus with `ring-*` or a box shadow. They vanish in forced
  colours.
- A hand-made outline after `outline-none` also needs
  `focus-visible:outline-solid`.
- Mark a wrong field with `aria-invalid` and `FIELD_INVALID_CLASS`; point
  `aria-describedby` at the message.
- Do not remove the default ring (`outline-none`) unless the element or its
  frame draws focus another way.

## Guards

| Guard | Checks | Scope |
| --- | --- | --- |
| [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) | Fails on `focus-visible:ring-<digit>` and `focus-visible:ring-ring` (`/focus-visible:ring-(?:\d\|ring)\b/g`, "use a class from focus-ring") | `packages/shared-ui/src` and `apps/app/.ladle/catalog/examples`. Not app or plugin code, not hand-made outlines, not plugin CSS. |
| [`tailwind-has-variants.test.ts`](../../../apps/app/src/components/ui/tailwind-has-variants.test.ts) | Fails on `group-has-*` and `peer-has-*` (use a `theme.css` custom variant) | `apps/app/src` and `packages/shared-ui/src`, `.ts`, `.tsx` and `.css`, except `*.test.ts` |

## Open questions

- **No ring on sidebar control buttons.** `SIDEBAR_CONTROL_BUTTON_CLASS` and
  `SIDEBAR_CONTROL_PRIMARY_BUTTON_CLASS` end in `outline-none` with no ring
  (`sidebar-row-classes.ts:50`), so the Clear button in
  `inline-rename-editor.tsx:151` shows no keyboard focus. **Until decided:**
  wherever you use either class, add `INSET_FOCUS_RING_CLASS` after it.
- **A fourth ring strength.** The rename field in `inline-rename-editor.tsx:124`
  draws `focus-visible:outline-ring/60`, next to 80%, 35% and the default
  100%. **Until decided:** leave the shared editor as it is and do not copy
  `/60`; app and plugin sites move to the classes as the table above says.
- **Default ring differs from the class.** The `app.css` default
  (`app.css:215`) is 1 px out at full `--ring`; `FOCUS_RING_CLASS` is 2 px out
  at 80%. **Until decided:** leave `app.css` as it is, and give every element
  you migrate one of the three classes instead of relying on the default.
- **Toast ring vanishes in forced colours.** It is a box shadow
  (`app.css:1861`), and no forced-colours rule targets toasts. **Until
  decided:** leave the toast rule as it is and never copy a box-shadow ring;
  everything else uses the outline classes.
