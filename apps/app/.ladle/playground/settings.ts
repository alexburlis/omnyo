import {
  FLOATING_PLACEMENT,
  GLASS_DEFAULTS,
  HOVER_DELAY_MS,
  LAYOUT_DEFAULTS,
  MOTION_DURATION_MS,
  ONYX_PALETTE,
} from "@omnyo/shared-ui/design-tokens";

import { DEFAULT_TOAST_DURATION } from "@/components/ui/app-toast";
import type { NotificationDemo } from "./notifications";

import { decisionExamples, requestStates } from "./decision-examples";

export const workspaceExamples = {
  "": "Inbox · Sentry question",
  "new-chat": "Chats · New chat",
  pilot: "Chats · Chatbox and progress",
  narrow: "Chats · 280 px sidebar",
  working: "Working + queue",
  ...decisionExamples,
  ...requestStates,
  slow: "Slow chat switch",
  "load-error": "Failed chat switch",
  loading: "Destinations loading",
  offline: "No machines online",
  "no-projects": "No projects",
  "send-error": "Failed first message",
  first: "First conversation",
  "empty-archive": "Empty archive",
  "long-title": "Long title",
  "long-names": "Long destinations",
  "no-progress": "No progress",
  two: "Goal and tasks",
  one: "Tasks only",
  "long-tasks": "Long checklist",
  "empty-tasks": "Empty checklist",
} as const;

export function workspaceExample(value?: string | null) {
  return value && Object.hasOwn(workspaceExamples, value) ? value : "";
}

export const STRESS_SAMPLES = {
  inbox: "Inbox flows",
  question: "Queue + ask",
  sidebar: "Busy sidebar",
  history: "Long chat",
  draft: "Long draft",
  labels: "Long labels",
  pressure: "All at once",
  glance: "Live status",
  archive: "Archive",
  recap: "Long recap",
  review: "Recap + long draft",
} as const;

export const BASIC_SAMPLES = {
  chat: "Default",
  empty: "Empty",
  idle: "Idle",
  working: "Working",
  queued: "Queue",
  recovery: "Recovery",
} as const;

export const COMPOSER_SAMPLES = { ...BASIC_SAMPLES, ...STRESS_SAMPLES };

export const SCENARIO_NOTES: Record<keyof typeof STRESS_SAMPLES, string> = {
  inbox:
    "Reply to a bot. Its chat stays open. Open another chat within eight seconds to see an unread result. Use Simulate to ask again, wait or fail.",
  glance: "Open Glance while the route checks are running.",
  archive:
    "Compare the archive actions with Original. Try Not ready or Archive.",
  recap: "A long result and test report. Open Glance to read both.",
  review:
    "Glance opens over a multiline draft. Select 1280 × 720 to try a small laptop.",
  question:
    "18 queued messages. Open Needs you to answer without leaving the chat.",
  sidebar:
    "120 chats in 16 projects. Expand the first chat to see 68 children.",
  history: "28 messages, including a multi-route report. Try Find in chat.",
  draft: "A multiline draft with a checklist and a long file path.",
  labels:
    "Long project, chat, model and branch names. Open each menu to see the full text.",
  pressure:
    "A question, 18 queued messages, a long draft and chat, and a busy sidebar.",
};

export type ComposerSample = keyof typeof COMPOSER_SAMPLES;

export function composerSample(
  value: string | null | undefined,
): ComposerSample {
  return value && Object.hasOwn(COMPOSER_SAMPLES, value)
    ? (value as ComposerSample)
    : "chat";
}

export const TOAST_SAMPLES = {
  message: "Message",
  success: "Success",
  error: "Error",
  warning: "Warning",
  loading: "Loading",
  stack: "Stack",
  burst: "Long alerts",
  needs: "Needs you",
  clear: "Clear",
} satisfies Record<NotificationDemo, string>;

export function toastSample(
  value: string | null | undefined,
): NotificationDemo {
  return value && Object.hasOwn(TOAST_SAMPLES, value)
    ? (value as NotificationDemo)
    : "clear";
}

const colors = {
  sidebar: ONYX_PALETTE.sidebar,
  canvas: ONYX_PALETTE.canvas,
  panel: ONYX_PALETTE.panel,
  popover: ONYX_PALETTE.popover,
  ink: ONYX_PALETTE.ink,
  accent: ONYX_PALETTE.accent,
};

