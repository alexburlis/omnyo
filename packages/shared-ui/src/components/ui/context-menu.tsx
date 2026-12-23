import * as React from "react";
import * as ContextMenuPrimitive from "@radix-ui/react-context-menu";
import { Slot } from "@radix-ui/react-slot";

import {
  isEditingContextMenuTarget,
  openKeyboardContextMenu,
  ownsContextMenuEvent,
} from "./context-menu-events.js";
import { cn } from "../../lib/utils";
import { usePortalScopeProps } from "../../lib/portal-scope";
import { COARSE_POINTER_CHECK_SLOT_CLASS } from "./coarse-pointer-sizing.js";
import {
  MENU_CHECKBOX_ITEM_BASE_CLASS,
  MENU_CONTENT_BASE_CLASS,
  MENU_CONTENT_SIZE_CLASSES,
  MENU_INDICATOR_SLOT_CLASS,
  MENU_ITEM_BASE_CLASS,
  MENU_ITEM_DESTRUCTIVE_STATE_CLASS,
  MENU_ITEM_NEUTRAL_STATE_CLASS,
  MENU_LABEL_BASE_CLASS,
  MENU_RADIO_ITEM_BASE_CLASS,
  MENU_SEPARATOR_BASE_CLASS,
  MENU_SUB_TRIGGER_BASE_CLASS,
  preventSecondaryPointerUp,
  type MenuContentSize,
} from "./menu-styles.js";
import { MenuHoverProvider, useMenuItemHover } from "./menu-item-hover.js";
import { FLOATING_FADE_MOTION } from "./motion.js";
import { Icon } from "../../components/ui/icon.js";
import {
  ContextMenuShortcut,
  NativeContextMenuContent,
  NativeContextMenuItem,
  NativeContextMenuLabel,
  NativeContextMenuRadioGroup,
  NativeContextMenuRoot,
  NativeContextMenuSeparator,
  NativeContextMenuSub,
  NativeContextMenuTrigger,
  NativeMenuBridgeContext,
  NativeMenuRootContext,
} from "./native-context-menu.js";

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
> & {
  size?: MenuContentSize;
  scrollable?: boolean;
};

type ContextMenuContentElement = React.ComponentRef<
  typeof ContextMenuPrimitive.Content
>;

type ContextMenuContentProps = React.ComponentPropsWithoutRef<
  typeof ContextMenuPrimitive.Content
> & {
  size?: MenuContentSize;
  scrollable?: boolean;
};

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

const CONTEXT_MENU_LAYER_CLASS =
  "z-[70] max-w-[calc(100vw-1rem)] max-h-[var(--radix-context-menu-content-available-height)] overflow-y-auto overscroll-contain [overflow-wrap:anywhere]";

function contextMenuContentClass(
  size: MenuContentSize,
  scrollable: boolean,
  className?: string,
) {
  return cn(
    MENU_CONTENT_BASE_CLASS,
    MENU_CONTENT_SIZE_CLASSES[size],
    CONTEXT_MENU_LAYER_CLASS,
    scrollable &&
      "max-h-[min(24rem,var(--radix-context-menu-content-available-height))]",
    "origin-(--radix-context-menu-content-transform-origin)",
    FLOATING_FADE_MOTION,
    className,
  );
}

type ContextMenuProps = React.ComponentProps<
  typeof ContextMenuPrimitive.Root
> & {
  nativeMenu?: boolean;
};

function ContextMenu({ nativeMenu = true, ...props }: ContextMenuProps) {
  const bridge = React.useContext(NativeMenuBridgeContext);

  if (nativeMenu && bridge) {
    return <NativeContextMenuRoot bridge={bridge} {...props} />;
  }

  return (
    <NativeMenuRootContext.Provider value={null}>
      <ContextMenuPrimitive.Root {...props} />
    </NativeMenuRootContext.Provider>
  );
}

const DEFAULT_IGNORED_CONTAINER_CONTEXT_TARGET_SELECTOR =
  'a[href], input, textarea, select, [contenteditable]:not([contenteditable="false"]), [data-no-context-menu]';

function isContainerContextMenuTarget(
  target: EventTarget | null,
  extraIgnoredSelector?: string,
): boolean {
  const element =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null;

  if (element === null) return false;

  if (
    element.closest(DEFAULT_IGNORED_CONTAINER_CONTEXT_TARGET_SELECTOR) !== null
  ) {
    return false;
  }

  if (extraIgnoredSelector && element.closest(extraIgnoredSelector) !== null) {
    return false;
  }

  return true;
}

