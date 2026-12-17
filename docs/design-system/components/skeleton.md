# Loading

Hold the place of content that is still loading.

| | |
| --- | --- |
| Family | Loading, empty and error |
| Modules | `skeleton`, `delayed-loading` |
| App import | `import { Skeleton } from "@omnyo/shared-ui/skeleton";` and `import { DelayedLoading } from "@omnyo/shared-ui/delayed-loading";` |
| Plugin import | `import { Skeleton } from "@/components/ui/skeleton";` and `import { DelayedLoading } from "@/components/ui/delayed-loading";` Standalone plugins in this repository import `@omnyo/shared-ui/skeleton` and `@omnyo/shared-ui/delayed-loading` like the app. A plugin built outside this repository installs [`skeleton.json`](../../../packages/plugin-registry/r/skeleton.json) (needs `@omnyo/utils`) and [`delayed-loading.json`](../../../packages/plugin-registry/r/delayed-loading.json) (needs the npm package `@radix-ui/react-slot`). |
| Source | [`skeleton.tsx`](../../../packages/shared-ui/src/components/ui/skeleton.tsx), [`delayed-loading.tsx`](../../../packages/shared-ui/src/components/ui/delayed-loading.tsx) |
| Catalog | Components → Loading (`components--skeleton--overview`; the sidebar lists it as Skeleton), example [`skeleton.tsx`](../../../apps/app/.ladle/catalog/examples/skeleton.tsx), page [`skeleton.stories.tsx`](../../../apps/app/src/components/ui/skeleton.stories.tsx) |
| Tests | No unit test of its own. Call-site tests count `.animate-pulse` blocks: [`CodeHosts.cold-load.test.tsx`](../../../apps/app/src/components/code/CodeHosts.cold-load.test.tsx), [`ThreadDetailSecondaryContent.test.tsx`](../../../apps/app/src/views/thread-detail/ThreadDetailSecondaryContent.test.tsx), [`plugins/automations/src/detail-view.test.tsx`](../../../plugins/automations/src/detail-view.test.tsx), [`standalone-plugins/canvas/tests/loading-skeleton.test.tsx`](../../../standalone-plugins/canvas/tests/loading-skeleton.test.tsx). [`route-loading-skeleton.test.tsx`](../../../apps/app/src/components/ui/route-loading-skeleton.test.tsx) checks the app's route placeholder built from `Skeleton`. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts), [`motion-literals.test.ts`](../../../apps/app/src/components/ui/motion-literals.test.ts). |

## Use it for

- Holding the place of a list, card or page while its data loads.
- Content whose shape you know before it arrives.
- Any wait that can take longer than 200 ms. Wrap the placeholder in `DelayedLoading` so a quick load never flashes it.

Choose by the wait and what you know:

| Show | When | Example |
| --- | --- | --- |
| Nothing | For the first 200 ms. `DelayedLoading` does this. | A settings list that opens at once |
| `Skeleton` blocks | The wait is longer and you know the shape: rows, a card, a page header. | Chat rows in the sidebar |
| A spinner and a short line | One line or one value, or a shape you cannot predict. | Loading connection settings… |
| [Progress](progress.md) | The task has a length and you can say how far along it is. | Importing 3 of 5 chats |

## Use something else when

- The task has a known length: [Progress](progress.md).
- A button is working: a spinner inside the [Button](button.md), with the button disabled.
- Content failed to load: [Load error](load-error.md).
- A list loaded and is empty: [Empty state](empty-state.md).

## Exports

| Export | Module | Kind | Purpose |
| --- | --- | --- | --- |
| `Skeleton` | `skeleton` | Component | A plain pulsing block. You give it its size. |
| `DelayedLoading` | `delayed-loading` | Component | Renders nothing for 200 ms after it mounts, then its children, fading a single element child in. |

`LOADING_REVEAL_DELAY_MS` (200) and `LOADING_REVEAL_MOTION_CLASS` are internal to `delayed-loading.tsx`. The 200 ms is a timer before the content mounts (`delayed-loading.tsx:10`), not a CSS duration, so it has no `--motion-*` token; it is the "reveal delay" DESIGN.md names. Never write your own reveal timer; use `DelayedLoading`.

## Props

### `Skeleton`

