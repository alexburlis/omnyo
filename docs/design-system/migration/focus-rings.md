# Focus rings

Hand-written keyboard focus indicators (Tailwind `ring-*` box shadows, hand-built `focus-visible:outline-*` classes, local ring constants and plain CSS outlines) move onto the three shared ring classes. Target: [Focus](../foundations/focus.md) (`FOCUS_RING_CLASS`, `INSET_FOCUS_RING_CLASS`, `FIELD_FOCUS_RING_CLASS`).

Why it matters: a `ring-*` class is a box shadow, and box shadows are not
painted in forced colours, so those controls lose their focus indicator in
Windows high contrast. The hand-written rings also disagree with each other
(1 px or 2 px, inside or outside, `--ring`, `--sidebar-ring`, `--primary`,
`--foreground`, at 100%, 80% or 60%). The shared classes are 2 px outlines in
`--ring`, which follows the macOS accent colour.

| Class | Classes it adds | Use on |
| --- | --- | --- |
| `FOCUS_RING_CLASS` | `outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring/80` | Anything with room around it: buttons, links, chips, cards, disclosure summaries |
| `INSET_FOCUS_RING_CLASS` | same with `focus-visible:-outline-offset-2` | Rows in a list or an `overflow-hidden` card, segments in a track, anything flush with a clipping edge |
| `FIELD_FOCUS_RING_CLASS` | `outline-none focus-visible:border-ring focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-ring/35` | Text fields, text areas and select triggers that draw their own border |

Source: [`focus-ring.ts`](../../../packages/shared-ui/src/components/ui/focus-ring.ts).

## Spot it

The rules in [Inventory](#inventory) match 359 lines on 17 Dec 2026 (tests and
stories left out): 203 box-shadow rings, 4 dead `ring-0`, 44 hand-built outline
classes, 52 lines of the Tasks Work patch and 56 plain CSS outlines.

| Variant | What it looks like | Example |
| --- | --- | --- |
| A. Box-shadow ring, outside | `focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring`, or `ring-2` | [`MachineSettingsView.tsx:204`](../../../apps/app/src/views/MachineSettingsView.tsx), [`info-list.tsx:113`](../../../apps/app/src/components/secondary-panel/info/info-list.tsx), [`dev-servers.tsx:119`](../../../standalone-plugins/glance/components/dev-servers.tsx) |
| B. Box-shadow ring, inset | `focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring` | [`NeedsYouPage.tsx:105`](../../../apps/app/src/views/NeedsYouPage.tsx), [`monaco-editor/app.tsx:643`](../../../plugins/monaco-editor/app.tsx) |
| C. Sidebar ring colour | `ring-sidebar-ring` with `focus-visible:ring-2` | [`provider-usage/app.tsx:346`](../../../plugins/provider-usage/app.tsx), `CHIP_FOCUS_CLASS` in [`SidebarUpdatesBadge.tsx:34`](../../../apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx), [`sidebar.tsx:2968`](../../../apps/app/src/components/ui/sidebar.tsx) |
| D. Offset ring, or `focus:` instead of `focus-visible:` | `focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2` | [`account-pool/app.tsx:1183`](../../../plugins/account-pool/app.tsx), [`pdf-preview/app.tsx:88`](../../../plugins/pdf-preview/app.tsx), [`new-task-dialog.tsx:703`](../../../plugins/tasks/views/manage/new-task-dialog.tsx) |
| E. Ring drawn on another element | `group-focus-visible/tab-pill-affordance:ring-1` on a child; `has-focus-visible:ring-1` or `focus-within:outline-2` on a wrapper | [`tab-pill.tsx:19`](../../../apps/app/src/components/ui/tab-pill.tsx), [`workflow-setup.tsx:290`](../../../plugins/automations/workflow-setup.tsx) (a label around a visually hidden file input) |
| F. Field ring on a frame | `focus-within:border-ring focus-within:outline-2 … outline-ring/35` or `focus-within:ring-1 focus-within:ring-ring` on a box around a borderless input or editor | [`BrowserFindBar.tsx:142`](../../../apps/app/src/components/secondary-panel/BrowserFindBar.tsx), [`task-activity.tsx:525`](../../../plugins/tasks/views/activity/task-activity.tsx), [`MessageComposer.tsx:913`](../../../plugins/team-chat/app/MessageComposer.tsx) (`focus-within:border-ring/60`) |
| G. Dead suppression | `focus-visible:ring-0` on a shared `Input` or `Textarea` | [`ModelReasoningPicker.tsx:2082`](../../../apps/app/src/components/pickers/ModelReasoningPicker.tsx), [`GitDiffToolbar.tsx:176`](../../../apps/app/src/components/secondary-panel/GitDiffToolbar.tsx), [`ThreadStorageSection.tsx:269`](../../../apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx), [`automations/detail-view.tsx:685`](../../../plugins/automations/detail-view.tsx) |
| H. Hand-built outline classes | `focus-visible:outline-2 focus-visible:outline-ring`, `…outline-foreground`, `…outline-ring/60`, bare `focus-visible:outline`, or a full copy of a shared class | [`recipe-chooser.tsx:144`](../../../plugins/automations/src/recipe-chooser.tsx), [`bot-editor.tsx:60`](../../../plugins/automations/bot-editor.tsx), [`DiffReview.tsx:66`](../../../apps/app/src/components/git-diff/DiffReview.tsx), [`workflow-panel.tsx:1109`](../../../plugins/automations/workflow-panel.tsx) (the inset class at 60%), [`message-actions.tsx:406`](../../../apps/app/src/components/thread/timeline/message-actions.tsx), [`mention-card.tsx:65`](../../../standalone-plugins/workspace-github/components/mention-card.tsx) (bare `outline`, 1 px) |
| I. Local ring constants | A plugin's own `FOCUS_RING_CLASS`, or the Tasks Work patch `WORK_FOCUS_RING_CLASS`, `WORK_INSET_FOCUS_RING_CLASS`, `WORK_OUTLINE_SOLID_CLASS`, `WORK_FOCUS_SCOPE_CLASS`, `WORK_DIALOG_FOCUS_SCOPE_CLASS` | [`plugin-api-docs/src/annotation.tsx:27`](../../../plugins/plugin-api-docs/src/annotation.tsx), [`tasks/views/work/focus.ts`](../../../plugins/tasks/views/work/focus.ts) and its 9 importers |
| J. Plain CSS outline | `.x:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }`, also with `var(--stm-focus)`, `var(--sentry-accent)` or `var(--primary)` | [`chat-topics/app.css:2103-2126`](../../../standalone-plugins/chat-topics/app.css) (one rule for 21 selectors), [`state-machines/src/styles/inspector.css:402`](../../../standalone-plugins/state-machines/src/styles/inspector.css), [`sentry/src/ui/style.css:123`](../../../standalone-plugins/sentry/src/ui/style.css), [`inline-ui/comparison.css:162`](../../../standalone-plugins/inline-ui/comparison.css) |
| K. Plain CSS halo on a field | `outline: none; border-color: var(--ring); box-shadow: 0 0 0 3px color-mix(in oklab, var(--ring) 22%, transparent);` | [`state-machines/src/styles/forms.css:84`](../../../standalone-plugins/state-machines/src/styles/forms.css), [`attention.css:281`](../../../standalone-plugins/state-machines/src/styles/attention.css), [`chat-topics/app.css:1749`](../../../standalone-plugins/chat-topics/app.css) |

Snippets, as they are in the code:

```tsx
// A: apps/app/src/views/MachineSettingsView.tsx:204
"-ml-1 inline-flex items-center gap-1 rounded-sm px-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring",

// B: apps/app/src/views/NeedsYouPage.tsx:105
className="flex min-w-0 flex-wrap items-start gap-2 px-3 py-2.5 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"

// C: apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx:34
const CHIP_FOCUS_CLASS =
  "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-sidebar-ring";

// D: plugins/account-pool/app.tsx:1183
<DialogClose className="-mr-1 shrink-0 cursor-pointer rounded-sm opacity-70 transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2">

// F: apps/app/src/components/secondary-panel/BrowserFindBar.tsx:142
className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md border border-input bg-background/70 px-2 focus-within:border-ring focus-within:outline-solid focus-within:outline-2 focus-within:outline-offset-0 focus-within:outline-ring/35"

// G: apps/app/src/components/pickers/ModelReasoningPicker.tsx:2082 (on <Input>)
className="h-7 border-0 bg-transparent pl-8 pr-2 text-xs text-foreground placeholder:text-subtle-foreground shadow-none focus-visible:ring-0"

// H: plugins/automations/src/recipe-chooser.tsx:144 (an <a>)
className="ml-1 inline-block min-h-7 underline focus-visible:outline-2 max-sm:min-h-11 pointer-coarse:min-h-11"
```

