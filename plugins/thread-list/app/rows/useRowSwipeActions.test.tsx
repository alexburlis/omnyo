// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NativePresentationProvider } from "@/components/ui/native-presentation-context";
import { useRowSwipeActions } from "./useRowSwipeActions.js";

let now = 0;

const archive = vi.fn();

const pin = vi.fn();

const haptic = vi.fn();

const open = vi.fn();

function Row({
  enabled = true,
  edge = false,
}: {
  enabled?: boolean;
  edge?: boolean;
}) {
  const swipe = useRowSwipeActions({
    enabled,
    preserveDrawerEdge: edge,
    onArchive: archive,
    onPin: pin,
  });

  return (
    <div
      ref={swipe.ref}
      data-testid="row"
      data-offset={swipe.offset}
      {...{
        onPointerDown: swipe.onPointerDown,
        onPointerMove: swipe.onPointerMove,
        onPointerUp: swipe.onPointerUp,
        onPointerCancel: swipe.onPointerCancel,
        onClickCapture: swipe.onClickCapture,
      }}
    >
      <a href="#chat" onClick={open} style={swipe.style}>
        Chat
      </a>
    </div>
  );
}

function mount(props?: Parameters<typeof Row>[0]) {
  render(
    <NativePresentationProvider value={{ haptic }}>
      <Row {...props} />
    </NativePresentationProvider>,
  );

  return screen.getByTestId("row");
}

function pointer(
  row: Element,
  type: string,
  x: number,
  y = 30,
  time = now,
  pointerType = "touch",
) {
  now = time;

  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
  });

  Object.defineProperties(event, {
    pointerType: { value: pointerType },
    pointerId: { value: 1 },
    isPrimary: { value: true },
  });
  fireEvent(row, event);

  return event;
}

function reveal(row: Element) {
  pointer(row, "pointerdown", 150, 30, 0);
  pointer(row, "pointermove", 210, 30, 400);
  pointer(row, "pointerup", 210, 30, 410);
}

beforeEach(() => {
  now = 0;
  vi.clearAllMocks();
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 300, 44),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("row swipe actions", () => {
  it.each([
    ["archive", -160],
    ["pin", 160],
  ] as const)(
    "commits %s past half the row and emits one threshold haptic",
    (_action, dx) => {
      const row = mount();
      pointer(row, "pointerdown", 180);
      pointer(row, "pointermove", 180 + dx, 30, 500);
      expect(row.getAttribute("data-offset")).toBe(String(dx));
      expect(haptic).toHaveBeenCalledExactlyOnceWith("selection");
      pointer(row, "pointerup", 180 + dx, 30, 510);
      expect(archive).toHaveBeenCalledTimes(dx < 0 ? 1 : 0);
      expect(pin).toHaveBeenCalledTimes(dx > 0 ? 1 : 0);
      expect(row.getAttribute("data-offset")).toBe("0");
    },
  );

  it.each([-1, 1])(
    "commits a 450px/s fling below half width in direction %i",
    (direction) => {
      const row = mount();
      pointer(row, "pointerdown", 150);
      pointer(row, "pointermove", 150 + direction * 45, 30, 100);
      pointer(row, "pointerup", 150 + direction * 45, 30, 110);
      expect(archive).toHaveBeenCalledTimes(direction < 0 ? 1 : 0);
      expect(pin).toHaveBeenCalledTimes(direction > 0 ? 1 : 0);
      expect(haptic).toHaveBeenCalledExactlyOnceWith("selection");
    },
  );

  it("reveals a 72px action at half width without committing, settles and suppresses only the touch click", () => {
    const row = mount();
    pointer(row, "pointerdown", 150);
    pointer(row, "pointermove", 300, 30, 1000);
    pointer(row, "pointerup", 300, 30, 1100);
    expect(row.getAttribute("data-offset")).toBe("72");
    expect(screen.getByText("Chat").style.transition).toContain(
      "var(--motion-ease-sheet)",
    );
    expect(archive).not.toHaveBeenCalled();
    expect(pin).not.toHaveBeenCalled();
    expect(haptic).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Chat"), { detail: 1 });
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Chat"), { detail: 0 });
    expect(open).toHaveBeenCalledOnce();
  });

  it("does not claim vertical scrolling or a diagonal move before intent", () => {
    const row = mount();
    pointer(row, "pointerdown", 150);
    expect(pointer(row, "pointermove", 160, 42, 100).defaultPrevented).toBe(
      false,
    );
    pointer(row, "pointermove", 310, 42, 500);
    pointer(row, "pointerup", 310, 42, 510);
    expect(row.getAttribute("data-offset")).toBe("0");
    expect(pin).not.toHaveBeenCalled();
  });

  it("claims only at 12px with horizontal intent greater than 1.5 times vertical movement", () => {
    const row = mount();
    pointer(row, "pointerdown", 150);
    expect(pointer(row, "pointermove", 161, 30, 100).defaultPrevented).toBe(
      false,
    );
    expect(pointer(row, "pointermove", 162, 38, 200).defaultPrevented).toBe(
      false,
    );
    expect(pointer(row, "pointermove", 163, 38, 300).defaultPrevented).toBe(
      true,
    );
    expect(row.getAttribute("data-offset")).toBe("13");
  });

  it.each(["scroll", "outside", "other-row"])(
    "closes a revealed action on %s",
    (event) => {
      const row = mount();
      reveal(row);
      expect(row.getAttribute("data-offset")).toBe("72");

      if (event === "scroll") fireEvent.scroll(document);
      else pointer(document.body, "pointerdown", 10);
      expect(row.getAttribute("data-offset")).toBe("0");
    },
  );

  it("yields to armed long press and cancels without an action", () => {
    const row = mount();
    pointer(row, "pointerdown", 150);
    row.setAttribute("data-sidebar-touch-armed", "true");
    pointer(row, "pointermove", 310, 30, 600);
    pointer(row, "pointerup", 310, 30, 610);
    expect(pin).not.toHaveBeenCalled();
    row.removeAttribute("data-sidebar-touch-armed");
    pointer(row, "pointerdown", 150, 30, 700);
    pointer(row, "pointermove", 200, 30, 1000);
    pointer(row, "pointercancel", 200, 30, 1010);
    expect(row.getAttribute("data-offset")).toBe("0");
    expect(pin).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "ignores disabled rows and mouse pointers, disabled=%s",
    (enabled) => {
      const row = mount({ enabled });
      pointer(row, "pointerdown", 150, 30, 0, enabled ? "mouse" : "touch");
      pointer(row, "pointermove", 310, 30, 500, enabled ? "mouse" : "touch");
      pointer(row, "pointerup", 310, 30, 510, enabled ? "mouse" : "touch");
      expect(pin).not.toHaveBeenCalled();
    },
  );

  it("preserves compact drawer edge starts outside the drawer, including the exact 72px boundary", () => {
    const row = mount({ edge: true });
    pointer(row, "pointerdown", 71);
    pointer(row, "pointermove", 250, 30, 500);
    pointer(row, "pointerup", 250, 30, 510);
    expect(pin).not.toHaveBeenCalled();
    pointer(row, "pointerdown", 72, 30, 1000);
    pointer(row, "pointermove", 250, 30, 1500);
    pointer(row, "pointerup", 250, 30, 1510);
    expect(pin).toHaveBeenCalledOnce();
  });

  it("removes settlement motion when Reduce Motion is enabled", () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    }));
    const row = mount();
    reveal(row);
    expect(screen.getByText("Chat").style.transition).toBe("none");
  });
});
