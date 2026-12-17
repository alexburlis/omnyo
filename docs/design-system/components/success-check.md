# Success check

Confirm that a longer task finished.

| | |
| --- | --- |
| Family | Loading, empty and error |
| Modules | `success-check` |
| App import | `import { CheckMark, SuccessCheck } from "@omnyo/shared-ui/success-check";` |
| Plugin import | `import { CheckMark, SuccessCheck } from "@/components/ui/success-check";` Standalone plugins in this repository import `@omnyo/shared-ui/success-check` like the app. A plugin built outside this repository installs [`success-check.json`](../../../packages/plugin-registry/r/success-check.json) (needs `@omnyo/motion`, `@omnyo/utils`). |
| Source | [`success-check.tsx`](../../../packages/shared-ui/src/components/ui/success-check.tsx); class names in [`motion.ts`](../../../packages/shared-ui/src/components/ui/motion.ts) (`SUCCESS_CHECK_DRAW_CLASS`, `SUCCESS_CHECK_BADGE_CLASS`); keyframes in [`apps/app/src/app.css`](../../../apps/app/src/app.css) (`omnyo-check-draw`, `omnyo-check-badge-in`) |
| Catalog | Components → Success check (`components--success-check--overview`), example [`success-check.tsx`](../../../apps/app/.ladle/catalog/examples/success-check.tsx), page [`success-check.stories.tsx`](../../../apps/app/src/components/ui/success-check.stories.tsx) |
| Tests | No unit test of its own. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts), [`theme.test.ts`](../../../apps/app/src/components/ui/theme.test.ts) (the `snappy` curve's overshoot limit). |

## Use it for

- Confirming that a save, setup or import the person started has finished: Saved, Setup confirmed, Workflow saved.
- Next to the words that say what finished.
- `CheckMark` alone: a tick in the text colour, such as a finished step (`StepIndicator` uses it) or "Connected".

## Use something else when

- A selected option in a menu or list: the `Check` [Icon](icon.md).
- A state in a list or row (done, result): a `StatusDot` mark from [Status row](status-row.md); see [Status tones](../foundations/status-tones.md).
- A result that needs a message of its own: [Notice](notice.md) with `tone="success"`, or a toast (`appToast` in the app, `toast` from `sonner` in a plugin).
- A task that is still running: [Progress](progress.md) or a spinner.
- Copying text: [Copy button](copy-button.md), which has its own copy-to-check.

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `SuccessCheck` | Component | A green tick in a tinted round badge, at 16, 20 or 32 px, optionally drawn in once. |
| `CheckMark` | Component | The tick alone, in `currentColor`, optionally drawn in once. |

`SUCCESS_CHECK_SIZE` is internal.

## Props

Neither passes other attributes through, and neither takes a `ref`.

### `SuccessCheck`

Renders `<span><svg/></span>`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `size` | `"sm" \| "md" \| "lg"` | `"md"` | Badge and tick size; see below. |
| `animate` | `boolean` | `false` | When `true`, the badge scales in and the tick draws once, on mount. Re-key the component to play it again. |
| `label` | `string` | none | Without it the badge is `aria-hidden`. With it the badge is `role="img"` with that `aria-label`. |
| `className` | `string` | none | Placement (`mt-0.5`). Merged last. |

### `CheckMark`

Renders an `<svg>` (16 × 16 view box) that is always `aria-hidden="true"`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `animate` | `boolean` | `false` | Draws the tick once on mount. |
| `className` | `string` | none | Size and colour. Default size 12 px (`size-3`); colour is `currentColor`. |

## Variants and sizes

The same on every pointer.

| `size` | Badge | Tick | Use beside |
| --- | --- | --- | --- |
| `sm` | 16 px (`size-4`) | 10 px (`size-2.5`) | A line of status text (`text-xs`) |
| `md` | 20 px (`size-5`) | 12 px (`size-3`) | The default |
| `lg` | 32 px (`size-8`) | 18 px (`size-4.5`) | A title in a card |

| Part | Look |
| --- | --- |
| Badge | Circle (`rounded-full`), `bg-success/15`, `inline-grid`, centred, `shrink-0` |
| Tick | Path `M3.75 8.25 6.75 11.25 12.25 4.75` in a 16 × 16 view box, 1.75 stroke, round caps and joins, `pathLength` 1 (so the draw is a dash offset from 1 to 0), `text-success-foreground` from the badge |
| `CheckMark` alone | The same tick in the surrounding text colour (`text-success-foreground` on "Connected" in the catalog) |

## States

| State | Look | What drives it |
| --- | --- | --- |
| Still | Drawn at once | `animate={false}` (default) |
| Animated | The badge fades in from 0 and scales from 0.6 over `--motion-duration-base` (250 ms) on `--motion-ease-snappy`. The tick draws along its path over 250 ms on `snappy`, after a delay of a third of `--motion-duration-fast` (50 ms); it stays hidden during the delay (`animation-fill-mode: both`). | `animate`, classes `omnyo-check-badge` and `omnyo-check-draw` (rules in the app's `app.css`; a plugin gets them from the host) |
| Replay | Mount a new instance | `key={saveCount}` |
| Reduce Motion | Both appear already drawn (`animation: none`) | `prefers-reduced-motion: reduce` in `app.css` |
| Forced colours | The badge fill drops; the tick keeps a system text colour | — |

Not interactive: no hover, pressed, focus, selected, disabled, busy or open state.

Animate only when the person just finished something (`animate={justConfirmed}`, `animate={ownerSaveCount > 0}`). Never on first paint, when a list loads, or when the system finishes something on its own (`DESIGN.md`, Where nothing animates).

## Keyboard and screen readers

- No keys.
- With no `label`, the check is hidden, because the text beside it says what happened. Put that text and the check in one `role="status"` element so the change is announced ("Saved").
- Pass `label` only when nothing else says it; the badge becomes an image with that name.
- `CheckMark` is always hidden. Say "done" in text.

## Touch and phones

No change. Size it to the text beside it; the text may grow on phones while the badge does not.

## Rules

- Show it only once the work is done, and next to the words that say what finished.
- A routine save gets the green `SuccessCheck`: DESIGN.md's Success confirmation role names "a saved form". The grey `success` mark from [Status row](status-row.md) is for a state shown in a list, not for confirming what someone just did.
- Re-key it to play again (`key={saveCount}`), as the catalog example does.
- `className` places it. It may not recolour the badge or change its size outside `size`.
- Never draw a green check by hand for a finished save; use `SuccessCheck`. Never use it for a selected option.

## Tokens it uses

| Token | Utility | Light | Dark |
| --- | --- | --- | --- |
| `--success` | `bg-success/15` | `oklch(0.7 0.15 155)` at 15% | `oklch(0.74 0.15 155)` at 15% |
| `--success-foreground` | `text-success-foreground` | `--success` 75% with black | `--success` |
| `--motion-duration-base` | keyframes | 250 ms | 250 ms |
| `--motion-duration-fast` | delay | 150 ms ÷ 3 | same |
| `--motion-ease-snappy` | keyframes | SwiftUI `.snappy` spring, `linear(…)`, peaks at 1.0062; `smooth` under Reduce Motion | same |

See [Motion](../foundations/motion.md) (Success confirmation) and [Color](../foundations/color.md).

## Hand-written versions to replace

Family: [Success checks](../migration/status-marks.md). Recognise them by a `Check`, `CircleCheck` or `CheckCircle` icon coloured `text-success` or `text-success-foreground` next to words that say something finished, often in a `role="status"` line. Counted on 17 December 2026:

| Site | What it is | Move to |
| --- | --- | --- |
| `standalone-plugins/self-improvement/app.tsx:332` | `CircleCheck` + "Defaults saved." in a `role="status"` line | `<SuccessCheck animate size="sm" />` |
| `plugins/automations/workflow-setup.tsx:763` | `CircleCheck` + "Brief saved" in `text-success-foreground` | `<SuccessCheck size="sm" />` (animate only right after the save) |
| `plugins/connect/app.tsx:1774` | `Check` + a flash message after an action, in a bordered `role="status"` box | `<SuccessCheck animate size="sm" />` |
| `plugins/push-notifications/chat-notices.tsx:646` | 10 px `Check` before a finished phase's detail | `CheckMark` or `SuccessCheck size="sm"` |

Leave alone: status marks that say a state, not a confirmation (`glance/components/card.tsx:143` exit code 0, `MacosSpotlightSection.tsx:435` Excluded, `workspace-github/components/glyphs.tsx:66` Checks passing, `tidy/app.tsx:316` overview); the onboarding step check (`OnboardingViews.tsx:183`), which has its own `omnyo-onboarding-step-check` animation; copy buttons.

## Example

```tsx
import { SuccessCheck } from "@omnyo/shared-ui/success-check";

export function SavedLine({ saveCount }: { saveCount: number }) {
  return (
    <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
      {saveCount > 0 ? (
        <>
          <SuccessCheck key={saveCount} animate size="sm" />
          Saved
        </>
      ) : null}
    </p>
  );
}
```
