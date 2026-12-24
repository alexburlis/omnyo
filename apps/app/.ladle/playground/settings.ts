import {
  FLOATING_PLACEMENT,
  HOVER_DELAY_MS,
  MOTION_DURATION_MS,
} from "@omnyo/shared-ui/design-tokens";

const colors = {
  sidebar: "#080809",
  canvas: "#0e0e10",
  panel: "#161618",
  popover: "#252529",
  ink: "#eaeaed",
  accent: "#f5f5f7",
};

const numbers = {
  radius: 8,
  spacing: 4,
  menuWidth: 352,
  menuPadding: 5,
  rowPadding: 4,
  panelPadding: 16,
  gap: FLOATING_PLACEMENT.sideOffset,
  edge: FLOATING_PLACEMENT.collisionPadding,
  preview: HOVER_DELAY_MS.preview,
  close: HOVER_DELAY_MS.close,
  floating: MOTION_DURATION_MS.floating,
  dismiss: MOTION_DURATION_MS.dismiss,
  toggle: MOTION_DURATION_MS.toggle,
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
      unit: "px" | "ms";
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

function timing(
  key: "preview" | "close" | "floating" | "dismiss" | "toggle" | "sheet",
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
      timing("preview", "Hover delay"),
      timing("close", "Close delay"),
      timing("floating", "Open"),
      timing("dismiss", "Dismiss"),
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
  const lines = changes(settings).map(
    ({ label, source, key, unit }) =>
      `- ${label} (${source}) ${DEFAULTS[key]}${unit} → ${settings[key]}${unit}`,
  );

  return lines.length
    ? [
        "Apply these Onyx design changes and preserve all other defaults.",
        ...lines,
      ].join("\n")
    : "Onyx defaults are unchanged.";
}
