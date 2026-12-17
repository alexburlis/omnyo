# Composer stack

Fold a list that sits on top of the composer.

| | |
| --- | --- |
| Family | Panels |
| Modules | `prompt-stack-disclosure` |
| App import | `import { PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS, PromptStackChevron, PromptStackCollapseRow, PromptStackCountSlot, PromptStackHoverChevron, PromptStackPeekLayers, useDisclosureFocusHandoff } from "@omnyo/shared-ui/prompt-stack-disclosure";` |
| Plugin import | `import { PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS, PromptStackChevron, PromptStackCollapseRow, PromptStackCountSlot, PromptStackHoverChevron, PromptStackPeekLayers, useDisclosureFocusHandoff } from "@/components/ui/prompt-stack-disclosure";` Standalone plugins install [`prompt-stack-disclosure.json`](../../../packages/plugin-registry/r/prompt-stack-disclosure.json) (pulls in `chrome-style-tokens`, `focus-ring`, `icon`, `utils`). The standalone plugins in this repo import `@omnyo/shared-ui/prompt-stack-disclosure` like the app. |
| Source | [`prompt-stack-disclosure.tsx`](../../../packages/shared-ui/src/components/ui/prompt-stack-disclosure.tsx). The row surface is `CONTEXT_CARD_CLASS` in [`chrome-style-tokens.ts`](../../../packages/shared-ui/src/components/ui/chrome-style-tokens.ts). |
| Catalog | Components → Composer stack (`components--prompt-stack-disclosure--overview`), example [`prompt-stack-disclosure.tsx`](../../../apps/app/.ladle/catalog/examples/prompt-stack-disclosure.tsx), page [`prompt-stack-disclosure.stories.tsx`](../../../apps/app/src/components/ui/prompt-stack-disclosure.stories.tsx) |
| Tests | No unit test of its own. The focus handoff is covered through the app's workflow card in [`ThreadWorkflowCard.test.tsx`](../../../apps/app/src/components/promptbox/banner/ThreadWorkflowCard.test.tsx) ("opens from the card, closes from the chevron row, and moves focus with each toggle"). Other app cards that use it: [`ThreadBackgroundCommandsCard.test.tsx`](../../../apps/app/src/components/promptbox/banner/ThreadBackgroundCommandsCard.test.tsx), [`ThreadPromptContextBanner.test.tsx`](../../../apps/app/src/components/promptbox/banner/ThreadPromptContextBanner.test.tsx), [`AnimatedBody.test.tsx`](../../../apps/app/src/components/promptbox/banner/AnimatedBody.test.tsx). Guards: [`catalog-manifest.test.ts`](../../../apps/app/src/components/ui/catalog-manifest.test.ts), [`design-tokens.test.ts`](../../../apps/app/src/components/ui/design-tokens.test.ts) |

Parts for the stack of cards above the composer: running commands, todos, workflows, the parent chat. Folded, the stack shows one row with layers behind it and a `+N` count; open, it shows every row and a collapse row at the bottom. The module gives you the parts and the focus handoff; you draw the rows.

## Use it for

- A list of related items above the composer that should take one row until someone opens it: running workflows (`apps/app/src/components/promptbox/banner/ThreadWorkflowStack.tsx:76`), background commands, todos.
- A single composer card that opens a body: `PromptStackChevron` or `PromptStackHoverChevron` as its trailing part (`ThreadWorkflowCard.tsx:83`).
- A plugin's own row above the composer, such as Workflows runs (`plugins/workflows/src/app.tsx:904`).

## Use something else when

| Situation | Use |
| --- | --- |
| A titled group on a page or panel that folds | [Section](section-header.md) |
| Content that opens over the page | [Popover](popover.md) |
| Browsing a long list | [Resource list](resource-list.md) |
| A message about the chat, such as a failure | [Notice](notice.md) |
| A running workflow's stages | [Workflow progress](workflow-progress.md) |

