# Composer stack

Plugin copies of the composer stack's row class, which all leave out the focus ring, and the app's second set of trailing parts move onto the shared composer-stack module. Target: [Composer stack](../components/prompt-stack-disclosure.md).

The composer stack is the stack of cards above the composer: running commands, todos, workflows, the parent chat. The shared module gives the trailing parts and the focus handoff. The row class itself, `PROMPT_STACK_CARD_HEADER_BUTTON_CLASS`, lives in the app ([`PromptStackCard.tsx:13`](../../../apps/app/src/components/promptbox/banner/PromptStackCard.tsx)), so plugins that draw the same row write it again. Every copy drops `INSET_FOCUS_RING_CLASS`, so a keyboard user sees no focus on the row. The app also keeps its own trailing parts in [`prompt-stack-header.tsx`](../../../apps/app/src/components/promptbox/banner/prompt-stack-header.tsx): a chevron that turns 180° when open, where the shared `PromptStackChevron` disappears.

| Variant | Lines | Can move now |
| --- | --- | --- |
| A. A plugin copy of the row class | 3 | The focus ring, yes. The shared class, after [Build first](#build-first). |
| B. The app's trailing slot, `PromptStackTrailing` | 4 | No: waits for the first [open question](#open-questions). |
| C. The app's turning chevron, `PromptStackDisclosureChevron` | 2 | No: the same question. |
| D. Panel, drawer, queue and error disclosures | See inventory | Preserve each disclosure target and its keyboard behavior. |

Neighbouring families:

| Site | Family |
| --- | --- |
| Focus rings on queue and drawer buttons | [Focus rings](focus-rings.md) covers the ring. This page covers the triggers. |
| The two preview cards' frame (`my-2 overflow-hidden rounded-lg border border-border bg-surface-recessed`, `workflows/src/app.tsx:1038`, `browser-automation/app.tsx:319`) | [Cards](cards.md) |
| The open buttons beside the rows (`border-l border-border/35` in `WORKFLOW_OPEN_BUTTON_CLASS` and `EXPAND_BUTTON_CLASS`) | [Borders](borders.md) and [Icon buttons](icon-buttons.md) |
| `PromptStackMoreCount`, the app's "+N more" pill (`prompt-stack-header.tsx:51`) | [Count badges](count-badges.md), where it is an open question. It goes when variant B moves. |

## Spot it

### A. A plugin copy of the row class

A row button with `min-h-8 … py-1.5 text-xs text-foreground transition-colors hover:bg-background/80` and no focus class. The app's own class, for comparison:

```ts
// apps/app/src/components/promptbox/banner/PromptStackCard.tsx:13
export const PROMPT_STACK_CARD_HEADER_BUTTON_CLASS = cn(
  "flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-none px-3.5 py-1.5 text-xs text-foreground transition-colors hover:bg-background/80",
  INSET_FOCUS_RING_CLASS,
);
```

A plugin copy:

```ts
// plugins/workflows/src/app.tsx:99
const WORKFLOW_HEADER_BUTTON_CLASS =
  "flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-none bg-transparent px-3.5 py-1.5 text-xs text-foreground transition-colors hover:bg-background/80";
```

| Copy | Where it shows | How it differs from the app's class |
| --- | --- | --- |
| [`plugins/workflows/src/app.tsx:99`](../../../plugins/workflows/src/app.tsx) `WORKFLOW_HEADER_BUTTON_CLASS` | The workflow card and the folded workflow stack above the composer (`:839`, `:917`) | `flex-1` instead of `w-full`, because the row shares its line with an open button (`WORKFLOW_OPEN_BUTTON_CLASS`). The folded stack adds `"w-full"` back (`:919`). `bg-transparent`. No focus ring. |
| [`plugins/workflows/src/app.tsx:1051`](../../../plugins/workflows/src/app.tsx) | The workflow preview card in the chat (`WorkflowPreviewLoaded`) | `px-3` instead of `px-3.5`. Passed through `activityRowClass(activityState, …)`, which adds no ring. No focus ring. |
| [`plugins/browser-automation/app.tsx:48`](../../../plugins/browser-automation/app.tsx) `HEADER_BUTTON_CLASS` | The browser preview card in the chat (`:336`) | `flex-1`, `bg-transparent`, `px-3`. No focus ring. |

### B and C. The app's own trailing parts

```tsx
// apps/app/src/components/promptbox/banner/prompt-stack-header.tsx:33
export function PromptStackDisclosureChevron({ isExpanded }: { isExpanded: boolean }) {
  return (
    <Icon
      name="ChevronDown"
      className={cn(
        "size-3.5 shrink-0 text-subtle-foreground group-hover/disclosure:text-foreground",
        DISCLOSURE_CHEVRON_TRANSITION,
        isExpanded && "rotate-180",
      )}
      aria-hidden="true"
    />
  );
}
```

`PromptStackTrailing` (`prompt-stack-header.tsx:62`) puts that chevron and the "+N more" pill (`PromptStackMoreCount`, `:51`) in a slot of its own (`-mr-1.5 ml-auto flex shrink-0 items-center justify-center gap-1.5 pl-1`). The shared slot is 32 px wide and pulled 12 px into the row's padding (`-mr-3 ml-auto flex w-8`, `prompt-stack-disclosure.tsx:106`).

| Variant | Sites, all in `apps/app/src/components/promptbox/banner/` |
| --- | --- |
| B. `<PromptStackTrailing … />` | `ThreadPromptContextBanner.tsx` 199, 542 (with `moreCount`); `ThreadBackgroundCommandsCard.tsx` 282, 287 (with `moreCount`) |
| C. `<PromptStackDisclosureChevron … />` | `CollapsibleActiveStackCard.tsx:115`, `ThreadTodoCard.tsx:220` |

### D. Composer disclosures

The Glance button expands its panel. Live activity, reminders and waits share a drawer above the editor. The queue keeps its first row visible and expands the rest from its count. The error card uses a separate count to reveal additional failures. The inventory identifies each trigger by its attributes or drawer action.

## Recipe

### Imports

Both plugins are forkable (`scripts/forkable-plugins.json`), so they use the `@/` path.

| Where the code is | Import |
| --- | --- |
| `plugins/*` (bundled) | `import { INSET_FOCUS_RING_CLASS } from "@/components/ui/focus-ring";` and, after Build first, `import { PROMPT_STACK_CARD_HEADER_BUTTON_CLASS, PROMPT_STACK_CARD_ROW_HEIGHT } from "@/components/ui/prompt-stack-disclosure";` |
| `apps/app`, `packages/*` and `standalone-plugins/*` in this repository | The same names from `@omnyo/shared-ui/focus-ring` and `@omnyo/shared-ui/prompt-stack-disclosure` |
| A plugin built outside this repository | Install [`prompt-stack-disclosure.json`](../../../packages/plugin-registry/r/prompt-stack-disclosure.json) (it pulls in `focus-ring`), then import from `@/components/ui/…`. |

### A. A copied row class → add the focus ring (before Build first)

If Build first has landed, skip to the next step.

`INSET_FOCUS_RING_CLASS` is `outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring/80` ([`focus-ring.ts:4`](../../../packages/shared-ui/src/components/ui/focus-ring.ts)): a 2 px ring inside the row, so the card's `overflow-hidden` does not clip it.

```ts
// After: plugins/workflows/src/app.tsx
import { INSET_FOCUS_RING_CLASS } from "@/components/ui/focus-ring";

const WORKFLOW_HEADER_BUTTON_CLASS = cn(
  "flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-none bg-transparent px-3.5 py-1.5 text-xs text-foreground transition-colors hover:bg-background/80",
  INSET_FOCUS_RING_CLASS,
);
```

Do the same to `HEADER_BUTTON_CLASS` in `browser-automation/app.tsx:48`. Both files already import `cn` from `@/lib/utils`. Keep `flex-1` and `bg-transparent`: the open button sits on the same line.

For the inline class at `workflows/src/app.tsx:1051`, pass the ring with the class, as the app does with its own row class (`ThreadPromptContextBanner.tsx:516`):

```tsx
className={activityRowClass(
  activityState,
  cn(
    "flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-none px-3 py-1.5 text-xs text-foreground transition-colors hover:bg-background/80",
    INSET_FOCUS_RING_CLASS,
  ),
)}
```

The inventory still counts these lines: the copy is still there. It drops to zero in the next step.

### A. A copied row class → the shared class (after Build first)

Replace each copy with the shared class and keep only what differs:

```ts
// After Build first: plugins/workflows/src/app.tsx
import { PROMPT_STACK_CARD_HEADER_BUTTON_CLASS } from "@/components/ui/prompt-stack-disclosure";

const WORKFLOW_HEADER_BUTTON_CLASS = cn(PROMPT_STACK_CARD_HEADER_BUTTON_CLASS, "w-auto flex-1");
```

| Copy | Extra classes after the shared one |
| --- | --- |
| `workflows/src/app.tsx:99` | `w-auto flex-1`. Keep `"w-full"` at `:919`: it comes after the constant's `w-auto`, and the folded stack's `section` is not a flex row, so without it the button shrinks to its content. Replace `WORKFLOW_CARD_ROW_HEIGHT` (`:97`) with `PROMPT_STACK_CARD_ROW_HEIGHT`. |
| `workflows/src/app.tsx:1051` | None. The row grows from 12 px to 14 px side padding, the app's padding. |
| `browser-automation/app.tsx:48` | `w-auto flex-1`. The row grows from 12 px to 14 px side padding. |

`cn` is `tailwind-merge`, so `w-auto` replaces the shared `w-full`. `bg-transparent` can go: a `button` with no background class has none.

### D. Composer disclosures

Keep the shared disclosure controls in the composer frame. Match each trigger to its panel with `aria-expanded` and `aria-controls`. Preserve the panel and drawer keyboard handlers, including focus return on Escape. Keep the queue’s first row actionable while later messages are collapsed. Suggested replies already use the strip and shared buttons.

### B and C. The app's trailing parts (after the open question)

If the owner keeps the shared behaviour (the chevron disappears when open):

| Before | After |
| --- | --- |
| `<PromptStackDisclosureChevron isExpanded={…} />` | `<PromptStackChevron isExpanded={…} />` |
| `<PromptStackTrailing isExpanded={…} />` | `<PromptStackChevron isExpanded={…} />` |
| `<PromptStackTrailing isExpanded={…} moreCount={n} />` | `<PromptStackCountSlot count={n} />` while folded, `<PromptStackChevron isExpanded />` (an empty 32 px slot) while open |

Then delete `PromptStackDisclosureChevron`, `PromptStackMoreCount` and `PromptStackTrailing` from `prompt-stack-header.tsx`; `useOwnerRevealedIds` stays there. The "+N more" pill becomes the 16 px `+N` slot, so the row's `aria-label` must still say how many are hidden.

If the owner picks the turning chevron instead, change `PromptStackChevron` in [`prompt-stack-disclosure.tsx`](../../../packages/shared-ui/src/components/ui/prompt-stack-disclosure.tsx) first, in its own commit with its catalog page and [Composer stack](../components/prompt-stack-disclosure.md), then make the swap above.

## Leave alone

| Site | Why |
| --- | --- |
| [`PromptStackCard.tsx:13`](../../../apps/app/src/components/promptbox/banner/PromptStackCard.tsx) and the 16 app files that import it | The owner of the row class until Build first moves it. |
| `ThreadPromptContextBanner.tsx:326` `ParentThreadSectionToggle` | An app toggle built from the shared `CONTEXT_CARD_TOGGLE_CLASS` and the app's inlay classes (`SectionToggleButton`, `:165`; its button is `:177`). [Section headers](section-headers.md) sends it here; it copies nothing. |
| The app's own stack rows: `CollapsibleActiveStackCard.tsx:80`, `ThreadBackgroundCommandsCard.tsx:249`, `ThreadPromptContextBanner.tsx:505`, `ThreadTodoCard.tsx:181`, `ThreadWorkflowCard.tsx:69`, `ThreadWorkflowStack.tsx:82` | Built from `PROMPT_STACK_CARD_HEADER_BUTTON_CLASS` (directly, through `activityRowClass`, or through a local alias such as `TODO_HEADER_BUTTON_CLASS`) with `PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS` and `useDisclosureFocusHandoff`: already the row this family moves plugins onto. Their trailing chevrons are variants B and C. |
| The plugin row buttons that take a copied class through its constant (`browser-automation/app.tsx:329`, `workflows/src/app.tsx:830`, `:910`) | Their markup does not change: the constant does (variant A, counted on its own line), so counting the buttons too would count each copy twice. |
| `PendingInteractionShell.tsx` fold row (`:276`, the phone bar) and title toggle (`:368`) | The one shell every pending interaction above the composer renders through. The phone bar is a 32 to 36 px `rounded-2xl` bar with a status dot, label, status and chevron that opens a `ResponsiveDrawerShell`; the desktop title toggle sits in a header with a badge, progress and actions. Neither is the 32 px stack row and neither copies its class. Their `focus-visible:ring-1` rings are [Focus rings](focus-rings.md) sites. |
| The chevrons that turn 180° in the two preview cards (`workflows/src/app.tsx:1096`, `browser-automation/app.tsx:371`) | They work like `PromptStackDisclosureChevron`; the first open question decides them too. The workflow card above the composer already uses `PromptStackChevron` (`workflows/src/app.tsx:844`). |

## Check your work

- App, through the build queue: `node scripts/build-queue.mjs --label composer-stack -- pnpm --filter @omnyo/app exec vitest run src/components/promptbox/banner/ThreadWorkflowCard.test.tsx src/components/promptbox/banner/ThreadBackgroundCommandsCard.test.tsx src/components/promptbox/banner/ThreadPromptContextBanner.test.tsx src/components/promptbox/banner/AnimatedBody.test.tsx`
- Plugins: `node scripts/build-queue.mjs --label composer-stack -- pnpm --filter omnyo-plugin-workflows exec vitest run src/app.test.tsx` and `node scripts/build-queue.mjs --label composer-stack -- pnpm --filter omnyo-plugin-browser-automation exec vitest run app.test.tsx`. They find the rows by name ("2 workflows running. Show all", "Workflow: Review the release", `/^Browser preview:/`); a class change keeps those.
- Lint each plugin with `pnpm --filter <package> lint`: both are forkable, and `omnyo/forkable-plugin-imports` rejects an import that no registry item provides.
- Keyboard: Tab onto each row. A 2 px ring shows inside the row, as on the app's todo and command rows. A mouse click shows none.
- Light and dark: the ring is `--ring` at 80%. The hover fill (`hover:bg-background/80`) does not change. Each row stays at least 32 px high.
- Forced colours: the ring turns `Highlight`.
- Catalog: Components → Composer stack (`components--prompt-stack-disclosure--overview`).

## Build first

Plugins copy the row class because only the app has it. Move it into the shared module so they can import it.

| Export | Kind | Value |
| --- | --- | --- |
| `PROMPT_STACK_CARD_HEADER_BUTTON_CLASS` | class string | Unchanged from `PromptStackCard.tsx:13`: the string above plus `INSET_FOCUS_RING_CLASS`. |
| `PROMPT_STACK_CARD_ROW_HEIGHT` | number | `32`, the row's minimum height in px (`min-h-8`). |

Where it lands:

1. Add both to [`prompt-stack-disclosure.tsx`](../../../packages/shared-ui/src/components/ui/prompt-stack-disclosure.tsx). It already imports `INSET_FOCUS_RING_CLASS` and `cn`.
2. In `PromptStackCard.tsx`, replace the two definitions with a re-export from `@omnyo/shared-ui/prompt-stack-disclosure`, so its 16 importers do not change.
3. Regenerate the registry: `node scripts/build-queue.mjs --label composer-stack -- pnpm --filter @omnyo/plugin-registry generate`. `prompt-stack-disclosure.json` already pulls in `focus-ring`.
4. Use the class for the trigger row in the catalog example ([`prompt-stack-disclosure.tsx:14`](../../../apps/app/.ladle/catalog/examples/prompt-stack-disclosure.tsx), `ROW` and line 31) and add both exports to the Exports table of [Composer stack](../components/prompt-stack-disclosure.md).

The `PromptStackCard` frame does not need to move. It is `CONTEXT_CARD_CLASS` plus the app's queue attachment (`attachedToComposer`, `data-queue-attached`, `pb-3`), and plugins already put `CONTEXT_CARD_CLASS` on their own `section` (`workflows/src/app.tsx:822`, `:907`).

## Inventory

```inventory
{ "rules": [
    {"id": "composer-disclosures", "tag": "button", "pattern": "data-(?:panel-toggle|queued-messages-toggle|composer-error-more|composer-strip-overflow)=", "paths": ["apps/app/src/components/promptbox"], "note": "Use shared disclosure controls for the panel, queue, error count and strip overflow. Keep expansion state on the trigger."},
    {"id": "composer-drawer-actions", "tag": "button", "pattern": "toggleDrawer\\(\"(?:live|notices|waits)\"\\)", "paths": ["apps/app/src/components/promptbox", "apps/app/src/components/thread"], "note": "Use the shared disclosure row for actions that open the live activity, notices or waits drawer."},
    {"id": "editor-role", "pattern": "setAttribute\\(\"role\", \"(?:combobox|textbox)\"\\)", "paths": ["apps/app/src/components/promptbox/PromptBoxInternal.tsx"], "leave": true, "note": "The editor changes its role when typeahead opens and closes. Preserve the active descendant, controls and expanded state on the same DOM node."},
  { "id": "copied-composer-row-class", "pattern": "min-h-8\\b[^\"]*\\bhover:bg-background/80", "paths": ["apps/app/src", "packages", "plugins", "standalone-plugins"], "exclude": ["apps/app/src/components/promptbox/banner/PromptStackCard.tsx", "packages/plugin-registry"], "fileTypes": ["ts", "tsx"], "note": "A copy of the composer stack's row class. Variant A. Add `INSET_FOCUS_RING_CLASS` now; replace the copy with `PROMPT_STACK_CARD_HEADER_BUTTON_CLASS` after Build first." },
  { "id": "copied-row-class-buttons", "tag": "button", "leave": true, "pattern": "className=\\{(?:cn\\(\\s*)?(?:WORKFLOW_HEADER_BUTTON_CLASS|HEADER_BUTTON_CLASS)\\b", "paths": ["plugins/browser-automation", "plugins/workflows"], "note": "Leave: the row buttons that draw a copied row class through its constant: the browser preview card's header toggle (`browser-automation/app.tsx`, `HEADER_BUTTON_CLASS`), the workflow card row and the folded workflow stack (`workflows/src/app.tsx`, `WORKFLOW_HEADER_BUTTON_CLASS`). The button markup stays as it is; their look changes in the constant, which `copied-composer-row-class` counts (Variant A). The folded stack keeps its `\"w-full\"`, which overrides the constant's `w-auto`." },
  { "id": "app-trailing-parts", "pattern": "<PromptStack(?:DisclosureChevron|Trailing)\\b", "paths": ["apps/app/src", "packages", "plugins", "standalone-plugins"], "exclude": ["apps/app/src/components/promptbox/banner/prompt-stack-header.tsx", "packages/plugin-registry"], "fileTypes": ["tsx"], "note": "The app's own trailing slot and turning chevron. Variants B and C; they wait for the first open question." },
  { "id": "app-stack-rows", "tag": "button", "leave": true, "pattern": "PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS|CONTEXT_CARD_TOGGLE_CLASS", "paths": ["apps/app/src/components/promptbox/banner"], "note": "Leave: the app's own stack rows, built from `PROMPT_STACK_CARD_HEADER_BUTTON_CLASS` (directly, through `activityRowClass` or a local alias) with `PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS`, and `ParentThreadSectionToggle`'s button, built from the shared `CONTEXT_CARD_TOGGLE_CLASS`. They copy nothing: `PromptStackCard.tsx:13` owns the row class until Build first moves it, and their imports follow it there." },
  { "id": "pending-interaction-shell-toggles", "tag": "button", "leave": true, "pattern": "aria-expanded=\\{isExpanded\\} aria-label=\\{label\\}", "paths": ["apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx"], "note": "Leave: the phone fold bar and the desktop title toggle of `PendingInteractionShell`, the shell of every pending interaction above the composer. A `rounded-2xl` bar that opens a drawer and a title in a header with badge, progress and actions: neither is the 32 px stack row nor a copy of its class." }
],
  "sites": [] }