type ContextMenuTriggerProps = React.ComponentPropsWithoutRef<
  typeof ContextMenuPrimitive.Trigger
> & {
  shouldOpen?: (event: React.MouseEvent) => boolean;
};

function HtmlContextMenuTarget({
  asChild,
  shouldOpen,
  onContextMenu,
  onPointerDown,
  ...props
}: React.ComponentPropsWithRef<"span"> &
  Pick<ContextMenuTriggerProps, "asChild" | "shouldOpen">) {
  const Target = asChild ? Slot : "span";

  return (
    <Target
      {...props}
      onContextMenu={(event) => {
        if (ownsContextMenuEvent(event) && (!shouldOpen || shouldOpen(event))) {
          onContextMenu?.(event);
        }
      }}
      onPointerDown={(event) => {
        if (
          event.pointerType === "mouse" ||
          (!shouldOpen && ownsContextMenuEvent(event))
        ) {
          onPointerDown?.(event);
        }
      }}
    />
  );
}

const ContextMenuTrigger = React.forwardRef<
  React.ComponentRef<typeof ContextMenuPrimitive.Trigger>,
  ContextMenuTriggerProps
>(({ shouldOpen, asChild, disabled, onKeyDown, children, ...props }, ref) => {
  const root = React.useContext(NativeMenuRootContext);

  const handleKeyDown: React.KeyboardEventHandler<HTMLSpanElement> = (
    event,
  ) => {
    onKeyDown?.(event);

    if (!disabled && event.currentTarget.contains(event.target as Node))
      openKeyboardContextMenu(event);
  };

  if (root) {
    return (
      <NativeContextMenuTrigger
        root={root}
        ref={ref}
        asChild={asChild}
        disabled={disabled}
        shouldOpen={(event) =>
          ownsContextMenuEvent(event) && (!shouldOpen || shouldOpen(event))
        }
        onKeyDown={handleKeyDown}
        {...props}
      >
        {children}
      </NativeContextMenuTrigger>
    );
  }

  return (
    <ContextMenuPrimitive.Trigger
      ref={ref}
      asChild
      disabled={disabled}
      onKeyDown={handleKeyDown}
      {...props}
    >
      <HtmlContextMenuTarget asChild={asChild} shouldOpen={shouldOpen}>
        {children}
      </HtmlContextMenuTarget>
    </ContextMenuPrimitive.Trigger>
  );
});

ContextMenuTrigger.displayName = ContextMenuPrimitive.Trigger.displayName;

function ContextMenuGroup(
  props: React.ComponentProps<typeof ContextMenuPrimitive.Group>,
) {
  const root = React.useContext(NativeMenuRootContext);

  return root ? props.children : <ContextMenuPrimitive.Group {...props} />;
}

function ContextMenuPortal(
  props: React.ComponentProps<typeof ContextMenuPrimitive.Portal>,
) {
  const root = React.useContext(NativeMenuRootContext);

  return root ? props.children : <ContextMenuPrimitive.Portal {...props} />;
}

function ContextMenuSub(
  props: React.ComponentProps<typeof ContextMenuPrimitive.Sub>,
) {
  const root = React.useContext(NativeMenuRootContext);

  return root ? (
    <NativeContextMenuSub>{props.children}</NativeContextMenuSub>
  ) : (
    <ContextMenuPrimitive.Sub {...props} />
  );
}

function ContextMenuRadioGroup(
  props: React.ComponentProps<typeof ContextMenuPrimitive.RadioGroup>,
) {
  const root = React.useContext(NativeMenuRootContext);

  return root ? (
    <NativeContextMenuRadioGroup {...props} />
  ) : (
    <ContextMenuPrimitive.RadioGroup {...props} />
  );
}

const HtmlContextMenuSubTrigger = React.forwardRef<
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
        className={cn(MENU_SUB_TRIGGER_BASE_CLASS, inset && "pl-7", className)}
        {...props}
        {...hoverProps}
      >
        {children}
        <Icon name="ChevronRight" className="ml-auto" />
      </ContextMenuPrimitive.SubTrigger>
    );
  },
);

HtmlContextMenuSubTrigger.displayName =
  ContextMenuPrimitive.SubTrigger.displayName;

