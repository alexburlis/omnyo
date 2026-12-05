// @vitest-environment jsdom
import { StrictMode, useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  NativePresentationProvider,
  type NativePresentation,
} from "@omnyo/shared-ui/native-presentation-context";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";
import { useNativePresentation as usePluginNativePresentation } from "../../../../../packages/plugin-registry/flavors/components/ui/native-presentation-context";
import {
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@omnyo/shared-ui/dialog";
import { ProjectRenameDialog } from "./ProjectRenameDialog";
import { ThreadRenameDialog } from "./ThreadRenameDialog";

afterEach(cleanup);

function mountConfirm(
  native: NativePresentation,
  {
    description = "Remove this item.",
    intent = "deliberate",
    pending = false,
    disabled = false,
  }: {
    description?: React.ReactNode;
    intent?: "deliberate" | "consequence";
    pending?: boolean;
    disabled?: boolean;
  } = {},
) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();

  function Harness() {
    const [open, setOpen] = useState(true);

    return (
      <NativePresentationProvider value={native}>
        <ConfirmDeleteDialog open={open} onOpenChange={setOpen}>
          <ConfirmDeleteDialogContent
            title="Remove item?"
            description={description}
            confirmLabel="Remove"
            intent={intent}
            pending={pending}
            confirmDisabled={disabled}
            onConfirm={onConfirm}
            onCancel={onCancel}
          />
        </ConfirmDeleteDialog>
      </NativePresentationProvider>
    );
  }

  const view = render(
    <StrictMode>
      <Harness />
    </StrictMode>,
  );

  return { ...view, onConfirm, onCancel };
}

