# Inline rename

Rename something where its name is shown.

| | |
| --- | --- |
| Family | Fields |
| Modules | `inline-rename`, `inline-rename-editor` |
| App import | `import { useInlineRename, useRenameController } from "@omnyo/shared-ui/inline-rename";` and `import { InlineRenameEditor } from "@omnyo/shared-ui/inline-rename-editor";` |
| Plugin import | `import { useInlineRename, useRenameController } from "@/components/ui/inline-rename";` and `import { InlineRenameEditor } from "@/components/ui/inline-rename-editor";` Standalone plugins install [`inline-rename.json`](../../../packages/plugin-registry/r/inline-rename.json) (no dependencies) and [`inline-rename-editor.json`](../../../packages/plugin-registry/r/inline-rename-editor.json) (needs `@omnyo/coarse-pointer-sizing`, `@omnyo/icon`, `@omnyo/inline-rename`, `@omnyo/sidebar-row-classes`, `@omnyo/utils`). Standalone plugins inside this repo list `@omnyo/shared-ui` as a workspace dependency and import `@omnyo/shared-ui/inline-rename` like the app. |
| Source | [`inline-rename.tsx`](../../../packages/shared-ui/src/components/ui/inline-rename.tsx) (state and hooks), [`inline-rename-editor.tsx`](../../../packages/shared-ui/src/components/ui/inline-rename-editor.tsx) (the field) |
| Catalog | Components → Inline rename (`components--inline-rename--overview`), example [`inline-rename.tsx`](../../../apps/app/.ladle/catalog/examples/inline-rename.tsx), page [`inline-rename.stories.tsx`](../../../apps/app/src/components/ui/inline-rename.stories.tsx) |
| Tests | [`inline-rename.test.tsx`](../../../apps/app/src/components/ui/inline-rename.test.tsx) (opens and saves on a touch screen; focus goes back to the opener after Return and after Esc). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts). |

## Use it for

- Renaming something whose name is already on screen, such as a chat title in a header. The app's use is the thread header ([`ThreadDetailHeader.tsx:131`](../../../apps/app/src/views/thread-detail/ThreadDetailHeader.tsx), through [`SidebarInlineRename.tsx`](../../../apps/app/src/components/sidebar/SidebarInlineRename.tsx)).
- A row or title that should turn into a field in place, then back into text.

## Use something else when

- The name is not on screen to click, or the header is a narrow phone header with no room to type: [Rename dialog](rename-dialog.md). The thread header opens the dialog on a compact viewport or a coarse pointer.
- The name is one field in a form with other fields and a Save button: [Text field](text-field.md).

## Exports

From `inline-rename`:

| Export | Kind | Purpose |
| --- | --- | --- |
| `useInlineRename` | Hook | `(args: InlineRenameArgs, { controller, Editor, fitEditorToContent? })` → `{ editor, isEditing, startEditing }`. Ties one name on screen to a controller. |
| `useRenameController` | Hook | `(options?: UseRenameControllerOptions)` → `{ session, start, save, cancel, change }`. Holds at most one open rename. Share one controller between rows so opening a second rename saves the first. |
| `RenameController` | Type | The return type of `useRenameController`. |
| `InlineRenameArgs` | Type | What to rename and how to save it. See below. |
| `RenameSession` | Type | `InlineRenameArgs` plus `ownerKey: string`, `draft: string`, `pending: Promise<boolean> \| null`, `error: string \| null`, `cannotRetry: boolean`. |
| `UseRenameControllerOptions` | Type | `{ optimistic?, onSaveError? }`. See below. |
| `InlineRenameEditorProps` | Type | `{ session: RenameSession; controller: RenameController; fitContent?: boolean }`. The props an `Editor` receives. |
| `renameError` | Function | `(error: unknown, kind)` → `{ error: string; cannotRetry: boolean }`. Turns a thrown error into the message under the field. |

From `inline-rename-editor`:

