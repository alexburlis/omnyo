// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PluginPanelView } from "./PluginPanelView";
import {
  beginPluginFrontendDiscoveryPass,
  resetPluginFrontendBootStateForTest,
  settlePluginFrontendDiscoveryPlugin,
  setPluginFrontendActiveIds,
  markPluginFrontendBootStarted,
  handlePluginFrontendBootError,
  readPluginStartup,
  markPluginFrontendsSettled,
  setPluginFrontendErrors,
} from "@/lib/plugin-frontend-boot-state";
import {
  identifyPluginError,
  PLUGIN_READ_DEADLINE_MS,
} from "@/lib/plugin-request-error";

const mocks = vi.hoisted(() => ({
  panels: [] as Array<{
    pluginId: string;
    path: string;
    id: string;
    generation: number;
    component: () => React.ReactNode;
  }>,
  boot: vi.fn(async () => {}),
  reconcile: vi.fn(),
}));

vi.mock("@/components/approvals/AutomationApprovals", () => ({
  AutomationApprovals: ({ surface }: { surface: string }) => (
    <div>Approvals in {surface}</div>
  ),
}));

vi.mock("@/lib/plugin-slots", () => ({
  usePluginSlots: () => ({ navPanels: mocks.panels }),
}));

vi.mock("@/lib/plugin-frontend-lazy", () => ({
  retryPluginFrontends: mocks.boot,
  bootPluginFrontends: mocks.boot,
}));

vi.mock("@/components/plugin/PluginPageLoad", () => ({
  PluginPageLoad: ({ children }: { children: React.ReactNode }) => children,
  PluginPanelLoading: () => <div>Loading plugin</div>,
}));

vi.mock("@/components/plugin/PluginSlotMount", () => ({
  PluginSlotMount: ({ children }: { children: React.ReactNode }) => children,
}));

function view() {
  return (
    <MemoryRouter>
      <PluginPanelView pluginId="sample" panelPath="work" subPath="" />
    </MemoryRouter>
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetPluginFrontendBootStateForTest();
  mocks.panels = [];
  vi.clearAllMocks();
});

it("hosts approvals only on the Inbox route, independently of plugin readiness", () => {
  const inbox = () => (
    <MemoryRouter>
      <PluginPanelView pluginId="chat-topics" panelPath="inbox" subPath="" />
    </MemoryRouter>
  );

  const mounted = render(inbox());
  expect(screen.getByText("Loading plugin")).toBeDefined();
  const approvals = screen.getByText("Approvals in inbox");
  mocks.panels = [
    {
      pluginId: "chat-topics",
      path: "inbox",
      id: "inbox",
      generation: 1,
      component: () => <div>Chat decisions</div>,
    },
  ];
  mounted.rerender(inbox());
  expect(screen.getByText("Approvals in inbox")).toBe(approvals);
  expect(approvals.nextElementSibling).toBe(screen.getByText("Chat decisions"));
  mounted.rerender(view());
  expect(screen.queryByText("Approvals in inbox")).toBeNull();
});

