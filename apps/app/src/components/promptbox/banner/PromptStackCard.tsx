import { type CSSProperties, type ReactNode, type Ref } from "react";
import { INSET_FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { cn } from "@omnyo/shared-ui/lib/utils";

import {
  CONTEXT_CARD_CLASS,
  CONTEXT_CARD_INSET_CLASS,
  CONTEXT_CARD_SEGMENT_CLASS,
} from "@omnyo/shared-ui/chrome-style-tokens";

export const PROMPT_STACK_CARD_ROW_HEIGHT = 32;

export const PROMPT_CONTEXT_BANNER_COLLAPSED_HEIGHT = 35;

export const PROMPT_STACK_CARD_HEADER_BUTTON_CLASS = cn(
  "flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-none px-3.5 py-1.5 text-xs text-foreground transition-colors hover:bg-background/80",
  INSET_FOCUS_RING_CLASS,
);

export const PROMPT_STACK_INLAY_INSET_CLASS = CONTEXT_CARD_INSET_CLASS;

export const PROMPT_STACK_INLAY_SEGMENT_CLASS = CONTEXT_CARD_SEGMENT_CLASS;

export const PROMPT_STACK_EDGE_CARET_BUTTON_WIDTH_CLASS = "w-6 px-0";

const BASE_CHROME = CONTEXT_CARD_CLASS;

export interface PromptStackCardProps {
  children: ReactNode;
  ariaLabel?: string;
  className?: string;
  rootRef?: Ref<HTMLElement>;
  style?: CSSProperties;
  attachedToComposer?: boolean;
}

export function PromptStackCard({
  children,
  ariaLabel,
  className,
  rootRef,
  style,
  attachedToComposer = false,
}: PromptStackCardProps) {
  if (ariaLabel) {
    return (
      <section
        data-queue-attached={attachedToComposer ? "" : undefined}
        ref={rootRef}
        aria-label={ariaLabel}
        className={cn(BASE_CHROME, className)}
        style={style}
      >
        {children}
      </section>
    );
  }

  return (
    <div
      ref={rootRef as Ref<HTMLDivElement>}
      className={cn(BASE_CHROME, className)}
      style={style}
    >
      {children}
    </div>
  );
}
