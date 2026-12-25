// @vitest-environment jsdom

import { useEffect } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComposerView } from "@omnyo/plugin-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
  type PluginRegistrationSet,
} from "@/lib/plugin-slots";
import {
  PLUGIN_COMPOSER_ACTION_USAGE_STORAGE_KEY,
  resetPluginComposerActionUsageForTest,
} from "@/lib/plugin-composer-action-usage";
import { resetAllCrashedPluginSlotsForTest } from "./PluginSlotMount";
import {
  ComposerActionsSlot,
  ComposerStatusActionsSlot,
} from "./PluginComposerActions";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";

const VIEW: ComposerView = {
  scope: { kind: "new-thread", projectId: null },
  layout: "expanded",
  draft: { text: "", isEmpty: true, attachmentCount: 0 },
  run: { isRunning: false, isSubmitting: false },
};

function registrationSet(
  labels: readonly string[],
  onMount?: (label: string) => void,
  onUnmount?: (label: string) => void,
): PluginRegistrationSet {
  return makePluginRegistrationSet({
    composerCustomizations: [
      {
        id: "tools",
        actions: labels.map((label, index) => ({
          id: `action-${index}`,
          component: function ComposerAction() {
            useEffect(() => {
              onMount?.(label);

              return () => onUnmount?.(label);
            }, []);

            return <button type="button">{label}</button>;
          },
        })),
      },
    ],
  });
}

function registerPlugin(
  pluginId: string,
  labels = [pluginId],
  onMount?: (label: string) => void,
  onUnmount?: (label: string) => void,
): void {
  setPluginSlotRegistrations(
    pluginId,
    registrationSet(labels, onMount, onUnmount),
  );
}

function renderActions() {
  return render(<ComposerActionsSlot view={VIEW} />);
}

function inlinePluginIds(): string[] {
  return Array.from(
    document.querySelectorAll(
      '[data-plugin-composer-action-placement="inline"]',
    ),
    (element) =>
      element.getAttribute("data-plugin-composer-action-plugin") ?? "",
  );
}

