# Section

Title a group, count it and let it fold.

| | |
| --- | --- |
| Family | Panels |
| Modules | `section-header`, `collapsible` |
| App import | `import { CollapsibleSection, CollapsibleSectionHeader, SECTION_COUNT_CLASS, SECTION_TITLE_CLASS, SectionHeader } from "@omnyo/shared-ui/section-header";` and `import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@omnyo/shared-ui/collapsible";` |
| Plugin import | `import { CollapsibleSection, CollapsibleSectionHeader, SECTION_COUNT_CLASS, SECTION_TITLE_CLASS, SectionHeader } from "@/components/ui/section-header";` and `import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";` Standalone plugins install [`section-header.json`](../../../packages/plugin-registry/r/section-header.json) (pulls in `focus-ring`, `icon`, `motion`, `utils`) and [`collapsible.json`](../../../packages/plugin-registry/r/collapsible.json) (pulls in `motion`, `utils` and `@radix-ui/react-collapsible`). The standalone plugins in this repo import `@omnyo/shared-ui/<module>` like the app. |
| Source | [`section-header.tsx`](../../../packages/shared-ui/src/components/ui/section-header.tsx), [`collapsible.tsx`](../../../packages/shared-ui/src/components/ui/collapsible.tsx), built on `@radix-ui/react-collapsible` 1.1.16 |
| Catalog | Components → Section (`components--section-header--overview`), example [`section-header.tsx`](../../../apps/app/.ladle/catalog/examples/section-header.tsx), page [`section-header.stories.tsx`](../../../apps/app/src/components/ui/section-header.stories.tsx) |
| Tests | No unit test of its own. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

A small muted title over a group of rows, with an optional count pill, a description and actions. Three parts draw the header; `Collapsible` folds anything behind a trigger you draw. DESIGN.md: "A titled group that can fold: CollapsibleSection … the caller owns and remembers `open`."

| Part | Use it for |
| --- | --- |
| `SectionHeader` | A title that never folds. |
| `CollapsibleSection` | A header and the content it folds. The usual choice. |
| `CollapsibleSectionHeader` | Only the toggle row, when you lay the content out yourself. Pass `controlsId`. |
| `Collapsible` | Hides anything behind a trigger you draw yourself, such as "Show more" or "Error details". |

## Use it for

- A title over a group of rows, with a count and an action: "Waiting on" in `apps/app/src/components/thread/ThreadInboxReason.tsx:863`.
- A group that can fold away, such as Ready to archive, the status groups in Glance (`standalone-plugins/glance/components/page.tsx:187`) or the "Manage access" group in a settings form (`apps/app/src/components/settings/MachineAccessSettings.tsx:877`).
- A reveal with a trigger of your own: `Collapsible` (`plugins/git/ChangeGroup.tsx:25`).
- A count pill or a section title inside your own row: `SECTION_COUNT_CLASS` and `SECTION_TITLE_CLASS` (`plugins/tasks/views/work/rail.tsx:223`).

## Use something else when

| Situation | Use |
| --- | --- |
| The title of a page or a dialog | A heading element, or [Dialog](dialog.md) |
| Switching between views of one page | [Tabs](tabs.md) |
| Content someone needs to see to finish the task | Leave it open, with `SectionHeader` |
| A group surface with a border and padding | [Card](card.md) |
| A list that sits on top of the composer | [Composer stack](prompt-stack-disclosure.md) |
| A group label inside a menu or a command list | The menu's own label ([Dropdown menu](dropdown-menu.md), [Command list](command.md)) |
| A row inside a folded group | [List row](list-row.md) or [Status row](status-row.md) |

## Exports

