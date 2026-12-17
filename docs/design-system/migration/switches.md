# Switches

Hand-drawn on/off switches (a `role="switch"` button with its own track and thumb, or a native checkbox restyled as a track) move onto the shared switch. Target: [Switch](../components/switch.md).

`Switch` draws the track and thumb in two sizes, the system accent fill, the touch hit area, the focus outline and the increased-contrast and forced-colours looks. The hand-drawn copies each pick their own size, colour and timing.

## Spot it

| Variant | What it looks like | Where |
| --- | --- | --- |
| A. Plugin CSS switch | A `<button role="switch">` with a plugin class that draws the track, and a `span` thumb | `standalone-plugins/sentry/src/ui/policy-control.tsx:33` (`.sentry-switch`, `style.css:513`: 40 × 24 px, `--sentry-accent` fill) |
| B. Whole row as a switch | A `Button` or `button` with `role="switch"` that holds a title, a caption and a hand-drawn track | `standalone-plugins/workspace-github/components/repository-settings.tsx:268` (inline `h-5 w-9 rounded-full … bg-primary` track, `translate-x-4` thumb), `standalone-plugins/canvas/components/mode-toggle.tsx:48` (a local `Switch` function with an icon, a caption and `.cnv-switch-track`, `app.css:845`; used by `NewChatSwitch` and `ChatSwitch`) |
| C. Checkbox drawn as a switch | A native `input type="checkbox"` with `appearance: none` and an `::after` thumb | `standalone-plugins/chat-topics/components/task-overview.tsx:300` (Show usage in sidebar; `.ct-task-preference input` in `task-manager.css:244`) |

Variant A, from `standalone-plugins/sentry/src/ui/policy-control.tsx`:

```tsx
<button
  type="button"
  className="sentry-switch"
  role="switch"
  aria-label={"Auto solve for " + name}
  aria-checked={policy.autoSolve}
  aria-busy={busy}
  disabled={busy}
  onClick={() =>
    onSave({ projectId: policy.projectId, autoSolve: !policy.autoSolve, dailyLimit: policy.dailyLimit })
  }
>
  <span />
</button>
```

## Recipe

### Imports

| Where the code is | Import |
| --- | --- |
| `apps/app`, `packages/*` | `import { Switch } from "@omnyo/shared-ui/switch";` and `import { Label } from "@omnyo/shared-ui/label";` |
| `plugins/*` | `import { Switch } from "@/components/ui/switch";` |
| `standalone-plugins/*` in this repository | `import { Switch } from "@omnyo/shared-ui/switch";` Sentry, Canvas, Chat Topics and Workspace GitHub already depend on `@omnyo/shared-ui`. |
| A plugin built outside this repository | Install [`switch.json`](../../../packages/plugin-registry/r/switch.json) (pulls in `focus-ring` and `utils`), then `@/components/ui/switch`. |

### Prop mapping

| Hand-drawn | `Switch` |
| --- | --- |
| `aria-checked={x}` | `checked={x}` (required; there is no uncontrolled switch) |
| `onClick={() => save(!x)}` | `onCheckedChange={(next) => save(next)}`. Use `onClick` with `event.preventDefault()` only to stop the change. |
| `onChange={onToggle}` on a checkbox | `onCheckedChange={() => onToggle()}` |
| `aria-label`, `aria-describedby`, `disabled`, `id`, `ref` | Pass through. `ref` reaches the button. |
| `aria-busy={busy}` | Drop it; pass `disabled={busy}` and keep the "Saving…" text, as the [Switch](../components/switch.md) Busy state says. |
| `role`, `type`, `data-state` | Drop. The component sets them. |
| The track and thumb `span`s, their classes and the plugin CSS | Delete. Pick `size`: `sm` (28 × 16 px, the default) in a row of settings; `default` (38 × 22 px) for a switch that stands alone. |
| A row-wide button that holds the title and caption | Split it: a row `div` with the text, and a `Switch` at the end. Name it with `Label htmlFor`, or `aria-label` when the title sits in another element. Point `aria-describedby` at the caption. |

