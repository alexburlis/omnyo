// @vitest-environment jsdom

import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { makeTerminalSession } from "@/test/fixtures/terminal-sessions";
import { applyTerminalSessionMissing } from "@/hooks/cache-owners/terminal-cache-owner";
import { QueryClient } from "@tanstack/react-query";
import {
  TERMINAL_RESIZE_DEBOUNCE_MS,
  ThreadTerminalView,
} from "./ThreadTerminalView";

const state = vi.hoisted(() => ({
  webglCreated: 0,
  webglDisposed: 0,
  transports: [] as Array<{
    dispose: ReturnType<typeof vi.fn>;
    sendResize: ReturnType<typeof vi.fn>;
    setVisible: ReturnType<typeof vi.fn>;
    start: ReturnType<typeof vi.fn>;
    suspend: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: { generalSettings: { terminalCopyOnSelect: false } },
  }),
}));

vi.mock("@/components/commands/AppCommandProvider", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/commands/AppCommandProvider")
  >()),
  useAppCommandKeyDispatch: () => () => false,
}));

vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    constructor() {
      state.webglCreated += 1;
    }
    activate() {}
    dispose() {
      state.webglDisposed += 1;
    }
    onContextLoss() {
      return { dispose: () => {} };
    }
  },
}));

vi.mock("@omnyo/client-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@omnyo/client-core")>()),
  TerminalWebSocketTransport: class {
    dispose = vi.fn();
    sendResize = vi.fn();
    setVisible = vi.fn();
    start = vi.fn();
    suspend = vi.fn();
    constructor() {
      state.transports.push(this);
    }
    acknowledgeOutput() {}
    sendInput() {}
  },
}));

const session = makeTerminalSession({ status: "running" });

beforeEach(() => {
  state.webglCreated = 0;
  state.webglDisposed = 0;
  state.transports = [];
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    measureText: (text: string) => ({ width: text.length * 9 }),
  } as unknown as CanvasRenderingContext2D);
});

afterEach(() => {
  cleanup();
  applyTerminalSessionMissing({
    queryClient: new QueryClient(),
    terminalId: session.id,
  });
  vi.restoreAllMocks();
});

it("disposes WebGL when hidden behind maximize and restores it on un-maximize", async () => {
  const view = render(
    <div data-split-pane-id="pane-2">
      <ThreadTerminalView autoFocus={false} isPanelOpen session={session} />
    </div>,
  );

  await waitFor(() => {
    expect(state.webglCreated).toBe(1);
    expect(state.webglDisposed).toBe(0);
  });

  const pane = view.container.querySelector<HTMLElement>(
    "[data-split-pane-id]",
  )!;

  const transport = state.transports[0]!;

  await act(async () => {
    pane.setAttribute("data-hidden-by-maximize", "true");
    await Promise.resolve();
  });

  await waitFor(() => {
    expect(state.webglDisposed).toBe(1);
  });
  expect(transport.setVisible).toHaveBeenLastCalledWith(false);

  await act(async () => {
    pane.removeAttribute("data-hidden-by-maximize");
    await Promise.resolve();
  });

  await waitFor(() => {
    expect(state.webglCreated).toBe(2);
  });
  expect(transport.setVisible).toHaveBeenLastCalledWith(true);
});

it("disposes and restores WebGL when the occluded prop toggles", async () => {
  const view = render(
    <ThreadTerminalView
      autoFocus={false}
      isPanelOpen
      occluded={false}
      session={session}
    />,
  );

  await waitFor(() => {
    expect(state.webglCreated).toBe(1);
  });

  view.rerender(
    <ThreadTerminalView
      autoFocus={false}
      isPanelOpen
      occluded
      session={session}
    />,
  );

  await waitFor(() => {
    expect(state.webglDisposed).toBe(1);
  });

  view.rerender(
    <ThreadTerminalView
      autoFocus={false}
      isPanelOpen
      occluded={false}
      session={session}
    />,
  );

  await waitFor(() => {
    expect(state.webglCreated).toBe(2);
  });
});

it("debounces continuous ResizeObserver fits and fits immediately on visibility restore", async () => {
  let resizeCallback: ResizeObserverCallback | undefined;

  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        resizeCallback = callback;
      }
      observe() {}
      disconnect() {}
    },
  );

  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    value: 640,
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    value: 360,
  });

  try {
    const view = render(
      <ThreadTerminalView
        autoFocus={false}
        isPanelOpen
        occluded={false}
        session={session}
      />,
    );

    await waitFor(() => {
      expect(state.transports[0]?.sendResize).toHaveBeenCalledTimes(1);
      expect(resizeCallback).toBeDefined();
    });

    const transport = state.transports[0]!;
    vi.useFakeTimers();

    const notifyResize = (width: number) => {
      act(() => {
        resizeCallback?.(
          [
            {
              contentRect: { width, height: 360 },
            } as unknown as ResizeObserverEntry,
          ],
          {} as ResizeObserver,
        );
      });
    };

    notifyResize(600);
    notifyResize(580);
    notifyResize(560);
    expect(transport.sendResize).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(TERMINAL_RESIZE_DEBOUNCE_MS - 1);
    });
    expect(transport.sendResize).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(transport.sendResize).toHaveBeenCalledTimes(2);

    view.rerender(
      <ThreadTerminalView
        autoFocus={false}
        isPanelOpen
        occluded
        session={session}
      />,
    );
    view.rerender(
      <ThreadTerminalView
        autoFocus={false}
        isPanelOpen
        occluded={false}
        session={session}
      />,
    );

    expect(transport.sendResize).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
