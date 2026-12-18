# Tooltip

Name an icon-only control.

| | |
| --- | --- |
| Family | Menus and popovers |
| Modules | `tooltip` |
| App import | `import { Tooltip, TooltipContent, TooltipTrigger } from "@omnyo/shared-ui/tooltip";` (`TooltipProvider`, `TOOLTIP_DELAY_MS` and `TOOLTIP_SKIP_DELAY_MS` from the same module) |
| Plugin import | `import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";` Standalone plugins in this repository import `@omnyo/shared-ui/tooltip` like the app. A plugin built outside this repository installs [`tooltip.json`](../../../packages/plugin-registry/r/tooltip.json) (pulls in `@radix-ui/react-tooltip`, `motion`, `overlay-trigger`, `portal-scope` and `utils`) |
| Source | [`tooltip.tsx`](../../../packages/shared-ui/src/components/ui/tooltip.tsx); input tracking in [`overlay-trigger.ts`](../../../packages/shared-ui/src/components/ui/overlay-trigger.ts) |
| Catalog | Components → Tooltip (`components--tooltip--overview`), example [`tooltip.tsx`](../../../apps/app/.ladle/catalog/examples/tooltip.tsx), page [`tooltip.stories.tsx`](../../../apps/app/src/components/ui/tooltip.stories.tsx) |
| Tests | [`tooltip-focus-modality.test.tsx`](../../../apps/app/src/components/ui/tooltip-focus-modality.test.tsx) (hidden when the trigger has no layout; pointer focus does not open it; focus restored after a pointer dismissal does not open it; keyboard focus does; hover always does; a caller's `onFocus` still runs; 700 ms delay and 500 ms skip). Lint: `omnyo/no-native-title-with-aria-label` and `omnyo/no-native-title-on-button` in [`scripts/oxlint-plugin.mjs`](../../../scripts/oxlint-plugin.mjs), errors in `apps/app/src` (off in tests and stories, not on in `plugins` or `standalone-plugins`). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

A Radix tooltip (`@radix-ui/react-tooltip` 1.2): a small caption on the raised surface, 11 px type, that opens after the pointer rests on a control for 700 ms, or at once when keyboard focus reaches it. It never opens on touch and never opens when focus arrives from a click.

## Use it for

- Naming an icon-only button on hover and keyboard focus, with the same words as its `aria-label` (catalog example).
- Adding a short hint or a shortcut to a labelled control: "Toggle sidebar" with ⌘B in a [Keyboard hint](kbd.md) `variant="soft"` inside (catalog Details story, `tooltip.stories.tsx:130`).

## Use something else when

| Situation | Use |
| --- | --- |
| A glyph, dot or count that carries meaning | `MetaChip` with a `description` from [Status row](status-row.md); the description becomes its tooltip and accessible name |
| Showing the full value of truncated text | `title` on the truncated text element only (the lint message allows this) |
| More than a line or two, links or controls | [Popover](popover.md) |
| A preview of what a link leads to | `HoverCard`, on the [Popover](popover.md) page |
| Explaining why a control is disabled to touch users | Text next to it. A tooltip never opens on touch |
| Data points in a chart | The chart's own tooltip |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `TooltipProvider` | component | Radix `Tooltip.Provider` with Omnyo delays. The app mounts one at `apps/app/src/App.tsx:843`. |
| `Tooltip` | component | Radix `Tooltip.Root`, unchanged. |
| `TooltipTrigger` | component (`forwardRef<HTMLButtonElement>`) | Radix `Tooltip.Trigger` that opens on focus only after keyboard input. |
| `TooltipContent` | component (`forwardRef<HTMLDivElement>`) | The caption, portaled, with Omnyo defaults and classes. |
| `TOOLTIP_DELAY_MS` | `const` `700` | Hover delay before the first tooltip opens. |
| `TOOLTIP_SKIP_DELAY_MS` | `const` `500` | Window after a tooltip closes in which the next one opens at once. |

## Props

### `TooltipProvider`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `delayDuration` | `number` | `700` (`TOOLTIP_DELAY_MS`) | Hover delay in ms. |
| `skipDelayDuration` | `number` | `500` (`TOOLTIP_SKIP_DELAY_MS`) | How long after one closes the next opens without delay, in ms. |
| `disableHoverableContent` | `boolean` | `false` | `true` closes the tooltip when the pointer leaves the trigger, even towards the tooltip. |
| `children` | `ReactNode` | required | |

### `Tooltip`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `open`, `defaultOpen`, `onOpenChange` | `boolean`, `boolean`, `(open: boolean) => void` | uncontrolled | Open state. `defaultOpen` is for stories. |
| `delayDuration` | `number` | the provider's | Per-tooltip delay. Only the table-of-contents markers use `0` (`apps/app/src/components/thread/toc/ThreadTableOfContents.tsx:1337`). |
| `disableHoverableContent` | `boolean` | the provider's | Per-tooltip. |

### `TooltipTrigger`

A `button` with Radix `Tooltip.Trigger` props (`asChild` and every `button` attribute). Use `asChild` around a [Button](button.md) or another focusable element.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `asChild` | `boolean` | `false` | Use your child as the trigger. |
| `onFocus` | `FocusEventHandler<HTMLButtonElement>` | | Runs first. If it does not call `preventDefault()` and the last input was a pointer, the trigger cancels Radix's focus-open. If it does call `preventDefault()`, focus never opens the tooltip, from the keyboard either. |

### `TooltipContent`

Radix `Tooltip.Content` props: `side` (`"top"`), `sideOffset`, `align` (`"center"`), `alignOffset`, `avoidCollisions`, `collisionBoundary`, `collisionPadding`, `arrowPadding`, `sticky` (`"partial"`), `hideWhenDetached`, `updatePositionStrategy`, `aria-label` (screen-reader text instead of the children), `onEscapeKeyDown`, `onPointerDownOutside`, `forceMount`, and `div` attributes. Omnyo defaults:

| Prop | Default | Effect |
| --- | --- | --- |
| `sideOffset` | `6` | 6 px from the trigger. |
| `collisionPadding` | `8` | 8 px from the window edge. |
| `avoidCollisions` | `true` | Flips to the other side when there is no room. |
| `hideWhenDetached` | `true` | Hides the tooltip when its trigger scrolls out of view or has no layout. |
| `className` | | Merged last. |

## Variants and sizes

One look.

| Property | Value |
| --- | --- |
| Height | 22 px for one line: 14 px line (`leading-[14px]`) plus 4 px top and bottom (`py-1`) |
| Padding | 10 px sides (`px-2.5`), 4 px top and bottom |
| Width | Fits the text, at most `min(20rem, available width)` (320 px); long text wraps (`break-words`) |
| Type | `text-caption` (11 px), `text-popover-foreground` |
| Radius | 6 px (`rounded-md`) |
| Fill | `bg-(--material-raised)` (`--popover` at 92 % in light, 94 % in dark) behind `--material-raised-filter` (`blur(30px) saturate(180%)`) |
| Shadow | `shadow-(--material-shadow-raised)` |
| Layer | `z-50`, portaled with the `portal-scope` attributes (so it is carved out of window drag regions) |

There is no arrow. The size does not change with the pointer, because a tooltip only opens with a mouse, a trackpad or the keyboard.

## States

| State | How it looks | Driven by |
| --- | --- | --- |
| Closed | Nothing | `data-state="closed"` |
| Opening after the delay | Fades in, scales from 0.97 and slides 4 px from the trigger side over `--motion-duration-fast` (150 ms) (`TOOLTIP_MOTION`) | `data-state="delayed-open"` |
| Opening within the skip window, or on keyboard focus | Appears with no animation | `data-state="instant-open"` |
| Closing | Fades out over `--motion-duration-fast` (150 ms) | `data-state="closed"` |

With reduced motion the delayed open only fades: no scale and no slide.

Forced colours: the tooltip gets a 1 px `CanvasText` outline. With reduced transparency or more contrast the fill is the opaque `--popover` with no blur.

## Keyboard and screen readers

| Input | What happens |
| --- | --- |
| Pointer rests on the control | Opens after 700 ms. |
| Pointer moves to another tooltip control | Opens at once, if within 500 ms of the last one closing. |
| Tab reaches the control | Opens at once. |
| Focus arrives after a click, or an overlay returns focus after a pointer dismissal | Stays closed. |
| Pointer moves onto the tooltip | Stays open (unless `disableHoverableContent`). |
| Pointer leaves, a press or click, focus leaves, the page scrolls the trigger, or Esc | Closes. Focus stays on the control. |
| Touch | Never opens. |

- While open, the trigger has `aria-describedby` pointing at a visually hidden copy of the text with `role="tooltip"`. The tooltip describes; it does not name.
- So an icon-only control still needs `aria-label`, usually with the same words. Mark the `Icon` `aria-hidden="true"`.
- Put shortcuts in the tooltip as [Keyboard hint](kbd.md) and also as `aria-keyshortcuts` on the control.
- Don't put the only copy of information in a tooltip.

## Touch and phones

- A tooltip never opens on touch: Radix ignores touch pointer moves, and a tap is a press, which closes it. The Tablet and Phone frames of the catalog show nothing.
- Anything a touch user needs must be visible or in a tap target. `apps/app/src/components/thread/timeline/MessageActionBar.tsx:390` pairs a Tooltip with a [Popover](popover.md) for touch.
- The mobile app (`apps/mobile`) cannot use it.

## Rules

- Do keep one `TooltipProvider` at the app root. Don't add providers in app code; plugins inside the app use the app's provider, because the app hands its Radix tooltip module to plugins at run time (`apps/app/src/lib/plugin-frontend.ts:33`). The plugin build maps `@radix-ui/react-tooltip` to that module for standalone plugins too (`packages/plugin-build/src/runtime-shims.mjs:35`). No standalone plugin uses Tooltip yet, so check the first one in the app by hand. Tests and the catalog example wrap their own; a plugin's tests can copy the wrapper in `plugins/tasks/vitest.setup.ts`.
- Do use the same words in the tooltip and the `aria-label`.
- Don't use `title` on a control that has `aria-label` or on `Button` (both are lint errors in `apps/app/src`). Use this component.
- Don't put a tooltip on a `disabled` button: it takes no pointer events, so the tooltip never opens. Keep it focusable with `aria-disabled` if the tooltip must explain (as `ResourceOverflowMenuItems` does), and say why in text for touch users.
- Don't put links, buttons or anything to click in a tooltip.
- Keep the text to a few words; it wraps at 320 px.
- `className` may set `max-w-*` for a narrower wrap or `whitespace-nowrap`. It must not change type size, padding, radius, fill or shadow.

## Tokens it uses

Colour: `--material-raised` (from `--popover`), `popover-foreground`. Material: `--material-raised-filter`, `--material-shadow-raised`. Shape: `rounded-md` (6 px). Type: `text-caption`. Motion: `TOOLTIP_MOTION`, `--motion-duration-fast`. See [Color](../foundations/color.md), [Elevation](../foundations/elevation.md), [Type](../foundations/type.md), [Motion](../foundations/motion.md) and [Layers](../foundations/layers.md).

## Hand-written versions to replace

Counts are from 17 December 2026 and leave out tests and stories. Family [`tooltips`](../migration/tooltips.md).

**A raw button with `aria-label` and `title`.** The browser draws that tooltip: it ignores the app's delays and theme and never shows on keyboard focus. Regex: `<button\b(?=[^>]*\baria-label=)[^>]*\btitle=` (multi-line). 97 in 48 files, none in `apps/app/src` (the lint rule): 34 in 20 files in `plugins`, 63 in 28 files in `standalone-plugins`. The two lint rules run only in `apps/app/src`; turn them on for `plugins/**` and `standalone-plugins/**` in `.oxlintrc.json` once these sites have moved, not before, as the [`tooltips`](../migration/tooltips.md) playbook says.

| Files | Count |
| --- | --- |
| `standalone-plugins/state-machines/src/ui/graph/Canvas.tsx` | 9 |
| `standalone-plugins/canvas/components/panel.tsx`, `project-header.tsx`, `project-chat.tsx`, `world.tsx`, `project.tsx` | 6, 5, 5, 3, 3 |
| `plugins/team-chat/app/ChannelTimeline.tsx` (`title` at `:846`, `:863`, `:878`, `:904`, `:921`, `:936`), `ChatSidebar.tsx` (`title` at `:1125`, `:1143`) | 6, 2 |
| `standalone-plugins/glance/components/dev-servers.tsx`, `card.tsx` | 4, 2 |
| `standalone-plugins/workdesk/views.tsx`, `standalone-plugins/chat-groups/app.tsx`, `plugins/provider-usage/app.tsx`, `plugins/inline-vis/app.tsx`, `plugins/agent-annotations/app.tsx` | 3 each |
| `standalone-plugins/chat-topics/app.tsx`, `standalone-plugins/branch-tree/app.tsx`, `plugins/tasks/views/detail/rail.tsx`, `plugins/monaco-editor/components/FileToolbar.tsx` | 2 each |

**A raw button with only `title`.** Regex: `<button\b(?![^>]*\baria-label=)[^>]*\btitle=`. 40 in 29 files (11 in `apps/app/src`). None of them is icon-only: each has text or an image with `alt`. Most are rows whose `title` shows truncated text, which stay. A `title` that names an action or a reason the text does not show moves to a Tooltip, for example `apps/app/src/components/thread/timeline/TurnGitPill.tsx:163` (a commit row with `title="Copy commit SHA"`) and `apps/app/src/components/thread/ThreadInboxReason.tsx:565` (`Send: "…"`).

**A hand-built hint.** Own timers and a `popover="manual"` bubble.

| Site | What it does |
| --- | --- |
| `standalone-plugins/chat-topics/components/hint.tsx:25` | `useHint`: 350 ms delay, `.ct-tip` bubble (`position: fixed`, 6 px radius, 10 px by 6 px padding, 12 px type, `--primary` fill), `aria-hidden`; used by `row-rail.tsx:85` (`RowChip`, which is `MetaChip` by another name) and `:116` |
| `plugins/theme-preview/specimens.tsx:732` | `useDelayedTooltip`, its own timers (a specimen; check before moving) |

**A nested provider.** `apps/app/src/components/layout/WindowTopRowControls.tsx:128` mounts a second `TooltipProvider` inside the app's, which splits the skip window between the top row and the rest of the app. Remove it. Nothing depends on it: the component renders only under the app's provider, and its test wraps its own.

Leave alone: `standalone-plugins/inline-ui/chart.tsx:368` (a chart data tooltip), `plugins/tasks/components/hint.tsx` (a thin `Hint` wrapper over this component), and `title` on truncated text.

## Example

```tsx
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@omnyo/shared-ui/tooltip";

export function ArchiveButton(props: { onArchive: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type="button" variant="ghost" size="icon" aria-label="Archive" onClick={props.onArchive}>
          <Icon name="Archive" aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">Archive</TooltipContent>
    </Tooltip>
  );
}
```

Outside the app (tests, Ladle) wrap it in `<TooltipProvider>`.
