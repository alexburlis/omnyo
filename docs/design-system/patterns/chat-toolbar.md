# Chat toolbar

Put choices and the send action under a text area, like the composer.

| | |
| --- | --- |
| Family | Pattern |
| Components | [Card](../components/card.md), [Attachment chip](../components/attachment-chip.md), [Text area](../components/textarea.md), [Button](../components/button.md), [Select](../components/select.md), [Icon](../components/icon.md) |
| App import | `@omnyo/shared-ui/card`, `attachment-chip`, `textarea`, `button`, `select`, `icon` |
| Plugin import | The same modules under `@/components/ui/<module>`; each has a registry item in [`packages/plugin-registry/r`](../../../packages/plugin-registry/r) (`icon` installs the plugin flavor) |
| Example | [`examples/chat-toolbar.tsx`](../../../apps/app/.ladle/catalog/examples/chat-toolbar.tsx) (117 lines, `ChatToolbarExample`) |
| Catalog | Patterns → Chat toolbar (`patterns--chat-toolbar--overview`), page [`chat-toolbar.stories.tsx`](../../../apps/app/.ladle/catalog/chat-toolbar.stories.tsx) |
| Tests | No test of its own. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

A card with the attached files on top, a borderless text area that grows, and
one row of controls under it: Attach, a model choice, and a round Send that
turns into Stop while a run is busy.

## Use it for

- A box in your own panel where someone writes a message, with a few choices
  for it and a send button.
- A reply box in a plugin, or a prompt for a plugin's own tool.

## Use something else when

| You need | Use |
| --- | --- |
| To write to an Omnyo chat | The chat composer. It is the app's own component, not part of shared-ui. A plugin renders it with `ThreadChat` or `experimental_NewThreadComposer` from `@omnyo/plugin-sdk/app`. |
| To choose an Omnyo provider and model | `experimental_ProviderModelPicker` from `@omnyo/plugin-sdk/app` |
| One line of text | [Text field](../components/text-field.md) |
| Files only, with upload status and retry | [Attachments](attachments.md) |

The first three come from the catalog page's guide.

## Anatomy

| # | Part | Component and props in the example |
| --- | --- | --- |
| 1 | Frame | `Card` (variant `default`: `rounded-2xl border border-border bg-card shadow-card`) with `flex w-full max-w-xl flex-col` (at most 576 px wide) |
| 2 | Attached files | A `div` with `flex flex-wrap gap-1.5 px-3 pt-3 empty:hidden`, holding one `AttachmentChip` per file with `name` and `onRemove`. It collapses when there are no files. |
| 3 | Disabled group | `<fieldset disabled={offline} className="contents">` around parts 4 and 5. `contents` keeps it out of the layout. The chips stay outside it. |
| 4 | Text | `Textarea` with `ref`, `aria-label="Message"`, `placeholder` ("Ask anything", or "Mac Studio is offline" when offline), `value`, `onChange`, `onKeyDown`, and `className="max-h-48 resize-none border-0 px-3.5 pt-3 field-sizing-content"` |
| 5 | Control row | A `div` with `flex items-center gap-1 px-2 pt-1 pb-2` |
| 5a | File input | `<input type="file" multiple hidden>`; its `onChange` adds the names and clears `value` so the same file can be chosen again |
| 5b | Attach | `Button variant="ghost" size="icon" aria-label="Attach files"` with `className="text-muted-foreground"` and `Icon name="Plus"`; clicks the file input |
| 5c | Model | `Select` with `SelectTrigger aria-label="Model" className="w-auto min-w-0 gap-1"`, `SelectValue`, and `SelectContent` with three `SelectItem`s |
| 5d | Send or Stop | `Button size="icon"` with `variant` `default` (Send) or `secondary` (Stop), `aria-label` "Send" or "Stop run", `disabled={!running && !canSend}`, `className="ml-auto shrink-0 rounded-full"`, and `Icon` `ArrowUp` or `Square` |

The example's props:

| Prop | Type | Default | What it does |
| --- | --- | --- | --- |
| `defaultText` | `string` | `""` | Starting text |
| `defaultRunning` | `boolean` | `false` | Starts busy, showing Stop |
| `offline` | `boolean` | `false` | Disables the text and every control in the row |

`canSend` is true when the trimmed text is not empty or at least one file is
attached.

## Sizes

