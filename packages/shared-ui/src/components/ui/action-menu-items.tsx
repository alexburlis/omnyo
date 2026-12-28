import {
  forwardRef,
  type FocusEventHandler,
  type PointerEventHandler,
  type ReactNode,
} from "react";
import { Icon, type IconName } from "./icon";
import type { MenuContentSize } from "./menu-styles";
import {
  ContextMenuCheckboxItem,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
} from "./context-menu";
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "./dropdown-menu";

export type ActionMenuSurface = "context" | "dropdown";

interface ActionMenuItemProps {
  children: ReactNode;
  variant?: "default" | "destructive";
  disabled?: boolean;
  "aria-disabled"?: boolean | "true" | "false";
  inset?: boolean;
  icon?: IconName;
  shortcut?: string;
  textValue?: string;
  href?: string;
  className?: string;
  onSelect?: (event: Event) => void;
  onFocus?: FocusEventHandler<HTMLElement>;
  onBlur?: FocusEventHandler<HTMLElement>;
  onPointerEnter?: PointerEventHandler<HTMLDivElement>;
  onPointerMove?: PointerEventHandler<HTMLDivElement>;
  onPointerLeave?: PointerEventHandler<HTMLDivElement>;
  surface: ActionMenuSurface;
}

interface ActionMenuSeparatorProps {
  surface: ActionMenuSurface;
}

interface ActionMenuLabelProps {
  children: ReactNode;
  inset?: boolean;
  className?: string;
  surface: ActionMenuSurface;
}

interface ActionMenuCheckboxItemProps {
  children: ReactNode;
  checked?: boolean | "indeterminate";
  disabled?: boolean;
  textValue?: string;
  className?: string;
  onCheckedChange?: (checked: boolean) => void;
  onSelect?: (event: Event) => void;
  onFocus?: FocusEventHandler<HTMLElement>;
  onBlur?: FocusEventHandler<HTMLElement>;
  onPointerEnter?: PointerEventHandler<HTMLDivElement>;
  onPointerMove?: PointerEventHandler<HTMLDivElement>;
  onPointerLeave?: PointerEventHandler<HTMLDivElement>;
  surface: ActionMenuSurface;
}

interface ActionMenuRadioGroupProps {
  children: ReactNode;
  value?: string;
  onValueChange?: (value: string) => void;
  surface: ActionMenuSurface;
}

interface ActionMenuRadioItemProps {
  children: ReactNode;
  value: string;
  disabled?: boolean;
  textValue?: string;
  className?: string;
  onSelect?: (event: Event) => void;
  onFocus?: FocusEventHandler<HTMLElement>;
  onBlur?: FocusEventHandler<HTMLElement>;
  onPointerEnter?: PointerEventHandler<HTMLDivElement>;
  onPointerMove?: PointerEventHandler<HTMLDivElement>;
  onPointerLeave?: PointerEventHandler<HTMLDivElement>;
  surface: ActionMenuSurface;
}

interface ActionMenuSubProps {
  children: ReactNode;
  surface: ActionMenuSurface;
}

interface ActionMenuSubTriggerProps {
  children: ReactNode;
  icon?: IconName;
  disabled?: boolean;
  inset?: boolean;
  textValue?: string;
  className?: string;
  surface: ActionMenuSurface;
}

interface ActionMenuSubContentProps {
  children: ReactNode;
  className?: string;
  size?: MenuContentSize;
  scrollable?: boolean;
  "aria-label"?: string;
  surface: ActionMenuSurface;
}

interface ActionMenuShortcutProps {
  children: ReactNode;
  className?: string;
  surface: ActionMenuSurface;
}

export const ActionMenuItem = forwardRef<HTMLDivElement, ActionMenuItemProps>(
  function ActionMenuItem(
    {
      children,
      variant,
      disabled,
      "aria-disabled": ariaDisabled,
      inset,
      icon,
      shortcut,
      textValue,
      href,
      className,
      onSelect,
      surface,
      ...restProps
    },
    ref,
  ) {
    const MenuShortcut =
      surface === "context" ? ContextMenuShortcut : DropdownMenuShortcut;

    const content = (
      <>
        {icon === undefined ? null : <Icon name={icon} aria-hidden="true" />}
        {children}
        {shortcut === undefined ? null : (
          <MenuShortcut aria-hidden="true">{shortcut}</MenuShortcut>
        )}
      </>
    );

    const body = href === undefined ? content : <a href={href}>{content}</a>;

    if (surface === "context") {
      return (
        <ContextMenuItem
          ref={ref}
          asChild={href !== undefined}
          inset={inset}
          variant={variant}
          disabled={disabled}
          aria-disabled={ariaDisabled ?? (disabled || undefined)}
          className={className}
          onSelect={onSelect}
          textValue={textValue}
          {...restProps}
        >
          {body}
        </ContextMenuItem>
      );
    }

    return (
      <DropdownMenuItem
        ref={ref}
        asChild={href !== undefined}
        inset={inset}
        variant={variant}
        disabled={disabled}
        aria-disabled={ariaDisabled ?? (disabled || undefined)}
        className={className}
        onSelect={onSelect}
        textValue={textValue}
        {...restProps}
      >
        {body}
      </DropdownMenuItem>
    );
  },
);

