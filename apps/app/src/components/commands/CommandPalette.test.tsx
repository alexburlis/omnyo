// @vitest-environment jsdom

import {
  cleanup,
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useMemo } from "react";
import { useLocation } from "react-router-dom";
import { createDeferredPromise } from "@omnyo/test-helpers";
import * as threadQueries from "@/hooks/queries/thread-queries";
import { threadSearchQueryKeyPrefix } from "@/hooks/queries/query-keys";
import { sdk } from "@/lib/sdk";

import {
  makeThreadListEntry,
  makeThreadWorkSummary,
} from "@omnyo/test-helpers/domain-fixtures";
import { createStore } from "jotai";
import { paletteThreadLifecyclesAtom } from "@/lib/command-palette/palette-preferences";
import { splitLayoutAtom } from "@/lib/split-layout/atoms";
import {
  MAX_PANES,
  createPaneNode,
  type SplitLayout,
} from "@/lib/split-layout";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { DEFAULT_SOLO_TEAM_ME, teamMeQueryKey } from "@/lib/team";
import { renderWithProviders } from "@/test/renderWithProviders";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  defaultAppSettings,
  type AppCommandId,
  type AppDefaultKeybinding,
  type AppKeybinding,
  type AppKeybindingOverrides,
  type ThreadListEntry,
} from "@omnyo/domain";
import type { ThreadSearchResponse } from "@omnyo/server-contract";
import type { ThreadArchiveFilter } from "@/lib/thread-lifecycle-filter";
import { AppCommandProvider, useAppCommandHandler } from "./AppCommandProvider";
import {
  removePluginSlotRegistrations,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  resetPluginLogoStoreForTest,
  setPluginLogoUrls,
} from "@/lib/plugin-logos";
import { CommandPalette } from "./CommandPalette";
import "./ThreadSearchPaletteMode";
import {
  resetPluginThreadRowStatusesForTest,
  setPluginThreadRowStatus,
} from "@/lib/plugin-thread-row-status";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { collectPluginAppRegistrations } from "@omnyo/plugin-sdk/internal/plugin-app-collector";

const MAIN_SURFACE = { all: ["mainSurface" as const], none: [] };

const makeBinding = (
  command: AppCommandId,
  key: string,
  shift = false,
): AppKeybinding => ({
  command,
  desktopOnly: false,
  shortcut: { key, mod: true, meta: false, control: false, alt: false, shift },
  when: { all: ["mainSurface"], none: ["modalOpen"] },
});

const PALETTE_BINDING = makeBinding("palette.open", "p", true);

const THREAD_NEW_BINDING = makeBinding("thread.new", "o", true);

const THREAD_SEARCH_BINDING = makeBinding("thread.search", "k", false);

const defaults = (...commands: AppCommandId[]): AppDefaultKeybinding[] =>
  commands.map((command) => ({
    command,
    desktopOnly: false,
    shortcut: null,
    when: MAIN_SURFACE,
  }));

const testState = vi.hoisted(() => ({
  overrides: [] as AppKeybindingOverrides,
  calls: [] as string[],
  targets: [] as (EventTarget | null)[],
  filesAvailable: false,
  showKeyboardHints: true,
  plugins: [] as Array<{
    enabled: boolean;
    hasSettings: boolean;
    icon: string | null;
    id: string;
    name: string | null;
  }>,
}));

const modeState = vi.hoisted(() => ({
  activeRecents: [] as ThreadListEntry[],
  archivedRecents: [] as ThreadListEntry[],
  threadDraftIds: new Set<string>(),
  searchResponse: undefined as ThreadSearchResponse | undefined,
  debouncedQuery: undefined as string | undefined,
  searchListeners: new Set<() => void>(),
  recentLoading: false,
  recentError: false,
  searchLoading: false,
  searchError: false,
}));

const routeNavigateMock = vi.hoisted(() => vi.fn());

const openThreadInSplitMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/split-layout/openThreadInSplit", () => ({
  openThreadInSplit: openThreadInSplitMock,
}));

function expectClasses(el: Element | null | undefined, ...names: string[]) {
  expect(el).toBeTruthy();

  for (const name of names) expect(el?.classList.contains(name)).toBe(true);
}

function expectNoClasses(el: Element | null | undefined, ...names: string[]) {
  expect(el).toBeTruthy();

  for (const name of names) expect(el?.classList.contains(name)).toBe(false);
}

function expectAttr(
  el: Element | null | undefined,
  name: string,
  value?: string,
) {
  expect(el).toBeTruthy();

  if (value === undefined) expect(el?.hasAttribute(name)).toBe(true);
  else expect(el?.getAttribute(name)).toBe(value);
}

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({
    data: {
      generalSettings: {
        ...defaultAppSettings,
        showKeyboardHints: testState.showKeyboardHints,
      },
      keybindingOverrides: testState.overrides,
      keybindings: [PALETTE_BINDING, THREAD_SEARCH_BINDING, THREAD_NEW_BINDING],
      defaultKeybindings: [
        PALETTE_BINDING,
        THREAD_SEARCH_BINDING,
        ...defaults(
          "thread.new",
          "thread.next",
          "panel.toggle",
          "terminal.open",
          "composer.focus",
          "browser.reload",
        ),
      ],
    },
  }),
}));

vi.mock("@/lib/omnyo-desktop", () => ({ getOmnyoDesktopInfo: () => null }));

vi.mock("@/hooks/useHostDaemon", () => ({
  useHostDaemon: () => ({ hasDaemon: false }),
  useLocalHostDaemonAccess: () => ({
    accessState: testState.filesAvailable
      ? "permission-required"
      : "unavailable",
  }),
}));

vi.mock("@/lib/app-query-client", () => ({
  appQueryClient: { fetchQuery: () => Promise.resolve(testState.plugins) },
}));

vi.mock("@/components/ui/app-route-anchor", () => ({
  useActivatedRouteNavigate: () => routeNavigateMock,
  useRouteNavigate: () => routeNavigateMock,
}));

vi.mock("@/hooks/usePromptDraftStorage", () => ({
  usePromptDraftHasInput: (scope: { kind: string; threadId?: string }) =>
    scope.kind === "thread" &&
    modeState.threadDraftIds.has(scope.threadId ?? ""),
}));

vi.mock("@/hooks/queries/sidebar-navigation-query", () => ({
  useSidebarNavigation: () => {
    const threads = modeState.activeRecents;

    return {
      data: useMemo(
        () => ({
          projects: [
            {
              id: "project-1",
              name: "Palette project",
              threads,
            },
          ],
          personalProject: {
            id: "proj_personal",
            name: "Personal",
            threads: [],
          },
        }),
        [threads],
      ),
      isLoading: modeState.recentLoading,
      isError: modeState.recentError,
    };
  },
}));

vi.mock("@/hooks/queries/palette-thread-queries", () => ({
  usePaletteRecentArchivedThreads: () => ({
    data: modeState.archivedRecents,
    isLoading: false,
    isError: false,
  }),
}));

vi.mock("@/hooks/queries/thread-queries", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/queries/thread-queries")>();

  const { useSyncExternalStore } = await import("react");

  const subscribe = (listener: () => void) => {
    modeState.searchListeners.add(listener);

    return () => {
      modeState.searchListeners.delete(listener);
    };
  };

  return {
    ...actual,
    useThreadSearch: ({ query }: { query: string }) => ({
      data: useSyncExternalStore(subscribe, () => modeState.searchResponse),
      debouncedQuery: modeState.debouncedQuery ?? query.trim(),
      hasSearchableQuery: query.trim().length >= 2,
      isDebouncing: false,
      isError: modeState.searchError,
      isFetching: false,
      isLoading: modeState.searchLoading,
      refetch: vi.fn().mockResolvedValue(undefined),
    }),
  };
});

function Handler({ command }: { command: AppCommandId }) {
  useAppCommandHandler(command, ({ target }) => {
    testState.calls.push(command);
    testState.targets.push(target);

    return true;
  });

  return null;
}

function LocationProbe() {
  return <output data-testid="location">{useLocation().pathname}</output>;
}

const threadUpdatedAt = Date.now();

const makeThread = (
  id: string,
  overrides: Partial<ThreadListEntry> = {},
): ThreadListEntry =>
  makeThreadListEntry({
    id,
    projectId: "project-1",
    title: `Title ${id}`,
    titleFallback: `Title ${id}`,
    latestAttentionAt: 1,
    createdAt: 1,
    updatedAt: threadUpdatedAt,
    ...overrides,
  });

const makeMatch = (
  text: string,
  term: string,
  sourceSeq: number | null,
  sourceKind:
    | "title"
    | "user_message"
    | "assistant_message" = "assistant_message",
) => {
  const start = text.toLowerCase().indexOf(term.toLowerCase());

  return {
    sourceKind,
    text,
    highlightRanges: [{ start, end: start + term.length }],
    sourceSeq,
  };
};

const emptySearch = { total: 0, results: [] };

const setSearchResults = (
  active: ThreadSearchResponse["active"]["results"] = [],
  archived: ThreadSearchResponse["archived"]["results"] = [],
) => {
  modeState.searchResponse = {
    active: { total: active.length, results: active },
    archived: { total: archived.length, results: archived },
  };
};

