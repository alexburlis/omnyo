import { LoadError } from "@omnyo/shared-ui/load-error";
import { CanvasFullScreen } from "./fullscreen";
import { CanvasLoadingSkeleton } from "./loading-skeleton";
import { experimental_errorMessage } from "@omnyo/plugin-sdk";
import { CanvasLoadStatus } from "./load-status";
import { ProjectBoardRow } from "./project-board-row";
import { ProjectContentsTree, ProjectOutline } from "./project-outline";
import {
  ActionMenuItem,
  ActionMenuSeparator,
  type ActionMenuSurface,
} from "@omnyo/shared-ui/action-menu-items";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  isContainerContextMenuTarget,
} from "@omnyo/shared-ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { MOTION_DURATION_MS, prefersReducedMotion } from "@omnyo/shared-ui/motion";
import { ResourceContextMenu } from "@omnyo/shared-ui/resource-list";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { ReturnBoard } from "./project-return";
import { useProjectChanges, useSectionBoards } from "./project-changes";
import { ProjectDrawer } from "./project-drawer";
import { OtherCanvases, useOtherCanvases } from "./project-switcher";
import { projectHomeViewId, projectOverviewId, sectionOwnView } from "./project-home";
import { useProjectHeader } from "./project-header";
import { projectPath, projectHref, readProjectRoute } from "./project-route";
import { CanvasOverview } from "./overview";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import {
  experimental_copyToClipboard,
  experimental_Icon as Icon,
  experimental_useAppNavigate,
  experimental_useViewStateSlot,
  experimental_useErrorReporter,
  experimental_usePluginId,
  ThreadTitle,
  useRealtime,
  type PluginNavPanelProps,
} from "@omnyo/plugin-sdk/app";
import type { Board, CanvasNode } from "../contract";
import {
  projectRealtimeChannel,
  type ProjectCanvas,
  type ProjectChat,
  type ProjectSection,
  type ProjectView,
} from "../project-contract";
import type { SourceState } from "../source-contract";
import {
  layoutBoard,
  nodeChange,
  nodeEmphases,
  readingGroups,
  type BoardLayout,
  type Rect,
  type Viewport,
} from "../lib/layout";
import { bufferedWorldWindow } from "../lib/spatial";
import { rememberedHeights, type MeasuredHeight } from "../lib/measured-heights";
import { islandGroups, updateIsland } from "../lib/composition";
import { WorldSurface, type BoardCommands, type WorldNode } from "./world";
import { useSemanticDetail } from "./semantic-detail";
import { ProjectChatSurface, type CanvasChatTarget } from "./project-chat";
import { ProjectSectionLayer, type ProjectLayerModel } from "./project-section";
import { readCachedProjectInfo, readCachedWorkspace, readProjectCanvas } from "./shared-rpc";
import {
  CanvasAccessProvider,
  useCanvasAccessState,
  useCanvasCapabilities,
  useCanvasRpc,
} from "./access-data";
import { CanvasUnavailable, ViewOnlyBanner } from "./view-only";
import {
  fitProjectSurface,
  intersects,
  projectSurfaceOptions,
  projectFit,
  projectViewTarget,
  unionRects,
  worldWindow,
} from "./project-geometry";
import { EditorWorkbench, type WorkbenchMode } from "./editor";
import { NO_CULL_NODE_THRESHOLD } from "./board-layer";
import { useInteractionPause } from "./render-reporting";
import { useWorkspaceEditor } from "./workspace-data";
import { useProjectRenderReport } from "./project-render-report";
import { fetchBoardsBatch, useCanvasCache } from "./canvas-cache";
import {
  isProjectViewSnapshot,
  projectViewSlot,
  restorableView,
  storedCamera,
  type ProjectViewSnapshot,
} from "./project-view-state";

type NodeWorkspace = import("./node").NodeWorkspace;

const projectSignal = z.object({ projectId: z.string() });

type Geometry = { board: Board; layer: ProjectLayerModel };

type EffectiveGeometry = {
  board: Board;
  layer: Pick<ProjectLayerModel, "layout" | "origin" | "emphases">;
  remembered?: ReadonlyMap<string, MeasuredHeight>;
};

function buildSectionGeometry(section: ProjectSection, board: Board): EffectiveGeometry {
  const remembered = rememberedHeights(board.threadId);
  const heights = new Map([...remembered].map(([id, entry]) => [id, entry.height]));
  const localLayout = layoutBoard(board, heights);

  const translate = <T extends { x: number; y: number }>(rect: T): T => ({
    ...rect,
    x: rect.x + section.x,
    y: rect.y + section.y,
  });

  const layout: BoardLayout =
    section.x === 0 && section.y === 0
      ? localLayout
      : {
          ...localLayout,
          nodes: new Map([...localLayout.nodes].map(([id, rect]) => [id, translate(rect)])),
          islands: localLayout.islands.map((frame) => ({ ...frame, rect: translate(frame.rect) })),
          sections: localLayout.sections.map((entry) => ({
            ...entry,
            rect: translate(entry.rect),
          })),
          bounds: translate(localLayout.bounds),
        };

  return {
    board,
    remembered,
    layer: {
      layout,
      origin: { x: section.x, y: section.y },
      emphases: nodeEmphases(board),
    },
  };
}

type RightPanelState =
  | { kind: "none" }
  | { kind: "journal" }
  | { kind: "workbench"; mode: "inspect" | "sources" }
  | { kind: "workbench"; mode: "changes"; historyChat: string | null };

interface PanelLayoutState {
  contentsOpen: boolean;
  search: string;
  right: RightPanelState;
}

type PanelLayoutEvent =
  | { type: "SET_CONTENTS"; open: boolean; compact: boolean }
  | { type: "TOGGLE_CONTENTS"; compact: boolean }
  | { type: "SET_SEARCH"; search: string }
  | { type: "SET_JOURNAL"; open: boolean; compact: boolean }
  | { type: "TOGGLE_JOURNAL"; compact: boolean }
  | { type: "OPEN_WORKBENCH"; mode: WorkbenchMode; historyChat?: string | null; compact: boolean }
  | { type: "TOGGLE_SOURCES"; compact: boolean }
  | { type: "CLOSE_WORKBENCH" }
  | { type: "SET_HISTORY_CHAT"; threadId: string | null }
  | { type: "SYNC_OPEN_CHAT"; openChat: string | null }
  | { type: "COLLAPSE_EMPTY_COMPACT" };

type PendingNavigation =
  | { kind: "idle" }
  | { kind: "view"; title: string; sectionId: string }
  | { kind: "node"; sectionId: string; nodeId: string };

type SectionLoadState = "queued" | "loading" | "reloading";

type CanvasSelection =
  | { kind: "none" }
  | { kind: "section"; sectionId: string }
  | { kind: "node"; sectionId: string; nodeId: string }
  | { kind: "island"; sectionId: string; islandId: string };

type FormDraft =
  | { kind: "section"; title: string; placeHere: boolean }
  | { kind: "view"; title: string; id?: string }
  | { kind: "rename"; title: string; id: string }
  | { kind: "rename-view"; title: string; id: string };

type FormModalState =
  | { kind: "closed" }
  | { kind: "editing"; draft: FormDraft }
  | { kind: "saving"; draft: FormDraft; requestId: number };

function assertNever(value: never): never {
  throw new Error(`Unhandled project state/event: ${JSON.stringify(value)}`);
}

function transitionPanelLayout(state: PanelLayoutState, event: PanelLayoutEvent): PanelLayoutState {
  switch (event.type) {
    case "SET_CONTENTS":
      return event.open
        ? {
            contentsOpen: true,
            search: state.search,
            right: event.compact ? state.right : { kind: "none" },
          }
        : {
            contentsOpen: false,
            search: "",
            right: state.right,
          };

    case "TOGGLE_CONTENTS":
      return transitionPanelLayout(state, {
        type: "SET_CONTENTS",
        open: !state.contentsOpen,
        compact: event.compact,
      });

    case "SET_SEARCH":
      return state.search === event.search ? state : { ...state, search: event.search };

    case "SET_JOURNAL":
      return event.open
        ? {
            contentsOpen: event.compact ? state.contentsOpen : false,
            search: event.compact ? state.search : "",
            right: { kind: "journal" },
          }
        : state.right.kind === "journal"
          ? { ...state, right: { kind: "none" } }
          : state;

    case "TOGGLE_JOURNAL":
      return transitionPanelLayout(state, {
        type: "SET_JOURNAL",
        open: state.right.kind !== "journal",
        compact: event.compact,
      });

    case "OPEN_WORKBENCH": {
      const nextRight: RightPanelState =
        event.mode === "changes"
          ? {
              kind: "workbench",
              mode: "changes",
              historyChat:
                event.historyChat !== undefined
                  ? event.historyChat
                  : state.right.kind === "workbench" && state.right.mode === "changes"
                    ? state.right.historyChat
                    : null,
            }
          : { kind: "workbench", mode: event.mode };

      return {
        contentsOpen: event.compact ? state.contentsOpen : false,
        search: event.compact ? state.search : "",
        right: nextRight,
      };
    }

    case "TOGGLE_SOURCES":
      return state.right.kind === "workbench" && state.right.mode === "sources"
        ? { ...state, right: { kind: "none" } }
        : transitionPanelLayout(state, {
            type: "OPEN_WORKBENCH",
            mode: "sources",
            compact: event.compact,
          });

    case "CLOSE_WORKBENCH":
      return state.right.kind === "workbench" ? { ...state, right: { kind: "none" } } : state;

    case "SET_HISTORY_CHAT":
      return state.right.kind === "workbench" && state.right.mode === "changes"
        ? {
            ...state,
            right: { kind: "workbench", mode: "changes", historyChat: event.threadId },
          }
        : state;

    case "SYNC_OPEN_CHAT":
      return state.right.kind === "workbench" &&
        state.right.mode === "changes" &&
        state.right.historyChat !== null &&
        state.right.historyChat !== event.openChat
        ? {
            ...state,
            right: { kind: "workbench", mode: "changes", historyChat: null },
          }
        : state;

    case "COLLAPSE_EMPTY_COMPACT":
      return state.contentsOpen ? { ...state, contentsOpen: false, search: "" } : state;

    default:
      return assertNever(event);
  }
}

const emptyWorkspace = { hostId: null, environmentId: null };

const emptySources: readonly SourceState[] = [];

