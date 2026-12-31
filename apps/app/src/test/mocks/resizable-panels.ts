import { vi } from "vitest";

/** JSDOM has no layout. Give the panel group a measurable axis so it can resolve percentages. */
export function mockPanelMeasurements() {
  // INVARIANT: v4 breaks offsetLeft ties by width, so all-zero offsets reverse narrower right panels.
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(
    function (this: HTMLElement) {
      if (!this.parentElement?.hasAttribute("data-group")) return 0;
      const previous = this.previousElementSibling;

      return previous instanceof HTMLElement
        ? previous.offsetLeft + previous.offsetWidth
        : 0;
    },
  );

  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      if (!this.hasAttribute("data-panel")) return 0;
      const percent = panelWidthPercent(this);

      return Number.isFinite(percent) ? Math.round(percent * 10) : 500;
    },
  );
}

/** Read the rendered proportion without assuming a particular scale for flex-grow. */
export function panelWidthPercent(panel: HTMLElement) {
  const siblings = panel.parentElement!.querySelectorAll<HTMLElement>(
    ":scope > [data-panel]",
  );

  const total = Array.from(siblings).reduce(
    (sum, sibling) => sum + Number(sibling.style.flexGrow),
    0,
  );

  return (100 * Number(panel.style.flexGrow)) / total;
}
