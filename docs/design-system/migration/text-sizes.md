# Text sizes

Hand-set type sizes (`text-[11px]`, `font-size: 12px`, `fontSize: "12.5px"`) and the weights, line heights and letter spacing written next to them move onto the type tokens. Target: [Type → Sizes](../foundations/type.md#sizes) (`text-2xs`, `text-caption`, `text-xs`, `text-sm`, `text-base`, `text-lead`, `text-display` and their `--text-*` variables).

Why it matters: the tokens grow on touch screens, on phones and with iOS
Dynamic Type ([Type → Touch, phones and iOS](../foundations/type.md#touch-phones-and-ios));
a pixel value stays put. A theme can also change them in one place. Font
stacks are a separate family, [font-families](font-families.md).

| Token | Class | `var()` | Size / line height (fine pointer) | Phone (web) |
| --- | --- | --- | --- | --- |
| `--text-2xs` | `text-2xs` | `var(--text-2xs)` | 10 / 14 px | 11 / 15 |
| `--text-caption` | `text-caption` | `var(--text-caption)` | 11 / 14 px | 11 / 14 (does not grow) |
| `--text-xs` | `text-xs` | `var(--text-xs)` | 12 / 16 px | 14 / 20 |
| `--text-sm` | `text-sm` | `var(--text-sm)` | 13 / 18.6 px | 15 / 22 |
| `--text-base` | `text-base` | `var(--text-base)` | 15 / 22 px (16 / 24 on any touch screen) | 16 / 24 |
| `--text-prose` | `text-prose` | `var(--text-prose)` | 15 / 24 px | 15 / 24 (Markdown in the message column only) |
| `--text-lead` | `text-lead` | `var(--text-lead)` | 17 / 24 px | 17 / 24 |
| `--text-display` | `text-display` | `var(--text-display)` | 34 / 40 px | 34 / 40 |

Weights: `font-normal` (400), `font-medium` (500), `font-semibold` (600)
([Type → Weights](../foundations/type.md#weights)). The `--text-*` variables
and their `--text-*--line-height` pairs are in the built host CSS, so plugin
stylesheets can read them with no fallback.

## Spot it

The rules in [Inventory](#inventory) match 467 lines on 17 Dec 2026 (tests and
stories left out), plus 6 listed by hand.

| Variant | What it looks like | Lines | Example |
| --- | --- | --- | --- |
| A. Arbitrary size that has a token | `text-[11px]`, `text-[10px]`, `text-[12px]`, `text-[13px]`, `text-[15px]`, `text-[17px]`, `text-[34px]` | 61 | [`ThreadMetadataContent.tsx:1017`](../../../apps/app/src/components/secondary-panel/ThreadMetadataContent.tsx), [`dev-servers.tsx:151`](../../../standalone-plugins/glance/components/dev-servers.tsx), [`NeedsYouPage.tsx:128`](../../../apps/app/src/views/NeedsYouPage.tsx) |
| B. Arbitrary size with no token | `text-[13.5px]`, `text-[21px]`, `text-[15.5px]`, `text-[10.5px]`, `text-[11.5px]`, `text-[12.5px]`, `text-[9px]`, a `calc()` | 15 | [`PluginPanelHeader.tsx:79`](../../../apps/app/src/components/plugin/PluginPanelHeader.tsx), [`SectionSidebar.tsx:229`](../../../apps/app/src/components/sidebar/SectionSidebar.tsx), [`workdesk/views.tsx:709`](../../../standalone-plugins/workdesk/views.tsx), [`SettingsRootList.tsx:29`](../../../apps/app/src/components/settings/SettingsRootList.tsx) |
| C. Tailwind's stock large sizes | `text-lg` (18 px), `text-xl` (20 px), `text-2xl` (24 px) | 25 | [`PluginSettings.tsx:906`](../../../apps/app/src/components/plugin/PluginSettings.tsx), [`HomeOrientation.tsx:110`](../../../apps/app/src/views/home-orientation/HomeOrientation.tsx), [`storage-retention/app.tsx:872`](../../../plugins/storage-retention/app.tsx) |
| D. Arbitrary weight, line height or tracking | `font-[650]`, `font-bold`, `font-light`, `leading-[17px]`, `leading-[1.7]`, `tracking-[0.04em]` | 13 | [`SidebarListHeader.tsx:180`](../../../apps/app/src/components/sidebar/SidebarListHeader.tsx), [`MessageComposer.tsx:986`](../../../plugins/team-chat/app/MessageComposer.tsx), [`DecisionView.tsx:886`](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx), [`canvas/components/node.tsx:785`](../../../standalone-plugins/canvas/components/node.tsx) |
| E. Plain CSS size | `font-size: 11px`, `10px`, `12px`, `13px`, `11.5px`, `0.875rem` in plugin stylesheets and CSS strings | 273 | [`stats/app.css:67`](../../../standalone-plugins/stats/app.css) (68 lines in the file), [`chat-topics/app.css`](../../../standalone-plugins/chat-topics/app.css) (63), [`workdesk/app.css`](../../../standalone-plugins/workdesk/app.css) (32) |
| F. Plain CSS weight off the three steps | `font-weight: 650` (33), `550` (17), `630`, `620`, `700`, `560`, `690`, `670`, `640`, `450` | 68 | [`skill-discovery/app.css`](../../../standalone-plugins/skill-discovery/app.css) (15), [`chat-topics/app.css:439`](../../../standalone-plugins/chat-topics/app.css) |
| G. Inline style size | `fontSize: "12.5px"` in a style object, `fontSize="10"` on SVG text | 12 | [`splitDragSession.ts:328`](../../../apps/app/src/lib/split-drag/splitDragSession.ts), [`inline-ui/chart.tsx:177`](../../../standalone-plugins/inline-ui/chart.tsx) |

As they are in the code:

```tsx
// A: apps/app/src/components/secondary-panel/ThreadMetadataContent.tsx:1017
<h3 className="m-0 text-[12px] font-medium leading-5 text-subtle-foreground">

// A: apps/app/src/views/NeedsYouPage.tsx:128
<code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] leading-tight text-subtle-foreground">

// B and D: apps/app/src/components/sidebar/SectionSidebar.tsx:229
<h2 className="mr-auto min-w-0 truncate text-[21px] font-[650] tracking-[-0.015em]">

// D: apps/app/src/components/thread/decision-view/DecisionView.tsx:829
<div className="text-[17px] font-semibold leading-[23px] tracking-[-0.012em] text-foreground text-pretty">
```

```css
/* E and F: standalone-plugins/stats/app.css:65 */
.stats-eyebrow {
  color: var(--muted-foreground);
  font-size: 10px;
  line-height: 1.4;
  font-weight: 600;
  ...
}
.stats-masthead h1 {
  font-size: 26px;
  font-weight: 650;
  ...
}
```

```ts
// G: apps/app/src/lib/split-drag/splitDragSession.ts:328 (the drag ghost)
fontSize: "12.5px",
```

Who owns a line that two families match. A size inside another family's
element goes with that element: `<kbd>` lines to [keycaps](keycaps.md),
`AvatarFallback` initials to [avatars](avatars.md), and `rounded-full` pills
to [count-badges](count-badges.md), [label-chips](label-chips.md) or
[status-marks](status-marks.md); the rules here skip lines with `<kbd`,
`AvatarFallback` or `rounded-full`, and the small grey word pills that
[label-chips](label-chips.md) counts (`PaneScopeChip.tsx:28`). Report Bug's
`h-[74px]` screenshot, add and retry tiles go to
[attachments](attachments.md), and a one-line empty message
(`<p …>No saved changes yet.</p>`) to
[empty-loading-states](empty-loading-states.md); the rule skips both. Uppercase `<h2>`–`<h6>` group titles go to
[section-headers](section-headers.md), which drops their size and tracking. A size inside `var(--text-*, …)` belongs
to [token-fallbacks](token-fallbacks.md), and `text-[0.8rem]` in the unused
shadcn `calendar` and `form` to [superseded-modules](superseded-modules.md).
Four `rounded-full` lines that no chip family counts are listed here by
hand: the floating "Updating" pill in
[`page-updating-indicator.tsx:57`](../../../apps/app/src/components/ui/page-updating-indicator.tsx),
the triage nav in `DecisionView.tsx:368` (count-badges hands it to
label-chips, whose rules do not match it), the Chat Groups project header
chip (`chat-groups/app.tsx:249`) and the notes count on the
self-improvement button (`self-improvement/app.tsx:110`). Two `clamp()`
figure sizes in plugin CSS are listed by hand too. One line can
also need an unrelated change on another page (a bare `rounded` for
[radii](radii.md), a faded border for [borders](borders.md)); each page counts
its own change.

## Recipe

There is nothing to import: sizes are Tailwind classes and CSS variables.

### A. Arbitrary size that has a token

| Raw | Class | CSS | What changes |
| --- | --- | --- | --- |
| `text-[10px]` | `text-2xs` | `var(--text-2xs)` | 11 px on a phone |
| `text-[11px]` | `text-caption` | `var(--text-caption)` | Nothing; line height becomes 14 px |
| `text-[12px]` | `text-xs` | `var(--text-xs)` | 14 px on a phone |
| `text-[13px]` | `text-sm` | `var(--text-sm)` | 15 px on a phone |
| `text-[15px]` | `text-base` | `var(--text-base)` | 16 px on any touch screen |
| `text-[17px]` | `text-lead` | `var(--text-lead)` | Scales with Dynamic Type in the iOS app |
| `text-[34px]` | `text-display` | `var(--text-display)` | Line height 40 px |

```tsx
// Before (ThreadMetadataContent.tsx:1017)
<h3 className="m-0 text-[12px] font-medium leading-5 text-subtle-foreground">

// After
<h3 className="m-0 text-xs font-medium leading-5 text-subtle-foreground">
```

- Keep a `leading-*` class that was there on purpose (here `leading-5`, 20 px,
  not the token's 16 px). Drop it when it equals the token's own pair
  (`text-base leading-[22px]`).
- `text-caption` is for chrome (tooltips, menu labels, rail captions), in
  `text-subtle-foreground` or darker. An 11 px description in page content
  (`plugins/team-chat/app/SlackImportView.tsx:1302`) is a second line; Type
  gives `text-xs` for those. Pick by role and say in the pull request which
  one you chose.
- `text-caption` does not grow on a web phone (`theme.css:166–167` has no
  phone value), so `text-[11px]` stays 11 px there. Move it anyway, as
  [Type](../foundations/type.md#open-questions) says: it is the same size on
  a phone and gains the iOS chrome scale.
- Use `cn()` when the class is merged with another `text-*`: it knows
  `caption`, `2xs`, `prose`, `lead` and `display` are sizes, not colours
  ([Type → Merging with `cn()`](../foundations/type.md#merging-with-cn)).

### B. No token: leave it

| Raw | Where | Proposal in [Type](../foundations/type.md#raw-value--token) |
| --- | --- | --- |
| `text-[13.5px]` | Pane and plugin-panel titles: `PluginPanelHeader.tsx:79`, `SplitThreadArea.tsx:2249`, `ThreadDetailHeader.tsx:288` | A `--text-pane-title` token, if 13.5 px stays |
| `text-[21px]` | Phone drawer title: `SectionSidebar.tsx:229`, `SidebarListHeader.tsx:182` | A `--text-title` token (`DESIGN.md` names "the 21 px title") |
| `text-[15.5px]` | `SidebarBottomBar.tsx:50`, `:62` | None; leave it |
| `text-[10.5px]` | `report-bug/app.tsx:1010`, `:1016`, `workdesk/views.tsx:709`, `:757` | `text-2xs` or `text-caption`, not chosen yet; leave it |
| `text-[11.5px]`, `text-[12.5px]`, `text-[9px]` | `workdesk/views.tsx:1227`, `chat-topics/app.tsx:647`, `branch-tree/app.tsx:365` | None; leave it |
| `text-[length:calc(15px*var(--omnyo-read-scale,1))]` | `SettingsRootList.tsx:29` | `text-base`: it already scales with the read scale in the iOS app (16 px on a phone) |

Do not round these to the nearest token on your own: the owner decides, and
a new token goes in `theme.css`, `cn()`, the iOS block and the catalog
([Type → Rules](../foundations/type.md#rules)). Until then the sites stay.

### C. Tailwind's stock large sizes

`text-lg`, `text-xl` and `text-2xl` compile but have no Omnyo token. Most are
page or dialog headings. The nearest step is `text-lead` (17 px) for
`text-lg`; there is no step between 17 and 34 px. Leave them, as
[Type](../foundations/type.md#open-questions) says; new code uses `text-lead`
or `text-display`.
`DialogTitle` already sets `text-base font-semibold`
([Dialog](../components/dialog.md));
[`LocalAuthUnlockOverlay.tsx:86`](../../../apps/app/src/components/LocalAuthUnlockOverlay.tsx)
raises it to `text-lg`. Dropping the class makes that title 15 px.

### D. Weights, line heights and tracking

| Raw | Replace with |
| --- | --- |
| `font-bold` | `font-semibold` |
| `font-[650]` | No token: leave it (`font-semibold` is 600; [Type](../foundations/type.md#open-questions)) |
| `font-light` | No token: leave it |
| `leading-[N]` that equals the size's pair (`text-xs leading-[16px]`) | Drop it |
| Other `leading-[N]` | Keep, or `leading-(--text-<size>--line-height)` to borrow another size's pair (`NewThreadPromptBox.tsx:85` does) |
| `tracking-[0.05em]` | `tracking-wider` |
| Other `tracking-[…]` | No token: leave it |

```tsx
// Before (plugins/team-chat/app/MessageComposer.tsx:986)
className="inline-flex h-6 min-w-6 items-center justify-center rounded-md px-1.5 text-xs font-bold text-muted-foreground …"

// After
className="inline-flex h-6 min-w-6 items-center justify-center rounded-md px-1.5 text-xs font-semibold text-muted-foreground …"
```

### E. Plain CSS sizes

Plugin stylesheets read the same variables. No fallback: the host always
declares them.

```css
/* Before: standalone-plugins/stats/app.css:65 */
.stats-eyebrow {
  font-size: 10px;
  line-height: 1.4;
}

/* After */
.stats-eyebrow {
  font-size: var(--text-2xs);
  line-height: var(--text-2xs--line-height);
}
```

| Raw | Replace with |
| --- | --- |
| `10px` | `var(--text-2xs)` |
| `11px` | `var(--text-caption)` |
| `12px`, `0.75rem` | `var(--text-xs)` |
| `13px`, `0.8125rem` | `var(--text-sm)` |
| `15px`, `0.9375rem` | `var(--text-base)` |
| `17px` | `var(--text-lead)` |
| `34px` | `var(--text-display)` |
| `14px`, `0.875rem` (Tailwind's old `text-sm`), `10.5px`, `11.5px`, `12.5px`, `13.5px`, `9px`, `8px`, `0.8rem`, `0.82rem`, `0.95rem` | No token: leave it |
| Large figures and titles: `18px` … `37px` (`stats/app.css:75` 26 px, `:965` 37 px; `canvas/app.css:500` 32 px; `workdesk/app.css:21` 25 px) | No token: leave it (see [Open questions](#open-questions)). `--text-display` is 34 px. |

Set `line-height` from the pair (`var(--text-xs--line-height)`) when the rule
had none, had the same value, or had a unitless ratio (`1.4`, as in the example
above). Keep a px line height that differs from the pair
(`plugins/storage-retention/src/worktrees/style.css:702` keeps `12px` beside
`var(--text-2xs)`): treat it as fitted to its row. Say so in the pull request:
the size grows on phones (`--text-2xs` is 11 px there) and the line height
does not.

When the element is rendered by the plugin's own TSX, a class is just as good
(`className="text-xs"`) and the rule can go. Editor document CSS
([`plugins/docs/app.tsx:444`](../../../plugins/docs/app.tsx), `:507`, `:508`,
[`tasks-editor.tsx:35`](../../../plugins/tasks/editor/tasks-editor.tsx),
`:39`) styles ProseMirror output and stays CSS; use the variables there.

### F. CSS weights

`font-weight: 700` and `bold` → `600`. `650`, `630`, `620`, `560`, `550` and
the rest have no step: leave them, as
[Type](../foundations/type.md#open-questions) says for weights off the scale,
and do not pick one per site.

### G. Inline styles

```ts
// Before: apps/app/src/lib/split-drag/splitDragSession.ts:360 (the drop label)
fontSize: "12px",
// After
fontSize: "var(--text-xs)",
```

`fontSize: "12.5px"` on the drag ghost (`:328`) has no token: leave it, or use
`var(--text-xs)` with the ghost's other values on [shadows](shadows.md) and
[radii](radii.md). In `standalone-plugins/inline-ui/chart.tsx`, `"0.75rem"`
→ `"var(--text-xs)"`; leave `"0.875rem"`. The SVG `fontSize="10"`
attributes (`:237`, `:348`, `:359`) become `style={{ fontSize: "var(--text-2xs)" }}`;
a presentation attribute cannot read a variable.

## Leave alone

| Site | Why |
| --- | --- |
| [`NativeShellPage.tsx`](../../../apps/app/src/components/native-shell/NativeShellPage.tsx) (`text-[34px] leading-[41px] font-bold tracking-[0.37px]`, `text-[15px]`, `text-[17px] leading-[22px]`) | Its comment says these pages render only in the iPhone shell and use "the native 34/17/15 ramp rather than the desktop type tokens". `text-base` is 16 px on an iPhone, so the swap would change it. [Type](../foundations/type.md#tailwind-classes) maps them to tokens; see [Open questions](#open-questions). The rules skip the file. |
| `ThreadTerminalView.tsx:1112` `fontSize: 12`, `plugins/monaco-editor/app.tsx:350` `fontSize: 12` | Numeric options for xterm and Monaco, not CSS. |
| [`ProjectFace.tsx`](../../../apps/app/src/components/sidebar/ProjectFace.tsx) `text-[8px]`, `AccountAvatar.tsx:44` and `RailAccountButton.tsx:106` `text-[9.5px]` | Glyphs sized to their box ([avatars](avatars.md) owns the initials). |
| `plugins/plugin-api-docs/src/annotation.tsx:75` `text-[0.85em]` | Relative to its parent. The rules only match px and rem. |
| `info-list.tsx:562` `[--text-xs:0.8125rem]` | Overrides the token on phones for one list; Type lists it as "ask". |
| `font-size: 16px` / `1rem` on fields in a `pointer: coarse` block (`chat-topics/app.css:2600`, `stats/app.css:1062`, `sentry/src/ui/style.css:749`) | Stops iOS zooming on focus, as `theme.css` does for host fields. The rule skips them. |
| `plugins/theme-preview`, `plugins/plugin-api-docs/src/wireframes.tsx`, iframe CSS (`inline-vis/frame.ts`, `canvas/lib/frame-styles.ts`), `agent-annotations/page-script.ts` | Mock-ups, sandboxed frames and third-party pages. |
| `standalone-plugins/report-bug/src/redacted-screenshot.ts:715` `ctx.font` | Draws text into an exported image. |
| Canvas board text sized in world space: `font-size: calc(14px / var(--cnv-zoom))`, `min(calc(13px / var(--cnv-zoom, 1)), 11cqw, 44cqh)`, `clamp(36px, calc(17px / var(--cnv-zoom, 1)), 148px)` (`canvas/app.css:1132`, `:1143`, `canvas/project.css:60`, `:77`, `:99`, `:118`, `:393`) | Scales with the board's zoom on purpose; no token can. The rule only matches a bare px or rem. |
| `font-size` in `em` (`plugins/docs/app.tsx:458`–`:476`, `tasks-editor.tsx:58`–`:72`, `inline-ui/app.css:25`–`:96`) | Relative to the parent; heading and code steps inside prose. |
| `packages/shared-ui/src/components/ui/*` | The owners; `leading-[14px]` and `leading-[13px]` there are open questions on Type. |

"Mock-ups" means whole files that draw the app (`plugins/theme-preview`,
`wireframes.tsx`). A settings preview inside real UI (`ChatWidthMockup`,
`apps/app/src/components/settings/ChatWidthSetting.tsx:66`, `aria-hidden`)
migrates like any other text, and the `tw-text-size` rule counts it.

## Check your work

- **Tests.** `node scripts/build-queue.mjs --label text-sizes -- pnpm --filter @omnyo/app test <file>`
  for each changed app file with a test. Put no `--` before the file, or
  Vitest ignores it and runs every test. Most lines are in plugins: run
  `node scripts/build-queue.mjs --label text-sizes -- pnpm --filter <package name> test`
  for each plugin you touched, for example
  `omnyo-plugin-omnyo--storage-retention`, `omnyo-plugin-inline-ui`,
  `omnyo-plugin-stats`, `omnyo-plugin-chat-topics`, `omnyo-plugin-canvas`,
  `omnyo-plugin-team-chat` (the [package table](README.md#packages) has the
  rest). Inline UI's browser check (`test:e2e` in
  `standalone-plugins/inline-ui`, through the queue) renders
  `tests/demo.tsx`, which loads `tests/fixture.css`. That file declares
  colours but no sizes: add every size you use there (for example
  `--text-2xs: 0.625rem; --text-xs: 0.75rem; --text-sm: 0.8125rem;`), or the
  migrated text falls back to the inherited size. Tests that assert the old
  classes:
  [`ThreadMetadataContent.test.tsx:623`](../../../apps/app/src/components/secondary-panel/ThreadMetadataContent.test.tsx)
  (`text-[12px]`), and, if you change them after the owner decides,
  `PluginPanelHeader.test.tsx:96` and `SplitThreadArea.test.tsx:3608`
  (`text-[13.5px]`), `SidebarListHeader.test.tsx:88` (`font-[650]`).
- **Catalog.** `pnpm --filter @omnyo/app storybook`, Foundations → Type
  (`foundations--type`): compare against the scale.
- **Light and dark.** No change expected; sizes are the same in both.
- **Coarse pointer and phone.** In Chrome DevTools, emulate a phone (touch,
  under 768 px). Sizes moved from `10`, `12`, `13` or `15` px now grow; check
  that rows and chips still fit and nothing truncates early.
- **iOS app.** With a larger system text size, the migrated text grows
  (chrome up to 1.35×, content up to 2×).
- **Forced colours.** No change.

When the app has no `text-[10|11|12|13|15|17px]` left, widen
[`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts)
(today `packages/shared-ui/src` and the catalog examples only) to the app and
plugins.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "tw-text-size",
      "pattern": "(?<![\\w-])(?:[\\w\\[\\]&>=/()-]+:)*text-\\[(?:length:)?(?:[\\d.]+(?:px|rem)|calc\\()",
      "unless": "<kbd\\b|AvatarFallback\\b|\\brounded-full\\b|<h[2-6]\\b[^>]*className=\"[^\"]*(?<![\\w:-])uppercase(?![\\w-])|\\bh-\\[74px\\] w-\\[\\d+px\\]|<(?:p|div)\\b[^>]*>\\s*(?:No|Nothing|None|There (?:are|is) no|You have no)\\b[^<{}]*</(?:p|div)>|^(?!.*(?:<code|<pre|rounded-sm border border-border bg-muted/40 px-1\\.5 py-0\\.5 text-2xs)).*?[\"'`](?=[^\"'`]*(?<![\\w:-])rounded(?:-full|-sm|-md)?(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])bg-(?:state-hover|muted|secondary|surface-recessed|state-active|muted/\\d+)(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])px-(?:1|1\\.5|2)(?![\\w.-]))(?=[^\"'`]*(?<![\\w:-])text-(?:2xs|xs|caption|\\[1[01]px\\])(?![\\w-]))(?![^\"'`]*(?:tabular-nums|font-mono|animate-in|hover:|cursor-pointer|focus-visible|(?<![\\w-])h-(?:6|7|8|9|10)(?![\\w.-])|(?<![\\w-])w-full(?![\\w-])|(?<![\\w-])p-\\d|(?<![\\w-])min-h-(?:8|9|10)(?![\\w-])))",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/sidebar/ProjectFace.tsx",
        "apps/app/src/components/native-shell/NativeShellPage.tsx",
        "plugins/theme-preview",
        "plugins/plugin-api-docs/src/wireframes.tsx"
      ],
      "note": "Variants A and B: `text-[Npx]`. 10/11/12/13/15/17/34 px have a token; 13.5, 21, 15.5, 10.5, 11.5, 12.5 and 9 px wait for the owner. Skips keycaps, avatar initials, `rounded-full` pills, uppercase group titles, label-chips quiet pills, Report Bug tiles (attachments) and one-line empty-state text (empty-loading-states)."
    },
    {
      "id": "tw-stock-size",
      "pattern": "(?<![\\w-])(?:[\\w\\[\\]&>=/()-]+:)*text-(?:lg|xl|[2-9]xl)(?![\\w-])",
      "unless": "<kbd\\b|AvatarFallback\\b|\\brounded-full\\b",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/native-shell/NativeShellPage.tsx",
        "plugins/theme-preview",
        "plugins/plugin-api-docs/src/wireframes.tsx"
      ],
      "note": "Variant C: Tailwind's 18, 20 and 24 px. No Omnyo token; ask."
    },
    {
      "id": "tw-type-literals",
      "pattern": "(?<![\\w-])(?:[\\w\\[\\]&>=/()-]+:)*(?:font-\\[\\d+\\]|font-(?:bold|light|extrabold|black|thin|extralight)(?![\\w-])|leading-\\[[^\\]]+\\]|tracking-\\[[^\\]]+\\])",
      "unless": "<kbd\\b|AvatarFallback\\b|\\brounded-full\\b|\\bbrandMark\\b|<h[2-6]\\b[^>]*className=\"[^\"]*(?<![\\w:-])uppercase(?![\\w-])|text-\\[(?:length:)?(?:[\\d.]+(?:px|rem)|calc\\()|(?<![\\w-])text-(?:lg|xl|[2-9]xl)(?![\\w-])",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/sidebar/ProjectFace.tsx",
        "apps/app/src/components/native-shell/NativeShellPage.tsx",
        "plugins/theme-preview",
        "plugins/plugin-api-docs/src/wireframes.tsx"
      ],
      "note": "Variant D: weights off the three steps, arbitrary line heights and tracking. Lines that also have a size are counted by the size rules."
    },
    {
      "id": "css-font-size",
      "pattern": "font-size:\\s*(?:\\d*\\.)?\\d+(?:px|rem)\\b",
      "unless": "font-size:\\s*(?:16px|1rem)\\s*[;!}]",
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
      "note": "Variant E: px and rem sizes in plugin CSS and CSS strings. Use `var(--text-*)`. Skips the 16 px field rules that stop iOS zoom."
    },
    {
      "id": "css-font-weight",
      "pattern": "font-weight:\\s*(?:(?!(?:400|500|600)\\b)\\d{3}\\b|bold(?:er)?\\b)",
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
      "note": "Variant F: weights other than 400, 500 and 600. `700` → `600`; the rest wait for the owner."
    },
    {
      "id": "inline-font-size",
      "pattern": "\\bfontSize\\s*[:=]\\s*(?:\\{\\s*)?[\"'`][\\d.]+(?:px|rem)?[\"'`]",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/theme-preview"
      ],
      "note": "Variant G: a size string in a style object or an SVG `fontSize` attribute. Use `var(--text-*)`. Numeric xterm and Monaco options do not match."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/ui/page-updating-indicator.tsx", "symbol": "PageUpdatingIndicator pill (line 57)", "note": "`text-[11px]` on a floating `rounded-full` pill that is not a chip, so the size rule skips it. → `text-caption`." },
    { "file": "apps/app/src/components/thread/decision-view/DecisionView.tsx", "symbol": "triage nav (line 368)", "note": "`text-[11px] tabular-nums` on a `rounded-full` nav that no chip rule counts. → `text-caption`." },
    { "file": "standalone-plugins/chat-groups/app.tsx", "symbol": "project header chip (line 249)", "note": "`text-[13px] leading-[18px]` on a `rounded-full` chip that no chip rule counts. → `text-sm` (its pair is 18.6 px; drop the leading)." },
    { "file": "standalone-plugins/self-improvement/app.tsx", "symbol": "notes count on the launcher (line 110)", "note": "`text-[10px]` on a `rounded-full` count that no count-badges rule matches. → `text-2xs`, or the shared count mark if count-badges takes it." },
    { "file": "standalone-plugins/stats/app.css", "symbol": "line 170", "note": "`font-size: clamp(30px, 3.4vw, 48px)`, a large figure. No token: ask (Variant E, large figures)." },
    { "file": "standalone-plugins/inline-ui/app.css", "symbol": "line 156", "note": "`font-size: clamp(24px, 3.4vw, 30px)`, a large figure. No token: ask (Variant E, large figures)." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**620 matching lines in 81 files** (app 61 · plugins 49 · standalone plugins 510), plus 6 listed by hand.

### `tw-text-size` — 76 lines in 36 files

Variants A and B: `text-[Npx]`. 10/11/12/13/15/17/34 px have a token; 13.5, 21, 15.5, 10.5, 11.5, 12.5 and 9 px wait for the owner. Skips keycaps, avatar initials, `rounded-full` pills, uppercase group titles, label-chips quiet pills, Report Bug tiles (attachments) and one-line empty-state text (empty-loading-states).

| File | Lines |
| --- | --- |
| [apps/app/src/components/commands/AppCommandShortcutOverlay.tsx](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) | 223 |
| [apps/app/src/components/permissions/MacosAppDragTile.tsx](../../../apps/app/src/components/permissions/MacosAppDragTile.tsx) | 52, 61, 96 |
| [apps/app/src/components/plugin/PluginPanelHeader.tsx](../../../apps/app/src/components/plugin/PluginPanelHeader.tsx) | 79 |
| [apps/app/src/components/promptbox/AttachmentPreview.tsx](../../../apps/app/src/components/promptbox/AttachmentPreview.tsx) | 176 |
| [apps/app/src/components/secondary-panel/info/info-list.tsx](../../../apps/app/src/components/secondary-panel/info/info-list.tsx) | 87 |
| [apps/app/src/components/secondary-panel/ThreadMetadataContent.tsx](../../../apps/app/src/components/secondary-panel/ThreadMetadataContent.tsx) | 1017, 1027, 1067 |
| [apps/app/src/components/settings/ChatWidthSetting.tsx](../../../apps/app/src/components/settings/ChatWidthSetting.tsx) | 66 |
| [apps/app/src/components/settings/MachinesSettingsSection.tsx](../../../apps/app/src/components/settings/MachinesSettingsSection.tsx) | 669, 1470 |
| [apps/app/src/components/settings/MacosSpotlightSection.tsx](../../../apps/app/src/components/settings/MacosSpotlightSection.tsx) | 157, 187, 433, 436 |
| [apps/app/src/components/settings/SettingsRootList.tsx](../../../apps/app/src/components/settings/SettingsRootList.tsx) | 29 |
| [apps/app/src/components/sidebar/AccountCard.tsx](../../../apps/app/src/components/sidebar/AccountCard.tsx) | 150, 437 |
| [apps/app/src/components/sidebar/RailAccountButton.tsx](../../../apps/app/src/components/sidebar/RailAccountButton.tsx) | 127 |
| [apps/app/src/components/sidebar/SectionSidebar.tsx](../../../apps/app/src/components/sidebar/SectionSidebar.tsx) | 229 |
| [apps/app/src/components/sidebar/SidebarBottomBar.tsx](../../../apps/app/src/components/sidebar/SidebarBottomBar.tsx) | 50, 62 |
| [apps/app/src/components/sidebar/SidebarListHeader.tsx](../../../apps/app/src/components/sidebar/SidebarListHeader.tsx) | 182 |
| [apps/app/src/components/thread/decision-view/DecisionCodeAndDiff.tsx](../../../apps/app/src/components/thread/decision-view/DecisionCodeAndDiff.tsx) | 149 |
| [apps/app/src/components/thread/decision-view/DecisionContextPane.tsx](../../../apps/app/src/components/thread/decision-view/DecisionContextPane.tsx) | 315, 399, 437 |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | 488, 829, 1123 |
| [apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx) | 970, 987, 1595, 2552, 3397 |
| [apps/app/src/views/NeedsYouPage.tsx](../../../apps/app/src/views/NeedsYouPage.tsx) | 128 |
| [apps/app/src/views/thread-detail/PaneTabStrip.tsx](../../../apps/app/src/views/thread-detail/PaneTabStrip.tsx) | 559 |
| [apps/app/src/views/thread-detail/SplitThreadArea.tsx](../../../apps/app/src/views/thread-detail/SplitThreadArea.tsx) | 2249 |
| [apps/app/src/views/thread-detail/ThreadDetailHeader.tsx](../../../apps/app/src/views/thread-detail/ThreadDetailHeader.tsx) | 288 |
| [plugins/automations/bots-sidebar.tsx](../../../plugins/automations/bots-sidebar.tsx) | 315 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 1302, 1315, 1325, 1334, 1360, 1505, 1720, 1724, 1729 |
| [standalone-plugins/branch-tree/app.tsx](../../../standalone-plugins/branch-tree/app.tsx) | 365 |
| [standalone-plugins/canvas/components/bound-module.tsx](../../../standalone-plugins/canvas/components/bound-module.tsx) | 181 |
| [standalone-plugins/canvas/components/editor.tsx](../../../standalone-plugins/canvas/components/editor.tsx) | 161 |
| [standalone-plugins/canvas/components/sources.tsx](../../../standalone-plugins/canvas/components/sources.tsx) | 455 |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | 647 |
| [standalone-plugins/chat-topics/components/tag-settings.tsx](../../../standalone-plugins/chat-topics/components/tag-settings.tsx) | 177 |
| [standalone-plugins/glance/components/dev-servers.tsx](../../../standalone-plugins/glance/components/dev-servers.tsx) | 151, 249, 257, 380 |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | 833, 861, 987, 1007, 1010, 1016, 1245 |
| [standalone-plugins/stats/app.tsx](../../../standalone-plugins/stats/app.tsx) | 607 |
| [standalone-plugins/stats/components/stats-overview.tsx](../../../standalone-plugins/stats/components/stats-overview.tsx) | 127 |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | 709, 752, 757, 1055, 1103, 1227 |

### `tw-stock-size` — 25 lines in 21 files

Variant C: Tailwind's 18, 20 and 24 px. No Omnyo token; ask.

| File | Lines |
| --- | --- |
| [apps/app/src/components/dialogs/AddMachineDialog.tsx](../../../apps/app/src/components/dialogs/AddMachineDialog.tsx) | 584 |
| [apps/app/src/components/LocalAuthUnlockOverlay.tsx](../../../apps/app/src/components/LocalAuthUnlockOverlay.tsx) | 86 |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | 294, 732 |
| [apps/app/src/components/plugin/management/BrowsePluginsTab.tsx](../../../apps/app/src/components/plugin/management/BrowsePluginsTab.tsx) | 251 |
| [apps/app/src/components/plugin/management/PluginAuthorPage.tsx](../../../apps/app/src/components/plugin/management/PluginAuthorPage.tsx) | 177 |
| [apps/app/src/components/plugin/PluginSettings.tsx](../../../apps/app/src/components/plugin/PluginSettings.tsx) | 906 |
| [apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx](../../../apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx) | 225 |
| [apps/app/src/components/showcase-hero/ShowcaseHeroCarousel.tsx](../../../apps/app/src/components/showcase-hero/ShowcaseHeroCarousel.tsx) | 245 |
| [apps/app/src/components/ui/markdown-preview.tsx](../../../apps/app/src/components/ui/markdown-preview.tsx) | 1149 |
| [apps/app/src/views/home-orientation/HomeOrientation.tsx](../../../apps/app/src/views/home-orientation/HomeOrientation.tsx) | 110 |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | 1087 |
| [plugins/account-usage/components/speed-allowance.tsx](../../../plugins/account-usage/components/speed-allowance.tsx) | 237 |
| [plugins/automations/workflow-draft-reader.tsx](../../../plugins/automations/workflow-draft-reader.tsx) | 265 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 872, 1132, 2816 |
| [plugins/tasks/views/detail/index.tsx](../../../plugins/tasks/views/detail/index.tsx) | 96 |
| [plugins/tasks/views/work/detail.tsx](../../../plugins/tasks/views/work/detail.tsx) | 243 |
| [plugins/tasks/views/work/loading.tsx](../../../plugins/tasks/views/work/loading.tsx) | 49 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 922 |
| [standalone-plugins/canvas/components/board-layer.tsx](../../../standalone-plugins/canvas/components/board-layer.tsx) | 618 |
| [standalone-plugins/canvas/components/item-share.tsx](../../../standalone-plugins/canvas/components/item-share.tsx) | 623, 1140 |
| [standalone-plugins/smart-queues/app.tsx](../../../standalone-plugins/smart-queues/app.tsx) | 161 |

### `tw-type-literals` — 13 lines in 8 files

Variant D: weights off the three steps, arbitrary line heights and tracking. Lines that also have a size are counted by the size rules.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/ComposerEditorSlot.tsx](../../../apps/app/src/components/promptbox/ComposerEditorSlot.tsx) | 202, 225, 232 |
| [apps/app/src/components/sidebar/SidebarListHeader.tsx](../../../apps/app/src/components/sidebar/SidebarListHeader.tsx) | 180 |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | 886, 1157 |
| [apps/app/src/components/ui/markdown-preview.tsx](../../../apps/app/src/components/ui/markdown-preview.tsx) | 1193 |
| [plugins/team-chat/app/MessageComposer.tsx](../../../plugins/team-chat/app/MessageComposer.tsx) | 986 |
| [standalone-plugins/canvas/components/board-layer.tsx](../../../standalone-plugins/canvas/components/board-layer.tsx) | 423 |
| [standalone-plugins/canvas/components/node.tsx](../../../standalone-plugins/canvas/components/node.tsx) | 357, 746, 822 |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | 282 |

### `css-font-size` — 398 lines in 17 files

Variant E: px and rem sizes in plugin CSS and CSS strings. Use `var(--text-*)`. Skips the 16 px field rules that stop iOS zoom.

| File | Lines |
| --- | --- |
| [plugins/ask-user-question/src/sidebar/callback-links-dom.ts](../../../plugins/ask-user-question/src/sidebar/callback-links-dom.ts) | 187, 221, 256, 265, 282 |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 445, 508, 509 |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 701, 778, 789, 794, 807, 817, 822, 838, 841, 899, 903, 907, 915, 946, 951, 976, 989 |
| [plugins/tasks/editor/tasks-editor.tsx](../../../plugins/tasks/editor/tasks-editor.tsx) | 35, 39 |
| [standalone-plugins/branch-tree/app.css](../../../standalone-plugins/branch-tree/app.css) | 16, 46, 61, 68, 77, 148 |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 493, 500, 506, 1072, 1081, 1090, 1156, 1162, 1168, 1259, 1327, 1337 |
| [standalone-plugins/canvas/editor.css](../../../standalone-plugins/canvas/editor.css) | 44, 110, 231, 244, 253, 267, 275, 404, 543, 564, 578, 583, 677, 706, 726 |
| [standalone-plugins/chat-groups/app.css](../../../standalone-plugins/chat-groups/app.css) | 10, 128, 146, 168, 201, 261, 274, 351, 364 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 221, 344, 409, 438, 481, 506, 524, 535, 638, 702, 725, 735, 848, 855, 885, 943, 1033, 1042, 1052, 1059, 1072, 1097, 1160, 1179, 1195, 1215, 1223, 1241, 1378, 1468, 1507, 1531, 1559, 1572, 1587, 1593, 1687, 1718, 1740, 1761, 1771, 1801, 1829, 1915, 2041, 2099, 2272, 2352, 2365, 2401, 2463, 2477, 2523, 2596, 2674, 2702, 2713, 2747, 2792, 2813, 2816, 2823, 2860 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 221, 344, 409, 438, 481, 506, 524, 535, 638, 702, 725, 735, 848, 855, 885, 943, 1033, 1042, 1052, 1059, 1072, 1097, 1160, 1179, 1195, 1215, 1223, 1241, 1378, 1468, 1507, 1531, 1559, 1572, 1587, 1593, 1687, 1718, 1740, 1761, 1771, 1801, 1829, 1915, 2041, 2099, 2272, 2352, 2365, 2401, 2463, 2477, 2523, 2596, 2674, 2702, 2713, 2747, 2792, 2813, 2816, 2823, 2860 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 221, 344, 409, 438, 481, 506, 524, 535, 638, 702, 725, 735, 848, 855, 885, 943, 1033, 1042, 1052, 1059, 1072, 1097, 1160, 1179, 1195, 1215, 1223, 1241, 1378, 1468, 1507, 1531, 1559, 1572, 1587, 1593, 1687, 1718, 1740, 1761, 1771, 1801, 1829, 1915, 2041, 2099, 2272, 2352, 2365, 2401, 2463, 2477, 2523, 2596, 2674, 2702, 2713, 2747, 2792, 2813, 2816, 2823, 2860 |
| [standalone-plugins/chime/app.css](../../../standalone-plugins/chime/app.css) | 16, 17, 18, 19, 20, 26, 29 |
| [standalone-plugins/inline-ui/app.css](../../../standalone-plugins/inline-ui/app.css) | 152, 165, 179, 219, 235, 260, 286 |
| [standalone-plugins/inline-ui/comparison.css](../../../standalone-plugins/inline-ui/comparison.css) | 17, 28, 64, 86, 169, 176 |
| [standalone-plugins/inline-ui/records.css](../../../standalone-plugins/inline-ui/records.css) | 6, 12, 37, 66, 78, 119, 147, 157, 165, 177, 200 |
| [standalone-plugins/inline-ui/steps.css](../../../standalone-plugins/inline-ui/steps.css) | 8, 22, 27, 64, 107, 137, 141 |
| [standalone-plugins/self-improvement/app.css](../../../standalone-plugins/self-improvement/app.css) | 27, 114 |
| [standalone-plugins/stats/app.css](../../../standalone-plugins/stats/app.css) | 35, 67, 75, 91, 157, 183, 200, 213, 241, 267, 293, 324, 332, 350, 354, 377, 397, 401, 452, 457, 463, 513, 520, 534, 549, 570, 582, 591, 619, 634, 647, 657, 667, 680, 716, 734, 740, 759, 763, 771, 780, 844, 851, 864, 888, 913, 922, 965, 972, 975, 981, 990, 1026, 1029, 1044, 1047, 1050, 1054, 1085, 1091, 1094, 1100, 1103, 1107, 1115, 1118, 1121, 1141 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 21, 40, 106, 149, 164, 184, 190, 228, 255, 377, 421, 434, 442, 455, 509, 558, 569, 590, 630, 637, 644, 683, 694, 714, 722, 729, 778, 790, 812, 838, 885, 920 |

### `css-font-weight` — 96 lines in 12 files

Variant F: weights other than 400, 500 and 600. `700` → `600`; the rest wait for the owner.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 36 |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 420, 1073, 1082, 1134, 1252, 1328, 1338 |
| [standalone-plugins/chat-groups/app.css](../../../standalone-plugins/chat-groups/app.css) | 130, 170, 282 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 130, 439, 507, 536, 664, 849, 1180, 1242, 1560, 1588, 1802, 2100, 2273, 2402 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 130, 439, 507, 536, 664, 849, 1180, 1242, 1560, 1588, 1802, 2100, 2273, 2402 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 130, 439, 507, 536, 664, 849, 1180, 1242, 1560, 1588, 1802, 2100, 2273, 2402 |
| [standalone-plugins/chat-topics/task-manager.css](../../../standalone-plugins/chat-topics/task-manager.css) | 69, 110, 221, 242 |
| [standalone-plugins/inline-ui/app.css](../../../standalone-plugins/inline-ui/app.css) | 17, 158, 265 |
| [standalone-plugins/inline-ui/records.css](../../../standalone-plugins/inline-ui/records.css) | 38 |
| [standalone-plugins/inline-ui/steps.css](../../../standalone-plugins/inline-ui/steps.css) | 98 |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 39, 344 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 88, 142, 242, 311, 359, 409, 483, 605, 766, 779, 835, 927, 952, 1049, 1414 |
| [standalone-plugins/stats/app.css](../../../standalone-plugins/stats/app.css) | 76, 171, 403, 514, 620, 923 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 24, 28, 186, 229, 256, 436, 443, 456, 645, 723, 791 |

### `inline-font-size` — 12 lines in 2 files

Variant G: a size string in a style object or an SVG `fontSize` attribute. Use `var(--text-*)`. Numeric xterm and Monaco options do not match.

| File | Lines |
| --- | --- |
| [apps/app/src/lib/split-drag/splitDragSession.ts](../../../apps/app/src/lib/split-drag/splitDragSession.ts) | 328, 360 |
| [standalone-plugins/inline-ui/chart.tsx](../../../standalone-plugins/inline-ui/chart.tsx) | 177, 181, 193, 195, 237, 348, 359, 387, 397, 497 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/ui/page-updating-indicator.tsx](../../../apps/app/src/components/ui/page-updating-indicator.tsx) | `PageUpdatingIndicator pill (line 57)` | `text-[11px]` on a floating `rounded-full` pill that is not a chip, so the size rule skips it. → `text-caption`. |
| [apps/app/src/components/thread/decision-view/DecisionView.tsx](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | `triage nav (line 368)` | `text-[11px] tabular-nums` on a `rounded-full` nav that no chip rule counts. → `text-caption`. |
| [standalone-plugins/chat-groups/app.tsx](../../../standalone-plugins/chat-groups/app.tsx) | `project header chip (line 249)` | `text-[13px] leading-[18px]` on a `rounded-full` chip that no chip rule counts. → `text-sm` (its pair is 18.6 px; drop the leading). |
| [standalone-plugins/self-improvement/app.tsx](../../../standalone-plugins/self-improvement/app.tsx) | `notes count on the launcher (line 110)` | `text-[10px]` on a `rounded-full` count that no count-badges rule matches. → `text-2xs`, or the shared count mark if count-badges takes it. |
| [standalone-plugins/stats/app.css](../../../standalone-plugins/stats/app.css) | `line 170` | `font-size: clamp(30px, 3.4vw, 48px)`, a large figure. No token: ask (Variant E, large figures). |
| [standalone-plugins/inline-ui/app.css](../../../standalone-plugins/inline-ui/app.css) | `line 156` | `font-size: clamp(24px, 3.4vw, 30px)`, a large figure. No token: ask (Variant E, large figures). |

<!-- inventory:end -->

## Open questions

- `NativeShellPage.tsx` uses iOS's own ramp (34/41 bold, 17/22, 15/20) on
  purpose, per its comment, while [Type](../foundations/type.md#tailwind-classes)
  maps those values to `text-display`, `text-lead` and `text-base`, and
  `text-base` is 16 px on an iPhone. **Until decided:** leave the file as it
  is; the rules skip it.
- No token exists for 13.5 px pane titles, the 21 px phone drawer title
  (`--text-pane-title` and `--text-title` are proposals on Type), `text-lg`,
  `xl` and `2xl`, or the large figures in plugin CSS (18–37 px).
  **Until decided:** leave those sites; new code uses a step on the scale
  (`text-lead` for a large line, `text-display` for the one page heading).