### A: a plugin CSS switch

```tsx
// Before: standalone-plugins/sentry/src/ui/policy-control.tsx
<button type="button" className="sentry-switch" role="switch" aria-label={"Auto solve for " + name}
  aria-checked={policy.autoSolve} aria-busy={busy} disabled={busy} onClick={…}>
  <span />
</button>

// After
import { Switch } from "@omnyo/shared-ui/switch";

<Switch
  aria-label={"Auto solve for " + name}
  checked={policy.autoSolve}
  disabled={busy}
  onCheckedChange={(autoSolve) =>
    onSave({ projectId: policy.projectId, autoSolve, dailyLimit: policy.dailyLimit })
  }
/>
```

Delete the five `.sentry-switch` blocks, including the right-to-left one (`style.css:513` to `:542`). Sentry also styles every `button` in the panel (`style.css:88`, with `:hover` and `:disabled` at `:101` and `:104`: 7 × 11 px padding, a 34 px minimum height, a border and a fill). Plugin CSS sits outside cascade layers, so these rules beat the switch's own classes. Narrow them in the same commit, for example `button:where(:not(.sentry-model *, [role="switch"]))`, and check the panel's other buttons do not change.

### B: a whole row as a switch

```tsx
// Before: standalone-plugins/workspace-github/components/repository-settings.tsx
<Button type="button" variant="ghost" role="switch" aria-label={`Include ${repo.repo}`}
  aria-checked={!repo.excluded} disabled={pending !== null}
  className="h-auto min-h-14 w-full justify-between gap-3 rounded-md border … text-left"
  onClick={() => void toggle(repo)}>
  <span className="min-w-0">…repository and project…</span>
  <span className="flex shrink-0 items-center gap-2">
    <span className="text-xs …">{pending === repo.repo ? "Saving…" : repo.excluded ? "Excluded" : "Included"}</span>
    <span aria-hidden="true" className="flex h-5 w-9 items-center rounded-full p-0.5 … bg-primary">
      <span className="h-4 w-4 rounded-full bg-background … translate-x-4" />
    </span>
  </span>
</Button>

// After
<div className="flex min-h-14 w-full items-center justify-between gap-3 rounded-md border border-border px-3 py-2">
  <span className="min-w-0">…repository and project…</span>
  <span className="flex shrink-0 items-center gap-2">
    <span className="text-xs text-muted-foreground">
      {pending === repo.repo ? "Saving…" : repo.excluded ? "Excluded" : "Included"}
    </span>
    <Switch
      aria-label={`Include ${repo.repo}`}
      checked={!repo.excluded}
      disabled={pending !== null}
      onCheckedChange={() => void toggle(repo)}
    />
  </span>
</div>
```

The row is the trigger of a `ResourceContextMenu`. The trigger now wraps the `div`, so the menu still opens on the row; only the switch takes clicks and focus.

The Canvas `Switch` in `mode-toggle.tsx` is a popup item. Rename the local function (for example `CanvasModeRow`) so it no longer shadows the shared name. Keep the `Icon`, a `Label htmlFor` with the word Canvas, the caption with its `id` (pending and error text unchanged; the error colour moves to a `text-destructive-text` class), and a `Switch` with `checked={state === "on" || state === "pending"}`, `disabled={state === "loading"}`, `aria-describedby={caption}` and `onCheckedChange={() => onClick()}`. Move the `ref` and the focus on mount to the `Switch`. Then delete `.cnv-switch` to `.cnv-switch[data-state="pending"] .cnv-switch-track` (`app.css:845` to `:925`; the pending track is the last block).

### C: a checkbox drawn as a switch

`standalone-plugins/chat-topics/components/task-overview.tsx:300` applies at once (`setTaskManager`), so it is a switch:

