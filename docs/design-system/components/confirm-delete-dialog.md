# Confirmation

Confirm an action that cannot be undone.

| | |
| --- | --- |
| Family | Dialogs and sheets |
| Modules | `confirm-delete-dialog` |
| App import | `import { ConfirmDeleteDialog, ConfirmDeleteDialogContent } from "@omnyo/shared-ui/confirm-delete-dialog";` |
| Plugin import | `import { ConfirmDeleteDialog, ConfirmDeleteDialogContent } from "@/components/ui/confirm-delete-dialog";` Standalone plugins in this repository import `@omnyo/shared-ui/confirm-delete-dialog` like the app. A plugin built outside this repository installs [`confirm-delete-dialog.json`](../../../packages/plugin-registry/r/confirm-delete-dialog.json) (pulls in `button`, `dialog`, `icon`, `native-presentation-context` and `use-return-focus`) |
| Source | [`confirm-delete-dialog.tsx`](../../../packages/shared-ui/src/components/ui/confirm-delete-dialog.tsx), built on [`dialog.tsx`](../../../packages/shared-ui/src/components/ui/dialog.tsx) |
| Catalog | Components → Confirmation (`components--confirm-delete-dialog--overview`; the Ladle sidebar calls the stories file "Confirm delete dialog"), example [`confirm-delete-dialog.tsx`](../../../apps/app/.ladle/catalog/examples/confirm-delete-dialog.tsx), page [`confirm-delete-dialog.stories.tsx`](../../../apps/app/src/components/ui/confirm-delete-dialog.stories.tsx) |
| Tests | [`confirm-delete-dialog.test.tsx`](../../../apps/app/src/components/ui/confirm-delete-dialog.test.tsx) (focus returns to the opener, busy state, deliberate default, omitted intent is consequence, consequence has no default, an outside click does not dismiss), [`NativePresentation.test.tsx`](../../../apps/app/src/components/dialogs/NativePresentation.test.tsx) (iOS system alert, retry after a failure, unknown action, custom machine bodies). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

Two parts. `ConfirmDeleteDialog` is the shell: a [Dialog](dialog.md) with no close button that ignores clicks outside it. `ConfirmDeleteDialogContent` is the body: a title, a description, Cancel and one confirm button. On a phone the shell is a bottom sheet. In the iOS app a plain-text question becomes a system alert.

## Use it for

- Deleting, removing or ending something that cannot be undone: removing a project (`apps/app/src/components/dialogs/ProjectDeleteDialog.tsx`), deleting a thread (`ThreadDeleteDialog.tsx`), closing a terminal with a running process (`apps/app/src/components/thread/terminal/terminal-close-guard.tsx:117`), removing an attachment (`plugins/tasks/views/detail/attachments.tsx:364`).
- A second look at an action the person has already chosen and that reaches outside the app, with `intent="deliberate"`. No app code uses `deliberate` yet; the catalog's Deliberate story shows it.

## Use something else when

| Situation | Use |
| --- | --- |
| The action can be undone | No confirmation. DESIGN.md: "Undoable actions take effect immediately and record an `ActionHistory` entry." |
| You need input: a name, a path, options | [Dialog](dialog.md). For a new name, [Rename dialog](rename-dialog.md) or [Inline rename](inline-rename.md) |
| There are more than two choices (keep, discard, publish) | [Dialog](dialog.md) with your own `DialogFooter` |
| You only report a result | [Notice](notice.md) |
| You reach for the stock `AlertDialog` | This page. The catalog excludes `alert-dialog` with "Prefer Confirmation" (see [modules](../modules.md)) |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `ConfirmDeleteDialog` | component | The shell. Owns `open`, the sheet on phones, focus on open and return, and the iOS system alert. Renders its children only while `open` is true. |
| `ConfirmDeleteDialogContent` | component | The body: `DialogHeader` with `DialogTitle` and `DialogDescription`, then `DialogFooter` with Cancel and the confirm button. Use it only inside `ConfirmDeleteDialog`: with no native host above it, it renders just the header and footer, so inside a plain `Dialog` it draws on the web but never becomes the iOS alert. |

The props interfaces (`ConfirmDeleteDialogProps`, `ConfirmDeleteDialogContentProps`) are not exported.

## Props

