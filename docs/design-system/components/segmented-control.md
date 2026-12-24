# Segmented control

Switch between two to five views or modes.

| | |
| --- | --- |
| Family | Pickers |
| Modules | `segmented-control` |
| App import | `import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";` |
| Plugin import | `import { SegmentedControl } from "@/components/ui/segmented-control";` Standalone plugins install [`packages/plugin-registry/r/segmented-control.json`](../../../packages/plugin-registry/r/segmented-control.json) (needs `@omnyo/focus-ring`, `@omnyo/icon`, `@omnyo/motion`, `@omnyo/utils`). Standalone plugins inside this repo list `@omnyo/shared-ui` as a workspace dependency and import `@omnyo/shared-ui/segmented-control` like the app. |
| Source | [`segmented-control.tsx`](../../../packages/shared-ui/src/components/ui/segmented-control.tsx). [`tabs.tsx`](../../../packages/shared-ui/src/components/ui/tabs.tsx) reuses its track and segment classes. |
| Catalog | Components → Segmented control (`components--segmented-control--overview`), example [`segmented-control.tsx`](../../../apps/app/.ladle/catalog/examples/segmented-control.tsx), page [`segmented-control.stories.tsx`](../../../apps/app/src/components/ui/segmented-control.stories.tsx) |
| Tests | [`segmented-control.test.tsx`](../../../apps/app/src/components/ui/segmented-control.test.tsx) (the `sm` heights, `data-on-fill`, Right skipping a disabled segment and moving selection and focus; Tabs sharing the sizes; the same file also checks Switch, Checkbox, Radio, menu-check and small Select trigger classes). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts). |

## Use it for

- Switching between two to five views or modes of the same content, such as Preview and Source ([`FilePreview.tsx:911`](../../../apps/app/src/components/secondary-panel/FilePreview.tsx), [`GitDiffToolbar.tsx:419`](../../../apps/app/src/components/secondary-panel/GitDiffToolbar.tsx)).
- A setting that must always have one answer and applies at once ([`LinkOpenBehaviorSetting.tsx:34`](../../../apps/app/src/components/settings/LinkOpenBehaviorSetting.tsx), [`TeamSettingsPage.tsx:1085`](../../../apps/app/src/components/settings/TeamSettingsPage.tsx)).
- A full-width mode switch at the top of a side panel ([`ThreadDetailInspectorBody.tsx:113`](../../../apps/app/src/views/thread-detail/ThreadDetailInspectorBody.tsx), with `fullWidth`).

## Use something else when

- It moves between sections of a page, with panels that keep their own content: [Tabs](tabs.md).
- It moves between pages or routes, or each choice shows a count: [Navigation strip](navigation-strip.md).
- The choice is part of a form and saved later: [Radio group](radio-group.md).
- Each option can be on or off on its own: [Toggle group](toggle-group.md), or a [Button](button.md) with `aria-pressed`.
- There are more than five options, or the labels are long: [Select](select.md).
- It turns one thing on or off: [Switch](switch.md).

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `SegmentedControl` | Component (generic over `Value extends string`) | The control. Not a `forwardRef`. |
| `SegmentedControlOption<Value>` | Type | One segment. See below. |
| `SEGMENTED_TRACK_CLASS` | Class string | `relative isolate grid auto-cols-fr grid-flow-col items-stretch rounded-lg bg-surface-recessed p-0.5`. Shared with `TabsList`. |
| `SEGMENTED_SEGMENT_BASE_CLASS` | Class string | `flex min-w-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-normal pointer-coarse:font-medium disabled:opacity-50`, icons 14 px. Shared with `TabsTrigger`. |
| `SEGMENTED_INDICATOR_BASE_CLASS` | Class string | `pointer-events-none absolute bg-state-active` plus the slide transition. Not used by any component. |
| `SEGMENTED_SEGMENT_CLASS` | Class string | `relative aria-pressed:bg-transparent aria-pressed:hover:bg-transparent`. Not used by any component. |
| `segmentedIndicatorClass` | Function | `({ geometry, secondSelected, secondOffset }) => string`. Joins `SEGMENTED_INDICATOR_BASE_CLASS` with geometry for a two-segment indicator. Not used by any component. |

## Props

