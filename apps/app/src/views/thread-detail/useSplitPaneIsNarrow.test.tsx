// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { Profiler, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installControlledResizeObserver } from "@/test/mocks/browser-apis";
import { useSplitPaneIsNarrow } from "./useSplitPaneIsNarrow";

function Probe({
  enabled,
  maxWidth = 560,
  attachHeader = true,
}: {
  enabled: boolean;
  maxWidth?: number;
  attachHeader?: boolean;
}) {
  const headerRef = useRef<HTMLElement>(null);
  const isNarrow = useSplitPaneIsNarrow(headerRef, enabled, maxWidth);

  return (
    <div data-split-pane-id="pane-1">
      {attachHeader ? (
        <header ref={headerRef} data-testid="probe-header">
          {isNarrow ? "narrow" : "wide"}
        </header>
      ) : (
        <span data-testid="probe-no-header">
          {isNarrow ? "narrow" : "wide"}
        </span>
      )}
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("useSplitPaneIsNarrow", () => {
  it("observes header directly and reads ResizeObserver entry widths without per-frame getBoundingClientRect", () => {
    const observer = installControlledResizeObserver();

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 360, 40));

    const onCommit = vi.fn();

    render(
      <Profiler id="narrow-probe" onRender={onCommit}>
        <Probe enabled />
      </Profiler>,
    );

    const header = screen.getByTestId("probe-header");
    expect(Array.from(observer.observed)).toEqual([header]);
    expect(rectSpy).toHaveBeenCalledTimes(0);

    act(() => {
      observer.trigger([
        {
          target: header,
          contentRect: new DOMRect(0, 0, 360, 40),
          borderBoxSize: [{ inlineSize: 360, blockSize: 40 }],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        },
      ]);
    });

    expect(header.textContent).toBe("narrow");
    expect(rectSpy).toHaveBeenCalledTimes(0);

    const commitsAfterMount = onCommit.mock.calls.length;

    act(() => {
      observer.trigger([
        {
          target: header,
          contentRect: new DOMRect(0, 0, 420, 40),
          borderBoxSize: [{ inlineSize: 420, blockSize: 40 }],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        },
      ]);
    });

    expect(rectSpy).toHaveBeenCalledTimes(0);
    expect(onCommit).toHaveBeenCalledTimes(commitsAfterMount);

    act(() => {
      observer.trigger([
        {
          target: header,
          contentRect: new DOMRect(0, 0, 620, 40),
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        },
      ]);
    });

    expect(rectSpy).toHaveBeenCalledTimes(0);
    expect(header.textContent).toBe("wide");
  });

  it("resets narrow state when disabled so re-enabling does not stick true", () => {
    const observer = installControlledResizeObserver();

    const view = render(<Probe enabled />);
    const header = screen.getByTestId("probe-header");
    act(() => {
      observer.trigger([
        {
          target: header,
          contentRect: new DOMRect(0, 0, 360, 40),
          borderBoxSize: [{ inlineSize: 360, blockSize: 40 }],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        },
      ]);
    });
    expect(header.textContent).toBe("narrow");

    view.rerender(<Probe enabled={false} />);
    expect(header.textContent).toBe("wide");

    view.rerender(<Probe enabled />);
    act(() => {
      observer.trigger([
        {
          target: header,
          contentRect: new DOMRect(0, 0, 0, 40),
          borderBoxSize: [{ inlineSize: 0, blockSize: 40 }],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        },
      ]);
    });
    expect(header.textContent).toBe("wide");
  });

  it("guards missing header element and missing ResizeObserver", () => {
    vi.stubGlobal("ResizeObserver", undefined);

    const view = render(<Probe enabled attachHeader={false} />);
    expect(screen.getByTestId("probe-no-header").textContent).toBe("wide");

    view.rerender(<Probe enabled attachHeader />);
    expect(screen.getByTestId("probe-header").textContent).toBe("wide");
  });
});
