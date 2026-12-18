# Spacing literals

Padding, margin, gap and offset classes written as bracketed pixels or rems (`py-[0.3125rem]`, `pr-[13px]`, `top-[3px]`) move onto quarter steps of the spacing scale. Target: [Spacing scale](../foundations/size-and-shape.md#spacing).

`--spacing` is 4 px, and Tailwind 4.3 accepts any multiple of 0.25 as a step, so every whole-pixel length has a class: N px is step N / 4 (`py-1.25` is 5 px, `pr-3.25` is 13 px, `ml-14.25` is 57 px). The [rule](../foundations/size-and-shape.md#rules) is to write the quarter step, not `[Npx]`. The change is mechanical: the pixels stay the same. 51 lines (36 app, 15 plugins) still use the bracket form.

## Spot it

| Variant | Bracket form | Step | Lines | Sites |
| --- | --- | --- | --- | --- |
| A. Picker rows at 5 px | `py-[0.3125rem]` | `py-1.25` | 9 | `apps/app/src/components/pickers/EnvironmentPicker.tsx` 936, 1129, `MachinePicker.tsx:216`, `ModelReasoningMenu.tsx` 23, 64, 164, `PickerLoadingRows.tsx:40`, `ProjectSelector.tsx:43`, `apps/app/src/components/settings/FilesSettingsPage.tsx:148` |
| B. The 13 px prompt and bubble inset | `pr-[13px] pointer-coarse:pr-[11px]`, `right-[13px]`, `mr-[13px]` | `pr-3.25`, `pointer-coarse:pr-2.75`, `right-3.25`, `mr-3.25` | 8 | `MessageActionBar.tsx` 142, 144, `CompactionQueuedMessages.tsx:80`, `PromptBoxInternal.tsx` 4551, 4683, `LazyQueuedMessagesList.tsx:80`, `QueuedMessagesList.tsx:2151`, `PluginSettings.tsx:917` |
| C. Small paddings, gaps and offsets (2 to 11 px) | `mt-[3px]`, `top-[5px]`, `-top-[3px]`, `inset-y-[3px]`, `gap-[2px]`, `px-[7px]`, `pt-[9px]`, `mt-[11px]` | `mt-0.75`, `top-1.25`, `-top-0.75`, `inset-y-0.75`, `gap-0.5`, `px-1.75`, `pt-2.25`, `mt-2.75` | 29 | `AccountAvatar.tsx:59`, `NativeShellPage.tsx` 135, 144, 149, `PaneMaximizeButton.tsx` 54–57, 206, `timeline-step-rail.ts` 126, 158, `plugins/tasks/views/work/slip.tsx` 426, 470, `board.tsx:615`, `plugins/account-usage/components/usage-footer.tsx` 860, 964, `standalone-plugins/chat-groups/app.tsx:249`, `standalone-plugins/stats/components/stats-fabric.tsx` 65, 76 |
| D. Larger one-off insets | `ml-[57px]`, `pl-[3.25rem]`, `pr-[4.75rem]`, `-left-[15px]`, `px-[22px]` | `ml-14.25`, `pl-13`, `pr-19`, `-left-3.75`, `px-5.5` | 5 | `SettingsRootList.tsx:29`, `UpdatesSettingsSection.tsx:1662`, `ThreadContextWindowDetails.tsx:240`, `MachinesSettingsSection.tsx:1467`, `standalone-plugins/stats/components/stats-health.tsx:41` |

Variant A, `apps/app/src/components/pickers/ProjectSelector.tsx:42`:

```ts
const PROJECT_PICKER_ITEM_CLASS_NAME =
  "py-[0.3125rem] text-xs max-md:pointer-coarse:py-2";
```

Variant B, `apps/app/src/components/thread/timeline/MessageActionBar.tsx:142`:

```ts
const BUBBLE_ALIGN_INSET_CLASS = "pr-[13px] pointer-coarse:pr-[11px]";
const BUBBLE_ALIGN_OFFSET_CLASS = "right-[13px] pointer-coarse:right-[11px]";
```

Variant C, `standalone-plugins/chat-groups/app.tsx:249` (three on one line):

```tsx
className="… gap-[5px] … px-[7px] py-[3px] …"
```

### Where this family stops

| Site | Owner |
| --- | --- |
| `pl-[84px]`, `pl-[88px]`, `left-[84px]`, `pl-[104px]` (`AppPageHeader.tsx:180`, `WindowTopRowControls.tsx:167`, `OnboardingViews.tsx:248`, `DecisionView.tsx:353`, `apps/app/src/lib/omnyo-desktop.ts`) | [window-chrome-insets](window-chrome-insets.md) (named reserves, not steps). Skipped by `unless`; `omnyo-desktop.ts` excluded. |
| `PaneTabStrip.tsx:554` (`gap-[5px]`) | [closeable-tabs](closeable-tabs.md). Excluded. |
| `standalone-plugins/stats/components/stats-skeleton.tsx` 11, 64, 65 | [empty-loading-states](empty-loading-states.md) rebuilds the skeleton. Excluded. |
| `plugins/tasks/views/work/lifecycle-track.tsx:54` (`top-[5px]`) | [step-indicators](step-indicators.md) deletes the file. Excluded. |
| `plugins/plugin-api-docs/src/wireframes.tsx` 1139, 1140 (`pt-[26px]`) | Mock-ups that copy other apps; `plugins/plugin-api-docs/test/wireframes.test.ts:252` asserts the markup. Excluded. |
| Arbitrary sizes (`h-[…]`, `w-[…]`, `size-[…]`, `max-w-[…]`, `min-h-[…]`) | Not this family. Control and icon heights: [control-heights](control-heights.md); row heights: [list-rows](list-rows.md); widths: see [Open questions](#open-questions). |
| Bracketed spacing in `packages/shared-ui` (`p-[5px]`, `my-[5px]` in `menu-styles.ts`) | Shared-ui. `menu-metrics.test.ts` asserts the bracket form. |
| Lines that also carry another family's class | Each family fixes its own class: [text-sizes](text-sizes.md) (`SettingsRootList.tsx:29`, `chat-groups/app.tsx:249`), [radii](radii.md) (`stats-fabric.tsx:76`, `PaneMaximizeButton.tsx`). |

## Recipe

| Bracket form | Step |
| --- | --- |
| `[2px]` | `0.5` |
| `[3px]` | `0.75` |
| `[5px]`, `[0.3125rem]` | `1.25` |
| `[7px]` | `1.75` |
| `[9px]` | `2.25` |
| `[11px]` | `2.75` |
| `[13px]` | `3.25` |
| `[15px]` | `3.75` |
| `[22px]` | `5.5` |
| `[3.25rem]` (52 px) | `13` |
| `[57px]` | `14.25` |
| `[4.75rem]` (76 px) | `19` |

Keep the prefix, the variant and the sign: `-top-[3px]` → `-top-0.75`, `pointer-coarse:pr-[11px]` → `pointer-coarse:pr-2.75`, `max-md:pointer-coarse:py-2` stays.

```ts
// before: apps/app/src/components/thread/timeline/MessageActionBar.tsx:142
const BUBBLE_ALIGN_INSET_CLASS = "pr-[13px] pointer-coarse:pr-[11px]";
const BUBBLE_ALIGN_OFFSET_CLASS = "right-[13px] pointer-coarse:right-[11px]";
// after
const BUBBLE_ALIGN_INSET_CLASS = "pr-3.25 pointer-coarse:pr-2.75";
const BUBBLE_ALIGN_OFFSET_CLASS = "right-3.25 pointer-coarse:right-2.75";
```

```tsx
// before: standalone-plugins/stats/components/stats-health.tsx:39
<dl
  data-testid="px-[22px]"
  className="px-[22px] stats-surface grid gap-x-8 py-2 sm:grid-cols-2"
>
// after
<dl
  data-testid="px-[22px]"
  className="px-5.5 stats-surface grid gap-x-8 py-2 sm:grid-cols-2"
>
```

`data-testid="px-[22px]"` is a test hook, not a class; the rule skips that line. Rename it only together with whatever reads it.

There is nothing to import. The steps come from `--spacing` in `theme.css`, which the app and every plugin share; a plugin built outside the repo gets the same steps from its Tailwind theme.

| Where | How |
| --- | --- |
| App, bundled plugin, standalone plugin in this repo | The step class (`py-1.25`) |
| Plugin built outside the repo | The same class; the generated plugin theme sets `--spacing` |
| Plain CSS | Not migrated by this page; see [Open questions](#open-questions) |

A step outside the catalog's spacing guide (2, 4, 6, 8, 12, 16, 20, 24 px) is still a step. This page does not round values: `pt-[9px]` becomes `pt-2.25`, not `pt-2`. If you want to round, that is a design change; check it on screen and say so in the commit.

## Leave alone

| Site | Why |
| --- | --- |
| Half-pixel offsets: `QueuedMessagesList.tsx:1363` (`top-[-0.5px]`), `info-list.tsx:566` (`left-[5.5px]`), `timeline-nested-group-line.ts` 21, 22 (`left-[9.5px]`), `timeline-step-rail.ts:153` (`left-[3.5px]`) | No quarter step equals them (step 0.125 does not compile). They centre a 1 px rail on a dot. Not matched. |
| `calc()` and `var()` values (`px-[var(--resource-source-shelf-inset)]`, `pr-[calc(…)]`) | Already tokens or derived from them. Not matched. |
| Inline `style={{ … }}` spacing | Usually computed (indent depth, measured widths). Not matched. |

## Check your work

One test asserts a bracket form. Update it in the same commit:

| Test | Now asserts | Change to |
| --- | --- | --- |
| `apps/app/src/components/promptbox/PromptBoxInternal.test.tsx:2788` | `right-[13px]` | `right-3.25` |

```sh
node scripts/build-queue.mjs --label spacing-literals -- pnpm --filter @omnyo/app test src/components/promptbox/PromptBoxInternal.test.tsx src/components/thread/timeline/MessageActionBar.test.tsx src/components/ui/menu-metrics.test.ts
node scripts/build-queue.mjs --label spacing-literals -- pnpm --filter omnyo-plugin-tasks test
node scripts/build-queue.mjs --label spacing-literals -- pnpm --filter omnyo-plugin-omnyo--account-usage test
```

Then confirm each new class compiles. A step Tailwind cannot read produces no CSS and the element loses its spacing without an error (`py-1.3` and `left-2.375` produce nothing). In the browser, the computed value must equal the old pixels.

Catalog: Foundations → Size and shape (`foundations--size-and-shape`), "Spacing", lists the steps. No visual change is expected in light, dark, coarse pointer or forced colours; compare a screenshot of each changed view before and after.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "tw-spacing-literal",
      "pattern": "(?<![\\w-])-?(?:p|px|py|pt|pb|pl|pr|ps|pe|m|mx|my|mt|mb|ml|mr|ms|me|gap|gap-x|gap-y|space-x|space-y|inset|inset-x|inset-y|top|right|bottom|left|start|end)-\\[-?(?:\\d+px|\\d+(?:\\.(?:0625|125|1875|25|3125|375|4375|5|5625|625|6875|75|8125|875|9375))?rem)\\]",
      "unless": "(?<![\\w-])(?:pl|left)-\\[(?:84|88|104)px\\]|data-testid=",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/lib/omnyo-desktop.ts",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "apps/app/src/views/thread-detail/PaneTabStrip.tsx",
        "standalone-plugins/stats/components/stats-skeleton.tsx",
        "plugins/tasks/views/work/lifecycle-track.tsx"
      ],
      "note": "A padding, margin, gap or offset class in whole pixels or sixteenths of a rem. Each has a quarter step."
    }
  ],
  "sites": []
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**51 matching lines in 34 files** (app 36 · plugins 8 · standalone plugins 7).

### `tw-spacing-literal` — 51 lines in 34 files

A padding, margin, gap or offset class in whole pixels or sixteenths of a rem. Each has a quarter step.

| File | Lines |
| --- | --- |
| [apps/app/src/components/layout/AccountAvatar.tsx](../../../apps/app/src/components/layout/AccountAvatar.tsx) | 59 |
| [apps/app/src/components/native-shell/NativeShellPage.tsx](../../../apps/app/src/components/native-shell/NativeShellPage.tsx) | 135, 144, 149 |
| [apps/app/src/components/permissions/MacosPermissionsCatcherBanner.tsx](../../../apps/app/src/components/permissions/MacosPermissionsCatcherBanner.tsx) | 162 |
| [apps/app/src/components/pickers/EnvironmentPicker.tsx](../../../apps/app/src/components/pickers/EnvironmentPicker.tsx) | 936, 1129 |
| [apps/app/src/components/pickers/MachinePicker.tsx](../../../apps/app/src/components/pickers/MachinePicker.tsx) | 216 |
| [apps/app/src/components/pickers/ModelReasoningMenu.tsx](../../../apps/app/src/components/pickers/ModelReasoningMenu.tsx) | 23, 64, 164 |
| [apps/app/src/components/pickers/PickerLoadingRows.tsx](../../../apps/app/src/components/pickers/PickerLoadingRows.tsx) | 40 |
| [apps/app/src/components/pickers/ProjectSelector.tsx](../../../apps/app/src/components/pickers/ProjectSelector.tsx) | 43 |
| [apps/app/src/components/plugin/PluginSettings.tsx](../../../apps/app/src/components/plugin/PluginSettings.tsx) | 917 |
| [apps/app/src/components/promptbox/banner/LazyQueuedMessagesList.tsx](../../../apps/app/src/components/promptbox/banner/LazyQueuedMessagesList.tsx) | 80 |
| [apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx](../../../apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx) | 2151 |
| [apps/app/src/components/promptbox/PromptBoxInternal.tsx](../../../apps/app/src/components/promptbox/PromptBoxInternal.tsx) | 4570, 4704 |
| [apps/app/src/components/settings/FilesSettingsPage.tsx](../../../apps/app/src/components/settings/FilesSettingsPage.tsx) | 148 |
| [apps/app/src/components/settings/MachinesSettingsSection.tsx](../../../apps/app/src/components/settings/MachinesSettingsSection.tsx) | 1467 |
| [apps/app/src/components/settings/SettingsRootList.tsx](../../../apps/app/src/components/settings/SettingsRootList.tsx) | 29 |
| [apps/app/src/components/settings/UpdatesSettingsSection.tsx](../../../apps/app/src/components/settings/UpdatesSettingsSection.tsx) | 1664 |
| [apps/app/src/components/sharing/ContinueInOwnChatBar.tsx](../../../apps/app/src/components/sharing/ContinueInOwnChatBar.tsx) | 260, 291 |
| [apps/app/src/components/thread/timeline/CompactionQueuedMessages.tsx](../../../apps/app/src/components/thread/timeline/CompactionQueuedMessages.tsx) | 80 |
| [apps/app/src/components/thread/timeline/MessageActionBar.tsx](../../../apps/app/src/components/thread/timeline/MessageActionBar.tsx) | 142, 144 |
| [apps/app/src/components/thread/timeline/ThreadContextWindowDetails.tsx](../../../apps/app/src/components/thread/timeline/ThreadContextWindowDetails.tsx) | 240 |
| [apps/app/src/components/thread/timeline/timeline-step-rail.ts](../../../apps/app/src/components/thread/timeline/timeline-step-rail.ts) | 126, 158 |
| [apps/app/src/components/tools/plugin-detail-banner.tsx](../../../apps/app/src/components/tools/plugin-detail-banner.tsx) | 46 |
| [apps/app/src/views/thread-detail/PaneMaximizeButton.tsx](../../../apps/app/src/views/thread-detail/PaneMaximizeButton.tsx) | 52, 53, 54, 55, 186 |
| [plugins/account-usage/components/usage-footer.tsx](../../../plugins/account-usage/components/usage-footer.tsx) | 870, 974 |
| [plugins/push-notifications/chat-notices.tsx](../../../plugins/push-notifications/chat-notices.tsx) | 143 |
| [plugins/tasks/views/activity/task-activity.tsx](../../../plugins/tasks/views/activity/task-activity.tsx) | 260, 749 |
| [plugins/tasks/views/work/board.tsx](../../../plugins/tasks/views/work/board.tsx) | 615 |
| [plugins/tasks/views/work/slip.tsx](../../../plugins/tasks/views/work/slip.tsx) | 426, 470 |
| [standalone-plugins/chat-groups/app.tsx](../../../standalone-plugins/chat-groups/app.tsx) | 249 |
| [standalone-plugins/chat-topics/components/task-overview.tsx](../../../standalone-plugins/chat-topics/components/task-overview.tsx) | 224 |
| [standalone-plugins/glance/components/shared.tsx](../../../standalone-plugins/glance/components/shared.tsx) | 160 |
| [standalone-plugins/stats/components/stats-fabric.tsx](../../../standalone-plugins/stats/components/stats-fabric.tsx) | 65, 76 |
| [standalone-plugins/stats/components/stats-health.tsx](../../../standalone-plugins/stats/components/stats-health.tsx) | 41 |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | 714 |

<!-- inventory:end -->

## Open questions

- Plugin CSS writes spacing in pixels: 1,519 `padding`, `margin`, `gap` and offset declarations in 27 files, and none reads `var(--spacing)`. Plain plugin CSS could move to `calc(var(--spacing) * N)`, or the scale could stay a Tailwind rule. **Until decided:** leave plugin CSS pixels as they are; this page does not count them.
- The 13 px inset (variant B, 8 lines in five files) lines the prompt box, queued messages and message actions up with the chat bubble, and could be one named constant beside `BUBBLE_ALIGN_INSET_CLASS` (`MessageActionBar.tsx:142`). **Until decided:** write the steps (`pr-3.25`, `pointer-coarse:pr-2.75`) in place, as the recipe shows.
- The pickers (variant A) pad their rows 5 px with `text-xs`, while shared menu items are `py-1 text-sm leading-4`, and `menu-metrics.test.ts` checks that menu items no longer use `py-[0.3125rem]`. **Until decided:** keep the pickers' 5 px as `py-1.25`.
- Arbitrary widths (`max-w-[640px]`, `max-w-[760px]`, `w-[…]`) have quarter steps too (`max-w-160`, `max-w-190`), but no family counts them. **Until decided:** leave them; this page changes spacing only.
