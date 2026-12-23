# Context menu

Offer the same actions on right-click or long press.

| | |
| --- | --- |
| Family | Menus and popovers |
| Modules | `context-menu`, `responsive-context-menu`, `compact-long-press-menu`, `native-context-menu` |
| App import | `import { ResponsiveContextMenu } from "@omnyo/shared-ui/responsive-context-menu";` with `import { ActionMenuItem, ActionMenuSeparator } from "@omnyo/shared-ui/action-menu-items";`. Lower level: `import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@omnyo/shared-ui/context-menu";` and `import { CompactLongPressMenu } from "@omnyo/shared-ui/compact-long-press-menu";` |
| Plugin import | `import { ResponsiveContextMenu } from "@/components/ui/responsive-context-menu";` (and `@/components/ui/context-menu`, `@/components/ui/compact-long-press-menu`). Standalone plugins install [`responsive-context-menu.json`](../../../packages/plugin-registry/r/responsive-context-menu.json) (pulls in `action-menu-items`, `compact-long-press-menu`, `context-menu` and `use-compact-viewport`), [`context-menu.json`](../../../packages/plugin-registry/r/context-menu.json) (pulls in `@radix-ui/react-context-menu`, `@radix-ui/react-slot`, `coarse-pointer-sizing`, `icon`, `menu-item-hover`, `menu-styles`, `motion`, `native-context-menu`, `portal-scope` and `utils`) and [`compact-long-press-menu.json`](../../../packages/plugin-registry/r/compact-long-press-menu.json) (pulls in `@radix-ui/react-slot`, `dropdown-menu`, `long-press-guards`, `native-presentation-context` and `use-compact-viewport`). [`native-context-menu.json`](../../../packages/plugin-registry/r/native-context-menu.json) is provided by the host at run time (a re-export with a `.runtime.d.ts`), so a standalone plugin's menus share the app's native bridge |
| Source | [`context-menu.tsx`](../../../packages/shared-ui/src/components/ui/context-menu.tsx), [`responsive-context-menu.tsx`](../../../packages/shared-ui/src/components/ui/responsive-context-menu.tsx), [`compact-long-press-menu.tsx`](../../../packages/shared-ui/src/components/ui/compact-long-press-menu.tsx), [`native-context-menu.tsx`](../../../packages/shared-ui/src/components/ui/native-context-menu.tsx); guards in [`long-press-guards.ts`](../../../packages/shared-ui/src/components/ui/long-press-guards.ts); classes in [`menu-styles.ts`](../../../packages/shared-ui/src/components/ui/menu-styles.ts) |
| Catalog | Components → Context menu (`components--context-menu--overview`), example [`context-menu.tsx`](../../../apps/app/.ladle/catalog/examples/context-menu.tsx), page [`context-menu.stories.tsx`](../../../apps/app/src/components/ui/context-menu.stories.tsx) |
| Tests | [`ResponsiveContextMenu.test.tsx`](../../../apps/app/src/components/ui/ResponsiveContextMenu.test.tsx) (desktop menu, destructive styling, close on drag, phone sheet, `shouldOpen`, `isContainerContextMenuTarget`), [`compact-long-press-menu.test.tsx`](../../../apps/app/src/components/ui/compact-long-press-menu.test.tsx) (17 cases: press, move, scroll and shift cancels, swallowed click, nested menus, right-click on a narrow window, `shouldStartPress`, a controlled sheet on a wide window, dragging, the 500 ms haptic), [`native-context-menu.test.tsx`](../../../apps/app/src/components/ui/native-context-menu.test.tsx) (collection, submenus, radio and checkbox, links, unsupported content, opt-out), [`native-context-menu-coverage.test.ts`](../../../apps/app/src/components/ui/native-context-menu-coverage.test.ts) (every root accounted for; no direct Radix imports), [`ThreadTerminalView.context-menu.test.tsx`](../../../apps/app/src/components/thread/terminal/ThreadTerminalView.context-menu.test.tsx), [`SecondaryPanelTabStrip.context-menu.test.tsx`](../../../apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.context-menu.test.tsx). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