## Exports

| Export | Kind | Purpose |
| --- | --- | --- |
| `useDisclosureFocusHandoff` | hook | Moves focus to the collapse row when the stack opens from its row, and back to the row when it folds. |
| `PromptStackCollapseRow` | component (function) | The full-width button at the bottom of an open stack, with an up chevron. |
| `PromptStackPeekLayers` | component (function) | Draws one or two card edges behind a folded row to show that more rows are hidden. |
| `PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS` | class string | `"group/disclosure"`. Put it on the trigger row so `PromptStackHoverChevron` can react to its hover and focus. |
| `PromptStackHoverChevron` | component (function) | Trailing down chevron that shows only on hover or keyboard focus of the row. |
| `PromptStackChevron` | component (function) | Trailing down chevron that is always shown while folded. |
| `PromptStackCountSlot` | component (function) | Trailing `+N` pill for the number of hidden rows. |

## Props

No part passes native attributes through.

### `useDisclosureFocusHandoff(isExpanded, toggle)`

| Argument | Type | Effect |
| --- | --- | --- |
| `isExpanded` | `boolean` | The current open state. Focus moves in an effect after it changes. |
| `toggle` | `() => void` | Flips the open state. |

Returns:

| Field | Type | Use |
| --- | --- | --- |
| `triggerRef` | `RefObject<HTMLButtonElement \| null>` | `ref` of the folded row's button. |
| `collapseRef` | `RefObject<HTMLButtonElement \| null>` | `buttonRef` of `PromptStackCollapseRow`. |
| `onTriggerClick` | `() => void` | `onClick` of the row. When opening, it asks for focus on the collapse row. |
| `onCollapseClick` | `() => void` | `onCollapse` of the collapse row. It asks for focus on the row. |

Focus moves only when the change came through these two handlers. A change from elsewhere moves nothing.

### `PromptStackCollapseRow`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `buttonRef` | `RefObject<HTMLButtonElement \| null>` | required | Pass `collapseRef`. |
| `controlsId` | `string` | required | `aria-controls`: the id of the list it folds. |
| `label` | `string` | required | `aria-label`, such as "Collapse commands". |
| `onCollapse` | `() => void` | required | Pass `onCollapseClick`. |
| `className` | `string` | none | Merged last. |

It always sets `aria-expanded="true"`: it only exists while the stack is open.

### `PromptStackPeekLayers`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `hiddenCount` | `number` | required | Number of rows hidden behind the first. Clamped to 0 to 2 layers. 0 draws none. |
| `children` | `ReactNode` | required | The folded row. Drawn above the layers. |

### `PromptStackHoverChevron`, `PromptStackChevron`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `isExpanded` | `boolean` | required | When `true`, the chevron is removed but its 32 px slot stays, so the row does not shift. |

### `PromptStackCountSlot`

| Prop | Type | Default | Effect |
| --- | --- | --- | --- |
| `count` | `number` | required | Shown as `+{count}`. |

## Variants and sizes

Pick the trailing part by how many rows are hidden and how loud the control should be.

| Variant | Parts |
| --- | --- |
| Folded stack, two or more hidden | `PromptStackPeekLayers hiddenCount={2+}` and `PromptStackCountSlot` |
| Folded stack, one hidden | `PromptStackPeekLayers hiddenCount={1}` and `PromptStackCountSlot count={1}` |
| One row that opens a body, always shown | `PromptStackChevron` |
| One row that opens a body, quiet | `PromptStackHoverChevron` with `PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS` on the row. Never shown on touch. |

Sizes are the same on fine and coarse pointers unless a row says otherwise.