function renderPalette({
  role = "owner",
  compact = false,
  layout = null,
  lifecycles = ["active"],
}: {
  role?: "owner" | "member";
  compact?: boolean;
  layout?: SplitLayout | null;
  lifecycles?: ThreadArchiveFilter[];
} = {}) {
  const store = createStore();
  store.set(splitLayoutAtom, layout);
  store.set(paletteThreadLifecyclesAtom, lifecycles);

  const { queryClient } = createQueryClientTestHarness();
  queryClient.setQueryData(teamMeQueryKey(), { ...DEFAULT_SOLO_TEAM_ME, role });

  const result = renderWithProviders(
    <AppCommandProvider>
      <button type="button" data-testid="origin">
        origin
      </button>
      {(
        [
          "thread.new",
          "thread.search",
          "thread.next",
          "panel.toggle",
          "terminal.open",
          "composer.focus",
          "browser.reload",
        ] as AppCommandId[]
      ).map((cmd) => (
        <Handler key={cmd} command={cmd} />
      ))}
      <CommandPalette threadId={null} projectId={null} />
      <LocationProbe />
    </AppCommandProvider>,
    {
      queryClient,
      store,
      compactViewport: compact,
      router: true,
      tooltip: true,
    },
  );

  screen.getByTestId("origin").focus();

  return { ...result, store };
}

function deliverSearchResponse(response: ThreadSearchResponse | undefined) {
  act(() => {
    modeState.searchResponse = response;

    for (const listener of modeState.searchListeners) listener();
  });
}

const keyEvent = (init: KeyboardEventInit) =>
  new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });

const dispatchChord = (init: KeyboardEventInit) => {
  const event = keyEvent(init);
  (document.activeElement ?? window).dispatchEvent(event);

  return event;
};

const openPalette = () =>
  dispatchChord({ key: "p", ctrlKey: true, shiftKey: true });

const openThreadSearch = () => dispatchChord({ key: "k", ctrlKey: true });

const searchField = () => screen.getByRole("combobox");

const threadSearchInput = () =>
  screen.findByRole("combobox", { name: "Search threads" });

const commandList = () => screen.getByRole("listbox", { name: "Commands" });

const bucketGroup = (name: string) =>
  within(commandList()).getByRole("group", { name });

const optionTitles = () =>
  screen.getAllByRole("option").map((o) => o.textContent);

const selectedOption = () =>
  screen
    .getAllByRole("option")
    .find((o) => o.getAttribute("aria-selected") === "true");

const typeQuery = (value: string) =>
  fireEvent.change(searchField(), { target: { value } });

const pressKey = (key: string, extra: KeyboardEventInit = {}) =>
  fireEvent.keyDown(searchField(), { key, ...extra });

async function openCommandsAndWait() {
  const event = openPalette();
  await waitFor(() => expect(searchField()).toBeTruthy());

  return event;
}

afterEach(() => {
  testState.overrides = [];
  cleanup();
  removePluginSlotRegistrations("linear");
  removePluginSlotRegistrations("automations");
  resetPluginLogoStoreForTest();
  resetPluginThreadRowStatusesForTest();
  testState.calls.length = 0;
  testState.targets.length = 0;
  testState.filesAvailable = false;
  testState.showKeyboardHints = true;
  testState.plugins.length = 0;
  modeState.activeRecents = [];
  modeState.archivedRecents = [];
  modeState.threadDraftIds.clear();
  modeState.searchResponse = undefined;
  modeState.debouncedQuery = undefined;
  modeState.recentLoading = false;
  modeState.recentError = false;
  modeState.searchLoading = false;
  modeState.searchError = false;
  routeNavigateMock.mockReset();
  openThreadInSplitMock.mockReset();
  window.localStorage.clear();
});

