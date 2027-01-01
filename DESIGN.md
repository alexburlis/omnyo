# Omnyo design

Omnyo's chrome is achromatic ink over canvas with a few semantic tints. On
desktop the work sits on one rounded 16 px card over a darker window backdrop.
The default dark palette, Onyx, uses a solid sidebar and window backdrop.
In light mode and other palettes, macOS shows the system window material. On web, Windows and Linux the backdrop is opaque. When the
user picks a macOS accent colour in System Settings, focus rings, checked
controls, menu highlights and the keyboard-focused sidebar selection use that
colour. Under Multicolor, the macOS default, they use Omnyo ink. Surfaces, text
and chrome backgrounds keep their own colours. It should feel like a first-party
Apple app running in WebKit: quiet, precise and fast. This file owns the motion
system and the shared component roles.
Colour, typography, radius and row metrics live in [`apps/app/src/components/ui/theme.css`](apps/app/src/components/ui/theme.css),
which is the source of truth for every token named here;
[`design-explorations/_brand.md`](design-explorations/_brand.md) summarises
those visual tokens for explorations.

## Delegation and intervention

- Reuse shared tabs, search and workspace controls when the behavior matches. Keep the selected source visible when labels collide. If it disconnects, preserve the draft and require an explicit replacement.
- Show the target, progress and next automatic step. In Minimalist mode fold successful setup into Activity. Keep warnings, outcomes and decisions visible. Reserve **Needs you** for actions only the person can take.
- Keep Stop reachable in a narrow composer. Move secondary tools into More first. Keep inspection and redirection available while queued or running. Explain any point after which an effect can no longer be cancelled.
- For a restart queued until idle, keep Force restart available. Identify the machine and affected chats before confirmation. Cancelling must leave the queued restart intact. Test both cancellation and confirmation, including the state after reconnect.
- Check the same job from the UI and the machine-readable interface. Match the target, pending effect, risk, allowed actions and final result. Show enough evidence to verify the result without reading the full transcript.

## Interface detail

Minimalist keeps the active conversation, controls and decisions in view.
Reveal routine activity on demand. Keep the composer expanded in new and
existing chats. Focusing or leaving the editor keeps its controls in place.
Detailed surfaces workspace, progress and usage information where it belongs.
Both presets keep approvals, failures, queues, Stop and manual disclosures
available. Neither changes permissions or which work runs. Each detail can be
changed independently in Appearance or the relevant context menu. Applying
either preset again requires confirmation and preserves app order and pins.
Use individual preferences for rendering. The document's `data-interface-detail`
records the base preset, while the chat and Git attributes reflect overrides.

## Chat navigation

Wide conversations with at least three user prompts use one vertical scrubber at the right edge. The quiet track is 3 px wide inside a 36 px target. The 28 px thumb follows the prompt that owns the visible reply. Each prompt occupies an equal interval, independent of reply length. On hover or keyboard focus, show the scale, the selected dot and an immediate portaled preview with the prompt number and up to three lines of the prompt. Keep the thumb at the reading position until the jump. Use the shared floating surface with 12 px corners for this two-part preview.

Drag to preview, release to jump. The wheel and arrow keys step one prompt at a time. Page Up and Page Down step ten. Home and End reach the limits. Enter or Space commits and Escape cancels. Keep the full outline available from the thread menu, including in compact panes.

## Motion

Motion explains what happened. It shows where something came from, where it
went and what caused it. It never decorates, never makes the owner wait and
never competes with the content. When in doubt, use less.

### Principles

- **Physical, not theatrical.** Things move from where they come from: an
  overlay grows out of its trigger, a sheet slides in from its edge, a row
  folds into the space it leaves. Travel is short (4–8 px), scale changes are
  small (0.95–0.98), and nothing spins, flips or zooms from nothing.
- **Springs for travel, curves for fades.** Anything that travels between two
  resting places (panels, disclosures, reorders, morphs) settles on a
  critically damped spring. Fades and colour changes use the Core Animation
  default curve.
- **Quick in, quicker out.** Entrances decelerate and take a little longer;
  exits are shorter and get out of the way. Edge sheets are symmetric.
- **No overshoot on chrome.** Only small controls (press release, switch
  thumb, checkbox mark, copy check) may overshoot, by at most 1%. Nothing
  bounces.
- **Never block.** A chosen action runs immediately; its surface animates
  away afterwards. Input is never held for a transition.
- **Quiet by default.** Anything the owner does many times a minute (list
  hover, selection, typing, streaming, live counters) does not animate. The
  one exception is the fading tail of a streamed reply (see **Streamed reply
  tail** below), which makes text arrive instead of jump.
- **Owner-initiated moments may carry a little more.** When the owner
  deliberately opens, reveals, advances or confirms something (expands a
  group, shows a set of cards, steps a flow forward, saves), the result may
  stagger in, travel along the step axis, draw a confirmation check or lift
  a clickable card. These still use the tokens and owners below, stay short
  (the last staggered item starts within 150 ms), never block input and never
  play on first paint or for changes the system makes on its own.
- **Reduce Motion is a first-class mode.** Travel and scale become a short
  crossfade, layout snaps, loops stop. Loading spinners keep spinning.
  Chat Topics rings and the timeline working dot stay visible and still.

### Tokens

Set durations in `MOTION_DURATION_MS` and hover delays in `HOVER_DELAY_MS`
in [`design-tokens.ts`](packages/shared-ui/src/components/ui/design-tokens.ts).
Run `pnpm design:sync` after changing those values. It writes the
`--motion-duration-*` tokens to the unlayered `:root` in
[`theme.css`](apps/app/src/components/ui/theme.css), where the easing curves
also live. The app and plugins share these values through
[`motion.ts`](packages/shared-ui/src/components/ui/motion.ts). Import from
`@omnyo/shared-ui/motion` in the app or `@/components/ui/motion` in plugins.

#### Curves

