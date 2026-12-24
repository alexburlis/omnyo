# Count badges

Hand-made count pills and the small dots and counts pinned to a nav item or a glyph move onto the two shared count marks. Target: [`SECTION_COUNT_CLASS`](../components/section-header.md) for a quiet count beside a title, and [`NavBadgeMark`](../components/navigation-strip.md) for a dot or count that says work or news is waiting.

A third owner covers one case: `PromptStackCountSlot` ([Prompt stack disclosure](../components/prompt-stack-disclosure.md)) draws the composer stack's `+N`.

Today each count picks its own height (15, 16, 17, 18 or 20 px), corner (`rounded`, `rounded-md`, `rounded-full`, 4 px), fill (`bg-state-hover`, `bg-state-active`, `bg-surface-recessed`, `bg-muted`, ink at 7 %), text size (`text-2xs`, `text-xs`, 10 px, 10.5 px) and weight. Corner dots are 6, 7 or 8 px and come in green, amber, red, blue and grey, while [`DESIGN.md`, Navigation](../../../DESIGN.md) allows three meanings: amber for work waiting on the person, red when an item failed, and ink (`NavBadgeTone` `neutral`) for news such as a waiting update or an offline machine.

| Site | Family |
| --- | --- |
| A count that is part of a section heading you are also moving | [Section headers](section-headers.md) moves the heading to `SectionHeader count={…}`; the count goes with it. A count in a heading that stays is here. |
| A status mark with a number inside (Chat Topics `.ct-dot-count`) | [Status marks](status-marks.md) |
| A word in a pill ("Archived", "Bot") | [Label chips](label-chips.md) |
| A glyph with a count and a tooltip (`MetaChip`) | [Label chips](label-chips.md) |
| Keycaps (`<kbd>`) | [Keycaps](keycaps.md) |
| The status dot of a chat row or a run | [Status marks](status-marks.md) |
| The account avatar's connection dot | Leave alone (below) |
| The amber or red signal dot after a Tasks Work rail stage's count (`SIGNAL_DOT_CLASS`, `plugins/tasks/views/work/rail.tsx:57`) | Here, listed by hand. [Status marks](status-marks.md) excludes the file from its dot rule. |
| A number in a grey word pill (`project-switcher.tsx:95`, "Other canvases" count) | Here, listed by hand. [Label chips](label-chips.md) excludes the file from its pill rule. |

## Spot it