describe("CommandPalette", () => {
  const splitLayout: SplitLayout = {
    version: 3,
    root: createPaneNode("origin", {
      kind: "thread",
      projectId: "project-1",
      threadId: "origin",
    }),
    focusedPaneId: "origin",
  };

  it.each(["click", "Control", "Meta"])(
    "opens only the selected result in a split with %s",
    async (activation) => {
      modeState.activeRecents = [
        makeThread("first"),
        makeThread("second", { updatedAt: 1 }),
      ];
      renderPalette({ layout: splitLayout });
      openThreadSearch();
      await screen.findByRole("option", { name: /Title first/ });
      pressKey("ArrowDown");
      const btn = screen.getByRole("button", { name: "Open in split" });
      expect(btn.querySelectorAll("kbd")).toHaveLength(1);
      expectClasses(btn.querySelector("kbd"), "bg-state-hover");
      expect(
        btn.parentElement?.querySelector('[aria-selected="true"]')?.textContent,
      ).toContain("Title second");
      expect(btn.closest('[role="option"]')).toBeNull();
      expect(
        screen.getAllByRole("button", { name: "Open in split" }),
      ).toHaveLength(1);
      expect(
        document.querySelectorAll(
          'button[aria-label="Open in split"][aria-hidden="true"]',
        ),
      ).toHaveLength(1);
      expect(document.querySelector("[data-palette-footer]")).toBeNull();

      if (activation === "click") fireEvent.click(btn);
      else
        pressKey("Enter", {
          ctrlKey: activation === "Control",
          metaKey: activation === "Meta",
        });
      await waitFor(() =>
        expect(openThreadInSplitMock).toHaveBeenCalledTimes(1),
      );
      expect(openThreadInSplitMock).toHaveBeenCalledWith(
        expect.objectContaining({ threadId: "second", isCompact: false }),
      );
      expect(routeNavigateMock).not.toHaveBeenCalled();
    },
  );

  it.each(["compact", "no workspace", "already open", "pane limit"])(
    "hides the split action for %s",
    async (reason) => {
      modeState.activeRecents = [
        makeThread(reason === "already open" ? "origin" : "selected"),
      ];

      const layout: SplitLayout =
        reason === "pane limit"
          ? {
              version: 3,
              root: {
                type: "split",
                dir: "row",
                sizes: Array(MAX_PANES).fill(1 / MAX_PANES),
                children: Array.from({ length: MAX_PANES }, (_, index) =>
                  createPaneNode(`pane-${index}`, {
                    kind: "thread",
                    projectId: "project-1",
                    threadId: `other-${index}`,
                  }),
                ),
              },
              focusedPaneId: "pane-0",
            }
          : splitLayout;

      renderPalette({
        compact: reason === "compact",
        layout: reason === "no workspace" ? null : layout,
      });
      openThreadSearch();
      await screen.findByRole("option");
      expect(
        screen.queryByRole("button", { name: "Open in split" }),
      ).toBeNull();

      if (reason === "compact") {
        expect(document.querySelector("kbd")).toBeNull();

        const close = screen.getByRole("button", {
          name: "Return to commands",
        });

        act(() => close.focus());
        const tip = await screen.findByRole("tooltip", { hidden: true });
        expect(tip.textContent).toContain("Return to commands");
        expect(tip.textContent).not.toContain("Esc");
      }
    },
  );

  it("keeps the split column on every row when the highlighted thread is already open", async () => {
    modeState.activeRecents = [
      makeThread("origin"),
      makeThread("second", { updatedAt: 1 }),
    ];
    renderPalette({ layout: splitLayout });
    openThreadSearch();
    await screen.findByRole("option", { name: /Title origin/ });

    const cols = () =>
      document.querySelectorAll('button[aria-label="Open in split"]');

    expect(cols()).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Open in split" })).toBeNull();
    pressKey("ArrowDown");
    expect(cols()).toHaveLength(2);
    expect(
      screen.getAllByRole("button", { name: "Open in split" }),
    ).toHaveLength(1);
  });

  it("expands Show more on modifier Enter without opening a split, and hides the action for no matches", async () => {
    setSearchResults(
      Array.from({ length: 8 }, (_, i) => ({
        thread: makeThread(`match-${i}`),
        matches: [],
      })),
    );
    renderPalette({ layout: splitLayout });
    openThreadSearch();
    await threadSearchInput();
    typeQuery("match");
    pressKey("End");
    expect(selectedOption()?.textContent).toContain("Show more");
    expect(screen.queryByRole("button", { name: "Open in split" })).toBeNull();
    pressKey("Enter", { metaKey: true });
    expect(screen.getAllByRole("option")).toHaveLength(8);
    expect(openThreadInSplitMock).not.toHaveBeenCalled();
    setSearchResults();
    typeQuery("missing");
    await screen.findByText("No matching threads");
    expect(screen.queryByRole("button", { name: "Open in split" })).toBeNull();
  });

  it("preserves archived message anchors for split opening", async () => {
    setSearchResults(
      [],
      [
        {
          thread: makeThread("archived-message", { archivedAt: Date.now() }),
          matches: [
            makeMatch("matching message", "matching", 42, "user_message"),
          ],
        },
      ],
    );
    renderPalette({ layout: splitLayout, lifecycles: ["archived"] });
    openThreadSearch();
    await threadSearchInput();
    typeQuery("matching");
    pressKey("Enter", { metaKey: true });
    await waitFor(() => expect(openThreadInSplitMock).toHaveBeenCalledTimes(1));
    expect(openThreadInSplitMock).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: "archived-message",
        state: { searchMessageSeq: 42, searchThreadId: "archived-message" },
      }),
    );
    expect(routeNavigateMock).not.toHaveBeenCalled();
  });

  it.each(["commands", "threads"])(
    "runs an available shortcut from %s even with no matches, after closing and restoring focus",
    async (mode) => {
      renderPalette();

      if (mode === "commands") openPalette();
      else openThreadSearch();
      await waitFor(() => expect(searchField()).toBeTruthy());
      typeQuery("no-such-result");
      expect(screen.queryAllByRole("option")).toHaveLength(0);
      pressKey("o", { ctrlKey: true, shiftKey: true });
      await waitFor(() => expect(testState.calls).toEqual(["thread.new"]));
      expect(screen.queryByRole("combobox")).toBeNull();
      expect(testState.targets).toEqual([screen.getByTestId("origin")]);
      expect(document.activeElement).toBe(screen.getByTestId("origin"));
    },
  );

  it("switches modes by shortcut without losing the invocation target or intercepting editing, repeat, and composition events", async () => {
    renderPalette();
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
    openThreadSearch();
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Search threads" }),
      ).toBeTruthy(),
    );
    openPalette();
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Search commands" }),
      ).toBeTruthy(),
    );
    expect(fireEvent.keyDown(searchField(), { key: "a", ctrlKey: true })).toBe(
      true,
    );

    for (const ignored of [{ repeat: true }, { isComposing: true }])
      pressKey("o", { ctrlKey: true, shiftKey: true, ...ignored });
    expect(testState.calls).toEqual([]);
    pressKey("o", { ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(testState.calls).toEqual(["thread.new"]));
    expect(testState.targets).toEqual([screen.getByTestId("origin")]);
  });

  it.each([false, true])(
    "shows shortcut keycaps only on desktop, including filtered plugin results (compact: %s)",
    async (compact) => {
      setPluginSlotRegistrations(
        "linear",
        collectPluginAppRegistrations({
          __omnyoPluginApp: true,
          setup(app) {
            app.commands.register({
              id: "open-issue",
              title: "Linear: open issue",
              defaultShortcut: { key: "i", mod: true, shift: true },
              run: () => {},
            });
          },
        }),
      );
      renderPalette({ compact });
      expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
      expect(commandList().querySelectorAll("kbd").length).toBe(
        compact ? 0 : 3,
      );
      expect(optionTitles().some((t) => t?.includes("New chat"))).toBe(true);
      typeQuery("linear");
      const row = screen.getByRole("option");
      expect(row.textContent).toContain("Linear: open issue");
      expect(row.querySelectorAll("kbd").length).toBe(compact ? 0 : 1);
    },
  );

  it("opens on its chord and lists the commands that apply", async () => {
    renderPalette();
    const event = await openCommandsAndWait();
    expect(event.defaultPrevented).toBe(true);
    const titles = optionTitles();
    expect(titles?.[0]).toContain("New chat");
    expect(titles).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Search threads"),
        expect.stringContaining("General settings"),
        expect.stringContaining("Open terminal"),
      ]),
    );
    expect(titles.length).toBeGreaterThan(5);
  });

  it("groups resting commands, hides empty plugins, and distinguishes drill-in rows", async () => {
    renderPalette();
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);

    const groups = within(commandList()).getAllByRole("group");
    expect(groups.map((g) => g.getAttribute("data-palette-bucket"))).toEqual([
      "Threads",
      "Actions",
      "Settings",
    ]);
    expect(
      within(commandList()).queryByRole("group", { name: "Plugins" }),
    ).toBeNull();

    for (const [index, label] of ["Threads", "Actions", "Settings"].entries()) {
      const header = within(groups[index] as HTMLElement).getByText(label, {
        selector: "div",
      });

      expectClasses(
        header,
        "px-2",
        "py-1",
        "text-xs",
        "font-normal",
        "text-subtle-foreground",
      );
      expectNoClasses(header, "bg-muted/30", "opacity-60");
    }

    expectClasses(commandList(), "p-1");
    expectClasses(
      commandList().parentElement,
      "overflow-hidden",
      "bg-background",
    );
    expectClasses(
      screen.getByTestId("command-palette"),
      "max-w-[640px]",
      "rounded-2xl",
      "shadow-(--material-shadow-float)",
    );
    expectClasses(searchField().closest("[data-palette-input-frame]"), "h-10");
    expectNoClasses(
      searchField().closest("[data-palette-input-frame]"),
      "border",
      "bg-command-palette-search",
      "rounded-md",
      "shadow-xs",
      "px-3",
    );
    expectClasses(
      searchField().closest("[data-palette-input-band]"),
      "border-b",
      "bg-background",
      "px-3",
      "py-1",
    );
    expectClasses(searchField(), "placeholder:text-subtle-foreground");
    expectNoClasses(searchField(), "placeholder:opacity-70");
    expect(
      commandList().querySelectorAll("[data-palette-scroll-sentinel]"),
    ).toHaveLength(2);
    expect(
      screen
        .getByTestId("command-palette")
        .querySelector("[data-palette-footer]"),
    ).toBeNull();
    const rootDesc = searchField().getAttribute("aria-describedby");
    expect(rootDesc).not.toBeNull();
    expect(document.getElementById(rootDesc ?? "")?.textContent).toContain(
      "Use Escape to close the command palette.",
    );

    const threadRows = within(bucketGroup("Threads")).getAllByRole("option");
    expect(threadRows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("New chat"),
      expect.stringContaining("Search threads"),
      expect.stringContaining("Next thread"),
    ]);

    for (const row of threadRows)
      expect(within(row).queryByText("Threads")).toBeNull();

    const searchRow = threadRows[1] as HTMLElement;
    expectClasses(searchRow.querySelector("kbd"), "bg-state-hover");
    expectNoClasses(searchRow.querySelector("kbd"), "opacity-60");
    expectAttr(searchRow, "data-palette-action-kind", "drill-in");
    expect(searchRow.textContent).toContain("Search threads…");
    expect(searchRow.querySelector('[data-icon="ChevronRight"]')).toBeNull();
    expect(searchRow.textContent).toContain("Opens a search view");

    const actionRows = within(bucketGroup("Actions")).getAllByRole("option");
    expect(actionRows[0]?.textContent).not.toContain("Window and layout");
    expect(actionRows[1]?.textContent).not.toContain("Workspace");
    expect(actionRows[2]?.textContent).not.toContain("Composer and models");
    expect(actionRows[3]?.textContent).toContain("Browser");

    for (const row of [...threadRows, ...actionRows])
      expectClasses(row, "px-2", "py-1.5", "min-h-8");
    expect(commandList().querySelector("[data-icon]")).toBeNull();
    expectClasses(threadRows[0], "bg-state-hover", "text-foreground");
    expectAttr(actionRows[0], "data-palette-action-kind", "terminal");
    expect(
      actionRows[0]?.querySelector('[data-icon="ChevronRight"]'),
    ).toBeNull();
    pressKey("ArrowDown");
    expectClasses(searchRow, "bg-state-hover", "text-foreground");
  });

  it("enters thread mode from its existing command and pops one level per Escape", async () => {
    modeState.activeRecents = [makeThread("selected")];
    renderPalette();
    const event = openThreadSearch();
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Search threads" }),
      ).toBeTruthy(),
    );
    expect(event.defaultPrevented).toBe(true);
    const modeSelect = screen.getByRole("button", { name: "Threads search" });
    expectAttr(modeSelect, "aria-pressed", "true");
    expect(modeSelect.querySelector('[data-icon="Search"]')).not.toBeNull();
    expectClasses(modeSelect.parentElement, "bg-state-active");
    expectNoClasses(modeSelect.parentElement, "bg-background/70");
    expectAttr(
      screen.getByRole("button", { name: "Return to commands" }),
      "data-tab-pill-close",
    );
    expect(screen.queryByRole("button", { name: "Thread scope" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open in split" })).toBeNull();
    expect(document.querySelector("[data-palette-footer]")).toBeNull();

    const descId = screen
      .getByRole("combobox", { name: "Search threads" })
      .getAttribute("aria-describedby");

    expect(descId).not.toBeNull();
    expect(document.getElementById(descId ?? "")?.textContent).toContain(
      "Use Escape to return to commands.",
    );

    pressKey("Escape");
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Search commands" }),
      ).toBeTruthy(),
    );
    expect(screen.queryByRole("button", { name: "Thread scope" })).toBeNull();
    pressKey("Escape");
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
  });

  it("uses the shared tab-pill clear affordance without running the mode command", async () => {
    renderPalette();
    openThreadSearch();
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Search threads" }),
      ).toBeTruthy(),
    );

    const clearMode = screen.getByRole("button", {
      name: "Return to commands",
    });

    expect(clearMode.querySelector('[data-icon="X"]')).not.toBeNull();
    expectClasses(
      clearMode,
      "opacity-0",
      "group-hover/tab-pill:opacity-100",
      "focus-visible:opacity-100",
    );
    fireEvent.click(clearMode);
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Search commands" }),
      ).toBeTruthy(),
    );
    expect(testState.calls).toEqual([]);
    const commandsAfterExit = optionTitles();
    expect(commandsAfterExit).toEqual(
      expect.arrayContaining([
        expect.stringContaining("New chat"),
        expect.stringContaining("General settings"),
      ]),
    );
    expect(
      screen
        .getByTestId("command-palette")
        .querySelector("[data-palette-footer]"),
    ).toBeNull();

    const searchCmd = within(bucketGroup("Threads"))
      .getAllByRole("option")
      .find((r) => r.textContent?.includes("Search threads"));

    fireEvent.click(searchCmd as HTMLElement);
    fireEvent.click(
      await screen.findByRole("button", { name: "Return to commands" }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Search commands" }),
      ).toBeTruthy(),
    );
    expect(testState.calls).toEqual([]);
    pressKey("Escape");
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    await openCommandsAndWait();
    expect(optionTitles()).toEqual(commandsAfterExit);
  });

  it.each(["", "no match"])(
    "shares the thread-list empty style for query '%s' without a create action",
    async (query) => {
      renderPalette();
      openThreadSearch();
      await threadSearchInput();
      typeQuery(query);

      const message = await screen.findByText(
        query === "" ? "No threads" : "No matching threads",
      );

      expectClasses(message.parentElement, "justify-center", "px-3", "py-4");
      expectClasses(message, "text-xs", "text-subtle-foreground");
      expect(message.className).not.toMatch(
        /(?:^|\s)text-subtle-foreground\/60(?:\s|$)/u,
      );
      expect(
        message.parentElement?.querySelector('[data-icon="MessageSquare"]'),
      ).not.toBeNull();
      const palette = screen.getByTestId("command-palette");
      // INVARIANT: Activity keeps the inactive command list in the DOM. Thread search must expose no New chat button or option.
      expect(
        within(palette).queryByRole("button", { name: "New chat" }),
      ).toBeNull();
      expect(screen.queryByRole("option")).toBeNull();
      const results = screen.getByRole("listbox", { name: "Threads" });
      expect(within(results).queryAllByRole("group")).toHaveLength(0);

      for (const heading of ["Recent", "Threads", "Archived"])
        expect(
          within(results).queryByText(heading, { exact: true }),
        ).toBeNull();
      expect(searchField().hasAttribute("aria-activedescendant")).toBe(false);
      expect(palette.querySelector("[data-palette-footer]")).toBeNull();
      pressKey("Enter");
      pressKey("Enter", { metaKey: true });
      pressKey("Enter", { ctrlKey: true });
      expect(
        screen.getByRole("combobox", { name: "Search threads" }),
      ).toBeTruthy();
      expect(testState.calls).toEqual([]);
      expect(routeNavigateMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["loading", "Loading threads"],
    ["error", "Couldn’t load threads"],
  ])(
    "does not mistake %s for a genuinely empty account",
    async (state, message) => {
      modeState.recentLoading = state === "loading";
      modeState.recentError = state === "error";
      renderPalette();
      openThreadSearch();
      await screen.findByText(message);
      expect(screen.queryByText("No threads")).toBeNull();
      expect(screen.queryByRole("option")).toBeNull();
      expect(searchField().hasAttribute("aria-activedescendant")).toBe(false);
      expect(
        screen
          .getByTestId("command-palette")
          .querySelector("[data-palette-footer]"),
      ).toBeNull();
    },
  );

  it("explains Escape at the mode exit control without adding a footer hint", async () => {
    renderPalette();
    openThreadSearch();

    const close = await screen.findByRole("button", {
      name: "Return to commands",
    });

    act(() => close.focus());
    expect((await screen.findByRole("tooltip")).textContent).toContain(
      "Return to commands (Esc)",
    );
    expect(document.querySelector("[data-palette-footer]")).toBeNull();
    fireEvent.keyDown(close, { key: "Escape" });
    await screen.findByRole("combobox", { name: "Search commands" });
  });

  it("returns from an empty thread query with Backspace", async () => {
    renderPalette();
    openThreadSearch();
    fireEvent.keyDown(await threadSearchInput(), { key: "Backspace" });
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Search commands" }),
      ).toBeTruthy(),
    );
    expect(testState.calls).toEqual([]);
  });

  it("shows active recents in update order with project metadata and follow-up status", async () => {
    modeState.activeRecents = [
      makeThread("saved-draft", { status: "pending", updatedAt: 1 }),
      makeThread("older", { updatedAt: Date.now() - 100 }),
      makeThread("newer", { updatedAt: Date.now(), lastReadAt: Date.now() }),
    ];
    modeState.threadDraftIds.add("newer");
    setSearchResults(
      [],
      [
        {
          thread: makeThread("archived", { archivedAt: Date.now() }),
          matches: [],
        },
      ],
    );
    renderPalette();
    openThreadSearch();
    await threadSearchInput();
    const results = screen.getByRole("listbox", { name: "Threads" });
    const rows = within(results).getAllByRole("option");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining("Title newer"),
      expect.stringContaining("Title older"),
      expect.stringContaining("Title saved-draft"),
    ]);
    expect(screen.queryByRole("button", { name: "Thread scope" })).toBeNull();
    expect(
      within(rows[0]).getByRole("img", {
        name: "Thread has unsubmitted draft",
      }),
    ).toBeTruthy();
    expect(rows[0].querySelector('[data-icon="Edit"]')).not.toBeNull();
    expect(results.querySelectorAll('[data-icon="Folder"]')).toHaveLength(3);
    expectClasses(results, "p-1");
    expectClasses(within(results).getByText("Active"), "px-2", "py-1");

    for (const row of rows) {
      const metadata = row.querySelector("[data-palette-thread-metadata]");
      expect(metadata?.textContent).toContain("Palette project");
      expectClasses(metadata, "min-w-0", "truncate", "text-subtle-foreground");
      expectClasses(row, "px-2", "py-1.5", "min-h-11");
    }
  });

  it("keeps the highlighted thread across filter changes and clamps it when removed", async () => {
    modeState.activeRecents = [
      makeThread("first"),
      makeThread("selected", { updatedAt: 1 }),
    ];
    modeState.archivedRecents = [makeThread("archived", { archivedAt: 1 })];
    const { store } = renderPalette();
    openThreadSearch();
    const input = await threadSearchInput();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(selectedOption()?.textContent).toContain("Title selected");
    act(() => store.set(paletteThreadLifecyclesAtom, ["archived", "active"]));
    expect(
      screen.getAllByRole("group").map((g) => g.textContent?.split("Title")[0]),
    ).toEqual(["Active", "Archived"]);
    expect(selectedOption()?.textContent).toContain("Title selected");
    act(() => store.set(paletteThreadLifecyclesAtom, ["archived"]));
    expect(selectedOption()?.textContent).toContain("Title archived");
    expect(input.getAttribute("aria-activedescendant")).toBe(
      selectedOption()?.id,
    );
  });

  it("operates the lifecycle filter with the keyboard without selecting a result", async () => {
    modeState.activeRecents = [makeThread("active")];
    const { store } = renderPalette();
    openThreadSearch();
    await threadSearchInput();

    const trigger = screen.getByRole("button", {
      name: "Filter and sort: Active, Relevance",
    });

    expectClasses(trigger, "text-subtle-foreground");
    act(() => trigger.focus());
    fireEvent.keyDown(trigger, { key: "ArrowDown" });

    const archived = await screen.findByRole("menuitemcheckbox", {
      name: "Archived",
    });

    act(() => archived.focus());
    fireEvent.keyDown(archived, { key: "Enter" });
    expect(store.get(paletteThreadLifecyclesAtom)).toEqual([
      "active",
      "archived",
    ]);
    expect(trigger.getAttribute("aria-label")).toBe(
      "Filter and sort: All, Relevance",
    );
    expect(routeNavigateMock).not.toHaveBeenCalled();
    fireEvent.keyDown(archived, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(
      screen.getByRole("combobox", { name: "Search threads" }),
    ).toBeTruthy();
  });

  it.each(["", "match"])(
    "keeps saved messages with Active and caps Active at six and Archived at three for query '%s'",
    async (query) => {
      const active = Array.from({ length: 7 }, (_, i) =>
        makeThread(`active-${i}`, { status: i === 1 ? "pending" : "idle" }),
      );

      const archived = Array.from({ length: 4 }, (_, i) =>
        makeThread(`archived-${i}`, { archivedAt: 1 }),
      );

      modeState.activeRecents = active;
      modeState.archivedRecents = archived;
      setSearchResults(
        active.map((thread) => ({ thread, matches: [] })),
        archived.map((thread) => ({ thread, matches: [] })),
      );
      const { store } = renderPalette({ lifecycles: ["active", "archived"] });
      openThreadSearch();
      fireEvent.change(await threadSearchInput(), { target: { value: query } });
      expect(screen.queryByRole("group", { name: "Drafts" })).toBeNull();
      expect(
        within(screen.getByRole("group", { name: "Active" })).getAllByRole(
          "option",
        ),
      ).toHaveLength(7);
      expect(
        within(screen.getByRole("group", { name: "Archived" })).getAllByRole(
          "option",
        ),
      ).toHaveLength(4);
      fireEvent.click(
        screen.getByRole("option", { name: "Show more threads" }),
      );
      expect(
        within(screen.getByRole("group", { name: "Active" })).getAllByRole(
          "option",
        ),
      ).toHaveLength(7);
      expect(
        within(screen.getByRole("group", { name: "Archived" })).getAllByRole(
          "option",
        ),
      ).toHaveLength(4);
      expect(selectedOption()?.textContent).toContain("Title active-6");
      act(() => store.set(paletteThreadLifecyclesAtom, ["active"]));
      expect(
        screen.getByRole("option", { name: "Show more threads" }),
      ).toBeTruthy();
      expect(document.querySelector("[data-palette-footer]")).toBeNull();
    },
  );

  it("groups lifecycle with headings while preserving highlights and attention status", async () => {
    const active = makeThread("active", {
      title: "Matching active thread",
      lastReadAt: Date.now(),
    });

    const archived = makeThread("archived", {
      archivedAt: Date.now(),
      work: makeThreadWorkSummary({
        primary: {
          label: "ready-to-archive",
          reason: { code: "complete", text: "Ready to archive" },
        },
      }),
    });

    setSearchResults(
      [
        {
          thread: active,
          matches: [
            makeMatch("Matching active thread", "Matching", null, "title"),
          ],
        },
      ],
      [{ thread: archived, matches: [] }],
    );
    renderPalette({ lifecycles: ["active", "archived"] });
    openThreadSearch();
    fireEvent.change(await threadSearchInput(), { target: { value: "match" } });
    const results = screen.getByRole("listbox", { name: "Threads" });
    const rows = within(results).getAllByRole("option");
    expect(rows).toHaveLength(2);
    const match = rows[0].querySelector("mark");
    expect(match?.textContent).toContain("Matching");
    expectClasses(match, "bg-[var(--sidebar-search-match)]", "text-foreground");
    expectClasses(match?.closest(".omnyo-thread-title"), "text-foreground");
    expect(
      within(rows[1]).getByRole("img", { name: "Ready to archive" }),
    ).toBeTruthy();
    expect(
      within(results).queryByRole("img", { name: "Archived thread" }),
    ).toBeNull();
    expectClasses(within(results).getByText("Active"), "px-2", "py-1");
    expectClasses(within(results).getByText("Archived"), "px-2", "py-1");
    const groups = within(results).getAllByRole("group");
    expect(groups).toHaveLength(2);

    for (const [index, name] of ["Active", "Archived"].entries()) {
      const group = within(results).getByRole("group", { name });
      expect(within(group).getAllByRole("option")).toEqual([rows[index]]);
      const label = within(group).getByText(name);
      expect(group.getAttribute("aria-labelledby")).toBe(label.id);
      expect(group.hasAttribute("tabindex")).toBe(false);
      expect(label.hasAttribute("tabindex")).toBe(false);
    }

    expect(
      rows[1].querySelector("[data-palette-thread-metadata]")?.textContent,
    ).toBe("Palette project · just now");
    expect(within(results).queryByText("Recent")).toBeNull();
    expect(
      results.querySelectorAll("[data-palette-thread-status]"),
    ).toHaveLength(2);
    expect(within(rows[0]).getByRole("img", { name: "Done" })).toBeTruthy();
    expect(
      rows[1].querySelector("[data-palette-thread-details]")?.lastElementChild,
    ).toBe(within(rows[1]).getByRole("img", { name: "Ready to archive" }));
  });

  it("caps mixed matches, expands sections independently, and resets on query changes", async () => {
    const active = Array.from({ length: 8 }, (_, i) =>
      makeThread(`active-${i}`),
    );

    const archived = Array.from({ length: 8 }, (_, i) =>
      makeThread(`archived-${i}`, { archivedAt: Date.now() }),
    );

    modeState.activeRecents = active;
    setSearchResults(
      active.map((thread) => ({ thread, matches: [] })),
      archived.map((thread) => ({ thread, matches: [] })),
    );
    renderPalette({ lifecycles: ["active", "archived"] });
    openThreadSearch();
    const input = await threadSearchInput();
    expect(screen.getAllByRole("option")).toHaveLength(7);
    expect(screen.getByText("Show more")).toBeTruthy();
    fireEvent.change(input, { target: { value: "match" } });
    const activeGroup = screen.getByRole("group", { name: "Active" });
    const archivedGroup = screen.getByRole("group", { name: "Archived" });
    expect(
      within(activeGroup)
        .getAllByRole("option")
        .map((r) => r.textContent),
    ).toEqual([
      ...Array.from({ length: 6 }, (_, i) =>
        expect.stringContaining(`Title active-${i}`),
      ),
      "Show more",
    ]);
    expect(within(archivedGroup).getAllByRole("option")).toHaveLength(4);
    expectClasses(activeGroup, "not-last:mb-2");

    const more = within(activeGroup).getByRole("option", {
      name: "Show more threads",
    });

    expectClasses(more, "text-xs", "text-subtle-foreground");
    expectNoClasses(more, "font-medium");
    expectClasses(
      within(activeGroup).getByText("Active", { selector: "div" }),
      "text-xs",
      "font-normal",
      "text-subtle-foreground",
    );
    expect(more.querySelector('svg[aria-hidden="true"]')).not.toBeNull();

    for (let i = 0; i < 6; i++) fireEvent.keyDown(input, { key: "ArrowDown" });
    expectClasses(more.parentElement, "bg-state-hover", "text-foreground");
    expect(input.getAttribute("aria-activedescendant")).toBe(more.id);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(within(activeGroup).getAllByRole("option")).toHaveLength(8);
    expect(within(archivedGroup).getAllByRole("option")).toHaveLength(4);
    expect(input.getAttribute("aria-activedescendant")).toBe(
      within(activeGroup).getAllByRole("option")[6].id,
    );
    expect(
      within(activeGroup)
        .getAllByRole("option")[6]
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(document.activeElement).toBe(input);
    expect(routeNavigateMock).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "changed" } });
    expect(within(activeGroup).getAllByRole("option")).toHaveLength(7);
    fireEvent.click(
      within(archivedGroup).getByRole("option", {
        name: "Show more archived threads",
      }),
    );
    expect(within(activeGroup).getAllByRole("option")).toHaveLength(7);
    expect(within(archivedGroup).getAllByRole("option")).toHaveLength(8);
    expect(input.getAttribute("aria-activedescendant")).toBe(
      within(archivedGroup).getAllByRole("option")[3].id,
    );
    fireEvent.change(input, { target: { value: "" } });
    expect(screen.getByRole("group", { name: "Active" })).toBeTruthy();
    expect(screen.getAllByRole("option")).toHaveLength(7);
    expect(screen.getByText("Show more")).toBeTruthy();
  });

  it("matches loaded titles on the first character and keeps the highlight when server rows merge in", async () => {
    modeState.activeRecents = Array.from({ length: 6 }, (_, i) =>
      makeThread(`fix-${i}`, {
        title: `Fix ${i}`,
        lastReadAt: Date.now(),
        updatedAt: Date.now() - i,
      }),
    );
    renderPalette();
    openThreadSearch();
    const input = await threadSearchInput();
    fireEvent.change(input, { target: { value: "f" } });
    expect(optionTitles()).toHaveLength(6);
    expect(
      screen.getAllByRole("option")[0].querySelector("mark")?.textContent,
    ).toBe("F");
    fireEvent.change(input, { target: { value: "fix" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(selectedOption()?.textContent).toContain("Fix 1");
    deliverSearchResponse({
      active: {
        total: 2,
        results: [
          {
            thread: makeThread("message-only", { title: "Weekly sync" }),
            matches: [makeMatch("we should fix it", "fix", 7)],
          },
          {
            thread: modeState.activeRecents[2],
            matches: [makeMatch("please fix 2", "fix", 12, "user_message")],
          },
        ],
      },
      archived: emptySearch,
    });
    expect(optionTitles()).toEqual([
      expect.stringContaining("Fix 0"),
      expect.stringContaining("Fix 1"),
      expect.stringContaining("please fix 2"),
      expect.stringContaining("Fix 3"),
      expect.stringContaining("Fix 4"),
      expect.stringContaining("Fix 5"),
      "Show more",
    ]);
    expect(selectedOption()?.textContent).toContain("Fix 1");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(routeNavigateMock).toHaveBeenCalledWith(
        "/projects/project-1/threads/fix-2",
        { state: undefined },
      ),
    );
  });

  it("ranks local titles once while results settle and refreshes on query and catalog changes", async () => {
    const readTitle = vi.fn(() => "Unrelated");

    const probe = {
      ...makeThread("probe"),
      get title() {
        return readTitle();
      },
    };

    const local = makeThread("local", { title: "Fix sidebar" });
    modeState.activeRecents = [probe, local];
    modeState.debouncedQuery = "";
    renderPalette({ lifecycles: ["active", "archived"] });
    openThreadSearch();
    await threadSearchInput();

    readTitle.mockClear();
    typeQuery("fix");
    expect(optionTitles()).toEqual([expect.stringContaining("Fix sidebar")]);
    expect(readTitle).toHaveBeenCalled();
    readTitle.mockClear();

    const response = {
      active: {
        total: 1,
        results: [
          { thread: local, matches: [makeMatch("please fix it", "fix", 7)] },
        ],
      },
      archived: emptySearch,
    };

    deliverSearchResponse(response);
    expect(optionTitles()[0]).not.toContain("please fix it");
    modeState.debouncedQuery = "fix";
    deliverSearchResponse(undefined);
    expect(optionTitles()[0]).toContain("Fix sidebar");
    deliverSearchResponse(response);
    expect(optionTitles()[0]).toContain("please fix it");
    deliverSearchResponse(undefined);
    expect(optionTitles()[0]).not.toContain("please fix it");
    expect(readTitle).not.toHaveBeenCalled();

    typeQuery("side");
    expect(readTitle).toHaveBeenCalled();
    readTitle.mockClear();
    modeState.activeRecents = [probe, { ...local, title: "Side panel" }];
    deliverSearchResponse(response);
    expect(optionTitles()).toEqual([expect.stringContaining("Side panel")]);
    expect(readTitle).toHaveBeenCalled();
  });

  it("keeps a highlighted row in view when server rows push it down", async () => {
    modeState.activeRecents = Array.from({ length: 6 }, (_, i) =>
      makeThread(`fix-${i}`, {
        title: `Fix ${i}`,
        lastReadAt: Date.now(),
        updatedAt: Date.now() - i,
      }),
    );
    renderPalette();
    openThreadSearch();
    const input = await threadSearchInput();
    fireEvent.change(input, { target: { value: "fx" } });

    for (let i = 0; i < 5; i++) fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(selectedOption()?.textContent).toContain("Fix 5");
    deliverSearchResponse({
      active: {
        total: 1,
        results: [
          {
            thread: makeThread("fx-rollout", { title: "Fx rollout" }),
            matches: [makeMatch("Fx rollout", "Fx", null, "title")],
          },
        ],
      },
      archived: emptySearch,
    });
    expect(selectedOption()?.textContent).toContain("Fix 5");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(selectedOption()?.textContent).toContain("Fix 4");
    expect(optionTitles()).toContainEqual(expect.stringContaining("Fix 5"));
    expect(optionTitles()).not.toContain("Show more");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(selectedOption()?.textContent).toContain("Fix 5");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(routeNavigateMock).toHaveBeenCalledWith(
        "/projects/project-1/threads/fix-5",
        { state: undefined },
      ),
    );
  });

  it("puts an exact title match first and opens it at the latest message even when the server ranks message matches above it", async () => {
    const now = Date.now();

    const t = (id: string, title: string, minsAgo: number) =>
      makeThread(id, {
        title,
        lastReadAt: now,
        updatedAt: now - minsAgo * 60_000,
      });

    const mossPlugins = t("moss-plugins", "Moss plugins", 600);
    const sceneSeed = t("scene-seed", "SceneSeed", 5);
    const briefs = t("briefs", "Briefs & Action Cards", 10);
    const contentPlan = t("content", "Content strategy and calendar", 20);
    const blogPost = t("blog", "Plugins blog post", 30);
    const mossEditor = t("moss-editor", "Moss editor in Omnyo", 40);
    modeState.activeRecents = [
      sceneSeed,
      briefs,
      contentPlan,
      blogPost,
      mossEditor,
      mossPlugins,
    ];
    setSearchResults([
      {
        thread: sceneSeed,
        matches: [
          makeMatch(
            "The required Moss authoring files are still unavailable on this host",
            "moss",
            3,
          ),
        ],
      },
      {
        thread: briefs,
        matches: [
          makeMatch(
            "Ready at https://github.com/brsbl/bb-plugins/pull/240",
            "plugins",
            4,
          ),
        ],
      },
      {
        thread: mossPlugins,
        matches: [
          makeMatch(
            "Command: git reset --hard origin/omnyo/moss-viewer-plugin",
            "moss",
            88,
          ),
        ],
      },
      {
        thread: contentPlan,
        matches: [
          makeMatch("I pinned the three Moss notes for this post", "moss", 5),
        ],
      },
      {
        thread: blogPost,
        matches: [makeMatch("Plugins blog post", "Plugins", null, "title")],
      },
    ]);
    renderPalette();
    openThreadSearch();
    const input = await threadSearchInput();
    fireEvent.change(input, { target: { value: "moss" } });
    expect(
      screen
        .getAllByRole("option")
        .slice(0, 2)
        .map((o) => o.querySelector(".omnyo-thread-title")?.textContent)
        .sort(),
    ).toEqual(["Moss editor in Omnyo", "Moss plugins"]);

    fireEvent.change(input, { target: { value: "moss plugins" } });
    const [first] = screen.getAllByRole("option");
    expect(first.getAttribute("aria-selected")).toBe("true");
    expect(first.querySelector(".omnyo-thread-title")?.textContent).toBe(
      "Moss plugins",
    );
    expect(first.querySelector(".omnyo-thread-title mark")?.textContent).toBe(
      "Moss plugins",
    );
    expect(
      first.querySelector("[data-palette-thread-excerpt]")?.textContent,
    ).toContain("git reset");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(routeNavigateMock).toHaveBeenCalledWith(
        "/projects/project-1/threads/moss-plugins",
        { state: undefined },
      ),
    );
  });

  it("keeps the previous search out of a pending query and its failed retry", async () => {
    const actual = await vi.importActual<typeof threadQueries>(
      "@/hooks/queries/thread-queries",
    );

    const useSearch = vi
      .spyOn(threadQueries, "useThreadSearch")
      .mockImplementation(actual.useThreadSearch);

    const pending = createDeferredPromise<ThreadSearchResponse>();

    const search = vi
      .spyOn(sdk.threads, "search")
      .mockResolvedValueOnce({
        active: {
          total: 1,
          results: [{ thread: makeThread("old"), matches: [] }],
        },
        archived: emptySearch,
      })
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValue(new Error("Retry failed"));

    try {
      const { store, queryClient } = renderPalette();

      queryClient.setQueryDefaults(threadSearchQueryKeyPrefix(), {
        retry: 1,
        retryDelay: 0,
      });
      openThreadSearch();
      await threadSearchInput();
      typeQuery("old");
      await waitFor(() => expect(optionTitles()[0]).toContain("Title old"));

      typeQuery("next");
      await waitFor(() => expect(search).toHaveBeenCalledTimes(2));
      expect(screen.queryByRole("option")).toBeNull();
      expect(screen.getByText("Searching threads")).toBeTruthy();
      act(() => store.set(paletteThreadLifecyclesAtom, ["active", "archived"]));
      expect(screen.queryByRole("option")).toBeNull();

      pending.reject(new Error("Search failed"));
      await screen.findByText("Couldn’t load threads");
      expect(search.mock.calls.map(([input]) => input.query)).toEqual([
        "old",
        "next",
        "next",
      ]);
      expect(screen.queryByRole("option")).toBeNull();
    } finally {
      search.mockRestore();
      useSearch.mockRestore();
    }
  });

  it("keeps loaded matches when the server search fails", async () => {
    modeState.activeRecents = [makeThread("fix", { title: "Fix it" })];
    modeState.searchError = true;
    renderPalette();
    openThreadSearch();
    const input = await threadSearchInput();
    fireEvent.change(input, { target: { value: "fix" } });
    expect(optionTitles()).toEqual([expect.stringContaining("Fix it")]);
    expect(screen.queryByText("Couldn’t load threads")).toBeNull();
    fireEvent.change(input, { target: { value: "zz" } });
    await screen.findByText("Couldn’t load threads");
  });

  it("highlights the project name for threads listed by project", async () => {
    modeState.activeRecents = [makeThread("other", { title: "Unrelated" })];
    renderPalette();
    openThreadSearch();
    fireEvent.change(await threadSearchInput(), { target: { value: "pal" } });

    const metadata = screen
      .getByRole("option", { name: /Unrelated/ })
      .querySelector("[data-palette-thread-metadata]");

    expect(metadata?.querySelector("mark")?.textContent).toBe("Pal");
  });

  it.each([
    [["active"], "No matching threads"],
    [["archived"], "Type at least 2 characters"],
  ] as const)(
    "explains a one-character miss with lifecycles %j",
    async (lifecycles, message) => {
      modeState.activeRecents = [makeThread("fix", { title: "Fix it" })];
      renderPalette({ lifecycles: [...lifecycles] });
      openThreadSearch();
      fireEvent.change(await threadSearchInput(), { target: { value: "z" } });
      await screen.findByText(message);
      expect(screen.queryByRole("option")).toBeNull();
    },
  );

  it.each(["active", "archived"] as const)(
    "shows six %s-only matches and opens a revealed result",
    async (lifecycle) => {
      const threads = Array.from({ length: 7 }, (_, i) =>
        makeThread(`${lifecycle}-${i}`, {
          archivedAt: lifecycle === "archived" ? Date.now() : null,
        }),
      );

      modeState.searchResponse = {
        active: emptySearch,
        archived: emptySearch,
        [lifecycle]: {
          total: 7,
          results: threads.map((thread) => ({ thread, matches: [] })),
        },
      };
      renderPalette({ lifecycles: [lifecycle] });
      openThreadSearch();
      const input = await threadSearchInput();
      fireEvent.change(input, { target: { value: "match" } });
      expect(screen.getAllByRole("group")).toHaveLength(1);
      const rows = screen.getAllByRole("option");
      expect(rows).toHaveLength(7);
      expect(rows[5].textContent).toContain(`Title ${lifecycle}-5`);
      expect(rows[6].textContent).toBe("Show more");
      fireEvent.keyDown(input, { key: "End" });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(screen.queryByText("Show more")).toBeNull();
      expect(screen.getAllByRole("option")).toHaveLength(7);
      expect(screen.getAllByRole("option")[6].textContent).toContain(
        `Title ${lifecycle}-6`,
      );
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(routeNavigateMock).toHaveBeenCalled());
      expect(routeNavigateMock.mock.calls[0][0]).toContain(`${lifecycle}-6`);
    },
  );

  it("keeps active and archived search results and restores active recents on clear", async () => {
    modeState.activeRecents = [makeThread("recent-active")];
    setSearchResults(
      [{ thread: makeThread("active"), matches: [] }],
      [
        {
          thread: makeThread("archived", { archivedAt: Date.now() }),
          matches: [],
        },
      ],
    );
    renderPalette({ lifecycles: ["active", "archived"] });
    openThreadSearch();
    const input = await threadSearchInput();
    fireEvent.change(input, { target: { value: "match" } });
    const results = screen.getByRole("listbox", { name: "Threads" });
    const rows = within(results).getAllByRole("option");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("Title active");
    expect(rows[1]?.textContent).toContain("Title archived");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(rows[1]?.getAttribute("aria-selected")).toBe("true");
    expect(input.getAttribute("aria-activedescendant")).toBe(rows[1].id);
    expect(rows[1].closest('[role="group"]')).toBe(
      within(results).getByRole("group", { name: "Archived" }),
    );
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(rows[0]?.getAttribute("aria-selected")).toBe("true");
    fireEvent.change(input, { target: { value: "" } });
    expect(within(results).getAllByRole("option")).toHaveLength(1);
    expect(within(results).getByRole("option").textContent).toContain(
      "recent-active",
    );
    expect(
      within(results).getByRole("option").getAttribute("aria-selected"),
    ).toBe("true");
    expect(within(results).getByText("Active")).toBeTruthy();
    expect(within(results).getAllByRole("group")).toHaveLength(1);
    expect(
      within(within(results).getByRole("group", { name: "Active" })).getByRole(
        "option",
      ),
    ).toBe(within(results).getByRole("option"));
    expect(within(results).queryByText("Threads", { exact: true })).toBeNull();
    expect(within(results).queryByText("Archived")).toBeNull();
  });

  it.each(["", "match"])(
    "shows authoritative work status after left-aligned metadata for query '%s'",
    async (query) => {
      const threads = [
        makeThread("idle", { lastReadAt: Date.now() }),
        makeThread("working", {
          lastReadAt: Date.now(),
          work: makeThreadWorkSummary({
            primary: {
              label: "working",
              reason: { code: "turn", text: "Working" },
            },
          }),
          runtime: { displayStatus: "active" },
        }),
        makeThread("draft", { lastReadAt: Date.now() }),
        makeThread("waiting", {
          hasPendingInteraction: true,
          work: makeThreadWorkSummary({
            primary: {
              label: "needs-you",
              reason: { code: "input", text: "Needs input" },
            },
          }),
        }),
        makeThread("workflow", {
          lastReadAt: Date.now(),
          work: makeThreadWorkSummary({
            primary: {
              label: "working",
              reason: { code: "workflow", text: "Workflow running" },
            },
          }),
          activity: {
            ...makeThread("workflow").activity,
            activeWorkflowCount: 1,
          },
        }),
      ];

      modeState.threadDraftIds.add("draft");
      modeState.activeRecents = threads;
      setSearchResults(threads.map((thread) => ({ thread, matches: [] })));
      renderPalette();
      openThreadSearch();
      fireEvent.change(await threadSearchInput(), { target: { value: query } });
      const results = screen.getByRole("listbox", { name: "Threads" });
      await waitFor(() =>
        expect(within(results).getAllByRole("option")).toHaveLength(5),
      );

      const idleRow = within(results).getByRole("option", {
        name: /Title idle/,
      });

      expect(within(idleRow).getByRole("img", { name: "Done" })).toBeTruthy();
      expect(
        idleRow.querySelector("[data-palette-thread-status]"),
      ).toBeTruthy();
      expect(
        idleRow.querySelector("[data-palette-thread-details]")?.children,
      ).toHaveLength(3);

      for (const [title, label, icon] of [
        ["Title working", "Working", null],
        ["Title draft", "Thread has unsubmitted draft", "Edit"],
        ["Title waiting", "Needs you", "CircleQuestion"],
        ["Title workflow", "Working", null],
      ] satisfies [string, string, string | null][]) {
        const row = within(results).getByRole("option", {
          name: new RegExp(title),
        });

        const status = within(row).getByRole("img", { name: label });
        const details = row.querySelector("[data-palette-thread-details]");

        const metadata = details?.querySelector(
          "[data-palette-thread-metadata]",
        );

        const separator = details?.querySelector(
          "[data-palette-thread-status-separator]",
        );

        expect(details?.firstElementChild).toBe(metadata);
        expect(metadata?.nextElementSibling).toBe(separator);
        expect(separator?.textContent).toContain("·");
        expect(separator?.getAttribute("aria-hidden")).toBe("true");
        expect(separator?.nextElementSibling).toBe(status);
        expectClasses(status, "size-3.5", "shrink-0", "cursor-default");
        expectClasses(
          icon === null
            ? status.querySelector(".omnyo-spinner")?.parentElement
            : status.querySelector(`[data-icon="${icon}"]`),
          "size-3.5",
        );
        expect(status.hasAttribute("tabindex")).toBe(false);
        expect(status.closest('button, [role="button"]')).toBeNull();
        const projectIcon = metadata?.querySelector('[data-icon="Folder"]');
        expectClasses(projectIcon, "size-3.5");
        expect(projectIcon?.getAttribute("aria-hidden")).toBe("true");
        expect(
          row.querySelector("[data-palette-thread-metadata]")?.textContent,
        ).toContain("Palette project");
      }

      expect(within(results).getByText("Active")).toBeTruthy();
      expect(within(results).queryByText("Archived")).toBeNull();
    },
  );

  it("uses live plugin status with the sidebar's attention priority", async () => {
    modeState.activeRecents = [
      makeThread("plugin", { lastReadAt: Date.now() }),
      makeThread("waiting", {
        hasPendingInteraction: true,
        work: makeThreadWorkSummary({
          primary: {
            label: "needs-you",
            reason: { code: "input", text: "Needs input" },
          },
        }),
      }),
    ];

    const pluginStatus = {
      icon: "Check",
      label: "Checks passed",
      tone: "success" as const,
    };

    setPluginThreadRowStatus("waiting", "checks", pluginStatus);
    renderPalette();
    openThreadSearch();
    await threadSearchInput();
    const row = screen.getByRole("option", { name: /Title plugin/ });
    expect(within(row).getByRole("img", { name: "Done" })).toBeTruthy();
    act(() => setPluginThreadRowStatus("plugin", "checks", pluginStatus));
    const status = within(row).getByRole("img", { name: "Checks passed" });
    expectClasses(status.querySelector('[data-icon="Check"]'), "size-3.5");
    expect(
      within(screen.getByRole("option", { name: /Title waiting/ })).getByRole(
        "img",
        { name: "Needs you" },
      ),
    ).toBeTruthy();
    expect(
      within(screen.getByRole("option", { name: /Title waiting/ })).queryByRole(
        "img",
        { name: "Checks passed" },
      ),
    ).toBeNull();
    act(() => resetPluginThreadRowStatusesForTest());
    expect(within(row).getByRole("img", { name: "Done" })).toBeTruthy();
  });

  it("opens an archived message match with its anchor", async () => {
    setSearchResults(
      [],
      [
        {
          thread: makeThread("archived-message", { archivedAt: Date.now() }),
          matches: [
            makeMatch(
              "matching archived message",
              "matching",
              42,
              "user_message",
            ),
          ],
        },
      ],
    );
    renderPalette({ lifecycles: ["archived"] });
    openThreadSearch();
    const input = await threadSearchInput();
    fireEvent.change(input, { target: { value: "matching" } });
    const results = screen.getByRole("listbox", { name: "Threads" });
    expect(within(results).getByText("Archived")).toBeTruthy();
    expect(within(results).getAllByRole("group")).toHaveLength(1);
    expect(
      within(
        within(results).getByRole("group", { name: "Archived" }),
      ).getByRole("option"),
    ).toBe(screen.getByRole("option"));
    expect(within(results).queryByText("Threads", { exact: true })).toBeNull();
    expect(results.querySelector('[data-icon="Archive"]')).toBeNull();
    const option = screen.getByRole("option");
    expect(option.querySelector("mark")?.textContent).toBe("matching");
    expect(option.querySelector(".omnyo-thread-title")?.textContent).toBe(
      "Title archived-message",
    );
    const excerpt = option.querySelector("[data-palette-thread-excerpt]");
    expect(excerpt?.textContent).toBe("matching archived message");
    expect(excerpt?.querySelector("mark")?.textContent).toBe("matching");
    expect(option.querySelector("[data-palette-thread-metadata]")).toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    expect(routeNavigateMock).toHaveBeenCalledWith(
      "/projects/project-1/threads/archived-message",
      {
        state: { searchMessageSeq: 42, searchThreadId: "archived-message" },
      },
    );
  });

  it("filters as the user types and keeps the selection on a live row", async () => {
    renderPalette();
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
    pressKey("ArrowDown");
    pressKey("ArrowDown");
    typeQuery("terminal");
    await waitFor(() => expect(optionTitles()).toHaveLength(1));
    expect(selectedOption()?.textContent).toContain("Open terminal");
    expect(selectedOption()?.textContent).not.toContain("Workspace");
    expect(within(commandList()).queryAllByRole("group")).toHaveLength(0);
  });

  it("keeps hidden categories searchable and browser targets visible", async () => {
    renderPalette();
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);

    for (const [query, title] of [
      ["window and layout", "Toggle panel"],
      ["workspace", "Open terminal"],
      ["composer and models", "Focus composer"],
    ]) {
      typeQuery(query);
      await waitFor(() => expect(optionTitles()).toHaveLength(1));
      expect(selectedOption()?.textContent).toContain(title);
      expect(selectedOption()?.textContent?.toLowerCase()).not.toContain(query);
      expect(within(commandList()).queryAllByRole("group")).toHaveLength(0);
    }

    typeQuery("reload");
    await waitFor(() => expect(optionTitles()).toHaveLength(1));
    expect(selectedOption()?.textContent).toContain("Reload page");
    expect(selectedOption()?.textContent).toContain("Browser");
  });

  it("finds commands when the query starts with a space", async () => {
    renderPalette();
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
    typeQuery("> new chat");
    await waitFor(() => expect(optionTitles()).toHaveLength(1));
    expect(selectedOption()?.textContent).toContain("New chat");
  });

  it("wraps at both ends of the list", async () => {
    renderPalette();
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
    const lastTitle = optionTitles().at(-1);
    pressKey("ArrowUp");
    expect(selectedOption()?.textContent).toBe(lastTitle);
    pressKey("ArrowDown");
    expect(selectedOption()?.textContent).toContain("New chat");
  });

  it.each(["Enter", "ArrowDown", "ArrowUp", "Home", "End"])(
    "leaves %s to an active IME composition",
    async (key) => {
      renderPalette();
      expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
      pressKey("ArrowDown");
      pressKey("ArrowDown");

      const activeDescendant = searchField().getAttribute(
        "aria-activedescendant",
      );

      fireEvent.compositionStart(searchField());
      const composingKey = keyEvent({ key, isComposing: true });
      fireEvent(searchField(), composingKey);
      expect(composingKey.defaultPrevented).toBe(false);
      expect(screen.getByRole("combobox")).toBeTruthy();
      expect(searchField().getAttribute("aria-activedescendant")).toBe(
        activeDescendant,
      );
      expect(testState.calls).toEqual([]);
      fireEvent.compositionEnd(searchField());

      if (key !== "Enter") {
        const nav = keyEvent({ key });
        fireEvent(searchField(), nav);
        expect(nav.defaultPrevented).toBe(true);
        expect(searchField().getAttribute("aria-activedescendant")).not.toBe(
          activeDescendant,
        );
        expect(testState.calls).toEqual([]);
      }
    },
  );

  it("keeps composition confirmation separate from command activation", async () => {
    renderPalette();
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
    typeQuery("toggle panel");
    await waitFor(() =>
      expect(selectedOption()?.textContent).toContain("Toggle panel"),
    );
    const input = searchField();
    fireEvent.compositionStart(input);
    const confirmation = keyEvent({ key: "Enter", isComposing: true });
    fireEvent(input, confirmation);
    expect(confirmation.defaultPrevented).toBe(false);
    expect(screen.queryByRole("combobox")).toBe(input);
    expect(testState.calls).toEqual([]);
    fireEvent.compositionEnd(input);
    const activation = keyEvent({ key: "Enter" });
    fireEvent(input, activation);
    expect(activation.defaultPrevented).toBe(true);
    await waitFor(() => expect(testState.calls).toEqual(["panel.toggle"]));
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("keeps the default catalog unchanged after running a command", async () => {
    renderPalette();
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
    const initialTitles = optionTitles();
    typeQuery("toggle panel");
    await waitFor(() =>
      expect(selectedOption()?.textContent).toContain("Toggle panel"),
    );
    pressKey("Enter");
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
    expect(optionTitles()).toEqual(initialTitles);
  });

  it("closes on Escape without running anything", async () => {
    renderPalette();
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
    pressKey("Escape");
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    expect(testState.calls).toEqual([]);
  });

  it("keeps app shortcuts working after a shortcut closes the palette", async () => {
    renderPalette();

    const pressThreadNew = () =>
      fireEvent.keyDown(document.activeElement ?? window, {
        key: "o",
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
      });

    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
    pressThreadNew();
    await waitFor(() => expect(testState.calls).toEqual(["thread.new"]));
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    pressThreadNew();
    await waitFor(() =>
      expect(testState.calls).toEqual(["thread.new", "thread.new"]),
    );
  });

  it("scrolls the highlighted row into view when arrowing, but not on hover", async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView");
    renderPalette();
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
    scrollIntoView.mockClear();
    pressKey("ArrowDown");
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
    expect(scrollIntoView.mock.instances[0]).toBe(selectedOption());
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "nearest" });
    pressKey("End");
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(2));
    scrollIntoView.mockClear();
    fireEvent.pointerMove(screen.getAllByRole("option")[0] as HTMLElement);
    expect(scrollIntoView).not.toHaveBeenCalled();
    scrollIntoView.mockRestore();
  });

  it.each(["commands", "legacy"])(
    "lists a plugin's registered command and runs it",
    async (entryPoint) => {
      setPluginSlotRegistrations(
        "linear",
        collectPluginAppRegistrations({
          __omnyoPluginApp: true,
          setup(app) {
            const registration = {
              id: "open-issue",
              title: "Linear: open issue",
              run: () => {
                testState.calls.push("plugin-ran");
              },
            };

            if (entryPoint === "commands") app.commands.register(registration);
            else app.slots.commandPaletteAction(registration);
          },
        }),
      );
      renderPalette();
      expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
      typeQuery(">linear");
      await waitFor(() => expect(optionTitles()).toHaveLength(1));
      expect(optionTitles()?.[0]).toContain("Linear: open issue");
      pressKey("Enter");
      await waitFor(() => expect(testState.calls).toEqual(["plugin-ran"]));
    },
  );

  it("dispatches defaults and overrides, respects availability, and unregisters disabled commands", async () => {
    let available = true;
    const run = vi.fn();

    setPluginSlotRegistrations(
      "linear",
      collectPluginAppRegistrations({
        __omnyoPluginApp: true,
        setup(app) {
          app.commands.register({
            id: "open-issue",
            title: "Linear: open issue",
            defaultShortcut: { key: "i", mod: true, shift: true },
            isAvailable: () => available,
            run,
          });
        },
      }),
    );
    const view = renderPalette();
    fireEvent.keyDown(window, { key: "i", ctrlKey: true, shiftKey: true });
    expect(run).toHaveBeenCalledTimes(1);
    available = false;
    fireEvent.keyDown(window, { key: "i", ctrlKey: true, shiftKey: true });
    expect(run).toHaveBeenCalledTimes(1);
    available = true;
    testState.overrides = [
      {
        command: "plugin:linear/open-issue",
        shortcut: {
          key: "u",
          mod: true,
          meta: false,
          control: false,
          alt: false,
          shift: true,
        },
      },
    ];
    view.unmount();
    renderPalette();
    fireEvent.keyDown(window, { key: "i", ctrlKey: true, shiftKey: true });
    expect(run).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "u", ctrlKey: true, shiftKey: true });
    expect(run).toHaveBeenCalledTimes(2);
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
    typeQuery(">linear");
    expect(screen.getByRole("option").textContent).toContain(
      "Ctrl + Shift + U",
    );
    pressKey("i", { ctrlKey: true, shiftKey: true });
    expect(run).toHaveBeenCalledTimes(2);
    pressKey("u", { ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(run).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    act(() => removePluginSlotRegistrations("linear"));
    fireEvent.keyDown(window, { key: "u", ctrlKey: true, shiftKey: true });
    expect(run).toHaveBeenCalledTimes(3);
    testState.overrides = [];
  });

  it.each([false, true])(
    "opens Installed plugins in Settings (compact: %s)",
    async (compact) => {
      renderPalette({ compact });
      expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
      typeQuery("installed plugins");
      await waitFor(() =>
        expect(selectedOption()?.textContent).toContain("Installed plugins"),
      );
      pressKey("Enter");
      await waitFor(() =>
        expect(screen.getByTestId("location").textContent).toBe(
          "/settings/plugins",
        ),
      );
    },
  );

  it("opens a specific settings page", async () => {
    renderPalette();
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
    typeQuery("keyboard settings");
    await waitFor(() =>
      expect(selectedOption()?.textContent).toContain("Keyboard settings"),
    );
    pressKey("Enter");
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(
        "/settings/keyboard",
      ),
    );
  });

  it("only includes Files settings when local helper access is available", async () => {
    renderPalette();
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
    typeQuery("files settings");
    await waitFor(() =>
      expect(screen.queryAllByRole("option")).toHaveLength(0),
    );
    pressKey("Escape");
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    testState.filesAvailable = true;
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
    typeQuery("files settings");
    await waitFor(() =>
      expect(selectedOption()?.textContent).toContain("Files settings"),
    );
  });

  it("hides cached plugin settings from members", async () => {
    testState.plugins.push({
      enabled: true,
      hasSettings: true,
      icon: null,
      id: "linear",
      name: "Linear",
    });
    renderPalette({ role: "member" });
    await openCommandsAndWait();
    typeQuery("linear settings");
    await waitFor(() =>
      expect(screen.queryAllByRole("option")).toHaveLength(0),
    );
  });

  it("opens an installed plugin's settings page", async () => {
    testState.plugins.push({
      enabled: true,
      hasSettings: true,
      icon: null,
      id: "linear",
      name: "Linear",
    });
    renderPalette();
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);

    const row = await within(bucketGroup("Settings")).findByRole("option", {
      name: "Linear settings",
    });

    expect(row.textContent).not.toContain("Plugin settings");
    typeQuery("linear settings");
    await waitFor(() =>
      expect(selectedOption()?.textContent).toContain("Linear settings"),
    );
    expect(selectedOption()?.textContent).not.toContain("Plugin settings");
    pressKey("Enter");
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(
        "/settings/plugins/linear",
      ),
    );
  });

  it("opens a plugin page", async () => {
    setPluginSlotRegistrations(
      "automations",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "automations",
            title: "Automations",
            icon: "Calendar",
            path: "automations",
            component: () => null,
          },
        ],
        threadPanelActions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );
    renderPalette();
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
    expect(within(bucketGroup("Plugins")).getByRole("option").textContent).toBe(
      "Automations",
    );
    typeQuery("automations");
    await waitFor(() =>
      expect(selectedOption()?.textContent).toContain("Automations"),
    );
    expect(selectedOption()?.textContent).not.toContain("Plugin pages");
    pressKey("Enter");
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe(
        "/plugins/automations/automations",
      ),
    );
  });

  it("lists a plugin's commandPaletteAction and runs it", async () => {
    setPluginLogoUrls(
      new Map([
        [
          "linear",
          {
            displayName: "Linear",
            icon: null,
            compactIconUrl: null,
            logoUrl: null,
            logoDarkUrl: null,
            icons: new Map(),
          },
        ],
      ]),
    );
    setPluginSlotRegistrations(
      "linear",
      makePluginRegistrationSet({
        commandPaletteActions: [
          {
            target: "app",
            id: "open-issue",
            title: "Open issue",
            defaultShortcut: null,
            run: () => {
              testState.calls.push("plugin-ran");
            },
          },
        ],
      }),
    );
    renderPalette();
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
    const pluginRow = within(bucketGroup("Plugins")).getByRole("option");
    expect(pluginRow.textContent).toContain("Open issue");
    expect(pluginRow.textContent).toContain("Linear");
    typeQuery("linear");
    await waitFor(() => expect(optionTitles()).toHaveLength(1));
    expect(optionTitles()?.[0]).toContain("Open issue");
    expect(optionTitles()?.[0]).toContain("Linear");
    expect(within(commandList()).queryAllByRole("group")).toHaveLength(0);
    pressKey("Enter");
    await waitFor(() => expect(testState.calls).toEqual(["plugin-ran"]));
  });

  it("merges dynamic experimental_registerPaletteProvider items without render loops", async () => {
    setPluginSlotRegistrations(
      "team-chat",
      makePluginRegistrationSet({
        paletteProviders: [
          {
            id: "channels",
            useItems: (query) => {
              const all = [
                {
                  id: "ch-zxchannel",
                  title: "#zxchannel",
                  subtitle: "Public channel",
                  section: "Team Chat",
                  badgeCount: 2,
                  keywords: ["team", "chat"],
                  run: () => {
                    testState.calls.push(`jump:${query}`);
                  },
                },
              ];

              return all.filter((item) =>
                item.title.toLowerCase().includes(query.toLowerCase()),
              );
            },
          },
        ],
      }),
    );

    renderPalette();
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
    typeQuery("zxch");
    await waitFor(() => expect(optionTitles()).toHaveLength(1));
    expect(optionTitles()?.[0]).toContain("#zxchannel");
    pressKey("Enter");
    await waitFor(() => expect(testState.calls).toEqual(["jump:zxch"]));
  });

  it("says so when nothing matches", async () => {
    renderPalette();
    expect((await openCommandsAndWait()).defaultPrevented).toBe(true);
    typeQuery("zzzzz");
    await waitFor(() =>
      expect(screen.getByText("No commands match “zzzzz”")).toBeTruthy(),
    );
    expect(
      screen.getByText("No commands match “zzzzz”").closest('[role="status"]'),
    ).not.toBeNull();
    pressKey("Enter");
    expect(testState.calls).toEqual([]);
  });
});