Renders a `<div>`. Every `HTMLAttributes<HTMLDivElement>` prop passes through (`style`, `aria-hidden`, `role`, `data-*`). `ref` is not in its type.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `className` | `string` | none | Size (`h-3 w-3/4`, `size-8`) and, when the content has a different radius, the radius (`rounded-2xl` for a card, `rounded-full` for an avatar). Merged last. |
| `aria-hidden` | `boolean \| "true" \| "false"` | not set | Set it on each block; the group around them carries the name (see below). |
| `style` | `CSSProperties` | none | For computed widths, such as `` style={{ width: `${90 - row * 8}%` }} `` (Workspace GitHub). |

A `Skeleton` with no size class has no height and draws nothing.

### `DelayedLoading`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `children` | `ReactNode` | required | What to show after 200 ms. A single element that is not a Fragment is wrapped in Radix `Slot`, which adds `animate-in fade-in-0 duration-(--motion-duration-fast)` to its `className` prop (and passes refs and handlers through). Text, a Fragment or several children render as they are, with no fade. So does a component child that ignores the `className` it is given. |

No other props. The timer starts on mount and is cleared on unmount; it does not restart when children change.

## Variants and sizes

`Skeleton` has no variants. Every size comes from the caller; match the size of what replaces it.

| Part | Fine pointer | Coarse pointer, 768 px and wider | Coarse pointer, under 768 px (phone) |
| --- | --- | --- | --- |
| Block | Your size; radius 6 px (`rounded-md`); fill `bg-surface-selected` | same | same |
| Text line | `h-3` (12 px) or `h-3.5` (14 px) with varied widths (`w-3/4`, `w-1/2`, `w-2/3`), 12 px apart | same | Size to the phone type if the real text grows (12 px `text-xs` becomes 14 px) |
| Icon slot | `size-3.5` or `size-4`, `shrink-0` | same | `size-5` when the real icon uses `COARSE_POINTER_ICON_SIZE_CLASS` or `COARSE_POINTER_COMPACT_ICON_SIZE_CLASS` (both `max-md:pointer-coarse:size-5`) |
| Card or preview | `h-24 w-full rounded-2xl` | same | same |

Shapes from the catalog: rows of text (`h-3` blocks at 3/4, 1/2, 2/3), a row with an icon and two lines (`size-8` block beside `h-3 w-2/3` and `h-2 w-1/3`), a card (`h-24 w-full rounded-2xl`).

## States

| State | Look | What drives it |
| --- | --- | --- |
| First 200 ms | Nothing | `DelayedLoading` |
| Revealed | Fades in over `--motion-duration-fast` (150 ms) on `--motion-ease-standard` | `animate-in fade-in-0` merged by `DelayedLoading` |
| Waiting | Pulses: opacity 1 → 0.5 → 1 over 2 s on `--motion-ease-in-out`, forever (`--animate-pulse`) | `animate-pulse` |
| Reduce Motion | Holds still at full opacity; the reveal still fades | `motion-reduce:animate-none` |
| Hidden | Pauses with the closed compact sidebar drawer (`animation-play-state: paused` on `.animate-pulse` there) | `app.css` |
| Loaded | Content replaces the skeleton with no transition | Unmount it |
| Forced colours | Backgrounds are replaced by the system, so the blocks may not show; the `role="status"` label still names the wait | — |

Neither part is interactive, so there is no hover, pressed, focus, selected, disabled or open state.

## Keyboard and screen readers

- Wrap the placeholder in one element with `role="status"` and an `aria-label` that names what is loading (`"Loading chats"`), and put `aria-hidden` on each `Skeleton`. Put the status element outside `DelayedLoading`, so the live region exists before its content appears.
- For a spinner and a short line, put the words in the status element (`<p role="status">… Loading connection settings…</p>`), with the spinner `aria-hidden`.
- `aria-busy="true"` on the region that is filling up is also in use (Workflows, State Machines).
- No keys. Never put a focusable element inside a skeleton.

## Touch and phones

Nothing changes by itself. If the real content grows on phones (12 px text becomes 14 px under 768 px; icons from `coarse-pointer-sizing` grow to 20 px), size the blocks the same way so the layout does not jump.

## Rules

- Always wrap a skeleton or loading line in `DelayedLoading`, unless it is already behind one (a route-level loader, for example).
- Give `DelayedLoading` one element child so it fades in; wrap bare text in a `span`. `standalone-plugins/workspace-github/app.tsx:230` passes a bare `label`, which appears after 200 ms with no fade.
- Match the shape and size of the content. Vary text widths so rows read as text.
- `className` sets size, radius and placement. It may not change the fill colour or the pulse.
- Never add your own `animate-pulse` block or shimmer; use `Skeleton`. Its 2 s pulse is a named loop in DESIGN.md; the 1.1 s and 1.2 s shimmers in Report Bug and Skill Discovery are not, so they go.
- Never animate the swap from skeleton to content.

