import { FLOATING_PLACEMENT } from "./surface-styles.js";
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
  MENU_CHECKBOX_ITEM_BASE_CLASS,
  MENU_COMPACT_CHECKABLE_ITEM_BASE_CLASS,
  MENU_COMPACT_CONTENT_CLASS,
  MENU_COMPACT_ITEM_BASE_CLASS,
  MENU_COMPACT_LABEL_BASE_CLASS,
  MENU_COMPACT_SEPARATOR_BASE_CLASS,
  MENU_INSET_CLASS,
  menuContentClass,
  MENU_INDICATOR_SLOT_CLASS,
  MENU_ITEM_BASE_CLASS,
  MENU_ITEM_DESTRUCTIVE_STATE_CLASS,
  MENU_ITEM_DESTRUCTIVE_TOUCH_CLASS,
  MENU_ITEM_NEUTRAL_STATE_CLASS,
  MENU_LABEL_BASE_CLASS,
  MENU_RADIO_ITEM_BASE_CLASS,
  MENU_SEPARATOR_BASE_CLASS,
  MENU_SHORTCUT_BASE_CLASS,
  MENU_SUB_TRIGGER_BASE_CLASS,
  type MenuContentSize,
} from "./menu-styles.js";
import { MenuHoverProvider, useMenuItemHover } from "./menu-item-hover.js";
import { DISCLOSURE_CHEVRON_TRANSITION } from "./motion.js";
import { Icon } from "../../components/ui/icon.js";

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
    size?: MenuContentSize;
    scrollable?: boolean;
  }
>(
  (
    {
      className,
      sideOffset = FLOATING_PLACEMENT.sideOffset,
      collisionPadding = FLOATING_PLACEMENT.collisionPadding,
      children,
      mobileTitle,
      size = "auto",
      scrollable = false,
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
            className={cn(MENU_COMPACT_CONTENT_CLASS, className)}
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
          side={FLOATING_PLACEMENT.side}
          align={FLOATING_PLACEMENT.align}
          sideOffset={sideOffset}
          avoidCollisions={FLOATING_PLACEMENT.avoidCollisions}
          collisionPadding={collisionPadding}
          onCloseAutoFocus={(event) =>
            handleDesktopOverlayCloseAutoFocus(event, onCloseAutoFocus)
          }
          className={menuContentClass("dropdown", {
            size,
            scrollable,
            className,
          })}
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
          aria-label={domProps["aria-label"]}
          aria-current={domProps["aria-current"]}
          disabled={disabled}
          aria-disabled={disabled || undefined}
          aria-checked={ariaChecked}
          className={cn(
            MENU_COMPACT_ITEM_BASE_CLASS,
            inset && MENU_INSET_CLASS,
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
          MENU_ITEM_BASE_CLASS,
          variant === "destructive"
            ? MENU_ITEM_DESTRUCTIVE_STATE_CLASS
            : MENU_ITEM_NEUTRAL_STATE_CLASS,
          inset && MENU_INSET_CLASS,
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
          aria-label={domProps["aria-label"]}
          aria-current={domProps["aria-current"]}
          aria-checked={
            checked === "indeterminate" ? "mixed" : checked === true
          }
          disabled={disabled}
          aria-disabled={disabled || undefined}
          className={cn(MENU_COMPACT_CHECKABLE_ITEM_BASE_CLASS, className)}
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
              <Icon
                name={checked === "indeterminate" ? "Minus" : "Check"}
                className={COARSE_POINTER_CHECK_SLOT_CLASS}
              />
            )}
          </span>
          {children}
        </button>
      );
    }

    return (
      <DropdownMenuPrimitive.CheckboxItem
        ref={ref}
        className={cn(MENU_CHECKBOX_ITEM_BASE_CLASS, className)}
        checked={checked}
        onSelect={onSelect}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        textValue={_textValue}
        {...domProps}
        {...hoverProps}
      >
        <span className={MENU_INDICATOR_SLOT_CLASS}>
          <DropdownMenuPrimitive.ItemIndicator>
            <Icon
              name={checked === "indeterminate" ? "Minus" : "Check"}
              className={COARSE_POINTER_CHECK_SLOT_CLASS}
            />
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
        <div role="radiogroup" {...props}>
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
          aria-label={props["aria-label"]}
          aria-current={props["aria-current"]}
          aria-checked={checked}
          disabled={disabled}
          aria-disabled={disabled || undefined}
          data-disabled={disabled ? "" : undefined}
          data-state={checked ? "checked" : "unchecked"}
          className={cn(MENU_COMPACT_CHECKABLE_ITEM_BASE_CLASS, className)}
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
        className={cn(MENU_RADIO_ITEM_BASE_CLASS, className)}
        {...props}
        {...hoverProps}
      >
        <span className={MENU_INDICATOR_SLOT_CLASS}>
          <DropdownMenuPrimitive.ItemIndicator>
            <Icon name="Check" className="size-3.5" />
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
          MENU_COMPACT_LABEL_BASE_CLASS,
          inset && MENU_INSET_CLASS,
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
        MENU_LABEL_BASE_CLASS,
        inset && MENU_INSET_CLASS,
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
        className={cn(MENU_COMPACT_SEPARATOR_BASE_CLASS, className)}
      />
    );
  }

  return (
    <DropdownMenuPrimitive.Separator
      ref={ref}
      className={cn(MENU_SEPARATOR_BASE_CLASS, className)}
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

/** Submenus portal themselves. On a phone everything stays in the sheet. */
function DropdownMenuPortal(
  props: React.ComponentProps<typeof DropdownMenuPrimitive.Portal>,
) {
  const { isCompactViewport } = useResponsiveMenu();

  return isCompactViewport ? (
    props.children
  ) : (
    <DropdownMenuPrimitive.Portal {...props} />
  );
}

/**
 * A phone sheet has no room beside it, so a submenu there opens in place, under
 * the row that names it.
 */
const CompactSubContext = React.createContext<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contentId: string;
} | null>(null);

