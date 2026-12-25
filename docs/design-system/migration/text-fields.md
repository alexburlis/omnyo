# Text fields

Raw one-line `<input>` fields (no type, or `text`, `number`, `date`, `datetime-local`, `time`, `url`) move onto the shared field. Target: [Text field](../components/text-field.md).

`Input` already draws the border, the 28 px height (36 px on a tablet, 40 px on a phone), 16 px text on touch, the focus outline, `aria-invalid` and `readOnly`. Every raw field below repeats some of that by hand, in a local class string or in plugin CSS.

## Spot it

| Variant | What it looks like | Where |
| --- | --- | --- |
| A. Local class string | A `const field`, `input` or `control` string with `rounded-md border … bg-background px-2` and a hand-written `focus-visible:outline-*`, shared by the raw `input`, `select` and `textarea` of one file | `apps/app/src/components/git-diff/DiffReview.tsx:65`, `plugins/automations/bot-editor.tsx:59`, `plugins/automations/src/bot-event-rule.tsx:520`, `plugins/automations/src/bot-upkeep-view.tsx:29`, `plugins/automations/src/luna-brief.tsx:43`, `plugins/team-chat/app/BotPanel.tsx:28`, `standalone-plugins/workspace-github/components/investigation-entry.tsx:23` |
| B. Inline classes | The look written on the element itself | `apps/app/src/components/onboarding/OnboardingViews.tsx:769`, `plugins/tasks/views/detail/rail.tsx:216`, `plugins/tasks/views/manage/new-task-dialog.tsx:695`, `plugins/team-chat/app/ChannelTimeline.tsx:1002` |
| C. Plugin CSS class | `className="stm-input"`, `"ctf-input"`, `"ct-tags-input"`, `"cnv-input"` styled in the plugin's CSS | State Machines (`src/styles/forms.css:60`), Chat Topics (`app.css`), Canvas (`project.css`) |
| D. Bare field under a container rule | No class at all. The plugin CSS styles every `input` inside a wrapper | Sentry (`:where(.sentry-panel) :is(input, select, textarea)` at `src/ui/style.css:126`), Skill Discovery (`.sd-form input:not([type="checkbox"])` at `app.css:709`), Canvas (`.cnv-field :where(input, textarea, select)` at `editor.css:100`), Workdesk (`.wd-drawer input` at `app.css:101`) |
| E. Error drawn with classes | `border-destructive` plus `ring-1 ring-destructive` or `focus-visible:ring-destructive` on an `Input` | `apps/app/src/components/settings/GeneralSettingsPage.tsx:154`, `plugins/connect/app.tsx:527`, `plugins/omnyo-account/app.tsx:447`, `plugins/tasks/views/manage/new-project-dialog.tsx:224` |

Variant A, from `apps/app/src/components/git-diff/DiffReview.tsx`:

```tsx
const field =
  "min-h-7 w-full min-w-0 pointer-coarse:min-h-11 rounded-md border bg-background px-2 py-1 text-xs focus-visible:outline-2 focus-visible:outline-foreground";

<label>
  From
  <input type="number" required ref={moveStart} name="start" min={1} className={field} />
</label>
```

Variant C, from `standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx`:

```tsx
<input
  id={nameId}
  className="stm-input"
  value={name}
  maxLength={60}
  required
  onChange={(event) => setName(event.target.value)}
/>
```

Variant D, from `standalone-plugins/sentry/src/ui/route-editor.tsx`:

```tsx
<label>
  Sentry organization
  <input name="organization" required defaultValue={route.organization} />
</label>
```

Variant E, from `plugins/connect/app.tsx`:

