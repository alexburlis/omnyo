# Attachments

Show files being added, uploaded, retried and removed.

| | |
| --- | --- |
| Family | Pattern |
| Components | [Attachment chip](../components/attachment-chip.md), [Card](../components/card.md), [Button](../components/button.md), [File drop zone](../components/file-drop-zone.md), [Icon](../components/icon.md), and [Progress](../components/progress.md) inside the chip |
| App import | `@omnyo/shared-ui/attachment-chip`, `card`, `button`, `file-drop-zone`, `icon` |
| Plugin import | The same modules under `@/components/ui/<module>`; each has a registry item in [`packages/plugin-registry/r`](../../../packages/plugin-registry/r) |
| Example | [`examples/attachments.tsx`](../../../apps/app/.ladle/catalog/examples/attachments.tsx) (122 lines, `AttachmentsExample`, type `PendingFile`) |
| Catalog | Patterns → Attachments (`patterns--attachments--overview`), page [`attachments.stories.tsx`](../../../apps/app/.ladle/catalog/attachments.stories.tsx) |
| Tests | No test of its own. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

A tray of chips, one per file, with Attach and Send under them and a drop zone
below. Each upload runs on its own. A failed file never blocks the others.

## Use it for

- Files someone adds to a message or a report before it is sent.
- Showing each file's upload, and a way to retry or remove it.

## Use something else when

| You need | Use |
| --- | --- |
| One file for a setting, such as a project icon | [File drop zone](../components/file-drop-zone.md) on its own |
| Progress of a task that is not an upload | [Progress](../components/progress.md) |
| Files already sent in a message | Not this pattern. The chip is for files not yet sent. |
| A text box with the files | [Chat toolbar](chat-toolbar.md), which puts the same chips above its text |

The first two come from the catalog page's guide. `DESIGN.md` says "An attach
button beside a text box belongs to the Attachments pattern, so copy that."

## Anatomy

| # | Part | Component and props in the example |
| --- | --- | --- |
| 1 | Column | A `div` with `flex w-full max-w-xl flex-col gap-3` (at most 576 px wide, 12 px apart) |
| 2 | Tray | `Card` with `ref` and `flex flex-col gap-2 p-2` |
| 2a | Chips | A `div` with `flex flex-wrap gap-1.5 empty:hidden`, one `AttachmentChip` per file with `key={file.id}`, `name`, `status` and `onRemove` |
| 2b | Action row | A `div` with `flex items-center justify-between` |
| 2c | File input | `<input type="file" multiple hidden>`; `onChange` adds the files and clears `value` |
| 2d | Attach | `Button data-attach="" variant="ghost" size="icon" aria-label="Attach files"` with `className="text-muted-foreground"` and `Icon name="Plus"` |
| 2e | Send | `Button size="icon" aria-label="Send"` with `className="rounded-full"`, `Icon name="ArrowUp"`, and `disabled` until some file is ready |
| 3 | Drop zone | `FileDropZone multiple files={[]} onFilesSelect={add} onRemove={remove} title="Drop logs or screenshots here"`. With `multiple` it takes several files (`file-drop-zone.tsx:245`). `files={[]}` is on purpose: the tray's chips list the files, so the zone is only a second way to add and never lists or removes anything itself. |

The chip's `status` comes from the file:

| `PendingFile` | `status` passed |
| --- | --- |
| `{ phase: "ready" }` | The file itself: a ready chip |
| `{ phase: "uploading" }` | The file itself: an uploading chip with a progress bar of unknown length |
| `{ phase: "failed", message, canRetry: true }` | `{ ...file, onRetry: () => retry(index) }`: a red chip with the message and Retry |
| `{ phase: "failed", message, canRetry: false }` | The file itself: a red chip with the message and no Retry |

The example's handlers:

| Handler | What it does |
| --- | --- |
| `add(files)` | Gives each file an id from `crypto.randomUUID()` and starts it uploading |
| `upload(file)` | Marks it `uploading`; 1500 ms later marks it `ready` (a stand-in for a real upload) |
| `retry(index)` | Uploads that file again and asks for focus at `index` |
| `remove(index)` | Drops that file and asks for focus at `index` |
| `send()` | Drops every ready file, keeps the rest, and asks for focus at 0 |

Focus is placed by an effect after each change. It collects the last button
of every chip (Remove) and the Attach button, in that order, with the selector
`[data-slot=attachment-chip] button:last-of-type, [data-attach]`, and focuses
the one at `min(next, max(count - 2, 0))`. The comment marks it as an
INVARIANT: Attach comes after every chip, so it takes focus when no chip is
left.

## Sizes

| Part | Mouse | Touch | Source |
| --- | --- | --- | --- |
| Chip | 32 px | 40 px | `AttachmentChip` `h-8 pointer-coarse:h-10`; `min-h-8` when failed, so the message gets a second line |
| Retry (`soft`, `xs`) and Remove (`ghost`, `icon-xs`) | 20 px | 36 px | `Button` |
| Attach and Send (`icon`) | 28 px | 36 px | `Button` |
| Chip width | at most 256 px (`max-w-64`), or 320 px (`max-w-80`) when failed | Same | `AttachmentChip` |

