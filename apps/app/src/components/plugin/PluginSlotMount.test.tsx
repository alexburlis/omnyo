// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { systemConfigQueryKey } from "@/hooks/queries/query-keys";
import { DEFAULT_SOLO_TEAM_ME, teamMeQueryKey } from "@/lib/team";
import { pluginCrashScope } from "@/lib/plugin-crash-log";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PluginSlotMount,
  resetAllCrashedPluginSlotsForTest,
  resetCrashedPluginSlots,
} from "./PluginSlotMount";
import { applyPluginCss, resetPluginCssForTest } from "@/lib/plugin-css";

function Bomb(): never {
  throw new Error("kaboom");
}

function Healthy() {
  return <div>healthy slot</div>;
}

describe("PluginSlotMount", () => {
  beforeEach(() => {
    resetAllCrashedPluginSlotsForTest();
    resetPluginCssForTest();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  beforeEach(() => {
    vi.spyOn(HTMLLinkElement.prototype, "sheet", "get").mockReturnValue(
      new CSSStyleSheet(),
    );
  });

  afterEach(() => {
    cleanup();
    resetPluginCssForTest();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps sibling slots alive through a sidebar crash and recovers through shared state and Reload", async () => {
    const { useState } = await import("react");
    const { atom, useAtomValue, getDefaultStore } = await import("jotai");
    const { fireEvent } = await import("@testing-library/react");
    const { renderSlot } = await import("@omnyo/plugin-sdk/testing/app");

    const { ThreadListPlaceholder } =
      await import("../sidebar/ThreadListPlaceholder");

    const readyAtom = atom(false);

    function OverlayController() {
      return null;
    }

    function Collector() {
      const ready = useAtomValue(readyAtom);

      return <div>{`collector ${ready ? "ready" : "closed"}`}</div>;
    }

    function SidebarContent() {
      if (!useAtomValue(readyAtom)) {
        throw new Error("Sidebar preferences could not be loaded.");
      }

      return <div>primary mounted</div>;
    }

    function Fixture() {
      const [attempt, setAttempt] = useState(0);

      return (
        <>
          <PluginSlotMount
            pluginId="chat-topics"
            slotKind="appOverlay"
            slotId="preferences-sync"
          >
            <OverlayController />
          </PluginSlotMount>
          <PluginSlotMount
            pluginId="chat-topics"
            slotKind="threadAction"
            slotId="collector"
          >
            <Collector />
          </PluginSlotMount>
          <PluginSlotMount
            key={attempt}
            pluginId="chat-topics"
            slotKind="threadList"
            slotId="topics"
            crashFallback={(thrown) => (
              <ThreadListPlaceholder
                state={{
                  kind: "crashed",
                  pluginTitle: "Chat Topics",
                  error: thrown?.message ?? "unknown",
                  onReload: () => {
                    resetCrashedPluginSlots("chat-topics");
                    setAttempt((value) => value + 1);
                  },
                }}
              />
            )}
          >
            <SidebarContent />
          </PluginSlotMount>
        </>
      );
    }

    const view = renderSlot(
      { component: Fixture },
      {},
      { pluginId: "chat-topics" },
    );

    try {
      await screen.findByText("Thread list plugin “Chat Topics” crashed.");
      expect(
        screen.getByText("Sidebar preferences could not be loaded."),
      ).toBeDefined();
      expect(screen.getByText("collector closed")).toBeDefined();
      expect(getDefaultStore().get(readyAtom)).toBe(false);
      expect(screen.queryByText("plugin chat-topics crashed")).toBeNull();

      act(() => {
        getDefaultStore().set(readyAtom, true);
      });

      expect(screen.getByText("collector ready")).toBeDefined();

      fireEvent.click(screen.getByRole("button", { name: "Reload" }));
      await screen.findByText("primary mounted");
      expect(screen.getByText("collector ready")).toBeDefined();
      expect(
        screen.queryByText("Thread list plugin “Chat Topics” crashed."),
      ).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it("collapses a throwing slot to a crash chip and keeps siblings alive", () => {
    render(
      <>
        <PluginSlotMount
          pluginId="broken"
          slotKind="homepageSection"
          slotId="a"
        >
          <Bomb />
        </PluginSlotMount>
        <PluginSlotMount pluginId="fine" slotKind="homepageSection" slotId="b">
          <Healthy />
        </PluginSlotMount>
      </>,
    );

    expect(screen.getByText("plugin broken crashed")).toBeDefined();
    expect(screen.getByText("healthy slot")).toBeDefined();
  });

  it("renders nothing after a crash when the fallback is explicitly null", () => {
    render(
      <PluginSlotMount
        pluginId="broken"
        slotKind="appOverlay"
        slotId="widget"
        crashFallback={null}
      >
        <Bomb />
      </PluginSlotMount>,
    );

    expect(screen.queryByText("plugin broken crashed")).toBeNull();
  });

  it.each(["navPanel", "navPanelSidebar", "navPanelFixedTab"])(
    "keeps %s visible through stalled styles and retries only the stylesheet",
    (slotKind) => {
      vi.useFakeTimers();
      applyPluginCss("demo", "/demo.css?h=slow");
      render(
        <PluginSlotMount pluginId="demo" slotKind={slotKind} slotId="board">
          <Healthy />
        </PluginSlotMount>,
      );
      expect(screen.getByText("healthy slot")).toBeDefined();
      act(() => vi.advanceTimersByTime(5_000));
      expect(screen.getByRole("alert").textContent).toMatch(
        /stylesheet.*5 seconds.*Error ID [a-f0-9]{32}/u,
      );
      expect(screen.getByText("healthy slot")).toBeDefined();
      fireEvent.click(
        screen.getByRole("button", { name: "Retry demo styles" }),
      );
      act(() => {
        document.head
          .querySelector('link[data-omnyo-plugin-css="demo"]')
          ?.dispatchEvent(new Event("load"));
      });
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByText("healthy slot")).toBeDefined();
    },
  );

  it("touches no crash storage for healthy renders and saves only the panel error ID and safe metadata", () => {
    const { queryClient, wrapper } = createQueryClientTestHarness();
    const host = "host-panel";
    const scope = pluginCrashScope(DEFAULT_SOLO_TEAM_ME, host)!;
    queryClient.setQueryData(teamMeQueryKey(), DEFAULT_SOLO_TEAM_ME);
    queryClient.setQueryData(systemConfigQueryKey(), { primaryHostId: host });
    const get = vi.spyOn(Storage.prototype, "getItem");
    const set = vi.spyOn(Storage.prototype, "setItem");

    const slot = (broken: boolean) => (
      <PluginSlotMount
        pluginId="demo"
        slotKind="navPanel"
        slotId="private-slot"
        instanceId="private-thread"
        crashResetKey="private-content"
      >
        {broken ? <Bomb /> : <Healthy />}
      </PluginSlotMount>
    );

    const { rerender } = render(slot(false), { wrapper });
    rerender(slot(false));
    expect(get).not.toHaveBeenCalledWith(scope);
    expect(set).not.toHaveBeenCalledWith(scope, expect.anything());
    rerender(slot(true));

    const errorId = screen
      .getByRole("alert")
      .textContent?.match(/[0-9a-f]{32}/u)?.[0];

    expect(errorId).toBeDefined();
    expect(JSON.parse(localStorage.getItem(scope) ?? "null")).toEqual([
      {
        pluginId: "demo",
        area: "Panel",
        kind: "Error",
        at: expect.any(Number),
        errorId,
      },
    ]);
    localStorage.removeItem(scope);
  });

  it("explains a panel render crash with an ID and remounts on retry", () => {
    let broken = true;

    function Panel() {
      if (broken) throw new Error("Cannot render the board");

      return <Healthy />;
    }

    render(
      <PluginSlotMount pluginId="demo" slotKind="navPanel" slotId="board">
        <Panel />
      </PluginSlotMount>,
    );
    expect(screen.getByRole("alert").textContent).toMatch(
      /Cannot render the board.*Error ID [a-f0-9]{32}/u,
    );
    broken = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry panel" }));
    expect(screen.getByText("healthy slot")).toBeDefined();
  });

  it("holds slot children behind the pending fallback until the plugin stylesheet loads", () => {
    applyPluginCss("demo", "/demo.css?h=v1");
    render(
      <PluginSlotMount
        pluginId="demo"
        slotKind="sidebarFooterItem"
        slotId="status"
        pendingFallback={<div>slot styles loading</div>}
      >
        <Healthy />
      </PluginSlotMount>,
    );

    expect(screen.getByText("slot styles loading")).toBeDefined();
    expect(screen.queryByText("healthy slot")).toBeNull();

    act(() => {
      document.head
        .querySelector('link[data-omnyo-plugin-css="demo"]')
        ?.dispatchEvent(new Event("load"));
    });

    expect(screen.getByText("healthy slot")).toBeDefined();
    expect(screen.queryByText("slot styles loading")).toBeNull();
  });

  it("never mounts unstyled content and recovers when the stylesheet is retried", () => {
    applyPluginCss("demo", "/demo.css?h=v1");
    render(
      <PluginSlotMount
        pluginId="demo"
        slotKind="messageDirective"
        slotId="card"
      >
        <Healthy />
      </PluginSlotMount>,
    );

    const finish = (type: "load" | "error") =>
      act(() => {
        document.head
          .querySelector('link[data-omnyo-plugin-css="demo"]')
          ?.dispatchEvent(new Event(type));
      });

    finish("error");
    expect(screen.queryByText("healthy slot")).toBeNull();
    finish("error");
    expect(screen.queryByText("healthy slot")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Retry demo styles" }));
    finish("load");
    expect(screen.getByText("healthy slot")).toBeDefined();
  });

  it("keeps one sheet through simultaneous mounts and a portal until the final route unmount", async () => {
    vi.useFakeTimers();
    applyPluginCss("demo", "/demo.css?h=v1");

    function PortalContent() {
      return createPortal(<div>portalled plugin content</div>, document.body);
    }

    const view = render(
      <>
        <PluginSlotMount pluginId="demo" slotKind="navPanel" slotId="main">
          <Healthy />
        </PluginSlotMount>
        <PluginSlotMount
          pluginId="demo"
          slotKind="threadPanelAction"
          slotId="details"
        >
          <PortalContent />
        </PluginSlotMount>
      </>,
    );

    const pluginSheets = () =>
      document.head.querySelectorAll('link[data-omnyo-plugin-css="demo"]');

    expect(pluginSheets()).toHaveLength(1);
    act(() => {
      pluginSheets()[0]?.dispatchEvent(new Event("load"));
    });
    expect(screen.getByText("portalled plugin content")).toBeDefined();

    view.rerender(
      <PluginSlotMount
        pluginId="demo"
        slotKind="threadPanelAction"
        slotId="details"
      >
        <PortalContent />
      </PluginSlotMount>,
    );
    expect(pluginSheets()).toHaveLength(1);

    view.unmount();
    await act(async () => {});
    expect(pluginSheets()).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    expect(pluginSheets()).toHaveLength(1);
    expect(pluginSheets()[0]?.getAttribute("media")).toBe("not all");
  });

  it("keeps a crashed slot instance disabled for the session across remounts", () => {
    const first = render(
      <PluginSlotMount pluginId="broken" slotKind="navPanel" slotId="board">
        <Bomb />
      </PluginSlotMount>,
    );

    const initialReason = screen.getByRole("alert").textContent;
    first.unmount();

    const childRender = vi.fn(() => <div>should not render</div>);

    function Child() {
      return childRender();
    }

    render(
      <PluginSlotMount pluginId="broken" slotKind="navPanel" slotId="board">
        <Child />
      </PluginSlotMount>,
    );
    expect(screen.getByRole("alert").textContent).toBe(initialReason);
    expect(childRender).not.toHaveBeenCalled();
  });

  it("re-enables a plugin's slots after resetCrashedPluginSlots (reload path)", () => {
    const first = render(
      <PluginSlotMount pluginId="broken" slotKind="navPanel" slotId="board">
        <Bomb />
      </PluginSlotMount>,
    );

    first.unmount();
    resetCrashedPluginSlots("broken");

    render(
      <PluginSlotMount pluginId="broken" slotKind="navPanel" slotId="board">
        <Healthy />
      </PluginSlotMount>,
    );
    expect(screen.getByText("healthy slot")).toBeDefined();
  });
});
