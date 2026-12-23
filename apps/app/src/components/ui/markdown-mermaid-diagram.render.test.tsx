// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ThreadInitialLoad,
  useThreadInitialLoadPending,
} from "@/components/thread/ThreadInitialLoad";
import {
  BottomAnchorActionsContext,
  type BottomAnchorActionsContextValue,
} from "./bottom-anchored-scroll-body.js";
import { MarkdownMermaidDiagram } from "./markdown-mermaid-diagram";
import {
  buildMermaidRenderCacheKey,
  clearMermaidRenderCache,
  getMermaidRenderCacheSize,
  MERMAID_RENDER_CACHE_LIMIT,
  MERMAID_SOURCE_RENDER_DEBOUNCE_MS,
  clearMermaidHeightMemoryForTest,
  readMermaidRenderCache,
  rememberMermaidDiagramHeight,
  storeMermaidRenderCache,
} from "./markdown-mermaid-render-cache";

const mermaidRender = vi.hoisted(() =>
  vi.fn(async (id: string, source: string) => ({
    svg: `<svg id="${id}" data-source="${source}"></svg>`,
    bindFunctions: undefined,
  })),
);

vi.mock("./markdown-mermaid-loader.js", () => ({
  loadMermaid: async () => ({
    initialize: () => undefined,
    render: mermaidRender,
  }),
}));

type ObserverCallback = (
  entries: { isIntersecting: boolean; target: Element }[],
) => void;

const observers: {
  callback: ObserverCallback;
  targets: Set<Element>;
  disconnected: boolean;
}[] = [];

class FakeIntersectionObserver {
  private readonly record: (typeof observers)[number];
  constructor(callback: ObserverCallback) {
    this.record = { callback, targets: new Set(), disconnected: false };
    observers.push(this.record);
  }
  observe(target: Element) {
    this.record.targets.add(target);
  }
  unobserve(target: Element) {
    this.record.targets.delete(target);
  }
  disconnect() {
    this.record.disconnected = true;
    this.record.targets.clear();
  }
  takeRecords() {
    return [];
  }
}

function enterViewport(target: Element) {
  for (const observer of observers) {
    if (observer.targets.has(target)) {
      observer.callback([{ isIntersecting: true, target }]);
    }
  }
}

function diagramContainer(container: HTMLElement): Element {
  const element = container.firstElementChild;

  if (element === null) {
    throw new Error("diagram container did not render");
  }

  return element;
}

