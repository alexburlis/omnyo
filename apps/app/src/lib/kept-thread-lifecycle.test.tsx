// @vitest-environment jsdom
import { StrictMode, useRef, useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import { createPortal } from "react-dom";
import { ComposerPopupHost } from "@/components/promptbox/ComposerPopupHost";
import { usePortalScopeProps } from "./portal-scope";
import { TimelineSelectionMenu } from "@/components/thread/timeline/TimelineSelectionMenu";
import { KeptThreadLifecycleScope } from "./kept-thread-lifecycle";

afterEach(cleanup);

function Chat({ name, add }: { name: string; add: (text: string) => void }) {
  const portal = usePortalScopeProps();
  const [selected, setSelected] = useState(false);

  return (
    <div data-thread-window="">
      {createPortal(<aside {...portal}>{name} panel</aside>, document.body)}
      <input aria-label={name + " draft"} />
      <button type="button" onClick={() => setSelected(true)}>
        Select {name}
      </button>
      <TimelineSelectionMenu
        selection={
          selected ? { text: name, rect: new DOMRect(100, 100, 60, 20) } : null
        }
        onAddToChat={add}
        onDismiss={() => setSelected(false)}
      />
      <Popover>
        <PopoverTrigger>{name} actions</PopoverTrigger>
        <PopoverContent onOpenAutoFocus={(event) => event.preventDefault()}>
          {name} menu
        </PopoverContent>
      </Popover>
    </div>
  );
}

function Chats({
  current,
  add,
}: {
  current: string;
  add: (text: string) => void;
}) {
  return (
    <StrictMode>
      {["First", "Second", "Other pane"].map((name) => (
        <KeptThreadLifecycleScope
          key={name}
          visible={name === current || name === "Other pane"}
        >
          <Chat name={name} add={add} />
        </KeptThreadLifecycleScope>
      ))}
    </StrictMode>
  );
}

function expectClosedOrRemoved(portal: HTMLElement) {
  if (!portal.isConnected) return;

  expect(portal.hasAttribute("data-omnyo-retention-hidden")).toBe(true);
  expect(portal.getAttribute("data-state")).toBe("closed");
}

it("switches chats without carrying a selection across or losing the draft", async () => {
  const add = vi.fn();
  const view = (current: string) => <Chats current={current} add={add} />;
  const { rerender } = render(view("First"));

  const action = () =>
    screen
      .queryAllByRole("button", { name: "Add to chat" })
      .find((button) => !button.closest("[data-omnyo-retention-hidden]"));

  fireEvent.change(screen.getByLabelText("First draft"), {
    target: { value: "unsent" },
  });
  fireEvent.click(screen.getByText("Select First"));
  const toolbar = screen.getByRole("group", { name: "Selection actions" });
  expect(action()).toBeTruthy();
  const panel = screen.getByText("First panel");
  const hidden = "data-omnyo-retention-hidden";
  expect(panel.hasAttribute(hidden)).toBe(false);
  await act(async () => rerender(view("Second")));
  expect(action()).toBeUndefined();
  expectClosedOrRemoved(toolbar);
  expect(panel.hasAttribute(hidden)).toBe(true);
  expect(screen.getByText("Other pane panel").hasAttribute(hidden)).toBe(false);
  expect(add).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Select Second"));
  fireEvent.click(action()!);
  expect(add).toHaveBeenCalledExactlyOnceWith("Second");
  rerender(view("First"));
  expect(action()).toBeUndefined();
  expect(screen.getByText("First panel")).toBe(panel);
  expect(panel.hasAttribute(hidden)).toBe(false);
  expect(screen.getByDisplayValue("unsent")).toBe(
    screen.getByLabelText("First draft"),
  );
  fireEvent.click(screen.getByText("Select First"));
  expect(action()).toBeTruthy();
});

it("dismisses a chat popover on switch and leaves the other pane alone", async () => {
  const add = vi.fn();
  const view = (current: string) => <Chats current={current} add={add} />;
  const { rerender } = render(view("First"));
  fireEvent.click(screen.getByText("Other pane actions"));
  fireEvent.click(screen.getByText("First actions"));
  const first = screen.getByText("First menu");
  const other = screen.getByText("Other pane menu");
  expect(first.getAttribute("data-state")).toBe("open");
  await act(async () => rerender(view("Second")));
  expectClosedOrRemoved(first);
  expect(other.isConnected).toBe(true);
  expect(other.getAttribute("data-state")).toBe("open");
  expect(other.hasAttribute("data-omnyo-retention-hidden")).toBe(false);
  rerender(view("First"));
  expect(screen.queryByText("First menu")).toBeNull();
  expect(screen.getByText("Other pane menu")).toBeTruthy();
  fireEvent.click(screen.getByText("First actions"));
  expect(screen.getByText("First menu")).toBeTruthy();
});

it("discards composer suggestions without replaying an exit when the chat returns", async () => {
  const close = vi.fn();

  function Composer() {
    const [open, setOpen] = useState(true);
    const composerRef = useRef<HTMLInputElement>(null);
    const popupRef = useRef<HTMLDivElement>(null);

    return (
      <>
        <input ref={composerRef} />
        <ComposerPopupHost
          composerRef={composerRef}
          popupRef={popupRef}
          open={open}
          onClose={(restoreFocus) => {
            close(restoreFocus);
            setOpen(false);
          }}
          interactive={false}
          label="Suggestions"
          placement="bottom"
          popupKey="suggestions"
          reportLayout={null}
        >
          Suggestion
        </ComposerPopupHost>
      </>
    );
  }

  const view = (visible: boolean) => (
    <KeptThreadLifecycleScope visible={visible}>
      <Composer />
    </KeptThreadLifecycleScope>
  );

  const { rerender } = render(view(true));
  expect(screen.getByText("Suggestion")).toBeTruthy();
  await act(async () => rerender(view(false)));
  expect(close).toHaveBeenCalledExactlyOnceWith(false);
  rerender(view(true));
  expect(screen.queryByText("Suggestion")).toBeNull();
});
