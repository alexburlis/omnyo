import { describe, expect, it } from "vitest";
import {
  classifyWheelDevice,
  createWheelGestureState,
  isCoreGraphicsMouseFraction,
  isZoomedWheelTickMultiple,
  readLegacyWheelDeltas,
  resolveWheelAction,
  type WheelInputSample,
} from "../lib/wheel";

function sample(overrides: Partial<WheelInputSample> = {}): WheelInputSample {
  return {
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    timeStamp: 100,
    ...overrides,
  };
}

describe("wheel device classification and gesture state", () => {
  it("pans on Mac trackpad vertical scroll and keeps locking through a peak flick frame", () => {
    const start = resolveWheelAction(
      sample({ deltaX: 0, deltaY: 6, wheelDeltaY: -18, timeStamp: 100 }),
      createWheelGestureState(),
    );

    expect(start.action).toEqual({
      kind: "pan",
      deltaX: 0,
      deltaY: 6,
      deltaMode: 0,
      horizontal: false,
    });
    expect(start.nextState.device).toBe("trackpad");

    const peak = resolveWheelAction(
      sample({ deltaX: 0, deltaY: 40, wheelDeltaY: -120, timeStamp: 116 }),
      start.nextState,
    );

    expect(peak.action).toEqual({
      kind: "pan",
      deltaX: 0,
      deltaY: 40,
      deltaMode: 0,
      horizontal: false,
    });
    expect(peak.nextState.device).toBe("trackpad");
  });

  it("pans in 2D on Mac trackpad diagonal two-finger scroll", () => {
    const { action, nextState } = resolveWheelAction(
      sample({ deltaX: 5, deltaY: 14, wheelDeltaX: -15, wheelDeltaY: -42 }),
      createWheelGestureState(),
    );

    expect(action).toEqual({
      kind: "pan",
      deltaX: 5,
      deltaY: 14,
      deltaMode: 0,
      horizontal: false,
    });
    expect(nextState.device).toBe("trackpad");
  });

  it("zooms on trackpad pinch (ctrlKey) and Cmd+wheel (metaKey)", () => {
    const pinch = resolveWheelAction(
      sample({ ctrlKey: true, deltaY: -8 }),
      createWheelGestureState(),
    );

    expect(pinch.action).toEqual({
      kind: "zoom",
      deltaY: -8,
      deltaMode: 0,
      pinch: true,
    });

    const cmdWheel = resolveWheelAction(
      sample({ metaKey: true, deltaY: -8 }),
      createWheelGestureState(),
    );

    expect(cmdWheel.action).toEqual({
      kind: "zoom",
      deltaY: -8,
      deltaMode: 0,
      pinch: false,
    });
  });

  it("zooms on Windows/Linux/Logitech Chrome mouse wheel ticks", () => {
    const up = resolveWheelAction(
      sample({ deltaX: 0, deltaY: -100, wheelDeltaY: 120 }),
      createWheelGestureState(),
    );

    expect(up.action).toEqual({
      kind: "zoom",
      deltaY: -100,
      deltaMode: 0,
      pinch: false,
    });
    expect(up.nextState.device).toBe("mouse");

    const down = resolveWheelAction(
      sample({ deltaX: 0, deltaY: 40, wheelDeltaY: -120 }),
      createWheelGestureState(),
    );

    expect(down.action).toEqual({
      kind: "zoom",
      deltaY: 40,
      deltaMode: 0,
      pinch: false,
    });
    expect(down.nextState.device).toBe("mouse");
  });

  it("zooms with a visible notch step on macOS CoreGraphics fractional mouse wheel ticks", () => {
    const pos = resolveWheelAction(
      sample({ deltaX: 0, deltaY: 4.000244140625, wheelDeltaY: -12 }),
      createWheelGestureState(),
    );

    expect(pos.action).toEqual({
      kind: "zoom",
      deltaY: 32,
      deltaMode: 0,
      pinch: false,
    });
    expect(pos.nextState.device).toBe("mouse");

    const neg = resolveWheelAction(
      sample({ deltaX: 0, deltaY: -4.000244140625, wheelDeltaY: 12 }),
      createWheelGestureState(),
    );

    expect(neg.action).toEqual({
      kind: "zoom",
      deltaY: -32,
      deltaMode: 0,
      pinch: false,
    });
  });

  it("zooms on Firefox line and page deltaMode mouse wheel events", () => {
    const line = resolveWheelAction(
      sample({ deltaMode: 1, deltaY: -3 }),
      createWheelGestureState(),
    );

    expect(line.action).toEqual({
      kind: "zoom",
      deltaY: -3,
      deltaMode: 1,
      pinch: false,
    });

    const page = resolveWheelAction(
      sample({ deltaMode: 2, deltaY: 0.1 }),
      createWheelGestureState(),
    );

    expect(page.action).toEqual({
      kind: "zoom",
      deltaY: 0.1,
      deltaMode: 2,
      pinch: false,
    });
  });

  it("pans horizontally on Shift+wheel and pure horizontal wheel", () => {
    const shiftWheel = resolveWheelAction(
      sample({ shiftKey: true, deltaY: 120 }),
      createWheelGestureState(),
    );

    expect(shiftWheel.action).toEqual({
      kind: "pan",
      deltaX: 0,
      deltaY: 120,
      deltaMode: 0,
      horizontal: true,
    });

    const horizontalWheel = resolveWheelAction(
      sample({ deltaX: 30, deltaY: 0 }),
      createWheelGestureState(),
    );

    expect(horizontalWheel.action).toEqual({
      kind: "pan",
      deltaX: 30,
      deltaY: 0,
      deltaMode: 0,
      horizontal: false,
    });
  });

  it("switches devices after a gesture gap and upgrades mid-gesture on horizontal bleed", () => {
    const trackpad = resolveWheelAction(
      sample({ deltaX: 0, deltaY: 8, wheelDeltaY: -24, timeStamp: 100 }),
      createWheelGestureState(),
    );

    expect(trackpad.action.kind).toBe("pan");

    const mouseAfterPause = resolveWheelAction(
      sample({ deltaX: 0, deltaY: 40, wheelDeltaY: -120, timeStamp: 300 }),
      trackpad.nextState,
    );

    expect(mouseAfterPause.action.kind).toBe("zoom");
    expect(mouseAfterPause.nextState.device).toBe("mouse");

    const midGestureBleed = resolveWheelAction(
      sample({ deltaX: 2, deltaY: 40, timeStamp: 316 }),
      mouseAfterPause.nextState,
    );

    expect(midGestureBleed.action.kind).toBe("pan");
    expect(midGestureBleed.nextState.device).toBe("trackpad");

    const trackpadAfterPause = resolveWheelAction(
      sample({ deltaX: 0, deltaY: -12, wheelDeltaY: 36, timeStamp: 550 }),
      mouseAfterPause.nextState,
    );

    expect(trackpadAfterPause.action.kind).toBe("pan");
    expect(trackpadAfterPause.nextState.device).toBe("trackpad");
  });

  it("keeps trackpad events at non-100% browser zoom classified as trackpad", () => {
    expect(isCoreGraphicsMouseFraction(3.636363)).toBe(false);
    expect(isCoreGraphicsMouseFraction(2.9850746268656714)).toBe(false);
    expect(isCoreGraphicsMouseFraction(4.000244140625)).toBe(true);

    const { action, nextState } = resolveWheelAction(
      sample({ deltaX: 0, deltaY: 3.636363, wheelDeltaY: -12, devicePixelRatio: 2.2 }),
      createWheelGestureState(),
    );

    expect(action.kind).toBe("pan");
    expect(nextState.device).toBe("trackpad");

    const trackpad67 = resolveWheelAction(
      sample({ deltaX: 0, deltaY: 2.9850746268656714, wheelDeltaY: -8, devicePixelRatio: 1.34 }),
      createWheelGestureState(),
    );

    expect(trackpad67.action.kind).toBe("pan");
    expect(trackpad67.nextState.device).toBe("trackpad");

    const trackpad150 = resolveWheelAction(
      sample({ deltaX: 0, deltaY: 26.6666667, wheelDeltaY: -80, devicePixelRatio: 3 }),
      createWheelGestureState(),
    );

    expect(trackpad150.action.kind).toBe("pan");
    expect(trackpad150.nextState.device).toBe("trackpad");
  });

  it("zooms on macOS mouse wheel ticks at non-100% browser and Electron zoom", () => {
    const dpr = 2.200000047683716;

    expect(isZoomedWheelTickMultiple(109, dpr)).toBe(true);
    expect(isZoomedWheelTickMultiple(545, dpr)).toBe(true);
    expect(isZoomedWheelTickMultiple(654, dpr)).toBe(true);

    const slowDown = resolveWheelAction(
      sample({
        deltaX: 0,
        deltaY: 3.6365855035654957,
        wheelDeltaY: -109,
        devicePixelRatio: dpr,
        timeStamp: 100,
      }),
      createWheelGestureState(),
    );

    expect(slowDown.action).toEqual({
      kind: "zoom",
      deltaY: 32,
      deltaMode: 0,
      pinch: false,
    });
    expect(slowDown.nextState.device).toBe("mouse");

    const slowUp = resolveWheelAction(
      sample({
        deltaX: 0,
        deltaY: -3.6365855035654957,
        wheelDeltaY: 109,
        devicePixelRatio: dpr,
        timeStamp: 400,
      }),
      slowDown.nextState,
    );

    expect(slowUp.action).toEqual({
      kind: "zoom",
      deltaY: -32,
      deltaMode: 0,
      pinch: false,
    });

    const accelStandalone = resolveWheelAction(
      sample({
        deltaX: 0,
        deltaY: 54.20920514606985,
        wheelDeltaY: -109,
        devicePixelRatio: dpr,
        timeStamp: 800,
      }),
      createWheelGestureState(),
    );

    expect(accelStandalone.action).toEqual({
      kind: "zoom",
      deltaY: 54.20920514606985,
      deltaMode: 0,
      pinch: false,
    });

    const fastStandalone = resolveWheelAction(
      sample({
        deltaX: 0,
        deltaY: -252.61895759281336,
        wheelDeltaY: 654,
        devicePixelRatio: dpr,
        timeStamp: 1200,
      }),
      createWheelGestureState(),
    );

    expect(fastStandalone.action).toEqual({
      kind: "zoom",
      deltaY: -252.61895759281336,
      deltaMode: 0,
      pinch: false,
    });

    const zoom90 = resolveWheelAction(
      sample({
        deltaX: 0,
        deltaY: 4.444715711805556,
        wheelDeltaY: -133,
        devicePixelRatio: 1.8,
        timeStamp: 1600,
      }),
      createWheelGestureState(),
    );

    expect(zoom90.action).toEqual({
      kind: "zoom",
      deltaY: 32,
      deltaMode: 0,
      pinch: false,
    });

    const zoom150 = resolveWheelAction(
      sample({
        deltaX: 0,
        deltaY: 37.5,
        wheelDeltaY: -80,
        devicePixelRatio: 3,
        timeStamp: 2000,
      }),
      createWheelGestureState(),
    );

    expect(zoom150.action).toEqual({
      kind: "zoom",
      deltaY: 37.5,
      deltaMode: 0,
      pinch: false,
    });
  });

  it("reads legacy wheelDeltaX/Y safely and applies pixel fallback without legacy fields", () => {
    expect(readLegacyWheelDeltas({ wheelDeltaX: -30, wheelDeltaY: 180 })).toEqual({
      wheelDeltaX: -30,
      wheelDeltaY: 180,
    });
    expect(readLegacyWheelDeltas({ wheelDeltaX: Number.NaN, wheelDeltaY: Infinity })).toEqual({
      wheelDeltaX: undefined,
      wheelDeltaY: undefined,
    });
    expect(classifyWheelDevice(sample({ deltaY: -48 }))).toBe("mouse");
    expect(classifyWheelDevice(sample({ deltaY: -47 }))).toBe("trackpad");
  });
});
