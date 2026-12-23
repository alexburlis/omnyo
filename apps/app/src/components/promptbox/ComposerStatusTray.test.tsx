// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ComposerStatusTray } from "./ComposerStatusTray";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ComposerStatusTray", () => {
  it("reports non-zero content height synchronously in useLayoutEffect before ResizeObserver fires", () => {
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = observe;
        unobserve = vi.fn();
        disconnect = disconnect;
      },
    );

    const measure = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        return this.hasAttribute("data-composer-status-content")
          ? new DOMRect(0, 0, 360, 32)
          : measure.call(this);
      },
    );

    const onContentChange = vi.fn();
    render(
      <ComposerStatusTray
        id="tray-1"
        open={false}
        resetKey="thr_1"
        onContentChange={onContentChange}
      >
        <div>Queued item</div>
      </ComposerStatusTray>,
    );

    expect(onContentChange).toHaveBeenCalledWith(true);
  });
});
