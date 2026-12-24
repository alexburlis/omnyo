# Dialogs

Hand-built modals, confirmations and rename forms move onto the shared dialog parts. Target: [Dialog](../components/dialog.md), [Confirmation](../components/confirm-delete-dialog.md) and [Rename dialog](../components/rename-dialog.md).

The shared parts already do the work each hand-built copy repeats or misses:

- `DialogContent` adds the plugin portal scope through `usePortalScopeProps()`.
- `DialogContent` tells the embedded browser view to dim (`useBrowserDimmingModal`). A hand-made modal must call it itself: Skill Discovery's pack import does; the Sentry editor does not, so a browser tab can draw over it.
- ⌘. closes the dialog. In a window under 768 px wide (`COMPACT_VIEWPORT_QUERY`, `(max-width: 767px)`, any pointer) it becomes a bottom sheet.
- `ConfirmDeleteDialog` blocks outside clicks, returns focus and shows a native alert on iOS when the description is a string and neither `pending` nor `confirmDisabled` is set.
- `RenameDialog` selects the name on open, except on a coarse pointer.

This page also covers hand-built confirmations and rename forms: the [Confirmation](../components/confirm-delete-dialog.md#hand-written-versions-to-replace) and [Rename dialog](../components/rename-dialog.md#hand-written-versions-to-replace) pages send theirs here.

Ownership with other families:

| Site | Owner |
| --- | --- |
| The Tasks attachment preview, [`plugins/tasks/views/detail/attachments.tsx:135`](../../../plugins/tasks/views/detail/attachments.tsx) | The Image lightbox part of [App parts to share](app-parts-to-share.md), which lists its `role="dialog"` layer and Close button by hand. It is a full-window image viewer, so the more specific family owns it. The rules below exclude the file. |
| The focus ring on the Account Pool `DialogFrame` close button (`plugins/account-pool/app.tsx:1183`) | The focus-rings family. Deleting the hand-built close button here removes that line as well. |
| The spinner inside `ConfirmDeleteDialogContent` (`confirm-delete-dialog.tsx:78`) | [Spinners](spinners.md). |
| Hand-built floating panels with `role="dialog"` that are not modal (emoji pickers, the Glance companion) | [Menus and popovers](menus-and-popovers.md). |

## Spot it

| Variant | What it looks like | Example |
| --- | --- | --- |
| Hand-made modal | A portal or `fixed inset-0` layer with `role="dialog"` and `aria-modal`, its own backdrop, its own Escape and outside-click code | [`standalone-plugins/skill-discovery/pack-import-popover.tsx:321`](../../../standalone-plugins/skill-discovery/pack-import-popover.tsx) |
| Raw Radix dialog | `import * as Dialog from "@radix-ui/react-dialog"` and plugin CSS for the box | [`standalone-plugins/sentry/src/ui/project-setup.tsx:3`](../../../standalone-plugins/sentry/src/ui/project-setup.tsx), [`standalone-plugins/sentry/src/ui/view.tsx:16`](../../../standalone-plugins/sentry/src/ui/view.tsx) |
| Restyled `DialogContent` | `className` changes the motion, fill, border, shadow, radius or close button | [`plugins/team-chat/app/ChatSidebar.tsx:1331`](../../../plugins/team-chat/app/ChatSidebar.tsx), [`ThreadGitActionDialog.tsx:45`](../../../apps/app/src/components/dialogs/ThreadGitActionDialog.tsx), [`markdown-mermaid-diagram.tsx:946`](../../../apps/app/src/components/ui/markdown-mermaid-diagram.tsx) |
| Local dialog wrapper | A plugin's own `Dialog` that restyles the title and picks its own widths | [`standalone-plugins/state-machines/src/ui/primitives.tsx:241`](../../../standalone-plugins/state-machines/src/ui/primitives.tsx) and its 11 callers |
| Hand-built confirmation | `Dialog` with a question title, a hand-written Cancel and a `destructive` or `default` button in `DialogFooter` | [`plugins/omnyo-account/app.tsx:209`](../../../plugins/omnyo-account/app.tsx) (`SignOutDialog`), [`standalone-plugins/tidy/app.tsx:507`](../../../standalone-plugins/tidy/app.tsx), [`plugins/account-pool/NativeClaudeProfiles.tsx:896`](../../../plugins/account-pool/NativeClaudeProfiles.tsx) (revoke) |
| Hand-built close button | `hideCloseButton` plus a `DialogClose` drawn by hand in the header | [`plugins/account-pool/app.tsx:1162`](../../../plugins/account-pool/app.tsx) (`DialogFrame`) |
| Hand-built rename | A "Rename …" form outside `RenameDialog`, or on the shell without `useNameValidation` | [`standalone-plugins/canvas/components/project.tsx:3399`](../../../standalone-plugins/canvas/components/project.tsx), [`MachineRenameDialog.tsx:23`](../../../apps/app/src/components/settings/MachineRenameDialog.tsx) |

```tsx
// Hand-made modal — standalone-plugins/skill-discovery/pack-import-popover.tsx:319
<div
  ref={dialogRef}
  role="dialog"
  aria-modal="true"
  aria-labelledby={headingId}
  data-state="open"
  className="sd-modal-dialog"
>
```

```tsx
// Raw Radix dialog — standalone-plugins/sentry/src/ui/project-setup.tsx:391
<Dialog.Root open modal={false} onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
  <Dialog.Content className="sentry-dialog sentry-form" onInteractOutside={onInteractOutside}>
    <div className="sentry-heading">
      <div>
        <span className="sentry-eyebrow">New connection</span>
        <Dialog.Title>Add project</Dialog.Title>
      </div>
      <Dialog.Close aria-label="Close project setup" disabled={saving}>×</Dialog.Close>
    </div>
```

```tsx
// Restyled DialogContent
<DialogContent className="max-w-4xl p-4 duration-(--motion-duration-fast)">   // plugins/team-chat/app/ChannelTimeline.tsx:1456
<DialogContent className="max-w-[34rem] gap-0 overflow-hidden border-border bg-background p-0 shadow-sm">   // ThreadGitActionDialog.tsx:45
```

```tsx
// Local dialog wrapper — standalone-plugins/state-machines/src/ui/primitives.tsx:241
<SharedDialog open={open} onOpenChange={onOpenChange}>
  <DialogContent className={wide ? "stm-root sm:max-w-[720px]" : "stm-root sm:max-w-[480px]"}>
    <DialogHeader>
      <DialogTitle className="m-0 text-sm font-semibold">{title}</DialogTitle>
    </DialogHeader>
```

```tsx
// Hand-built confirmation — plugins/omnyo-account/app.tsx:233
<DialogFooter>
  <Button type="button" variant="outline" disabled={pending} onClick={() => onOpenChange(false)}>
    Cancel
  </Button>
  <Button type="button" variant="destructive" disabled={pending} onClick={onConfirm}>
    {pending ? <Icon name="Spinner" className="size-4 animate-spin" /> : null}
    {pending ? "Signing out…" : "Sign out"}
  </Button>
</DialogFooter>
```

The plugin CSS that goes with the first two variants:

| Class | File | What it sets |
| --- | --- | --- |
| `.sd-modal-backdrop`, `.sd-modal-dialog` | [`standalone-plugins/skill-discovery/app.css:1495`](../../../standalone-plugins/skill-discovery/app.css), `:1506`, `:1599`, `@keyframes sd-modal-in` at `:1474` | `rgb(0 0 0 / 0.44)` backdrop with a 4 px blur; box `min(640px, calc(100vw - 32px))` wide, 14 px radius, 140 ms entrance. `.sd-modal-backdrop` also carries the `--sd-*` colour variables and the box-sizing reset (`app.css:2`, `:29`). |
| `.sentry-dialog` | [`standalone-plugins/sentry/src/ui/style.css:613`](../../../standalone-plugins/sentry/src/ui/style.css) | Docked 12 px from the top, bottom and right; `z-index: 61`; `min(560px, calc(100vw - 24px))` wide; 12 px radius; `var(--shadow-lg)` |

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `@omnyo/shared-ui/dialog`, `@omnyo/shared-ui/confirm-delete-dialog`, `@omnyo/shared-ui/rename-dialog` |
| `plugins/*` | `@/components/ui/dialog`, `@/components/ui/confirm-delete-dialog`, `@/components/ui/rename-dialog` |
| `standalone-plugins/*` in this repository | The same `@omnyo/shared-ui/…` paths as the app (every standalone plugin imports shared-ui this way today) |
| A plugin built outside this repository | Install [`dialog.json`](../../../packages/plugin-registry/r/dialog.json), [`confirm-delete-dialog.json`](../../../packages/plugin-registry/r/confirm-delete-dialog.json) (pulls in `button`, `dialog`, `icon`, `native-presentation-context`, `use-return-focus`) or [`rename-dialog.json`](../../../packages/plugin-registry/r/rename-dialog.json) (pulls in `dialog`, `use-pointer-coarse`, `use-return-focus`), then import from `@/components/ui/…` |

Forkable plugins listed in [`scripts/forkable-plugins.json`](../../../scripts/forkable-plugins.json) keep their `@/components/ui/…` imports; the `omnyo/forkable-plugin-imports` lint rule checks this.

### Hand-made modal → `Dialog`

```tsx
// Before — pack-import-popover.tsx: portal, backdrop, own outside-click close
createPortal(
  <div className="sd-modal-backdrop" onMouseDown={(event) => {
    if (event.target === event.currentTarget && !installBusy) closeModal();
  }}>
    <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={headingId} className="sd-modal-dialog">
      <PackExplorer … />
    </div>
  </div>,
  document.body,
);

// After
import { Dialog, DialogContent, DialogTitle } from "@omnyo/shared-ui/dialog";

<Dialog open={activeImport !== null} onOpenChange={(open) => { if (!open && !installBusy) closeModal(); }}>
  <DialogContent
    className="max-w-2xl"
    onPointerDownOutside={(event) => { if (installBusy) event.preventDefault(); }}
  >
    <DialogTitle>{heading}</DialogTitle>
    <PackExplorer … />
  </DialogContent>
</Dialog>
```

1. Delete the portal, the backdrop element, the Escape `keydown` listener, the `useBrowserDimmingModal(isOpen)` call and the focus save and restore (`previousFocusRef`, `restorePreviousFocus`). `Dialog` does all of them, and adds the focus trap the hand-made box lacks.
2. The old box focuses its `[data-sd-heading]` heading on open. Keep that with `onOpenAutoFocus`: call `event.preventDefault()`, then focus the heading.
3. Move the heading into `DialogTitle`. Drop `aria-labelledby`; Radix wires it.
4. A busy flag that blocked closing goes into `onOpenChange` (Esc, ⌘. and the close button all go through it) and `onPointerDownOutside`.
5. Width: `max-w-2xl` (672 px) is the nearest step to the old 640 px. The default is `max-w-lg` (512 px).
6. Keep the plugin's scope: `.sd-modal-backdrop` also defines the `--sd-*` variables and the reset that `PackExplorer` needs (`app.css:2`, `:29`). Put a scope class such as `sd-modal` on `DialogContent` and move those two selectors to it.
7. Delete the backdrop and box rules (`app.css:1495`, `:1506`, the phone rule at `:1599`) and `@keyframes sd-modal-in` (`:1474`).

### Raw Radix dialog → `Dialog`

```tsx
// Before — standalone-plugins/sentry/src/ui/project-setup.tsx
import * as Dialog from "@radix-ui/react-dialog";
<Dialog.Root open modal={false} …>
  <Dialog.Content className="sentry-dialog sentry-form" …>
    <Dialog.Title>Add project</Dialog.Title>
    <Dialog.Close aria-label="Close project setup" disabled={saving}>×</Dialog.Close>
    <Dialog.Description>Connect a Sentry project to its local repository.</Dialog.Description>

// After
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@omnyo/shared-ui/dialog";

<Dialog open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
  <DialogContent
    className="max-w-xl"
    onInteractOutside={onInteractOutside}
    onOpenAutoFocus={(event) => { event.preventDefault(); organizationInput.current?.focus(); }}
  >
    <DialogHeader>
      <DialogTitle>Add project</DialogTitle>
      <DialogDescription>Connect a Sentry project to its local repository.</DialogDescription>
    </DialogHeader>
    …
  </DialogContent>
</Dialog>
```

| Radix part | Shared part |
| --- | --- |
| `Dialog.Root` | `Dialog` |
| `Dialog.Content` | `DialogContent` (it adds the backdrop, motion, close button and phone sheet) |
| `Dialog.Title`, `Dialog.Description` | `DialogTitle`, `DialogDescription` inside `DialogHeader` |
| `Dialog.Close` with `×` (`disabled={saving}`) | Delete it; `DialogContent` draws the close button. It cannot be disabled, but the `!saving` guard in `onOpenChange` keeps the dialog open while saving. Use `hideCloseButton` only when a footer has its own Cancel. |
| The second Radix dialog in `view.tsx:441` ("Edit repository mapping", a visually hidden title) | The same parts; keep the hidden title as `DialogTitle className="sr-only"`. |
| `.sentry-eyebrow` above the title | Drop it, or put it in the description. `DialogHeader` has no eyebrow slot. |
| `.sentry-dialog-actions` | `DialogFooter` |

Delete `.sentry-dialog` and its phone override at `style.css:751`. Width `max-w-xl` (576 px) is the nearest step to 560 px. The shared dialog is modal and centred; the Sentry box is docked right and not modal (`modal={false}`, `project-setup.tsx:393`, `view.tsx:443`). Do not move these two until that is answered; see [Open questions](#open-questions).

### Restyled `DialogContent` → keep layout, drop surface

`DialogContent` accepts `className` for width, padding, gap and layout. Fill, border, shadow, radius and motion belong to the component.

| Class in `className` | Do this |
| --- | --- |
| `duration-(--motion-duration-fast)` | Delete. The entrance speed comes from `MODAL_CONTENT_MOTION`. |
| `max-w-*`, `p-*`, `gap-*`, `overflow-hidden`, `flex`, `h-*` | Keep. |
| `bg-background`, `border-border`, `shadow-sm`, `rounded-*` | Delete. The box is `bg-surface-elevated`, `rounded-2xl` and `shadow-(--material-shadow-float)`. |
| `[&>button]:…` | Cannot move yet. See "When the target lacks something". |

```tsx
// Before — plugins/team-chat/app/SearchModal.tsx:251
<DialogContent className="max-w-xl duration-(--motion-duration-fast)">
// After
<DialogContent className="max-w-xl">

// Before — apps/app/src/components/dialogs/ThreadGitActionDialog.tsx:45
<DialogContent className="max-w-[34rem] gap-0 overflow-hidden border-border bg-background p-0 shadow-sm">
// After
<DialogContent className="max-w-[34rem] gap-0 overflow-hidden p-0">
```

### Local wrapper → shared parts

The State Machines `Dialog` (`primitives.tsx:241`) takes `title`, `children`, `footer` and `wide`. Its title is `text-sm` instead of the shared `text-base`, and its widths are 480 px and 720 px.

1. Confirmations (8 callers) move to `ConfirmDeleteDialog`, as in the next section. A confirmation that shows a failure inside it has block content: the Replace draft confirmation renders `ErrorAlert` under its sentence ([`Versions.tsx:493`](../../../standalone-plugins/state-machines/src/ui/screens/Versions.tsx)). Use `ConfirmDeleteDialog nativePresentation={false}` with your own `DialogHeader`, body and `DialogFooter`, as in [When the target lacks something](#when-the-target-lacks-something). In that footer use the shared `Button` from `@omnyo/shared-ui/button`: Cancel first with `variant="outline"`, then the `variant="destructive"` confirm, both `disabled` while the action runs. Do not keep the plugin's `Button` from `../primitives.js` here: its variants are `primary`, `secondary`, `ghost` and `destructive` (`primitives.tsx:77`), with no `outline`.
2. Forms (3 callers: `PublishDialog.tsx:150`, `InstanceLog.tsx:527`, `StartInstanceDialog.tsx:265`) use the shared parts directly. `wide` becomes `className="max-w-3xl"` (768 px); the narrow form keeps the default `max-w-lg` (512 px). Drop the `DialogTitle` class.
3. When no caller is left, delete the wrapper. Keep `stm-root` on `DialogContent` only if the body needs the plugin's scoped CSS.

The `Sheet` wrapper beside it (`primitives.tsx:269`) passes `motionDurationMs={220}` to `experimental_ResponsiveDrawerShell`. Drop the prop so the sheet uses the shared duration.

### Hand-built confirmation → `ConfirmDeleteDialog`

```tsx
// Before — plugins/omnyo-account/app.tsx:209
<Dialog open={open} onOpenChange={onOpenChange}>
  <DialogContent>
    {open ? (
      <>
        <DialogHeader>
          <DialogTitle>Sign out of your Omnyo account?</DialogTitle>
          <DialogDescription>omnyo.link forgets this Omnyo. Remote access stops until you sign in again.</DialogDescription>
        </DialogHeader>
        <DialogFooter>{/* hand-written Cancel and Sign out */}</DialogFooter>
      </>
    ) : null}
  </DialogContent>
</Dialog>

// After
import { ConfirmDeleteDialog, ConfirmDeleteDialogContent } from "@/components/ui/confirm-delete-dialog";

<ConfirmDeleteDialog open={open} onOpenChange={onOpenChange}>
  <ConfirmDeleteDialogContent
    title="Sign out of your Omnyo account?"
    description="omnyo.link forgets this Omnyo. Remote access stops until you sign in again."
    confirmLabel="Sign out"
    pending={pending}
    onConfirm={onConfirm}
  />
</ConfirmDeleteDialog>
```

| Hand-built piece | Prop |
| --- | --- |
| `DialogTitle` text | `title` (a string) |
| `DialogDescription` text | `description`. Keep it a string so iOS can show a native alert (it also needs `pending` and `confirmDisabled` false). JSX also works, but it is drawn inside a `<p>`. |
| Confirm label, including a "…ing" label while busy | `confirmLabel`. Keep the verb; the spinner shows progress. |
| `disabled={pending}` on both buttons, spinner | `pending` (required) |
| A second disable reason | `confirmDisabled` |
| `variant="destructive"` | `intent="consequence"` (the default) |
| `variant="default"` confirm that Return should press | `intent="deliberate"` (focuses the confirm button) |
| `open ? … : null` around the body | Delete. `ConfirmDeleteDialog` renders children only while open. |
| Hand-written Cancel | Delete. `onCancel` runs extra work on Cancel. |

The dialog cannot be closed by an outside click. That is intended for confirmations.

### Hand-built close button → the built-in one

`DialogFrame` in Account Pool (`app.tsx:1162`) sets `hideCloseButton` and draws a `DialogClose` in a flex-row `DialogHeader`. Delete the `DialogClose`, `hideCloseButton` and the header's `flex-row` classes. The built-in button sits 12 px from the top right, 28 px square (44 px on a coarse pointer), and pads the title so they do not overlap.

### Rename → `RenameDialog` and `useNameValidation`

Follow the [Rename dialog example](../components/rename-dialog.md#example).

| Hand-built piece | Shared piece |
| --- | --- |
| `autoFocus` and `onFocus={(event) => event.currentTarget.select()}` | `ref={inputRef}` from `RenameDialog`'s render prop. It selects the name on a fine pointer and leaves the keyboard closed on a coarse one. |
| `trim()` and a silent return on empty | `useNameValidation({ emptyMessage, maxLength })`; show `validationMessage` with `role="alert"` and `aria-invalid` |
| `maxLength={200}` on the input | `maxLength: { limit: 200, message: "…" }` in `useNameValidation` |
| `disabled={pending \|\| nextName.trim().length === 0}` on the submit button (`MachineRenameDialog.tsx:107`) | `disabled={pending}`. Leave the button on for an empty name, or it never submits one and `useNameValidation` never shows `emptyMessage`. Put `disabled={pending}` on the input too, as [`RenameDialogContent.tsx:80`](../../../apps/app/src/components/dialogs/RenameDialogContent.tsx) and `:96` do. |
| No Cancel | `DialogClose asChild` around an `outline` Cancel before the submit button |

### When the target lacks something

| Need | Do this |
| --- | --- |
| A confirmation whose body is a list or other block content (`RunControls.tsx:139` lists running steps) | `ConfirmDeleteDialog nativePresentation={false}` with your own `DialogHeader`, body and `DialogFooter`, as in [`MachineRemoveDialog.tsx:85`](../../../apps/app/src/components/machines/MachineRemoveDialog.tsx). Keep Cancel first. |
| A close button in another place (`markdown-mermaid-diagram.tsx:946` moves it with `[&>button]:…` over a full-bleed diagram) | Add a close-button placement prop to `DialogContent` and its catalog page first, in its own commit. Until then the site stays. |
| A docked, non-modal panel (Sentry) | Not a variant today. Move to the centred `Dialog`, or add a docked placement to `DialogContent` first if the list behind must stay usable. |
| A width step between `max-w-lg` and `max-w-2xl` | Use the Tailwind step. Do not add plugin CSS. |

## Leave alone

| Site | Why |
| --- | --- |
| [`BlockingOverlay.tsx:134`](../../../apps/app/src/components/layout/BlockingOverlay.tsx), [`AppCommandShortcutOverlay.tsx:982`](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) | App-wide overlays with their own layer. Excluded from the rules; the `app-wide-overlays` rule lists their `role="dialog"` layers as left alone. |
| [`image-lightbox.tsx:286`](../../../apps/app/src/components/ui/image-lightbox.tsx) | The lightbox. It is built on Radix with `usePersistentOverlayFocus`. Excluded. |
| [`CompactSecondaryPanelShelf.tsx:173`](../../../apps/app/src/components/secondary-panel/CompactSecondaryPanelShelf.tsx), [`sidebar.tsx:2407`](../../../apps/app/src/components/ui/sidebar.tsx) | The persistent phone panel sheet and the phone sidebar. Excluded; listed as left alone by `app-wide-overlays`. |
| [`standalone-plugins/canvas/components/fullscreen.tsx:48`](../../../standalone-plugins/canvas/components/fullscreen.tsx) | Full-screen canvas, not a dialog. Excluded; listed as left alone by `app-wide-overlays`. |
| [`apps/app/src/lib/plugin-frontend.ts`](../../../apps/app/src/lib/plugin-frontend.ts) | The plugin runtime re-exports Radix for plugins. Excluded. |
| [`packages/plugin-sdk/src/testing`](../../../packages/plugin-sdk/src/testing) | Test harness stand-ins. Excluded. |
| [`standalone-plugins/canvas/components/share.tsx:340`](../../../standalone-plugins/canvas/components/share.tsx) | Already the shared `Dialog`; it sets `role="alertdialog"` on purpose. |
| [`NewChatLauncherOverlay.tsx:145`](../../../apps/app/src/components/new-chat-launcher/NewChatLauncherOverlay.tsx), [`CommandPalette.tsx:344`](../../../apps/app/src/components/commands/CommandPalette.tsx) | Spotlight-style palettes, not dialogs. |
| [`standalone-plugins/workspace-github/components/item-actions.tsx:298`](../../../standalone-plugins/workspace-github/components/item-actions.tsx) ("Merge pull request #N?") | A form: it has a merge-method `Select`. The Confirmation page lists it as a candidate; it cannot fit `ConfirmDeleteDialogContent`. |
| [`TerminalLinkOpenDialog.tsx:29`](../../../apps/app/src/components/thread/terminal/TerminalLinkOpenDialog.tsx) | Shows the URI in a code block, which a `<p>` description cannot hold. The Confirmation page lists it; it stays. |
| [`MachineRemoveDialog.tsx`](../../../apps/app/src/components/machines/MachineRemoveDialog.tsx), `OldServerCopySection.tsx` | Already on `ConfirmDeleteDialog` with a custom body and `nativePresentation={false}`. |
| [`standalone-plugins/canvas/components/project-drawer.tsx`](../../../standalone-plugins/canvas/components/project-drawer.tsx) | An in-canvas side panel that is a sheet on phones. Only its rename forms move (listed by hand). |
| [`plugins/theme-preview/specimens.tsx:818`](../../../plugins/theme-preview/specimens.tsx) | A specimen. |
| [`plugins/tasks/views/work/publication.tsx:1008`](../../../plugins/tasks/views/work/publication.tsx) | Three choices, not a yes/no confirmation. |
| [`standalone-plugins/report-bug/app.tsx:683`](../../../standalone-plugins/report-bug/app.tsx), [`standalone-plugins/workdesk/views.tsx:1366`](../../../standalone-plugins/workdesk/views.tsx) | Already the shared `Dialog` with no surface override. |
| Inline confirm strips: [`plugins/storage-retention/app.tsx:797`](../../../plugins/storage-retention/app.tsx), [`managed-panel.tsx:815`](../../../plugins/storage-retention/managed-panel.tsx), [`src/worktrees/app.tsx:1341`](../../../plugins/storage-retention/src/worktrees/app.tsx), [`skill-inspector.tsx:441`](../../../standalone-plugins/skill-discovery/skill-inspector.tsx), [`plugins/memory/app.tsx:229`](../../../plugins/memory/app.tsx), [`ChannelTimeline.tsx:586`](../../../plugins/team-chat/app/ChannelTimeline.tsx), [`KeyboardSettingsSection.tsx:647`](../../../apps/app/src/components/settings/KeyboardSettingsSection.tsx) ("Shortcut already used … Replace it?"), [`standalone-plugins/canvas/components/sources.tsx:520`](../../../standalone-plugins/canvas/components/sources.tsx) ("Replace your edited definition …?"), [`standalone-plugins/project-actions/bar-view.tsx:244`](../../../standalone-plugins/project-actions/bar-view.tsx) ("Quit …?", `.pa-confirm`) | A row that swaps to "Delete? Cancel / Delete" (or Replace, or Force quit) in place. Whether they become dialogs is an open question. The last three are listed by hand as left alone. |
| State Machines `Sheet` (`primitives.tsx:269`) | Already the SDK drawer shell. Only its `motionDurationMs` goes (see the recipe). |

## Check your work

- Run the tests next to what you changed through the build queue. App: `node scripts/build-queue.mjs --label dialogs -- pnpm --filter @omnyo/app exec vitest run --config vitest.config.ts <file>`. Plugins: `node scripts/build-queue.mjs --label dialogs -- pnpm --filter <package> test`, or one file with `node scripts/build-queue.mjs --label dialogs -- pnpm --filter <package> exec vitest run <path inside the package>`.

  | Area | Tests |
  | --- | --- |
  | Shared parts | [`confirm-delete-dialog.test.tsx`](../../../apps/app/src/components/ui/confirm-delete-dialog.test.tsx), [`dialog.browser-dimming.test.tsx`](../../../apps/app/src/components/ui/dialog.browser-dimming.test.tsx), [`responsive-overlay.test.tsx`](../../../apps/app/src/components/ui/responsive-overlay.test.tsx), [`RenameDialog.test.tsx`](../../../apps/app/src/components/dialogs/RenameDialog.test.tsx), [`NativePresentation.test.tsx`](../../../apps/app/src/components/dialogs/NativePresentation.test.tsx) |
  | App sites | [`ThreadArchiveDialog.test.tsx`](../../../apps/app/src/components/dialogs/ThreadArchiveDialog.test.tsx), [`TerminalLinkOpenDialog.test.tsx`](../../../apps/app/src/components/thread/terminal/TerminalLinkOpenDialog.test.tsx), `markdown-mermaid-diagram.render.test.tsx`, [`MachinesSettingsSection.test.tsx`](../../../apps/app/src/components/settings/MachinesSettingsSection.test.tsx) (the machine rename dialog; lines 790, 809 and 873 find the field by its label "Machine name", so keep it) |
  | Bundled plugins | `plugins/account-pool/app.test.tsx` (`omnyo-plugin-account-pool`), `plugins/omnyo-account/app.test.tsx`, `plugins/connect/app.test.tsx`, `plugins/team-chat/test/app.test.tsx`, [`plugins/automations/src/app-optimistic.test.tsx`](../../../plugins/automations/src/app-optimistic.test.tsx) (`omnyo-plugin-automations`; line 236 clicks the dialog's Delete button, so keep `confirmLabel="Delete"`) |
  | Standalone plugins | Sentry `tests/project-setup.test.tsx`, `tests/ui.test.tsx`, `tests/responsive-ui.test.tsx` (`node scripts/build-queue.mjs --label dialogs -- pnpm --filter omnyo-plugin-sentry test:ui`); State Machines `tests/ui/panel.test.tsx`, `tests/ui/run-overview.test.tsx`, and [`tests/fsm-ui-regression.test.tsx`](../../../standalone-plugins/state-machines/tests/fsm-ui-regression.test.tsx) (lines 791, 834 and 837 click Replace draft in the Versions confirmation, so keep that label); Canvas `tests/project-drawer.test.tsx`. Skill Discovery has no UI tests; check it by hand. Tidy runs `node --test` and has no UI test for the archive dialog. |

- Tests that found a dialog by `.sd-modal-dialog`, `.sentry-dialog` or a hand-made close button must query `getByRole("dialog")` and the `Close` button instead.
- Catalog: `pnpm --filter @omnyo/app storybook`, then Components → Dialog (`components--dialog--overview`), Confirmation and Rename dialog. A new prop (close placement, docked placement) gets its own story there.
- Light and dark: the box is `bg-surface-elevated` on a `bg-black/25` (dark `bg-black/45`) backdrop. Look for leftover plugin backgrounds inside the box.
- Embedded browser: open the dialog over a browser tab; the tab must dim and stay under the dialog.
- Narrow window and coarse pointer: under 768 px wide (any pointer) the dialog is a bottom sheet. The close button is 28 px, 44 px on a coarse pointer. On a coarse pointer, Rename must not open the keyboard by itself.
- Forced colours: the box gets `forced-colors:border`; check that no hand-drawn border doubles it.
- Keyboard: Esc and ⌘. close; Tab stays inside; focus returns to the trigger. In a deliberate confirmation, Return presses the confirm button; in a consequence confirmation it does nothing until a button has focus.

## Inventory

```inventory
{
  "rules": [
    {"id": "composer-popup", "tag": "div", "pattern": "data-promptbox-typeahead-menu=", "paths": ["apps/app/src/components/promptbox/ComposerPopupHost.tsx"], "leave": true, "note": "The composer switches between a drawer and an anchored popup. Preserve the conditional dialog role and the inert exit state."},
    {"id": "guide-surface", "tag": "div", "pattern": "role=\\{probe", "paths": ["plugins/plugin-api-docs/src/surface-card.tsx"], "leave": true, "note": "The guide renders a separate probe to measure its positioned card. Only the visible copy has a name, dialog role and Escape listener."},
    {"id": "annotation-dialog", "pattern": "setAttribute\\(\"role\", \"dialog\"\\)", "paths": ["plugins/agent-annotations/page-script.ts"], "leave": true, "note": "Injected into the annotated page's shadow root, with its own focus and dismissal logic. An app portal cannot own this dialog."},
    {
      "id": "hand-made-modal",
      "pattern": "(?<![\\[\\w'\"])aria-modal=",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "packages/plugin-sdk/src/testing",
        "apps/app/src/components/layout/BlockingOverlay.tsx",
        "apps/app/src/components/commands/AppCommandShortcutOverlay.tsx",
        "apps/app/src/components/ui/image-lightbox.tsx",
        "apps/app/src/components/ui/sidebar.tsx",
        "apps/app/src/components/secondary-panel/CompactSecondaryPanelShelf.tsx",
        "standalone-plugins/canvas/components/fullscreen.tsx",
        "plugins/tasks/views/detail/attachments.tsx"
      ],
      "note": "A hand-made modal layer. Becomes `Dialog` with `DialogContent`. The Tasks attachment preview is left to App parts to share (Image lightbox)."
    },
    {
      "id": "raw-radix-dialog",
      "pattern": "from\\s+[\"']@radix-ui/react-(?:dialog|alert-dialog)[\"']",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/ui/image-lightbox.tsx",
        "apps/app/src/lib/plugin-frontend.ts"
      ],
      "note": "Radix dialog used directly. Becomes the shared `Dialog` parts; delete the plugin CSS for the box."
    },
    {
      "id": "restyled-dialog-content",
      "pattern": "<DialogContent\\b[^>]*className=\"[^\"]*(?:\\bduration-|\\bshadow-|(?<![\\w:-])bg-|\\bborder-border\\b|\\brounded-|\\[&>button\\])",
      "fileTypes": ["tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "`DialogContent` whose `className` changes motion, fill, border, shadow, radius or the close button. Keep width, padding and layout classes; delete the rest. `markdown-mermaid-diagram.tsx` waits for a close-button placement prop first."
    },
    {
      "id": "state-machines-dialog-wrapper",
      "pattern": "^\\s*<Dialog(?:\\s|$)",
      "paths": ["standalone-plugins/state-machines/src"],
      "fileTypes": ["tsx"],
      "note": "Callers of the local State Machines `Dialog` wrapper. Confirmations become `ConfirmDeleteDialog`; forms use the shared `Dialog` parts."
    },
    {
      "id": "app-wide-overlays",
      "tag": "div",
      "pattern": "(?=.*\\brole=\"dialog\")(?=.*\\baria-modal=\"true\")",
      "paths": [
        "apps/app/src/components/layout/BlockingOverlay.tsx",
        "apps/app/src/components/commands/AppCommandShortcutOverlay.tsx",
        "apps/app/src/components/secondary-panel/CompactSecondaryPanelShelf.tsx",
        "apps/app/src/components/ui/sidebar.tsx",
        "standalone-plugins/canvas/components/fullscreen.tsx"
      ],
      "leave": true,
      "note": "Modal layers that are not dialogs: the blocking overlay (traps Tab itself and stays mounted, inert, to animate out), the shortcut editor anchored to the clicked row, the persistent phone panel sheet and the phone sidebar (drag to dismiss, `APP_OVERLAY_LAYER`), and the full-screen Canvas portalled to the body. `hand-made-modal` excludes these files."
    }
  ],
  "sites": [
    { "file": "standalone-plugins/state-machines/src/ui/primitives.tsx", "symbol": "Dialog (241), Sheet (269)", "note": "Delete the `Dialog` wrapper once its callers move. Drop `motionDurationMs={220}` from `Sheet`." },
    { "file": "plugins/omnyo-account/app.tsx", "symbol": "SignOutDialog (209)", "note": "`ConfirmDeleteDialog` + `ConfirmDeleteDialogContent`, `confirmLabel=\"Sign out\"`, `pending`." },
    { "file": "plugins/automations/app.tsx", "symbol": "DeleteAutomationDialog (549)", "note": "`ConfirmDeleteDialog` + `ConfirmDeleteDialogContent`." },
    { "file": "plugins/connect/app.tsx", "symbol": "TurnOffDialog (1098)", "note": "`ConfirmDeleteDialog` + `ConfirmDeleteDialogContent`. Its description bolds the host in a `<span>`: JSX works in `description`, but only a string gets the iOS native alert." },
    { "file": "plugins/account-pool/app.tsx", "symbol": "remove DialogFrame (2322)", "note": "\"Remove …?\" becomes `ConfirmDeleteDialog` + `ConfirmDeleteDialogContent`." },
    { "file": "plugins/account-pool/app.tsx", "symbol": "DialogFrame (1162)", "note": "Drop `hideCloseButton` and the hand-drawn `DialogClose`; use the built-in close button." },
    { "file": "plugins/account-pool/NativeClaudeProfiles.tsx", "symbol": "revoke confirmation (889)", "note": "\"Disable … and revoke it now?\", \"Remove … from the list?\" or \"Retire … from new chats?\" with a hand-written Cancel. `ConfirmDeleteDialog` + `ConfirmDeleteDialogContent`: `intent=\"consequence\"` for disable (its button is `destructive`), `intent=\"deliberate\"` for remove and retire (their button is `default`). `pending` is required: track the `revoke` promise." },
    { "file": "apps/app/src/components/dialogs/ThreadArchiveDialog.tsx", "symbol": "ThreadArchiveDialog (28)", "note": "Deliberate confirmation built by hand (form with the submit focused, `INSTANT_CLOSE_CLASS_NAME`). `intent=\"deliberate\"`, after the open question on undoable actions." },
    { "file": "standalone-plugins/tidy/app.tsx", "symbol": "Archive N chats? (507)", "note": "Deliberate confirmation. `ConfirmDeleteDialogContent intent=\"deliberate\"`, after the open question on undoable actions." },
    { "file": "standalone-plugins/workspace-github/components/item-actions.tsx", "symbol": "close/reopen confirmation (486)", "note": "\"{verb} {noun} #N?\" with a permission check. `ConfirmDeleteDialog` with `confirmDisabled` while checking; the error goes in `description`." },
    { "file": "apps/app/src/components/settings/MachineRenameDialog.tsx", "symbol": "MachineRenameDialogContent (49)", "note": "Already on `RenameDialog`. Add `useNameValidation` (it ignores an empty name today) and a Cancel button." },
    { "file": "standalone-plugins/canvas/components/project.tsx", "symbol": "rename-view / rename form (3399)", "note": "\"Rename view\" and \"Rename section\" in `ProjectDrawer` with `autoFocus` and select-on-focus. Move to `RenameDialog` + `useNameValidation`; the other drawer forms stay." },
    { "file": "standalone-plugins/skill-discovery/library-page.tsx", "symbol": "Rename item (509)", "note": "\"Rename item\" in the `.sd-editor` form. Move to `RenameDialog` + `useNameValidation`." },
    { "file": "apps/app/src/components/settings/KeyboardSettingsSection.tsx", "symbol": "Shortcut already used confirm strip (role=alert)", "lines": [647], "leave": true, "note": "Inline confirm strip: \"Shortcut already used by … Replace it?\" with Replace binding and Cancel in place. Kept until the open question on inline confirm strips is answered." },
    { "file": "standalone-plugins/canvas/components/sources.tsx", "symbol": "replace definition confirm strip (role=alert)", "lines": [520], "leave": true, "note": "Inline confirm strip: \"Replace your edited definition with the … example?\" with Replace definition and Keep editing in place. Kept until the open question on inline confirm strips is answered; Notices sends it here." },
    { "file": "standalone-plugins/project-actions/bar-view.tsx", "symbol": "force quit confirm strip (.pa-confirm, role=group)", "lines": [388], "leave": true, "note": "Inline confirm strip: the action swaps to \"Quit {label}?\" with Force quit and Cancel in place (`.pa-confirm`, `app.css:147`). Kept until the open question on inline confirm strips is answered." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**25 matching lines in 20 files** (standalone plugins 16 · app 2 · plugins 7), plus 13 listed by hand.

### `hand-made-modal` — 0 lines in 0 files

A hand-made modal layer. Becomes `Dialog` with `DialogContent`. The Tasks attachment preview is left to App parts to share (Image lightbox).

None left.

### `raw-radix-dialog` — 4 lines in 4 files

Radix dialog used directly. Becomes the shared `Dialog` parts; delete the plugin CSS for the box.

| File | Lines |
| --- | --- |
| [standalone-plugins/sentry/src/ui/project-setup.tsx](../../../standalone-plugins/sentry/src/ui/project-setup.tsx) | 3 |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | 16 |
| [standalone-plugins/skill-discovery/pack-explorer.tsx](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | 10 |
| [standalone-plugins/skill-discovery/pack-import-popover.tsx](../../../standalone-plugins/skill-discovery/pack-import-popover.tsx) | 2 |

### `restyled-dialog-content` — 9 lines in 7 files

`DialogContent` whose `className` changes motion, fill, border, shadow, radius or the close button. Keep width, padding and layout classes; delete the rest. `markdown-mermaid-diagram.tsx` waits for a close-button placement prop first.

| File | Lines |
| --- | --- |
| [apps/app/src/components/dialogs/ThreadGitActionDialog.tsx](../../../apps/app/src/components/dialogs/ThreadGitActionDialog.tsx) | 45 |
| [apps/app/src/components/ui/markdown-mermaid-diagram.tsx](../../../apps/app/src/components/ui/markdown-mermaid-diagram.tsx) | 954 |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | 1004, 1657 |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 1456 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 1331, 1473 |
| [plugins/team-chat/app/SearchModal.tsx](../../../plugins/team-chat/app/SearchModal.tsx) | 251 |
| [plugins/team-chat/app/ThreadPane.tsx](../../../plugins/team-chat/app/ThreadPane.tsx) | 430 |

### `state-machines-dialog-wrapper` — 12 lines in 9 files

Callers of the local State Machines `Dialog` wrapper. Confirmations become `ConfirmDeleteDialog`; forms use the shared `Dialog` parts.

| File | Lines |
| --- | --- |
| [standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx](../../../standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx) | 508, 534 |
| [standalone-plugins/state-machines/src/ui/editor/PublishDialog.tsx](../../../standalone-plugins/state-machines/src/ui/editor/PublishDialog.tsx) | 150 |
| [standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx) | 1510 |
| [standalone-plugins/state-machines/src/ui/instance/StartInstanceDialog.tsx](../../../standalone-plugins/state-machines/src/ui/instance/StartInstanceDialog.tsx) | 239 |
| [standalone-plugins/state-machines/src/ui/instance/UpgradeInstanceDialog.tsx](../../../standalone-plugins/state-machines/src/ui/instance/UpgradeInstanceDialog.tsx) | 308 |
| [standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx](../../../standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx) | 554 |
| [standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx](../../../standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx) | 212, 265 |
| [standalone-plugins/state-machines/src/ui/run/RunControls.tsx](../../../standalone-plugins/state-machines/src/ui/run/RunControls.tsx) | 139, 176 |
| [standalone-plugins/state-machines/src/ui/screens/Versions.tsx](../../../standalone-plugins/state-machines/src/ui/screens/Versions.tsx) | 473 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/state-machines/src/ui/primitives.tsx](../../../standalone-plugins/state-machines/src/ui/primitives.tsx) | `Dialog (241), Sheet (269)` | Delete the `Dialog` wrapper once its callers move. Drop `motionDurationMs={220}` from `Sheet`. |
| [plugins/omnyo-account/app.tsx](../../../plugins/omnyo-account/app.tsx) | `SignOutDialog (209)` | `ConfirmDeleteDialog` + `ConfirmDeleteDialogContent`, `confirmLabel="Sign out"`, `pending`. |
| [plugins/automations/app.tsx](../../../plugins/automations/app.tsx) | `DeleteAutomationDialog (549)` | `ConfirmDeleteDialog` + `ConfirmDeleteDialogContent`. |
| [plugins/connect/app.tsx](../../../plugins/connect/app.tsx) | `TurnOffDialog (1098)` | `ConfirmDeleteDialog` + `ConfirmDeleteDialogContent`. Its description bolds the host in a `<span>`: JSX works in `description`, but only a string gets the iOS native alert. |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | `remove DialogFrame (2322)` | "Remove …?" becomes `ConfirmDeleteDialog` + `ConfirmDeleteDialogContent`. |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | `DialogFrame (1162)` | Drop `hideCloseButton` and the hand-drawn `DialogClose`; use the built-in close button. |
| [plugins/account-pool/NativeClaudeProfiles.tsx](../../../plugins/account-pool/NativeClaudeProfiles.tsx) | `revoke confirmation (889)` | "Disable … and revoke it now?", "Remove … from the list?" or "Retire … from new chats?" with a hand-written Cancel. `ConfirmDeleteDialog` + `ConfirmDeleteDialogContent`: `intent="consequence"` for disable (its button is `destructive`), `intent="deliberate"` for remove and retire (their button is `default`). `pending` is required: track the `revoke` promise. |
| [apps/app/src/components/dialogs/ThreadArchiveDialog.tsx](../../../apps/app/src/components/dialogs/ThreadArchiveDialog.tsx) | `ThreadArchiveDialog (28)` | Deliberate confirmation built by hand (form with the submit focused, `INSTANT_CLOSE_CLASS_NAME`). `intent="deliberate"`, after the open question on undoable actions. |
| [standalone-plugins/tidy/app.tsx](../../../standalone-plugins/tidy/app.tsx) | `Archive N chats? (507)` | Deliberate confirmation. `ConfirmDeleteDialogContent intent="deliberate"`, after the open question on undoable actions. |
| [standalone-plugins/workspace-github/components/item-actions.tsx](../../../standalone-plugins/workspace-github/components/item-actions.tsx) | `close/reopen confirmation (486)` | "{verb} {noun} #N?" with a permission check. `ConfirmDeleteDialog` with `confirmDisabled` while checking; the error goes in `description`. |
| [apps/app/src/components/settings/MachineRenameDialog.tsx](../../../apps/app/src/components/settings/MachineRenameDialog.tsx) | `MachineRenameDialogContent (49)` | Already on `RenameDialog`. Add `useNameValidation` (it ignores an empty name today) and a Cancel button. |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | `rename-view / rename form (3399)` | "Rename view" and "Rename section" in `ProjectDrawer` with `autoFocus` and select-on-focus. Move to `RenameDialog` + `useNameValidation`; the other drawer forms stay. |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | `Rename item (509)` | "Rename item" in the `.sd-editor` form. Move to `RenameDialog` + `useNameValidation`. |

## Left alone on purpose

6 more sites match this family but stay as they are, for the reason in each rule, plus 3 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `composer-popup` — 1 elements in 1 files

The composer switches between a drawer and an anchored popup. Preserve the conditional dialog role and the inert exit state.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/ComposerPopupHost.tsx](../../../apps/app/src/components/promptbox/ComposerPopupHost.tsx) | 292 |

### `guide-surface` — 1 elements in 1 files

The guide renders a separate probe to measure its positioned card. Only the visible copy has a name, dialog role and Escape listener.

| File | Lines |
| --- | --- |
| [plugins/plugin-api-docs/src/surface-card.tsx](../../../plugins/plugin-api-docs/src/surface-card.tsx) | 127 |

### `annotation-dialog` — 1 lines in 1 files

Injected into the annotated page's shadow root, with its own focus and dismissal logic. An app portal cannot own this dialog.

| File | Lines |
| --- | --- |
| [plugins/agent-annotations/page-script.ts](../../../plugins/agent-annotations/page-script.ts) | 479 |

### `app-wide-overlays` — 3 elements in 3 files

Modal layers that are not dialogs: the blocking overlay (traps Tab itself and stays mounted, inert, to animate out), the shortcut editor anchored to the clicked row, the persistent phone panel sheet and the phone sidebar (drag to dismiss, `APP_OVERLAY_LAYER`), and the full-screen Canvas portalled to the body. `hand-made-modal` excludes these files.

| File | Lines |
| --- | --- |
| [apps/app/src/components/layout/BlockingOverlay.tsx](../../../apps/app/src/components/layout/BlockingOverlay.tsx) | 80 |
| [apps/app/src/components/secondary-panel/CompactSecondaryPanelShelf.tsx](../../../apps/app/src/components/secondary-panel/CompactSecondaryPanelShelf.tsx) | 476 |
| [apps/app/src/components/ui/sidebar.tsx](../../../apps/app/src/components/ui/sidebar.tsx) | 2554 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/settings/KeyboardSettingsSection.tsx](../../../apps/app/src/components/settings/KeyboardSettingsSection.tsx) | `Shortcut already used confirm strip (role=alert)`, lines 647 | Inline confirm strip: "Shortcut already used by … Replace it?" with Replace binding and Cancel in place. Kept until the open question on inline confirm strips is answered. |
| [standalone-plugins/canvas/components/sources.tsx](../../../standalone-plugins/canvas/components/sources.tsx) | `replace definition confirm strip (role=alert)`, lines 520 | Inline confirm strip: "Replace your edited definition with the … example?" with Replace definition and Keep editing in place. Kept until the open question on inline confirm strips is answered; Notices sends it here. |
| [standalone-plugins/project-actions/bar-view.tsx](../../../standalone-plugins/project-actions/bar-view.tsx) | `force quit confirm strip (.pa-confirm, role=group)`, lines 388 | Inline confirm strip: the action swaps to "Quit {label}?" with Force quit and Cancel in place (`.pa-confirm`, `app.css:147`). Kept until the open question on inline confirm strips is answered. |

<!-- inventory:end -->

## Open questions

- **Owner:** [`DESIGN.md`, Components](../../../DESIGN.md#components) says undoable actions take effect at once and record an `ActionHistory` entry, yet three undoable actions ask first: archiving a thread (`ThreadArchiveDialog.tsx:102`, "unarchived"), Tidy's "Archive N chats?" (`standalone-plugins/tidy/app.tsx:509`, "can be unarchived at any time") and State Machines' "Delete N states and N transitions?" (`DraftEditor.tsx:520`, "You can undo this." at `:548`). Should they keep a confirmation at all? **Until decided:** keep each confirmation and move it onto the shared parts as the recipe says.
- **Owner:** The Sentry project editor is a non-modal panel docked right (`style.css:613`, `modal={false}`) so the list stays usable. Make it a centred modal `Dialog`, or give `DialogContent` a docked placement? **Until decided:** leave both Sentry Radix dialogs (`project-setup.tsx:391`, `view.tsx:441`) and `.sentry-dialog` as they are.
- **Owner:** The nine inline confirm strips under Leave alone swap a row to "Delete? Cancel / Delete" (or Replace, or Force quit) in place. Keep them, or move them to `ConfirmDeleteDialog`? **Until decided:** keep them as they are.
