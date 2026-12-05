import * as React from "react";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";

import { cn } from "../../lib/utils";
import { usePortalScopeProps } from "../../lib/portal-scope";
import { COARSE_POINTER_CHECK_SLOT_CLASS } from "./coarse-pointer-sizing.js";
import {
  COMPACT_SHEET_CONTENT_STYLE,
  createResponsiveOverlayRoot,
  createResponsiveOverlayTrigger,
  createSimpleOverlayContext,
  handleDesktopOverlayCloseAutoFocus,
  ResponsiveDrawerShell,
  stripRadixContentProps,
} from "./responsive-overlay.js";
import {
  MENU_ITEM_LAST_HOVERED_CLASS,
  MenuHoverProvider,
  useMenuItemHover,
} from "./menu-item-hover.js";
import {
  FLOATING_FADE_MOTION,
  FLOATING_MENU_MOTION,
  LIST_HOVER_TRANSITION,
} from "./motion.js";
import { Icon } from "../../components/ui/icon.js";

const MENU_ITEM_NEUTRAL_STATE_CLASS =
  "focus:bg-state-hover focus:text-foreground data-[last-hovered]:bg-state-hover data-[last-hovered]:text-foreground";

const MENU_ITEM_DESTRUCTIVE_STATE_CLASS =
  "text-destructive focus:bg-destructive/15 focus:text-destructive data-[last-hovered]:bg-destructive/15";

const MENU_ITEM_DESTRUCTIVE_TOUCH_CLASS =
  "text-destructive focus:bg-destructive/15 focus:text-destructive active:bg-destructive/20 active:text-destructive";

const ResponsiveMenuContext = createSimpleOverlayContext();

function useResponsiveMenu() {
  return React.useContext(ResponsiveMenuContext);
}

const DropdownMenu = createResponsiveOverlayRoot(
  DropdownMenuPrimitive.Root,
  ResponsiveMenuContext,
);

const DropdownMenuTrigger = createResponsiveOverlayTrigger(
  DropdownMenuPrimitive.Trigger,
  useResponsiveMenu,
  "menu",
  "DropdownMenuTrigger",
);

const DropdownMenuContent = React.forwardRef<
  HTMLDivElement,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Content> & {
    mobileTitle?: string;
  }
>(
  (
    {
      className,
      sideOffset = 4,
      children,
      mobileTitle,
      onCloseAutoFocus,
      ...props
    },
    ref,
  ) => {
    const { isCompactViewport, open, onOpenChange } = useResponsiveMenu();
    const scopeProps = usePortalScopeProps();

    if (isCompactViewport) {
      const { style, ...domProps } = stripRadixContentProps(props);

      return (
        <ResponsiveDrawerShell
          open={open}
          onOpenChange={onOpenChange}
          srLabel={mobileTitle ?? "Menu"}
          onEscapeKeyDown={props.onEscapeKeyDown}
          onPointerDownOutside={props.onPointerDownOutside}
          onInteractOutside={props.onInteractOutside}
        >
          <div
            ref={ref}
            className={cn(
              "flex flex-col gap-0.5 overflow-y-auto p-2",
              className,
            )}
            {...domProps}
            style={{ ...style, ...COMPACT_SHEET_CONTENT_STYLE }}
          >
            {children}
          </div>
        </ResponsiveDrawerShell>
      );
    }

    return (
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content
          ref={ref}
          {...scopeProps}
          sideOffset={sideOffset}
          onCloseAutoFocus={(event) =>
            handleDesktopOverlayCloseAutoFocus(event, onCloseAutoFocus)
          }
          className={cn(
            "z-50 min-w-28 overflow-hidden rounded-md border bg-popover p-1 text-popover-foreground shadow-md origin-(--radix-dropdown-menu-content-transform-origin)",
            FLOATING_MENU_MOTION,
            className,
          )}
          {...props}
        >
          <MenuHoverProvider>{children}</MenuHoverProvider>
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    );
  },
);

