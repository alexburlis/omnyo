# Context menu

Offer the same actions on right-click or long press.

| | |
| --- | --- |
| Family | Menus and popovers |
| Modules | `context-menu`, `responsive-context-menu`, `compact-long-press-menu`, `native-context-menu` |
| App import | `import { ResponsiveContextMenu } from "@omnyo/shared-ui/responsive-context-menu";` with `import { ActionMenuItem, ActionMenuSeparator } from "@omnyo/shared-ui/action-menu-items";`. Lower level: `import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@omnyo/shared-ui/context-menu";` and `import { CompactLongPressMenu } from "@omnyo/shared-ui/compact-long-press-menu";` |
| Plugin import | `import { ResponsiveContextMenu } from "@/components/ui/responsive-context-menu";` (and `@/components/ui/context-menu`, `@/components/ui/compact-long-press-menu`). Standalone plugins install [`responsive-context-menu.json`](../../../packages/plugin-registry/r/responsive-context-menu.json) (pulls in `action-menu-items`, `compact-long-press-menu`, `context-menu` and `use-compact-viewport`), [`context-menu.json`](../../../packages/plugin-registry/r/context-menu.json) (pulls in `@radix-ui/react-context-menu`, `@radix-ui/react-slot`, `coarse-pointer-sizing`, `context-menu-events`, `icon`, `menu-item-hover`, `menu-styles`, `motion`, `native-context-menu`, `portal-scope` and `utils`) and [`compact-long-press-menu.json`](../../../packages/plugin-registry/r/compact-long-press-menu.json) (pulls in `@radix-ui/react-slot`, `context-menu-events`, `dropdown-menu`, `long-press-guards`, `native-presentation-context` and `use-compact-viewport`). [`native-context-menu.json`](../../../packages/plugin-registry/r/native-context-menu.json) is provided by the host at run time (a re-export with a `.runtime.d.ts`), so a standalone plugin's menus share the app's native bridge |
| Source | [`context-menu.tsx`](../../../packages/shared-ui/src/components/ui/context-menu.tsx), [`responsive-context-menu.tsx`](../../../packages/shared-ui/src/components/ui/responsive-context-menu.tsx), [`compact-long-press-menu.tsx`](../../../packages/shared-ui/src/components/ui/compact-long-press-menu.tsx), [`native-context-menu.tsx`](../../../packages/shared-ui/src/components/ui/native-context-menu.tsx); guards in [`long-press-guards.ts`](../../../packages/shared-ui/src/components/ui/long-press-guards.ts); classes in [`menu-styles.ts`](../../../packages/shared-ui/src/components/ui/menu-styles.ts) |
| Catalog | Components → Context menu (`components--context-menu--overview`), example [`context-menu.tsx`](../../../apps/app/.ladle/catalog/examples/context-menu.tsx), page [`context-menu.stories.tsx`](../../../apps/app/src/components/ui/context-menu.stories.tsx) |
| Tests | [`ResponsiveContextMenu.test.tsx`](../../../apps/app/src/components/ui/ResponsiveContextMenu.test.tsx) (desktop menu, destructive styling, close on drag, phone sheet, `shouldOpen`, `isContainerContextMenuTarget`), [`compact-long-press-menu.test.tsx`](../../../apps/app/src/components/ui/compact-long-press-menu.test.tsx) (17 cases: press, move, scroll and shift cancels, swallowed click, nested menus, right-click on a narrow window, `shouldStartPress`, a controlled sheet on a wide window, dragging, the 500 ms haptic), [`native-context-menu.test.tsx`](../../../apps/app/src/components/ui/native-context-menu.test.tsx) (collection, submenus, radio and checkbox, links, unsupported content, opt-out), [`native-context-menu-coverage.test.ts`](../../../apps/app/src/components/ui/native-context-menu-coverage.test.ts) (every root accounted for; no direct Radix imports), [`ThreadTerminalView.context-menu.test.tsx`](../../../apps/app/src/components/thread/terminal/ThreadTerminalView.context-menu.test.tsx), [`SecondaryPanelTabStrip.context-menu.test.tsx`](../../../apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.context-menu.test.tsx). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

