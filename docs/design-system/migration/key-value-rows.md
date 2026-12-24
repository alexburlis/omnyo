# Key and value rows

Hand-made label and value lists (`<dl>` grids, plugin CSS lists, span grids) move onto one shared key and value list. Target: **Build first**, [`DetailCard` and `DetailRow`](key-value-rows.md#build-first) moved from the app into `@omnyo/shared-ui/detail-card`.

There is no shared owner yet. The app has `DetailCard` and `DetailRow` in [`apps/app/src/components/ui/detail-card.tsx`](../../../apps/app/src/components/ui/detail-card.tsx), used by four app files, and [App parts](../app-parts.md#key-and-value-rows) proposes moving them to shared-ui. Plugins cannot import them, so every plugin draws its own. Do [Build first](#build-first) before moving any plugin site; app sites can move to the app module today and change only their import later.

## Spot it

| Variant | Real example | What it is |
| --- | --- | --- |
| Tailwind `<dl>` grid | `plugins/account-pool/app.tsx:2501` `<dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-2 border-t border-border pt-4 text-sm">` with `<dt className="text-muted-foreground">Email</dt>` | The most common copy: a two-column grid, label muted. Label columns seen: 44 px, 76 px (`4.75rem`), 96 px, 112 px (`7rem`, `w-28`), 128 px (`8rem`), and `auto` or `max-content`. |
| Local component | `plugins/omnyo-account/app.tsx:194` `function DetailRow` (`flex items-baseline gap-3`, `dt` `w-24 text-xs text-muted-foreground`, `dd` `truncate text-sm`); `standalone-plugins/state-machines/src/ui/inspector/fields.tsx:338` `KvGrid` and `KvRow` (`mono` prop); `apps/app/src/components/plugin/management/plugin-ui.tsx:317` `KeyValueGrid` (`grid-cols-[8rem_1fr]`, mono values) | A plugin's own `DetailRow`. The rule finds the `<dl>` inside each. |
| Plugin CSS `<dl>` | `standalone-plugins/skill-discovery/library-page.tsx:342` `<dl className="sd-meta">` with `.sd-meta { grid-template-columns: max-content minmax(0, 1fr); gap: 7px 12px; border-top: 1px solid var(--sd-faint) }` (`app.css:515`) | The same list styled in plugin CSS: `.sd-meta`, `.stm-kv-grid`, `.stm-kv-list`, `.stm-brief-kv`, `.ctf-peek-lines`, and Sentry's plain `<dl>` (`issue-card.tsx:139`). |
| Label over value | `apps/app/src/components/plugin/management/PluginMarketplaceListing.tsx:82` `<dl className="grid grid-cols-2 gap-x-6 gap-y-4">` with `PluginDetailMetadataItem` (`dt` `text-2xs font-medium text-subtle-foreground`, `dd` `text-xs`) | Stacked pairs laid out in columns. Also `apps/app/src/components/settings/CapabilityInventory.tsx:63` and the goal card's Tokens used and Time spent (`apps/app/src/components/promptbox/banner/ThreadGoalCard.tsx:180`, `grid grid-cols-2 gap-3 text-xs`, `dt` `text-subtle-foreground`, `dd` `font-medium tabular-nums`). |
| Value at the end | `plugins/workflows/src/app.tsx:1402` `<dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">` with `<dd className="text-right text-muted-foreground">` | Numbers or short values aligned to the right edge. Also the composer's chat details (`apps/app/src/views/thread-detail/ThreadDetailHeader.tsx:577`) and `.stm-brief-kv` (`justify-content: space-between`). |
| Divided rows | `plugins/automations/workflow-setup.tsx:777` `<dl className="mt-4 grid gap-px overflow-hidden rounded-lg border border-border-seam bg-border-seam text-sm sm:grid-cols-[max-content_minmax(0,1fr)]">` | Rows separated by lines. Also `.stm-kv-list` (`base.css:494`, 8 px rows, hairline border) and `standalone-plugins/stats/components/stats-health.tsx:39` (`border-b` rows, two columns from `sm`). |
| Stacks on narrow screens | `plugins/automations/workflow-panel.tsx:671` `grid … sm:grid-cols-[max-content_minmax(0,1fr)]` | Label above value until the `sm` breakpoint (640 px), then side by side. |
| Inline sentence | `plugins/storage-retention/managed-panel.tsx:583` `<dl className="space-y-1 text-xs text-muted-foreground">` with `<dt className="inline">Owner: </dt><dd className="inline break-all">` | Pairs read as one line of fine print. |
| Shortcut list | `standalone-plugins/workspace-github/components/workbench.tsx:1158` `<dl className="flex flex-col gap-1.5">` with the action in `dt` and `Kbd` keys in `dd` | A list of keyboard shortcuts. Also `standalone-plugins/state-machines/src/ui/graph/Canvas.tsx:1920` (keys in `dt`, `.stm-shortcut-row`). |
| Spans inside a link | `apps/app/src/components/settings/VersionOverview.tsx:43` `<span className="mt-1.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">` inside a `Link` | A `dl` is not allowed inside a link or button, so the grid is drawn with `span`s. |

## Recipe

Wait for [Build first](#build-first). Then:

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { DetailCard, DetailRow } from "@omnyo/shared-ui/detail-card";` (today, in the app only: `@/components/ui/detail-card.js`) |
| `plugins/*` | `import { DetailCard, DetailRow } from "@/components/ui/detail-card";` |
| `standalone-plugins/*` in this repository | `import { DetailCard, DetailRow } from "@omnyo/shared-ui/detail-card";` |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/detail-card.json`, then import from `@/components/ui/detail-card`. The registry item does not exist until Build first adds it. |

### Tailwind `<dl>` grid

```tsx
// Before: plugins/account-pool/app.tsx:2501
<dl className="grid grid-cols-[7rem_1fr] gap-x-3 gap-y-2 border-t border-border pt-4 text-sm">
  <dt className="text-muted-foreground">Email</dt>
  <dd className="break-all">{account.email}</dd>
  …
</dl>

// After
<DetailCard appearance="flat" labelWidth="7rem" textSize="sm" className="border-t border-border pt-4">
  <DetailRow label="Email" valueClassName="break-all">{account.email}</DetailRow>
  …
</DetailCard>
```

| Hand-written | Shared |
| --- | --- |
| `<dl className="grid grid-cols-[<width>_1fr] …">` | `<DetailCard appearance="flat" labelWidth="<width>">`. Use `appearance="card"` only where the list sat in a small bordered box of its own. |
| `grid-cols-[auto_…]`, `grid-cols-[max-content_…]`, `max-content` in CSS | `labelWidth="max-content"` |
| A percentage column (`minmax(84px, 38%)` in `.stm-kv-grid`) | `labelWidth="38%"`, or a fixed width that fits the longest label. |
| `text-sm` on the list | `textSize="sm"`; leave it out for `text-xs` |
| `gap-y-*` | Drop it; rows are 4 px apart. Ask before keeping a larger gap. |
| `<dt className="text-muted-foreground">` + `<dd>` | `<DetailRow label="…">value</DetailRow>` |
| `<div className="contents">` or `Fragment` around a pair | Drop it; `DetailRow` draws the pair. |
| `font-mono`, `break-all`, `break-words`, `truncate`, `tabular-nums` on the value | `valueClassName` |
| `text-right`, `justify-end`, `justify-content: space-between` | `valueAlign="end"` |
| `items-baseline`, values that wrap to several lines | `align="start"` |
| `text-subtle-foreground` or `text-2xs` on the label | Drop it; labels are `text-muted-foreground` at the list's size. This is a visual change. |
| `border-t`, `pt-*`, `mt-*`, `px-*` on the list | Keep in `className` on `DetailCard`. |
| An icon before the label | `label={<DetailRowIconLabel icon="Clock">Started</DetailRowIconLabel>}` |
| Keys in a shortcut list | `label` holds the action text and the value holds the `Kbd` keys with `valueAlign="end"`; where the keys come first (`Canvas.tsx:1920`), pass the `Kbd` as `label` and use `labelWidth="max-content"`. |

### Local component

Replace the local component's body with `DetailRow`, then inline it.

```tsx
// Before: plugins/omnyo-account/app.tsx:194
function DetailRow({ label, children }) {
  return (
    <div className="flex items-baseline gap-3">
      <dt className="w-24 shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-sm">{children}</dd>
    </div>
  );
}

// After: delete it, import DetailRow, and wrap the rows
<DetailCard appearance="flat" textSize="sm">
  <DetailRow label="Server" align="start" valueClassName="truncate">…</DetailRow>
</DetailCard>
```

`KvRow`'s `mono` prop becomes `valueClassName="font-mono"`. `KeyValueGrid` in `plugin-ui.tsx` becomes `DetailCard labelWidth="8rem" appearance="flat"` with `valueClassName="break-words font-mono"`.

### Plugin CSS `<dl>`

Render `DetailCard appearance="flat"` and `DetailRow`, then delete the list's CSS (`.sd-meta`, `.sd-meta dt`, `.sd-meta dd`, and so on). Keep only spacing around the list, as Tailwind classes on `DetailCard` (`.sd-meta`'s `margin-block: 13px; padding-top: 12px; border-top` becomes `className="my-3 border-t border-border pt-3"`).

### Label over value

```tsx
// Before: apps/app/src/components/plugin/management/PluginMarketplaceListing.tsx:82
<dl className="grid grid-cols-2 gap-x-6 gap-y-4">
  <PluginDetailMetadataItem label="Version">{version}</PluginDetailMetadataItem>
</dl>

// After
<DetailCard appearance="flat" className="grid grid-cols-2 gap-x-6 gap-y-4">
  <DetailRow label="Version" orientation="vertical">{version}</DetailRow>
</DetailCard>
```

The goal card (`ThreadGoalCard.tsx:180`) is the same shape with a meter under one value:

```tsx
// Before
<dl className="grid grid-cols-2 gap-3 px-3.5 pb-3 pt-3 text-xs">
  <div className="min-w-0">
    <dt className="text-subtle-foreground">Tokens used</dt>
    <dd className="mt-0.5 truncate font-medium tabular-nums text-foreground">
      {goal.tokensUsed.toLocaleString()}
      …
    </dd>
    <Progress aria-label={formatTokenUsage(goal)} className="mt-1.5 h-1" value={…} />
  </div>
  …
</dl>

// After
<DetailCard appearance="flat" className="grid grid-cols-2 gap-3 px-3.5 pb-3 pt-3">
  <DetailRow label="Tokens used" orientation="vertical" valueClassName="truncate font-medium tabular-nums">
    {goal.tokensUsed.toLocaleString()}
    …
    {goal.tokenBudget === null ? null : <Progress aria-label={formatTokenUsage(goal)} className="mt-1.5 h-1" value={…} />}
  </DetailRow>
  <DetailRow label="Time spent" orientation="vertical" valueClassName="font-medium tabular-nums">
    {formatDuration(goal.timeUsedSeconds)}
  </DetailRow>
</DetailCard>
```

The `Progress` moves inside the value, so it sits in the `dd`; the label turns from `text-subtle-foreground` to the shared `text-muted-foreground`.

### Divided rows

`<DetailCard appearance="flat" divided>`. The `gap-px` border trick in `workflow-setup.tsx:777` (recessed label cells on a `bg-border-seam` grid) becomes plain divided rows inside `Card variant="flat" className="px-3"`; the label cells lose their recessed fill.

### Stacks on narrow screens

`orientation="responsive"` on each `DetailRow`. It stacks below 36 rem of container width rather than the 640 px viewport breakpoint, so it also stacks in a narrow side panel.

### Inline sentence

Leave `managed-panel.tsx:583` until Build first is done, then use `DetailCard appearance="flat"` with `labelWidth="max-content"`. If the one-line sentence look must stay, keep the `dl` and say why in a comment.

### Spans inside a link

A `Link` or `button` cannot hold a `dl`. Keep the `span`s and use the exported classes:

```tsx
// After: apps/app/src/components/settings/VersionOverview.tsx:43
<span className={cn(DETAIL_GRID_CLASS, "mt-1.5")} style={{ "--detail-label-width": "max-content" } as CSSProperties}>
  <span className={DETAIL_LABEL_CLASS}>{row.label}</span>
  <span className={cn(DETAIL_VALUE_CLASS, "truncate text-right font-mono tabular-nums")}>{row.value}</span>
</span>
```

The link already carries the pairs in its `aria-label`, so nothing changes for screen readers.

### When the target lacks something

Missing today and planned in Build first: `textSize`, `divided`, `valueAlign`, `labelWidth="max-content"`, `orientation="responsive"` and the two class exports. If a site needs something else (a value with its own fill, say), add it to the shared module first in its own commit, with its catalog example, then migrate, as the [playbook](README.md#when-the-target-is-missing-something) says. Do not fork `DetailRow` in the plugin.

## Leave alone

| Sites | Why |
| --- | --- |
| Stat tiles: `standalone-plugins/glance/components/card.tsx:238` (Facts grid), `standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx:659` (`.stm-brief-kpis`), `standalone-plugins/state-machines/src/ui/instance/LiveInspector.tsx:272` (`.stm-run-summary`, three stat cells), `standalone-plugins/workspace-github/components/inspector.tsx:272` (`MetaGrid`, a strip of stat cells); and without a `dl`: `plugins/account-pool/AccountListRow.tsx:58` (`QuotaValue`, a quota cell, uppercase 10 px label over a percentage), `standalone-plugins/chat-topics/components/task-overview.tsx:223` (the Machine usage strip of `.ct-task-metric` tiles) and `.omnyo-inline-metric` (`standalone-plugins/inline-ui/app.css:141`, the agent-written metrics block) | Large values in tiles or a strip, not a label and value list. No shared owner; see Open questions. The `<dl>` tiles are counted under `stat-tiles` and the others listed by hand, all left alone. |
| `plugins/account-usage/components/speed-allowance.tsx:227` | Inline factor chips (`flex flex-wrap`), not rows. |
| `apps/app/src/components/ui/markdown-preview.tsx:2370` | Markdown front matter, drawn by the Markdown renderer as part of the document. |
| `plugins/account-pool/app.tsx:1005` | A quota row whose value is a meter, built from `div`s. |
| `PluginDetailRow` (`apps/app/src/components/tools/plugin-detail-table.tsx`) | A table row. [Data tables](data-tables.md). |
| `SettingsDetailRow` (`apps/app/src/components/ui/settings-section.tsx`) | A `text-sm`, container-responsive pair that stays with the settings module. [Settings sections](settings-sections.md). |
| `dt` labels with `uppercase` | Count here, not under [Section headers](section-headers.md): the label look goes away with `DetailRow`. |

## Check your work

1. Run the tests next to what you changed, through the build queue. For example:
   - `pnpm run queue:run -- --label key-value-rows -- pnpm --filter @omnyo/app exec vitest run src/components/plugin/management/plugin-ui.test.tsx`
   - `pnpm run queue:run -- --label key-value-rows -- pnpm --dir plugins/account-pool exec vitest run app.test.tsx`
   - `pnpm run queue:run -- --label key-value-rows -- pnpm --dir standalone-plugins/state-machines exec vitest run tests/ui`
2. Search the tests for queries on the list: `rg -n 'querySelector(All)?\("d[ltd]|"(term|definition)"' <folder> -g '*.test.*'`. They keep working, since the shared part still renders `dl`, `dt` and `dd`; class assertions on the old grid do not.
3. Open the catalog (`pnpm --filter @omnyo/app storybook`), Rows and lists → Key and value list, once Build first adds it.
4. Light and dark: labels are `--muted-foreground`, values `--foreground`.
5. Coarse pointer on a phone: `text-xs` grows to 14 px and `text-sm` to 15 px; check that long labels still fit the label column, or use `max-content`.
6. Forced colours (DevTools → Rendering → `forced-colors: active`): `appearance="card"` keeps its border; divided rows keep their lines.
7. With a screen reader, each pair is read as term then definition.
8. Rerun `node scripts/design-system-inventory.mjs` and commit the smaller inventory.

## Build first

Move `apps/app/src/components/ui/detail-card.tsx` to `packages/shared-ui/src/components/ui/detail-card.tsx`, add the props below, and repoint the four app importers (`ThreadGitActionDialog.tsx`, `ThreadMetadataCard.tsx`, `ThreadMetadataContent.tsx`, `ChangedFilesDetailRow.tsx`). The steps for a move are in [App parts](../app-parts.md#parts-that-should-move-to-shared-ui).

Module: `@omnyo/shared-ui/detail-card`. Registry item: `packages/plugin-registry/r/detail-card.json` (depends on `icon` and `utils`).

### Exports

| Export | Kind | Status |
| --- | --- | --- |
| `DetailCard` | component (`dl`) | Moves; new props below |
| `DetailRow` | component (`div` around `dt` and `dd`) | Moves; new props below |
| `DetailRowIconLabel` | component | Moves as it is |
| `DETAIL_GRID_CLASS` | class string | Moves as it is |
| `DETAIL_ROW_ICON_CLASS` | class string | Moves as it is |
| `DETAIL_LABEL_CLASS`, `DETAIL_VALUE_CLASS` | class strings | Exported for the first time, for pairs inside a link or button |

### `DetailCard` props

| Prop | Type | Default | Effect | Comes from |
| --- | --- | --- | --- | --- |
| `children` | `ReactNode` | required | `DetailRow`s | today |
| `appearance` | `"card" \| "flat"` | `"card"` | `card` adds a 6 px radius, `border-border`, `bg-surface-raised`, 8 × 4 px padding | today |
| `labelWidth` | `string` | `"96px"` | Sets `--detail-label-width`. `"max-content"` fits the widest label, so the column must belong to the list: the list becomes the grid and each row a `grid-cols-subgrid col-span-2` row. Today each row is its own grid, so `max-content` would not line rows up. | today, plus 11 `auto` or `max-content` copies |
| `textSize` | `"xs" \| "sm"` | `"xs"` | 12 px or 13 px label and value, `leading-5` | 8 copies with `text-sm` values (Account Pool, Automations, Glance, Omnyo account, `.stm-kv-row`) |
| `divided` | `boolean` | `false` | 1 px `border-border-hairline` between rows and 8 px row padding instead of the 4 px gap | `.stm-kv-list`, `workflow-setup.tsx:777`, `stats-health.tsx:39` |
| `className` | `string` | none | On the `dl`, merged last | today |
| `onScroll` | `UIEventHandler<HTMLDListElement>` | none | Passed to the `dl` | today |
| `aria-label`, `aria-labelledby` | `string` | none | Passed to the `dl` | Glance (`aria-label="Facts"`) |

### `DetailRow` props

| Prop | Type | Default | Effect | Comes from |
| --- | --- | --- | --- | --- |
| `label` | `ReactNode` | required | The `dt` | today |
| `children` | `ReactNode` | required | The `dd` | today |
| `align` | `"start" \| "center"` | `"center"` | Vertical alignment of label and value | today |
| `orientation` | `"horizontal" \| "vertical" \| "responsive"` | `"horizontal"` | `vertical` stacks the value 4 px under the label. `responsive` stacks below 36 rem of container width and sits side by side from 36 rem, as `SettingsDetailRow` does. | today, plus `workflow-panel.tsx:671`, `workflow-setup.tsx:777` |
| `valueAlign` | `"start" \| "end"` | `"start"` | `end` right-aligns the value (`text-right`, `justify-end`) | 5 copies with values at the end |
| `className`, `labelClassName`, `valueClassName` | `string` | none | Merged last on the row, `dt` and `dd` | today |

### Sizes and tokens

| Part | Value | Token |
| --- | --- | --- |
| Label | 12 px (`xs`) or 13 px (`sm`), `leading-5`, 14 or 15 px on a phone | `--text-xs`, `--text-sm`, `--muted-foreground` |
| Value | same size | `--foreground` |
| Label column | 96 px unless `labelWidth`; 12 px gap to the value | none |
| Row spacing | 4 px between rows, 2 px vertical padding; `divided`: 8 px padding and a 1 px line | `--border-hairline` |
| Card | 6 px radius, 1 px border, 8 × 4 px padding | `--radius` (`rounded-md`), `--border`, `--surface-raised` |
| Icon in a label | 12 px, 16 px on a coarse pointer under `md`; 6 px before the text | `--subtle-foreground` |

### Accessibility

- Renders `dl`, a `div` per pair, `dt` and `dd`; screen readers read term then definition.
- Nothing in the list takes focus. Buttons inside a value (copy, open) keep their own labels and `FOCUS_RING_CLASS`.
- A value that truncates must have its full text somewhere: a `title`, a tooltip, or a copy button.
- Forced colours: the card border shows as `CanvasText`; `divided` lines show too.

### Catalog page

Add `component("Rows and lists", "detail-card", "Key and value list", "Show facts about one thing as labels and values.")` to `apps/app/.ladle/catalog/manifest.ts`, with an example in `apps/app/.ladle/catalog/examples/detail-card.tsx`. Turn the existing [`detail-card.stories.tsx`](../../../apps/app/src/components/ui/detail-card.stories.tsx) into the catalog page. Show: card and flat, `xs` and `sm`, `max-content`, `divided`, `vertical` in a two-column grid, `responsive` in a narrow frame, `valueAlign="end"` with numbers, and an icon label.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "hand-made-definition-lists",
      "pattern": "<dl\\b",
      "flags": "",
      "unless": "stm-brief-kpis|stm-run-summary",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/ui/detail-card.tsx",
        "plugins/account-usage/components/speed-allowance.tsx",
        "standalone-plugins/glance/components/card.tsx",
        "standalone-plugins/workspace-github/components/inspector.tsx"
      ],
      "note": "A hand-made definition list. Becomes DetailCard with DetailRow once the module is in shared-ui. Stat tiles and inline chips are excluded."
    },
    {
      "id": "span-grid-key-values",
      "pattern": "grid grid-cols-\\[auto_minmax\\(0,1fr\\)\\] gap-x-3 gap-y-0\\.5 text-xs",
      "flags": "",
      "fileTypes": ["tsx"],
      "exclude": ["apps/app/src/components/ui/markdown-preview.tsx"],
      "note": "Label and value pairs drawn with spans inside a link. Keep the spans and use DETAIL_GRID_CLASS, DETAIL_LABEL_CLASS and DETAIL_VALUE_CLASS."
    },
    {
      "id": "stat-tiles",
      "tag": "dl",
      "pattern": "stm-brief-kpis|stm-run-summary|aria-label=\"Facts\"|border-border-seam bg-surface-raised",
      "paths": [
        "standalone-plugins/glance/components/card.tsx",
        "standalone-plugins/state-machines/src/ui/instance/LiveInspector.tsx",
        "standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx",
        "standalone-plugins/workspace-github/components/inspector.tsx"
      ],
      "leave": true,
      "note": "Stat tiles written as a `<dl>`: Glance's Facts grid, `.stm-run-summary`, `.stm-brief-kpis` and the GitHub `MetaGrid` strip. Large values in tiles or cells, not a label and value list, and no shared part owns them yet (see Open questions)."
    }
  ],
  "sites": [
    {
      "file": "apps/app/src/components/ui/detail-card.tsx",
      "symbol": "DetailCard, DetailRow, DetailRowIconLabel, DETAIL_GRID_CLASS, DETAIL_ROW_ICON_CLASS",
      "note": "The owner. Move to packages/shared-ui with the new props, add the registry item and catalog entry, and repoint its four app importers."
    },
    {
      "file": "plugins/account-pool/AccountListRow.tsx",
      "symbol": "QuotaValue",
      "lines": [58],
      "leave": true,
      "note": "A quota stat cell: an uppercase 10 px window label over a percentage, drawn with `div`s. A stat tile; it waits for the open question."
    },
    {
      "file": "standalone-plugins/chat-topics/components/task-overview.tsx",
      "symbol": "Machine usage strip, Metric (.ct-task-metric)",
      "lines": [223],
      "leave": true,
      "note": "Three `Metric` tiles (label, value and sparkline, `task-manager.css:93`) on a tinted strip. Stat tiles; they wait for the open question."
    },
    {
      "file": "standalone-plugins/inline-ui/app.css",
      "symbol": ".omnyo-inline-metric",
      "lines": [141],
      "leave": true,
      "note": "Bordered 9 px tiles (label, value, detail) for the agent-written metrics block (`blocks.tsx:57`), content under `data-omnyo-inline-ui`. Stat tiles; they wait for the open question."
    }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**36 matching lines in 31 files** (app 8 · plugins 11 · standalone plugins 17), plus 1 listed by hand.

### `hand-made-definition-lists` — 35 lines in 30 files

A hand-made definition list. Becomes DetailCard with DetailRow once the module is in shared-ui. Stat tiles and inline chips are excluded.

| File | Lines |
| --- | --- |
| [apps/app/src/components/machines/MachineHealthMonitor.tsx](../../../apps/app/src/components/machines/MachineHealthMonitor.tsx) | 243 |
| [apps/app/src/components/plugin/management/AddPluginDialog.tsx](../../../apps/app/src/components/plugin/management/AddPluginDialog.tsx) | 229 |
| [apps/app/src/components/plugin/management/plugin-ui.tsx](../../../apps/app/src/components/plugin/management/plugin-ui.tsx) | 323 |
| [apps/app/src/components/plugin/management/PluginMarketplaceListing.tsx](../../../apps/app/src/components/plugin/management/PluginMarketplaceListing.tsx) | 82 |
| [apps/app/src/components/promptbox/banner/ThreadGoalCard.tsx](../../../apps/app/src/components/promptbox/banner/ThreadGoalCard.tsx) | 177 |
| [apps/app/src/components/settings/CapabilityInventory.tsx](../../../apps/app/src/components/settings/CapabilityInventory.tsx) | 63 |
| [apps/app/src/views/thread-detail/ThreadDetailHeader.tsx](../../../apps/app/src/views/thread-detail/ThreadDetailHeader.tsx) | 613 |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | 2501 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 671 |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | 777 |
| [plugins/omnyo-account/app.tsx](../../../plugins/omnyo-account/app.tsx) | 333 |
| [plugins/provider-codex/app.tsx](../../../plugins/provider-codex/app.tsx) | 163 |
| [plugins/storage-retention/managed-panel.tsx](../../../plugins/storage-retention/managed-panel.tsx) | 587 |
| [plugins/tasks/views/detail/rail.tsx](../../../plugins/tasks/views/detail/rail.tsx) | 607, 674 |
| [plugins/tasks/views/work/linear-triage.tsx](../../../plugins/tasks/views/work/linear-triage.tsx) | 215 |
| [plugins/tasks/views/work/publication.tsx](../../../plugins/tasks/views/work/publication.tsx) | 880 |
| [plugins/workflows/src/app.tsx](../../../plugins/workflows/src/app.tsx) | 1402 |
| [standalone-plugins/glance/components/shared.tsx](../../../standalone-plugins/glance/components/shared.tsx) | 193 |
| [standalone-plugins/sentry/src/ui/issue-card.tsx](../../../standalone-plugins/sentry/src/ui/issue-card.tsx) | 139 |
| [standalone-plugins/skill-discovery/curated-browser.tsx](../../../standalone-plugins/skill-discovery/curated-browser.tsx) | 317 |
| [standalone-plugins/skill-discovery/library-page.tsx](../../../standalone-plugins/skill-discovery/library-page.tsx) | 342, 2058 |
| [standalone-plugins/skill-discovery/pack-explorer.tsx](../../../standalone-plugins/skill-discovery/pack-explorer.tsx) | 759, 910 |
| [standalone-plugins/state-machines/src/ui/graph/Canvas.tsx](../../../standalone-plugins/state-machines/src/ui/graph/Canvas.tsx) | 1920 |
| [standalone-plugins/state-machines/src/ui/inspector/DraftOverview.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/DraftOverview.tsx) | 167 |
| [standalone-plugins/state-machines/src/ui/inspector/fields.tsx](../../../standalone-plugins/state-machines/src/ui/inspector/fields.tsx) | 339 |
| [standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx](../../../standalone-plugins/state-machines/src/ui/log/InstanceLog.tsx) | 457 |
| [standalone-plugins/state-machines/src/ui/screens/MachineSettings.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachineSettings.tsx) | 67, 158, 178 |
| [standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx](../../../standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx) | 710 |
| [standalone-plugins/stats/components/stats-health.tsx](../../../standalone-plugins/stats/components/stats-health.tsx) | 39 |
| [standalone-plugins/workspace-github/components/workbench.tsx](../../../standalone-plugins/workspace-github/components/workbench.tsx) | 1235 |

### `span-grid-key-values` — 1 lines in 1 files

Label and value pairs drawn with spans inside a link. Keep the spans and use DETAIL_GRID_CLASS, DETAIL_LABEL_CLASS and DETAIL_VALUE_CLASS.

| File | Lines |
| --- | --- |
| [apps/app/src/components/settings/VersionOverview.tsx](../../../apps/app/src/components/settings/VersionOverview.tsx) | 44 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/ui/detail-card.tsx](../../../apps/app/src/components/ui/detail-card.tsx) | `DetailCard, DetailRow, DetailRowIconLabel, DETAIL_GRID_CLASS, DETAIL_ROW_ICON_CLASS` | The owner. Move to packages/shared-ui with the new props, add the registry item and catalog entry, and repoint its four app importers. |

## Left alone on purpose

4 more sites match this family but stay as they are, for the reason in each rule, plus 3 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `stat-tiles` — 4 elements in 4 files

Stat tiles written as a `<dl>`: Glance's Facts grid, `.stm-run-summary`, `.stm-brief-kpis` and the GitHub `MetaGrid` strip. Large values in tiles or cells, not a label and value list, and no shared part owns them yet (see Open questions).

| File | Lines |
| --- | --- |
| [standalone-plugins/glance/components/card.tsx](../../../standalone-plugins/glance/components/card.tsx) | 182 |
| [standalone-plugins/state-machines/src/ui/instance/LiveInspector.tsx](../../../standalone-plugins/state-machines/src/ui/instance/LiveInspector.tsx) | 272 |
| [standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx](../../../standalone-plugins/state-machines/src/ui/screens/RunOverviewScreen.tsx) | 695 |
| [standalone-plugins/workspace-github/components/inspector.tsx](../../../standalone-plugins/workspace-github/components/inspector.tsx) | 272 |

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [plugins/account-pool/AccountListRow.tsx](../../../plugins/account-pool/AccountListRow.tsx) | `QuotaValue`, lines 58 | A quota stat cell: an uppercase 10 px window label over a percentage, drawn with `div`s. A stat tile; it waits for the open question. |
| [standalone-plugins/chat-topics/components/task-overview.tsx](../../../standalone-plugins/chat-topics/components/task-overview.tsx) | `Machine usage strip, Metric (.ct-task-metric)`, lines 223 | Three `Metric` tiles (label, value and sparkline, `task-manager.css:93`) on a tinted strip. Stat tiles; they wait for the open question. |
| [standalone-plugins/inline-ui/app.css](../../../standalone-plugins/inline-ui/app.css) | `.omnyo-inline-metric`, lines 141 | Bordered 9 px tiles (label, value, detail) for the agent-written metrics block (`blocks.tsx:57`), content under `data-omnyo-inline-ui`. Stat tiles; they wait for the open question. |

<!-- inventory:end -->

## Open questions

- **Owner:** Stat tiles (Glance facts at `glance/components/card.tsx:238`, `.stm-brief-kpis`, `.stm-run-summary`, the GitHub `MetaGrid`, and without a `dl` the Account Pool quota cells, Chat Topics' `.ct-task-metric` and inline UI's `.omnyo-inline-metric`) show large values in cells, and no shared part owns them. Should Build first add a tile layout, or should they get their own family? **Until decided:** leave them as they are (Leave alone).
- `DetailCard`'s `card` look is a 6 px radius on `bg-surface-raised` (`apps/app/src/components/ui/detail-card.tsx:55`), while [Card](../components/card.md) is 16 px on `bg-card`. **Until decided:** move `DetailCard` as it is, with its own `card` look, as Build first says; do not wrap it in `Card`.
- Plugins draw some labels in `text-subtle-foreground` at `text-2xs` (`PluginMarketplaceListing.tsx:94`, `workflows/src/app.tsx:1402`, `AddPluginDialog.tsx:229`), and the goal card at `text-xs` (`ThreadGoalCard.tsx:182`); the shared label is `text-muted-foreground` at the list's size, so these labels get darker and larger. **Until decided:** take the shared label look; do not pass a text tier or size through `labelClassName`.
- `orientation="responsive"` stacks below a 36 rem container width, as `SettingsDetailRow` does (`settings-section.tsx:27`), while the Automations copies switch at the 640 px viewport breakpoint (`workflow-panel.tsx:671`, `sm:grid-cols-…`). **Until decided:** use `orientation="responsive"` with its 36 rem container threshold; do not add a viewport breakpoint.
