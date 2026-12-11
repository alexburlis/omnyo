import { z } from "zod";

export type WheelDevice = "mouse" | "trackpad";

export type WheelAction =
  | { kind: "zoom"; deltaY: number; deltaMode: number; pinch: boolean }
  | { kind: "pan"; deltaX: number; deltaY: number; deltaMode: number; horizontal: boolean };

export interface WheelInputSample {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  wheelDeltaX?: number;
  wheelDeltaY?: number;
  timeStamp: number;
}

export interface WheelGestureState {
  device: WheelDevice | null;
  lastTimeStamp: number;
}

export interface WheelActionResolution {
  action: WheelAction;
  nextState: WheelGestureState;
}

const finiteWheelDelta = z.number().finite().optional().catch(undefined);

const legacyWheelDeltasSchema = z.object({
  wheelDeltaX: finiteWheelDelta,
  wheelDeltaY: finiteWheelDelta,
});

export type LegacyWheelDeltas = z.infer<typeof legacyWheelDeltasSchema>;

const GESTURE_GAP_MS = 160;

const MIN_MACOS_MOUSE_DELTA = 32;

export function createWheelGestureState(): WheelGestureState {
  return { device: null, lastTimeStamp: Number.NEGATIVE_INFINITY };
}

export function readLegacyWheelDeltas(
  event: WheelEvent | { wheelDeltaX?: unknown; wheelDeltaY?: unknown },
): LegacyWheelDeltas {
  const parsed = legacyWheelDeltasSchema.safeParse(event);

  return parsed.success ? parsed.data : {};
}

export function isCoreGraphicsMouseFraction(deltaY: number): boolean {
  const abs = Math.abs(deltaY);
  const rounded = Math.round(abs);
  const frac = Math.abs(abs - rounded);

  return rounded !== 0 && frac > 1e-6 && frac < 0.02;
}

export function classifyWheelDevice(sample: WheelInputSample): WheelDevice {
  if (sample.deltaMode !== 0) return "mouse";

  if (sample.deltaX !== 0) return "trackpad";

  if (isCoreGraphicsMouseFraction(sample.deltaY)) return "mouse";

  const wheelDeltaY = sample.wheelDeltaY;

  if (wheelDeltaY !== undefined && Number.isFinite(wheelDeltaY) && wheelDeltaY !== 0) {
    const absWheel = Math.abs(wheelDeltaY);

    if (absWheel >= 120 && absWheel % 120 === 0) return "mouse";

    return "trackpad";
  }

  if (Math.abs(sample.deltaY) >= 48) return "mouse";

  return "trackpad";
}

export function resolveWheelAction(
  sample: WheelInputSample,
  state: WheelGestureState,
): WheelActionResolution {
  if (sample.shiftKey) {
    return {
      action: {
        kind: "pan",
        deltaX: sample.deltaX,
        deltaY: sample.deltaY,
        deltaMode: sample.deltaMode,
        horizontal: true,
      },
      nextState: { device: state.device, lastTimeStamp: sample.timeStamp },
    };
  }

  if ((sample.ctrlKey || sample.metaKey) && sample.deltaY !== 0) {
    return {
      action: {
        kind: "zoom",
        deltaY: sample.deltaY,
        deltaMode: sample.deltaMode,
        pinch: sample.ctrlKey,
      },
      nextState: { device: state.device, lastTimeStamp: sample.timeStamp },
    };
  }

  if (sample.deltaY === 0) {
    return {
      action: {
        kind: "pan",
        deltaX: sample.deltaX,
        deltaY: 0,
        deltaMode: sample.deltaMode,
        horizontal: false,
      },
      nextState: {
        device: sample.deltaX !== 0 && sample.deltaMode === 0 ? "trackpad" : state.device,
        lastTimeStamp: sample.timeStamp,
      },
    };
  }

  const expired =
    sample.timeStamp < state.lastTimeStamp ||
    sample.timeStamp - state.lastTimeStamp > GESTURE_GAP_MS;

  const device: WheelDevice =
    state.device === null || expired
      ? classifyWheelDevice(sample)
      : state.device === "mouse" && sample.deltaMode === 0 && sample.deltaX !== 0
        ? "trackpad"
        : state.device === "trackpad" && sample.deltaMode !== 0
          ? "mouse"
          : state.device;

  if (device === "trackpad") {
    return {
      action: {
        kind: "pan",
        deltaX: sample.deltaX,
        deltaY: sample.deltaY,
        deltaMode: sample.deltaMode,
        horizontal: false,
      },
      nextState: { device, lastTimeStamp: sample.timeStamp },
    };
  }

  const effectiveDeltaY =
    sample.deltaMode === 0 &&
    isCoreGraphicsMouseFraction(sample.deltaY) &&
    Math.abs(sample.deltaY) < MIN_MACOS_MOUSE_DELTA
      ? Math.sign(sample.deltaY) * MIN_MACOS_MOUSE_DELTA
      : sample.deltaY;

  return {
    action: {
      kind: "zoom",
      deltaY: effectiveDeltaY,
      deltaMode: sample.deltaMode,
      pinch: false,
    },
    nextState: { device, lastTimeStamp: sample.timeStamp },
  };
}