| Export | Module | Kind | Purpose |
| --- | --- | --- | --- |
| `SectionHeader` | `section-header` | component (function) | A title row that never folds. |
| `CollapsibleSectionHeader` | `section-header` | component (function) | The toggle row alone, with a chevron button and actions. |
| `CollapsibleSection` | `section-header` | component (function) | A `section` with a `CollapsibleSectionHeader` and content that folds. |
| `SECTION_TITLE_CLASS` | `section-header` | class string | `truncate text-xs font-semibold text-muted-foreground`, the section title. |
| `SECTION_COUNT_CLASS` | `section-header` | class string | `inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-state-hover px-1.5 text-2xs font-semibold leading-none tabular-nums text-muted-foreground`, the count pill. |
| `Collapsible` | `collapsible` | component, Radix `Collapsible.Root` re-exported unchanged | Holds the open state. Renders a `div`. |
| `CollapsibleTrigger` | `collapsible` | component, Radix `Collapsible.Trigger` re-exported unchanged | The button that toggles. Unstyled. |
| `CollapsibleContent` | `collapsible` | component (`forwardRef`) | Radix `Collapsible.Content` with the height animation (`COLLAPSIBLE_CONTENT_MOTION`). |

The count pill itself (`SectionCount`) is internal; use `count` and `countLabel`, or `SECTION_COUNT_CLASS` on your own `span`. In your own row, repeat its markup so the label is read (`section-header.tsx:17-23`):

```tsx
<span className={SECTION_COUNT_CLASS}>
  <span aria-hidden>{count}</span>
  <span className="sr-only">{countLabel}</span>
</span>
```

## Props

### `SectionHeader`

No native attributes pass through.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `title` | `string` | required | The title, in `SECTION_TITLE_CLASS`. Truncates. |
| `count` | `number` | none | Shows the count pill after the title. |
| `countLabel` | `string` | none | Screen reader text for the count, such as "3 chats". When set, the number is `aria-hidden` and the label is `sr-only`. Pass it whenever you pass `count`. |
| `description` | `string` | none | One line of `text-xs text-subtle-foreground` after the count. Truncates. |
| `actions` | `ReactNode` | none | Buttons at the end of the row, 4 px apart. Use `Button size="xs" variant="ghost"`. |
| `className` | `string` | none | On the row `div`, merged last. |

### `CollapsibleSectionHeader`

No native attributes pass through. Takes every `SectionHeader` prop, plus:

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `open` | `boolean` | required | Whether the content shows. Sets `aria-expanded` and turns the chevron. |
| `onOpenChange` | `(open: boolean) => void` | required | Called with `!open` on click. |
| `controlsId` | `string` | none | `aria-controls` of the toggle. Pass the id of the content you fold. |
| `leading` | `ReactNode` | none | Drawn inside the toggle between the chevron and the title, such as a `StatusDot`. |

The title, count and description sit inside the toggle `button`; `actions` sit outside it.

### `CollapsibleSection`

No native attributes pass through. Takes every `CollapsibleSectionHeader` prop except `controlsId` (it makes its own with `useId`), plus:

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `children` | `ReactNode` | required | The content that folds. Stays mounted while folded. |
| `className` | `string` | none | On the outer `section`. |
| `headerClassName` | `string` | none | Passed to the header row as `className`. |
| `contentClassName` | `string` | none | On the inner content `div` (`min-h-0 overflow-hidden`). Use `max-h-48 overflow-y-auto` for a list that can be long. |

### `Collapsible`

Radix `Collapsible.Root`. Every `div` attribute passes through, and `asChild` renders your child instead.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `open` | `boolean` | none | Open state, controlled. |
| `defaultOpen` | `boolean` | `false` | Open state, uncontrolled. |
| `onOpenChange` | `(open: boolean) => void` | none | Called when the trigger toggles. |
| `disabled` | `boolean` | `false` | Disables the trigger. Sets `data-disabled` on root, trigger and content. |

### `CollapsibleTrigger`

Radix `Collapsible.Trigger`. Every `button` attribute passes through, plus `asChild`. It has no styles of its own. It sets `type="button"`, `aria-expanded`, `aria-controls` (only while open), `data-state="open" | "closed"` and `data-disabled`. Put `group` on the trigger and style your chevron with `group-data-[state=open]:rotate-90`.

### `CollapsibleContent`

