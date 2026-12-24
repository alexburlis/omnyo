// @vitest-environment jsdom

import { useEffect } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { ComposerRailExtras } from "./ComposerRailExtras";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps crowded controls usable in overflow and restores them when space returns", () => {
  let availableWidth = 400;
  const resizeCallbacks = new Set<() => void>();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    () => availableWidth,
  );
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(300);
  vi.stubGlobal(
    "ResizeObserver",
    class implements ResizeObserver {
      readonly targets = new Set<Element>();
      constructor(readonly callback: ResizeObserverCallback) {}
      readonly trigger = () =>
        this.callback(
          [...this.targets].map((target) => ({
            target,
            contentRect: target.getBoundingClientRect(),
            borderBoxSize: [],
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
          })),
          this,
        );
      observe(target: Element) {
        this.targets.add(target);
        resizeCallbacks.add(this.trigger);
      }
      unobserve(target: Element) {
        this.targets.delete(target);
      }
      disconnect() {
        resizeCallbacks.delete(this.trigger);
        this.targets.clear();
      }
    },
  );
  const action = vi.fn();
  render(
    <ComposerRailExtras>
      <button type="button" onClick={action}>
        Compact history
      </button>
    </ComposerRailExtras>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Compact history" }));
  expect(action).toHaveBeenCalledTimes(1);
  expect(
    screen.queryByRole("button", { name: "More composer controls" }),
  ).toBeNull();
  act(() => {
    availableWidth = 100;

    for (const callback of [...resizeCallbacks]) callback();
  });
  expect(screen.queryByRole("button", { name: "Compact history" })).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "More composer controls" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Compact history" }));
  expect(action).toHaveBeenCalledTimes(2);
  act(() => {
    availableWidth = 400;

    for (const callback of [...resizeCallbacks]) callback();
  });
  expect(
    screen.queryByRole("button", { name: "More composer controls" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Compact history" }));
  expect(action).toHaveBeenCalledTimes(3);
});

it("keeps one resize observer while its parent re-renders with fresh controls", () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(300);
  let observers = 0;
  vi.stubGlobal(
    "ResizeObserver",
    class implements ResizeObserver {
      constructor() {
        observers += 1;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );

  const controls = () => (
    <ComposerRailExtras>
      <button type="button">Compact history</button>
    </ComposerRailExtras>
  );

  const view = render(controls());

  for (let index = 0; index < 5; index += 1) view.rerender(controls());

  expect(observers).toBe(1);
  expect(screen.getByRole("button", { name: "Compact history" })).toBeTruthy();
});

it("restores collapsed controls once they need less room", () => {
  let requiredWidth = 300;
  const resizeCallbacks = new Set<() => void>();
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(
    () => requiredWidth,
  );
  vi.stubGlobal(
    "ResizeObserver",
    class implements ResizeObserver {
      constructor(readonly callback: ResizeObserverCallback) {}
      readonly trigger = () => this.callback([], this);
      observe() {
        resizeCallbacks.add(this.trigger);
      }
      unobserve() {}
      disconnect() {
        resizeCallbacks.delete(this.trigger);
      }
    },
  );
  render(
    <ComposerRailExtras>
      <button type="button">Compact history</button>
    </ComposerRailExtras>,
  );
  expect(
    screen.getByRole("button", { name: "More composer controls" }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Compact history" })).toBeNull();
  act(() => {
    requiredWidth = 120;

    for (const callback of [...resizeCallbacks]) callback();
  });
  expect(
    screen.queryByRole("button", { name: "More composer controls" }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Compact history" })).toBeTruthy();
});

it("moves secondary phone controls into the overflow sheet", async () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(300);
  render(
    <CompactViewportOverrideProvider isCompactViewport>
      <ComposerRailExtras>
        <button type="button">Suggest a reply</button>
      </ComposerRailExtras>
    </CompactViewportOverrideProvider>,
  );
  expect(screen.queryByRole("button", { name: "Suggest a reply" })).toBeNull();

  const controls = screen.getByRole("button", {
    name: "More composer controls",
  });

  expect(
    controls.querySelector('[data-icon="SlidersHorizontal"]'),
  ).toBeTruthy();
  fireEvent.click(controls);
  expect(
    await screen.findByRole("button", { name: "Suggest a reply" }),
  ).toBeTruthy();
});

it("keeps pinned status chips inline without remounting while collapsing extras first", () => {
  let availableWidth = 400;
  let pinnedWidth = 100;
  const extrasWidth = 220;
  const resizeCallbacks = new Set<() => void>();

  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    () => availableWidth,
  );
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      if (this.hasAttribute("data-composer-rail-pinned")) return pinnedWidth;

      return extrasWidth;
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class implements ResizeObserver {
      readonly targets = new Set<Element>();
      constructor(readonly callback: ResizeObserverCallback) {}
      readonly trigger = () =>
        this.callback(
          [...this.targets].map((target) => ({
            target,
            contentRect: target.getBoundingClientRect(),
            borderBoxSize: [],
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
          })),
          this,
        );
      observe(target: Element) {
        this.targets.add(target);
        resizeCallbacks.add(this.trigger);
      }
      unobserve(target: Element) {
        this.targets.delete(target);
      }
      disconnect() {
        resizeCallbacks.delete(this.trigger);
        this.targets.clear();
      }
    },
  );

  let pinnedMounts = 0;

  function PinnedChip() {
    useEffect(() => {
      pinnedMounts += 1;
    }, []);

    return <button type="button">localhost:5183</button>;
  }

  render(
    <ComposerRailExtras pinned={<PinnedChip />}>
      <button type="button">Compact history</button>
    </ComposerRailExtras>,
  );

  expect(screen.getByRole("button", { name: "localhost:5183" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Compact history" })).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "More composer controls" }),
  ).toBeNull();
  expect(pinnedMounts).toBe(1);

  act(() => {
    availableWidth = 132;

    for (const callback of [...resizeCallbacks]) callback();
  });

  expect(screen.getByRole("button", { name: "localhost:5183" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Compact history" })).toBeNull();
  expect(
    screen.getByRole("button", { name: "More composer controls" }),
  ).toBeTruthy();
  expect(
    document.querySelector("[data-composer-rail-pinned-indicator]"),
  ).toBeNull();
  expect(pinnedMounts).toBe(1);

  act(() => {
    availableWidth = 110;

    for (const callback of [...resizeCallbacks]) callback();
  });

  expect(screen.queryByRole("button", { name: "localhost:5183" })).toBeNull();
  expect(
    document.querySelector("[data-composer-rail-pinned-indicator]"),
  ).not.toBeNull();

  fireEvent.click(
    screen.getByRole("button", { name: "More composer controls" }),
  );
  expect(screen.getByRole("button", { name: "localhost:5183" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Compact history" })).toBeTruthy();
  fireEvent.keyDown(document, { key: "Escape" });

  act(() => {
    availableWidth = 150;

    for (const callback of [...resizeCallbacks]) callback();
  });
  expect(screen.getByRole("button", { name: "localhost:5183" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Compact history" })).toBeNull();

  act(() => {
    availableWidth = 400;

    for (const callback of [...resizeCallbacks]) callback();
  });
  expect(
    screen.queryByRole("button", { name: "More composer controls" }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "localhost:5183" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Compact history" })).toBeTruthy();

  const mountsBeforeEmpty = pinnedMounts;

  act(() => {
    pinnedWidth = 0;
    availableWidth = 150;

    for (const callback of [...resizeCallbacks]) callback();
  });
  expect(
    document.querySelector("[data-composer-rail-pinned-indicator]"),
  ).toBeNull();
  expect(pinnedMounts).toBe(mountsBeforeEmpty);

  act(() => {
    pinnedWidth = 100;

    for (const callback of [...resizeCallbacks]) callback();
  });
  expect(screen.getByRole("button", { name: "localhost:5183" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Compact history" })).toBeNull();
  expect(pinnedMounts).toBe(mountsBeforeEmpty);
});

it("restores inline controls when a narrow row hands the rail back to content sizing", () => {
  let fillsRow = true;

  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      if (fillsRow) return 100;

      return this.querySelector('[aria-label="More composer controls"]')
        ? 32
        : 300;
    },
  );
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(300);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );

  const { rerender } = render(
    <ComposerRailExtras fillsRow>
      <button type="button">Compact history</button>
    </ComposerRailExtras>,
  );

  expect(
    screen.getByRole("button", { name: "More composer controls" }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Compact history" })).toBeNull();

  fillsRow = false;
  rerender(
    <ComposerRailExtras fillsRow={false}>
      <button type="button">Compact history</button>
    </ComposerRailExtras>,
  );

  expect(
    screen.queryByRole("button", { name: "More composer controls" }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Compact history" })).toBeTruthy();
});
