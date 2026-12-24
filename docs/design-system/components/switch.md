# Switch

Turn one setting on or off, applied at once.

| | |
| --- | --- |
| Family | Fields |
| Modules | `switch` |
| App import | `import { Switch } from "@omnyo/shared-ui/switch";` |
| Plugin import | `import { Switch } from "@/components/ui/switch";` Standalone plugins install [`packages/plugin-registry/r/switch.json`](../../../packages/plugin-registry/r/switch.json) (needs `@omnyo/focus-ring`, `@omnyo/utils`). Standalone plugins inside this repo list `@omnyo/shared-ui` as a workspace dependency and import `@omnyo/shared-ui/switch` like the app. |
| Source | [`switch.tsx`](../../../packages/shared-ui/src/components/ui/switch.tsx) |
| Catalog | Components → Switch (`components--switch--overview`), example [`switch.tsx`](../../../apps/app/.ladle/catalog/examples/switch.tsx), page [`switch.stories.tsx`](../../../apps/app/src/components/ui/switch.stories.tsx) |
| Tests | No test file of its own. [`segmented-control.test.tsx`](../../../apps/app/src/components/ui/segmented-control.test.tsx) ("uses system accent controls without changing the adopted switch geometry") checks the accent fill and the 38 × 22 px default size. Consumer test: [`SplitDimmingSetting.test.tsx`](../../../apps/app/src/components/settings/SplitDimmingSetting.test.tsx). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts). |

## Use it for

- One setting that is on or off and takes effect the moment it is flipped (Dim inactive splits, Keep awake).
- A setting in a list of settings, with its explanation beside it.
- A small on/off inside a chip or menu row, such as Keep full history in the compact-before-send chip ([`CompactBeforeSendChip.tsx`](../../../apps/app/src/components/promptbox/CompactBeforeSendChip.tsx)).

## Use something else when

- The option waits for a Save button: [Checkbox](checkbox.md).
- It is one choice out of several: [Radio group](radio-group.md), or [Segmented control](segmented-control.md) for two to five views.
- It runs an action, such as Restart: [Button](button.md).
- Several related options sit side by side and each turns on or off: [Toggle group](toggle-group.md).
- It is a pill or icon button that stays pressed: [Button](button.md) with `aria-pressed` (the `toggle` module is unused stock, see [modules](../modules.md)).

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `Switch` | Component (`forwardRef` to `HTMLButtonElement`) | A `<button role="switch">` with a track and a sliding thumb. Its props type is not exported. |

## Props