Three layers. `ContextMenu` is a Radix context menu (`@radix-ui/react-context-menu` 2.3) with the [Dropdown menu](dropdown-menu.md) look; in the macOS desktop app it shows a native NSMenu built from the same items. `CompactLongPressMenu` opens a [Dropdown menu](dropdown-menu.md) sheet when a row is held on a phone. `ResponsiveContextMenu` picks one of the two from the window width and draws its items through `ActionMenu*`, so one list serves right-click, long press and a visible button.

[GlobalContextMenuHost](../../../apps/app/src/components/ui/GlobalContextMenuHost.tsx) handles links and unclaimed app surfaces after local menus. The nearest eligible trigger owns a click. Text fields retain editing and spellcheck. Keyboard requests follow the same route as pointer events.

[context-menu-events.ts](../../../packages/shared-ui/src/components/ui/context-menu-events.ts) defines `isEditingContextMenuTarget`, `ownsContextMenuEvent` and `openKeyboardContextMenu`. These helpers keep nested and portaled triggers from opening multiple menus.

## Use it for

- Rows, tiles and tabs whose actions should also open on right-click: thread rows, sidebar entries, file rows, tabs.
- The same list that a visible "More" button opens. Every action in a context menu must also be reachable from something on screen (catalog: "Every action needs a visible control").

## Use something else when

| Situation | Use |
| --- | --- |
| The only way to the actions is a button | [Dropdown menu](dropdown-menu.md) |
| Actions on a resource row | `ResourceOverflowMenu` and `ResourceContextMenu` from [Resource list](resource-list.md) (`contextMenuItems`), which use these parts |
| The menu needs fields, switches or other controls | [Popover](popover.md). A context menu with real controls must opt out of the native menu (`nativeMenu={false}`) |
| A right-click menu with a live microphone preview | Use the HTML menu with `nativeMenu={false}` as in [VoiceInputButton](../../../apps/app/src/components/promptbox/VoiceInputButton.tsx). The warning button opens a popover on primary click. |

## Exports

`context-menu`:

