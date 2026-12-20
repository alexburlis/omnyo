// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createStore } from "jotai";
import {
  Activity,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import { sidebarNavigationQueryKey } from "@/hooks/queries/query-keys";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import type { OmnyoDesktopInfo } from "@omnyo/desktop-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import { renderWithProviders } from "@/test/renderWithProviders";
import {
  DIM_INACTIVE_SPLITS_STORAGE_KEY,
  dimInactiveSplitsAtom,
  maximizedPaneIdAtom,
  pendingRightPanelRestoreAtom,
  splitLayoutAtom,
  windowRightPanelOpenAtom,
} from "@/lib/split-layout/atoms";
import { wsManager } from "@/lib/ws";
import {
  createPaneNode,
  getActiveContent,
  openTab,
  listPanes,
  movePane,
  serializeSplitLayout,
  SPLIT_LAYOUT_STORAGE_KEY,
} from "@/lib/split-layout";
import type { LayoutNode, PaneContent, SplitLayout } from "@/lib/split-layout";
import { usePromptDraftStorage } from "@/hooks/usePromptDraftStorage";
import { createOmnyoDesktopApi } from "@/test/omnyo-desktop-test-utils";
import { resourceRouteLabelAtom } from "@/components/layout/resourceRouteLabelAtom";
import { hoveredRailSpaceAtom } from "@/components/sidebar/rail-hover-outline";

type WindowTitleBarSlots = {
  pageTitle: HTMLElement | null;
  pageActions: HTMLElement | null;
  companionToolbar: HTMLElement | null;
};

import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
} from "@/lib/plugin-frontend-boot-state";
import { PaneContext, type PaneContextValue } from "./PaneContext";
import {
  RouteNavigationProvider,
  useRouteAnchorDelegate,
} from "@/components/ui/app-route-anchor";
import {
  installNativeShellForTest,
  removeNativeShellForTest,
} from "@/test/native-shell-test-utils";
import { SplitThreadArea } from "./SplitThreadArea";
import {
  applyThreadOpenToLayout,
  createSinglePaneContentLayout,
  paneContentForPathname,
} from "./splitThreadNavigation";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";

const threadStore = vi.hoisted(
  () =>
    new Map<string, { archivedAt: number | null; deletedAt: number | null }>(),
);

const viewportState = vi.hoisted(() => ({ compact: false }));

const sidebarState = vi.hoisted(() => ({ showing: true, framed: false }));

const commandHandlers = vi.hoisted(() => new Map<string, () => boolean>());

const paneContextRenders = vi.hoisted(
  () => new Map<string, Array<PaneContextValue | null>>(),
);

const timelineProbe = vi.hoisted(() => ({
  active: false,
  calls: new Map<string, number>(),
}));

/** Mirrors SecondaryPanelLayout: each pane reports the panel it hosts inline. */
function useReportPaneRightPanel(
  pane: PaneContextValue | null,
  isOpen: boolean,
  setIsOpen: Dispatch<SetStateAction<boolean>>,
) {
  const reportRightPanel = pane?.reportRightPanel;
  const onToggle = useCallback(() => setIsOpen((open) => !open), [setIsOpen]);

  useLayoutEffect(() => {
    if (reportRightPanel === undefined) return;
    reportRightPanel({ isOpen, onToggle });

    return () => reportRightPanel(null);
  }, [isOpen, onToggle, reportRightPanel]);
}

function InlineMockPanel({
  testId,
  onHide,
}: {
  testId: string;
  onHide: () => void;
}) {
  return (
    <div data-testid={testId}>
      <button
        type="button"
        aria-label="Hide right panel"
        aria-expanded="true"
        onClick={onHide}
      />
    </div>
  );
}

function RootComposeFixture() {
  const pane = useContext(PaneContext);
  paneContextRenders.set("new-thread", [
    ...(paneContextRenders.get("new-thread") ?? []),
    pane,
  ]);
  const [isPanelOpen, setIsPanelOpen] = useState(false);
  useReportPaneRightPanel(pane, isPanelOpen, setIsPanelOpen);

  return (
    <div data-testid="root-compose-view">
      {isPanelOpen ? (
        <InlineMockPanel
          testId="inline-new-thread-panel"
          onHide={() => setIsPanelOpen(false)}
        />
      ) : null}
    </div>
  );
}

vi.mock("@omnyo/shared-ui/hooks/use-compact-viewport", () => ({
  useIsCompactViewport: () => viewportState.compact,
}));

vi.mock("@/hooks/queries/thread-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/queries/thread-queries")>()),
  useThreadSearch: ({ query }: { query: string }) => ({
    debouncedQuery: query.trim(),
    isLoading: false,
    isError: false,
    isDebouncing: false,
  }),
  prefetchThreadOpen: vi.fn(),
  useThread: (id: string) => {
    const entry = threadStore.get(id);

    if (entry === undefined) {
      return { data: undefined, isSuccess: false, isError: false, error: null };
    }

    return {
      data: { id, archivedAt: entry.archivedAt, deletedAt: entry.deletedAt },
      isSuccess: true,
      isError: false,
      error: null,
    };
  },
}));

const dispatch = vi.hoisted(() => vi.fn(() => true));

vi.mock("@/components/commands/AppCommandProvider", async () =>
  (await import("@/test/mocks/app-commands")).createAppCommandMock({
    handlers: commandHandlers,
    dispatch,
  }),
);

vi.mock("@/components/ui/sidebar.js", () => ({
  useIsSidebarShowing: () => sidebarState.showing,
  useOptionalIsSidebarShowing: () => sidebarState.showing,
  useOptionalSidebarActions: () => null,
  useIsSidebarFramed: () => sidebarState.framed,
}));

vi.mock("@/views/RootComposeView", () => ({
  RootComposeView: RootComposeFixture,
}));

vi.mock("@/components/plugin/PluginPanelRightPanelHost", () => ({
  PluginPanelRightPanelHost: ({
    children,
    flushPageInsets,
    panelPath,
    pluginId,
  }: {
    children: ReactNode;
    flushPageInsets?: boolean;
    panelPath: string;
    pluginId: string;
  }) => {
    const pane = useContext(PaneContext);
    const [isPanelOpen, setIsPanelOpen] = useState(false);
    const [isDetailTabOpen, setIsDetailTabOpen] = useState(false);
    useReportPaneRightPanel(pane, isPanelOpen, setIsPanelOpen);

    return (
      <div
        data-testid="plugin-browser-host"
        data-flush-page-insets={String(flushPageInsets === true)}
        data-panel-path={panelPath}
        data-plugin-id={pluginId}
        data-detail-tab-open={String(isDetailTabOpen)}
      >
        {children}
        <button type="button" onClick={() => setIsDetailTabOpen(true)}>
          Open plugin detail tab
        </button>
        {isPanelOpen ? (
          <InlineMockPanel
            testId="inline-plugin-app-panel"
            onHide={() => setIsPanelOpen(false)}
          />
        ) : null}
      </div>
    );
  },
}));

vi.mock("./LazyThreadDetailView", () => ({
  LazyThreadDetailView: ({
    projectId = "proj_personal",
    threadId = "thr-a",
    timelineEnabled = true,
    visible = true,
  }: {
    projectId: string;
    threadId: string;
    timelineEnabled?: boolean;
    visible?: boolean;
  }) => {
    useQuery({
      queryKey: ["timeline-probe", threadId],
      queryFn: () => {
        const next = (timelineProbe.calls.get(threadId) ?? 0) + 1;
        timelineProbe.calls.set(threadId, next);

        return next;
      },
      enabled: timelineProbe.active && timelineEnabled,
    });
    const pane = useContext(PaneContext);
    paneContextRenders.set(threadId, [
      ...(paneContextRenders.get(threadId) ?? []),
      pane,
    ]);
    const handoffRequested = useRef(false);
    useEffect(() => {
      if (threadId !== "thr-handoff" || handoffRequested.current) return;
      handoffRequested.current = true;
      pane?.navigateInPane(createdThread, { replace: true });
    }, [pane, threadId]);
    const [isPanelOpen, setIsPanelOpen] = useState(threadId === "thr-a");
    useReportPaneRightPanel(pane, isPanelOpen, setIsPanelOpen);

    const draft = usePromptDraftStorage({
      kind: "thread",
      projectId,
      threadId,
    });

    return (
      <Activity mode={visible ? "visible" : "hidden"}>
        <div
          data-testid={`pane-${threadId}`}
          data-focused={pane?.isFocused ? "true" : "false"}
          data-window-top-left-owner={
            pane?.ownsWindowTopLeft ? "true" : "false"
          }
        >
          <div
            data-testid={`drag-${threadId}`}
            onPointerDown={(event) => pane?.beginPaneDrag?.(event, threadId)}
          />
          <div data-promptbox="">
            <textarea
              data-testid={`draft-${threadId}`}
              value={draft.text}
              onChange={(event) =>
                draft.setTextAndMentions(event.target.value, [])
              }
            />
          </div>
          <div
            data-testid={`scroll-${threadId}`}
            style={{ height: 20, overflow: "auto" }}
          >
            <div style={{ height: 100 }} />
          </div>
          {pane?.onRequestClose ? (
            <button
              type="button"
              data-testid={`close-${threadId}`}
              onClick={pane.onRequestClose}
            >
              close
            </button>
          ) : null}
          {pane?.onToggleMaximize ? (
            <button
              type="button"
              data-testid={`maximize-${threadId}`}
              onClick={pane.onToggleMaximize}
            >
              {pane.isMaximized ? "restore" : "maximize"}
            </button>
          ) : null}
          {pane?.onMoveToSide ? (
            <button
              type="button"
              data-testid={`move-right-${threadId}`}
              onClick={() => pane.onMoveToSide?.("right")}
            >
              move right
            </button>
          ) : null}
          {isPanelOpen ? (
            <InlineMockPanel
              testId={`inline-panel-${threadId}`}
              onHide={() => setIsPanelOpen(false)}
            />
          ) : null}
        </div>
      </Activity>
    );
  },
}));

const { queryClient } = createQueryClientTestHarness();

function threadContent(threadId: string) {
  return {
    kind: "thread" as const,
    projectId: PERSONAL_PROJECT_ID,
    threadId,
  };
}

function splitPaneElement(paneId: string): HTMLElement {
  const pane = document.querySelector(`[data-split-pane-id="${paneId}"]`);

  if (!(pane instanceof HTMLElement)) {
    throw new Error(`Expected split pane ${paneId}`);
  }

  return pane;
}

function stackingLayer(element: HTMLElement): number {
  for (const token of element.classList) {
    const match = /^z-(?:\[(\d+)\]|(\d+))$/.exec(token);

    if (match !== null) {
      return Number(match[1] ?? match[2]);
    }
  }

  return 0;
}

function twoPaneLayout(
  focusedPaneId: "pane-1" | "pane-2",
  dir: "row" | "col" = "row",
): SplitLayout {
  return {
    version: 2,
    root: {
      type: "split",
      dir,
      sizes: [0.5, 0.5],
      children: [
        createPaneNode("pane-1", threadContent("thr-a")),
        createPaneNode("pane-2", threadContent("thr-b")),
      ],
    },
    focusedPaneId,
  };
}

function fourPaneThreadLayout(): SplitLayout {
  const row = (
    first: [string, string],
    second: [string, string],
  ): LayoutNode => ({
    type: "split",
    dir: "row",
    sizes: [0.5, 0.5],
    children: [
      createPaneNode(first[0], threadContent(first[1])),
      createPaneNode(second[0], threadContent(second[1])),
    ],
  });

  return {
    version: 2,
    root: {
      type: "split",
      dir: "col",
      sizes: [0.5, 0.5],
      children: [
        row(["pane-1", "thr-a"], ["pane-2", "thr-b"]),
        row(["pane-3", "thr-c"], ["pane-4", "thr-d"]),
      ],
    },
    focusedPaneId: "pane-1",
  };
}

function eightPaneThreadLayout(): SplitLayout {
  let layout: SplitLayout | null = null;

  for (let index = 0; index < 8; index += 1) {
    layout = applyThreadOpenToLayout(
      layout,
      {
        projectId: PERSONAL_PROJECT_ID,
        threadId: `thr-${String.fromCharCode(97 + index)}`,
      },
      index === 0 ? "replace" : "right",
    );
  }

  if (layout === null) {
    throw new Error("Expected eight-pane layout");
  }

  return layout;
}

const docsContent: PaneContent = {
  kind: "plugin-panel",
  pluginId: "docs",
  panelPath: "docs",
  subPath: "",
};

const pluginGuideContent: PaneContent = {
  kind: "plugin-panel",
  pluginId: "plugin-api-docs",
  panelPath: "plugin-api",
  subPath: "",
};

const newThreadContent: PaneContent = { kind: "new-thread" };

function pluginContent(panelPath: string): PaneContent {
  return {
    kind: "plugin-panel",
    pluginId: "test-plugin",
    panelPath,
    subPath: "",
  };
}

function fourPanePluginLayout(): SplitLayout {
  return {
    version: 2,
    root: {
      type: "split",
      dir: "row",
      sizes: [0.5, 0.5],
      children: [
        {
          type: "split",
          dir: "col",
          sizes: [0.5, 0.5],
          children: [
            createPaneNode("pane-top-left", pluginContent("top-left")),
            createPaneNode("pane-bottom-left", pluginContent("bottom-left")),
          ],
        },
        {
          type: "split",
          dir: "col",
          sizes: [0.5, 0.5],
          children: [
            createPaneNode("pane-top-right", pluginContent("top-right")),
            createPaneNode("pane-bottom-right", pluginContent("bottom-right")),
          ],
        },
      ],
    },
    focusedPaneId: "pane-bottom-right",
  };
}