```tsx
<Input
  value={code}
  aria-invalid={errorCode !== null}
  className={cn("…", errorCode !== null && "border-destructive ring-1 ring-destructive")}
/>
```

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { Input } from "@omnyo/shared-ui/input";` |
| `plugins/*` | `import { Input } from "@/components/ui/input";` |
| `standalone-plugins/*` in this repository | `import { Input } from "@omnyo/shared-ui/input";` They list `@omnyo/shared-ui` as a workspace dependency and import it like the app, as `standalone-plugins/report-bug/app.tsx` does. |
| A plugin built outside this repository | Install [`input.json`](../../../packages/plugin-registry/r/input.json) (it pulls in `coarse-pointer-sizing`, `focus-ring`, `motion` and `utils`), then import from `@/components/ui/input`. |

### Prop mapping

| Raw field | `Input` |
| --- | --- |
| `value`, `defaultValue`, `onChange`, `name`, `required`, `min`, `max`, `step`, `maxLength`, `pattern`, `list`, `inputMode`, `placeholder`, `autoFocus`, `ref`, `id`, `aria-*` | Pass through unchanged. `event.target.value` stays a string. |
| `type="number" \| "date" \| "datetime-local" \| "time" \| "url"` | Pass `type`. |
| No `autoComplete` | `Input` sets `autoComplete="off"`. Pass `autoComplete="email"`, `"username"` or `"one-time-code"` where the browser should help. |
| Local `field` string, plugin class (`stm-input`, `ctf-input`, `ct-tags-input`, `cnv-input`) | Delete. Keep only width classes (`w-44`, `flex-1`, `min-w-0`), margin and placement classes (`mt-1` on the Tasks due date, `plugins/tasks/views/detail/rail.tsx:218`; `self-start`, `col-span-2`), `font-mono` and `tabular-nums`. |
| `min-h-7 pointer-coarse:min-h-11`, `min-h-8`, `h-[27px]`, `text-xs` | Delete. `Input` is 28 px with a mouse and grows on touch by itself. |
| `focus-visible:outline-*`, `focus:ring-1`, `focus:outline-none` | Delete. `Input` draws the field focus outline. |
| An invalid modifier (`stm-input--invalid`) or `border-destructive` | `aria-invalid={hasError}` and `aria-describedby` pointing at the message. |
| `readOnly` on a value to copy | Keep `readOnly`; `Input` gives it the recessed look. |

### A, B: a field with its own classes

1. Swap `<input` for `<Input`, keep the attributes, drop the class string.
2. When the last `input`, `select` and `textarea` in the file have moved, delete the `field`, `input` or `control` constant. Until then leave it: the [Selects](selects.md) and [Text areas](textareas.md) families still use it.
3. Name the field. Keep a wrapping label during the input swap. [Field labels](field-labels.md) covers moving its text to `Label`. A field without visible text needs `aria-label`.

```tsx
// Before: apps/app/src/components/onboarding/OnboardingViews.tsx
<input
  value={code}
  onChange={(event) => onCodeChange(event.target.value)}
  aria-label={`${agentName} authorization code`}
  placeholder="Paste the code here"
  autoComplete="off"
  spellCheck={false}
  className="h-8 … rounded-md border border-input bg-background px-2.5 font-mono text-xs …"
/>

// After
import { Input } from "@omnyo/shared-ui/input";

<Input
  value={code}
  onChange={(event) => onCodeChange(event.target.value)}
  aria-label={`${agentName} authorization code`}
  placeholder="Paste the code here"
  spellCheck={false}
  className="font-mono"
/>
```

### C, D: a field styled by plugin CSS

1. Swap the element for `Input` as above and drop the plugin class.
2. Delete or narrow the plugin rule in the same commit. Plugin CSS is not in a cascade layer, so it beats Tailwind's utility layer. A container rule styles every field under it, in every file. Sentry's `:where(.sentry-panel)` rules cover `route-editor.tsx`, `project-setup.tsx`, `policy-control.tsx` and `view.tsx`, so move all of a plugin's raw inputs in one pull request, then narrow the rules. Three Sentry rules reach an `Input`: the field look (`style.css:126`: 36 px minimum height, 7 px radius, `--sentry-line` border), the focus outline (`:122`: a 2 px `--sentry-accent` outline 3 px out, a second ring beside the `Input`'s own) and the narrow-screen font size (`:748`, `1rem`). Drop `input` from all three, leaving `:is(select, textarea)` and the like while other families finish.
3. Keep the wrapper's layout (`.sentry-grid`, `.cnv-field` gap) if the label text needs it; only the field's own look goes.

```tsx
// Before: standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx
<input
  className="stm-input font-mono"
  aria-label="Event type"
  placeholder="source.new-sha"
  value={eventType}
  onChange={(event) => setEventType(event.target.value)}
/>

// After
import { Input } from "@omnyo/shared-ui/input";

<Input
  className="font-mono"
  aria-label="Event type"
  placeholder="source.new-sha"
  value={eventType}
  onChange={(event) => setEventType(event.target.value)}
/>
```

### E: error drawn with classes

Delete the error classes only. The four sites already set `aria-invalid`, and `Input` turns the border and the focus outline red from it. Join the message with `aria-describedby`, and give the message `role="alert"` and `text-xs text-destructive-text`. Leave the other classes to their own families: `h-8` and `text-xs` are [Control heights](control-heights.md); `font-mono` and `tracking-widest` stay.

```tsx
// Before: apps/app/src/components/settings/GeneralSettingsPage.tsx
<Input
  aria-invalid={!valid}
  className={cn("h-8 font-mono text-xs pointer-coarse:text-base", !valid && "border-destructive focus-visible:ring-destructive")}
/>

// After
<Input
  aria-invalid={!valid}
  aria-describedby={messageId}
  className="h-8 font-mono text-xs pointer-coarse:text-base"
/>
```

### When `Input` lacks what a site needs

| Need | Do |
| --- | --- |
| A smaller field (24 px, 12 px text) for a dense toolbar or row | There is none. Use the 28 px field. If a screen needs it, add a size to `Input` first, in its own commit with its catalog page (see the open question on [Text field](../components/text-field.md)). |
| A borderless field inside its own frame | Leave the site alone (see below). Do not restyle `Input` with `border-0 bg-transparent`. |
| A text field with a value suggestion list (`list` and `<datalist>`) | `Input` passes `list` through. Keep the `<datalist>`. |
| A one-line field that sends to an agent | Not this family; see the [Chat toolbar](../patterns/chat-toolbar.md) pattern. |

## Leave alone

| Site | Why |
| --- | --- |
| `apps/app/src/components/commands/*` (`PaletteShell.tsx:72`, `LazyCommandPaletteBody.tsx:40`, `ThreadSearchPalettePlaceholder.tsx:47`) | The palette's input band (`PALETTE_INPUT_CLASS`), part of [Command list](../components/command.md) |
| `apps/app/src/components/secondary-panel/BrowserTabContent.tsx:266` | The browser address bar |
| `plugins/tasks/views/manage/new-task-dialog.tsx:512`, `plugins/tasks/views/detail/sections.tsx:137` | Borderless title fields that sit inside their own frame (a dialog title, a 36 px sub-task row) |
| `standalone-plugins/canvas/components/project-chat.tsx:880` | A one-line chat line; it follows the [Chat toolbar](../patterns/chat-toolbar.md) pattern |
| `standalone-plugins/chat-topics/components/answer-card.tsx:85` | The free-text answer of an agent question card; the card belongs to [Option cards](option-cards.md) and moves to [Question form](../components/question-form.md) as a whole |
| `type="hidden"` inputs (`plugins/automations/src/webhook-fields.tsx`, `bot-schedule-panel.tsx:711`) | Form values; nothing is drawn |
| `packages/plugin-sdk/src/testing/app.tsx`, `plugins/plugin-api-docs/src/wireframes.tsx` | Test doubles and drawings of the UI |
| `plugins/docs/raw-html.ts:94`, `plugins/browser-automation/smoke-visuals.ts:65` | HTML inside strings, not React |
| Search and filter inputs | [Search fields](search-fields.md) owns them, including `type="text"` filters such as `plugins/monaco-editor/components/FileTreePanel.tsx:159` |
| Rename inputs: `standalone-plugins/chat-topics/components/title-edit.tsx:92`, `standalone-plugins/branch-tree/app.tsx:316`, `standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx:276` | [Inline renames](inline-renames.md) owns them |
| `<Input type="file">` and raw file inputs | [Other native inputs](other-native-inputs.md) |
| An `Input` resized with `h-8`, `h-7 text-xs` or `min-h-11` | [Control heights](control-heights.md) owns the height. Search and filter Inputs among them are in [Search fields](search-fields.md). |
| Hand-written `<label>` elements (440 raw `<label>` lines; outside stories, `Label` is imported only by `plugins/secrets/app.tsx` and `plugins/scheduled-send/app.tsx`) | Not counted. Moving them to `Label` changes the look (`Label` is 13 px with `leading-none`; most raw labels are `text-xs font-medium text-muted-foreground`). See Open questions. |
| A focus ring class on a raw field | Counted by [Focus rings](focus-rings.md) too. It goes away with the field here; nothing extra to do. |

## Check your work

- Run the tests of the files you touched, through the build queue. Examples:
  - App: `node scripts/build-queue.mjs --label text-fields -- pnpm --filter @omnyo/app exec vitest run src/components/onboarding/OnboardingViews.test.tsx src/components/git-diff/diff-review-drafts.test.tsx`
  - Bundled plugin: `node scripts/build-queue.mjs --label text-fields -- pnpm --filter omnyo-plugin-automations exec vitest run --config vitest.config.ts src/bot-event-rule.test.tsx`
  - Standalone plugins: `node scripts/build-queue.mjs --label text-fields -- pnpm --filter omnyo-plugin-sentry test:ui`, `node scripts/build-queue.mjs --label text-fields -- pnpm --filter omnyo-plugin-state-machines exec vitest run tests/ui/panel.test.tsx`, `node scripts/build-queue.mjs --label text-fields -- pnpm --filter omnyo-plugin-canvas exec vitest run tests/editor.test.tsx`
  - Then the package's `typecheck` through the queue. A bundled plugin's `@/components/ui/input` import must pass the `omnyo/forkable-plugin-imports` lint rule.
- Tests that type with `fireEvent.change(field, { target: { value } })` keep working: `Input` is a native `input`. Queries by role (`textbox`, `spinbutton` for `type="number"`) and by label keep working when the label stays.
- Compare with the catalog: `pnpm --filter @omnyo/app storybook`, Components → Text field (`components--text-field--overview`).
- Look at each moved form:
  - Light and dark: a 1 px `--input` border and no fill. On a tinted plugin card the field now shows the card through it.
  - Focus with Tab: the border turns `--ring` and a 2 px outline at 35 % sits on the edge. No plugin glow (`stm-input:focus-visible` drew a 3 px box shadow) and no second ring.
  - Invalid and read-only: set `aria-invalid` and `readOnly` on one field and check the red border and the recessed fill.
  - Coarse pointer (the catalog's device picker, or touch emulation): 36 px on a tablet, 40 px on a phone, 16 px text, no zoom on focus in iOS.
  - Forced colours: the focus outline uses `Highlight`.
  - Plugin CSS: inspect the field and check no plugin element rule still sets its padding, height, border or radius.

## Inventory

Raw fields are written over several lines, with `<input` alone on the first line and `type` on another. The three `tag` rules read the whole opening tag, so they can tell a text field from a checkbox; each finds one kind of field wherever it is: a local class string (variant A), State Machines' `stm-input` (variant C) and Skill Discovery's bare `name` fields under `.sd-form` (variant D). The two line rules cover the rest: the first finds every raw input in files whose raw inputs are all text fields; the second finds the `type` line of typed text fields in files that also hold checkboxes, radios or search fields. Untyped text fields in those mixed files are listed by hand with the line of each `<input`. The line rules search only the `paths` they list, so a raw text field in any other file is not counted: when you find one, add its file to the matching rule's `paths`. The fields that stay as they are (see Leave alone) are listed by hand with `leave`, so the [census](README.md#census) knows they have an owner.

```inventory
{
  "rules": [
    {
      "id": "local-class-string-input",
      "tag": "input",
      "pattern": "className=\\{(?:field|input|control)\\}",
      "unless": "\\btype=\"(?:checkbox|radio|file|hidden|range|color|search)\"",
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "Variant A: a raw input drawn by the file's `field`, `input` or `control` string (`DiffReview.tsx`, Automations `bot-editor.tsx`, `src/bot-event-rule.tsx`, `src/bot-upkeep-view.tsx`, `src/luna-brief.tsx`, Team Chat `BotPanel.tsx`, Workspace GitHub `investigation-entry.tsx`). Move each to `Input`. The uncontrolled ones (`bot-event-rule.tsx` `target` and `file`, `investigation-entry.tsx` `file` and `command`) keep `name`, `defaultValue`, `ref` and `aria-describedby`; Automations' handle field keeps its `@` prefix span. Delete the string when the file's last raw `select` and `textarea` have moved too."
    },
    {
      "id": "stm-input-field",
      "tag": "input",
      "pattern": "className=[{\"`]+stm-input(?![\\w-])",
      "unless": "stm-title-input|stm-log-search",
      "paths": ["standalone-plugins/state-machines"],
      "note": "Variant C: a State Machines field on `.stm-input` (`ContextEditor.tsx`, `GuardBuilder.tsx`, `StateInspector.tsx`, `inspector/fields.tsx`, `StartInstanceDialog.tsx`, `NewMachine.tsx`). `Input`, keeping `font-mono`; `stm-input--invalid` becomes `aria-invalid`, `stm-input--short` (`fields.tsx` `DurationField`) a width class, and `StartInstanceDialog`'s computed `type` (number or text) passes through. The title rename (`DraftEditor.tsx`, Inline renames) and the log search (`InstanceLog.tsx`, Search fields) are skipped."
    },
    {
      "id": "sd-form-bare-input",
      "tag": "input",
      "pattern": "^<input name=\"",
      "unless": "\\btype=",
      "paths": ["standalone-plugins/skill-discovery"],
      "note": "Variant D: an untyped field with no class under `.sd-form input:not([type=\"checkbox\"])` (`library-page.tsx` `OperationEditor`: titles and the project-relative path; `pack-explorer.tsx` `PackExportForm`: publisher, pack ID, version, license). These forms are uncontrolled: `Input` keeps `name`, `defaultValue`, `required`, `pattern` and `maxLength`, and `FormData` reads the same values. Narrow `.sd-form input` when the last one has moved."
    },
    {
      "id": "raw-text-input",
      "pattern": "<input\\b",
      "fileTypes": ["tsx"],
      "paths": [
        "apps/app/src/components/onboarding/OnboardingViews.tsx",
        "plugins/storage-retention/managed-panel.tsx",
        "plugins/tasks/views/detail/rail.tsx",
        "plugins/team-chat/app/ChannelTimeline.tsx",
        "standalone-plugins/canvas/components/connections.tsx",
        "standalone-plugins/canvas/components/editor.tsx",
        "standalone-plugins/chat-topics/components/feed.tsx",
        "standalone-plugins/chat-topics/components/tag-settings.tsx",
        "standalone-plugins/sentry/src/ui/policy-control.tsx",
        "standalone-plugins/sentry/src/ui/project-setup.tsx",
        "standalone-plugins/sentry/src/ui/route-editor.tsx"
      ],
      "note": "Every raw `<input` line in files whose raw inputs are all one-line text fields. Move each to `Input`. A checkbox, radio or search input added to one of these files would be counted here by mistake; move the file's path to the second rule if that happens."
    },
    {
      "id": "raw-typed-text-input",
      "pattern": "^\\s*type=\"(?:text|number|date|datetime-local|time|url|email|password|tel)\"\\s*$|<input\\b[^>]*\\btype=\"(?:text|number|date|datetime-local|time|url|email|password|tel)\"",
      "fileTypes": ["tsx"],
      "paths": [
        "plugins/tasks/views/manage/new-task-dialog.tsx",
        "standalone-plugins/canvas/components/node-inspector.tsx",
        "standalone-plugins/sentry/src/ui/view.tsx",
        "standalone-plugins/workdesk/views.tsx"
      ],
      "note": "The `type` line of a raw typed text field (number, date, datetime-local, url, text) in a file that also holds other raw inputs. These files use no `Input` with a `type` line of its own."
    },
    {
      "id": "error-drawn-with-classes",
      "pattern": "\\bborder-destructive (?:ring-1 ring-destructive|focus-visible:ring-destructive)\\b",
      "fileTypes": ["tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "An `Input` that already sets `aria-invalid` and also paints the error by hand. Delete the classes. Focus rings counts two of these lines too."
    }
  ],
  "sites": [
    { "file": "standalone-plugins/canvas/components/node-inspector.tsx", "symbol": "NodeInspector", "lines": [410, 459, 531, 539], "note": "4 untyped raw inputs in `.cnv-field` labels (title, link or file path, and the two `list` bindings, which keep `list` and their `<datalist>`). The file's number fields are counted by `raw-typed-text-input`." },
    { "file": "standalone-plugins/canvas/components/project.tsx", "symbol": "ProjectDrawer form", "lines": [3431], "note": "1 `.cnv-input` title field in the Rename view / Rename section form. The form fits `RenameDialog` (see Rename dialog); the field moves either way." },
    { "file": "standalone-plugins/workspace-github/components/workbench.tsx", "symbol": "RailViews", "lines": [246], "note": "1 raw input for a new saved view's name, `h-7 … bg-surface-recessed … focus-visible:ring-1`. `Input` with `aria-label=\"Saved view name\"`; keep `autoFocus`, `onKeyDown` and `onBlur`." },
    { "file": "plugins/tasks/views/detail/sections.tsx", "symbol": "new sub-task title", "leave": true, "lines": [137], "note": "Leave: a borderless title field (`bg-transparent … outline-none`) that fills the 36 px sub-task row it sits in. `Input` has no borderless look, and restyling it with `border-0 bg-transparent` is not allowed (Open questions)." },
    { "file": "plugins/tasks/views/manage/new-task-dialog.tsx", "symbol": "task title", "leave": true, "lines": [512], "note": "Leave: the dialog's borderless `text-base font-semibold` title field, framed by the dialog itself. Same reason as the sub-task title." },
    { "file": "standalone-plugins/canvas/components/project-chat.tsx", "symbol": "canvas chat line", "leave": true, "lines": [880], "note": "Leave: a one-line chat line (`.cnv-project-chat-line`) that hands off to `experimental_NewThreadComposer` on focus. It writes to an Omnyo chat, so it follows the Chat toolbar pattern, not this family." },
    { "file": "plugins/plugin-api-docs/src/wireframes.tsx", "symbol": "command palette search band, responsive drawer Draft note", "leave": true, "lines": [975, 1100], "note": "Leave: drawings of the UI in the plugin API guide (a read-only `>release` palette band, a demo drawer field), not forms anyone fills in." },
    {"file": "apps/app/src/components/sidebar/glassy/glass-input.tsx", "symbol": "Glass input", "lines": [42], "note": "Use the shared text fields pattern."},
    {"file": "plugins/composer-predictions/app.tsx", "symbol": "Custom prediction model", "lines": [799], "note": "Use the shared text fields pattern."},
    {"file": "plugins/inline-vis/interactive-reply.tsx", "symbol": "Numeric field", "lines": [93], "note": "Use the shared text fields pattern."}
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**93 matching lines in 35 files** (app 4 · plugins 20 · standalone plugins 69), plus 6 listed by hand.

### `local-class-string-input` — 18 elements in 8 files

Variant A: a raw input drawn by the file's `field`, `input` or `control` string (`DiffReview.tsx`, Automations `bot-editor.tsx`, `src/bot-event-rule.tsx`, `src/bot-upkeep-view.tsx`, `src/luna-brief.tsx`, Team Chat `BotPanel.tsx`, Workspace GitHub `investigation-entry.tsx`). Move each to `Input`. The uncontrolled ones (`bot-event-rule.tsx` `target` and `file`, `investigation-entry.tsx` `file` and `command`) keep `name`, `defaultValue`, `ref` and `aria-describedby`; Automations' handle field keeps its `@` prefix span. Delete the string when the file's last raw `select` and `textarea` have moved too.

| File | Lines |
| --- | --- |
| [apps/app/src/components/git-diff/DiffReview.tsx](../../../apps/app/src/components/git-diff/DiffReview.tsx) | 778, 789 |
| [plugins/automations/bot-editor.tsx](../../../plugins/automations/bot-editor.tsx) | 526, 542, 810 |
| [plugins/automations/src/bot-event-rule.tsx](../../../plugins/automations/src/bot-event-rule.tsx) | 652, 711, 731 |
| [plugins/automations/src/bot-upkeep-view.tsx](../../../plugins/automations/src/bot-upkeep-view.tsx) | 156, 168 |
| [plugins/automations/src/luna-brief.tsx](../../../plugins/automations/src/luna-brief.tsx) | 233, 247 |
| [plugins/team-chat/app/BotPanel.tsx](../../../plugins/team-chat/app/BotPanel.tsx) | 630, 1063, 1147 |
| [standalone-plugins/workspace-github/components/investigation-entry.tsx](../../../standalone-plugins/workspace-github/components/investigation-entry.tsx) | 222, 226 |
| [standalone-plugins/workspace-github/components/review-form.tsx](../../../standalone-plugins/workspace-github/components/review-form.tsx) | 151 |

### `stm-input-field` — 20 elements in 6 files

Variant C: a State Machines field on `.stm-input` (`ContextEditor.tsx`, `GuardBuilder.tsx`, `StateInspector.tsx`, `inspector/fields.tsx`, `StartInstanceDialog.tsx`, `NewMachine.tsx`). `Input`, keeping `font-mono`; `stm-input--invalid` becomes `aria-invalid`, `stm-input--short` (`fields.tsx` `DurationField`) a width class, and `StartInstanceDialog`'s computed `type` (number or text) passes through. The title rename (`DraftEditor.tsx`, Inline renames) and the log search (`InstanceLog.tsx`, Search fields) are skipped.

| File | Lines |
| --- | --- |
| [standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx](../../../standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx) | 100, 130, 300, 326 |
| [standalone-plugins/state-machines/src/ui/inspector/fields.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/fields.tsx) | 75, 262 |
| [standalone-plugins/state-machines/src/ui/inspector/GuardBuilder.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/GuardBuilder.tsx) | 374, 403, 540 |
| [standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/StateInspector.tsx) | 902, 1119, 1336, 1479 |
| [standalone-plugins/state-machines/src/ui/instance/StartInstanceDialog.tsx](../../../standalone-plugins/state-machines/src/ui/instance/StartInstanceDialog.tsx) | 217 |
| [standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx](../../../standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx) | 179, 387, 454, 563, 889, 899 |

### `sd-form-bare-input` — 10 elements in 2 files

Variant D: an untyped field with no class under `.sd-form input:not([type="checkbox"])` (`library-page.tsx` `OperationEditor`: titles and the project-relative path; `pack-explorer.tsx` `PackExportForm`: publisher, pack ID, version, license). These forms are uncontrolled: `Input` keeps `name`, `defaultValue`, `required`, `pattern` and `maxLength`, and `FormData` reads the same values. Narrow `.sd-form input` when the last one has moved.

| File | Lines |
| --- | --- |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 549, 571, 578, 602, 612, 639 |
| [standalone-plugins/skill-discovery/pack-explorer.tsx](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | 1093, 1097, 1107, 1111 |

### `raw-text-input` — 31 lines in 11 files

Every raw `<input` line in files whose raw inputs are all one-line text fields. Move each to `Input`. A checkbox, radio or search input added to one of these files would be counted here by mistake; move the file's path to the second rule if that happens.

| File | Lines |
| --- | --- |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | 780 |
| [plugins/storage-retention/managed-panel.tsx](../../../plugins/storage-retention/managed-panel.tsx) | 461 |
| [plugins/tasks/views/detail/rail.tsx](../../../plugins/tasks/views/detail/rail.tsx) | 217 |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 1002 |
| [standalone-plugins/canvas/components/connections.tsx](../../../standalone-plugins/canvas/components/connections.tsx) | 85, 123 |
| [standalone-plugins/canvas/components/editor.tsx](../../../standalone-plugins/canvas/components/editor.tsx) | 276, 285 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 1102, 1126 |
| [standalone-plugins/chat-topics/components/tag-settings.tsx](../../../standalone-plugins/chat-topics/components/tag-settings.tsx) | 66, 77, 87 |
| [standalone-plugins/sentry/src/ui/policy-control.tsx](../../../standalone-plugins/sentry/src/ui/policy-control.tsx) | 60 |
| [standalone-plugins/sentry/src/ui/project-setup.tsx](../../../standalone-plugins/sentry/src/ui/project-setup.tsx) | 442, 507, 534, 544, 555 |
| [standalone-plugins/sentry/src/ui/route-editor.tsx](../../../standalone-plugins/sentry/src/ui/route-editor.tsx) | 121, 125, 129, 133, 142, 172, 181, 192, 200, 208, 212, 217 |

### `raw-typed-text-input` — 10 lines in 4 files

The `type` line of a raw typed text field (number, date, datetime-local, url, text) in a file that also holds other raw inputs. These files use no `Input` with a `type` line of its own.

| File | Lines |
| --- | --- |
| [plugins/tasks/views/manage/new-task-dialog.tsx](../../../plugins/tasks/views/manage/new-task-dialog.tsx) | 696 |
| [standalone-plugins/canvas/components/node-inspector.tsx](../../../standalone-plugins/canvas/components/node-inspector.tsx) | 446, 959, 973, 984, 997 |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | 1130 |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | 863, 1254, 1277 |

### `error-drawn-with-classes` — 4 lines in 4 files

An `Input` that already sets `aria-invalid` and also paints the error by hand. Delete the classes. Focus rings counts two of these lines too.

| File | Lines |
| --- | --- |
| [apps/app/src/components/settings/GeneralSettingsPage.tsx](../../../apps/app/src/components/settings/GeneralSettingsPage.tsx) | 154 |
| [plugins/connect/app.tsx](../../../plugins/connect/app.tsx) | 527 |
| [plugins/omnyo-account/app.tsx](../../../plugins/omnyo-account/app.tsx) | 447 |
| [plugins/tasks/views/manage/new-project-dialog.tsx](../../../plugins/tasks/views/manage/new-project-dialog.tsx) | 224 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/canvas/components/node-inspector.tsx](../../../standalone-plugins/canvas/components/node-inspector.tsx) | `NodeInspector`, lines 410, 459, 531, 539 | 4 untyped raw inputs in `.cnv-field` labels (title, link or file path, and the two `list` bindings, which keep `list` and their `<datalist>`). The file's number fields are counted by `raw-typed-text-input`. |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | `ProjectDrawer form`, lines 3431 | 1 `.cnv-input` title field in the Rename view / Rename section form. The form fits `RenameDialog` (see Rename dialog); the field moves either way. |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | `RailViews`, lines 246 | 1 raw input for a new saved view's name, `h-7 … bg-surface-recessed … focus-visible:ring-1`. `Input` with `aria-label="Saved view name"`; keep `autoFocus`, `onKeyDown` and `onBlur`. |
| [apps/app/src/components/sidebar/glassy/glass-input.tsx](../../../apps/app/src/components/sidebar/glassy/glass-input.tsx) | `Glass input`, lines 42 | Use the shared text fields pattern. |
| [plugins/composer-predictions/app.tsx](../../../plugins/composer-predictions/app.tsx) | `Custom prediction model`, lines 799 | Use the shared text fields pattern. |
| [plugins/inline-vis/interactive-reply.tsx](../../../plugins/inline-vis/interactive-reply.tsx) | `Numeric field`, lines 93 | Use the shared text fields pattern. |

## Left alone on purpose

0 more sites match this family but stay as they are, for the reason in each rule, plus 4 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [plugins/tasks/views/detail/sections.tsx](../../../plugins/tasks/views/detail/sections.tsx) | `new sub-task title`, lines 137 | Leave: a borderless title field (`bg-transparent … outline-none`) that fills the 36 px sub-task row it sits in. `Input` has no borderless look, and restyling it with `border-0 bg-transparent` is not allowed (Open questions). |
| [plugins/tasks/views/manage/new-task-dialog.tsx](../../../plugins/tasks/views/manage/new-task-dialog.tsx) | `task title`, lines 512 | Leave: the dialog's borderless `text-base font-semibold` title field, framed by the dialog itself. Same reason as the sub-task title. |
| [standalone-plugins/canvas/components/project-chat.tsx](../../../standalone-plugins/canvas/components/project-chat.tsx) | `canvas chat line`, lines 880 | Leave: a one-line chat line (`.cnv-project-chat-line`) that hands off to `experimental_NewThreadComposer` on focus. It writes to an Omnyo chat, so it follows the Chat toolbar pattern, not this family. |
| [plugins/plugin-api-docs/src/wireframes.tsx](../../../plugins/plugin-api-docs/src/wireframes.tsx) | `command palette search band, responsive drawer Draft note`, lines 975, 1100 | Leave: drawings of the UI in the plugin API guide (a read-only `>release` palette band, a demo drawer field), not forms anyone fills in. |

<!-- inventory:end -->

## Open questions

- Raw `<label>` elements: no file in `apps/app` imports `Label` (only two plugins do), and most raw labels use `text-xs font-medium text-muted-foreground`, while `Label` is 13 px with `leading-none`. Forms could move to `Label`, `Label` could gain that small muted look (as the planned `Field` in [Plugin-local primitives](plugin-local-primitives.md#build-first) assumes), or raw labels could stay. **Until decided:** keep raw labels with their classes; this page does not count them.
- `Input` has no small or borderless size, though pickers and toolbars want 24 to 32 px fields with 12 px text and some inline fields want no border (open on [Text field](../components/text-field.md) too). **Until decided:** use the 28 px field, and leave borderless fields alone, as [When `Input` lacks what a site needs](#when-input-lacks-what-a-site-needs) says.
