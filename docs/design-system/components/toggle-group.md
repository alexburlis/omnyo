# Toggle group

Turn related options on or off, side by side.

| | |
| --- | --- |
| Family | Pickers |
| Modules | `toggle-group`, `toggle` |
| App import | `import { ToggleGroup, ToggleGroupItem } from "@omnyo/shared-ui/toggle-group";` |
| Plugin import | `import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";` Standalone plugins install [`packages/plugin-registry/r/toggle-group.json`](../../../packages/plugin-registry/r/toggle-group.json) (needs `@radix-ui/react-toggle-group`, `class-variance-authority`, `@omnyo/toggle`, `@omnyo/utils`). Standalone plugins inside this repo list `@omnyo/shared-ui` as a workspace dependency and import `@omnyo/shared-ui/toggle-group` like the app. |
| Source | [`toggle-group.tsx`](../../../packages/shared-ui/src/components/ui/toggle-group.tsx), built on Radix Toggle Group 1.1.15 (`@radix-ui/react-toggle-group`). The look comes from `toggleVariants` in [`toggle.tsx`](../../../packages/shared-ui/src/components/ui/toggle.tsx). |
| Catalog | Components → Toggle group (`components--toggle-group--overview`), example [`toggle-group.tsx`](../../../apps/app/.ladle/catalog/examples/toggle-group.tsx), page [`toggle-group.stories.tsx`](../../../apps/app/src/components/ui/toggle-group.stories.tsx). `Toggle` on its own is excluded from the catalog (`CATALOG_EXCLUSIONS.toggle`): "Unused shadcn stock, published so that plugins can install it. Prefer Button with aria-pressed." |
| Tests | No test of its own: nothing checks its roles, keys or the rule that the group's `variant` and `size` win, so test the roles and keys at each site you move onto it. The one consumer is covered by [`ModelReasoningPicker.test.tsx`](../../../apps/app/src/components/pickers/ModelReasoningPicker.test.tsx). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts). |

## Use it for

- Options that can each be on or off, side by side, such as what a timeline shows (`type="multiple"`).
- A choice where picking the one that is on again turns it off, leaving none (`type="single"`).
- A row of icon tools where at most one is active and none is allowed.

## Use something else when

- One option must always be chosen: [Segmented control](segmented-control.md).
- It is one setting that is on or off: [Switch](switch.md), or a [Button](button.md) with `aria-pressed` in a toolbar.
- The options are applied when a form is saved: [Checkbox](checkbox.md).
- The options are many or long: [Select](select.md) or a [Dropdown menu](dropdown-menu.md) with checkbox items.

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `ToggleGroup` | Component (`forwardRef` to the root `<div>`) | Radix `ToggleGroup.Root` with a flex row and a context that hands `variant` and `size` to its items. |
| `ToggleGroupItem` | Component (`forwardRef` to `<button>`) | Radix `ToggleGroup.Item` styled with `toggleVariants`. |

For a single pressed button, use `Toggle` from `@omnyo/shared-ui/toggle` or
`@/components/ui/toggle`. Control it with `pressed` and `onPressedChange`.
The group and individual controls use `toggleVariants` from the same module.

## Props

### `ToggleGroup`

Takes every Radix `ToggleGroup.Root` prop and `<div>` attribute.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `type` | `"single" \| "multiple"` | required | Radix throws "Missing prop `type` expected on `ToggleGroup`" without it. `single`: at most one on. `multiple`: any number on. |
| `value` | `string` (single) or `string[]` (multiple) | none | Controlled value. In `single`, `""` means none is on. |
| `defaultValue` | same as `value` | `""` or `[]` | Uncontrolled start value. |
| `onValueChange` | `(value: string) => void` or `(value: string[]) => void` | none | In `single`, pressing the item that is on calls it with `""`. |
| `variant` | `"default" \| "outline"` | `"default"` (from the item) | Look of every item. Wins over an item's own `variant`. |
| `size` | `"sm" \| "default" \| "lg"` | `"default"` (from the item) | Size of every item. Wins over an item's own `size`. |
| `disabled` | `boolean` | `false` | Disables every item. |
| `rovingFocus` | `boolean` | `true` | Tab enters the group once and arrow keys move inside it. `false` makes every item a Tab stop. |
| `loop` | `boolean` | `true` | Arrow keys wrap at the ends. |
| `orientation` | `"horizontal" \| "vertical"` | none (both arrow pairs work) | Limits arrow keys to one axis. It does not change the layout. |
| `dir` | `"ltr" \| "rtl"` | inherited | Reading direction for arrow keys. |
| `aria-label` | `string` | none | Name the group. Always set it. |
| `className` | `string` | none | Merged onto `flex items-center justify-center gap-1`. Add `justify-start` or `flex-wrap` here. |

