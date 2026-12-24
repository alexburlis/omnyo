# Card

Group related content on a raised, sunken or clickable surface.

| | |
| --- | --- |
| Family | Panels |
| Modules | `card`, `layout` |
| App import | `import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@omnyo/shared-ui/card";` |
| Plugin import | `import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";` Standalone plugins install [`card.json`](../../../packages/plugin-registry/r/card.json) (pulls in `focus-ring`, `motion`, `utils`, `@radix-ui/react-slot` and `class-variance-authority`). The standalone plugins in this repo import `@omnyo/shared-ui/card` like the app. |
| Source | [`card.tsx`](../../../packages/shared-ui/src/components/ui/card.tsx). The hover lift is `.omnyo-card-lift` in [`app.css`](../../../apps/app/src/app.css). |
| Catalog | Components → Card (`components--card--overview`), example [`card.tsx`](../../../apps/app/.ladle/catalog/examples/card.tsx), page [`card.stories.tsx`](../../../apps/app/src/components/ui/card.stories.tsx) |
| Tests | No unit test of its own. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

A 16 px rounded box with four looks: raised (`default`), sunken (`recessed`), clickable (`interactive`) and outlined (`flat`). Header, content and footer are optional parts with matching 20 px padding. DESIGN.md: "Raised, sunken and clickable groups: Card with variant default, recessed, interactive or flat."

## Group content

Use `Stack` for vertical groups and `Inline` for horizontal groups. Import both
from `@omnyo/shared-ui/layout` or the plugin's `@/components/ui/layout`.
Both accept `LayoutProps` and default to a `div`. Use `asChild` with a single
element to keep a section, header or footer in the document.

```tsx
<Stack asChild gap="row" inset="section" before="control">
  <section>
    <h2>Projects</h2>
    <Inline gap="tight">{actions}</Inline>
  </section>
</Stack>
```

`gap` separates children, `inset` pads the inside and `before` sets the top margin.
Each takes a `Space` name from `none`, `tight`, `control`, `row`, `section`, `card` or
`panel`. The default gap is `control`. Inset and margin have no default.

## Use it for

- A group of related content that stands on its own, such as a setting with its controls or a server with its status (`apps/app/src/components/settings/MachinesSettingsSection.tsx:645`).
- A whole tile that opens something, such as a template or a plugin: `variant="interactive"` with `asChild` around a `button` or link.
- A quiet well inside a page: `variant="recessed"`.
- A bordered list container with no shadow: `variant="flat"` with `divide-y` (`MachinesSettingsSection.tsx:1508`).

## Use something else when

| Situation | Use |
| --- | --- |
| A row in a list, with a state and actions | [Status row](status-row.md) |
| A collection with search, filters and browse tiles that hold their own buttons | [Resource list](resource-list.md) (its browse card) |
| A message about a problem or a warning | [Notice](notice.md) |
| One of several options someone picks | [Question form](question-form.md) |
| A titled group that folds | [Section](section-header.md) |
| Something that floats above the page | [Popover](popover.md) or [Dialog](dialog.md) |
| A row in a composer stack | [Composer stack](prompt-stack-disclosure.md) |
| A titled group of settings rows in the app's Settings | `SettingsSection` in `apps/app/src/components/ui/settings-section.tsx` (app only, see [app parts](../app-parts.md)) |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `Card` | component (`forwardRef<HTMLDivElement>`) | The surface. Renders a `div`, or its only child with `asChild`. `displayName` `"Card"`. |
| `cardVariants` | function (`cva`) | Returns the surface classes for `{ variant }`. Use it to draw the card on an element you cannot wrap. |
| `CardProps` | interface | `HTMLAttributes<HTMLDivElement>` plus `variant` and `asChild`. |
| `CardHeader` | component (`forwardRef<HTMLDivElement>`) | Top block: `flex flex-col gap-1 p-5`. |
| `CardTitle` | component (`forwardRef<HTMLDivElement>`) | Title text. A `div`, not a heading. |
| `CardDescription` | component (`forwardRef<HTMLDivElement>`) | Secondary text under the title. |
| `CardContent` | component (`forwardRef<HTMLDivElement>`) | Body: `p-5 pt-0`. |
| `CardFooter` | component (`forwardRef<HTMLDivElement>`) | Bottom row for buttons: `flex items-center gap-2 p-5 pt-0`. |

