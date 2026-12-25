# Section headers

Hand-made group titles, folding group headers and native `<details>` folds move onto the shared section parts. Target: [Section](../components/section-header.md).

The shared parts are `SectionHeader` (a title that never folds), `CollapsibleSection` (a title and the content it folds), `CollapsibleSectionHeader` (the toggle row alone, for content you lay out yourself) and `Collapsible` with `CollapsibleTrigger` and `CollapsibleContent` (a reveal behind a trigger you draw). `SECTION_TITLE_CLASS` and `SECTION_COUNT_CLASS` give the title and count look to a row you build yourself. Read the [Section page](../components/section-header.md) for every prop. This family merges the earlier `collapsible-sections` and `section-titles` families.

## Spot it

| Variant | Real example | What it is |
| --- | --- | --- |
| Hand-turned chevron | `plugins/team-chat/app/ChatSidebar.tsx:913` a `button` with `aria-expanded={starredExpanded}` and `${starredExpanded ? "rotate-90" : ""}` in the class string of its `ChevronRight` | A group header that folds, drawn by hand. The chevron turns on local state instead of `data-state`. Also the Channels and Direct messages groups (`:1013`, `:1228`), the host groups in `plugins/connect/app.tsx:929` and the settings groups in `apps/app/src/components/plugin/PluginSettings.tsx:636` (a `CollapsibleTrigger` already). A raw button is counted on its opening tag, the `PluginSettings.tsx` trigger on its chevron line. |
| Plugin CSS folding header | `standalone-plugins/branch-tree/app.tsx:744` `<button type="button" className="bt-heading" data-kind={item.kind} aria-expanded={!item.collapsed}>` with a `ChevronRight`/`ChevronDown` swap and `<span className="bt-count">` | The same header styled in plugin CSS. Also `.cg-section-heading` and `.cg-group-heading` (`standalone-plugins/chat-groups/app.tsx:272`, `:933`), `.ct-project-button`, `.ct-section` and `.ct-group-button` (`standalone-plugins/chat-topics/app.tsx:1375`, `:1408`, `components/chat-group-row.tsx:83`), `.ctf-shelf-toggle` (`components/feed.tsx:1709`, `:1751`) and `.stm-section-toggle` (`standalone-plugins/state-machines/src/ui/inspector/fields.tsx:307`). |
| Native `<details>` section | `plugins/chat-importer/src/ui/ChatImportPanel.tsx:535` `<details className="border-t border-border px-4 py-2.5 text-xs text-muted-foreground">` with `<summary className="cursor-pointer select-none hover:text-foreground">Skipped files</summary>` | A titled group that folds, built on the browser's `details`. Each fold is counted once, on its `summary`. 94 folds across this row, the next and the plugin CSS row: 34 in Automations, 10 in Storage Retention, 7 in the app and the rest in 14 other plugins. |
| Native `<details>` reveal | `plugins/automations/workflow-panel.tsx:496` `<details className="group" open={text ? true : undefined}>` with a "Paste JSON instead" `summary` and a `group-open:rotate-180` chevron | A short "more" toggle inside a form, not a section title. Same rules; the recipe differs. |
| Plugin CSS `<details>` | `standalone-plugins/sentry/src/ui/view.tsx:870` `<details className="sentry-route-details">` with `<summary>Repository details</summary>` | Same, styled in the plugin's stylesheet (`.sentry-*`, `.sd-pack-*`, `.wd-full-notes`, `.cnv-editor-section`, `.stm-disclosure`, `.cnv-project-panel-group`), or by a summary class of its own (`.wt-disclosure` in `plugins/storage-retention/src/worktrees/app.tsx:1193`, `.sd-pack-skill-summary`, `.ct-task-chat-title`). `standalone-plugins/sentry/src/ui/issue-card.tsx:96` draws its own chevron, `.sentry-disclosure` (`style.css:378`). |
| Hand-built reveal | `standalone-plugins/report-bug/app.tsx:976` a `button` with `aria-expanded={state.draft.contextExpanded}`, a `ChevronDown`/`ChevronRight` swap and a sibling `div` with `getDisclosureRevealClass(state.draft.contextExpanded)` | A row that reveals its own detail, built by hand instead of on `Collapsible`. Also the usage meter rows in `plugins/provider-usage/app.tsx:344` (the reveal sits inside the button), the header row of the GitHub sync notice (`standalone-plugins/workspace-github/components/sync-notice.tsx:138`, a `ChevronUp`/`ChevronDown` swap), the category rows of the context window details (`apps/app/src/components/thread/timeline/ThreadContextWindowDetails.tsx:220`, revealed by `ContextWindowReveal`, a wrapper of `getDisclosureRevealClass`) and the head row of a State Machines run card (`standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx:216`, `.stm-run-toggle`, whose body renders only while open). |
| Local section component | `standalone-plugins/workspace-github/components/inspector.tsx:291` `function InspectorSection({ label, count, aside, children })` drawing a `SectionLabel` and a `CountChip` | A plugin's own section header. Eleven of them, some folding (`plugins/tasks/shell/sidebar.tsx:89`, `standalone-plugins/state-machines/src/ui/inspector/fields.tsx:285`), some not (`standalone-plugins/glance/components/card.tsx:212`). A folding one is counted on its toggle button, a still one on its function line. `SectionLabel` in `standalone-plugins/workspace-github/components/glyphs.tsx:230` has one user, `InspectorSection`, and goes with it, so it is not counted again. |
| Uppercase group title | `standalone-plugins/glance/components/card.tsx:939` `<h3 className="text-2xs font-medium uppercase tracking-wide text-subtle-foreground">Last reported</h3>` | A 10 or 12 px all-caps tracked label used as a section title. `SECTION_TITLE_CLASS` is 12 px semibold in sentence case. |
| Plain group title with a bare count | `plugins/automations/bots-sidebar.tsx:315` `<h2 className="flex items-center justify-between px-2.5 pb-1 text-[11px] font-medium text-muted-foreground">` holding the label and `<span className="tabular-nums">{section.items.length}</span>` | A group title in sentence case with its own size and a plain number instead of the count pill. Listed by hand; no rule tells it from other small headings. |
| Uppercase title in plugin CSS | `standalone-plugins/workdesk/views.tsx:1034` `<h3 className="wd-group">` with `.wd-group { font-size: 10px; font-weight: 600; letter-spacing: 0.14em; text-transform: uppercase }` (`app.css:689`) | The same title styled in plugin CSS. Also `.ct-items-heading` (`standalone-plugins/chat-topics/app.css:2270`, a `div` heading a project's items), `.stm-micro-label` (`standalone-plugins/state-machines/src/styles/chrome.css:365`, the `h3` titles in `MachinePage.tsx:335`, `:383`), the sticky day header `.stm-log-day` (`chrome.css:1025`, `InstanceLog.tsx:367`), the brief card titles `.stm-brief-card-num` (`overview.css:368`, `RunOverviewScreen.tsx:500`), the island titles of the canvas outline (`.cnv-outline-island-head h3`, `standalone-plugins/canvas/app.css:1324`, `outline.tsx:70`) and the "Workspace" nav group title in `standalone-plugins/sentry/src/ui/view.tsx:472` (`.sentry-eyebrow`). |
| Group title with a trailing rule (plugin CSS) | `standalone-plugins/chat-topics/components/feed.tsx:1769` `<p className="ctf-group">` with `.ctf-group { font-size: 11px; font-weight: 600 }` and a 1 px line in `.ctf-group::after` (`app.css:1823`, `:1833`) | A small group title followed by a line across the list. The continuation divider `.ctf-kids-divider` ("Earlier chats (N)", `feed.tsx:692`) looks alike but is a labelled divider inside a chat's sub-chats; [Dividers](dividers.md) owns it. |
| Local `Collapsible` wrapper | `apps/app/src/components/plugin/management/plugin-ui.tsx:275` `DetailsDisclosure`: a bordered `Collapsible` with a `bg-muted/40` trigger and a `ChevronDown` turned by `expanded && "rotate-180"` | A copy of a folding section with its own look. Listed by hand. |
| Sticky folding group | `standalone-plugins/workspace-github/components/workbench.tsx:758` `<h3 className="sticky top-0 z-10 …">` around a `button` with `aria-expanded`, its own Left/Right arrow handling and `isCollapsed && "-rotate-90"` on a `ChevronDown` | The repository groups in the GitHub workbench. `-rotate-90` escapes the chevron rule, so it is listed by hand. |

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { CollapsibleSection, CollapsibleSectionHeader, SECTION_COUNT_CLASS, SECTION_TITLE_CLASS, SectionHeader } from "@omnyo/shared-ui/section-header";` and `import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@omnyo/shared-ui/collapsible";` |
| `plugins/*` | The same names from `@/components/ui/section-header` and `@/components/ui/collapsible`. |
| `standalone-plugins/*` in this repository | The same names from `@omnyo/shared-ui/section-header` and `@omnyo/shared-ui/collapsible`. |
| A plugin built outside this repository | Install [`section-header.json`](../../../packages/plugin-registry/r/section-header.json) and [`collapsible.json`](../../../packages/plugin-registry/r/collapsible.json) (`npx shadcn add ./vendor/omnyo-ui/section-header.json ./vendor/omnyo-ui/collapsible.json`), then import from `@/components/ui/…`. |

`DISCLOSURE_CHEVRON_TRANSITION` comes from `motion` and `FOCUS_RING_CLASS` from `focus-ring`, with the same prefixes.

### Which part to use

| What the site does | Use |
| --- | --- |
| A title over rows, never folds | `SectionHeader` |
| A title that folds the content under it, and nothing wraps the header | `CollapsibleSection` |
| A title that folds, but the header sits inside a context menu, a sticky wrapper or a list you lay out yourself | `CollapsibleSectionHeader` with `controlsId`, and your own body with that `id` |
| A short "Show more", "Paste JSON instead", "Narrow search" toggle inside a form or a row | `Collapsible`, `CollapsibleTrigger asChild` around a `Button`, `CollapsibleContent` |
| The group needs a real heading element (`h2`–`h4`) | Your own row with `<h3 className={SECTION_TITLE_CLASS}>` and a `span` in `SECTION_COUNT_CLASS`; `SectionHeader` is not a heading |
| A title that never folds, with an icon or avatar before it | `SectionHeader` has no `leading` slot. Add one first, in its own commit with its story, matching `CollapsibleSectionHeader`'s (`section-header.tsx:65`, drawn just before the title), as the [playbook](README.md#when-the-target-is-missing-something) says; then migrate |

### Hand-turned chevron

```tsx
// Before: plugins/team-chat/app/ChatSidebar.tsx:912
<div className="mb-1 flex items-center justify-between px-1.5">
  <button
    type="button"
    aria-expanded={starredExpanded}
    onClick={() => setStarredCollapsed((collapsed) => !collapsed)}
    className="flex min-w-0 items-center gap-1 rounded-md px-1 py-0.5 text-caption font-semibold uppercase tracking-wider text-muted-foreground hover:text-foreground"
  >
    <Icon name="ChevronRight" aria-hidden="true" className={`size-3 shrink-0 ${DISCLOSURE_CHEVRON_TRANSITION} ${starredExpanded ? "rotate-90" : ""}`} />
    <span>Starred</span>
  </button>
</div>
…
{starredExpanded ? <div className="space-y-0.5">…</div> : null}

// After: the header sits inside ResourceContextMenu, so use the header part alone
const starredId = useId();
…
<CollapsibleSectionHeader
  title="Starred"
  open={starredExpanded}
  onOpenChange={(open) => setStarredCollapsed(!open)}
  controlsId={starredId}
/>
…
{starredExpanded ? <div id={starredId} className="space-y-0.5">…</div> : null}
```

| Hand-written | Shared |
| --- | --- |
| `aria-expanded` on your button | `open` (the part sets `aria-expanded`) |
| `onClick` toggling state | `onOpenChange={(open) => …}` |
| `ChevronRight` with `rotate-90`, `-rotate-90` on `ChevronDown`, or `rotate-180` | Drop the icon; the part draws a 14 px `ChevronRight` and turns it. |
| Title classes (`text-caption font-semibold uppercase tracking-wider`, `text-xs font-medium`) | `title`; the part uses `SECTION_TITLE_CLASS`. All-caps goes away. |
| A count pill or a number after the title | `count` and `countLabel` ("3 channels") |
| An icon or a status dot before the title (`plugins/connect/app.tsx:953`) | `leading` |
| `aria-label` naming the title and count (`connect/app.tsx:932`) | Drop it; the button's name is title, count label and description. |
| Buttons after the title | `actions`, as `Button size="xs" variant="ghost"`. They sit outside the toggle. |
| `focus-visible:ring-*` on the toggle | Drop it; the part uses `FOCUS_RING_CLASS`. |
| Sticky header (`sticky top-0 z-10 bg-background`) | `className` (on `CollapsibleSectionHeader`) or `headerClassName` (on `CollapsibleSection`) |

`PluginSettings.tsx:600` is already a `Collapsible` whose trigger shows a 13 px title, a wrapped description and a "Set up" state. `CollapsibleSection` would shrink that to one 12 px line. Keep the `Collapsible`: put `group` on the trigger, change `open && "rotate-90"` to `group-data-[state=open]:rotate-90`, and swap `outline-none … focus-visible:ring-1 focus-visible:ring-ring` for `FOCUS_RING_CLASS`.

### Plugin CSS folding header

```tsx
// Before: standalone-plugins/branch-tree/app.tsx:744, a row of a virtualised list
<button
  type="button"
  className="bt-heading"
  data-kind={item.kind}
  aria-expanded={!item.collapsed}
  aria-label={`${item.collapsed ? "Expand" : "Collapse"} ${item.label}`}
  onClick={() => toggle(item.key)}
>
  <Icon name={item.collapsed ? "ChevronRight" : "ChevronDown"} className="size-3 shrink-0" aria-hidden />
  <span className="flex-1 min-w-0 truncate text-start">{item.label}</span>
  <span className="bt-count">{item.count}</span>
</button>

// After: the list lays out the rows, so use the header part alone
<CollapsibleSectionHeader
  title={item.label}
  count={item.count}
  countLabel={`${item.count} chats`}
  open={!item.collapsed}
  onOpenChange={() => toggle(item.key)}
/>
```

Then delete the class's rules (`.bt-heading`, `.bt-heading[data-kind="section"]`, `.bt-heading:hover`, `.bt-heading:focus-visible`; `.bt-count` goes with [Count badges](count-badges.md)). The same goes for `.cg-section-heading` and `.cg-group-heading` (`standalone-plugins/chat-groups/app.css:118-176`), `.ct-project-button` (`chat-topics/app.css:423-441`), `.ct-section` and `.ct-section-fold`, `.ct-group-button`, `.ctf-shelf-toggle` and `.ctf-shelf-chevron`, and `.stm-section-toggle` and `.stm-section-chevron`.

| Plugin CSS header | Shared |
| --- | --- |
| A `ChevronRight`/`ChevronDown` swap, or a CSS turn such as `.ct-section[aria-expanded="true"] .ct-section-fold { rotate: 90deg }` | Drop the icon and the rule; the part draws and turns its own chevron. |
| `aria-label` naming the title and count (`chat-groups/app.tsx:278`, `chat-topics/app.tsx:1379`) | `title` and `countLabel` |
| A toned count (`:is(.ctf-heading-count, .ct-count)[data-tone]` in `chat-topics/app.css:2802`, `.cg-group-count`) | `count`. The tone goes; a count that says work is waiting belongs to [Count badges](count-badges.md). |
| `controlsId` | Pass it only when the folded rows sit in one element with that `id`. A virtualised list (Branch Tree, Chat Topics) has none; leave it out. Pass it where the body is one element, and only while that element is mounted (`fields.tsx:328` renders the body only when open): `controlsId={open ? bodyId : undefined}`. |
| `data-*` hooks on the button (`data-chat-section-header`, `data-sticky-section`, `data-chat-group-header`, `data-kind`) | The part takes no other attributes. Put the hooks on the element around it, and change the selectors and tests that read them. |
| The button sits inside an `h2`, `h3` or `h4` (`chat-groups/app.tsx:271`, `:932`, `feed.tsx:1703`, `:1750`, `state-machines/src/ui/inspector/fields.tsx:305`) | `CollapsibleSectionHeader` renders a `div`, which cannot sit in a heading. While the heading question in Open questions is open, keep the heading and its button and give the title `SECTION_TITLE_CLASS` and the count `SECTION_COUNT_CLASS`; delete the type rules. |
| A header inside a context menu trigger (`chat-group-row.tsx:83`, inside `ContextMenuTrigger asChild` on `div.ct-group`) | `CollapsibleSectionHeader` inside that `div`. The double-click rename moves to the `div`, since the part takes no `onDoubleClick`; [Inline renames](inline-renames.md) owns the editor. |

### Hand-built reveal

```tsx
// Before: standalone-plugins/report-bug/app.tsx:975
<div className="rounded-md border border-border/80 bg-muted/25">
  <button
    type="button"
    className="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-2 text-left text-xs text-muted-foreground hover:text-foreground"
    aria-expanded={state.draft.contextExpanded}
    onClick={() => dispatch({ type: "TOGGLE_CONTEXT_EXPANDED" })}
  >
    <span className="flex min-w-0 items-center gap-1.5">…</span>
    <Icon name={state.draft.contextExpanded ? "ChevronDown" : "ChevronRight"} className="size-3.5 shrink-0" />
  </button>
  <div className={getDisclosureRevealClass(state.draft.contextExpanded)} aria-hidden={!state.draft.contextExpanded}>
    <div className="min-h-0 overflow-hidden">…</div>
  </div>
</div>

// After
<Collapsible
  open={state.draft.contextExpanded}
  onOpenChange={() => dispatch({ type: "TOGGLE_CONTEXT_EXPANDED" })}
  className="rounded-md border border-border/80 bg-muted/25"
>
  <CollapsibleTrigger
    className={cn(
      "group flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs text-muted-foreground hover:text-foreground",
      FOCUS_RING_CLASS,
    )}
  >
    <span className="flex min-w-0 items-center gap-1.5">…</span>
    <Icon
      name="ChevronRight"
      aria-hidden
      className={cn("size-3.5 shrink-0 group-data-[state=open]:rotate-90", DISCLOSURE_CHEVRON_TRANSITION)}
    />
  </CollapsibleTrigger>
  <CollapsibleContent>…</CollapsibleContent>
</Collapsible>
```

| Hand-built | `Collapsible` |
| --- | --- |
| `aria-expanded` and `onClick` on the button | `open` and `onOpenChange` on `Collapsible`; `CollapsibleTrigger` sets `aria-expanded` and `aria-controls` |
| `aria-controls={detailId}` and `id={detailId}` (`sync-notice.tsx:141`, `:189`) | Drop both; the trigger points at `CollapsibleContent` itself. |
| A `ChevronDown`/`ChevronRight` or `ChevronUp`/`ChevronDown` swap | One `ChevronRight` with `group-data-[state=open]:rotate-90` (or a `ChevronDown` with `group-data-[state=open]:rotate-180`), `group` on the trigger |
| `getDisclosureRevealClass(open)` and `aria-hidden` on the content wrapper, or a local wrapper of it (`ContextWindowReveal`, `ThreadContextWindowDetails.tsx:236`) | `CollapsibleContent`. Its children unmount while closed. Keep `ContextWindowReveal` while `ThreadContextWindowIndicator.tsx:171` still uses it. |
| A body that renders only while open, with its own `id` (`{open ? <div id={bodyId} className="stm-run-body">…</div> : null}`, `MachinePage.tsx:254`) | `CollapsibleContent` around the body; drop the guard, `bodyId` and `aria-controls`. |
| A hand-drawn `svg` chevron turned by `expanded && "rotate-90"` (`ThreadContextWindowDetails.tsx:193`) | Keep the `svg`; replace the condition with `group-data-[state=open]:rotate-90` and put `group` on the trigger. A row with no items stays a plain `div` outside `Collapsible`. |
| The row sits in an `li` (`MachinePage.tsx:214`) | `Collapsible asChild` around the `li`, so the list keeps its items. |
| The revealed line sits inside the button (`plugins/provider-usage/app.tsx:344`, the reset time under a meter row) | Move it out: `CollapsibleTrigger asChild` wraps the meter row only and `CollapsibleContent` follows it. Keep the subgrid by putting `col-span-full grid grid-cols-subgrid` on `Collapsible`, the trigger and the content. |
| A whole header row that also holds other buttons (`sync-notice.tsx:138`, next to Dismiss; the run card's meta and Open run, `MachinePage.tsx:234`, `:250`) | `CollapsibleTrigger asChild` on the row button only; the other buttons stay siblings inside `Collapsible`. |

### Native `<details>` section

```tsx
// Before: plugins/chat-importer/src/ui/ChatImportPanel.tsx:535
<details className="border-t border-border px-4 py-2.5 text-xs text-muted-foreground">
  <summary className="cursor-pointer select-none hover:text-foreground">Skipped files</summary>
  <ul className="mt-1.5 space-y-0.5">…</ul>
</details>

// After
const [skippedOpen, setSkippedOpen] = useState(false);
…
<CollapsibleSection
  title="Skipped files"
  open={skippedOpen}
  onOpenChange={setSkippedOpen}
  className="border-t border-border px-2 py-1"
  contentClassName="max-h-48 overflow-y-auto"
>
  <ul className="space-y-0.5 px-2 pb-1.5 text-xs text-muted-foreground">…</ul>
</CollapsibleSection>
```

Do not add `count` here: `data.dropped` holds one entry per provider and reason, each with its own `count`, so its length is not a number of files.

### Native `<details>` reveal

```tsx
// Before: plugins/automations/workflow-panel.tsx:496
<details className="group" open={text ? true : undefined}>
  <summary className={`${summaryRow} h-6 w-fit rounded-md px-2 -ml-2 text-xs text-muted-foreground outline-none hover:bg-state-hover … pointer-coarse:h-9`}>
    <Icon name="Code" className="size-3.5" aria-hidden />
    Paste JSON instead
    <Icon name="ChevronDown" className={cn("size-3.5 shrink-0 group-open:rotate-180", DISCLOSURE_CHEVRON_TRANSITION)} />
  </summary>
  …
</details>

// After
const [pasteOpen, setPasteOpen] = useState(false);
…
<Collapsible open={pasteOpen || Boolean(text)} onOpenChange={setPasteOpen}>
  <CollapsibleTrigger asChild>
    <Button variant="ghost" size="sm" className="group -ml-2">
      <Icon name="Code" aria-hidden />
      Paste JSON instead
      <Icon name="ChevronDown" aria-hidden className={cn("group-data-[state=open]:rotate-180", DISCLOSURE_CHEVRON_TRANSITION)} />
    </Button>
  </CollapsibleTrigger>
  <CollapsibleContent>…</CollapsibleContent>
</Collapsible>
```

| `<details>` | `Collapsible` |
| --- | --- |
| `<details>` | `<Collapsible>`. It renders a `div` and passes `className` through. |
| `open` written as a bare attribute | `defaultOpen` |
| `open={cond ? true : undefined}` (forced open while something holds) | `open={cond || userOpen}` with `onOpenChange={setUserOpen}` |
| `onToggle={(e) => f(e.currentTarget.open)}` | `onOpenChange={f}` |
| A `ref` that sets `.open = false` | Controlled `open` state |
| A `ref` on the `summary` used to give focus back (`plugins/automations/src/bot-access-review.tsx:233`) | `CollapsibleTrigger asChild` around a `Button` that takes the `ref`. `CollapsibleSection` and `CollapsibleSectionHeader` do not forward a ref to their toggle, so a titled group that needs one uses `Collapsible` with a trigger styled by `SECTION_TITLE_CLASS`. |
| `open` on a `details` that becomes `CollapsibleSection` (`plugins/storage-retention/app.tsx:2328`) | `CollapsibleSection` has no `defaultOpen`; it is controlled only. Start the state open: `const [open, setOpen] = useState(true)`. |
| A summary `onClick` that calls `preventDefault()` to keep the fold open while searching (`plugins/storage-retention/src/worktrees/app.tsx:1487`) | `open={forced || expanded}`, as for a forced-open `details` |
| A title and a state word or hint in the `summary` (`standalone-plugins/sentry/src/ui/view.tsx:950`, `.wt-disclosure` hints) | `title` and `description` on `CollapsibleSection`; a number goes in `count` |
| An Escape handler on the `details` (`plugins/automations/src/bot-event-rule.tsx:392`, `closeDetails` at `:506`) | Keep it as `onKeyDown` on `Collapsible`: close with `setOpen(false)` and focus the trigger. Collapsible has no Escape handling of its own. |
| `<summary>` | `<CollapsibleTrigger>`, or `CollapsibleTrigger asChild` around a `Button`. It is a real `button` with `aria-expanded`. |
| `group-open:rotate-90`, `[open]>summary` chevron rules | `group` on the trigger and `group-data-[state=open]:rotate-90` |
| `list-none`, `[&::-webkit-details-marker]:hidden`, `cursor-pointer`, `select-none` on the summary | Drop them. |
| Everything after the `summary` | Inside `<CollapsibleContent>`. Its children unmount while closed, so drop guards such as `{dataOpen && …}` (`standalone-plugins/stats/components/stats-chart.tsx:301`). |
| Plugin CSS for `summary`, `[open]` and `::-webkit-details-marker` | Delete the rules once no `details` is left. |

A `details` that wraps a whole card (`plugins/automations/workflow-runs.tsx:127`, `plugins/team-chat/app/SlackImportView.tsx:1400`, `:1853`) becomes `<Card variant="flat">` around a `CollapsibleSection`; see [Cards](cards.md). This page owns those folds and counts them on their `summary`.

### Local section component

Replace the body of the local component with the shared part, keep its name and props for one change, then inline it in a second change.

```tsx
// Before: standalone-plugins/workspace-github/components/inspector.tsx:291
function InspectorSection({ label, count, aside, children }) {
  return (
    <section className="border-t border-border-seam px-4 py-3">
      <div className="mb-2 flex items-center gap-1.5">
        <SectionLabel>{label}</SectionLabel>
        {count === undefined ? null : <CountChip>{count}</CountChip>}
        {aside === undefined ? null : <span className="ml-auto text-xs">{aside}</span>}
      </div>
      {children}
    </section>
  );
}

// After
function InspectorSection({ label, count, countLabel, aside, children }) {
  return (
    <section aria-label={label} className="border-t border-border-seam px-2 py-3">
      <SectionHeader title={label} count={count} countLabel={countLabel} actions={aside} className="mb-1" />
      <div className="px-2">{children}</div>
    </section>
  );
}
```

| Local component | File | Becomes |
| --- | --- | --- |
| `InfoSection` (`InfoSectionHeading` at `:89`) | `apps/app/src/components/secondary-panel/info/info-list.tsx:169` | `CollapsibleSection`. `InfoCountPill` becomes `count` (see [Count badges](count-badges.md)). |
| `InfoSubheading` | `apps/app/src/components/secondary-panel/info/info-list.tsx:144` | `SectionHeader` with `count`, `countLabel` and `actions={trailing}`, in place of its `label · count` line in `text-2xs`. |
| `SidebarSection` | `plugins/tasks/shell/sidebar.tsx:89` | `CollapsibleSection`; it already uses `SECTION_COUNT_CLASS`. |
| `StatusGroupHeader` | `plugins/tasks/views/list/status-group.tsx:13` | `CollapsibleSectionHeader` with `className` for the sticky row and its `border-b`. |
| `SectionHeader` (local) | `standalone-plugins/chat-groups/app.tsx:266` | `CollapsibleSectionHeader`; delete its plugin CSS. |
| `GroupHeading` | `standalone-plugins/chat-topics/components/feed.tsx:1691` | `CollapsibleSectionHeader`. It is an `h3` with drag props; keep the `h3` around your own row if the drag handle needs it (see Open questions). |
| `MemberHeading` | `standalone-plugins/chat-topics/components/feed.tsx:1737` | `CollapsibleSectionHeader` with `count` and `countLabel` for the foldable Inbox sections, `SectionHeader` for the others. It is an `h4` around a `button.ctf-shelf-toggle`; delete `.ctf-shelf-toggle`, `.ctf-shelf-chevron` and `.ctf-heading-count` once both headings move. |
| `Section` | `standalone-plugins/state-machines/src/ui/inspector/fields.tsx:285` | `CollapsibleSection`, or `SectionHeader` when `collapsible` is false. Delete `.stm-section-toggle` and `.stm-section-chevron` (`src/styles/inspector.css:273`). |
| `SectionLabel` | `standalone-plugins/glance/components/card.tsx:212` | `SectionHeader` with `count`, or `<h3 className={SECTION_TITLE_CLASS}>` when it must stay a heading. |
| `SectionLabel` | `standalone-plugins/workspace-github/components/glyphs.tsx:230` | Delete it with `InspectorSection`, its only user (`inspector.tsx:305`). Not counted on its own. |
| `InspectorSection` | `standalone-plugins/workspace-github/components/inspector.tsx:291` | `SectionHeader`, as above. |

### Uppercase group title

```tsx
// Before: standalone-plugins/glance/components/card.tsx:939
<h3 className="text-2xs font-medium uppercase tracking-wide text-subtle-foreground">Last reported</h3>

// After
<h3 className={SECTION_TITLE_CLASS}>Last reported</h3>
```

Keep the heading element and its level. Drop `uppercase`, `tracking-*`, the size, weight and colour. Keep layout classes with `cn(SECTION_TITLE_CLASS, "px-4")`. When the title has a count or buttons beside it and does not need to be a heading, use `SectionHeader`. The look changes from 10 px subtle capitals to 12 px muted semibold sentence case.

For a title styled in plugin CSS (`.wd-group`, `.ct-items-heading`, `.stm-micro-label`), put `SECTION_TITLE_CLASS` on the element, move its margins to Tailwind classes, and delete the rule's `font-size`, `font-weight`, `letter-spacing`, `text-transform` and `color`. `.wd-group` also draws a 1 px `--border-seam` line after the text in `::after`; keep that rule, or draw the line as a child element. `.stm-micro-label` is styled twice, on its own (`chrome.css:365`) and in a selector list with `.stm-eyebrow` (`inspector.css:150`); remove it from both. It is also used for two field labels (`StateInspector.tsx:463`, `:519`) and a `span` in `ContextEditor.tsx:234`; move those to the field's own label, not to `SECTION_TITLE_CLASS`.

The same goes for `.stm-log-day` (`chrome.css:1025`; keep `position: sticky`, `top`, `padding` and `background`, and the `.stm-run-part .stm-log-day` override at `:587`, which only unsticks it inside a run card), `.stm-brief-card-num` (`overview.css:368`; when the brief cards move to `Card`, use `CardTitle` instead) and the island titles of the canvas outline (`.cnv-outline-island-head h3`, `standalone-plugins/canvas/app.css:1324`). The outline title loses the island's accent colour; the `.cnv-island-pip` beside it keeps it. For the "Workspace" title of the Sentry project nav (`standalone-plugins/sentry/src/ui/view.tsx:472`), replace `className="sentry-eyebrow"` with `SECTION_TITLE_CLASS`, move the margins of `.sentry-project-nav > .sentry-eyebrow` (`style.css:228`) to Tailwind classes and delete that rule. `.sentry-eyebrow` itself stays for the kickers (Leave alone).

### Plain group title with a bare count

```tsx
// Before: plugins/automations/bots-sidebar.tsx:315
<h2 className="flex items-center justify-between px-2.5 pb-1 text-[11px] font-medium text-muted-foreground">
  <span>{section.label}</span>
  <span className="tabular-nums">{section.items.length}</span>
</h2>

// After: keep the heading, give its parts the Section look
<h2 className="flex items-center gap-1.5 px-2.5 pb-1">
  <span className={SECTION_TITLE_CLASS}>{section.label}</span>
  <span className={SECTION_COUNT_CLASS}>
    <span aria-hidden>{section.items.length}</span>
    <span className="sr-only">{`${section.items.length} bots`}</span>
  </span>
</h2>
```

The count moves from the far end to just after the title, as in every Section. If the group does not need a heading element (the `section` around it already has `aria-label`), `<SectionHeader title={section.label} count={section.items.length} countLabel={`${section.items.length} bots`} />` does the same.

### Group title with a trailing rule

```tsx
// Before: standalone-plugins/chat-topics/components/feed.tsx:1767
function SubGroup({ label, motionKey }: { label: string; motionKey: string }) {
  return (
    <p className="ctf-group" data-chat-motion-key={motionKey}>
      <span className="ctf-group-label">{label}</span>
    </p>
  );
}

// After
function SubGroup({ label, motionKey }: { label: string; motionKey: string }) {
  return (
    <p className="ctf-group" data-chat-motion-key={motionKey}>
      <span className={SECTION_TITLE_CLASS}>{label}</span>
    </p>
  );
}
```

In `app.css`, delete `font-size`, `font-weight` and `color` from `.ctf-group` (`:1823`) and delete `.ctf-group-label` (`:1839`); `SECTION_TITLE_CLASS` truncates. Keep `.ctf-group::after` (`:1833`), the line across the list, and the flex layout. Leave `.ctf-kids-divider` (`:1501`, "Earlier chats (N)") to [Dividers](dividers.md), whose labelled divider owns it.

### `DetailsDisclosure`

`plugin-ui.tsx:275` is used four times: once in `PluginUpdatesCard.tsx:197` and three times in `UpdatePluginDialog.tsx` (`:110`, `:174`, `:238`). The "Technical details" use (`UpdatePluginDialog.tsx:110`) moves to `ErrorDetail` with [App parts to share](app-parts-to-share.md). The others become `Card variant="flat"` around a `CollapsibleSection` with `title={summary}` and `defaultExpanded` mapped to the initial `open` state. Then delete `DetailsDisclosure`.

### What changes for people

- A native `details` opens when find-in-page matches text inside it; `CollapsibleContent` unmounts its children while closed, and `CollapsibleSection` keeps them mounted but `inert`, so find-in-page no longer reaches folded text. The `details` move anyway: `DESIGN.md` names `CollapsibleSection` for "a titled group that can fold", gives each pattern one owner and says to delete local copies.
- All-caps tracked titles (ChatSidebar groups, the Team Chat sidebar, Glance, the GitHub workbench, Connect, the shortcut overlay) become 12 px semibold sentence case. That is the catalog's Section look, and `DESIGN.md` keeps type size and case with the component.
- Folds now animate height (350 ms open, 250 ms close; opacity only under Reduce Motion).
- The trigger is a `button` with `aria-expanded`, so screen readers announce "collapsed" and "expanded" the same way everywhere.

## Leave alone

| Sites | Why |
| --- | --- |
| Tree rows: `plugins/monaco-editor/components/FileTreePanel.tsx`, `apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx:163`, `standalone-plugins/workspace-github/components/inspector.tsx:595`, `plugins/docs/app.tsx:2240`, `standalone-plugins/canvas/components/project-switcher.tsx:77` and `project.tsx:3086` (`<details role="treeitem">`, summaries at `:89` and `:3100`, counted by `tree-row-summaries`) | Tree items with their own keyboard model, not sections. |
| `apps/app/src/components/sidebar/AccountCard.tsx:369`, `:441` | Sub-disclosures inside a menu. |
| `standalone-plugins/project-actions/bar-view.tsx:471` (`.pa-menu`), `standalone-plugins/skill-discovery/library-page.tsx:202` (`.sd-filters`, content `position: absolute`) | Menus and popovers built from `details`. [Menus and popovers](menus-and-popovers.md). |
| `plugins/prompt-library/app.tsx:209` local `SectionHeader`, `apps/app/src/components/promptbox/mentions/MentionMenu.tsx:457` `MenuSectionHeader` | Group labels inside a listbox or menu: the menu's own label. [Menus and popovers](menus-and-popovers.md). |
| Inline reveals with nothing left to move: `plugins/account-usage/components/speed-allowance.tsx:31` and `plugins/git/ChangeGroup.tsx:25` (both already on `Collapsible`), and `apps/app/src/components/ui/expandable-line.tsx:35` (`ExpandableLine`, a line of text that unclamps in place when clicked; it reveals no content and no shared part clamps text) | Not group titles, and no hand-built reveal. Swap any `focus-visible:ring-*` for `FOCUS_RING_CLASS` under [Focus rings](focus-rings.md). The context window category rows (`ThreadContextWindowDetails.tsx:220`) are a hand-built reveal and move. |
| Error and technical details: `apps/app/src/components/AppErrorBoundary.tsx:60`, `plugins/automations/workflow-run-history.tsx:221`, `apps/app/src/components/settings/MachinesSettingsSection.tsx:251`, `UpdatePluginDialog.tsx:110` | They become an always-visible `ErrorDetail`. [App parts to share](app-parts-to-share.md). |
| `apps/app/src/components/promptbox/banner/prompt-stack-header.tsx`, `ThreadPromptContextBanner.tsx:326` `ParentThreadSectionToggle` | The composer stack. [Composer stack](../components/prompt-stack-disclosure.md). |
| `apps/app/src/components/ui/disclosure.tsx`, and `TimelineActionRowHeader` (`apps/app/src/components/thread/timeline/TimelineRowHeader.tsx:263`), built from its `COLLAPSIBLE_HEADER_BUTTON_BASE_CLASS` | The timeline row disclosure owner (`CollapsibleHeader`, `ExpandablePanel`) and the timeline row header that shares its classes. They show collapsed content and animate a measured height, which `CollapsibleSection` does not ([App parts](../app-parts.md), Timeline disclosure). |
| `apps/app/src/components/git-diff/GitDiffCardHeader.tsx` | The diff file header; its fold is an icon button. |
| `apps/app/src/views/home-orientation/HomeOrientation.tsx:258` `HomeStatusGroupHeading` | A real heading with levels on the home page. |
| `plugins/tasks/views/detail/sections.tsx:12` `DetailSectionHeading`, `plugins/tasks/views/work/group-header.tsx:78` `WorkGroupHeader` | Own heading rows that already use `SECTION_COUNT_CLASS`, the documented way to get the look with a heading. Their titles (13 px, or 12 px in `text-foreground`) differ from `SECTION_TITLE_CLASS`; changing that is a design call, not a migration. |
| `apps/app/src/components/secondary-panel/launcherRow.tsx:64` `LauncherSectionHeader` | Uses the shared sidebar chrome label, `CHROME_SECTION_LABEL_CLASS`. |
| `apps/app/src/components/pickers/ModelPickerMatrix.tsx`, `apps/app/src/components/settings/ModelPickerSettings.tsx:366` `ProviderGroupLabel` | Labels inside a picker grid. |
| `dt` labels in key and value lists | [Key and value rows](key-value-rows.md). |
| Canvas board labels (`standalone-plugins/canvas/components/board-layer.tsx:423`, `node.tsx:322`) | Labels drawn on the canvas, not page sections. |
| `plugins/team-chat/app/ChannelTimeline.tsx:1414`, `plugins/team-chat/app/ChatMarkdown.tsx` | A timeline divider and message Markdown. |
| `standalone-plugins/inline-ui/chart.tsx:395`, `comparison.tsx:125` | Chart data inside agent-written chat blocks, under the plugin's own `data-omnyo-inline-ui` CSS. Content, not controls ([migration README](README.md#when-a-package-cannot-import-shared-ui-yet)). |
| `plugins/theme-preview` | Specimens of the theme. |
| `apps/app/src/components/ui/settings-section.tsx` and its copy in `plugins/account-pool/app.tsx:497` | [Settings sections](settings-sections.md). |
| `plugins/team-chat/app/ChatSidebar.tsx:1059`, the "Other channels" row | A row inside the Channels list that shows more channels, not a group title. `fold-header-buttons` counts the sidebar's group headers on their buttons and `hand-rotated-section-chevrons` skips the file, so the row is not counted here. |
| Hand-turned `rotate-180` chevrons on show-more and detail toggles (`apps/app/src/components/settings/ShowMoreToggle.tsx:34`, `UpdatesSettingsSection.tsx:1604`, `:1994`, `NewTabFileSearch.tsx:543`, `ThreadContextWindowIndicator.tsx:205`, `ModelPickerMatrix.tsx:814`, `PendingInteractionShell.tsx:180`, `ThreadGoalCard.tsx:148`, `ComposerStatusTray.tsx:225`, `plugins/inline-vis/app.tsx:307`, and the card headers in `plugins/workflows/src/app.tsx:1096` and `plugins/browser-automation/app.tsx:371`) | They reveal content in place under a row or card, not under a group title. No rule counts them. Text toggles belong to [Link buttons](link-buttons.md); the composer ones to [Composer stack](../components/prompt-stack-disclosure.md). A row that reveals its own detail with `getDisclosureRevealClass` (Hand-built reveal, listed by hand above) does move, to `Collapsible`. |
| `.cnv-island-head[data-question="true"] .cnv-island-title` (`standalone-plugins/canvas/app.css:1079`) | The title of an island drawn on the board, in the island's own accent: a canvas object. Its copy in the outline reading view (`.cnv-outline-island-head h3`, `:1324`) titles a list group and moves. |
| Eyebrows above a page title (`.sentry-eyebrow`, `.stats-eyebrow`, `.stm-cause-eyebrow`, counted by `plugin-css-eyebrows`; the Workdesk kicker at `standalone-plugins/workdesk/views.tsx:1103`; the draft date above a draft's title at `plugins/automations/workflow-draft-reader.tsx:248`) | Page kickers, not group titles. `.sentry-eyebrow` also labels each model picker in `standalone-plugins/sentry/src/ui/models.tsx:51`, a field label, not a group title. The one `.sentry-eyebrow` that titles the project nav group (`standalone-plugins/sentry/src/ui/view.tsx:472`) moves. |
| `.ctf-kids-divider` (`standalone-plugins/chat-topics/app.css:1501`, "Earlier chats (N)" at `components/feed.tsx:692`) | The continuation divider inside a chat's sub-chats, a label with a rule after it: [Dividers](dividers.md), labelled divider. |
| `plugins/storage-retention/src/worktrees/app.tsx:1975`, the "Compare with" `details` | A list of branches to compare with, a picker; [Selects](selects.md). `bare-details-summaries` skips the file; its two folds are listed by hand. |
| Count pills on their own | [Count badges](count-badges.md). |

## Check your work

1. Run the tests next to what you changed, through the build queue. For example:
   - `pnpm run queue:run -- --label section-headers -- pnpm --filter @omnyo/app exec vitest run src/components/secondary-panel/info/info-list.test.tsx src/components/plugin/PluginSettings.test.tsx src/components/plugin/management/plugin-ui.test.tsx`
   - `pnpm run queue:run -- --label section-headers -- pnpm --dir plugins/connect exec vitest run app.test.tsx`
   - `pnpm run queue:run -- --label section-headers -- pnpm --dir plugins/automations exec vitest run src/bot-event-rule.test.tsx`
   - `pnpm run queue:run -- --label section-headers -- pnpm --dir standalone-plugins/chat-topics exec vitest run tests/feed.test.ts`
2. Search the tests for queries that only work on `details`: `rg -n 'details|summary|\.open\b|toggle' <folder> -g '*.test.*'`. A `fireEvent.click(summary)` becomes a click on the trigger button, and `details.open` becomes `aria-expanded`.
3. Open the catalog (`pnpm --filter @omnyo/app storybook`), Components → Section, and compare header height, title size and chevron with your screen.
4. Light and dark: the toggle hover fill is `--state-hover` in both.
5. Coarse pointer (catalog Tablet or Phone frame): the toggle is at least 40 px high, and `xs` actions 36 px.
6. Forced colours (DevTools → Rendering → `forced-colors: active`): the focus ring shows as `Highlight`; the count pill keeps its text.
7. Keyboard: Tab reaches the toggle, Return and Space fold it, and Tab skips folded content. Where the old `details` had an Escape handler, Escape still closes it.
8. Turn on Reduce Motion: folds fade without a height animation.
9. Rerun `node scripts/design-system-inventory.mjs` and commit the smaller inventory.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "hand-rotated-section-chevrons",
      "pattern": "(?<![\\w-])rotate-90\\b",
      "flags": "",
      "unless": "group-open|group-data-\\[state=open\\]|\\[data-state=open\\]",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/ui/disclosure.tsx",
        "apps/app/src/components/secondary-panel/info/info-list.tsx",
        "plugins/tasks/shell/sidebar.tsx",
        "plugins/tasks/views/list/status-group.tsx",
        "plugins/team-chat/app/ChatSidebar.tsx",
        "plugins/connect/app.tsx",
        "plugins/monaco-editor/components/FileTreePanel.tsx",
        "plugins/docs/app.tsx",
        "standalone-plugins/workspace-github/components/inspector.tsx",
        "apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx",
        "apps/app/src/components/sidebar/AccountCard.tsx",
        "apps/app/src/components/thread/timeline/ThreadContextWindowDetails.tsx",
        "plugins/account-usage/components/speed-allowance.tsx",
        "plugins/theme-preview",
        "apps/app/src/components/settings/MachinesSettingsSection.tsx",
        "apps/app/src/components/git-diff/GitDiffCardHeader.tsx"
      ],
      "note": "A chevron turned 90 degrees by local state on a hand-made group header that is not a raw button, such as the CollapsibleTrigger in PluginSettings.tsx. Becomes CollapsibleSectionHeader, CollapsibleSection, or group-data-[state=open]:rotate-90 on a Collapsible kept for its richer trigger. Files whose header buttons are counted by fold-header-buttons or listed by hand, tree rows, menus and reveals already on Collapsible are excluded."
    },
    {
      "id": "native-details",
      "tag": "summary",
      "pattern": "className=(?:\"[^\"]*\\b(?:cursor-|min-h-)|\\{)",
      "flags": "",
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/AppErrorBoundary.tsx",
        "plugins/automations/workflow-run-history.tsx"
      ],
      "note": "The summary of a fold built on the browser's details, styled with Tailwind classes (cursor-pointer, min-h-*) or a class constant (control, action, hit, summaryRow). A titled group becomes CollapsibleSection; a short reveal becomes Collapsible with a Button trigger. A details and its summary are one site, counted on the summary. The error details in AppErrorBoundary and workflow-run-history are App parts to share's."
    },
    {
      "id": "bare-details-summaries",
      "tag": "summary",
      "pattern": "^<summary(?: ref=\\{\\w+\\})?>$",
      "flags": "",
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "standalone-plugins/inline-ui",
        "standalone-plugins/canvas/components/project.tsx",
        "plugins/storage-retention/src/worktrees/app.tsx"
      ],
      "note": "A summary with no class of its own, styled by its container ([&_summary] in Tailwind) or by plugin CSS (.sentry-panel summary, .cnv-editor-section > summary, .wd-row summary, .sd-pack-*, .stm-disclosure). Same recipes as native-details; delete the plugin's summary, [open] and ::-webkit-details-marker rules with the last details. Excluded: chat-block data in inline-ui, and two files listed by hand (the canvas project panel, whose other summaries are tree rows, and the worktrees app, whose Compare with details is the Selects family's)."
    },
    {
      "id": "plugin-css-details-summaries",
      "tag": "summary",
      "pattern": "className=\"(?:wt-disclosure|wt-project-heading|sd-pack-skill-summary|ct-task-chat-title)\\b",
      "flags": "",
      "paths": ["plugins/storage-retention", "standalone-plugins"],
      "note": "A summary with its own plugin class: .wt-disclosure (chevron, hint and count), .wt-project-heading, .sd-pack-skill-summary, .ct-task-chat-title. CollapsibleSection with title, description and count, or CollapsibleSectionHeader where the body is laid out by hand; delete the class's rules with its last user."
    },
    {
      "id": "fold-header-buttons",
      "tag": "button",
      "pattern": "^(?=.*\\baria-expanded=)(?=.*(?:\\bgroup/(?:sidebar-section|status-group|heading)\\b|\\buppercase tracking-wider\\b))",
      "flags": "",
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "A raw button that folds a group, drawn in Tailwind: the toggles of the local section components InfoSectionHeading (info-list.tsx), SidebarSection and StatusGroupHeader (tasks), and the all-caps Starred, Channels and Direct messages headers of the Team Chat sidebar. CollapsibleSection, or CollapsibleSectionHeader with controlsId where the body is laid out apart (the Team Chat groups, StatusGroupHeader). Their files' chevrons and component lines are not counted again."
    },
    {
      "id": "plugin-css-fold-headers",
      "tag": "button",
      "pattern": "className=\"(?:bt-heading|cg-section-heading|cg-group-heading|ct-project-button|ct-section|ct-group-button|ctf-shelf-toggle|stm-section-toggle)\"",
      "flags": "",
      "paths": ["standalone-plugins"],
      "note": "A folding group header styled in plugin CSS, with a ChevronRight/ChevronDown swap or a CSS-turned chevron and, except State Machines' Section, a count: Branch Tree, Chat Groups (including its local SectionHeader), Chat Topics (including GroupHeading and MemberHeading) and State Machines (fields.tsx Section). CollapsibleSectionHeader with count; a header inside a heading element keeps its button and takes SECTION_TITLE_CLASS and SECTION_COUNT_CLASS (see Open questions). Delete the class's rules. The State Machines run card toggle (.stm-run-toggle) is a hand-built reveal, listed by hand."
    },
    {
      "id": "local-section-components",
      "pattern": "^\\s*(?:export\\s+)?function\\s+(?:InfoSection|SidebarSection|StatusGroupHeader|GroupHeading|MemberHeading|SectionHeader|SectionLabel|InspectorSection|Section)\\s*\\(",
      "flags": "",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/prompt-library/app.tsx",
        "apps/app/src/components/secondary-panel/info/info-list.tsx",
        "plugins/tasks/shell/sidebar.tsx",
        "plugins/tasks/views/list/status-group.tsx",
        "standalone-plugins/chat-groups/app.tsx",
        "standalone-plugins/chat-topics/components/feed.tsx",
        "standalone-plugins/state-machines/src/ui/inspector/fields.tsx",
        "standalone-plugins/workspace-github/components/glyphs.tsx"
      ],
      "note": "A local section header component that does not fold. Replace its body with SectionHeader, then inline it. The folding ones (InfoSection, SidebarSection, StatusGroupHeader, Chat Groups' SectionHeader, GroupHeading, MemberHeading, State Machines' Section) are counted on their toggle button by fold-header-buttons and plugin-css-fold-headers. The GitHub SectionLabel (glyphs.tsx) is used only by InspectorSection and is deleted with it, so it is not counted again."
    },
    {
      "id": "uppercase-section-headings",
      "pattern": "<h[2-6]\\b[^>]*className=\"[^\"]*(?<![\\w:-])uppercase(?![\\w-])",
      "flags": "",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/plugin-api-docs/src/wireframes.tsx"
      ],
      "note": "An all-caps heading used as a group title. Keep the heading element and give it SECTION_TITLE_CLASS, or use SectionHeader."
    },
    {
      "id": "plugin-css-uppercase-titles",
      "pattern": "^\\.(?:wd-group|ct-items-heading|stm-micro-label|stm-log-day|stm-brief-card-num|cnv-outline-island-head h3)\\s*[,{]",
      "flags": "",
      "fileTypes": ["css"],
      "paths": ["standalone-plugins"],
      "note": "An all-caps group title styled in plugin CSS: .wd-group, .ct-items-heading, .stm-micro-label, the sticky .stm-log-day, the .stm-brief-card-num card titles and the island titles of the canvas outline. Give the element SECTION_TITLE_CLASS and delete the type rules."
    },
    {
      "id": "plugin-css-rule-titles",
      "pattern": "^\\.ctf-group\\s*\\{",
      "flags": "",
      "fileTypes": ["css"],
      "paths": ["standalone-plugins"],
      "note": "A group title with a 1 px line after it in ::after, styled in plugin CSS: .ctf-group (SubGroup, chat-topics feed.tsx:1767). SECTION_TITLE_CLASS on the label; keep the ::after line and the layout, delete the type declarations and .ctf-group-label. The continuation divider .ctf-kids-divider (\"Earlier chats (N)\") is Dividers' labelled divider."
    },
    {
      "id": "tree-row-summaries",
      "tag": "summary",
      "pattern": "^<summary tabIndex=\\{-1\\}>$",
      "flags": "",
      "paths": ["standalone-plugins/canvas"],
      "leave": true,
      "note": "The summary of a details with role=\"treeitem\" in the canvas project tree (project-switcher.tsx:77, project.tsx:3086): a tree row with its own keyboard model (tabIndex -1, aria-expanded synced in onToggle), not a section."
    },
    {
      "id": "timeline-row-disclosure",
      "tag": "button",
      "pattern": "COLLAPSIBLE_HEADER_BUTTON_BASE_CLASS|className=\\{rootClassName\\}",
      "flags": "",
      "paths": ["apps/app/src/components/thread/timeline", "apps/app/src/components/ui/disclosure.tsx"],
      "leave": true,
      "note": "CollapsibleHeader's toggle in disclosure.tsx and TimelineActionRowHeader, built from its COLLAPSIBLE_HEADER_BUTTON_BASE_CLASS and tone classes: the timeline row disclosure, an app part of its own (app-parts.md, Timeline disclosure) that shows collapsed content and animates a measured height, which CollapsibleSection cannot. Not a section header."
    },
    {
      "id": "plugin-css-eyebrows",
      "pattern": "^(?::where\\(\\.sentry-panel\\) )?\\.(?:sentry-eyebrow|stm-cause-eyebrow|stats-eyebrow)\\s*\\{",
      "flags": "",
      "fileTypes": ["css"],
      "paths": ["standalone-plugins"],
      "leave": true,
      "note": "All-caps kickers above a page, card, dialog or cause title (.sentry-eyebrow above the Add project dialog title, an investigation's exception type and a project's or the Auto-Solve card's title, .stm-cause-eyebrow above the cause, .stats-eyebrow above the Stats h1 and h2): page kickers, not group titles. .sentry-eyebrow also labels the model pickers in models.tsx:51, a field label. The one .sentry-eyebrow that titles a nav group (view.tsx:472) is listed by hand to move."
    }
  ],
  "sites": [
    {"file": "standalone-plugins/workspace-github/components/review-browser.tsx", "symbol": "Fold file diff", "lines": [425], "note": "Use a collapsible header for the path. Preserve the focus ref and expanded state."},
    {
      "file": "apps/app/src/components/plugin/management/plugin-ui.tsx",
      "symbol": "DetailsDisclosure (line 275)",
      "note": "A local Collapsible with its own trigger look and a rotate-180 chevron. Card variant=\"flat\" around CollapsibleSection; the Technical details use moves to ErrorDetail."
    },
    {
      "file": "standalone-plugins/workspace-github/components/workbench.tsx",
      "symbol": "repository group header (h3 at line 821)",
      "note": "Sticky h3 around a button with aria-expanded, arrow-key handling and a -rotate-90 ChevronDown. CollapsibleSectionHeader with leading for the repository icon and className for the sticky row, or, while the heading question is open, keep the toggle and take SECTION_TITLE_CLASS and SECTION_COUNT_CLASS.",
      "lines": [825]
    },
    {
      "file": "standalone-plugins/canvas/components/project.tsx",
      "symbol": "Archived sections and Resolved chats groups (details.cnv-project-panel-group, lines 3299 and 3364)",
      "note": "CollapsibleSection with count; delete the .cnv-project-panel-group summary rules in project.css. The file's other summaries (line 3120) are tree rows and stay.",
      "lines": [3298, 3363]
    },
    {
      "file": "plugins/storage-retention/src/worktrees/app.tsx",
      "symbol": "Cleanup details and Skipped worktrees folds (details at lines 377 and 1161)",
      "note": "Bare summaries styled by the .wt-app details rules. Collapsible with CollapsibleTrigger and CollapsibleContent. The file's Compare with details (line 1975) is a branch list for Selects.",
      "lines": [378, 1162]
    },
    {
      "file": "plugins/connect/app.tsx",
      "symbol": "host group header (button at line 929)",
      "note": "aria-expanded with a ChevronRight turned by !collapsed (line 950), a StatusDot, the host name and a count. CollapsibleSectionHeader with leading={<StatusDot />}, count and countLabel, and the Revoke all button in actions; drop the aria-label.",
      "lines": [929]
    },
    {
      "file": "plugins/provider-usage/app.tsx",
      "symbol": "UsageWindow (button at line 344)",
      "note": "The whole meter row is a button with aria-expanded that reveals the reset time inside itself with getDisclosureRevealClass. Collapsible with CollapsibleTrigger asChild on the row and CollapsibleContent for the reset line, in place of showReset.",
      "lines": [344]
    },
    {
      "file": "standalone-plugins/report-bug/app.tsx",
      "symbol": "context disclosure (button at line 976)",
      "note": "aria-expanded, a ChevronDown/ChevronRight swap and content revealed by getDisclosureRevealClass. Collapsible with CollapsibleTrigger and CollapsibleContent.",
      "lines": [946]
    },
    {
      "file": "standalone-plugins/workspace-github/components/sync-notice.tsx",
      "symbol": "notice header row (button at line 138)",
      "note": "aria-expanded, aria-controls and a ChevronUp/ChevronDown swap on the notice's header row. Collapsible open={open} with CollapsibleTrigger asChild on the row and CollapsibleContent for the detail list. The tinted box is Notices'.",
      "lines": [153]
    },
    {
      "file": "apps/app/src/components/secondary-panel/info/info-list.tsx",
      "symbol": "InfoSubheading (line 144)",
      "note": "A local label · count subheading in text-2xs subtle with a tabular count. SectionHeader with count and countLabel, or SECTION_TITLE_CLASS and SECTION_COUNT_CLASS on its own row."
    },
    {
      "file": "plugins/automations/bots-sidebar.tsx",
      "symbol": "bot status group title (h2 at line 315)",
      "note": "A plain h2 group title in text-[11px] with a bare tabular count. Keep the h2; SECTION_TITLE_CLASS on the label and SECTION_COUNT_CLASS on the count."
    },
    {
      "file": "standalone-plugins/sentry/src/ui/view.tsx",
      "symbol": "Workspace nav group title (span.sentry-eyebrow at line 472)",
      "note": "Titles the project nav group, not a kicker above a page title. SECTION_TITLE_CLASS on the span; move the margins of .sentry-project-nav > .sentry-eyebrow (style.css:228) to Tailwind classes and delete that rule."
    },
    {
      "file": "apps/app/src/components/thread/timeline/ThreadContextWindowDetails.tsx",
      "symbol": "context-window category row (button at line 220)",
      "note": "A hand-built reveal: aria-expanded, aria-controls, an svg chevron turned by expanded && \"rotate-90\" (line 203) and ContextWindowReveal, a wrapper of getDisclosureRevealClass. Collapsible with CollapsibleTrigger (group, group-data-[state=open]:rotate-90 on the svg) and CollapsibleContent; a row with no items stays a plain div. ContextWindowReveal stays while ThreadContextWindowIndicator uses it. Its ring is Focus rings'.",
      "lines": [220]
    },
    {
      "file": "standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx",
      "symbol": "run card toggle (button.stm-run-toggle at line 216)",
      "note": "A run card's head row: aria-expanded, aria-controls, a ChevronRight/ChevronDown swap, a StatusDot, the state title and a toned status word, with a body (RunDetail) rendered only while open. A hand-built reveal, not a group header: Collapsible asChild on the li, CollapsibleTrigger asChild on this button, one ChevronRight with group-data-[state=open]:rotate-90, CollapsibleContent for .stm-run-body in place of the open guard and bodyId. The meta and Open run stay beside the trigger. Delete .stm-run-chevron; the card (.stm-run) is Cards'.",
      "lines": [590]
    },
    {
      "file": "apps/app/src/components/ui/expandable-line.tsx",
      "symbol": "ExpandableLine (button at line 35)",
      "note": "Leave: the clamp-and-expand line of text. The button is the text itself (select-text) and unclamps in place, ignoring clicks that end a selection; not a group title, and no shared part clamps text.",
      "lines": [35],
      "leave": true
    },
    {
      "file": "standalone-plugins/inline-ui/chart.tsx",
      "symbol": "chart data details (summary at line 399)",
      "note": "Leave: chart data inside an agent-written chat block, under the plugin's own data-omnyo-inline-ui CSS. Content, not a control.",
      "lines": [399],
      "leave": true
    },
    {
      "file": "standalone-plugins/inline-ui/comparison.tsx",
      "symbol": "comparison data details (summary at line 126)",
      "note": "Leave: the comparison's data table inside an agent-written chat block. Content, not a control.",
      "lines": [126],
      "leave": true
    },
    {
      "file": "plugins/automations/workflow-draft-reader.tsx",
      "symbol": "draft date kicker (p at line 248)",
      "note": "Leave: an all-caps date or Draft N kicker above the draft's serif title. A page kicker, not a group title.",
      "leave": true
    },
    {"file": "apps/app/src/components/sidebar/AppNavRail.tsx", "symbol": "App group", "lines": [989], "note": "Use the shared section headers pattern."},
    {"file": "standalone-plugins/chat-topics/app.tsx", "symbol": "Chat section", "lines": [1665], "note": "Use the shared section headers pattern."},
    {"file": "standalone-plugins/chat-topics/components/feed.tsx", "symbol": "Feed group", "lines": [1870], "note": "Use the shared section headers pattern."},
    {"file": "standalone-plugins/state-machines/src/ui/screens/MachineSettings.tsx", "symbol": "Run settings disclosure", "lines": [146], "note": "Use the shared section headers pattern."}
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**138 matching lines in 88 files** (app 15 · plugins 63 · standalone plugins 60), plus 18 listed by hand.

### `hand-rotated-section-chevrons` — 1 lines in 1 files

A chevron turned 90 degrees by local state on a hand-made group header that is not a raw button, such as the CollapsibleTrigger in PluginSettings.tsx. Becomes CollapsibleSectionHeader, CollapsibleSection, or group-data-[state=open]:rotate-90 on a Collapsible kept for its richer trigger. Files whose header buttons are counted by fold-header-buttons or listed by hand, tree rows, menus and reveals already on Collapsible are excluded.

| File | Lines |
| --- | --- |
| [apps/app/src/components/plugin/PluginSettings.tsx](../../../apps/app/src/components/plugin/PluginSettings.tsx) | 636 |

### `native-details` — 64 elements in 40 files

The summary of a fold built on the browser's details, styled with Tailwind classes (cursor-pointer, min-h-*) or a class constant (control, action, hit, summaryRow). A titled group becomes CollapsibleSection; a short reveal becomes Collapsible with a Button trigger. A details and its summary are one site, counted on the summary. The error details in AppErrorBoundary and workflow-run-history are App parts to share's.

| File | Lines |
| --- | --- |
| [apps/app/src/components/git-diff/DiffReview.tsx](../../../apps/app/src/components/git-diff/DiffReview.tsx) | 731, 1017 |
| [apps/app/src/components/machines/MachineAccessPermissions.tsx](../../../apps/app/src/components/machines/MachineAccessPermissions.tsx) | 353, 426, 443 |
| [apps/app/src/components/machines/MachineHealthMonitor.tsx](../../../apps/app/src/components/machines/MachineHealthMonitor.tsx) | 237 |
| [apps/app/src/components/onboarding/OnboardingFlow.tsx](../../../apps/app/src/components/onboarding/OnboardingFlow.tsx) | 954 |
| [apps/app/src/components/project/ProjectRepositories.tsx](../../../apps/app/src/components/project/ProjectRepositories.tsx) | 76 |
| [apps/app/src/components/secondary-panel/NewTabContentSearch.tsx](../../../apps/app/src/components/secondary-panel/NewTabContentSearch.tsx) | 469 |
| [apps/app/src/components/settings/CapabilityInventory.tsx](../../../apps/app/src/components/settings/CapabilityInventory.tsx) | 50, 287 |
| [apps/app/src/components/settings/InterfaceDetailSetting.tsx](../../../apps/app/src/components/settings/InterfaceDetailSetting.tsx) | 175 |
| [plugins/automations/bot-home.tsx](../../../plugins/automations/bot-home.tsx) | 466, 542, 628 |
| [plugins/automations/src/bot-access-review.tsx](../../../plugins/automations/src/bot-access-review.tsx) | 142, 1104, 1178 |
| [plugins/automations/src/bot-connector-reply.tsx](../../../plugins/automations/src/bot-connector-reply.tsx) | 809 |
| [plugins/automations/src/bot-event-rule.tsx](../../../plugins/automations/src/bot-event-rule.tsx) | 402, 409, 618 |
| [plugins/automations/src/bot-maintenance-view.tsx](../../../plugins/automations/src/bot-maintenance-view.tsx) | 137 |
| [plugins/automations/src/bot-suggestion-inbox.tsx](../../../plugins/automations/src/bot-suggestion-inbox.tsx) | 357 |
| [plugins/automations/src/bot-upkeep-view.tsx](../../../plugins/automations/src/bot-upkeep-view.tsx) | 233 |
| [plugins/automations/src/bot-usage.tsx](../../../plugins/automations/src/bot-usage.tsx) | 112 |
| [plugins/automations/src/discovery/panel.tsx](../../../plugins/automations/src/discovery/panel.tsx) | 149 |
| [plugins/automations/src/discovery/review.tsx](../../../plugins/automations/src/discovery/review.tsx) | 402 |
| [plugins/automations/src/luna-brief.tsx](../../../plugins/automations/src/luna-brief.tsx) | 364, 806 |
| [plugins/automations/src/luna-routing-panel.tsx](../../../plugins/automations/src/luna-routing-panel.tsx) | 445 |
| [plugins/automations/src/script-machine-panel.tsx](../../../plugins/automations/src/script-machine-panel.tsx) | 139 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 497, 1476 |
| [plugins/automations/workflow-runs.tsx](../../../plugins/automations/workflow-runs.tsx) | 128 |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | 482, 949 |
| [plugins/chat-importer/src/ui/ChatImportPanel.tsx](../../../plugins/chat-importer/src/ui/ChatImportPanel.tsx) | 587, 664 |
| [plugins/chat-importer/src/ui/LiveTranscript.tsx](../../../plugins/chat-importer/src/ui/LiveTranscript.tsx) | 32, 39, 50 |
| [plugins/memory/bot-learning-history.tsx](../../../plugins/memory/bot-learning-history.tsx) | 722, 1176 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 1293, 2302, 2331, 2497 |
| [plugins/tasks/views/work/detail.tsx](../../../plugins/tasks/views/work/detail.tsx) | 329 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 1155 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 1412, 1871 |
| [plugins/workflows/src/worker-history.tsx](../../../plugins/workflows/src/worker-history.tsx) | 330 |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | 62, 768 |
| [standalone-plugins/state-machines/src/ui/instance/StartInstanceDialog.tsx](../../../standalone-plugins/state-machines/src/ui/instance/StartInstanceDialog.tsx) | 326 |
| [standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx](../../../standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx) | 908 |
| [standalone-plugins/stats/components/prompt-cache.tsx](../../../standalone-plugins/stats/components/prompt-cache.tsx) | 61, 89 |
| [standalone-plugins/workspace-github/components/bot-draft.tsx](../../../standalone-plugins/workspace-github/components/bot-draft.tsx) | 197 |
| [standalone-plugins/workspace-github/components/mention-card.tsx](../../../standalone-plugins/workspace-github/components/mention-card.tsx) | 65 |
| [standalone-plugins/workspace-github/components/private-checks.tsx](../../../standalone-plugins/workspace-github/components/private-checks.tsx) | 165 |
| [standalone-plugins/workspace-github/components/review-browser.tsx](../../../standalone-plugins/workspace-github/components/review-browser.tsx) | 33, 396 |

### `bare-details-summaries` — 38 elements in 25 files

A summary with no class of its own, styled by its container ([&_summary] in Tailwind) or by plugin CSS (.sentry-panel summary, .cnv-editor-section > summary, .wd-row summary, .sd-pack-*, .stm-disclosure). Same recipes as native-details; delete the plugin's summary, [open] and ::-webkit-details-marker rules with the last details. Excluded: chat-block data in inline-ui, and two files listed by hand (the canvas project panel, whose other summaries are tree rows, and the worktrees app, whose Compare with details is the Selects family's).

