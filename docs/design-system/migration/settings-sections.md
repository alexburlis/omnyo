# Settings sections

Hand-made settings headers, setting rows and section bodies in plugins (and two app files) move onto the settings module once it is shared. Target: **Build first**, [`SettingsSection` and `SettingsWithControl`](settings-sections.md#build-first) moved from the app into `@omnyo/shared-ui/settings-section`.

Every Settings page in the app is drawn with [`apps/app/src/components/ui/settings-section.tsx`](../../../apps/app/src/components/ui/settings-section.tsx) (35 importers). Plugins cannot import it, so the plugins that draw settings copy its classes or make up their own. [App parts](../app-parts.md#settings-sections) proposes the move. Do [Build first](#build-first) before moving any plugin site. The two app sites (`KeyboardSettingsSection.tsx`, `MachineAccessSettings.tsx`) can move to the app module today and change only their import later.

## Spot it

The description line is the fingerprint. The app module draws it as `<p className="mt-0.5 text-xs leading-snug text-subtle-foreground">`; plugin settings slots draw a near copy in `text-muted-foreground`.

| Variant | Real example | What it is |
| --- | --- | --- |
| Section header copy | `plugins/storage-retention/housekeeping-panel.tsx:168` `<h2 className="text-sm font-semibold">Housekeeping</h2>` then the description line, with an outline `Button` beside | A `SettingsSection` header without the module. Also `managed-panel.tsx:309`, `SectionHeading` (`plugins/storage-retention/app.tsx:1904`, adds a `Pill` badge and a focusable `id`), Provider Usage (`plugins/provider-usage/settings.tsx:374`, `text-muted-foreground`), and in the app `MachineAccessSettingsContent` (`apps/app/src/components/settings/MachineAccessSettings.tsx:185`, an `h2` over a `mt-1 text-xs text-subtle-foreground` description and its own `rounded-2xl` body at `:190`). Listed by hand: its description has no `leading-snug`. |
| Local `SettingsSection` | `plugins/account-pool/app.tsx:497` `function SettingsSection` with `@container/pool-section` and `<div className="border-t border-border">{children}</div>` | A full copy of the app component with a ruled body instead of a card. |
| Setting row copy | `plugins/storage-retention/app.tsx:2195` `RetentionField`: `<p className="text-sm font-normal">{label}</p>` and the description, control beside it from `sm` | A `SettingsWithControl` copy. Also `CleanupRow` (`:1941`), the suggestion rows (`:1020`) and the shortcut rows in `apps/app/src/components/settings/KeyboardSettingsSection.tsx:364`. |
| Plugin settings slot row | `plugins/keep-awake/app.tsx:230` `<h3 className="text-sm font-medium text-foreground">Prevent idle sleep</h3>` with `<p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">` and a `Switch` beside | A setting drawn inside a plugin's settings slot. Also Concurrency Limit (`app.tsx:333`, an `Input` beside), Modal sandbox (`environment-modal-sandbox/app.tsx:292`, a `Button` beside) and Account Pool's parent pooler switch (`plugins/account-pool/app.tsx:1884`, inside its own `rounded-lg border` box). Connect's "Pair your phone" row (`plugins/connect/app.tsx:711`, `AddMobileDeviceSection`, an `h3 text-xs font-medium` over a `mt-1 text-xs text-subtle-foreground` line and a `Button`) is the same thing, listed by hand. |
| Plugin CSS group | `standalone-plugins/chime/app.css:7` `.chime-card { display: grid; gap: 1rem; border-bottom: 1px solid var(--color-border, var(--border)); padding: 0 0 1rem }` with `.chime-card h3 { font-size: 0.95rem; font-weight: 600 }` | Settings groups in plugin CSS. Listed by hand. |
| Settings slot header | `plugins/provider-acp-next/app.tsx:239` `<h3 className="text-sm font-semibold text-foreground">Agent registry</h3>` with a `leading-relaxed text-muted-foreground` description and an outline button | A section header inside a plugin's slot. Listed by hand: the same classes draw agent rows further down. |

## Recipe

Wait for [Build first](#build-first). Then:

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app` | `import { SettingsSection, SettingsWithControl } from "@omnyo/shared-ui/settings-section";` (today: `@/components/ui/settings-section`) |
| `plugins/*` | `import { SettingsSection, SettingsWithControl } from "@/components/ui/settings-section";` |
| `standalone-plugins/*` in this repository | `import { SettingsSection, SettingsWithControl } from "@omnyo/shared-ui/settings-section";` |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/settings-section.json`, then import from `@/components/ui/settings-section`. The registry item does not exist until Build first adds it. |

### Section header copy

```tsx
// Before: plugins/storage-retention/housekeeping-panel.tsx:165
<section className="space-y-3" aria-label="Housekeeping">
  <div className="flex flex-wrap items-end justify-between gap-3">
    <div className="min-w-0">
      <h2 className="text-sm font-semibold">Housekeeping</h2>
      <p className="mt-0.5 text-xs leading-snug text-subtle-foreground">
        Run approved cleanup and see what is kept or held.
      </p>
    </div>
    <Button variant="outline" size="sm" …>…</Button>
  </div>
  …body…
</section>

// After
<SettingsSection
  title="Housekeeping"
  description="Run approved cleanup and see what is kept or held."
  action={<Button variant="outline" size="sm" …>…</Button>}
>
  …body…
</SettingsSection>
```

| Hand-written | Shared |
| --- | --- |
| `<section>` and its `space-y-3` | `SettingsSection` (12 px between header and body) |
| `<h2 className="text-sm font-semibold">` | `title` |
| A heading that is not `h2` (`h3` inside a plugin slot) | `headingLevel={3}`, or `{4}` under a slot title; see [Plugin settings slot row](#plugin-settings-slot-row) |
| The description `p` (`subtle` or `muted`, `leading-snug` or `leading-relaxed`) | `description`. It is `text-subtle-foreground leading-snug` everywhere, as the host draws a plugin section's own description (`PluginSettingsSections.tsx:75`), so plugin descriptions get a little lighter and tighter. The component owns type and colour. |
| A button beside the title | `action`. It stacks under the title below 36 rem of container width; `actionPlacement="inline"` keeps it beside. |
| `Pill` or another badge after the title (`SectionHeading`) | `titleBadge` |
| `id` and `tabIndex={-1}` on the heading, for a link that moves focus to it | `headingId` |
| `aria-label` on the `section` | Drop it. Today's `SettingsSection` renders a bare `section` with no name (`settings-section.tsx:22`) and an `h2` with no `id` (`:39`), so the section stops being a named region until [Build first](#build-first) adds `aria-labelledby`. No test queries one today. |
| A bordered body you drew yourself (`rounded-lg border border-border bg-card px-4 py-3`) | Drop it; `SettingsSection` draws the body (a flat [Card](../components/card.md), 16 px radius, 16 × 14 px padding). |
| A body with only a top rule (`account-pool` `border-t border-border`) | `appearance="plain" bodyClassName="border-t border-border"` |
| `text-lead` on the heading (`SectionHeading` with `id`, `storage-retention/app.tsx:1924`) | Drop it; titles are 13 px, because the component owns type size. This is a visual change. |

### App sites today

`MachineAccessSettings.tsx:183` is a full section copy in the app: replace the `section`, the header `div` and the `rounded-2xl` body (`:190`) with `<SettingsSection title={title} description="Choose how your devices reach this Omnyo server.">` from `@/components/ui/settings-section`, and put the content of the inner `px-4 py-3` `div` straight into it. `SettingsSection` pads its body `px-4 py-3.5` itself, so the inner `div` goes; keep `overflow-hidden` with `bodyClassName="overflow-hidden"`. Drop the section's `aria-label`: today's `SettingsSection` renders a plain `section` under an `h2` with no `id`, so the "Machine access" region loses its name until Build first adds `aria-labelledby`. The description changes from `mt-1` to `mt-0.5 leading-snug`. `KeyboardSettingsSection.tsx:364` is a row copy: use `SettingsWithControl` as in [Setting row copy](#setting-row-copy), keeping its two badges in your own label row.

### Local `SettingsSection`

Delete `plugins/account-pool/app.tsx:497` and import the shared one with `appearance="plain" bodyClassName="border-t border-border"`. The local `@container/pool-section` query becomes the shared `@container/settings`, with the same 36 rem step.

### Setting row copy

```tsx
// Before: plugins/storage-retention/app.tsx:2195
<div className="flex flex-col items-start justify-between gap-2.5 px-4 py-3.5 sm:flex-row sm:items-center sm:gap-5">
  <div className="min-w-0 flex-1">
    <p className="text-sm font-normal">{label}</p>
    <p className="mt-0.5 text-xs leading-snug text-subtle-foreground">{description}</p>
  </div>
  {control}
</div>

// After
<SettingsRow className="px-4 py-3.5">
  <SettingsWithControl label={label} labelId={labelId} description={description}>
    {control}
  </SettingsWithControl>
</SettingsRow>
```

| Hand-written | Shared |
| --- | --- |
| Label `p` (`text-sm font-normal`, or an `h3 text-sm font-medium` in a plugin slot) | `label`, with a `labelId` from `useId()` |
| `aria-label` on the control | Keep it when its text differs from `label`. Keep Awake's switch is named "Keep Awake" under the label "Prevent idle sleep" (`plugins/keep-awake/app.tsx:231`, `:243`), and `app.test.tsx:76`, `:137` and `:167` find it by that name. Use `aria-labelledby={labelId}` only when the `aria-label` repeats the label word for word. |
| Description `p` | `description`; extra lines under it (default shortcuts in `KeyboardSettingsSection.tsx:377`) go in the same `description` node |
| `SettingsBadge` after the label | `labelBadge` (one badge). Two badges, as in the shortcut rows, stay in your own label row; see [Label chips](label-chips.md). |
| An icon or icon tile before the label (`keep-awake` Coffee tile, the storage suggestion `Clean` icon) | `leading` |
| Control beside the label from `sm` (`sm:flex-row`) | `controlPlacement="inline"` (beside from 36 rem of container width, and always beside for a switch) |
| Control always under the label (a radio group, a list) | `controlPlacement="below"` |
| Control always beside (a small button, an `Input` with a fixed width) | `controlPlacement="trailing"` |
| Rows divided by `border-t` or `divide-y` | `SettingsRowList` around `SettingsRow`s |
| Row padding `py-2.5`, `py-3`, `py-3.5` | `SettingsRow` (10 px); keep `px-*`/`py-*` in `className` only where the body has no padding of its own |

### Plugin settings slot row

A plugin's settings slot renders under the host's own title and description (`apps/app/src/components/plugin/PluginSettingsSections.tsx:71`) with no body card around it. Draw each setting with `SettingsWithControl` and stack them with `SettingsRowList`. Do not add a `SettingsSection` for the slot as a whole: the host already titles it. Use `SettingsSection appearance="plain"` only for a group inside the slot (Keep Awake's "Machines" group, `keep-awake/app.tsx:251`). Pick the heading level from the slot's registration: the host draws a slot `title` as an `h3` (`PluginSettingsSections.tsx:71`), so use `headingLevel={4}` for a group in a slot that registers a `title` (Chime, `standalone-plugins/chime/app.tsx:525`), and `headingLevel={3}` when it registers none (Keep Awake, `keep-awake/app.tsx:404`).

Keep the group's own rule and space around the `SettingsSection`: `SettingsSection` takes no `className`. Keep Awake draws its Machines group in `<div className="space-y-3 border-t border-border pt-4">` (`app.tsx:249`); keep that `div` with `border-t border-border pt-4` and put the `SettingsSection` inside it.

### Plugin CSS group

`.chime-card` (`standalone-plugins/chime/app.tsx:323`, `:393`, `:477`): render `SettingsSection headingLevel={4} appearance="plain"` (Chime's slot registers the title "Chime settings", which the host draws as an `h3`) with `SettingsWithControl` rows, then delete `.chime-card`, `.chime-card:last-of-type`, `.chime-card h3`, `.chime-card p` and `.chime-row` from `app.css`.

`SettingsSection` takes no `className`, so the line between groups goes on the parent. `.chime-settings` is a grid with a 16 px gap (`app.css:1`), and each card had 16 px of padding above its bottom border. Add `[&>section+section]:border-t [&>section+section]:border-border [&>section+section]:pt-4` to the `chime-settings` `div`, which keeps its gap: the line sits 16 px under one group and 16 px over the next heading, as before.

The rows hold native checkboxes that [Checkboxes](checkboxes.md) moves (`app.tsx:331`, `:373`, `:489`), named today by their wrapping `label.chime-row`. Move them first. If they are still native when this family lands, give each box `aria-labelledby={labelId}` so it keeps its name, and use `controlPlacement="trailing"`: `.chime-row` kept the box beside its text at every width, and `inline` stacks it below 36 rem.

### When the target lacks something

`appearance`, `headingLevel`, `titleBadge`, `headingId` and `leading` are added in Build first. For anything else, add it to the shared module first in its own commit, with its catalog example, then migrate, as the [playbook](README.md#when-the-target-is-missing-something) says.

## Leave alone

| Sites | Why |
| --- | --- |
| The 35 app importers of `@/components/ui/settings-section` | They only change their import path when the module moves. That is part of Build first, not a site per file. |
| `SettingsBadge` copies (`apps/app/src/components/pickers/MachinePicker.tsx:48`, `plugins/account-pool/AccountListRow.tsx:18`, `plugins/storage-retention/app.tsx:1867`, `plugins/provider-usage/settings.tsx:42`) | Small tags beside a label. [Label chips](label-chips.md) owns them. |
| Radio option descriptions, `span`s with `mt-0.5 block` (`apps/app/src/components/settings/MachineAccessSettings.tsx:915`, `apps/app/src/views/MachineSettingsView.tsx:185`, `plugins/account-pool/app.tsx:839`) | Option text inside a radio choice, not a setting row. [Option cards](option-cards.md) and [Other native inputs](other-native-inputs.md). |
| `apps/app/src/components/plugin/PluginSettings.tsx:615` | The description inside a settings group's fold trigger; see [Section headers](section-headers.md). |
| `plugins/provider-acp-next/app.tsx:357` | An agent list row that reuses the description look. |
| Plugin settings stories that wrap the slot in `rounded-lg border border-border bg-card px-4 py-3.5` (`plugins/keep-awake/app.stories.tsx:27`, `plugins/memory/app.stories.tsx:29`, `plugins/push-notifications/device-settings.stories.tsx:27`) | Story frames, not product code; but the host draws no such body. See Open questions. |
| Settings bodies drawn as hand-made cards in Storage Retention (`app.tsx:962`, `:1174` and others) | Counted under [Cards](cards.md) now. When this family lands, the heading and body move together into `SettingsSection` and those lines go. |

## Check your work

1. Run the tests next to what you changed, through the build queue. For example:
   - `node scripts/build-queue.mjs --label settings-sections -- pnpm --filter @omnyo/app exec vitest run src/components/settings/KeyboardSettingsSection.test.tsx src/components/settings/MachineAccessSettings.test.tsx`
   - `node scripts/build-queue.mjs --label settings-sections -- pnpm --dir plugins/storage-retention exec vitest run app.test.tsx`
   - `node scripts/build-queue.mjs --label settings-sections -- pnpm --dir plugins/keep-awake exec vitest run app.test.tsx`
   - The same for `plugins/account-pool`, `plugins/concurrency-limit`, `plugins/provider-usage` (`settings.test.tsx`), `plugins/provider-acp-next`, `plugins/connect` and `standalone-plugins/chime`.
2. Search those tests for queries that change: `rg -n 'getByRole\("heading"|aria-label|getByLabelText' <folder> -g '*.test.*'`. A control named by `aria-label` and now by `aria-labelledby` keeps the same name only if the label text is the same.
3. Open Settings in the app and the plugin's settings page next to a built-in Settings page; titles, descriptions and row spacing should match.
4. Open the catalog (`pnpm --filter @omnyo/app storybook`), Panels → Settings section, once Build first adds it.
5. Light and dark: the body border is `--border`, the description `--subtle-foreground`.
6. Narrow the pane below 36 rem: actions stack under the title, controls under their labels (switches stay beside).
7. Coarse pointer on a phone: `text-sm` grows to 15 px and `text-xs` to 14 px; check that the control still fits beside a switch label.
8. Forced colours (DevTools → Rendering → `forced-colors: active`): the body border shows as `CanvasText`.
9. Rerun `node scripts/design-system-inventory.mjs --page settings-sections.md` and commit the smaller inventory (step 7 of the [playbook](README.md#how-to-migrate-a-family) then refreshes the status table).

## Build first

Move `apps/app/src/components/ui/settings-section.tsx` to `packages/shared-ui/src/components/ui/settings-section.tsx`, draw the body with `Card variant="flat"`, add the props below, and repoint the 35 app importers. The steps for a move are in [App parts](../app-parts.md#parts-that-should-move-to-shared-ui).

Module: `@omnyo/shared-ui/settings-section`. Registry item: `packages/plugin-registry/r/settings-section.json` (depends on `card`, `badge` and `utils`).

### Exports

| Export | Kind | Status |
| --- | --- | --- |
| `SettingsSection` | component (`section`) | Moves; new props below |
| `SettingsWithControl` | component | Moves; new `leading` prop |
| `SettingsRow` | component (`forwardRef` to `div`) | Moves as it is |
| `SettingsRowList` | component | Moves as it is |
| `SettingsDetailRow` | component | Moves as it is |
| `SettingsControlPlacement` | type | Moves as it is |
| `SettingsBadge` | component | Does not move. `labelBadge` renders `<Badge variant="outline" size="sm">`, the replacement [Label chips](label-chips.md) gives every `SettingsBadge` copy. |

### `SettingsSection` props

| Prop | Type | Default | Effect | Comes from |
| --- | --- | --- | --- | --- |
| `title` | `ReactNode` | required | The heading, `text-sm font-semibold text-foreground` | today |
| `description` | `string` | none | `text-xs leading-snug text-subtle-foreground`, 2 px under the title | today |
| `action` | `ReactNode` | none | Beside the title, or under it below 36 rem | today |
| `actionPlacement` | `"inline" \| "responsive"` | `"responsive"` | `inline` keeps the action beside the title | today |
| `bodyClassName` | `string` | none | Merged last on the body | today |
| `children` | `ReactNode` | required | The body | today |
| `appearance` | `"card" \| "plain"` | `"card"` | `card`: `Card variant="flat"` with `px-4 py-3.5`. `plain`: no frame or padding. | Account Pool's ruled body, Chime's groups, plugin slot groups |
| `headingLevel` | `2 \| 3 \| 4` | `2` | The heading element; the look stays the same | Plugin slot headers drawn as `h3` (Keep Awake, Concurrency Limit, Modal sandbox, ACP), and `h4` under a host-drawn slot title (Chime) |
| `titleBadge` | `string` | none | A `Badge` after the title, 6 px away | `SectionHeading`'s `Pill` |
| `headingId` | `string` | none | `id` and `tabIndex={-1}` on the heading, so a link can move focus there | `SectionHeading`'s `id` |

### `SettingsWithControl` props

| Prop | Type | Default | Effect | Comes from |
| --- | --- | --- | --- | --- |
| `label` | `string` | none | `text-sm text-foreground` in a `p` with `labelId` | today |
| `labelId` | `string` | none | Put the same id in the control's `aria-labelledby` | today |
| `labelBadge` | `string` | none | One `Badge variant="outline" size="sm"` after the label | today (renders `SettingsBadge`) |
| `description` | `ReactNode` | none | Under the label, like the section description | today |
| `controlPlacement` | `"inline" \| "below" \| "trailing"` | `"inline"` | Where the control goes; see [App parts](../app-parts.md#settings-sections) | today |
| `children` | `ReactNode` | required | The control | today |
| `leading` | `ReactNode` | none | Before the label and description, top-aligned, 12 px gap; for a 16 px icon or a 32 px icon tile | Keep Awake, the storage suggestion rows |

### Sizes and tokens

| Part | Value | Token |
| --- | --- | --- |
| Section | 12 px between header and body; header stacks below 36 rem of container width | `@container/settings` |
| Title | 13 px semibold (15 px on a phone) | `--text-sm`, `--foreground` |
| Description | 12 px, `leading-snug` (14 px on a phone) | `--text-xs`, `--subtle-foreground` |
| Body (`card`) | 16 px radius, 1 px border, 16 × 14 px padding | `Card` `flat`: `--radius-2xl` (`rounded-2xl`, the Tailwind default 16 px, not derived from `--radius`), `--border`, `--card` |
| Row | 10 px top and bottom, none on the first top and last bottom; 13 px text | `--text-sm` |
| Row list | 1 px line between rows | `--border` |
| Label and control | 10 px apart stacked, 20 px side by side | none |

### Accessibility

- `SettingsSection` renders `section` with `aria-labelledby` pointing at its heading (the `headingId`, or a `useId()` id when none is given), with the heading at `headingLevel`, so the section is a region named by its title. Today's module has neither (`settings-section.tsx:22`, `:39`).
- The setting label is a `p`, not a `label`. The control must point at it with `aria-labelledby={labelId}`; a switch or input without it has no name.
- Nothing in the section takes focus except the controls and the heading when `headingId` is set.
- Forced colours: the body border shows as `CanvasText`.

### Catalog page

Add `component("Panels", "settings-section", "Settings section", "Group settings under a title, one row per setting.")` to `apps/app/.ladle/catalog/manifest.ts`, an example in `apps/app/.ladle/catalog/examples/settings-section.tsx` and a page `apps/app/src/components/ui/settings-section.stories.tsx`. Show: a section with a description and an action, `actionPlacement` both ways in a narrow frame, `appearance="plain"`, `headingLevel={3}`, a `titleBadge`, and `SettingsWithControl` with a switch, an input, a radio group (`below`), a `leading` icon tile and a `labelBadge`.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "settings-description-copies",
      "pattern": "<p\\s+className=\"mt-0\\.5 text-xs leading-snug text-subtle-foreground\"",
      "flags": "",
      "fileTypes": ["tsx"],
      "exclude": ["apps/app/src/components/ui/settings-section.tsx"],
      "note": "The settings description line, copied. Its header or row becomes SettingsSection or SettingsWithControl."
    },
    {
      "id": "plugin-settings-slot-rows",
      "pattern": "<p\\s+className=\"mt-(?:0\\.5|1) text-xs leading-(?:snug|relaxed) text-muted-foreground\"",
      "flags": "",
      "fileTypes": ["tsx"],
      "paths": [
        "plugins/keep-awake/app.tsx",
        "plugins/concurrency-limit/app.tsx",
        "plugins/environment-modal-sandbox/app.tsx",
        "plugins/provider-usage/settings.tsx",
        "plugins/account-pool/app.tsx"
      ],
      "note": "A setting or group header drawn inside a plugin settings slot. Becomes SettingsWithControl, or SettingsSection with headingLevel 3 for a group."
    }
  ],
  "sites": [
    {
      "file": "apps/app/src/components/ui/settings-section.tsx",
      "symbol": "SettingsSection, SettingsWithControl, SettingsRow, SettingsRowList, SettingsDetailRow",
      "note": "The owner. Move to packages/shared-ui, draw the body with Card flat (line 53), add the new props, registry item and catalog page, and repoint the 35 app importers."
    },
    {
      "file": "plugins/provider-acp-next/app.tsx",
      "symbol": "AcpRegistrySettings header (h3 at line 239)",
      "note": "SettingsSection headingLevel={3} appearance=\"plain\" with the Add button as action."
    },
    {
      "file": "apps/app/src/components/settings/MachineAccessSettings.tsx",
      "symbol": "MachineAccessSettingsContent header and body (lines 185 and 190)",
      "note": "The app's SettingsSection today, with title and description; drop the hand-made h2, description and rounded-2xl body. Cards excludes this file."
    },
    {
      "file": "plugins/connect/app.tsx",
      "symbol": "AddMobileDeviceSection \"Pair your phone\" row (h3 at line 711)",
      "note": "SettingsWithControl with the Button as control (controlPlacement=\"trailing\")."
    },
    {
      "file": "standalone-plugins/chime/app.tsx",
      "symbol": "section.chime-card (lines 323, 393, 477) and app.css .chime-card",
      "note": "SettingsSection headingLevel={3} appearance=\"plain\" with SettingsWithControl rows; delete the .chime-card and .chime-row CSS."
    }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**18 matching lines in 9 files** (app 1 · plugins 17), plus 5 listed by hand.

### `settings-description-copies` — 8 lines in 5 files

The settings description line, copied. Its header or row becomes SettingsSection or SettingsWithControl.

| File | Lines |
| --- | --- |
| [apps/app/src/components/settings/KeyboardSettingsSection.tsx](../../../apps/app/src/components/settings/KeyboardSettingsSection.tsx) | 374 |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | 513 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 1022, 1932, 1981, 2199 |
| [plugins/storage-retention/housekeeping-panel.tsx](../../../plugins/storage-retention/housekeeping-panel.tsx) | 169 |
| [plugins/storage-retention/managed-panel.tsx](../../../plugins/storage-retention/managed-panel.tsx) | 314 |

### `plugin-settings-slot-rows` — 10 lines in 5 files

A setting or group header drawn inside a plugin settings slot. Becomes SettingsWithControl, or SettingsSection with headingLevel 3 for a group.

| File | Lines |
| --- | --- |
| [plugins/account-pool/app.tsx](../../../plugins/account-pool/app.tsx) | 1889 |
| [plugins/concurrency-limit/app.tsx](../../../plugins/concurrency-limit/app.tsx) | 334, 363, 378, 443 |
| [plugins/environment-modal-sandbox/app.tsx](../../../plugins/environment-modal-sandbox/app.tsx) | 295, 396 |
| [plugins/keep-awake/app.tsx](../../../plugins/keep-awake/app.tsx) | 233, 252 |
| [plugins/provider-usage/settings.tsx](../../../plugins/provider-usage/settings.tsx) | 377 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/ui/settings-section.tsx](../../../apps/app/src/components/ui/settings-section.tsx) | `SettingsSection, SettingsWithControl, SettingsRow, SettingsRowList, SettingsDetailRow` | The owner. Move to packages/shared-ui, draw the body with Card flat (line 53), add the new props, registry item and catalog page, and repoint the 35 app importers. |
| [plugins/provider-acp-next/app.tsx](../../../plugins/provider-acp-next/app.tsx) | `AcpRegistrySettings header (h3 at line 239)` | SettingsSection headingLevel={3} appearance="plain" with the Add button as action. |
| [apps/app/src/components/settings/MachineAccessSettings.tsx](../../../apps/app/src/components/settings/MachineAccessSettings.tsx) | `MachineAccessSettingsContent header and body (lines 185 and 190)` | The app's SettingsSection today, with title and description; drop the hand-made h2, description and rounded-2xl body. Cards excludes this file. |
| [plugins/connect/app.tsx](../../../plugins/connect/app.tsx) | `AddMobileDeviceSection "Pair your phone" row (h3 at line 711)` | SettingsWithControl with the Button as control (controlPlacement="trailing"). |
| [standalone-plugins/chime/app.tsx](../../../standalone-plugins/chime/app.tsx) | `section.chime-card (lines 323, 393, 477) and app.css .chime-card` | SettingsSection headingLevel={3} appearance="plain" with SettingsWithControl rows; delete the .chime-card and .chime-row CSS. |

<!-- inventory:end -->

## Open questions

- The host titles a plugin settings section with `<h3 className="text-xs font-medium text-foreground">` and a plain description and draws no body (`PluginSettingsSections.tsx:71`), while built-in sections use an `h2` in `text-sm font-semibold` over a card body. The host could draw plugin sections with `SettingsSection` too. **Until decided:** leave the host as it is and draw the slot's rows as [Plugin settings slot row](#plugin-settings-slot-row) says, with no `SettingsSection` around the whole slot.
- Plugin settings stories (`keep-awake/app.stories.tsx:27`, `memory/app.stories.tsx:29`, `push-notifications/device-settings.stories.tsx:27`) wrap the slot in a card body the host does not draw. **Until decided:** leave the story frames as they are; they are in Leave alone.
