// @vitest-environment jsdom

import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Link, MemoryRouter } from "react-router-dom";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  usePluginPageSidebar,
  usePluginPageSidebarState,
} from "./usePluginPageSidebar";

const routes = [
  "/",
  "/plugins/sentry/inbox",
  "/plugins/tasks/board/items",
  "/settings",
  "/plugins",
  "/plugins/canvas/p",
  "/plugins/canvas/p/project/h",
  "/plugins/canvas/p/project/s/section",
  "/plugins/team-chat/chat/c/general",
  "/plugins/team-chat/chat/c/random",
  "/plugins/state-machines/machines",
  "/plugins/state-machines/machines/m/mch_1",
  "/plugins/state-machines/machines/m/mch_1/i/ins_1",
];

function SidebarState({ initiallyOpen }: { initiallyOpen: boolean }) {
  const [appOpen, setAppOpen] = useState(initiallyOpen);
  const [open, setOpen] = usePluginPageSidebar(appOpen, setAppOpen);

  return (
    <>
      <output aria-label="Chat list">{open ? "visible" : "hidden"}</output>
      <output aria-label="Chat preference">{String(appOpen)}</output>
      <button onClick={() => setOpen(!open)}>Toggle sidebar</button>
      {routes.map((route) => (
        <Link key={route} to={route}>
          {route}
        </Link>
      ))}
    </>
  );
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
});

describe("plugin page sidebar", () => {
  it.each([true, false])(
    "collapses plugin pages and restores the %s chat preference",
    (initiallyOpen) => {
      render(
        <MemoryRouter>
          <SidebarState initiallyOpen={initiallyOpen} />
        </MemoryRouter>,
      );
      const state = () => screen.getByLabelText("Chat list").textContent;

      const visit = (route: string) =>
        fireEvent.click(screen.getByRole("link", { name: route }));

      for (const route of routes.slice(1, 3)) {
        visit(route);
        expect(state()).toBe("hidden");
        fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
        expect(state()).toBe("visible");
        expect(screen.getByLabelText("Chat preference").textContent).toBe(
          String(initiallyOpen),
        );
      }

      for (const route of ["/", "/settings", "/plugins"]) {
        visit(route);
        expect(state()).toBe(initiallyOpen ? "visible" : "hidden");
      }

      visit(routes[1]!);
      expect(state()).toBe("hidden");
    },
  );

  it("collapses a plugin deep link before the first render", () => {
    render(
      <MemoryRouter initialEntries={[routes[2]!]}>
        <SidebarState initiallyOpen />
      </MemoryRouter>,
    );
    expect(screen.getByLabelText("Chat list").textContent).toBe("hidden");
  });

  it.each([
    { name: "Canvas", kept: routes.slice(5, 8), initiallyOpen: true },
    { name: "Canvas", kept: routes.slice(5, 8), initiallyOpen: false },
    { name: "State Machines", kept: routes.slice(10, 13), initiallyOpen: true },
    {
      name: "State Machines",
      kept: routes.slice(10, 13),
      initiallyOpen: false,
    },
  ])(
    "keeps the $initiallyOpen chat sidebar preference on $name routes",
    ({ kept, initiallyOpen }) => {
      render(
        <MemoryRouter>
          <SidebarState initiallyOpen={initiallyOpen} />
        </MemoryRouter>,
      );
      const state = () => screen.getByLabelText("Chat list").textContent;

      const visit = (route: string) =>
        fireEvent.click(screen.getByRole("link", { name: route }));

      for (const route of kept) {
        visit(route);
        expect(state()).toBe(initiallyOpen ? "visible" : "hidden");
      }

      fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
      visit(kept[0]!);
      expect(state()).toBe(initiallyOpen ? "hidden" : "visible");
      visit("/");
      expect(state()).toBe(initiallyOpen ? "hidden" : "visible");
    },
  );

  it("keeps sidebar preference open across subPath transitions when panel declares experimental_sidebar", () => {
    act(() => {
      setPluginSlotRegistrations(
        "team-chat",
        makePluginRegistrationSet({
          navPanels: [
            {
              id: "chat",
              title: "Team Chat",
              icon: "MessageSquare",
              path: "chat",
              component: () => null,
              experimental_railPlacement: "primary",
              experimental_sidebar: () => null,
            },
          ],
        }),
      );
    });

    render(
      <MemoryRouter initialEntries={["/plugins/team-chat/chat/c/general"]}>
        <SidebarState initiallyOpen />
      </MemoryRouter>,
    );

    const state = () => screen.getByLabelText("Chat list").textContent;
    expect(state()).toBe("visible");

    fireEvent.click(
      screen.getByRole("link", { name: "/plugins/team-chat/chat/c/random" }),
    );
    expect(state()).toBe("visible");
  });
});

function InstantTransitionProbe({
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

  return (
    <>
      <output aria-label="Sidebar open">{String(open)}</output>
      <output aria-label="Sidebar instant">{String(instantTransition)}</output>
      <button onClick={() => setOpen(!open)}>Toggle user</button>
      <button onClick={() => onAppOpenChange(!appOpen)}>Toggle external</button>
      {routes.map((route) => (
        <Link key={route} to={route}>
          {route}
        </Link>
      ))}
    </>
  );
}

describe("usePluginPageSidebarState", () => {
  it("uses instant transitions on route changes and smooth transitions on user toggles", () => {
    function Harness() {
      const [appOpen, setAppOpen] = useState(true);

      return (
        <MemoryRouter>
          <InstantTransitionProbe
            appOpen={appOpen}
            onAppOpenChange={setAppOpen}
          />
        </MemoryRouter>
      );
    }

    render(<Harness />);

    const instant = () => screen.getByLabelText("Sidebar instant").textContent;
    const isOpen = () => screen.getByLabelText("Sidebar open").textContent;

    expect(isOpen()).toBe("true");
    expect(instant()).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Toggle user" }));
    expect(isOpen()).toBe("false");
    expect(instant()).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "Toggle external" }));
    expect(isOpen()).toBe("true");
    expect(instant()).toBe("false");

    fireEvent.click(
      screen.getByRole("link", { name: "/plugins/sentry/inbox" }),
    );
    expect(isOpen()).toBe("false");
    expect(instant()).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Toggle user" }));
    expect(isOpen()).toBe("true");
    expect(instant()).toBe("false");

    fireEvent.click(screen.getByRole("link", { name: "/" }));
    expect(isOpen()).toBe("true");
    expect(instant()).toBe("true");
  });
});