| Part | Size | Classes |
| --- | --- | --- |
| Row (yours) | at least 32 px high, 14 px side padding, `text-xs` | The example puts `flex min-h-8 w-full items-center px-3.5 text-xs` and `CONTEXT_CARD_CLASS` on the button itself. The app instead puts `PROMPT_STACK_CARD_HEADER_BUTTON_CLASS` (`flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-none px-3.5 py-1.5 text-xs text-foreground transition-colors hover:bg-background/80` plus `INSET_FOCUS_RING_CLASS`) on a button inside a `PromptStackCard` frame that carries `CONTEXT_CARD_CLASS` and `overflow-hidden` |
| Row surface | 16 px radius, 1 px border | `CONTEXT_CARD_CLASS`: `rounded-2xl border border-border bg-surface-raised-solid` |
| Trailing slot | 32 px wide, pulled 12 px into the row's right padding | `-mr-3 ml-auto flex w-8 shrink-0 items-center justify-center` |
| Chevrons | 14 px, `text-subtle-foreground` | `ChevronDown size-3.5` |
| Count pill | 16 px high, at least 16 px wide, 4 px side padding, full round, `text-2xs` (10 px, 11 px on a phone), tabular | `bg-surface-recessed text-subtle-foreground` |
| Collapse row | at least 24 px high, full width, 6 px radius, 14 px `ChevronUp` | `min-h-6 w-full rounded-md` |
| Peek, one layer | inset 8 px each side, 4 px below the row; wrapper `pb-1` | `inset-x-2 top-1 bottom-0` |
| Peek, two layers | back layer inset 16 px, 8 px lower; front layer inset 8 px, 4 px lower; wrapper `pb-2` | `inset-x-4 top-2 bottom-0`, `inset-x-2 top-1 bottom-1` |

`--surface-raised-solid` is ink 2.5% into canvas in light and dark.

## States

| State | How it looks | What drives it |
| --- | --- | --- |
| Rest, folded | One row, layers behind, `+N` or chevron | your `isExpanded={false}` |
| Hover | The row shades toward the page (`hover:bg-background/80`, yours). The hover chevron fades in over 150 ms. The collapse row fills with `bg-state-hover` and its icon turns `text-foreground`. | `:hover`, `group-hover/disclosure` |
| Pressed | No press style | none |
| Focus | 2 px ring inside the row (`INSET_FOCUS_RING_CLASS`, yours) and inside the collapse row. The hover chevron shows. | `:focus-visible`, `group-focus-visible/disclosure` |
| Open | Every row shows; chevrons are removed; the collapse row sits at the bottom | your `isExpanded={true}` |
| Disabled, selected, read-only, busy, error | None in the module. The app's rows show their own activity tone. | none |
| Forced colours | Row and layer borders become `CanvasText`; the focus ring is `Highlight`. | `theme.css` forced-colors block |

The collapse row's colour change runs over `--motion-duration-fast` (150 ms). The module does not animate the list; the app animates it with `getDisclosureRevealClass` (`ThreadWorkflowStack.tsx`) or `AnimatedDisclosureBody` (`AnimatedBody.tsx`, app only).

## Keyboard and screen readers

| Key | What it does |
| --- | --- |
| Tab | Moves to the row, then to the collapse row once the stack is open. |
| Return or Space | Opens the stack from the row, or folds it from the collapse row. |

- After a press, focus goes to the collapse row when the stack opens and back to the row when it folds.
- The layers are `aria-hidden` and carry `data-prompt-stack-peek`.
- You supply on the row's button: `type="button"`, `aria-expanded`, and an `aria-label` that says what is hidden and what pressing does ("3 commands running. Show all").
- You supply on the collapse row: `label` and `controlsId`, the id of the open list.
- The chevrons are `aria-hidden`. The count pill is plain text ("+2") with no label of its own; the row's `aria-label` replaces it.

## Touch and phones

- `PromptStackHoverChevron` is hidden on devices without hover (`[@media(hover:none)]:hidden`). Use `PromptStackChevron` or `PromptStackCountSlot` when touch users must see that the row opens.
- The collapse row stays 24 px high on a coarse pointer.
- Rows grow with their content; the app's rows are at least 32 px.

