// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import { SidebarProvider } from "@/components/ui/sidebar";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { createDeferredPromise } from "@omnyo/test-helpers";
import type { ContentSearchPage } from "@omnyo/host-daemon-contract";
import type { ContentSearchResponse } from "@omnyo/server-contract";
import { sdk } from "@/lib/sdk";
import { NewTabPage } from "./NewTabPage";
import { SidebarSplitContainer } from "./SidebarSplitContainer";

vi.mock("@/hooks/usePluginCommandBindings", () => {
  const bindings = [
    ["panel.previousNewTabItem", "ArrowUp"],
    ["panel.nextNewTabItem", "ArrowDown"],
  ].map(([command, key]) => ({
    command,
    desktopOnly: false,
    shortcut: {
      key,
      control: true,
      shift: true,
      mod: false,
      meta: false,
      alt: false,
    },
    when: { all: ["mainSurface"], none: ["modalOpen"] },
  }));

  return {
    usePluginCommandBindings: () => ({
      keybindings: bindings,
      defaults: bindings,
    }),
  };
});

vi.mock("@/hooks/useFileSearchSuggestions", () => {
  const result = {
    suggestions: [],
    isLoading: false,
    fileSearchError: false,
    isDebouncing: false,
    isUnavailable: false,
  };

  return { useFileSearchSuggestions: () => result };
});

const recentItems = [
  { source: "workspace" as const, path: "package.json", openedAt: 1 },
  { source: "workspace" as const, path: "README.md", openedAt: 1 },
];

vi.mock("./threadRecentItems", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./threadRecentItems")>()),
  useThreadRecentItems: () => recentItems,
}));

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(
    () => {},
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

function mountPage({
  canNavigateTabs = true,
  selected = true,
  projectId = "proj_1" as string | null,
  disabled = false,
  onStartTerminal = () => {},
  onResume = undefined as (() => void) | undefined,
  onStartSideChat = () => {},
} = {}) {
  const { wrapper: Wrapper } = createQueryClientTestHarness();
  const onSelect = vi.fn();

  const view = (environmentId: string, visible = selected) => (
    <Wrapper>
      <AppCommandProvider>
        <SidebarProvider>
          <TooltipProvider>
            <SidebarSplitContainer
              activeTabId="new-tab"
              canNavigateTabs={canNavigateTabs}
              isFullScreen={false}
              onActivateTab={() => {}}
              onGlobalTabReorder={() => {}}
              onToggleFullScreen={() => {}}
              panelStateId="new-tab-items"
              tabs={[
                {
                  id: "new-tab",
                  label: "New tab",
                  restoresPlacementAfterRemoval: false,
                },
              ]}
              renderPane={() =>
                visible ? (
                  <NewTabPage
                    autoFocus={false}
                    currentThreadId="thr_new_tab_items"
                    environmentId={environmentId}
                    projectId={projectId ?? undefined}
                    onAutoFocusHandled={() => {}}
                    onSelect={onSelect}
                    backgroundTerminals={
                      onResume
                        ? [{ id: "shell", title: "Worker", resume: onResume }]
                        : []
                    }
                    onStartTerminal={onStartTerminal}
                    startTerminalDisabled={disabled}
                    pluginActions={[
                      {
                        id: "side-chat",
                        pluginId: "side-chat",
                        icon: null,
                        title: "Start side chat",
                        onSelect: onStartSideChat,
                      },
                    ]}
                  />
                ) : (
                  <input aria-label="Editor" />
                )
              }
            />
          </TooltipProvider>
        </SidebarProvider>
      </AppCommandProvider>
    </Wrapper>
  );

  const { rerender } = render(view("env_1"));

  return Object.assign(onSelect, {
    show: (id: string, visible = true) => rerender(view(id, visible)),
  });
}

const match = {
  path: "src/hello.ts",
  line: 2,
  column: 3,
  length: 3,
  excerpt: "😀Row",
  matchOffset: 2,
};

const page: ContentSearchPage = {
  kind: "page",
  reason: "complete",
  total: 1,
  scanned: 1,
  matches: [match],
  skipped: { binary: 0, encoding: 0, symlink: 0, unreadable: 0, oversized: 0 },
};

function reply(result: ContentSearchResponse["result"]): ContentSearchResponse {
  return { root: "/project", hostId: "host_a", result };
}

async function typeQuery(value: string, ms = 200) {
  fireEvent.change(screen.getByLabelText("Search file contents"), {
    target: { value },
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

it("debounces contents, cancels by search ID and ignores both delayed replies", async () => {
  vi.useFakeTimers();
  const first = createDeferredPromise<ContentSearchResponse>();
  const second = createDeferredPromise<ContentSearchResponse>();

  const rpc = vi
    .spyOn(sdk.environments, "contentSearch")
    .mockImplementation(async ({ operation }) => {
      if (operation.kind === "start")
        return operation.query === "Row" ? first.promise : second.promise;

      return reply({ kind: "cancelled" });
    });

  mountPage();
  fireEvent.click(screen.getByRole("button", { name: "Contents" }));
  await typeQuery("R", 199);
  expect(rpc).not.toHaveBeenCalled();
  await typeQuery("Row");
  await typeQuery("Bar");
  fireEvent.click(screen.getByRole("button", { name: "Stop" }));
  const calls = rpc.mock.calls.map(([r]) => r);
  expect(calls.map((r) => r.operation.kind)).toEqual([
    "start",
    "cancel",
    "start",
    "cancel",
  ]);
  expect(calls[0]?.searchId).not.toBe(calls[2]?.searchId);
  expect(calls[1]?.searchId).toBe(calls[0]?.searchId);
  expect(calls[3]?.searchId).toBe(calls[2]?.searchId);
  expect(calls[2]?.signal?.aborted).toBe(true);
  await act(async () => {
    second.resolve(reply(page));
    first.resolve(reply(page));
  });
  expect(screen.queryByText(/hello.ts/u)).toBeNull();
  expect(screen.getByRole("status").textContent).toContain("Cancelled");
  expect(screen.getByDisplayValue("Bar")).toBeTruthy();
  await typeQuery("");
  expect(rpc).toHaveBeenCalledTimes(4);
});

it("restores the selected environment without resending the query and cancels a late page on switch", async () => {
  vi.useFakeTimers();
  const next = createDeferredPromise<ContentSearchResponse>();
  const projects = vi.spyOn(sdk.projects, "contentSearch");

  const rpc = vi
    .spyOn(sdk.environments, "contentSearch")
    .mockImplementation(async ({ operation }) => {
      if (operation.kind === "open") return reply({ kind: "match", match });

      if (operation.kind === "cancel") return reply({ kind: "cancelled" });

      if (operation.kind === "page" && operation.offset > 0)
        return next.promise;

      return reply({
        ...page,
        total: 51,
        matches: Array.from({ length: 50 }, (_, index) => ({
          ...match,
          line: index + 2,
        })),
      });
    });

  const select = mountPage({ projectId: null });
  fireEvent.click(screen.getByRole("button", { name: "Contents" }));
  await typeQuery("Row");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /hello.ts · 2:3/u }));
  });
  select.show("env_1", false);
  select.show("env_1");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByDisplayValue("Row")).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: /hello.ts · 2:3/u }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Show more matches" }));
  select.show("env_2");
  await act(async () => next.resolve(reply(page)));
  expect(rpc.mock.calls.map(([r]) => r.operation.kind)).toEqual([
    "start",
    "open",
    "page",
    "page",
    "cancel",
  ]);
  expect(new Set(rpc.mock.calls.map(([r]) => r.searchId)).size).toBe(1);
  expect(rpc.mock.calls.every(([r]) => r.environmentId === "env_1")).toBe(true);
  expect(screen.queryByText(/hello.ts/u)).toBeNull();
  expect(screen.getByRole("combobox")).toBeTruthy();
  expect(projects).not.toHaveBeenCalled();
});