## Props

### `Card`

Every `div` attribute passes through (`HTMLAttributes<HTMLDivElement>`). With `asChild`, the props and classes go to the child through Radix `Slot`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `variant` | `"default" \| "recessed" \| "interactive" \| "flat" \| null` | `"default"` | Surface look, see below. |
| `asChild` | `boolean` | `false` | Draws the card on its only child, so an interactive card can be a `button` or `a`. |
| `className` | `string` | none | Merged last with `cn`, so it can override the radius or border. |

### `CardHeader`, `CardTitle`, `CardDescription`, `CardContent`, `CardFooter`

Each renders a `div` and passes every `div` attribute through. Each takes `className`, merged last. None has other props.

| Part | Classes | Type |
| --- | --- | --- |
| `CardHeader` | `flex flex-col gap-1 p-5` | none |
| `CardTitle` | `text-base font-semibold leading-snug tracking-tight text-foreground` | 15 px on a fine pointer, 16 px on a coarse pointer |
| `CardDescription` | `text-sm text-muted-foreground` | 13 px, 15 px on a phone |
| `CardContent` | `p-5 pt-0` | inherits |
| `CardFooter` | `flex items-center gap-2 p-5 pt-0` | inherits |

## Variants and sizes

Every variant: `rounded-2xl` (16 px), `text-card-foreground`. No size prop, and no change on a coarse pointer apart from type.

| `variant` | Fill | Border | Shadow | Extra |
| --- | --- | --- | --- | --- |
| `default` | `bg-card` | 1 px `border-border` | `shadow-card` | none |
| `recessed` | `bg-surface-recessed` | none | none | none |
| `interactive` | `bg-card` | 1 px `border-border`, `hover:border-input` | `shadow-card`, plus `--shadow-card-hover` on hover | `omnyo-card-lift` (sets `position: relative`) and `FOCUS_RING_CLASS` |
| `flat` | `bg-card` | 1 px `border-border` | none | none |

Spacing: header, content and footer each pad 20 px (`p-5`); content and footer drop their top padding so they sit under the header. Header gap 4 px, footer gap 8 px. Use any part without the others; pad a bare `Card` yourself (`p-4` in the step example).

Token values:

| Token | Light | Dark |
| --- | --- | --- |
| `--card` | `--canvas` | `--canvas` |
| `--card-foreground` | `--ink` | `--ink` |
| `--border` | ink 14% into canvas | ink 19.4% into canvas |
| `--input` (hover border) | ink 46% into canvas | ink 50% into canvas |
| `--surface-recessed` | ink 6% over transparent | ink 6% over transparent |
| `--shadow-card` | `0 1px 2px` ink 6%, `0 1px 1px -1px` ink 5% | `0 1px 2px` shadow colour 70%, inset 0.5 px ink 6% highlight |
| `--shadow-card-hover` | `0 8px 20px -6px` ink 16%, `0 2px 5px -2px` ink 10% | `0 12px 28px -10px` shadow colour, `0 3px 8px -3px` shadow colour 80%, inset 0.5 px ink 8% |

With `prefers-contrast: more`, `--border` and `--input` darken (light 32% and 55%, dark 42% and 60%).

## States

Only `interactive` has states.

| State | How it looks | What drives it |
| --- | --- | --- |
| Rest | Raised card | none |
| Hover | Border turns `--input` at once (no colour transition), the card rises 1 px (`translate: 0 -1px`) over 250 ms `--motion-ease-smooth`, and a `::after` layer fades in `--shadow-card-hover` over 250 ms `--motion-ease-standard`. Only on devices that hover. | `:hover` inside `@media (hover: hover)` |
| Pressed | The card drops back (`translate: none`) over 150 ms | `:active` |
| Focus | 2 px `outline-ring/80` outline, 2 px outside the card | `:focus-visible` (`FOCUS_RING_CLASS`) |
| Selected, disabled, read-only, busy, error, open | No styles. A `disabled` button child stays clickable-looking. | none |
| Reduced motion | No rise; the border and shadow still change | `prefers-reduced-motion: reduce` |
| Forced colours | The border becomes `CanvasText`, the focus ring `Highlight`. `recessed` has no border, so it does not show. | `theme.css` forced-colors block |

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | Moves to an interactive card made with `asChild` and shows the focus ring. A plain card is not a stop. |
| Return or Space | Presses a card that is a `button`. |
| Return | Follows a card that is a link. |

