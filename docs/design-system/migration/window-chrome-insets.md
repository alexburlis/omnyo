# Window chrome insets

Hand-typed left insets that keep content clear of the macOS traffic lights and the phone's Back and sidebar buttons move onto named tokens. Target: `MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS` in [`omnyo-desktop.ts`](../../../apps/app/src/lib/omnyo-desktop.ts), plus two tokens to [build first](#build-first).

The app names its top-left reserves in [`apps/app/src/lib/omnyo-desktop.ts`](../../../apps/app/src/lib/omnyo-desktop.ts) ([Size and shape](../foundations/size-and-shape.md#layout-widths-and-shell-metrics)):

| Constant | Value | Reserves room for |
| --- | --- | --- |
| `MACOS_TRAFFIC_LIGHT_RESERVE_OFFSET_CLASS` | `left-[84px]` | The traffic lights, as an offset |
| `MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS` | `pl-[84px]` | The traffic lights, as padding. Nothing imports it today: the sites type the same string, and the recipe moves them onto it. |
| `MACOS_COLLAPSED_TOP_LEFT_RESERVE_CLASS` | `pl-[104px]` | The traffic lights plus the sidebar toggle when the sidebar is collapsed |
| `BROWSER_COLLAPSED_HEADER_RESERVE_CLASS` | `pl-[32px] max-md:pointer-coarse:pl-[40px]` | The sidebar toggle in a browser |
| `BROWSER_SIDEBAR_TRIGGER_INSET_CLASS` | `pl-(--omnyo-sidebar-rail-padding)` | The rail padding before the toggle (8 px; 12 px under 48 rem with a coarse pointer) |

`shouldReserveMacosTrafficLights({ desktopInfo, windowState })` is true on macOS desktop chrome when the window is not full screen. Code that writes the number by hand skips that check or repeats it, and a plugin cannot make it at all.

Ownership: the [Size and shape](../foundations/size-and-shape.md#sizes-and-spacing) raw-value table also lists `pl-[84px]` and `pl-[88px]`. This page owns them, being the more specific family; a spacing-literals family should skip `84`, `88` and `104` px on `pl-` and `left-`.

## Spot it

| Variant | What it looks like | Example |
| --- | --- | --- |
| Traffic-light padding typed by hand | `"pl-[84px]"` next to `MACOS_WINDOW_DRAG_CLASS` | [`WindowTopRowControls.tsx:167`](../../../apps/app/src/components/layout/WindowTopRowControls.tsx), [`OnboardingViews.tsx:248`](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) |
| Traffic-light padding as a Tailwind step | `padForTrafficLights && "pl-20"` (80 px, 4 px short of the reserve) | [`MacosPermissionsCatcherBanner.tsx:144`](../../../apps/app/src/components/permissions/MacosPermissionsCatcherBanner.tsx) |
| Phone leading-pair padding typed by hand | `"[html[data-native-tab-leading=pair]_&]:pl-[88px]"` | [`AppPageHeader.tsx:180`](../../../apps/app/src/components/layout/AppPageHeader.tsx), [`DecisionView.tsx:353`](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) |
| Plugin CSS that guesses the traffic lights | `padding-left: 84px` on a full-window toolbar | [`standalone-plugins/canvas/app.css:181`](../../../standalone-plugins/canvas/app.css) |

```tsx
// apps/app/src/components/layout/WindowTopRowControls.tsx:163
className={cn(
  "flex shrink-0 items-center justify-end pr-2.5",
  usesDesktopChrome
    ? cn(CHROME_ROW_HEIGHT_CLASS, MACOS_WINDOW_DRAG_CLASS, "pl-[84px]")
    : "h-10 pl-2.5",
)}
```

```tsx
// apps/app/src/components/layout/AppPageHeader.tsx:178
isCompactViewport &&
  ownsWindowTopLeft &&
  "[html[data-native-tab-leading=pair]_&]:pl-[88px]",
```

```css
/* standalone-plugins/canvas/app.css:179 */
.cnv-toolbar[data-full-screen="true"] {
  min-height: 44px;
  padding-left: 84px;
  app-region: drag;
  -webkit-app-region: drag;
}
```

`AppLayout.tsx:362` sets `html[data-native-tab-leading="pair"]` while the compact sidebar-trigger overlay shows Back and the sidebar toggle side by side (compact viewport, no desktop chrome, a tab that can go back). The 88 px clears that pair. The Canvas toolbar sits in `.cnv-fullscreen`, a `fixed inset: 0` layer at `z-index: 51` that covers the title bar, so it reserves 84 px in a browser and in macOS full screen too, where nothing is there.

## Recipe

### Traffic-light padding → the constant

```tsx
// Before
usesDesktopChrome
  ? cn(CHROME_ROW_HEIGHT_CLASS, MACOS_WINDOW_DRAG_CLASS, "pl-[84px]")
  : "h-10 pl-2.5"

// After
import { MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS } from "@/lib/omnyo-desktop";

usesDesktopChrome
  ? cn(CHROME_ROW_HEIGHT_CLASS, MACOS_WINDOW_DRAG_CLASS, MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS)
  : "h-10 pl-2.5"
```

`OnboardingViews.tsx:248` moves the same way. `MacosPermissionsCatcherBanner.tsx:144` does too: `padForTrafficLights && MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS`, which moves its text from 80 px to 84 px. Keep the condition each site already has (`usesDesktopChrome`, `reserveMacosTrafficLights`, `padForTrafficLights`); the constant is a class, not a check.

These constants are app-only: `apps/app/src/lib` is not part of `@omnyo/shared-ui` or the plugin SDK. Bundled and standalone plugins cannot import them.

### Leading-pair padding → the new constant

After [Build first](#build-first) (a), replace the string in both files:

```tsx
// Before — AppPageHeader.tsx:180, DecisionView.tsx:353
isCompactViewport && ownsWindowTopLeft && "[html[data-native-tab-leading=pair]_&]:pl-[88px]",

// After
import { NATIVE_TAB_LEADING_PAIR_RESERVE_CLASS } from "@/lib/omnyo-desktop";

isCompactViewport && ownsWindowTopLeft && NATIVE_TAB_LEADING_PAIR_RESERVE_CLASS,
```

### Plugin CSS → the window reserve variable

After [Build first](#build-first) (b):

```css
/* standalone-plugins/canvas/app.css */
.cnv-toolbar[data-full-screen="true"] {
  min-height: 44px;
  padding-left: max(12px, var(--omnyo-window-top-left-reserve));
  app-region: drag;
  -webkit-app-region: drag;
}
```

`12px` is the toolbar's own padding (`.cnv-toolbar`, `app.css:17`). In a browser and in macOS full screen the variable is `0px`, so the toolbar keeps 12 px. Do not add a fallback after the comma: the host declares the variable ([Token fallbacks](token-fallbacks.md)).

## Build first

Each token added here follows [Adding or removing a token](README.md#adding-or-removing-a-token).

There is no shared owner for either value. Add both in one commit before moving the sites.

### (a) `NATIVE_TAB_LEADING_PAIR_RESERVE_CLASS`

| | |
| --- | --- |
| Module | [`apps/app/src/lib/omnyo-desktop.ts`](../../../apps/app/src/lib/omnyo-desktop.ts), after `BROWSER_COLLAPSED_HEADER_RESERVE_CLASS` |
| Export | `export const NATIVE_TAB_LEADING_PAIR_RESERVE_CLASS = "[html[data-native-tab-leading=pair]_&]:pl-[88px]";` |
| Value | 88 px left padding, only while `html[data-native-tab-leading="pair"]` is set (by `AppLayout.tsx:362`) |
| Used by | `AppPageHeader.tsx:180`, `DecisionView.tsx:353`, each guarded by `isCompactViewport && ownsWindowTopLeft` as today |
| Accessibility | None; layout only. The Back and sidebar buttons keep their own labels. |
| Catalog | No page. Add a row to the shell metrics list in [Size and shape](../foundations/size-and-shape.md#layout-widths-and-shell-metrics) and remove `pl-[88px]` from its raw-value table. |

### (b) `--omnyo-window-top-left-reserve`

| | |
| --- | --- |
| Declared | `apps/app/src/app.css` `:root`, beside `--omnyo-macos-traffic-light-axis`: `--omnyo-window-top-left-reserve: 0px;` |
| Set by | The app shell, on `document.documentElement.style`: `84px` while `shouldReserveMacosTrafficLights({ desktopInfo, windowState })` is true, else `0px`. It changes when the window enters or leaves full screen. Put it where the shell already reads `windowState` (as `AppLayout.tsx` does for `MACOS_TRAFFIC_LIGHT_RESERVE_OFFSET_CLASS` at `:384`). |
| Type | `<length>`; `0px` or `84px` today. The 84 matches `MACOS_TRAFFIC_LIGHT_RESERVE_OFFSET_CLASS`; keep the two in step. |
| Read by | Plugin CSS that draws under the title bar: `padding-left: max(<own padding>, var(--omnyo-window-top-left-reserve))`. App code keeps the class constants. |
| Accessibility | None; layout only. |
| Docs | A row in [Size and shape](../foundations/size-and-shape.md#layout-widths-and-shell-metrics), and a line in the plugin authoring guide ([`frontend-hooks-and-ui.md`](../../../plugins/omnyo-guide/skills/omnyo-plugin-authoring/references/frontend-hooks-and-ui.md)) beside its note on host CSS variables. |
| Catalog | No page. |

## Leave alone

| Site | Why |
| --- | --- |
| The definitions in `omnyo-desktop.ts` (`:7`, `:9`, `:11`, `:16`) | They are the tokens. Excluded. |
| `MACOS_COLLAPSED_TOP_LEFT_RESERVE_CLASS` and `BROWSER_COLLAPSED_HEADER_RESERVE_CLASS` users (`AppPageHeader.tsx:103`, `DecisionView.tsx:333`, `ThreadSecondaryPanel.tsx:197`) | Already on the constants. |
| Drag-region CSS: `.omnyo-window-drag` rules in [`platform-behavior.css`](../../../apps/app/src/platform-behavior.css) and the theme, Canvas `app-region: drag` and `no-drag` (`app.css:166`, `:182`, `:187`) | They mark where the window can be dragged, not how far content sits from the traffic lights. |
| `-webkit-app-region: no-drag` on `.self-improvement-panel` ([`standalone-plugins/self-improvement/app.css:34`](../../../standalone-plugins/self-improvement/app.css)) | Same. It does nothing while the floating panel is clear of a drag region and keeps it clickable when it is not (`[data-above="true"]` puts it 44 px from the top; in a short window its `max-height: min(75dvh, 640px)` reaches the title bar), so it stays. |
| Tests | Excluded by the inventory. No test asserts the `84px` or `88px` class strings at a site. [`omnyo-desktop.test.ts`](../../../apps/app/src/lib/omnyo-desktop.test.ts) checks that `MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS` equals the offset and that the collapsed reserve clears the trigger; give the new constant a case there. |

## Check your work

- Run through the build queue: `node scripts/build-queue.mjs --label window-chrome-insets -- pnpm --filter @omnyo/app exec vitest run --config vitest.config.ts src/components/layout/AppPageHeader.test.tsx src/components/layout/WindowTopRowControls.test.tsx src/components/layout/AppLayout.test.tsx src/components/onboarding/OnboardingViews.test.tsx src/components/thread/decision-view/ThreadDecisionViewLayer.test.tsx`. Canvas: `node scripts/build-queue.mjs --label window-chrome-insets -- pnpm --filter omnyo-plugin-canvas test` (covers `tests/ui.test.tsx`).
- The class strings do not change for the app sites, so the rendered padding must be identical. Compare the class list in the browser inspector before and after.
- macOS desktop: with the sidebar open and collapsed, the first control sits clear of the traffic lights; in macOS full screen (no traffic lights) the 84 px reserve goes away where `shouldReserveMacosTrafficLights` is checked.
- Phone (under 768 px, coarse pointer): open a tab that can go back. The header title starts after Back and the sidebar toggle with a small gap.
- Canvas full screen: in the desktop app the toolbar clears the traffic lights and the window drags from it; in a browser and in macOS full screen the toolbar starts at 12 px.
- Light, dark and forced colours: nothing changes; this is spacing only.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "inset-literal-class",
      "pattern": "(?<![\\w-])(?:[\\w\\[\\]&>=_/:.-]+:)*(?:pl|left)-\\[(?:84|88|104)px\\]",
      "fileTypes": ["ts", "tsx"],
      "exclude": ["apps/app/src/lib/omnyo-desktop.ts", "packages/plugin-registry"],
      "note": "A traffic-light or leading-pair inset typed by hand. Use `MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS`, `MACOS_TRAFFIC_LIGHT_RESERVE_OFFSET_CLASS`, `MACOS_COLLAPSED_TOP_LEFT_RESERVE_CLASS` or the new `NATIVE_TAB_LEADING_PAIR_RESERVE_CLASS`."
    },
    {
      "id": "inset-literal-css",
      "pattern": "(?:padding-left|padding-inline-start|left|inset-inline-start):\\s*(?:84|88|104)px\\b",
      "fileTypes": ["css"],
      "note": "Plugin or app CSS that guesses the traffic-light reserve. Use `var(--omnyo-window-top-left-reserve)` once it exists."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/permissions/MacosPermissionsCatcherBanner.tsx", "symbol": "MacosPermissionsCatcherBannerView (144)", "note": "`padForTrafficLights && \"pl-20\"` reserves 80 px by a Tailwind step, which the rules cannot tell from other `pl-20`. Use `MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS`." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**5 matching lines in 5 files** (app 4 · standalone plugins 1), plus 1 listed by hand.

### `inset-literal-class` — 4 lines in 4 files

A traffic-light or leading-pair inset typed by hand. Use `MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS`, `MACOS_TRAFFIC_LIGHT_RESERVE_OFFSET_CLASS`, `MACOS_COLLAPSED_TOP_LEFT_RESERVE_CLASS` or the new `NATIVE_TAB_LEADING_PAIR_RESERVE_CLASS`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/layout/AppPageHeader.tsx](../../../apps/app/src/components/layout/AppPageHeader.tsx) | 180 |
| [apps/app/src/components/layout/WindowTopRowControls.tsx](../../../apps/app/src/components/layout/WindowTopRowControls.tsx) | 167 |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | 248 |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | 353 |

### `inset-literal-css` — 1 lines in 1 files

Plugin or app CSS that guesses the traffic-light reserve. Use `var(--omnyo-window-top-left-reserve)` once it exists.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 173 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/permissions/MacosPermissionsCatcherBanner.tsx](../../../apps/app/src/components/permissions/MacosPermissionsCatcherBanner.tsx) | `MacosPermissionsCatcherBannerView (144)` | `padForTrafficLights && "pl-20"` reserves 80 px by a Tailwind step, which the rules cannot tell from other `pl-20`. Use `MACOS_TRAFFIC_LIGHT_RESERVE_PADDING_CLASS`. |

<!-- inventory:end -->

## Open questions

- 88 px is not built from the overlay's parts. On a phone the pair is 12 px rail padding + two 36 px buttons = 84 px, so 88 leaves 4 px (the size of `--omnyo-chrome-control-gap`); on a narrow window with a fine pointer (compact means `max-width: 767px`, any pointer) the pair is 8 + 28 + 28 = 64 px, yet the padding is still 88 px. A `calc()` from `--omnyo-sidebar-rail-padding`, the button size and the gap would fit both. **Until decided:** build `NATIVE_TAB_LEADING_PAIR_RESERVE_CLASS` with the fixed 88 px, as [Build first](#build-first) (a) says, so nothing renders differently.
- Plugins could get the reserve as a CSS variable (proposed above) or as an SDK value, such as a window-chrome hook from `@omnyo/plugin-sdk/app`; only Canvas needs it today. **Until decided:** build the CSS variable, as [Build first](#build-first) (b) says.
- Canvas's project full screen (`.cnv-project[data-fullscreen="true"]`, [`project.css:26`](../../../standalone-plugins/canvas/project.css)) is also `position: fixed; inset: 0` at `z-index: 100`, over the title bar, yet no rule in `project.css` reserves room for the traffic lights or marks a drag region. **Until decided:** leave it; this page moves only `.cnv-toolbar`.
