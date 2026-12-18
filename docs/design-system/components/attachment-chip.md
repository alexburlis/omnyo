# Attachment chip

Show one file and how its upload is going.

| | |
| --- | --- |
| Family | Media |
| Modules | `attachment-chip` |
| App import | `import { AttachmentChip, type AttachmentStatus } from "@omnyo/shared-ui/attachment-chip";` |
| Plugin import | `import { AttachmentChip, type AttachmentStatus } from "@/components/ui/attachment-chip";` Standalone plugins in this repository import `@omnyo/shared-ui/attachment-chip` like the app. A plugin built outside this repository installs [`attachment-chip.json`](../../../packages/plugin-registry/r/attachment-chip.json), which pulls in `button`, `focus-ring`, `icon`, `progress` and `utils`. |
| Source | [`attachment-chip.tsx`](../../../packages/shared-ui/src/components/ui/attachment-chip.tsx) |
| Catalog | Components → Attachment chip (`components--attachment-chip--overview`), example [`attachment-chip.tsx`](../../../apps/app/.ladle/catalog/examples/attachment-chip.tsx), page [`attachment-chip.stories.tsx`](../../../apps/app/src/components/ui/attachment-chip.stories.tsx). The [Attachments pattern](../patterns/attachments.md) puts chips under a text area with an attach button and a drop zone. |
| Tests | [`attachment-chip.test.tsx`](../../../apps/app/src/components/ui/attachment-chip.test.tsx) |

## Use it for

- One file that is waiting to be sent, such as under a text area or in a form.
- Showing how its upload is going: ready, uploading (with or without a known amount) or failed.
- Letting the person remove a file, cancel its upload or retry it.

The chip only draws what you pass. Your code keeps the list, runs the upload and passes each file's status.

## Use something else when

| You want | Use |
| --- | --- |
| To take a file in the first place | [File drop zone](file-drop-zone.md), or the [Attachments pattern](../patterns/attachments.md) for an attach button beside a text box |
| A file that was already sent | Show it in the message; the chip is for files not yet sent |
| A word that labels something | [Badge](badge.md) |
| How far along a task that is not an upload is | [Progress](progress.md) |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `AttachmentChip` | component | One file: glyph or thumbnail, name, detail, status, Retry and Remove. |
| `AttachmentStatus` | type | `{ phase: "ready" }` \| `{ phase: "uploading"; progress?: number }` \| `{ phase: "failed"; message: string; onRetry?: () => void }`. `progress` is 0 to 100; leave it out when the size is unknown. |

## Props

Every `span` attribute except `children` passes through to the root `span` (the type is `Omit<ComponentPropsWithoutRef<"span">, "children">`), spread after the chip's own attributes, so a passed `tabIndex` or `data-*` replaces the chip's. It is not a `forwardRef` component, and the props type leaves out `ref`. On React 19 a `ref` is an ordinary prop, so the one a Radix `asChild` trigger adds (for example `ContextMenuTrigger asChild` around the chip, as the composer does) reaches the root `span` through the spread, together with the trigger's handlers and `data-state`.

