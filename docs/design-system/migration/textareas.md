# Text areas

Raw `<textarea>` elements move onto the shared multi-line field. Target: [Text area](../components/textarea.md).

Text areas are their own family, this page. The Text area page names [Text fields](text-fields.md) as its family, but the text-fields rules match only `<input` and `type="…"` lines, so they never count a `<textarea>`.

`Textarea` has the field border, a 60 px minimum height, 12 px side padding, 16 px text on touch, the field focus outline, `aria-invalid` and `readOnly` built in. Every raw text area below draws some of that again.

## Spot it

| Variant | What it looks like | Where |
| --- | --- | --- |
| A. Local class string | The file's `field`, `control`, `area` or `input` string, shared with its raw inputs and selects | `plugins/automations/bot-editor.tsx` (4, `field` at `:59`), `plugins/team-chat/app/BotPanel.tsx` (4, `field` at `:28`), `plugins/automations/src/private-selection.tsx:202`, `:222` (`area` at `:80`), `plugins/automations/src/bot-event-rule.tsx:729` (`input`), `plugins/tasks/views/work/publication.tsx:694` (`control` at `:43`), `apps/app/src/components/git-diff/DiffReview.tsx:876` (`field` at `:65`) |
| B. Inline classes | `rounded-md border … bg-background p-2` on the element, often with `focus-visible:outline-2 focus-visible:outline-foreground` | `plugins/automations/bot-home.tsx:396`, `plugins/side-chat/app.tsx:366`, `plugins/environment-modal-sandbox/app.tsx:563`, `standalone-plugins/glance/components/loop.tsx:287`, `standalone-plugins/workspace-github/components/mention-card.tsx:79` |
| C. Plugin CSS class | `className="stm-input stm-textarea"` | State Machines: `attention/DecisionActions.tsx:195`, `editor/PublishDialog.tsx:208`, `inspector/fields.tsx:118`, `run/ActiveWork.tsx:299`, `screens/NewMachine.tsx:931` |
| D. Bare under a container rule | No class; the plugin CSS styles every `textarea` inside a wrapper | Canvas (`.cnv-field textarea` in `editor.css:100`; `components/node-inspector.tsx` 5, `components/sources.tsx` 3), Sentry (`src/ui/route-editor.tsx:221`, `:230`), Skill Discovery (`.sd-form textarea`; `library-page.tsx:558`, `:587`, `skill-inspector.tsx:334`), Self-improvement (`.self-improvement-editor textarea` in `app.css:63`; `app.tsx:521`) |

Variant B, from `plugins/side-chat/app.tsx`:

```tsx
<label>
  Private question
  <textarea
    className="block min-h-20 w-full rounded-md border border-border bg-background p-2"
    maxLength={4000}
    value={question}
    onChange={(e) => setQuestion(e.target.value)}
  />
</label>
```

Variant D, from `standalone-plugins/canvas/components/node-inspector.tsx`:

