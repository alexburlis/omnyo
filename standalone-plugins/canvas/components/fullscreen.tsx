import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Dialog, DialogContent, DialogTitle } from "@omnyo/shared-ui/dialog";

const keepsEscape =
  ".cnv-workbench, input, textarea, select, [contenteditable]:not([contenteditable='false'])";

export function CanvasFullScreen({
  opener,
  label = "Canvas",
  fallbackFocus = ".cnv-header-button",
  onClose,
  children,
}: {
  opener: HTMLElement | null;
  label?: string;
  fallbackFocus?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    return () => {
      requestAnimationFrame(() => {
        const active = document.activeElement;

        if (active && active !== document.body && !panel.current?.contains(active)) return;

        const target = opener?.isConnected
          ? opener
          : ((opener?.id ? document.getElementById(opener.id) : null) ??
            document.querySelector<HTMLElement>(fallbackFocus));

        target?.focus({ preventScroll: true });
      });
    };
  }, [opener, fallbackFocus]);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        ref={panel}
        aria-modal="true"
        aria-describedby={undefined}
        hideCloseButton
        compactContentClassName="cnv-fullscreen-sheet mt-0 h-dvh max-h-[calc(100dvh-var(--omnyo-drawer-keyboard-inset,0px))] rounded-none border-none"
        className="cnv-fullscreen inset-0 flex h-full w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none bg-background p-0"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          panel.current?.focus({ preventScroll: true });
        }}
        onPointerDownOutside={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (event.target instanceof Element && event.target.closest(keepsEscape))
            event.preventDefault();
        }}
      >
        <DialogTitle className="sr-only">{label}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  );
}
