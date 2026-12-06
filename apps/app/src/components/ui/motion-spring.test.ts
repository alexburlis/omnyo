import { describe, expect, it } from "vitest";
import {
  MOTION_SPRING,
  projectGestureMomentum,
  springEasing,
  springPositionAt,
} from "@omnyo/shared-ui/motion";

function easingStops(easing: string): number[] {
  return (/^linear\((.*)\)$/.exec(easing)?.[1] ?? "")
    .split(",")
    .map((stop) => Number.parseFloat(stop));
}

describe("drawer spring", () => {
  const spring = MOTION_SPRING.drawer;

  it("starts at rest and settles within half a percent by its duration", () => {
    expect(springPositionAt(spring, 0)).toBe(0);
    expect(
      Math.abs(1 - springPositionAt(spring, spring.durationMs / 1000)),
    ).toBeLessThan(0.005);
  });

  it("barely overshoots from rest", () => {
    const peak = Math.max(...easingStops(springEasing(spring)));

    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThan(1.01);
  });

  it("carries a flick's velocity into the first frames and lands exactly", () => {
    const resting = easingStops(springEasing(spring));
    const flicked = easingStops(springEasing(spring, 8));

    expect(flicked[0]).toBe(0);
    expect(flicked.at(-1)).toBe(1);
    expect(flicked[2]).toBeGreaterThan((resting[2] ?? 0) * 2);
  });

  it("projects a release like a scroll view decelerating at 0.998", () => {
    expect(projectGestureMomentum(1000)).toBeCloseTo(499, 0);
    expect(projectGestureMomentum(-450)).toBeCloseTo(-224.55, 1);
  });
});
