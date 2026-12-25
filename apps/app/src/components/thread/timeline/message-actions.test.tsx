// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { POINTER_COARSE_QUERY } from "@omnyo/shared-ui/hooks/use-pointer-coarse";
import {
  buildMessageActions,
  isMessageLongPressTarget,
  MessageTouchActions,
} from "./message-actions";

const LONG_PRESS_MS = 700;

const TIMESTAMP = Date.UTC(2026, 10, 20, 15, 42);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function mockPointer({ coarse }: { coarse: boolean }) {
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: coarse && query === POINTER_COARSE_QUERY,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }));
}

function renderMessage({
  onPluginSelect = vi.fn(),
  onAddSelectionToChat,
}: {
  onPluginSelect?: () => void;
  onAddSelectionToChat?: (selectedText: string) => void;
} = {}) {
  render(
    <MessageTouchActions
      actions={buildMessageActions({
        messageText: "Found a real bug.",
        onCopyLink: vi.fn(),
        onAddToChat: vi.fn(),
        onFork: vi.fn(),
        pluginActions: [
          {
            key: "side-chat/reply/1",
            pluginId: null,
            icon: "SideChat",
            label: "Reply in side chat",
            onSelect: onPluginSelect,
          },
        ],
      })}
      timestamp={TIMESTAMP}
      canSelectText
      onAddSelectionToChat={onAddSelectionToChat}
    >
      <div data-testid="column">
        <div data-sidebar-swipe-selectable data-testid="prose">
          <p>Found a real bug.</p>
          <a href="#docs">docs</a>
          <button type="button">Show more</button>
          <pre>pnpm test</pre>
          <span data-no-message-long-press="">widget</span>
        </div>
      </div>
    </MessageTouchActions>,
  );

  return { column: screen.getByTestId("column") };
}

function longPress(target: Element) {
  fireEvent.pointerDown(target, {
    pointerId: 1,
    pointerType: "touch",
    isPrimary: true,
    clientX: 20,
    clientY: 20,
  });
  act(() => vi.advanceTimersByTime(LONG_PRESS_MS));
  act(() => vi.advanceTimersByTime(500));
  fireEvent.pointerUp(target, { pointerId: 1, pointerType: "touch" });
}