## States

| State | When | What shows |
| --- | --- | --- |
| Ready | `phase: "ready"` | A 32 px chip with the name; the catalog's specimen adds `detail="18 KB"` |
| Uploading | `phase: "uploading"` | A 2 px progress bar (`h-0.5`, fill `bg-foreground`) along the chip's bottom edge, named "Uploading" and the file name. With `progress` the detail reads the rounded percent, such as "40%", and the bar fills to it; without it the detail reads "Uploading" and a third-width bar slides (`animate-indeterminate-progress`). A thumbnail drops to half opacity (`opacity-50`). Remove cancels the upload. The example never passes `progress`. |
| Failed, can retry | `phase: "failed"` with `onRetry` | A red-edged chip (`border-destructive/40`) with the message under the name, a `soft` Retry and Remove. Retry focuses the chip before the button goes away. |
| Failed for good | `phase: "failed"` without `onRetry` | The same chip with the message and Remove only. The catalog uses "Over 25 MB". |
| Disabled | `disabled` on the chip | Retry and Remove are disabled. The catalog calls it "Disabled while sending". The example does not use it. |
| Empty | No files | The chip row collapses (`empty:hidden`), Send is disabled and Attach takes focus after the last Remove |
| Loading | Not shown | There is nothing to load; each chip shows its own upload. |
| Error | Per file | See the two failed rows. Send stays on while one file is ready and sends the ready files only; failed files stay to be retried or removed. |
| Long content | Long names, many files | A name truncates and shows in full on hover (`title`). Chips wrap onto more lines. The catalog uses six files, one with a 59-character name. |
| Phone | The catalog's Phone device | Chips grow to 40 px and every button to 36 px. Nothing else changes. |

## Keyboard and screen readers

| Key or action | What happens | Where it comes from |
| --- | --- | --- |
| Tab | Each file's Retry and Remove, then Attach and Send, then the drop zone | DOM order |
| Return or Space | Presses the focused button | `Button` |
| Return or Space on the drop zone | Opens the file chooser, which takes several files | `FileDropZone` (a `label` around an `sr-only` file input). The catalog page's keyboard table (`attachments.stories.tsx:180`) says the zone takes one file at a time; that is wrong for this example, which passes `multiple`. |
| After Remove | Focus moves to the next file's Remove, or the previous one after the last file, or Attach when none is left | Example focus effect |
| After Retry | Focus moves to the same file's Remove, which now cancels the upload | Example focus effect; the chip also focuses itself first |
| After Send | Focus moves to the first file left, or Attach | Example focus effect with `next = 0` |

Screen readers hear:

- Retry as "Retry upload of" and the file name, and Remove as "Remove" and the
  file name.
- A failure through the chip's hidden `role="status"` line, "<name>: <message>".
- An upload's progress bar as "Uploading" and the file name.

## Touch and phones

- Retry and Remove are 20 px with a mouse and 36 px on touch, so a chip grows
  to 40 px to hold them.
- Dragging files is rare on a phone. Attach and the drop zone's chooser both
  work by tapping.

## Rules

1. One chip per file, with its status from the `status` prop. Never draw a
   status, spinner or retry button beside the chip.
2. A failed file never blocks the others. Keep Send on while at least one file
   is ready, and send only the ready files.
3. Offer Retry only when trying again can work. A file over the size limit gets
   none.
4. After Remove, Retry or Send, move focus to a button that is still there.
   Attach comes after every chip, so it is the last place focus can land.
5. Say why a file failed in a few words, such as "Timed out" or "Over 25 MB".
6. Send is the only filled control.

## Tokens

`max-w-xl` (576 px), `gap-3` between tray and drop zone, `p-2` and `gap-2` in
the tray, `gap-1.5` between chips, `rounded-full` on Send,
`text-muted-foreground` on Attach, and through the chip: `bg-surface-raised`,
`border-border`, `border-destructive/40` when failed, `shadow-xs`,
`rounded-lg`, a 24 px glyph tile (`rounded-md`, `bg-state-hover
text-muted-foreground`, or `bg-destructive/10 text-destructive-text` when
failed), `text-2xs` for the detail and `text-destructive-text` for the message,
`bg-foreground` for the progress fill and `FOCUS_RING_CLASS` on the chip, which
takes focus (`tabIndex` -1) when Retry is pressed.

## Real screens

