# Raw colours

Tailwind palette classes, `var()` utilities that spell out a token which already has a named utility, text colours mixed by hand and literal colours in CSS move onto the colour tokens. Target: the named colour utilities in [Color](../foundations/color.md) and [Status tones](../foundations/status-tones.md).

A palette class such as `text-emerald-500` is the same green in every palette and both modes; Nord, Dracula and the dark mode never see it. A hand mix (`color-mix(in oklab, var(--foreground) 72%, transparent)`) is a text tier nobody checks for contrast. An arbitrary `bg-(--timeline-accent)/12` paints the right colour but escapes the on-fill text swap in `theme.css`, which matches the named class `bg-timeline-accent/12` only.

## Spot it

| Variant | What it looks like | Sites |
| --- | --- | --- |
| A. Tailwind palette class | `text-emerald-400`, `text-emerald-500`, `text-neutral-950` | `standalone-plugins/report-bug/app.tsx` 864, 983, 1095; `apps/app/src/components/thread/ThreadInboxReason.tsx:571` |
| B. `var()` utility with a named twin | `bg-(--timeline-accent)`, `outline-(--ring)`, `hover:bg-(--state-hover)`, `text-[var(--warning-text)]` | `apps/app/src/components/sharing/SharePopover.tsx:445`, `apps/app/src/components/ui/managed-preview-link.tsx:462`, `apps/app/src/views/thread-detail/SplitThreadArea.tsx` 1358, 1627, `standalone-plugins/canvas/components/sources.tsx:520`, `standalone-plugins/canvas/components/node-inspector.tsx` 364, 926 |
| C. Hand-mixed text colour | `text-[color-mix(…var(--ink)_64%…)]` in TSX, `color: color-mix(in oklab, var(--foreground) 72%, transparent)` in CSS | `apps/app/src/components/promptbox/ComposerSuggestion.tsx:22`, `plugins/tasks/views/work/slip.tsx:40`, `standalone-plugins/chat-topics/app.css` 128, 984, 2450, `standalone-plugins/state-machines/src/styles/inspector.css` 681, 698 |
| D. Literal colour in a CSS declaration | `color: #ffffff`, `color: #1c1400` | `standalone-plugins/chat-topics/app.css` 2408, 2412, 2416 (`.ct-summary-circle`) |

Variant A, `standalone-plugins/report-bug/app.tsx:1095`:

```tsx
<Icon name="ShieldCheck" className="size-4 text-emerald-500" />
```

Variant A, `apps/app/src/components/thread/ThreadInboxReason.tsx:571` (the Send button on a needs-you row):

```tsx
"inline-flex h-5 cursor-pointer items-center gap-1 rounded-md bg-attention px-1.5 text-caption font-medium text-neutral-950 …"
```

Variant B, `apps/app/src/components/sharing/SharePopover.tsx:445`:

```tsx
"bg-(--timeline-accent)/12 text-(--timeline-accent) ring-1 ring-inset ring-(--timeline-accent)/25 hover:bg-(--timeline-accent)/18 hover:text-(--timeline-accent)"
```

Variant C, `standalone-plugins/state-machines/src/styles/inspector.css:698`:

```css
.stm-exception-heading {
  color: color-mix(in oklab, var(--warning-text) 72%, var(--muted-foreground));
}
```

Variant D, `standalone-plugins/chat-topics/app.css:2410` (the coloured counts beside a coworker chat, `components/project-items.tsx:411`):

```css
.ct-summary-circle[data-tone="warning"] {
  background: var(--warning, #eab308);
  color: #1c1400;
}
```

## Where this family stops

Other families own most literal colours. This page counts only the four variants above.