| Variant | What it looks like | Example |
| --- | --- | --- |
| Quiet count pill | A `rounded-full` (or `rounded`, `rounded-md`) span with `tabular-nums`, a 10 or 11 px size (sometimes `text-xs`, as Storage's `StorageSize` byte pill at [`plugins/storage-retention/app.tsx:2005`](../../../plugins/storage-retention/app.tsx)) and a grey fill | [`info-list.tsx:65`](../../../apps/app/src/components/secondary-panel/info/info-list.tsx) (`InfoCountPill`), [`workspace-github/components/glyphs.tsx:249`](../../../standalone-plugins/workspace-github/components/glyphs.tsx) (`CountChip`), [`BrowsePluginsTab.tsx:261`](../../../apps/app/src/components/plugin/management/BrowsePluginsTab.tsx) |
| Red count | `rounded-full bg-destructive … text-2xs` or `text-[10px]` with `text-destructive-foreground`, for unread or mentions | [`plugins/team-chat/app/ChatSidebar.tsx:870`](../../../plugins/team-chat/app/ChatSidebar.tsx), [`CommandPaletteBody.tsx:509`](../../../apps/app/src/components/commands/CommandPaletteBody.tsx) |
| Corner dot | An `absolute` 6 to 8 px `rounded-full` span on the corner of an icon button, avatar or glyph | [`SidebarUpdatesBadge.tsx:66`](../../../apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx), [`ComposerRailExtras.tsx:200`](../../../apps/app/src/components/promptbox/ComposerRailExtras.tsx), [`plugins/provider-usage/app.tsx:911`](../../../plugins/provider-usage/app.tsx), [`canvas/components/header.tsx:88`](../../../standalone-plugins/canvas/components/header.tsx) (`w-2 h-2`) |
| Corner count | The same, pinned with `-top-0.5 -right-0.5`, holding a number | [`plugins/agent-annotations/app.tsx:732`](../../../plugins/agent-annotations/app.tsx) (16 px, `bg-primary`, `text-xs`), [`self-improvement/app.tsx:110`](../../../standalone-plugins/self-improvement/app.tsx) (`text-[10px]`) |
| Nav row dot | An inline amber or red dot at the end of a nav row, coloured by a ternary | [`RailBadgeRowIndicator.tsx:29`](../../../apps/app/src/components/sidebar/RailBadgeRowIndicator.tsx), [`PluginSidebarEntry.tsx:168`](../../../apps/app/src/components/plugin/PluginSidebarEntry.tsx) |
| Unread or news dot | The same inline 6 to 8 px dot in ink (`bg-foreground`) for unread, or in the timeline accent for changed, unseen or recently installed, often with its own `aria-label` | [`plugins/team-chat/app/ChatSidebar.tsx:983`](../../../plugins/team-chat/app/ChatSidebar.tsx) (unread channel), [`glance/components/page.tsx:262`](../../../standalone-plugins/glance/components/page.tsx) ("Changed since you last looked"), [`MentionMenu.tsx:706`](../../../apps/app/src/components/promptbox/mentions/MentionMenu.tsx) ("Recently installed") |
| Nav row count | A bare `tabular-nums` number in a nav row's accessory slot, with no fill | [`standalone-plugins/decisions/app.tsx:186`](../../../standalone-plugins/decisions/app.tsx) (`OpenCount`, the Questions row) |
| Plugin CSS count | A `-count` class with its own fill, radius and size, or a toned count pill under another name | [`state-machines/src/styles/inspector.css:319`](../../../standalone-plugins/state-machines/src/styles/inspector.css) (`.stm-count`), [`workdesk/app.css:189`](../../../standalone-plugins/workdesk/app.css) (`.wd-count`), [`chat-topics/app.css:2394`](../../../standalone-plugins/chat-topics/app.css) (`.ct-summary-circle` on success, warning or destructive fills) |
| Plugin CSS dot | A `-dot` class that draws a 4 to 8 px round fill for unread or unseen | [`chat-topics/app.css:767`](../../../standalone-plugins/chat-topics/app.css) (`.ct-unread-dot`), [`:787`](../../../standalone-plugins/chat-topics/app.css) (`.ct-item-dot`) |

```tsx
// Quiet count pill — apps/app/src/components/secondary-panel/info/info-list.tsx:65
export function InfoCountPill({ count }: { count: number }) {
  return (
    <span className="ml-1.5 rounded-full bg-surface-recessed px-1.5 text-2xs leading-4 font-normal text-muted-foreground tabular-nums">
      {count}
    </span>
  );
}

// Red count — plugins/team-chat/app/ChatSidebar.tsx:869
{(bootstrap?.totalThreadUnreadCount ?? 0) > 0 ? (
  <span className="rounded-full bg-destructive px-1.5 py-0.5 text-2xs font-semibold leading-none text-destructive-foreground">
    {bootstrap!.totalThreadUnreadCount}
  </span>
) : null}

// Corner dot — apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx:63
<span aria-hidden data-testid="update-chip-dot" className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-primary" />

// Nav row dot — apps/app/src/components/sidebar/RailBadgeRowIndicator.tsx:25
<span
  aria-hidden="true"
  data-rail-row-indicator={badge?.tone}
  className={cn("size-1.5 rounded-full", badge?.tone === "failed" ? "bg-destructive" : "bg-attention")}
/>
```

```css
/* Plugin CSS count — standalone-plugins/state-machines/src/styles/inspector.css:319 */
.stm-count {
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--surface-recessed);
  color: var(--muted-foreground);
  font-size: var(--text-2xs);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.stm-count--danger {
  background: var(--surface-destructive);
  color: var(--destructive-text);
}
```

## Recipe

### Pick the target

| The count or dot says | Target | Looks like |
| --- | --- | --- |
| How many things are in this group, list or page | `SECTION_COUNT_CLASS`, or `SectionHeader count={n}` when the heading is a section header | 16 px high, at least 16 px wide, `rounded-full`, `bg-state-hover`, `text-2xs` semibold `tabular-nums`, `text-muted-foreground` ([`section-header.tsx:14`](../../../packages/shared-ui/src/components/ui/section-header.tsx)) |
| Work waiting on the person here (asks, mentions, failures) | `NavBadgeMark` with `tone: "attention"` (the default), or `"failed"` when an item failed | Dot 7 px; count 15 px high, at least 15 px wide, `px-1`, `text-2xs` semibold, "99+" above 99 ([`nav-strip.tsx:532`](../../../packages/shared-ui/src/components/ui/nav-strip.tsx)) |
| News: an update waits, something changed, content is pinned, a machine is offline | `NavBadgeMark` with `tone: "neutral"` | Ink fill (`bg-(--chrome-foreground)`), `text-background` |
| More items in the composer stack | `PromptStackCountSlot count={n}` | 16 px, `bg-surface-recessed`, `+N`, `text-subtle-foreground` ([`prompt-stack-disclosure.tsx:144`](../../../packages/shared-ui/src/components/ui/prompt-stack-disclosure.tsx)) |

The colour of the old mark does not decide the tone. Blue (`bg-primary`) for a waiting update, amber for a machine and accent for changed files are all news, so they take `neutral`.

### Imports

| Where | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { SECTION_COUNT_CLASS } from "@omnyo/shared-ui/section-header";` `import { NavBadgeMark } from "@omnyo/shared-ui/nav-strip";` `import { PromptStackCountSlot } from "@omnyo/shared-ui/prompt-stack-disclosure";` |
| `plugins/*` | `@/components/ui/section-header`, `@/components/ui/nav-strip`, as [`plugins/tasks/shell/sidebar.tsx:33`](../../../plugins/tasks/shell/sidebar.tsx) does |
| `standalone-plugins/*` in this repository | `@omnyo/shared-ui/section-header` and `@omnyo/shared-ui/nav-strip`, like the rest of their shared imports today |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/section-header.json`, `nav-strip.json` or `prompt-stack-disclosure.json`, then `@/components/ui/<module>`. All three are published in `packages/plugin-registry/r`. |

### Quiet count pill

```tsx
// Before — apps/app/src/components/secondary-panel/info/info-list.tsx:65
<span className="ml-1.5 rounded-full bg-surface-recessed px-1.5 text-2xs leading-4 font-normal text-muted-foreground tabular-nums">
  {count}
</span>

// After
<span className={cn(SECTION_COUNT_CLASS, "ml-1.5")}>{count}</span>
```

- Add only placement classes (`ml-1.5`, `ml-auto`) to `SECTION_COUNT_CLASS`. Do not override its fill, size or text.
- A count with a word ("3 threads", "12 plugins") drops the word into `sr-only` when the heading already names the thing: `<span className={SECTION_COUNT_CLASS}><span aria-hidden="true">{n}</span><span className="sr-only">{n} threads</span></span>`. `SectionHeader` does this for you with `countLabel`. The inner `SectionCount` (`section-header.tsx:17`) is internal by design: the [Section header page](../components/section-header.md) says to use `count` and `countLabel`, or `SECTION_COUNT_CLASS` on your own `span` as above.
- A count beside a section title becomes `SectionHeader` or `CollapsibleSectionHeader` with `count` and `countLabel`, if [Section headers](section-headers.md) moves that heading in the same change.
- `PromptStackMoreCount` ([`prompt-stack-header.tsx:51`](../../../apps/app/src/components/promptbox/banner/prompt-stack-header.tsx)) says `+N more` in a 20 px pill. `PromptStackCountSlot` says `+N` in 16 px. Move it only if the word can go; see [Open questions](#open-questions).

### Red count and nav row dot

```tsx
// Before — plugins/team-chat/app/ChatSidebar.tsx:870
<span className="rounded-full bg-destructive px-1.5 py-0.5 text-2xs font-semibold leading-none text-destructive-foreground">
  {bootstrap!.totalThreadUnreadCount}
</span>

// After
<NavBadgeMark badge={{ count: bootstrap!.totalThreadUnreadCount, tone: "attention" }} />
```

```tsx
// Before — apps/app/src/components/sidebar/RailBadgeRowIndicator.tsx:25
<span aria-hidden="true" data-rail-row-indicator={badge?.tone}
  className={cn("size-1.5 rounded-full", badge?.tone === "failed" ? "bg-destructive" : "bg-attention")} />

// After
<NavBadgeMark badge={{ tone: badge?.tone === "failed" ? "failed" : "attention" }} />
```

An ink or accent dot takes the same mark. The tone comes from what it says, as above: unread is work for the person (`attention`); changed, unseen and recently installed are news (`neutral`). A dot that carried its own `aria-label` or `role="img"` hands the words to an `sr-only` span, because `NavBadgeMark` is `aria-hidden`:

```tsx
// Before — standalone-plugins/glance/components/page.tsx:262
<span
  role="img"
  className="size-2 shrink-0 rounded-full bg-timeline-accent"
  aria-label="Changed since you last looked"
  title="Changed since you last looked"
/>

// After
<NavBadgeMark badge={{ tone: "neutral" }} className="shrink-0" />
<span className="sr-only">Changed since you last looked</span>
```

A bare number in a nav row's accessory slot is a count of work waiting:

```tsx
// Before — standalone-plugins/decisions/app.tsx:186
<span className="text-xs tabular-nums text-muted-foreground" title={`${total} open`}>
  {total}
</span>

// After
<>
  <NavBadgeMark badge={{ count: total }} />
  <span className="sr-only">{total} open</span>
</>
```

- `NavBadgeMark` is `aria-hidden`. Keep or add the words for assistive technology on the control it sits on (`aria-label="Threads, 3 unread"`) or in an `sr-only` span.
- It takes only `badge` and `className`. It sets `data-slot="nav-badge"` and `data-tone`; it does not pass on `data-testid` or other attributes. Move test hooks to `[data-slot="nav-badge"]` on the parent, or keep a wrapper `span` with the test id.
- A red count only stays red when an item failed. Unread and mention counts are work for the person (`attention`); see [Open questions](#open-questions).

### Corner dot

```tsx
// Before — apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx:63
<span className="relative flex size-3.5 shrink-0 items-center justify-center">
  <Icon name={icon} className="size-3.5" />
  <span aria-hidden data-testid="update-chip-dot" className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-primary" />
</span>

// After
<span className="relative flex size-3.5 shrink-0 items-center justify-center">
  <Icon name={icon} className="size-3.5" />
  <NavBadgeMark badge={{ tone: "neutral" }} className="absolute -top-0.5 -right-0.5" />
</span>
```

A corner count takes the same placement with a `count`: `<NavBadgeMark badge={{ count: state.count, tone: "neutral" }} className="absolute -top-0.5 -right-0.5" />` for Agent Annotations' notes and the Self Improvement picker's notes, which count the person's own drafts (news, not work waiting on them). `NavBadgeMark` shows "99+" above 99 and is `aria-hidden`, so put the count in the button's `aria-label` or an `sr-only` span (today screen readers read the bare number from the span). Move `data-testid="agent-annotations-count"` to a wrapper or query `[data-slot="nav-badge"]`.

`RailAccountButton.tsx:117` (the avatar's 7 px dot, red for `connection-lost`, otherwise ink) maps to `failed` and `neutral`. Keep the old position classes on `className`, as [`AppNavRail.tsx:134`](../../../apps/app/src/components/sidebar/AppNavRail.tsx) does (`absolute -top-px -right-px`). Drop a `ring-2 ring-card` cut-out only if the dot still reads on the glyph; `NavBadgeMark` draws none.

### Plugin CSS count

Render `SECTION_COUNT_CLASS` or `NavBadgeMark` and delete the class with its modifiers. A `-dot` class (`.ct-unread-dot`, `.ct-item-dot`) becomes a `NavBadgeMark` dot, placed with `className` where the old rule used `position: absolute`. A `--danger`, `--hot`, `[data-hot]`, `[data-attention]` or `.wd-urgent-count` modifier means the count is work waiting on the person: `NavBadgeMark` with `attention` or `failed`.

```tsx
// Before — standalone-plugins/state-machines/src/ui/inspector/DraftOverview.tsx:66
<span className={`stm-count${errors.length > 0 ? " stm-count--danger" : ""}`}>
  {problems.length}
</span>

// After
{errors.length > 0 ? (
  <NavBadgeMark badge={{ count: problems.length, tone: "failed" }} />
) : (
  <span className={SECTION_COUNT_CLASS}>{problems.length}</span>
)}
```

### When the target lacks something

- `SECTION_COUNT_CLASS` has no tone. A count that must turn red when an item failed is a `NavBadgeMark` with `failed`, not `SECTION_COUNT_CLASS` with a tint override.
- `NavBadgeMark` has three tones and no Running or Done tone. Running is a status, not news: [`DESIGN.md`, Status marks](../../../DESIGN.md) gives it `StatusDot tone="active"` and forbids a hand-drawn dot for it. The green "running" dot (`composer-terminal.tsx:384`) waits on the answer in [Open questions](#open-questions); do not add a green tone in the call site.
- `NavBadgeMark` has no size other than 7 px and 15 px. Add a size to `nav-strip.tsx`, its catalog page and [Navigation strip](../components/navigation-strip.md) first if a site needs one.

## Leave alone

| Site | Why |
| --- | --- |
| [`QueuedMessagesCountPill.tsx`](../../../apps/app/src/components/promptbox/banner/QueuedMessagesCountPill.tsx) | Already the `PromptStackCountSlot` look (16 px, `bg-surface-recessed`, `text-2xs`), plus the digit roll and count flash that `DESIGN.md` names for the queue count, and a `failed` tone. Excluded. |
| [`AccountAvatar.tsx`](../../../apps/app/src/components/layout/AccountAvatar.tsx) `account-connection-dot` | The avatar's connection dot: green when connected, an amber arc while connecting, a grey dash when the server cannot be reached ([`DESIGN.md`, Navigation](../../../DESIGN.md)). Named in `unless`. |
| Plain text counts in plugin CSS: Chat Topics `.ct-count` (`app.css:521`), `.ctf-heading-count` (`:1212`), `.ctf-progress-count` (`:1768`); Chat Groups `.cg-section-count`, `.cg-group-count`, `.cg-child-count`; Storage `.wt-side-item-count`; Skill Discovery `.sd-pack-skill-count`; State Machines `.stm-runs-count` | A number in the text colour with no fill, not a pill. Named in the pill rule's `unless` and counted as left alone by `css-plain-text-counts`. Whether they should become pills is an open question. |
| [`NativeShellPage.tsx:137`](../../../apps/app/src/components/native-shell/NativeShellPage.tsx) unread dot | A 10 px system-accent dot on the iPhone-shell inbox row. The shell uses iOS metrics on purpose ([Text sizes](text-sizes.md) skips the file too), and the dot already carries `role="img"` and its label. Listed as left alone. |
| Chat Topics `.ct-dot-count` (`app.css:846`) | The agent count inside `StateDot`'s running arc. [Status marks](status-marks.md). Named in `unless`. |
| [`DecisionView.tsx:97`](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx) | A `<kbd>` keycap. [Keycaps](keycaps.md). |
| [`DecisionView.tsx:368`](../../../apps/app/src/components/thread/decision-view/DecisionView.tsx), [`plugins/tasks/views/board/index.tsx:76`](../../../plugins/tasks/views/board/index.tsx) | A glyph and a number with a gap: [Label chips](label-chips.md) (`MetaChip`). Excluded by `gap-0.5`, `gap-1` in `unless`. |
| [`TurnGitPill.tsx:58`](../../../apps/app/src/components/thread/timeline/TurnGitPill.tsx) | A pill button, not a count. Excluded by `cursor-pointer`. |
| Existing uses of `SECTION_COUNT_CLASS` and `NavBadgeMark` ([`HomeOrientation.tsx:298`](../../../apps/app/src/views/home-orientation/HomeOrientation.tsx), [`plugins/tasks/views/work/rail.tsx:231`](../../../plugins/tasks/views/work/rail.tsx), [`AppNavRail.tsx:134`](../../../apps/app/src/components/sidebar/AppNavRail.tsx)) | Already shared. |
| [`plugins/plugin-api-docs/src/wireframes.tsx`](../../../plugins/plugin-api-docs/src/wireframes.tsx), `plugins/theme-preview` | Drawings of the UI. Excluded. |

## Check your work

- Run the tests near what you changed, one file at a time, through the build queue, for example `node scripts/build-queue.mjs --label count-badges -- pnpm --filter @omnyo/app test src/components/sidebar/SidebarUpdatesBadge.test.tsx`. Tests that read these marks today:
  - [`SidebarUpdatesBadge.test.tsx`](../../../apps/app/src/components/sidebar/SidebarUpdatesBadge.test.tsx) (`update-chip-dot`, `machine-attention-dot`)
  - [`PluginSidebarEntry.test.tsx:91`, `:103`, `:121`](../../../apps/app/src/components/plugin/PluginSidebarEntry.test.tsx) (`sidebar-entry-dot` and its `data-tone`)
  - [`AppNavRail.test.tsx:1675`, `:1738`, `:1746`](../../../apps/app/src/components/sidebar/AppNavRail.test.tsx) (`rail-account-dot` and its `data-tone`, which today holds `connection-lost`; `NavBadgeMark` writes `failed` or `neutral`)
  - [`ComposerRailExtras.test.tsx:261`](../../../apps/app/src/components/promptbox/ComposerRailExtras.test.tsx) (`data-composer-rail-pinned-indicator`), [`composer-terminal.test.ts`](../../../apps/app/src/components/promptbox/composer-terminal.test.ts)
  - [`PluginBrowseControls.test.tsx:63`](../../../apps/app/src/components/plugin/management/PluginBrowseControls.test.tsx) (`data-category-option-count`), [`BrowsePluginsTab.test.tsx`](../../../apps/app/src/components/plugin/management/BrowsePluginsTab.test.tsx), [`PluginAuthorPage.test.tsx`](../../../apps/app/src/components/plugin/management/PluginAuthorPage.test.tsx), [`info-list.test.tsx`](../../../apps/app/src/components/secondary-panel/info/info-list.test.tsx)
  - Plugins: `pnpm --filter omnyo-plugin-omnyo--provider-usage test app.test.tsx`, `pnpm --filter omnyo-plugin-team-chat test`, `pnpm --filter omnyo-plugin-state-machines test`, `pnpm --filter omnyo-plugin-workdesk test`, `pnpm --filter omnyo-plugin-tasks test`, `pnpm --filter omnyo-plugin-agent-annotations test app.test.tsx` (reads `agent-annotations-count`), `pnpm --filter omnyo-plugin-canvas test`, each through the build queue.
- Catalog: Components → Section (`components--section-header--overview`) for the count, Components → Navigation strip (`components--navigation-strip--overview`) for the dot and count in every tone, Components → Prompt stack disclosure (`components--prompt-stack-disclosure--overview`) for `+N`.
- Light and dark: the `attention` count text is mixed from `--attention` and `--ink` (light) or `--canvas` (dark); check it on the sidebar and on a popover.
- Coarse pointer: neither mark is a target and neither grows. The control under it keeps its own hit area. Corner dots on `max-md:pointer-coarse:size-5` glyphs keep their position relative to the larger glyph.
- Forced colours: the fills disappear, so a dot alone is invisible. Make sure the control's name says the same thing (`aria-label`, `sr-only`).
- VoiceOver: the number is read once, from the control or from `sr-only` text, not from the `aria-hidden` mark.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "tw-count-pills",
      "pattern": "[\"'`](?=[^\"'`]*(?<![\\w:-])rounded(?:-full|-sm|-md)?(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])tabular-nums(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])(?:text-2xs|text-caption|text-\\[(?:9|10|11)px\\])(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])(?:bg-[\\w/()-]+|ring-1|border)(?![\\w-]))",
      "unless": "<kbd|cursor-pointer|(?<![\\w:-])gap-(?:0\\.5|1)(?![\\w.-])",
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/promptbox/banner/QueuedMessagesCountPill.tsx",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "plugins/theme-preview"
      ],
      "note": "A rounded, filled `tabular-nums` span at 10 or 11 px: a hand-made count. `SECTION_COUNT_CLASS`, or `PromptStackCountSlot` for the composer stack."
    },
    {
      "id": "red-count-pills",
      "pattern": "(?<![\\w:-])rounded-full(?![\\w-])[^\"'`]*(?<![\\w:-])bg-destructive(?![\\w/-])[^\"'`]*(?<![\\w:-])text-(?:2xs|\\[(?:9|10|11)px\\])(?![\\w-])|(?<![\\w:-])bg-destructive(?![\\w/-])[^\"'`]*(?<![\\w:-])rounded-full(?![\\w-])[^\"'`]*(?<![\\w:-])text-(?:2xs|\\[(?:9|10|11)px\\])(?![\\w-])",
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "plugins/theme-preview"
      ],
      "note": "A solid red count. `NavBadgeMark` with `attention` for unread and mentions, `failed` only when an item failed."
    },
    {
      "id": "corner-dots",
      "pattern": "[\"'`](?=[^\"'`]*(?<![\\w:-])absolute(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])rounded-full(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])(?:size-(?:1\\.5|2|2\\.5|\\[[5-9]px\\])|h-(?:1\\.5|2) w-(?:1\\.5|2)|w-(?:1\\.5|2) h-(?:1\\.5|2))(?![\\w.-]))",
      "unless": "account-connection-dot",
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "plugins/theme-preview"
      ],
      "note": "A 6 to 8 px dot pinned to the corner of a glyph, button or avatar. `NavBadgeMark` positioned with `className`."
    },
    {
      "id": "corner-counts",
      "pattern": "[\"'`](?=[^\"'`]*(?<![\\w:-])absolute(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])rounded-full(?![\\w-]))(?=[^\"'`]*(?<![\\w:-])-(?:top|right)-(?:px|0\\.5|1)(?![\\w.-]))(?=[^\"'`]*(?<![\\w:-])text-(?:2xs|xs|\\[(?:9|10|11)px\\])(?![\\w-]))",
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "plugins/theme-preview"
      ],
      "note": "A number pinned to the corner of a button. `NavBadgeMark` with `count`, positioned with `className`."
    },
    {
      "id": "row-news-dots",
      "pattern": "(?<![\\w:-])size-(?:1\\.5|2)(?![\\w.-])[^\"'`]*(?<![\\w:-])rounded-full(?![\\w-])[^\"'`]*(?<![\\w:-])bg-(?:timeline-accent(?:/\\d+)?|foreground)(?![\\w/-])",
      "unless": "(?<![\\w:-])(?:absolute|transition(?:-[\\w\\[\\],-]+)?)(?![\\w-])",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "plugins/theme-preview"
      ],
      "note": "An inline ink or accent dot at the end of a row or beside a title: unread (Team Chat channels and direct messages, `tone: \"attention\"`) or changed, unseen or recently installed (Glance, the mention menu, `tone: \"neutral\"`). `NavBadgeMark` dot; a label the dot carried moves to an `sr-only` span."
    },
    {
      "id": "css-count-pills",
      "pattern": "^\\s*(?::where\\([^)]*\\)\\s+)?\\.[a-z][a-z0-9-]*-count(?:--[a-z0-9-]+)?(?![\\w-])[^{]*[{,]\\s*$",
      "unless": "\\.(?:ct-count|ct-dot-count|ctf-heading-count|ctf-progress-count|cg-section-count|cg-group-count|cg-child-count|wt-side-item-count|sd-pack-skill-count|stm-runs-count)(?![\\w-])",
      "fileTypes": ["css"],
      "note": "Plugin CSS count pills with their own fill and radius. Plain text counts are named in `unless`."
    },
    {
      "id": "css-plain-text-counts",
      "leave": true,
      "pattern": "^\\s*(?::where\\([^)]*\\)\\s+)?\\.(?:ct-count|ctf-heading-count|ctf-progress-count|cg-section-count|cg-group-count|cg-child-count|wt-side-item-count|sd-pack-skill-count|stm-runs-count)(?![\\w-])[^{]*[{,]\\s*$",
      "fileTypes": ["css"],
      "note": "Leave: plain text counts in plugin CSS (Chat Topics `.ct-count`, `.ctf-heading-count`, `.ctf-progress-count`; Chat Groups `.cg-section-count`, `.cg-group-count`, `.cg-child-count`; Storage `.wt-side-item-count`; Skill Discovery `.sd-pack-skill-count`; State Machines `.stm-runs-count`). Each is a number in a text colour with no fill, radius or height, not a pill; whether they should become pills is an open question."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/notifications/NotificationCenter.tsx", "symbol": "notification count (401)", "note": "A 20 px `bg-state-hover` count at `text-xs` beside the panel title. `SECTION_COUNT_CLASS`." },
    { "file": "apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx", "symbol": "thread count (346)", "note": "\"N threads\" in a 20 px `bg-state-hover` pill after a project heading. `SECTION_COUNT_CLASS` with the number, and \"threads\" in `sr-only`." },
    { "file": "apps/app/src/components/sidebar/RailBadgeRowIndicator.tsx", "symbol": "row dot (25)", "note": "Amber or red dot before the row's count, coloured by a ternary. `NavBadgeMark` with `attention` or `failed`." },
    { "file": "apps/app/src/components/plugin/PluginSidebarEntry.tsx", "symbol": "sidebar-entry-dot (163)", "note": "8 px amber or red dot at the end of a plugin's sidebar entry. `NavBadgeMark` dot; move the test id (see Check your work)." },
    { "file": "standalone-plugins/sentry/src/ui/style.css", "symbol": ".sentry-count (207, 264)", "note": "Count pills on ink at 7 %, 4 px radius, `text-xs`, set inside an `:is()` selector the CSS rule cannot see. `SECTION_COUNT_CLASS`." },
    { "file": "plugins/tasks/views/work/rail.tsx", "symbol": "SIGNAL_DOT_CLASS (57), stage dot (466)", "note": "A 6 px dot after a stage's count: amber for `needs_you` and `unreadable`, red for `failing`. `NavBadgeMark badge={{ tone: \"attention\" }}` or `\"failed\"`; delete the map. The stage's `sr-only` description already says it." },
    { "file": "standalone-plugins/canvas/components/project-switcher.tsx", "symbol": "Other canvases count (95)", "note": "`{list.length}` in a grey `rounded-full bg-muted text-2xs` pill with no `tabular-nums`. `SECTION_COUNT_CLASS`." },
    { "file": "apps/app/src/components/native-shell/NativeShellPage.tsx", "symbol": "inbox row unread dot (137)", "leave": true, "lines": [137], "note": "Leave: the 10 px `bg-system-accent-text` unread dot on the iPhone-shell inbox row. The native shell copies iOS metrics on purpose (Text sizes excludes the file), and the dot already has `role=\"img\"` and `aria-label=\"Unread\"`." },
    { "file": "plugins/storage-retention/app.tsx", "symbol": "StorageSize (2001)", "lines": [2005], "note": "A byte size (`bytes(value)`) in a quiet `rounded-md bg-muted/50 px-1.5 py-0.5 text-xs tabular-nums` pill beside a cleanup row title. `SECTION_COUNT_CLASS`, or `Badge variant=\"secondary\"` if the wider text needs it. No rule sees it: the pill rule wants a 10 or 11 px size." },
    { "file": "standalone-plugins/decisions/app.tsx", "symbol": "OpenCount (178)", "lines": [186], "note": "The Questions nav row accessory: a bare `text-xs tabular-nums text-muted-foreground` number with `title={`${total} open`}`. Open questions wait on the person: `NavBadgeMark badge={{ count: total }}` (`attention`), with \"{total} open\" in an `sr-only` span; drop the `title`." },
    { "file": "standalone-plugins/chat-topics/app.css", "symbol": ".ct-unread-dot (767)", "lines": [767, 778, 783], "note": "A 6 px `--success` dot pinned left of an unread chat row (4 px in the feed and beside an agent dot), drawn by `<span className=\"ct-unread-dot\" aria-hidden />` (`app.tsx:484`). Unread is work for the person: `NavBadgeMark badge={{ tone: \"attention\" }}` placed with `className`; delete the three rules." },
    { "file": "standalone-plugins/chat-topics/app.css", "symbol": ".ct-item-dot (787)", "lines": [787, 795], "note": "A 6 px `--success` dot (8 px on pinned top-level rows) before a project item with unseen changes, `<span className=\"ct-item-dot\" aria-label=\"Unseen changes\" />` (`project-items.tsx:438`). News: `NavBadgeMark badge={{ tone: \"neutral\" }}` with \"Unseen changes\" in an `sr-only` span; delete both rules." },
    { "file": "standalone-plugins/chat-topics/app.css", "symbol": ".ct-summary-circle (2394)", "lines": [2394, 2406, 2410, 2414], "note": "18 px count pills on `--success`, `--warning` or `--destructive` fills (`project-items.tsx:409`, whose `title` repeats its `aria-label`), from `resolveSummaryBadges` (\"N ready to check off\" on success, blocked children on warning) or a plugin's `experimental_summaryBadges`. Each counts children waiting on the person or failed: `NavBadgeMark badge={{ count, tone }}` with `success` and `warning` → `attention`, `error` → `failed`. `NavBadgeMark` is `aria-hidden` and takes no `aria-label`, so the label moves to an `sr-only` span beside it; drop the `title` and delete the four rules." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**47 matching lines in 33 files** (app 15 · standalone plugins 19 · plugins 13), plus 12 listed by hand.

### `tw-count-pills` — 8 lines in 8 files

A rounded, filled `tabular-nums` span at 10 or 11 px: a hand-made count. `SECTION_COUNT_CLASS`, or `PromptStackCountSlot` for the composer stack.

| File | Lines |
| --- | --- |
| [apps/app/src/components/onboarding/OnboardingStage.tsx](../../../apps/app/src/components/onboarding/OnboardingStage.tsx) | 332 |
| [apps/app/src/components/plugin/management/BrowsePluginsTab.tsx](../../../apps/app/src/components/plugin/management/BrowsePluginsTab.tsx) | 268 |
| [apps/app/src/components/plugin/management/PluginAuthorPage.tsx](../../../apps/app/src/components/plugin/management/PluginAuthorPage.tsx) | 179 |
| [apps/app/src/components/plugin/management/PluginBrowseControls.tsx](../../../apps/app/src/components/plugin/management/PluginBrowseControls.tsx) | 581 |
| [apps/app/src/components/promptbox/banner/prompt-stack-header.tsx](../../../apps/app/src/components/promptbox/banner/prompt-stack-header.tsx) | 55 |
| [apps/app/src/components/secondary-panel/info/info-list.tsx](../../../apps/app/src/components/secondary-panel/info/info-list.tsx) | 67 |
| [standalone-plugins/pursue/app.tsx](../../../standalone-plugins/pursue/app.tsx) | 228 |
| [standalone-plugins/workspace-github/components/glyphs.tsx](../../../standalone-plugins/workspace-github/components/glyphs.tsx) | 251 |

### `red-count-pills` — 7 lines in 3 files

A solid red count. `NavBadgeMark` with `attention` for unread and mentions, `failed` only when an item failed.

| File | Lines |
| --- | --- |
| [apps/app/src/components/commands/CommandPaletteBody.tsx](../../../apps/app/src/components/commands/CommandPaletteBody.tsx) | 510 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 870, 974, 979, 1110, 1298 |
| [plugins/team-chat/app/ThreadsView.tsx](../../../plugins/team-chat/app/ThreadsView.tsx) | 151 |

### `corner-dots` — 12 lines in 10 files

A 6 to 8 px dot pinned to the corner of a glyph, button or avatar. `NavBadgeMark` positioned with `className`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/composer-terminal.tsx](../../../apps/app/src/components/promptbox/composer-terminal.tsx) | 384 |
| [apps/app/src/components/promptbox/ComposerRailExtras.tsx](../../../apps/app/src/components/promptbox/ComposerRailExtras.tsx) | 200 |
| [apps/app/src/components/settings/UpdatesSettingsSection.tsx](../../../apps/app/src/components/settings/UpdatesSettingsSection.tsx) | 1249 |
| [apps/app/src/components/sidebar/RailAccountButton.tsx](../../../apps/app/src/components/sidebar/RailAccountButton.tsx) | 117 |
| [apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx](../../../apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx) | 66, 212 |
| [apps/app/src/views/thread-detail/ThreadDetailView.tsx](../../../apps/app/src/views/thread-detail/ThreadDetailView.tsx) | 3289 |
| [plugins/account-usage/components/usage-footer.tsx](../../../plugins/account-usage/components/usage-footer.tsx) | 511 |
| [plugins/account-usage/components/usage-rail.tsx](../../../plugins/account-usage/components/usage-rail.tsx) | 299, 305 |
| [plugins/provider-usage/app.tsx](../../../plugins/provider-usage/app.tsx) | 911 |
| [standalone-plugins/canvas/components/header.tsx](../../../standalone-plugins/canvas/components/header.tsx) | 88 |

### `corner-counts` — 2 lines in 2 files

A number pinned to the corner of a button. `NavBadgeMark` with `count`, positioned with `className`.

| File | Lines |
| --- | --- |
| [plugins/agent-annotations/app.tsx](../../../plugins/agent-annotations/app.tsx) | 732 |
| [standalone-plugins/self-improvement/app.tsx](../../../standalone-plugins/self-improvement/app.tsx) | 145 |

### `row-news-dots` — 5 lines in 4 files

An inline ink or accent dot at the end of a row or beside a title: unread (Team Chat channels and direct messages, `tone: "attention"`) or changed, unseen or recently installed (Glance, the mention menu, `tone: "neutral"`). `NavBadgeMark` dot; a label the dot carried moves to an `sr-only` span.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/mentions/MentionMenu.tsx](../../../apps/app/src/components/promptbox/mentions/MentionMenu.tsx) | 708 |
| [plugins/team-chat/app/ChatSidebar.tsx](../../../plugins/team-chat/app/ChatSidebar.tsx) | 983, 1114 |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | 77 |
| [standalone-plugins/glance/components/page.tsx](../../../standalone-plugins/glance/components/page.tsx) | 276 |

### `css-count-pills` — 13 lines in 7 files

Plugin CSS count pills with their own fill and radius. Plain text counts are named in `unless`.

| File | Lines |
| --- | --- |
| [standalone-plugins/branch-tree/app.css](../../../standalone-plugins/branch-tree/app.css) | 74, 83 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 2046 |
| [standalone-plugins/chat-topics/decision-inbox.css](../../../standalone-plugins/chat-topics/decision-inbox.css) | 590 |
| [standalone-plugins/state-machines/src/styles/graph.css](../../../standalone-plugins/state-machines/src/styles/graph.css) | 730 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 319, 335 |
| [standalone-plugins/stats/app.css](../../../standalone-plugins/stats/app.css) | 824 |
| [standalone-plugins/workdesk/app.css](../../../standalone-plugins/workdesk/app.css) | 189, 203, 206, 208, 789 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/notifications/NotificationCenter.tsx](../../../apps/app/src/components/notifications/NotificationCenter.tsx) | `notification count (401)` | A 20 px `bg-state-hover` count at `text-xs` beside the panel title. `SECTION_COUNT_CLASS`. |
| [apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx](../../../apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx) | `thread count (346)` | "N threads" in a 20 px `bg-state-hover` pill after a project heading. `SECTION_COUNT_CLASS` with the number, and "threads" in `sr-only`. |
| [apps/app/src/components/sidebar/RailBadgeRowIndicator.tsx](../../../apps/app/src/components/sidebar/RailBadgeRowIndicator.tsx) | `row dot (25)` | Amber or red dot before the row's count, coloured by a ternary. `NavBadgeMark` with `attention` or `failed`. |
| [apps/app/src/components/plugin/PluginSidebarEntry.tsx](../../../apps/app/src/components/plugin/PluginSidebarEntry.tsx) | `sidebar-entry-dot (163)` | 8 px amber or red dot at the end of a plugin's sidebar entry. `NavBadgeMark` dot; move the test id (see Check your work). |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | `.sentry-count (207, 264)` | Count pills on ink at 7 %, 4 px radius, `text-xs`, set inside an `:is()` selector the CSS rule cannot see. `SECTION_COUNT_CLASS`. |
| [plugins/tasks/views/work/rail.tsx](../../../plugins/tasks/views/work/rail.tsx) | `SIGNAL_DOT_CLASS (57), stage dot (466)` | A 6 px dot after a stage's count: amber for `needs_you` and `unreadable`, red for `failing`. `NavBadgeMark badge={{ tone: "attention" }}` or `"failed"`; delete the map. The stage's `sr-only` description already says it. |
| [standalone-plugins/canvas/components/project-switcher.tsx](../../../standalone-plugins/canvas/components/project-switcher.tsx) | `Other canvases count (95)` | `{list.length}` in a grey `rounded-full bg-muted text-2xs` pill with no `tabular-nums`. `SECTION_COUNT_CLASS`. |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | `StorageSize (2001)`, lines 2005 | A byte size (`bytes(value)`) in a quiet `rounded-md bg-muted/50 px-1.5 py-0.5 text-xs tabular-nums` pill beside a cleanup row title. `SECTION_COUNT_CLASS`, or `Badge variant="secondary"` if the wider text needs it. No rule sees it: the pill rule wants a 10 or 11 px size. |
| [standalone-plugins/decisions/app.tsx](../../../standalone-plugins/decisions/app.tsx) | `OpenCount (178)`, lines 186 | The Questions nav row accessory: a bare `text-xs tabular-nums text-muted-foreground` number with `title={`${total} open`}`. Open questions wait on the person: `NavBadgeMark badge={{ count: total }}` (`attention`), with "{total} open" in an `sr-only` span; drop the `title`. |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | `.ct-unread-dot (767)`, lines 767, 778, 783 | A 6 px `--success` dot pinned left of an unread chat row (4 px in the feed and beside an agent dot), drawn by `<span className="ct-unread-dot" aria-hidden />` (`app.tsx:484`). Unread is work for the person: `NavBadgeMark badge={{ tone: "attention" }}` placed with `className`; delete the three rules. |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | `.ct-item-dot (787)`, lines 787, 795 | A 6 px `--success` dot (8 px on pinned top-level rows) before a project item with unseen changes, `<span className="ct-item-dot" aria-label="Unseen changes" />` (`project-items.tsx:438`). News: `NavBadgeMark badge={{ tone: "neutral" }}` with "Unseen changes" in an `sr-only` span; delete both rules. |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | `.ct-summary-circle (2394)`, lines 2394, 2406, 2410, 2414 | 18 px count pills on `--success`, `--warning` or `--destructive` fills (`project-items.tsx:409`, whose `title` repeats its `aria-label`), from `resolveSummaryBadges` ("N ready to check off" on success, blocked children on warning) or a plugin's `experimental_summaryBadges`. Each counts children waiting on the person or failed: `NavBadgeMark badge={{ count, tone }}` with `success` and `warning` → `attention`, `error` → `failed`. `NavBadgeMark` is `aria-hidden` and takes no `aria-label`, so the label moves to an `sr-only` span beside it; drop the `title` and delete the four rules. |

## Left alone on purpose

9 more sites match this family but stay as they are, for the reason in each rule, plus 1 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `css-plain-text-counts` — 9 lines in 5 files

Leave: plain text counts in plugin CSS (Chat Topics `.ct-count`, `.ctf-heading-count`, `.ctf-progress-count`; Chat Groups `.cg-section-count`, `.cg-group-count`, `.cg-child-count`; Storage `.wt-side-item-count`; Skill Discovery `.sd-pack-skill-count`; State Machines `.stm-runs-count`). Each is a number in a text colour with no fill, radius or height, not a pill; whether they should become pills is an open question.

| File | Lines |
| --- | --- |
| [plugins/storage-retention/src/worktrees/style.css](../../../plugins/storage-retention/src/worktrees/style.css) | 902 |
| [standalone-plugins/chat-groups/app.css](../../../standalone-plugins/chat-groups/app.css) | 142, 199, 259 |
| [standalone-plugins/chat-topics/app.css](../../../standalone-plugins/chat-topics/app.css) | 606, 1254, 1932 |
| [standalone-plugins/skill-discovery/app.css](../../../standalone-plugins/skill-discovery/app.css) | 1002 |
| [standalone-plugins/state-machines/src/styles/chrome.css](../../../standalone-plugins/state-machines/src/styles/chrome.css) | 444 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/native-shell/NativeShellPage.tsx](../../../apps/app/src/components/native-shell/NativeShellPage.tsx) | `inbox row unread dot (137)`, lines 137 | Leave: the 10 px `bg-system-accent-text` unread dot on the iPhone-shell inbox row. The native shell copies iOS metrics on purpose (Text sizes excludes the file), and the dot already has `role="img"` and `aria-label="Unread"`. |

<!-- inventory:end -->

## Open questions

- **Owner:** Team Chat paints unread and mention counts solid red ([`ChatSidebar.tsx:870`, `:974`, `:979`, `:1110`, `:1298`](../../../plugins/team-chat/app/ChatSidebar.tsx), [`ThreadsView.tsx:151`](../../../plugins/team-chat/app/ThreadsView.tsx)). `NavBadgeTone` says "`neutral` is news; `attention` and `failed` are work for the person" (`nav-strip.tsx:33`). Mentions ask for the person; are unread messages work (`attention`) or news (`neutral`)? **Until decided:** give both unread and mention counts `tone: "attention"`, as the recipe does.
- [`CommandPaletteBody.tsx:509`](../../../apps/app/src/components/commands/CommandPaletteBody.tsx) draws a plugin's `badgeCount` as a 16 px red count, and the SDK gives `badgeCount` no meaning or tone (`packages/plugin-sdk/src/app-contract.ts:2611`). The only plugin that sets it is Team Chat, for unread messages (`plugins/team-chat/app.tsx:1810`). **Until decided:** draw it with `NavBadgeMark` in the tone Team Chat's unread counts take (`attention` today).
- `composer-terminal.tsx:384` marks a running terminal with a hand-drawn green corner dot. `DESIGN.md` gives running the `StatusDot` `active` arc, but `StatusDot` is 12 px (`status-dot.tsx:79`) and does not fit the corner of the 16 px glyph, and `NavBadgeMark` has no running tone. **Until decided:** leave the dot as it is.
- [`HomeOrientation.tsx:298`](../../../apps/app/src/views/home-orientation/HomeOrientation.tsx) tints `SECTION_COUNT_CLASS` with `bg-destructive/10 text-destructive-text` for an error group and `bg-surface-attention` for an attention group, overriding its fill. **Until decided:** leave HomeOrientation as it is (Leave alone); for any other count that must show failure, use `NavBadgeMark` with `failed`, as the recipe says.
- **Owner:** `PromptStackMoreCount` says `+N more` in a 20 px pill ([`prompt-stack-header.tsx:51`](../../../apps/app/src/components/promptbox/banner/prompt-stack-header.tsx)); `PromptStackCountSlot` says `+N` in 16 px. May the composer header drop the word "more"? **Until decided:** leave `PromptStackMoreCount` as it is.
- **Owner:** Several plugin lists show plain text counts with no fill (`.ct-count`, `.cg-section-count` and the others under Leave alone). Should a count beside a heading always be the `SECTION_COUNT_CLASS` pill? **Until decided:** leave them as text.
