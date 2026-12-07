// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import {
  registerAppRouteTabResolver,
  resetAppRouteHistoryForTest,
  setCurrentAppRouteHistoryTabId,
  useRouteStateHistoryNavigation,
} from "./app-route-history";

interface FakeTabs {
  active: string;
  open: Set<string>;
  pending: string | null;
}

const tabs: FakeTabs = { active: "a", open: new Set(["a"]), pending: null };

function resetFakeTabs(): void {
  tabs.active = "a";
  tabs.open = new Set(["a", "b"]);
  tabs.pending = null;
}

function registerFakeResolver(): () => void {
  return registerAppRouteTabResolver(({ navigationType, poppedTabId }) => {
    if (navigationType === "POP") {
      if (poppedTabId !== undefined && tabs.open.has(poppedTabId)) {
        tabs.active = poppedTabId;
      }
    } else if (tabs.pending !== null) {
      tabs.active = tabs.pending;
      tabs.pending = null;
    }

    return tabs.active;
  });
}

const PATHS = ["/a1", "/a2", "/b1", "/b2"] as const;

function TabbedHistoryHarness() {
  const location = useLocation();
  const navigate = useNavigate();

  const { canGoBack, canGoForward, goBack, goForward } =
    useRouteStateHistoryNavigation();

  return (
    <div>
      <div data-testid="path">{location.pathname}</div>
      <div data-testid="can-go-back">{String(canGoBack)}</div>
      <div data-testid="can-go-forward">{String(canGoForward)}</div>
      <button type="button" onClick={goBack}>
        Back
      </button>
      <button type="button" onClick={goForward}>
        Forward
      </button>
      <button type="button" onClick={() => navigate(-1)}>
        Native back
      </button>
      {PATHS.map((path) => (
        <button key={path} type="button" onClick={() => navigate(path)}>
          {path}
        </button>
      ))}
      {PATHS.map((path) => (
        <button
          key={`switch-${path}`}
          type="button"
          onClick={() => {
            tabs.pending = path.startsWith("/a") ? "a" : "b";
            navigate(path);
          }}
        >
          {`switch ${path}`}
        </button>
      ))}
    </div>
  );
}

async function clickAndExpectPath(label: string, path: string) {
  fireEvent.click(screen.getByRole("button", { name: label }));
  await waitFor(() => {
    expect(screen.getByTestId("path").textContent).toBe(path);
  });
}

function expectNavigation(canGoBack: boolean, canGoForward: boolean): void {
  expect(screen.getByTestId("can-go-back").textContent).toBe(String(canGoBack));
  expect(screen.getByTestId("can-go-forward").textContent).toBe(
    String(canGoForward),
  );
}

async function buildTwoTabHistory(): Promise<void> {
  await clickAndExpectPath("/a2", "/a2");
  await clickAndExpectPath("switch /b1", "/b1");
  await clickAndExpectPath("/b2", "/b2");
  await clickAndExpectPath("switch /a2", "/a2");
  expect(tabs.active).toBe("a");
}

describe("route history with window tabs", () => {
  let unregister: () => void = () => {};

  beforeEach(() => {
    resetAppRouteHistoryForTest();
    resetFakeTabs();
    unregister = registerFakeResolver();
  });

  afterEach(() => {
    unregister();
    cleanup();
    resetAppRouteHistoryForTest();
  });

  it("moves back and forward only through the active tab's entries", async () => {
    render(
      <MemoryRouter initialEntries={["/a1"]}>
        <TabbedHistoryHarness />
      </MemoryRouter>,
    );

    await buildTwoTabHistory();
    expectNavigation(true, false);

    await clickAndExpectPath("Back", "/a1");
    expect(tabs.active).toBe("a");
    expectNavigation(false, true);

    await clickAndExpectPath("Forward", "/a2");
    expectNavigation(true, false);
  });

  it("stops at the first entry of a tab", async () => {
    render(
      <MemoryRouter initialEntries={["/a1"]}>
        <TabbedHistoryHarness />
      </MemoryRouter>,
    );

    await clickAndExpectPath("switch /b1", "/b1");
    expectNavigation(false, false);

    await clickAndExpectPath("/b2", "/b2");
    expectNavigation(true, false);

    await clickAndExpectPath("Back", "/b1");
    expectNavigation(false, true);
  });

  it("activates another open tab when a pop lands on its entry", async () => {
    render(
      <MemoryRouter initialEntries={["/a1"]}>
        <TabbedHistoryHarness />
      </MemoryRouter>,
    );

    await buildTwoTabHistory();
    await clickAndExpectPath("Native back", "/b2");

    expect(tabs.active).toBe("b");
    expectNavigation(true, false);
  });

  it("keeps the active tab when a pop lands on a closed tab's entry", async () => {
    render(
      <MemoryRouter initialEntries={["/a1"]}>
        <TabbedHistoryHarness />
      </MemoryRouter>,
    );

    await buildTwoTabHistory();
    tabs.open.delete("b");
    await clickAndExpectPath("Native back", "/b2");

    expect(tabs.active).toBe("a");
    expectNavigation(true, true);

    await clickAndExpectPath("Back", "/a2");
  });

  it("behaves like plain history with a single tab", async () => {
    tabs.open = new Set(["a"]);

    render(
      <MemoryRouter initialEntries={["/a1"]}>
        <TabbedHistoryHarness />
      </MemoryRouter>,
    );

    await clickAndExpectPath("/a2", "/a2");
    await clickAndExpectPath("/b1", "/b1");
    expectNavigation(true, false);

    await clickAndExpectPath("Back", "/a2");
    await clickAndExpectPath("Back", "/a1");
    expectNavigation(false, true);
  });

  it("updates per-tab back/forward availability when re-tagging a same-URL tab without pushing entries", async () => {
    render(
      <MemoryRouter initialEntries={["/a1"]}>
        <TabbedHistoryHarness />
      </MemoryRouter>,
    );

    await clickAndExpectPath("/a2", "/a2");
    expectNavigation(true, false);

    tabs.active = "b";
    act(() => {
      setCurrentAppRouteHistoryTabId("b");
    });
    expectNavigation(false, false);
    expect(screen.getByTestId("path").textContent).toBe("/a2");

    tabs.active = "a";
    act(() => {
      setCurrentAppRouteHistoryTabId("a");
    });
    expectNavigation(true, false);

    await clickAndExpectPath("Back", "/a1");
    expectNavigation(false, true);
  });
});
