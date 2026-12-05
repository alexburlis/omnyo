import type { ReactNode } from "react";
import { Icon, type IconName } from "./icon";
import {
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuShortcut,
} from "./context-menu";
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
} from "./dropdown-menu";

export type ActionMenuSurface = "context" | "dropdown";

interface ActionMenuItemProps {
  children: ReactNode;
  variant?: "default" | "destructive";
  disabled?: boolean;
  inset?: boolean;
  icon?: IconName;
  shortcut?: string;
  textValue?: string;
  href?: string;
  onSelect?: (event: Event) => void;
  surface: ActionMenuSurface;
}

interface ActionMenuSeparatorProps {
  surface: ActionMenuSurface;
}

interface ActionMenuLabelProps {
  children: ReactNode;
  inset?: boolean;
  surface: ActionMenuSurface;
}

export function ActionMenuItem({
  children,
  variant,
  disabled,
  inset,
  icon,
  shortcut,
  textValue,
  href,
  onSelect,
  surface,
}: ActionMenuItemProps) {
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
        asChild={href !== undefined}
        inset={inset}
        variant={variant}
        disabled={disabled}
        onSelect={onSelect}
        textValue={textValue}
      >
        {body}
      </ContextMenuItem>
    );
  }

  return (
    <DropdownMenuItem
      asChild={href !== undefined}
      inset={inset}
      variant={variant}
      disabled={disabled}
      onSelect={onSelect}
      textValue={textValue}
    >
      {body}
    </DropdownMenuItem>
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
  surface,
}: ActionMenuLabelProps) {
  return surface === "context" ? (
    <ContextMenuLabel inset={inset}>{children}</ContextMenuLabel>
  ) : (
    <DropdownMenuLabel inset={inset}>{children}</DropdownMenuLabel>
  );
}
