// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { Slider } from "@omnyo/shared-ui/slider";

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(cleanup);

it("takes its name and spoken value from the label beside it", () => {
  render(
    <>
      <span id="width">Chat width</span>
      <Slider
        aria-labelledby="width"
        aria-valuetext="900 pixels"
        value={[900]}
        min={600}
        max={1600}
      />
    </>,
  );

  const thumb = screen.getByRole("slider", { name: "Chat width" });

  expect(thumb.getAttribute("aria-valuetext")).toBe("900 pixels");
});
