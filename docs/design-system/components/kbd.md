# Keyboard hint

Show the shortcut for an action.

| | |
| --- | --- |
| Family | Menus and popovers |
| Modules | `kbd` |
| App import | `import { Kbd } from "@omnyo/shared-ui/kbd";` |
| Plugin import | `import { Kbd } from "@/components/ui/kbd";` Standalone plugins in this repository import `@omnyo/shared-ui/kbd` like the app. A plugin built outside this repository installs [`kbd.json`](../../../packages/plugin-registry/r/kbd.json) (needs `@omnyo/utils`). |
| Source | [`kbd.tsx`](../../../packages/shared-ui/src/components/ui/kbd.tsx) |
| Catalog | Components → Keyboard hint (`components--kbd--overview`; the sidebar lists it as Kbd), example [`kbd.tsx`](../../../apps/app/.ladle/catalog/examples/kbd.tsx), page [`kbd.stories.tsx`](../../../apps/app/src/components/ui/kbd.stories.tsx) |
| Tests | No unit test of its own. [`CommandPalette.test.tsx`](../../../apps/app/src/components/commands/CommandPalette.test.tsx) checks the soft hint in palette rows and that it is gone on compact layouts. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts). |

## Use it for

- The shortcut of a button or row, next to its label (New chat ⌘N).
- A hint line at the foot of a panel or field, such as Esc to close or `/` to search.
- A list of shortcuts, where the keys are the content (pass `aria-hidden={false}`).

## Use something else when

- You need to name an icon-only control: [Tooltip](tooltip.md). Put its shortcut in the tooltip as `<Kbd variant="soft">` after the label, as the Tooltip catalog's Details story does and its note asks ("Put the shortcut after the name, in Kbd", `apps/app/src/components/ui/tooltip.stories.tsx:53`, `:130`); see [Rules](#rules) and [Tooltips](../migration/tooltips.md).
- You are filling the shortcut column of a menu: [Dropdown menu](dropdown-menu.md) and [Context menu](context-menu.md) have `DropdownMenuShortcut` and `ContextMenuShortcut`, and [Command list](command.md) has `CommandShortcut` (all use `MENU_SHORTCUT_BASE_CLASS`).
- A person must read it on a phone: the hint is hidden there. Put the information in the label.

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `Kbd` | Component | Renders one `<kbd>` hint, hidden from screen readers and on phones. |

## Props

`Kbd` renders a native `<kbd>`. Every `<kbd>` attribute (`ComponentPropsWithoutRef<"kbd">`: `id`, `title`, `style`, `data-*`, `aria-*`, event handlers) passes through. `ref` is not in its type.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `variant` | `"keycap" \| "soft"` | `"keycap"` | `keycap`: a bordered cap for a hint that stands on its own. `soft`: a borderless fill for a hint at the end of a row or button. |
| `children` | `ReactNode` | none | The keys, written as one string per shortcut (`⌘⇧P`, `Esc`, `Ctrl+Shift+P`). |
| `aria-hidden` | `boolean \| "true" \| "false"` | `"true"` | Set before your props, so `aria-hidden={false}` overrides it. |
| `className` | `string` | none | Merged last with `cn`. Use it to place the hint (`mt-px`, `absolute top-[9px]`, `@max-[11rem]:hidden`), not to restyle it. |

The element also carries `data-slot="kbd"`. It is set before your props, so a `data-slot` you pass would replace it; do not, because the forced-colours rules target it.

## Variants and sizes

One size. Mouse and tablet are the same; on a phone the hint is not drawn.

| | Fine pointer | Coarse pointer, 768 px and wider (tablet) | Coarse pointer, under 768 px (phone) |
| --- | --- | --- | --- |
| Height | 20 px (`h-5`) | 20 px | hidden (`max-md:pointer-coarse:hidden`) |
| Minimum width | 20 px (`min-w-5`), grows with its text, never wraps (`whitespace-nowrap`) and never shrinks in a flex row (`shrink-0`) | same | hidden |
| Padding | 0 × 4 px (`px-1`) | same | hidden |
| Radius | 4 px (`rounded-sm`, `--radius` − 4 px) | same | hidden |
| Type | 12 px `text-xs`, line height 1, `font-sans`, regular, `tabular-nums` | same | hidden |

| Variant | Border | Fill | Text |
| --- | --- | --- | --- |
| `keycap` | 1 px `--material-line` | `bg-surface-raised` | `text-subtle-foreground` |
| `soft` | none | `bg-state-hover` | `text-subtle-foreground` |

