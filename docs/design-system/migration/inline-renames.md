# Inline renames

Hand-built renames that turn a name on screen into a field (a plugin copy of the shared hook, a reducer with a raw input, a title button that swaps to an input, an `Input` with Save and Cancel) move onto the shared inline rename. Target: [Inline rename](../components/inline-rename.md).

`useInlineRename` with `InlineRenameEditor` gives the field in the name's own font, Return to save and Esc to cancel with focus going back, save on blur, the "Saving name" status, the error bubble with retry rules, and one open rename per list through a shared `useRenameController`.

## Spot it

| Variant | What it looks like | Where |
| --- | --- | --- |
| A. A plugin copy of the hook | `useInlineTextEdit` or `useInlineTitleEdit` from a local `title-edit.tsx`, with its own state machine and error icon | Chat Topics: `components/title-edit.tsx:26` (`useInlineTextEdit`), `:125` (`useInlineTitleEdit`), `:143` (`RenameAlert`), state machine `transitionInlineEdit` in `lib/ui-machines.ts`. Used for chat titles (`app.tsx:359`, `components/feed.tsx:725`, `:1106`, `:1393`), group names (`chat-group-row.tsx:38`) and plugin items with `onRename` (`project-items.tsx:243`) |
| B. A reducer and a raw input | `const [renameState, …] = useState`, a `dispatchRename` with START, CHANGE, COMMIT and CANCEL, and an `<input autoFocus>` that saves on blur | `standalone-plugins/branch-tree/app.tsx:208` (input at `:316`: `h-[27px] … border border-ring … text-xs outline-none`, "Chat title") |
| C. A title button that becomes an input | A `button` showing the name; clicking it swaps in an input that saves on blur and Return | `standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx:111` (`setRenameName`; `.stm-input stm-title-input` at `:276`; saves an undoable "Rename machine" operation) |
| D. An `Input` with Save and Cancel | `renaming` state, an `Input` with `autoFocus`, and Save and Cancel buttons in the row | `plugins/tasks/views/manage/manage-panel.tsx:610` (`FolderRow`; opened from "Rename folder" in the context menu at `:640` and the button at `:720`) |

Variant B, from `standalone-plugins/branch-tree/app.tsx`:

