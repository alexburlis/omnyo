// @vitest-environment jsdom

import { ThreadDetailPromptArea } from "@/views/thread-detail/LazyThreadDetailPromptArea";
import { LazyMarkdownHtml } from "@/components/ui/lazy-markdown-html";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import {
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { ServerRuntimeIdentity } from "@omnyo/server-contract";

import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  RouteNavigationProvider,
  useIsRouteNavigationPending,
  useOptimisticPathname,
} from "@/components/ui/app-route-anchor";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import { ThreadTimelineNavigationProvider } from "@/components/thread/timeline/ThreadTimelineNavigationContext";
import { sdk } from "@/lib/sdk";
import {
  threadDetailBootstrapQueryKey,
  threadQueryKey,
  threadTimelineQueryKey,
} from "@/hooks/queries/query-keys";
import {
  makeThreadResponse,
  makeThreadTimelineResponse,
} from "@/test/fixtures/thread-responses";
import { pluginSdkAppImplementation } from "./plugin-sdk-app-impl";
import {
  SidebarProvider,
  useCloseMobileSidebar,
  useIsMobileSidebarOpen,
} from "@/components/ui/sidebar";
import * as ladlePluginSdkApp from "../../.ladle/plugin-sdk-app";
import { AppNavigationHostProvider } from "./app-navigation-host";
import { ThreadInspectorProvider } from "@/views/thread-detail/thread-inspector-context";
import {
  installNativeShellForTest,
  removeNativeShellForTest,
} from "@/test/native-shell-test-utils";

beforeAll(() => LazyMarkdownHtml.preload());

afterEach(cleanup);

it("exposes each thread's own inspector state through the app runtime", () => {
  function InspectorProbe({ id }: { id: string }) {
    const state = pluginSdkAppImplementation.experimental_useThreadInspector();

    return (
      <output data-testid={id}>
        {state.open ? state.activeTab : "closed"}
      </output>
    );
  }

  render(
    <>
      <ThreadInspectorProvider value={{ open: true, activeTab: "thread-info" }}>
        <InspectorProbe id="first-pane" />
      </ThreadInspectorProvider>
      <ThreadInspectorProvider value={{ open: true, activeTab: "git-diff" }}>
        <InspectorProbe id="second-pane" />
      </ThreadInspectorProvider>
      <InspectorProbe id="compose" />
    </>,
  );

  expect(screen.getByTestId("first-pane").textContent).toBe("thread-info");
  expect(screen.getByTestId("second-pane").textContent).toBe("git-diff");
  expect(screen.getByTestId("compose").textContent).toBe("closed");
});

