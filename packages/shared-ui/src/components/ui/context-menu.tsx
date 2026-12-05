import * as React from "react";
import * as ContextMenuPrimitive from "@radix-ui/react-context-menu";

import { cn } from "../../lib/utils";
import { usePortalScopeProps } from "../../lib/portal-scope";
import { COARSE_POINTER_CHECK_SLOT_CLASS } from "./coarse-pointer-sizing.js";
import {
  MENU_CHECKBOX_ITEM_BASE_CLASS,
  MENU_CONTENT_BASE_CLASS,
  MENU_ITEM_BASE_CLASS,
  MENU_ITEM_DESTRUCTIVE_STATE_CLASS,
  MENU_ITEM_NEUTRAL_STATE_CLASS,
  MENU_LABEL_BASE_CLASS,
  MENU_RADIO_ITEM_BASE_CLASS,
  MENU_SEPARATOR_BASE_CLASS,
  MENU_SHORTCUT_BASE_CLASS,
  MENU_SUB_TRIGGER_BASE_CLASS,
  preventSecondaryPointerUp,
} from "./menu-styles.js";
import { MenuHoverProvider, useMenuItemHover } from "./menu-item-hover.js";
import { FLOATING_FADE_MOTION } from "./motion.js";
import { Icon } from "../../components/ui/icon.js";

type ContextMenuSubTriggerElement = React.ComponentRef<
  typeof ContextMenuPrimitive.SubTrigger
>;

type ContextMenuSubTriggerProps = React.ComponentPropsWithoutRef<
  typeof ContextMenuPrimitive.SubTrigger
> & {
  inset?: boolean;
};

type ContextMenuSubContentElement = React.ComponentRef<
  typeof ContextMenuPrimitive.SubContent
>;

type ContextMenuSubContentProps = React.ComponentPropsWithoutRef<
  typeof ContextMenuPrimitive.SubContent
>;

type ContextMenuContentElement = React.ComponentRef<
  typeof ContextMenuPrimitive.Content
>;

type ContextMenuContentProps = React.ComponentPropsWithoutRef<
  typeof ContextMenuPrimitive.Content
>;

type ContextMenuItemElement = React.ComponentRef<
  typeof ContextMenuPrimitive.Item
>;

type ContextMenuItemProps = React.ComponentPropsWithoutRef<
  typeof ContextMenuPrimitive.Item
> & {
  inset?: boolean;
  variant?: "default" | "destructive";
};

type ContextMenuCheckboxItemElement = React.ComponentRef<
  typeof ContextMenuPrimitive.CheckboxItem
>;

type ContextMenuCheckboxItemProps = React.ComponentPropsWithoutRef<
  typeof ContextMenuPrimitive.CheckboxItem
>;

type ContextMenuRadioItemElement = React.ComponentRef<
  typeof ContextMenuPrimitive.RadioItem
>;

type ContextMenuRadioItemProps = React.ComponentPropsWithoutRef<
  typeof ContextMenuPrimitive.RadioItem
>;

type ContextMenuLabelElement = React.ComponentRef<
  typeof ContextMenuPrimitive.Label
>;

type ContextMenuLabelProps = React.ComponentPropsWithoutRef<
  typeof ContextMenuPrimitive.Label
> & {
  inset?: boolean;
};

type ContextMenuSeparatorElement = React.ComponentRef<
  typeof ContextMenuPrimitive.Separator
>;

type ContextMenuSeparatorProps = React.ComponentPropsWithoutRef<
  typeof ContextMenuPrimitive.Separator
>;

type ContextMenuShortcutProps = React.HTMLAttributes<HTMLSpanElement>;

const CONTEXT_MENU_LAYER_CLASS = "z-[70]";

const ContextMenu = ContextMenuPrimitive.Root;

const ContextMenuTrigger = ContextMenuPrimitive.Trigger;

const ContextMenuGroup = ContextMenuPrimitive.Group;

const ContextMenuPortal = ContextMenuPrimitive.Portal;

const ContextMenuSub = ContextMenuPrimitive.Sub;

const ContextMenuRadioGroup = ContextMenuPrimitive.RadioGroup;

const ContextMenuSubTrigger = React.forwardRef<
  ContextMenuSubTriggerElement,
  ContextMenuSubTriggerProps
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
      <ContextMenuPrimitive.SubTrigger
        ref={ref}
        className={cn(MENU_SUB_TRIGGER_BASE_CLASS, inset && "pl-8", className)}
        {...props}
        {...hoverProps}
      >
        {children}
        <Icon name="ChevronRight" className="ml-auto" />
      </ContextMenuPrimitive.SubTrigger>
    );
  },
);

ContextMenuSubTrigger.displayName = ContextMenuPrimitive.SubTrigger.displayName;

const ContextMenuSubContent = React.forwardRef<
  ContextMenuSubContentElement,
  ContextMenuSubContentProps
>(
  (
    { className, children, collisionPadding = 8, onPointerUpCapture, ...props },
    ref,
  ) => (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.SubContent
        ref={ref}
        {...usePortalScopeProps()}
        collisionPadding={collisionPadding}
        className={cn(
          CONTEXT_MENU_LAYER_CLASS,
          MENU_CONTENT_BASE_CLASS,
          "origin-(--radix-context-menu-content-transform-origin)",
          FLOATING_FADE_MOTION,
          className,
        )}
        {...props}
        onPointerUpCapture={preventSecondaryPointerUp(onPointerUpCapture)}
      >
        <MenuHoverProvider>{children}</MenuHoverProvider>
      </ContextMenuPrimitive.SubContent>
    </ContextMenuPrimitive.Portal>
  ),
);

