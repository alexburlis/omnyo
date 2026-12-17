# Button

Let someone do something.

| | |
| --- | --- |
| Family | Actions |
| Modules | `button` |
| App import | `import { Button, buttonVariants, type ButtonProps } from "@omnyo/shared-ui/button";` |
| Plugin import | `import { Button } from "@/components/ui/button";` Forkable plugins (`scripts/forkable-plugins.json`) must use this path. In `connect` and `omnyo-account`, `@/*` points at the plugin's own folder, so import `@omnyo/shared-ui/button` there. Standalone plugins in this repository import `@omnyo/shared-ui/button` like the app. A plugin built outside this repository installs [`button.json`](../../../packages/plugin-registry/r/button.json) (pulls in `focus-ring`, `motion`, `utils`, `@radix-ui/react-slot` and `class-variance-authority`), then imports `@/components/ui/button`. See [Migration → Imports](../migration/README.md#imports). |
| Source | [`button.tsx`](../../../packages/shared-ui/src/components/ui/button.tsx) |
| Catalog | Components → Button (`components--button--overview`), example [`button.tsx`](../../../apps/app/.ladle/catalog/examples/button.tsx), page [`button.stories.tsx`](../../../apps/app/src/components/ui/button.stories.tsx). The catalog guide names this page the model for a control. |
| Tests | [`menu-metrics.test.ts`](../../../apps/app/src/components/ui/menu-metrics.test.ts) (every size's fine and coarse height, `font-normal` and `pointer-coarse:font-medium`), [`control-press-css.test.ts`](../../../apps/app/src/components/ui/control-press-css.test.ts) (press feedback compiles to a fine-pointer fill and a coarse-pointer scale), [`platform-behavior.test.tsx`](../../../apps/app/src/platform-behavior.test.tsx) (the `link` variant keeps the hand cursor on desktop). Lint: `omnyo/no-native-title-on-button` and `omnyo/no-native-title-with-aria-label` in [`scripts/oxlint-plugin.mjs`](../../../scripts/oxlint-plugin.mjs), on for `apps/app/src`. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

A native `button` (or its only child, with `asChild`) in seven variants and seven sizes. Every size grows on a touch screen, and press feedback changes from a darker fill with a mouse to a small shrink with a finger.

## Use it for

- An action that happens here, such as Save, Retry or Restart.
- Opening a dialog, menu or popover: put the Button inside the Radix trigger with `asChild`.
- A toggle: `variant="ghost"` with `aria-pressed`.
- An action inside a list row: `size="xs" variant="soft"` (Restart, Open, Cancel wait). Use `ghost` only for a tertiary action beside a soft one.
- An icon-only action: `size="icon-xs"` or `"icon-sm"` with an `aria-label`, usually inside a [Tooltip](tooltip.md).
- A link that must look like a button: `asChild` around an `<a>` or router `Link` (for example `apps/app/src/components/tools/PluginCapabilities.tsx:621`).

## Use something else when

| Situation | Use |
| --- | --- |
| Going to another page from a sentence | A link (`<a>` or router `Link`). `variant="link"` is for an action that reads like a link |
| Switching between two to five views | [Segmented control](segmented-control.md) |
| A setting that is on or off and applies at once | [Switch](switch.md) |
| Related options that stay on, side by side | [Toggle group](toggle-group.md) |
| Picking what a panel shows | [List row](list-row.md) |
| Switching between an app's top-level places | [Navigation strip](navigation-strip.md) |
| Copying text with confirmation in place | [Copy button](copy-button.md) |
| More actions on a row | `ResourceOverflowMenu` from [Resource list](resource-list.md), or a [Dropdown menu](dropdown-menu.md) |
| Confirming something that cannot be undone | [Confirmation](confirm-delete-dialog.md), which holds the destructive Button |
| A main action joined to a menu of alternatives | The app's `SplitButton` (`apps/app/src/components/ui/split-button.tsx`, app only; see [app parts](../app-parts.md)) |
| Send under a text area | The [Chat toolbar](../patterns/chat-toolbar.md) pattern |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `Button` | component (`forwardRef<HTMLButtonElement, ButtonProps>`) | The button. `displayName` is `"Button"`. |
| `buttonVariants` | `cva` function: `({ variant?, size?, className? }) => string` | The class list without the element. Used where a Button cannot be the element: `AlertDialogAction` and `AlertDialogCancel`, `pagination`, `calendar`, the app's `SplitButton`, `prompt-banner-actions` and `ThreadInboxReason`, and Glance's `card.tsx` and `dev-servers.tsx`. It does not run `cn`, so conflicting classes you pass are appended, not merged, and it does not set `data-link-cursor`. |
| `ButtonProps` | type | `Omit<ButtonHTMLAttributes<HTMLButtonElement>, "title"> & VariantProps<typeof buttonVariants> & { asChild?: boolean }` |

## Props

Every native `button` attribute passes through except `title`, which the type leaves out on purpose: give an icon button `aria-label` and a [Tooltip](tooltip.md) instead. With `asChild` the props land on your child through Radix `Slot` (`@radix-ui/react-slot` 1.3), which merges `className`, `style`, refs and event handlers.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `variant` | `"default" \| "destructive" \| "outline" \| "secondary" \| "soft" \| "ghost" \| "link"` | `"default"` | Fill, edge and text colour. See below. |
| `size` | `"default" \| "xs" \| "sm" \| "lg" \| "icon" \| "icon-sm" \| "icon-xs"` | `"default"` | Height, padding, text size and icon size. See below. |
| `asChild` | `boolean` | `false` | Render the only child (a link) with the button's classes instead of a `button`. |
| `type` | `"button" \| "submit" \| "reset"` | none, so the browser's `submit` | Not set by Button. Inside a `<form>` a Button without `type="button"` submits it. Leave it off with `asChild`. |
| `disabled` | `boolean` | | Dims to 50 %, drops the shadow and all pointer events. |
| `aria-pressed` | `boolean` | | On `ghost`: the toggled-on fill. |
| `aria-busy` | `boolean` | | No style. Pair it with `disabled` and a spinner, as in the example. |
| `aria-label` | `string` | | Required on icon-only sizes. |
| `className` | `string` | | Appended to the variant classes and merged with `cn` (tailwind-merge), so a conflicting utility you pass wins. See Rules for what it may change. |
| `ref` | `Ref<HTMLButtonElement>` | | Forwarded. |

Button also sets `data-link-cursor=""` on the `link` variant, which `apps/app/src/platform-behavior.css` reads to keep the hand cursor on desktop.

## Variants and sizes

Variants (light and dark values are on [Color](../foundations/color.md)):

| Variant | Rest | Hover | Pressed with a mouse | Use for |
| --- | --- | --- | --- | --- |
| `default` | `bg-control-primary`, `text-control-primary-foreground`, `shadow-control-primary` | `bg-control-primary-hover` | `--state-active` painted over the fill | The one main action on a surface. It is the only filled, high-contrast control there. |
| `destructive` | `bg-destructive`, `text-destructive-foreground`, `shadow-control` | `bg-destructive/90` | same | Confirming something that cannot be undone, in a [Confirmation](confirm-delete-dialog.md) |
| `outline` | 1 px `border-border`, `bg-surface-raised`, `text-foreground`, `shadow-control` | `border-input`, `bg-state-hover` | same | Another action of equal standing |
| `secondary` | `bg-secondary`, `text-secondary-foreground` | `bg-muted` | same | A filled action that is not the main one |
| `soft` | `bg-state-hover`, `text-foreground` | `bg-state-active` | same | An action inside a list row |
| `ghost` | No fill; text colour inherited | `bg-state-hover`, `text-foreground` | same | Cancel, toolbar icons, toggles |
| `link` | `text-primary`, no fill, `underline-offset-4` | underline | none | An action in a sentence |

Sizes. "Touch" means any coarse pointer, tablet or phone: Button uses `pointer-coarse:` without `max-md:`.

| Size | Mouse | Touch | Side padding, mouse → touch | Text | Icon | Where |
| --- | --- | --- | --- | --- | --- | --- |
| `lg` | 36 px high (`h-9`) | 40 px (`h-10`) | 20 → 32 px | `text-sm` | 16 px | Onboarding and empty pages |
| `default` | 28 px (`h-7`) | 36 px (`h-9`, plus 8 px top and bottom padding) | 12 → 16 px | `text-sm` | 16 px | Dialogs, forms and toolbars |
| `sm` | 24 px (`h-6`) | 32 px (`h-8`) | 10 → 12 px | `text-sm` | 16 px | Headers and dense panels |
| `xs` | 20 px (`h-5`) | 36 px (`h-9`) | 6 → 12 px, gap 4 px | `text-caption` | 14 px | Inside a list row |
| `icon` | 28 × 28 px | 36 × 36 px | none | none | 16 px | Toolbars beside `default` buttons |
| `icon-sm` | 24 × 24 px | 32 × 32 px | none | none | 16 px | Headers and dense panels |
| `icon-xs` | 20 × 20 px | 36 × 36 px | none | none | 14 px | Inside a row or beside a value |

Shared by every size:

- Radius 6 px (`rounded-md`, `--radius-md`). Gap between icon and label 8 px (4 px at `xs`).
- Weight 400 (`font-normal`) with a mouse, 500 (`pointer-coarse:font-medium`) on touch.
- `text-sm` is 13 px with a mouse and on a tablet, 15 px on a phone (coarse pointer under 768 px). `text-caption` is 11 px everywhere; the native iOS shell scales it with Dynamic Type.
- Any `Icon` inside (`[data-icon-root]`) is sized by the button, does not shrink and ignores pointer events.
- The label never wraps (`whitespace-nowrap`) and cannot be selected (`select-none`).

## States

| State | How it looks | Driven by |
| --- | --- | --- |
| Rest | The variant's fill | |
| Hover | The variant's hover fill. Only on devices that can hover: Tailwind v4 puts `hover:` inside `@media (hover: hover)` | `:hover` |
| Pressed, mouse | A `--state-active` layer painted over the fill as a background image, so every variant darkens the same way. Not on `link`, and not while `data-state="open"` | `:active` under `@media (pointer: fine)` (`CONTROL_PRESS_FEEDBACK`) |
| Pressed, touch | Scales to 0.97. Not on `link`, not while open, and not with reduced motion | `:active` under `@media (pointer: coarse)` and `motion-safe` |
| Focus | 2 px solid outline, 2 px outside the edge, in `ring` at 80 % | `:focus-visible` (`FOCUS_RING_CLASS`) |
| Toggled on | `bg-state-active`, `text-foreground`, also on hover. `ghost` only | `aria-pressed="true"` |
| Open | `bg-state-active`, `text-foreground`, no press feedback. `ghost` only | `data-state="open"`, which a Radix trigger sets on its `asChild` child |
| Disabled | 50 % opacity, no shadow, no pointer events | `disabled` |
| Busy | Nothing built in. Set `disabled` and `aria-busy`, show `<Icon name="Spinner" className="animate-spin" />` and change the label ("Saving") | your state |
| Selected, error, read-only | None. Use [List row](list-row.md), [Segmented control](segmented-control.md) or [Notice](notice.md) | |

Transitions (`CONTROL_PRESS_TRANSITION`): colours and outline over `--motion-duration-fast` (150 ms) on `--motion-ease-standard`; scale over `--motion-duration-base` (250 ms) on `--motion-ease-snappy`, which may overshoot by at most 1 %, and over 150 ms while held. With reduced motion `--motion-ease-snappy` becomes `--motion-ease-smooth`.

On the `soft`, `secondary` and `outline` fills, and on any hover, pressed or open fill, `theme.css` swaps `--muted-foreground` and `--subtle-foreground` for their on-fill tiers, so a muted label or icon keeps its contrast.

Forced colours: `--ring` becomes `Highlight` and `--border` becomes `CanvasText`; the system repaints fills.

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab, Shift+Tab | Moves to the button. The ring shows only for keyboard focus. |
| Return or Space | Presses it. With `asChild` on a link, only Return follows it. |
| Esc | Nothing. The dialog or popover around the button closes. |

- It is announced as a button, named by its text. An icon-only button needs `aria-label`; mark the `Icon` `aria-hidden="true"`.
- A toggle announces its state through `aria-pressed`. A menu trigger gets `aria-expanded` and `aria-haspopup` from the Radix trigger.
- Show a shortcut with [Keyboard hint](kbd.md) and put `aria-keyshortcuts` on the button.
- `aria-label` names an icon button; `title` is not allowed (see Props). A Tooltip on a `disabled` button never opens, because the button takes no pointer events.

## Touch and phones

- All sizes grow on any touch screen: `xs` and `icon-xs` jump from 20 px to 36 px, so they need room in a row.
- The weight steps up to 500 and a press shrinks the button to 97 % instead of darkening it.
- On a phone `text-sm` labels are 15 px.
- On desktop `platform-behavior.css` gives buttons the arrow cursor (the `link` variant keeps the hand) and turns off text selection in them.
- The mobile app (`apps/mobile`) cannot use it.

## Rules

- Do give each surface at most one `default` button.
- Do write `type="button"` on every Button that is not a form's submit button.
- Do pick the size by where the button sits (table above). Do not build a size with `className`.
- Do use `size="xs" variant="soft"` for row actions, and never bare text.
- Do name every icon-only button with `aria-label` and put the visible help in a [Tooltip](tooltip.md).
- Do let a long label truncate: give the Button `min-w-0` (and `flex-1` if it should take the room) and wrap the text in `<span className="truncate">`.
- `className` may place the button (`ml-auto`, `flex-1`, `w-full`, `shrink-0`, `min-w-0`, margins, `absolute` positioning) and fit it into its frame, such as `rounded-r-none` where two buttons join. Muting a ghost icon button with `text-muted-foreground` is the one colour change the catalog itself makes.
- `className` must not change height (`h-*`, `size-*`, `min-h-*`), padding, text size, weight, radius, fill, border colour, shadow, focus ring or hover and pressed styles. Add a missing size or variant to `button.tsx` and its catalog page instead.
- Don't use `title`, and don't put a Tooltip on a `disabled` button: say why it is disabled in text nearby.

## Tokens it uses

Colour: `control-primary`, `control-primary-foreground`, `control-primary-hover`, `destructive`, `destructive-foreground`, `border`, `input`, `surface-raised`, `foreground`, `secondary`, `secondary-foreground`, `muted`, `state-hover`, `state-active`, `primary`, `ring`. Shadow: `shadow-control-primary`, `shadow-control`. Shape: `--radius-md` (6 px). Type: `text-sm`, `text-caption`. Motion: `--motion-duration-fast`, `--motion-duration-base`, `--motion-ease-standard`, `--motion-ease-snappy` through `CONTROL_PRESS_TRANSITION` and `CONTROL_PRESS_FEEDBACK` from `motion`. Focus: `FOCUS_RING_CLASS` from `focus-ring`. See [Color](../foundations/color.md), [Elevation](../foundations/elevation.md), [Size and shape](../foundations/size-and-shape.md), [States](../foundations/states.md), [Motion](../foundations/motion.md), [Focus](../foundations/focus.md) and [Touch](../foundations/touch.md).

## Hand-written versions to replace

Counts are from 17 December 2026 and leave out tests and stories.

**Raw icon buttons.** Family [`icon-buttons`](../migration/icon-buttons.md). A raw `<button>` whose class has a square size (`size-4` to `size-10`, `h-7 w-8`) or `p-0.5`/`p-1`, `items-center justify-center`, a `hover:bg-state-hover`, and an `<Icon>` as its only child. Most draw their own focus (`focus-visible:ring-1 focus-visible:ring-ring`) or none, many add `title`, and few grow on touch. Regex on the class line: `"(?:[\w:-]+ )*(?:inline-flex|flex|grid) (?:[\w:\[\].-]+ )*size-(?:3\.5|4|5|6|6\.5|7|8|9|10)\b[^"]*(?:justify-center|place-items-center)`. The regex also matches icon wrappers: most of its 172 matching lines are `span` and `div` glyph boxes. Counting whole raw `<button>` tags (JSX spans lines) with a square size and centring classes gives 52: 19 in `apps/app/src`, 1 in `packages/shared-ui`, 26 in `plugins`, 6 in `standalone-plugins`. It misses the `p-0.5`/`p-1` buttons. Counting every raw `<button>` whose only child is an icon, whatever its classes: about 48 in `apps/app/src`, 5 in `packages/shared-ui`, 58 in `plugins` and 99 in `standalone-plugins` (most of those styled from plugin CSS, see below).

| Site | What it does |
| --- | --- |
| `apps/app/src/components/git-diff/GitDiffCardHeader.tsx:86` | `size-5 pointer-coarse:size-9`, its own `aria-pressed` fill |
| `apps/app/src/components/pickers/ModelPickerMatrix.tsx:1035`, `ModelReasoningPicker.tsx:2020` | `size-6 rounded-sm`, `focus-visible:ring-1` |
| `apps/app/src/components/thread/decision-view/DecisionView.tsx:372`, `:387` | `size-6 rounded-full` previous and next |
| `apps/app/src/components/sharing/SharePopover.tsx:509`, `ThreadCommentsPanel.tsx:247` | `rounded p-0.5` dismiss in an error line |
| `apps/app/src/views/thread-detail/PaneTabStrip.tsx:575`, `:707`, `ThreadDetailHeader.tsx:587` | `size-5` close and copy glyphs |
| `apps/app/src/components/ui/open-in-editor-button.tsx:21`, `markdown-preview.tsx:936` | `size-5` code-block actions |
| `plugins/team-chat/app/MessageComposer.tsx:1012`–`1061` | The formatting toolbar: `size-6`, no focus ring, 24 px on touch |
| `plugins/team-chat/app/ChannelTimeline.tsx:808`–`933`, `ChatSidebar.tsx:824`–`1596`, `ThreadPane.tsx:318`, `app.tsx:500`–`727` | `rounded-md p-1` or `p-0.5` message and sidebar actions |
| `plugins/provider-usage/app.tsx:930`, `:949`, `plugins/monaco-editor/components/FileTreePanel.tsx:179`, `plugins/docs/app.tsx:1040`, `plugins/tasks/views/manage/new-task-dialog.tsx:743` | `size-5` to `size-6.5` icon buttons |
| `standalone-plugins/report-bug/app.tsx:869`, `:944`, `standalone-plugins/workspace-github/components/workbench.tsx:224`, `:485`, `standalone-plugins/glance/components/dev-servers.tsx:420` | Remove and clear glyphs |

**Resized icon Buttons.** Family [`icon-buttons`](../migration/icon-buttons.md). `<Button size="icon">` (or `icon-sm`, `icon-xs`) whose `className` sets a size (`size-*`, `h-*`, `w-*`) or a radius (`rounded-*`), most often `size-6`, `size-8`, `size-11`, `rounded-full` or `rounded-md`. `size-7` on `size="icon"` repeats the built-in size; `size-6` and `size-8` make sizes the ladder does not have, and the coarse size stays 36 px. JSX spans lines here, so count whole tags, not lines: 49 in `apps/app/src` (for example `MachineEnvironmentSettings.tsx:582`, `QueuedMessagesList.tsx:1165`, `TerminalFrame.tsx:128`, `image-lightbox.tsx:330`, `SidebarListHeader.tsx:368` with `size-[30px] rounded-[8px]`), 6 in `packages/shared-ui` (`resource/row.tsx:126`, `:207`, `resource/toolbar.tsx:254`, and the owners' own `calendar.tsx:173`, `nav-strip.tsx:325`, `:422`; `carousel.tsx:218` and `:248` do the same with `h-8 w-8 rounded-full` on a `size` that defaults to `icon`). Shared-ui sites move like any other, 24 in `plugins` (`plugins/tasks` 9, `plugins/docs/app.tsx` 8, `plugins/storage-retention` 3) and 17 in `standalone-plugins` (`workspace-github` 11, `self-improvement` 5).

**Resized text Buttons.** Family [`control-heights`](../migration/control-heights.md). `<Button size="sm">` with `h-7 px-2 text-xs`, `h-8`, `h-6 px-2 text-xs` or a bare `text-xs`, which builds a 28 px button with 12 px text that the ladder does not have. Counting whole `<Button size="sm">` tags whose `className` sets a height or `text-xs`: 38 in `apps/app/src` (`AddMachineDialog.tsx:424`, `ThreadCommentsPanel.tsx:428`, `UpdatesSettingsSection.tsx:376`, `KeyboardSettingsSection.tsx:120`), 5 in `packages/shared-ui` (`resource/detail-controls.tsx:46`, `resource/collection.tsx:285`, `sidebar-customize-panel.tsx:52`, `:91`, `mcp-elicitation-field.tsx:47`), 19 in `plugins` (`plugins/tasks` 14, `plugins/git/GitChangesTray.tsx` 3) and 8 in `standalone-plugins` (`workspace-github` 7). Default-size Buttons get resized too, such as `SidebarBottomBar.tsx:59` with `h-11 rounded-[14px] text-[15.5px]`.

**Plugins' own button styles.** Family [`buttons`](../migration/buttons.md).

| Site | What it does |
| --- | --- |
| `standalone-plugins/state-machines/src/ui/primitives.tsx:61` | A `Button` wrapper with `icon`, `ariaLabel`, `pending` and `disabledReason` props, adding `stm-button` classes over the shared Button |
| `standalone-plugins/state-machines/src/ui/inspector/fields.tsx:360` | `IconButton`: a raw 28 px `stm-icon-button` with `title` |
| `standalone-plugins/sentry/src/ui/style.css:88` | `:where(.sentry-panel) button` styles every raw button in the panel: 34 px, 7 px radius, `.sentry-primary` and `.sentry-solve` fills, its own focus outline |
| `standalone-plugins/skill-discovery/app.css:53`, `:166` | `:where(.sd-page, .sd-modal-backdrop) button` and `.sd-icon-button` |
| `standalone-plugins/chat-topics/app.css:1462`, `standalone-plugins/canvas/app.css:224`, `standalone-plugins/branch-tree/app.css:154` | `.ctf-button`, `.cnv-button`, `.bt-icon-button` |
| `standalone-plugins/local-voice/app.tsx:245`, `plugins/pdf-preview/app.tsx:86`, `apps/app/src/components/AppErrorBoundary.tsx:68` | A raw button with a hand-written primary fill |

Leave alone: raw buttons that are rows, tiles, chips, tabs or cards (most of the 159 raw `<button>` elements in `apps/app/src` that are not icon-only; there are 207 in all), drag handles such as `sidebar-visibility-customize.tsx:171`, and fixtures in `plugins/plugin-api-docs/src/wireframes.tsx`.

## Example

```tsx
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";

export function SaveBar({ isSaving, onSave }: { isSaving: boolean; onSave: () => void }) {
  return (
    <div className="flex items-center gap-2">
      <Button type="button" disabled={isSaving} aria-busy={isSaving} onClick={onSave}>
        {isSaving ? <Icon name="Spinner" aria-hidden="true" className="animate-spin" /> : null}
        {isSaving ? "Saving" : "Save changes"}
      </Button>
      <Button type="button" variant="ghost" disabled={isSaving}>
        Cancel
      </Button>
      <Button type="button" variant="ghost" size="icon" aria-label="More actions" className="ml-auto">
        <Icon name="MoreHorizontal" aria-hidden="true" />
      </Button>
    </div>
  );
}
```

As a link: `<Button asChild variant="soft" size="xs"><Link to="/settings">Configure</Link></Button>`.

## Open questions

- The ladder has no 28 px button with 12 px text (`button.tsx:22-31`), yet about 70 sites build one with `size="sm" className="h-7 px-2 text-xs"` or `h-8`. **Until decided:** follow recipe D in [migration/control-heights.md](../migration/control-heights.md#d-resized-text-button): `h-7 … text-xs` and `h-7` become `size="default"`, `h-6 … text-xs` becomes `size="sm"`, and `h-8` becomes `size="default"`.
- Only `ghost` styles `aria-pressed` and `data-state="open"` (`button.tsx:19`), so an `outline` or `soft` menu trigger shows no open state. **Until decided:** use `variant="ghost"` for a toggle or a trigger whose open state must show; don't add `aria-pressed:` or `data-[state=open]:` classes through `className`.
- `aria-disabled` gets no style (`button.tsx:10` styles only `disabled:`). `ResourceActionButton` keeps a disabled button focusable for its Tooltip and adds `cursor-not-allowed opacity-50 hover:bg-transparent` by hand (`resource/row.tsx:213-215`). **Until decided:** use `disabled` and say why in text nearby; where a row action must explain itself in a Tooltip, use `ResourceActionButton` with `disabledReason` and don't copy its classes elsewhere.
- The `link` variant still takes the size's height and padding (`button.tsx:20`, 28 px high with 12 px sides by default), so callers in running text add `h-auto p-0` or `px-0` and often a type size or colour (`OpenPluginGuideButton.tsx:88`, `app-toast.tsx:205`). **Until decided:** in a sentence pass `className="h-auto p-0"` and nothing else; drop `text-xs`, `text-muted-foreground` and underline overrides.
- Joined pairs rebuild the app's `SplitButton` (`apps/app/src/components/ui/split-button.tsx`) with `rounded-r-none` and `rounded-l-none` (`plugins/git/PullRequestCard.tsx:104`, `plugins/tasks/views/detail/threads.tsx:361`, `resource/toolbar.tsx:959`), because plugins and shared-ui cannot import it. **Until decided:** in the app use `SplitButton`; in plugins and shared-ui join two `Button`s with `rounded-r-none` and `rounded-l-none` only, as [Rules](#rules) allow, and leave the existing pairs.
