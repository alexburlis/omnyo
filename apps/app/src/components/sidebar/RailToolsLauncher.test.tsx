// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RailToolsLauncher } from "./RailToolsLauncher";
import type { SidebarNavigationItem } from "./sidebarNavigationItems";
import { visibleRailToolCount } from "./useRailToolFold";

function tool(
  id: string,
  label: string,
  disabled = false,
): SidebarNavigationItem {
  return {
    id,
    label,
    isVisible: true,
    isDisabled: disabled,
    isLoading: false,
    icon: { kind: "host", name: "extensions" },
    action: { kind: "open-plugin-panel", pluginId: id, panelId: "view" },
    pluginId: id,
    shortcut: null,
  };
}

function openTools() {
  const onOpenTool = vi.fn();
  const onTogglePin = vi.fn();
  const onOpenPlugins = vi.fn();
  const onCustomize = vi.fn();

  render(
    <TooltipProvider>
      <RailToolsLauncher
        pinnedKeys={["github"]}
        tools={[
          tool("sentry", "Sentry"),
          tool("git", "Disabled tool", true),
          tool("github", "GitHub"),
        ]}
        badges={new Map([["sentry", { count: 8, tone: "info" }]])}
        triggerBadge={{ count: 2, tone: "attention" }}
        scopeLabel="All projects"
        onOpenTool={onOpenTool}
        onTogglePin={onTogglePin}
        onOpenPlugins={onOpenPlugins}
        onCustomize={onCustomize}
      />
    </TooltipProvider>,
  );

  fireEvent.click(screen.getByRole("button", { name: /^Tools/ }));

  return {
    search: screen.getByRole("combobox", { name: "Find a tool" }),
    onOpenTool,
    onTogglePin,
    onOpenPlugins,
    onCustomize,
  };
}

afterEach(cleanup);

describe("Tools launcher", () => {
  it("puts pinned tools first and describes available counts in the results", () => {
    openTools();
    const pinned = screen.getByRole("rowgroup", { name: "On the rail" });
    const more = screen.getByRole("rowgroup", { name: "More tools" });
    expect(within(pinned).getByRole("button", { name: "GitHub" })).toBeTruthy();
    expect(
      within(pinned)
        .getByRole("button", { name: "Pin GitHub to rail" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(within(more).getByText("8")).toBeTruthy();
    expect(screen.getByText("All projects")).toBeTruthy();
  });

  it("opens filtered results with Return and opens beside with Command-Return", () => {
    const first = openTools();
    fireEvent.change(first.search, { target: { value: "sentry" } });
    fireEvent.keyDown(first.search, { key: "Enter" });
    expect(first.onOpenTool).toHaveBeenCalledWith("sentry", false, "here");
    cleanup();

    const second = openTools();
    fireEvent.keyDown(second.search, { key: "ArrowDown" });

    const activeRow = document.getElementById(
      second.search.getAttribute("aria-activedescendant") ?? "",
    );

    expect(activeRow?.textContent).toContain("Sentry");
    fireEvent.keyDown(second.search, { key: "Enter", metaKey: true });
    expect(second.onOpenTool).toHaveBeenCalledWith("sentry", true, "beside");
  });

  it("opens a tool beside from the launcher row's context menu", () => {
    const { onOpenTool } = openTools();
    fireEvent.contextMenu(screen.getByRole("button", { name: /^Sentry/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open beside" }));
    expect(onOpenTool).toHaveBeenCalledWith("sentry", true, "beside");
  });

  it("toggles a pin with Option-Return and announces the change", () => {
    const { search, onTogglePin, onOpenTool } = openTools();
    fireEvent.keyDown(search, { key: "Enter", altKey: true });
    expect(onTogglePin).toHaveBeenCalledWith("github");
    expect(onOpenTool).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("Unpinned GitHub");
  });

  it("opens the plugin manager from the footer", () => {
    const { onOpenPlugins } = openTools();
    fireEvent.click(screen.getByRole("button", { name: "Plugins…" }));
    expect(onOpenPlugins).toHaveBeenCalledOnce();
  });
});

describe("rail tool folding", () => {
  it("folds from the end and needs a full row of clearance to restore a tool", () => {
    expect(visibleRailToolCount(3, 3, -1)).toBe(2);
    expect(visibleRailToolCount(2, 3, 31)).toBe(2);
    expect(visibleRailToolCount(2, 3, 32)).toBe(3);
    expect(visibleRailToolCount(3, 3, -64)).toBe(1);
  });
});