```tsx
<label className="cnv-field">
  HTML
  <textarea
    aria-label="HTML"
    data-code="true"
    rows={10}
    spellCheck={false}
    value={draft.html}
    onChange={(event) => update("html", event.target.value)}
  />
</label>
```

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { Textarea } from "@omnyo/shared-ui/textarea";` |
| `plugins/*` | `import { Textarea } from "@/components/ui/textarea";` |
| `standalone-plugins/*` in this repository | `import { Textarea } from "@omnyo/shared-ui/textarea";` (workspace dependency, as the app) |
| A plugin built outside this repository | Install [`textarea.json`](../../../packages/plugin-registry/r/textarea.json), then import from `@/components/ui/textarea`. |

### Prop mapping

| Raw text area | `Textarea` |
| --- | --- |
| `value`, `defaultValue`, `onChange`, `onKeyDown`, `rows`, `name`, `required`, `maxLength`, `placeholder`, `spellCheck`, `autoFocus`, `readOnly`, `disabled`, `ref`, `aria-*` | Pass through unchanged. |
| `rows` | Keep. The box is never under 60 px. |
| `min-h-20`, `min-h-24`, `max-h-*` | Keep as `className` when the site needs a taller start or a cap. |
| `resize-y` | Delete; Tailwind's base already sets `resize: vertical`. Keep `resize-none` only where the frame cannot grow. |
| `font-mono`, or `data-code="true"` read by plugin CSS | `className="font-mono"`; drop the data attribute once no CSS reads it. |
| `text-xs` | Delete. The text is 13 px with a mouse and 16 px on touch. Dense mono text (Dockerfiles, JSON) grows from 12 to 13 px; see the open question on [Text area](../components/textarea.md). |
| `rounded-md border … bg-background p-2`, `px-2.5 py-1.5`, a plugin class | Delete. |
| `focus-visible:outline-*`, `FIELD_FOCUS_RING_CLASS`, `:focus` CSS | Delete. `Textarea` draws the field focus outline. |
| An error state | `aria-invalid` and `aria-describedby` on the field; the message under it with `role="alert"`. |

### A, B: a text area with its own classes

```tsx
// Before: plugins/side-chat/app.tsx
<textarea
  className="block min-h-20 w-full rounded-md border border-border bg-background p-2"
  maxLength={4000}
  value={question}
  onChange={(e) => setQuestion(e.target.value)}
/>

// After
import { Textarea } from "@/components/ui/textarea";

<Textarea
  className="min-h-20"
  maxLength={4000}
  value={question}
  onChange={(e) => setQuestion(e.target.value)}
/>
```

Delete the file's shared `field` or `control` string only once its inputs and selects have moved too ([Text fields](text-fields.md), [Selects](selects.md)).

### C, D: a text area styled by plugin CSS

1. Swap the element for `Textarea`, keep `rows`, and drop the class.
2. Delete or narrow the CSS rule in the same commit. Plugin CSS sits outside cascade layers, so `.cnv-field textarea`, `.sd-form textarea` or `.self-improvement-editor textarea` would still override the shared padding, radius, border and fill. Where the rule also sets layout that the wrapper needs (a margin between the field and a preview), move that margin to the wrapper.
3. A code box keeps `font-mono`. Canvas's `.cnv-field :where(textarea[data-code="true"])` (mono, 12 px, at least 180 px tall, `editor.css:107`) becomes `className="min-h-45 font-mono"` on the `Textarea`. The 96 px minimum that `editor.css:99` sets on `.cnv-field` fields becomes `min-h-24` where a text area needs it.

```tsx
// Before: standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx
<textarea
  id={evidenceId}
  className="stm-input stm-textarea"
  maxLength={4000}
  value={evidence}
  onChange={(event) => setEvidence(event.target.value)}
/>

// After
import { Textarea } from "@omnyo/shared-ui/textarea";

<Textarea
  id={evidenceId}
  maxLength={4000}
  value={evidence}
  onChange={(event) => setEvidence(event.target.value)}
/>
```

### A prompt for an agent

Several text areas send their text to an agent: the private question in `plugins/side-chat/app.tsx:366` and `plugins/automations/src/private-selection.tsx:202`, the bot question in `plugins/automations/bot-home.tsx:396` and `plugins/team-chat/app/BotPanel.tsx:1029`, the loop prompt in `standalone-plugins/glance/components/loop.tsx:287`, and the change note in `standalone-plugins/self-improvement/app.tsx:521`. Move them to `Textarea` like any other. Dictation is a separate choice: the host's `experimental_VoiceInputTextarea` (from `@omnyo/plugin-sdk/app`, as `plugins/team-chat/app/MessageComposer.tsx` uses it) is unstyled and adds room for its microphone controls, so it fits a composer frame, not a form field. See [Open questions](#open-questions).

### When `Textarea` lacks what a site needs

| Need | Do |
| --- | --- |
| 12 px text for dense mono content | No size exists. Use 13 px; do not add `text-xs`. If a screen needs it, add a size to `Textarea` first (see the open question on [Text area](../components/textarea.md)). |
| A text area that grows with its text | `className="field-sizing-content"`, allowed by the Text area rules. |
| Submit with ⌘ Return | Handle it in `onKeyDown`, as `apps/app/src/components/sharing/ThreadCommentsPanel.tsx:415` does. |

## Leave alone

| Site | Why |
| --- | --- |
| `apps/app/src/components/promptbox/VoiceInputTextarea.tsx:80` | The composer's own text area, behind the voice input; its look comes from the caller's `className`. Listed by hand, left alone. |
| `plugins/team-chat/app/ChannelTimeline.tsx:502` | The in-place message editor: borderless inside the message card, Return saves and Esc cancels, like the composer. Listed by hand, left alone. |
| `plugins/tasks/views/activity/task-activity.tsx:525`, the comment box | A bordered frame with a `focus-within` ring around `TasksEditor`, a rich `contentEditable` editor, not a text area. [Cards](cards.md) sends the frame here; [Focus rings](focus-rings.md) counts its ring. Listed by hand, left alone. |
| `packages/plugin-sdk/src/testing/app.tsx` | Test doubles of host components |
| `plugins/agent-annotations/page-script.ts:502` | `document.createElement("textarea")` in a script injected into the browsed page, not React; it cannot import shared components. The rule reads `.tsx` only, so it is not counted. |
| A `Textarea` restyled with `text-xs`, or made borderless inside a composer (`plugins/automations/detail-view.tsx:680`, `apps/app/src/components/sharing/ThreadCommentsPanel.tsx:408`) | Already the shared component. The text size is an open question on [Text area](../components/textarea.md), not a raw site. |
| A focus ring class on a raw text area | [Focus rings](focus-rings.md) counts it too; it goes away with the text area here. |

## Check your work

- Run the tests of the files you touched, through the build queue. Examples:
  - `node scripts/build-queue.mjs --label textareas -- pnpm --filter omnyo-plugin-automations exec vitest run --config vitest.config.ts src/private-selection.test.tsx src/bot-home-ui.test.tsx`
  - `node scripts/build-queue.mjs --label textareas -- pnpm --filter omnyo-plugin-glance exec vitest run tests/loop.test.tsx`
  - `node scripts/build-queue.mjs --label textareas -- pnpm --filter omnyo-plugin-state-machines exec vitest run tests/ui/panel.test.tsx`
  - `node scripts/build-queue.mjs --label textareas -- pnpm --filter omnyo-plugin-canvas exec vitest run tests/editor.test.tsx`
  - Then the package's `typecheck` through the queue.
- `fireEvent.change(box, { target: { value } })` and `getByRole("textbox", { name })` keep working; `Textarea` is a native `textarea`.
- Compare with the catalog: Components → Textarea (`components--textarea--overview`).
- Look at each moved field in light and dark (1 px `--input` border, no fill), with Tab focus (border `--ring` plus a 2 px outline at 35 %), with `aria-invalid` and `readOnly`, on a coarse pointer (16 px text, no zoom on focus in iOS), and in forced colours (`Highlight` outline). Check the drag handle still makes it taller and that no plugin rule sets its padding, radius or fill.

## Inventory

```inventory
{
  "rules": [
    {"id": "annotation-editor", "pattern": "createElement\\(\"textarea\"\\)", "paths": ["plugins/agent-annotations/page-script.ts"], "leave": true, "note": "The injection script creates a native field in its shadow root, with no React runtime. Keep its length limit and keyboard handling."},
    {"id": "example-textareas", "tag": "textarea", "pattern": "", "paths": ["packages/plugin-sdk/src/app-contract.ts", "plugins/voice-mode/scripts/verify-live.mjs"], "fileTypes": ["ts", "mjs"], "leave": true, "note": "The SDK comment describes a native element and the voice check constructs a test page."},
    {
      "id": "raw-textarea",
      "pattern": "<textarea\\b",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "packages/plugin-sdk/",
        "apps/app/src/components/promptbox/VoiceInputTextarea.tsx",
        "plugins/team-chat/app/ChannelTimeline.tsx"
      ],
      "note": "Every raw `<textarea>` outside the composer, the Team Chat message editor and the SDK test doubles. Move each to `Textarea`."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/promptbox/VoiceInputTextarea.tsx", "symbol": "VoiceInputTextarea", "lines": [122], "leave": true, "note": "The composer's own text area behind the voice input. Its look comes from the caller's `className` (the prompt box), and it only adds room for the microphone controls." },
    { "file": "plugins/team-chat/app/ChannelTimeline.tsx", "symbol": "message edit field", "lines": [502], "leave": true, "note": "The in-place message editor: borderless inside the message card, Return saves and Esc cancels, like the composer." },
    { "file": "plugins/tasks/views/activity/task-activity.tsx", "symbol": "comment box frame", "lines": [525], "leave": true, "note": "A bordered frame with a `focus-within` ring around `TasksEditor`, a rich `contentEditable` editor, not a text area. `Textarea` cannot hold it; [Focus rings](focus-rings.md) counts the ring (variant F)." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**37 matching lines in 22 files** (app 1 · plugins 15 · standalone plugins 21).

### `raw-textarea` — 37 lines in 22 files

Every raw `<textarea>` outside the composer, the Team Chat message editor and the SDK test doubles. Move each to `Textarea`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/git-diff/DiffReview.tsx](../../../apps/app/src/components/git-diff/DiffReview.tsx) | 876 |
| [plugins/automations/bot-editor.tsx](../../../plugins/automations/bot-editor.tsx) | 571, 665, 722, 734 |
| [plugins/automations/bot-home.tsx](../../../plugins/automations/bot-home.tsx) | 396 |
| [plugins/automations/src/bot-event-rule.tsx](../../../plugins/automations/src/bot-event-rule.tsx) | 740 |
| [plugins/automations/src/private-selection.tsx](../../../plugins/automations/src/private-selection.tsx) | 202, 222 |
| [plugins/environment-modal-sandbox/app.tsx](../../../plugins/environment-modal-sandbox/app.tsx) | 563 |
| [plugins/side-chat/app.tsx](../../../plugins/side-chat/app.tsx) | 383 |
| [plugins/tasks/views/work/publication.tsx](../../../plugins/tasks/views/work/publication.tsx) | 694 |
| [plugins/team-chat/app/BotPanel.tsx](../../../plugins/team-chat/app/BotPanel.tsx) | 996, 1029, 1104, 1342 |
| [standalone-plugins/canvas/components/node-inspector.tsx](../../../standalone-plugins/canvas/components/node-inspector.tsx) | 419, 561, 572, 583, 595 |
| [standalone-plugins/canvas/components/sources.tsx](../../../standalone-plugins/canvas/components/sources.tsx) | 541, 552, 571 |
| [standalone-plugins/chat-topics/components/decision-field.tsx](../../../standalone-plugins/chat-topics/components/decision-field.tsx) | 135 |
| [standalone-plugins/glance/components/loop.tsx](../../../standalone-plugins/glance/components/loop.tsx) | 287 |
| [standalone-plugins/sentry/src/ui/route-editor.tsx](../../../standalone-plugins/sentry/src/ui/route-editor.tsx) | 221, 230 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 559, 588 |
| [standalone-plugins/skill-discovery/skill-inspector.tsx](../../../standalone-plugins/skill-discovery/skill-inspector.tsx) | 334 |
| [standalone-plugins/state-machines/src/ui/attention/DecisionActions.tsx](../../../standalone-plugins/state-machines/src/ui/attention/DecisionActions.tsx) | 206 |
| [standalone-plugins/state-machines/src/ui/editor/PublishDialog.tsx](../../../standalone-plugins/state-machines/src/ui/editor/PublishDialog.tsx) | 208 |
| [standalone-plugins/state-machines/src/ui/inspector/fields.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/fields.tsx) | 118 |
| [standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx](../../../standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx) | 305 |
| [standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx](../../../standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx) | 929 |
| [standalone-plugins/workspace-github/components/mention-card.tsx](../../../standalone-plugins/workspace-github/components/mention-card.tsx) | 79 |

## Left alone on purpose

3 more sites match this family but stay as they are, for the reason in each rule, plus 3 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `annotation-editor` — 1 lines in 1 files

The injection script creates a native field in its shadow root, with no React runtime. Keep its length limit and keyboard handling.

| File | Lines |
| --- | --- |
| [plugins/agent-annotations/page-script.ts](../../../plugins/agent-annotations/page-script.ts) | 504 |

### `example-textareas` — 2 elements in 2 files

The SDK comment describes a native element and the voice check constructs a test page.

| File | Lines |
| --- | --- |
| [packages/plugin-sdk/src/app-contract.ts](../../../packages/plugin-sdk/src/app-contract.ts) | 216 |
| [plugins/voice-mode/scripts/verify-live.mjs](../../../plugins/voice-mode/scripts/verify-live.mjs) | 92 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/promptbox/VoiceInputTextarea.tsx](../../../apps/app/src/components/promptbox/VoiceInputTextarea.tsx) | `VoiceInputTextarea`, lines 122 | The composer's own text area behind the voice input. Its look comes from the caller's `className` (the prompt box), and it only adds room for the microphone controls. |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | `message edit field`, lines 502 | The in-place message editor: borderless inside the message card, Return saves and Esc cancels, like the composer. |
| [plugins/tasks/views/activity/task-activity.tsx](../../../plugins/tasks/views/activity/task-activity.tsx) | `comment box frame`, lines 525 | A bordered frame with a `focus-within` ring around `TasksEditor`, a rich `contentEditable` editor, not a text area. `Textarea` cannot hold it; [Focus rings](focus-rings.md) counts the ring (variant F). |

<!-- inventory:end -->

## Open questions

- Text boxes that send a prompt to an agent (side chat, bot questions, the Glance loop prompt, self-improvement notes) could take dictation through `experimental_VoiceInputTextarea`, but it is unstyled and made for a composer frame, and the styled wrapper a form field would need does not exist. **Until decided:** move them to plain `Textarea`, with no dictation.
