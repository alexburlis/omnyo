// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installControlledResizeObserver } from "@/test/mocks/browser-apis";
import {
  createMeasuredWidthSource,
  useMeasuredWidthSource,
  useMeasuredWidthValue,
} from "./measured-width-source";

function WidthProbe({
  enabled,
  resolveTarget,
  onSource,
}: {
  enabled: boolean;
  resolveTarget?: (node: HTMLElement) => Element | null;
  onSource?: (width: number | undefined) => void;
}) {
  const { measureRef, source } = useMeasuredWidthSource({
    enabled,
    resolveTarget,
  });

  const width = useMeasuredWidthValue(source);
  onSource?.(width);

  return <div ref={measureRef} data-testid="width-probe" data-width={width} />;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("createMeasuredWidthSource", () => {
  it("compares values with Object.is and safely handles listener unsubscribes while notifying", () => {
    const source = createMeasuredWidthSource();
    expect(source.write(undefined)).toBe(false);
    expect(source.write(120)).toBe(true);
    expect(source.write(120)).toBe(false);
    expect(source.write(undefined)).toBe(true);

    const calls: string[] = [];
    let unsubscribeSecond: (() => void) | null = null;

    source.subscribe(() => {
      calls.push("first");
      unsubscribeSecond?.();
    });

    unsubscribeSecond = source.subscribe(() => {
      calls.push("second");
    });

    source.write(200);
    expect(calls).toEqual(["first", "second"]);

    calls.length = 0;
    source.write(240);
    expect(calls).toEqual(["first"]);
  });
});

describe("useMeasuredWidthSource", () => {
  it("clears width to undefined when disabled or target becomes null, and ignores non-positive/NaN ResizeObserver entries", () => {
    const observer = installControlledResizeObserver();
    const widths: Array<number | undefined> = [];

    const view = render(
      <WidthProbe enabled onSource={(width) => widths.push(width)} />,
    );

    act(() => {
      observer.trigger(
        Array.from(observer.observed, (target) => ({
          target,
          contentRect: new DOMRect(0, 0, 250.9, 20),
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        })),
      );
    });

    expect(widths.at(-1)).toBe(250);

    act(() => {
      observer.triggerObserved();
      observer.trigger(
        Array.from(observer.observed, (target) => ({
          target,
          contentRect: new DOMRect(0, 0, 0, 20),
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        })),
      );
      observer.trigger(
        Array.from(observer.observed, (target) => ({
          target,
          contentRect: new DOMRect(0, 0, Number.NaN, 20),
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        })),
      );
    });

    expect(widths.at(-1)).toBe(250);

    view.rerender(
      <WidthProbe enabled={false} onSource={(width) => widths.push(width)} />,
    );

    expect(widths.at(-1)).toBeUndefined();

    view.rerender(
      <WidthProbe
        enabled
        resolveTarget={() => null}
        onSource={(width) => widths.push(width)}
      />,
    );

    expect(widths.at(-1)).toBeUndefined();
  });
});
