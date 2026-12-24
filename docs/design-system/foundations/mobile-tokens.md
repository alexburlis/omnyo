# Mobile tokens

How the React Native app (`apps/mobile`) mirrors the web tokens. It cannot use
`shared-ui`; it shares the token **names** and, through a generator, the token
**values**. `apps/mobile/global.css` declares the same `--color-*` utilities as
the web `@theme inline` block, so a class such as `bg-background`,
`text-muted-foreground` or `border-border` ports unchanged. At runtime
`ThemeProvider` supplies each variable from the generated `theme.native.ts`,
per built-in palette and mode. On iOS a mobile layer re-tunes the neutral
ramp of every palette, and the anchors, tint and status hues of the default
palette, to the iOS system colours; Android keeps the web colours except for
the grouped surfaces.

| | |
| --- | --- |
| Utilities | [`apps/mobile/global.css`](../../../apps/mobile/global.css) |
| Values (generated) | [`theme.native.ts`](../../../apps/mobile/src/theme/theme.native.ts), from [`generate-native-theme.ts`](../../../apps/mobile/scripts/generate-native-theme.ts) (`pnpm --filter @omnyo/mobile theme:generate`) |
| Mobile layers | [`mobile-overrides.css`](../../../apps/mobile/src/theme/mobile-overrides.css) (iOS), [`android-overrides.css`](../../../apps/mobile/src/theme/android-overrides.css) (Android) |
| Runtime | [`ThemeProvider.tsx`](../../../apps/mobile/src/theme/ThemeProvider.tsx), [`theme-vars.ts`](../../../apps/mobile/src/theme/theme-vars.ts), [`colors.ts`](../../../apps/mobile/src/theme/colors.ts), [`scrim.ts`](../../../apps/mobile/src/theme/scrim.ts) |
| Rules | [`apps/mobile/src/ui/README.md`](../../../apps/mobile/src/ui/README.md) |
| Tests | [`theme-vars.test.ts`](../../../apps/mobile/src/theme/theme-vars.test.ts), [`generate-native-theme.test.ts`](../../../apps/mobile/src/theme/generate-native-theme.test.ts), [`colors.test.ts`](../../../apps/mobile/src/theme/colors.test.ts), [`scrim.test.ts`](../../../apps/mobile/src/theme/scrim.test.ts) |

## How values are built

The generator resolves every colour to a hex or `rgba()` string, mixing
`color-mix()` the way Chrome does (premultiplied alpha, carried hues). It
replays the CSS in this order, and the last value wins:

| Step | iOS (`nativeThemes`) | Android (`androidThemes`) |
| --- | --- | --- |
| 1 | `apps/app/src/components/ui/theme.css` (`:root, .light` and `.dark`) | same |
| 2 | `mobile-overrides.css` | `android-overrides.css` |
| 3 | The built-in palette's CSS (`apps/app/src/lib/themes/*.ts`) | same |

