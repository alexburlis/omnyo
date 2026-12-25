# Dialog

Ask for input or a decision before anything else. A sheet on phones.

| | |
| --- | --- |
| Family | Dialogs and sheets |
| Modules | `dialog`, `responsive-overlay` |
| App import | `import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@omnyo/shared-ui/dialog";` For a bare sheet: `import { ResponsiveDrawerShell } from "@omnyo/shared-ui/responsive-overlay";` |
| Plugin import | `import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";` Standalone plugins install [`dialog.json`](../../../packages/plugin-registry/r/dialog.json) (pulls in `focus-ring`, `icon`, `motion`, `portal-scope`, `responsive-overlay`, `use-browser-dimming-modal`, `utils`, `@radix-ui/react-dialog` and `@radix-ui/react-slot`) and, through it, [`responsive-overlay.json`](../../../packages/plugin-registry/r/responsive-overlay.json) (pulls in `motion`, `overlay-trigger`, `portal-scope`, `use-compact-viewport`, `use-pointer-coarse`, `utils`, `@radix-ui/react-slot`). The standalone plugins in this repo import `@omnyo/shared-ui/dialog` like the app. A plugin that needs a bare sheet uses `experimental_ResponsiveDrawerShell` from `@omnyo/plugin-sdk/app`, which adds the plugin's portal scope. |
| Source | [`dialog.tsx`](../../../packages/shared-ui/src/components/ui/dialog.tsx) on `@radix-ui/react-dialog`; [`responsive-overlay.tsx`](../../../packages/shared-ui/src/components/ui/responsive-overlay.tsx) for the phone sheet |
| Catalog | Components → Dialog (`components--dialog--overview`), example [`dialog.tsx`](../../../apps/app/.ladle/catalog/examples/dialog.tsx), page [`dialog.stories.tsx`](../../../apps/app/src/components/ui/dialog.stories.tsx) (frames `components--dialog--open`, `--busy`, `--failed`, `--long`) |
| Tests | [`responsive-overlay.test.tsx`](../../../apps/app/src/components/ui/responsive-overlay.test.tsx), [`dialog.browser-dimming.test.tsx`](../../../apps/app/src/components/ui/dialog.browser-dimming.test.tsx), [`RenameDialog.test.tsx`](../../../apps/app/src/components/dialogs/RenameDialog.test.tsx), [`picker-in-dialog.test.tsx`](../../../apps/app/src/components/pickers/picker-in-dialog.test.tsx), [`app.test.tsx`](../../../packages/plugin-sdk/src/__tests__/app.test.tsx) (plugin drawer), [`responsive-drawer-interaction.test.tsx`](../../../plugins/plugin-api-docs/test/responsive-drawer-interaction.test.tsx). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

A modal box in the middle of the window over a dim backdrop. Below 768 px wide (`useIsCompactViewport`, `(max-width: 767px)`) the same markup opens as a sheet from the bottom with a drag handle, with no extra code. `responsive-overlay` holds that sheet and the helpers that Popover, Dropdown menu, Select and Context menu use to switch to it.

## Use it for

- A short form that must be finished or cancelled before anything else: New branch, New task (`plugins/tasks/views/manage/new-task-dialog.tsx:442`), Add plugin (`apps/app/src/components/plugin/management/AddPluginDialog.tsx:57`).
- A decision that needs more than yes or no: Update Omnyo now (`apps/app/src/components/app-update/UpdateOmnyoNowDialog.tsx:39`).
- A large view that takes over for a moment: a search modal (`plugins/team-chat/app/SearchModal.tsx:251`).

## Use something else when

| Situation | Use |
| --- | --- |
| Confirming a delete | [Confirmation](confirm-delete-dialog.md) |
| Renaming something with no name on screen to edit | [Rename dialog](rename-dialog.md) |
| A name on screen that can be edited in place | [Inline rename](inline-rename.md) |
| A few controls next to a button | [Popover](popover.md) |
| A list of actions | [Dropdown menu](dropdown-menu.md) |
| Searching for one thing and running it | [Command list](command.md) (`CommandDialog`) |
| A problem or a result | [Notice](notice.md) |
| A flow with several steps | [Steps](step-indicator.md) inside the dialog |

