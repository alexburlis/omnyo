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

const COMMANDS = ["pnpm test --watch", "pnpm dev:web", "tail -f server.log"];

const ROW = `flex min-h-8 w-full items-center px-3.5 font-mono text-xs ${CONTEXT_CARD_CLASS}`;

export function PromptStackExample() {
  const listId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const focus = useDisclosureFocusHandoff(isOpen, () => setIsOpen(!isOpen));
  const hidden = COMMANDS.length - 1;

  if (!isOpen) {
    return (
      <PromptStackPeekLayers hiddenCount={hidden}>
        <button
          ref={focus.triggerRef}
          type="button"
          aria-expanded="false"
          aria-label={`${COMMANDS.length} commands running. Show all`}
          onClick={focus.onTriggerClick}
          className={`${ROW} hover:bg-background/80 ${INSET_FOCUS_RING_CLASS} ${PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS}`}
        >
          <span className="truncate">{COMMANDS[0]}</span>
          <PromptStackCountSlot count={hidden} />
        </button>
      </PromptStackPeekLayers>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <div id={listId} className="flex flex-col gap-2">
        {COMMANDS.map((command) => (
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