```

<!-- inventory:start -->

_Generated by `node scripts/design-system-inventory.mjs` from the block above. Do not edit by hand; rerun it after a change._

**20 matching lines in 16 files** (app 17 · plugins 3).

### `composer-disclosures` — 4 elements in 4 files

Use shared disclosure controls for the panel, queue, error count and strip overflow. Keep expansion state on the trigger.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx](../../../apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx) | 2150 |
| [apps/app/src/components/promptbox/chrome/ComposerErrorCard.tsx](../../../apps/app/src/components/promptbox/chrome/ComposerErrorCard.tsx) | 51 |
| [apps/app/src/components/promptbox/chrome/ComposerUnifiedStrip.tsx](../../../apps/app/src/components/promptbox/chrome/ComposerUnifiedStrip.tsx) | 233 |
| [apps/app/src/components/promptbox/ComposerPanels.tsx](../../../apps/app/src/components/promptbox/ComposerPanels.tsx) | 253 |

### `composer-drawer-actions` — 8 elements in 7 files

Use the shared disclosure row for actions that open the live activity, notices or waits drawer.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/banner/ThreadBackgroundCommandsCard.tsx](../../../apps/app/src/components/promptbox/banner/ThreadBackgroundCommandsCard.tsx) | 406 |
| [apps/app/src/components/promptbox/banner/ThreadPromptModeCard.tsx](../../../apps/app/src/components/promptbox/banner/ThreadPromptModeCard.tsx) | 41 |
| [apps/app/src/components/promptbox/banner/ThreadWorkflowStack.tsx](../../../apps/app/src/components/promptbox/banner/ThreadWorkflowStack.tsx) | 85 |
| [apps/app/src/components/promptbox/chrome/ComposerLiveActivityItem.tsx](../../../apps/app/src/components/promptbox/chrome/ComposerLiveActivityItem.tsx) | 117 |
| [apps/app/src/components/thread/ThreadContinueControl.tsx](../../../apps/app/src/components/thread/ThreadContinueControl.tsx) | 720 |
| [apps/app/src/components/thread/ThreadInboxReason.tsx](../../../apps/app/src/components/thread/ThreadInboxReason.tsx) | 1139 |
| [apps/app/src/components/thread/user-questions/NativeThreadAttention.tsx](../../../apps/app/src/components/thread/user-questions/NativeThreadAttention.tsx) | 303, 396 |

### `copied-composer-row-class` — 3 lines in 2 files

A copy of the composer stack's row class. Variant A. Add `INSET_FOCUS_RING_CLASS` now; replace the copy with `PROMPT_STACK_CARD_HEADER_BUTTON_CLASS` after Build first.

| File | Lines |
| --- | --- |
| [plugins/browser-automation/app.tsx](../../../plugins/browser-automation/app.tsx) | 49 |
| [plugins/workflows/src/app.tsx](../../../plugins/workflows/src/app.tsx) | 100, 1051 |

### `app-trailing-parts` — 5 lines in 4 files

The app's own trailing slot and turning chevron. Variants B and C; they wait for the first open question.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/banner/CollapsibleActiveStackCard.tsx](../../../apps/app/src/components/promptbox/banner/CollapsibleActiveStackCard.tsx) | 115 |
| [apps/app/src/components/promptbox/banner/ThreadBackgroundCommandsCard.tsx](../../../apps/app/src/components/promptbox/banner/ThreadBackgroundCommandsCard.tsx) | 498, 503 |
| [apps/app/src/components/promptbox/banner/ThreadPromptContextBanner.tsx](../../../apps/app/src/components/promptbox/banner/ThreadPromptContextBanner.tsx) | 151 |
| [apps/app/src/components/promptbox/banner/ThreadTodoCard.tsx](../../../apps/app/src/components/promptbox/banner/ThreadTodoCard.tsx) | 220 |

## Left alone on purpose

13 more sites match this family but stay as they are, for the reason in each rule. They are listed so that every raw element in the [census](README.md#census) has an owner.

### `editor-role` — 2 lines in 1 files

The editor changes its role when typeahead opens and closes. Preserve the active descendant, controls and expanded state on the same DOM node.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/PromptBoxInternal.tsx](../../../apps/app/src/components/promptbox/PromptBoxInternal.tsx) | 4439, 4455 |

### `copied-row-class-buttons` — 3 elements in 2 files

Leave: the row buttons that draw a copied row class through its constant: the browser preview card's header toggle (`browser-automation/app.tsx`, `HEADER_BUTTON_CLASS`), the workflow card row and the folded workflow stack (`workflows/src/app.tsx`, `WORKFLOW_HEADER_BUTTON_CLASS`). The button markup stays as it is; their look changes in the constant, which `copied-composer-row-class` counts (Variant A). The folded stack keeps its `"w-full"`, which overrides the constant's `w-auto`.

| File | Lines |
| --- | --- |
| [plugins/browser-automation/app.tsx](../../../plugins/browser-automation/app.tsx) | 329 |
| [plugins/workflows/src/app.tsx](../../../plugins/workflows/src/app.tsx) | 830, 910 |

### `app-stack-rows` — 6 elements in 6 files

Leave: the app's own stack rows, built from `PROMPT_STACK_CARD_HEADER_BUTTON_CLASS` (directly, through `activityRowClass` or a local alias) with `PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS`, and `ParentThreadSectionToggle`'s button, built from the shared `CONTEXT_CARD_TOGGLE_CLASS`. They copy nothing: `PromptStackCard.tsx:13` owns the row class until Build first moves it, and their imports follow it there.

| File | Lines |
| --- | --- |
| [apps/app/src/components/promptbox/banner/CollapsibleActiveStackCard.tsx](../../../apps/app/src/components/promptbox/banner/CollapsibleActiveStackCard.tsx) | 80 |
| [apps/app/src/components/promptbox/banner/ThreadBackgroundCommandsCard.tsx](../../../apps/app/src/components/promptbox/banner/ThreadBackgroundCommandsCard.tsx) | 446 |
| [apps/app/src/components/promptbox/banner/ThreadPromptContextBanner.tsx](../../../apps/app/src/components/promptbox/banner/ThreadPromptContextBanner.tsx) | 129 |
| [apps/app/src/components/promptbox/banner/ThreadTodoCard.tsx](../../../apps/app/src/components/promptbox/banner/ThreadTodoCard.tsx) | 181 |
| [apps/app/src/components/promptbox/banner/ThreadWorkflowCard.tsx](../../../apps/app/src/components/promptbox/banner/ThreadWorkflowCard.tsx) | 69 |
| [apps/app/src/components/promptbox/banner/ThreadWorkflowStack.tsx](../../../apps/app/src/components/promptbox/banner/ThreadWorkflowStack.tsx) | 129 |

### `pending-interaction-shell-toggles` — 2 elements in 1 files

Leave: the phone fold bar and the desktop title toggle of `PendingInteractionShell`, the shell of every pending interaction above the composer. A `rounded-2xl` bar that opens a drawer and a title in a header with badge, progress and actions: neither is the 32 px stack row nor a copy of its class.

| File | Lines |
| --- | --- |
| [apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx](../../../apps/app/src/components/thread/pending-interactions/PendingInteractionShell.tsx) | 279, 371 |

<!-- inventory:end -->

## Open questions

- **Owner:** The app's cards turn their chevron 180° when open (`PromptStackDisclosureChevron`, `prompt-stack-header.tsx:33`), and so do the two plugin preview cards. The shared `PromptStackChevron` removes it and keeps the slot (`prompt-stack-disclosure.tsx:130`). Which should the composer stack do? **Until decided:** leave variants B and C and the preview-card chevrons; move only variant A; use `PromptStackChevron` in new rows, as the catalog does.
- **Owner:** Stack rows hover to `bg-background/80`, while `CONTEXT_CARD_TOGGLE_CLASS` (`chrome-style-tokens.ts:19`) and `PromptStackCollapseRow` (`prompt-stack-disclosure.tsx:7`) hover to `bg-state-hover`. Should the stack have one hover? **Until decided:** keep `hover:bg-background/80` in the shared row class.
