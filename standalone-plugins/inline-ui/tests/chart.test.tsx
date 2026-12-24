import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MiniChart } from "../chart";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows the glass tooltip on point focus and dismisses it on blur", () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );

  render(
    <MiniChart
      attributes={{ label: "Visitors", values: "12,16,19", labels: "Mon|Tue|Wed" }}
      source={'::mini-chart{label="Visitors" values="12,16,19" labels="Mon|Tue|Wed"}'}
      message={{ id: "message", threadId: "thread", turnId: "turn", projectId: "project" }}
      openWorkspaceFile={null}
    />,
  );
  const point = screen.getByRole("img", { name: "Tue: 16" });
  fireEvent.focus(point);
  const tooltip = screen.getByRole("tooltip");
  expect(tooltip.classList.contains("omnyo-glass-popover")).toBe(true);
  expect(tooltip.style.background).toBe("");
  expect(point.getAttribute("aria-describedby")).toBe(tooltip.id);
  fireEvent.blur(point);
  expect(screen.queryByRole("tooltip")).toBeNull();
});