## Tokens it uses

| Token | Utility | Light | Dark |
| --- | --- | --- | --- |
| `--surface-selected` | `bg-surface-selected` | `--primary` (`oklch(0.27 0.014 268)`) at 16% | `--primary` (`oklch(0.82 0.008 267)`) at 12% |
| `--radius-md` | `rounded-md` | 6 px | 6 px |
| `--animate-pulse` | `animate-pulse` | `pulse 2s var(--motion-ease-in-out) infinite` | same |
| `--motion-duration-fast` | `duration-(--motion-duration-fast)` | 150 ms | 150 ms |

See [Motion](../foundations/motion.md) for the Loading reveal and Ambient loops roles.

## Hand-written versions to replace

Family: [Empty and loading states](../migration/empty-loading-states.md). Counted on 17 December 2026:

| Kind | How to recognise it | Sites |
| --- | --- | --- |
| Loading text shown at once | JSX text `Loading…` or `Loading <thing>…` (regex `>\s*Loading( [a-z][^<{]*)?(…\|\.\.\.)\s*<`, matched across lines) in a file that does not import `delayed-loading` | 62 matches in 54 files; 47 of those files never import `DelayedLoading`. Such as `ProjectDetailSettingsView.tsx:336`, `ProvidersSettingsSection.tsx:393`, `TeamSettingsPage.tsx:445`, `plugins/connect/app.tsx:1764`, `plugins/omnyo-account/app.tsx:746`; of the 47, 19 files are in the app, 5 in Skill Discovery, 3 in Automations, and one is shared-ui's `resource-pagination.tsx:346` ("Loading more…", already `role="status"`) |
| CSS skeleton blocks | A class named `*-skeleton*` or `*-shimmer` with a tinted background and its own keyframes | `.ctf-skeleton-*` (`standalone-plugins/chat-topics/app.css:1596`, used in `feed.tsx:3069`), `.sd-pack-skeleton-row` (`skill-discovery/app.css:1590`, own `sd-shimmer` 1.2 s), `.wt-skeleton div` (`plugins/storage-retention/src/worktrees/style.css:617`, a `--muted` fill with no pulse), `.report-bug-shimmer` (`report-bug/app.css:89`, own 1.1 s gradient) |
| Raw `animate-pulse` blocks | `animate-pulse` on a sized `bg-*` element that is not a status dot | `AppCommandShortcutOverlay.tsx:1029` (pulsing text). The other 8 uses are live-status dots, typing dots and pending markers, which stay. |

Local compositions that only arrange shared `Skeleton` blocks (`ThreadTimelineLoadingSkeleton`, `RouteLoadingSkeleton`, Team Chat's `load-state.tsx`, `CanvasLoadingSkeleton`, State Machines' `Skeleton`) are fine; check that each sits behind `DelayedLoading`.

Spinners with no status text are a separate family with no shared owner yet: [Spinners](../migration/spinners.md).

Imports: Canvas, Workspace GitHub and State Machines import `@omnyo/shared-ui/skeleton` and `@omnyo/shared-ui/delayed-loading`, which is right for a standalone plugin (see [Scope](../README.md#scope)). Team Chat is a bundled plugin and imports other modules as `@/components/ui/<module>`, so its one `@omnyo/shared-ui/skeleton` import (`plugins/team-chat/app/load-state.tsx:1`) becomes `@/components/ui/skeleton` when you touch it.

## Example

```tsx
import { DelayedLoading } from "@omnyo/shared-ui/delayed-loading";
import { Skeleton } from "@omnyo/shared-ui/skeleton";

export function ChatRowsLoading() {
  return (
    <div role="status" aria-label="Loading chats" className="w-64">
      <DelayedLoading>
        <div className="flex flex-col gap-3 py-0.5">
          <Skeleton aria-hidden className="h-3 w-3/4" />
          <Skeleton aria-hidden className="h-3 w-1/2" />
          <Skeleton aria-hidden className="h-3 w-2/3" />
        </div>
      </DelayedLoading>
    </div>
  );
}
```

## Open questions

- `Skeleton` does not set `aria-hidden` itself (`skeleton.tsx:9-15`), and few callers set it, although the catalog asks for it on every block. **Until decided:** set `aria-hidden` on each `Skeleton` you write or touch, and name the wait on the `role="status"` wrapper.
