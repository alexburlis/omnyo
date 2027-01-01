// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ComposerToolbar } from "./ComposerToolbar";
import { ComposerRailExtras } from "./ComposerRailExtras";
import { Provider, createStore } from "jotai";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { installControlledResizeObserver } from "@/test/mocks/browser-apis";
import { ComposerBannerBand } from "./ComposerBannerStack";
import {
  ComposerPanelsProvider,
  ComposerPanel,
  ComposerPanelSlot,
  useComposerPanel,
  useComposerPanelsState,
} from "./ComposerPanels";

afterEach(() => {
  cleanup();
  localStorage.removeItem("omnyo.composer.openPanel");
  localStorage.removeItem("omnyo.composer.unpinned");
  document.body.removeAttribute("data-software-keyboard");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function example(id: string) {
  return (
    <ComposerPanelsProvider key={id}>
      <ComposerPanel title="Codex goal" panelKey="goal" icon={null}>
        Objective {id}
      </ComposerPanel>
      <ComposerPanel title="Glance" icon={null}>
        Progress {id}
      </ComposerPanel>
      <ComposerPanel
        title="Dev servers"
        trigger="2"
        triggerLabel="2 servers"
        icon={null}
      >
        Web and API
      </ComposerPanel>
      <ComposerPanelSlot />
    </ComposerPanelsProvider>
  );
}

const button = (name: string) => screen.getByRole("button", { name });

it("switches the expanded card in place and restores it after the server list", () => {
  const store = createStore();
  const view = render(<Provider store={store}>{example("a")}</Provider>);
  expect(screen.queryByRole("region")).toBeNull();
  const goal = button("Codex goal");
  fireEvent.click(goal);
  expect(screen.getAllByText("Objective a")).toHaveLength(1);
  expect(button("Codex goal")).toBe(goal);
  fireEvent.click(button("Glance"));
  expect(goal.getAttribute("aria-expanded")).toBe("false");
  expect(goal.querySelector('[data-icon="ChevronUp"]')).toBeTruthy();
  expect(button("Glance").getAttribute("aria-expanded")).toBe("true");
  expect(screen.queryByText("Objective a")).toBeNull();
  fireEvent.click(button("2 servers"));
  expect(screen.getByText("Web and API")).toBeTruthy();
  expect(screen.queryByText("Progress a")).toBeNull();
  expect(screen.queryByText("Codex goal")).toBeNull();
  expect(screen.queryByText("Glance")).toBeNull();
  fireEvent.click(button("Dev servers"));
  expect(screen.queryByText("Web and API")).toBeNull();
  expect(screen.getByText("Progress a")).toBeTruthy();
  view.rerender(<Provider store={store}>{example("b")}</Provider>);
  expect(screen.getByText("Progress b")).toBeTruthy();
  fireEvent.click(button("Glance"));
  view.rerender(<Provider store={store}>{example("c")}</Provider>);
  expect(screen.queryByRole("region")).toBeNull();
});

it("keeps disclosures independent between two mounted split panes", () => {
  render(
    <Provider>
      {example("one")}
      {example("two")}
    </Provider>,
  );

  const [leftGoal, rightGoal] = screen.getAllByRole("button", {
    name: "Codex goal",
  });

  const [, rightGlance] = screen.getAllByRole("button", { name: "Glance" });
  fireEvent.click(leftGoal!);
  expect(rightGoal!.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(rightGlance!);
  expect(screen.getByText("Objective one")).toBeTruthy();
  expect(screen.getByText("Progress two")).toBeTruthy();
  fireEvent.keyDown(rightGlance!, { key: "Escape" });
  expect(document.activeElement).toBe(rightGlance);
  expect(leftGoal!.getAttribute("aria-expanded")).toBe("true");
});

it("keeps the active pane's temporary list out of the stored preference", () => {
  const view = render(<Provider>{example("one")}</Provider>);
  fireEvent.click(button("Codex goal"));
  fireEvent.click(button("2 servers"));
  view.unmount();
  render(<Provider>{example("two")}</Provider>);
  expect(screen.getByText("Objective two")).toBeTruthy();
  expect(screen.queryByText("Web and API")).toBeNull();
});

it("keeps an unpinned server panel open when More closes", () => {
  render(
    <Provider>
      <ComposerToolbar enabled narrow>
        {example("a")}
        <ComposerRailExtras>{null}</ComposerRailExtras>
      </ComposerToolbar>
    </Provider>,
  );
  fireEvent.contextMenu(button("2 servers"));
  fireEvent.click(screen.getByRole("menuitem", { name: "Unpin Dev servers" }));
  fireEvent.click(button("More composer controls"));
  fireEvent.click(button("2 servers"));
  expect(screen.getByText("Web and API")).toBeTruthy();
  expect(screen.queryByText("Pin Dev servers")).toBeNull();
  fireEvent.keyDown(button("Dev servers"), { key: "Escape" });
  expect(button("Codex goal").getAttribute("aria-expanded")).toBe("false");
});

it("exposes the panel portal host immediately before the slot mounts and disables it when enabled=false", () => {
  const observed: boolean[] = [];

  function Probe() {
    observed.push(useComposerPanel() !== undefined);

    return null;
  }

  const view = render(
    <Provider>
      <ComposerPanelsProvider>
        <Probe />
      </ComposerPanelsProvider>
    </Provider>,
  );

  expect(observed[0]).toBe(true);
  view.unmount();

  observed.length = 0;
  render(
    <Provider>
      <ComposerPanelsProvider enabled={false}>
        <Probe />
      </ComposerPanelsProvider>
    </Provider>,
  );
  expect(observed[0]).toBe(false);
});

it("uses the current on-screen height when an opening panel changes size", () => {
  const resizeObserver = installControlledResizeObserver();
  const { container } = render(<ComposerBannerBand>Glance</ComposerBannerBand>);

  const band = container.querySelector<HTMLElement>(
    "[data-composer-banner-band]",
  );

  const content = container.querySelector<HTMLElement>(
    "[data-composer-banner-band-content]",
  );

  if (!band || !content) throw new Error("Missing banner band");

  resizeObserver.triggerObserved();
  let target = 160;
  vi.spyOn(content, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 0, target),
  );
  vi.spyOn(band, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 0, band.style.height ? 45 : target),
  );
  resizeObserver.triggerObserved();
  expect(band.style.transition).toContain("height 130ms");
  target = 110;
  resizeObserver.triggerObserved();
  expect(band.style.height).toBe("110px");
  expect(band.style.transition).toContain("height 130ms");
  target = 36;
  resizeObserver.triggerObserved();
  expect(band.style.transition).toContain("height 100ms");
  fireEvent.transitionEnd(band, { propertyName: "height" });
  expect(band.style.height).toBe("");
});

it("reserves the last panel height only while waiting for content", () => {
  const panel = (populated: boolean) => (
    <ComposerPanelsProvider reservedHeight={180}>
      {populated && (
        <ComposerPanel title="Glance" icon={null}>
          Progress
        </ComposerPanel>
      )}
      <ComposerPanelSlot />
    </ComposerPanelsProvider>
  );

  const view = render(panel(false));

  const host = view.container.querySelector<HTMLElement>(
    "[data-composer-panels]",
  );

  expect(host?.matches(":empty[data-composer-panels-reserved]")).toBe(true);
  expect(
    host?.style.getPropertyValue("--composer-panels-reserved-height"),
  ).toBe("180px");
  view.rerender(panel(true));
  expect(host?.contains(button("Glance"))).toBe(true);
  expect(host?.matches(":empty[data-composer-panels-reserved]")).toBe(false);
  expect(host?.style.minHeight).toBe("");
});

it("skips ComposerBannerBand height glide while the software keyboard is active", () => {
  const resizeObserver = installControlledResizeObserver();

  const { container } = render(
    <ComposerBannerBand>
      <div>Banner</div>
    </ComposerBannerBand>,
  );

  const band = container.querySelector<HTMLElement>(
    "[data-composer-banner-band]",
  );

  const clip = container.querySelector<HTMLElement>(
    "[data-composer-banner-band-clip]",
  );

  const content = container.querySelector<HTMLElement>(
    "[data-composer-banner-band-content]",
  );

  if (!band || !clip || !content) throw new Error("Missing banner band");
  expect(content.parentElement).toBe(clip);
  expect(clip.parentElement).toBe(band);

  let height = 40;
  vi.spyOn(content, "getBoundingClientRect").mockImplementation(
    () =>
      ({
        width: 320,
        height,
        top: 0,
        left: 0,
        right: 320,
        bottom: height,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect,
  );

  document.body.setAttribute("data-software-keyboard", "composer");
  height = 0;
  resizeObserver.trigger();

  expect(band.style.height).toBe("");
  expect(band.style.transition).toBe("");
});

it("avoids display: none inside body[data-software-keyboard=composer] and freezes closed drawers", () => {
  const panelsCss = readFileSync(
    resolve(import.meta.dirname, "composer-panels.css"),
    "utf8",
  );

  const keyboardSection = panelsCss.slice(
    panelsCss.indexOf('body[data-software-keyboard="composer"]'),
  );

  expect(keyboardSection.length).toBeGreaterThan(0);
  expect(keyboardSection).not.toMatch(/display:\s*none\b/u);
  expect(keyboardSection).toContain("grid-template-rows: 0fr");

  const appCss = readFileSync(
    resolve(import.meta.dirname, "../../app.css"),
    "utf8",
  );

  expect(appCss).toContain("body[data-software-keyboard-baseline]");
  expect(appCss).toContain("--omnyo-keyboard-baseline-height");
  expect(appCss).toContain("--omnyo-keyboard-baseline-safe-bottom");
  expect(appCss).toContain("[data-composer-banner-band-clip]");
});

it("renders panel summary text and tracks exact visible panel count across temporary open/close", () => {
  function Probe() {
    const { panelCount, isReserved } = useComposerPanelsState();

    return (
      <div
        data-testid="panel-probe"
        data-count={String(panelCount)}
        data-reserved={String(isReserved)}
      />
    );
  }

  const view = render(
    <Provider>
      <ComposerPanelsProvider reservedHeight={36}>
        <Probe />
        <ComposerPanel
          title="Glance"
          icon={null}
          status={<span data-testid="status">dot</span>}
          summary="Working · Running checks"
        >
          Progress
        </ComposerPanel>
        <ComposerPanel
          title="Dev servers"
          trigger="2"
          triggerLabel="2 servers"
          icon={null}
        >
          Web and API
        </ComposerPanel>
        <ComposerPanelSlot />
      </ComposerPanelsProvider>
    </Provider>,
  );

  const probe = screen.getByTestId("panel-probe");
  expect(probe.getAttribute("data-count")).toBe("1");
  expect(probe.getAttribute("data-reserved")).toBe("true");
  expect(
    view.container.querySelector("[data-panel-summary]")?.textContent,
  ).toBe("Working · Running checks");
  expect(view.container.querySelector("[data-panel-status]")?.textContent).toBe(
    "dot",
  );

  fireEvent.click(button("2 servers"));
  expect(probe.getAttribute("data-count")).toBe("1");
  fireEvent.click(button("Dev servers"));
  expect(probe.getAttribute("data-count")).toBe("1");
});
