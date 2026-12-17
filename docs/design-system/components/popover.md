# Popover

Show controls or details next to what opened them.

| | |
| --- | --- |
| Family | Menus and popovers |
| Modules | `popover`, `hover-card` |
| App import | `import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@omnyo/shared-ui/popover";` and `import { HoverCard, HoverCardContent, HoverCardTrigger } from "@omnyo/shared-ui/hover-card";` |
| Plugin import | `import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";` and `import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";` Standalone plugins in this repository import `@omnyo/shared-ui/popover` and `@omnyo/shared-ui/hover-card` like the app. A plugin built outside this repository installs [`popover.json`](../../../packages/plugin-registry/r/popover.json) (pulls in `@radix-ui/react-popover`, `motion`, `portal-scope`, `responsive-overlay`, `use-pointer-coarse` and `utils`) and [`hover-card.json`](../../../packages/plugin-registry/r/hover-card.json) (pulls in `@radix-ui/react-hover-card`, `motion` and `utils`) |
| Source | [`popover.tsx`](../../../packages/shared-ui/src/components/ui/popover.tsx), [`hover-card.tsx`](../../../packages/shared-ui/src/components/ui/hover-card.tsx); phone sheet in [`responsive-overlay.tsx`](../../../packages/shared-ui/src/components/ui/responsive-overlay.tsx) |
| Catalog | Components → Popover (`components--popover--overview`), example [`popover.tsx`](../../../apps/app/.ladle/catalog/examples/popover.tsx), page [`popover.stories.tsx`](../../../apps/app/src/components/ui/popover.stories.tsx) (includes the hover card) |
| Tests | [`responsive-overlay.test.tsx`](../../../apps/app/src/components/ui/responsive-overlay.test.tsx) ("responsive Popover": caller widths are cancelled on the phone sheet and kept on desktop; sheet realisation and dismissal callbacks), [`use-hover-popover.test.tsx`](../../../apps/app/src/components/ui/hooks/use-hover-popover.test.tsx) (the app's hover-open hook). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

`Popover` is a Radix popover (`@radix-ui/react-popover` 1.1) on the same translucent raised surface as menus: 384 px wide by default, 16 px padding, 12 px radius. It opens from a button and takes focus. Below 768 px wide it is a bottom sheet. `HoverCard` (`@radix-ui/react-hover-card` 1.1) is a 256 px card that opens after the pointer rests on a link for 700 ms, for a preview only.

## Use it for

- A few settings that belong to one button: a Display button with switches (catalog example), microphone preferences.
- A picker with search: a [Command list](command.md) inside `PopoverContent className="p-0"` (`apps/app/src/components/pickers/MachinePicker.tsx:168`, `EnvironmentPicker`, `BranchPicker`).
- Details about a control that need more than a tooltip: context window use, a notification list (`apps/app/src/components/notifications/NotificationCenter.tsx:346`).
- `HoverCard`: a preview of what a link or chip leads to, such as an image behind an attachment pill (`apps/app/src/components/promptbox/editor/PromptImageAnchorPill.tsx:245`).

## Use something else when

| Situation | Use |
| --- | --- |
| A list of actions or options | [Dropdown menu](dropdown-menu.md) |
| Naming an icon button | [Tooltip](tooltip.md) |
| A question that must be answered before going on | [Dialog](dialog.md) or [Confirmation](confirm-delete-dialog.md) |
| One form value from a known list | [Select](select.md) |
| A message about a result | [Notice](notice.md) |
| Anything a touch user must reach | `Popover`, not `HoverCard`: a hover card never opens on touch |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `Popover` | component | Root. Radix `Popover.Root` on a wide window; on a phone a context provider for the sheet. |
| `PopoverTrigger` | component (`forwardRef<HTMLButtonElement>`) | The button that opens it (`aria-haspopup="dialog"`). |
| `PopoverContent` | component (`forwardRef<HTMLDivElement>`) | The panel, portaled. The bottom sheet on a phone. |
| `PopoverAnchor` | component | Positions the panel against another element than the trigger. Renders only its children on a phone. |
| `HoverCard` | component | Radix `HoverCard.Root`, unchanged. |
| `HoverCardTrigger` | component | Radix `HoverCard.Trigger` (an `a`), unchanged. |
| `HoverCardContent` | component (`forwardRef`) | The card. Not portaled. |

There is no `PopoverClose`. Close from your own `open` state.

## Props

### `Popover`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `open`, `defaultOpen`, `onOpenChange` | `boolean`, `boolean`, `(open: boolean) => void` | uncontrolled, closed | Open state, shared by the panel and the sheet. |
| `modal` | `boolean` | `false` (Radix) | `true` traps focus, blocks outside pointer events, locks page scroll and hides the page from screen readers. Wide window only. |

### `PopoverTrigger`

A `button` with Radix `Popover.Trigger` props (`asChild` and every `button` attribute). The trigger merges `select-none` into `className`, prevents focus and text selection on mouse-down, and blurs a focused text field before opening. A caller's `onMouseDown` runs after that on a wide window and is dropped on a phone.

### `PopoverContent`

Radix `Popover.Content` props: `side` (`"bottom"`), `sideOffset`, `align`, `alignOffset`, `avoidCollisions` (`true`), `collisionBoundary`, `collisionPadding` (`0`), `arrowPadding`, `sticky` (`"partial"`), `hideWhenDetached` (`false`), `onOpenAutoFocus`, `onCloseAutoFocus`, `onEscapeKeyDown`, `onPointerDownOutside`, `onFocusOutside`, `onInteractOutside`, `forceMount`, and `div` attributes. Plus:

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `align` | `"start" \| "center" \| "end"` | `"center"` | Alignment to the trigger. |
| `sideOffset` | `number` | `4` | Gap from the trigger in px. |
| `dismissOnOutsideInteraction` | `boolean` | `true` | `false` keeps it open when the person clicks or focuses outside, and turns off the phone backdrop tap. Esc still closes. |
| `mobileTitle` | `string` | `"Options"` | The phone sheet's screen-reader title. |
| `mobileClassName` | `string` | | Classes on the phone sheet panel (not the content). |
| `onMobileContentAnimationEnd` | `(open: boolean) => void` | | Called when the sheet finishes opening or closing. |
| `autoFocusRef` | `RefObject<HTMLElement \| null>` | | Focuses this element (and selects it if it is an `input`) one frame after opening, only on a wide window with a fine pointer. Radix's own first-control focus is then skipped. |
| `onOpenAutoFocus` | `(event: Event) => void` | | Called on a fine pointer only. On a coarse pointer, or with `autoFocusRef`, the default focus is prevented. |
| `onInteractOutside` | handler | | Runs after the `dismissOnOutsideInteraction` check; `preventDefault()` keeps it open. Also forwarded to the sheet. |
| `className` | `string` | | Merged last on the panel; on a phone on the sheet's content `div` (`overflow-y-auto px-4 pt-2 pb-4`). |

On a phone the positioning props, `onOpenAutoFocus`, `onCloseAutoFocus`, `onFocusOutside` and `autoFocusRef` have no effect, and inline `width`, `minWidth` and `maxWidth` are reset to `auto`, `auto` and `none`, which also overrides width classes such as `w-72`. Other attributes (`aria-label`, `data-*`) land on the content `div`.

### `PopoverAnchor`

Radix `Popover.Anchor` props (`asChild`, `div` attributes). On a phone it renders `children` only.

### `HoverCard`, `HoverCardTrigger`, `HoverCardContent`

| Part | Prop | Type | Default | Effect |
| --- | --- | --- | --- | --- |
| `HoverCard` | `open`, `defaultOpen`, `onOpenChange` | | uncontrolled | Open state. |
| `HoverCard` | `openDelay` | `number` | `700` (Radix) | Rest time before it opens, in ms. |
| `HoverCard` | `closeDelay` | `number` | `300` (Radix) | Time before it closes after the pointer leaves, in ms. |
| `HoverCardTrigger` | `asChild` and `a` attributes | | | The element that opens it on hover or focus. |
| `HoverCardContent` | `align`, `sideOffset` | | `"center"`, `4` | As on `PopoverContent`. |
| `HoverCardContent` | Radix content props | | | `side`, `alignOffset`, `avoidCollisions`, `collisionPadding`, `sticky`, `hideWhenDetached`, `onEscapeKeyDown`, `onPointerDownOutside`, `onFocusOutside`, `onInteractOutside`, `forceMount`, `div` attributes. |

## Variants and sizes

| Property | `PopoverContent` | `HoverCardContent` | Phone sheet (popover only) |
| --- | --- | --- | --- |
| Width | 384 px (`w-96`) | 256 px (`w-64`) | Full width |
| Padding | 16 px (`p-4`) | 16 px (`p-4`) | 16 px sides, 8 px top, 16 px bottom (`px-4 pt-2 pb-4`), below a 32 px handle |
| Radius | 12 px (`rounded-xl`) | 12 px | 16 px top corners |
| Fill | `bg-(--material-raised)` (`--popover` at 92 % light, 94 % dark) behind `--material-raised-filter` (`blur(30px) saturate(180%)`) | same | `bg-background`, 1 px `border`; `bg-black/40` backdrop |
| Shadow | `shadow-(--material-shadow-raised)` | same | none |
| Text | `text-popover-foreground` | same | same |
| Layer | `z-50` | `z-50`, in its parent's stacking context | `z-50` |
| Height | Content height | Content height | At most 92 % of the screen minus the keyboard; scrolls |

Type is whatever you put inside; the surface sets no size.

## States

| State | How it looks | Driven by |
| --- | --- | --- |
| Opening | Fades in, scales from 0.95 and slides 8 px from the trigger side over `--motion-duration-base` (250 ms), from the Radix transform origin (`FLOATING_POPOVER_MOTION`). The phone sheet slides up over 240 ms on `--motion-ease-sheet`, and fades with reduced motion | `data-state="open"`, `data-side` |
| Closing | Fades out and scales to 0.95 over `--motion-duration-fast` (150 ms). With reduced motion both directions only fade | `data-state="closed"` |
| Trigger open | A ghost Button trigger shows `bg-state-active` | `data-state="open"` on the trigger |
| Pinned open | Outside clicks and focus do nothing | `dismissOnOutsideInteraction={false}` |

Forced colours: the panel gets a 1 px `CanvasText` outline. With reduced transparency or more contrast the fill is the opaque `--popover` with no blur.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Return or Space | On the trigger, opens the popover and moves focus to its first control (with a fine pointer). |
| Tab, Shift+Tab | Moves through the controls and wraps inside the popover (Radix focus scope with `loop`). |
| Esc | Closes it and returns focus to the trigger, also after mouse use. `PopoverContent` does not use `handleDesktopOverlayCloseAutoFocus`, so it differs here from a [Dropdown menu](dropdown-menu.md), which returns focus only after keyboard use. |
| Click or focus outside | Closes it, unless `dismissOnOutsideInteraction={false}`. Focus stays where the person put it. |

- The trigger has `aria-haspopup="dialog"`, `aria-expanded` and `aria-controls`. The panel is `role="dialog"`. Name it: put a heading in it and pass `aria-labelledby`, or pass `aria-label`.
- An icon-only trigger needs `aria-label`.
- The phone sheet is `role="dialog"` with `aria-modal`, named by `mobileTitle`; it takes focus, traps Tab and returns focus on close.
- `HoverCard` opens on hover and on keyboard focus of its trigger, after `openDelay`. Its content takes no focus and is not announced. Never put the only copy of anything in it.

## Touch and phones

- Below 768 px wide (or inside `CompactViewportOverrideProvider`) the popover is a bottom sheet. A backdrop tap (unless `dismissOnOutsideInteraction={false}`), Esc or dragging down a quarter of its height or faster than 450 px/s closes it.
- The sheet renders its content two animation frames after the first open (120 ms fallback) and keeps it mounted after.
- Any caller width is cancelled on the sheet; use `mobileClassName` for sheet-only classes.
- On a coarse pointer at any width nothing inside is focused on open, so the on-screen keyboard stays down. `autoFocusRef` is ignored there. On a tablet (coarse pointer, 768 px or wider) focus stays on the trigger; on a phone the sheet panel takes it.
- `HoverCard` never opens on touch (Radix excludes touch pointers). Pair it with a tap target that opens a `Popover`, or show the content elsewhere.
- The mobile app (`apps/mobile`) cannot use it.

## Rules

- Do open a popover from a [Button](button.md) with `PopoverTrigger asChild`, and keep it next to that button.
- Do use `autoFocusRef` for a search field at the top, not `autoFocus`.
- Do set `mobileTitle` when the default "Options" does not name the sheet.
- Do keep children mounted; don't gate them on `open` (DESIGN.md "Keep content during exits").
- Do use `dismissOnOutsideInteraction={false}` only for a panel that must survive clicks elsewhere, such as the notification list.
- Don't nest popovers. Don't put a form that needs a Save step in one; use a [Dialog](dialog.md).
- `className` may set width (`w-64`, `w-80`, `w-auto max-w-80`), padding for an edge-to-edge child (`p-0` for a [Command list](command.md)) and layout (`flex flex-col gap-3`). It must not change radius, fill, blur, shadow or border.

## Tokens it uses

Colour: `--material-raised` (from `--popover`), `popover-foreground`, `background`, `border`. Material: `--material-raised-filter`, `--material-shadow-raised`. Shape: `rounded-xl` (12 px). Motion: `FLOATING_POPOVER_MOTION`, `--motion-duration-base`, `--motion-duration-sheet`, `--motion-ease-sheet`. See [Color](../foundations/color.md), [Elevation](../foundations/elevation.md), [Size and shape](../foundations/size-and-shape.md), [Motion](../foundations/motion.md), [Layers](../foundations/layers.md), [Focus](../foundations/focus.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

Counts are from 17 December 2026 and leave out tests and stories. Family [`menus-and-popovers`](../migration/menus-and-popovers.md).

**A floating panel built by hand.** A `createPortal` or `popover="manual"` element with `role="dialog"`, positioned from `getBoundingClientRect`, an `absolute bottom-full` panel, or a `<details>` disclosure styled as a popover. Regex: `popover="manual"|<details\b[^>]*className="[a-z]+-(?:menu|filters)"|className="[a-z-]*popover\b`. It finds 7 matches in 5 files, three of which belong elsewhere: `standalone-plugins/chat-topics/components/hint.tsx:98` (a hint bubble, see [Tooltip](tooltip.md)) and `standalone-plugins/project-actions/bar-view.tsx:471` and `:484` (an overflow menu, see [Dropdown menu](dropdown-menu.md)). The 8 sites below come from the regex and by hand.

| Site | What it does | Move to |
| --- | --- | --- |
| `standalone-plugins/glance/components/companion.tsx:397` | `createPortal` panel with `role="dialog"`, placed from `getBoundingClientRect` | `Popover` |
| `standalone-plugins/chat-topics/components/task-manager.tsx:265` | `popover="manual"`, `role="dialog"`, placed by hand; opens on hover, focus and right-click | `Popover` |
| `plugins/storage-retention/src/worktrees/sidebar.tsx:503` | `createPortal` `.wt-side-popover`, `position: fixed` | `Popover` |
| `plugins/team-chat/app/MessageComposer.tsx:1265` | Emoji picker, `role="dialog"`, `absolute bottom-full` | `Popover` with `side="top"` |
| `standalone-plugins/skill-discovery/library-page.tsx:202` | `<details className="sd-filters">` filter panel | `Popover` |
| `standalone-plugins/project-actions/bar-view.tsx:92` | `FailurePopover`, `.pa-error-popover` with `role="alert"` | `Popover` |
| `standalone-plugins/chat-topics/app.tsx:639` | `HoverHint`: a `createPortal` `role="tooltip"` card (`.ct-hint`, title and summary) shown after `HINT_DELAY` 2000 ms | `HoverCard` |
| `standalone-plugins/state-machines/src/ui/graph/Canvas.tsx:1913` | `.stm-shortcuts` keyboard help, `role="dialog"` | Candidate: `Popover` |

**The surface restyled by `className`.** `PopoverContent` with `shadow-*`, `bg-*`, `border-*` or `rounded-*`. Regex: `<PopoverContent\b[^>]*className="[^"]*\b(?:shadow-|bg-|border-0|rounded-)`. 3 sites: `apps/app/src/components/promptbox/MicrophonePreferencesPopoverContent.tsx:20` (`w-80 rounded-xl p-4 shadow-lg`), `apps/app/src/components/thread/timeline/ThreadContextWindowIndicator.tsx:302` (`w-auto border-0 bg-transparent p-0 shadow-none`) and `plugins/account-usage/components/usage-footer.tsx:1317` (`bg-sidebar p-0 text-sidebar-foreground`).

Leave alone: `apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx:208` uses Radix `Popover.Root` directly with a virtual anchor at the text selection, which `PopoverAnchor` cannot do on a phone. The app's `useHoverPopover` (`apps/app/src/components/ui/hooks/use-hover-popover.ts`: open after `openDelayMs` 0, close after `closeDelayMs` 160, hoverable content) drives `PaneMaximizeButton.tsx` and `ThreadContextWindowIndicator.tsx`; see [app parts](../app-parts.md).

## Example

```tsx
import { useId, useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Label } from "@omnyo/shared-ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@omnyo/shared-ui/popover";
import { Switch } from "@omnyo/shared-ui/switch";

export function DisplayOptions() {
  const id = useId();
  const [showsArchived, setShowsArchived] = useState(false);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline">Display</Button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label="Display options" mobileTitle="Display" className="flex w-64 flex-col gap-3">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor={`${id}-archived`}>Show archived</Label>
          <Switch id={`${id}-archived`} checked={showsArchived} onCheckedChange={setShowsArchived} />
        </div>
      </PopoverContent>
    </Popover>
  );
}
```

## Open questions

- `HoverCardContent` is not portaled and carries no `portal-scope` attributes (`hover-card.tsx:11-28`), so it sits in its parent's stacking context, can be clipped, and is not carved out of window drag regions (`[data-omnyo-portaled-overlay]` in `theme.css`). It also spells its blur `backdrop-filter-(--material-raised-filter)` where the other surfaces use `[backdrop-filter:var(--material-raised-filter)]`. **Until decided:** use `HoverCard` only outside the title bar and other window-drag regions, under no `overflow-hidden` parent that would clip it.
- The app's `useHoverPopover` and `HoverCard` both open a panel on hover, with different delays (0 and 160 ms against Radix's 700 and 300 ms), and the hook is app only. **Until decided:** leave `PaneMaximizeButton` and `ThreadContextWindowIndicator` on the hook; build new hover previews, and every plugin one, with `HoverCard`.
- `PopoverAnchor` renders only its children on a phone, so a virtual anchor such as the text selection in `TimelineSelectionMenu.tsx:208` has no shared path. **Until decided:** leave `TimelineSelectionMenu` on raw Radix `Popover.Root`; elsewhere anchor to a real element with `PopoverAnchor` and let the phone show the sheet.
- Three callers restyle the surface (`shadow-lg` in `MicrophonePreferencesPopoverContent.tsx:20`, `border-0 bg-transparent p-0 shadow-none` in `ThreadContextWindowIndicator.tsx:302`, `bg-sidebar` in `usage-footer.tsx:1317`), which the [Rules](#rules) forbid, and there is no frameless variant. **Until decided:** leave those three as they are; new popovers keep the surface and change only width, padding and layout.
