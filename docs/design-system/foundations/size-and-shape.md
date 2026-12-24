# Size and shape

Size and shape tokens set corner radii, the spacing unit, control and row
heights, icon sizes, line weights and the few fixed layout widths. One base
radius (`--radius`, 8 px) drives every rounded step except `2xl`, and one
spacing unit (`--spacing`, 4 px) drives every padding, gap and size class.
Shared components own their heights: a caller places a control, it does not
resize it. What changes on touch screens is summarised here and specified on
[Touch](touch.md); stacking order is on [Layers](layers.md).

| | |
| --- | --- |
| Source | [`theme.css`](../../../apps/app/src/components/ui/theme.css): `@theme inline` (radius steps), `:root, .light` (`--radius`, `--spacing`, row heights, `--hairline`, `--icon-stroke-width`) and `.dark` (`--radius`, `--hairline`), `@layer components` (sidebar sticky stack and hover actions), `@property` rules; shell metrics in [`app.css`](../../../apps/app/src/app.css) |
| Class tokens | [`chrome-style-tokens.ts`](../../../packages/shared-ui/src/components/ui/chrome-style-tokens.ts), [`menu-styles.ts`](../../../packages/shared-ui/src/components/ui/menu-styles.ts), [`sidebar-row-classes.ts`](../../../packages/shared-ui/src/components/ui/sidebar-row-classes.ts), [`activity-row-styles.ts`](../../../packages/shared-ui/src/components/ui/activity-row-styles.ts); sizing classes in [`coarse-pointer-sizing.ts`](../../../packages/shared-ui/src/components/ui/coarse-pointer-sizing.ts) (see [Touch](touch.md)) |
| Catalog | Foundations → Size and shape (`foundations--size-and-shape`), page [`theme.stories.tsx`](../../../apps/app/src/components/ui/theme.stories.tsx) (`SizeAndShape`) |
| Guards | [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts), [`menu-metrics.test.ts`](../../../apps/app/src/components/ui/menu-metrics.test.ts), [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts) |

## Radius

`:root, .light` and `.dark` both set `--radius: 0.5rem`. The steps are
declared in `@theme inline`, so each utility carries the `calc()` and follows a
theme that changes `--radius`. Pixel values below are at the default 8 px.

| Token | Tailwind utility | Light value | Dark value | Use for |
| --- | --- | --- | --- | --- |
| `--radius` | none of its own (`rounded-lg` equals it) | `0.5rem` (8 px) | `0.5rem` | The base. A custom theme may override it ([`theming.md`](../../../plugins/omnyo-guide/skills/omnyo-cli/references/theming.md)). |
| `--radius-sm` | `rounded-sm` | `calc(var(--radius) - 4px)`, 4 px | same | Checkboxes, keycaps, inline badges. |
| `--radius-md` | `rounded-md` | `calc(var(--radius) - 2px)`, 6 px | same | Buttons, fields, select triggers, tooltips, inline controls. |
| `--radius-lg` | `rounded-lg` | `var(--radius)`, 8 px | same | Menu items, select items, segmented tracks, drop zones, title-bar buttons. |
| `--radius-row` | `rounded-row` | `calc(var(--radius) + 2px)`, 10 px | same | Sidebar rows and rail tiles (comment in `theme.css`), `ListRow`, sidebar drop targets. |
| `--radius-xl` | `rounded-xl` | `calc(var(--radius) + 4px)`, 12 px | same | Menus, popovers, hover cards, notices, toasts (`app.css` sets Sonner toasts to `var(--radius-xl)`). |
| `--radius-2xl` | `rounded-2xl` | Tailwind default `1rem`, 16 px. Not derived from `--radius`. | same | Cards, dialogs, sheets, the composer, timeline and thinking boxes. |
| `--radius-xs` | `rounded-xs` | Tailwind default `0.125rem`, 2 px | same | No catalog role. 4 uses: `model-load-error-message.tsx:69`, `:124`, `ThreadContextWindowDetails.tsx:224`, `ThreadContextWindowIndicator.tsx:187`. |
| none | `rounded-full` | fully round (Tailwind default) | same | Pills, badges, switches, radios, avatars, dots. |
| none | `rounded` (no suffix) | Tailwind's fixed `0.25rem`, 4 px. It does not read the app's `--radius`. | same | Nothing; use `rounded-sm`. |

The catalog's `use` notes (`theme.stories.tsx`) and `DESIGN.md` (Window chrome)
give the same mapping. `DESIGN.md` also lists "app tiles 9 px": `NavStrip`
draws its `inline` items with
`--nav-strip-item-radius: calc(var(--radius-xl) - 3px)` (`nav-strip.tsx:168`),
the track's 12 px less its 3 px padding.

Other radius variables:

| Variable | Where | Value | Use for |
| --- | --- | --- | --- |
| `--nav-strip-item-radius` | `nav-strip.tsx:168` and `:170`, an arbitrary-property class on the strip | `calc(var(--radius-xl)-3px)`, 9 px, for the `inline` variant; `var(--radius-xl)`, 12 px, for the `captioned` variant | Nav strip items (`rounded-(--nav-strip-item-radius)`). |
| `--composer-leading-radius` | `app.css:1294` | `1rem`; `0px` in one composer state (`app.css:1384`) | The composer's top corners. |

`cn()` registers `radius: ["row"]` with `tailwind-merge`, so
`cn("rounded-md", "rounded-row")` keeps only `rounded-row`.

## Spacing

| Token | Tailwind utility | Light value | Dark value | Use for |
| --- | --- | --- | --- | --- |
| `--spacing` | every `p-*`, `m-*`, `gap-*`, `size-*`, `h-*`, `w-*`, `inset-*` step | `0.25rem` (4 px), declared in `:root, .light` | inherited | The unit. `p-3` is `calc(var(--spacing) * 3)`, 12 px. |

Tailwind 4.3 accepts any multiple of 0.25 as a step, so every whole-pixel
length has a class: N px is step N / 4. `py-1.25` is 5 px, `mt-0.75` is 3 px,
`size-4.5` is 18 px, `h-13` is 52 px (checked by compiling with the repo's
Tailwind; `left-2.375` and `py-1.3` produce nothing).

