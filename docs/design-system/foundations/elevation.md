# Elevation

Pick a shadow, a raised edge or a material by what the thing is, not by how
high it should look. Cards stay flush with the page and are told apart by a
border and `shadow-card`. Things that float (menus, popovers, tooltips) use the
raised material with a hairline edge and `--material-shadow-raised`; things
that take over (dialogs, sheets) use `bg-surface-elevated` with
`--material-shadow-float`. In dark mode floating surfaces also lift in tint,
and the drop part of every shadow turns black (inset highlights stay ink).
This page owns the shadow scale, the role
shadows, the rail and rim tokens, the shell materials and the ambient glow.
Stacking order (z-index) is on [Layers](./layers.md); surface colours are on
[Color](./color.md#surfaces).

| | |
| --- | --- |
| Source | [`theme.css`](../../../apps/app/src/components/ui/theme.css): light block (lines 842–1185), dark block (1187–1478), `@theme inline` shadow mapping (lines 127–140), transparency and contrast (1766–1844); [`app.css`](../../../apps/app/src/app.css): `[data-app-ambient]` (line 395), `.omnyo-rim` (2090), `.omnyo-card-lift` (2103) |
| Catalog | Foundations → Elevation (`foundations--elevation`), page [`theme.stories.tsx`](../../../apps/app/src/components/ui/theme.stories.tsx) |
| Tests | [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts) ("soft blurred shadows", "shell material", "framed card contrast", "widened text tiers") |

Notation as on [Color](./color.md#how-to-read-the-values): **ink N% α** is
`color-mix(in oklab, var(--ink) N%, transparent)`; **black α** is
`hsl(0 0% 0% / α)`.

## The ladder

| Level | Surface | Edge | Shadow | Shared owner |
| --- | --- | --- | --- | --- |
| Window backdrop | `--window-backdrop`; sidebar `bg-(--material-chrome)` | `border-(--material-line)` 0.5 px | none | `Sidebar` ([`sidebar.tsx`](../../../apps/app/src/components/ui/sidebar.tsx)) |
| Work card and page | `bg-background` | `--card-edge` 1 px: the framed card's outline (`border-y border-l`) and the lines between columns | dark only: `shadow-[inset_0_1px_0_color-mix(in_oklab,var(--ink)_4%,transparent)]` (`sidebar.tsx:153`) | app shell |
| Card | `bg-card` | `border-border` | `shadow-card` (`variant="default"`); `variant="interactive"` adds `.omnyo-card-lift` (`shadow-card-hover` on hover); `variant="flat"` has no shadow | [Card](../components/card.md) |
| Sunken well | `bg-surface-recessed` | none | none | `Card variant="recessed"` |
| Control | its fill | `border-border` or `border-input` | `shadow-control`, `shadow-control-primary`, `shadow-xs` | [Button](../components/button.md), [Checkbox](../components/checkbox.md), [Radio group](../components/radio-group.md) |
| Raised thumb, navigation strip | `bg-(--rail-thumb)` in a `bg-(--rail-track)` track | `.omnyo-rim` | `shadow-thumb` | [Navigation strip](../components/navigation-strip.md) |
| Raised thumb, segmented control | `bg-surface-thumb` in a `bg-surface-recessed` track | none | `shadow-control` | [Segmented control](../components/segmented-control.md); the active `Tabs` trigger also uses `bg-surface-thumb` |
| Bottom-anchored surface | its fill | its edge | `shadow-lift` (casts upward) | composer stacks |
| Floating: menu, popover, tooltip, hover card | `bg-(--material-raised)` `[backdrop-filter:var(--material-raised-filter)]` (`hover-card` and `navigation-menu` write `backdrop-filter-(--material-raised-filter)`) | inset `--material-line` (in the shadow) | `shadow-(--material-shadow-raised)` | [Dropdown menu](../components/dropdown-menu.md), [Context menu](../components/context-menu.md), [Popover](../components/popover.md), [Tooltip](../components/tooltip.md) |
| Taking over: dialog, alert dialog, sheet | `bg-surface-elevated` | inset `--material-line` | `shadow-(--material-shadow-float)` | [Dialog](../components/dialog.md) |
| Taking over: bottom drawer (`drawer.tsx`) | `bg-surface-elevated` | none | light: a hand-written upward `shadow-[0_-12px_36px_-8px_<ink 18% α>,0_-2px_10px_-2px_<ink 8% α>]`; dark: `shadow-(--material-shadow-float)` | `Drawer` |

## Shadow scale

Mapped in `@theme inline` so `shadow-<name>` reads the variable. Uses are
utility matches in `apps/app/src`, `plugins` and `standalone-plugins` (method
below); `packages/shared-ui` is not counted, though the "Use for" column names
the shared components that use the step.

| Token | Tailwind utility | Light | Dark | Use for | Uses |
| --- | --- | --- | --- | --- | --- |
| `--shadow-2xs` | `shadow-2xs` | `0px 0.5px 1px` ink 8% α | `0px 0.5px 1px` black 0.3 | Cards and chips in the Tasks plugin (all 8 uses are in `plugins/tasks`) | 8 |
| `--shadow-xs` | `shadow-xs` | `0px 1px 1.5px` ink 8% α | `0px 1px 1.5px` black 0.35 | Checkboxes, radios, attachment chips, menubar, calendar, the active activity row | 33 |
| `--shadow-sm` | `shadow-sm` | `0px 1px 2px` ink 6% α, `0px 1px 3px` ink 8% α | black 0.3, black 0.35 | `input-otp`, `toggle`, resource collection and detail shells | 23 |
| `--shadow` | `shadow` | `var(--shadow-sm)` | same values as sm | Alias of sm | 0 |
| `--shadow-md` | `shadow-md` | `0px 4px 12px -2px` ink 12% α, `0px 1px 3px` ink 8% α | black 0.45, black 0.3 | The `navigation-menu` indicator arrow (its viewport uses the raised material); hand-made menus and cards in app code | 23 |
| `--shadow-lg` | `shadow-lg` | `0px 10px 28px -8px` ink 16% α, `0px 2px 6px` ink 8% α | black 0.5, black 0.35 | Floating panels and banners built without a material: `ThreadTableOfContents` popovers, the update and storage banners, `MicrophonePreferencesPopoverContent` | 11 |
| `--shadow-xl` | `shadow-xl` | `0px 18px 40px -10px` ink 20% α, `0px 3px 10px` ink 10% α | black 0.55, black 0.4 | `chart` tooltip; overlays | 3 |
| `--shadow-2xl` | `shadow-2xl` | `0px 28px 64px -12px` ink 26% α, `0px 6px 16px` ink 12% α | black 0.6, black 0.45 | Nothing. The catalog's former migration list marks it "Unused → Remove": do not use it. | 0 |
| `--shadow-color` | none (`var(--shadow-color)`) | ink 16% α | `hsl(0 0% 0% / 0.4)` | The colour for a hand-built shadow, `--material-shadow` and the dark role shadows | 7 reads |
| `--shadow-x`, `--shadow-y`, `--shadow-blur`, `--shadow-spread` | none | `0px`, `4px`, `12px`, `-2px` | same | Legacy components of a single shadow. Only listed in theme-preview's token list. | 0 |
| `--shadow-opacity` | none | `0.12` | `0.45` | Legacy. As above. | 0 |

Every step in the scale has a blur above 0 (guarded). Dark shadows are pure
black at higher alpha, because a grey shadow does not show on the dark canvas.

## Role shadows

| Token | Tailwind utility | Light | Dark | Use for | Uses |
| --- | --- | --- | --- | --- | --- |
| `--shadow-control` | `shadow-control` | `0 1px 1.5px 0` ink 8% α | `0 1px 1.5px 0` shadow-color 70% | Outline and destructive buttons, the segmented thumb, tabs, file drop zone, question form | 4 |
| `--shadow-control-primary` | `shadow-control-primary` | `inset 0 1px 0 0` canvas 16% α, `0 1px 2px 0` ink 26% α, `0 0 0 0.5px` ink 72% α | `inset 0 -1px 0 0` canvas 18% α, `0 1px 2px 0 var(--shadow-color)`, `0 0 0 0.5px` canvas 50% α | The default (ink) button | 2 |
| `--shadow-card` | `shadow-card` | `0 1px 2px 0` ink 6% α, `0 1px 1px -1px` ink 5% α | `0 1px 2px 0` shadow-color 70%, `inset 0 0.5px 0 0` ink 6% α | `Card`, `StatusList` card | 18 |
| `--shadow-card-hover` | `shadow-card-hover` | `0 8px 20px -6px` ink 16% α, `0 2px 5px -2px` ink 10% α | `0 12px 28px -10px var(--shadow-color)`, `0 3px 8px -3px` shadow-color 80%, `inset 0 0.5px 0 0` ink 8% α | The hover lift of a clickable card. `.omnyo-card-lift` reads the variable in CSS; the 1 utility use is `hover:shadow-card-hover` in `team-chat/app/ThreadsView.tsx:136` | 1 |
| `--shadow-lift` | `shadow-lift` | `0px -4px 12px -4px` ink 12% α | `0px -4px 12px -4px` black 0.26 | Surfaces stacked on the composer (casts upward onto the content above); also dragged sortable rows (`sortable-settings-rows.tsx`, `AccountListRow.tsx`) | 10 |
| `--shadow-thumb` | `shadow-thumb` | `0 1px 1px 0` ink 5% α, `0 3px 8px -2px` ink 12% α | `0 1px 2px 0` black 34% (oklab), `0 4px 10px -2px` black 38% | A raised thumb whose edge `.omnyo-rim` draws (`NavStrip`, in `shared-ui`) | 0 outside `shared-ui` |

### `.omnyo-card-lift`

`CARD_LIFT_CLASS` in `motion` ([Motion](./motion.md)). Defined in
[`app.css`](../../../apps/app/src/app.css) at line 2103:

- An `::after` layer carries `box-shadow: var(--shadow-card-hover)` at
  opacity 0, fading in over `--motion-duration-base`.
- Under `@media (hover: hover)`, hover moves the card up 1 px
  (`translate: 0 -1px`) and shows the layer.
- `:active` drops the translate over `--motion-duration-fast`.
- Reduced motion keeps the shadow and drops the translate.

`Card variant="interactive"` applies it with `hover:border-input`.

## Rail and rim

| Token | Tailwind utility | Light | Dark | Use for |
| --- | --- | --- | --- | --- |
| `--rail-track` | none (`bg-(--rail-track)`) | ink 6% α | `color-mix(in oklab, black 32%, transparent)` | The sunken track of `NavStrip` and the phone tab bar (`SidebarBottomBar`) |
| `--rail-thumb` | none (`bg-(--rail-thumb)`) | `var(--canvas)` | ink 14% | The raised pill in that track |
| `--rail-thumb-shadow` | none | `0 1px 2px 0` ink 8% α, `0 0 0 0.5px` ink 8% α | `0 1px 3px 0` black 45%, `inset 0 0.5px 0 0` ink 14% α, `0 0 0 0.5px` ink 10% α | Use for raised navigation controls in plain CSS. In TSX, pair `shadow-thumb` with `omnyo-rim`. Selected chat rows use the flat `--sidebar-selected` fill so scrolling lists cannot clip their shadows. |
| `--rim-light` | none | `linear-gradient(to bottom right, ink 7% α, ink 10% α 38% 62%, ink 18% α)` | `linear-gradient(to bottom right, ink 34% α, ink 9% α 38% 62%, ink 19% α)` | The lit edge drawn by `.omnyo-rim` |

`.omnyo-rim` (`app.css` line 2090) paints `--rim-light` on an `::after` layer
with `padding: var(--hairline)` and a mask that leaves only the edge ring. The
element must be positioned. `DESIGN.md`: the navigation-strip thumb uses
`shadow-thumb` with `omnyo-rim`.

## Materials

Materials are the shell’s surfaces. [Onyx](./color.md#onyx) uses solid chrome and disables ambient glow. The values below describe the base ramp. Light mode keeps chrome and smoke opaque
and equal to the old surfaces (sidebar and popover); dark mode makes chrome
and smoke translucent over the ambient glow. `--material-raised` is
translucent in both modes. Reduce Transparency and increased contrast make
every material opaque.

| Token | Tailwind utility | Light | Dark | Use for |
| --- | --- | --- | --- | --- |
| `--material-chrome` | none (`bg-(--material-chrome)`) | `var(--sidebar)` | `color-mix(in oklab, <ink 2% (oklab)> 68%, transparent)` | The sidebar column (`sidebar.tsx`); title bar and status bar per `theming.md` |
| `--material-chrome-solid` | none | `var(--sidebar)` | ink 1.4% | Opaque twin of chrome. Feeds `--omnyo-sidebar-shield` under sticky rows. |
| `--material-smoke` | none | `var(--popover)` | `color-mix(in oklab, var(--canvas) 67%, var(--shadow-color))` | 0 uses. `theming.md:136` says toasts and the running-chats island use it; that is out of date: toasts use `--material-raised` (`app-toast.tsx:281`). |
| `--material-line` | none (`border-(--material-line)`) | `var(--border)` | ink 10% α | The 0.5 px edge of every material surface; also `kbd`, question form, Decision view panes |
| `--material-highlight` | none | `transparent` | ink 6% α | The top highlight inside the material shadows |
| `--material-shadow` | none | `var(--shadow-color)` | same | The shadow colour inside the material shadows |
| `--material-raised` | none (`bg-(--material-raised)`) | `color-mix(in oklab, var(--popover) 92%, transparent)` | popover 94% | Menus, popovers, tooltips, hover cards, navigation menu, inline rename editor, toasts, the notification centre |
| `--material-raised-filter` | none (`[backdrop-filter:var(--material-raised-filter)]`) | `blur(30px) saturate(180%)` | same | The glass behind `--material-raised` |
| `--material-shadow-raised` | none (`shadow-(--material-shadow-raised)`) | `inset 0 0 0 0.5px var(--material-line)`, `inset 0 0.5px 0 var(--material-highlight)`, `0 10px 28px -8px var(--material-shadow)` | same | Floating surfaces: menus, popovers, tooltips, hover cards, the composer |
| `--material-shadow-float` | none (`shadow-(--material-shadow-float)`) | the same two insets, `0 18px 40px -10px var(--material-shadow)`, `0 3px 10px` material-shadow 75% | same | Dialogs, alert dialogs, sheets, the bottom drawer in dark mode, the lifted compact long-press menu, toasts (`app-toast.tsx`), the notification centre |
| `--material-drawer-surface` | none | `color-mix(in oklab, var(--sidebar) 74%, transparent)` | sidebar 72% | The phone drawer's glass. 0 uses outside `theme.css`. |
| `--material-drawer-scrim` | none (`bg-(--material-drawer-scrim)`) | ink 28% α | `hsl(0 0% 0% / 0.6)` | The page veil behind the phone drawer (`sidebar.tsx`) |
| `--material-drawer-border` | none | ink 12% α | ink 14% α | The drawer's fading top rule (`app.css` line 2206, `SidebarBottomBar`) |
| `--material-drawer-highlight` | none | `color-mix(in oklab, var(--canvas) 55%, transparent)` | ink 8% α | Drawer highlight. 0 uses. |
| `--material-drawer-shadow` | none | `12px 0 36px -8px` ink 18% α, `2px 0 10px -2px` ink 8% α | `16px 0 44px -6px var(--shadow-color)`, `4px 0 14px -2px var(--shadow-color)` | Drawer shadow. 0 uses. |

## Ambient glow

| Token | Tailwind utility | Light | Dark | Use for |
| --- | --- | --- | --- | --- |
| `--ambient-1` | none | `transparent` | `oklch(0.564 0.127 269 / 0.15)` | Glow at the top left |
| `--ambient-2` | none | `transparent` | `oklch(0.569 0.131 297 / 0.09)` | Glow at the bottom centre |
| `--ambient-3` | none | `transparent` | `oklch(0.614 0.08 206 / 0.05)` | Glow at the right edge |

`[data-app-ambient]` (`app.css` line 395) paints three radial gradients
(760×520 px at 6% 14%, 640×460 px at 56% 110%, 520×380 px at 102% 66%, each
fading to transparent at 70%) over `var(--canvas)`. It is hidden under
`html[data-window-vibrancy]`, where macOS draws the backdrop.

## Contrast, transparency, forced colours and palettes

| Condition | Changes |
| --- | --- |
| `prefers-reduced-transparency: reduce`, light | `--material-raised: var(--popover)`, `--material-raised-filter: none`, `--material-drawer-surface: var(--sidebar)` |
| `prefers-reduced-transparency: reduce`, dark | As light, plus `--ambient-1/2/3: transparent`, `--material-chrome` and `--material-chrome-solid: var(--sidebar)`, `--material-smoke: var(--popover)` |
| `prefers-contrast: more`, both modes | `--material-line`: ink 40% α; `--material-chrome: var(--material-chrome-solid)`; `--material-raised: var(--popover)`; `--material-raised-filter: none`; `--material-drawer-surface: var(--sidebar)`. Segmented and nav-strip thumbs, the active tab and switches get `outline: 1px solid var(--input)` (inset), because a white thumb on a white track has no edge. |
| `forced-colors: active` | `--material-line: CanvasText`. Shadows do not paint. Popper content (`[data-radix-popper-content-wrapper] > *`) gets `outline: 1px solid CanvasText`. Thumbs and indicators paint `Highlight` ([States](./states.md#forced-colours)). |
| Coarse pointer | No change. |
| Palettes | No palette sets a shadow or material. Light shadows mix `--ink`, so they tint with the palette; dark shadows are black in every palette. |

## Raw value → token

Counts are matches in `apps/app/src`, `plugins` and `standalone-plugins`
(`.ts`, `.tsx`, `.css`; tests, stories, fixtures and `theme.css` excluded),
taken on 17 Dec 2026.

### Shadows

| Raw value | Count | Replace with |
| --- | --- | --- |
| `shadow-sm`, `shadow-md` on a hand-made card | part of 23 and 23 | `shadow-card` (and `Card`) |
| `shadow-md`, `shadow-lg` on a hand-made menu, popover or floating toolbar (for example [`tasks-editor.tsx:612`](../../../plugins/tasks/editor/tasks-editor.tsx), [`MessageComposer.tsx:913`](../../../plugins/team-chat/app/MessageComposer.tsx)) | part of 23 and 11 | `shadow-(--material-shadow-raised)` with `bg-(--material-raised)`, or the shared [Popover](../components/popover.md) |
| `shadow-xl` on a modal overlay | 3 ([`OnboardingStage.tsx:449`](../../../apps/app/src/components/onboarding/OnboardingStage.tsx), [`AppCommandShortcutOverlay.tsx:685`, `:983`](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx)) | `shadow-(--material-shadow-float)` with `bg-surface-elevated` |
| `shadow-xs`, `shadow-sm` on a hand-made control | part of 33 and 23 | `shadow-control` (or the shared control) |
| `shadow-none` | 14 | Keep. It removes a component shadow on purpose. |
| `shadow-[inset_0_0_0_0.5px_var(--surface-selected-border)]` | 2 | Keep, or `border border-surface-selected-border` ([States](./states.md)) |
| `shadow-[inset_0_1px_0_var(--border)]`, `shadow-[0_1px_0_var(--border)]` | 2 | `border-t border-border-seam` / `border-b` |
| `shadow-[inset_0_1px_0_color-mix(in_oklab,var(--ink)_4%,transparent)]` | 1 ([`sidebar.tsx:153`](../../../apps/app/src/components/ui/sidebar.tsx)) | No token: keep (a top highlight like `--material-highlight`) |
| `shadow-[0_8px_20px_-12px_var(--shadow-color)]`, `shadow-[0_6px_16px_-8px_var(--shadow-color)]` | 2 ([`StickyUserMessage.tsx:363`](../../../apps/app/src/components/thread/timeline/StickyUserMessage.tsx), [`chat-notices.tsx:249`](../../../plugins/push-notifications/chat-notices.tsx)) | `shadow-(--material-shadow-raised)` |
| `shadow-[0_14px_34px_-10px_var(--shadow-color),0_3px_8px_-2px_var(--shadow-color)]` | 1 ([`chat-notices.tsx:342`](../../../plugins/push-notifications/chat-notices.tsx)) | `shadow-(--material-shadow-float)` |
| `shadow-[0_0_0_3px_color-mix(…var(--warning)_22%…)]`, `(…var(--success)_18%…)` | 2 ([`connect/app.tsx:282`, `:284`](../../../plugins/connect/app.tsx)) | A status halo. Use `StatusDot` ([Status tones](./status-tones.md)). |
| `inset-shadow-[0_1px_2px_var(--shadow-color)]`, `inset-shadow-[0_0.5px_1px_var(--shadow-color)]` | 2 ([`team-chat/app/depth.ts`](../../../plugins/team-chat/app/depth.ts) lines 4 and 8), plus 1 in shared `search-field.tsx` | No token: keep (a sunken field) |
| CSS `box-shadow:` declarations | 151 in 28 files (145 in CSS, 6 in TS strings in `agent-annotations/page-script.ts` and `ask-user-question/src/sidebar/callback-links-dom.ts`) (chat-topics 17, canvas/project 16, canvas/app 16, state-machines graph 13, chrome 11, attention 11, inspector 10, `app.css` 12) | 46 already read `var(--shadow-*)` or `var(--material-shadow-*)`. Replace the rest by role: card → `var(--shadow-card)`; floating → `var(--material-shadow-raised)`; modal → `var(--material-shadow-float)`; a `0 0 0 Npx color-mix(…)` halo ring → keep or `StatusDot`. |
| `rgb(0 0 0 / x)` or `rgba(…)` in a shadow | 7 ([`self-improvement/app.css:32`](../../../standalone-plugins/self-improvement/app.css) `0 6px 32px rgb(0 0 0 / 18%)`, [`canvas/editor.css:684`](../../../standalone-plugins/canvas/editor.css), [`canvas/app.css:908`](../../../standalone-plugins/canvas/app.css), [`workdesk/app.css:246`](../../../standalone-plugins/workdesk/app.css) (a fallback), [`skill-discovery/app.css:1518`](../../../standalone-plugins/skill-discovery/app.css) (a fallback), `agent-annotations/page-script.ts:105`, `theme-preview/mock-frame.tsx:1680` (a fallback)) | `var(--shadow-color)` inside a role shadow. A black literal is too dark in light mode and ignores palettes. |
| `hsl(0 0% 0% / 0.16)` | 1 (`app.css` line 2240) | `var(--shadow-color)` |

### Floating surfaces and scrims (42)

| Raw value | Count | Replace with |
| --- | --- | --- |
| `bg-popover` on a hand-made floating panel | 30 in 21 files (wireframes 5, workflows 4, `ThreadTableOfContents`, `TimelineSelectionMenu`, `MentionMenu`, `NotificationCenter`, `DesktopZoomIndicator`, `PluginComposerPopup` and others) | `bg-(--material-raised)` with `[backdrop-filter:var(--material-raised-filter)]` and `shadow-(--material-shadow-raised)`, or the shared [Popover](../components/popover.md) / `MENU_CONTENT_BASE_CLASS` ([States](./states.md#class-tokens-menu-styles)). Keep `bg-popover` for a sticky header inside a popover. |
| `bg-popover/95`, `/90`, `/92` | 3, 3, 2 | `bg-(--material-raised)` (92% light, 94% dark) |
| `bg-background/80`, `/85`, `/90`, `/95` | 5, 2, 3, 1 | A frosted bar: `bg-surface-scrim` (92%). A floating button: `bg-(--material-raised)`. |
| `bg-background/60`, `/70` | 3, 3 | Inside a card: `bg-surface-raised-solid`. Over media: `bg-surface-scrim`. |
| `bg-background/15`, `/30`, `/50` | 2, 1, 1 | No token: ask (glass over coloured fills) |
| `bg-card/70`, `/95` | 3, 1 | `bg-(--material-raised)` or `bg-surface-scrim` |
| `from-popover/90`, `via-popover/60`, `via-background/95` | 3, 3, 1 | No token: keep (overflow fades). `--surface-recessed-solid` exists for fades over recessed lists. |
| `bg-surface-scrim/95` | 2 | `bg-surface-scrim` |
| `backdrop-blur*` | 19 lines (glance 5, chat-notices 2, `new-chat-launcher.ts` and others) | `[backdrop-filter:var(--material-raised-filter)]` with `bg-(--material-raised)`, so Reduce Transparency and increased contrast turn it off. `DESIGN.md`: never imitate the window material with `backdrop-filter`. |

### Media scrims (38)

| Raw value | Count | Replace with |
| --- | --- | --- |
| `bg-black/70`, `/65`, `/60`, `/55`, `/45`, `/40`, `/35`, `bg-black`, `from-black/80`, `via-black/45` | 5, 2, 3, 3, 4, 2, 1, 1, 1, 1 | No token yet. Proposed `--media-scrim` (black at a fixed alpha in both modes) for controls and captions over images and video. Files: `packages/shared-ui/src/components/ui/image-lightbox.tsx`, `zoomable-image.tsx:296`, `AttachmentPreview.tsx:198`, `:200`, `:472`, `:475`, `tasks/views/detail/attachments.tsx:216`, `report-bug/app.tsx:861`, `:872`, `:947`, `:1102`, `plugin-api-docs/wireframes.tsx:938`, `FilePreview.tsx:1335`. |
| `text-white`, `text-white/60` on those scrims | 14, 1 | No token yet. Proposed `--media-scrim-foreground`. `text-white/60` breaks the no-opacity-on-text rule. |

## Rules

- A card is `Card`: `bg-card`, `border-border`, `shadow-card`. Never lift a
  card with `shadow-md` or a tint.
- Anything that floats uses the raised material: background, filter and
  `--material-shadow-raised` together. The shared menu, popover and tooltip
  already do; copy `MENU_CONTENT_BASE_CLASS` if you must build one.
- Anything that takes over the screen uses `bg-surface-elevated` and
  `--material-shadow-float`, through [Dialog](../components/dialog.md).
- Build shadow colour from `--shadow-color` or `--ink`, never from black or a
  grey literal.
- Do not use the scale shadows (`shadow-sm` … `shadow-2xl`) for a role that has
  its own token (`shadow-card`, `shadow-control`, the materials).
- `shadow-lift` is for things anchored to the bottom; it casts upward.
- Never imitate the macOS window material with `backdrop-filter`; the glass
  filter belongs to floating surfaces only.
- A raised thumb in a track has two recipes, each owned by its component.
  `NavStrip` draws `bg-(--rail-thumb)` with `shadow-thumb` and `omnyo-rim` on a
  positioned element in a `bg-(--rail-track)` track (`nav-strip.tsx:358`).
  `SegmentedControl` draws `bg-surface-thumb` with `shadow-control` and no rim
  in a `bg-surface-recessed` track (`segmented-control.tsx:16`, `:155`).
  `DESIGN.md` (line 327) names only the first because it speaks of the
  navigation strip. Use the component; never hand-build either thumb.
- Z-order is a separate decision: see [Layers](./layers.md).

## Guards

| Test | What it fails on |
| --- | --- |
| [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts) "uses soft blurred shadows across the entire ramp" | A scale shadow with zero blur |
| `theme.test.ts` "theme.css shell material" | Ambient or material tokens missing from a mode block; light not opaque, dark glow not translucent, Reduce Transparency not opaque; a material derived from anything but `--canvas`, `--ink` and `--shadow-color`; a grey literal glow; light materials no longer equal to sidebar, popover and border; Reduce Transparency placed before the mode blocks; drawer glass not oklab or not opaque under Reduce Transparency |
| `theme.test.ts` "keeps card flush with canvas and lifts dark floating surfaces" | `--card` not equal to canvas; dark popover not above canvas, elevated not above popover |
| `theme.test.ts` "widened text tiers on actual painted fills" | `--material-raised` alpha not 0.92 / 0.94, its filter not `blur(30px) saturate(180%)`, the contrast block not setting `--material-raised: var(--popover)` and `--material-raised-filter: none` |
| [`app.css.test.ts`](../../../apps/app/src/app.css.test.ts) "mobile drawer backdrop" | The drawer backdrop not blurring, or still blurring under Reduce Transparency |

No test fails on a hand-written shadow or a hand-made floating surface.

## Open questions

- **Owner:** keep or remove the unused tokens bare
  `--shadow`, `--material-smoke`, `--material-drawer-surface`,
  `--material-drawer-highlight`, `--material-drawer-shadow` and the legacy
  `--shadow-x`, `--shadow-y`, `--shadow-blur`, `--shadow-spread`,
  `--shadow-opacity`. Nothing outside `theme.css`, its tests and
  theme-preview's token list reads them, but custom themes may set them.
  **Until decided:** leave them in `theme.css` and do not use them in new
  code.
- **`bg-popover` vs the raised material.** 30 hand-made floating panels paint
  opaque `bg-popover` with a scale shadow (for example
  `tasks-editor.tsx:612`), while every shared floating surface uses the
  translucent raised material. **Until decided:** move each one to the shared
  [Popover](../components/popover.md) or to `bg-(--material-raised)`,
  `[backdrop-filter:var(--material-raised-filter)]` and
  `shadow-(--material-shadow-raised)`; keep `bg-popover` only for a sticky
  header inside a popover, or where the translucent glass makes the panel
  unreadable, and say why in a comment.
- **Owner:** media scrims have no token. 38 classes use `bg-black/N` and
  `text-white` at 10 alphas (for example `AttachmentPreview.tsx:200`,
  `image-lightbox.tsx:244`). **Until decided:** leave them as they are; a new
  control over media reuses `bg-black/55`, `bg-black/70` on hover and
  `text-white`, as `AttachmentPreview` does, and never `text-white/60`.
- **Bottom drawer shadow.** `drawer.tsx:72` writes its light shadow by hand
  (the upward twin of `--material-drawer-shadow`) and uses
  `--material-shadow-float` only in dark mode; no token covers an upward float
  shadow. `drawer` is unused shadcn stock and not exported
  ([Modules](../modules.md#unused-shadcn-stock)). **Until decided:** build a
  bottom sheet with [Dialog](../components/dialog.md), which is a sheet on
  phones, and never copy the drawer's shadow; anything else anchored to the
  bottom uses `shadow-lift`.
