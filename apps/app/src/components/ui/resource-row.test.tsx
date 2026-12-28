// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  ResourceOverflowMenu,
  ResourceRow,
  ResourceRowDetailChevron,
} from "@omnyo/shared-ui/resource-list";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
});

function renderRow() {
  const onOpen = vi.fn();
  const onRename = vi.fn();
  render(
    <ResourceRow
      title="dev-vm"
      openLabel="Open dev-vm"
      trailingVisual={<ResourceRowDetailChevron />}
      onOpen={onOpen}
      actions={
        <ResourceOverflowMenu
          label="dev-vm actions"
          items={[{ label: "Rename", onSelect: onRename }]}
        />
      }
    />,
  );

  return { onOpen, onRename };
}

describe("ResourceRow", () => {
  it("opens the resource when its title is clicked", () => {
    const { onOpen } = renderRow();

    fireEvent.click(screen.getByRole("button", { name: "Open dev-vm" }));

    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("keeps clicks inside either action group from opening the resource", () => {
    const onOpen = vi.fn();
    const onRetry = vi.fn();

    render(
      <ResourceRow
        title="dev-vm"
        onOpen={onOpen}
        persistentActions={<button type="button">Stop</button>}
        actions={
          <button type="button" onClick={onRetry}>
            Retry
          </button>
        }
      />,
    );

    const retry = screen.getByRole("button", { name: "Retry" });
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledOnce();

    for (const action of [
      retry,
      screen.getByRole("button", { name: "Stop" }),
    ]) {
      const controls = action.closest("[data-row-action]");
      expect(controls).not.toBeNull();

      if (controls) fireEvent.click(controls);
    }

    expect(onOpen).not.toHaveBeenCalled();
  });

  it("keeps the resource closed when a row menu item is selected", async () => {
    const { onOpen, onRename } = renderRow();

    fireEvent.pointerDown(
      screen.getByRole("button", { name: "dev-vm actions" }),
      { button: 0 },
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));

    expect(onRename).toHaveBeenCalledTimes(1);
    expect(onOpen).not.toHaveBeenCalled();
  });
});