const numbers = {
  glass: GLASS_DEFAULTS.finish,
  refraction: GLASS_DEFAULTS.refraction,
  composerBlur: GLASS_DEFAULTS.composerBlur,
  composerOpacity: GLASS_DEFAULTS.composerOpacity,
  reflection: GLASS_DEFAULTS.reflection,
  headerBlur: GLASS_DEFAULTS.headerBlur,
  menuBlur: GLASS_DEFAULTS.menuBlur,
  menuOpacity: GLASS_DEFAULTS.menuOpacity,
  toastDuration: DEFAULT_TOAST_DURATION,
  toastBlur: GLASS_DEFAULTS.toastBlur,
  toastOpacity: GLASS_DEFAULTS.toastOpacity,
  radius: LAYOUT_DEFAULTS.radiusPx,
  spacing: LAYOUT_DEFAULTS.spacingPx,
  menuWidth: LAYOUT_DEFAULTS.menuWidthPx,
  menuPadding: LAYOUT_DEFAULTS.menuPaddingPx,
  rowPadding: LAYOUT_DEFAULTS.rowPaddingPx,
  panelPadding: LAYOUT_DEFAULTS.panelPaddingPx,
  gap: FLOATING_PLACEMENT.sideOffset,
  edge: FLOATING_PLACEMENT.collisionPadding,
  preview: HOVER_DELAY_MS.preview,
  close: HOVER_DELAY_MS.close,
  floating: MOTION_DURATION_MS.floating,
  dismiss: MOTION_DURATION_MS.dismiss,
  toggle: MOTION_DURATION_MS.toggle,
  expand: MOTION_DURATION_MS.expand,
  collapse: MOTION_DURATION_MS.collapse,
  sheet: MOTION_DURATION_MS.sheet,
};

type ColorKey = keyof typeof colors;

type NumberKey = keyof typeof numbers;

export type Settings = Record<ColorKey, string> & Record<NumberKey, number>;

export type SettingKey = keyof Settings;

export const DEFAULTS: Settings = { ...colors, ...numbers };

export type Control = {
  label: string;
  source: string;
} & (
  | { kind: "color"; key: ColorKey; unit: "" }
  | {
      kind: "number";
      key: NumberKey;
      unit: "px" | "ms" | "%" | "";
      min: number;
      max: number;
      step: number;
    }
);

function color(key: ColorKey, label: string, source: string): Control {
  return { kind: "color", key, label, source, unit: "" };
}

function pixels(
  key: NumberKey,
  label: string,
  source: string,
  min: number,
  max: number,
  step = 1,
): Control {
  return { kind: "number", key, label, source, min, max, step, unit: "px" };
}

function percent(
  key: "reflection" | "composerOpacity" | "menuOpacity" | "toastOpacity",
  label: string,
  source: string,
): Control {
  return {
    kind: "number",
    key,
    label,
    source,
    unit: "%",
    min: 0,
    max: 100,
    step: 1,
  };
}

function timing(
  key:
    | "preview"
    | "close"
    | "floating"
    | "dismiss"
    | "toggle"
    | "sheet"
    | "expand"
    | "collapse",
  label: string,
): Control {
  const delay = key === "preview" || key === "close";

  return {
    kind: "number",
    key,
    label,
    source: delay ? `HOVER_DELAY_MS.${key}` : `MOTION_DURATION_MS.${key}`,
    min: 0,
    max: delay ? 1200 : 600,
    step: 1,
    unit: "ms",
  };
}

