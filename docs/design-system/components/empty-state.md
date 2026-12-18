# Empty state

Say why there is nothing here and what to do next.

| | |
| --- | --- |
| Family | Loading, empty and error |
| Modules | `empty-state` |
| App import | `import { EmptyState, EmptyStateBlock, EmptyStatePanel, type EmptyStateProps } from "@omnyo/shared-ui/empty-state";` |
| Plugin import | `import { EmptyState, EmptyStateBlock, EmptyStatePanel, type EmptyStateProps } from "@/components/ui/empty-state";` Standalone plugins in this repository import `@omnyo/shared-ui/empty-state` like the app. A plugin built outside this repository installs [`empty-state.json`](../../../packages/plugin-registry/r/empty-state.json) (needs `@omnyo/icon`, `@omnyo/utils`). |
| Source | [`empty-state.tsx`](../../../packages/shared-ui/src/components/ui/empty-state.tsx) |
| Catalog | Components → Empty state (`components--empty-state--overview`), example [`empty-state.tsx`](../../../apps/app/.ladle/catalog/examples/empty-state.tsx), page [`empty-state.stories.tsx`](../../../apps/app/src/components/ui/empty-state.stories.tsx) |
| Tests | No unit test of its own. Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts). |

## Use it for

- A list, panel or page that loaded fine and has nothing in it.
- A search or filter that matched nothing.
- A whole panel that cannot show anything, when you can say why and what to do: `EmptyStateBlock tone="error"`.

Pick the part by how much room the empty place has:

| Part | For | Example |
| --- | --- | --- |
| `EmptyStateBlock` | A whole panel or page | No workflow runs yet; This server isn’t answering (error tone) |
| `EmptyStatePanel` | One section of a page, as a dashed box around text or a block | Plans, mockups and files you open will show up here |
| `EmptyState` | One line in a short list | No files match “config”. |

## Use something else when

- Content failed to load inside a page that has other content: [Load error](load-error.md).
- A problem sits next to content that is still there: [Notice](notice.md).
- Content is on its way: [Loading](skeleton.md).
- The empty chat list in the sidebar: `ThreadListEmptyState` (module `thread-list-empty-state`, built on `EmptyState`; see [Modules](../modules.md)).

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `EmptyState` | Component | One line: an optional 16 px icon and a 12 px muted message. |
| `EmptyStateProps` | Type | Props of `EmptyState`. |
| `EmptyStatePanel` | Component | A dashed, rounded box with centred muted text, for one section. |
| `EmptyStateBlock` | Component | A centred block: an icon in a 44 px disc, a title, a description and actions. |

## Props

### `EmptyState`

Renders `<div><Icon/><p/></div>`. No other attributes pass through, and there is no `ref`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `message` | `string` | required | The line. Plain text only. |
| `icon` | `IconName` | none | A leading [Icon](icon.md), `aria-hidden`. |
| `className` | `string` | none | On the row (`flex items-center gap-2`). Padding and placement (`px-3 py-6`, `py-2`). |
| `iconClassName` | `string` | none | On the icon. In use for `animate-spin` on a `Spinner` and for a 14 px icon (`ThreadListEmptyState`). |
| `messageClassName` | `string` | none | On the `<p>`. In use for `text-xs leading-4 text-subtle-foreground` (`ThreadListEmptyState`). |

### `EmptyStatePanel`

Renders a `<div>`. Every `HTMLAttributes<HTMLDivElement>` prop passes through. No `ref` in its type.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `children` | `ReactNode` | none | Text, or an `EmptyStateBlock` (then pass `className="p-0"`, as `ArchivedThreadsSettingsSection` does). |
| `className` | `string` | none | Width, margins, `p-0` around a block. |
| `role`, `aria-*`, … | | | Pass through. |

### `EmptyStateBlock`

Renders a `<div>`. No other attributes pass through, and there is no `ref`.

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `title` | `string` | required | Why it is empty, in one sentence. A `<p>`, not a heading. |
| `description` | `ReactNode` | none | What to do next. A `<div>`, so it may hold links or inline code. |
| `actions` | `ReactNode` | none | Buttons, centred and wrapping, 8 px apart, 16 px below the text (the 12 px column gap plus `mt-1`). Use `Button size="sm"`. |
| `icon` | `IconName` | none | Drawn in a 44 px disc. Leave it out for a quiet page. |
| `tone` | `"neutral" \| "error"` | `"neutral"` | `error` tints the disc red. Text colours do not change. |
| `className` | `string` | none | Padding and width (`py-14`, `w-full max-w-md py-8`). |

## Variants and sizes

