import * as React from "react";
import { createPortal } from "react-dom";
import { Slot } from "@radix-ui/react-slot";

import {
  blurActiveKeyboardInputBeforeOverlayOpen,
  blurActiveKeyboardInputBeforeOverlayClose,
  blurActiveKeyboardInputWithin,
  getOverlayTriggerClassName,
  isLastInputKeyboard,
  preventOverlayTriggerSelection,
} from "./overlay-trigger.js";
import { useIsCompactViewport } from "./hooks/use-compact-viewport.js";
import { usePointerCoarse } from "./hooks/use-pointer-coarse.js";
import {
  dragSettleTransition,
  getDragSettleMs,
  MOTION_DURATION_MS,
  MOTION_EASE,
  TRANSITION_FALLBACK_SLACK_MS,
  usePrefersReducedMotion,
} from "./motion.js";
import {
  useDismissOnOwnerHide,
  usePortalScopeProps,
} from "../../lib/portal-scope.js";
import { cn } from "../../lib/utils.js";

export interface ResponsiveOverlayContextValue {
  isCompactViewport: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const RESPONSIVE_DRAWER_REALIZE_FALLBACK_MS = 120;

export const COMPACT_SHEET_CONTENT_STYLE: React.CSSProperties = {
  width: "auto",
  minWidth: "auto",
  maxWidth: "none",
};

const DRAWER_KEYBOARD_INSET_PROPERTY = "--omnyo-drawer-keyboard-inset";

const DRAWER_KEYBOARD_MIN_OVERLAP_PX = 80;

function resetDrawerKeyboardStyles(drawerElement: HTMLElement | null): void {
  if (drawerElement === null) return;

  drawerElement.style.height = "";
  drawerElement.style.bottom = "";
  drawerElement.style.removeProperty(DRAWER_KEYBOARD_INSET_PROPERTY);
}

export function measureDrawerKeyboardOverlap({
  layoutViewportHeight,
  visualViewportHeight,
  visualViewportOffsetTop,
}: {
  layoutViewportHeight: number;
  visualViewportHeight: number;
  visualViewportOffsetTop: number;
}): number {
  const overlap = Math.round(
    layoutViewportHeight - (visualViewportHeight + visualViewportOffsetTop),
  );

  return overlap >= DRAWER_KEYBOARD_MIN_OVERLAP_PX ? overlap : 0;
}

function useDrawerKeyboardInset(
  panelRef: React.RefObject<HTMLElement | null>,
  open: boolean,
): void {
  React.useEffect(() => {
    const panel = panelRef.current;
    const visualViewport = window.visualViewport;

    if (panel === null || !open || !visualViewport) return;

    let animationFrame: number | null = null;

    const applyInset = () => {
      animationFrame = null;

      if (visualViewport.scale !== 1) {
        resetDrawerKeyboardStyles(panel);

        return;
      }

      const overlap = measureDrawerKeyboardOverlap({
        layoutViewportHeight: panel.ownerDocument.documentElement.clientHeight,
        visualViewportHeight: visualViewport.height,
        visualViewportOffsetTop: visualViewport.offsetTop,
      });

      if (overlap === 0) {
        panel.style.bottom = "";
        panel.style.removeProperty(DRAWER_KEYBOARD_INSET_PROPERTY);

        return;
      }

      panel.style.bottom = `${overlap}px`;
      panel.style.setProperty(DRAWER_KEYBOARD_INSET_PROPERTY, `${overlap}px`);
    };

    const scheduleUpdate = () => {
      if (animationFrame !== null) {
        window.cancelAnimationFrame(animationFrame);
      }

      animationFrame = window.requestAnimationFrame(applyInset);
    };

    applyInset();
    visualViewport.addEventListener("resize", scheduleUpdate);
    visualViewport.addEventListener("scroll", scheduleUpdate);

    return () => {
      visualViewport.removeEventListener("resize", scheduleUpdate);
      visualViewport.removeEventListener("scroll", scheduleUpdate);

      if (animationFrame !== null) {
        window.cancelAnimationFrame(animationFrame);
      }

      resetDrawerKeyboardStyles(panel);
    };
  }, [open, panelRef]);
}

type OverlayPresentation = "floating" | "responsive-on-open";

export function useResponsiveOverlayBehavior(observeViewport = true) {
  const presentation = useIsCompactViewport(observeViewport)
    ? "drawer"
    : "floating";

  const isPointerCoarse = usePointerCoarse();

  return {
    presentation,
    supportsHover: presentation === "floating" && !isPointerCoarse,
  };
}

export function useResponsiveRoot(
  controlledOpen: boolean | undefined,
  controlledOnChange: ((open: boolean) => void) | undefined,
  defaultOpen: boolean = false,
  presentationOverride?: OverlayPresentation,
): ResponsiveOverlayContextValue {
  const [internalOpen, setInternalOpen] = React.useState(defaultOpen);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;

  const { presentation } = useResponsiveOverlayBehavior(
    open || presentationOverride !== "responsive-on-open",
  );

  const isCompactViewport =
    presentationOverride !== "floating" && presentation === "drawer";

  const onOpenChange = React.useCallback(
    (next: boolean) => {
      if (open && !next && isCompactViewport) {
        blurActiveKeyboardInputBeforeOverlayClose();
      }

      if (!isControlled) {
        setInternalOpen(next);
      }

      controlledOnChange?.(next);
    },
    [isCompactViewport, isControlled, controlledOnChange, open],
  );

  return React.useMemo(
    () => ({ isCompactViewport, open, onOpenChange }),
    [isCompactViewport, open, onOpenChange],
  );
}

interface MobileTriggerProps {
  asChild?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  haspopup: "menu" | "dialog";
  children: React.ReactNode;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
}

export const MobileTrigger = React.forwardRef<
  HTMLButtonElement,
  MobileTriggerProps &
    Omit<
      React.ButtonHTMLAttributes<HTMLButtonElement>,
      keyof MobileTriggerProps
    >
>(
  (
    {
      asChild,
      open,
      onOpenChange,
      haspopup,
      onClick,
      children,
      className,
      ...domProps
    },
    ref,
  ) => {
    const triggerClassName = getOverlayTriggerClassName(className);

    const handleClick: React.MouseEventHandler<HTMLButtonElement> = (e) => {
      onClick?.(e);

      if (!e.defaultPrevented) {
        if (!open) {
          blurActiveKeyboardInputBeforeOverlayOpen();
        }

        onOpenChange(!open);
      }
    };

    const ariaProps = {
      "aria-expanded": open,
      "aria-haspopup": haspopup,
      "data-state": open ? "open" : "closed",
    } as const;

    if (asChild) {
      return (
        <Slot
          ref={ref}
          onClick={handleClick}
          onMouseDown={preventOverlayTriggerSelection}
          className={triggerClassName}
          {...ariaProps}
          {...domProps}
        >
          {children}
        </Slot>
      );
    }

    return (
      <button
        ref={ref}
        type="button"
        onClick={handleClick}
        onMouseDown={preventOverlayTriggerSelection}
        className={triggerClassName}
        {...ariaProps}
        {...domProps}
      >
        {children}
      </button>
    );
  },
);

MobileTrigger.displayName = "MobileTrigger";

const RADIX_CONTENT_PROP_NAMES = [
  "side",
  "sideOffset",
  "align",
  "alignOffset",
  "collisionPadding",
  "collisionBoundary",
  "arrowPadding",
  "sticky",
  "hideWhenDetached",
  "avoidCollisions",
  "onOpenAutoFocus",
  "onCloseAutoFocus",
  "onEscapeKeyDown",
  "onPointerDownOutside",
  "onFocusOutside",
  "onInteractOutside",
] as const;

type RadixContentPropName = (typeof RADIX_CONTENT_PROP_NAMES)[number];

const RADIX_CONTENT_KEYS: ReadonlySet<string> = new Set(
  RADIX_CONTENT_PROP_NAMES,
);

export function stripRadixContentProps<T extends Record<string, unknown>>(
  props: T,
): Omit<T, RadixContentPropName> {
  const result = {} as Record<string, unknown>;

  for (const key of Object.keys(props)) {
    if (!RADIX_CONTENT_KEYS.has(key)) {
      result[key] = props[key];
    }
  }

  return result as Omit<T, RadixContentPropName>;
}

type DrawerPointerDownOutsideEvent = CustomEvent<{
  originalEvent: PointerEvent;
}>;

interface DrawerDismissalHandlers {
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  onPointerDownOutside?: (event: DrawerPointerDownOutsideEvent) => void;
  onInteractOutside?: (event: DrawerPointerDownOutsideEvent) => void;
}

interface ResponsiveDrawerShellProps extends DrawerDismissalHandlers {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  closeOnBackdropClick?: boolean;
  onAfterCloseAutoFocus?: () => void;
  srLabel?: string;
  labelledBy?: string;
  describedBy?: string;
  contentClassName?: string;
  motionDurationMs?: number;
  animateClose?: boolean;
  portalPluginId?: string;
  onContentAnimationEnd?: (open: boolean) => void;
  children: React.ReactNode;
}

export function useResponsiveDrawerRealization({
  open,
  enabled = true,
}: {
  open: boolean;
  enabled?: boolean;
}): { isContentRealized: boolean; realizeContent: () => void } {
  const [isContentRealized, setIsContentRealized] = React.useState(false);

  const realizeContent = React.useCallback(
    () => setIsContentRealized(true),
    [],
  );

  React.useEffect(() => {
    if (!enabled || !open || isContentRealized) {
      return;
    }

    let firstFrame: number | null = null;
    let secondFrame: number | null = null;
    firstFrame = window.requestAnimationFrame(() => {
      firstFrame = null;
      secondFrame = window.requestAnimationFrame(() => {
        secondFrame = null;
        realizeContent();
      });
    });

    const fallback = window.setTimeout(
      realizeContent,
      RESPONSIVE_DRAWER_REALIZE_FALLBACK_MS,
    );

    return () => {
      if (firstFrame !== null) {
        window.cancelAnimationFrame(firstFrame);
      }

      if (secondFrame !== null) {
        window.cancelAnimationFrame(secondFrame);
      }

      window.clearTimeout(fallback);
    };
  }, [enabled, isContentRealized, open, realizeContent]);

  return {
    isContentRealized: enabled && isContentRealized,
    realizeContent,
  };
}

export function handleDesktopOverlayCloseAutoFocus(
  event: Event,
  onCloseAutoFocus?: (event: Event) => void,
): void {
  const focusTaken =
    document.activeElement !== null && document.activeElement !== document.body;

  if (!isLastInputKeyboard() || focusTaken) {
    event.preventDefault();
  }

  onCloseAutoFocus?.(event);
}

export function createResponsiveOverlayRoot<
  T extends {
    children?: React.ReactNode;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    defaultOpen?: boolean;
  },
>(
  PrimitiveRoot: React.ComponentType<T>,
  Context: React.Context<ResponsiveOverlayContextValue>,
) {
  return function ResponsiveRoot({
    children,
    open: controlledOpen,
    onOpenChange: controlledOnChange,
    defaultOpen,
    presentation,
    ...props
  }: T & { presentation?: OverlayPresentation }) {
    const ctx = useResponsiveRoot(
      controlledOpen,
      controlledOnChange,
      defaultOpen,
      presentation,
    );

    useDismissOnOwnerHide(ctx.open, () => ctx.onOpenChange(false));

    if (ctx.isCompactViewport) {
      return <Context.Provider value={ctx}>{children}</Context.Provider>;
    }

    return (
      <PrimitiveRoot
        {...({
          ...props,
          open: ctx.open,
          onOpenChange: ctx.onOpenChange,
        } as T)}
      >
        <Context.Provider value={ctx}>{children}</Context.Provider>
      </PrimitiveRoot>
    );
  };
}

export function createResponsiveOverlayTrigger(
  PrimitiveTrigger: React.ComponentType<
    React.ButtonHTMLAttributes<HTMLButtonElement> &
      React.RefAttributes<HTMLButtonElement> & { asChild?: boolean }
  >,
  useOverlay: () => ResponsiveOverlayContextValue,
  haspopup: "menu" | "dialog",
  displayName: string,
) {
  const Trigger = React.forwardRef<
    HTMLButtonElement,
    React.ComponentPropsWithoutRef<typeof PrimitiveTrigger>
  >(({ asChild, children, className, onMouseDown, ...props }, ref) => {
    const { isCompactViewport, open, onOpenChange } = useOverlay();

    if (isCompactViewport) {
      return (
        <MobileTrigger
          ref={ref}
          asChild={asChild}
          open={open}
          onOpenChange={onOpenChange}
          haspopup={haspopup}
          className={className}
          {...props}
        >
          {children}
        </MobileTrigger>
      );
    }

    return (
      <PrimitiveTrigger
        ref={ref}
        asChild={asChild}
        className={getOverlayTriggerClassName(className)}
        onMouseDown={(event) => {
          if (!open) {
            blurActiveKeyboardInputBeforeOverlayOpen();
          }

          preventOverlayTriggerSelection(event);
          onMouseDown?.(event);
        }}
        {...props}
      >
        {children}
      </PrimitiveTrigger>
    );
  });

  Trigger.displayName = displayName;

  return Trigger;
}

export function createSimpleOverlayContext() {
  return React.createContext<ResponsiveOverlayContextValue>({
    isCompactViewport: false,
    open: false,
    onOpenChange: () => {},
  });
}

export function ResponsiveDrawerShell({
  open,
  onOpenChange,
  onAfterCloseAutoFocus,
  closeOnBackdropClick = true,
  srLabel,
  labelledBy,
  describedBy,
  contentClassName,
  motionDurationMs,
  animateClose,
  portalPluginId,
  onContentAnimationEnd,
  onEscapeKeyDown,
  onPointerDownOutside,
  onInteractOutside,
  children,
}: ResponsiveDrawerShellProps) {
  const { isContentRealized } = useResponsiveDrawerRealization({ open });

  if (!open && !isContentRealized) {
    return null;
  }

  return (
    <PersistentResponsiveDrawerShell
      open={open}
      presented={isContentRealized}
      onOpenChange={onOpenChange}
      onAfterCloseAutoFocus={onAfterCloseAutoFocus}
      closeOnBackdropClick={closeOnBackdropClick}
      srLabel={srLabel}
      labelledBy={labelledBy}
      describedBy={describedBy}
      contentClassName={contentClassName}
      motionDurationMs={motionDurationMs}
      animateClose={animateClose}
      portalPluginId={portalPluginId}
      onContentAnimationEnd={onContentAnimationEnd}
      onEscapeKeyDown={onEscapeKeyDown}
      onPointerDownOutside={onPointerDownOutside}
      onInteractOutside={onInteractOutside}
    >
      {isContentRealized ? (
        children
      ) : (
        <div
          aria-hidden="true"
          className="min-h-32"
          data-responsive-drawer-placeholder=""
        />
      )}
    </PersistentResponsiveDrawerShell>
  );
}

interface PersistentResponsiveDrawerShellProps extends DrawerDismissalHandlers {
  open: boolean;
  presented?: boolean;
  onOpenChange: (open: boolean) => void;
  closeOnBackdropClick?: boolean;
  onAfterCloseAutoFocus?: () => void;
  srLabel?: string;
  labelledBy?: string;
  describedBy?: string;
  contentClassName?: string;
  motionDurationMs?: number;
  animateClose?: boolean;
  portalPluginId?: string;
  onContentAnimationEnd?: (open: boolean) => void;
  children: React.ReactNode;
}

const PERSISTENT_DRAWER_CLOSE_RATIO = 0.25;

const PERSISTENT_DRAWER_CLOSE_VELOCITY_PX_PER_SEC = 450;

const PERSISTENT_DRAWER_FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[contenteditable="true"]',
  "summary",
  "iframe",
  "audio[controls]",
  "video[controls]",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

type PersistentDrawerStackEntry = {
  panel: () => HTMLElement | null;
  dismissOnEscape: (event: KeyboardEvent) => void;
};

type PersistentDrawerStack = {
  entries: PersistentDrawerStackEntry[];
  handleFocusIn: (event: FocusEvent) => void;
  handleKeyDown: (event: KeyboardEvent) => void;
};

const PERSISTENT_DRAWER_STACK_KEY = Symbol.for(
  "omnyo.persistent-drawer-stack.v1",
);

function isPersistentDrawerStack(
  value: unknown,
): value is PersistentDrawerStack {
  return (
    typeof value === "object" &&
    value !== null &&
    "entries" in value &&
    Array.isArray(value.entries) &&
    "handleFocusIn" in value &&
    typeof value.handleFocusIn === "function" &&
    "handleKeyDown" in value &&
    typeof value.handleKeyDown === "function"
  );
}

function readPersistentDrawerStack(
  ownerDocument: Document,
): PersistentDrawerStack | undefined {
  const stack: unknown = Reflect.get(
    ownerDocument,
    PERSISTENT_DRAWER_STACK_KEY,
  );

  return isPersistentDrawerStack(stack) ? stack : undefined;
}

function getDrawerFocusableElements(panel: HTMLElement): HTMLElement[] {
  return Array.from(
    panel.querySelectorAll<HTMLElement>(PERSISTENT_DRAWER_FOCUSABLE_SELECTOR),
  ).filter(
    (element) =>
      element.closest('[aria-hidden="true"], [inert]') === null &&
      !element.hasAttribute("hidden") &&
      element.closest("[hidden]") === null &&
      !element.matches(":disabled") &&
      element.checkVisibility?.({ visibilityProperty: true }) !== false,
  );
}

function activeElementIsInAnotherOverlay(
  activeElement: Element | null,
  panel: HTMLElement,
): boolean {
  const overlay = activeElement?.closest<HTMLElement>(
    "[data-omnyo-portaled-overlay]",
  );

  return overlay !== null && overlay !== undefined && overlay !== panel;
}

function handleDrawerTab(event: KeyboardEvent, panel: HTMLElement): void {
  const activeElement = panel.ownerDocument.activeElement;

  if (
    !panel.contains(activeElement) &&
    activeElementIsInAnotherOverlay(activeElement, panel)
  ) {
    return;
  }

  const focusable = getDrawerFocusableElements(panel);
  event.preventDefault();

  if (focusable.length === 0) {
    panel.focus({ preventScroll: true });

    return;
  }

  const first = focusable[0];
  const last = focusable[focusable.length - 1];

  if (event.shiftKey) {
    if (
      !panel.contains(activeElement) ||
      activeElement === panel ||
      activeElement === first
    ) {
      last?.focus({ preventScroll: true });

      return;
    }

    const index = focusable.indexOf(activeElement as HTMLElement);
    focusable[Math.max(0, index - 1)]?.focus({ preventScroll: true });

    return;
  }

  if (
    !panel.contains(activeElement) ||
    activeElement === panel ||
    activeElement === last
  ) {
    first?.focus({ preventScroll: true });

    return;
  }

  const index = focusable.indexOf(activeElement as HTMLElement);
  focusable[Math.min(focusable.length - 1, index + 1)]?.focus({
    preventScroll: true,
  });
}

function registerOpenDrawer(
  ownerDocument: Document,
  entry: PersistentDrawerStackEntry,
): () => void {
  let stack = readPersistentDrawerStack(ownerDocument);

  if (stack === undefined) {
    const entries: PersistentDrawerStackEntry[] = [];

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }

      const topEntry = entries[entries.length - 1];
      const panel = topEntry?.panel() ?? null;

      if (topEntry === undefined || panel === null) {
        return;
      }

      if (event.key === "Escape") {
        topEntry.dismissOnEscape(event);
        event.preventDefault();
      } else if (event.key === "Tab") {
        handleDrawerTab(event, panel);
      }
    };

