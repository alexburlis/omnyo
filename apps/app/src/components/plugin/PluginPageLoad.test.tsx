// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppPageHeader } from "@/components/layout/AppPageHeader";
import { SidebarProvider } from "@/components/ui/sidebar.js";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import {
  ROUTE_NAVIGATION_INDICATOR_MIN_VISIBLE_MS,
  ROUTE_NAVIGATION_INDICATOR_REVEAL_DELAY_MS,
} from "@/components/ui/route-navigation-indicator";
import { MOTION_DURATION_MS } from "@omnyo/shared-ui/motion";
import { PageRefreshActivityProvider } from "@/lib/page-refresh-activity";
import {
  applyPluginCss,
  resetPluginCssForTest,
  warmPluginCss,
} from "@/lib/plugin-css";
import { usePluginResource } from "@/lib/plugin-resource";
import { useRpc, useSettings } from "@/lib/plugin-sdk-hooks";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { PluginPageLoad } from "./PluginPageLoad";
import { PluginSlotMount } from "./PluginSlotMount";

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  let reject!: (reason?: unknown) => void;

  const promise = new Promise<Value>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return { promise, resolve, reject };
}

function mockParsedStylesheet() {
  vi.spyOn(HTMLLinkElement.prototype, "sheet", "get").mockReturnValue(
    new CSSStyleSheet(),
  );
}

