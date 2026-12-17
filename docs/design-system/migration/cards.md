# Cards

Hand-styled bordered boxes, framed panels and clickable tiles move onto the shared `Card`. Target: [Card](../components/card.md).

`Card` is one 16 px box (`rounded-2xl`) in four looks: `default` (border and `shadow-card`), `flat` (border, no shadow), `interactive` (border, shadow, hover lift, focus ring) and `recessed` (`bg-surface-recessed`, no border). Read the [Card page](../components/card.md) for every prop and token. This page covers how to find the hand-made copies and how to move them.

## Spot it

A card copy is a class string with a large radius (`rounded-lg` 8 px, `rounded-xl` 12 px or `rounded-2xl` 16 px), a `border`, and a `bg-card` or `bg-background` fill (both are `--canvas`), on a box that does not float. It often adds `shadow-card`, `shadow-xs`, `shadow-2xs` or `shadow-sm`.

| Variant | Real example | What it is |
| --- | --- | --- |
| Padded box | `plugins/team-chat/app/SlackImportView.tsx:1042` `<div className="space-y-4 rounded-xl border border-border bg-card p-5">` | A group of fields or facts. Most matches. |
| Raised padded box | `plugins/automations/workflow-setup.tsx:201` `"rounded-xl border border-border bg-card p-4 shadow-card md:p-5"` | Same, with a shadow. |
| Bordered list | `plugins/automations/workflow-panel.tsx:1104` `<ul className="divide-y divide-border-seam overflow-hidden rounded-xl border border-border bg-card shadow-card">` | Rows divided by lines inside one frame. 24 of the rule's matches are lists like this, 17 of them in onboarding and Storage Retention. |
| Frame around content | `apps/app/src/components/thread/timeline/TerminalOutputBlock.tsx:157` `<div className="overflow-hidden rounded-2xl border border-border bg-card">` | Holds code, a diff, a table or a preview, with no padding of its own. |
| Class constant | `apps/app/src/components/git-diff/GitDiffCard.tsx:80` `"rounded-2xl border border-border bg-background",` inside `cn(…)` | The card classes kept in a variable or `cn` call, so the element cannot be wrapped in `Card`. Also `BROWSER_CARD_CLASS` (`OnboardingViews.tsx:1799`). |
| Clickable tile | `standalone-plugins/canvas/components/item-share.tsx:1164` `<button type="button" className="flex w-full … rounded-lg border border-border bg-card px-4 py-3 text-left hover:bg-state-hover">` | A whole card that opens something, with its own hover fill and often its own focus ring (`plugins/storage-retention/app.tsx:1816`). |
| Clickable `div` | `plugins/team-chat/app/ThreadsView.tsx:136` `role="button"`, `onKeyDown` for Enter and Space, `cursor-pointer … shadow-card … hover:shadow-card-hover` | A clickable card built from a `div` with `tabIndex={0}`. The rule skips `cursor-pointer` lines, so it is listed by hand. |
| Plugin CSS card | `standalone-plugins/state-machines/src/styles/chrome.css:394` `.stm-card { padding: 16px; border: 1px solid var(--border); border-radius: 12px; background: var(--card); box-shadow: var(--shadow-xs); }` | The same box in a plugin's stylesheet. Also `.stm-triage-card`, `.stm-brief-card`, `.stm-run` (a run card, `chrome.css:466`), `.stm-get-started` (`:675`), `.stm-outline` (a bordered list, `:751`), `.wd-card`, `.sd-dest-card`, and Storage Retention's worktree `.wt-detail` and `.wt-confirm` (`plugins/storage-retention/src/worktrees/style.css:535`, `:434`). |
| `Card` restyled | `apps/app/src/components/settings/MachinesSettingsSection.tsx:645` `<Card variant="default" … className="overflow-hidden rounded-xl">` and `:1508` | The shared card with its radius overridden to 12 px. Also `:1554`. |
| Shared-ui repeats | `packages/shared-ui/src/components/ui/status-row.tsx:167` `"overflow-hidden rounded-2xl border border-border bg-card shadow-card"` | Shared components that spell out the card classes instead of calling `cardVariants`. Also `resource/row.tsx:422`, `resource/collection.tsx:350`, `resource/detail-shell.tsx:51`. |
| Sunken well | `standalone-plugins/glance/components/loop.tsx:269` `"mt-3 rounded-xl border border-border bg-surface-recessed p-3"` | A quiet box inside a page. Listed by hand: the same classes also draw notices, code blocks and text fields, so no rule is precise enough. Also the inline preview frames in `plugins/browser-automation/app.tsx:319` and `plugins/workflows/src/app.tsx:1038`. In plugin CSS, `.stm-guard-group` and `.stm-patch-list` (`standalone-plugins/state-machines/src/styles/inspector.css:1304`, `:783`) are found by the `plugin-css-wells` rule. |

