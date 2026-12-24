import type * as React from "react";
import { INSET_FOCUS_RING_CLASS } from "./focus-ring.js";
import { cn } from "../../lib/utils.js";
import {
  FLOATING_MENU_MOTION,
  FLOATING_FADE_MOTION,
  LIST_HOVER_TRANSITION,
} from "./motion.js";

export const MENU_CONTENT_BASE_CLASS =
  "min-w-28 overflow-hidden rounded-xl omnyo-glass-popover p-1.25 text-popover-foreground";

export const MENU_CONTENT_SIZE_CLASSES = {
  auto: "",
  compact: "min-w-40",
  default: "min-w-44",
  wide: "min-w-52",
  picker: "w-60",
} as const;

export type MenuContentSize = keyof typeof MENU_CONTENT_SIZE_CLASSES;

export const MENU_CONTENT_SCROLLABLE_CLASS =
  "max-h-[min(24rem,var(--radix-popper-available-height,calc(100dvh-2rem)))] overflow-y-auto";

export const MENU_INSET_CLASS = "pl-7";

const ORIGIN = {
  context: "origin-(--radix-context-menu-content-transform-origin)",
  dropdown: "origin-(--radix-dropdown-menu-content-transform-origin)",
  menubar: "origin-(--radix-menubar-content-transform-origin)",
} as const;

export const MENU_WIDTH_CLASS =
  "max-w-[min(22rem,var(--radix-popper-available-width,calc(100vw-1rem)))]";

export function menuContentClass(
  surface: keyof typeof ORIGIN,
  {
    size = "auto",
    scrollable,
    submenu,
    className,
  }: {
    size?: MenuContentSize;
    scrollable?: boolean;
    submenu?: boolean;
    className?: string;
  } = {},
) {
  return cn(
    MENU_CONTENT_BASE_CLASS,
    MENU_CONTENT_SIZE_CLASSES[size],
    surface === "context" ? "z-[70]" : "z-50",
    MENU_WIDTH_CLASS,
    "max-h-(--radix-popper-available-height) overflow-y-auto overscroll-contain [overflow-wrap:anywhere]",
    scrollable && MENU_CONTENT_SCROLLABLE_CLASS,
    ORIGIN[surface],
    submenu || surface === "context"
      ? FLOATING_FADE_MOTION
      : FLOATING_MENU_MOTION,
    className,
  );
}

export const MENU_ITEM_BASE_CLASS = [
  "group/menu-item relative flex cursor-default select-none items-center gap-2 rounded-lg px-2 py-1 pointer-coarse:min-h-9 text-sm leading-4 font-normal outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&>[data-icon-root]]:size-4 [&>[data-icon-root]]:shrink-0 focus:[&_[data-icon-root]]:text-current data-[last-hovered]:[&_[data-icon-root]]:text-current data-[highlighted]:[&_[data-icon-root]]:text-current data-[state=open]:[&_[data-icon-root]]:text-current",
  LIST_HOVER_TRANSITION,
].join(" ");

export const MENU_COMPACT_CONTENT_CLASS =
  "flex min-w-0 flex-col gap-0.5 overflow-y-auto p-2 [overflow-wrap:anywhere]";

export const MENU_COMPACT_ITEM_BASE_CLASS = [
  "relative flex w-full cursor-default select-none items-center gap-2 rounded-lg px-2 py-1 pointer-coarse:min-h-11 max-md:pointer-coarse:py-2 text-left text-sm leading-4 focus:bg-state-hover focus:text-foreground active:bg-state-active active:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 [&>[data-icon-root]]:size-4 [&>[data-icon-root]]:shrink-0",
  INSET_FOCUS_RING_CLASS,
  LIST_HOVER_TRANSITION,
].join(" ");

export const MENU_COMPACT_CHECKABLE_ITEM_BASE_CLASS = [
  "relative flex w-full cursor-default select-none items-center rounded-lg py-1 pointer-coarse:min-h-11 max-md:pointer-coarse:py-2 pl-2 pr-8 text-left text-sm leading-4 focus:bg-state-hover focus:text-foreground active:bg-state-active active:text-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
  INSET_FOCUS_RING_CLASS,
  LIST_HOVER_TRANSITION,
].join(" ");

