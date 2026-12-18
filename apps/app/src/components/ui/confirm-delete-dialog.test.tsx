// @vitest-environment jsdom

import { useState } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";

function mountConfirmation(intent?: "deliberate" | "consequence") {
  const onConfirm = vi.fn();

  function Harness() {
    const [open, setOpen] = useState(true);

    return (
      <>
        <button type="button">Outside confirmation</button>
        <ConfirmDeleteDialog open={open} onOpenChange={setOpen}>
          <ConfirmDeleteDialogContent
            title="Remove item?"
            description="The item will be removed."
            confirmLabel="Remove item"
            pending={false}
            intent={intent}
            onConfirm={() => {
              onConfirm();
              setOpen(false);
            }}
          />
        </ConfirmDeleteDialog>
      </>
    );
  }

  render(<Harness />);

  return onConfirm;
}

afterEach(cleanup);

it("returns focus to the button that opened it, and says when it is busy", async () => {
  function Harness() {
    const [open, setOpen] = useState(false);

    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Delete branch
        </button>
        <ConfirmDeleteDialog open={open} onOpenChange={setOpen}>
          <ConfirmDeleteDialogContent
            title="Delete branch?"
            description="The branch will be removed."
            confirmLabel="Delete"
            pending
            onConfirm={vi.fn()}
          />
        </ConfirmDeleteDialog>
      </>
    );
  }

  render(<Harness />);
  const opener = screen.getByRole("button", { name: "Delete branch" });
  opener.focus();
  fireEvent.click(opener);

  const dialog = await screen.findByRole("dialog");

  expect(
    within(dialog)
      .getByRole("button", { name: "Delete" })
      .getAttribute("aria-busy"),
  ).toBe("true");
  await waitFor(() => expect(document.activeElement).toBe(dialog));
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

describe("shared confirmation behavior", () => {
  it("always offers Cancel and sends the default action to the deliberate confirm button", async () => {
    const onConfirm = mountConfirmation("deliberate");
    const dialog = screen.getByRole("dialog");
    const buttons = within(dialog).getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Cancel",
      "Remove item",
    ]);
    const confirm = within(dialog).getByRole("button", { name: "Remove item" });
    expect(confirm.className).toContain("bg-control-primary");
    expect(confirm.hasAttribute("data-confirm-default")).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(confirm));
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("defaults omitted intent to consequence without a default button", async () => {
    const onConfirm = mountConfirmation();
    const dialog = screen.getByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Remove item" });
    expect(confirm.className).toContain("destructive");
    expect(confirm.hasAttribute("data-confirm-default")).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(dialog));

    fireEvent.keyDown(dialog, { key: "Enter" });
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("gives consequence confirmations no default button", async () => {
    const onConfirm = mountConfirmation("consequence");
    const dialog = screen.getByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Remove item" });
    expect(confirm.className).toContain("destructive");
    expect(confirm.hasAttribute("data-confirm-default")).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(dialog));

    fireEvent.keyDown(dialog, { key: "Enter" });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("keeps outside clicks from dismissing the dialog and cancels without a callback", async () => {
    mountConfirmation();
    fireEvent.pointerDown(screen.getByText("Outside confirmation"), {
      button: 0,
    });
    expect(screen.getByRole("dialog")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it.each([{ key: "Escape" }, { key: ".", metaKey: true }])(
    "cancels with $key without calling confirm",
    async (shortcut) => {
      const onConfirm = mountConfirmation();
      fireEvent.keyDown(screen.getByRole("dialog"), shortcut);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(onConfirm).not.toHaveBeenCalled();
    },
  );
});
