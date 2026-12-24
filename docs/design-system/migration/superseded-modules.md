# Superseded modules

The retired `alert` module moves onto `Notice`, and no code starts importing the unused shadcn stock modules. Target: [Notice](../components/notice.md).

[Modules](../modules.md) sorts every shared-ui module by status. Two statuses matter here:

| Status | Modules | What this family does |
| --- | --- | --- |
| Superseded | `alert` only. The catalog manifest's reason: "Superseded by Notice. Six plugin files still import it." | Migrate its 6 importers: 10 `<Alert>` elements in 5 bundled plugins, and 10 in State Machines (the `<SharedAlert>` and the `<Alert>` inside `ErrorAlert` in `primitives.tsx`, plus 8 calls of its local `Alert` wrapper). [Modules](../modules.md#alert) counts 11, leaving out the wrapper's calls. |
| Unused shadcn stock | `accordion`, `alert-dialog`, `aspect-ratio`, `breadcrumb`, `calendar`, `chart`, `drawer`, `form`, `input-otp`, `menubar`, `navigation-menu`, `pagination`, `resizable`, `scroll-area`, `separator`, `sheet`, `table`, `toggle` | Nothing to migrate: nothing outside shared-ui imports them ([Modules](../modules.md#unused-shadcn-stock) says they are not a migration family). `packages/shared-ui/package.json` does not export them, so app code cannot import them at all; plugins could through `@/components/ui/…`, because each has a registry item (`packages/plugin-registry/r/sheet.json` and so on). A guard rule keeps it that way. |

No shared-ui export is marked `@deprecated`.

Ownership with other families: [Notice](../components/notice.md#hand-written-versions-to-replace) and [Modules](../modules.md#hand-written-copies) count `alert` as a kind of [Notices](notices.md). This page owns it instead, because it is the more specific family: one module with its own import to remove. The Notices rules skip `<Alert>` lines, and its load-error rule skips copy inside `AlertTitle` and `AlertDescription` (`plugins/keep-awake/app.tsx:196`, `plugins/inline-vis/app.tsx:822`).

## Spot it

| Variant | What it looks like | Example |
| --- | --- | --- |
| `Alert` in a bundled plugin | `import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"`, then `<Alert variant>` with a leading `Icon`, `AlertTitle` and `AlertDescription` | [`plugins/memory/app.tsx:478`](../../../plugins/memory/app.tsx), [`plugins/automations/workflow-panel.tsx:1199`](../../../plugins/automations/workflow-panel.tsx) |
| A load failure in an `Alert` | The same, with "Couldn't load" or "Couldn't show" copy | [`plugins/keep-awake/app.tsx:194`](../../../plugins/keep-awake/app.tsx), [`plugins/inline-vis/app.tsx:816`](../../../plugins/inline-vis/app.tsx) |
| A plugin wrapper around `Alert` | State Machines' `Alert` (`tone` `danger`, `warning`, `info`; `title`; `actions`) over `SharedAlert`, and `ErrorAlert` on top of it | [`standalone-plugins/state-machines/src/ui/primitives.tsx:134`](../../../standalone-plugins/state-machines/src/ui/primitives.tsx), its callers in `DraftEditor.tsx`, `InstanceScreen.tsx`, `RunControls.tsx` |
| A stock module import | `from "@/components/ui/sheet"` or `"@omnyo/shared-ui/table"` | None today |

```tsx
// Alert in a bundled plugin — plugins/memory/app.tsx:478
<Alert>
  <Icon name="Info" />
  <AlertDescription className="text-muted-foreground">
    Every provider reads and writes these memories. Turn off each
    provider’s own memory under Settings → Providers so the two stores
    don’t disagree.
  </AlertDescription>
</Alert>
{error ? (
  <Alert variant="destructive">
    <Icon name="AlertCircle" />
    <AlertDescription>{error}</AlertDescription>
  </Alert>
) : null}
```

```tsx
// Plugin wrapper — standalone-plugins/state-machines/src/ui/primitives.tsx:145
const variant = tone === "danger" ? "destructive" : tone === "warning" ? "warning" : "default";

return (
  <SharedAlert
    variant={variant}
    role={tone === "danger" ? "alert" : "status"}
    className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1"
  >
    <div className="min-w-0 flex-1">
      {title === undefined ? null : <AlertTitle className="m-0 mr-1.5">{title}</AlertTitle>}
      {children}
    </div>
    {actions === undefined ? null : <div className="flex flex-wrap items-center gap-2">{actions}</div>}
  </SharedAlert>
);
```

`alert.tsx` draws `rounded-xl border px-2.5 py-1.5 text-xs leading-5` with the leading icon placed absolutely (10 px left, 9 px top). Its variants:

| `variant` | Classes |
| --- | --- |
| `default` | `border-border bg-surface-raised` |
| `destructive` | `border-surface-destructive-border bg-surface-destructive text-destructive-text` |
| `warning` | `border-warning/30 bg-warning/10` |
| `success` | `border-success/30 bg-success/10` |

## Recipe

### Imports

| Where the code is | Before | After |
| --- | --- | --- |
| `plugins/*` (5 files) | `import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";` | `import { Notice } from "@/components/ui/notice";` (and `LoadError` from `@/components/ui/load-error` for load failures) |
| `standalone-plugins/state-machines` | `import { Alert as SharedAlert, AlertTitle } from "@omnyo/shared-ui/alert";` | `import { Notice } from "@omnyo/shared-ui/notice";` |
| `apps/app`, `packages/*` | None import `alert` today | `@omnyo/shared-ui/notice` |
| A plugin built outside this repository | Its vendored copy of [`alert.json`](../../../packages/plugin-registry/r/alert.json) | Install [`notice.json`](../../../packages/plugin-registry/r/notice.json) (pulls in `icon`, `status-dot`, `utils`), then import from `@/components/ui/notice` |

Remove the `Icon` import too when the leading icon was its only use.

### `Alert` → `Notice`

```tsx
// After — plugins/memory/app.tsx
<Notice>
  Every provider reads and writes these memories. Turn off each
  provider’s own memory under Settings → Providers so the two stores
  don’t disagree.
</Notice>
{error ? (
  <Notice tone="error" role="alert">
    {error}
  </Notice>
) : null}
```

| `Alert` | `Notice` |
| --- | --- |
| `variant="default"` or none | `tone="neutral"` (the default; draws `Info`) |
| `variant="destructive"` | `tone="error"` |
| `variant="warning"` | `tone="warning"` |
| `variant="success"` | `tone="success"` |
| `<AlertTitle>` | `heading` |
| `<AlertDescription>` | children |
| `className` on `AlertDescription` (`text-muted-foreground`, `text-destructive-text`) | Delete. The message is `text-foreground`; the heading takes the tone colour. |
| A leading `<Icon>` child | Delete; the tone draws the mark. Pass `icon="Name"` only when the glyph says something the tone does not. |
| `role="alert"` (always set by `Alert`) | Set `role="alert"` only when the notice reports something that just went wrong after an action. A notice shown on load gets `role="status"` or no role. |
| `className="my-2"`, `title={source}` | Keep. Margins are allowed and other `<section>` attributes pass through. |

### A load failure in an `Alert` → `LoadError`

```tsx
// Before — plugins/keep-awake/app.tsx:194
<Alert variant="destructive">
  <Icon name="AlertCircle" />
  <AlertDescription>Couldn’t load Keep Awake: {error}</AlertDescription>
</Alert>

// After
<LoadError title="Couldn’t load Keep Awake" message={error} />
```

`inline-vis/app.tsx:816` ("Couldn’t show {file}", the message in `AlertDescription`) moves the same way: `<LoadError className="my-2" title={`Couldn’t show ${state.file}`} message={state.message} />`. `title` is a string, so build it with a template literal. `LoadError` takes no other attributes, so the `title={source}` tooltip on the old `Alert` goes; keep it on a wrapping `div` if it matters. Add `onRetry` only where trying again can help.

### State Machines wrapper → `Notice` at the call sites

State Machines' local `Alert` adds nothing `Notice` lacks, so its 8 callers (`DraftEditor.tsx` ×4, `InstanceScreen.tsx` ×3, `RunControls.tsx:228`) and `ErrorAlert` call `Notice` directly, and the wrapper goes.

```tsx
// Before — standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx:356
<Alert
  tone="info"
  actions={<Button size="xs" onClick={() => go({ screen: "machine", machineId: initial.machineId })}>Go to activity</Button>}
>
  Published v{published}. Start an instance from the Activity tab.
</Alert>

// After
<Notice
  role="status"
  actions={<Button size="xs" onClick={() => go({ screen: "machine", machineId: initial.machineId })}>Go to activity</Button>}
>
  Published v{published}. Start an instance from the Activity tab.
</Notice>
```

| Wrapper prop | `Notice` |
| --- | --- |
| `tone="danger"` | `tone="error" role="alert"` |
| `tone="warning"` | `tone="warning" role="status"` |
| `tone="info"` | `role="status"` (neutral is the default) |
| `title` | `heading` |
| `actions` | `actions`, unchanged. The `Button` here is State Machines' own wrapper (`primitives.tsx:61`): its `variant` takes `primary`, `secondary` (the default, drawn `outline`), `ghost` or `destructive`, so it cannot be `soft` as the [Notice rules](../components/notice.md#rules) ask. Leave it to [Buttons](buttons.md). |

`ErrorAlert` (`primitives.tsx:164`) keeps its name, because 28 lines call it. Redraw its body as `Notice tone="error" role="alert"` with `heading={copy.title}`, `copy.body` as children, the Try again button in `actions` and the issues list (`ul` of `path` and `message`) in `footer`. Then delete the local `Alert` and the `SharedAlert` and `AlertTitle` import.

Once no file imports `alert`, keep `alert.tsx`, its registry item and its catalog exclusion, and update the exclusion's text (see Open questions).

### Stock modules

Nothing to move. If a new screen needs one, use what [Modules](../modules.md#unused-shadcn-stock) names under "Use instead" (for example `Dialog` instead of `sheet` or `drawer`, a [Resource list](../components/resource-list.md) instead of `table`). The guard rule below fails the inventory when someone imports one.

## Leave alone

| Site | Why |
| --- | --- |
| The 28 `<ErrorAlert>` callers in State Machines | They keep calling `ErrorAlert`; only its body changes. The rule counts `<Alert` and `<SharedAlert`, not `<ErrorAlert`. |
| `carousel` ([`PluginMarketplaceListing.tsx:10`](../../../apps/app/src/components/plugin/management/PluginMarketplaceListing.tsx)) | In use, not superseded. The manifest's note ("One use, in onboarding", `manifest.ts:407`) is out of date: the one use is this marketplace listing, as [Modules](../modules.md) says. The hand-built carousels (`ShowcaseHeroCarousel.tsx:384`, `BrowseHeroCarousel.tsx:52`) are not this family. |
| `scroll-area` and `toggle` inside shared-ui | Unused outside shared-ui, but `resource/collection.tsx:4` imports `ScrollArea` and `toggle-group.tsx:6` imports `toggleVariants`, so they stay while those do ([Modules](../modules.md) counts them as 0 outside, +1 inside). The guard skips `packages/shared-ui/src/components/ui`. |
| [`apps/app/src/lib/plugin-frontend.ts`](../../../apps/app/src/lib/plugin-frontend.ts) | Re-exports Radix packages to plugins at run time; not a stock module import. |
| `@deprecated` APIs in `packages/plugin-sdk` | SDK functions, not UI modules. |
| `apps/app/.ladle/catalog/manifest.ts` `CATALOG_EXCLUSIONS.alert` | Update its text when the last importer moves; it is not a site. |

## Check your work

- Run the plugin's tests through the build queue: `node scripts/build-queue.mjs --label superseded-modules -- pnpm --filter <package> test`.

  | Package | Tests that read the old `Alert` |
  | --- | --- |
  | `omnyo-plugin-memory` | `plugins/memory/app.test.tsx` |
  | `omnyo-plugin-keep-awake` | `plugins/keep-awake/app.test.tsx` (reads `role="alert"`) |
  | `omnyo-plugin-inline-vis` | `plugins/inline-vis/app.test.tsx` (reads `role="alert"`) |
  | `omnyo-plugin-push-notifications` | `plugins/push-notifications/app.test.tsx` (reads `role="alert"`) |
  | `omnyo-plugin-automations` | `plugins/automations/src/workflow-setup.test.tsx` and the other `workflow-*.test.tsx` files |
  | `omnyo-plugin-state-machines` | `tests/ui/run-overview.test.tsx`, `tests/ui/panel.test.tsx`, `tests/ui/triage-deck.test.tsx` |

- A test that found the warning by `getByRole("alert")` fails when the notice now has `role="status"` or none. Change the query to the text, or keep `role="alert"` where the notice follows an action.
- Catalog: `pnpm --filter @omnyo/app storybook`, then Components → Notice (`components--notice--overview`) and Load error. `alert` has no catalog page.
- Light and dark: every fill changes ([Modules](../modules.md#alert) has the table). Warnings move from `bg-warning/10` to `bg-surface-attention`; errors from `bg-surface-destructive` to `bg-destructive/8`.
- Coarse pointer: `xs` actions draw at 28 px with a 36 px hit area.
- Forced colours: the fill drops and the status mark draws in `CanvasText`; the heading must still say what happened.

## Inventory

```inventory
{
  "rules": [
    {
      "id": "alert-element",
      "pattern": "<(?:Alert|SharedAlert)\\b",
      "fileTypes": ["tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "An element of the retired `alert` module, or of State Machines' local `Alert` wrapper around it. Becomes `Notice` (or `LoadError` for a failed load). State Machines drops its `Alert` wrapper and redraws `ErrorAlert` on `Notice`."
    },
    {
      "id": "stock-module-import",
      "pattern": "from\\s+[\"'](?:@omnyo/shared-ui|@/components/ui)/(?:accordion|alert-dialog|aspect-ratio|breadcrumb|calendar|chart|drawer|form|input-otp|menubar|navigation-menu|pagination|resizable|scroll-area|separator|sheet|table|toggle)[\"']",
      "fileTypes": ["ts", "tsx"],
      "exclude": ["packages/shared-ui/src/components/ui", "packages/plugin-registry"],
      "note": "Guard: an import of an unused shadcn stock module. None today; use the component [Modules](../modules.md#unused-shadcn-stock) names instead."
    }
  ],
  "sites": []
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**23 matching lines in 11 files** (plugins 10 · standalone plugins 13).

### `alert-element` — 23 lines in 11 files

An element of the retired `alert` module, or of State Machines' local `Alert` wrapper around it. Becomes `Notice` (or `LoadError` for a failed load). State Machines drops its `Alert` wrapper and redraws `ErrorAlert` on `Notice`.

| File | Lines |
| --- | --- |
| [plugins/automations/workflow-panel.tsx](../../../plugins/automations/workflow-panel.tsx) | 1199, 1552, 1594 |
| [plugins/inline-vis/app.tsx](../../../plugins/inline-vis/app.tsx) | 710, 725, 770 |
| [plugins/keep-awake/app.tsx](../../../plugins/keep-awake/app.tsx) | 194 |
| [plugins/memory/app.tsx](../../../plugins/memory/app.tsx) | 478, 487 |
| [plugins/push-notifications/device-settings.tsx](../../../plugins/push-notifications/device-settings.tsx) | 120 |
| [standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx](../../../standalone-plugins/state-machines/src/ui/editor/DraftEditor.tsx) | 367, 385, 409, 419 |
| [standalone-plugins/state-machines/src/ui/instance/InstanceScreen.tsx](../../../standalone-plugins/state-machines/src/ui/instance/InstanceScreen.tsx) | 372, 407, 418 |
| [standalone-plugins/state-machines/src/ui/instance/UpgradeInstanceDialog.tsx](../../../standalone-plugins/state-machines/src/ui/instance/UpgradeInstanceDialog.tsx) | 345, 351 |
| [standalone-plugins/state-machines/src/ui/primitives.tsx](../../../standalone-plugins/state-machines/src/ui/primitives.tsx) | 148, 176 |
| [standalone-plugins/state-machines/src/ui/run/RunControls.tsx](../../../standalone-plugins/state-machines/src/ui/run/RunControls.tsx) | 228 |
| [standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx](../../../standalone-plugins/state-machines/src/ui/screens/MachinePage.tsx) | 304 |

### `stock-module-import` — 0 lines in 0 files

Guard: an import of an unused shadcn stock module. None today; use the component [Modules](../modules.md#unused-shadcn-stock) names instead.

None left.

<!-- inventory:end -->

## Open questions

- **Owner:** when the last importer moves, `alert.tsx`, `packages/plugin-registry/r/alert.json` and `CATALOG_EXCLUSIONS.alert` could be deleted, or kept for plugins built outside the repository that installed `alert`. Deleting them removes a published registry item. **Until decided:** keep all three and update only the exclusion's text.
