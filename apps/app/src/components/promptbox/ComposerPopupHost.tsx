import { FLOATING_PLACEMENT } from "@omnyo/shared-ui/surface-styles";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import * as Popper from "@radix-ui/react-popper";
import { Portal } from "@radix-ui/react-portal";
import { useDismissOnOwnerHide, usePortalScopeProps } from "@/lib/portal-scope";
import { APP_OVERLAY_LAYER } from "@/components/ui/app-overlay-layers";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { ResponsiveDrawerShell } from "@omnyo/shared-ui/responsive-overlay";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  MOTION_DURATION_MS,
  TRANSITION_FALLBACK_SLACK_MS,
  FLOATING_POPOVER_MOTION,
} from "@omnyo/shared-ui/motion";

import type { QueuedEditorTypeaheadLayout } from "./queued-editor-typeahead-layout";

interface ComposerPopupHostProps {
  open: boolean;
  placement: "top" | "bottom";
  label: string;
  interactive: boolean;
  popupKey: string | null;
  popupRef: RefObject<HTMLDivElement | null>;
  composerRef: RefObject<HTMLElement | null>;
  onClose(restoreFocus: boolean): void;
  reportLayout: ((layout: QueuedEditorTypeaheadLayout) => void) | null;
  children: ReactNode;
}

interface RetainedPopup {
  placement: "top" | "bottom";
  children: ReactNode;
}

export function ComposerPopupHost(props: ComposerPopupHostProps) {
  const { open, label, interactive, popupRef, composerRef, onClose } = props;
  const compact = useIsCompactViewport();
  const drawer = interactive && compact;

  const exiting = useRetainedPopupExit(
    open && !drawer,
    props.placement,
    props.children,
  );

  useDismissOnOwnerHide(open || exiting.retained !== null, () => {
    exiting.finish();

    if (open) onClose(false);
  });

  useEffect(() => {
    if (!open || drawer) return;

    const dismissOutside = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;

      if (popupRef.current?.contains(event.target)) return;

      if (composerRef.current?.contains(event.target)) return;

      if (
        interactive &&
        event.target instanceof Element &&
        event.target.closest("[data-omnyo-context-menu]") !== null
      ) {
        return;
      }

      onClose(false);
    };

    document.addEventListener("pointerdown", dismissOutside, true);

    return () =>
      document.removeEventListener("pointerdown", dismissOutside, true);
  }, [composerRef, drawer, interactive, onClose, open, popupRef]);

  if (drawer) {
    return (
      <ResponsiveDrawerShell
        open={open}
        srLabel={label}
        onOpenChange={(next) => {
          if (!next) onClose(false);
        }}
        onAfterCloseAutoFocus={() => onClose(true)}
      >
        <ComposerPopupContent {...props} drawer />
      </ResponsiveDrawerShell>
    );
  }

  const surface = open ? props : exiting.retained;

  if (surface === null) return null;

  return (
    <AnchoredComposerPopup
      {...props}
      placement={surface.placement}
      onExitEnd={open ? undefined : exiting.finish}
    >
      {surface.children}
    </AnchoredComposerPopup>
  );
}

function composerCollisionBoundaries(composer: HTMLElement | null) {
  if (!composer) return [];

  const edges: Element[] = [];

  for (
    let element = composer.parentElement;
    element && element !== document.body;
    element = element.parentElement
  ) {
    if (
      element.matches(
        "[data-page-scroll-viewport], [data-app-content-shell], [data-split-pane-id], [data-thread-window]",
      )
    ) {
      edges.push(element);
      continue;
    }

    const { overflowX, overflowY, overflow } = getComputedStyle(element);

    if (
      [overflowX, overflowY, overflow].some((value) =>
        /^(auto|clip|hidden|scroll)$/u.test(value),
      )
    ) {
      edges.push(element);
    }
  }

  return edges;
}