function handleMenuContextMenu(
  caller: ContextMenuContentProps["onContextMenu"],
): React.MouseEventHandler<HTMLDivElement> {
  return (event) => {
    caller?.(event);

    if (
      event.target instanceof Element &&
      !isEditingContextMenuTarget(event.target)
    )
      event.preventDefault();
  };
}

const HtmlContextMenuSubContent = React.forwardRef<
  ContextMenuSubContentElement,
  ContextMenuSubContentProps
>(
  (
    {
      className,
      children,
      collisionPadding = 8,
      size = "auto",
      scrollable = false,
      onPointerUpCapture,
      ...props
    },
    ref,
  ) => (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.SubContent
        ref={ref}
        {...usePortalScopeProps()}
        data-omnyo-context-menu=""
        collisionPadding={collisionPadding}
        className={contextMenuContentClass(size, scrollable, className)}
        {...props}
        onContextMenu={handleMenuContextMenu(props.onContextMenu)}
        onPointerUpCapture={preventSecondaryPointerUp(onPointerUpCapture)}
      >
        <MenuHoverProvider>{children}</MenuHoverProvider>
      </ContextMenuPrimitive.SubContent>
    </ContextMenuPrimitive.Portal>
  ),
);

HtmlContextMenuSubContent.displayName =
  ContextMenuPrimitive.SubContent.displayName;

const HtmlContextMenuContent = React.forwardRef<
  ContextMenuContentElement,
  ContextMenuContentProps
>(
  (
    {
      className,
      children,
      collisionPadding = 8,
      size = "auto",
      scrollable = false,
      onPointerUpCapture,
      ...props
    },
    ref,
  ) => (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        ref={ref}
        {...usePortalScopeProps()}
        data-omnyo-context-menu=""
        collisionPadding={collisionPadding}
        className={contextMenuContentClass(size, scrollable, className)}
        {...props}
        onContextMenu={handleMenuContextMenu(props.onContextMenu)}
        onPointerUpCapture={preventSecondaryPointerUp(onPointerUpCapture)}
      >
        <MenuHoverProvider>{children}</MenuHoverProvider>
      </ContextMenuPrimitive.Content>
    </ContextMenuPrimitive.Portal>
  ),
);

HtmlContextMenuContent.displayName = ContextMenuPrimitive.Content.displayName;

const HtmlContextMenuItem = React.forwardRef<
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
          inset && "pl-7",
          className,
        )}
        {...props}
        {...hoverProps}
      />
    );
  },
);

HtmlContextMenuItem.displayName = ContextMenuPrimitive.Item.displayName;

const HtmlContextMenuCheckboxItem = React.forwardRef<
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
        <span className={MENU_INDICATOR_SLOT_CLASS}>
          <ContextMenuPrimitive.ItemIndicator>
            <Icon name="Check" className={COARSE_POINTER_CHECK_SLOT_CLASS} />
          </ContextMenuPrimitive.ItemIndicator>
        </span>
        {children}
      </ContextMenuPrimitive.CheckboxItem>
    );
  },
);

HtmlContextMenuCheckboxItem.displayName =
  ContextMenuPrimitive.CheckboxItem.displayName;

const HtmlContextMenuRadioItem = React.forwardRef<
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
        <span className={MENU_INDICATOR_SLOT_CLASS}>
          <ContextMenuPrimitive.ItemIndicator>
            <Icon name="Check" className="size-3.5" />
          </ContextMenuPrimitive.ItemIndicator>
        </span>
        {children}
      </ContextMenuPrimitive.RadioItem>
    );
  },
);

HtmlContextMenuRadioItem.displayName =
  ContextMenuPrimitive.RadioItem.displayName;

const HtmlContextMenuLabel = React.forwardRef<
  ContextMenuLabelElement,
  ContextMenuLabelProps
>(({ className, inset, ...props }, ref) => (
  <ContextMenuPrimitive.Label
    ref={ref}
    className={cn(MENU_LABEL_BASE_CLASS, inset && "pl-7", className)}
    {...props}
  />
));

HtmlContextMenuLabel.displayName = ContextMenuPrimitive.Label.displayName;

const HtmlContextMenuSeparator = React.forwardRef<
  ContextMenuSeparatorElement,
  ContextMenuSeparatorProps