describe("MessageTouchActions", () => {
  it("opens one sheet with every action, plugin actions included, on a long press", () => {
    vi.useFakeTimers();
    mockPointer({ coarse: true });
    vi.spyOn(document, "elementFromPoint").mockImplementation(() =>
      screen.getByText("Found a real bug."),
    );
    const onPluginSelect = vi.fn();
    const { column } = renderMessage({ onPluginSelect });

    expect(column.className).toContain("select-none");
    longPress(screen.getByText("Found a real bug."));

    const sheet = screen.getByRole("dialog", { name: "Message" });
    expect(sheet.textContent).toContain(
      `Sent ${new Date(TIMESTAMP).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })}`,
    );
    expect(
      within(sheet)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual([
      "Copy message",
      "Select text",
      "Copy link",
      "Add to chat",
      "Fork into new chat",
      "Reply in side chat",
    ]);

    act(() => vi.advanceTimersByTime(2000));

    const item = within(sheet).getByRole("menuitem", {
      name: "Reply in side chat",
    });

    fireEvent.pointerDown(item, { pointerType: "touch" });
    fireEvent.click(item);
    expect(onPluginSelect).toHaveBeenCalledOnce();
  });

  it("leaves links, buttons, code blocks and opted-out content to their own gestures", () => {
    vi.useFakeTimers();
    mockPointer({ coarse: true });
    renderMessage();

    for (const target of [
      screen.getByRole("link", { name: "docs" }),
      screen.getByRole("button", { name: "Show more" }),
      screen.getByText("widget"),
    ]) {
      longPress(target);

      const contextMenu = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
      });

      fireEvent(target, contextMenu);
      expect(contextMenu.defaultPrevented).toBe(false);
    }

    expect(screen.queryByRole("dialog", { name: "Message" })).toBeNull();
  });

  it("opens the sheet from a long press on code text", () => {
    vi.useFakeTimers();
    mockPointer({ coarse: true });
    renderMessage();

    longPress(screen.getByText("pnpm test"));

    expect(screen.getByRole("dialog", { name: "Message" })).toBeTruthy();
  });

  it("keeps the native link callout on links inside the message", () => {
    mockPointer({ coarse: true });
    const { column } = renderMessage();

    expect(column.className).toContain(
      "[&_:where(a,[role=link])]:[-webkit-touch-callout:default]",
    );
  });

  it("opens the desktop message context menu on fine pointer while leaving links to their own menu", async () => {
    mockPointer({ coarse: false });
    const onPluginSelect = vi.fn();
    const onAddSelectionToChat = vi.fn();

    const { column } = renderMessage({
      onPluginSelect,
      onAddSelectionToChat,
    });

    const linkEvent = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });

    fireEvent(screen.getByRole("link", { name: "docs" }), linkEvent);
    expect(linkEvent.defaultPrevented).toBe(false);
    expect(screen.queryByRole("menu", { name: "Message actions" })).toBeNull();

    vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "Found a real bug.",
    } as Selection);

    const proseEvent = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 40,
      clientY: 60,
    });

    fireEvent(screen.getByText("Found a real bug."), proseEvent);

    expect(proseEvent.defaultPrevented).toBe(true);
    expect(screen.queryByRole("dialog", { name: "Message" })).toBeNull();
    expect(column.className).not.toContain("select-none");

    const menu = await screen.findByRole("menu", { name: "Message actions" });
    expect(
      within(menu).getByRole("menuitem", { name: "Copy selection" }),
    ).toBeTruthy();

    fireEvent.click(
      within(menu).getByRole("menuitem", { name: "Quote in chat" }),
    );
    expect(onAddSelectionToChat).toHaveBeenCalledWith("Found a real bug.");
  });

  it("opens the same sheet from a screen-reader button", async () => {
    mockPointer({ coarse: true });
    renderMessage();

    fireEvent.click(screen.getByRole("button", { name: "Message actions" }));

    expect(
      await within(screen.getByRole("dialog", { name: "Message" })).findByRole(
        "menuitem",
        { name: "Copy message" },
      ),
    ).toBeTruthy();
  });

  it("makes one message selectable from Select text until the selection is dismissed", async () => {
    mockPointer({ coarse: true });
    const { column } = renderMessage();

    fireEvent.click(screen.getByRole("button", { name: "Message actions" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Select text" }),
    );

    const selection = window.getSelection();
    expect(column.className).not.toContain("select-none");
    expect(column.className).toContain("select-text");
    expect(column.getAttribute("data-message-selecting-text")).toBe("true");
    expect(selection?.toString()).toContain("Found a real bug.");
    expect(
      selection?.getRangeAt(0).intersectsNode(screen.getByTestId("prose")),
    ).toBe(true);

    act(() => {
      selection?.removeAllRanges();
      document.dispatchEvent(new Event("selectionchange"));
    });

    expect(column.className).toContain("select-none");
    expect(column.className).not.toContain("select-text");
    expect(column.getAttribute("data-message-selecting-text")).toBeNull();
  });
});

describe("isMessageLongPressTarget", () => {
  it("accepts prose and rejects interactive or opted-out content", () => {
    const root = document.createElement("div");
    root.innerHTML =
      '<p><strong id="prose">text</strong></p><a href="#x"><span id="link">x</span></a><img id="image" alt="" /><div data-no-message-long-press><span id="opted-out">x</span></div>';

    expect(isMessageLongPressTarget(root.querySelector("#prose")!)).toBe(true);
    expect(isMessageLongPressTarget(root.querySelector("#link")!)).toBe(false);
    expect(isMessageLongPressTarget(root.querySelector("#image")!)).toBe(false);
    expect(isMessageLongPressTarget(root.querySelector("#opted-out")!)).toBe(
      false,
    );
  });
});
