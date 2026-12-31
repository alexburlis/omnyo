// @vitest-environment jsdom

import { mockPanelMeasurements } from "@/test/mocks/resizable-panels";
import { act, cleanup, render } from "@testing-library/react";
import { createRef, type ReactNode } from "react";
import {
  Panel,
  Group,
  type GroupImperativeHandle,
} from "react-resizable-panels";
import { afterEach, expect, it, vi } from "vitest";
import {
  SecondaryPanelMinimumContext,
  useSecondaryPanelSizing,
  useSecondaryPanelMinimum,
} from "./secondaryPanelSizing";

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
  mockPanelMeasurements();
  const group = createRef<GroupImperativeHandle>();
  const workspaceMinimum = 661;

  function Workspace() {
    const { ref, minimum } = useSecondaryPanelSizing(1, workspaceMinimum);

    return (
      <div ref={ref}>
        <Group orientation="horizontal" groupRef={group}>
          <Panel
            id="main"
            collapsible
            minSize={`${minimum.min * 100}%`}
            defaultSize="100%"
          />
          <Panel
            id="secondary"
            collapsible
            minSize={`${(1 - minimum.max) * 100}%`}
            maxSize={`${(1 - minimum.min) * 100}%`}
            defaultSize="0%"
          />
        </Group>
      </div>
    );
  }

  render(<Workspace />);

  const size = (id: string) => group.current?.getLayout()[id] ?? Number.NaN;

  act(() => {
    group.current?.setLayout({ main: 100 - 50.5, secondary: 50.5 });
  });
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
      callback: (entries: ResizeObserverEntry[]) => void;
      constructor(callback: (entries: ResizeObserverEntry[]) => void) {
        this.callback = callback;
      }
      observe(target: Element) {
        if (target.matches("[data-panel], [data-group]")) return;
        notify = () => {
          this.callback([
            {
              target,
              contentRect: target.getBoundingClientRect(),
              borderBoxSize: [{ inlineSize: width, blockSize: 600 }],
              contentBoxSize: [],
              devicePixelContentBoxSize: [],
            },
          ]);
        };
      }
      disconnect() {}
    },
  );
  mockPanelMeasurements();
  const group = createRef<GroupImperativeHandle>();

  function Panels({ collapsed = false }: { collapsed?: boolean }) {
    const limits = useSecondaryPanelMinimum();

    return (
      <Group orientation="horizontal" groupRef={group}>
        <Panel
          id="main"
          collapsible
          minSize={`${limits.min * 100}%`}
          defaultSize="10%"
        />
        <Panel
          id="secondary"
          maxSize={`${collapsed ? 100 : (1 - limits.min) * 100}%`}
          collapsible
          minSize={`${(1 - limits.max) * 100}%`}
          defaultSize="90%"
        />
      </Group>
    );
  }

  const { rerender } = render(
    <SecondaryPanelSizingProvider>
      <Panels />
    </SecondaryPanelSizingProvider>,
  );

  const size = (id: string) => group.current?.getLayout()[id] ?? Number.NaN;

  expect(size("main")).toBeCloseTo(10);
  act(() => {
    width = 800;
    notify();
  });
  expect(size("main")).toBeCloseTo(30);
  expect(size("secondary")).toBeCloseTo(70);
  act(() => {
    group.current?.setLayout({ main: 10, secondary: 90 });
  });
  expect(size("main")).toBeCloseTo(30);
  expect(size("secondary")).toBeCloseTo(70);
  act(() => {
    group.current?.setLayout({ main: 100, secondary: 0 });
  });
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
  act(() => {
    group.current?.setLayout({ main: 0, secondary: 100 });
  });
  act(() => {
    width = 400;
    notify();
  });
  expect(size("main")).toBe(0);
  expect(size("secondary")).toBe(100);
  act(() => {
    group.current?.setLayout({ main: 50, secondary: 50 });
  });
  expect(size("main")).toBe(50);
  expect(size("secondary")).toBe(50);
});