function pluginSplitLayout(): SplitLayout {
  return {
    version: 2,
    root: {
      type: "split",
      dir: "row",
      sizes: [0.5, 0.5],
      children: [
        createPaneNode("pane-1", threadContent("thr-a")),
        createPaneNode("pane-2", docsContent),
      ],
    },
    focusedPaneId: "pane-2",
  };
}

function twoPluginSplitLayout(): SplitLayout {
  return {
    version: 2,
    root: {
      type: "split",
      dir: "row",
      sizes: [0.5, 0.5],
      children: [
        createPaneNode("pane-automations", pluginContent("automations")),
        createPaneNode("pane-docs", docsContent),
      ],
    },
    focusedPaneId: "pane-docs",
  };
}

const createdThread = { projectId: PERSONAL_PROJECT_ID, threadId: "thr-c" };

function composerSplitLayout(): SplitLayout {
  return {
    version: 2,
    root: {
      type: "split",
      dir: "row",
      sizes: [0.5, 0.5],
      children: [
        createPaneNode("pane-1", threadContent("thr-a")),
        createPaneNode("pane-2", newThreadContent),
      ],
    },
    focusedPaneId: "pane-2",
  };
}

function paneContents(layout: SplitLayout | null): PaneContent[] {
  return layout === null ? [] : listPanes(layout.root).map(getActiveContent);
}

async function findComposerPane(): Promise<PaneContextValue> {
  await screen.findByTestId("root-compose-view");
  const pane = paneContextRenders.get("new-thread")?.at(-1);

  if (pane === undefined || pane === null) {
    throw new Error("Expected pane context for the new-thread composer");
  }

  return pane;
}

function LeavableWorkspace() {
  const [inWorkspace, setInWorkspace] = useState(true);

  return (
    <>
      {inWorkspace ? <RouteAwareSplitArea /> : null}
      <button
        type="button"
        data-testid="leave-workspace"
        onClick={() => setInWorkspace(false)}
      >
        leave
      </button>
    </>
  );
}

function threadPath(threadId: string): string {
  return `/threads/${threadId}`;
}

function registerDocsPanel() {
  setPluginSlotRegistrations(
    "docs",
    makePluginRegistrationSet({
      navPanels: [
        {
          id: "docs",
          title: "Docs",
          icon: "FileText",
          path: "docs",
          component: () => <div>Docs panel</div>,
        },
      ],
    }),
  );
}

function LocationProbe() {
  const location = useLocation();

  return (
    <div data-testid="location" data-location-key={location.key}>
      {location.pathname}
    </div>
  );
}

function SidebarChatLink({ href }: { href: string }) {
  const onClick = useRouteAnchorDelegate();

  return (
    <div onClick={onClick}>
      <a href={href}>Open chat B</a>
    </div>
  );
}

function ExternalNav({ to }: { to: string }) {
  const navigate = useNavigate();

  return (
    <button
      type="button"
      data-testid="external-nav"
      onClick={() => navigate(to)}
    >
      go
    </button>
  );
}

function HistoryBack() {
  const navigate = useNavigate();

  return (
    <button
      type="button"
      data-testid="history-back"
      onClick={() => navigate(-1)}
    >
      back
    </button>
  );
}

function PluginPanelLifecycleHarness() {
  const [routeContent, setRouteContent] =
    useState<PaneContent>(pluginGuideContent);

  return (
    <>
      <SplitThreadArea routeContent={routeContent} />
      <button
        type="button"
        onClick={() =>
          setRouteContent((current) =>
            current.kind === "plugin-panel" && current.subPath === ""
              ? { ...pluginGuideContent, subPath: "the-composer" }
              : docsContent,
          )
        }
      >
        Navigate plugin panel
      </button>
    </>
  );
}

function RouteAwareSplitArea() {
  const location = useLocation();

  return (
    <SplitThreadArea
      routeContent={paneContentForPathname(location.pathname) ?? undefined}
    />
  );
}

function renderSplitArea(options: {
  path: string;
  previousPaths?: readonly string[];
  layout?: SplitLayout;
  externalTo?: string;
  chatLinkTo?: string;
  routeContent?: PaneContent;
  routeAwareContent?: boolean;
  leavableWorkspace?: boolean;
  pluginPanelLifecycle?: boolean;
  maximizedPaneId?: string;
  titleBarSlots?: WindowTitleBarSlots;
}) {
  const store = createStore();

  if (options.layout !== undefined) {
    store.set(splitLayoutAtom, options.layout);
  }

  if (options.maximizedPaneId !== undefined) {
    store.set(maximizedPaneIdAtom, options.maximizedPaneId);
  }

  renderWithProviders(
    <RouteNavigationProvider>
      <>
        {options.pluginPanelLifecycle ? (
          <PluginPanelLifecycleHarness />
        ) : options.leavableWorkspace ? (
          <LeavableWorkspace />
        ) : options.routeAwareContent ? (
          <RouteAwareSplitArea />
        ) : (
          <SplitThreadArea routeContent={options.routeContent} />
        )}
      </>
      <LocationProbe />
      {options.chatLinkTo !== undefined ? (
        <SidebarChatLink href={options.chatLinkTo} />
      ) : null}
      {options.externalTo !== undefined ? (
        <ExternalNav to={options.externalTo} />
      ) : null}
      {options.previousPaths !== undefined ? <HistoryBack /> : null}
    </RouteNavigationProvider>,
    {
      queryClient,
      router: {
        initialEntries: [...(options.previousPaths ?? []), options.path],
      },
      store,
      tooltip: true,
    },
  );

  return store;
}

function appendTimelineViewport(parent: HTMLElement) {
  const viewport = document.createElement("div");
  viewport.className = "thread-scrollbar";
  viewport.dataset.pageScrollViewport = "";
  viewport.scrollTop = 400;
  vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 400, 300),
  );
  const list = document.createElement("div");
  list.dataset.timelineRowList = "top-level";
  viewport.appendChild(list);
  parent.appendChild(viewport);

  const appendRow = (
    id: string,
    top: number,
    content: string | Node = "History",
  ) => {
    const row = document.createElement("div");
    row.dataset.timelineRowId = id;
    row.append(content);

    const measure = vi
      .spyOn(row, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, top, 400, 50));

    list.appendChild(row);

    return { row, measure };
  };

  return { appendRow, viewport };
}

beforeEach(() => {
  viewportState.compact = false;
  sidebarState.showing = true;
  sidebarState.framed = false;
  commandHandlers.clear();
  dispatch.mockClear();
  paneContextRenders.clear();
  timelineProbe.active = false;
  timelineProbe.calls.clear();
  threadStore.set("thr-a", { archivedAt: null, deletedAt: null });
  threadStore.set("thr-b", { archivedAt: null, deletedAt: null });
});

