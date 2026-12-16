// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { InlineRenameExample } from "../../../.ladle/catalog/examples/inline-rename";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("opens the editor on a touch screen", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));

  render(<InlineRenameExample />);
  fireEvent.click(screen.getByRole("button", { name: "Rename" }));

  const field = await screen.findByRole("textbox", { name: "Chat name" });

  fireEvent.change(field, { target: { value: "Fix the login test" } });
  fireEvent.keyDown(field, { key: "Enter" });

  expect(await screen.findByText("Fix the login test")).toBeTruthy();
});

it.each(["Enter", "Escape"])(
  "gives the focus back to what started the rename after %s",
  async (key) => {
    render(<InlineRenameExample />);
    const rename = screen.getByRole("button", { name: "Rename" });
    rename.focus();
    fireEvent.click(rename);

    const field = await screen.findByRole("textbox", { name: "Chat name" });
    await waitFor(() => expect(document.activeElement).toBe(field));
    fireEvent.keyDown(field, { key });

    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Rename" }),
      ),
    );
  },
);
