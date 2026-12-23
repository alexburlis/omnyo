// @vitest-environment jsdom
import { ComposerToolbar } from "./ComposerToolbar";
import { ComposerRailExtras } from "./ComposerRailExtras";
import { Provider, createStore } from "jotai";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  ComposerPanelsProvider,
  ComposerPanel,
  ComposerPanelSlot,
  useComposerPanel,
} from "./ComposerPanels";

afterEach(() => {
  cleanup();
  localStorage.removeItem("omnyo.composer.openPanel");
  localStorage.removeItem("omnyo.composer.unpinned");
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
