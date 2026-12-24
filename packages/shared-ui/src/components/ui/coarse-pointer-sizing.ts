export const COARSE_POINTER_TEXT_BASE_CLASS =
  "text-sm pointer-coarse:text-base";

export const COARSE_POINTER_TEXT_SM_CLASS =
  "text-xs max-md:pointer-coarse:text-sm";

export const COARSE_POINTER_ICON_SIZE_CLASS =
  "size-4 max-md:pointer-coarse:size-5";

export const COARSE_POINTER_ICON_SIZE_SHRINK_CLASS =
  "size-4 shrink-0 max-md:pointer-coarse:size-5";

export const COARSE_POINTER_COMPACT_ICON_SIZE_CLASS =
  "size-3.5 max-md:pointer-coarse:size-5";

export const COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS =
  "size-3.5 shrink-0 max-md:pointer-coarse:size-5";

export const COARSE_POINTER_DOT_SIZE_CLASS =
  "size-1.5 max-md:pointer-coarse:size-2";

export const COARSE_POINTER_GLYPH_BOX_CLASS =
  "h-4 w-4 max-md:pointer-coarse:h-5 max-md:pointer-coarse:w-5";

export const COARSE_POINTER_CHECK_SLOT_CLASS =
  "h-3.5 w-3.5 max-md:pointer-coarse:h-5 max-md:pointer-coarse:w-5";

const HEADER_ICON_BUTTON_BOX_CLASS =
  "h-[28px] w-[28px] rounded-md p-0 pointer-coarse:h-[36px] pointer-coarse:w-[36px]";

export const COARSE_POINTER_HEADER_ICON_BUTTON_CLASS = `${HEADER_ICON_BUTTON_BOX_CLASS} [&_[data-icon-root]]:size-[16px] max-md:pointer-coarse:[&_[data-icon-root]]:size-[20px]`;

export const COARSE_POINTER_HEADER_REDUCED_GLYPH_ICON_BUTTON_CLASS = `${HEADER_ICON_BUTTON_BOX_CLASS} [&_[data-icon-root]]:size-[13px] max-md:pointer-coarse:[&_[data-icon-root]]:size-[16px]`;

export const COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS =
  "h-7 w-7 rounded-md p-0 [&_[data-icon-root]]:size-3.5 max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-9 max-md:pointer-coarse:[&_[data-icon-root]]:size-5";

export const COARSE_POINTER_CHILD_ICON_BUTTON_CLASS =
  "h-8 w-8 justify-center p-0 [&>[data-icon-root]]:size-4 max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-9 max-md:pointer-coarse:[&>[data-icon-root]]:size-5";

export const COARSE_POINTER_TOOLBAR_ACTION_BUTTON_CLASS =
  "h-7 rounded-md border-border bg-transparent px-2 text-xs font-medium text-foreground shadow-none hover:bg-state-hover hover:text-foreground max-md:pointer-coarse:h-9";

export const COARSE_POINTER_PROMPT_ACTION_BUTTON_CLASS =
  "h-8 px-2 transition-[color,background-color,border-color,opacity,box-shadow] max-md:pointer-coarse:h-10 max-md:pointer-coarse:px-3";

export const COARSE_POINTER_PROMPT_ICON_ACTION_BUTTON_CLASS =
  "size-auto h-8 px-2 transition-[color,background-color,border-color,opacity,box-shadow] max-md:pointer-coarse:h-10 max-md:pointer-coarse:px-3";

export const COARSE_POINTER_PROMPT_COMBO_BUTTON_CLASS =
  "h-8 w-8 rounded-l-none border-l border-l-primary-foreground/20 px-0 transition-[color,background-color,border-color,opacity,box-shadow] hover:border-l-primary-foreground/30 max-md:pointer-coarse:h-10 max-md:pointer-coarse:w-10";

export const CONTROL_SIZE = {
  xs: {
    height: "h-5",
    touch: "pointer-coarse:h-9",
    square: "size-5 pointer-coarse:size-9",
    inset: "px-1.5",
  },
  sm: {
    height: "h-6",
    touch: "pointer-coarse:h-8",
    square: "size-6 pointer-coarse:size-8",
    inset: "px-2.5",
    trackTouch: "pointer-coarse:h-7",
  },
  default: {
    height: "h-7",
    touch: "pointer-coarse:h-9",
    square: "size-7 pointer-coarse:size-9",
    inset: "px-3",
    trackTouch: "pointer-coarse:h-8",
  },
  lg: {
    height: "h-9",
    touch: "pointer-coarse:h-10",
    inset: "px-5",
  },
} as const;

export const COARSE_POINTER_INPUT_HEIGHT_CLASS = `${CONTROL_SIZE.default.height} ${CONTROL_SIZE.default.touch} max-md:pointer-coarse:h-10`;

export const COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS =
  "h-7 max-md:pointer-coarse:h-9";

export const COARSE_POINTER_ROW_HEIGHT_CLASS =
  "h-[var(--omnyo-sidebar-row-height)] max-md:pointer-coarse:h-[var(--omnyo-sidebar-row-height-coarse)]";

export const COARSE_POINTER_PROVIDER_TAB_SIZE_CLASS =
  "h-7 w-6 max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-9";

export const COARSE_POINTER_ROW_ACTION_SIZE_CLASS =
  "h-7 w-7 max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-9";
