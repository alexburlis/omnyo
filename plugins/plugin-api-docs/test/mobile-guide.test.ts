/** @vitest-environment jsdom */
import { act, createElement } from "react";
import { within } from "@testing-library/dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";

import { MOTION_DURATION_MS } from "@/components/ui/motion";
import { ProductMap } from "../src/product-map";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each([
  ["app-shell", "sidebar-footer-card", "app-shell", "5", true],
  ["app-shell", "thread-header", "app-shell-thread", "1", true],
  ["app-shell", "needs-you", "app-shell", "7", true],
  ["app-shell", "thread-actions", "app-shell-thread", "2", true],
  ["app-shell", "thread-inspector", "app-shell-panel", "1", true],
  ["app-shell", "browser-toolbar", "app-shell-panel", "3", true],
  ["home", "new-thread-panel", "home-actions", "1", false],
  ["compact-drawers", "responsive-drawer", "compact-drawers", "1", false],
] as const)(
  "keeps %s/%s on its matching pane when switching layouts",
  { timeout: 30_000 },
  (initialSlideId, surfaceId, mobileSlideId, number, hasNeighbors) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    let mobile = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal("matchMedia", () => ({
      get matches() {
        return mobile;
      },
      addEventListener(_type: string, listener: () => void) {
        listeners.add(listener);
      },
      removeEventListener(_type: string, listener: () => void) {
        listeners.delete(listener);
      },
    }));
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );

    for (const trigger of ["toggle", "viewport"]) {
      mobile = false;
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      const navigate = vi.fn();

      try {
        act(() =>
          root.render(
            createElement(ProductMap, {
              initialSlideId,
              onSlideChange: navigate,
            }),
          ),
        );

        const current = () =>
          container.querySelector("[data-map-section]:not([inert])")!;

        act(() =>
          current()
            .querySelector<HTMLAnchorElement>(
              `a[href="#surface-${surfaceId}"]`,
            )!
            .click(),
        );

        const title = within(container)
          .getByRole("dialog")
          .querySelector("h3")!.textContent;

        act(() => {
          if (trigger === "toggle") {
            container
              .querySelector<HTMLButtonElement>('[aria-label="Mobile layout"]')!
              .click();
          } else {
            mobile = true;

            for (const listener of listeners) listener();
          }
        });
        expect(current().getAttribute("data-map-section"), trigger).toBe(
          mobileSlideId,
        );
        expect(
          current().querySelector(`[data-guide-badge="${surfaceId}"]`)
            ?.textContent,
        ).toBe(number);
        expect(
          within(container).getByRole("dialog").querySelector("h3")!
            .textContent,
        ).toBe(title);
        expect(
          within(container)
            .getByRole("dialog")
            .querySelectorAll(
              '[aria-label="Annotation navigation"] button:not(:disabled)',
            ).length > 0,
        ).toBe(hasNeighbors);

        if (mobileSlideId === initialSlideId) {
          expect(navigate).not.toHaveBeenCalled();
        } else {
          expect(navigate).toHaveBeenLastCalledWith(mobileSlideId);
        }
      } finally {
        act(() => root.unmount());
        container.remove();
      }
    }
  },
);

function renderMobileGuide(initialSlideId?: string) {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const scrollIntoView = HTMLElement.prototype.scrollIntoView;
  const scroll = vi.fn();
  const navigate = vi.fn();
  HTMLElement.prototype.scrollIntoView = scroll;

  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();

    if (scrollIntoView) HTMLElement.prototype.scrollIntoView = scrollIntoView;
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  });
  act(() =>
    root.render(
      createElement(ProductMap, { initialSlideId, onSlideChange: navigate }),
    ),
  );

  const current = () =>
    container.querySelector("[data-map-section]:not([inert])")!;

  const visiblePage = () => {
    const buttons = container.querySelectorAll(
      "[data-guide-page-list-scroll] li:not([hidden]) button",
    );

    expect(buttons).toHaveLength(1);

    return buttons[0]!.textContent;
  };

  const previous = container.querySelector<HTMLButtonElement>(
    '[aria-label="Previous surface"]',
  )!;

  const next = container.querySelector<HTMLButtonElement>(
    '[aria-label="Next surface"]',
  )!;

  const openAnnotation = (id: string) =>
    act(() => {
      current()
        .querySelector<HTMLAnchorElement>(`a[href="#surface-${id}"]`)!
        .click();
    });

  const nextAnnotation = () =>
    act(() => {
      within(container)
        .getByRole("dialog")
        .querySelector<HTMLButtonElement>(
          'button[aria-label^="Next annotation:"]',
        )!
        .click();
    });

  return {
    container,
    current,
    previous,
    next,
    navigate,
    visiblePage,
    openAnnotation,
    nextAnnotation,
    scroll,
  };
}

