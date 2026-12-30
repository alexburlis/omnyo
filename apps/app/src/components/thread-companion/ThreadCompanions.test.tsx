// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installControlledResizeObserver } from "@/test/mocks/browser-apis";
import type { ExperimentalThreadCompanionProps } from "@omnyo/plugin-sdk";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { chatWidthPreferenceAtom } from "@/lib/chat-width-preference";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  ComposerPanelSlot,
  ComposerPanelsProvider,
} from "@/components/promptbox/ComposerPanels";
import {
  ThreadCompanionHost,
  ThreadCompanionToolbarSlot,
  ThreadCompanionInlineSlot,
  ThreadPaneTopOverlay,
} from "./ThreadCompanions";

function Companion({ threadId, placement }: ExperimentalThreadCompanionProps) {
  const [count, setCount] = useState(0);

  return (
    <button type="button" onClick={() => setCount((value) => value + 1)}>
      {`${threadId} ${placement} ${count}`}
    </button>
  );
}

function registerCompanion() {
  setPluginSlotRegistrations(
    "glance",
    makePluginRegistrationSet({
      threadCompanions: [
        { id: "card", title: "Glance", icon: "GridView", component: Companion },
      ],
    }),
  );
}

let activeResizeObserver: ReturnType<
  typeof installControlledResizeObserver
> | null = null;

function givePaneWidth(width: number) {
  const measure = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      return this.dataset.threadPaneTopOverlay === undefined
        ? measure.call(this)
        : new DOMRect(0, 0, width, 0);
    },
  );
  activeResizeObserver = installControlledResizeObserver();
}

function flushPaneWidth(width: number) {
  const observer = activeResizeObserver;

  if (!observer) return;

  const strip = document.querySelector<HTMLElement>(
    "[data-thread-pane-top-overlay]",
  );

  if (!strip) return;

  act(() => {
    observer.trigger([
      {
        target: strip,
        borderBoxSize: [{ inlineSize: width, blockSize: 0 }],
        contentRect: new DOMRect(0, 0, width, 0),
      } as unknown as ResizeObserverEntry,
    ]);
  });
}

function Pane({
  compact,
  focused,
  secondaryPanelOpen,
  reservedInlineHeight,
}: {
  compact: boolean;
  focused: boolean;
  secondaryPanelOpen?: boolean;
  reservedInlineHeight?: number;
}) {
  return (
    <CompactViewportOverrideProvider isCompactViewport={compact}>
      <ThreadCompanionHost
        threadId="thr_1"
        projectId="proj_1"
        focused={focused}
        secondaryPanelOpen={secondaryPanelOpen}
        reservedInlineHeight={reservedInlineHeight}
      >
        <header>
          <ThreadCompanionToolbarSlot />
        </header>
        <ThreadPaneTopOverlay goal={null} goalShown={false} />
        <ThreadCompanionInlineSlot />
      </ThreadCompanionHost>
    </CompactViewportOverrideProvider>
  );
}

function renderPane({
  compact = false,
  focused = true,
}: { compact?: boolean; focused?: boolean } = {}) {
  const store = createStore();

  const wrap = (pane: {
    compact: boolean;
    focused: boolean;
    secondaryPanelOpen?: boolean;
  }) => (
    <JotaiProvider store={store}>
      <>
        <Pane {...pane} />
      </>
    </JotaiProvider>
  );

  const { rerender } = render(wrap({ compact, focused }));

  const strip = document.querySelector<HTMLElement>(
    "[data-thread-pane-top-overlay]",
  );

  if (strip && activeResizeObserver) {
    flushPaneWidth(strip.getBoundingClientRect().width);
  }

  const toolbar = document.querySelector<HTMLElement>(
    "[data-thread-companion-toolbar]",
  );

  if (!toolbar) throw new Error("Expected the header toolbar slot");

  return {
    store,
    aside: () =>
      document.querySelector<HTMLElement>("[data-thread-companion-aside]")!,
    inline: () =>
      document.querySelector<HTMLElement>("[data-thread-companion-inline]")!,
    toolbar,
    rerender: (pane: {
      compact: boolean;
      focused: boolean;
      secondaryPanelOpen?: boolean;
    }) => rerender(wrap(pane)),
  };
}

afterEach(() => {
  cleanup();
  activeResizeObserver = null;
  resetPluginSlotStoreForTest();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
  document.body.replaceChildren();
});