Radix `Collapsible.Content`. Every `div` attribute passes through, plus `asChild`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `forceMount` | `true` | none | Keeps the content and its children mounted while closed. Radix then does not set `hidden`, so closed content stays visible (it gets `data-state="closed"` and plays the closing animation once): hide it yourself, for example with `data-[state=closed]:hidden`. Without it, the content `div` stays in the DOM with `hidden` and its children unmount after the closing animation. |
| `className` | `string` | none | Merged after `overflow-hidden` and the animation classes. |

Radix sets `--radix-collapsible-content-height` and `--radix-collapsible-content-width` on the content, which the animation reads.

## Variants and sizes

| Part | Fine pointer | Coarse pointer | Classes |
| --- | --- | --- | --- |
| `SectionHeader` row | at least 32 px high, 8 px side padding, 8 px gap to actions | same, or as tall as its action | `flex min-h-8 items-center gap-2 px-2` |
| `CollapsibleSectionHeader` row | at least 32 px high, 4 px gap to actions | at least 40 px (the toggle) | `flex min-h-8 items-center gap-1` |
| Toggle button | at least 28 px high, 6 px side padding, 6 px radius | at least 40 px high | `min-h-7 px-1.5 rounded-md pointer-coarse:min-h-10` |
| Chevron | 14 px, turns 90° when open | same | `ChevronRight size-3.5` |
| Title | `text-xs` 12 px, semibold | 14 px on a phone | `SECTION_TITLE_CLASS` |
| Count pill | 16 px high, at least 16 px wide, 6 px side padding, full round | `text-2xs` grows from 10 px to 11 px on a phone; the pill stays 16 px | `SECTION_COUNT_CLASS` |
| Description | `text-xs` 12 px | 14 px on a phone | `min-w-0 truncate text-xs text-subtle-foreground` |
| Action button (`size="xs"`) | 20 px | 36 px | see [Button](button.md) |

Gaps inside the label group: 6 px between title, count and description. Leading content, title, count and description share the toggle in that order.

No variants. The header has no fill of its own; the content has no padding of its own.

Motion:

| What | Duration and easing | Reduced motion |
| --- | --- | --- |
| Chevron turn (`DISCLOSURE_CHEVRON_TRANSITION`) | `--motion-duration-base` 250 ms, `--motion-ease-smooth` | none |
| `CollapsibleSection` opening (`getDisclosureRevealClass(true)`) | grid rows `0fr` to `1fr` and opacity over `--motion-duration-slow` 350 ms, `--motion-ease-smooth` | opacity only, 150 ms |
| `CollapsibleSection` folding | the same over `--motion-duration-base` 250 ms | opacity only, 150 ms |
| `CollapsibleContent` opening (`animate-collapsible-down`) | height from 0 and opacity from 0 over 350 ms, `--motion-ease-smooth` | opacity only |
| `CollapsibleContent` closing (`animate-collapsible-up`) | height to 0 and opacity to 0 over 250 ms | opacity only |
| Toggle hover fill (`LIST_HOVER_TRANSITION`) | no transition | same |

## States

| State | How it looks | What drives it |
| --- | --- | --- |
| Rest | Muted title, chevron in `text-subtle-foreground` | none |
| Hover | Toggle fills with `bg-state-hover`; chevron turns `text-muted-foreground` | `:hover` on the toggle |
| Pressed | No press style (`LIST_HOVER_TRANSITION` keeps scale at 100%) | `:active` |
| Focus | 2 px `outline-ring/80` outline, 2 px outside the toggle | `:focus-visible` (`FOCUS_RING_CLASS`) |
| Open | Chevron turned 90°, content shown | `open`, `aria-expanded="true"` |
| Folded | Chevron points right; content `grid-rows-[0fr]`, `opacity-0`, `pointer-events-none`, `aria-hidden` and `inert` | `open={false}` |
| Disabled | None on the section parts. `Collapsible` sets `data-disabled` for you to style. | `disabled` on `Collapsible` |
| Selected, read-only, busy, error | None | none |
| Forced colours | The focus ring becomes `Highlight`. The count pill fill is replaced by `Canvas`. | `theme.css` forced-colors block |

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | Moves to the toggle, then to the actions. Folded content is skipped. |
| Return or Space | Folds or unfolds the section, and the chevron turns. |