| Token                    | Utility       | Value                                                       | Use                                                                                                                                                                                                                              |
| ------------------------ | ------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--motion-ease-standard` | default       | `cubic-bezier(0.25, 0.1, 0.25, 1)` (Core Animation default) | Colour, opacity, hover and focus; overlay entrances and in-place exits; reduced-motion crossfades. Plain `transition-*` and `animate-in`/`animate-out` use it.                                                                   |
| `--motion-ease-out`      | `ease-out`    | `cubic-bezier(0, 0, 0.58, 1)`                               | Opacity-led arrival of content in place: streamed blocks, new rows and cards, scrims, the spotlight fade-in.                                                                                                                     |
| `--motion-ease-in`       | `ease-in`     | `cubic-bezier(0.42, 0, 1, 1)`                               | Only exits that travel away along their axis: the launcher's send lift, a notice dismissed off its edge, a queued row leaving toward the thread.                                                                                 |
| `--motion-ease-in-out`   | `ease-in-out` | `cubic-bezier(0.42, 0, 0.58, 1)`                            | Symmetric and looping motion only: pulse, jiggle, hero drift, indeterminate sweep, sparkle. Never for reveals or travel.                                                                                                         |
| `--motion-ease-smooth`   | `ease-smooth` | `linear(…)`: SwiftUI `.smooth` spring, bounce 0             | Travel and layout: sidebar and right-panel slides, every expand and collapse, sortable displacement and drop, FLIP morphs, view transitions, toast stacking, digit rolls. Reaches 90% at half its duration and never overshoots. |
| `--motion-ease-snappy`   | `ease-snappy` | `linear(…)`: SwiftUI `.snappy` spring, bounce 0.15          | Small controls only: press release, switch thumb, checkbox mark, copy-to-check glyph. Peaks at 1.0062. Reduce Motion remaps it to `smooth`.                                                                                      |
| `--motion-ease-sheet`    | `ease-sheet`  | `cubic-bezier(0.32, 0.72, 0, 1)` (iOS sheet)                | Edge sheets and drawers, and settling after a drag, where the steep start continues the finger's velocity.                                                                                                                       |

The compact sidebar drawer runs a live spring instead of a token curve:
`SIDEBAR_MOBILE_SPRING` (response 0.14 s, damping 0.92, duration 100 ms). A
finger drives it 1:1 from a 6 px intent threshold anywhere across the viewport
while an `18px` full-bleed frosted glass blur softens the zooming page and a
separate feathered tint veil sweeps across the viewport (no hard vertical edge
during swipes, uniform edge-to-edge glass once open) as the borderless menu
drifts in (`64px` travel, `0.975 -> 1` optical scale) from soft focus (`5px`
blur, clearing early by 45% drag) into crisp clarity; on release,
`springEasing()` samples the spring as a `linear()` easing with smoothed release
velocity as its initial velocity. Whether a swipe opens or closes comes from
projecting the release under scroll-view deceleration (0.998), as UIKit does,
paired with Taptic detents (`selection` at threshold crossing, `impact-light` on
commit and tap).

Both springs are sampled from Apple's spring model (mass 1, stiffness
(2π/d)², damping 4π(1 − bounce)/d) with the CSS duration set to 1.25× the
perceptual duration, so one `linear()` string serves every duration. They need
WebKit 17.2 or later, which every supported client has.

`--motion-ease-panel` and `--motion-ease-spring` are retired aliases of
`smooth` and `snappy`. They stay so that separately built plugins and themes
keep resolving; new code does not use them.

#### Durations

| Token                        | Value  | Use                                                                                                                                                                |
| ---------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--motion-duration-floating` | 110 ms | Menu, select, popover and hover card entrances. Tooltips use this duration after their hover delay.                                                                |
| `--motion-duration-dismiss`  | 80 ms  | Floating surface exits and Spotlight dismissal.                                                                                                                    |
| `--motion-duration-expand`   | 130 ms | Glance, composer panels, disclosure chevrons, accordions and inline panels opening.                                                                                |
| `--motion-duration-collapse` | 100 ms | Composer panels, accordions and inline panels closing.                                                                                                             |
| `--motion-duration-toggle`   | 140 ms | Toggle colours, switch thumb, checkbox mark, radio dot and sliding segmented indicator.                                                                            |
| `--motion-duration-fast`     | 150 ms | Hover colour, press-in, dialog and scrim exits and reduced-motion crossfades. The Tailwind default transition.                                                     |
| `--motion-duration-base`     | 250 ms | Dialog and scrim entrances, press release, sortable displacement and drop, and arrival fades. The `animate-in` default.                                            |
| `--motion-duration-slow`     | 350 ms | Spotlight rise, FLIP morphs, shared-element travel and larger reveals.                                                                                             |
| `--motion-duration-sheet`    | 160 ms | Bottom sheets and compact dialog drawers, both directions.                                                                                                         |
| `--motion-duration-drawer`   | 120 ms | The compact secondary-panel shelf and the page inset that moves with it; the ceiling of its drag settle. The compact sidebar uses `SIDEBAR_MOBILE_SPRING` instead. |
| `--motion-duration-sidebar`  | 60 ms  | Desktop left sidebar show and hide.                                                                                                                                |
| `--motion-duration-panel`    | 90 ms  | Desktop right panel show and hide.                                                                                                                                 |
| `--motion-duration-stagger`  | 30 ms  | The step between staggered items. The step shrinks for long groups so the last item always starts within `fast` (150 ms).                                          |

