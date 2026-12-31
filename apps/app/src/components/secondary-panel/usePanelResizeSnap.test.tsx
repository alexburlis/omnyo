// @vitest-environment jsdom

import {
  mockPanelMeasurements,
  panelWidthPercent,
} from "@/test/mocks/resizable-panels";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { createRef, useRef } from "react";
import {
  Panel,
  Group,
  Separator,
  type GroupImperativeHandle,
  type PanelImperativeHandle,
} from "react-resizable-panels";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { secondaryPanelWidthLimits } from "@/lib/split-layout/sizing";
import { CHAT_WITH_PANEL_MIN_WIDTH_PX } from "./secondaryPanelSizing";
import { usePanelResizeSnap } from "./usePanelResizeSnap";

const frames = new Map<number, FrameRequestCallback>();

let nextFrameId = 0;

beforeEach(() => {
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    const id = ++nextFrameId;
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

function advanceFrame() {
  const callbacks = [...frames.values()];
  frames.clear();
  act(() => callbacks.forEach((callback) => callback(0)));
}

function rect(left: number, width: number): DOMRect {
  return new DOMRect(left, 0, width, 600);
}

function setup(secondarySize = 50, width = 960, disabled = false) {
  mockPanelMeasurements();
  const limits = secondaryPanelWidthLimits(width, CHAT_WITH_PANEL_MIN_WIDTH_PX);
  const group = createRef<GroupImperativeHandle>();
  const onResize = vi.fn();
  const onDragging = vi.fn();
  const onCommit = vi.fn();

  function Harness({ drag = onDragging }: { drag?: typeof onDragging }) {
    const panel = useRef<PanelImperativeHandle>(null);

    const hitTargetRef = usePanelResizeSnap({
      onResize: (fraction) => {
        onResize(fraction);
        panel.current?.resize(`${(1 - fraction) * 100}%`);
      },
      onDragging: drag,
      onCommit,
    });

    return (
      <Group
        groupRef={group}
        orientation="horizontal"
        disableCursor
        resizeTargetMinimumSize={{ coarse: 0, fine: 0 }}
        data-split-resize-grid-root=""
        data-testid="grid"
      >
        <Panel
          id="leading"
          minSize={`${limits.min * 100}%`}
          defaultSize={`${100 - secondarySize}%`}
          data-testid="previous"
        />
        <Separator
          data-panel-resize-snap-handle=""
          data-testid="divider"
          disabled={disabled}
          elementRef={(node) => {
            if (node) node.tabIndex = -1;
          }}
        >
          <span ref={hitTargetRef} />
        </Separator>
        <Panel
          panelRef={panel}
          id="trailing"
          minSize={`${(1 - limits.max) * 100}%`}
          maxSize={`${(1 - limits.min) * 100}%`}
          defaultSize={`${secondarySize}%`}
          data-testid="next"
        />
      </Group>
    );
  }

  const { unmount, rerender } = render(<Harness />);
  const previous = screen.getByTestId("previous");
  const divider = screen.getByTestId("divider");
  Object.defineProperties(divider, {
    setPointerCapture: { value: vi.fn() },
    hasPointerCapture: { value: () => true },
    releasePointerCapture: { value: vi.fn() },
  });
  const next = screen.getByTestId("next");
  const grid = screen.getByTestId("grid");
  grid.getBoundingClientRect = () => rect(100, width);
  previous.getBoundingClientRect = () =>
    rect(100, ((group.current?.getLayout().leading ?? 0) * width) / 100);
  divider.getBoundingClientRect = () =>
    rect(previous.getBoundingClientRect().right, 0);
  next.getBoundingClientRect = () =>
    rect(
      divider.getBoundingClientRect().right,
      ((group.current?.getLayout().trailing ?? 0) * width) / 100,
    );

  const down = () =>
    fireEvent.pointerDown(divider, {
      clientX: divider.getBoundingClientRect().left,
      clientY: 100,
      button: 0,
      buttons: 1,
      pointerId: 40,
    });

  const move = (clientX: number, buttons = 1) =>
    fireEvent.pointerMove(document.body, {
      buttons,
      clientX,
      pointerId: 40,
    });

  const release = () => fireEvent.pointerUp(window, { pointerId: 40 });

  const expectLayout = (leading: number, trailing: number) => {
    const layout = group.current?.getLayout();
    expect(layout?.leading).toBeCloseTo(leading);
    expect(layout?.trailing).toBeCloseTo(trailing);
    expect(panelWidthPercent(previous)).toBeCloseTo(leading, 0);
    expect(panelWidthPercent(next)).toBeCloseTo(trailing, 0);
  };

  return {
    divider,
    down,
    expectLayout,
    grid,
    group,
    move,
    onDragging,
    onCommit,
    onResize,
    release,
    changeOwner: (drag: typeof onDragging) => rerender(<Harness drag={drag} />),
    unmount,
  };
}

describe("usePanelResizeSnap", () => {
  it("updates the panel library once per frame without a separate DOM preview", () => {
    const h = setup();
    h.down();
    h.move(520);
    h.move(508);
    h.expectLayout(50, 50);
    expect(h.onResize).not.toHaveBeenCalled();
    advanceFrame();
    h.expectLayout(42.5, 57.5);
    expect(h.onResize).toHaveBeenCalledExactlyOnceWith(0.425);

    h.move(490);
    h.move(480);
    h.move(472);
    expect(h.onResize).toHaveBeenCalledOnce();
    advanceFrame();
    h.expectLayout(38.75, 61.25);
    expect(h.onResize).toHaveBeenCalledTimes(2);
    expect(h.onResize).toHaveBeenLastCalledWith(0.3875);
    h.release();
    expect(h.onResize).toHaveBeenCalledTimes(2);
  });

  it.each([
    { width: 800, secondary: 55, outside: 100, inside: 476, leading: 47 },
    { width: 800, secondary: 30, outside: 1000, inside: 628, leading: 66 },
    { width: 2400, secondary: 85, outside: 100, inside: 532, leading: 18 },
    { width: 400, secondary: 50, outside: 100, inside: 200, leading: 50 },
  ])(
    "keeps the $secondary% limit and follows the pointer back inside",
    ({ width, secondary, outside, inside, leading }) => {
      const h = setup(secondary, width);
      h.down();
      h.move(outside);
      advanceFrame();
      h.expectLayout(100 - secondary, secondary);
      h.move(inside);
      advanceFrame();
      h.expectLayout(leading, 100 - leading);
      h.release();
      h.expectLayout(leading, 100 - leading);
    },
  );

  it.each([false, true])(
    "preserves a newer external layout after a pointer update: %s",
    (moveFirst) => {
      const h = setup();
      h.down();

      if (moveFirst) {
        h.move(520);
        h.move(508);
        advanceFrame();
      }

      act(() => {
        h.group.current?.setLayout({ leading: 60, trailing: 40 });
      });
      h.release();
      advanceFrame();
      h.expectLayout(60, 40);
    },
  );

  it.each([
    "pointerup",
    "pointercancel",
    "mouseup",
    "blur",
    "buttons",
    "lostpointercapture",
  ])("flushes the last position before %s cleanup", (end) => {
    const h = setup();
    h.down();
    h.move(520);
    h.move(508);

    if (end === "buttons") h.move(508, 0);
    else if (end === "lostpointercapture")
      fireEvent(
        h.divider,
        new PointerEvent("lostpointercapture", { pointerId: 40 }),
      );
    else if (end === "blur") fireEvent.blur(window);
    else if (end === "mouseup") fireEvent.mouseUp(window);
    else if (end === "pointercancel")
      fireEvent.pointerCancel(window, { pointerId: 40 });
    else h.release();
    h.expectLayout(42.5, 57.5);
    expect(h.onResize).toHaveBeenCalledExactlyOnceWith(0.425);
    expect(h.onDragging.mock.calls).toEqual([[true], [false]]);
    expect(h.onCommit).toHaveBeenCalledOnce();
    expect(h.onResize).toHaveBeenCalledBefore(h.onCommit);
    expect(h.onResize.mock.invocationCallOrder[0]).toBeLessThan(
      h.onDragging.mock.invocationCallOrder[1],
    );
    advanceFrame();
    expect(h.onResize).toHaveBeenCalledOnce();
  });

  it("owns pointer input without starting the library drag session", () => {
    const h = setup();
    const rawDown = vi.fn();
    const rawMove = vi.fn();
    document.body.addEventListener("pointermove", rawMove, true);
    document.body.addEventListener("pointerdown", rawDown, true);

    try {
      h.down();
      h.move(520);
      h.move(508);
      expect(rawMove).not.toHaveBeenCalled();
      expect(rawDown).not.toHaveBeenCalled();
      expect(h.divider.getAttribute("data-separator")).toBe("inactive");
      advanceFrame();
      h.expectLayout(42.5, 57.5);
      h.release();
      h.move(508, 0);
      expect(rawMove).toHaveBeenCalledOnce();
    } finally {
      document.body.removeEventListener("pointermove", rawMove, true);
      document.body.removeEventListener("pointerdown", rawDown, true);
    }
  });

  it("leaves a disabled separator alone", () => {
    const h = setup(50, 960, true);
    expect(h.divider.getAttribute("aria-disabled")).toBe("true");
    h.down();
    h.move(508);
    h.release();
    advanceFrame();
    expect(h.onDragging).not.toHaveBeenCalled();
    expect(h.onResize).not.toHaveBeenCalled();
    h.expectLayout(50, 50);
  });

  it("keeps the pointer-only divider out of focus", () => {
    const h = setup();
    h.down();
    expect(h.divider.tabIndex).toBe(-1);
    expect(document.activeElement).not.toBe(h.divider);
    h.release();
  });

  it("ends the previous chat's drag before a reused handle can resize another chat", () => {
    const h = setup();
    const nextDrag = vi.fn();
    h.down();
    h.move(520);
    h.changeOwner(nextDrag);
    advanceFrame();
    h.release();
    expect(h.onResize).not.toHaveBeenCalled();
    expect(h.onDragging.mock.calls).toEqual([[true], [false]]);
    expect(nextDrag).not.toHaveBeenCalled();
    expect(h.onCommit).not.toHaveBeenCalled();
    h.expectLayout(50, 50);
  });

  it("drops queued updates when the owner unmounts", () => {
    const h = setup();
    h.down();
    h.move(520);
    h.move(508);
    h.unmount();
    advanceFrame();
    expect(h.onResize).not.toHaveBeenCalled();
    expect(h.onCommit).not.toHaveBeenCalled();
  });

  it("keeps the shared snap guide until the gesture ends", () => {
    const h = setup(55, 800);
    h.down();
    h.move(560);
    advanceFrame();
    h.expectLayout(50, 50);
    expect(
      document.querySelector("[data-split-resize-snap-guide]"),
    ).not.toBeNull();
    h.release();
    expect(document.querySelector("[data-split-resize-snap-guide]")).toBeNull();
  });
});
