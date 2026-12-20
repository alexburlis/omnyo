import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Slot } from "@radix-ui/react-slot";

import { cn } from "../../lib/utils";
import { usePortalScopeProps } from "../../lib/portal-scope";
import { useBrowserDimmingModal } from "../../hooks/useBrowserDimmingModal";
import {
  type ResponsiveOverlayContextValue,
  createResponsiveOverlayTrigger,
  useResponsiveRoot,
  ResponsiveDrawerShell,
  stripRadixContentProps,
} from "./responsive-overlay.js";
import { Icon } from "../../components/ui/icon.js";
import { FOCUS_RING_CLASS } from "./focus-ring.js";
import { MODAL_CONTENT_MOTION, MODAL_OVERLAY_MOTION } from "./motion.js";

interface ResponsiveDialogContextValue extends ResponsiveOverlayContextValue {
  titleId: string;
  descriptionId: string;
  registeredTitleId: string | undefined;
  registeredDescriptionId: string | undefined;
  registerTitleId: (id: string) => () => void;
  registerDescriptionId: (id: string) => () => void;
}

const ResponsiveDialogContext =
  React.createContext<ResponsiveDialogContextValue>({
    isCompactViewport: false,
    open: false,
    onOpenChange: () => {},
    titleId: "",
    descriptionId: "",
    registeredTitleId: undefined,
    registeredDescriptionId: undefined,
    registerTitleId: () => () => {},
    registerDescriptionId: () => () => {},
  });

function useResponsiveDialog() {
  return React.useContext(ResponsiveDialogContext);
}

function Dialog({
  children,
  open: controlledOpen,
  onOpenChange: controlledOnChange,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  const responsiveRoot = useResponsiveRoot(controlledOpen, controlledOnChange);
  const generatedTitleId = React.useId();
  const generatedDescriptionId = React.useId();

  const [registeredTitleId, setRegisteredTitleId] = React.useState<
    string | undefined
  >(undefined);

  const [registeredDescriptionId, setRegisteredDescriptionId] = React.useState<
    string | undefined
  >(undefined);

  const registerTitleId = React.useCallback((id: string) => {
    setRegisteredTitleId(id);

    return () =>
      setRegisteredTitleId((current) => (current === id ? undefined : current));
  }, []);

  const registerDescriptionId = React.useCallback((id: string) => {
    setRegisteredDescriptionId(id);

    return () =>
      setRegisteredDescriptionId((current) =>
        current === id ? undefined : current,
      );
  }, []);

  const ctx = React.useMemo(
    () => ({
      ...responsiveRoot,
      titleId: generatedTitleId,
      descriptionId: generatedDescriptionId,
      registeredTitleId,
      registeredDescriptionId,
      registerTitleId,
      registerDescriptionId,
    }),
    [
      generatedDescriptionId,
      generatedTitleId,
      registerDescriptionId,
      registerTitleId,
      registeredDescriptionId,
      registeredTitleId,
      responsiveRoot,
    ],
  );

  const body = ctx.isCompactViewport ? (
    children
  ) : (
    <DialogPrimitive.Root
      open={ctx.open}
      onOpenChange={ctx.onOpenChange}
      {...props}
    >
      {children}
    </DialogPrimitive.Root>
  );

  return (
    <ResponsiveDialogContext.Provider value={ctx}>
      {body}
    </ResponsiveDialogContext.Provider>
  );
}

const DialogTrigger = createResponsiveOverlayTrigger(
  DialogPrimitive.Trigger,
  useResponsiveDialog,
  "dialog",
  "DialogTrigger",
);

interface DialogCloseProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  asChild?: boolean;
}

const DialogClose = React.forwardRef<HTMLButtonElement, DialogCloseProps>(
  ({ asChild, onClick, children, ...props }, ref) => {
    const { isCompactViewport, onOpenChange } = useResponsiveDialog();

    if (isCompactViewport) {
      const Comp = asChild ? Slot : "button";

      const handleClick: React.MouseEventHandler<HTMLButtonElement> = (
        event,
      ) => {
        onClick?.(event);

        if (!event.defaultPrevented) {
          onOpenChange(false);
        }
      };

      return (
        <Comp ref={ref} onClick={handleClick} {...props}>
          {children}
        </Comp>
      );
    }

    return (
      <DialogPrimitive.Close
        ref={ref}
        asChild={asChild}
        onClick={onClick}
        {...props}
      >
        {children}
      </DialogPrimitive.Close>
    );
  },
);

