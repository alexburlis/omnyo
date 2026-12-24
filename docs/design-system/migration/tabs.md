# Tabs

Hand-made tab rows over the sections of one page or panel move onto `Tabs`, `TabsList`, `TabsTrigger` and `TabsContent`. Target: [Tabs](../components/tabs.md).

DESIGN.md has no row for tabs; the [Tabs](../components/tabs.md) page says: "Don't hand-write a `role="tablist"` row with your own arrow-key handler."

Choose by what the row does:

| The row | Target |
| --- | --- |
| Sections of one page or panel, each with its own content below | `Tabs` (this page) |
| Two to five views or modes of the same content, or a value | [`segmented-controls`](segmented-controls.md) |
| An app's top-level places with glyphs and badges | [Navigation strip](../components/navigation-strip.md) |
| Open chats and files in a pane, with close buttons | [`closeable-tabs`](closeable-tabs.md) |

Neighbouring families:

| Site | Family |
| --- | --- |
| `PaneTabStrip`, `TabPill`, `MobilePanelTabPager` | [`closeable-tabs`](closeable-tabs.md) |
| Tab rows built from `aria-pressed` buttons (`.sentry-tabs`, `.sd-tabs`, `.stats-nav`) | This page. [`segmented-controls`](segmented-controls.md) excludes their files. |
| Two-option switches drawn as a track with no tab roles (the table of contents' "Agent messages" and "Your messages", Slack "Import" and "Export") | [`segmented-controls`](segmented-controls.md), like Automations' Setup and Runs, which already uses `SegmentedControl`. |
| The hand-written focus ring on a tab (`focus-visible:ring-2`) | Removed here with the tab; not counted again in [`focus-rings`](focus-rings.md). |
| Counts inside a tab (`SECTION_COUNT_CLASS` in the Tasks stage tabs, Sentry's count chips) | Moved here with the tab; see [`count-badges`](count-badges.md) for counts elsewhere. |
| The tone dot on a provider usage tab (`plugins/provider-usage/app.tsx:911`) | Counted in [`count-badges`](count-badges.md) as a corner dot. Decide it with the tab (see [When the target lacks something](#when-the-target-lacks-something)). |

## Spot it

### Hand-written `role="tablist"`

A `role="tablist"` of buttons with `role="tab"`, `aria-selected`, a roving `tabIndex` and a local `onKeyDown`. The tablist is counted under `hand-tablists` and each raw tab button under `hand-tabs`; both become one `Tabs`.

| Where | What | Look | Keys and panels |
| --- | --- | --- | --- |
| [`plugins/provider-usage/app.tsx:827`](../../../plugins/provider-usage/app.tsx) "Usage provider" | "All" and one icon tab per provider in a 36 px sidebar header | `h-6` icon tabs, `bg-sidebar-accent` selected, `focus-visible:ring-2 ring-sidebar-ring`; a 6 px warning or critical dot | Own handler; one shared `tabpanel` at line 964 |
| [`plugins/automations/bot-home.tsx:299`](../../../plugins/automations/bot-home.tsx) "Private conversation" | Ask, Activity, Knowledge, Files, Access | `Button size="sm"`, `variant` `secondary` or `ghost` | Left and Right only; `tabpanel` `id="home-section"` |
| [`plugins/automations/workflow-draft-reader.tsx:218`](../../../plugins/automations/workflow-draft-reader.tsx) "Delivery days" or "Drafts" | `DayTab` (line 31): weekday, day number and a review dot, three lines | `rounded-lg px-2 py-2`, `bg-state-active` selected, scroll snap | Own handler |
| [`plugins/memory/bot-learning-history.tsx:1020`](../../../plugins/memory/bot-learning-history.tsx) "Learning" | Knowledge, History | `Button variant="ghost"` with `aria-selected` | Left and Right both go to the next sibling, so Left goes the wrong way; no `tabpanel` |
| [`plugins/tasks/views/work/rail.tsx:409`](../../../plugins/tasks/views/work/rail.tsx) `WorkStageTabs` | The stage lanes below 640 px, each with a count and a signal dot | Text tabs with an `after:` underline in `bg-foreground` | Left, Right, Home, End |
| [`plugins/team-chat/app.tsx:1010`](../../../plugins/team-chat/app.tsx) "Channel details sections" | About, Bookmarks (n), Members (n) | A track drawn by hand: `rounded-lg bg-surface-recessed p-1`, `bg-background shadow-xs` selected | No arrow keys, no roving `tabIndex`, no panel ids |
| [`standalone-plugins/canvas/components/editor.tsx:117`](../../../standalone-plugins/canvas/components/editor.tsx) "Canvas tools" | Inspect, Changes, Sources | `.cnv-workbench-tabs` ([`editor.css:56`](../../../standalone-plugins/canvas/editor.css)): 12 px text, 2 px `--primary` underline | Left, Right, Home, End; panels kept mounted with `hidden` |

[`plugins/team-chat/app.tsx:1010`](../../../plugins/team-chat/app.tsx):

```tsx
<div role="tablist" aria-label="Channel details sections" className="flex gap-1 rounded-lg bg-surface-recessed p-1 text-xs">
  <button
    type="button"
    role="tab"
    aria-selected={detailsTab === "about"}
    onClick={() => setDetailsTab("about")}
    className={`flex-1 rounded-md px-2.5 py-1 font-medium transition-colors duration-(--motion-duration-fast) ${
      detailsTab === "about" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"
    }`}
  >
    About
  </button>
```

### Tab rows with no tab roles

A `nav` or `div` of buttons that switch the section below, marked with `aria-pressed` or `aria-current="page"`, styled by plugin CSS. No arrow keys. The row is counted under `plugin-css-tab-rows` and each raw button under `plugin-css-tab-buttons` (Stats uses `Button`, so only its row is counted).

| Where | Sections | Marked with | Look |
| --- | --- | --- | --- |
| [`standalone-plugins/sentry/src/ui/view.tsx:400`](../../../standalone-plugins/sentry/src/ui/view.tsx) `.sentry-tabs` | Inbox (count), Investigations (count), Projects | `aria-pressed`; `aria-label={name}` hides the count from screen readers | [`style.css:188`](../../../standalone-plugins/sentry/src/ui/style.css): `--sentry-hover` fill and `--sentry-line` border |
| [`standalone-plugins/skill-discovery/skill-inspector.tsx:284`](../../../standalone-plugins/skill-discovery/skill-inspector.tsx) `.sd-tabs` "Skill views" | Overview, Files | `aria-pressed` | [`app.css:587`](../../../standalone-plugins/skill-discovery/app.css): 2 px `--sd-ink` underline |
| [`standalone-plugins/skill-discovery/library-page.tsx:2371`](../../../standalone-plugins/skill-discovery/library-page.tsx) `.sd-tabs sd-top-tabs` "Skills" | Installed, Marketplace | `aria-current="page"` | [`app.css:1385`](../../../standalone-plugins/skill-discovery/app.css): `--sd-selected` fill |
| [`standalone-plugins/stats/app.tsx:404`](../../../standalone-plugins/stats/app.tsx) `.stats-nav` "Stats views" | Overview, Model speed, Coverage & storage (each a sub-path) | `aria-pressed` on `Button variant="ghost"` | [`app.css:255`](../../../standalone-plugins/stats/app.css): 42 px tabs, 2 px `--stats-accent` underline |
| [`standalone-plugins/state-machines/src/ui/shell.tsx:109`](../../../standalone-plugins/state-machines/src/ui/shell.tsx) `MachineTabs` "Machine sections" | Activity, Graph, Edit draft, Versions, Settings (each a route) | `aria-current="page"` | `.stm-tab` ([`chrome.css:230`](../../../standalone-plugins/state-machines/src/styles/chrome.css)): 28 px, `--state-active` fill |

```tsx
// standalone-plugins/sentry/src/ui/view.tsx:400
<nav className="sentry-tabs" aria-label="Sentry views">
  {sentryTabs.map((name) => (
    <button key={name} aria-label={name} aria-pressed={tab === name} onClick={() => setTab(name)}>
      {name}
      {name === "Inbox" && <span>{scopeProjectId ? issueCount(scopeProjectId) : status.badge.count}</span>}
      {name === "Investigations" && active > 0 && <span>{active}</span>}
    </button>
  ))}
</nav>
```

## Recipe

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { Tabs, TabsContent, TabsList, TabsTrigger } from "@omnyo/shared-ui/tabs";` |
| `plugins/*` (bundled) | `import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";` |
| `standalone-plugins/*` in this repository | `import { Tabs, TabsContent, TabsList, TabsTrigger } from "@omnyo/shared-ui/tabs";` (each lists `@omnyo/shared-ui` as a workspace dependency) |
| A plugin built outside this repository | Copy [`tabs.json`](../../../packages/plugin-registry/r/tabs.json) first (it pulls in `focus-ring`, `segmented-control`, `utils` and `@radix-ui/react-tabs`), then import from `@/components/ui/tabs`. |

| Hand-written | `Tabs` |
| --- | --- |
| `role="tablist" aria-label="…"`, `<nav aria-label="…">` | `<TabsList aria-label="…">` inside `<Tabs value={…} onValueChange={…}>` |
| `role="tab"`, `aria-selected`, `aria-pressed`, `aria-current="page"` | `<TabsTrigger value="…">`; Radix sets `role`, `aria-selected` and `aria-controls` |
| `tabIndex={selected ? 0 : -1}`, `onKeyDown` with arrows, Home, End, refs to focus the next tab | Delete. Radix moves focus and selects on Left, Right, Home and End, and skips disabled tabs. |
| `onClick={() => setTab(name)}` | `onValueChange={(next) => setTab(next as Tab)}`; `onValueChange` hands you a `string` |
| `role="tabpanel" id={panelId} aria-labelledby={…}` | `<TabsContent value="…">` per section. For one panel whose content changes, a single `<TabsContent value={tab}>`. |
| Panels kept mounted with `hidden={mode !== "x"}` | `<TabsContent value="x" forceMount className="data-[state=inactive]:hidden">` |
| A count after the label (`Bookmarks (3)`, Sentry's count chip) | Plain text in the label, as the Tasks work detail does (`Chats 3`). Drop `aria-label` on the tab so the count is read. |
| An icon-only tab | `<Icon>` as the child and `aria-label` on the trigger (14 px icon) |
| `flex-1` tabs that fill the row | `className="w-full"` on `TabsList`, not `flex-1` on triggers |
| Dense rows in a side panel or a 36 px header | `size="sm"` on `TabsList` (24 px track) |
| Plugin CSS for the row (`.cnv-workbench-tabs`, `.sentry-tabs`, `.sd-tabs`, `.sd-top-tabs`, `.stats-nav`, `.stm-tabs-nav`, `.stm-tab`) | Delete the rules once nothing uses them. |

Before and after, the Team Chat channel details:

```tsx
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

<Tabs value={detailsTab} onValueChange={(next) => setDetailsTab(next as typeof detailsTab)}>
  <TabsList aria-label="Channel details sections" className="w-full">
    <TabsTrigger value="about">About</TabsTrigger>
    <TabsTrigger value="bookmarks">Bookmarks ({activeChannel.bookmarks?.length ?? 0})</TabsTrigger>
    {activeChannel.kind === "private" ? (
      <TabsTrigger value="members">Members ({activeChannel.memberUserIds.length})</TabsTrigger>
    ) : null}
  </TabsList>
  {channelDetailsError ? (
    <p className="mt-2 text-xs text-destructive-text" role="alert">{channelDetailsError}</p>
  ) : null}
  <TabsContent value="about" className="mt-4 space-y-4">{/* the about form */}</TabsContent>
  <TabsContent value="bookmarks" className="mt-4 space-y-4">{/* bookmarks */}</TabsContent>
  <TabsContent value="members" className="mt-4 space-y-4">{/* members */}</TabsContent>
</Tabs>
```

The track changes from `bg-surface-recessed p-1` with `text-xs` to the shared 28 px track with `text-sm` labels.

Per site:

| Site | Notes |
| --- | --- |
| Automations bot home | `Tabs value={section}`, five triggers, one `TabsContent value={section}` around today's panel body (it keeps `grid min-w-0 gap-3`). Delete `id="home-section"` and the `"home-" + tab` ids. |
| Memory learning | `Tabs value={tab}`; keep `filter({ status: undefined })` inside `onValueChange`. This fixes Left moving forward. Wrap the Knowledge and History bodies in `TabsContent`. |
| Canvas workbench | `Tabs value={mode} onValueChange={(next) => onMode(next as WorkbenchMode)}`, `TabsList size="sm" aria-label="Canvas tools"`, and three `TabsContent … forceMount className="data-[state=inactive]:hidden"` so each panel keeps its state. Delete `navigate`, `prefix` ids and `.cnv-workbench-tabs`. The underline becomes the shared track. |
| Sentry views | `Tabs value={tab}`. Counts become label text (`Inbox 12`). Wrap each view in `TabsContent`. |
| Skill Discovery skill views | `Tabs value={tab}`; `disabled` on Overview while editing and on Files while not viewing, as today. Wrap the Files picker and the Overview body in `TabsContent`. |
| Skill Discovery top tabs | `Tabs value={showingInstalled ? "installed" : "marketplace"}`; `onValueChange` calls `selectSection`. `disabled={packBusy}` on both triggers. The bar keeps its own layout: `.sd-top-tabs` wrapping to its own row under 768 px moves to a `className` on `TabsList`. |
| Stats views and State Machines sections | Routed sections. `Tabs value={view}` (or `active`), `onValueChange` navigates (`navigate.toPluginPanel(…)`, `go(tab.route)`); render the routed body inside one `<TabsContent value={view}>` so `aria-controls` points at it. The row then reads as tabs, not links, which is how the app already reads routed rows: `NavStrip` places are `tab`s with `aria-selected`, and [Navigation strip](../components/navigation-strip.md) sends State Machines' sections here. The same holds for the Skill Discovery top tabs. |
| Provider usage, Tasks stage tabs, Automations day tabs | Need a decision first; see the next table. |

### When the target lacks something

| Need | Sites | What to do |
| --- | --- | --- |
| A coloured dot on a tab (usage tone, lane signal, review outcome) | `plugins/provider-usage/app.tsx:827`, `plugins/tasks/views/work/rail.tsx:409`, `plugins/automations/workflow-draft-reader.tsx:218` | Tabs has no badge slot and its page says not to draw one. Decide (Open questions) before moving: drop the dot and say the state in the label or `aria-describedby`, or add a mark to `TabsTrigger` first. |
| Tabs taller than one line (weekday, day number and dot) | `DayTab` | Not supported; triggers are one 24 or 28 px line. Keep the row (see Open questions). |
| An underline look | Canvas, `.sd-tabs`, `.stats-nav`, `WorkStageTabs` | Move them and accept the track: the [Tabs](../components/tabs.md) page gives one look, the segmented track, in two heights. |
| Tabs in a sidebar header with sidebar tokens | Provider usage | The track uses `--surface-recessed`, not `--sidebar-accent`. Accept it. |
| A trailing menu after the tabs (`HiddenStagesMenu`) | Tasks stage tabs | Keep it outside `TabsList`, as today. |

## Leave alone

| Site | Why |
| --- | --- |
| `apps/app/src/views/thread-detail/PaneTabStrip.tsx:489` | Closeable pane tabs. [`closeable-tabs`](closeable-tabs.md). |
| `apps/app/src/components/showcase-hero/ShowcaseHeroCarousel.tsx:373` | A carousel pager with dots, not sections. |
| `plugins/plugin-api-docs/src/product-map.tsx:1211` (the slide `button`s, `aria-current` at `:1217`) | The guide's slide pager: one button per slide title with `aria-current="true"`, swipe and previous and next buttons; on a narrow guide only the current title shows. A carousel, not sections. Listed by hand, left alone. |
| `plugins/plugin-api-docs/src/wireframes.tsx:893` | One `role="tab"` span inside a drawn picture of the product. Listed by hand, left alone. |
| `plugins/tasks/views/work/loading.tsx:65` | A loading skeleton of a track. |
| `AppNavRail` and other `NavStrip` users | Already shared; app places, not sections. |
| Shared `Tabs` given `flex-1` triggers (`plugins/tasks/views/work/detail.tsx:514`) or no `aria-label` (`plugins/tasks/views/manage/manage-panel.tsx:959`) | Already on `Tabs`. Fix them in their own change; they are not hand-written. |

## Check your work

- Tests, through the build queue: `pnpm test --package @omnyo/app -- src/components/ui/segmented-control.test.tsx` (covers `Tabs` semantics), then the site's own: `pnpm test --package omnyo-plugin-team-chat -- test/app.test.tsx`, `pnpm test --package omnyo-plugin-automations -- src/bot-home-ui.test.tsx src/workflow-runs.test.tsx`, `pnpm test --package omnyo-plugin-memory -- bot-learning-history.test.tsx`, `pnpm test --package omnyo-plugin-omnyo--provider-usage -- app.test.tsx`, `pnpm test --package omnyo-plugin-tasks -- views/work/page.test.tsx views/work/detail.test.tsx`, `pnpm test --package omnyo-plugin-canvas -- tests/editor.test.tsx`, `pnpm test --package omnyo-plugin-state-machines -- tests/ui/panel.test.tsx`. Sentry's UI tests are a separate Vitest project: `pnpm run queue:run -- pnpm --filter omnyo-plugin-sentry test:ui`. Stats and Skill Discovery have no UI unit tests; open them in the app.
- Tests that clicked a button by name and read `aria-pressed` or `aria-current` now use `getByRole("tab", { name })` and `aria-selected`. Radix selects on mouse down, so `fireEvent.click` alone may not select; use `userEvent.click` or `fireEvent.mouseDown`.
- Catalog: Components → Tabs (`components--tabs--overview`).
- Keyboard: one Tab stop on the selected tab; Left and Right select at once and wrap; Home and End go to the ends; the next Tab lands on the panel. If selecting a tab starts work (a route change, a fetch), it now runs on every arrow press; pass `activationMode="manual"` there.
- Light and dark: the track is `--surface-recessed`, the selected tab `--surface-thumb` with `shadow-control`. Underlines and plugin accent colours (`--primary`, `--sd-ink`, `--stats-accent`) go.
- Coarse pointer: the track is 32 px (`default`) or 28 px (`sm`); labels turn medium weight and grow to 15 px on a phone. `WorkStageTabs` was 36 px on touch and gets smaller.
- Forced colours: the selected tab fills with `Highlight`. Check that counts in the label stay readable.

## Inventory

```inventory
{ "rules": [
  { "id": "hand-tablists", "pattern": "role=\"tablist\"", "paths": ["apps/app/src", "packages", "plugins", "standalone-plugins"], "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "apps/app/src/views/thread-detail/PaneTabStrip.tsx", "apps/app/src/components/showcase-hero/ShowcaseHeroCarousel.tsx"], "fileTypes": ["tsx"], "note": "A hand-written tablist. PaneTabStrip is closeable-tabs; the showcase carousel is a pager." },
  { "id": "hand-tabs", "tag": "button", "pattern": "role=\"tab\"", "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "apps/app/src/views/thread-detail/PaneTabStrip.tsx", "apps/app/src/components/showcase-hero/ShowcaseHeroCarousel.tsx"], "note": "A raw `role=\"tab\"` button in a tablist above. Becomes a `TabsTrigger`; the rows with a dot wait for the open question." },
  { "id": "plugin-css-tab-rows", "pattern": "className=\"(?:sentry-tabs|sd-tabs(?: sd-top-tabs)?|stats-nav|stm-tabs-nav)\"", "paths": ["standalone-plugins"], "fileTypes": ["tsx"], "note": "A row of aria-pressed or aria-current buttons over sections, styled by plugin CSS." },
  { "id": "plugin-css-tab-buttons", "tag": "button", "pattern": "aria-pressed=\\{tab === |aria-current=\\{ ?(?:showingInstalled|section\\.kind === \"marketplace\")|className=\"stm-tab\"", "paths": ["standalone-plugins/sentry/src/ui/view.tsx", "standalone-plugins/skill-discovery/library-page.tsx", "standalone-plugins/skill-discovery/skill-inspector.tsx", "standalone-plugins/state-machines/src/ui/shell.tsx"], "note": "A raw button in a plugin CSS tab row above, marked with `aria-pressed` or `aria-current=\"page\"`. Becomes a `TabsTrigger`." }
],
  "sites": [
    { "file": "plugins/plugin-api-docs/src/product-map.tsx", "symbol": "slide title buttons", "lines": [1211], "leave": true, "note": "The guide's slide pager: one button per slide title with `aria-current`, swipe and previous and next buttons, and only the current title on a narrow guide. A carousel, not sections." },
    { "file": "plugins/plugin-api-docs/src/wireframes.tsx", "symbol": "release checklist tab", "lines": [893], "leave": true, "note": "One `role=\"tab\"` span inside a drawn picture of the secondary panel; nothing to switch." }
  ] }
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**31 matching lines in 14 files** (app 5 · plugins 13 · standalone plugins 13).

### `hand-tablists` — 9 lines in 9 files

A hand-written tablist. PaneTabStrip is closeable-tabs; the showcase carousel is a pager.

| File | Lines |
| --- | --- |
| [apps/app/src/components/onboarding/AccountStep.tsx](../../../apps/app/src/components/onboarding/AccountStep.tsx) | 207 |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | 1233 |
| [plugins/automations/bot-home.tsx](../../../plugins/automations/bot-home.tsx) | 299 |
| [plugins/automations/workflow-draft-reader.tsx](../../../plugins/automations/workflow-draft-reader.tsx) | 218 |
| [plugins/memory/bot-learning-history.tsx](../../../plugins/memory/bot-learning-history.tsx) | 1020 |
| [plugins/provider-usage/app.tsx](../../../plugins/provider-usage/app.tsx) | 827 |
| [plugins/tasks/views/work/rail.tsx](../../../plugins/tasks/views/work/rail.tsx) | 409 |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | 1011 |
| [standalone-plugins/canvas/components/editor.tsx](../../../standalone-plugins/canvas/components/editor.tsx) | 117 |

### `hand-tabs` — 11 elements in 7 files

A raw `role="tab"` button in a tablist above. Becomes a `TabsTrigger`; the rows with a dot wait for the open question.

| File | Lines |
| --- | --- |
| [apps/app/src/components/onboarding/AccountStep.tsx](../../../apps/app/src/components/onboarding/AccountStep.tsx) | 214 |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | 1237, 1252 |
| [plugins/automations/workflow-draft-reader.tsx](../../../plugins/automations/workflow-draft-reader.tsx) | 53 |
| [plugins/provider-usage/app.tsx](../../../plugins/provider-usage/app.tsx) | 832, 868 |
| [plugins/tasks/views/work/rail.tsx](../../../plugins/tasks/views/work/rail.tsx) | 429 |
| [plugins/team-chat/app.tsx](../../../plugins/team-chat/app.tsx) | 1015, 1028, 1042 |
| [standalone-plugins/canvas/components/editor.tsx](../../../standalone-plugins/canvas/components/editor.tsx) | 119 |

### `plugin-css-tab-rows` — 5 lines in 5 files

A row of aria-pressed or aria-current buttons over sections, styled by plugin CSS.

| File | Lines |
| --- | --- |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | 400 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 2373 |
| [standalone-plugins/skill-discovery/skill-inspector.tsx](../../../standalone-plugins/skill-discovery/skill-inspector.tsx) | 284 |
| [standalone-plugins/state-machines/src/ui/shell.tsx](../../../standalone-plugins/state-machines/src/ui/shell.tsx) | 109 |
| [standalone-plugins/stats/app.tsx](../../../standalone-plugins/stats/app.tsx) | 404 |

### `plugin-css-tab-buttons` — 6 elements in 4 files

A raw button in a plugin CSS tab row above, marked with `aria-pressed` or `aria-current="page"`. Becomes a `TabsTrigger`.

| File | Lines |
| --- | --- |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | 402 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 2374, 2382 |
| [standalone-plugins/skill-discovery/skill-inspector.tsx](../../../standalone-plugins/skill-discovery/skill-inspector.tsx) | 285, 293 |
| [standalone-plugins/state-machines/src/ui/shell.tsx](../../../standalone-plugins/state-machines/src/ui/shell.tsx) | 111 |

## Left alone on purpose

0 more sites match this family but stay as they are, for the reason in each rule, plus 2 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [plugins/plugin-api-docs/src/product-map.tsx](../../../plugins/plugin-api-docs/src/product-map.tsx) | `slide title buttons`, lines 1211 | The guide's slide pager: one button per slide title with `aria-current`, swipe and previous and next buttons, and only the current title on a narrow guide. A carousel, not sections. |
| [plugins/plugin-api-docs/src/wireframes.tsx](../../../plugins/plugin-api-docs/src/wireframes.tsx) | `release checklist tab`, lines 893 | One `role="tab"` span inside a drawn picture of the secondary panel; nothing to switch. |

<!-- inventory:end -->

## Open questions

- Three tab rows carry a coloured dot (usage tone `provider-usage/app.tsx:827`, lane signal `tasks/views/work/rail.tsx:409`, draft review `automations/workflow-draft-reader.tsx:218`), but the Tabs page forbids a badge in a trigger and points to Navigation strip, which is for app places. **Until decided:** leave the three rows as they are.
- `DayTab` stacks three lines (weekday, day number and dot) and scrolls with snap, and no shared control draws that. **Until decided:** keep the row as it is.