## Exports

### `dialog`

| Export | Kind | Purpose |
| --- | --- | --- |
| `Dialog` | component (function) | Root. Holds open state and switches between the desktop dialog and the phone sheet. |
| `DialogTrigger` | component (`forwardRef<HTMLButtonElement>`) | The button that opens it. Desktop: Radix `Dialog.Trigger`. Phone: a button that toggles the sheet. |
| `DialogContent` | component (`forwardRef<HTMLDivElement>`) | The box (desktop) or the sheet body (phone), with the close button. |
| `DialogHeader` | component (function) | Title and description block. `data-slot="dialog-header"`. |
| `DialogFooter` | component (function) | Button row. |
| `DialogTitle` | component (`forwardRef<HTMLHeadingElement>`) | The dialog's name. Required. |
| `DialogDescription` | component (`forwardRef`) | One line under the title, read with it. |
| `DialogClose` | component (`forwardRef<HTMLButtonElement>`) | Any button that closes it, such as Cancel. |
| `DialogOverlay` | component (`forwardRef`) | The desktop backdrop. `DialogContent` already renders it; use it only to build another modal on Radix. |

`DialogPortal` is not exported.

### `responsive-overlay`

| Export | Kind | Purpose |
| --- | --- | --- |
| `ResponsiveDrawerShell` | component | The bottom sheet with backdrop, handle, focus trap and drag to close. Renders nothing until first opened. |
| `PersistentResponsiveDrawerShell` | component | The same sheet, always mounted; `presented` decides whether it shows. |
| `useResponsiveRoot` | hook | `(open?, onOpenChange?, defaultOpen = false)` returns `{ isCompactViewport, open, onOpenChange }`, controlled or not. Blurs a focused text field before a phone sheet closes. |
| `useResponsiveOverlayBehavior` | hook | Returns `{ presentation: "drawer" \| "floating", supportsHover }`. |
| `useResponsiveDrawerRealization` | hook | `({ open, enabled? })` returns `{ isContentRealized, realizeContent }`. Waits two animation frames (120 ms fallback) before mounting heavy sheet content. |
| `usePersistentOverlayFocus` | hook | Registers a panel in the sheet stack: Esc, Tab wrapping, focus return. Used by the image lightbox and the compact secondary panel. |
| `createResponsiveOverlayRoot` | factory | Builds a responsive root for a Radix primitive (Popover, Dropdown menu). |
| `createResponsiveOverlayTrigger` | factory | Builds a trigger that is the Radix trigger on desktop and `MobileTrigger` on phones. |
| `createSimpleOverlayContext` | factory | A context with `ResponsiveOverlayContextValue` defaults. |
| `MobileTrigger` | component (`forwardRef<HTMLButtonElement>`) | A button or `Slot` with `aria-expanded`, `aria-haspopup`, `data-state` and `select-none` that toggles a sheet. |
| `stripRadixContentProps` | function | Removes Radix positioning and focus props (`side`, `sideOffset`, `align`, `alignOffset`, `collisionPadding`, `collisionBoundary`, `arrowPadding`, `sticky`, `hideWhenDetached`, `avoidCollisions`, `onOpenAutoFocus`, `onCloseAutoFocus`, `onEscapeKeyDown`, `onPointerDownOutside`, `onFocusOutside`, `onInteractOutside`) before spreading onto a `div`. |
| `handleDesktopOverlayCloseAutoFocus` | function | Returns focus to a trigger only after keyboard use and only when nothing else took focus. Used by Dropdown menu. |
| `measureDrawerKeyboardOverlap` | function | How far the on-screen keyboard covers the layout viewport. Ignores less than 80 px. |
| `COMPACT_SHEET_CONTENT_STYLE` | constant | `{ width: "auto", minWidth: "auto", maxWidth: "none" }` for menu content inside a sheet. |
| `ResponsiveOverlayContextValue` | interface | `{ isCompactViewport: boolean; open: boolean; onOpenChange(open): void }`. |