DropdownMenuContent.displayName = "DropdownMenuContent";

function createSelectEvent(): Event {
  return new Event("select", { cancelable: true });
}

type DropdownMenuItemProps = Omit<
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Item>,
  "onBlur" | "onFocus"
> & {
  inset?: boolean;
  variant?: "default" | "destructive";
  onBlur?: React.FocusEventHandler<HTMLElement>;
  onFocus?: React.FocusEventHandler<HTMLElement>;
};

const DropdownMenuItem = React.forwardRef<
  React.ComponentRef<typeof DropdownMenuPrimitive.Item>,
  DropdownMenuItemProps
>(
  (
    {
      className,
      inset,
      variant = "default",
      onSelect,
      disabled,
      role = "menuitem",
      "aria-checked": ariaChecked,
      textValue: _textValue,
      children,
      onPointerEnter: callerPointerEnter,
      onKeyDown: callerKeyDown,
      onFocus: callerFocus,
      onBlur: callerBlur,
      onPointerMove: callerPointerMove,
      onPointerLeave: callerPointerLeave,
      ...domProps
    },
    ref,
  ) => {
    const { isCompactViewport, open, onOpenChange } = useResponsiveMenu();

    const { hoverProps } = useMenuItemHover({
      onPointerEnter: callerPointerEnter,
      onKeyDown: callerKeyDown,
    });

    const keepFocusWhileClosing =
      (handler: React.PointerEventHandler<HTMLDivElement> | undefined) =>
      (event: React.PointerEvent<HTMLDivElement>) => {
        handler?.(event);

        if (!open) event.preventDefault();
      };

    if (isCompactViewport) {
      return (
        <button
          ref={ref as React.RefCallback<HTMLButtonElement> | null}
          type="button"
          role={role}
          disabled={disabled}
          aria-disabled={disabled || undefined}
          aria-checked={ariaChecked}
          className={cn(
            "relative flex w-full cursor-default select-none items-center gap-2 rounded-sm px-2 py-[0.3125rem] max-md:pointer-coarse:py-2 text-left text-xs outline-none focus:bg-state-hover focus:text-foreground active:bg-state-active active:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&>[data-icon-root]]:size-4 [&>[data-icon-root]]:shrink-0",
            LIST_HOVER_TRANSITION,
            inset && "pl-8",
            variant === "destructive" && MENU_ITEM_DESTRUCTIVE_TOUCH_CLASS,
            className,
          )}
          data-disabled={disabled ? "" : undefined}
          onFocus={callerFocus}
          onBlur={callerBlur}
          onClick={() => {
            if (disabled) return;
            const event = createSelectEvent();
            onSelect?.(event);

            if (!event.defaultPrevented) {
              onOpenChange(false);
            }
          }}
        >
          {children}
        </button>
      );
    }

    return (
      <DropdownMenuPrimitive.Item
        ref={ref}
        className={cn(
          "relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-[0.3125rem] text-xs outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&>[data-icon-root]]:size-4 [&>[data-icon-root]]:shrink-0",
          LIST_HOVER_TRANSITION,
          variant === "destructive"
            ? MENU_ITEM_DESTRUCTIVE_STATE_CLASS
            : MENU_ITEM_NEUTRAL_STATE_CLASS,
          inset && "pl-8",
          className,
        )}
        disabled={disabled}
        role={role}
        aria-checked={ariaChecked}
        onSelect={onSelect}
        textValue={_textValue}
        onFocus={callerFocus}
        onBlur={callerBlur}
        onPointerMove={keepFocusWhileClosing(callerPointerMove)}
        onPointerLeave={keepFocusWhileClosing(callerPointerLeave)}
        {...domProps}
        {...hoverProps}
      >
        {children}
      </DropdownMenuPrimitive.Item>
    );
  },
);

DropdownMenuItem.displayName = "DropdownMenuItem";

const DropdownMenuCheckboxItem = React.forwardRef<
  React.ComponentRef<typeof DropdownMenuPrimitive.CheckboxItem>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.CheckboxItem>
