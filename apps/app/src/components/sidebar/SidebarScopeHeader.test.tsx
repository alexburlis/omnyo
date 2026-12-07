// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider } from "jotai";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { SidebarProvider } from "@/components/ui/sidebar";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { sidebarScopeAtom } from "./sidebarScope";
import { SidebarScopeHeader } from "./SidebarScopeHeader";

const mocks = vi.hoisted(() => ({ dispatch: vi.fn() }));

vi.mock("@/components/commands/AppCommandProvider", () => ({
  useAppCommandRunner: () => ({
    dispatch: mocks.dispatch,
    isCommandAvailable: () => true,
  }),
}));

vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigation: () => ({
    data: makeSidebarBootstrapResponse({
      projects: [
        makeProjectWithThreadsResponse({ id: "proj_app", name: "Application" }),
      ],
    }),
    isPlaceholderData: false,
  }),
}));

vi.mock("@/hooks/queries/host-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/queries/host-queries")>()),
  useHosts: () => ({ data: [] }),
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  mocks.dispatch.mockReset();
});

function renderHeader(store = createStore()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Provider store={store}>
        <MemoryRouter>
          <TooltipProvider>
            <SidebarProvider>
              <SidebarScopeHeader />
            </SidebarProvider>
          </TooltipProvider>
        </MemoryRouter>
      </Provider>
    </QueryClientProvider>,
  );

  return store;
}

it("shows nothing for all projects", () => {
  renderHeader();

  expect(screen.queryByTestId("sidebar-project-title")).toBeNull();
});

it("titles the open project without a dismiss control", () => {
  const store = createStore();
  store.set(sidebarScopeAtom, { kind: "project", projectId: "proj_app" });
  renderHeader(store);

  const title = screen.getByRole("heading", { name: "Application" });

  expect(title.querySelector("[data-project-icon='proj_app']")).not.toBeNull();
  expect(screen.queryByRole("button", { name: /clear|scope/iu })).toBeNull();
  fireEvent.click(title);
  expect(store.get(sidebarScopeAtom)).toEqual({
    kind: "project",
    projectId: "proj_app",
  });
});

it("starts a chat in the open project", () => {
  const store = createStore();
  store.set(sidebarScopeAtom, { kind: "project", projectId: "proj_app" });
  renderHeader(store);

  fireEvent.click(
    screen.getByRole("button", { name: "New chat in Application" }),
  );

  expect(mocks.dispatch).toHaveBeenCalledWith("thread.new", null);
});

it("offers all projects from the project menu", async () => {
  const store = createStore();
  store.set(sidebarScopeAtom, { kind: "project", projectId: "proj_app" });
  renderHeader(store);

  fireEvent.keyDown(
    screen.getByRole("button", { name: "Application actions" }),
    { key: "Enter" },
  );
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Show all projects" }),
  );

  expect(store.get(sidebarScopeAtom)).toEqual({ kind: "inbox" });
});