export const MENU_COMPACT_LABEL_BASE_CLASS =
  "px-2 pt-1 pb-0.5 max-md:pointer-coarse:py-1.5 text-caption leading-[14px] font-semibold text-muted-foreground";

export const MENU_COMPACT_SEPARATOR_BASE_CLASS =
  "mx-2 my-1 h-px border-0 bg-border-hairline";

export const MENU_ITEM_NEUTRAL_STATE_CLASS =
  "focus:bg-(--system-accent) focus:text-(--system-accent-foreground) data-[last-hovered]:bg-(--system-accent) data-[last-hovered]:text-(--system-accent-foreground) data-[highlighted]:bg-(--system-accent) data-[highlighted]:text-(--system-accent-foreground)";

export const MENU_ITEM_DESTRUCTIVE_STATE_CLASS =
  "text-destructive-text focus:bg-destructive focus:text-destructive-foreground data-[last-hovered]:bg-destructive data-[last-hovered]:text-destructive-foreground data-[highlighted]:bg-destructive data-[highlighted]:text-destructive-foreground";

export const MENU_ITEM_DESTRUCTIVE_TOUCH_CLASS =
  "text-destructive-text focus:bg-destructive/15 focus:text-destructive-text active:bg-destructive/20 active:text-destructive-text";

export const MENU_SUB_TRIGGER_BASE_CLASS = [
  MENU_ITEM_BASE_CLASS,
  MENU_ITEM_NEUTRAL_STATE_CLASS,
  "data-[state=open]:bg-(--system-accent) data-[state=open]:text-(--system-accent-foreground)",
].join(" ");

export const MENU_CHECKBOX_ITEM_BASE_CLASS = [
  MENU_ITEM_BASE_CLASS,
  MENU_ITEM_NEUTRAL_STATE_CLASS,
  MENU_INSET_CLASS,
  "pr-2",
].join(" ");

export const MENU_RADIO_ITEM_BASE_CLASS = MENU_CHECKBOX_ITEM_BASE_CLASS;

export const MENU_INDICATOR_SLOT_CLASS =
  "absolute left-2 flex size-3.5 items-center justify-center";

export const MENU_LABEL_BASE_CLASS =
  "px-2 pt-1 pb-0.5 text-caption leading-[14px] font-semibold text-muted-foreground";

export const MENU_LABEL_TRUNCATE_CLASS = "max-w-56 truncate";

export const MENU_HINT_LABEL_CLASS =
  "max-w-56 px-2 py-1 text-xs font-normal text-muted-foreground";

export const MENU_SEPARATOR_BASE_CLASS =
  "mx-2 my-1.25 h-(--hairline) bg-border-hairline";

export const MENU_SHORTCUT_BASE_CLASS =
  "ml-auto shrink-0 pl-4 max-md:pointer-coarse:hidden text-sm tracking-normal tabular-nums text-subtle-foreground group-focus/menu-item:text-current group-data-[last-hovered]/menu-item:text-current group-data-[highlighted]/menu-item:text-current group-data-[state=open]/menu-item:text-current group-data-[selected=true]/menu-item:text-current";

const NATIVE_MENU_LABEL_MAX_LENGTH = 110;

let menuGraphemes: Intl.Segmenter | undefined;

export function truncateMenuLabel(
  text: string,
  maxLength = NATIVE_MENU_LABEL_MAX_LENGTH,
): string {
  const normalized = text.replace(/\s+/g, " ").trim();

  if (normalized.length <= maxLength) {
    return normalized;
  }

  menuGraphemes ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });

  const cut = menuGraphemes
    .segment(normalized)
    .containing(Math.max(0, maxLength - 1));

  return `${normalized.slice(0, cut?.index ?? 0).trimEnd()}…`;
}

export function preventSecondaryPointerUp<T extends HTMLElement>(
  caller?: React.PointerEventHandler<T>,
): React.PointerEventHandler<T> {
  return (event) => {
    caller?.(event);

    if (event.button !== 0) event.preventDefault();
  };
}
