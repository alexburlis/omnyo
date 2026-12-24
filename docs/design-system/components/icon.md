# Icon

Draw a glyph at the interface weight.

For an operating system, use `MachinePlatformIcon` from [`machine-platform-icon`](../../../packages/shared-ui/src/components/ui/machine-platform-icon.tsx). Its mark inherits the surrounding text colour. `PLATFORM_LABELS` supplies the visible label. `PlatformMark` renders the path inside a custom SVG and uses `AppleMark` for macOS.

| | |
| --- | --- |
| Family | Media |
| Modules | `icon` |
| App import | `import { Icon, ICON_NAMES, isBuiltinIconName, preloadExtendedIcons, type IconName, type IconProps, type BuiltinIconName } from "@omnyo/shared-ui/icon";` |
| Plugin import | `import { Icon, type IconName, type IconProps } from "@/components/ui/icon";` Bundled plugins that import it map this path in their `tsconfig.json` to the plugin flavor [`flavors/components/ui/icon.tsx`](../../../packages/plugin-registry/flavors/components/ui/icon.tsx), which exports only `Icon`, `IconName` and `IconProps`; at run time `Icon` is the host's own (`experimental_Icon`, [`plugin-sdk-app-impl.tsx`](../../../apps/app/src/lib/plugin-sdk-app-impl.tsx)). Standalone plugins install [`packages/plugin-registry/r/icon.json`](../../../packages/plugin-registry/r/icon.json), the same flavor. `ICON_NAMES`, `isBuiltinIconName` and `preloadExtendedIcons` are app only. |
| Source | [`icon.tsx`](../../../packages/shared-ui/src/components/ui/icon.tsx), glyph names in [`icon-registry.ts`](../../../packages/shared-ui/src/components/ui/icon-registry.ts), lazy artwork in [`icon-extended.tsx`](../../../packages/shared-ui/src/components/ui/icon-extended.tsx) (both described in [modules](../modules.md)) |
| Catalog | Components → Icon (`components--icon--overview`), example [`icon.tsx`](../../../apps/app/.ladle/catalog/examples/icon.tsx), page [`icon.stories.tsx`](../../../apps/app/src/components/ui/icon.stories.tsx) |
| Tests | [`icon.test.tsx`](../../../apps/app/src/components/ui/icon.test.tsx) (core and extended split, name list), [`icon-root.test.tsx`](../../../apps/app/src/components/ui/icon-root.test.tsx) (one `data-icon-root` per icon, no `[&_svg]` selectors) |

## Navigation icons