Click and keyboard menu activation start immediately. Hover previews wait
300 ms before opening and stay open for 160 ms after the pointer leaves, so
it can reach the content. See [Hover delays](docs/design-system/foundations/motion.md#hover-delays)
for the separate navigation and tooltip settings.

On desktop, positioned menus, dialogs and listboxes inside Radix poppers
start at full opacity. Their contents are readable on the first frame.
On pointer or key input, the app samples one frame interval.
If two frames no longer fit in `dismiss`, close floating controls and Spotlight
immediately and skip the sidebar body’s delayed hide. Keep the launcher’s send
motion. Resume normal exits on a healthy sample or after idle.

The desktop sidebar and right panel are deliberately near-instant. Their
layout snaps once and only the surface slides on the compositor, so nothing
that measures the thread runs on each frame; a longer slide would expose the
snapped layout underneath. The right panel is wider, so it travels slightly
longer. Do not slow these down without moving the content with the surface.

Named loop and highlight constants are the only other literal timings, and
each lives with its keyframes: pulse 2 s, ping 1 s, ultracode shimmer 3 s and
sparkle 1.8 s, search flash 1.6 s, count flash 1.2 s, hero drift, nav-rail
jiggle 0.3 s, caret blink, the shine sweep, and the working orb's breathe
2.4 s, ring spin 0.9 s (1.8 s while thinking), halo 2.4 s
(3.2 s while thinking) and tab sheen 3.2 s. The first-run logo intro
(`onboarding-intro.css`, `.omnyo-intro`) is a one-off brand choreography that
keeps its own timeline and expo curve with its keyframes.

### Roles

| Role                                 | Examples                                                                                             | Enter                                                                                                                                                                                                                                                        | Exit                                                                                                                                           | Reduce Motion                                                    |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| **Control hover**                    | Button fill, inputs, chips, toolbar icons                                                            | Colour over `fast` on `standard` (`CONTROL_HOVER_TRANSITION`)                                                                                                                                                                                                | Same                                                                                                                                           | Unchanged (colour only)                                          |
| **Press**                            | Buttons, app tiles, send/stop, pills                                                                 | Fine pointer: darkens in place instantly via the `--state-active` image layer, with no scale. Coarse: `:active` scales to 0.97 over `fast` on `snappy` (`CONTROL_PRESS_TRANSITION` + `CONTROL_PRESS_FEEDBACK`).                                              | Fine: the layer clears on release. Coarse: releases over `base` on `snappy`. A trigger stays still while its menu is open.                     | No scale; colour remains                                         |
| **List row hover and selection**     | Sidebar rows and their time/actions swap, menu items, select items, table and settings rows          | Instant (`LIST_HOVER_TRANSITION`). On macOS hover reveals sidebar actions. Focused selection in the active window uses accent or ink under Multicolor. Menu and select rows highlight the same way.                                                          | Instant                                                                                                                                        | Same                                                             |
| **Small control state**              | Toggle, switch, checkbox, radio button, segmented control                                            | Colour changes over `toggle` on `standard`. The thumb and mark use `snappy` and the segmented indicator uses `smooth`, all over `toggle`.                                                                                                                    | Same                                                                                                                                           | Thumb and indicator snap. Marks fade without scaling.            |
| **Copy confirmation**                | Copy-to-check glyph                                                                                  | Fade and scale to full size over `base` on `snappy`.                                                                                                                                                                                                         | Fade to 0.9 scale over `fast`                                                                                                                  | Opacity only                                                     |
| **Disclosure chevron**               | Tool rows, accordions, info sections, change groups                                                  | One rotating chevron over `expand` on `smooth` (`DISCLOSURE_CHEVRON_TRANSITION`). Keep the same icon mounted.                                                                                                                                                | Same                                                                                                                                           | Instant                                                          |
| **Expand and collapse**              | Accordion, Collapsible, `HeightTransition`, `ExpandablePanel`, composer banner stack, workflow cards | Height or grid rows plus opacity over `expand` on `smooth` (`getDisclosureRevealClass`, `getDisclosureDurationMs`, collapsible keyframes)                                                                                                                    | Over `collapse` on `smooth`                                                                                                                    | Size snaps; opacity crossfades                                   |
| **Menus**                            | Dropdown root, select, menubar                                                                       | Scale from 0.97 and move 4 px from the trigger side over `floating` (`FLOATING_MENU_MOTION`).                                                                                                                                                                | Fade over `dismiss`                                                                                                                            | Opacity only                                                     |
| **Context menus and submenus**       | Pointer context menus and submenus. On macOS, NSMenu supplies native animation.                      | Appear in place over `floating` (`FLOATING_FADE_MOTION`).                                                                                                                                                                                                    | Fade over `dismiss`                                                                                                                            | Same                                                             |
| **Tooltips**                         | Shared Tooltip, chat scrubber                                                                        | After the hover delay, fade, scale from 0.97 and move 4 px over `floating` (`TOOLTIP_MOTION`). Keyboard focus and the skip window show the tooltip immediately.                                                                                              | Fade over `dismiss`                                                                                                                            | Opacity only                                                     |
| **Popovers and anchored panels**     | Popover, hover card, selection menu, TOC outline, typeahead, notification center                     | Use the menu entrance over `floating`, with `FLOATING_POPOVER_MOTION`.                                                                                                                                                                                       | Fade over `dismiss`                                                                                                                            | Opacity only                                                     |
| **Dialogs and scrims**               | Dialog, AlertDialog, confirmations, blocking update overlays                                         | Scrim fades over `base`; content fades and scales from 0.95 over `base` (`MODAL_OVERLAY_MOTION`, `MODAL_CONTENT_MOTION`); content keeps its last children while closing                                                                                      | Over `fast`                                                                                                                                    | Crossfade                                                        |
| **Spotlight**                        | Command palette, ⌘N launcher, plugin command dialog                                                  | Fade over `fast` on `ease-out` while rising 8 px from 0.97 over `slow` on `smooth`; backdrop over `base`, except ⌘N fades its fixed blur from 25% opacity over twice `base` (`.omnyo-spotlight`)                                                             | Close over `dismiss` with a 4 px drop and 0.98 scale. Send lifts 12 px over `fast` on `ease-in`                                                | Opacity over `fast`                                              |
| **Bottom sheets and dialog drawers** | Compact Dialog, Popover, Menu and Select drawers                                                     | Slide from the edge over `sheet` on `sheet`, backdrop on the same timing; the first open slides from fully off-screen with its real height                                                                                                                   | Same curve and duration                                                                                                                        | Panel and backdrop crossfade over `fast`                         |
| **Compact side drawers**             | Compact sidebar and page inset, secondary-panel shelf                                                | Sidebar: one progress drives every layer on `SIDEBAR_MOBILE_SPRING`. The page zooms to 96 % under a backdrop that blurs to 18 px, then the panel drifts 64 px in, fades up and its content sharpens from a 5 px blur. Shelf: slides over `drawer` on `sheet` | Same, reversed; a released swipe hands its velocity to the spring                                                                              | Sidebar fades only; the shelf's layout snaps                     |
| **Gesture release**                  | Sidebar swipe, shelf dismiss, sheet handle drag, mobile tab pager                                    | Tracks the finger 1:1 with no transition                                                                                                                                                                                                                     | Settles the remaining distance over `getDragSettleMs(remaining, reduced, max)` on `sheet` (`dragSettleTransition`); timers read the same value | Tracking unchanged; settle is instant                            |
| **Desktop chrome toggles**           | Left sidebar, right panel, resize-handle fade                                                        | Layout snaps once, then the surface slides with `translate` over `sidebar`/`panel` on `smooth`; nothing moves on first paint or thread switch                                                                                                                | Same slide, then `visibility: hidden`                                                                                                          | Instant                                                          |
| **Live resize**                      | Panel, split and sidebar resize handles                                                              | No transition while dragging                                                                                                                                                                                                                                 | Detents snap; the split drop overlay fades over `fast`                                                                                         | Overlay appears instantly                                        |
| **Sortable reorder**                 | Sidebar sections and rows, panel tabs, queued messages, settings rows                                | Neighbours shift over `base` on `smooth` (`SORTABLE_TRANSITION`)                                                                                                                                                                                             | The drag overlay drops over `base` on `smooth` (`getSortableDropAnimation`)                                                                    | No displacement, no drop animation (`getSortableTransition`)     |
| **Toasts**                           | Errors, background results and Undo hints. A routine success uses the control’s check.               | Sonner's 400 ms; travel and height on `smooth`, opacity on `standard`. Archive and shelve toasts are instant (`omnyo-instant-toast`)                                                                                                                         | Same                                                                                                                                           | Sonner's reduced handling                                        |
| **Arrival of new content**           | Streamed blocks, queued cards, handoff and starting-chat rows, a Decision view for a new question    | Opacity with ≤ 6 px rise over `base` on `ease-out`; streamed blocks add a 3 px blur. Never on first paint, history load, bulk insert or per token, except the streamed reply tail                                                                            | See removal                                                                                                                                    | None                                                             |
| **Streamed reply tail**              | Assistant reply text while it streams; not tool, command or thinking output                          | The newest 16 words rise from 8% to full opacity over `base` on a cubic ease-out, staggered by arrival; one rAF sets inline opacity on those word spans only, and settled words carry no spans                                                               | None; the reply settles to plain text when streaming ends                                                                                      | Words appear at full opacity                                     |
| **Staggered arrival**                | Cards or rows the owner just revealed: a section expanded, templates shown                           | Each item fades and rises 6 px over `base` on `ease-out`, delayed by index × min(`stagger`, `fast` ÷ (n − 1)) (`getStaggerItemProps`, `.omnyo-stagger-item`); gate it with `useChangedSinceMount` so first paint never staggers                              | —                                                                                                                                              | Items appear at once                                             |
| **Step and view transition**         | Multi-step flows, a surface swapping between views                                                   | The new view fades in over `base` on `ease-out` while travelling 8 px along the step direction over `slow` on `smooth` (`StepTransition`, `.omnyo-step-enter`)                                                                                               | The old view fades over `fast` while moving 4 px the other way on `ease-in` (`.omnyo-step-exit`); it never takes input                         | Crossfade over `fast`                                            |
| **Success confirmation**             | A completed step, a saved form                                                                       | The check draws over `base` on `snappy` after a third of `fast`; its badge scales from 0.6 on `snappy` (`CheckMark`, `SuccessCheck`)                                                                                                                         | —                                                                                                                                              | The check appears already drawn                                  |
| **Clickable card hover**             | Interactive cards and template tiles; never list rows                                                | Lifts 1 px over `base` on `smooth` while a pseudo-element shadow fades in over `base` (`CARD_LIFT_CLASS`, `Card variant="interactive"`); compositor only                                                                                                     | Same; `:active` settles back over `fast`                                                                                                       | No lift; the shadow still fades                                  |
| **Progress fill**                    | Step connectors, phase meters, `Progress`                                                            | The fill scales along X over `slow` on `smooth` (`PROGRESS_FILL_TRANSITION`)                                                                                                                                                                                 | —                                                                                                                                              | Snaps                                                            |
| **Removal and fold**                 | Queued surface exit, notice leave                                                                    | —                                                                                                                                                                                                                                                            | Fades over `fast`, then height and margin collapse over `base` on `smooth`                                                                     | Removed instantly                                                |
| **Counters**                         | Queue count                                                                                          | Digits roll over `base` on `smooth`                                                                                                                                                                                                                          | Old digit rolls out                                                                                                                            | Fade over `fast`. Live timers and elapsed counters never animate |
| **Highlight flash**                  | Search and jump reveal, queue count flash                                                            | Background decays over its named constant on `standard`                                                                                                                                                                                                      | Removed on `animationend`                                                                                                                      | Search flash skipped                                             |
| **Morphs and view transitions**      | Home-send travel, thread-companion morph                                                             | `slow` on `smooth`; WAAPI resolves curves with `resolveMotionEase`                                                                                                                                                                                           | Old snapshot crossfades                                                                                                                        | Crossfade over `fast`, or skipped                                |
| **Programmatic scroll**              | Jump to latest, unread pills, tab strip chevrons, search reveal                                      | Native smooth scrolling; streaming follow is instant or the bottom-anchored rAF follow                                                                                                                                                                       | —                                                                                                                                              | `behavior: "auto"`                                               |
| **Ambient loops**                    | Chat rings, working dots, skeleton pulse, shimmer, ultracode, hero drift                             | Only while the state they describe is live; paused when hidden                                                                                                                                                                                               | Stops with the state                                                                                                                           | Stopped, with a static fallback                                  |
| **Spinners and progress**            | Loading spinners, route bar, loading bars                                                            | Spinners and determinate progress are linear; the indeterminate sweep translates on the compositor                                                                                                                                                           | Bars fade out over `fast` on completion                                                                                                        | Spinners keep spinning; the sweep becomes a static fill          |
| **Lightbox and zoom**                | Image lightbox, zoomable image                                                                       | Fade over `base`, image from 0.97; stepping crossfades over `fast`; discrete zoom over `base` on `smooth`                                                                                                                                                    | Fade over `fast`                                                                                                                               | Crossfade; zoom steps instant                                    |
| **Loading reveal**                   | `DelayedLoading`, skeletons, lazy row placeholders                                                   | Appear only after the reveal delay, then fade over `fast`                                                                                                                                                                                                    | Content replaces them with no transition                                                                                                       | Fade allowed; pulse stops                                        |
| **Charts and meters**                | Usage charts, meters, context-window ring                                                            | No animation on first paint or refresh; a per-turn ring change may move over `slow` on `smooth`                                                                                                                                                              | —                                                                                                                                              | None                                                             |

### Where nothing animates

- First paint, route load, history or bulk load, and thread switches (the
  desktop panels gate their transitions behind two frames).
- Chat lifecycle: archiving, shelving, Undo, and status changes to running,
  waiting, finished or ready to archive. The pane switches, rows move and
  status glyphs swap in the same frame.
- Anything per keystroke or per streamed token, live counters, timers and
  elapsed times, running-status badges and counts. The streamed reply tail
  is the only per-token exception.
- List and menu hover, selection and keyboard focus movement in lists.
- Errors, validation messages and inline alerts: they appear at once.
- Width, padding, margin, `left`, `flex-grow` or `flex-basis` of chrome
  (sidebar, panels, split panes, shelf, reserves): these snap.
- Blur and `backdrop-filter` changes, z-depth, and colour cycling.
- Text content changes, except digit rolls on counts the owner just changed.
- Lists and cards present on first paint, and anything the system changes by
  itself: a phase completing, a server stopping or a wait resolving never
  staggers, travels or draws a check.

### Implementation rules

- **One owner per pattern.** Use the shared helpers in `motion.ts`, the
  Radix keyframes in `theme.css` and the named classes in `app.css`; delete
  local copies.

  | Pattern                         | Owner                                                                                                                                          |
  | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
  | Control hover and press         | `CONTROL_HOVER_TRANSITION`, `CONTROL_PRESS_TRANSITION`, `CONTROL_PRESS_FEEDBACK`                                                               |
  | Toggle and choice controls      | `TOGGLE_COLOR_TRANSITION`, `TOGGLE_THUMB_TRANSITION`, `TOGGLE_MARK_TRANSITION`                                                                 |
  | Hover delays                    | `HOVER_DELAY_MS`                                                                                                                               |
  | Rows                            | `LIST_HOVER_TRANSITION`                                                                                                                        |
  | Chevrons                        | `DISCLOSURE_CHEVRON_TRANSITION`                                                                                                                |
  | Sliding segmented indicator     | `SegmentedControl`, `SEGMENTED_INDICATOR_TRANSITION` (one indicator translates between equal segments; segments never animate their own fill)  |
  | Staggered arrival               | `getStaggerItemProps`, `getStaggerItemStyle`, `getStaggerDelayMs`, `STAGGER_ITEM_CLASS`, `useChangedSinceMount`                                |
  | Step and view transitions       | `StepTransition`, `STEP_ENTER_CLASS`, `STEP_EXIT_CLASS`                                                                                        |
  | Success confirmation            | `CheckMark`, `SuccessCheck`, `SUCCESS_CHECK_DRAW_CLASS`, `SUCCESS_CHECK_BADGE_CLASS`                                                           |
  | Clickable card hover            | `CARD_LIFT_CLASS`, `Card variant="interactive"`                                                                                                |
  | Progress fills                  | `PROGRESS_FILL_TRANSITION`, `Progress`, `StepIndicator`, `WorkflowPhaseStrip`                                                                  |
  | Rows revealed by Show more      | `REVEALED_CONTENT_MOTION`                                                                                                                      |
  | In-flow disclosure              | `getDisclosureRevealClass`, `getDisclosureDurationMs`, `getDisclosureDurationClass`, `HeightTransition` for measured content                   |
  | Radix Collapsible and Accordion | `COLLAPSIBLE_CONTENT_MOTION`, `animate-collapsible-*`, `animate-accordion-*`                                                                   |
  | Overlays                        | `FLOATING_MENU_MOTION`, `FLOATING_POPOVER_MOTION`, `FLOATING_FADE_MOTION`, `TOOLTIP_MOTION`, `MODAL_OVERLAY_MOTION`, `MODAL_CONTENT_MOTION`    |
  | dnd-kit                         | `SORTABLE_TRANSITION`, `getSortableTransition`, `getSortableDropAnimation` (resolves the curve for dnd-kit's WAAPI drop), `useSidebarSortable` |
  | Drags                           | `getDragSettleMs`, `dragSettleTransition`                                                                                                      |
  | Transition fallback timers      | `TRANSITION_FALLBACK_SLACK_MS`                                                                                                                 |
  | WAAPI and canvas                | `resolveMotionEase`                                                                                                                            |
  | Reduced motion in JavaScript    | `prefersReducedMotion()`, `usePrefersReducedMotion()`                                                                                          |

- **Tokens only.** Set durations with `duration-(--motion-duration-*)` or
  `MOTION_DURATION_MS`, and curves with the `ease-*` utilities,
  `ease-(--motion-ease-*)` or `MOTION_EASE`. Match each JavaScript timer to the
  effect it tracks. Under Reduce Motion, time the remaining fade or finish
  immediately if the effect is disabled.
- **Compositor first.** Animate `transform`, `translate`, `scale` and
  `opacity`. Height and grid rows animate only through the disclosure owners.
  Name the transitioned properties; never `transition-all` or a bare
  `transition`. Apply `will-change` only while open or dragging.
- **Overlays grow from their trigger.** Use the Radix
  `--radix-*-transform-origin` (the shared primitives set it) and slide from
  the trigger side.
- **Keep content during exits.** `DialogContent` retains its last children
  while closing. Do not gate Popover or DropdownMenu children on `open`;
  reset internal view state when the surface opens.
- **Rows versus blocks.** Affordances revealed by hovering a row in a list
  appear instantly. Affordances revealed by hovering a single content block
  (a message's action bar, an image caption) fade over `fast`.
- **Reduce Motion in CSS.** `animate-in` and `animate-out` already crossfade
  through the theme keyframes, so do not add `motion-reduce:animate-none` to
  them. Stop loops with `motion-reduce:animate-none` and a static fallback.
  Never add it to a loading spinner.
- **Reduce Motion in JavaScript.** Read it only through
  `prefersReducedMotion()` or `usePrefersReducedMotion()`; never inline a
  `matchMedia` string. `MOTION_EASE` values are `var()` strings, which WAAPI
  cannot parse: resolve them with `resolveMotionEase(name)` and skip the
  animation when it returns an empty string.
- **Plugins** use the same tokens and helpers through
  `@/components/ui/motion` and the host keyframes. They never redefine the
  keyframes or hardcode timings.

### UI continuity

A background refresh preserves the visible item, its position and keyboard focus.
Show cached content until the new result can replace it. A pending request alone
never justifies an empty list, loading placeholder, duplicate row or rollback.
Explicit navigation, deletion and a confirmed empty result can change the
surface. Test those outcomes separately.

For async views, hold the response, identify an item by its stable ID and return
a changed label. Check each React commit and each sampled browser frame from the
cached state through settling. Keep the first failure even if the UI recovers.
See [Tasks project refresh](plugins/tasks/tests/project-refresh.tsx) for a shared
fixture using `assertStableTransition` from `@omnyo/plugin-sdk/testing/app`.

For [Tasks board moves](plugins/tasks/tests/board-stability.ts), keep one card in
its new lane through reconnect and confirmation. A drag preview may coexist
with the source while dragging. Only a rejected move may return the card to
its original lane, once. Keep the focused card in an unaffected lane visible
and stationary, preserving its scroll offset. Exercise both boards in
`pnpm run check:stability`.

### Guards

- `apps/app/src/components/ui/theme.test.ts` compares the generated durations
  with `MOTION_DURATION_MS`. It also checks spring overshoot, retired aliases
  and opacity-only keyframes under Reduce Motion.
- `apps/app/src/components/ui/motion-literals.test.ts` fails on literal
  durations, literal curves, Tailwind numeric `duration-*` classes and
  `transition-all` in app source and shared components.
- Plugin authors read the same contract in
  `plugins/omnyo-guide/skills/omnyo-cli/references/theming.md`.

## Components

**Give each row one background.** The row or its parent paints the surface.
Use [RowActions](docs/design-system/components/resource-list.md#rowactions)
for trailing controls. Let text shrink or fade as controls appear. Painting
a matching color over text breaks when the parent becomes translucent.

Shared components live in `packages/shared-ui/src/components/ui` and are
imported as `@omnyo/shared-ui/<name>` in the app and `@/components/ui/<name>`
in plugins. Separately built plugins copy them from
`packages/plugin-registry/r/<name>.json`.

[`docs/design-system`](docs/design-system/README.md) is the full reference:
every component's props, sizes, states and keys, every token, the app-only
parts, and [the migration plan](docs/design-system/migration/README.md) with
every place that still builds its own.

The component catalog shows each one with its states, sizes, keys and an example
to copy, in light and dark, with mouse and touch. Open it with
`pnpm --filter @omnyo/app storybook` and start at **Start here**.

Before you build a control or a panel, go down this list and stop at the first
yes:

1. **Does a pattern already do it?** The catalog has a list panel, a chat
   toolbar, attachments and a compact review panel. Copy the closest one.
2. **Does a shared component do it?** Use the table below, or search the catalog
   for what you want to do.
3. **Is it only missing a size, state or variant?** Add it to the shared
   component and its catalog page. `className` is for placing it and fitting
   it into its frame, such as dropping a border the frame already draws. Color,
   type size, height and states belong to the component.
4. **Do two places need it?** Add a component to `packages/shared-ui`, then
   follow [the catalog guide](apps/app/.ladle/catalog/README.md).
5. **Otherwise** keep it next to its one caller, built from shared components
   and the tokens on the catalog's Foundations pages.

| Need                                | Use                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The one main action on a surface    | `Button` (default). It is the only filled high-contrast control on the surface.                                                                                                                                                                                                                                                                                                                                                                                         |
| Confirming an action                | `ConfirmDeleteDialogContent` puts Cancel first and the confirm verb last. Return confirms deliberate actions. Esc and ⌘. cancel.                                                                                                                                                                                                                                                                                                                                        |
| Fine-pointer control sizes          | `Button` sizes are 20, 24, 28 and 36 px. Fields and segmented tracks are 28 px or 24 px small. Menu rows are 24 px with 13 px type.                                                                                                                                                                                                                                                                                                                                     |
| Alternatives and cancel             | `Button variant="outline"` or `"ghost"`; `"secondary"` for a neutral filled button.                                                                                                                                                                                                                                                                                                                                                                                     |
| Actions inside a list row           | `Button size="xs" variant="soft"` (Restart, Open, Cancel wait). Use `"ghost"` only for a tertiary action beside a soft one. Never bare text.                                                                                                                                                                                                                                                                                                                            |
| Icon-only actions                   | `size="icon-xs"` or `"icon-sm"` with an `aria-label`.                                                                                                                                                                                                                                                                                                                                                                                                                   |
| More actions on a row               | `ResourceOverflowMenu` from `resource-list` in the row’s `actions`. Pass the same items as `contextMenuItems` to open them on right-click too.                                                                                                                                                                                                                                                                                                                          |
| An icon                             | `Icon` with a name from `ICON_NAMES`, listed on the catalog’s Icon page. An unknown name draws `Zap` and no check catches it.                                                                                                                                                                                                                                                                                                                                           |
| Copying text                        | `CopyButton`. For a menu item, `copyToClipboardWithToast` from `@/lib/clipboard` in the app and `experimental_copyToClipboard` from the plugin SDK in a plugin.                                                                                                                                                                                                                                                                                                         |
| Raised, sunken and clickable groups | `Card` with `variant` `default`, `recessed`, `interactive` or `flat`.                                                                                                                                                                                                                                                                                                                                                                                                   |
| “Thing + state + meta + actions”    | `StatusList` and `StatusRow` with a `StatusTone`; `StatusDot` and `StatusBadge` on their own. The tone picks one shape, the same everywhere: see [Status marks](#status-marks). The error line sits under the title, never inline. Use `variant="plain"` inside a panel or card, which already has an edge.                                                                                                                                                             |
| A status banner or notice           | `Notice` with a `StatusTone`: one 32 px row with a status-tone mark, bold `heading`, message, muted `meta` and `xs` actions. Actions trail the text: they share its last line when it has room and take their own right-aligned row only when it does not. On touch they draw at 28 px with a 36 px hit area to stay centered on the line. Never stack a badge, a repeated title and the message. `variant="bare"` drops the frame inside a card that has its own edge. |
| A titled group that can fold        | `CollapsibleSection` (or `CollapsibleSectionHeader` around your own body). The caller owns and remembers `open`.                                                                                                                                                                                                                                                                                                                                                        |
| A short word next to a name         | `Badge` (Beta, Built in, a version, a branch). It stays quiet and shortens itself. A state with a colour is a `StatusBadge`, never a tinted `Badge`.                                                                                                                                                                                                                                                                                                                    |
| A small glyph or count with meaning | `MetaChip` with a `description`; the description is its tooltip and accessible name, so no icon is left unexplained.                                                                                                                                                                                                                                                                                                                                                    |
| Switching between top-level places  | `NavStrip` with `NavStripItem`, and `NavAction` for the icon actions beside it. One raised pill marks the selected place. A place open in another pane gets an outline, and an open action gets a flat fill.                                                                                                                                                                                                                                                            |
| Searching or filtering a list       | `SearchField` with the `surface` it sits on. Never an `Input` with an icon placed over it.                                                                                                                                                                                                                                                                                                                                                                              |
| Picking what a panel shows          | `ListRow` with `selected`, or `asChild` and `aria-current="page"` for a link. Never a button with its own height, radius and selected fill.                                                                                                                                                                                                                                                                                                                             |
| Choosing between two to five views  | `SegmentedControl`. In a narrow panel, at most three short options fit beside a title. Give more their own row.                                                                                                                                                                                                                                                                                                                                                         |
| Multi-step flows                    | `StepIndicator` above the flow and `StepTransition` around the step body.                                                                                                                                                                                                                                                                                                                                                                                               |
| An agent question                   | `useQuestionFormController` and the parts in `@omnyo/shared-ui/question-form`. Never a local option list.                                                                                                                                                                                                                                                                                                                                                               |
| A file that is being added          | `AttachmentChip` with an `AttachmentStatus`.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| How far along a task is             | `Progress`; pass `value={null}` while the amount is unknown.                                                                                                                                                                                                                                                                                                                                                                                                            |
| Picking files                       | `FileDropZone` for one file in a form, or with `multiple` (and `maxFiles`) for several, such as the logs and screenshots of a bug report. An attach button beside a text box belongs to the Attachments pattern, so copy that.                                                                                                                                                                                                                                          |
| Showing a shortcut                  | `Kbd`, with `aria-keyshortcuts` on the control it belongs to. It hides itself on a phone.                                                                                                                                                                                                                                                                                                                                                                               |
| A field with an error               | `aria-invalid` on the field, and `aria-describedby` pointing at the message. The field turns red by itself.                                                                                                                                                                                                                                                                                                                                                             |
| A field people may only read        | `readOnly` on `Input` or `Textarea`. The fill and the faint edge say it, and the text keeps its contrast because people still copy it. `disabled` is for a field that will work later.                                                                                                                                                                                                                                                                                  |
| Keyboard focus                      | `FOCUS_RING_CLASS` on controls, `INSET_FOCUS_RING_CLASS` inside tight tracks, `FIELD_FOCUS_RING_CLASS` on inputs.                                                                                                                                                                                                                                                                                                                                                       |
| Right-click menu                    | `ContextMenu` or `ResponsiveContextMenu` with text labels or `textValue`. Use `DropdownMenu` or `Popover` for a button-triggered menu.                                                                                                                                                                                                                                                                                                                                  |

Use `INSET_FOCUS_RING_CLASS` on a full-bleed row inside an `overflow-hidden`
card, where an outside ring is clipped. A hand-rolled ring after
`outline-none` also needs `focus-visible:outline-solid`; without it Tailwind v4
draws no outline.

The raised thumb in a navigation strip uses `shadow-thumb` with `omnyo-rim`,
which lights its edge from the top left. Sidebar rows use `rounded-row`.

Two tests guard this section. `catalog-manifest.test.ts` fails when a shared
component has no catalog page, example or recorded reason, and when an example
imports something a plugin cannot install. `design-tokens.test.ts` fails when a
shared component or example writes out a radius, text size or focus ring that has
a token.

Consequence confirmations use `intent="consequence"` for the destructive
style and leave Return inactive until a button receives focus. Undoable
actions take effect immediately and record an `ActionHistory` entry.

### Platform behavior

On desktop, `platform-behavior.css` gives controls the arrow cursor and real
links the hand. Buttons, toolbars, headers and the sidebar suppress text
selection and drag-out. Controls inside window-drag regions receive no-drag
automatically. The CSV preview has a persistent scrollbar. On macOS, scrollbars
elsewhere follow System Settings. Windows and Linux use a thin ink-20% thumb.

The innermost matching trigger owns a right-click, Shift+F10 or the menu key.
Use the same action list for overflow buttons and right-click menus. Keep
events from portaled children and editors out of container menus. Unclaimed
links and surfaces go to `GlobalContextMenuHost`. Keep platform editing,
spellcheck and media actions available.

On macOS, shared right-click menus use NSMenu. An explicit `nativeMenu={false}`
allows HTML content when a menu needs controls beyond native menu items. On
web, Windows and Linux, shared right-click menus keep their HTML rendering.

## Windows, popovers and clipping

Every floating surface belongs to one window and one interaction. Identify
the presenter, pane, trigger, parent surface and dismissal path. The frontmost
interactive surface must also own hit testing, focus and dismissal.

- **Keep layout boundaries intact.** A header, scroll area, canvas, split pane
  or transformed ancestor may clip its own content. Keep the trigger, meter
  and decorative badges there. Put escaping content in a shared portal in the
  owning document. Use Tooltip for passive descriptions, Popover for controls,
  the shared menus for actions and Dialog or the responsive drawer for modal
  work. Verify the content actually portals. A bigger z-index cannot escape a
  clipping ancestor or a parent stacking context.
- **Order by ownership.** A passive hint yields to an unrelated interactive
  surface. Opening a peer replaces the previous transient surface. Background
  results stay available at their trigger without taking over an active
  interaction. A submenu, picker or confirmation belongs above its parent.
  Keep deliberately persistent panels and notices usable without covering
  the active controls. During exit, a retired surface must release input.
- **Keep input and paint order together.** Only the top eligible child handles
  Escape, Back or an outside press. Return keyboard focus to its visible opener
  or the nearest live owner. Preserve focus at the new target on an outside
  click. A modal owns its scrim, isolates background input and contains Tab,
  including its child portals. Close on owner teardown or loss of the anchor.
  A portal marker alone cannot identify a child.
- **Fit the usable space.** Use the owner pane or window's visual viewport,
  including safe areas, keyboard and native chrome. Flip or shift at edges,
  cap both dimensions to the available space, wrap long text and scroll
  within the surface. Keep every action reachable. Use a compact sheet when
  the anchored layout no longer fits. Recompute or dismiss on scroll, pane
  resize, zoom, keyboard changes and anchor movement. A hidden trigger must
  never leave an invisible focus trap.
- **Respect native boundaries.** Preserve plugin scope and retention through
  `usePortalScopeProps`. Mark floating content with
  `data-omnyo-portaled-overlay` for no-drag regions and the browser occlusion
  bridge. Mark the interactive surface, including a collapsed trigger, instead
  of its full-window positioning wrapper. An owning shelf leaves its own native
  child visible. Other intersecting panels hide the child. Set
  `data-omnyo-native-occlusion="passive"` on hover previews so they yield to
  the native view without pausing playback. Remove it when pinned. Use
  `data-omnyo-native-occlusion="window"` on a window-wide modal so even a
  distant native control yields. Release input and occlusion on dismissal.
  Browser top-layer elements, iframes, Electron child views, OS dialogs
  and mobile presenters each have separate ordering. Bind them to the right
  window, fit its work area and restore the owner on dismissal. Notification
  toasts that overlap a live native browser view layer above it in a
  transparent native overlay view without moving or hiding the browser view,
  and yield to higher portaled overlays.
- **Review exceptions.** Use [the app layer map](apps/app/src/components/ui/app-overlay-layers.ts)
  and shared components. Keep local stacking inside its owner. The
  [overlay check](scripts/overlay-layers.test.mjs) runs with `pnpm lint`,
  `pnpm run check:overlays` and the root script tests. It checks the shared
  token values and records layer expressions, literal layers at or above the
  shared portal band (50), React and Radix portal targets, browser top-layer
  usage and Electron window, view and always-on-top calls. Review each
  changed owner or target, even when the totals stay the same. Remove retired
  entries. For a new low-level use, document the owner, why a shared primitive
  is insufficient, collision handling and a focused regression check in the
  change. The inventory includes legacy risks and non-overlay mounts.
- **Register each new overlay.** Run `pnpm run check:overlays` to see the
  missing source keys. Each key identifies the file, enclosing owner, overlay
  API and occurrence. Add those keys to `sites` in the
  [shared registry](apps/app/tests/overlay-registry.mjs). Use the same
  `id` as the exported fixture function. Extend an existing fixture only
  if it exercises every assigned site on each run.
  - For a single surface, follow `Picker` in the
    [renderer fixtures](apps/app/tests/overlay-fixtures.jsx). Mount the real
    component. Give the registry its trigger, a specific selector, expected
    text and action count. The runner opens it, measures short, narrow and
    zoomed windows and checks Escape and focus return for trigger cases.
  - For nested or competing overlays, use an async `flow` like
    `HeaderInteraction`. Return geometry samples of the active surfaces.
    For window or view ordering, add an async `native` case in the
    [Electron fixtures](apps/desktop/test/overlay-native-fixtures.mjs).
  - The [legacy inventory](scripts/overlay-legacy.txt) lists pre-existing
    sites still awaiting coverage. Delete entries when retiring or covering
    them. If a sibling shares the same owner and API, cover the whole group
    so an insertion cannot transfer an exemption. Review the deletion-only
    diff before updating the snapshot checksum in the static test.
  - Discovery recognizes shared UI and Radix primitives, portals, browser
    top-layer elements, overlay markers, plugin slots, positioned layers
    and Electron constructors. For a new pattern, add a failing example in
    [discovery tests](scripts/overlay-discovery.test.mjs), extend the
    [scanner](scripts/lib/overlay-layers.mjs) and verify that the fixture
    records the site. A host outside Electron needs its own driver.
- **Verify behavior.** Exercise the actual trigger in a clipped container,
  near both edges, in a short window and at compact width. Check bounds,
  scrolling to the last action, the pointer target, keyboard focus and
  dismissal. Cover a peer already open, a late result and a nested child.
  For native overlaps verify the owning presenter separately. Static checks
  cannot establish geometry, computed stacking, or native hit testing.
- **Check the rendered window.** Root `pnpm lint` and `pnpm test:scripts`
  both run `pnpm run check:overlays:native` automatically. This check uses
  a hidden Electron window and a disposable profile. On headless Linux,
  wrap the command with `xvfb-run -a`. The [test build](apps/desktop/test/overlay-trace.mjs)
  traces registered expressions per run. It marks renderer content so the
  geometry check can identify which component actually appeared. A missing
  site fails the case even when another overlay fits the screen.
  The [geometry check](apps/desktop/test/overlay-geometry.mjs) measures text
  lines, clip bounds and overlay hit targets after layout. It samples centers
  and edges, including opaque solid covers that ignore pointer input. Horizontal
  ellipses cannot excuse vertical clipping. Scroll each action into view and
  check it there. The header fixture opens Glance over a running action, delivers
  a late failure, checks focus return and activates Retry.
  A pass covers the mounted states, sizes and sampled points. Add cases for
  changed routes and presenters. Use pixel checks for images, filters and
  pseudo-elements that can obscure controls.

## Window chrome

- Desktop windows put the work on one card without a bottom status bar. The list column, the content column and the inspector share `--canvas` and are divided by 1 px `--card-edge` lines. The card has a 16 px radius and sits 8 px inside the window’s top, bottom and trailing edges.
- The title bar and the sidebar sit on `--window-backdrop`, which is darker than the card in both modes (about 1.1:1). On macOS the backdrop is native vibrancy (`vibrancy: "sidebar"`, `visualEffectState: "followWindow"`) under a translucent `--window-backdrop` tint; the page root, body and ambient layer are transparent. Never set an opaque window background colour on macOS, and never imitate the material with CSS `backdrop-filter`. Web, Windows and Linux paint the backdrop opaque.
- The sidebar is one column. Its first row centers the current app or tool name between the traffic lights and the Back, Forward and sidebar controls. Long names truncate before the controls. When the sidebar is collapsed, those controls sit in the leading edge of the leftmost pane's 48 px header (`WindowTopRowControls`).
- Pane headers keep the title and project actions visible when space allows. when two or more panes are open, unfocused panes mute their title and dim their body.
- The owner's avatar sits in `RailAccountButton`, first in the sidebar footer on desktop and last in the drawer header on phones. Clicking opens the Account Card with profile, status, account menu and Settings shortcut. Right-clicking Settings opens the quick account and Settings menu.
- `⌘,` and the Settings shortcut toggle Settings in the current window. Close and `Esc` return to the previous app page after any open drawer or popover is dismissed. Desktop opens the categorized sidebar at the last section and restores the app sidebar state on exit. On phones the same categories open as a page. Back goes up one level and the drawer keeps the app list.
- The desktop Settings sidebar begins with the account name, connection and Team link. Its dot shows this window's connection to the Omnyo server: filled green when connected, an amber arc while connecting, and a grey dash when the server can't be reached. There is no away state.
- Radii: the card, composer, raised cards, dialogs, and timeline/thinking boxes 16 px; popovers, menus and alerts 12 px; sidebar rows 10 px; app tiles 9 px; title-bar buttons, menu items, and segmented tracks 8 px; buttons, inputs, and inline controls 6 px; keycaps, inline badges, and checkboxes 4 px.
- An inactive window lets AppKit grey the backdrop, greys accent fills to ink 55% and dims title-bar glyphs to `--subtle-foreground`. It swaps tokens and never uses opacity.
- The sidebar selection is neutral grey and turns solid `--system-selection` only while the thread list has keyboard focus in the active window.

### Chat pane

- Chat and plugin-page titles and actions sit in a 48 px header. Chats show the project before the editable title. Branch and chat details share the composer with Git changes. Chats without a composer keep details in the header.
- The chat header ends with the companion toolbar, plugin actions, Open in (logo and chevron as one pill), Archive, one ⋯ menu, Close pane in a split, and the inspector toggle. The ⋯ menu lists the thread actions and ends with the pane actions (New chat beside, Close pane). Plugin panes keep a pane ⋯ menu and Close. Narrow panes fold Open in and Archive into the ⋯ menu and hide companion chips before the title shrinks.
- Headers have no split button. Splitting is drag and drop of any row, tile or pane onto the content, `⌘ Click`, or **Open beside** in a context menu.
- Desktop chats use one canvas for the title, transcript and inline diagrams. Content scrolls under a masked 16 px blur. Only the backdrop fades. Reduced transparency, extra contrast and forced colours use an opaque header. User messages use the secondary fill in dark mode. The composer uses `--material-composer`.
- Use the [Onyx colour roles](docs/design-system/foundations/color.md#onyx) for the default dark shell. Resolve desktop Find colours from the owning window. Route standalone desktop documents through `desktopDocumentCss`. The [colour guard](scripts/design-colors.mjs) checks app, native shell, shared UI and plugin sources.
- On phones, chats with a composer put navigation below the input. The project icon and title sit between the sidebar button and chat actions. The three dots open chat actions, including Archive. Sliders open composer controls. The row hides while typing with the software keyboard.
- The transcript, inline asks and composer follow the owner's chat width and share a left edge.
- Blocking questions, approvals and plans open in a bounded panel above the chatbox. Keep the header, transcript, editor and neighboring split interactive. Preserve a focused chat draft and keep queued follow-ups separate from the answer. Show the goal and tasks while work pauses. Resume Glance when work resumes.
- Use the pane width and the remaining footer height to size decisions. Keep the prompt and context together in a scrollable reading column with reachable actions. Minimize with Escape or the chevron. Review reopens the request and a new blocking request opens automatically. Optional and prose requests stay compact until invoked. Embedded chats and plugin thread views keep their inline cards.
- Assistant prose written immediately before a structured decision (or opened in the prose-ask Decision view) collapses permanently in the chat transcript to a one-line disclosure with a Show raw toggle; the underlying message remains intact for search and direct links.
- Opening waiting items from Needs you (or clicking Start triage) enters Needs you triage mode (`?triage=needs-you`), showing `1 of N` navigation in the decision header and auto-advancing to the next waiting item on submit or resolve. Direct thread opens do not auto-advance.
- The waiting provider and elapsed time appear once: in the decision header, the minimized bar or the inline card header.
- Uncommitted work, an open pull request and the chat's dev servers are status chips in the composer toolbar, ahead of the plugin buttons. They add no row above the editor. On phones, the dev server count stays beside the model controls. The More menu holds changes, machine and context when space is tight. Plugin composer banners, the changes tray among them, are hidden while a blocking ask is open.
- The composer consolidates chrome around the editor into four bounded tiers inside one frame and activity border:
  - **Tier 0 (inline asks):** blocking provider questions, required native questions, plan reviews, checkout recovery, permissions, and the Decision view minibar sit inline above the editor or open the fullscreen Decision view.
  - **Tier 1 (detached error card):** all detached errors and recovery alerts (`ThreadContinueControl` failure states, host offline, environment gone/archived, machine status, owner recovery, thread work failures, native attention load error) fold into one `[data-composer-error-card]` above the dock. The highest-priority error stays primary; additional errors expand inline from `+N more`.
  - **Tier 2 (unified strip + shared upward drawer):** Glance, Goal, Dev servers, live steps/working indicator, unfinished to-dos (`ThreadTodoCard`), `auto-retrying`, waits/callbacks, mode indicators, model fallback, background activity, workflows, and notices share one non-wrapping horizontal `[data-composer-strip]` CSS Grid row inside `[data-composer-banner-band]` at uniform height (`36 px` desktop, `40 px` mobile). Panels (`Glance`, `Goal`) anchor predictably on the leading edge in order: when idle, they expand evenly to fill the row with concise live status and summary (zero dead space); when strip items are active, they stay anchored on the left in compact form while the active item fills the remaining width beside them. Secondary items fold behind `+N` and open one full-width upward `[data-composer-strip-drawer]` (`Esc` closes), mutually exclusive with Glance, Goal, and Dev servers; semantic tones tint only the active strip segment, never panel bodies. Empty strips collapse. On phones, eligible chats keep a two-tap Archive button above the visible prompt even with the software keyboard open. It sits at the trailing edge beside other controls and fills the row with “Archive chat” when alone. Tap once to show “Archive?” and again to confirm. The button resets after 3.5 seconds, on Escape, on an outside tap or when switching chats.
  - On phones, drafts fade into the composer background at the top edge only when text has scrolled out of view above the input.
  - **Tier 3 (flush inline queue):** outgoing outbox rows (`WaitingToSendCard`) and queued follow-ups (`QueuedMessagesList`) render flush inside `[data-composer-banner-band]` as `[data-composer-queue-section]` rows separated by 1 px `--border-hairline` dividers (no negative-margin overlap or squared outer composer corners). The first queued item always renders immediately and remains actionable; only items 2+ tuck behind the inline `+{N}` chevron toggle on row 1.
- The composer owns two local portal targets. Plugin panels render into the same row as the goal, and folded buttons render inside the existing More popover. This keeps each plugin's React context and the host's clipping and dismissal rules. Neither target adds a global layer. The ComposerControls overlay fixture checks reachability and Escape in both locations.
- Drag composer controls between the left and right groups or within a group. Alt+Shift+Left or Right reorders a focused control within its group. Right-click a control or the row to customize the toolbar. More opens the same sidebar-style panel. Each control can live on either side, in More, or out of sight. More stays reachable and an active Stop remains inline. Narrow panes temporarily fold secondary controls. Context can display a ring or percentage.
- Preview links use a status icon or a single restart button with details on hover and focus. The server stack opens the dev server list. Execution badges pair the platform mark with a short machine name. Opening a badge shows the bound machine and eligible destinations for a waiting message.
- Suggested replies appear in the empty editor. Send accepts the suggestion, Tab inserts it for editing, and typing replaces it. Phone editors scroll after three lines. While typing with the software keyboard the cards and header collapse and messages fade beneath the status bar.
- While a chat runs, the sidebar spinner’s two highlights travel around the composer border. Reduce Motion keeps a steady accent border. On desktop and mobile, detailed live steps and auto-retry share the unified Tier 2 strip without stacking an extra bar above the composer.
- The inspector belongs to its chat. Each pane hosts its own inspector beside its transcript, in single and split layouts alike, and keeps it while focus moves to another pane. The inspector's 48 px header continues the chat header as one bar; the 1 px seam between a chat and its inspector starts below that bar, while dividers between panes run full height. A chat keeps at least 360 px beside its open inspector when the pane allows it. Info places Changes first, followed by Schedule when the chat has one and then the remaining details. The pending ask stays with the chat pane.

Secondary text uses `text-muted-foreground` or `text-subtle-foreground` at
full strength. Opacity modifiers on text tokens (`text-subtle-foreground/75`)
fall below the WCAG AA floor and are not used for text; they remain fine on
icons, which need 3:1.

## Navigation

### Sidebar column

The column reads from where you are, to what needs you, to who you are.

- **Desktop, top to bottom:** window controls, the app strip, the project row, the list, the footer. There is no vertical rail.
- **App strip** (`AppNavRail`, drawn with `NavStrip`): the desktop title names the current section and opens a searchable app and tool switcher. The inset strip uses 20 px icons with names in tooltips. Selection raises the open app or pinned tool inside its existing slot. Selection and badges leave slot widths unchanged. Pinned tools fold into Tools, which stays last, before app slots shrink.
- **Project row** (`SidebarListHeader`): the project switcher, Search and New chat. New chat is the only ink button in the column.
- **Footer** (`SidebarFooterBar`): the inset tray holds the raised account avatar, usage, updates when one waits, machines and Settings.
- **Phone drawer:** the project name is the 21 px title with updates, the ⋯ menu and the account beside it. Search and a full-width New chat sit above a tab bar (`SidebarBottomBar`) that names every app at 11 px with 22 px icons and raises the open one, with Tools last.
- `Chats` is the primary all-threads workspace; `Bots` groups Automations, State Machines and Sentry behind one sidebar (`bots_list`) and app destination; installed plugins supply `Team`, `Work` and `Canvas`.
- GitHub, Sentry and Workflows are the default pinned tools when available; Tools (a toolbox glyph) lets users search and pin remaining tools. A mark signals work waiting on the owner: an app or tool shows an amber count (red when an item failed), and a project shows an amber or red dot. `Chats` drops its count while the chat list shows it.
- Say "needs you" once per column. Amber and red belong to work waiting on the owner; a waiting update or an offline machine is a notice and takes ink (`NavBadgeTone` `neutral`). The avatar's dot is red only when the server connection is lost.
- A folder dropped anywhere on the sidebar opens Add project, unless a reply box inside it takes the drop.
- On macOS, `⌘1` to `⌘9` select the first nine projects, `⌥⌘1` to `⌥⌘5` open apps, and `⇧⌘L` opens Tools.

### Status marks

One mark per meaning, drawn by `StatusDot`, so a state reads the same in a chat row, a badge, a notice and the timeline, with or without colour.

| Meaning   | `StatusTone` | Mark              | Colour                                                  |
| --------- | ------------ | ----------------- | ------------------------------------------------------- |
| Running   | `active`     | Open arc          | `text-timeline-accent`; ink in the sidebar              |
| Waiting   | `pending`    | Dashed ring       | `text-muted-foreground`                                 |
| Needs you | `warning`    | Dot with a halo   | `text-status-needs-you`                                 |
| Failed    | `error`      | Ring with a cross | `text-destructive-text`                                 |
| Done      | `success`    | Check             | `text-muted-foreground`, because it asks nothing of you |
| Result    | `result`     | Check             | `text-success-foreground`, the only green mark          |
| Neither   | `neutral`    | Small dot         | `text-subtle-foreground`                                |

- Keep green for a result worth seeing, such as a deploy going live. A `Notice` counts as one, so its `success` draws the green check.
- The arc stays still in lists. It spins only where live work is the subject: the chat timeline, live chatbox and Glance working indicators, active to-do steps, a workflow’s running agent and a sidebar row.
- Leave the mark out when the heading above already says it: no dashed ring under Waiting, no amber dot under Needs you.
- Never draw a coloured circle by hand for one of these meanings. A dot that means something else, such as unread, a machine or person online, or a tag colour, keeps its own style.

### List & panes

- Compact `SidebarListHeader` heads the active list with the app/project title, menu and primary action. Each window tab retains up to four mounted list views via an LRU cache (`LIST_MEMORY_MAX_MOUNTED = 4`), hiding inactive cached lists (`display: none`, action surface disabled) and persisting debounced scroll offsets and filters under `omnyo.listMemory.v1`. Navigating to `/needs-you`, a sidebarless tool page, Settings, or Plugins preserves the previous app list until another app list or `/` is selected. Desktop Settings temporarily replaces that list with its own navigation.
- The `chat-topics` Inbox groups chats under Needs you, Failed, Working, Results, Waiting and Shelf. Needs you shows an amber dot beside its count. The Failed heading has a single `Retry (N)` button at the right whenever it contains chats, whether expanded or folded. Failed rows keep their red mark. Hover or keyboard focus reveals the row action (Retry on failed rows), and touch shows it as an icon. A line that only repeats the state ("The agent is working") is left out. Rows end in one state mark or their age, never both. The list also renders a 1 px `ink` outline (`data-open-in-pane`) on threads open in any pane without focus, and a small robot on the upper-right of the project icon for agent-launched chats. Without a project icon, the robot fits in the leading gutter. Neither placement shifts the title or changes row height. Rows have no inline split button.
- Each pane shows one chat or tool. Click opens it in the focused pane. Command-click, drag to a pane edge or choose **Open beside** to split the workspace. If another pane won’t fit, the item opens in the current pane.
- Each space remembers its last route, and each project remembers its last chat. Opening a project from chats or Settings shows that chat, or the project's new-chat composer when it has none, so the sidebar and the main pane stay aligned. Switching projects keeps Team, Work, Canvas and tool pages following the open project; the project name leads the window title.
- The Needs-you bell pill in `WindowTopRowControls` opens `/needs-you`. Its counts are global across projects and a single dot marks waiting work (red for failures). The page groups agent asks, failed chats, mentions, reviews and tool actions, with a space filter, archive and undo, and a Recent tab for notification history.
- The Work board is a card per item in hand and a plain line per finished one. Cards stand on a 4.5% ink ground with 12 px corners, with no lines between lanes. A card shows its mark, its title, an outlined sign when it is urgent and at most one exception: a review request, failing checks, an unconnected repository or a status Omnyo can't read. Only a card that waits on a person is tinted, and those sort first. The owner shows on hover and keyboard focus, and always on touch or when the card shows failing checks that are someone else's.

## Transactional email

Omnyo's transactional email surface (`mailwerk/projects/omnyo/`) consumes
the brand and surface palette defined above via Mailwerk's shared shell.