Three layers. `ContextMenu` is a Radix context menu (`@radix-ui/react-context-menu` 2.3) with the [Dropdown menu](dropdown-menu.md) look; in the macOS desktop app it shows a native NSMenu built from the same items. `CompactLongPressMenu` opens a [Dropdown menu](dropdown-menu.md) sheet when a row is held on a phone. `ResponsiveContextMenu` picks one of the two from the window width and draws its items through `ActionMenu*`, so one list serves right-click, long press and a visible button.

## Use it for

- Rows, tiles and tabs whose actions should also open on right-click: thread rows, sidebar entries, file rows, tabs.
- The same list that a visible "More" button opens. Every action in a context menu must also be reachable from something on screen (catalog: "Every action needs a visible control").

## Use something else when

| Situation | Use |
| --- | --- |
| The only way to the actions is a button | [Dropdown menu](dropdown-menu.md) |
| Actions on a resource row | `ResourceOverflowMenu` and `ResourceContextMenu` from [Resource list](resource-list.md) (`contextMenuItems`), which use these parts |
| The menu needs fields, switches or other controls | [Popover](popover.md). A context menu with real controls must opt out of the native menu (`nativeMenu={false}`) |
| A right-click that opens settings next to a control | [Popover](popover.md) (for example `apps/app/src/components/promptbox/VoiceInputButton.tsx:58`) |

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
| `isContainerContextMenuTarget` | function `(target: EventTarget \| null, extraIgnoredSelector?: string) => boolean` | `false` when the target is inside `a[href]`, `input`, `textarea`, `select`, an editable element or `[data-no-context-menu]` (or your selector). Use it as `shouldOpen` on a container, so links and fields keep the system menu. |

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
| `children` | `ReactNode` | required | One element; it becomes the trigger (`asChild`). On a wide window it gets `data-state="open"` while the menu is open, except on the HTML path with `shouldOpen` (see `ContextMenuTrigger`). On a phone it gets `data-long-press-lifted` instead. |
| `disabled` | `boolean` | `false` | No menu; the browser's own menu shows. |
| `dragging` | `boolean` | `false` | Closes an open menu and blocks opening, while the row is dragged. |
| `modal` | `boolean` | `false` | Passed to `ContextMenu`. Wide window only. |
| `nativeMenu` | `boolean` | on | `false` keeps the HTML menu in the Mac app. Wide window only. |
| `contentClassName` | `string` | | On `ContextMenuContent`. Wide window only. |
| `onOpenChange` | `(open: boolean) => void` | | Both layouts. |
| `onCloseAutoFocus` | `(event: Event) => void` | | On `ContextMenuContent`. Wide window only. |
| `onContentClick` | `MouseEventHandler<HTMLDivElement>` | | `onClick` on the content. Wide window only. |
| `shouldOpen` | `(event: MouseEvent) => boolean` | | Return `false` to let the browser menu through (for example `isContainerContextMenuTarget(event.target)`). Wide window only. |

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
| `ContextMenuTrigger` | `shouldOpen` | `(event: React.MouseEvent) => boolean` | | Checked on `contextmenu`. On the HTML path the trigger is then your element (a `span`, or your child with `asChild`) plus a hidden 0 px Radix trigger that receives a re-dispatched event at the same point. Your element gets no `data-state`, and Radix's 700 ms touch hold does not run on it. The native trigger checks it in place and keeps `data-state`. |
| `ContextMenuTrigger` | `onContextMenu` | handler | | Runs first; `preventDefault()` in it stops the menu. |

Other `span` attributes pass through.

### `ContextMenuContent`, items and submenus

Content takes Radix `ContextMenu.Content` props (`alignOffset`, `avoidCollisions`, `collisionBoundary`, `collisionPadding`, `sticky`, `hideWhenDetached`, `loop`, `onCloseAutoFocus`, `onEscapeKeyDown`, `onPointerDownOutside`, `onFocusOutside`, `onInteractOutside`, `forceMount`; no `side`, `sideOffset` or `align`, because it opens at the pointer) and `div` attributes, plus:

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `size` | `"auto" \| "compact" \| "default" \| "wide"` | `"auto"` | Narrowest width: 112, 160, 176 or 208 px. |
| `scrollable` | `boolean` | `false` | Caps the height at `min(24rem, 100vh - 2rem)` and scrolls. |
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
| `disabled` | `boolean` | `false` | No press, and the browser's own menu shows. |
| `dragging` | `boolean` | `false` | Cancels a press, closes the menu, blocks opening. |
| `presentation` | `"responsive" \| "sheet"` | `"responsive"` | `"sheet"` forces the phone sheet at any width (`CompactViewportOverrideProvider`). |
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
| Trigger open | Your styles on `data-state="open"` (Radix and the native trigger set it; not set on your element on the HTML path with `shouldOpen`) | Menu open |
| Opening, closing | Fades in over 150 ms, fades out over 150 ms; submenus the same (`FLOATING_FADE_MOTION`) | Radix `data-state` |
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