```tsx
// Before
<label className="ct-task-preference">
  <span>Show usage in sidebar</span>
  <input type="checkbox" checked={enabled} onChange={onToggle} />
</label>

// After
<div className="ct-task-preference">
  <Label htmlFor={usageId}>Show usage in sidebar</Label>
  <Switch id={usageId} checked={enabled} onCheckedChange={() => onToggle()} />
</div>
```

Keep `.ct-task-preference` for the row (border, 44 px touch height, `justify-content`); delete `.ct-task-preference input` and its `::after`, `:checked` and reduced-motion rules (`task-manager.css:244` to `:270`, `:304`). [Checkboxes](checkboxes.md) leaves this site out so it is counted once, here.

### When `Switch` lacks what a site needs

| Need | Do |
| --- | --- |
| A pending look between off and on (Canvas, "Starts with your next message") | No such state. Show it as on and keep the caption text. |
| An error colour on the switch | No error state. Put the error in the caption with `role="alert"` or a destructive text class. |
| A 40 × 24 px track (Sentry) | Use `size="default"` (38 × 22 px). |
| A plugin accent colour (`--sentry-accent`) | No. The on track is the system accent. |

## Leave alone

| Site | Why |
| --- | --- |
| `plugins/tasks/views/activity/task-activity.tsx:651` | "Notify agent" is a pill `Button` with an icon and text. A pill is a pressed button, not a switch; see Open questions on [Switch](../components/switch.md). |
| `standalone-plugins/chat-topics/components/task-manager.tsx:191` | The Task Manager icon button also opens an overview on hover, focus and long press (`aria-haspopup="dialog"`). It does not look like a switch. |
| `apps/app/src/components/sidebar/SidebarFooterCustomize.tsx:15` | A `querySelector('[role="switch"]')` that finds a shared switch |
| Native checkboxes that should be switches (`investigation-entry.tsx:135`) | [Checkboxes](checkboxes.md) counts and moves them |
| Settings already on `Switch` (`SplitDimmingSetting.tsx`, `PluginSettings.tsx`, `CompactBeforeSendChip.tsx`, `plugins/memory/app.tsx`, `plugins/storage-retention/app.tsx`, `plugins/plugin-api-docs/src/wireframes.tsx`) | Done |
| `apps/mobile/src/ui/Switch.tsx` | The React Native switch |
| Focus outlines in the switch CSS (`.cnv-switch:focus-visible`, `canvas/app.css:867`) | [Focus rings](focus-rings.md) may count them too; they go with the switch here |

## Check your work

- Run the tests of the files you touched, through the build queue:
  - `node scripts/build-queue.mjs --label switches -- pnpm --filter omnyo-plugin-sentry exec vitest run --project ui tests/ui.test.tsx`
  - `node scripts/build-queue.mjs --label switches -- pnpm --filter omnyo-plugin-workspace-github exec vitest run tests/ui-state-machines.test.tsx`
  - `node scripts/build-queue.mjs --label switches -- pnpm --filter omnyo-plugin-canvas exec vitest run tests/ui.test.tsx tests/sm-batch3-ui.test.tsx tests/member-surfaces.test.tsx`
  - `node scripts/build-queue.mjs --label switches -- pnpm --filter omnyo-plugin-chat-topics test` (Chat Topics runs `node --test tests/*.test.ts`)
  - Then the package's `typecheck` through the queue.
- The tests find the switches with `getByRole("switch", { name })` ("Auto solve for proj_app", "Include acme/widgets", "Canvas") and read `aria-checked`. Keep those names: an `aria-label` or a `Label` with the same words.
- Compare with the catalog: Components → Switch (`components--switch--overview`).
- Look at each moved switch: on and off in light and dark; an inactive window (the on track greys); Space and Return flip it; the focus outline only from the keyboard; disabled while saving with the "Saving…" text; a coarse pointer (36 × 36 px hit area for `sm`, check that it does not overlap the next row); increased contrast and forced colours (`Highlight` track when on). In Sentry, check that no panel `button` rule pads or borders it.