| File | Lines |
| --- | --- |
| [plugins/automations/bot-editor.tsx](../../../plugins/automations/bot-editor.tsx) | 715 |
| [plugins/automations/bot-profiles.tsx](../../../plugins/automations/bot-profiles.tsx) | 468, 717 |
| [plugins/automations/src/bot-access-review.tsx](../../../plugins/automations/src/bot-access-review.tsx) | 233 |
| [plugins/automations/src/bot-schedule-panel.tsx](../../../plugins/automations/src/bot-schedule-panel.tsx) | 399, 423, 771 |
| [plugins/automations/src/luna-routing-panel.tsx](../../../plugins/automations/src/luna-routing-panel.tsx) | 333 |
| [plugins/automations/src/profile-intake.tsx](../../../plugins/automations/src/profile-intake.tsx) | 183, 188 |
| [plugins/team-chat/app/BotPanel.tsx](../../../plugins/team-chat/app/BotPanel.tsx) | 925 |
| [standalone-plugins/canvas/components/bound-module.tsx](../../../standalone-plugins/canvas/components/bound-module.tsx) | 269 |
| [standalone-plugins/canvas/components/connections.tsx](../../../standalone-plugins/canvas/components/connections.tsx) | 65 |
| [standalone-plugins/canvas/components/editor-value.tsx](../../../standalone-plugins/canvas/components/editor-value.tsx) | 24 |
| [standalone-plugins/canvas/components/node-inspector.tsx](../../../standalone-plugins/canvas/components/node-inspector.tsx) | 558, 771 |
| [standalone-plugins/canvas/components/sources.tsx](../../../standalone-plugins/canvas/components/sources.tsx) | 500 |
| [standalone-plugins/sentry/src/ui/investigations.tsx](../../../standalone-plugins/sentry/src/ui/investigations.tsx) | 125 |
| [standalone-plugins/sentry/src/ui/issue-card.tsx](../../../standalone-plugins/sentry/src/ui/issue-card.tsx) | 84 |
| [standalone-plugins/sentry/src/ui/project-setup.tsx](../../../standalone-plugins/sentry/src/ui/project-setup.tsx) | 531 |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | 901, 966, 980, 1104 |
| [standalone-plugins/skill-discovery/curated-browser.tsx](../../../standalone-plugins/skill-discovery/curated-browser.tsx) | 344 |
| [standalone-plugins/skill-discovery/pack-explorer.tsx](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | 209, 758, 909 |
| [standalone-plugins/state-machines/src/ui/attention/CauseSummary.tsx](../../../standalone-plugins/state-machines/src/ui/attention/CauseSummary.tsx) | 96, 148 |
| [standalone-plugins/state-machines/src/ui/attention/TriageDeck.tsx](../../../standalone-plugins/state-machines/src/ui/attention/TriageDeck.tsx) | 482 |
| [standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx](../../../standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx) | 263 |
| [standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx](../../../standalone-plugins/state-machines/src/ui/run/ActiveWork.tsx) | 385 |
| [standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx](../../../standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx) | 490 |
| [standalone-plugins/stats/components/stats-chart.tsx](../../../standalone-plugins/stats/components/stats-chart.tsx) | 300 |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | 379, 703, 1311 |

### `plugin-css-details-summaries` — 7 elements in 4 files

A summary with its own plugin class: .wt-disclosure (chevron, hint and count), .wt-project-heading, .sd-pack-skill-summary, .ct-task-chat-title. CollapsibleSection with title, description and count, or CollapsibleSectionHeader where the body is laid out by hand; delete the class's rules with its last user.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | 1193, 1217, 1487 |
| [plugins/storage-retention/src/worktrees/git-retention-panel.tsx](../../../plugins/storage-retention/src/worktrees/git-retention-panel.tsx) | 244 |
| [standalone-plugins/chat-topics/components/task-overview.tsx](../../../standalone-plugins/chat-topics/components/task-overview.tsx) | 91 |
| [standalone-plugins/skill-discovery/pack-explorer.tsx](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | 192, 253 |

### `fold-header-buttons` — 6 elements in 4 files

A raw button that folds a group, drawn in Tailwind: the toggles of the local section components InfoSectionHeading (info-list.tsx), SidebarSection and StatusGroupHeader (tasks), and the all-caps Starred, Channels and Direct messages headers of the Team Chat sidebar. CollapsibleSection, or CollapsibleSectionHeader with controlsId where the body is laid out apart (the Team Chat groups, StatusGroupHeader). Their files' chevrons and component lines are not counted again.

| File | Lines |
| --- | --- |
| [apps/app/src/components/secondary-panel/info/info-list.tsx](../../../apps/app/src/components/secondary-panel/info/info-list.tsx) | 107 |
| [plugins/tasks/shell/sidebar.tsx](../../../plugins/tasks/shell/sidebar.tsx) | 112 |
| [plugins/tasks/views/list/status-group.tsx](../../../plugins/tasks/views/list/status-group.tsx) | 33 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 913, 1013, 1228 |

### `plugin-css-fold-headers` — 6 elements in 5 files

A folding group header styled in plugin CSS, with a ChevronRight/ChevronDown swap or a CSS-turned chevron and, except State Machines' Section, a count: Branch Tree, Chat Groups (including its local SectionHeader), Chat Topics (including GroupHeading and MemberHeading) and State Machines (fields.tsx Section). CollapsibleSectionHeader with count; a header inside a heading element keeps its button and takes SECTION_TITLE_CLASS and SECTION_COUNT_CLASS (see Open questions). Delete the class's rules. The State Machines run card toggle (.stm-run-toggle) is a hand-built reveal, listed by hand.

| File | Lines |
| --- | --- |
| [standalone-plugins/branch-tree/app.tsx](../../../standalone-plugins/branch-tree/app.tsx) | 744 |
| [standalone-plugins/chat-groups/app.tsx](../../../standalone-plugins/chat-groups/app.tsx) | 273, 941 |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | 1632 |
| [standalone-plugins/chat-topics/components/chat-group-row.tsx](../../../standalone-plugins/chat-topics/components/chat-group-row.tsx) | 83 |
| [standalone-plugins/state-machines/src/ui/inspector/fields.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/fields.tsx) | 307 |

### `local-section-components` — 1 lines in 1 files

A local section header component that does not fold. Replace its body with SectionHeader, then inline it. The folding ones (InfoSection, SidebarSection, StatusGroupHeader, Chat Groups' SectionHeader, GroupHeading, MemberHeading, State Machines' Section) are counted on their toggle button by fold-header-buttons and plugin-css-fold-headers. The GitHub SectionLabel (glyphs.tsx) is used only by InspectorSection and is deleted with it, so it is not counted again.

| File | Lines |
| --- | --- |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | 304 |

### `uppercase-section-headings` — 7 lines in 6 files

An all-caps heading used as a group title. Keep the heading element and give it SECTION_TITLE_CLASS, or use SectionHeader.

| File | Lines |
| --- | --- |
| [apps/app/src/components/commands/AppCommandShortcutOverlay.tsx](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) | 783 |
| [plugins/connect/app.tsx](../../../plugins/connect/app.tsx) | 903 |
| [plugins/plugin-api-docs/src/product-map.tsx](../../../plugins/plugin-api-docs/src/product-map.tsx) | 244 |
| [standalone-plugins/canvas/components/outline.tsx](../../../standalone-plugins/canvas/components/outline.tsx) | 91 |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | 1064 |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | 191, 298 |

### `plugin-css-uppercase-titles` — 7 lines in 6 files

An all-caps group title styled in plugin CSS: .wd-group, .ct-items-heading, .stm-micro-label, the sticky .stm-log-day, the .stm-brief-card-num card titles and the island titles of the canvas outline. Give the element SECTION_TITLE_CLASS and delete the type rules.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 1247 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 2408 |
| [standalone-plugins/state-machines/src/styles/chrome.css](../../../standalone-plugins/state-machines/src/styles/chrome.css) | 366, 1028 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 150 |
| [standalone-plugins/state-machines/src/styles/overview.css](../../../standalone-plugins/state-machines/src/styles/overview.css) | 368 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 693 |

### `plugin-css-rule-titles` — 1 lines in 1 files

A group title with a 1 px line after it in ::after, styled in plugin CSS: .ctf-group (SubGroup, chat-topics feed.tsx:1767). SECTION_TITLE_CLASS on the label; keep the ::after line and the layout, delete the type declarations and .ctf-group-label. The continuation divider .ctf-kids-divider ("Earlier chats (N)") is Dividers' labelled divider.

| File | Lines |
| --- | --- |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 1967 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/workspace-github/components/review-browser.tsx](../../../standalone-plugins/workspace-github/components/review-browser.tsx) | `Fold file diff`, lines 425 | Use a collapsible header for the path. Preserve the focus ref and expanded state. |
| [apps/app/src/components/plugin/management/plugin-ui.tsx](../../../apps/app/src/components/plugin/management/plugin-ui.tsx) | `DetailsDisclosure (line 275)` | A local Collapsible with its own trigger look and a rotate-180 chevron. Card variant="flat" around CollapsibleSection; the Technical details use moves to ErrorDetail. |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | `repository group header (h3 at line 821)`, lines 825 | Sticky h3 around a button with aria-expanded, arrow-key handling and a -rotate-90 ChevronDown. CollapsibleSectionHeader with leading for the repository icon and className for the sticky row, or, while the heading question is open, keep the toggle and take SECTION_TITLE_CLASS and SECTION_COUNT_CLASS. |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | `Archived sections and Resolved chats groups (details.cnv-project-panel-group, lines 3299 and 3364)`, lines 3298, 3363 | CollapsibleSection with count; delete the .cnv-project-panel-group summary rules in project.css. The file's other summaries (line 3120) are tree rows and stay. |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | `Cleanup details and Skipped worktrees folds (details at lines 377 and 1161)`, lines 378, 1162 | Bare summaries styled by the .wt-app details rules. Collapsible with CollapsibleTrigger and CollapsibleContent. The file's Compare with details (line 1975) is a branch list for Selects. |
| [plugins/connect/app.tsx](../../../plugins/connect/app.tsx) | `host group header (button at line 929)`, lines 929 | aria-expanded with a ChevronRight turned by !collapsed (line 950), a StatusDot, the host name and a count. CollapsibleSectionHeader with leading={<StatusDot />}, count and countLabel, and the Revoke all button in actions; drop the aria-label. |
| [plugins/provider-usage/app.tsx](../../../plugins/provider-usage/app.tsx) | `UsageWindow (button at line 344)`, lines 344 | The whole meter row is a button with aria-expanded that reveals the reset time inside itself with getDisclosureRevealClass. Collapsible with CollapsibleTrigger asChild on the row and CollapsibleContent for the reset line, in place of showReset. |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | `context disclosure (button at line 976)`, lines 946 | aria-expanded, a ChevronDown/ChevronRight swap and content revealed by getDisclosureRevealClass. Collapsible with CollapsibleTrigger and CollapsibleContent. |
| [standalone-plugins/workspace-github/components/sync-notice.tsx](../../../standalone-plugins/workspace-github/components/sync-notice.tsx) | `notice header row (button at line 138)`, lines 153 | aria-expanded, aria-controls and a ChevronUp/ChevronDown swap on the notice's header row. Collapsible open={open} with CollapsibleTrigger asChild on the row and CollapsibleContent for the detail list. The tinted box is Notices'. |
| [apps/app/src/components/secondary-panel/info/info-list.tsx](../../../apps/app/src/components/secondary-panel/info/info-list.tsx) | `InfoSubheading (line 144)` | A local label · count subheading in text-2xs subtle with a tabular count. SectionHeader with count and countLabel, or SECTION_TITLE_CLASS and SECTION_COUNT_CLASS on its own row. |
| [plugins/automations/bots-sidebar.tsx](../../../plugins/automations/bots-sidebar.tsx) | `bot status group title (h2 at line 315)` | A plain h2 group title in text-[11px] with a bare tabular count. Keep the h2; SECTION_TITLE_CLASS on the label and SECTION_COUNT_CLASS on the count. |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | `Workspace nav group title (span.sentry-eyebrow at line 472)` | Titles the project nav group, not a kicker above a page title. SECTION_TITLE_CLASS on the span; move the margins of .sentry-project-nav > .sentry-eyebrow (style.css:228) to Tailwind classes and delete that rule. |
| [apps/app/src/components/thread/timeline/ThreadContextWindowDetails.tsx](../../../apps/app/src/components/thread/timeline/ThreadContextWindowDetails.tsx) | `context-window category row (button at line 220)`, lines 220 | A hand-built reveal: aria-expanded, aria-controls, an svg chevron turned by expanded && "rotate-90" (line 203) and ContextWindowReveal, a wrapper of getDisclosureRevealClass. Collapsible with CollapsibleTrigger (group, group-data-[state=open]:rotate-90 on the svg) and CollapsibleContent; a row with no items stays a plain div. ContextWindowReveal stays while ThreadContextWindowIndicator uses it. Its ring is Focus rings'. |
| [standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx) | `run card toggle (button.stm-run-toggle at line 216)`, lines 590 | A run card's head row: aria-expanded, aria-controls, a ChevronRight/ChevronDown swap, a StatusDot, the state title and a toned status word, with a body (RunDetail) rendered only while open. A hand-built reveal, not a group header: Collapsible asChild on the li, CollapsibleTrigger asChild on this button, one ChevronRight with group-data-[state=open]:rotate-90, CollapsibleContent for .stm-run-body in place of the open guard and bodyId. The meta and Open run stay beside the trigger. Delete .stm-run-chevron; the card (.stm-run) is Cards'. |
| [apps/app/src/components/sidebar/AppNavRail.tsx](../../../apps/app/src/components/sidebar/AppNavRail.tsx) | `App group`, lines 989 | Use the shared section headers pattern. |
| [standalone-plugins/chat-topics/app.tsx](../../../standalone-plugins/chat-topics/app.tsx) | `Chat section`, lines 1665 | Use the shared section headers pattern. |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | `Feed group`, lines 1870 | Use the shared section headers pattern. |
| [standalone-plugins/state-machines/src/ui/screens/MachineSettings.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachineSettings.tsx) | `Run settings disclosure`, lines 146 | Use the shared section headers pattern. |

## Left alone on purpose

7 more sites match this family but stay as they are, for the reason in each rule, plus 4 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `tree-row-summaries` — 2 elements in 2 files

The summary of a details with role="treeitem" in the canvas project tree (project-switcher.tsx:77, project.tsx:3086): a tree row with its own keyboard model (tabIndex -1, aria-expanded synced in onToggle), not a section.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/components/project-switcher.tsx](../../../standalone-plugins/canvas/components/project-switcher.tsx) | 89 |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | 3118 |