async function flushRenders() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
  observers.length = 0;
  mermaidRender.mockClear();
  clearMermaidRenderCache();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("MarkdownMermaidDiagram render gating", () => {
  it("does not render until the diagram nears the viewport and shares one observer across diagrams", async () => {
    const first = render(
      <MarkdownMermaidDiagram
        preferredTheme="light"
        source="graph TD; A-->B"
      />,
    );

    const second = render(
      <MarkdownMermaidDiagram
        preferredTheme="light"
        source="graph TD; C-->D"
      />,
    );

    await flushRenders();
    expect(mermaidRender).not.toHaveBeenCalled();
    expect(observers.filter((observer) => !observer.disconnected)).toHaveLength(
      1,
    );

    act(() => {
      enterViewport(diagramContainer(first.container));
    });
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(1);
    expect(mermaidRender.mock.calls[0]?.[1]).toBe("graph TD; A-->B");
    expect(
      first.container.querySelector('svg[data-source="graph TD; A-->B"]'),
    ).not.toBeNull();
    expect(second.container.querySelector("svg[data-source]")).toBeNull();
  });

  it("debounces streaming source updates and keeps the previous diagram on screen meanwhile", async () => {
    const view = render(
      <MarkdownMermaidDiagram preferredTheme="light" source="graph TD; A" />,
    );

    act(() => {
      enterViewport(diagramContainer(view.container));
    });
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(1);

    view.rerender(
      <MarkdownMermaidDiagram preferredTheme="light" source="graph TD; A-->" />,
    );
    await flushRenders();
    await act(async () => {
      vi.advanceTimersByTime(MERMAID_SOURCE_RENDER_DEBOUNCE_MS - 50);
    });
    view.rerender(
      <MarkdownMermaidDiagram
        preferredTheme="light"
        source="graph TD; A-->B"
      />,
    );
    await flushRenders();
    await act(async () => {
      vi.advanceTimersByTime(MERMAID_SOURCE_RENDER_DEBOUNCE_MS - 50);
    });
    expect(mermaidRender).toHaveBeenCalledTimes(1);
    expect(
      view.container.querySelector('svg[data-source="graph TD; A"]'),
    ).not.toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(2);
    expect(mermaidRender.mock.calls[1]?.[1]).toBe("graph TD; A-->B");
    expect(
      view.container.querySelector('svg[data-source="graph TD; A-->B"]'),
    ).not.toBeNull();
  });

  it("does not let Mermaid remove the displayed SVG while rendering an update", async () => {
    const view = render(
      <MarkdownMermaidDiagram preferredTheme="light" source="graph TD; A" />,
    );

    act(() => {
      enterViewport(diagramContainer(view.container));
    });
    await flushRenders();
    const previousSvg = view.container.querySelector("svg[data-source]");
    expect(previousSvg).not.toBeNull();

    let finishRender: (() => void) | undefined;
    mermaidRender.mockImplementationOnce((id, source) => {
      document.getElementById(id)?.remove();

      return new Promise((resolve) => {
        finishRender = () =>
          resolve({
            svg: `<svg id="${id}" data-source="${source}"></svg>`,
            bindFunctions: undefined,
          });
      });
    });
    view.rerender(
      <MarkdownMermaidDiagram
        preferredTheme="light"
        source="graph TD; A-->B"
      />,
    );
    await act(async () => {
      vi.advanceTimersByTime(MERMAID_SOURCE_RENDER_DEBOUNCE_MS);
    });
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(2);
    expect(view.container.querySelector("svg[data-source]")?.outerHTML).toBe(
      previousSvg?.outerHTML,
    );

    await act(async () => finishRender?.());
    await flushRenders();
    expect(
      view.container.querySelector('svg[data-source="graph TD; A-->B"]'),
    ).not.toBeNull();
  });

  it("keeps the last successful diagram when a streaming source update cannot render", async () => {
    const view = render(
      <MarkdownMermaidDiagram preferredTheme="light" source="graph TD; A" />,
    );

    act(() => {
      enterViewport(diagramContainer(view.container));
    });
    await flushRenders();
    const previousSvg = view.container.querySelector("svg[data-source]");
    expect(previousSvg).not.toBeNull();

    mermaidRender.mockRejectedValueOnce(new Error("Incomplete Mermaid input"));
    view.rerender(
      <MarkdownMermaidDiagram preferredTheme="light" source="graph TD; A-->" />,
    );
    await act(async () => {
      vi.advanceTimersByTime(MERMAID_SOURCE_RENDER_DEBOUNCE_MS);
    });
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(2);
    expect(view.container.querySelector("svg[data-source]")?.outerHTML).toBe(
      previousSvg?.outerHTML,
    );

    view.rerender(
      <MarkdownMermaidDiagram
        preferredTheme="light"
        source="graph TD; A-->B"
      />,
    );
    await act(async () => {
      vi.advanceTimersByTime(MERMAID_SOURCE_RENDER_DEBOUNCE_MS);
    });
    await flushRenders();
    expect(
      view.container.querySelector('svg[data-source="graph TD; A-->B"]'),
    ).not.toBeNull();
  });

  it("shows source when no diagram has rendered successfully and recovers on valid input", async () => {
    mermaidRender.mockRejectedValueOnce(new Error("Incomplete Mermaid input"));

    const view = render(
      <MarkdownMermaidDiagram preferredTheme="light" source="graph TD; A[" />,
    );

    act(() => {
      enterViewport(diagramContainer(view.container));
    });
    await flushRenders();
    expect(view.container.querySelector("code")?.textContent).toBe(
      "graph TD; A[",
    );
    expect(view.queryByText("Rendering diagram...")).toBeNull();

    view.rerender(
      <MarkdownMermaidDiagram
        preferredTheme="light"
        source="graph TD; A[Start]"
      />,
    );
    await act(async () => {
      vi.advanceTimersByTime(MERMAID_SOURCE_RENDER_DEBOUNCE_MS);
    });
    await flushRenders();
    expect(view.container.querySelector("svg[data-source]")).not.toBeNull();
    expect(view.container.querySelector("code")).toBeNull();
  });

  it.each(["resolve", "reject"] as const)(
    "ignores a superseded render that later %ss",
    async (outcome) => {
      const view = render(
        <MarkdownMermaidDiagram preferredTheme="light" source="graph TD; A" />,
      );

      act(() => {
        enterViewport(diagramContainer(view.container));
      });
      await flushRenders();

      let finishRender: (() => void) | undefined;
      mermaidRender.mockImplementationOnce(
        (id, source) =>
          new Promise((resolve, reject) => {
            finishRender = () => {
              if (outcome === "reject") {
                reject(new Error("Superseded render"));
              } else {
                resolve({
                  svg: `<svg id="${id}" data-source="${source}"></svg>`,
                  bindFunctions: undefined,
                });
              }
            };
          }),
      );
      view.rerender(
        <MarkdownMermaidDiagram
          preferredTheme="light"
          source="graph TD; A-->B"
        />,
      );
      await act(async () => {
        vi.advanceTimersByTime(MERMAID_SOURCE_RENDER_DEBOUNCE_MS);
      });
      await flushRenders();
      view.rerender(
        <MarkdownMermaidDiagram
          preferredTheme="light"
          source="graph TD; A-->B-->C"
        />,
      );
      await act(async () => {
        vi.advanceTimersByTime(MERMAID_SOURCE_RENDER_DEBOUNCE_MS);
      });
      await flushRenders();

      const currentSvg = view.container.querySelector(
        'svg[data-source="graph TD; A-->B-->C"]',
      );

      expect(currentSvg).not.toBeNull();
      await act(async () => finishRender?.());
      await flushRenders();
      expect(view.container.querySelector("svg[data-source]")).toBe(currentSvg);
    },
  );

  it("serves a remounted diagram from the render cache without calling mermaid again", async () => {
    const view = render(
      <MarkdownMermaidDiagram preferredTheme="dark" source="graph TD; X-->Y" />,
    );

    act(() => {
      enterViewport(diagramContainer(view.container));
    });
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(1);
    view.unmount();

    const remounted = render(
      <MarkdownMermaidDiagram preferredTheme="dark" source="graph TD; X-->Y" />,
    );

    expect(
      remounted.container.querySelector('svg[data-source="graph TD; X-->Y"]'),
    ).not.toBeNull();
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(1);

    remounted.rerender(
      <MarkdownMermaidDiagram
        preferredTheme="light"
        source="graph TD; X-->Y"
      />,
    );
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(2);
  });
});

