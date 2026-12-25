# Touch targets

Hand-written 44 px touch targets (`pointer-coarse:min-h-11`, `max-sm:min-h-11`, `pointer-coarse:h-11`, `min-height: 44px` under a coarse-pointer query) move onto one named class. Target: **Build first**, [`COARSE_POINTER_TOUCH_TARGET_CLASS`](touch-targets.md#build-first) in `coarse-pointer-sizing`.

Shared components reach their touch size by themselves: buttons 36 px, fields 36 to 40 px, menu rows in a sheet and select items 44 px, checkboxes and radios a 44 px hit area ([Touch, Touch targets](../foundations/touch.md#touch-targets)). Plugins and a few app parts add a 44 px minimum by hand on top: 78 lines in 50 files, two thirds of them in `plugins/automations`, `plugins/memory`, `plugins/tasks` and `standalone-plugins/workspace-github`. The same 44 px is written six ways, and a third of the lines also grow on a narrow mouse window (`max-sm:`), which [Touch](../foundations/touch.md#rules) says not to do.

## Spot it

| Variant | What it looks like | Lines | Sites |
| --- | --- | --- | --- |
| A. Touch minimum on a control | `min-h-7 … pointer-coarse:min-h-11` | 37 | `apps/app/src/views/PluginPanelView.tsx:42`, `apps/app/src/components/git-diff/DiffReview.tsx` 69, 844, `NewTabContentSearch.tsx` 433, 469, `plugins/tasks/views/work/detail.tsx` (6), `plugins/workflows/src/worker-history.tsx:8` |
| B. The same on a narrow window | `max-sm:min-h-11`, almost always beside `pointer-coarse:min-h-11` | 26 | `apps/app/src/views/ToolsView.tsx:196`, `plugins/memory/bot-learning-history.tsx:40`, `standalone-plugins/workspace-github/components/private-checks.tsx:21`; alone on `plugins/automations/bot-chat.tsx:89` |
| C. A fixed 44 px height on touch or a narrow window | `h-9 … pointer-coarse:h-11`, `h-7 … max-sm:h-11` | 5 | `plugins/tasks/views/work/list.tsx:132`, `loading.tsx:17`, `standalone-plugins/tidy/ArchiveApproval.tsx:25`, `apps/app/src/components/promptbox/banner/ThreadGoalCard.tsx` 125, 212 |
| D. A 44 px class that repeats itself | `h-11 … pointer-coarse:h-11`, `size-11 … pointer-coarse:size-11` | 3 | `apps/app/src/components/sidebar/SidebarBottomBar.tsx` 50, 51, 62 |
| E. A container that sizes its descendants | `pointer-coarse:[&_button]:min-h-11`, `[&_input]:min-h-11 md:[&_input]:min-h-7` | 7 | `plugins/automations/bot-editor.tsx:57`, `src/bot-schedule-panel.tsx:334`, `src/profile-intake.tsx:564`, `src/recipe-chooser.tsx:1073`, `plugins/tasks/views/work/publication.tsx` 538, 1007, `plugins/team-chat/app/BotPanel.tsx:34` |
| F. Plugin CSS | `min-height: 44px` inside `@media (pointer: coarse)` or `(max-width: 767px)` | 3 rules | `standalone-plugins/chat-topics/task-manager.css:274`, `standalone-plugins/skill-discovery/app.css:1302`, `standalone-plugins/state-machines/src/styles/attention.css:381` |

Variant A, `apps/app/src/views/PluginPanelView.tsx:42`:

```tsx
<Button
  className="min-h-7 whitespace-normal pointer-coarse:min-h-11"
  variant="link"
```

Variant B, `standalone-plugins/workspace-github/components/private-checks.tsx:20`:

```ts
const control =
  "min-h-7 max-sm:min-h-11 pointer-coarse:min-h-11 h-auto max-w-full whitespace-normal text-xs";
```

Variant C, `plugins/tasks/views/work/list.tsx:132`:

```ts
"relative flex h-9 min-w-0 cursor-default select-none items-center gap-2 rounded-md px-2 pointer-coarse:h-11",
```

Variant E, `plugins/automations/src/bot-schedule-panel.tsx:334` (mobile first: 44 px below 768 px, 28 px above, with a mouse too):

```ts
"… [&_input]:min-h-11 md:[&_input]:min-h-7 [&_summary]:min-h-11 md:[&_summary]:min-h-7 [&_button]:min-h-11 md:[&_button]:min-h-7 …"
```

Variant F, `standalone-plugins/state-machines/src/styles/attention.css:379`:

```css
@media (max-width: 767px) {
  .stm-decision-actions .stm-button {
    min-height: 44px;
  }
}
```

### Where this family stops

The more specific family owns a site. Where it does, the rule skips the line.

| Site | Owner |
| --- | --- |
| A raw `input`, `select` or `textarea` with a local field string (`rounded-md border … bg-background`): `DiffReview.tsx:66`, `bot-editor.tsx:60`, `recipe-chooser.tsx:110`, `investigation-entry.tsx:24`, `publication.tsx:44`, `discovery/review.tsx:453`, `private-checks.tsx:362`, `bot-upkeep-view.tsx:30` | [text-fields](text-fields.md), [selects](selects.md), [textareas](textareas.md). The shared field grows on touch by itself, so the height goes. `bot-upkeep-view.tsx`'s `control` also styles three Buttons; they drop it too (a default `Button` is 36 px on touch). Skipped by `unless`. |
| `plugins/automations/bots-sidebar.tsx` 195, 215, 226, 244 | [list-rows](list-rows.md) (`ListRow`). Excluded. |
| `plugins/tasks/views/list/status-group.tsx:41` | [section-headers](section-headers.md) (`CollapsibleSectionHeader`). Excluded. |
| `ThreadTimelineRows.tsx:1687` ("Show N quick steps") | [link-buttons](link-buttons.md) (`size="inline"` with its hit area). Excluded. |
| `NewTabContentSearch.tsx:153` (File names / Contents) | [segmented-controls](segmented-controls.md). Counted on both pages; that page drops the class. |
| Work rows `plugins/tasks/views/work/list.tsx:132`, `slip.tsx:424` and their skeleton `loading.tsx:17` | Here. [list-rows](list-rows.md) leaves these rows alone. |
| Checkbox label rows (`DiffReview.tsx:844`, `NewTabContentSearch.tsx:433`) | Here. [checkboxes](checkboxes.md) swaps the box and keeps the row. |
| Variant E containers | Here for the 44 px. [checkboxes](checkboxes.md) and [selects](selects.md) narrow the `[&_button]` selector so it skips `role=checkbox` and `role=combobox`. |
| A 44 px icon button (`size-11` on `<Button size="icon">`, the image lightbox, `plugins/account-pool/app.tsx:1096`) | [icon-buttons](icon-buttons.md). The rule skips a JSX `className=` line that sets `size-N`. |
| Touch heights from 28 to 40 px written by hand | [control-heights](control-heights.md) |
| `min-h-11` with no variant (78 lines: 44 px at every size) | Not counted. Keep where 44 px is the design with a mouse too; the resized `Input`s in `plugins/automations` are [control-heights](control-heights.md). |
| Hit areas drawn with `after:absolute after:-inset-…` | Not counted: that is the pattern ([Touch](../foundations/touch.md#touch-targets)). |
| The other plugin `@media (max-width: 767px)` blocks: `canvas/project.css:1387`, State Machines `chrome.css:1096`, `forms.css:482`, `inspector.css:1370`, `workdesk/app.css:833` | Layout, not touch targets. A touch size written under a width query moves to `(pointer: coarse)`, as [Touch](../foundations/touch.md#rules) says for `max-sm:`; variant F does that for the one 44 px rule. The canvas block's 48 px `.cnv-project-chat-field` goes with its chat line, which follows the [Chat toolbar](../patterns/chat-toolbar.md) pattern. |

Lines this page shares with other families, each fixing a different class: [focus-rings](focus-rings.md) (`DiffReview.tsx:69`, `ThreadGoalCard.tsx:125`, `TimelineSelectionMenu.tsx:22`, 5 in Automations and Tasks), [radii](radii.md) and [text-sizes](text-sizes.md) (`SidebarBottomBar.tsx` 50, 51, 62).

## Recipe

Add the class in [Build first](#build-first), then:

| Variant | Before | After | Change on screen |
| --- | --- | --- | --- |
| A | `min-h-7 … pointer-coarse:min-h-11` | `min-h-7 … ${COARSE_POINTER_TOUCH_TARGET_CLASS}` | none |
| B | `max-sm:min-h-11 pointer-coarse:min-h-11` | `${COARSE_POINTER_TOUCH_TARGET_CLASS}` | A narrow window with a mouse keeps the fine size |
| B | `<Button variant="outline" className="max-sm:min-h-11">` (`plugins/automations/bot-chat.tsx:89`) | `<Button variant="outline" className={COARSE_POINTER_TOUCH_TARGET_CLASS}>` | Narrow mouse window 44 → 28 px; tablet 36 → 44 px |
| C | `h-9 … pointer-coarse:h-11` on a work row (`list.tsx:132`, `loading.tsx:17`) | `h-9 … ${COARSE_POINTER_TOUCH_TARGET_CLASS}` | none (`min-height` beats `height`) |
| C | `ACTION_CLASS = "w-full @min-[24rem]:w-auto pointer-coarse:h-11"` (`ArchiveApproval.tsx:25`) | `` `w-full @min-[24rem]:w-auto ${COARSE_POINTER_TOUCH_TARGET_CLASS}` `` | A long label can wrap instead of clipping |
| C | `<Button variant="outline" size="sm" className="h-7 px-2.5 max-sm:h-11">` (`ThreadGoalCard.tsx:212`) | `<Button variant="outline" className={COARSE_POINTER_TOUCH_TARGET_CLASS}>` (`default` is the `h-7` the class asked for) | Padding 10 → 12 px; narrow mouse window 44 → 28 px; tablet 28 → 44 px |
| C | `h-7 … max-sm:h-11 max-sm:px-3` on the goal pill (`ThreadGoalCard.tsx:125`) | `h-7 … pointer-coarse:px-3 ${COARSE_POINTER_TOUCH_TARGET_CLASS}` | Same as above |
| D | `h-11 … pointer-coarse:h-11`, `size-11 … pointer-coarse:size-11` | `h-11`, `size-11` | none: the variant repeats the base, and 44 px is already the largest touch size [Touch](../foundations/touch.md#touch-targets) names |
| E | `[&_button]:min-h-7 pointer-coarse:[&_button]:min-h-11 [&_button]:max-sm:min-h-11 …` | `[&_button]:min-h-7 ${COARSE_POINTER_TOUCH_TARGET_DESCENDANTS_CLASS}` | A narrow window with a mouse keeps the fine size; checkboxes and select triggers inside stop stretching |
| E | `[&_input]:min-h-11 md:[&_input]:min-h-7 …` (`bot-schedule-panel.tsx:334`) | `[&_button]:min-h-7 [&_summary]:min-h-7 ${COARSE_POINTER_TOUCH_TARGET_DESCENDANTS_CLASS}`; drop the `[&_input]` and `[&_select]` parts when those fields move to `Input` and `Select` | Same |
| F | `min-height: 44px` in `@media (pointer: coarse)` | `min-height: var(--touch-target-min)` | none |
| F | `min-height: 44px` in `@media (max-width: 767px)` | The same inside `@media (pointer: coarse)` | A narrow window with a mouse keeps the fine size |

```ts
// before (standalone-plugins/workspace-github/components/private-checks.tsx:20)
const control =
  "min-h-7 max-sm:min-h-11 pointer-coarse:min-h-11 h-auto max-w-full whitespace-normal text-xs";
// after (a standalone plugin in this repository imports from @omnyo/shared-ui)
import { COARSE_POINTER_TOUCH_TARGET_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
const control = `min-h-7 ${COARSE_POINTER_TOUCH_TARGET_CLASS} h-auto max-w-full whitespace-normal text-xs`;
```

```css
/* before (standalone-plugins/state-machines/src/styles/attention.css:379) */
@media (max-width: 767px) {
  .stm-decision-actions .stm-button {
    min-height: 44px;
  }
}
/* after: the target grows for a finger, not for a narrow window */
@media (pointer: coarse) {
  .stm-decision-actions .stm-button {
    min-height: var(--touch-target-min);
  }
}
```

`chat-topics/task-manager.css:274` and `skill-discovery/app.css:1302` already sit in `@media (pointer: coarse)`.

The class sets a minimum, so a fixed fine height (`h-7`, `h-9`) can stay beside it and the touch height still wins. A default `Button` is already 36 px on touch; the class lifts it to 44 px, which every site on this page asked for. [Touch](../foundations/touch.md#rules) sets 36 px as the floor and 44 px for rows, sheet menu items and small controls, so this page keeps the 44 px a site asked for and adds it nowhere new. It drops `max-sm:` and `max-md:` alone (variant B and the `md:` steps in variant E) for the same rules: a narrow desktop window has a mouse. Before you add it to a new place, check [Touch](../foundations/touch.md#rules): rows go to `ListRow`, sheet menu items to `MENU_COMPACT_ITEM_BASE_CLASS`.

### Imports

| Where | Import |
| --- | --- |
| App | `import { COARSE_POINTER_TOUCH_TARGET_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";` |
| Bundled plugin (`plugins/*`) | `@/components/ui/coarse-pointer-sizing` |
| Standalone plugin in this repo (`standalone-plugins/*`) | `@omnyo/shared-ui/coarse-pointer-sizing` |
| Plugin built outside the repo | `npx shadcn add ./vendor/omnyo-ui/coarse-pointer-sizing.json` |
| Plain CSS | `var(--touch-target-min)`; no import |

## Leave alone

| Site | Why |
| --- | --- |
| `min-h-11` without a variant (`HomeOrientation.tsx:356`, `DecisionView.tsx:936`, `plugins/inline-vis/app.tsx:298`) | 44 px at every size is the design there. Not matched. |
| `standalone-plugins/canvas/app.css:180`, `standalone-plugins/state-machines/src/styles/chrome.css` 483, 774 (`min-height: 44px`) | Toolbar and row heights at every size, not touch targets. Not matched. |
| `apps/app/src/app.css:715` (`[data-new-thread-footer] button { min-block-size: 2.75rem }` in `(width < 48rem) and (pointer: coarse)`) | App-owned phone rule with the right condition. Use `var(--touch-target-min)` when you touch it. |
| `after:-inset-…` hit areas in `Checkbox`, `RadioGroupItem`, `Switch`, `Slider` | The pattern for a small control with a large target. |
| `apps/app/src/components/sidebar/SidebarListHeader.tsx:240` (`h-9 pr-2.5 pb-0.5 pl-2.5 pointer-coarse:h-11`) | The bar that holds the sidebar header buttons, not a target. A fixed bar height is right. Skipped by `unless`. |

## Check your work

```sh
node scripts/build-queue.mjs --label touch-targets -- pnpm --filter @omnyo/app test src/components/ui/menu-metrics.test.ts
node scripts/build-queue.mjs --label touch-targets -- pnpm --filter omnyo-plugin-automations test
node scripts/build-queue.mjs --label touch-targets -- pnpm --filter omnyo-plugin-memory test
node scripts/build-queue.mjs --label touch-targets -- pnpm --filter omnyo-plugin-tasks test
node scripts/build-queue.mjs --label touch-targets -- pnpm --filter omnyo-plugin-workspace-github test
```

Catalog: Foundations → Size and shape (`foundations--size-and-shape`), "Hit areas", with the device switcher on Touch and Phone.

Then look at each changed screen:

- **Touch** (a tablet, or DevTools with `pointer: coarse`): every changed target is at least 44 px tall.
- **Phone** (touch and under 768 px): the same.
- **A narrow mouse window** (under 640 px, fine pointer): `max-sm:` sites no longer grow; rows and links keep their fine size.
- **Light, dark and forced colours**: no change from this family.

## Build first

There is no touch-target token. Add one, derived from the 78 lines above (all 44 px, nearly all a minimum height, on `Button`s, links, labels, summaries and rows).

In [`coarse-pointer-sizing.ts`](../../../packages/shared-ui/src/components/ui/coarse-pointer-sizing.ts):

| Export | Value | Use for |
| --- | --- | --- |
| `COARSE_POINTER_TOUCH_TARGET_CLASS` | `"pointer-coarse:min-h-11"` | A control, link, label or summary that must be 44 px tall on any touch screen |
| `COARSE_POINTER_TOUCH_TARGET_DESCENDANTS_CLASS` | `"pointer-coarse:[&_button:not([role=checkbox]):not([role=combobox])]:min-h-11 pointer-coarse:[&_summary]:min-h-11 pointer-coarse:[&_label]:min-h-11"` | A form container whose buttons, summaries and labels all need 44 px (variant E). Skips `Checkbox` and `SelectTrigger`, which render a `button` and size themselves ([checkboxes](checkboxes.md), [selects](selects.md)). |

In [`theme.css`](../../../apps/app/src/components/ui/theme.css), unlayered `:root` (beside the motion tokens): `--touch-target-min: 2.75rem;` (44 px; the root font size is fixed). Same value in light, dark, every palette and forced colours.

- Shared-ui types: `string` constants, exported from the module and from `packages/plugin-registry/r/coarse-pointer-sizing.json` (regenerate it).
- Guard: extend `menu-metrics.test.ts`, which already pins `COARSE_POINTER_INPUT_HEIGHT_CLASS`, to pin both strings; and assert `--touch-target-min` is `2.75rem` in `theme.test.ts`.
- Catalog: add a "Touch target" specimen to "Hit areas" in `theme.stories.tsx` (Foundations → Size and shape): a link and a label at 28 px with a mouse and 44 px on Touch.
- Accessibility: WCAG 2.5.5 (target size, enhanced) asks for 44 × 44 CSS px; WCAG 2.5.8 (minimum) for 24. The class sets the height; width comes from the content or `w-full`. A target narrower than 44 px needs an `after:` hit area instead.
- Update [Touch](../foundations/touch.md#touch-targets): "There is no touch-target token" becomes the class and the variable.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "touch-target-44",
      "pattern": "(?<![\\w-])(?:\\[&[^\\]\\s]*\\]:)?(?:(?:max-md|max-sm|md|sm):)?(?:pointer-coarse|max-sm|max-md):(?:(?:max-md|max-sm):)?(?:min-h|h|size|min-w)-11(?![\\w.-])|(?<![\\w-])\\[&_?[a-z>]*\\]:(?:pointer-coarse:)?min-h-11(?![\\w.-])",
      "unless": "^\\s*className=\\{?(?:cn\\()?[\"'`](?:[^\"'`]*\\s)?size-(?:[\\d.]+|\\[\\d+px\\])(?![\\w.-])|rounded-md border[^\"'`]*(?<![\\w-])bg-(?:background|surface-raised)(?![\\w/-])|h-9 pr-2\\.5 pb-0\\.5 pl-2\\.5 pointer-coarse:h-11",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/automations/bots-sidebar.tsx",
        "plugins/tasks/views/list/status-group.tsx",
        "apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx"
      ],
      "note": "A 44 px height or size added for touch or for a narrow window, on a control or on a container's descendants. Variants A to E. Skips resized icon Buttons (icon-buttons), field strings (text-fields, selects, textareas) and the sidebar header bar."
    }
  ],
  "sites": [
    { "file": "standalone-plugins/chat-topics/task-manager.css", "symbol": ".ct-task-chat-title, .ct-task-preference (274)", "note": "`min-height: 44px` in `(pointer: coarse)`. `var(--touch-target-min)`." },
    { "file": "standalone-plugins/skill-discovery/app.css", "symbol": ".sd-curated-primary, .sd-curated-install, .sd-curated-search (1302)", "note": "Same." },
    { "file": "standalone-plugins/state-machines/src/styles/attention.css", "symbol": ".stm-decision-actions .stm-button (381)", "note": "`min-height: 44px` in `(max-width: 767px)`. Move to `(pointer: coarse)` and `var(--touch-target-min)`." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**81 matching lines in 52 files** (app 16 · plugins 56 · standalone plugins 9), plus 3 listed by hand.

### `touch-target-44` — 81 lines in 52 files

A 44 px height or size added for touch or for a narrow window, on a control or on a container's descendants. Variants A to E. Skips resized icon Buttons (icon-buttons), field strings (text-fields, selects, textareas) and the sidebar header bar.

| File | Lines |
| --- | --- |
| [apps/app/src/components/git-diff/DiffReview.tsx](../../../apps/app/src/components/git-diff/DiffReview.tsx) | 69, 844 |
| [apps/app/src/components/promptbox/banner/MobileArchiveReadinessRow.tsx](../../../apps/app/src/components/promptbox/banner/MobileArchiveReadinessRow.tsx) | 164, 175 |
| [apps/app/src/components/promptbox/banner/ThreadGoalCard.tsx](../../../apps/app/src/components/promptbox/banner/ThreadGoalCard.tsx) | 221, 267 |
| [apps/app/src/components/promptbox/PromptBoxInternal.tsx](../../../apps/app/src/components/promptbox/PromptBoxInternal.tsx) | 4798 |
| [apps/app/src/components/secondary-panel/NewTabContentSearch.tsx](../../../apps/app/src/components/secondary-panel/NewTabContentSearch.tsx) | 153, 433, 469 |
| [apps/app/src/components/sidebar/SidebarBottomBar.tsx](../../../apps/app/src/components/sidebar/SidebarBottomBar.tsx) | 50, 51, 62 |
| [apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx](../../../apps/app/src/components/thread/timeline/TimelineSelectionMenu.tsx) | 25 |
| [apps/app/src/views/PluginDetailPaneView.tsx](../../../apps/app/src/views/PluginDetailPaneView.tsx) | 136 |
| [apps/app/src/views/PluginPanelView.tsx](../../../apps/app/src/views/PluginPanelView.tsx) | 42 |
| [plugins/automations/bot-chat.tsx](../../../plugins/automations/bot-chat.tsx) | 94 |
| [plugins/automations/bot-editor.tsx](../../../plugins/automations/bot-editor.tsx) | 57, 682 |
| [plugins/automations/bot-home.tsx](../../../plugins/automations/bot-home.tsx) | 21 |
| [plugins/automations/src/bot-access-review.tsx](../../../plugins/automations/src/bot-access-review.tsx) | 85 |
| [plugins/automations/src/bot-connector-reply.tsx](../../../plugins/automations/src/bot-connector-reply.tsx) | 22, 809, 816 |
| [plugins/automations/src/bot-event-rule.tsx](../../../plugins/automations/src/bot-event-rule.tsx) | 60 |
| [plugins/automations/src/bot-handoff-panel.tsx](../../../plugins/automations/src/bot-handoff-panel.tsx) | 86 |
| [plugins/automations/src/bot-knowledge-link.tsx](../../../plugins/automations/src/bot-knowledge-link.tsx) | 100 |
| [plugins/automations/src/bot-maintenance-view.tsx](../../../plugins/automations/src/bot-maintenance-view.tsx) | 6 |
| [plugins/automations/src/bot-schedule-panel.tsx](../../../plugins/automations/src/bot-schedule-panel.tsx) | 334 |
| [plugins/automations/src/bot-suggestion-review.tsx](../../../plugins/automations/src/bot-suggestion-review.tsx) | 11 |
| [plugins/automations/src/bot-upkeep-view.tsx](../../../plugins/automations/src/bot-upkeep-view.tsx) | 233 |
| [plugins/automations/src/bot-usage.tsx](../../../plugins/automations/src/bot-usage.tsx) | 112, 124 |
| [plugins/automations/src/bot-webhook-panel.tsx](../../../plugins/automations/src/bot-webhook-panel.tsx) | 16 |
| [plugins/automations/src/connector-panel.tsx](../../../plugins/automations/src/connector-panel.tsx) | 195 |
| [plugins/automations/src/discovery/panel.tsx](../../../plugins/automations/src/discovery/panel.tsx) | 64, 149 |
| [plugins/automations/src/discovery/review.tsx](../../../plugins/automations/src/discovery/review.tsx) | 50, 403 |
| [plugins/automations/src/luna-brief.tsx](../../../plugins/automations/src/luna-brief.tsx) | 41 |
| [plugins/automations/src/luna-routing-panel.tsx](../../../plugins/automations/src/luna-routing-panel.tsx) | 26 |
| [plugins/automations/src/private-selection.tsx](../../../plugins/automations/src/private-selection.tsx) | 78 |
| [plugins/automations/src/profile-intake.tsx](../../../plugins/automations/src/profile-intake.tsx) | 564, 868 |
| [plugins/automations/src/recipe-chooser.tsx](../../../plugins/automations/src/recipe-chooser.tsx) | 144, 1073 |
| [plugins/automations/src/slack-reply.tsx](../../../plugins/automations/src/slack-reply.tsx) | 76 |
| [plugins/memory/bot-knowledge-panel.tsx](../../../plugins/memory/bot-knowledge-panel.tsx) | 20 |
| [plugins/memory/bot-knowledge-workspace.tsx](../../../plugins/memory/bot-knowledge-workspace.tsx) | 162 |
| [plugins/memory/bot-learning-history.tsx](../../../plugins/memory/bot-learning-history.tsx) | 40 |
| [plugins/memory/bot-memory-receipt.tsx](../../../plugins/memory/bot-memory-receipt.tsx) | 34, 53 |
| [plugins/memory/bot-remember.tsx](../../../plugins/memory/bot-remember.tsx) | 27 |
| [plugins/tasks/views/work/detail.tsx](../../../plugins/tasks/views/work/detail.tsx) | 110, 130, 396, 432, 470, 487 |
| [plugins/tasks/views/work/linear-triage.tsx](../../../plugins/tasks/views/work/linear-triage.tsx) | 25, 349 |
| [plugins/tasks/views/work/list.tsx](../../../plugins/tasks/views/work/list.tsx) | 132 |
| [plugins/tasks/views/work/loading.tsx](../../../plugins/tasks/views/work/loading.tsx) | 17 |
| [plugins/tasks/views/work/publication.tsx](../../../plugins/tasks/views/work/publication.tsx) | 490, 538, 1003, 1007 |
| [plugins/tasks/views/work/slip.tsx](../../../plugins/tasks/views/work/slip.tsx) | 424 |
| [plugins/team-chat/app/BotPanel.tsx](../../../plugins/team-chat/app/BotPanel.tsx) | 34 |
| [plugins/team-chat/app/MessageComposer.tsx](../../../plugins/team-chat/app/MessageComposer.tsx) | 966, 1025 |
| [plugins/workflows/src/worker-history.tsx](../../../plugins/workflows/src/worker-history.tsx) | 8 |
| [standalone-plugins/tidy/ArchiveApproval.tsx](../../../standalone-plugins/tidy/ArchiveApproval.tsx) | 25, 39 |
| [standalone-plugins/workspace-github/components/investigation-entry.tsx](../../../standalone-plugins/workspace-github/components/investigation-entry.tsx) | 21 |
| [standalone-plugins/workspace-github/components/investigation.tsx](../../../standalone-plugins/workspace-github/components/investigation.tsx) | 20, 134 |
| [standalone-plugins/workspace-github/components/launch-status.tsx](../../../standalone-plugins/workspace-github/components/launch-status.tsx) | 77 |
| [standalone-plugins/workspace-github/components/private-checks.tsx](../../../standalone-plugins/workspace-github/components/private-checks.tsx) | 21, 167 |
| [standalone-plugins/workspace-github/components/review-follow-up.tsx](../../../standalone-plugins/workspace-github/components/review-follow-up.tsx) | 7 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/chat-topics/task-manager.css](../../../standalone-plugins/chat-topics/task-manager.css) | `.ct-task-chat-title, .ct-task-preference (274)` | `min-height: 44px` in `(pointer: coarse)`. `var(--touch-target-min)`. |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | `.sd-curated-primary, .sd-curated-install, .sd-curated-search (1302)` | Same. |
| [standalone-plugins/state-machines/src/styles/attention.css](../../../standalone-plugins/state-machines/src/styles/attention.css) | `.stm-decision-actions .stm-button (381)` | `min-height: 44px` in `(max-width: 767px)`. Move to `(pointer: coarse)` and `var(--touch-target-min)`. |

<!-- inventory:end -->

## Open questions

- `ThreadGoalCard.tsx` 125 and 212 grow to 44 px under `max-sm:` only, so a tablet gets 28 px; they could take 44 px on any touch screen or the shared 36 px `Button` touch size. **Until decided:** give them `COARSE_POINTER_TOUCH_TARGET_CLASS`, as the recipe shows.
- Work rows (`plugins/tasks/views/work/list.tsx:132`, `slip.tsx:424`) are 44 px on any touch screen, while `ListRow` is 36 px on a tablet and 40 px on a phone; [List rows](list-rows.md) leaves them alone. **Until decided:** move them to `COARSE_POINTER_TOUCH_TARGET_CLASS` as variant C shows, so they stay 44 px.