| Case | Owner |
| --- | --- |
| A literal inside a `var()` fallback (`var(--success, #22c55e)`) | [Token fallbacks](./token-fallbacks.md) |
| A plugin custom property defined with a literal or a mix (`--sentry-line: …`) | [Plugin CSS tokens](./plugin-css-tokens.md) |
| `bg-black/N`, `from-black/N`, `text-white` over media; `.dark [data-sidebar-mobile-backdrop]` (`app.css:2240`) | [Scrims](./scrims.md) |
| `rgb(0 0 0 / 0.44)` behind the Skill Discovery modal (`skill-discovery/app.css:1502`) | [Dialogs](./dialogs.md) |
| `rgb(0 0 0 / N)` in a `box-shadow` (`canvas/app.css` 908, 1198, 1244; `canvas/editor.css:684`; `self-improvement/app.css:32`) | [Shadows](./shadows.md) |
| The `.ct-summary-circle` element itself (a coloured count) | [Count badges](./count-badges.md), which does not list it yet. Its three literal `color` lines are counted here (variant D). |
| Any other literal colour in plugin or app CSS | Masks, theme sources, the brand mark and the ultracode gradient stay (see [Leave alone](#leave-alone)); the rows above own the rest. The variant D rule finds new ones. |
| A hand-drawn status dot or glyph (`bg-success`, `bg-timeline-accent` in a tone map) | [Status marks](./status-marks.md) |
| A dot pinned to a corner (`ThreadDetailView.tsx:3231`, `absolute … rounded-full bg-(--timeline-accent)` on the thread actions button) | [Count badges](./count-badges.md) (`corner-dots`). The variant B rule skips lines with both `absolute` and `rounded-full`. |
| A hand-mixed fill (`bg-[color-mix(…)]`, `background: color-mix(…)`) or border | [Surface fills](./surface-fills.md), [Status fills](./status-fills.md), [Borders](./borders.md) |
| A glyph on a small framed square whose fill, border and glyph colour come from a helper (`apps/app/src/components/plugin/management/plugin-ui.tsx` 241–243, `neutral(5)`, `neutral(14)`, `neutral(55)`) | [Icon tiles](./icon-tiles.md), which does not list it yet. Its `color: neutral(55)` (ink 55% into canvas) is not counted here. |
| `color: color-mix(in oklab, var(--brand, var(--foreground)) 70%, var(--ctf-label3))` (`chat-topics/app.css:2068`) | [Token fallbacks](./token-fallbacks.md) first (`--brand` is not a host token). After that edit the line is a variant C mix and the rule finds it. |
| The Send button around the `text-neutral-950` class (`ThreadInboxReason.tsx:571`) | [Buttons](./buttons.md). This page owns only its text colour. |

A class string often carries other families' classes too: `ThreadInboxReason.tsx:571` and `managed-preview-link.tsx:462` also set a control height ([Control heights](./control-heights.md)) and a focus ring ([Focus rings](./focus-rings.md)), and `ThreadInboxReason.tsx:571` a disabled opacity ([Disabled opacity](./disabled-opacity.md)). Each family changes its own classes on the line and counts the line.

## Recipe

These are class and property swaps, with no import changes. Every `--color-*` in `theme.css` has a named utility that compiles in the app and in every plugin, because the generated plugin theme maps them (`packages/plugin-build/scripts/generate-plugin-theme.mjs` reads `theme.css`). The three twins declared in `apps/app/src/app.css` (`timeline-meta`, `timeline-figure`, `timeline-rail`, lines 4 to 6) compile in the app only: `plugin-theme.generated.ts` has none of them. In a plugin, keep `text-(--timeline-meta)` and the like until the plugin theme includes them. Plugin CSS reads the same tokens as `var(--token)`. A plugin built outside this repository gets the same theme from `@omnyo/plugin-build`.

### A. Tailwind palette class

| Before | After | Why |
| --- | --- | --- |
| `text-emerald-400`, `text-emerald-500` (`report-bug/app.tsx` 864, 983, 1095) | `text-success-foreground` | The redaction marks say "this is safe"; `--success-foreground` is the green text token and follows every palette ([Color](../foundations/color.md#tailwind-palette-and-keyword-colours)). |
| `text-neutral-950` on `bg-attention` (`ThreadInboxReason.tsx:571`) | `text-attention-foreground` | Needs the token in [Build first](#build-first). `NavBadgeMark` paints the same need today with an inline mix. |

```tsx
// before (report-bug/app.tsx:983)
<Icon name="EyeOff" className="size-3.5 shrink-0 text-emerald-500" />
// after
<Icon name="EyeOff" className="size-3.5 shrink-0 text-success-foreground" />
```

Line 864 sits on a dark screenshot overlay (`bg-gradient-to-t from-black/80` at line 861). In dark mode `--success-foreground` is `var(--success)`; in light it is `--success` 75% with black, darker than `emerald-400`. Check it on a light-mode screenshot; if it is too dark there, the overlay is the problem ([Scrims](./scrims.md) gives the overlay a token).

### B. `var()` utility with a named twin

Drop the parentheses or brackets. The colour does not change.

| Before | After |
| --- | --- |
| `bg-(--timeline-accent)/12`, `ring-(--timeline-accent)/25`, `hover:bg-(--timeline-accent)/18`, `text-(--timeline-accent)`, `hover:text-(--timeline-accent)` | `bg-timeline-accent/12`, `ring-timeline-accent/25`, `hover:bg-timeline-accent/18`, `text-timeline-accent`, `hover:text-timeline-accent` |
| `hover:bg-(--state-hover) active:bg-(--state-active)` | `hover:bg-state-hover active:bg-state-active` |
| `outline-(--ring)` | `outline-ring` |
| `text-[var(--warning-text)]` | `text-warning-text` |

```tsx
// before (SharePopover.tsx:445)
"bg-(--timeline-accent)/12 text-(--timeline-accent) ring-1 ring-inset ring-(--timeline-accent)/25 hover:bg-(--timeline-accent)/18 hover:text-(--timeline-accent)"
// after
"bg-timeline-accent/12 text-timeline-accent ring-1 ring-inset ring-timeline-accent/25 hover:bg-timeline-accent/18 hover:text-timeline-accent"
```

`bg-timeline-accent/12` is in the on-fill list in `theme.css` (line 1596), and `hover:bg-…` is covered by `[class*="hover:bg-"]:hover` (line 1632), so muted text inside the share button widens to its on-fill tier after the swap. `bg-(--timeline-accent)/12` is in neither list.

The list of tokens with a named twin is every `--color-X: var(--X)` in the `@theme inline` blocks of `theme.css` and `app.css` (65 today, including `timeline-meta`, `timeline-figure` and `timeline-rail` from `app.css`). A token without one (`--sidebar-search-match`, `--chrome-foreground`, `--material-raised`) keeps the `bg-(--token)` form. The rule lists all of them except `brand-discord`, which [Unused tokens](./unused-tokens.md) removes.

### C. Hand-mixed text colour

Use the text token for the role, and check it is close. The values below are oklch lightness in light / dark mode for the default palette, from `theme.css`. Both Chat Topics mixes are secondary text, so they take `--muted-foreground`, about 0.05 lighter in light mode and 0.05 dimmer in dark. `--readback-foreground` is nearer in the default palette, but it is the timeline's role, and the built-in palettes set it lighter than muted (see [Open questions](#open-questions)).

| Site | Mix | Mix lightness | Use | Token lightness |
| --- | --- | --- | --- | --- |
| `ComposerSuggestion.tsx:22` (`READY_TEXT_CLASS`) | ink 64% into canvas | 0.519 / 0.650 | `text-muted-foreground` | 0.518 / 0.657 |
| `chat-topics/app.css:128` (`.ct-thread-usage small`) | muted 80% into foreground | 0.464 / 0.705 | `var(--muted-foreground)` | 0.518 / 0.657 |
| `chat-topics/app.css:984` (`.ctf-title` on earlier rows) | foreground at 72% alpha | about 0.45 / 0.70 on the sidebar | `var(--muted-foreground)` | 0.518 / 0.657 |
| `slip.tsx:40` (`WORK_ATTENTION_CLASS.failing`) | destructive text 80% into foreground | 0.41 / about 0.72 | No token yet: leave it (see below) | `--destructive-text` 0.45 / 0.68 |
| `state-machines/.../inspector.css` 681, 698 (alternate path labels) | warning text 72% into muted | same lightness as `--warning-text`, less chroma | `var(--warning-text)` | 0.52 / 0.75 |
| `chat-topics/app.css:2450` (`.ct-row-summary` of a needs-input row) | warning text 72% into muted | as above | `var(--warning-text)` | 0.52 / 0.75 |

```css
/* before (chat-topics/app.css:128) */
color: color-mix(in oklab, var(--muted-foreground) 80%, var(--foreground));
/* after */
color: var(--muted-foreground);
```

`slip.tsx:40` is not a plain swap. The text sits on the failing card's own
tint (`CARD_TINT_CLASS.failing`, destructive 11% into `--surface-elevated`,
line 47). Its `review` twin uses `text-status-needs-you-text`, a token stepped
towards ink so it reads on its tint; destructive has no such step. Plain
`text-destructive-text` on that tint is about 4.3:1 in the default dark palette
(6.6:1 in light), below the 4.5:1 the mix reaches (about 5.2:1). Leave the line
until a stepped failed-text token exists (see [Open questions](#open-questions)).

The fallback inside `chat-topics/app.css:2452` belongs to [Token fallbacks](./token-fallbacks.md); drop it in the same edit.

### D. Literal colour in a CSS declaration

The three lines put text on a solid status fill.

| Line | Fill | Before | After |
| --- | --- | --- | --- |
| 2416 | `--destructive` | `color: #ffffff;` | `color: var(--destructive-foreground);` ([Status tones](../foundations/status-tones.md): text on a `--destructive` fill) |
| 2408 | `--success` | `color: #ffffff;` | No token for text on a solid success fill: leave it (see [Open questions](#open-questions)) |
| 2412 | `--warning` | `color: #1c1400;` | No token for text on a solid warning fill: leave it |

The `var(--success, #16a34a)` fallbacks on the lines above them belong to [Token fallbacks](./token-fallbacks.md). If [Count badges](./count-badges.md) moves the circle onto a shared count mark first, these lines go with it.

### When no token fits

Keep the mix only when no text token is within about 0.02 lightness in both modes, and write a comment that says why. `ComposerSuggestion.tsx:25` (`SHADOW_TEXT_CLASS`, ink 46%, 0.653 / 0.526) is such a case: ghost text is meant to be fainter than `--subtle-foreground` (0.56 / 0.605). A colour the design needs in more than one place is a new token: add it to `theme.css` with its `@theme inline` mapping, its mobile mapping and a contrast test first, as [Build first](#build-first) does for `--attention-foreground`.

## Leave alone

| What | Where | Why |
| --- | --- | --- |
| Theme sources | `apps/app/src/components/ui/theme.css`, `apps/app/src/lib/themes/`, code themes, `markdown-code-highlight.css` (`--sh-*`) | They define the tokens. |
| Brand colour | `#ff4f17` in `onboarding-brand.css:21`, `onboarding-intro.css:119` | The Omnyo mark ([Color](../foundations/color.md)). |
| The ultracode gradient | `apps/app/src/app.css` 524–546 | A fixed purple shimmer on the `ultracode` glyphs, the same in every palette. |
| Masks | `#000` in `mask-image` (chat-topics 34 lines, `FooterStatusLine.tsx`) | A mask reads alpha, not colour. |
| QR code quiet zone | `bg-white` in `MobileAppSection.tsx:76`, `plugins/connect/app.tsx:324` | A QR code needs white in every palette. |
| Canvas 2D and generated images | `report-bug/src/redacted-screenshot.ts`, `apps/app/src/lib/favicon-color-preference.ts`, `canvas/components/edges-canvas.ts`, `canvas/components/grid-canvas.ts` | Drawn with the canvas API, which cannot read CSS variables. The canvas edge colours are an open question in [Color](../foundations/color.md#open-questions). |
| Categorical and identity hues | `--cnv-accent-*` (`canvas/app.css` 961–974), `--wgh-lane*` (`workspace-github/workbench.css` 2–38), `team-chat/app/depth.ts` 21–23, project hue (`ProjectFace.tsx:24`, `useProjectIcon.ts:460`), `--cg-group-color` text mix (`chat-groups/app.css:206`) | A hue per item, not a role. No token family exists; see [Open questions](#open-questions). |
| Chart series | `plugins/inline-vis/frame.ts` 54–61, `standalone-plugins/canvas/lib/frame-document.ts:84` | Each defines its own `--chart-1` … `--chart-6`. No shared series tokens; see [Open questions](#open-questions). |
| Palette previews | `plugins/theme-preview/`, provider `iconTint` hex, `tasks/story-fixtures.ts` | Swatches, brand marks and fixture data. |
| Shared-ui modules | `packages/shared-ui/src/components/ui/nav-strip.tsx:524` | The target itself. It moves to `text-attention-foreground` with the [Build first](#build-first) commit. |
| Ghost suggestion text | `ComposerSuggestion.tsx:25` | No text token is that faint (see [When no token fits](#when-no-token-fits)). |
| A key hint on the recommended answer | `chat-topics/app.css:2526` (`.ctf-answer-option[data-recommended] kbd`, `--background` at 70% alpha on a `--timeline-accent` fill) | Secondary text on an accent fill; no token. Add the comment [When no token fits](#when-no-token-fits) asks for. |
| Plugin category glyphs | `PluginCategoryIcon`, `apps/app/src/components/plugin/management/plugin-ui.tsx:138` (`--file-accent`, `--success`, `--warning`, `--attention` or `--pr-merged` mixed 75% with ink, by category) | A hue per category, not a state. Same question as the categorical hues above. |
| Tasks project colours | `plugins/tasks/views/manage/shared.tsx:5` (`COLOR_PALETTE`, CSS named colours such as `steelblue`) | Colours a person picks for a project and stores with it. |
| Drawings of the product | `apps/app/src/components/showcase-hero/*` (`showcase-tokens.ts`), `plugins/plugin-api-docs/src/wireframes.tsx` | Illustrations of the interface, as [Cards](./cards.md) also leaves them. |
| `forced-colors:` keywords | `outline-[Highlight]`, `border-[CanvasText]` | System colours, valid only in forced colours. |

## Check your work

1. Search again: `rg -n 'text-(emerald|neutral)-\d|bg-\(--(timeline-accent|state-hover|state-active)\)|outline-\(--ring\)|text-\[var\(--warning-text\)\]|^\s*color:\s*#' apps/app/src plugins standalone-plugins` returns only sites left for an open question.
2. Tests, through the build queue:

   ```sh
   node scripts/build-queue.mjs --label raw-colors -- pnpm --filter @omnyo/app exec vitest run src/components/ui/text-tier-guard.test.ts src/components/sharing/SharePopover.test.tsx src/components/thread/ThreadInboxReason.test.tsx src/components/promptbox/ComposerSuggestion.test.tsx
   node scripts/build-queue.mjs --label raw-colors -- pnpm --filter omnyo-plugin-omnyo--report-bug test
   node scripts/build-queue.mjs --label raw-colors -- pnpm --filter omnyo-plugin-canvas test
   ```

   Run `omnyo-plugin-tasks`, `omnyo-plugin-state-machines` and `omnyo-plugin-chat-topics` tests the same way for those plugins. `text-tier-guard.test.ts` checks that every tinted `bg-*/N` class is in the on-fill list.
3. Catalog: Foundations → Color (`foundations--color`) and States in [`theme.stories.tsx`](../../../apps/app/src/components/ui/theme.stories.tsx) for the tokens you used.
4. Light and dark, and one other palette (Nord or Catppuccin, which swaps the attention and warning hues): the share button, the Report bug redaction marks, the canvas stale-draft warnings and the needs-you Send button.
5. Forced colours: text colours become `CanvasText`; check the Send button keeps a visible edge.
6. Coarse pointer: no change.
7. Regenerate the inventory.

## Build first

Each token added here follows [Adding or removing a token](README.md#adding-or-removing-a-token).

Two sites wait on a token. `ThreadInboxReason.tsx:571` waits on `--attention-foreground` below. `plugins/tasks/views/work/slip.tsx:40` waits on a stepped failed-text token (see [Open questions](#open-questions)); the `mixed-text` rule still counts it, so do not move it. The rest of the family does not wait.

**`--attention-foreground`**, text on an `--attention` fill. [Status tones](../foundations/status-tones.md#open-questions) proposes it; the value is what `NavBadgeMark` already paints.

| Where | Add |
| --- | --- |
| `theme.css` `@theme inline` (beside `--color-attention-text`) | `--color-attention-foreground: var(--attention-foreground);` |
| `theme.css` `:root, .light` (beside `--attention-text`, line 919) | `--attention-foreground: color-mix(in oklch, var(--attention) 20%, var(--ink));` |
| `theme.css` `.dark` (beside line 1249) | `--attention-foreground: color-mix(in oklch, var(--attention) 20%, var(--canvas));` |
| `apps/mobile/global.css` | `--color-attention-foreground: var(--attention-foreground);` then `pnpm --filter @omnyo/mobile theme:generate` (the parity test in `theme-vars.test.ts` needs both) |
| `theme.test.ts` | A case beside the text contrast checks (line 422): `--attention-foreground` on `--attention` is at least 4.5:1 in light and dark, for every built-in palette. |
| `packages/shared-ui/src/components/ui/nav-strip.tsx:524` | `"bg-attention text-attention-foreground"` in place of the two inline mixes. |
| Docs | A row in [Status tones](../foundations/status-tones.md) and [Color](../foundations/color.md); the Color story's status swatches in `theme.stories.tsx`. |

Built-in palettes need no edit: the token derives from `--attention`, which every palette sets. Plugins get `text-attention-foreground` from the next generated plugin theme.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "palette-class",
      "pattern": "(?<![\\w-])(?:[\\w\\[\\]&>=/.:-]+:)?(?:text|bg|border(?:-[trblxy])?|ring|ring-offset|fill|stroke|from|to|via|outline|decoration|divide|shadow|accent|caret|placeholder)-(?:red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone)-\\d{2,3}(?:/\\d+)?(?![\\w-])",
      "fileTypes": ["ts", "tsx"],
      "exclude": ["packages/shared-ui/src/components/ui/", "packages/plugin-registry/"],
      "note": "Variant A: a Tailwind palette colour in a class."
    },
    {
      "id": "named-twin",
      "pattern": "(?<![\\w-])(?:[\\w\\[\\]&>=/.:-]+:)?(?:bg|text|border(?:-[trblxy])?|outline|ring|fill|stroke|divide|decoration|from|via|to)-(?:\\(--|\\[var\\(--)(?:accent|accent-foreground|attention|attention-text|background|border|border-hairline|border-seam|border-seam-vertical|card|card-foreground|control-primary|control-primary-foreground|control-primary-hover|destructive|destructive-foreground|destructive-text|diff-added|diff-removed|file-accent|foreground|input|muted|muted-foreground|popover|popover-foreground|pr-merged|primary|primary-foreground|readback-foreground|ring|secondary|secondary-foreground|sidebar|sidebar-accent|sidebar-accent-foreground|sidebar-border|sidebar-foreground|sidebar-ring|state-active|state-hover|subtle-foreground|success|success-foreground|surface-attention|surface-destructive|surface-destructive-border|surface-elevated|surface-raised|surface-raised-solid|surface-recessed|surface-recessed-soft-solid|surface-recessed-solid|surface-scrim|surface-selected|surface-selected-border|surface-thumb|timeline-accent|timeline-figure|timeline-meta|timeline-rail|version-upgrade|warning|warning-text)\\)",
      "fileTypes": ["ts", "tsx"],
      "exclude": ["packages/shared-ui/src/components/ui/", "packages/plugin-registry/"],
      "unless": "(?<![\\w:-])absolute(?![\\w-])[^\"'`]*(?<![\\w:-])rounded-full(?![\\w-])",
      "note": "Variant B: bg-(--token) or text-[var(--token)] where bg-token exists. Skips corner dots (count-badges)."
    },
    {
      "id": "css-literal",
      "pattern": "^\\s*(?:color|background(?:-color)?|fill|stroke|outline-color|border(?:-[a-z]+)*-color)\\s*:\\s*(?:#[0-9a-fA-F]{3,8}\\b|(?:rgba?|hsla?|oklch|oklab)\\()",
      "unless": "(?:rgba?|hsla?)\\(0[ ,]+0%?[ ,]+0%?",
      "fileTypes": ["css"],
      "exclude": [
        "apps/app/src/components/ui/theme.css",
        "apps/app/src/app.css",
        "apps/app/src/components/onboarding/",
        "apps/app/src/components/ui/markdown-code-highlight.css",
        "packages/shared-ui/src/components/ui/",
        "packages/plugin-registry/",
        "plugins/theme-preview/"
      ],
      "note": "Variant D: a literal colour as a declaration's whole value. Skips black scrims and shadows (scrims, dialogs, shadows), theme sources, the brand mark and app.css (the ultracode gradient and the drawer veil)."
    },
    {
      "id": "mixed-text",
      "pattern": "text-\\[color-mix\\(in_\\w+,var\\(--(?:ink|foreground|muted-foreground|destructive-text|warning-text)\\)_\\d|^\\s*color:\\s*color-mix\\((?:\\s*in \\w+,\\s*var\\(--(?:ink|foreground|muted-foreground|warning-text|destructive-text)\\)\\s|\\s*$)",
      "unless": "_46%",
      "exclude": ["packages/shared-ui/src/components/ui/", "packages/plugin-registry/", "apps/app/src/components/ui/theme.css"],
      "note": "Variant C: a text colour mixed from a text token. Skips the ghost suggestion text (46%)."
    }
  ],
  "sites": []
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**33 matching lines in 11 files** (app 6 · standalone plugins 26 · plugins 1).

### `palette-class` — 4 lines in 2 files

Variant A: a Tailwind palette colour in a class.

| File | Lines |
| --- | --- |
| [apps/app/src/components/thread/ThreadInboxReason.tsx](../../../apps/app/src/components/thread/ThreadInboxReason.tsx) | 571 |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 864, 983, 1095 |

### `named-twin` — 7 lines in 5 files

Variant B: bg-(--token) or text-[var(--token)] where bg-token exists. Skips corner dots (count-badges).

| File | Lines |
| --- | --- |
| [apps/app/src/components/sharing/SharePopover.tsx](../../../apps/app/src/components/sharing/SharePopover.tsx) | 445 |
| [apps/app/src/components/ui/managed-preview-link.tsx](../../../apps/app/src/components/ui/managed-preview-link.tsx) | 462 |
| [apps/app/src/views/thread-detail/SplitThreadArea.tsx](../../../apps/app/src/views/thread-detail/SplitThreadArea.tsx) | 1358, 1627 |
| [standalone-plugins/canvas/components/node-inspector.tsx](../../../standalone-plugins/canvas/components/node-inspector.tsx) | 364, 926 |
| [standalone-plugins/canvas/components/sources.tsx](../../../standalone-plugins/canvas/components/sources.tsx) | 520 |

### `css-literal` — 9 lines in 1 files

Variant D: a literal colour as a declaration's whole value. Skips black scrims and shadows (scrims, dialogs, shadows), theme sources, the brand mark and app.css (the ultracode gradient and the drawer veil).

| File | Lines |
| --- | --- |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 2408, 2412, 2416 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 2408, 2412, 2416 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 2408, 2412, 2416 |

### `mixed-text` — 13 lines in 4 files

Variant C: a text colour mixed from a text token. Skips the ghost suggestion text (46%).

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/ComposerSuggestion.tsx](../../../apps/app/src/components/promptbox/ComposerSuggestion.tsx) | 22 |
| [plugins/tasks/views/work/slip.tsx](../../../plugins/tasks/views/work/slip.tsx) | 40 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 128, 984, 2450 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 128, 984, 2450 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 128, 984, 2450 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 681, 698 |

<!-- inventory:end -->

## Open questions

- **Which tier is ink 64%?** `ComposerSuggestion.tsx:22` mixes ink 64% into canvas. That equals `--muted-foreground` in the default palette (0.519 / 0.650 against 0.518 / 0.657) and `--readback-foreground` in the built-in palettes, and [Color](../foundations/color.md#hand-mixed-neutrals-and-arbitrary-colour-classes) maps it to readback. **Until decided:** use `text-muted-foreground`, as the recipe says; it keeps the default look.
- **Chart series have no shared tokens.** `inline-vis/frame.ts` 54–61 sets `--chart-1` to `--timeline-accent` plus five fixed hex pairs, and `canvas/lib/frame-document.ts:84` maps `--chart-1` … `--chart-6` onto accent and status colours. **Until decided:** leave both sets as they are; they are in Leave alone.
- **Categorical hues have no token family.** Canvas card accents, Workspace GitHub lanes, Team Chat depth, the project hue and `PluginCategoryIcon` each derive their own. **Until decided:** leave them as they are; they are in Leave alone.
- **Failed text on its own tint.** `plugins/tasks/views/work/slip.tsx:40` mixes `--destructive-text` 80% into foreground because plain `--destructive-text` drops to about 4.3:1 on the failing card's tint in dark mode, and failed has no stepped text token like `--color-status-needs-you-text`. **Until decided:** leave line 40 as it is.
- **Success and warning counts on a solid fill.** `.ct-summary-circle` puts white on `--success` (`chat-topics/app.css:2408`) and `#1c1400` on `--warning` (`:2412`); only `--destructive` has a text-on-fill token. **Until decided:** move line 2416 to `var(--destructive-foreground)` and leave 2408 and 2412.
