// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useCallback } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CompactScrollTitle } from "./CompactScrollTitle";

const scroll = vi.hoisted(() => ({
  element: null as HTMLElement | null,
  atBottom: false,
}));

vi.mock("@/components/ui/bottom-anchored-scroll-body.js", () => ({
  useBottomAnchoredScroll: () => ({
    getScrollElement: () => scroll.element,
    isAtBottom: scroll.atBottom,
  }),
}));

function Harness({
  resetKey = "thr_1",
  enabled = true,
  title = "Atlas map shortcuts",
}: {
  resetKey?: string;
  enabled?: boolean;
  title?: string;
}) {
  const attach = useCallback((node: HTMLDivElement | null) => {
    scroll.element = node;

    if (!node) return;
    Object.defineProperties(node, {
      clientHeight: { configurable: true, value: 600 },
      scrollHeight: { configurable: true, value: 1800 },
      scrollTop: { configurable: true, value: 700, writable: true },
      getClientRects: {
        configurable: true,
        value: () => [new DOMRect(0, 0, 390, 600)],
      },
    });
  }, []);

  return (
    <div data-bottom-anchored-scroll="">
      <div data-page-scroll-viewport="" ref={attach} />
      <CompactScrollTitle
        enabled={enabled}
        resetKey={resetKey}
        accessibleTitle={title}
        title={title}
      />
    </div>
  );
}

let now = 1000;

beforeEach(() => {
  now = 1000;
  scroll.atBottom = false;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  document.body.removeAttribute("data-software-keyboard");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function titleRoot() {
  return document.querySelector<HTMLElement>("[data-compact-scroll-title]");
}

function flickUp(element: HTMLElement) {
  fireEvent.touchStart(element);
  now += 20;
  element.scrollTop -= 40;
  fireEvent.scroll(element);
  now += 20;
  element.scrollTop -= 60;
  fireEvent.scroll(element);
}

describe("CompactScrollTitle", () => {
  it("stays hidden initially and reveals on an upward flick", () => {
    render(<Harness />);
    expect(titleRoot()?.dataset.state).toBe("closed");

    flickUp(scroll.element!);
    expect(titleRoot()?.dataset.state).toBe("open");
    expect(titleRoot()?.hasAttribute("aria-hidden")).toBe(false);
  });

  it("hides when scrolling back down, switching threads, or opening the keyboard", async () => {
    const { rerender } = render(<Harness resetKey="thr_1" />);
    const element = scroll.element!;
    flickUp(element);
    expect(titleRoot()?.dataset.state).toBe("open");

    now += 30;
    element.scrollTop += 40;
    fireEvent.scroll(element);
    expect(titleRoot()?.dataset.state).toBe("closed");

    flickUp(element);
    expect(titleRoot()?.dataset.state).toBe("open");

    rerender(<Harness resetKey="thr_2" />);
    expect(titleRoot()?.dataset.state).toBe("closed");

    flickUp(element);
    expect(titleRoot()?.dataset.state).toBe("open");

    act(() => {
      document.body.setAttribute("data-software-keyboard", "composer");
    });
    await waitFor(() => {
      expect(titleRoot()?.dataset.state).toBe("closed");
    });
  });

  it("renders no header landmark and scrolls to top when tapped", () => {
    const { container } = render(<Harness />);
    expect(container.querySelector("header")).toBeNull();

    const element = scroll.element!;
    element.scrollTo = vi.fn();
    flickUp(element);

    fireEvent.click(
      screen.getByRole("button", {
        name: "Scroll to top: Atlas map shortcuts",
      }),
    );
    expect(titleRoot()?.dataset.state).toBe("closed");
    expect(element.scrollTo).toHaveBeenCalledWith({
      top: 0,
      behavior: expect.stringMatching(/^(smooth|instant)$/),
    });
  });

  it("ignores upward scrolls without user intent", () => {
    render(<Harness />);
    const element = scroll.element!;
    now += 50;
    element.scrollTop = 500;
    fireEvent.scroll(element);
    expect(titleRoot()?.dataset.state).toBe("closed");
  });
});