function sourceFreshness(sources: readonly SourceState[]): string {
  if (sources.some((entry) => entry.source.status === "error")) return "Source needs attention";

  if (sources.some((entry) => entry.source.status === "refreshing")) return "Refreshing…";

  const stamps = sources.flatMap((entry) =>
    entry.source.lastSuccessAt === null ? [] : [entry.source.lastSuccessAt],
  );

  return stamps.length === 0
    ? "Waiting for data"
    : `Updated ${new Date(Math.min(...stamps)).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
}

const relativeTime = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

function ago(timestamp: number): string {
  const minutes = Math.round((timestamp - Date.now()) / 60_000);

  if (Math.abs(minutes) < 1) return "just now";

  if (Math.abs(minutes) < 60) return relativeTime.format(minutes, "minute");

  if (Math.abs(minutes) < 1440) return relativeTime.format(Math.round(minutes / 60), "hour");

  return relativeTime.format(Math.round(minutes / 1440), "day");
}

function ChatLabel({ chat }: { chat: ProjectChat }) {
  return (
    <>
      <Icon name="MessageSquare" className="cnv-project-icon" aria-hidden />
      <span className="flex-1 min-w-0 truncate">
        <ThreadTitle threadId={chat.threadId} />
      </span>
      {chat.role === "origin" ? (
        <span className="flex-none px-1.5 rounded-full bg-muted text-muted-foreground text-2xs leading-[18px]">
          Original chat
        </span>
      ) : null}
    </>
  );
}

function remembered(projectId: string): Viewport | undefined {
  try {
    const value = storedCamera.safeParse(
      JSON.parse(localStorage.getItem(`canvas.project.camera.${projectId}`) ?? "null"),
    );

    return value.success ? value.data : undefined;
  } catch {
    return undefined;
  }
}

const contentsPreference = "canvas.project.contents";

function rememberedContents(): boolean {
  try {
    return localStorage.getItem(contentsPreference) === "open";
  } catch {
    return false;
  }
}

export function ProjectCanvasPage({ subPath }: PluginNavPanelProps) {
  const { projectId, kind: routeKind, id: routeId } = readProjectRoute(subPath);

  if (projectId === "") return <CanvasOverview />;

  return (
    <CanvasAccessProvider key={projectId} projectId={projectId}>
      <ProjectCanvasBody projectId={projectId} routeKind={routeKind} routeId={routeId} />
    </CanvasAccessProvider>
  );
}

function ProjectCanvasBody({
  projectId,
  routeKind,
  routeId,
}: {
  projectId: string;
  routeKind?: string;
  routeId?: string;
}) {
  const rpc = useCanvasRpc();
  const accessState = useCanvasAccessState();
  const { edit: canEdit, owner: canOwn, level } = useCanvasCapabilities();
  const navigate = experimental_useAppNavigate();

  const cache = useCanvasCache();
  const pluginId = experimental_usePluginId();
  const reportError = experimental_useErrorReporter();
  const [error, setError] = useState<string | null>(null);
  const { project, accept, run, pending: changeMessage } = useProjectChanges(projectId, setError);
  const changing = changeMessage !== null;
  const [projectLoadError, setProjectLoadError] = useState<string | null>(null);
  const [sectionErrors, setSectionErrors] = useState<ReadonlyMap<string, string>>(new Map());
  const { boards, acceptBoard, moving, move: moveLayer } = useSectionBoards(setError);
  const boardsRef = useRef(boards);
  boardsRef.current = boards;

  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [sectionSources, setSectionSources] = useState<ReadonlyMap<string, readonly SourceState[]>>(
    new Map(),
  );

  const onSources = useCallback(
    (sectionId: string, sources: readonly SourceState[]) =>
      setSectionSources((current) =>
        current.get(sectionId) === sources ? current : new Map(current).set(sectionId, sources),
      ),
    [],
  );

  const [geometry, setGeometry] = useState<ReadonlyMap<string, Geometry>>(new Map());
  const requests = useRef(new Map<string, SectionLoadState>());
  const projectRequestRef = useRef(0);
  const journalRequestRef = useRef(0);
  const boardsRequestRef = useRef(0);
  const formRequestRef = useRef(0);
  const viewSlot = experimental_useViewStateSlot(projectViewSlot, isProjectViewSnapshot);

  const [openedView] = useState(() =>
    restorableView(viewSlot, { projectId, routeKind, opening: true }),
  );

  const [camera, setCamera] = useState<Viewport>(() =>
    openedView
      ? { x: openedView.x, y: openedView.y, zoom: openedView.zoom }
      : (remembered(projectId) ?? { x: 40, y: 80, zoom: 0.8 }),
  );

  const cameraRef = useRef(camera);
  cameraRef.current = camera;
  const cameraDetail = useSemanticDetail(camera.zoom);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const pauseController = useInteractionPause();
  const commands = useRef<BoardCommands | null>(null);
  const root = useRef<HTMLDivElement>(null);

  const islandLabelRefs = useRef(
    new Map<string, { el: HTMLButtonElement; x: number; y: number; width: number }>(),
  );

  const lastLabelZoomRef = useRef(-1);
  const chatCameraSyncRef = useRef<((viewport: Viewport) => void) | null>(null);
  const compact = useIsCompactViewport();

  const [panelLayout, setPanelLayout] = useState<PanelLayoutState>(() => ({
    contentsOpen: compact || rememberedContents(),
    search: "",
    right: { kind: "none" },
  }));

  const dispatchPanel = useCallback(
    (event: PanelLayoutEvent) => setPanelLayout((current) => transitionPanelLayout(current, event)),
    [],
  );

  const contents = panelLayout.contentsOpen;
  const search = panelLayout.search;
  const showJournal = panelLayout.right.kind === "journal";

  const mode: WorkbenchMode | null =
    canEdit && panelLayout.right.kind === "workbench" ? panelLayout.right.mode : null;

  const historyChat =
    panelLayout.right.kind === "workbench" && panelLayout.right.mode === "changes"
      ? panelLayout.right.historyChat
      : null;

  const persistContents = useCallback(
    (value: boolean) => {
      if (!compact)
        try {
          localStorage.setItem(contentsPreference, value ? "open" : "closed");
        } catch {}
    },
    [compact],
  );

  const setContents = useCallback(
    (open: boolean) => {
      dispatchPanel({ type: "SET_CONTENTS", open, compact });
      persistContents(open);
    },
    [compact, dispatchPanel, persistContents],
  );

  const toggleContents = useCallback(() => {
    setPanelLayout((current) => {
      const next = transitionPanelLayout(current, { type: "TOGGLE_CONTENTS", compact });
      persistContents(next.contentsOpen);

      return next;
    });
  }, [compact, persistContents]);

  const [compactMode, setCompactMode] = useState<"outline" | "board">("outline");
  const outlineVisible = compact && compactMode === "outline";
  const [outlineWorkspace, setOutlineWorkspace] = useState<NodeWorkspace>(emptyWorkspace);

  const [selection, setSelection] = useState<CanvasSelection>(
    () => openedView?.selection ?? { kind: "none" },
  );

  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const selectedSection = selection.kind === "none" ? null : selection.sectionId;
  const selectedNode = selection.kind === "node" ? selection.nodeId : null;
  const selectedIsland = selection.kind === "island" ? selection.islandId : null;

  const [pendingNavigation, setPendingNavigation] = useState<PendingNavigation>({ kind: "idle" });
  const pendingView = pendingNavigation.kind === "view" ? pendingNavigation.title : null;
  const pendingViewSection = pendingNavigation.kind === "view" ? pendingNavigation.sectionId : null;

  const pendingNode =
    pendingNavigation.kind === "node"
      ? { sectionId: pendingNavigation.sectionId, nodeId: pendingNavigation.nodeId }
      : null;

  const [navigationRevision, setNavigationRevision] = useState(0);

  const [openChat, setOpenChat] = useState<string | null>(
    routeKind === "c" ? (routeId ?? null) : null,
  );

  const [syncedOpenChat, setSyncedOpenChat] = useState(openChat);

  if (syncedOpenChat !== openChat) {
    setSyncedOpenChat(openChat);
    const synced = transitionPanelLayout(panelLayout, { type: "SYNC_OPEN_CHAT", openChat });

    if (synced !== panelLayout) setPanelLayout(synced);
  }

  const [chatChanges, setChatChanges] = useState<
    Array<{ sectionId: string; nodeId: string; changeId: string }>
  >([]);

  const attributionRequest = useRef(0);

  const refreshChatChanges = useCallback(() => {
    const request = ++attributionRequest.current;

    if (!canOwn || !openChat) {
      setChatChanges([]);

      return;
    }

    void rpc.call("project.chat.changes", { projectId, threadId: openChat }).then(
      (value) => {
        if (mountedRef.current && request === attributionRequest.current) setChatChanges(value);
      },
      (reason) => {
        if (mountedRef.current && request === attributionRequest.current)
          setError(reason instanceof Error ? reason.message : "Chat changes could not load.");
      },
    );
  }, [rpc, projectId, openChat, canOwn]);

  useEffect(refreshChatChanges, [refreshChatChanges, boards, project?.revision]);

  useEffect(() => {
    if (canOwn && routeKind === "c" && routeId) setOpenChat(routeId);
  }, [routeKind, routeId, canOwn]);

  const [formModal, setFormModal] = useState<FormModalState>({ kind: "closed" });
  const form = !canEdit || formModal.kind === "closed" ? null : formModal.draft;
  const saving = formModal.kind === "saving";

  const [journal, setJournal] = useState<
    Array<{
      id: string;
      label: string;
      actor: string;
      createdAt: number;
      state: "applied" | "undone";
    }>
  >([]);

  const [viewAnchorState, setViewAnchorState] = useState<{
    sectionId: string;
    anchor: { kind: "node" | "island"; id: string } | null;
  } | null>(null);

  const viewAnchorFor = (sectionId: string) =>
    viewAnchorState?.sectionId === sectionId ? viewAnchorState.anchor : null;

  const [dismissed, setDismissed] = useState<string | null>(null);

  const [crossfade, setCrossfade] = useState(false);
  const fadeTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(fadeTimer.current), []);
  const others = useOtherCanvases(projectId, search, canOwn);

  const [projectName, setProjectName] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void readCachedProjectInfo(rpc, projectId).then(
      ({ name }) => {
        if (active) setProjectName(name);
      },
      () => {
        if (active) setProjectName(null);
      },
    );

    return () => {
      active = false;
    };
  }, [projectId, rpc]);

  const [fullScreen, setFullScreen] = useState(false);
  const fullscreenOpener = useRef<HTMLElement | null>(null);

  const sectionDragCleanupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => sectionDragCleanupRef.current?.(), []);

  const routeKey = `${routeKind ?? ""}/${routeId ?? ""}`;
  const routeKeyRef = useRef(routeKey);
  routeKeyRef.current = routeKey;
  const routeKindRef = useRef(routeKind);
  routeKindRef.current = routeKind;
  const initialized = useRef(openedView !== null);
  const hadRemembered = useRef(openedView !== null || remembered(projectId) !== undefined);
  const lastRoute = useRef(openedView === null ? "" : routeKey);
  const lastCompactRoute = useRef("");
  const [adopted, setAdopted] = useState<string | null>(null);
  const [returnSection, setReturnSection] = useState<ProjectSection | null>(null);

  const [boardOptions, setBoardOptions] = useState<
    Array<{ threadId: string; title: string; nodeCount: number; updatedAt: number }>
  >([]);

  const [picker, setPicker] = useState(false);

  const emptyCanvas =
    project !== null && !project.sections.some((section) => section.archivedAt === null);

  const settledEmpty = useRef(false);

  useEffect(() => {
    if (project === null || settledEmpty.current) return;
    settledEmpty.current = true;

    if (emptyCanvas && compact) dispatchPanel({ type: "COLLAPSE_EMPTY_COMPACT" });
  }, [project, emptyCanvas, compact, dispatchPanel]);

  useEffect(() => {
    if (!canOwn || !(picker || emptyCanvas)) return;
    const requestId = ++boardsRequestRef.current;

    void rpc.call("project.boards", { projectId }).then(
      (value) => {
        if (mountedRef.current && requestId === boardsRequestRef.current) setBoardOptions(value);
      },
      (reason) => {
        if (mountedRef.current && requestId === boardsRequestRef.current)
          setError(reason instanceof Error ? reason.message : "Chat boards could not load.");
      },
    );
  }, [rpc, projectId, picker, emptyCanvas, canOwn]);

  function adopt(threadId: string, title: string) {
    if (!canOwn || changing) return;
    const origin = routeKeyRef.current;
    void run(
      () =>
        rpc.call("project.adopt", {
          projectId,
          threadId,
          title,
          actor: "human",
          expectedRevision: project?.revision,
        }),
      { message: "Adding board…" },
    ).then((value) => {
      if (!value || !mountedRef.current || origin !== routeKeyRef.current) return;
      const section = value.sections.find((entry) => entry.originThreadId === threadId);

      if (section) {
        setAdopted(section.id);
        jump("s", section.id);
      }

      setPicker(false);
    });
  }

  const refresh = useCallback(() => {
    const requestId = ++projectRequestRef.current;

    void readProjectCanvas(rpc, projectId).then(
      (value) => {
        if (mountedRef.current && requestId === projectRequestRef.current) {
          accept(value);
          setProjectLoadError(null);
        }
      },
      (reason) => {
        if (mountedRef.current && requestId === projectRequestRef.current)
          setProjectLoadError(reason instanceof Error ? reason.message : "Canvas could not load.");
      },
    );
  }, [accept, rpc, projectId]);

  useEffect(refresh, [refresh]);
  useRealtime(projectRealtimeChannel, (payload) => {
    const event = projectSignal.safeParse(payload);

    if (event.success && event.data.projectId === projectId) refresh();
  });

  const refreshBoard = useCallback(
    (sectionId: string, force = false) => {
      const existing = requests.current.get(sectionId);

      if (existing !== undefined) {
        if (force && existing === "loading") requests.current.set(sectionId, "reloading");

        return;
      }

      requests.current.set(sectionId, "loading");

      return fetchBoardsBatch(cache, rpc, [sectionId], pluginId)
        .then(
          (result) => {
            const board = result.get(sectionId);

            if (!mountedRef.current) return;

            if (board) {
              setSectionErrors((current) => {
                const next = new Map(current);
                next.delete(sectionId);

                return next;
              });
              acceptBoard(sectionId, board);
            } else {
              setPendingNavigation((current) =>
                current.kind === "view" ? { kind: "idle" } : current,
              );
              acceptBoard(sectionId, null);

              const failure = reportError(
                "Load canvas section",
                new Error("That canvas section is no longer available."),
              );

              setSectionErrors((current) => new Map(current).set(sectionId, failure.message));
            }
          },
          (reason) => {
            if (!mountedRef.current) return;
            setPendingNavigation((current) =>
              current.kind === "view" ? { kind: "idle" } : current,
            );
            setSectionErrors((current) =>
              new Map(current).set(sectionId, experimental_errorMessage(reason)),
            );
          },
        )
        .finally(() => {
          const status = requests.current.get(sectionId);
          requests.current.delete(sectionId);

          if (status === "reloading" && mountedRef.current) refreshBoard(sectionId);
        });
    },
    [cache, rpc, pluginId, reportError, acceptBoard],
  );

  const refreshBoardsBatch = useCallback(
    (sectionIds: readonly string[]) => {
      const missing = sectionIds.filter(
        (id) => !boardsRef.current.has(id) && !requests.current.has(id),
      );

      for (const id of missing) requests.current.set(id, "queued");

      let cursor = 0;
      void Promise.all(
        Array.from({ length: Math.min(8, missing.length) }, async () => {
          while (mountedRef.current && cursor < missing.length) {
            const id = missing[cursor++];

            if (id === undefined || requests.current.get(id) !== "queued") continue;
            requests.current.delete(id);

            if (!boardsRef.current.has(id)) await refreshBoard(id);
          }
        }),
      );
    },
    [refreshBoard],
  );

  useRealtime("canvas.changed", (payload) => {
    const value = z.object({ threadId: z.string() }).safeParse(payload);

    if (
      value.success &&
      (boardsRef.current.has(value.data.threadId) || requests.current.has(value.data.threadId))
    )
      refreshBoard(value.data.threadId, true);
  });

  const sections = useMemo(
    () => (project?.sections ?? []).filter((entry) => entry.archivedAt === null),
    [project?.sections],
  );

  const atlasSections = sections.slice(0, 64);

  const pendingAtlasSection = pendingView
    ? sections.find((section) => section.id === pendingViewSection)
    : undefined;

  if (pendingAtlasSection && !atlasSections.includes(pendingAtlasSection))
    atlasSections[63] = pendingAtlasSection;

  const baseGeometry = useMemo(() => {
    const map = new Map<string, EffectiveGeometry>();

    for (const section of sections) {
      const board = boards.get(section.id);

      if (board) map.set(section.id, buildSectionGeometry(section, board));
    }

    return map;
  }, [sections, boards]);

  const baseGeometryRef = useRef(baseGeometry);
  baseGeometryRef.current = baseGeometry;

  const effectiveGeometry = useMemo(() => {
    const map = new Map<string, EffectiveGeometry>(baseGeometry);

    for (const [id, entry] of geometry) {
      const board = boards.get(id);

      if (board && entry.board === board) map.set(id, entry);
    }

    return map;
  }, [baseGeometry, geometry, boards]);

  const effectiveGeometryRef = useRef(effectiveGeometry);
  effectiveGeometryRef.current = effectiveGeometry;

  const sectionRect = useCallback(
    (section: ProjectSection): Rect => {
      const old = effectiveGeometry.get(section.id)?.layer.layout.bounds;
      const original = effectiveGeometry.get(section.id)?.layer.origin;

      return old
        ? {
            ...old,
            x: old.x + section.x - (original?.x ?? section.x),
            y: old.y + section.y - (original?.y ?? section.y),
          }
        : { x: section.x, y: section.y, width: 1400, height: 800 };
    },
    [effectiveGeometry],
  );

  const totalLoadedNodes = useMemo(() => {
    let total = 0;

    for (const entry of boards.values()) total += entry.nodes.length;

    return total;
  }, [boards]);

  const bounds = useMemo(() => unionRects(sections.map(sectionRect)), [sections, sectionRect]);
  const expanded = useMemo(() => worldWindow(camera, size, 1), [camera, size]);
  const viewportRect = useMemo(() => worldWindow(camera, size), [camera, size]);

  const viewportWindow = useMemo(
    () => bufferedWorldWindow(camera, size, 1.5, 2400),
    [camera, size],
  );

  const cullWindow = useMemo(
    () =>
      totalLoadedNodes <= NO_CULL_NODE_THRESHOLD
        ? null
        : bufferedWorldWindow(camera, size, 3.0, 3600),
    [totalLoadedNodes, camera, size],
  );

  useEffect(() => {
    if (size.width === 0 || sections.length === 0) return;

    if (camera.zoom > 0.12) {
      const visibleToLoad: string[] = [];

      for (const section of sections) {
        if (
          !boards.has(section.id) &&
          !requests.current.has(section.id) &&
          intersects(sectionRect(section), expanded)
        ) {
          visibleToLoad.push(section.id);
        }
      }

      if (visibleToLoad.length > 0) {
        refreshBoardsBatch(visibleToLoad);

        return;
      }
    }

    const prefetchIds: string[] = [];
    const prefetchCap = Math.min(sections.length, 128);

    for (let index = 0; index < prefetchCap && prefetchIds.length < 16; index += 1) {
      const section = sections[index];

      if (section !== undefined && !boards.has(section.id) && !requests.current.has(section.id))
        prefetchIds.push(section.id);
    }

    if (prefetchIds.length > 0) refreshBoardsBatch(prefetchIds);
  }, [sections, boards, sectionRect, expanded, refreshBoardsBatch, camera.zoom, size.width]);

  const onGeometry = useCallback((sectionId: string, layer: ProjectLayerModel) => {
    setGeometry((current) => {
      const board = boardsRef.current.get(sectionId);
      const prev = current.get(sectionId);

      if (
        !board ||
        (prev &&
          prev.board === board &&
          prev.layer.layout === layer.layout &&
          prev.layer.measured === layer.measured &&
          prev.layer.origin.x === layer.origin.x &&
          prev.layer.origin.y === layer.origin.y) ||
        (!prev && layer.measured === baseGeometryRef.current.get(sectionId)?.remembered)
      )
        return current;

      return new Map(current).set(sectionId, { board, layer });
    });
  }, []);

  const pendingCamera = useRef<Viewport | null>(null);
  const cameraTimer = useRef<number | undefined>(undefined);

  const flushCamera = useCallback(() => {
    window.clearTimeout(cameraTimer.current);
    cameraTimer.current = undefined;
    const viewport = pendingCamera.current;

    pendingCamera.current = null;

    if (viewport === null) return;

    try {
      localStorage.setItem(`canvas.project.camera.${projectId}`, JSON.stringify(viewport));
    } catch {}
  }, [projectId]);

  useEffect(() => {
    window.addEventListener("pagehide", flushCamera);

    return () => {
      window.removeEventListener("pagehide", flushCamera);
      flushCamera();
    };
  }, [flushCamera]);

  const handleViewportLive = useCallback(
    (viewport: Viewport, _nextSize: { width: number; height: number }) => {
      cameraRef.current = viewport;
      pendingCamera.current = viewport;
      cameraTimer.current ??= window.setTimeout(flushCamera, 250);
      chatCameraSyncRef.current?.(viewport);

      if (viewport.zoom > 0.12) {
        const zoomChanged = viewport.zoom !== lastLabelZoomRef.current;

        if (zoomChanged) lastLabelZoomRef.current = viewport.zoom;

        for (const entry of islandLabelRefs.current.values()) {
          const lx = viewport.x + (entry.x + 24) * viewport.zoom;
          const ly = viewport.y + (entry.y + 24) * viewport.zoom;
          entry.el.style.transform = `translate3d(${lx}px, ${ly}px, 0)`;

          if (zoomChanged)
            entry.el.style.maxWidth = `${Math.max(180, (entry.width - 48) * viewport.zoom)}px`;
        }
      }
    },
    [flushCamera],
  );

  const registerChatCameraSync = useCallback((listener: ((viewport: Viewport) => void) | null) => {
    chatCameraSyncRef.current = listener;
  }, []);

  const updateCamera = useCallback(
    (viewport: Viewport, nextSize: { width: number; height: number }) => {
      cameraRef.current = viewport;
      setCamera((current) =>
        current.x === viewport.x && current.y === viewport.y && current.zoom === viewport.zoom
          ? current
          : viewport,
      );
      setSize((current) =>
        current.width === nextSize.width && current.height === nextSize.height ? current : nextSize,
      );

      pendingCamera.current = viewport;
      cameraTimer.current ??= window.setTimeout(flushCamera, 250);
    },
    [flushCamera],
  );

  const navigationFrame = useRef<number | undefined>(undefined);

  const cancelNavigationFit = useCallback(() => {
    if (navigationFrame.current !== undefined) window.cancelAnimationFrame(navigationFrame.current);
    navigationFrame.current = undefined;
  }, []);

  useEffect(() => cancelNavigationFit, [cancelNavigationFit]);

  const show = useCallback(
    (rect: Rect, settleViewport = false) => {
      cancelNavigationFit();

      const fit = () => {
        navigationFrame.current = undefined;
        let fitSize = size;

        if (settleViewport) {
          const surface = root.current?.querySelector<HTMLElement>(".cnv-project-world .cnv-board");

          if (!surface) return;
          fitSize = { width: surface.clientWidth, height: surface.clientHeight };
        }

        const next = projectFit(
          rect,
          fitSize,
          sections.filter((section) => intersects(sectionRect(section), rect)).length <= 1,
        );

        const distance = Math.hypot(next.x - cameraRef.current.x, next.y - cameraRef.current.y);
        setCrossfade(distance > fitSize.width * 5 && !prefersReducedMotion());
        window.clearTimeout(fadeTimer.current);
        fadeTimer.current = window.setTimeout(() => setCrossfade(false), MOTION_DURATION_MS.slow);
        commands.current?.restore(next);
      };

      if (settleViewport)
        navigationFrame.current = window.requestAnimationFrame(() => {
          navigationFrame.current = window.requestAnimationFrame(fit);
        });
      else fit();
    },
    [size, cancelNavigationFit, sections, sectionRect],
  );

  const selectBoardNode = (sectionId: string, nodeId: string) => {
    setSelection({ kind: "node", sectionId, nodeId });
    setPendingNavigation((current) => (current.kind === "node" ? { kind: "idle" } : current));
  };

  const jumpNode = useCallback(
    (sectionId: string, nodeId: string) => {
      if (outlineVisible) {
        selectBoardNode(sectionId, nodeId);
        refreshBoard(sectionId);

        return;
      }

      const rect = effectiveGeometry.get(sectionId)?.layer.layout.nodes.get(nodeId);

      if (rect) {
        show(rect);
        selectBoardNode(sectionId, nodeId);
      } else {
        setPendingNavigation({ kind: "node", sectionId, nodeId });
        setSelection({ kind: "section", sectionId });
        refreshBoard(sectionId);
      }
    },
    [effectiveGeometry, show, refreshBoard, outlineVisible],
  );

  useEffect(() => {
    if (pendingNavigation.kind !== "node") return;
    const value = effectiveGeometry.get(pendingNavigation.sectionId);
    const rect = value?.layer.layout.nodes.get(pendingNavigation.nodeId);

    if (rect) jumpNode(pendingNavigation.sectionId, pendingNavigation.nodeId);
    else if (value && !requests.current.has(pendingNavigation.sectionId)) {
      setPendingNavigation({ kind: "idle" });
      setError("That canvas module is no longer available.");
    }
  }, [pendingNavigation, effectiveGeometry, jumpNode]);

  useEffect(() => {
    const element = root.current;

    const navigateNode = (event: Event) => {
      if (!(event instanceof CustomEvent) || !(event.target instanceof Element)) return;
      const nodeId = z.string().safeParse(event.detail);

      const sectionId = event.target.closest<HTMLElement>("[data-project-section-id]")?.dataset
        .projectSectionId;

      if (nodeId.success && sectionId) jumpNode(sectionId, nodeId.data);
    };

    element?.addEventListener("canvas-navigate", navigateNode);

    return () => element?.removeEventListener("canvas-navigate", navigateNode);
  }, [jumpNode, project?.projectId, fullScreen]);

  const jump = useCallback(
    (kind: "s" | "v", id: string, replace = false) => {
      lastRoute.current = "";
      lastCompactRoute.current = "";
      setNavigationRevision((value) => value + 1);

      if (compact) {
        setCompactMode("outline");
        setContents(false);

        if (kind === "s") {
          setSelection({ kind: "section", sectionId: id });
          refreshBoard(id);
        }
      }

      const subPath = projectPath(projectId, { kind, id });

      navigate.toPluginPanel(
        "p",
        replace || (routeKind === kind && routeId === id)
          ? { subPath, replace: true }
          : { subPath },
      );
    },
    [navigate, projectId, compact, refreshBoard, setContents, routeKind, routeId],
  );

  const openChatRoute = useCallback(
    (threadId: string) => {
      if (!canOwn) return;
      setOpenChat(threadId);
      navigate.toPluginPanel("p", {
        subPath: projectPath(projectId, { kind: "c", id: threadId }),
      });
    },
    [navigate, projectId, canOwn],
  );

  const homeRedirected = useRef(false);

  useEffect(() => {
    if (routeKind !== "h") {
      homeRedirected.current = false;

      return;
    }

    if (!project || homeRedirected.current) return;
    homeRedirected.current = true;
    jump("v", projectHomeViewId(project), true);
  }, [routeKind, project, jump]);

  useEffect(() => {
    if (!project) return;

    const view =
      routeKind === "v"
        ? project.views.find((entry) => entry.id === routeId)
        : !routeKind && !initialized.current && !hadRemembered.current
          ? project.views.find((entry) => entry.id === project.homeViewId)
          : undefined;

    if (!view || (view.anchorKind !== "node" && view.anchorKind !== "island") || !view.regionId)
      return;

    if (sections.some((section) => section.id === view.regionId) && !boards.has(view.regionId))
      refreshBoard(view.regionId);
  }, [project, routeKind, routeId, sections, boards, refreshBoard]);

  function targetRect(view: ProjectView) {
    const currentGeometry = new Map(
      [...effectiveGeometry].filter(([id, value]) => value.board === boards.get(id)),
    );

    if (view.id === projectOverviewId(projectId) && view.createdBy === "system") {
      const pending = sections.find((section) => !currentGeometry.has(section.id));

      return pending
        ? ({ kind: "loading", sectionId: pending.id } as const)
        : ({ kind: "ready", rect: bounds } as const);
    }

    return projectViewTarget(view, sections, project?.chats ?? [], currentGeometry);
  }

  function openView(view: ProjectView): boolean {
    const sectionId =
      view.anchorKind === "chat"
        ? project?.chats.find((chat) => chat.threadId === view.anchorId)?.regionId
        : view.regionId;

    if (sectionId)
      setSelection((current) =>
        current.kind !== "none" && current.sectionId === sectionId
          ? current
          : { kind: "section", sectionId },
      );
    const target = targetRect(view);

    if (target.kind === "loading") {
      setPendingNavigation((current) =>
        current.kind === "view" &&
        current.title === view.title &&
        current.sectionId === target.sectionId
          ? current
          : { kind: "view", title: view.title, sectionId: target.sectionId },
      );

      if (view.id === projectOverviewId(projectId) && view.createdBy === "system") {
        refreshBoardsBatch(sections.map((section) => section.id));
      } else if (!boards.has(target.sectionId)) {
        refreshBoard(target.sectionId);
      }

      return false;
    }

    setPendingNavigation((current) => (current.kind === "view" ? { kind: "idle" } : current));

    if (target.kind === "missing") setError(target.message);
    else {
      setError(null);

      if (!outlineVisible) show(target.rect, true);
    }

    return true;
  }

  const restoreEntry = useCallback(
    (snapshot: ProjectViewSnapshot) => {
      const viewport = { x: snapshot.x, y: snapshot.y, zoom: snapshot.zoom };
      cancelNavigationFit();
      setPendingNavigation({ kind: "idle" });
      setSelection(snapshot.selection);
      lastRoute.current = routeKeyRef.current;
      initialized.current = true;

      if (commands.current) commands.current.restore(viewport);
      else {
        cameraRef.current = viewport;
        setCamera(viewport);
      }
    },
    [cancelNavigationFit],
  );

  const enteredRef = useRef(false);

  useEffect(() => {
    if (enteredRef.current) {
      const snapshot = restorableView(viewSlot, {
        projectId,
        routeKind: routeKindRef.current,
        opening: false,
      });

      if (snapshot) restoreEntry(snapshot);
    }

    enteredRef.current = true;

    const save = () => {
      const { x, y, zoom } = cameraRef.current;
      viewSlot.write({ projectId, x, y, zoom, selection: selectionRef.current });
    };

    window.addEventListener("pagehide", save);

    return () => {
      window.removeEventListener("pagehide", save);
      save();
    };
  }, [viewSlot, projectId, restoreEntry]);

  useEffect(() => {
    if (!compact || !project) return;
    const key = `${routeKind ?? ""}/${routeId ?? ""}`;

    if (lastCompactRoute.current === key) return;

    const view =
      routeKind === "v" || routeKind === "u"
        ? project.views.find((entry) => entry.id === routeId)
        : undefined;

    if (routeKind === "u" && view)
      setFormModal({ kind: "editing", draft: { kind: "view", title: view.title, id: view.id } });

    const sectionId =
      routeKind === "s"
        ? routeId
        : routeKind === "c"
          ? project.chats.find((chat) => chat.threadId === routeId)?.regionId
          : view?.anchorKind === "chat"
            ? project.chats.find((chat) => chat.threadId === view.anchorId)?.regionId
            : (view?.regionId ?? (view ? sections[0]?.id : undefined));

    if (sectionId && sections.some((section) => section.id === sectionId)) {
      lastCompactRoute.current = key;
      setSelection((current) =>
        current.kind !== "none" && current.sectionId === sectionId
          ? current
          : { kind: "section", sectionId },
      );
      setCompactMode("outline");
      refreshBoard(sectionId);
      setContents(false);
    }
  }, [compact, projectId, routeKind, routeId, project?.views, refreshBoard, navigationRevision]);

  useEffect(() => {
    if (!project) return;
    const key = `${routeKind ?? ""}/${routeId ?? ""}`;

    if (lastRoute.current === key && initialized.current) return;

    const clearPendingView = () =>
      setPendingNavigation((current) => (current.kind === "view" ? { kind: "idle" } : current));

    if (outlineVisible && routeKind === "v" && routeId) {
      const view = project.views.find((entry) => entry.id === routeId);

      if (!view) {
        clearPendingView();
        setError("That view is no longer available.");
      } else if (!openView(view)) return;
      lastRoute.current = key;
      initialized.current = true;

      return;
    }

    if (size.width === 0 || !commands.current) {
      clearPendingView();

      return;
    }

    if (routeKind === "s" && routeId) {
      clearPendingView();
      const section = sections.find((entry) => entry.id === routeId);

      if (section) {
        setSelection((current) =>
          current.kind !== "none" && current.sectionId === section.id
            ? current
            : { kind: "section", sectionId: section.id },
        );

        if (compact) refreshBoard(section.id);
        show(sectionRect(section));
      } else setError("That section is no longer available.");
    } else if (routeKind === "u" && routeId) {
      clearPendingView();
      const view = project.views.find((entry) => entry.id === routeId);

      if (view)
        setFormModal({ kind: "editing", draft: { kind: "view", title: view.title, id: view.id } });
      else setError("That view is no longer available.");
    } else if (routeKind === "v" && routeId) {
      const view = project.views.find((entry) => entry.id === routeId);

      if (view) {
        if (!openView(view)) return;
      } else {
        clearPendingView();
        setError("That view is no longer available.");
      }
    } else if (routeKind === "c" && routeId) {
      clearPendingView();
      const chat = project.chats.find((entry) => entry.threadId === routeId);

      if (!chat) {
        lastRoute.current = "";

        return;
      }

      const section = sections.find((entry) => entry.id === chat?.regionId);

      if (chat)
        show({
          x: chat.x + (section?.x ?? 0) - 200,
          y: chat.y + (section?.y ?? 0) - 80,
          width: 900,
          height: 650,
        });
    } else if (!initialized.current && !hadRemembered.current) {
      const home = project.views.find((entry) => entry.id === project.homeViewId);

      if (home) {
        if (!openView(home)) return;
      } else {
        clearPendingView();
        show(bounds);
      }
    } else {
      clearPendingView();
    }

    lastRoute.current = key;
    initialized.current = true;
  }, [
    project,
    size,
    navigationRevision,
    routeKind,
    routeId,
    sections,
    bounds,
    sectionRect,
    show,
    compactMode,
    effectiveGeometry,
    boards,
  ]);

  const centerSection = sections.find((section) =>
    intersects(sectionRect(section), {
      x: viewportRect.x + viewportRect.width / 2,
      y: viewportRect.y + viewportRect.height / 2,
      width: 0,
      height: 0,
    }),
  );

  const place = outlineVisible
    ? (sections.find((section) => section.id === selectedSection)?.title ?? null)
    : (centerSection?.title ?? null);

  useEffect(() => {
    if (mode !== null && selectedSection !== null && !boards.has(selectedSection))
      refreshBoard(selectedSection);
  }, [mode, selectedSection, boards, refreshBoard]);

  const mutation = { projectId, actor: "human" as const, expectedRevision: project?.revision };
  const currentBoard = selectedSection ? (boards.get(selectedSection) ?? null) : null;

  useEffect(() => {
    if (outlineVisible && selectedSection && !boards.has(selectedSection))
      refreshBoard(selectedSection);
  }, [outlineVisible, selectedSection, boards, refreshBoard]);
  const originThreadId = sections.find((entry) => entry.id === selectedSection)?.originThreadId;
  useEffect(() => {
    let active = true;
    setOutlineWorkspace(emptyWorkspace);

    if (canOwn && originThreadId)
      void readCachedWorkspace(rpc, originThreadId).then(
        (value) => {
          if (active) setOutlineWorkspace(value);
        },
        (reason) => {
          if (active)
            setError(
              reason instanceof Error ? reason.message : "Section workspace could not load.",
            );
        },
      );

    return () => {
      active = false;
    };
  }, [rpc, originThreadId, canOwn]);

  const boardRefresh = useCallback(() => {
    if (selectedSection) refreshBoard(selectedSection);
  }, [selectedSection, refreshBoard]);

  useEffect(() => {
    if (
      !canOwn ||
      !outlineVisible ||
      !currentBoard ||
      currentBoard.revision <= currentBoard.seenRevision
    )
      return;
    void rpc
      .call("board.markSeen", {
        board: { sectionId: currentBoard.threadId },
        revision: currentBoard.revision,
      })
      .catch((reason) =>
        setError(
          reason instanceof Error ? reason.message : "The section could not be marked as read.",
        ),
      );
  }, [
    rpc,
    outlineVisible,
    currentBoard?.threadId,
    currentBoard?.revision,
    currentBoard?.seenRevision,
    canOwn,
  ]);

  const report = useProjectRenderReport({
    root,
    boards,
    outlineVisible,
    selectedSection,
    enabled: canOwn && canEdit && project !== null,
    pauseController,
    onError: () => setError("Couldn't check how modules rendered. Reload to try again."),
  });

  const editor = useWorkspaceEditor(
    selectedSection ?? "",
    currentBoard,
    boardRefresh,
    () => {},
    report,
    mode,
  );

  function saveView(id?: string) {
    if (!canEdit) return;
    setFormModal({
      kind: "editing",
      draft: { kind: "view", title: centerSection?.title ?? "Overview", id },
    });
  }

  function save() {
    if (!canEdit || changing || formModal.kind !== "editing") return;
    const draft = formModal.draft;
    const title = draft.title.trim();

    if (!title) return;
    let operation: (() => Promise<ProjectCanvas>) | null = null;

    if (draft.kind === "section")
      operation = () =>
        rpc.call("project.section.create", {
          ...mutation,
          title,
          x: draft.placeHere ? viewportRect.x + viewportRect.width / 2 : undefined,
          y: draft.placeHere ? viewportRect.y + viewportRect.height / 2 : undefined,
        });

    if (draft.kind === "rename")
      operation = () =>
        rpc.call("project.section.update", {
          ...mutation,
          sectionId: draft.id,
          title,
        });

    if (draft.kind === "rename-view") {
      const original = project?.views.find((view) => view.id === draft.id);

      if (original)
        operation = () =>
          rpc.call("project.view.put", {
            ...mutation,
            id: original.id,
            title,
            anchorKind: original.anchorKind,
            regionId: original.regionId,
            anchorId: original.anchorId,
            rect: original.rect,
          });
    }

    if (draft.kind === "view") {
      const overlap = centerSection ? sectionRect(centerSection) : null;

      const area = overlap
        ? Math.max(
            0,
            Math.min(viewportRect.x + viewportRect.width, overlap.x + overlap.width) -
              Math.max(viewportRect.x, overlap.x),
          ) *
          Math.max(
            0,
            Math.min(viewportRect.y + viewportRect.height, overlap.y + overlap.height) -
              Math.max(viewportRect.y, overlap.y),
          )
        : 0;

      const anchor =
        centerSection && area >= viewportRect.width * viewportRect.height * 0.8
          ? centerSection
          : null;

      operation = () =>
        rpc.call("project.view.put", {
          ...mutation,
          id: draft.id,
          title,
          anchorKind: anchor ? "section" : "free",
          regionId: anchor?.id ?? null,
          anchorId: anchor?.id ?? null,
          rect: {
            ...viewportRect,
            x: viewportRect.x - (anchor?.x ?? 0),
            y: viewportRect.y - (anchor?.y ?? 0),
          },
        });
    }

    if (operation === null) {
      setFormModal({ kind: "closed" });

      return;
    }

    const requestId = ++formRequestRef.current;
    setFormModal({ kind: "saving", draft, requestId });
    void run(operation).then((saved) => {
      if (!mountedRef.current) return;

      setFormModal((current) => {
        if (current.kind !== "saving" || current.requestId !== requestId) return current;

        return saved ? { kind: "closed" } : { kind: "editing", draft: current.draft };
      });
    });
  }

  const changeFullscreen = (open: boolean) => {
    setCamera(cameraRef.current);
    setFullScreen(open);
  };

  useProjectHeader(
    projectId,
    {
      place,
      contents,
      changes: showJournal,
      sources: mode === "sources" && selectedSection !== null && boards.has(selectedSection),
      fullScreen,
      empty: emptyCanvas,
    },
    (action, opener) => {
      switch (action) {
        case "save":
          saveView();
          break;
        case "contents":
          toggleContents();
          break;
        case "jump":
          setContents(true);
          window.requestAnimationFrame(() =>
            root.current?.querySelector<HTMLInputElement>(".cnv-project-contents input")?.focus(),
          );
          break;
        case "changes":
          dispatchPanel({ type: "TOGGLE_JOURNAL", compact });
          break;
        case "sources": {
          if (!canEdit) break;
          const fallbackSection = selectedSection ?? centerSection?.id ?? sections[0]?.id ?? null;

          if (selectedSection === null && fallbackSection !== null)
            setSelection({ kind: "section", sectionId: fallbackSection });
          dispatchPanel({ type: "TOGGLE_SOURCES", compact });
          break;
        }

        case "fit":
          show(bounds);
          break;
        case "fullscreen":
          fullscreenOpener.current = opener ?? null;
          changeFullscreen(!fullScreen);
          break;
      }
    },
  );

  useEffect(() => {
    if (!showJournal) return;
    const requestId = ++journalRequestRef.current;

    void rpc.call("project.journal", { projectId }).then(
      (value) => {
        if (mountedRef.current && requestId === journalRequestRef.current) setJournal(value);
      },
      (reason) => {
        if (mountedRef.current && requestId === journalRequestRef.current)
          setError(reason instanceof Error ? reason.message : "Changes could not load.");
      },
    );
  }, [rpc, projectId, showJournal, project?.revision]);

  const escapeHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});

  escapeHandlerRef.current = (event: KeyboardEvent) => {
    if (fullScreen || event.key !== "Escape" || event.defaultPrevented) return;

    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target;

    if (
      !(
        target === document.body ||
        (target instanceof Element &&
          (root.current?.contains(target) || target.closest(".cnv-project-toolbar") !== null))
      )
    )
      return;

    const close = (action: () => void) => {
      event.preventDefault();
      event.stopPropagation();
      action();
    };

    if (form) close(() => setFormModal({ kind: "closed" }));
    else if (returnSection) close(() => setReturnSection(null));
    else if (contents && !compact) close(() => setContents(false));
    else if (showJournal) close(() => dispatchPanel({ type: "SET_JOURNAL", open: false, compact }));
    else if (mode !== null) close(() => dispatchPanel({ type: "CLOSE_WORKBENCH" }));
    else if (openChat) return;
    else if (selectedNode || selectedIsland)
      close(() =>
        setSelection((current) =>
          current.kind === "node" || current.kind === "island"
            ? { kind: "section", sectionId: current.sectionId }
            : current,
        ),
      );
  };

  useEffect(() => {
    const escape = (event: KeyboardEvent) => escapeHandlerRef.current(event);

    window.addEventListener("keydown", escape, true);

    return () => window.removeEventListener("keydown", escape, true);
  }, []);

  const layersMounted = useRef(false);

  useEffect(() => {
    if (!layersMounted.current) {
      layersMounted.current = true;

      return;
    }

    const frame = window.requestAnimationFrame(() => {
      const active = document.activeElement;

      if (active === null || active === document.body) root.current?.focus({ preventScroll: true });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [contents, showJournal, mode, form, returnSection]);

  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {});

  keyHandlerRef.current = (event: KeyboardEvent) => {
    if (
      event.target instanceof Element &&
      event.target.closest("input,textarea,select,[contenteditable=true]")
    )
      return;

    if (!(event.target instanceof Node) || !root.current?.contains(event.target)) return;

    if (event.metaKey || event.ctrlKey || event.altKey || event.key === "Escape") return;

    if (event.target instanceof Element && event.target.closest('[role="tree"], button, summary'))
      return;

    if (["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"].includes(event.key) && currentBoard) {
      const nodes = readingGroups(currentBoard).flatMap((group) => group.nodes);
      const current = nodes.findIndex((node) => node.id === selectedNode);
      const direction = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1;
      const next = nodes[Math.max(0, Math.min(nodes.length - 1, current + direction))];

      if (next && selectedSection) {
        event.preventDefault();
        setSelection({ kind: "node", sectionId: selectedSection, nodeId: next.id });

        if (!outlineVisible) jumpNode(selectedSection, next.id);
        root.current?.querySelectorAll<HTMLElement>("[data-node-id]").forEach((element) => {
          if (element.dataset.nodeId === next.id && element.offsetParent !== null) element.focus();
        });
      }
    }

    if (event.key.toLowerCase() === "c") toggleContents();

    if (canEdit && event.key.toLowerCase() === "b") saveView();

    if (event.key.toLowerCase() === "f") {
      const rect =
        selectedNode && selectedSection
          ? effectiveGeometry.get(selectedSection)?.layer.layout.nodes.get(selectedNode)
          : centerSection
            ? sectionRect(centerSection)
            : undefined;

      show(rect ?? bounds);
    }

    if (event.key === "0") {
      const overview = project?.views.find((view) => view.id === projectOverviewId(projectId));

      if (overview) jump("v", overview.id);
    }

    if (/^[1-9]$/u.test(event.key)) {
      const view = project?.views[Number(event.key) - 1];

      if (view) jump("v", view.id);
    }

    if (event.key === "[" || event.key === "]") {
      const views = project?.views ?? [];
      const index = views.findIndex((view) => view.id === routeId);
      const forward = event.key === "]";

      const view =
        index === -1
          ? forward
            ? views[0]
            : views.at(-1)
          : views[(index + (forward ? 1 : -1) + views.length) % views.length];

      if (view) jump("v", view.id);
    }
  };

  useEffect(() => {
    const keys = (event: KeyboardEvent) => keyHandlerRef.current(event);

    window.addEventListener("keydown", keys);

    return () => window.removeEventListener("keydown", keys);
  }, []);

  const targetSection = sections.find((section) => section.id === selectedSection) ?? centerSection;
  const targetLayer = targetSection ? effectiveGeometry.get(targetSection.id)?.layer : undefined;

  const targetNode =
    targetSection && selectedNode
      ? boards.get(targetSection.id)?.nodes.find((node) => node.id === selectedNode)
      : undefined;

  const targetIsland = targetLayer?.layout.islands.find((frame) => frame.id === selectedIsland);

  const anchorRect = targetNode
    ? targetLayer?.layout.nodes.get(targetNode.id)
    : (targetIsland?.rect ?? (targetSection ? sectionRect(targetSection) : undefined));

  const chatTarget: CanvasChatTarget = {
    regionId: targetSection?.id ?? null,
    kind: targetNode ? "node" : targetIsland ? "island" : targetSection ? "section" : "free",
    id: targetNode?.id ?? targetIsland?.id ?? targetSection?.id ?? null,
    x: anchorRect
      ? anchorRect.x + anchorRect.width + 80 - (targetSection?.x ?? 0)
      : viewportRect.x + viewportRect.width / 2,
    y: anchorRect
      ? anchorRect.y - (targetSection?.y ?? 0)
      : viewportRect.y + viewportRect.height / 2,
    label: targetNode
      ? `${targetSection?.title} › ${targetNode.title ?? targetNode.id}`
      : targetIsland
        ? `${targetSection?.title} › ${targetIsland.island.title}`
        : (targetSection?.title ?? "Free space"),
  };

  const aggregate = useMemo(() => {
    const nodes: WorldNode[] = [];
    const positions = new Map<string, Rect>();

    for (const section of sections) {
      const value = effectiveGeometry.get(section.id);

      if (!value) continue;

      for (const node of value.board.nodes) {
        const id = `${section.id}:${node.id}`;
        const rect = value.layer.layout.nodes.get(node.id);
        nodes.push({ id, updatedRevision: node.updatedRevision, change: nodeChange(node, 0) });

        if (rect) positions.set(id, rect);
      }
    }

    const layout: BoardLayout = {
      nodes: positions,
      sections: sections.map((section) => ({ name: section.id, rect: sectionRect(section) })),
      islands: [],
      tracks: new Map(),
      slack: new Map(),
      bounds,
    };

    return { nodes, layout };
  }, [sections, effectiveGeometry, bounds, sectionRect]);

  const sectionRectsMap = useMemo(
    () => new Map(sections.map((section) => [section.id, sectionRect(section)] as const)),
    [sections, sectionRect],
  );

  const selectLayerIsland = useCallback(
    (sectionId: string, islandId: string) => {
      setSelection({ kind: "island", sectionId, islandId });
      dispatchPanel({ type: "OPEN_WORKBENCH", mode: "inspect", compact });
    },
    [compact, dispatchPanel],
  );

  const selectLayerNode = useCallback(
    (sectionId: string, node: CanvasNode) => {
      setSelection({ kind: "node", sectionId, nodeId: node.id });
      dispatchPanel({ type: "OPEN_WORKBENCH", mode: "inspect", compact });
    },
    [compact, dispatchPanel],
  );

  const moveLayerNode = useCallback(
    (sectionId: string, id: string, position: { x: number; y: number }) => {
      const board = boards.get(sectionId);

      if (!board) return;
      const nodes = board.nodes.map((node) => (node.id === id ? { ...node, position } : node));
      void moveLayer(sectionId, { nodes }, () =>
        rpc.call("node.move", { board: { sectionId }, id, position }),
      ).then((saved) => {
        if (saved && mountedRef.current) refreshBoard(sectionId, true);
      });
    },
    [boards, moveLayer, rpc, refreshBoard],
  );

  const moveLayerIsland = useCallback(
    (sectionId: string, id: string, position: { x: number; y: number }) => {
      const board = boards.get(sectionId);

      if (!board?.composition) return;
      const composition = updateIsland(board.composition, id, { offset: position });
      void moveLayer(sectionId, { composition }, () =>
        rpc.call("board.compose", {
          board: { sectionId },
          composition,
          expectedRevision: board.revision,
        }),
      ).then((saved) => {
        if (saved && mountedRef.current) refreshBoard(sectionId, true);
      });
    },
    [boards, moveLayer, rpc, refreshBoard],
  );

  function moveSection(event: React.PointerEvent<HTMLElement>, section: ProjectSection) {
    if (
      changing ||
      event.button !== 0 ||
      (event.target instanceof Element && event.target.closest("button"))
    )
      return;
    event.stopPropagation();
    sectionDragCleanupRef.current?.();
    const start = { x: event.clientX, y: event.clientY };
    const target = event.currentTarget;
    const wrapper = target.closest<HTMLElement>("[data-project-section-id]");
    target.setPointerCapture(event.pointerId);

    const snapDelta = (next: PointerEvent) => {
      const zoom = cameraRef.current.zoom;
      const sx = Math.round((section.x + (next.clientX - start.x) / zoom) / 40) * 40;
      const sy = Math.round((section.y + (next.clientY - start.y) / zoom) / 40) * 40;

      return { x: sx, y: sy, dx: sx - section.x, dy: sy - section.y };
    };

    const move = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId || wrapper === null) return;
      const { dx, dy } = snapDelta(next);
      wrapper.style.transform = dx === 0 && dy === 0 ? "" : `translate3d(${dx}px, ${dy}px, 0)`;
    };

    const cleanupDrag = () => {
      if (wrapper !== null) wrapper.style.transform = "";
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", stop);
      target.removeEventListener("pointercancel", cancel);
      target.removeEventListener("lostpointercapture", cancel);
      sectionDragCleanupRef.current = null;
    };

    const stop = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return;
      const { x, y } = snapDelta(next);
      cleanupDrag();

      if (Math.hypot(next.clientX - start.x, next.clientY - start.y) >= 4)
        void run(
          () => rpc.call("project.section.move", { ...mutation, sectionId: section.id, x, y }),
          {
            preview: {
              sections: project?.sections.map((entry) =>
                entry.id === section.id ? { ...entry, x, y } : entry,
              ),
            },
          },
        );
    };

    const cancel = () => {
      cleanupDrag();
    };

    sectionDragCleanupRef.current = cleanupDrag;
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", stop);
    target.addEventListener("pointercancel", cancel);
    target.addEventListener("lostpointercapture", cancel);
  }

  function renderSectionMenuItems(
    section: ProjectSection,
    anchor: { kind: "node" | "island"; id: string } | null,
    surface: ActionMenuSurface,
  ) {
    if (!canEdit) {
      return (
        <>
          <ActionMenuItem surface={surface} onSelect={() => jump("s", section.id)}>
            <Icon name="Maximize2" aria-hidden />
            Go to section
          </ActionMenuItem>
          <ActionMenuItem
            surface={surface}
            onSelect={() => {
              const url = new URL(window.location.href);
              url.pathname = projectHref("canvas", projectId, { kind: "s", id: section.id });
              void navigator.clipboard
                .writeText(url.href)
                .catch(() => setError("The link could not be copied."));
            }}
          >
            <Icon name="Link" aria-hidden />
            Copy link
          </ActionMenuItem>
        </>
      );
    }

    return (
      <>
        <ActionMenuItem
          surface={surface}
          onSelect={() =>
            setFormModal({
              kind: "editing",
              draft: { kind: "rename", id: section.id, title: section.title },
            })
          }
        >
          <Icon name="Edit" aria-hidden />
          Rename
        </ActionMenuItem>
        <ActionMenuItem
          surface={surface}
          disabled={changing}
          onSelect={() => {
            const content = effectiveGeometry.get(section.id);

            const rect =
              anchor?.kind === "node"
                ? content?.layer.layout.nodes.get(anchor.id)
                : anchor?.kind === "island"
                  ? content?.layer.layout.islands.find((frame) => frame.id === anchor.id)?.rect
                  : sectionRect(section);

            if (!rect) return;
            run(() =>
              rpc.call("project.view.put", {
                ...mutation,
                title: section.title,
                anchorKind: anchor?.kind ?? "section",
                regionId: section.id,
                anchorId: anchor?.id ?? section.id,
                rect: { ...rect, x: rect.x - section.x, y: rect.y - section.y },
              }),
            );
          }}
        >
          <Icon name="Pin" aria-hidden />
          {anchor?.kind === "node"
            ? "Save view of this module"
            : anchor?.kind === "island"
              ? "Save view of this group"
              : "Save view of this section"}
        </ActionMenuItem>
        <ActionMenuItem
          surface={surface}
          disabled={changing}
          onSelect={() =>
            run(() =>
              rpc.call("project.section.update", {
                ...mutation,
                sectionId: section.id,
                locked: !section.locked,
              }),
            )
          }
        >
          <Icon name={section.locked ? "SquareUnlock02" : "Lock"} aria-hidden />
          {section.locked ? "Unlock for agents" : "Lock for agents"}
        </ActionMenuItem>
        {(["sources", "changes"] as const).map((value) => (
          <ActionMenuItem
            key={value}
            surface={surface}
            onSelect={() => {
              setSelection((current) =>
                current.kind !== "none" && current.sectionId === section.id
                  ? current
                  : { kind: "section", sectionId: section.id },
              );
              dispatchPanel({ type: "OPEN_WORKBENCH", mode: value, compact });
            }}
          >
            <Icon name={value === "sources" ? "Plug02" : "Clock"} aria-hidden />
            {value === "sources" ? "Sources" : "Section changes"}
          </ActionMenuItem>
        ))}
        {canOwn && section.originThreadId ? (
          <ActionMenuItem surface={surface} onSelect={() => setReturnSection(section)}>
            <Icon name="MoveTo" aria-hidden />
            Move back to chat
          </ActionMenuItem>
        ) : null}
        <ActionMenuSeparator surface={surface} />
        <ActionMenuItem
          surface={surface}
          variant="destructive"
          disabled={changing}
          onSelect={() =>
            run(() => rpc.call("project.section.archive", { ...mutation, sectionId: section.id }), {
              message: "Archiving section…",
            })
          }
        >
          <Icon name="Archive" aria-hidden />
          Archive
        </ActionMenuItem>
      </>
    );
  }

  function renderViewMenuItems(view: ProjectView, surface: ActionMenuSurface) {
    return (
      <>
        {canEdit ? (
          <>
            <ActionMenuItem
              surface={surface}
              onSelect={() =>
                setFormModal({
                  kind: "editing",
                  draft: { kind: "rename-view", id: view.id, title: view.title },
                })
              }
            >
              <Icon name="Edit" aria-hidden />
              Rename
            </ActionMenuItem>
            <ActionMenuItem
              surface={surface}
              onSelect={() =>
                setFormModal({
                  kind: "editing",
                  draft: { kind: "view", id: view.id, title: view.title },
                })
              }
            >
              <Icon name="Target" aria-hidden />
              Update to current position
            </ActionMenuItem>
            <ActionMenuItem
              surface={surface}
              disabled={changing}
              onSelect={() => {
                if (!project) return;
                const views = [...project.views];
                const index = views.findIndex((entry) => entry.id === view.id);

                if (index > 0) {
                  const before = views[index - 1];

                  if (before) {
                    views[index - 1] = view;
                    views[index] = before;
                    run(
                      () =>
                        rpc.call("project.view.reorder", {
                          ...mutation,
                          ids: views.map((entry) => entry.id),
                        }),
                      { preview: { views } },
                    );
                  }
                }
              }}
            >
              <Icon name="ArrowUp" aria-hidden />
              Move up
            </ActionMenuItem>
            <ActionMenuItem
              surface={surface}
              disabled={changing}
              onSelect={() =>
                run(() => rpc.call("project.view.home", { ...mutation, id: view.id }), {
                  preview: { homeViewId: view.id },
                })
              }
            >
              <Icon name="Star" aria-hidden />
              Set as home
            </ActionMenuItem>
          </>
        ) : null}
        <ActionMenuItem
          surface={surface}
          onSelect={() => {
            const url = new URL(window.location.href);
            url.pathname = projectHref("canvas", projectId, { kind: "v", id: view.id });
            void navigator.clipboard
              .writeText(url.href)
              .catch(() => setError("The link could not be copied."));
          }}
        >
          <Icon name="Link" aria-hidden />
          Copy link
        </ActionMenuItem>
        {canEdit && !view.id.startsWith("view_overview_") ? (
          <>
            <ActionMenuSeparator surface={surface} />
            <ActionMenuItem
              surface={surface}
              variant="destructive"
              disabled={changing}
              onSelect={() =>
                run(() => rpc.call("project.view.remove", { ...mutation, id: view.id }), {
                  message: "Removing view…",
                })
              }
            >
              <Icon name="Trash2" aria-hidden />
              Remove
            </ActionMenuItem>
          </>
        ) : null}
      </>
    );
  }

  const shownEditorError =
    mode === "changes" && editor.error === editor.historyError ? null : editor.error;

  const accessError = accessState?.error;
  const loadError = accessError ?? projectLoadError ?? error;

  if (accessError?.includes("Canvas not found") || projectLoadError?.includes("Canvas not found"))
    return <CanvasUnavailable onBack={() => navigate.toPluginPanel("p")} />;

  if (level === null || !project)
    return loadError ? (
      <div className="p-6">
        <LoadError
          title="Couldn't load project canvas"
          message={loadError}
          onRetry={accessError ? accessState?.reload : refresh}
        />
      </div>
    ) : (
      <CanvasLoadingSkeleton label="project canvas" />
    );

  const adoptBoardRow = (option: (typeof boardOptions)[number]) => (
    <button
      key={option.threadId}
      type="button"
      className="cnv-project-row"
      disabled={changing}
      onClick={() => adopt(option.threadId, option.title)}
    >
      <Icon name="GridView" className="cnv-project-icon" aria-hidden />
      <span className="flex-1 min-w-0 truncate">{option.title}</span>
      <span className="cnv-project-row-meta">
        {option.nodeCount} {option.nodeCount === 1 ? "module" : "modules"}
      </span>
    </button>
  );

  const emptyState = (
    <div className="cnv-project-empty" onPointerDown={(event) => event.stopPropagation()}>
      <span className="cnv-project-empty-mark" aria-hidden="true">
        <Icon name="GridView" className="cnv-project-icon" aria-hidden />
      </span>
      <h2>{canOwn ? "Start this project’s canvas" : "No sections yet"}</h2>
      {canOwn ? <p>Describe the dashboard you want below, and an agent builds it here.</p> : null}
      {canOwn && boardOptions.length > 0 ? (
        <section className="cnv-project-empty-boards" aria-label="Start from a chat’s board">
          <h3>Or start from a chat’s board</h3>
          {boardOptions.slice(0, 4).map(adoptBoardRow)}
        </section>
      ) : null}
      {canEdit ? (
        <button
          type="button"
          className="cnv-project-quiet-button"
          onClick={() =>
            setFormModal({
              kind: "editing",
              draft: { kind: "section", title: "New section", placeHere: false },
            })
          }
        >
          <Icon name="Plus" className="cnv-project-icon" aria-hidden />
          {canOwn ? "Add an empty section instead" : "Add section"}
        </button>
      ) : null}
    </div>
  );

  const board = (
    <div
      ref={root}
      className={level === "view" ? "cnv-panel cnv-project flex flex-col" : "cnv-panel cnv-project"}
      tabIndex={0}
      role="region"
      aria-label="Project canvas"
      onWheelCapture={cancelNavigationFit}
      onPointerDownCapture={cancelNavigationFit}
      onKeyDownCapture={cancelNavigationFit}
      data-compact-mode={compact ? compactMode : undefined}
      data-crossfade={crossfade}
      onClickCapture={(event) => {
        const href =
          event.target instanceof Element
            ? event.target.closest("a[href]")?.getAttribute("href")
            : null;

        if (href?.startsWith("#canvas-view-")) {
          event.preventDefault();
          jump("v", href.slice("#canvas-view-".length));
        }
      }}
    >
      {level === "view" ? (
        <ViewOnlyBanner ownerName={accessState?.access?.ownerName ?? null} />
      ) : null}
      <div className="cnv-project-toasts">
        {(changeMessage || moving.size > 0) && !saving ? (
          <div className="cnv-project-toast" role="status">
            <Icon name="Loading" className="cnv-project-icon animate-spin" aria-hidden />
            {changeMessage ?? "Saving position…"}
          </div>
        ) : null}
        {pendingView ? (
          <div className="cnv-project-toast" role="status">
            <Icon name="Loading" className="cnv-project-icon animate-spin" aria-hidden />
            Opening {pendingView}…
          </div>
        ) : null}
        {pendingNode ? (
          <div className="cnv-project-toast" role="status">
            <Icon name="Loading" className="cnv-project-icon animate-spin" aria-hidden />
            Finding the linked module…
          </div>
        ) : null}
        {error || projectLoadError || shownEditorError ? (
          <div className="cnv-project-toast" data-tone="destructive" role="alert">
            <Icon name="AlertCircle" className="cnv-project-icon" aria-hidden />
            <span className="min-w-0 overflow-hidden text-ellipsis">
              {error ?? projectLoadError ?? shownEditorError}
            </span>
            <button
              type="button"
              className="cnv-project-toast-action"
              onClick={() => {
                setError(null);
                setProjectLoadError(null);
                editor.clearError();
                refresh();
                refreshBoardsBatch(sections.map((section) => section.id));
              }}
            >
              Reload
            </button>
            <button
              type="button"
              className="cnv-project-icon-button"
              aria-label="Dismiss"
              onClick={() => {
                setError(null);
                setProjectLoadError(null);
                editor.clearError();
              }}
            >
              <Icon name="X" className="cnv-project-icon" aria-hidden />
            </button>
          </div>
        ) : null}
        {canOwn && adopted ? (
          <div className="cnv-project-toast" role="status">
            <Icon name="Check" className="cnv-project-icon" aria-hidden />
            <span className="min-w-0 overflow-hidden text-ellipsis">
              Board added to the project canvas.
            </span>
            <button
              type="button"
              className="cnv-project-toast-action"
              onClick={() => {
                setReturnSection(
                  project.sections.find((section) => section.id === adopted) ?? null,
                );
              }}
            >
              Move back…
            </button>
            <button
              type="button"
              className="cnv-project-icon-button"
              aria-label="Dismiss"
              onClick={() => setAdopted(null)}
            >
              <Icon name="X" className="cnv-project-icon" aria-hidden />
            </button>
          </div>
        ) : null}
        {camera.zoom <= 0.12 && sections.length > 64 && dismissed !== "atlas-cap" ? (
          <div className="cnv-project-toast" role="status">
            <Icon name="Info" className="cnv-project-icon" aria-hidden />
            <span className="min-w-0 overflow-hidden text-ellipsis">
              Showing 64 of {sections.length} sections. Zoom in or open Contents for the rest.
            </span>
            <button
              type="button"
              className="cnv-project-icon-button"
              aria-label="Dismiss"
              onClick={() => setDismissed("atlas-cap")}
            >
              <Icon name="X" className="cnv-project-icon" aria-hidden />
            </button>
          </div>
        ) : null}
      </div>
      {compact ? (
        <div className="cnv-project-mode">
          <div className="cnv-project-segmented" role="group" aria-label="Canvas display">
            <button
              type="button"
              aria-pressed={compactMode === "outline"}
              onClick={() => setCompactMode("outline")}
            >
              Outline
            </button>
            <button
              type="button"
              aria-pressed={compactMode === "board"}
              onClick={() => {
                lastRoute.current = "";
                setCompactMode("board");
              }}
            >
              Board
            </button>
          </div>
          {canEdit && compactMode === "board" ? (
            <button type="button" className="cnv-tool" data-labelled onClick={() => saveView()}>
              <Icon name="Pin" className="cnv-project-icon" aria-hidden />
              <span>Save view</span>
            </button>
          ) : null}
        </div>
      ) : null}
      {outlineVisible ? (
        currentBoard ? (
          <ProjectOutline
            board={currentBoard}
            workspace={outlineWorkspace}
            sources={editor.sources}
            selected={selectedNode}
            onSelect={(nodeId) =>
              setSelection((current) =>
                current.kind === "none"
                  ? current
                  : nodeId === null
                    ? { kind: "section", sectionId: current.sectionId }
                    : { kind: "node", sectionId: current.sectionId, nodeId },
              )
            }
            anchor={{
              kind:
                routeKind === "v"
                  ? (project.views.find((entry) => entry.id === routeId)?.anchorKind ?? "section")
                  : selectedIsland
                    ? "island"
                    : "node",
              id:
                routeKind === "v"
                  ? (project.views.find((entry) => entry.id === routeId)?.anchorId ?? null)
                  : (selectedIsland ?? selectedNode),
              key: `${routeKind}/${routeId}`,
            }}
          >
            <header className="cnv-project-outline-head">
              <h2>{sections.find((entry) => entry.id === selectedSection)?.title}</h2>
              {sections.find((entry) => entry.id === selectedSection)?.question ? (
                <p>{sections.find((entry) => entry.id === selectedSection)?.question}</p>
              ) : null}
            </header>
            {canOwn &&
            project.chats.some(
              (chat) => chat.regionId === selectedSection && chat.state === "open",
            ) ? (
              <section aria-label="Chats" className="cnv-project-outline-chats">
                <h3>Chats</h3>
                {project.chats
                  .filter((chat) => chat.regionId === selectedSection && chat.state === "open")
                  .map((chat) => (
                    <button
                      key={chat.threadId}
                      type="button"
                      className="cnv-project-row"
                      onClick={() => {
                        if (chat.role === "origin") navigate.toThread(chat.threadId);
                        else openChatRoute(chat.threadId);
                      }}
                    >
                      <ChatLabel chat={chat} />
                    </button>
                  ))}
              </section>
            ) : null}
          </ProjectOutline>
        ) : sections.length === 0 ? (
          <div className="cnv-project-outline">{emptyState}</div>
        ) : (
          <div className="cnv-project-outline">
            <p className="my-10 text-muted-foreground text-center">
              {selectedSection
                ? "Opening section…"
                : "Choose a section in Contents to read it here."}
            </p>
          </div>
        )
      ) : null}
      <ResourceContextMenu
        label="Project canvas"
        items={[
          ...(canEdit
            ? [
                {
                  label: "New section",
                  icon: "Plus" as const,
                  onSelect: () =>
                    setFormModal({
                      kind: "editing",
                      draft: { kind: "section", title: "New section", placeHere: false },
                    }),
                },
              ]
            : []),
          {
            label: "Fit all sections",
            icon: "Maximize2",
            onSelect: () => commands.current?.fit(),
          },
        ]}
        shouldOpen={(event) =>
          isContainerContextMenuTarget(event.target, "[data-project-section-id]")
        }
      >
        <div
          className={level === "view" ? "cnv-project-world flex-1" : "cnv-project-world"}
          hidden={outlineVisible}
        >
          <WorldSurface
            nodes={aggregate.nodes}
            layout={aggregate.layout}
            {...projectSurfaceOptions}
            fitBounds={fitProjectSurface}
            initialViewport={camera}
            onViewportLive={handleViewportLive}
            onViewportChange={updateCamera}
            onInteractingChange={pauseController.setPaused}
            onSelect={() => {
              setSelection((current) =>
                current.kind === "node"
                  ? { kind: "section", sectionId: current.sectionId }
                  : current,
              );
            }}
            onCommands={(value) => {
              commands.current = value;
            }}
            render={(viewport) => (
              <>
                {(viewport.zoom <= 0.12 ? atlasSections : sections).map((section) => {
                  const rect = sectionRect(section);
                  const board = boards.get(section.id);

                  const renderLayer =
                    board !== undefined &&
                    viewport.zoom > 0.12 &&
                    (cullWindow === null ||
                      selectedSection === section.id ||
                      intersects(rect, cullWindow));

                  return (
                    <ContextMenu key={section.id} modal={false}>
                      <ContextMenuTrigger asChild>
                        <div
                          data-project-section-id={section.id}
                          onContextMenuCapture={(event) => {
                            const element = event.target instanceof Element ? event.target : null;

                            const nodeId = element
                              ?.closest("[data-node-id]")
                              ?.getAttribute("data-node-id");

                            const islandId = element
                              ?.closest("[data-island-id]")
                              ?.getAttribute("data-island-id");

                            const anchor = nodeId
                              ? { kind: "node" as const, id: nodeId }
                              : islandId
                                ? { kind: "island" as const, id: islandId }
                                : null;

                            setSelection((current) =>
                              current.kind !== "none" && current.sectionId === section.id
                                ? current
                                : { kind: "section", sectionId: section.id },
                            );
                            setViewAnchorState({ sectionId: section.id, anchor });
                          }}
                        >
                          <section
                            className="cnv-project-section"
                            data-atlas={viewport.zoom <= 0.12}
                            data-selected={selectedSection === section.id}
                            style={{
                              left: rect.x - 24,
                              top: rect.y - 72,
                              width: rect.width + 48,
                              height: rect.height + 96,
                            }}
                            aria-label={section.title}
                            onDoubleClick={() => jump("s", section.id)}
                          >
                            <header
                              onPointerDown={
                                canEdit ? (event) => moveSection(event, section) : undefined
                              }
                            >
                              <button
                                type="button"
                                className="cnv-project-section-title"
                                tabIndex={-1}
                                title="Go to this section"
                                onClick={() => jump("s", section.id)}
                              >
                                {section.title}
                              </button>
                              {section.locked ? (
                                <span
                                  className="cnv-project-badge"
                                  title="Agents can read this section but cannot change it"
                                >
                                  <Icon name="Lock" className="cnv-project-icon" aria-hidden />
                                  Locked
                                </span>
                              ) : null}
                              <span className="flex-1 min-w-0 truncate text-muted-foreground">
                                {section.question}
                              </span>
                              {(sectionSources.get(section.id)?.length ?? 0) > 0 ? (
                                <span
                                  className="cnv-project-badge"
                                  data-tone={
                                    sourceFreshness(sectionSources.get(section.id) ?? []) ===
                                    "Source needs attention"
                                      ? "attention"
                                      : undefined
                                  }
                                >
                                  {sourceFreshness(sectionSources.get(section.id) ?? [])}
                                </span>
                              ) : null}
                              {canOwn &&
                                (() => {
                                  const count = project.chats.filter(
                                    (chat) =>
                                      chat.regionId === section.id &&
                                      chat.state === "open" &&
                                      chat.role === "spawned",
                                  ).length;

                                  return count > 0 ? (
                                    <span
                                      className="cnv-project-badge"
                                      title={`${count} open ${count === 1 ? "chat" : "chats"} here`}
                                    >
                                      <Icon
                                        name="MessageSquare"
                                        className="cnv-project-icon"
                                        aria-hidden
                                      />
                                      {count} {count === 1 ? "chat" : "chats"}
                                    </span>
                                  ) : null;
                                })()}
                              {canEdit ? (
                                <DropdownMenu>
                                  <DropdownMenuTrigger asChild>
                                    <button
                                      type="button"
                                      className="cnv-project-icon-button"
                                      data-section-menu-trigger={section.id}
                                      aria-label={`Menu for ${section.title}`}
                                      title="Section options"
                                      onClick={() => {
                                        setSelection((current) =>
                                          current.kind !== "none" &&
                                          current.sectionId === section.id
                                            ? current
                                            : { kind: "section", sectionId: section.id },
                                        );
                                      }}
                                    >
                                      <Icon
                                        name="MoreHorizontal"
                                        className="cnv-project-icon"
                                        aria-hidden
                                      />
                                    </button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent
                                    size="wide"
                                    align="end"
                                    aria-label={truncateMenuLabel(
                                      `${section.title || "Section"} actions`,
                                    )}
                                  >
                                    {renderSectionMenuItems(section, null, "dropdown")}
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              ) : null}
                            </header>
                            {!board || sectionErrors.has(section.id) ? (
                              <CanvasLoadStatus
                                label={section.title}
                                error={sectionErrors.get(section.id)}
                                onRetry={() => {
                                  void refreshBoard(section.id);
                                }}
                              />
                            ) : null}
                            {viewport.zoom <= 0.12 ? (
                              <div className="cnv-project-atlas">
                                <h2>{section.title}</h2>
                                <p>
                                  {board?.nodes.find(
                                    (node) =>
                                      effectiveGeometry
                                        .get(section.id)
                                        ?.layer.emphases.get(node.id) === "lead",
                                  )?.body ?? section.question}
                                </p>
                              </div>
                            ) : null}
                          </section>
                          {renderLayer ? (
                            <ProjectSectionLayer
                              section={section}
                              board={board}
                              inView={intersects(rect, viewportRect)}
                              zoom={viewport.zoom}
                              detail={cameraDetail}
                              viewportWindow={viewportWindow}
                              cullWindow={cullWindow}
                              interacting={false}
                              selected={selectedSection === section.id ? selectedNode : null}
                              workspace={emptyWorkspace}
                              sources={
                                selectedSection === section.id ? editor.sources : emptySources
                              }
                              onSelectIsland={selectLayerIsland}
                              onGeometry={onGeometry}
                              onSources={onSources}
                              onSelect={selectLayerNode}
                              onMoveNode={
                                canEdit && !moving.has(section.id) ? moveLayerNode : undefined
                              }
                              onMoveIsland={
                                canEdit && !moving.has(section.id) ? moveLayerIsland : undefined
                              }
                            />
                          ) : null}
                        </div>
                      </ContextMenuTrigger>
                      <ContextMenuContent
                        size="wide"
                        aria-label={truncateMenuLabel(`${section.title || "Section"} actions`)}
                      >
                        {renderSectionMenuItems(section, viewAnchorFor(section.id), "context")}
                      </ContextMenuContent>
                    </ContextMenu>
                  );
                })}
              </>
            )}
            overlay={(viewport, detail) => (
              <>
                {viewport.zoom > 0.12 && (detail === "overview" || detail === "map") ? (
                  <div className="cnv-island-labels" data-visible="true">
                    {sections.flatMap((section) =>
                      (effectiveGeometry.get(section.id)?.layer.layout.islands ?? []).map(
                        (frame) => {
                          const labelKey = `${section.id}:${frame.id}`;
                          const lx = viewport.x + (frame.rect.x + 24) * viewport.zoom;
                          const ly = viewport.y + (frame.rect.y + 24) * viewport.zoom;

                          return (
                            <button
                              key={labelKey}
                              ref={(el) => {
                                if (el)
                                  islandLabelRefs.current.set(labelKey, {
                                    el,
                                    x: frame.rect.x,
                                    y: frame.rect.y,
                                    width: frame.rect.width,
                                  });
                                else islandLabelRefs.current.delete(labelKey);
                              }}
                              type="button"
                              className="cnv-island-label"
                              data-accent={frame.accent}
                              style={{
                                transform: `translate3d(${lx}px, ${ly}px, 0)`,
                                maxWidth: Math.max(180, (frame.rect.width - 48) * viewport.zoom),
                              }}
                              onPointerDown={(event) => event.stopPropagation()}
                              onClick={() => {
                                setSelection((current) =>
                                  current.kind !== "none" && current.sectionId === section.id
                                    ? current
                                    : { kind: "section", sectionId: section.id },
                                );
                                show(frame.rect);
                              }}
                            >
                              <span className="cnv-island-label-title">
                                <span className="cnv-island-pip" aria-hidden="true" />
                                {frame.island.title}
                              </span>
                            </button>
                          );
                        },
                      ),
                    )}
                  </div>
                ) : null}
                {fullScreen ? (
                  <button
                    type="button"
                    className="cnv-project-exit"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() => changeFullscreen(false)}
                  >
                    <Icon name="Minimize2" className="cnv-project-icon" aria-hidden />
                    Exit full screen
                  </button>
                ) : null}
                {sections.length === 0 ? emptyState : null}
              </>
            )}
          />
        </div>
      </ResourceContextMenu>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {routeKind === "v"
          ? `${project.views.find((entry) => entry.id === routeId)?.title ?? "View"}, ${currentBoard ? `${currentBoard.nodes.length} modules` : "Loading modules"}, ${sourceFreshness(editor.sources)}`
          : ""}
      </div>
      {canOwn ? (
        <ProjectChatSurface
          project={project}
          camera={camera}
          size={size}
          target={chatTarget}
          sectionRects={sectionRectsMap}
          openThreadId={openChat}
          filterActive={historyChat !== null && historyChat === openChat}
          changedNodes={chatChanges.flatMap((change) => {
            const rect = effectiveGeometry
              .get(change.sectionId)
              ?.layer.layout.nodes.get(change.nodeId);

            return rect ? [{ sectionId: change.sectionId, nodeId: change.nodeId, rect }] : [];
          })}
          onRegisterCameraSync={registerChatCameraSync}
          onOpen={openChatRoute}
          onClose={() => {
            setOpenChat(null);

            if (routeKind === "c")
              navigate.toPluginPanel("p", { subPath: projectId, replace: true });
          }}
          onCreated={(threadId) => {
            refresh();
            openChatRoute(threadId);
          }}
          onJumpNode={jumpNode}
          onChanges={(sectionId, threadId) => {
            setSelection((current) =>
              current.kind !== "none" && current.sectionId === sectionId
                ? current
                : { kind: "section", sectionId },
            );
            dispatchPanel({
              type: "OPEN_WORKBENCH",
              mode: "changes",
              historyChat: historyChat === threadId ? null : threadId,
              compact,
            });
          }}
        />
      ) : null}
      <ProjectDrawer
        open={contents}
        onOpenChange={setContents}
        label="Contents"
        className="cnv-project-contents"
      >
        <div className="cnv-project-panel-head">
          <strong>{compact && projectName ? `${projectName} · Contents` : "Contents"}</strong>
          <button
            type="button"
            className="cnv-project-icon-button"
            aria-label="Close Contents"
            title="Close (C)"
            onClick={() => setContents(false)}
          >
            <Icon name="X" className="cnv-project-icon" aria-hidden />
          </button>
        </div>
        <label className="cnv-project-search">
          <Icon name="Search" className="cnv-project-icon" aria-hidden />
          <input
            aria-label={canOwn ? "Find a section, view or canvas" : "Find a section or view"}
            placeholder={canOwn ? "Find a section, view or canvas" : "Find a section or view"}
            value={search}
            onChange={(event) => dispatchPanel({ type: "SET_SEARCH", search: event.target.value })}
          />
        </label>
        <ProjectContentsTree>
          {project.views
            .filter(
              (view) =>
                view.title.toLowerCase().includes(search.toLowerCase()) &&
                !(
                  view.id !== project.homeViewId &&
                  sectionOwnView(view) &&
                  sections.some(
                    (section) => section.id === view.regionId && section.title === view.title,
                  )
                ),
            )
            .map((view) => ({ view, index: project.views.indexOf(view) }))
            .map(({ view, index }) => (
              <ContextMenu key={view.id} modal={false}>
                <ContextMenuTrigger asChild>
                  <div
                    role="treeitem"
                    tabIndex={-1}
                    aria-label={view.title}
                    aria-selected={routeKind === "v" && routeId === view.id}
                    className="cnv-project-view-row"
                  >
                    <ProjectBoardRow
                      paneTitle={view.title}
                      subPath={projectPath(projectId, { kind: "v", id: view.id })}
                      type="button"
                      tabIndex={-1}
                      className="cnv-project-row"
                      title={index < 9 && search === "" ? `Jump here (${index + 1})` : "Jump here"}
                      onOpen={() => jump("v", view.id)}
                    >
                      <Icon
                        name={project.homeViewId === view.id ? "Star" : "Pin"}
                        className="cnv-project-icon"
                        aria-hidden
                      />
                      <span className="flex-1 min-w-0 truncate">{view.title}</span>
                      {project.homeViewId === view.id ? (
                        <span className="flex-none px-1.5 rounded-full bg-muted text-muted-foreground text-2xs leading-[18px]">
                          Home
                        </span>
                      ) : null}
                      {view.createdBy !== "human" && view.createdBy !== "system" ? (
                        <span className="flex-none px-1.5 rounded-full bg-muted text-muted-foreground text-2xs leading-[18px]">
                          Agent
                        </span>
                      ) : null}
                    </ProjectBoardRow>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          className="cnv-project-row-menu"
                          aria-label={`Options for ${view.title}`}
                          title="View options"
                        >
                          <Icon name="MoreHorizontal" className="cnv-project-icon" aria-hidden />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent
                        size="wide"
                        align="end"
                        aria-label={truncateMenuLabel(`${view.title} actions`)}
                      >
                        {renderViewMenuItems(view, "dropdown")}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </ContextMenuTrigger>
                <ContextMenuContent
                  size="wide"
                  aria-label={truncateMenuLabel(`${view.title} actions`)}
                >
                  {renderViewMenuItems(view, "context")}
                </ContextMenuContent>
              </ContextMenu>
            ))}
          {sections
            .filter((section) => section.title.toLowerCase().includes(search.toLowerCase()))
            .map((section) => (
              <details
                key={section.id}
                role="treeitem"
                tabIndex={-1}
                aria-label={section.title}
                aria-expanded={false}
                className="cnv-project-section-row"
                onToggle={(event) =>
                  event.currentTarget.setAttribute(
                    "aria-expanded",
                    String(event.currentTarget.open),
                  )
                }
              >
                <summary tabIndex={-1}>
                  <Icon name="ChevronRight" className="cnv-project-row-caret" aria-hidden />
                  <ProjectBoardRow
                    paneTitle={section.title}
                    subPath={projectPath(projectId, { kind: "s", id: section.id })}
                    type="button"
                    className="cnv-project-row"
                    tabIndex={-1}
                    data-current={selectedSection === section.id || undefined}
                    aria-current={selectedSection === section.id || undefined}
                    title="Go to this section"
                    onOpen={() => jump("s", section.id)}
                  >
                    <Icon name="Layers" className="cnv-project-icon" aria-hidden />
                    <span className="flex-1 min-w-0 truncate">{section.title}</span>
                  </ProjectBoardRow>
                </summary>
                <div role="group">
                  {effectiveGeometry.get(section.id)?.layer.layout.islands.map((frame) => (
                    <ResourceContextMenu
                      key={frame.id}
                      label={frame.island.title}
                      items={[
                        {
                          label: "Show group",
                          icon: "Maximize2",
                          onSelect: () => {
                            setSelection({
                              kind: "island",
                              sectionId: section.id,
                              islandId: frame.id,
                            });

                            if (compact) {
                              setCompactMode("outline");
                              setContents(false);
                            }

                            show(frame.rect);
                          },
                        },
                        {
                          label: "Copy title",
                          icon: "Copy",
                          onSelect: () =>
                            void experimental_copyToClipboard({ text: frame.island.title }),
                        },
                      ]}
                    >
                      <button
                        role="treeitem"
                        tabIndex={-1}
                        type="button"
                        className="cnv-project-row"
                        onClick={() => {
                          setSelection({
                            kind: "island",
                            sectionId: section.id,
                            islandId: frame.id,
                          });

                          if (compact) {
                            setCompactMode("outline");
                            setContents(false);
                          }

                          show(frame.rect);
                        }}
                      >
                        <span
                          className="cnv-island-pip"
                          data-accent={frame.accent}
                          aria-hidden="true"
                        />
                        <span className="flex-1 min-w-0 truncate">{frame.island.title}</span>
                      </button>
                    </ResourceContextMenu>
                  ))}
                  {canOwn &&
                    project.chats
                      .filter((chat) => chat.regionId === section.id && chat.state === "open")
                      .map((chat) => (
                        <ResourceContextMenu
                          key={chat.threadId}
                          label="Chat actions"
                          items={[
                            {
                              label: "Open chat",
                              icon: "ArrowUpRight",
                              onSelect: () => {
                                if (chat.role === "spawned") openChatRoute(chat.threadId);
                                else navigate.toThread(chat.threadId);
                              },
                            },
                            {
                              label: "Copy thread ID",
                              icon: "Copy",
                              onSelect: () =>
                                void experimental_copyToClipboard({ text: chat.threadId }),
                            },
                          ]}
                        >
                          <button
                            role="treeitem"
                            tabIndex={-1}
                            type="button"
                            className="cnv-project-row"
                            onClick={() => {
                              if (chat.role === "spawned") openChatRoute(chat.threadId);
                              else navigate.toThread(chat.threadId);
                            }}
                          >
                            <ChatLabel chat={chat} />
                          </button>
                        </ResourceContextMenu>
                      ))}
                </div>
              </details>
            ))}
          {canOwn ? (
            <OtherCanvases
              canvases={others.canvases}
              loading={others.loading}
              error={others.error}
              searching={search !== ""}
              onOpen={(id) => navigate.toPluginPanel("p", { subPath: `${id}/h` })}
              onRetry={others.retry}
            />
          ) : null}
        </ProjectContentsTree>
        {search !== "" &&
        others.canvases.length === 0 &&
        !project.views.some((view) => view.title.toLowerCase().includes(search.toLowerCase())) &&
        !sections.some((section) => section.title.toLowerCase().includes(search.toLowerCase())) ? (
          <p className="mt-0.5 mx-2 mb-1.5 text-muted-foreground text-xs">
            Nothing matches “{search}”.
          </p>
        ) : null}
        {canEdit ? (
          <div className="flex flex-col gap-px mt-1.5 pt-1.5 border-t border-border">
            <button
              type="button"
              className="cnv-project-quiet-button"
              onClick={() =>
                setFormModal({
                  kind: "editing",
                  draft: { kind: "section", title: "New section", placeHere: false },
                })
              }
            >
              <Icon name="Plus" className="cnv-project-icon" aria-hidden />
              Add section
            </button>
            {canOwn ? (
              <button
                type="button"
                className="cnv-project-quiet-button"
                aria-expanded={picker}
                onClick={() => setPicker((open) => !open)}
              >
                <Icon name="GridView" className="cnv-project-icon" aria-hidden />
                Add a chat’s board
              </button>
            ) : null}
          </div>
        ) : null}
        {canOwn && picker ? (
          <div className="cnv-project-board-picker">
            <strong>Choose a chat board</strong>
            {boardOptions.length === 0 ? (
              <p className="mt-0.5 mx-2 mb-1.5 text-muted-foreground text-xs">
                No chat in this project has a board yet.
              </p>
            ) : (
              boardOptions.map(adoptBoardRow)
            )}
          </div>
        ) : null}
        {project.sections.some((section) => section.archivedAt !== null) ? (
          <details className="cnv-project-panel-group">
            <summary>
              <Icon name="ChevronRight" className="cnv-project-row-caret" aria-hidden />
              Archived sections
              <span className="cnv-project-row-meta">
                {project.sections.filter((section) => section.archivedAt !== null).length}
              </span>
            </summary>
            {project.sections
              .filter((section) => section.archivedAt !== null)
              .map((section) => (
                <ResourceContextMenu
                  key={section.id}
                  label={section.title}
                  items={[
                    ...(canEdit
                      ? [
                          {
                            label: "Restore section",
                            disabled: changing,
                            icon: "RotateCcw" as const,
                            onSelect: () =>
                              run(() =>
                                rpc.call("project.section.restore", {
                                  ...mutation,
                                  sectionId: section.id,
                                }),
                              ),
                          },
                        ]
                      : []),
                    {
                      label: "Copy title",
                      icon: "Copy",
                      onSelect: () => void experimental_copyToClipboard({ text: section.title }),
                    },
                  ]}
                  shouldOpen={(event) => isContainerContextMenuTarget(event.target)}
                >
                  <div className="cnv-project-row" data-static>
                    <Icon name="Archive" className="cnv-project-icon" aria-hidden />
                    <span className="flex-1 min-w-0 truncate">{section.title}</span>
                    {canEdit ? (
                      <button
                        type="button"
                        className="cnv-project-toast-action"
                        disabled={changing}
                        onClick={() =>
                          run(() =>
                            rpc.call("project.section.restore", {
                              ...mutation,
                              sectionId: section.id,
                            }),
                          )
                        }
                      >
                        Restore
                      </button>
                    ) : null}
                  </div>
                </ResourceContextMenu>
              ))}
          </details>
        ) : null}
        {canOwn && project.chats.some((chat) => chat.state === "resolved") ? (
          <details className="cnv-project-panel-group">
            <summary>
              <Icon name="ChevronRight" className="cnv-project-row-caret" aria-hidden />
              Resolved chats
              <span className="cnv-project-row-meta">
                {project.chats.filter((chat) => chat.state === "resolved").length}
              </span>
            </summary>
            {project.chats
              .filter((chat) => chat.state === "resolved")
              .map((chat) => (
                <button
                  key={chat.threadId}
                  type="button"
                  className="cnv-project-row"
                  title="Open this chat"
                  onClick={() => navigate.toThread(chat.threadId)}
                >
                  <ChatLabel chat={chat} />
                </button>
              ))}
          </details>
        ) : null}
      </ProjectDrawer>
      {canOwn && returnSection ? (
        <ReturnBoard
          projectId={projectId}
          sectionId={returnSection.id}
          onClose={() => setReturnSection(null)}
          onReturned={() => {
            setReturnSection(null);
            setAdopted(null);
            refresh();
          }}
        />
      ) : null}
      <ProjectDrawer
        open={form !== null}
        onOpenChange={(open) => {
          if (!open) setFormModal({ kind: "closed" });
        }}
        label="Save canvas item"
        className="cnv-project-form"
      >
        {form ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <strong className="cnv-project-form-title">
              {form.kind === "view"
                ? form.id
                  ? "Update this view"
                  : "Save this view"
                : form.kind === "rename-view"
                  ? "Rename view"
                  : form.kind === "rename"
                    ? "Rename section"
                    : "New section"}
            </strong>
            {form.kind === "view" && form.id ? (
              <p className="cnv-project-form-hint">It will show what you see now.</p>
            ) : null}
            <label className="cnv-project-field">
              <span>
                {form.kind === "view" || form.kind === "rename-view" ? "View name" : "Section name"}
              </span>
              <input
                className="cnv-input"
                value={form.title}
                autoFocus
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) =>
                  setFormModal((current) =>
                    current.kind === "editing"
                      ? { kind: "editing", draft: { ...current.draft, title: event.target.value } }
                      : current,
                  )
                }
                maxLength={200}
                required
              />
            </label>
            {form.kind === "section" ? (
              <label className="flex items-center gap-2 text-muted-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.placeHere}
                  onChange={(event) =>
                    setFormModal((current) =>
                      current.kind === "editing" && current.draft.kind === "section"
                        ? {
                            kind: "editing",
                            draft: { ...current.draft, placeHere: event.target.checked },
                          }
                        : current,
                    )
                  }
                />
                Place it where I am looking
              </label>
            ) : null}
            <div className="flex justify-end gap-1.5 mt-1">
              <button
                type="button"
                className="cnv-project-quiet-button"
                onClick={() => setFormModal({ kind: "closed" })}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="cnv-project-primary-button"
                disabled={changing || saving || form.title.trim() === ""}
                title={form.title.trim() === "" ? "Enter a name first" : undefined}
              >
                {saving ? "Saving…" : form.kind === "section" ? "Add section" : "Save"}
              </button>
            </div>
          </form>
        ) : null}
      </ProjectDrawer>
      <ProjectDrawer
        open={showJournal}
        onOpenChange={(open) => dispatchPanel({ type: "SET_JOURNAL", open, compact })}
        label="Project changes"
        className="cnv-project-journal"
      >
        <div className="cnv-project-panel-head">
          <strong>Project changes</strong>
          <button
            type="button"
            className="cnv-project-icon-button"
            aria-label="Close Project Changes"
            onClick={() => dispatchPanel({ type: "SET_JOURNAL", open: false, compact })}
          >
            <Icon name="X" className="cnv-project-icon" aria-hidden />
          </button>
        </div>
        <p className="mt-0.5 mx-2 mb-1.5 text-muted-foreground text-xs">
          Changes inside a section are in that section’s menu.
        </p>
        {journal.length === 0 ? (
          <p className="my-4 mx-2 text-muted-foreground text-center">No project changes yet.</p>
        ) : (
          <ol className="cnv-project-journal-list">
            {journal.map((entry) => (
              <li key={entry.id} data-state={entry.state}>
                <span className="cnv-project-journal-text">
                  <span>{entry.label}</span>
                  <span className="cnv-project-row-meta">
                    {entry.actor === "human"
                      ? "You"
                      : entry.actor === "system"
                        ? "Canvas"
                        : "An agent"}{" "}
                    · {ago(entry.createdAt)}
                    {entry.state === "undone" ? " · undone" : ""}
                  </span>
                </span>
                {canEdit ? (
                  entry.state === "applied" ? (
                    <button
                      type="button"
                      className="cnv-project-toast-action"
                      disabled={changing}
                      onClick={() =>
                        run(() => rpc.call("project.undo", { ...mutation, changeId: entry.id }), {
                          history: false,
                          message: "Undoing change…",
                        })
                      }
                    >
                      <Icon name="ArrowTurnBackward" className="cnv-project-icon" aria-hidden />
                      Undo
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="cnv-project-toast-action"
                      disabled={changing}
                      onClick={() =>
                        run(() => rpc.call("project.redo", { ...mutation, changeId: entry.id }), {
                          history: false,
                          message: "Redoing change…",
                        })
                      }
                    >
                      <Icon name="ArrowTurnForward" className="cnv-project-icon" aria-hidden />
                      Redo
                    </button>
                  )
                ) : null}
              </li>
            ))}
          </ol>
        )}
      </ProjectDrawer>
      <ProjectDrawer
        open={mode !== null && currentBoard !== null && selectedSection !== null}
        onOpenChange={(open) => {
          if (!open) dispatchPanel({ type: "CLOSE_WORKBENCH" });
        }}
        label={
          mode === "sources" ? "Sources" : mode === "changes" ? "Section changes" : "Module details"
        }
        className="cnv-project-workbench"
      >
        {mode && currentBoard && selectedSection ? (
          <EditorWorkbench
            threadId={selectedSection}
            mode={mode}
            onMode={(nextMode) =>
              dispatchPanel({ type: "OPEN_WORKBENCH", mode: nextMode, compact })
            }
            onClose={() => dispatchPanel({ type: "CLOSE_WORKBENCH" })}
            board={currentBoard}
            historyError={editor.historyError}
            selectedNode={currentBoard.nodes.find((node) => node.id === selectedNode) ?? null}
            selectedIsland={
              currentBoard.composition
                ? (islandGroups(currentBoard.composition.root).find(
                    (island) => island.id === selectedIsland,
                  ) ?? null)
                : null
            }
            sources={editor.sources}
            history={
              historyChat !== null && editor.history !== null
                ? {
                    ...editor.history,
                    entries: editor.history.entries.filter((entry) =>
                      chatChanges.some(
                        (change) =>
                          change.sectionId === selectedSection && change.changeId === entry.id,
                      ),
                    ),
                  }
                : editor.history
            }
            busy={editor.busy}
            actions={editor.actions}
            onSelectNode={(nodeId) =>
              setSelection((current) =>
                current.kind === "none"
                  ? current
                  : { kind: "node", sectionId: current.sectionId, nodeId },
              )
            }
          />
        ) : null}
      </ProjectDrawer>
    </div>
  );

  return fullScreen ? (
    <CanvasFullScreen
      opener={fullscreenOpener.current}
      label="Project canvas"
      onClose={() => changeFullscreen(false)}
    >
      {board}
    </CanvasFullScreen>
  ) : (
    board
  );
}