    const handleFocusIn = (event: FocusEvent) => {
      const topEntry = entries[entries.length - 1];
      const panel = topEntry?.panel() ?? null;

      if (
        panel === null ||
        panel.getAttribute("data-state") === "closed" ||
        !(event.target instanceof Node)
      ) {
        return;
      }

      if (panel.contains(event.target)) {
        return;
      }

      if (
        event.target instanceof Element &&
        activeElementIsInAnotherOverlay(event.target, panel)
      ) {
        return;
      }

      const focusable = getDrawerFocusableElements(panel);
      (focusable[0] ?? panel).focus({ preventScroll: true });
    };

    stack = { entries, handleFocusIn, handleKeyDown };
    Reflect.set(ownerDocument, PERSISTENT_DRAWER_STACK_KEY, stack);
    ownerDocument.addEventListener("keydown", handleKeyDown);
    ownerDocument.addEventListener("focusin", handleFocusIn);
  }

  stack.entries.push(entry);

  return () => {
    const currentStack = readPersistentDrawerStack(ownerDocument);

    if (currentStack === undefined) {
      return;
    }

    const index = currentStack.entries.indexOf(entry);

    if (index >= 0) {
      currentStack.entries.splice(index, 1);
    }

    if (currentStack.entries.length === 0) {
      ownerDocument.removeEventListener("keydown", currentStack.handleKeyDown);
      ownerDocument.removeEventListener("focusin", currentStack.handleFocusIn);
      Reflect.deleteProperty(ownerDocument, PERSISTENT_DRAWER_STACK_KEY);
    }
  };
}

