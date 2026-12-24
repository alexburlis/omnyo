import { FLOATING_PLACEMENT } from "./surface-styles.js";
import * as React from "react";
import * as MenubarPrimitive from "@radix-ui/react-menubar";

import { cn } from "../../lib/utils";
import { Icon } from "./icon";
import {
  MENU_SHORTCUT_BASE_CLASS,
  MENU_INSET_CLASS,
  menuContentClass,
  MENU_SUB_TRIGGER_BASE_CLASS,
  MENU_ITEM_BASE_CLASS,
  MENU_ITEM_NEUTRAL_STATE_CLASS,
  MENU_CHECKBOX_ITEM_BASE_CLASS,
  MENU_RADIO_ITEM_BASE_CLASS,
  MENU_INDICATOR_SLOT_CLASS,
  MENU_LABEL_BASE_CLASS,
  MENU_SEPARATOR_BASE_CLASS,
} from "./menu-styles.js";
import { usePortalScopeProps } from "../../lib/portal-scope";

function MenubarMenu({
  ...props
}: React.ComponentProps<typeof MenubarPrimitive.Menu>) {
  return <MenubarPrimitive.Menu {...props} />;
}

function MenubarGroup({
  ...props
}: React.ComponentProps<typeof MenubarPrimitive.Group>) {
  return <MenubarPrimitive.Group {...props} />;
}

function MenubarPortal({
  ...props
}: React.ComponentProps<typeof MenubarPrimitive.Portal>) {
  return <MenubarPrimitive.Portal {...props} />;
}

function MenubarRadioGroup({
  ...props
}: React.ComponentProps<typeof MenubarPrimitive.RadioGroup>) {
  return <MenubarPrimitive.RadioGroup {...props} />;
}

function MenubarSub({
  ...props
}: React.ComponentProps<typeof MenubarPrimitive.Sub>) {
  return <MenubarPrimitive.Sub data-slot="menubar-sub" {...props} />;
}

const Menubar = React.forwardRef<
  React.ElementRef<typeof MenubarPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof MenubarPrimitive.Root>
>(({ className, ...props }, ref) => (
  <MenubarPrimitive.Root
    ref={ref}
    className={cn(
      "flex h-9 items-center space-x-1 rounded-xl border bg-background p-1 shadow-xs",
      className,
    )}
    {...props}
  />
));

Menubar.displayName = MenubarPrimitive.Root.displayName;

const MenubarTrigger = React.forwardRef<
  React.ElementRef<typeof MenubarPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof MenubarPrimitive.Trigger>
>(({ className, ...props }, ref) => (
  <MenubarPrimitive.Trigger
    ref={ref}
    className={cn(MENU_SUB_TRIGGER_BASE_CLASS, "px-3", className)}
    {...props}
  />
));

MenubarTrigger.displayName = MenubarPrimitive.Trigger.displayName;

const MenubarSubTrigger = React.forwardRef<
  React.ElementRef<typeof MenubarPrimitive.SubTrigger>,
  React.ComponentPropsWithoutRef<typeof MenubarPrimitive.SubTrigger> & {
    inset?: boolean;
  }
>(({ className, inset, children, ...props }, ref) => (
  <MenubarPrimitive.SubTrigger
    ref={ref}
    className={cn(
      MENU_SUB_TRIGGER_BASE_CLASS,
      inset && MENU_INSET_CLASS,
      className,
    )}
    {...props}
  >
    {children}
    <Icon name="ChevronRight" className="ml-auto h-4 w-4" />
  </MenubarPrimitive.SubTrigger>
));

MenubarSubTrigger.displayName = MenubarPrimitive.SubTrigger.displayName;

const MenubarSubContent = React.forwardRef<
  React.ElementRef<typeof MenubarPrimitive.SubContent>,
  React.ComponentPropsWithoutRef<typeof MenubarPrimitive.SubContent>
>(({ className, ...props }, ref) => (
  <MenubarPrimitive.Portal>
    <MenubarPrimitive.SubContent
      ref={ref}
      {...usePortalScopeProps()}
      collisionPadding={FLOATING_PLACEMENT.collisionPadding}
      avoidCollisions={FLOATING_PLACEMENT.avoidCollisions}
      className={menuContentClass("menubar", {
        submenu: true,
        className: cn("min-w-32", className),
      })}
      {...props}
    />
  </MenubarPrimitive.Portal>
));

MenubarSubContent.displayName = MenubarPrimitive.SubContent.displayName;

const MenubarContent = React.forwardRef<
  React.ElementRef<typeof MenubarPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof MenubarPrimitive.Content>
