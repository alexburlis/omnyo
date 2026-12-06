import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { JsonValue } from "@omnyo/plugin-sdk";
import {
  experimental_matchesShortcutKey as matchesShortcutKey,
  type ExperimentalViewStateSlot,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { DelayedLoading } from "@/components/ui/delayed-loading";
import { EmptyStateBlock } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type {
  WorkItem,
  WorkLedger,
  WorkSession,
  WorkStage,
} from "../../shared/work-contract";
import type { WorkRoute } from "../../shell/routes";
import { WORK_STAGES } from "../../work/stage";
import {
  WorkBoard,
  type WorkBoardGroup,
  type WorkScrollHandle,
  type WorkScrollSnapshot,
} from "./board";
import {
  WORK_COPY,
  WORK_VIEW_LABELS,
  filteredCountLabel,
  itemsCountLabel,
  removeScopeLabel,
  workTitle,
} from "./copy";
import { WorkHeader, type ScopeChip } from "./header";
import { WORK_FOCUS_SCOPE_CLASS, WORK_OUTLINE_SOLID_CLASS } from "./focus";
import {
  bareShortcutAllowed,
  hasOpenOverlay,
  isEditableTarget,
  useInteractionInside,
} from "./keys";
import { WorkList } from "./list";
import type { WorkItemMenuActions } from "./menu";
import {
  EMPTY_FILTERS,
  activeFilterCount,
  groupLanes,
  groupWorkItems,
  hiddenStages,
  matchesFilters,
  matchesSearch,
  paneMode,
  sortWorkItems,
  WORK_SEARCH_LIMIT,
  type PaneMode,
  type WorkMilestoneInfo,
} from "./model";
import { toggleStage, type WorkViewPreferenceState } from "./preferences";
import { WorkRail } from "./rail";
import type { FocusRequest } from "./roving";

/** The Work view's position for one history entry. */
export interface WorkViewSnapshot {
  [key: string]: JsonValue;
  version: 1;
  search: string;
  left: number;
  tops: Record<string, number>;
  stage: WorkStage | null;
  /** Items each board lane had expanded to, by lane scope; lanes at the first page are left out. */
  shown: Record<string, number>;
  /** Scroll offset of the open item's panel; 0 when no item is open. */
  detail: number;
}

function isNumberRecord(value: JsonValue | undefined): boolean {
  return (
    value !== undefined &&
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.values(value).every(
      (entry) => typeof entry === "number" && Number.isFinite(entry),
    )
  );
}

export function isWorkViewSnapshot(
  value: JsonValue,
): value is WorkViewSnapshot {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const { version, search, left, tops, stage, shown, detail } = value;

  return (
    version === 1 &&
    typeof search === "string" &&
    typeof left === "number" &&
    Number.isFinite(left) &&
    isNumberRecord(tops) &&
    isNumberRecord(shown) &&
    typeof detail === "number" &&
    Number.isFinite(detail) &&
    (stage === null || WORK_STAGES.some((entry) => entry === stage))
  );
}

export type WorkViewState = ExperimentalViewStateSlot<WorkViewSnapshot>;

/** Room for one snapshot: the host stores at most 4,096 characters and throws beyond that. */
const SNAPSHOT_BUDGET = 3_800;

function withoutFirstKey(record: Record<string, number>) {
  return Object.fromEntries(Object.entries(record).slice(1));
}

/**
 * The snapshot trimmed to what the host can store. Only a board with a great
 * many scrolled or expanded lanes outgrows it; the lanes touched first lose
 * their offset, then their expansion, and the search and the rest are kept.
 */
export function fitWorkViewSnapshot(
  snapshot: WorkViewSnapshot,
): WorkViewSnapshot {
  let fitted = snapshot;

  while (JSON.stringify(fitted).length > SNAPSHOT_BUDGET) {
    if (Object.keys(fitted.tops).length > 0)
      fitted = { ...fitted, tops: withoutFirstKey(fitted.tops) };
    else if (Object.keys(fitted.shown).length > 0)
      fitted = { ...fitted, shown: withoutFirstKey(fitted.shown) };
    else break;
  }

  return fitted;
}

const EMPTY_SCROLL: WorkScrollSnapshot = {
  left: 0,
  tops: {},
  stage: null,
  shown: {},
};

function githubReason(github: WorkSession["github"]): string {
  if (github.status === "gh_missing") return WORK_COPY.githubMissing;

  if (github.status === "gh_signed_out") return WORK_COPY.githubSignedOut;

  return github.message ?? WORK_COPY.prUnavailable;
}

/** Measures the pane, because Work panes can sit beside other panes. */
function usePaneMode(override: PaneMode | undefined) {
  const ref = useRef<HTMLElement>(null);
  const [mode, setMode] = useState<PaneMode>(override ?? "wide");

  useLayoutEffect(() => {
    if (override) return;
    const element = ref.current;

    if (!element) return;

    const measure = () =>
      setMode(paneMode(element.getBoundingClientRect().width));

    measure();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);

    return () => observer.disconnect();
  }, [override]);

  return { ref, mode: override ?? mode };
}