Both fills are in the theme's on-fill list, so inside a Kbd `--subtle-foreground` resolves to `--subtle-foreground-on-fill`, which keeps the text at contrast on the fill. Under iOS native text scaling `text-xs` grows with `--omnyo-chrome-scale` (up to 1.35×); the 20 px height does not.

## States

`Kbd` is not interactive (`pointer-events-none`), so it has no hover, pressed, focus, selected, disabled, busy, error or open state of its own. Clicks fall through to the control around it.

| Situation | Look |
| --- | --- |
| Rest | As in the variant table. |
| Parent row or button hovered, pressed or focused | No change; the parent draws its own state. |
| Inside a highlighted or `aria-selected="true"` row in forced colours | Canvas fill, CanvasText text (theme rule on `[data-slot="kbd"]`), so the hint stays readable on the Highlight row. |
| Forced colours elsewhere | `--material-line` becomes CanvasText, so the keycap border shows. |
| Increased contrast | `--material-line` rises to ink 40%; `--state-hover` rises to ink 10% (light) or 18% (dark); `--subtle-foreground` moves toward the ink (`oklch(0.4 0.01 268)` light, `oklch(0.82 0.008 267)` dark). |
| Phone | Not drawn. |

## Keyboard and screen readers

- The hint is decoration. It is `aria-hidden="true"` by default, so a screen reader never reads "command N".
- Put the shortcut on the control it belongs to with `aria-keyshortcuts`. In the app, `useAppCommandShortcut(id)` returns `{ label, ariaKeyshortcuts }`: pass `label` to the `Kbd` and `ariaKeyshortcuts` to the control.
- Write `aria-keyshortcuts` with modifier names joined by `+`:

| Hint | `aria-keyshortcuts` |
| --- | --- |
| ⌘K | `Meta+K` |
| ⌘↵ | `Meta+Enter` |
| ⌃⇧P | `Control+Shift+P` |
| Esc | `Escape` |

- Pass `aria-hidden={false}` only when the keys are the content, such as a list of shortcuts with their meanings in a `<dl>`.
- `Kbd` itself handles no keys. The shortcut is handled by whatever registers it (the app command provider, or your own listener).

## Touch and phones

- Hidden below 768 px with a coarse pointer, the same rule menu shortcut columns use. A tablet keeps hints, because it can have a keyboard.
- Never rely on the hint to explain a control. The label must make sense without it.

## Rules

