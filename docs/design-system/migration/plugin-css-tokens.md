# Plugin CSS tokens

Plugin stylesheets define their own colour steps (`--sentry-line: color-mix(in oklab, var(--ink) 12%, transparent)`) where the host already has a token for that step; point each one at the host token instead. Target: host tokens read as `var(--token)` from [Color](../foundations/color.md), [States](../foundations/states.md) and [Status tones](../foundations/status-tones.md).

Plugin CSS can read every token `theme.css` declares as a plain custom property: the host puts them on `:root` and `.dark`, and plugin styles load into the host document. A plugin's own mix does not follow the host. It does not change in dark mode, under increased contrast, or with a palette such as Nord, and it is checked by no contrast test. [Color](../foundations/color.md#fallbacks-and-plugin-local-tokens) sets the rule: "Keep an alias of a core token. Replace a new `color-mix` step with the nearest core token."

## Spot it

A custom property defined in plugin CSS whose value is a `color-mix(` or `light-dark(` built from host colours.

| Variant | What it looks like | Sites |
| --- | --- | --- |
| A. Own neutral ramp | Ink or foreground mixed to N% for lines, fills, hovers and quiet text | `standalone-plugins/sentry/src/ui/style.css` 3–6, `standalone-plugins/skill-discovery/app.css` 6–10, `standalone-plugins/chat-topics/app.css` 1116, 1117, 1853, 2767, 2768, `plugins/storage-retention/src/worktrees/style.css:6` |
| B. Own status colour | A status hue mixed by hand, or a copy of a host status mix | `sentry/src/ui/style.css` 7, 8; `chat-topics/app.css` 742, 1123, 1146 |
| C. Copy of the plugin's own token | The same mix written twice | `standalone-plugins/state-machines/src/styles/inspector.css:823` |

Variant A, `standalone-plugins/sentry/src/ui/style.css:1`:

```css
:where(.sentry-panel) {
  --sentry-accent: color-mix(in oklch, var(--ink) 28%, #8c78d8);
  --sentry-line: color-mix(in oklab, var(--ink) 12%, transparent);
  --sentry-soft: color-mix(in oklch, var(--ink) 3%, var(--canvas));
  --sentry-hover: color-mix(in oklch, var(--ink) 6%, var(--canvas));
  --sentry-muted: color-mix(in oklch, var(--ink) 64%, var(--canvas));
  --sentry-error: color-mix(in oklch, var(--ink) 28%, #de697a);
  --sentry-success: color-mix(in oklch, var(--ink) 28%, #58aa89);
```

Variant B, `standalone-plugins/chat-topics/app.css:742`. This is `--color-status-needs-you` from `theme.css` line 65, copied because that token exists only in `@theme inline` and has no custom property a stylesheet can read:

```css
  --ct-needs-you: color-mix(in oklch, var(--attention) 32%, var(--attention-text));
```

Variant C, `standalone-plugins/state-machines/src/styles/inspector.css:823`. `graph.css:13` already defines the same value as `--stm-paused-ring` on `.stm-root`:

```css
  --stm-now-ring: color-mix(in oklab, var(--stm-paused) 22%, transparent);
```

## Where this family stops

