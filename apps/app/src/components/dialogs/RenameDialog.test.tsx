// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RenameDialog } from "@omnyo/shared-ui/rename-dialog";
import { Dialog, DialogContent } from "@omnyo/shared-ui/dialog";
import { RenameDialogContent } from "./RenameDialogContent";
import { ThreadGitActionDialogContent } from "./ThreadGitActionDialog";

function RenameDialogHarness({ open }: { open: boolean }) {
  return (
    <>
      <textarea aria-label="Composer" />
      <RenameDialog open={open} onOpenChange={vi.fn()}>
        {(inputRef) => (
          <RenameDialogContent
            entityLabel="thread"
            initialName="Current title"
            pending={false}
            autoCapitalize="sentences"
            onRename={vi.fn()}
            inputRef={inputRef}
          />
        )}
      </RenameDialog>
    </>
  );
}

afterEach(cleanup);

it("restores focus after a programmatically opened rename dialog closes", async () => {
  const view = render(<RenameDialogHarness open={false} />);
  const composer = screen.getByRole("textbox", { name: "Composer" });
  composer.focus();

  view.rerender(<RenameDialogHarness open />);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "Thread name" }),
    ),
  );

  view.rerender(<RenameDialogHarness open={false} />);
  await waitFor(() => expect(document.activeElement).toBe(composer));
});

it("renders an explicit Cancel button in RenameDialogContent that closes the dialog", () => {
  const onOpenChange = vi.fn();
  const onRename = vi.fn();

  render(
    <RenameDialog open onOpenChange={onOpenChange}>
      {(inputRef) => (
        <RenameDialogContent
          entityLabel="thread"
          initialName="Current title"
          pending={false}
          autoCapitalize="sentences"
          onRename={onRename}
          inputRef={inputRef}
        />
      )}
    </RenameDialog>,
  );

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(onRename).not.toHaveBeenCalled();
});

it("renders an explicit Cancel button in ThreadGitActionDialogContent that closes the dialog", () => {
  const onOpenChange = vi.fn();
  const onCommit = vi.fn(async () => {});

  render(
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <ThreadGitActionDialogContent
          onOpenChange={onOpenChange}
          onCommit={onCommit}
        />
      </DialogContent>
    </Dialog>,
  );

  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(onCommit).not.toHaveBeenCalled();
});