- Nothing on screen shows that a row has a context menu, and the component binds no key to open it. (`VoiceInputButton.tsx` binds Shift+F10 and the ContextMenu key itself, for its Popover.) The catalog gives keyboard users the visible button: Tab to it, then Return.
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

The bridge validates against `packages/desktop-contract/src/context-menu.ts`: 1 to 120 characters per label (an icon-only item with no `textValue` has an empty label and fails), ids up to 64, unique ids, at most 200 items per level and 200 in the whole menu. A failed check rejects the request: errors throw in development and are logged in production, and no menu opens. Pass dynamic text through `truncateMenuLabel` from `menu-styles` (110 characters). No code passes `nativeMenu={false}` today.

`native-context-menu-coverage.test.ts` only counts roots per file; it never reads what is inside them. HTML-only content is caught at run time on the Mac, where the bridge throws in development and logs in production. So open every new or changed menu once in the Mac app in development.

## Rules

- Do use `ResponsiveContextMenu` with `ActionMenu*` items for rows, and give the row a visible button that opens the same list (`surface="dropdown"`).
- Do give every item visible text or `textValue`.
- Do pass `shouldOpen={(event) => isContainerContextMenuTarget(event.target)}` on a container that holds links or fields.
- Do pass `dragging` on sortable rows.
- Do opt out with `nativeMenu={false}` only when the menu needs real controls. In `apps/app/src` and `plugins`, `native-context-menu-coverage.test.ts` counts, per file, every `ContextMenu` and `ResponsiveContextMenu` root without `nativeMenu={false}` (`provedRoots`); update it when you add or remove one, after checking that its content is native-safe.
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

Leave alone: `apps/app/src/components/promptbox/VoiceInputButton.tsx:58` (right-click opens a preferences Popover on purpose) and menus that are desktop-only chrome.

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

- On a phone `ResponsiveContextMenu` passes only `label`, `disabled`, `dragging`, `onOpenChange` and the items to `CompactLongPressMenu` (`responsive-context-menu.tsx:50-84`). It drops `shouldOpen`, `nativeMenu`, `modal`, `contentClassName`, `onCloseAutoFocus` and `onContentClick` and passes no `shouldStartPress`, so a container that lets links through on desktop starts a press on them on a phone. **Until decided:** keep `ResponsiveContextMenu` on rows whose links or fields are not pressed and held on phones; for a container of links or fields, use `ContextMenu` with `shouldOpen` on wide windows and `CompactLongPressMenu` with `shouldStartPress` below 768 px.
- `CompactLongPressMenu` with `presentation="responsive"` on a wide window opens a `DropdownMenu` that has no trigger to anchor to (`compact-long-press-menu.tsx:313-345`). **Until decided:** render it only on a compact viewport, as `ComposerSendMenu.tsx:113` does, or pass `presentation="sheet"` (`message-actions.tsx:382`); on a wide window use `ResponsiveContextMenu` or `ContextMenu`.
- The HTML `ContextMenuCheckboxItem` shows `Check` for `"indeterminate"` (`context-menu.tsx:487-489`), the dropdown shows `Minus` (`dropdown-menu.tsx:320`) and the native menu shows it unchecked. **Until decided:** don't pass `"indeterminate"` to a context-menu checkbox item; show a mixed state only in a [Dropdown menu](dropdown-menu.md).
- The native item does not truncate its label, and a label over 120 characters fails validation (`packages/desktop-contract/src/context-menu.ts:5`), so no menu opens. **Until decided:** pass every label built from data through `truncateMenuLabel` (`menu-styles.ts:89`), as [Mac app](#mac-app) says.