ContextMenuSubContent.displayName = ContextMenuPrimitive.SubContent.displayName;

const ContextMenuContent = React.forwardRef<
  ContextMenuContentElement,
  ContextMenuContentProps
>(
  (
    { className, children, collisionPadding = 8, onPointerUpCapture, ...props },
    ref,
  ) => (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        ref={ref}
        {...usePortalScopeProps()}
        collisionPadding={collisionPadding}
        className={cn(
          CONTEXT_MENU_LAYER_CLASS,
          MENU_CONTENT_BASE_CLASS,
          "origin-(--radix-context-menu-content-transform-origin)",
          FLOATING_FADE_MOTION,
          className,
        )}
        {...props}
        onPointerUpCapture={preventSecondaryPointerUp(onPointerUpCapture)}
      >
        <MenuHoverProvider>{children}</MenuHoverProvider>
      </ContextMenuPrimitive.Content>
    </ContextMenuPrimitive.Portal>
  ),
);

ContextMenuContent.displayName = ContextMenuPrimitive.Content.displayName;

const ContextMenuItem = React.forwardRef<
  ContextMenuItemElement,
  ContextMenuItemProps
>(
  (
    {
      className,
      inset,
      variant = "default",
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
      <ContextMenuPrimitive.Item
        ref={ref}
        data-variant={variant === "destructive" ? "destructive" : undefined}
        className={cn(
          MENU_ITEM_BASE_CLASS,
          variant === "destructive"
            ? MENU_ITEM_DESTRUCTIVE_STATE_CLASS
            : MENU_ITEM_NEUTRAL_STATE_CLASS,
          inset && "pl-8",
          className,
        )}
        {...props}
        {...hoverProps}
      />
    );
  },
);

ContextMenuItem.displayName = ContextMenuPrimitive.Item.displayName;

const ContextMenuCheckboxItem = React.forwardRef<
  ContextMenuCheckboxItemElement,
  ContextMenuCheckboxItemProps
>(
  (
    {
      className,
      children,
      checked,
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
      <ContextMenuPrimitive.CheckboxItem
        ref={ref}
        className={cn(MENU_CHECKBOX_ITEM_BASE_CLASS, className)}
        checked={checked}
        {...props}
        {...hoverProps}
      >
        <span
          className={cn(
            "absolute right-2 flex items-center justify-center",
            COARSE_POINTER_CHECK_SLOT_CLASS,
          )}
        >
          <ContextMenuPrimitive.ItemIndicator>
            <Icon name="Check" className={COARSE_POINTER_CHECK_SLOT_CLASS} />
          </ContextMenuPrimitive.ItemIndicator>
        </span>
        {children}
      </ContextMenuPrimitive.CheckboxItem>
    );
  },
);

ContextMenuCheckboxItem.displayName =
  ContextMenuPrimitive.CheckboxItem.displayName;

const ContextMenuRadioItem = React.forwardRef<
  ContextMenuRadioItemElement,
  ContextMenuRadioItemProps
>(
  (
    {
      className,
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
      <ContextMenuPrimitive.RadioItem
        ref={ref}
        className={cn(MENU_RADIO_ITEM_BASE_CLASS, className)}
        {...props}
        {...hoverProps}
      >
        <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center">
          <ContextMenuPrimitive.ItemIndicator>
            <Icon name="Circle" className="h-2 w-2 fill-current" />
          </ContextMenuPrimitive.ItemIndicator>
        </span>
        {children}
      </ContextMenuPrimitive.RadioItem>
    );
  },
);

ContextMenuRadioItem.displayName = ContextMenuPrimitive.RadioItem.displayName;

const ContextMenuLabel = React.forwardRef<
  ContextMenuLabelElement,
  ContextMenuLabelProps
>(({ className, inset, ...props }, ref) => (
  <ContextMenuPrimitive.Label
    ref={ref}
    className={cn(MENU_LABEL_BASE_CLASS, inset && "pl-8", className)}
    {...props}
  />
));

ContextMenuLabel.displayName = ContextMenuPrimitive.Label.displayName;

const ContextMenuSeparator = React.forwardRef<
  ContextMenuSeparatorElement,
  ContextMenuSeparatorProps
>(({ className, ...props }, ref) => (
  <ContextMenuPrimitive.Separator
    ref={ref}
    className={cn(MENU_SEPARATOR_BASE_CLASS, className)}
    {...props}
  />
));

ContextMenuSeparator.displayName = ContextMenuPrimitive.Separator.displayName;

function ContextMenuShortcut({
  className,
  ...props
}: ContextMenuShortcutProps) {
  return (
    <span className={cn(MENU_SHORTCUT_BASE_CLASS, className)} {...props} />
  );
}

ContextMenuShortcut.displayName = "ContextMenuShortcut";

export {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuCheckboxItem,
  ContextMenuRadioItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuGroup,
  ContextMenuPortal,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuRadioGroup,
};
