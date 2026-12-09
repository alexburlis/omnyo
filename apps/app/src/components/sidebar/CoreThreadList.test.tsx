// @vitest-environment jsdom
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import {
  makeSidebarBootstrapResponse,
  makeProjectWithThreadsResponse,
} from "@/test/fixtures/projects";
import { DEFAULT_SOLO_TEAM_ME } from "@/lib/team";
import { CoreThreadList } from "./CoreThreadList";
import { CoreThreadRows, coreThreadGroups } from "./CoreThreadRows";

const state = vi.hoisted(() => ({
  navigation: {} as Record<string, unknown>,
  team: {} as Record<string, unknown>,
}));

vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigation: () => state.navigation,
}));

vi.mock("./sidebarScope", () => ({
  useSidebarScope: () => ({ kind: "inbox" }),
}));

vi.mock("@/lib/team", async (original) => ({
  ...(await original<typeof import("@/lib/team")>()),
  useTeamMe: () => state.team,
}));

afterEach(cleanup);

const row = (id: string, extra = {}) =>
  makeThreadListEntry({ id, projectId: "p", title: id, ...extra });

const catalog = makeSidebarBootstrapResponse({
  projects: [
    makeProjectWithThreadsResponse({
      id: "p",
      name: "Project",
      threads: [
        row("visible"),
        row("hidden", { visibility: "hidden" }),
        row("deleted", { deletedAt: 1 }),
        row("archived", { archivedAt: 1 }),
        row("shelved", { shelvedAt: 1 }),
        row("foreign", { projectId: "other" }),
      ],
    }),
  ],
});

describe("core first-read navigation", () => {
  it("only includes visible active rows belonging to their authorized project", () => {
    expect(
      coreThreadGroups(catalog, { kind: "inbox" }).flatMap((group) =>
        group.threads.map((thread) => thread.id),
      ),
    ).toEqual(["visible"]);
    expect(
      coreThreadGroups(catalog, { kind: "project", projectId: "unavailable" }),
    ).toEqual([]);
  });
  it("renders the real route and selection without any registered plugin", () => {
    const navigate = vi.fn();
    render(
      <MemoryRouter>
        <CoreThreadRows
          catalog={catalog}
          scope={{ kind: "project", projectId: "p" }}
          pathname="/projects/p/threads/visible"
          onNavigate={navigate}
        />
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: "visible" });
    expect(link.getAttribute("href")).toBe("/projects/p/threads/visible");
    expect(link.getAttribute("aria-current")).toBe("page");
    fireEvent.click(link);
    expect(navigate).toHaveBeenCalledOnce();
    expect(screen.queryByText("hidden")).toBeNull();
  });
  it("rejects persisted placeholder rows and waits for membership", () => {
    state.navigation = { data: catalog, isPlaceholderData: true };
    state.team = { data: DEFAULT_SOLO_TEAM_ME };

    const { rerender } = render(
      <MemoryRouter>
        <CoreThreadList onNavigate={() => {}} />
      </MemoryRouter>,
    );

    expect(screen.queryByRole("link")).toBeNull();
    state.navigation = { data: catalog, isPlaceholderData: false };
    state.team = {};
    rerender(
      <MemoryRouter>
        <CoreThreadList onNavigate={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("link")).toBeNull();
    state.team = {
      data: {
        ...DEFAULT_SOLO_TEAM_ME,
        role: "member",
        hasExecutionHost: false,
      },
    };
    rerender(
      <MemoryRouter>
        <CoreThreadList onNavigate={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("link")).toBeNull();
  });
  it("renders the catalog principal's rows even when the plugin-backed profile has failed", () => {
    state.navigation = {
      data: {
        ...catalog,
        readPrincipal: {
          userId: "owner",
          role: "owner",
          hasExecutionHost: true,
        },
      },
      isPlaceholderData: false,
    };
    state.team = { isError: true };
    render(
      <MemoryRouter>
        <CoreThreadList onNavigate={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "visible" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("shows live authorized rows while plugins have not loaded and exposes request failures", () => {
    state.navigation = { data: catalog, isPlaceholderData: false };
    state.team = { data: DEFAULT_SOLO_TEAM_ME };

    const { rerender } = render(
      <MemoryRouter>
        <CoreThreadList onNavigate={() => {}} />
      </MemoryRouter>,
    );

    expect(screen.getByRole("link", { name: "visible" })).toBeTruthy();
    state.navigation = { isError: true };
    rerender(
      <MemoryRouter>
        <CoreThreadList onNavigate={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "Couldn’t load chats.",
    );
    expect(screen.queryByRole("link")).toBeNull();

    state.navigation = { data: catalog, isPlaceholderData: false };
    state.team = { data: DEFAULT_SOLO_TEAM_ME, isError: true };
    rerender(
      <MemoryRouter>
        <CoreThreadList onNavigate={() => {}} />
      </MemoryRouter>,
    );

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