- The toggle is a `button` with `aria-expanded`. Its name is the title, the count label and the description, in that order ("Ready to archive 3 chats").
- `CollapsibleSection` renders `<section aria-label={title}>`, so each one is a region landmark.
- Folded content is `aria-hidden` and `inert`, so screen readers and Tab skip it.
- `SectionHeader` is not a heading. Wrap it or put a heading inside a custom row when the page needs one.
- You supply: `countLabel` whenever you pass `count`; `controlsId` on `CollapsibleSectionHeader`. The header always sets `aria-controls` from it (`section-header.tsx:91`), so keep the element with that `id` mounted while folded, as `CollapsibleSection` does with `inert` and `aria-hidden`. If your body unmounts when folded, pass `controlsId` only while open.
- `CollapsibleTrigger` gets `aria-expanded` and, while open, `aria-controls`, because `CollapsibleContent` unmounts when closed. Give it a visible label or `aria-label`.

## Touch and phones

- The toggle grows to 40 px on a coarse pointer; `xs` action buttons grow to 36 px.
- A `SectionHeader` without actions stays 32 px; it has nothing to tap.
- Type grows on a phone: title and description to 14 px, count to 11 px.
- Hover fill and chevron colour need a hovering pointer.

## Rules

Do:

- Keep `open` in your state and remember it where the user expects (the Glance page keeps a `Set` of folded groups).
- Pass `countLabel` with `count`, with the noun: "3 chats", "1 open wait".
- Use ghost `xs` buttons for actions. They sit outside the toggle, so clicking one never folds the section.
- Give long content `contentClassName="max-h-48 overflow-y-auto"`.
- Use `SECTION_COUNT_CLASS` and `SECTION_TITLE_CLASS` when you need the look inside your own row.
- For a trigger of your own, use `Collapsible` with `CollapsibleTrigger asChild` around a `Button`. `CollapsibleContent` unmounts closed content, while `CollapsibleSection` keeps it mounted and `inert`, so keep state that must survive a fold outside `CollapsibleContent`.
- Use `SectionHeader` for a group that cannot fold. The toggle has no `disabled` prop.

Don't:

- Don't put buttons in `leading`, `title` or `description`. They are inside the toggle button.
- Don't fold content someone needs to finish the task.
- Don't hand-draw a chevron with `rotate-90` and your own `aria-expanded` button.
- Don't use `Collapsible` and `CollapsibleSection` for the same content.

`className` may set side padding, borders and sticky placement on the row (`ThreadInboxReason.tsx` uses `border-b border-border-seam px-3`). It should not change the title size, count pill or toggle height.

## Tokens it uses

| Token | Utility | Used for |
| --- | --- | --- |
| `--muted-foreground` | `text-muted-foreground` | Title, count, hovered chevron |
| `--subtle-foreground` | `text-subtle-foreground` | Description, chevron |
| `--state-hover` | `bg-state-hover` | Count pill fill, toggle hover |
| `--ring` | `outline-ring/80` | Focus ring |
| `--radius` | `rounded-md` (6 px) | Toggle |
| `--text-xs`, `--text-2xs` | `text-xs`, `text-2xs` | Title and description, count |
| `--motion-duration-fast`, `-base`, `-slow`, `--motion-ease-smooth` | through the motion classes | Chevron, reveal, collapsible animation |

Class tokens: `DISCLOSURE_CHEVRON_TRANSITION`, `getDisclosureRevealClass`, `LIST_HOVER_TRANSITION`, `COLLAPSIBLE_CONTENT_MOTION` (`motion`), `FOCUS_RING_CLASS` (`focus-ring`). See [Type](../foundations/type.md), [States](../foundations/states.md) and [Motion](../foundations/motion.md).

## Hand-written versions to replace

### Folding headers

