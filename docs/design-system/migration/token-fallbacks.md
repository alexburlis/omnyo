# Token fallbacks

Plugin stylesheets read host tokens with a second value after the comma, and some read names the host never declares; drop the fallback and use a name the host declares. Target: `var(--token)` with no fallback.

Plugins render inside the host page, which declares its tokens on `<html>`,
so a plugin's `var(--muted-foreground, #888)` never uses `#888`. A fallback is
dead code at best. At worst it hides a name that does not exist: then the
fallback is what renders, in every palette and both modes, and nobody notices
until the fallback is wrong. Read [Color](../foundations/color.md),
[Type](../foundations/type.md), [Size and shape](../foundations/size-and-shape.md)
and [Motion](../foundations/motion.md) for the token values quoted below.

## Which names the host declares

Plugin CSS (in `plugins/` and `standalone-plugins/`) is appended to the
plugin's compiled Tailwind output without being run through Tailwind
(`buildTailwindCss` in
[`build-plugin-app.ts`](../../../packages/plugin-build/src/build-plugin-app.ts)),
and the plugin's Tailwind input reads the host theme as
`@theme inline reference`
([`plugin-theme.generated.ts`](../../../packages/plugin-build/src/generated/plugin-theme.generated.ts)),
which declares nothing. So a name exists at run time only if the host app's
CSS declares it.