describe("ComposerActionsSlot overflow", () => {
  beforeEach(() => {
    window.localStorage.clear();
    resetPluginComposerActionUsageForTest();
    resetPluginSlotStoreForTest();
    resetAllCrashedPluginSlotsForTest();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("limits five plugins by group, freezes open order, persists promotion, and cleans up hidden mounts", async () => {
    const onMount = vi.fn();
    const onUnmount = vi.fn();
    registerPlugin("alpha", ["alpha one", "alpha two"]);
    registerPlugin("beta");
    registerPlugin("gamma");
    registerPlugin("delta");
    registerPlugin("epsilon", ["epsilon"], onMount, onUnmount);

    const firstView = renderActions();

    expect(inlinePluginIds()).toEqual(["alpha", "beta", "delta"]);
    expect(screen.getByRole("button", { name: "alpha one" })).toBeDefined();
    expect(screen.getByRole("button", { name: "alpha two" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "gamma" })).toBeNull();
    expect(screen.queryByRole("button", { name: "epsilon" })).toBeNull();
    expect(onMount).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "alpha one" }));
    fireEvent.click(screen.getByRole("button", { name: "alpha one" }));
    fireEvent.click(
      screen.getByRole("button", { name: "More plugin actions" }),
    );

    const overflow = document.querySelector(
      "[data-plugin-composer-action-overflow]",
    );

    if (!(overflow instanceof HTMLElement)) {
      throw new Error("Expected plugin composer action overflow");
    }

    expect(
      within(overflow).getByRole("button", { name: "gamma" }),
    ).toBeDefined();
    expect(
      within(overflow).getByRole("button", { name: "epsilon" }),
    ).toBeDefined();
    expect(onMount).toHaveBeenCalledWith("epsilon");

    fireEvent.click(within(overflow).getByRole("button", { name: "gamma" }));
    expect(inlinePluginIds()).toEqual(["alpha", "beta", "delta"]);

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(inlinePluginIds()).toEqual(["alpha", "gamma", "beta"]);
      expect(screen.queryByRole("button", { name: "epsilon" })).toBeNull();
      expect(onUnmount).toHaveBeenCalledWith("epsilon");
    });
    expect(
      JSON.parse(
        window.localStorage.getItem(PLUGIN_COMPOSER_ACTION_USAGE_STORAGE_KEY) ??
          "{}",
      ),
    ).toEqual({ alpha: 2, gamma: 1 });

    firstView.unmount();
    resetPluginComposerActionUsageForTest();
    renderActions();
    expect(inlinePluginIds()).toEqual(["alpha", "gamma", "beta"]);
  });

  it("keeps status actions inline ahead of the limited groups and out of the overflow menu", () => {
    for (const pluginId of ["alpha", "beta", "gamma", "delta"]) {
      registerPlugin(pluginId);
    }

    setPluginSlotRegistrations(
      "status-plugin",
      makePluginRegistrationSet({
        composerCustomizations: [
          {
            id: "status",
            actions: [
              {
                id: "chip",
                experimental_placement: "status",
                component: () => <span>3 files</span>,
              },
              {
                id: "silent",
                experimental_placement: "status",
                component: () => null,
              },
            ],
          },
        ],
      }),
    );

    renderActions();

    const chip = screen.getByText("3 files");

    expect(chip.closest("[data-plugin-composer-status]")).not.toBeNull();
    expect(
      chip.compareDocumentPosition(screen.getByText("alpha")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(inlinePluginIds()).toHaveLength(3);
    expect(inlinePluginIds()).not.toContain("status-plugin");
    expect(
      document.querySelectorAll("[data-plugin-composer-status]"),
    ).toHaveLength(2);
  });

  it("ignores malformed persisted usage without changing registration order", () => {
    window.localStorage.setItem(
      PLUGIN_COMPOSER_ACTION_USAGE_STORAGE_KEY,
      '{"alpha":"often"}',
    );
    resetPluginComposerActionUsageForTest();

    for (const pluginId of ["alpha", "beta", "gamma", "delta"]) {
      registerPlugin(pluginId);
    }

    expect(() => renderActions()).not.toThrow();
    expect(inlinePluginIds()).toEqual(["alpha", "beta", "delta"]);
  });

  it("preserves Omnyo-owned actions after plugin contributions", () => {
    registerPlugin("alpha", ["Plugin action"]);

    const view = render(
      <ComposerActionsSlot view={VIEW}>
        <button type="button">Omnyo action</button>
      </ComposerActionsSlot>,
    );

    expect(
      Array.from(view.container.querySelectorAll("button"), (element) =>
        element.textContent?.trim(),
      ),
    ).toEqual(["Plugin action", "Omnyo action"]);
  });

  it("keeps a panel trigger outside the measured status items", () => {
    setPluginSlotRegistrations(
      "status-plugin",
      makePluginRegistrationSet({
        composerCustomizations: [
          {
            id: "status",
            actions: [
              {
                id: "changes",
                experimental_placement: "status",
                component: () => <span>Changed files</span>,
              },
              {
                id: "servers",
                experimental_placement: "status",
                experimental_panelTrigger: true,
                component: () => <span>Servers</span>,
              },
            ],
          },
        ],
      }),
    );

    const view = render(
      <>
        <div data-testid="toolbar">
          <ComposerStatusActionsSlot panelTrigger view={VIEW} />
        </div>
        <div data-testid="other">
          <ComposerStatusActionsSlot panelTrigger={false} view={VIEW} />
        </div>
      </>,
    );

    expect(view.getByTestId("toolbar").textContent).toBe("Servers");
    expect(view.getByTestId("other").textContent).toBe("Changed files");
  });

  it("renders status actions separately when includeStatusActions is false", () => {
    registerPlugin("alpha", ["Plugin action"]);
    setPluginSlotRegistrations(
      "status-plugin",
      makePluginRegistrationSet({
        composerCustomizations: [
          {
            id: "status",
            actions: [
              {
                id: "chip",
                experimental_placement: "status",
                component: () => <span>localhost:5183</span>,
              },
            ],
          },
        ],
      }),
    );

    const statusView = render(<ComposerStatusActionsSlot view={VIEW} />);
    expect(statusView.container.textContent).toBe("localhost:5183");
    expect(
      statusView.container.querySelector("[data-plugin-composer-action]"),
    ).toBeNull();
    statusView.unmount();

    const extrasView = render(
      <ComposerActionsSlot view={VIEW} includeStatusActions={false}>
        <button type="button">Omnyo action</button>
      </ComposerActionsSlot>,
    );

    expect(extrasView.container.textContent).not.toContain("localhost:5183");
    expect(
      extrasView.container.querySelector("[data-plugin-composer-status]"),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Plugin action" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Omnyo action" })).toBeTruthy();

    const wrapper = screen
      .getByRole("button", { name: "Plugin action" })
      .closest("[data-plugin-composer-action]");

    expect(wrapper?.className).toContain(
      "has-[>[data-omnyo-plugin-root]:empty]:hidden",
    );
    expect(wrapper?.className).toContain(
      "has-[>[data-omnyo-plugin-root]>[data-composer-control]:empty]:hidden",
    );
    expect(wrapper?.className).toContain(
      "[&>[data-omnyo-plugin-root]>[data-composer-control]>button]:rounded-md",
    );
    expect(wrapper?.className).toContain(
      "[&>[data-omnyo-plugin-root]>[data-composer-control]>button]:border-transparent",
    );
  });
});
