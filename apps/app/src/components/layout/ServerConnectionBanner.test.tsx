// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  problem: null as null | {
    label: string;
    title: string;
    details: readonly string[];
  },
  reconnectNow: vi.fn(),
}));

vi.mock("@/hooks/useConnectionProblem", () => ({
  useConnectionProblem: () => ({
    status: {
      state: mocks.problem ? "reconnecting" : "connected",
      since: mocks.problem ? 1000 : null,
      host: "127.0.0.1",
      failedAttempts: mocks.problem ? 2 : 0,
    },
    problem: mocks.problem,
    gracePassed: true,
  }),
}));

vi.mock("@/lib/ws", () => ({
  wsManager: {
    reconnectNow: () => mocks.reconnectNow(),
  },
}));

import { ServerConnectionBanner } from "./ServerConnectionBanner";

afterEach(() => {
  cleanup();
  mocks.problem = null;
  mocks.reconnectNow.mockReset();
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    value: true,
  });
});

describe("ServerConnectionBanner", () => {
  it("stays hidden when online and connected", () => {
    render(<ServerConnectionBanner />);
    expect(screen.queryByTestId("server-connection-banner")).toBeNull();
  });

  it("shows browser offline status and reconnects on Retry now", () => {
    Object.defineProperty(window.navigator, "onLine", {
      configurable: true,
      value: false,
    });
    render(<ServerConnectionBanner />);

    const banner = screen.getByTestId("server-connection-banner");
    expect(banner.textContent).toContain("You’re offline");
    fireEvent.click(screen.getByRole("button", { name: "Retry now" }));
    expect(mocks.reconnectNow).toHaveBeenCalledTimes(1);
  });

  it("shows connection problem details when the websocket disconnects", () => {
    mocks.problem = {
      label: "Reconnecting…",
      title: "Reconnecting to 127.0.0.1",
      details: ["Disconnected for 4s", "Retrying automatically"],
    };
    render(<ServerConnectionBanner />);

    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Reconnecting to 127.0.0.1");
    expect(status.textContent).toContain("Disconnected for 4s");
    fireEvent.click(screen.getByRole("button", { name: "Retry now" }));
    expect(mocks.reconnectNow).toHaveBeenCalledTimes(1);
  });
});