| Part | Fine pointer | Coarse pointer, 768 px and wider | Coarse pointer, under 768 px (phone) |
| --- | --- | --- | --- |
| `EmptyState` icon | 16 px (`size-4`), `text-subtle-foreground` | same | same |
| `EmptyState` gap | 8 px | same | same |
| `EmptyState` message | 12 px `text-xs`, line 20 px, `text-muted-foreground` | same | 14 px, line 20 px |
| `EmptyStatePanel` box | Radius 16 px (`rounded-2xl`), 1 px dashed `border-border`, padding 24 px × 12 px (`py-6 px-3`) | same | same |
| `EmptyStatePanel` text | 13 px `text-sm`, line about 18.6 px, centred, `text-muted-foreground` | same | 15 px, line 22 px |
| `EmptyStateBlock` box | Column, centred, 12 px gap, padding 40 px × 24 px (`py-10 px-6`) | same | same |
| `EmptyStateBlock` disc | 44 px circle (`size-11`), 1 px ring, 20 px icon | same | same |
| `EmptyStateBlock` text column | Up to 384 px wide (`max-w-sm`), 4 px gap | same | same |
| `EmptyStateBlock` title | 15 px `text-base`, line 22 px, semibold, `text-foreground` | 16 px, line 24 px | 16 px, line 24 px |
| `EmptyStateBlock` description | 13 px `text-sm`, line 1.625 (about 21 px), `text-muted-foreground` | same | 15 px, line about 24 px |

| `EmptyStateBlock` tone | Disc fill | Disc ring | Icon |
| --- | --- | --- | --- |
| `neutral` | `bg-state-hover` | `ring-border` | `text-muted-foreground` |
| `error` | `bg-surface-destructive` | `ring-surface-destructive-border` | `text-destructive-text` |

## States

None of the three is interactive. Their states are the states of what you put in `actions` ([Button](button.md)).

| Situation | How to show it |
| --- | --- |
| Empty | `EmptyStateBlock` or `EmptyState` with a "No … yet" title. |
| No match | `icon="Search"` (or `SlidersHorizontal` for filters), a title that names the query, and a Clear button. |
| Cannot show (error) | `EmptyStateBlock tone="error"` with a retry action. |
| Busy | Not built in, and not an empty state: the catalog sends "a wait for content that is on its way" to [Loading](skeleton.md). `RemotePathBrowser.tsx:398` uses `EmptyState icon="Spinner" iconClassName="animate-spin"` for a one-line wait; move it to Loading's spinner and short line, and its `icon="AlertCircle"` failure line at `:375` to [Load error](load-error.md). |
| Arrival | Appears at once. |
| Forced colours | The dashed border takes a system colour (`--border` becomes CanvasText). The disc's fill drops, and its ring, a box shadow, is not drawn. |

## Keyboard and screen readers

- No keys of their own. Tab reaches the actions.
- No role is set. When an empty or error state replaces content after a load or a search, wrap it in an element with `role="status"`, or `role="alert"` for the error tone (Tidy does this by hand).
- Icons are `aria-hidden`. The title or message must say everything.
- The title is a `<p>`. If the empty state is the whole page, the page header still provides the heading.

## Touch and phones

Type grows as in the table. Use `Button size="sm"` for actions; it grows to 32 px on a coarse pointer.

## Rules

- Say why it is empty in the title, and what to do next in the description. Add a button only when there is something to press.
- One sentence per title. Long titles wrap inside the 384 px column.
- `className` sets padding, width and placement. It may not change colours, type sizes or the disc.
- Put a block in a panel with `<EmptyStatePanel className="p-0">`, not a hand-drawn dashed box.
- Never use an empty state for content that failed to load inside a page that still has other content: that is a [Load error](load-error.md).

## Tokens it uses

| Token | Utility | Light | Dark |
| --- | --- | --- | --- |
| `--muted-foreground` | `text-muted-foreground` | `oklch(0.518 0.01 268)` | `oklch(0.657 0.008 267)` |
| `--subtle-foreground` | `text-subtle-foreground` | `oklch(0.56 0.01 268)` | `oklch(0.605 0.008 267)` |
| `--foreground` | `text-foreground` | `--ink` | `--ink` |
| `--border` | `border-border`, `ring-border` | ink 14% over canvas | ink 19.4% over canvas |
| `--state-hover` | `bg-state-hover` | ink 5.9% | ink 13.8% |
| `--surface-destructive` | `bg-surface-destructive` | `--destructive` 6% | `--destructive` 8% |
| `--surface-destructive-border` | `ring-surface-destructive-border` | `--destructive` 25% | `--destructive` 30% |
| `--destructive-text` | `text-destructive-text` | `oklch(0.45 0.19 25.86)` | `oklch(0.68 0.15 22)` |
| `--radius-2xl` | `rounded-2xl` | 16 px | 16 px |

`bg-state-hover` is in the on-fill list, so the neutral disc's icon uses `--muted-foreground-on-fill`.

## Hand-written versions to replace

Family: [Empty and loading states](../migration/empty-loading-states.md). Counted on 17 December 2026:

