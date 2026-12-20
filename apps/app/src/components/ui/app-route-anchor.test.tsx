// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { createPortal } from "react-dom";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThreadDetailPromptArea } from "@/views/thread-detail/LazyThreadDetailPromptArea";
import { isForegroundThreadOpenBusy } from "@/lib/foreground-thread-priority";
import { PluginContext } from "@/components/plugin/plugin-context";
import * as threadQueries from "@/hooks/queries/thread-queries";
import {
  focusThreadViewScope,
  keepThreadView,
  releaseThreadViewScope,
} from "@/lib/kept-thread-views";
import { experimental_useAppNavigate } from "@/lib/plugin-sdk-hooks";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  rememberThreadOpenRuntimeId,
  rememberThreadTimelineRuntimeId,
} from "@/hooks/cache-owners/thread-open-cache-owner";
import {
  threadDetailBootstrapQueryKey,
  threadTimelineQueryKey,
} from "@/hooks/queries/query-keys";
import {
  makeThreadResponse,
  makeThreadTimelineResponse,
} from "@/test/fixtures/thread-responses";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  installNativeShellForTest,
  removeNativeShellForTest,
} from "@/test/native-shell-test-utils";
import { createStore, Provider } from "jotai";
import { splitLayoutAtom } from "@/lib/split-layout/atoms";
import { createPaneNode, findPane, type SplitLayout } from "@/lib/split-layout";
import {
  classifyOpenIntent,
  PluginDetailRouteNavigationProvider,
  RouteAnchor,
  RouteNavigationProvider,
  useIsRouteNavigationPending,
  useOptimisticPathname,
  useRouteAnchorDelegate,
  useRouteNavigate,
} from "./app-route-anchor";

const openPaneContentInSplit = vi.hoisted(() => vi.fn());

vi.mock(
  "@/lib/split-layout/openPaneContentInSplit",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/split-layout/openPaneContentInSplit")
    >()),
    openPaneContentInSplit,
  }),
);

afterEach(() => {
  cleanup();
  removeNativeShellForTest();
  openPaneContentInSplit.mockReset();
});

interface NavigationSample {
  isPending: boolean;
  pathname: string;
}

const samples: NavigationSample[] = [];

function NavigationSampler() {
  const isPending = useIsRouteNavigationPending();
  const optimisticPathname = useOptimisticPathname();
  const { pathname } = useLocation();
  samples.push({ isPending, pathname });
  optimisticSamples.push(optimisticPathname);

  return null;
}

const optimisticSamples: Array<string | null> = [];

function PluginDetailLinkDelegate() {
  const onRouteAnchorClick = useRouteAnchorDelegate();

  return (
    <div onClick={onRouteAnchorClick}>
      <a href="/plugins/secrets">Open Secrets plugin</a>
    </div>
  );
}

function PortaledThreadLinkDelegate({
  overlayPluginId,
}: {
  overlayPluginId: string;
}) {
  const onRouteAnchorClick = useRouteAnchorDelegate();

  return (
    <div data-omnyo-plugin="thread-list" onClick={onRouteAnchorClick}>
      {createPortal(
        <div data-omnyo-portaled-overlay="" data-omnyo-plugin={overlayPluginId}>
          <a href="/threads/thr-next">Open next thread</a>
        </div>,
        document.body,
      )}
    </div>
  );
}

function CurrentPath() {
  return <output data-testid="current-path">{useLocation().pathname}</output>;
}

function ProgrammaticNavigation() {
  const navigate = useRouteNavigate();

  return (
    <button type="button" onClick={() => navigate("/threads/thr-next")}>
      Trigger background navigation
    </button>
  );
}

