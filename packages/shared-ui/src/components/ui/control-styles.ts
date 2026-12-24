import {
  COARSE_POINTER_INPUT_HEIGHT_CLASS,
  COARSE_POINTER_TEXT_BASE_CLASS,
  CONTROL_SIZE,
} from "./coarse-pointer-sizing.js";
import {
  FIELD_FOCUS_RING_CLASS,
  FIELD_INVALID_CLASS,
  FIELD_READ_ONLY_CLASS,
  FOCUS_RING_CLASS,
} from "./focus-ring.js";
import {
  CONTROL_HOVER_TRANSITION,
  SEGMENTED_INDICATOR_TRANSITION,
  TOGGLE_COLOR_TRANSITION,
  TOGGLE_MARK_TRANSITION,
  TOGGLE_THUMB_TRANSITION,
} from "./motion.js";
import { SPACE } from "./surface-styles.js";

const { xs, sm, default: standard, lg } = CONTROL_SIZE;

const radius = "rounded-md";

const disabled = "disabled:opacity-50";

const disabledField = `disabled:cursor-not-allowed ${disabled}`;

const icon = "[&_[data-icon-root]]:shrink-0";

const smallIcon = "[&_[data-icon-root]]:size-3.5";

export const CONTROL_LABEL_CLASS = "font-normal pointer-coarse:font-medium";

export const ACTION_BASE_CLASS = `inline-flex items-center justify-center ${SPACE.control.gap} ${radius} text-sm ${FOCUS_RING_CLASS} disabled:pointer-events-none ${disabled} [&_[data-icon-root]]:pointer-events-none [&_[data-icon-root]]:size-4 ${icon}`;

export const ACTION_HOVER_CLASS = "hover:bg-state-hover hover:text-foreground";

export const BUTTON_SIZE_CLASS = {
  default: `${standard.height} ${standard.touch} ${standard.inset} pointer-coarse:px-4 pointer-coarse:py-2`,
  xs: `${xs.height} ${xs.touch} ${xs.inset} ${SPACE.tight.gap} text-caption ${smallIcon} pointer-coarse:px-3`,
  sm: `${sm.height} ${sm.touch} ${sm.inset} pointer-coarse:px-3`,
  lg: `${lg.height} ${lg.touch} ${lg.inset} pointer-coarse:px-8`,
  icon: standard.square,
  "icon-sm": sm.square,
  "icon-xs": `${xs.square} ${smallIcon}`,
} as const;

export const TOGGLE_SIZE_CLASS = {
  sm: `h-8 min-w-8 ${xs.inset} max-md:pointer-coarse:h-9 max-md:pointer-coarse:min-w-9`,
  default: `${lg.height} min-w-9 px-2 max-md:pointer-coarse:h-10 max-md:pointer-coarse:min-w-10`,
  lg: `h-10 min-w-10 ${sm.inset} max-md:pointer-coarse:h-11 max-md:pointer-coarse:min-w-11`,
} as const;

export const CONTROL_GROUP_GAP = {
  inline: SPACE.tight.gap,
  stacked: SPACE.control.gap,
} as const;

export const SEGMENTED_SIZE = {
  sm: {
    track: `${sm.height} ${sm.trackTouch}`,
    segment: `${sm.inset} text-xs`,
  },
  default: {
    track: `${standard.height} ${standard.trackTouch}`,
    segment: `${standard.inset} text-sm`,
  },
} as const;

export const SEGMENTED_TRACK_CLASS =
  "relative isolate grid auto-cols-fr grid-flow-col items-stretch rounded-lg bg-surface-recessed [--segment-inset:calc(var(--spacing)*0.5)] p-(--segment-inset)";

export const SEGMENTED_INDICATOR_CLASS = `pointer-events-none absolute inset-y-(--segment-inset) left-(--segment-inset) -z-10 w-[calc((100%-2*var(--segment-inset))/var(--segment-count))] translate-x-[calc(var(--segment-index)*100%)] ${radius} bg-surface-thumb shadow-control ${SEGMENTED_INDICATOR_TRANSITION}`;

export const SEGMENTED_SEGMENT_BASE_CLASS = `flex min-w-0 items-center justify-center gap-1.5 whitespace-nowrap ${radius} ${CONTROL_LABEL_CLASS} ${disabled} ${smallIcon} ${icon}`;

const field = `flex w-full ${radius} border border-input bg-transparent ${CONTROL_HOVER_TRANSITION} ${FIELD_FOCUS_RING_CLASS} ${FIELD_INVALID_CLASS} ${disabledField}`;

const fieldInset = "px-2 pointer-coarse:px-3";

const editable = `${field} placeholder:text-muted-foreground ${FIELD_READ_ONLY_CLASS} ${COARSE_POINTER_TEXT_BASE_CLASS}`;

const select = `${field} ${fieldInset} items-center justify-between whitespace-nowrap py-0 pointer-coarse:py-2 text-sm data-placeholder:text-muted-foreground [&>span]:line-clamp-1`;

export const INPUT_CLASS = `${editable} ${fieldInset} py-1 ${COARSE_POINTER_INPUT_HEIGHT_CLASS} file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground`;

export const TEXTAREA_CLASS = `${editable} min-h-[60px] ${standard.inset} py-2`;

export const SELECT_TRIGGER_CLASS = {
  sm: `${select} ${sm.height} ${standard.touch}`,
  default: `${select} ${COARSE_POINTER_INPUT_HEIGHT_CLASS}`,
} as const;

const checked = "data-[state=checked]:bg-(--system-accent)";

const hitArea = "relative after:content-[''] after:absolute";

const choice = `${hitArea} ${FOCUS_RING_CLASS} ${disabledField} ${TOGGLE_COLOR_TRANSITION} ${checked}`;

export const CHOICE_BASE_CLASS = `${choice} size-4 border border-input shadow-xs after:-inset-1 pointer-coarse:after:-inset-3.5 aria-invalid:border-destructive data-[state=checked]:border-(--system-accent)`;

export const CHOICE_MARK_CLASS = `flex items-center justify-center ${TOGGLE_MARK_TRANSITION} data-[state=unchecked]:scale-95 data-[state=unchecked]:opacity-0`;

export const KNOB_CLASS =
  "rounded-full bg-(--material-knob) shadow-(--material-knob-shadow)";

const switchTrack = `inline-flex shrink-0 items-center rounded-full border-0 p-0.5 ${TOGGLE_COLOR_TRANSITION} ${checked} data-[state=unchecked]:bg-input`;

export const SWITCH_INDICATOR_CLASS = `pointer-events-none ${switchTrack}`;

export const SWITCH_TRACK_CLASS = `${switchTrack} ${hitArea} ${FOCUS_RING_CLASS} ${disabledField} peer cursor-pointer after:-inset-0 pointer-coarse:after:-inset-y-2.5 pointer-coarse:after:-inset-x-1`;

export const SWITCH_THUMB_CLASS = `${KNOB_CLASS} pointer-events-none block ring-0 ${TOGGLE_THUMB_TRANSITION} data-[state=unchecked]:translate-x-0`;

export const SWITCH_SIZE = {
  default: {
    track: "h-[22px] w-[38px]",
    thumb:
      "size-[18px] data-[state=checked]:translate-x-[16px] rtl:data-[state=checked]:-translate-x-[16px]",
  },
  sm: {
    track: "h-4 w-7",
    thumb:
      "size-3 data-[state=checked]:translate-x-3 rtl:data-[state=checked]:-translate-x-3",
  },
} as const;