Use [`NAVIGATION_ICONS`](../../../packages/shared-ui/src/components/ui/navigation-icons.ts) for the [navigation strip](navigation-strip.md#destination-icons), pinned tools and panel headers. The **Components → Icon** page renders every destination at 20 px in the current palette. The Skills book is a built-in glyph so it can render before the plugin starts. Use the same role for Find skills and the Skills library.

## Use it for

- Any glyph in the interface, picked by name from `ICON_NAMES` in the live catalog.
- A glyph inside a `Button`, next to its label or alone. The button sizes it.
- A small mark beside text, such as a branch or a clock.
- A spinner: `name="Spinner"` (or `"Loading"`, the same artwork) with `animate-spin`.
- A plugin's own glyph after the plugin registers it (`app.experimental_icons.register`) or declares it in its manifest (`omnyo.branding.experimental_icons`, used as `"<pluginId>/<name>"`).

## Use something else when

| You want | Use |
| --- | --- |
| A plugin's icon that may be a glyph name, an image or a tinted image | [Avatar](avatar.md), `PluginBrandIcon` |
| A person's picture or initials | [Avatar](avatar.md) |
| A state mark (running, waiting, needs you, failed, done) | [Status row](status-row.md), `StatusDot` |
| A confirmation that a task finished | [Success check](success-check.md) |
| A logo, photo or picture | a plain `img` |
| An icon-only control | [Button](button.md) `size="icon-xs"` or `"icon-sm"` with an `aria-label`, and an `Icon` inside |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `Icon` | component | Draws a glyph by name. |
| `IconProps` | interface | `name`, `fallback`, `className`, `style`, `aria-hidden`, `aria-label`. |
| `IconName` | type | `string`. Any name is accepted at compile time. |
| `BuiltinIconName` | type | The union of core and extended names. |
| `ICON_NAMES` | `readonly BuiltinIconName[]` | Every built-in name, core first, then extended. The catalog's Find an icon grid lists them. |
| `isBuiltinIconName(name)` | function | Type guard: `true` when `name` is in `ICON_NAMES`. |
| `preloadExtendedIcons()` | function | Loads the extended artwork chunk. Resolves at once when it is already loaded; a failed load can be retried. `Icon` calls it by itself. |

## Props

`Icon` takes only these props. No other attribute passes through: no `title`, `id`, `onClick` or `data-*`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `name` | `string` | required | The glyph. See [Resolution](#resolution). |
| `fallback` | `string` | `"Zap"` | Drawn when `name` resolves to nothing. |
| `className` | `string` | none | Size (`size-*`), colour (`text-*`), placement, rotation, `animate-spin`. Merged with `cn`. |
| `style` | `CSSProperties` | none | Inline style on the root element. |
| `aria-hidden` | `boolean \| "true" \| "false"` | none | Hides the glyph from screen readers. Pass it whenever text names the thing. |
| `aria-label` | `string` | none | Names the glyph. A registered or plugin asset icon also gets `role="img"`; a built-in `svg` gets only the label. |

### Resolution

From [`icon.tsx`](../../../packages/shared-ui/src/components/ui/icon.tsx) lines 310–389:

1. `name` counts as found when it is a registered app icon (`setAppIcons`, filled by plugin registrations), a plugin asset icon (`setPluginAssetIcons`, keys `"<pluginId>/<name>"`) or a built-in name.
2. A found name draws, in this order: the registered component, else the asset, else the built-in. A registration therefore shadows a built-in of the same name.
3. Otherwise `fallback` goes through the same lookup. If that finds nothing either, `Zap` draws.
4. A registered component that throws draws `Zap` (error boundary). A registered component that renders an `Icon` of its own name gets the built-in of that name instead of recursing, or `Zap` when there is no built-in of that name.
5. An extended name whose artwork has not loaded calls `preloadExtendedIcons()` itself; a failed load is swallowed and retried on the next render.

### What it renders

| Source | Element | Default size | Marks |
| --- | --- | --- | --- |
| Built-in, core | `svg` from `@hugeicons/react`, `width`/`height` 24, `viewBox` 0 0 24 24, `fill="none"`, `color="currentColor"` | 24 px | `data-icon={name}`, `data-icon-root` |
| Built-in, extended, artwork not loaded yet | the same empty `svg` | 24 px | adds `data-icon-pending`; fills in when the chunk loads |
| Registered component | `span.inline-flex.size-6.shrink-0` around the component (`className="size-full"`) | 24 px | `data-icon`, `data-icon-root`, `role="img"` with a label |
| Plugin asset | `span.inline-block.size-6.shrink-0`, `background-color: currentColor` masked by the asset URL (`mask-size: contain`, centred) | 24 px | `data-icon`, `data-icon-root`, `data-plugin-icon-asset={url}`, `role="img"` with a label |

Exactly one element per icon carries `data-icon-root`, so `[data-icon-root]` selects the icon whatever its source (`icon-root.test.tsx`).

## Variants and sizes

`Icon` has no variants and does not change on touch. Size comes from a class or from the control around it.

| Size | px | Where | Set by |
| --- | --- | --- | --- |
| `size-3` | 12 | Meta glyphs in a line of `text-xs`, such as the clock in `WorkflowRunSummary` and the glyph in `WorkflowStatusPill` | you |
| `size-3.5` | 14 | Beside small text; inside `Button` sizes `xs` and `icon-xs` | you, or `Button` (`[&_[data-icon-root]]:size-3.5`) |
| `size-4` | 16 | Inside every other `Button` size | `Button` (`[&_[data-icon-root]]:size-4`, [`button.tsx`](../../../packages/shared-ui/src/components/ui/button.tsx) line 10) |
| `size-5` | 20 | Empty states; the phone size of the coarse-pointer classes | you |
| no class | 24 | The default of every source | `Icon` |

Phone sizes come from the coarse-pointer classes in [`coarse-pointer-sizing.ts`](../../../packages/shared-ui/src/components/ui/coarse-pointer-sizing.ts), not from `Icon`:

| Class | Fine pointer | Phone (`max-md` and coarse pointer) |
| --- | --- | --- |
| `COARSE_POINTER_ICON_SIZE_CLASS` | 16 px | 20 px |
| `COARSE_POINTER_ICON_SIZE_SHRINK_CLASS` | 16 px, `shrink-0` | 20 px |
| `COARSE_POINTER_COMPACT_ICON_SIZE_CLASS` | 14 px | 20 px |
| `COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS` | 14 px, `shrink-0` | 20 px |

Weight: every `path`, `circle`, `ellipse`, `line`, `polyline`, `polygon` and `rect` under `[data-icon-root]` gets `stroke-width: var(--icon-stroke-width)` (1.3) and `vector-effect: non-scaling-stroke` ([`theme.css`](../../../apps/app/src/components/ui/theme.css) lines 1944–1948, `@layer base`). The stroke is 1.3 screen px at every size, in light and dark. A hand-drawn `svg` that must match uses the class `omnyo-icon-stroke` (lines 1940–1942).

Colour: `currentColor`. Set it with a text colour on the icon or a parent: `text-muted-foreground`, `text-subtle-foreground`, `text-destructive-text`, `text-success-foreground`, `text-timeline-accent`. Opacity modifiers are allowed on icons (they need 3:1, not text contrast; [DESIGN.md](../../../DESIGN.md) "Chat pane").

## States

| State | Looks like | Driven by |
| --- | --- | --- |
| Rest | The glyph in `currentColor` | — |
| Loading artwork | An empty box of the same size, then the glyph; nothing shifts | Extended names until `icon-extended` loads |
| Unknown name | `fallback`, else `Zap`. No warning, no test catches it | `name` |
| Broken registered icon | `Zap` | error boundary |
| Hover, pressed, focus, selected, disabled | None of its own. It takes the colour its control sets | the parent |
| Spinning | `animate-spin`, which keeps running under Reduce Motion | `className` |
| Forced colours | `currentColor` follows the system text colour | — |

## Keyboard and screen readers

`Icon` is never focusable and has no keys.

| The icon is | Do this |
| --- | --- |
| Beside a text label | `aria-hidden="true"` on the `Icon`. The label is the name. |
| The only thing in a button | `aria-label` on the `Button`, `aria-hidden="true"` on the `Icon`. |
| On its own, and it means something | `aria-label` on the `Icon`. |

Pass one of the two. With neither, nothing marks the glyph as decorative.

## Touch and phones

No change of its own. Inside a `Button` it stays 16 px (14 px in `xs` and `icon-xs`) while the button grows. Use a coarse-pointer class from the table above where a glyph must grow to 20 px on a phone.

## Rules

- Do pick the name from `ICON_NAMES`. Check the spelling against the catalog page; an unknown name draws `Zap` silently.
- Do set size with one `size-*` class and colour with a text colour.
- Do style icons inside a component with `[&_[data-icon-root]]:…`, never `[&_svg]` or `[&>svg]`. A registered or asset icon is a `span`, so an `svg` selector misses it (`icon-root.test.tsx` fails on structural `svg` selectors in `apps/app/src`, `apps/web/src` and `packages/shared-ui/src`).
- Do rotate a disclosure chevron (`ChevronDown` with `-rotate-90` and `DISCLOSURE_CHEVRON_TRANSITION`); never swap two icons.
- Don't import `@hugeicons/*` or another icon set in app or plugin code. Need a new glyph: add it to `CORE_ICON_MAP` in `icon.tsx` (loaded at boot) or to `EXTENDED_ICON_NAMES` in `icon-registry.ts` and `EXTENDED_ICON_MAP` in `icon-extended.tsx` (loaded later); `icon.test.tsx` keeps the two lists equal. A plugin registers its own with `app.experimental_icons.register({ name, component })`.
- Don't change the stroke width per icon, or draw a glyph `svg` by hand.
- Don't add `motion-reduce:animate-none` to a spinner.
- Don't look for `title`, `id` or `data-*` on `Icon`: `IconProps` takes only `name`, `fallback`, `className`, `style`, `aria-hidden` and `aria-label` (`icon.tsx:278-285`). Put an id or data attribute on the element around it, and explain a glyph with `MetaChip`'s `description` or a [Tooltip](tooltip.md) on its control.
- `className` may change size, colour, margin, `shrink-0`, rotation and `animate-spin`. It may not change stroke width or fill.

## Tokens it uses

| Token | Utility | Use |
| --- | --- | --- |
| `--icon-stroke-width` | none (CSS rule on `[data-icon-root]`, and the `omnyo-icon-stroke` class) | 1.3 stroke at every size. Defined once in `theme.css` (line 1138); light and dark share it. |
| text colour tokens (`--muted-foreground`, `--subtle-foreground`, `--destructive-text`, `--success-foreground`, `--timeline-accent`, …) | `text-*` | Glyph colour through `currentColor`. See [Color](../foundations/color.md). |

## Hand-written versions to replace

Family: `icons` (new slug). Playbook: [migration/icons.md](../migration/icons.md).

| Variant | How to recognise it | Sites |
| --- | --- | --- |
| Raw Hugeicons | `import { HugeiconsIcon } from "@hugeicons/react"` and `<HugeiconsIcon icon={…Icon}` outside `packages/shared-ui` | 28 renders in 8 files: `plugins/docs/app.tsx` (14, from line 1374), `plugins/tasks/views/activity/task-activity.tsx` (5, from line 150), `plugins/secrets/app.tsx` (177, 216), `plugins/tasks/editor/tasks-editor.tsx` (578, 636), `plugins/plugin-api-docs/src/product-map.tsx` (208, 1272), `plugins/plugin-api-docs/src/surface-card.tsx:136`, `plugins/tasks/views/work/icons.tsx:52`, `plugins/theme-preview/theme-picker.tsx:138` |
| Hand-drawn glyph `svg` that duplicates a name in `ICON_NAMES` (close, chevron, check, play, refresh, file, code) | `<svg viewBox="0 0 24 24" … stroke="currentColor">` or `viewBox="0 0 16 16"` in a small function such as `SaveIcon`, `Chevron`, `SelectChevron` | 18 in 7 files: `plugins/monaco-editor/components/FileToolbar.tsx` (246, 260, 277, 291, 304, 362), `plugins/monaco-editor/components/FileTreePanel.tsx` (190, 454), `standalone-plugins/project-actions/bar-view.tsx` (13, 104, 357), `plugins/account-usage/components/glyphs.tsx` (3, 22, 54, 84), `standalone-plugins/sentry/src/ui/issue-card.tsx:98`, `standalone-plugins/chime/app.tsx:167`, `standalone-plugins/stats/app.tsx:390` |
| Icons sized or coloured by an `svg` selector in a plugin stylesheet | `.x svg {` in `*.css` | 46 rules in 12 files, most in `standalone-plugins/state-machines/src/styles/*.css`, also `stats/app.css`, `workdesk/app.css`, `sentry/src/ui/style.css`, `canvas/app.css`, `plugins/storage-retention/src/worktrees/style.css` |
| Phone icon size written out | `size-3.5 max-md:pointer-coarse:size-5` on an `Icon` | 2: `apps/app/src/components/sidebar/SidebarUpdatesBadge.tsx` (62, 211). Use `COARSE_POINTER_COMPACT_ICON_SIZE_CLASS`. |

Name map for the raw Hugeicons: `Cancel01Icon` → `X`, `Search01Icon` → `Search`, `File01Icon` → `FileText`, `Folder01Icon` → `Folder`, `FolderAddIcon` → `FolderPlus`, `PlusSignIcon` → `Plus`, `AlertCircleIcon` → `AlertCircle`, `ArrowUpRight01Icon` → `ArrowUpRight`, `ArrowUp02Icon` → `ArrowUp`, `AttachmentIcon` → `Paperclip`, `ViewIcon` → `Eye`, `Loading03Icon` → `Spinner`. Glyphs with no name (`HtmlFile01Icon`, `FileAddIcon`, `Moon02Icon`, `Sun03Icon`, `Heading02Icon` and other editor glyphs) need a new name or a plugin registration first.

Leave alone: brand marks and logos (`GithubFaviconIcon`, `OnboardingMark`, `IosPlatformIcon`, the Stats masthead mark), meters and rings (`ThreadContextWindowIndicator`, the account-usage ring, the chat-notices countdown ring, the chat-topics peek ring), charts and graphs, the app's `disclosure.tsx` chevron (it already uses `omnyo-icon-stroke` and `data-icon-root`), artwork a plugin registers through `app.experimental_icons.register` (Skill Discovery, Glance, Storage Retention, Push Notifications), and status marks drawn by hand (`standalone-plugins/chat-topics/components/row-rail.tsx:164`, the Tasks status and priority glyphs), which belong to [Status row](status-row.md).

## Example

```tsx
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";

export function PinButton() {
  return (
    <Button variant="ghost" size="icon" aria-label="Pin chat">
      <Icon name="Pin" aria-hidden="true" />
    </Button>
  );
}
```

## Open questions

- A built-in `svg` with `aria-label` gets no `role="img"` (`icon.tsx:440-448`), while registered and asset icons do (`:366`, `:421`); the catalog says a labelled icon "becomes an image with that name". **Until decided:** name the control, not the icon: put `aria-label` on the button or link and `aria-hidden="true"` on the `Icon`; where an icon stands alone with meaning, use `MetaChip` with a `description`.
- `icon-root.test.tsx` scans only `apps/app/src`, `apps/web/src` and `packages/shared-ui/src` (lines 28-30), so the `svg` selector rules in plugin stylesheets are not guarded. **Until decided:** when you touch a plugin stylesheet, follow [CSS `svg` rule](../migration/icons.md#css-svg-rule) and search it for `svg` yourself before you finish.
