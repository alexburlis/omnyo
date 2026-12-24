import {
  FLOATING_PLACEMENT,
  FLOATING_PANEL_CLASS,
  COMPACT_PANEL_CLASS,
} from "./surface-styles.js";
import * as React from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";

import { cn } from "../../lib/utils";
import { usePortalScopeProps } from "../../lib/portal-scope";
import {
  COMPACT_SHEET_CONTENT_STYLE,
  createResponsiveOverlayRoot,
  createResponsiveOverlayTrigger,
  createSimpleOverlayContext,
  ResponsiveDrawerShell,
  stripRadixContentProps,
} from "./responsive-overlay.js";
import { usePointerCoarse } from "./hooks/use-pointer-coarse.js";
import { FLOATING_POPOVER_MOTION } from "./motion.js";

const ResponsivePopoverContext = createSimpleOverlayContext();

function useResponsivePopover() {
  return React.useContext(ResponsivePopoverContext);
}

const Popover = createResponsiveOverlayRoot(
  PopoverPrimitive.Root,
  ResponsivePopoverContext,
);

const PopoverTrigger = createResponsiveOverlayTrigger(
  PopoverPrimitive.Trigger,
  useResponsivePopover,
  "dialog",
  "PopoverTrigger",
);

const PopoverContent = React.forwardRef<
  HTMLDivElement,
  React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content> & {
    dismissOnOutsideInteraction?: boolean;
    mobileTitle?: string;
    mobileClassName?: string;
    onMobileContentAnimationEnd?: (open: boolean) => void;
    autoFocusRef?: React.RefObject<HTMLElement | null>;
  }
>(
  (
    {
      className,
      align = FLOATING_PLACEMENT.align,
      sideOffset = FLOATING_PLACEMENT.sideOffset,
      children,
      dismissOnOutsideInteraction = true,
      onInteractOutside,
      mobileTitle,
      mobileClassName,
      onMobileContentAnimationEnd,
      onOpenAutoFocus,
      autoFocusRef,
      ...props
    },
    ref,
  ) => {
    const { isCompactViewport, open, onOpenChange } = useResponsivePopover();
    const isPointerCoarse = usePointerCoarse();
    const scopeProps = usePortalScopeProps();

    React.useEffect(() => {
      if (!open || isCompactViewport || isPointerCoarse || !autoFocusRef)
        return;

      const frame = window.requestAnimationFrame(() => {
        const target = autoFocusRef.current;
        target?.focus();

        if (target instanceof HTMLInputElement) target.select();
      });

      return () => window.cancelAnimationFrame(frame);
    }, [autoFocusRef, isCompactViewport, isPointerCoarse, open]);

    if (isCompactViewport) {
      const { style, ...domProps } = stripRadixContentProps(props);

      return (
        <ResponsiveDrawerShell
          open={open}
          onOpenChange={onOpenChange}
          srLabel={mobileTitle ?? "Options"}
          closeOnBackdropClick={dismissOnOutsideInteraction}
          contentClassName={mobileClassName}
          onContentAnimationEnd={onMobileContentAnimationEnd}
          onEscapeKeyDown={props.onEscapeKeyDown}
          onPointerDownOutside={props.onPointerDownOutside}
          onInteractOutside={onInteractOutside}
        >
          <div
            ref={ref}
            className={cn(COMPACT_PANEL_CLASS, className)}
            {...domProps}
            style={{ ...style, ...COMPACT_SHEET_CONTENT_STYLE }}
          >
            {children}
          </div>
        </ResponsiveDrawerShell>
      );
    }

    return (
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          ref={ref}
          {...scopeProps}
          side={FLOATING_PLACEMENT.side}
          avoidCollisions={FLOATING_PLACEMENT.avoidCollisions}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={FLOATING_PLACEMENT.collisionPadding}
          onOpenAutoFocus={(event) => {
            if (isPointerCoarse || autoFocusRef) event.preventDefault();

            if (!isPointerCoarse) onOpenAutoFocus?.(event);
          }}
          className={cn(
            FLOATING_PANEL_CLASS,
            "w-96 origin-(--radix-popover-content-transform-origin)",
            FLOATING_POPOVER_MOTION,
            className,
          )}
          {...props}
          onInteractOutside={(event) => {
            if (!dismissOnOutsideInteraction) event.preventDefault();
            onInteractOutside?.(event);
          }}
        >
          {children}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    );
  },
);

PopoverContent.displayName = "PopoverContent";

const PopoverAnchor = React.forwardRef<
  React.ComponentRef<typeof PopoverPrimitive.Anchor>,
  React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Anchor>
>(({ children, ...props }, ref) => {
  const { isCompactViewport } = useResponsivePopover();

  if (isCompactViewport) {
    return <>{children}</>;
  }

  return (
    <PopoverPrimitive.Anchor ref={ref} {...props}>
      {children}
    </PopoverPrimitive.Anchor>
  );
});

PopoverAnchor.displayName = "PopoverAnchor";

export { Popover, PopoverTrigger, PopoverContent, PopoverAnchor };