| Kind | How to recognise it | Sites | Move to |
| --- | --- | --- | --- |
| Empty paragraphs | A `<p>` or `<div>` with `text-muted-foreground` or `text-subtle-foreground` whose text starts with "No", "Nothing", "There are no" or "You have no" (regex over whole files: `<(p\|div)\b[^>]*className="[^"]*text-(muted\|subtle)-foreground[^"]*"[^>]*>\s*(No\|Nothing\|There are no\|You have no)\b`) | 75: 26 in the app (such as `ProjectDetailSettingsView.tsx:431`, `ThreadTimelineSurface.tsx:340`, `KeyboardSettingsSection.tsx:721`, `ProjectsSettingsSection.tsx:351`, `ModelPickerSettings.tsx:734`, `SharePopover.tsx:796`), 26 in plugins (Team Chat, Storage Retention, Tasks, Account Pool), 23 in standalone plugins (Canvas, Workspace GitHub, State Machines) | `EmptyState`, or `EmptyStateBlock` when it is the whole panel |
| Dashed boxes | `border-dashed` with `text-center` or a centred column | 8: `glance/components/page.tsx:163`, `glance/components/dev-servers.tsx:968`, `decisions/app.tsx:81` and `:99`, `tidy/app.tsx:284`, `OnboardingViews.tsx:892`, `storage-retention/app.tsx:1102`, `memory/app.tsx:493` (around an `EmptyStateBlock`) | `EmptyStatePanel`, with a block inside and `p-0` |
| Local block copies | `grid size-11 place-items-center rounded-full` disc, then a `text-base font-semibold` title | 3: `standalone-plugins/workspace-github/components/empty-state.tsx` (a local `EmptyState`), `standalone-plugins/tidy/app.tsx:286`, `plugins/pdf-preview/app.tsx:75` (error tone with a hand-made primary button) | `EmptyStateBlock`; PDF preview with `tone="error"` and a `Button` |
| CSS empty classes | `.*-empty*` selectors in plugin CSS, plus centred-column classes that do the same job | 21 `-empty` selectors in 10 files: `.ct-empty`, `.ct-empty-new`, `.ctf-empty`, `.ctf-empty-glyph`, `.ctf-empty-hint`, `.ctf-empty-title`, `.ctf-section-empty` (Chat Topics `app.css`), `.ct-task-empty` (Chat Topics `task-manager.css`), `.cnv-project-empty`, `.cnv-project-empty-boards`, `.cnv-project-empty-mark` (Canvas `project.css`), `.sentry-empty`, `.sentry-empty-mark` (Sentry), `.wd-empty` (Workdesk), `.stats-filters-empty` (Stats), `.sd-tree-empty` (Skill Discovery), `.wt-empty`, `.wt-side-empty` (Storage Retention), `.stm-runs-empty` (State Machines `chrome.css`), `.stm-empty-text`, `.stm-guard-empty` (State Machines `inspector.css`). Also Canvas' `.cnv-notice` (`canvas/app.css:927`, a centred `h3` and `p` block used four times in `components/panel.tsx`) | The matching part; delete the CSS |

Standalone plugins in this repository import `@omnyo/shared-ui/empty-state` like the app (see [Scope](../README.md#scope)), as Leftover processes (`components/panel.tsx`) and State Machines (`src/ui/primitives.tsx`) already do; `@/components/ui/empty-state` is for bundled plugins.

Leave alone: an empty value inside a field or key-value row ("No description", "No one assigned", "No answer"), which is a value, not an empty place; the "No preview" placeholder in shared-ui's `question-form.tsx:1249`, which holds an image slot; the Tasks board's empty column drop zone (`plugins/tasks/views/board/index.tsx:514`); drop overlays with dashed borders; Team Chat's dashed skeleton panel in `app/load-state.tsx:163`, which is a loading placeholder.

## Example

```tsx
import { Button } from "@omnyo/shared-ui/button";
import { EmptyStateBlock } from "@omnyo/shared-ui/empty-state";
import { Icon } from "@omnyo/shared-ui/icon";

export function NoWorkflowRuns({ onStart }: { onStart: () => void }) {
  return (
    <EmptyStateBlock
      icon="Workflow"
      title="No workflow runs yet"
      description="Runs appear here as soon as a workflow starts in this chat."
      actions={
        <Button size="sm" variant="outline" onClick={onStart}>
          <Icon name="Plus" aria-hidden="true" />
          Start a workflow
        </Button>
      }
    />
  );
}
```

## Open questions

- `EmptyState` and `EmptyStateBlock` take no `role`, `id` or other attributes, while `EmptyStatePanel` passes them through, so callers wrap them to announce a change. **Until decided:** wrap the state in an element with `role="status"`, or `role="alert"` for the error tone, as `define-split.tsx:31` and `ThreadTerminalContent.tsx:30` do.
- `EmptyStateBlock tone="error"` and [Load error](load-error.md) both show a failure with a retry, in different colours: `LoadError` draws its icon in `--warning-text` (`load-error.tsx:50`), the block its disc in `--destructive-text` (`empty-state.tsx:91`). **Until decided:** pick by the catalog's split (a whole panel that cannot show anything is the block; a failed part of a page that still has other content is `LoadError`) and keep each one's own colour.