>(({ className, ...props }, ref) => (
  <ContextMenuPrimitive.Separator
    ref={ref}
    className={cn(MENU_SEPARATOR_BASE_CLASS, className)}
    {...props}
  />
));

HtmlContextMenuSeparator.displayName =
  ContextMenuPrimitive.Separator.displayName;

const ContextMenuSubTrigger = React.forwardRef<
  ContextMenuSubTriggerElement,
  ContextMenuSubTriggerProps
>((props, ref) => {
  const root = React.useContext(NativeMenuRootContext);

  return root ? (
    <NativeContextMenuItem
      disabled={props.disabled}
      textValue={props.textValue}
      submenu
    >
      {props.children}
    </NativeContextMenuItem>
  ) : (
    <HtmlContextMenuSubTrigger ref={ref} {...props} />
  );
});

ContextMenuSubTrigger.displayName = HtmlContextMenuSubTrigger.displayName;

const ContextMenuSubContent = React.forwardRef<
  ContextMenuSubContentElement,
  ContextMenuSubContentProps
>((props, ref) => {
  const root = React.useContext(NativeMenuRootContext);

  return root ? (
    props.children
  ) : (
    <HtmlContextMenuSubContent ref={ref} {...props} />
  );
});

ContextMenuSubContent.displayName = HtmlContextMenuSubContent.displayName;

const ContextMenuContent = React.forwardRef<
  ContextMenuContentElement,
  ContextMenuContentProps
>((props, ref) => {
  const root = React.useContext(NativeMenuRootContext);

  return root ? (
    <NativeContextMenuContent
      root={root}
      label={props["aria-label"]}
      onCloseAutoFocus={props.onCloseAutoFocus}
    >
      {props.children}
    </NativeContextMenuContent>
  ) : (
    <HtmlContextMenuContent ref={ref} {...props} />
  );
});

ContextMenuContent.displayName = HtmlContextMenuContent.displayName;

const ContextMenuItem = React.forwardRef<
  ContextMenuItemElement,
  ContextMenuItemProps
>((props, ref) => {
  const root = React.useContext(NativeMenuRootContext);

  return root ? (
    <NativeContextMenuItem {...props} />
  ) : (
    <HtmlContextMenuItem ref={ref} {...props} />
  );
});

ContextMenuItem.displayName = HtmlContextMenuItem.displayName;

const ContextMenuCheckboxItem = React.forwardRef<
  ContextMenuCheckboxItemElement,
  ContextMenuCheckboxItemProps
>((props, ref) => {
  const root = React.useContext(NativeMenuRootContext);

  return root ? (
    <NativeContextMenuItem {...props} checkKind="checkbox" />
  ) : (
    <HtmlContextMenuCheckboxItem ref={ref} {...props} />
  );
});

ContextMenuCheckboxItem.displayName = HtmlContextMenuCheckboxItem.displayName;

const ContextMenuRadioItem = React.forwardRef<
  ContextMenuRadioItemElement,
  ContextMenuRadioItemProps
>((props, ref) => {
  const root = React.useContext(NativeMenuRootContext);

  return root ? (
    <NativeContextMenuItem
      {...props}
      checkKind="radio"
      radioValue={props.value}
    />
  ) : (
    <HtmlContextMenuRadioItem ref={ref} {...props} />
  );
});

ContextMenuRadioItem.displayName = HtmlContextMenuRadioItem.displayName;

const ContextMenuLabel = React.forwardRef<
  ContextMenuLabelElement,
  ContextMenuLabelProps
>((props, ref) => {
  const root = React.useContext(NativeMenuRootContext);

  return root ? (
    <NativeContextMenuLabel>{props.children}</NativeContextMenuLabel>
  ) : (
    <HtmlContextMenuLabel ref={ref} {...props} />
  );
});

ContextMenuLabel.displayName = HtmlContextMenuLabel.displayName;

const ContextMenuSeparator = React.forwardRef<
  ContextMenuSeparatorElement,
  ContextMenuSeparatorProps
>((props, ref) => {
  const root = React.useContext(NativeMenuRootContext);

  return root ? (
    <NativeContextMenuSeparator />
  ) : (
    <HtmlContextMenuSeparator ref={ref} {...props} />
  );
});

ContextMenuSeparator.displayName = HtmlContextMenuSeparator.displayName;

export {
  isEditingContextMenuTarget,
  openKeyboardContextMenu,
  NativeMenuBridgeContext,
  isContainerContextMenuTarget,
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
