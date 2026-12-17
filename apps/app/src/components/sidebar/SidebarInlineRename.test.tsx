// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { InlineRenameEditor } from "@omnyo/shared-ui/inline-rename-editor";
import { useRenameController } from "@omnyo/shared-ui/inline-rename";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

it("renders validation outside the clipped sidebar row without taking focus", async () => {
  function Harness() {
    const controller = useRenameController();

    return (
      <div data-sidebar-rename-row="" style={{ overflow: "hidden" }}>
        <button
          data-sidebar-rename-anchor=""
          onClick={() =>
            void controller.start({
              kind: "thread",
              id: "thread",
              ownerKey: "sidebar",
              presentation: "inline",
              label: "Thread name",
              name: "Before",
              onSave: vi.fn(),
            })
          }
          type="button"
        >
          Rename
        </button>
        {controller.session && (
          <InlineRenameEditor
            session={controller.session}
            controller={controller}
          />
        )}
      </div>
    );
  }

  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: "Rename" }));
  const input = screen.getByRole("textbox", { name: "Thread name" });
  await waitFor(() => expect(document.activeElement).toBe(input));

  fireEvent.change(input, { target: { value: "" } });
  fireEvent.keyDown(input, { key: "Enter" });

  const message = await screen.findByRole("alert", { hidden: true });
  expect(message.textContent).toBe("Name cannot be empty.");
  expect(message.closest("[data-sidebar-rename-row]")).toBeNull();
  expect(message.hasAttribute("data-omnyo-portaled-overlay")).toBe(true);
  expect(input.getAttribute("aria-describedby")).toBe(message.id);
  expect(document.activeElement).toBe(input);

  fireEvent.keyDown(input, { key: "Escape" });
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Rename" }),
    ),
  );
  expect(screen.queryByRole("alert", { hidden: true })).toBeNull();
});
