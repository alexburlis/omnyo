# Slider

Set a value by feel, in a range.

| | |
| --- | --- |
| Family | Fields |
| Modules | `slider` |
| App import | `import { Slider } from "@omnyo/shared-ui/slider";` |
| Plugin import | `import { Slider } from "@/components/ui/slider";` Standalone plugins install [`packages/plugin-registry/r/slider.json`](../../../packages/plugin-registry/r/slider.json) (needs `@radix-ui/react-slider`, `@omnyo/focus-ring`, `@omnyo/utils`). Standalone plugins inside this repo list `@omnyo/shared-ui` as a workspace dependency and import `@omnyo/shared-ui/slider` like the app. |
| Source | [`slider.tsx`](../../../packages/shared-ui/src/components/ui/slider.tsx), built on Radix Slider 1.4.3 (`@radix-ui/react-slider`) |
| Catalog | Components → Slider (`components--slider--overview`), example [`slider.tsx`](../../../apps/app/.ladle/catalog/examples/slider.tsx), page [`slider.stories.tsx`](../../../apps/app/src/components/ui/slider.stories.tsx) |
| Tests | [`slider.test.tsx`](../../../apps/app/src/components/ui/slider.test.tsx) (the thumb takes its name from `aria-labelledby` and keeps `aria-valuetext`). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts). |

## Use it for

- A number in a range where close enough is fine, such as a width or a volume.
- A setting where seeing the result while dragging helps. The app's one use is Chat width ([`ChatWidthSetting.tsx`](../../../apps/app/src/components/settings/ChatWidthSetting.tsx)).

## Use something else when

- The number must be exact: [Text field](text-field.md).
- There are a few named choices: [Segmented control](segmented-control.md) or [Radio group](radio-group.md).
- It shows how far a task is: [Progress](progress.md).
- It turns something on or off: [Switch](switch.md).

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `Slider` | Component (`forwardRef` to the Radix root `<span>`) | A horizontal track with one thumb. Wraps `SliderPrimitive.Root`, `Track`, `Range` and one `Thumb`. |

## Props