function AnchoredComposerPopup(
  props: ComposerPopupHostProps & { onExitEnd?: () => void },
) {
  const {
    composerRef,
    interactive,
    label,
    onClose,
    onExitEnd,
    open,
    placement,
  } = props;

  const portalScopeProps = usePortalScopeProps();

  const [placementTarget, setPlacementTarget] = useState<{
    anchor: HTMLElement;
    collisionBoundary: Element[];
    portalContainer: HTMLElement;
  } | null>(null);

  // INVARIANT: The enclosing form attaches its ref after child layout effects.
  useEffect(() => {
    const anchor = composerRef.current;

    if (anchor)
      setPlacementTarget({
        anchor,
        collisionBoundary: composerCollisionBoundaries(anchor),

        portalContainer:
          anchor.closest<HTMLElement>(
            '[role="dialog"], [role="alertdialog"], dialog[open]',
          ) ?? anchor.ownerDocument.body,
      });
  }, [composerRef]);

  useEffect(() => {
    const composer = composerRef.current;

    if (!open || !composer) return;

    const observer = new IntersectionObserver(([entry]) => {
      if (entry && !entry.isIntersecting) onClose(false);
    });

    observer.observe(composer);

    return () => observer.disconnect();
  }, [composerRef, onClose, open]);

  if (!placementTarget) return null;

  // INVARIANT: Only the composer handles Escape while the menu exits.

  return (
    <Popper.Root>
      <Popper.Anchor virtualRef={{ current: placementTarget.anchor }} />
      <Portal asChild container={placementTarget.portalContainer}>
        <Popper.Content
          data-state={open ? "open" : "closed"}
          {...portalScopeProps}
          role={interactive && open ? "dialog" : "presentation"}
          aria-label={interactive && open ? label : undefined}
          aria-hidden={open ? undefined : true}
          inert={!open}
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget) onExitEnd?.();
          }}
          side={placement}
          sideOffset={FLOATING_PLACEMENT.gap.detached}
          collisionBoundary={placementTarget.collisionBoundary}
          collisionPadding={FLOATING_PLACEMENT.edge.standard}
          sticky="always"
          updatePositionStrategy="optimized"
          className={cn(
            "w-(--radix-popper-anchor-width) max-w-[max(0px,var(--radix-popper-available-width))] origin-(--radix-popper-transform-origin)",
            FLOATING_POPOVER_MOTION,
            !open && "pointer-events-none animate-out fill-mode-forwards",
          )}
          style={{ zIndex: APP_OVERLAY_LAYER.sharedPortaledOverlay }}
        >
          <ComposerPopupContent {...props} drawer={false} />
        </Popper.Content>
      </Portal>
    </Popper.Root>
  );
}

function useRetainedPopupExit(
  open: boolean,
  placement: "top" | "bottom",
  children: ReactNode,
): { retained: RetainedPopup | null; finish: () => void } {
  const lastOpenRef = useRef<RetainedPopup | null>(null);
  const [wasOpen, setWasOpen] = useState(open);
  const [retained, setRetained] = useState<RetainedPopup | null>(null);

  if (open !== wasOpen) {
    setWasOpen(open);
    setRetained(open ? null : lastOpenRef.current);
  }

  useLayoutEffect(() => {
    if (open) lastOpenRef.current = { placement, children };
  }, [children, open, placement]);

  useEffect(() => {
    if (retained === null) return;

    const timeout = window.setTimeout(
      () => setRetained(null),
      MOTION_DURATION_MS.dismiss + TRANSITION_FALLBACK_SLACK_MS,
    );

    return () => window.clearTimeout(timeout);
  }, [retained]);

  return {
    retained,
    finish: () => {
      lastOpenRef.current = null;
      setRetained(null);
    },
  };
}

function ComposerPopupContent({
  open,
  drawer,
  interactive,
  popupKey,
  popupRef,
  reportLayout,
  children,
}: ComposerPopupHostProps & { drawer: boolean }) {
  useEffect(() => {
    const content = popupRef.current;

    if (!content || !open || !interactive) return;

    const focusFirst = () => {
      if (content.contains(document.activeElement)) return true;

      const firstInput = content.querySelector<HTMLElement>(
        'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [tabindex="0"]',
      );

      if (!firstInput) return false;
      firstInput.focus({ preventScroll: true });

      if (
        firstInput instanceof HTMLInputElement &&
        firstInput.value.length > 0 &&
        (firstInput.type === "text" || firstInput.type === "search")
      ) {
        const end = firstInput.value.length;
        firstInput.setSelectionRange(end, end);
      }

      return true;
    };

    let observer: MutationObserver | null = null;

    const frame = window.requestAnimationFrame(() => {
      if (focusFirst() || typeof MutationObserver === "undefined") return;

      observer = new MutationObserver(() => {
        if (focusFirst()) {
          observer?.disconnect();
          observer = null;
        }
      });
      observer.observe(content, { childList: true, subtree: true });
    });

    return () => {
      window.cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [interactive, open, popupKey, popupRef]);

  useLayoutEffect(() => {
    const content = popupRef.current;

    if (!content || !open || !reportLayout) return;

    const report = () =>
      reportLayout({
        height: content.getBoundingClientRect().height,
        isOpen: true,
      });

    report();

    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(report);

    observer?.observe(content);

    return () => {
      observer?.disconnect();
      reportLayout({ height: 0, isOpen: false });
    };
  }, [open, popupRef, reportLayout]);

  return (
    <div
      ref={open ? popupRef : undefined}
      data-promptbox-typeahead-menu={open ? "" : undefined}
      className={
        drawer
          ? undefined
          : interactive
            ? "omnyo-glass-popover max-h-[max(0px,var(--radix-popper-available-height))] overflow-auto rounded-xl [--promptbox-typeahead-max-height:max(0px,var(--radix-popper-available-height))]"
            : "omnyo-glass-popover rounded-xl [--promptbox-typeahead-max-height:max(0px,var(--radix-popper-available-height))]"
      }
    >
      {children}
    </div>
  );
}