| Case | Owner |
| --- | --- |
| A definition with a `var()` fallback (`--cnv-island-base: color-mix(… var(--canvas, var(--background)))` at `canvas/app.css:1016`, `--stats-signal: var(--timeline-accent, var(--primary))`) | [Token fallbacks](./token-fallbacks.md). Fix the whole value in the same edit: `canvas/app.css:1016` becomes `var(--surface-recessed-solid)`. |
| A literal colour in a declaration, a palette class, or a hand-mixed `color:` | [Raw colours](./raw-colors.md) |
| A definition that is a box shadow, radius, size or duration (`--stm-node-shadow`, `--stm-node-radius`) | [Shadows](./shadows.md), [Radii](./radii.md), [Motion values](./motion-values.md) |
| A plugin focus colour (`--stm-focus`, Sentry's `outline: 2px solid var(--sentry-accent)`) | [Focus rings](./focus-rings.md) |
| A status dot drawn from a plugin token (`.stm-now`, `.ct-dot`) | [Status marks](./status-marks.md). This page changes only the token's value. |

## Recipe

Change the value, keep the name. Every rule that reads the plugin token keeps working, and the diff stays one line per token. Delete the plugin token only when it ends up as a plain alias used in one or two places; then write the host token at those places.

No imports. Plugin CSS reads host tokens with `var(--token)` in this repository and outside it, because the host declares them in the page. Do not add a fallback ([Token fallbacks](./token-fallbacks.md)).

### A. Own neutral ramp

Pick the host token by role first (border, hover, selected, resting fill, quiet text), then check the value is close. Values are ink in canvas, light / dark, from `theme.css`.

| Site | Plugin token, value | Used for | Use | Host value |
| --- | --- | --- | --- | --- |
| `sentry/src/ui/style.css:3` | `--sentry-line`, ink 12% α | borders (20 uses) | `var(--border-hairline)` | 12% α / 20% α |
| `sentry/src/ui/style.css:4` | `--sentry-soft`, ink 3% solid | panel fills (7) | `var(--surface-raised-solid)` | 2.5% / 2.5% |
| `sentry/src/ui/style.css:5` | `--sentry-hover`, ink 6% solid | hover fills (5) | `var(--state-hover)` | 5.9% α / 13.8% α |
| `sentry/src/ui/style.css:6` | `--sentry-muted`, ink 64% solid | secondary text (21) | `var(--muted-foreground)` | L 0.518 / 0.657 (the mix is 0.519 / 0.650) |
| `skill-discovery/app.css:6` | `--sd-line`, ink 14% α | borders (25) | `var(--border-hairline)` | 12% α / 20% α |
| `skill-discovery/app.css:7` | `--sd-faint`, ink 8% α | section separators (15) | `var(--border-seam)` | 9.5% / 11% solid |
| `skill-discovery/app.css:8` | `--sd-hover`, ink 6% α | hover fills (9) | `var(--state-hover)` | 5.9% α / 13.8% α |
| `skill-discovery/app.css:9` | `--sd-selected`, ink 12% α | the selected branch row and current item (4) | `var(--state-active)` ("a neutral selected row", [States](../foundations/states.md)) | 11.8% α / 22.5% α |
| `skill-discovery/app.css:10` | `--sd-side`, ink 2% solid | the tree panel (9) | `var(--surface-raised-solid)` | 2.5% / 2.5% |
| `chat-topics/app.css` 1116, 2768 | `--ctf-fill`, foreground 6% α | resting chip and track fills | `var(--surface-recessed)` | 6% α / 6% α |
| `chat-topics/app.css` 1117, 2767 | `--ctf-line`, foreground 9% α | hairlines and 1 px dividers | `var(--border-hairline)` | 12% α / 20% α |
| `chat-topics/app.css:1853` | `--lane-line`, foreground 18% α | timeline lane borders | `var(--border)` | 14% / 19.4% solid |
| `storage-retention/src/worktrees/style.css:6` | `--wt-surface`, muted 26% into canvas (ink about 2.9% / 4.2%) | card and panel fills (4) | `var(--surface-raised-solid)` | 2.5% / 2.5% |

```css
/* before (skill-discovery/app.css:6) */
  --sd-line: color-mix(in oklab, var(--sd-ink) 14%, transparent);
/* after */
  --sd-line: var(--border-hairline);
```

`--sd-ink` and `--sd-canvas` (`app.css` 3, 4) are already aliases of `--ink` and `--canvas`; leave them.

### B. Own status colour

| Site | Plugin token | Use |
| --- | --- | --- |
| `sentry/src/ui/style.css:7` | `--sentry-error`, ink 28% into `#de697a` | `var(--destructive-text)` |
| `sentry/src/ui/style.css:8` | `--sentry-success`, ink 28% into `#58aa89` | `var(--success-foreground)` |
| `chat-topics/app.css:742` | `--ct-needs-you`, copy of `--color-status-needs-you` | `var(--status-needs-you)` once [Build first](#build-first) lands |
| `chat-topics/app.css` 1123, 1146 | `--ctf-tone-text`, the state's `--tone` mixed into foreground (80%; 62% in light where `light-dark()` works) | Set it per state instead of mixing: see below |

`--ctf-tone-text` mixes whatever `--tone` the state sets (lines 1127–1137). Each state already has a host text token, so set the text colour in the same rule as the tone and delete both mixed definitions:

```css
/* after */
.ctf [data-state="need"],
.ctl [data-state="need"] {
  --tone: var(--attention);
  --ctf-tone-text: var(--status-needs-you-text); /* var(--attention-text) until Build first lands */
}
.ctf [data-state="blk"] {
  --tone: var(--warning);
  --ctf-tone-text: var(--warning-text);
}
.ctf [data-state="done"] {
  --tone: var(--success);
  --ctf-tone-text: var(--success-foreground);
}
.ctf [data-state="run"],
.ctf [data-state="wait"],
.ctf [data-state="ext"],
.ctf [data-state="idle"] {
  --tone: var(--ctf-label2);
  --ctf-tone-text: var(--ctf-label2);
}
```

The `var(--attention, var(--foreground))` fallbacks on those lines belong to [Token fallbacks](./token-fallbacks.md); drop them in the same edit. The dark `--tone` for `blk` at line 1143 is a separate question (see [Open questions](#open-questions)); leave it.

`--sentry-accent` (line 2, violet `#8c78d8`) has no host twin. [Color](../foundations/color.md#hex-rgb-hsl-and-oklch-literals-outside-palettes) says "accent: ask". Leave it until answered (see [Open questions](#open-questions)).

### C. Copy of the plugin's own token

```css
/* before (state-machines/src/styles/inspector.css:823) */
  --stm-now-ring: color-mix(in oklab, var(--stm-paused) 22%, transparent);
/* after */
  --stm-now-ring: var(--stm-paused-ring);
```

### When no host token fits

Keep the mix and write a comment above it that says why no host step works, as State Machines does for its edges (`base.css:17`, "Opaque on purpose"). A step that two plugins need is a host token: add it to `theme.css` first (light and dark values, `@theme inline` mapping, mobile mapping, a test), then point the plugins at it.

## Leave alone

| What | Where | Why |
| --- | --- | --- |
| On-fill text remaps | `--muted-foreground: var(--muted-foreground-on-fill)` and the `--subtle-foreground` twin, 240 lines in chat-topics, canvas, workdesk, chat-groups and storage-retention | Correct by [States](../foundations/states.md): a CSS-owned fill re-declares the text tiers. `text-tier-guard.test.ts` ("keeps explicit on-fill roles in every CSS-owned plugin surface family") requires them in seven stylesheets. |
| Aliases of a host token | `--stm-canvas: var(--card)`, `--wt-amber: var(--warning-text)`, `--stats-accent: var(--success-foreground)` and 128 more | The pattern [Color](../foundations/color.md#fallbacks-and-plugin-local-tokens) asks for. |
| State Machines graph palette | `standalone-plugins/state-machines/src/styles/base.css` (grid dot, edges, node fill and border, status rings, dark-mode text nudges) and `graph.css` 8–21 | Drawn for a graph: opaque edges so bundled paths do not darken where they overlap (`base.css:17`), and dark-mode separation between card and popover (`base.css:58`). The status rings and tints have no host token. [Status fills → Build first](status-fills.md#build-first) adds `--surface-success` and `--surface-running`, but no warning surface and no ring token, so the rings stay. |
| Categorical hues | `--cnv-accent-*` (`canvas/app.css` 961–974), `--cnv-island-fill` (`canvas/app.css:999`, tinted by the card's accent), `--wgh-lane` (`workspace-github/workbench.css` 2–38), `--cg-group-color` | A hue per item, not a role. See [Raw colours](./raw-colors.md#open-questions). |
| Chart grid | `--stats-grid` (`stats/app.css:5`, foreground 4% α) | Grid lines under a chart, fainter than any border step. |
| Inline UI tone aliases | `standalone-plugins/inline-ui/*.css` | Aliases of host tokens scoped to the agent-written blocks under `data-omnyo-inline-ui`; the blocks are content and keep their own CSS ([migration README](README.md#when-a-package-cannot-import-shared-ui-yet)). |
| Inline UI test fixture | [`standalone-plugins/inline-ui/tests/fixture.css`](../../../standalone-plugins/inline-ui/tests/fixture.css) | Stand-in host tokens in hex (`--background: #ffffff`, `--primary: #1768bf` and more, from line 4) for [`tests/demo.tsx`](../../../standalone-plugins/inline-ui/tests/demo.tsx), which imports it at line 13 and renders the blocks outside Omnyo. The inventory skips `tests/` folders (`TEST_FILE`, `scripts/design-system-inventory.mjs:74`). |
| Theme Preview | `plugins/theme-preview/` | It shows the palette being edited. |

## Check your work

1. Search: `rg -n '^\s*--[\w-]+:\s*(color-mix|light-dark)\(' plugins standalone-plugins --glob '*.css'` lists only the "Leave alone" rows, each with a comment.
2. Tests, through the build queue, for each plugin you touched:

   ```sh
   node scripts/build-queue.mjs --label plugin-css-tokens -- pnpm --filter omnyo-plugin-sentry test
   node scripts/build-queue.mjs --label plugin-css-tokens -- pnpm --filter omnyo-plugin-chat-topics test
   node scripts/build-queue.mjs --label plugin-css-tokens -- pnpm --filter omnyo-plugin-state-machines test
   node scripts/build-queue.mjs --label plugin-css-tokens -- pnpm --filter omnyo-plugin-omnyo--storage-retention test
   node scripts/build-queue.mjs --label plugin-css-tokens -- pnpm --filter @omnyo/app exec vitest run src/components/ui/text-tier-guard.test.ts
   ```

   Skill Discovery has no `test` script; run `pnpm --filter omnyo-plugin-skill-discovery typecheck` and build it (`omnyo plugin build`) through the queue.
3. Catalog: Foundations → Color (`foundations--color`) and States in [`theme.stories.tsx`](../../../apps/app/src/components/ui/theme.stories.tsx) show the tokens you used.
4. Open each plugin in light and dark and with one other palette (Nord or Catppuccin): Sentry's issue panel, the Skill Discovery tree and its selected row, the Chat Topics feed and its state labels, the worktrees panel, a paused run in State Machines. Borders and hovers get stronger in dark mode, because the host's dark steps are stronger than the plugin's single value.
5. Forced colours: borders and text become system colours; check selected rows still show (`--state-active` drops out, so the row needs its own `forced-colors:` outline if it had none).
6. Coarse pointer: no change.
7. Regenerate the inventory.

## Build first

Each token added here follows [Adding or removing a token](README.md#adding-or-removing-a-token).

Variant B's two Chat Topics sites wait on one change: a plain custom property for each `@theme inline` status mix, so plugin CSS can read it.

| Token | Value (both modes) |
| --- | --- |
| `--status-needs-you` | `color-mix(in oklch, var(--attention) 32%, var(--attention-text))` |
| `--status-needs-you-text` | `color-mix(in oklab, var(--attention-text) 72%, var(--foreground))` |
| `--status-running-text` | `color-mix(in oklab, var(--timeline-accent) 60%, var(--foreground))` |

1. In [`theme.css`](../../../apps/app/src/components/ui/theme.css), add the three declarations to `:root, .light` (after `--attention-text`, line 919) and to `.dark` (after line 1249), so each mode computes them from its own anchors, as `--success-foreground` does.
2. In the `@theme inline` block (lines 65–79), replace the three mixes with `--color-status-needs-you: var(--status-needs-you);`, `--color-status-needs-you-text: var(--status-needs-you-text);` and `--color-status-running-text: var(--status-running-text);`. The `bg-status-needs-you/16` and `/24` entries in the on-fill list (lines 1576–1577) keep working.
3. In `apps/mobile/global.css`, add the three `--color-status-*: var(--status-*)` mappings and run `pnpm --filter @omnyo/mobile theme:generate` through the build queue. `theme-vars.test.ts` needs them once the web mappings take the `var()` form; this also gives mobile the status colours [Mobile tokens](../foundations/mobile-tokens.md#open-questions) says it lacks.
4. In `theme.test.ts`, add a case that each of the three resolves in light and dark and that `--status-needs-you-text` meets 4.5:1 on canvas, beside the text contrast checks at line 422.
5. Update [Status tones](../foundations/status-tones.md) (the token table and the "`--color-status-*` have no custom property" open question).

Built-in palettes need nothing: the tokens derive from anchors every palette sets. The plugin theme picks up the new mappings on the next plugin build.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "plugin-colour-step",
      "pattern": "^\\s*--[\\w-]+\\s*:\\s*(?:color-mix|light-dark)\\(",
      "unless": "var\\(--[\\w-]+\\s*,|--cnv-island-fill|--stats-grid|--sentry-accent|^\\s*--tone\\s*:|-on-fill\\)",
      "paths": ["plugins", "standalone-plugins"],
      "fileTypes": ["css"],
      "exclude": [
        "standalone-plugins/state-machines/src/styles/base.css",
        "standalone-plugins/state-machines/src/styles/graph.css",
        "plugins/theme-preview/"
      ],
      "note": "A plugin custom property defined as a new colour step. Skips fallbacks (token-fallbacks), the categorical canvas island tint, the stats chart grid, Sentry's accent (open question), the Chat Topics dark blocked tone, and the State Machines graph palette."
    }
  ],
  "sites": []
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**37 matching lines in 5 files** (plugins 1 · standalone plugins 36).

### `plugin-colour-step` — 37 lines in 5 files

A plugin custom property defined as a new colour step. Skips fallbacks (token-fallbacks), the categorical canvas island tint, the stats chart grid, Sentry's accent (open question), the Chat Topics dark blocked tone, and the State Machines graph palette.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 6 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 742, 1116, 1117, 1123, 1146, 1853, 2798, 2799 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 742, 1116, 1117, 1123, 1146, 1853, 2798, 2799 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 742, 1116, 1117, 1123, 1146, 1853, 2798, 2799 |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 3, 4, 5, 6, 7, 8 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 6, 7, 8, 9, 10 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 823 |

<!-- inventory:end -->

## Open questions

- **Owner:** `--sentry-accent` (`sentry/src/ui/style.css:2`) is violet `#8c78d8` mixed with 28 % ink and colours Sentry's selection, active borders and focus outline; the host has no violet token. Should it become `--timeline-accent` or `--primary`? **Until decided:** leave the line as it is; the inventory rule skips it.
- `chat-topics/app.css:1143` sets the `blk` tone to `--warning` in light but to `--attention` shifted 0.08 lighter and 10° warmer in dark, so dark blocked chats do not use the host's dark `--warning`. **Until decided:** leave line 1143 as it is and still give `blk` its `--ctf-tone-text: var(--warning-text)` as the recipe says.