Plain stylesheets in the app and plugins use the same `--spacing` unit as
Tailwind for padding, margins and gaps. For example, `gap-1.5` and
`gap: calc(var(--spacing) * 1.5)` both give 6 px at the default size.
Use the named [shared defaults](../modules.md#shared-defaults) for layout groups.
Window controls reserve `--omnyo-macos-traffic-light-inset` in `app.css`.
That inset follows native window geometry and stays fixed when spacing changes.

The catalog's spacing guide:

| Step | px | Use for |
| --- | --- | --- |
| `gap-0.5` | 2 | Segmented control track padding; between nav strip items. |
| `gap-1` | 4 | Icon and label in an extra small button; notice actions. |
| `gap-1.5` | 6 | Icon and label in a segmented control; status row meta. |
| `gap-2` | 8 | Icon and label in buttons, menu items and sidebar rows. |
| `3` | 12 | Side padding of a default button (`px-3`). |
| `4` | 16 | Padding inside a popover (`p-4`). |
| `5` | 20 | Padding of a card header (`p-5`). |
| `6` | 24 | Padding inside a dialog on desktop (`p-6`). |

Resource shelves share one spacing contract (`theme.css` comment: "so their
header, cards, horizontal rhythm, and overflow affordance cannot drift
independently"). [`resource/collection.tsx`](../../../packages/shared-ui/src/components/ui/resource/collection.tsx)
reads them.

| Token | Tailwind utility | Light value | Dark value | Use for |
| --- | --- | --- | --- | --- |
| `--resource-source-shelf-inset` | `px-[var(--resource-source-shelf-inset)]` | `calc(var(--spacing) * 3)`, 12 px | inherited | Side inset of the shelf header and cards. |
| `--resource-source-shelf-section-gap` | `space-y-[var(…)]` | `calc(var(--spacing) * 2)`, 8 px | inherited | Between the header and the cards. |
| `--resource-source-shelf-label-gap` | `gap-[var(…)]` | `calc(var(--spacing) * 1.5)`, 6 px | inherited | Between header label and count. |
| `--resource-source-shelf-action-inline` | `px-[var(…)]` | `calc(var(--spacing) * 1.5)`, 6 px | inherited | Side padding of the overflow action. |
| `--resource-source-shelf-action-block` | `py-[var(…)]`, and `-my-[var(…)]` to cancel it | `var(--spacing)`, 4 px | inherited | Top and bottom padding of the overflow action. |
| `--resource-source-shelf-header-inset` | read with a fallback | not declared; falls back to `--resource-source-shelf-inset` | | An optional override. `BrowsePluginsTab.tsx:293` sets it to `calc(var(--spacing)*3)` and the shelf inset to `0px`. |

## Control heights

Every shared control has a mouse size and a touch size. "Touch" is any coarse
pointer (`pointer-coarse:`); "phone" is a coarse pointer under 768 px
(`max-md:pointer-coarse:`). Heights in px. Each component page has the detail.

| Control | Fine | Touch, 768 px and wider | Phone | Source |
| --- | --- | --- | --- | --- |
| `Button` `default` | 28 | 36 | 36 | `button.tsx` (`h-7 pointer-coarse:h-9`) |
| `Button` `xs` | 20 | 36 | 36 | `h-5 pointer-coarse:h-9` |
| `Button` `sm` | 24 | 32 | 32 | `h-6 pointer-coarse:h-8` |
| `Button` `lg` | 36 | 40 | 40 | `h-9 pointer-coarse:h-10` |
| `Button` `icon` / `icon-sm` / `icon-xs` | 28 / 24 / 20 | 36 / 32 / 36 | same as touch | `size-7` / `size-6` / `size-5` |
| `Input`, `SelectTrigger` default | 28 | 36 | 40 | `COARSE_POINTER_INPUT_HEIGHT_CLASS` |
| `SelectTrigger` `sm` | 24 | 36 | 36 | `h-6 pointer-coarse:h-9` |
| `Textarea` | at least 60 | same | same | `min-h-[60px]` |
| `SegmentedControl`, `TabsList` default / `sm` | 28 / 24 | 32 / 28 | 32 / 28 | `h-7 pointer-coarse:h-8`, `h-6 pointer-coarse:h-7` |
| `Toggle` default / `sm` / `lg` | 36 / 32 / 40 | same | 40 / 36 / 44 | `toggle.tsx` |
| `NavStrip` item / captioned item | 30 / 48 | 36 / 48 | same | `h-7.5 pointer-coarse:h-9`, `h-12` |
| `ListRow` | at least 28 | at least 36 | at least 40 | `min-h-7 pointer-coarse:min-h-9 max-md:pointer-coarse:min-h-10` |
| Sidebar row | 28 | 28 | 40 | `COARSE_POINTER_ROW_HEIGHT_CLASS` (`--omnyo-sidebar-row-height`) |
| Compact row | 28 | 28 | 36 | `COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS` |
| Menu item | 24 (`py-1` + `leading-4`) | at least 36 | at least 36 | `MENU_ITEM_BASE_CLASS` |
| Menu item in a sheet | 24 | at least 44 | at least 44, `py-2` | `MENU_COMPACT_ITEM_BASE_CLASS` |
| Select item | `py-2` with `text-sm` | at least 44 | at least 44 | `select.tsx:599` |
| `Kbd` | 20 | 20 | hidden | `kbd.tsx` |
| Dialog close button | 28 | 44 | 44 | `dialog.tsx:313` (`size-7 pointer-coarse:size-11`) |
| `Checkbox`, `RadioGroupItem` | 16 box, 24 hit area | 16 box, 44 hit area | same | `after:-inset-1 pointer-coarse:after:-inset-3.5` |
| `Switch` default / `sm` | 22 × 38 / 16 × 28 | hit area 10 px taller above and below and 4 px wider each side | same | `switch.tsx` |
| `Slider` thumb | 16, 24 hit area | 24, 44 hit area; root at least 36 | same | `slider.tsx` |

`DESIGN.md` (Components) states the fine-pointer ladder: buttons 20, 24, 28
and 36 px; fields and segmented tracks 28 px or 24 px small; menu rows 24 px
with 13 px type. Touch targets and the sizing constants are on
[Touch](touch.md).

## Icons

| Token or class | Value | Use for |
| --- | --- | --- |
| `size-4` | 16 px | An icon beside text in a row, button, menu item or header. Phone: 20 px through `COARSE_POINTER_ICON_SIZE_CLASS`. |
| `size-3.5` | 14 px | An icon in dense chrome, such as a chip or an `xs` button. Phone: 20 px through `COARSE_POINTER_COMPACT_ICON_SIZE_CLASS`. |
| `size-5.5` | 22 px | `NavStrip` captioned items. |
| `size-1.5` | 6 px | Status dots. Phone: 8 px through `COARSE_POINTER_DOT_SIZE_CLASS`. |
| `--icon-stroke-width` | `1.3`, declared in `:root, .light` | Stroke of every icon. The base layer sets `stroke-width: var(--icon-stroke-width)` and `vector-effect: non-scaling-stroke` on `path, circle, ellipse, line, polyline, polygon, rect` inside `[data-icon-root]`, and the stroke width on `.omnyo-icon-stroke`. The stroke stays 1.3 px at every icon size. |

Buttons size their own icons; do not size an icon inside a `Button`.

## Lines

| Token | Tailwind utility | Light value | Dark value | Use for |
| --- | --- | --- | --- | --- |
| `--hairline` | `h-(--hairline)`, `border-t-(length:--hairline)`, `ring-(length:--hairline)` | `1px`; `0.5px` under `@media (min-resolution: 2dppx)` (`:root`); `1px` again under `prefers-contrast: more` | same | Separators and edges that should be one device pixel on a retina screen. `MENU_SEPARATOR_BASE_CLASS`, `.omnyo-rim::after` (`app.css:2094`), `NativeShellPage.tsx:27`, `:150`. |

The colour of a line (`border-border-hairline`, `--material-line`) is on
[Color](color.md). Shadow-drawn edges (`inset 0 0 0 0.5px …`) are on
[Elevation](elevation.md).

## Rows

| Token | Tailwind utility | Light value | Dark value | Use for |
| --- | --- | --- | --- | --- |
| `--omnyo-sidebar-row-height` | `h-[var(--omnyo-sidebar-row-height)]` (inside `COARSE_POINTER_ROW_HEIGHT_CLASS`) | `1.75rem` (28 px), declared in `:root, .light` | inherited | Sidebar rows on a mouse and a tablet. `standalone-plugins/chat-topics/app.css:645` reads it with a `28px` fallback. |
| `--omnyo-sidebar-row-height-coarse` | `max-md:pointer-coarse:h-[var(--omnyo-sidebar-row-height-coarse)]` | `2.5rem` (40 px) | inherited | Sidebar rows on a phone. |

### Sidebar sticky stack

`@layer components` in `theme.css` pins section labels, project rows and
parent rows while a sidebar list scrolls. The stack is the element with
`[data-sidebar-sticky-stack]`; each pinned row has
`[data-sidebar-sticky-tier="label" | "project" | "parent"]`. Since
`4a47157e7f` (8 Dec 2026) nothing in the app or a plugin renders these
attributes; `plugins/ask-user-question/src/sidebar/callback-links-dom.ts:42`
still queries them. The z-index variables are on [Layers](layers.md).

| Variable | Value | Effect |
| --- | --- | --- |
| `--omnyo-sidebar-sticky-stack-padding` | `0.5rem` (8 px) | Padding of the stack; top shield height of the label tier. |
| `--omnyo-sidebar-sticky-stack-padding-top` | `var(--omnyo-sidebar-sticky-stack-padding)`; `0.5rem` with `[data-sidebar-sticky-density="compact-actions"]` (`theme.css:587`), the same as the default, so that rule changes nothing | Top padding; where the label tier pins. |
| `--omnyo-sidebar-sticky-label-height` | `1.5rem` (24 px) | Height of the label tier. |
| `--omnyo-sidebar-sticky-label-gap` | `0.25rem` (4 px) | Gap below the label tier. |
| `--omnyo-sidebar-sticky-row-height` | `var(--omnyo-sidebar-row-height)`; phone `var(--omnyo-sidebar-row-height-coarse)` | Height of project and parent tiers. |
| `--omnyo-sidebar-sticky-row-gap` | `0.25rem` (4 px) | Gap between project items. |
| `--omnyo-sidebar-sticky-child-row-gap` | `0.125rem` (2 px) | Gap below a parent row. |
| `--omnyo-sidebar-sticky-label-top` | `var(--omnyo-sidebar-sticky-stack-padding-top)` (8 px) | Pin offset of the label tier. |
| `--omnyo-sidebar-sticky-project-top` | label top + label height + label gap (36 px); stack padding top under `[data-sidebar-sticky-header="false"]` | Pin offset of the project tier. |
| `--omnyo-sidebar-sticky-parent-base-top` | project top + row height + row gap (68 px; 80 px on a phone); project top under `[data-sidebar-sticky-section]` | Pin offset of the first parent level. |
| `--omnyo-sidebar-sticky-parent-stride` | row height + child row gap (30 px; 42 px on a phone) | Extra offset per parent level. |
| `--omnyo-sidebar-sticky-parent-level` | set inline per row; `0` when unset | The parent row's depth. |
| `--omnyo-sidebar-sticky-tier-top` | per tier: label top, project top, or parent base top + level × stride | `top` of the tier. |
| `--omnyo-sidebar-sticky-tier-height` | per tier: label height or row height | `height` and `min-height` of the tier. |
| `--omnyo-sidebar-sticky-tier-shield-top-height` | label tier: stack padding; others unset (`0`) | Height of the `::before` shield above a tier. |
| `--omnyo-sidebar-sticky-tier-shield-bottom-height` | label: label gap; project: row gap; parent: child row gap | Height of the `::after` shield below a tier. |

The shield colour (`--omnyo-sidebar-shield`) and the open-in-split fill are on
[Color](color.md).

### Sidebar hover actions

| Variable | Value | Effect |
| --- | --- | --- |
| `--omnyo-sidebar-hover-actions-inset` | not declared; falls back to `calc(var(--spacing) * 7.5)` (30 px) | Right padding that `.omnyo-sidebar-hover-actions-inset` reserves while the row's actions show. Set it on the row when the actions are wider than one button. |

The classes and their behaviour are on [Touch](touch.md#sidebar-hover-actions).

## Layout widths and shell metrics

| Token | Where | Value | Use for |
| --- | --- | --- | --- |
| `--container-stage` | `theme.css` `@theme` | `42.5rem` (680 px); utility `max-w-stage` | The Home stage (`home-stage.ts:1`, `HOME_STAGE_WIDTH_CLASS`). |
| `--sidebar-width` | `theme.css` `@property` (`<length>`, not inherited, initial `256px`) | `SIDEBAR_WIDTH = "16rem"` in [`sidebar.tsx`](../../../apps/app/src/components/ui/sidebar.tsx) | Desktop sidebar width. Not inherited on purpose: the resize drag rewrites it every frame and `Sidebar` sets it only on the gap and panel. While `body.sidebar-resizing`, their transitions are `0ms !important`. |
| `--sidebar-width-mobile` | `sidebar.tsx` | `SIDEBAR_WIDTH_MOBILE = min(86vw, 360px)` | Phone sidebar drawer. |
| `--secondary-swipe-width` | `theme.css` `@property` (`syntax: "*"`, not inherited) | set by `useSecondaryPanelResize.ts:177` | Read by `ThreadSecondaryPanel.tsx:467` with a container-width fallback. |
| `--omnyo-app-chrome-row-height` | `app.css` `:root` | `3rem` (48 px); `CHROME_ROW_HEIGHT_CLASS` | Window chrome and page header rows. |
| `--omnyo-macos-traffic-light-axis` | `app.css` | `32px` | Vertical centre of the macOS traffic lights. |
| `--omnyo-chrome-control-gap` | `app.css` | `0.25rem` | Gap between chrome controls. |
| `--omnyo-panel-chrome-padding` | `app.css` | `1rem` | Padding of panel chrome. |
| `--omnyo-shell-height` | `app.css` | `100dvh`; `100lvh` in `display-mode: standalone` | Height of the app shell and of `position: fixed` surfaces. |
| `--omnyo-window-frame-top`, `--omnyo-window-frame-lip` | `app.css` | `0px` | Desktop window frame offsets. |
| `--omnyo-ios-bottom-trim` | `app.css` | `0px`; `16px` in the iOS app; `22px` in iOS Safari under 768 px (`@supports (-webkit-touch-callout: none)`); `0px` in the iOS app with the native tab bar (`[data-native-tab-bar]`) | Trims the bottom safe area. |
| `--omnyo-raw-safe-bottom`, `--omnyo-effective-safe-bottom` | `app.css` `body` | raw: `var(--omnyo-safe-area-bottom, env(safe-area-inset-bottom, 0px))`; effective: the raw value, less `--omnyo-ios-bottom-trim` on iOS (at least 16 px in the app, 12 px in Safari) | The bottom safe area that surfaces pad by. |
| `--omnyo-compact-composer-pb` | `app.css` `body` | `max(0px, calc(0.375rem - var(--omnyo-effective-safe-bottom)))` | Bottom padding of the compact composer. |
| `--omnyo-drawer-backdrop-left-bleed`, `--omnyo-drawer-backdrop-feather` | `app.css` `[data-sidebar-mobile-veil]` | `8vw`, `52vw` | The phone sidebar veil's overshoot bleed and feathered tail. Local to the veil. |
| `--omnyo-sidebar-rail-padding` | `app.css` | `8px`; `12px` at `width < 48rem` with a coarse pointer | Rail padding; `BROWSER_SIDEBAR_TRIGGER_INSET_CLASS`. |

[`omnyo-desktop.ts`](../../../apps/app/src/lib/omnyo-desktop.ts) holds the
app-only macOS insets: `MACOS_TRAFFIC_LIGHT_RESERVE_OFFSET_CLASS`
(`left-[84px]`), `MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS` (`pl-[84px]`),
`MACOS_COLLAPSED_TOP_LEFT_RESERVE_CLASS` (`pl-[104px]`) and
`BROWSER_COLLAPSED_HEADER_RESERVE_CLASS` (`pl-[32px] max-md:pointer-coarse:pl-[40px]`).

## Coarse pointer, forced colours and palettes

- **Coarse pointer.** Radii do not change. Control heights, row heights and
  icon sizes grow as in the tables above. `--omnyo-sidebar-sticky-row-height`
  and `--omnyo-sidebar-rail-padding` change on phones.
- **Increased contrast.** `--hairline` returns to 1 px under
  `prefers-contrast: more`.
- **Forced colours.** No size or radius token changes. Shadow-drawn edges
  vanish; see [Elevation](elevation.md).
- **Palettes.** The built-in palettes (`nord`, `dracula`, `solarized`,
  `gruvbox`, `catppuccin`) set colours only. A custom theme stylesheet may set
  `--radius`; every step except `rounded-2xl`, `rounded-xs`, `rounded-full`
  and bare `rounded` follows it.

## Class-token modules

Each module is a set of class strings for parts that have no component of
their own. They are excluded from the catalog as "Class names. The components
that use them show the result." (`CATALOG_EXCLUSIONS` in
[`manifest.ts`](../../../apps/app/.ladle/catalog/manifest.ts)).

| Module | App import | Plugin import | Registry |
| --- | --- | --- | --- |
| `chrome-style-tokens` | `@omnyo/shared-ui/chrome-style-tokens` | `@/components/ui/chrome-style-tokens` | [`chrome-style-tokens.json`](../../../packages/plugin-registry/r/chrome-style-tokens.json) |
| `menu-styles` | `@omnyo/shared-ui/menu-styles` | `@/components/ui/menu-styles` | [`menu-styles.json`](../../../packages/plugin-registry/r/menu-styles.json) |
| `sidebar-row-classes` | `@omnyo/shared-ui/sidebar-row-classes` | `@/components/ui/sidebar-row-classes` | [`sidebar-row-classes.json`](../../../packages/plugin-registry/r/sidebar-row-classes.json) |
| `activity-row-styles` | `@omnyo/shared-ui/activity-row-styles` | `@/components/ui/activity-row-styles` | [`activity-row-styles.json`](../../../packages/plugin-registry/r/activity-row-styles.json) |

### `chrome-style-tokens`

| Export | Kind | Value | Use for |
| --- | --- | --- | --- |
| `CHROME_SECTION_LABEL_CLASS` | string | `text-xs font-normal leading-5 text-subtle-foreground` | Section labels in chrome (`SectionSidebar.tsx`, `launcherRow.tsx`, `SidebarFooterCustomizeHeader.tsx`, `sidebar-customize-panel.tsx`, `plugins/theme-preview/mock-frame.tsx`). |
| `SIDEBAR_DISCLOSURE_ACTION_CLASS` | string | `text-sm leading-5 text-subtle-foreground [&>[data-icon-root]]:size-3.5` | A "Show more" style action in the sidebar. No caller. |
| `CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS` | string | `text-subtle-foreground hover:text-muted-foreground data-[state=open]:text-subtle-foreground` | Icon colour of quiet chrome buttons. 15 files. |
| `CONTEXT_CARD_CLASS` | string | `rounded-2xl border border-border bg-surface-raised-solid` | A context card frame (`prompt-stack-disclosure.tsx`, `PromptStackCard.tsx`, `plugins/workflows/src/app.tsx`). |
| `CONTEXT_CARD_INSET_CLASS` | string | `p-1` | Its inset. |
| `CONTEXT_CARD_SEGMENT_CLASS` | string | `min-h-6 px-2 py-1 rounded-xl` | A segment inside it (24 px minimum, 12 px radius). |
| `CONTEXT_CARD_TOGGLE_CLASS` | string | `flex cursor-pointer items-center text-xs transition-colors hover:bg-state-hover` | A segment that toggles. |
| `CONTEXT_CARD_CHEVRON_CLASS` | string | `size-3.5 shrink-0 text-subtle-foreground` + `DISCLOSURE_CHEVRON_TRANSITION` | Its chevron. No caller. |

### `menu-styles`

The shared menus (`dropdown-menu`, `context-menu`, `menubar`, `select`,
`command`) build on these. Use the menu components; reach for the classes only
for a menu-like surface that is not one of them. [`menu-metrics.test.ts`](../../../apps/app/src/components/ui/menu-metrics.test.ts)
pins the values.

| Export | Kind | Value | Use for |
| --- | --- | --- | --- |
| `MENU_CONTENT_BASE_CLASS` | string | `min-w-28 overflow-hidden rounded-xl omnyo-glass-popover p-[5px] text-popover-foreground` | [Floating glass](./elevation.md#floating-glass) with a 112 px minimum width, 12 px radius and 5 px padding. |
| `MENU_CONTENT_SIZE_CLASSES` | object | `auto: ""`, `compact: "min-w-40"` (160 px), `default: "min-w-44"` (176 px), `wide: "min-w-52"` (208 px) | Menu minimum widths. |
| `MenuContentSize` | type | `"auto" \| "compact" \| "default" \| "wide"` | Keys of the object above. |
| `MENU_CONTENT_SCROLLABLE_CLASS` | string | `max-h-[min(24rem,calc(100vh-2rem))] overflow-y-auto` | A menu that can scroll. |
| `MENU_ITEM_BASE_CLASS` | string | `rounded-lg px-2 py-1 pointer-coarse:min-h-9 text-sm leading-4 font-normal outline-none`, icons `size-4`, disabled 50% opacity, + `LIST_HOVER_TRANSITION` | A menu row: 24 px on a mouse, at least 36 px on touch. The highlight is its focus indicator. |
| `MENU_COMPACT_ITEM_BASE_CLASS` | string | `rounded-lg px-2 py-1 pointer-coarse:min-h-11 max-md:pointer-coarse:py-2 text-sm leading-4`, focus and active fills, + `INSET_FOCUS_RING_CLASS` + `LIST_HOVER_TRANSITION` | A menu row in a sheet: at least 44 px on touch. |
| `MENU_COMPACT_CHECKABLE_ITEM_BASE_CLASS` | string | as above with `pl-2 pr-8` and no icon sizing | A checkable row in a sheet (indicator on the right). |
| `MENU_COMPACT_LABEL_BASE_CLASS` | string | `px-2 pt-1 pb-0.5 max-md:pointer-coarse:py-1.5 text-caption leading-[14px] font-semibold text-muted-foreground` | A section label in a sheet. |
| `MENU_COMPACT_SEPARATOR_BASE_CLASS` | string | `mx-2 my-1 h-px border-0 bg-border-hairline` | A separator in a sheet (1 px). |
| `MENU_ITEM_NEUTRAL_STATE_CLASS` | string | `focus:`, `data-[last-hovered]:` and `data-[highlighted]:` fill `--system-accent`, text `--system-accent-foreground` | Highlight of a normal menu row. |
| `MENU_ITEM_DESTRUCTIVE_STATE_CLASS` | string | `text-destructive-text`, highlight `bg-destructive text-destructive-foreground` | A destructive menu row. |
| `MENU_ITEM_DESTRUCTIVE_TOUCH_CLASS` | string | `text-destructive-text focus:bg-destructive/15 … active:bg-destructive/20 …` | A destructive row in a sheet. |
| `MENU_SUB_TRIGGER_BASE_CLASS` | string | item + neutral state + `data-[state=open]:` accent | A submenu trigger. |
| `MENU_CHECKBOX_ITEM_BASE_CLASS` | string | item + neutral state + `pl-7 pr-2` | A checkbox row (indicator on the left). |
| `MENU_RADIO_ITEM_BASE_CLASS` | string | same as the checkbox row | A radio row. |
| `MENU_INDICATOR_SLOT_CLASS` | string | `absolute left-2 flex size-3.5 items-center justify-center` | The check or dot slot. |
| `MENU_LABEL_BASE_CLASS` | string | `px-2 pt-1 pb-0.5 text-caption leading-[14px] font-semibold text-muted-foreground` | A section label. |
| `MENU_LABEL_TRUNCATE_CLASS` | string | `max-w-56 truncate` | A label that may be long (224 px). |
| `MENU_HINT_LABEL_CLASS` | string | `max-w-56 px-2 py-1 text-xs font-normal text-muted-foreground` | A hint line in a menu. |
| `MENU_SEPARATOR_BASE_CLASS` | string | `mx-2 my-[5px] h-(--hairline) bg-border-hairline` | A separator (one device pixel). |
| `MENU_SHORTCUT_BASE_CLASS` | string | `ml-auto pl-4 max-md:pointer-coarse:hidden text-sm tracking-normal tabular-nums text-subtle-foreground`, turns `text-current` when the row highlights | The shortcut column; hidden on phones. |
| `truncateMenuLabel(text, maxLength = 110)` | function | Collapses whitespace, trims, cuts to `maxLength - 1` characters and adds `…` | Dynamic labels for native macOS menus, which reject titles outside 1 to 120 characters. |
| `preventSecondaryPointerUp(caller?)` | function | Returns a pointer-up handler that calls `caller`, then `preventDefault()` for any button other than 0 | Stops a right-click release from choosing a menu item. |

### `sidebar-row-classes`

| Export | Kind | Value | Callers outside shared-ui |
| --- | --- | --- | --- |
| `SIDEBAR_ROW_BASE_CLASS` | string | `flex w-full items-center gap-2 rounded-row pr-0 text-sm` + `LIST_HOVER_TRANSITION` | none |
| `SIDEBAR_ROW_LEAD_SLOT_CLASS` | string | `pointer-events-none relative inline-flex size-4 shrink-0 items-center justify-center` | none |
| `SIDEBAR_ROW_GLYPH_SLOT_CLASS` | string | `inline-flex shrink-0 items-center justify-center text-subtle-foreground` | none |
| `SIDEBAR_STATUS_ICON_CLASS` | string | `size-4` | `ThreadStatusGlyph.tsx` |
| `SIDEBAR_STATUS_GLYPH_BOX_CLASS` | string | `h-4 w-4` | none |
| `SIDEBAR_WORKING_STATUS_COLOR_CLASS` | string | `text-muted-foreground` | 1 file (`RootComposeStartingChats.tsx`) |
| `SIDEBAR_SUCCESS_STATUS_COLOR_CLASS` | string | `text-muted-foreground` | `ThreadStatusGlyph.tsx` |
| `SIDEBAR_SUCCESS_STATUS_DOT_CLASS` | string | `size-2 rounded-full bg-success max-md:pointer-coarse:size-2.5` (8 px, 10 px on a phone) | none |
| `SIDEBAR_STANDARD_ROW_PADDING_CLASS` | string | `pl-2` | `SectionSidebar.tsx` |
| `SIDEBAR_ROW_TEXT_CLASS` | string | `text-sidebar-foreground` | none |
| `SIDEBAR_GROUP_TEXT_CLASS` | string | `text-muted-foreground` | none |
| `SIDEBAR_CONTROL_TONE_CLASS` | string | `text-subtle-foreground hover:text-muted-foreground data-[state=open]:text-muted-foreground` | none |
| `SIDEBAR_CONTROL_STATE_CLASS` | string | tone + `hover:bg-state-hover active:bg-state-active data-[state=open]:bg-state-active …` | none |
| `SIDEBAR_CONTROL_BUTTON_CLASS` | string | `COARSE_POINTER_ROW_ACTION_SIZE_CLASS` (28 px; 36 px on a phone) + state + `relative m-0 shrink-0 rounded-md p-0 outline-none` | None outside shared-ui (`inline-rename-editor.tsx` is in shared-ui) |
| `SIDEBAR_CONTROL_PRIMARY_BUTTON_CLASS` | string | `h-7 w-7 max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-8` + the same base | none |
| `SIDEBAR_CONTROL_PAIR_GAP_CLASS` | string | `gap-0.5 max-md:pointer-coarse:gap-0` | none |
| `SIDEBAR_CONTROL_PAIR_SIZE_CLASS` | string | `h-7 w-[3.625rem] max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-[4.25rem]` (58 px; 68 px on a phone) | none |
| `getSidebarThreadRowPaddingLeft(depth)` | function | `4 + depth × 24` (px) | none |
| `getSidebarThreadGroupLineLeft(depth)` | function | padding left + 8 (the centre of the 16 px lead slot) | none |
| `SIDEBAR_ROW_INTERACTIVE_STATE_CLASS` | string | `omnyo-sidebar-interactive-row text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground` | none |
| `SIDEBAR_ROW_ACCENT_STATE_CLASS` | string | `omnyo-sidebar-accent-row has-[[data-state=open]]:bg-sidebar-accent has-[[data-sidebar-rename-anchor]:focus-visible]:bg-sidebar-accent` | none |
| `SIDEBAR_ROW_SELECTED_STATE_CLASS` | string | `omnyo-sidebar-selected-row text-sidebar-foreground` | none |
| `SIDEBAR_ROW_OPEN_IN_SPLIT_STATE_CLASS` | string | `omnyo-sidebar-open-in-split-row` | none |
| `SIDEBAR_SECTION_DROP_TARGET_CLASS` | string | `pointer-events-none absolute -inset-x-1 -inset-y-0.5 z-[70] rounded-row ring-1 ring-inset bg-sidebar-accent/45 ring-sidebar-ring/80` | none |
| `SIDEBAR_SECTION_DROP_TARGET_UNCHANGED_CLASS` | string | same base, `bg-sidebar-accent/25 ring-muted-foreground/40` | none |
| `PROJECT_LIST_ACTION_BUTTON_CLASS` | string | row base + `pl-2` + interactive state + `COARSE_POINTER_ROW_HEIGHT_CLASS` + `INSET_FOCUS_RING_CLASS` + `min-w-0 justify-start overflow-hidden font-normal …` | `SectionSidebar.tsx`, `PluginSidebarEntry.tsx` |
| `SIDEBAR_FOOTER_ACTION_CLASS` | string | `COARSE_POINTER_ROW_HEIGHT_CLASS` + `COARSE_POINTER_CHILD_ICON_BUTTON_CLASS` + `text-muted-foreground hover:text-sidebar-foreground [&>[data-icon-root]]:opacity-80`. `cn()` drops the row height, because the icon-button class's `h-8` and `max-md:pointer-coarse:h-9` come later: the result is 32 × 32, 36 × 36 on a phone. | `PluginSidebarFooterItems.tsx`, `SidebarHeaderActions.tsx` |

Private constants: base padding 4 px, depth step 24 px, lead width 16 px,
glyph centre 8 px. "Callers" counts files in `apps/app/src`, `plugins` and
`standalone-plugins`, tests and stories excluded; the catalog story and
`AppCommandShortcutHint.stories.tsx` use more of them.

### `activity-row-styles`

A row of agent activity (todo steps, workflow phases, background commands)
in five states. Each function returns `cn(<state classes>, className)`.

| Export | Kind | Effect |
| --- | --- | --- |
| `ActivityRowState` | type | `"active" \| "pending" \| "completed" \| "failed" \| "muted"` |
| `activityRowClass(state, className?)` | function | Row frame. `active`: `rounded-md bg-background/70 px-2 py-1 shadow-xs ring-1 ring-border/60`. `failed`: `rounded-md bg-destructive/5 px-2 py-1 ring-1 ring-destructive/20`. `pending`, `completed`, `muted`: `rounded-md px-2 py-0.5`. |
| `activityIconClass(state, className?)` | function | `active`: `animate-shine-icon text-foreground`; `failed`: `text-destructive-text`; others `text-subtle-foreground`. |
| `activityTextClass(state, className?)` | function | `active`: `animate-shine font-medium text-foreground`; `pending`: `text-muted-foreground`; `completed`: `text-subtle-foreground line-through decoration-subtle-foreground/70`; `failed`: `text-destructive-text`; `muted`: `text-subtle-foreground`. |
| `activityMetaClass(state, className?)` | function | `active`: `text-muted-foreground`; `failed`: `text-destructive-text`; others `text-subtle-foreground`. |

Used by `ThreadTodoCard.tsx`, `ThreadWorkflowCard.tsx`,
`ThreadBackgroundCommandsCard.tsx`, `ThreadPromptContextBanner.tsx`,
`CollapsibleActiveStackCard.tsx`, `PresentationWorkRowBodies.tsx`,
`plugins/workflows/src/app.tsx` and `plugins/browser-automation/app.tsx`.

## Raw value → token

Counted with `rg` over `apps/app/src`, `plugins` and `standalone-plugins`,
tests and stories excluded, on 17 Dec 2026. "a / p / s" is app / plugins /
standalone plugins. Migration families: [radii](../migration/radii.md),
[control-heights](../migration/control-heights.md) (with icon sizes) and
[spacing-literals](../migration/spacing-literals.md). Hairline widths have no
family of their own.

### Radius

| Raw value | Count (a / p / s) | Replace with | Examples |
| --- | --- | --- | --- |
| `rounded-[10px]` | 15 (2 / 13 / 0) | `rounded-row` | `composer-terminal.tsx:414`, `sidebar.tsx:2968`, `plugins/team-chat/app/ChatSidebar.tsx:859` (9 in that file), `plugins/automations/bots-sidebar.tsx:195`, `plugins/tasks/views/work/slip.tsx` |
| `rounded-[8px]` | 6 (6 / 0 / 0) | `rounded-lg` | `AccountCard.tsx:49`, `:377`, `SidebarListHeader.tsx:63`, `:180`, `:378`, `SidebarHistoryNavigationControls.tsx:53` |
| `rounded-[4px]` | 2 | `rounded-sm` | `SidebarListHeader.tsx:309`, `plugins/provider-codex/app.tsx:122` |
| `rounded-[calc(var(--radius,8px)-2px)]` | 1 | `rounded-md` | `standalone-plugins/canvas/components/sources.tsx:455` |
| `rounded` (no suffix) | about 120 (42 / about 55 / about 25; the word also appears in code, so plugin counts are approximate) | `rounded-sm` (same 4 px, but follows `--radius`) | `plugins/git/FileRow.tsx:34`, `MachineSettingsView.tsx:713`, `KeyboardSettingsSection.tsx:649`, `standalone-plugins/report-bug/app.tsx:1016` |
| `rounded-[14px]` | 3 | No token: ask (between `xl` and `2xl`) | `SidebarBottomBar.tsx:50`, `:51`, `:62` |
| `rounded-[5px]` | 3 | No token: ask | `SidebarListHeader.tsx:191`, `PaneMaximizeButton.tsx:79`, `standalone-plugins/canvas/components/node.tsx:709` |
| `rounded-[3px]` | 4 | No token: ask | `ThreadContextWindowDetails.tsx:175`, `standalone-plugins/canvas/components/world.tsx:1853`, `standalone-plugins/stats/components/stats-fabric.tsx:76`, `stats-skeleton.tsx:11` |
| `rounded-[2px]` | 3 (+2 in `chart.tsx:327`, `:422`) | `rounded-xs` | `PaneMaximizeButton.tsx:83`, `ThreadContextWindowDetails.tsx:65`, `plugins/tasks/views/work/header.tsx:594` |
| `rounded-[1px]` | 2 | No token: keep (tally ticks) | `diff-stats-tally.tsx:73`, `plugins/tasks/views/work/slip.tsx:117` |
| `rounded-[26px]` | 1 | No token: keep (iOS shell card) | `NativeShellPage.tsx:20` |
| `rounded-[inherit]`, `rounded-t-[inherit]`, `rounded-b-[inherit]` | 6 | Keep | |
| `rounded-xs` | 4 | Keep or `rounded-sm`: ask | see the radius table |
| `borderRadius` in inline styles | 33 | Mostly `plugins/theme-preview` (keep). `splitDragSession.ts:327` `"10px"` → `var(--radius-row)`; `:373` `"12px"` → `var(--radius-xl)` | |

Plain CSS in plugins has 424 `border-radius` declarations, counting the
`border-*-radius` corners and leaving out test fixtures.

| Raw value | Count | Replace with |
| --- | --- | --- |
| `999px` 61, `9999px` 13, `99px` 3, `50%` 20 | 97 | Keep (`rounded-full`); `50%` only for circles |
| `8px` | 50 | `var(--radius-lg)` |
| `6px` | 46 | `var(--radius-md)` |
| `10px` | 32 | `var(--radius-row)`, see [Open questions](#open-questions) |
| `4px` | 26 | `var(--radius-sm)` |
| `12px` | 26 | `var(--radius-xl)` |
| `16px` | 5 | `var(--radius-2xl)` |
| `2px` | 10 | `var(--radius-xs)` |
| `7px` 23, `5px` 11, `9px` 9, `3px` 8, `14px` 7, `1px` 7 | 65 | No token: ask |
| `inherit` | 8 | Keep |
| `var(--radius-md, 6px)` 4, `var(--radius, 8px)` 3, `calc(var(--radius) - 2px)` 3 | 10 | Correct; keep or drop the fallback |
| `var(--radius-md, 8px)` 2, `var(--radius-md, 10px)` 2, `var(--radius-lg, 10px)` 1, `var(--radius-xl, 14px)` 1, `var(--radius, 10px)` 1, `calc(var(--radius-md, 8px) + 3px)` 1 | 8 | The token without the wrong fallback |

Files with the most literal radii that are not round:
`standalone-plugins/chat-topics/app.css` (47),
`standalone-plugins/skill-discovery/app.css` (32),
`standalone-plugins/canvas/project.css` (32),
`standalone-plugins/state-machines/src/styles/inspector.css` (20).

### Sizes and spacing

There are 247 arbitrary pixel or rem sizes (`h-[…]`, `w-[…]`, `size-[…]`,
`p-[…]`, `m-[…]`, `gap-[…]`, `inset-[…]`). Most are one-off layout. Those
that equal a spacing step:

| Raw value | Count | Replace with | Examples |
| --- | --- | --- | --- |
| `py-[0.3125rem]` | 9 | `py-1.25` | `EnvironmentPicker.tsx:936`, `:1129` |
| `size-[18px]` | 7 | `size-4.5` | `SidebarBottomBar.tsx:50` |
| `size-[22px]` | 6 | `size-5.5` | `NativeShellAppsPage.tsx:12`, `NativeShellChatsPage.tsx:46` |
| `max-w-[640px]` | 5 | `max-w-160` | `CommandPalette.tsx:349`, `DecisionView.tsx:1284` |
| `size-[30px]` | 4 | `size-7.5` | `RailAccountButton.tsx:91`, `SidebarListHeader.tsx:63`, `:378` |
| `h-[52px]` | 4 | `h-13` | `BrowserTabContent.tsx:209`, `:213`, `SectionSidebar.tsx:227` |
| `max-w-[760px]` | 4 | `max-w-190` | `page-shell.tsx:32`, `route-loading-skeleton.tsx:28` |
| `right-[13px]` 4, `pr-[13px]` 3 | 7 | `right-3.25`, `pr-3.25` | `PromptBoxInternal.tsx:4551`, `:4683`, `LazyQueuedMessagesList.tsx:80` |
| `mt-[3px]` 4, `top-[5px]` 3, `top-[3px]` 2 | 9 | `mt-0.75`, `top-1.25`, `top-0.75` | `MacosPermissionsCatcherBanner.tsx:151`, `QueuedMessagesList.tsx:2151`, `AccountAvatar.tsx:59` |
| `max-h-[288px]` | 3 | `max-h-72` | `detail-scroll-size.ts:6`, `plugins/workflows/src/app.tsx:271`, `:1122` |
| `pl-[84px]` | 2 | `MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS` | `WindowTopRowControls.tsx:167`, `OnboardingViews.tsx:248` |
| `pl-[88px]` | 2 | No token yet: the native tab pair inset. Propose a constant beside `MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS`. | `AppPageHeader.tsx:180`, `DecisionView.tsx:353` |
| `min-h-[34px]` | 2 | `min-h-8.5`; for a list row use `ListRow` | `plugins/automations/bots-sidebar.tsx:195`, `:343` |
| `h-[28px] w-[28px]`, `size-[16px]`, `size-[13px]`, `size-[20px]` | in `packages/shared-ui` | `h-7 w-7`, `size-4`, `size-3.25`, `size-5` | `coarse-pointer-sizing.ts` (`HEADER_ICON_BUTTON_BOX_CLASS`, header icon sizes) |
| `p-[5px]`, `my-[5px]` | in `packages/shared-ui` | `p-1.25`, `my-1.25`; `menu-metrics.test.ts` asserts the bracket form | `menu-styles.ts`, `PaneMaximizeButton.tsx:206` |

### Lines and strokes

| Raw value | Count | Replace with | Examples |
| --- | --- | --- | --- |
| `border-b-[0.5px]`, `border-r-[0.5px]`, `divide-y-[0.5px]` | 5 | `border-b-(length:--hairline)` and so on (as `NativeShellPage.tsx:150` does) | `NotificationCenter.tsx:397`, `:427`, `:451`, `sidebar.tsx:2064`, `AppPageHeader.tsx:145` |
| `border-bottom: 0.5px solid …` | 1 | `var(--hairline) solid …` | `AppPageHeader.css:27` |
| `strokeWidth` literals | 111 (90, plus 21 in `packages/shared-ui`) | Keep in `icon.tsx` and `icon-extended.tsx` (the CSS rule overrides their `"1.5"`). Charts and drawings: keep. `success-check.tsx:22` (`1.75`): ask. | `standalone-plugins/stats/app.tsx:356`, `:394`, `:522` |
| `var(--icon-stroke-width, 1.3)` | 3 | Keep (correct fallback) | `standalone-plugins/chat-topics/app.css:741`, `:815`, `:1370` |

## Rules

- Use a radius step: `rounded-sm`, `md`, `lg`, `row`, `xl`, `2xl` or `full`.
  Never bare `rounded` and never `rounded-[Npx]` when a step matches.
- An inner corner inside a padded frame is the outer radius less the padding,
  as `NavStrip` does; write it as a `calc()` of the token, not a pixel value.
- Spacing comes from the scale. When a design needs an odd pixel value, use
  the quarter step (`py-1.25`) rather than `py-[5px]`.
- Do not set a shared control's height, padding or radius with `className`;
  pick a `size` or add a variant ([README](../README.md#rules-for-every-component)).
- Icons are 16 px (`size-4`) beside text and 14 px (`size-3.5`) in dense
  chrome; use the coarse-pointer constants when they must grow on phones.
- One-device-pixel lines use `--hairline`.
- Plugin CSS reads the tokens (`var(--radius-lg)`); a fallback, if any, must
  equal the token's default.

## Guards

| Guard | Checks | Scope |
| --- | --- | --- |
| [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) | Fails on `rounded-[4px]`, `[6px]`, `[8px]`, `[10px]`, `[12px]`, `[16px]` with or without a side (`/rounded(?:-[a-z]{1,2})?-\[(?:4\|6\|8\|10\|12\|16)px\]/`) | `packages/shared-ui/src` and `apps/app/.ladle/catalog/examples`. Not bare `rounded`, not app or plugin code. |
| [`menu-metrics.test.ts`](../../../apps/app/src/components/ui/menu-metrics.test.ts) | Menu padding `p-[5px]`, size classes, row `py-1 text-sm leading-4`, separator `mx-2 my-[5px] h-(--hairline) bg-border-hairline`, label metrics, the button and input height ladder | `menu-styles.ts`, `button.tsx`, `coarse-pointer-sizing.ts` |
| [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts) | Retina hairline and its increased-contrast reset; `--sidebar-width` registration; sticky stack tiers | `theme.css` |

## Open questions

- **`--radius-md` and `--radius-row` may not exist at runtime.** They are
  declared only in `@theme inline` (`theme.css:121`, `:125`), and the built
  app CSS (`apps/app/dist`) defines `--radius-sm`, `-lg`, `-xl`, `-2xl` and
  `-xs` but not these two. Plain plugin CSS reads `var(--radius-md)` 9 times
  with no fallback (`plugins/storage-retention/src/worktrees/style.css:89`,
  `:127`, `:217`, `:436`, `:475`, `:539`, `:621`;
  `standalone-plugins/chat-topics/task-manager.css:86`, `:140`).
  **Until decided:** in plain CSS write `var(--radius-md, calc(var(--radius) - 2px))`
  and `var(--radius-row, calc(var(--radius) + 2px))`; the fallback equals the
  token, as the rule above allows. Tailwind classes (`rounded-md`,
  `rounded-row`) are fine.
- **`rounded-2xl` ignores a theme's `--radius`.** It is Tailwind's fixed
  16 px; `theme.css:120–125` derives every smaller step from `--radius`.
  **Until decided:** use `rounded-2xl` for cards, dialogs, sheets and the
  composer as listed above, and do not write a `calc()` of `--radius` in its
  place.
- **The 28 px / 36 px pair grows at two breakpoints.**
  `HEADER_ICON_BUTTON_BOX_CLASS` (`coarse-pointer-sizing.ts:28`) and `Button`
  `icon` grow on any touch screen (`pointer-coarse:`), while
  `COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS` (`:35`) and
  `COARSE_POINTER_ROW_ACTION_SIZE_CLASS` (`:65`) grow only on phones.
  **Until decided:** use `Button size="icon"` for an icon button, or the
  constant named for the part (header, compact, row action) with the
  breakpoint it has; never write a new 28/36 pair. The catalog's former
  migration list also names `Input` at 40 px on a phone against `Button` at
  36 px; `menu-metrics.test.ts` guards both ladders, so leave them.
- **Two separator heights.** `MENU_COMPACT_SEPARATOR_BASE_CLASS`
  (`menu-styles.ts:40`, used by the sheet form of `dropdown-menu.tsx:533`) is
  `h-px`; `MENU_SEPARATOR_BASE_CLASS` (`:77`) is `h-(--hairline)`.
  **Until decided:** let the menu components pick; a hand-built separator uses
  `MENU_SEPARATOR_BASE_CLASS`.
- **Owner:** keep or remove the sidebar sticky stack CSS (nothing renders
  `[data-sidebar-sticky-stack]` or `[data-sidebar-sticky-tier]` since 8 Dec
  2026) and the `sidebar-row-classes` exports with no caller outside
  shared-ui since 10 Dec (marked "none" above), with their tests. The module
  ships in `packages/plugin-registry/r/sidebar-row-classes.json`. **Until
  decided:** leave them; do not render the stack attributes, and use an
  unused export only where its name fits the part exactly.
- **No ring on `SIDEBAR_CONTROL_BUTTON_CLASS`.** It ends in `outline-none`
  (`sidebar-row-classes.ts:50`), and its one caller, the Clear button at
  `inline-rename-editor.tsx:151`, adds none. **Until decided:** add
  `INSET_FOCUS_RING_CLASS` after it wherever you use it, as
  [Focus](./focus.md#open-questions) says.
- **`SIDEBAR_FOOTER_ACTION_CLASS` loses its row height.** It joins
  `COARSE_POINTER_ROW_HEIGHT_CLASS` with
  `COARSE_POINTER_CHILD_ICON_BUTTON_CLASS`, and `cn()` keeps only the icon
  button's `h-8 w-8` (36 px on a phone). **Until decided:** treat it as the
  32 × 32 icon button it renders today (`PluginSidebarFooterItems.tsx`,
  `SidebarHeaderActions.tsx`) and do not rely on the row height.