| Kind of name | Declared at run time? | Examples |
| --- | --- | --- |
| Tokens in the unlayered blocks of [`theme.css`](../../../apps/app/src/components/ui/theme.css) (`:root` at lines 296–366 for motion; `:root, .light` and `.dark` at 842–1478 for the rest) and in [`app.css`](../../../apps/app/src/app.css) (`:root, .dark` at line 15) | Always | `--background`, `--popover`, `--material-raised`, `--success`, `--radius`, `--font-mono`, `--font-sans`, `--motion-duration-fast`, `--shadow-md`, `--pill-shadow`, `--rail-thumb` |
| Tailwind theme names from `@theme` blocks | Only while some host CSS or utility reads them with `var()`; Tailwind drops the rest | Declared in the built app CSS today: `--text-xs` … `--text-display` with their `--line-height` twins, `--text-lg`, `--text-xl`, `--text-2xl` (Tailwind's stock 18, 20 and 24 px), `--radius-sm`, `--radius-lg`, `--radius-xl`, `--radius-2xl`, `--color-border`, `--default-mono-font-family`. Not declared: **`--radius-md`**, **`--radius-row`**, `--color-background`, `--color-muted-foreground` and every other `--color-*` |
| Names nothing declares in the host page | Never | `--brand`, `--surface-success`, `--chart-1` (canvas and inline-vis declare `--chart-*` only inside their frames) |

Checked against `apps/app/dist/assets/app-*.css` built on 17 Dec 2026 and
`standalone-plugins/chat-topics/dist/app.css`; neither contains
`--radius-md:`.

## Spot it

Counts are from 17 Dec 2026, tests and stories left out.

**Not a host token** (39 lines in 9 files, 9 of them `var(--radius-md)` with
no fallback). The fallback, or nothing, is what renders.

```css
/* standalone-plugins/chime/app.css:10 */
border-bottom: 1px solid var(--color-border, var(--border));
/* standalone-plugins/stats/app.css:72 */
font-family: var(--default-mono-font-family, ui-monospace, monospace);
/* standalone-plugins/chat-topics/app.css:1949 */
border: 1.5px solid var(--brand, var(--muted-foreground));
/* standalone-plugins/workdesk/app.css:888 */
background: var(--surface-success, var(--surface-raised-solid));
/* standalone-plugins/canvas/editor.css:482 */
fill: var(--cnv-accent, var(--chart-1, var(--primary)));
/* plugins/storage-retention/src/worktrees/style.css:89: renders square */
border-radius: var(--radius-md);
/* standalone-plugins/canvas/app.css:96: renders the 8px fallback */
border-radius: var(--radius-md, 8px);
```

**A literal colour after a colour token** (23 lines in
`standalone-plugins/chat-topics/app.css`, `standalone-plugins/report-bug/app.css`,
`standalone-plugins/skill-discovery/app.css` and `standalone-plugins/workdesk/app.css`).

```css
/* standalone-plugins/chat-topics/app.css:2333 */
background: var(--success, #22c55e);
/* standalone-plugins/chat-topics/app.css:2340 */
background: var(--destructive-text, var(--destructive, #ef4444));
/* standalone-plugins/report-bug/app.css:134 */
color: var(--success-foreground, #22c55e);
/* standalone-plugins/workdesk/app.css:246 */
box-shadow: var(--pill-shadow, 0 1px 1px rgb(0 0 0 / 0.06));
```

**A chain of tokens** (102 lines, most in `canvas/project.css`,
`canvas/app.css`, `chat-topics/app.css` and `chat-topics/task-manager.css`).

```css
/* standalone-plugins/canvas/project.css:434 */
background: var(--material-raised, var(--popover, var(--card)));
/* standalone-plugins/chat-topics/task-manager.css:17 */
background: var(--state-hover, color-mix(in oklab, var(--foreground) 6%, transparent));
```

**A motion, type or radius value after its token** (100, 66 and 11 lines).
Most repeat the token's value; some are wrong.

```css
/* standalone-plugins/canvas/app.css:392 */
transition: opacity var(--motion-duration-fast, 150ms) var(--motion-ease-out, ease-out);
/* standalone-plugins/canvas/app.css:1093: wrong, the token is 150ms */
transition: opacity var(--motion-duration-fast, 120ms);
/* standalone-plugins/sentry/src/ui/style.css:12 */
font-size: var(--text-sm, 0.8125rem);
/* standalone-plugins/canvas/editor.css:25: wrong, text-sm is 13px */
font-size: var(--text-sm, 14px);
/* standalone-plugins/state-machines/src/styles/graph.css:389 */
font-family: var(--font-mono, ui-monospace, monospace);
/* standalone-plugins/workdesk/app.css:286 */
border-radius: var(--radius, 8px);
```

```tsx
// plugins/docs/app.tsx:505 (a <style> string in the host page)
font:11px var(--font-mono,monospace);
// standalone-plugins/canvas/components/sources.tsx:455
"rounded-[calc(var(--radius,8px)-2px)]"
```

### Where this family stops

This family owns everything inside `var(--host-token, …)`. A site with the same
value written without a token belongs to the value's own family:
`font-size: 12px` to [text-sizes](text-sizes.md), `150ms` and `cubic-bezier(…)`
to [motion-values](motion-values.md), `border-radius: 6px` to
[radii](radii.md), a literal font stack to [font-families](font-families.md), a
literal `box-shadow` to [shadows](shadows.md), a hex colour to
[raw-colors](raw-colors.md). Those pages leave `var()` fallbacks to this one.
A plugin token defined with a fallback (`--stats-signal: var(--timeline-accent,
var(--primary))`, `stats/app.css:3`) is counted here; a plugin token defined
with a new colour is [plugin-css-tokens](plugin-css-tokens.md).
A focus outline with a fallback (`outline: 2px solid var(--ring,
var(--foreground))`, `chat-topics/task-manager.css:33`) belongs to
[focus-rings](focus-rings.md), which replaces the whole declaration; the colour
rule skips `outline` lines. A fallback inside a hand-mixed fill class
(`bg-[color-mix(…var(--surface-raised-solid,var(--card)))]`,
`ThreadInboxReason.tsx:530`) goes with the fill to
[status-fills](status-fills.md); the colour rule skips `-[color-mix(` lines.
A line with a fallback and a literal motion value outside it (`canvas/app.css:355`) is counted here and in
[motion-values](motion-values.md); each fixes its own part. The same goes for
one-line rules that hold several declarations (`chime/app.css` 17, 21, 29 with
[text-sizes](text-sizes.md) and [radii](radii.md)) and for
`canvas/components/sources.tsx:455` (`text-[11px]` for text-sizes, the radius
fallback here).

## Recipe

These are plain CSS edits. No import changes, in the app, a bundled plugin or
a standalone plugin. Do one plugin per pull request.

### 1. Names the host does not declare

Write what renders today, with a name the host declares. Two radius sites
change what renders today; they are marked.

| Before | Renders today | After |
| --- | --- | --- |
| `var(--radius-md)` (`storage-retention/src/worktrees/style.css` 7 lines, `chat-topics/task-manager.css:86`, `:140`) | A square corner: the property is invalid at computed time | `calc(var(--radius) - 2px)` (6 px, what `rounded-md` draws). This **changes** the look from square to 6 px, which is what the author asked for: nothing in these files asks for a square corner. |
| `var(--radius-md, 6px)` (`workdesk/app.css:103`, `:145`, `:673`, `:873`) | 6 px | `calc(var(--radius) - 2px)` |
| `var(--radius-md, 8px)` (`canvas/app.css:96`, `canvas/project.css:178`), `calc(var(--radius-md, 8px) + 3px)` (`canvas/app.css:73`) | 8 px, 11 px | `var(--radius)` (8 px, what `rounded-lg` draws), `calc(var(--radius) + 3px)` |
| `var(--radius-md, 10px)` (`canvas/app.css:586`, `:622`) | 10 px | `calc(var(--radius) + 2px)` (the `rounded-row` value) |
| `var(--color-border, var(--border))` | `--border` | `var(--border)` |
| `var(--color-muted-foreground, var(--muted-foreground))` | `--muted-foreground` | `var(--muted-foreground)` |
| `var(--color-background, var(--background))` | `--background` | `var(--background)` |
| `var(--default-mono-font-family, ui-monospace, monospace)` | `--font-mono` (Tailwind's alias for it) | `var(--font-mono)` |
| `var(--brand, var(--muted-foreground))`, `var(--brand, var(--foreground))` (`chat-topics/app.css:1949`, `:2068`) | The fallback | `var(--muted-foreground)`, `var(--foreground)`. If a brand colour was meant, ask; the host has none. |
| `var(--surface-success, var(--surface-raised-solid))` (`workdesk/app.css:888`) | `--surface-raised-solid` | `var(--surface-raised-solid)`. A success tint has no token yet; see [Status tones](../foundations/status-tones.md#open-questions). |
| `var(--cnv-accent, var(--chart-1, var(--primary)))` (`canvas/editor.css:482`–`505`) | `--cnv-accent`, else `--primary` | `var(--cnv-accent, var(--primary))`. `--cnv-accent` is the plugin's own and may be unset, so its fallback stays. |

The `--radius` forms work today. Once [Build first](#build-first) lands,
`var(--radius-md)`, `var(--radius-lg)` and `var(--radius-row)` are safe and
the `calc()` forms can go back to them.

### 2. Colour, surface, material and shadow tokens

Delete everything from the first comma to the matching parenthesis.

```css
/* before: standalone-plugins/chat-topics/app.css:2336 */
background: var(--warning-text, var(--attention, #f59e0b));
/* after */
background: var(--warning-text);

/* before: standalone-plugins/canvas/project.css:448 */
background: var(--surface-destructive, var(--material-raised, var(--popover, var(--card))));
/* after */
background: var(--surface-destructive);

/* before: standalone-plugins/skill-discovery/app.css:1518 */
box-shadow: var(--material-shadow-float, 0 24px 64px -16px rgb(0 0 0 / 0.45));
/* after */
box-shadow: var(--material-shadow-float);
```

A fallback inside a mix (`color-mix(in oklab, var(--warning, #f59e0b) 16%,
transparent)`) goes the same way; keep the outer mix. Whether the mix itself
should become a token is a question for [status-fills](status-fills.md) or
[surface-fills](surface-fills.md), not for this family.

### 3. Motion tokens

Delete the fallback. Today the host declares every `--motion-*` token, so a
wrong fallback changes nothing on screen; it only misleads the next reader.

| Wrong fallback | Lines | The token is |
| --- | --- | --- |
| `var(--motion-duration-fast, 120ms)` | `canvas/app.css:453`, `:1093`, `:1206`; `project-actions/app.css:29`, `:30`, `:82` | 150 ms |
| `var(--motion-duration-base, 200ms)` | `canvas/project.css:438`, `:925`, `:1100`, `:1150` | 250 ms |
| `var(--motion-ease-smooth, cubic-bezier(0.32, 0.72, 0, 1))`, `…, ease)`, `…, cubic-bezier(0.42, 0, 0.58, 1))` | `chat-topics/app.css:1417`, `:1791`; `sentry/src/ui/style.css:395` | a `linear()` spring |
| `var(--motion-ease-standard, cubic-bezier(0.2, 0, 0, 1))` | `skill-discovery/app.css:1520` | `cubic-bezier(0.25, 0.1, 0.25, 1)` |

`ease`, `ease-out` and `ease-in-out` as fallbacks equal `--motion-ease-standard`,
`--motion-ease-out` and `--motion-ease-in-out`; they are correct but go too.
A literal duration next to the token on the same line (`sd-modal-in 140ms`,
`skill-discovery/app.css:1520`) is [motion-values](motion-values.md).

### 4. Type and font tokens

Delete the fallback.

| Wrong fallback | Lines | The token is |
| --- | --- | --- |
| `var(--text-sm, 14px)` | `canvas/editor.css:25` | 13 px (`0.8125rem`) |
| `var(--text-lead, 1.125rem)` | `canvas/project.css:837`, `:1315` | `1.0625rem` (17 px) |
| `var(--text-lg, 1.125rem)`, `var(--text-xl, 1.25rem)`, `var(--text-2xl, 1.5rem)` | `sentry/src/ui/style.css:36`, `:44`, `:453`, `:654` | Tailwind's stock 18, 20 and 24 px. Not Omnyo sizes; [Type](../foundations/type.md) says "No Omnyo token: ask". **Keep these fallbacks** until Type answers: the names exist only while some app class uses `text-lg`, `text-xl` or `text-2xl`, and [text-sizes](text-sizes.md) variant C removes those classes. Then write the size Type picks, with no fallback. |

`var(--font-mono, ui-monospace, monospace)` and `var(--font-mono,monospace)`
become `var(--font-mono)`: `theme.css` declares the full stack on `:root`.

### 5. Radius tokens that the host declares

`var(--radius, 8px)`, `var(--radius, 10px)` and `calc(var(--radius, 8px) - 2px)`
lose the fallback. `--radius-lg` and `--radius-xl` are declared today only
because app CSS reads them (`app.css` 956, 1068, 1855); until
[Build first](#build-first) lands, write their values from `--radius`:
`var(--radius-lg, 0.5rem)` (`app.css:1068`) and `var(--radius-lg, 10px)`
(`workdesk/app.css:830`) become `var(--radius)` (8 px; the workdesk line draws
8 px today too), and `var(--radius-xl, 14px)` (`chat-topics/task-manager.css:48`)
becomes `calc(var(--radius) + 4px)` (12 px, what renders today). In a class
string, `rounded-[calc(var(--radius,8px)-2px)]`
(`canvas/components/sources.tsx:455`) is `rounded-md`.

`var(--omnyo-sidebar-row-height, 28px)` (`chat-topics/app.css:645`) becomes
`var(--omnyo-sidebar-row-height)`: `theme.css` declares it on `:root` (line
1099, 1.75rem, the same 28 px). It is a fixed token, not one of the runtime
`--omnyo-*` values in [Leave alone](#leave-alone). Listed by hand.

### When the host lacks a name you need

Do not keep a fallback to cover it. Add the token to `theme.css` (its
foundation page says where), or, for a Tailwind theme name, declare it on
`:root` as [Build first](#build-first) does for the radius steps.

## Leave alone

| Sites | Why |
| --- | --- |
| `standalone-plugins/canvas/lib/frame-styles.ts`, `frame-document.ts`; `plugins/inline-vis/frame*.ts` | They style sandboxed frames that hold only the tokens the frame copies in; `--chart-*`, `--brand` and `--canvas-accent` are declared there. Excluded from the rules. |
| `plugins/agent-annotations/page-script.ts` | Injected into third-party pages that have no Omnyo tokens. Excluded. |
| `plugins/theme-preview/**` | Previews themes that may lack a token; its `v()` helper writes fallbacks on purpose (`tokens.ts:16`, `:18`). Excluded. |
| Fallbacks after a plugin's own token: `var(--cnv-accent, …)`, `var(--ct-toolbar-height, 0px)`, `var(--stm-occlude-right, …)`, `var(--canvas-accent, …)` | The plugin sets them on some elements only; the fallback is the unset case. |
| Runtime values: `--omnyo-*` (safe areas, shell and banner heights, keyboard inset, font scale, chat width, stagger index and count, hero timing), but not the fixed `--omnyo-sidebar-row-height`; `--secondary-swipe-width`, Sonner's `--width`, `--radix-*`, `--tw-*` | Set by script, by a library or by an attribute; the fallback is the value before that happens. |
| `var(--icon-stroke-width, 1.3)` (`chat-topics/app.css:741`, `:815`, `:1370`) | [Size and shape](../foundations/size-and-shape.md) keeps it. Not matched by the rules. |
| `apps/app/src/components/ui/theme.css` | The token source; its `--tw-*` chains are Tailwind's. Excluded. |

## Check your work

- Build the plugin and look at its output:
  `node scripts/build-queue.mjs --label token-fallbacks -- pnpm --filter omnyo-plugin-canvas build`,
  then `grep -c 'var(--[a-z-]*,' standalone-plugins/canvas/dist/app.css`
  should drop by the number of lines you changed. Package names:
  `omnyo-plugin-chat-topics`, `omnyo-plugin-canvas`, `omnyo-plugin-workdesk`,
  `omnyo-plugin-sentry`, `omnyo-plugin-project-actions`, `omnyo-plugin-stats`,
  `omnyo-plugin-chime-local`, `omnyo-plugin-skill-discovery`,
  `omnyo-plugin-omnyo--report-bug`, `omnyo-plugin-state-machines`,
  `omnyo-plugin-omnyo--storage-retention`. `project-actions` and
  `storage-retention` have no `build` script; for them, and for the app's own
  `app.css:1068`, grep the source file instead. Skill Discovery has no `test`
  script; run its `typecheck` instead.
- Run the plugin's tests the same way (`… -- pnpm --filter <name> test`), and
  [`text-tier-guard.test.ts`](../../../apps/app/src/components/ui/text-tier-guard.test.ts)
  if you touched one of its seven plugin stylesheets:
  `node scripts/build-queue.mjs --label token-fallbacks -- pnpm --filter @omnyo/app exec vitest run src/components/ui/text-tier-guard.test.ts`.
- In the running app, open the plugin in light and dark, then switch to a
  built-in palette such as Nord: nothing should move, except the radius sites
  in step 1, which now follow `--radius`. The storage-retention worktree cards
  and the chat-topics task manager should gain 6 px corners.
- In devtools, `getComputedStyle(document.documentElement).getPropertyValue("--radius-md")`
  is empty until Build first lands; after it, `calc(0.5rem - 2px)`.
- Forced colours and a coarse pointer: no change expected.
- Regenerate the inventory: `node scripts/design-system-inventory.mjs`.

## Build first

Each token added here follows [Adding or removing a token](README.md#adding-or-removing-a-token).

Only the radius sites wait for this; every other recipe works today.

**Declare the radius steps on `:root`.** `theme.css` declares `--radius-md`
and `--radius-row` only in `@theme inline` (lines 121 and 125), so Tailwind
inlines them into `rounded-md` and `rounded-row` and never writes the custom
property. Plain CSS cannot read them.

- In `apps/app/src/components/ui/theme.css`, in the `:root, .light` block next
  to `--radius: 0.5rem` (line 1098), declare
  `--radius-md: calc(var(--radius) - 2px);` and
  `--radius-row: calc(var(--radius) + 2px);`, the same values as the
  `@theme inline` entries. The `.dark` block (line 1413) sets the same
  `--radius`, so it needs nothing.
- Also declare `--radius-sm: calc(var(--radius) - 4px);`,
  `--radius-lg: var(--radius);` and `--radius-xl: calc(var(--radius) + 4px);`
  there. They are declared today only because some app CSS reads them, and
  would vanish if that CSS changed.
- Add a case to [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts)
  that the light block declares the five steps with the `@theme inline`
  values.
- Regenerate the plugin theme and check nothing else moved:
  `node packages/plugin-build/scripts/generate-plugin-theme.mjs`.
- Update the radius table on [Size and shape](../foundations/size-and-shape.md)
  (its open question about `--radius-md` closes).
- No catalog page: Foundations → Size and shape already shows the steps.

When the family is done, turn the rules into a guard: a test beside
`text-tier-guard.test.ts` that reads every tracked `.css` file under
`plugins/` and `standalone-plugins/` (outside the frame files above) and fails
on `var(--` followed by a host token name and a comma, or by one of the names
in step 1.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "not-a-host-token",
      "pattern": "var\\(--(?:brand|surface-success|default-mono-font-family|color-[a-z][\\w-]*|chart-\\d|radius-(?:md|row))(?![\\w-])",
      "exclude": ["standalone-plugins/canvas/lib/frame-", "plugins/inline-vis/frame", "plugins/agent-annotations/page-script.ts", "plugins/theme-preview/", "apps/app/src/components/ui/theme.css", "packages/shared-ui/src/components/ui/", "packages/plugin-registry/", "packages/plugin-build/src/generated/"],
      "note": "Names the host page never declares (`--brand`, `--surface-success`, `--chart-*`, `--radius-md`, `--radius-row`) or declares only as Tailwind aliases (`--color-*`, `--default-mono-font-family`). The fallback, or nothing, renders. Step 1 of the recipe."
    },
    {
      "id": "colour-fallback",
      "pattern": "var\\(--(?:background|foreground|card(?:-foreground)?|popover(?:-foreground)?|primary(?:-foreground)?|secondary(?:-foreground)?|muted(?:-foreground)?|subtle-foreground|readback-foreground|accent(?:-foreground)?|canvas|ink|border(?:-hairline|-seam)?|input|ring|sidebar(?:-accent|-ring|-border|-foreground)?|state-(?:hover|active)|surface-(?:raised|recessed|elevated|selected|destructive|attention|scrim|thumb)(?:-[\\w-]+)?|material-[\\w-]+|shadow-[\\w-]+|success(?:-foreground)?|warning(?:-text)?|attention(?:-text)?|destructive(?:-text|-foreground)?|timeline-accent|file-accent|pr-merged|diff-(?:added|removed)|rail-thumb(?:-shadow)?|pill-[\\w-]+)\\s*,",
      "unless": "var\\(--(?:brand|surface-success|default-mono-font-family|color-[a-z][\\w-]*|chart-\\d|radius-(?:md|row))(?![\\w-])|^\\s*outline(?:-color)?\\s*:|-\\[color-mix\\(",
      "exclude": ["standalone-plugins/canvas/lib/frame-", "plugins/inline-vis/frame", "plugins/agent-annotations/page-script.ts", "plugins/theme-preview/", "apps/app/src/components/ui/theme.css", "packages/shared-ui/src/components/ui/", "packages/plugin-registry/", "packages/plugin-build/src/generated/"],
      "note": "A fallback after a colour, surface, material or shadow token, literal or chained. Step 2."
    },
    {
      "id": "motion-fallback",
      "pattern": "var\\(--motion-[\\w-]+\\s*,",
      "unless": "var\\(--(?:brand|surface-success|default-mono-font-family|color-[a-z][\\w-]*|chart-\\d|radius-(?:md|row))(?![\\w-])",
      "exclude": ["standalone-plugins/canvas/lib/frame-", "plugins/inline-vis/frame", "plugins/agent-annotations/page-script.ts", "plugins/theme-preview/", "apps/app/src/components/ui/theme.css", "packages/shared-ui/src/components/ui/", "packages/plugin-registry/", "packages/plugin-build/src/generated/"],
      "note": "A fallback after a `--motion-*` token. Step 3."
    },
    {
      "id": "type-fallback",
      "pattern": "var\\(--(?:text-(?:xs|sm|base|2xs|caption|lead|prose|display|lg|xl|2xl)(?:--line-height)?|font-(?:mono|sans|serif))\\s*,",
      "unless": "var\\(--(?:brand|surface-success|default-mono-font-family|color-[a-z][\\w-]*|chart-\\d|radius-(?:md|row))(?![\\w-])",
      "exclude": ["standalone-plugins/canvas/lib/frame-", "plugins/inline-vis/frame", "plugins/agent-annotations/page-script.ts", "plugins/theme-preview/", "apps/app/src/components/ui/theme.css", "packages/shared-ui/src/components/ui/", "packages/plugin-registry/", "packages/plugin-build/src/generated/"],
      "note": "A fallback after a `--text-*` or `--font-*` token. Step 4."
    },
    {
      "id": "radius-fallback",
      "pattern": "var\\(--radius(?:-(?:xs|sm|lg|xl|2xl))?\\s*,",
      "unless": "var\\(--(?:brand|surface-success|default-mono-font-family|color-[a-z][\\w-]*|chart-\\d|radius-(?:md|row))(?![\\w-])",
      "exclude": ["standalone-plugins/canvas/lib/frame-", "plugins/inline-vis/frame", "plugins/agent-annotations/page-script.ts", "plugins/theme-preview/", "apps/app/src/components/ui/theme.css", "packages/shared-ui/src/components/ui/", "packages/plugin-registry/", "packages/plugin-build/src/generated/"],
      "note": "A fallback after `--radius` or a radius step the host declares. Step 5."
    }
  ],
  "sites": [
    {
      "file": "standalone-plugins/chat-topics/app.css",
      "symbol": ".ct-project-items[data-pinned] .ct-row",
      "note": "Line 645: var(--omnyo-sidebar-row-height, 28px). The host declares the token on :root (theme.css:1099); drop the fallback. Step 5."
    }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**477 matching lines in 20 files** (plugins 12 · standalone plugins 464 · app 1), plus 1 listed by hand.

### `not-a-host-token` — 43 lines in 9 files

Names the host page never declares (`--brand`, `--surface-success`, `--chart-*`, `--radius-md`, `--radius-row`) or declares only as Tailwind aliases (`--color-*`, `--default-mono-font-family`). The fallback, or nothing, renders. Step 1 of the recipe.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 89, 127, 217, 436, 475, 539, 621 |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 73, 96, 586, 622 |
| [standalone-plugins/canvas/editor.css](../../../standalone-plugins/canvas/editor.css) | 482, 487, 494, 500, 505 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 178 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 1949, 2068 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 1949, 2068 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 1949, 2068 |
| [standalone-plugins/chat-topics/task-manager.css](../../../standalone-plugins/chat-topics/task-manager.css) | 86, 140 |
| [standalone-plugins/chime/app.css](../../../standalone-plugins/chime/app.css) | 10, 17, 21, 22, 28, 29 |
| [standalone-plugins/stats/app.css](../../../standalone-plugins/stats/app.css) | 72, 519, 656 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 103, 145, 376, 420, 441, 568, 673, 873, 888 |

### `colour-fallback` — 227 lines in 10 files

A fallback after a colour, surface, material or shadow token, literal or chained. Step 2.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 773 |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 116, 587, 591, 623, 627, 721, 722, 735, 785, 998, 1016, 1117, 1193, 1229, 1300 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 259, 434, 447, 448, 503, 505, 539, 592, 826, 856, 883, 942, 943, 1029, 1030, 1074, 1110, 1112, 1129, 1149, 1225, 1267, 1275, 1293, 1294, 1355 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 77, 84, 518, 552, 574, 575, 583, 900, 942, 948, 1115, 1118, 1127, 1130, 1133, 1159, 1162, 1279, 1312, 1313, 1402, 1664, 1950, 2077, 2250, 2251, 2326, 2330, 2333, 2336, 2340, 2372, 2373, 2376, 2377, 2380, 2381, 2384, 2385, 2407, 2411, 2415, 2427, 2430, 2452, 2605, 2611, 2676, 2720, 2800, 2845 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 77, 84, 518, 552, 574, 575, 583, 900, 942, 948, 1115, 1118, 1127, 1130, 1133, 1159, 1162, 1279, 1312, 1313, 1402, 1664, 1950, 2077, 2250, 2251, 2326, 2330, 2333, 2336, 2340, 2372, 2373, 2376, 2377, 2380, 2381, 2384, 2385, 2407, 2411, 2415, 2427, 2430, 2452, 2605, 2611, 2676, 2720, 2800, 2845 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 77, 84, 518, 552, 574, 575, 583, 900, 942, 948, 1115, 1118, 1127, 1130, 1133, 1159, 1162, 1279, 1312, 1313, 1402, 1664, 1950, 2077, 2250, 2251, 2326, 2330, 2333, 2336, 2340, 2372, 2373, 2376, 2377, 2380, 2381, 2384, 2385, 2407, 2411, 2415, 2427, 2430, 2452, 2605, 2611, 2676, 2720, 2800, 2845 |
| [standalone-plugins/chat-topics/task-manager.css](../../../standalone-plugins/chat-topics/task-manager.css) | 10, 17, 21, 27, 49, 75, 119, 262 |
| [standalone-plugins/project-actions/app.css](../../../standalone-plugins/project-actions/app.css) | 81, 111, 133, 150, 159, 186, 312, 315, 379 |
| [standalone-plugins/report-bug/app.css](../../../standalone-plugins/report-bug/app.css) | 122, 133, 134, 135, 154, 177 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 1518 |
| [standalone-plugins/stats/app.css](../../../standalone-plugins/stats/app.css) | 3, 4, 302 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 104, 146, 244, 246, 287 |

### `motion-fallback` — 120 lines in 8 files

A fallback after a `--motion-*` token. Step 3.

| File | Lines |
| --- | --- |
| [plugins/ask-user-question/src/sidebar/callback-links-dom.ts](../../../plugins/ask-user-question/src/sidebar/callback-links-dom.ts) | 106 |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 168, 169, 355, 392, 423, 433, 453, 788, 1046, 1093, 1205, 1206, 1221, 1222 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 309, 310, 438, 439, 506, 507, 622, 925, 926, 1032, 1078, 1079, 1100, 1101, 1150, 1151 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 103, 952, 953, 1416, 1417, 1443, 1444, 1445, 1791, 1954 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 103, 952, 953, 1416, 1417, 1443, 1444, 1445, 1791, 1954 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 103, 952, 953, 1416, 1417, 1443, 1444, 1445, 1791, 1954 |
| [standalone-plugins/project-actions/app.css](../../../standalone-plugins/project-actions/app.css) | 29, 30, 82, 86 |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 98, 99, 394, 395, 519, 520, 529, 530, 531, 532 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 1520 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 66, 67, 68, 69, 110, 111, 112, 113, 234, 235, 236, 237, 289, 290, 291, 292, 307, 308, 309, 310, 311, 312, 512, 513, 520, 521, 539, 540, 541, 542, 543, 544, 597, 598, 599, 600, 651, 652, 653, 654, 655, 656, 751, 752 |

### `type-fallback` — 76 lines in 10 files

A fallback after a `--text-*` or `--font-*` token. Step 4.

| File | Lines |
| --- | --- |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 476, 506 |
| [plugins/tasks/editor/tasks-editor.tsx](../../../plugins/tasks/editor/tasks-editor.tsx) | 71 |
| [standalone-plugins/canvas/editor.css](../../../standalone-plugins/canvas/editor.css) | 25, 53, 72, 95, 115, 143, 424, 454 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 837, 1058, 1315 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 101, 102, 660, 732, 2287 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 101, 102, 660, 732, 2287 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 101, 102, 660, 732, 2287 |
| [standalone-plugins/chat-topics/task-manager.css](../../../standalone-plugins/chat-topics/task-manager.css) | 54, 68, 109 |
| [standalone-plugins/project-actions/app.css](../../../standalone-plugins/project-actions/app.css) | 18, 112, 153, 206, 233, 256, 279, 297, 426 |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 12, 36, 44, 50, 70, 141, 148, 185, 211, 255, 274, 287, 291, 374, 386, 404, 429, 453, 499, 504, 585, 654, 701, 816, 836, 869, 900 |
| [standalone-plugins/state-machines/src/styles/graph.css](../../../standalone-plugins/state-machines/src/styles/graph.css) | 389, 775 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 209, 376, 422, 484, 793, 1253 |

### `radius-fallback` — 11 lines in 6 files

A fallback after `--radius` or a radius step the host declares. Step 5.

| File | Lines |
| --- | --- |
| [apps/app/src/app.css](../../../apps/app/src/app.css) | 1068 |
| [standalone-plugins/canvas/components/sources.tsx](../../../standalone-plugins/canvas/components/sources.tsx) | 455 |
| [standalone-plugins/canvas/editor.css](../../../standalone-plugins/canvas/editor.css) | 420, 666, 673 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 1486 |
| [standalone-plugins/chat-topics/task-manager.css](../../../standalone-plugins/chat-topics/task-manager.css) | 48 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 286, 718, 830, 882 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | `.ct-project-items[data-pinned] .ct-row` | Line 645: var(--omnyo-sidebar-row-height, 28px). The host declares the token on :root (theme.css:1099); drop the fallback. Step 5. |

<!-- inventory:end -->
