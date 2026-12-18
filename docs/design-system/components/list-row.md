# List row

Pick the item that the rest of a panel shows.

| | |
| --- | --- |
| Family | Rows and lists |
| Modules | `list-row` |
| App import | `import { ListRow } from "@omnyo/shared-ui/list-row";` |
| Plugin import | `import { ListRow } from "@/components/ui/list-row";` Standalone plugins in this repository import `@omnyo/shared-ui/list-row` like the app. A plugin built outside this repository installs [`list-row.json`](../../../packages/plugin-registry/r/list-row.json) (pulls in `focus-ring`, `motion`, `utils` and `@radix-ui/react-slot`) |
| Source | [`list-row.tsx`](../../../packages/shared-ui/src/components/ui/list-row.tsx) |
| Catalog | Components → List row (`components--list-row--overview`), example [`list-row.tsx`](../../../apps/app/.ladle/catalog/examples/list-row.tsx), page [`list-row.stories.tsx`](../../../apps/app/src/components/ui/list-row.stories.tsx) |
| Tests | No unit test of its own. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

One choice in a list that sits beside what it opens. It is as tall as a sidebar row and grows for a second line. On 17 December 2026 one product file uses it (`plugins/tasks/shell/sidebar.tsx`).

## Use it for

- A list beside the thing it opens: files in a review, projects or views in a plugin sidebar, machines in a settings panel.
- A link to a page, with `asChild` around the `<a>` or router `Link` and `aria-current="page"`.
- Rows with a leading glyph or [Status dot](status-row.md), a name and a trailing count (`SECTION_COUNT_CLASS` from [Section](section-header.md)).

## Use something else when

| Situation | Use |
| --- | --- |
| A setting that is on or off | [Switch](switch.md) or [Checkbox](checkbox.md) |
| A thing with a state, details and its own actions | [Status row](status-row.md) |
| One choice from a long list that then closes | [Command list](command.md) |
| A full-page collection with search, filters and pages | [Resource list](resource-list.md) |
| Switching between an app's top-level places | [Navigation strip](navigation-strip.md) |
| Sections of one page | [Tabs](tabs.md) |
| The app's own sidebar (thread list, projects, sections) | The sidebar row classes in `sidebar-row-classes` (see [modules](../modules.md)); they carry drag, unread and hover actions |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `ListRow` | component (`forwardRef<HTMLButtonElement>`) | The row. Renders a `button type="button"`, or its only child with `asChild`. `displayName` is `"ListRow"`. |

## Props

Every native `button` attribute passes through (`onClick`, `disabled`, `title`, `aria-*`, `data-*`, `ref`). They are spread after the row's own `type` and `data-slot`, so a caller's `type="submit"` wins. With `asChild` they land on your child element instead, through Radix `Slot`, which merges `className`, `style` and event handlers.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `selected` | `boolean` | `false` | Marks the row whose content is open. Sets `aria-current="true"` unless you pass `aria-current` yourself. |
| `asChild` | `boolean` | `false` | Render the child (a link) as the row. `type="button"` is then not set. |
| `aria-current` | `AriaAttributes["aria-current"]` | `"true"` when `selected`, else none | Overrides the value `selected` sets. Pass `"page"` on a link. Both `"true"` and `"page"` draw the selected fill. |
| `className` | `string` | none | Merged last with `cn`. |
| `children` | `ReactNode` | none | Glyph, name, count. A glyph that is a direct child (`[data-icon-root]`) is sized 16 px and does not shrink. |

It sets `data-slot="list-row"`.

## Variants and sizes

There are no variants. One shape, measured with `min-h`, so a second line makes the row taller.

| | Fine pointer | Tablet (coarse, 768 px and wider) | Phone (coarse, up to 767 px) |
| --- | --- | --- | --- |
| Minimum height | 28 px (`min-h-7`) | 36 px (`pointer-coarse:min-h-9`) | 40 px (`max-md:pointer-coarse:min-h-10`) |
| Padding | 8 px sides, 4 px top and bottom | same | same |
| Gap between children | 8 px | same | same |
| Text | `text-sm`, 13 px | 13 px | 15 px |
| Direct glyph | 16 px | 16 px | 16 px |
| Radius | 10 px (`rounded-row`) | same | same |

