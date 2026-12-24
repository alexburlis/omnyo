// @vitest-environment jsdom

import { createPortal } from "react-dom";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  ContextMenu,
  ContextMenuTrigger,
  isContainerContextMenuTarget,
} from "@omnyo/shared-ui/context-menu";
import { ActionMenuItem } from "@omnyo/shared-ui/action-menu-items";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { ResponsiveContextMenu } from "@omnyo/shared-ui/responsive-context-menu";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ResponsiveContextMenu", () => {
  it.each([true, false])(
    "ignores rejected, editable and portaled targets with compact=%s",
    (compact) => {
      const onOpenChange = vi.fn();
      render(
        <CompactViewportOverrideProvider isCompactViewport={compact}>
          <ResponsiveContextMenu
            label="Row"
            onOpenChange={onOpenChange}
            shouldOpen={(event) =>
              isContainerContextMenuTarget(event.target, "button")
            }
            renderItems={({ surface }) => (
              <ActionMenuItem surface={surface}>Inspect</ActionMenuItem>
            )}
          >
            <div>
              <button type="button">Excluded</button>
              <textarea aria-label="Edit" />
              {createPortal(<div>Popup</div>, document.body)}
            </div>
          </ResponsiveContextMenu>
        </CompactViewportOverrideProvider>,
      );

      for (const element of [
        screen.getByRole("button"),
        screen.getByRole("textbox"),
        screen.getByText("Popup"),
      ]) {
        expect(fireEvent.contextMenu(element, { button: 2 })).toBe(true);
      }

      expect(onOpenChange).not.toHaveBeenCalled();
    },
  );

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

  it("gates opening via shouldOpen and filters container targets with isContainerContextMenuTarget", async () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <ResponsiveContextMenu
          label="Container actions"
          shouldOpen={(event) =>
            isContainerContextMenuTarget(event.target, "button")
          }
          renderItems={({ surface }) => (
            <ActionMenuItem surface={surface}>Open container</ActionMenuItem>
          )}
        >
          <div data-testid="container">
            <span>Plain text</span>
            <a href="https://example.com">External link</a>
            <input aria-label="Filter" />
            <div contentEditable="true" data-testid="editable" />
            <span data-no-context-menu data-testid="opted-out">
              Opted out
            </span>
            <button type="button">Nested button</button>
          </div>
        </ResponsiveContextMenu>
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <span>trigger</span>
          </ContextMenuTrigger>
        </ContextMenu>
      </CompactViewportOverrideProvider>,
    );

    expect(
      isContainerContextMenuTarget(screen.getByText("Plain text").firstChild),
    ).toBe(true);
    expect(isContainerContextMenuTarget(screen.getByRole("link"))).toBe(false);
    expect(
      isContainerContextMenuTarget(
        screen.getByRole("textbox", { name: "Filter" }),
      ),
    ).toBe(false);
    expect(isContainerContextMenuTarget(screen.getByTestId("opted-out"))).toBe(
      false,
    );
    expect(
      isContainerContextMenuTarget(
        screen.getByRole("button", { name: "Nested button" }),
        "button",
      ),
    ).toBe(false);

    fireEvent.contextMenu(
      screen.getByRole("button", { name: "Nested button" }),
      {
        button: 2,
      },
    );
    expect(
      screen.queryByRole("menu", { name: "Container actions" }),
    ).toBeNull();

    fireEvent.contextMenu(screen.getByText("Plain text"), { button: 2 });
    expect(
      await screen.findByRole("menu", { name: "Container actions" }),
    ).toBeTruthy();
  });
});