| Export | Kind | Purpose |
| --- | --- | --- |
| `ContextMenu` | component | Root. With a native bridge and `nativeMenu` on, `NativeContextMenuRoot`; otherwise Radix `ContextMenu.Root`. |
| `ContextMenuTrigger` | component (`forwardRef`) | The area that opens the menu on right-click (and Radix's touch hold). |
| `ContextMenuContent` | component (`forwardRef<HTMLDivElement>`) | The menu surface, portaled at `z-[70]`. In the native path, collects the items. |
| `ContextMenuItem` | component | Action row. |
| `ContextMenuCheckboxItem` | component | On/off row with a check. |
| `ContextMenuRadioGroup` | component | Holds the value of radio rows. |
| `ContextMenuRadioItem` | component | One of several rows. |
| `ContextMenuLabel` | component | Group caption. |
| `ContextMenuSeparator` | component | Hairline. |
| `ContextMenuShortcut` | component (`span`) | Shortcut text (re-exported from `native-context-menu`). Not shown in the native menu. |
| `ContextMenuGroup` | component | Radix `Group`; children only in the native path. |
| `ContextMenuPortal` | component | Radix `Portal`; children only in the native path. Content portals itself. |
| `ContextMenuSub`, `ContextMenuSubTrigger`, `ContextMenuSubContent` | components | Submenu root, row and surface. |
| `NativeMenuBridgeContext` | React context (`NativeMenuBridge \| null`) | Re-exported. The app's `NativeDesktopContextMenuProvider` sets it. |
| `isContainerContextMenuTarget` | function `(target: EventTarget \| null, extraIgnoredSelector?: string) => boolean` | `false` when the target is inside `a[href]`, `input`, `textarea`, `select`, an editable element or `[data-no-context-menu]` (or your selector). Use it as `shouldOpen` on a container, so links and fields keep their own commands. |

`responsive-context-menu`:

| Export | Kind | Purpose |
| --- | --- | --- |
| `ResponsiveContextMenu` | component | Right-click menu on a wide window, long-press sheet below 768 px. Renders the items lazily after the first open. |
| `ResponsiveContextMenuProps` | interface | Its props. |

`compact-long-press-menu`:

| Export | Kind | Purpose |
| --- | --- | --- |
| `CompactLongPressMenu` | component | Opens a `DropdownMenu` when its child is held for 500 ms with a finger or pen, or right-clicked. |

`native-context-menu` (used through `context-menu`; you rarely import it):

| Export | Kind | Purpose |
| --- | --- | --- |
| `ContextMenuShortcut` | component | As above. |
| `NativeMenuItem`, `NativeMenuRequest`, `NativeMenuBridge` | types | The descriptor tree, the `show` request (`items`, `x`, `y`) and the bridge (`show`, `navigate`, `reportError`). |
| `NativeMenuBridgeContext`, `NativeMenuRootContext` | React contexts | The bridge; the open native root. |
| `NativeContextMenuRoot`, `NativeContextMenuTrigger`, `NativeContextMenuContent`, `NativeContextMenuItem`, `NativeContextMenuLabel`, `NativeContextMenuSeparator`, `NativeContextMenuSub`, `NativeContextMenuRadioGroup` | components | The native path. Items render nothing and register descriptors. |

## Props

### `ResponsiveContextMenu`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `label` | `string` | required | The menu's name: `aria-label` on the desktop menu and the native menu, and the sheet's title and `aria-label` on a phone. |
| `renderItems` | `({ surface, isDrawer }) => ReactNode` | required | Draws the items. `surface` is `"context"` on a wide window and `"dropdown"` on a phone; `isDrawer` is `true` on a phone. Pass `surface` to `ActionMenu*`. Called only after the first open. |
| `children` | `ReactNode` | required | One element becomes the trigger. It receives `data-state="open"` while the menu is open or `data-long-press-lifted` for the phone sheet. |
| `disabled` | `boolean` | `false` | Lets another handler claim the click. |
| `dragging` | `boolean` | `false` | Closes an open menu and blocks opening, while the row is dragged. |
| `modal` | `boolean` | `false` | Passed to `ContextMenu`. Wide window only. |
| `nativeMenu` | `boolean` | on | `false` keeps the HTML menu in the Mac app. Wide window only. |
| `contentClassName` | `string` | | On `ContextMenuContent`. Wide window only. |
| `onOpenChange` | `(open: boolean) => void` | | Both layouts. |
| `onCloseAutoFocus` | `(event: Event) => void` | | On `ContextMenuContent`. Wide window only. |
| `onContentClick` | `MouseEventHandler<HTMLDivElement>` | | `onClick` on the content. Wide window only. |
| `shouldOpen` | `(event: MouseEvent) => boolean` | | Applies at both widths. Return `false` to let a different handler claim the event. |

Under server rendering (no `document`) it returns `children` alone.

### `ContextMenu` and `ContextMenuTrigger`

| Part | Prop | Type | Default | Effect |
| --- | --- | --- | --- | --- |
| `ContextMenu` | `nativeMenu` | `boolean` | `true` | Use the native menu when a bridge exists. |
| `ContextMenu` | `open`, `onOpenChange` | | | Radix root state. In the native path `open={false}` closes it and `onOpenChange` reports open and close, but `open={true}` cannot open it: the native menu needs a right-click point. |
| `ContextMenu` | `modal` | `boolean` | `true` (Radix) | Blocks outside pointer events while open. Ignored by the native menu. |
| `ContextMenu` | `dir` | `"ltr" \| "rtl"` | inherited | Ignored by the native menu. |
| `ContextMenuTrigger` | `asChild` | `boolean` | `false` | Use your child as the trigger instead of a `span`. |
| `ContextMenuTrigger` | `disabled` | `boolean` | `false` | No menu. |
| `ContextMenuTrigger` | `shouldOpen` | `(event: React.MouseEvent) => boolean` | | Filters the real trigger before opening. Conditional HTML triggers skip the default Radix hold timer. |
| `ContextMenuTrigger` | `onContextMenu` | handler | | Runs first; `preventDefault()` in it stops the menu. |

Other `span` attributes pass through.

### `ContextMenuContent`, items and submenus

Content takes Radix `ContextMenu.Content` props (`alignOffset`, `avoidCollisions`, `collisionBoundary`, `collisionPadding`, `sticky`, `hideWhenDetached`, `loop`, `onCloseAutoFocus`, `onEscapeKeyDown`, `onPointerDownOutside`, `onFocusOutside`, `onInteractOutside`, `forceMount`; no `side`, `sideOffset` or `align`, because it opens at the pointer) and `div` attributes, plus:

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `size` | `"auto" \| "compact" \| "default" \| "wide" \| "picker"` | `"auto"` | Minimum widths are 112, 160, 176 and 208 px. The picker uses 240 px. |
| `scrollable` | `boolean` | `false` | The menu scrolls within the available height. Set this to cap it at 24rem too. |
| `collisionPadding` | `number` | `8` | Space from the window edge. |
| `aria-label` | `string` | | Names the menu; the native menu uses it in error messages ("Context menu" when absent). |
| `onPointerUpCapture` | handler | | Runs, then any pointer-up that is not the primary button is cancelled, so releasing the right button does not choose the row under it. |
| `onCloseAutoFocus` | `(event: Event) => void` | | Radix's on the HTML path. The native path calls it with a synthetic cancelable event after the native menu closes. |

In the native path `ContextMenuContent` uses only `aria-label`, `onCloseAutoFocus` and `children`.

| Part | Extra props | Effect |
| --- | --- | --- |
| `ContextMenuItem` | `variant?: "default" \| "destructive"`, `inset?: boolean` | As on the [Dropdown menu](dropdown-menu.md) item; also sets `data-variant="destructive"`. Radix `onSelect`, `disabled`, `textValue`, `asChild` apply. |
| `ContextMenuCheckboxItem` | Radix `checked`, `onCheckedChange` | Shows `Check` for `true` and also for `"indeterminate"`. |
| `ContextMenuRadioGroup`, `ContextMenuRadioItem` | Radix `value`, `onValueChange`; item `value` | Check in the slot. |
| `ContextMenuLabel` | `inset?: boolean` | 28 px left padding. |
| `ContextMenuSubTrigger` | `inset?: boolean` | With a `ChevronRight`. |
| `ContextMenuSubContent` | `size`, `scrollable`, `collisionPadding` (`8`) | As on content. |

In the native path only `textValue` (or the text of `children`), `disabled`, `onSelect`, `asChild` with a child's `href` or `to`, `checked`, `onCheckedChange`, radio `value` and `onValueChange` matter. `variant`, `inset`, `size`, `className` and icons are ignored. The native menu always closes on a choice; `event.preventDefault()` in `onSelect` only stops a link item from navigating.

### `CompactLongPressMenu`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `children` | `ReactNode` | required | One element, merged through Radix `Slot`; it gets the lift class and the press handlers. |
| `items` | `ReactNode` | required | `DropdownMenu*` or `ActionMenu* surface="dropdown"` items. |
| `label` | `string` | required | The sheet's `mobileTitle` and `aria-label`. |
| `open`, `onOpenChange` | `boolean`, `(open: boolean) => void` | uncontrolled | Open state. |
| `disabled` | `boolean` | `false` | Skips the press and allows other handlers. |
| `dragging` | `boolean` | `false` | Cancels a press, closes the menu, blocks opening. |
| `presentation` | `"responsive" \| "sheet"` | `"responsive"` | `"sheet"` forces the phone sheet at any width (`CompactViewportOverrideProvider`). |
| `shouldOpen` | `(event: React.MouseEvent) => boolean` | | Applies to both the start of a press and a context menu request. |
| `shouldStartPress` | `(target: Element) => boolean` | | Return `false` for targets that keep their own press, such as a nested control. |

## Variants and sizes

The HTML menu uses the [Dropdown menu](dropdown-menu.md) classes from `menu-styles.ts`: 12 px radius, 5 px padding, [floating glass](../foundations/elevation.md#floating-glass), `--material-shadow-raised`; 24 px rows with 13 px type, 36 px on a touch screen; the accent highlight and `destructive` variant. The differences:

| Property | Context menu | Dropdown menu |
| --- | --- | --- |
| Layer | `z-[70]`, above dialogs and popovers (`z-50`) | `z-50` |
| Position | At the pointer | From the trigger, 4 px away |
| Entrance | Fade over `--motion-duration-fast` (`FLOATING_FADE_MOTION`) | Fade, scale and slide (`FLOATING_MENU_MOTION`) |
| Indeterminate check | `Check` | `Minus` |

The long-press sheet is the [Dropdown menu](dropdown-menu.md) phone sheet: 44 px rows, 16 px top corners. While it is open the held row lifts: `scale-[1.02]` and `shadow-(--material-shadow-float)` over `--motion-duration-fast` on `ease-smooth`; no scale with reduced motion.

## States

| State | How it looks | Driven by |
| --- | --- | --- |
| Trigger open | Style the trigger with `data-state="open"`. | Menu open |
| Opening, closing | Fades in over 110 ms and out over 80 ms, including submenus (`FLOATING_FADE_MOTION`) | Radix `data-state` |
| Highlighted, checked, disabled | As on [Dropdown menu](dropdown-menu.md) | Radix data attributes |
| Pressing (phone) | Nothing for 500 ms | Finger or pen down |
| Lifted (phone) | Row scaled to 1.02 with the float shadow | `data-long-press-lifted` while the sheet is open |
| Native (Mac) | A system NSMenu at the pointer; no HTML | Bridge present and `nativeMenu` on |

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| ArrowUp, ArrowDown | Moves between the items. |
| Home, End | First, last item. |
| A letter | Jumps to the next item that starts with it. |
| Return or Space | Runs the focused item. |
| ArrowRight, ArrowLeft | Opens, closes a submenu. |
| Esc | Closes the menu. |

- Shift+F10 or the Menu key opens the closest eligible menu from the focused element. Keep a visible button available for discovery and keyboard access.
- The HTML menu's arrow keys, typeahead, PageUp and PageDown work as in the [Dropdown menu](dropdown-menu.md); Tab does nothing inside it.
- The HTML menu is `role="menu"` with `menuitem`, `menuitemcheckbox` and `menuitemradio` rows. Pass `label` (or `aria-label` on `ContextMenuContent`).
- Give every item text, or `textValue` when it has only an icon. The native menu builds labels from `textValue` or text children and skips `Icon`, `ContextMenuShortcut`, `svg` and `aria-hidden` children.
- On a phone, `apps/app/src/components/thread/timeline/message-actions.tsx` adds a visually hidden "Message actions" button with `aria-haspopup="menu"` so screen readers can reach the held menu; do the same where a row has no visible button.

## Touch and phones

| Where | How a person opens it |
| --- | --- |
| Mouse | Right-click. The menu opens at the pointer. |
| Phone (`ResponsiveContextMenu` or `CompactLongPressMenu`, under 768 px) | Hold a finger or pen for 500 ms (`TOUCH_LONG_PRESS_MS`); a mouse never starts a press. No press starts while the list is scrolling (an ancestor moved at 0.05 px/ms or faster within the last 100 ms). The press is cancelled when the finger moves more than 10 px on either axis, or when, at 500 ms, the row has shifted more than 10 px or is no longer under the finger. Then an `impact-medium` haptic, the row lifts and the sheet opens. A right-click (or the browser's own long-press `contextmenu`) opens it too. |
| Touch screen in a wide window (Radix `ContextMenu`) | Hold for 700 ms; the HTML menu opens at the finger. |

- After a long press the following click is swallowed, so the row does not also open. The release over the sheet does not choose an item.
- When menus nest (a thread row inside a project section), only the innermost one claims the press.
- The long-press target gets `-webkit-touch-callout: none` so iOS does not show its own callout.
- A plain `ContextMenu` has no phone sheet. Use `ResponsiveContextMenu` for rows that appear on phones.
- The mobile app (`apps/mobile`) cannot use it.

## Mac app

`NativeDesktopContextMenuProvider` (`apps/app/src/components/ui/NativeDesktopContextMenuProvider.tsx`, mounted in `apps/app/src/App.tsx:846`) sets the bridge only when the desktop app runs on macOS (`data-desktop-platform="macos"`). Then:

| Part of the menu | In the native menu |
| --- | --- |
| Labels and separators | Kept |
| Checkbox and radio items | Kept; `"indeterminate"` shows as unchecked |
| Disabled items and submenus | Kept, up to three levels |
| Icons and shortcut text | Not shown |
| Links (`asChild` around an element with `href` or `to`) | Same-origin links route in the app; `http`, `https` and `mailto` open outside |
| Any other element inside the content (a field, a custom row) | Error "… contains content that requires an HTML context menu"; no menu opens |
| No items | Error "… has no native menu items"; no menu opens |

Use a short action name. Put changing status and long descriptions in the detail field.
Thread actions keep the detail on the web row and omit long details from native titles.
Web menus and submenus default to a maximum of 22rem or the available width, whichever is smaller. Long unbroken text wraps. The project picker uses `size="picker"` for a 15rem width.

The native collector normalizes labels and limits them to 110 UTF-16 units at a grapheme boundary.
`compactDesktopMenuLabel` in the desktop contract shortens visible titles to 40 display columns.
Electron receives the original collected text for accessibility and hover when shortened.
The operating system controls native menu animation. The bridge requires nonempty labels up to 120 characters, unique IDs up to 64 characters and at most 200 items in total. Invalid requests throw in development and log an error in production. The navigation rail and microphone use HTML menus for interactive content.

`native-context-menu-coverage.test.ts` only counts roots per file; it never reads what is inside them. HTML-only content is caught at run time on the Mac, where the bridge throws in development and logs in production. So open every new or changed menu once in the Mac app in development.

## Rules

- Do use `ResponsiveContextMenu` with `ActionMenu*` items for rows, and give the row a visible button that opens the same list (`surface="dropdown"`).
- Do give every item visible text or `textValue`.
- Do pass `shouldOpen={(event) => isContainerContextMenuTarget(event.target)}` on a container that holds links or fields.
- Do pass `dragging` on sortable rows.
- Do opt out with `nativeMenu={false}` only when the menu needs real controls. In `apps/app/src`, `plugins` and `standalone-plugins`, `native-context-menu-coverage.test.ts` counts, per file, every `ContextMenu` and `ResponsiveContextMenu` root without `nativeMenu={false}` (`provedRoots`); update it when you add or remove one, after checking that its content is native-safe.
- Don't import `@radix-ui/react-context-menu` directly; the coverage test fails outside `shared-ui` and the plugin shim.
- Don't write the same items twice for a `DropdownMenuContent` and a `ContextMenuContent`; use `ActionMenu*`.
- `contentClassName` and `className` may set a width cap. They must not change padding, radius, fill, shadow, row height or highlight colours.

## Tokens it uses

As [Dropdown menu](dropdown-menu.md), plus `--material-shadow-float` and `--motion-ease-smooth` for the long-press lift and the `z-[70]` layer. See [Elevation](../foundations/elevation.md), [Layers](../foundations/layers.md), [Motion](../foundations/motion.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

Counts are from 17 December 2026 and leave out tests and stories. Family [`menus-and-popovers`](../migration/menus-and-popovers.md). 60 files outside `shared-ui` import a `ContextMenu` root, 5 files use `ResponsiveContextMenu` (`packages/shared-ui/src/components/ui/resource/row.tsx`, `plugins/tasks/views/work/list.tsx`, `slip.tsx`, `apps/app/src/components/layout/AccountContextMenu.tsx`, `apps/app/src/components/thread/ThreadActionsMenu.tsx`) and 14 use `action-menu-items` (12 outside `shared-ui`). No file imports Radix context menu directly except `context-menu.tsx` itself and the plugin shim `apps/app/src/lib/plugin-frontend.ts`.

**The same items written twice.** A `DropdownMenuContent` and a `ContextMenuContent` with the same `DropdownMenuItem` and `ContextMenuItem` rows. Regex (per file, both must match): `<DropdownMenuItem\b` and `<ContextMenuItem\b`. 6 files match outside `shared-ui`. These repeat rows; move them to `ActionMenuItem` with `surface`:

| Site | Rows written twice |
| --- | --- |
| `apps/app/src/views/thread-detail/PaneHeaderContextMenu.tsx:173` and `:217` | Four pane actions |
| `apps/app/src/components/secondary-panel/info/info-list.tsx:340` and `:457` | The same `actions` list |
| `plugins/tasks/views/list/property-menus.tsx:186`, `:248` and the row's context submenus from `:306` | Status and priority choices |
| `apps/app/src/components/plugin/PluginSidebarFooterItems.tsx:343` and `:439` | "Customize footer" |

The other two, `apps/app/src/components/promptbox/dock/NewChatDock.tsx` and `standalone-plugins/state-machines/src/ui/graph/Canvas.tsx`, hold different lists in their two menus; leave them.

**A plain `ContextMenu` on a row that shows on phones.** It opens only after a 700 ms hold as a floating menu, with no sheet, no lift and no swallowed click. Regex: `<ContextMenu\b(?:\s+modal=\{false\})?>` finds 66 roots in 51 files, most of them desktop chrome; the `docs` roots carry a `key` and need `<ContextMenu\b[^>]*>`. Candidates to check:

| Site | Row |
| --- | --- |
| `standalone-plugins/chat-topics/components/chat-group-row.tsx:74` | Chat group row |
| `standalone-plugins/chat-topics/components/project-items.tsx:450` | Project item |
| `standalone-plugins/canvas/components/project-board-row.tsx:29` | Board row |
| `plugins/git/FileRow.tsx:22` | Changed file |
| `plugins/monaco-editor/components/FileTreePanel.tsx:289`, `:365` | File tree |
| `plugins/docs/app.tsx:2266`, `:2312` | Doc entries |

The microphone, toolbar and Task Manager share the same context menu components. Keep desktop-only chrome on the desktop menu.

## Example

```tsx
import {
  ActionMenuItem,
  ActionMenuSeparator,
  type ActionMenuSurface,
} from "@omnyo/shared-ui/action-menu-items";
import { Button } from "@omnyo/shared-ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { ResponsiveContextMenu } from "@omnyo/shared-ui/responsive-context-menu";

function ThreadActions(props: { surface: ActionMenuSurface; onRename: () => void; onDelete: () => void }) {
  return (
    <>
      <ActionMenuItem surface={props.surface} icon="Edit" onSelect={props.onRename}>
        Rename
      </ActionMenuItem>
      <ActionMenuSeparator surface={props.surface} />
      <ActionMenuItem surface={props.surface} icon="Trash2" variant="destructive" onSelect={props.onDelete}>
        Delete thread
      </ActionMenuItem>
    </>
  );
}

export function ThreadRow(props: { title: string; onRename: () => void; onDelete: () => void }) {
  return (
    <ResponsiveContextMenu
      label="Thread actions"
      renderItems={({ surface }) => <ThreadActions surface={surface} {...props} />}
    >
      <div className="flex items-center gap-2 rounded-lg p-2">
        <span className="min-w-0 flex-1 truncate text-sm">{props.title}</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Thread actions">
              <Icon name="MoreHorizontal" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" mobileTitle="Thread actions">
            <ThreadActions surface="dropdown" {...props} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </ResponsiveContextMenu>
  );
}
```

## Open questions

- On compact layouts `ResponsiveContextMenu` passes `shouldOpen` to `CompactLongPressMenu`. The sheet controls its own layout and focus.
- `CompactLongPressMenu` with `presentation="responsive"` on a wide window opens a `DropdownMenu` that has no trigger to anchor to (`compact-long-press-menu.tsx:313-345`). **Until decided:** render it only on a compact viewport, as `ComposerSendMenu.tsx:113` does, or pass `presentation="sheet"` (`message-actions.tsx:382`); on a wide window use `ResponsiveContextMenu` or `ContextMenu`.
- The HTML `ContextMenuCheckboxItem` shows `Check` for `"indeterminate"` (`context-menu.tsx:487-489`), the dropdown shows `Minus` (`dropdown-menu.tsx:320`) and the native menu shows it unchecked. **Until decided:** don't pass `"indeterminate"` to a context-menu checkbox item; show a mixed state only in a [Dropdown menu](dropdown-menu.md).
- Provide text or `textValue` for icon-only native items. The collector shortens long labels automatically.
