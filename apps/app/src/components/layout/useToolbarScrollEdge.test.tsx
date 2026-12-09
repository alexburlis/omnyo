// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
} from "@testing-library/react";
import { Activity, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BottomAnchoredScrollBody } from "@/components/ui/bottom-anchored-scroll-body";
import {
  installControlledResizeObserver,
  stubMatchMedia,
} from "@/test/mocks/browser-apis";
import {
  notifyToolbarScrollEdge,
  useToolbarScrollEdge,
} from "./useToolbarScrollEdge";

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setup() {
  const root = document.createElement("div");
  const first = document.createElement("div");
  const second = document.createElement("div");
  first.dataset.toolbarScrollEdge = "";
  second.dataset.toolbarScrollEdge = "";
  root.append(first, second);
  document.body.append(root);

  const hook = renderHook(({ path }) => useToolbarScrollEdge(root, path), {
    initialProps: { path: "/first" },
  });

  return { root, first, second, ...hook };
}

describe("toolbar scroll edge", () => {
  it("uses one passive capturing listener and changes state only at the first and last scrolled viewport", () => {
    const listener = vi.spyOn(HTMLElement.prototype, "addEventListener");
    const { root, first, second, result } = setup();
    expect(
      listener.mock.calls.filter(
        ([type, , options]) =>
          type === "scroll" &&
          typeof options === "object" &&
          options?.capture === true &&
          options?.passive === true,
      ),
    ).toHaveLength(1);
    expect(
      listener.mock.calls.find(
        ([type, , options]) =>
          type === "scroll" &&
          typeof options === "object" &&
          options?.capture === true &&
          options?.passive === true,
      )?.[2],
    ).toEqual({ capture: true, passive: true });
    const toggle = vi.spyOn(root, "toggleAttribute");
    first.scrollTop = 10;
    fireEvent.scroll(first);
    expect(result.current).toBe(true);
    expect(root.hasAttribute("data-toolbar-scrolled")).toBe(true);
    first.scrollTop = 20;
    fireEvent.scroll(first);
    second.scrollTop = 30;
    fireEvent.scroll(second);
    expect(toggle).toHaveBeenCalledOnce();
    first.scrollTop = 0;
    fireEvent.scroll(first);
    expect(result.current).toBe(true);
    second.scrollTop = 0;
    fireEvent.scroll(second);
    expect(result.current).toBe(false);
    expect(toggle).toHaveBeenCalledTimes(2);
    listener.mockRestore();
  });
  it("ignores unrelated scrolling and clears old page state on navigation", () => {
    const { root, first, result, rerender } = setup();
    const input = document.createElement("textarea");
    root.append(input);
    input.scrollTop = 8;
    fireEvent.scroll(input);
    expect(result.current).toBe(false);
    first.scrollTop = 10;
    fireEvent.scroll(first);
    expect(result.current).toBe(true);
    rerender({ path: "/second" });
    expect(result.current).toBe(false);
    expect(root.hasAttribute("data-toolbar-scrolled")).toBe(false);
  });
  it("removes a detached scroller from the active set", async () => {
    const { first, result } = setup();
    first.scrollTop = 5;
    fireEvent.scroll(first);
    await act(async () => {
      first.remove();
    });
    expect(result.current).toBe(false);
  });
});

it("starts scrolled for an already positioned viewport and reads a lazy replacement", async () => {
  const root = document.createElement("div");
  const initial = document.createElement("div");
  initial.dataset.toolbarScrollEdge = "";
  initial.scrollTop = 20;
  root.append(initial);
  document.body.append(root);

  const { result, rerender } = renderHook(
    ({ path }) => useToolbarScrollEdge(root, path),
    { initialProps: { path: "/initial" } },
  );

  expect(result.current).toBe(true);
  rerender({ path: "/replacement" });
  expect(result.current).toBe(false);
  const next = document.createElement("div");
  next.dataset.toolbarScrollEdge = "";
  next.scrollTop = 30;
  await act(async () => {
    root.replaceChildren(next);
  });
  expect(result.current).toBe(true);
});

it("clears scrolled state when a kept viewport is hidden and restores it synchronously when shown again", () => {
  const root = document.createElement("div");
  const keptWrapper = document.createElement("div");
  const viewport = document.createElement("div");
  viewport.dataset.toolbarScrollEdge = "";
  viewport.scrollTop = 240;
  keptWrapper.append(viewport);
  root.append(keptWrapper);
  document.body.append(root);

  const { result, rerender } = renderHook(
    ({ path }) => useToolbarScrollEdge(root, path),
    { initialProps: { path: "/t/rich" } },
  );

  expect(result.current).toBe(true);
  expect(root.hasAttribute("data-toolbar-scrolled")).toBe(true);

  keptWrapper.style.setProperty("display", "none", "important");
  rerender({ path: "/" });
  expect(result.current).toBe(false);
  expect(root.hasAttribute("data-toolbar-scrolled")).toBe(false);

  keptWrapper.style.display = "";
  rerender({ path: "/t/rich" });
  expect(result.current).toBe(true);
  expect(root.hasAttribute("data-toolbar-scrolled")).toBe(true);
});

