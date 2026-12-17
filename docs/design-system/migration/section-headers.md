# Section headers

Hand-made group titles, folding group headers and native `<details>` folds move onto the shared section parts. Target: [Section](../components/section-header.md).

The shared parts are `SectionHeader` (a title that never folds), `CollapsibleSection` (a title and the content it folds), `CollapsibleSectionHeader` (the toggle row alone, for content you lay out yourself) and `Collapsible` with `CollapsibleTrigger` and `CollapsibleContent` (a reveal behind a trigger you draw). `SECTION_TITLE_CLASS` and `SECTION_COUNT_CLASS` give the title and count look to a row you build yourself. Read the [Section page](../components/section-header.md) for every prop. This family merges the earlier `collapsible-sections` and `section-titles` families.

## Spot it

| Variant | Real example | What it is |
| --- | --- | --- |
| Hand-turned chevron | `plugins/team-chat/app/ChatSidebar.tsx:913` a `button` with `aria-expanded={starredExpanded}` and `${starredExpanded ? "rotate-90" : ""}` in the class string of its `ChevronRight` | A group header that folds, drawn by hand. The chevron turns on local state instead of `data-state`. Also the Channels and Direct messages groups (`:1022`, `:1237`), the host groups in `plugins/connect/app.tsx:950` and the settings groups in `apps/app/src/components/plugin/PluginSettings.tsx:636`. |
| Native `<details>` section | `plugins/chat-importer/src/ui/ChatImportPanel.tsx:535` `<details className="border-t border-border px-4 py-2.5 text-xs text-muted-foreground">` with `<summary className="cursor-pointer select-none hover:text-foreground">Skipped files</summary>` | A titled group that folds, built on the browser's `details`. 93 lines: 34 in Automations, 11 in Storage Retention, 7 in the app and the rest in 14 other plugins. |
| Native `<details>` reveal | `plugins/automations/workflow-panel.tsx:496` `<details className="group" open={text ? true : undefined}>` with a "Paste JSON instead" `summary` and a `group-open:rotate-180` chevron | A short "more" toggle inside a form, not a section title. Same rule; the recipe differs. |
| Plugin CSS `<details>` | `standalone-plugins/sentry/src/ui/view.tsx:870` `<details className="sentry-route-details">` with `<summary>Repository details</summary>` | Same, styled in the plugin's stylesheet (`.sentry-*`, `.sd-pack-*`, `.wd-full-notes`, `.cnv-editor-section`, `.stm-disclosure`). `standalone-plugins/sentry/src/ui/issue-card.tsx:96` draws its own chevron, `.sentry-disclosure` (`style.css:378`). |
| Local section component | `standalone-plugins/workspace-github/components/inspector.tsx:291` `function InspectorSection({ label, count, aside, children })` drawing a `SectionLabel` and a `CountChip` | A plugin's own section header. Ten of them, some folding (`plugins/tasks/shell/sidebar.tsx:89`, `standalone-plugins/state-machines/src/ui/inspector/fields.tsx:285`), some not (`standalone-plugins/glance/components/card.tsx:212`). |
| Uppercase group title | `standalone-plugins/glance/components/card.tsx:939` `<h3 className="text-2xs font-medium uppercase tracking-wide text-subtle-foreground">Last reported</h3>` | A 10 or 12 px all-caps tracked label used as a section title. `SECTION_TITLE_CLASS` is 12 px semibold in sentence case. |
| Uppercase title in plugin CSS | `standalone-plugins/workdesk/views.tsx:1034` `<h3 className="wd-group">` with `.wd-group { font-size: 10px; font-weight: 600; letter-spacing: 0.14em; text-transform: uppercase }` (`app.css:689`) | The same title styled in plugin CSS. Also `.ct-items-heading` (`standalone-plugins/chat-topics/app.css:2270`, a `div` heading a project's items) and `.stm-micro-label` (`standalone-plugins/state-machines/src/styles/chrome.css:365`, the `h3` titles in `MachinePage.tsx:335`, `:383`). |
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
| An Escape handler on the `details` (`plugins/automations/src/bot-event-rule.tsx:392`, `closeDetails` at `:506`) | Keep it as `onKeyDown` on `Collapsible`: close with `setOpen(false)` and focus the trigger. Collapsible has no Escape handling of its own. |
| `<summary>` | `<CollapsibleTrigger>`, or `CollapsibleTrigger asChild` around a `Button`. It is a real `button` with `aria-expanded`. |
| `group-open:rotate-90`, `[open]>summary` chevron rules | `group` on the trigger and `group-data-[state=open]:rotate-90` |
| `list-none`, `[&::-webkit-details-marker]:hidden`, `cursor-pointer`, `select-none` on the summary | Drop them. |
| Everything after the `summary` | Inside `<CollapsibleContent>`. Its children unmount while closed, so drop guards such as `{dataOpen && …}` (`standalone-plugins/stats/components/stats-chart.tsx:301`). |
| Plugin CSS for `summary`, `[open]` and `::-webkit-details-marker` | Delete the rules once no `details` is left. |

A `details` that wraps a whole card (`plugins/automations/workflow-runs.tsx:127`, `plugins/team-chat/app/SlackImportView.tsx:1400`, `:1853`) becomes `<Card variant="flat">` around a `CollapsibleSection`; see [Cards](cards.md). This page owns those lines.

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
| `SidebarSection` | `plugins/tasks/shell/sidebar.tsx:89` | `CollapsibleSection`; it already uses `SECTION_COUNT_CLASS`. |
| `StatusGroupHeader` | `plugins/tasks/views/list/status-group.tsx:13` | `CollapsibleSectionHeader` with `className` for the sticky row and its `border-b`. |
| `SectionHeader` (local) | `standalone-plugins/chat-groups/app.tsx:266` | `CollapsibleSectionHeader`; delete its plugin CSS. |
| `GroupHeading` | `standalone-plugins/chat-topics/components/feed.tsx:1691` | `CollapsibleSectionHeader`. It is an `h3` with drag props; keep the `h3` around your own row if the drag handle needs it (see Open questions). |
| `MemberHeading` | `standalone-plugins/chat-topics/components/feed.tsx:1737` | `CollapsibleSectionHeader` with `count` and `countLabel` for the foldable Inbox sections, `SectionHeader` for the others. It is an `h4` around a `button.ctf-shelf-toggle`; delete `.ctf-shelf-toggle`, `.ctf-shelf-chevron` and `.ctf-heading-count` once both headings move. |
| `Section` | `standalone-plugins/state-machines/src/ui/inspector/fields.tsx:285` | `CollapsibleSection`, or `SectionHeader` when `collapsible` is false. Delete `.stm-section-toggle` and `.stm-section-chevron` (`src/styles/inspector.css:273`). |
| `SectionLabel` | `standalone-plugins/glance/components/card.tsx:212` | `SectionHeader` with `count`, or `<h3 className={SECTION_TITLE_CLASS}>` when it must stay a heading. |
| `SectionLabel` | `standalone-plugins/workspace-github/components/glyphs.tsx:230` | `<h3 className={SECTION_TITLE_CLASS}>`; it is used inside other rows. |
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
| Tree rows: `plugins/monaco-editor/components/FileTreePanel.tsx`, `apps/app/src/components/secondary-panel/info/ThreadStorageSection.tsx:163`, `standalone-plugins/workspace-github/components/inspector.tsx:595`, `plugins/docs/app.tsx:2240`, `standalone-plugins/canvas/components/project-switcher.tsx:77` and `project.tsx:3086` (`<details role="treeitem">`) | Tree items with their own keyboard model, not sections. |
| `apps/app/src/components/sidebar/AccountCard.tsx:369`, `:441` | Sub-disclosures inside a menu. |
| `standalone-plugins/project-actions/bar-view.tsx:471` (`.pa-menu`), `standalone-plugins/skill-discovery/library-page.tsx:202` (`.sd-filters`, content `position: absolute`) | Menus and popovers built from `details`. [Menus and popovers](menus-and-popovers.md). |
| `plugins/prompt-library/app.tsx:209` local `SectionHeader`, `apps/app/src/components/promptbox/mentions/MentionMenu.tsx:457` `MenuSectionHeader` | Group labels inside a listbox or menu: the menu's own label. [Menus and popovers](menus-and-popovers.md). |
| Inline reveals that are not section titles: `apps/app/src/components/thread/timeline/ThreadContextWindowDetails.tsx:203` (category rows on the shared reveal motion), `plugins/account-usage/components/speed-allowance.tsx:31` and `plugins/git/ChangeGroup.tsx:25` (both on `Collapsible`) | Not group titles. Swap any `focus-visible:ring-*` for `FOCUS_RING_CLASS` under [Focus rings](focus-rings.md). |
| Error and technical details: `apps/app/src/components/AppErrorBoundary.tsx:60`, `plugins/automations/workflow-run-history.tsx:221`, `apps/app/src/components/settings/MachinesSettingsSection.tsx:251`, `UpdatePluginDialog.tsx:110` | They become an always-visible `ErrorDetail`. [App parts to share](app-parts-to-share.md). |
| `apps/app/src/components/promptbox/banner/prompt-stack-header.tsx`, `ThreadPromptContextBanner.tsx:326` `ParentThreadSectionToggle` | The composer stack. [Composer stack](../components/prompt-stack-disclosure.md). |
| `apps/app/src/components/ui/disclosure.tsx` | The timeline row disclosure owner (`CollapsibleHeader`, `ExpandablePanel`). |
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
| `plugins/team-chat/app/ChatSidebar.tsx:1059`, the "Other channels" row | A row inside the Channels list that shows more channels, not a group title. The rule skips it with `unless`. |
| Hand-turned `rotate-180` chevrons on show-more and detail toggles (`apps/app/src/components/settings/ShowMoreToggle.tsx:34`, `UpdatesSettingsSection.tsx:1604`, `:1994`, `NewTabFileSearch.tsx:543`, `ThreadContextWindowIndicator.tsx:205`, `ModelPickerMatrix.tsx:814`, `PendingInteractionShell.tsx:180`, `ThreadGoalCard.tsx:148`, `ComposerStatusTray.tsx:225`, `plugins/inline-vis/app.tsx:307`, and the card headers in `plugins/workflows/src/app.tsx:1096` and `plugins/browser-automation/app.tsx:371`) | They reveal content in place under a row or card, not under a group title. No rule counts them. Text toggles belong to [Link buttons](link-buttons.md); the composer ones to [Composer stack](../components/prompt-stack-disclosure.md). |
| `.cnv-outline-island-head h3` (`standalone-plugins/canvas/app.css:1324`) | A title on a canvas island, drawn in the canvas's own accent. |
| Eyebrows above a page title (`.sentry-eyebrow`, `.stats-eyebrow`, `.stm-cause-eyebrow`, the Workdesk kicker at `standalone-plugins/workdesk/views.tsx:1103`) | Page kickers, not group titles. |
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
      "unless": "group-open|group-data-\\[state=open\\]|\\[data-state=open\\]|\\$\\{expanded \\? \"rotate-90\"",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/ui/disclosure.tsx",
        "apps/app/src/components/secondary-panel/info/info-list.tsx",
        "plugins/tasks/shell/sidebar.tsx",
        "plugins/tasks/views/list/status-group.tsx",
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
      "note": "A chevron turned 90 degrees by local state on a hand-made group header. Becomes CollapsibleSectionHeader or CollapsibleSection. Files whose chevrons are counted under local-section-components, tree rows, menus and reveals already on Collapsible are excluded."
    },
    {
      "id": "native-details",
      "pattern": "<details\\b",
      "flags": "",
      "unless": "sd-filters",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "standalone-plugins/inline-ui",
        "standalone-plugins/project-actions/bar-view.tsx",
        "apps/app/src/components/AppErrorBoundary.tsx",
        "plugins/automations/workflow-run-history.tsx",
        "standalone-plugins/canvas/components/project-switcher.tsx",
        "standalone-plugins/canvas/components/project.tsx"
      ],
      "note": "A fold built on the browser's details and summary. A titled group becomes CollapsibleSection; a short reveal becomes Collapsible with a Button trigger. Menus built from details, tree items, error details and chat-message chart data are excluded."
    },
    {
      "id": "local-section-components",
      "pattern": "^\\s*(?:export\\s+)?function\\s+(?:InfoSection|SidebarSection|StatusGroupHeader|GroupHeading|MemberHeading|SectionHeader|SectionLabel|InspectorSection|Section)\\s*\\(",
      "flags": "",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/prompt-library/app.tsx"
      ],
      "note": "A local section header component. Replace its body with SectionHeader, CollapsibleSection or CollapsibleSectionHeader, then inline it."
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
      "pattern": "^\\.(?:wd-group|ct-items-heading|stm-micro-label)\\s*[,{]",
      "flags": "",
      "fileTypes": ["css"],
      "paths": ["standalone-plugins"],
      "note": "An all-caps group title styled in plugin CSS. Give the element SECTION_TITLE_CLASS and delete the type rules."
    }
  ],
  "sites": [
    {
      "file": "apps/app/src/components/plugin/management/plugin-ui.tsx",
      "symbol": "DetailsDisclosure (line 275)",
      "note": "A local Collapsible with its own trigger look and a rotate-180 chevron. Card variant=\"flat\" around CollapsibleSection; the Technical details use moves to ErrorDetail."
    },
    {
      "file": "standalone-plugins/workspace-github/components/workbench.tsx",
      "symbol": "repository group header (h3 at line 758)",
      "note": "Sticky h3 around a button with aria-expanded, arrow-key handling and a -rotate-90 ChevronDown. CollapsibleSectionHeader with leading for the repository icon and className for the sticky row."
    },
    {
      "file": "standalone-plugins/canvas/components/project.tsx",
      "symbol": "Archived sections and Resolved chats groups (details.cnv-project-panel-group, lines 3279 and 3342)",
      "note": "CollapsibleSection with count; delete the .cnv-project-panel-group summary rules in project.css. The file's other details (line 3086) is a tree item and stays."
    }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**120 matching lines in 75 files** (app 10 · plugins 62 · standalone plugins 48), plus 3 listed by hand.

### `hand-rotated-section-chevrons` — 5 lines in 3 files

A chevron turned 90 degrees by local state on a hand-made group header. Becomes CollapsibleSectionHeader or CollapsibleSection. Files whose chevrons are counted under local-section-components, tree rows, menus and reveals already on Collapsible are excluded.

| File | Lines |
| --- | --- |
| [apps/app/src/components/plugin/PluginSettings.tsx](../../../apps/app/src/components/plugin/PluginSettings.tsx) | 636 |
| [plugins/connect/app.tsx](../../../plugins/connect/app.tsx) | 950 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 922, 1022, 1237 |

### `native-details` — 93 lines in 56 files

A fold built on the browser's details and summary. A titled group becomes CollapsibleSection; a short reveal becomes Collapsible with a Button trigger. Menus built from details, tree items, error details and chat-message chart data are excluded.

| File | Lines |
| --- | --- |
| [apps/app/src/components/git-diff/DiffReview.tsx](../../../apps/app/src/components/git-diff/DiffReview.tsx) | 730, 1016 |
| [apps/app/src/components/project/ProjectRepositories.tsx](../../../apps/app/src/components/project/ProjectRepositories.tsx) | 72 |
| [apps/app/src/components/secondary-panel/NewTabContentSearch.tsx](../../../apps/app/src/components/secondary-panel/NewTabContentSearch.tsx) | 468 |
| [apps/app/src/components/settings/CapabilityInventory.tsx](../../../apps/app/src/components/settings/CapabilityInventory.tsx) | 49, 283 |
| [apps/app/src/components/thread/terminal/TerminalHandoff.tsx](../../../apps/app/src/components/thread/terminal/TerminalHandoff.tsx) | 132 |
| [plugins/automations/bot-editor.tsx](../../../plugins/automations/bot-editor.tsx) | 705 |
| [plugins/automations/bot-home.tsx](../../../plugins/automations/bot-home.tsx) | 465, 541, 627 |
| [plugins/automations/bot-profiles.tsx](../../../plugins/automations/bot-profiles.tsx) | 463, 712 |
| [plugins/automations/src/bot-access-review.tsx](../../../plugins/automations/src/bot-access-review.tsx) | 133, 229, 1103, 1177 |
| [plugins/automations/src/bot-connector-reply.tsx](../../../plugins/automations/src/bot-connector-reply.tsx) | 808 |
| [plugins/automations/src/bot-event-rule.tsx](../../../plugins/automations/src/bot-event-rule.tsx) | 392, 407, 615 |
| [plugins/automations/src/bot-maintenance-view.tsx](../../../plugins/automations/src/bot-maintenance-view.tsx) | 136 |
| [plugins/automations/src/bot-schedule-panel.tsx](../../../plugins/automations/src/bot-schedule-panel.tsx) | 398, 422, 770 |
| [plugins/automations/src/bot-suggestion-inbox.tsx](../../../plugins/automations/src/bot-suggestion-inbox.tsx) | 346 |
| [plugins/automations/src/bot-upkeep-view.tsx](../../../plugins/automations/src/bot-upkeep-view.tsx) | 232 |
| [plugins/automations/src/bot-usage.tsx](../../../plugins/automations/src/bot-usage.tsx) | 111 |
| [plugins/automations/src/discovery/panel.tsx](../../../plugins/automations/src/discovery/panel.tsx) | 148 |
| [plugins/automations/src/discovery/review.tsx](../../../plugins/automations/src/discovery/review.tsx) | 401 |
| [plugins/automations/src/luna-brief.tsx](../../../plugins/automations/src/luna-brief.tsx) | 363, 805 |
| [plugins/automations/src/luna-routing-panel.tsx](../../../plugins/automations/src/luna-routing-panel.tsx) | 332, 441 |
| [plugins/automations/src/profile-intake.tsx](../../../plugins/automations/src/profile-intake.tsx) | 182, 187 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 496, 1475 |
| [plugins/automations/workflow-runs.tsx](../../../plugins/automations/workflow-runs.tsx) | 127 |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | 477, 948 |
| [plugins/chat-importer/src/ui/ChatImportPanel.tsx](../../../plugins/chat-importer/src/ui/ChatImportPanel.tsx) | 535 |
| [plugins/memory/bot-learning-history.tsx](../../../plugins/memory/bot-learning-history.tsx) | 721, 1175 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 1291, 2299, 2328, 2494 |
| [plugins/storage-retention/src/worktrees/app.tsx](../../../plugins/storage-retention/src/worktrees/app.tsx) | 377, 1161, 1192, 1216, 1463, 1975 |
| [plugins/storage-retention/src/worktrees/git-retention-panel.tsx](../../../plugins/storage-retention/src/worktrees/git-retention-panel.tsx) | 239 |
| [plugins/tasks/views/work/detail.tsx](../../../plugins/tasks/views/work/detail.tsx) | 316 |
| [plugins/team-chat/app/BotPanel.tsx](../../../plugins/team-chat/app/BotPanel.tsx) | 924 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 1154 |
| [plugins/team-chat/app/SlackImportView.tsx](../../../plugins/team-chat/app/SlackImportView.tsx) | 1400, 1853 |
| [plugins/workflows/src/worker-history.tsx](../../../plugins/workflows/src/worker-history.tsx) | 329 |
| [standalone-plugins/canvas/components/bound-module.tsx](../../../standalone-plugins/canvas/components/bound-module.tsx) | 268 |
| [standalone-plugins/canvas/components/connections.tsx](../../../standalone-plugins/canvas/components/connections.tsx) | 64 |
| [standalone-plugins/canvas/components/editor-value.tsx](../../../standalone-plugins/canvas/components/editor-value.tsx) | 23 |
| [standalone-plugins/canvas/components/node-inspector.tsx](../../../standalone-plugins/canvas/components/node-inspector.tsx) | 557, 770 |
| [standalone-plugins/canvas/components/sources.tsx](../../../standalone-plugins/canvas/components/sources.tsx) | 493 |
| [standalone-plugins/chat-topics/components/task-overview.tsx](../../../standalone-plugins/chat-topics/components/task-overview.tsx) | 89 |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | 129 |
| [standalone-plugins/sentry/src/ui/investigations.tsx](../../../standalone-plugins/sentry/src/ui/investigations.tsx) | 124 |
| [standalone-plugins/sentry/src/ui/issue-card.tsx](../../../standalone-plugins/sentry/src/ui/issue-card.tsx) | 83 |
| [standalone-plugins/sentry/src/ui/project-setup.tsx](../../../standalone-plugins/sentry/src/ui/project-setup.tsx) | 517 |
| [standalone-plugins/sentry/src/ui/view.tsx](../../../standalone-plugins/sentry/src/ui/view.tsx) | 870, 935, 949, 1073 |
| [standalone-plugins/skill-discovery/curated-browser.tsx](../../../standalone-plugins/skill-discovery/curated-browser.tsx) | 343 |
| [standalone-plugins/skill-discovery/pack-explorer.tsx](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | 190, 203, 251, 756, 907 |
| [standalone-plugins/state-machines/src/ui/attention/CauseSummary.tsx](../../../standalone-plugins/state-machines/src/ui/attention/CauseSummary.tsx) | 121 |
| [standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx](../../../standalone-plugins/state-machines/src/ui/editor/ContextEditor.tsx) | 262 |
| [standalone-plugins/state-machines/src/ui/instance/StartInstanceDialog.tsx](../../../standalone-plugins/state-machines/src/ui/instance/StartInstanceDialog.tsx) | 351 |
| [standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx](../../../standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx) | 909 |
| [standalone-plugins/stats/components/stats-chart.tsx](../../../standalone-plugins/stats/components/stats-chart.tsx) | 299 |
| [standalone-plugins/workdesk/views.tsx](../../../standalone-plugins/workdesk/views.tsx) | 378, 702, 1310 |
| [standalone-plugins/workspace-github/components/bot-draft.tsx](../../../standalone-plugins/workspace-github/components/bot-draft.tsx) | 193 |
| [standalone-plugins/workspace-github/components/mention-card.tsx](../../../standalone-plugins/workspace-github/components/mention-card.tsx) | 64 |
| [standalone-plugins/workspace-github/components/private-checks.tsx](../../../standalone-plugins/workspace-github/components/private-checks.tsx) | 164 |

### `local-section-components` — 10 lines in 9 files

A local section header component. Replace its body with SectionHeader, CollapsibleSection or CollapsibleSectionHeader, then inline it.

| File | Lines |
| --- | --- |
| [apps/app/src/components/secondary-panel/info/info-list.tsx](../../../apps/app/src/components/secondary-panel/info/info-list.tsx) | 169 |
| [plugins/tasks/shell/sidebar.tsx](../../../plugins/tasks/shell/sidebar.tsx) | 89 |
| [plugins/tasks/views/list/status-group.tsx](../../../plugins/tasks/views/list/status-group.tsx) | 13 |
| [standalone-plugins/chat-groups/app.tsx](../../../standalone-plugins/chat-groups/app.tsx) | 266 |
| [standalone-plugins/chat-topics/components/feed.tsx](../../../standalone-plugins/chat-topics/components/feed.tsx) | 1691, 1737 |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | 212 |
| [standalone-plugins/state-machines/src/ui/inspector/fields.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/fields.tsx) | 285 |
| [standalone-plugins/workspace-github/components/glyphs.tsx](../../../standalone-plugins/workspace-github/components/glyphs.tsx) | 230 |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | 291 |

### `uppercase-section-headings` — 8 lines in 7 files

An all-caps heading used as a group title. Keep the heading element and give it SECTION_TITLE_CLASS, or use SectionHeader.

| File | Lines |
| --- | --- |
| [apps/app/src/components/commands/AppCommandShortcutOverlay.tsx](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) | 719 |
| [plugins/connect/app.tsx](../../../plugins/connect/app.tsx) | 903 |
| [plugins/plugin-api-docs/src/product-map.tsx](../../../plugins/plugin-api-docs/src/product-map.tsx) | 241 |
| [standalone-plugins/canvas/components/outline.tsx](../../../standalone-plugins/canvas/components/outline.tsx) | 91 |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | 939 |
| [standalone-plugins/workspace-github/app.tsx](../../../standalone-plugins/workspace-github/app.tsx) | 973 |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | 190, 297 |

### `plugin-css-uppercase-titles` — 4 lines in 4 files

An all-caps group title styled in plugin CSS. Give the element SECTION_TITLE_CLASS and delete the type rules.

| File | Lines |
| --- | --- |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 2270 |
| [standalone-plugins/state-machines/src/styles/chrome.css](../../../standalone-plugins/state-machines/src/styles/chrome.css) | 365 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 150 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 689 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/plugin/management/plugin-ui.tsx](../../../apps/app/src/components/plugin/management/plugin-ui.tsx) | `DetailsDisclosure (line 275)` | A local Collapsible with its own trigger look and a rotate-180 chevron. Card variant="flat" around CollapsibleSection; the Technical details use moves to ErrorDetail. |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | `repository group header (h3 at line 758)` | Sticky h3 around a button with aria-expanded, arrow-key handling and a -rotate-90 ChevronDown. CollapsibleSectionHeader with leading for the repository icon and className for the sticky row. |
| [standalone-plugins/canvas/components/project.tsx](../../../standalone-plugins/canvas/components/project.tsx) | `Archived sections and Resolved chats groups (details.cnv-project-panel-group, lines 3279 and 3342)` | CollapsibleSection with count; delete the .cnv-project-panel-group summary rules in project.css. The file's other details (line 3086) is a tree item and stays. |

<!-- inventory:end -->

## Open questions

- `SectionHeader` and `CollapsibleSectionHeader` render a `div` row (`section-header.tsx:42`, `:87`), so they cannot sit inside an `h3` and are not headings, yet Glance, the GitHub workbench groups (`workbench.tsx:758`) and Chat Topics `GroupHeading` (an `h3` with drag props) are real headings, two of them foldable. The parts could take a heading level. **Until decided:** a title that must stay a heading keeps its element with `SECTION_TITLE_CLASS` and `SECTION_COUNT_CLASS` on your own row; a foldable heading keeps its own toggle and only takes those classes.