it("pages mobile panes without using annotation selection as navigation", () => {
  const {
    container,
    current,
    previous,
    next,
    navigate,
    visiblePage,
    openAnnotation,
    scroll,
  } = renderMobileGuide();

  expect(
    container.querySelector('[aria-label="Explore an annotation"]'),
  ).toBeNull();
  expect(visiblePage()).toBe("Sidebar");
  expect(previous.disabled).toBe(true);
  expect(
    current().querySelector('[data-guide-mobile-scene="navigation"]'),
  ).not.toBeNull();
  openAnnotation("nav-panel");
  act(() => vi.advanceTimersByTime(MOTION_DURATION_MS.slow + 100));
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(navigate).not.toHaveBeenCalled();
  expect(visiblePage()).toBe("Sidebar");
  expect(within(container).getByRole("dialog").getAttribute("aria-label")).toBe(
    "Full-page panels",
  );

  const examples = () =>
    container.querySelector('[role="group"][aria-label="Example plugins"]')!;

  const previousExample = () =>
    examples().querySelector<HTMLButtonElement>(
      '[aria-label="Previous example plugin"]',
    )!;

  const nextExample = () =>
    examples().querySelector<HTMLButtonElement>(
      '[aria-label="Next example plugin"]',
    )!;

  expect(previousExample().disabled).toBe(true);

  for (const name of ["Automations", "Docs", "Tasks", "Theme Preview"]) {
    expect(examples().textContent).toContain(name);
    expect(
      examples().querySelectorAll('[aria-live="polite"] > span:not(.sr-only)'),
    ).toHaveLength(1);

    if (name !== "Theme Preview") act(() => nextExample().click());
  }

  expect(nextExample().disabled).toBe(true);
  act(() =>
    previousExample().dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
    ),
  );
  expect(examples().textContent).toContain("Tasks");
  expect(visiblePage()).toBe("Sidebar");
  expect(navigate).not.toHaveBeenCalled();
  act(() =>
    within(container)
      .getByRole("dialog")
      .querySelector("button")!
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      ),
  );
  expect(navigate).not.toHaveBeenCalled();
  act(() => next.click());
  expect(visiblePage()).toBe("Thread");
  expect(previous.disabled).toBe(false);
  expect(
    current().querySelector('[data-guide-mobile-scene="conversation"]'),
  ).not.toBeNull();

  for (const id of [
    "timeline-renderers",
    "message-directives",
    "code-fence-renderers",
    "pending-interaction",
    "app-overlay",
  ]) {
    expect(
      current().querySelector(`a[href="#surface-${id}"]`),
      id,
    ).not.toBeNull();
  }

  act(() => next.click());
  expect(visiblePage()).toBe("Side panel");
  expect(
    current().querySelector('[data-guide-mobile-scene="panel"]'),
  ).not.toBeNull();
  expect(navigate.mock.calls.map(([id]) => id)).toEqual([
    "app-shell-thread",
    "app-shell-panel",
  ]);
});

it("keeps all five annotations in the side panel across layout changes", () => {
  const {
    container,
    current,
    next,
    navigate,
    visiblePage,
    openAnnotation,
    nextAnnotation,
  } = renderMobileGuide("app-shell-panel");

  expect(
    [...current().querySelectorAll("[data-guide-badge]")].map(
      (badge) => badge.textContent,
    ),
  ).toEqual(["1", "2", "3", "4", "5"]);
  openAnnotation("thread-inspector");

  for (const [id, number, title] of [
    ["thread-inspector", "1", "Thread inspector"],
    ["code-renderers", "2", "Code & diff renderers"],
    ["browser-toolbar", "3", "Browser toolbar"],
    ["thread-panel", "4", "Thread side-panel tabs"],
    ["file-opener", "5", "File viewers & editors"],
  ]) {
    expect(
      current().querySelector(`[data-guide-tab-body="${id}"]`),
      title,
    ).not.toBeNull();
    expect(
      current().querySelector(`[data-guide-badge="${id}"]`)?.textContent,
    ).toBe(number);
    expect(visiblePage()).toBe("Side panel");

    if (id !== "file-opener") nextAnnotation();
  }

  expect(navigate).not.toHaveBeenCalled();

  const modes = container.querySelectorAll<HTMLButtonElement>(
    "[data-guide-display-mode] button",
  );

  act(() => modes[1]!.click());
  expect(current().getAttribute("data-map-section")).toBe("app-shell");
  act(() => modes[0]!.click());
  expect(visiblePage()).toBe("Side panel");
  act(() => next.click());
  expect(visiblePage()).toBe("Command palette");
  act(() => next.click());
  expect(visiblePage()).toBe("Compact drawers");
  expect(
    current().querySelector('[data-guide-fixture="responsive-drawer-flow"]'),
  ).not.toBeNull();
  act(() => next.click());
  expect(visiblePage()).toBe("The composer");
  expect(current().querySelectorAll("[data-guide-badge]")).toHaveLength(7);
});

it("swipes from the composer to the last page and stops there", () => {
  const { container, current, next, previous, visiblePage } =
    renderMobileGuide("composer");

  expect(visiblePage()).toBe("The composer");

  const navigation = container.querySelector("[data-guide-page-list-scroll]")!;

  const swipe = (dx: number, dy = 0) => {
    for (const [type, x, y] of [
      ["touchstart", 150, 100],
      ["touchend", 150 + dx, 100 + dy],
    ] as const) {
      const touch = { clientX: x, clientY: y };
      act(() => {
        navigation.dispatchEvent(
          Object.assign(new Event(type, { bubbles: true }), {
            touches: [touch],
            changedTouches: [touch],
          }),
        );
      });
    }
  };

  swipe(-80);
  expect(visiblePage()).toBe("Home page");
  swipe(-10, 80);
  expect(visiblePage()).toBe("Home page");
  swipe(-80);
  expect(visiblePage()).toBe("New chat actions");
  expect(
    current().querySelector('[data-guide-region="new-thread-panel"]'),
  ).not.toBeNull();
  swipe(80);
  expect(visiblePage()).toBe("Home page");

  for (let step = 0; step < 4; step++) act(() => next.click());
  expect(visiblePage()).toBe("Plugin backend");
  expect(previous.disabled).toBe(false);
  expect(next.disabled).toBe(true);
  swipe(-80);
  expect(visiblePage()).toBe("Plugin backend");
});