function DropdownMenuSub(
  props: React.ComponentProps<typeof DropdownMenuPrimitive.Sub>,
) {
  const { isCompactViewport } = useResponsiveMenu();

  return isCompactViewport ? (
    <CompactSub {...props} />
  ) : (
    <DropdownMenuPrimitive.Sub {...props} />
  );
}

function CompactSub({
  children,
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange: onControlledOpenChange,
}: React.ComponentProps<typeof DropdownMenuPrimitive.Sub>) {
  const [ownOpen, setOwnOpen] = React.useState(defaultOpen);
  const contentId = React.useId();
  const open = controlledOpen ?? ownOpen;

  const onOpenChange = React.useCallback(
    (next: boolean) => {
      setOwnOpen(next);
      onControlledOpenChange?.(next);
    },
    [onControlledOpenChange],
  );

  const context = React.useMemo(
    () => ({ open, onOpenChange, contentId }),
    [contentId, onOpenChange, open],
  );

  return (
    <CompactSubContext.Provider value={context}>
      {children}
    </CompactSubContext.Provider>
  );
}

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
      disabled,
      textValue,
      onPointerEnter: callerPointerEnter,
      onKeyDown: callerKeyDown,
      ...props
    },
    ref,
  ) => {
    const compactSub = React.useContext(CompactSubContext);

    const { hoverProps } = useMenuItemHover({
      onPointerEnter: callerPointerEnter,
      onKeyDown: callerKeyDown,
    });

    if (compactSub !== null) {
      return (
        <button
          ref={ref as React.RefCallback<HTMLButtonElement> | null}
          type="button"
          role="menuitem"
          aria-expanded={compactSub.open}
          aria-label={props["aria-label"]}
          aria-current={props["aria-current"]}
          aria-controls={compactSub.open ? compactSub.contentId : undefined}
          disabled={disabled}
          data-disabled={disabled ? "" : undefined}
          data-state={compactSub.open ? "open" : "closed"}
          className={cn(
            MENU_COMPACT_ITEM_BASE_CLASS,
            inset && MENU_INSET_CLASS,
            className,
          )}
          onClick={() => compactSub.onOpenChange(!compactSub.open)}
        >
          {children}
          <Icon
            name="ChevronRight"
            aria-hidden="true"
            className={cn(
              "ml-auto",
              DISCLOSURE_CHEVRON_TRANSITION,
              compactSub.open && "rotate-90",
            )}
          />
        </button>
      );
    }

    return (
      <DropdownMenuPrimitive.SubTrigger
        ref={ref}
        className={cn(
          MENU_SUB_TRIGGER_BASE_CLASS,
          inset && MENU_INSET_CLASS,
          className,
        )}
        disabled={disabled}
        textValue={textValue}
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
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.SubContent> & {
    size?: MenuContentSize;
    scrollable?: boolean;
  }
>(
  (
    {
      className,
      children,
      collisionPadding = FLOATING_PLACEMENT.collisionPadding,
      size = "auto",
      scrollable = false,
      ...props
    },
    ref,
  ) => {
    const compactSub = React.useContext(CompactSubContext);
    const scopeProps = usePortalScopeProps();

    if (compactSub !== null) {
      return compactSub.open ? (
        <div
          ref={ref}
          role="group"
          id={compactSub.contentId}
          aria-label={props["aria-label"]}
          aria-current={props["aria-current"]}
          className={cn("flex min-w-0 flex-col gap-0.5 pl-4", className)}
        >
          {children}
        </div>
      ) : null;
    }

    return (
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.SubContent
          ref={ref}
          {...scopeProps}
          avoidCollisions={FLOATING_PLACEMENT.avoidCollisions}
          collisionPadding={collisionPadding}
          className={menuContentClass("dropdown", {
            size,
            scrollable,
            className,
            submenu: true,
          })}
          {...props}
        >
          <MenuHoverProvider>{children}</MenuHoverProvider>
        </DropdownMenuPrimitive.SubContent>
      </DropdownMenuPrimitive.Portal>
    );
  },
);

DropdownMenuSubContent.displayName =
  DropdownMenuPrimitive.SubContent.displayName;

const DropdownMenuShortcut = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) => {
  return (
    <span className={cn(MENU_SHORTCUT_BASE_CLASS, className)} {...props} />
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