Android includes the [Onyx](./color.md#onyx) rule for the default dark palette before applying its platform layer. iOS keeps its native system colours. Named palettes on both platforms start from the base ramp.

`androidThemes` is `nativeThemes` patched with the differences
(`deriveAndroidThemes(nativeThemes, androidThemeOverrides)`, both generated
into `theme.native.ts`). Both are `Record<BuiltInThemeId, { light, dark }>`:
the six built-in palettes, no custom or plugin themes. `ThemeProvider` takes a
`BuiltInThemeId` too (`ThemeProvider.tsx:33`), so a custom or plugin palette
chosen on the desktop never reaches mobile.

A palette's `:root, .light` block applies in both modes, as it does in the
browser (see [Color](./color.md#palettes)). Nord, Dracula, Solarized and
Gruvbox set their text tiers and ANSI colours only there, so in dark mode
Nord's `--muted-foreground` is ink 70% of the dark anchors (`#a1a7b3`) and its
ANSI colours are the light set (`ansi0` `#3b4252` in both modes). That is by
design and matches the web.

`android-overrides.css` only sets `--surface-grouped` and
`--surface-grouped-cell` to `var(--background)` in both modes, plus
`--radius-2xl: 16px` and `--radius-full: 9999px`. Everything else on Android
is the web value.

The generator skips:

| Tokens | Reason recorded in the generator |
| --- | --- |
| `*-on-fill` | "web text tiers inside tinted surfaces" |
| `diffs-*` | "@pierre/diffs bridge; defined per mode only" |
| `ambient-*`, `material-*` | "web shell material; native draws its own chrome" |
| `--radius` | "emitted as nativeRadii" (the `--radius-*` steps live in `@theme`, so they never reach the colour pass) |
| Any value that is not a colour in both modes | Shadows, gradients (`--pill-surface`, `--rim-light`), `--hairline`, type and motion |

So mobile has no shadows, materials, on-fill tiers, pill gradients or rim. It
does have `cardEdge`, `chromeForeground`, `railTrack`, `railThumb`,
`sidebarSelected`, `systemAccent`, `systemSelection`, `shadowColor`,
`windowBackdrop`, `omnyoSidebarShield` and the ANSI colours as values.

## Runtime

- `ThemeProvider` takes `palette` (default `"default"`; `app/_layout.tsx`
  passes the one from `PaletteProvider`) and resolves the mode from the
  stored appearance (the last one the web app reported): its scheme when the
  preference is `light` or `dark`, the system scheme when it is `system` or
  unknown. It calls `Appearance.setColorScheme` with that preference
  (`"unspecified"` for system) so native controls follow it.
- It picks `nativeThemes` when `process.env.EXPO_OS === "ios"`, else
  `androidThemes`, then `[palette][mode]`.
- `buildThemeVars` turns each camelCase key into a `--kebab` variable
  (`sidebarAccentForeground` → `--sidebar-accent-foreground`,
  `ansiBgFg0` → `--ansi-bg-fg-0`) and hands them to NativeWind's
  `VariableContextProvider`.
- It sets the native window background with `setBackgroundColorAsync`: to
  the canvas the web app reported (`appearance.canvas`) when that appearance's
  scheme matches the mode, otherwise to `tokens.canvas`.
- `useTheme()` returns `{ palette, mode, tokens, radii, setAppearance }`.
  Code that needs a colour as a string reads `tokens.<key>`; most-read keys are
  `primary` (15), `foreground` (14), `mutedForeground` and `background` (7
  each), `destructiveText` (6).
- `withAlpha(color, alpha)` turns a token string (hex or `rgb[a]`) into
  `rgba(…)` with the alpha multiplied in. 2 uses: `Button` tint
  (`tokens.primary` at 0.15) and `Sheet` grabber (`tokens.foreground` at
  0.3).
- `scrimBaseColor(mode, tokens)` returns `#000000` in dark and `tokens.ink`
  in light, for sheet scrims.

## Utilities in `global.css`

### Shared with the web

Every web `--color-*` utility (see [Color](./color.md),
[States](./states.md) and [Status tones](./status-tones.md)) is declared with
the same variable: `background`, `foreground`, `card`, `card-foreground`,
`popover`, `popover-foreground`, `primary`, `primary-foreground`, `secondary`,
`secondary-foreground`, `muted`, `muted-foreground`, `subtle-foreground`,
`readback-foreground`, `timeline-accent`, `version-upgrade`, `file-accent`,
`accent`, `accent-foreground`, `state-hover`, `state-active`, `destructive`,
`destructive-foreground`, `destructive-text`, `attention`, `attention-text`,
`warning`, `warning-text`, `success`, `success-foreground`,
`surface-elevated`, `diff-added`, `pr-merged`, `brand-discord`,
`diff-removed`, `border`, `border-hairline`, `border-seam`,
`border-seam-vertical`, `input`, `ring`, `surface-recessed`,
`surface-recessed-solid`, `surface-recessed-soft-solid`, `surface-raised`,
`surface-raised-solid`, `surface-thumb`, `surface-scrim`,
`surface-destructive`, `surface-destructive-border`, `surface-attention`,
`surface-selected`, `surface-selected-border`, `sidebar`,
`sidebar-foreground`, `sidebar-accent`, `sidebar-accent-foreground`,
`sidebar-border`, `sidebar-ring`, `control-primary`,
`control-primary-foreground`, `control-primary-hover`.

The three web mixes `status-needs-you`, `status-needs-you-text` and
`status-running-text` are **not** in the mobile list (see Open questions).

### Mobile only

| Utility | Variable | Light (default, iOS) | Dark (default, iOS) | Use for |
| --- | --- | --- | --- | --- |
| `bg-canvas`, `text-canvas` | `--canvas` | `#ffffff` | `#000000` | The anchor as a class |
| `text-ink` | `--ink` | `#000000` | `#ffffff` | The anchor as a class |
| `text-pill-foreground` | `--pill-foreground` | ink | ink | Mention pill label |
| `text-pill-icon` | `--pill-icon` | ink | ink | Mention pill icon |
| `border-pill-surface-border` | `--pill-surface-border` | `= --border` | `= --border` | Pill edge |
| `border-pill-surface-selected-border` | `--pill-surface-selected-border` | ink 19.2% | ink 25.2% | Selected pill edge |
| `bg-sidebar-search-match` | `--sidebar-search-match` | manilla over canvas | same | Search match |
| `bg-shadow-color` and the other colour utilities | `--shadow-color` | `rgba(0, 0, 0, 0.16)` | `rgba(0, 0, 0, 0.4)` | A shadow colour as a class |
| `bg-surface-grouped` | `--surface-grouped` | `#f2f2f2` (ink 4% oklab) | `#000000` (canvas) | The page behind an inset grouped list (`systemGroupedBackground`) |
| `bg-surface-grouped-cell` | `--surface-grouped-cell` | `#ffffff` (canvas) | `#1c1c1c` (ink 22.7% oklab) | The cards of an inset grouped list (`secondarySystemGroupedBackground`) |

`surface-grouped` and `surface-grouped-cell` are the only tokens that exist
only on mobile (`MOBILE_ONLY_TOKENS`, a set in `theme-vars.test.ts`). Android
sets both to `var(--background)`.

### Fonts, radii and type

These mirror [Type](./type.md) and [Size and shape](./size-and-shape.md) by
name; the values are the Apple text-style ramp. `nativeTypography` is read
from the web `@theme` scale and its coarse-pointer values, then the
`mobile-overrides.css` `@theme` ramp on top. `--text-caption` is not in the
mobile ramp, so its 11 / 14 comes from the web scale. The web-only roles
`prose`, `lead`, `display` and `numeral` are left out.

| Token | Value | Native constant |
| --- | --- | --- |
| `--font-sans` | `"System"` | `<Text>` resolves the real family through `resolveFont` |
| `--font-mono` | `monospace` | `theme.fonts.mono.regular` outside `<Text>` |
| `--radius-sm`, `-md`, `-lg`, `-xl`, `-2xl`, `-full` | 4, 6, 8, 12, 16, 9999 px | `nativeRadii` `sm`, `md`, `lg` (and `base` 8), `xl`, `xl2`, `full` |
| `--text-2xs` | 11 px, line 13/11 | `nativeTypography["2xs"]` 11 / 13 |
| `--text-caption` | 11 px, line 14/11 | `caption` 11 / 14 |
| `--text-xs` | 13 px, line 18/13 | 13 / 18 (footnote) |
| `--text-sm` | 15 px, line 20/15 | 15 / 20 (subheadline) |
| `--text-base` | 17 px, line 22/17 | 17 / 22 (body) |
| `--text-lg` | 20 px, line 25/20 | 20 / 25 (title3) |
| `--text-xl` | 22 px, line 28/22 | 22 / 28 (title2) |
| `--text-2xl` | 28 px, line 34/28 | 28 / 34 (title1) |
| `--text-3xl` | 34 px, line 41/34 | 34 / 41 (largeTitle) |
| `:root { font-size }` | `16px` | Keeps `--spacing: 0.25rem` on the 4 px grid (react-native-css defaults to 14 px) |

Line heights are unitless ratios because react-native-css treats the fallback
inside `var(--tw-leading, …)` as an em multiplier.

## iOS values for the default palette

`mobile-overrides.css` sets iOS anchors, tint, status hues, text tiers and
the neutral ramp under `:root, .light` and `.dark`. A built-in palette then
replaces the anchors, `--primary`, the status hues and (in its
`:root, .light` block) the text tiers. The ramp mixes it does not set
(borders, `--input`, sidebar, secondary, accent, muted, recessed, raised and
grouped surfaces) still come from `mobile-overrides.css`, mixed from the
palette's anchors, so every palette is re-tuned on iOS: Nord dark `--border`
is `#636975` on iOS and `#4b525e` on Android. The generated values for the
default palette:

| Token | Light | Dark | iOS name in the source |
| --- | --- | --- | --- |
| `--canvas`, `--background`, `--card` | `#ffffff` | `#000000` | systemBackground |
| `--ink`, `--foreground` | `#000000` | `#ffffff` | label |
| `--popover`, `--surface-elevated` | `#ffffff` | `#010101`, `#030303` | (web derivation over black) |
| `--primary`, `--ring` | `#007aff` | `#0a84ff` | systemBlue |
| `--control-primary` | `#007aff` | `#fefeff` | (web derivation) |
| `--muted-foreground` | `#666666` (ink 49%, 5.7:1) | `#8c8c8c` (ink 64%, 6.3:1) | secondaryLabel (dark) |
| `--readback-foreground` | `#747474` (ink 44%, 4.7:1) | `#808080` (ink 60%, 5.3:1) | |
| `--subtle-foreground` | `#8c8c8c` (ink 36%, 3.3:1: hints and chevrons only) | `#777777` (ink 57%, 4.7:1) | secondaryLabel (light) |
| `--border`, `--border-hairline`, `--border-seam`, `--sidebar-border` | `#c7c7c7` (ink 17%) | `#383838` (ink 34%) | separator / opaqueSeparator |
| `--input` | `#6f6f6f` (web 46%) | `#484848` (ink 40%) | |
| `--sidebar` | `#f8f8f8` (web 2.2%) | `#1c1c1c` (ink 22.7%) | systemGray6 (dark) |
| `--secondary`, `--accent`, `--sidebar-accent` | `#e4e4e4` (web 8%) | `#2b2b2b` (ink 29%) | systemGray5 (dark) |
| `--muted` | `#dbdbdb` (web 11%) | `#333333` (ink 32%) | |
| `--surface-recessed` | `rgba(0, 0, 0, 0.05)` | `rgba(255, 255, 255, 0.11)` | |
| `--surface-recessed-solid` | `#f2f2f2` (ink 4% oklab) | `#1c1c1c` (ink 22.7% oklab) | |
| `--surface-raised` | `rgba(0, 0, 0, 0.025)` (web) | `rgba(255, 255, 255, 0.11)` | |
| `--surface-raised-solid` | `#f7f7f7` (web) | `#1c1c1c` (ink 22.7% oklab) | |
| `--surface-recessed-soft-solid` | `#f1f1f1` (web) | `#161616` (ink 20%) | |
| `--state-hover`, `--state-active` | `rgba(0, 0, 0, 0.059)`, `0.118` (web) | `rgba(255, 255, 255, 0.138)`, `0.225` (web) | |
| `--surface-selected` | `rgba(0, 122, 255, 0.16)` | `rgba(10, 132, 255, 0.12)` | |
| `--destructive`, `--destructive-text` | `#ff3b30`, `#d70015` | `#ff453a`, `#ff6961` | systemRed |
| `--success`, `--success-foreground` | `#34c759`, `#20873a` | `#30d158`, `#30d158` | systemGreen |
| `--warning`, `--warning-text` | `#ff9500`, `#b84d00` (4.6:1) | `#ff9f0a`, `#ff9f0a` | systemOrange |
| `--attention`, `--attention-text` | `#ffcc00`, `#8f6500` | `#ffd60a`, `#ffd60a` | systemYellow |
| `--timeline-accent` | `#4075aa` (web) | `#79a9db` (web) | |
| `--system-accent` | `#007aff` | `#636363` | |
| `--window-backdrop` | `#eeeeee` | `#0b0c0f` | |

Android's default palette keeps the web values (for example canvas
`#fdfeff`, ink `#1f2228`, border `#dadbde`, destructive `#a5000f`, attention
`#dc9e12`).

`--brand-discord` is mapped (`global.css:53`) and generated (`#5865f2` light;
dark is `--foreground`, `#ffffff` in the default palette), but no web or
mobile component uses it. The catalog's former migration list marks it
"Unused → Remove", in `global.css` too: do not use it.

## Raw value → token

Counts are matches in `apps/mobile/src` and `apps/mobile/app` (`.ts`, `.tsx`;
tests and the generated `theme.native.ts` excluded), taken on 17 Dec 2026.

| Raw value | Count | Replace with |
| --- | --- | --- |
| Hex in `RouteErrorBoundary.tsx` (`PALETTE`: `#ffffff`, `#000000`, `#666666`, `#0066d6`, `#111111`, `#8c8c8c`, `#0a84ff`, `#f2f2f2`) | 13 on 10 lines | No token: keep. The error boundary renders when the theme may be unavailable. |
| `#8e8e93` (gray) and `#007aff` (Android blue) in `settings-badges.ts` | 3 | Gray: `tokens.subtleForeground` is close (`#8c8c8c`); ask. Blue: `tokens.primary` (already used on iOS). |
| `#0f1116`, `#000000`, `#ffffff` in `LaunchSplash.tsx` | 2 lines | No token: keep. The splash must match the native splash screen before the theme loads. |
| `color="#ffffff"` on a settings icon in `Grouped.tsx:52` | 1 | No token yet: white glyph on a coloured settings badge. Ask; `--primary-foreground` is `#ffffff` in the default iOS palette but not in others. |
| `stroke: "#ffffff"` in `icon-map.ts:133` | 1 | As above |
| `active:bg-foreground/90` on the `bg-foreground` default variant in `Button.tsx:20` | 1 | `bg-control-primary-hover` or keep; ask |
| `bg-destructive/10` in `ActionSheet.tsx:181` | 1 | `bg-surface-destructive` |
| `withAlpha(tokens.primary, 0.15)` (`Button`) | 1 | `tokens.surfaceSelected` is primary 16% / 12%; ask |
| `#000000` in `scrim.ts:8` | 1 | Keep: the dark scrim base (see Runtime) |
| Inline `style={{ … }}` objects with a `color`, `backgroundColor` or `borderColor` key | 12 in 6 files | Today they read `tokens.<key>` or a value computed from tokens, except `RouteErrorBoundary.tsx` (4, its own `PALETTE`) and one `backgroundColor: "transparent"` (`ProfileWebViewScreen.tsx:617`). Keep it that way: no literal colours. |

## Rules

- Use the web class names. If a web utility is missing in `global.css`, add
  the `--color-*` line; `theme-vars.test.ts` requires every web utility
  written as `var(--…)` to map to the same variable (the `color-mix()` status
  utilities are not checked).
- Colours are token strings: a class, `tokens.<key>`, or `withAlpha(...)` on a
  token. There is no `Color.ios` palette layer (`src/ui/README.md`).
- Change a value in the web `theme.css`, a palette, or `mobile-overrides.css`,
  never in `theme.native.ts`. Run `theme:generate`; the test fails when the
  committed file is stale.
- In `mobile-overrides.css`, derive every neutral from `--canvas` and `--ink`
  with `color-mix()`. A token set under `:root, .light` must also be set under
  `.dark` (the generator refuses it otherwise). A new token must exist in both
  modes and be listed in `MOBILE_ONLY_TOKENS`.
- Mind the mix: an opaque mix (`…, var(--canvas)`) shifts lightness; a
  translucent one (`…, transparent`) sets sRGB alpha. Near black they differ:
  white at 22.7% lightness over black is `#1c1c1c`, the same as white at 11%
  alpha.
- Keep the invariants: card and background equal the canvas; popover equals
  it in light and lifts slightly in dark (`#010101` over `#000000` in the
  default palette); sidebar below the fills, fills below border, border at or
  below input; pressed alpha above hover alpha.
- The subtle tier on iOS light is 3.3:1: hints and chevrons only, never body
  copy.

## Guards

| Test | What it fails on |
| --- | --- |
| [`theme-vars.test.ts`](../../../apps/mobile/src/theme/theme-vars.test.ts) | A generated key with no `theme.css` property and not in `MOBILE_ONLY_TOKENS`; a mobile-only token that moved into `theme.css`; a web `--color-*` utility missing from `global.css` or mapped to another variable; a `global.css` utility the provider does not supply; extra utilities beyond the mobile-only list; radii or type scale differing from `nativeRadii` and `nativeTypography` |
| [`generate-native-theme.test.ts`](../../../apps/mobile/src/theme/generate-native-theme.test.ts) | On-fill tokens reaching native; a stale `theme.native.ts`; Android colours drifting from the web palette; a palette or mode missing a key; the default palette not re-tuned to iOS anchors and tint; a palette unable to override the mobile layer; card not flush or dark floating surfaces not lifting; the ink ramp out of order; pressed not stronger than hover; grouped surfaces out of order; the cascade order; a `:root` override with no `.dark` twin; colour mixing that differs from Chrome; a dark-only token; a palette token `theme.css` lacks; unstable output |
| [`colors.test.ts`](../../../apps/mobile/src/theme/colors.test.ts) | `withAlpha` mishandling a format the generated theme emits |
| [`scrim.test.ts`](../../../apps/mobile/src/theme/scrim.test.ts) | The scrim not darkening the page and its lifted surfaces in every palette and mode |

No mobile test checks text contrast. The iOS light subtle tier is 3.3:1
(`mobile-overrides.css:43–47`), below the 4.5:1 floor the web guards for
`--subtle-foreground`; only the source comment and the rule above limit it to
hints and chevrons.

## During the web migration

The migration families change `apps/app`, `packages` and the plugins, not
`apps/mobile` code. `apps/mobile` changes only when a family changes
`theme.css` or a palette file:

| The family | What to change in `apps/mobile` |
| --- | --- |
| Adds a `--color-*: var(--…)` mapping to an `@theme inline` block ([Scrims](../migration/scrims.md#build-first), [Status fills](../migration/status-fills.md#build-first), [Raw colours](../migration/raw-colors.md#build-first), [Plugin CSS tokens](../migration/plugin-css-tokens.md#build-first)) | Add the same line to `global.css`. `theme-vars.test.ts` fails until you do (`theme-vars.test.ts:93–112`). |
| Adds a token to a `:root`, `.light` or `.dark` block | Regenerate. The generator reads `:root` into both modes (`generate-native-theme.ts:148–163`). A colour becomes a key in every palette of `theme.native.ts`; anything else is listed there as skipped. A token in one mode only stops the generator. |
| Deletes a token ([Unused tokens](../migration/unused-tokens.md)) | Delete its `global.css` line if it has one, then regenerate. |
| Changes a token's value | Regenerate, and check the iOS anchors in [iOS values](#ios-values-for-the-default-palette). |
| Only moves sites onto existing tokens | Nothing. |

Then, in the same commit:

1. `node scripts/build-queue.mjs --label <family> -- pnpm --filter @omnyo/mobile theme:generate`,
   and commit `apps/mobile/src/theme/theme.native.ts`. Never edit it by hand;
   `generate-native-theme.test.ts` ("matches the committed theme.native.ts")
   fails while it is stale.
2. `node scripts/build-queue.mjs --label <family> -- pnpm --filter @omnyo/mobile exec vitest run --config vitest.config.ts src/theme`,
   which runs the four tests in [Guards](#guards) and the font and theme
   preference tests beside them.

## Open questions

- **No status mixes on mobile.** `status-needs-you`, `status-needs-you-text`
  and `status-running-text` exist only in the web `@theme inline`
  (`theme.css:65–79`), and `theme-vars.test.ts` fails on extra utilities in
  `global.css`. **Until decided:** on mobile, draw needs-you with
  `attention` / `text-attention-text` and running with `text-timeline-accent`,
  the tokens those mixes start from.
- **White on coloured settings badges has no token.** `Grouped.tsx:52`
  (`color="#ffffff"`) and `icon-map.ts:133` (`stroke: "#ffffff"`) write it as a
  literal; `--primary-foreground` is white only in the default iOS palette.
  **Until decided:** keep the two literals, and a new badge glyph uses the
  same `#ffffff`.
- **The iOS ramp re-tunes every palette**, not only the default one
  (`mobile-overrides.css` mixes borders and fills from each palette's
  anchors), while Android keeps the web ramp (Nord dark `--border`: `#636975`
  on iOS, `#4b525e` on Android). **Until decided:** leave
  `mobile-overrides.css` as it is; change a value there or in `theme.css`,
  never in `theme.native.ts`.
