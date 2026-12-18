# Rename dialog

Rename something that has no name on screen to edit.

| | |
| --- | --- |
| Family | Dialogs and sheets |
| Modules | `rename-dialog` |
| App import | `import { RenameDialog, useNameValidation, useRenameDialogAutoFocus } from "@omnyo/shared-ui/rename-dialog";` |
| Plugin import | `import { RenameDialog, useNameValidation, useRenameDialogAutoFocus } from "@/components/ui/rename-dialog";` Standalone plugins in this repository import `@omnyo/shared-ui/rename-dialog` like the app. A plugin built outside this repository installs [`rename-dialog.json`](../../../packages/plugin-registry/r/rename-dialog.json) (pulls in `dialog`, `use-pointer-coarse` and `use-return-focus`) |
| Source | [`rename-dialog.tsx`](../../../packages/shared-ui/src/components/ui/rename-dialog.tsx), built on [`dialog.tsx`](../../../packages/shared-ui/src/components/ui/dialog.tsx) |
| Catalog | Components → Rename dialog (`components--rename-dialog--overview`), example [`rename-dialog.tsx`](../../../apps/app/.ladle/catalog/examples/rename-dialog.tsx), page [`rename-dialog.stories.tsx`](../../../apps/app/src/components/ui/rename-dialog.stories.tsx) |
| Tests | [`RenameDialog.test.tsx`](../../../apps/app/src/components/dialogs/RenameDialog.test.tsx) (focus returns to the opener; the app's `RenameDialogContent` and `ThreadGitActionDialogContent` have an explicit Cancel), [`NativePresentation.test.tsx`](../../../apps/app/src/components/dialogs/NativePresentation.test.tsx) (the app's iOS rename prompt). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

`RenameDialog` is only the shell: a [Dialog](dialog.md) that focuses and selects your name field when it opens with a mouse, and returns focus to where it was when it closes. You write the form inside it. `useNameValidation` trims the name and holds the error message.

The app has a ready body, `RenameDialogContent` and its iOS twin `NativeRenameDialogContent`, in `apps/app/src/components/dialogs/RenameDialogContent.tsx`. They are app only (see [app parts](../app-parts.md)); plugins write the body themselves, as in the example below.

## Use it for

- Renaming a thing whose name is not shown where the person acts: a project or thread from a menu (`apps/app/src/components/dialogs/ProjectRenameDialog.tsx`, `ThreadRenameDialog.tsx`), a machine from Settings (`apps/app/src/components/settings/MachineRenameDialog.tsx`).
- Naming a view, section or saved item from a menu in a plugin.

## Use something else when

| Situation | Use |
| --- | --- |
| The name is on screen, in a row or a header | [Inline rename](inline-rename.md) |
| You ask for more than a name (a path, a branch, options) | [Dialog](dialog.md) with your own form |
| Confirming a loss, not asking for input | [Confirmation](confirm-delete-dialog.md) |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `RenameDialog` | component | The shell: `Dialog` and `DialogContent` with the close button, focus on the field and focus return. Unlike `ConfirmDeleteDialog` it always keeps the close button; it takes no prop to hide it. |
| `useNameValidation` | hook: `({ emptyMessage, maxLength? }) => { validationMessage, validate, clearMessage }` | Trims and checks a name. `validate(value)` returns the trimmed name, or `null` after setting `validationMessage`. `clearMessage()` clears it. |
| `useRenameDialogAutoFocus` | hook: `() => { inputRef, handleOpenAutoFocus }` | The focus rule `RenameDialog` uses. `handleOpenAutoFocus` always calls `preventDefault()`, then, unless the pointer is coarse, focuses `inputRef.current` and selects its text. Pass it to a `DialogContent`'s `onOpenAutoFocus` when you build your own shell. No caller outside this module uses it. |

The props and argument interfaces are not exported.

## Props

`RenameDialog` passes nothing else through.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `open` | `boolean` | required | Shows the dialog. You own this state. |
| `onOpenChange` | `(open: boolean) => void` | required | Called with `false` by Esc, ⌘., the close button, a click on the backdrop, `DialogClose` and dragging the phone sheet down. |
| `shellClassName` | `string` | | Added to `DialogContent` (for example a width). On a phone `max-w-none` is forced after it. |
| `children` | `(inputRef: RefObject<HTMLInputElement \| null>) => ReactNode` | required | Renders your form. Attach `inputRef` to the name field or the shell cannot focus it. |

