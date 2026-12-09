// @vitest-environment jsdom

import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Provider } from "jotai";
import { afterEach, describe, expect, it } from "vitest";
import { Link, MemoryRouter } from "react-router-dom";
import {
  pluginPanelFocusKey,
  usePluginPageFocus,
  usePluginPageSidebarState,
} from "./usePluginPageSidebar";

const routes = [
  "/",
  "/plugins/state-machines/machines/m/watcher",
  "/plugins/state-machines/machines/m/watcher/i/run_1",
  "/plugins/tasks/board/items",
  "/settings",
];

function Probe({
  appOpen,
  onAppOpenChange,
}: {
  appOpen: boolean;
  onAppOpenChange: (open: boolean) => void;
}) {
  const { open, setOpen, instantTransition } = usePluginPageSidebarState(
    appOpen,
    onAppOpenChange,
  );

  const focus = usePluginPageFocus();

  return (
    <>
      <output aria-label="Sidebar open">{String(open)}</output>
      <output aria-label="Sidebar instant">{String(instantTransition)}</output>
      <output aria-label="Chat preference">{String(appOpen)}</output>
      <output aria-label="Focus available">{String(focus.available)}</output>
      <button onClick={() => setOpen(!open)}>Toggle sidebar</button>
      <button onClick={() => focus.setFocused(!focus.focused)}>
        Toggle focus
      </button>
      {routes.map((route) => (
        <Link key={route} to={route}>
          {route}
        </Link>
      ))}
    </>
  );
}

function Harness({
  initiallyOpen = true,
  initialEntry = "/",
}: {
  initiallyOpen?: boolean;
  initialEntry?: string;
}) {
  const [appOpen, setAppOpen] = useState(initiallyOpen);

  return (
    <Provider>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Probe appOpen={appOpen} onAppOpenChange={setAppOpen} />
      </MemoryRouter>
    </Provider>
  );
}

const open = () => screen.getByLabelText("Sidebar open").textContent;

const instant = () => screen.getByLabelText("Sidebar instant").textContent;

const visit = (route: string) =>
  fireEvent.click(screen.getByRole("link", { name: route }));

afterEach(cleanup);

describe("plugin page sidebar", () => {
  it.each([true, false])(
    "keeps the %s sidebar preference on plugin pages",
    (initiallyOpen) => {
      render(<Harness initiallyOpen={initiallyOpen} />);

      for (const route of routes) {
        visit(route);
        expect(open()).toBe(String(initiallyOpen));
      }
    },
  );

  it("keeps the sidebar on a plugin deep link", () => {
    render(<Harness initialEntry={routes[2]} />);
    expect(open()).toBe("true");
  });

  it("hides the sidebar only while the panel is in Focus", () => {
    render(<Harness />);
    visit(routes[1]!);

    fireEvent.click(screen.getByRole("button", { name: "Toggle focus" }));
    expect(open()).toBe("false");
    expect(instant()).toBe("false");
    expect(screen.getByLabelText("Chat preference").textContent).toBe("true");

    visit(routes[2]!);
    expect(open()).toBe("false");

    visit(routes[3]!);
    expect(open()).toBe("true");
    expect(instant()).toBe("true");
  });

  it("leaves Focus when the owner shows the sidebar", () => {
    render(<Harness />);
    visit(routes[1]!);
    fireEvent.click(screen.getByRole("button", { name: "Toggle focus" }));
    fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
    expect(open()).toBe("true");

    visit(routes[2]!);
    expect(open()).toBe("true");
  });

  it("offers Focus only on plugin pages", () => {
    render(<Harness />);

    const available = () =>
      screen.getByLabelText("Focus available").textContent;

    expect(available()).toBe("false");
    visit(routes[3]!);
    expect(available()).toBe("true");
    visit("/settings");
    expect(available()).toBe("false");
  });

  it("animates owner toggles and snaps route changes", () => {
    render(<Harness />);
    expect(instant()).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
    expect(open()).toBe("false");
    expect(instant()).toBe("false");

    visit(routes[1]!);
    expect(open()).toBe("false");
    expect(instant()).toBe("true");
  });
});

describe("pluginPanelFocusKey", () => {
  it("keys Focus by plugin panel, not by page", () => {
    expect(pluginPanelFocusKey(routes[1]!)).toBe("state-machines/machines");
    expect(pluginPanelFocusKey(routes[2]!)).toBe("state-machines/machines");
    expect(pluginPanelFocusKey("/settings")).toBeNull();
  });
});