`Slider` takes every prop of Radix `Slider.Root` and every `<span>` attribute. `ref` reaches the root span. Three accessibility props are moved from the root to the thumb, because the thumb is the element with `role="slider"`:

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `value` | `number[]` | none | Controlled value. Pass a one-item array; the component draws one thumb (see [Rules](#rules)). |
| `defaultValue` | `number[]` | `[min]` | Uncontrolled start value. |
| `onValueChange` | `(value: number[]) => void` | none | Fires on every step while dragging or pressing keys. |
| `onValueCommit` | `(value: number[]) => void` | none | Fires when a drag ends or a key step lands. Use it to save. |
| `min` | `number` | `0` | Lowest value. |
| `max` | `number` | `100` | Highest value. |
| `step` | `number` | `1` | Step size. Page Up, Page Down and Shift with an arrow move ten steps. |
| `minStepsBetweenThumbs` | `number` | `0` | Radix prop for several thumbs. No effect with one thumb. |
| `disabled` | `boolean` | `false` | Sets `data-disabled`: 50% opacity, `cursor-not-allowed`, thumb ignores the pointer. |
| `orientation` | `"horizontal" \| "vertical"` | `"horizontal"` | Only horizontal is styled (see [Rules](#rules)). |
| `inverted` | `boolean` | `false` | Runs the range from the other end. |
| `dir` | `"ltr" \| "rtl"` | inherited | Reading direction. |
| `name` | `string` | none | Inside a `<form>` (or with `form`), Radix renders a hidden input with this name so the value submits. |
| `form` | `string` | none | Associates the hidden input with a form by id. |
| `aria-label` | `string` | none | Moved to the thumb. Use it when no visible text names the slider. |
| `aria-labelledby` | `string` | none | Moved to the thumb. Point it at the visible name. |
| `aria-valuetext` | `string` | none | Moved to the thumb. The spoken value, with its unit ("900 pixels"). |
| `className` | `string` | none | Merged onto the root. For width and placement only. |

All other `aria-*`, `data-*`, `id` and event props stay on the root span.

## Variants and sizes

There is one look.

| Part | Mouse | Touch (`pointer-coarse`) |
| --- | --- | --- |
| Root | `w-full`, 4 px tall: the track is its only in-flow child. Radix wraps the thumb in an absolutely positioned `<span>`, so the 16 px thumb overhangs the root by 6 px above and below. Leave that room. | at least 36 px tall (`pointer-coarse:min-h-9`) |
| Track | 4 px tall (`h-1`), full width, `rounded-full`, `bg-input` | same |
| Range (the filled part) | `bg-primary` | same |
| Thumb | 16 px circle (`size-4`), 1 px `border-input`, `bg-white`, literal shadow | 24 px (`pointer-coarse:size-6`) |
| Thumb hit area | 24 px (`after:-inset-1`) | 44 px (`pointer-coarse:after:-inset-2.5`) |

The thumb shadow is `0 1px 1px rgb(0 0 0/0.12), 0 1px 3px rgb(0 0 0/0.18), 0 0 0 0.5px rgb(0 0 0/0.06)`, the same literal the Switch thumb uses. The root is `touch-none select-none`, so dragging on it never scrolls the page or selects text.

## States

| State | How it looks | What drives it |
| --- | --- | --- |
| Rest | Grey track, ink range up to the thumb, white thumb | `value` |
| Hover | No change. The catalog says a slider has no hover style. | None |
| Dragging | No change of look; the value follows the pointer | Pointer on the root or thumb |
| Focus | 2 px outline in `--ring` at 80%, 2 px outside the thumb (`FOCUS_RING_CLASS`), only for keyboard focus | `:focus-visible` on the thumb |
| At minimum / maximum | The range is empty / full | `value` equals `min` / `max` |
| Disabled | 50% opacity, `cursor-not-allowed` (arrow cursor in the desktop app), the thumb ignores the pointer | `disabled` (`data-disabled`) |
| Error, busy, read-only | None | Show these in text beside it |
| Forced colours | The thumb (`role="slider"`) gets a 1 px `CanvasText` outline while not focused. Nothing is set for the track or range. | `forced-colors: active` in `theme.css` |

The thumb has `transition-colors` on the Tailwind default (`--motion-duration-fast` on `--motion-ease-standard`). Nothing travels with an animation; the thumb follows the pointer directly.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | Moves to the thumb. |
| Right or Up | Raises the value by one step (Left raises it when `dir="rtl"`). |
| Left or Down | Lowers the value by one step (Right lowers it when `dir="rtl"`). |
| Page Up, Page Down | Raise or lower by ten steps. Shift with an arrow key does the same. |
| Home, End | Go to the minimum or the maximum. |

- The thumb has `role="slider"` with `aria-valuemin`, `aria-valuemax`, `aria-valuenow` and `aria-orientation` from Radix, and `tabIndex={0}` unless disabled. The root gets `aria-disabled` and `data-disabled`.
- Inside a `<form>`, or with `form`, each thumb also renders a hidden `<input style="display:none">` that carries the value.
- Show the name and the current value beside the slider, point `aria-labelledby` at the name, and pass `aria-valuetext` when the number needs a unit. With no visible name, pass `aria-label`.

## Touch and phones

- On any coarse pointer the thumb grows to 24 px with a 44 px hit area, and the root is at least 36 px tall.
- `touch-none` on the root keeps a horizontal drag from scrolling the page. Leave vertical room around it so a scroll gesture can start elsewhere.
- The React Native app has no shared slider.

## Rules

- Do show the current value next to the name in text, as the example does with `tabular-nums text-muted-foreground`.
- Do save in `onValueCommit` if saving is costly; `onValueChange` fires on every step.
- Don't pass two or more values. The component renders one `Thumb`, so a second value draws a range with no thumb to move it.
- Don't pass `orientation="vertical"`. The track is styled `h-1 w-full` and the range `h-full`, which only fit a horizontal slider.
- Don't restyle the track, range or thumb with `className`; it reaches only the root. Width and margins are fine.

## Tokens it uses

| Token | Utility | Light | Dark | Use |
| --- | --- | --- | --- | --- |
| `--input` | `bg-input`, `border-input` | ink 46% in canvas | ink 50% in canvas | Track and thumb border. Increased contrast raises it to 55% (light) and 60% (dark). |
| `--primary` | `bg-primary` | `oklch(0.27 0.014 268)` | `oklch(0.82 0.008 267)` | Filled range |
| `--ring` | `outline-ring/80` | `--primary` | `--primary` | Focus outline. The macOS accent replaces it; forced colours use `Highlight`. |

Literals with no token: the thumb's `bg-white` and its shadow (`slider.tsx:37`). The Switch thumb repeats both (`switch.tsx:55`), so change them together in one commit. See [Color](../foundations/color.md), [Focus](../foundations/focus.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

Migration family: [`other-native-inputs`](../migration/other-native-inputs.md). Recognise one by `type="range"` on an `<input>`, or `role="slider"` outside `slider.tsx`.

| Where | What it is | Move to |
| --- | --- | --- |
| [`standalone-plugins/chime/app.tsx:358`](../../../standalone-plugins/chime/app.tsx) | Master volume: a native `<input type="range" min="0" max="1" step="0.05">` inside a `<label>` whose text shows the percentage. | `Slider` with `min={0} max={1} step={0.05}`, `value={[config.volume]}`, `aria-labelledby` on the label text and `aria-valuetext` such as `"60 percent"`. |

`[role="slider"]` in [`sidebar.tsx:1151`](../../../apps/app/src/components/ui/sidebar.tsx) is a selector for interactive targets, not a slider.

## Example

```tsx
import { useId, useState } from "react";
import { Slider } from "@omnyo/shared-ui/slider";

export function ChatWidth() {
  const id = useId();
  const [width, setWidth] = useState(900);

  return (
    <div className="flex w-full max-w-sm flex-col gap-2">
      <div className="flex items-center justify-between text-sm">
        <span id={id}>Chat width</span>
        <span className="tabular-nums text-muted-foreground">{width} px</span>
      </div>
      <Slider
        aria-labelledby={id}
        aria-valuetext={`${width} pixels`}
        min={600}
        max={1600}
        step={4}
        value={[width]}
        onValueChange={([next]) => setWidth(next ?? width)}
      />
    </div>
  );
}
```

In a plugin, import from `@/components/ui/slider`.

## Open questions

- The range is `bg-primary` (`slider.tsx:30`), while the Switch and Checkbox fill with `--system-accent` when checked, and DESIGN.md gives checked controls the macOS accent. **Until decided:** leave the range on `bg-primary`; do not tint it yourself.
- In forced colours only the thumb gets an outline (`theme.css:1904`); the track and range are background fills, which the system removes. **Until decided:** always show the current value in text beside the slider, as the Rules ask, so the value still reads.