describe("native confirmation consumers", () => {
  it.each(["deliberate", "consequence"] as const)(
    "requests one %s alert without a web dialog",
    async (intent) => {
      const confirm = vi
        .fn<NonNullable<NativePresentation["confirm"]>>()
        .mockResolvedValue({ actionId: "confirm" });

      const view = mountConfirm({ haptic: vi.fn(), confirm }, { intent });
      await waitFor(() => expect(view.onConfirm).toHaveBeenCalledTimes(1));
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(confirm).toHaveBeenCalledWith({
        title: "Remove item?",
        message: "Remove this item.",
        actions: [
          { id: "cancel", label: "Cancel", style: "cancel" },
          {
            id: "confirm",
            label: "Remove",
            style: intent === "consequence" ? "destructive" : "default",
          },
        ],
      });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(view.onCancel).not.toHaveBeenCalled();
    },
  );
  it("cancels without performing the action", async () => {
    const confirm = vi.fn().mockResolvedValue({ actionId: "cancel" });
    const view = mountConfirm({ haptic: vi.fn(), confirm });
    await waitFor(() => expect(view.onCancel).toHaveBeenCalledTimes(1));
    expect(view.onConfirm).not.toHaveBeenCalled();
  });
  it.each([
    { description: <strong>Rich explanation</strong> },
    { pending: true },
    { disabled: true },
  ])(
    "keeps unrepresentable content and disabled actions in the web dialog",
    async (options) => {
      const confirm = vi.fn();
      mountConfirm({ haptic: vi.fn(), confirm }, options);
      expect(screen.getByRole("dialog")).toBeTruthy();
      await act(async () => {});
      expect(confirm).not.toHaveBeenCalled();
    },
  );
  it("shows a bridge failure and retries only when requested", async () => {
    const confirm = vi
      .fn()
      .mockRejectedValueOnce(new Error("Disconnected"))
      .mockResolvedValue({ actionId: "confirm" });

    const view = mountConfirm({ haptic: vi.fn(), confirm });
    await screen.findByText("The native confirmation could not be opened.");
    expect(view.onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(view.onConfirm).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledTimes(2);
  });
  it("rejects an unknown action instead of confirming", async () => {
    const view = mountConfirm({
      haptic: vi.fn(),
      confirm: vi.fn().mockResolvedValue({ actionId: "other" }),
    });

    await screen.findByText("The native confirmation could not be opened.");
    expect(view.onConfirm).not.toHaveBeenCalled();
  });
  it("shares the host provider with the real registry plugin flavor", () => {
    const haptic = vi.fn();

    function PluginRow() {
      const native = usePluginNativePresentation();

      return (
        <button onClick={() => native.haptic("impact-medium")}>
          Plugin row
        </button>
      );
    }

    render(
      <NativePresentationProvider value={{ haptic }}>
        <PluginRow />
      </NativePresentationProvider>,
    );
    fireEvent.click(screen.getByRole("button"));
    expect(haptic).toHaveBeenCalledWith("impact-medium");
  });
});

describe("native project and thread rename callers", () => {
  it.each(["project", "thread"] as const)(
    "renames the %s with a trimmed title and one prompt",
    async (entity) => {
      const prompt = vi.fn().mockResolvedValue({ value: "  Renamed  " });
      const onRename = vi.fn();
      const close = vi.fn();
      render(
        <StrictMode>
          <NativePresentationProvider value={{ haptic: vi.fn(), prompt }}>
            {entity === "project" ? (
              <ProjectRenameDialog
                target={{ id: "p1", currentName: "Current" }}
                onOpenChange={close}
                onRename={onRename}
              />
            ) : (
              <ThreadRenameDialog
                target={{ id: "t1", currentTitle: "Current" }}
                onOpenChange={close}
                onRename={onRename}
              />
            )}
          </NativePresentationProvider>
        </StrictMode>,
      );
      await waitFor(() => expect(onRename).toHaveBeenCalledTimes(1));
      expect(onRename).toHaveBeenCalledWith(
        entity === "project" ? "p1" : "t1",
        entity === "project" ? "Renamed" : { title: "Renamed" },
      );
      expect(prompt).toHaveBeenCalledTimes(1);
      expect(prompt.mock.calls[0]?.[0]).toMatchObject({
        defaultValue: "Current",
        actionLabel: "Rename",
      });
      expect(close).toHaveBeenCalledWith(false);
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );
  it("reprompts an empty name with validation and preserves cancellation", async () => {
    const prompt = vi
      .fn()
      .mockResolvedValueOnce({ value: "   " })
      .mockResolvedValue({ cancelled: true });

    const onRename = vi.fn();
    const close = vi.fn();
    render(
      <NativePresentationProvider value={{ haptic: vi.fn(), prompt }}>
        <ThreadRenameDialog
          target={{ id: "t", currentTitle: "Old" }}
          onOpenChange={close}
          onRename={onRename}
        />
      </NativePresentationProvider>,
    );
    await waitFor(() => expect(close).toHaveBeenCalledWith(false));
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(prompt.mock.calls[1]?.[0]).toMatchObject({
      defaultValue: "   ",
      message: "Thread name cannot be empty.",
    });
    expect(onRename).not.toHaveBeenCalled();
  });
  it("keeps the browser rename form without a native prompt", () => {
    render(
      <ThreadRenameDialog
        target={{ id: "t", currentTitle: "Old" }}
        onOpenChange={vi.fn()}
        onRename={vi.fn()}
      />,
    );
    expect(screen.getByRole("textbox", { name: "Thread name" })).toHaveProperty(
      "value",
      "Old",
    );
  });
});

it("preserves custom machine confirmation bodies in their web dialog", async () => {
  const confirm = vi.fn();
  render(
    <NativePresentationProvider value={{ haptic: vi.fn(), confirm }}>
      <ConfirmDeleteDialog
        open
        nativePresentation={false}
        onOpenChange={vi.fn()}
      >
        <DialogHeader>
          <DialogTitle>Remove machine?</DialogTitle>
          <DialogDescription>
            The machine keeps its project checkouts.
          </DialogDescription>
        </DialogHeader>
        <ul>
          <li>Unarchived chat</li>
        </ul>
        <button>Remove machine</button>
      </ConfirmDeleteDialog>
    </NativePresentationProvider>,
  );
  expect(screen.getByRole("dialog").textContent).toContain("Unarchived chat");
  await act(async () => {});
  expect(confirm).not.toHaveBeenCalled();
});
