# Disabled opacity

Controls that fade to 35, 40, 45, 55, 60, 70 or 72% when disabled move to the one disabled look every shared control uses. Target: [`disabled:opacity-50`](../foundations/states.md#every-state-at-a-glance).

Every shared control (`Button`, `Input`, `Textarea`, `Select`, `Checkbox`, `RadioGroup`, `Switch`, `Slider`, `Toggle`, `SegmentedControl`, `ListRow`, menu items) fades to 50% when disabled ([States, Rules](../foundations/states.md#rules)). Hand-built controls pick their own value: 12 Tailwind lines in 8 files, one conditional class and 10 plugin CSS rules. Next to a shared control the difference shows: a 40% arrow next to a 50% button reads as a different state.

## Spot it

| Variant | What it looks like | Count | Sites |
| --- | --- | --- | --- |
| A. 60% | `disabled:cursor-default disabled:opacity-60` | 8 lines | `apps/app/src/components/promptbox/dock/NewChatDock.tsx` 107, 115, 133, 145, `apps/app/src/components/pickers/ModelPickerMatrix.tsx` 190, 984, `ModelFavoritesBar.tsx:96`, `plugins/storage-retention/app.tsx:1816` |
| B. 40% | `disabled:pointer-events-none disabled:opacity-40` | 3 lines | `apps/app/src/components/secondary-panel/BrowserFindBar.tsx:82`, `apps/app/src/components/thread/terminal/TerminalMobileControls.tsx:50`, `plugins/agent-annotations/app.tsx:707` |
| C. 70% | `cn(RAIL_CHIP_CLASS, "relative disabled:opacity-70")` | 1 line | `plugins/tasks/views/list/row.tsx:290` (sub-task toggle) |
| D. Conditional class on a shared control | `disabled && "opacity-60"` in `cn()` on a `Button` | 1 site, listed by hand | `apps/app/src/components/secondary-panel/GitDiffToolbar.tsx:84` |
| E. Plugin CSS | `button:disabled { opacity: 0.45; cursor: default; }` | 10 rules | `0.45`: `sentry/src/ui/style.css:105`, `storage-retention/src/worktrees/style.css:18`, `chat-topics/app.css:1103`, `canvas/project.css:186`; `0.55`: `skill-discovery/app.css:59`; `0.6`: `canvas/app.css:674`, `canvas/editor.css:435`, `chat-groups/app.css:312`, `inline-ui/records.css:192`; `0.72`: `state-machines/src/styles/overview.css:279` |

Variant A, `apps/app/src/components/promptbox/dock/NewChatDock.tsx:143`:

```ts
const MENU_ROW_CLASS_NAME = cn(
  "flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground outline-none",
  "hover:bg-state-hover focus-visible:bg-state-hover disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent",
);
```

Variant B, `apps/app/src/components/secondary-panel/BrowserFindBar.tsx:82`:

```ts
"flex shrink-0 items-center justify-center hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40",
```

Variant E, `standalone-plugins/sentry/src/ui/style.css:104`:

```css
:where(.sentry-panel) button:where(:not(.sentry-model *)):disabled {
  opacity: 0.45;
  cursor: default;
}
```

`standalone-plugins/canvas/project.css:186` never applies: `.cnv-project-crumb:disabled { opacity: 0.45 }` is followed at line 207 by `.cnv-project-crumb-separator, .cnv-project-crumb:disabled { opacity: 0.5 }`, which has the same specificity and wins.

### Where this family stops

The family that owns a whole control owns its disabled look; moving the control to the shared one fixes it. The rule skips those lines.

| Site | Owner |
| --- | --- |
| Raw square icon buttons with `disabled:opacity-35`/`-40`: `DecisionView.tsx` 378, 393, `plugins/docs/app.tsx:1045`, `plugins/plugin-api-docs/src/product-map.tsx:746`, `surface-card.tsx:184`, `used-by.tsx` 174, 191 | [icon-buttons](icon-buttons.md) (`Button size="icon-*"`). Skipped by `unless` (the same test as its `raw-square` rule). |
| `plugin-api-docs/src/product-map.tsx:1265` (Preview layout) | [segmented-controls](segmented-controls.md). File excluded. |
| `plugin-api-docs/src/surface-card.tsx:291` ("Copy for agent", `disabled:cursor-wait disabled:opacity-60`) | [copy-buttons](copy-buttons.md). File excluded. |
| `apps/app/src/components/ui/tab-pill.tsx:23` (`disabled:opacity-30`) | [closeable-tabs](closeable-tabs.md). Excluded. |
| `.cg-view-button:disabled` (`chat-groups/app.css:28`), `.sd-dest-option:disabled` (`skill-discovery/app.css:881`) | [segmented-controls](segmented-controls.md), which deletes those rules. |
| `.ct-retry-button:disabled` (`chat-topics/app.css:1025`), `.stm-icon-button:disabled` (`state-machines/src/styles/forms.css:170`), and `.ct-tags-button` in the rule at `chat-topics/app.css:1103` | [icon-buttons](icon-buttons.md). This page counts line 1103 for `.ct-tags-add`, the text button that shares the rule. |
| Raw buttons that [buttons](buttons.md) moves whole: the attention Send in `ThreadInboxReason.tsx:571` (`disabled:opacity-60`), Glance `NotReadyButton` and `ArchiveButton` (`glance/components/card.tsx` 477, 557) | [buttons](buttons.md). `Button` brings 50%. Skipped by `unless`. |
| `PermissionLimitCards` in `MachineSettingsView.tsx:163` (`disabled && "opacity-70"` on a `role="radio"` button) | [option-cards](option-cards.md). Not matched. |
| `.stm-input:disabled` (`state-machines/src/styles/forms.css:91`), `.cnv-workbench :where(input, select, textarea):disabled` (`canvas/editor.css:133`), and the `select:disabled` half of `skill-discovery/app.css:59` | [text-fields](text-fields.md), [selects](selects.md), [textareas](textareas.md). |

Lines this page shares with other families, each fixing a different class: [focus-rings](focus-rings.md) (`ModelPickerMatrix.tsx:190`, `BrowserFindBar.tsx:82`, `agent-annotations/app.tsx:707`, `storage-retention/app.tsx:1816`), [cards](cards.md) (`storage-retention/app.tsx:1816`), [label-chips](label-chips.md) (`RAIL_CHIP_CLASS` in `plugins/tasks/views/list/row.tsx`), [control-heights](control-heights.md) (`GitDiffToolbar.tsx:82`, the line above the listed site).

## Recipe

| Before | After |
| --- | --- |
| `disabled:opacity-60`, `disabled:opacity-40`, `disabled:opacity-70` | `disabled:opacity-50` |
| `disabled:cursor-default`, `disabled:pointer-events-none`, `disabled:hover:bg-transparent` beside it | Keep. They stop the hover and the pointer; this family changes only the opacity. |
| `opacity: 0.45`, `0.55`, `0.6`, `0.72` in a `:disabled` rule | `opacity: 0.5` |
| `canvas/project.css:186` (overridden) | Delete the rule; line 207 already sets 0.5. |
| `disabled && "opacity-60"` on a `Button` (`GitDiffToolbar.tsx:84`) | Delete it. `Button` has `disabled:opacity-50`, whose `:disabled` selector outranks a plain `opacity-60`, so the class never shows while the button is disabled. |
| A disabled button that is busy (`cursor: wait` on `.cg-archive-suggestion`, `cursor: progress` on `.omnyo-inline-file__execute`) | `opacity: 0.5`, and show progress with a spinner and `aria-busy` ([spinners](spinners.md)). |

```ts
// before: apps/app/src/components/pickers/ModelFavoritesBar.tsx:96
"aria-pressed:text-foreground disabled:cursor-default disabled:opacity-60",
// after
"aria-pressed:text-foreground disabled:cursor-default disabled:opacity-50",
```

```css
/* before: plugins/storage-retention/src/worktrees/style.css:17 */
.wt-app button:disabled {
  opacity: 0.45;
  cursor: default;
}
/* after */
.wt-app button:disabled {
  opacity: 0.5;
  cursor: default;
}
```

There is no class or token to import: `disabled:opacity-50` is a Tailwind utility, and plain CSS writes `opacity: 0.5`. When a hand-built control moves to its shared component, drop the class; the component brings it.

| Where | How |
| --- | --- |
| App, bundled plugin, standalone plugin in this repo | `disabled:opacity-50` |
| Plugin built outside the repo | The same utility; the shared controls from `npx shadcn add ./vendor/omnyo-ui/<module>.json` already carry it |
| Plain CSS | `:disabled { opacity: 0.5; }` |

## Leave alone

| Site | Why |
| --- | --- |
| `disabled:opacity-100` (13 lines): the 8 pickers (`disabled && "cursor-default disabled:opacity-100"` in `EnvironmentPicker.tsx:368`, `MachinePicker.tsx:139`, `OptionPicker.tsx:117` and others), the composer send and tool buttons (`PromptBoxInternal.tsx:354`, `composer-tool-button.ts:5`, `ComposerSuggestionCard.tsx:301`), the queue drag handle (`QueuedMessagesList.tsx:1020`), `plugins/theme-preview/theme-picker.tsx:240` | The disabled look is drawn another way (`disabled:bg-surface-recessed disabled:text-subtle-foreground`), or a picker with one choice shows its value as plain text ([States](../foundations/states.md#disabled)). |
| `packages/shared-ui/src/components/ui/sidebar-row-classes.ts:98` (`PROJECT_LIST_ACTION_BUTTON_CLASS`, `disabled:opacity-70`), `label.tsx:13` (`peer-disabled:opacity-70`) | Shared-ui owns them. See [Open questions](#open-questions). |
| `standalone-plugins/canvas/lib/frame-styles.ts:57` (`:where(button:disabled, input:disabled, select:disabled) { opacity: 0.6 }`) | Default styles for HTML a user writes inside a canvas frame, not Omnyo controls. Other families exclude these frame files too. |
| `opacity-50` on a busy row or a dragged item without `disabled:` | Not a disabled state. |
| `plugins/account-pool/AccountListRow.tsx:168` (`disabled && "opacity-55"`) | `disabled` there means the account is turned off in the pool (`!account.enabled`), a status of the row, not a disabled control. |
| `plugins/agent-annotations/page-script.ts:125` (`.save:disabled { opacity: 0.45 }`) | Injected into a third-party page, which has no host tokens or shared controls. |
| `standalone-plugins/stats/app.css:541` (`.stats-facet-node:disabled { opacity: 1 }`) | A chart cell that cannot filter (the "Other" group, or no `onSelect`). It keeps its numbers readable. |

## Check your work

```sh
node scripts/build-queue.mjs --label disabled-opacity -- pnpm --filter @omnyo/app test src/components/pickers/ModelFavoritesBar.test.tsx src/components/promptbox/dock/NewChatDock.test.tsx src/components/secondary-panel/GitDiffToolbar.test.tsx
node scripts/build-queue.mjs --label disabled-opacity -- pnpm --filter omnyo-plugin-tasks test
node scripts/build-queue.mjs --label disabled-opacity -- pnpm --filter omnyo-plugin-sentry test:ui
```

No test asserts the old values.

Catalog: Foundations → States (`foundations--states`), "Disabled", shows a disabled `Button`, `Input`, `Checkbox` and `Switch` at 50%. Compare each changed control with them.

- **Light and dark**: the disabled control reads at the same strength as a disabled `Button` beside it.
- **Coarse pointer**: no change; opacity is the same on touch.
- **Forced colours**: opacity still applies, but the system colours ignore the fade on text. Native `button:disabled` switches to `GrayText`; a `div` with `aria-disabled` does not, so check it keeps a visible cue.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "tw-disabled-opacity",
      "pattern": "(?<![\\w-])(?:[\\w\\[\\]/=-]+:)*(?:disabled|aria-disabled|data-\\[disabled\\]|data-disabled|group-disabled(?:/[\\w-]+)?|peer-disabled|has-disabled|group-data-\\[disabled\\]|group-aria-disabled)(?::[\\w\\[\\]-]+)*:opacity-(?!50(?![\\w.-])|100(?![\\w.-]))[\\d\\[]",
      "unless": "[\"'`](?=[^\"'`]*\\b(?:size-(?:3\\.5|4|5|6|6\\.5|7|8|9|10|11)|h-[4-9] w-[4-9]|size-\\[\\d+px\\])(?![\\w-]))(?=[^\"'`]*\\b(?:items-center justify-center|justify-center items-center|place-items-center|place-content-center)\\b)(?=[^\"'`]*\\bhover:(?:bg|text)-)|rounded-md bg-attention px-1\\.5|shrink-0 cursor-pointer items-center (?:gap-1\\.5 )?rounded-md border border-border px-2\\.5 text-xs",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/ui/tab-pill.tsx",
        "plugins/plugin-api-docs/src/product-map.tsx",
        "plugins/plugin-api-docs/src/surface-card.tsx"
      ],
      "note": "A disabled opacity other than 50 (or 100). Variants A to C. Skips raw square icon buttons (icon-buttons) and the raw buttons that buttons moves whole (ThreadInboxReason Send, Glance NotReadyButton and ArchiveButton)."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/secondary-panel/GitDiffToolbar.tsx", "symbol": "disabled && \"opacity-60\" on the Button (84)", "note": "Dead under `disabled:opacity-50`. Delete. Variant D." },
    { "file": "standalone-plugins/sentry/src/ui/style.css", "symbol": ":where(.sentry-panel) button:disabled (105)", "note": "0.45 → 0.5" },
    { "file": "plugins/storage-retention/src/worktrees/style.css", "symbol": ".wt-app button:disabled (18)", "note": "0.45 → 0.5" },
    { "file": "standalone-plugins/chat-topics/app.css", "symbol": ".ct-tags-add:disabled (1103)", "note": "0.45 → 0.5; `.ct-tags-button` in the same rule is icon-buttons" },
    { "file": "standalone-plugins/canvas/project.css", "symbol": ".cnv-project-crumb:disabled (186)", "note": "0.45, overridden by line 207. Delete." },
    { "file": "standalone-plugins/skill-discovery/app.css", "symbol": ":where(.sd-page, .sd-modal-backdrop) button:disabled (59)", "note": "0.55 → 0.5" },
    { "file": "standalone-plugins/canvas/app.css", "symbol": ".cnv-option:disabled (674)", "note": "0.6 → 0.5" },
    { "file": "standalone-plugins/canvas/editor.css", "symbol": ".cnv-sources :where(button):disabled (435)", "note": "0.6 → 0.5" },
    { "file": "standalone-plugins/chat-groups/app.css", "symbol": ".cg-archive-suggestion:disabled (312)", "note": "0.6 → 0.5; busy, `cursor: wait`" },
    { "file": "standalone-plugins/inline-ui/records.css", "symbol": ".omnyo-inline-file__execute:disabled (192)", "note": "0.6 → 0.5; busy, `cursor: progress`" },
    { "file": "standalone-plugins/state-machines/src/styles/overview.css", "symbol": ".stm-brief-step:disabled (279)", "note": "0.72; see Open questions" }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**14 matching lines in 10 files** (app 8 · plugins 6), plus 11 listed by hand.

### `tw-disabled-opacity` — 14 lines in 10 files

A disabled opacity other than 50 (or 100). Variants A to C. Skips raw square icon buttons (icon-buttons) and the raw buttons that buttons moves whole (ThreadInboxReason Send, Glance NotReadyButton and ArchiveButton).

| File | Lines |
| --- | --- |
| [apps/app/src/components/pickers/ModelFavoritesBar.tsx](../../../apps/app/src/components/pickers/ModelFavoritesBar.tsx) | 104 |
| [apps/app/src/components/pickers/ModelPickerMatrix.tsx](../../../apps/app/src/components/pickers/ModelPickerMatrix.tsx) | 200, 1028 |
| [apps/app/src/components/promptbox/dock/NewChatDock.tsx](../../../apps/app/src/components/promptbox/dock/NewChatDock.tsx) | 101, 114, 120 |
| [apps/app/src/components/secondary-panel/BrowserFindBar.tsx](../../../apps/app/src/components/secondary-panel/BrowserFindBar.tsx) | 82 |
| [apps/app/src/components/thread/terminal/TerminalMobileControls.tsx](../../../apps/app/src/components/thread/terminal/TerminalMobileControls.tsx) | 50 |
| [plugins/agent-annotations/app.tsx](../../../plugins/agent-annotations/app.tsx) | 707 |
| [plugins/composer-predictions/app.tsx](../../../plugins/composer-predictions/app.tsx) | 743, 770 |
| [plugins/inline-vis/interactive-reply.tsx](../../../plugins/inline-vis/interactive-reply.tsx) | 221 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 1817 |
| [plugins/tasks/views/list/row.tsx](../../../plugins/tasks/views/list/row.tsx) | 290 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/secondary-panel/GitDiffToolbar.tsx](../../../apps/app/src/components/secondary-panel/GitDiffToolbar.tsx) | `disabled && "opacity-60" on the Button (84)` | Dead under `disabled:opacity-50`. Delete. Variant D. |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | `:where(.sentry-panel) button:disabled (105)` | 0.45 → 0.5 |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | `.wt-app button:disabled (18)` | 0.45 → 0.5 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | `.ct-tags-add:disabled (1103)` | 0.45 → 0.5; `.ct-tags-button` in the same rule is icon-buttons |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | `.cnv-project-crumb:disabled (186)` | 0.45, overridden by line 207. Delete. |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | `:where(.sd-page, .sd-modal-backdrop) button:disabled (59)` | 0.55 → 0.5 |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | `.cnv-option:disabled (674)` | 0.6 → 0.5 |
| [standalone-plugins/canvas/editor.css](../../../standalone-plugins/canvas/editor.css) | `.cnv-sources :where(button):disabled (435)` | 0.6 → 0.5 |
| [standalone-plugins/chat-groups/app.css](../../../standalone-plugins/chat-groups/app.css) | `.cg-archive-suggestion:disabled (312)` | 0.6 → 0.5; busy, `cursor: wait` |
| [standalone-plugins/inline-ui/records.css](../../../standalone-plugins/inline-ui/records.css) | `.omnyo-inline-file__execute:disabled (192)` | 0.6 → 0.5; busy, `cursor: progress` |
| [standalone-plugins/state-machines/src/styles/overview.css](../../../standalone-plugins/state-machines/src/styles/overview.css) | `.stm-brief-step:disabled (279)` | 0.72; see Open questions |

<!-- inventory:end -->

## Open questions

- `PROJECT_LIST_ACTION_BUTTON_CLASS` (`packages/shared-ui/src/components/ui/sidebar-row-classes.ts:98`) fades to `disabled:opacity-70` and `Label` to `peer-disabled:opacity-70` (`label.tsx:13`), while every other shared control uses 50%. [States](../foundations/states.md#open-questions) notes the same. **Until decided:** leave both as they are, and don't override either opacity with `className`.
- **Owner:** `.stm-brief-step:disabled` (`standalone-plugins/state-machines/src/styles/overview.css:279`) fades a run-overview step row to 72%. The row shows run data (state name, attempt) and is disabled only when the step cannot be opened. 50% like a control, or full-strength text without the button look, as "Read-only is not disabled" in [States, Rules](../foundations/states.md#rules) suggests? **Until decided:** leave it at 0.72.