## Props

### `Dialog`

Radix `Dialog.Root` on desktop. It renders no element.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `open` | `boolean` | none | Open state, controlled. Leave it out for an uncontrolled dialog, which starts closed. |
| `onOpenChange` | `(open: boolean) => void` | none | Called on open and close from any source: trigger, close button, Esc, ⌘., backdrop, drag. |
| `defaultOpen` | `boolean` | none | Ignored. The root always starts closed unless `open` is passed. |
| `modal` | `boolean` | `true` | Desktop only. `false` drops the backdrop (`DialogOverlay` renders nothing), the focus trap, the page scroll lock and `aria-hidden` on the page, so the page behind stays reachable; focus returns to the trigger only when nobody clicked outside. The phone sheet is always modal. |
| `children` | `ReactNode` | none | Trigger and content. |

### `DialogTrigger`

Every `button` attribute passes through, plus `asChild`. It adds `select-none` and keeps a mouse press from selecting text. Desktop: Radix sets `aria-haspopup="dialog"`, `aria-expanded`, `aria-controls` and `data-state`, and blurs a focused text field first. Phone: `MobileTrigger` sets `aria-expanded`, `aria-haspopup="dialog"` and `data-state`; your `onClick` runs first and can call `preventDefault()` to stop the toggle.

### `DialogContent`