Family: [`section-headers`](../migration/section-headers.md). Recognise them by a `button` with `aria-expanded` and a `ChevronRight` that turns with `rotate-90`. Regex over `.tsx` in `apps/app/src`, `plugins` and `standalone-plugins` (16 matches on 17 December 2026; tree rows and inline reveals among them are left alone, below):

```
(?:open|expanded|isExpanded|\w+Expanded|collapsed|isOpen)\s*(?:&&\s*|\?\s*)["'`]rotate-90
```

| Site | What it is | Becomes |
| --- | --- | --- |
| `apps/app/src/components/secondary-panel/info/info-list.tsx:105` | `InfoSectionHeading`, the inspector's folding title with `InfoCountPill`, `focus-visible:ring-2` | `CollapsibleSectionHeader` (the family's main site) |
| `plugins/tasks/shell/sidebar.tsx:116` | Sidebar group toggle with `SECTION_COUNT_CLASS` | `CollapsibleSectionHeader` |
| `plugins/tasks/views/list/status-group.tsx:33` | Sticky status group header | `CollapsibleSectionHeader` with `className` for the sticky row |
| `plugins/team-chat/app/ChatSidebar.tsx:913`, `:1013`, `:1228` | Starred, Channels and Direct messages groups | `CollapsibleSectionHeader` |
| `plugins/connect/app.tsx:929` | Host group of shared ports, `focus-visible:ring-2` | `CollapsibleSectionHeader` |
| `standalone-plugins/workspace-github/components/workbench.tsx:762` | Sticky repository group inside an `h3` | `CollapsibleSectionHeader` |
| `standalone-plugins/chat-groups/app.tsx:266` | Local `SectionHeader` with `ChevronRight`/`ChevronDown` swap and plugin CSS | `CollapsibleSectionHeader` |
| `apps/app/src/components/plugin/PluginSettings.tsx:601` (chevron at `:636`) | `Collapsible` with a hand-drawn header row | `CollapsibleSection`, or keep `Collapsible` with a shared trigger |
| `plugins/git/ChangeGroup.tsx:26` | `CollapsibleTrigger` styled by hand | `CollapsibleSectionHeader` over `CollapsibleContent`, or keep |
| `plugins/account-pool/app.tsx:497` | A copy of the app-only `SettingsSection` | see [app parts](../app-parts.md) |

Leave alone: file and tree rows (`plugins/monaco-editor/components/FileTreePanel.tsx:459`, `apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx:163`, `standalone-plugins/workspace-github/components/inspector.tsx:595`), inline reveals that are not section titles (`apps/app/src/components/settings/MachinesSettingsSection.tsx:251` "Error details", `apps/app/src/components/thread/timeline/ThreadContextWindowDetails.tsx:203`, `apps/app/src/components/sidebar/AccountCard.tsx:369`, `plugins/account-usage/components/speed-allowance.tsx:31`, `plugins/team-chat/app/ChatSidebar.tsx:1059` "Other channels") and `plugins/theme-preview/specimens.tsx:198`. Those keep `Collapsible`; swap any `focus-visible:ring-*` for `FOCUS_RING_CLASS`.

### Count pills

Family: [`count-badges`](../migration/count-badges.md). Target: `SECTION_COUNT_CLASS`, or `count` and `countLabel`. Recognise them by a `rounded-full` `span` with `tabular-nums`, a 10 or 11 px text size and 4 to 6 px side padding:

```
["'`](?=[^"'`]*(?<![\w:-])rounded-full(?![\w-]))(?=[^"'`]*(?<![\w:-])tabular-nums(?![\w-]))(?=[^"'`]*(?<![\w:-])(?:text-2xs|text-caption|text-\[1[01]px\])(?![\w-]))(?=[^"'`]*(?<![\w:-])(?:px-1(?:\.5)?|min-w-(?:4|5|\[1[68]px\]))(?![\w-]))
```

11 matches on 17 December 2026. Real counts:

| Site | Note |
| --- | --- |
| `apps/app/src/components/secondary-panel/info/info-list.tsx:65` | `InfoCountPill`: `bg-surface-recessed`, `font-normal`, no screen reader label |
| `apps/app/src/components/promptbox/banner/QueuedMessagesCountPill.tsx:40` | `bg-surface-recessed`, `px-1`, animated digits; check before moving |
| `plugins/account-usage/components/usage-footer.tsx:1141` | `font-medium`, tone colours |
| `plugins/tasks/views/board/index.tsx:76` | 20 px high, `font-medium` |
| `standalone-plugins/pursue/app.tsx:140` | Same look as `SECTION_COUNT_CLASS` without `min-w-4` |
| `apps/app/src/components/onboarding/OnboardingStage.tsx:324` | "+N" pill with a border |

Leave alone: `apps/app/src/components/promptbox/banner/prompt-stack-header.tsx:55` (see [Composer stack](prompt-stack-disclosure.md)), `apps/app/src/components/plugin/browse-hero/MiniAppScenes.tsx` (drawings) and `apps/app/src/components/thread/decision-view/DecisionView.tsx:368` (a label chip, see [Badge](badge.md)).

### Section titles

Family: [`section-headers`](../migration/section-headers.md). Target: `SectionHeader`, or `SECTION_TITLE_CLASS`. Recognise them by a group title drawn with `uppercase tracking-wide` or `tracking-wider`, or a local `SectionHeader` or `SECTION_TITLE_CLASS` with other values. This regex finds the uppercase ones (20 matches in `.tsx` on 17 December 2026; some are `dt` labels in key and value lists, which stay):

```
text-(?:2xs|caption|xs)[^"'`]*\buppercase\b[^"'`]*tracking-wid|\buppercase\b[^"'`]*tracking-wid[^"'`]*text-(?:2xs|caption|xs)
```

| Site | Note |
| --- | --- |
| `standalone-plugins/workspace-github/app.tsx:973` | Uppercase group title |
| `standalone-plugins/workspace-github/components/workbench.tsx:190`, `:297`, `:790` | Uppercase group titles |
| `plugins/connect/app.tsx:903` | Uppercase group title |
| `standalone-plugins/glance/components/card.tsx:939` | Uppercase group title |
| `plugins/prompt-library/app.tsx:209` | Local `SectionHeader`: `text-xs font-medium text-subtle-foreground`, sticky |
| `apps/app/src/components/thread/timeline/TurnGitPill.tsx:60` | Local `SECTION_TITLE_CLASS` with `font-medium` and padding |
| `apps/app/src/components/secondary-panel/launcherRow.tsx:64` | `LauncherSectionHeader` with a mono count; app part, check before moving |

## Example

```tsx
import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { CollapsibleSection } from "@omnyo/shared-ui/section-header";

const CHATS = ["Rename the onboarding step", "Update the docs", "Tidy branches"];

export function ReadyToArchive() {
  const [isOpen, setIsOpen] = useState(true);

  return (
    <CollapsibleSection
      title="Ready to archive"
      count={CHATS.length}
      countLabel={`${CHATS.length} chats`}
      open={isOpen}
      onOpenChange={setIsOpen}
      actions={
        <Button size="xs" variant="ghost">
          Archive all
        </Button>
      }
    >
      <ul className="flex flex-col py-1">
        {CHATS.map((chat) => (
          <li key={chat} className="flex h-8 items-center px-2.5 text-sm">
            {chat}
          </li>
        ))}
      </ul>
    </CollapsibleSection>
  );
}
```

## Open questions

- `SectionHeader` and `CollapsibleSectionHeader` render a `div` row (`section-header.tsx:42`, `:87`), so section titles never reach the heading outline, while several hand-written copies are `h2` or `h3`. **Until decided:** a title that must stay a heading keeps its element with `SECTION_TITLE_CLASS` and `SECTION_COUNT_CLASS` on your own row, as the [`section-headers`](../migration/section-headers.md) playbook says.
- Every `CollapsibleSection` is a `section` with `aria-label` (`section-header.tsx:156`), so a page with many of them has many region landmarks. **Until decided:** use it anyway, and give each a short title that differs from its neighbours, since the title names the landmark.
