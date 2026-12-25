// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RootComposeCompactHome } from "./RootComposeCompactHome";
import { COMPOSER_EDITOR_AVAILABLE_HEIGHT_PROPERTY } from "@/components/promptbox/ComposerEditorSlot";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderCompactHome() {
  return render(
    <RootComposeCompactHome composer={<div data-testid="composer" />}>
      <div data-testid="homepage-content" />
    </RootComposeCompactHome>,
  );
}

describe("RootComposeCompactHome", () => {
  it("keeps the composer above a scroll viewport that runs behind it", () => {
    renderCompactHome();

    const viewport = screen.getByTestId("root-compose-compact-scroll-viewport");
    const composer = screen.getByTestId("root-compose-compact-composer");

    expect(viewport.className).toContain("inset-0");
    expect(viewport.className).toContain("overflow-y-auto");
    expect(composer.className).toContain("absolute");
    expect(composer.className).toContain("bottom-0");
    expect(composer.className).toContain("z-10");
    expect(composer.contains(screen.getByTestId("composer"))).toBe(true);
    expect(viewport.contains(screen.getByTestId("homepage-content"))).toBe(
      true,
    );
  });

  it("starts the scroll viewport under the app chrome row and spaces content above the composer before paint", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        if (this.dataset.testid === "root-compose-compact-home") return 852;

        if (this.dataset.testid === "root-compose-compact-composer") {
          return 188;
        }

        return 0;
      },
    );

    renderCompactHome();

    const viewport = screen.getByTestId("root-compose-compact-scroll-viewport");

    const scrollContent = screen.getByTestId(
      "root-compose-compact-scroll-content",
    );

    const bottomSpacer = screen.getByTestId(
      "root-compose-compact-bottom-spacer",
    );

    expect(viewport.className).toContain("inset-0");
    expect(scrollContent.style.paddingTop).toBe("56px");
    expect(bottomSpacer.style.height).toBe("188px");
  });

  it("caps the editor so a tall draft keeps the composer below the app chrome row", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        if (this.dataset.testid === "root-compose-compact-home") return 480;

        if (this.dataset.testid === "root-compose-compact-composer") {
          return 682;
        }

        if (this.hasAttribute("data-promptbox-editor-scroll")) return 540;

        return 0;
      },
    );

    render(
      <RootComposeCompactHome
        composer={<div data-promptbox-editor-scroll="" />}
      >
        <div />
      </RootComposeCompactHome>,
    );

    const composer = screen.getByTestId("root-compose-compact-composer");
    expect(
      composer.style.getPropertyValue(
        COMPOSER_EDITOR_AVAILABLE_HEIGHT_PROPERTY,
      ),
    ).toBe(`${480 - 56 - (682 - 540)}px`);
  });

  it("vertically centers content above the composer spacer with top and bottom blur fades", () => {
    renderCompactHome();

    const content = screen.getByTestId("root-compose-compact-scroll-content");
    const home = screen.getByTestId("root-compose-compact-home");
    const composer = screen.getByTestId("root-compose-compact-composer");
    expect(content.className).toContain("min-h-full");
    expect(content.className).not.toContain("justify-end");
    expect(content.firstElementChild?.className).toContain("flex-1");
    expect(content.firstElementChild?.firstElementChild?.className).toContain(
      "my-auto",
    );
    expect(content.lastElementChild).toBe(
      screen.getByTestId("root-compose-compact-bottom-spacer"),
    );
    expect(home.querySelector(".omnyo-compact-home-top-fade")).not.toBeNull();
    expect(
      composer.querySelector(".omnyo-compact-composer-dock"),
    ).not.toBeNull();
  });

  it("drops the composer fade when nothing scrolls behind it", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(534);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(534);

    renderCompactHome();

    expect(screen.getByTestId("root-compose-compact-fade").hidden).toBe(true);
  });

  it("keeps the composer fade while content overflows behind it", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(873);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(534);

    renderCompactHome();

    expect(screen.getByTestId("root-compose-compact-fade").hidden).toBe(false);
  });

  it("renders a strong fade so content dissolves into the composer", () => {
    renderCompactHome();

    const composer = screen.getByTestId("root-compose-compact-composer");
    const fade = composer.querySelector('[data-overflow-fade="above"]');

    if (!(fade instanceof HTMLElement)) {
      throw new Error("Expected an above fade over the composer");
    }

    expect(fade.className).toContain("h-24");
    expect(fade.className).toContain("-top-24");
  });

  it("renders aboveComposer before the bottom spacer without inflating composer height", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        if (this.dataset.testid === "root-compose-compact-home") return 852;

        if (this.dataset.testid === "root-compose-compact-composer") {
          return 120;
        }

        if (this.hasAttribute("data-promptbox-editor-scroll")) return 56;

        return 0;
      },
    );

    render(
      <RootComposeCompactHome
        composer={<div data-promptbox-editor-scroll="" />}
        aboveComposer={<div data-testid="above-dock" />}
      >
        <div data-testid="homepage-content" />
      </RootComposeCompactHome>,
    );

    const content = screen.getByTestId("root-compose-compact-scroll-content");
    const above = screen.getByTestId("root-compose-compact-above-composer");
    const spacer = screen.getByTestId("root-compose-compact-bottom-spacer");
    const composer = screen.getByTestId("root-compose-compact-composer");

    expect(content.firstElementChild?.className).toContain("flex-1");
    expect(content.firstElementChild?.firstElementChild?.className).toContain(
      "my-auto",
    );
    expect(above.nextElementSibling).toBe(spacer);
    expect(above.contains(screen.getByTestId("above-dock"))).toBe(true);
    expect(composer.contains(screen.getByTestId("above-dock"))).toBe(false);
    expect(spacer.style.height).toBe("120px");
    expect(
      composer.style.getPropertyValue(
        COMPOSER_EDITOR_AVAILABLE_HEIGHT_PROPERTY,
      ),
    ).toBe(`${852 - 56 - (120 - 56)}px`);
    expect(
      composer.querySelector(".omnyo-compact-composer-dock")?.className,
    ).toContain("pb-[max(0.75rem,var(--omnyo-compact-composer-pb,0.5rem))]");
  });

  it("pins the scroll viewport to the bottom while aboveComposer is mounted and respects manual scroll-up", () => {
    const resizeObserverRef: { current: (() => void) | null } = {
      current: null,
    };

    const originalResizeObserver = globalThis.ResizeObserver;

    class MockResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        resizeObserverRef.current = () => callback([], this);
      }

      observe() {}
      unobserve() {}
      disconnect() {}
    }

    globalThis.ResizeObserver = MockResizeObserver;

    let scrollHeight = 900;
    const clientHeight = 600;
    let scrollTop = 0;

    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(
      () => scrollHeight,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      () => clientHeight,
    );
    vi.spyOn(HTMLElement.prototype, "scrollTop", "get").mockImplementation(
      () => scrollTop,
    );
    vi.spyOn(HTMLElement.prototype, "scrollTop", "set").mockImplementation(
      (value: number) => {
        scrollTop = value;
      },
    );

    try {
      render(
        <RootComposeCompactHome
          composer={<div data-testid="composer" />}
          aboveComposer={<div data-testid="above-dock" />}
        >
          <div data-testid="homepage-content" />
        </RootComposeCompactHome>,
      );

      expect(scrollTop).toBe(300);

      scrollHeight = 1020;
      resizeObserverRef.current?.();
      expect(scrollTop).toBe(420);

      scrollTop = 100;
      screen
        .getByTestId("root-compose-compact-scroll-viewport")
        .dispatchEvent(new Event("scroll"));

      scrollHeight = 1100;
      resizeObserverRef.current?.();
      expect(scrollTop).toBe(100);
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
    }
  });
});