export function ActionMenuCheckboxItem({
  children,
  checked,
  disabled,
  textValue,
  className,
  onCheckedChange,
  onSelect,
  surface,
}: ActionMenuCheckboxItemProps) {
  return surface === "context" ? (
    <ContextMenuCheckboxItem
      checked={checked}
      disabled={disabled}
      textValue={textValue}
      className={className}
      onCheckedChange={onCheckedChange}
      onSelect={onSelect}
    >
      {children}
    </ContextMenuCheckboxItem>
  ) : (
    <DropdownMenuCheckboxItem
      checked={checked}
      disabled={disabled}
      textValue={textValue}
      className={className}
      onCheckedChange={onCheckedChange}
      onSelect={onSelect}
    >
      {children}
    </DropdownMenuCheckboxItem>
  );
}

export function ActionMenuRadioGroup({
  children,
  value,
  onValueChange,
  surface,
}: ActionMenuRadioGroupProps) {
  return surface === "context" ? (
    <ContextMenuRadioGroup value={value} onValueChange={onValueChange}>
      {children}
    </ContextMenuRadioGroup>
  ) : (
    <DropdownMenuRadioGroup value={value} onValueChange={onValueChange}>
      {children}
    </DropdownMenuRadioGroup>
  );
}

export function ActionMenuRadioItem({
  children,
  value,
  disabled,
  textValue,
  className,
  onSelect,
  surface,
}: ActionMenuRadioItemProps) {
  return surface === "context" ? (
    <ContextMenuRadioItem
      value={value}
      disabled={disabled}
      textValue={textValue}
      className={className}
      onSelect={onSelect}
    >
      {children}
    </ContextMenuRadioItem>
  ) : (
    <DropdownMenuRadioItem
      value={value}
      disabled={disabled}
      textValue={textValue}
      className={className}
      onSelect={onSelect}
    >
      {children}
    </DropdownMenuRadioItem>
  );
}

export function ActionMenuSub({ children, surface }: ActionMenuSubProps) {
  return surface === "context" ? (
    <ContextMenuSub>{children}</ContextMenuSub>
  ) : (
    <DropdownMenuSub>{children}</DropdownMenuSub>
  );
}

export function ActionMenuSubTrigger({
  children,
  icon,
  disabled,
  inset,
  textValue,
  className,
  surface,
}: ActionMenuSubTriggerProps) {
  const body = (
    <>
      {icon === undefined ? null : <Icon name={icon} aria-hidden="true" />}
      {children}
    </>
  );

  return surface === "context" ? (
    <ContextMenuSubTrigger
      disabled={disabled}
      inset={inset}
      textValue={textValue}
      className={className}
    >
      {body}
    </ContextMenuSubTrigger>
  ) : (
    <DropdownMenuSubTrigger
      disabled={disabled}
      inset={inset}
      textValue={textValue}
      className={className}
    >
      {body}
    </DropdownMenuSubTrigger>
  );
}

export function ActionMenuSubContent({
  children,
  className,
  size,
  scrollable,
  "aria-label": ariaLabel,
  surface,
}: ActionMenuSubContentProps) {
  return surface === "context" ? (
    <ContextMenuSubContent
      aria-label={ariaLabel}
      size={size}
      scrollable={scrollable}
      className={className}
    >
      {children}
    </ContextMenuSubContent>
  ) : (
    <DropdownMenuSubContent
      aria-label={ariaLabel}
      size={size}
      scrollable={scrollable}
      className={className}
    >
      {children}
    </DropdownMenuSubContent>
  );
}

export function ActionMenuShortcut({
  children,
  className,
  surface,
}: ActionMenuShortcutProps) {
  return surface === "context" ? (
    <ContextMenuShortcut className={className} aria-hidden="true">
      {children}
    </ContextMenuShortcut>
  ) : (
    <DropdownMenuShortcut className={className} aria-hidden="true">
      {children}
    </DropdownMenuShortcut>
  );
}

export function ActionMenuSeparator({ surface }: ActionMenuSeparatorProps) {
  return surface === "context" ? (
    <ContextMenuSeparator />
  ) : (
    <DropdownMenuSeparator />
  );
}

export function ActionMenuLabel({
  children,
  inset,
  className,
  surface,
}: ActionMenuLabelProps) {
  return surface === "context" ? (
    <ContextMenuLabel inset={inset} className={className}>
      {children}
    </ContextMenuLabel>
  ) : (
    <DropdownMenuLabel inset={inset} className={className}>
      {children}
    </DropdownMenuLabel>
  );
}
