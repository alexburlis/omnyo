import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { ProjectBoardRow } from "../components/project-board-row";

afterEach(cleanup);

it("keeps ordinary board navigation and opens its exact Canvas destination beside on Command-click", () => {
  const onOpen = vi.fn();

  const slot = renderSlot(
    { component: ProjectBoardRow },
    { subPath: "proj_app/s/board_plan", paneTitle: "Plan", onOpen, children: "Plan" },
    { pluginId: "canvas" },
  );

  try {
    const row = screen.getByRole("button", { name: "Plan" });
    fireEvent.click(row);
    expect(onOpen).toHaveBeenCalledOnce();
    fireEvent.pointerDown(row, { button: 0, pointerType: "mouse", clientX: 12, clientY: 24 });
    fireEvent.click(row, { metaKey: true });
    expect(onOpen).toHaveBeenCalledOnce();
    expect(slot.inspection.navigateCalls).toEqual([
      {
        method: "experimental_openPaneBeside",
        options: { panelPath: "p", subPath: "proj_app/s/board_plan", title: "Plan" },
      },
    ]);
  } finally {
    slot.lifecycle.unmount();
  }
});

it("collects the board destination from the real context menu Open beside action", async () => {
  const onOpen = vi.fn();

  const slot = renderSlot(
    { component: ProjectBoardRow },
    { subPath: "proj_other/h", paneTitle: "Other canvas", onOpen, children: "Other canvas" },
    { pluginId: "canvas" },
  );

  try {
    fireEvent.contextMenu(screen.getByRole("button", { name: "Other canvas" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Open beside" }));
    expect(slot.inspection.navigateCalls).toEqual([
      {
        method: "experimental_openPaneBeside",
        options: { panelPath: "p", subPath: "proj_other/h", title: "Other canvas" },
      },
    ]);
    expect(onOpen).not.toHaveBeenCalled();
  } finally {
    slot.lifecycle.unmount();
  }
});