describe("plugin SDK Markdown", () => {
  it("uses the surrounding thread detail navigation for file and web links", async () => {
    const onOpenLink = vi.fn(() => false);
    const openUrl = vi.fn(() => true);
    const onOpenLocalFileLink = vi.fn(() => true);
    const Markdown = pluginSdkAppImplementation.Markdown;

    render(
      <AppNavigationHostProvider capabilities={{ openUrl }}>
        <ThreadTimelineNavigationProvider
          environmentId={null}
          onOpenLink={onOpenLink}
          onOpenLocalFileLink={onOpenLocalFileLink}
          resolveMentionLink={() => null}
          threadId="thr_plugin"
          workspaceRootPath="/workspace"
        >
          <TooltipProvider>
            <Markdown content="Open [README](README.md), ![chart](images/chart.png), or [the docs](https://example.com/docs)." />
          </TooltipProvider>
        </ThreadTimelineNavigationProvider>
      </AppNavigationHostProvider>,
    );

    const fileLink = await screen.findByRole("link", { name: "README" });
    expect(fileLink.getAttribute("href")).toBe("file:///workspace/README.md");
    fireEvent.click(fileLink);
    expect(onOpenLocalFileLink).toHaveBeenCalledWith({
      lineRange: null,
      openTargetId: null,
      path: "/workspace/README.md",
    });
    expect(screen.getByRole("img", { name: "chart" }).getAttribute("src")).toBe(
      "/api/v1/threads/thr_plugin/host-files/workspace/images/chart.png?thumbnailWidth=640&thumbnailMode=fast",
    );

    fireEvent.click(screen.getByRole("link", { name: "the docs" }));
    expect(openUrl).toHaveBeenCalledWith({
      url: "https://example.com/docs",
    });
    expect(onOpenLink).not.toHaveBeenCalled();
  });

  it.each(["workspace", "thread-storage"] as const)(
    "resolves nested %s document destinations independently of message context",
    async (kind) => {
      const openFilePreview = vi.fn(() => true);
      const openUrl = vi.fn(() => true);
      const Markdown = pluginSdkAppImplementation.Markdown;
      const rootPath = kind === "workspace" ? "/workspace" : "/storage";

      const target =
        kind === "workspace"
          ? {
              kind,
              environmentId: "env_document",
              path: "reports/nested/report.md",
            }
          : {
              kind,
              threadId: "thr_document",
              path: "reports/nested/report.md",
            };

      const props = {
        content:
          '[Sibling](sibling.md#L2-L4) ![Chart](../chart%20one.svg) [Parent](../summary.md) [Missing](missing.md) [Web](https://example.com)\n\n<video src="../clip.mp4" controls title="Clip"></video>',
        experimental_document: { target, rootPath, threadId: "thr_document" },
      };

      render(
        <AppNavigationHostProvider capabilities={{ openFilePreview, openUrl }}>
          <ThreadTimelineNavigationProvider
            environmentId="env_other"
            onOpenLink={() => false}
            onOpenLocalFileLink={() => {
              throw new Error("Used ambient workspace");
            }}
            resolveMentionLink={() => null}
            threadId="thr_other"
            workspaceRootPath="/wrong-workspace"
          >
            <Markdown {...props} />
          </ThreadTimelineNavigationProvider>
        </AppNavigationHostProvider>,
      );
      fireEvent.click(await screen.findByRole("link", { name: "Sibling" }));
      expect(openFilePreview).toHaveBeenLastCalledWith({
        target: { ...target, path: "reports/nested/sibling.md" },
        location: { kind: "range", startLine: 2, endLine: 4 },
      });
      expect(
        screen.getByRole("img", { name: "Chart" }).getAttribute("src"),
      ).toBe(
        kind === "workspace"
          ? "/api/v1/environments/env_document/files/reports/chart%20one.svg"
          : "/api/v1/threads/thr_document/thread-storage/files/reports/chart%20one.svg",
      );
      expect(screen.getByLabelText("Clip").getAttribute("src")).toBe(
        kind === "workspace"
          ? "/api/v1/environments/env_document/files/reports/clip.mp4"
          : "/api/v1/threads/thr_document/thread-storage/files/reports/clip.mp4",
      );
      fireEvent.click(screen.getByRole("link", { name: "Parent" }));
      expect(openFilePreview).toHaveBeenLastCalledWith({
        target: { ...target, path: "reports/summary.md" },
        location: null,
      });
      fireEvent.click(screen.getByRole("link", { name: "Missing" }));
      expect(openFilePreview).toHaveBeenLastCalledWith({
        target: { ...target, path: "reports/nested/missing.md" },
        location: null,
      });
      fireEvent.click(screen.getByRole("link", { name: "Web" }));
      expect(openUrl).toHaveBeenCalledWith({ url: "https://example.com" });
    },
  );

  it("keeps escaping relative paths out of file navigation and preserves absolute links", async () => {
    const openFilePreview = vi.fn(() => true);
    const onOpenLocalFileLink = vi.fn(() => true);
    const Markdown = pluginSdkAppImplementation.Markdown;
    render(
      <AppNavigationHostProvider capabilities={{ openFilePreview }}>
        <ThreadTimelineNavigationProvider
          environmentId={null}
          onOpenLink={() => false}
          onOpenLocalFileLink={onOpenLocalFileLink}
          resolveMentionLink={() => null}
          threadId="thr_document"
          workspaceRootPath="/workspace"
        >
          <Markdown
            content="[Escape](../../../outside.md) ![Escape](../../../outside.svg) [Absolute](/outside.md) ![Absolute](/outside.svg)"
            experimental_document={{
              rootPath: "/storage",
              threadId: "thr_document",
              target: {
                kind: "thread-storage",
                threadId: "thr_document",
                path: "reports/report.md",
              },
            }}
          />
        </ThreadTimelineNavigationProvider>
      </AppNavigationHostProvider>,
    );
    await screen.findByRole("link", { name: "Escape" });
    expect(
      screen.getByRole("link", { name: "Escape" }).getAttribute("href"),
    ).toBe("../../../outside.md");
    expect(
      screen.getByRole("img", { name: "Escape" }).getAttribute("src"),
    ).toBe("../../../outside.svg");
    expect(openFilePreview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("link", { name: "Absolute" }));
    expect(onOpenLocalFileLink).toHaveBeenCalledWith({
      path: "/outside.md",
      lineRange: null,
      openTargetId: null,
    });
    expect(
      screen.getByRole("img", { name: "Absolute" }).getAttribute("src"),
    ).toBe("/api/v1/threads/thr_document/host-files/outside.svg");
  });

  it("routes web links without requiring a thread navigation context", async () => {
    const openUrl = vi.fn(() => true);
    const Markdown = pluginSdkAppImplementation.Markdown;
    render(
      <AppNavigationHostProvider capabilities={{ openUrl }}>
        <Markdown content="[Docs](https://example.com/docs)" />
      </AppNavigationHostProvider>,
    );
    fireEvent.click(await screen.findByRole("link", { name: "Docs" }));
    expect(openUrl).toHaveBeenCalledWith({ url: "https://example.com/docs" });
  });
});