export const GROUPS: readonly {
  label: string;
  controls: readonly Control[];
}[] = [
  {
    label: "Glass",
    controls: [
      {
        kind: "number",
        key: "glass",
        label: "Glass finish",
        source: "data-material-finish",
        min: 0,
        max: 1,
        step: 1,
        unit: "",
      },
      {
        kind: "number",
        key: "refraction",
        label: "Edge refraction",
        source: "--glass-edge-filter",
        min: 0,
        max: 1,
        step: 1,
        unit: "",
      },
      {
        kind: "number",
        key: "toastDuration",
        label: "Toast duration",
        source: "DEFAULT_TOAST_DURATION",
        min: 0,
        max: 15000,
        step: 100,
        unit: "ms",
      },
      pixels("toastBlur", "Toast blur", "--glass-toast-blur", 0, 48),
      percent("toastOpacity", "Toast opacity", "--glass-toast-opacity"),
      pixels("composerBlur", "Composer blur", "--glass-composer-blur", 0, 48),
      percent(
        "composerOpacity",
        "Composer opacity",
        "--glass-composer-opacity",
      ),
      percent(
        "reflection",
        "Composer reflection",
        "--composer-reflection-strength",
      ),
      pixels("headerBlur", "Header blur", "--material-header-filter", 0, 48),
      pixels("menuBlur", "Menu blur", "--glass-popover-blur", 0, 48),
      percent("menuOpacity", "Menu opacity", "--glass-popover-opacity"),
    ],
  },
  {
    label: "Colors",
    controls: [
      color("sidebar", "Sidebar", "--window-backdrop"),
      color("canvas", "Canvas", "--material-onyx-canvas"),
      color("panel", "Panel", "--material-panel"),
      color("popover", "Popover", "--popover"),
      color("ink", "Text", "--material-onyx-ink"),
      color("accent", "Accent", "--primary"),
    ],
  },
  {
    label: "Layout",
    controls: [
      pixels("radius", "Corner radius", "--radius", 4, 24),
      pixels("spacing", "Spacing unit", "--spacing", 2, 8, 0.25),
      pixels("menuWidth", "Menu width cap", "MENU_WIDTH_CLASS", 176, 640),
      pixels(
        "menuPadding",
        "Menu padding",
        "MENU_CONTENT_BASE_CLASS (p-1.25)",
        0,
        24,
      ),
      pixels("rowPadding", "Row padding", "MENU_ITEM_BASE_CLASS (py-1)", 0, 16),
      pixels(
        "panelPadding",
        "Popover padding",
        "FLOATING_PANEL_CLASS (SPACE.section.inset)",
        0,
        40,
      ),
      pixels("gap", "Trigger gap", "FLOATING_PLACEMENT.sideOffset", 0, 32),
      pixels(
        "edge",
        "Edge clearance",
        "FLOATING_PLACEMENT.collisionPadding",
        0,
        48,
      ),
    ],
  },
  {
    label: "Motion",
    controls: [
      timing("expand", "Panel open"),
      timing("collapse", "Panel close"),
      timing("preview", "Hover delay"),
      timing("close", "Close delay"),
      timing("floating", "Menu open"),
      timing("dismiss", "Menu dismiss"),
      timing("toggle", "Toggle"),
      timing("sheet", "Sheet"),
    ],
  },
];

const controls = GROUPS.flatMap((group) => group.controls);

function changes(settings: Settings): Control[] {
  return controls.filter(({ key }) => settings[key] !== DEFAULTS[key]);
}

export function changedKeys(settings: Settings): SettingKey[] {
  return changes(settings).map(({ key }) => key);
}

export function encodeSettings(settings: Settings): string {
  const fields = changes(settings).map(
    ({ key }) => `${key}-${String(settings[key]).replace(/^#/, "")}`,
  );

  return fields.length ? ["v1", ...fields].join("_") : "";
}

export function decodeSettings(value: string | null | undefined): Settings {
  const result = { ...DEFAULTS };

  if (!value || value.length > 1024) return result;

  const [version, ...fields] = value.split("_");

  if (version !== "v1") return result;

  for (const field of fields) {
    const separator = field.indexOf("-");
    const key = field.slice(0, separator);
    const raw = field.slice(separator + 1);
    const control = controls.find((candidate) => candidate.key === key);

    if (!control) continue;

    if (control.kind === "color") {
      if (/^[0-9a-f]{6}$/i.test(raw))
        result[control.key] = `#${raw.toLowerCase()}`;
      continue;
    }

    if (!/^\d+(?:\.\d+)?$/.test(raw)) continue;

    const number = Number(raw);

    if (
      number >= control.min &&
      number <= control.max &&
      Number.isInteger((number - control.min) / control.step)
    ) {
      result[control.key] = number;
    }
  }

  return result;
}

export function handoff(settings: Settings): string {
  const lines = changes(settings).map(({ label, source, key, unit }) => {
    const delta =
      key === "glass"
        ? "glass → matte"
        : key === "refraction"
          ? "on → off"
          : `${DEFAULTS[key]}${unit} → ${settings[key]}${unit}`;

    return `- ${label} (${source}) ${delta}${key === "toastDuration" && !settings[key] ? " (hold until dismissed)" : ""}`;
  });

  return lines.length
    ? [
        "Apply these Onyx design changes and preserve all other defaults.",
        ...lines,
      ].join("\n")
    : "Onyx defaults are unchanged.";
}