describe("RouteAnchor transition navigation", () => {
  it("swaps the route in a later commit than the tap and signals pending in between", async () => {
    const shell = installNativeShellForTest();
    samples.length = 0;
    optimisticSamples.length = 0;
    render(
      <MemoryRouter initialEntries={["/threads/thr-old"]}>
        <RouteNavigationProvider>
          <NavigationSampler />
          <RouteAnchor href="/threads/thr-new">open thr-new</RouteAnchor>
        </RouteNavigationProvider>
      </MemoryRouter>,
    );
    expect(samples).toEqual([
      { isPending: false, pathname: "/threads/thr-old" },
    ]);

    const link = screen.getByRole("link", { name: "open thr-new" });

    fireEvent.click(link);
    // INVARIANT: The native shell deduplicates all haptics from the same tap.
    await Promise.resolve();
    fireEvent.click(link);
    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
      { type: "haptic", kind: "impact-light" },
    ]);

    expect(samples).toContainEqual({
      isPending: true,
      pathname: "/threads/thr-old",
    });
    expect(optimisticSamples).toContain("/threads/thr-new");
    expect(samples.at(-1)).toEqual({
      isPending: false,
      pathname: "/threads/thr-new",
    });
  });

  it.each(["visible", "hidden"] as const)(
    "releases home navigation priority if frames stop while %s",
    (visibility) => {
      const state = vi
        .spyOn(document, "visibilityState", "get")
        .mockReturnValue(visibility);

      vi.stubGlobal(
        "requestAnimationFrame",
        vi.fn(() => 42),
      );

      try {
        render(
          <MemoryRouter initialEntries={["/"]}>
            <RouteNavigationProvider>
              <RouteAnchor href="/threads/thr-next">Open next</RouteAnchor>
            </RouteNavigationProvider>
          </MemoryRouter>,
        );
        fireEvent.click(screen.getByRole("link", { name: "Open next" }));
        expect(isForegroundThreadOpenBusy()).toBe(visibility === "visible");
        state.mockReturnValue("hidden");
        fireEvent(document, new Event("visibilitychange"));
        expect(isForegroundThreadOpenBusy()).toBe(false);
      } finally {
        state.mockRestore();
        vi.unstubAllGlobals();
      }
    },
  );

  it.each([
    ["/threads/thr-new", false, 1],
    ["/threads/thr-ready", true, 0],
    ["/threads/pending_new", false, 0],
    ["/plugins", false, 0],
  ] as const)(
    "starts composer loading only on a real chat activation (%s)",
    (href, loaded, calls) => {
      const isLoaded = vi
        .spyOn(ThreadDetailPromptArea, "isLoaded")
        .mockReturnValue(loaded);

      const preload = vi
        .spyOn(ThreadDetailPromptArea, "preload")
        .mockResolvedValue(undefined);

      try {
        render(
          <MemoryRouter initialEntries={["/"]}>
            <RouteNavigationProvider>
              <RouteAnchor href={href}>Open destination</RouteAnchor>
            </RouteNavigationProvider>
          </MemoryRouter>,
        );
        const link = screen.getByRole("link", { name: "Open destination" });
        fireEvent.pointerEnter(link);
        expect(preload).not.toHaveBeenCalled();
        fireEvent.click(link);
        expect(preload).toHaveBeenCalledTimes(calls);
      } finally {
        preload.mockRestore();
        isLoaded.mockRestore();
      }
    },
  );

  it("opens a cold chat directly from home without a pending launcher render", () => {
    samples.length = 0;
    optimisticSamples.length = 0;
    render(
      <MemoryRouter initialEntries={["/"]}>
        <RouteNavigationProvider>
          <NavigationSampler />
          <RouteAnchor href="/threads/thr-new">Open chat</RouteAnchor>
        </RouteNavigationProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("link", { name: "Open chat" }));
    expect(samples.at(-1)).toEqual({
      isPending: false,
      pathname: "/threads/thr-new",
    });
    expect(samples.some((sample) => sample.isPending)).toBe(false);
    expect(optimisticSamples.every((path) => path === null)).toBe(true);
  });

  it("navigates to a cached chat in the tap commit", () => {
    const client = new QueryClient();
    const threadId = "thr-synced";
    const projectId = "project";
    const pathname = `/projects/${projectId}/threads/${threadId}`;

    try {
      client.setQueryData(threadDetailBootstrapQueryKey(threadId), {
        ...makeThreadResponse({ id: threadId, projectId }),
        environment: null,
        host: null,
      });
      rememberThreadOpenRuntimeId(client, "runtime");
      rememberThreadTimelineRuntimeId(client, threadId, "runtime");
      client.setQueryData(
        threadTimelineQueryKey(threadId),
        makeThreadTimelineResponse({ runtimeId: "runtime" }),
      );
      samples.length = 0;
      render(
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={["/threads/thr-old"]}>
            <RouteNavigationProvider>
              <NavigationSampler />
              <RouteAnchor href={pathname}>Open synced chat</RouteAnchor>
            </RouteNavigationProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      );
      fireEvent.click(screen.getByRole("link", { name: "Open synced chat" }));
      expect(samples.at(-1)).toEqual({ isPending: false, pathname });
      expect(samples.some((sample) => sample.isPending)).toBe(false);
    } finally {
      client.clear();
    }
  });

  it("starts data and editor loads immediately for a retained search result without a timeline", () => {
    const client = new QueryClient();
    const threadId = "thr-search";
    const projectId = "project";
    const pathname = `/projects/${projectId}/threads/${threadId}`;

    const prefetch = vi
      .spyOn(threadQueries, "prefetchThreadOpen")
      .mockResolvedValue(undefined);

    const isLoaded = vi
      .spyOn(ThreadDetailPromptArea, "isLoaded")
      .mockReturnValue(false);

    const preload = vi
      .spyOn(ThreadDetailPromptArea, "preload")
      .mockResolvedValue(undefined);

    try {
      focusThreadViewScope("search");
      keepThreadView({ projectId, threadId });
      samples.length = 0;
      render(
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={["/threads/thr-old"]}>
            <RouteNavigationProvider>
              <NavigationSampler />
              <RouteAnchor href={pathname}>Open search result</RouteAnchor>
            </RouteNavigationProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      );

      fireEvent.click(screen.getByRole("link", { name: "Open search result" }));
      expect(samples.at(-1)).toEqual({ isPending: false, pathname });
      expect(samples.some((sample) => sample.isPending)).toBe(false);
      expect(prefetch).toHaveBeenCalledExactlyOnceWith(client, threadId);
      expect(preload).toHaveBeenCalledOnce();
    } finally {
      prefetch.mockRestore();
      isLoaded.mockRestore();
      preload.mockRestore();
      releaseThreadViewScope("search");
      client.clear();
    }
  });

  it("opens a space or plugin panel in the tap commit instead of a transition", () => {
    samples.length = 0;
    optimisticSamples.length = 0;
    render(
      <MemoryRouter initialEntries={["/threads/thr-old"]}>
        <RouteNavigationProvider>
          <NavigationSampler />
          <RouteAnchor href="/plugins/automations/automations">
            open Bots
          </RouteAnchor>
        </RouteNavigationProvider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("link", { name: "open Bots" }));

    expect(samples).toEqual([
      { isPending: false, pathname: "/threads/thr-old" },
      { isPending: false, pathname: "/plugins/automations/automations" },
    ]);
    expect(optimisticSamples.every((path) => path === null)).toBe(true);
  });

  it("commits thread route immediately on compact viewports without an intermediate pending frame", () => {
    const shell = installNativeShellForTest();
    samples.length = 0;
    optimisticSamples.length = 0;
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <MemoryRouter initialEntries={["/threads/thr-old"]}>
          <RouteNavigationProvider>
            <NavigationSampler />
            <RouteAnchor href="/threads/thr-new">open thr-new</RouteAnchor>
          </RouteNavigationProvider>
        </MemoryRouter>
      </CompactViewportOverrideProvider>,
    );

    fireEvent.click(screen.getByRole("link", { name: "open thr-new" }));

    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
    ]);
    expect(samples).toEqual([
      { isPending: false, pathname: "/threads/thr-old" },
      { isPending: false, pathname: "/threads/thr-new" },
    ]);
    expect(optimisticSamples.every((path) => path === null)).toBe(true);
  });

  it.each([
    {
      modifier: { metaKey: true },
      href: "/projects/prj-a/threads/thr-next",
      projectId: "prj-a",
    },
    {
      modifier: { ctrlKey: true },
      href: "/projects/prj-a/threads/thr-next",
      projectId: "prj-a",
    },
    {
      modifier: { metaKey: true },
      href: "/threads/thr-next",
      projectId: PERSONAL_PROJECT_ID,
    },
  ])(
    "opens $href in a split on modifier click $modifier",
    ({ modifier, href, projectId }) => {
      render(
        <MemoryRouter initialEntries={["/threads/thr-current"]}>
          <RouteNavigationProvider>
            <CurrentPath />
            <RouteAnchor href={href}>open thr-next</RouteAnchor>
          </RouteNavigationProvider>
        </MemoryRouter>,
      );

      const notPrevented = fireEvent.click(
        screen.getByRole("link", { name: "open thr-next" }),
        modifier,
      );

      expect(notPrevented).toBe(false);
      expect(openPaneContentInSplit).toHaveBeenCalledTimes(1);
      expect(openPaneContentInSplit).toHaveBeenCalledWith(
        expect.objectContaining({
          content: { kind: "thread", projectId, threadId: "thr-next" },
          route: href,
        }),
      );
      expect(screen.getByTestId("current-path").textContent).toBe(
        "/threads/thr-current",
      );
    },
  );

  it("leaves shift-click to the browser", () => {
    const shell = installNativeShellForTest();
    render(
      <MemoryRouter initialEntries={["/threads/thr-current"]}>
        <RouteNavigationProvider>
          <CurrentPath />
          <RouteAnchor href="/projects/prj-a/threads/thr-next">
            open thr-next
          </RouteAnchor>
        </RouteNavigationProvider>
      </MemoryRouter>,
    );

    const notPrevented = fireEvent.click(
      screen.getByRole("link", { name: "open thr-next" }),
      { shiftKey: true },
    );

    expect(notPrevented).toBe(true);
    expect(shell.messages()).toEqual([]);
    expect(openPaneContentInSplit).not.toHaveBeenCalled();
    expect(screen.getByTestId("current-path").textContent).toBe(
      "/threads/thr-current",
    );
  });

  it("keeps prevented clicks and programmatic chat changes quiet", () => {
    const shell = installNativeShellForTest();
    render(
      <MemoryRouter initialEntries={["/threads/thr-current"]}>
        <RouteNavigationProvider>
          <CurrentPath />
          <RouteAnchor
            href="/threads/thr-next"
            onClick={(event) => event.preventDefault()}
          >
            Cancelled chat tap
          </RouteAnchor>
          <ProgrammaticNavigation />
        </RouteNavigationProvider>
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole("link", { name: "Cancelled chat tap" }));
    expect(screen.getByTestId("current-path").textContent).toBe(
      "/threads/thr-current",
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Trigger background navigation" }),
    );
    expect(screen.getByTestId("current-path").textContent).toBe(
      "/threads/thr-next",
    );
    expect(shell.messages()).toEqual([]);
  });
});