describe("mermaid render cache", () => {
  it("evicts the least recently used entry past the limit", () => {
    const diagram = { svg: "<svg></svg>", bindFunctions: undefined };

    const keyFor = (index: number) =>
      buildMermaidRenderCacheKey({
        appThemeEpoch: 0,
        preferredTheme: "light",
        source: `graph ${index}`,
      });

    for (let index = 0; index < MERMAID_RENDER_CACHE_LIMIT; index += 1) {
      storeMermaidRenderCache(keyFor(index), diagram);
    }

    expect(readMermaidRenderCache(keyFor(0))).toBe(diagram);
    storeMermaidRenderCache(keyFor(MERMAID_RENDER_CACHE_LIMIT), diagram);
    expect(getMermaidRenderCacheSize()).toBe(MERMAID_RENDER_CACHE_LIMIT);
    expect(readMermaidRenderCache(keyFor(0))).toBe(diagram);
    expect(readMermaidRenderCache(keyFor(1))).toBeNull();
  });
});

describe("MarkdownMermaidDiagram initial load coordination", () => {
  afterEach(() => {
    clearMermaidHeightMemoryForTest();
    vi.restoreAllMocks();
  });

  function mockScrollGeometry({
    viewportHeight,
    contentBottom,
    diagramTop,
    diagramWidth = 600,
  }: {
    viewportHeight: number;
    contentBottom: number;
    diagramTop: number;
    diagramWidth?: number;
  }) {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.hasAttribute("data-page-scroll-viewport")
          ? viewportHeight
          : 0;
      },
    );
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this.hasAttribute("data-page-content-column")) {
          return new DOMRect(0, 0, diagramWidth, contentBottom);
        }

        if (this.className.includes("group/block")) {
          return new DOMRect(0, diagramTop, diagramWidth, 120);
        }

        return new DOMRect(0, 0, 0, 0);
      },
    );
  }

  it("holds ThreadInitialLoad until a cold near-bottom diagram renders and releases immediately", async () => {
    let finishRender: (() => void) | undefined;
    mermaidRender.mockImplementationOnce(
      (id, source) =>
        new Promise((resolve) => {
          finishRender = () =>
            resolve({
              svg: `<svg id="${id}" data-source="${source}"></svg>`,
              bindFunctions: undefined,
            });
        }),
    );
    mockScrollGeometry({
      viewportHeight: 600,
      contentBottom: 1000,
      diagramTop: 700,
    });

    const view = render(
      <ThreadInitialLoad threadId="thr_m1" fallback={<div>loading</div>}>
        <div data-page-scroll-viewport="">
          <div data-page-content-column="">
            <MarkdownMermaidDiagram
              preferredTheme="light"
              source="graph TD; M1-->M2"
            />
          </div>
        </div>
      </ThreadInitialLoad>,
    );

    const loadRoot = view.container.querySelector("[data-thread-initial-load]");
    expect(loadRoot?.getAttribute("aria-busy")).toBe("true");
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(1);

    await act(async () => finishRender?.());
    await flushRenders();
    expect(loadRoot?.getAttribute("aria-busy")).toBe("false");
  });

  it("releases the initial load hold at the 600ms safety cap when rendering stalls", async () => {
    mermaidRender.mockImplementationOnce(() => new Promise(() => {}));
    mockScrollGeometry({
      viewportHeight: 600,
      contentBottom: 1000,
      diagramTop: 700,
    });

    const view = render(
      <ThreadInitialLoad threadId="thr_m2" fallback={<div>loading</div>}>
        <div data-page-scroll-viewport="">
          <div data-page-content-column="">
            <MarkdownMermaidDiagram
              preferredTheme="light"
              source="graph TD; S1-->S2"
            />
          </div>
        </div>
      </ThreadInitialLoad>,
    );

    const loadRoot = view.container.querySelector("[data-thread-initial-load]");
    expect(loadRoot?.getAttribute("aria-busy")).toBe("true");

    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(loadRoot?.getAttribute("aria-busy")).toBe("false");
  });

  it("does not hold ThreadInitialLoad when height is remembered or diagram is far above viewport", async () => {
    mockScrollGeometry({
      viewportHeight: 600,
      contentBottom: 1000,
      diagramTop: 700,
    });
    rememberMermaidDiagramHeight("graph TD; R1-->R2", 600, 180);

    const remembered = render(
      <ThreadInitialLoad threadId="thr_m3" fallback={<div>loading</div>}>
        <div data-page-scroll-viewport="">
          <div data-page-content-column="">
            <MarkdownMermaidDiagram
              preferredTheme="light"
              source="graph TD; R1-->R2"
            />
          </div>
        </div>
      </ThreadInitialLoad>,
    );

    expect(
      remembered.container
        .querySelector("[data-thread-initial-load]")
        ?.getAttribute("aria-busy"),
    ).toBe("false");
    remembered.unmount();

    mockScrollGeometry({
      viewportHeight: 600,
      contentBottom: 2000,
      diagramTop: 100,
    });

    const farAbove = render(
      <ThreadInitialLoad threadId="thr_m4" fallback={<div>loading</div>}>
        <div data-page-scroll-viewport="">
          <div data-page-content-column="">
            <MarkdownMermaidDiagram
              preferredTheme="light"
              source="graph TD; F1-->F2"
            />
          </div>
        </div>
      </ThreadInitialLoad>,
    );

    expect(
      farAbove.container
        .querySelector("[data-thread-initial-load]")
        ?.getAttribute("aria-busy"),
    ).toBe("false");
  });

  it("holds after parent initial load pending clears and scrolls to bottom on release", async () => {
    let finishRender: (() => void) | undefined;
    mermaidRender.mockImplementationOnce(
      (id, source) =>
        new Promise((resolve) => {
          finishRender = () =>
            resolve({
              svg: `<svg id="${id}" data-source="${source}"></svg>`,
              bindFunctions: undefined,
            });
        }),
    );
    mockScrollGeometry({
      viewportHeight: 600,
      contentBottom: 1000,
      diagramTop: 700,
    });

    const scrollToBottom = vi.fn();

    const anchorValue = {
      getScrollElement: () => null,
      scrollToBottom,
      scrollElementIntoView: () => {},
      scrollElementIntoViewClampedToMaxScroll: () => {},
      holdContentPosition: () => {},
      getIsAtBottom: () => true,
    } satisfies BottomAnchorActionsContextValue & {
      getIsAtBottom: () => boolean;
    };

    function Harness({ pending }: { pending: boolean }) {
      useThreadInitialLoadPending(pending, true);

      return (
        <BottomAnchorActionsContext.Provider value={anchorValue}>
          <div data-page-scroll-viewport="">
            <div data-page-content-column="">
              {pending ? null : (
                <MarkdownMermaidDiagram
                  preferredTheme="light"
                  source="graph TD; P1-->P2"
                />
              )}
            </div>
          </div>
        </BottomAnchorActionsContext.Provider>
      );
    }

    const view = render(
      <ThreadInitialLoad threadId="thr_m5" fallback={<div>loading</div>}>
        <Harness pending />
      </ThreadInitialLoad>,
    );

    const loadRoot = view.container.querySelector("[data-thread-initial-load]");
    expect(loadRoot?.getAttribute("aria-busy")).toBe("true");

    view.rerender(
      <ThreadInitialLoad threadId="thr_m5" fallback={<div>loading</div>}>
        <Harness pending={false} />
      </ThreadInitialLoad>,
    );

    expect(loadRoot?.getAttribute("aria-busy")).toBe("true");
    await flushRenders();
    expect(mermaidRender).toHaveBeenCalledTimes(1);
    expect(scrollToBottom).not.toHaveBeenCalled();

    await act(async () => finishRender?.());
    await flushRenders();
    expect(scrollToBottom).toHaveBeenCalledTimes(1);
    expect(loadRoot?.getAttribute("aria-busy")).toBe("false");
  });
});
