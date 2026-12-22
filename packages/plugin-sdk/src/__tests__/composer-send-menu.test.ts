import { describe, expect, it, vi } from "vitest";
import { collectPluginAppRegistrations } from "../internal/plugin-app-collector.js";
import { collectComposerCustomization } from "../internal/composer-customization-validation.js";

describe("composer plus-menu upgrade from SDK 0.4.108", () => {
  it("retains legacy action callbacks in the plus menu after removing the send-menu API", () => {
    const legacy = { id: "legacy", label: "Legacy", run: vi.fn() };

    const scheduled = {
      id: "schedule",
      label: "Send later",
      experimental_sendMenu: true,
      run: vi.fn(),
    };

    const onRejected = vi.fn();

    const registration = collectComposerCustomization(
      { id: "actions", plusMenu: [legacy, scheduled] },
      new Set(),
      onRejected,
    );

    expect(registration?.plusMenu).toEqual([
      legacy,
      { id: scheduled.id, label: scheduled.label, run: scheduled.run },
    ]);
    expect(onRejected).not.toHaveBeenCalled();
  });
});

describe("composer banner placement", () => {
  it("keeps adjacent-to-composer placement and rejects unknown placements per banner", () => {
    const component = () => null;
    const onRejected = vi.fn();

    const registration = collectComposerCustomization(
      {
        id: "banners",
        banners: [
          {
            id: "adjacent",
            experimental_placement: "adjacent-to-composer",
            component,
          },
          { id: "unknown", experimental_placement: "top", component },
          { id: "default", component },
        ],
      },
      new Set(),
      onRejected,
    );

    expect(registration?.banners).toEqual([
      {
        id: "adjacent",
        experimental_placement: "adjacent-to-composer",
        component,
      },
      { id: "default", component },
    ]);
    expect(onRejected.mock.calls.flat()).toEqual([
      expect.stringContaining('"experimental_placement" must be'),
    ]);
  });
});

describe("composer action placement", () => {
  it("keeps status placement and rejects unknown placements per action", () => {
    const component = () => null;
    const onRejected = vi.fn();

    const registration = collectComposerCustomization(
      {
        id: "actions",
        actions: [
          {
            id: "panel",
            experimental_placement: "status",
            experimental_panelTrigger: true,
            component,
          },
          { id: "invalid-panel", experimental_panelTrigger: true, component },
          { id: "status", experimental_placement: "status", component },
          { id: "unknown", experimental_placement: "start", component },
          { id: "default", component },
        ],
      },
      new Set(),
      onRejected,
    );

    expect(registration?.actions).toEqual([
      {
        id: "panel",
        experimental_placement: "status",
        experimental_panelTrigger: true,
        component,
      },
      { id: "status", experimental_placement: "status", component },
      { id: "default", component },
    ]);
    expect(onRejected.mock.calls.flat()).toEqual([
      expect.stringContaining('"experimental_panelTrigger" requires'),
      expect.stringContaining('"experimental_placement" must be "status"'),
    ]);
  });
});

describe("composer popup registration", () => {
  it("isolates malformed and duplicate popups across customizations while retaining valid contributions", () => {
    const component = () => null;
    const saved = { id: "saved", label: "Saved prompts", component };
    const recent = { id: "recent", label: "Recent files", component };
    const run = vi.fn();
    const rejected = vi.fn();

    const collected = collectPluginAppRegistrations(
      {
        __omnyoPluginApp: true,
        setup(app) {
          app.composer.customize({
            id: "library",
            experimental_popups: [
              // @ts-expect-error Invalid runtime registration
              { id: "broken", label: "Broken", component: "invalid" },
              saved,
              saved,
              recent,
            ],
            plusMenu: [{ id: "open", label: "Saved prompts", run }],
          });
          app.composer.customize({
            id: "other",
            experimental_popups: [
              recent,
              { id: "broken", label: "Repaired", component },
            ],
          });
        },
      },
      rejected,
    );

    expect(collected.composerCustomizations[0]?.experimental_popups).toEqual([
      saved,
      recent,
    ]);
    expect(collected.composerCustomizations[0]?.plusMenu?.[0]?.run).toBe(run);
    expect(collected.composerCustomizations[1]?.experimental_popups).toEqual([
      { id: "broken", label: "Repaired", component },
    ]);
    expect(rejected.mock.calls.flat()).toEqual([
      expect.stringContaining("must be a React component function"),
      expect.stringContaining('duplicate id "saved"'),
      expect.stringContaining('duplicate id "recent"'),
    ]);
  });
});
