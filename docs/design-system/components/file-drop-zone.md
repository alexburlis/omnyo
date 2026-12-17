# File drop zone

Take one or more files, dropped or chosen.

| | |
| --- | --- |
| Family | Fields |
| Modules | `file-drop-zone` |
| App import | `import { FileDropZone, type ChosenFile } from "@omnyo/shared-ui/file-drop-zone";` |
| Plugin import | `import { FileDropZone } from "@/components/ui/file-drop-zone";` Standalone plugins install [`packages/plugin-registry/r/file-drop-zone.json`](../../../packages/plugin-registry/r/file-drop-zone.json) (needs `@omnyo/button`, `@omnyo/icon`, `@omnyo/motion`, `@omnyo/utils`). Standalone plugins inside this repo list `@omnyo/shared-ui` as a workspace dependency and import `@omnyo/shared-ui/file-drop-zone` like the app. |
| Source | [`file-drop-zone.tsx`](../../../packages/shared-ui/src/components/ui/file-drop-zone.tsx) |
| Catalog | Components → File drop zone (`components--file-drop-zone--overview`), examples [`file-drop-zone.tsx`](../../../apps/app/.ladle/catalog/examples/file-drop-zone.tsx) and [`file-drop-zone-multiple.tsx`](../../../apps/app/.ladle/catalog/examples/file-drop-zone-multiple.tsx), page [`file-drop-zone.stories.tsx`](../../../apps/app/src/components/ui/file-drop-zone.stories.tsx) |
| Tests | [`file-drop-zone.test.tsx`](../../../apps/app/src/components/ui/file-drop-zone.test.tsx) (focus after choose and remove, the single-mode refusal, messages, `maxFiles`, the full list, and that the two modes' props cannot mix). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts). |

## Use it for

- One file that is dropped or chosen, such as a workflow file ([`plugins/automations/workflow-panel.tsx:467`](../../../plugins/automations/workflow-panel.tsx)) or a project icon ([`ProjectIconSettings.tsx:155`](../../../apps/app/src/components/project/ProjectIconSettings.tsx)).
- Several files for a form, such as logs and screenshots for a bug report. Pass `multiple`.
- A file you can check by its extension, type and size before using it.

## Use something else when

- The files go with a chat message or a comment: the [Attachments pattern](../patterns/attachments.md) and [Attachment chip](attachment-chip.md).
- You need a path on a machine, not the file itself: [Text field](text-field.md).
- You only need a button that opens the chooser, with no drop target: a [Button](button.md) that clicks a hidden `<input type="file">`.

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `FileDropZone` | Component | The zone, the chosen-file rows, the checks and the focus moves. |
| `FileDropZoneProps` | Type | A union of the single-file props and the `multiple` props. Props from the other mode are typed `never`, so they cannot be mixed. |
| `ChosenFile` | Type | `{ name: string; size: number }`. What the zone shows for a chosen file. Store this, not the `File`. |
| `formatFileSize` | Function | `(bytes: number) => string`. Under 1024 B gives `"N B"`; under 10 KB gives KB with one decimal (`"9.8 KB"`); under 1 MB gives whole KB (`"18 KB"`); above that gives MB with one decimal (`"1.2 MB"`). Uses 1024. |

## Props

`FileDropZone` is not a wrapper of a native element. It takes only these props; there is no `ref`, `id` or `aria-*` pass-through.

Shared by both modes:

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `accept` | `string` | none (anything) | Extensions (`.json`), exact types (`image/png`) or groups (`image/*`), separated by commas. Filters the file chooser and checks dropped files. Matching is case-insensitive. |
| `maxBytes` | `number` | none | Refuses a larger file and names its size and the limit. |
| `onFileReject` | `(message: string) => void` | none | Called once per drop or choice with one sentence (or a few) naming what was refused and why. Called after the files that pass are selected. |
| `disabled` | `boolean` | `false` | Disables the input and fades the zone. Takes no drop. It does not reach the chosen-file rows: their Remove stays enabled, and a single zone with a file shows only its row, which ignores `disabled`. Pass `busy` to stop Remove. |
| `busy` | `boolean` | `false` | Fades and disables the zone like `disabled` (wherever the zone shows: single mode with no file, and always in multiple mode). Every chosen-file row shows a spinner, "Checking…" in place of the size and a disabled Remove; in multiple mode that is every row in the list at once. Focus moves wait until `busy` is false again. |
| `title` | `string` | `"Drop a file here"`, or `"Drop files here"` with `multiple` | The zone's first line. A drag over the zone replaces it with "Release to add the file" ("files" with `multiple`); a full zone replaces it with "N of M files added". |
| `hint` | `string` | none | A small line under the title, linked to the input with `aria-describedby`. Say what is allowed, with no final period. |
| `className` | `string` | none | Single mode: on the zone, or on the chosen-file row once a file is chosen. Multiple mode: on the wrapper around the zone and the list. |

Single mode (`multiple` left out or `false`):

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `file` | `ChosenFile \| null` | required | `null` shows the zone. A file replaces the zone with its row. |
| `onFileSelect` | `(file: File) => void` | required | Called with the one file that passed the checks. |
| `onClear` | `() => void` | none | Shows Remove on the row. Without it the row has no Remove, and focus has nowhere to go after a file is chosen from the keyboard (it falls to the page). |

Multiple mode (`multiple: true`):

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `multiple` | `true` | required | The zone stays and the chosen files are listed under it. |
| `files` | `readonly ChosenFile[]` | required | The chosen files, in order. |
| `onFilesSelect` | `(files: File[]) => void` | required | Called with the files that passed. Append them to `files`. |
| `onRemove` | `(index: number) => void` | required | Called by a row's Remove. |
| `maxFiles` | `number` | none | Keeps only what fits. When `files.length` reaches it, the zone says it is full and takes no more. |

### Messages sent to `onFileReject`

The checks run in this order. Up to three names are listed; more are written as "a, b and N others".

| Case | Message |
| --- | --- |
| Single mode, more than one file dropped | "Choose one file. You dropped 3." Nothing is selected, no other check runs and the hint is not added. |
| Wrong type, one file | "notes.pdf is not a supported file." |
| Wrong type, several | "a.pdf and b.pdf are not supported files." |
| Too large, one file | "big.png is 8.4 MB. Choose a file no larger than 5.0 MB." |
| Too large, several | "a.png and b.png are larger than 5.0 MB." |
| Over `maxFiles` | "You can add 4 files at most, so 2 were left out." ("1 was" for one). Adds "Remove a file to add another." when none were kept, which is always the case for a drop on a full zone. |
| Wrong type, with `hint` | The hint is added last. |

## Variants and sizes

There is one look, and its height comes from its content. Text sizes are the theme's: `text-sm` is 13 px (15 px on a phone with a coarse pointer), `text-xs` is 12 px (14 px on a phone).

| Part | Classes | Size |
| --- | --- | --- |
| Zone | `<label>` with `rounded-lg border-[1.5px] border-dashed border-border bg-surface-raised px-4 py-6 gap-2`, centred column | 8 px corners, 1.5 px dashed border, 16 px side and 24 px top and bottom padding, 8 px gaps. A block-level flex box, so it takes the width of a block parent. In multiple mode it also gets `flex-1`. |
| Zone icon | `size-9 rounded-full bg-background ring-1 ring-border shadow-control`, Download icon `size-4` | 36 px circle, 16 px icon |
| Title | `text-sm font-medium text-foreground` | 13 px |
| Second line | `text-xs text-muted-foreground`: "or **choose a file**" ("choose files" with `multiple`), underlined | 12 px |
| Hint | `text-xs text-subtle-foreground` | 12 px |
| Chosen-file row | `rounded-lg border border-border bg-surface-raised px-3 py-2.5 gap-3 shadow-control` | 12 px side and 10 px top and bottom padding |
| Row icon tile | `size-8 rounded-md bg-state-hover`, FileText icon `size-4` | 32 px tile, 16 px icon |
| Row name and size | name `text-sm font-medium` truncated; size `text-xs text-subtle-foreground` | 13 px and 12 px |
| Remove | `Button variant="ghost" size="icon-xs"` with an X icon | 20 px (`size-5`) with a 14 px icon; 36 px (`pointer-coarse:size-9`) on any coarse pointer |
| Files list (multiple) | `<ul aria-label="Chosen files">`, `flex-col gap-2` under the zone | 8 px between rows |

## States

| State | How it looks | What drives it |
| --- | --- | --- |
| Rest | Dashed border, faint raised fill | `file === null`, or `multiple` |
| Hover | Border darkens to `--input`, fill `--state-hover`, "choose" underline darkens; colour change over `--motion-duration-fast` | Pointer over the zone |
| Focus | 2 px outline in `--ring` at 80%, 2 px outside the zone, only for keyboard focus | `:focus-visible` on the hidden input (`has-[:focus-visible]`) |
| A file is over it | Border `foreground/50`, fill `--state-active`, icon `text-foreground`, title "Release to add the file" (or "files") | A drag that carries files (`data-dragging="true"`) |
| Disabled | 50% opacity, no pointer events, input disabled, takes no drop. Chosen-file rows are not affected. | `disabled` |
| Busy, zone shown | Same as disabled (single mode with no file, or multiple mode, where the rows also show Checking) | `busy` |
| File chosen (single) | The zone is replaced by the row | `file` set |
| Checking | Row icon turns into a spinning Spinner, size reads "Checking…", Remove disabled | `busy` with a file shown |
| Full (multiple) | Title "3 of 3 files added", second line "Remove a file to add another.", default cursor, no hover change, no drag-over highlight. A click or Return does not open the chooser. A drop is still taken but adds nothing: `onFileReject` gets "You can add 3 files at most, so 1 was left out. Remove a file to add another." Rows stay usable. | `files.length >= maxFiles` (`data-full="true"`) |
| Refused file | Nothing in the zone. The caller shows the message, usually as `role="alert"` text in `text-destructive-text` under it, as both examples do. | `onFileReject` |
| Long content | A long file name is cut with an ellipsis. A long title or hint wraps. | |
| Forced colours | The dashed border and row borders draw in `CanvasText` (`--border` maps to it). Hover and drag-over fills are dropped by the browser, so a drag shows only as the "Release to add…" title. Focus draws in `Highlight`. | `forced-colors: active` in `theme.css` |

Only drags that carry files (`dataTransfer.types` includes `"Files"`) light the zone. Text or link drags pass through.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | Moves to the zone (its visually hidden file input). With `multiple`, Tab then moves through each row's Remove. In single mode with a file chosen, Tab reaches the row's Remove. |
| Return or Space on the zone | Opens the file chooser, unless the list is full. |
| Return or Space on Remove | Removes the file. |

Focus moves on its own so it never falls to the page:

- In single mode, when a file is chosen from the focused input, focus moves to the new row's Remove (only if focus would otherwise land on `<body>`).
- After Remove is pressed while focused, focus goes to the next row's Remove, else the previous one, else the zone's input.

Screen readers hear the zone as a file input named by the text of the `<label>` that wraps it: the title, the second line and, because it sits inside the label too, the hint. The hint is also its `aria-describedby`, so some readers say it twice. A full zone's input has `aria-disabled="true"` and stays focusable; its `onClick` calls `preventDefault()` so the chooser does not open (`file-drop-zone.tsx:433-437`, whose comment is cut off mid-sentence). Each Remove is named "Remove <file name>". The list is named "Chosen files".

## Touch and phones

- The whole zone is the tap target. Tapping it opens the system file chooser, filtered by `accept`.
- Remove grows from 20 px to 36 px on any coarse pointer.
- Text grows on phones with the theme (`text-sm` 15 px, `text-xs` 14 px).
- The React Native app has no file drop zone.

## Rules

- Do show what `onFileReject` sends, under the zone, and clear it when a file is chosen or removed.
- Do store `{ name, size }` as a `ChosenFile`. Keep the `File` elsewhere if you need its bytes.
- Do write a `hint` that says what is allowed ("PNG or JPEG, up to 5 MB"), with no final period; it is joined after other sentences.
- Do pass `busy` while you read or upload a chosen file, so the row shows "Checking…" and Remove waits. In single mode set `file` to `{ name: file.name, size: file.size }` in `onFileSelect`, before you read it, as `workflow-panel.tsx:478-479` does; with `file={null}` the busy state is only the faded zone (`ProjectIconSettings.tsx:158`).
- Don't use it for chat or comment attachments; those use the Attachments pattern.
- Don't draw a second dashed box or drop handler around it.

## Tokens it uses

| Token | Utility | Light | Dark | Use |
| --- | --- | --- | --- | --- |
| `--border` | `border-border`, `ring-border` | ink 14% in canvas | ink 19.4% in canvas | Dashed border, row border, icon ring |
| `--input` | `hover:border-input` | ink 46% in canvas | ink 50% in canvas | Hover border |
| `--surface-raised` | `bg-surface-raised` | ink 2.5% over transparent | same | Zone and row fill |
| `--state-hover` | `hover:bg-state-hover`, `bg-state-hover` | ink 5.9% | ink 13.8% | Hover fill, row icon tile |
| `--state-active` | `bg-state-active` | ink 11.8% | ink 22.5% | Fill while a file is over it |
| `--foreground` | `border-foreground/50`, `text-foreground` | `--ink` | `--ink` | Border while dragging, title |
| `--background` | `bg-background` | `--canvas` | `--canvas` | Zone icon circle |
| `--muted-foreground` | `text-muted-foreground` | `oklch(0.518 0.01 268)` | `oklch(0.657 0.008 267)` | Icons, second line |
| `--subtle-foreground` | `text-subtle-foreground` | `oklch(0.56 0.01 268)` | `oklch(0.605 0.008 267)` | Hint, file size |
| `--shadow-control` | `shadow-control` | `0 1px 1.5px 0` ink 8% | `0 1px 1.5px 0` shadow colour 70% | Zone icon, row |
| `--ring` | `outline-ring/80` | `--primary` | `--primary` | Focus outline |
| `--motion-duration-fast` | `CONTROL_HOVER_TRANSITION` | | | Hover colour change |

Increased contrast raises `--border`, `--input` and the state fills. See [Color](../foundations/color.md), [States](../foundations/states.md), [Focus](../foundations/focus.md) and [Elevation](../foundations/elevation.md).

## Hand-written versions to replace

Migration family: [`other-native-inputs`](../migration/other-native-inputs.md). Recognise one by `type="file"` or `dataTransfer.files` outside `file-drop-zone.tsx`, together with a dashed box or an `onDrop` handler.

| Where | What it is | Move to |
| --- | --- | --- |
| [`plugins/team-chat/app/SlackImportView.tsx:1181`](../../../plugins/team-chat/app/SlackImportView.tsx) | Dashed `<div>` (`border-2 border-dashed p-8`) with `onDragOver`/`onDrop` and a hidden input with `accept=".zip,application/zip"` | `FileDropZone` single, `accept=".zip,application/zip"` |
| [`standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx:915`](../../../standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx) | Visible native file input for one `.json` | `FileDropZone` single, `accept=".json,.state-machine.json"` |
| [`plugins/automations/src/profile-intake.tsx:672`](../../../plugins/automations/src/profile-intake.tsx) | `<Input type="file" accept=".omnyoprofile,.json,.md">` | `FileDropZone` single |
| [`standalone-plugins/report-bug/app.tsx:812`](../../../standalone-plugins/report-bug/app.tsx) | Hidden multiple image input, plus a drop handler on the whole dialog at line 713 | `FileDropZone multiple` with `accept="image/png,image/jpeg,image/webp,image/gif"`. It shows thumbnails today, which the zone's rows do not; leave it for now (see [Open questions](#open-questions)). |
| [`standalone-plugins/skill-discovery/pack-explorer.tsx:993`](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | "Drop a Markdown file or skill pack here." text, with a page-level drop in [`library-page.tsx:2346`](../../../standalone-plugins/skill-discovery/library-page.tsx) and a hidden input (`accept=".md,.omnyoskillpack"`) at line 2437 | `FileDropZone` in the empty state |

Leave these alone; they are chat or comment attachments and follow the [Attachments pattern](../patterns/attachments.md): [`plugins/tasks/views/manage/new-task-dialog.tsx:755`](../../../plugins/tasks/views/manage/new-task-dialog.tsx), [`plugins/tasks/views/detail/index.tsx:654`](../../../plugins/tasks/views/detail/index.tsx), [`plugins/tasks/views/activity/task-activity.tsx:569`](../../../plugins/tasks/views/activity/task-activity.tsx), [`plugins/team-chat/app/MessageComposer.tsx:1218`](../../../plugins/team-chat/app/MessageComposer.tsx), [`PromptBoxInternal.tsx:4464`](../../../apps/app/src/components/promptbox/PromptBoxInternal.tsx), [`question-form.tsx:1038`](../../../packages/shared-ui/src/components/ui/question-form.tsx). [`plugins/automations/workflow-setup.tsx:294`](../../../plugins/automations/workflow-setup.tsx) is a "Load from file" button that fills a text box; a Button fits it better. Whole-surface drops also stay: [`chat-file-drop.ts`](../../../apps/app/src/lib/chat-file-drop.ts) (files dropped on a reply box) and [`useRailFolderDrop.ts`](../../../apps/app/src/components/sidebar/useRailFolderDrop.ts) (a folder dropped on the sidebar opens Add project).

## Example

```tsx
import { useState } from "react";
import { FileDropZone, type ChosenFile } from "@omnyo/shared-ui/file-drop-zone";

export function WorkflowFile() {
  const [file, setFile] = useState<ChosenFile | null>(null);
  const [message, setMessage] = useState("");

  return (
    <div className="flex w-full max-w-md flex-col gap-2">
      <FileDropZone
        accept=".omnyoworkflow"
        maxBytes={256 * 1024}
        file={file}
        title="Drop a workflow file here"
        hint=".omnyoworkflow, up to 256 KB"
        onFileSelect={(next) => {
          setMessage("");
          setFile({ name: next.name, size: next.size });
        }}
        onFileReject={setMessage}
        onClear={() => setFile(null)}
      />
      {message === "" ? null : (
        <p role="alert" className="text-xs text-destructive-text">
          {message}
        </p>
      )}
    </div>
  );
}
```

For several files, see [`file-drop-zone-multiple.tsx`](../../../apps/app/.ladle/catalog/examples/file-drop-zone-multiple.tsx). In a plugin, import from `@/components/ui/file-drop-zone`.

## Open questions

- `report-bug` shows thumbnails of its screenshots, while the zone's rows show a file icon, name and size (`file-drop-zone.tsx`). **Until decided:** leave `report-bug`'s screenshot list and input as they are; move other image pickers that need no preview.
- `disabled` never reaches the chosen-file rows, so a single zone with a file and `disabled` shows a live Remove, and a disabled multiple zone keeps every Remove enabled. **Until decided:** pass `busy` together with `disabled` whenever a file is shown, as `plugins/automations/workflow-panel.tsx:471-472` does.
- A full zone ignores a drag (no highlight) but still takes a drop and answers through `onFileReject` ("… so 1 was left out. Remove a file to add another."), while a click on it is refused outright. **Until decided:** show that message under the zone like any other refusal; add no drop guard of your own.
- `className` lands on the zone, on the chosen-file row, or on the multiple-mode wrapper, depending on mode and state, so `py-4` on a single zone (`ProjectIconSettings.tsx`) also pads the row. **Until decided:** pass only width and placement classes (`flex-1`, `w-full`, margins) that fit every element it can land on; no padding.
