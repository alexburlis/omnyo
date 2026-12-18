# Cards

Hand-styled bordered boxes, framed panels and clickable tiles move onto the shared `Card`. Target: [Card](../components/card.md).

`Card` is one 16 px box (`rounded-2xl`) in four looks: `default` (border and `shadow-card`), `flat` (border, no shadow), `interactive` (border, shadow, hover lift, focus ring) and `recessed` (`bg-surface-recessed`, no border). Read the [Card page](../components/card.md) for every prop and token. This page covers how to find the hand-made copies and how to move them.

## Spot it

A card copy is a class string with a large radius (`rounded-lg` 8 px, `rounded-xl` 12 px or `rounded-2xl` 16 px), a `border`, and a `bg-card` or `bg-background` fill (both are `--canvas`), on a box that does not float. It often adds `shadow-card`, `shadow-xs`, `shadow-2xs` or `shadow-sm`.

| Variant | Real example | What it is |
| --- | --- | --- |
| Padded box | `plugins/team-chat/app/SlackImportView.tsx:1042` `<div className="space-y-4 rounded-xl border border-border bg-card p-5">` | A group of fields or facts. Most matches. |
| Box with no fill | `apps/app/src/components/onboarding/OnboardingViews.tsx:1444` `<div className="mt-3 rounded-md border border-border p-3">`; `standalone-plugins/report-bug/app.tsx:1176` `<ul className="divide-y divide-border rounded-md border border-border">` | A padded box, a bordered list or a frame drawn with a border and no fill, often at 6 px (`rounded-md`). Listed by hand: the same classes draw fields and code blocks, so no rule is precise enough. Also `ProjectRepositories.tsx:295`, `MarketplacesSettingsSection.tsx:267`, `RemotePathBrowser.tsx:496`, `NeedsYouPage.tsx:407` and the Workspace GitHub lists (`standalone-plugins/workspace-github/app.tsx:1269`, `components/bulk-merge.tsx:306`). |
| Raised padded box | `plugins/automations/workflow-setup.tsx:201` `"rounded-xl border border-border bg-card p-4 shadow-card md:p-5"` | Same, with a shadow. |
| Bordered list | `plugins/automations/workflow-panel.tsx:1104` `<ul className="divide-y divide-border-seam overflow-hidden rounded-xl border border-border bg-card shadow-card">` | Rows divided by lines inside one frame. 24 of the rule's matches are lists like this, 17 of them in onboarding and Storage Retention. When each row is a button that opens a thing (`workflow-panel.tsx:1107`, `standalone-plugins/pursue/plan-runs.tsx:142`), the rows move too. |
| Frame around content | `apps/app/src/components/thread/timeline/TerminalOutputBlock.tsx:157` `<div className="overflow-hidden rounded-2xl border border-border bg-card">` | Holds code, a diff, a table or a preview, with no padding of its own. A frame that sets `shadow-lift` but does not float (the prompt editor form, `plugins/automations/detail-view.tsx:664`) is one too; the rule skips `shadow-lift`, so it is listed by hand. |
| Class constant | `apps/app/src/components/git-diff/GitDiffCard.tsx:80` `"rounded-2xl border border-border bg-background",` inside `cn(…)` | The card classes kept in a variable or `cn` call, so the element cannot be wrapped in `Card`. Also `BROWSER_CARD_CLASS` (`OnboardingViews.tsx:1799`). |
| Clickable tile | `standalone-plugins/canvas/components/item-share.tsx:1164` `<button type="button" className="flex w-full … rounded-lg border border-border bg-card px-4 py-3 text-left hover:bg-state-hover">` | A whole card that opens something, with its own hover fill and often its own focus ring (`plugins/storage-retention/app.tsx:1816`). Tiles on another fill (`bg-muted/30` in `apps/app/src/views/RootComposeStartingChats.tsx:68`, `bg-surface-raised-solid` in the link `plugins/plugin-api-docs/src/product-map.tsx:186`) are listed by hand. |
| Stretched open button | `plugins/docs/app.tsx:1368` `<button … className="flex min-w-0 flex-1 … after:absolute after:inset-0 after:rounded-lg after:content-['']">` next to an Open in Docs `Button`, in a card with `hover:bg-state-hover` | A card that opens something but also holds its own buttons, so the open button covers the card through `after:` or `absolute inset-0`. Also the task embed (`plugins/tasks/views/embed/index.tsx:255`). |
| Clickable `div` | `plugins/team-chat/app/ThreadsView.tsx:118` `role="button"`, `onKeyDown` for Enter and Space, `cursor-pointer … shadow-card … hover:shadow-card-hover` | A clickable card built from a `div` with `tabIndex={0}`. The rule skips `cursor-pointer` lines, so it is listed by hand. |
| Plugin CSS card | `standalone-plugins/state-machines/src/styles/chrome.css:394` `.stm-card { padding: 16px; border: 1px solid var(--border); border-radius: 12px; background: var(--card); box-shadow: var(--shadow-xs); }` | The same box in a plugin's stylesheet. Also `.stm-triage-card`, `.stm-brief-card`, `.stm-run` (a run card, `chrome.css:466`), `.stm-get-started` (`:675`), `.wd-card`, `.sd-dest-card`, `.stats-surface` (`standalone-plugins/stats/app.css:364`, about 14 surfaces), Storage Retention's worktree `.wt-detail` and `.wt-confirm` (`plugins/storage-retention/src/worktrees/style.css:535`, `:434`), and Sentry's `.sentry-project`, `.sentry-run`, `.sentry-batch-report` and `.sentry-autosolve-card` (`standalone-plugins/sentry/src/ui/style.css:477`, `:561`, `:872`), which open with `:where(.sentry-panel)`. Bordered lists in plugin CSS are the same: `.stm-outline` (`chrome.css:751`), `.stm-edit-list` (`forms.css:255`), `.stm-decision-list` and `.stm-problem-list` (`inspector.css:503`, `:1170`), `.wt-repo` and `.wt-cleanup-list` (`worktrees/style.css:214`, `:473`), `.cnv-project-empty-boards` and `.cnv-project-outline-chats` (`standalone-plugins/canvas/project.css:846`, `:1322`) and `.sentry-issue-list` (`sentry/src/ui/style.css:316`). The second `.sd-marketplace-card` rule (`standalone-plugins/skill-discovery/app.css:1372`) is listed by hand, because the layout rule at `:1320` opens with the same line. |
| `Card` restyled | `apps/app/src/components/settings/MachinesSettingsSection.tsx:645` `<Card variant="default" … className="overflow-hidden rounded-xl">` and `:1508` | The shared card with its radius overridden to 12 px. Also `:1554`, and a shared panel given its own frame through `className`: `<ResourceDetailPanel surface="flat" className="rounded-md border border-border bg-background">` (`plugins/automations/detail-view.tsx:784`). |
| Shared-ui repeats | `packages/shared-ui/src/components/ui/status-row.tsx:167` `"overflow-hidden rounded-2xl border border-border bg-card shadow-card"` | Shared components that spell out the card classes instead of calling `cardVariants`. Also `resource/row.tsx:422`, `resource/collection.tsx:350`, `resource/detail-shell.tsx:51`. |
| Sunken well | `standalone-plugins/glance/components/loop.tsx:269` `"mt-3 rounded-xl border border-border bg-surface-recessed p-3"` | A quiet box inside a page. Listed by hand: the same classes also draw notices, code blocks and text fields, so no rule is precise enough. Also the inline preview frames in `plugins/browser-automation/app.tsx:319` and `plugins/workflows/src/app.tsx:1038`, wells on a faded fill (`bg-muted/30` in `AddPluginDialog.tsx:223`, `bg-muted/40` in `plugins/storage-retention/app.tsx:1010`, `bg-surface-recessed/50` in `plugins/connect/app.tsx:615`), wells with no border (`plugins/team-chat/app/ThreadsView.tsx:192`, `standalone-plugins/glance/components/companion.tsx:64`), and read-only value frames that hold a value and its Copy button (`plugins/connect/app.tsx:375`). In plugin CSS, `.stm-guard-group`, `.stm-patch-list`, `.stm-tips` (`standalone-plugins/state-machines/src/styles/inspector.css:1304`, `:783`, `:1260`), `.stm-add-form` (`forms.css:308`), `.wd-snooze` (`standalone-plugins/workdesk/app.css:666`) and `.sd-editor` (`standalone-plugins/skill-discovery/app.css:630`) are found by the `plugin-css-wells` rule. |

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
| `rounded-md`, `rounded-lg`, `rounded-xl`, `rounded-2xl`, `rounded-[…]` | Drop. Card is 16 px everywhere, as DESIGN.md gives raised cards, so 8 and 12 px copies such as the Tasks board's `TaskCard` (`plugins/tasks/views/board/index.tsx:411`) grow to 16 px. The Work board's slips and the 12 px ground they stand on (`plugins/tasks/views/work/slip.tsx:469`, `:34`) are their own part in DESIGN.md (Navigation) and do not move. |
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
| `bg-surface-recessed` with a border, or a faded grey well (`bg-muted/30`, `bg-muted/40`, `bg-surface-recessed/50`, `/55`) | `variant="recessed"`. It has no border: see [Open questions](#open-questions) before dropping one. |
| A border and no fill | `variant="flat"`. The fill becomes `--card`, which is the page's own canvas, so only the radius changes. |

### Padded box

```tsx
// Before: plugins/team-chat/app/SlackImportView.tsx:1042
<div className="space-y-4 rounded-xl border border-border bg-card p-5">

// After (no shadow before, so flat)
<Card variant="flat" className="space-y-4 p-5">
```

With a shadow before, leave `variant` out (`default`). Keep the inner markup. Use `CardHeader`, `CardTitle`, `CardDescription`, `CardContent` and `CardFooter` (20 px padding each) only when the box already has a title, a description and buttons laid out that way; do not rewrite a working inner layout only to use them.

### Box with no fill

```tsx
// Before: apps/app/src/components/onboarding/OnboardingViews.tsx:1444
<div className="mt-3 rounded-md border border-border p-3">

// After
<Card variant="flat" className="mt-3 p-3">
```

A list or a `fieldset` keeps its element with `asChild`: `standalone-plugins/report-bug/app.tsx:1176` becomes `<Card asChild variant="flat" className="divide-y divide-border"><ul>`. Where the rows draw their own `border-b border-border-seam` (`standalone-plugins/workspace-github/app.tsx:1269`), put `divide-y divide-border` on the card and drop the rows' borders.

### Bordered list

```tsx
// Before: plugins/automations/workflow-panel.tsx:1104
<ul className="divide-y divide-border-seam overflow-hidden rounded-xl border border-border bg-card shadow-card">

// After
<Card asChild className="divide-y divide-border overflow-hidden">
  <ul>
```

`asChild` keeps the `ul`. When every row opens a thing (a page, a detail view) and the list can grow, it is a resource list: use `ResourceListPanel` and `ResourceRow` from [Resource list](../components/resource-list.md) instead, which draw the same card.

The rows of that list are buttons that each open a copy page (`workflow-panel.tsx:1107`), so the list and its rows move together:

```tsx
// Before: plugins/automations/workflow-panel.tsx:1104 and :1107
<ul className="divide-y divide-border-seam overflow-hidden rounded-xl border border-border bg-card shadow-card">
  {copies.map((item) => (
    <li key={item.importId}>
      <button
        type="button"
        className="flex w-full items-center gap-3 px-4 py-3 text-left outline-none hover:bg-state-hover focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring/60"
        onClick={() => navigate.toPluginPanel("automations", { subPath: `copies/${item.projectId}/${item.importId}` })}
      >
        {/* 36 px icon tile, title, trigger summary, StatusPill, chevron */}
      </button>
    </li>
  ))}
</ul>

// After
import { ResourceListPanel, ResourceRow, ResourceRowDetailChevron } from "@/components/ui/resource-list";

<ResourceListPanel>
  {copies.map((item) => (
    <ResourceRow
      key={item.importId}
      leading={<Icon name="Workflow" className="size-4 text-muted-foreground" aria-hidden />}
      title={item.package.title}
      description={triggerSummary(item.package.trigger)}
      state={<StatusPill {...copyStatus(item)} />}
      trailingVisual={<ResourceRowDetailChevron />}
      openLabel={`Open ${item.package.title}`}
      onOpen={() => navigate.toPluginPanel("automations", { subPath: `copies/${item.projectId}/${item.importId}` })}
    />
  ))}
</ResourceListPanel>
```

`ResourceRow` draws the row's hover, its focus ring and its open button, so drop the row's own `hover:bg-state-hover` and outline classes. The 36 px icon tile becomes a 24 px `leading` icon. A row that has nothing to open yet (a Pursue run with no chat, `standalone-plugins/pursue/plan-runs.tsx:137`) stays a plain row inside the same panel.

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
- A `div` with `role="button"`, `tabIndex` and an Enter/Space `onKeyDown` (`ThreadsView.tsx:118`): make it a `<button type="button" className="text-left">` inside `Card asChild variant="interactive"`, then delete `role`, `tabIndex` and the key handler.
- A card that holds its own buttons cannot be one big button (a button inside a button). Keep it a static `Card` with a stretched open button under the content (`absolute inset-0` with `FOCUS_RING_CLASS`) and the actions above it in `relative` spans, as `ResourceBrowseCard` does (`packages/shared-ui/src/components/ui/resource/collection.tsx:364`). For a grid of things that open, use `ResourceBrowseCard` itself.
- A `disabled` button card keeps the hover lift (see the Card page's open questions). Keep the site's own `disabled:opacity-*` until Card has a disabled look.
- A tile with a selected look (`bg-surface-selected` on `plugins/plugin-api-docs/src/product-map.tsx:186`) waits: Card has no selected look (see [Open questions](#open-questions)).

### Stretched open button

A card that opens something and also holds its own buttons sometimes makes its title the open button and stretches the hit area over the card with `after:absolute after:inset-0`. Rebuild it as the stretched open button of the recipe above: an empty `absolute inset-0` button first, the content in a `pointer-events-none` span, the other buttons `relative` on top.

```tsx
// Before: plugins/docs/app.tsx:1367
<div className="relative my-3 flex h-11 select-none items-center gap-1 rounded-lg border border-border bg-card px-2 shadow-sm transition-colors hover:bg-state-hover">
  <button
    type="button"
    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-left after:absolute after:inset-0 after:rounded-lg after:content-[''] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    onClick={openPreview}
  >
    {/* file icon tile and title */}
  </button>
  <Button className="relative size-8 shrink-0" size="icon" variant="ghost" aria-label="Open in Docs" onClick={openInDocs}>…</Button>
</div>

// After
<Card className="relative my-3 flex h-11 select-none items-center gap-1 px-2">
  <button
    type="button"
    aria-label={document.title}
    className={cn("absolute inset-0 cursor-pointer rounded-2xl", FOCUS_RING_CLASS)}
    onClick={openPreview}
  />
  <span className="pointer-events-none relative flex min-w-0 flex-1 items-center gap-2 px-1 py-1">
    {/* file icon tile and title */}
  </span>
  <Button className="relative size-8 shrink-0" size="icon" variant="ghost" aria-label="Open in Docs" onClick={openInDocs}>…</Button>
</Card>
```

- `FOCUS_RING_CLASS` comes from `@/components/ui/focus-ring` in a plugin and `@omnyo/shared-ui/focus-ring` elsewhere.
- The card's own `hover:bg-state-hover` goes: a static `Card` has no hover. For a grid of such cards, `ResourceBrowseCard` keeps one.
- The task embed (`plugins/tasks/views/embed/index.tsx:255`, inside `CardShell interactive`) moves the same way, with `OpenInTasksButton` as the `relative` button.
- A card that already has the empty `absolute inset-0` button (`plugins/docs/app.tsx:1316`, `plugins/push-notifications/chat-notices.tsx:352`) keeps it; see [Leave alone](#leave-alone).

### Plugin CSS card

```tsx
// Before: standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx:498
<section className="stm-brief-card" aria-label="Root cause">

// After
<Card asChild variant="flat" className="flex flex-col gap-2.5 px-4 py-3.5">
  <section aria-label="Root cause">
```

Move the layout part of the CSS rule (`display`, `gap`, `padding`) into Tailwind classes, then delete the surface part (`border`, `border-radius`, `background`, `box-shadow`). Delete the whole rule once nothing else uses it. `.stm-run--ended` (a hairline border and no shadow on a finished run) becomes `variant="flat"` on that card. `.stm-guard-group` and `.stm-patch-list` are bordered wells on `--surface-recessed`: `variant="recessed"`, see [Sunken well](#sunken-well). Modifiers such as `.stm-triage-card--warning` (a coloured top border) have no Card equivalent: keep that one line in the plugin CSS on the card's class (see [Open questions](#open-questions)). `.wd-card` draws a 3 px priority rail in `::before`; keep the rail as a child element of the card. Sentry's rules open with `:where(.sentry-panel)`; keep that scope on the layout that stays. `.sentry-autosolve-card` shares its rule with the `details.sentry-webhook-card` that [Section headers](section-headers.md) owns: split the selector first, then move only the article (`view.tsx:695`). Bordered lists in plugin CSS (`.stm-edit-list`, `.stm-decision-list`, `.stm-problem-list`, `.wt-cleanup-list`, `.sentry-issue-list`) take `Card asChild variant="flat"` on their list element with `className="divide-y divide-border overflow-hidden"`, and the `+` rules that draw their dividers (`.stm-edit-item + .stm-edit-item`, `.sentry-issue + .sentry-issue`) go.

### `Card` restyled

`MachinesSettingsSection.tsx:645`, `:1508` and `:1554` pass `rounded-xl`. Drop it: [Card](../components/card.md#rules) is 16 px everywhere.

A shared panel that is given a frame by hand goes the same way:

```tsx
// Before: plugins/automations/detail-view.tsx:784
<ResourceDetailPanel surface="flat" className="rounded-md border border-border bg-background">

// After: surface="flat" draws no frame and is only an overflow-hidden div
<Card variant="flat" className="overflow-hidden">
```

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

A well on a faded grey fill moves the same way: `apps/app/src/components/plugin/management/AddPluginDialog.tsx:223` `<div className="space-y-1.5 rounded-md border border-border bg-muted/30 px-3 py-2">` becomes `<Card variant="recessed" className="space-y-1.5 px-3 py-2">`. A read-only value frame, a value with its Copy button (`plugins/connect/app.tsx:375`), is a well too: `<Card variant="recessed" className="flex max-w-xl items-center gap-1 py-1 pl-3.5 pr-1">`. In plugin CSS, `.sd-editor`, `.stm-tips`, `.stm-add-form` and `.wd-snooze` become `variant="recessed"` with their padding as Tailwind classes (`p-2.5`, `px-3.5 py-3`, `p-3`, `p-2.5`).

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
| Decision view panes on `bg-surface-raised` with `border-(--material-line)` (`apps/app/src/components/thread/decision-view/DecisionContextPane.tsx:99`, `DecisionCodeAndDiff.tsx:143`) | Card has no raised-tint fill, and the rule does not match them. See [Open questions](#open-questions). Four other raised boxes are listed by hand and wait for that answer. |
| `plugins/plugin-api-docs/src/wireframes.tsx`, `apps/app/src/components/showcase-hero/*`, `apps/app/src/views/mobile-home-story-fixtures.tsx` | Drawings of the product and story fixtures. The orbit chips (`ShowcaseHeroCarousel.tsx:290`) are listed by hand as left alone. `ShowcaseExampleCard` (`ShowcaseArchetypeCards.tsx:28`) is not a drawing: the plugin Browse tab renders it, so it is listed by hand as a clickable tile to move. |
| `.cnv-node`, `.cnv-project-chat-card`, `.cnv-load-card` (`standalone-plugins/canvas`), and the island heads, island labels, overview groups, section titles and items and offscreen attention pills (`.cnv-island-head`, `.cnv-island-label`, `.cnv-overview-*`, `.cnv-project-attention`) | Objects on the canvas: absolutely placed pills and floating panels, not page cards. Their place and size come from the camera, so their geometry is the drawing. The `canvas-objects` and `canvas-object-css` rules list them as left alone. |
| `.cg-list-item[data-project-block]::after` and its top and end pieces (`standalone-plugins/chat-groups/app.css:61`, `:76`, `:85`) | One frame drawn across absolutely placed virtual rows, so there is no element to wrap in `Card`. Listed as left alone. |
| Empty `absolute inset-0` open buttons under a card's content (`plugins/docs/app.tsx:1316`, `plugins/push-notifications/chat-notices.tsx:352`) | Already the recipe's [stretched open button](#stretched-open-button). Their rings are [Focus rings](focus-rings.md)'. Listed as left alone. |
| `.ctf-card` (`standalone-plugins/chat-topics/app.css:1654`), the shared `.sd-marketplace-heading, .sd-marketplace-card` rule (`skill-discovery/app.css:1320`) | Layout only: no border, fill or radius. The second `.sd-marketplace-card` rule (`:1372`) draws the frame and is listed by hand. |
| `.sd-source-card`, `.stm-choice-card` | Selectable cards with a checkbox or radio. [Option cards](option-cards.md). |
| `.chime-card` (`standalone-plugins/chime/app.css:7`) | A divided settings group with no frame. [Settings sections](settings-sections.md). |
| Frames around data tables (`apps/app/src/components/tools/PluginCapabilities.tsx:696`, `plugin-detail-table.tsx:21`, `plugins/storage-retention/app.tsx:2364`) | The frame line is counted here and becomes `Card variant="flat" className="overflow-hidden"`. The `<table>` inside belongs to [Data tables](data-tables.md). |
| `.stm-table-frame` (`standalone-plugins/state-machines/src/styles/base.css:339`) | The frame of a list drawn as a table. [Data tables](data-tables.md) moves it to `ResourceListPanel`, which draws its own card. |
| `.stm-authority` (`inspector.css:541`), `.stm-cause` (`attention.css:67`), `.stm-now` (`inspector.css:831`, tinted per tone) | Status-tinted boxes. [Notices](notices.md) and [Status fills](status-fills.md). |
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
      "pattern": "^(?::where\\(\\.sentry-panel\\) )?(?::is\\()?\\.(?:sd-dest-card|stm-card|stm-triage-card|stm-brief-card|stm-run|stm-get-started|stm-outline|stm-edit-list|stm-decision-list|stm-problem-list|wd-card|wt-detail|wt-confirm|wt-repo|wt-cleanup-list|cnv-project-empty-boards|cnv-project-outline-chats|stats-surface|sentry-issue-list|sentry-project|sentry-run|sentry-autosolve-card)\\s*[,{]",
      "flags": "",
      "unless": "\\s>\\s",
      "fileTypes": ["css"],
      "paths": ["standalone-plugins", "plugins/storage-retention/src/worktrees"],
      "note": "Card surfaces and bordered lists in plugin CSS, top-level rules only (media-query overrides and child rules are layout). Render Card and delete the border, radius, fill and shadow from the rule. `.sentry-autosolve-card` shares its rule with `details.sentry-webhook-card` (Section headers): split the selector first."
    },
    {
      "id": "plugin-css-wells",
      "pattern": "^\\.(?:stm-guard-group|stm-patch-list|stm-tips|stm-add-form|sd-editor|wd-snooze)\\s*[,{]",
      "flags": "",
      "fileTypes": ["css"],
      "paths": ["standalone-plugins"],
      "note": "Wells on a recessed fill in plugin CSS (`--surface-recessed`, or Skill Discovery's `--sd-side`). Card variant=\"recessed\"; recessed has no border (see Open questions)."
    },
    {
      "id": "canvas-objects",
      "tag": "button|div",
      "pattern": "className=\"cnv-(?:island-head|island-label|overview-(?:group|section-title|item)|project-attention|project-chat-card)\"",
      "paths": ["standalone-plugins/canvas/components"],
      "leave": true,
      "note": "Objects drawn on the Canvas board and its overview map: island heads (drag and select handles), island labels, overview groups, section titles and items, and the chat pills with their offscreen attention form. Each is placed by camera or world geometry (`rectStyle`, `translate3d`, `left`/`top` from the viewport) and sized with the zoom, so its geometry is the drawing, not a page card."
    },
    {
      "id": "canvas-object-css",
      "pattern": "^\\.cnv-overview-(?:module|item)\\s*[,{]",
      "flags": "",
      "fileTypes": ["css"],
      "paths": ["standalone-plugins/canvas"],
      "leave": true,
      "note": "`.cnv-overview-module` and `.cnv-overview-item`: bordered 12 px boxes on `--card`, `position: absolute` on the overview map with zoom-scaled labels. The same case as `.cnv-node` and `.cnv-load-card`."
    },
    {
      "id": "chat-groups-project-frame",
      "pattern": "^\\.cg-list-item\\[data-(?:project-block|kind=\"project\"|project-end)\\]::after\\s*\\{",
      "flags": "",
      "fileTypes": ["css"],
      "paths": ["standalone-plugins/chat-groups"],
      "leave": true,
      "note": "One bordered, rounded, muted frame around a project's chats, drawn in `::after` across absolutely placed virtual list rows (top, middle and end pieces). There is no single element to wrap in Card. The fill is counted by Surface fills."
    }
  ],
  "sites": [
    {
      "file": "plugins/team-chat/app/ThreadsView.tsx",
      "symbol": "thread card (div role=button)",
      "lines": [118],
      "note": "Card asChild variant=\"interactive\" around a button; drop role, tabIndex, onKeyDown and the hover classes."
    },
    {
      "file": "plugins/team-chat/app/ThreadsView.tsx",
      "symbol": "latest reply preview (p)",
      "lines": [192],
      "note": "Card asChild variant=\"recessed\" className=\"mt-2 px-2.5 py-1.5 text-xs text-muted-foreground\" around the p. It sits inside the thread card, which draws the edge."
    },
    {
      "file": "apps/app/src/views/RootComposeStartingChats.tsx",
      "symbol": "starting chat tile (button)",
      "lines": [68],
      "note": "Clickable tile. Card asChild variant=\"interactive\" around the button inside ContextMenuTrigger asChild; drop rounded-xl, border, bg-muted/30 and hover:bg-state-hover. Keep omnyo-queue-row-enter. The spinning Loading glyph is Status marks'."
    },
    {
      "file": "plugins/automations/workflow-panel.tsx",
      "symbol": "workflow copy rows (button)",
      "lines": [1107],
      "note": "Every row opens a copy page, so the list at :1104 and its rows become ResourceListPanel with a ResourceRow each (leading icon, title, description = trigger summary, state = StatusPill, onOpen navigates). Drop the row's own hover fill and outline ring."
    },
    {
      "file": "standalone-plugins/pursue/plan-runs.tsx",
      "symbol": "RunRow (button)",
      "lines": [142],
      "note": "Every clickable row opens the run's chat: ResourceListPanel around the list at :168 and a ResourceRow per run (onOpen opens the chat; the Open run chip becomes the row's trailing visual). Drop the row's hover fill and ring. A run with no chat yet has nothing to open; keep it as a plain row in the same panel."
    },
    {
      "file": "plugins/docs/app.tsx",
      "symbol": "HTML document card open button",
      "lines": [1399],
      "note": "Clickable tile with its own button (Open in Docs). The card at :1367 becomes a static Card and this button becomes the recipe's stretched open button (absolute inset-0, FOCUS_RING_CLASS) under the icon and title, which move into a pointer-events-none span."
    },
    {
      "file": "plugins/tasks/views/embed/index.tsx",
      "symbol": "task embed open button",
      "lines": [255],
      "note": "Same as the Docs HTML card: CardShell becomes a static Card, OpenInTasksButton stays relative above, and this content-wrapping after:inset-0 button becomes the stretched open button (absolute inset-0, FOCUS_RING_CLASS) under a pointer-events-none span with the status, key, title and badges."
    },
    {
      "file": "plugins/plugin-api-docs/src/product-map.tsx",
      "symbol": "PlatformCard (a)",
      "lines": [186],
      "note": "Clickable tile link: Card asChild variant=\"interactive\" around <a className=\"flex h-full items-center gap-3 px-4 py-4\">; drop rounded-lg, border, the fills, hover and FOCUS_RING_CLASS. Waits for the open question on a selected look (bg-surface-selected)."
    },
    {
      "file": "apps/app/src/components/promptbox/banner/ThreadGoalCard.tsx",
      "symbol": "goal objective well (p)",
      "lines": [177],
      "note": "Sunken well. Card asChild variant=\"recessed\" className=\"mx-3.5 max-h-36 overflow-y-auto whitespace-pre-wrap px-3 py-2 text-sm leading-relaxed\" around the p."
    },
    {
      "file": "apps/app/src/components/thread/ThreadInboxReason.tsx",
      "symbol": "Waiting on frame",
      "lines": [862],
      "note": "Frame around a SectionHeader and a StatusList, on bg-surface-raised-solid. Card variant=\"flat\" className=\"overflow-hidden\" once the open question on raised tints is answered."
    },
    {
      "file": "apps/app/src/components/thread/timeline/TimelineFileDiffBlock.tsx",
      "symbol": "plain-diff frame (TimelineDetailScroll)",
      "lines": [151],
      "note": "The plain-diff branch frames EventCodeBlock on bg-surface-raised; its sibling at :132 (bg-background) is counted by the rule. Same classes as :132 (cardVariants({ variant: \"flat\" }) in className) once the open question on raised tints is answered."
    },
    {
      "file": "apps/app/src/views/NeedsYouPage.tsx",
      "symbol": "divided list (ul)",
      "lines": [407],
      "note": "Bordered list with no fill. Card asChild variant=\"flat\" className=\"divide-y divide-border overflow-hidden\" around the ul."
    },
    {
      "file": "apps/app/src/components/plugin/management/AddPluginDialog.tsx",
      "symbol": "provenance and plugin summary wells",
      "lines": [223, 338],
      "note": "Sunken wells on bg-muted/30. Card variant=\"recessed\" className=\"space-y-1.5 px-3 py-2\"."
    },
    {
      "file": "apps/app/src/components/promptbox/MicrophonePreferences.tsx",
      "symbol": "live microphone preview well",
      "lines": [80],
      "note": "Sunken well on bg-muted/30. Card variant=\"recessed\" className=\"space-y-2 p-3\"."
    },
    {
      "file": "apps/app/src/components/settings/MobileAppSection.tsx",
      "symbol": "QR pairing well",
      "lines": [123],
      "note": "Sunken well on bg-surface-recessed/50. Card variant=\"recessed\" className=\"flex flex-col gap-3 p-3 sm:flex-row sm:items-start\"."
    },
    {
      "file": "apps/app/src/components/onboarding/OnboardingViews.tsx",
      "symbol": "sign-in guide well; Sentry, Connect and team Connect setup frames",
      "lines": [702, 1444, 1588, 1732],
      "note": "702 is the AgentSignInGuide well: Card variant=\"recessed\" className=\"mt-3 overflow-hidden\". 1444, 1588 and 1732 frame the Sentry, Connect and team Connect setups with no fill: Card variant=\"flat\" className=\"mt-3 p-3\"."
    },
    {
      "file": "apps/app/src/components/settings/MarketplacesSettingsSection.tsx",
      "symbol": "marketplace rows (li)",
      "lines": [267],
      "note": "Padded box with no fill, one per marketplace, with a context menu. Card asChild variant=\"flat\" className=\"flex items-start gap-3 p-3\" around the li."
    },
    {
      "file": "apps/app/src/components/dialogs/RemotePathBrowser.tsx",
      "symbol": "folder browser frame",
      "lines": [496],
      "note": "Frame around the toolbar and folder list, no fill. Card variant=\"flat\" className=\"min-w-0 overflow-hidden\"."
    },
    {
      "file": "apps/app/src/components/onboarding/OnboardingSpotlightStep.tsx",
      "symbol": "exclude-folder list frame",
      "lines": [183],
      "note": "Scrolling frame around checkbox rows. Card variant=\"flat\" className=\"max-h-60 overflow-y-auto\"."
    },
    {
      "file": "apps/app/src/components/project/ProjectRepositories.tsx",
      "symbol": "repository fieldset, member article",
      "lines": [295, 415],
      "note": "Padded boxes with no fill. Card asChild variant=\"flat\" className=\"grid min-w-0 gap-2 p-3\" around the fieldset and the article."
    },
    {
      "file": "apps/app/src/components/git-diff/DiffReview.tsx",
      "symbol": "Diff review section",
      "lines": [584],
      "note": "Frame around content with its own scroll. Card asChild variant=\"flat\" className=\"mx-4 mb-2 max-h-[50%] shrink-0 overflow-y-auto text-xs [overflow-wrap:anywhere]\" around the section."
    },
    {
      "file": "plugins/storage-retention/app.tsx",
      "symbol": "cleanup suggestion box",
      "lines": [1010],
      "note": "Sunken well on bg-muted/40. Card variant=\"recessed\" className=\"space-y-3 px-4 py-3\"."
    },
    {
      "file": "plugins/connect/app.tsx",
      "symbol": "UrlHero and pairing-code frames; pairing and device-code wells",
      "lines": [375, 615, 634, 1290],
      "note": "All on a recessed fill with a border: Card variant=\"recessed\". 375 and 634 are read-only value frames around a value and its Copy button; keep \"flex max-w-xl items-center gap-1 py-1 pl-3.5 pr-1\" (max-w-xs at 634). 615 and 1290 are the pairing and device-code wells; keep their layout and px-3 py-3. Copy buttons owns only the buttons inside."
    },
    {
      "file": "plugins/side-chat/app.tsx",
      "symbol": "Replying to quote (figure)",
      "lines": [223],
      "note": "Sunken well. Card asChild variant=\"recessed\" className=\"mx-1 mb-3 flex max-w-full flex-col gap-1.5 px-2.5 pt-2 pb-2\" around the figure."
    },
    {
      "file": "plugins/automations/workflow-setup.tsx",
      "symbol": "product facts text (p)",
      "lines": [856],
      "note": "Sunken well. Card asChild variant=\"recessed\" className=\"whitespace-pre-wrap break-words px-3 py-2.5 text-sm\" around the p."
    },
    {
      "file": "plugins/provider-codex/app.tsx",
      "symbol": "tool-permission detail box",
      "lines": [151],
      "note": "Padded box on bg-surface-raised (tool name, description and an args dl, which Key and value rows owns). Card variant=\"flat\" className=\"min-w-0 space-y-2 px-2.5 py-2 text-xs\" once the open question on raised tints is answered."
    },
    {
      "file": "plugins/git/PullRequestCard.tsx",
      "symbol": "pull request card body",
      "lines": [175],
      "note": "Raised padded box on bg-surface-raised with shadow-card. Card className=\"flex min-w-0 items-start gap-2.5 px-2.5 py-2.5\" once the open question on raised tints is answered. Icon tiles owns the tile inside (176)."
    },
    {
      "file": "plugins/automations/detail-view.tsx",
      "symbol": "prompt editor form, read-only prompt shell, script panel (ResourceDetailPanel)",
      "lines": [664, 754, 784],
      "note": "664: a framed form that does not float, with shadow-lift; Card asChild className=\"overflow-hidden\" around the form. 754: Card variant=\"recessed\" className=\"overflow-hidden\" (bg-surface-recessed/55 today). 784: ResourceDetailPanel surface=\"flat\" restyled with className; it is only an overflow-hidden div, so render Card variant=\"flat\" className=\"overflow-hidden\" instead."
    },
    {
      "file": "standalone-plugins/glance/components/card.tsx",
      "symbol": "Last reported well (section)",
      "lines": [935],
      "note": "Card asChild variant=\"recessed\" className=\"space-y-0.5 px-2.5 py-2 text-xs text-muted-foreground\" around the section. Section headers owns the h3 inside."
    },
    {
      "file": "standalone-plugins/glance/components/companion.tsx",
      "symbol": "ready-to-archive strip",
      "lines": [64],
      "note": "Sunken well. Card variant=\"recessed\" role=\"group\" className={`flex flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1 text-xs ${className}`}."
    },
    {
      "file": "standalone-plugins/glance/components/page.tsx",
      "symbol": "visual deliverables strip",
      "lines": [306],
      "note": "A strip glued under the clickable card at :231 with border-x border-b. Move both together: one Card holds the card's open link and the strip, so the frame is drawn once."
    },
    {
      "file": "standalone-plugins/workspace-github/components/inspector.tsx",
      "symbol": "ReviewThreadEntry (li)",
      "lines": [685],
      "note": "Frame around a path header, a diff hunk and comments, no fill. Card asChild variant=\"flat\" className=\"overflow-hidden\" around the li."
    },
    {
      "file": "standalone-plugins/workspace-github/app.tsx",
      "symbol": "pull requests to link (ul)",
      "lines": [1269],
      "note": "Bordered list with no fill; rows split by border-b. Card asChild variant=\"flat\" className=\"divide-y divide-border overflow-hidden\" around the ul, and drop the rows' border-b."
    },
    {
      "file": "standalone-plugins/workspace-github/components/bulk-merge.tsx",
      "symbol": "Pull requests to merge (ul)",
      "lines": [306],
      "note": "Bordered list with no fill. Card asChild variant=\"flat\" className=\"max-h-80 divide-y divide-border overflow-y-auto\" around the ul, and drop the rows' border-b."
    },
    {
      "file": "standalone-plugins/workspace-github/components/investigation-entry.tsx",
      "symbol": "investigation box (section)",
      "lines": [111],
      "note": "Padded box with no fill. Card asChild variant=\"flat\" className=\"space-y-2 p-3\" around the section."
    },
    {
      "file": "standalone-plugins/report-bug/app.tsx",
      "symbol": "recent reports list (ul)",
      "lines": [1176],
      "note": "Bordered list with no fill. Card asChild variant=\"flat\" className=\"divide-y divide-border\" around the ul."
    },
    {
      "file": "standalone-plugins/smart-queues/app.tsx",
      "symbol": "route jobs list (ul)",
      "lines": [46],
      "note": "Bordered list with no fill. Card asChild variant=\"flat\" className=\"divide-y divide-border px-4\" around the ul."
    },
    {
      "file": "standalone-plugins/skill-discovery/app.css",
      "symbol": ".sd-marketplace-card frame rule",
      "lines": [1372],
      "note": "The second .sd-marketplace-card rule draws a 1 px --sd-line border, an 8 px radius and 16 px padding (marketplace-page.tsx:96). Card variant=\"flat\" className=\"p-4\"; the layout rule at :1320 stays. Listed by hand because both rules open with the same line."
    },
    {
      "file": "apps/app/src/components/showcase-hero/ShowcaseArchetypeCards.tsx",
      "symbol": "ShowcaseExampleCard (button)",
      "lines": [28],
      "note": "Clickable tile in live UI, not a drawing: the plugin Browse tab renders it through BrowseArchetypeCards (\"Start from an example\", \"Explore plugin capabilities\"). Card asChild variant=\"interactive\" around the button (inside TooltipTrigger asChild when it has a tooltip), className=\"group flex flex-col items-start gap-1.5 p-3 text-left\"; drop rounded-lg, border, bg-background, cursor-pointer, CONTROL_HOVER_TRANSITION, hover:bg-state-hover and the focus-visible classes. Keep the accent icon square inside (accentTint inline styles) as it is."
    },
    {
      "file": "apps/app/src/components/showcase-hero/ShowcaseHeroCarousel.tsx",
      "symbol": "orbit chip (button.omnyo-hero-chip)",
      "lines": [290],
      "leave": true,
      "note": "Decorative chip in the showcase hero drawing: aria-hidden, tabIndex -1, placed by ORBIT_POSITIONS with a drift animation and accent inline styles."
    },
    {
      "file": "plugins/docs/app.tsx",
      "symbol": "Open in tab overlay (button)",
      "lines": [1347],
      "leave": true,
      "note": "Already the recipe's stretched open button: an empty absolute inset-0 button over the clipped document preview in the section card (:1158). Its ring is Focus rings' and its h-20 fade App parts to share's (:1322)."
    },
    {
      "file": "plugins/push-notifications/chat-notices.tsx",
      "symbol": "open chat overlay (button)",
      "lines": [352],
      "leave": true,
      "note": "Already the recipe's stretched open button: an empty absolute inset-0 button under pointer-events-none content, in a notice that holds its own buttons (Dismiss, Open chat, Later, answers). Its inset ring is Focus rings' and its hover fill Surface fills'."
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

**141 matching lines in 72 files** (app 43 · other packages 1 · plugins 56 · standalone plugins 37 · shared-ui 4), plus 48 listed by hand.

### `card-class-strings` — 108 lines in 58 files

A class string with a 8, 12 or 16 px radius, a border and a bg-card or bg-background fill, on a box that does not float. Becomes Card (flat without a shadow, default with one, interactive when clickable) or cardVariants. Skips details, icon tiles, centred empty states, option labels, field containers and file chips.

| File | Lines |
| --- | --- |
| [apps/app/src/components/AppErrorBoundary.tsx](../../../apps/app/src/components/AppErrorBoundary.tsx) | 51 |
| [apps/app/src/components/git-diff/GitDiffCard.tsx](../../../apps/app/src/components/git-diff/GitDiffCard.tsx) | 80 |
| [apps/app/src/components/onboarding/OnboardingSpotlightStep.tsx](../../../apps/app/src/components/onboarding/OnboardingSpotlightStep.tsx) | 212 |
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
| [apps/app/src/components/sidebar/AppSidebar.tsx](../../../apps/app/src/components/sidebar/AppSidebar.tsx) | 323 |
| [apps/app/src/components/sidebar/AppSidebar.tsx](../../../apps/app/src/components/sidebar/AppSidebar.tsx) | 323 |
| [apps/app/src/components/sidebar/AppSidebar.tsx](../../../apps/app/src/components/sidebar/AppSidebar.tsx) | 323 |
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
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 1189, 1398 |
| [plugins/inline-vis/app.tsx](../../../plugins/inline-vis/app.tsx) | 163 |
| [plugins/memory/app.tsx](../../../plugins/memory/app.tsx) | 207 |
| [plugins/provider-acp-next/app.tsx](../../../plugins/provider-acp-next/app.tsx) | 296 |
| [plugins/provider-usage/settings.tsx](../../../plugins/provider-usage/settings.tsx) | 413 |
| [plugins/push-notifications/device-settings.tsx](../../../plugins/push-notifications/device-settings.tsx) | 70 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 962, 1125, 1174, 1454, 1702, 1816, 1845, 2364, 2814 |
| [plugins/storage-retention/managed-panel.tsx](../../../plugins/storage-retention/managed-panel.tsx) | 352, 554 |
| [plugins/storage-retention/src/worktrees/git-retention-panel.tsx](../../../plugins/storage-retention/src/worktrees/git-retention-panel.tsx) | 240 |
| [plugins/tasks/views/board/index.tsx](../../../plugins/tasks/views/board/index.tsx) | 411 |
| [plugins/tasks/views/detail/index.tsx](../../../plugins/tasks/views/detail/index.tsx) | 599 |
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
| [standalone-plugins/tidy/app.tsx](../../../standalone-plugins/tidy/app.tsx) | 332 |

### `shared-ui-card-repeats` — 4 lines in 4 files

Shared components that spell out the card classes. Call cardVariants instead.

| File | Lines |
| --- | --- |
| [packages/shared-ui/src/components/ui/resource/collection.tsx](../../../packages/shared-ui/src/components/ui/resource/collection.tsx) | 350 |
| [packages/shared-ui/src/components/ui/resource/detail-shell.tsx](../../../packages/shared-ui/src/components/ui/resource/detail-shell.tsx) | 51 |
| [packages/shared-ui/src/components/ui/resource/row.tsx](../../../packages/shared-ui/src/components/ui/resource/row.tsx) | 422 |
| [packages/shared-ui/src/components/ui/status-row.tsx](../../../packages/shared-ui/src/components/ui/status-row.tsx) | 167 |

### `plugin-css-cards` — 23 lines in 10 files

Card surfaces and bordered lists in plugin CSS, top-level rules only (media-query overrides and child rules are layout). Render Card and delete the border, radius, fill and shadow from the rule. `.sentry-autosolve-card` shares its rule with `details.sentry-webhook-card` (Section headers): split the selector first.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 214, 434, 473, 535 |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 846, 1322 |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 316, 477, 561, 872 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 817 |
| [standalone-plugins/state-machines/src/styles/chrome.css](../../../standalone-plugins/state-machines/src/styles/chrome.css) | 394, 466, 675, 751 |
| [standalone-plugins/state-machines/src/styles/forms.css](../../../standalone-plugins/state-machines/src/styles/forms.css) | 255 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 503, 1000, 1170 |
| [standalone-plugins/state-machines/src/styles/overview.css](../../../standalone-plugins/state-machines/src/styles/overview.css) | 37, 333 |
| [standalone-plugins/stats/app.css](../../../standalone-plugins/stats/app.css) | 364 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 279 |

### `plugin-css-wells` — 6 lines in 4 files

Wells on a recessed fill in plugin CSS (`--surface-recessed`, or Skill Discovery's `--sd-side`). Card variant="recessed"; recessed has no border (see Open questions).

| File | Lines |
| --- | --- |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 630 |
| [standalone-plugins/state-machines/src/styles/forms.css](../../../standalone-plugins/state-machines/src/styles/forms.css) | 308 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 783, 1260, 1304 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 666 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [plugins/team-chat/app/ThreadsView.tsx](../../../plugins/team-chat/app/ThreadsView.tsx) | `thread card (div role=button)`, lines 118 | Card asChild variant="interactive" around a button; drop role, tabIndex, onKeyDown and the hover classes. |
| [plugins/team-chat/app/ThreadsView.tsx](../../../plugins/team-chat/app/ThreadsView.tsx) | `latest reply preview (p)`, lines 192 | Card asChild variant="recessed" className="mt-2 px-2.5 py-1.5 text-xs text-muted-foreground" around the p. It sits inside the thread card, which draws the edge. |
| [apps/app/src/views/RootComposeStartingChats.tsx](../../../apps/app/src/views/RootComposeStartingChats.tsx) | `starting chat tile (button)`, lines 68 | Clickable tile. Card asChild variant="interactive" around the button inside ContextMenuTrigger asChild; drop rounded-xl, border, bg-muted/30 and hover:bg-state-hover. Keep omnyo-queue-row-enter. The spinning Loading glyph is Status marks'. |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | `workflow copy rows (button)`, lines 1107 | Every row opens a copy page, so the list at :1104 and its rows become ResourceListPanel with a ResourceRow each (leading icon, title, description = trigger summary, state = StatusPill, onOpen navigates). Drop the row's own hover fill and outline ring. |
| [standalone-plugins/pursue/plan-runs.tsx](../../../standalone-plugins/pursue/plan-runs.tsx) | `RunRow (button)`, lines 142 | Every clickable row opens the run's chat: ResourceListPanel around the list at :168 and a ResourceRow per run (onOpen opens the chat; the Open run chip becomes the row's trailing visual). Drop the row's hover fill and ring. A run with no chat yet has nothing to open; keep it as a plain row in the same panel. |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | `HTML document card open button`, lines 1399 | Clickable tile with its own button (Open in Docs). The card at :1367 becomes a static Card and this button becomes the recipe's stretched open button (absolute inset-0, FOCUS_RING_CLASS) under the icon and title, which move into a pointer-events-none span. |
| [plugins/tasks/views/embed/index.tsx](../../../plugins/tasks/views/embed/index.tsx) | `task embed open button`, lines 255 | Same as the Docs HTML card: CardShell becomes a static Card, OpenInTasksButton stays relative above, and this content-wrapping after:inset-0 button becomes the stretched open button (absolute inset-0, FOCUS_RING_CLASS) under a pointer-events-none span with the status, key, title and badges. |
| [plugins/plugin-api-docs/src/product-map.tsx](../../../plugins/plugin-api-docs/src/product-map.tsx) | `PlatformCard (a)`, lines 186 | Clickable tile link: Card asChild variant="interactive" around <a className="flex h-full items-center gap-3 px-4 py-4">; drop rounded-lg, border, the fills, hover and FOCUS_RING_CLASS. Waits for the open question on a selected look (bg-surface-selected). |
| [apps/app/src/components/promptbox/banner/ThreadGoalCard.tsx](../../../apps/app/src/components/promptbox/banner/ThreadGoalCard.tsx) | `goal objective well (p)`, lines 177 | Sunken well. Card asChild variant="recessed" className="mx-3.5 max-h-36 overflow-y-auto whitespace-pre-wrap px-3 py-2 text-sm leading-relaxed" around the p. |
| [apps/app/src/components/thread/ThreadInboxReason.tsx](../../../apps/app/src/components/thread/ThreadInboxReason.tsx) | `Waiting on frame`, lines 862 | Frame around a SectionHeader and a StatusList, on bg-surface-raised-solid. Card variant="flat" className="overflow-hidden" once the open question on raised tints is answered. |
| [apps/app/src/components/thread/timeline/TimelineFileDiffBlock.tsx](../../../apps/app/src/components/thread/timeline/TimelineFileDiffBlock.tsx) | `plain-diff frame (TimelineDetailScroll)`, lines 151 | The plain-diff branch frames EventCodeBlock on bg-surface-raised; its sibling at :132 (bg-background) is counted by the rule. Same classes as :132 (cardVariants({ variant: "flat" }) in className) once the open question on raised tints is answered. |
| [apps/app/src/views/NeedsYouPage.tsx](../../../apps/app/src/views/NeedsYouPage.tsx) | `divided list (ul)`, lines 407 | Bordered list with no fill. Card asChild variant="flat" className="divide-y divide-border overflow-hidden" around the ul. |
| [apps/app/src/components/plugin/management/AddPluginDialog.tsx](../../../apps/app/src/components/plugin/management/AddPluginDialog.tsx) | `provenance and plugin summary wells`, lines 223, 338 | Sunken wells on bg-muted/30. Card variant="recessed" className="space-y-1.5 px-3 py-2". |
| [apps/app/src/components/promptbox/MicrophonePreferences.tsx](../../../apps/app/src/components/promptbox/MicrophonePreferences.tsx) | `live microphone preview well`, lines 80 | Sunken well on bg-muted/30. Card variant="recessed" className="space-y-2 p-3". |
| [apps/app/src/components/settings/MobileAppSection.tsx](../../../apps/app/src/components/settings/MobileAppSection.tsx) | `QR pairing well`, lines 123 | Sunken well on bg-surface-recessed/50. Card variant="recessed" className="flex flex-col gap-3 p-3 sm:flex-row sm:items-start". |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | `sign-in guide well; Sentry, Connect and team Connect setup frames`, lines 702, 1444, 1588, 1732 | 702 is the AgentSignInGuide well: Card variant="recessed" className="mt-3 overflow-hidden". 1444, 1588 and 1732 frame the Sentry, Connect and team Connect setups with no fill: Card variant="flat" className="mt-3 p-3". |
| [apps/app/src/components/settings/MarketplacesSettingsSection.tsx](../../../apps/app/src/components/settings/MarketplacesSettingsSection.tsx) | `marketplace rows (li)`, lines 267 | Padded box with no fill, one per marketplace, with a context menu. Card asChild variant="flat" className="flex items-start gap-3 p-3" around the li. |
| [apps/app/src/components/dialogs/RemotePathBrowser.tsx](../../../apps/app/src/components/dialogs/RemotePathBrowser.tsx) | `folder browser frame`, lines 496 | Frame around the toolbar and folder list, no fill. Card variant="flat" className="min-w-0 overflow-hidden". |
| [apps/app/src/components/onboarding/OnboardingSpotlightStep.tsx](../../../apps/app/src/components/onboarding/OnboardingSpotlightStep.tsx) | `exclude-folder list frame`, lines 183 | Scrolling frame around checkbox rows. Card variant="flat" className="max-h-60 overflow-y-auto". |
| [apps/app/src/components/project/ProjectRepositories.tsx](../../../apps/app/src/components/project/ProjectRepositories.tsx) | `repository fieldset, member article`, lines 295, 415 | Padded boxes with no fill. Card asChild variant="flat" className="grid min-w-0 gap-2 p-3" around the fieldset and the article. |
| [apps/app/src/components/git-diff/DiffReview.tsx](../../../apps/app/src/components/git-diff/DiffReview.tsx) | `Diff review section`, lines 584 | Frame around content with its own scroll. Card asChild variant="flat" className="mx-4 mb-2 max-h-[50%] shrink-0 overflow-y-auto text-xs [overflow-wrap:anywhere]" around the section. |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | `cleanup suggestion box`, lines 1010 | Sunken well on bg-muted/40. Card variant="recessed" className="space-y-3 px-4 py-3". |
| [plugins/connect/app.tsx](../../../plugins/connect/app.tsx) | `UrlHero and pairing-code frames; pairing and device-code wells`, lines 375, 615, 634, 1290 | All on a recessed fill with a border: Card variant="recessed". 375 and 634 are read-only value frames around a value and its Copy button; keep "flex max-w-xl items-center gap-1 py-1 pl-3.5 pr-1" (max-w-xs at 634). 615 and 1290 are the pairing and device-code wells; keep their layout and px-3 py-3. Copy buttons owns only the buttons inside. |
| [plugins/side-chat/app.tsx](../../../plugins/side-chat/app.tsx) | `Replying to quote (figure)`, lines 223 | Sunken well. Card asChild variant="recessed" className="mx-1 mb-3 flex max-w-full flex-col gap-1.5 px-2.5 pt-2 pb-2" around the figure. |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | `product facts text (p)`, lines 856 | Sunken well. Card asChild variant="recessed" className="whitespace-pre-wrap break-words px-3 py-2.5 text-sm" around the p. |
| [plugins/provider-codex/app.tsx](../../../plugins/provider-codex/app.tsx) | `tool-permission detail box`, lines 151 | Padded box on bg-surface-raised (tool name, description and an args dl, which Key and value rows owns). Card variant="flat" className="min-w-0 space-y-2 px-2.5 py-2 text-xs" once the open question on raised tints is answered. |
| [plugins/git/PullRequestCard.tsx](../../../plugins/git/PullRequestCard.tsx) | `pull request card body`, lines 175 | Raised padded box on bg-surface-raised with shadow-card. Card className="flex min-w-0 items-start gap-2.5 px-2.5 py-2.5" once the open question on raised tints is answered. Icon tiles owns the tile inside (176). |
| [plugins/automations/detail-view.tsx](../../../plugins/automations/detail-view.tsx) | `prompt editor form, read-only prompt shell, script panel (ResourceDetailPanel)`, lines 664, 754, 784 | 664: a framed form that does not float, with shadow-lift; Card asChild className="overflow-hidden" around the form. 754: Card variant="recessed" className="overflow-hidden" (bg-surface-recessed/55 today). 784: ResourceDetailPanel surface="flat" restyled with className; it is only an overflow-hidden div, so render Card variant="flat" className="overflow-hidden" instead. |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | `Last reported well (section)`, lines 935 | Card asChild variant="recessed" className="space-y-0.5 px-2.5 py-2 text-xs text-muted-foreground" around the section. Section headers owns the h3 inside. |
| [standalone-plugins/glance/components/companion.tsx](../../../standalone-plugins/glance/components/companion.tsx) | `ready-to-archive strip`, lines 64 | Sunken well. Card variant="recessed" role="group" className={`flex flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1 text-xs ${className}`}. |
| [standalone-plugins/glance/components/page.tsx](../../../standalone-plugins/glance/components/page.tsx) | `visual deliverables strip`, lines 306 | A strip glued under the clickable card at :231 with border-x border-b. Move both together: one Card holds the card's open link and the strip, so the frame is drawn once. |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | `ReviewThreadEntry (li)`, lines 685 | Frame around a path header, a diff hunk and comments, no fill. Card asChild variant="flat" className="overflow-hidden" around the li. |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | `pull requests to link (ul)`, lines 1269 | Bordered list with no fill; rows split by border-b. Card asChild variant="flat" className="divide-y divide-border overflow-hidden" around the ul, and drop the rows' border-b. |
| [standalone-plugins/workspace-github/components/bulk-merge.tsx](../../../standalone-plugins/workspace-github/components/bulk-merge.tsx) | `Pull requests to merge (ul)`, lines 306 | Bordered list with no fill. Card asChild variant="flat" className="max-h-80 divide-y divide-border overflow-y-auto" around the ul, and drop the rows' border-b. |
| [standalone-plugins/workspace-github/components/investigation-entry.tsx](../../../standalone-plugins/workspace-github/components/investigation-entry.tsx) | `investigation box (section)`, lines 111 | Padded box with no fill. Card asChild variant="flat" className="space-y-2 p-3" around the section. |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | `recent reports list (ul)`, lines 1176 | Bordered list with no fill. Card asChild variant="flat" className="divide-y divide-border" around the ul. |
| [standalone-plugins/smart-queues/app.tsx](../../../standalone-plugins/smart-queues/app.tsx) | `route jobs list (ul)`, lines 46 | Bordered list with no fill. Card asChild variant="flat" className="divide-y divide-border px-4" around the ul. |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | `.sd-marketplace-card frame rule`, lines 1372 | The second .sd-marketplace-card rule draws a 1 px --sd-line border, an 8 px radius and 16 px padding (marketplace-page.tsx:96). Card variant="flat" className="p-4"; the layout rule at :1320 stays. Listed by hand because both rules open with the same line. |
| [apps/app/src/components/showcase-hero/ShowcaseArchetypeCards.tsx](../../../apps/app/src/components/showcase-hero/ShowcaseArchetypeCards.tsx) | `ShowcaseExampleCard (button)`, lines 28 | Clickable tile in live UI, not a drawing: the plugin Browse tab renders it through BrowseArchetypeCards ("Start from an example", "Explore plugin capabilities"). Card asChild variant="interactive" around the button (inside TooltipTrigger asChild when it has a tooltip), className="group flex flex-col items-start gap-1.5 p-3 text-left"; drop rounded-lg, border, bg-background, cursor-pointer, CONTROL_HOVER_TRANSITION, hover:bg-state-hover and the focus-visible classes. Keep the accent icon square inside (accentTint inline styles) as it is. |
| [apps/app/src/components/settings/MachinesSettingsSection.tsx](../../../apps/app/src/components/settings/MachinesSettingsSection.tsx) | `Card className="… rounded-xl" (lines 645, 1508, 1554)` | Drop the radius override, or add a 12 px Card size first. |
| [standalone-plugins/glance/components/loop.tsx](../../../standalone-plugins/glance/components/loop.tsx) | `LoopSection well (line 269)` | Card variant="recessed" className="mt-3 p-3". |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | `device code well (line 1083)` | Card variant="recessed" className="px-4 py-4". |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | `recessed panels (lines 317, 1482, 1794, 1831)` | Card variant="recessed"; the two fieldsets use asChild. |
| [plugins/scheduled-send/app.tsx](../../../plugins/scheduled-send/app.tsx) | `schedule preview (line 386)` | Card variant="recessed" className="flex items-center gap-3 px-3 py-2.5". |
| [standalone-plugins/pursue/app.tsx](../../../standalone-plugins/pursue/app.tsx) | `recessed box (line 236)` | Card variant="recessed" className="px-3 py-2.5". |
| [plugins/browser-automation/app.tsx](../../../plugins/browser-automation/app.tsx) | `browser preview frame (section, line 319)` | Card asChild variant="recessed" className="my-2 overflow-hidden" around the section. |
| [plugins/workflows/src/app.tsx](../../../plugins/workflows/src/app.tsx) | `workflow preview frame (section, line 1038)` | Card asChild variant="recessed" className="my-2 overflow-hidden" around the section. |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | `weekly facts list (ol, line 861)` | Card asChild variant="recessed" className="divide-y divide-border overflow-hidden" around the ol. |

## Left alone on purpose

14 more sites match this family but stay as they are, for the reason in each rule, plus 3 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `canvas-objects` — 9 elements in 5 files

Objects drawn on the Canvas board and its overview map: island heads (drag and select handles), island labels, overview groups, section titles and items, and the chat pills with their offscreen attention form. Each is placed by camera or world geometry (`rectStyle`, `translate3d`, `left`/`top` from the viewport) and sized with the zoom, so its geometry is the drawing, not a page card.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/components/board-layer.tsx](../../../standalone-plugins/canvas/components/board-layer.tsx) | 596 |
| [standalone-plugins/canvas/components/overview.tsx](../../../standalone-plugins/canvas/components/overview.tsx) | 251, 291, 369, 397 |
| [standalone-plugins/canvas/components/project-chat.tsx](../../../standalone-plugins/canvas/components/project-chat.tsx) | 538, 705 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 2885 |
| [standalone-plugins/canvas/components/world.tsx](../../../standalone-plugins/canvas/components/world.tsx) | 1743 |

### `canvas-object-css` — 2 lines in 1 files

`.cnv-overview-module` and `.cnv-overview-item`: bordered 12 px boxes on `--card`, `position: absolute` on the overview map with zoom-scaled labels. The same case as `.cnv-node` and `.cnv-load-card`.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/project.css](../../../standalone-plugins/canvas/project.css) | 84, 104 |

### `chat-groups-project-frame` — 3 lines in 1 files

One bordered, rounded, muted frame around a project's chats, drawn in `::after` across absolutely placed virtual list rows (top, middle and end pieces). There is no single element to wrap in Card. The fill is counted by Surface fills.

| File | Lines |
| --- | --- |
| [standalone-plugins/chat-groups/app.css](../../../standalone-plugins/chat-groups/app.css) | 61, 76, 85 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/showcase-hero/ShowcaseHeroCarousel.tsx](../../../apps/app/src/components/showcase-hero/ShowcaseHeroCarousel.tsx) | `orbit chip (button.omnyo-hero-chip)`, lines 290 | Decorative chip in the showcase hero drawing: aria-hidden, tabIndex -1, placed by ORBIT_POSITIONS with a drift animation and accent inline styles. |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | `Open in tab overlay (button)`, lines 1347 | Already the recipe's stretched open button: an empty absolute inset-0 button over the clipped document preview in the section card (:1158). Its ring is Focus rings' and its h-20 fade App parts to share's (:1322). |
| [plugins/push-notifications/chat-notices.tsx](../../../plugins/push-notifications/chat-notices.tsx) | `open chat overlay (button)`, lines 352 | Already the recipe's stretched open button: an empty absolute inset-0 button under pointer-events-none content, in a notice that holds its own buttons (Dismiss, Open chat, Later, answers). Its inset ring is Focus rings' and its hover fill Surface fills'. |

<!-- inventory:end -->

## Open questions

- **Owner:** Card has no fill for `bg-surface-raised` (ink 2.5%; `card.tsx:11` lists the looks). The decision view panes (`DecisionContextPane.tsx:99`, `DecisionCodeAndDiff.tsx:143`), the question form previews, `plugins/git/PullRequestCard.tsx:175`, `plugins/provider-codex/app.tsx:151`, the plain-diff frame in `TimelineFileDiffBlock.tsx:151` and the Waiting on frame in `ThreadInboxReason.tsx:862` (`bg-surface-raised-solid`) use it with a border. Give Card a raised-tint look, or make those `flat`? **Until decided:** leave these boxes as they are. The card rules do not count them; the last four are listed by hand so they are not lost.
- **Owner:** Card has no selected look. `PlatformCard` (`plugins/plugin-api-docs/src/product-map.tsx:186`) is a clickable tile that shows the surface in view with `bg-surface-selected` and a stronger border, and Card's rules forbid changing the fill. Add a selected look to `interactive` (as `ResourceBrowseCard` might need too), or show the selection another way (`aria-current` and an accent icon, which it already has)? **Until decided:** leave `PlatformCard` as it is.
- `recessed` has no border (`card.tsx:13`), but several wells carry one (`workflow-panel.tsx:317`, `loop.tsx:269`, `browser-automation/app.tsx:319`, `workflows/src/app.tsx:1038`, `.stm-guard-group`, `.stm-patch-list`). **Until decided:** as the [Card page](../components/card.md#open-questions) says, move a well to `variant="recessed"` and drop its border only when it sits inside a surface that draws its own edge; a well that is the only outline of its group stays as it is.
- `.stm-triage-card--checkoff` and `--warning` (`standalone-plugins/state-machines/src/styles/overview.css:48`, `:52`) mark a card with a 2 px coloured top border, and Card has no tone. **Until decided:** move the card to `Card` and keep that one `border-top` line in the plugin CSS on the card's class.
