// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SplitResizeDivider } from "./SplitResizeDivider";

const frames = new Map<number, FrameRequestCallback>();

let nextFrameId = 1;

function flushFrames() {
  const callbacks = [...frames.values()];
  frames.clear();
  act(() => {
    for (const callback of callbacks) callback(0);
  });
}

beforeEach(() => {
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    const id = nextFrameId++;
    frames.set(id, callback);

    return id;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames.delete(id);
  });
});

afterEach(() => {
  cleanup();
  frames.clear();
  vi.restoreAllMocks();
});

function setupDivider() {
  const onResize = vi.fn();
  const onResizeDragChange = vi.fn();

  render(
    <div data-split-resize-grid-root="">
      <div data-testid="previous" style={{ flex: "0.5 1 0px" }} />
      <SplitResizeDivider
        boundaryIndex={1}
        childCount={2}
        dir="row"
        hidden={false}
        hitTargetDataAttr
        onResize={onResize}
        onResizeDragChange={onResizeDragChange}
      />
      <div data-testid="next" style={{ flex: "0.5 1 0px" }} />
    </div>,
  );

  const separator = screen.getByRole("separator");
  const previous = screen.getByTestId("previous");
  const next = screen.getByTestId("next");

  const hitTarget = separator.querySelector<HTMLElement>(
    "[data-split-divider-hit-target]",
  )!;

  Object.defineProperties(hitTarget, {
    setPointerCapture: { configurable: true, value: vi.fn() },
    hasPointerCapture: { configurable: true, value: () => true },
    releasePointerCapture: { configurable: true, value: vi.fn() },
  });

  vi.spyOn(previous, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 400, 300),
  );
  vi.spyOn(next, "getBoundingClientRect").mockReturnValue(
    new DOMRect(406, 0, 400, 300),
  );
  vi.spyOn(separator, "getBoundingClientRect").mockReturnValue(
    new DOMRect(400, 0, 6, 300),
  );

  return { hitTarget, next, onResize, onResizeDragChange, previous, separator };
}

describe("SplitResizeDivider", () => {
  it("coalesces pointermove updates into one rAF and flushes the final pointer on pointerup", () => {
    const h = setupDivider();

    fireEvent.pointerDown(h.hitTarget, {
      clientX: 403,
      pointerId: 1,
      buttons: 1,
    });
    expect(h.onResizeDragChange).toHaveBeenLastCalledWith("col-resize");

    fireEvent.pointerMove(window, { clientX: 500, pointerId: 1, buttons: 1 });
    fireEvent.pointerMove(window, { clientX: 563, pointerId: 1, buttons: 1 });
    expect(frames.size).toBe(1);
    expect(h.previous.style.flex).toBe("0.5 1 0px");

    flushFrames();
    expect(Number.parseFloat(h.previous.style.flexGrow)).toBeCloseTo(0.7, 5);
    expect(Number.parseFloat(h.next.style.flexGrow)).toBeCloseTo(0.3, 5);

    fireEvent.pointerMove(window, { clientX: 480, pointerId: 1, buttons: 1 });
    fireEvent.pointerUp(window, { clientX: 483, pointerId: 1 });

    expect(frames.size).toBe(0);
    expect(h.onResize).toHaveBeenCalledOnce();
    expect(h.onResize.mock.calls[0]?.[0]).toBeCloseTo(0.6, 5);
    expect(h.onResizeDragChange).toHaveBeenLastCalledWith(null);
  });

  it("ignores spurious lostpointercapture while the primary button is still down", () => {
    const h = setupDivider();

    fireEvent.pointerDown(h.hitTarget, {
      clientX: 403,
      pointerId: 7,
      buttons: 1,
    });
    fireEvent.pointerMove(window, { clientX: 563, pointerId: 7, buttons: 1 });
    flushFrames();

    fireEvent(
      h.hitTarget,
      new PointerEvent("lostpointercapture", { pointerId: 7, buttons: 1 }),
    );
    expect(h.separator.dataset.dragging).toBe("true");
    expect(h.onResizeDragChange).not.toHaveBeenLastCalledWith(null);
    expect(Number.parseFloat(h.previous.style.flexGrow)).toBeCloseTo(0.7, 5);

    fireEvent.pointerUp(window, { clientX: 563, pointerId: 7 });
    expect(h.onResize).toHaveBeenCalledOnce();
    expect(h.onResize.mock.calls[0]?.[0]).toBeCloseTo(0.7, 5);
    expect(h.separator.dataset.dragging).toBeUndefined();
    expect(h.onResizeDragChange).toHaveBeenLastCalledWith(null);
  });

  it("cancels and restores flex styles on lostpointercapture when primary button is up", () => {
    const h = setupDivider();

    fireEvent.pointerDown(h.hitTarget, {
      clientX: 403,
      pointerId: 9,
      buttons: 1,
    });
    fireEvent.pointerMove(window, { clientX: 564.2, pointerId: 9, buttons: 1 });
    flushFrames();

    fireEvent(
      h.hitTarget,
      new PointerEvent("lostpointercapture", { pointerId: 9, buttons: 0 }),
    );
    expect(h.onResize).not.toHaveBeenCalled();
    expect(h.previous.style.flex).toBe("0.5 1 0px");
    expect(h.separator.dataset.dragging).toBeUndefined();
    expect(h.onResizeDragChange).toHaveBeenLastCalledWith(null);
  });
});