function Notice({
  children,
  tone = "neutral",
  action,
}: {
  children: ReactNode;
  tone?: "neutral" | "error";
  action?: ReactNode;
}) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn(
        "flex min-h-8 shrink-0 items-center gap-2 border-b border-border-hairline px-4 py-1 text-xs",
        tone === "error" ? "text-destructive-text" : "text-muted-foreground",
      )}
      data-work-notice=""
    >
      <Icon
        name={tone === "error" ? "AlertCircle" : "AlertTriangle"}
        aria-hidden="true"
        className="size-3.5 shrink-0"
      />
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {action}
    </div>
  );
}

export interface WorkPageActions extends Omit<WorkItemMenuActions, "onOpen"> {
  onNewItem: () => void;
  onConnectDeploySource: () => void;
  onOpenDeploySource: () => void;
}

export interface WorkPageProps {
  route: WorkRoute;
  /** Filter and layout changes pass `replace`, so they rewrite the current history entry. */
  onRouteChange: (route: WorkRoute, options?: { replace?: boolean }) => void;
  session: WorkSession | undefined;
  ledger: {
    data: WorkLedger | undefined;
    error: string | null;
    refresh: () => void;
    /** A read for the current route is in flight; old data may still show. */
    isLoading?: boolean;
  };
  /** This view's Display settings. */
  display: WorkViewPreferenceState;
  /** Every milestone in summary order, for grouping, the Milestone filter and the scope chip. */
  milestones: readonly WorkMilestoneInfo[];
  scopeProject: { name: string; color: string | null } | null;
  now: number;
  actions: WorkPageActions;
  renderInspector: (close: () => void) => ReactNode;
  /** The history entry's saved position; the app passes the host slot, stories leave it out. */
  viewState?: WorkViewState;
  initialSearch?: string;
  /** Stories pin a mode; the app measures the pane. */
  modeOverride?: PaneMode;
}

