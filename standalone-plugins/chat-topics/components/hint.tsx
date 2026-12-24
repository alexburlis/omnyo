import { useEffect, useRef, useState, type ReactElement } from "react";
import { HOVER_DELAY_MS } from "@omnyo/shared-ui/motion";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@omnyo/shared-ui/tooltip";

const overlaySelector =
  ':is([aria-modal="true"], [data-omnyo-portaled-overlay]:is([role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"])):not([data-state="closed"], [data-omnyo-retention-hidden], [hidden], [inert])';

export function hasOverlayPeer(anchor: HTMLElement, ownPanel?: HTMLElement | null) {
  return Array.from(anchor.ownerDocument.querySelectorAll(overlaySelector)).some(
    (surface) =>
      surface !== ownPanel &&
      !surface.contains(anchor) &&
      surface.closest("[data-omnyo-retention-hidden], [inert], [hidden]") === null,
  );
}

export function observeOverlayPeer(check: () => void) {
  const observer = new MutationObserver(check);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["data-state", "data-omnyo-retention-hidden", "aria-modal", "hidden", "inert"],
  });
  check();

  return () => observer.disconnect();
}

export function ChipHint({ text, children }: { text: string; children: ReactElement }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!open) return;

    return observeOverlayPeer(() => {
      if (!anchor.current || hasOverlayPeer(anchor.current)) setOpen(false);
    });
  }, [open]);

  return (
    <TooltipProvider delayDuration={HOVER_DELAY_MS.hint} disableHoverableContent>
      <Tooltip
        open={open}
        onOpenChange={(next) =>
          setOpen(next && !!anchor.current && !hasOverlayPeer(anchor.current))
        }
      >
        <TooltipTrigger
          asChild
          ref={(element) => {
            anchor.current = element;
          }}
        >
          {children}
        </TooltipTrigger>
        <TooltipContent className="pointer-events-none text-start whitespace-normal" aria-hidden>
          {text}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