>(
  (
    {
      className,
      children,
      checked,
      onSelect,
      onCheckedChange,
      disabled,
      textValue: _textValue,
      onPointerEnter: callerPointerEnter,
      onKeyDown: callerKeyDown,
      ...domProps
    },
    ref,
  ) => {
    const { isCompactViewport, onOpenChange } = useResponsiveMenu();

    const { hoverProps } = useMenuItemHover({
      onPointerEnter: callerPointerEnter,
      onKeyDown: callerKeyDown,
    });

    if (isCompactViewport) {
      return (
        <button
          ref={ref as React.RefCallback<HTMLButtonElement> | null}
          type="button"
          role="menuitemcheckbox"
          aria-checked={
            checked === "indeterminate" ? "mixed" : checked === true
          }
          disabled={disabled}
          aria-disabled={disabled || undefined}
          className={cn(
            "relative flex w-full cursor-default select-none items-center rounded-sm py-[0.3125rem] max-md:pointer-coarse:py-2 pl-2 pr-8 text-left text-xs outline-none focus:bg-state-hover focus:text-foreground active:bg-state-active active:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
            LIST_HOVER_TRANSITION,
            className,
          )}
          data-disabled={disabled ? "" : undefined}
          onClick={() => {
            if (disabled) return;
            const event = createSelectEvent();
            onSelect?.(event);
            onCheckedChange?.(checked === "indeterminate" ? true : !checked);

            if (!event.defaultPrevented) {
              onOpenChange(false);
            }
          }}
        >
          <span
            className={cn(
              "absolute right-2 flex items-center justify-center",
              COARSE_POINTER_CHECK_SLOT_CLASS,
            )}
          >
            {(checked === true || checked === "indeterminate") && (
              <Icon name="Check" className={COARSE_POINTER_CHECK_SLOT_CLASS} />
            )}
          </span>
          {children}
        </button>
      );
    }

    return (
      <DropdownMenuPrimitive.CheckboxItem
        ref={ref}
        className={cn(
          "relative flex cursor-default select-none items-center rounded-sm py-[0.3125rem] pl-2 pr-8 text-xs outline-none focus:bg-state-hover focus:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
          LIST_HOVER_TRANSITION,
          MENU_ITEM_LAST_HOVERED_CLASS,
          className,
        )}
        checked={checked}
        onSelect={onSelect}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        textValue={_textValue}
        {...domProps}
        {...hoverProps}
      >
        <span
          className={cn(
            "absolute right-2 flex items-center justify-center",
            COARSE_POINTER_CHECK_SLOT_CLASS,
          )}
        >
          <DropdownMenuPrimitive.ItemIndicator>
            <Icon name="Check" className={COARSE_POINTER_CHECK_SLOT_CLASS} />
          </DropdownMenuPrimitive.ItemIndicator>
        </span>
        {children}
      </DropdownMenuPrimitive.CheckboxItem>
    );
  },
);

DropdownMenuCheckboxItem.displayName = "DropdownMenuCheckboxItem";

interface CompactRadioGroupContextValue {
  value?: string;
  onValueChange?: (value: string) => void;
}

const CompactRadioGroupContext =
  React.createContext<CompactRadioGroupContextValue | null>(null);

