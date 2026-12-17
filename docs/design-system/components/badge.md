# Badge

Label something with a word.

| | |
| --- | --- |
| Family | Rows and lists |
| Modules | `badge` |
| App import | `import { Badge } from "@omnyo/shared-ui/badge";` |
| Plugin import | `import { Badge } from "@/components/ui/badge";` Standalone plugins in this repository import `@omnyo/shared-ui/badge` like the app. A plugin built outside this repository installs [`badge.json`](../../../packages/plugin-registry/r/badge.json) (needs `class-variance-authority`) |
| Source | [`badge.tsx`](../../../packages/shared-ui/src/components/ui/badge.tsx) |
| Catalog | Components → Badge (`components--badge--overview`), example [`badge.tsx`](../../../apps/app/.ladle/catalog/examples/badge.tsx), page [`badge.stories.tsx`](../../../apps/app/src/components/ui/badge.stories.tsx) |
| Tests | None of its own. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

A small rounded tag with one short word or name in it: fork, child, Official, a branch, a repository, a version. It never changes while you look at it and you cannot press it. On 17 December 2026 it is imported by 14 files outside `shared-ui`, tests and stories.

## Use it for

- A short tag next to a name: "fork", "child", "Official", "Beta", "Built in".
- A fixed value such as a repository (`omnyo/app`), a branch or a version.
- "Path not found" on an item that is broken (`destructive`).
- One tag on a screen that must stand out, such as "New" (`default`).

## Use something else when

| Situation | Use |
| --- | --- |
| A state such as Running, Failed, Didn't start, Offline | `StatusBadge` from [Status row](status-row.md). DESIGN.md: "A state with a colour is a `StatusBadge`, never a tinted `Badge`." |
| A glyph with a count and an explanation | `MetaChip` from [Status row](status-row.md) |
| A count after a section title | `SECTION_COUNT_CLASS` from [Section header](section-header.md) |
| A count or dot on a navigation item | `NavBadgeMark` from [Navigation strip](navigation-strip.md) |
| Something you can press | [Button](button.md) |
| A key or shortcut | [Keyboard hint](kbd.md) |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `Badge` | component (`span`) | The tag. |
| `BadgeProps` | type | `ComponentProps<"span">` plus `variant` and `size`. |
| `BadgeVariant` | type | `"default" \| "secondary" \| "destructive" \| "outline"` |

The `cva` recipe (`badgeVariants`) is not exported.

## Props

`Badge` renders a `span` and passes every native `span` prop (`title`, `aria-*`, `id`, event handlers) to it.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `variant` | `BadgeVariant` | `"default"` | Colours. Pass `outline` unless you have a reason not to; the default is the loudest one. |
| `size` | `"default" \| "sm"` | `"default"` | Side padding and height. |
| `children` | `ReactNode` | none | Wrapped in an inner `span` that cuts to one line with an ellipsis. |
| `title` | `string` | none | Native tooltip. Pass the full text whenever the label can be cut. |
| `className` | `string` | none | Merged last. Use it for width (`max-w-40`, `shrink-0`), not for colour or type size. |

`Badge` also sets `data-type-scale="chrome"` on the outer `span`.

## Variants and sizes

Type is `text-xs`: 12 px on a 16 px line, 14 px on a 20 px line on a phone (viewport up to 767 px with a coarse pointer). In the iOS app `text-xs` grows with the system text size up to 1.35 times (the chrome scale) wherever it is used; `data-type-scale="chrome"` adds nothing for `text-xs`, but holds any `text-sm` put inside the badge to the same scale. A tablet uses the fine-pointer size. Radius is always full (`rounded-full`). The border is 1 px in every variant.

| Size | Padding | Height, fine pointer | Height, phone |
| --- | --- | --- | --- |
| `default` | 8 px sides, 2 px top and bottom | 22 px | 26 px |
| `sm` | 6 px sides, none top and bottom | 18 px | 22 px |

| Variant | Fill | Text | Border | Use |
| --- | --- | --- | --- | --- |
| `outline` | `bg-background` | `text-foreground` | `border-border` | The usual tag next to a name. |
| `secondary` | `bg-secondary` (ink 8 % on canvas, 13 % in dark) | `text-secondary-foreground` | transparent | A filled tag inside a menu or a dense list. |
| `destructive` | `bg-destructive` | `text-destructive-foreground` | transparent | Something is wrong with this item. |
| `default` | `bg-foreground` | `text-background` | transparent | The one tag that must stand out, at most once on a screen. |

The catalog's guidance: "Use outline unless you have a reason not to. Use default at most once on a screen." and "Use sm beside small text, such as in a header or a menu row."

