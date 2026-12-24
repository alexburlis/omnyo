# Attachments

Hand-made file chips, image tiles and their remove, retry and upload states for files not yet sent move onto the shared chip, and attach inputs follow the Attachments pattern. Target: [Attachment chip](../components/attachment-chip.md).

`AttachmentChip` draws one pending file: its glyph or thumbnail, name, size or error, a 2 px upload bar, and Remove and Retry buttons that are shared `Button`s. The caller keeps the list and runs the upload. Team Chat (`plugins/team-chat/app/MessageComposer.tsx:1117`) and Tasks (`plugins/tasks/components/staged-attachments.tsx:177`, `StagedAttachmentChip`) already use it. How chips, the attach button, the hidden input and focus fit together is the [Attachments pattern](../patterns/attachments.md).

This family owns the whole composer attachment strip, including lines other families would otherwise count:

- The spinners in `AttachmentPreview.tsx` (77, 168, 387). [Spinners](spinners.md) excludes the file.
- The image remove scrims in `AttachmentPreview.tsx` (198, 200, 472, 475). [Scrims](scrims.md) hands them here. The rule counts the `bg-black/55` lines (200, 475); the buttons themselves (193, 464) are counted here by `composer-tile-buttons`, and their class lines (198, 472) by [Focus rings](focus-rings.md). All go with the tile.
- The hidden file inputs beside chat and comment boxes in five files. [Other native inputs](other-native-inputs.md) hands them here. Every other file input (Report Bug's at `report-bug/app.tsx:812`, Slack import, project icons) stays there and moves to `FileDropZone`.

Neighbours:

- Report Bug's "Capturing view…" tile shimmers through `.report-bug-shimmer`; the CSS is counted in [Empty and loading states](empty-loading-states.md), the tile here.
- The classes of Report Bug's remove buttons (`872`, `947`) and image caption (`861`) are counted in [Scrims](scrims.md) and [Hover reveal](hover-reveal.md); the buttons themselves (`869`, `944`) and the preview buttons that fill the tiles (`839`, `923`) are counted here. They go away with the tiles.
- The raw `HugeiconsIcon` on Tasks' comment attach button (`task-activity.tsx:592`) is counted in [Icons](icons.md); the raw attach `<button>` in `new-task-dialog.tsx:743` is an icon button.

## Spot it

| Variant | What it looks like | Sites |
| --- | --- | --- |
| Composer chip | `FILE_ATTACHMENT_PILL_CLASS` (`inline-flex h-8 max-w-64 … rounded-lg border border-border bg-surface-raised … shadow-xs`) with `FileChipIcon`, `FileChipLabel` and 20 px `FILE_CHIP_ACTION_CLASS` buttons | [`AttachmentPreview.tsx:46`](../../../apps/app/src/components/promptbox/AttachmentPreview.tsx), used for ready files (560) and by `FileUploadPreview` (236, used at 631). Its raw buttons: the name that opens the file (`FileAttachmentName`, 225), Retry and Cancel or Remove (`FILE_CHIP_ACTION_CLASS`, 270, 280), and the ready chip's Remove over its glyph (`group/attachment-remove-file`, 573) |
| Composer image tile | A 96 × 64 px (`h-16 w-24`) image with a status strip, a retry button and a round remove button on `bg-black/55` | `ImageUploadPreview` ([`AttachmentPreview.tsx:130`](../../../apps/app/src/components/promptbox/AttachmentPreview.tsx), tile at 156: Retry in the strip at 181, the round Cancel or Remove at 193) and the ready image tiles (449: the image button that opens the lightbox and drags as an image anchor at 413, the round Remove at 464) |
| Chip spinner | `Icon name="Loading"` with `animate-spin` in a chip, a tile strip or the collapsed count | `AttachmentPreview.tsx` 77, 168, 387 |
| Screenshot tile | `h-[74px] w-[124px]` (or `w-[108px]`, `w-[104px]`) tiles with a hover-revealed `bg-black/65` remove circle, plus dashed "Add image" and "Retry capture" tiles | [`standalone-plugins/report-bug/app.tsx`](../../../standalone-plugins/report-bug/app.tsx) 832, 838, 886, 898, 921, 965. Inside the tiles, a preview button fills each one (`block size-full cursor-pointer`, 839 and 923) and the round remove sits on top ("Exclude viewport screenshot" 869, "Remove {filename}" 944) |
| Attach input | `<input type="file" multiple className="hidden">` with a `ref`, opened by an attach button | [`PromptBoxInternal.tsx:4464`](../../../apps/app/src/components/promptbox/PromptBoxInternal.tsx), [`MessageComposer.tsx:1218`](../../../plugins/team-chat/app/MessageComposer.tsx), [`new-task-dialog.tsx:755`](../../../plugins/tasks/views/manage/new-task-dialog.tsx), [`plugins/tasks/views/detail/index.tsx:654`](../../../plugins/tasks/views/detail/index.tsx), [`task-activity.tsx:569`](../../../plugins/tasks/views/activity/task-activity.tsx) |

```tsx
// Composer chip while uploading — apps/app/src/components/promptbox/AttachmentPreview.tsx:248
<span role="status" aria-label={`${retry ? "Failed to upload" : "Uploading"} ${file.name}`} className={FILE_ATTACHMENT_PILL_CLASS}>
  <FileChipIcon state={retry ? "failed" : "uploading"} />
  <FileChipLabel name={file.name} status={retry ? … : "Uploading…"}>{file.name}</FileChipLabel>
  {retry ? <button aria-label={`Retry upload of ${file.name}`} onClick={retry} className={FILE_CHIP_ACTION_CLASS}>…</button> : null}
  {cancel ? <button aria-label={`${retry ? "Remove" : "Cancel upload of"} ${file.name}`} onClick={cancel} className={FILE_CHIP_ACTION_CLASS}>…</button> : null}
</span>

// Screenshot tile — standalone-plugins/report-bug/app.tsx:921
<div className="group relative h-[74px] w-[108px] shrink-0 overflow-hidden rounded-md border border-border bg-muted/40">
  …
  <button className="absolute top-1 right-1 inline-flex size-5 … rounded-full bg-black/65 text-white opacity-0 … group-hover:opacity-100">…</button>
</div>
```

## Recipe

| Where | Import |
| --- | --- |
| `apps/app`, `packages/*`, `standalone-plugins/*` | `import { AttachmentChip, type AttachmentStatus } from "@omnyo/shared-ui/attachment-chip";` |
| `plugins/*` (bundled) | `import { AttachmentChip, type AttachmentStatus } from "@/components/ui/attachment-chip";` |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/attachment-chip.json` (pulls in `button`, `focus-ring`, `icon`, `progress` and `utils`), then import from `@/components/ui/attachment-chip` |

### Map the composer chip

| `AttachmentPreview.tsx` | `AttachmentChip` |
| --- | --- |
| `FILE_ATTACHMENT_PILL_CLASS` on a `span` | The chip itself; delete the constant |
| `FileChipIcon state="ready"` (`FileText` on `bg-state-hover`) | Nothing; the chip draws `File` on `bg-state-hover` |
| `FileChipIcon state="uploading"` (spinning `Loading`) | `status={{ phase: "uploading" }}`; the chip shows its upload bar instead of a spinner |
| `FileChipIcon state="failed"` | `status={{ phase: "failed", message: error ?? "Upload failed", onRetry: retry }}` |
| `FileChipLabel` name | `name` |
| `FileChipLabel` extension line (`fileExtensionLabel`) | `detail`, for example `detail={fileExtensionLabel(name) ?? undefined}`, or the size when you have it |
| "Uploading…" status line | Nothing; while uploading the chip shows "Uploading" (or the percent, from `status.progress`) where `detail` goes, and its bar under the name |
| Retry button with `FILE_CHIP_ACTION_CLASS` | `status.onRetry` |
| Remove or cancel button with `FILE_CHIP_ACTION_CLASS` | `onRemove` (it cancels an upload too); delete the constant |
| `role="status"`, `aria-label`, `aria-description` on the pill | Delete; the chip names itself from `name` and the status |

```tsx
// After — FileUploadPreview
<AttachmentChip
  name={file.name}
  status={retry ? { phase: "failed", message: error ?? "Upload failed", onRetry: retry } : { phase: "uploading" }}
  onRemove={cancel}
/>

// After — a ready file
<AttachmentChip name={attachment.name} detail={fileExtensionLabel(attachment.name) ?? undefined} onRemove={onRemoveAttachment ? () => onRemoveAttachment(attachment) : undefined} />
```

Keep the row wrapper (`flex flex-wrap gap-1.5`). The chip has no slot for two things the composer's ready chip does today, so for now move only `FileUploadPreview` and leave ready chips on `FILE_ATTACHMENT_PILL_CLASS` (see Open questions):

- The ready chip's name is a button that opens the file (`FileAttachmentName`, line 209). `name` is a string.
- Each ready chip sits in `ContextMenuTrigger asChild` (551). `AttachmentChip` spreads other props onto its root `span`, so the trigger's handlers reach it. It is not a `forwardRef` component, and its props type (`ComponentPropsWithoutRef<"span">`) leaves `ref` out; under React 19 a `ref` arrives as a prop and the spread puts it on the `span`, so it may work at runtime. Prove it with a test (right-click opens the menu) before you move these chips.

### Image tiles

`AttachmentChip` has a 24 px `thumbnailSrc` but no tile layout. The composer draws 96 × 64 px tiles; Report Bug draws 124, 108 and 104 × 74 px tiles. Do not keep both hand-made tiles and do not stretch the chip into a tile with `className`.

1. Add a tile layout to `AttachmentChip` first, in `packages/shared-ui`, with its catalog specimen (Components → Attachment chip) and a line on the [component page](../components/attachment-chip.md). What the two tiles share: `rounded-md`, `border border-border`, a cover image, the status on a strip along the bottom, a round remove button in the top-right corner over the image (use the [Scrims](scrims.md) control-over-image recipe), Retry in the strip when failed. They differ in size, which the change has to settle once.
2. Move the composer tiles (`ImageUploadPreview`, and the ready image tiles at 411–480: the image button at 413 and its round Remove at 464) and Report Bug's screenshot tiles (with their preview buttons at 839 and 923 and round removes at 869 and 944) onto it.
3. Report Bug's dashed "Add image" and "Retry capture" tiles (886, 898, 965) are an attach button and a retry action, not files. Make them a `Button variant="outline"` with the glyph and label, or `FileDropZone multiple` for "Add image" as [the pattern](../patterns/attachments.md) suggests for Report Bug.

### Chip spinners

They go with the chip or tile: the chip's own upload bar replaces the spinner at 77; the tile strip's spinner (168) goes with the tile layout. The collapsed count (387, `Paperclip` with a count and a spinner while uploading) is not a chip; it keeps a spinner, which becomes `Spinner size="sm"` once [Spinners](spinners.md) lands.

### Attach input

Keep one hidden input per attach button, as the pattern does:

The pattern's snippet draws a `Plus`; every attach button in the app uses `Paperclip`, so this example keeps `Paperclip` (see Open questions). Do not change the glyph while you move an input.

```tsx
// Pattern — docs/design-system/patterns/attachments.md, Anatomy 2c and 2d
<input ref={fileInputRef} type="file" multiple hidden onChange={(event) => { add([...(event.target.files ?? [])]); event.target.value = ""; }} />
<Button data-attach="" variant="ghost" size="icon" aria-label="Attach files" className="text-muted-foreground" onClick={() => fileInputRef.current?.click()}>
  <Icon name="Paperclip" aria-hidden="true" />
</Button>
```

| Site | Change |
| --- | --- |
| `PromptBoxInternal.tsx:4464` | Already clears `value` (line 3860) and has `aria-label`; swap `className="hidden"` for `hidden`. |
| `MessageComposer.tsx:1218` | Swap to `hidden`; the attach button is already a `Button size="icon-sm"`. |
| `new-task-dialog.tsx:755` | Swap to `hidden` and drop `aria-hidden`/`tabIndex` (a `hidden` input is out of the tab order and the tree). Its attach button is a raw `<button>`; move it to `Button`. |
| `plugins/tasks/views/detail/index.tsx:654` | Swap to `hidden`. |
| `task-activity.tsx:569` | Swap to `hidden`; its attach button shows a raw `HugeiconsIcon` ([Icons](icons.md)). |

Add `data-attach` to the attach button and move focus to it, or to the next chip's Remove, after a chip is removed (pattern rule 4).

## Leave alone

Decide first; see Open questions.

| Site | Why |
| --- | --- |
| `apps/app/src/components/thread/timeline/ConversationAttachments.tsx` 353, 367, 378 (`INTERACTIVE_ATTACHMENT_PILL_CLASS`, line 74) and the sent image at 218 | Files already sent in a message: `rounded-full` pills that open the file, download it (`href`, `target="_blank"`) or open a local path, and image thumbnails in `ContextMenuTrigger asChild` that open the app's `ImageLightbox`. The chip is for files not yet sent. |
| `plugins/tasks/views/detail/attachments.tsx:181` `AttachmentsGrid` (`fileCard` link at 266, `imageTile` button at 324) | Saved files shown as download links with a context menu and a lightbox. Not chips. Its remove button (220, both variants), remove scrim (216) and hover caption (336, 338) are curated sites below, so they are counted. |
| `plugins/tasks/views/activity/task-activity.tsx:141` `FileAttachmentCard` (link at 143), `ImageAttachmentFigure` (162, button at 192) | A saved file as a download link, and a saved image thumbnail that opens the lightbox. |
| `plugins/team-chat/app/ChannelTimeline.tsx:698` | A sent file as a download link; [Cards](cards.md) hands it here. |
| Team Chat `MessageComposer.tsx:1117`, Tasks `StagedAttachmentChip` | Already on the chip. |
| `PromptImageAnchorPill` | An inline mention of an image inside the editor text, not a chip. |
| `automations/workflow-panel.tsx`, `ProjectIconSettings.tsx` | One file for a setting: `FileDropZone` on its own ([Other native inputs](other-native-inputs.md)). |

## Check your work

- Run the tests near what you changed through the build queue:
  - `node scripts/build-queue.mjs --label attachments -- pnpm --filter @omnyo/app exec vitest run src/components/promptbox/AttachmentPreview.test.tsx src/components/ui/attachment-chip.test.tsx src/components/promptbox/PromptBoxInternal.test.tsx`
  - `node scripts/build-queue.mjs --label attachments -- pnpm --filter omnyo-plugin-tasks exec vitest run views/manage/manage.test.tsx views/detail/attachments.test.tsx views/activity/task-activity.test.tsx`
  - `node scripts/build-queue.mjs --label attachments -- pnpm --filter omnyo-plugin-omnyo--report-bug exec vitest run tests/app.test.tsx`
  - `omnyo-plugin-team-chat` (`test/app.test.tsx`) for the composer input.
- Names change: the composer's "Cancel upload of {name}" becomes the chip's "Remove {name}", and its `role="status"` label "Uploading {name}" becomes the chip's own. Update tests that query those names.
- Catalog: Components → Attachment chip (`components--attachment-chip--overview`) and Patterns → Attachments. Compare ready, uploading, failed with Retry, and (once added) the tile.
- Light and dark: the failed edge `border-destructive/40` and glyph `bg-destructive/10`; remove buttons over light and dark screenshots.
- Coarse pointer: the chip grows from 32 to 40 px and its buttons to 36 px; the hand-made 16 and 20 px remove buttons did not grow.
- Forced colours: the chip's border and the upload bar (`Highlight`) stay; check the tile's remove button keeps a visible edge.
- Keyboard: Tab reaches Remove and Retry; after Remove, focus lands on the next chip or the attach button.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "composer-chip-parts",
      "pattern": "^\\s*(?:const|function)\\s+(?:FILE_ATTACHMENT_PILL_CLASS|FILE_CHIP_ACTION_CLASS|FileChipIcon|FileChipLabel|FileAttachmentName|FileUploadPreview|ImageUploadPreview)\\b",
      "paths": ["apps/app/src/components/promptbox/AttachmentPreview.tsx"],
      "fileTypes": ["tsx"],
      "note": "The composer's own chip and tile parts. `AttachmentChip`; delete each part when its last use moves."
    },
    {
      "id": "composer-image-tile",
      "pattern": "\\bh-16 w-24\\b",
      "paths": ["apps/app/src/components/promptbox/AttachmentPreview.tsx"],
      "fileTypes": ["tsx"],
      "note": "The composer's 96 × 64 px image tiles. A tile layout of `AttachmentChip`, once added."
    },
    {
      "id": "composer-remove-scrim",
      "pattern": "\\bbg-black/55\\b",
      "paths": ["apps/app/src/components/promptbox/AttachmentPreview.tsx"],
      "fileTypes": ["tsx"],
      "note": "The scrim fill of the remove buttons over composer images (the buttons are composer-tile-buttons; their class lines are in Focus rings). They go with the tile; if a tile stays, use the Scrims control-over-image recipe."
    },
    {
      "id": "composer-spinner",
      "pattern": "(?<![\\w-])animate-spin(?![\\w-])",
      "paths": ["apps/app/src/components/promptbox/AttachmentPreview.tsx"],
      "fileTypes": ["tsx"],
      "note": "Spinners in chips, tiles and the collapsed count. The chip's upload bar replaces the first two."
    },
    {
      "id": "report-bug-tile",
      "pattern": "\\bh-\\[74px\\] w-\\[\\d+px\\]",
      "paths": ["standalone-plugins/report-bug/app.tsx"],
      "fileTypes": ["tsx"],
      "note": "Report Bug's screenshot tiles and its add and retry tiles."
    },
    {
      "id": "composer-chip-buttons",
      "tag": "button",
      "pattern": "group/attachment-remove-file|className=\\{FILE_CHIP_ACTION_CLASS\\}|openAttachment\\(\\{ name, path, projectId \\}\\)",
      "paths": ["apps/app/src/components/promptbox/AttachmentPreview.tsx"],
      "fileTypes": ["tsx"],
      "note": "Raw buttons of the composer chip: the name that opens the file, Retry, Cancel or Remove. AttachmentChip's name, status.onRetry and onRemove (FileUploadPreview now; ready chips after the Open question)."
    },
    {
      "id": "composer-tile-buttons",
      "tag": "button",
      "pattern": "group/attachment-remove-image|cursor-zoom-in|className=\"inline-flex size-4 items-center justify-center rounded transition-colors",
      "paths": ["apps/app/src/components/promptbox/AttachmentPreview.tsx"],
      "fileTypes": ["tsx"],
      "note": "Raw buttons of the composer image tiles: the ready image that opens the lightbox and drags as an anchor, Retry in the upload strip, and the round remove over the image. They move with the tile once AttachmentChip has a tile layout."
    },
    {
      "id": "report-bug-tile-buttons",
      "tag": "button",
      "pattern": "className=\"block size-full cursor-pointer|rounded-full bg-black/65",
      "paths": ["standalone-plugins/report-bug/app.tsx"],
      "fileTypes": ["tsx"],
      "note": "The preview button that fills each Report Bug screenshot tile and the hover-revealed round remove on it. They move with the tile."
    },
    {
      "id": "sent-and-saved-files",
      "leave": true,
      "tag": "a|button",
      "pattern": "INTERACTIVE_ATTACHMENT_PILL_CLASS|relative cursor-zoom-in overflow-hidden rounded-md border|href=\\{attachmentDownloadUrl\\(attachment\\.id\\)\\}|aria-label=\\{`View \\$\\{attachment\\.fileName\\}`\\}|onClick=\\{\\(\\) => (?:set|open)Lightbox\\(attachment\\)\\}|href=\\{file\\.downloadUrl\\}",
      "paths": [
        "apps/app/src/components/thread/timeline/ConversationAttachments.tsx",
        "plugins/tasks/views/activity/task-activity.tsx",
        "plugins/tasks/views/detail/attachments.tsx",
        "plugins/team-chat/app/ChannelTimeline.tsx"
      ],
      "fileTypes": ["tsx"],
      "note": "Leave: files already sent or saved (sent pills and images in a message, Tasks' saved download links and image tiles, Team Chat's sent download links). AttachmentChip is for files not yet sent; the Open question on sent and saved files leaves them as they are."
    },
    {
      "id": "attach-input",
      "pattern": "\\btype=\"file\"",
      "paths": [
        "apps/app/src/components/promptbox/PromptBoxInternal.tsx",
        "plugins/team-chat/app/MessageComposer.tsx",
        "plugins/tasks/views/manage/new-task-dialog.tsx",
        "plugins/tasks/views/detail/index.tsx",
        "plugins/tasks/views/activity/task-activity.tsx"
      ],
      "fileTypes": ["tsx"],
      "note": "Hidden file inputs beside chat and comment boxes. Match the Attachments pattern: `hidden`, clear `value`, a shared attach `Button`."
    }
  ],
  "sites": [
    {
      "file": "plugins/tasks/views/detail/attachments.tsx",
      "symbol": "removeButton image variant (195)",
      "note": "A round `bg-black/55 … text-white` remove button over a saved image, handed here by Scrims. Not a chip: swap the classes as in Scrims recipe B (`bg-media-scrim text-media-scrim-foreground hover:bg-media-scrim-hover`). The same `button` (199) draws the file variant (196), a plain icon remove; Icon buttons excludes this file, so it is counted here too: make it `Button variant=\"ghost\" size=\"icon-xs\"`.",
      "lines": [199]
    },
    {
      "file": "plugins/tasks/views/detail/attachments.tsx",
      "symbol": "image file name caption (317)",
      "note": "A caption on ink 55 % (`style` at 338) shown on hover or focus, handed here by Scrims and Hover reveal. Swap the inline style for `bg-media-scrim text-media-scrim-foreground` (Scrims recipe C) and keep it visible on focus."
    },
    {"file": "apps/app/src/components/promptbox/editor/PromptImageAnchorPill.tsx", "symbol": "Inline image preview", "lines": [356], "note": "Keep the dedicated inline image preview.", "leave": true}
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**37 matching lines in 7 files** (app 23 · standalone plugins 10 · plugins 4), plus 2 listed by hand.

