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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as enrolledScope from "@/lib/enrolled-chat-read-scope";
import { setThreadOpenReadAuthority } from "@/hooks/cache-owners/thread-open-read-authority";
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
import {
  PluginDetailRouteNavigationProvider,
  RouteAnchor,
  RouteNavigationProvider,
  useIsRouteNavigationPending,
  useOptimisticPathname,
  useRouteAnchorDelegate,
  useRouteNavigate,
} from "./app-route-anchor";

const openPaneContentInSplit = vi.hoisted(() => vi.fn());

vi.mock("@/lib/split-layout/openPaneContentInSplit", () => ({
  openPaneContentInSplit,
}));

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
  it("swaps the route in a later commit than the tap and signals pending in between", () => {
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

    act(() => {
      fireEvent.click(screen.getByRole("link", { name: "open thr-new" }));
      fireEvent.click(screen.getByRole("link", { name: "open thr-new" }));
    });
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

  it("navigates to a synced never-opened chat in the tap commit", () => {
    const client = new QueryClient();
    const threadId = "thr-synced";
    const projectId = "project";
    const pathname = `/projects/${projectId}/threads/${threadId}`;

    const native = vi
      .spyOn(enrolledScope, "getEnrolledChatReadScope")
      .mockReturnValue("enrollment");

    setThreadOpenReadAuthority({
      enrollment: "enrollment",
      memberId: "member",
      runtimeId: "runtime",
      projectIds: new Set([projectId]),
      threadIds: new Set([threadId]),
    });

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
      native.mockRestore();
      setThreadOpenReadAuthority(null);
      client.clear();
    }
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