## States

`Badge` has no hover, focus, pressed, disabled or selected state. When a caller wraps it in a `Link`, as `MachineSettingsView.tsx:715` does, the link owns focus and hover.

| Case | Behaviour |
| --- | --- |
| Long label | Never wider than its container (`max-w-full`); the label ends in an ellipsis. Set `max-w-40` (160 px) or similar to cut it earlier, and pass `title`. |
| Glyph | Put the glyph and text in one `span` with `flex items-center gap-1` inside the badge, glyph `size-3` (12 px) and `aria-hidden`, as the catalog example does. |

## Keyboard and screen readers

A `Badge` is plain text. It is not in the tab order, has no role, and is read as part of the surrounding text. If the label is cut, pass `title`; a screen reader still reads the whole text because the ellipsis is only visual. If the meaning is not clear from the word alone, add it to the label ("Official plugin") or to an `aria-label` on the parent.

## Touch and phones

- The text grows from 12 px to 14 px on a phone, so the badge grows from 22 px to 26 px (`sm`: 18 px to 22 px). Leave room in tight rows.
- Nothing to tap. Never make a badge the only target of a tap; wrap it in a [Button](button.md) or link with its own hit area if it must open something.
- The mobile app (`apps/mobile`) cannot use this component.

## Rules

- Do pass `variant="outline"` for an ordinary tag.
- Do use `size="sm"` beside small text, such as a header or a menu row.
- Do pass `title` when you set a `max-w-*` that can cut the label.
- Do keep the word short: one word or a name.
- Don't tint a `Badge` (`bg-success/10`, `border-attention/50`, `text-warning-text`) to show a state; use `StatusBadge`.
- Don't change the type size or text colour with `className` (`text-2xs`, `text-muted-foreground`); DESIGN.md says "Badge … stays quiet and shortens itself".
- Don't use `default` more than once on a screen.
- Don't use a `Badge` for a count; see [Section header](section-header.md) and [Navigation strip](navigation-strip.md).

## Tokens it uses

`bg-foreground`, `text-background`, `bg-secondary`, `text-secondary-foreground`, `bg-destructive`, `text-destructive-foreground`, `bg-background`, `text-foreground`, `border-border`, `rounded-full`, `text-xs`. See [Color](../foundations/color.md) and [Type](../foundations/type.md).

## Hand-written versions to replace

Family: [`label-chips`](../migration/label-chips.md) (`SettingsBadge`, `TurnGitPill`, the new-chat chips and the State Machines `Pill` and `Chip`). `TurnGitPill` already uses `Badge` (`TurnGitPill.tsx:285`, `:290`); only its `className` overrides move, see below. Two shapes recur.

**`SettingsBadge` clones.** Regex: `rounded-sm border border-border bg-muted/40 px-1\.5 py-0\.5 text-2xs` (4 matches in `apps/app/src`, `plugins` and `standalone-plugins` on 17 December 2026).

| Site | What it is | Move to |
| --- | --- | --- |
| `apps/app/src/components/ui/settings-section.tsx:127` | `SettingsBadge`, exported, used in the Providers, Machines, Browser, Projects and Keyboard settings sections, `ProjectDetailSettingsView`, `MachineSettingsView` and by `labelBadge` (`:169`) | `Badge variant="outline" size="sm"` for "Default", "Desktop", "Custom", "this machine"; `StatusBadge` for states such as "away", "offline", "needs setup" (`MachinesSettingsSection.tsx:943`, `ProjectsSettingsSection.tsx:233`, `:234`) |
| `apps/app/src/components/pickers/MachinePicker.tsx:49` | `MACHINE_BADGE_CLASS_NAME` | `Badge` |
| `plugins/account-pool/AccountListRow.tsx:20` | Local `SettingsBadge` | `Badge` |
| `plugins/storage-retention/app.tsx:1867` | `Pill` (`:1857`) | `Badge` |

