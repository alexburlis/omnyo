# Text area

Take several lines of text.

| | |
| --- | --- |
| Family | Fields |
| Modules | `textarea` |
| App import | `import { Textarea } from "@omnyo/shared-ui/textarea";` (name it with `Label` from `@omnyo/shared-ui/label`, see [Text field](text-field.md)) |
| Plugin import | `import { Textarea } from "@/components/ui/textarea";` Standalone plugins in this repository import `@omnyo/shared-ui/textarea` like the app. A plugin built outside this repository installs [`textarea.json`](../../../packages/plugin-registry/r/textarea.json) (pulls in `coarse-pointer-sizing`, `focus-ring`, `motion`, `utils`) |
| Source | [`textarea.tsx`](../../../packages/shared-ui/src/components/ui/textarea.tsx) |
| Catalog | Components → Textarea (`components--textarea--overview`; the manifest title is "Text area"), example [`textarea.tsx`](../../../apps/app/.ladle/catalog/examples/textarea.tsx), page [`textarea.stories.tsx`](../../../apps/app/src/components/ui/textarea.stories.tsx) |
| Tests | No render test. [`coarse-pointer-font-size.test.ts`](../../../apps/app/src/components/ui/coarse-pointer-font-size.test.ts) pins 16 px field text on touch. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

A native `textarea` with the same border, focus, error and read-only looks as [Text field](text-field.md). It is at least 60 px tall, wraps long text and can be dragged taller. On 17 December 2026, 21 files import it (4 in `apps/app/src`, 13 in `plugins`, 4 in standalone plugins).

## Use it for

- Text that can run over several lines: a message, notes, instructions, a commit message, a review comment.
- Pasted output or configuration, with `font-mono`.
- Long text people may read and copy but not change: `readOnly`.

## Use something else when

| Situation | Use |
| --- | --- |
| One line | [Text field](text-field.md) |
| Writing to an agent in a chat | The composer, which has its own text area (`PromptBox`, app only; the `voice-input-textarea` module is listed in [modules](../modules.md)) |
| A text box with an attach button and send | The [Chat toolbar](../patterns/chat-toolbar.md) and [Attachments](../patterns/attachments.md) patterns |
| Answering an agent's question | [Question form](question-form.md), which has its own free-text answer |
| Showing code or logs nobody edits | A `pre` or code block, not a read-only Textarea |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `Textarea` | component (`forwardRef<HTMLTextAreaElement, ComponentProps<"textarea">>`) | The field. `displayName` is `"Textarea"`. |

## Props

Every native `textarea` attribute passes through: `value`, `defaultValue`, `onChange`, `onKeyDown`, `rows`, `placeholder`, `name`, `required`, `maxLength`, `spellCheck`, `wrap`, `aria-*`, `data-*`, `ref`. There is no size or variant prop, and no `autoComplete` default.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `rows` | `number` | the browser's 2 | Sets the starting height; the box is never under 60 px. |
| `aria-invalid` | `boolean` | | Red border; red focus outline. |
| `readOnly` | `boolean` | | Recessed fill and a faint edge; the text keeps full contrast. |
| `disabled` | `boolean` | | 50 % opacity and a not-allowed cursor. |
| `aria-describedby` | `string` | | Joins the help text or the error. |
| `className` | `string` | | Merged last with `cn`. See Rules. |

## Variants and sizes

One look.

| | Mouse | Touch (tablet and phone) |
| --- | --- | --- |
| Minimum height | 60 px (`min-h-[60px]`) | 60 px |
| Height | `rows` lines plus padding | same |
| Padding | 12 px sides, 8 px top and bottom | same |
| Text | 13 px (`text-sm`) | 16 px (`pointer-coarse:text-base`) |
| Radius | 6 px (`rounded-md`) | same |

The catalog page's Sizes note says the text is 14 px with a mouse (`apps/app/src/components/ui/textarea.stories.tsx:98`). The field is `text-sm`, which is 13 px at the default text size (`theme.css`), so go by 13 px.