| Control | Mouse | Touch | Source |
| --- | --- | --- | --- |
| Attach and Send (`Button size="icon"`) | 28 px | 36 px | `size-7 pointer-coarse:size-9` |
| Model (`SelectTrigger`, default size) | 28 px | 36 px, 40 px on a phone | `COARSE_POINTER_INPUT_HEIGHT_CLASS` |
| Attachment chip | 32 px | 40 px | `AttachmentChip` |
| Text area | 60 px minimum, up to 192 px | Same | `Textarea` `min-h-[60px]`, `max-h-48` |

The catalog page lists Attach, model and Send together at 28 px and 36 px.

## States

| State | When | What shows |
| --- | --- | --- |
| Empty | No text and no files | Send is disabled. The catalog specimen is "Empty: Send is off". |
| Ready | Text that is not blank, or a file | Send is on. Return or Send clears the text and files and starts the run. |
| Busy | A run is going (`running`) | Stop (`secondary`, `Square`, "Stop run") takes Send's place. The text area, Attach and the model stay on, so the next message can be written, but Return does nothing: it neither sends nor adds a line. |
| Focus | The text area has focus | `Textarea`'s field ring: a 2 px `outline-ring/35` outline at offset 0. It has no border to colour, because the example sets `border-0`. |
| Disabled | `offline` | The fieldset disables the text area, Attach, the model and Send. The placeholder says "Mac Studio is offline". Chips stay removable. |
| Loading | Not shown | The example has no loading state. |
| Error | Not shown | The example has no failed-send state. |
| Long content | Long text | The text area grows with `field-sizing-content` up to `max-h-48` (192 px), then scrolls. `resize-none` hides the resize handle. Chips wrap onto more lines. |
| Phone | The catalog's Phone device | Controls take their touch sizes and the model list opens as a sheet. |

## Keyboard and screen readers

| Key or action | What happens | Where it comes from |
| --- | --- | --- |
| Return | Sends, unless a run is busy. It never adds a newline. | Example `isSend`: `Enter`, no Shift, not `nativeEvent.isComposing`, then `preventDefault()` |
| Return while an input method composes | Finishes the composed text; does not send | The `isComposing` check |
| Shift and Return | Starts a new line | `isSend` returns false |
| Tab | Text area, then Attach, the model and Send (skipped while it is disabled). Each chip's Remove comes before the text area. The hidden file input is not a stop. | DOM order |
| Return, Space, Up or Down on the model | Opens the list. Up and Down move, Return or Space picks one. On a phone the list opens as a sheet. | `Select` |
| Esc in the model list | Closes it and returns focus to the model | `Select` |
| Send and Stop | Stop takes Send's place, so focus stays on the same button. After Stop, focus moves to the text area. | Example `stop()` |
| Removing a file | Focus moves to the text area | Example `onRemove` |

Screen readers hear the text area as "Message", the buttons as "Attach files",
"Send" or "Stop run", the model as "Model" with its value, and each chip's
remove button as "Remove" and the file name.

## Touch and phones

- Every control in the row reaches 36 px on touch. Do not set heights.
- On a compact viewport `Select` draws its list as a sheet.
- Return on a phone keyboard sends too, because the handler does not check the
  pointer.

## Rules

1. Send is the only filled control (`variant="default"`). It is round, like the
   composer's.
2. Keep every control in the row one height, so the row lines up.
3. Turn Send on only when there is text or a file. Return sends; Shift and
   Return start a new line; never send while an input method is composing.
4. While a run is busy, put Stop where Send was. After Stop, focus the text
   area.
5. When the target is unavailable, disable the text and the row with one
   `fieldset disabled` and say why in the placeholder. Keep the chips outside
   it.
6. The text area has no border of its own; the card draws the edge.
7. Do not rebuild the Omnyo chat composer or its provider and model picker. Use
   the SDK components named above.

## Tokens

`max-w-xl` (576 px), `max-h-48` (192 px), `px-3.5 pt-3` on the text area,
`px-3 pt-3` and `gap-1.5` on the chips, `px-2 pt-1 pb-2` and `gap-1` on the
row, `rounded-full` and `text-muted-foreground` on buttons, and through the
components: `bg-card`, `shadow-card`, `border-border` (card), `bg-control-primary`
and `shadow-control-primary` (Send), `bg-secondary` (Stop), `border-input`
(the model trigger), `FIELD_FOCUS_RING_CLASS` (text area and model).

## Real screens

