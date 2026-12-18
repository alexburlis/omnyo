# Tabs

Switch between sections of one page.

| | |
| --- | --- |
| Family | Navigation |
| Modules | `tabs` |
| App import | `import { Tabs, TabsContent, TabsList, TabsTrigger } from "@omnyo/shared-ui/tabs";` |
| Plugin import | `import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";` Standalone plugins install [`tabs.json`](../../../packages/plugin-registry/r/tabs.json) (pulls in `focus-ring`, `segmented-control`, `utils` and `@radix-ui/react-tabs`). The standalone plugins in this repo depend on `@omnyo/shared-ui` and import `@omnyo/shared-ui/tabs` like the app. |
| Source | [`tabs.tsx`](../../../packages/shared-ui/src/components/ui/tabs.tsx), built on `@radix-ui/react-tabs` 1.1.17 and the track classes in [`segmented-control.tsx`](../../../packages/shared-ui/src/components/ui/segmented-control.tsx) |
| Catalog | Components → Tabs (`components--tabs--overview`), example [`tabs.tsx`](../../../apps/app/.ladle/catalog/examples/tabs.tsx), page [`tabs.stories.tsx`](../../../apps/app/src/components/ui/tabs.stories.tsx) |
| Tests | [`segmented-control.test.tsx`](../../../apps/app/src/components/ui/segmented-control.test.tsx) ("keeps Radix tab semantics while sharing the segmented dimensions"). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

A row of tabs on a recessed track, each showing its own panel below. It shares its track and segment shape with [Segmented control](segmented-control.md), so the two look alike; choose by what the choice does.

## Use it for

- Sections of one page or panel where each section has its own content below the tabs: a work item with Activity, Chats, Pull request and Deploys (`plugins/tasks/views/work/detail.tsx:512`).
- Settings that split into a few areas of one page: Labels, Presets, Folders (`plugins/tasks/views/manage/manage-panel.tsx:958`).

## Use something else when

| Situation | Use |
| --- | --- |
| Each choice changes how the same content is shown, or sets a value (Both, Light, Dark) | [Segmented control](segmented-control.md) |
| Each choice is a top-level place of the app and may carry a badge (Chats, Bots, Team) | [Navigation strip](navigation-strip.md) |
| A flow that someone moves through in order | [Steps](step-indicator.md) |
| A titled group that folds | [Section](section-header.md) |
| Open chats and files in a pane, with close buttons | The app's `PaneTabStrip` (see [app parts](../app-parts.md) and [closeable tabs](../migration/closeable-tabs.md)) |
| Picking the item that a panel shows, from a list | [List row](list-row.md) |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `Tabs` | component, Radix `Tabs.Root` re-exported unchanged | Holds the selected value and links each trigger to its panel. Renders a `div`. |
| `TabsList` | component (`forwardRef<HTMLDivElement>`) | The track. Role `tablist`. Adds `size` and `data-on-fill`. |
| `TabsTrigger` | component (`forwardRef<HTMLButtonElement>`) | One tab. Role `tab`. |
| `TabsContent` | component (`forwardRef<HTMLDivElement>`) | One panel. Role `tabpanel`. |

The module exports no class constants. The track and segment shapes come from `SEGMENTED_TRACK_CLASS` and `SEGMENTED_SEGMENT_BASE_CLASS` in `segmented-control`.

## Props

### `Tabs`

Radix `Tabs.Root`. Every `div` attribute passes through, and `asChild` renders your child instead.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `value` | `string` | none | The selected tab, controlled. |
| `defaultValue` | `string` | none | The selected tab, uncontrolled. With neither `value` nor `defaultValue`, no tab is selected and every panel is empty until someone picks one. |
| `onValueChange` | `(value: string) => void` | none | Called when a tab is selected. |
| `activationMode` | `"automatic" \| "manual"` | `"automatic"` | Automatic selects a tab when it receives focus. Manual waits for Space or Return. |
| `orientation` | `"horizontal" \| "vertical"` | `"horizontal"` | Which arrow keys move between tabs. Sets `data-orientation` on the root and panels and `aria-orientation` on the list. The track stays horizontal. |
| `dir` | `"ltr" \| "rtl"` | from a Radix `DirectionProvider`, else `ltr` | Swaps Left and Right. |
| `className` | `string` | none | On the root `div`. Use it for width and placement (`w-full max-w-md` in the example). |