### `timeline-row-disclosure` — 2 elements in 2 files

CollapsibleHeader's toggle in disclosure.tsx and TimelineActionRowHeader, built from its COLLAPSIBLE_HEADER_BUTTON_BASE_CLASS and tone classes: the timeline row disclosure, an app part of its own (app-parts.md, Timeline disclosure) that shows collapsed content and animates a measured height, which CollapsibleSection cannot. Not a section header.

| File | Lines |
| --- | --- |
| [apps/app/src/components/thread/timeline/TimelineRowHeader.tsx](../../../apps/app/src/components/thread/timeline/TimelineRowHeader.tsx) | 263 |
| [apps/app/src/components/ui/disclosure.tsx](../../../apps/app/src/components/ui/disclosure.tsx) | 119 |

### `plugin-css-eyebrows` — 3 lines in 3 files

All-caps kickers above a page, card, dialog or cause title (.sentry-eyebrow above the Add project dialog title, an investigation's exception type and a project's or the Auto-Solve card's title, .stm-cause-eyebrow above the cause, .stats-eyebrow above the Stats h1 and h2): page kickers, not group titles. .sentry-eyebrow also labels the model pickers in models.tsx:51, a field label. The one .sentry-eyebrow that titles a nav group (view.tsx:472) is listed by hand to move.

| File | Lines |
| --- | --- |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 67 |
| [standalone-plugins/state-machines/src/styles/attention.css](../../../standalone-plugins/state-machines/src/styles/attention.css) | 125 |
| [standalone-plugins/stats/app.css](../../../standalone-plugins/stats/app.css) | 64 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/ui/expandable-line.tsx](../../../apps/app/src/components/ui/expandable-line.tsx) | `ExpandableLine (button at line 35)`, lines 35 | Leave: the clamp-and-expand line of text. The button is the text itself (select-text) and unclamps in place, ignoring clicks that end a selection; not a group title, and no shared part clamps text. |
| [standalone-plugins/inline-ui/chart.tsx](../../../standalone-plugins/inline-ui/chart.tsx) | `chart data details (summary at line 399)`, lines 399 | Leave: chart data inside an agent-written chat block, under the plugin's own data-omnyo-inline-ui CSS. Content, not a control. |
| [standalone-plugins/inline-ui/comparison.tsx](../../../standalone-plugins/inline-ui/comparison.tsx) | `comparison data details (summary at line 126)`, lines 126 | Leave: the comparison's data table inside an agent-written chat block. Content, not a control. |
| [plugins/automations/workflow-draft-reader.tsx](../../../plugins/automations/workflow-draft-reader.tsx) | `draft date kicker (p at line 248)` | Leave: an all-caps date or Draft N kicker above the draft's serif title. A page kicker, not a group title. |

<!-- inventory:end -->

## Open questions

- `SectionHeader` and `CollapsibleSectionHeader` render a `div` row (`section-header.tsx:42`, `:87`), so they cannot sit inside an `h3` and are not headings, yet Glance, the GitHub workbench groups (`workbench.tsx:758`) and Chat Topics `GroupHeading` (an `h3` with drag props) are real headings, two of them foldable. The parts could take a heading level. **Until decided:** a title that must stay a heading keeps its element with `SECTION_TITLE_CLASS` and `SECTION_COUNT_CLASS` on your own row; a foldable heading keeps its own toggle and only takes those classes.