**Rounded pills on `bg-state-hover`.** Regex: `rounded-full bg-state-hover px-(1\.5|2) [^"`]*text-(2xs|xs)|h-[45][^"`]*rounded-full bg-state-hover` (12 matches). Labels move to `Badge`; counts in that list (`NotificationCenter.tsx:401`, `prompt-stack-header.tsx:55`, `ArchivedThreadsSettingsSection.tsx:346`) belong to [`count-badges`](../migration/count-badges.md).

| Site | What it is | Move to |
| --- | --- | --- |
| `plugins/provider-usage/settings.tsx:42` | Local `SettingsBadge`, `h-5 rounded-full bg-state-hover` | `Badge variant="secondary"` |
| `plugins/provider-usage/app.tsx:437` | Plan name chip | `Badge size="sm"` |
| `plugins/memory/app.tsx:64` | Scope chip with a glyph | `Badge` or `MetaChip` |
| `plugins/automations/workflow-panel.tsx:160` | `IntakeTag` | `Badge` |
| `plugins/tasks/views/embed/index.tsx:287` | Chip in the task embed header | `Badge` |
| `apps/app/src/components/layout/PaneScopeChip.tsx:28` | `rounded-sm bg-state-hover text-[10px]` scope chip (found by reading; the regex does not match it) | `Badge size="sm"` |
| `plugins/automations/workflow-setup.tsx:490` | Optional `tag` after a step title, `text-2xs` | `Badge size="sm"` |
| `plugins/tasks/views/board/index.tsx:76` | `CardMeta`: glyph, count, `title` and `sr-only` description | `MetaChip`, see [Status row](status-row.md) |
| `standalone-plugins/pursue/app.tsx:140` | Iteration count (`3/10`) inside the goal button | [`count-badges`](../migration/count-badges.md) |
| `plugins/git/PullRequestCard.tsx:198` | Pull-request state word with a `bg-current` dot and a tone colour | Ask first: a pull-request state with its own dot. [Status row](status-row.md) leaves pull-request dots (`lib/pull-request-display.ts`) alone |

**Other chips.**

| Site | What it is | Move to |
| --- | --- | --- |
| `standalone-plugins/state-machines/src/ui/primitives.tsx:44` | `Chip` (`stm-chip`) | `Badge`, or `StatusBadge` when it carries a state |
| `standalone-plugins/workdesk/views.tsx:255` | `Chip` (`wd-chip`) | `Badge` |
| `apps/app/src/components/onboarding/OnboardingViews.tsx:1314` | Bordered `text-2xs` tag | `Badge variant="outline" size="sm"` |
| `apps/app/src/components/onboarding/OnboardingStage.tsx:324` | Recessed `tabular-nums` chip | `Badge`, or `count-badges` if it is a count |

**Tinted `Badge` calls** that show a state and move to `StatusBadge`: `apps/app/src/views/MachineSettingsView.tsx:715` ("N to fix", attention tint), `standalone-plugins/canvas/components/item-share.tsx:612` (`TONE_BADGE_CLASS`, five tints).

**`Badge` calls that restyle type or colour** with `className` (leave the component, drop the override; DESIGN.md gives type size and colour to the component, so use `size="sm"` where the badge sits beside small text instead of `text-2xs`): `MarketplacesSettingsSection.tsx:275`, `PluginOfficialBadge.tsx:5`, `ThreadDetailHeader.tsx:480` (`text-2xs`); `PluginSlotMount.tsx:101`, `TurnGitPill.tsx:290`, `ModelPickerMatrix.tsx:596` (muted or subtle text); `TurnGitPill.tsx:285` (`text-warning-text`, a state).

## Example

```tsx
import { Badge } from "@omnyo/shared-ui/badge";
import { Icon } from "@omnyo/shared-ui/icon";

export function ThreadTitle() {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="min-w-0 truncate text-sm font-medium text-foreground">
        Fix the relay reconnect
      </span>
      <Badge variant="outline" className="shrink-0">
        <span className="flex items-center gap-1">
          <Icon name="Fork" aria-hidden="true" className="size-3" />
          fork
        </span>
      </Badge>
      <Badge
        variant="outline"
        className="max-w-40"
        title="feat/relay-reconnect-backoff"
      >
        feat/relay-reconnect-backoff
      </Badge>
    </div>
  );
}
```

The catalog's example leaves `title` off the cut branch name (`examples/badge.tsx:16`). This one passes it, as the catalog's Long content section asks.

## Open questions

- The default `variant` is `default`, the loudest one (`badge.tsx:23`), while the catalog says to use `outline` unless you have a reason and `default` at most once on a screen. **Until decided:** always pass `variant`; pass `outline` for an ordinary tag and never rely on the default.
- `destructive` is a red fill that names a problem ("Path not found", its one caller at `ProjectDetailSettingsView.tsx:138`, and the catalog's Variants section), while DESIGN.md says "A state with a colour is a `StatusBadge`". **Until decided:** keep `destructive` only for a lasting fault in the item itself, such as a missing path; anything that has a [status tone](../foundations/status-tones.md) (Running, Failed, Offline, needs setup) is a `StatusBadge`.
- `Badge` has no `data-slot` and no forced-colours rule in `theme.css:1848-1908`, so with fills dropped the four variants look the same and `default` no longer stands out. **Until decided:** make the word carry the meaning on its own ("Path not found", "New"), never the variant's colour.