| Export | Kind | Purpose |
| --- | --- | --- |
| `InlineRenameEditor` | Component | The field, the "Saving name" status, the clear button and the error bubble. Pass it as `Editor`. |

## Props

### `InlineRenameArgs` (first argument of `useInlineRename`)

| Field | Type | Default | Effect |
| --- | --- | --- | --- |
| `kind` | `"thread" \| "project" \| "section" \| "environment" \| "machine"` | required | What is renamed. `"section"` turns a 409 into the "already exists" message. |
| `id` | `string` | required | The item's id. If `kind` or `id` changes while open, the rename is cancelled. |
| `name` | `string` | required | The current name. The field starts with it, selected. |
| `label` | `string` | required | The field's accessible name (`aria-label`), such as "Chat name". |
| `onSave` | `(name: string) => Promise<unknown>` | required | Called with the trimmed name. A rejection shows an error (see [States](#states)). |
| `maxLength` | `number` | none | Checked on save: "Name must be N characters or fewer." The field does not stop typing at it. |
| `placeholder` | `string` | none | The field's placeholder. |
| `onClear` | `() => Promise<unknown>` | none | Lets the name go back to an automatic one. Shows the clear button when `name` is not empty, and saving an empty field clears instead of erroring. |
| `ownerKey` | `string` | a `useId()` value | Tells two places that show the same item apart, so only the one that was clicked opens. |

### Second argument of `useInlineRename`

| Field | Type | Default | Effect |
| --- | --- | --- | --- |
| `controller` | `RenameController` | required | From `useRenameController`. |
| `Editor` | `ComponentType<InlineRenameEditorProps>` | required | Pass `InlineRenameEditor`. The app passes a lazily loaded copy of it. |
| `fitEditorToContent` | `boolean` | `false` | `false`: the field fills the space beside it. `true`: it is as wide as its text (`field-sizing-content`), for a title that sits next to other items. |

### `useInlineRename` returns

| Field | Type | Meaning |
| --- | --- | --- |
| `editor` | `ReactNode` | The editor while this item is being renamed, else `null`. Render it in place of the name. |
| `isEditing` | `boolean` | True while this item, from this `ownerKey`, is being renamed. |
| `startEditing` | `() => void` | Opens the rename. If another rename is open on the same controller, it is saved first; if that save fails, this one does not open. |

### `UseRenameControllerOptions`

| Field | Type | Default | Effect |
| --- | --- | --- | --- |
| `optimistic` | `boolean` | `false` | `true` closes the editor as soon as a save starts (Return, Tab or a click away) and saves in the background. The app's `useSidebarRename` ([`SidebarInlineRename.tsx`](../../../apps/app/src/components/sidebar/SidebarInlineRename.tsx)) uses this, with `fitEditorToContent: true` and a lazily loaded editor. |
| `onSaveError` | `(error: unknown, info: { kind; id: string; value: string }) => void` | none | Called when an optimistic save fails, since no editor is left to show it. Never called without `optimistic`. |

### `useRenameController` returns

| Field | Meaning |
| --- | --- |
| `session` | The open `RenameSession`, or `null`. |
| `start(args)` | Opens a session for `args` (with `ownerKey`). Used by `startEditing`. |
| `save(clear?)` | Saves the draft and resolves `true` when the editor closed. Resolves `false` with no session, on a check error, when `cannotRetry`, on `save(true)` with no `onClear`, or on a failed save. Returns the same promise while saving. |
| `cancel()` | Closes without saving. Does nothing while saving. |
| `change(draft)` | Sets the draft and clears both `error` and `cannotRetry`. Does nothing while saving. (The editor's field is read-only while `cannotRetry`, so typing cannot reach it there.) |

### What `save` does

1. Returns the running save if one is pending, and `false` if `cannotRetry` is set.
2. Trims the draft.
3. Clears the name instead of saving if `save(true)` was called, or if the draft is empty and `onClear` exists.
4. Refuses an empty name ("Name cannot be empty.") or one over `maxLength` ("Name must be N characters or fewer."; a `maxLength` of `0` is ignored).
5. Closes with nothing to save if the trimmed name equals the trimmed current `name`, or if clearing a name that is already empty.
6. Resolves `false` if asked to clear with no `onClear`.
7. With `optimistic`, closes and calls `onSave` or `onClear` in the background. A rejection, or a synchronous throw, goes to `onSaveError`.
8. Otherwise keeps the editor open and read-only while saving, then closes, or shows the error from `renameError`.

`renameError` maps errors that carry a numeric `status` or a string `code`:

| Condition | Message | Can try again |
| --- | --- | --- |
| `code` is `"section_name_conflict"`, or `kind` is `"section"` and `status` is 409 | "A section with this name already exists." | Yes |
| `status` 404 or 410 | "This item no longer exists." | No: the field turns read-only |
| `status` 401 or 403 | "You do not have permission to rename this item." | No |
| Anything else | "Could not save the name. Try again." | Yes |

## Variants and sizes

There is one look. The field takes the font of the text it replaces (`[font:inherit]`), so it matches the name's size and weight.

| Part | Classes | Size |
| --- | --- | --- |
| Group | `<span>`, `relative z-50 flex min-w-0 flex-1 items-center gap-1` | Fills the row; 4 px gap |
| Field | `-mx-1 px-1 py-0 rounded-sm bg-background dark:bg-popover`, inset 1 px ink 22% shadow | 4 px corners; 4 px side padding pulled back by `-mx-1`, so the text does not move; height is the inherited line height |
| Field width | `min-w-0 flex-1`; with `fitContent`, `field-sizing-content` | Fills the space, or fits the text |
| Clear button | `SIDEBAR_CONTROL_BUTTON_CLASS` (`rounded-md`, no padding, `outline-none`) plus `inline-flex items-center justify-center disabled:opacity-50`, with a RotateCcw icon (`COARSE_POINTER_ICON_SIZE_CLASS`) | 28 px (`h-7 w-7`), 36 px on a phone with a coarse pointer (`max-md:pointer-coarse`); 6 px corners; icon 16 px, 20 px on a phone |
| Error bubble | `absolute left-0 top-full z-50 mt-1 w-full min-w-40 rounded-lg bg-(--material-raised) px-2 py-1 text-xs text-destructive-text shadow-(--material-shadow-raised) whitespace-normal` | Under the group, 4 px gap, as wide as the group and at least 160 px, 8 px corners, 8 px side and 4 px top and bottom padding, 12 px text that wraps |

On any coarse pointer the theme sets every text input to at least 16 px (`font-size: max(1rem, var(--text-base))` in [`theme.css`](../../../apps/app/src/components/ui/theme.css)), so the field's text can be larger than the name it replaces.

## States

| State | How it looks | What drives it |
| --- | --- | --- |
| Closed | The caller's own text | `isEditing` false |
| Open | The field, with the whole name selected on the next frame | `startEditing()` |
| Focus | 2 px outline in `--ring` at 60%, no offset, only for keyboard focus | `:focus-visible` on the field |
| Saving | The field shimmers (`animate-shine`; 60% opacity with Reduce Motion), is read-only, the clear button is disabled, the group has `aria-busy="true"`, and a hidden "Saving name" status is announced | `session.pending` (not with `optimistic`) |
| Error | `aria-invalid="true"` on the field, and the message in a raised bubble under it, linked with `aria-describedby` and announced (`role="alert"`) | `session.error` |
| Cannot try again | The field is read-only and the clear button disabled (50% opacity). Only Esc closes it; Tab or a click elsewhere leaves it open with the message. | `session.cannotRetry` |
| Can go back to the automatic name | Clear button "Clear custom name" beside the field | `onClear` set and `name` not empty |
| Long name | Scrolls inside the field; never wraps | |
| Disabled | None. Do not call `startEditing` when renaming is not allowed. | |

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Return (in the field) | Saves. When the editor closes, focus goes back to where the rename started. |
| Esc | Closes and keeps the old name, and gives focus back. Does nothing while saving. |
| Tab, or a click elsewhere | Saves without moving focus back, unless focus moves to the clear button. A blur before the field has been focused is ignored. |
| Return or Space on the clear button | Clears the custom name. Focus goes back only after keyboard activation, not after a click. |

- Return and Esc are ignored while an input method is composing text.
- The editor stops key, click, double-click, pointer, context-menu and drag events from reaching the row around it, so row shortcuts and row clicks do not fire while typing.
- Focus goes back to the element with `data-sidebar-rename-anchor` inside the closest `data-sidebar-rename-row`, else to the element that had focus when the editor opened. No component sets either attribute today (the theme and `sidebar-row-classes.ts:78` only style them), so in practice focus always goes back to the opener. Keep the opener mounted (hide it with `invisible`, as the example does) so it can take focus back.
- The field is a text box named by `label`. It has `autoCapitalize="sentences"`, `autoCorrect="off"` and `spellCheck={false}`.

## Touch and phones

- It works with touch: tapping a Rename button opens it, as the test checks.
- The thread header opens the [Rename dialog](rename-dialog.md) instead on a compact viewport or any coarse pointer, because the header has no room. Do the same where the name sits in a narrow header.
- The clear button grows to 36 px and its icon to 20 px on a phone with a coarse pointer.
- Give each name a Rename button or menu item, so touch can open it; a double-click is not enough.

## Rules

- Do share one `useRenameController` between all the names in a list, so only one is open at a time.
- Do give every item a clear `label`, such as "Chat name" or "Project name".
- Do open it from a Rename button or menu item. A double-click on the name can be a second way in.
- Do use `optimistic` with `onSaveError` when the list updates at once and a failure can be shown as a toast.
- Don't render your own `<input>` and Save and Cancel buttons for a name on screen.
- Don't use it for kinds outside its `kind` union, and don't borrow another kind (see [Open questions](#open-questions)).

## Tokens it uses

| Token | Utility | Light | Dark | Use |
| --- | --- | --- | --- | --- |
| `--background` | `bg-background` | `--canvas` | (replaced by `--popover`) | Field fill in light |
| `--popover` | `dark:bg-popover` | `--canvas` | ink 7% in canvas | Field fill in dark |
| `--ink` | inset shadow at 22% | | | Field edge |
| `--ring` | `focus-visible:outline-ring/60` | `--primary` | `--primary` | Field focus outline |
| `--material-raised` | `bg-(--material-raised)` | popover 92% over transparent | popover 94% over transparent | Error bubble. Reduced transparency and increased contrast make it solid `--popover`. |
| `--material-shadow-raised` | `shadow-(--material-shadow-raised)` | 0.5 px inset `--material-line` edge, 0.5 px inset `--material-highlight` top, `0 10px 28px -8px` `--material-shadow` | same | Error bubble shadow |
| `--destructive-text` | `text-destructive-text` | `oklch(0.45 0.19 25.8625)` | `oklch(0.68 0.15 22)` | Error text |
| `--subtle-foreground`, `--muted-foreground` | `SIDEBAR_CONTROL_TONE_CLASS` | | | Clear button icon, and on hover |
| `--state-hover`, `--state-active` | `hover:bg-state-hover active:bg-state-active` | ink 5.9%, 11.8% | ink 13.8%, 22.5% | Clear button fills |

See [Color](../foundations/color.md), [Focus](../foundations/focus.md), [Elevation](../foundations/elevation.md) and [Motion](../foundations/motion.md).

## Hand-written versions to replace

Migration family: [`inline-renames`](../migration/inline-renames.md). Recognise one by `useInlineTextEdit|dispatchRename|setRenameName|setRenaming\(true\)`, or an `<input autoFocus>` that replaces a title and saves on Enter and blur.

| Where | What it is | Move to |
| --- | --- | --- |
| [`standalone-plugins/chat-topics/components/title-edit.tsx:26`](../../../standalone-plugins/chat-topics/components/title-edit.tsx) | `useInlineTextEdit` and `useInlineTitleEdit`, a full copy with its own state machine and errors. Used at [`app.tsx:359`](../../../standalone-plugins/chat-topics/app.tsx), [`feed.tsx:725`, `1106`, `1393`](../../../standalone-plugins/chat-topics/components/feed.tsx), [`chat-group-row.tsx:38`](../../../standalone-plugins/chat-topics/components/chat-group-row.tsx) and [`project-items.tsx:243`](../../../standalone-plugins/chat-topics/components/project-items.tsx). | `useInlineRename` with one shared controller; chat titles use `kind: "thread"`. Group names have no `kind`. |
| [`standalone-plugins/branch-tree/app.tsx:316`](../../../standalone-plugins/branch-tree/app.tsx) | `dispatchRename` reducer and a 27 px `<input autoFocus>` with a `border-ring` border, `text-xs`, saving on blur | `useInlineRename` with `kind: "thread"` |
| [`standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx:276`](../../../standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx) | `setRenameName` and an `.stm-title-input` for the machine title | `useInlineRename`; a state machine has no `kind` |
| [`plugins/tasks/views/manage/manage-panel.tsx:660`](../../../plugins/tasks/views/manage/manage-panel.tsx) | Folder rename from a context menu: `<Input>` with Save and Cancel buttons | `useInlineRename`; a folder has no `kind` |

## Example

```tsx
import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import {
  useInlineRename,
  useRenameController,
} from "@omnyo/shared-ui/inline-rename";
import { InlineRenameEditor } from "@omnyo/shared-ui/inline-rename-editor";

export function ChatTitle() {
  const [name, setName] = useState("Fix the flaky auth test");
  const controller = useRenameController();

  const { editor, isEditing, startEditing } = useInlineRename(
    {
      kind: "thread",
      id: "chat-1",
      name,
      label: "Chat name",
      onSave: async (next) => setName(next),
    },
    { controller, Editor: InlineRenameEditor },
  );

  return (
    <div className="flex h-9 w-72 items-center gap-2 rounded-lg border border-border px-3 text-sm">
      {isEditing ? (
        editor
      ) : (
        <span className="min-w-0 flex-1 truncate" onDoubleClick={startEditing}>
          {name}
        </span>
      )}
      {/* Stays mounted, so Return and Esc can give it the focus back. */}
      <Button
        variant="ghost"
        size="xs"
        className={isEditing ? "invisible" : undefined}
        onClick={startEditing}
      >
        Rename
      </Button>
    </div>
  );
}
```

In a plugin, import from `@/components/ui/inline-rename` and `@/components/ui/inline-rename-editor`.

## Open questions

- `kind` allows only thread, project, section, environment and machine (`inline-rename.tsx:11`), but plugins rename folders, chat groups and state machines. **Until decided:** leave those renames as they are and don't borrow another kind; [migration/inline-renames.md](../migration/inline-renames.md) widens `kind` first, in its own commit.
- The field draws its own focus outline (`outline-ring/60`, no offset; `inline-rename-editor.tsx:124`) instead of `FOCUS_RING_CLASS` or `FIELD_FOCUS_RING_CLASS`. **Until decided:** use the editor as it is; don't restyle its ring through `className`.
- The clear button uses `SIDEBAR_CONTROL_BUTTON_CLASS` (`inline-rename-editor.tsx:151`), which has `outline-none` and no focus-visible style, so keyboard focus on it is not drawn. **Until decided:** nothing to change in your code; don't add a ring to it from outside.
- After a 404, 410, 401 or 403 the field is read-only and a blur does not close it (`save` returns `false` while `cannotRetry`), so the editor stays open, unfocused, until Esc. **Until decided:** leave it; don't close the editor yourself on blur.
