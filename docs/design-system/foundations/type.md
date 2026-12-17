# Type

Type tokens set the font families, the eight text sizes with their line
heights, the three weights and the letter spacing. Desktop text is dense: 13 px
(`text-sm`) is the default for buttons, menus, rows and fields. On touch
screens, on phones and in the iOS app some sizes grow by themselves, so a
component never sets a size per device. Colour of text (the foreground tiers)
is on [Color](color.md).

| | |
| --- | --- |
| Source | [`theme.css`](../../../apps/app/src/components/ui/theme.css): `@theme inline` (families), `@theme` (sizes), `:root, .light` and `.dark` (font stacks), the iOS, `pointer: coarse` and phone blocks |
| Catalog | Foundations → Type (`foundations--type`), page [`theme.stories.tsx`](../../../apps/app/src/components/ui/theme.stories.tsx) (`Type`) |
| Merging | [`packages/shared-ui/src/lib/utils.ts`](../../../packages/shared-ui/src/lib/utils.ts) registers the custom sizes with `tailwind-merge` |
| Guards | [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts), [`coarse-pointer-font-size.test.ts`](../../../apps/app/src/components/ui/coarse-pointer-font-size.test.ts), [`menu-metrics.test.ts`](../../../apps/app/src/components/ui/menu-metrics.test.ts), [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts) (iOS Dynamic Type) |

## Families

`@theme inline` maps `--font-sans`, `--font-mono` and `--font-serif` onto
themselves, so the `font-*` utilities read the live value and a theme can
change it. `:root, .light` and `.dark` declare the same stacks; fonts do not
change with the mode.

| Token | Tailwind utility | Light value | Dark value | Use for |
| --- | --- | --- | --- | --- |
| `--font-sans` | `font-sans` | `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif` | same | Everything. `body` already uses it, so you do not write it. |
| `--font-mono` | `font-mono` | `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace` | same | Code, paths, branch names, commands and ids. |
| `--font-serif` | `font-serif` | `ui-serif, "New York", Georgia, serif` | same | Serif prose. Two uses: `plugins/automations/workflow-draft-reader.tsx:265`, `plugins/team-chat/app/MessageComposer.tsx:995`. |
| `--font-terminal` | none | `"JetBrainsMono Nerd Font Mono", "MesloLGS NF", "Symbols Nerd Font Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace` | inherited from `:root` (declared in `:root, .light` only) | The integrated terminal. [`ThreadTerminalView.tsx`](../../../apps/app/src/components/thread/terminal/ThreadTerminalView.tsx) reads it with `getComputedStyle` (`TERMINAL_FONT_CSS_VARIABLE`). |

The base layer of `theme.css` sets, on `body`: `font-family: var(--font-sans)`,
`font-optical-sizing: auto`, `-webkit-font-smoothing: antialiased` and
`-moz-osx-font-smoothing: grayscale`. On `html` it sets
`text-size-adjust: 100%` (and the `-webkit-` form), so a phone does not inflate
text on rotation. `theme.css` sets no type size on `body`; set a `text-*` size
on every text container.

Code that cannot take a class (a canvas, a chart library, Monaco, Mermaid)
reads the token at runtime, as
`plugins/monaco-editor/app.tsx:352` does with
`getComputedStyle(document.documentElement).getPropertyValue("--font-mono")`.

## Sizes