```tsx
{renameState.kind === "editing" ? (
  <input
    className="flex-1 min-w-0 h-[27px] px-1 py-0.5 border border-ring rounded bg-background text-foreground text-xs outline-none"
    aria-label="Chat title"
    autoFocus
    value={renameState.draft}
    onChange={(event) => dispatchRename({ type: "CHANGE", draft: event.target.value })}
    onBlur={saveTitle}
    onKeyDown={(event) => {
      if (event.key === "Escape") dispatchRename({ type: "CANCEL" });
      if (event.key === "Enter") {
        event.preventDefault();
        event.currentTarget.blur();
      }
    }}
  />
) : (
  <a … className="bt-chat-link">…</a>
)}
```

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { useInlineRename, useRenameController } from "@omnyo/shared-ui/inline-rename";` and `import { InlineRenameEditor } from "@omnyo/shared-ui/inline-rename-editor";` |
| `plugins/*` | The same names from `@/components/ui/inline-rename` and `@/components/ui/inline-rename-editor` |
| `standalone-plugins/*` in this repository | The `@omnyo/shared-ui/...` paths. Chat Topics, Branch Tree and State Machines already depend on `@omnyo/shared-ui`. |
| A plugin built outside this repository | Install [`inline-rename.json`](../../../packages/plugin-registry/r/inline-rename.json) and [`inline-rename-editor.json`](../../../packages/plugin-registry/r/inline-rename-editor.json), then `@/components/ui/...` |

### Mapping

| Hand-built | Shared |
| --- | --- |
| A `renaming`, `renameState` or `renameName` state, or a local state machine | `useRenameController()` once per list, passed to every row; `useInlineRename(args, { controller, Editor: InlineRenameEditor })` in each row |
| START with the current title | `startEditing()` from the menu item, button or double-click |
| CHANGE, the `value` and `onChange` | Gone; the editor holds the draft |
| COMMIT on blur or Return, CANCEL on Esc | Gone; the editor does both and gives focus back |
| The save call (`sdk.threads.update(…)`, `actions.rename(…)`, `onRename(…)`, `editor.dispatch(…)`) | `onSave: (name) => …`. It receives the trimmed name and is skipped when the name did not change. Return a promise; a rejection shows the error. |
| An empty-name check ("Enter a chat title.") | Built in: "Name cannot be empty." Pass `onClear` instead if an empty name should go back to an automatic one. |
| `maxLength={60}` on the input | `maxLength: 60` in the args (checked on save) |
| `aria-label` on the input | `label` ("Chat title", "Group name", "Folder name", "Machine title") |
| A toast or row error after a failed save that already closed the field | `useRenameController({ optimistic: true, onSaveError })`. Without `optimistic`, the field stays open and shows the error under itself. |
| The input's classes (`h-[27px] border border-ring text-xs`, `.stm-title-input`, `.ct-row-title-input`, `h-7 w-44 text-xs`) and the Save and Cancel buttons | Delete. The field takes the font of the text it replaces. |
| The element that shows the name | Keep it mounted while editing; hide it with `invisible` or render `editor` beside it, so focus can go back to the opener |

### B: a reducer and a raw input

```tsx
// After: standalone-plugins/branch-tree/app.tsx
import { useInlineRename, useRenameController } from "@omnyo/shared-ui/inline-rename";
import { InlineRenameEditor } from "@omnyo/shared-ui/inline-rename-editor";

// Once, in the tree, passed to each row:
const renames = useRenameController({
  optimistic: true,
  onSaveError: () => toast.error("Could not update the chat. Try again."),
});

// In the row:
const { editor, isEditing, startEditing } = useInlineRename(
  {
    kind: "thread",
    id: thread.id,
    name: thread.displayTitle,
    label: "Chat title",
    onSave: (title) => sdk.threads.update({ threadId: thread.id, title }),
  },
  { controller: renames, Editor: InlineRenameEditor },
);

{isEditing ? editor : <a … className="bt-chat-link">…</a>}
// requestRename and the Rename menu item call startEditing.
```

Delete `renameState`, `dispatchRename`, `saveTitle`, and `transitionRename` with `resolveCommittedTitle` once nothing else uses them, and their cases in `tests/branch-fsm.test.ts`. Chat titles in Chat Topics move the same way with `kind: "thread"`; delete `useInlineTitleEdit`, `RenameAlert`, `transitionInlineEdit` and its SM-110 cases in `tests/ui-sm.test.ts` with the last user. Chat Topics closes the field before a failed save shows, then marks the row with an icon whose message sits only in `title` (`RenameAlert`, `components/title-edit.tsx:143`). That is the "error after the field closed" row of the mapping, so use `optimistic: true` with an `onSaveError` toast, as Branch Tree does, and keep the row compact.

### C, D, and names that are not a thread

`kind` takes `"thread"`, `"project"`, `"section"`, `"environment"` or `"machine"` only. These names have none:

| Site | Name |
| --- | --- |
| `chat-group-row.tsx:38` | A chat group |
| `project-items.tsx:243` | A plugin item with `onRename` |
| `DraftEditor.tsx:111` | A state machine (not a computer, so not `"machine"`) |
| `manage-panel.tsx:610` | A Tasks folder |

Widen `kind` in [`inline-rename.tsx`](../../../packages/shared-ui/src/components/ui/inline-rename.tsx) first, in its own commit with its catalog page (see the open question on [Inline rename](../components/inline-rename.md)). Do not borrow another kind: `kind` and `id` together say which rename is open, and `kind` decides the message for a 409 (`"section"` gets "A section with this name already exists."). Then:

- `DraftEditor.tsx`: the title button stays as the opener (`onClick={startEditing}`, `invisible` while editing); `onSave` dispatches the same "Rename machine" operation; `maxLength: 60`.
- `manage-panel.tsx` `FolderRow`: drop the `Input`, Save and Cancel; the folder name `span` becomes the place for `editor`; "Rename folder" and the row button call `startEditing`. The folder list updates at once and shows the error later, so use `optimistic: true` with an `onSaveError` that shows the message where the row shows it today.

## Leave alone

| Site | Why |
| --- | --- |
| Renames already on the shared hook or `RenameDialog` (`SidebarInlineRename.tsx`, `ThreadDetailHeader.tsx`, `ThreadRenameDialog.tsx`, `ProjectRenameDialog.tsx`, `MachineRenameDialog.tsx`) | Done here. [Dialogs](dialogs.md) counts the rename dialogs that still need work. |
| Rename forms in a dialog or drawer: `standalone-plugins/canvas/components/project.tsx:3399` ("Rename view", "Rename section"), `standalone-plugins/skill-discovery/library-page.tsx:509` ("Rename item") | [Dialogs](dialogs.md) moves them to `RenameDialog` |
| Forms where the name is one field among others with a Save button: `standalone-plugins/canvas/components/item-share.tsx:715`, `plugins/team-chat/app.tsx:150` | A [Text field](../components/text-field.md) in a form |
| `standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx:653` (state title) and the graph's Rename (`graph/Canvas.tsx:1399`), which focuses it | An inspector field that saves on commit |
| `plugins/storage-retention/app.tsx:2247` (`setEditing(true)`) | Custom days, not a name |
| `plugins/tasks/views/manage/manage-panel.tsx:58` (`LabelEditorRow`, opened by `editingId` at `:140`) | Edits a label's name and colour together with a Save button: a small form, not a rename in place |
| `standalone-plugins/workspace-github/components/workbench.tsx:245` (Name this view) | Names a new saved view; [Text fields](text-fields.md) lists it |
| `plugins/theme-preview/specimens.tsx` | Specimens |
| `standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx:267` (`.stm-title-button`) | The opener of variant C. It stays a button and calls `startEditing`; only the input at `:276` moves. Listed by hand as left alone. |

## Check your work

- Run the tests of the files you touched, through the build queue:
  - `node scripts/build-queue.mjs --label inline-renames -- pnpm --filter omnyo-plugin-chat-topics test`
  - `node scripts/build-queue.mjs --label inline-renames -- node --test standalone-plugins/branch-tree/tests/branch-fsm.test.ts`
  - `node scripts/build-queue.mjs --label inline-renames -- pnpm --filter omnyo-plugin-tasks exec vitest run --config vitest.config.ts views/optimistic-actions.test.tsx views/manage/manage.test.tsx`
  - `node scripts/build-queue.mjs --label inline-renames -- pnpm --filter omnyo-plugin-state-machines exec vitest run tests/ui/panel.test.tsx tests/ui/logic.test.ts`
  - `node scripts/build-queue.mjs --label inline-renames -- pnpm --filter @omnyo/app exec vitest run src/components/ui/inline-rename.test.tsx` after a change to `kind`
  - Then the package's `typecheck` through the queue.
- `plugins/tasks/views/optimistic-actions.test.tsx:399` renames a folder by clicking Save. The shared editor has no Save button: press Return in the field (`fireEvent.keyDown(field, { key: "Enter" })`) and find the field with `getByRole("textbox", { name: "Folder name" })`.
- Compare with the catalog: Components → Inline rename (`components--inline-rename--overview`).
- Look at each: open from the menu item and from the keyboard; Return saves and focus returns to the opener; Esc keeps the old name; a click away saves; an empty name shows the message; a failed save shows the bubble (or the toast with `optimistic`); only one rename open per list; light and dark; a coarse pointer (the field's text grows to 16 px); forced colours.

## Inventory

Uses of the Chat Topics hooks and the rename state in the other plugins each sit on one line. The hooks' own file is listed by hand, since it goes when its last user moves.

```inventory
{
  "rules": [
    {"id": "editable-task-title", "tag": "h1", "pattern": "contentEditable", "paths": ["plugins/tasks/views/detail/index.tsx"], "leave": true, "note": "Work edits the heading in place. Enter blurs, blur saves a changed trimmed title and empty input restores the old title. Inline rename needs a separate opener and lacks this task contract."},
    {
      "id": "local-inline-edit-hook",
      "pattern": "=\\s*useInline(?:Text|Title)Edit\\(",
      "fileTypes": ["tsx"],
      "note": "A use of the Chat Topics copy of the rename hook. Move it to `useInlineRename`."
    },
    {
      "id": "rename-state",
      "pattern": "const \\[(?:renaming|renameState|renameName|isRenaming|renameDraft), set\\w+\\]\\s*=\\s*useState",
      "fileTypes": ["tsx"],
      "exclude": [
        "standalone-plugins/branch-tree/app.tsx",
        "standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx"
      ],
      "note": "Rename state held by hand next to a raw input or an `Input` with Save and Cancel. Branch Tree (`app.tsx:208`) and State Machines (`DraftEditor.tsx:111`) are listed by hand at their raw input instead, so each rename counts once."
    }
  ],
  "sites": [
    { "file": "standalone-plugins/chat-topics/components/title-edit.tsx", "symbol": "useInlineTextEdit (and its editor input), useInlineTitleEdit, RenameAlert", "lines": [92], "note": "The plugin's copy of the hook, with `transitionInlineEdit` in `lib/ui-machines.ts`. Its editor input (`data-sidebar-rename-editor`) becomes `InlineRenameEditor`. Delete with its last user." },
    { "file": "standalone-plugins/branch-tree/app.tsx", "symbol": "chat title input (dispatchRename)", "lines": [316], "note": "Variant B. The raw `h-[27px] … border border-ring` input of the `dispatchRename` reducer (`renameState` at 208) becomes the editor from `useInlineRename` with `InlineRenameEditor`." },
    { "file": "standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx", "symbol": "machine title input (.stm-title-input)", "lines": [276], "note": "Variant C. The editor from `useInlineRename` with `InlineRenameEditor` replaces this input and the `renameName` state at 111 (saves the \"Rename machine\" operation, `maxLength: 60`). Delete `.stm-title-input`." },
    { "file": "standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx", "symbol": "machine title button (.stm-title-button)", "lines": [267], "leave": true, "note": "Variant C. The title button stays as the opener: `onClick={startEditing}`, `invisible` while editing, so focus can go back to it. `useInlineRename` has no opener of its own; only the input at 276 is replaced." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**13 matching lines in 5 files** (standalone plugins 12 · plugins 1), plus 3 listed by hand.

### `local-inline-edit-hook` — 12 lines in 4 files

A use of the Chat Topics copy of the rename hook. Move it to `useInlineRename`.

| File | Lines |
| --- | --- |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | 359 |
| [standalone-plugins/chat-topics/components/chat-group-row.tsx](../../../standalone-plugins/chat-topics/components/chat-group-row.tsx) | 38 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 732, 1113, 1407 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 732, 1113, 1407 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 732, 1113, 1407 |
| [standalone-plugins/chat-topics/components/project-items.tsx](../../../standalone-plugins/chat-topics/components/project-items.tsx) | 264 |

### `rename-state` — 1 lines in 1 files

Rename state held by hand next to a raw input or an `Input` with Save and Cancel. Branch Tree (`app.tsx:208`) and State Machines (`DraftEditor.tsx:111`) are listed by hand at their raw input instead, so each rename counts once.

| File | Lines |
| --- | --- |
| [plugins/tasks/views/manage/manage-panel.tsx](../../../plugins/tasks/views/manage/manage-panel.tsx) | 605 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/chat-topics/components/title-edit.tsx](../../../standalone-plugins/chat-topics/components/title-edit.tsx) | `useInlineTextEdit (and its editor input), useInlineTitleEdit, RenameAlert`, lines 92 | The plugin's copy of the hook, with `transitionInlineEdit` in `lib/ui-machines.ts`. Its editor input (`data-sidebar-rename-editor`) becomes `InlineRenameEditor`. Delete with its last user. |
| [standalone-plugins/branch-tree/app.tsx](../../../standalone-plugins/branch-tree/app.tsx) | `chat title input (dispatchRename)`, lines 316 | Variant B. The raw `h-[27px] … border border-ring` input of the `dispatchRename` reducer (`renameState` at 208) becomes the editor from `useInlineRename` with `InlineRenameEditor`. |
| [standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx](../../../standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx) | `machine title input (.stm-title-input)`, lines 276 | Variant C. The editor from `useInlineRename` with `InlineRenameEditor` replaces this input and the `renameName` state at 111 (saves the "Rename machine" operation, `maxLength: 60`). Delete `.stm-title-input`. |

## Left alone on purpose

1 more sites match this family but stay as they are, for the reason in each rule, plus 1 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `editable-task-title` — 1 elements in 1 files

Work edits the heading in place. Enter blurs, blur saves a changed trimmed title and empty input restores the old title. Inline rename needs a separate opener and lacks this task contract.

| File | Lines |
| --- | --- |
| [plugins/tasks/views/detail/index.tsx](../../../plugins/tasks/views/detail/index.tsx) | 90 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx](../../../standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx) | `machine title button (.stm-title-button)`, lines 267 | Variant C. The title button stays as the opener: `onClick={startEditing}`, `invisible` while editing, so focus can go back to it. `useInlineRename` has no opener of its own; only the input at 276 is replaced. |

<!-- inventory:end -->

## Open questions

- `kind` allows only `"thread"`, `"project"`, `"section"`, `"environment"` and `"machine"` (`packages/shared-ui/src/components/ui/inline-rename.tsx:11`), so chat groups, plugin items, state machines and Tasks folders have none. Any string (keeping `"section"` for the 409 message), or named kinds? **Until decided:** leave those four renames as they are, as the [Inline rename page](../components/inline-rename.md#open-questions) says, and move only thread renames (Branch Tree, Chat Topics chat titles).
