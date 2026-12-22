# Question form

Let someone answer an agent.

| | |
| --- | --- |
| Family | Agent questions and progress |
| Modules | `question-form` |
| App import | `import { QuestionForm, QuestionFormFrame, QuestionStepper, QuestionPromptText, QuestionOptionCards, QuestionOptionCompare, QuestionNoteField, QuestionFormActions, useQuestionFormController, hasOptionPreviews, type QuestionFormController, type QuestionFormControllerOptions, type QuestionFormProps, type QuestionFormSize } from "@omnyo/shared-ui/question-form";` with `import type { Question, QuestionOption, QuestionAnswer } from "@omnyo/shared-ui/question-form-state";`. In a thread, use the app wrapper instead: `import { QuestionForm, useAppQuestionFormController, QuestionPendingStatus, QuestionPreview, QuestionMarkdown } from "@/components/ui/question-form";` ([`apps/app/src/components/ui/question-form.tsx`](../../../apps/app/src/components/ui/question-form.tsx), see [App wrapper](#app-wrapper)). |
| Plugin import | `import { QuestionForm } from "@/components/ui/question-form";` and `import type { Question } from "@/components/ui/question-form-state";` In a plugin this path is the shared module, not the app wrapper. Standalone plugins install [`r/question-form.json`](../../../packages/plugin-registry/r/question-form.json), which pulls in `button`, `coarse-pointer-sizing`, `focus-ring`, `icon`, `kbd`, `motion`, `question-form-draft`, `question-form-host`, `question-form-state`, `utils` and `voice-input-textarea`. The host and voice modules are plugin flavors that read the app through the SDK (`experimental_useQuestionFormHost`, `experimental_VoiceInputTextarea`). |
| Source | [`question-form.tsx`](../../../packages/shared-ui/src/components/ui/question-form.tsx); state in [`question-form-state.ts`](../../../packages/shared-ui/src/components/ui/question-form-state.ts), keyboard host in [`question-form-host.tsx`](../../../packages/shared-ui/src/components/ui/question-form-host.tsx), drafts in [`question-form-draft.ts`](../../../packages/shared-ui/src/components/ui/question-form-draft.ts) (all three in [modules](../modules.md)) |
| Catalog | Components → Question form (`components--question-form--overview`), example [`question-form.tsx`](../../../apps/app/.ladle/catalog/examples/question-form.tsx), page [`question-form.stories.tsx`](../../../apps/app/src/components/ui/question-form.stories.tsx) |
| Tests | [`thread/user-questions/QuestionForm.test.tsx`](../../../apps/app/src/components/thread/user-questions/QuestionForm.test.tsx) (keys, notes, images, series, parts around one controller), [`ui/question-form.test.tsx`](../../../apps/app/src/components/ui/question-form.test.tsx) (send lifecycle, haptic, drafts), [`ui/native-question-form.test.tsx`](../../../apps/app/src/components/ui/native-question-form.test.tsx) (step labels, number keys, Return), [`ui/question-form-preview.test.tsx`](../../../apps/app/src/components/ui/question-form-preview.test.tsx), [`question-shortcut-choice.test.ts`](../../../apps/app/src/components/thread/user-questions/question-shortcut-choice.test.ts), [`user-question-form-state.test.ts`](../../../apps/app/src/components/thread/user-questions/user-question-form-state.test.ts) |

## Use it for

- An agent needs an answer to go on: pick one option, pick several, or type a reply.
- One question, or a short series the person can step through and change.
- Choices that need a sentence of explanation, or a preview to compare.

DESIGN.md: "An agent question: `useQuestionFormController` and the parts in `@omnyo/shared-ui/question-form`. Never a local option list."

## Use something else when

| You want | Use |
| --- | --- |
| A form with unrelated fields | [Text field](text-field.md), [Select](select.md), [Checkbox](checkbox.md) |
| One setting chosen from options that each need an explanation | [Radio group](radio-group.md) |
| To confirm something that cannot be undone | [Confirmation](confirm-delete-dialog.md) |
| To tell the person something with no answer needed | [Notice](notice.md) |
| Progress through a flow the person drives | [Steps](step-indicator.md) |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `QuestionForm` | component | The compact form, complete: count, step tabs, prompt, context, option cards with inline preview, note, actions. |
| `QuestionFormProps` | interface | Props of `QuestionForm`. |
| `useQuestionFormController` | hook | All state and behaviour for one set of questions. Returns `QuestionFormController`, or `null` when there is no current question. |
| `QuestionFormControllerOptions` | interface | Options of the hook. |
| `QuestionFormController` | interface | What the hook returns; every part takes it. |
| `QuestionFormFrame` | component | The focusable frame that holds the parts and handles Return. |
| `QuestionStepper` | component | Steps of a series, as `"tabs"` or `"pills"`. Nothing for fewer than two questions. |
| `QuestionPromptText` | component | The question as a heading, with an optional "Optional" tag. |
| `QuestionOptionCards` | component | The option cards as a radio group or a group of toggles. |
| `QuestionOptionCompare` | component | Every option's preview side by side, choosable. |
| `QuestionNoteField` | component | The note, or the answer field when there are no options. |
| `QuestionFormActions` | component | Cancel, Back, Next or Submit, and the status or Return hint. |
| `QuestionFormSize` | type | `"compact"` (chat card, drawer) or `"comfortable"` (Decision view). |
| `hasOptionPreviews(question)` | function | `true` when any option has a `preview`. |

### The question you pass

`Question`, `QuestionOption` and `QuestionAnswer` come from `question-form-state`.

| `Question` field | Type | Effect |
| --- | --- | --- |
| `id` | `string` | Key of this question in the answers. |
| `prompt` | `string` | The heading and the group's accessible name. An empty prompt draws no heading. |
| `shortLabel` | `string` | The step label (repeated labels become "Rule? 1", "Rule? 2") and the note's label ("{shortLabel} answer"). |
| `multiSelect` | `boolean` | Toggle cards (`aria-pressed`; compare cards are `role="checkbox"`), square marks, no auto-advance, and the note adds to the choices. |
| `allowFreeText` | `boolean` | Shows the note. A question with `options: []` always shows it. |
| `options` | `readonly QuestionOption[]` | `{ value, label, description?, preview?, recommended? }`. `value` must be unique. |
| `context` | `string?` | The compact form offers More after two lines. Full-screen decisions show the full brief under the prompt. |
| `optional` | `boolean?` | Submit does not wait for it; "Optional" shows after the prompt when asked. |
| `additiveNotes` | `boolean?` | On a single-choice question, the note is kept with the chosen option instead of replacing it. |

`onSubmit` receives `Record<question id, { selected: string[]; freeText?: string }>`. On a single-choice question without `additiveNotes`, typing a note clears the choice and submits `{ selected: [], freeText }`; choosing an option clears the note.

## Props

### `QuestionForm`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `questions` | `readonly Question[]` | required | The questions, in order. |
| `disabled` | `boolean` | required | Turns off options, note, steps and Back, Next and Submit. |
| `cancelDisabled` | `boolean` | required | Turns off Cancel. |
| `onSubmit` | `(answers) => void \| Promise<void>` | required | Called from Submit, from Return on the frame, or from Cmd or Ctrl + Return in the note, on the last question and only when `canSubmit`. Once it resolves, the form settles (everything off) and the draft clears. A rejection keeps the form open and the draft saved; the form shows no error. |
| `onCancel` | `() => void \| Promise<void>` | required | Called from Cancel. A rejection keeps the form open. |
| `cancelLabel` | `string` | `"Cancel"` | Cancel's text, such as "Skip". |
| `draftKey` | `string` | none | Saves answers and the current question in `localStorage` under `omnyo.question-draft.v1:{draftKey}`. |
| `status` | `ReactNode` | none | Replaces the Return hint, in a `role="status"` span, while an answer is sent. |
| `progressTarget` | `HTMLElement \| null` | none | Portals the "N of M" count into this element, even for a single question ("1 of 1"). `null` keeps the count inline (shown only for a series). Passing the prop at all, even `null`, hides "Optional" (`showOptional={progressTarget === undefined}`). |
| `renderRichPreview` | `(preview) => ReactNode` | none | Draws an option preview; return `null` to fall back to plain text. |
| `renderRichContext` | `(context) => ReactNode` | none | Draws `question.context`; without it the context is plain text. |
| `saveNoteImage` | `(file: File) => Promise<string>` | none | Turns on the image button (picker `accept="image/*"`, several files) and pasting images into the note. Files are saved one after another; each returned string is appended to the note on its own line. A rejection shows its `message` (or "Couldn’t attach the image.") under the note. |
| `onSelectionChange` | `() => void` | none | Called when an option is chosen or the question changes. |

### `useQuestionFormController(options)`

`QuestionFormControllerOptions`: `questions`, `disabled`, `cancelDisabled`, `onSubmit`, `onCancel`, `draftKey?`, `saveNoteImage?`, `onSelectionChange?`, with the meanings above.

`QuestionFormController`:

| Member | Type | Meaning |
| --- | --- | --- |
| `questions` | `readonly Question[]` | As passed. |
| `currentIndex`, `currentQuestion`, `currentState` | `number`, `Question`, `QuestionAnswerState` | The question on screen and its state (`selected`, `otherSelected`, `otherText`). |
| `answerStates`, `answered`, `answerCount` | arrays, `number` | Per question, in order. |
| `canSubmit` | `boolean` | At least one answer, and every required question answered. |
| `isFirst`, `isLast` | `boolean` | Position in the series. |
| `disabled` | `boolean` | `disabled`, or an image is saving, or the form already settled. |
| `cancelDisabled` | `boolean` | Likewise for Cancel. |
| `voiceBusy`, `setVoiceBusy(active)` | | Dictation in the note is running. |
| `submitLabel` | `string` | "Submit answer" for one question, "Submit N answer(s)" for a series. |
| `formRef` | `RefObject<HTMLDivElement \| null>` | Set by `QuestionFormFrame`. Also the key the note field registers under, so `focusNote()` finds it wherever it renders. |
| `goToQuestion(index)` | | Moves to a question and focuses the frame. |
| `toggleOption(value, advance = true)` | | Chooses or toggles an option. |
| `setNote(text)` | | Sets the note. |
| `savingImage`, `attachNoteImages?(files)` | | Image upload state; `attachNoteImages` exists only with `saveNoteImage`. |
| `focusNote()` | | Focuses the note field. |
| `advance()` | | Next, or Submit on the last question. |
| `cancel()` | `Promise<void>` | Runs `onCancel`. |
| `onFormKeyDown(event)` | | The frame's Return handler. |

### The parts

| Part | Props | Renders nothing when |
| --- | --- | --- |
| `QuestionFormFrame` | `controller`, `className?`, `children` (required) | — |
| `QuestionStepper` | `controller`, `variant: "pills" \| "tabs"` | fewer than two questions |
| `QuestionPromptText` | `question`, `size`, `showOptional = false`, `as = "div"` or `"h2"`, `renderText?` | `prompt` is empty |
| `QuestionOptionCards` | `controller`, `size`, `showShortcuts = true`, `renderText?`, `renderPreview?` (draws the chosen option's preview under its card) | no options |
| `QuestionOptionCompare` | `controller`, `variant = "preview"` or `"answer"`, `renderText?`, `renderPreview` (required) | no option has a preview |
| `QuestionNoteField` | `controller`, `size` | neither `allowFreeText` nor an empty option list |
| `QuestionFormActions` | `controller`, `size`, `cancelLabel` (required), `status?` | — |

Only `QuestionFormFrame` takes `className`. No part passes native attributes through.

`QuestionFormFrame` renders `div[data-question-form]` with `tabIndex={-1}`, `flex min-h-0 flex-col rounded-md text-xs text-muted-foreground` and `INSET_FOCUS_RING_CLASS`; `QuestionForm` adds `-m-1 p-1`. Other marks, for tests and styling hooks: `data-question-form-prompt` (prompt), `data-question-option` (option card), `data-question-compare-option` (compare card), `data-question-note` (note wrapper), `data-question-form-actions` (actions row), `data-question-submit-hint` (Return hint).

The note's placeholder: "Your answer…" when the question has no options, "Add a note or your own answer…" when the note adds to the choices (`multiSelect` or `additiveNotes`), else "Or type your own answer…".

With a `draftKey`, every form with the same key shares one draft: a change in one is written to `localStorage` and announced, so a second form on the same key, or another window, follows it.

### Host

`QuestionFormHostProvider` from `question-form-host` gives the form its keyboard: `shortcuts` (a map from option index to `{ label, ariaKeyshortcuts }`), `registerChoiceHandler` and `submitHint`. In the app, `ThreadQuestionFormHost` (`apps/app/src/components/thread/user-questions/ThreadQuestionFormHost.tsx`) supplies keys 1 to 9 (`question.select.1` to `.9`), the submit hint and the app's voice text area. Without a host there are no number keys, no hint and the note is a plain `textarea`. Plugins cannot provide a host; they read the app's through the SDK.

### App wrapper

App only, in [`apps/app/src/components/ui/question-form.tsx`](../../../apps/app/src/components/ui/question-form.tsx):

| Export | What it adds |
| --- | --- |
| `QuestionForm` | Takes `threadId` and `submissionPending`; drops `onSelectionChange` and `status`, and replaces any `saveNoteImage`, `renderRichPreview` and `renderRichContext` you pass with its own. One request at a time, a selection haptic (`shellHaptic("selection")`), a scroll to the latest message on send, "Sending answer…" or "Cancelling…" with a spinner as the status, note images saved to the thread when `threadId` is set, Markdown context and rich previews. Wraps the form in `div[data-compact-questions].@container`. |
| `useAppQuestionFormController` | The controller with the same send lifecycle; returns `{ controller, pendingAction }`. The Decision view uses it with the parts. |
| `QuestionPendingStatus` | The status content for `QuestionFormActions`. |
| `QuestionPreview`, `QuestionMarkdown` | Previews: images, HTML and fenced code as sanitised Markdown; diffs in the diff viewer; other code highlighted; each up to 320 px high. |

## Variants and sizes

Two layouts share one controller. The size changes the prompt, option text and note. Both use the same marks and action buttons. The full-screen view renders inline Markdown through `renderText`. Keep that content non-interactive inside choices.

| | Compact | Comfortable |
| --- | --- | --- |
| Where | A card in a chat, the drawer | Full-screen Decision view |
| Build | `QuestionForm` | The parts, in this order: `QuestionFormFrame` → `QuestionStepper variant="pills"` → `QuestionPromptText size="comfortable" showOptional` → `QuestionOptionCards` or `QuestionOptionCompare`, then `QuestionNoteField` → `QuestionFormActions` |
| Steps | Tabs, with an "N of M" count above | Pills, with "N of M" at the end |
| Prompt | `text-base` semibold (15 px; 16 px on a phone) | `text-lead` semibold, or `text-xl tracking-tight` for the full-screen `h2` |
| Note height at rest / grown / max | 36 / 72 / 158 px | 38 / 76 / 180 px |
| Previews | The chosen option's preview under its card | `QuestionOptionCompare variant="answer"` replaces the options under the brief |

| Part | Fine pointer | Coarse pointer |
| --- | --- | --- |
| Compact option card | `rounded-xl` 12 px, `py-2 pl-3 pr-2.5`, 38 px with a label only; label `text-sm` 13 px on 20 px leading, `font-medium`; description `text-xs` on 17 px leading | Same box; text grows on a phone (15 px label, 14 px description) |
| Comfortable option card | Label in `text-base`, description in `text-sm leading-5` | Same, with phone type sizes |
| Option mark | 16 px, 1.5 px edge; round for one choice (6 px dot), `rounded-sm` 4 px for several (10 px check) | same |
| Recommended | Pill after the label: `text-caption` 11 px on 16 px leading, `rounded-full`, `bg-timeline-accent/14 text-timeline-accent` | same |
| Number hint (`Kbd`) | 20 px keycap at the card's end; hidden when the card is narrower than 11rem | hidden on a phone (`Kbd` hides at `max-md` with a coarse pointer) |
| Step tab | `h-7` 28 px, `rounded-md`, `px-2`, `text-xs`; label at most 160 px, answer summary at most 96 px | same |
| Step pill | 26 px, `rounded-full`, `pl-[9px] pr-[11px]`, `text-xs`; 16 px number disc in `text-2xs font-semibold`; label at most 192 px, summary "· {summary}" at most 150 px | same |
| Note | `rounded-xl`, `text-sm` 13 px on 20 px leading, `pl-3`, `py-[7px]` (compact) or `py-2` (comfortable), right padding 60 or 64 px (84 or 88 px with the image button) | `text-base` 15 px; 16 px on a phone |
| Note number hint (`Kbd`) | 20 px keycap at the top right, only while the note is empty and not focused | hidden on a phone |
| Image button | `Button variant="ghost" size="icon-sm"` 24 px, 16 px glyph (the button's `[&_[data-icon-root]]:size-4` beats the Icon's own `size-3.5`) | 32 px |
| Cancel, Back, Next, Submit | `Button` default size, 28 px. Cancel `ghost`, Back `outline` (from the second question on), Next and Submit `default` | 36 px |
| Actions row | `flex-wrap gap-2`, Cancel at the start, the rest at the end; below a 20rem container `[&_button]:px-4`, below 13rem `px-2.5` | same |
| Return hint | `text-xs`, only with a host `submitHint`: the hint on the last question, "↩" before it; hidden when the actions are narrower than 16rem | hidden |
| Compare grid | One column; two at 520 px container width and up; 14 px gap; cards `rounded-xl`, `px-2.5 pt-2.5 pb-3` | same |
| Inline preview | `rounded-lg`, `bg-surface-raised`, `px-2.5 py-2`; plain text in `font-mono text-xs` up to 220 px high, rich content up to 320 px (`max-h-80`), then scrolls | same |
| Compact context | `text-sm` on 19 px leading, two lines (38 px) until More. More shows under every context, even one that fits in two lines (`question-form.tsx:1360-1368`) | 15 px text on a phone |

Colours: an unchosen card is `bg-surface-raised` with a `--material-line` edge; a chosen card is `bg-surface-selected` with a `border-surface-selected-border` edge and a 0.5 px inset line. Marks are `border-input` at rest and `border-primary` when chosen, with a `bg-primary` dot or a `text-primary` check. The current step is `bg-muted text-foreground` (pills add `shadow-control` and a `bg-foreground text-background` disc); an answered pill's disc is `bg-success/12 text-success-foreground`, an unanswered one `bg-surface-recessed text-muted-foreground`. In a supplementary compare grid, an option with no `preview` shows a dashed `--material-line` box, 16:10, reading "No preview"; a compare card's description stops at two lines. In the answer variant, descriptions wrap in full and options without a preview show their text alone.

## States

| State | Looks like | Driven by |
| --- | --- | --- |
| Nothing chosen | Submit off on the last question; Next stays on | `canSubmit` |
| Hover | Card fills with `bg-surface-recessed`; step fills with `bg-state-hover`; colour changes over `--motion-duration-fast` (`CONTROL_HOVER_TRANSITION`) | pointer |
| Focus | Option cards, compare cards, More and the buttons: `FOCUS_RING_CLASS`; steps and the frame: `INSET_FOCUS_RING_CLASS`; the note: `FIELD_FOCUS_RING_CLASS` and `bg-background` | keyboard |
| Chosen | Selected fill and edge, filled mark | `toggleOption` |
| Answered, in a series | Step shows a check (tabs) or a check in a `bg-success/12` disc (pills), then a summary: the option label, "N selected" or the note | `answered` |
| Optional | "Optional" after the prompt, `text-xs text-muted-foreground` | `question.optional` and `showOptional` |
| Sending | Options, note, steps and buttons off; `status` replaces the hint | `disabled`, `cancelDisabled`, `status` |
| Sent or cancelled | Everything stays off; the draft is cleared | a resolved `onSubmit` or `onCancel` |
| Send failed | The form is as it was, answers kept | a rejected `onSubmit`; show the error yourself |
| Dictating | Steps, Back, Next and Submit off; options and Cancel stay on; auto-advance and number keys stop; the image button hides | `voiceBusy` |
| Saving an image | Form off, Cancel included; the image button shows a spinning `Spinner` | `savingImage` |
| Image failed | A `role="alert"` line under the note in `text-destructive-text` | `saveNoteImage` rejected |
| Disabled card | `cursor-default`; no fade | `disabled` |

Choosing one option in a series moves to the next unanswered question after 180 ms (`ADVANCE_DELAY_MS`), or back to the first required question still unanswered. It does not when the question allows several, while dictating, when an additive note is set, or when focus has left the form.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | Steps (each a stop), More, the options, the note, the image button, then the buttons. With one choice allowed, only the chosen option (or the first) is a stop, in the cards and in the compare grid; with several allowed, every card is. |
| Arrow keys | With one choice allowed: move to the next (Right, Down) or previous (Left, Up) option, wrapping, and choose it, without moving on. Works in the cards and the compare grid. |
| Return or Space | Chooses the focused option card (a button). A supplementary preview answers Space only. The answer variant supports Return and Space like other options. |
| Return | On the frame itself, or on the chosen card of a single-choice last question: Next, or Submit. Not with Shift, Cmd, Ctrl or Alt, while composing text or while off. |
| Cmd or Ctrl + Return | In the note: Next, or Submit. Plain Return makes a new line. |
| 1 to 9 | With a host (in a thread, in the focused pane; the default bindings of `question.select.1` to `.9`): chooses that option (toggles it when several are allowed) and, for one choice, moves on as above, then focuses the frame. When `allowFreeText` is set, the number after the last option focuses the note. Ignored in a text field, in a modal, inside `[inert]`, while off or dictating. |

| Part | Role and name |
| --- | --- |
| Frame | `div`, `tabIndex={-1}`, `aria-label` = the prompt |
| Options | `radiogroup` (one choice) or `group` (several), `aria-label` = the prompt |
| Option card | One choice: `button role="radio"` with `aria-checked`. Several: `button` with `aria-pressed`. Name = label, plus ", recommended"; description by `aria-describedby`; `aria-keyshortcuts` from the host |
| Compare card | `div role="radio"` or `role="checkbox"`, `aria-checked`, `aria-disabled`; group named for the prompt in answer mode or "Option previews" in preview mode |
| Note | `textarea` "{shortLabel} answer", `aria-keyshortcuts` when it has a number |
| Step | `button`, `aria-pressed` on the current one; "{label} {summary}" once answered |
| Context | "More" / "Less" `button` with `aria-expanded` and `aria-controls` |
| Hints | `Kbd` and the Return hint are `aria-hidden` |
| Image picker | hidden `input type="file"` "Choose note images"; the button reads "Add image" or "Adding image…" |

You provide `prompt`, `shortLabel` and every option `label`; all names come from them.

## Touch and phones

Buttons grow from 28 to 36 px and the image button from 24 to 32 px. Number hints and the Return hint hide. The note's text grows to 15 px (16 px on a phone). Option cards (38 px), step tabs (28 px) and the compare grid keep their size; the catalog's Sizes table lists only the buttons.

## Rules

- Do give every form a `key` for its request and a `draftKey`, as `plugins/ask-user-question` and `plugins/provider-codex` do (`key={interaction.id}` with `` draftKey={`${interaction.threadId}:${interaction.id}`} ``), so a new question set starts clean and a reload keeps the answers. `plugins/provider-pi` passes no `draftKey`, so its answers do not survive a reload.
- Do show send errors yourself, next to the form. The form swallows a rejected `onSubmit` or `onCancel`.
- Do use `QuestionForm` in a chat card or drawer. Build the comfortable layout from the parts around one controller, in the order above; a second controller would split the state.
- Do pass `renderPreview` to `QuestionOptionCards` when previews are not shown by `QuestionOptionCompare`, or the previews never appear.
- Don't build option cards, a radio list, a step strip or a note box for an agent question by hand.
- `className` exists only on `QuestionFormFrame`, for gaps and margins. Size, colour and type belong to the parts.

## Tokens it uses

| Token | Utility | Use |
| --- | --- | --- |
| `--surface-raised`, `--surface-recessed` | `bg-surface-raised`, `bg-surface-recessed` | Card at rest, card hover, note fill, step disc |
| `--surface-selected`, `--surface-selected-border` | `bg-surface-selected`, `border-surface-selected-border` | Chosen card |
| `--material-line` | `border-(--material-line)` | Card, note, pill and preview edges |
| `--primary`, `--input` | `border-primary`, `bg-primary`, `border-input` | Option mark |
| `--timeline-accent` | `bg-timeline-accent/14`, `text-timeline-accent` | Recommended pill |
| `--muted`, `--shadow-control` | `bg-muted`, `shadow-control` | Current step |
| `--foreground`, `--background` | `bg-foreground`, `text-background` | Current step pill's number disc |
| `--success`, `--success-foreground` | `bg-success/12`, `text-success-foreground` | Answered step |
| `--state-hover` | `bg-state-hover` | Step hover |
| `--foreground`, `--muted-foreground`, `--subtle-foreground`, `--background` | `text-*`, `bg-background` | Text, hints, focused note |
| `--destructive-text` | `text-destructive-text` | Image error |
| `--ring` | through the focus-ring classes | Focus |
| `--radius-xl`, `--radius-lg`, `--radius-md`, `--radius-sm` | `rounded-xl` 12 px, `rounded-lg` 8 px, `rounded-md` 6 px, `rounded-sm` 4 px | Cards and note; previews; frame and step tabs; square mark and More |
| `--text-lead`, `--text-base`, `--text-sm`, `--text-xs`, `--text-2xs`, `--text-caption` | `text-*` | Prompt, labels, descriptions, discs, pill |
| `--motion-duration-fast` | `CONTROL_HOVER_TRANSITION` | Hover colour |

## Hand-written versions to replace

Family: `option-cards`. The catalog's former migration list paired it with `option-display`, which draws a picker trigger's label and value, not an option card; the target is this module. Playbook: [migration/option-cards.md](../migration/option-cards.md).

How to recognise one: a `button role="radio"` with `grid-cols-[auto_minmax(0,1fr)_auto] … rounded-xl border` and `border-surface-selected-border bg-surface-selected` when checked, a 16 px `rounded-full border-[1.5px]` mark, or a "Recommended" pill with `bg-timeline-accent/14`.

| Site | Symbol | Note |
| --- | --- | --- |
| `apps/app/src/components/thread/decision-view/DecisionView.tsx:833` | approval decisions | A copy of the option card, mark and Recommended pill (with `text-[11px]` in place of `text-caption`), its own arrow-key handler and `KeyHint` hints. |
| `apps/app/src/components/thread/decision-view/DecisionView.tsx:1127` | quick action card | One radio card with the same classes, outside a radio group. |
| `apps/app/src/views/MachineSettingsView.tsx:146` | `PermissionLimitCards` | A settings choice, so its target is [Radio group](radio-group.md). It ignores arrow keys and draws `focus-visible:ring-2`. |

Leave alone: the other hand-built `role="radiogroup"` strips (`standalone-plugins/canvas/components/editor.tsx`, `standalone-plugins/skill-discovery/pack-explorer.tsx`, `plugins/prompt-library/app.tsx`, the Tasks `ColorSwatchPicker`) are segmented choices or swatches, not agent questions; see [Segmented control](segmented-control.md).

## Example

```tsx
import { QuestionForm } from "@omnyo/shared-ui/question-form";
import type { Question } from "@omnyo/shared-ui/question-form-state";

const QUESTIONS: readonly Question[] = [
  {
    id: "branch",
    prompt: "Which branch should I open the pull request from?",
    shortLabel: "Branch",
    multiSelect: false,
    allowFreeText: true,
    options: [
      { value: "feat", label: "feat/design-system-library", recommended: true },
      { value: "main", label: "main" },
    ],
  },
];

export function BranchQuestion({ requestId, send, skip }: {
  requestId: string;
  send: (answers: Record<string, { selected: string[]; freeText?: string }>) => Promise<void>;
  skip: () => Promise<void>;
}) {
  return (
    <QuestionForm
      key={requestId}
      draftKey={requestId}
      questions={QUESTIONS}
      disabled={false}
      cancelDisabled={false}
      cancelLabel="Skip"
      onSubmit={send}
      onCancel={skip}
    />
  );
}
```

## Open questions

- `QuestionOptionCard` and `RecommendedPill` are not exported, so `DecisionView`'s approval cards (`DecisionView.tsx:833`, `:1127`), which are not a `Question`, cannot reuse them. **Until decided:** leave the Decision view's approval and quick-action cards as they are; build every agent question with the exported parts.
- In forced colours the rule that redraws a checked radio matches `[role="radio"][data-state="checked"]` (`theme.css:1877`), but option cards set `aria-checked`, and the single-choice dot is a `bg-primary` fill, so a chosen single-choice card may not show; a chosen multiple-choice compare card does match `[role="checkbox"]:not([aria-checked="false"])`. **Until decided:** nothing to add in your code; don't restyle the cards for forced colours yourself.
- The frame is a `div` with `aria-label` and no role (`question-form.tsx:495`), so its name may not be announced. **Until decided:** nothing to add; the option group's `aria-label` (the prompt) still names the choices.