Values are the same in light and dark. The table gives the fine-pointer value;
see [Touch, phones and iOS](#touch-phones-and-ios) for the rest.

| Token | Tailwind utility | Size / line height, light and dark | Use for |
| --- | --- | --- | --- |
| `--text-display` | `text-display` | 34 px / 40 px (`2.125rem` / `2.5rem`) | The one heading on Home and onboarding (`HomeOrientation.tsx:96`, `OnboardingIntro.tsx:163`). |
| `--text-lead` | `text-lead` | 17 px / 24 px (`1.0625rem` / `1.5rem`) | The new chat prompt and lead paragraphs in Markdown. |
| `--text-prose` | `text-prose` | 15 px / `1.6` (24 px) | Markdown in the message column. `app.css` applies it to `[data-message-column] [data-markdown-preview]`. One class use (`plugins/automations/workflow-draft-reader.tsx:275`). |
| `--text-base` | `text-base` | 15 px / 22 px (`0.9375rem` / `1.375rem`) | Titles of cards and dialogs. |
| `--text-sm` | `text-sm` | 13 px / 18.6 px (`0.8125rem`; line height is Tailwind's `calc(1.25 / 0.875)`) | The default for the app: buttons, menus, rows, fields. |
| `--text-xs` | `text-xs` | 12 px / 16 px (Tailwind default `0.75rem`, `calc(1 / 0.75)`; `theme.css` only overrides it on phones and in the iOS app) | Second lines, descriptions, notices, badges. |
| `--text-caption` | `text-caption` | 11 px / 14 px (`0.6875rem` / `0.875rem`) | Tooltips, menu section labels, rail captions. Chrome only. Never pair it with a text tier lighter than `text-subtle-foreground` (comment in `theme.css`). |
| `--text-2xs` | `text-2xs` | 10 px / 14 px (`0.625rem` / `0.875rem`) | Counts and file sizes on chips. |
| `--text-numeral` | `text-numeral` | 36 px / 40 px (`2.25rem` / `2.5rem`) | Nothing. No class or `var()` uses it, so Tailwind does not emit it. The catalog's former migration list marked it "Unused → Remove"; [Unused tokens](../migration/unused-tokens.md) removes it, including `"numeral"` in the `cn()` `text` list. Do not use it. |

Tailwind's own `text-lg` (18 px / 28 px), `text-xl` (20 px / 28 px) and
`text-2xl` (24 px / 32 px) still compile. They are not in the catalog scale
and have no Omnyo token; see the [raw value table](#raw-value--token).

Use counts in `.ts` and `.tsx` outside tests and stories (app / plugins /
standalone plugins): `text-xs` 1656, `text-sm` 852, `text-2xs` 301
(130 / 127 / 44), `text-base` 64, `text-caption` 25 (1 / 20 / 4), `text-lead`
13, `text-display` 3, `text-prose` 1.

### Merging with `cn()`

`cn()` extends `tailwind-merge` with
`text: ["caption", "2xs", "prose", "lead", "display", "numeral"]`. Without it,
`tailwind-merge` would treat `text-caption` as a colour and drop it next to a
`text-muted-foreground`. With it, `cn("text-sm", "text-caption")` keeps only
`text-caption`. [`menu-metrics.test.ts`](../../../apps/app/src/components/ui/menu-metrics.test.ts)
checks that `text-caption` survives next to a text colour. A new size token
needs the same registration.

## Weights

Three weights. Bold is not used for UI text (catalog, Type → Weights).

| Utility | Value | Use for | Uses |
| --- | --- | --- | --- |
| `font-normal` | 400 | Body text and most labels, including buttons on desktop. | 87 |
| `font-medium` | 500 | Labels that need weight: notice headings, badges, buttons on touch (`Button` adds `pointer-coarse:font-medium`). | 718 |
| `font-semibold` | 600 | Headings and menu section labels. | 302 |

## Letter spacing, line height and figures

| Token or utility | Value | Use for |
| --- | --- | --- |
| `--tracking-normal` / `tracking-normal` | `0em` (declared in `:root, .light`) | Resets tracking; `MENU_SHORTCUT_BASE_CLASS` uses it. |
| `tracking-tight`, `tracking-tighter`, `tracking-wide`, `tracking-wider`, `tracking-widest` | Tailwind defaults `-0.025em`, `-0.05em`, `0.025em`, `0.05em`, `0.1em` | No Omnyo token. `tracking-tight` on `text-display` (`HomeOrientation.tsx:96`) and on `text-xl` (`:110`). |
| `--text-*--line-height` | the line height paired with each size above | Set by the size class. Use `leading-(--text-lead--line-height)` when a child must keep the pair (`NewThreadPromptBox.tsx:85`). |
| `leading-*` (Tailwind) | `leading-none` 1, `leading-tight` 1.25, `leading-snug` 1.375, `leading-normal` 1.5, `leading-relaxed` 1.625, `leading-4` 16 px, `leading-5` 20 px | No Omnyo token. Shared modules use `leading-4` (menu rows) and `leading-5` (chrome section labels). |
| `tabular-nums` | `font-variant-numeric: tabular-nums` | Counts and times that change, so the digits do not jump. |

## Touch, phones and iOS

"Phone" means a coarse pointer under 768 px (`@media (max-width: 767px) and
(pointer: coarse)`, the `max-md:pointer-coarse:` variant). "Any touch screen"
means `@media (pointer: coarse)` (`pointer-coarse:`). Values are size / line
height in px.

| Size | Fine pointer | Any touch screen | Phone (web) | iOS app |
| --- | --- | --- | --- | --- |
| `text-2xs` | 10 / 14 | 10 / 14 | 11 / 15 | `--omnyo-2xs-base` × chrome scale (10 / 14; 11 / 15 on a phone) |
| `text-caption` | 11 / 14 | 11 / 14 | 11 / 14 (does not grow) | 11 / 14 × chrome scale |
| `text-xs` | 12 / 16 | 12 / 16 | 14 / 20 | `--omnyo-xs-base` × chrome scale (12 / 16; 14 / 20 on a phone) |
| `text-sm` | 13 / 18.6 | 13 / 18.6 | 15 / 22 | `--omnyo-sm-base` × content scale (13 / 18.6; 15 / 22 on a phone) |
| `text-base` | 15 / 22 | 16 / 24 | 16 / 24 | `--omnyo-base-size` × content scale (15 / 22; 16 / 24 on a phone) |
| `text-prose` | 15 / 24 | 15 / 24 | 15 / 24 | 15 × content scale / 24 × content scale |
| `text-lead` | 17 / 24 | 17 / 24 | 17 / 24 | 17 × content scale / 24 × content scale |
| `text-display` | 34 / 40 | 34 / 40 | 34 / 40 | not scaled |

Fields never go under 16 px on a touch screen, so iOS does not zoom when one
gets focus. Under `@media (pointer: coarse)`, `theme.css` sets
`font-size: max(1rem, var(--text-base))` on
`:where(input:not([type="checkbox"], [type="radio"], [type="range"]), textarea, select, [contenteditable="true"])`
and `font-size: 16px !important` on `.xterm-helper-textarea`. In the iOS app,
`html[data-native-platform="ios"] :where(input, textarea, [contenteditable="true"])`
sets `--text-base` to `max(1rem, …)`.

### iOS Dynamic Type

[`NativeShellReporter.tsx`](../../../apps/app/src/lib/native-shell/NativeShellReporter.tsx)
writes the system text size to `--omnyo-font-scale`. Every variable below is
set on `html[data-native-platform="ios"]` in `theme.css`; do not set them
yourself.

| Variable | Value | Effect |
| --- | --- | --- |
| `--omnyo-read-scale` | `clamp(1, var(--omnyo-font-scale, 1), 2)` | Reading text grows up to 2×. |
| `--omnyo-chrome-scale` | `clamp(1, var(--omnyo-font-scale, 1), 1.35)` | Chrome text grows up to 1.35×. |
| `--omnyo-content-type-scale` | `var(--omnyo-read-scale)`; inside `[data-type-scale="chrome"]` it is `var(--omnyo-chrome-scale)` | Multiplies `sm`, `base`, `prose` and `lead`. |
| `--omnyo-2xs-base` / `--omnyo-2xs-leading` | `0.625rem` / `0.875rem`; phone `0.6875rem` / `0.9375rem` | Base for `text-2xs`. |
| `--omnyo-xs-base` / `--omnyo-xs-leading` | `0.75rem` / `1rem`; phone `0.875rem` / `1.25rem` | Base for `text-xs`. |
| `--omnyo-sm-base` / `--omnyo-sm-leading` | `0.8125rem` / `1.160714rem`; phone `0.9375rem` / `1.375rem` | Base for `text-sm`. |
| `--omnyo-base-size` / `--omnyo-base-leading` | `0.9375rem` / `1.375rem`; phone `1rem` / `1.5rem` | Base for `text-base`. |

`caption`, `2xs` and `xs` always use the chrome scale. Put
`data-type-scale="chrome"` on a dense piece of chrome whose `sm` or `base`
text must stop at 1.35×: `badge.tsx:46`, `meta-chip.tsx:35` and
`AppPageHeader.tsx:111` do. In the iOS app the `html[data-native-platform="ios"]`
rules win over the `pointer: coarse` `:root` rules (higher specificity), so
`text-base` stays 15 px on a tablet-width iOS screen; fields still get 16 px.

### Growing one element on touch

When one element must grow beyond what the tokens do, use the constants in
[`coarse-pointer-sizing.ts`](../../../packages/shared-ui/src/components/ui/coarse-pointer-sizing.ts);
the full list is on [Touch](touch.md).

| Constant | Classes | Result |
| --- | --- | --- |
| `COARSE_POINTER_TEXT_BASE_CLASS` | `text-sm pointer-coarse:text-base` | 13 px, 16 px on any touch screen. `Input`, `Textarea`, `CommandInput` and the question form's fields use it. |
| `COARSE_POINTER_TEXT_SM_CLASS` | `text-xs max-md:pointer-coarse:text-sm` | 12 px, 15 px on a phone. |

## Forced colours and palettes

Forced colours and the built-in palettes (`nord`, `dracula`, `solarized`,
`gruvbox`, `catppuccin` in `apps/app/src/lib/themes/`) change no type token.
A custom theme stylesheet may override `--font-sans`, `--font-mono`,
`--font-serif` and `--font-terminal` in its `:root, .light` block
([`theming.md`](../../../plugins/omnyo-guide/skills/omnyo-cli/references/theming.md#changing-fonts)).
That is why code reads the family tokens instead of naming a font.

## Raw value → token

Counted with `rg` over `apps/app/src`, `plugins` and `standalone-plugins`,
tests and stories excluded, on 17 Dec 2026. "a / p / s" is app / plugins /
standalone plugins. The migration families are
[text-sizes](../migration/text-sizes.md) (sizes, line heights, tracking and
`font-[N]` weights) and [font-families](../migration/font-families.md) (font
stacks).

### Tailwind classes

| Raw value | Count (a / p / s) | Replace with | Examples |
| --- | --- | --- | --- |
| `text-[11px]` | 48 (25 / 8 / 15) | `text-caption`. It stays 11 px on a web phone; if the text must grow there, ask. | `DecisionView.tsx`, `MacosSpotlightSection.tsx`, `ThreadTimelineRows.tsx`, `plugins/team-chat/app/SlackImportView.tsx:1302`, `standalone-plugins/glance/components/dev-servers.tsx:151` |
| `text-[10px]` | 19 (7 / 4 / 8) | `text-2xs` | `apps/app/src/views/NeedsYouPage.tsx:128`, `plugins/team-chat/app/SlackImportView.tsx:1505`, `standalone-plugins/stats/app.tsx:607` |
| `text-[13px]` | 6 (3 / 0 / 3) | `text-sm` | `AccountCard.tsx:144`, `RailAccountButton.tsx:127`, `PaneTabStrip.tsx:559`, `standalone-plugins/chat-groups/app.tsx:249`, `standalone-plugins/canvas/components/editor.tsx:161` |
| `text-[12px]` | 4 (4 / 0 / 0) | `text-xs` | `ThreadMetadataContent.tsx:1017`, `:1027`, `:1067`, `info-list.tsx:87` |
| `text-[15px]` | 3 (3 / 0 / 0) | `text-base` | `NativeShellPage.tsx:15`, `:18`, `:162` |
| `text-[17px]` | 3 (3 / 0 / 0) | `text-lead` | `NativeShellPage.tsx:155`, `DecisionView.tsx:829`, `:1123` |
| `text-[34px]` | 2 (1 / 0 / 1) | `text-display` | `NativeShellPage.tsx:13`, `standalone-plugins/canvas/components/bound-module.tsx:181` |
| `text-[10.5px]` | 4 (0 / 0 / 4) | No token: ask (`text-2xs` or `text-caption`) | `standalone-plugins/report-bug/app.tsx:1010`, `:1016`, `standalone-plugins/workdesk/views.tsx:709`, `:757` |
| `text-[13.5px]` | 3 (3 / 0 / 0) | No token yet. Pane and plugin-panel titles; propose `--text-pane-title` if 13.5 px stays. | `PluginPanelHeader.tsx:79`, `SplitThreadArea.tsx:2249`, `ThreadDetailHeader.tsx:288` |
| `text-[21px]` | 2 (2 / 0 / 0) | No token yet. The phone drawer title (`DESIGN.md`, Sidebar column: "the 21 px title"); propose `--text-title`. | `SectionSidebar.tsx:229`, `SidebarListHeader.tsx:182` |
| `text-[15.5px]` | 2 (2 / 0 / 0) | No token: ask | `SidebarBottomBar.tsx:50`, `:62` |
| `text-[9.5px]` | 2 (2 / 0 / 0) | No token: keep (avatar initials sized to the avatar) | `AccountAvatar.tsx:44`, `RailAccountButton.tsx:106` |
| `text-[8px]` | 1 | No token: keep (project face glyph) | `ProjectFace.tsx:37` |
| `text-[9px]`, `text-[11.5px]`, `text-[12.5px]` | 1 each | No token: ask | `standalone-plugins/branch-tree/app.tsx:365`, `standalone-plugins/workdesk/views.tsx:1227`, `standalone-plugins/chat-topics/app.tsx:647` |
| `text-[0.85em]` | 1 | No token: keep (relative to its parent) | `plugins/plugin-api-docs/src/annotation.tsx:75` |
| `text-[0.8rem]` | 4 in `packages/shared-ui` | No token: ask (12.8 px; between `text-xs` and `text-sm`) | `calendar.tsx:84`, `:93`, `form.tsx:142`, `:166` |
| `text-[length:calc(15px*var(--omnyo-read-scale,1))]` | 1 | `text-base` (it scales with the read scale in the iOS app; it is 16 px on phones) | `SettingsRootList.tsx:29` |
| `[--text-xs:0.8125rem]`, `[--text-xs--line-height:1.125rem]` | 1 | Ask. Overrides the token on phones for one list. | `info-list.tsx:562` |
| `text-lg` | 13 (4 / 6 / 3) | No token: ask (nearest `text-lead`, 17 px) | `LocalAuthUnlockOverlay.tsx:86`, `markdown-preview.tsx:1127`, `plugins/storage-retention/app.tsx:1132`, `standalone-plugins/smart-queues/app.tsx:161` |
| `text-xl` | 6 (5 / 0 / 1) | No token: ask | `HomeOrientation.tsx:110`, `OnboardingViews.tsx:732`, `AddMachineDialog.tsx:584` |
| `text-2xl` | 6 (2 / 4 / 0) | No token: ask | `OnboardingViews.tsx:294` (compact `text-display`), `plugins/account-pool/app.tsx:1087`, `plugins/storage-retention/app.tsx:872` |
| `font-bold` | 8 (2 / 3 / 3) | `font-semibold` (bold is not used for UI text) | `NativeShellPage.tsx:13`, `ProjectFace.tsx:24`, `plugins/team-chat/app/MessageComposer.tsx:986`, `plugins/plugin-api-docs/src/product-map.tsx:714`, `standalone-plugins/canvas/components/node.tsx:709` |
| `font-[650]` | 5 (5 / 0 / 0) | No token: ask (between `font-semibold` and bold) | `AccountAvatar.tsx:44`, `RailAccountButton.tsx:106`, `SectionSidebar.tsx:229`, `SidebarListHeader.tsx:180`, `SidebarBottomBar.tsx:62` |
| `font-light` | 1 | No token: ask | `ComposerEditorSlot.tsx:232` |
| `leading-[14px]` | 4 in `packages/shared-ui` | Drop it next to `text-caption` (already 14 px), but see [Open questions](#open-questions) | `menu-styles.ts:38`, `:70`, `command.tsx:97`, `tooltip.tsx:76` |
| `leading-[18px]` 6, `leading-[17px]` 3, `leading-[23px]` 2, `leading-[1.7]` 2, `leading-[41px]`, `leading-[22px]`, `leading-[1.28]`, `leading-[1.15]` | 17 | No token: keep or ask. Use the size's own pair where it matches (`leading-[22px]` with `text-base` is the default). | `standalone-plugins/canvas` (18 px), `DecisionView.tsx:886`, `:1157` (17 px), `ComposerEditorSlot.tsx:202`, `:225` (1.7) |
| `leading-[13px]` 2, `leading-[17px]` 3, `leading-[19px]` 1 | 6 in `packages/shared-ui` | No token: keep (fitted to a control). `leading-[13px]` sits on `text-caption` and, like `leading-[14px]`, ignores the iOS chrome scale. | `nav-strip.tsx:372`, `:443` (13 px), `question-form.tsx:846` (twice), `:1256` (17 px), `:1339` (19 px) |
| `tracking-[…]` arbitrary (`-0.012em` ×2, `-0.015em` ×2, `0.04em` ×2, `0.37px`, `-0.04em`, `-0.01em`, `-0.022em`, `-0.035em`, `0.05em`, `0.01em`, `0.22em`) | 14 | No token: ask. `tracking-[0.05em]` is `tracking-wider`. | `DecisionView.tsx:829`, `:1123`, `SectionSidebar.tsx:229`, `SidebarListHeader.tsx:182`, `markdown-preview.tsx:1171`, `standalone-plugins/canvas/components/bound-module.tsx:181` |

### Inline styles and JavaScript

| Raw value | Count | Replace with | Examples |
| --- | --- | --- | --- |
| `fontSize` in inline styles | 43 | Mostly keep: `plugins/theme-preview` draws a mock app from fixed values. Others: a `text-*` class, or read `--text-*` at runtime. | `splitDragSession.ts:328` (`"12.5px"`), `:360` (`"12px"` → `var(--text-xs)`), `ThreadTerminalView.tsx:1112` (xterm option, keep) |
| `fontFamily: "Inter, sans-serif"` | 1 | Read `--font-sans` at runtime | `markdown-mermaid-diagram.tsx:345` |
| `plugins/theme-preview/tokens.ts` `TEXT_*` styles | 1 file | Keep while it previews themes; it copies sizes (14, 10.5, 12.5, 11.5 px) and weights (650, 550) that the app no longer uses. Ask. | `plugins/theme-preview/tokens.ts` |

### Plain CSS in plugins

Plain plugin stylesheets (test fixtures excluded) have 566 `font-size`
declarations. 135 already use `var(--text-xs)` and 60 `var(--text-sm)`, with no
fallback.

| Raw value | Count | Replace with | Examples |
| --- | --- | --- | --- |
| `font-size: 11px` | 58 | `var(--text-caption)` | `standalone-plugins/chat-topics/app.css` (15), `standalone-plugins/stats/app.css` (13) |
| `font-size: 12px` | 43 | `var(--text-xs)` | `standalone-plugins/chat-topics/app.css` (16), `standalone-plugins/inline-ui/records.css` (6) |
| `font-size: 10px` | 37 | `var(--text-2xs)` | `standalone-plugins/stats/app.css` (22), `plugins/storage-retention/src/worktrees/style.css` (10) |
| `font-size: 13px` | 27 | `var(--text-sm)` | `standalone-plugins/chat-topics/app.css` (7), `standalone-plugins/canvas/editor.css` (4) |
| `font-size: 15px` | 9 | `var(--text-base)` | `standalone-plugins/stats/app.css` (3), `standalone-plugins/canvas/editor.css` (2) |
| `font-size: 11.5px` 14, `10.5px` 11, `14px` 9, `9px` 8 | 42 | No token: ask | `standalone-plugins/chat-topics/app.css` (11.5 px), `standalone-plugins/workdesk/app.css` (10.5 px), `standalone-plugins/stats/app.css` (9 px) |
| `var(--text-sm, 14px)` | 1 | `var(--text-sm)` (the fallback is wrong; `sm` is 13 px) | `standalone-plugins/canvas/editor.css:25` |
| `var(--text-lead, 1.125rem)` | 2 | `var(--text-lead)` (the fallback is wrong; `lead` is `1.0625rem`) | `standalone-plugins/canvas/project.css:837`, `:1315` |
| `var(--text-lg, 1.125rem)` 2, `var(--text-xl, 1.25rem)` 1, `var(--text-2xl, 1.5rem)` 1 | 4 | No Omnyo token: ask | `standalone-plugins/sentry/src/ui/style.css:36`, `:44`, `:453`, `:654` |
| Correct fallbacks: `var(--text-xs, 0.75rem)` 29, `var(--text-xs, 12px)` 7, `var(--text-sm, 0.8125rem)` 4, `var(--text-sm, 13px)` 3, `var(--text-base, 0.9375rem)` 2 | 45 | Keep, or drop the fallback; the host always defines the token | standalone plugin stylesheets |
| `font-weight: 600` 104, `500` 76, `400` 15 | 195 | Keep (semibold, medium, normal) | plugin stylesheets |
| `font-weight: 700` | 3 | `600` (bold is not used for UI text) | `standalone-plugins/chat-topics/app.css:2402`, `standalone-plugins/canvas/app.css:420`, `standalone-plugins/chat-groups/app.css:130` |
| `font-weight: 650` 33, `550` 17, `630` 5, `620` 4, `560` 2, `690`, `670`, `640`, `450` 1 each | 65 | No token: ask | `standalone-plugins/chat-topics/app.css` (650 ×12), `standalone-plugins/canvas/app.css` (650 ×5), `standalone-plugins/workdesk/app.css` (550 ×4) |
| `font-family: var(--default-mono-font-family, ui-monospace, monospace)` | 7 | `var(--font-mono)` | `standalone-plugins/stats/app.css:72`, `:519`, `:656`, `standalone-plugins/workdesk/app.css:376`, `:420`, `:441`, `:568` |
| `font-family: ui-monospace, monospace` | 1 | `var(--font-mono)` | `standalone-plugins/sentry/src/ui/style.css:503` |

## Rules

- Use a size token. Never a `text-[Npx]` value that has a token, and never
  `fontSize` in a style when a class can do it.
- Do not set a size per device. The tokens already grow on touch, on phones and
  with iOS Dynamic Type. When one element must grow further, use
  `COARSE_POINTER_TEXT_BASE_CLASS` or `COARSE_POINTER_TEXT_SM_CLASS`.
- Fields are at least 16 px on touch screens. Use `Input` and `Textarea`,
  which already use `COARSE_POINTER_TEXT_BASE_CLASS`. `SelectTrigger` stays
  `text-sm` on touch: it is a button, so iOS does not zoom on it.
- `text-caption` is chrome only, in `text-subtle-foreground` or darker.
- Secondary text takes a colour tier, never an opacity (see [Color](color.md)).
- Three weights: `font-normal`, `font-medium`, `font-semibold`.
- `font-mono` for anything a person might type or copy; `tabular-nums` for
  numbers that change.
- A new size token goes in the `@theme` block of `theme.css`, in the `text`
  list of `cn()`'s `tailwind-merge` config, in the iOS block if it should
  scale, and in the catalog `TYPE_SCALE`.

## Guards

| Guard | Checks | Scope |
| --- | --- | --- |
| [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) | Fails on `text-[10px]`, `text-[11px]`, `text-[12px]`, `text-[13px]`, `text-[15px]`, `text-[17px]` (`/(?<![\w-])text-\[(?:10\|11\|12\|13\|15\|17)px\]/`) | `packages/shared-ui/src` and `apps/app/.ladle/catalog/examples` only. App and plugin code is not checked. |
| [`coarse-pointer-font-size.test.ts`](../../../apps/app/src/components/ui/coarse-pointer-font-size.test.ts) | The `pointer: coarse` `--text-base` and xterm 16 px rules exist without a width cap; `pointer-coarse:text-base` on fields, question form, branch prefix and speed-allowance controls | Named files |
| [`menu-metrics.test.ts`](../../../apps/app/src/components/ui/menu-metrics.test.ts) | Menu rows `text-sm leading-4`, labels `text-caption leading-[14px] font-semibold`, `text-caption` survives `cn()` next to a colour | `menu-styles.ts` |
| [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts) | iOS Dynamic Type variables and their clamps | `theme.css` |

## Open questions

- **`text-caption` does not grow on a web phone**, while `2xs`, `xs`, `sm`
  and `base` do (`theme.css:166–167` has no phone value). The catalog's former
  migration list moves `text-[11px]` to `text-caption` because those sites
  "ignore the larger phone sizes", yet the move keeps them at 11 px.
  **Until decided:** move `text-[11px]` to `text-caption` anyway; it is the
  same size on a phone and gains the iOS chrome scale.
- **Fixed line heights on `text-caption`.** `menu-styles.ts:38`, `:70`,
  `command.tsx:97` and `tooltip.tsx:76` add `leading-[14px]`, and
  `nav-strip.tsx:372`, `:443` add `leading-[13px]`, which pins the line while
  the iOS chrome scale grows the text (`theme.css:197–198`).
  `menu-metrics.test.ts` asserts the `leading-[14px]` on
  `MENU_LABEL_BASE_CLASS`. **Until decided:** leave the shared classes as they
  are; in new and migrated code write `text-caption` with no `leading-[…]`,
  since its own line height is 14 px and scales.
- **Sizes off the scale.** `text-lg`, `text-xl` and `text-2xl` (25 uses) and
  the 13.5 px pane titles and 21 px drawer titles have no token (see the
  table above). **Until decided:** leave the existing sites; new code uses a
  step on the scale (`text-lead` for a large line, `text-display` for the one
  page heading).
- **Weights off the scale.** `font-[650]` (5 in the app, for example
  `SidebarListHeader.tsx:180`) and CSS weights 650 and 550 (50 in plugin
  stylesheets) contradict the three weights the catalog shows.
  **Until decided:** leave those sites; new and migrated code uses only
  `font-normal`, `font-medium` and `font-semibold`.
- **`plugins/theme-preview/tokens.ts` copies old type values** by hand
  (14 px, 10.5 px, 12.5 px, 11.5 px, weights 650 and 550) that the theme no
  longer has. **Until decided:** leave the file as it is, and never copy its
  values into other code.
