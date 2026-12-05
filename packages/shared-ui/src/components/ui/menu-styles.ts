import type * as React from "react";
import { MENU_ITEM_LAST_HOVERED_CLASS } from "./menu-item-hover.js";
import { LIST_HOVER_TRANSITION } from "./motion.js";

export const MENU_CONTENT_BASE_CLASS =
  "min-w-28 overflow-hidden rounded-xl bg-(--material-raised) p-1 text-popover-foreground shadow-(--material-shadow-raised)";

export const MENU_ITEM_BASE_CLASS = [
  "relative flex cursor-default select-none items-center gap-2 rounded-lg px-2 py-[0.3125rem] text-xs outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&>[data-icon-root]]:size-4 [&>[data-icon-root]]:shrink-0",
  LIST_HOVER_TRANSITION,
].join(" ");

export const MENU_ITEM_NEUTRAL_STATE_CLASS = [
  "focus:bg-state-hover focus:text-foreground",
  MENU_ITEM_LAST_HOVERED_CLASS,
].join(" ");

export const MENU_ITEM_DESTRUCTIVE_STATE_CLASS =
  "text-destructive-text focus:bg-destructive/15 focus:text-destructive-text data-[last-hovered]:bg-destructive/15 data-[last-hovered]:text-destructive-text";

export const MENU_ITEM_DESTRUCTIVE_TOUCH_CLASS =
  "text-destructive-text focus:bg-destructive/15 focus:text-destructive-text active:bg-destructive/20 active:text-destructive-text";

export const MENU_SUB_TRIGGER_BASE_CLASS = [
  "flex cursor-default select-none items-center gap-2 rounded-lg px-2 py-[0.3125rem] text-xs outline-none focus:bg-state-hover focus:text-foreground data-[state=open]:bg-state-active data-[state=open]:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&_[data-icon-root]]:pointer-events-none [&_[data-icon-root]]:size-4 [&_[data-icon-root]]:shrink-0",
  LIST_HOVER_TRANSITION,
  MENU_ITEM_LAST_HOVERED_CLASS,
].join(" ");

export const MENU_CHECKBOX_ITEM_BASE_CLASS = [
  "relative flex cursor-default select-none items-center gap-2 rounded-lg py-[0.3125rem] pl-2 pr-8 text-xs outline-none focus:bg-state-hover focus:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&>[data-icon-root]]:size-4 [&>[data-icon-root]]:shrink-0",
  LIST_HOVER_TRANSITION,
  MENU_ITEM_LAST_HOVERED_CLASS,
].join(" ");

export const MENU_RADIO_ITEM_BASE_CLASS = [
  "relative flex cursor-default select-none items-center gap-2 rounded-lg py-[0.3125rem] pl-8 pr-2 text-xs outline-none focus:bg-state-hover focus:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&>[data-icon-root]]:size-4 [&>[data-icon-root]]:shrink-0",
  LIST_HOVER_TRANSITION,
  MENU_ITEM_LAST_HOVERED_CLASS,
].join(" ");

export const MENU_LABEL_BASE_CLASS =
  "px-2 py-[0.3125rem] text-xs font-medium text-muted-foreground";

export const MENU_SEPARATOR_BASE_CLASS = "mx-2 my-1 h-px bg-border-hairline";

export const MENU_SHORTCUT_BASE_CLASS =
  "ml-auto pl-4 text-xs tracking-normal tabular-nums text-subtle-foreground";

export function preventSecondaryPointerUp<T extends HTMLElement>(
  caller?: React.PointerEventHandler<T>,
): React.PointerEventHandler<T> {
  return (event) => {
    caller?.(event);

    if (event.button !== 0) event.preventDefault();
  };
}