- A card has no role. `CardTitle` is a `div` with no `asChild` or `as` prop, so a title is never in the heading outline by itself. When the title must be a heading, put the heading inside it: `<CardTitle><h3>Preview server</h3></CardTitle>`. Tailwind's base styles make the `h3` inherit the title's size and weight.
- An interactive card's accessible name is all of its text. Keep it short, or set `aria-label` on the button or link.
- Never put a button inside an interactive card: that is a button inside a button.

## Touch and phones

- Cards keep their size on touch. Type grows: the title to 16 px on any coarse pointer and the description to 15 px on a phone.
- Hover styles need a hovering pointer: the lift and shadow sit in `@media (hover: hover)`, and Tailwind v4 wraps `hover:border-input` in the same query. Touch gets no hover look, so nothing sticks after a tap.

## Rules

Do:

- Use `asChild` for a clickable card, around a `<button type="button" className="text-left">` or an `<a className="block">`. A link is inline until you add `block`.
- Add `truncate` to `CardTitle` and `line-clamp-2` to `CardDescription` when cards in a grid must keep one height.
- Use `flat` with `divide-y divide-border` for a bordered list of rows.

Don't:

- Don't make an interactive card from a `div` with `tabIndex` and `onClick`.
- Don't nest a raised card inside another raised card. Use `recessed` or `flat` inside.
- Don't add `shadow-sm`, `shadow-md` or other shadows. The variant owns the shadow.
- Don't use a card for an error or warning. Use [Notice](notice.md).

`className` may set width, padding on a bare `Card`, `overflow-hidden`, `divide-y`, grid placement and text size of its content. It should not change the fill, border colour, shadow or radius. Card is 16 px everywhere, as DESIGN.md gives raised cards, so drop `rounded-xl` from `MachinesSettingsSection.tsx:648`, `:1510` and `:1557`. The Work board's 12 px cards are a part of their own in DESIGN.md (Navigation) and do not use `Card`.

## Tokens it uses

| Token | Utility | Used for |
| --- | --- | --- |
| `--card` | `bg-card` | Fill of `default`, `interactive`, `flat` |
| `--card-foreground` | `text-card-foreground` | Text |
| `--surface-recessed` | `bg-surface-recessed` | Fill of `recessed` |
| `--border` | `border-border` | Border |
| `--input` | `hover:border-input` | Interactive hover border |
| `--shadow-card` | `shadow-card` | Raised shadow |
| `--shadow-card-hover` | `.omnyo-card-lift::after` | Interactive hover shadow |
| `--ring` | `outline-ring/80` | Focus ring |
| `--foreground`, `--muted-foreground` | `text-foreground`, `text-muted-foreground` | Title, description |
| `--text-base`, `--text-sm` | `text-base`, `text-sm` | Title, description |
| `--motion-duration-base`, `--motion-duration-fast`, `--motion-ease-smooth`, `--motion-ease-standard` | `.omnyo-card-lift` | Hover and press motion |

Class tokens: `CARD_LIFT_CLASS` (`motion`), `FOCUS_RING_CLASS` (`focus-ring`). See [Elevation](../foundations/elevation.md), [Color](../foundations/color.md) and [Size and shape](../foundations/size-and-shape.md).

## Hand-written versions to replace

Family: [`cards`](../migration/cards.md). Recognise them by a class string with a large radius (`rounded-lg`, `rounded-xl` or `rounded-2xl`), a `border` and a `bg-card` or `bg-background` fill, often with `shadow-card` or `shadow-sm`, on a box that is not absolute, fixed or a text area. This regex finds them (121 matches in `.ts` and `.tsx` under `apps/app/src`, `plugins` and `standalone-plugins` on 17 December 2026: 44 in the app, 65 in plugins, 12 in standalone plugins; 100 use `bg-card`, 21 `bg-background`):