describe("useRouteAnchorDelegate plugin-detail links", () => {
  it("opens plugin-detail links in a split when no plugin-detail navigation is provided", () => {
    render(
      <MemoryRouter initialEntries={["/threads/thr-current"]}>
        <RouteNavigationProvider>
          <CurrentPath />
          <PluginDetailLinkDelegate />
        </RouteNavigationProvider>
      </MemoryRouter>,
    );

    const notPrevented = fireEvent.click(
      screen.getByRole("link", { name: "Open Secrets plugin" }),
    );

    expect(notPrevented).toBe(false);
    expect(openPaneContentInSplit).toHaveBeenCalledTimes(1);
    expect(openPaneContentInSplit).toHaveBeenCalledWith(
      expect.objectContaining({
        content: { kind: "plugin-detail", pluginId: "secrets" },
        route: "/plugins/secrets",
      }),
    );
    expect(screen.getByTestId("current-path").textContent).toBe(
      "/threads/thr-current",
    );
  });

  it("lets a plugin-detail navigation provider handle the link without opening a split", () => {
    const onOpenPluginDetail = vi.fn(() => true);
    render(
      <MemoryRouter initialEntries={["/threads/thr-current"]}>
        <RouteNavigationProvider>
          <CurrentPath />
          <PluginDetailRouteNavigationProvider
            onOpenPluginDetail={onOpenPluginDetail}
          >
            <PluginDetailLinkDelegate />
          </PluginDetailRouteNavigationProvider>
        </RouteNavigationProvider>
      </MemoryRouter>,
    );

    const notPrevented = fireEvent.click(
      screen.getByRole("link", { name: "Open Secrets plugin" }),
    );

    expect(notPrevented).toBe(false);
    expect(onOpenPluginDetail).toHaveBeenCalledWith("secrets");
    expect(openPaneContentInSplit).not.toHaveBeenCalled();
    expect(screen.getByTestId("current-path").textContent).toBe(
      "/threads/thr-current",
    );
  });
});

