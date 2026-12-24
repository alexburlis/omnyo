# Control heights

Controls sized by hand (a fine height and a `pointer-coarse:` height in one class string, a resized `Button` or `Input`, local `COARSE_*` constants) move onto the shared size ladder. Target: [`Button` sizes and `coarse-pointer-sizing`](../foundations/touch.md#coarse-pointer-sizing).

Every shared control has a mouse height and a touch height, and the touch height comes with the component. A control sized by hand gets one of them wrong: it keeps 28 px on a tablet, grows on a narrow mouse window, or stops at a size the ladder does not have. "Touch" is `pointer-coarse:` (any coarse pointer); "phone" is `max-md:pointer-coarse:` (coarse and under 768 px). See [Touch](../foundations/touch.md#where-touch-starts).

| Ladder step | Fine / touch / phone (px) | Classes |
| --- | --- | --- |
| `Button size="xs"` | 20 / 36 / 36 | `h-5 … pointer-coarse:h-9` |
| `Button size="sm"` | 24 / 32 / 32 | `h-6 … pointer-coarse:h-8` |
| `Button` (`default`) | 28 / 36 / 36 | `h-7 … pointer-coarse:h-9` |
| `Button size="lg"` | 36 / 40 / 40 | `h-9 … pointer-coarse:h-10` |
| `Button size="icon-xs"` / `icon-sm` / `icon` | 20 / 36, 24 / 32, 28 / 36 | `size-5`, `size-6`, `size-7` |
| `Input`, `SelectTrigger`; `COARSE_POINTER_INPUT_HEIGHT_CLASS` | 28 / 36 / 40 | `h-7 pointer-coarse:h-9 max-md:pointer-coarse:h-10` |
| `COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS` | 28 / 28 / 36 | `h-7 max-md:pointer-coarse:h-9` |
| `COARSE_POINTER_TOOLBAR_ACTION_BUTTON_CLASS` | 28 / 28 / 36 | `h-7 … max-md:pointer-coarse:h-9` |
| `COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS`, `COARSE_POINTER_ROW_ACTION_SIZE_CLASS` | 28 / 28 / 36 | `h-7 w-7 … max-md:pointer-coarse:h-9 w-9` |
| `COARSE_POINTER_CHILD_ICON_BUTTON_CLASS` | 32 / 32 / 36 | `h-8 w-8 … max-md:pointer-coarse:h-9 w-9` |
| `COARSE_POINTER_PROVIDER_TAB_SIZE_CLASS` | 28 × 24 / same / 36 × 36 | `h-7 w-6 max-md:pointer-coarse:h-9 w-9` |
| `COARSE_POINTER_PROMPT_ACTION_BUTTON_CLASS`, `…_PROMPT_ICON_ACTION_…`, `…_PROMPT_COMBO_…` | 32 / 32 / 40 | `h-8 … max-md:pointer-coarse:h-10` |
| `COARSE_POINTER_HEADER_ICON_BUTTON_CLASS` | 28 / 36 / 36 | `h-[28px] w-[28px] … pointer-coarse:h-[36px] w-[36px]` |
| `COARSE_POINTER_ICON_SIZE_CLASS` / `COMPACT_ICON_SIZE_CLASS` | icon 16 / 16 / 20, 14 / 14 / 20 | `size-4` or `size-3.5` `max-md:pointer-coarse:size-5` |
| `SegmentedControl`, `TabsList` default / `sm` | 28 / 32, 24 / 28 | built in |

Sources: [`button.tsx`](../../../packages/shared-ui/src/components/ui/button.tsx) lines 22–31, [`coarse-pointer-sizing.ts`](../../../packages/shared-ui/src/components/ui/coarse-pointer-sizing.ts), [Size and shape, Control heights](../foundations/size-and-shape.md#control-heights).

## Spot it

| Variant | What it looks like | Sites |
| --- | --- | --- |
| A. Hand-written fine and touch pair | `h-6 … max-md:pointer-coarse:h-8`, `size-8 … max-md:pointer-coarse:size-10`, `min-h-7 … pointer-coarse:min-h-9` in one class string | 37 lines, for example `plugins/tasks/views/list/filter-bar.tsx:33`, `apps/app/src/components/promptbox/VoiceRecordingBar.tsx:23`, `apps/app/src/components/sidebar/SidebarListHeader.tsx:63`, `standalone-plugins/glance/components/dev-servers.tsx:1165` |
| B. Local copies of the constants | `const COARSE_TARGET_CLASS = "pointer-coarse:h-9"` | `plugins/tasks/views/work/header.tsx` 94, 96, 99 |
| C. A phone icon size by hand | `size-3.5 max-md:pointer-coarse:size-5` | `apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx` 62, 211; `apps/app/src/components/pickers/ParentThreadPicker.tsx:113` |
| D. Resized text `Button` | `<Button size="sm" className="h-7 px-2 text-xs">`, `h-8`, `h-6 text-xs`; `<Button className="h-9">` | 57 tags in 33 files; see the `sites` in [Inventory](#inventory) |
| E. Resized `Input` | `<Input className="h-8 text-xs">`, `h-7 text-xs`, `min-h-11` | 37 tags in 19 files, 14 of them `min-h-11` in `plugins/automations`; see the `sites` |

Variant A, `plugins/tasks/views/list/filter-bar.tsx:33`:

```ts
"flex h-6 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs max-md:pointer-coarse:h-8",
```

Variant A, `apps/app/src/components/sidebar/SidebarListHeader.tsx:63`:

```ts
"size-[30px] pointer-coarse:size-9 shrink-0 rounded-[8px] hover:bg-state-hover",
```

Variant B, `plugins/tasks/views/work/header.tsx:93`:

```ts
// Touch targets stay at least 36 px; the shared `sm` sizes stop at 32 px.
const COARSE_TARGET_CLASS = "pointer-coarse:h-9";
```

Variant D, `apps/app/src/components/dialogs/AddMachineDialog.tsx:424`:

```tsx
<Button
  asChild
  size="sm"
  variant="ghost"
  className="h-7 shrink-0 px-2 text-xs"
>
```

Variant E, `plugins/automations/src/webhook-fields.tsx:110`:

```tsx
<Input
  className="min-h-11"
  name="connectionId"
```

### Where this family stops

| Site | Owner |
| --- | --- |
| A raw icon button (`inline-flex size-6 … items-center justify-center`), and `<Button size="icon…" className="size-6 …">` | [icon-buttons](icon-buttons.md). The rule skips a class string with a `size-N` and `justify-center` or `place-items-center`, and a JSX `className=` line that sets `size-N`. |
| A raw `<button>` or a plugin `.x-button` | [buttons](buttons.md); use the size table here when you pick its `size`. |
| `tab-pill.tsx`, `PaneTabStrip.tsx` | closeable-tabs (a shared closeable tab is to be built from `tab-pill.tsx`). Excluded. |
| The `GitDiffToolbar.tsx` filter box (`:176`), the `ThreadStorageSection.tsx` search field (`:269`), and other search and filter `Input`s (`ThreadContinueControl.tsx:511`, `ChatSidebar.tsx` 1401, 1482, `SlackImportView.tsx:1662`, `plugins/docs/app.tsx:1855`) | [search-fields](search-fields.md). The rule skips the storage field. |
| Resized `SelectTrigger`s (`h-7 … text-xs`, `h-8`) | [selects](selects.md) (`size="sm"` or the default). |
| Raw buttons that [buttons](buttons.md) moves whole: Restart in `managed-preview-link.tsx:456`, the attention Send in `ThreadInboxReason.tsx:565`, the account-usage `ROW_ACTION_*` classes | [buttons](buttons.md). The height pair goes with the element. Skipped by the rule. |
| `ModelReasoningMenu.tsx:25` (`CHOICE_ITEM_CLASS_NAME`) | [segmented-controls](segmented-controls.md). Skipped. |
| `InfoSectionHeading` (`info-list.tsx:113`), Tasks `SidebarSection` (`plugins/tasks/shell/sidebar.tsx:122`) | [section-headers](section-headers.md) (`CollapsibleSection`). Skipped. |
| `FILE_PREVIEW_HEADER_ICON_BUTTON_CLASS` (`FilePreview.tsx:263`) | [icon-buttons](icon-buttons.md) (`icon-xs`). Skipped. |
| Plugin CSS heights inside `@media (pointer: coarse)`: `.cnv-tool` (`canvas/app.css:136`), `.ctf-shelf-toggle` (`chat-topics/app.css:1427`), `.ctf-answer-option` (`:2589`), `.ctf-answer-reply .ctf-input` (`:2594`), `.sd-notice .sd-button` (`skill-discovery/app.css:695`), `.ctf-peek-actions > .ctf-button` (`chat-topics/app.css:2780`), `.ctf-answer-send` (`:2596`), `.bt-row-branch, .bt-menu-trigger` (`branch-tree/app.css:213`), `.ctf-row-act` (`chat-topics/app.css:1819`) | The family of the element: [segmented-controls](segmented-controls.md), [section-headers](section-headers.md), [option-cards](option-cards.md), [text-fields](text-fields.md), [buttons](buttons.md) (`.sd-button`, `.ctf-button`, `.ctf-row-act`) and [icon-buttons](icon-buttons.md) (`.ctf-answer-send`, the branch-tree row buttons). The shared component brings its own touch height, so the rule goes with the element. Not counted here. |
| `pointer-coarse:min-h-11`, `max-sm:min-h-11`, `pointer-coarse:h-11`, `size-11` | [touch-targets](touch-targets.md) (44 px targets). |
| Off-scale row heights (`h-[33px]`, `h-[34px]`, `min-h-[34px]`) | [list-rows](list-rows.md). |
| `ThreadGoalCard.tsx:212` (`size="sm"` with `h-7 px-2.5 max-sm:h-11`), `SidebarBottomBar.tsx` 50, 51, 62 (`h-11 pointer-coarse:h-11`) | [touch-targets](touch-targets.md). |
| `SidebarUpdatesBadge.tsx:271` (spinning icon) | [spinners](spinners.md). |

Lines this page shares with other families, each fixing a different class: `glance/components/card.tsx:993` ([materials](materials.md)).

## Recipe

### A. A hand-written pair

Find the step with the same fine height, then check the touch height:

| Hand-written pair | Use | Change on screen |
| --- | --- | --- |
| `h-7 … pointer-coarse:h-9` on a button | `Button` (`default`) | none |
| `h-7 … max-md:pointer-coarse:h-9` on a dense row or toolbar action | `COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS`, `COARSE_POINTER_TOOLBAR_ACTION_BUTTON_CLASS` | none |
| `h-7 w-6 … max-md:pointer-coarse:h-9 w-9` (a provider tab) | `COARSE_POINTER_PROVIDER_TAB_SIZE_CLASS` | none |
| `h-5 w-5 …`, `h-7 w-5 … max-md:pointer-coarse:h-9 w-9` (a small icon action in a strip) | `COARSE_POINTER_ROW_ACTION_SIZE_CLASS` (28 / 36) | 20 px grows to 28 px with a mouse |
| `h-8 … max-md:pointer-coarse:h-10`, `size-8 … max-md:pointer-coarse:size-10` beside the composer | `COARSE_POINTER_PROMPT_ACTION_BUTTON_CLASS`, `COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS` | none |
| `size-8 … max-md:pointer-coarse:size-9` (a panel header icon button) | `COARSE_POINTER_CHILD_ICON_BUTTON_CLASS` | none |
| `h-8 … max-md:pointer-coarse:h-10` on a field | `COARSE_POINTER_INPUT_HEIGHT_CLASS` | 32 → 28 px with a mouse; 36 px on a tablet |
| `h-5 … pointer-coarse:h-9` (a pill button) | `Button size="xs"` | none |
| `h-6 … pointer-coarse:h-8` | `Button size="sm"` | none |
| `h-6 … pointer-coarse:h-9`, `h-6 … max-md:pointer-coarse:h-8`, `min-h-7 … pointer-coarse:min-h-9` | No exact step. Nearest: `Button size="sm"` (24 / 32) for a button, `ListRow` for a row (28 / 36 / 40) | Ask before changing the touch height |
| `size-[30px] … pointer-coarse:size-9`, `h-[30px] … pointer-coarse:h-9` (sidebar header) | No 30 px step. Nearest `Button size="icon"` (28 / 36) | 30 → 28 px; ask (see [Open questions](#open-questions)) |
| `size-7 … max-md:pointer-coarse:size-10`, `h-7.5 … max-md:pointer-coarse:h-10` (composer tools) | No exact step. Nearest `COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS` (32 / 40) | 28 → 32 px with a mouse; ask |

```ts
// before (plugins/tasks/views/list/filter-bar.tsx:33)
"flex h-6 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs max-md:pointer-coarse:h-8",
// after: the chip is a button, so render <Button variant="outline" size="sm"> and drop the height pair
```

```ts
// before (apps/app/src/components/secondary-panel/panelChromeClasses.ts:7)
"size-8 shrink-0 p-0 max-md:pointer-coarse:size-9 [&_[data-icon-root]]:size-4";
// after
import { COARSE_POINTER_CHILD_ICON_BUTTON_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
`${COARSE_POINTER_CHILD_ICON_BUTTON_CLASS} shrink-0`;
```

The constant also grows the glyph to 20 px on a phone, which the hand-written string does not.

The square composer buttons (`VoiceRecordingBar.tsx` 23, 26, `VoiceInputTextarea.tsx` 103, 127, 148, `PromptBoxInternal.tsx:352`: `size-8 … max-md:pointer-coarse:size-10`) have no square step: `COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS` is `size-auto` with padding. Ask whether a square prompt icon action belongs in `coarse-pointer-sizing` before changing them.

### B. Local copies of the constants

`plugins/tasks/views/work/header.tsx` 94–99 grows its targets on any touch screen to 36 px because "the shared `sm` sizes stop at 32 px". Use the shared steps instead: `Button size="xs"` (36 px on touch) for a small text button, `Button size="icon"` for an icon, `COARSE_POINTER_INPUT_HEIGHT_CLASS` for the segment row (36 / 40). Delete the three constants.

### C. A phone icon size by hand

```tsx
// before (apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx:62)
<Icon name={icon} className="size-3.5 max-md:pointer-coarse:size-5" />
// after
<Icon name={icon} className={COARSE_POINTER_COMPACT_ICON_SIZE_CLASS} />
```

`size-4 max-md:pointer-coarse:size-5` is `COARSE_POINTER_ICON_SIZE_CLASS`. `size-3 max-md:pointer-coarse:size-5` (`ParentThreadPicker.tsx:113`) has no constant: use the compact one (14 px with a mouse) or ask.

### D. Resized text `Button`

Drop the height and `text-xs`; pick the size:

| Before | After | Change |
| --- | --- | --- |
| `size="sm" className="h-6 … text-xs"` | `size="sm"` | text 12 → 13 px |
| `size="sm" className="h-7 … text-xs"`, `size="sm" className="h-7"` | `size="default"` (28 px, 13 px text) | 32 px on touch becomes 36 px |
| `size="sm" className="h-8"`, `className="h-8"` | No 32 px step with a mouse. `size="default"` (28) or `size="lg"` (36); ask | |
| `size="xs" className="h-5"` | `size="xs"` | none; the class repeats the size |
| `size="xs" className="h-6"` | `size="sm"` | 36 px on touch becomes 32 px |
| `className="h-9"` | `size="lg"` | 36 / 40 instead of 36 / 36 |

```tsx
// before (apps/app/src/components/dialogs/AddMachineDialog.tsx:424)
<Button asChild size="sm" variant="ghost" className="h-7 shrink-0 px-2 text-xs">
// after
<Button asChild variant="ghost" className="shrink-0">
```

`px-2` goes too; each size sets its own padding.

### E. Resized `Input`

| Before | After |
| --- | --- |
| `className="h-7 text-xs"` | No class. `Input` is 28 px; its text is 13 px, 16 px on touch so iOS does not zoom. |
| `className="h-8"`, `"h-8 text-xs"` | No class (28 px). Ask if 32 px was meant to line up with a 32 px button beside it. |
| `className="min-h-11"` (Automations forms) | No class. [Text field](../components/text-field.md#rules) forbids `min-h-*` through `className`, and `Input` is already 36 px on a tablet and 40 px on a phone. The same plugin's buttons take 44 px only on touch (`min-h-7 … pointer-coarse:min-h-11`, `bot-access-review.tsx:85`), so a 44 px field with a mouse matches nothing else there. |

### Imports

| Where | `coarse-pointer-sizing` | `Button`, `Input` |
| --- | --- | --- |
| App | `@omnyo/shared-ui/coarse-pointer-sizing` | `@omnyo/shared-ui/button`, `@omnyo/shared-ui/input` |
| Bundled plugin (`plugins/*`) | `@/components/ui/coarse-pointer-sizing` | `@/components/ui/button`, `@/components/ui/input` |
| Standalone plugin in this repo (`standalone-plugins/*`) | `@omnyo/shared-ui/coarse-pointer-sizing` | `@omnyo/shared-ui/button`, `@omnyo/shared-ui/input` |
| Plugin built outside the repo | `npx shadcn add ./vendor/omnyo-ui/coarse-pointer-sizing.json` | `button.json`, `input.json` |

### When there is no step

Do not add a pair by hand. Use the nearest step and say which in the pull request, or ask for a constant in `coarse-pointer-sizing`. Every step must keep at least 36 px on touch ([Touch](../foundations/touch.md#rules)), except `Button size="sm"` and `icon-sm`, which stop at 32 px today.

## Leave alone

| Site | Why |
| --- | --- |
| `apps/app/src/components/secondary-panel/BrowserTabContent.tsx` 209, 213 (`h-11 … max-md:pointer-coarse:h-[52px]`) | The browser tab's address bar row, not a control. The rule skips it. |
| `PluginSidebarFooterItems.tsx:406`, `ComposerRailExtras.tsx:165` (`min-w-*` pairs) | Container widths, not heights. |
| `h-[28px] w-[28px] … pointer-coarse:h-[36px]` in shared-ui | The constant itself. |
| `ModelPickerMatrix`, `DecisionView`, `GitDiffCardHeader` icon buttons with `pointer-coarse:size-9` | [icon-buttons](icon-buttons.md). |

## Check your work

```sh
node scripts/build-queue.mjs --label control-heights -- pnpm --filter @omnyo/app test src/components/ui/menu-metrics.test.ts src/components/ui/coarse-pointer-font-size.test.ts
node scripts/build-queue.mjs --label control-heights -- pnpm --filter @omnyo/app test <the *.test.tsx next to each app file you changed>
node scripts/build-queue.mjs --label control-heights -- pnpm --filter omnyo-plugin-tasks test
node scripts/build-queue.mjs --label control-heights -- pnpm --filter omnyo-plugin-automations test
node scripts/build-queue.mjs --label control-heights -- pnpm --filter omnyo-plugin-glance test
```

`menu-metrics.test.ts` pins the `Button` ladder and `COARSE_POINTER_INPUT_HEIGHT_CLASS`; it fails if you edit the owners instead of the sites.

Catalog: Foundations → Size and shape (`foundations--size-and-shape`), "Control heights" and "Hit areas". Use the device switcher (Mouse, Touch, Phone) to see each step.

Then check each changed control:

- **Mouse**: it lines up with its neighbours (a button beside an `Input` is 28 px, not 32).
- **Touch** (DevTools → Rendering → emulate `pointer: coarse`, or an iPad): 36 px or more; `sm` and `icon-sm` are 32 px.
- **Phone** (touch and under 768 px): fields and prompt actions reach 40 px.
- **A narrow mouse window** (under 768 px, fine pointer): nothing grows.
- **Light, dark and forced colours**: no change from this family.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "coarse-height-pair",
      "pattern": "(?<![\\w-])(?:max-md:|max-sm:|md:)?pointer-coarse:(?:max-md:)?(?:h|size|min-h)-(?:8|9|10|\\[\\d+px\\])(?![\\w.-])",
      "unless": "^(?=.*(?<![\\w-])size-[\\d.]+(?![\\w.-]))(?=.*(?:justify-center|place-items-center))|^\\s*className=\\{?(?:cn\\()?[\"'`][^\"'`]*(?<![\\w-])size-(?:[\\d.]+|\\[\\d+px\\])(?![\\w.-])|pointer-coarse:h-\\[52px\\]|\\bpl-12 pr-8\\b|max-md:pointer-coarse:-my-2|pointer-coarse:min-w-0 max-md:pointer-coarse:text-sm|\\bh-5 w-5 rounded-sm p-0\\b|group/heading -mx-1\\.5|group/sidebar-section|relative inline-flex items-center gap-1 h-5 px-1\\.5 rounded-md border|rounded-md bg-attention px-1\\.5",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/ui/tab-pill.tsx",
        "apps/app/src/views/thread-detail/PaneTabStrip.tsx",
        "plugins/account-usage/components/action-classes.ts"
      ],
      "note": "A touch height written by hand (32, 36, 40 px or a px value). Variants A and B. Skips icon buttons (icon-buttons, including FilePreview's header icon class), tab pills (closeable-tabs), the browser address bar, the Git diff filter box and the storage search field (search-fields), the reasoning menu's choice items (segmented-controls), the info and Tasks sidebar section headings (section-headers), and the raw buttons that buttons moves whole (managed-preview-link Restart, ThreadInboxReason Send, the account-usage row actions)."
    },
    {
      "id": "coarse-icon-size",
      "pattern": "(?<![\\w-])(?:max-md:)?pointer-coarse:(?:max-md:)?size-(?:5|\\[(?:16|18|20)px\\])(?![\\w.-])",
      "unless": "^(?=.*(?<![\\w-])size-[\\d.]+(?![\\w.-]))(?=.*(?:justify-center|place-items-center))|\\banimate-spin\\b|pointer-coarse:(?:max-md:)?(?:h|size|min-h)-(?:8|9|10|\\[\\d+px\\])(?![\\w.-])",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/ui/tab-pill.tsx",
        "apps/app/src/views/thread-detail/PaneTabStrip.tsx"
      ],
      "note": "An icon that grows to 20 px on touch by hand. Variant C. Lines the first rule already counts are skipped."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/dialogs/AddMachineDialog.tsx", "symbol": "Button size=\"sm\" h-7 text-xs (424, 619, 649, 660)" },
    { "file": "apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx", "symbol": "Input h-7 text-xs (233)" },
    { "file": "apps/app/src/components/dialogs/RemotePathBrowser.tsx", "symbol": "Input h-8 (654); Button size=\"sm\" h-8 (735)" },
    { "file": "apps/app/src/components/layout/DesktopZoomIndicator.tsx", "symbol": "Button size=\"sm\" h-7 (127)" },
    { "file": "apps/app/src/components/machines/MachineReconnectDialog.tsx", "symbol": "Button size=\"sm\" h-7 text-xs (99)" },
    { "file": "apps/app/src/components/plugin/management/AddPluginDialog.tsx", "symbol": "Button size=\"sm\" h-7 text-xs (188); Input h-8 text-xs (360)" },
    { "file": "apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx", "symbol": "Button h-9 (409)" },
    { "file": "apps/app/src/components/settings/MachineAccessSettings.tsx", "symbol": "Input h-7 text-xs (429)" },
    { "file": "apps/app/src/components/settings/MarketplacesSettingsSection.tsx", "symbol": "Input h-8 text-xs (189, 197)" },
    { "file": "apps/app/src/components/settings/UpdatesSettingsSection.tsx", "symbol": "Button size=\"sm\" h-7 (162); Button size=\"sm\" h-6 text-xs (376); Button size=\"sm\" h-7 text-xs (1674)" },
    { "file": "apps/app/src/components/sharing/ContinueInOwnChatBar.tsx", "symbol": "Button size=\"sm\" h-8 text-xs (381)" },
    { "file": "apps/app/src/components/sharing/SharePopover.tsx", "symbol": "Button size=\"sm\" h-8 text-xs (688)" },
    { "file": "apps/app/src/components/sharing/ThreadCommentsPanel.tsx", "symbol": "Button size=\"sm\" h-7 text-xs (428, 437, 489)" },
    { "file": "apps/app/src/components/sidebar/AppSidebar.tsx", "symbol": "Button size=\"sm\" h-7 text-xs (356)" },
    { "file": "apps/app/src/components/sidebar/SidebarFooterCustomizeHeader.tsx", "symbol": "Button size=\"sm\" h-6 text-xs (19)" },
    { "file": "apps/app/src/components/thread/decision-view/ThreadWaitingStatus.tsx", "symbol": "Button size=\"sm\" h-7 text-xs (17)" },
    { "file": "apps/app/src/components/thread/terminal/TerminalFrame.tsx", "symbol": "Button size=\"sm\" h-7 text-xs (143)" },
    { "file": "apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx", "symbol": "Button size=\"sm\" h-7 (1789)" },
    { "file": "apps/app/src/components/thread/timeline/TimelineRowDetails.tsx", "symbol": "Button size=\"sm\" h-6 (209)" },
    { "file": "apps/app/src/views/MachineSettingsView.tsx", "symbol": "Button size=\"sm\" h-6 text-xs (757)" },
    { "file": "apps/app/src/components/plugin/management/PluginCatalogInstallControl.tsx", "symbol": "Button size=\"sm\" h-7 text-xs (44, 153)", "note": "buttons hands the height here; the quiet destructive colours wait on buttons." },
    { "file": "apps/app/src/components/settings/KeyboardSettingsSection.tsx", "symbol": "Button size=\"sm\" h-7 text-xs, the shortcut recorder (120)" },
    { "file": "apps/app/src/components/thread/ThreadUnarchiveButton.tsx", "symbol": "Button (default size) h-7 text-xs on the secondary branch (16)", "note": "`h-7` repeats the default size; drop it and `text-xs`. The `size-6` icon branch is icon-buttons." },
    { "file": "apps/app/src/components/promptbox/banner/MobileArchiveReadinessRow.tsx", "symbol": "Button size=\"xs\" min-h-9 (151, 162)", "note": "`xs` is already 36 px on touch; `min-h-9` also makes it 36 px with a mouse. Drop it if the row only shows on touch; otherwise ask." },
    { "file": "apps/app/src/components/pickers/BranchPicker.tsx", "symbol": "Button size=\"sm\" h-8, the default trigger (382)", "note": "A field-like trigger: `size=\"default\"` (28 / 36), or ask if it must line up with a 32 px row. The `minimal` trigger (`h-5`) is a text-sized link and stays." },
    { "file": "apps/app/src/components/onboarding/OnboardingViews.tsx", "symbol": "Input h-8 (1697)" },
    { "file": "apps/app/src/components/plugin/PluginSettings.tsx", "symbol": "Input h-7 text-xs (271, 318)" },
    { "file": "apps/app/src/components/settings/GeneralSettingsPage.tsx", "symbol": "Input h-8 text-xs (146)", "note": "Keep `font-mono`; drop `pointer-coarse:text-base`, which `Input` sets." },
    { "file": "apps/app/src/components/sharing/ContinueInOwnChatBar.tsx", "symbol": "Input h-8 text-xs (319)" },
    { "file": "plugins/tasks/views/manage/manage-panel.tsx", "symbol": "Input h-7 text-xs (89, 660)" },
    { "file": "plugins/tasks/views/manage/new-project-dialog.tsx", "symbol": "Input h-8 (195, 214); Input h-7 text-xs (268)" },
    { "file": "plugins/tasks/views/manage/preset-dialog.tsx", "symbol": "Input h-8 (207, 277)" },
    { "file": "plugins/team-chat/app.tsx", "symbol": "Input h-8 text-xs, bookmark title and URL (1498, 1504)" },
    { "file": "plugins/team-chat/app/SlackImportView.tsx", "symbol": "Input h-8 text-xs, GitHub username (1758)", "note": "The filter Input at 1662 is search-fields." },
    { "file": "plugins/automations/src/bot-access-review.tsx", "symbol": "Input min-h-11 (607, 767, 1158, 1189)" },
    { "file": "plugins/automations/src/connector-fields.tsx", "symbol": "Input min-h-11 (248, 309)" },
    { "file": "plugins/automations/src/webhook-fields.tsx", "symbol": "Input min-h-11 (110, 120, 134, 144, 158, 170, 333, 344)" },
    { "file": "plugins/chat-importer/src/ui/ChatImportPanel.tsx", "symbol": "Input h-8 (463)" },
    { "file": "plugins/git/GitChangesTray.tsx", "symbol": "Button size=\"sm\" h-7 text-xs (176, 187, 216)" },
    { "file": "plugins/provider-usage/app.tsx", "symbol": "Button size=\"xs\" h-5 (305); Button size=\"sm\" h-6, the machine picker trigger (507)" },
    { "file": "plugins/storage-retention/app.tsx", "symbol": "Input h-8 (2215)" },
    { "file": "plugins/tasks/views/detail/rail.tsx", "symbol": "Button size=\"sm\" h-7 (523, 535)" },
    { "file": "plugins/tasks/views/detail/threads.tsx", "symbol": "Button size=\"sm\" h-7 (312, 358, 381)" },
    { "file": "plugins/tasks/views/manage/manage-panel.tsx", "symbol": "Button size=\"sm\" h-7 (102, 112, 498, 674, 683)" },
    { "file": "plugins/tasks/views/manage/new-project-dialog.tsx", "symbol": "Button size=\"sm\" h-7 (281)" },
    { "file": "plugins/workflows/src/app.tsx", "symbol": "Button size=\"sm\" h-7 text-xs (1149)" },
    { "file": "standalone-plugins/canvas/components/item-share.tsx", "symbol": "Button size=\"xs\" h-6 (560)" },
    { "file": "standalone-plugins/pursue/app.tsx", "symbol": "Button size=\"sm\" h-7 (126)" },
    { "file": "standalone-plugins/workspace-github/components/inspector.tsx", "symbol": "Button size=\"sm\" h-7 text-xs (494); Button h-8 (773); Button size=\"sm\" h-8 (934, 1394); Button size=\"sm\" h-6 text-xs (1148)" },
    { "file": "standalone-plugins/workspace-github/components/item-actions.tsx", "symbol": "Button size=\"sm\" h-8 (242, 258)" }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**51 matching lines in 29 files** (app 32 · plugins 12 · standalone plugins 7), plus 50 listed by hand.

### `coarse-height-pair` — 48 lines in 28 files

A touch height written by hand (32, 36, 40 px or a px value). Variants A and B. Skips icon buttons (icon-buttons, including FilePreview's header icon class), tab pills (closeable-tabs), the browser address bar, the Git diff filter box and the storage search field (search-fields), the reasoning menu's choice items (segmented-controls), the info and Tasks sidebar section headings (section-headers), and the raw buttons that buttons moves whole (managed-preview-link Restart, ThreadInboxReason Send, the account-usage row actions).

| File | Lines |
| --- | --- |
| [apps/app/src/components/machines/MachineRowControls.tsx](../../../apps/app/src/components/machines/MachineRowControls.tsx) | 40 |
| [apps/app/src/components/pickers/model-picker-chip.tsx](../../../apps/app/src/components/pickers/model-picker-chip.tsx) | 6 |
| [apps/app/src/components/pickers/ModelPickerCliInstall.tsx](../../../apps/app/src/components/pickers/ModelPickerCliInstall.tsx) | 83 |
| [apps/app/src/components/pickers/ModelReasoningPicker.tsx](../../../apps/app/src/components/pickers/ModelReasoningPicker.tsx) | 211 |
| [apps/app/src/components/plugin/PluginComposerActions.tsx](../../../apps/app/src/components/plugin/PluginComposerActions.tsx) | 324 |
| [apps/app/src/components/promptbox/composer-tool-button.ts](../../../apps/app/src/components/promptbox/composer-tool-button.ts) | 2, 5 |
| [apps/app/src/components/promptbox/ComposerSendMenu.tsx](../../../apps/app/src/components/promptbox/ComposerSendMenu.tsx) | 161 |
| [apps/app/src/components/promptbox/PromptBoxInternal.tsx](../../../apps/app/src/components/promptbox/PromptBoxInternal.tsx) | 316, 546 |
| [apps/app/src/components/promptbox/VoiceRecordingBar.tsx](../../../apps/app/src/components/promptbox/VoiceRecordingBar.tsx) | 23, 26 |
| [apps/app/src/components/secondary-panel/BrowserTabContent.tsx](../../../apps/app/src/components/secondary-panel/BrowserTabContent.tsx) | 236 |
| [apps/app/src/components/secondary-panel/FilePreview.tsx](../../../apps/app/src/components/secondary-panel/FilePreview.tsx) | 917, 928 |
| [apps/app/src/components/secondary-panel/GitDiffToolbar.tsx](../../../apps/app/src/components/secondary-panel/GitDiffToolbar.tsx) | 82 |
| [apps/app/src/components/secondary-panel/panelChromeClasses.ts](../../../apps/app/src/components/secondary-panel/panelChromeClasses.ts) | 7 |
| [apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx](../../../apps/app/src/components/secondary-panel/SecondaryPanelTabStrip.tsx) | 71, 1078 |
| [apps/app/src/components/sidebar/AccountCard.tsx](../../../apps/app/src/components/sidebar/AccountCard.tsx) | 54 |
| [apps/app/src/components/sidebar/SidebarListHeader.tsx](../../../apps/app/src/components/sidebar/SidebarListHeader.tsx) | 63, 183 |
| [apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx](../../../apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx) | 39, 49 |
| [apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx](../../../apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx) | 278, 289 |
| [apps/app/src/components/ui/app-toast.tsx](../../../apps/app/src/components/ui/app-toast.tsx) | 137, 232 |
| [apps/app/src/components/ui/markdown-mermaid-diagram.tsx](../../../apps/app/src/components/ui/markdown-mermaid-diagram.tsx) | 1332 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 498 |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | 290 |
| [plugins/tasks/shell/topbar.tsx](../../../plugins/tasks/shell/topbar.tsx) | 313 |
| [plugins/tasks/views/list/filter-bar.tsx](../../../plugins/tasks/views/list/filter-bar.tsx) | 33, 281 |
| [plugins/tasks/views/work/header.tsx](../../../plugins/tasks/views/work/header.tsx) | 94, 96, 99, 119, 320, 589 |
| [plugins/tasks/views/work/rail.tsx](../../../plugins/tasks/views/work/rail.tsx) | 451 |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | 64, 759, 864, 1157 |
| [standalone-plugins/glance/components/dev-servers.tsx](../../../standalone-plugins/glance/components/dev-servers.tsx) | 131, 133, 1258 |

### `coarse-icon-size` — 3 lines in 2 files

An icon that grows to 20 px on touch by hand. Variant C. Lines the first rule already counts are skipped.

| File | Lines |
| --- | --- |
| [apps/app/src/components/pickers/ParentThreadPicker.tsx](../../../apps/app/src/components/pickers/ParentThreadPicker.tsx) | 113 |
| [apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx](../../../apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx) | 62, 213 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/dialogs/AddMachineDialog.tsx](../../../apps/app/src/components/dialogs/AddMachineDialog.tsx) | `Button size="sm" h-7 text-xs (424, 619, 649, 660)` |  |
| [apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx](../../../apps/app/src/components/dialogs/ProjectMachineSetupDialog.tsx) | `Input h-7 text-xs (233)` |  |
| [apps/app/src/components/dialogs/RemotePathBrowser.tsx](../../../apps/app/src/components/dialogs/RemotePathBrowser.tsx) | `Input h-8 (654); Button size="sm" h-8 (735)` |  |
| [apps/app/src/components/layout/DesktopZoomIndicator.tsx](../../../apps/app/src/components/layout/DesktopZoomIndicator.tsx) | `Button size="sm" h-7 (127)` |  |
| [apps/app/src/components/machines/MachineReconnectDialog.tsx](../../../apps/app/src/components/machines/MachineReconnectDialog.tsx) | `Button size="sm" h-7 text-xs (99)` |  |
| [apps/app/src/components/plugin/management/AddPluginDialog.tsx](../../../apps/app/src/components/plugin/management/AddPluginDialog.tsx) | `Button size="sm" h-7 text-xs (188); Input h-8 text-xs (360)` |  |
| [apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx](../../../apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx) | `Button h-9 (409)` |  |
| [apps/app/src/components/settings/MachineAccessSettings.tsx](../../../apps/app/src/components/settings/MachineAccessSettings.tsx) | `Input h-7 text-xs (429)` |  |
| [apps/app/src/components/settings/MarketplacesSettingsSection.tsx](../../../apps/app/src/components/settings/MarketplacesSettingsSection.tsx) | `Input h-8 text-xs (189, 197)` |  |
| [apps/app/src/components/settings/UpdatesSettingsSection.tsx](../../../apps/app/src/components/settings/UpdatesSettingsSection.tsx) | `Button size="sm" h-7 (162); Button size="sm" h-6 text-xs (376); Button size="sm" h-7 text-xs (1674)` |  |
| [apps/app/src/components/sharing/ContinueInOwnChatBar.tsx](../../../apps/app/src/components/sharing/ContinueInOwnChatBar.tsx) | `Button size="sm" h-8 text-xs (381)` |  |
| [apps/app/src/components/sharing/SharePopover.tsx](../../../apps/app/src/components/sharing/SharePopover.tsx) | `Button size="sm" h-8 text-xs (688)` |  |
| [apps/app/src/components/sharing/ThreadCommentsPanel.tsx](../../../apps/app/src/components/sharing/ThreadCommentsPanel.tsx) | `Button size="sm" h-7 text-xs (428, 437, 489)` |  |
| [apps/app/src/components/sidebar/AppSidebar.tsx](../../../apps/app/src/components/sidebar/AppSidebar.tsx) | `Button size="sm" h-7 text-xs (356)` |  |
| [apps/app/src/components/sidebar/SidebarFooterCustomizeHeader.tsx](../../../apps/app/src/components/sidebar/SidebarFooterCustomizeHeader.tsx) | `Button size="sm" h-6 text-xs (19)` |  |
| [apps/app/src/components/thread/decision-view/ThreadWaitingStatus.tsx](../../../apps/app/src/components/thread/decision-view/ThreadWaitingStatus.tsx) | `Button size="sm" h-7 text-xs (17)` |  |
| [apps/app/src/components/thread/terminal/TerminalFrame.tsx](../../../apps/app/src/components/thread/terminal/TerminalFrame.tsx) | `Button size="sm" h-7 text-xs (143)` |  |
| [apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx) | `Button size="sm" h-7 (1789)` |  |
| [apps/app/src/components/thread/timeline/TimelineRowDetails.tsx](../../../apps/app/src/components/thread/timeline/TimelineRowDetails.tsx) | `Button size="sm" h-6 (209)` |  |
| [apps/app/src/views/MachineSettingsView.tsx](../../../apps/app/src/views/MachineSettingsView.tsx) | `Button size="sm" h-6 text-xs (757)` |  |
| [apps/app/src/components/plugin/management/PluginCatalogInstallControl.tsx](../../../apps/app/src/components/plugin/management/PluginCatalogInstallControl.tsx) | `Button size="sm" h-7 text-xs (44, 153)` | buttons hands the height here; the quiet destructive colours wait on buttons. |
| [apps/app/src/components/settings/KeyboardSettingsSection.tsx](../../../apps/app/src/components/settings/KeyboardSettingsSection.tsx) | `Button size="sm" h-7 text-xs, the shortcut recorder (120)` |  |
| [apps/app/src/components/thread/ThreadUnarchiveButton.tsx](../../../apps/app/src/components/thread/ThreadUnarchiveButton.tsx) | `Button (default size) h-7 text-xs on the secondary branch (16)` | `h-7` repeats the default size; drop it and `text-xs`. The `size-6` icon branch is icon-buttons. |
| [apps/app/src/components/promptbox/banner/MobileArchiveReadinessRow.tsx](../../../apps/app/src/components/promptbox/banner/MobileArchiveReadinessRow.tsx) | `Button size="xs" min-h-9 (151, 162)` | `xs` is already 36 px on touch; `min-h-9` also makes it 36 px with a mouse. Drop it if the row only shows on touch; otherwise ask. |
| [apps/app/src/components/pickers/BranchPicker.tsx](../../../apps/app/src/components/pickers/BranchPicker.tsx) | `Button size="sm" h-8, the default trigger (382)` | A field-like trigger: `size="default"` (28 / 36), or ask if it must line up with a 32 px row. The `minimal` trigger (`h-5`) is a text-sized link and stays. |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | `Input h-8 (1697)` |  |
| [apps/app/src/components/plugin/PluginSettings.tsx](../../../apps/app/src/components/plugin/PluginSettings.tsx) | `Input h-7 text-xs (271, 318)` |  |
| [apps/app/src/components/settings/GeneralSettingsPage.tsx](../../../apps/app/src/components/settings/GeneralSettingsPage.tsx) | `Input h-8 text-xs (146)` | Keep `font-mono`; drop `pointer-coarse:text-base`, which `Input` sets. |
| [apps/app/src/components/sharing/ContinueInOwnChatBar.tsx](../../../apps/app/src/components/sharing/ContinueInOwnChatBar.tsx) | `Input h-8 text-xs (319)` |  |
| [plugins/tasks/views/manage/manage-panel.tsx](../../../plugins/tasks/views/manage/manage-panel.tsx) | `Input h-7 text-xs (89, 660)` |  |
| [plugins/tasks/views/manage/new-project-dialog.tsx](../../../plugins/tasks/views/manage/new-project-dialog.tsx) | `Input h-8 (195, 214); Input h-7 text-xs (268)` |  |
| [plugins/tasks/views/manage/preset-dialog.tsx](../../../plugins/tasks/views/manage/preset-dialog.tsx) | `Input h-8 (207, 277)` |  |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | `Input h-8 text-xs, bookmark title and URL (1498, 1504)` |  |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | `Input h-8 text-xs, GitHub username (1758)` | The filter Input at 1662 is search-fields. |
| [plugins/automations/src/bot-access-review.tsx](../../../plugins/automations/src/bot-access-review.tsx) | `Input min-h-11 (607, 767, 1158, 1189)` |  |
| [plugins/automations/src/connector-fields.tsx](../../../plugins/automations/src/connector-fields.tsx) | `Input min-h-11 (248, 309)` |  |
| [plugins/automations/src/webhook-fields.tsx](../../../plugins/automations/src/webhook-fields.tsx) | `Input min-h-11 (110, 120, 134, 144, 158, 170, 333, 344)` |  |
| [plugins/chat-importer/src/ui/ChatImportPanel.tsx](../../../plugins/chat-importer/src/ui/ChatImportPanel.tsx) | `Input h-8 (463)` |  |
| [plugins/git/GitChangesTray.tsx](../../../plugins/git/GitChangesTray.tsx) | `Button size="sm" h-7 text-xs (176, 187, 216)` |  |
| [plugins/provider-usage/app.tsx](../../../plugins/provider-usage/app.tsx) | `Button size="xs" h-5 (305); Button size="sm" h-6, the machine picker trigger (507)` |  |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | `Input h-8 (2215)` |  |
| [plugins/tasks/views/detail/rail.tsx](../../../plugins/tasks/views/detail/rail.tsx) | `Button size="sm" h-7 (523, 535)` |  |
| [plugins/tasks/views/detail/threads.tsx](../../../plugins/tasks/views/detail/threads.tsx) | `Button size="sm" h-7 (312, 358, 381)` |  |
| [plugins/tasks/views/manage/manage-panel.tsx](../../../plugins/tasks/views/manage/manage-panel.tsx) | `Button size="sm" h-7 (102, 112, 498, 674, 683)` |  |
| [plugins/tasks/views/manage/new-project-dialog.tsx](../../../plugins/tasks/views/manage/new-project-dialog.tsx) | `Button size="sm" h-7 (281)` |  |
| [plugins/workflows/src/app.tsx](../../../plugins/workflows/src/app.tsx) | `Button size="sm" h-7 text-xs (1149)` |  |
| [standalone-plugins/canvas/components/item-share.tsx](../../../standalone-plugins/canvas/components/item-share.tsx) | `Button size="xs" h-6 (560)` |  |
| [standalone-plugins/pursue/app.tsx](../../../standalone-plugins/pursue/app.tsx) | `Button size="sm" h-7 (126)` |  |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | `Button size="sm" h-7 text-xs (494); Button h-8 (773); Button size="sm" h-8 (934, 1394); Button size="sm" h-6 text-xs (1148)` |  |
| [standalone-plugins/workspace-github/components/item-actions.tsx](../../../standalone-plugins/workspace-github/components/item-actions.tsx) | `Button size="sm" h-8 (242, 258)` |  |

<!-- inventory:end -->

## Open questions

- `Button size="sm"` and `icon-sm` stop at 32 px on touch (`button.tsx:26`, `:29`), under the 36 px minimum on [Touch](../foundations/touch.md#rules); `plugins/tasks/views/work/header.tsx:94` works around it with local constants. **Until decided:** use `sm` and `icon-sm` as they are; where a target must reach 36 px on touch, use `size="xs"`, `default` or `icon` as [recipe B](#b-local-copies-of-the-constants) does for the Tasks header, and never add a `pointer-coarse:` height by hand.
- `Button size="sm"` with `h-7 text-xs` (28 px, 12 px text) appears 21 times and with `h-7` alone 15 more; the ladder has no 28 px button with 12 px text (`button.tsx:22`). **Until decided:** make them `size="default"` as recipe D says, the same default the [Button page](../components/button.md#open-questions) gives.
- The sidebar header buttons (`apps/app/src/components/sidebar/SidebarListHeader.tsx` 63, 183, 378) are 30 px with a mouse (`size-[30px]`, `h-[30px]`) and 36 px on touch; no step is 30 px. **Until decided:** leave the three as they are; do not move them to a 28 px step.