afterEach(() => {
  cleanup();
  resetPluginCssForTest();
  resetPluginSlotStoreForTest();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PluginPageLoad", () => {
  it("renders optimistically while useRpc, usePluginResource, and useSettings load and shows delayed updating UI", async () => {
    vi.useFakeTimers();

    const resourceDeferred = deferred<string>();
    const settingsDeferred = deferred<Response>();
    const rpcDeferred = deferred<Response>();

    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input);

        if (url.includes("/rpc/")) {
          return rpcDeferred.promise;
        }

        return settingsDeferred.promise;
      }),
    );

    setPluginSlotRegistrations(
      "demo",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "demo",
            title: "Demo",
            icon: "Github",
            path: "demo",
            component: () => null,
          },
        ],
      }),
    );

    function PanelBody() {
      const resource = usePluginResource({
        key: ["items"],
        load: () => resourceDeferred.promise,
      });

      const settings = useSettings();
      const rpc = useRpc();

      return (
        <div>
          <span>Optimistic shell</span>
          <span>{resource.data ?? "cached-empty"}</span>
          <span>
            {settings.isLoading ? "settings-pending" : "settings-ready"}
          </span>
          <button
            type="button"
            onClick={() => {
              void rpc.call("refresh");
            }}
          >
            Trigger RPC
          </button>
        </div>
      );
    }

    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();

    render(
      <MemoryRouter>
        <QueryClientWrapper>
          <TooltipProvider>
            <SidebarProvider>
              <PageRefreshActivityProvider>
                <AppPageHeader center={<h1>Demo</h1>} />
                <PluginPageLoad pluginId="demo">
                  <PluginSlotMount
                    pluginId="demo"
                    slotKind="navPanel"
                    slotId="demo"
                  >
                    <PanelBody />
                  </PluginSlotMount>
                </PluginPageLoad>
              </PageRefreshActivityProvider>
            </SidebarProvider>
          </TooltipProvider>
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    expect(screen.getByText("Optimistic shell")).toBeTruthy();
    expect(
      screen.queryByRole("status", { name: "Loading plugin panel" }),
    ).toBeNull();
    expect(screen.queryByTestId("page-updating-badge")).toBeNull();
    expect(screen.queryByTestId("page-updating-bar")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        ROUTE_NAVIGATION_INDICATOR_REVEAL_DELAY_MS,
      );
    });

    expect(screen.getByTestId("page-updating-badge").textContent).toContain(
      "Updating",
    );
    expect(screen.getByTestId("page-updating-bar")).toBeTruthy();

    await act(async () => {
      resourceDeferred.resolve("loaded-items");
      settingsDeferred.resolve(
        new Response(JSON.stringify({ values: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      await vi.advanceTimersByTimeAsync(1);
    });

    expect(screen.getByText("loaded-items")).toBeTruthy();
    expect(screen.getByTestId("page-updating-badge")).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        ROUTE_NAVIGATION_INDICATOR_MIN_VISIBLE_MS,
      );
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOTION_DURATION_MS.fast);
    });

    expect(screen.queryByTestId("page-updating-badge")).toBeNull();
    expect(screen.queryByTestId("page-updating-bar")).toBeNull();

    await act(async () => {
      screen.getByRole("button", { name: "Trigger RPC" }).click();
      await vi.advanceTimersByTimeAsync(
        ROUTE_NAVIGATION_INDICATOR_REVEAL_DELAY_MS,
      );
    });

    expect(screen.getByTestId("page-updating-badge")).toBeTruthy();

    await act(async () => {
      rpcDeferred.resolve(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      await vi.advanceTimersByTimeAsync(1);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        ROUTE_NAVIGATION_INDICATOR_MIN_VISIBLE_MS,
      );
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(MOTION_DURATION_MS.fast);
    });

    expect(screen.queryByTestId("page-updating-badge")).toBeNull();
  });

  it("reveals registered panels on the first render with cold or warm styles", () => {
    setPluginSlotRegistrations(
      "styled",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "styled",
            title: "Styled",
            icon: "Github",
            path: "styled",
            component: () => null,
          },
        ],
      }),
    );

    applyPluginCss("styled", "/styled.css?h=1");
    const { wrapper: QueryClientWrapper } = createQueryClientTestHarness();

    const { rerender } = render(
      <MemoryRouter>
        <QueryClientWrapper>
          <PluginPageLoad pluginId="styled">
            <PluginSlotMount
              pluginId="styled"
              slotKind="navPanel"
              slotId="styled"
            >
              <div>Styled body</div>
            </PluginSlotMount>
          </PluginPageLoad>
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    const surface = document.querySelector("[aria-busy]")!;
    expect(surface.getAttribute("aria-busy")).toBe("false");
    expect(
      screen.getByText("Styled body").closest('[style*="hidden"]'),
    ).toBeNull();

    mockParsedStylesheet();
    act(() => {
      document.head
        .querySelector('link[data-omnyo-plugin-css="styled"]')
        ?.dispatchEvent(new Event("load"));
    });
    rerender(
      <MemoryRouter>
        <QueryClientWrapper>
          <PluginPageLoad key="warm" pluginId="styled">
            <PluginSlotMount
              pluginId="styled"
              slotKind="navPanel"
              slotId="styled"
            >
              <div>Styled body</div>
            </PluginSlotMount>
          </PluginPageLoad>
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    expect(document.querySelector('[aria-busy="false"]')).toBeTruthy();

    resetPluginCssForTest();
    applyPluginCss("warm-only", "/warm.css?h=1");
    warmPluginCss("warm-only");
    mockParsedStylesheet();
    act(() => {
      document.head
        .querySelector('link[data-omnyo-plugin-css="warm-only"]')
        ?.dispatchEvent(new Event("load"));
    });

    cleanup();
    setPluginSlotRegistrations(
      "warm-only",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "warm-only",
            title: "Warm",
            icon: "Github",
            path: "warm",
            component: () => null,
          },
        ],
      }),
    );

    render(
      <MemoryRouter>
        <QueryClientWrapper>
          <PluginPageLoad pluginId="warm-only">
            <PluginSlotMount
              pluginId="warm-only"
              slotKind="navPanel"
              slotId="warm-only"
            >
              <div>Pre-warmed body</div>
            </PluginSlotMount>
          </PluginPageLoad>
        </QueryClientWrapper>
      </MemoryRouter>,
    );

    const warmSurface = document.querySelector("[aria-busy]")!;
    expect(warmSurface.getAttribute("aria-busy")).toBe("false");
    expect(screen.getByText("Pre-warmed body")).toBeTruthy();
  });
});