```css
/* J: standalone-plugins/state-machines/src/styles/inspector.css:402 */
.stm-text-button:focus-visible {
  outline: 2px solid var(--stm-focus);
  outline-offset: 2px;
  border-radius: 4px;
}

/* K: standalone-plugins/state-machines/src/styles/forms.css:84 */
.stm-input:focus-visible {
  outline: none;
  border-color: var(--ring);
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--ring) 22%, transparent);
}
```

Who owns a line that two families match: this page owns the ring classes and
focus CSS on any element. When the element itself is hand-made (an icon
button, a row, a field), its own family replaces the element:
[icon-buttons](icon-buttons.md), [buttons](buttons.md),
[list-rows](list-rows.md), [text-fields](text-fields.md),
[search-fields](search-fields.md). Moving an element onto a shared component
removes its ring too, because every shared control already draws one. A
search box whose frame draws `focus-within:ring-*`
([`workspace-github/components/workbench.tsx:433`](../../../standalone-plugins/workspace-github/components/workbench.tsx))
belongs to [search-fields](search-fields.md), and the rules below skip it.
The rules also skip lines another page counts: list rows that
[list-rows](list-rows.md) matches (`rounded-[10px] px-2.5` and the
Automations `min-h-7 … rounded-md px-2` rows, plus its two hand-listed rows
in `workspace-github` and `canvas`) and error rings
(`border-destructive focus-visible:ring-destructive`), which
[text-fields](text-fields.md) replaces with `aria-invalid`. One line can
also need an unrelated change on another page (a bare `rounded` for
[radii](radii.md), an arbitrary shadow for [shadows](shadows.md)); each page
counts its own change.

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*`, and `standalone-plugins/*` in this repository (most depend on `@omnyo/shared-ui` directly, for example [`glance/components/page.tsx:21`](../../../standalone-plugins/glance/components/page.tsx)) | `import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";` |
| `plugins/*` (bundled, forkable) | `import { FOCUS_RING_CLASS } from "@/components/ui/focus-ring";` |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/focus-ring.json` (item [`focus-ring.json`](../../../packages/plugin-registry/r/focus-ring.json)), then the `@/components/ui/focus-ring` import |

Two sites here need setup first, in its own commit
([Imports](README.md#when-a-package-cannot-import-shared-ui-yet) in the
playbook gives the steps):

- `standalone-plugins/local-voice` (`app.tsx:247`) has no `@omnyo/shared-ui`
  dependency. Add `"@omnyo/shared-ui": "workspace:*"` to its `dependencies`
  and run `node scripts/build-queue.mjs --label focus-rings -- pnpm install`.
- `plugins/pdf-preview` (`app.tsx:88`) has no `@/*` path. Add the
  `tsconfig.json` path, `resolve: { tsconfigPaths: true }` in
  `vitest.config.ts` and the `@omnyo/shared-ui` dependency, as
  `plugins/keep-awake` has them.

### Pick the class

1. The element is a text field, text area or select trigger with its own
   border → `FIELD_FOCUS_RING_CLASS`. Add `FIELD_INVALID_CLASS` if it can be
   `aria-invalid`.
2. The element is flush with an edge that clips (`overflow-hidden` parent, a
   row in a list or menu, a segment in a track, a full-width summary in a
   card), or the old ring was `ring-inset` or `-outline-offset-2` →
   `INSET_FOCUS_RING_CLASS`.
3. Anything else → `FOCUS_RING_CLASS`.
4. The element is a shared component (`Button`, `ListRow`, `Card`, `Input`,
   `Switch`, `Tabs`, …) → add nothing; delete the focus classes from its
   `className`. They already draw the ring ([Focus](../foundations/focus.md),
   "Shared users").

### A, B, C, D: box-shadow rings

Remove every focus `ring-*`, `ring-offset-*`, `ring-inset`, base
`ring-sidebar-ring` and the `focus-visible:outline-none` that came with them,
then add the class.

```tsx
// Before (MachineSettingsView.tsx:204)
className="-ml-1 inline-flex items-center gap-1 rounded-sm px-1 text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring"

// After
import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";

className={cn(
  "-ml-1 inline-flex items-center gap-1 rounded-sm px-1 text-sm text-muted-foreground hover:text-foreground",
  FOCUS_RING_CLASS,
)}
```

```tsx
// Before (NeedsYouPage.tsx:105)
className="flex min-w-0 flex-wrap items-start gap-2 px-3 py-2.5 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"

// After
className={cn(
  "flex min-w-0 flex-wrap items-start gap-2 px-3 py-2.5",
  INSET_FOCUS_RING_CLASS,
)}
```

| Old classes | New |
| --- | --- |
| `focus-visible:ring-1` / `ring-2` + `focus-visible:ring-ring` | `FOCUS_RING_CLASS` |
| … + `focus-visible:ring-inset` | `INSET_FOCUS_RING_CLASS` |
| … + `focus-visible:ring-offset-1` / `-2`, `ring-offset-background` | `FOCUS_RING_CLASS` (the 2 px gap is built in) |
| `ring-sidebar-ring` + `focus-visible:ring-2` | `INSET_FOCUS_RING_CLASS` on a sidebar row, else `FOCUS_RING_CLASS`. `--sidebar-ring` is `var(--primary)` in both modes and does not follow the macOS accent; `--ring` does (`html[data-system-accent]` in `theme.css`). |
| `focus-visible:ring-foreground` | `FOCUS_RING_CLASS` |
| `focus-visible:ring-destructive` | `FIELD_FOCUS_RING_CLASS` + `FIELD_INVALID_CLASS` and `aria-invalid` |
| `focus:ring-*` (not `-visible`) | The same class. It shows on keyboard focus only, which is the point; a mouse click no longer shows a ring. |
| A local constant (`CHIP_FOCUS_CLASS`) | Delete it; use the shared class at each use. |

With `cn()`, put the shared class after the element's own classes. It brings
its own `outline-none`; drop the old one. `tailwind-merge` does not remove a
leftover `focus-visible:ring-*`, so a missed one still paints a box shadow
under the new outline.

What changes on screen: a 1 px ring flush with the border becomes a 2 px
outline 2 px outside it (or 2 px inside for the inset class), in `--ring` at
80%. The outline follows the element's `border-radius`. Check that the 2 px
gap is not clipped by a parent; if it is, use the inset class.

### E: ring drawn on another element

Move the ring to the element that takes focus when they are the same size.
In [`tab-pill.tsx`](../../../apps/app/src/components/ui/tab-pill.tsx) the
affordance surface fills its button (`size-full`), so the button takes
`rounded-sm` and `FOCUS_RING_CLASS`, and the surface loses
`group-focus-visible/tab-pill-affordance:ring-1 group-focus-visible/tab-pill-affordance:ring-ring`
(drop `focus-visible:outline-none` from `TAB_PILL_AFFORDANCE_BUTTON_BASE_CLASS`
too).

For a visible wrapper around a visually hidden input, give the wrapper
`CHILD_FOCUS_RING_CLASS`. Add it first (see
[Missing from `focus-ring`](#missing-from-focus-ring-add-first)), then:

```tsx
// Before (plugins/automations/workflow-setup.tsx:290)
<label className="relative inline-flex h-6 cursor-pointer items-center gap-1 whitespace-nowrap rounded-md px-2 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring/60 pointer-coarse:h-9">

// After
<label className={cn(
  "relative inline-flex h-6 cursor-pointer items-center gap-1 whitespace-nowrap rounded-md px-2 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground pointer-coarse:h-9",
  CHILD_FOCUS_RING_CLASS,
)}>
```

### F: field ring on a frame

A search box goes to [Search field](../components/search-field.md) (its
input draws the field ring; the icon and clear button sit inside it). Other
frames around a borderless control (a rich-text comment box, a composer)
take `FIELD_FRAME_FOCUS_RING_CLASS` once it exists (see below); the control
inside keeps `outline-none` and draws nothing.

```tsx
// Before (plugins/tasks/views/activity/task-activity.tsx:525)
<div className="mt-3.5 rounded-lg border border-border bg-card px-3.5 pb-2.5 pt-3 shadow-2xs transition-colors focus-within:border-input focus-within:ring-1 focus-within:ring-ring">

// After
<div className={cn(
  "mt-3.5 rounded-lg border border-border bg-card px-3.5 pb-2.5 pt-3 shadow-2xs transition-colors",
  FIELD_FRAME_FOCUS_RING_CLASS,
)}>
```

### G: dead `ring-0`

Shared `Input` and `Textarea` draw an outline, not a ring, so
`focus-visible:ring-0` does nothing. Delete it. If the field sits in a frame
that should own the ring (`ModelReasoningPicker.tsx:2082`, `border-0
bg-transparent` inside a search row), the frame takes the field ring and the
input needs `focus-visible:outline-none` instead; better, use
[Search field](../components/search-field.md) or the shared `Input` with its
own border.

### H: hand-built outline classes

Replace the whole set with one class. A copy that already equals a shared
class (`workflow-panel.tsx:1109` is `INSET_FOCUS_RING_CLASS` at `/60`,
`message-actions.tsx:406` is `FOCUS_RING_CLASS` at full strength) becomes
the import.

```tsx
// Before (plugins/automations/bot-editor.tsx:60)
"block mt-1 min-h-8 max-sm:min-h-11 pointer-coarse:min-h-11 min-w-0 w-full rounded-md border border-input bg-background px-2 py-1 text-sm focus-visible:outline-2 focus-visible:outline-ring";

// After: a field
`block mt-1 min-h-8 max-sm:min-h-11 pointer-coarse:min-h-11 min-w-0 w-full rounded-md border border-input bg-background px-2 py-1 text-sm ${FIELD_FOCUS_RING_CLASS}`;
```

Better still, a hand-made field like that one becomes `Input` or `Textarea`
([text-fields](text-fields.md), [textareas](textareas.md)), and a hand-made
button becomes `Button` ([buttons](buttons.md)).

| Old classes | New |
| --- | --- |
| `focus-visible:outline-2 focus-visible:outline-ring` (or `outline-ring/60`, `outline-foreground`, no colour) | `FOCUS_RING_CLASS`, or `FIELD_FOCUS_RING_CLASS` on a field |
| … + `-outline-offset-2` or `outline-offset-[-2px]` | `INSET_FOCUS_RING_CLASS` |
| bare `focus-visible:outline` | `FOCUS_RING_CLASS` (the bare class is 1 px in `currentColor`) |
| `focus-visible:outline-3 … outline-ring/15` + `focus-visible:border-ring/60` ([`self-improvement/app.tsx:389`](../../../standalone-plugins/self-improvement/app.tsx), a select) | `FIELD_FOCUS_RING_CLASS`, or `SelectTrigger` ([selects](selects.md)) |
| Focus classes in a `className` passed to `Button` (for example `control` in [`bot-suggestion-review.tsx:11`](../../../plugins/automations/src/bot-suggestion-review.tsx), used on `Button` at lines 341–366) | Delete them. `Button` already carries `FOCUS_RING_CLASS` (`button.tsx:10`) and merges `className` with `cn()`, so `focus-visible:outline-foreground` only replaces `outline-ring/80`: the ring turns ink and stops following the accent. Where the same string also styles a plain element (line 295, a bordered field), give that element its own class. |

### I: local constants

- `plugins/plugin-api-docs/src/annotation.tsx:27` exports its own
  `FOCUS_RING_CLASS` (`focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring`:
  no `outline-none`, full strength). Delete it and import the shared one
  wherever the local one is imported.
- The Tasks Work patch ([`focus.ts`](../../../plugins/tasks/views/work/focus.ts))
  restores `focus-visible:outline-solid`, which the shared classes have
  included since 9 Dec 2026 ([Focus](../foundations/focus.md)). Replace
  `WORK_FOCUS_RING_CLASS` with `FOCUS_RING_CLASS` and
  `WORK_INSET_FOCUS_RING_CLASS` with `INSET_FOCUS_RING_CLASS`; delete
  `WORK_OUTLINE_SOLID_CLASS`, `WORK_FOCUS_SCOPE_CLASS` and
  `WORK_DIALOG_FOCUS_SCOPE_CLASS` where they are spread into a `className`
  (the shared `Checkbox`, segmented control and dialog close button already
  draw a solid ring); then delete `focus.ts`. Update the two tests that assert
  the scope classes: "Work page focus scope" in
  [`page.test.tsx`](../../../plugins/tasks/views/work/page.test.tsx) and the
  close-button check in
  [`deploy-source-dialog.test.tsx:166`](../../../plugins/tasks/views/work/deploy-source-dialog.test.tsx).
  Assert the ring on the element instead (`toHaveClass("focus-visible:outline-solid")`).

### J, K: plain CSS

First choice: the element is rendered by the plugin's own TSX, so give it the
class there and delete the CSS rule, including any `outline: none` written for
the same element.

```tsx
// Before: standalone-plugins/state-machines/src/ui/instance/LiveInspector.tsx:308
<button type="button" className="stm-text-button" onClick={onViewLog}>
// + inspector.css:402  .stm-text-button:focus-visible { outline: 2px solid var(--stm-focus); outline-offset: 2px; border-radius: 4px; }

// After
import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";

<button type="button" className={`stm-text-button ${FOCUS_RING_CLASS}`} onClick={onViewLog}>
// and delete the :focus-visible rule. Keep the 4 px corner in the base .stm-text-button rule if the ring needs it.
```

| CSS offset | Class |
| --- | --- |
| `outline-offset: 1px`, `2px`, `3px` | `FOCUS_RING_CLASS` |
| `outline-offset: -1px`, `-2px` | `INSET_FOCUS_RING_CLASS` |
| field (`input`, `textarea`, `select`, `.x-input`), including the K halo | `FIELD_FOCUS_RING_CLASS` |

When no class can reach the element (a selector on content you do not render,
such as editor output, a `:has()` that targets one child, injected DOM), the
CSS stays and waits for the tokens in [Build first](#build-first). For
example, `chat-topics/app.css:2117` rings `.ctf-row-surface` through
`:has(> .ctf-row-main > .ctf-row-link:focus-visible)`, a direct-child match;
`has-focus-visible:` would match any descendant, including the row's action
buttons, so that rule stays CSS. Until
then, at least swap `var(--stm-focus)`, `var(--sentry-accent)` and
`var(--primary)` for `var(--ring)`, and turn a K halo into an outline: box
shadows vanish in forced colours.

### Missing from `focus-ring`: add first

Two forms are missing. Add them to
[`focus-ring.ts`](../../../packages/shared-ui/src/components/ui/focus-ring.ts)
in their own commit, with a row each on [Focus](../foundations/focus.md) and
in the catalog's Foundations → States "Focus" section
([`theme.stories.tsx`](../../../apps/app/src/components/ui/theme.stories.tsx),
the `title="Focus"` section at line 2056). Both use the `has-focus-visible:` variant, which the app
can compile. This differs from the
`group-has-*` / `peer-has-*` forms that
[`tailwind-has-variants.test.ts`](../../../apps/app/src/components/ui/tailwind-has-variants.test.ts)
forbids.

```ts
/** A wrapper whose child takes keyboard focus: a label around a visually hidden input, a tab around its button. */
export const CHILD_FOCUS_RING_CLASS =
  "outline-none has-focus-visible:outline-solid has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring/80";