export function WorkPage({
  route,
  onRouteChange,
  session,
  ledger,
  display,
  milestones,
  scopeProject,
  now,
  actions,
  renderInspector,
  viewState,
  initialSearch = "",
  modeOverride,
}: WorkPageProps) {
  const idBase = useId().replace(/:/g, "");
  const { ref: rootRef, mode } = usePaneMode(modeOverride);
  const searchRef = useRef<HTMLInputElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<string | null>(null);
  const boardHandle = useRef<WorkScrollHandle>(null);
  const listHandle = useRef<WorkScrollHandle>(null);
  const restoreRef = useRef<WorkViewSnapshot | null>(null);
  const restoreKeyRef = useRef<string | null>(null);
  const searchAwaitedRef = useRef<WorkViewSnapshot | null>(null);
  const lastScrollRef = useRef<WorkScrollSnapshot>(EMPTY_SCROLL);
  const inspectorRef = useRef<HTMLDivElement>(null);
  const detailItemRef = useRef(route.itemKey);
  const detailTopRef = useRef(0);
  const detailRestoreRef = useRef<number | null>(null);
  /** Set while the panel's own Close runs, which may go back in history and must leave the board where it is. */
  const closingRef = useRef(false);

  const [search, setSearch] = useState(() => {
    const saved = viewState?.read() ?? null;
    restoreRef.current = saved;
    detailTopRef.current = saved?.detail ?? 0;

    return (saved?.search ?? initialSearch).slice(0, WORK_SEARCH_LIMIT);
  });

  const [searchOpen, setSearchOpen] = useState(false);
  const { preference } = display;
  const filters = route.filters;
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const compact = mode === "narrow";
  const data = ledger.data;
  const loading = data === undefined && ledger.error === null;
  const countsUnknown = data === undefined;
  const canConfigure = session?.capabilities.configureDeploySources === true;
  const filtering = search.trim() !== "" || activeFilterCount(filters) > 0;
  const allItems = data?.items ?? [];
  const stages = preference.stages;

  const shownItems = sortWorkItems(
    allItems.filter(
      (item) =>
        stages.includes(item.stage) &&
        matchesSearch(item, search) &&
        matchesFilters(item, filters),
    ),
    preference.sort,
  );

  const lanes = groupLanes(stages, shownItems);
  const shownCount = shownItems.length;

  const workGroups = groupWorkItems(
    shownItems,
    preference.grouping,
    milestones,
    { noMilestone: WORK_COPY.noMilestone, noOwner: WORK_COPY.noOwner },
  );

  const groups: WorkBoardGroup[] | null =
    workGroups?.map((group) => ({
      group,
      lanes: groupLanes(stages, group.items),
    })) ?? null;

  const hidden = hiddenStages(stages);

  const hiddenControl =
    hidden.length > 0
      ? {
          stages: hidden,
          onShow: (stage: WorkStage) =>
            display.change(toggleStage(preference, stage)),
        }
      : null;

  const showMilestone =
    preference.density === "comfortable" &&
    preference.grouping !== "milestone" &&
    route.milestoneId === null;

  const scopedMilestones =
    route.projectId === null
      ? []
      : milestones.filter(
          (milestone) => milestone.projectId === route.projectId,
        );

  const restoreKey = [
    route.view,
    route.who,
    route.projectId,
    route.milestoneId,
    route.layout,
  ].join("|");

  const captureScroll = (): WorkScrollSnapshot =>
    (route.layout === "board" ? boardHandle : listHandle).current?.capture() ??
    lastScrollRef.current;

  const captureRef = useRef(captureScroll);
  const searchValueRef = useRef(search);

  useLayoutEffect(() => {
    captureRef.current = captureScroll;
    searchValueRef.current = search;
    lastScrollRef.current = captureScroll();
  });

  useLayoutEffect(() => {
    if (!viewState) return;

    const save = () =>
      viewState.write(
        fitWorkViewSnapshot({
          version: 1,
          search: searchValueRef.current,
          ...captureRef.current(),
          detail: detailTopRef.current,
        }),
      );

    const onHidden = () => {
      if (document.visibilityState === "hidden") save();
    };

    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", save);

    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", save);
      save();
    };
  }, [viewState]);

  // INVARIANT: moving to another view reads that entry's position; filter changes keep the one on screen.
  useLayoutEffect(() => {
    const previous = restoreKeyRef.current;
    restoreKeyRef.current = restoreKey;

    if (previous === null || previous === restoreKey || !viewState) return;
    const saved = viewState.read();
    restoreRef.current = saved;

    if (saved) setSearch(saved.search);
  }, [restoreKey, viewState]);

  // INVARIANT: an item change the reader made here keeps the board on screen and starts the panel at the top; Back or Forward to an entry puts both back as that entry left them. The same item keeps its panel offset, which a hidden panel loses.
  useLayoutEffect(() => {
    if (detailItemRef.current !== route.itemKey) {
      detailItemRef.current = route.itemKey;
      const returned = viewState?.readEntry() ?? null;
      detailTopRef.current = returned?.detail ?? 0;

      if (returned && !closingRef.current) {
        restoreRef.current = returned;
        setSearch(returned.search);
      }

      closingRef.current = false;
    }

    detailRestoreRef.current =
      route.itemKey === null ? null : detailTopRef.current;
  }, [route.itemKey, viewState]);

  useLayoutEffect(() => {
    const saved = restoreRef.current;

    if (saved === null || data === undefined || ledger.isLoading === true)
      return;

    // INVARIANT: offsets go back after the restored search has rendered its rows, or a list still narrowed by the search on screen would clamp them. One render is enough, so a snapshot never waits longer than that.
    if (saved.search !== search && searchAwaitedRef.current !== saved) {
      searchAwaitedRef.current = saved;

      return;
    }

    const handle = (route.layout === "board" ? boardHandle : listHandle)
      .current;

    if (!handle) return;
    searchAwaitedRef.current = null;
    restoreRef.current = null;
    handle.restore(saved);
  });

  useLayoutEffect(() => {
    const top = detailRestoreRef.current;

    if (top === null) return;

    const panel = inspectorRef.current?.querySelector<HTMLElement>(
      "[data-work-inspector-scroll]",
    );

    if (!panel) return;
    panel.scrollTop = top;

    // INVARIANT: a panel still loading its content is too short for the offset, so it is tried again on later renders until it is reached or the reader scrolls.
    if (panel.scrollTop >= top) detailRestoreRef.current = null;
  });

  const stopDetailRestore = () => {
    detailRestoreRef.current = null;
  };

  const totalCount = groupLanes(stages, allItems).reduce(
    (sum, lane) => sum + lane.items.length,
    0,
  );

  const inspectorOpen = route.itemKey !== null;
  const inspectorDocked = mode === "wide";
  const boardHidden = inspectorOpen && !inspectorDocked;

  const requestFocus = (id: string | null) =>
    setFocusRequest((current) => ({ id, seq: (current?.seq ?? 0) + 1 }));

  const close = () => {
    const opener =
      openerRef.current ??
      allItems.find((item) => item.key === route.itemKey)?.id ??
      null;

    openerRef.current = null;
    closingRef.current = true;
    onRouteChange({ ...route, itemKey: null });
    requestFocus(opener);
  };

  const changeFilters = (next: typeof filters) =>
    onRouteChange({ ...route, filters: next }, { replace: true });

  const activate = (item: WorkItem, taskPage: boolean) => {
    if (taskPage) {
      actions.onOpenTaskPage(item);

      return;
    }

    openerRef.current = item.id;
    onRouteChange({ ...route, itemKey: item.key });
  };

  const focusSearch = () => {
    if (compact && searchRef.current === null) {
      setSearchOpen(true);

      return;
    }

    searchRef.current?.focus();
  };

  const engaged = useInteractionInside(rootRef, (root) => {
    const active = document.activeElement;

    return active === null || active === document.body || root.contains(active);
  });

  const latest = useRef({ close, focusSearch, actions, inspectorOpen });
  latest.current = { close, focusSearch, actions, inspectorOpen };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const root = rootRef.current;
      const target = event.target;

      // INVARIANT: a key aimed at the page body belongs to Work only when the person last pointed or focused inside it.
      const inScope =
        root !== null &&
        target instanceof Node &&
        (root.contains(target) ||
          ((target === document.body || target === document.documentElement) &&
            engaged.current));

      if (!inScope) return;

      if (event.key === "Escape") {
        if (
          event.defaultPrevented ||
          !latest.current.inspectorOpen ||
          isEditableTarget(target) ||
          hasOpenOverlay()
        )
          return;
        event.preventDefault();
        latest.current.close();

        return;
      }

      if (
        event.key === "/" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.repeat &&
        !event.defaultPrevented &&
        !isEditableTarget(target) &&
        !hasOpenOverlay()
      ) {
        event.preventDefault();
        latest.current.focusSearch();

        return;
      }

      if (bareShortcutAllowed(event) && matchesShortcutKey(event, "c")) {
        event.preventDefault();
        latest.current.actions.onNewItem();
      }
    };

    window.addEventListener("keydown", onKeyDown);

    return () => window.removeEventListener("keydown", onKeyDown);
  }, [rootRef, engaged]);

  useLayoutEffect(() => {
    if (inspectorOpen && !inspectorDocked) backRef.current?.focus();
  }, [inspectorOpen, inspectorDocked]);

  const clearFilters = () => {
    changeFilters(EMPTY_FILTERS);
    setSearch("");
  };

  // INVARIANT: while a newly scoped project's ledger loads its name is unknown, so no unnamed chip renders.
  const scopeName = route.projectId === null ? "" : (scopeProject?.name ?? "");

  const scopeMilestone =
    route.milestoneId === null
      ? undefined
      : milestones.find((milestone) => milestone.id === route.milestoneId);

  const chips: ScopeChip[] = [
    ...(scopeName !== ""
      ? [
          {
            key: "project",
            label: scopeName,
            color: scopeProject?.color ?? null,
            removeLabel: removeScopeLabel(scopeName),
            onRemove: () =>
              onRouteChange({
                ...route,
                projectId: null,
                milestoneId: null,
                filters: { ...route.filters, milestones: [] },
                itemKey: null,
              }),
          },
        ]
      : []),
    ...(scopeMilestone !== undefined
      ? [
          {
            key: "milestone",
            label: scopeMilestone.name,
            color: null,
            removeLabel: removeScopeLabel(scopeMilestone.name),
            onRemove: () =>
              onRouteChange({ ...route, milestoneId: null, itemKey: null }),
          },
        ]
      : []),
    ...(route.view !== "all" && route.view !== "needs_review"
      ? [
          {
            key: "view",
            label: WORK_VIEW_LABELS[route.view],
            color: null,
            removeLabel: removeScopeLabel(WORK_VIEW_LABELS[route.view]),
            onRemove: () =>
              onRouteChange({ ...route, view: "all", itemKey: null }),
          },
        ]
      : []),
  ];

  const scopedSource = data?.deploySources.find(
    ({ projectId }) => projectId === route.projectId,
  );

  const missing = data?.projectsWithoutDeploySource ?? [];

  const live = {
    deploySourceCount: data?.deploySources.length ?? 0,
    onDeploySource:
      canConfigure && route.projectId !== null && scopedSource
        ? actions.onOpenDeploySource
        : null,
  };

  const deploy = {
    missingNames: missing.map((project) => project.name),
    scopedWithoutSource:
      route.projectId !== null &&
      missing.some(({ projectId }) => projectId === route.projectId),
    canConfigure,
    onConnect: actions.onConnectDeploySource,
  };

  const github = session?.github;

  const notices = (
    <>
      {github && github.status !== "ready" ? (
        <Notice>
          {WORK_COPY.githubUnavailable} {githubReason(github)}
        </Notice>
      ) : null}
      {data?.truncated ? <Notice>{WORK_COPY.truncated}</Notice> : null}
      {ledger.error !== null && data !== undefined ? (
        <Notice
          tone="error"
          action={
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={ledger.refresh}
              className={WORK_OUTLINE_SOLID_CLASS}
            >
              {WORK_COPY.tryAgain}
            </Button>
          }
        >
          {WORK_COPY.refreshError} {ledger.error}
        </Notice>
      ) : null}
    </>
  );

  let empty: ReactNode = null;

  if (ledger.error !== null && data === undefined) {
    empty = (
      <div role="alert">
        <EmptyStateBlock
          tone="error"
          icon="AlertCircle"
          title={WORK_COPY.loadErrorTitle}
          description={ledger.error}
          actions={
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={ledger.refresh}
              className={WORK_OUTLINE_SOLID_CLASS}
            >
              {WORK_COPY.tryAgain}
            </Button>
          }
        />
      </div>
    );
  } else if (!loading && totalCount === 0) {
    empty =
      route.view === "needs_review" ? (
        <EmptyStateBlock
          title={
            session?.currentUser.githubLogin === null
              ? WORK_COPY.noGithubLogin
              : WORK_COPY.noReviews
          }
        />
      ) : (
        <EmptyStateBlock
          title={WORK_COPY.emptyScopeTitle}
          description={WORK_COPY.emptyScopeBody}
          actions={
            <Button
              type="button"
              size="sm"
              onClick={actions.onNewItem}
              className={WORK_OUTLINE_SOLID_CLASS}
            >
              {WORK_COPY.newItem}
            </Button>
          }
        />
      );
  } else if (!loading && shownCount === 0 && filtering) {
    empty = (
      <EmptyStateBlock
        title={WORK_COPY.noMatchTitle}
        actions={
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={clearFilters}
            className={WORK_OUTLINE_SOLID_CLASS}
          >
            {WORK_COPY.clearFilters}
          </Button>
        }
      />
    );
  }

  const itemActions: WorkItemMenuActions = {
    onOpen: (item) => activate(item, false),
    onOpenTaskPage: actions.onOpenTaskPage,
    onMove: actions.onMove,
    onFollowEvidence: actions.onFollowEvidence,
  };

  const countLabel = countsUnknown
    ? null
    : filtering
      ? filteredCountLabel(shownCount, totalCount)
      : itemsCountLabel(totalCount);

  const listArea = (
    <div
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col",
        boardHidden && "hidden",
      )}
    >
      <WorkRail
        lanes={lanes}
        loading={countsUnknown}
        dragging={false}
        idBase={idBase}
        live={live}
        windowDays={preference.windowDays}
        hidden={hiddenControl}
        equal
      />
      {notices}
      {empty ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto">
          {empty}
        </div>
      ) : loading ? (
        <div aria-busy="true" className="min-h-0 flex-1 px-4 pt-3">
          <span role="status" className="sr-only">
            {WORK_COPY.loadingWork}
          </span>
          <DelayedLoading>
            <div className="flex flex-col gap-3">
              {[0, 1, 2].map((index) => (
                <Skeleton key={index} className="h-4 w-2/3" />
              ))}
            </div>
          </DelayedLoading>
        </div>
      ) : (
        <WorkList
          lanes={lanes}
          groups={groups}
          now={now}
          selectedKey={route.itemKey}
          idBase={idBase}
          windowDays={preference.windowDays}
          showMilestone={showMilestone}
          handleRef={listHandle}
          actions={itemActions}
          onActivate={activate}
          hidden={boardHidden}
          focusRequest={focusRequest}
        />
      )}
    </div>
  );

  return (
    <section
      ref={rootRef}
      aria-label={WORK_COPY.title}
      className={cn(
        "@container flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground",
        WORK_FOCUS_SCOPE_CLASS,
      )}
      data-work-page=""
      data-work-mode={mode}
    >
      <WorkHeader
        title={workTitle(route.view, route.who)}
        countLabel={countLabel}
        chips={chips}
        search={search}
        onSearchChange={(value) => setSearch(value.slice(0, WORK_SEARCH_LIMIT))}
        searchRef={searchRef}
        searchOpen={searchOpen}
        onSearchOpenChange={(open) => {
          if (!open && search !== "") searchRef.current?.focus();
          else setSearchOpen(open);
        }}
        onSearchEscapeToBoard={() => requestFocus(null)}
        filters={filters}
        onFiltersChange={changeFilters}
        members={session?.members ?? []}
        milestones={scopedMilestones.length > 0 ? scopedMilestones : null}
        preference={preference}
        onPreferenceChange={display.change}
        onPreferenceReset={display.reset}
        layout={route.layout}
        onLayoutChange={(layout) =>
          onRouteChange({ ...route, layout }, { replace: true })
        }
        compact={compact}
        onNewItem={actions.onNewItem}
      />
      <div className="flex min-h-0 min-w-0 flex-1">
        {route.layout === "board" ? (
          <WorkBoard
            lanes={lanes}
            groups={groups}
            loading={loading}
            countsUnknown={countsUnknown}
            mode={mode}
            singleStage={stages.length === 1}
            density={preference.density}
            now={now}
            selectedKey={route.itemKey}
            idBase={idBase}
            windowDays={preference.windowDays}
            hiddenStages={hiddenControl}
            showMilestone={showMilestone}
            handleRef={boardHandle}
            live={live}
            deploy={deploy}
            actions={itemActions}
            onActivate={activate}
            notice={notices}
            empty={empty}
            hidden={boardHidden}
            focusRequest={focusRequest}
          />
        ) : (
          listArea
        )}
        {inspectorOpen ? (
          <div
            className={cn(
              "flex min-h-0 min-w-0 flex-col",
              inspectorDocked ? "w-[404px] shrink-0" : "flex-1",
            )}
            data-work-inspector=""
            ref={inspectorRef}
            onWheelCapture={stopDetailRestore}
            onTouchMoveCapture={stopDetailRestore}
            onPointerDownCapture={stopDetailRestore}
            onKeyDownCapture={stopDetailRestore}
            onScrollCapture={(event) => {
              if (
                detailRestoreRef.current === null &&
                event.target instanceof HTMLElement &&
                event.target.hasAttribute("data-work-inspector-scroll")
              )
                detailTopRef.current = event.target.scrollTop;
            }}
          >
            {inspectorDocked ? null : (
              <div className="flex h-9 shrink-0 items-center border-b border-border-hairline px-2">
                <Button
                  ref={backRef}
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={close}
                  className={WORK_OUTLINE_SOLID_CLASS}
                >
                  <Icon name="ChevronLeft" aria-hidden="true" />
                  {WORK_COPY.backToWork}
                </Button>
              </div>
            )}
            <div className="flex min-h-0 flex-1 flex-col">
              {renderInspector(close)}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