Full width, 1 px `border-input`, transparent background, placeholder in `text-muted-foreground`. Tailwind's base styles set `resize: vertical`, so people can drag it taller but not wider. Long text wraps, even a link with no spaces, and the box scrolls when the text is taller than it.

## States

| State | How it looks | Driven by |
| --- | --- | --- |
| Rest | 1 px `border-input`, no fill | |
| Hover | None | |
| Focus | Border `border-ring`; 2 px outline in `ring` at 35 % on the edge | `:focus-visible` (`FIELD_FOCUS_RING_CLASS`), which a text area matches for mouse focus too |
| Invalid | `border-destructive`; focused: red border and a `destructive` 35 % outline | `aria-invalid="true"` (`FIELD_INVALID_CLASS`) |
| Read-only | `bg-surface-recessed`, `border-border-hairline`, full-contrast text | the `readonly` attribute (`FIELD_READ_ONLY_CLASS`) |
| Disabled | 50 % opacity, not-allowed cursor | `disabled` |
| Busy | None | |

Help text and errors sit under the box exactly as for [Text field](text-field.md): `text-xs text-muted-foreground` help, replaced by a `text-xs text-destructive-text` error with `role="alert"` under the same `id`.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab, Shift+Tab | Moves focus to the field. |
| Return | Starts a new line. It does not submit a form. |
| ⌘ Return or Ctrl Return | Nothing built in. Handle it in `onKeyDown` to submit, as the comment editor does (`apps/app/src/components/sharing/ThreadCommentsPanel.tsx:415`). |
| Esc | Nothing in the field. In a dialog, Esc closes the dialog. |

Name it with `Label htmlFor` or `aria-label`, and join its message with `aria-describedby`.

## Touch and phones

The text is 16 px on any touch screen, so iOS does not zoom into it; `theme.css` also holds field text at 16 px or more on coarse pointers. Padding and minimum height do not change. The mobile app (`apps/mobile`) cannot use it.

## Rules

- Do give every text area a `Label` or `aria-label`, and set its starting height with `rows`.
- Do show errors with `aria-invalid` and `aria-describedby`.
- Do use `readOnly` for long text people copy.
- `className` may set width, a taller minimum or maximum height (`min-h-28`, `max-h-96`), `font-mono`, `field-sizing-content` and `resize-none` where the frame cannot grow.
- `className` must not change the text size, padding, radius, border colour, background or focus ring.

## Tokens it uses