it("resumes the parked shell while another page is pending and drops its late match", async () => {
  vi.useFakeTimers();
  const pending = createDeferredPromise<ContentSearchResponse>();

  const rpc = vi
    .spyOn(sdk.environments, "contentSearch")
    .mockImplementation(async ({ operation }) => {
      if (operation.kind === "page") return pending.promise;

      if (operation.kind === "cancel") return reply({ kind: "cancelled" });

      return reply({
        ...page,
        total: 500,
        reason: "matches",
        matches: Array.from({ length: 50 }, (_, i) => ({
          ...match,
          line: i + 1,
        })),
      });
    });

  const onResume = vi.fn(),
    onStartTerminal = vi.fn();

  const onSelect = mountPage({ onResume, onStartTerminal });
  fireEvent.click(screen.getByRole("button", { name: "Contents" }));
  await typeQuery("Row");
  expect(screen.getByRole("status").textContent).toContain(
    "Partial · 500 matches",
  );
  fireEvent.click(screen.getByRole("button", { name: "Show more matches" }));
  expect(rpc.mock.calls.at(-1)?.[0].operation).toEqual({
    kind: "page",
    offset: 50,
  });
  fireEvent.click(screen.getByRole("button", { name: "Resume Worker" }));
  expect(rpc.mock.calls.at(-1)?.[0].operation).toEqual({ kind: "cancel" });
  await act(async () => {
    pending.resolve(reply(page));
  });
  expect(onResume).toHaveBeenCalledOnce();
  expect(onStartTerminal).not.toHaveBeenCalled();
  expect(onSelect).not.toHaveBeenCalled();
  expect(screen.queryByText(/hello.ts/u)).toBeNull();
});