Radix `Dialog.Content`. Every `div` attribute passes through. On a phone, Radix-only props are stripped; `onEscapeKeyDown`, `onPointerDownOutside` and `onInteractOutside` are handed to the sheet.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `className` | `string` | none | Desktop: merged after the box classes, so `sm:max-w-md`, `max-w-xl`, `p-4` or `gap-3` override. Phone: merged into the sheet body, then `max-w-none` is added last. |
| `hideCloseButton` | `boolean` | `false` | Removes the corner close button and the title padding kept for it. |
| `overlayClassName` | `string` | none | Desktop only: classes for the backdrop. |
| `compactContentClassName` | `string` | none | Phone only: classes for the sheet panel itself. |
| `onAfterCloseAutoFocus` | `() => void` | none | Runs after focus has returned on close (a microtask after Radix's `onCloseAutoFocus` on desktop; after the sheet restores focus on phones). Use it to focus something else. |
| `onOpenAutoFocus` | `(event: Event) => void` | none | Desktop only. `event.preventDefault()` keeps focus off the first control. |
| `onCloseAutoFocus` | `(event: Event) => void` | none | Desktop only. Runs before Radix focuses the `DialogTrigger`; `event.preventDefault()` stops that so you can focus something else. |
| `onEscapeKeyDown` | `(event: KeyboardEvent) => void` | none | `event.preventDefault()` keeps it open on Esc. Desktop and phone. |
| `onPointerDownOutside` | `(event) => void` | none | `event.preventDefault()` keeps it open on a backdrop click. Desktop and phone. |
| `onInteractOutside` | `(event) => void` | none | Same, for any outside interaction. Desktop and phone. |
| `onFocusOutside` | `(event) => void` | none | Desktop only (stripped on phones). A modal dialog already ignores focus moving outside. |
| `asChild` | `boolean` | `false` | Desktop: Radix draws the box on your child. Phone: not stripped; avoid it. |
| `forceMount` | `true` | none | Has no useful effect. Desktop: `DialogContent` does not pass `forceMount` to its `Dialog.Portal`, so the portal still unmounts the content when it closes. Phone: it is not stripped and lands on the body `div` as an unknown attribute. Do not use it. |
| `onKeyDown` | `KeyboardEventHandler` | none | Runs before the ⌘. handler; `preventDefault()` stops ⌘. from closing. |

While closing, the content keeps its last children so it does not go blank during the exit animation.

### `DialogClose`

Every `button` attribute passes through, plus `asChild`. Desktop: Radix `Dialog.Close`. Phone: a `button` (or `Slot`) that calls `onOpenChange(false)` after your `onClick`, unless you call `preventDefault()`.

### `DialogHeader`, `DialogFooter`

Plain `div`s. Every `div` attribute passes through; `className` is merged last.

| Part | Classes |
| --- | --- |
| `DialogHeader` | `flex flex-col space-y-1.5 text-left`, `data-slot="dialog-header"` |
| `DialogFooter` | `flex flex-col-reverse gap-2 sm:flex-row sm:justify-end` |

### `DialogTitle`, `DialogDescription`

Radix `Dialog.Title` (`h2`) and `Dialog.Description` (`p`) on desktop; a plain `h2` and `p` on phones that register their ids with the sheet. Every attribute passes through, plus `asChild` and `id` (an id is generated when you leave it out).

| Part | Classes |
| --- | --- |
| `DialogTitle` | `text-base font-semibold leading-none tracking-tight`, `data-slot="dialog-title"` |
| `DialogDescription` | `text-sm text-muted-foreground` |

### `ResponsiveDrawerShell`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `open` | `boolean` | required | Shows the sheet. Until the first open it renders nothing; on the first open it shows a 128 px placeholder (`min-h-32`) for up to two frames. |
| `onOpenChange` | `(open: boolean) => void` | required | Called with `false` on Esc, backdrop click or drag. |
| `children` | `ReactNode` | required | Sheet body. |
| `srLabel` | `string` | none | Renders an `sr-only` `h2` and labels the sheet with it. |
| `labelledBy`, `describedBy` | `string` | none | `aria-labelledby` and `aria-describedby` of the sheet. |
| `contentClassName` | `string` | none | Classes on the sheet panel. |
| `closeOnBackdropClick` | `boolean` | `true` | `false` keeps it open on a backdrop click. |
| `motionDurationMs` | `number` | `MOTION_DURATION_MS.sheet` (160) | Slide duration. |
| `animateClose` | `boolean` | `true` | `false` hides it without the slide. |
| `onAfterCloseAutoFocus` | `() => void` | none | After focus returns on close. |
| `onContentAnimationEnd` | `(open: boolean) => void` | none | After the slide settles. |
| `onEscapeKeyDown`, `onPointerDownOutside`, `onInteractOutside` | handlers | none | `preventDefault()` keeps it open. |
| `portalPluginId` | `string` | none | Portals into a plugin's scope. Plugins get this through `experimental_ResponsiveDrawerShell`. |

`PersistentResponsiveDrawerShell` takes the same props plus `presented` (default `true`); it is always mounted.

## Variants and sizes

One look per viewport.

Desktop dialog:

| Part | Fine pointer | Coarse pointer (tablet) | Classes |
| --- | --- | --- | --- |
| Box width | window minus 32 px, at most 512 px | same | `w-[calc(100vw-2rem)] max-w-lg` |
| Box height | at most window minus 32 px; scrolls as a whole | same | `max-h-[calc(100dvh-2rem)] overflow-y-auto` |
| Padding, gap | 24 px, 16 px between children | same | `p-6 gap-4` |
| Radius | 16 px | same | `rounded-2xl` |
| Close button | 28 px, 12 px from the top right, 6 px radius, 16 px X | 44 px | `size-7 pointer-coarse:size-11 rounded-md` |
| Title space for the close button | 24 px right padding on the title | same | `[&_[data-slot=dialog-title]]:pr-6` |
| Title | `text-base` 15 px, semibold, line height 1 | 16 px | |
| Description | `text-sm` 13 px | 13 px (15 px on a phone) | |
| Footer buttons (`Button` default size) | 28 px | 36 px | see [Button](button.md) |
| Footer | stacked, primary on top, 8 px gap, below 640 px; one row aligned right from 640 px | same | |

Phone sheet:

| Part | Size | Classes |
| --- | --- | --- |
| Panel | full width, at most 92% of the viewport height minus the keyboard, so at least 8% of the page shows above it; 16 px top corners, 1 px border. It also carries `mt-24`, which does not move a fixed panel pinned to the bottom. | `fixed inset-x-0 bottom-0 mt-24 flex flex-col max-h-[calc(92dvh-var(--omnyo-drawer-keyboard-inset,0px))] rounded-t-2xl border bg-background` plus safe-area padding |
| Handle | 64 by 32 px hit area, 40 by 4 px bar | `h-8 w-16`, bar `h-1 w-10 rounded-full bg-muted-foreground/20` |
| Body | 16 px sides, 8 px top, 16 px bottom, 16 px gap; scrolls | `px-4 pt-2 pb-4 gap-4 overflow-y-auto` |
| Close button | 44 px on touch (28 px with a mouse), 12 px from the right, 8 px from the top | `size-7 pointer-coarse:size-11` |
| Header space for the close button | 36 px right padding | `[&_[data-slot=dialog-header]]:pr-9` |

Surfaces:

| Part | Token or value | Light | Dark |
| --- | --- | --- | --- |
| Desktop box | `bg-surface-elevated` | `--canvas` | ink 10% into canvas |
| Desktop shadow | `shadow-(--material-shadow-float)` | hairline, highlight and `0 18px 40px -10px` float shadow | same model |
| Desktop backdrop | raw `bg-black/25`, `dark:bg-black/45` | black 25% | black 45% |
| Sheet panel | `bg-background` | | |
| Sheet backdrop | raw `bg-black/40` | black 40% | black 40% |

Motion:

| What | Duration and easing | Reduced motion |
| --- | --- | --- |
| Desktop backdrop | fades in over `--motion-duration-base` 250 ms, out over `--motion-duration-fast` 150 ms (`MODAL_OVERLAY_MOTION`) | opacity only |
| Desktop box | fades and grows from 95% in over 250 ms; fades and shrinks to 95% over 150 ms (`MODAL_CONTENT_MOTION`) | opacity only |
| Sheet | slides up over `--motion-duration-sheet` 160 ms on `--motion-ease-sheet` (`cubic-bezier(0.32, 0.72, 0, 1)`); the backdrop fades with it | opacity over 150 ms |
| Sheet after a drag | settles from where it was let go on `--motion-ease-sheet`, over 160 ms times the distance left (at least 60 ms) | no settle; it jumps |

## States

| State | How it looks | What drives it |
| --- | --- | --- |
| Closed | Nothing rendered (desktop); the sheet stays mounted but hidden, `inert` and `aria-hidden` after its first open | `open={false}` |
| Open | Box over a dim backdrop, or the sheet | `open`, `data-state="open"` |
| Closing | Exit animation with the last children kept | `open` turns `false` |
| Close button hover | `bg-state-hover`, `text-foreground` | `:hover` |
| Close button focus | 2 px `outline-ring/80` outline, 2 px out | `:focus-visible` (`FOCUS_RING_CLASS`) |
| Busy | Yours: disable every control that could change or repeat the request, change the button label to the present tense ("Creating"), set `aria-busy` on it. Esc, the close button and the backdrop still close. When closing would lose work, pass `hideCloseButton` and `preventDefault()` in `onEscapeKeyDown` and `onPointerDownOutside`. | your state |
| Error | Yours: say what went wrong inside the dialog next to the field, with a [Notice](notice.md) (`role="alert"`); keep it open and keep what was typed; set `aria-invalid` on the field and point to the message with `aria-describedby`. | your state |
| Long content | The whole dialog scrolls so the buttons stay reachable. Give a long list its own `max-h-* overflow-y-auto` so the title and buttons stay in view. Anything drawn outside the box is clipped; menus and popovers portal out, so they are safe. | content height |
| Disabled, selected, read-only | None | none |
| Forced colours | The desktop box gets a 1 px `CanvasText` border (`forced-colors:border forced-colors:border-border`); the sheet already has one. The focus ring becomes `Highlight`. | `forced-colors: active` |

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab, Shift+Tab | Move between the controls inside. Focus wraps and never reaches the page behind. |
| Return | In a field, submits the form. On a button, presses it. |
| Esc | Closes the dialog or the top sheet. |
| ⌘ and . (full stop) | Closes it (Meta only, without Alt, Ctrl or Shift). |

Focus:

| When | Where focus goes |
| --- | --- |
| It opens on desktop | The first control inside. A dialog with no control takes focus itself. |
| It opens as a phone sheet | The sheet panel (`tabIndex={-1}`). No field is focused, so the keyboard stays down. |
| It closes on desktop | The `DialogTrigger`. With no `DialogTrigger` (opened from a menu item or a shortcut), Radix has nothing to return to and focus is lost; use `onAfterCloseAutoFocus`. The catalog's story says focus returns to the control that had it before; that holds only with a `DialogTrigger` on desktop, and always on a phone. |
| It closes as a sheet | The element that had focus before it opened, if it is still on the page (retried on the next frame). |

- Desktop: Radix gives the box `role="dialog"`, `aria-labelledby` (title) and `aria-describedby` (description), hides the rest of the page from screen readers and locks page scroll. Radix warns in development when `DialogTitle` is missing.
- Phone: the sheet is `role="dialog"` with `aria-modal="true"` while open, labelled by the registered `DialogTitle` id and described by `DialogDescription`. The page behind is not made `aria-hidden` or `inert`; the sheet keeps focus inside with its own Tab and focus handlers. Sheets stack: Esc and Tab act on the top one, and other portaled overlays (`data-omnyo-portaled-overlay`) are left alone.
- The close button is labelled "Close" (`sr-only`).
- You supply: a `DialogTitle` in every dialog (use `className="sr-only"` when the design has no visible title, as in `markdown-mermaid-diagram.tsx`), and a `DialogDescription` or `aria-describedby={undefined}` on `DialogContent`.

## Touch and phones

- Below 768 px the dialog is a sheet from the bottom. Drag the handle down past 25% of the sheet's height, or flick at 450 px/s or faster, to close. A tap on the backdrop closes it.
- The sheet lifts above the on-screen keyboard: when the keyboard covers 80 px or more, `--omnyo-drawer-keyboard-inset` shrinks the sheet's maximum height.
- It pads for the home indicator (`--omnyo-safe-area-bottom` or `env(safe-area-inset-bottom)`) and the side safe areas.
- Touch moves on the backdrop are blocked so the page does not scroll behind.
- Closing a sheet blurs a focused text field first, so the keyboard goes down before the slide.
- Close button and footer buttons grow to 44 px and 36 px on any coarse pointer, including tablets that get the desktop dialog.
- While any dialog is open, `useBrowserDimmingModal` raises a window-wide count so the app can hide its embedded browser view, which would otherwise draw above the backdrop.

## Rules

Do:

- Give every dialog a `DialogTitle`, and a `DialogDescription` when one line helps.
- Open it with a `DialogTrigger` (`asChild` around a [Button](button.md)) so focus comes back to it; otherwise return focus yourself with `onAfterCloseAutoFocus`.
- Do focus work that must also happen on phones in `onAfterCloseAutoFocus`. The sheet ignores `modal`, `onOpenAutoFocus` and `onCloseAutoFocus` (`stripRadixContentProps`, `responsive-overlay.tsx:267`); they work on desktop only.
- Put Cancel in `DialogClose asChild` with `Button variant="outline"` and the primary action last in `DialogFooter`.
- Set width with `sm:max-w-md` (small form), `max-w-xl` or similar. The default is 512 px.
- Keep a `form` inside `DialogContent` and submit with a `type="submit"` button so Return works.

Don't:

- Don't build a modal with `role="dialog"`, `aria-modal`, a fixed backdrop or raw `@radix-ui/react-dialog`.
- Don't change the entrance speed (`duration-*` on `DialogContent`). Motion belongs to the component.
- Don't restyle the surface (`bg-background`, `border-border`, `shadow-sm`) or reach the close button with `[&>button]` selectors.
- Don't nest a dialog inside a dialog for a confirmation; use [Confirmation](confirm-delete-dialog.md).
- Don't put a dialog's only copy of important content behind `hideCloseButton` without another way out.

`className` on `DialogContent` may set width (`max-w-*`), padding and gap for a large view, and grid layout of the children. It should not change the fill, shadow, radius, border or motion.

## Tokens it uses

| Token | Utility | Used for |
| --- | --- | --- |
| `--surface-elevated` | `bg-surface-elevated` | Desktop box |
| `--material-shadow-float` (with `--material-line`, `--material-highlight`, `--material-shadow`) | `shadow-(--material-shadow-float)` | Desktop box shadow |
| `--background` | `bg-background` | Sheet panel |
| `--border` | `border` | Sheet border, forced-colours box border |
| `--muted-foreground` | `text-muted-foreground`, `bg-muted-foreground/20` | Close icon, description, handle bar |
| `--foreground` | `hover:text-foreground` | Close icon hover |
| `--state-hover`, `--state-active` | `hover:bg-state-hover`, `data-[state=open]:bg-state-active` | Close button |
| `--ring` | `outline-ring/80` | Focus ring |
| `--text-base`, `--text-sm` | `text-base`, `text-sm` | Title, description |
| `--motion-duration-fast`, `--motion-duration-base`, `--motion-duration-sheet`, `--motion-ease-sheet` | through the motion classes | Entrance, exit, sheet slide |
| none (raw) | `bg-black/25`, `dark:bg-black/45`, `bg-black/40` | Backdrops (see Open questions) |

Class tokens: `MODAL_OVERLAY_MOTION`, `MODAL_CONTENT_MOTION`, `MOTION_DURATION_MS` (`motion`), `FOCUS_RING_CLASS` (`focus-ring`). Layers: the box, backdrop and sheet are `z-50`. See [Layers](../foundations/layers.md), [Elevation](../foundations/elevation.md), [Motion](../foundations/motion.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

Family: [`dialogs`](../migration/dialogs.md). Recognise them by `role="dialog"` with `aria-modal`, a direct import of `@radix-ui/react-dialog` outside shared-ui, or a `DialogContent` whose motion or surface is overridden. Regexes over `.tsx` in `apps/app/src`, `plugins` and `standalone-plugins` (17 December 2026):

| Rule | Regex | Matches |
| --- | --- | --- |
| Hand-made modal | `aria-modal=` | 9 (2 to move; 7 to leave, one of them a selector string in `apps/app/src/components/commands/AppCommandProvider.tsx:111`) |
| Raw Radix dialog | `from "@radix-ui/react-dialog"` | 3 (2 to move, 1 to leave) |
| Entrance speed override | `<DialogContent[^>]*duration-\(` | 7. DESIGN.md (Motion, Durations) gives dialog entrances `base`, also when a shortcut opens them, so Team Chat's `duration-(--motion-duration-fast)` goes |

| Site | What it is | Becomes |
| --- | --- | --- |
| `standalone-plugins/skill-discovery/pack-import-popover.tsx:321` | `role="dialog"` with `aria-modal` and the plugin's `sd-modal-backdrop` and `sd-modal-dialog` CSS (`app.css:1495`, `:1506`) | `Dialog` with `DialogContent` |
| `plugins/tasks/views/detail/attachments.tsx:136` | Hand-made attachment preview modal | `Dialog`, or the image lightbox |
| `standalone-plugins/sentry/src/ui/project-setup.tsx:391` | Raw Radix `Dialog.Root open modal={false}` with `.sentry-dialog` CSS (`style.css:613`) | `Dialog` |
| `standalone-plugins/sentry/src/ui/view.tsx:441` | Same | `Dialog` |
| `plugins/team-chat/app/ChatSidebar.tsx:1331`, `:1473` | `DialogContent className="duration-(--motion-duration-fast)"` | drop the override |
| `plugins/team-chat/app/SearchModal.tsx:251` | Same, with `max-w-xl` | keep `max-w-xl` only |
| `plugins/team-chat/app.tsx:1002`, `:1653` | Same | drop the override |
| `plugins/team-chat/app/ChannelTimeline.tsx:1456`, `plugins/team-chat/app/ThreadPane.tsx:430` | Same, with `max-w-4xl p-4` | keep width and padding only |
| `standalone-plugins/state-machines/src/ui/primitives.tsx:241` | Local `Dialog` wrapper that shrinks the title to `text-sm` and uses `sm:max-w-[480px]`/`[720px]`; its `Sheet` passes `motionDurationMs={220}` | use `Dialog` parts directly; `sm:max-w-md`/`max-w-3xl`; default sheet duration |
| `apps/app/src/components/dialogs/ThreadGitActionDialog.tsx:45` | Restyles the surface: `border-border bg-background p-0 shadow-sm` | keep `p-0 gap-0` only |
| `apps/app/src/components/ui/markdown-mermaid-diagram.tsx:946` | Restyles the surface and moves the close button with `[&>button]:…` | needs a close-button placement prop first |

Leave alone: `apps/app/src/components/layout/BlockingOverlay.tsx:134` and `apps/app/src/components/commands/AppCommandShortcutOverlay.tsx:982` (app-wide overlays with their own layer), `apps/app/src/components/ui/image-lightbox.tsx:286` (lightbox on Radix, with `usePersistentOverlayFocus`), `apps/app/src/components/secondary-panel/CompactSecondaryPanelShelf.tsx:173` (persistent sheet), `apps/app/src/components/ui/sidebar.tsx:2407` (mobile sidebar) and `standalone-plugins/canvas/components/fullscreen.tsx:48` (full-screen canvas).

## Example

```tsx
import { useState, type FormEvent } from "react";
import { Button } from "@omnyo/shared-ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@omnyo/shared-ui/dialog";
import { Input } from "@omnyo/shared-ui/input";

export function NewBranchDialog({ onCreate }: { onCreate: (name: string) => Promise<void> }) {
  const [isOpen, setIsOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsSaving(true);
    await onCreate(new FormData(event.currentTarget).get("name") as string);
    setIsSaving(false);
    setIsOpen(false);
  }

  return (
    <Dialog open={isOpen} onOpenChange={setIsOpen}>
      <DialogTrigger asChild>
        <Button variant="outline">New branch</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>New branch</DialogTitle>
          <DialogDescription>Branch from main in omnyo.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={create}>
          <Input name="name" aria-label="Branch name" disabled={isSaving} />
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={isSaving}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" disabled={isSaving} aria-busy={isSaving}>
              {isSaving ? "Creating" : "Create branch"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
```

## Open questions

- `defaultOpen` on `Dialog` is accepted by its type but ignored: `useResponsiveRoot` is called without it (`dialog.tsx:51`), and Radix receives a defined `open`. **Until decided:** pass `open` and `onOpenChange` from your own state; never `defaultOpen`.
- The backdrops use raw colours (`bg-black/25 dark:bg-black/45` at `dialog.tsx:177`, `bg-black/40` for the sheet at `responsive-overlay.tsx:1201`) although `theme.css` defines `--material-drawer-scrim` (light ink 28 %, dark black 60 %). **Until decided:** leave the owners' values, and never draw a backdrop of your own; `DialogContent` brings it.
- The dialog, its backdrop and the sheet are `z-50`, while app overlays use 60 to 100 ([Layers](../foundations/layers.md)), so a dialog opened from one of those can sit under it. **Until decided:** close the app overlay (`BlockingOverlay`, the shortcut overlay) before you open a dialog from it; don't raise the dialog's layer through `className`.
- On phones `max-w-none` is added after `className` (`dialog.tsx:304`), which drops an unprefixed `max-w-*` but not a `sm:max-w-*`, so between 640 and 767 px the catalog's `sm:max-w-md` makes the sheet body narrower than the sheet. **Until decided:** write widths as the catalog does (`sm:max-w-md`) and add no workaround.
- `forceMount` does nothing useful: `DialogContent` does not pass it to its `Dialog.Portal`, and on phones it lands on the body `div` as an unknown attribute. **Until decided:** don't pass it; remove it when you move a raw Radix dialog onto `Dialog`.
- `useReturnFocus` (`hooks/use-return-focus.ts`, used by `ConfirmDeleteDialog` and `RenameDialog`) is in the plugin registry (`r/use-return-focus.json`) but has no `@omnyo/shared-ui` package export, so app code cannot import it. **Until decided:** in the app, save the opener when the dialog opens and focus it in `onAfterCloseAutoFocus`; don't deep-import shared-ui source.