### `composer-chip-parts` — 7 lines in 1 files

The composer's own chip and tile parts. `AttachmentChip`; delete each part when its last use moves.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/AttachmentPreview.tsx](../../../apps/app/src/components/promptbox/AttachmentPreview.tsx) | 44, 56, 81, 104, 130, 209, 236 |

### `composer-image-tile` — 2 lines in 1 files

The composer's 96 × 64 px image tiles. A tile layout of `AttachmentChip`, once added.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/AttachmentPreview.tsx](../../../apps/app/src/components/promptbox/AttachmentPreview.tsx) | 156, 464 |

### `composer-remove-scrim` — 2 lines in 1 files

The scrim fill of the remove buttons over composer images (the buttons are composer-tile-buttons; their class lines are in Focus rings). They go with the tile; if a tile stays, use the Scrims control-over-image recipe.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/AttachmentPreview.tsx](../../../apps/app/src/components/promptbox/AttachmentPreview.tsx) | 200, 483 |

### `composer-spinner` — 3 lines in 1 files

Spinners in chips, tiles and the collapsed count. The chip's upload bar replaces the first two.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/AttachmentPreview.tsx](../../../apps/app/src/components/promptbox/AttachmentPreview.tsx) | 75, 168, 400 |

### `report-bug-tile` — 6 lines in 1 files