>(
  (
    {
      className,
      align = FLOATING_PLACEMENT.triggerAlign,
      alignOffset = FLOATING_PLACEMENT.menubar.alignOffset,
      sideOffset = FLOATING_PLACEMENT.menubar.sideOffset,
      ...props
    },
    ref,
  ) => (
    <MenubarPrimitive.Portal>
      <MenubarPrimitive.Content
        ref={ref}
        {...usePortalScopeProps()}
        align={align}
        alignOffset={alignOffset}
        sideOffset={sideOffset}
        collisionPadding={FLOATING_PLACEMENT.collisionPadding}
        avoidCollisions={FLOATING_PLACEMENT.avoidCollisions}
        className={menuContentClass("menubar", {
          className: cn("min-w-48", className),
        })}
        {...props}
      />
    </MenubarPrimitive.Portal>
  ),
);

MenubarContent.displayName = MenubarPrimitive.Content.displayName;

const MenubarItem = React.forwardRef<
  React.ElementRef<typeof MenubarPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof MenubarPrimitive.Item> & {
    inset?: boolean;
  }
>(({ className, inset, ...props }, ref) => (
  <MenubarPrimitive.Item
    ref={ref}
    className={cn(
      MENU_ITEM_BASE_CLASS,
      MENU_ITEM_NEUTRAL_STATE_CLASS,
      inset && MENU_INSET_CLASS,
      className,
    )}
    {...props}
  />
));

MenubarItem.displayName = MenubarPrimitive.Item.displayName;

const MenubarCheckboxItem = React.forwardRef<
  React.ElementRef<typeof MenubarPrimitive.CheckboxItem>,
  React.ComponentPropsWithoutRef<typeof MenubarPrimitive.CheckboxItem>
>(({ className, children, checked, ...props }, ref) => (
  <MenubarPrimitive.CheckboxItem
    ref={ref}
    className={cn(MENU_CHECKBOX_ITEM_BASE_CLASS, className)}
    checked={checked}
    {...props}
  >
    <span className={MENU_INDICATOR_SLOT_CLASS}>
      <MenubarPrimitive.ItemIndicator>
        <Icon name="Check" className="size-3.5" />
      </MenubarPrimitive.ItemIndicator>
    </span>
    {children}
  </MenubarPrimitive.CheckboxItem>
));

MenubarCheckboxItem.displayName = MenubarPrimitive.CheckboxItem.displayName;

const MenubarRadioItem = React.forwardRef<
  React.ElementRef<typeof MenubarPrimitive.RadioItem>,
  React.ComponentPropsWithoutRef<typeof MenubarPrimitive.RadioItem>
>(({ className, children, ...props }, ref) => (
  <MenubarPrimitive.RadioItem
    ref={ref}
    className={cn(MENU_RADIO_ITEM_BASE_CLASS, className)}
    {...props}
  >
    <span className={MENU_INDICATOR_SLOT_CLASS}>
      <MenubarPrimitive.ItemIndicator>
        <Icon name="Check" className="size-3.5" />
      </MenubarPrimitive.ItemIndicator>
    </span>
    {children}
  </MenubarPrimitive.RadioItem>
));

MenubarRadioItem.displayName = MenubarPrimitive.RadioItem.displayName;

const MenubarLabel = React.forwardRef<
  React.ElementRef<typeof MenubarPrimitive.Label>,
  React.ComponentPropsWithoutRef<typeof MenubarPrimitive.Label> & {
    inset?: boolean;
  }
>(({ className, inset, ...props }, ref) => (
  <MenubarPrimitive.Label
    ref={ref}
    className={cn(MENU_LABEL_BASE_CLASS, inset && MENU_INSET_CLASS, className)}
    {...props}
  />
));

MenubarLabel.displayName = MenubarPrimitive.Label.displayName;

const MenubarSeparator = React.forwardRef<
  React.ElementRef<typeof MenubarPrimitive.Separator>,
  React.ComponentPropsWithoutRef<typeof MenubarPrimitive.Separator>
>(({ className, ...props }, ref) => (
  <MenubarPrimitive.Separator
    ref={ref}
    className={cn(MENU_SEPARATOR_BASE_CLASS, className)}
    {...props}
  />
));

MenubarSeparator.displayName = MenubarPrimitive.Separator.displayName;

const MenubarShortcut = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) => {
  return (
    <span className={cn(MENU_SHORTCUT_BASE_CLASS, className)} {...props} />
  );
};

MenubarShortcut.displayName = "MenubarShortcut";

export {
  Menubar,
  MenubarMenu,
  MenubarTrigger,
  MenubarContent,
  MenubarItem,
  MenubarSeparator,
  MenubarLabel,
  MenubarCheckboxItem,
  MenubarRadioGroup,
  MenubarRadioItem,
  MenubarPortal,
  MenubarSubContent,
  MenubarSubTrigger,
  MenubarGroup,
  MenubarSub,
  MenubarShortcut,
};