describe("missing plugin panels", () => {
  it("identifies an active frontend missing its panel while leaving uninstalled routes unavailable", () => {
    markPluginFrontendsSettled();
    const mounted = render(view());
    expect(
      screen.getByText("This plugin panel is not available"),
    ).toBeDefined();
    act(() => setPluginFrontendActiveIds(new Set(["sample"])));
    expect(screen.getByRole("alert").textContent).toContain(
      "did not register panel work",
    );
    expect(screen.getByRole("alert").textContent).toContain("Error ID");
    expect(screen.getByRole("button", { name: "Try again" })).toBeDefined();
    mounted.unmount();
  });

  it("offers retry while a slow startup is still loading", async () => {
    vi.useFakeTimers();
    markPluginFrontendBootStarted();

    const startup = readPluginStartup(
      new Promise(() => {}),
      "Plugin inventory",
      15_000,
      vi.fn(),
    ).catch(handlePluginFrontendBootError);

    render(view());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
      await startup;
    });
    expect(screen.getByText("Loading plugin")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(mocks.boot).toHaveBeenCalledOnce();
  });

  it("re-enables retry when the runtime load stalls", async () => {
    vi.useFakeTimers();
    mocks.boot.mockImplementationOnce(() => new Promise(() => {}));
    setPluginFrontendErrors(
      new Map([
        [
          "sample",
          identifyPluginError(
            "sample",
            "frontend",
            new Error("Unavailable"),
            "frontend",
          ),
        ],
      ]),
    );
    render(view());
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      screen
        .getByRole("button", { name: "Try again" })
        .hasAttribute("disabled"),
    ).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PLUGIN_READ_DEADLINE_MS);
    });
    expect(
      screen
        .getByRole("button", { name: "Try again" })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("ignores an old route's retry failure", async () => {
    let rejectRetry: (cause: unknown) => void = () => {};

    mocks.boot.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectRetry = reject;
        }),
    );
    setPluginFrontendErrors(
      new Map([
        [
          "sample",
          identifyPluginError(
            "sample",
            "frontend",
            new Error("old failure"),
            "frontend",
          ),
        ],
      ]),
    );
    const mounted = render(view());
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await act(async () => {
      await Promise.resolve();
    });
    mounted.rerender(
      <MemoryRouter>
        <PluginPanelView pluginId="next" panelPath="other" subPath="" />
      </MemoryRouter>,
    );
    await act(async () => {
      rejectRetry(new Error("late failure"));
    });
    expect(screen.queryByText(/late failure/)).toBeNull();
    expect(screen.getByText("Loading plugin")).toBeDefined();
  });

  it("waits for startup discovery before timing a missing panel", async () => {
    vi.useFakeTimers();
    markPluginFrontendBootStarted();
    render(view());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_200);
    });
    expect(screen.getByText("Loading plugin")).toBeDefined();
    act(() => markPluginFrontendsSettled());
    expect(
      screen.getByText("This plugin panel is not available"),
    ).toBeDefined();
  });

  it("waits for its pending bundle before timing a missing panel", () => {
    vi.useFakeTimers();
    markPluginFrontendBootStarted();
    const passToken = Symbol();
    beginPluginFrontendDiscoveryPass({
      passToken,
      startingPluginIds: new Set(),
      pendingEagerPluginIds: new Set(["sample", "other"]),
    });
    render(view());
    act(() => {
      vi.advanceTimersByTime(6_000);
    });
    expect(screen.getByText("Loading plugin")).toBeDefined();

    act(() => settlePluginFrontendDiscoveryPlugin(passToken, "sample"));
    act(() => {
      vi.advanceTimersByTime(PLUGIN_READ_DEADLINE_MS);
    });
    expect(screen.getByRole("alert").textContent).toContain(
      "Panel work did not register",
    );
  });

  it("bounds a missing registration with an identified error and recovery controls", async () => {
    vi.useFakeTimers();
    render(view());
    expect(screen.getByText("Loading plugin")).toBeDefined();
    await act(async () => {
      vi.advanceTimersByTime(PLUGIN_READ_DEADLINE_MS);
    });
    expect(screen.getByRole("alert").textContent).toContain(
      "Panel work did not register",
    );
    expect(screen.getByRole("alert").textContent).toContain("Error ID");
    expect(
      screen.getByRole("button", { name: "Go to installed plugins" }),
    ).toBeDefined();
    const retry = screen.getByRole("button", { name: "Try again" });
    fireEvent.click(retry);
    fireEvent.click(retry);
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.boot).toHaveBeenCalledOnce();
  });

  it("shows a failed bundle immediately and recovers when the panel registers", () => {
    const error = identifyPluginError(
      "sample",
      "frontend",
      new Error("Bundle refused"),
      "frontend",
    );

    setPluginFrontendErrors(new Map([["sample", error]]));
    const mounted = render(view());
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Bundle refused");
    expect(alert.textContent).toContain("sample · frontend");
    expect(alert.textContent).toContain(error.errorId);
    mocks.panels = [
      {
        pluginId: "sample",
        path: "work",
        id: "work",
        generation: 1,
        component: () => <div>Recovered panel</div>,
      },
    ];
    mounted.rerender(view());
    expect(screen.getByText("Recovered panel")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