| Screen | Status | Notes |
| --- | --- | --- |
| [`plugins/team-chat/app/MessageComposer.tsx`](../../../plugins/team-chat/app/MessageComposer.tsx) | Follows | `AttachmentChip` for each upload at line 1117, inside its composer |
| [`plugins/tasks/components/staged-attachments.tsx`](../../../plugins/tasks/components/staged-attachments.tsx) | Follows | `StagedAttachmentChip` wraps `AttachmentChip` for the new-task dialog and the activity composer |
| [`apps/app/src/components/promptbox/AttachmentPreview.tsx`](../../../apps/app/src/components/promptbox/AttachmentPreview.tsx) | Should follow | The composer's own chip: `FILE_ATTACHMENT_PILL_CLASS` at line 46 (`inline-flex h-8 max-w-64 items-center gap-2 rounded-lg border border-border bg-surface-raised …`) and its own 20 px retry and remove buttons, `FILE_CHIP_ACTION_CLASS` at line 106 with `focus-visible:ring-1`. While a file uploads its remove button is named "Cancel upload of" and the file name (line 195). |
| [`standalone-plugins/report-bug/app.tsx`](../../../standalone-plugins/report-bug/app.tsx) | Should follow | A bug report with a `Textarea` (line 790), a `multiple` image file input hidden with `className="hidden"` (line 810) and screenshot tiles of `h-[74px] w-[124px]` (lines 832, 838, 886, 898) whose remove button is a `bg-black/65` circle, `size-5 pointer-coarse:size-7` (lines 872 and 947). This is the case `DESIGN.md` names for `FileDropZone multiple`. |
| [`plugins/automations/workflow-panel.tsx`](../../../plugins/automations/workflow-panel.tsx), [`apps/app/src/components/project/ProjectIconSettings.tsx`](../../../apps/app/src/components/project/ProjectIconSettings.tsx) | Leave alone | One file for a setting: `FileDropZone` on its own, as the guide says |
| `apps/app/src/components/thread/timeline/ConversationAttachments.tsx` | Leave alone | Files already sent in a message |

## Hand-written versions to replace

| Part | Family |
| --- | --- |
| Chips and their buttons | [Attachments](../migration/attachments.md) (also a row in the catalog's former migration list) |
| File inputs and drop handlers | [File drop zones](../migration/other-native-inputs.md) |

The two sites above that should follow are the main ones: the composer's
`AttachmentPreview.tsx` and Report Bug's screenshot tiles.

## Example

The full code is
[`apps/app/.ladle/catalog/examples/attachments.tsx`](../../../apps/app/.ladle/catalog/examples/attachments.tsx).
Its shape:

```tsx
const FOCUS = "[data-slot=attachment-chip] button:last-of-type, [data-attach]";

<div className="flex w-full max-w-xl flex-col gap-3">
  <Card ref={tray} className="flex flex-col gap-2 p-2">
    <div className="flex flex-wrap gap-1.5 empty:hidden">
      {files.map((file, index) => (
        <AttachmentChip key={file.id} name={file.name}
          status={file.phase === "failed" && file.canRetry
            ? { ...file, onRetry: () => retry(index) } : file}
          onRemove={() => remove(index)} />
      ))}
    </div>
    <div className="flex items-center justify-between">
      <input ref={inputRef} type="file" multiple hidden onChange={…} />
      <Button data-attach="" variant="ghost" size="icon" aria-label="Attach files">…</Button>
      <Button size="icon" aria-label="Send" className="rounded-full"
        disabled={!files.some((f) => f.phase === "ready")} onClick={send}>…</Button>
    </div>
  </Card>
  <FileDropZone multiple files={[]} onFilesSelect={add} onRemove={remove}
    title="Drop logs or screenshots here" />
</div>
```

## Open questions

- **`crypto.randomUUID()` fails on plain-HTTP origins.** The example's `add`
  uses it (`examples/attachments.tsx`); `createRandomUuid`
  (`packages/shared-ui/src/lib/random-uuid.ts`) avoids that but has no
  registry item. **Until decided:** app code and standalone plugins in this
  repository import `createRandomUuid` from `@omnyo/shared-ui/lib/random-uuid`
  (as `chat-topics` and `glance` do), a bundled plugin from
  `@/lib/random-uuid`; a forkable or outside plugin keeps
  `crypto.randomUUID()`.
- **The focus effect assumes Remove is each chip's last button.** A chip
  without `onRemove` (`attachment-chip.tsx:86`) makes Retry the target, and
  the index points at the wrong file. **Until decided:** pass `onRemove` to
  every chip in a tray.
- **Two names for the remove button while a file uploads.** `AttachmentChip`
  keeps "Remove" and the file name (`attachment-chip.tsx:91`), though the
  button cancels the upload; `AttachmentPreview.tsx:195` says "Cancel upload
  of" and the file name. **Until decided:** use the chip's label as it is;
  when `AttachmentPreview` moves onto the chip, it takes "Remove".
- **Report Bug's screenshot tiles.** Report Bug shows 124 × 74 px thumbnails
  (`report-bug/app.tsx:832`); `AttachmentChip` has `thumbnailSrc` but no tile
  size. **Until decided:** leave the tiles and their remove buttons as they
  are; new screens use chips with `thumbnailSrc`.