it("distinguishes partial zero from exhaustive zero and opens a verified Unicode position", async () => {
  vi.useFakeTimers();
  vi.spyOn(sdk.environments, "contentSearch").mockImplementation(
    async ({ operation }) => {
      if (operation.kind === "cancel") return reply({ kind: "cancelled" });

      if (operation.kind === "open") return reply({ kind: "match", match });

      if (operation.kind === "start" && operation.query !== "Row")
        return reply({
          ...page,
          reason: operation.query === "rare" ? "bytes" : "complete",
          total: 0,
          matches: [],
        });

      return reply(page);
    },
  );
  const select = mountPage();
  fireEvent.click(screen.getByRole("button", { name: "Contents" }));
  await typeQuery("rare");
  expect(screen.getByRole("status").textContent).toMatch(
    /Partial · 0 matches.*32 MiB/u,
  );
  expect(screen.queryByText(/No matches/u)).toBeNull();
  await typeQuery("none");
  expect(screen.getByRole("status").textContent).toContain(
    "Complete · No matches",
  );
  await typeQuery("Row");
  expect(screen.getByRole("status").textContent).toContain(
    "Complete · 1 match",
  );
  expect(screen.getByText("Row").tagName).toBe("MARK");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /hello.ts · 2:3/u }));
  });
  expect(select).toHaveBeenCalledWith({
    source: "workspace",
    path: match.path,
    position: {
      environmentId: "env_1",
      hostId: "host_a",
      line: 2,
      column: 3,
      length: 3,
    },
  });
});

function move(key: "ArrowUp" | "ArrowDown") {
  const target = document.activeElement;

  if (!target) throw new Error("Missing focus target");

  return fireEvent.keyDown(target, { key, ctrlKey: true, shiftKey: true });
}

it("reopens a background terminal without starting a replacement", () => {
  const onResume = vi.fn();
  const onStartTerminal = vi.fn();
  mountPage({ onResume, onStartTerminal });
  fireEvent.click(screen.getByRole("button", { name: "Resume Worker" }));
  expect(onResume).toHaveBeenCalledOnce();
  expect(onStartTerminal).not.toHaveBeenCalled();
});

it("moves focus through search, actions and recents, skipping reorder handles", () => {
  const onSelect = mountPage();
  const search = screen.getByRole("combobox");
  const terminal = screen.getByRole("button", { name: "Start terminal" });
  const sideChat = screen.getByRole("button", { name: "Start side chat" });
  const [firstRecent, lastRecent] = screen.getAllByRole("option");
  act(() => search.focus());

  for (const target of [terminal, sideChat, firstRecent, lastRecent, search]) {
    expect(move("ArrowDown")).toBe(false);
    expect(document.activeElement).toBe(target);
  }

  move("ArrowUp");
  expect(document.activeElement).toBe(lastRecent);
  expect(lastRecent?.getAttribute("aria-selected")).toBe("true");

  if (lastRecent) fireEvent.click(lastRecent);
  expect(onSelect).toHaveBeenCalledWith({
    source: "workspace",
    path: "README.md",
  });
});

it("skips disabled actions and follows the rendered search state", () => {
  mountPage({ disabled: true });
  const search = screen.getByRole("combobox");
  act(() => search.focus());
  move("ArrowDown");
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Start side chat" }),
  );
  act(() => search.focus());
  fireEvent.change(search, { target: { value: "no matching files" } });
  move("ArrowDown");
  expect(document.activeElement).toBe(search);
  expect(screen.queryByRole("option")).toBeNull();
  expect(screen.queryByRole("button", { name: "Start side chat" })).toBeNull();
});

it("searches actions and opens the selected match with Enter", () => {
  const onStartTerminal = vi.fn();
  const onStartSideChat = vi.fn();
  mountPage({ onStartTerminal, onStartSideChat });
  const search = screen.getByRole("combobox");
  fireEvent.change(search, { target: { value: "terminal" } });
  expect(
    screen.getAllByRole("option").map((option) => option.textContent),
  ).toEqual(["Start terminal"]);
  expect(search.getAttribute("aria-activedescendant")).toBe(
    "file-search-result-start-terminal",
  );
  fireEvent.keyDown(search, { key: "Enter" });
  expect(onStartTerminal).toHaveBeenCalledOnce();

  fireEvent.change(search, { target: { value: "start" } });
  fireEvent.keyDown(search, { key: "ArrowDown" });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(onStartSideChat).toHaveBeenCalledOnce();
  expect(onStartTerminal).toHaveBeenCalledOnce();
});

it("shows disabled matching actions without selecting them", () => {
  const onStartTerminal = vi.fn();
  mountPage({ disabled: true, onStartTerminal });
  const search = screen.getByRole("combobox");
  fireEvent.change(search, { target: { value: "start" } });
  const terminal = screen.getByRole("option", { name: "Start terminal" });
  expect(terminal.hasAttribute("disabled")).toBe(true);
  expect(search.getAttribute("aria-activedescendant")).toBe("side-chat");
  fireEvent.keyDown(search, { key: "ArrowDown" });
  expect(search.getAttribute("aria-activedescendant")).toBe("side-chat");
  fireEvent.click(terminal);
  expect(onStartTerminal).not.toHaveBeenCalled();
});

it.each([
  { canNavigateTabs: false, selected: true },
  { canNavigateTabs: true, selected: false },
])(
  "leaves focus alone when the active panel has no navigable New tab page: %j",
  (options) => {
    mountPage(options);
    const input = screen.getByRole(options.selected ? "combobox" : "textbox");
    act(() => input.focus());
    move("ArrowDown");
    expect(document.activeElement).toBe(input);
  },
);