afterEach(() => {
  cleanup();
  window.dispatchEvent(new Event("pagehide"));
  vi.restoreAllMocks();
  threadStore.clear();
  resetPluginSlotStoreForTest();
  resetPluginFrontendBootStateForTest();
  delete window.omnyoDesktop;
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("SplitThreadArea", () => {
  it("renders the unavailable State Machines page on compact viewports", async () => {
    viewportState.compact = true;
    markPluginFrontendsSettled();

    renderSplitArea({
      path: "/plugins/state-machines/machines",
      routeContent: {
        kind: "plugin-panel",
        pluginId: "state-machines",
        panelPath: "machines",
        subPath: "",
      },
    });

    expect(
      await screen.findByText("This plugin panel is not available"),
    ).toBeTruthy();
  });

  it("hosts Browser-tab navigation on compact plugin-panel routes", async () => {
    viewportState.compact = true;

    renderSplitArea({
      path: "/plugins/docs/docs",
      layout: pluginSplitLayout(),
      routeContent: docsContent,
    });

    const host = await screen.findByTestId("plugin-browser-host");
    expect(host.dataset.pluginId).toBe("docs");
    expect(host.dataset.panelPath).toBe("docs");
    expect(host.dataset.flushPageInsets).toBe("true");
  });

  it("preserves detail state within the Guide and clears it for another plugin page", async () => {
    renderSplitArea({
      path: "/plugins/plugin-api-docs/plugin-api",
      pluginPanelLifecycle: true,
    });

    const host = await screen.findByTestId("plugin-browser-host");
    fireEvent.click(
      screen.getByRole("button", { name: "Open plugin detail tab" }),
    );
    expect(host.dataset.detailTabOpen).toBe("true");

    fireEvent.click(
      screen.getByRole("button", { name: "Navigate plugin panel" }),
    );
    await waitFor(() =>
      expect(
        screen.getByTestId("plugin-browser-host").dataset.detailTabOpen,
      ).toBe("true"),
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Navigate plugin panel" }),
    );
    await waitFor(() =>
      expect(
        screen.getByTestId("plugin-browser-host").dataset.detailTabOpen,
      ).toBe("false"),
    );
  });

  it("applies spotlight pane actions to the targeted open split and preference", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
    });

    store.set(dimInactiveSplitsAtom, false);

    act(() => {
      wsManager.handleIncomingMessage(
        JSON.stringify({
          type: "thread-pane-action",
          projectId: PERSONAL_PROJECT_ID,
          threadId: "thr-a",
          action: "spotlight",
        }),
      );
    });

    await waitFor(() => {
      expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1");
      expect(store.get(dimInactiveSplitsAtom)).toBe(true);
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-a"),
      );
    });

    act(() => {
      wsManager.handleIncomingMessage(
        JSON.stringify({
          type: "thread-pane-action",
          projectId: PERSONAL_PROJECT_ID,
          threadId: "thr-b",
          action: "clear-spotlight",
        }),
      );
    });

    await waitFor(() => {
      expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-2");
      expect(store.get(dimInactiveSplitsAtom)).toBe(false);
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-b"),
      );
    });
    expect(window.localStorage.getItem(DIM_INACTIVE_SPLITS_STORAGE_KEY)).toBe(
      "false",
    );
  });

  it("maximizes without changing the split tree and restores mounted pane state", async () => {
    const initialLayout = twoPaneLayout("pane-1");

    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: initialLayout,
    });

    fireEvent.change(await screen.findByTestId("draft-thr-b"), {
      target: { value: "preserve this hidden draft" },
    });

    fireEvent.click(screen.getByTestId("maximize-thr-a"));

    const paneA = document.querySelector<HTMLElement>(
      '[data-split-pane-id="pane-1"]',
    );

    const paneB = document.querySelector<HTMLElement>(
      '[data-split-pane-id="pane-2"]',
    );

    expect(paneA?.getAttribute("data-maximized")).toBe("true");
    expect(paneA?.className).toContain("absolute");
    expect(paneB?.className).toContain("invisible");
    expect(paneB?.getAttribute("aria-hidden")).toBe("true");
    expect(paneB?.style.contentVisibility).toBe("hidden");
    expect(screen.getByTestId("draft-thr-b")).toBeTruthy();
    expect(store.get(splitLayoutAtom)?.root).toEqual(initialLayout.root);
    expect(store.get(maximizedPaneIdAtom)).toBe("pane-1");

    fireEvent.click(screen.getByTestId("maximize-thr-a"));

    expect(paneA?.getAttribute("data-maximized")).toBeNull();
    expect(paneB?.className).not.toContain("invisible");
    expect(paneB?.style.contentVisibility).toBe("");
    expect(
      (screen.getByTestId("draft-thr-b") as HTMLTextAreaElement).value,
    ).toBe("preserve this hidden draft");
    expect(store.get(splitLayoutAtom)?.root).toEqual(initialLayout.root);
    expect(store.get(maximizedPaneIdAtom)).toBeNull();
    fireEvent.change(screen.getByTestId("draft-thr-b"), {
      target: { value: "" },
    });
  });

  it("pauses a hidden pane timeline and refreshes it when restored", async () => {
    timelineProbe.active = true;
    renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });

    await waitFor(() => {
      expect(timelineProbe.calls.get("thr-a")).toBe(1);
      expect(timelineProbe.calls.get("thr-b")).toBe(1);
    });

    fireEvent.click(screen.getByTestId("maximize-thr-a"));
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: ["timeline-probe", "thr-b"],
      });
    });
    expect(timelineProbe.calls.get("thr-b")).toBe(1);

    fireEvent.click(screen.getByTestId("maximize-thr-a"));
    await waitFor(() => expect(timelineProbe.calls.get("thr-b")).toBe(2));
  });

  it("keeps a maximized pane's own panel beside its chat", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });

    fireEvent.click(await screen.findByTestId("maximize-thr-a"));
    expect(screen.getByTestId("maximize-thr-a").textContent).toBe("restore");

    const maximizedPane = splitPaneElement("pane-1");
    expect(maximizedPane.dataset.maximized).toBe("true");
    expect(within(maximizedPane).getByTestId("inline-panel-thr-a")).toBe(
      screen.getByTestId("inline-panel-thr-a"),
    );
    expect(store.get(windowRightPanelOpenAtom)).toBe(true);

    fireEvent.click(
      within(maximizedPane).getByRole("button", { name: "Hide right panel" }),
    );
    await waitFor(() =>
      expect(store.get(windowRightPanelOpenAtom)).toBe(false),
    );
    expect(screen.queryByTestId("inline-panel-thr-a")).toBeNull();
  });

  it("preserves a hidden pane's mounted scroll position through restore", async () => {
    renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });
    const hiddenScroller = screen.getByTestId("scroll-thr-b");
    hiddenScroller.scrollTop = 12;
    fireEvent.scroll(hiddenScroller);

    fireEvent.click(screen.getByTestId("maximize-thr-a"));

    const hiddenPane = screen
      .getByTestId("pane-thr-b")
      .closest("[data-split-pane-id]");

    await waitFor(() =>
      expect(hiddenPane?.getAttribute("aria-hidden")).toBe("true"),
    );

    hiddenScroller.scrollTop = 0;
    fireEvent.scroll(hiddenScroller);
    fireEvent.click(screen.getByTestId("maximize-thr-a"));

    await waitFor(() => expect(hiddenScroller.scrollTop).toBe(12));
    expect(hiddenPane?.getAttribute("aria-hidden")).toBeNull();

    hiddenScroller.scrollTop = 0;
    fireEvent.click(screen.getByTestId("maximize-thr-a"));
    fireEvent.click(screen.getByTestId("maximize-thr-a"));
    await waitFor(() => expect(hiddenScroller.scrollTop).toBe(0));
  });

  it("stops the restore loop once positions settle instead of burning 30 frames", async () => {
    const frames = new Map<number, FrameRequestCallback>();
    let frameId = 0;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      const id = ++frameId;
      frames.set(id, callback);

      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      frames.delete(id);
    });

    const flushFrames = () => {
      for (let round = 0; frames.size > 0 && round < 30; round += 1) {
        const callbacks = [...frames.values()];
        frames.clear();
        act(() => {
          for (const callback of callbacks) callback(performance.now());
        });
      }

      expect(frames.size).toBe(0);
    };

    renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });
    const hiddenScroller = await screen.findByTestId("scroll-thr-b");
    hiddenScroller.scrollTop = 12;
    fireEvent.scroll(hiddenScroller);

    let scrollTopValue = 12;
    const writes: number[] = [];
    Object.defineProperty(hiddenScroller, "scrollTop", {
      configurable: true,
      get: () => scrollTopValue,
      set: (value: number) => {
        writes.push(value);
        scrollTopValue = value;
      },
    });

    fireEvent.click(screen.getByTestId("maximize-thr-a"));
    flushFrames();
    expect(writes).toHaveLength(0);

    Object.defineProperty(hiddenScroller, "scrollTop", {
      configurable: true,
      get: () => 0,
      set: (value: number) => {
        writes.push(value);
      },
    });
    fireEvent.click(screen.getByTestId("maximize-thr-a"));
    flushFrames();
    expect(writes.length).toBeGreaterThan(0);
    expect(writes.length).toBeLessThanOrEqual(6);
  });

  it("toggles the focused pane through the discoverable app command", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
    });

    await screen.findByTestId("pane-thr-b");

    expect(commandHandlers.get("pane.maximize.toggle")?.()).toBe(true);
    await waitFor(() => expect(store.get(maximizedPaneIdAtom)).toBe("pane-2"));
    expect(commandHandlers.get("pane.maximize.toggle")?.()).toBe(true);
    await waitFor(() => expect(store.get(maximizedPaneIdAtom)).toBeNull());
  });

  it("moves vertically between stacked chats and preserves focus at an edge", async () => {
    const layout = twoPaneLayout("pane-1");

    if (layout.root.type !== "split") throw new Error("Expected split fixture");
    layout.root.dir = "col";
    const store = renderSplitArea({ path: threadPath("thr-a"), layout });
    await screen.findByTestId("pane-thr-a");
    expect(commandHandlers.get("pane.focus.right")?.()).toBe(false);
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1");
    act(() => {
      expect(commandHandlers.get("pane.focus.down")?.()).toBe(true);
    });
    await waitFor(() =>
      expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-2"),
    );
    expect(commandHandlers.get("pane.focus.down")?.()).toBe(false);
    act(() => {
      expect(commandHandlers.get("pane.focus.up")?.()).toBe(true);
    });
    await waitFor(() =>
      expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1"),
    );
  });

  it("routes arrangement actions through the existing split move operation", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });

    fireEvent.click(await screen.findByTestId("move-right-thr-a"));

    expect(
      listPanes(
        store.get(splitLayoutAtom)?.root ?? twoPaneLayout("pane-1").root,
      ).map((pane) => pane.paneId),
    ).toEqual(["pane-2", "pane-1"]);
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1");
  });

  it("carries maximization through focus, CLI-style open, and pane move", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
      maximizedPaneId: "pane-1",
    });

    await screen.findByTestId("pane-thr-a");

    act(() => {
      expect(commandHandlers.get("pane.focus.right")?.()).toBe(true);
    });
    await waitFor(() => {
      expect(store.get(maximizedPaneIdAtom)).toBe("pane-2");
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-b"),
      );
    });

    const opened = applyThreadOpenToLayout(
      store.get(splitLayoutAtom),
      { projectId: PERSONAL_PROJECT_ID, threadId: "thr-c" },
      "right",
    );

    act(() => store.set(splitLayoutAtom, opened));
    await waitFor(() => expect(store.get(maximizedPaneIdAtom)).toBe("pane-3"));

    act(() =>
      store.set(splitLayoutAtom, movePane(opened, "pane-3", "pane-1", "left")),
    );
    await waitFor(() => expect(store.get(maximizedPaneIdAtom)).toBe("pane-3"));
    expect(document.querySelectorAll("[data-split-pane-id]")).toHaveLength(3);
  });

  it("reveals move targets during a maximized drag and restores after drop", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
      maximizedPaneId: "pane-1",
    });

    await screen.findByTestId("pane-thr-a");

    const paneA = document.querySelector<HTMLElement>(
      '[data-split-pane-id="pane-1"]',
    );

    const paneB = document.querySelector<HTMLElement>(
      '[data-split-pane-id="pane-2"]',
    );

    if (paneA === null || paneB === null)
      throw new Error("Missing split panes");
    const originalElementsFromPoint = document.elementsFromPoint;
    document.elementsFromPoint = vi.fn((x: number) =>
      x >= 500 ? [paneB] : [paneA],
    ) as typeof document.elementsFromPoint;
    Object.defineProperty(paneA, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        left: 0,
        right: 500,
        top: 0,
        bottom: 800,
        width: 500,
        height: 800,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    });
    Object.defineProperty(paneB, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        left: 500,
        right: 1000,
        top: 0,
        bottom: 800,
        width: 500,
        height: 800,
        x: 500,
        y: 0,
        toJSON: () => ({}),
      }),
    });

    try {
      fireEvent.pointerDown(screen.getByTestId("drag-thr-a"), {
        button: 0,
        clientX: 100,
        clientY: 100,
      });
      fireEvent.pointerMove(window, { clientX: 130, clientY: 100 });
      await waitFor(() => expect(store.get(maximizedPaneIdAtom)).toBeNull());
      expect(paneB.className).not.toContain("invisible");

      fireEvent.pointerMove(window, { clientX: 750, clientY: 400 });
      fireEvent.pointerUp(window, { clientX: 750, clientY: 400 });
      fireEvent.click(window);

      await waitFor(() =>
        expect(store.get(maximizedPaneIdAtom)).toBe("pane-2"),
      );
      expect(store.get(splitLayoutAtom)?.root).toMatchObject({
        type: "split",
        children: [
          {
            type: "pane",
            paneId: "pane-1",
            tabs: [{ content: { kind: "thread", threadId: "thr-b" } }],
          },
          {
            type: "pane",
            paneId: "pane-2",
            tabs: [{ content: { kind: "thread", threadId: "thr-a" } }],
          },
        ],
      });
      expect(paneA.className).toContain("invisible");
      expect(paneB.getAttribute("data-maximized")).toBe("true");
    } finally {
      document.elementsFromPoint = originalElementsFromPoint;
    }
  });

  it("restores maximization when an engaged pane drag is cancelled", async () => {
    const initialLayout = twoPaneLayout("pane-1");

    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: initialLayout,
      maximizedPaneId: "pane-1",
    });

    await screen.findByTestId("pane-thr-a");

    const originalElementsFromPoint = document.elementsFromPoint;
    document.elementsFromPoint = vi.fn(
      () => [],
    ) as typeof document.elementsFromPoint;

    try {
      fireEvent.pointerDown(screen.getByTestId("drag-thr-a"), {
        button: 0,
        clientX: 100,
        clientY: 100,
      });
      fireEvent.pointerMove(window, { clientX: 130, clientY: 100 });
      await waitFor(() => expect(store.get(maximizedPaneIdAtom)).toBeNull());
      fireEvent.pointerCancel(window, { clientX: 130, clientY: 100 });
      fireEvent.click(window);

      await waitFor(() =>
        expect(store.get(maximizedPaneIdAtom)).toBe("pane-1"),
      );
      expect(store.get(splitLayoutAtom)?.root).toEqual(initialLayout.root);
    } finally {
      document.elementsFromPoint = originalElementsFromPoint;
    }
  });

  it("restores survivors when the maximized pane closes", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
      maximizedPaneId: "pane-2",
    });

    await screen.findByTestId("pane-thr-b");

    fireEvent.click(screen.getByTestId("close-thr-b"));

    await waitFor(() => expect(screen.queryByTestId("pane-thr-b")).toBeNull());
    expect(store.get(maximizedPaneIdAtom)).toBeNull();
    expect(document.querySelector('[data-split-pane-id="pane-1"]')).toBeNull();
    expect(screen.getByTestId("pane-thr-a")).toBeTruthy();
  });

  it("suppresses split maximization on compact viewports without discarding it", async () => {
    viewportState.compact = true;

    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
      maximizedPaneId: "pane-1",
    });

    expect(await screen.findByTestId("pane-thr-a")).toBeTruthy();
    expect(screen.queryByTestId("pane-thr-b")).toBeNull();
    expect(screen.queryByTestId("maximize-thr-a")).toBeNull();
    expect(store.get(splitLayoutAtom)?.root.type).toBe("split");
    expect(store.get(maximizedPaneIdAtom)).toBe("pane-1");
  });

  it.each([
    {
      description: "retained on compact",
      compact: true,
      maximizedPaneId: undefined,
      shouldPulse: true,
    },
    {
      description: "hidden by a maximized pane",
      compact: false,
      maximizedPaneId: "pane-1",
      shouldPulse: true,
    },
    {
      description: "visible alongside the current chat",
      compact: false,
      maximizedPaneId: undefined,
      shouldPulse: false,
    },
  ])(
    "uses actual chat visibility when the target is $description",
    async ({ compact, maximizedPaneId, shouldPulse }) => {
      const shell = installNativeShellForTest();

      try {
        viewportState.compact = compact;
        renderSplitArea({
          path: threadPath("thr-a"),
          layout: twoPaneLayout("pane-1"),
          maximizedPaneId,
          chatLinkTo: threadPath("thr-b"),
        });

        await screen.findByTestId("pane-thr-a");
        const openChat = screen.getByRole("link", { name: "Open chat B" });
        fireEvent.click(openChat);
        await waitFor(() => {
          expect(screen.getByTestId("location").textContent).toBe(
            threadPath("thr-b"),
          );
        });

        const expectedMessages = shouldPulse
          ? [{ type: "haptic", kind: "impact-light" }]
          : [];

        expect(shell.messages()).toEqual(expectedMessages);
        fireEvent.click(openChat);
        expect(shell.messages()).toEqual(expectedMessages);
      } finally {
        removeNativeShellForTest();
      }
    },
  );

  it("keeps the divider above pane headers so stacked splits stay resizable", () => {
    renderSplitArea({
      path: "/",
      layout: {
        version: 2,
        root: {
          type: "split",
          dir: "col",
          sizes: [0.5, 0.5],
          children: [
            createPaneNode("pane-1", threadContent("thr-a")),
            createPaneNode("pane-2", newThreadContent),
          ],
        },
        focusedPaneId: "pane-2",
      },
      routeContent: newThreadContent,
    });

    const separator = screen.getByRole("separator");
    const dividerLayer = stackingLayer(separator);

    const lowerHeader = document
      .querySelector<HTMLElement>('[data-split-pane-id="pane-2"]')
      ?.querySelector("header");

    const scrim = document.querySelector<HTMLElement>(
      "[data-pane-focus-scrim]",
    );

    expect(lowerHeader).toBeInstanceOf(HTMLElement);
    expect(scrim).toBeInstanceOf(HTMLElement);

    if (lowerHeader === null || lowerHeader === undefined || scrim === null) {
      return;
    }

    expect(stackingLayer(lowerHeader)).toBeLessThan(dividerLayer);
    expect(stackingLayer(scrim)).toBeLessThan(dividerLayer);
  });

  it("keeps drag updates local and persists the resized pair once on release", () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });

    const separator = screen.getByRole("separator");
    const previous = separator.previousElementSibling;
    const next = separator.nextElementSibling;

    if (!(previous instanceof HTMLElement) || !(next instanceof HTMLElement)) {
      throw new Error("Expected adjacent split flex items");
    }

    const hitTarget = separator.querySelector<HTMLElement>(
      "[data-split-divider-hit-target]",
    );

    if (hitTarget === null) {
      throw new Error("Expected split divider hit target");
    }

    Object.defineProperty(hitTarget, "setPointerCapture", {
      configurable: true,
      value: vi.fn(),
    });
    vi.spyOn(previous, "getBoundingClientRect").mockReturnValue({
      bottom: 300,
      height: 300,
      left: 0,
      right: 400,
      top: 0,
      width: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(next, "getBoundingClientRect").mockReturnValue({
      bottom: 300,
      height: 300,
      left: 406,
      right: 806,
      top: 0,
      width: 400,
      x: 406,
      y: 0,
      toJSON: () => ({}),
    });

    const { row: offscreenRow, measure } = appendTimelineViewport(
      previous,
    ).appendRow("offscreen-row", -500);

    const splitSizes = () => {
      const root = store.get(splitLayoutAtom)?.root;

      if (root?.type !== "split") {
        throw new Error("Expected split layout");
      }

      return root.sizes;
    };

    fireEvent.pointerDown(hitTarget, { clientX: 403, pointerId: 1 });
    fireEvent.pointerMove(hitTarget, { clientX: 564.2, pointerId: 1 });
    expect(measure).toHaveBeenCalledTimes(1);
    expect(splitSizes()).toEqual([0.5, 0.5]);
    expect(offscreenRow.style.contentVisibility).toBe("hidden");
    expect(offscreenRow.style.containIntrinsicBlockSize).toBe("50px");
    expect(Number.parseFloat(previous.style.flexGrow)).toBeCloseTo(0.7, 5);
    expect(Number.parseFloat(next.style.flexGrow)).toBeCloseTo(0.3, 5);

    fireEvent.pointerUp(hitTarget, { clientX: 564.2, pointerId: 1 });

    expect(splitSizes()[0]).toBeCloseTo(0.7, 5);
    expect(splitSizes()[1]).toBeCloseTo(0.3, 5);
    expect(offscreenRow.style.contentVisibility).toBe("");
    expect(offscreenRow.style.containIntrinsicBlockSize).toBe("");
  });

  it("snaps a workspace divider to its equal two-pane boundary and clears its guide", () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });

    const separator = screen.getByRole("separator");
    const previous = separator.previousElementSibling;
    const next = separator.nextElementSibling;

    const hitTarget = separator.querySelector<HTMLElement>(
      "[data-split-divider-hit-target]",
    );

    if (
      hitTarget === null ||
      !(previous instanceof HTMLElement) ||
      !(next instanceof HTMLElement)
    ) {
      throw new Error("Expected adjacent workspace split items");
    }

    const grid = separator.parentElement;

    if (grid === null) throw new Error("Expected a workspace split grid");
    expect(separator.dataset.splitResizeGridBoundary).toBe("1");
    expect(separator.dataset.splitResizeGridCount).toBe("2");
    Object.defineProperties(hitTarget, {
      releasePointerCapture: { configurable: true, value: vi.fn() },
      setPointerCapture: { configurable: true, value: vi.fn() },
    });
    vi.spyOn(previous, "getBoundingClientRect").mockReturnValue({
      bottom: 600,
      height: 600,
      left: 300,
      right: 500,
      top: 0,
      width: 200,
      x: 300,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(next, "getBoundingClientRect").mockReturnValue({
      bottom: 600,
      height: 600,
      left: 501,
      right: 900,
      top: 0,
      width: 399,
      x: 501,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(separator, "getBoundingClientRect").mockReturnValue({
      bottom: 600,
      height: 600,
      left: 500,
      right: 501,
      top: 0,
      width: 1,
      x: 500,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(grid, "getBoundingClientRect").mockReturnValue({
      bottom: 600,
      height: 600,
      left: 100,
      right: 900,
      top: 0,
      width: 800,
      x: 100,
      y: 0,
      toJSON: () => ({}),
    });
    fireEvent.pointerDown(hitTarget, { clientX: 470, pointerId: 31 });
    fireEvent.pointerMove(hitTarget, { clientX: 518, pointerId: 31 });

    expect(Number.parseFloat(previous.style.flexGrow)).toBeCloseTo(
      199.5 / 599,
      5,
    );
    expect(
      document.querySelector<HTMLElement>("[data-split-resize-snap-guide]")
        ?.style.left,
    ).toBe("500px");

    fireEvent.pointerUp(hitTarget, { clientX: 518, pointerId: 31 });

    const root = store.get(splitLayoutAtom)?.root;
    expect(root?.type).toBe("split");

    if (root?.type === "split") {
      expect(root.sizes[0]).toBeCloseTo(199.5 / 599, 5);
      expect(root.sizes[1]).toBeCloseTo(399.5 / 599, 5);
    }

    expect(document.querySelector("[data-split-resize-snap-guide]")).toBeNull();
  });

  it("supports keyboard resizing on workspace separators", () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });

    const separator = screen.getByRole("separator");
    expect(separator.tabIndex).toBe(0);
    expect(separator.getAttribute("aria-valuenow")).toBe("50");

    fireEvent.keyDown(separator, { key: "ArrowRight" });

    const root = store.get(splitLayoutAtom)?.root;
    expect(root?.type).toBe("split");

    if (root?.type === "split") {
      expect(root.sizes[0]).toBeCloseTo(0.53, 2);
      expect(root.sizes[1]).toBeCloseTo(0.47, 2);
    }

    fireEvent.keyDown(separator, { key: "Home" });
    const resetRoot = store.get(splitLayoutAtom)?.root;

    if (resetRoot?.type === "split") {
      expect(resetRoot.sizes[0]).toBeCloseTo(0.5, 2);
      expect(resetRoot.sizes[1]).toBeCloseTo(0.5, 2);
    }
  });

  it("gives a top-to-bottom split a full-width drag target without thickening its seam", () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1", "col"),
    });

    const separator = screen.getByRole("separator");
    expect(separator.getAttribute("aria-orientation")).toBe("horizontal");

    const hitTarget = separator.querySelector<HTMLElement>(
      "[data-split-divider-hit-target]",
    );

    const previous = separator.previousElementSibling;
    const next = separator.nextElementSibling;

    if (
      hitTarget === null ||
      !(previous instanceof HTMLElement) ||
      !(next instanceof HTMLElement)
    ) {
      throw new Error("Expected a divider hit target between split panes");
    }

    Object.defineProperty(hitTarget, "setPointerCapture", {
      configurable: true,
      value: vi.fn(),
    });
    vi.spyOn(previous, "getBoundingClientRect").mockReturnValue({
      bottom: 300,
      height: 300,
      left: 0,
      right: 800,
      top: 0,
      width: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    vi.spyOn(next, "getBoundingClientRect").mockReturnValue({
      bottom: 606,
      height: 300,
      left: 0,
      right: 800,
      top: 306,
      width: 800,
      x: 0,
      y: 306,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(hitTarget, { clientY: 303, pointerId: 1 });
    fireEvent.pointerMove(hitTarget, { clientY: 424.2, pointerId: 1 });

    expect(Number.parseFloat(previous.style.flexGrow)).toBeCloseTo(0.7, 5);
    expect(Number.parseFloat(next.style.flexGrow)).toBeCloseTo(0.3, 5);
    expect(store.get(splitLayoutAtom)?.root).toMatchObject({
      dir: "col",
      sizes: [0.5, 0.5],
    });

    fireEvent.pointerUp(hitTarget, { clientY: 424.2, pointerId: 1 });

    const resizedRoot = store.get(splitLayoutAtom)?.root;
    expect(resizedRoot).toMatchObject({ dir: "col" });

    if (resizedRoot?.type !== "split") {
      throw new Error("Expected resized split layout");
    }

    expect(resizedRoot.sizes[0]).toBeCloseTo(0.7, 5);
    expect(resizedRoot.sizes[1]).toBeCloseTo(0.3, 5);
  });

  it("hosts each pane's panel inside that pane across focus changes", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });

    const paneA = splitPaneElement("pane-1");
    const paneB = splitPaneElement("pane-2");

    expect(within(paneA).getByTestId("inline-panel-thr-a")).toBeTruthy();
    expect(screen.queryByTestId("inline-panel-thr-b")).toBeNull();
    expect(
      document.querySelector(
        '[data-split-resize-grid-root=""] [data-panel-group]',
      ),
    ).toBeNull();
    await waitFor(() => expect(store.get(windowRightPanelOpenAtom)).toBe(true));

    fireEvent.pointerDown(screen.getByTestId("pane-thr-b"));
    await waitFor(() =>
      expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-2"),
    );
    expect(within(paneA).getByTestId("inline-panel-thr-a")).toBeTruthy();
    expect(within(paneB).queryByTestId("inline-panel-thr-a")).toBeNull();
    await waitFor(() =>
      expect(store.get(windowRightPanelOpenAtom)).toBe(false),
    );

    fireEvent.click(
      within(paneA).getByRole("button", { name: "Hide right panel" }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("inline-panel-thr-a")).toBeNull(),
    );

    fireEvent.pointerDown(screen.getByTestId("pane-thr-a"));
    await waitFor(() =>
      expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1"),
    );
    expect(store.get(windowRightPanelOpenAtom)).toBe(false);
  });

  it("restores the focused pane's own panel from history", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
    });

    await screen.findByTestId("pane-thr-b");
    expect(screen.queryByTestId("inline-panel-thr-b")).toBeNull();

    const locationKey =
      screen.getByTestId("location").dataset.locationKey ?? "";

    act(() => {
      store.set(pendingRightPanelRestoreAtom, { locationKey, isOpen: true });
    });

    await waitFor(() =>
      expect(
        within(splitPaneElement("pane-2")).getByTestId("inline-panel-thr-b"),
      ).toBeTruthy(),
    );
    expect(store.get(pendingRightPanelRestoreAtom)).toBeNull();
    expect(store.get(windowRightPanelOpenAtom)).toBe(true);
    expect(
      within(splitPaneElement("pane-1")).getByTestId("inline-panel-thr-a"),
    ).toBeTruthy();
  });

  it("opens an unfocused new-chat pane's own panel from its header toggle", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: composerSplitLayout(),
    });

    await waitFor(() =>
      expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1"),
    );
    const composerPane = splitPaneElement("pane-2");

    const showPanel = await within(composerPane).findByRole("button", {
      name: "Show right panel",
    });

    expect(showPanel.hasAttribute("disabled")).toBe(false);
    fireEvent.click(showPanel);

    const panel = await within(composerPane).findByTestId(
      "inline-new-thread-panel",
    );

    expect(
      within(panel)
        .getByRole("button", { name: "Hide right panel" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    expect(
      within(composerPane).queryByRole("button", { name: "Show right panel" }),
    ).toBeNull();
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1");
    expect(
      within(splitPaneElement("pane-1")).getByTestId("inline-panel-thr-a"),
    ).toBeTruthy();
  });

  it("gives an unfocused plugin pane its own panel toggle and inline panel", async () => {
    const layout = pluginSplitLayout();
    layout.focusedPaneId = "pane-1";
    renderSplitArea({
      path: threadPath("thr-a"),
      layout,
      routeAwareContent: true,
    });

    const pluginPane = splitPaneElement("pane-2");

    const showPanel = await within(pluginPane).findByRole("button", {
      name: "Show right panel",
    });

    expect(
      pluginPane.querySelector('button[aria-label="Pane menu"]'),
    ).not.toBeNull();
    expect(
      pluginPane.querySelector('button[aria-label*="Maximize pane"]'),
    ).toBeNull();
    expect(screen.queryByText("This pane has no right panel.")).toBeNull();

    fireEvent.click(showPanel);

    const pluginPanel = await within(pluginPane).findByTestId(
      "inline-plugin-app-panel",
    );

    expect(
      within(pluginPane).queryByRole("button", { name: "Show right panel" }),
    ).toBeNull();
    expect(
      within(splitPaneElement("pane-1")).getByTestId("inline-panel-thr-a"),
    ).toBeTruthy();

    fireEvent.click(
      within(pluginPanel).getByRole("button", { name: "Hide right panel" }),
    );
    expect(
      await within(pluginPane).findByRole("button", {
        name: "Show right panel",
      }),
    ).toBeTruthy();
    expect(
      within(splitPaneElement("pane-1")).getByTestId("inline-panel-thr-a"),
    ).toBeTruthy();
  });

  it("keeps each pane's open panel when focus moves from a plugin page to a thread", async () => {
    const layout = pluginSplitLayout();
    layout.focusedPaneId = "pane-2";

    const store = renderSplitArea({
      path: "/plugins/docs/docs",
      layout,
      routeAwareContent: true,
    });

    const pluginPane = splitPaneElement("pane-2");
    fireEvent.click(
      await within(pluginPane).findByRole("button", {
        name: "Show right panel",
      }),
    );
    await within(pluginPane).findByTestId("inline-plugin-app-panel");
    await waitFor(() => expect(store.get(windowRightPanelOpenAtom)).toBe(true));

    fireEvent.pointerDown(screen.getByTestId("pane-thr-a"));
    await waitFor(() =>
      expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1"),
    );
    expect(
      within(splitPaneElement("pane-1")).getByTestId("inline-panel-thr-a"),
    ).toBeTruthy();
    expect(within(pluginPane).getByTestId("inline-plugin-app-panel")).toBe(
      screen.getByTestId("inline-plugin-app-panel"),
    );
  });

  it("shows a pane's header toggle only while its own panel is closed", async () => {
    const layout = pluginSplitLayout();
    layout.focusedPaneId = "pane-2";
    renderSplitArea({
      path: "/plugins/docs/docs",
      layout,
      routeAwareContent: true,
    });

    const pluginPane = splitPaneElement("pane-2");

    const close = await within(pluginPane).findByRole("button", {
      name: "Close pane",
    });

    const showPanel = within(pluginPane).getByRole("button", {
      name: "Show right panel",
    });

    expect(
      close.compareDocumentPosition(showPanel) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);

    fireEvent.click(showPanel);
    await waitFor(() =>
      expect(
        within(pluginPane).queryByRole("button", { name: "Show right panel" }),
      ).toBeNull(),
    );
    expect(
      within(
        within(pluginPane).getByTestId("inline-plugin-app-panel"),
      ).getByRole("button", { name: "Hide right panel" }),
    ).toBeTruthy();
  });

  it("preserves plugin-owned right panels with and without a plugin split", async () => {
    setPluginSlotRegistrations(
      "test-plugin",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "automations",
            title: "Automations",
            icon: "Clock",
            path: "automations",
            component: () => <div>Automations content</div>,
          },
        ],
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );
    setPluginSlotRegistrations(
      "docs",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "docs",
            title: "Docs",
            icon: "FileText",
            path: "docs",
            component: () => <div>Docs content with notes sidebar</div>,
            headerContent: () => (
              <button type="button">Collapse notes sidebar</button>
            ),
          },
        ],
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );

    renderSplitArea({
      path: "/plugins/docs/docs",
      layout: twoPluginSplitLayout(),
      routeContent: docsContent,
    });

    expect(await screen.findByText("Automations content")).toBeTruthy();

    const docsPanelContent = screen.getByText(
      "Docs content with notes sidebar",
    );

    expect(docsPanelContent).toBeTruthy();
    expect(
      screen
        .getAllByTestId("plugin-browser-host")
        .every((host) => host.dataset.flushPageInsets === "false"),
    ).toBe(true);
    expect(docsPanelContent.closest(".isolate")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Collapse notes sidebar" }),
    ).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Pane menu" })).toHaveLength(
      2,
    );

    for (const paneId of ["pane-automations", "pane-docs"]) {
      expect(
        within(splitPaneElement(paneId)).getByRole("button", {
          name: "Show right panel",
        }),
      ).toBeTruthy();
    }

    fireEvent.click(screen.getAllByRole("button", { name: "Close pane" })[0]!);

    await waitFor(() =>
      expect(screen.queryByText("Automations content")).toBeNull(),
    );
    expect(
      screen.getByText("Docs content with notes sidebar").closest(".isolate"),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: "Collapse notes sidebar" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Close pane" })).toBeNull();
    expect(screen.getByRole("button", { name: "Pane menu" })).toBeTruthy();
    const remainingHost = screen.getByTestId("plugin-browser-host");
    expect(remainingHost.dataset.flushPageInsets).toBe("true");

    act(() => {
      commandHandlers.get("pane.tab.close")?.();
    });
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe("/"),
    );
  });

  it("mounts both panes with independent, threadId-keyed drafts", async () => {
    renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
    });

    expect(await screen.findByTestId("pane-thr-a")).toBeTruthy();
    expect(screen.getByTestId("pane-thr-b")).toBeTruthy();

    fireEvent.change(screen.getByTestId("draft-thr-a"), {
      target: { value: "note for A" },
    });

    expect(
      (screen.getByTestId("draft-thr-a") as HTMLTextAreaElement).value,
    ).toBe("note for A");
    expect(
      (screen.getByTestId("draft-thr-b") as HTMLTextAreaElement).value,
    ).toBe("");
  });

  it("replaces the focused pane's content on external navigation without dismantling the layout", async () => {
    renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
      externalTo: threadPath("thr-c"),
    });
    await screen.findByTestId("pane-thr-b");

    expect(
      screen
        .getAllByTestId(/^pane-thr-/)
        .filter(
          (pane) => pane.getAttribute("data-window-top-left-owner") === "true",
        ),
    ).toEqual([screen.getByTestId("pane-thr-a")]);

    fireEvent.click(screen.getByTestId("external-nav"));

    expect(await screen.findByTestId("pane-thr-c")).toBeTruthy();
    expect(screen.getByTestId("pane-thr-a")).toBeTruthy();
    expect(screen.queryByTestId("pane-thr-b")).toBeNull();
    expect(
      screen
        .getAllByTestId(/^pane-thr-/)
        .filter(
          (pane) => pane.getAttribute("data-window-top-left-owner") === "true",
        ),
    ).toEqual([screen.getByTestId("pane-thr-a")]);
  });

  it("opens a created thread in the focused composer pane", async () => {
    const store = renderSplitArea({
      path: "/",
      routeAwareContent: true,
      layout: composerSplitLayout(),
    });

    const composerPane = await findComposerPane();

    act(() => composerPane.navigateInPane(createdThread));

    expect(await screen.findByTestId("pane-thr-c")).toBeTruthy();
    expect(screen.getByTestId("pane-thr-a")).toBeTruthy();
    expect(screen.queryByTestId("root-compose-view")).toBeNull();
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-2");
    expect(screen.getByTestId("location").textContent).toBe(
      threadPath("thr-c"),
    );
  });

  it("replaces the composer's history entry when a created thread opens with replace", async () => {
    renderSplitArea({
      path: "/",
      previousPaths: [threadPath("thr-a")],
      routeAwareContent: true,
      layout: composerSplitLayout(),
    });

    const composerPane = await findComposerPane();

    act(() => composerPane.navigateInPane(createdThread, { replace: true }));

    expect(await screen.findByTestId("pane-thr-c")).toBeTruthy();
    expect(screen.getByTestId("location").textContent).toBe(
      threadPath("thr-c"),
    );

    fireEvent.click(screen.getByTestId("history-back"));

    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-a"),
      );
    });
  });

  it("opens a thread that a pane hands off once while mounting, before any layout is stored", async () => {
    renderSplitArea({ path: threadPath("thr-handoff") });

    expect(await screen.findByTestId("pane-thr-c")).toBeTruthy();
    expect(screen.queryByTestId("pane-thr-handoff")).toBeNull();
    expect(screen.getByTestId("location").textContent).toBe(
      threadPath("thr-c"),
    );
  });

  it("opens a created thread from a compact composer while the stored layout lags the route", async () => {
    viewportState.compact = true;

    const store = renderSplitArea({
      path: "/",
      routeAwareContent: true,
      layout: composerSplitLayout(),
    });

    await findComposerPane();
    act(() => store.set(splitLayoutAtom, twoPaneLayout("pane-1")));
    const composerPane = await findComposerPane();

    act(() => composerPane.navigateInPane(createdThread, { replace: true }));

    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-c"),
      );
    });
  });

  it("replaces the originating composer pane without taking focus after focus moves", async () => {
    const store = renderSplitArea({
      path: "/",
      routeAwareContent: true,
      layout: composerSplitLayout(),
    });

    const composerPane = await findComposerPane();
    fireEvent.pointerDown(await screen.findByTestId("pane-thr-a"));
    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-a"),
      );
    });

    act(() => composerPane.navigateInPane(createdThread));

    expect(await screen.findByTestId("pane-thr-c")).toBeTruthy();
    expect(screen.getByTestId("pane-thr-a")).toBeTruthy();
    expect(screen.queryByTestId("root-compose-view")).toBeNull();
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1");
    expect(screen.getByTestId("location").textContent).toBe(
      threadPath("thr-a"),
    );
  });

  it("drops a created thread whose originating composer pane has closed", async () => {
    const store = renderSplitArea({
      path: "/",
      routeAwareContent: true,
      layout: composerSplitLayout(),
    });

    const composerPane = await findComposerPane();
    fireEvent.pointerDown(await screen.findByTestId("pane-thr-a"));
    act(() => {
      store.set(splitLayoutAtom, {
        version: 2,
        root: createPaneNode("pane-1", threadContent("thr-a")),
        focusedPaneId: "pane-1",
      });
    });
    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-a"),
      );
    });

    act(() => composerPane.navigateInPane(createdThread));

    expect(store.get(splitLayoutAtom)).toEqual({
      version: 2,
      root: createPaneNode("pane-1", threadContent("thr-a")),
      focusedPaneId: "pane-1",
    });
    expect(screen.getByTestId("location").textContent).toBe(
      threadPath("thr-a"),
    );
  });

  it.each([
    ["split", false],
    ["compact", true],
  ] as const)(
    "drops a created thread whose %s composer pane now shows another thread",
    async (_layoutMode, compact) => {
      viewportState.compact = compact;

      const store = renderSplitArea({
        path: "/",
        routeAwareContent: true,
        externalTo: threadPath("thr-b"),
        layout: composerSplitLayout(),
      });

      const composerPane = await findComposerPane();

      fireEvent.click(screen.getByTestId("external-nav"));
      await waitFor(() => {
        expect(screen.queryByTestId("root-compose-view")).toBeNull();
      });
      const layoutBefore = store.get(splitLayoutAtom);

      act(() => composerPane.navigateInPane(createdThread));

      expect(store.get(splitLayoutAtom)).toBe(layoutBefore);
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-b"),
      );
    },
  );

  it("opens a created thread from a compact composer that is still on screen", async () => {
    viewportState.compact = true;

    const store = renderSplitArea({
      path: "/",
      routeAwareContent: true,
      layout: composerSplitLayout(),
    });

    const composerPane = await findComposerPane();

    act(() => composerPane.navigateInPane(createdThread));

    await waitFor(() => {
      expect(screen.queryByTestId("root-compose-view")).toBeNull();
    });
    expect(screen.getByTestId("location").textContent).toBe(
      threadPath("thr-c"),
    );
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-2");
  });

  it("keeps a compact viewer on the thread they opened from another pane", async () => {
    viewportState.compact = true;

    const store = renderSplitArea({
      path: "/",
      routeAwareContent: true,
      externalTo: threadPath("thr-a"),
      layout: composerSplitLayout(),
    });

    const composerPane = await findComposerPane();

    fireEvent.click(screen.getByTestId("external-nav"));
    await waitFor(() => {
      expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1");
    });

    act(() => composerPane.navigateInPane(createdThread));

    expect(screen.getByTestId("location").textContent).toBe(
      threadPath("thr-a"),
    );
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1");
    expect(paneContents(store.get(splitLayoutAtom))).toEqual([
      threadContent("thr-a"),
      threadContent("thr-c"),
    ]);
  });

  it("does not navigate after the workspace has been left", async () => {
    const store = renderSplitArea({
      path: "/",
      routeAwareContent: true,
      leavableWorkspace: true,
      layout: composerSplitLayout(),
    });

    const composerPane = await findComposerPane();

    fireEvent.click(screen.getByTestId("leave-workspace"));
    expect(screen.queryByTestId("root-compose-view")).toBeNull();

    act(() => composerPane.navigateInPane(createdThread));

    expect(screen.getByTestId("location").textContent).toBe("/");
    expect(paneContents(store.get(splitLayoutAtom))).toEqual([
      threadContent("thr-a"),
      threadContent("thr-c"),
    ]);
  });

  it("navigates a focused thread pane to another thread in place", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });

    await screen.findByTestId("pane-thr-a");
    await act(async () => {});
    const threadPane = paneContextRenders.get("thr-a")?.at(-1);

    if (threadPane === undefined || threadPane === null) {
      throw new Error("Expected pane context for thr-a");
    }

    act(() => threadPane.navigateInPane(createdThread));

    expect(await screen.findByTestId("pane-thr-c")).toBeTruthy();
    expect(screen.queryByTestId("pane-thr-a")).toBeNull();
    expect(screen.getByTestId("pane-thr-b")).toBeTruthy();
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1");
    expect(screen.getByTestId("location").textContent).toBe(
      threadPath("thr-c"),
    );
  });

  it("focuses an already-open pane instead of duplicating on external navigation", async () => {
    renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
      externalTo: threadPath("thr-a"),
    });
    await screen.findByTestId("pane-thr-b");

    fireEvent.click(screen.getByTestId("external-nav"));

    await waitFor(() => {
      expect(screen.getByTestId("pane-thr-a").dataset.focused).toBe("true");
    });
    expect(screen.getByTestId("pane-thr-b").dataset.focused).toBe("false");
    expect(screen.queryAllByTestId(/^pane-/)).toHaveLength(2);
  });

  it("focuses the pane keyboard focus moves into, but not one hidden by maximize", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });

    const draftB = await screen.findByTestId("draft-thr-b");

    act(() => draftB.focus());
    await waitFor(() => {
      expect(screen.getByTestId("pane-thr-b").dataset.focused).toBe("true");
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-b"),
      );
    });
    expect(screen.getByTestId("pane-thr-a").dataset.focused).toBe("false");

    act(() => screen.getByTestId("draft-thr-a").focus());
    fireEvent.click(screen.getByTestId("maximize-thr-a"));
    expect(store.get(maximizedPaneIdAtom)).toBe("pane-1");

    act(() => draftB.focus());
    expect(store.get(maximizedPaneIdAtom)).toBe("pane-1");
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-1");
  });

  it("leaves uninvolved panes unrendered and pane callbacks stable when focus moves in a four-pane split", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: fourPaneThreadLayout(),
    });

    for (const suffix of ["a", "b", "c", "d"]) {
      expect(await screen.findByTestId(`pane-thr-${suffix}`)).toBeTruthy();
    }

    await act(async () => {});

    const latestPane = (threadId: string) => {
      const pane = paneContextRenders.get(threadId)?.at(-1);

      if (pane === undefined || pane === null) {
        throw new Error(`Expected pane context for ${threadId}`);
      }

      return pane;
    };

    const threadIds = ["thr-a", "thr-b", "thr-c", "thr-d"];

    const before = new Map(
      threadIds.map((threadId) => [threadId, latestPane(threadId)]),
    );

    const rendersBefore = new Map(
      threadIds.map((threadId) => [
        threadId,
        paneContextRenders.get(threadId)?.length ?? 0,
      ]),
    );

    fireEvent.pointerDown(screen.getByTestId("pane-thr-b"));
    await waitFor(() => {
      expect(screen.getByTestId("pane-thr-b").dataset.focused).toBe("true");
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-b"),
      );
    });
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-2");
    expect(screen.getByTestId("pane-thr-a").dataset.focused).toBe("false");

    for (const threadId of ["thr-c", "thr-d"]) {
      expect(paneContextRenders.get(threadId)?.length).toBe(
        rendersBefore.get(threadId),
      );
      expect(latestPane(threadId)).toBe(before.get(threadId));
    }

    for (const threadId of threadIds) {
      const previous = before.get(threadId);
      const next = latestPane(threadId);
      expect(next.onRequestClose).toBe(previous?.onRequestClose);
      expect(next.onToggleMaximize).toBe(previous?.onToggleMaximize);
      expect(next.onMoveToSide).toBe(previous?.onMoveToSide);
      expect(next.navigateInPane).toBe(previous?.navigateInPane);
      expect(next.beginPaneDrag).toBe(previous?.beginPaneDrag);
      expect(next.reportRightPanel).toBe(previous?.reportRightPanel);
    }
  });

  it("moves maximization to the newly focused pane in a four-pane split", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: fourPaneThreadLayout(),
    });

    await screen.findByTestId("pane-thr-d");

    const latestPane = (threadId: string) =>
      paneContextRenders.get(threadId)?.at(-1) ?? null;

    fireEvent.click(screen.getByTestId("maximize-thr-a"));
    await waitFor(() => expect(latestPane("thr-a")?.isMaximized).toBe(true));
    expect(store.get(maximizedPaneIdAtom)).toBe("pane-1");

    act(() => {
      expect(commandHandlers.get("pane.focus.next")?.()).toBe(true);
    });
    await waitFor(() => {
      expect(latestPane("thr-b")?.isMaximized).toBe(true);
      expect(latestPane("thr-b")?.isFocused).toBe(true);
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-b"),
      );
    });
    expect(latestPane("thr-a")?.isMaximized).toBe(false);
    expect(store.get(maximizedPaneIdAtom)).toBe("pane-2");
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-2");
  });

  it.each([
    ["pane.focus.right", "row"],
    ["pane.focus.down", "col"],
    ["pane.focus.next", "row"],
    ["pane.focus.previous", "row"],
    ["pane.focus.2", "row"],
  ] as const)(
    "%s transfers typing focus without changing drafts or selection",
    async (command, dir) => {
      renderSplitArea({
        path: threadPath("thr-a"),
        layout: twoPaneLayout("pane-1", dir),
      });
      const source = await screen.findByTestId("draft-thr-a");

      const destination = screen.getByTestId(
        "draft-thr-b",
      ) as HTMLTextAreaElement;

      fireEvent.change(destination, { target: { value: "destination draft" } });
      destination.setSelectionRange(3, 7);
      source.focus();
      act(() => {
        expect(commandHandlers.get(command)?.()).toBe(true);
      });
      await waitFor(() => expect(document.activeElement).toBe(destination));
      expect(destination.value).toBe("destination draft");
      expect([destination.selectionStart, destination.selectionEnd]).toEqual([
        3, 7,
      ]);
      fireEvent.pointerDown(source);
      await waitFor(() =>
        expect(screen.getByTestId("pane-thr-a").dataset.focused).toBe("true"),
      );
      expect(document.activeElement).toBe(destination);
    },
  );

  it("focuses the same numbered pane and transfers focus when maximized", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });

    const source = await screen.findByTestId("draft-thr-a");
    const target = screen.getByTestId("draft-thr-b");
    screen.getByTestId("close-thr-a").focus();
    act(() => {
      commandHandlers.get("pane.focus.1")?.();
    });
    await waitFor(() => expect(document.activeElement).toBe(source));
    act(() => {
      store.set(maximizedPaneIdAtom, "pane-1");
    });
    act(() => {
      commandHandlers.get("pane.focus.right")?.();
    });
    await waitFor(() => expect(document.activeElement).toBe(target));
    expect(
      target.closest("[data-split-pane-id]")?.getAttribute("aria-hidden"),
    ).toBeNull();
    act(() => {
      commandHandlers.get("pane.focus.left")?.();
    });
    await waitFor(() => expect(document.activeElement).toBe(source));
  });

  it.each([false, true])(
    "handles a late composer and cancels pending focus on pointer activity: %s",
    async (cancel) => {
      renderSplitArea({
        path: threadPath("thr-a"),
        layout: twoPaneLayout("pane-1"),
      });
      const source = await screen.findByTestId("draft-thr-a");
      const target = screen.getByTestId("draft-thr-b") as HTMLTextAreaElement;
      target.disabled = true;
      source.focus();
      act(() => {
        commandHandlers.get("pane.focus.next")?.();
      });
      const root = target.closest("[data-split-pane-id]");
      await waitFor(() => expect(document.activeElement).toBe(root));

      if (cancel) fireEvent.pointerDown(root!);
      target.disabled = false;

      if (cancel) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 30));
        });
        expect(document.activeElement).toBe(root);
      } else {
        await waitFor(() => expect(document.activeElement).toBe(target));
      }
    },
  );

  it("focuses plugin content controls instead of pane chrome", async () => {
    setPluginSlotRegistrations(
      "docs",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "docs",
            title: "Docs",
            icon: "FileText",
            path: "docs",
            component: () => <input aria-label="Search docs" />,
          },
        ],
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );
    const layout = pluginSplitLayout();
    layout.focusedPaneId = "pane-1";
    renderSplitArea({
      path: threadPath("thr-a"),
      layout,
      routeAwareContent: true,
    });
    (await screen.findByTestId("draft-thr-a")).focus();
    act(() => {
      commandHandlers.get("pane.focus.next")?.();
    });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("textbox", { name: "Search docs" }),
      ),
    );
  });

  it("restores eight successive default-right opens, then focuses and closes with valid URL state", async () => {
    window.localStorage.setItem(
      SPLIT_LAYOUT_STORAGE_KEY,
      serializeSplitLayout(eightPaneThreadLayout()),
    );

    const store = renderSplitArea({ path: threadPath("thr-h") });

    for (const suffix of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
      expect(await screen.findByTestId(`pane-thr-${suffix}`)).toBeTruthy();
    }

    expect(document.querySelectorAll("[data-split-pane-id]")).toHaveLength(8);
    expect(screen.getByTestId("pane-thr-h").dataset.focused).toBe("true");

    fireEvent.pointerDown(screen.getByTestId("pane-thr-f"));
    await waitFor(() => {
      expect(screen.getByTestId("pane-thr-f").dataset.focused).toBe("true");
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-f"),
      );
    });

    fireEvent.click(screen.getByTestId("close-thr-f"));
    await waitFor(() => {
      expect(screen.queryByTestId("pane-thr-f")).toBeNull();
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-g"),
      );
    });
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-7");
    expect(document.querySelectorAll("[data-split-pane-id]")).toHaveLength(7);
  });

  it("carves a plugin pane drag handle out of the macOS window-drag region", async () => {
    const desktopInfo: OmnyoDesktopInfo = {
      lastCheckedAt: null,
      latestVersion: null,
      pendingVersion: null,
      platform: "macos",
      updateAvailable: false,
      updateDownloaded: false,
      version: "0.0.0-test",
    };

    window.omnyoDesktop = createOmnyoDesktopApi(desktopInfo);
    setPluginSlotRegistrations(
      "docs",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "docs",
            title: "Docs",
            icon: "FileText",
            path: "docs",
            component: () => <div>Docs panel</div>,
          },
        ],
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );

    renderSplitArea({
      path: "/plugins/docs/docs",
      layout: pluginSplitLayout(),
      routeContent: docsContent,
    });

    const title = await screen.findByText("Docs");
    const dragHandle = title.parentElement?.parentElement;
    expect(dragHandle?.className).toContain("[app-region:no-drag]");
    expect(dragHandle?.className).toContain("[-webkit-app-region:no-drag]");
  });

  it("makes only top-row split headers desktop window-drag regions", async () => {
    const desktopInfo: OmnyoDesktopInfo = {
      lastCheckedAt: null,
      latestVersion: null,
      pendingVersion: null,
      platform: "macos",
      updateAvailable: false,
      updateDownloaded: false,
      version: "0.0.0-test",
    };

    window.omnyoDesktop = createOmnyoDesktopApi(desktopInfo);
    setPluginSlotRegistrations(
      "test-plugin",
      makePluginRegistrationSet({
        navPanels: ["top-left", "bottom-left", "top-right", "bottom-right"].map(
          (path) => ({
            id: path,
            title: path,
            icon: "FileText",
            path,
            component: () => <div>{path} panel</div>,
          }),
        ),
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );

    renderSplitArea({
      path: "/plugins/test-plugin/bottom-right",
      layout: fourPanePluginLayout(),
      routeContent: pluginContent("bottom-right"),
    });

    for (const path of ["top-left", "top-right"]) {
      const header = (await screen.findByText(path)).closest("header");
      expect(header?.className).toContain("[app-region:drag]");
      expect(header?.className).toContain("[-webkit-app-region:drag]");
    }

    for (const path of ["bottom-left", "bottom-right"]) {
      const header = (await screen.findByText(path)).closest("header");
      expect(header?.className).not.toContain("[app-region:drag]");
      expect(header?.className).not.toContain("[-webkit-app-region:drag]");
    }
  });

  it("reserves collapsed window-left chrome only for the structural top-left plugin pane", async () => {
    const desktopInfo: OmnyoDesktopInfo = {
      lastCheckedAt: null,
      latestVersion: null,
      pendingVersion: null,
      platform: "macos",
      updateAvailable: false,
      updateDownloaded: false,
      version: "0.0.0-test",
    };

    window.omnyoDesktop = createOmnyoDesktopApi(desktopInfo);
    sidebarState.showing = false;
    setPluginSlotRegistrations(
      "test-plugin",
      makePluginRegistrationSet({
        navPanels: ["top-left", "bottom-left", "top-right", "bottom-right"].map(
          (path) => ({
            id: path,
            title: path,
            icon: "FileText",
            path,
            component: () => <div>{path} panel</div>,
          }),
        ),
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );

    renderSplitArea({
      path: "/plugins/test-plugin/bottom-right",
      layout: fourPanePluginLayout(),
      routeContent: pluginContent("bottom-right"),
    });

    const contentRow = async (path: string) =>
      (await screen.findByText(path))
        .closest("header")
        ?.querySelector('[data-testid="app-page-header-content-row"]');

    expect((await contentRow("top-left"))?.className).toContain("pl-[104px]");

    for (const path of ["top-right", "bottom-left", "bottom-right"]) {
      expect((await contentRow(path))?.className).not.toContain("pl-[104px]");
    }

    expect(screen.getAllByRole("button", { name: "Close pane" })).toHaveLength(
      4,
    );
  });

  it("assigns exactly one top-left owner through eight-pane structural changes", async () => {
    for (const threadId of [
      "thr-c",
      "thr-d",
      "thr-e",
      "thr-f",
      "thr-g",
      "thr-h",
    ]) {
      threadStore.set(threadId, { archivedAt: null, deletedAt: null });
    }

    const initialLayout = eightPaneThreadLayout();

    const store = renderSplitArea({
      path: threadPath("thr-h"),
      layout: initialLayout,
    });

    await screen.findByTestId("pane-thr-h");

    const owners = () =>
      screen
        .getAllByTestId(/^pane-thr-/)
        .filter(
          (pane) => pane.getAttribute("data-window-top-left-owner") === "true",
        );

    expect(owners()).toHaveLength(1);
    expect(owners()[0]?.getAttribute("data-testid")).toBe("pane-thr-a");

    const moved = movePane(initialLayout, "pane-8", "pane-1", "left");
    store.set(splitLayoutAtom, moved);
    await waitFor(() => expect(owners()).toHaveLength(1));
    expect(owners()[0]?.getAttribute("data-testid")).toBe("pane-thr-h");

    fireEvent.click(screen.getByTestId("close-thr-h"));
    await waitFor(() => expect(screen.queryByTestId("pane-thr-h")).toBeNull());
    expect(owners()).toHaveLength(1);
    expect(owners()[0]?.getAttribute("data-testid")).toBe("pane-thr-a");
  });

  it("places plugin header actions before the pane close button", async () => {
    setPluginSlotRegistrations(
      "docs",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "docs",
            title: "Docs",
            icon: "FileText",
            path: "docs",
            component: () => <div>Docs panel</div>,
            headerContent: () => (
              <button type="button">Toggle docs sidebar</button>
            ),
          },
        ],
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );

    renderSplitArea({
      path: "/plugins/docs/docs",
      layout: pluginSplitLayout(),
      routeContent: docsContent,
    });

    const toggle = await screen.findByRole("button", {
      name: "Toggle docs sidebar",
    });

    const close = screen.getByRole("button", { name: "Close pane" });
    const closeIcon = close.querySelector('[data-icon="ClosePluginPane"]');
    expect(closeIcon).not.toBeNull();
    expect(closeIcon?.querySelectorAll("path")).toHaveLength(1);
    expect(closeIcon?.querySelector("path")?.getAttribute("d")).toContain(
      "M18 6L6.00081 17.9992",
    );
    expect(
      toggle.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  describe("under the window title bar", () => {
    const createdTitleBarSlots: HTMLElement[] = [];

    afterEach(() => {
      for (const slot of createdTitleBarSlots.splice(0)) slot.remove();
    });

    function registerDocsPanelWithHeaderContent(
      HeaderContent: () => ReactNode,
    ) {
      setPluginSlotRegistrations(
        "docs",
        makePluginRegistrationSet({
          navPanels: [
            {
              id: "docs",
              title: "Docs",
              icon: "FileText",
              path: "docs",
              component: () => <div>Docs panel</div>,
              headerContent: HeaderContent,
            },
          ],
        }),
      );
    }

    function createTitleBarSlots() {
      const pageTitle = document.createElement("div");
      const pageActions = document.createElement("div");
      document.body.append(pageTitle, pageActions);
      createdTitleBarSlots.push(pageTitle, pageActions);

      return {
        pageTitle,
        pageActions,
        slots: { pageTitle, pageActions, companionToolbar: null },
      };
    }

    it("keeps a single-pane plugin header and its existing close action inside the card", async () => {
      sidebarState.framed = true;
      registerDocsPanelWithHeaderContent(() => (
        <button type="button">Toggle docs sidebar</button>
      ));
      const { pageTitle, pageActions, slots } = createTitleBarSlots();

      renderSplitArea({
        path: "/plugins/docs/docs",
        routeContent: docsContent,
        titleBarSlots: slots,
      });

      expect(await screen.findByText("Docs panel")).toBeTruthy();
      await waitFor(() => expect(screen.getByText("Docs")).toBeTruthy());
      expect(pageTitle.childElementCount).toBe(0);

      const toggle = screen.getByRole("button", {
        name: "Toggle docs sidebar",
      });

      expect(toggle.closest("[data-app-page-header]")).not.toBeNull();
      expect(pageActions.childElementCount).toBe(0);
      expect(toggle.closest('[data-omnyo-plugin="docs"]')).not.toBeNull();
      expect(
        pageActions.querySelector("[data-plugin-right-panel-toggle-portal]"),
      ).toBeNull();
      expect(document.querySelector("[data-app-page-header]")).not.toBeNull();
      expect(screen.getByRole("button", { name: "Pane menu" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Split right" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Close pane" })).toBeNull();
    });

    it("leaves the title bar actions empty for a plugin page without headerContent", async () => {
      sidebarState.framed = true;
      registerDocsPanel();
      const { pageTitle, pageActions, slots } = createTitleBarSlots();

      renderSplitArea({
        path: "/plugins/docs/docs",
        routeContent: docsContent,
        titleBarSlots: slots,
      });

      await waitFor(() => expect(screen.getByText("Docs")).toBeTruthy());
      expect(pageTitle.childElementCount).toBe(0);
      expect(pageActions.childElementCount).toBe(0);
    });

    it("keeps each split plugin pane's own header and leaves the title bar empty", async () => {
      sidebarState.framed = true;
      registerDocsPanelWithHeaderContent(() => (
        <button type="button">Toggle docs sidebar</button>
      ));
      const { pageTitle, pageActions, slots } = createTitleBarSlots();

      renderSplitArea({
        path: "/plugins/docs/docs",
        layout: pluginSplitLayout(),
        routeContent: docsContent,
        titleBarSlots: slots,
      });

      const toggle = await screen.findByRole("button", {
        name: "Toggle docs sidebar",
      });

      const close = screen.getByRole("button", { name: "Close pane" });
      expect(
        toggle.compareDocumentPosition(close) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).not.toBe(0);
      expect(toggle.closest("[data-app-page-header]")).not.toBeNull();
      expect(pageTitle.childElementCount).toBe(0);
      expect(pageActions.childElementCount).toBe(0);
    });

    it("keeps the in-card header when no title bar hosts the page chrome", async () => {
      sidebarState.framed = true;
      registerDocsPanelWithHeaderContent(() => (
        <button type="button">Toggle docs sidebar</button>
      ));

      renderSplitArea({
        path: "/plugins/docs/docs",
        routeContent: docsContent,
      });

      const toggle = await screen.findByRole("button", {
        name: "Toggle docs sidebar",
      });

      const header = toggle.closest<HTMLElement>("[data-app-page-header]");
      expect(header).not.toBeNull();
      expect(within(header!).getByText("Docs")).toBeTruthy();
      expect(
        within(header!).getByRole("button", { name: "Pane menu" }),
      ).toBeTruthy();
      expect(
        within(header!).queryByRole("button", { name: "Close pane" }),
      ).toBeNull();
    });

    it("hides a crashing headerContent while the title stays inside the card", async () => {
      sidebarState.framed = true;
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.spyOn(console, "error").mockImplementation(() => {});
      registerDocsPanelWithHeaderContent(() => {
        throw new Error("header exploded");
      });
      const { pageTitle, slots } = createTitleBarSlots();

      renderSplitArea({
        path: "/plugins/docs/docs",
        routeContent: docsContent,
        titleBarSlots: slots,
      });

      expect(await screen.findByText("Docs panel")).toBeTruthy();
      await waitFor(() => expect(screen.getByText("Docs")).toBeTruthy());
      expect(pageTitle.childElementCount).toBe(0);
      await waitFor(() =>
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining("headerContent crashed"),
        ),
      );
      expect(document.querySelector("[data-app-page-header]")).not.toBeNull();
    });
  });

  it("gives every pane its own panel toggle and offers New chat beside instead of Split right", async () => {
    setPluginSlotRegistrations(
      "docs",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "docs",
            title: "Docs",
            icon: "FileText",
            path: "docs",
            component: () => <div>Docs panel</div>,
          },
        ],
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );

    renderSplitArea({
      path: "/",
      layout: {
        version: 2,
        root: {
          type: "split",
          dir: "col",
          sizes: [0.5, 0.5],
          children: [
            createPaneNode("pane-docs", docsContent),
            createPaneNode("pane-new", newThreadContent),
          ],
        },
        focusedPaneId: "pane-new",
      },
      routeContent: newThreadContent,
    });

    await screen.findByText("Docs panel");

    const docsPane = splitPaneElement("pane-docs");
    const newChatPane = splitPaneElement("pane-new");

    expect(
      within(docsPane).getByRole("button", { name: "Show right panel" }),
    ).toBeTruthy();
    expect(
      within(newChatPane).getByRole("button", { name: "Show right panel" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Split right" })).toBeNull();

    fireEvent.pointerDown(
      within(docsPane).getByRole("button", { name: "Pane menu" }),
      { button: 0, ctrlKey: false },
    );
    expect(
      await screen.findByRole("menuitem", { name: "New chat beside" }),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Split right" })).toBeNull();
  });

  it("keeps each pane's header toggle independent of another pane's panel", async () => {
    const layout = pluginSplitLayout();
    layout.focusedPaneId = "pane-1";
    renderSplitArea({
      path: threadPath("thr-a"),
      layout,
      routeAwareContent: true,
    });

    const threadPane = splitPaneElement("pane-1");
    const pluginPane = splitPaneElement("pane-2");

    expect(
      await within(threadPane).findByRole("button", {
        name: "Hide right panel",
      }),
    ).toBeTruthy();
    expect(
      within(pluginPane).getAllByRole("button", { name: "Show right panel" }),
    ).toHaveLength(1);

    fireEvent.click(
      within(threadPane).getByRole("button", { name: "Hide right panel" }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("inline-panel-thr-a")).toBeNull(),
    );
    expect(
      within(pluginPane).getAllByRole("button", { name: "Show right panel" }),
    ).toHaveLength(1);
    expect(
      within(threadPane).queryByRole("button", { name: "Show right panel" }),
    ).toBeNull();
  });

  it("uses automation breadcrumbs in the split-owned plugin header", async () => {
    setPluginSlotRegistrations(
      "automations",
      makePluginRegistrationSet({
        navPanels: [
          {
            id: "automations",
            title: "Automations",
            icon: "Clock",
            path: "automations",
            component: () => <div>Automation detail</div>,
          },
        ],
        threadPanelActions: [],
        pendingInteractions: [],
        sidebarFooterActions: [],
        fileOpeners: [],
      }),
    );

    const content: PaneContent = {
      kind: "plugin-panel",
      pluginId: "automations",
      panelPath: "automations",
      subPath: "proj_personal/weekly-review",
    };

    const store = renderSplitArea({
      path: "/plugins/automations/automations/proj_personal/weekly-review",
      layout: {
        version: 2,
        root: createPaneNode("pane-automation", content),
        focusedPaneId: "pane-automation",
      },
      routeContent: content,
    });

    const breadcrumb = await screen.findByRole("navigation", {
      name: "Breadcrumb",
    });

    expect(breadcrumb.textContent).toContain("Automations");
    expect(breadcrumb.textContent).toContain("Workflows");
    expect(breadcrumb.textContent).toContain("weekly-review");

    store.set(resourceRouteLabelAtom, "Weekly review");
    await waitFor(() =>
      expect(breadcrumb.textContent).toContain("Weekly review"),
    );

    fireEvent.click(screen.getByRole("link", { name: "Automations" }));
    expect(screen.getByTestId("location").textContent).toBe(
      "/plugins/automations/automations",
    );
  });

  it("ignores a layout written by another tab (issue #873)", async () => {
    renderSplitArea({ path: threadPath("thr-a") });
    expect(await screen.findByTestId("pane-thr-a")).toBeTruthy();

    const otherTabLayout = serializeSplitLayout({
      version: 2,
      root: createPaneNode("pane-1", threadContent("thr-b")),
      focusedPaneId: "pane-1",
    });

    window.localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, otherTabLayout);
    fireEvent(
      window,
      new StorageEvent("storage", {
        key: SPLIT_LAYOUT_STORAGE_KEY,
        newValue: otherTabLayout,
        storageArea: window.localStorage,
      }),
    );

    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-a"),
      );
    });
    expect(screen.queryAllByTestId(/^pane-/)).toHaveLength(1);
    expect(screen.getByTestId("pane-thr-a")).toBeTruthy();
    expect(screen.queryByTestId("pane-thr-b")).toBeNull();
  });

  it("falls back to a single pane from the route when persisted state is malformed", async () => {
    window.localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, "not json");
    renderSplitArea({ path: threadPath("thr-a") });

    expect(await screen.findByTestId("pane-thr-a")).toBeTruthy();
    expect(screen.queryAllByTestId(/^pane-/)).toHaveLength(1);
  });

  it("closes the only thread into the New chat page", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      routeAwareContent: true,
    });

    fireEvent.click(await screen.findByTestId("close-thr-a"));

    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe("/"),
    );
    expect(screen.getByTestId("root-compose-view")).toBeTruthy();
    expect(
      getActiveContent(listPanes(store.get(splitLayoutAtom)!.root)[0]!),
    ).toEqual(newThreadContent);
    expect(screen.queryByTestId("close-thr-a")).toBeNull();
  });

  it("closes the only plugin page into the New chat page", async () => {
    registerDocsPanel();

    const store = renderSplitArea({
      path: "/plugins/docs/docs",
      routeAwareContent: true,
    });

    expect(await screen.findByText("Docs panel")).toBeTruthy();
    act(() => {
      commandHandlers.get("pane.tab.close")?.();
    });

    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe("/"),
    );
    expect(screen.getByTestId("root-compose-view")).toBeTruthy();
    expect(
      getActiveContent(listPanes(store.get(splitLayoutAtom)!.root)[0]!),
    ).toEqual(newThreadContent);
    expect(screen.queryByRole("button", { name: "Close pane" })).toBeNull();
  });

  it("shows close on a compact plugin page", async () => {
    registerDocsPanel();
    viewportState.compact = true;
    renderSplitArea({
      path: "/plugins/docs/docs",
      routeAwareContent: true,
    });
    fireEvent.click(await screen.findByRole("button", { name: "Close pane" }));

    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe("/"),
    );
    expect(screen.getByTestId("root-compose-view")).toBeTruthy();
  });

  it("moves the URL to the surviving pane when the focused pane is closed", async () => {
    renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
    });
    await screen.findByTestId("pane-thr-b");

    fireEvent.click(screen.getByTestId("close-thr-b"));

    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-a"),
      );
    });
    expect(screen.getByTestId("pane-thr-a")).toBeTruthy();
    expect(screen.queryByTestId("pane-thr-b")).toBeNull();
  });

  it.each(["pane-1", "pane-2"] as const)(
    "keeps archived threads in a restored split focused on %s",
    async (focusedPaneId) => {
      threadStore.set("thr-b", { archivedAt: 123, deletedAt: null });
      const path = threadPath(focusedPaneId === "pane-1" ? "thr-a" : "thr-b");

      const store = renderSplitArea({
        path,
        layout: twoPaneLayout(focusedPaneId),
      });

      expect(await screen.findByTestId("pane-thr-b")).toBeTruthy();
      expect(screen.getByTestId("pane-thr-a")).toBeTruthy();
      expect(screen.getByTestId("location").textContent).toBe(path);
      expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe(focusedPaneId);
      expect(threadStore.get("thr-b")?.archivedAt).toBe(123);
    },
  );

  it("keeps an archived thread when navigating over an active thread in the same pane", async () => {
    threadStore.set("thr-c", { archivedAt: 123, deletedAt: null });

    const store = renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
      externalTo: threadPath("thr-c"),
    });

    expect(await screen.findByTestId("pane-thr-b")).toBeTruthy();
    fireEvent.click(screen.getByTestId("external-nav"));

    expect(await screen.findByTestId("pane-thr-c")).toBeTruthy();
    expect(screen.getByTestId("pane-thr-a")).toBeTruthy();
    expect(screen.queryByTestId("pane-thr-b")).toBeNull();
    expect(screen.getByTestId("location").textContent).toBe(
      threadPath("thr-c"),
    );
    expect(store.get(splitLayoutAtom)?.focusedPaneId).toBe("pane-2");
    expect(threadStore.get("thr-c")?.archivedAt).toBe(123);
  });

  it("prunes a stale focused pane and moves focus + URL to the survivor", async () => {
    threadStore.set("thr-b", { archivedAt: null, deletedAt: 456 });
    renderSplitArea({
      path: threadPath("thr-b"),
      layout: twoPaneLayout("pane-2"),
    });

    await waitFor(() => {
      expect(screen.queryByTestId("pane-thr-b")).toBeNull();
    });
    expect(screen.getByTestId("pane-thr-a")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-a"),
      );
    });
  });

  it("reconciles route transitions to a plugin panel synchronously without a stale thread frame", async () => {
    registerDocsPanel();
    const layout = twoPaneLayout("pane-1");
    const renderedPanes: string[] = [];

    function SyncRouteProbe() {
      const routeContent = paneContentForPathname(useLocation().pathname);

      if (routeContent !== null) {
        renderedPanes.push(routeContent.kind);
      }

      return <SplitThreadArea routeContent={routeContent ?? undefined} />;
    }

    const store = createStore();
    store.set(splitLayoutAtom, layout);

    renderWithProviders(
      <RouteNavigationProvider>
        <SyncRouteProbe />
        <ExternalNav to="/plugins/docs/docs" />
      </RouteNavigationProvider>,
      {
        queryClient,
        router: { initialEntries: [threadPath("thr-a")] },
        store,
        tooltip: true,
      },
    );

    expect(await screen.findByTestId("pane-thr-a")).toBeTruthy();

    fireEvent.click(screen.getByTestId("external-nav"));

    expect(renderedPanes.at(-1)).toBe("plugin-panel");
    expect(await screen.findByTestId("plugin-browser-host")).toBeTruthy();
    expect(screen.queryByTestId("pane-thr-a")).toBeNull();
  });

  it("retains the compact thread host mounted while hidden across compose and plugin-panel routes", async () => {
    registerDocsPanel();
    viewportState.compact = true;

    function CompactRetentionHarness() {
      const navigate = useNavigate();

      return (
        <>
          <RouteAwareSplitArea />
          <LocationProbe />
          <button type="button" onClick={() => navigate("/")}>
            Go compose
          </button>
          <button type="button" onClick={() => navigate("/plugins/docs/docs")}>
            Go docs
          </button>
          <button type="button" onClick={() => navigate(threadPath("thr-a"))}>
            Open thr-a
          </button>
        </>
      );
    }

    const store = createStore();
    renderWithProviders(
      <RouteNavigationProvider>
        <CompactRetentionHarness />
      </RouteNavigationProvider>,
      {
        queryClient,
        router: { initialEntries: [threadPath("thr-a")] },
        store,
        tooltip: true,
      },
    );

    const paneBefore = await screen.findByTestId("pane-thr-a");
    expect(paneBefore.dataset.focused).toBe("true");
    expect(paneBefore.style.display).not.toBe("none");

    fireEvent.click(screen.getByRole("button", { name: "Go compose" }));
    expect(await screen.findByTestId("root-compose-view")).toBeTruthy();
    expect(paneBefore.dataset.focused).toBe("false");
    expect(paneBefore.style.display).toBe("none");

    fireEvent.click(screen.getByRole("button", { name: "Go docs" }));
    expect(await screen.findByTestId("plugin-browser-host")).toBeTruthy();
    expect(paneBefore.dataset.focused).toBe("false");
    expect(paneBefore.style.display).toBe("none");

    fireEvent.click(screen.getByRole("button", { name: "Open thr-a" }));
    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toBe(
        threadPath("thr-a"),
      );
    });
    expect(screen.getByTestId("pane-thr-a")).toBe(paneBefore);
    expect(paneBefore.dataset.focused).toBe("true");
    expect(paneBefore.style.display).not.toBe("none");
  });

  function openPicker() {
    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      makeSidebarBootstrapResponse({
        personalProject: makeProjectWithThreadsResponse({
          id: PERSONAL_PROJECT_ID,
          threads: [
            makeThreadListEntry({
              id: "thr-a",
              projectId: PERSONAL_PROJECT_ID,
              title: "Original chat",
              updatedAt: 10,
            }),
            makeThreadListEntry({
              id: "thr-b",
              projectId: PERSONAL_PROJECT_ID,
              title: "Second chat",
              updatedAt: 20,
            }),
          ],
        }),
      }),
    );

    const store = renderSplitArea({
      path: threadPath("thr-a"),
      routeAwareContent: true,
    });

    act(() => {
      commandHandlers.get("pane.tab.new")?.();
    });

    return store;
  }

  it("keeps the compose tab when opening consecutive picker tabs", async () => {
    const store = renderSplitArea({ path: "/", routeAwareContent: true });
    await screen.findByTestId("root-compose-view");
    act(() => {
      commandHandlers.get("pane.tab.new")?.();
    });
    const first = await screen.findByRole("combobox", { name: "Search chats" });
    fireEvent.change(first, { target: { value: "First" } });
    act(() => {
      commandHandlers.get("pane.tab.new")?.();
    });

    const second = await screen.findByRole("combobox", {
      name: "Search chats",
    });

    expect(second).not.toBe(first);
    expect(document.activeElement).toBe(second);
    const pane = listPanes(store.get(splitLayoutAtom)!.root)[0]!;
    expect(pane.tabs.map((tab) => tab.content.kind)).toEqual([
      "new-thread",
      "chat-picker",
      "chat-picker",
    ]);
    expect(pane.tabs[1]?.content).not.toEqual(pane.tabs[2]?.content);
  });

  it("opens a focused picker and replaces only its tab with the selected chat", async () => {
    const store = openPicker();
    await screen.findByText("Recent chats");
    const input = screen.getByRole("combobox", { name: "Search chats" });
    expect(document.activeElement).toBe(input);
    expect(screen.queryByTestId("root-compose-view")).toBeNull();
    expect(screen.getAllByRole("option")[0]?.textContent).toContain(
      "Second chat",
    );
    const before = listPanes(store.get(splitLayoutAtom)!.root)[0]!;
    expect(getActiveContent(before).kind).toBe("chat-picker");
    expect(before.tabs).toHaveLength(2);
    fireEvent.change(input, { target: { value: "Second" } });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.keyDown(input, { key: "Enter" });
    await screen.findByTestId("pane-thr-b");
    const after = listPanes(store.get(splitLayoutAtom)!.root)[0]!;
    expect(after.activeTabId).toBe(before.activeTabId);
    expect(after.tabs.map((tab) => tab.content)).toEqual([
      threadContent("thr-a"),
      threadContent("thr-b"),
    ]);
    expect(screen.getByTestId("location").textContent).toBe(
      threadPath("thr-b"),
    );
  });

  it("returns to an open chat without duplicating it or leaving a blank picker", async () => {
    const store = openPicker();
    fireEvent.click(
      await screen.findByRole("option", { name: /Original chat/ }),
    );
    await screen.findByTestId("pane-thr-a");
    const pane = listPanes(store.get(splitLayoutAtom)!.root)[0]!;
    expect(pane.tabs).toHaveLength(1);
    expect(getActiveContent(pane)).toEqual(threadContent("thr-a"));
  });

  it("closes just the picker after the window narrows", async () => {
    viewportState.compact = true;

    const layout = openTab(
      createSinglePaneContentLayout(threadContent("thr-a")),
      "pane-1",
      { kind: "chat-picker", pickerId: "narrow" },
    );

    const store = renderSplitArea({
      path: "/new-tab/narrow",
      routeAwareContent: true,
      layout,
    });

    const input = await screen.findByRole("combobox", { name: "Search chats" });
    fireEvent.keyDown(input, { key: "Escape" });
    await screen.findByTestId("pane-thr-a");
    expect(listPanes(store.get(splitLayoutAtom)!.root)[0]?.tabs).toHaveLength(
      1,
    );
  });

  it("offers New chat explicitly and uses Escape to clear, then close", async () => {
    const store = openPicker();
    fireEvent.click(await screen.findByRole("button", { name: "New chat" }));
    expect(dispatch).toHaveBeenCalledWith("thread.new", null);
    const input = screen.getByRole("combobox", { name: "Search chats" });
    fireEvent.change(input, { target: { value: "Second" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.getAllByRole("option")).toHaveLength(2);
    fireEvent.keyDown(input, { key: "Backspace" });
    expect(screen.getByRole("combobox", { name: "Search chats" })).toBe(input);
    fireEvent.keyDown(input, { key: "Escape" });
    await screen.findByTestId("pane-thr-a");
    expect(listPanes(store.get(splitLayoutAtom)!.root)[0]?.tabs).toHaveLength(
      1,
    );
  });

  it("walks pane.tab.close through tab -> pane -> New chat and reopens via pane.tab.reopen", async () => {
    registerDocsPanel();

    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
      routeAwareContent: true,
    });

    await screen.findByTestId("pane-thr-a");
    act(() => {
      commandHandlers.get("pane.tab.new")?.();
    });
    expect(listPanes(store.get(splitLayoutAtom)!.root)[0]?.tabs).toHaveLength(
      2,
    );
    expect(screen.getByRole("tablist")).toBeTruthy();

    act(() => {
      commandHandlers.get("pane.tab.close")?.();
    });
    expect(listPanes(store.get(splitLayoutAtom)!.root)[0]?.tabs).toHaveLength(
      1,
    );
    expect(
      getActiveContent(listPanes(store.get(splitLayoutAtom)!.root)[0]!),
    ).toEqual(threadContent("thr-a"));

    act(() => {
      commandHandlers.get("pane.tab.close")?.();
    });
    expect(listPanes(store.get(splitLayoutAtom)!.root)).toHaveLength(1);
    expect(
      getActiveContent(listPanes(store.get(splitLayoutAtom)!.root)[0]!),
    ).toEqual(threadContent("thr-b"));

    act(() => {
      commandHandlers.get("pane.tab.reopen")?.();
    });
    expect(listPanes(store.get(splitLayoutAtom)!.root)).toHaveLength(2);

    act(() => {
      commandHandlers.get("pane.tab.close")?.();
    });
    expect(listPanes(store.get(splitLayoutAtom)!.root)).toHaveLength(1);
    act(() => {
      commandHandlers.get("pane.tab.close")?.();
    });
    await waitFor(() =>
      expect(screen.getByTestId("location").textContent).toBe("/"),
    );
    expect(
      getActiveContent(listPanes(store.get(splitLayoutAtom)!.root)[0]!),
    ).toEqual(newThreadContent);
  });

  it("omits the pane header in single-pane New chat and renders PaneHeaderControls in split panes", async () => {
    renderSplitArea({
      path: "/",
      routeContent: newThreadContent,
      routeAwareContent: true,
    });

    expect(await screen.findByTestId("root-compose-view")).toBeTruthy();
    expect(document.querySelector("[data-app-page-header]")).toBeNull();
    expect(screen.queryByTestId("pane-header-fallback-title")).toBeNull();

    cleanup();

    renderSplitArea({
      path: threadPath("thr-a"),
      layout: composerSplitLayout(),
    });

    const composerPane = splitPaneElement("pane-2");
    expect(
      await within(composerPane).findByRole("button", { name: "Pane menu" }),
    ).toBeTruthy();
    expect(
      within(composerPane).queryByRole("button", { name: "Split right" }),
    ).toBeNull();

    const fallbackTitle = within(composerPane).getByTestId(
      "pane-header-fallback-title",
    );

    expect(fallbackTitle.textContent).toBe("New chat");
    expect(fallbackTitle.classList.contains("text-[13.5px]")).toBe(true);
    expect(fallbackTitle.classList.contains("font-semibold")).toBe(true);
    expect(
      fallbackTitle
        .closest("[data-app-page-header]")
        ?.querySelector("[data-thread-header-pane-actions]")
        ?.classList.contains("gap-0.5"),
    ).toBe(true);
  });

  it("highlights only panes matching hoveredRailSpaceAtom", async () => {
    const store = renderSplitArea({
      path: threadPath("thr-a"),
      layout: twoPaneLayout("pane-1"),
    });

    const paneA = await screen.findByTestId("pane-thr-a");
    const paneB = await screen.findByTestId("pane-thr-b");
    const paneAEl = paneA.closest("[data-split-pane-id]")!;
    const paneBEl = paneB.closest("[data-split-pane-id]")!;
    expect(paneAEl.hasAttribute("data-rail-hover-outline")).toBe(false);
    expect(paneBEl.hasAttribute("data-rail-hover-outline")).toBe(false);

    act(() => {
      store.set(hoveredRailSpaceAtom, "agents");
    });
    expect(paneAEl.hasAttribute("data-rail-hover-outline")).toBe(true);
    expect(paneBEl.hasAttribute("data-rail-hover-outline")).toBe(true);

    act(() => {
      store.set(hoveredRailSpaceAtom, "bots");
    });
    expect(paneAEl.hasAttribute("data-rail-hover-outline")).toBe(false);
    expect(paneBEl.hasAttribute("data-rail-hover-outline")).toBe(false);

    act(() => {
      store.set(hoveredRailSpaceAtom, null);
    });
  });
});
