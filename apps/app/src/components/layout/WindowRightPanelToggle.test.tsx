// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WindowRightPanelToggle } from "./WindowRightPanelToggle";

afterEach(cleanup);

it("shows the owning pane's controlled inspector state", () => {
  const first = vi.fn();
  const second = vi.fn();
  const view = render(<WindowRightPanelToggle isOpen onToggle={first} />);
  let toggle = screen.getByTestId("window-right-panel-toggle");
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(toggle.getAttribute("aria-label")).toBe("Hide right panel");
  fireEvent.click(toggle);
  expect(first).toHaveBeenCalledOnce();
  view.rerender(<WindowRightPanelToggle isOpen={false} onToggle={second} />);
  toggle = screen.getByTestId("window-right-panel-toggle");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.getAttribute("aria-label")).toBe("Show right panel");
  fireEvent.click(toggle);
  expect(second).toHaveBeenCalledOnce();
  expect(first).toHaveBeenCalledOnce();
});

it("uses the subtle header icon foreground like its sibling pane buttons", () => {
  render(<WindowRightPanelToggle isOpen={false} onToggle={vi.fn()} />);

  expect(screen.getByTestId("window-right-panel-toggle").className).toContain(
    "text-subtle-foreground",
  );
});
