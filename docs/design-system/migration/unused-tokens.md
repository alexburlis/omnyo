# Unused tokens

Six tokens in the host theme have no reader: no utility, no `var()` and no plugin uses them, and three app animation tokens cannot be reached by the plugin they were written for. Target: removal from [`theme.css`](../../../apps/app/src/components/ui/theme.css).

A token with no reader still costs something. Theme authors read it in [`theming.md`](../../../plugins/omnyo-guide/skills/omnyo-cli/references/theming.md) and set it, the theme tests pin its value, the mobile theme generates a copy, and the next person reaches for it and gets a colour nobody has checked. This family deletes the token, its `@theme inline` mapping, its mobile copy, and the tests and docs that name it.

How the list was made: every custom property declared in `theme.css` and `app.css` was searched for as `--name` and, for `@theme inline` names, as a utility (`bg-`, `text-`, `shadow-`, `animate-` and so on) across `apps`, `packages`, `plugins` and `standalone-plugins`. Tokens that Tailwind or a library reads without naming them are in [Leave alone](#leave-alone).

## Spot it

| Variant | Token | Declared at | Named by |
| --- | --- | --- | --- |
| A. Listed for removal | `--shadow-2xl` | `theme.css` 134 (mapping), 1126 (light), 1434 (dark) | `theme.test.ts:355`; `packages/plugin-build/src/generated/plugin-theme.generated.ts:118` (generated) |
| A | `--brand-discord`, `--color-brand-discord` | `theme.css` 89 (mapping), 928 (light), 1257 (dark); `apps/mobile/global.css:53` | `apps/mobile/src/theme/theme.native.ts` (generated, 14 lines); `plugin-theme.generated.ts:73` (generated) |
| A | `--text-numeral`, `--text-numeral--line-height` | `theme.css` 176, 177 | `packages/shared-ui/src/lib/utils.ts:8` (`cn()` size list), `apps/mobile/scripts/generate-native-theme.ts:611`, `apps/app/src/lib/cn-type-sizes.test.ts` 6, 14; `plugin-theme.generated.ts` 146, 147 (generated) |
| B. No reader | `--material-smoke` | `theme.css` 1057 (light), 1381 (dark), 1790 (dark, Reduce Transparency) | `theme.test.ts` 476, 694, 747; `theming.md:136` |
| B | `--material-drawer-highlight` | `theme.css` 1070, 1394 | nothing |
| B | `--material-drawer-shadow` | `theme.css` 1075, 1395 | nothing |
| C. Unreachable app animation | `--animate-glance-text-in`, `--animate-glance-sweep`, `--animate-glance-attention` | `apps/app/src/app.css` 7, 9, 11, with keyframes at 1012–1032 | `app.css.test.ts:158` |

Variant A is the "Unused → Remove" row of the catalog's [migrations page](../../../apps/app/.ladle/catalog/migrations.md) (line 46). Variant B is the unused-token question in [Elevation](../foundations/elevation.md#open-questions), less `--material-drawer-surface`, which [Materials](./materials.md) now uses.

Variant A, `apps/app/src/components/ui/theme.css:928`:

```css
  --brand-discord: oklch(0.5774 0.2091 273.85);
```

Variant B, `theme.css:1075` (light). The phone drawer this shadow was for sets `box-shadow: none` (`app.css:2164`):

```css
  --material-drawer-shadow:
    12px 0 36px -8px color-mix(in oklab, var(--ink) 18%, transparent),
    2px 0 10px -2px color-mix(in oklab, var(--ink) 8%, transparent);
```

Variant C, `apps/app/src/app.css:9`. Glance is a standalone plugin; its build sees only `tailwindcss/theme.css` and the generated plugin theme, never `app.css`, so `animate-glance-sweep` cannot compile there. Glance writes the animation as an arbitrary value instead and ships its own keyframes in `standalone-plugins/glance/components/glance.css` 1–22:

```css
  --animate-glance-sweep: glance-sweep calc(var(--motion-duration-slow) * 4)
    var(--motion-ease-smooth) infinite;
```

```tsx
// standalone-plugins/glance/components/shared.tsx:285
"… motion-safe:animate-[glance-sweep_calc(var(--motion-duration-slow)*4)_var(--motion-ease-smooth)_infinite] …"
```

## Where this family stops

| Case | Owner |
| --- | --- |
| A token that is used, but with a fallback or under a name the host does not declare | [Token fallbacks](./token-fallbacks.md) |
| A plugin's own custom property that copies a host token | [Plugin CSS tokens](./plugin-css-tokens.md) |
| `--material-drawer-surface` | [Materials](./materials.md) (the target of its variant D) |
| Retired aliases kept on purpose | [Leave alone](#leave-alone) |

## Recipe

One pull request for the whole family. No component changes, so nothing renders differently.

1. **Delete the declarations.** For each token in the table, delete every declaration line and its continuation lines: the `@theme inline` mapping (`--color-brand-discord`, `--shadow-2xl: var(--shadow-2xl)`, `--text-numeral` and its `--line-height`), the light block, the dark block and the `prefers-reduced-transparency` block. Multi-line values end at the `;`.

   ```diff
   -  --shadow-2xl:
   -    0px 28px 64px -12px color-mix(in oklab, var(--ink) 26%, transparent),
   -    0px 6px 16px color-mix(in oklab, var(--ink) 12%, transparent);
   ```

2. **Delete the mobile copy of `--brand-discord`.** Remove `apps/mobile/global.css:53`, then regenerate the native theme so `brandDiscord` leaves the `ThemeColors` type and every palette in `theme.native.ts`:

   ```sh
   node scripts/build-queue.mjs --label unused-tokens -- pnpm --filter @omnyo/mobile theme:generate
   ```

   `apps/mobile/src/theme/theme-vars.test.ts` ("global.css exposes every web --color-* utility") fails if the web mapping and the mobile line do not go together.

3. **Regenerate the plugin theme.** `packages/plugin-build/src/generated/plugin-theme.generated.ts` copies the `@theme` blocks of `theme.css` for plugin builds, so it still maps `--color-brand-discord`, `--shadow-2xl` and `--text-numeral` until you run:

   ```sh
   node packages/plugin-build/scripts/generate-plugin-theme.mjs
   ```

   No test checks that this file is current; commit the regenerated file in the same pull request.

4. **Drop `numeral` from the size lists.** In `packages/shared-ui/src/lib/utils.ts:8` the `text` list becomes `["caption", "2xs", "prose", "lead", "display"]`. Regenerate the registry copy (`packages/plugin-registry/r/utils.json`) with `pnpm --filter @omnyo/plugin-registry generate`. In `apps/mobile/scripts/generate-native-theme.ts:611`, drop `"numeral"` from `WEB_ONLY_TYPOGRAPHY_ROLES`.

5. **Delete the glance tokens and keyframes from `app.css`.** Remove lines 7–12 (the three `--animate-glance-*` entries; keep the three `--color-timeline-*` mappings) and the three `@keyframes glance-*` blocks at 1012–1032. Glance keeps working from `glance.css`, which `standalone-plugins/glance/app.tsx:1` imports.

6. **Update the tests that name them.**

   | Test | Change |
   | --- | --- |
   | `apps/app/src/components/ui/theme.test.ts:355` | Remove `"shadow-2xl"` from the ramp list in "uses soft blurred shadows across the entire ramp". |
   | `theme.test.ts:476` | Remove `"material-smoke"` from `MATERIAL_TOKENS`. |
   | `theme.test.ts:694` | Remove `"material-smoke"` from the alpha loop. |
   | `theme.test.ts:747`–`749` | Remove the `material-smoke` equals `popover` assertion in "keeps today's light look". |
   | `apps/app/src/lib/cn-type-sizes.test.ts:6`, `:14` | Drop `"numeral"` from the loop; use `text-display` in the `cn("text-sm", …)` case. |
   | `apps/app/src/app.css.test.ts:158` | Remove the `--animate-glance-sweep:` assertion from the scrollbars test. |

7. **Update the docs that name them.** `plugins/omnyo-guide/skills/omnyo-cli/references/theming.md:136` (the `--material-smoke` row; toasts use `--material-raised`). In this folder: [Elevation](../foundations/elevation.md) (shadow scale row, material rows, open question), [Color](../foundations/color.md) (`--brand-discord` row and open question), [Type](../foundations/type.md) (`--text-numeral` row and open question), [Motion](../foundations/motion.md) (the three glance rows) and [Mobile tokens](../foundations/mobile-tokens.md) (`brand-discord` in the list and open question). Delete the "Unused" row from `apps/app/.ladle/catalog/migrations.md`.

A theme that sets one of these tokens keeps working: setting a custom property nobody reads does nothing either way. A separately built plugin is different for variant A. The plugin theme it was built with maps `bg-brand-discord`, `text-brand-discord` and `shadow-2xl` onto the host's `var(--brand-discord)` and `var(--shadow-2xl)`, so a plugin that used one of those utilities paints nothing there once the host stops declaring them. No plugin in this repository does. `text-numeral` compiles to its value, so built plugins keep it; a plugin that still writes it fails to compile against the regenerated theme. `DESIGN.md` keeps the retired motion aliases for exactly this case; see [Open questions](#open-questions). Variants B and C were never in the plugin theme.

## Leave alone

| Token | Why it stays |
| --- | --- |
| `--material-drawer-surface` | [Materials](./materials.md) variant D uses it for the `chat-topics` toolbar in the phone drawer. `theme.test.ts` "keeps the mobile drawer glass translucent" guards it. |
| `--motion-ease-panel`, `--motion-ease-spring`, `--ease-panel` | Retired aliases. `DESIGN.md` (Motion): "They stay so that separately built plugins and themes keep resolving." `theme.test.ts:1015`–`1017` pins the first two; `--ease-panel` (`theme.css:241`) is the `ease-panel` utility for the same alias, and the plugin theme passes it to separately built plugins (`plugin-theme.generated.ts:159`). |
| `--ease-snappy` | `DESIGN.md` names the `ease-snappy` utility for small controls; the Motion story shows it (`theme.stories.tsx:2325`). |
| `--animate-ping`, `--animate-pulse` | They re-time stock Tailwind utilities with motion tokens. Deleting them does not delete `animate-ping`; it brings back the stock easing for the next person who uses it. |
| `--default-transition-duration`, `--default-transition-timing-function` | Tailwind reads them for every `transition` utility without naming them. |
| `--text-display--line-height`, `--text-caption--line-height` and the other `--text-*--line-height` | Tailwind reads them with the matching `text-*` size. |
| `--diffs-light-*`, `--diffs-dark-*` (`theme.css` 1181–1184, 1474–1477) | `@pierre/diffs` reads them as `var()` inputs (comment at `theme.css:1176`). |
| `--shadow` and `--shadow-x`, `--shadow-y`, `--shadow-blur`, `--shadow-spread`, `--shadow-opacity` | Theme Preview reads and lists them (`plugins/theme-preview/tokens.ts` 45–50, `specimens.tsx` 508–517), and `theme-preview-fixture-anatomy.test.ts` 101–106 requires them. They are part of the shadcn theme shape that imported themes set. |
| `--color-surface-recessed-soft-solid` | No utility uses the mapping, but plugin CSS reads `--surface-recessed-soft-solid`, and the mobile parity test needs every web `--color-*` mapping in `global.css`. |
| `--omnyo-macos-traffic-light-axis` (`app.css:49`, 32px) | No CSS reads it, but `apps/desktop/test/desktop-window-factory.test.ts:461` reads it from `app.css` and checks that the native sheet offset is twice its value. It is the one place both sides agree on. |
| `--omnyo-sidebar-sticky-*` | Read only inside `theme.css`. Whether those rules are dead is an open question on [Size and shape](../foundations/size-and-shape.md#open-questions), not this family. |
| `apps/web/src/components/ui/theme.css` (`--shadow-2xl` at 59, 191, 277) | The website's own theme, outside the app and its plugins. |

## Check your work

1. Search: `rg -n 'shadow-2xl|brand-discord|brandDiscord|text-numeral|"numeral"|material-smoke|material-drawer-(highlight|shadow)|glance-(text-in|sweep|attention)' apps packages plugins standalone-plugins` returns only `apps/web` and the glance plugin's own files.
2. Tests, through the build queue:

   ```sh
   node scripts/build-queue.mjs --label unused-tokens -- pnpm --filter @omnyo/app exec vitest run src/components/ui/theme.test.ts src/lib/cn-type-sizes.test.ts src/app.css.test.ts src/components/plugin/theme-preview-fixture-anatomy.test.ts
   node scripts/build-queue.mjs --label unused-tokens -- pnpm --filter @omnyo/mobile exec vitest run --config vitest.config.ts src/theme
   node scripts/build-queue.mjs --label unused-tokens -- pnpm --filter omnyo-plugin-glance test
   ```

3. Catalog: Foundations → Elevation (`foundations--elevation`), Type and Motion in [`theme.stories.tsx`](../../../apps/app/src/components/ui/theme.stories.tsx) look the same in light and dark. None of them shows a removed token.
4. Glance: open a running chat and check the status card's sweep, text arrival and attention flash still play, and stop under Reduce Motion.
5. Coarse pointer and forced colours: no change; no removed token was painted.
6. Regenerate the inventory; every rule reads "None left".

## Build first

Nothing. Removal needs no new component or token.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "listed-for-removal",
      "pattern": "--(?:color-)?brand-discord(?![\\w-])|--shadow-2xl(?![\\w-])|--text-numeral|\"numeral\"",
      "paths": [
        "apps/app/src/components/ui/theme.css",
        "apps/mobile/global.css",
        "apps/mobile/scripts/generate-native-theme.ts",
        "packages/shared-ui/src/lib/utils.ts"
      ],
      "note": "Variant A: the catalog's Unused row. Declarations, the mobile mapping and the cn() and mobile size lists. theme.native.ts, the plugin theme (plugin-theme.generated.ts) and the registry's utils.json are regenerated, so they are not counted."
    },
    {
      "id": "no-reader",
      "pattern": "--material-smoke(?![\\w-])|--material-drawer-(?:highlight|shadow)(?![\\w-])|--animate-glance-",
      "paths": [
        "apps/app/src/components/ui/theme.css",
        "apps/app/src/app.css"
      ],
      "note": "Variants B and C: declarations nothing reads. The app.css keyframes at the glance tokens go with them but are not counted."
    },
    {
      "id": "tests",
      "pattern": "\"(?:shadow-2xl|material-smoke|numeral)\"|text-numeral|--animate-glance-",
      "paths": [
        "apps/app/src/components/ui/theme.test.ts",
        "apps/app/src/lib/cn-type-sizes.test.ts",
        "apps/app/src/app.css.test.ts"
      ],
      "includeTests": true,
      "note": "Assertions that name a removed token."
    },
    {
      "id": "guide-docs",
      "pattern": "--material-smoke|--brand-discord|--shadow-2xl|--text-numeral",
      "paths": ["plugins/omnyo-guide/"],
      "fileTypes": ["md"],
      "note": "The theming reference that tells theme authors about a removed token."
    }
  ],
  "sites": []
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**29 matching lines in 9 files** (app 25 · mobile 2 · shared-ui 1 · plugins 1).

### `listed-for-removal` — 11 lines in 4 files

Variant A: the catalog's Unused row. Declarations, the mobile mapping and the cn() and mobile size lists. theme.native.ts, the plugin theme (plugin-theme.generated.ts) and the registry's utils.json are regenerated, so they are not counted.

| File | Lines |
| --- | --- |
| [apps/app/src/components/ui/theme.css](../../../apps/app/src/components/ui/theme.css) | 89, 134, 176, 177, 928, 1126, 1257, 1434 |
| [apps/mobile/global.css](../../../apps/mobile/global.css) | 53 |
| [apps/mobile/scripts/generate-native-theme.ts](../../../apps/mobile/scripts/generate-native-theme.ts) | 611 |
| [packages/shared-ui/src/lib/utils.ts](../../../packages/shared-ui/src/lib/utils.ts) | 8 |

### `no-reader` — 10 lines in 2 files

Variants B and C: declarations nothing reads. The app.css keyframes at the glance tokens go with them but are not counted.

| File | Lines |
| --- | --- |
| [apps/app/src/app.css](../../../apps/app/src/app.css) | 7, 9, 11 |
| [apps/app/src/components/ui/theme.css](../../../apps/app/src/components/ui/theme.css) | 1057, 1070, 1075, 1381, 1394, 1395, 1790 |

### `tests` — 7 lines in 3 files

Assertions that name a removed token.

| File | Lines |
| --- | --- |
| [apps/app/src/app.css.test.ts](../../../apps/app/src/app.css.test.ts) | 158 |
| [apps/app/src/components/ui/theme.test.ts](../../../apps/app/src/components/ui/theme.test.ts) | 355, 476, 694, 747 |
| [apps/app/src/lib/cn-type-sizes.test.ts](../../../apps/app/src/lib/cn-type-sizes.test.ts) | 6, 14 |

### `guide-docs` — 1 lines in 1 files

The theming reference that tells theme authors about a removed token.

| File | Lines |
| --- | --- |
| [plugins/omnyo-guide/skills/omnyo-cli/references/theming.md](../../../plugins/omnyo-guide/skills/omnyo-cli/references/theming.md) | 136 |

<!-- inventory:end -->

## Open questions

- **Variants B and C are not on the catalog's removal list.** `--material-smoke`, `--material-drawer-highlight`, `--material-drawer-shadow` and the `--animate-glance-*` tokens have no reader, but only variant A was decided ("Unused → Remove" in `apps/app/.ladle/catalog/migrations.md`). Confirm before deleting B and C. `theming.md` still offers `--material-smoke` to theme authors as "toasts and the running-chats island"; toasts use `--material-raised`.
- **Separately built plugins and variant A.** The plugin theme in `@omnyo/plugin-build` maps `bg-brand-discord` and `shadow-2xl` onto host variables. `DESIGN.md` keeps the retired motion aliases so such plugins keep resolving; the catalog's "Unused → Remove" row removes these three anyway. Is that the intended trade, or should `--shadow-2xl` and `--brand-discord` stay as retired aliases?
- **`app.css.test.ts:158` asserts `--animate-glance-sweep:`** inside the scrollbars test, added in the same commit as the tokens (`5b5e06daf1`). The test does not say why; nothing in the app compiles `animate-glance-*`.