`ConfirmDeleteDialog` passes nothing else through. `className` lands on `DialogContent`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `open` | `boolean` | required | Shows the dialog. You own this state; there is no trigger part. |
| `onOpenChange` | `(open: boolean) => void` | required | Called with `false` by Esc, ⌘., Cancel, and dragging the phone sheet down. Not called by a click outside. |
| `modal` | `boolean` | `true` | Passed to the Radix `Dialog` root. |
| `className` | `string` | | Added to `DialogContent`. Callers use `max-w-sm` (384 px) for short questions. On a phone `max-w-none` is forced after it. |
| `nativePresentation` | `boolean` | on | `false` always draws the web dialog, even in the iOS app. Pass it when your children are not a single `ConfirmDeleteDialogContent` (`apps/app/src/components/machines/MachineRemoveDialog.tsx:86`, `apps/app/src/components/machines/OldServerCopySection.tsx:63`). |
| `children` | `ReactNode` | required | Usually one `ConfirmDeleteDialogContent`. |

`ConfirmDeleteDialogContent` passes nothing else through.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `title` | `string` | required | The question, in `DialogTitle`: "Remove project?" |
| `description` | `ReactNode` | required | What will be lost, in `DialogDescription`, which is a `<p>`. Use inline elements only. A non-string turns off the iOS system alert. |
| `confirmLabel` | `string` | required | The action's name on the confirm button: "Remove project", never "OK". |
| `pending` | `boolean` | required | Disables both buttons, sets `aria-busy` on the confirm button and puts a spinning `Spinner` icon before its label. |
| `confirmDisabled` | `boolean` | `false` | Disables only the confirm button, for example until a blocker clears (`ThreadDeleteDialog.tsx`). |
| `intent` | `"deliberate" \| "consequence"` | `"consequence"` | `consequence`: the confirm button is `destructive` and nothing in the footer takes focus, so a stray Return cannot confirm. `deliberate`: the confirm button is `default`, gets `data-confirm-default` and `autoFocus`, and Return confirms. |
| `size` | `ButtonProps["size"]` | Button's `default` | One [Button](button.md) size for both buttons. The tasks plugin uses `"sm"`. |
| `onConfirm` | `() => void` | required | Runs on the confirm button. It does not close the web dialog: set `pending`, do the work, then close with your `open` state. The iOS system alert closes itself first, then calls it. |
| `onCancel` | `() => void` | | Runs on Cancel only: the web Cancel button, the iOS alert's Cancel, and Cancel in the native fallback. Esc, ⌘. and the sheet drag call `onOpenChange(false)` and not this. |

## Variants and sizes

`intent` is the only variant.

| Part | Mouse and tablet | Phone (under 768 px) |
| --- | --- | --- |
| Frame | Centred, `w-[calc(100vw-2rem)]`, at most 512 px (`max-w-lg`) or your `className`, at most `100dvh` minus 32 px tall, scrolls past that | Bottom sheet, full width, at most 92 % of the screen height minus the keyboard |
| Padding, gap | 24 px (`p-6`), 16 px between header and footer (`gap-4`) | 16 px sides, 8 px top, 16 px bottom (`px-4 pt-2 pb-4`), below a 32 px drag-handle strip |
| Radius | 16 px (`rounded-2xl`) | 16 px on the top corners (`rounded-t-2xl`) |
| Fill and edge | `bg-surface-elevated`, `shadow-(--material-shadow-float)`; a 1 px `border` only in forced colours | `bg-background`, 1 px `border` |
| Backdrop | `bg-black/25`, dark `bg-black/45` | `bg-black/40` |
| Title | `text-base` (15 px; 16 px on any touch screen), `font-semibold`, `leading-none` | 16 px |
| Description | `text-sm` (13 px), `text-muted-foreground` | 15 px |
| Buttons | Button `default`: 28 px with a mouse, 36 px on touch. `size="sm"`: 24 px, 32 px on touch | Same, by Button's coarse sizes |
| Footer | Row, right-aligned, 8 px gap, from 640 px wide (`sm:flex-row sm:justify-end`) | Stacked with the confirm button on top below 640 px (`flex-col-reverse gap-2`) |

## States

| State | How it looks | Driven by |
| --- | --- | --- |
| Open | Dialog scales from 0.95 and fades in over `--motion-duration-base` (250 ms); the backdrop fades. On a phone the sheet slides up over `--motion-duration-sheet` (240 ms) on `--motion-ease-sheet`, and fades instead under reduced motion | `open` |
| Closing | Fades and scales back to 0.95 over `--motion-duration-fast` (150 ms), keeping its last children until the exit ends | `DialogContent` retains them |
| Consequence | Red `destructive` confirm button; focus on the dialog frame | `intent` omitted or `"consequence"` |
| Deliberate | Filled `default` confirm button with focus | `intent="deliberate"` |
| Busy | Both buttons at 50 % and inert, spinner before the label, `aria-busy="true"` | `pending` |
| Confirm held back | Confirm button at 50 % and inert; Cancel works | `confirmDisabled` |
| Native fallback | "The native confirmation could not be opened." with an `outline` Cancel and a `default` Retry, both at the default Button size | The iOS alert failed |