describe("useRouteAnchorDelegate portaled overlays", () => {
  it("navigates in-app for a link in the plugin's own portaled menu", () => {
    const shell = installNativeShellForTest();
    render(
      <MemoryRouter initialEntries={["/threads/thr-current"]}>
        <RouteNavigationProvider>
          <CurrentPath />
          <PortaledThreadLinkDelegate overlayPluginId="thread-list" />
        </RouteNavigationProvider>
      </MemoryRouter>,
    );

    const notPrevented = fireEvent.click(
      screen.getByRole("link", { name: "Open next thread" }),
    );

    expect(notPrevented).toBe(false);
    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
    ]);
    expect(screen.getByTestId("current-path").textContent).toBe(
      "/threads/thr-next",
    );
  });

  it("ignores a link in another plugin's portaled overlay", () => {
    render(
      <MemoryRouter initialEntries={["/threads/thr-current"]}>
        <RouteNavigationProvider>
          <CurrentPath />
          <PortaledThreadLinkDelegate overlayPluginId="other-plugin" />
        </RouteNavigationProvider>
      </MemoryRouter>,
    );

    const notPrevented = fireEvent.click(
      screen.getByRole("link", { name: "Open next thread" }),
    );

    expect(notPrevented).toBe(true);
    expect(screen.getByTestId("current-path").textContent).toBe(
      "/threads/thr-current",
    );
  });
});

