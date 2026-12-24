import { type CSSProperties, type ReactNode, type Ref } from "react";
import { INSET_FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { cn } from "@omnyo/shared-ui/lib/utils";

import {
  CONTEXT_CARD_CLASS,
  CONTEXT_CARD_INSET_CLASS,
  CONTEXT_CARD_SEGMENT_CLASS,
} from "@omnyo/shared-ui/chrome-style-tokens";

export const PROMPT_STACK_CARD_ROW_HEIGHT = 32;

export const PROMPT_STACK_CARD_HEADER_BUTTON_CLASS = cn(
  "flex min-h-8 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-none px-3.5 py-1.5 text-xs text-foreground transition-colors hover:bg-background/80",
  INSET_FOCUS_RING_CLASS,
);

export const PROMPT_STACK_INLAY_INSET_CLASS = CONTEXT_CARD_INSET_CLASS;

export const PROMPT_STACK_INLAY_SEGMENT_CLASS = CONTEXT_CARD_SEGMENT_CLASS;

export type PromptStackCardTone =
  | "neutral"
  | "error"
  | "warning"
  | "info"
  | "success";

export interface PromptStackCardProps {
  children: ReactNode;
  ariaLabel?: string;
  className?: string;
  rootRef?: Ref<HTMLElement>;
  style?: CSSProperties;
  attachedToComposer?: boolean;
  tone?: PromptStackCardTone;
}

export function PromptStackCard({
  children,
  ariaLabel,
  className,
  rootRef,
  style,
  attachedToComposer = false,
  tone = "neutral",
}: PromptStackCardProps) {
  const card = {
    "data-composer-card": "",
    "data-composer-card-tone": tone,
    "data-queue-attached": attachedToComposer ? "" : undefined,
    className: cn(CONTEXT_CARD_CLASS, attachedToComposer && "pb-3", className),
    style,
  };

  return ariaLabel ? (
    <section {...card} ref={rootRef} aria-label={ariaLabel}>
      {children}
    </section>
  ) : (
    <div {...card} ref={rootRef as Ref<HTMLDivElement>}>
      {children}
    </div>
  );
}
