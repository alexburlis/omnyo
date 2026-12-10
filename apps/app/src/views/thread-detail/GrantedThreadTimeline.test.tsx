// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { afterEach, expect, it, vi } from "vitest";
import { useEffect } from "react";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import {
  makeThreadResponse,
  makeThreadTimelineResponse,
} from "@/test/fixtures/thread-responses";
import { conversationRow } from "@/test/fixtures/thread-timeline-rows";
import { OnboardingGate } from "@/components/onboarding/OnboardingGate";
import { PluginThreadList } from "@/components/sidebar/PluginThreadList";
import { useThreadListReplacement } from "@/components/sidebar/threadListProvider";
import { SidebarProvider } from "@/components/ui/sidebar";
import {
  writeCachedSidebarBootstrap,
  rememberCachedThreadListProvider,
  resetSidebarBootstrapCacheForTest,
} from "@/lib/sidebar-bootstrap-cache";
import { setThreadOpenReadAuthority } from "@/hooks/cache-owners/thread-open-read-authority";
import {
  clearThreadOpenProjections,
  readThreadOpenProjection,
  setThreadOpenProjection,
} from "@/hooks/cache-owners/thread-open-projection";
import {
  threadDetailBootstrapQueryKey,
  threadTimelineQueryKey,
} from "@/hooks/queries/query-keys";
import { startEnrolledChatSynchronization } from "@/hooks/useActiveThreadPreloading";
import { readThreadThumbnail } from "@/lib/enrolled-thumbnail-store";
import { PaneContext } from "./PaneContext";
import {
  GrantedThreadTimeline,
  ThreadDetailReadBoundary,
} from "./GrantedThreadTimeline";

const state = vi.hoisted(() => ({
  scope: "" as string | null,
  grant: {} as unknown,
  snapshots: new Map(),
  listeners: new Set<() => void>(),
  mutate: vi.fn(),
}));

vi.mock("@/lib/enrolled-chat-read-scope", () => ({
  getEnrolledChatReadScope: () => state.scope,
  getEnrolledChatReadScopeStatus: () => (state.scope ? "authorized" : "denied"),
  subscribeEnrolledChatReadScope: (fn: () => void) => {
    state.listeners.add(fn);

    return () => state.listeners.delete(fn);
  },
}));

vi.mock("@/lib/native-read-grant", () => ({
  getNativeReadGrant: async () => state.grant,
  clearNativeReadGrant: async () => {},
  refreshNativeReadGrant: async () => null,
}));

vi.mock("@/hooks/cache-owners/thread-open-snapshots", async (original) => ({
  ...(await original<
    typeof import("@/hooks/cache-owners/thread-open-snapshots")
  >()),
  loadThreadOpenSnapshots: async () => state.snapshots,
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: () => ({ data: undefined, isFetching: true }),
  useUiPreferences: () => ({ data: undefined, errorUpdateCount: 0 }),
}));

vi.mock("@/hooks/queries/plugin-settings-queries", () => ({
  usePluginList: () => ({ data: undefined, isFetching: true }),
}));

vi.mock("@/hooks/mutations/settings-mutations", () => ({
  useUpdateGeneralSettings: () => ({ mutate: state.mutate }),
}));

vi.mock("@/lib/team", async (original) => ({
  ...(await original<typeof import("@/lib/team")>()),
  useTeamMe: () => ({ data: undefined, isFetching: true }),
  useUpdateTeamMe: () => ({ mutate: state.mutate }),
}));

let stop: (() => void) | undefined;

let client: QueryClient | undefined;