The [Card page](../components/card.md#hand-written-versions-to-replace) gives a looser regex (121 matches when it was written). The rules below are stricter: they drop the lines that belong to other families, listed under [Leave alone](#leave-alone).

A card line also holds a radius, a border colour, a fill and often a shadow. Those classes go away when the line moves to `Card`, so this page owns the whole line; [Radii](radii.md), [Borders](borders.md), [Shadows](shadows.md) and [Surface fills](surface-fills.md) should not count it again.

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { Card, cardVariants } from "@omnyo/shared-ui/card";` |
| `plugins/*` | `import { Card, cardVariants } from "@/components/ui/card";` |
| `standalone-plugins/*` in this repository | `import { Card, cardVariants } from "@omnyo/shared-ui/card";` (every shared-ui import in `standalone-plugins` uses this form today) |
| A plugin built outside this repository | Install [`card.json`](../../../packages/plugin-registry/r/card.json) first (`npx shadcn add ./vendor/omnyo-ui/card.json`; it pulls in `focus-ring`, `motion` and `utils`), then import from `@/components/ui/card`. |
| Inside `packages/shared-ui/src/components/ui` | `import { cardVariants } from "./card";` |

`packages/templates/src/plugin-scaffold.ts:716` is the template for new plugins. The code it writes uses the plugin form (`@/components/ui/card`); the starter already vendors `card.tsx` (`packages/templates/src/generated/plugin-starter-files.generated.ts`).

### Class mapping

| Hand-written class | With `Card` |
| --- | --- |
| `rounded-lg`, `rounded-xl`, `rounded-2xl`, `rounded-[…]` | Drop. Card is 16 px everywhere, as DESIGN.md gives raised cards, so 8 and 12 px copies such as the Tasks board's `TaskCard` (`plugins/tasks/views/board/index.tsx:411`) grow to 16 px. The Work board's slips and the 12 px ground they stand on (`plugins/tasks/views/work/slip.tsx:469`, `:34`) are their own part in DESIGN.md (Navigation) and do not move. |
| `border border-border` | Drop; the variant draws it. |
| `border-border-seam`, `border-border-hairline`, `border-(--material-line)` | Drop. The card border becomes `--border`, a little stronger. If the lighter line matters, add it to Card first (see the [playbook](README.md#when-the-target-is-missing-something)); do not override it in `className`. |
| `bg-card`, `bg-background`, `bg-card/70`, `bg-background/60` | Drop. `--card` and `--background` are both `--canvas`. Card is opaque and its rules forbid changing the fill, so the translucent ones (`AppSidebar.tsx:324`, `plugins/automations/workflow-draft-reader.tsx:299`) become opaque. |
| `shadow-card`, `shadow-xs`, `shadow-2xs`, `shadow-sm` | `variant="default"` (`shadow-card`). |
| No shadow | `variant="flat"`. |
| `hover:bg-state-hover`, `hover:bg-muted/40`, `hover:border-input`, `hover:border-foreground/25`, `hover:shadow-card-hover`, `transition-*`, `duration-*` | `variant="interactive"`. Drop them all: the variant owns hover, press and motion. |
| `focus-visible:ring-*`, `focus-visible:outline-*` on the card | `variant="interactive"` (it adds `FOCUS_RING_CLASS`). |
| `text-card-foreground` | Drop. |
| `p-*`, `px-*`, `py-*`, `space-y-*`, `gap-*`, `flex`, `grid`, `divide-y`, `divide-*`, `overflow-hidden`, `overflow-clip`, `overflow-auto`, `w-*`, `max-w-*`, `m*-*`, `@container/*` | Keep in `className`. Use `divide-border` for divided lists. |
| `bg-surface-recessed` with no border | `variant="recessed"`. |

### Padded box

```tsx
// Before: plugins/team-chat/app/SlackImportView.tsx:1042
<div className="space-y-4 rounded-xl border border-border bg-card p-5">

// After (no shadow before, so flat)
<Card variant="flat" className="space-y-4 p-5">
```

With a shadow before, leave `variant` out (`default`). Keep the inner markup. Use `CardHeader`, `CardTitle`, `CardDescription`, `CardContent` and `CardFooter` (20 px padding each) only when the box already has a title, a description and buttons laid out that way; do not rewrite a working inner layout only to use them.

### Bordered list

```tsx
// Before: plugins/automations/workflow-panel.tsx:1104
<ul className="divide-y divide-border-seam overflow-hidden rounded-xl border border-border bg-card shadow-card">

// After
<Card asChild className="divide-y divide-border overflow-hidden">
  <ul>
```

`asChild` keeps the `ul`. When every row opens a thing (a page, a detail view) and the list can grow, it is a resource list: use `ResourceListPanel` and `ResourceRow` from [Resource list](../components/resource-list.md) instead, which draw the same card.

### Frame around content

```tsx
// Before: apps/app/src/components/thread/timeline/ToolCallDetailBlock.tsx:133
<div className="overflow-hidden rounded-2xl border border-border bg-card">

// After
<Card variant="flat" className="overflow-hidden">
```

A scroller keeps its own classes: `apps/app/src/components/secondary-panel/FilePreview.tsx:1164` becomes `<Card variant="flat" className="persistent-scrollbar min-h-0 overflow-auto overscroll-contain" ref={scrollRef}>`.

### Class constant

When the classes live in a variable or a `cn` call, or the element is a third-party part you cannot wrap, call `cardVariants`:

```tsx
// Before: apps/app/src/components/git-diff/GitDiffCard.tsx:80
className={cn("rounded-2xl border border-border bg-background", cardClassName)}

// After
className={cn(cardVariants({ variant: "flat" }), cardClassName)}
```

`cardVariants` returns the classes only. It does not add `asChild` or a `ref`.

### Clickable tile

```tsx
// Before: standalone-plugins/canvas/components/item-share.tsx:1164
<button
  type="button"
  className="flex w-full items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-left hover:bg-state-hover"
  onClick={() => setSelectedItemId(item.itemId)}
>

// After
<Card asChild variant="interactive">
  <button
    type="button"
    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
    onClick={() => setSelectedItemId(item.itemId)}
  >
```

- A link: `<Card asChild variant="interactive"><a className="block" href=…>`. A link is inline until it gets `block`.
- A `div` with `role="button"`, `tabIndex` and an Enter/Space `onKeyDown` (`ThreadsView.tsx:136`): make it a `<button type="button" className="text-left">` inside `Card asChild variant="interactive"`, then delete `role`, `tabIndex` and the key handler.
- A card that holds its own buttons cannot be one big button (a button inside a button). Keep it a static `Card` with a stretched open button under the content (`absolute inset-0` with `FOCUS_RING_CLASS`) and the actions above it in `relative` spans, as `ResourceBrowseCard` does (`packages/shared-ui/src/components/ui/resource/collection.tsx:364`). For a grid of things that open, use `ResourceBrowseCard` itself.
- A `disabled` button card keeps the hover lift (see the Card page's open questions). Keep the site's own `disabled:opacity-*` until Card has a disabled look.

### Plugin CSS card

```tsx
// Before: standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx:498
<section className="stm-brief-card" aria-label="Root cause">

// After
<Card asChild variant="flat" className="flex flex-col gap-2.5 px-4 py-3.5">
  <section aria-label="Root cause">
```

Move the layout part of the CSS rule (`display`, `gap`, `padding`) into Tailwind classes, then delete the surface part (`border`, `border-radius`, `background`, `box-shadow`). Delete the whole rule once nothing else uses it. `.stm-run--ended` (a hairline border and no shadow on a finished run) becomes `variant="flat"` on that card. `.stm-guard-group` and `.stm-patch-list` are bordered wells on `--surface-recessed`: `variant="recessed"`, see [Sunken well](#sunken-well). Modifiers such as `.stm-triage-card--warning` (a coloured top border) have no Card equivalent: keep that one line in the plugin CSS on the card's class (see [Open questions](#open-questions)). `.wd-card` draws a 3 px priority rail in `::before`; keep the rail as a child element of the card.

### `Card` restyled

`MachinesSettingsSection.tsx:645`, `:1508` and `:1554` pass `rounded-xl`. Drop it: [Card](../components/card.md#rules) is 16 px everywhere.

### Shared-ui repeats

```tsx
// Before: packages/shared-ui/src/components/ui/status-row.tsx:167
variant === "card" && "overflow-hidden rounded-2xl border border-border bg-card shadow-card",

// After
variant === "card" && cn(cardVariants({ variant: "default" }), "overflow-hidden"),
```

`resource/row.tsx:422` (`ResourceListPanel`) and `resource/detail-shell.tsx:51` have no shadow: `cardVariants({ variant: "flat" })`. `resource/collection.tsx:350` (`ResourceBrowseCard`) has its own hover (`hover:border-foreground/30`, a 2.5% ink fill, `hover:shadow-sm`): `cardVariants({ variant: "interactive" })` changes that look, so check the browse grid in the catalog before and after.

### Sunken well

```tsx
// Before: standalone-plugins/glance/components/loop.tsx:269
<section aria-label="Loop" className="mt-3 rounded-xl border border-border bg-surface-recessed p-3">

// After
<Card asChild variant="recessed" className="mt-3 p-3">
  <section aria-label="Loop">
```

`recessed` has no border. A well whose border carries meaning (it is the only edge in forced colours) stays as it is until Card gets a bordered recessed look; see the Card page's open questions.

## Leave alone

These match card-like classes but are not cards. The rules skip them; the reason says which family owns them.

| Sites | Why |
| --- | --- |
| Boxes that are `absolute` or `fixed`, or use `shadow-md` or larger | Floating surfaces. [Menus and popovers](menus-and-popovers.md). |
| `<details className="… rounded-lg border … bg-card …">` (`plugins/automations/workflow-runs.tsx:127`, `plugins/team-chat/app/SlackImportView.tsx:1400`, `:1853`), and the bordered `details.sentry-webhook-card` (`standalone-plugins/sentry/src/ui/style.css:873`) | The fold is the change. [Section headers](section-headers.md) owns the line; wrap the new `Collapsible` in `Card` there. |
| Icon tiles with `size-*` (`plugins/storage-retention/app.tsx:865`) | [Icon tiles](icon-tiles.md). |
| Centred empty or gate messages with `text-center` (`plugins/team-chat/app/ThreadsView.tsx:76`, `ChannelTimeline.tsx:1357`, `SlackImportView.tsx:880`) | [Empty and loading states](empty-loading-states.md). |
| `label` cards that wrap a checkbox or radio, with `cursor-pointer` (`apps/app/src/components/onboarding/OnboardingViews.tsx:1132`) | [Option cards](option-cards.md). |
| Field containers with `focus-within:` (`plugins/tasks/views/activity/task-activity.tsx:525`, a comment box) | [Text areas](textareas.md). |
| File chips with `py-1` or `py-1.5` (`plugins/team-chat/app/ChannelTimeline.tsx:702`, a download link) | [Attachments](attachments.md). |
| Tinted boxes that warn or confirm (`bg-warning/*`, `bg-destructive/*`, `role="status"` boxes such as `GitHubAppSettingsSection.tsx:430`, and the recessed "Team Chat is ready" hint at `apps/app/src/components/settings/TeamSettingsPage.tsx:761`) | [Notices](notices.md). |
| `apps/app/src/components/ui/settings-section.tsx:53`, the body of `SettingsSection`; `apps/app/src/components/settings/MachineAccessSettings.tsx:190`, the body of a hand-made app settings section | Move with [Settings sections](settings-sections.md): the shared module draws the body with `Card variant="flat"`, and `MachineAccessSettings` can use the app's `SettingsSection` today. The rule excludes both files. Plugin settings bodies under a hand-made section heading (Storage Retention) are counted here and move to `Card` now; settings-sections replaces heading and body together later. |
| Message bubbles (`apps/app/src/components/thread/timeline/UserMessageBubble.tsx:7`, `rounded-2xl border border-border-seam bg-surface-recessed`) | A bubble, not a group. |
| Decision view panes on `bg-surface-raised` with `border-(--material-line)` (`apps/app/src/components/thread/decision-view/DecisionContextPane.tsx:99`, `DecisionCodeAndDiff.tsx:143`) | Card has no raised-tint fill, and the rule does not match them. See [Open questions](#open-questions). |
| `plugins/plugin-api-docs/src/wireframes.tsx`, `apps/app/src/components/showcase-hero/*`, `apps/app/src/views/mobile-home-story-fixtures.tsx` | Drawings of the product and story fixtures. |
| `.cnv-node`, `.cnv-project-chat-card`, `.cnv-load-card` (`standalone-plugins/canvas`) | Objects on the canvas: absolutely placed pills and floating panels, not page cards. |
| `.ctf-card` (`standalone-plugins/chat-topics/app.css:1654`), `.sd-marketplace-card` (`skill-discovery/app.css:1320`) | Layout only: no border, fill or radius. |
| `.sd-source-card`, `.stm-choice-card` | Selectable cards with a checkbox or radio. [Option cards](option-cards.md). |
| `.chime-card` (`standalone-plugins/chime/app.css:7`) | A divided settings group with no frame. [Settings sections](settings-sections.md). |
| Frames around data tables (`apps/app/src/components/tools/PluginCapabilities.tsx:696`, `plugin-detail-table.tsx:21`, `plugins/storage-retention/app.tsx:2364`) | The frame line is counted here and becomes `Card variant="flat" className="overflow-hidden"`. The `<table>` inside belongs to [Data tables](data-tables.md). |
| `.stm-table-frame` (`standalone-plugins/state-machines/src/styles/base.css:339`) | The frame of a list drawn as a table. [Data tables](data-tables.md) moves it to `ResourceListPanel`, which draws its own card. |
| `.stm-authority` (`inspector.css:541`), `.stm-cause` (`attention.css:67`) | Attention-tinted boxes. [Notices](notices.md) and [Status fills](status-fills.md). |
| `.stats-summary` (`standalone-plugins/stats/app.css:118`) | A gradient stat strip, not a plain card. [Key and value rows](key-value-rows.md) asks who owns stat tiles. |

## Check your work

1. Run the tests next to what you changed, through the build queue. For example:
   - `pnpm run queue:run -- --label cards -- pnpm --filter @omnyo/app exec vitest run src/components/RouteErrorBoundary.test.tsx src/components/AppErrorBoundary.test.tsx src/components/settings/MachinesSettingsSection.test.tsx`
   - `pnpm run queue:run -- --label cards -- pnpm --dir plugins/storage-retention exec vitest run app.test.tsx`
   - `pnpm run queue:run -- --label cards -- pnpm --dir plugins/team-chat exec vitest run test/app.test.tsx`
   - `pnpm run queue:run -- --label cards -- pnpm --dir standalone-plugins/state-machines exec vitest run tests/ui/run-overview.test.tsx`
2. Search those tests for class assertions that the change breaks: `rg -n 'rounded-(lg|xl|2xl)|bg-card|shadow-card' <folder> -g '*.test.*'`.
3. Open the catalog (`pnpm --filter @omnyo/app storybook`), Components → Card, and compare the four variants with your screen.
4. Look at the screen you changed in light and dark. The card border is `--border` in both; a hand-made `border-border-seam` card gets a little darker.
5. On a coarse pointer (catalog Tablet or Phone frame, or a touch device): an interactive card shows no hover lift and nothing sticks after a tap.
6. In forced colours (DevTools → Rendering → Emulate CSS media feature `forced-colors: active`): the border shows as `CanvasText` and an interactive card's focus ring as `Highlight`. A `recessed` card has no edge there.
7. Keyboard: Tab reaches each interactive card once, shows the 2 px ring outside it, and Return (and Space for a button) opens it.
8. Rerun `node scripts/design-system-inventory.mjs` and commit the smaller inventory.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "card-class-strings",
      "pattern": "[\"'`](?![^\"'`]*\\b(?:absolute|fixed|resize-none)\\b)(?![^\"'`]*\\bshadow-(?:md|lg|xl|2xl|lift)\\b)(?=[^\"'`]*(?<![\\w:-])rounded-(?:2xl|xl|lg)(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])border(?![\\w-]))(?=[^\"'`]*(?<![\\w:/-])bg-(?:card|background)(?![\\w-]))",
      "flags": "",
      "unless": "<details\\b|(?<![\\w:-])size-\\d|\\btext-center\\b|\\bcursor-pointer\\b|focus-within:|(?<![\\w:-])py-1(?:\\.5)?(?![\\w-])",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/ui/settings-section.tsx",
        "apps/app/src/components/settings/MachineAccessSettings.tsx",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "apps/app/src/components/showcase-hero",
        "apps/app/src/views/mobile-home-story-fixtures.tsx"
      ],
      "note": "A class string with a 8, 12 or 16 px radius, a border and a bg-card or bg-background fill, on a box that does not float. Becomes Card (flat without a shadow, default with one, interactive when clickable) or cardVariants. Skips details, icon tiles, centred empty states, option labels, field containers and file chips."
    },
    {
      "id": "shared-ui-card-repeats",
      "pattern": "[\"'`](?![^\"'`]*\\b(?:absolute|fixed|resize-none)\\b)(?=[^\"'`]*(?<![\\w:-])rounded-(?:2xl|xl|lg)(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])border(?![\\w-]))(?=[^\"'`]*(?<![\\w:/-])bg-(?:card|background)(?![\\w-]))",
      "flags": "",
      "fileTypes": ["ts", "tsx"],
      "paths": [
        "packages/shared-ui/src/components/ui/status-row.tsx",
        "packages/shared-ui/src/components/ui/resource"
      ],
      "note": "Shared components that spell out the card classes. Call cardVariants instead."
    },
    {
      "id": "plugin-css-cards",
      "pattern": "^\\.(?:sd-dest-card|stm-card|stm-triage-card|stm-brief-card|stm-run|stm-get-started|stm-outline|wd-card|wt-detail|wt-confirm)\\s*[,{]",
      "flags": "",
      "fileTypes": ["css"],
      "paths": ["standalone-plugins", "plugins/storage-retention/src/worktrees"],
      "note": "Card surfaces in plugin CSS, top-level rules only (media-query overrides are layout). Render Card and delete the border, radius, fill and shadow from the rule."
    },
    {
      "id": "plugin-css-wells",
      "pattern": "^\\.(?:stm-guard-group|stm-patch-list)\\s*[,{]",
      "flags": "",
      "fileTypes": ["css"],
      "paths": ["standalone-plugins/state-machines/src/styles"],
      "note": "Bordered wells on --surface-recessed in plugin CSS. Card variant=\"recessed\"; recessed has no border (see Open questions)."
    }
  ],
  "sites": [
    {
      "file": "plugins/team-chat/app/ThreadsView.tsx",
      "symbol": "thread card (div role=button, line 136)",
      "note": "Card asChild variant=\"interactive\" around a button; drop role, tabIndex, onKeyDown and the hover classes."
    },
    {
      "file": "apps/app/src/components/settings/MachinesSettingsSection.tsx",
      "symbol": "Card className=\"… rounded-xl\" (lines 645, 1508, 1554)",
      "note": "Drop the radius override, or add a 12 px Card size first."
    },
    {
      "file": "standalone-plugins/glance/components/loop.tsx",
      "symbol": "LoopSection well (line 269)",
      "note": "Card variant=\"recessed\" className=\"mt-3 p-3\"."
    },
    {
      "file": "plugins/account-pool/app.tsx",
      "symbol": "device code well (line 1083)",
      "note": "Card variant=\"recessed\" className=\"px-4 py-4\"."
    },
    {
      "file": "plugins/automations/workflow-panel.tsx",
      "symbol": "recessed panels (lines 317, 1482, 1794, 1831)",
      "note": "Card variant=\"recessed\"; the two fieldsets use asChild."
    },
    {
      "file": "plugins/scheduled-send/app.tsx",
      "symbol": "schedule preview (line 386)",
      "note": "Card variant=\"recessed\" className=\"flex items-center gap-3 px-3 py-2.5\"."
    },
    {
      "file": "standalone-plugins/pursue/app.tsx",
      "symbol": "recessed box (line 236)",
      "note": "Card variant=\"recessed\" className=\"px-3 py-2.5\"."
    },
    {
      "file": "plugins/browser-automation/app.tsx",
      "symbol": "browser preview frame (section, line 319)",
      "note": "Card asChild variant=\"recessed\" className=\"my-2 overflow-hidden\" around the section."
    },
    {
      "file": "plugins/workflows/src/app.tsx",
      "symbol": "workflow preview frame (section, line 1038)",
      "note": "Card asChild variant=\"recessed\" className=\"my-2 overflow-hidden\" around the section."
    },
    {
      "file": "plugins/automations/workflow-setup.tsx",
      "symbol": "weekly facts list (ol, line 861)",
      "note": "Card asChild variant=\"recessed\" className=\"divide-y divide-border overflow-hidden\" around the ol."
    }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**122 matching lines in 67 files** (app 40 · other packages 1 · plugins 54 · standalone plugins 23 · shared-ui 4), plus 10 listed by hand.

### `card-class-strings` — 105 lines in 57 files

A class string with a 8, 12 or 16 px radius, a border and a bg-card or bg-background fill, on a box that does not float. Becomes Card (flat without a shadow, default with one, interactive when clickable) or cardVariants. Skips details, icon tiles, centred empty states, option labels, field containers and file chips.

| File | Lines |
| --- | --- |
| [apps/app/src/components/AppErrorBoundary.tsx](../../../apps/app/src/components/AppErrorBoundary.tsx) | 51 |
| [apps/app/src/components/git-diff/GitDiffCard.tsx](../../../apps/app/src/components/git-diff/GitDiffCard.tsx) | 80 |
| [apps/app/src/components/onboarding/OnboardingStage.tsx](../../../apps/app/src/components/onboarding/OnboardingStage.tsx) | 283 |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | 585, 628, 640, 649, 875, 941, 1020, 1073, 1391, 1561, 1658, 1799, 1919 |
| [apps/app/src/components/onboarding/RecommendedSkillsStep.tsx](../../../apps/app/src/components/onboarding/RecommendedSkillsStep.tsx) | 81, 91 |
| [apps/app/src/components/RouteErrorBoundary.tsx](../../../apps/app/src/components/RouteErrorBoundary.tsx) | 70 |
| [apps/app/src/components/secondary-panel/FilePreview.tsx](../../../apps/app/src/components/secondary-panel/FilePreview.tsx) | 1164 |
| [apps/app/src/components/secondary-panel/git-diff/DiffFileCard.tsx](../../../apps/app/src/components/secondary-panel/git-diff/DiffFileCard.tsx) | 350 |
| [apps/app/src/components/secondary-panel/ThreadSecondaryPanelTabContent.tsx](../../../apps/app/src/components/secondary-panel/ThreadSecondaryPanelTabContent.tsx) | 245 |
| [apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx](../../../apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx) | 269, 350 |
| [apps/app/src/components/settings/BotAccessSettingsPage.tsx](../../../apps/app/src/components/settings/BotAccessSettingsPage.tsx) | 218 |
| [apps/app/src/components/sharing/ContinueInOwnChatBar.tsx](../../../apps/app/src/components/sharing/ContinueInOwnChatBar.tsx) | 255 |
| [apps/app/src/components/sidebar/AppSidebar.tsx](../../../apps/app/src/components/sidebar/AppSidebar.tsx) | 324 |
| [apps/app/src/components/thread/decision-view/DecisionPatch.tsx](../../../apps/app/src/components/thread/decision-view/DecisionPatch.tsx) | 50 |
| [apps/app/src/components/thread/pending-interactions/ThreadPendingInteractionBanner.tsx](../../../apps/app/src/components/thread/pending-interactions/ThreadPendingInteractionBanner.tsx) | 388, 667, 733, 845 |
| [apps/app/src/components/thread/timeline/TerminalOutputBlock.tsx](../../../apps/app/src/components/thread/timeline/TerminalOutputBlock.tsx) | 157 |
| [apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx](../../../apps/app/src/components/thread/timeline/ThreadTimelineRows.tsx) | 1413 |
| [apps/app/src/components/thread/timeline/TimelineFileDiffBlock.tsx](../../../apps/app/src/components/thread/timeline/TimelineFileDiffBlock.tsx) | 132 |
| [apps/app/src/components/thread/timeline/TimelineRowBodyPlaceholder.tsx](../../../apps/app/src/components/thread/timeline/TimelineRowBodyPlaceholder.tsx) | 10 |
| [apps/app/src/components/thread/timeline/ToolCallDetailBlock.tsx](../../../apps/app/src/components/thread/timeline/ToolCallDetailBlock.tsx) | 133 |
| [apps/app/src/components/tools/plugin-detail-table.tsx](../../../apps/app/src/components/tools/plugin-detail-table.tsx) | 21 |
| [apps/app/src/components/tools/PluginCapabilities.tsx](../../../apps/app/src/components/tools/PluginCapabilities.tsx) | 696 |
| [apps/app/src/views/AuthCallbackView.tsx](../../../apps/app/src/views/AuthCallbackView.tsx) | 34 |
| [packages/templates/src/plugin-scaffold.ts](../../../packages/templates/src/plugin-scaffold.ts) | 716 |
| [plugins/automations/workflow-draft-reader.tsx](../../../plugins/automations/workflow-draft-reader.tsx) | 187, 299 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 669, 1104, 1969 |
| [plugins/automations/workflow-runs.tsx](../../../plugins/automations/workflow-runs.tsx) | 30, 86 |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | 201 |
| [plugins/chat-importer/src/ui/ChatImportPanel.tsx](../../../plugins/chat-importer/src/ui/ChatImportPanel.tsx) | 527, 554 |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 1158, 1367 |
| [plugins/inline-vis/app.tsx](../../../plugins/inline-vis/app.tsx) | 163 |
| [plugins/memory/app.tsx](../../../plugins/memory/app.tsx) | 207 |
| [plugins/provider-acp-next/app.tsx](../../../plugins/provider-acp-next/app.tsx) | 296 |
| [plugins/provider-usage/settings.tsx](../../../plugins/provider-usage/settings.tsx) | 413 |
| [plugins/push-notifications/device-settings.tsx](../../../plugins/push-notifications/device-settings.tsx) | 70 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 962, 1125, 1174, 1454, 1702, 1816, 1845, 2364, 2814 |
| [plugins/storage-retention/managed-panel.tsx](../../../plugins/storage-retention/managed-panel.tsx) | 352, 554 |
| [plugins/storage-retention/src/worktrees/git-retention-panel.tsx](../../../plugins/storage-retention/src/worktrees/git-retention-panel.tsx) | 240 |
| [plugins/tasks/views/board/index.tsx](../../../plugins/tasks/views/board/index.tsx) | 411 |
| [plugins/tasks/views/detail/index.tsx](../../../plugins/tasks/views/detail/index.tsx) | 577 |
| [plugins/tasks/views/detail/sections.tsx](../../../plugins/tasks/views/detail/sections.tsx) | 100 |
| [plugins/tasks/views/embed/index.tsx](../../../plugins/tasks/views/embed/index.tsx) | 136 |
| [plugins/tasks/views/manage/preset-list.tsx](../../../plugins/tasks/views/manage/preset-list.tsx) | 46 |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | 743, 1724 |
| [plugins/team-chat/app/ChannelTimeline.tsx](../../../plugins/team-chat/app/ChannelTimeline.tsx) | 501 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 1590 |
| [plugins/team-chat/app/load-state.tsx](../../../plugins/team-chat/app/load-state.tsx) | 44, 106, 156 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 1042, 1092, 1126, 1270, 1297, 1310, 1320, 1329, 1528, 1582, 1614 |
| [standalone-plugins/canvas/components/item-share.tsx](../../../standalone-plugins/canvas/components/item-share.tsx) | 630, 1041, 1164 |
| [standalone-plugins/decisions/app.tsx](../../../standalone-plugins/decisions/app.tsx) | 114 |
| [standalone-plugins/glance/components/page.tsx](../../../standalone-plugins/glance/components/page.tsx) | 231 |
| [standalone-plugins/leftover-processes/components/companion.tsx](../../../standalone-plugins/leftover-processes/components/companion.tsx) | 47 |
| [standalone-plugins/leftover-processes/components/panel.tsx](../../../standalone-plugins/leftover-processes/components/panel.tsx) | 231 |
| [standalone-plugins/local-voice/app.tsx](../../../standalone-plugins/local-voice/app.tsx) | 233 |
| [standalone-plugins/pursue/plan-runs.tsx](../../../standalone-plugins/pursue/plan-runs.tsx) | 168 |
| [standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx](../../../standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx) | 137, 374 |
| [standalone-plugins/tidy/app.tsx](../../../standalone-plugins/tidy/app.tsx) | 353 |

### `shared-ui-card-repeats` — 4 lines in 4 files

Shared components that spell out the card classes. Call cardVariants instead.

| File | Lines |
| --- | --- |
| [packages/shared-ui/src/components/ui/resource/collection.tsx](../../../packages/shared-ui/src/components/ui/resource/collection.tsx) | 350 |
| [packages/shared-ui/src/components/ui/resource/detail-shell.tsx](../../../packages/shared-ui/src/components/ui/resource/detail-shell.tsx) | 51 |
| [packages/shared-ui/src/components/ui/resource/row.tsx](../../../packages/shared-ui/src/components/ui/resource/row.tsx) | 422 |
| [packages/shared-ui/src/components/ui/status-row.tsx](../../../packages/shared-ui/src/components/ui/status-row.tsx) | 167 |

### `plugin-css-cards` — 11 lines in 6 files

Card surfaces in plugin CSS, top-level rules only (media-query overrides are layout). Render Card and delete the border, radius, fill and shadow from the rule.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 434, 535 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 817 |
| [standalone-plugins/state-machines/src/styles/chrome.css](../../../standalone-plugins/state-machines/src/styles/chrome.css) | 394, 466, 675, 751 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 1000 |
| [standalone-plugins/state-machines/src/styles/overview.css](../../../standalone-plugins/state-machines/src/styles/overview.css) | 37, 333 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 279 |

### `plugin-css-wells` — 2 lines in 1 files

Bordered wells on --surface-recessed in plugin CSS. Card variant="recessed"; recessed has no border (see Open questions).

| File | Lines |
| --- | --- |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 783, 1304 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [plugins/team-chat/app/ThreadsView.tsx](../../../plugins/team-chat/app/ThreadsView.tsx) | `thread card (div role=button, line 136)` | Card asChild variant="interactive" around a button; drop role, tabIndex, onKeyDown and the hover classes. |
| [apps/app/src/components/settings/MachinesSettingsSection.tsx](../../../apps/app/src/components/settings/MachinesSettingsSection.tsx) | `Card className="… rounded-xl" (lines 645, 1508, 1554)` | Drop the radius override, or add a 12 px Card size first. |
| [standalone-plugins/glance/components/loop.tsx](../../../standalone-plugins/glance/components/loop.tsx) | `LoopSection well (line 269)` | Card variant="recessed" className="mt-3 p-3". |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | `device code well (line 1083)` | Card variant="recessed" className="px-4 py-4". |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | `recessed panels (lines 317, 1482, 1794, 1831)` | Card variant="recessed"; the two fieldsets use asChild. |
| [plugins/scheduled-send/app.tsx](../../../plugins/scheduled-send/app.tsx) | `schedule preview (line 386)` | Card variant="recessed" className="flex items-center gap-3 px-3 py-2.5". |
| [standalone-plugins/pursue/app.tsx](../../../standalone-plugins/pursue/app.tsx) | `recessed box (line 236)` | Card variant="recessed" className="px-3 py-2.5". |
| [plugins/browser-automation/app.tsx](../../../plugins/browser-automation/app.tsx) | `browser preview frame (section, line 319)` | Card asChild variant="recessed" className="my-2 overflow-hidden" around the section. |
| [plugins/workflows/src/app.tsx](../../../plugins/workflows/src/app.tsx) | `workflow preview frame (section, line 1038)` | Card asChild variant="recessed" className="my-2 overflow-hidden" around the section. |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | `weekly facts list (ol, line 861)` | Card asChild variant="recessed" className="divide-y divide-border overflow-hidden" around the ol. |

<!-- inventory:end -->

## Open questions

- **Owner:** Card has no fill for `bg-surface-raised` (ink 2.5%; `card.tsx:11` lists the looks). The decision view panes (`DecisionContextPane.tsx:99`, `DecisionCodeAndDiff.tsx:143`), the question form previews and `plugins/git/PullRequestCard.tsx:175` use it with a border. Give Card a raised-tint look, or make those `flat`? **Until decided:** leave these boxes as they are; the card rules do not count them.
- `recessed` has no border (`card.tsx:13`), but several wells carry one (`workflow-panel.tsx:317`, `loop.tsx:269`, `browser-automation/app.tsx:319`, `workflows/src/app.tsx:1038`, `.stm-guard-group`, `.stm-patch-list`). **Until decided:** as the [Card page](../components/card.md#open-questions) says, move a well to `variant="recessed"` and drop its border only when it sits inside a surface that draws its own edge; a well that is the only outline of its group stays as it is.
- `.stm-triage-card--checkoff` and `--warning` (`standalone-plugins/state-machines/src/styles/overview.css:48`, `:52`) mark a card with a 2 px coloured top border, and Card has no tone. **Until decided:** move the card to `Card` and keep that one `border-top` line in the plugin CSS on the card's class.