Report Bug's screenshot tiles and its add and retry tiles.

| File | Lines |
| --- | --- |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 832, 838, 883, 895, 918, 962 |

### `composer-chip-buttons` — 4 elements in 1 files

Raw buttons of the composer chip: the name that opens the file, Retry, Cancel or Remove. AttachmentChip's name, status.onRetry and onRemove (FileUploadPreview now; ready chips after the Open question).

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/AttachmentPreview.tsx](../../../apps/app/src/components/promptbox/AttachmentPreview.tsx) | 225, 270, 280, 531 |

### `composer-tile-buttons` — 4 elements in 1 files

Raw buttons of the composer image tiles: the ready image that opens the lightbox and drags as an anchor, Retry in the upload strip, and the round remove over the image. They move with the tile once AttachmentChip has a tile layout.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/AttachmentPreview.tsx](../../../apps/app/src/components/promptbox/AttachmentPreview.tsx) | 181, 193, 427, 473 |

### `report-bug-tile-buttons` — 4 elements in 1 files

The preview button that fills each Report Bug screenshot tile and the hover-revealed round remove on it. They move with the tile.

| File | Lines |
| --- | --- |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 839, 866, 920, 941 |

### `attach-input` — 5 lines in 5 files

Hidden file inputs beside chat and comment boxes. Match the Attachments pattern: `hidden`, clear `value`, a shared attach `Button`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/PromptBoxInternal.tsx](../../../apps/app/src/components/promptbox/PromptBoxInternal.tsx) | 4530 |
| [plugins/tasks/views/activity/task-activity.tsx](../../../plugins/tasks/views/activity/task-activity.tsx) | 569 |
| [plugins/tasks/views/detail/index.tsx](../../../plugins/tasks/views/detail/index.tsx) | 677 |
| [plugins/tasks/views/manage/new-task-dialog.tsx](../../../plugins/tasks/views/manage/new-task-dialog.tsx) | 755 |
| [plugins/team-chat/app/MessageComposer.tsx](../../../plugins/team-chat/app/MessageComposer.tsx) | 1291 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [plugins/tasks/views/detail/attachments.tsx](../../../plugins/tasks/views/detail/attachments.tsx) | `removeButton image variant (195)`, lines 199 | A round `bg-black/55 … text-white` remove button over a saved image, handed here by Scrims. Not a chip: swap the classes as in Scrims recipe B (`bg-media-scrim text-media-scrim-foreground hover:bg-media-scrim-hover`). The same `button` (199) draws the file variant (196), a plain icon remove; Icon buttons excludes this file, so it is counted here too: make it `Button variant="ghost" size="icon-xs"`. |
| [plugins/tasks/views/detail/attachments.tsx](../../../plugins/tasks/views/detail/attachments.tsx) | `image file name caption (317)` | A caption on ink 55 % (`style` at 338) shown on hover or focus, handed here by Scrims and Hover reveal. Swap the inline style for `bg-media-scrim text-media-scrim-foreground` (Scrims recipe C) and keep it visible on focus. |