interface UsePersistentOverlayFocusArgs {
  onAfterCloseAutoFocus?: () => void;
  onBeforeCloseAutoFocus?: () => void;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  open: boolean;
  panelRef: React.RefObject<HTMLElement | null>;
  requestClose: () => void;
}

export function usePersistentOverlayFocus({
  onAfterCloseAutoFocus,
  onBeforeCloseAutoFocus,
  onEscapeKeyDown,
  open,
  panelRef,
  requestClose,
}: UsePersistentOverlayFocusArgs): void {
  const returnFocusRef = React.useRef<HTMLElement | null>(null);
  const onEscapeKeyDownRef = React.useRef(onEscapeKeyDown);
  React.useLayoutEffect(() => {
    onEscapeKeyDownRef.current = onEscapeKeyDown;
  }, [onEscapeKeyDown]);

  React.useLayoutEffect(() => {
    if (!open) return;
    const panel = panelRef.current;

    if (panel === null) return;
    const ownerDocument = panel.ownerDocument;
    const previousFocus = ownerDocument.activeElement;
    returnFocusRef.current =
      previousFocus instanceof HTMLElement &&
      previousFocus !== ownerDocument.body
        ? previousFocus
        : null;

    const unregister = registerOpenDrawer(ownerDocument, {
      panel: () => panelRef.current,
      dismissOnEscape: (event) => {
        onEscapeKeyDownRef.current?.(event);

        if (!event.defaultPrevented) requestClose();
      },
    });

    panel.focus({ preventScroll: true });

    return unregister;
  }, [open, panelRef, requestClose]);

  const previousOpenRef = React.useRef(open);
  const openRef = React.useRef(open);
  const onBeforeCloseAutoFocusRef = React.useRef(onBeforeCloseAutoFocus);
  const onAfterCloseAutoFocusRef = React.useRef(onAfterCloseAutoFocus);
  openRef.current = open;
  onBeforeCloseAutoFocusRef.current = onBeforeCloseAutoFocus;
  onAfterCloseAutoFocusRef.current = onAfterCloseAutoFocus;

  const restoreFocusOnClose = React.useCallback(():
    | (() => void)
    | undefined => {
    let cancelDeferredFocus: (() => void) | undefined;
    onBeforeCloseAutoFocusRef.current?.();
    const returnFocus = returnFocusRef.current;

    if (
      returnFocus?.isConnected &&
      returnFocus.closest('[aria-hidden="true"], [inert]') === null
    ) {
      returnFocus.focus({ preventScroll: true });

      if (returnFocus.ownerDocument.activeElement !== returnFocus) {
        const ownerWindow = returnFocus.ownerDocument.defaultView;

        if (ownerWindow !== null) {
          const frame = ownerWindow.requestAnimationFrame(() => {
            if (
              returnFocus.isConnected &&
              returnFocus.closest('[aria-hidden="true"], [inert]') === null
            ) {
              returnFocus.focus({ preventScroll: true });
            }

            onAfterCloseAutoFocusRef.current?.();
          });

          cancelDeferredFocus = () => ownerWindow.cancelAnimationFrame(frame);
        }
      }
    }

    returnFocusRef.current = null;

    if (cancelDeferredFocus === undefined) {
      onAfterCloseAutoFocusRef.current?.();
    }

    return cancelDeferredFocus;
  }, []);

  React.useLayoutEffect(() => {
    let cancelDeferredFocus: (() => void) | undefined;

    if (previousOpenRef.current && !open) {
      cancelDeferredFocus = restoreFocusOnClose();
    }

    previousOpenRef.current = open;

    return cancelDeferredFocus;
  }, [open, restoreFocusOnClose]);

  React.useLayoutEffect(
    () => () => {
      if (openRef.current) {
        restoreFocusOnClose();
      }
    },
    [restoreFocusOnClose],
  );
}