- One `Kbd` per shortcut, with its symbols together (`⌘⇧P`), not one per key. A chord shown key by key (`⌘` `K`) is a different design; see [Hand-written versions](#hand-written-versions-to-replace).
- Use `keycap` when the hint stands alone (a hint line, an empty field). Use `soft` at the end of a row or inside a button, after the label.
- Put the hint after the label, with the row's own gap or `justify-between`.
- `className` may place or hide it (margins, absolute position, container-query `hidden`). It may not change its height, type size, colour, radius or fill. Need another size? Add a variant to `kbd.tsx` first.
- In a tooltip, put the shortcut after the label as `<Kbd variant="soft">`. For a fixed 8 px gap between them, pass `className="flex items-center gap-2"` to `TooltipContent`, as `composer-terminal.tsx:388` does. Two app tooltips write it as inline text instead (`<kbd className="font-sans leading-4 tabular-nums">` in `WindowTopRowControls.tsx:108` and `SidebarHistoryNavigationControls.tsx:100`). Leave those until the open question below is settled.
- `Kbd`'s fills and `text-subtle-foreground` are made for canvas and raised surfaces. On a filled `Button variant="default"` they lose contrast, and no shared part covers a hint there yet.

## Tokens it uses

| Token | Utility | Light | Dark |
| --- | --- | --- | --- |
| `--material-line` | `border-(--material-line)` | `var(--border)`: ink 14% over canvas | ink 10%, transparent |
| `--surface-raised` | `bg-surface-raised` | ink 2.5%, transparent | ink 2.5%, transparent |
| `--state-hover` | `bg-state-hover` | ink 5.9%, transparent | ink 13.8%, transparent |
| `--subtle-foreground-on-fill` (via `text-subtle-foreground` on a fill) | `text-subtle-foreground` | `--subtle-foreground` (`oklch(0.56 0.01 268)`) 81% with `--ink`, in oklch | `--subtle-foreground` (`oklch(0.605 0.008 267)`) 71% with `--ink`, in oklch |
| `--radius-sm` | `rounded-sm` | 4 px | 4 px |
| `--text-xs` | `text-xs` | 12 px | 12 px |

See [Color](../foundations/color.md) and [Type](../foundations/type.md) for the full scales.

## Hand-written versions to replace

Family: [Keycaps](../migration/keycaps.md). Recognise them by a raw `<kbd` in a `.tsx` file outside `packages/shared-ui/src/components/ui/kbd.tsx` (18 sites on 17 December 2026), or a local component that draws one.

| Kind | Where | Move to |
| --- | --- | --- |
| Local keycap copy | `DecisionView.tsx` `KeyHint` (11 px, `px-1.5`, hides on every coarse pointer); `standalone-plugins/workspace-github/components/glyphs.tsx` `Kbd` (16 px, `font-mono`, `text-2xs`) | `<Kbd>`. Note the tablet change: `KeyHint` hides on every coarse pointer (`pointer-coarse:hidden`), `Kbd` only on phones, so the Decision view's hints start to show on tablets. That is wanted: the catalog keeps hints on tablets, which can have a keyboard. |
| Soft hint copy | `AppCommandShortcutHint.tsx` `AppCommandShortcutPill` (`bg-state-hover`, `px-1.5 py-1`, `opacity-60`) | `<Kbd variant="soft">`; drop the opacity. |
| Trailing shortcut text in a row | `AccountCard.tsx` Settings row; `standalone-plugins/chat-groups/app.tsx`, `branch-tree/app.tsx`, `chat-topics/app.tsx` row shortcuts; `plugins/team-chat/app.tsx` search button (⌘F) | `<Kbd variant="soft">` |
| "/" to focus hints | `standalone-plugins/canvas/components/project-chat.tsx` (`.cnv-project-kbd`), `skill-discovery/library-page.tsx` (`.sd-search kbd`) | `<Kbd>`; delete the CSS rule. |
| Digit hints in choice buttons | `standalone-plugins/chat-topics/components/answer-card.tsx`, `feed.tsx` (`.ctf-choice kbd`, `.ctf-row-act kbd`) | `<Kbd variant="soft">` |
| Shortcut list | `standalone-plugins/state-machines/src/ui/graph/Canvas.tsx` (`.stm-kbd`) | `<Kbd aria-hidden={false}>` |
| Hint on a primary button | `standalone-plugins/report-bug/app.tsx` (⌘↵ in Send report, `bg-primary-foreground/15`) | Undecided; see Open questions. |
| Shortcut in tooltip text | `WindowTopRowControls.tsx`, `SidebarHistoryNavigationControls.tsx` | Leave for now; see Rules. |
| Wireframe illustration | `plugins/plugin-api-docs/src/wireframes.tsx` | `<Kbd>` if the wireframe should match the product. |
| Per-key caps at two sizes | `AppCommandShortcutOverlay.tsx` `Keycaps` (18 px and 28 px, with a bottom shadow) | Leave until `Kbd` has a large size; this overlay is the only caller. |

## Example

```tsx
import { Button } from "@omnyo/shared-ui/button";
import { Kbd } from "@omnyo/shared-ui/kbd";

export function SearchChatsButton() {
  return (
    <Button variant="outline" aria-keyshortcuts="Meta+K">
      Search chats
      <Kbd variant="soft">⌘K</Kbd>
    </Button>
  );
}
```

## Open questions

- `AppCommandShortcutOverlay`'s `Keycaps` need per-key caps at 18 px and 28 px, and `Kbd` has one 20 px size (`kbd.tsx:28`). **Until decided:** leave the overlay's `Keycaps` as they are; it is the only caller.
- The Tooltip catalog's Details story and its note (`tooltip.stories.tsx:53`, `:130`), the [Tooltip](tooltip.md) rules and the [Tooltips](../migration/tooltips.md) recipe put a tooltip shortcut in `Kbd variant="soft"`, and two app tooltips use `AppCommandShortcutPill`, which this page moves to the same `Kbd` (`composer-terminal.tsx:388`, `ThreadDetailHeader.tsx:665`). `WindowTopRowControls` and `SidebarHistoryNavigationControls` write it as inline text, and nothing says whether those two should change. **Until decided:** use `Kbd variant="soft"` in new tooltips, and leave those two as they are.
- A hint on a filled primary button (Report bug's ⌘↵, `bg-primary-foreground/15`) has no shared look; `Kbd`'s fills lose contrast there. **Until decided:** leave Report bug's hint as it is, and don't put a `Kbd` on a filled `default` button in new code.
