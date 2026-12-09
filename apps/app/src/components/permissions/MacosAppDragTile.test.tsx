// @vitest-environment jsdom

import {
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MacosAppDragTile } from "./MacosAppDragTile";

afterEach(() => {
  cleanup();
});

describe("MacosAppDragTile", () => {
  it("prevents default DOM drag and triggers native app drag", () => {
    const onStartDrag = vi.fn();
    const onRevealInFinder = vi.fn();

    render(
      <MacosAppDragTile
        targetLabel="Full Disk Access"
        onStartDrag={onStartDrag}
        onRevealInFinder={onRevealInFinder}
      />,
    );

    const tile = screen.getByTestId("macos-app-drag-tile");
    expect(tile.getAttribute("draggable")).toBe("true");
    expect(tile.getAttribute("aria-label")).toBe(
      "Drag Omnyo into Full Disk Access",
    );

    const dragStartEvent = createEvent.dragStart(tile);
    fireEvent(tile, dragStartEvent);

    expect(dragStartEvent.defaultPrevented).toBe(true);
    expect(onStartDrag).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Show in Finder" }));
    expect(onRevealInFinder).toHaveBeenCalledTimes(1);
  });

  it("omits Show in Finder when no reveal callback is provided", () => {
    render(<MacosAppDragTile onStartDrag={vi.fn()} />);

    expect(screen.queryByRole("button", { name: "Show in Finder" })).toBeNull();
  });
});