type PersistentDrawerDrag = {
  pointerId: number;
  startY: number;
  lastY: number;
  lastTimeMs: number;
  velocityY: number;
  height: number;
};

/** Keep animation, drag settling and focus restoration on the same clock. */
export const SheetDurationContext = React.createContext<number>(
  MOTION_DURATION_MS.sheet,
);

export function PersistentResponsiveDrawerShell({
  open,
  presented = true,
  onOpenChange,
  onAfterCloseAutoFocus,
  closeOnBackdropClick = true,
  srLabel,
  labelledBy,
  describedBy,
  contentClassName,
  motionDurationMs: durationOverride,
  animateClose = true,
  portalPluginId,
  onContentAnimationEnd,
  onEscapeKeyDown,
  onPointerDownOutside,
  onInteractOutside,
  children,
}: PersistentResponsiveDrawerShellProps) {
  const defaultDuration = React.useContext(SheetDurationContext);
  const motionDurationMs = durationOverride ?? defaultDuration;
  const panelRef = React.useRef<HTMLDivElement>(null);
  const backdropRef = React.useRef<HTMLDivElement>(null);
  const backdropPointerDownRef = React.useRef<PointerEvent | null>(null);
  const dragRef = React.useRef<PersistentDrawerDrag | null>(null);
  const settledStateRef = React.useRef<boolean | null>(null);
  const dragDismissSettleMsRef = React.useRef<number | null>(null);
  const settleMsRef = React.useRef<number>(motionDurationMs);
  const labelId = React.useId();
  const portalScopeProps = usePortalScopeProps(portalPluginId);
  const reducedMotion = usePrefersReducedMotion();
  const visualOpen = open && presented;

  const animate = open || animateClose;

  const settleDurationMs = animate
    ? reducedMotion
      ? MOTION_DURATION_MS.fast
      : motionDurationMs
    : 0;

  const crossfadeTransition = `opacity ${MOTION_DURATION_MS.fast}ms ${MOTION_EASE.standard}`;

  const transition = reducedMotion
    ? crossfadeTransition
    : `transform ${motionDurationMs}ms ${MOTION_EASE.sheet}`;

  const backdropTransition = reducedMotion
    ? crossfadeTransition
    : `opacity ${motionDurationMs}ms ${MOTION_EASE.sheet}`;

  const panelTransform =
    visualOpen || reducedMotion
      ? "translate3d(0, 0, 0)"
      : "translate3d(0, 100%, 0)";

  const onOpenChangeRef = React.useRef(onOpenChange);
  React.useLayoutEffect(() => {
    onOpenChangeRef.current = onOpenChange;
  }, [onOpenChange]);

  const requestClose = React.useCallback(() => {
    blurActiveKeyboardInputWithin(panelRef.current);
    resetDrawerKeyboardStyles(panelRef.current);
    onOpenChangeRef.current(false);
  }, []);

  const prepareCloseAutoFocus = React.useCallback(() => {
    blurActiveKeyboardInputWithin(panelRef.current);
    resetDrawerKeyboardStyles(panelRef.current);
  }, []);

  usePersistentOverlayFocus({
    onAfterCloseAutoFocus,
    onBeforeCloseAutoFocus: prepareCloseAutoFocus,
    onEscapeKeyDown,
    open,
    panelRef,
    requestClose,
  });

  const handleBackdropClick = () => {
    const originalEvent = backdropPointerDownRef.current;
    backdropPointerDownRef.current = null;

    if (!closeOnBackdropClick) return;

    if (originalEvent !== null) {
      const outsideEvent: DrawerPointerDownOutsideEvent = new CustomEvent(
        "dismissableLayer.pointerDownOutside",
        { cancelable: true, detail: { originalEvent } },
      );

      onPointerDownOutside?.(outsideEvent);
      onInteractOutside?.(outsideEvent);

      if (outsideEvent.defaultPrevented) return;
    }

    requestClose();
  };

  useDrawerKeyboardInset(panelRef, open);

  const reportSettled = React.useCallback(
    (settledOpen: boolean) => {
      if (settledStateRef.current === settledOpen) {
        return;
      }

      settledStateRef.current = settledOpen;
      onContentAnimationEnd?.(settledOpen);
    },
    [onContentAnimationEnd],
  );

  React.useLayoutEffect(() => {
    const dragDismissSettleMs = visualOpen
      ? null
      : dragDismissSettleMsRef.current;

    dragDismissSettleMsRef.current = null;
    settleMsRef.current = dragDismissSettleMs ?? settleDurationMs;

    if (dragDismissSettleMs !== null) return;
    const panel = panelRef.current;
    const backdrop = backdropRef.current;

    if (panel === null || backdrop === null) return;
    panel.style.transition = animate ? transition : "none";
    panel.style.transform = panelTransform;
    backdrop.style.transition = animate ? backdropTransition : "none";
  }, [
    animate,
    backdropTransition,
    panelTransform,
    settleDurationMs,
    transition,
    visualOpen,
  ]);

  React.useEffect(() => {
    settledStateRef.current = null;

    const timeout = window.setTimeout(
      () => reportSettled(visualOpen),
      settleMsRef.current + TRANSITION_FALLBACK_SLACK_MS,
    );

    return () => window.clearTimeout(timeout);
  }, [reportSettled, settleDurationMs, visualOpen]);

  const setDragPosition = React.useCallback(
    (offsetY: number, height: number, settleMs: number | null) => {
      const panel = panelRef.current;
      const backdrop = backdropRef.current;

      if (panel === null || backdrop === null) {
        return;
      }

      panel.style.transition =
        settleMs === null
          ? "none"
          : dragSettleTransition(["transform"], settleMs);
      panel.style.transform = `translate3d(0, ${offsetY}px, 0)`;
      backdrop.style.transition =
        settleMs === null
          ? "none"
          : dragSettleTransition(["opacity"], settleMs);
      backdrop.style.opacity = String(
        Math.max(0, Math.min(1, 1 - offsetY / height)),
      );
    },
    [],
  );

  const handleDragStart = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!open || event.button !== 0) {
        return;
      }

      event.currentTarget.setPointerCapture(event.pointerId);
      const nowMs = Date.now();
      const height = Math.max(panelRef.current?.clientHeight ?? 0, 1);
      dragRef.current = {
        pointerId: event.pointerId,
        startY: event.clientY,
        lastY: event.clientY,
        lastTimeMs: nowMs,
        velocityY: 0,
        height,
      };
      dragDismissSettleMsRef.current = null;
      setDragPosition(0, height, null);
      event.preventDefault();
    },
    [open, setDragPosition],
  );

  const handleDragMove = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const drag = dragRef.current;

      if (drag === null || drag.pointerId !== event.pointerId) {
        return;
      }

      const nowMs = Date.now();
      const elapsedMs = nowMs - drag.lastTimeMs;

      if (elapsedMs > 0) {
        drag.velocityY = ((event.clientY - drag.lastY) / elapsedMs) * 1000;
        drag.lastY = event.clientY;
        drag.lastTimeMs = nowMs;
      }

      setDragPosition(
        Math.max(0, event.clientY - drag.startY),
        drag.height,
        null,
      );
      event.preventDefault();
    },
    [setDragPosition],
  );

  const finishDrag = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
      const drag = dragRef.current;

      if (drag === null || drag.pointerId !== event.pointerId) {
        return;
      }

      dragRef.current = null;
      const offsetY = Math.max(0, event.clientY - drag.startY);

      const shouldClose =
        !cancelled &&
        (offsetY >= drag.height * PERSISTENT_DRAWER_CLOSE_RATIO ||
          drag.velocityY >= PERSISTENT_DRAWER_CLOSE_VELOCITY_PX_PER_SEC);

      const travelledFraction = Math.min(1, offsetY / drag.height);

      if (shouldClose) {
        const settleMs = getDragSettleMs(
          1 - travelledFraction,
          reducedMotion,
          motionDurationMs,
        );

        setDragPosition(drag.height, drag.height, settleMs);
        dragDismissSettleMsRef.current = settleMs;
        requestClose();
      } else {
        setDragPosition(
          0,
          drag.height,
          getDragSettleMs(travelledFraction, reducedMotion, motionDurationMs),
        );
      }

      event.preventDefault();
    },
    [motionDurationMs, reducedMotion, requestClose, setDragPosition],
  );

  const portalTarget = typeof document === "undefined" ? null : document.body;

  if (portalTarget === null) {
    return null;
  }

  return createPortal(
    <>
      <div
        ref={backdropRef}
        {...portalScopeProps}
        aria-hidden="true"
        data-persistent-drawer-backdrop=""
        inert={!open}
        data-state={open ? "open" : "closed"}
        className="fixed inset-0 z-50 bg-(--material-scrim)"
        style={{
          opacity: visualOpen ? 1 : 0,
          pointerEvents: open ? "auto" : "none",
          transition: backdropTransition,
        }}
        onPointerDown={(event) => {
          backdropPointerDownRef.current = event.nativeEvent;
        }}
        onClick={handleBackdropClick}
        onTouchMove={(event) => event.preventDefault()}
      />
      <div
        ref={panelRef}
        {...portalScopeProps}
        aria-hidden={!open}
        aria-labelledby={
          labelledBy ?? (srLabel === undefined ? undefined : labelId)
        }
        aria-describedby={describedBy}
        aria-modal={open || undefined}
        data-omnyo-portaled-overlay=""
        data-persistent-drawer-content=""
        data-state={open ? "open" : "closed"}
        inert={!open}
        role="dialog"
        tabIndex={-1}
        className={cn(
          "fixed inset-x-0 bottom-0 z-50 mt-24 flex max-h-[calc(92dvh-var(--omnyo-drawer-keyboard-inset,0px))] flex-col rounded-t-2xl border bg-background pr-[env(safe-area-inset-right)] pb-[var(--omnyo-safe-area-bottom,env(safe-area-inset-bottom))] pl-[env(safe-area-inset-left)] outline-none",
          contentClassName,
        )}
        style={{
          transform: panelTransform,
          transition,
          opacity: reducedMotion ? (visualOpen ? 1 : 0) : undefined,
          pointerEvents: reducedMotion && !visualOpen ? "none" : undefined,
          willChange: open && !reducedMotion ? "transform" : undefined,
        }}
        onTransitionEnd={(event) => {
          if (
            event.currentTarget === event.target &&
            (event.propertyName === "transform" ||
              event.propertyName === "opacity")
          ) {
            reportSettled(open);
          }
        }}
      >
        <div
          aria-hidden="true"
          data-persistent-drawer-handle=""
          className="mx-auto flex h-8 w-16 shrink-0 touch-none cursor-grab items-center justify-center active:cursor-grabbing"
          onPointerDown={handleDragStart}
          onPointerMove={handleDragMove}
          onPointerUp={(event) => finishDrag(event, false)}
          onPointerCancel={(event) => finishDrag(event, true)}
        >
          <div className="h-1 w-10 rounded-full bg-muted-foreground/20" />
        </div>
        {srLabel === undefined ? null : (
          <h2 id={labelId} className="sr-only">
            {srLabel}
          </h2>
        )}
        {children}
      </div>
    </>,
    portalTarget,
  );
}