`useNameValidation` arguments:

| Argument | Type | Default | Effect |
| --- | --- | --- | --- |
| `emptyMessage` | `string` | required | Set as `validationMessage` when the trimmed name is empty. |
| `maxLength` | `{ limit: number; message: string }` | none | Set `message` when the trimmed name is longer than `limit`. Hoist the object (a module constant): `validate` is rebuilt whenever its identity changes. |

## Variants and sizes

None of its own. The frame is the [Dialog](dialog.md) frame.

| Part | Mouse and tablet | Phone (under 768 px) |
| --- | --- | --- |
| Frame | Centred, at most 512 px wide (`max-w-lg`), 24 px padding, 16 px gap, 16 px radius, `bg-surface-elevated`, `shadow-(--material-shadow-float)` | Bottom sheet, `px-4 pt-2 pb-4`, 16 px top corners, `bg-background` |
| Close button | 28 px square (`size-7`) at 12 px from the top right; 44 px (`size-11`) on any touch screen; 16 px `X` icon, `text-muted-foreground` | 8 px from the top, 12 px from the right |
| Title | `text-base` (15 px; 16 px on touch), `font-semibold`, with 24 px right padding to clear the close button | 16 px, with 36 px right padding on the header |
| Field and buttons | [Text field](text-field.md) and [Button](button.md) sizes | Same, by their coarse sizes |

## States

| State | How it looks | Driven by |
| --- | --- | --- |
| Open | Dialog fades and scales from 0.95 over 250 ms; a phone sheet slides up over 240 ms. With reduced motion both only fade | `open` |
| Closing | Fades and scales back to 0.95 over 150 ms with its last children | `open` false |
| Field focused | Field has focus with its text selected | Opening on a wide window when `usePointerCoarse()` is false |
| Nothing focused | Focus stays on the element that opened it, outside the dialog | Opening on a wide window with a coarse pointer (a tablet) |
| Error | Your message under the field | `validationMessage` not `null` |
| Busy | Nothing built in. Disable the field and buttons, as the app body does | Your `pending` |

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Return | In the field, submits your form. |
| Tab, Shift+Tab | Moves between the field, the buttons and the close button. Focus stays in the dialog. |
| Esc | Closes without renaming. |
| ⌘ and . (full stop) | Closes without renaming. |

- The frame is `role="dialog"`, named by your `DialogTitle` and described by your `DialogDescription`.
- Give the field a name: `aria-label="Thread name"` or a `<Label htmlFor>`.
- Mark an invalid field with `aria-invalid` and put the message in `role="alert"`, as the catalog example does.
- On close, focus returns to the element that had it before the dialog opened (`useReturnFocus`).

## Touch and phones

- With a coarse pointer the field is not focused on open, so the on-screen keyboard stays down until the person taps the field. On a tablet (coarse pointer, 768 px or wider) the shell prevents Radix's open focus and focuses nothing else, so focus stays on the opener behind the modal until the person taps.
- Below 768 px wide the dialog is a bottom sheet. The sheet drops `onOpenAutoFocus` (`stripRadixContentProps`), so the shell's `captureFocus` and field focus do not run there; the sheet panel takes focus and the sheet returns it on close itself. The catalog's Focus table does not mention phones.
- The close button grows to 44 px on touch.
- In the iOS app, the app's `NativeRenameDialogContent` shows a system prompt (`NativePresentation.prompt`). `RenameDialog` alone has no native prompt.
- The mobile app (`apps/mobile`) cannot use it.

## Rules

- Do attach `inputRef` to the field.
- Do run `validate` on submit and keep the dialog open when it returns `null`. Call `clearMessage` when the field changes.
- Do put Cancel (`DialogClose asChild` around an `outline` Button) before the submit button, and label the submit button with the verb and the thing: "Rename thread".
- Do give the field `autoCorrect="off"` and `spellCheck={false}`, as the app body does.
- Do disable the field and buttons while the rename is saving.
- Don't pass `autoFocus` to the field or select its text in `onFocus`: the shell does this, and skips it on touch.
- `shellClassName` may set the width. It must not change padding, radius, fill or shadow.

## Tokens it uses