## Inventory

`role="switch"` sits on a line of its own. The CSS rule counts the plugin blocks that draw a track; each goes in the same commit as its switch. The Chat Topics checkbox carries nothing on one line that other checkboxes lack, so it is listed by hand with the line of its `<input`.

```inventory
{
  "rules": [
    {
      "id": "role-switch",
      "pattern": "\\brole=\"switch\"",
      "unless": "\\[role=\"switch\"\\]",
      "fileTypes": ["tsx"],
      "exclude": [
        "packages/shared-ui/src/components/ui",
        "packages/plugin-registry",
        "plugins/tasks/views/activity/task-activity.tsx",
        "standalone-plugins/chat-topics/components/task-manager.tsx"
      ],
      "note": "A hand-drawn switch: a button with `role=\"switch\"` and its own track. Move each to `Switch`."
    },
    {
      "id": "switch-css",
      "pattern": "^(?::where\\([^)]*\\)\\s+)?\\.[a-z][a-z0-9-]*-switch\\s*\\{",
      "fileTypes": ["css"],
      "paths": ["plugins", "standalone-plugins"],
      "note": "Plugin CSS that draws a switch. Delete it with the switch it styles."
    }
  ],
  "sites": [
    { "file": "standalone-plugins/chat-topics/components/task-overview.tsx", "symbol": "TaskOverview", "lines": [300], "note": "Show usage in sidebar: a native checkbox drawn as a switch by `.ct-task-preference input` (recipe C)." }
  ]
}
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**5 matching lines in 5 files** (standalone plugins 5), plus 1 listed by hand.

### `role-switch` — 3 lines in 3 files

A hand-drawn switch: a button with `role="switch"` and its own track. Move each to `Switch`.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/components/mode-toggle.tsx](../../../standalone-plugins/canvas/components/mode-toggle.tsx) | 48 |
| [standalone-plugins/sentry/src/ui/policy-control.tsx](../../../standalone-plugins/sentry/src/ui/policy-control.tsx) | 33 |
| [standalone-plugins/workspace-github/components/repository-settings.tsx](../../../standalone-plugins/workspace-github/components/repository-settings.tsx) | 268 |

### `switch-css` — 2 lines in 2 files

Plugin CSS that draws a switch. Delete it with the switch it styles.

| File | Lines |
| --- | --- |
| [standalone-plugins/canvas/app.css](../../../standalone-plugins/canvas/app.css) | 845 |
| [standalone-plugins/sentry/src/ui/style.css](../../../standalone-plugins/sentry/src/ui/style.css) | 513 |

### Listed by hand

| File | Where | Change |
| --- | --- | --- |
| [standalone-plugins/chat-topics/components/task-overview.tsx](../../../standalone-plugins/chat-topics/components/task-overview.tsx) | `TaskOverview`, lines 300 | Show usage in sidebar: a native checkbox drawn as a switch by `.ct-task-preference input` (recipe C). |

<!-- inventory:end -->

## Open questions

- Canvas shows a "pending" switch (on, waiting for the next message) with a lighter track (`canvas/app.css:845` to `:925`), and `Switch` has no such state. **Until decided:** show it as on and keep the caption text, as [When `Switch` lacks what a site needs](#when-switch-lacks-what-a-site-needs) says.
- Sentry draws a 40 × 24 px switch in `--sentry-accent` (`sentry/src/ui/style.css:513`); moving it makes it 38 × 22 px in the system accent, and whether Sentry keeps its accent is open on [Plugin CSS tokens](plugin-css-tokens.md#open-questions). **Until decided:** move it to `Switch size="default"` with the system accent; leave the `--sentry-accent` definition itself.