afterEach(() => {
  cleanup();
  stop?.();
  client?.clear();
  clearThreadOpenProjections();
  setThreadOpenReadAuthority(null);
  resetSidebarBootstrapCacheForTest();
  state.snapshots.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([false, true])(
  "paints the real saved sidebar, timeline and thumbnail with boot/configuration blocked (partial=%s), without a composer; sign-out removes them",
  async (partial) => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(
      2000,
    );
    const now = Date.now();
    state.scope = JSON.stringify([window.location.origin, "server"]);
    state.grant = {
      serverOrigin: window.location.origin,
      serverIdentity: "server",
      memberId: "member",
      runtimeId: "runtime",
      projectIds: ["p", "personal"],
      threadIds: ["t"],
      issuedAt: now - 1000,
      expiresAt: now + 3600000,
    };

    const catalog = makeSidebarBootstrapResponse({
      personalProject: makeProjectWithThreadsResponse({
        id: "personal",
        threads: [],
      }),
      projects: [
        makeProjectWithThreadsResponse({
          id: "p",
          threads: [
            makeThreadListEntry({
              id: "t",
              projectId: "p",
              title: "Saved chat title",
            }),
          ],
        }),
      ],
    });

    setThreadOpenReadAuthority({
      source: "live",
      enrollment: state.scope,
      memberId: "member",
      runtimeId: "runtime",
      projectIds: new Set(["p", "personal"]),
      threadIds: new Set(["t"]),
    });
    writeCachedSidebarBootstrap(catalog);
    rememberCachedThreadListProvider("__automatic__");

    const image =
      "/api/v1/projects/p/attachments/content?path=shot.png&thumbnailWidth=640&thumbnailMode=fast";

    state.snapshots.set("t", {
      ...(partial ? { coverage: "first-screen" } : {}),
      schema: 3,
      scope: JSON.stringify([state.scope, "member", "runtime"]),
      key: "saved",
      origin: window.location.origin,
      threadId: "t",
      runtimeId: "runtime",
      savedAt: now - 1000,
      bootstrap: {
        ...makeThreadResponse({ id: "t", projectId: "p" }),
        environment: null,
        host: null,
      },
      timeline: makeThreadTimelineResponse({
        runtimeId: "runtime",
        rows: [
          conversationRow({
            id: "m",
            threadId: "t",
            role: "assistant",
            seq: 1,
            text:
              "Saved body before network.\n\n![Saved screenshot](" +
              image +
              ")",
          }),
        ],
        maxSeq: 1,
      }),
      encounteredRows: [
        conversationRow({
          id: "historical",
          threadId: "t",
          role: "assistant",
          seq: 0,
          text:
            "Historical image body.\n\n![Historical screenshot](" + image + ")",
        }),
      ],
      thumbnails: [
        {
          src: image,
          rowIds: ["m", "historical"],
          blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
          capturedAt: now - 1000,
          expiresAt: now + 3600000,
        },
      ],
    });
    setThreadOpenReadAuthority(null);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => {})),
    );
    URL.createObjectURL = vi.fn(() => "blob:saved-screenshot");
    URL.revokeObjectURL = vi.fn();
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    stop = startEnrolledChatSynchronization(client);

    function ReadSidebar() {
      return (
        <PluginThreadList
          replacement={useThreadListReplacement()}
          onNavigate={() => {}}
        />
      );
    }

    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/projects/p/threads/t"]}>
          <TooltipProvider>
            <OnboardingGate>
              <SidebarProvider>
                <ReadSidebar />
              </SidebarProvider>
              <PaneContext.Provider
                value={{
                  paneId: "main",
                  isFocused: true,
                  isSplitPane: false,
                  secondaryPanelHost: null,
                  reservesWindowPanelToggle: false,
                  onRequestClose: null,
                  isMaximized: false,
                  onToggleMaximize: null,
                  isBoundedPane: false,
                  isTopRow: true,
                  ownsWindowTopLeft: true,
                  navigateInPane: () => {},
                }}
              >
                <GrantedThreadTimeline
                  projectId="p"
                  threadId="t"
                  timelineEnabled
                />
              </PaneContext.Provider>
            </OnboardingGate>
          </TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Saved body before network.")).toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "Saved chat title" })
        .getAttribute("href"),
    ).toBe("/projects/p/threads/t");
    expect(readThreadThumbnail("t", image)).toBe("blob:saved-screenshot");
    await waitFor(() =>
      expect(screen.getByAltText("Saved screenshot").getAttribute("src")).toBe(
        "blob:saved-screenshot",
      ),
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(state.mutate).not.toHaveBeenCalled();
    expect(screen.queryByText("Historical image body.")).toBeNull();

    const viewport = document.querySelector<HTMLElement>(
      "[data-page-scroll-viewport]",
    )!;

    expect(viewport.parentElement?.parentElement?.className).toContain("flex");
    expect(viewport.parentElement?.parentElement?.className).toContain(
      "flex-col",
    );

    viewport.scrollTop = 0;
    fireEvent.wheel(viewport, { deltaY: -100 });
    expect(await screen.findByText("Historical image body.")).toBeTruthy();
    expect(
      screen.getByAltText("Historical screenshot").getAttribute("src"),
    ).toBe("blob:saved-screenshot");

    if (partial)
      expect(
        screen.getByText(
          "Saved first screen. More history needs a connection.",
        ),
      ).toBeTruthy();
    act(() => {
      state.scope = null;

      for (const listener of state.listeners) listener();
    });
    expect(screen.queryByText("Saved body before network.")).toBeNull();
    expect(screen.queryByRole("link", { name: "Saved chat title" })).toBeNull();
    expect(readThreadThumbnail("t", image)).toBeNull();
  },
);