Layout: `flex w-full min-w-0 items-center text-left`. The row fills its container; give the name `min-w-0 flex-1 truncate` so it gives way before a count.

## States

| State | How it looks | Driven by |
| --- | --- | --- |
| Rest | No fill, `text-foreground` | |
| Hover | `bg-state-hover` (ink 5.9 % light, 13.8 % dark) | `:hover` |
| Pressed | `bg-state-active` (ink 11.8 % light, 22.5 % dark) | `:active`. `LIST_HOVER_TRANSITION` turns off the press scale other controls use |
| Selected | `bg-state-active`, the same fill as pressed | `aria-current="true"` or `aria-current="page"` |
| Focus | 2 px inset outline in `ring/80` (`INSET_FOCUS_RING_CLASS`), so an `overflow-hidden` card does not clip it | `:focus-visible` |
| Disabled | 50 % opacity, no pointer events | `disabled` (a `button` only; a link with `asChild` has no disabled state) |
| Busy, error, read-only | None. Put a [Status dot](status-row.md) or spinner glyph in the row | |
| Forced colours | No selected style: the fill is dropped and `aria-current` has no forced-colours rule | |

On the selected fill, text written in `text-muted-foreground` or `text-subtle-foreground` steps up to the on-fill tiers only when the row uses `aria-current="page"`. See [Open questions](#open-questions).

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab, Shift+Tab | Moves through the rows; each row is a tab stop |
| Return or Space | Activates the focused row (`onClick`, or follows the link) |

There is no arrow-key navigation between rows.

A button row announces as a button; its name is its text. The selected row is announced as current. Give a glyph-only child `aria-hidden="true"`, and give a [Status dot](status-row.md) a `label` when it carries meaning, as the catalog example does ("Running", "Idle").

## Touch and phones

The row grows to 36 px on a tablet and 40 px on a phone, and its text to 15 px on a phone. It has no hover-only parts. The mobile app (`apps/mobile`) cannot use it.

## Rules

- Do pass `selected` for the open row, or `asChild` with `aria-current="page"` for a link.
- Do put the glyph or status first, then the name with `min-w-0 flex-1 truncate`, then a count with `SECTION_COUNT_CLASS`.
- Do use `text-xs text-muted-foreground` on a second line inside a `min-w-0 flex-1` wrapper.
- Don't build a button with its own height, radius and selected fill. DESIGN.md: "Never a button with its own height, radius and selected fill."
- Don't change the row's height, radius, padding, type size or selected fill with `className`. Placement and `cursor-pointer` are fine.
- Don't use it for an on/off setting or for a row with actions; use [Switch](switch.md) or [Status row](status-row.md).

## Tokens it uses

`bg-state-hover`, `bg-state-active`, `text-foreground`, `rounded-row` (`--radius-row`, 10 px), `text-sm`, `INSET_FOCUS_RING_CLASS` (`ring` at 80 %), `LIST_HOVER_TRANSITION`. See [States](../foundations/states.md), [Size and shape](../foundations/size-and-shape.md), [Focus](../foundations/focus.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

Family: [`list-rows`](../migration/list-rows.md). Recognise them by a `button` or `a` with `w-full`, its own `rounded-*`, padding, `hover:bg-state-hover`, and a selected fill switched by a ternary or an `aria-[current=page]:bg-*` class. They use three radii (6, 8 and 10 px) and three selected fills (`bg-state-active`, `bg-muted`, `bg-sidebar-accent`). Regex: `aria-\[current=page\]:bg-(state-active|muted)|rounded-\[10px\] px-2(\.5)? py-1|rounded-md px-2 py-2 text-left text-sm` (13 matches outside `shared-ui` and `theme.css` on 17 December 2026).

| Site | What it does |
| --- | --- |
| `plugins/automations/bots-sidebar.tsx:195`, `:244`, `:343` | `min-h-[34px] rounded-[10px] px-2.5`, `aria-[current=page]:bg-muted`, its own focus outline; the bot list anchors at `:331` |
| `plugins/tasks/views/work/sidebar.tsx:69` | `rowClass`: `min-h-8 rounded-lg px-2 text-xs ... aria-[current=page]:bg-state-active` |
| `plugins/team-chat/app/ChatSidebar.tsx:52`, `:859`, `:884`, `:953`, `:1052`, `:1086`, `:1188`, `:1260`, `:1285`, `:1570` | `conversationRowClass`: `rounded-[10px] px-2 py-1`, `bg-state-active font-medium` when active, no `aria-current` |
| `standalone-plugins/canvas/components/canvas-sidebar.tsx:211` | `rounded-md px-2 py-2 ... focus-visible:ring-2 ... bg-state-active` |
| `standalone-plugins/skill-discovery/library-page.tsx:1565`, `:1615`, `:1729`, `:1844` | `.sd-tree-item` collection rows (`aria-current="page"`, the first three) and `.sd-item` entry rows (`aria-current="true"`, the last), styled in the plugin's CSS |
| `apps/app/src/components/secondary-panel/info/info-list.tsx:281` | `li` with `bg-state-active` when selected; check whether it is a choice or a tree |

Leave alone: the app sidebar's thread, project and section rows (`SectionSidebar.tsx`, `standalone-plugins/chat-topics`, `chat-groups`, `branch-tree`), which use `sidebar-row-classes`; tree rows with disclosure chevrons (`plugins/monaco-editor/components/FileTreePanel.tsx`).

The one adopter, `plugins/tasks/shell/sidebar.tsx:62`, passes `aria-current="page"` on a button and changes the text colour and weight with `className` (`text-muted-foreground hover:text-foreground` at rest, `font-medium` when current). DESIGN.md gives colour and type to the component, so drop both when you touch it; rest rows are `text-foreground`. The Tasks work sidebar (`plugins/tasks/views/work/sidebar.tsx:69`, above) is still hand-written.

## Example

```tsx
import { useState } from "react";
import { ListRow } from "@omnyo/shared-ui/list-row";
import { StatusDot } from "@omnyo/shared-ui/status-row";

export function ChatList({
  chats,
}: {
  chats: readonly { id: string; title: string; running: boolean }[];
}) {
  const [openId, setOpenId] = useState(chats[0]?.id);

  return (
    <div className="w-full max-w-72">
      {chats.map((chat) => (
        <ListRow
          key={chat.id}
          selected={chat.id === openId}
          onClick={() => setOpenId(chat.id)}
        >
          <StatusDot
            tone={chat.running ? "active" : "neutral"}
            label={chat.running ? "Running" : "Idle"}
          />
          <span className="min-w-0 flex-1 truncate">{chat.title}</span>
        </ListRow>
      ))}
    </div>
  );
}
```

As a link:

```tsx
<ListRow asChild>
  <a href="/notes" aria-current={isOpen ? "page" : undefined}>
    <Icon name="FileText" aria-hidden="true" className="text-muted-foreground" />
    <span className="min-w-0 flex-1 truncate">Release notes</span>
  </a>
</ListRow>
```

## Open questions

- `theme.css` lifts muted and subtle text to the on-fill tiers for `aria-[current=page]:bg-state-active` (`theme.css:1715`) but has no rule for `aria-[current=true]`, so a `selected` button row keeps the lighter tiers on its fill (`list-row.tsx:40`). **Until decided:** on a `selected` row that holds muted or subtle text, add `data-on-fill={selected ? "strong" : undefined}`, the hook [States](../foundations/states.md) gives for a fill the rule does not know.
- In forced colours a selected `ListRow` shows no selection: `theme.css` repaints `[aria-selected="true"]` and `[data-highlighted]` but not `[aria-current]`. **Until decided:** nothing to add in your code; don't draw a forced-colours style of your own.
