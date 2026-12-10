// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { createRef, type ReactNode } from "react";
import {
  Panel,
  PanelGroup,
  type ImperativePanelGroupHandle,
} from "react-resizable-panels";
import { afterEach, expect, it, vi } from "vitest";
import {
  SecondaryPanelMinimumContext,
  useSecondaryPanelSizing,
  useSecondaryPanelMinimum,
} from "./secondaryPanelSizing";

vi.mock("react-resizable-panels", async () => {
  const { createRequire } = await import("node:module");
  const { dirname, join } = await import("node:path");
  const require = createRequire(import.meta.url);

  return require(
    join(
      dirname(require.resolve("react-resizable-panels/package.json")),
      "dist/react-resizable-panels.browser.development.cjs.js",
    ),
  );
});

function SecondaryPanelSizingProvider({ children }: { children: ReactNode }) {
  const { ref, minimum } = useSecondaryPanelSizing();

  return (
    <div ref={ref}>
      <SecondaryPanelMinimumContext.Provider value={minimum}>
        {children}
      </SecondaryPanelMinimumContext.Provider>
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("clamps an opened panel so the split workspace keeps its minimum width", () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 1101, 600),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const group = createRef<ImperativePanelGroupHandle>();
  const workspaceMinimum = 661;

  function Workspace() {
    const { ref, minimum } = useSecondaryPanelSizing(1, workspaceMinimum);

    return (
      <div ref={ref}>
        <PanelGroup direction="horizontal" ref={group}>
          <Panel
            id="main"
            data-testid="main"
            collapsible
            minSize={minimum.min * 100}
            defaultSize={100}
          />
          <Panel
            id="secondary"
            data-testid="secondary"
            collapsible
            minSize={(1 - minimum.max) * 100}
            maxSize={(1 - minimum.min) * 100}
            defaultSize={0}
          />
        </PanelGroup>
      </div>
    );
  }

  render(<Workspace />);

  const size = (id: string) =>
    Number(screen.getByTestId(id).getAttribute("data-panel-size"));

  act(() => group.current?.setLayout([100 - 50.5, 50.5]));
  expect((size("main") / 100) * 1100).toBeCloseTo(workspaceMinimum, 0);
  expect((size("secondary") / 100) * 1100).toBeCloseTo(
    1100 - workspaceMinimum,
    0,
  );
});

it("revalidates pixel minimums on container resize while preserving explicit collapse", () => {
  let width = 2400;
  let notify = () => {};

  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, width, 600),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      target: Element | null = null;

      constructor(callback: (entries: ResizeObserverEntry[]) => void) {
        notify = () => {
          if (this.target === null) throw new Error("Resize target missing");
          callback([
            {
              target: this.target,
              contentRect: this.target.getBoundingClientRect(),
              borderBoxSize: [{ inlineSize: width, blockSize: 600 }],
              contentBoxSize: [],
              devicePixelContentBoxSize: [],
            },
          ]);
        };
      }
      observe(target: Element) {
        this.target = target;
      }
      disconnect() {}
    },
  );
  const group = createRef<ImperativePanelGroupHandle>();

  function Panels({ collapsed = false }: { collapsed?: boolean }) {
    const limits = useSecondaryPanelMinimum();

    return (
      <PanelGroup direction="horizontal" ref={group}>
        <Panel
          id="main"
          data-testid="main"
          collapsible
          minSize={limits.min * 100}
          defaultSize={10}
        />
        <Panel
          id="secondary"
          maxSize={collapsed ? 100 : (1 - limits.min) * 100}
          data-testid="secondary"
          collapsible
          minSize={(1 - limits.max) * 100}
          defaultSize={90}
        />
      </PanelGroup>
    );
  }

  const { rerender } = render(
    <SecondaryPanelSizingProvider>
      <Panels />
    </SecondaryPanelSizingProvider>,
  );

  const size = (id: string) =>
    Number(screen.getByTestId(id).getAttribute("data-panel-size"));

  expect(size("main")).toBeCloseTo(10);
  act(() => {
    width = 800;
    notify();
  });
  expect(size("main")).toBeCloseTo(30);
  expect(size("secondary")).toBeCloseTo(70);
  act(() => group.current?.setLayout([10, 90]));
  expect(size("main")).toBeCloseTo(30);
  expect(size("secondary")).toBeCloseTo(70);
  act(() => group.current?.setLayout([100, 0]));
  act(() => {
    width = 600;
    notify();
  });
  expect(size("main")).toBe(100);
  expect(size("secondary")).toBe(0);
  rerender(
    <SecondaryPanelSizingProvider>
      <Panels collapsed />
    </SecondaryPanelSizingProvider>,
  );
  act(() => group.current?.setLayout([0, 100]));
  act(() => {
    width = 400;
    notify();
  });
  expect(size("main")).toBe(0);
  expect(size("secondary")).toBe(100);
  act(() => group.current?.setLayout([50, 50]));
  expect(size("main")).toBe(50);
  expect(size("secondary")).toBe(50);
});
