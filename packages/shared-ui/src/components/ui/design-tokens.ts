export const ONYX_PALETTE = {
  sidebar: "#080809",
  canvas: "#0e0e10",
  panel: "#161618",
  popover: "#252529",
  ink: "#eaeaed",
  accent: "#f5f5f7",
} as const;

export const GLASS_DEFAULTS = {
  finish: 1,
  refraction: 1,
  composerBlur: 24,
  composerOpacity: 56,
  reflection: 5,
  headerBlur: 16,
  menuBlur: 20,
  menuOpacity: 76,
  toastBlur: 20,
  toastOpacity: 68,
} as const;

export const LAYOUT_DEFAULTS = {
  radiusPx: 8,
  spacingPx: 4,
  menuWidthPx: 352,
  menuPaddingPx: 5,
  rowPaddingPx: 4,
  panelPaddingPx: 16,
} as const;

export const MOTION_DURATION_MS = {
  floating: 110,
  dismiss: 80,
  toggle: 140,
  expand: 130,
  collapse: 100,
  fast: 150,
  base: 250,
  slow: 350,
  sheet: 160,
  sidebar: 60,
  panel: 90,
  drawer: 120,
  stagger: 30,
  voice: 1000,
  "voice-step": 180,
} as const;

export const HOVER_DELAY_MS = {
  immediate: 0,
  longPress: 450,
  hint: 350,
  preview: 300,
  close: 160,
  navigation: 200,
  navigationSkip: 300,
  tooltip: 700,
  tooltipSkip: 500,
} as const;

/** Distances consumed by Radix are CSS pixels. Pass explicit values only
 * when an anchor has different geometry (caret, text selection, etc.). */
const gap = { joined: 2, standard: 4, loose: 6, detached: 8 } as const;

const edge = { standard: 8, rail: 10, inset: 12, wide: 16 } as const;

export const FLOATING_PLACEMENT = {
  gap,
  edge,
  side: "bottom",
  align: "center",
  triggerAlign: "start",
  sideOffset: gap.standard,
  tooltipOffset: gap.loose,
  collisionPadding: edge.standard,
  avoidCollisions: true,
  menubar: { alignOffset: -gap.standard, sideOffset: gap.detached },
} as const;

export const SPACE = {
  none: { gap: "gap-0", inset: "p-0", before: "mt-0" },
  tight: { gap: "gap-1", inset: "p-1", before: "mt-1" },
  control: { gap: "gap-2", inset: "p-2", before: "mt-2" },
  row: { gap: "gap-3", inset: "p-3", before: "mt-3" },
  section: { gap: "gap-4", inset: "p-4", before: "mt-4" },
  card: { gap: "gap-5", inset: "p-5", before: "mt-5" },
  panel: { gap: "gap-6", inset: "p-6", before: "mt-6" },
} as const;

export type Space = keyof typeof SPACE;
