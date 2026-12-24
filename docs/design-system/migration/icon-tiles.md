# Icon tiles

A glyph centred on a small tinted square or circle beside a row, card or dialog title, drawn by hand each time, moves onto one shared tile. Target: **Build first**, a new [`IconTile`](#build-first) in `packages/shared-ui`.

The hand-drawn tiles agree more than they differ: 28, 32, 36 or 40 px; a 14, 16 or 20 px glyph; `rounded-md` up to 32 px and `rounded-lg` above; a soft `bg-state-hover`, a recessed `bg-surface-recessed` or a raised `bg-surface-raised` with a border; and four tones. Each site still picks its own mix, and one plugin (Automations) has a local `IconTile` of its own.

Neighbouring families own the rest:

- The 44 px disc above an empty or error message, and the smaller discs in hand-made empty blocks (`CommandPaletteBody.tsx:539`, `plugins/prompt-library/app.tsx:1023`, `plugins/team-chat/app/ChannelTimeline.tsx:1358`): [Empty and loading states](empty-loading-states.md). Those files are excluded here.
- A tile with initials or a picture of a person or group: [Avatars](avatars.md). Lines with `font-medium`, `font-semibold`, `text-xs` or `text-sm` (initials) are skipped.
- A tile you can press: [Icon buttons](icon-buttons.md). Lines with `hover:`, `focus-visible:`, `group-hover:` or `cursor-pointer` are skipped.
- The glyph inside the tile, when it is a raw `HugeiconsIcon` or a hand-drawn SVG: [Icons](icons.md). A spinner inside a tile: [Spinners](spinners.md).

## Spot it

| Variant | What it looks like | Sites |
| --- | --- | --- |
| Soft | `grid size-8 shrink-0 place-items-center rounded-md bg-state-hover text-muted-foreground` around `<Icon className="size-4">` | [`plugins/automations/workflow-panel.tsx:1116`](../../../plugins/automations/workflow-panel.tsx), [`plugins/push-notifications/device-settings.tsx:73`](../../../plugins/push-notifications/device-settings.tsx), [`standalone-plugins/leftover-processes/components/companion.tsx:50`](../../../standalone-plugins/leftover-processes/components/companion.tsx) |
| Recessed | `bg-surface-recessed`, sometimes with `border border-border-hairline` | [`OnboardingViews.tsx:1802`](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) (`BROWSER_TILE_CLASS`), [`NewChatDock.tsx:497`](../../../apps/app/src/components/promptbox/dock/NewChatDock.tsx), [`AppCommandShortcutOverlay.tsx:689`](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) |
| Raised | `border border-border bg-surface-raised shadow-control` | [`plugins/automations/workflow-panel.tsx:150`](../../../plugins/automations/workflow-panel.tsx) (local `IconTile`), [`plugins/provider-codex/app.tsx:115`](../../../plugins/provider-codex/app.tsx), [`mcp-elicitation-form.tsx:93`](../../../packages/shared-ui/src/components/ui/mcp-elicitation-form.tsx) |
| Tone | A tinted fill and text colour for success, warning, error or accent | [`plugins/git/GitChangesTray.tsx:85`](../../../plugins/git/GitChangesTray.tsx) (success), [`ProviderCliInstallLogDialog.tsx:78`](../../../apps/app/src/components/dialogs/ProviderCliInstallLogDialog.tsx) (error), [`standalone-plugins/glance/components/loop.tsx:274`](../../../standalone-plugins/glance/components/loop.tsx) (accent) |
| Tone picked in code | The base classes on one line and the fill from a ternary or a map below it | [`NotificationCenter.tsx:164`](../../../apps/app/src/components/notifications/NotificationCenter.tsx) (`TONE_BADGE_CLASS`), [`plugins/keep-awake/app.tsx:221`](../../../plugins/keep-awake/app.tsx), [`plugins/automations/workflow-setup.tsx:1074`](../../../plugins/automations/workflow-setup.tsx), [`plugins/push-notifications/chat-notices.tsx:362`](../../../plugins/push-notifications/chat-notices.tsx) (26 px, `${tone.tile}` from the `TONES` map at `:96`, `:104`) |
| Brand mark inside | The tile holds a `ProviderIcon`, `PluginIcon` or another drawing instead of an `Icon` | [`plugins/provider-usage/settings.tsx:267`](../../../plugins/provider-usage/settings.tsx), [`plugins/storage-retention/app.tsx:865`](../../../plugins/storage-retention/app.tsx), [`OnboardingViews.tsx:589`](../../../apps/app/src/components/onboarding/OnboardingViews.tsx), [`MachinesSettingsSection.tsx:659`](../../../apps/app/src/components/settings/MachinesSettingsSection.tsx) (`MachineHardwareGraphic` in a 56 × 48 px `bg-muted/30` tile, off the scale) |
| Recessed tile with text | A recessed tile that shows a word instead of a glyph: the file module's extension, `w-8 h-[38px] … rounded-[5px] bg-surface-recessed text-2xs font-bold` | [`standalone-plugins/canvas/components/node.tsx:709`](../../../standalone-plugins/canvas/components/node.tsx) |
| Plugin CSS tile | A class with a fixed width and height, `place-items: center` and a fill, plus a `svg` size rule | `.stm-header-tile` (32 px, [`inspector.css:163`](../../../standalone-plugins/state-machines/src/styles/inspector.css)), `.stm-cause-glyph` (34 px, tone), `.stm-triage-glyph` (24 px, tone; [Status marks](status-marks.md) hands it here), Sentry `.sentry-severity` (23 px, error-tinted border and fill around a "!", [`style.css:339`](../../../standalone-plugins/sentry/src/ui/style.css); `-fatal` deepens the fill) |

```tsx
// Local copy — plugins/automations/workflow-panel.tsx:150
function IconTile({ icon }: { icon: string }) {
  return (
    <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-border bg-surface-raised shadow-control">
      <Icon name={icon} className="size-5" aria-hidden />
    </span>
  );
}

// Tone picked in code — plugins/keep-awake/app.tsx:218
<span
  aria-hidden
  className={cn(
    "mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg",
    view.enabled ? "bg-warning/15 text-warning-text" : "bg-state-hover text-muted-foreground",
  )}
>
  <Icon name="Coffee" className="size-4" />
</span>
```

Counted on the 39 lines the three class rules match: size 28 px ×9, 32 px ×13, 36 px ×6, 40 px ×11; `rounded-lg` ×20, `rounded-md` ×10, `rounded-full` ×8, `rounded-xl` ×1; fill `bg-state-hover` ×16, `bg-surface-recessed` ×9, `bg-surface-raised` ×4, `bg-muted`, `bg-card`, `bg-background` ×1 each, the fill on another line ×3, and one with a border and no fill (`ProjectPathDialog.tsx:523`). Five more tiles sit off the scale and are listed by hand: three at 24 px, one at 29 px and one at 56 × 48 px. Two more are listed by hand because no class rule sees them: a 26 px tile whose fill comes from a map, and a 32 × 38 px file tile with text. Glyphs: 28 px round tiles hold 14 px, 28 px square tiles 16 px, 32 and 36 px tiles 16 px, 40 px tiles 20 px (8 of 10).

## Recipe

After `IconTile` lands (see Build first):

| Where | Import |
| --- | --- |
| `apps/app`, `packages/*`, `standalone-plugins/*` | `import { IconTile } from "@omnyo/shared-ui/icon-tile";` |
| `plugins/*` (bundled) | `import { IconTile } from "@/components/ui/icon-tile";` |
| A plugin built outside this repository | `npx shadcn add ./vendor/omnyo-ui/icon-tile.json`, then import from `@/components/ui/icon-tile` |

### Map the classes

| Hand-written | `IconTile` |
| --- | --- |
| `size-7` | `size="xs"` |
| `size-8` | `size="sm"` (default) |
| `size-9` | `size="md"` |
| `size-10` | `size="lg"` |
| `rounded-md`, `rounded-lg`, `rounded-xl` | Nothing (`shape="square"`; the radius follows the size) |
| `rounded-full` | `shape="round"` |
| `bg-state-hover text-muted-foreground` (or `bg-muted`) | Nothing (`variant="soft"`) |
| `bg-surface-recessed` | `variant="recessed"`. Drop a `border-border-hairline` beside it: the six `OnboardingViews.tsx` tiles that have one lose it, to match the three other recessed tiles. |
| `border border-border bg-surface-raised` (with or without `shadow-control`), `border border-border bg-card` | `variant="raised"` |
| `bg-success/12 text-success-foreground` | `tone="success"` |
| `bg-warning/15 text-warning-text` | `tone="warning"` |
| `bg-surface-destructive text-destructive-text ring-1 …`, `bg-destructive/10 text-destructive-text` | `tone="error"` |
| `bg-timeline-accent/10 text-timeline-accent` | `tone="accent"` |
| `<Icon name="X" className="size-4" />` inside | `icon="X"`; drop the glyph size. The size sets it, so the three 28 px square tiles that hold a 16 px glyph go to 14 px, like the four 28 px round ones. |
| `ProviderIcon`, `PluginIcon` or another mark inside | Pass it as `children`, sized by its own props |
| `grid`, `flex`, `place-items-center`, `items-center justify-center`, `aria-hidden` | Delete; the tile sets them |
| `shrink-0`, `mt-0.5`, `mb-2`, `max-sm:hidden` | Keep in `className` (placement only) |

### Soft, recessed and raised

```tsx
// Before — standalone-plugins/leftover-processes/components/companion.tsx:50
<span className="grid size-8 shrink-0 place-items-center rounded-md bg-state-hover text-muted-foreground">
  <Icon name="Terminal" aria-hidden="true" className="size-4" />
</span>

// After
<IconTile icon="Terminal" />

// Before — plugins/automations/workflow-panel.tsx:150 (local IconTile, used at 379, 417, 459)
// After: delete the local function and import the shared one.
// The local one takes `icon: string`; the shared one takes `IconName`, so the
// type-checker now checks the three names. Fix any it rejects.
<IconTile icon="Workflow" size="lg" variant="raised" />
```

### Tone picked in code

```tsx
// Before — apps/app/src/components/notifications/NotificationCenter.tsx:162
<div className={cn("flex size-7 shrink-0 items-center justify-center rounded-full", TONE_BADGE_CLASS[notification.tone])}>
  <Icon name={iconForTone(notification.tone)} aria-hidden className={cn("size-3.5", …)} />
</div>

// After (tones are error, loading, message, success, warning)
const tone = notification.tone;
<IconTile
  size="xs"
  shape="round"
  tone={tone === "success" || tone === "warning" || tone === "error" ? tone : "neutral"}
  icon={tone === "loading" ? undefined : iconForTone(tone)}
>
  {tone === "loading" ? <Spinner /> : null}
</IconTile>
```

Delete the class map (`TONE_BADGE_CLASS`, line 67) once nothing reads it. A spinning `loading` glyph never goes in the tile's `icon`: pass `<Spinner />` as `children` once [Spinners](spinners.md) lands; until then the `loading` row keeps its hand-made tile. The `error` tone changes fill here, from `bg-destructive/10` with no ring (`TONE_BADGE_CLASS`, line 68) to `bg-surface-destructive` with a ring. The spec follows `ProviderCliInstallLogDialog.tsx:78` and the shared `EmptyStateBlock` error disc, which already agree.

### Brand mark inside

```tsx
// Before — plugins/provider-usage/settings.tsx:265
<span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-md bg-state-hover">
  <ProviderIcon providerKind="agent" … />
</span>

// After
<IconTile size="xs">
  <ProviderIcon providerKind="agent" … />
</IconTile>
```

### Tone from a map, off by 2 px

Push Notifications' chat notice tile (`chat-notices.tsx:362`, `grid size-[26px] … rounded-lg ${tone.tile}`) takes its fill from the `TONES` map (`tile:` at `:96` and `:104`). Take the nearest step and a tone, and drop the `tile` field from the map:

```tsx
// Before
<span aria-hidden className={`grid size-[26px] shrink-0 place-items-center rounded-lg ${tone.tile}`}>
  <Icon name={tone.icon} className="size-3.5" aria-hidden />
</span>

// After: needs-you → warning, failed → error
<IconTile size="xs" tone={phase.tone === "failed" ? "error" : "warning"} icon={tone.icon} />
```

The tile grows from 26 to 28 px; the attention tint (`bg-attention/17`) becomes the warning tint, and the failed tint gains the error ring.

### Recessed tile with text

The Canvas file module's tile (`node.tsx:709`) shows the file's extension, not a glyph. Draw it as `<IconTile size="sm" variant="recessed">{extension.toUpperCase()}</IconTile>` (32 px square, 6 px shorter than today), with the text's size and weight on a `span` inside, or as `icon="FileText"` if the extension adds nothing the name does not already say. The tile stays `aria-hidden`; the file name beside it names the file.

### Plugin CSS tile

Replace the element with `IconTile` and delete the class and its `svg` rule: `.stm-header-tile` (`DraftOverview.tsx:53`) becomes `<IconTile variant="recessed" icon=…>`; `.stm-cause-glyph` (`CauseSummary.tsx:75`, 34 px, `--stm-tone` at 14%) becomes `size="md" shape="round"` with the matching `tone`; `.stm-triage-glyph` (`TriageDeck.tsx:380`, 24 px) becomes `size="xs" shape="round"` with `tone="success"` or `tone="warning"`, which grows it to 28 px. Sentry's `.sentry-severity` (`issue-card.tsx:78`, 23 px, "!") becomes `<IconTile size="xs" tone="error" icon="AlertCircle" />` (28 px); keep the level in words beside it or in the row's label, since the tile is `aria-hidden` and today carries `aria-label`. `-fatal`'s deeper fill goes; say "Fatal" in text. Both drop their `--stm-tone` mix (14–16%) for the tone's own tint.

### When `IconTile` is not enough

- A size outside 28–40 px (the 24 px tile in Report Bug's dialog title at `report-bug/app.tsx:768`, the 24 px file tiles in Tasks, the 29 px tiles in `SettingsRootList`): leave it as it is for now (see Open questions). The 24 px triage glyph is the exception and moves as above. Do not add sizes per site.
- A tile that shows a state change on hover (`group-data-[dragging=true]` in `file-drop-zone.tsx:441`): keep the hover class in `className` on the tile only if it changes colour, not size.
- A tile that is pressable: it is an icon button.

## Leave alone

| Site | Why |
| --- | --- |
| `plugins/plugin-api-docs/src/wireframes.tsx`, `plugins/theme-preview/mock-frame.tsx`, `apps/app/src/components/showcase-hero/*` | Drawings of the app, not the app. Excluded. |
| `apps/app/src/components/onboarding/OnboardingStage.tsx:392` | A step marker that changes with `on`; [Step indicators](step-indicators.md). Excluded. |
| Initials circles (`TeamSettingsPage.tsx:131`, `plugins/omnyo-account/app.tsx:177`), group emblems (`plugins/team-chat/app/ChatSidebar.tsx:770`) | People and groups: [Avatars](avatars.md). Skipped by `unless`. |
| `EmptyStateBlock`'s own disc (`empty-state.tsx:89`, 44 px, `size-11`) | Part of a shared component, outside the tile scale. |
| `canvas/app.css` `.cnv-node-tile` | A whole node face, not an icon tile. |
| `.stm-decision-recorded-glyph` (20 px, solid success) | A status mark: [Status marks](status-marks.md). |
| State Machines `KindGlyph` (`standalone-plugins/state-machines/src/ui/kind.tsx`, `.stm-kind` in `styles/base.css:72`, 20, 24 and 32 px) | A tile coloured per step kind from `--stm-kind-*`. `IconTile` has no categorical colours; see Open questions. Listed by hand as left alone. |
| Stats `.stats-brand-mark` (`standalone-plugins/stats/app.css:56`, `app.tsx:352`) | The masthead logo: an `svg` with its own 44 px bordered, accent-tinted frame. The frame is part of the brand mark, and [Icons](icons.md) skips it as brand artwork. Listed by hand as left alone. |
| A 16 px check bullet in a feature list (`plugins/automations/workflow-panel.tsx:432`, `rounded-full bg-success/15` around a 10 px `Check`) | Decoration below the tile scale, not a status. Listed by hand as left alone. |

## Check your work

- Run the tests near what you changed through the build queue, for example `node scripts/build-queue.mjs --label icon-tiles -- pnpm --filter @omnyo/app exec vitest run src/lib/notifications/notification-center.test.tsx`, and for plugins `pnpm --filter <package> exec vitest run <file>`: [`plugins/keep-awake/app.test.tsx`](../../../plugins/keep-awake/app.test.tsx), [`plugins/git/app.test.tsx`](../../../plugins/git/app.test.tsx), and the Automations, Glance and State Machines (`omnyo-plugin-state-machines`) tests for the files you touched.
- Tests that read a tile by class (`bg-state-hover`, `size-8`) move to `[data-slot="icon-tile"]` and `data-tone`.
- Catalog: Components → Icon tile (`components--icon-tile--overview`) once it exists. Compare each migrated screen with the specimen for its size, variant and tone.
- Light and dark: tone fills are tints of the tone colour; check the glyph keeps contrast on `bg-warning/15` and `bg-success/12` in both.
- Coarse pointer: no change; the tile is not a target.
- Forced colours: fills drop out. The glyph must stay visible (`currentColor` maps to `CanvasText`); the `raised` border and the error ring stay.

## Build first

No shared owner exists. Add it, its catalog page and its component page in one commit; migrate afterwards.

### Module

`packages/shared-ui/src/components/ui/icon-tile.tsx`, imported as `@omnyo/shared-ui/icon-tile` in the app and `@/components/ui/icon-tile` in plugins. Add `"icon-tile"` to `uiItems` in [`packages/plugin-registry/registry.json`](../../../packages/plugin-registry/registry.json) and run `pnpm --filter @omnyo/plugin-registry generate`; its registry dependencies (`@omnyo/icon`, `@omnyo/utils`) come from its imports.

### Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `IconTile` | component | A glyph or mark centred on a tinted square or circle. Decoration only. |
| `IconTileProps` | type | Its props. |

### Props

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `icon` | `IconName` | none | The glyph, drawn with `Icon` at the size's glyph size. Leave it out when you pass `children`. |
| `children` | `ReactNode` | none | A mark instead of `icon` (`ProviderIcon`, `PluginIcon`, `Spinner`). Sized by its own props. |
| `size` | `"xs" \| "sm" \| "md" \| "lg"` | `"sm"` | See Sizes. |
| `shape` | `"square" \| "round"` | `"square"` | `round` is `rounded-full`. |
| `variant` | `"soft" \| "recessed" \| "raised"` | `"soft"` | The neutral surface. Ignored when `tone` is not `"neutral"`. |
| `tone` | `"neutral" \| "success" \| "warning" \| "error" \| "accent"` | `"neutral"` | A tinted fill and glyph colour. |
| `className` | `string` | none | Placement only (`shrink-0` is built in; `mt-0.5`, `max-sm:hidden`). Merged last. |

Renders `<span data-slot="icon-tile" data-size={size} data-tone={tone} aria-hidden="true" class="inline-grid shrink-0 place-items-center …">`. Other `<span>` attributes pass through.

### Sizes

| `size` | Box | Glyph | Square radius | Used today |
| --- | --- | --- | --- | --- |
| `xs` | 28 px (`size-7`) | 14 px (`size-3.5`) | 6 px (`rounded-md`) | 9 tiles |
| `sm` | 32 px (`size-8`) | 16 px (`size-4`) | 6 px (`rounded-md`) | 13 tiles |
| `md` | 36 px (`size-9`) | 16 px (`size-4`) | 8 px (`rounded-lg`) | 6 tiles |
| `lg` | 40 px (`size-10`) | 20 px (`size-5`) | 8 px (`rounded-lg`) | 11 tiles |

The glyph size goes on the `Icon` the tile draws. Sizes do not change on a coarse pointer.

### Variants and tones

| | Classes | Taken from |
| --- | --- | --- |
| `soft` | `bg-state-hover text-muted-foreground` | 16 tiles |
| `recessed` | `bg-surface-recessed text-muted-foreground` | 9 tiles (6 of them add `border border-border-hairline`, all in `OnboardingViews.tsx`) |
| `raised` | `border border-border bg-surface-raised text-muted-foreground shadow-control` | `workflow-panel.tsx:152`, `workflow-setup.tsx:1025`; without the shadow in `provider-codex/app.tsx:115` and `mcp-elicitation-form.tsx:93`; `bg-card` with a border in `storage-retention/app.tsx:865` |
| `success` | `bg-success/12 text-success-foreground` | `GitChangesTray.tsx:85`, `NotificationCenter.tsx:71` |
| `warning` | `bg-warning/15 text-warning-text` | `keep-awake/app.tsx:223`, `workflow-setup.tsx:1076`, `NotificationCenter.tsx:72` |
| `error` | `bg-surface-destructive text-destructive-text ring-1 ring-surface-destructive-border` | `ProviderCliInstallLogDialog.tsx:78`, `EmptyStateBlock`'s error disc |
| `accent` | `bg-timeline-accent/10 text-timeline-accent` | `glance/components/loop.tsx:274` |

### Accessibility

- Always `aria-hidden`. The text beside the tile names the thing; the tile repeats it as a picture.
- When a tile is the only content of a row or button, the row or button carries the name.
- Never focusable, no hover or pressed state.

### Catalog and docs

- `CATALOG` entry in [`manifest.ts`](../../../apps/app/.ladle/catalog/manifest.ts): `component("Media", "icon-tile", "Icon tile", "Mark a row, card or header with a glyph on a tinted tile.")`.
- Page `apps/app/src/components/ui/icon-tile.stories.tsx` (Guide, Example, sizes × shapes, variants, tones, with a brand mark) and example `apps/app/.ladle/catalog/examples/icon-tile.tsx`.
- Component page `docs/design-system/components/icon-tile.md`. Point [Icon](../components/icon.md) and [Empty state](../components/empty-state.md) at it.
- Then move the shared-ui tiles first (`file-drop-zone.tsx:209`, `:441`, `mcp-elicitation-form.tsx:93`).

## Inventory

```inventory
{
  "rules": [
    {
      "id": "tile",
      "pattern": "[\"'`](?=[^\"'`]*\\b(?:grid|flex|inline-flex)\\b)(?=[^\"'`]*\\bsize-(?:7|8|9|10)\\b)(?=[^\"'`]*\\b(?:place-items-center|items-center justify-center|justify-center items-center)\\b)(?=[^\"'`]*\\brounded-(?:md|lg|xl|full)\\b)(?=[^\"'`]*\\b(?:bg-[a-z]|border\\b))(?![^\"'`]*\\b(?:hover:|focus-visible:|cursor-pointer|group-hover:))[^\"'`]*[\"'`]",
      "unless": "size-11|font-(?:medium|semibold)|text-(?:xs|sm)\\b",
      "fileTypes": ["ts", "tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/plugin-api-docs/src/wireframes.tsx",
        "plugins/theme-preview/mock-frame.tsx",
        "apps/app/src/components/showcase-hero/",
        "apps/app/src/components/onboarding/OnboardingStage.tsx",
        "apps/app/src/components/commands/CommandPaletteBody.tsx",
        "plugins/prompt-library/app.tsx",
        "plugins/team-chat/app/ChannelTimeline.tsx"
      ],
      "note": "A 28–40 px centred square or circle with a fill or border, not pressable, holding a glyph. `IconTile`."
    },
    {
      "id": "tile-tone-in-code",
      "pattern": "[\"'`](?=[^\"'`]*\\b(?:grid|flex|inline-flex)\\b)(?=[^\"'`]*\\bsize-(?:7|8|9|10)\\b)(?=[^\"'`]*\\b(?:place-items-center|items-center justify-center)\\b)(?=[^\"'`]*\\brounded-(?:md|lg|xl|full)\\b)(?![^\"'`]*\\b(?:bg-[a-z]|border\\b|hover:|focus-visible:|cursor-pointer|group-hover:))[^\"'`]*[\"'`]",
      "unless": "font-(?:medium|semibold)|text-(?:xs|sm)\\b",
      "fileTypes": ["ts", "tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry", "plugins/plugin-api-docs/src/wireframes.tsx"],
      "note": "The same tile with its fill chosen on another line. `IconTile` with `tone`."
    },
    {
      "id": "shared-ui-tiles",
      "pattern": "[\"'`](?=[^\"'`]*\\b(?:grid|flex|inline-flex)\\b)(?=[^\"'`]*\\bsize-(?:7|8|9|10)\\b)(?=[^\"'`]*\\b(?:place-items-center|items-center justify-center)\\b)(?=[^\"'`]*\\brounded-(?:md|lg|xl|full)\\b)(?=[^\"'`]*\\b(?:bg-[a-z]|border\\b))(?![^\"'`]*\\b(?:hover:|focus-visible:|cursor-pointer|group-hover:))[^\"'`]*[\"'`]",
      "unless": "size-11|font-(?:medium|semibold)|text-(?:xs|sm)\\b",
      "paths": ["packages/shared-ui/src/components/ui"],
      "fileTypes": ["tsx"],
      "note": "Shared components with a hand-drawn tile. Move them right after `IconTile` lands."
    },
    {
      "id": "css-tile",
      "pattern": "^\\s*(?::where\\(\\.sentry-panel\\) )?\\.(?:stm-header-tile|stm-cause-glyph|stm-triage-glyph|sentry-severity(?:-fatal)?)\\s*\\{",
      "paths": ["standalone-plugins"],
      "fileTypes": ["css"],
      "note": "Plugin CSS tiles, including Sentry's `.sentry-severity` and its `-fatal` fill. Delete with their `svg` and tone rules."
    }
  ],
  "sites": [
    { "file": "apps/app/src/components/settings/SettingsRootList.tsx", "symbol": "RowContent tile (41)", "note": "29 px (`size-[29px]`) `rounded-lg` tile on an 8% ink tint with a 17 px glyph: off the scale and off the soft fill. `IconTile size=\"xs\"` once the open question on sizes is answered." },
    { "file": "standalone-plugins/report-bug/app.tsx", "symbol": "dialog title tile (768)", "note": "24 px `rounded-md bg-primary/12 text-primary` tile with a 14 px `Bug`. Off the scale and the tones; `IconTile size=\"xs\"` after the open question." },
    { "file": "plugins/tasks/views/activity/task-activity.tsx", "symbol": "FileAttachmentCard tile (149)", "note": "24 px `rounded-sm bg-secondary` file tile around a raw `HugeiconsIcon` (the glyph is [Icons](icons.md)). `IconTile size=\"xs\" icon=\"FileText\"` after the open question." },
    { "file": "plugins/tasks/views/detail/attachments.tsx", "symbol": "file row tile (271)", "note": "Same 24 px file tile as the activity card. Move both together." },
    { "file": "apps/app/src/components/settings/MachinesSettingsSection.tsx", "symbol": "machine card hardware tile", "lines": [651], "note": "A 56 × 48 px `rounded-lg border border-border/60 bg-muted/30` tile around `MachineHardwareGraphic`. Off the scale; `IconTile size=\"lg\"` with the graphic as `children` once the open question on sizes is answered." },
    { "file": "plugins/push-notifications/chat-notices.tsx", "symbol": "chat notice tile, TONES tile (96, 104)", "lines": [389], "note": "A 26 px tile whose fill comes from the `TONES` map. `IconTile size=\"xs\"` with `tone=\"warning\"` (needs you) or `tone=\"error\"` (failed); drop the map's `tile` field. [Label chips](label-chips.md) hands the map here." },
    { "file": "standalone-plugins/canvas/components/node.tsx", "symbol": "file module extension tile", "lines": [746], "note": "A 32 × 38 px recessed tile showing the file's extension. `IconTile size=\"sm\" variant=\"recessed\"` with the extension as `children`, or `icon=\"FileText\"`." },
    { "file": "plugins/automations/workflow-panel.tsx", "symbol": "template feature check bullet", "lines": [432], "leave": true, "note": "Left alone: a 16 px decorative check bullet in a feature list, below the tile scale and not a status." },
    { "file": "standalone-plugins/stats/app.css", "symbol": ".stats-brand-mark", "lines": [55], "leave": true, "note": "Left alone: the masthead logo's own 44 px bordered, accent-tinted frame (`app.tsx:352`). The frame is part of the brand mark." },
    { "file": "standalone-plugins/state-machines/src/styles/base.css", "symbol": ".stm-kind (KindGlyph)", "lines": [72], "leave": true, "note": "Left alone: a 20, 24 or 32 px tile tinted per step kind from `--stm-kind-*`. `IconTile` has no categorical colours (see Open questions)." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**45 matching lines in 31 files** (app 13 · plugins 22 · standalone plugins 7 · shared-ui 3), plus 7 listed by hand.

### `tile` — 33 lines in 22 files

A 28–40 px centred square or circle with a fill or border, not pressable, holding a glyph. `IconTile`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/commands/AppCommandShortcutOverlay.tsx](../../../apps/app/src/components/commands/AppCommandShortcutOverlay.tsx) | 752 |
| [apps/app/src/components/dialogs/ProjectPathDialog.tsx](../../../apps/app/src/components/dialogs/ProjectPathDialog.tsx) | 523 |
| [apps/app/src/components/dialogs/ProviderCliInstallLogDialog.tsx](../../../apps/app/src/components/dialogs/ProviderCliInstallLogDialog.tsx) | 78 |
| [apps/app/src/components/onboarding/OnboardingPermissionsStep.tsx](../../../apps/app/src/components/onboarding/OnboardingPermissionsStep.tsx) | 127 |
| [apps/app/src/components/onboarding/OnboardingViews.tsx](../../../apps/app/src/components/onboarding/OnboardingViews.tsx) | 600, 1147, 1344, 1617, 1894, 2013 |
| [apps/app/src/components/promptbox/banner/ThreadGoalCard.tsx](../../../apps/app/src/components/promptbox/banner/ThreadGoalCard.tsx) | 306 |
| [apps/app/src/components/promptbox/dock/NewChatDock.tsx](../../../apps/app/src/components/promptbox/dock/NewChatDock.tsx) | 367 |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 152, 1116, 1427, 1581, 1984 |
| [plugins/automations/workflow-runs.tsx](../../../plugins/automations/workflow-runs.tsx) | 88 |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | 483, 831, 1025 |
| [plugins/docs/app.tsx](../../../plugins/docs/app.tsx) | 1404 |
| [plugins/git/GitChangesTray.tsx](../../../plugins/git/GitChangesTray.tsx) | 86 |
| [plugins/git/PullRequestCard.tsx](../../../plugins/git/PullRequestCard.tsx) | 176 |
| [plugins/provider-acp-next/app.tsx](../../../plugins/provider-acp-next/app.tsx) | 338 |
| [plugins/provider-codex/app.tsx](../../../plugins/provider-codex/app.tsx) | 115 |
| [plugins/provider-usage/settings.tsx](../../../plugins/provider-usage/settings.tsx) | 267 |
| [plugins/push-notifications/device-settings.tsx](../../../plugins/push-notifications/device-settings.tsx) | 74 |
| [plugins/scheduled-send/app.tsx](../../../plugins/scheduled-send/app.tsx) | 390 |
| [plugins/storage-retention/app.tsx](../../../plugins/storage-retention/app.tsx) | 866 |
| [plugins/tasks/views/manage/preset-list.tsx](../../../plugins/tasks/views/manage/preset-list.tsx) | 79 |
| [standalone-plugins/glance/components/loop.tsx](../../../standalone-plugins/glance/components/loop.tsx) | 274 |
| [standalone-plugins/leftover-processes/components/companion.tsx](../../../standalone-plugins/leftover-processes/components/companion.tsx) | 50 |

### `tile-tone-in-code` — 4 lines in 4 files

The same tile with its fill chosen on another line. `IconTile` with `tone`.

| File | Lines |
| --- | --- |
| [apps/app/src/components/notifications/NotificationCenter.tsx](../../../apps/app/src/components/notifications/NotificationCenter.tsx) | 153 |
| [plugins/automations/workflow-setup.tsx](../../../plugins/automations/workflow-setup.tsx) | 1074 |
| [plugins/keep-awake/app.tsx](../../../plugins/keep-awake/app.tsx) | 221 |
| [plugins/push-notifications/chat-notices.tsx](../../../plugins/push-notifications/chat-notices.tsx) | 408 |

### `shared-ui-tiles` — 3 lines in 2 files

Shared components with a hand-drawn tile. Move them right after `IconTile` lands.

| File | Lines |
| --- | --- |
| [packages/shared-ui/src/components/ui/file-drop-zone.tsx](../../../packages/shared-ui/src/components/ui/file-drop-zone.tsx) | 209, 441 |
| [packages/shared-ui/src/components/ui/mcp-elicitation-form.tsx](../../../packages/shared-ui/src/components/ui/mcp-elicitation-form.tsx) | 93 |

### `css-tile` — 5 lines in 4 files

Plugin CSS tiles, including Sentry's `.sentry-severity` and its `-fatal` fill. Delete with their `svg` and tone rules.

| File | Lines |
| --- | --- |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 339, 351 |
| [standalone-plugins/state-machines/src/styles/attention.css](../../../standalone-plugins/state-machines/src/styles/attention.css) | 98 |
| [standalone-plugins/state-machines/src/styles/inspector.css](../../../standalone-plugins/state-machines/src/styles/inspector.css) | 163 |
| [standalone-plugins/state-machines/src/styles/overview.css](../../../standalone-plugins/state-machines/src/styles/overview.css) | 71 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [apps/app/src/components/settings/SettingsRootList.tsx](../../../apps/app/src/components/settings/SettingsRootList.tsx) | `RowContent tile (41)` | 29 px (`size-[29px]`) `rounded-lg` tile on an 8% ink tint with a 17 px glyph: off the scale and off the soft fill. `IconTile size="xs"` once the open question on sizes is answered. |
| [standalone-plugins/report-bug/app.tsx](../../../standalone-plugins/report-bug/app.tsx) | `dialog title tile (768)` | 24 px `rounded-md bg-primary/12 text-primary` tile with a 14 px `Bug`. Off the scale and the tones; `IconTile size="xs"` after the open question. |
| [plugins/tasks/views/activity/task-activity.tsx](../../../plugins/tasks/views/activity/task-activity.tsx) | `FileAttachmentCard tile (149)` | 24 px `rounded-sm bg-secondary` file tile around a raw `HugeiconsIcon` (the glyph is [Icons](icons.md)). `IconTile size="xs" icon="FileText"` after the open question. |
| [plugins/tasks/views/detail/attachments.tsx](../../../plugins/tasks/views/detail/attachments.tsx) | `file row tile (271)` | Same 24 px file tile as the activity card. Move both together. |
| [apps/app/src/components/settings/MachinesSettingsSection.tsx](../../../apps/app/src/components/settings/MachinesSettingsSection.tsx) | `machine card hardware tile`, lines 651 | A 56 × 48 px `rounded-lg border border-border/60 bg-muted/30` tile around `MachineHardwareGraphic`. Off the scale; `IconTile size="lg"` with the graphic as `children` once the open question on sizes is answered. |
| [plugins/push-notifications/chat-notices.tsx](../../../plugins/push-notifications/chat-notices.tsx) | `chat notice tile, TONES tile (96, 104)`, lines 389 | A 26 px tile whose fill comes from the `TONES` map. `IconTile size="xs"` with `tone="warning"` (needs you) or `tone="error"` (failed); drop the map's `tile` field. [Label chips](label-chips.md) hands the map here. |
| [standalone-plugins/canvas/components/node.tsx](../../../standalone-plugins/canvas/components/node.tsx) | `file module extension tile`, lines 746 | A 32 × 38 px recessed tile showing the file's extension. `IconTile size="sm" variant="recessed"` with the extension as `children`, or `icon="FileText"`. |

## Left alone on purpose

0 more sites match this family but stay as they are, for the reason in each rule, plus 3 listed by hand. They are listed so that every raw element in the [census](README.md#census) has an owner.

### Left alone, listed by hand

| File | Where | Change |
| --- | --- | --- |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | `template feature check bullet`, lines 432 | Left alone: a 16 px decorative check bullet in a feature list, below the tile scale and not a status. |
| [standalone-plugins/stats/app.css](../../../standalone-plugins/stats/app.css) | `.stats-brand-mark`, lines 55 | Left alone: the masthead logo's own 44 px bordered, accent-tinted frame (`app.tsx:352`). The frame is part of the brand mark. |
| [standalone-plugins/state-machines/src/styles/base.css](../../../standalone-plugins/state-machines/src/styles/base.css) | `.stm-kind (KindGlyph)`, lines 72 | Left alone: a 20, 24 or 32 px tile tinted per step kind from `--stm-kind-*`. `IconTile` has no categorical colours (see Open questions). |

<!-- inventory:end -->

## Open questions

- **Owner:** State Machines' `KindGlyph` (`standalone-plugins/state-machines/src/ui/kind.tsx`) tints each step kind with its own colour (`--stm-kind-*` at 14%, `styles/base.css:72`), and `IconTile` has no categorical colours. Should `IconTile` take one, or does `KindGlyph` stay? **Until decided:** `KindGlyph` stays (Leave alone).
- Five tiles sit off the 28–40 px scale: 24 px in Report Bug's dialog title (`report-bug/app.tsx:768`, `bg-primary/12 text-primary`, a primary tint no tone covers), the two Tasks file tiles (24 px, `rounded-sm bg-secondary`), 29 px with a 17 px glyph in `SettingsRootList.tsx:41` (an 8% ink tint), and the 56 × 48 px machine tile around `MachineHardwareGraphic` in `MachinesSettingsSection.tsx:659`. **Until decided:** leave these five as they are; do not add a 24 px or a 56 px step for them.