### `ToggleGroupItem`

Takes every Radix `ToggleGroup.Item` prop and `<button>` attribute. `ref` reaches the button.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `value` | `string` | required | The value added to or removed from the group's value. |
| `disabled` | `boolean` | `false` | 50% opacity, no pointer events, skipped by arrows. |
| `variant` | `"default" \| "outline"` | `"default"` | Used only when the group sets none. |
| `size` | `"sm" \| "default" \| "lg"` | `"default"` | Used only when the group sets none. |
| `aria-label` | `string` | none | Required when the item shows only an icon. |
| `title` | `string` | none | Native tooltip. |
| `className` | `string` | none | Merged last. |

## Variants and sizes

Base classes for every item: `inline-flex items-center justify-center gap-2 rounded-md text-sm font-medium transition-colors`, icons 16 px. `text-sm` is 13 px, 15 px on a phone with a coarse pointer.

| Variant | Look | Where |
| --- | --- | --- |
| `default` | No border, transparent | A row that already has a boundary |
| `outline` | 1 px `border-input`, transparent, `shadow-sm` | A group that stands alone |

| Size | Height and minimum width | Padding | Phone (`max-md:pointer-coarse`) |
| --- | --- | --- | --- |
| `sm` | 32 px (`h-8 min-w-8`) | `px-1.5` (6 px) | 36 px |
| `default` | 36 px (`h-9 min-w-9`) | `px-2` (8 px) | 40 px |
| `lg` | 40 px (`h-10 min-w-10`) | `px-2.5` (10 px) | 44 px |

Items sit 4 px apart (`gap-1`). The group does not wrap by default.

## States

| State | How it looks | What drives it |
| --- | --- | --- |
| Off | Transparent, inherited text colour | |
| Hover | Fill `--state-hover`, text `--foreground` | Pointer |
| On | Fill `--accent`, text `--accent-foreground` | `data-state="on"` |
| Focus | 2 px outline in `--ring` at 80%, 2 px outside the item, only for keyboard focus | `:focus-visible` (`FOCUS_RING_CLASS`) |
| Disabled | 50% opacity, no pointer events | `disabled` on the item or group (`data-disabled`) |
| Narrow space | Items squeeze their text. Add `flex-wrap` to the group so they drop to the next line. | |

Hover and On are close in light mode (`--state-hover` is ink 5.9% over the surface; `--accent` is ink 8% in canvas), so an item under the pointer can look on until the pointer leaves. The catalog calls them the same fill.

`TOGGLE_COLOR_TRANSITION` changes the fill and text over `--motion-duration-toggle` (140 ms) on `--motion-ease-standard`.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | Moves into the group once (to the item that is on, else the one focused last, else the first), then out on the next press. The focus ring shows only for keys. |
| Right, Left | Move focus to the next or previous item, wrapping at the ends (`loop`). Up and Down do the same unless `orientation` is set; with `orientation="horizontal"` only Left and Right work, with `"vertical"` only Up and Down. With `dir="rtl"`, Left and Right swap. Disabled items are skipped. |
| Home or Page Up, End or Page Down | Move focus to the first or last enabled item. |
| Return or Space | Turns the focused item on or off. Arrow keys move focus only; they do not change the value. |

- `type="single"`: the group is `role="radiogroup"` and items are `role="radio"` with `aria-checked`.
- `type="multiple"`: the group is `role="toolbar"` and items are toggle buttons with `aria-pressed`.
- Name the group with `aria-label`. Give icon-only items an `aria-label`.

## Touch and phones

- Items grow by 4 px on a phone with a coarse pointer (`sm` 36 px, `default` 40 px, `lg` 44 px). A tablet with a coarse pointer and a wide viewport keeps the mouse sizes.
- Use `flex-wrap` on the group so items wrap on a narrow screen instead of squeezing.
- The React Native app has no toggle group.

## Rules