DialogClose.displayName = "DialogClose";

const DialogOverlay = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    {...usePortalScopeProps()}
    className={cn(
      "fixed inset-0 z-50 bg-black/25 dark:bg-black/45",
      MODAL_OVERLAY_MOTION,
      className,
    )}
    {...props}
  />
));

DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

type RetainedChildrenState =
  | { kind: "open"; children: React.ReactNode }
  | { kind: "closing"; children: React.ReactNode }
  | { kind: "closed" };

function useChildrenRetainedWhileClosing(
  open: boolean,
  children: React.ReactNode,
) {
  const [state, setState] = React.useState<RetainedChildrenState>(() =>
    open ? { kind: "open", children } : { kind: "closed" },
  );

  if (open && state.kind !== "open") {
    setState({ kind: "open", children });
  } else if (open && state.kind === "open" && state.children !== children) {
    setState({ kind: "open", children });
  } else if (!open && state.kind === "open") {
    setState({ kind: "closing", children: state.children });
  }

  const finishClosing = React.useCallback(() => {
    setState((current) =>
      current.kind === "closing" ? { kind: "closed" } : current,
    );
  }, []);

  return {
    content: !open && state.kind === "closing" ? state.children : children,
    finishClosing,
  };
}

type DialogContentProps = React.ComponentPropsWithoutRef<
  typeof DialogPrimitive.Content
> & {
  onAfterCloseAutoFocus?: () => void;
  hideCloseButton?: boolean;
  compactContentClassName?: string;
  overlayClassName?: string;
};

const DialogContent = React.forwardRef<HTMLDivElement, DialogContentProps>(
  (
    {
      className,
      children,
      hideCloseButton = false,
      compactContentClassName,
      overlayClassName,
      onAfterCloseAutoFocus,
      onCloseAutoFocus,
      onKeyDown,
      ...props
    },
    ref,
  ) => {
    const {
      isCompactViewport,
      open,
      onOpenChange,
      registeredTitleId,
      registeredDescriptionId,
    } = useResponsiveDialog();

    const onDialogKeyDown: React.KeyboardEventHandler<HTMLDivElement> = (
      event,
    ) => {
      onKeyDown?.(event);

      if (
        event.defaultPrevented ||
        event.key !== "." ||
        !event.metaKey ||
        event.altKey ||
        event.ctrlKey ||
        event.shiftKey
      )
        return;

      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
    };

    useBrowserDimmingModal(open);
    const scopeProps = usePortalScopeProps();

    const { content, finishClosing } = useChildrenRetainedWhileClosing(
      open,
      children,
    );

    if (isCompactViewport) {
      const domProps = stripRadixContentProps(props);

      return (
        <ResponsiveDrawerShell
          open={open}
          contentClassName={compactContentClassName}
          onOpenChange={onOpenChange}
          onAfterCloseAutoFocus={onAfterCloseAutoFocus}
          onContentAnimationEnd={(settledOpen) => {
            if (!settledOpen) finishClosing();
          }}
          onEscapeKeyDown={props.onEscapeKeyDown}
          onPointerDownOutside={props.onPointerDownOutside}
          onInteractOutside={props.onInteractOutside}
          labelledBy={registeredTitleId}
          describedBy={registeredDescriptionId}
        >
          <div
            ref={ref}
            className={cn(
              "relative grid grid-cols-[minmax(0,1fr)] gap-4 overflow-y-auto px-4 pt-2 pb-4",
              !hideCloseButton && "[&_[data-slot=dialog-header]]:pr-9",
              className,
              "max-w-none",
            )}
            {...domProps}
            onKeyDown={onDialogKeyDown}
          >
            {content}
            {hideCloseButton ? null : (
              <DialogClose
                className={cn(
                  "absolute right-3 top-2 inline-flex size-7 pointer-coarse:size-11 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground disabled:pointer-events-none data-[state=open]:bg-state-active data-[state=open]:text-foreground",
                  FOCUS_RING_CLASS,
                )}
              >
                <Icon name="X" className="h-4 w-4" aria-hidden="true" />
                <span className="sr-only">Close</span>
              </DialogClose>
            )}
          </div>
        </ResponsiveDrawerShell>
      );
    }

    return (
      <DialogPrimitive.Portal>
        <DialogOverlay className={overlayClassName} />
        <DialogPrimitive.Content
          ref={ref}
          {...scopeProps}
          onCloseAutoFocus={(event) => {
            finishClosing();
            onCloseAutoFocus?.(event);
            queueMicrotask(() => onAfterCloseAutoFocus?.());
          }}
          className={cn(
            "omnyo-glass-panel fixed left-[50%] top-[50%] z-50 grid max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-lg grid-cols-[minmax(0,1fr)] translate-x-[-50%] translate-y-[-50%] gap-4 overflow-y-auto rounded-2xl bg-surface-elevated p-6 shadow-(--material-shadow-float) outline-none forced-colors:border forced-colors:border-border",
            !hideCloseButton && "[&_[data-slot=dialog-title]]:pr-6",
            MODAL_CONTENT_MOTION,
            className,
          )}
          {...props}
          onKeyDown={onDialogKeyDown}
        >
          {content}
          {hideCloseButton ? null : (
            <DialogPrimitive.Close
              className={cn(
                "absolute right-3 top-3 inline-flex size-7 pointer-coarse:size-11 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground disabled:pointer-events-none data-[state=open]:bg-state-active data-[state=open]:text-foreground",
                FOCUS_RING_CLASS,
              )}
            >
              <Icon name="X" className="h-4 w-4" aria-hidden="true" />
              <span className="sr-only">Close</span>
            </DialogPrimitive.Close>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    );
  },
);

DialogContent.displayName = "DialogContent";

const DialogHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    data-slot="dialog-header"
    className={cn("flex flex-col space-y-1.5 text-left", className)}
    {...props}
  />
);

DialogHeader.displayName = "DialogHeader";

const DialogFooter = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
      className,
    )}
    {...props}
  />
);

