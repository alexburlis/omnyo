# Data tables

Hand-styled `<table>` elements and plugin table CSS move onto one shared table, and tables that are really lists of things to open move onto Resource list. Target: **Build first**, [a styled `Table`](data-tables.md#build-first) published as `@omnyo/shared-ui/table`, or [Resource list](../components/resource-list.md) for lists of things that open.

There is no shared table to use. `packages/shared-ui/src/components/ui/table.tsx` is unstyled shadcn stock: it is not in `packages/shared-ui/package.json` `exports`, the catalog excludes it ("Unused shadcn stock, published so that plugins can install it. Prefer Resource list.", `apps/app/.ladle/catalog/manifest.ts:452`), and only the registry item [`r/table.json`](../../../packages/plugin-registry/r/table.json) exists. Resource list has no columns, so it cannot show numbers side by side. Every plugin that compares numbers draws its own table.

## Spot it

| Variant | Real example | What it is |
| --- | --- | --- |
| Tailwind table | `plugins/storage-retention/app.tsx:3171` `<table className="w-full text-xs">` with `<caption className="sr-only">Storage by category</caption>`, `<th scope="col" className="pb-2 pl-3 text-right font-normal">`, `<tbody className="divide-y divide-border">` and `<td className="py-2 pl-3 text-right tabular-nums text-muted-foreground">` | Numbers by row and column. Also `:2370`, `plugins/account-usage/components/speed-allowance.tsx:254` (`text-2xs` headers, `border-sidebar-border` rows) and `standalone-plugins/stats/components/stats-health.tsx:84`. |
| Plugin CSS table | `standalone-plugins/stats/components/stats-overview.tsx:82` `<table data-testid="stats-breakdown" className="stats-data-table">` with `.stats-data-table { min-width: 1100px; font-size: 11px }` and a sticky 10 px header (`standalone-plugins/stats/app.css:766`) | The same in plugin CSS. Also `stats-speed.tsx:109` and Canvas's `.cnv-module-table` (`standalone-plugins/canvas/components/bound-module.tsx:60`, 12 px, `8px 6px` cells, end-aligned numbers, `editor.css:270`). |
| Framed table | `apps/app/src/components/tools/PluginCapabilities.tsx:697` `table-fixed border-collapse` inside a bordered box, headers `px-4 py-2 font-medium` on `bg-surface-recessed/55` with a `border-l` between them | A table in a card with shaded headers. Also `plugin-detail-table.tsx:22`, a two-column `block` table whose rows become grids and stack below 28 rem. |
| Data behind a chart | `standalone-plugins/stats/components/stats-chart.tsx:303` a bare `<table>` inside the "Chart data" fold | The readable version of a chart. |
| List drawn as a table | `standalone-plugins/state-machines/src/ui/screens/MachineList.tsx:98` `<table className="stm-table">` whose first cell holds a `button.stm-row-link` (`:165`) that opens the machine, with a context menu per row | Each row is a thing you open, not a row of numbers. Also `Versions.tsx:74`, whose `button.stm-row-link.stm-row-link--inline` (`:132`) opens the version and holds the "Latest" `Chip`. `.stm-table` (`src/styles/base.css:347`) draws 34 px headers, 56 px rows and a hover fill; `.stm-row-link::after` (`:422`) stretches the button over the row. |

## Recipe

### Which target

| What the table holds | Use |
| --- | --- |
| Rows you open (a page, a detail view), each with a name, a state and a few facts | [Resource list](../components/resource-list.md): `ResourceListPanel` and `ResourceRow` |
| Numbers or short facts compared across columns, nothing to open | The shared `Table` after [Build first](#build-first) |
| One thing's facts, a label and a value per row | [Key and value rows](key-value-rows.md) |

### List drawn as a table → Resource list

```tsx
// Before: standalone-plugins/state-machines/src/ui/screens/MachineList.tsx:97
<div className="stm-table-frame">
  <table className="stm-table">
    <thead>…Machine, Status, …</thead>
    <tbody>
      <ResourceContextMenu label={machine.name} items={…}>
        <tr className="stm-table-row">
          <td className="stm-table-primary"><button type="button" className="stm-row-link" …>{machine.name}</button></td>
          …
        </tr>
      </ResourceContextMenu>
    </tbody>
  </table>
</div>

// After
<ResourceListPanel>
  {sorted.map((machine) => (
    <ResourceRow
      key={machine.machineId}
      title={machine.name}
      onOpen={() => go({ screen: "machine", machineId: machine.machineId })}
      openLabel={`Open ${machine.name}`}
      state={<StatusBadge … />}
      trailingMeta={…the Updated time…}
      contextMenuItems={…the same items…}
    />
  ))}
</ResourceListPanel>
```

| `.stm-table` | `ResourceRow` |
| --- | --- |
| The first cell's `button.stm-row-link` (`MachineList.tsx:165`, `Versions.tsx:132`) | `title` and `onOpen`, with `openLabel`. The "Latest" `Chip` inside the Versions button goes in `titleMeta`. Delete `.stm-row-link` and its `::after` (`base.css:401` to `:435`) with the tables. |
| Status cell | `state` |
| Short facts in other columns | `description`, `titleMeta` or `trailingMeta` |
| Cells hidden on narrow screens (`stm-hide-compact`) | Drop them, or move them into `description` |
| `ResourceContextMenu` around the `tr` | `contextMenuItems` (the same item objects) |
| Column headers | Drop them; a resource row has no columns. If a column cannot be dropped, the screen is a data table: wait for Build first. |
| `.stm-table-frame` (12 px radius, `shadow-xs`) | `ResourceListPanel` draws the card. |

Then delete `.stm-table-frame`, `.stm-table` and `.stm-table-row` from `base.css` once nothing uses them. `ResourceListPanel` takes only `children` and `className`; name the list with the screen's heading. All `ResourceRow` props are on the [Resource list page](../components/resource-list.md#resourcerow).

### Numbers by row and column → `Table`

Wait for [Build first](#build-first). Then:

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@omnyo/shared-ui/table";` |
| `plugins/*` | The same names from `@/components/ui/table`. |
| `standalone-plugins/*` in this repository | The same names from `@omnyo/shared-ui/table`. |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/table.json` (the item exists today, but holds the unstyled stock version until Build first), then import from `@/components/ui/table`. |

```tsx
// Before: plugins/storage-retention/app.tsx:3171
<table className="w-full text-xs">
  <caption className="sr-only">Storage by category</caption>
  <thead>
    <tr className="text-muted-foreground">
      <th scope="col" className="pb-2 text-left font-normal">Category</th>
      <th scope="col" className="pb-2 pl-3 text-right font-normal">Items</th>
      …
  <tbody className="divide-y divide-border">
    <tr key={category.label}>
      <th scope="row" className="py-2 text-left font-normal">{category.label}</th>
      <td className="py-2 pl-3 text-right tabular-nums text-muted-foreground">{category.count}</td>

// After
<Table>
  <TableCaption className="sr-only">Storage by category</TableCaption>
  <TableHeader>
    <TableRow>
      <TableHead>Category</TableHead>
      <TableHead numeric>Items</TableHead>
      …
  <TableBody>
    <TableRow key={category.label}>
      <TableHead scope="row">{category.label}</TableHead>
      <TableCell numeric className="text-muted-foreground">{category.count}</TableCell>
```

| Hand-written | `Table` |
| --- | --- |
| `text-xs` on the table | Default. `text-sm` (`.stm-table`): `textSize="sm"`. `11px` and `10px` (`.stats-data-table`): drop them; the table is 12 px. |
| `font-normal` or `font-medium` header, `text-muted-foreground`, `text-2xs` | `TableHead`; headers are 12 px medium muted |
| `th scope="row"` with `font-normal` | `TableHead scope="row"`; it takes the body look |
| `text-right tabular-nums`, `text-align: end`, `whitespace-nowrap` on numbers | `numeric` on `TableHead` and `TableCell` |
| `divide-y divide-border`, `border-b … last:border-0`, `border-t border-sidebar-border` | Drop them; rows are divided by `--border` |
| `py-2`, `pb-2`, `pl-3`, `sm:pl-6`, `padding: 8px 6px` | Drop them; cells are 8 px by 12 px, with no outer padding |
| `py-1.5`, `py-1` | `density="compact"` |
| `position: sticky` header | `stickyHeader` |
| Row hover (`.stats-data-table tbody tr:hover`) | `hoverable`. A row that opens something belongs in Resource list instead. |
| `min-width: 1100px` and a scrolling wrapper | Keep the `min-w-*` in `className`; `Table` already scrolls sideways inside its wrapper. |
| `table-fixed`, `col` widths | Keep them in `className` and on `col`. |
| A bordered box around the table | `Card variant="flat" className="overflow-hidden"` around `Table inset` ([Cards](cards.md) owns that line). |
| Shaded header cells (`bg-surface-recessed/55`) | Drop the fill. This is a visual change. |
| `caption className="sr-only"` | `TableCaption className="sr-only"`. Every table needs a caption, visible or not. |

### Plugin CSS table

Render `Table` and its parts, then delete `.stats-data-table` (once its size is settled, see Open questions) (`standalone-plugins/stats/app.css:766` to `:795`, plus the `.stats-speed-frame` overrides at `:897`) or `.cnv-module-table` (`standalone-plugins/canvas/editor.css:270` to `:297`). Keep plugin CSS for cell content (`.stats-group-cell`, `.cnv-module-state`).

### Framed table

`PluginCapabilities.tsx:697`: `Card variant="flat" className="overflow-hidden"` around `Table inset`, keeping the `colgroup`, `PLUGIN_DETAIL_PRIMARY_COLUMN_CLASS` and, for now, `PLUGIN_DETAIL_HEADER_CELL_CLASS` on its `TableHead`s (see Open questions). `plugin-detail-table.tsx:22` turns each row into a grid and stacks name over detail below 28 rem; `Table` does not stack, so leave it (see Open questions).

### When the target lacks something

`textSize`, `density`, `stickyHeader`, `hoverable`, `inset` and `numeric` are added in Build first. For anything else (sorting, a selected row), add it to the shared `Table` first in its own commit, with its catalog example, then migrate, as the [playbook](README.md#when-the-target-is-missing-something) says.

## Leave alone

| Sites | Why |
| --- | --- |
| `apps/app/src/components/ui/markdown-preview.tsx:1315` | Tables inside rendered Markdown, styled by the Markdown renderer. |
| `apps/app/src/components/secondary-panel/FilePreview.tsx:1166` | The CSV preview: a document's own rows, in a scroller with its own cell styles. |
| `standalone-plugins/inline-ui` (`chart.tsx:403`, `comparison.tsx:127`, `records.tsx:42`) | Agent-written content blocks inside chat messages, under the plugin's own `data-omnyo-inline-ui` CSS. They are content, not controls; only Inline UI's controls move ([migration README](README.md#when-a-package-cannot-import-shared-ui-yet)). Rule `inline-ui-tables`. |
| `apps/app/src/components/pickers/ModelPickerMatrix.tsx:331`, `apps/app/src/components/sidebar/RailToolsLauncher.tsx:365` | `role="grid"` widgets with arrow-key navigation, not data tables. |
| `apps/app/.ladle/catalog/catalog-page.tsx:424`, `apps/web` | The catalog's own page and the marketing site, outside the product. |
| The frame around a table (`PluginCapabilities.tsx:696`, `plugin-detail-table.tsx:21`, `plugins/storage-retention/app.tsx:2364`) | Counted under [Cards](cards.md). |
| The "Chart data" fold around `stats-chart.tsx:303` | Counted under [Section headers](section-headers.md); only the table is counted here. |

## Check your work

1. Run the tests next to what you changed, through the build queue. For example:
   - `pnpm run queue:run -- --label data-tables -- pnpm --dir plugins/storage-retention exec vitest run app.test.tsx`
   - `pnpm run queue:run -- --label data-tables -- pnpm --dir plugins/account-usage exec vitest run components/speed-allowance.test.tsx`
   - `pnpm run queue:run -- --label data-tables -- pnpm --dir standalone-plugins/state-machines exec vitest run tests/ui`
   - `pnpm run queue:run -- --label data-tables -- pnpm --dir standalone-plugins/stats exec vitest run`
2. Search the tests for queries on table structure: `rg -n 'getAllByRole\("(row|cell|columnheader|rowheader|table)"|querySelector(All)?\("t[rdh]|stats-breakdown|model-speed' <folder> -g '*.test.*' -g '*.e2e.*'`. Rows moved to Resource list no longer have `row` and `cell` roles.
3. Open the catalog (`pnpm --filter @omnyo/app storybook`), Rows and lists → Data table, once Build first adds it; and Rows and lists → Resource list for the State Machines lists.
4. Light and dark: dividers are `--border`, headers `--muted-foreground`.
5. Coarse pointer on a phone: `text-xs` grows to 14 px; a wide table scrolls sideways inside its wrapper instead of widening the page.
6. Forced colours (DevTools → Rendering → `forced-colors: active`): row dividers show as `CanvasText`; a hover fill disappears, which is fine.
7. With a screen reader, the caption names the table, and each number is read with its row and column headers.
8. Rerun `node scripts/design-system-inventory.mjs` and commit the smaller inventory.

## Build first

Restyle the stock `packages/shared-ui/src/components/ui/table.tsx` from the hand-written copies, add `"./table"` to `packages/shared-ui/package.json` `exports`, replace the `table` line in `CATALOG_EXCLUSIONS` with a catalog entry, and regenerate `packages/plugin-registry/r/table.json` (`pnpm --filter @omnyo/plugin-registry generate`).

Module: `@omnyo/shared-ui/table`. Exports stay the stock names: `Table`, `TableHeader`, `TableBody`, `TableFooter`, `TableRow`, `TableHead`, `TableCell`, `TableCaption`. The plugin scaffold's README already tells new plugins to run `npx shadcn add ./vendor/omnyo-ui/select.json ./vendor/omnyo-ui/table.json` (`packages/templates/src/plugin-scaffold.ts:882`); today that installs the unstyled stock table, after Build first the styled one.

### What the copies have in common

| Copy | Text | Header | Cells | Dividers | Numbers |
| --- | --- | --- | --- | --- | --- |
| Storage Retention (`:2370`, `:3171`) | 12 px | 12 px normal, muted | 8 px tall padding, 12 px between columns, none outside | `divide-y divide-border` | right, `tabular-nums` |
| Speed allowance | 12 px | 10 px normal, subtle | 6 px tall padding | `border-sidebar-border` | right, `tabular-nums` |
| Stats health | 12 px | 12 px medium, muted | 8 px tall | `border-b`, none on the last row | |
| `.stats-data-table` | 11 px, no wrap | 10 px, sticky on `--card` | 12 px tall | `border-bottom` | `tabular-nums`; row hover `--surface-recessed` |
| `.cnv-module-table` | 12 px | medium, muted | 8 × 6 px | `border-block-end` | end-aligned |
| Plugin capabilities | 12 px headers | medium, muted, on `bg-surface-recessed/55` | 8 × 16 px | `divide-y divide-border` | |

### Props

`Table`:

| Prop | Type | Default | Effect | Comes from |
| --- | --- | --- | --- | --- |
| `textSize` | `"xs" \| "sm"` | `"xs"` | 12 px or 13 px cells, `tabular-nums` throughout | Most copies are 12 px; `.stm-table` is 13 px and `.stats-data-table` 11 px |
| `density` | `"default" \| "compact"` | `"default"` | Cell padding 8 px or 6 px top and bottom | Speed allowance |
| `stickyHeader` | `boolean` | `false` | Header sticks to the top of the scroller, on `--background` | `.stats-data-table` |
| `hoverable` | `boolean` | `false` | Rows fill with `--state-hover` under the pointer | `.stats-data-table` |
| `inset` | `boolean` | `false` | 16 px padding on the first and last cell, for a table inside a `Card` | Plugin capabilities, `.stm-table` |
| `className` | `string` | none | On the `table`; the scrolling wrapper stays | stock |
| other `table` attributes | | | Pass through | stock |

`TableHead` and `TableCell`:

| Prop | Type | Default | Effect | Comes from |
| --- | --- | --- | --- | --- |
| `numeric` | `boolean` | `false` | `text-right tabular-nums whitespace-nowrap` | every copy with numbers |
| `scope` (`TableHead` only) | `"col" \| "row"` | `"col"` | `row` draws the body look (normal weight, `--foreground`) | Storage Retention, Stats health |
| other `th`/`td` attributes, `className` | | | Pass through | stock |

### Sizes and tokens

| Part | Value | Token |
| --- | --- | --- |
| Cell | 12 px text (14 px on a phone), 8 px top and bottom (6 px compact), 12 px between columns, 0 outside (16 px with `inset`) | `--text-xs`, `--text-sm` |
| Header | 12 px medium, muted, bottom border | `--muted-foreground`, `--border` |
| Row | 1 px divider, none after the last row; hover `--state-hover` when `hoverable`; selected (`data-state="selected"`) `--state-active` | `--border`, `--state-hover`, `--state-active` |
| Footer | Top border, medium weight; no fill | `--border` |
| Caption | 12 px muted, under the table; usually `sr-only` | `--muted-foreground` |

Drop the stock `hover:bg-muted/50`, `data-[state=selected]:bg-muted`, `bg-muted/50` footer and the checkbox nudges: no copy uses them, and there is no `--state-selected` token.

### Accessibility

- Every table has a `TableCaption`, visible or `sr-only`.
- Column headers are `th scope="col"`, row headers `th scope="row"`.
- Rows are not interactive. A row that opens something is a Resource list row.
- A wide table scrolls inside its wrapper. The wrapper is not focusable today; if the table can overflow, give the wrapper `tabIndex={0}` and an `aria-label` so keyboard users can scroll it.
- Forced colours: dividers show as `CanvasText`.

### Catalog page

Add `component("Rows and lists", "table", "Data table", "Compare numbers across rows and columns.")` to `apps/app/.ladle/catalog/manifest.ts`, an example in `apps/app/.ladle/catalog/examples/table.tsx`, and a page `apps/app/src/components/ui/table.stories.tsx`. Show: a numeric table with a hidden caption, row headers, `compact`, `textSize="sm"`, `stickyHeader` in a short scroller, a wide table scrolling sideways, `inset` inside a `Card`, and a note pointing to Resource list for lists of things that open.

## Inventory

```inventory
{
  "rules": [
    {"id": "document-tables", "tag": "table", "pattern": "", "paths": ["apps/app/src/components/secondary-panel/FilePreview.tsx", "apps/app/src/components/ui/markdown-preview.tsx"], "leave": true, "note": "CSV previews use calculated widths. Markdown tables preserve the source document and horizontal scrolling. Keep both as content tables."},
    {
      "id": "hand-made-data-tables",
      "pattern": "<table\\b",
      "flags": "",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "apps/app/src/components/ui/markdown-preview.tsx",
        "apps/app/src/components/secondary-panel/FilePreview.tsx",
        "standalone-plugins/inline-ui",
        "standalone-plugins/state-machines/src/ui/screens/MachineList.tsx",
        "standalone-plugins/state-machines/src/ui/screens/Versions.tsx"
      ],
      "note": "A hand-styled table of numbers or facts. Becomes the shared Table once Build first restyles and publishes it."
    },
    {
      "id": "tables-that-are-lists",
      "pattern": "<table className=\"stm-table\">",
      "flags": "",
      "fileTypes": ["tsx"],
      "paths": ["standalone-plugins/state-machines"],
      "note": "A list of things to open, drawn as a table. Becomes ResourceListPanel with ResourceRow now."
    },
    {
      "id": "table-row-open-buttons",
      "tag": "button",
      "pattern": "className=\"stm-row-link(?: stm-row-link--inline)?\"",
      "paths": ["standalone-plugins/state-machines/src/ui/screens"],
      "note": "The button in a list-table's first cell that opens the machine or version (its ::after covers the row). Becomes ResourceRow title and onOpen with openLabel, with the table."
    },
    {
      "id": "inline-ui-tables",
      "leave": true,
      "tag": "table",
      "pattern": "className=\"omnyo-inline-(?:status|chart|comparison)__table\"",
      "paths": ["standalone-plugins/inline-ui"],
      "note": "Leave: tables in agent-written Inline UI blocks inside chat messages, styled by the plugin's own data-omnyo-inline-ui CSS. Chat content, not controls."
    }
  ],
  "sites": [
    {
      "file": "packages/shared-ui/src/components/ui/table.tsx",
      "symbol": "Table, TableHeader, TableBody, TableFooter, TableRow, TableHead, TableCell, TableCaption",
      "note": "The owner. Restyle from the copies, add the new props, export it from package.json, replace its catalog exclusion with an entry and regenerate r/table.json."
    }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**15 matching lines in 12 files** (app 2 · plugins 4 · standalone plugins 9), plus 1 listed by hand.

### `hand-made-data-tables` — 11 lines in 10 files

A hand-styled table of numbers or facts. Becomes the shared Table once Build first restyles and publishes it.

| File | Lines |
| --- | --- |
| [apps/app/src/components/tools/plugin-detail-table.tsx](../../../apps/app/src/components/tools/plugin-detail-table.tsx) | 22 |
| [apps/app/src/components/tools/PluginCapabilities.tsx](../../../apps/app/src/components/tools/PluginCapabilities.tsx) | 695 |
| [plugins/account-usage/components/speed-allowance.tsx](../../../plugins/account-usage/components/speed-allowance.tsx) | 254 |
| [plugins/inline-vis/reply-views.tsx](../../../plugins/inline-vis/reply-views.tsx) | 80 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 2372, 3173 |
| [standalone-plugins/canvas/components/bound-module.tsx](../../../standalone-plugins/canvas/components/bound-module.tsx) | 60 |
| [standalone-plugins/stats/components/stats-chart.tsx](../../../standalone-plugins/stats/components/stats-chart.tsx) | 303 |
| [standalone-plugins/stats/components/stats-health.tsx](../../../standalone-plugins/stats/components/stats-health.tsx) | 81 |
| [standalone-plugins/stats/components/stats-overview.tsx](../../../standalone-plugins/stats/components/stats-overview.tsx) | 83 |
| [standalone-plugins/stats/components/stats-speed.tsx](../../../standalone-plugins/stats/components/stats-speed.tsx) | 109 |

### `tables-that-are-lists` — 2 lines in 2 files

A list of things to open, drawn as a table. Becomes ResourceListPanel with ResourceRow now.

| File | Lines |
| --- | --- |
| [standalone-plugins/state-machines/src/ui/screens/MachineList.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachineList.tsx) | 98 |
| [standalone-plugins/state-machines/src/ui/screens/Versions.tsx](../../../standalone-plugins/state-machines/src/ui/screens/Versions.tsx) | 74 |

### `table-row-open-buttons` — 2 elements in 2 files

The button in a list-table's first cell that opens the machine or version (its ::after covers the row). Becomes ResourceRow title and onOpen with openLabel, with the table.

| File | Lines |
| --- | --- |
| [standalone-plugins/state-machines/src/ui/screens/MachineList.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachineList.tsx) | 165 |
| [standalone-plugins/state-machines/src/ui/screens/Versions.tsx](../../../standalone-plugins/state-machines/src/ui/screens/Versions.tsx) | 132 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [packages/shared-ui/src/components/ui/table.tsx](../../../packages/shared-ui/src/components/ui/table.tsx) | `Table, TableHeader, TableBody, TableFooter, TableRow, TableHead, TableCell, TableCaption` | The owner. Restyle from the copies, add the new props, export it from package.json, replace its catalog exclusion with an entry and regenerate r/table.json. |

## Left alone on purpose

5 more sites match this family but stay as they are, for the reason in each rule. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `document-tables` — 2 elements in 2 files

CSV previews use calculated widths. Markdown tables preserve the source document and horizontal scrolling. Keep both as content tables.

| File | Lines |
| --- | --- |
| [apps/app/src/components/secondary-panel/FilePreview.tsx](../../../apps/app/src/components/secondary-panel/FilePreview.tsx) | 1166 |
| [apps/app/src/components/ui/markdown-preview.tsx](../../../apps/app/src/components/ui/markdown-preview.tsx) | 1343 |

### `inline-ui-tables` — 3 elements in 3 files

Leave: tables in agent-written Inline UI blocks inside chat messages, styled by the plugin's own data-omnyo-inline-ui CSS. Chat content, not controls.

| File | Lines |
| --- | --- |
| [standalone-plugins/inline-ui/chart.tsx](../../../standalone-plugins/inline-ui/chart.tsx) | 403 |
| [standalone-plugins/inline-ui/comparison.tsx](../../../standalone-plugins/inline-ui/comparison.tsx) | 127 |
| [standalone-plugins/inline-ui/records.tsx](../../../standalone-plugins/inline-ui/records.tsx) | 42 |

<!-- inventory:end -->

## Open questions

- **Owner:** The catalog excludes `table` with "Unused shadcn stock, published so that plugins can install it. Prefer Resource list." (`apps/app/.ladle/catalog/manifest.ts:452`), but Resource list has no columns, so Storage Retention, Stats and the speed allowance cannot use it. Publish and style the stock table as Build first proposes? **Until decided:** move lists of things to open (State Machines `MachineList.tsx:98`, `Versions.tsx:74`) to Resource list now, and leave every numeric table as it is.
- `plugin-detail-table.tsx:16` stacks each row's name over its detail below 28 rem of container width, which the proposed `Table` cannot do, and a [key and value list](key-value-rows.md) does not exist yet either. **Until decided:** leave `PluginDetailTable` as it is.
- **Owner:** `.stats-data-table` uses 11 px cells and 10 px headers to fit 1100 px of columns (`standalone-plugins/stats/app.css:766`); the smallest proposed `textSize` is 12 px, which widens every column. Is that acceptable, or does Stats need a smaller size? **Until decided:** leave `.stats-data-table` and `stats-speed.tsx:109` on their plugin CSS.
- **Owner:** Should header cells ever be shaded? Only Plugin capabilities does (`PLUGIN_DETAIL_HEADER_CELL_CLASS`, `bg-surface-recessed/55`, `plugin-detail-table.tsx:14`). **Until decided:** build the shared `TableHead` with no fill, and keep `PLUGIN_DETAIL_HEADER_CELL_CLASS` on Plugin capabilities' header cells when it moves.
