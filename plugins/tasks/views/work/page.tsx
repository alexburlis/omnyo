import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { experimental_matchesShortcutKey as matchesShortcutKey } from "@omnyo/plugin-sdk/app";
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
} from "../../shared/work-contract";
import type { WorkRoute } from "../../shell/routes";
import { WorkBoard } from "./board";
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
  earlierToggleApplies,
  groupLanes,
  isSingleStageView,
  laneStages,
  matchesFilters,
  matchesSearch,
  paneMode,
  sortWorkItems,
  type PaneMode,
  type WorkDensity,
  type WorkFilters,
  type WorkSort,
} from "./model";
import { WorkRail } from "./rail";
import type { FocusRequest } from "./roving";

export const SORT_KEY = "tasks:work-sort";

export const DENSITY_KEY = "tasks:work-density";

function savedSort(): WorkSort {
  try {
    return localStorage.getItem(SORT_KEY) === "recent" ? "recent" : "priority";
  } catch {
    return "priority";
  }
}

function savedDensity(): WorkDensity {
  try {
    return localStorage.getItem(DENSITY_KEY) === "compact"
      ? "compact"
      : "comfortable";
  } catch {
    return "comfortable";
  }
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    return;
  }
}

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
  onRouteChange: (route: WorkRoute) => void;
  session: WorkSession | undefined;
  ledger: {
    data: WorkLedger | undefined;
    error: string | null;
    refresh: () => void;
  };
  scopeProject: { name: string; color: string | null } | null;
  now: number;
  actions: WorkPageActions;
  renderInspector: (close: () => void) => ReactNode;
  initialSearch?: string;
  initialFilters?: WorkFilters;
  initialDensity?: WorkDensity;
  /** Stories pin a mode; the app measures the pane. */
  modeOverride?: PaneMode;
}

export function WorkPage({
  route,
  onRouteChange,
  session,
  ledger,
  scopeProject,
  now,
  actions,
  renderInspector,
  initialSearch = "",
  initialFilters = EMPTY_FILTERS,
  initialDensity,
  modeOverride,
}: WorkPageProps) {
  const idBase = useId().replace(/:/g, "");
  const { ref: rootRef, mode } = usePaneMode(modeOverride);
  const searchRef = useRef<HTMLInputElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<string | null>(null);
  const [search, setSearch] = useState(initialSearch);
  const [searchOpen, setSearchOpen] = useState(false);
  const [filters, setFilters] = useState<WorkFilters>(initialFilters);
  const [sort, setSort] = useState<WorkSort>(savedSort);

  const [density, setDensity] = useState<WorkDensity>(
    () => initialDensity ?? savedDensity(),
  );

  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const compact = mode === "narrow";
  const data = ledger.data;
  const loading = data === undefined && ledger.error === null;
  const countsUnknown = data === undefined;
  const canConfigure = session?.capabilities.configureDeploySources === true;
  const filtering = search.trim() !== "" || activeFilterCount(filters) > 0;
  const allItems = data?.items ?? [];

  const shownItems = sortWorkItems(
    allItems.filter(
      (item) => matchesSearch(item, search) && matchesFilters(item, filters),
    ),
    sort,
  );

  const stages = laneStages(route.view, route.earlier);
  const lanes = groupLanes(stages, shownItems);
  const shownCount = lanes.reduce((sum, lane) => sum + lane.items.length, 0);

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
    onRouteChange({ ...route, itemKey: null });
    requestFocus(opener);
  };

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

  const changeSort = (value: WorkSort) => {
    setSort(value);
    store(SORT_KEY, value);
  };

  const changeDensity = (value: WorkDensity) => {
    setDensity(value);
    store(DENSITY_KEY, value);
  };

  const clearFilters = () => {
    setFilters(EMPTY_FILTERS);
    setSearch("");
  };

  // INVARIANT: while a newly scoped project's ledger loads its name is unknown, so no unnamed chip renders.
  const scopeName = route.projectId === null ? "" : (scopeProject?.name ?? "");

  const chips: ScopeChip[] = [
    ...(scopeName !== ""
      ? [
          {
            key: "project",
            label: scopeName,
            color: scopeProject?.color ?? null,
            removeLabel: removeScopeLabel(scopeName),
            onRemove: () =>
              onRouteChange({ ...route, projectId: null, itemKey: null }),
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

  const toggle = earlierToggleApplies(route.view)
    ? {
        earlier: route.earlier,
        onEarlierChange: (earlier: boolean) =>
          onRouteChange({ ...route, earlier }),
      }
    : null;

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
            <>
              <Button
                type="button"
                size="sm"
                onClick={actions.onNewItem}
                className={WORK_OUTLINE_SOLID_CLASS}
              >
                {WORK_COPY.newItem}
              </Button>
              {toggle && !toggle.earlier ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => toggle.onEarlierChange(true)}
                  className={WORK_OUTLINE_SOLID_CLASS}
                >
                  {WORK_COPY.earlierStages}
                </Button>
              ) : null}
            </>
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
        toggle={toggle}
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
          now={now}
          selectedKey={route.itemKey}
          idBase={idBase}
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
        onSearchChange={setSearch}
        searchRef={searchRef}
        searchOpen={searchOpen}
        onSearchOpenChange={(open) => {
          if (!open && search !== "") searchRef.current?.focus();
          else setSearchOpen(open);
        }}
        onSearchEscapeToBoard={() => requestFocus(null)}
        filters={filters}
        onFiltersChange={setFilters}
        members={session?.members ?? []}
        density={density}
        onDensityChange={changeDensity}
        sort={sort}
        onSortChange={changeSort}
        layout={route.layout}
        onLayoutChange={(layout) => onRouteChange({ ...route, layout })}
        compact={compact}
        onNewItem={actions.onNewItem}
      />
      <div className="flex min-h-0 min-w-0 flex-1">
        {route.layout === "board" ? (
          <WorkBoard
            lanes={lanes}
            loading={loading}
            countsUnknown={countsUnknown}
            mode={mode}
            singleStage={isSingleStageView(route.view)}
            density={density}
            now={now}
            selectedKey={route.itemKey}
            idBase={idBase}
            toggle={toggle}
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