The root carries `data-slot="attachment-chip"` (Retry finds the chip through it), `data-phase="ready" | "uploading" | "failed"` and `tabIndex={-1}`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `name` | `string` | required | The file name. Cut with an ellipsis; the full name is the `title`. Also used in every accessible name. |
| `detail` | `string` | none | Shown while ready, usually the size ("2.4 MB"). Hidden while uploading and failed. |
| `thumbnailSrc` | `string` | none | A 24 px picture in place of the file glyph. Not shown when failed. |
| `status` | `AttachmentStatus` | `{ phase: "ready" }` | Decides the picture, the text, the bar and the buttons. |
| `disabled` | `boolean` | `false` | Disables Retry and Remove. The chip itself does not change. |
| `onRemove` | `() => void` | none | Shows the Remove button. Use it to cancel an upload too. |
| `className` | `string` | none | Merged last. For placing the chip; see [Rules](#rules). |

Retry shows only when `status.phase === "failed"` and `status.onRetry` is set.

## Variants and sizes

There are no variants. The status picks the layout.

| Part | Fine pointer | Coarse pointer (`pointer-coarse:`, phones and tablets) |
| --- | --- | --- |
| Chip, ready or uploading | `h-8` 32 px, at most `max-w-64` 256 px | `h-10` 40 px |
| Chip, failed | `min-h-8` 32 px with `py-1`, at most `max-w-80` 320 px; 40 px with a one-line message, taller with a two-line one (`line-clamp-2`) | `min-h-10` 40 px; 46 px with Retry (catalog) |
| Leading glyph or thumbnail | 24 px (`size-6`), `rounded-md` 6 px, glyph 14 px | same |
| Remove | `Button variant="ghost" size="icon-xs"`: 20 px, glyph 14 px | 36 px |
| Retry | `Button variant="soft" size="xs"`: 20 px high, `text-caption` | 36 px high |
| Upload bar | 2 px (`h-0.5`) along the bottom edge, no track | same |

| Part | Classes and tokens |
| --- | --- |
| Frame | `inline-flex items-center gap-2 px-1 rounded-lg` (8 px), `border`, `bg-surface-raised`, `shadow-xs`, `overflow-hidden` |
| Edge | `border-border`; failed `border-destructive/40` |
| Name | `text-xs` (12 px; 14 px on a phone), `text-foreground`, `truncate` |
| Detail | `text-2xs` (10 px; 11 px on a phone), `tabular-nums`, `text-muted-foreground`; failed `text-destructive-text`, up to 2 lines (`line-clamp-2`) |
| File glyph | `Icon name="File"` on `bg-state-hover`, `text-muted-foreground` |
| Failed glyph | `Icon name="AlertCircle"` on `bg-destructive/10`, `text-destructive-text` |
| Thumbnail | `object-cover`, `border-border-hairline`; `opacity-50` while uploading |
| Bar | `Progress` with `rounded-none bg-transparent`; its fill is `bg-foreground` |

A row of chips wraps: put them in `flex flex-wrap gap-2`.

## States

| State | Looks like | Driven by |
| --- | --- | --- |
| Ready | Glyph or thumbnail, name, detail, Remove | `status` omitted or `{ phase: "ready" }` |
| Uploading, amount known | Thumbnail at 50%, text `N%` (rounded) in place of the detail, bar fills from the left | `{ phase: "uploading", progress }` |
| Uploading, amount unknown | Text "Uploading", indeterminate sweep along the bar | `{ phase: "uploading" }` |
| Failed | Red edge, warning glyph in place of the thumbnail, message under the name, Retry when given | `{ phase: "failed", message, onRetry? }` |
| Disabled | Retry and Remove at 50% and inert (Button's `disabled`) | `disabled` |
| Hover, pressed | Only on the buttons (Button `ghost` and `soft`) | — |
| Focus | The buttons draw `FOCUS_RING_CLASS`. The chip has the same class, so it draws the ring when Retry moves focus to it and the browser treats that focus as visible (Retry pressed from the keyboard) | focus |
| Forced colours | The bar fill is repainted with `Highlight` (`[data-slot="progress-fill"]` rule in `theme.css`); the edge follows the system colour | — |

Motion: the bar fill moves with `PROGRESS_FILL_TRANSITION` (`slow` on `smooth`, none under Reduce Motion); the indeterminate sweep becomes a static fill under Reduce Motion ([Motion](../foundations/motion.md)). Status changes do not animate.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | Moves to Retry, when it shows, then to Remove. The chip itself is skipped (`tabIndex={-1}`). |
| Return or Space | Presses the focused button. |

| Part | Role and name |
| --- | --- |
| Remove | `button`, "Remove {name}" (also while uploading) |
| Retry | `button`, "Retry upload of {name}". Pressing it moves focus to the chip first, because the button disappears. |
| Upload bar | `progressbar` (Radix), "Uploading {name}", `aria-valuenow` while the amount is known |
| Failure | A hidden `role="status"` span is always rendered (empty until the upload fails), so it reads "{name}: {message}" when the chip turns failed. The visible message is `aria-hidden` so it is not read twice; its full text is also its `title`. |
| Thumbnail | `alt=""`, `decoding="async"` |

You need to give nothing beyond `name`; every label is built from it.

## Touch and phones

On a coarse pointer the chip is 40 px and its buttons 36 px. On a phone (`max-md` and coarse) the name and detail text grow with the `text-xs` and `text-2xs` tokens. Nothing else changes.

## Rules

- Do keep the list, the upload and the status in your code; the chip only draws.
- Do pass `onRemove` for every file the person can take off, including during upload.
- Do put `onRetry` inside a failed status only when retrying can work; leave it out for a file that is too large.
- Do keep a failure `message` to one short line ("Upload failed", "Too large"). The failed chip sets only a minimum height (`min-h-8`, `attachment-chip.tsx:56`), so a second line makes it taller than its neighbours; the catalog's 40 and 46 px assume one line.
- Do let a failed file sit beside working ones; it never blocks the others (see the [Attachments pattern](../patterns/attachments.md)).
- Don't build a file pill with its own height, edge and buttons. That is this component.
- Don't pass `data-slot` or `tabIndex`: they replace the chip's own, and Retry finds the chip by `data-slot="attachment-chip"` to keep focus.
- `className` may place the chip (margin, `max-w-*` to narrow it). It may not change height, colour, radius or text size.

## Tokens it uses

| Token | Utility | Use |
| --- | --- | --- |
| `--surface-raised` | `bg-surface-raised` | Chip fill |
| `--border`, `--destructive` | `border-border`, `border-destructive/40` | Edge, failed edge |
| `--shadow-xs` | `shadow-xs` | Lift |
| `--radius-lg`, `--radius-md` | `rounded-lg` 8 px, `rounded-md` 6 px | Chip; glyph box and thumbnail |
| `--ring` | `FOCUS_RING_CLASS` (`outline-ring/80`) | Focus on the chip, Retry and Remove |
| `--state-hover` | `bg-state-hover` | File glyph box |
| `--destructive`, `--destructive-text` | `bg-destructive/10`, `text-destructive-text` | Failed glyph and message |
| `--muted-foreground` | `text-muted-foreground` | Glyph, detail, Remove |
| `--border-hairline` | `border-border-hairline` | Thumbnail edge |
| `--foreground` | `text-foreground`, `bg-foreground` | Name, bar fill |
| `--text-xs`, `--text-2xs`, `--text-caption` | `text-xs`, `text-2xs`, `text-caption` | Name, detail, Retry |

## Hand-written versions to replace

Family: `attachments`. Playbook: [migration/attachments.md](../migration/attachments.md).

How to recognise one: an `inline-flex h-8 … rounded-lg border … bg-surface-raised … shadow-xs` span with a 24 px glyph box, a truncated name, a status line and small `X` and `RotateCcw` buttons, often a constant such as `FILE_ATTACHMENT_PILL_CLASS`.

| Site | Symbol | Note |
| --- | --- | --- |
| `apps/app/src/components/promptbox/AttachmentPreview.tsx:46` | `FILE_ATTACHMENT_PILL_CLASS`, `FileChipIcon`, `FileChipLabel`, `FILE_CHIP_ACTION_CLASS` | The composer's own chip. Used for ready files (line 560) and by `FileUploadPreview` (line 236, used at 631). Its buttons are 20 px with `focus-visible:ring-1` instead of `Button`. Its cancel button is named "Cancel upload of {name}" (line 282); the chip always names it "Remove {name}" (`attachment-chip.tsx:91`), so update tests that look for the old name. |
| `apps/app/src/components/promptbox/AttachmentPreview.tsx:130` | `ImageUploadPreview` | A 96 × 64 px image tile (`w-24 h-16`) with its own spinner, retry and remove; the chip has no tile size. |

Already on the chip: Team Chat (`plugins/team-chat/app/MessageComposer.tsx:1117`) and Tasks (`plugins/tasks/components/staged-attachments.tsx:177`, `StagedAttachmentChip`, used by the new-task dialog and the activity composer).

Leave alone, or decide first (see [Open questions](#open-questions)):

- `apps/app/src/components/thread/timeline/ConversationAttachments.tsx:318`: sent file pills in a message (`rounded-full`, links). The chip is for files not yet sent.
- `plugins/tasks/views/detail/attachments.tsx:265` (`AttachmentsGrid`) and `plugins/tasks/views/activity/task-activity.tsx:141` (`FileAttachmentCard`): files already saved, shown as download links with a context menu.

## Example

```tsx
import { useState } from "react";
import { AttachmentChip, type AttachmentStatus } from "@omnyo/shared-ui/attachment-chip";

export function PendingFiles() {
  const [files, setFiles] = useState<{ id: string; name: string; status: AttachmentStatus }[]>([
    { id: "1", name: "trace.json", status: { phase: "uploading", progress: 45 } },
  ]);

  return (
    <div className="flex flex-wrap gap-2">
      {files.map((file) => (
        <AttachmentChip
          key={file.id}
          name={file.name}
          status={file.status}
          onRemove={() => setFiles((all) => all.filter(({ id }) => id !== file.id))}
        />
      ))}
    </div>
  );
}
```

## Open questions

- **Owner:** The catalog's former migration list put `ConversationAttachments` and the Tasks detail view under Attachments, but the chip is for files not yet sent and has no link, download or context-menu slot (`attachment-chip.tsx:17-34`). Should sent and saved files get a variant? **Until decided:** leave sent and saved file pills as they are (see [Hand-written versions to replace](#hand-written-versions-to-replace)) and use the chip only for files not yet sent.
