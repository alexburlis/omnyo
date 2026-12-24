# Radii

Corner radii written as numbers (`rounded-[8px]`, bare `rounded`, `border-radius: 6px`, `borderRadius: "10px"`) move onto the radius steps. Target: [Size and shape → Radius](../foundations/size-and-shape.md#radius) (`rounded-sm`, `rounded-md`, `rounded-lg`, `rounded-row`, `rounded-xl`, `rounded-2xl`, or `var(--radius-*)` in CSS).

Why it matters: every step but `2xl` and `xs` is a `calc()` on `--radius`
(`0.5rem` by default), so a theme that changes `--radius` reshapes the whole
app. A pixel value, and bare `rounded` (Tailwind's fixed `0.25rem`), does not
follow.

| Step | Class | CSS | Default value | Use for |
| --- | --- | --- | --- | --- |
| `--radius-xs` | `rounded-xs` | `var(--radius-xs)` | `0.125rem`, 2 px (fixed) | Tiny marks. Tailwind's own step, not declared in `theme.css`, so it does not follow `--radius`; keep it for 2 px rather than rounding up to `rounded-sm` |
| `--radius-sm` | `rounded-sm` | `var(--radius-sm)` | `calc(var(--radius) - 4px)`, 4 px | Checkboxes, keycaps, inline badges, code spans |
| `--radius-md` | `rounded-md` | `calc(var(--radius) - 2px)` until token-fallbacks' Build first lands, then `var(--radius-md)` | 6 px | Buttons, fields, tooltips, inline controls |
| `--radius-lg` | `rounded-lg` | `var(--radius-lg)` | `var(--radius)`, 8 px | Menu items, segmented tracks, title-bar buttons |
| `--radius-row` | `rounded-row` | `calc(var(--radius) + 2px)` until that lands, then `var(--radius-row)` | 10 px | Sidebar rows, rail tiles, `ListRow` |
| `--radius-xl` | `rounded-xl` | `var(--radius-xl)` | `calc(var(--radius) + 4px)`, 12 px | Menus, popovers, notices, toasts |
| `--radius-2xl` | `rounded-2xl` | `var(--radius-2xl)` | `1rem`, 16 px (fixed) | Cards, dialogs, sheets, the composer |
| none | `rounded-full` | `999px` | round | Pills, badges, switches, avatars, dots |

`--radius-md` and `--radius-row` are declared only in `@theme inline`
([`theme.css:121`](../../../apps/app/src/components/ui/theme.css), `:125`),
so Tailwind does not write them to the page: the built host CSS
(`apps/app/dist/assets/app-*.css`, 17 Dec 2026) declares `--radius-xs`,
`-sm`, `-lg`, `-xl` and `-2xl` only. A plugin stylesheet that reads
`var(--radius-md)` today gets square corners.
[token-fallbacks → Build first](token-fallbacks.md#build-first) declares them
on `:root`; until then use the `calc()` forms above.

## Spot it

The rules in [Inventory](#inventory) match 381 lines on 17 Dec 2026 (tests and
stories left out).

| Variant | What it looks like | Lines | Example |
| --- | --- | --- | --- |
| A. Arbitrary radius class | `rounded-[8px]`, `rounded-[10px]`, `rounded-[4px]`, `rounded-[2px]`, `rounded-[14px]`, `rounded-[5px]`, `rounded-[3px]` | 26 | [`SidebarListHeader.tsx:63`](../../../apps/app/src/components/sidebar/SidebarListHeader.tsx), [`sidebar.tsx:2968`](../../../apps/app/src/components/ui/sidebar.tsx), [`plugins/tasks/views/work/slip.tsx:469`](../../../plugins/tasks/views/work/slip.tsx) |
| B. Bare `rounded` | `rounded px-1.5 py-0.5`, `rounded border border-border` | 87 | [`KeyboardSettingsSection.tsx:394`](../../../apps/app/src/components/settings/KeyboardSettingsSection.tsx), [`markdown-thread-mentions.tsx:495`](../../../apps/app/src/components/ui/markdown-thread-mentions.tsx), [`plugins/prompt-library/app.tsx:783`](../../../plugins/prompt-library/app.tsx) |
| C. Plain CSS radius | `border-radius: 8px` (50), `6px` (48), `10px` (32), `12px` (27), `4px` (26), `7px` (23), … | 265 | [`chat-topics/app.css`](../../../standalone-plugins/chat-topics/app.css) (43), [`canvas/project.css`](../../../standalone-plugins/canvas/project.css) (32), [`skill-discovery/app.css`](../../../standalone-plugins/skill-discovery/app.css) (31), [`state-machines/src/styles/inspector.css`](../../../standalone-plugins/state-machines/src/styles/inspector.css) (20) |
| D. Inline style radius | `borderRadius: "10px"` | 3 | [`splitDragSession.ts:327`](../../../apps/app/src/lib/split-drag/splitDragSession.ts), `:373`, [`inline-ui/chart.tsx:494`](../../../standalone-plugins/inline-ui/chart.tsx) |

As they are in the code:

```tsx
// A: apps/app/src/components/sidebar/SidebarListHeader.tsx:63
"size-[30px] pointer-coarse:size-9 shrink-0 rounded-[8px] hover:bg-state-hover",

// B: apps/app/src/components/settings/KeyboardSettingsSection.tsx:394
className="inline-flex items-stretch overflow-hidden rounded border border-border text-foreground"
```

```css
/* C: standalone-plugins/chat-topics/app.css:402 */
.ct-section-action {
  display: inline-flex;
  height: 20px;
  padding: 0 7px;
  border-radius: 6px;
  ...
}
```

```ts
// D: apps/app/src/lib/split-drag/splitDragSession.ts:327 (the drag ghost)
borderRadius: "10px",
```

Who owns a line that two families match:

- `rounded-[10px] px-2` and `px-2.5` rows belong to
  [list-rows](list-rows.md): `ListRow` brings `rounded-row`. The rules here
  skip them, except `ChatSidebar.tsx:1052`, which list-rows leaves out.
- `var(--radius-md)`, `var(--radius-row)` and every radius with a fallback
  (`var(--radius-md, 8px)`, `rounded-[calc(var(--radius,8px)-2px)]`) belong to
  [token-fallbacks](token-fallbacks.md). The rules here skip `var(--radius`.
- A radius on a hand-made element that another family replaces goes with the
  element: cards ([cards](cards.md), for example `AccountCard.tsx:377`),
  skeleton bars ([empty-loading-states](empty-loading-states.md),
  `stats-fabric.tsx:76`, `stats-skeleton.tsx:11`), the context-window meter
  ([progress-bars](progress-bars.md), `ThreadContextWindowDetails.tsx:65`).
  Those families do not count these lines,
  so they are listed here until that family moves them; if the element
  becomes the shared component, drop the radius with it.
- Lines those families do count are skipped here: `<kbd` lines
  ([keycaps](keycaps.md)) and the class line of Workspace GitHub's local
  `Kbd` (`glyphs.tsx:205`, whose `<kbd` on line 203 keycaps counts), hand-made icon buttons that
  [icon-buttons](icon-buttons.md) matches (`size-5 … justify-center rounded …
  hover:bg-*`, `rounded p-0.5 … hover:*`), word and status pills that
  [label-chips](label-chips.md) matches and count pills that
  [count-badges](count-badges.md) matches. The shared component brings its
  own radius. Icon-buttons leaves `AttachmentPreview.tsx` and
  `plugins/tasks/views/detail/attachments.tsx` to attachments, which does not
  count their bare `rounded`, so a second rule counts those three lines here.
- One line can need two unrelated changes, such as a radius and a text size
  (`DecisionContextPane.tsx:315`, `rounded … text-[11px]`) or a radius and a
  focus ring. Each family counts its own change.

## Recipe

There is nothing to import.

### A. Arbitrary radius classes

| Raw | Replace with | Sites |
| --- | --- | --- |
| `rounded-[8px]` | `rounded-lg` | `AccountCard.tsx:49`, `:377`, `SidebarListHeader.tsx:63`, `:180`, `:378`, `SidebarHistoryNavigationControls.tsx:53` |
| `rounded-[10px]` (not a list row) | `rounded-row` | `composer-terminal.tsx:414`, `sidebar.tsx:2968`, `plugins/tasks/views/work/slip.tsx:425`, `:469`, `plugins/team-chat/app/ChatSidebar.tsx:1052` (the "Other channels" disclosure, which [list-rows](list-rows.md) hands to [section-headers](section-headers.md)) |
| `rounded-[4px]` | `rounded-sm` | `SidebarListHeader.tsx:309`, `plugins/provider-codex/app.tsx:122` |
| `rounded-[2px]` | `rounded-xs` | `PaneMaximizeButton.tsx:83`, `ThreadContextWindowDetails.tsx:65`, `plugins/tasks/views/work/header.tsx:594` |
| `rounded-[14px]`, `rounded-[5px]`, `rounded-[3px]` | No token: leave as is (see [Open questions](#open-questions)) | `SidebarBottomBar.tsx:50`, `:51`, `:62`; `SidebarListHeader.tsx:191`, `PaneMaximizeButton.tsx:79`, `canvas/components/node.tsx:709`; `ThreadContextWindowDetails.tsx:175`, `canvas/components/world.tsx:1853`, `stats-fabric.tsx:76`, `stats-skeleton.tsx:11` |

```tsx
// Before (SidebarListHeader.tsx:63)
"size-[30px] pointer-coarse:size-9 shrink-0 rounded-[8px] hover:bg-state-hover",

// After
"size-[30px] pointer-coarse:size-9 shrink-0 rounded-lg hover:bg-state-hover",
```

`cn()` knows `rounded-row` (`radius: ["row"]` in its `tailwind-merge`
config), so `cn("rounded-md", "rounded-row")` keeps only `rounded-row`.

`PaneMaximizeButton.tsx:79` and `:83` draw an icon from boxes; they may move
to an icon instead ([icons](icons.md)).

### B. Bare `rounded`

`rounded` → `rounded-sm`. Both are 4 px at the default `--radius`; only
`rounded-sm` follows a theme.

```tsx
// Before (KeyboardSettingsSection.tsx:394)
className="inline-flex items-stretch overflow-hidden rounded border border-border text-foreground"

// After
className="inline-flex items-stretch overflow-hidden rounded-sm border border-border text-foreground"
```

Many of these lines are small hand-made parts (code spans, tags, keycaps,
count pills, rows). When the element moves to a shared component
([keycaps](keycaps.md), [label-chips](label-chips.md),
[count-badges](count-badges.md), [list-rows](list-rows.md)), the radius goes
with it and there is nothing to change here.

### C. Plain CSS

```css
/* Before: chat-topics/app.css:408 */
border-radius: 6px;

/* After, today */
border-radius: calc(var(--radius) - 2px);
/* After token-fallbacks' Build first lands */
border-radius: var(--radius-md);
```

| Raw | Replace with |
| --- | --- |
| `2px` | `var(--radius-xs)` |
| `4px` | `var(--radius-sm)` |
| `6px`, `0.375rem` | `calc(var(--radius) - 2px)`, later `var(--radius-md)` |
| `8px`, `0.5rem` | `var(--radius-lg)` |
| `10px` | `calc(var(--radius) + 2px)`, later `var(--radius-row)` |
| `12px` | `var(--radius-xl)` |
| `16px` | `var(--radius-2xl)` |
| `7px` (23), `5px` (11), `9px` (9), `3px` (9), `14px` (7), `13px`, `18px`, `20px` (2), `24px` (2) | No token: leave as is (see [Open questions](#open-questions)) |
| `999px`, `9999px`, `99px`, `50%`, `100%`, `1px`, `0` | Keep; the rule skips them |

No fallback after the variable: the host declares `--radius`, `-xs`, `-sm`,
`-lg`, `-xl` and `-2xl`. When the plugin renders the element in its own TSX,
the class (`rounded-md`) can replace the declaration.

### D. Inline styles

```ts
// Before: apps/app/src/lib/split-drag/splitDragSession.ts:327 (drag ghost) and :373 (drop overlay)
borderRadius: "10px",
borderRadius: "12px",

// After
borderRadius: "calc(var(--radius) + 2px)", // var(--radius-row) once declared
borderRadius: "var(--radius-xl)",
```

`standalone-plugins/inline-ui/chart.tsx:494` `"0.3rem"` (4.8 px) has no step:
leave it with the other off-step values.

## Leave alone

| Site | Why |
| --- | --- |
| `rounded-[1px]` (`diff-stats-tally.tsx:73`, `plugins/tasks/views/work/slip.tsx:117`) | Tally ticks; no token. The rule skips 1 px. |
| `rounded-[26px]` (`NativeShellPage.tsx:20`) | The iOS shell's grouped card. The rule skips it. |
| `rounded-[inherit]`, `rounded-t-[inherit]`, `rounded-b-[inherit]` | Follow the parent. |
| `rounded-full`, `999px`, `50%` | Round on purpose. |
| `borderRadius: 0` (`canvas/components/project-chat.tsx:613`, `project-drawer.tsx:38`) | Removes a radius. |
| `plugins/theme-preview`, `plugins/plugin-api-docs/src/wireframes.tsx`, iframe CSS (`inline-vis/frame.ts`, `canvas/lib/frame-styles.ts`), `agent-annotations/page-script.ts` | Mock-ups, sandboxed frames and third-party pages. |
| `standalone-plugins/report-bug/src/redacted-screenshot.ts`, `standalone-plugins/self-improvement/screenshot.ts` | Draw into exported images. |
| `packages/shared-ui/src/components/ui/*` | The owners. |

## Check your work

- **Tests.** `node scripts/build-queue.mjs --label radii -- pnpm --filter @omnyo/app test src/components/layout/WindowTopRowControls.test.tsx`
  (no `--` before the file, or Vitest ignores it and runs every test):
  it asserts `rounded-[8px]` on the window buttons (line 104), so update it
  with `SidebarHistoryNavigationControls.tsx:53`. Run
  `design-tokens.test.ts` too.
- **Catalog.** `pnpm --filter @omnyo/app storybook`, Foundations → Size and
  shape (`foundations--size-and-shape`), Radius.
- **Theme.** In devtools, set `--radius: 0.75rem` on `html`: migrated corners
  grow with the rest of the app. `getComputedStyle(document.documentElement).getPropertyValue("--radius-md")`
  is empty until token-fallbacks' Build first lands, which is why the
  `calc()` forms are used meanwhile.
- **Light and dark, coarse pointer, forced colours.** Radii do not change with
  any of them.

When no `rounded-[4|6|8|10|12|16px]` is left in the app and plugins, widen
the `rounded(?:-[a-z]{1,2})?-\[(?:4|6|8|10|12|16)px\]` check in
[`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts)
(today `packages/shared-ui/src` and the catalog examples only).

## Inventory

```inventory
{
  "rules": [
    {
      "id": "tw-arbitrary-radius",
      "pattern": "(?<![\\w-])(?:[\\w\\[\\]&>=/()-]+:)*rounded(?:-[a-z]{1,2})?-\\[(?!inherit\\])[^\\]]+\\]",
      "unless": "rounded(?:-[a-z]{1,2})?-\\[(?:1px|26px)\\]|^(?!.*items-center gap-1\\.5 rounded-\\[10px\\] px-2 py-1 text-left text-xs text-muted-foreground).*rounded-\\[10px\\] px-2(?:\\.5)?\\b|var\\(--radius",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/theme-preview",
        "plugins/plugin-api-docs/src/wireframes.tsx"
      ],
      "note": "Variant A: `rounded-[Npx]`. 2/4/8/10 px have a step; 3, 5 and 14 px wait for the owner. List rows (`rounded-[10px] px-2`) are counted by list-rows, except the Team Chat \"Other channels\" header (`ChatSidebar.tsx:1052`), which list-rows hands to section-headers and is counted here."
    },
    {
      "id": "tw-bare-rounded",
      "pattern": "(?<=[\"'`\\s])(?:[\\w\\[\\]&>=/()*-]+:)*rounded(?=\\s+(?:[\\w\\[\\]&>=/()*-]+:)*!?-?(?:[a-z]+-[\\w\\[\\]./%()-]+|border|shadow|ring|outline|flex|grid|block|truncate|relative|absolute|underline|uppercase)(?![\\w-]*\\s*=)|\\s*[\"'`])",
      "unless": "^\\s*(?://|\\*|/\\*)|<kbd\\b|\"inline-grid h-4 min-w-4 place-items-center rounded border border-border bg-surface-raised px-1 font-mono|^(?!.*\\btouch-none\\b).*?[\"'`](?=[^\"'`]*\\b(?:size-(?:3\\.5|4|5|6|6\\.5|7|8|9|10|11)|h-[4-9] w-[4-9]|size-\\[\\d+px\\])(?![\\w-]))(?=[^\"'`]*\\b(?:items-center justify-center|justify-center items-center|place-items-center|place-content-center)\\b)(?=[^\"'`]*\\bhover:(?:bg|text)-)|^(?!.*(?:rounded-\\[8px\\]|\\btext-sm\\b|justify-center rounded-md p-1 hover:bg-state-hover\"))(?!\\s*className=\"(?:shrink-0 )?rounded-md p-0\\.5 hover:bg-state-hover\"\\s*$).*?[\"'`](?=[^\"'`]*\\brounded(?:-md|-sm|-full)?\\b)(?=[^\"'`]*(?<![\\w-])p-(?:0|0\\.5|1|1\\.5)(?![\\w.-]))(?=[^\"'`]*\\bhover:(?:bg|text)-)(?![^\"'`]*\\b(?:px-|py-|gap-|w-full|flex-1|truncate)\\S*)|^(?!.*(?:<code|<pre|rounded-sm border border-border bg-muted/40 px-1\\.5 py-0\\.5 text-2xs)).*?[\"'`](?=[^\"'`]*(?<![\\w:-])rounded(?:-full|-sm|-md)?(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])bg-(?:state-hover|muted|secondary|surface-recessed|state-active|muted/\\d+)(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])px-(?:1|1\\.5|2)(?![\\w.-]))(?=[^\"'`]*(?<![\\w:-])text-(?:2xs|xs|caption|\\[1[01]px\\])(?![\\w-]))(?![^\"'`]*(?:tabular-nums|font-mono|animate-in|hover:|cursor-pointer|focus-visible|(?<![\\w-])h-(?:6|7|8|9|10)(?![\\w.-])|(?<![\\w-])w-full(?![\\w-])|(?<![\\w-])p-\\d|(?<![\\w-])min-h-(?:8|9|10)(?![\\w-])))|[\"'`](?=[^\"'`]*(?<![\\w:-])rounded(?:-full|-sm|-md)?(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])bg-(?:success|warning|destructive|attention|timeline-accent|status-needs-you|primary)/\\d+(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])text-(?:success-foreground|warning-text|destructive-text|attention-text|status-[a-z-]+|timeline-accent|primary)(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])(?:px-(?:1|1\\.5|2|2\\.5)|text-(?:2xs|xs|caption|\\[1[01]px\\]))(?![\\w.-]))|^(?!.*(?:<kbd|cursor-pointer|(?<![\\w:-])gap-(?:0\\.5|1)(?![\\w.-]))).*?[\"'`](?=[^\"'`]*(?<![\\w:-])rounded(?:-full|-sm|-md)?(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])tabular-nums(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])(?:text-2xs|text-caption|text-\\[(?:9|10|11)px\\])(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])(?:bg-[\\w/()-]+|ring-1|border)(?![\\w-]))",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/theme-preview",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "apps/app/src/components/promptbox/AttachmentPreview.tsx",
        "plugins/tasks/views/detail/attachments.tsx"
      ],
      "note": "Variant B: bare `rounded` (fixed 0.25rem). → `rounded-sm`. Skips keycaps and the lines icon-buttons (hand-made icon buttons), label-chips (word and status pills) and count-badges (count pills) count: the shared component brings its own radius."
    },
    {
      "id": "tw-bare-rounded-attachments",
      "pattern": "(?<=[\"'`\\s])(?:[\\w\\[\\]&>=/()*-]+:)*rounded(?=\\s+(?:[\\w\\[\\]&>=/()*-]+:)*!?-?(?:[a-z]+-[\\w\\[\\]./%()-]+|border|shadow|ring|outline|flex|grid|block|truncate|relative|absolute|underline|uppercase)(?![\\w-]*\\s*=)|\\s*[\"'`])",
      "unless": "^\\s*(?://|\\*|/\\*)|<kbd\\b",
      "paths": ["apps/app/src/components/promptbox/AttachmentPreview.tsx", "plugins/tasks/views/detail/attachments.tsx"],
      "fileTypes": ["ts", "tsx"],
      "note": "Variant B in the two attachment files that icon-buttons leaves out (no other family counts their bare `rounded`). → `rounded-sm`."
    },
    {
      "id": "css-radius",
      "pattern": "border(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius:\\s*(?!0(?:px)?\\s*[;}\"'`!]|(?:1|99|999|9999|100)px|50%|100%)(?:\\d*\\.)?\\d+(?:px|rem)\\b",
      "fileTypes": ["css", "ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/ui/theme.css",
        "standalone-plugins/canvas/lib/frame-styles.ts",
        "plugins/inline-vis/frame.ts",
        "plugins/agent-annotations/page-script.ts",
        "plugins/theme-preview",
        "standalone-plugins/report-bug/src/redacted-screenshot.ts",
        "standalone-plugins/self-improvement/screenshot.ts"
      ],
      "note": "Variant C: px and rem radii in plugin CSS. Use `var(--radius-*)`; 6 and 10 px use the `calc()` form until `--radius-md` and `--radius-row` are declared on `:root`."
    },
    {
      "id": "inline-radius",
      "pattern": "\\bborderRadius\\s*[:=]\\s*(?:\\{\\s*)?[\"'`][\\d.]",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/theme-preview"
      ],
      "note": "Variant D: a radius string in a style object. Use `var(--radius-*)`."
    }
  ],
  "sites": []
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**414 matching lines in 98 files** (app 75 · plugins 44 · standalone plugins 295).

### `tw-arbitrary-radius` — 31 lines in 18 files

Variant A: `rounded-[Npx]`. 2/4/8/10 px have a step; 3, 5 and 14 px wait for the owner. List rows (`rounded-[10px] px-2`) are counted by list-rows, except the Team Chat "Other channels" header (`ChatSidebar.tsx:1052`), which list-rows hands to section-headers and is counted here.

| File | Lines |
| --- | --- |
| [apps/app/src/components/new-chat-launcher/new-chat-launcher.ts](../../../apps/app/src/components/new-chat-launcher/new-chat-launcher.ts) | 9 |
| [apps/app/src/components/pickers/ProjectSelector.tsx](../../../apps/app/src/components/pickers/ProjectSelector.tsx) | 56, 59, 62, 401 |
| [apps/app/src/components/promptbox/composer-terminal.tsx](../../../apps/app/src/components/promptbox/composer-terminal.tsx) | 414 |
| [apps/app/src/components/sidebar/AccountCard.tsx](../../../apps/app/src/components/sidebar/AccountCard.tsx) | 54, 394 |
| [apps/app/src/components/sidebar/SidebarBottomBar.tsx](../../../apps/app/src/components/sidebar/SidebarBottomBar.tsx) | 50, 51, 62 |
| [apps/app/src/components/sidebar/SidebarHistoryNavigationControls.tsx](../../../apps/app/src/components/sidebar/SidebarHistoryNavigationControls.tsx) | 53 |
| [apps/app/src/components/sidebar/SidebarListHeader.tsx](../../../apps/app/src/components/sidebar/SidebarListHeader.tsx) | 63, 180, 191, 309, 378 |
| [apps/app/src/components/thread/timeline/ThreadContextWindowDetails.tsx](../../../apps/app/src/components/thread/timeline/ThreadContextWindowDetails.tsx) | 65, 175 |
| [apps/app/src/components/ui/sidebar.tsx](../../../apps/app/src/components/ui/sidebar.tsx) | 3091 |
| [apps/app/src/views/thread-detail/PaneMaximizeButton.tsx](../../../apps/app/src/views/thread-detail/PaneMaximizeButton.tsx) | 78, 82 |
| [plugins/provider-codex/app.tsx](../../../plugins/provider-codex/app.tsx) | 122 |
| [plugins/tasks/views/work/header.tsx](../../../plugins/tasks/views/work/header.tsx) | 594 |
| [plugins/tasks/views/work/slip.tsx](../../../plugins/tasks/views/work/slip.tsx) | 425, 469 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 1052 |
| [standalone-plugins/canvas/components/node.tsx](../../../standalone-plugins/canvas/components/node.tsx) | 746 |
| [standalone-plugins/canvas/components/world.tsx](../../../standalone-plugins/canvas/components/world.tsx) | 1866 |
| [standalone-plugins/stats/components/stats-fabric.tsx](../../../standalone-plugins/stats/components/stats-fabric.tsx) | 76 |
| [standalone-plugins/stats/components/stats-skeleton.tsx](../../../standalone-plugins/stats/components/stats-skeleton.tsx) | 11 |

### `tw-bare-rounded` — 89 lines in 49 files

Variant B: bare `rounded` (fixed 0.25rem). → `rounded-sm`. Skips keycaps and the lines icon-buttons (hand-made icon buttons), label-chips (word and status pills) and count-badges (count pills) count: the shared component brings its own radius.

| File | Lines |
| --- | --- |
| [apps/app/src/components/dialogs/RemotePathBrowser.tsx](../../../apps/app/src/components/dialogs/RemotePathBrowser.tsx) | 578 |
| [apps/app/src/components/LocalAuthUnlockOverlay.tsx](../../../apps/app/src/components/LocalAuthUnlockOverlay.tsx) | 91 |
| [apps/app/src/components/onboarding/InterfaceStep.tsx](../../../apps/app/src/components/onboarding/InterfaceStep.tsx) | 45 |
| [apps/app/src/components/onboarding/OnboardingStage.tsx](../../../apps/app/src/components/onboarding/OnboardingStage.tsx) | 360, 367 |
| [apps/app/src/components/plugin/management/InstalledPluginsTab.tsx](../../../apps/app/src/components/plugin/management/InstalledPluginsTab.tsx) | 62, 189 |
| [apps/app/src/components/plugin/management/plugin-ui.tsx](../../../apps/app/src/components/plugin/management/plugin-ui.tsx) | 237 |
| [apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx](../../../apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx) | 286 |
| [apps/app/src/components/promptbox/mentions/MentionMenu.tsx](../../../apps/app/src/components/promptbox/mentions/MentionMenu.tsx) | 367 |
| [apps/app/src/components/secondary-panel/info/info-list.tsx](../../../apps/app/src/components/secondary-panel/info/info-list.tsx) | 53, 58, 61 |
| [apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx](../../../apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx) | 269 |
| [apps/app/src/components/secondary-panel/launcherRow.tsx](../../../apps/app/src/components/secondary-panel/launcherRow.tsx) | 11 |
| [apps/app/src/components/secondary-panel/NewTabFileSearch.tsx](../../../apps/app/src/components/secondary-panel/NewTabFileSearch.tsx) | 364 |
| [apps/app/src/components/settings/KeyboardSettingsSection.tsx](../../../apps/app/src/components/settings/KeyboardSettingsSection.tsx) | 394, 649 |
| [apps/app/src/components/settings/MobileUpdateLogin.tsx](../../../apps/app/src/components/settings/MobileUpdateLogin.tsx) | 115 |
| [apps/app/src/components/thread/decision-view/DecisionContextPane.tsx](../../../apps/app/src/components/thread/decision-view/DecisionContextPane.tsx) | 307, 384, 422 |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | 672 |
| [apps/app/src/components/thread/terminal/TerminalFrame.tsx](../../../apps/app/src/components/thread/terminal/TerminalFrame.tsx) | 233 |
| [apps/app/src/components/thread/ThreadContinueControl.tsx](../../../apps/app/src/components/thread/ThreadContinueControl.tsx) | 633 |
| [apps/app/src/components/thread/timeline/message-actions.tsx](../../../apps/app/src/components/thread/timeline/message-actions.tsx) | 406 |
| [apps/app/src/components/thread/timeline/ThreadTimelineLoadingSkeleton.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineLoadingSkeleton.tsx) | 16, 20, 24 |
| [apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx) | 989, 1017, 1585, 2563 |
| [apps/app/src/components/thread/WorkspaceChangesList.tsx](../../../apps/app/src/components/thread/WorkspaceChangesList.tsx) | 76 |
| [apps/app/src/components/ui/error-detail.tsx](../../../apps/app/src/components/ui/error-detail.tsx) | 33 |
| [apps/app/src/components/ui/markdown-preview.tsx](../../../apps/app/src/components/ui/markdown-preview.tsx) | 1146 |
| [apps/app/src/components/ui/markdown-thread-mentions.tsx](../../../apps/app/src/components/ui/markdown-thread-mentions.tsx) | 495 |
| [apps/app/src/views/MachineSettingsView.tsx](../../../apps/app/src/views/MachineSettingsView.tsx) | 759 |
| [apps/app/src/views/NeedsYouPage.tsx](../../../apps/app/src/views/NeedsYouPage.tsx) | 128 |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | 1330 |
| [plugins/account-usage/components/speed-allowance.tsx](../../../plugins/account-usage/components/speed-allowance.tsx) | 26, 206, 350 |
| [plugins/agent-annotations/app.tsx](../../../plugins/agent-annotations/app.tsx) | 779 |
| [plugins/automations/workflow-draft-text.tsx](../../../plugins/automations/workflow-draft-text.tsx) | 89 |
| [plugins/connect/app.tsx](../../../plugins/connect/app.tsx) | 1344 |
| [plugins/git/FileRow.tsx](../../../plugins/git/FileRow.tsx) | 34 |
| [plugins/inline-vis/app.tsx](../../../plugins/inline-vis/app.tsx) | 715 |
| [plugins/plugin-api-docs/src/annotation.tsx](../../../plugins/plugin-api-docs/src/annotation.tsx) | 75 |
| [plugins/plugin-api-docs/src/surface-card.tsx](../../../plugins/plugin-api-docs/src/surface-card.tsx) | 221 |
| [plugins/prompt-library/app.tsx](../../../plugins/prompt-library/app.tsx) | 783, 789, 963 |
| [plugins/secrets/app.tsx](../../../plugins/secrets/app.tsx) | 115 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 1417 |
| [plugins/team-chat/app/LightboxImage.tsx](../../../plugins/team-chat/app/LightboxImage.tsx) | 39, 49 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 948, 959, 1373, 1378, 1383, 1388, 1393, 1398, 1403, 1486, 1516, 1734, 1738 |
| [plugins/voice-mode/app.tsx](../../../plugins/voice-mode/app.tsx) | 321 |
| [standalone-plugins/branch-tree/app.tsx](../../../standalone-plugins/branch-tree/app.tsx) | 317 |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 974, 983, 1073 |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | 1237, 1263, 1285 |
| [standalone-plugins/workspace-github/components/glyphs.tsx](../../../standalone-plugins/workspace-github/components/glyphs.tsx) | 150, 216, 224 |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | 487, 1069, 1478, 1513 |
| [standalone-plugins/workspace-github/components/review-browser.tsx](../../../standalone-plugins/workspace-github/components/review-browser.tsx) | 403 |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | 869, 1344, 1385 |

### `tw-bare-rounded-attachments` — 3 lines in 2 files

Variant B in the two attachment files that icon-buttons leaves out (no other family counts their bare `rounded`). → `rounded-sm`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/AttachmentPreview.tsx](../../../apps/app/src/components/promptbox/AttachmentPreview.tsx) | 185, 541 |
| [plugins/tasks/views/detail/attachments.tsx](../../../plugins/tasks/views/detail/attachments.tsx) | 196 |

### `css-radius` — 288 lines in 28 files

Variant C: px and rem radii in plugin CSS. Use `var(--radius-*)`; 6 and 10 px use the `calc()` form until `--radius-md` and `--radius-row` are declared on `:root`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/sidebar/glassy/app-picker.css](../../../apps/app/src/components/sidebar/glassy/app-picker.css) | 25, 97, 118, 169, 200, 276, 293, 313 |
| [apps/app/src/components/ui/glass-toast.css](../../../apps/app/src/components/ui/glass-toast.css) | 29, 100 |
| [plugins/ask-user-question/src/sidebar/callback-links-dom.ts](../../../plugins/ask-user-question/src/sidebar/callback-links-dom.ts) | 162 |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 711, 771, 838, 857, 923 |
| [standalone-plugins/branch-tree/app.css](../../../standalone-plugins/branch-tree/app.css) | 14, 81, 94, 118, 129, 142, 161 |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 424, 528, 539, 642, 740, 754, 929, 964, 985, 1205, 1219 |
| [standalone-plugins/canvas/editor.css](../../../standalone-plugins/canvas/editor.css) | 617, 645, 702 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 38, 84, 105, 209, 235, 258, 292, 324, 487, 522, 560, 623, 661, 683, 740, 772, 810, 840, 1014, 1042, 1085, 1097, 1134, 1260, 1270, 1315, 1340, 1382, 1385, 1481, 1561, 1571 |
| [standalone-plugins/chat-groups/app.css](../../../standalone-plugins/chat-groups/app.css) | 9, 79, 80, 88, 89, 125, 215, 239, 248, 302, 323 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 42, 420, 428, 468, 493, 542, 565, 590, 630, 647, 700, 753, 771, 794, 1053, 1066, 1104, 1119, 1130, 1192, 1319, 1369, 1375, 1409, 1470, 1493, 1563, 1617, 1627, 1699, 1783, 1812, 1831, 1852, 1942, 1995, 2076, 2077, 2105, 2123, 2156, 2312, 2438, 2454, 2607, 2632, 2706 |
| [standalone-plugins/chat-topics/decision-inbox.css](../../../standalone-plugins/chat-topics/decision-inbox.css) | 54, 150, 340, 387, 400, 491, 545, 598, 626 |
| [standalone-plugins/chat-topics/task-manager.css](../../../standalone-plugins/chat-topics/task-manager.css) | 9 |
| [standalone-plugins/chime/app.css](../../../standalone-plugins/chime/app.css) | 21 |
| [standalone-plugins/inline-ui/app.css](../../../standalone-plugins/inline-ui/app.css) | 98, 106, 147 |
| [standalone-plugins/inline-ui/comparison.css](../../../standalone-plugins/inline-ui/comparison.css) | 44, 125, 143 |
| [standalone-plugins/project-actions/app.css](../../../standalone-plugins/project-actions/app.css) | 23, 60, 106, 171, 209, 240, 281, 345 |
| [standalone-plugins/self-improvement/app.css](../../../standalone-plugins/self-improvement/app.css) | 43, 74, 94, 110 |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 94, 135, 209, 258, 319, 348, 427, 445, 459, 479, 533, 557, 563, 595, 649, 848 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 100, 123, 138, 206, 263, 294, 329, 377, 449, 552, 634, 644, 680, 717, 739, 819, 843, 855, 916, 958, 971, 1090, 1114, 1233, 1255, 1357, 1374, 1399, 1410, 1514, 1593 |
| [standalone-plugins/state-machines/src/styles/attention.css](../../../standalone-plugins/state-machines/src/styles/attention.css) | 6, 26, 35, 61, 76, 217, 240, 276 |
| [standalone-plugins/state-machines/src/styles/base.css](../../../standalone-plugins/state-machines/src/styles/base.css) | 79, 92, 103, 170, 276, 342 |
| [standalone-plugins/state-machines/src/styles/chrome.css](../../../standalone-plugins/state-machines/src/styles/chrome.css) | 187, 237, 269, 317, 402, 457, 470, 497, 616, 685, 758, 766, 1087 |
| [standalone-plugins/state-machines/src/styles/forms.css](../../../standalone-plugins/state-machines/src/styles/forms.css) | 64, 150, 190, 262, 313, 382, 461 |
| [standalone-plugins/state-machines/src/styles/graph.css](../../../standalone-plugins/state-machines/src/styles/graph.css) | 30, 244, 697, 772, 790 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 48, 169, 193, 282, 374, 405, 418, 441, 474, 510, 547, 591, 744, 790, 836, 915, 1006, 1177, 1266, 1310 |
| [standalone-plugins/state-machines/src/styles/overview.css](../../../standalone-plugins/state-machines/src/styles/overview.css) | 42, 193, 241, 339, 407, 428, 512, 575, 622, 678 |
| [standalone-plugins/stats/app.css](../../../standalone-plugins/stats/app.css) | 59, 123, 262, 278, 299, 329, 365, 495, 531, 560, 669, 805, 829, 910, 1018 |
| [standalone-plugins/workspace-github/workbench.css](../../../standalone-plugins/workspace-github/workbench.css) | 111 |

### `inline-radius` — 3 lines in 2 files

Variant D: a radius string in a style object. Use `var(--radius-*)`.

| File | Lines |
| --- | --- |
| [apps/app/src/lib/split-drag/splitDragSession.ts](../../../apps/app/src/lib/split-drag/splitDragSession.ts) | 327, 373 |
| [standalone-plugins/inline-ui/chart.tsx](../../../standalone-plugins/inline-ui/chart.tsx) | 493 |

<!-- inventory:end -->

## Open questions

- `--radius-md` and `--radius-row` are declared only in `@theme inline`
  (`theme.css:121`, `:125`), so the built host CSS does not carry them and
  plain CSS that reads them gets square corners.
  [token-fallbacks → Build first](token-fallbacks.md#build-first) declares
  them on `:root`. **Until decided:** write `calc(var(--radius) - 2px)` and
  `calc(var(--radius) + 2px)` in CSS and inline styles, as the recipe says.
- Off-step radii have no token: 14 px (sidebar bottom bar), 7 px (23 CSS
  lines), 5 px, 9 px (the app-tile radius `DESIGN.md` names under Window
  chrome), 3 px. Add steps, or move each to the nearest one? **Until
  decided:** leave these values as they are; the rules keep counting them.