## Rules

Do:

- Draw each row with `CONTEXT_CARD_CLASS`, `min-h-8 px-3.5 text-xs`, and on the trigger add `hover:bg-background/80`, `INSET_FOCUS_RING_CLASS` and `PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS`, as in the example.
- Wire both buttons through `useDisclosureFocusHandoff`.
- Truncate the row text. The trailing slot keeps its width, so `+N` stays visible.
- Give the open list an `id` and pass it as `controlsId`.

Don't:

- Don't draw a trigger row without a focus ring.
- Don't use `PromptStackHoverChevron` as the only sign that a row opens on a touch-first surface.
- Don't wrap the stack in a [Card](card.md); the rows are the surface.

`className` on `PromptStackCollapseRow` may set margins. The other parts take no `className`.

## Tokens it uses

| Token | Utility | Used for |
| --- | --- | --- |
| `--surface-raised-solid` | `bg-surface-raised-solid` | Row and layer fill (through `CONTEXT_CARD_CLASS`) |
| `--border` | `border-border` | Row and layer border |
| `--surface-recessed` | `bg-surface-recessed` | Count pill |
| `--subtle-foreground` | `text-subtle-foreground` | Chevrons, count |
| `--muted-foreground`, `--foreground` | `text-muted-foreground`, `hover:text-foreground` | Collapse row icon |
| `--state-hover` | `hover:bg-state-hover` | Collapse row hover |
| `--background` | `hover:bg-background/80` | Row hover (yours) |
| `--ring` | `outline-ring/80` | Inset focus ring |
| `--text-2xs`, `--text-xs` | `text-2xs`, `text-xs` | Count, row text |
| `--motion-duration-fast` | `duration-(--motion-duration-fast)` | Collapse row colour, hover chevron fade |

Class tokens: `CONTEXT_CARD_CLASS` (`chrome-style-tokens`), `INSET_FOCUS_RING_CLASS` (`focus-ring`).

## Hand-written versions to replace

