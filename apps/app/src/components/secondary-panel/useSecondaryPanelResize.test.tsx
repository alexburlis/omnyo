// @vitest-environment jsdom

import {
  mockPanelMeasurements,
  panelWidthPercent,
} from "@/test/mocks/resizable-panels";
import { act, cleanup, render, screen } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { Panel, Group } from "react-resizable-panels";
import { afterEach, expect, it, vi } from "vitest";
import {
  PREVIEW_SECONDARY_PANEL_WIDTH_PERCENT,
  secondaryPanelWidthPercentAtom,
  widenSecondaryPanelForPreviewAtom,
} from "./threadSecondaryPanelAtoms";
import { useSecondaryPanelResize } from "./useSecondaryPanelResize";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("sizes a lazily mounted surface from its clamped panel instead of the saved width", () => {
  mockPanelMeasurements();
  let notify = () => {};

  vi.stubGlobal(
    "ResizeObserver",
    class {
      callback: (entries: ResizeObserverEntry[]) => void;
      constructor(callback: (entries: ResizeObserverEntry[]) => void) {
        this.callback = callback;
      }
      observe(target: HTMLElement) {
        if (target.id !== "secondary") return;
        notify = () => {
          this.callback([
            {
              target,
              contentRect: target.getBoundingClientRect(),
              borderBoxSize: [
                { inlineSize: target.offsetWidth, blockSize: 600 },
              ],
              contentBoxSize: [],
              devicePixelContentBoxSize: [],
            },
          ]);
        };
      }
      unobserve() {}
      disconnect() {}
    },
  );

  function LoadedPanel() {
    const {
      secondaryPanelRef,
      secondaryResizablePanelRef,
      handleSecondaryPanelResize,
    } = useSecondaryPanelResize({
      isConversationCollapsed: false,
      isSecondaryPanelOpen: true,
      onPanelWidthChange: () => {},
      panelId: "secondary",
      renderAsDrawer: false,
    });

    return (
      <Panel
        id="secondary"
        panelRef={secondaryResizablePanelRef}
        minSize="30%"
        maxSize="70%"
        defaultSize="90%"
        onResize={handleSecondaryPanelResize}
      >
        <aside ref={secondaryPanelRef} data-testid="surface" />
      </Panel>
    );
  }

  function Harness({ loaded }: { loaded: boolean }) {
    return (
      <Group orientation="horizontal">
        <Panel id="main" minSize="30%" defaultSize="10%" />
        {loaded ? (
          <LoadedPanel />
        ) : (
          <Panel id="secondary" minSize="30%" maxSize="70%" defaultSize="90%" />
        )}
      </Group>
    );
  }

  const { rerender } = render(<Harness loaded={false} />);
  rerender(<Harness loaded />);
  const surface = screen.getByTestId("surface");
  expect(panelWidthPercent(screen.getByTestId("secondary"))).toBeCloseTo(70);
  act(notify);
  expect(surface.style.getPropertyValue("--secondary-swipe-width")).toBe(
    "70cqw",
  );
  const setProperty = vi.spyOn(surface.style, "setProperty");
  rerender(<Harness loaded />);
  act(notify);
  expect(setProperty).not.toHaveBeenCalled();
});

it("grows an open panel to the preview width and never shrinks a wider one", () => {
  mockPanelMeasurements();
  const store = createStore();
  store.set(secondaryPanelWidthPercentAtom, 40);

  function OpenPanel({ collapsed }: { collapsed: boolean }) {
    const {
      secondaryPanelRef,
      secondaryResizablePanelRef,
      handleSecondaryPanelResize,
    } = useSecondaryPanelResize({
      isConversationCollapsed: collapsed,
      isSecondaryPanelOpen: true,
      onPanelWidthChange: () => {},
      panelId: "secondary",
      renderAsDrawer: false,
    });

    return (
      <Group orientation="horizontal">
        <Panel id="main" minSize="20%" defaultSize="60%" />
        <Panel
          id="secondary"
          panelRef={secondaryResizablePanelRef}
          minSize="20%"
          maxSize="80%"
          defaultSize="40%"
          onResize={handleSecondaryPanelResize}
        >
          <aside ref={secondaryPanelRef} data-testid="surface" />
        </Panel>
      </Group>
    );
  }

  const panelSize = () => panelWidthPercent(screen.getByTestId("secondary"));

  const { rerender } = render(
    <Provider store={store}>
      <OpenPanel collapsed={false} />
    </Provider>,
  );

  expect(panelSize()).toBeCloseTo(40);
  act(() => store.set(widenSecondaryPanelForPreviewAtom));
  expect(store.get(secondaryPanelWidthPercentAtom)).toBe(
    PREVIEW_SECONDARY_PANEL_WIDTH_PERCENT,
  );
  expect(panelSize()).toBeCloseTo(60);
  act(() => store.set(secondaryPanelWidthPercentAtom, 75));
  act(() => store.set(widenSecondaryPanelForPreviewAtom));
  expect(store.get(secondaryPanelWidthPercentAtom)).toBe(75);
  expect(panelSize()).toBeCloseTo(75);
  rerender(
    <Provider store={store}>
      <OpenPanel collapsed />
    </Provider>,
  );
  act(() => store.set(secondaryPanelWidthPercentAtom, 30));
  expect(panelSize()).toBeCloseTo(75);
});
