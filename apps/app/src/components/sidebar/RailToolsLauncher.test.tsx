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
import { RailToolsLauncher, type RailEntry } from "./RailToolsLauncher";

function tool(id: string, label: string, disabled = false): RailEntry {
  return { id, title: label, kind: "tool", disabled, pluginId: id };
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
        entries={[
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
    const pinned = screen.getByRole("rowgroup", { name: "Pinned" });
    const more = screen.getByRole("rowgroup", { name: "Available" });
    expect(within(pinned).getByRole("button", { name: "GitHub" })).toBeTruthy();
    expect(
      within(pinned)
        .getByRole("button", { name: "Pin GitHub" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(within(more).getByText("8")).toBeTruthy();
    expect(screen.getByText("All projects")).toBeTruthy();
  });

  it("moves by position until typing switches the dock to search results", () => {
    const onTogglePin = vi.fn();
    render(
      <TooltipProvider>
        <RailToolsLauncher
          entries={["A", "B", "C", "D", "E", "F", "G", "H", "I"].map((id) =>
            tool(id, "App " + id),
          )}
          pinnedKeys={["A", "B", "C", "D", "E", "F"]}
          scopeLabel="All projects"
          onTogglePin={onTogglePin}
          onOpenTool={vi.fn()}
          onOpenPlugins={vi.fn()}
          onCustomize={vi.fn()}
        />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Tools" }));
    const search = screen.getByRole("combobox");

    function move(key: string) {
      fireEvent.keyDown(search, { key });

      return document.getElementById(
        search.getAttribute("aria-activedescendant")!,
      )?.textContent;
    }

    expect(move("ArrowRight")).toBe("App B");
    expect(move("ArrowDown")).toBe("App F");
    expect(move("ArrowDown")).toBe("App H");
    expect(move("ArrowDown")).toBe("App I");
    expect(move("ArrowUp")).toBe("App G");
    fireEvent.change(search, { target: { value: "app" } });
    expect(fireEvent.keyDown(search, { key: "ArrowRight" })).toBe(true);
    expect(move("ArrowDown")).toBe("App B");
    fireEvent.keyDown(search, { key: "Enter", altKey: true });
    expect(onTogglePin).toHaveBeenCalledWith("B");
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(document.activeElement).toBe(search);
    expect(move("ArrowDown")).toBe("App E");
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
