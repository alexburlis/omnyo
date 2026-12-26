import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MENU_CONTENT_BASE_CLASS,
  MENU_ITEM_BASE_CLASS,
  MENU_WIDTH_CLASS,
} from "@omnyo/shared-ui/menu-styles";
import { FLOATING_PANEL_CLASS, SPACE } from "@omnyo/shared-ui/surface-styles";
import {
  DEFAULTS,
  GROUPS,
  STRESS_SAMPLES,
  composerSample,
  toastSample,
  changedKeys,
  decodeSettings,
  encodeSettings,
  handoff,
} from "../../../.ladle/playground/settings";

import {
  additionalChats,
  childChats,
  draftText,
  history,
  longQueue,
  longTitle,
  scenario,
} from "../../../.ladle/playground/scenarios";

const css = readFileSync(new URL("./theme.css", import.meta.url), "utf8");

describe("Onyx playground", () => {
  it("keeps shareable presets and realistic text, queue and family sizes", () => {
    for (const key of Object.keys(STRESS_SAMPLES)) {
      expect(composerSample(key)).toBe(key);
    }

    expect(composerSample("constructor")).toBe("chat");
    expect(toastSample("burst")).toBe("burst");
    expect(scenario("pressure")).toEqual({
      busy: true,
      draft: true,
      history: true,
      labels: true,
      question: true,
      queued: true,
    });
    expect(longQueue).toHaveLength(18);
    expect(new Set(longQueue).size).toBe(longQueue.length);
    expect(additionalChats).toHaveLength(39);
    expect(childChats).toHaveLength(72);
    expect(childChats.filter(({ parent }) => parent === 0)).toHaveLength(68);
    expect(history).toHaveLength(13);
    expect(longTitle.length).toBeGreaterThanOrEqual(65);
    expect(draftText.length).toBeGreaterThanOrEqual(800);
    expect(
      Math.max(...history.map(({ prompt }) => prompt.length)),
    ).toBeGreaterThanOrEqual(1850);
    expect(
      Math.max(...history.map(({ reply }) => reply.length)),
    ).toBeGreaterThanOrEqual(6500);
  });

  it("uses the Onyx palette and the shared spacing and surface defaults", () => {
    const onyx = css
      .split(":root:where(.dark:not([data-app-palette])) {")[1]
      ?.split("}")[0];

    expect(onyx).toContain("--canvas: var(--material-onyx-canvas);");
    expect(onyx).toContain("--ink: var(--material-onyx-ink);");
    expect(onyx).toContain("--sidebar: var(--window-backdrop);");

    for (const { controls } of GROUPS) {
      for (const control of controls) {
        if (control.kind !== "color") continue;

        const block = control.source.startsWith("--material-onyx-")
          ? css
          : onyx;

        expect(block).toContain(`${control.source}: ${DEFAULTS[control.key]};`);
      }
    }

    expect(css.split("color-scheme: dark;")[1]?.split("}")[0]).toContain(
      `--radius: ${DEFAULTS.radius / 16}rem;`,
    );
    expect(css).toContain(`--spacing: ${DEFAULTS.spacing / 16}rem;`);
    expect(MENU_WIDTH_CLASS).toContain(
      `max-w-[min(${DEFAULTS.menuWidth / 16}rem,`,
    );
    expect(MENU_CONTENT_BASE_CLASS.split(" ")).toContain(
      `p-${DEFAULTS.menuPadding / DEFAULTS.spacing}`,
    );
    expect(MENU_ITEM_BASE_CLASS.split(" ")).toContain(
      `py-${DEFAULTS.rowPadding / DEFAULTS.spacing}`,
    );
    expect(FLOATING_PANEL_CLASS.split(" ")).toContain(SPACE.section.inset);
    expect(SPACE.section.inset).toBe(
      `p-${DEFAULTS.panelPadding / DEFAULTS.spacing}`,
    );
  });

  it("round trips all controls at their bounds and exposes each exactly once", () => {
    const keys = [];

    for (const bound of ["min", "max"] as const) {
      const settings = { ...DEFAULTS };

      for (const { controls } of GROUPS) {
        for (const control of controls) {
          if (bound === "min") keys.push(control.key);

          if (control.kind === "color") {
            settings[control.key] = bound === "min" ? "#000000" : "#ffffff";
          } else {
            settings[control.key] = control[bound];
          }
        }
      }

      expect(decodeSettings(encodeSettings(settings))).toEqual(settings);
    }

    expect(keys.sort()).toEqual(Object.keys(DEFAULTS).sort());
  });

  it("tracks the Onyx glass defaults and shares matte and notification settings", () => {
    const sample = decodeSettings(
      "v1_glass-0_toastDuration-0_menuOpacity-70_toastBlur-12",
    );

    expect(DEFAULTS.glass).toBe(1);
    expect(css).toContain(`--glass-composer-blur: ${DEFAULTS.composerBlur}px;`);
    expect(css).toContain(
      `--glass-composer-opacity: ${DEFAULTS.composerOpacity}%;`,
    );
    expect(css).toContain(`--glass-popover-blur: ${DEFAULTS.menuBlur}px;`);
    expect(css).toContain(`--glass-popover-opacity: ${DEFAULTS.menuOpacity}%;`);
    expect(css).toContain(`--glass-toast-blur: ${DEFAULTS.toastBlur}px;`);
    expect(css).toContain(`--glass-toast-opacity: ${DEFAULTS.toastOpacity}%;`);
    expect(changedKeys(sample)).toEqual([
      "glass",
      "toastDuration",
      "toastBlur",
      "menuOpacity",
    ]);
    expect(handoff(sample)).toContain("glass → matte");
    expect(handoff(sample)).toContain("4000ms → 0ms (hold until dismissed)");
    expect(css).toContain('[data-material-finish="glass"]');
    expect(css).toContain(
      `--composer-reflection-strength: ${DEFAULTS.reflection}%;`,
    );
    expect(css).toContain(
      `--material-header-filter: blur(${DEFAULTS.headerBlur}px);`,
    );
  });

  it("serializes only edits in schema order and explains them in the handoff", () => {
    const settings = {
      ...DEFAULTS,
      preview: 0,
      spacing: 4.25,
      panel: "#112233",
    };

    expect(encodeSettings(DEFAULTS)).toBe("");
    expect(encodeSettings(settings)).toBe(
      "v1_panel-112233_spacing-4.25_preview-0",
    );
    expect(decodeSettings(encodeSettings(settings))).toEqual(settings);
    expect(changedKeys(settings)).toEqual(["panel", "spacing", "preview"]);
    expect(handoff(settings)).toContain(
      `--material-panel) ${DEFAULTS.panel} → #112233`,
    );
    expect(handoff(settings)).toContain(
      `HOVER_DELAY_MS.preview) ${DEFAULTS.preview}ms → 0ms`,
    );
    expect(handoff(settings)).not.toContain("--radius");
  });

  it("ignores unsupported versions, malformed values, unknown keys and out-of-range edits", () => {
    for (const value of [
      null,
      undefined,
      "",
      "v2_gap-12",
      "v1_gap-12" + "_".repeat(1024),
    ]) {
      expect(decodeSettings(value)).toEqual(DEFAULTS);
    }

    const value =
      "v1_ink-123_menuWidth-9999_preview--1_radius-4px_spacing-3.1_toggle-NaN_close-1e2_gap-_constructor-1_panel-ABCDEF_edge-14";

    expect(decodeSettings(value)).toEqual({
      ...DEFAULTS,
      panel: "#abcdef",
      edge: 14,
    });
  });
});