function DelegatedThreadAnchor() {
  const onClick = useRouteAnchorDelegate();

  return (
    <div onClick={onClick}>
      <a href="/projects/proj-1/threads/thr-next">delegated thr-next</a>
    </div>
  );
}

function storeWithThread(threadId = "thr-current") {
  const store = createStore();

  const initial: SplitLayout = {
    version: 2,
    root: createPaneNode("pane-1", {
      kind: "thread",
      projectId: "proj-1",
      threadId,
    }),
    focusedPaneId: "pane-1",
  };

  store.set(splitLayoutAtom, initial);

  return store;
}

function renderTabLinks(
  store: ReturnType<typeof createStore>,
  compact = false,
) {
  return render(
    <Provider store={store}>
      <CompactViewportOverrideProvider isCompactViewport={compact}>
        <MemoryRouter initialEntries={["/projects/proj-1/threads/thr-current"]}>
          <RouteNavigationProvider>
            <NavigationSampler />
            <RouteAnchor href="/projects/proj-1/threads/thr-current">
              open thr-current
            </RouteAnchor>
            <RouteAnchor href="/projects/proj-1/threads/thr-next">
              open thr-next
            </RouteAnchor>
            <DelegatedThreadAnchor />
          </RouteNavigationProvider>
        </MemoryRouter>
      </CompactViewportOverrideProvider>
    </Provider>,
  );
}