| Screen | Status | Notes |
| --- | --- | --- |
| [`plugins/team-chat/app/MessageComposer.tsx`](../../../plugins/team-chat/app/MessageComposer.tsx) | Partly follows | Uses `AttachmentChip` (line 1117), `VoiceInputTextarea` from the SDK (line 1133), Attach as `Button size="icon-sm"` with `Paperclip` (line 1226), and a failed send as `Notice role="alert" tone="error"` with a soft `xs` Retry (line 1074). Differs: a hand-written frame (`rounded-2xl border bg-surface-elevated shadow-md`, line 913), hand-written 24 px formatting buttons (`inline-flex h-6 min-w-6 … rounded-md`, line 986), and Send as `size="sm"` with the `Sent` icon and the word Send (line 1309) beside the hint "Enter to send · Shift+Enter for new line" (line 1306). |
| [`standalone-plugins/canvas/components/project-chat.tsx`](../../../standalone-plugins/canvas/components/project-chat.tsx) | Leave alone | Writes to an Omnyo chat, so it uses `ThreadChat` and `experimental_NewThreadComposer`, as it should. |
| `apps/app/src/components/promptbox/PromptBoxInternal.tsx` | Leave alone | The chat composer itself. The pattern copies its look. |

## Hand-written versions to replace

No family yet. The one site is Team Chat's composer frame and controls, listed
above. Its attachment parts are already on `AttachmentChip`; see
[Attachments](../migration/attachments.md) for the composer's other chips.

## Example

The full code is
[`apps/app/.ladle/catalog/examples/chat-toolbar.tsx`](../../../apps/app/.ladle/catalog/examples/chat-toolbar.tsx).
Its shape:

```tsx
const isSend = (event: KeyboardEvent) =>
  event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing;

<Card className="flex w-full max-w-xl flex-col">
  <div className="flex flex-wrap gap-1.5 px-3 pt-3 empty:hidden">
    {/* AttachmentChip name onRemove, which focuses the text area */}
  </div>
  <fieldset disabled={props.offline} className="contents">
    <Textarea ref={textRef} aria-label="Message" value={text} onChange={…} onKeyDown={…}
      className="max-h-48 resize-none border-0 px-3.5 pt-3 field-sizing-content" />
    <div className="flex items-center gap-1 px-2 pt-1 pb-2">
      <input ref={fileRef} type="file" multiple hidden onChange={…} />
      <Button variant="ghost" size="icon" aria-label="Attach files" className="text-muted-foreground">…</Button>
      <Select value={model} onValueChange={setModel}>…</Select>
      <Button variant={running ? "secondary" : "default"} size="icon"
        aria-label={running ? "Stop run" : "Send"} disabled={!running && !canSend}
        className="ml-auto shrink-0 rounded-full">…</Button>
    </div>
  </fieldset>
</Card>
```

## Open questions

- **The row does not line up on a phone.** The model `SelectTrigger` takes
  `COARSE_POINTER_INPUT_HEIGHT_CLASS` (`select.tsx:255`), 40 px on a phone,
  while Attach and Send stay at 36 px, so the catalog page's "28 px and 36 px"
  holds only on a tablet. **Until decided:** keep the components' sizes and set
  no heights; the 4 px step on a phone is accepted.
- **Icon button size.** `DESIGN.md` (line 297) gives icon-only actions
  `size="icon-xs"` or `"icon-sm"`; the example uses `size="icon"` (28 px) for
  Attach and Send, and Team Chat uses `icon-sm` (`MessageComposer.tsx:1226`).
  **Until decided:** in a chat toolbar follow the example, `size="icon"`, so
  the buttons match the 28 px model select (rule 2); elsewhere use
  `icon-xs` or `icon-sm`.
- **Shape and colour through `className`.** The example sets `rounded-full`
  on Send and `text-muted-foreground` on Attach through `className`, though
  shape and colour belong to the component; `Button` has no round size and no
  muted ghost. **Until decided:** copy those two `className` values exactly,
  and set no other colour or shape on the row's controls.
- **No failed-send state.** The example has none. **Until decided:** show a
  failed send as Team Chat does (`MessageComposer.tsx:1072–1080`): a
  `Notice role="alert" tone="error"` above the text area with a `soft` `xs`
  Retry in its `actions`.
- **No voice input.** **Until decided:** a plugin that needs voice puts the
  SDK's `experimental_VoiceInputTextarea` where the example has `Textarea`,
  with the same `className`, as Team Chat does (`MessageComposer.tsx:1133`).