it("syncs programmatically via notifyToolbarScrollEdge and ignores hidden viewports", () => {
  const root = document.createElement("div");
  const hiddenWrapper = document.createElement("div");
  hiddenWrapper.setAttribute("aria-hidden", "true");
  const hiddenViewport = document.createElement("div");
  hiddenViewport.dataset.toolbarScrollEdge = "";
  hiddenViewport.scrollTop = 180;
  hiddenWrapper.append(hiddenViewport);

  const visibleViewport = document.createElement("div");
  visibleViewport.dataset.toolbarScrollEdge = "";
  root.append(hiddenWrapper, visibleViewport);
  document.body.append(root);

  const { result } = renderHook(
    ({ path }) => useToolbarScrollEdge(root, path),
    { initialProps: { path: "/t/rich" } },
  );

  expect(result.current).toBe(false);
  expect(root.hasAttribute("data-toolbar-scrolled")).toBe(false);

  act(() => {
    notifyToolbarScrollEdge(hiddenViewport);
  });
  expect(result.current).toBe(false);
  expect(root.hasAttribute("data-toolbar-scrolled")).toBe(false);

  visibleViewport.scrollTop = 120;
  act(() => {
    notifyToolbarScrollEdge(visibleViewport);
  });
  expect(result.current).toBe(true);
  expect(root.hasAttribute("data-toolbar-scrolled")).toBe(true);
});

describe("BottomAnchoredScrollBody + useToolbarScrollEdge integration", () => {
  function installOverflowMetrics(viewport: HTMLElement) {
    let scrollTop = 0;

    Object.defineProperty(viewport, "clientHeight", {
      configurable: true,
      get: () => 500,
    });
    Object.defineProperty(viewport, "scrollHeight", {
      configurable: true,
      get: () => 1_200,
    });
    Object.defineProperty(viewport, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = Math.min(700, Math.max(0, value));
      },
    });
  }

  function ShellHarness({ initialPath }: { initialPath: string }) {
    const [root, setRoot] = useState<HTMLDivElement | null>(null);
    const [path, setPath] = useState(initialPath);

    const [threadVisible, setThreadVisible] = useState(
      initialPath === "/t/rich",
    );

    const scrolled = useToolbarScrollEdge(root, path);

    return (
      <div ref={setRoot} data-scrolled-state={String(scrolled)}>
        <button
          type="button"
          onClick={() => {
            setThreadVisible(true);
            setPath("/t/rich");
          }}
        >
          open-rich
        </button>
        <button
          type="button"
          onClick={() => {
            setThreadVisible(false);
            setPath("/");
          }}
        >
          open-root
        </button>
        {path === "/t/rich" || threadVisible ? null : (
          <div data-root-compose="">compose</div>
        )}
        <Activity mode={threadVisible ? "visible" : "hidden"}>
          <BottomAnchoredScrollBody
            footer={null}
            maxWidthClassName="max-w-none"
            viewState={{ read: () => null, write: vi.fn() }}
          >
            <div data-timeline-row-id="row-1">Rich thread message</div>
          </BottomAnchoredScrollBody>
        </Activity>
      </div>
    );
  }

  it("syncs data-toolbar-scrolled on cold scroll-to-bottom and warm Activity reopen without a scroll event", () => {
    const resizeObserver = installControlledResizeObserver();
    stubMatchMedia(() => false);

    const view = render(<ShellHarness initialPath="/t/rich" />);
    const root = view.container.firstElementChild as HTMLElement;

    const viewport = view.container.querySelector<HTMLElement>(
      "[data-page-scroll-viewport]",
    );

    if (!viewport) throw new Error("Missing viewport");

    installOverflowMetrics(viewport);
    act(() => {
      resizeObserver.trigger();
    });

    expect(viewport.scrollTop).toBe(700);
    expect(root.hasAttribute("data-toolbar-scrolled")).toBe(true);
    expect(root.getAttribute("data-scrolled-state")).toBe("true");

    act(() => {
      view.container
        .querySelector<HTMLButtonElement>("button:nth-of-type(2)")
        ?.click();
    });

    expect(root.hasAttribute("data-toolbar-scrolled")).toBe(false);
    expect(root.getAttribute("data-scrolled-state")).toBe("false");

    act(() => {
      view.container
        .querySelector<HTMLButtonElement>("button:nth-of-type(1)")
        ?.click();
    });

    expect(viewport.scrollTop).toBe(700);
    expect(root.hasAttribute("data-toolbar-scrolled")).toBe(true);
    expect(root.getAttribute("data-scrolled-state")).toBe("true");
  });
});