describe("classifyOpenIntent and pane-tab route navigation", () => {
  it("classifies click, Option-click, Cmd/Ctrl-click, and ignores modified chords", () => {
    const base = {
      button: 0,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
    };

    expect(classifyOpenIntent(base)).toBe("here");
    expect(classifyOpenIntent({ ...base, altKey: true })).toBe("tab");
    expect(classifyOpenIntent({ ...base, metaKey: true })).toBe("beside");
    expect(classifyOpenIntent({ ...base, ctrlKey: true })).toBe("beside");
    expect(classifyOpenIntent({ ...base, shiftKey: true })).toBeNull();
    expect(classifyOpenIntent({ ...base, button: 1 })).toBeNull();
    expect(
      classifyOpenIntent({ ...base, altKey: true, metaKey: true }),
    ).toBeNull();
  });

  it.each(["open thr-next", "delegated thr-next"])(
    "adds a pane tab on Option-click of %s",
    (name) => {
      samples.length = 0;
      const store = storeWithThread();
      renderTabLinks(store);

      const notPrevented = fireEvent.click(screen.getByRole("link", { name }), {
        altKey: true,
      });

      expect(notPrevented).toBe(false);
      const layout = store.get(splitLayoutAtom)!;
      const pane = findPane(layout.root, "pane-1")!;
      expect(pane.tabs.map((tab) => tab.content)).toEqual([
        { kind: "thread", projectId: "proj-1", threadId: "thr-current" },
        { kind: "thread", projectId: "proj-1", threadId: "thr-next" },
      ]);
      expect(samples.at(-1)?.pathname).toBe(
        "/projects/proj-1/threads/thr-next",
      );
    },
  );

  it("focuses the already-open item without duplicating tabs on Option-click of current item", () => {
    const store = storeWithThread();
    renderTabLinks(store);

    const notPrevented = fireEvent.click(
      screen.getByRole("link", { name: "open thr-current" }),
      { altKey: true },
    );

    expect(notPrevented).toBe(false);
    expect(
      findPane(store.get(splitLayoutAtom)!.root, "pane-1")?.tabs,
    ).toHaveLength(1);
  });

  it("routes Cmd-click to openPaneContentInSplit", () => {
    const store = storeWithThread();
    renderTabLinks(store);

    const notPrevented = fireEvent.click(
      screen.getByRole("link", { name: "open thr-next" }),
      { metaKey: true },
    );

    expect(notPrevented).toBe(false);
    expect(openPaneContentInSplit).toHaveBeenCalledWith(
      expect.objectContaining({
        content: {
          kind: "thread",
          projectId: "proj-1",
          threadId: "thr-next",
        },
        route: "/projects/proj-1/threads/thr-next",
        enabled: true,
      }),
    );
  });

  it("leaves Option-click alone on compact viewports", () => {
    const store = storeWithThread();
    renderTabLinks(store, true);

    const notPrevented = fireEvent.click(
      screen.getByRole("link", { name: "open thr-next" }),
      { altKey: true },
    );

    expect(notPrevented).toBe(true);
    expect(
      findPane(store.get(splitLayoutAtom)!.root, "pane-1")?.tabs,
    ).toHaveLength(1);
  });

  it("forwards SDK navigate open: 'here' | 'tab' | 'beside' for toThread, toPluginPanel, and experimental_navigateToPath", () => {
    const store = storeWithThread();

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    let sdkNavigate!: ReturnType<typeof experimental_useAppNavigate>;

    function CaptureSdkNavigate() {
      sdkNavigate = experimental_useAppNavigate();

      return null;
    }

    render(
      <QueryClientProvider client={queryClient}>
        <Provider store={store}>
          <CompactViewportOverrideProvider isCompactViewport={false}>
            <PluginContext.Provider value="tasks">
              <MemoryRouter
                initialEntries={["/projects/proj-1/threads/thr-current"]}
              >
                <RouteNavigationProvider>
                  <NavigationSampler />
                  <CaptureSdkNavigate />
                </RouteNavigationProvider>
              </MemoryRouter>
            </PluginContext.Provider>
          </CompactViewportOverrideProvider>
        </Provider>
      </QueryClientProvider>,
    );

    act(() => {
      sdkNavigate.toPluginPanel("tasks", { open: "tab" });
    });
    expect(
      findPane(store.get(splitLayoutAtom)!.root, "pane-1")?.tabs.some(
        (tab) => tab.content.kind === "plugin-panel",
      ),
    ).toBe(true);

    act(() => {
      sdkNavigate.experimental_navigateToPath?.("/plugins/team-chat/chat", {
        open: "beside",
      });
    });
    expect(openPaneContentInSplit).toHaveBeenCalledWith(
      expect.objectContaining({
        content: {
          kind: "plugin-panel",
          pluginId: "team-chat",
          panelPath: "chat",
          subPath: "",
        },
        route: "/plugins/team-chat/chat",
      }),
    );

    act(() => {
      sdkNavigate.experimental_navigateToPath?.("/settings");
    });
    expect(samples.at(-1)?.pathname).toBe("/settings");
  });
});