`SegmentedControl` takes only these props. There is no `ref`, `id`, `disabled` or `aria-*` pass-through on the group.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `value` | `Value` | required | The selected option's `value`. Controlled only. |
| `onValueChange` | `(value: Value) => void` | required | Called on a click (also on the selected segment) and on every arrow, Home or End key. |
| `options` | `readonly SegmentedControlOption<Value>[]` | required | Two to five segments, in order. `value` is the React key, so values must be unique. |
| `ariaLabel` | `string` | required | Names the group (`aria-label` on the `radiogroup`). |
| `size` | `"sm" \| "default"` | `"default"` | Height and text size. See [Variants and sizes](#variants-and-sizes). |
| `fullWidth` | `boolean` | `false` | `true` fills the container (`w-full`). `false` fits the content (`w-fit`). |
| `className` | `string` | none | Merged onto the track. For margins and `shrink-0`. |

`SegmentedControlOption<Value>`:

| Field | Type | Default | Effect |
| --- | --- | --- | --- |
| `value` | `Value` | required | The value reported by `onValueChange`. |
| `label` | `ReactNode` | required | A string is cut with an ellipsis if it overflows; other nodes render as is. |
| `icon` | `IconName` | none | A 14 px icon before the label, hidden from screen readers. |
| `ariaLabel` | `string` | none | The segment's name when `label` is only an icon or is not clear alone. |
| `title` | `string` | none | Native tooltip on the segment. |
| `disabled` | `boolean` | `false` | 50% opacity, cannot be clicked, skipped by arrow keys. |

## Variants and sizes

Every segment gets the same width (`auto-cols-fr`), so the widest label sets the width of all of them. The track has a 2 px inset (`p-0.5`), so a segment is 4 px shorter than the track.

| Size | Track, mouse | Track, any coarse pointer | Segment padding | Text | Where |
| --- | --- | --- | --- | --- | --- |
| `default` | 28 px (`h-7`) | 32 px (`pointer-coarse:h-8`) | `px-3` (12 px) | `text-sm`: 13 px, 15 px on a phone | Settings and page headers |
| `sm` | 24 px (`h-6`) | 28 px (`pointer-coarse:h-7`) | `px-2.5` (10 px) | `text-xs`: 12 px, 14 px on a phone | Toolbars and side panels |

| Part | Look |
| --- | --- |
| Track | `rounded-lg` (8 px), `bg-surface-recessed`, `data-on-fill` so muted text is darkened for the fill |
| Indicator | `rounded-md` (6 px), `bg-surface-thumb`, `shadow-control`, one segment wide, behind the selected segment |
| Segment | `rounded-md`, `font-normal`; `font-medium` on any coarse pointer; icon and label 6 px apart (`gap-1.5`) |

## States

| State | How it looks | What drives it |
| --- | --- | --- |
| Selected | Raised indicator behind it, text `--foreground` | `value` |
| Not selected | Text `--muted-foreground` (on-fill mix) | |
| Hover (not selected) | Text turns `--foreground` over `--motion-duration-fast` | Pointer |
| Change | The indicator slides to the new segment over `--motion-duration-toggle` (140 ms) on `--motion-ease-smooth`. It snaps into place with Reduce Motion. | `value` changes |
| Focus | 2 px outline in `--ring` at 80%, inset 2 px inside the selected segment, only for keyboard focus | `:focus-visible` (`INSET_FOCUS_RING_CLASS`) |
| Disabled segment | 50% opacity, cannot be clicked or reached with arrows. If the selected segment is disabled, Tab cannot reach the control at all, because it is the only segment with `tabIndex={0}`. | `disabled` on the option |
| Unknown value | The first segment shows as selected, and Tab reaches it | `value` not in `options` |
| Increased contrast | The indicator gets a 1 px `--input` outline | `prefers-contrast: more` |
| Forced colours | The indicator is `Highlight` and the selected label `HighlightText` | `forced-colors: active` |
| Long labels | Labels never wrap. One long label widens every segment. In a space that is too narrow the columns shrink (`minmax(0, 1fr)`, `min-w-0`): a string label is cut with an ellipsis, while an icon (`shrink-0`) or a non-string label can spill into the next segment. | |

There is no disabled state for the whole control, and no error or busy state. To disable the control, set `disabled` on every option.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | Moves to the selected segment only (roving `tabIndex`). The focus ring shows only for keys. |
| Right or Down | Selects the segment after the selected one and moves focus to it, wrapping from the last to the first. Disabled segments are skipped. The arrows count from the selected segment, not the focused one. |
| Left or Up | Selects the previous segment, wrapping from the first to the last. |
| Home, End | Select the first or last enabled segment. |
| Space or Return | Native button click: calls `onValueChange` with the focused segment's value. |

- The track is `role="radiogroup"` named by `ariaLabel`. Each segment is a `<button role="radio">` with `aria-checked`, named by its label or `ariaLabel`.
- Selection follows focus: arrow keys change the value at once. Use it only where every change is cheap to show.

## Touch and phones

- Any coarse pointer adds 4 px of height (32 px `default`, 28 px `sm`) and medium weight. Text grows on phones with the theme.
- Several callers raise it further to 40 px with `className="pointer-coarse:h-10"` or `max-md:pointer-coarse:h-10` (see open questions).
- The React Native app has its own: [`SegmentedChoice.ios.tsx`](../../../apps/mobile/src/screens/settings/SegmentedChoice.ios.tsx) uses the native `SegmentedControl` from `@expo/ui` with a selection haptic; [`SegmentedChoice.tsx`](../../../apps/mobile/src/screens/settings/SegmentedChoice.tsx) (Android) draws a wrapping row of buttons.

## Rules

- Do keep each label to a word or two, or an icon with `ariaLabel`.
- Do use two to five segments.
- Do pick `size="sm"` in toolbars and side panels and `default` in settings and headers.
- Do use `fullWidth` at the top of a narrow panel so the segments share the width.
- Don't put counts or badges in labels; use [Navigation strip](navigation-strip.md).
- Don't use it for a choice that saves later or that can be empty. Always pass a `value` that is in `options`; any other value shows the first segment as selected (`segmented-control.tsx:83-86`).
- Don't build the track yourself from `SEGMENTED_TRACK_CLASS`; use `SegmentedControl`, or `Tabs` when there are panels.

## Tokens it uses

| Token | Utility | Light | Dark | Use |
| --- | --- | --- | --- | --- |
| `--surface-recessed` | `bg-surface-recessed` | ink 6% over transparent | same | Track |
| `--surface-thumb` | `bg-surface-thumb` | `--canvas` | ink 21% in canvas | Indicator |
| `--shadow-control` | `shadow-control` | `0 1px 1.5px 0` ink 8% | `0 1px 1.5px 0` shadow colour 70% | Indicator |
| `--foreground` | `text-foreground` | `--ink` | `--ink` | Selected and hovered text |
| `--muted-foreground` | `text-muted-foreground` | muted 71% with ink (on fill) | muted 49% with ink (on fill) | Other segments |
| `--ring` | `outline-ring/80` | `--primary` | `--primary` | Focus |
| `--input` | contrast outline | ink 55% in canvas (more contrast) | ink 60% | Indicator edge with increased contrast |
| `--motion-duration-toggle`, `--motion-ease-smooth` | `SEGMENTED_INDICATOR_TRANSITION` | 140 ms | same | Indicator slide |
| `--motion-duration-fast` | `CONTROL_HOVER_TRANSITION` | 150 ms | | Text colour |

See [Color](../foundations/color.md), [Motion](../foundations/motion.md), [Focus](../foundations/focus.md) and [States](../foundations/states.md).

## Hand-written versions to replace

Migration family: [`segmented-controls`](../migration/segmented-controls.md). Recognise one by `aria-pressed=\{[^}]*===` or `role="radiogroup"` on a row of buttons, often on a recessed track (`bg-(surface-recessed|muted) p-0\.5`) or a plugin CSS class ending in `segmented`, `toggle` or `segment`.

| Where | What it is | Note |
| --- | --- | --- |
| [`standalone-plugins/glance/components/page.tsx:119`](../../../standalone-plugins/glance/components/page.tsx) | `role="group"` of `aria-pressed` buttons | |
| [`standalone-plugins/workdesk/views.tsx:1188`](../../../standalone-plugins/workdesk/views.tsx) | `.wd-segmented` | |
| [`standalone-plugins/canvas/components/project.tsx:2497`](../../../standalone-plugins/canvas/components/project.tsx) | `.cnv-project-segmented`, "Canvas display" | |
| [`standalone-plugins/canvas/components/editor.tsx:312`](../../../standalone-plugins/canvas/components/editor.tsx) | `.cnv-segmented` radiogroup, "Island surface" | |
| [`standalone-plugins/chat-topics/app.tsx:597`](../../../standalone-plugins/chat-topics/app.tsx) | `ViewToggle` with `.ct-toggle` | |
| [`standalone-plugins/chat-groups/app.tsx:141`](../../../standalone-plugins/chat-groups/app.tsx) | `role="group"` view switch | |
| [`standalone-plugins/workspace-github/components/workbench.tsx:554`](../../../standalone-plugins/workspace-github/components/workbench.tsx) | `role="group"` view switch | |
| [`standalone-plugins/skill-discovery/pack-explorer.tsx:775`](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | `.sd-dest-segment` radiogroup, "Install destination" | |
| [`standalone-plugins/skill-discovery/skill-inspector.tsx:284`](../../../standalone-plugins/skill-discovery/skill-inspector.tsx) | `.sd-tabs`, "Skill views" | Tabs may fit if each view is a panel |
| [`plugins/prompt-library/app.tsx:952`](../../../plugins/prompt-library/app.tsx) | `role="radiogroup"` | |
| [`plugins/plugin-api-docs/src/product-map.tsx:1261`](../../../plugins/plugin-api-docs/src/product-map.tsx) | Desktop / mobile `aria-pressed` pair | |
| [`apps/app/src/components/secondary-panel/NewTabContentSearch.tsx:145`](../../../apps/app/src/components/secondary-panel/NewTabContentSearch.tsx) | `role="group"` in the app | |
| [`plugins/browser-automation/visual-controls.tsx:216`](../../../plugins/browser-automation/visual-controls.tsx) | Preset buttons | The preset can be none, which a segmented control cannot show |
| [`plugins/storage-retention/managed-panel.tsx:357`](../../../plugins/storage-retention/managed-panel.tsx) | Choice in a draft that is saved later | [Radio group](radio-group.md) may fit better |
| [`plugins/team-chat/app/ChatSidebar.tsx:1341`](../../../plugins/team-chat/app/ChatSidebar.tsx) | `flex gap-2` buttons with no `aria-pressed` | |
| [`apps/app/src/components/pickers/ModelReasoningMenu.tsx:94`](../../../apps/app/src/components/pickers/ModelReasoningMenu.tsx) | A `ToggleGroup type="single"` per agent option section, restyled as a recessed track (`FAVORITE_SEGMENTS_CLASS_NAME`: `rounded-lg bg-muted p-0.5`), a radiogroup named by the section label ("Search depth" in its test) | |
| [`standalone-plugins/stats/app.tsx:404`](../../../standalone-plugins/stats/app.tsx) | `<nav>` that routes between views | [Navigation strip](navigation-strip.md) may fit better |
| [`standalone-plugins/sentry/src/ui/view.tsx:400`](../../../standalone-plugins/sentry/src/ui/view.tsx) | `<nav>` with counts | Navigation strip |
| [`standalone-plugins/workspace-github/components/repository-settings.tsx:191`](../../../standalone-plugins/workspace-github/components/repository-settings.tsx) | Filter pills with counts | Navigation strip or Toggle group |

Shared `SegmentedControl`s resized with `className`: [`FilePreview.tsx:917`](../../../apps/app/src/components/secondary-panel/FilePreview.tsx) (`max-md:pointer-coarse:h-10`) and six in [`plugins/tasks/views/work/header.tsx`](../../../plugins/tasks/views/work/header.tsx) (`COARSE_SEGMENT_CLASS = "pointer-coarse:h-10"` at line 99, used at 388, 414, 427, 443, 456 and 661).

Leave these alone: the six status filters with counts in [`NeedsYouPage.tsx:292`](../../../apps/app/src/views/NeedsYouPage.tsx); `ModelFavoritesBar`; colour swatch pickers in [`plugins/tasks/views/manage/shared.tsx:54`](../../../plugins/tasks/views/manage/shared.tsx) and [`standalone-plugins/canvas/components/editor.tsx:294`](../../../standalone-plugins/canvas/components/editor.tsx); the option-card radiogroups in `MachineSettingsView` and `DecisionView`; the tablist in `plugins/automations/bot-home.tsx`.

## Example

```tsx
import { useState } from "react";
import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";

type View = "preview" | "source" | "history";

export function FileView() {
  const [view, setView] = useState<View>("preview");

  return (
    <SegmentedControl
      ariaLabel="File view"
      value={view}
      onValueChange={setView}
      options={[
        { value: "preview", label: "Preview" },
        { value: "source", label: "Source" },
        { value: "history", label: "History" },
      ]}
    />
  );
}
```

In a plugin, import from `@/components/ui/segmented-control`.

## Open questions

- **Owner:** `SEGMENTED_INDICATOR_BASE_CLASS`, `SEGMENTED_SEGMENT_CLASS` and `segmentedIndicatorClass` are exported but used nowhere, and the first draws `bg-state-active` while the real indicator is `bg-surface-thumb` with `shadow-control` (`segmented-control.tsx:21-43`, `:155`). Remove the three, or fix the first to match? **Until decided:** do not use them; use `SegmentedControl`, or `Tabs` when there are panels.
- Seven call sites raise the touch height to 40 px with `className` (`plugins/tasks/views/work/header.tsx:99`, used six times; `apps/app/src/components/secondary-panel/FilePreview.tsx:917`), while the component stops at 32 px. **Until decided:** leave those seven, and pass no height in new code.
- A click on the selected segment calls `onValueChange` with the same value (`segmented-control.tsx:174`), so a caller that saves on change saves again. **Until decided:** when `onValueChange` saves, return early if the value equals the current one.