describe("plugin SDK navigation components", () => {
  it("routes experimental thread-open prefetch through the route query cache", async () => {
    const runtimeStatus = vi
      .spyOn(sdk.server, "runtimeIdentity")
      .mockResolvedValue({
        runtimeId: "runtime-prefetch",
      } satisfies ServerRuntimeIdentity);

    onTestFinished(() => runtimeStatus.mockRestore());

    const thread = {
      ...makeThreadResponse({
        id: "thr_prefetch",
        projectId: "proj_prefetch",
        environmentId: null,
        title: "Prefetch",
        titleFallback: "Prefetch",
        latestAttentionAt: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
      environment: null,
      host: null,
    };

    const getThread = vi.spyOn(sdk.threads, "get").mockResolvedValue(thread);

    const getTimeline = vi
      .spyOn(sdk.threads, "timeline")
      .mockResolvedValue(
        makeThreadTimelineResponse({ runtimeId: "runtime-prefetch" }),
      );

    const queryClient = new QueryClient();

    onTestFinished(() => {
      getThread.mockRestore();
      getTimeline.mockRestore();
      queryClient.clear();
    });

    function Probe() {
      const navigate = pluginSdkAppImplementation.experimental_useAppNavigate();

      return (
        <button
          type="button"
          onClick={() =>
            navigate.experimental_prefetchThreadOpen("thr_prefetch")
          }
        >
          Warm thread
        </button>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <PluginSlotMount pluginId="demo" slotKind="test" slotId="probe">
            <Probe />
          </PluginSlotMount>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Warm thread" }));

    await waitFor(() => {
      expect(getThread).toHaveBeenCalledWith(
        expect.objectContaining({
          threadId: "thr_prefetch",
          include: "environment,host",
        }),
      );
      expect(getThread).toHaveBeenCalledWith(
        expect.objectContaining({
          threadId: "thr_prefetch",
          include: "experimental_pluginData",
        }),
      );
      expect(getTimeline).toHaveBeenCalledTimes(1);
    });
    expect(
      queryClient.getQueryData(threadDetailBootstrapQueryKey("thr_prefetch")),
    ).toMatchObject({ id: "thr_prefetch" });
    expect(
      queryClient.getQueryData(threadTimelineQueryKey("thr_prefetch")),
    ).toMatchObject({ rows: [] });
  });

  it.each([
    { label: "compact", isCompactViewport: true },
    { label: "desktop", isCompactViewport: false },
  ])(
    "commits thread navigation immediately without transition lag and prefetches on $label viewports",
    async ({ isCompactViewport }) => {
      const runtimeStatus = vi
        .spyOn(sdk.server, "runtimeIdentity")
        .mockResolvedValue({
          runtimeId: "runtime-opt",
        } satisfies ServerRuntimeIdentity);

      onTestFinished(() => runtimeStatus.mockRestore());

      const thread = {
        ...makeThreadResponse({
          id: "thr_opt",
          projectId: "proj_opt",
          environmentId: null,
          title: "Optimistic",
          titleFallback: "Optimistic",
          latestAttentionAt: 1,
          createdAt: 1,
          updatedAt: 1,
        }),
        environment: null,
        host: null,
      };

      const getThread = vi.spyOn(sdk.threads, "get").mockResolvedValue(thread);

      const getTimeline = vi
        .spyOn(sdk.threads, "timeline")
        .mockResolvedValue(
          makeThreadTimelineResponse({ runtimeId: "runtime-opt" }),
        );

      onTestFinished(() => {
        getThread.mockRestore();
        getTimeline.mockRestore();
      });

      const queryClient = new QueryClient();
      queryClient.setQueryData(threadQueryKey("thr_opt"), thread);
      const optimisticSamples: Array<string | null> = [];
      const pendingSamples: boolean[] = [];

      function Probe() {
        const navigate =
          pluginSdkAppImplementation.experimental_useAppNavigate();

        const optimisticPathname = useOptimisticPathname();
        const isPending = useIsRouteNavigationPending();
        const { pathname } = useLocation();

        optimisticSamples.push(optimisticPathname);
        pendingSamples.push(isPending);

        return (
          <div>
            <output data-testid="current-path">{pathname}</output>
            <button type="button" onClick={() => navigate.toThread("thr_opt")}>
              Open optimistic
            </button>
          </div>
        );
      }

      render(
        <QueryClientProvider client={queryClient}>
          <CompactViewportOverrideProvider
            isCompactViewport={isCompactViewport}
          >
            <MemoryRouter>
              <RouteNavigationProvider>
                <PluginSlotMount
                  pluginId="demo"
                  slotKind="test"
                  slotId={`${isCompactViewport ? "compact" : "desktop"}-probe`}
                >
                  <Probe />
                </PluginSlotMount>
              </RouteNavigationProvider>
            </MemoryRouter>
          </CompactViewportOverrideProvider>
        </QueryClientProvider>,
      );

      fireEvent.click(screen.getByRole("button", { name: "Open optimistic" }));

      expect(pendingSamples).not.toContain(true);
      expect(optimisticSamples.at(-1)).toBeNull();
      expect(screen.getByTestId("current-path").textContent).toBe(
        "/projects/proj_opt/threads/thr_opt",
      );
      await waitFor(() => {
        expect(getTimeline).toHaveBeenCalledTimes(1);
      });
      queryClient.clear();
    },
  );

  it("starts the editor download on sidebar activation while thread data is pending, never on a prefetch", () => {
    const client = new QueryClient();

    const getThread = vi
      .spyOn(sdk.threads, "get")
      .mockImplementation(() => new Promise(() => {}));

    const timeline = vi
      .spyOn(sdk.threads, "timeline")
      .mockImplementation(() => new Promise(() => {}));

    const isLoaded = vi
      .spyOn(ThreadDetailPromptArea, "isLoaded")
      .mockReturnValue(false);

    const preload = vi
      .spyOn(ThreadDetailPromptArea, "preload")
      .mockResolvedValue(undefined);

    onTestFinished(() => {
      client.clear();
      getThread.mockRestore();
      timeline.mockRestore();
      isLoaded.mockRestore();
      preload.mockRestore();
    });

    function Probe() {
      const navigate = pluginSdkAppImplementation.experimental_useAppNavigate();

      const pending = useIsRouteNavigationPending();
      const { pathname } = useLocation();

      return (
        <>
          <output data-testid="visible-route">
            {pending ? "loading" : pathname}
          </output>
          <button type="button" onClick={() => navigate.toThread("thr_new")}>
            Cached chat
          </button>
          <button
            type="button"
            onFocus={() =>
              void navigate.experimental_prefetchThreadOpen("thr_sidebar")
            }
            onClick={() =>
              navigate.toThread("thr_sidebar", {
                split: false,
                experimental_userInitiated: true,
              })
            }
          >
            Sidebar chat
          </button>
        </>
      );
    }

    render(
      <QueryClientProvider client={client}>
        <CompactViewportOverrideProvider isCompactViewport>
          <MemoryRouter
            useTransitions={false}
            initialEntries={["/threads/thr_old"]}
          >
            <RouteNavigationProvider>
              <PluginSlotMount pluginId="demo" slotKind="test" slotId="probe">
                <Probe />
              </PluginSlotMount>
            </RouteNavigationProvider>
          </MemoryRouter>
        </CompactViewportOverrideProvider>
      </QueryClientProvider>,
    );
    const link = screen.getByRole("button", { name: "Sidebar chat" });
    fireEvent.focus(link);
    expect(preload).not.toHaveBeenCalled();
    expect(screen.getByTestId("visible-route").textContent).toBe(
      "/threads/thr_old",
    );
    fireEvent.click(link);
    expect(preload).toHaveBeenCalledOnce();
    // INVARIANT: Plugin data waits for foreground reads to settle. This test holds them open.
    expect(getThread).toHaveBeenCalledOnce();
    expect(getThread).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: "thr_sidebar",
        include: "environment,host",
      }),
    );

    expect(timeline).toHaveBeenCalledOnce();
    expect(screen.getByTestId("visible-route").textContent).toBe("loading");
    client.setQueryData(
      threadQueryKey("thr_new"),
      makeThreadResponse({
        id: "thr_new",
        projectId: "proj_new",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cached chat" }));
    expect(screen.getByTestId("visible-route").textContent).toBe(
      "/projects/proj_new/threads/thr_new",
    );
  });

  it("plays chat tap feedback before loading the chat and leaves programmatic opens quiet", () => {
    const shell = installNativeShellForTest();
    onTestFinished(removeNativeShellForTest);

    const getThread = vi
      .spyOn(sdk.threads, "get")
      .mockImplementation(() => new Promise(() => {}));

    onTestFinished(() => getThread.mockRestore());

    function Probe() {
      const navigate = pluginSdkAppImplementation.experimental_useAppNavigate();
      const tapOptions = { split: false, experimental_userInitiated: true };

      return (
        <>
          <button type="button" onClick={() => navigate.toThread("thr_next")}>
            Redirect
          </button>
          <button
            type="button"
            onClick={() => navigate.toThread("thr_next", tapOptions)}
          >
            Open chat
          </button>
        </>
      );
    }

    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <PluginSlotMount pluginId="demo" slotKind="test" slotId="probe">
            <Probe />
          </PluginSlotMount>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Redirect" }));
    expect(shell.messages()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Open chat" }));
    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
    ]);
  });

  it("closes the compact drawer and replaces the old chat in the same commit before any frame", () => {
    const shell = installNativeShellForTest();
    onTestFinished(removeNativeShellForTest);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const runtimeStatus = vi
      .spyOn(sdk.server, "runtimeIdentity")
      .mockResolvedValue({
        runtimeId: "runtime-selected",
      } satisfies ServerRuntimeIdentity);

    const thread = {
      ...makeThreadResponse({
        id: "thr_selected",
        projectId: "proj_selected",
        environmentId: null,
        title: "Selected thread",
        titleFallback: "Selected thread",
        latestAttentionAt: 1,
        createdAt: 1,
        updatedAt: 1,
      }),
      environment: null,
      host: null,
    };

    queryClient.setQueryData(threadQueryKey("thr_selected"), thread);
    queryClient.setQueryData(
      threadDetailBootstrapQueryKey("thr_selected"),
      thread,
    );
    queryClient.setQueryData(
      threadTimelineQueryKey("thr_selected"),
      makeThreadTimelineResponse({ runtimeId: "runtime-selected" }),
    );

    const getThread = vi.spyOn(sdk.threads, "get").mockResolvedValue(thread);

    const getTimeline = vi
      .spyOn(sdk.threads, "timeline")
      .mockResolvedValue(
        makeThreadTimelineResponse({ runtimeId: "runtime-selected" }),
      );

    const frameQueue: FrameRequestCallback[] = [];

    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((cb) => {
        frameQueue.push(cb);

        return frameQueue.length;
      });

    const cancelRafSpy = vi
      .spyOn(window, "cancelAnimationFrame")
      .mockImplementation(() => {});

    onTestFinished(() => {
      runtimeStatus.mockRestore();
      getThread.mockRestore();
      getTimeline.mockRestore();
      rafSpy.mockRestore();
      cancelRafSpy.mockRestore();
    });

    function Probe() {
      const navigate = pluginSdkAppImplementation.experimental_useAppNavigate();
      const { pathname } = useLocation();
      const close = useCloseMobileSidebar();
      const drawerOpen = useIsMobileSidebarOpen();

      return (
        <div>
          <output data-testid="selected-path">
            {drawerOpen ? "drawer" : pathname}
          </output>
          <button
            type="button"
            onClick={() => {
              close();
              navigate.toThread("thr_selected", {
                split: false,
                experimental_userInitiated: true,
              });
            }}
          >
            Tap selected thread
          </button>
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <CompactViewportOverrideProvider isCompactViewport>
          <MemoryRouter
            useTransitions={false}
            initialEntries={["/threads/thr_old"]}
          >
            <RouteNavigationProvider>
              <SidebarProvider defaultOpenMobile>
                <PluginSlotMount
                  pluginId="demo"
                  slotKind="test"
                  slotId="selected"
                >
                  <Probe />
                </PluginSlotMount>
              </SidebarProvider>
            </RouteNavigationProvider>
          </MemoryRouter>
        </CompactViewportOverrideProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("selected-path").textContent).toBe("drawer");
    fireEvent.click(
      screen.getByRole("button", { name: "Tap selected thread" }),
    );

    expect(shell.messages()).toEqual([
      { type: "haptic", kind: "impact-light" },
    ]);
    expect(screen.getByTestId("selected-path").textContent).toBe(
      "/projects/proj_selected/threads/thr_selected",
    );

    while (frameQueue.length > 0) {
      const nextFrame = frameQueue.shift();
      nextFrame?.(performance.now());
    }

    expect(screen.getByTestId("selected-path").textContent).toBe(
      "/projects/proj_selected/threads/thr_selected",
    );
    queryClient.clear();
  });

  it.each([
    ["application", pluginSdkAppImplementation],
    ["Ladle", ladlePluginSdkApp],
  ] as const)(
    "sends %s navigate.openUrl to the navigation host",
    (_owner, implementation) => {
      const openUrl = vi.fn(() => true);
      const results: boolean[] = [];

      function Probe() {
        const navigate = implementation.experimental_useAppNavigate();

        return (
          <button
            type="button"
            onClick={() => {
              results.push(navigate.openUrl("https://example.com/a"));
            }}
          >
            Open
          </button>
        );
      }

      render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <AppNavigationHostProvider capabilities={{ openUrl }}>
              <PluginSlotMount pluginId="demo" slotKind="test" slotId="probe">
                <Probe />
              </PluginSlotMount>
            </AppNavigationHostProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      );
      fireEvent.click(screen.getByRole("button", { name: "Open" }));
      expect(results).toEqual([true]);
      expect(openUrl).toHaveBeenCalledWith({ url: "https://example.com/a" });
    },
  );

  it("exposes the file link through the real runtime", () => {
    const openFilePreview = vi.fn(() => true);
    const FileLink = pluginSdkAppImplementation.experimental_FileLink;
    render(
      <AppNavigationHostProvider capabilities={{ openFilePreview }}>
        <FileLink
          target={{
            kind: "thread-storage",
            threadId: "thr_1",
            path: "reports/result.md",
          }}
        >
          result.md
        </FileLink>
      </AppNavigationHostProvider>,
    );
    fireEvent.click(screen.getByRole("link", { name: "result.md" }));
    expect(openFilePreview).toHaveBeenCalledWith({
      target: {
        kind: "thread-storage",
        threadId: "thr_1",
        path: "reports/result.md",
      },
      location: null,
    });
  });
});
