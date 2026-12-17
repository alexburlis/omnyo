# Font families

A font stack written out by hand (`ui-monospace, monospace`, `"Inter, sans-serif"`, `system-ui, -apple-system, sans-serif`) moves onto the family tokens. Target: [Type → Families](../foundations/type.md#families) (`font-sans`, `font-mono`, `font-serif`, or `var(--font-*)` in CSS).

Why it matters: a custom theme can replace `--font-sans`, `--font-mono`,
`--font-serif` and `--font-terminal` in its `:root, .light` block
([`theming.md`](../../../plugins/omnyo-guide/skills/omnyo-cli/references/theming.md#changing-fonts)).
A stack written out by hand ignores that, and it drifts from the app's own
stack (`Inter` is not in it at all).

| Token | Class | Value (light and dark) | Use for |
| --- | --- | --- | --- |
| `--font-sans` | `font-sans` | `-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif` | Everything. `body` already sets it, so most code writes nothing. |
| `--font-mono` | `font-mono` | `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace` | Code, paths, branch names, commands, ids. |
| `--font-serif` | `font-serif` | `ui-serif, "New York", Georgia, serif` | Serif prose (2 uses). |
| `--font-terminal` | none | Nerd Font stack, then the mono stack | The integrated terminal only. |

## Spot it

The rules in [Inventory](#inventory) match 3 lines on 17 Dec 2026. Most plugin
code already reads the tokens: `font-family: var(--font-mono)` and the
`font-mono` class are the norm.

| Variant | What it looks like | Site |
| --- | --- | --- |
| A. Literal stack in plugin CSS | `font-family: ui-monospace, monospace;` | [`sentry/src/ui/style.css:503`](../../../standalone-plugins/sentry/src/ui/style.css) (`.sentry-path`) |
| B. Literal stack passed to a library | `fontFamily: "Inter, sans-serif"` in the Mermaid config | [`markdown-mermaid-diagram.tsx:345`](../../../apps/app/src/components/ui/markdown-mermaid-diagram.tsx) |
| C. Literal stack on a 2D canvas | `ctx.font = "12px system-ui, -apple-system, sans-serif"` for edge labels | [`canvas/components/edges-canvas.ts:263`](../../../standalone-plugins/canvas/components/edges-canvas.ts) |

```css
/* A: standalone-plugins/sentry/src/ui/style.css:501 */
:where(.sentry-panel) .sentry-path {
  overflow-wrap: anywhere;
  font-family: ui-monospace, monospace;
  font-size: var(--text-xs, 0.75rem);
}
```

```ts
// B: apps/app/src/components/ui/markdown-mermaid-diagram.tsx:345
fontFamily: "Inter, sans-serif",

// C: standalone-plugins/canvas/components/edges-canvas.ts:263
ctx.font = "12px system-ui, -apple-system, sans-serif";
```

Who owns a line that two families match. A family token with a fallback
(`var(--font-mono, ui-monospace, monospace)` and longer stacks after it, 12
lines in `state-machines`, `canvas`, `plugins/docs` and `plugins/tasks`,
including `font:11px var(--font-mono,monospace)` at `plugins/docs/app.tsx:505`) belongs to [token-fallbacks](token-fallbacks.md).
So do the 7 `font-family: var(--default-mono-font-family, ui-monospace, monospace)`
lines in `standalone-plugins/stats/app.css` (72, 519, 656) and
`standalone-plugins/workdesk/app.css` (376, 420, 441, 568): token-fallbacks'
"not a host token" rule counts them and gives the same fix,
`var(--font-mono)`, so the rule here skips them. The size in a `ctx.font`
string is [text-sizes](text-sizes.md) territory, but the line is counted once,
here.

## Recipe

There is nothing to import.

### A. Plugin CSS

```css
/* Before */
font-family: ui-monospace, monospace;
/* After */
font-family: var(--font-mono);
```

When the plugin renders the element in its own TSX, the `font-mono` class does
the same and the declaration can go. Never add a fallback: the host declares
all four tokens on `:root`.

### B. A library that takes a font string

Read the token when you build the config, as
[`plugins/monaco-editor/app.tsx:352`](../../../plugins/monaco-editor/app.tsx)
does for Monaco:

```ts
// Before (markdown-mermaid-diagram.tsx:345)
fontFamily: "Inter, sans-serif",

// After
fontFamily:
  getComputedStyle(document.documentElement).getPropertyValue("--font-sans").trim() ||
  undefined,
```

`buildMermaidConfig` already runs in the browser (it calls
`resolveMermaidThemePalette()`, which reads computed styles), so the read is
safe there. A theme that changes `--font-sans` applies to diagrams drawn after
the change.

### C. A 2D canvas

`ctx.font` cannot read a CSS variable. The edge layer already resolves its
colours from the canvas's computed style in `resolveColors()`
([`edges-canvas.ts:100`](../../../standalone-plugins/canvas/components/edges-canvas.ts)),
cached per theme key. Resolve the font there too:

```ts
// In resolveColors(), next to strokeColor and labelColor
const size = style.getPropertyValue("--text-xs").trim();
const family = style.getPropertyValue("--font-sans").trim();
if (size !== "" && family !== "") this.labelFont = `${size} ${family}`;

// In draw(), line 263: before
ctx.font = "12px system-ui, -apple-system, sans-serif";
// after (labelFont defaults to the old string)
ctx.font = this.labelFont;
```

`--text-xs` is `0.75rem` (12 px) with a fine pointer; `ctx.font` accepts
`rem`.

## Leave alone

| Site | Why |
| --- | --- |
| `TERMINAL_FONT_FAMILY` in [`ThreadTerminalView.tsx:83`](../../../apps/app/src/components/thread/terminal/ThreadTerminalView.tsx) | The fallback for `--font-terminal`, which the file reads at runtime (`TERMINAL_FONT_CSS_VARIABLE`). |
| `ThreadTerminalView.tsx:393` `terminal.options.fontFamily = …` | Passes the resolved value to xterm; no literal. The rule skips template strings. |
| `plugins/monaco-editor/app.tsx:352` | Already reads `--font-mono`. |
| [`standalone-plugins/report-bug/src/redacted-screenshot.ts:715`](../../../standalone-plugins/report-bug/src/redacted-screenshot.ts) `ctx.font = "600 12px -apple-system, …"` | Draws labels into an exported screenshot image; the rule excludes the file. |
| `plugins/agent-annotations/page-script.ts` | Injected into third-party pages, where the host tokens do not exist. |
| `plugins/theme-preview` | Shows theme fonts by name on purpose. |
| `apps/app/src/components/ui/theme.css` | Declares the tokens. |

## Check your work

- **Tests.** `node scripts/build-queue.mjs --label font-families -- pnpm --filter @omnyo/app test src/components/ui/markdown-mermaid-diagram`
  for the Mermaid change (no `--` before the filter, or Vitest ignores it and
  runs every test) (`markdown-mermaid-diagram.test.ts` and
  `.render.test.tsx`). For the plugins, run the plugin's own tests with
  `pnpm --filter <package name> test` through the build queue.
- **Catalog.** `pnpm --filter @omnyo/app storybook`, Foundations → Type
  (`foundations--type`), Families.
- **Theme.** Apply a custom theme that sets `--font-sans` and `--font-mono`
  (see `theming.md` above): Mermaid diagrams, canvas edge labels and the
  Sentry path follow it.
- **Light and dark, coarse pointer, forced colours.** Fonts do not change with
  any of them; check only that nothing falls back to Times (a missing
  variable shows as the browser's default serif).

## Inventory

```inventory
{
  "rules": [
    {
      "id": "css-font-family",
      "pattern": "font-family:(?!\\s*(?:var\\(--font-(?:sans|mono|serif|terminal)\\b|inherit\\b))",
      "unless": "var\\(--default-mono-font-family\\b",
      "fileTypes": ["css", "ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/ui/theme.css",
        "standalone-plugins/canvas/lib/frame-styles.ts",
        "plugins/inline-vis/frame.ts",
        "plugins/agent-annotations/page-script.ts",
        "plugins/theme-preview"
      ],
      "note": "Variant A: a literal stack in CSS. Use `var(--font-mono)` or `var(--font-sans)`. `--default-mono-font-family` lines are counted by token-fallbacks."
    },
    {
      "id": "js-font-family",
      "pattern": "\\bfontFamily\\s*[:=]\\s*[\"'`](?!inherit|var\\(--font-|\\$\\{)",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/theme-preview"
      ],
      "note": "Variant B: a literal stack in a style object or library config. Read `--font-sans` or `--font-mono` with `getComputedStyle`."
    },
    {
      "id": "canvas-font",
      "pattern": "\\.font\\s*=\\s*[\"'`][^\"'`]*(?:system-ui|-apple-system|sans-serif|monospace|serif)",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/theme-preview",
        "standalone-plugins/report-bug/src/redacted-screenshot.ts"
      ],
      "note": "Variant C: a literal stack on a 2D canvas context. Resolve `--text-*` and `--font-sans` from computed style before drawing."
    }
  ],
  "sites": []
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**3 matching lines in 3 files** (standalone plugins 2 · app 1).

### `css-font-family` — 1 lines in 1 files

Variant A: a literal stack in CSS. Use `var(--font-mono)` or `var(--font-sans)`. `--default-mono-font-family` lines are counted by token-fallbacks.

| File | Lines |
| --- | --- |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 503 |

### `js-font-family` — 1 lines in 1 files

Variant B: a literal stack in a style object or library config. Read `--font-sans` or `--font-mono` with `getComputedStyle`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/ui/markdown-mermaid-diagram.tsx](../../../apps/app/src/components/ui/markdown-mermaid-diagram.tsx) | 345 |

### `canvas-font` — 1 lines in 1 files

Variant C: a literal stack on a 2D canvas context. Resolve `--text-*` and `--font-sans` from computed style before drawing.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/components/edges-canvas.ts](../../../standalone-plugins/canvas/components/edges-canvas.ts) | 263 |

<!-- inventory:end -->