`Switch` renders a native `<button>`. Every button attribute passes through (`ComponentPropsWithoutRef<"button">`: `id`, `title`, `aria-label`, `aria-labelledby`, `aria-describedby`, `tabIndex`, `onMouseDown`, `data-*`, and the rest), and `ref` reaches the button. The type leaves out `onChange` and `role`. The component always sets `type="button"`, `role="switch"`, `aria-checked` and `data-state` after your props, so passing them does nothing.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `checked` | `boolean` | required | Whether it is on. The switch is controlled only; there is no `defaultChecked`. Sets `aria-checked` and `data-state="checked" \| "unchecked"` on the button and the thumb. |
| `onCheckedChange` | `(checked: boolean) => void` | none | Called with `!checked` on every click, after your `onClick`. |
| `onClick` | `MouseEventHandler<HTMLButtonElement>` | none | Runs first. Call `event.preventDefault()` to stop `onCheckedChange`. |
| `asChild` | `boolean` | `false` | Give one existing button the switch role and checked state. The button keeps its label and hit area. Place `SwitchIndicator` inside it with the same `checked` value for a visual track. |
| `size` | `"sm" \| "default"` | `"sm"` | Small fits a row of settings. `default` suits a switch that stands alone. |
| `disabled` | `boolean` | none | Native `disabled`: no focus, no click, 50% opacity. |
| `className` | `string` | none | Merged last with `cn`. For placement only, see [Rules](#rules). |

`name` and `value` pass through but a `type="button"` never submits them with a form. Read `checked` from your own state.

## Variants and sizes

There is one look. Size changes only the track and thumb. Neither grows on touch; the hit area does.

| Size | Track | Thumb | Thumb travel | Mouse hit area | Touch hit area |
| --- | --- | --- | --- | --- | --- |
| `sm` (default) | 28 × 16 px (`w-7 h-4`) | 12 px (`size-3`) | 12 px (`translate-x-3`) | 28 × 16 px | 36 × 36 px |
| `default` | 38 × 22 px (`w-[38px] h-[22px]`) | 18 px (`size-[18px]`) | 16 px (`translate-x-4`) | 38 × 22 px | 46 × 42 px |

- The track is `rounded-full` with 2 px padding (`p-[2px]`). The thumb is `rounded-full`.
- The touch hit area is an `::after` box: `after:-inset-0` on a mouse, `pointer-coarse:after:-inset-y-2.5 pointer-coarse:after:-inset-x-1` (10 px above and below, 4 px each side) on touch.
- Off: track `bg-input`. On: track `bg-(--system-accent)`.
- Thumb: `bg-white` with a literal shadow `0 1px 1px rgb(0 0 0/0.12), 0 1px 3px rgb(0 0 0/0.18), 0 0 0 0.5px rgb(0 0 0/0.06)`. It is white in dark mode too.
- The switch has no text, so no type size.

## States

| State | How it looks | What drives it |
| --- | --- | --- |
| Off | `--input` track, thumb at the start | `checked={false}` |
| On | `--system-accent` track, thumb at the end | `checked={true}` |
| Hover | No change | None. The catalog says a switch has no hover style. |
| Pressed | No change | None |
| Focus | 2 px outline in `--ring` at 80%, 2 px outside (`FOCUS_RING_CLASS`), only for keyboard focus | `:focus-visible` |
| Disabled | 50% opacity, `cursor-not-allowed` on web, the arrow cursor in the desktop app ([`platform-behavior.css`](../../../apps/app/src/platform-behavior.css)). A `Label` placed after it as a sibling drops to 70% (`peer-disabled:opacity-70`). | `disabled` |
| Busy | No state of its own. Callers pass `disabled` while saving and say so in text, as [`storage-retention/app.tsx`](../../../plugins/storage-retention/app.tsx) does with `disabled={savingSetting}`. | Your state |
| Error | None. Show the error in text next to the row. | Your state |
| Inactive window | The accent fill greys to ink 60% | `html[data-window-focused="false"]` in `theme.css` |
| Increased contrast | A 1 px `--input` outline inside the edge while not focused, and the off track darkens because `--input` rises to ink 55% (light) or 60% (dark) | `prefers-contrast: more` in `theme.css` |
| Forced colours | On: `Highlight` track and `HighlightText` thumb. Off: `CanvasText` thumb. A 1 px `CanvasText` outline while not focused. | `forced-colors: active` in `theme.css` |

The track and thumb change together over `--motion-duration-toggle` (140 ms). `TOGGLE_COLOR_TRANSITION` fades the track on `--motion-ease-standard`. `TOGGLE_THUMB_TRANSITION` moves the thumb on `--motion-ease-snappy`. Reduce Motion snaps the thumb into place and keeps the track fade.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | Moves to the switch. |
| Space or Return | Flips it (the native button click). |

- Role `switch` with `aria-checked`, so a screen reader says on or off.
- Name it with a visible label. Three ways work, all seen in the code:
  - `Label htmlFor` pointing at the switch `id` (the catalog example).
  - A wrapping `<label>` with the text inside it ([`PromptBoxActionsMenu.tsx`](../../../apps/app/src/components/promptbox/PromptBoxActionsMenu.tsx), [`plugins/memory/app.tsx`](../../../plugins/memory/app.tsx)). Clicking the text flips the switch.
  - `aria-label` only when no visible text names it, such as a settings row whose title sits in another element ([`SplitDimmingSetting.tsx`](../../../apps/app/src/components/settings/SplitDimmingSetting.tsx)).
- Point `aria-describedby` at the explanation line under the label.

## Touch and phones

- The track and thumb keep their size. The hit area grows on any coarse pointer (`pointer-coarse`, any width): 36 × 36 px for `sm`, 46 × 42 px for `default`. The grown area is an `::after` box, so it overlaps neighbours rather than pushing them; leave room around the switch.
- The React Native app has its own [`Switch`](../../../apps/mobile/src/ui/Switch.tsx) with the same `checked` and `onCheckedChange` props. It wraps the native switch: on iOS it keeps the system colours unless a non-default palette sets the on track to `tokens.primary`; on Android the track is `tokens.muted` and `tokens.foreground` and the thumb `tokens.background`.

## Rules

- Do apply the change in `onCheckedChange`. A switch that waits for Save is a checkbox.
- Do put the switch at the end of its row and let the label wrap. The button is `shrink-0` and never shrinks.
- Do name every switch (see above).
- Don't change its height, width, colour or radius with `className`. Pick `size`.
- Don't add hover or pressed styles.
- `className` may place it: margins and alignment such as `mr-[13px]` ([`PluginSettings.tsx`](../../../apps/app/src/components/plugin/PluginSettings.tsx)) or `mt-0.5`. A decorative copy in an illustration may take `pointer-events-none` with `aria-hidden` and `tabIndex={-1}` ([`plugin-api-docs/src/wireframes.tsx`](../../../plugins/plugin-api-docs/src/wireframes.tsx), which also uses `mt-0.5`).
- Don't put `role="switch"` on any other element. If it looks like a pill, it is a pressed button.

## Tokens it uses

| Token | Utility | Light | Dark | Use |
| --- | --- | --- | --- | --- |
| `--input` | `bg-input` | ink 46% in canvas | ink 50% in canvas | Off track, and the increased-contrast outline. Increased contrast raises it to 55% (light) and 60% (dark). |
| `--system-accent` | `bg-(--system-accent)` | `--primary` | ink 50% in canvas | On track. The macOS accent colour replaces it (`html[data-system-accent]`); an inactive window turns it to ink 60% in canvas. |
| `--ring` | `outline-ring/80` | `--primary` | `--primary` | Focus outline. The macOS accent replaces it; forced colours use `Highlight`. |
| `--motion-duration-toggle` | `duration-(--motion-duration-toggle)` | 140 ms | 140 ms | Track fade and thumb travel |
| `--motion-ease-snappy` | `ease-(--motion-ease-snappy)` | SwiftUI `.snappy` spring | same | Thumb travel |

Literals with no token: the thumb's `bg-white` and its shadow (`switch.tsx:55`). The Slider thumb repeats both (`slider.tsx:37`), so change them together in one commit. See [Color](../foundations/color.md), [Focus](../foundations/focus.md), [Motion](../foundations/motion.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

Migration family: [`switches`](../migration/switches.md). Recognise one by `role="switch"` anywhere outside `switch.tsx`, or a CSS class with `switch` in its name that draws a track and thumb.

| Where | What it is | Move to |
| --- | --- | --- |
| [`standalone-plugins/canvas/components/mode-toggle.tsx:28`](../../../standalone-plugins/canvas/components/mode-toggle.tsx) | A local `Switch` function: one `<button role="switch">` that wraps an icon, the label, a caption and a hand-drawn track (`.cnv-switch`, `.cnv-switch-track`, `.cnv-switch-thumb` in [`canvas/app.css:845`](../../../standalone-plugins/canvas/app.css)). It has a `pending` look and an error caption. | A row with the label, the caption as `aria-describedby`, and `Switch`. Keep the caption text for pending and error. |
| [`standalone-plugins/sentry/src/ui/policy-control.tsx:30`](../../../standalone-plugins/sentry/src/ui/policy-control.tsx) | Auto solve: `<button className="sentry-switch" role="switch" aria-busy>` with a `<span>` thumb styled in [`sentry/src/ui/style.css:513`](../../../standalone-plugins/sentry/src/ui/style.css). | `Switch` with `aria-label`, `disabled={busy}`; keep the Saving… line. |
| [`standalone-plugins/workspace-github/components/repository-settings.tsx:266`](../../../standalone-plugins/workspace-github/components/repository-settings.tsx) | Each repository row is a `Button` with `role="switch"`; the track is drawn inline (`h-5 w-9 rounded-full`, thumb `h-4 w-4 … translate-x-4`, `duration-250`, `bg-primary`). | A row with the repository text and `Switch` (`aria-label={`Include ${repo.repo}`}`); the row itself stops being a button. |

Leave alone:

- [`plugins/tasks/views/activity/task-activity.tsx:651`](../../../plugins/tasks/views/activity/task-activity.tsx): "Notify agent" is a `Button` pill with `role="switch"`. A pill is a pressed button, so it becomes a toggle button: drop `role="switch"` and `aria-checked` and pass `aria-pressed={on}`. Its tests query `getByRole("switch", …)` (`task-activity.test.tsx:222`, `:242`, `:265`, `:279`); change them to `getByRole("button", …)` and check `aria-pressed`.
- [`standalone-plugins/chat-topics/components/task-manager.tsx:191`](../../../standalone-plugins/chat-topics/components/task-manager.tsx): the Task Manager icon toggle (`.ct-task-toggle`) also opens an overview on hover and long press.
- The decorative switches in [`plugin-api-docs/src/wireframes.tsx`](../../../plugins/plugin-api-docs/src/wireframes.tsx) already use `Switch`.

## Example

```tsx
import { useId, useState } from "react";
import { Label } from "@omnyo/shared-ui/label";
import { Switch } from "@omnyo/shared-ui/switch";

export function DimSplitsSetting() {
  const id = useId();
  const [dims, setDims] = useState(true);

  return (
    <div className="flex items-start justify-between gap-4">
      <Label htmlFor={id}>Dim inactive splits</Label>
      <Switch id={id} checked={dims} onCheckedChange={setDims} />
    </div>
  );
}
```

In a plugin, import from `@/components/ui/label` and `@/components/ui/switch`.

## Open questions

- DESIGN.md (Motion, Roles, "Small control state") says the thumb "settles on `smooth`" under Reduce Motion, but `switch.tsx:55` has `motion-reduce:transition-none`, so the thumb jumps. **Until decided:** leave the switch as it is and add no motion classes of your own.
- The `peer-disabled` dimming in `Label` (`label.tsx:13`) works only when the `Label` comes after the `Switch` as a sibling, while the catalog example and the Rules put the label first, so a disabled switch leaves its label at full strength. **Until decided:** keep the label before the switch, and say why it is off in the row's description.
