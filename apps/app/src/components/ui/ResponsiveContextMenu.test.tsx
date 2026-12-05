// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ActionMenuItem } from "@omnyo/shared-ui/action-menu-items";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { ResponsiveContextMenu } from "@omnyo/shared-ui/responsive-context-menu";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ResponsiveContextMenu", () => {
  it("renders desktop ContextMenu with destructive ActionMenuItem styling and closes on drag", async () => {
    const onDelete = vi.fn();

    const { rerender } = render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <ResponsiveContextMenu
          label="Item actions"
          renderItems={({ surface }) => (
            <ActionMenuItem
              surface={surface}
              variant="destructive"
              icon="Trash2"
              onSelect={onDelete}
            >
              Delete
            </ActionMenuItem>
          )}
        >
          <button type="button">Target row</button>
        </ResponsiveContextMenu>
      </CompactViewportOverrideProvider>,
    );

    fireEvent.contextMenu(screen.getByRole("button", { name: "Target row" }), {
      button: 2,
    });

    const menu = await screen.findByRole("menu", { name: "Item actions" });
    expect(menu).toBeTruthy();

    const deleteItem = screen.getByRole("menuitem", { name: "Delete" });
    expect(deleteItem.getAttribute("data-variant")).toBe("destructive");
    expect(deleteItem.className).toContain("text-destructive");

    rerender(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <ResponsiveContextMenu
          label="Item actions"
          dragging={true}
          renderItems={({ surface }) => (
            <ActionMenuItem
              surface={surface}
              variant="destructive"
              icon="Trash2"
              onSelect={onDelete}
            >
              Delete
            </ActionMenuItem>
          )}
        >
          <button type="button">Target row</button>
        </ResponsiveContextMenu>
      </CompactViewportOverrideProvider>,
    );

    expect(screen.queryByRole("menu", { name: "Item actions" })).toBeNull();
  });

  it("renders long-press drawer menu when compact viewport is active", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={true}>
        <ResponsiveContextMenu
          label="Item actions"
          renderItems={({ surface }) => (
            <ActionMenuItem surface={surface} icon="Edit">
              Rename
            </ActionMenuItem>
          )}
        >
          <button type="button">Compact row</button>
        </ResponsiveContextMenu>
      </CompactViewportOverrideProvider>,
    );

    const row = screen.getByRole("button", { name: "Compact row" });
    fireEvent.contextMenu(row, { button: 2 });
    expect(screen.queryByRole("menu", { name: "Item actions" })).toBeNull();
  });
});
