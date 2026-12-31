# Motion

Set durations and hover delays in
[`design-tokens.ts`](../../../packages/shared-ui/src/components/ui/design-tokens.ts).
Run `pnpm design:sync` at the repository root to regenerate the CSS durations,
plugin registry and native theme. Check the results in **Foundations → Motion**.
A red value means the CSS and JavaScript timings differ.

[`DESIGN.md`, Motion](../../../DESIGN.md#motion) describes which effects to
use and how they change under Reduce Motion.

| | |
| --- | --- |
| Timings | [`design-tokens.ts`](../../../packages/shared-ui/src/components/ui/design-tokens.ts) defines `MOTION_DURATION_MS` for animations and `HOVER_DELAY_MS` for pointer interactions. |
| CSS | [`theme.css`](../../../apps/app/src/components/ui/theme.css) owns the curves, keyframes, Tailwind mappings, Reduce Motion rules and generated durations. [`app.css`](../../../apps/app/src/app.css) supplies named classes. |
| JavaScript | [`motion.ts`](../../../packages/shared-ui/src/components/ui/motion.ts), [`sortable-motion.ts`](../../../packages/shared-ui/src/components/ui/sortable-motion.ts), [`hooks/use-media-query.ts`](../../../packages/shared-ui/src/components/ui/hooks/use-media-query.ts) |
| App import | `import { MOTION_DURATION_MS } from "@omnyo/shared-ui/motion";` |
| Plugin import | Bundled (`plugins/*`): `import { MOTION_DURATION_MS } from "@/components/ui/motion";` Standalone plugins in this repository: `import { MOTION_DURATION_MS } from "@omnyo/shared-ui/motion";` A plugin built outside this repository installs [`motion.json`](../../../packages/plugin-registry/r/motion.json) (and [`sortable-motion.json`](../../../packages/plugin-registry/r/sortable-motion.json) for sortable lists) first. See [Imports](../migration/README.md#imports). |
| Catalog | Foundations → Motion (`foundations--motion`), page [`theme.stories.tsx`](../../../apps/app/src/components/ui/theme.stories.tsx) (`Motion`). `motion` is excluded from the component catalog as "Constants. See Foundations, Motion." and `sortable-motion` as "Behaviour with nothing of its own to draw." |
| Guards | [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts), [`motion-literals.test.ts`](../../../apps/app/src/components/ui/motion-literals.test.ts), [`control-press-css.test.ts`](../../../apps/app/src/components/ui/control-press-css.test.ts), [`motion-spring.test.ts`](../../../apps/app/src/components/ui/motion-spring.test.ts), [`motion-stagger.test.ts`](../../../apps/app/src/components/ui/motion-stagger.test.ts) |

The `--motion-*` tokens sit in an unlayered `:root` block so that separately
built plugin sheets resolve the same values. Light and dark use the same
values. Standalone plugins can use the same JavaScript helpers. Report Bug
calls `getDisclosureRevealClass`, and Chat Topics reads `HOVER_DELAY_MS.hint`.

The voice activity bars loop over `--motion-duration-voice` with
`--motion-duration-voice-step` between bars. The spinner trail uses
`--motion-ease-spinner` to vary its length.

## Curves

What each curve is for, in full, is in
[`DESIGN.md`, Curves](../../../DESIGN.md#curves). In short:

| Token | Tailwind utility | Light value | Dark value | Use for |
| --- | --- | --- | --- | --- |
| `--motion-ease-standard` | default for `transition-*`, `animate-in`, `animate-out`; also `ease-standard` | `cubic-bezier(0.25, 0.1, 0.25, 1)` | same | Colour, opacity, hover, focus; overlay entrances and in-place exits; reduced-motion crossfades. |
| `--motion-ease-out` | `ease-out` | `cubic-bezier(0, 0, 0.58, 1)` | same | Opacity-led arrival of content in place. |
| `--motion-ease-in` | `ease-in` | `cubic-bezier(0.42, 0, 1, 1)` | same | Only exits that travel away along their axis. |
| `--motion-ease-in-out` | `ease-in-out` | `cubic-bezier(0.42, 0, 0.58, 1)` | same | Symmetric and looping motion only. |
| `--motion-ease-smooth` | `ease-smooth` | `linear(…)`, 23 stops, never above 1 (SwiftUI `.smooth`, bounce 0) | same | Travel and layout: slides, expand and collapse, sortable displacement, FLIP, toast stacking. |
| `--motion-ease-snappy` | `ease-snappy` | `linear(…)`, peaks at 1.0062 at 73.8% (SwiftUI `.snappy`, bounce 0.15) | same; `var(--motion-ease-smooth)` under Reduce Motion | Small controls only: press release, switch thumb, checkbox mark. |
| `--motion-ease-sheet` | `ease-sheet` | `cubic-bezier(0.32, 0.72, 0, 1)` | same | Edge sheets and drawers; settling after a drag. |
| `--motion-ease-spring` | none | `var(--motion-ease-snappy)` | same | Retired alias. Kept so older plugins and themes resolve; new code does not use it. |
| `--motion-ease-panel` | `ease-panel` | `var(--motion-ease-smooth)` | same | Retired alias of `smooth`. |

CSS's own keywords equal four tokens: `ease` is `standard`, `ease-in` is
`in`, `ease-out` is `out`, `ease-in-out` is `in-out`. App CSS must still name
the token; [`motion-literals.test.ts`](../../../apps/app/src/components/ui/motion-literals.test.ts)
fails on a bare keyword.

## Durations

When each is used, in full: [`DESIGN.md`, Durations](../../../DESIGN.md#durations).

| Token | Tailwind utility | Light value | Dark value | JavaScript mirror | Use for |
| --- | --- | --- | --- | --- | --- |
| `--motion-duration-floating` | `duration-(--motion-duration-floating)` | `110ms` | same | `MOTION_DURATION_MS.floating` | Menus, selects, popovers, hover cards and delayed tooltip entrances. |
| `--motion-duration-dismiss` | `duration-(--motion-duration-dismiss)` | `80ms` | same | `.dismiss` | Floating surface exits and Spotlight dismissal. |
| `--motion-duration-expand` | `duration-(--motion-duration-expand)` | `130ms` | same | `.expand` | Glance, composer panels, disclosure chevrons and inline panels opening. |
| `--motion-duration-collapse` | `duration-(--motion-duration-collapse)` | `100ms` | same | `.collapse` | Composer panels and inline panels closing. |
| `--motion-duration-toggle` | `duration-(--motion-duration-toggle)` | `140ms` | same | `.toggle` | Toggle colours, switch thumb, checkbox mark, radio dot and sliding segmented indicator. |
| `--motion-duration-fast` | `duration-(--motion-duration-fast)`, the default for `transition-*` | `150ms` | same | `.fast` | Hover colour, press-in, dialog and scrim exits and reduced-motion crossfades. |
| `--motion-duration-base` | `duration-(--motion-duration-base)`, the default for `animate-in` | `250ms` | same | `.base` | Dialog and scrim entrances, press release and arrival fades. |
| `--motion-duration-slow` | `duration-(--motion-duration-slow)` | `350ms` | same | `.slow` | Spotlight rise, FLIP morphs and larger reveals. |
| `--motion-duration-sheet` | `duration-(--motion-duration-sheet)` | `160ms` | same | `.sheet` | Bottom sheets and compact dialog drawers. The default ceiling of `getDragSettleMs`. |
| `--motion-duration-drawer` | `duration-(--motion-duration-drawer)` | `120ms` | same | `.drawer` | The compact secondary-panel shelf and the page inset that moves with it. |
| `--motion-duration-sidebar` | `duration-(--motion-duration-sidebar)` | `60ms` | same | `.sidebar` | Desktop left sidebar show and hide. The floor of `getDragSettleMs`. |
| `--motion-duration-panel` | `duration-(--motion-duration-panel)` | `90ms` | same | `.panel` | Desktop right panel show and hide. |
| `--motion-duration-stagger` | none | `30ms` | same | `.stagger` | The step between staggered items. |

The desktop **All projects** menu opens on click or keyboard activation.
Its contents appear at full opacity on the first positioned frame. The
`floating` duration controls the short movement from the trigger.
Changing it leaves panel slides and hover delays alone. If two frames no
longer fit in `dismiss`, the app skips the exit on desktop menus, anchored
dialogs, listboxes and Spotlight.

## Preview panel and sheet timing

Under **Motion**, set **Panel open** and **Panel close**, then toggle **Glance**.
The sample uses the app's `ComposerPanel`. Its surrounding `ComposerBannerBand`
reads these settings from `ComposerTimingContext`. The app uses the shared
defaults. A mid-animation toggle continues from the displayed height.
Setting a duration to zero skips the glide, as does reduced motion.

The [design playground](../README.md#design-playground) sets `SheetDurationContext`
from `@omnyo/shared-ui/responsive-overlay` around its sample. The compact menu
uses this value for both the panel transition and drag settling. An explicit
`motionDurationMs` prop takes priority. Outside a provider the duration is
`MOTION_DURATION_MS.sheet`. Reduced motion keeps the short fade.

## Hover delays

`HOVER_DELAY_MS` sets the wait before a hover action and the time allowed
to move between controls. These settings apply independently of animation
duration and Reduce Motion.

| Surface | Before opening | After leaving |
| --- | --- | --- |
| [Hover card](../components/popover.md), pane arrangement, image previews, account usage | `preview` (300 ms) | `close` (160 ms) gives the pointer time to reach the panel. |
| Navigation menu | `navigation` (200 ms) | `navigationSkip` (300 ms) lets the next item open immediately. |
| [Tooltip](../components/tooltip.md) | `tooltip` (700 ms) | `tooltipSkip` (500 ms) lets the next tooltip open immediately. |

Keyboard focus shows a tooltip immediately. Table-of-contents markers use
`immediate` (0 ms) on hover. Task Manager uses `longPress` (450 ms) for touch. Chat Topics uses `hint` (350 ms) for chip
tooltips. Only delayed tooltips play the entrance animation.

## Tailwind mappings

`@theme inline` in `theme.css` (and its unlayered `:root` re-assertion of the
defaults) maps Tailwind's motion theme onto the tokens.

| Tailwind variable | Value | Effect |
| --- | --- | --- |
| `--ease-in`, `--ease-out`, `--ease-in-out` | `var(--motion-ease-in)`, `var(--motion-ease-out)`, `var(--motion-ease-in-out)` | `ease-in`, `ease-out`, `ease-in-out` use the tokens. Re-asserted in `:root`. |
| `--ease-standard`, `--ease-sheet`, `--ease-smooth`, `--ease-snappy`, `--ease-panel` | `var(--motion-ease-*)` | Adds `ease-standard`, `ease-sheet`, `ease-smooth`, `ease-snappy`, `ease-panel`. |
| `--default-transition-duration` | `var(--motion-duration-fast)` | Any `transition-*` without a duration takes 150 ms. Re-asserted in `:root`. |
| `--default-transition-timing-function` | `var(--motion-ease-standard)` | Any `transition-*` without a curve takes `standard`. Re-asserted in `:root`. |
| `--animate-ping` | `ping 1s var(--motion-ease-out) infinite` | `animate-ping`. |
| `--animate-pulse` | `pulse 2s var(--motion-ease-in-out) infinite` | `animate-pulse`. |
| `--animate-in` | `omnyo-motion-enter`, default duration `base`, curve `standard` | `animate-in` (tw-animate-css classes such as `fade-in-0`, `zoom-in-95`, `slide-in-from-top-1` set its inputs). |
| `--animate-out` | `omnyo-motion-exit`, default duration `fast`, curve `standard` | `animate-out`. |
| `--animate-accordion-down` / `--animate-accordion-up` | `omnyo-accordion-down` (`expand`) / `omnyo-accordion-up` (`collapse`), curve `smooth` | Radix Accordion content. |
| `--animate-collapsible-down` / `--animate-collapsible-up` | `omnyo-collapsible-down` (`expand`) / `omnyo-collapsible-up` (`collapse`), curve `smooth` | Radix Collapsible content. |
| `--animate-glance-text-in` (`app.css`) | `glance-text-in var(--motion-duration-base) var(--motion-ease-out)` | Glance text arrival. |
| `--animate-glance-sweep` (`app.css`) | `glance-sweep calc(var(--motion-duration-slow) * 4) var(--motion-ease-smooth) infinite` | Glance sweep loop (1.4 s). |
| `--animate-glance-attention` (`app.css`) | `glance-attention calc(var(--motion-duration-slow) * 3) var(--motion-ease-out)` | Glance attention cue (1.05 s). |

Each `--animate-in`, `-out`, `-accordion-*` and `-collapsible-*` value reads
the tw-animate-css inputs in this order: `--tw-animation-duration`, then
`--tw-duration` (set by `duration-*`), then the token; `--tw-ease`;
`--tw-animation-delay` (`0s`); `--tw-animation-iteration-count` (`1`);
`--tw-animation-direction` (`normal`); `--tw-animation-fill-mode` (`none`).
So `animate-in duration-(--motion-duration-fast)` shortens an entrance.

`cn()` does not register the custom curve utilities with `tailwind-merge`:
`cn("ease-out", "ease-smooth")` keeps both classes and the stylesheet order
decides. `cn("ease-out", "ease-(--motion-ease-smooth)")` keeps only the
second. Both forms compile to the same curve.

## Keyframes

| Keyframes | Where | Animates | Inputs |
| --- | --- | --- | --- |
| `omnyo-motion-enter` | `theme.css` | From `opacity: var(--tw-enter-opacity, 1)` and `transform: translate3d(var(--tw-enter-translate-x, 0), var(--tw-enter-translate-y, 0), 0) scale3d(var(--tw-enter-scale, 1) …) rotate(var(--tw-enter-rotate, 0))` | tw-animate-css enter classes |
| `omnyo-motion-exit` | `theme.css` | To the `--tw-exit-*` equivalents | tw-animate-css exit classes |
| `omnyo-accordion-down` / `-up` | `theme.css` | `height` between `0` and `var(--radix-accordion-content-height, auto)`, with `opacity` | Radix sets the height variable |
| `omnyo-collapsible-down` / `-up` | `theme.css` | `height` between `0` and `var(--radix-collapsible-content-height, auto)`, with `opacity` | Radix sets the height variable |
| `ping`, `pulse` | Tailwind | Tailwind's keyframes | |
| `indeterminate-progress` | `theme.css` | The indeterminate bar | `.animate-indeterminate-progress` |
| `omnyo-stagger-in`, `omnyo-fade-in`, `omnyo-fade-out`, `omnyo-step-travel-{in,out}-{forward,back}`, `omnyo-check-draw`, `omnyo-check-badge-in` | `app.css` | The named classes below | |
| `omnyo-spotlight-*`, `omnyo-composer-glow-*`, `omnyo-queue-*`, `omnyo-handoff-*`, `omnyo-count-*`, `omnyo-working-*`, `omnyo-streaming-block-enter`, `omnyo-file-drop-in`, `omnyo-search-flash`, `omnyo-rail-wiggle`, `omnyo-hero-*`, `ultracode-*`, `glance-*` | `app.css` | One surface each; they use the tokens or are named loops | |
| `omnyo-intro-*` | `onboarding-intro.css` | The first-run logo intro, with its own timeline and curves (`--omnyo-intro-expo`) | |
| `omnyo-onboarding-step-sweep`, `-retract`, `-dim`, `-brighten`, `-comet-travel`, `-comet-fade`, `-check-open`, `-check-close`, `-check-draw` | [`onboarding-brand.css`](../../../apps/app/src/components/onboarding/onboarding-brand.css) | The onboarding step list: fill sweep and retract, dim and brighten, the comet, and the check, over the `fast`, `base` and `slow` tokens with `smooth`, `standard` and `ease-out`. Under Reduce Motion the comet is hidden and the fill and check do not animate. | `[data-motion]` on the step |
| View transitions | [`home-send-transition.css`](../../../apps/app/src/views/home-orientation/home-send-transition.css) | `html[data-home-send="travel"]`: every `::view-transition-*` group over `slow` `smooth`. `html[data-home-send="reduced"]`: the root crossfade over `fast` `standard`. | `data-home-send` on `html` |

## Named classes

| Class | Where | Motion | Reduce Motion |
| --- | --- | --- | --- |
| `.omnyo-stagger-item` (`STAGGER_ITEM_CLASS`) | `app.css` | `omnyo-stagger-in`, `base`, `ease-out`; delay `min(index, count - 1) × min(stagger, fast / max(count - 1, 1))` from `--omnyo-stagger-index` and `--omnyo-stagger-count` | Off |
| `.omnyo-step-enter` (`STEP_ENTER_CLASS`) | `app.css` | Fade `base` `ease-out` plus travel `slow` `smooth`; `[data-step-direction="back"]` reverses | Fade in only, `fast` `standard` |
| `.omnyo-step-exit` (`STEP_EXIT_CLASS`) | `app.css` | `pointer-events: none`; fade `fast` `standard` plus travel `fast` `ease-in` | Fade out only, `fast` `standard` |
| `.omnyo-check-draw` (`SUCCESS_CHECK_DRAW_CLASS`) | `app.css` | Stroke draw `base` `snappy`, delayed `fast / 3` | Off |
| `.omnyo-check-badge` (`SUCCESS_CHECK_BADGE_CLASS`) | `app.css` | Badge scale-in `base` `snappy` | Off |
| `.omnyo-card-lift` (`CARD_LIFT_CLASS`) | `app.css` | `translate` `base` `smooth`; `::after` shadow (`--shadow-card-hover`) fades `base` `standard`; under `(hover: hover)` it lifts 1 px; `:active` returns over `fast` | No lift; the shadow still fades in |
| `.animate-shine`, `.animate-shine-icon` | `theme.css` | A 1 s sweep through the animated mask `shine-sweep.png`; off under `[inert]` and `[aria-hidden="true"]` | Off |
| `.animate-indeterminate-progress` | `theme.css` | `indeterminate-progress 1.5s var(--motion-ease-in-out) infinite` | Static half-width bar |
| `.omnyo-spotlight` states | `app.css` | Opens with a `fast` fade on `ease-out` and a `slow` rise from 8 px and 0.97 scale on `smooth`. Closes over `dismiss` on `standard`. Send lifts over `fast` on `ease-in`. | Fade over `fast` |
| Sonner toasts | `app.css` | Stacking on `smooth`, fades on `standard`; `.omnyo-instant-toast` has no transition | |

While a panel group is resizing (`[data-group][data-resizing]` or a custom
divider with `[data-dragging]`), its panels transition only `opacity`.
While `body.sidebar-resizing`, the
sidebar gap and panel transitions are `0ms !important`.

Named loops keep their own literal timing beside their keyframes. The list is
in [`DESIGN.md`, Durations](../../../DESIGN.md#durations) and in the guard's
`NAMED_LOOP_PATTERN`.

## `motion.ts`

Every export. "Refs" counts references (imports included) in app / plugins /
standalone plugins, then in shared-ui, tests and stories excluded.

| Export | Kind | Value or effect | Refs |
| --- | --- | --- | --- |
| `usePrefersReducedMotion` | hook | Re-export from `hooks/use-media-query`: `true` while `(prefers-reduced-motion: reduce)` matches | 19 / 6 / 0; 9 |
| `MOTION_EASE` | object | `standard`, `inOut`, `in`, `out`, `sheet`, `smooth`, `snappy` → `"var(--motion-ease-…)"` strings. WAAPI cannot parse them; use `resolveMotionEase`. | 11 / 0 / 0; 4 |
| `MotionEaseName` | type | Keys of `MOTION_EASE` | 0 |
| `MOTION_DURATION_MS` | object | Shared [durations](#durations) in milliseconds, re-exported from `design-tokens.ts`. | 53 / 10 / 0; 10 |
| `HOVER_DELAY_MS` | object | Shared [hover delays](#hover-delays) in milliseconds, re-exported from `design-tokens.ts`. | 8 / 3 / 2; 9 |
| `TRANSITION_FALLBACK_SLACK_MS` | number | `50`. Added to a duration for a `transitionend` fallback timer. | 14 / 8 / 0; 4 |
| `CONTROL_HOVER_TRANSITION` | class | `transition-colors duration-(--motion-duration-fast)` | 85 / 18 / 0; 15 |
| `CONTROL_PRESS_TRANSITION` | class | Transitions `color, background-color, border-color, outline-color, text-decoration-color, fill, stroke` over `fast` `standard` and `scale` over `base` `snappy`; `active:` all `fast` | 45 / 13 / 0; 2 |
| `CONTROL_PRESS_FEEDBACK` | class | Fine pointer: `active` paints `--state-active` as a background image. Coarse pointer with motion allowed: `active` scales to 0.97. Neither while `data-[state=open]`. | 48 / 13 / 0; 7 |
| `LIST_HOVER_TRANSITION` | class | `transition-none motion-safe:active:not-data-[state=open]:scale-100`. Rows change at once. | 47 / 14 / 0; 20 |
| `TOGGLE_COLOR_TRANSITION` | class | Fill and border change over `toggle` on `standard`. | 0; 4 |
| `TOGGLE_THUMB_TRANSITION` | class | Switch thumb travels over `toggle` on `snappy` and snaps under Reduce Motion. | 0; 2 |
| `TOGGLE_MARK_TRANSITION` | class | Checkbox marks and radio dots fade and scale over `toggle` on `snappy`. Reduce Motion keeps the fade. | 0; 2 |
| `SEGMENTED_INDICATOR_TRANSITION` | class | The indicator slides over `toggle` on `smooth` and snaps under Reduce Motion. | 0; 4 |
| `REVEALED_CONTENT_MOTION` | class | `animate-in fade-in-0 duration-(--motion-duration-base)`. Rows revealed by Show more. | 8 / 0 / 0; 0 |
| `STAGGER_ITEM_CLASS` | class | `"omnyo-stagger-item"` | through `getStaggerItemProps` |
| `CARD_LIFT_CLASS` | class | `"omnyo-card-lift"` | 0; 2 (`Card variant="interactive"`) |
| `SUCCESS_CHECK_DRAW_CLASS` | class | `"omnyo-check-draw"` | 0; 2 |
| `SUCCESS_CHECK_BADGE_CLASS` | class | `"omnyo-check-badge"` | 0; 2 |
| `STEP_ENTER_CLASS` | class | `"omnyo-step-enter"` | 0; 2 |
| `STEP_EXIT_CLASS` | class | `"omnyo-step-exit"` | 0; 2 |
| `PROGRESS_FILL_TRANSITION` | class | `transition-transform`, `slow`, `smooth`; `motion-reduce:transition-none` | 0; 8 |
| `StaggerItemStyle` | interface | `CSSProperties` with `"--omnyo-stagger-index"` and `"--omnyo-stagger-count"` strings | 0 |
| `getStaggerItemStyle(index, count)` | function | `{ "--omnyo-stagger-index": max(0, index), "--omnyo-stagger-count": max(1, count) }` as strings | through `getStaggerItemProps` |
| `getStaggerDelayMs(index, count)` | function | `0` when `count <= 1` or `index <= 0`; else `round(min(index, count - 1) × min(30, 150 / (count - 1)))`. The last item starts within 150 ms. | 0 (tests) |
| `getStaggerItemProps(index, count, enabled)` | function | `{}` when not enabled; else `{ className: STAGGER_ITEM_CLASS, style }` | 4 / 5 / 0 |
| `useChangedSinceMount(value)` | hook | `true` once `value` differs (`Object.is`) from its first render. Gate arrival motion on it so first paint does not animate. | 4 / 0 / 0 |
| `DISCLOSURE_CHEVRON_TRANSITION` | class | `transition-transform`, `expand`, `smooth`; `motion-reduce:transition-none` | 36 / 36 / 0; 12 |
| `getDisclosureDurationMs(expanding)` | function | `130` expanding, `100` collapsing | 10 / 0 / 0 |
| `getDisclosureDurationClass(expanding)` | function | `duration-(--motion-duration-expand)` or `duration-(--motion-duration-collapse)` | 3 / 0 / 0 |
| `getDisclosureRevealClass(expanded)` | function | `grid transition-[grid-template-rows,opacity] ease-(--motion-ease-smooth)`; expanded `grid-rows-[1fr] opacity-100` over `expand`, collapsed `pointer-events-none grid-rows-[0fr] opacity-0` over `collapse`. Reduced motion keeps only the fade. | 12 / 11 / 2; 2 |
| `FLOATING_MENU_MOTION` | class | Moves 4 px from the trigger and scales from 0.97 over `floating`. Fades out over `dismiss`. | 0; 6 |
| `FLOATING_POPOVER_MOTION` | class | Uses `FLOATING_MENU_MOTION` for popovers and hover cards. | 8 / 0 / 0; 4 |
| `FLOATING_FADE_MOTION` | class | Context menus and submenus appear in place over `floating` and fade out over `dismiss`. | 0; 2 |
| `TOOLTIP_MOTION` | class | `delayed-open` fades, scales from 0.97 and moves 4 px over `floating`. `instant-open` skips the entrance. Both fade out over `dismiss`. | 0; 2 |
| `MODAL_OVERLAY_MOTION` | class | Scrim fade in and out | 2 / 0 / 0; 4 |
| `MODAL_CONTENT_MOTION` | class | Fade and `zoom-in-95` in; fade and `zoom-out-95` out | 2 / 0 / 0; 4 |
| `COLLAPSIBLE_CONTENT_MOTION` | class | `overflow-hidden data-[state=open]:animate-collapsible-down data-[state=closed]:animate-collapsible-up` | 0; 2 |
| `SORTABLE_TRANSITION` | object | `{ duration: 250, easing: MOTION_EASE.smooth }` | 0 (only `getSortableTransition` reads it) |
| `getSortableTransition(reducedMotion)` | function | `null` under Reduce Motion, else `SORTABLE_TRANSITION` | 7 / 2 / 0; 2 |
| `getSortableDropAnimation(reducedMotion)` | function | `null` under Reduce Motion or when `smooth` cannot be resolved; else `{ duration: 250, easing: <resolved smooth curve> }` for dnd-kit's WAAPI drop | 2 / 0 / 0 |
| `prefersReducedMotion()` | function | Reads `(prefers-reduced-motion: reduce)` once (`getMediaQuerySnapshot`) | 41 / 0 / 0; 2 |
| `getDragSettleMs(remainingFraction, reducedMotion, maxMs = 160)` | function | `0` under Reduce Motion or when 1% or less remains; else `round(min(maxMs, max(60, maxMs × remaining)))` | 2 / 0 / 0; 3 |
| `SpringMotion` | type | `{ response, dampingRatio, durationMs }` (SwiftUI terms; settled within 0.5% at `durationMs`) | 3 / 0 / 0 |
| `MOTION_SPRING` | object | `{ drawer: { response: 0.4, dampingRatio: 0.86, durationMs: 450 } }` | 0 (only tests: `motion-spring.test.ts`, `AppNavRail.test.tsx`, `AppLayoutSidebar.test.tsx`) |
| `projectGestureMomentum(velocityPerSecond)` | function | Where a release coasts under scroll-view deceleration 0.998 | 3 / 0 / 0 |
| `springPositionAt(spring, timeSec, initialVelocity = 0)` | function | Normalised spring position, 0 to 1 | 3 / 0 / 0 |
| `springEasing(spring, initialVelocity = 0)` | function | The spring as a CSS `linear()` string, 41 stops; velocity clamped to ±30 | 2 / 0 / 0 |
| `dragSettleTransition(properties, ms)` | function | `"none"` when `ms <= 0`; else `"<property> <ms>ms var(--motion-ease-sheet)"` joined with commas | 3 / 0 / 0; 3 |
| `resolveMotionEase(name, element = document.documentElement)` | function | The computed value of the token for WAAPI and canvas; `""` when unresolved (skip the animation then) | 4 / 1 / 0; 2 |

The compact sidebar drawer uses `SIDEBAR_MOBILE_SPRING` in
[`sidebar.tsx`](../../../apps/app/src/components/ui/sidebar.tsx).
It has a 0.14 s response, 0.92 damping and a 100 ms duration.

### `sortable-motion.ts`

| Export | Kind | Effect |
| --- | --- | --- |
| `useSidebarSortable({ id, disabled, displace = true })` | hook | Wraps dnd-kit's `useSortable` with `getSortableTransition(usePrefersReducedMotion())`. Returns `{ dragBindings, isOver, setNodeRef, style }`. A dragged row gets `opacity: 0.8`; with `displace` it also gets `position: relative` and `zIndex: 100` and its `transform` and `transition`. Used by `AppNavRail.tsx`, `NewTabActions.tsx`, `SidebarFooterSettings.tsx`. |
| `SidebarSortableDragBindings` | interface | `{ attributes, disabled, isDragging, listeners, setActivatorNodeRef }` for the drag handle. |

### Media query helpers

[`hooks/use-media-query.ts`](../../../packages/shared-ui/src/components/ui/hooks/use-media-query.ts)
exports `REDUCED_MOTION_QUERY` (`"(prefers-reduced-motion: reduce)"`),
`DARK_COLOR_SCHEME_QUERY`, `subscribeMediaQuery`, `getMediaQuerySnapshot`,
`useMediaQuery` and `usePrefersReducedMotion`. Read Reduce Motion through
`prefersReducedMotion()` or `usePrefersReducedMotion()`, never an inline
`matchMedia` string.

## Reduce Motion, coarse pointer, forced colours and palettes

- **Reduce Motion.** `theme.css` remaps `--motion-ease-snappy` to
  `--motion-ease-smooth` and redefines `omnyo-motion-enter`, `-exit`,
  `omnyo-accordion-*` and `omnyo-collapsible-*` as opacity only, so
  `animate-in`, `animate-out` and Radix disclosures crossfade by themselves.
  The `app.css` named classes, `.animate-shine*` and the indeterminate bar
  turn off. JavaScript helpers return `0`, `null` or `"none"`. Spinners keep
  spinning. Rules: [`DESIGN.md`, Implementation rules](../../../DESIGN.md#implementation-rules).
- **Coarse pointer.** `CONTROL_PRESS_FEEDBACK` presses by painting
  `--state-active` on a fine pointer and by scaling to 0.97 on a coarse
  pointer (motion allowed). `.omnyo-card-lift` lifts only under
  `(hover: hover)`.
- **Forced colours.** No motion token changes.
- **Palettes and themes.** Built-in palettes set no motion token. A custom
  theme may set any `--motion-*` in `:root`
  ([`theming.md`](../../../plugins/omnyo-guide/skills/omnyo-cli/references/theming.md)).
  `MOTION_DURATION_MS` and the timers that read it stay fixed.

## Raw value → token

Counted with `rg` over `apps/app/src`, `plugins` and `standalone-plugins`,
tests and stories excluded, on 17 Dec 2026. Migration families:
[motion-values](../migration/motion-values.md) and
[token-fallbacks](../migration/token-fallbacks.md).

### Classes and scripts

| Raw value | Count | Replace with | Examples |
| --- | --- | --- | --- |
| `duration-250` | 2 | `duration-(--motion-duration-base)` | `standalone-plugins/workspace-github/components/repository-settings.tsx:293`, `:296` |
| `duration-150` | 1 | `duration-(--motion-duration-fast)`; the transition is on `max-width`, which `DESIGN.md` says snaps: ask | `ChatWidthSetting.tsx:70` |
| `transition-all` | 2 | `PROGRESS_FILL_TRANSITION` with a `scale-x` fill, or `Progress` | `plugins/team-chat/app/SlackImportView.tsx:1223`, `:1550` |
| `transition` (bare, in a class list) | 2 | `CONTROL_PRESS_TRANSITION` (they change background and scale on press) | `MacosAppDragTile.tsx:80`, `MacosSpotlightSection.tsx:174` |
| `cubic-bezier(0.25, 0.1, 0.25, 1)` in a script | 1 | `MOTION_EASE.standard`, or `resolveMotionEase("standard")` for WAAPI | `plugins/ask-user-question/src/sidebar/callback-links-dom.ts:106` |
| `cubic-bezier(0.45, 0, 0.55, 1)` | 1 | No token: ask (nearest `in-out`) | `plugins/ask-user-question/src/sidebar/callback-links-dom.ts:160` |
| `cubic-bezier(0, 0, 0.58, 1)` in a script | 1 | `MOTION_EASE.out` | `plugins/agent-annotations/page-script.ts:126` |
| `matchMedia("(prefers-reduced-motion: reduce)")` | 5 | `prefersReducedMotion()` / `usePrefersReducedMotion()` | `OnboardingIntro.tsx:24`, `standalone-plugins/canvas/components/project.tsx:1096`, `panel.tsx:494`, `world.tsx:1529`, `standalone-plugins/chime/client-audio.ts:104` |
| `ease-(--motion-ease-smooth)` 18 and `ease-smooth` 6 (also `snappy`, `standard`) | 24+ | Either; they compile the same. See the `cn()` note above. | |

### Plain CSS

Plugins repeat a token's value as its fallback 109 times
(`var(--motion-…, <value>)`): 107 in standalone plugins (106 in stylesheets
and `standalone-plugins/canvas/lib/frame-styles.ts:91`) and 2 in plugins
(`plugins/ask-user-question/src/sidebar/callback-links-dom.ts:106`). A correct
fallback can stay; a wrong one changes the motion when the host is missing,
and the host always defines the token.

| Raw value | Count | Replace with | Examples |
| --- | --- | --- | --- |
| `var(--motion-duration-fast, 150ms)` | 38 | Correct; drop the fallback when you touch the line | `standalone-plugins/canvas/app.css:392`, `plugins/ask-user-question/src/sidebar/callback-links-dom.ts:106` |
| `var(--motion-ease-standard, cubic-bezier(0.25, 0.1, 0.25, 1))` | 24 | Correct | `standalone-plugins/sentry/src/ui/style.css:520` |
| `var(--motion-duration-base, 250ms)` | 9 | Correct | `standalone-plugins/canvas/app.css:168`, `standalone-plugins/chat-topics/app.css:1416` |
| `var(--motion-ease-out, cubic-bezier(0, 0, 0.58, 1))` | 8 | Correct | `standalone-plugins/canvas/app.css:169`, `standalone-plugins/canvas/project.css:1101` |
| `var(--motion-ease-standard, ease)` 6, `var(--motion-ease-out, ease-out)` 4, `var(--motion-ease-in-out, ease-in-out)` 1 | 11 | Correct (the keywords equal the tokens) | `standalone-plugins/canvas/app.css:423`, `:1046`, `:1222` |
| `var(--motion-ease-in-out, cubic-bezier(0.42, 0, 0.58, 1))` | 4 | Correct | `standalone-plugins/canvas/app.css:355`, `standalone-plugins/sentry/src/ui/style.css:530` |
| `var(--motion-duration-stagger, 30ms)` | 1 | Correct | `standalone-plugins/chat-topics/app.css:1445` |
| `var(--motion-duration-fast, 120ms)` | 6 | `var(--motion-duration-fast)` (wrong fallback) | `standalone-plugins/canvas/app.css:1093`, `:1206` |
| `var(--motion-duration-base, 200ms)` | 4 | `var(--motion-duration-base)` (wrong fallback) | `standalone-plugins/canvas/project.css:1100`, `:1150` |
| `var(--motion-ease-smooth, cubic-bezier(0.32, 0.72, 0, 1))` | 1 | `var(--motion-ease-smooth)`; the fallback is the sheet curve | `standalone-plugins/chat-topics/app.css:1417` |
| `var(--motion-ease-smooth, ease)` | 1 | `var(--motion-ease-smooth)` | `standalone-plugins/chat-topics/app.css:1791` |
| `var(--motion-ease-smooth, cubic-bezier(0.42, 0, 0.58, 1))` | 1 | `var(--motion-ease-smooth)` | `standalone-plugins/sentry/src/ui/style.css:395` |
| `var(--motion-ease-standard, cubic-bezier(0.2, 0, 0, 1))` | 1 | `var(--motion-ease-standard)` | `standalone-plugins/skill-discovery/app.css:1520` |
| Literal timings in transitions: `transform 160ms`, `background 120ms`, `transform 120ms`, `opacity 160ms`, `transition-duration: 350ms`, `transition-duration: 120ms, 160ms, 160ms`, `--ct-fade-top 0.15s` | 8 | `fast` (120 to 160 ms) or `slow` (350 ms) | `standalone-plugins/canvas/app.css:355`, `:894`, `:909`, `:1046`, `standalone-plugins/canvas/project.css:299`, `standalone-plugins/chat-topics/app.css:53`, `:2136` |
| Literal one-shot animations: `cnv-project-jump 350ms ease`, `ctf-changed-flash 1s ease-out`, `ct-hint-in 0.12s ease-out`, `sd-modal-in 140ms`, `report-bug-*` 260 to 580 ms with `cubic-bezier(0.16, 1, 0.3, 1)` and `cubic-bezier(0.22, 1, 0.36, 1)`, `report-bug-auto-close-bar 1250ms` | 10 | Tokens for duration and curve; the report-bug success animation and the 1.25 s auto-close bar: ask | `standalone-plugins/canvas/project.css:1441`, `standalone-plugins/chat-topics/app.css:1666`, `:2175`, `standalone-plugins/skill-discovery/app.css:1520`, `standalone-plugins/report-bug/app.css:123`, `:136`, `:142`, `:156`, `:160`, `:178` |
| Spinner and shimmer loops: `bt-spin 1.2s`, `cnv-project-spin 900ms`, `pa-spin 1s`, `ct-status-spin 0.85s` and `1s`, `ct-spin 1s`, `stm-brief-spin 1s`, `pa-sweep 1.4s`, `sd-shimmer 1.2s ease-in-out`, `report-bug-shimmer 1.1s` | 11 | Keep as named loops, or use `animate-spin`; ask for one spin speed | `standalone-plugins/branch-tree/app.css:198`, `standalone-plugins/canvas/project.css:124`, `standalone-plugins/chat-topics/app.css:816`, `:1372`, `:2438` |
| `omnyo-composer-glow-pulse 3.2s ease-in-out` | 1 | Keep the 3.2 s loop; `var(--motion-ease-in-out)` for the curve | `app.css:1446` |

## Rules

[`DESIGN.md`, Implementation rules](../../../DESIGN.md#implementation-rules)
is the full list. The ones a migration touches most:

- Durations with `duration-(--motion-duration-*)` or `MOTION_DURATION_MS`;
  curves with the `ease-*` utilities, `ease-(--motion-ease-*)` or
  `MOTION_EASE`.
- Name the transitioned properties. Never `transition-all` or a bare
  `transition`.
- Set `will-change` only while the element is open or being dragged, and
  clear it after. Examples: `willChange: open && !reducedMotion ? "transform" : undefined`
  (`packages/shared-ui/src/components/ui/responsive-overlay.tsx:1237`), or
  save the old value, set it and restore it around the glide
  (`apps/app/src/components/promptbox/prompt-box-height-glide.ts` 19, 35,
  45). A standing `will-change` keeps a compositor layer for the element's
  whole life. [Motion values](../migration/motion-values.md) counts the
  standing ones (variant H); the commented ones are under
  [Open questions](#open-questions).
- Use `CONTROL_*` for hover and press, `TOGGLE_*` for choice controls,
  `LIST_HOVER_TRANSITION` for rows, the `FLOATING_*`, `TOOLTIP_MOTION` and
  `MODAL_*` classes for overlays, `getDisclosureRevealClass` for in-flow
  disclosure, the sortable helpers for dnd-kit.
- `MOTION_EASE` values are `var()` strings; resolve them with
  `resolveMotionEase` for WAAPI and skip the animation on `""`.
- Use `MOTION_DURATION_MS` for timers coupled to animations. Add
  `TRANSITION_FALLBACK_SLACK_MS` for a fallback. Under Reduce Motion,
  match the remaining fade or finish immediately if nothing animates.
- Plugins use the same tokens and helpers and never redefine the host
  keyframes.

## Guards

| Guard | Checks | Scope |
| --- | --- | --- |
| [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts), "theme.css motion tokens" | JavaScript durations equal the CSS tokens; every `MOTION_EASE` value is a `cubic-bezier` or `linear()`; `smooth` never exceeds 1; `snappy` overshoots by at most 1%; retired aliases resolve; Reduce Motion remaps `snappy`; reduced disclosure keyframes have no height; defaults re-asserted unlayered; `animate-in` and `animate-out` use the Omnyo keyframes | `theme.css`, `motion.ts` |
| [`motion-literals.test.ts`](../../../apps/app/src/components/ui/motion-literals.test.ts) | Shared floating and toggle timings, reduced-motion control behaviour, literal timings in CSS `animation`/`transition` declarations (except `NAMED_LOOP_PATTERN`), bare easing keywords, `cubic-bezier()` outside a `--motion-ease-*` line, numeric `duration-N` / `delay-N`, `duration-[Nms]`, `transition-all`, a bare `transition` class, literal timing inside `[transition:…]` and inline timing strings | `apps/app/src` and `packages/shared-ui/src`, test files excluded. Plugins are not checked. |
| [`control-press-css.test.ts`](../../../apps/app/src/components/ui/control-press-css.test.ts) | `CONTROL_PRESS_FEEDBACK` compiles to fine-pointer paint and coarse-pointer scale | |
| [`motion-spring.test.ts`](../../../apps/app/src/components/ui/motion-spring.test.ts) | The drawer spring settles, barely overshoots, carries flick velocity; momentum projection | `MOTION_SPRING.drawer` |
| [`motion-stagger.test.ts`](../../../apps/app/src/components/ui/motion-stagger.test.ts) | Stagger step, last item within `fast`, a single item never delayed | `getStaggerDelayMs` |

Run the app's focused Vitest tests to check the motion contract. The
[hover hook tests](../../../apps/app/src/components/ui/hooks/use-hover-popover.test.tsx)
cover immediate activation while a preview is pending. The
[frame sampling tests](../../../apps/app/src/lib/user-activity.test.ts)
check that slow frames skip short exits.

## Open questions

- **Owner:** keep or remove `MOTION_SPRING.drawer` (0.4 / 0.86 / 450 ms,
  `motion.ts`). Only tests read it, and it ships in
  `packages/plugin-registry/r/motion.json`. **Until decided:** leave it in
  place and do not use it in new code; a sheet uses
  [Dialog](../components/dialog.md), which is a sheet on phones, and anything
  hand-built that slides from an edge uses `ease-sheet` with
  `--motion-duration-sheet`.
- **Two spellings for the custom curves.** `cn()` does not register
  `ease-smooth`, `ease-snappy`, `ease-sheet`, `ease-standard` or `ease-panel`
  with `tailwind-merge`, so `cn("ease-out", "ease-smooth")` keeps both, while
  `ease-(--motion-ease-smooth)` merges. **Until decided:** write
  `ease-(--motion-ease-*)` in new and migrated code (it merges, and it is the
  more common form: 8 in shared-ui and 18 in the app against 2 and 12); leave
  existing `ease-smooth` classes alone unless a `cn()` call combines them with
  another curve.
- **Owner:** `DESIGN.md` says "Apply `will-change` only while open or
  dragging." Some layers stand on purpose, each with a comment:
  `.animate-shine` (`theme.css:2047`; the comment at 2034 says why, and
  `theme.css` 2068 and 2095 release it when hidden or under Reduce Motion),
  the working sheen (`app.css` 1177, 1494, on an infinite loop) and the phone
  drawer's `will-change: filter` (`app.css:2180`). The same phone drawer's
  scrim, veil, panel and shelf stand with no comment (`sidebar.tsx` 2379,
  2396, 2421, 2907, on compact screens). The other standing layers (the
  voice controls, Canvas, Chat Topics) are no exception;
  [Motion values](../migration/motion-values.md) moves them as variant H.
  Are a looping animation and a drawer that must not repaint exceptions to
  the rule? **Until decided:** keep the commented layers, leave the four
  `sidebar.tsx` lines, and add no new standing `will-change`.