DialogFooter.displayName = "DialogFooter";

const DialogTitle = React.forwardRef<
  HTMLHeadingElement,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ asChild, className, id, children, ...props }, ref) => {
  const { isCompactViewport, titleId, registerTitleId } = useResponsiveDialog();
  const resolvedId = id ?? titleId;
  React.useLayoutEffect(() => {
    if (!isCompactViewport) {
      return;
    }

    return registerTitleId(resolvedId);
  }, [isCompactViewport, registerTitleId, resolvedId]);

  if (isCompactViewport) {
    const titleProps = {
      id: resolvedId,
      className: cn(
        "text-base font-semibold leading-none tracking-tight",
        className,
      ),
      ...props,
    };

    if (asChild) {
      return (
        <Slot ref={ref} {...titleProps}>
          {children}
        </Slot>
      );
    }

    return (
      <h2 ref={ref} data-slot="dialog-title" {...titleProps}>
        {children}
      </h2>
    );
  }

  return (
    <DialogPrimitive.Title
      ref={ref}
      data-slot="dialog-title"
      asChild={asChild}
      {...(id === undefined ? {} : { id })}
      className={cn(
        "text-base font-semibold leading-none tracking-tight",
        className,
      )}
      {...props}
    >
      {children}
    </DialogPrimitive.Title>
  );
});

DialogTitle.displayName = "DialogTitle";

const DialogDescription = React.forwardRef<
  React.ComponentRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ asChild, className, id, children, ...props }, ref) => {
  const { isCompactViewport, descriptionId, registerDescriptionId } =
    useResponsiveDialog();

  const resolvedId = id ?? descriptionId;
  React.useLayoutEffect(() => {
    if (!isCompactViewport) {
      return;
    }

    return registerDescriptionId(resolvedId);
  }, [isCompactViewport, registerDescriptionId, resolvedId]);

  if (isCompactViewport) {
    const descriptionProps = {
      id: resolvedId,
      className: cn("text-sm text-muted-foreground", className),
      ...props,
    };

    if (asChild) {
      return (
        <Slot ref={ref} {...descriptionProps}>
          {children}
        </Slot>
      );
    }

    return (
      <p ref={ref} {...descriptionProps}>
        {children}
      </p>
    );
  }

  return (
    <DialogPrimitive.Description
      ref={ref}
      asChild={asChild}
      {...(id === undefined ? {} : { id })}
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    >
      {children}
    </DialogPrimitive.Description>
  );
});

DialogDescription.displayName = DialogPrimitive.Description.displayName;

export {
  Dialog,
  DialogOverlay,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
};