- Do set `aria-label` on the group.
- Do set `variant` and `size` on the group, not on items; the group's values win.
- Do add `justify-start` to the group when it sits in a left-aligned layout; the default is centred.
- Do handle `""` in `onValueChange` for `type="single"`. If one must always be on, use [Segmented control](segmented-control.md) instead.
- Don't restyle items into a recessed segmented track; that is the segmented control.
- Don't use `Toggle` on its own; use a [Button](button.md) with `aria-pressed`.

## Tokens it uses

| Token | Utility | Light | Dark | Use |
| --- | --- | --- | --- | --- |
| `--state-hover` | `hover:bg-state-hover` | ink 5.9% over transparent | ink 13.8% | Hover fill |
| `--accent` | `data-[state=on]:bg-accent` | ink 8% in canvas | ink 13% in canvas | On fill |
| `--accent-foreground` | `data-[state=on]:text-accent-foreground` | `--ink` | `--ink` | On text |
| `--foreground` | `hover:text-foreground` | `--ink` | `--ink` | Hover text |
| `--input` | `border-input` (outline) | ink 46% in canvas | ink 50% in canvas | Outline border |
| `--shadow-sm` | `shadow-sm` (outline) | `0 1px 2px` ink 6%, `0 1px 3px` ink 8% | `0 1px 2px` black 30%, `0 1px 3px` black 35% | Outline lift |
| `--ring` | `outline-ring/80` | `--primary` | `--primary` | Focus |

See [Color](../foundations/color.md), [States](../foundations/states.md), [Focus](../foundations/focus.md) and [Size and shape](../foundations/size-and-shape.md).

## Hand-written versions to replace

Migration family: [`segmented-controls`](../migration/segmented-controls.md). Recognise one by `aria-pressed=\{[^}]*\.(includes|has)\(` (several on), or a row of `aria-pressed={x === y}` buttons whose click sets `null` when pressed again (one or none).

| Where | What it is | Move to |
| --- | --- | --- |
| [`standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx:254`](../../../standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx) | "Filter events" group of `.stm-filter-chip` buttons, `aria-pressed={filters.includes(filter.id)}` | `ToggleGroup type="multiple"` with `aria-label="Filter events"` |
| [`standalone-plugins/canvas/components/panel.tsx:827`](../../../standalone-plugins/canvas/components/panel.tsx) | `.cnv-tool` icon buttons; pressing the active tool sets `null` | `ToggleGroup type="single"` with an `aria-label` on each item |

The one shared `ToggleGroup` in the app, [`ModelReasoningMenu.tsx:94`](../../../apps/app/src/components/pickers/ModelReasoningMenu.tsx), is restyled into a recessed track (`FAVORITE_SEGMENTS_CLASS_NAME`, `CHOICE_ITEM_CLASS_NAME`) and ignores the `""` deselect. It belongs to the [`segmented-controls`](../migration/segmented-controls.md) family, which moves it to `SegmentedControl size="sm"` (a [Select](select.md) for a section with more than five items). After that the app has no `ToggleGroup`; the plugin sites above move onto it.

## Example

```tsx
import { useState } from "react";
import { ToggleGroup, ToggleGroupItem } from "@omnyo/shared-ui/toggle-group";

export function TimelineFilters() {
  const [shown, setShown] = useState<string[]>(["tools", "errors"]);

  return (
    <ToggleGroup
      type="multiple"
      variant="outline"
      size="sm"
      aria-label="Show in the timeline"
      value={shown}
      onValueChange={setShown}
      className="justify-start"
    >
      <ToggleGroupItem value="tools">Tools</ToggleGroupItem>
      <ToggleGroupItem value="thinking">Thinking</ToggleGroupItem>
      <ToggleGroupItem value="errors">Errors</ToggleGroupItem>
    </ToggleGroup>
  );
}
```

In a plugin, import from `@/components/ui/toggle-group`.

## Open questions

- The catalog says hover draws the same fill as On, and the tokens are close: `--state-hover` (ink 5.9% over transparent) against `--accent` (ink 8% in canvas) (`toggle.tsx:9`), so an item under the pointer can look on. **Until decided:** leave the fills, and do not set an On fill of your own with `className`.
- Sizes grow only on a phone (`max-md:pointer-coarse`, `toggle.tsx:17-20`), unlike most controls, which grow on any coarse pointer, so a 32 px `sm` item stays 32 px on a tablet. **Until decided:** leave it, and add no `pointer-coarse:` heights with `className`.