describe("thread companions", () => {
  it("folds into the header when the pane has no room beside the chat", () => {
    registerCompanion();
    givePaneWidth(1200);
    const { aside, toolbar } = renderPane();

    expect(within(toolbar).getByRole("button").textContent).toBe(
      "thr_1 toolbar 0",
    );
    expect(aside().childElementCount).toBe(0);
  });

  it("clips a toolbar companion so it cannot overlap the header actions", () => {
    registerCompanion();
    givePaneWidth(1200);
    const { toolbar } = renderPane();

    expect(toolbar.classList).toContain("overflow-x-clip");
  });

  it("floats beside the chat when there is room and keeps its state when it moves", () => {
    registerCompanion();
    givePaneWidth(1600);
    const { aside, inline, toolbar, rerender } = renderPane();

    expect(aside().style.right).toBe("16px");
    fireEvent.click(within(aside()).getByRole("button"));
    expect(within(aside()).getByRole("button").textContent).toBe(
      "thr_1 aside 1",
    );
    expect(toolbar.childElementCount).toBe(0);

    rerender({ compact: false, focused: true, secondaryPanelOpen: true });
    expect(aside().childElementCount).toBe(0);
    expect(within(toolbar).getByRole("button").textContent).toBe(
      "thr_1 toolbar 1",
    );
    rerender({ compact: true, focused: true });
    expect(aside().childElementCount).toBe(0);
    expect(within(inline()).getByRole("button").textContent).toBe(
      "thr_1 inline 1",
    );
  });

  it("adds no title bar toggle of its own", () => {
    registerCompanion();
    givePaneWidth(1200);
    renderPane();

    expect(screen.queryByRole("button", { name: "Glance" })).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("renders above the composer on a compact viewport", () => {
    registerCompanion();
    givePaneWidth(1600);
    const { aside, inline, toolbar } = renderPane({ compact: true });

    expect(within(inline()).getByRole("button").textContent).toBe(
      "thr_1 inline 0",
    );
    expect(aside().childElementCount).toBe(0);
    expect(toolbar.childElementCount).toBe(0);
  });

  it("leaves the toolbar to the focused pane", () => {
    registerCompanion();
    givePaneWidth(1200);
    const { toolbar } = renderPane({ focused: false });

    expect(toolbar.childElementCount).toBe(0);
    expect(screen.queryByText(/^thr_1/)).toBeNull();
  });

  it("renders nothing when no plugin registers a companion", () => {
    renderPane();

    expect(screen.queryByRole("button")).toBeNull();
  });
});

it("repositions for live width preferences without a resize, preserving companion state", () => {
  registerCompanion();
  givePaneWidth(2000);
  const { aside, toolbar, store } = renderPane();
  fireEvent.click(within(aside()).getByRole("button"));
  act(() => store.set(chatWidthPreferenceAtom, "full"));
  flushPaneWidth(2000);
  expect(within(toolbar).getByRole("button").textContent).toBe(
    "thr_1 toolbar 1",
  );
  expect(aside().childElementCount).toBe(0);
  act(() => store.set(chatWidthPreferenceAtom, 600));
  flushPaneWidth(2000);
  expect(within(aside()).getByRole("button").textContent).toBe("thr_1 aside 1");
});

it("re-measures pane width when ResizeObserver reports growth from 0", () => {
  registerCompanion();
  let currentWidth = 0;
  const measure = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      return this.dataset.threadPaneTopOverlay === undefined
        ? measure.call(this)
        : new DOMRect(0, 0, currentWidth, 0);
    },
  );
  activeResizeObserver = installControlledResizeObserver();

  const { aside, toolbar, rerender } = renderPane({ focused: true });
  expect(within(toolbar).getByRole("button").textContent).toBe(
    "thr_1 toolbar 0",
  );

  currentWidth = 1600;
  rerender({ compact: true, focused: true });
  rerender({ compact: false, focused: true });
  flushPaneWidth(currentWidth);
  expect(within(aside()).getByRole("button").textContent).toBe("thr_1 aside 0");
});

it("reserves inline companion height only when requested", () => {
  const unreserved = render(<Pane compact focused />);

  const unreservedSlot = unreserved.container.querySelector<HTMLElement>(
    "[data-thread-companion-inline]",
  )!;

  expect(unreservedSlot.dataset.threadCompanionInlineReserved).toBeUndefined();
  expect(unreservedSlot.style.minHeight).toBe("");
  expect(unreservedSlot.className).toContain("empty:hidden");
  unreserved.unmount();

  const reserved = render(<Pane compact focused reservedInlineHeight={52.5} />);

  const reservedSlot = reserved.container.querySelector<HTMLElement>(
    "[data-thread-companion-inline]",
  )!;

  expect(reservedSlot.dataset.threadCompanionInlineReserved).toBe("true");
  expect(reservedSlot.style.minHeight).toBe("52.5px");
  expect(reservedSlot.className).not.toContain("empty:hidden");
});

it("keeps panel-based companions mounted in unfocused split panes without leaking non-panel companions into the toolbar", () => {
  function PanelCompanion({
    threadId,
    experimental_panel: Panel,
  }: ExperimentalThreadCompanionProps) {
    if (!Panel) return null;

    return (
      <Panel title="Glance" icon={null}>
        <div>{`Panel ${threadId}`}</div>
      </Panel>
    );
  }

  function ToolbarOnlyCompanion({
    placement,
  }: ExperimentalThreadCompanionProps) {
    if (placement === "toolbar") return null;

    return <div>ToolbarOnly</div>;
  }

  setPluginSlotRegistrations(
    "glance-panel",
    makePluginRegistrationSet({
      threadCompanions: [
        {
          id: "card",
          title: "Glance",
          icon: "GridView",
          component: PanelCompanion,
        },
        {
          id: "other",
          title: "Other",
          icon: "Terminal",
          component: ToolbarOnlyCompanion,
        },
      ],
    }),
  );
  givePaneWidth(1200);

  const { container } = render(
    <JotaiProvider store={createStore()}>
      <ComposerPanelsProvider>
        <CompactViewportOverrideProvider isCompactViewport={false}>
          <ThreadCompanionHost
            threadId="thr_split"
            projectId="proj_1"
            focused={false}
          >
            <header>
              <ThreadCompanionToolbarSlot />
            </header>
            <ThreadPaneTopOverlay goal={null} goalShown={false} />
            <ComposerPanelSlot />
          </ThreadCompanionHost>
        </CompactViewportOverrideProvider>
      </ComposerPanelsProvider>
    </JotaiProvider>,
  );

  expect(
    container.querySelector('[data-panel-toggle="Glance"]'),
  ).not.toBeNull();
  expect(
    container.querySelector("[data-thread-companion-toolbar]")
      ?.childElementCount,
  ).toBe(0);
  expect(screen.queryByText("ToolbarOnly")).toBeNull();
});