it("keeps a live thread mounted without flashing when a first-screen snapshot exists or refreshes", () => {
  state.scope = JSON.stringify([window.location.origin, "server"]);
  setThreadOpenReadAuthority({
    source: "live",
    enrollment: state.scope,
    memberId: "member",
    runtimeId: "runtime",
    projectIds: new Set(["p"]),
    threadIds: new Set(["t"]),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => {})),
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(threadDetailBootstrapQueryKey("t"), {
    ...makeThreadResponse({ id: "t", projectId: "p" }),
    environment: null,
    host: null,
  });
  client.setQueryData(
    threadTimelineQueryKey("t"),
    makeThreadTimelineResponse({ runtimeId: "runtime" }),
  );

  let mounts = 0;
  let unmounts = 0;

  function LiveProbe() {
    useEffect(() => {
      mounts += 1;

      return () => {
        unmounts += 1;
      };
    }, []);

    return <p>Live thread mounted</p>;
  }

  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/projects/p/threads/t"]}>
        <TooltipProvider>
          <PaneContext.Provider
            value={{
              paneId: "main",
              isFocused: true,
              isSplitPane: false,
              secondaryPanelHost: null,
              reservesWindowPanelToggle: false,
              onRequestClose: null,
              isMaximized: false,
              onToggleMaximize: null,
              isBoundedPane: false,
              isTopRow: true,
              ownsWindowTopLeft: true,
              navigateInPane: () => {},
            }}
          >
            <ThreadDetailReadBoundary
              projectId="p"
              threadId="t"
              timelineEnabled
            >
              <LiveProbe />
            </ThreadDetailReadBoundary>
          </PaneContext.Provider>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(screen.getByText("Live thread mounted")).toBeTruthy();
  expect(mounts).toBe(1);
  expect(unmounts).toBe(0);

  act(() => {
    setThreadOpenProjection("t", {
      scope: JSON.stringify([state.scope, "member", "runtime"]),
      threadId: "t",
      projectId: "p",
      savedAt: Date.now(),
      rows: [
        conversationRow({
          id: "saved",
          threadId: "t",
          text: "Saved first screen row",
        }),
      ],
    });
    setThreadOpenReadAuthority({
      source: "live",
      enrollment: state.scope!,
      memberId: "member",
      runtimeId: "runtime",
      projectIds: new Set(["p"]),
      threadIds: new Set(["t"]),
    });
  });

  expect(screen.getByText("Live thread mounted")).toBeTruthy();
  expect(
    screen.queryByText("Saved first screen. More history needs a connection."),
  ).toBeNull();
  expect(screen.queryByText("Saved first screen row")).toBeNull();
  expect(mounts).toBe(1);
  expect(unmounts).toBe(0);
});

it("exits GrantedThreadTimeline immediately on grant -> live transition even with a first-screen projection", () => {
  state.scope = JSON.stringify([window.location.origin, "server"]);
  setThreadOpenReadAuthority({
    source: "grant",
    expiresAt: Date.now() + 3_600_000,
    enrollment: state.scope,
    memberId: "member",
    runtimeId: "runtime",
    projectIds: new Set(["p"]),
    threadIds: new Set(["t"]),
  });
  setThreadOpenProjection("t", {
    scope: JSON.stringify([state.scope, "member", "runtime"]),
    threadId: "t",
    projectId: "p",
    savedAt: Date.now(),
    rows: [
      conversationRow({
        id: "saved",
        threadId: "t",
        text: "Saved first screen row",
      }),
    ],
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => {})),
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  let mounts = 0;

  function LiveProbe() {
    useEffect(() => {
      mounts += 1;
    }, []);

    return <p>Live thread mounted</p>;
  }

  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/projects/p/threads/t"]}>
        <TooltipProvider>
          <PaneContext.Provider
            value={{
              paneId: "main",
              isFocused: true,
              isSplitPane: false,
              secondaryPanelHost: null,
              reservesWindowPanelToggle: false,
              onRequestClose: null,
              isMaximized: false,
              onToggleMaximize: null,
              isBoundedPane: false,
              isTopRow: true,
              ownsWindowTopLeft: true,
              navigateInPane: () => {},
            }}
          >
            <ThreadDetailReadBoundary
              projectId="p"
              threadId="t"
              timelineEnabled
            >
              <LiveProbe />
            </ThreadDetailReadBoundary>
          </PaneContext.Provider>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(screen.getByText("Saved first screen row")).toBeTruthy();
  expect(
    screen.getByText("Saved first screen. More history needs a connection."),
  ).toBeTruthy();
  expect(mounts).toBe(0);

  act(() => {
    setThreadOpenReadAuthority({
      source: "live",
      enrollment: state.scope!,
      memberId: "member",
      runtimeId: "runtime",
      projectIds: new Set(["p"]),
      threadIds: new Set(["t"]),
    });
  });

  expect(screen.getByText("Live thread mounted")).toBeTruthy();
  expect(
    screen.queryByText("Saved first screen. More history needs a connection."),
  ).toBeNull();
  expect(mounts).toBe(1);

  act(() => {
    state.scope = null;

    for (const listener of state.listeners) listener();
    setThreadOpenReadAuthority(null);
  });
  expect(readThreadOpenProjection("t")).toBeNull();
});