### `TabsList`

Radix `Tabs.List`. Every `div` attribute passes through, plus `asChild`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `size` | `"default" \| "sm"` | `"default"` | Track height, see [Variants and sizes](#variants-and-sizes). It does not change the triggers. |
| `loop` | `boolean` | `true` | The arrow keys wrap from the last tab to the first. |
| `aria-label` | `string` | none | Names the list. Every catalog use passes one. |
| `className` | `string` | none | Merged last with `cn`. `w-full` fills the row. |

It always sets `data-on-fill=""`, which swaps `--muted-foreground` and `--subtle-foreground` for their on-fill values inside the track so muted labels keep their contrast on the recessed fill.

### `TabsTrigger`

Radix `Tabs.Trigger`. Every `button` attribute passes through, plus `asChild`; `type="button"` is set. Radix gives it the id `<base>-trigger-<value>`, so `value` must be unique within one `Tabs`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `value` | `string` | required | Links the trigger to the `TabsContent` with the same value. |
| `disabled` | `boolean` | `false` | Cannot be selected, is skipped by the arrow keys, draws at 50% opacity and takes no pointer events. Sets `data-disabled`. |
| `className` | `string` | none | Merged last with `cn`. |
| `children` | `ReactNode` | none | The label, and an optional leading `Icon`, which is sized 14 px. |

### `TabsContent`

Radix `Tabs.Content`. Every `div` attribute passes through, plus `asChild`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `value` | `string` | required | Shown when the trigger with this value is selected. |
| `forceMount` | `true` | none | Keeps the panel and its children mounted while unselected. Radix then no longer sets `hidden`, so every forced panel shows: hide the inactive ones yourself (`data-[state=inactive]:hidden`). Without it, an unselected panel renders an empty `div` with `hidden`, and its children unmount. |
| `className` | `string` | `mt-2` plus the focus ring | Merged last. Replace `mt-2` with the spacing you need (`pt-3` in the Tasks manage panel). |

Radix gives the panel `tabIndex={0}`, so it is a Tab stop.

## Variants and sizes

One look, two track heights.

| `size` | Track, fine pointer | Track, coarse pointer | Track padding | Track radius |
| --- | --- | --- | --- | --- |
| `default` | 28 px (`h-7`) | 32 px (`pointer-coarse:h-8`) | 2 px (`p-0.5`) | 8 px (`rounded-lg`) |
| `sm` | 24 px (`h-6`) | 28 px (`pointer-coarse:h-7`) | 2 px | 8 px |

Each trigger, at both sizes:

| | Fine pointer | Tablet (coarse, 768 px and wider) | Phone (coarse, up to 767 px) |
| --- | --- | --- | --- |
| Side padding | 12 px (`px-3`) | 12 px | 12 px |
| Text | `text-sm`, 13 px, `font-normal` | 13 px, `font-medium` | 15 px, `font-medium` |
| Radius | 6 px (`rounded-md`) | 6 px | 6 px |
| Icon | 14 px, 6 px gap to the label | same | same |

Width: the list is `w-fit max-w-full`. Each column is `minmax(max-content, 1fr)`, so a tab never shrinks below its label and spare width is shared equally. Add `w-full` to `TabsList` to fill the row. When the labels do not fit, the list scrolls sideways and hides its scrollbar.

| Part | Token |
| --- | --- |
| Track | `bg-surface-recessed` (`--surface-recessed`: ink 6% over transparent, light and dark) |
| Label at rest | `text-muted-foreground`, on-fill value |
| Label on hover and selected | `text-foreground` |
| Selected tab | `bg-surface-thumb` (light: canvas; dark: ink 21% into canvas) and `shadow-control` |
| Panel | No surface. 8 px above it (`mt-2`). |

## States

| State | How it looks | What drives it |
| --- | --- | --- |
| Rest | Muted label on the track | none |
| Hover | Label turns `text-foreground`. No fill. | `:hover` |
| Pressed | Selects on mouse down (left button, Ctrl not held), before release | Radix `onMouseDown` |
| Focus | A 2 px ring inside the tab (`INSET_FOCUS_RING_CLASS`, `outline-ring/80`). The panel draws a 2 px ring 2 px outside it (`FOCUS_RING_CLASS`). | `:focus-visible` |
| Selected | Raised thumb fill with `shadow-control`, foreground label | `data-state="active"`, `aria-selected="true"` |
| Disabled | 50% opacity, no pointer events | `disabled` |
| Increased contrast | The selected tab gets a 1 px `--input` outline, inset 1 px, while it is not focused | `@media (prefers-contrast: more)` in `theme.css` |
| Forced colours | The selected tab fills with `Highlight` and its text is `HighlightText`. The focus ring is `Highlight`. | `[aria-selected="true"]` and `--ring` rules in `theme.css` |

There is no busy, error, read-only or open state. Colour, fill and shadow change over `--motion-duration-fast` (150 ms) on `--motion-ease-standard` (`transition-[color,background-color,box-shadow]` with the Tailwind defaults). Panels swap in the same frame. DESIGN.md's "segments never animate their own fill" describes `SegmentedControl`'s sliding indicator; Tabs has no indicator, so each tab fades its own fill.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | Moves onto the selected tab (one Tab stop for the whole list). The next Tab moves to the panel, then into its content. |
| Left or Right arrow | Moves to the previous or next tab, and selects it with the default `activationMode="automatic"`. Wraps at both ends (`loop`). Swapped in `rtl`. Ignored when `orientation="vertical"`. |
| Up or Down arrow | The same, only when `orientation="vertical"` |
| Home or Page Up, End or Page Down | Moves to the first or last tab (and selects it in automatic mode) |
| Space or Return | Selects the focused tab. Only needed with `activationMode="manual"`, where the arrow keys move focus without selecting. |

Disabled tabs are skipped. An arrow, Home, End, Page Up or Page Down with Shift, Ctrl, Alt or Cmd held does nothing.

- The list is `role="tablist"` with `aria-orientation`. Each trigger is `role="tab"` with `aria-selected` and `aria-controls` pointing at its panel. Each panel is `role="tabpanel"` with `aria-labelledby` pointing at its trigger.
- You supply: an `aria-label` (or `aria-labelledby`) on `TabsList`, and an `aria-label` on a trigger that shows only an icon.
- A count in the label is read as part of the tab's name ("Chats 3" in the Tasks work detail).

## Touch and phones

- The track is 32 px (`default`) or 28 px (`sm`) on a coarse pointer. That is below a 44 px touch target; the whole track row is the hit area.
- Labels switch to medium weight on a coarse pointer and grow to 15 px on a phone.
- There is no hover effect on touch. An overflowing list scrolls with a swipe.
- In the desktop app, `role="tab"` gets the arrow cursor, and `role="tab"` and `role="tablist"` get no text selection (`apps/app/src/platform-behavior.css`).

## Rules

Do:

- Name every `TabsList` with `aria-label`. `plugins/tasks/views/manage/manage-panel.tsx:959` has none; add one when you touch it.
- Give each trigger a `TabsContent` with the same `value`, or render the content yourself from `value`.
- Use `w-full` on `TabsList` for a full-width row, and `size="sm"` in a dense panel.

Don't:

- Don't use Tabs for an app's places or to set a value.
- Don't pass `orientation="vertical"`. It changes only the arrow keys; the track stays a horizontal grid (`SEGMENTED_TRACK_CLASS`, `grid-flow-col`).
- Don't add `flex-1` to triggers (`plugins/tasks/views/work/detail.tsx:514` does). The grid already shares the width.
- Don't draw a coloured badge inside a trigger. Tabs has no badge slot; that is what [Navigation strip](navigation-strip.md) is for.
- Don't hand-write a `role="tablist"` row with your own arrow-key handler.

`className` may set placement, width and margins, and replace the panel's `mt-2`. It may not change the track height, radius, fill, the selected fill, text size, colour or focus ring.

## Tokens it uses

| Token | Utility | Used for |
| --- | --- | --- |
| `--surface-recessed` | `bg-surface-recessed` | Track |
| `--surface-thumb` | `bg-surface-thumb` | Selected tab |
| `--shadow-control` | `shadow-control` | Selected tab |
| `--muted-foreground-on-fill`, `--subtle-foreground-on-fill` | through `data-on-fill` | Labels at rest |
| `--foreground` | `text-foreground` | Hover and selected label |
| `--ring` | `outline-ring/80` | Focus rings |
| `--input` | none (raw rule) | Increased-contrast outline |
| `--radius` | `rounded-lg` (8 px), `rounded-md` (6 px) | Track and tab corners |
| `--text-sm` | `text-sm` | Label |
| `--motion-duration-fast`, `--motion-ease-standard` | Tailwind default transition | Colour and fill change |

Class tokens: `SEGMENTED_TRACK_CLASS`, `SEGMENTED_SEGMENT_BASE_CLASS` (`segmented-control`), `INSET_FOCUS_RING_CLASS`, `FOCUS_RING_CLASS` (`focus-ring`). Values are on [Color](../foundations/color.md), [Size and shape](../foundations/size-and-shape.md), [Focus](../foundations/focus.md) and [Motion](../foundations/motion.md).

## Hand-written versions to replace

Family: [`tabs`](../migration/tabs.md). Recognise them by an element with `role="tablist"` whose buttons carry `role="tab"`, `aria-selected` and a local `onKeyDown` for the arrow keys. Regex over `.tsx` in `apps/app/src`, `plugins` and `standalone-plugins`: `role="tablist"` (9 matches on 17 December 2026; two are left alone, below).

| Site | What it is | Note |
| --- | --- | --- |
| `plugins/provider-usage/app.tsx:827` | Usage provider tabs | Own roving tabindex and arrow handler, `focus-visible:ring-2` instead of the focus-ring token |
| `plugins/memory/bot-learning-history.tsx:1020` | Learning tabs made of `Button`s | Left and Right both move to the next sibling, so Left goes the wrong way |
| `plugins/automations/bot-home.tsx:299` | Private conversation sections | Swaps `Button` variants for the selected tab |
| `plugins/automations/workflow-draft-reader.tsx:218` | Delivery days | Scrolls sideways with snap; keep the overflow behaviour Tabs already has |
| `plugins/team-chat/app.tsx:1010` | Channel details: About, Bookmarks | Segmented look drawn by hand; no arrow keys, no panel ids |
| `plugins/tasks/views/work/rail.tsx:409` | Stage lanes | Each tab carries a signal dot and a count; Tabs has no badge slot, so check [Navigation strip](navigation-strip.md) first |
| `standalone-plugins/canvas/components/editor.tsx:117` | Canvas tools | Styled by the plugin's `cnv-workbench-tabs` CSS class |

Leave alone: `apps/app/src/views/thread-detail/PaneTabStrip.tsx:489` (closeable pane tabs, [`closeable-tabs`](../migration/closeable-tabs.md)) and `apps/app/src/components/showcase-hero/ShowcaseHeroCarousel.tsx:373` (a carousel pager). `plugins/plugin-api-docs/src/wireframes.tsx:894` draws a single `role="tab"` in a guide picture; leave it too.

## Example

```tsx
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@omnyo/shared-ui/tabs";

export function WorkItemTabs() {
  return (
    <Tabs defaultValue="activity" className="w-full max-w-md">
      <TabsList aria-label="Work item" className="w-full">
        <TabsTrigger value="activity">Activity</TabsTrigger>
        <TabsTrigger value="chats">Chats</TabsTrigger>
        <TabsTrigger value="deploys" disabled>
          Deploys
        </TabsTrigger>
      </TabsList>
      <TabsContent value="activity" className="text-sm text-muted-foreground">
        Moved to In review 12 minutes ago.
      </TabsContent>
      <TabsContent value="chats" className="text-sm text-muted-foreground">
        Three chats are working on this item.
      </TabsContent>
    </Tabs>
  );
}
```

In a plugin, import from `@/components/ui/tabs`.

## Open questions

- `TabsList size="sm"` lowers only the track; triggers keep `px-3 text-sm` (`tabs.tsx:42`), while `SegmentedControl size="sm"` uses `px-2.5 text-xs`. **Until decided:** use `size="sm"` as it is, and do not shrink the triggers with `className`.