```
["'`](?![^"'`]*\b(?:absolute|fixed|resize-none)\b)(?![^"'`]*\bshadow-(?:md|lg|xl|2xl|lift)\b)(?=[^"'`]*(?<![\w:-])rounded-(?:2xl|xl|lg)(?![\w-]))(?=[^"'`]*(?<![\w:-])border(?![\w-]))(?=[^"'`]*(?<![\w:/-])bg-(?:card|background)(?![\w-]))
```

The most matches are in Team Chat (25), onboarding (17), Storage Retention (13), the app's thread view under `apps/app/src/components/thread` (10, 5 of them in `timeline`) and Automations (9).

| Site | Becomes |
| --- | --- |
| `apps/app/src/components/RouteErrorBoundary.tsx:70` | `Card` (drop `shadow-sm`) |
| `apps/app/src/components/AppErrorBoundary.tsx:51` | `Card` (`rounded-lg` becomes 16 px) |
| `apps/app/src/components/thread/timeline/TerminalOutputBlock.tsx:157` | `Card variant="flat" className="overflow-hidden"` |
| `apps/app/src/components/thread/timeline/ToolCallDetailBlock.tsx:133` | `Card variant="flat" className="overflow-hidden"` |
| `apps/app/src/components/settings/ArchivedThreadsSettingsSection.tsx:269` | `Card variant="flat" className="divide-y divide-border overflow-hidden"` |
| `apps/app/src/views/AuthCallbackView.tsx:34` | `Card variant="flat"` |
| `plugins/automations/workflow-setup.tsx:201` | `Card` (`rounded-xl` becomes 16 px) |
| `plugins/automations/workflow-panel.tsx:1104` | `Card asChild` around the `ul` |
| `plugins/provider-usage/settings.tsx:413` | `Card` |
| `plugins/team-chat/app/SlackImportView.tsx:1042` | `Card variant="flat"` |
| `standalone-plugins/state-machines/src/ui/screens/NewMachine.tsx:137` | `Card variant="flat"` |
| `standalone-plugins/glance/components/page.tsx:231` | `Card asChild variant="interactive"` (it already uses `hover:border-input`) |
| `standalone-plugins/leftover-processes/components/companion.tsx:47` | `Card asChild variant="interactive"` around the button |

Sunken wells with `bg-surface-recessed`, a large radius and padding are candidates for `variant="recessed"` (9 matches), for example `standalone-plugins/glance/components/loop.tsx:269` and `apps/app/src/components/settings/TeamSettingsPage.tsx:761`. Message bubbles such as `UserMessageBubble.tsx:7` match too; leave them.

Shared-ui itself repeats the card classes instead of calling `cardVariants`: `status-row.tsx:167`, `resource/row.tsx:422`, `resource/collection.tsx:350`, `resource/detail-shell.tsx:51`. A change to Card does not reach them, so change them in the same commit when you change Card's classes. `apps/app/src/components/ui/settings-section.tsx:53` is the app-only settings card.

## Example

```tsx
import { Button } from "@omnyo/shared-ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@omnyo/shared-ui/card";

export function PreviewServerCard({ onOpen }: { onOpen: () => void }) {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Preview server</CardTitle>
          <CardDescription>Starts when a chat first needs a page.</CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-muted-foreground">
          Runs on Mac Pro, on port 61424.
        </CardContent>
        <CardFooter>
          <Button variant="outline">Restart</Button>
        </CardFooter>
      </Card>
      <Card asChild variant="interactive">
        <button type="button" className="text-left" onClick={onOpen}>
          <CardHeader>
            <CardTitle>Release review</CardTitle>
            <CardDescription>Independent checks before anything ships.</CardDescription>
          </CardHeader>
        </button>
      </Card>
    </div>
  );
}
```

## Open questions

- `interactive` has no disabled look (`card.tsx:14`; the lift in `app.css:2120-2126` keys on `:hover` alone), so a `disabled` button child keeps the hover border and lift. **Until decided:** don't render a card that cannot be pressed as `interactive`; switch it to `variant="default"` and say why in its text while it is unavailable.
- `recessed` has no border (`card.tsx:13`), so with fills repainted it disappears in forced colours. **Until decided:** use `recessed` only inside a surface that draws its own edge (a `default` card or a panel), never as the only outline of a group.
- The hover lift is `.omnyo-card-lift` in `apps/app/src/app.css:2103-2157`, and `packages/plugin-registry/r/card.json` ships only `card.tsx`, so outside the app's stylesheet `interactive` gets its border and focus ring but no lift. **Until decided:** nothing to add for code that renders inside Omnyo; don't copy the lift CSS into a plugin stylesheet.