Hover, pressed and focus come from [Button](button.md). With reduced motion the dialog and backdrop only fade (`theme.css` swaps the enter and exit keyframes for opacity), and the phone sheet crossfades over 150 ms.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab, Shift+Tab | Moves between Cancel and the confirm button. Focus stays in the dialog. |
| Return or Space | Presses the focused button. With `consequence` nothing is focused at first, so Return does nothing. |
| Esc | Closes without confirming. It also works while `pending` is true, on purpose (the catalog's Pending note); the work keeps running after the dialog is gone. |
| ⌘ and . (full stop) | Closes without confirming (`onDialogKeyDown` in `dialog.tsx`: Meta plus "." and no other modifier). |

- The frame is a Radix `role="dialog"` named by the title and described by the description. The phone sheet is `role="dialog"` with `aria-modal` and the same names.
- On open the shell saves the focused element and focuses `button[data-confirm-default]:not(:disabled)` or else the frame. On close it returns focus to the saved element (`useReturnFocus`).
- You supply no labels: the title and the button text are the names.

## Touch and phones

- Below 768 px wide the dialog is a bottom sheet (`ResponsiveDrawerShell`). A tap on the backdrop does not close it, because the shell's `onPointerDownOutside` veto reaches the sheet. Dragging the handle down a quarter of the sheet's height, or faster than 450 px/s, closes it.
- On a phone the sheet strips `onOpenAutoFocus` (`responsive-overlay.tsx:267`), so the deliberate button does not take focus there and the shell's `captureFocus` does not run; the sheet panel takes focus and the sheet returns it on close itself. The catalog's Deliberate note does not say this.
- In the iOS app (`NativePresentationProvider` with the `confirm-prompt` capability) a body with a string `description`, `pending` false and `confirmDisabled` false shows a system alert with Cancel and the confirm label (destructive style for `consequence`). Anything else draws this dialog.
- Buttons grow to 36 px on touch.
- The mobile app (`apps/mobile`) cannot use it.

## Rules

- Do name the action on the button and say what will be lost in the description.
- Do keep Cancel first and the confirm verb last. The component orders them; do not build your own footer.
- Do keep the dialog open while the work runs: set `pending`, then close it when the work ends. Show a failure in the description or a [Notice](notice.md), not by closing.
- Do write `onConfirm` so it also works when the dialog is already closed. Esc and ⌘. close it while `pending`, and the iOS system alert closes itself before it calls `onConfirm` (`confirm-delete-dialog.tsx:221-224`). When the dialog is gone by the time the work fails, report the failure with a toast, as `usePluginRemoval.tsx:58` does.
- Do mount the shell outside the component that triggers it, with the target in state: `open={target !== null}` (`ProjectDeleteDialog.tsx`). `useDialogState<T>()` from `@omnyo/shared-ui/use-dialog-state` holds `target`, `isOpen`, `onOpen`, `onClose`, `onOpenChange` and `setTarget`.
- Do pass `nativePresentation={false}` when the shell holds anything but one `ConfirmDeleteDialogContent`.
- Don't use `intent="deliberate"` for loss of data.
- Don't confirm undoable actions.
- `className` may set the width (`max-w-sm`). It must not change padding, radius, fill, shadow or the backdrop.

## Tokens it uses

Colour: `surface-elevated`, `background`, `border`, `muted-foreground`; through [Button](button.md), `destructive` and `destructive-foreground` (consequence), `control-primary`, `control-primary-foreground` and `control-primary-hover` (deliberate), `surface-raised`, `border` and `state-hover` (the `outline` Cancel). Shadow: `--material-shadow-float`. Shape: `rounded-2xl` (16 px). Type: `text-base`, `text-sm`. Motion: `MODAL_OVERLAY_MOTION`, `MODAL_CONTENT_MOTION`, `--motion-duration-base`, `--motion-duration-sheet`, `--motion-ease-sheet`. See [Color](../foundations/color.md), [Elevation](../foundations/elevation.md), [Size and shape](../foundations/size-and-shape.md), [Type](../foundations/type.md), [Motion](../foundations/motion.md), [Layers](../foundations/layers.md), [Focus](../foundations/focus.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

Counts are from 17 December 2026 and leave out tests and stories. Family [`dialogs`](../migration/dialogs.md).

**A Dialog with a destructive button.** `<Dialog>` with `DialogTitle` ending in "?" and a `<Button variant="destructive">` in a hand-built `DialogFooter`. Most have their own Cancel, no `pending` spinner and no focus rules. Regex: `<Button\b[^>]*variant="destructive"` inside a file that also matches `<DialogContent\b`. It finds 6 matches in 5 files: the 4 sites below, plus the trigger that opens `DeleteAutomationDialog` (`plugins/automations/app.tsx:1156`) and the inline strip at `plugins/team-chat/app/ChannelTimeline.tsx:589` (below).

| Site | What it does |
| --- | --- |
| `plugins/omnyo-account/app.tsx:209` (`SignOutDialog`, content at `:222`) | Sign out |
| `plugins/connect/app.tsx:1098` (`TurnOffDialog`) | Turn off remote access |
| `plugins/automations/app.tsx:549` (`DeleteAutomationDialog`) | Delete an automation |
| `plugins/account-pool/app.tsx:2322` | "Remove …?" in the plugin's own `DialogFrame` (`:1162`), which draws its own focus ring on its close button |

**The State Machines `Dialog` primitive.** `standalone-plugins/state-machines/src/ui/primitives.tsx:241` wraps Dialog (`title`, `children`, `footer`, `wide`); its callers put a `ghost` Cancel and the action in `footer`. 8 confirmations use it: `inspector/StateInspector.tsx:1510`, `editor/DraftEditor.tsx:494`, `:520`, `run/RunControls.tsx:139`, `:176`, `run/ActiveWork.tsx:206`, `:259`, `screens/Versions.tsx:473`. `DraftEditor.tsx:520` says "You can undo this.", so it may need no confirmation at all.

**Hand-built deliberate confirmations.** A Dialog whose title is a question and whose confirm button is `default`. 5 sites: `apps/app/src/components/dialogs/ThreadArchiveDialog.tsx:94` ("Archive thread?"), `apps/app/src/components/thread/terminal/TerminalLinkOpenDialog.tsx:29` ("Open terminal link?"), `standalone-plugins/tidy/app.tsx:507` ("Archive N chats?"), `standalone-plugins/workspace-github/components/item-actions.tsx:298` ("Merge pull request #N?") and `:486`.

**Inline confirm strips.** A row that swaps to "Delete? Cancel / Delete" in place. 6 sites: `plugins/storage-retention/app.tsx:797`, `plugins/storage-retention/managed-panel.tsx:815`, `plugins/storage-retention/src/worktrees/app.tsx:1341` (`.wt-confirm`), `standalone-plugins/skill-discovery/skill-inspector.tsx:441`, `plugins/memory/app.tsx:229`, `plugins/team-chat/app/ChannelTimeline.tsx:586`. Whether these move is an open question.

Leave alone: `plugins/theme-preview/specimens.tsx:818` (a specimen), `plugins/tasks/views/work/publication.tsx:1008` (three choices), `MachineRemoveDialog.tsx` and `OldServerCopySection.tsx` (the shell with a custom body and `nativePresentation={false}`, which is correct), and `standalone-plugins/skill-discovery/pack-import-popover.tsx:321` (a form dialog).

## Example

```tsx
import { useState } from "react";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";

export function RemoveProjectDialog(props: {
  project: { id: string; name: string } | null;
  onClose: () => void;
  remove: (id: string) => Promise<void>;
}) {
  const [isPending, setIsPending] = useState(false);
  const { project } = props;

  return (
    <ConfirmDeleteDialog
      open={project !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      {project === null ? null : (
        <ConfirmDeleteDialogContent
          title="Remove project?"
          description={`Remove "${project.name}" and all of its threads? This cannot be undone.`}
          confirmLabel="Remove project"
          pending={isPending}
          onConfirm={async () => {
            setIsPending(true);
            try {
              await props.remove(project.id);
              props.onClose();
            } finally {
              setIsPending(false);
            }
          }}
        />
      )}
    </ConfirmDeleteDialog>
  );
}
```

## Open questions

- There are two ways to confirm a row delete: this dialog and six inline strips that swap the row to "Delete? Cancel / Delete" in place (listed under [Hand-written versions to replace](#hand-written-versions-to-replace)). **Until decided:** leave the six strips as they are, as [migration/dialogs.md](../migration/dialogs.md) does, and use this dialog for every new confirmation.
- Some confirmations guard actions that can be undone: `ThreadArchiveDialog.tsx:94` ("Archive thread?"), Tidy's "Archive N chats?" (`standalone-plugins/tidy/app.tsx:507`) and State Machines `DraftEditor.tsx:520` ("You can undo this."), while DESIGN.md says undoable actions take effect at once. **Until decided:** keep those confirmations as they are and don't move them onto this dialog; give new undoable actions no confirmation.