function DropdownMenuRadioGroup({
  children,
  value,
  onValueChange,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioGroup>) {
  const { isCompactViewport } = useResponsiveMenu();

  if (isCompactViewport) {
    return (
      <CompactRadioGroupContext.Provider value={{ value, onValueChange }}>
        <div role="group" {...props}>
          {children}
        </div>
      </CompactRadioGroupContext.Provider>
    );
  }

  return (
    <DropdownMenuPrimitive.RadioGroup
      value={value}
      onValueChange={onValueChange}
      {...props}
    >
      {children}
    </DropdownMenuPrimitive.RadioGroup>
  );
}

const DropdownMenuRadioItem = React.forwardRef<
  React.ComponentRef<typeof DropdownMenuPrimitive.RadioItem>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.RadioItem>
>(
  (
    {
      className,
      children,
      value,
      onSelect,
      disabled,
      textValue: _textValue,
      onPointerEnter: callerPointerEnter,
      onKeyDown: callerKeyDown,
      ...props
    },
    ref,
  ) => {
    const { isCompactViewport, onOpenChange } = useResponsiveMenu();
    const compactRadioGroup = React.useContext(CompactRadioGroupContext);

    const { hoverProps } = useMenuItemHover({
      onPointerEnter: callerPointerEnter,
      onKeyDown: callerKeyDown,
    });

    if (isCompactViewport) {
      const checked =
        compactRadioGroup?.value !== undefined &&
        compactRadioGroup.value === value;

      return (
        <button
          ref={ref as React.RefCallback<HTMLButtonElement> | null}
          type="button"
          role="menuitemradio"
          aria-checked={checked}
          disabled={disabled}
          aria-disabled={disabled || undefined}
          data-disabled={disabled ? "" : undefined}
          data-state={checked ? "checked" : "unchecked"}
          className={cn(
            "relative flex w-full cursor-default select-none items-center rounded-sm py-[0.3125rem] max-md:pointer-coarse:py-2 pl-2 pr-8 text-left text-xs outline-none focus:bg-state-hover focus:text-foreground active:bg-state-active active:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
            LIST_HOVER_TRANSITION,
            className,
          )}
          onClick={() => {
            if (disabled) return;
            const event = createSelectEvent();
            onSelect?.(event);
            compactRadioGroup?.onValueChange?.(value);

            if (!event.defaultPrevented) {
              onOpenChange(false);
            }
          }}
        >
          <span
            className={cn(
              "absolute right-2 flex items-center justify-center",
              COARSE_POINTER_CHECK_SLOT_CLASS,
            )}
          >
            {checked && (
              <Icon name="Check" className={COARSE_POINTER_CHECK_SLOT_CLASS} />
            )}
          </span>
          {children}
        </button>
      );
    }

    return (
      <DropdownMenuPrimitive.RadioItem
        ref={ref}
        value={value}
        onSelect={onSelect}
        disabled={disabled}
        textValue={_textValue}
        className={cn(
          "relative flex cursor-default select-none items-center rounded-sm py-[0.3125rem] pl-8 pr-2 text-xs outline-none focus:bg-state-hover focus:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
          LIST_HOVER_TRANSITION,
          MENU_ITEM_LAST_HOVERED_CLASS,
          className,
        )}
        {...props}
        {...hoverProps}
      >
        <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center">
          <DropdownMenuPrimitive.ItemIndicator>
            <Icon name="Circle" className="h-2 w-2 fill-current" />
          </DropdownMenuPrimitive.ItemIndicator>
        </span>
        {children}
      </DropdownMenuPrimitive.RadioItem>
    );
  },
);

DropdownMenuRadioItem.displayName = DropdownMenuPrimitive.RadioItem.displayName;

const DropdownMenuLabel = React.forwardRef<
  HTMLDivElement,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Label> & {
    inset?: boolean;
  }
>(({ className, inset, children, ...props }, ref) => {
  const { isCompactViewport } = useResponsiveMenu();

  if (isCompactViewport) {
    return (
      <div
        ref={ref}
        className={cn(
          "px-2 py-[0.3125rem] max-md:pointer-coarse:py-1.5 text-xs font-medium text-muted-foreground",
          inset && "pl-8",
          className,
        )}
      >
        {children}
      </div>
    );
  }

  return (
    <DropdownMenuPrimitive.Label
      ref={ref}
      className={cn(
        "px-2 py-[0.3125rem] text-xs font-medium text-muted-foreground",
        inset && "pl-8",
        className,
      )}
      {...props}
    >
      {children}
    </DropdownMenuPrimitive.Label>
  );
});

DropdownMenuLabel.displayName = "DropdownMenuLabel";

const DropdownMenuSeparator = React.forwardRef<
  HTMLHRElement,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Separator>
>(({ className, ...props }, ref) => {
  const { isCompactViewport } = useResponsiveMenu();

  if (isCompactViewport) {
    return (
      <hr
        ref={ref as React.RefCallback<HTMLHRElement> | null}
        className={cn("-mx-1 my-1 h-px border-0 bg-muted", className)}
      />
    );
  }

  return (
    <DropdownMenuPrimitive.Separator
      ref={ref}
      className={cn("-mx-1 my-1 h-px bg-muted", className)}
      {...props}
    />
  );
});

DropdownMenuSeparator.displayName = "DropdownMenuSeparator";

const DropdownMenuGroup = React.forwardRef<
  HTMLDivElement,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Group>
>(({ children, ...props }, ref) => {
  const { isCompactViewport } = useResponsiveMenu();

  if (isCompactViewport) {
    return (
      <div ref={ref} role="group" {...props}>
        {children}
      </div>
    );
  }

  return (
    <DropdownMenuPrimitive.Group ref={ref} {...props}>
      {children}
    </DropdownMenuPrimitive.Group>
  );
});

DropdownMenuGroup.displayName = "DropdownMenuGroup";

const DropdownMenuPortal = DropdownMenuPrimitive.Portal;

const DropdownMenuSub = DropdownMenuPrimitive.Sub;

const DropdownMenuSubTrigger = React.forwardRef<
  React.ComponentRef<typeof DropdownMenuPrimitive.SubTrigger>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.SubTrigger> & {
    inset?: boolean;
  }
>(
  (
    {
      className,
      inset,
      children,
      onPointerEnter: callerPointerEnter,
      onKeyDown: callerKeyDown,
      ...props
    },
    ref,
  ) => {
    const { hoverProps } = useMenuItemHover({
      onPointerEnter: callerPointerEnter,
      onKeyDown: callerKeyDown,
    });

    return (
      <DropdownMenuPrimitive.SubTrigger
        ref={ref}
        className={cn(
          "flex cursor-default gap-2 select-none items-center rounded-sm px-2 py-[0.3125rem] text-xs outline-none focus:bg-state-hover focus:text-foreground data-[state=open]:bg-state-active data-[state=open]:text-foreground [&_[data-icon-root]]:pointer-events-none [&_[data-icon-root]]:size-4 [&_[data-icon-root]]:shrink-0",
          LIST_HOVER_TRANSITION,
          MENU_ITEM_LAST_HOVERED_CLASS,
          inset && "pl-8",
          className,
        )}
        {...props}
        {...hoverProps}
      >
        {children}
        <Icon name="ChevronRight" className="ml-auto" />
      </DropdownMenuPrimitive.SubTrigger>
    );
  },
);

DropdownMenuSubTrigger.displayName =
  DropdownMenuPrimitive.SubTrigger.displayName;

const DropdownMenuSubContent = React.forwardRef<
  React.ComponentRef<typeof DropdownMenuPrimitive.SubContent>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.SubContent>
>(({ className, ...props }, ref) => (
  <DropdownMenuPrimitive.SubContent
    ref={ref}
    {...usePortalScopeProps()}
    className={cn(
      "z-50 min-w-28 overflow-hidden rounded-md border bg-popover p-1 text-popover-foreground shadow-md origin-(--radix-dropdown-menu-content-transform-origin)",
      FLOATING_FADE_MOTION,
      className,
    )}
    {...props}
  />
));

DropdownMenuSubContent.displayName =
  DropdownMenuPrimitive.SubContent.displayName;

const DropdownMenuShortcut = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) => {
  return (
    <span
      className={cn("ml-auto text-xs tracking-widest opacity-60", className)}
      {...props}
    />
  );
};

DropdownMenuShortcut.displayName = "DropdownMenuShortcut";

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuGroup,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuRadioGroup,
};