## Left alone on purpose

9 more sites match this family but stay as they are, for the reason in each rule, plus 1 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `sent-and-saved-files` — 9 elements in 4 files

Leave: files already sent or saved (sent pills and images in a message, Tasks' saved download links and image tiles, Team Chat's sent download links). AttachmentChip is for files not yet sent; the Open question on sent and saved files leaves them as they are.

| File | Lines |
| --- | --- |
| [apps/app/src/components/thread/timeline/ConversationAttachments.tsx](../../../apps/app/src/components/thread/timeline/ConversationAttachments.tsx) | 223, 368, 382, 393 |
| [plugins/tasks/views/activity/task-activity.tsx](../../../plugins/tasks/views/activity/task-activity.tsx) | 143, 192 |
| [plugins/tasks/views/detail/attachments.tsx](../../../plugins/tasks/views/detail/attachments.tsx) | 245, 305 |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 698 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/promptbox/editor/PromptImageAnchorPill.tsx](../../../apps/app/src/components/promptbox/editor/PromptImageAnchorPill.tsx) | `Inline image preview`, lines 356 | Keep the dedicated inline image preview. |

<!-- inventory:end -->

## Open questions

- **Owner:** `AttachmentChip` has no tile layout (`packages/shared-ui/src/components/ui/attachment-chip.tsx:17`), but the composer (96 × 64 px, `AttachmentPreview.tsx:156`) and Report Bug (124, 108 and 104 × 74 px, `report-bug/app.tsx:832`) both show images as tiles. Which size does a tile take? **Until decided:** leave both kinds of image tile and their spinners, scrims and remove buttons hand-written; move only file chips.
- The composer's ready chip opens the file when its name is clicked (`FileAttachmentName`, `AttachmentPreview.tsx:209`) and sits in `ContextMenuTrigger asChild` (`:551`), but `AttachmentChip` takes `name` as a string (`attachment-chip.tsx:27`) and its props type leaves `ref` out (`:26`). **Until decided:** move only `FileUploadPreview` (uploading and failed files) onto the chip and leave ready chips on `FILE_ATTACHMENT_PILL_CLASS`.
- **Owner:** Sent and saved files have no shared component: [Attachment chip](../components/attachment-chip.md) is for files not yet sent, yet [Scrims](scrims.md), [Hover reveal](hover-reveal.md) and [Cards](cards.md) hand `plugins/tasks/views/detail/attachments.tsx` 216, 336, 338 and `plugins/team-chat/app/ChannelTimeline.tsx:702` to this family. Does a sent or saved file get its own component? **Until decided:** apply the [Scrims](scrims.md) control-over-image recipe to the Tasks lines and leave every sent or saved file link as it is (Leave alone).
- The catalog's Attachments example draws the attach button with `Icon name="Plus"` (`apps/app/.ladle/catalog/examples/attachments.tsx:100`, and the [pattern](../patterns/attachments.md) copies it), while every attach button in the app uses `Paperclip` (`PromptBoxActionsMenu.tsx:234`, `MessageComposer.tsx:1233`, `new-task-dialog.tsx:751`, `plugins/tasks/views/detail/index.tsx:649`). **Until decided:** keep `Paperclip` on every attach button you touch.