Those of [Dialog](dialog.md): `surface-elevated`, `background`, `border`, `muted-foreground`, `state-hover`, `state-active`, `--material-shadow-float`, `rounded-2xl`, `text-base`, `text-sm`, `MODAL_CONTENT_MOTION`, `FOCUS_RING_CLASS` on the close button. Error text: `text-destructive-text`. See [Color](../foundations/color.md), [Elevation](../foundations/elevation.md), [Type](../foundations/type.md), [Motion](../foundations/motion.md) and [Focus](../foundations/focus.md).

## Hand-written versions to replace

Counts are from 17 December 2026 and leave out tests and stories. Family [`dialogs`](../migration/dialogs.md).

**A rename form in a drawer or panel.** A form headed "Rename …" outside `RenameDialog`, whose field selects itself with `autoFocus` and `onFocus={(event) => event.currentTarget.select()}`. Regex: `onFocus=\{\(?\w*\)?\s*=>\s*\w+\.(?:currentTarget|target)\.select\(\)`, or a `"Rename [a-z]+"` heading. 3 sites.

| Site | What it does |
| --- | --- |
| `standalone-plugins/canvas/components/project.tsx:3378` | `ProjectDrawer` form titled "Rename view" or "Rename section" (`:3399`, `:3401`); its input has `autoFocus` and selects on focus (`:3415`) |
| `standalone-plugins/skill-discovery/library-page.tsx:509` | "Rename item" in the `.sd-editor` form, with an `autoFocus` input |
| `apps/app/src/components/settings/MachineRenameDialog.tsx:31` | Uses the shell, but not `useNameValidation` (it trims and silently ignores an empty name), and has no Cancel |

Leave alone: in-place renames such as `plugins/tasks/views/manage/manage-panel.tsx:640` ("Rename folder" swaps the row to an Input); they belong to [Inline rename](inline-rename.md). `standalone-plugins/state-machines` strings like `"Rename machine"` are undo labels, not forms.

## Example

```tsx
import { Button } from "@omnyo/shared-ui/button";
import {
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { Input } from "@omnyo/shared-ui/input";
import { RenameDialog, useNameValidation } from "@omnyo/shared-ui/rename-dialog";

export function RenameViewDialog(props: {
  open: boolean;
  name: string;
  onOpenChange: (open: boolean) => void;
  onRename: (name: string) => void;
}) {
  const check = useNameValidation({ emptyMessage: "View name cannot be empty." });

  return (
    <RenameDialog open={props.open} onOpenChange={props.onOpenChange}>
      {(inputRef) => (
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            const name = check.validate(inputRef.current?.value ?? "");
            if (name === null) return;
            props.onRename(name);
            props.onOpenChange(false);
          }}
        >
          <DialogHeader>
            <DialogTitle>Rename view</DialogTitle>
            <DialogDescription>Choose a new name for this view.</DialogDescription>
          </DialogHeader>
          <Input
            ref={inputRef}
            aria-label="View name"
            aria-invalid={check.validationMessage !== null}
            defaultValue={props.name}
            autoCorrect="off"
            spellCheck={false}
            onChange={check.clearMessage}
          />
          {check.validationMessage === null ? null : (
            <p role="alert" className="text-sm text-destructive-text">
              {check.validationMessage}
            </p>
          )}
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">Cancel</Button>
            </DialogClose>
            <Button type="submit">Rename view</Button>
          </DialogFooter>
        </form>
      )}
    </RenameDialog>
  );
}
```

This is the model for a body. The catalog's example has `aria-invalid` and `role="alert"` but no Cancel; the app's `RenameDialogContent` has Cancel (`RenameDialog.test.tsx` requires it) but neither of the other two. Write all three, as here.

## Open questions

- The body (`RenameDialogContent`, `NativeRenameDialogContent`) lives in the app (`apps/app/src/components/dialogs/RenameDialogContent.tsx`), so every plugin writes its own form and none gets the iOS prompt. **Until decided:** app code uses `RenameDialogContent`; a plugin writes the form as the [Example](#example) does, and goes without the iOS prompt.
- On a tablet (coarse pointer, 768 px or wider) `handleOpenAutoFocus` prevents Radix's open focus and focuses nothing, so focus stays on the opener, which the modal hides from screen readers (inferred from Radix `FocusScope`); `ConfirmDeleteDialog` focuses its frame instead. **Until decided:** nothing to add in your code; don't add `autoFocus` to the field (see [Rules](#rules)).
