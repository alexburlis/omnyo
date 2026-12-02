import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BoardCanvas, type BoardCommands } from "../components/board";
import type { Board } from "../contract";
import { gridBackground } from "../lib/grid";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps the painted grid registered to the board while zooming and panning", () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );

  const board: Board = {
    threadId: "grid",
    revision: 1,
    seenRevision: 0,
    sections: [],
    nodes: [],
    edges: [],
  };

  let commands: BoardCommands | undefined;

  const { container } = render(
    <BoardCanvas
      board={board}
      baseline={0}
      workspace={{ hostId: null, environmentId: null }}
      actions={{ choose: async () => {} }}
      selected={null}
      onSelect={() => {}}
      onMove={() => {}}
      onCommands={(value) => {
        commands = value;
      }}
    />,
  );

  const surface = container.querySelector<HTMLElement>(".cnv-board");
  const grid = surface?.querySelector<HTMLElement>(".cnv-grid");

  if (!surface || !grid || !commands) throw new Error("Missing board controls");
  const controls = commands;

  const parseTranslate3d = (transform: string) => {
    const match = /translate3d\(([-\d.e+]+)px,\s*([-\d.e+]+)px/.exec(transform);

    return { x: Number(match?.[1] ?? NaN), y: Number(match?.[2] ?? NaN) };
  };

  for (const zoom of [0.1, 0.5, 1, 2, 2.5]) {
    act(() => controls.restore({ x: 13, y: -27, zoom }));
    const pitches = grid.style.backgroundSize.split(",").map(parseFloat);

    const positions = grid.style.backgroundPosition
      .split(",")
      .map((value) => value.trim().split(" ").map(parseFloat));

    const strengths = [...grid.style.backgroundImage.matchAll(/([\d.]+)%, transparent/g)].map(
      (match) => Number(match[1]),
    );

    const tx = parseTranslate3d(grid.style.transform);

    expect(strengths.length).toBeGreaterThan(1);
    expect(strengths.reduce((sum, value) => sum + value, 0)).toBeCloseTo(14, 5);

    for (const [index, strength] of strengths.entries()) {
      const pitch = pitches[index] ?? NaN;

      const modX =
        ((((positions[index]?.[0] ?? NaN) + tx.x + pitch / 2 - 13) % pitch) + pitch) % pitch;

      const modY =
        ((((positions[index]?.[1] ?? NaN) + tx.y + pitch / 2 + 27) % pitch) + pitch) % pitch;

      expect(Math.min(modX, pitch - modX)).toBeCloseTo(0, 4);
      expect(Math.min(modY, pitch - modY)).toBeCloseTo(0, 4);

      if (strength > 0) {
        expect(pitch).toBeGreaterThanOrEqual(12);
        expect(pitch).toBeLessThanOrEqual(48);
      }
    }

    expect(grid.style.backgroundImage).not.toContain("calc(");
    expect(surface.style.getPropertyValue("--cnv-zoom")).toBe(String(zoom));
  }

  act(() => controls.restore({ x: -80, y: 120, zoom: 2 }));
  const pitches = grid.style.backgroundSize.split(",").map(parseFloat);

  const positions = grid.style.backgroundPosition
    .split(",")
    .map((value) => value.trim().split(" ").map(parseFloat));

  const tx = parseTranslate3d(grid.style.transform);

  for (const [index, pitch] of pitches.entries()) {
    const modX =
      ((((positions[index]?.[0] ?? NaN) + tx.x + pitch / 2 + 80) % pitch) + pitch) % pitch;

    const modY =
      ((((positions[index]?.[1] ?? NaN) + tx.y + pitch / 2 - 120) % pitch) + pitch) % pitch;

    expect(Math.min(modX, pitch - modX)).toBeCloseTo(0, 4);
    expect(Math.min(modY, pitch - modY)).toBeCloseTo(0, 4);
  }
});

it("fades between grid levels continuously without crowding the viewport", () => {
  const strengths = (zoom: number) =>
    [
      ...String(gridBackground({ x: 0, y: 0, zoom }).backgroundImage).matchAll(
        /([\d.]+)%, transparent/g,
      ),
    ].map((match) => Number(match[1]));

  for (const boundary of [24 / 176, 24 / 88, 24 / 44, 24 / 22, 24 / 11]) {
    const before = strengths(boundary - 0.000001);
    const after = strengths(boundary + 0.000001);

    for (const [index, value] of before.entries()) {
      expect(value).toBeCloseTo(after[index] ?? NaN, 5);
    }
  }

  for (let sample = 0; sample <= 100; sample++) {
    const zoom = 0.1 * 25 ** (sample / 100);
    const style = gridBackground({ x: 0, y: 0, zoom });
    const pitches = String(style.backgroundSize).split(",").map(parseFloat);
    const opacity = strengths(zoom);
    const visible = pitches.filter((_, index) => (opacity[index] ?? 0) > 0);
    expect(visible.length).toBeGreaterThanOrEqual(1);
    expect(visible.length).toBeLessThanOrEqual(2);
    expect(Math.min(...visible)).toBeGreaterThanOrEqual(12);
    expect(Math.max(...visible)).toBeLessThanOrEqual(48);
    expect(strengths(zoom).reduce((sum, strength) => sum + strength, 0)).toBeCloseTo(14, 5);
  }
});