Family: [Composer stack](../migration/composer-stack.md). Recognise them by a composer row button with `min-h-8 … px-3 py-1.5 text-xs … hover:bg-background/80`, or a trailing chevron or `+N` pill written next to such a row. Regex over `.tsx` in `apps/app/src`, `plugins` and `standalone-plugins`: `hover:bg-background/80` (4 matches on 17 December 2026; one is the app's own row class).

| Site | What it is | Note |
| --- | --- | --- |
| `plugins/workflows/src/app.tsx:99` | `WORKFLOW_HEADER_BUTTON_CLASS` | No focus ring. Add `INSET_FOCUS_RING_CLASS`. |
| `plugins/workflows/src/app.tsx:1051` | Inline row class on a run's toggle | Same row look written again. No focus ring |
| `plugins/browser-automation/app.tsx:48` | `HEADER_BUTTON_CLASS` | No focus ring |
| `apps/app/src/components/promptbox/banner/prompt-stack-header.tsx:33` | `PromptStackDisclosureChevron` | Turns 180° instead of being removed; hover colour `text-foreground` |
| `apps/app/src/components/promptbox/banner/prompt-stack-header.tsx:51` | `PromptStackMoreCount`, "+N more" | 20 px pill in `bg-state-hover`, `font-medium`; differs from `PromptStackCountSlot` |
| `apps/app/src/components/promptbox/banner/prompt-stack-header.tsx:62` | `PromptStackTrailing` | Own trailing slot (`-mr-1.5 … gap-1.5 pl-1`) |
| `apps/app/src/components/promptbox/banner/QueuedMessagesList.tsx:2198` | Queued messages toggle | `focus-visible:ring-1` instead of the focus-ring token. [Focus rings](../migration/focus-rings.md) counts it. |

The three `prompt-stack-header.tsx` parts are used on six app lines (`ThreadPromptContextBanner.tsx` 199, 542, `ThreadBackgroundCommandsCard.tsx` 282, 287, `CollapsibleActiveStackCard.tsx:115`, `ThreadTodoCard.tsx:220`); the family counts them as variants B and C, which wait for the first [open question](#open-questions).

`apps/app/src/components/promptbox/banner/PromptStackCard.tsx:13` holds the app's row class (`PROMPT_STACK_CARD_HEADER_BUTTON_CLASS`), `PROMPT_STACK_CARD_ROW_HEIGHT = 32` and the `PromptStackCard` frame. 16 app files import them; nothing outside the app can, so plugins copy the row class, and all three copies leave out the focus ring. [Composer stack, Build first](../migration/composer-stack.md#build-first) moves the row class and height into this module. Until it lands, a plugin keeps its copy and adds `INSET_FOCUS_RING_CLASS` to it.

## Example

```tsx
import { useId, useState } from "react";
import { CONTEXT_CARD_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import { INSET_FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import {
  PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS,
  PromptStackCollapseRow,
  PromptStackCountSlot,
  PromptStackPeekLayers,
  useDisclosureFocusHandoff,
} from "@omnyo/shared-ui/prompt-stack-disclosure";

const ROW = `flex min-h-8 w-full items-center px-3.5 font-mono text-xs ${CONTEXT_CARD_CLASS}`;

export function RunningCommands({ commands }: { commands: string[] }) {
  const listId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const focus = useDisclosureFocusHandoff(isOpen, () => setIsOpen(!isOpen));
  const hidden = commands.length - 1;

  if (!isOpen) {
    return (
      <PromptStackPeekLayers hiddenCount={hidden}>
        <button
          ref={focus.triggerRef}
          type="button"
          aria-expanded="false"
          aria-label={`${commands.length} commands running. Show all`}
          onClick={focus.onTriggerClick}
          className={`${ROW} hover:bg-background/80 ${INSET_FOCUS_RING_CLASS} ${PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS}`}
        >
          <span className="truncate">{commands[0]}</span>
          <PromptStackCountSlot count={hidden} />
        </button>
      </PromptStackPeekLayers>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <div id={listId} className="flex flex-col gap-2">
        {commands.map((command) => (
          <div key={command} className={ROW}>
            {command}
          </div>
        ))}
      </div>
      <PromptStackCollapseRow
        buttonRef={focus.collapseRef}
        controlsId={listId}
        label="Collapse commands"
        onCollapse={focus.onCollapseClick}
      />
    </div>
  );
}
```

## Open questions

- **Owner:** The app keeps a second set of trailing parts in `prompt-stack-header.tsx` (`:33`, `:51`, `:62`): a chevron that turns 180° instead of disappearing and a 20 px "+N more" pill instead of the 16 px `+N` slot. Which should the stack do? The same question is on [Composer stack (migration), Open questions](../migration/composer-stack.md#open-questions). **Until decided:** use this module's `PromptStackChevron` and `PromptStackCountSlot`, as the catalog does, in new rows, and leave `prompt-stack-header.tsx` as it is.
- **Owner:** Stack rows hover to `bg-background/80` (yours, and the app's row class), while the collapse row here and `CONTEXT_CARD_TOGGLE_CLASS` hover to `bg-state-hover`. Should the stack have one hover? **Until decided:** keep `hover:bg-background/80` on rows.
- The collapse row is at least 24 px high on touch too (`min-h-6`, `prompt-stack-disclosure.tsx:7`), below the 36 to 44 px touch sizes used elsewhere. **Until decided:** use it as it is; don't resize it through a wrapper or `className`.
- `PromptStackCollapseRow` sets `aria-controls` (`:70`), but the caller's folded row has no list to point to, because the list is not rendered while folded. **Until decided:** give the folded row `aria-expanded` and an `aria-label` and no `aria-controls`; pass the open list's id to `controlsId` as before.