`border-input`, `border-ring`, `ring` (35 %), `destructive`, `border-border-hairline`, `bg-surface-recessed`, `text-muted-foreground`, `--radius-md`, `text-sm`, `text-base`, `--motion-duration-fast` (`CONTROL_HOVER_TRANSITION`). Class modules: `FIELD_FOCUS_RING_CLASS`, `FIELD_INVALID_CLASS`, `FIELD_READ_ONLY_CLASS` from `focus-ring`, `COARSE_POINTER_TEXT_BASE_CLASS` from `coarse-pointer-sizing`. See [Color](../foundations/color.md), [Type](../foundations/type.md), [Focus](../foundations/focus.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

Family [`text-fields`](../migration/text-fields.md). Counts are from 17 December 2026 and leave out tests and stories.

**Raw text areas.** A raw `<textarea>` with `rounded-md border bg-background p-2` (or a `field`, `control` or `area` string), often with `focus-visible:outline-2 focus-visible:outline-foreground`. Regex: `"[^"]*\b(?:min-h-\d+ )?w-full (?:min-w-0 )?(?:resize-y )?rounded-md border(?: border-border)? bg-(?:background|surface-raised) p(?:-2|x-2)`. The regex finds class strings only: 11 lines on 17 December 2026, 2 of them `<select>` classes in `ProjectRepositories.tsx`. Counting raw `<textarea>` elements instead: 1 in `apps/app/src`, 16 in `plugins` (15 once `ChannelTimeline.tsx:502`, left alone below, is set aside) and 21 in standalone plugins.

| Site | What it does |
| --- | --- |
| `apps/app/src/components/git-diff/DiffReview.tsx:876` | Review note, the `field` string at `:65` (`text-xs`, `min-h-7 pointer-coarse:min-h-11`) |
| `plugins/automations/bot-editor.tsx:571`, `:665`, `:722`, `:734` | The `field` string at `:59` |
| `plugins/automations/bot-home.tsx:396`, `src/private-selection.tsx:202`, `:222`, `src/bot-event-rule.tsx:729` | `min-h-24 … p-2` and the `area` and `input` strings |
| `plugins/team-chat/app/BotPanel.tsx:996`, `:1029`, `:1104`, `:1342` | The `field` string at `:28` |
| `plugins/tasks/views/work/publication.tsx:694` | The `control` string at `:43` |
| `plugins/side-chat/app.tsx:366`, `plugins/environment-modal-sandbox/app.tsx:563` | `rounded-md border … p-2` and `p-3 font-mono text-xs` |
| `standalone-plugins/glance/components/loop.tsx:287` | `bg-surface-raised px-2.5 py-1.5 text-xs` with `FIELD_FOCUS_RING_CLASS` |
| `standalone-plugins/workspace-github/components/mention-card.tsx:79` | `min-h-24 … rounded-md border border-border bg-background p-2` |
| `standalone-plugins/state-machines` (`.stm-textarea`, 5), `standalone-plugins/canvas` (8: `components/node-inspector.tsx` 5, `components/sources.tsx` 3), `standalone-plugins/sentry/src/ui/route-editor.tsx:221`, `:230`, `standalone-plugins/skill-discovery` (3), `standalone-plugins/self-improvement/app.tsx:521` | Styled from plugin CSS |

**Restyled Textareas.** A `Textarea` with `text-xs`, which drops the 13 px text to 12 px with a mouse: `apps/app/src/components/sharing/ThreadCommentsPanel.tsx:408`, `:468`, `GitHubAppSettingsSection.tsx:534`, `MachineEnvironmentImportDialog.tsx:44`, `PluginSettings.tsx:66` (`MULTILINE_TEXTAREA_CLASS`), `plugins/automations/workflow-panel.tsx:514`, `:595`, `:1848`, `plugins/tasks/views/manage/preset-dialog.tsx:329`. Decide with the owner whether dense mono text needs a size (see Open questions).

Leave alone: the composer (`VoiceInputTextarea`, `PromptBoxInternal`), the inline message editors that sit borderless in their own frame (`plugins/team-chat/app/ChannelTimeline.tsx:502`, `plugins/automations/detail-view.tsx:680`), and test harness fields in `packages/plugin-sdk/src/testing/app.tsx`.

## Example

```tsx
import { useId, useState } from "react";
import { Label } from "@omnyo/shared-ui/label";
import { Textarea } from "@omnyo/shared-ui/textarea";

export function CommitMessage() {
  const id = useId();
  const messageId = `${id}-message`;
  const [message, setMessage] = useState("Fix the flaky auth test");
  const isEmpty = message.trim() === "";

  return (
    <div className="flex w-full max-w-md flex-col gap-1.5">
      <Label htmlFor={id}>Commit message</Label>
      <Textarea
        id={id}
        rows={4}
        value={message}
        aria-invalid={isEmpty}
        aria-describedby={messageId}
        onChange={(event) => setMessage(event.target.value)}
      />
      {isEmpty ? (
        <p id={messageId} role="alert" className="text-xs text-destructive-text">
          Write a message before you commit.
        </p>
      ) : (
        <p id={messageId} className="text-xs text-muted-foreground">
          Say what changed and why.
        </p>
      )}
    </div>
  );
}
```

## Open questions

- Many call sites set `text-xs` (12 px) for mono or dense text (the Restyled Textareas above), and there is no small text size. **Until decided:** new code and moved raw text areas use 13 px with no `text-xs`, as the [`textareas`](../migration/textareas.md) playbook says; leave existing restyled `Textarea`s as they are.
- `Input` has 8 px side padding with a mouse and 12 px on touch, while `Textarea` has 12 px on both (`textarea.tsx:19`), so with a mouse the text of a Text field and a Text area stacked in one form does not line up. **Until decided:** leave both, and do not change either padding with `className`.