/** A field frame around a borderless input, text area or editor. The control inside keeps `outline-none`. */
export const FIELD_FRAME_FOCUS_RING_CLASS =
  "outline-none has-focus-visible:border-ring has-focus-visible:outline-solid has-focus-visible:outline-2 has-focus-visible:outline-offset-0 has-focus-visible:outline-ring/35";
```

Shared-ui already draws this wrapper ring once, inline:
`FileDropZone` puts `has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ring/80`
on its label around an `sr-only` file input
([`file-drop-zone.tsx:418`](../../../packages/shared-ui/src/components/ui/file-drop-zone.tsx)).
Move it onto `CHILD_FOCUS_RING_CLASS` in the same commit.

`has-focus-visible:` rather than `focus-within:` so a mouse click on a button
inside the wrapper does not light it; text inputs and `contenteditable`
match `:focus-visible` on a click as well, so a frame lights for typing either
way. The registry item
[`focus-ring.json`](../../../packages/plugin-registry/r/focus-ring.json) is
regenerated with `pnpm --filter @omnyo/plugin-registry generate`.

## Leave alone

| Site | Why |
| --- | --- |
| [`apps/app/src/app.css:215`](../../../apps/app/src/app.css) `:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }` | The default ring for elements with no class, in `@layer base`. Whether it should match `FOCUS_RING_CLASS` is an open question on [Focus](../foundations/focus.md). |
| `app.css:1861` Sonner toast ring (`0 0 0 2px var(--ring)` in a box shadow) | Styles a third-party toast; listed as an open question on Focus. |
| [`plugins/agent-annotations/page-script.ts`](../../../plugins/agent-annotations/page-script.ts) | Injected into third-party pages, where host classes and tokens do not exist; it carries its own `--omnyo-ring`. |
| [`plugins/inline-vis/frame.ts:206`](../../../plugins/inline-vis/frame.ts) and [`standalone-plugins/canvas/lib/frame-styles.ts`](../../../standalone-plugins/canvas/lib/frame-styles.ts) | CSS for sandboxed iframe documents; no Tailwind classes reach them. |
| [`plugins/theme-preview/mock-frame.tsx`](../../../plugins/theme-preview/mock-frame.tsx) and [`plugins/plugin-api-docs/src/wireframes.tsx`](../../../plugins/plugin-api-docs/src/wireframes.tsx) | Mock-ups that imitate app UI. |
| Selection drawn in the ring colour: [`canvas/app.css:404`](../../../standalone-plugins/canvas/app.css) `.cnv-node[data-selected="true"]` (matched by `css-outline`), `canvas/app.css:1027`, `:1243`, `canvas/editor.css:658`, `canvas/project.css:317`, [`graph.css:638`](../../../standalone-plugins/state-machines/src/styles/graph.css) (dashed connect target), [`self-improvement/app.css:102`](../../../standalone-plugins/self-improvement/app.css) (element highlight) | Selection or highlight marks, not keyboard focus. `graph.css:283` (`.stm-edge-label--selected`) and `graph.css:340` (`.stm-node--selected`) each share one rule between `:focus-visible` and the selected state, and the `css-outline` rule counts both; split each when you migrate it, and move only the `:focus-visible` half. |
| Menu rows on `MENU_ITEM_BASE_CLASS` (`outline-none`) | The highlight fill is their focus indicator, as in a native menu. |
| An `outline-none` input inside a frame that draws focus | The frame is the indicator (variant F). |
| `packages/shared-ui/src/components/ui/*` | The owners. `inline-rename-editor.tsx:124` (`outline-ring/60`) and `SIDEBAR_CONTROL_BUTTON_CLASS` (no ring) are open questions on Focus. |

Not counted here: `outline-none` with no focus style at all (32 lines,
listed on [Focus](../foundations/focus.md), for example
[`prompt-library/app.tsx:949`](../../../plugins/prompt-library/app.tsx)).
Each needs a look, because a bare input inside a frame is fine; a rule
cannot tell them apart.

## Check your work

- **Tests.** Run the guard and the tests of every file you touched, through
  the build queue:
  `node scripts/build-queue.mjs --label focus-rings -- pnpm --filter @omnyo/app test src/components/ui/design-tokens.test.ts`.
  Put no `--` before the file: pnpm passes it on, and Vitest then ignores
  the file and runs every test. For a plugin,
  `node scripts/build-queue.mjs --label focus-rings -- pnpm --filter <name in its package.json> test <file>`
  (Tasks is `omnyo-plugin-tasks`, PDF Preview `omnyo-plugin-pdf-preview`).
  `local-voice` has no `test` script: run its `typecheck` and `lint` scripts
  instead. After you add a `focus-ring` import, also run the package's
  `typecheck`, and for a forkable plugin its `lint` (the
  `omnyo/forkable-plugin-imports` rule), both through the queue. Tests that
  assert the old classes:
  [`plugins/tasks/views/work/page.test.tsx`](../../../plugins/tasks/views/work/page.test.tsx)
  ("Work page focus scope"),
  [`deploy-source-dialog.test.tsx`](../../../plugins/tasks/views/work/deploy-source-dialog.test.tsx).
  `plugins/theme-preview/app.test.tsx:273` asserts `focus-visible:outline-2`
  and `outline-3` on the mock frame, which stays as it is.
- **Catalog.** `pnpm --filter @omnyo/app storybook`, Foundations → States,
  "Focus": compare your control with the three specimens.
- **Keyboard.** Tab through the screen: every control shows one 2 px ring,
  never two (a leftover `ring-*` under the outline) and never none. Click the
  same controls: buttons show nothing, fields show their ring.
- **Clipping.** In lists, cards and scroll areas, the ring is whole on all
  four sides; if not, switch to the inset class.
- **Light and dark.** The ring is `--ring` at 80% in both; check it reads on
  tinted rows and on `bg-control-primary` buttons.
- **macOS accent.** In the desktop app with a system accent colour, the ring
  takes the accent; former `ring-sidebar-ring` sites now do too.
- **Forced colours.** Chrome DevTools → Rendering → "Emulate CSS media
  feature forced-colors: active". The ring stays (`--ring` is `Highlight`);
  the old `ring-*` indicators disappear here, which is the bug this family
  fixes.
- **Coarse pointer.** Nothing changes; check the ring still fits around the
  larger touch sizes.

When the family is done, widen the guard in
[`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts)
(`focus-visible:ring-(?:\d|ring)\b`, today only `packages/shared-ui/src` and
the catalog examples) to the app and plugins.

## Build first

Each token added here follows [Adding or removing a token](README.md#adding-or-removing-a-token).

Only for plain CSS that no class can reach (variant J and K leftovers). The
Tailwind sites do not wait for this.

**Focus ring tokens in `theme.css`.** Add to the `:root, .light` block of
[`theme.css`](../../../apps/app/src/components/ui/theme.css), next to
`--ring` (they do not change with the mode; `--ring` does, and these follow
it):

```css
--focus-ring-width: 2px;
--focus-ring-offset: 2px;
--focus-ring-color: color-mix(in oklab, var(--ring) 80%, transparent);
--focus-ring-field-color: color-mix(in oklab, var(--ring) 35%, transparent);
```

| Token | Value | Matches |
| --- | --- | --- |
| `--focus-ring-width` | `2px` | `focus-visible:outline-2` in all three classes |
| `--focus-ring-offset` | `2px` | `outline-offset-2` (`FOCUS_RING_CLASS`); inset is `calc(-1 * var(--focus-ring-offset))` |
| `--focus-ring-color` | `--ring` at 80% | `outline-ring/80` |
| `--focus-ring-field-color` | `--ring` at 35% | `outline-ring/35` (`FIELD_FOCUS_RING_CLASS`) |

Plain CSS then reads:

```css
.x:focus-visible {
  outline: var(--focus-ring-width) solid var(--focus-ring-color);
  outline-offset: var(--focus-ring-offset); /* inset: calc(-1 * var(--focus-ring-offset)) */
}
.x-input:focus-visible {
  border-color: var(--ring);
  outline: var(--focus-ring-width) solid var(--focus-ring-field-color);
  outline-offset: 0;
}
```

- `--ring` is set on `html` in every case (`:root, .light`, `.dark`,
  `html[data-system-accent]`, `html[data-window-focused="false"]`, forced
  colours), so mixes declared on `:root` follow it. Nothing in the app or a
  plugin sets `--ring` on a descendant today.
- Guard: a `theme.test.ts` case that the four tokens exist and that the
  strings in `focus-ring.ts` use the same width, offset and strengths.
  Optionally write the classes with the tokens
  (`focus-visible:outline-(--focus-ring-color)`) so they cannot drift.
- Document them in the Focus page's "Rings" table; the catalog's States
  "Focus" section gets a plain-CSS specimen.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "tw-ring",
      "pattern": "(?<![\\w-])(?:[\\w\\[\\]&>=/()-]+:)*(?:(?:group|peer)-)?(?:has-)?focus(?:-visible|-within)?(?:/[\\w-]+)?:ring-(?!0(?![\\w.])|\\[0)",
      "unless": "focus-within:ring-|border-destructive (?:ring-1 ring-destructive|focus-visible:ring-destructive)\\b|grid h-7 w-full grid-cols-\\[0\\.875rem_minmax\\(0,1fr\\)_auto\\]|flex w-full items-start gap-2 rounded-md px-2 py-2 text-left",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/theme-preview/mock-frame.tsx",
        "plugins/plugin-api-docs/src/wireframes.tsx"
      ],
      "note": "Variants A–E: focus drawn with a `ring-*` box shadow. Replace with `FOCUS_RING_CLASS` or `INSET_FOCUS_RING_CLASS` (rows, `ring-inset`). Skips `focus-within:` frames (listed by hand, or search-fields), error rings (text-fields) and the two rows list-rows lists by hand."
    },
    {
      "id": "tw-ring-zero",
      "pattern": "(?<![\\w-])(?:[\\w\\[\\]&>=/()-]+:)*focus(?:-visible)?:ring-(?:0(?![\\w.])|\\[0)",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry"
      ],
      "note": "Variant G: `focus-visible:ring-0` on a shared `Input` or `Textarea` does nothing (they draw an outline). Delete it."
    },
    {
      "id": "tw-outline",
      "pattern": "(?<![\\w-])(?:[\\w\\[\\]&>=/()-]+:)*(?:(?:group|peer)-)?(?:has-)?focus(?:-visible|-within)?(?:/[\\w-]+)?:-?outline(?:-(?!none\\b|hidden\\b)|(?=[\\s\"'`]))",
      "unless": "^\\s*(?:\\*|//)|focus-within:outline|rounded-\\[10px\\] px-2(?:\\.5)?\\b|\\bmin-h-7\\b[^\"'`]*\\brounded-md px-2\\b",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/theme-preview/mock-frame.tsx",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "plugins/tasks/views/work/focus.ts"
      ],
      "note": "Variants H and I: focus drawn with hand-built `outline-*` classes, including copies of the shared classes. Replace with the shared class. Skips the Automations sidebar rows that list-rows counts."
    },
    {
      "id": "work-focus-patch",
      "pattern": "WORK_(?:INSET_)?FOCUS_RING_CLASS|WORK_FOCUS_SCOPE_CLASS|WORK_OUTLINE_SOLID_CLASS|WORK_DIALOG_FOCUS_SCOPE_CLASS",
      "paths": ["plugins/tasks"],
      "fileTypes": ["ts", "tsx"],
      "note": "Variant I: the Tasks Work patch, definitions, imports and uses. Use the shared classes and delete `focus.ts`."
    },
    {
      "id": "css-outline",
      "pattern": "outline:\\s*\\d+(?:\\.\\d+)?px\\s+solid\\s+(?:var\\(--(?:ring|stm-focus|sentry-accent)\\b|color-mix\\(in \\w+,\\s*var\\(--ring\\))",
      "fileTypes": ["css", "ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/app.css",
        "plugins/agent-annotations/page-script.ts",
        "plugins/inline-vis/frame.ts",
        "standalone-plugins/canvas/lib/frame-styles.ts",
        "plugins/theme-preview"
      ],
      "note": "Variant J: plain CSS outlines. Move to the class in TSX where the plugin renders the element; otherwise wait for the CSS tokens in Build first. `canvas/app.css:404` is a selection outline: leave it."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/secondary-panel/BrowserFindBar.tsx", "symbol": "find field frame (line 142)", "note": "Variant F: `focus-within:` copy of the field ring. `FIELD_FRAME_FOCUS_RING_CLASS` once added, or a search field." },
    { "file": "plugins/tasks/views/activity/task-activity.tsx", "symbol": "comment box frame (line 525)", "note": "Variant F: `focus-within:ring-1 focus-within:ring-ring` → `FIELD_FRAME_FOCUS_RING_CLASS` once added." },
    { "file": "plugins/team-chat/app/MessageComposer.tsx", "symbol": "composer frame (line 913)", "note": "Variant F: `focus-within:border-ring/60` is the only focus sign → `FIELD_FRAME_FOCUS_RING_CLASS` once added." },
    { "file": "plugins/automations/workflow-setup.tsx", "symbol": "\"Load from file\" label (line 290)", "note": "Variant E: `focus-within:outline-*` on a label around an `sr-only` file input → `CHILD_FOCUS_RING_CLASS` once added." },
    { "file": "standalone-plugins/state-machines/src/styles/forms.css", "symbol": ".stm-input:focus-visible", "note": "Variant K: box-shadow halo → `FIELD_FOCUS_RING_CLASS` on the input in TSX, or the field tokens." },
    { "file": "standalone-plugins/state-machines/src/styles/attention.css", "symbol": ".stm-decision-actions .stm-textarea:focus", "note": "Variant K: box-shadow halo on `:focus` → field ring." },
    { "file": "standalone-plugins/chat-topics/app.css", "symbol": ".ctf-input:focus-visible", "note": "Variant K: inset and 3 px box-shadow halo → field ring." },
    { "file": "standalone-plugins/inline-ui/comparison.css", "symbol": ".omnyo-inline-comparison__bar:focus-visible, .omnyo-inline-comparison__details > summary:focus-visible", "note": "Variant J with `var(--primary)` and a 3 px offset. inline-ui has no shared-ui dependency; waits for the CSS tokens." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**374 matching lines in 191 files** (app 153 · plugins 138 · standalone plugins 83), plus 8 listed by hand.

### `tw-ring` — 213 lines in 128 files

Variants A–E: focus drawn with a `ring-*` box shadow. Replace with `FOCUS_RING_CLASS` or `INSET_FOCUS_RING_CLASS` (rows, `ring-inset`). Skips `focus-within:` frames (listed by hand, or search-fields), error rings (text-fields) and the two rows list-rows lists by hand.

| File | Lines |
| --- | --- |
| [apps/app/src/components/dialogs/RemotePathBrowser.tsx](../../../apps/app/src/components/dialogs/RemotePathBrowser.tsx) | 445, 578, 730 |
| [apps/app/src/components/git-diff/DiffReview.tsx](../../../apps/app/src/components/git-diff/DiffReview.tsx) | 69 |
| [apps/app/src/components/git-diff/GitDiffCardHeader.tsx](../../../apps/app/src/components/git-diff/GitDiffCardHeader.tsx) | 165 |
| [apps/app/src/components/layout/AppBreadcrumbs.tsx](../../../apps/app/src/components/layout/AppBreadcrumbs.tsx) | 54 |
| [apps/app/src/components/native-shell/NativeShellPage.tsx](../../../apps/app/src/components/native-shell/NativeShellPage.tsx) | 30 |
| [apps/app/src/components/onboarding/AccountStep.tsx](../../../apps/app/src/components/onboarding/AccountStep.tsx) | 246, 262 |
| [apps/app/src/components/onboarding/InterfaceStep.tsx](../../../apps/app/src/components/onboarding/InterfaceStep.tsx) | 125 |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | 174, 584, 787, 823, 831, 1432, 1465 |
| [apps/app/src/components/pickers/model-load-error-message.tsx](../../../apps/app/src/components/pickers/model-load-error-message.tsx) | 124 |
| [apps/app/src/components/pickers/model-picker-chip.tsx](../../../apps/app/src/components/pickers/model-picker-chip.tsx) | 6 |
| [apps/app/src/components/pickers/ModelFavoritesBar.tsx](../../../apps/app/src/components/pickers/ModelFavoritesBar.tsx) | 80, 797 |
| [apps/app/src/components/pickers/ModelPickerMatrix.tsx](../../../apps/app/src/components/pickers/ModelPickerMatrix.tsx) | 181, 200, 203, 846, 1084 |
| [apps/app/src/components/pickers/ModelReasoningPicker.tsx](../../../apps/app/src/components/pickers/ModelReasoningPicker.tsx) | 211, 2029 |
| [apps/app/src/components/pickers/ModelSpeedControl.tsx](../../../apps/app/src/components/pickers/ModelSpeedControl.tsx) | 20 |
| [apps/app/src/components/pickers/ParentThreadPicker.tsx](../../../apps/app/src/components/pickers/ParentThreadPicker.tsx) | 101 |
| [apps/app/src/components/plugin/management/BrowsePluginsTab.tsx](../../../apps/app/src/components/plugin/management/BrowsePluginsTab.tsx) | 252 |
| [apps/app/src/components/plugin/management/PluginAuthorPage.tsx](../../../apps/app/src/components/plugin/management/PluginAuthorPage.tsx) | 163, 189 |
| [apps/app/src/components/plugin/management/PluginCard.tsx](../../../apps/app/src/components/plugin/management/PluginCard.tsx) | 137 |
| [apps/app/src/components/plugin/management/PluginMarketplaceListing.tsx](../../../apps/app/src/components/plugin/management/PluginMarketplaceListing.tsx) | 71, 129, 184 |
| [apps/app/src/components/plugin/PluginNotificationDescription.tsx](../../../apps/app/src/components/plugin/PluginNotificationDescription.tsx) | 73 |
| [apps/app/src/components/plugin/PluginSettings.tsx](../../../apps/app/src/components/plugin/PluginSettings.tsx) | 608 |
| [apps/app/src/components/promptbox/AttachmentPreview.tsx](../../../apps/app/src/components/promptbox/AttachmentPreview.tsx) | 105, 185, 198, 480, 538 |
| [apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx](../../../apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx) | 1413 |
| [apps/app/src/components/promptbox/banner/ThreadBackgroundCommandsCard.tsx](../../../apps/app/src/components/promptbox/banner/ThreadBackgroundCommandsCard.tsx) | 410 |
| [apps/app/src/components/promptbox/banner/ThreadGoalCard.tsx](../../../apps/app/src/components/promptbox/banner/ThreadGoalCard.tsx) | 267 |
| [apps/app/src/components/promptbox/banner/ThreadPromptModeCard.tsx](../../../apps/app/src/components/promptbox/banner/ThreadPromptModeCard.tsx) | 45 |
| [apps/app/src/components/promptbox/banner/ThreadWorkflowStack.tsx](../../../apps/app/src/components/promptbox/banner/ThreadWorkflowStack.tsx) | 89 |
| [apps/app/src/components/promptbox/chrome/ComposerErrorCard.tsx](../../../apps/app/src/components/promptbox/chrome/ComposerErrorCard.tsx) | 63 |
| [apps/app/src/components/promptbox/chrome/ComposerLiveActivityItem.tsx](../../../apps/app/src/components/promptbox/chrome/ComposerLiveActivityItem.tsx) | 122 |
| [apps/app/src/components/promptbox/chrome/ComposerUnifiedStrip.tsx](../../../apps/app/src/components/promptbox/chrome/ComposerUnifiedStrip.tsx) | 243 |
| [apps/app/src/components/promptbox/chrome/MobileTwoTapArchiveButton.tsx](../../../apps/app/src/components/promptbox/chrome/MobileTwoTapArchiveButton.tsx) | 103 |
| [apps/app/src/components/promptbox/chrome/ThreadWorkErrors.tsx](../../../apps/app/src/components/promptbox/chrome/ThreadWorkErrors.tsx) | 240 |
| [apps/app/src/components/promptbox/dock/NewChatDock.tsx](../../../apps/app/src/components/promptbox/dock/NewChatDock.tsx) | 98, 112 |
| [apps/app/src/components/promptbox/editor/PromptImageAnchorPill.tsx](../../../apps/app/src/components/promptbox/editor/PromptImageAnchorPill.tsx) | 224, 292 |
| [apps/app/src/components/promptbox/MicrophonePreferences.tsx](../../../apps/app/src/components/promptbox/MicrophonePreferences.tsx) | 165 |
| [apps/app/src/components/secondary-panel/BrowserFindBar.tsx](../../../apps/app/src/components/secondary-panel/BrowserFindBar.tsx) | 82 |
| [apps/app/src/components/secondary-panel/BrowserTabContent.tsx](../../../apps/app/src/components/secondary-panel/BrowserTabContent.tsx) | 209 |
| [apps/app/src/components/secondary-panel/FilePreviewChrome.tsx](../../../apps/app/src/components/secondary-panel/FilePreviewChrome.tsx) | 69 |
| [apps/app/src/components/secondary-panel/info/info-list.tsx](../../../apps/app/src/components/secondary-panel/info/info-list.tsx) | 113, 388 |
| [apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx](../../../apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx) | 74 |
| [apps/app/src/components/secondary-panel/launcherRow.tsx](../../../apps/app/src/components/secondary-panel/launcherRow.tsx) | 13 |
| [apps/app/src/components/secondary-panel/NewTabActions.tsx](../../../apps/app/src/components/secondary-panel/NewTabActions.tsx) | 79 |
| [apps/app/src/components/secondary-panel/NewTabContentSearch.tsx](../../../apps/app/src/components/secondary-panel/NewTabContentSearch.tsx) | 516 |
| [apps/app/src/components/secondary-panel/NewTabFileSearch.tsx](../../../apps/app/src/components/secondary-panel/NewTabFileSearch.tsx) | 364 |
| [apps/app/src/components/secondary-panel/ThreadMetadataContent.tsx](../../../apps/app/src/components/secondary-panel/ThreadMetadataContent.tsx) | 312, 527 |
| [apps/app/src/components/secondary-panel/ThreadSecondaryPanel.tsx](../../../apps/app/src/components/secondary-panel/ThreadSecondaryPanel.tsx) | 1764 |
| [apps/app/src/components/settings/InterfaceDetailSetting.tsx](../../../apps/app/src/components/settings/InterfaceDetailSetting.tsx) | 149 |
| [apps/app/src/components/settings/MachineAccessSettings.tsx](../../../apps/app/src/components/settings/MachineAccessSettings.tsx) | 375 |
| [apps/app/src/components/settings/MachineEnvironmentSettings.tsx](../../../apps/app/src/components/settings/MachineEnvironmentSettings.tsx) | 485 |
| [apps/app/src/components/settings/MachinesSettingsSection.tsx](../../../apps/app/src/components/settings/MachinesSettingsSection.tsx) | 209, 254, 294, 595 |
| [apps/app/src/components/settings/ProjectsSettingsSection.tsx](../../../apps/app/src/components/settings/ProjectsSettingsSection.tsx) | 222 |
| [apps/app/src/components/settings/ShowMoreToggle.tsx](../../../apps/app/src/components/settings/ShowMoreToggle.tsx) | 25 |
| [apps/app/src/components/settings/UpdatesSettingsSection.tsx](../../../apps/app/src/components/settings/UpdatesSettingsSection.tsx) | 305, 1327, 1514, 1596 |
| [apps/app/src/components/settings/UpstreamCredit.tsx](../../../apps/app/src/components/settings/UpstreamCredit.tsx) | 14 |
| [apps/app/src/components/settings/VoiceInputSettingsSection.tsx](../../../apps/app/src/components/settings/VoiceInputSettingsSection.tsx) | 95 |
| [apps/app/src/components/showcase-hero/ShowcaseArchetypeCards.tsx](../../../apps/app/src/components/showcase-hero/ShowcaseArchetypeCards.tsx) | 35 |
| [apps/app/src/components/showcase-hero/ShowcaseHeroCarousel.tsx](../../../apps/app/src/components/showcase-hero/ShowcaseHeroCarousel.tsx) | 391, 392 |
| [apps/app/src/components/sidebar/SidebarFooterCustomizeHeader.tsx](../../../apps/app/src/components/sidebar/SidebarFooterCustomizeHeader.tsx) | 23 |
| [apps/app/src/components/sidebar/SidebarListHeader.tsx](../../../apps/app/src/components/sidebar/SidebarListHeader.tsx) | 184 |
| [apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx](../../../apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx) | 35 |
| [apps/app/src/components/thread/ArchivedThreadToastDescription.tsx](../../../apps/app/src/components/thread/ArchivedThreadToastDescription.tsx) | 29 |
| [apps/app/src/components/thread/CompactScrollTitle.tsx](../../../apps/app/src/components/thread/CompactScrollTitle.tsx) | 195 |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | 564 |
| [apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx](../../../apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx) | 289, 328, 379 |
| [apps/app/src/components/thread/ThreadContinueControl.tsx](../../../apps/app/src/components/thread/ThreadContinueControl.tsx) | 724 |
| [apps/app/src/components/thread/ThreadInboxReason.tsx](../../../apps/app/src/components/thread/ThreadInboxReason.tsx) | 569, 599, 1143 |
| [apps/app/src/components/thread/timeline/ExpandableTimelineRow.tsx](../../../apps/app/src/components/thread/timeline/ExpandableTimelineRow.tsx) | 372 |
| [apps/app/src/components/thread/timeline/PreviewActivityRow.tsx](../../../apps/app/src/components/thread/timeline/PreviewActivityRow.tsx) | 157 |
| [apps/app/src/components/thread/timeline/StickyUserMessage.tsx](../../../apps/app/src/components/thread/timeline/StickyUserMessage.tsx) | 364 |
| [apps/app/src/components/thread/timeline/TerminalOutputBlock.tsx](../../../apps/app/src/components/thread/timeline/TerminalOutputBlock.tsx) | 177 |
| [apps/app/src/components/thread/timeline/ThreadContextWindowDetails.tsx](../../../apps/app/src/components/thread/timeline/ThreadContextWindowDetails.tsx) | 224 |
| [apps/app/src/components/thread/timeline/ThreadContextWindowIndicator.tsx](../../../apps/app/src/components/thread/timeline/ThreadContextWindowIndicator.tsx) | 182 |
| [apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx) | 1676, 3444 |
| [apps/app/src/components/thread/timeline/TimelineCodeBlock.tsx](../../../apps/app/src/components/thread/timeline/TimelineCodeBlock.tsx) | 112 |
| [apps/app/src/components/thread/timeline/TimelineDetailScroll.tsx](../../../apps/app/src/components/thread/timeline/TimelineDetailScroll.tsx) | 65 |
| [apps/app/src/components/thread/timeline/TimelineRowDetails.tsx](../../../apps/app/src/components/thread/timeline/TimelineRowDetails.tsx) | 138 |
| [apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx](../../../apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx) | 25 |
| [apps/app/src/components/thread/timeline/ToolCallDetailBlock.tsx](../../../apps/app/src/components/thread/timeline/ToolCallDetailBlock.tsx) | 96 |
| [apps/app/src/components/thread/timeline/TurnGitPill.tsx](../../../apps/app/src/components/thread/timeline/TurnGitPill.tsx) | 59, 64, 66 |
| [apps/app/src/components/thread/toc/ThreadTableOfContents.tsx](../../../apps/app/src/components/thread/toc/ThreadTableOfContents.tsx) | 295, 1374, 1411 |
| [apps/app/src/components/thread/user-questions/NativeThreadAttention.tsx](../../../apps/app/src/components/thread/user-questions/NativeThreadAttention.tsx) | 307, 400 |
| [apps/app/src/components/thread/WorkspaceChangesList.tsx](../../../apps/app/src/components/thread/WorkspaceChangesList.tsx) | 76 |
| [apps/app/src/components/tools/plugin-detail-table.tsx](../../../apps/app/src/components/tools/plugin-detail-table.tsx) | 47, 123 |
| [apps/app/src/components/tools/PluginCapabilities.tsx](../../../apps/app/src/components/tools/PluginCapabilities.tsx) | 545 |
| [apps/app/src/components/tools/PluginDetail.tsx](../../../apps/app/src/components/tools/PluginDetail.tsx) | 115 |
| [apps/app/src/components/ui/managed-preview-link.tsx](../../../apps/app/src/components/ui/managed-preview-link.tsx) | 462 |
| [apps/app/src/components/ui/markdown-preview.tsx](../../../apps/app/src/components/ui/markdown-preview.tsx) | 1334 |
| [apps/app/src/components/ui/open-in-editor-button.tsx](../../../apps/app/src/components/ui/open-in-editor-button.tsx) | 28 |
| [apps/app/src/components/ui/sidebar.tsx](../../../apps/app/src/components/ui/sidebar.tsx) | 3091 |
| [apps/app/src/components/ui/tab-pill.tsx](../../../apps/app/src/components/ui/tab-pill.tsx) | 18, 112 |
| [apps/app/src/views/MachineSettingsView.tsx](../../../apps/app/src/views/MachineSettingsView.tsx) | 164, 206, 759, 789 |
| [apps/app/src/views/NeedsYouPage.tsx](../../../apps/app/src/views/NeedsYouPage.tsx) | 105 |
| [apps/app/src/views/thread-detail/ThreadDetailHeader.tsx](../../../apps/app/src/views/thread-detail/ThreadDetailHeader.tsx) | 630, 671 |
| [plugins/account-pool/AccountListRow.tsx](../../../plugins/account-pool/AccountListRow.tsx) | 180 |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | 1183 |
| [plugins/account-usage/components/speed-allowance.tsx](../../../plugins/account-usage/components/speed-allowance.tsx) | 26, 206, 350 |
| [plugins/account-usage/components/usage-footer.tsx](../../../plugins/account-usage/components/usage-footer.tsx) | 1332, 1415 |
| [plugins/agent-annotations/app.tsx](../../../plugins/agent-annotations/app.tsx) | 707 |
| [plugins/automations/detail-view.tsx](../../../plugins/automations/detail-view.tsx) | 151, 448 |
| [plugins/automations/metadata.tsx](../../../plugins/automations/metadata.tsx) | 36 |
| [plugins/automations/workflow-draft-reader.tsx](../../../plugins/automations/workflow-draft-reader.tsx) | 65 |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | 36 |
| [plugins/composer-predictions/app.tsx](../../../plugins/composer-predictions/app.tsx) | 812 |
| [plugins/connect/app.tsx](../../../plugins/connect/app.tsx) | 931 |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 1076, 1350, 1401 |
| [plugins/inline-vis/app.tsx](../../../plugins/inline-vis/app.tsx) | 140, 301, 326, 347 |
| [plugins/inline-vis/interactive-reply.tsx](../../../plugins/inline-vis/interactive-reply.tsx) | 34, 37, 221 |
| [plugins/monaco-editor/app.tsx](../../../plugins/monaco-editor/app.tsx) | 643, 674 |
| [plugins/monaco-editor/components/FileToolbar.tsx](../../../plugins/monaco-editor/components/FileToolbar.tsx) | 194, 234 |
| [plugins/monaco-editor/components/FileTreePanel.tsx](../../../plugins/monaco-editor/components/FileTreePanel.tsx) | 176, 187 |
| [plugins/pdf-preview/app.tsx](../../../plugins/pdf-preview/app.tsx) | 88 |
| [plugins/plugin-api-docs/src/used-by.tsx](../../../plugins/plugin-api-docs/src/used-by.tsx) | 111 |
| [plugins/provider-usage/app.tsx](../../../plugins/provider-usage/app.tsx) | 346, 841, 882, 935, 953 |
| [plugins/push-notifications/chat-notices.tsx](../../../plugins/push-notifications/chat-notices.tsx) | 129, 135, 411 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 1817, 2111, 2678 |
| [plugins/tasks/views/activity/task-activity.tsx](../../../plugins/tasks/views/activity/task-activity.tsx) | 148, 197 |
| [plugins/tasks/views/list/property-menus.tsx](../../../plugins/tasks/views/list/property-menus.tsx) | 140 |
| [plugins/tasks/views/list/row.tsx](../../../plugins/tasks/views/list/row.tsx) | 259 |
| [plugins/tasks/views/manage/new-task-dialog.tsx](../../../plugins/tasks/views/manage/new-task-dialog.tsx) | 703 |
| [plugins/theme-preview/specimens.tsx](../../../plugins/theme-preview/specimens.tsx) | 192, 711 |
| [plugins/theme-preview/theme-picker.tsx](../../../plugins/theme-preview/theme-picker.tsx) | 133, 339 |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | 477, 557, 875 |
| [standalone-plugins/glance/components/companion.tsx](../../../standalone-plugins/glance/components/companion.tsx) | 326 |
| [standalone-plugins/glance/components/dev-servers.tsx](../../../standalone-plugins/glance/components/dev-servers.tsx) | 127, 143, 1258 |
| [standalone-plugins/glance/components/status-banner.tsx](../../../standalone-plugins/glance/components/status-banner.tsx) | 280 |
| [standalone-plugins/pursue/plan-runs.tsx](../../../standalone-plugins/pursue/plan-runs.tsx) | 147 |
| [standalone-plugins/workspace-github/components/sync-notice.tsx](../../../standalone-plugins/workspace-github/components/sync-notice.tsx) | 162 |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | 261, 345, 582, 838, 869, 1054, 1344, 1385 |

### `tw-ring-zero` — 4 lines in 4 files

Variant G: `focus-visible:ring-0` on a shared `Input` or `Textarea` does nothing (they draw an outline). Delete it.

| File | Lines |
| --- | --- |
| [apps/app/src/components/pickers/ModelReasoningPicker.tsx](../../../apps/app/src/components/pickers/ModelReasoningPicker.tsx) | 2086 |
| [apps/app/src/components/secondary-panel/GitDiffToolbar.tsx](../../../apps/app/src/components/secondary-panel/GitDiffToolbar.tsx) | 176 |
| [apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx](../../../apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx) | 269 |
| [plugins/automations/detail-view.tsx](../../../plugins/automations/detail-view.tsx) | 687 |

### `tw-outline` — 46 lines in 31 files

Variants H and I: focus drawn with hand-built `outline-*` classes, including copies of the shared classes. Replace with the shared class. Skips the Automations sidebar rows that list-rows counts.

| File | Lines |
| --- | --- |
| [apps/app/src/components/commands/ThreadSearchPaletteMode.tsx](../../../apps/app/src/components/commands/ThreadSearchPaletteMode.tsx) | 656 |
| [apps/app/src/components/git-diff/DiffReview.tsx](../../../apps/app/src/components/git-diff/DiffReview.tsx) | 66 |
| [apps/app/src/components/promptbox/ComposerEditorSlot.tsx](../../../apps/app/src/components/promptbox/ComposerEditorSlot.tsx) | 253 |
| [apps/app/src/components/thread/timeline/message-actions.tsx](../../../apps/app/src/components/thread/timeline/message-actions.tsx) | 406 |
| [apps/app/src/components/ui/SplitResizeDivider.tsx](../../../apps/app/src/components/ui/SplitResizeDivider.tsx) | 278 |
| [plugins/automations/bot-editor.tsx](../../../plugins/automations/bot-editor.tsx) | 60, 685 |
| [plugins/automations/bot-home.tsx](../../../plugins/automations/bot-home.tsx) | 398 |
| [plugins/automations/bots-sidebar.tsx](../../../plugins/automations/bots-sidebar.tsx) | 269, 296 |
| [plugins/automations/src/bot-event-rule.tsx](../../../plugins/automations/src/bot-event-rule.tsx) | 440, 523 |
| [plugins/automations/src/bot-suggestion-review.tsx](../../../plugins/automations/src/bot-suggestion-review.tsx) | 11 |
| [plugins/automations/src/bot-usage.tsx](../../../plugins/automations/src/bot-usage.tsx) | 112, 124 |
| [plugins/automations/src/luna-brief.tsx](../../../plugins/automations/src/luna-brief.tsx) | 44 |
| [plugins/automations/src/luna-routing-panel.tsx](../../../plugins/automations/src/luna-routing-panel.tsx) | 30 |
| [plugins/automations/src/recipe-chooser.tsx](../../../plugins/automations/src/recipe-chooser.tsx) | 110, 144 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 498, 1109, 1477, 1981 |
| [plugins/automations/workflow-run-history.tsx](../../../plugins/automations/workflow-run-history.tsx) | 222 |
| [plugins/automations/workflow-runs.tsx](../../../plugins/automations/workflow-runs.tsx) | 128 |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | 482, 949 |
| [plugins/browser-automation/visual-controls.tsx](../../../plugins/browser-automation/visual-controls.tsx) | 271 |
| [plugins/plugin-api-docs/src/annotation.tsx](../../../plugins/plugin-api-docs/src/annotation.tsx) | 28 |
| [plugins/tasks/views/work/linear-triage.tsx](../../../plugins/tasks/views/work/linear-triage.tsx) | 25 |
| [plugins/tasks/views/work/publication.tsx](../../../plugins/tasks/views/work/publication.tsx) | 44 |
| [plugins/team-chat/app/BotPanel.tsx](../../../plugins/team-chat/app/BotPanel.tsx) | 29 |
| [plugins/workflows/src/worker-history.tsx](../../../plugins/workflows/src/worker-history.tsx) | 12 |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | 64, 759 |
| [standalone-plugins/local-voice/app.tsx](../../../standalone-plugins/local-voice/app.tsx) | 247 |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 811, 892 |
| [standalone-plugins/self-improvement/app.tsx](../../../standalone-plugins/self-improvement/app.tsx) | 444 |
| [standalone-plugins/tidy/app.tsx](../../../standalone-plugins/tidy/app.tsx) | 339 |
| [standalone-plugins/workspace-github/components/bot-draft.tsx](../../../standalone-plugins/workspace-github/components/bot-draft.tsx) | 197, 207, 217 |
| [standalone-plugins/workspace-github/components/mention-card.tsx](../../../standalone-plugins/workspace-github/components/mention-card.tsx) | 56, 65, 80 |

### `work-focus-patch` — 52 lines in 10 files

Variant I: the Tasks Work patch, definitions, imports and uses. Use the shared classes and delete `focus.ts`.

| File | Lines |
| --- | --- |
| [plugins/tasks/views/work/board.tsx](../../../plugins/tasks/views/work/board.tsx) | 27, 684, 702, 738 |
| [plugins/tasks/views/work/deploy-source-dialog.tsx](../../../plugins/tasks/views/work/deploy-source-dialog.tsx) | 28, 29, 198, 266, 276, 282 |
| [plugins/tasks/views/work/focus.ts](../../../plugins/tasks/views/work/focus.ts) | 11, 13, 15, 23, 27 |
| [plugins/tasks/views/work/header.tsx](../../../plugins/tasks/views/work/header.tsx) | 23, 171, 191, 276, 332, 366, 375, 468, 607, 626, 668 |
| [plugins/tasks/views/work/list.tsx](../../../plugins/tasks/views/work/list.tsx) | 26, 134 |
| [plugins/tasks/views/work/milestone-dialog.tsx](../../../plugins/tasks/views/work/milestone-dialog.tsx) | 25, 26, 112, 203, 211 |
| [plugins/tasks/views/work/page.tsx](../../../plugins/tasks/views/work/page.tsx) | 43, 705, 722, 803, 893 |
| [plugins/tasks/views/work/rail.tsx](../../../plugins/tasks/views/work/rail.tsx) | 40, 126, 216, 284, 455 |
| [plugins/tasks/views/work/sidebar.tsx](../../../plugins/tasks/views/work/sidebar.tsx) | 36, 37, 38, 71, 81, 370, 523 |
| [plugins/tasks/views/work/slip.tsx](../../../plugins/tasks/views/work/slip.tsx) | 13, 429 |

### `css-outline` — 59 lines in 25 files

Variant J: plain CSS outlines. Move to the class in TSX where the plugin renders the element; otherwise wait for the CSS tokens in Build first. `canvas/app.css:404` is a selection outline: leave it.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/composer-panels.css](../../../apps/app/src/components/promptbox/composer-panels.css) | 74 |
| [apps/app/src/components/sidebar/app-rail.css](../../../apps/app/src/components/sidebar/app-rail.css) | 76 |
| [apps/app/src/components/ui/glass-toast.css](../../../apps/app/src/components/ui/glass-toast.css) | 29 |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 474 |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 23, 722, 869 |
| [standalone-plugins/branch-tree/app.css](../../../standalone-plugins/branch-tree/app.css) | 194 |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 130, 295, 396, 401, 726, 797, 824, 977, 1160 |
| [standalone-plugins/canvas/editor.css](../../../standalone-plugins/canvas/editor.css) | 128, 636 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 197, 277, 530, 662, 746, 1076, 1284 |
| [standalone-plugins/chat-groups/app.css](../../../standalone-plugins/chat-groups/app.css) | 38 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 634, 974, 1110, 2268, 2713 |
| [standalone-plugins/chat-topics/decision-inbox.css](../../../standalone-plugins/chat-topics/decision-inbox.css) | 39 |
| [standalone-plugins/chat-topics/task-manager.css](../../../standalone-plugins/chat-topics/task-manager.css) | 33, 134 |
| [standalone-plugins/inline-ui/records.css](../../../standalone-plugins/inline-ui/records.css) | 225, 247 |
| [standalone-plugins/project-actions/app.css](../../../standalone-plugins/project-actions/app.css) | 50, 257 |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 123 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 43 |
| [standalone-plugins/state-machines/src/styles/attention.css](../../../standalone-plugins/state-machines/src/styles/attention.css) | 59 |
| [standalone-plugins/state-machines/src/styles/base.css](../../../standalone-plugins/state-machines/src/styles/base.css) | 184, 433 |
| [standalone-plugins/state-machines/src/styles/chrome.css](../../../standalone-plugins/state-machines/src/styles/chrome.css) | 301, 936 |
| [standalone-plugins/state-machines/src/styles/forms.css](../../../standalone-plugins/state-machines/src/styles/forms.css) | 175, 222, 478 |
| [standalone-plugins/state-machines/src/styles/graph.css](../../../standalone-plugins/state-machines/src/styles/graph.css) | 283, 340 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 65, 296, 403, 611, 763, 1219 |
| [standalone-plugins/stats/app.css](../../../standalone-plugins/stats/app.css) | 21 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 876 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/secondary-panel/BrowserFindBar.tsx](../../../apps/app/src/components/secondary-panel/BrowserFindBar.tsx) | `find field frame (line 142)` | Variant F: `focus-within:` copy of the field ring. `FIELD_FRAME_FOCUS_RING_CLASS` once added, or a search field. |
| [plugins/tasks/views/activity/task-activity.tsx](../../../plugins/tasks/views/activity/task-activity.tsx) | `comment box frame (line 525)` | Variant F: `focus-within:ring-1 focus-within:ring-ring` → `FIELD_FRAME_FOCUS_RING_CLASS` once added. |
| [plugins/team-chat/app/MessageComposer.tsx](../../../plugins/team-chat/app/MessageComposer.tsx) | `composer frame (line 913)` | Variant F: `focus-within:border-ring/60` is the only focus sign → `FIELD_FRAME_FOCUS_RING_CLASS` once added. |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | `"Load from file" label (line 290)` | Variant E: `focus-within:outline-*` on a label around an `sr-only` file input → `CHILD_FOCUS_RING_CLASS` once added. |
| [standalone-plugins/state-machines/src/styles/forms.css](../../../standalone-plugins/state-machines/src/styles/forms.css) | `.stm-input:focus-visible` | Variant K: box-shadow halo → `FIELD_FOCUS_RING_CLASS` on the input in TSX, or the field tokens. |
| [standalone-plugins/state-machines/src/styles/attention.css](../../../standalone-plugins/state-machines/src/styles/attention.css) | `.stm-decision-actions .stm-textarea:focus` | Variant K: box-shadow halo on `:focus` → field ring. |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | `.ctf-input:focus-visible` | Variant K: inset and 3 px box-shadow halo → field ring. |
| [standalone-plugins/inline-ui/comparison.css](../../../standalone-plugins/inline-ui/comparison.css) | `.omnyo-inline-comparison__bar:focus-visible, .omnyo-inline-comparison__details > summary:focus-visible` | Variant J with `var(--primary)` and a 3 px offset. inline-ui has no shared-ui dependency; waits for the CSS tokens. |

<!-- inventory:end -->

## Open questions

- **Owner:** [Build first](#build-first) proposes four `--focus-ring-*`
  variables in `theme.css` so plain plugin CSS can draw the same ring. None
  exist today, and the 56 CSS outlines each hard-code `2px solid` and an
  offset. Add them, or require plugins to move every focusable element to a
  class? **Until decided:** move every element a class can reach onto the
  shared classes; for CSS no class can reach, keep the outline but use
  `var(--ring)` and turn a K halo into an outline, as
  [J, K: plain CSS](#j-k-plain-css) says.
