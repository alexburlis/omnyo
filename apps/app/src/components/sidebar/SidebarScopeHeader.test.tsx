// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, expect, it, vi } from "vitest";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { sidebarScopeAtom } from "./sidebarScope";
import { SidebarScopeHeader, sidebarProjectColor } from "./SidebarScopeHeader";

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

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("names the selected project, colors its rule and clears the existing scope", () => {
  const store = createStore();
  store.set(sidebarScopeAtom, { kind: "project", projectId: "proj_app" });

  const view = render(
    <Provider store={store}>
      <SidebarScopeHeader />
    </Provider>,
  );

  const chip = screen.getByRole("button", {
    name: "Clear project scope: Application",
  });

  expect(
    view.container
      .querySelector("[data-sidebar-project-scope]")
      ?.getAttribute("style"),
  ).toContain(sidebarProjectColor("proj_app"));
  fireEvent.click(chip);
  expect(store.get(sidebarScopeAtom)).toEqual({ kind: "inbox" });
  expect(screen.queryByRole("button")).toBeNull();
});
